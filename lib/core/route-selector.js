import {
  ROUTE_PERF_FAIL_PENALTY_MS,
  ROUTE_PERF_HYSTERESIS,
  ROUTE_PERF_MIN_SAMPLES,
  breakerActive,
  breakerReport,
  contentRefusalMs,
  deniedMs,
  modelAccessDenials,
  routeLimitActive,
  routePerf,
} from "./circuit-breaker.js";
import { credits, poolRouteCredits } from "./credits-service.js";
import { freeModelGroups, mergedModelGroups, resolvePoolModelGroup } from "./model-catalog.js";
import { isVoucherRoute } from "./model-policy.js";
import { FREE_AUTO_MODEL, HINDSIGHT_AUTO_MODEL } from "./pool-options.js";
import { inflightCountOf, routeWindowWaitMs } from "./rate-gate.js";
import { latchOf } from "./route-latches.js";
import { entryOf, registry, voucherFirstDefault } from "./route-table.js";
import { dshHomeDir } from "../shared/dsh-home.js";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 当日桶判据：expiring 只有在「今天（Asia/Shanghai）结束前就过期」时才算当日将作废余额。
 * 否则它只是套餐期末到期量（CodeArts 的 periodEnd 是 12-03），拿它抢队首会让
 * 真正更早到期的路由（trae/trae2，11-30）永远烧不到。
 */
export function expiringToday(credit, now) {
  if (!credit || typeof credit !== "object") return false;
  const amount = credit.expiring;
  const at = credit.expiringAtMs;
  if (typeof amount !== "number" || !(amount > 0)) return false;
  if (typeof at !== "number" || !Number.isFinite(at)) return false;
  const sh = new Date(now + 8 * 3600_000);
  const dayEnd = Date.UTC(sh.getUTCFullYear(), sh.getUTCMonth(), sh.getUTCDate()) + 16 * 3600_000;
  if (at <= now) return false;
  return at <= dayEnd;
}

function routeRank(entry, now) {
  const credit = credits.get(entry.route.key);
  const expiry = credit?.expiryMs;
  return [
    expiry > now ? expiry : Number.MAX_SAFE_INTEGER,
    Number.isFinite(entry.route.priority) ? entry.route.priority : 0,
    entry.index,
  ];
}

function compareRank(a, b, now) {
  const ra = routeRank(a, now);
  const rb = routeRank(b, now);
  for (let i = 0; i < ra.length; i += 1) {
    if (ra[i] !== rb[i]) return ra[i] - rb[i];
  }
  return 0;
}

function perfPenaltyOf(routeKey) {
  const p = routePerf.get(routeKey);
  if (!p || p.samples < ROUTE_PERF_MIN_SAMPLES || p.outcomes.length < ROUTE_PERF_MIN_SAMPLES) return undefined;
  const ok = p.outcomes.reduce((acc, v) => acc + v, 0);
  return (1 - ok / p.outcomes.length) * ROUTE_PERF_FAIL_PENALTY_MS + p.ewmaHeaderMs;
}

/**
 * 跨渠道同档（到期时间与 priority 相同、kind 不同）健康度与响应头耗时择优。
 * 必须按 (tier -> kind 组) 整体重排，避免把 kind 条件混进 pairwise compareRank 破坏传递性：
 * 同一 kind 的多槽位始终保持注册序，交由 applyCreditBalance 的 300 分滞回控制。
 */
