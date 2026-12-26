import { breakers, consecutiveCapacityFails, modelDenials, modelRefusals, rateStreaks, routePerf } from "./circuit-breaker.js";
import { creditRefreshInFlight, creditSampleAt, credits } from "./credits-service.js";
import { routeDiagnostics } from "./model-catalog.js";
import { inflight, openWindows, routeGenerations, routeOpenWindows, seedRouteOpenWindowFromLog } from "./rate-gate.js";
import { latches } from "./route-latches.js";
import { balanceCurrent } from "./route-selector.js";
import { entryOf, notifyRoutesChanged, registry } from "./route-table.js";
import { assertRoute } from "../drivers/contract.js";
import { registerPlatformMeta } from "../shared/usage.js";
import { restoreAccountHold } from "../state/account-holds.js";

let nextIndex = 0;

// Conventional providers reload their own account in place. An automatic
// driver gets an opaque owner per mount, even if its kind matches a provider.
function ownerOf(route) {
  return JSON.stringify([route.kind, route.providerId ?? route.key, route.channelId ?? route.key]);
}

function resetSlot(key, removed) {
  routeGenerations.set(key, (routeGenerations.get(key) ?? 0) + 1);
  routePerf.delete(key);
  inflight.delete(key);
  creditRefreshInFlight.delete(key);
  creditSampleAt.delete(key);
  credits.delete(key);
  breakers.delete(key);
  consecutiveCapacityFails.delete(key);
  rateStreaks.delete(key);
  modelDenials.delete(key);
  modelRefusals.delete(key);
  routeDiagnostics.delete(key);
  for (const [poolId, routeKey] of latches) {
    if (routeKey === key) latches.delete(poolId);
  }
  // Keep physical rate windows across reloads of the same account.
  if (!removed) return;
  openWindows.delete(key);
  for (const [tier, routeKey] of balanceCurrent) {
    if (routeKey === key) balanceCurrent.delete(tier);
  }
}

/**
 * 注册一条可路由的渠道。先核对归属，再写元数据、失效缓存或通知宿主。
 * 自动挂载在一次同步提交中交接注册句柄，监听器可立即重入或卸载。
 */
export function registerPoolRoute(route, { owner, previous, onCommit } = {}) {
  assertRoute(route);
  owner ??= ownerOf(route);
  const current = entryOf(route.key);
  if (current && (current.owner !== owner || (previous && current.route !== previous))) {
    throw Object.assign(new Error("duplicate route key: " + route.key), { code: "DUPLICATE_ROUTE_KEY" });
  }
  const old = previous && entryOf(previous.key);
  if (previous && (old?.route !== previous || old.owner !== owner)) {
    throw new Error("stale route replacement: " + previous.key);
  }
  const wins = routeOpenWindows(route);
  const maxSpan = wins.reduce((m, w) => Math.max(m, w.windowMs), 0);
  const hold = restoreAccountHold(route);
  const replaced = old ?? current;
  const entry = { route, owner, index: replaced?.index ?? nextIndex++ };
  const remove = () => entryOf(route.key) === entry && unregisterPoolRoute(route.key, route);
  registerPlatformMeta(route);
  if (replaced) {
    registry[registry.indexOf(replaced)] = entry;
    if (replaced.route.key !== route.key) resetSlot(replaced.route.key, true);
  } else {
    registry.push(entry);
  }
  resetSlot(route.key, false);
  if (hold) {
    breakers.set(route.key, { kind: "quota", reason: "account-restricted", ...hold });
    rateStreaks.set(route.key, { until: hold.at + hold.ttlMs, count: 1 });
  }
  if (maxSpan >= 5 * 60_000) seedRouteOpenWindowFromLog(route.key, maxSpan);
  onCommit?.(remove);
  notifyRoutesChanged();
  return remove;
}

/** 多槽位 provider 可跳过单个归属冲突，其余错误仍交由调用方处理。 */
export function tryRegisterPoolRoute(route, logger) {
  try {
    return registerPoolRoute(route);
  } catch (error) {
    if (error?.code !== "DUPLICATE_ROUTE_KEY") throw error;
    logger?.warn?.("dsh-pool: 路由 key 冲突，跳过 " + route.key);
    return undefined;
  }
}

/** 注销路由；传 route 时只在同一条实例上生效，避免旧渠道下线踢掉新渠道。 */
export function unregisterPoolRoute(key, route) {
  const at = registry.findIndex((item) => item.route.key === key && (!route || item.route === route));
  if (at < 0) return false;
  registry.splice(at, 1);
  resetSlot(key, true);
  notifyRoutesChanged();
  return true;
}
