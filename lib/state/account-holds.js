import { dshHomeDir } from "../shared/dsh-home.js";
import { logPoolEvent, recentLogLines } from "./route-log.js";
import { join } from "node:path";
import { ACCOUNT_HOLD_TTL_MS, HOLD_FILE, loadState, saveState } from "./migrations.js";

// ── 账号级暂停的跨重载持久化 ────────────────────────────────────────────
/**
 * 200109 这类「账号被临时限制」不能只记在内存里：breakers 是内存表，
 * registerPoolRoute 会清掉旧标记，热重载/重启后的第一笔普通请求就会再去探测上游，
 * 在受限期内再撞一次 200109（12-23 10:28、11:53 两次都紧跟在重新加载之后）。
 *
 * 这里把 account-restricted 写进 $DSH_HOME/.pool-account-holds.json，只对显式声明
 * `persistAccountRestriction: true` 的路由生效（目前只有小浣熊）。其它渠道/测试假路由的
 * 内存熔断语义不变。文件里只有路由 key、时间戳和时长，没有任何凭据或响应内容。
 * 手动「解除冷却」会在 dismissed 里记下解除时间并删掉 hold，之后重载不会拿旧日志把
 * 已解除的暂停复活；状态文件缺失时，才回退到 .pool-route.log 找最近一条 200109 记录重建。
 */
const ACCOUNT_HOLD_LOG_TAIL_BYTES = 2 * 1024 * 1024;

function accountHoldPath() {
  return join(dshHomeDir(), HOLD_FILE);
}

export function readAccountHolds() {
  const empty = () => ({ version: 1, holds: {}, dismissed: {} });
  try { return loadState(accountHoldPath(), empty); }
  catch { return empty(); }
}

export function writeAccountHolds(doc) {
  try { saveState(accountHoldPath(), doc); }
  catch { /* 持久化失败不影响内存熔断 */ }
}

/** 把当前内存里的 account-restricted 记录落盘（由 noteRouteFailure 在记下暂停后调用）。 */
export function persistAccountHold(routeKey, hit) {
  if (hit?.reason !== "account-restricted") return;
  const doc = readAccountHolds();
  doc.holds[routeKey] = { reason: "account-restricted", at: hit.at, ttlMs: hit.ttlMs ?? ACCOUNT_HOLD_TTL_MS };
  delete doc.dismissed[routeKey];
  writeAccountHolds(doc);
}

function recentRestrictionFromLog(routeKey, now) {
  const routeNeedle = JSON.stringify(routeKey);
  let latest = null;
  for (const line of recentLogLines(ACCOUNT_HOLD_LOG_TAIL_BYTES)) {
    if (!line || !line.includes(routeNeedle)) continue;
    if (!line.includes('"ev":"route-fail"') && !line.includes('"ev":"stream-quota"')) continue;
    try {
      const doc = JSON.parse(line);
      if (doc?.route !== routeKey) continue;
      if (doc.ev !== "route-fail" && doc.ev !== "stream-quota") continue;
      const restricted = doc.scope === "account-restricted" || (typeof doc.error === "string" && doc.error.includes("200109"));
      if (!restricted) continue;
      const t = Date.parse(doc.at);
      if (Number.isFinite(t) && t <= now && (latest === null || t > latest)) latest = t;
    } catch {
      /* 忽略坏行 */
    }
  }
  return latest;
}

/**
 * registerPoolRoute 清空内存熔断后调用：先看状态文件里的 hold 是否仍在时长内，
 * 没有可用记录时再看日志里最近一次 200109（且晚于手动解除时间、距今不足 3 小时）。
 * 恢复成功后写一条 account-hold-restore 事件，便于在 .pool-route.log 核对。
 */
export function restoreAccountHold(route) {
  if (route?.persistAccountRestriction !== true) return false;
  const now = Date.now();
  const doc = readAccountHolds();
  const saved = doc.holds[route.key];
  const dismissedAt = Number(doc.dismissed?.[route.key]) || 0;
  let restored = null;
  let source = "";
  if (saved && typeof saved === "object" && Number.isFinite(saved.at) && saved.at <= now) {
    const ttlMs = Number.isFinite(saved.ttlMs) && saved.ttlMs > 0 ? saved.ttlMs : ACCOUNT_HOLD_TTL_MS;
    if (saved.at > dismissedAt && now - saved.at < ttlMs) {
      restored = { at: saved.at, ttlMs };
      source = "state";
    } else {
      // 过期短暂停不能借同一条日志重新获得三小时。
      doc.dismissed[route.key] = Math.max(saved.at, dismissedAt);
      delete doc.holds[route.key];
      writeAccountHolds(doc);
    }
  }
  if (restored === null) {
    const logAt = recentRestrictionFromLog(route.key, now);
    if (logAt !== null && logAt > Math.max(dismissedAt, Number(saved?.at) || 0) && now - logAt < ACCOUNT_HOLD_TTL_MS) {
      restored = { at: logAt, ttlMs: ACCOUNT_HOLD_TTL_MS };
      source = "log";
      doc.holds[route.key] = { reason: "account-restricted", at: logAt, ttlMs: ACCOUNT_HOLD_TTL_MS };
      delete doc.dismissed[route.key];
      writeAccountHolds(doc);
    }
  }
  if (restored === null) return false;

  try {
    logPoolEvent({ ev: "account-hold-restore", route: route.key, source, leftMs: restored.at + restored.ttlMs - now });
  } catch {
    /* 诊断日志失败不影响恢复 */
  }
  return restored;
}

/** 限制已自然到期且对话真的成功了：顺手清掉磁盘上那条过期记录。 */
export function forgetExpiredAccountHold(routeKey) {
  const now = Date.now();
  const doc = readAccountHolds();
  const saved = doc.holds[routeKey];
  if (!saved || typeof saved !== "object") return;
  const ttlMs = Number.isFinite(saved.ttlMs) && saved.ttlMs > 0 ? saved.ttlMs : ACCOUNT_HOLD_TTL_MS;
  if (Number.isFinite(saved.at) && now - saved.at < ttlMs) return;
  if (Number.isFinite(saved.at)) doc.dismissed[routeKey] = Math.max(saved.at, Number(doc.dismissed[routeKey]) || 0);
  delete doc.holds[routeKey];
  writeAccountHolds(doc);
}