function applyCrossKindPerfOrder(items, now) {
  if (items.length < 2 || routePerf.size < 2) return items;
  const out = items.slice();
  const tiers = new Map();
  for (let i = 0; i < out.length; i += 1) {
    const r = routeRank(out[i], now);
    const tierKey = r[0] + "|" + r[1];
    const list = tiers.get(tierKey);
    if (list) list.push(i);
    else tiers.set(tierKey, [i]);
  }
  for (const positions of tiers.values()) {
    if (positions.length < 2) continue;
    const byKind = new Map();
    const kindOrder = [];
    for (const pos of positions) {
      const item = out[pos];
      const kind = typeof item.route.kind === "string" ? item.route.kind : "";
      let group = byKind.get(kind);
      if (!group) {
        group = [];
        byKind.set(kind, group);
        kindOrder.push({ kind, items: group, order: kindOrder.length });
      }
      group.push(item);
    }
    if (kindOrder.length < 2) continue;
    const scored = [];
    const unscored = [];
    for (const entry of kindOrder) {
      const penalty = perfPenaltyOf(entry.items[0].routeKey);
      if (penalty === undefined) unscored.push(entry);
      else scored.push({ ...entry, penalty });
    }
    if (scored.length < 2) continue;
    let minPen = Infinity;
    let maxPen = -Infinity;
    for (const s of scored) {
      if (s.penalty < minPen) minPen = s.penalty;
      if (s.penalty > maxPen) maxPen = s.penalty;
    }
    if (maxPen - minPen < ROUTE_PERF_HYSTERESIS) continue;
    scored.sort((a, b) => a.penalty - b.penalty || a.order - b.order);
    const reordered = [];
    let si = 0;
    let ui = 0;
    for (const entry of kindOrder) {
      const next = perfPenaltyOf(entry.items[0].routeKey) === undefined ? unscored[ui++] : scored[si++];
      for (const item of next.items) reordered.push(item);
    }
    for (let i = 0; i < positions.length; i += 1) out[positions[i]] = reordered[i];
  }
  return out;
}

/**
 * a 是否在「到期时间 → priority」这两级上严格排在 b 前面（ux-v36）。
 * 第三级注册序不参与判定：两条路由只在注册序上不同，才算「同一档」，
 * 粘性才允许在它们之间换先后。
 */
function ranksBefore(a, b, now) {
  const ra = routeRank(a, now);
  const rb = routeRank(b, now);
  return ra[0] < rb[0] || (ra[0] === rb[0] && ra[1] < rb[1]);
}

// ── 同档同类路由的积分均衡（ux-v47）──────────────────────────────────────

/**
 * 用户规则：正常按「最早过期优先」调用时，两条同类路由（如 trae / trae2）若到期时间
 * 相同，就一直烧其中一条；直到另一条比它多出 300 分以上才换过去，换过去后同样烧到
 * 反过来比另一条少 300 分以上再换回来。300 分是滞回带，避免每消耗一点就来回切。
 *
 * 「同档同类」判据 = 同 kind + 同 expiryMs + 同 priority。只有同一渠道的多槽
 * （trae/trae2、workbuddy1..3、qoder1/qoder2）才互相均衡；不同渠道就算到期时间
 * 撞在一起也不混着算。
 */
const CREDIT_BALANCE_GAP = 300;
export const balanceCurrent = new Map(); // tierKey -> 当前正在烧的 routeKey

function balanceTierKeyOf(route, credit, now) {
  const expiry = credit?.expiryMs;
  const expiryKey = expiry > now ? String(expiry) : "none";
  const priority = Number.isFinite(route.priority) ? route.priority : 0;
  const kind = typeof route.kind === "string" ? route.kind : "";
  return kind + "|" + expiryKey + "|" + priority;
}

