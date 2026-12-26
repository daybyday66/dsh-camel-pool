export const latches = new Map();

/** 任务粘性：让 poolId 下次优先走 routeKey。 */
export function setLatch(poolId, routeKey) {
  if (!poolId || !routeKey) return;
  latches.set(String(poolId), String(routeKey));
}

export function latchOf(poolId) {
  return latches.get(String(poolId));
}

/**
 * 某路由额度耗尽/熔断后，清掉所有指向它的任务粘性。
 * 下一次请求会自然按「最早过期优先」走到下一条路由，不会中断当前这一轮思考。
 */
export function releaseLatchesForRoute(routeKey) {
  let removed = 0;
  for (const [poolId, key] of latches) {
    if (key === routeKey) {
      latches.delete(poolId);
      removed += 1;
    }
  }
  return removed;
}
