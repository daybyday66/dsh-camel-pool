import { recentLogLines } from "../state/route-log.js";

export const routeGenerations = new Map();

// ── 并发闸门 ──────────────────────────────────────────────────────────────

export const inflight = new Map();

/**
 * ux-v54：本机并发闸门。
 *
 * CodeArts 免费档「同时只允许 3 个会话」是一堵硬墙：第 4 个并发请求一定被上游 400
 * 打回（TM.00001041）。池的顺序回退在它面前没有意义 —— 三条免费路由本来就是同一份
 * 额度，换一条还是撞同一堵墙，只是白烧一次请求。所以这里做排队而不是失败：
 * 路由声明 maxInflight，池循环发请求前 acquire，拿不到槽位就跳过这条路由（不记熔断），
 * 把并发交还给闸门，选哪条路由才留给池。
 *
 * 语义与熔断正交：熔断记的是这条路刚坏过，闸门记的是这条路正忙。
 *
 * @param {string} routeKey 池内路由 key（qoder1/codearts/...）
 * @param {number} max 上限；非正数或不给 = 不设闸门（返回一个什么都不做的 release）
 * @returns {null | (() => void)} 满额返回 null（调用方跳过该路由），否则返回幂等 release
 */
export function acquireRouteInflight(routeKey, max) {
  const limit = Number.isFinite(max) ? Math.floor(Number(max)) : 0;
  if (limit <= 0) return function noopRelease() {};
  const current = inflight.get(routeKey) ?? 0;
  if (current >= limit) return null;
  const gen = routeGenerations.get(routeKey) ?? 0;
  inflight.set(routeKey, current + 1);
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    if ((routeGenerations.get(routeKey) ?? 0) !== gen) return;
    const left = (inflight.get(routeKey) ?? 1) - 1;
    if (left <= 0) inflight.delete(routeKey);
    else inflight.set(routeKey, left);
  };
}

/** 某路由当前占用（状态接口 / 日志用）。 */
export function inflightCountOf(routeKey) {
  return inflight.get(routeKey) ?? 0;
}
// ── 开窗闸门（单位时间开新会话数）──────────────────────────────────────────

/**
 * ux-v59：上游真正的瓶颈是「单位时间内开了几次」，不是「同时在线几条」。
 *
 * 11-29 全量回放 2580 次 codearts attempt（基线失败率 27.8%）：
 *   · 瞬时并发口径：conc=1 共 2512 次 / 失败 27.0%，conc=2 只有 68 次 / 55.9%
 *     —— 本机几乎从不真并发两条 codearts，maxInflight=2 挡不到东西；
 *   · 换「最近 W 秒内开了几次」口径，层次立刻出来：
 *       W=60s：n=1 7% / n=2 3% / n=3 9% / **n=4 49%** / n=5 76% / n=6 92%
 *       W=30s：n=3 52% / n=4 93%
 *     即 60 秒内开到第 4 次，失败率从 9% 跳到 49% —— 这是一堵按创建速率计的墙。
 *
 * 所以闸门加在「开新会话」这个动作上：路由声明 maxOpens / openWindowMs，池在取
 * inflight 槽位之前先查窗口，满了就跳过这条路由。跳过不记熔断 —— 它没坏，只是
 * 现在不该敲。
 *
 * 定量选择（放行那批 vs 拦下那批，全量模拟）：
 *   现状 tail5s only   放行 2453 / 26.0%   拦下 127 / 61.4%   削减上游 4.9%
 *   tail5s + 3/60s     放行 2018 / 11.0%   拦下 562 / 88.1%   削减上游 21.8%  ← 采用
 *   tail5s + 2/60s     放行 1510 /  7.3%   拦下 1070 / 56.6%  削减上游 41.5%（拦掉 41.5%、
 *                                                            10 次无后续服务，不划算）
 * 拦下的 562 次里 555 次在 15s 内被别的路由 served 接住，仅 7 次（0.27%）无服务。
 * 另：capacity 失败本身 207/207 在 15s 内被接住（≤3s 占 58.5%）——治理目的是省上游
 * 配额与日志噪声，不是救请求。
 *
 * 窗口槽位不归还：它按时间自然过期（不是信号量），所以取号成功不需要 release。
 */