/** 各档当前正在烧的路由（状态接口 / 排查用，只读快照）。 */
export function creditBalanceReport(now = Date.now()) {
  // ux-v49：report 只呈现「当前可均衡的档」——单路由档（该 tier 在注册表只剩 0 或 1 条）没有
  // 均衡意义，留着会让人误以为在均衡（codearts 当日桶曾偶现就是历史 balanceCurrent 残留）；
  // 同时过滤 balanceCurrent 指向已下线路由的孤儿指针（配置重载而非 unregister 时清理走不到）。
  // 只过滤呈现，不删 balanceCurrent 记忆：路由回来还能继续用，unregister 的清记忆路径不变。
  const counts = new Map();
  for (const entry of registry) {
    const key = balanceTierKeyOf(entry.route, credits.get(entry.route.key), now);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out = [];
  for (const [tier, routeKey] of balanceCurrent) {
    if ((counts.get(tier) ?? 0) < 2) continue;
    if (!registry.some((entry) => entry.route.key === routeKey)) continue;
    const remaining = credits.get(routeKey)?.remaining;
    out.push({
      tier,
      routeKey,
      remaining: typeof remaining === "number" && Number.isFinite(remaining) ? remaining : undefined,
    });
  }
  return out;
}

/**
 * 按 300 分滞回对「同档同类」的路由重排，返回新数组与本池的均衡锚点。
 * 锚点 = 该档当前该烧的那条：latch 不得越过锚点，否则粘性会把刚切过去的路由又压回
 * 身后 —— 每轮都「切一次、被 latch 拉回」，差值永远落在 300 以内，均衡等于不生效。
 */
function applyCreditBalance(items, { mutate = true, seed, now }) {
  const anchors = new Set();
  // ux-v48：tier -> 该档当前首选。粘性要知道「本档已经被均衡换给别人了」，
  // 否则 latch 会在同档非锚点路由处提前 break，插到锚点前面，把刚换过去的路由又顶回身后。
  const tiers = new Map();
  if (items.length < 2) return { ordered: items, anchors, tiers };
  const buckets = new Map();
  for (let at = 0; at < items.length; at += 1) {
    const item = items[at];
    const key = balanceTierKeyOf(item.route, credits.get(item.routeKey), now);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(at);
    else buckets.set(key, [at]);
  }
  const out = items.slice();
  for (const [tierKey, slots] of buckets) {
    if (slots.length < 2) continue;
    const block = slots.map((at) => items[at]);
    // 余额还有没拉到的（signed-out / 刚注册）就不猜，保持原序。
    const allMeasured = block.every((item) => {
      const remaining = credits.get(item.routeKey)?.remaining;
      return typeof remaining === "number" && Number.isFinite(remaining);
    });
    if (!allMeasured) continue;
    // 预览也模拟本轮粘性播种，但不写入跨请求的均衡记忆。
    let current = balanceCurrent.get(tierKey) ?? seed;
    if (current === undefined || !block.some((item) => item.routeKey === current)) {
      current = block[0].routeKey;
    }
    let top = block[0];
    for (const item of block) {
      if (credits.get(item.routeKey).remaining > credits.get(top.routeKey).remaining) top = item;
    }
    const gap = credits.get(top.routeKey).remaining - credits.get(current).remaining;
    if (top.routeKey !== current && gap > CREDIT_BALANCE_GAP) {
      current = top.routeKey;
    }
    // ux-v48：没换手的档也要记下来，否则 creditBalanceReport / 面板只看得见换过手的档，
    // 会误以为没换手的档不在均衡。写回是幂等的（同键同值）。
    if (mutate) balanceCurrent.set(tierKey, current);
    anchors.add(current);
    tiers.set(tierKey, current);
    const chosen = block.find((item) => item.routeKey === current) ?? block[0];
    const rest = block.filter((item) => item !== chosen);
    const reordered = [chosen, ...rest];
    for (let i = 0; i < slots.length; i += 1) out[slots[i]] = reordered[i];
  }
  return { ordered: out, anchors, tiers };
}

// 缺少计量能力的路由仍正常参与。只有明确不可用或读数失效时才降级。
export function creditFallbackReason(credit) {
  if (credit?.stale) return "stale";
  if (credit?.creditsUnknown) return "unknown";
  if (credit?.error) return "error";
  if (credit?.signedOut) return "offline";
  if (!credit?.syntheticBalance && Number.isFinite(credit?.remaining) && credit.remaining <= 0) return "empty";
  return undefined;
}

// 先分出备选，再执行均衡、粘性和手动优先。保留备选以便免费模型或余额恢复时仍能调用。
function rankedRoutes(items, voucherFirst, now, { includeCooling = false } = {}) {
  const ready = [];
  const fallback = [];
  const normal = applyCrossKindPerfOrder(
    items.filter((item) => !isVoucherRoute(item.route)).sort((a, b) => compareRank(a, b, now)),
    now,
  );
  const vouchers = applyCrossKindPerfOrder(
    items.filter((item) => isVoucherRoute(item.route)).sort((a, b) => compareRank(a, b, now)),
    now,
  );
  for (const item of (voucherFirst ? [...vouchers, ...normal] : [...normal, ...vouchers])) {
    if (creditFallbackReason(credits.get(item.routeKey)) || (!includeCooling && breakerActive(item.routeKey, now))) {
      fallback.push(item);
    } else {
      ready.push(item);
    }
  }
  return { ready, fallback };
}

/** 直接对已解析的模型组排序，避免 hindsight-auto 等多模型选路重复全量合并目录。 */
export function orderRoutesForGroup(group, options = {}) {
  if (!group) return [];
  const now = Date.now();
  return orderModelGroup(group, options, now, burnFirstList(now));
}

export function orderedRoutesFor(poolId, options = {}) {
  const group = resolvePoolModelGroup(poolId, options);
  if (!group) return [];
  const now = Date.now();
  return orderModelGroup(group, options, now, burnFirstList(now));
}

// 状态页复用现成的模型组和同一份手动优先配置，避免为每个模型重复合并目录、读取文件。
export function orderModelGroup(group, options, now, prefer) {
  const voucherFirst = options.voucherFirst ?? voucherFirstDefault;
  const live = [];
  // 连续内容拒答的候选不参与均衡、粘性和手动优先，最后整体接到队尾。
  const paused = [];
  for (const [routeKey, list] of group.candidates) {
    // ignoreBreakers：单路由组（gemini）在 quota/transport 冷却期做最后一次探测时用，
    // 避免一次偶发 429 把整组锁死 60 秒；auth 冷却（掉登录/封号）不走这条路径。
    if (deniedMs(routeKey, list[0]?.id, now) > 0 || routeLimitActive(routeKey, now)) continue;
    if (!options.ignoreBreakers && breakerActive(routeKey, now)) continue;
    const entry = entryOf(routeKey);
    if (!entry) continue;
    const refusalMs = contentRefusalMs(routeKey, list[0]?.id, now);
    (refusalMs > 0 ? paused : live).push({
      routeKey, route: entry.route, candidate: list[0], candidates: list, index: entry.index, refusalMs,
    });
  }
  // 熔断过滤已在上面处理，包括显式允许重试的场景。
  const { ready, fallback } = rankedRoutes(live, voucherFirst, now, { includeCooling: true });
  let ordered = ready;
  // ux-v47：「积分差 >300 才换手」的滞回均衡只在同档同类块内换先后，不碰档间顺序。
  // latch 先取：被本池服务成功过的那条路由本身就是该档「当前该烧的那条」，先播种进
  // balanceCurrent，均衡才不会把刚服务的路由立刻换掉（否则每轮都切一次再被粘性拉回）。
  const mutate = options.mutate !== false;
  const latch = latchOf(group.poolId);
  if (mutate && latch && options.balanceCredits !== false && ordered.some((item) => item.routeKey === latch)) {
    const latchEntry = entryOf(latch);
    const latchCredit = credits.get(latch);
    if (latchEntry && latchCredit) {
      const tierKey = balanceTierKeyOf(latchEntry.route, latchCredit, now);
      if (!balanceCurrent.has(tierKey)) balanceCurrent.set(tierKey, latch);
    }
  }
  const balance = options.balanceCredits === false
    ? { ordered, anchors: new Set(), tiers: new Map() }
    : applyCreditBalance(ordered, { mutate, seed: latch, now });
  ordered = balance.ordered;
  const balanceAnchors = balance.anchors;
  // ux-v48：本档若已被均衡判定该烧别的路由，粘性不得再抬升 —— 同档有三条以上路由时，
  // floor 扫描会先在同档非锚点路由处 break，于是 latch 插到锚点前面，差值又被拉回 300 内，
  // 均衡等于不生效（2 路由档正好在锚点处 break，所以只有 3+ 档暴露）。
  const latchCredit = latch ? credits.get(latch) : undefined;
  const latchRoute = latch ? entryOf(latch)?.route : undefined;
  const latchTierKey = latch && latchRoute && latchCredit ? balanceTierKeyOf(latchRoute, latchCredit, now) : "";
  const balancedTo = latchTierKey ? balance.tiers.get(latchTierKey) : undefined;
  const balancedElsewhere = typeof balancedTo === "string" && balancedTo !== latch;
  if (latch && !balancedElsewhere) {
    const at = ordered.findIndex((item) => item.routeKey === latch);
    if (at > 0) {
      const latchIsVoucher = isVoucherRoute(ordered[at].route);
      let floor = 0;
      if (options.burnExpiringFirst !== false) {
        while (floor < at) {
          const head = ordered[floor];
          const headIsVoucher = isVoucherRoute(head.route);
          const burnsToday = expiringToday(credits.get(head.routeKey), now);
          if (headIsVoucher === latchIsVoucher && !burnsToday && !balanceAnchors.has(head.routeKey) && !ranksBefore(head, ordered[at], now)) break;
          floor += 1;
        }
      } else {
        while (floor < at && isVoucherRoute(ordered[floor].route) !== latchIsVoucher) {
          floor += 1;
        }
      }
      if (floor < at) {
        // 把 latch 路由插到 floor 位（紧贴在「当日桶 / 更早到期」的头部块之后），其余相对次序不变。
        const item = ordered[at];
        ordered = [...ordered.slice(0, floor), item, ...ordered.slice(floor, at), ...ordered.slice(at + 1)];
      }
    }
  }
  paused.sort((a, b) => compareRank(a, b, now));
  ordered = applyBurnFirst(ordered, now, prefer).concat(fallback, paused);
  return ordered.map(({ routeKey, route, candidate, candidates, refusalMs }) => ({
    routeKey, route, candidate, candidates, ...(refusalMs > 0 ? { refusalMs } : {}),
  }));
}

// ── 本地优先烧某路由（burn-first，仅本机，不进提交）──────────────────────────
/*
 * ux-local：从 ~/.dsh/pool-burn-first.json 读 {"prefer":[routeKey,...]}，把列表里
 * 仍有余额且未熔断的路由按 prefer 相对序提到队首，先把它的积分烧完；remaining<=0
 * 或 quota/capacity/auth 熔断后自动失效，回落原 ordered 序。文件缺失 / 解析失败 /
 * prefer 为空 → 返回同一数组引用（inert，不产生新数组）。
 * 这是纯本地覆盖层：GitHub 上的 pool.js 不带这段（push 前剥离），配置文件在仓库外。
 */
const burnFirstCache = { at: 0, mtime: 0, prefer: [] };
// ux-v58：本地覆盖层也走统一解析（注入 → DSH_HOME → 宿主包）；解析不到时退回 cwd 下的
// 哨兵目录，宁可读不到配置文件（覆盖层 inert），也不去猜 ~/.dsh 造成跨目录脑裂。
// 注意必须惰性求值：模块 import 早于宿主 apply() 里的 configureDshHome 注入，
// 写成模块级 const 就会把「解析不到」那一刻的空结果永久缓存下来。
function burnFirstPath() {
  return join(dshHomeDir(), "pool-burn-first.json");
}

export function burnFirstList(now) {
  if (process.env.DSH_POOL_BURN_FIRST_DISABLE === "1") return []; // 自检/CI 关掉本地覆盖层，保证断言封闭性
  let st;
  const file = burnFirstPath();
  try { st = statSync(file); } catch { return []; }
  const mtime = st.mtimeMs ?? 0;
  if (mtime === burnFirstCache.mtime && now - burnFirstCache.at < 5_000) return burnFirstCache.prefer;
  burnFirstCache.at = now;
  burnFirstCache.mtime = mtime;
  burnFirstCache.prefer = [];
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    if (doc && Array.isArray(doc.prefer)) {
      for (const item of doc.prefer) {
        if (typeof item === "string" && item !== "") burnFirstCache.prefer.push(item);
      }
    }
  } catch {
    burnFirstCache.prefer = [];
  }
  return burnFirstCache.prefer;
}

