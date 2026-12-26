import { breakers, consecutiveCapacityFails, modelDenials, modelRefusals, rateStreaks, routePerf } from "./circuit-breaker.js";
import { creditRefreshInFlight, creditSampleAt, credits } from "./credits-service.js";
import { routeDiagnostics } from "./model-catalog.js";
import { inflight, openWindows, routeGenerations, routeOpenWindows, seedRouteOpenWindowFromLog } from "./rate-gate.js";
import { latches } from "./route-latches.js";
import { balanceCurrent } from "./route-selector.js";
import { bumpTopologyVersion, notifyRoutesChanged, registry } from "./route-table.js";
import { acceptDriverRoute } from "../drivers/legacy-adapter.js";
import { registerPlatformMeta } from "../shared/usage.js";
import { restoreAccountHold } from "../state/account-holds.js";

let nextIndex = 0;

/**
 * 注册一条可路由的渠道。
 * route = {key, kind, providerId, channelId, displayName, priority, voucher,
 *          chatUrl(), token(), models(), hidden(), status(), credits()}
 */
export function registerPoolRoute(route) {
  acceptDriverRoute(route);
  registerPlatformMeta(route);
  const entry = { route, index: nextIndex++ };
  const at = registry.findIndex((item) => item.route.key === route.key);
  if (at >= 0) {
    entry.index = registry[at].index;
    registry[at] = entry;
  } else {
    registry.push(entry);
  }
  routeGenerations.set(route.key, (routeGenerations.get(route.key) ?? 0) + 1);
  bumpTopologyVersion();
  routePerf.delete(route.key);
  inflight.delete(route.key);
  creditRefreshInFlight.delete(route.key);
  creditSampleAt.delete(route.key);
  credits.delete(route.key);
  breakers.delete(route.key);
  consecutiveCapacityFails.delete(route.key);
  rateStreaks.delete(route.key);
  modelDenials.delete(route.key);
  modelRefusals.delete(route.key);
  const hold = restoreAccountHold(route);
  if (hold) {
    breakers.set(route.key, { kind: "quota", reason: "account-restricted", ...hold });
    rateStreaks.set(route.key, { until: hold.at + hold.ttlMs, count: 1 });
  }
  for (const [poolId, routeKey] of latches) {
    if (routeKey === route.key) latches.delete(poolId);
  }
  const wins = routeOpenWindows(route);
  const maxSpan = wins.reduce((m, w) => Math.max(m, w.windowMs), 0);
  if (maxSpan >= 5 * 60_000) seedRouteOpenWindowFromLog(route.key, maxSpan);
  notifyRoutesChanged();
  return () => unregisterPoolRoute(route.key, route);
}

/** 注销路由；传 route 时只在同一条实例上生效，避免旧渠道下线踢掉新渠道。 */
export function unregisterPoolRoute(key, route) {
  const at = registry.findIndex((item) => item.route.key === key && (!route || item.route === route));
  if (at < 0) return false;
  registry.splice(at, 1);
  credits.delete(key);
  breakers.delete(key);
  consecutiveCapacityFails.delete(key);
  rateStreaks.delete(key);
  modelDenials.delete(key);
  modelRefusals.delete(key);
  routeGenerations.set(key, (routeGenerations.get(key) ?? 0) + 1);
  bumpTopologyVersion();
  routePerf.delete(key);
  openWindows.delete(key);
  inflight.delete(key);
  creditRefreshInFlight.delete(key);
  // 注销时同步清掉粘性 latch 与采样时间戳：否则 pool.latches 会永久暴露已下线路由。
  for (const [poolId, routeKey] of latches) {
    if (routeKey === key) latches.delete(poolId);
  }
  creditSampleAt.delete(key);
  routeDiagnostics.delete(key); // ux-v30: 注销不同步清诊断会留幽灵条目
  // ux-v47：注销同时清均衡偏好，否则同档剩下的路由会一直对一条已下线的 routeKey 记状态。
  for (const [tier, routeKey] of balanceCurrent) {
    if (routeKey === key) balanceCurrent.delete(tier);
  }
  notifyRoutesChanged();
  return true;
}
