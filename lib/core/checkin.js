import { join } from "node:path";
import { resolveDshHome } from "../channel-registry.js";
import { briefMessage } from "../shared/http.js";
import { rollRegistryExpiry } from "../shared/expiry-registry.js";
import { loadState, saveState, RETRY_FILE } from "../state/migrations.js";
import { singleFlight } from "../state/single-flight.js";
import { claimCustomCheckin, hasCustomCheckin, isCurrentCustomProbe } from "../drivers/custom-credits.js";
import { claimPayload } from "../drivers/checkin-status.js";
import { channelCapabilities, isLocalChannel, mountedCheckin, normalizeClaim } from "../drivers/channel-status.js";
import { poolRouteCredits, refreshClaimedCredits } from "./credits-service.js";
import { entryOf } from "./route-table.js";
import { fetchRoute, freshCachedLoopbackHeaders, invalidateProbes, loopbackBaseStrict, sessionKey, setFirstBaseHandler } from "./loopback.js";

/** 签到补领队列：未到账 / 窗口未开时排队，到点由后台 sweep 自动重试（仅 qoder / trae）。 */
function retryFilePath() {
  return join(resolveDshHome(), RETRY_FILE);
}
let outcomeVersion = 0;

// 同批探针惰性共用一次读取，发生写入后重新取值。
export function retrySnapshot() {
  let version, snapshot;
  return () => {
    if (version !== outcomeVersion) {
      snapshot = readRetryDoc();
      version = outcomeVersion;
    }
    return snapshot;
  };
}