function applyBurnFirst(ordered, now, prefer) {
  if (prefer.length === 0 || ordered.length < 2) return ordered;
  const picked = [];
  const rest = [];
  for (const entry of ordered) {
    const idx = prefer.indexOf(entry.routeKey);
    if (idx >= 0) {
      if (!breakerActive(entry.routeKey, now)) picked.push({ idx, entry });
      else rest.push(entry);
    } else {
      rest.push(entry);
    }
  }
  if (picked.length === 0) return ordered;
  picked.sort((a, b) => a.idx - b.idx);
  return picked.map((x) => x.entry).concat(rest);
}

/** 全池参考顺序，未限定模型，不应用某个会话的粘性。 */
export function routeConsumptionOrder(options = {}) {
  const voucherFirst = options.voucherFirst ?? voucherFirstDefault;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  return consumptionOrder(options, voucherFirst, now, burnFirstList(now));
}

export function consumptionOrder(options, voucherFirst, now, prefer) {
  const items = registry.map((entry) => ({
    routeKey: entry.route.key, route: entry.route, index: entry.index, entry,
  }));
  const { ready, fallback } = rankedRoutes(items, voucherFirst, now);
  const balanced = options.balanceCredits === false ? ready
    : applyCreditBalance(ready, { mutate: options.mutate === true, now }).ordered;
  const burned = applyBurnFirst(balanced, now, prefer).concat(fallback);
  const activeBurnKeys = new Set(ready.filter((item) => prefer.includes(item.routeKey)).map((item) => item.routeKey));
  return burned.map((item) => ({
    entry: item.entry,
    route: item.route,
    routeKey: item.routeKey,
    burnFirst: activeBurnKeys.has(item.routeKey),
    expiringToday: expiringToday(credits.get(item.routeKey), now),
  }));
}
/**
 * 记忆抽取用的跨模型尝试顺序：免费模型组优先，其次付费组按最快过期升序。
 * 返回与 orderedRoutesFor 相同的条目形状，forwardChat 的转发循环不用改。
 */