function pushUniqueWindow(out, seen, rawLimit, rawSpan) {
  const limit = Number.isFinite(rawLimit) ? Math.floor(Number(rawLimit)) : 0;
  const windowMs = Number.isFinite(rawSpan) ? Math.floor(Number(rawSpan)) : 0;
  if (limit <= 0 || windowMs <= 0) return;
  const key = `${limit}:${windowMs}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ maxOpens: limit, windowMs });
}

export function normalizeOpenWindows(specOrList, legacyWindowMs) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(specOrList)) {
    for (const item of specOrList) {
      if (!item || typeof item !== "object") continue;
      pushUniqueWindow(out, seen, item.maxOpens, item.windowMs ?? item.openWindowMs);
    }
    return out;
  }
  if (specOrList && typeof specOrList === "object") {
    if (Array.isArray(specOrList.openWindows)) {
      for (const item of specOrList.openWindows) {
        if (!item || typeof item !== "object") continue;
        pushUniqueWindow(out, seen, item.maxOpens, item.windowMs ?? item.openWindowMs);
      }
    }
    pushUniqueWindow(out, seen, specOrList.maxOpens, specOrList.openWindowMs ?? specOrList.windowMs);
    return out;
  }
  pushUniqueWindow(out, seen, specOrList, legacyWindowMs);
  return out;
}

export function routeOpenWindows(route) {
  return normalizeOpenWindows(route);
}

export function openWindowPlan({ stamps, now, maxOpens, windowMs, windows } = {}) {
  const at = Number.isFinite(now) ? Number(now) : Date.now();
  const list = Array.isArray(windows)
    ? normalizeOpenWindows(windows)
    : normalizeOpenWindows(maxOpens, windowMs);
  if (list.length === 0) return { action: "allow", reason: "no-window", recent: 0, limit: 0, windowMs: 0 };
  const raw = Array.isArray(stamps) ? stamps : [];
  let first = null;
  let bottleneck = null;
  let maxWaitMs = 0;
  for (const win of list) {
    // 实际开窗记录按时间递增。只在外部传入乱序样本且满窗时才分配数组、排序。
    let recent = 0;
    let latest = -Infinity;
    let ordered = true;
    const fresh = t => Number.isFinite(t) && t <= at && at - t < win.windowMs;
    for (const t of raw) {
      if (!fresh(t)) continue;
      if (t < latest) ordered = false;
      latest = t;
      recent++;
    }
    if (recent >= win.maxOpens) {
      let threshold;
      if (ordered) {
        let remaining = win.maxOpens;
        for (let i = raw.length - 1; i >= 0; i--) {
          if (fresh(raw[i]) && --remaining === 0) { threshold = raw[i]; break; }
        }
      } else {
        threshold = raw.filter(fresh).sort((a, b) => a - b)[recent - win.maxOpens];
      }
      const waitMs = Math.max(1, threshold + win.windowMs - at);
      if (waitMs > maxWaitMs) {
        maxWaitMs = waitMs;
        bottleneck = { recent, limit: win.maxOpens, windowMs: win.windowMs };
      }
      continue;
    }
    if (first === null) {
      first = { action: "allow", reason: "open-window-ok", recent, limit: win.maxOpens, windowMs: win.windowMs };
    }
  }
  if (bottleneck !== null) {
    return { action: "skip", reason: "open-window-full", recent: bottleneck.recent, limit: bottleneck.limit, windowMs: bottleneck.windowMs, retryAfterMs: maxWaitMs };
  }
  return first;
}

/** 某路由当前若被本地开窗限流拦截，返回解封所需剩余毫秒数（0 = 未满窗）。 */
export function routeWindowWaitMs(route, now = Date.now()) {
  const windows = routeOpenWindows(route);
  if (!windows.length) return 0;
  const plan = openWindowPlan({ stamps: openWindows.get(route.key), now, windows });
  return plan.action === "skip" ? Math.max(1, Number(plan.retryAfterMs) || 1000) : 0;
}

export const openWindows = new Map();

/**
 * 取一个开窗名额：允许则**同时记账**，满额返回 null（调用方跳过该路由）。
 * 记账与判定必须在同一步 —— 只判不记等于闸门失效。
 * @returns {null | {action: string, reason: string, recent: number, limit: number, windowMs: number}}
 */
export function acquireRouteOpenWindow(routeKey, maxOpensOrWindows, windowMs, now = Date.now()) {
  const isMulti = Array.isArray(maxOpensOrWindows);
  const at = isMulti
    ? (Number.isFinite(windowMs) ? Number(windowMs) : Date.now())
    : (Number.isFinite(now) ? Number(now) : Date.now());
  const windows = isMulti
    ? normalizeOpenWindows(maxOpensOrWindows)
    : normalizeOpenWindows(maxOpensOrWindows, windowMs);
  const plan = openWindowPlan({ stamps: openWindows.get(routeKey), now: at, windows });
  if (plan.action === "skip") return null;
  if (windows.length > 0) {
    const maxSpan = windows.reduce((m, w) => Math.max(m, w.windowMs), 0);
    const kept = (openWindows.get(routeKey) ?? []).filter((t) => Number.isFinite(t) && t <= at && at - t < maxSpan);
    kept.push(at);
    openWindows.set(routeKey, kept);
  }
  return plan;
}

/** 某路由当前记录的开窗时间戳（只读拷贝，供日志/诊断定位命中的窗口）。 */
export function openWindowStampsOf(routeKey) {
  return (openWindows.get(routeKey) ?? []).slice();
}

/**
 * 从 `.pool-route.log` 尾部回填某路由最近 maxSpanMs 内的 `attempt` 时间戳，
 * 让热重载/重启后长窗口（如 60 分钟滚动上限）不至于归零。
 */
export function seedRouteOpenWindowFromLog(routeKey, maxSpanMs, now = Date.now()) {
  const span = Number.isFinite(maxSpanMs) ? Math.floor(Number(maxSpanMs)) : 0;
  if (span <= 0 || typeof routeKey !== "string" || routeKey === "") return 0;
  const at = Number.isFinite(now) ? Number(now) : Date.now();
  const routeNeedle = JSON.stringify(routeKey);
  const seeded = [];
  for (const line of recentLogLines(512 * 1024)) {
    if (!line || !line.includes('"ev":"attempt"') || !line.includes(routeNeedle)) continue;
    try {
      const doc = JSON.parse(line);
      if (doc?.ev !== "attempt" || doc?.route !== routeKey) continue;
      const t = Date.parse(doc.at);
      if (Number.isFinite(t) && t <= at && at - t < span) seeded.push(t);
    } catch {
      /* 忽略坏行 */
    }
  }
  const existing = (openWindows.get(routeKey) ?? []).filter((t) => Number.isFinite(t) && t <= at && at - t < span);
  // 同毫秒可开多次。按时间戳取内存与日志中较大的次数，重复恢复不累加。
  const covered = new Map();
  for (const t of existing) covered.set(t, (covered.get(t) ?? 0) + 1);
  const merged = existing;
  for (const t of seeded) {
    const count = covered.get(t) ?? 0;
    if (count) covered.set(t, count - 1);
    else merged.push(t);
  }
  merged.sort((a, b) => a - b);
  if (merged.length > 0) openWindows.set(routeKey, merged);
  return seeded.length;
}

/** 某路由在窗口内已开几次（状态接口 / 日志用）。 */
export function openWindowCountOf(routeKey, windowMs, now = Date.now()) {
  const span = Number.isFinite(windowMs) ? Math.floor(Number(windowMs)) : 0;
  if (span <= 0) return 0;
  return (openWindows.get(routeKey) ?? []).filter((t) => Number.isFinite(t) && t <= now && now - t < span).length;
}

/**
 * ux-v56：闸门槽位归还策略（纯函数，给 check-pool-core 断言用）。
 *
 * 为什么要三条判据：`abort` 曾经被当成「本轮被打断」的唯一证据，但宿主（DSH）
 * 读到 SSE 的 `[DONE]` / `finish_reason` 就断开连接，而那时池还没走到 res.end()，
 * `res` 的 'close' 先触发、`writableEnded` 仍为 false，abortOnClientDisconnect 就
 * 把 controller abort 掉了 —— 于是一次**完整交付**被记成中断，槽位要等 15–30s
 * 才归还（codearts maxInflight=2，两次就整条路由锁死）。只有「中途真断」才需要
 * 这段延迟去对齐上游回收相位。
 */
export function inflightReleasePlan({ gated, aborted, streamEnded, tailMs = 0 }) {
  if (gated !== true) return { action: "release", reason: "no-gate" };
  if (streamEnded === true) {
    if (Number.isFinite(tailMs) && tailMs > 0) return { action: "delay", reason: "session-tail", delayMs: tailMs };
    return { action: "release", reason: aborted === true ? "stream-complete" : "completed" };
  }
  if (aborted !== true) return { action: "release", reason: "completed" };
  return { action: "delay", reason: "interrupted" };
}