let retryObserver = () => {};
export function noteClaimOutcome(channel, payload, startedOn) {
  if (!isCurrentCustomProbe(channel)) return;
  invalidateProbes(channel);
  if (channel?.id && claimPayload(payload, channel.kind)?.state === "claimed") {
    refreshClaimedCredits(channel.id);
  }
  // 午夜前发出的结果仍要让余额缓存失效，但不能替第二天记一次领取或失败。
  if (startedOn !== undefined && startedOn !== dayKeyOf()) return;
  try { retryObserver(channel, payload); } catch {}
}
export function dayKeyOf() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }
function next1005() {
  const now = Date.now();
  const s = new Date(now + 8 * 3600 * 1000);
  const at = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate(), 10, 5, 0, 0) - 8 * 3600 * 1000;
  return now < at ? at : at + 24 * 3600 * 1000;
}
function today2350() {
  const s = new Date(Date.now() + 8 * 3600 * 1000);
  return Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate(), 23, 50, 0, 0) - 8 * 3600 * 1000;
}
function freshRetryDoc() { return { version: 1, updatedAt: "", days: {}, pending: {} }; }
export function readRetryDoc() {
  try {
    const raw = loadState(retryFilePath(), freshRetryDoc);
    for (const [date, rows] of Object.entries(raw.days)) {
      if (!rows || typeof rows !== "object" || Array.isArray(rows)) delete raw.days[date];
    }
    const keys = Object.keys(raw.days).sort();
    for (const old of keys.slice(0, Math.max(0, keys.length - 7))) delete raw.days[old];
    // ux-v58：pending 只保留「今天的、还没撞上限的」条目。
    // 旧实现只裁 days（保留最近 7 天），pending 永不清理 —— 于是 qoder1 那条
    // {day:"2026-11-22", attempts:24} 在每一轮 sweep 里都被当成「今天待补领」：
    // 它的 day 不是今天，于是 due 过滤里的 p.day === day 判据把 attempts 上限绕过去，
    // 每 30 分钟白打一次上游、每次都失败、积分永远不增。这就是「一直补领、积分不涨」的空转来源。
    const today = dayKeyOf();
    for (const [id, entry] of Object.entries(raw.pending)) {
      const okDay = entry && typeof entry === "object" && entry.day === today;
      const okAttempts = entry && Number.isFinite(entry.attempts) && entry.attempts < 24;
      const hitCap = entry && Number.isFinite(entry.attempts) && entry.attempts >= 24;
      if (okDay && hitCap && !raw.days[today]?.[id]) {
        if (!raw.days[today] || typeof raw.days[today] !== "object" || Array.isArray(raw.days[today])) {
          raw.days[today] = {};
        }
        raw.days[today][id] = {
          state: "exhausted",
          at: typeof entry.lastAt === "string" ? entry.lastAt : "",
          attempts: entry.attempts,
        };
      }
      if (!okDay || !okAttempts) delete raw.pending[id];
    }
    return raw;
  } catch { return freshRetryDoc(); }
}
function writeRetryDoc(doc) {
  try {
    doc.updatedAt = new Date().toISOString();
    saveState(retryFilePath(), doc);
    outcomeVersion++;
  } catch { /* 下一轮重新读盘，不影响本轮签到结果 */ }
}
export function observeClaimOutcome(channel, payload) {
  const kind = channel && channel.kind;
  const effective = claimPayload(payload, kind);
  const state = effective && effective.state;
  const id = channel && channel.id ? channel.id : "unknown";
  const day = dayKeyOf();
  const at = new Date().toISOString();
  const doc = readRetryDoc();
  if (!doc.days[day]) doc.days[day] = {};
  const adapter = channelCapabilities(kind);
  const reconcile = adapter.mounted?.reconciliation;
  const previous = doc.days[day][id]?.state;
  // 迟到的验证回调或复查断连不能撤销当天的成功。面板仍按当前账号的实时状态显示。
  if (previous === "done" && (reconcile || (adapter.accountReceipt && state === "failed"))) return;
  const prev = doc.pending && doc.pending[id];
  const clear = () => { if (doc.pending && doc.pending[id]) delete doc.pending[id]; };
  const confirmed = state === "claimed" || state === "already-claimed" || state === "done";
  // 每轮可以只读复查。状态未变时保留首次尝试时间，不重复改写当天账本。
  if (reconcile && previous === "attempted" && !prev && !confirmed && state !== "unsupported") return;
  if (confirmed) {
    doc.days[day][id] = { state: "done", at, attempts: prev ? prev.attempts : 0 };
    clear();
    // ux-v55：签到真到账（credited>0）后，把登记的到期日往后推 1 天（+100 积分晚一天过期）。
    if (state === "claimed" && typeof effective.credited === "number" && effective.credited > 0) {
      try { rollRegistryExpiry(id, 1); } catch {}
    }
  } else if (state === "signed-out" || state === "manual-required" || state === "disabled" || state === "unavailable") {
    if (!adapter.retry) {
      doc.days[day][id] = { state: "attempted", at };
    }
    clear();
  } else if (state === "unsupported") {
    if (adapter.retry === "window" && Date.now() < next1005()) {
      doc.pending[id] = { id, kind, day, reason: "unsupported", firstAt: prev ? prev.firstAt : at, lastAt: at, nextAt: next1005(), attempts: prev ? prev.attempts : 0 };
    } else {
      doc.days[day][id] = { state: "unsupported", at };
      clear();
    }
  } else if (state === "pending" || state === "retryable" || state === "failed") {
    if (!adapter.retry) {
      doc.days[day][id] = { state: "attempted", at };
      clear();
      writeRetryDoc(doc);
      return;
    }
    let nextAt;
    if (adapter.retry === "window" && Number.isFinite(payload.retryAt)) nextAt = payload.retryAt;
    else if (adapter.retry === "window") nextAt = next1005();
    else nextAt = Date.now() + 20 * 60 * 1000;
    const cutoff = today2350();
    if (nextAt > cutoff) nextAt = cutoff;
    const attempts = (prev ? prev.attempts : 0) + 1;
    if (attempts >= 24) {
      doc.days[day][id] = { state: "exhausted", at, attempts };
      clear();
      writeRetryDoc(doc);
      return;
    }
    doc.pending[id] = { id, kind, day, reason: state, message: typeof payload.message === "string" ? payload.message.slice(0, 200) : undefined, firstAt: prev ? prev.firstAt : at, lastAt: at, nextAt, attempts };
  } else return;
  writeRetryDoc(doc);
  // 用户可能已在官方客户端领完。首次核对成功才刷新已有余额，未加载时不额外请求。
  if (reconcile && state === "already-claimed") {
    const route = mountedCheckinRoute(channel);
    if (route && poolRouteCredits(route.key)) refreshClaimedCredits(id);
  }
}
// 仅在显式登记的内置渠道上调用宿主内的领取方法。不给驱动回环登录信息。
function mountedCheckinRoute(channel) {
  const key = mountedCheckin(channel.kind)?.key(channel.id);
  if (!key) return;
  const route = entryOf(key)?.route;
  if (route?.kind === channel.kind && route.channelId === channel.id &&
      !route.panel?.readOnly && typeof route.claimCheckin === "function") return route;
}

function settledForSweep(channel, row) {
  if (!row) return false;
  if (row.state === "done" || row.state === "unsupported" || row.state === "exhausted") return true;
  const adapter = channelCapabilities(channel.kind);
  // 已尝试过的普通渠道停止自动领取。只读核对渠道下一轮仍可查询。
  return row.state === "attempted" && !adapter.retry && !adapter.mounted?.reconciliation;
}

