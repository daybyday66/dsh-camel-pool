import { entryOf } from "./route-table.js";
import { forgetExpiredAccountHold, persistAccountHold, readAccountHolds, writeAccountHolds } from "../state/account-holds.js";

// ── 路由顺序 / 粘性 / 熔断 ──────────────────────────────────────────────

export const breakers = new Map();
const BREAKER_MS = 60_000;
/**
 * 不同失败原因的冷却时长。
 * · quota     —— 额度耗尽：60 秒后重试（可能换号、可能整点恢复）；
 * · transport —— 502/超时/连接断：60 秒；
 * · auth      —— 账号被封 / 掉登录 / 上游 401·403：10 分钟。这类失败不会自己好，
 *               60 秒一撞只会让每个请求都白打一遍上游（workbuddy4 被封时就是这样）；
 *               又不能太长，否则重新登录后要干等。
 */
const BREAKER_TTL_MS = { quota: 60_000, transport: 60_000, auth: 10 * 60_000, upstream: 15_000, capacity: 20_000 };
/*
 * capacity —— 上游「并发会话占满」（CodeArts 免费档只允许 3 个会话，第 4 个请求必被
 * 400 打回，TM.00001041）。它不是额度耗尽、也不是账号坏了：被打断的会话约一分钟才
 * 释放，所以冷却要短（20 秒），且绝不该像 auth 那样锁 10 分钟。
 */

/**
 * 上游「多久之后再来」（Retry-After）的解析上限。
 *
 * 2026-11-29 实测：Qoder 的 10605 排队回包里带着
 *   {"headers":{"Retry-After":["60"]}, ..., "retryAfterSeconds":60, "waitTime":60}
 * 而本机所有 capacity 失败一律按 20 秒冷却 —— 上游明说等 60 秒，本机 20 秒就去撞，
 * 622 次 attempt 里 621 次就是这么白撞的（每次还先白等约 0.46 秒才切下一路由）。
 *
 * 上限 15 分钟：上游偶尔给个 3600 也不能把一条路由锁一小时，那会静默掉光可用额。
 */
const RETRY_AFTER_MAX_MS = 15 * 60_000;
/** 下限 1 秒：Retry-After: 0 与「没给」不是一回事，给 0 只会让本机立刻回撞。 */
const RETRY_AFTER_MIN_MS = 1_000;

/**
 * 解析上游排期（Retry-After）：接受秒数字符串（"60"）、number（按秒）、HTTP-date 字符串。
 * 认不出 / 空 / 非正数一律返回 0 —— 0 表示「上游没有给排期」，调用方沿用该失败种类的默认冷却。
 * 纯函数，不读全局状态。
 */
export function parseRetryAfterMs(value, now = Date.now()) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(value * 1000)));
  }
  if (typeof value !== "string") return 0;
  const raw = value.trim();
  if (raw === "") return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec) || sec <= 0) return 0;
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(sec * 1000)));
  }
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return 0;
  const delta = at - now;
  if (delta <= 0) return 0;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(delta)));
}