export function hindsightAutoOrder(view) {
  const mergedView = { ...(view ?? {}), merge: true };
  const groups = mergedModelGroups(mergedView);
  const now = Date.now();
  const expiryOf = (routeKey) => {
    const credit = poolRouteCredits(routeKey);
    const expiry = credit?.expiryMs;
    return expiry > now ? expiry : Number.MAX_SAFE_INTEGER;
  };
  const paid = groups
    .filter((group) => group.free !== true)
    .map((group) => ({
      group,
      expiry: group.routes && group.routes.length > 0
        ? Math.min(...group.routes.map(expiryOf))
        : Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.expiry - b.expiry || (a.group.order ?? 0) - (b.group.order ?? 0));
  const orderedGroups = [...groups.filter((group) => group.free === true), ...paid.map((item) => item.group)];
  const seen = new Set();
  const order = [];
  for (const group of orderedGroups) {
    for (const entry of orderRoutesForGroup(group, mergedView)) {
      const key = entry.routeKey + "|" + String(entry.candidate?.id ?? "");
      if (seen.has(key)) continue;
      seen.add(key);
      order.push(entry);
    }
  }
  // 跨模型选路时，因内容拒答暂停的候选要排在所有模型的正常候选之后。
  return [...order.filter((entry) => !entry.refusalMs), ...order.filter((entry) => entry.refusalMs)];
}

export function freeAutoOrder(view) {
  const mergedView = { ...(view ?? {}), merge: true };
  const groups = freeModelGroups(mergedView);
  const seen = new Set();
  const order = [];
  for (const group of groups) {
    for (const entry of orderRoutesForGroup(group, mergedView)) {
      if (entry.candidate?.free !== true || entry.route?.voucher === true) continue;
      const key = entry.routeKey + "|" + String(entry.candidate?.id ?? "");
      if (seen.has(key)) continue;
      seen.add(key);
      order.push(entry);
    }
  }
  // 严格只走免费候选，绝不追加付费组；因内容拒答暂停的候选排在正常免费候选之后。
  return [...order.filter((entry) => !entry.refusalMs), ...order.filter((entry) => entry.refusalMs)];
}

// 只看当前模型仍有权限使用的渠道。已在冷却的备选也参与计算最早重试时间。
export function modelCooling(modelId, view) {
  const groups = modelId === FREE_AUTO_MODEL
    ? freeModelGroups({ ...view, merge: true })
    : modelId === HINDSIGHT_AUTO_MODEL
      ? mergedModelGroups({ ...view, merge: true })
      : [resolvePoolModelGroup(modelId, view)].filter(Boolean);
  const keys = new Set();
  let denied = false;
  for (const group of groups) {
    const blocked = new Set(modelAccessDenials(group).map(item => item.key));
    if (blocked.size) denied = true;
    for (const key of group.candidates.keys()) if (!blocked.has(key)) keys.add(key);
  }
  const cooling = breakerReport().filter(item => keys.has(item.route));
  return { denied, cooling, allCooling: keys.size > 0 && cooling.length === keys.size };
}

// 同一路由须同时满足本地窗口与上游冷却，不同路由取最早可重试的一个。
// 并发槽位没有准确释放时间，3 秒仅为重新查询的建议间隔。

// 只在还有不同渠道、且其本地并发和开窗闸门允许时缩短等待。此处不预占名额。
export function hasReadyBackup(order, current) {
  for (let i = order.indexOf(current) + 1; i < order.length; i++) {
    const { route, routeKey, refusalMs } = order[i];
    // 正在暂停的候选多半还会拒答，不能为了它提前放弃当前路由。
    if (refusalMs || routeKey === current.routeKey || routeLimitActive(routeKey)) continue;
    if (route.maxInflight > 0 && inflightCountOf(routeKey) >= route.maxInflight) continue;
    if (routeWindowWaitMs(route) === 0) return true;
  }
  return false;
}