/** 后台补领扫描：尊重 autoCheckin / disabledChannels，覆盖全部可签到渠道的每日幂等首签及 qoder/trae 补领队列。 */
export async function runCheckinRetrySweep(deps, running = () => true) {
  try {
    const prefs = typeof deps.prefs === "function" ? deps.prefs() : {};
    if (prefs.autoCheckin !== true) return;
    const disabled = new Set(Array.isArray(prefs.disabledChannels) ? prefs.disabledChannels : []);
    const snapshot = retrySnapshot();
    const doc = snapshot();
    const day = dayKeyOf();
    const now = Date.now();
    const due = (typeof deps.channels === "function" ? deps.channels() : []).filter((ch) => {
      if (!ch || ch.disabled === true || disabled.has(ch.id)) return false;
      if (isLocalChannel(ch) && !hasCustomCheckin(ch)) return false;
      if (settledForSweep(ch, doc.days?.[day]?.[ch.id])) return false;
      if (!channelCapabilities(ch.kind).retry) return true;
      const p = doc.pending && doc.pending[ch.id];
      // ux-v58：上限只认 attempts，不再要求 p.day === day —— 跨天残留的旧条目
      // 已被 readRetryDoc 清掉，这里再兜一层，避免任何形态的「永不到期」记录空转。
      if (p && Number.isFinite(p.attempts) && p.attempts >= 24) return false;
      if (p && Number.isFinite(p.nextAt) && p.nextAt > now) return false;
      return true;
    });
    if (due.length === 0) return;
    const base = loopbackBaseStrict();
    for (const ch of due) {
      if (!running() || day !== dayKeyOf()) break;
      const mounted = mountedCheckinRoute(ch);
      if (!mounted && !base && !hasCustomCheckin(ch)) continue;
      // 扫描期间其它请求可能已经完成本渠道的领取或触达当日上限。
      if (settledForSweep(ch, snapshot().days?.[day]?.[ch.id])) continue;
      const enabled = () => {
        if (!running() || ch.disabled === true) return false;
        const current = deps.prefs();
        return current.autoCheckin === true && !current.disabledChannels?.includes(ch.id);
      };
      if (mounted && !enabled()) continue;
      try { await autoClaim(ch, mounted ? { mounted, enabled } : { base, headers: freshCachedLoopbackHeaders() }); }
      catch { /* 单飞任务已记录失败，下次按队列重试。 */ }
    }
  } catch {}
}

// 自动扇出与后台补领同时到达时，只写一次结果。交互验证、只读确认、手动操作始终独立。
const pendingClaims = new Map();
const reconciliationDay = new WeakMap();

export function autoClaim(channel, { base, headers, mounted, enabled }) {
  const driver = mountedCheckin(channel.kind);
  if (driver?.reconciliation && (!mounted || typeof enabled !== "function")) return Promise.resolve({ state: "unavailable" });
  const startedOn = dayKeyOf();
  // 跨日时即使昨天的只读请求尚未结束，今天也应立即重新查询。
  if (driver?.reconciliation && reconciliationDay.get(mounted) !== startedOn) {
    reconciliationDay.set(mounted, startedOn);
    pendingClaims.delete(mounted);
  }
  const key = mounted ?? JSON.stringify([startedOn, channel.id, channel.kind, channel.customRouteVersion, sessionKey(base, headers)]);
  const current = () => !mounted || (mountedCheckinRoute(channel) === mounted && (!enabled || enabled()));
  return singleFlight(pendingClaims, key, async () => {
    try {
      if (!current()) return { state: "unavailable" };
      let payload;
      if (mounted) payload = await driver.claim(mounted, () => startedOn === dayKeyOf() && current());
      else if (hasCustomCheckin(channel)) payload = await claimCustomCheckin(channel);
      else payload = await fetchRoute(channel.checkinPath, { method: "POST", timeoutMs: 25000, base, headers });
      if (current()) noteClaimOutcome(channel, payload, startedOn);
      return payload;
    } catch (error) {
      if (current()) noteClaimOutcome(channel, { state: "failed", message: briefMessage(error) }, startedOn);
      throw error;
    }
  });
}

// 聚焦和重开面板时只核对指定的验证渠道。其它行只取当天账本，不能通过 GET 触发领取。
export async function readVerificationRows(deps, id) {
  const day = dayKeyOf();
  const prefs = deps.prefs();
  if (prefs.autoCheckin !== true) return [];
  const channels = deps.channels().filter(ch => !ch.disabled && !prefs.disabledChannels?.includes(ch.id)
    && (!isLocalChannel(ch) || hasCustomCheckin(ch)));
  const target = channels.find(ch => ch.id === id);
  if (!target || !mountedCheckin(target.kind)?.reconciliation) return [];
  const mounted = mountedCheckinRoute(target);
  if (!mounted) return [];
  const enabled = () => {
    const current = deps.prefs();
    return current.autoCheckin === true && !current.disabledChannels?.includes(id) && dayKeyOf() === day;
  };
  const payload = await autoClaim(target, { mounted, enabled }).catch(() => ({ state: "failed" }));
  if (!enabled() || mountedCheckinRoute(target) !== mounted || payload.state === "unavailable") return [];
  const ledger = readRetryDoc().days[day] ?? {};
  const results = [];
  for (const ch of channels) {
    const { id, displayName } = ch;
    if (ch === target) {
      if (payload.state === "unsupported") continue;
      const row = normalizeClaim(ch, payload);
      if (row.state === "manual" && payload.reward) row.reward = payload.reward;
      if (row.state === "failed") row.note = "暂时无法核对今日积分";
      results.push(row);
    } else {
      const state = ledger[id]?.state;
      if (state === "unsupported") continue;
      results.push({ id, displayName, state: state === "done" ? "done" : state === "exhausted" ? "failed" : "pending" });
    }
  }
  return results;
}

