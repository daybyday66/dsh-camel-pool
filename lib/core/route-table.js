// ── 路由注册表 ───────────────────────────────────────────────────────────

export const registry = [];

export let topologyVersion = 0;
export const indexedTurnCache = new Map();

const listeners = new Set();
export let providerActive = false;
export let voucherFirstDefault = false;

export function bumpTopologyVersion() {
  topologyVersion += 1;
  indexedTurnCache.clear();
}

/** 宿主收到通知可能同步重列。先失效目录，再广播，不重复触发池路由监听器。 */
export function emitCatalogChange(ctx) {
  bumpTopologyVersion();
  ctx.emit?.("llm/adapters-updated");
}

export function notifyRoutesChanged() {
  bumpTopologyVersion();
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* 面板刷新失败不能影响路由本身 */
    }
  }
}

/** 路由表变化（渠道上线/下线/目录刷新）时回调，用于让 DSH 重新拉模型列表。 */
export function onPoolRoutesChanged(fn) {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 主动通知「模型目录变了」：供后台动态拉清单的 provider 复用，不重新注册路由（避免清掉粘性锁/熔断）。 */
export function notifyPoolRoutesChanged() {
  notifyRoutesChanged();
}

/** 当前路由，按 (priority, 注册序) 排序 —— 仅用于展示与兜底，真实路由顺序见 orderedRoutesFor。 */
export function poolRoutes() {
  return registry
    .slice()
    .sort((a, b) => (a.route.priority ?? 0) - (b.route.priority ?? 0) || a.index - b.index)
    .map((item) => item.route);
}

export function entryOf(key) {
  return registry.find((item) => item.route.key === key);
}

// 一条路由可能没有并发上限，或与新实例共用 key。按对象跟踪实际请求的生命周期，
// 与按 key 计数、可能延迟归还的限流槽位分开。
const activeRoutes = new WeakMap();

/** @returns {() => void} Release once the response reader and usage tap have closed. */
export function retainRoute(route) {
  let state = activeRoutes.get(route);
  if (!state) {
    state = { count: 0, cleanups: [] };
    activeRoutes.set(route, state);
  }
  state.count++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--state.count) return;
    activeRoutes.delete(route);
    for (const cleanup of state.cleanups) {
      try { cleanup(); } catch { /* 单个驱动清理失败不影响已交付的响应 */ }
    }
  };
}

/** Run synchronously if idle, otherwise after the last attempt on this exact instance. */
export function afterRouteDrained(route, cleanup) {
  const state = activeRoutes.get(route);
  if (state) state.cleanups.push(cleanup);
  else cleanup();
}

/** 池 provider 是否启用（面板开关；关掉后模型列表为空，DSH 里就看不到积分池）。 */
export function setPoolProviderActive(active) {
  providerActive = active === true;
  bumpTopologyVersion();
  notifyRoutesChanged();
}

export function poolProviderActive() {
  return providerActive;
}

/** 面板里的"代金券优先"默认值；单次调用可用 opts.voucherFirst 覆盖。 */
export function setPoolVoucherPreference(on) {
  voucherFirstDefault = on === true;
  bumpTopologyVersion();
}

export function poolVoucherPreference() {
  return voucherFirstDefault;
}

/**
 * 「不同渠道的相同模型合并」开关。
 * 默认 true（历史行为）。关掉后每条路由的模型各自成为一个可选条目，
 * 名称带上渠道名 —— 这样某个合并后的模型失灵时，仍能手动挑到运行正常的路由。
 */
export let mergeModelsDefault = true;
export function setPoolMergePreference(on) {
  const next = on !== false;
  if (next === mergeModelsDefault) return;
  mergeModelsDefault = next;
  bumpTopologyVersion();
  notifyRoutesChanged();
}
export function poolMergePreference() {
  return mergeModelsDefault;
}

/** 「按性价比排序」开关：只影响模型列表顺序，不影响路由。 */
export let costFirstDefault = false;
export function setPoolCostFirstPreference(on) {
  const next = on === true;
  if (next === costFirstDefault) return;
  costFirstDefault = next;
  bumpTopologyVersion();
  notifyRoutesChanged();
}
export function poolCostFirstPreference() {
  return costFirstDefault;
}