/** 三个字段写法：retryAfterSeconds / Retry-After / waitTime。反斜杠一律先剥掉（SSE 信封是双重编码的）。 */
const RETRY_AFTER_FIELDS = [
  /retry[-_ ]?after[-_ ]?seconds["']?\s*[:=]\s*\[?\s*["']?\s*(\d+(?:\.\d+)?)/i,
  /retry[-_ ]?after["']?\s*[:=]\s*\[?\s*["']?\s*(\d+(?:\.\d+)?)/i,
  /wait[-_ ]?time["']?\s*[:=]\s*\[?\s*["']?\s*(\d+(?:\.\d+)?)/i,
];

/**
 * 从任意错误正文里捞排期，返回毫秒（0 = 没找到）。
 *
 * 为什么要在正文里捞而不是只读响应头：渠道 shim 把上游错误重新包成
 * {"error":{"message":...}} 之后，上游那个 Retry-After 头早就丢了；
 * 而 Qoder 的排期本来就藏在 SSE 信封的 body 里（不是 HTTP 头）。
 */
export function retryAfterFromText(text) {
  if (typeof text !== "string" || text === "") return 0;
  const flat = text.replace(/\\+/g, "");
  for (const re of RETRY_AFTER_FIELDS) {
    const hit = re.exec(flat);
    if (hit === null) continue;
    const ms = parseRetryAfterMs(hit[1]);
    if (ms > 0) return ms;
  }
  return 0;
}

/** 单条熔断记录的有效 TTL：有上游排期就用它，否则用该失败种类的默认值。 */
function breakerTtlOf(hit) {
  const custom = Number(hit === null || hit === undefined ? NaN : hit.ttlMs);
  if (Number.isFinite(custom) && custom > 0) return custom;
  return BREAKER_TTL_MS[hit.kind] ?? BREAKER_MS;
}
/**
 * 记住某条路由刚刚报过的失败，冷却期内不再优先尝试。
 * capacity 单独成一档：它既不能按 60 秒（那会把唯一能用的免费路由锁死），
 * 也不能并进 auth。
 */
/**
 * ux-v60：第三参 retryAfterMs —— 上游明说了「等 N 秒再来」就按 N 秒冷却。
 * 没给（0/undefined）时完全退回旧的按种类 TTL，行为与 ux-v59 一致。
 * 只往上抬、不往下压：上游给 1 秒也至少等该种类的默认值（capacity 20s），
 * 因为「上游说可以了」不等于「本机该立刻再撞一次」。
 */
export const consecutiveCapacityFails = new Map();

export const rateStreaks = new Map();
export const modelDenials = new Map();
// 近期健康度与响应头耗时（EWMA）：routeKey -> { ewmaHeaderMs, samples, outcomes: number[] }
export const routePerf = new Map();
const ROUTE_PERF_WINDOW = 16;
export const ROUTE_PERF_MIN_SAMPLES = 3;
export const ROUTE_PERF_HYSTERESIS = 500;
export const ROUTE_PERF_FAIL_PENALTY_MS = 5000;

function recordRouteOutcome(routeKey, ok) {
  if (typeof routeKey !== "string" || routeKey === "") return;
  const prev = routePerf.get(routeKey);
  const outcomes = prev ? prev.outcomes.slice(-(ROUTE_PERF_WINDOW - 1)) : [];
  outcomes.push(ok ? 1 : 0);
  if (prev) {
    prev.outcomes = outcomes;
  } else {
    routePerf.set(routeKey, { ewmaHeaderMs: 0, samples: 0, outcomes });
  }
}

function clearRouteNegativeOutcomes(routeKey) {
  if (typeof routeKey !== "string" || routeKey === "") {
    for (const perf of routePerf.values()) {
      perf.outcomes = perf.outcomes.filter((x) => x === 1);
    }
    return;
  }
  const perf = routePerf.get(routeKey);
  if (perf) perf.outcomes = perf.outcomes.filter((x) => x === 1);
}

/** 路由成功吐出响应头时调用：清除熔断并记录 EWMA 响应头耗时与成功样本。 */
export function noteRouteServed(routeKey, headerMs) {
  noteRouteSuccess(routeKey);
  if (typeof routeKey !== "string" || routeKey === "") return;
  const prev = routePerf.get(routeKey);
  const outcomes = prev ? prev.outcomes.slice(-(ROUTE_PERF_WINDOW - 1)) : [];
  outcomes.push(1);
  if (Number.isFinite(headerMs) && headerMs >= 0) {
    const rounded = Math.round(headerMs);
    const ewmaHeaderMs = prev && prev.samples > 0
      ? Math.round(prev.ewmaHeaderMs * 0.7 + rounded * 0.3)
      : rounded;
    routePerf.set(routeKey, {
      ewmaHeaderMs,
      samples: (prev?.samples ?? 0) + 1,
      outcomes,
    });
  } else if (prev) {
    prev.outcomes = outcomes;
  } else {
    routePerf.set(routeKey, { ewmaHeaderMs: 0, samples: 0, outcomes });
  }
}

/** 读取某条路由近期的健康度与响应头耗时快照；没有足够成功耗时样本时返回 undefined。 */
export function routePerfSnapshot(routeKey) {
  const cur = routePerf.get(routeKey);
  if (!cur || !(cur.samples > 0)) return undefined;
  const okCount = cur.outcomes.reduce((a, b) => a + b, 0);
  const successRate = cur.outcomes.length > 0
    ? Math.round((okCount / cur.outcomes.length) * 1000) / 10
    : 100;
  return { avgHeaderMs: cur.ewmaHeaderMs, samples: cur.samples, successRate };
}

// 权限与上游模型 ID 绑定。合并、拆分两种展示方式共用，不影响该渠道其余模型。
export function noteModelAccessDenied(routeKey, modelId) {
  if (!modelId) return;
  const denied = modelDenials.get(routeKey) ?? new Map();
  denied.set(modelId, Date.now() + BREAKER_TTL_MS.auth);
  modelDenials.set(routeKey, denied);
}

export function deniedMs(routeKey, modelId, now) {
  const denied = modelDenials.get(routeKey);
  if (!denied?.has(modelId)) return 0;
  const left = denied.get(modelId) - now;
  if (left > 0) return left;
  denied.delete(modelId);
  if (!denied.size) modelDenials.delete(routeKey);
  return 0;
}

export function modelAccessDenials(group, now = Date.now()) {
  const blocked = [];
  if (group && modelDenials.size) {
    for (const [key, list] of group.candidates) {
      const leftMs = deniedMs(key, list[0]?.id, now);
      if (leftMs > 0) blocked.push({ key, leftMs });
    }
  }
  return blocked;
}

/**
 * 内容拒答（content_filter）按「路由 + 上游模型 ID」连续计数。
 *
 * 拒答针对的是这次的内容，不代表账号或整条路由有问题，所以不进 breakers。
 * 但同一段对话的下一次请求多半还会被拒：回放 12-04 → 12-22 的路由日志，CodeArts
 * 拒答 1466 次，上一次拒答后下一次仍被拒的比例是 89%。连续 2 次后暂停 3 分钟，
 * 到期再被拒暂停 5 分钟，可避开其中 1307 次；代价是 2298 次成功里有 185 次改走别的路由。
 *
 * 暂停只是让位，不是禁用：该路由排到全部候选之后（见 orderModelGroup）。只有它一条路，
 * 或前面的都失败时照常尝试，不会因为暂停而无路可走。
 */
const REFUSAL_LIMIT = 2;
const REFUSAL_PAUSE_MS = [3 * 60_000, 5 * 60_000];
/** 超过这么久没有再被拒，下一次按首次计。 */
const REFUSAL_STALE_MS = 10 * 60_000;
export const modelRefusals = new Map(); // routeKey -> Map(modelId -> { count, at, until })

/** 记一次内容拒答，返回本次触发的暂停毫秒数（0 = 还没到阈值）。 */
export function noteContentRefusal(routeKey, modelId) {
  if (!modelId) return 0;
  const now = Date.now();
  const models = modelRefusals.get(routeKey) ?? new Map();
  const previous = models.get(modelId);
  // 暂停期内的拒答来自并发中的旧请求或最后探测，不叠加也不续期。
  if (previous && previous.until > now) return 0;
  const stale = !previous || now - Math.max(previous.at, previous.until) > REFUSAL_STALE_MS;
  const count = stale ? 1 : previous.count + 1;
  const pauseMs = count < REFUSAL_LIMIT ? 0
    : REFUSAL_PAUSE_MS[Math.min(count - REFUSAL_LIMIT, REFUSAL_PAUSE_MS.length - 1)];
  models.set(modelId, { count, at: now, until: pauseMs ? now + pauseMs : 0 });
  modelRefusals.set(routeKey, models);
  return pauseMs;
}

/** 该模型在这条路由上正常出流：清掉计数和暂停，不影响同路由的其他模型。 */
export function clearContentRefusal(routeKey, modelId) {
  const models = modelRefusals.get(routeKey);
  if (!models?.delete(modelId)) return;
  if (!models.size) modelRefusals.delete(routeKey);
}

/** 剩余暂停毫秒数，0 表示没有暂停。 */
export function contentRefusalMs(routeKey, modelId, now = Date.now()) {
  return Math.max(0, (modelRefusals.get(routeKey)?.get(modelId)?.until ?? 0) - now);
}

export function pausedRefusals(group, now) {
  const paused = [];
  if (!modelRefusals.size) return paused;
  for (const [key, list] of group.candidates) {
    const leftMs = contentRefusalMs(key, list[0]?.id, now);
    if (leftMs > 0) paused.push({ key, leftMs });
  }
  return paused;
}

// 区分短时频控与上游明确的账户限制。两种状态对旧客户端都保持 quota 语义。
function noteLimit(routeKey, reason, asked, now) {
  const active = breakers.get(routeKey);
  const previous = rateStreaks.get(routeKey);
  const pending = active?.reason && now - active.at < breakerTtlOf(active);
  if (pending && active.reason === "account-restricted") return;
  const restricted = reason === "account-restricted";
  const streak = !previous || now - previous.until > 10 * 60_000 ? 1
    : pending ? previous.count : Math.min(5, previous.count + 1);
  // 上游只说明数小时后解限。这里是本地暂停时间，不代表届时一定恢复。
  const backoff = restricted ? 3 * 3600_000 : Math.min(RETRY_AFTER_MAX_MS, BREAKER_TTL_MS.quota * 2 ** (streak - 1));
  const retry = Number.isFinite(asked) && asked > 0 ? Math.min(RETRY_AFTER_MAX_MS, Math.round(asked)) : 0;
  // 同一批并发失败不叠加次数，也不因晚返回的短排期缩短等待。
  if (pending && !restricted && now + retry <= active.at + breakerTtlOf(active)) return;
  const ttlMs = Math.max(backoff, retry);
  rateStreaks.set(routeKey, { until: now + ttlMs, count: streak });
  consecutiveCapacityFails.delete(routeKey);
  breakers.set(routeKey, { kind: "quota", reason, at: now, ttlMs });
}

export function routeLimitActive(routeKey, now = Date.now()) {
  const hit = breakers.get(routeKey);
  return !!hit?.reason && now - hit.at < breakerTtlOf(hit);
}

/**
 * 账号级受限还剩多少毫秒；其它冷却/限流返回 0。
 * 给渠道层在受限期间跳过余额、账单、签到等辅助请求用（这些请求不进开窗闸门，
 * 但同样会到达上游、同样有账号标识）。
 */
export function accountRestrictedLeftMs(routeKey, now = Date.now()) {
  const hit = breakers.get(routeKey);
  if (hit?.reason !== "account-restricted") return 0;
  const left = breakerTtlOf(hit) - (now - hit.at);
  return left > 0 ? left : 0;
}

export function noteRouteFailure(routeKey, kind, retryAfterMs = 0) {
  if (["manual-required", "local_gate", "context_overflow", "model_access_denied", "content_filter", "invalid", "aborted"].includes(kind)) return;
  recordRouteOutcome(routeKey, false);
  if (kind === "rate-limit" || kind === "account-restricted") {
    noteLimit(routeKey, kind, Number(retryAfterMs), Date.now());
    if (kind === "account-restricted" && entryOf(routeKey)?.route.persistAccountRestriction === true) {
      persistAccountHold(routeKey, breakers.get(routeKey));
    }
    return;
  }
  if (routeLimitActive(routeKey)) return;
  const normalized = kind === "quota"
    ? "quota"
    : kind === "auth"
      ? "auth"
      : kind === "upstream"
        ? "upstream"
        : kind === "capacity"
          ? "capacity"
          : "transport";
  const base = BREAKER_TTL_MS[normalized] ?? BREAKER_MS;
  const asked = Number(retryAfterMs);
  const now = Date.now();
  let ttlMs = 0;
  if (normalized === "capacity") {
    const prev = consecutiveCapacityFails.get(routeKey);
    const baseStale = Math.max(2 * base, 10 * 60_000);
    const stale = prev !== undefined && now - prev.at > Math.max(baseStale, 2 * (prev.ttlMs ?? base));
    const streak = (prev === undefined || stale ? 0 : prev.streak) + 1;
    const hasAsked = Number.isFinite(asked) && asked > 0;
    if (streak > 1 || hasAsked) {
      const rawTtl = hasAsked ? Math.max(base, Math.round(asked)) : base;
      const mult = streak <= 1 ? 1 : streak === 2 ? 3 : 10;
      ttlMs = Math.min(RETRY_AFTER_MAX_MS, rawTtl * mult);
    }
    consecutiveCapacityFails.set(routeKey, { streak, at: now, ttlMs: ttlMs > 0 ? ttlMs : base });
  } else {
    consecutiveCapacityFails.delete(routeKey);
    ttlMs = Number.isFinite(asked) && asked > 0
      ? Math.min(RETRY_AFTER_MAX_MS, Math.max(base, Math.round(asked)))
      : 0;
  }
  breakers.set(routeKey, ttlMs > 0 ? { kind: normalized, at: now, ttlMs } : { kind: normalized, at: now });
}

/** 路由成功后清掉熔断标记（成功即自愈）。 */
export function noteRouteSuccess(routeKey) {
  if (routeLimitActive(routeKey)) return;
  rateStreaks.delete(routeKey);
  breakers.delete(routeKey);
  consecutiveCapacityFails.delete(routeKey);
  // 账号已能正常对话：若磁盘上还留着已过期的受限记录，顺手清掉（未到期的不动）。
  if (entryOf(routeKey)?.route.persistAccountRestriction === true) forgetExpiredAccountHold(routeKey);
}

/**
 * 状态快照：和 breakerReport 用同一套 TTL 口径，顺手把已经过期的条目删掉。
 * 之前直接摊 breakers.entries()，一条路由熔断后若没被再次探测（当前模型不在它的候选里），
 * 20 秒的 capacity 冷却也能在面板上挂几个小时，看起来像永远熔断。
 */
export function breakerSnapshot(now = Date.now()) {
  const out = [];
  for (const [routeKey, hit] of breakers) {
    const ttl = breakerTtlOf(hit);
    if (now - hit.at >= ttl) {
      breakers.delete(routeKey);
      continue;
    }
    out.push({ key: routeKey, kind: hit.kind, at: hit.at, leftMs: ttl - (now - hit.at),
      ...(hit.reason ? { reason: hit.reason } : {}) });
  }
  return out.sort((a, b) => a.leftMs - b.leftMs);
}

/** 当前处于冷却中的路由（给状态接口 / 报错文案用，只读快照）。 */
export function breakerReport() {
  return breakerSnapshot().map(({ key, kind, leftMs, reason }) => ({
    route: key, kind, leftMs, ...(reason ? { reason } : {}),
  }));
}

/**
 * 手动清冷却：重新登录 / 换号之后不必干等冷却走完。
 * 传 routeKey 清那一条；不传（或空串）清全部。返回清掉的条数。
 */
export function clearBreakers(routeKey, { authOnly = false } = {}) {
  // 同一账号后台续期只能说明凭据变了，不能取消上游限流或该账号的模型权限限制。
  if (authOnly) return breakers.get(routeKey)?.kind === "auth" && breakers.delete(routeKey) ? 1 : 0;
  if (typeof routeKey !== "string" || routeKey === "") {
    const paused = [...modelRefusals.keys()].filter(hasPausedModel);
    const count = new Set([...breakers.keys(), ...modelDenials.keys(), ...paused]).size;
    breakers.clear();
    consecutiveCapacityFails.clear();
    rateStreaks.clear();
    modelDenials.clear();
    modelRefusals.clear();
    clearRouteNegativeOutcomes();
    // 手动「全部解除」也要作废磁盘上的账号级暂停，并记下解除时间，防止重载时被旧日志复活。
    const doc = readAccountHolds();
    const heldKeys = Object.keys(doc.holds);
    if (heldKeys.length > 0) {
      const at = Date.now();
      for (const key of heldKeys) {
        doc.dismissed[key] = at;
        delete doc.holds[key];
      }
      writeAccountHolds(doc);
    }
    return count;
  }
  const hit = breakers.get(routeKey);
  consecutiveCapacityFails.delete(routeKey);
  rateStreaks.delete(routeKey);
  const paused = hasPausedModel(routeKey);
  modelRefusals.delete(routeKey);
  const removedModels = modelDenials.delete(routeKey);
  const removedBreaker = breakers.delete(routeKey);
  clearRouteNegativeOutcomes(routeKey);
  // 手动解除某条路由：磁盘上若还有它的账号级暂停，一并作废并留下解除时间。
  const doc = readAccountHolds();
  const persisted = Object.prototype.hasOwnProperty.call(doc.holds, routeKey);
  const wasPersistedRestriction = removedBreaker && hit?.reason === "account-restricted" && entryOf(routeKey)?.route.persistAccountRestriction === true;
  if (persisted || wasPersistedRestriction) {
    doc.dismissed[routeKey] = Date.now();
    delete doc.holds[routeKey];
    writeAccountHolds(doc);
  }
  return removedBreaker || removedModels || paused ? 1 : 0;
}

// 只有一次拒答、还没暂停的不算冷却，清掉它不计入「清了几条」。
function hasPausedModel(routeKey) {
  const now = Date.now();
  return [...(modelRefusals.get(routeKey)?.values() ?? [])].some((item) => item.until > now);
}

export function breakerActive(routeKey, now) {
  const hit = breakers.get(routeKey);
  if (!hit) return false;
  if (now - hit.at >= breakerTtlOf(hit)) {
    breakers.delete(routeKey);
    return false;
  }
  return true;
}