/** 并发签掉一条渠道；**永不抛**，失败也变成一条结果。 */
export async function claimOne(channel, options = {}) {
  const startedOn = dayKeyOf();
  const base = options.base ?? loopbackBaseStrict();
  const headers = options.headers;
  if (options.disabled === true || channel.disabled === true) {
    return { id: channel.id, displayName: channel.displayName, state: "unsupported", note: "渠道已禁用" };
  }
  // 从百度搭子切回面板时只查状态，不能因窗口聚焦再发一次领取请求。
  if (options.confirmOnly) {
    if (!channelCapabilities(channel.kind).confirm) return normalizeClaim(channel, { state: "unsupported" });
    try {
      const ci = await fetchRoute(channel.checkinPath, { base, headers });
      if (ci?.checkedIn === true) {
        const done = { state: "already-claimed" };
        refreshClaimedCredits(channel.id);
        noteClaimOutcome(channel, done, startedOn);
        return normalizeClaim(channel, done);
      }
      return normalizeClaim(channel, { state: ci?.claimable === true ? "manual-required" : "failed",
        message: ci?.message || "暂时无法核对百度搭子签到" });
    } catch (error) {
      return normalizeClaim(channel, undefined, error);
    }
  }
  // custom 默认没有签到；声明了签到探针（如 astron / 讯飞 AStudio）的条目走对应探针。
  if (isLocalChannel(channel)) {
    if (hasCustomCheckin(channel)) {
      try {
        const payload = await claimCustomCheckin(channel);
        noteClaimOutcome(channel, payload, startedOn);
        return normalizeClaim(channel, payload);
      } catch (error) {
        noteClaimOutcome(channel, { state: "failed", message: briefMessage(error) }, startedOn);
        return normalizeClaim(channel, undefined, error);
      }
    }
    return { id: channel.id, displayName: channel.displayName, state: "unsupported", note: "自定义路由没有签到" };
  }
  try {
    const verification = channelCapabilities(channel.kind).verification ? options.verification : undefined;
    const payload = await fetchRoute(channel.checkinPath, { method: "POST", timeoutMs: 25000, base, headers, verification });
    noteClaimOutcome(channel, payload, startedOn);
    return normalizeClaim(channel, payload);
  } catch (error) {
    noteClaimOutcome(channel, { state: "failed", message: briefMessage(error) }, startedOn);
    return normalizeClaim(channel, undefined, error);
  }
}

/** 并发签掉所有渠道（部分失败不影响其他）。 */
export async function claimChannels(channels, options = {}) {
  const base = options.base ?? loopbackBaseStrict();
  const headers = options.headers;
  const disabled = options.disabledChannels instanceof Set ? options.disabledChannels : undefined;
  return Promise.all(channels.map((channel) => claimOne(channel, {
    base, headers, disabled: disabled ? disabled.has(channel.id) : channel.disabled === true,
    verification: options.interactive === true && channelCapabilities(channel.kind).verification ? { action: "prepare" } : undefined,
  })));
}

export function startCheckinRetry(ctx, deps) {
  let stopped = false;
  retryObserver = observeClaimOutcome;
  let busy = false;
  const sweep = () => {
    if (stopped || busy) return;
    busy = true;
    runCheckinRetrySweep(deps, () => !stopped)
      .catch(error => ctx.logger?.warn?.("dsh-connect: 补签暂不可用", error))
      .finally(() => { busy = false; });
  };
  let initial = setTimeout(sweep, 15000);
  initial.unref?.();
  const timer = setInterval(sweep, 20 * 60 * 1000);
  timer.unref?.();
  setFirstBaseHandler(() => {
    clearTimeout(initial);
    initial = setTimeout(sweep, 200);
    initial.unref?.();
  });
  ctx.effect(() => () => {
    stopped = true;
    clearTimeout(initial);
    clearInterval(timer);
    setFirstBaseHandler(null);
    pendingClaims.clear();
    retryObserver = () => {};
  });
}
