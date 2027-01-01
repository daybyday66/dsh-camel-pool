import { singleFlight } from "../state/single-flight.js";
import { normalizeWallet } from "./credit-wallet.js";
import { releaseLatchesForRoute } from "./route-latches.js";
import { entryOf, poolRoutes } from "./route-table.js";
import { looksLikeAuthFailure } from "../drivers/errors.js";
import { policyCreditExpiry } from "../shared/credit-expiry-policy.js";
import { summarizeCredits } from "../shared/pool-credits.js";
import { packageExpiry, packageRemaining } from "../shared/credit-expiry.js";
import { registryExpiry } from "../shared/expiry-registry.js";
import { stripHtmlSummary } from "../shared/http.js";
import { noteCreditObservation } from "../shared/usage.js";

export const credits = new Map();

// ── 积分 / 状态 ─────────────────────────────────────────────────────────

function extractCredits(doc, route, now = Date.now()) {
  if (!doc || typeof doc !== "object") return undefined;
  const reg = registryExpiry(route?.key);
  return normalizeWallet(doc, reg, policyCreditExpiry(route, doc, now), now);
}

/**
 * 拉一遍各渠道余额（默认 5 分钟软缓存；force 刷指定的那些）。
 *
 * options.only：只刷这些 routeKey。ux-v14 的「烧一次当日额度就更新记账」走这条路——
 * 每次成功服务都 force 全池等于每条路由都打一次上游（10 条就是 10 个 HTTP），
 * 而那时只有刚服务过的那条路由余额真的变了。
 */
/** 同一路由的在飞拉取；并发强刷复用同一个 Promise，避免重复打上游与旧值覆盖新值。 */
export const creditRefreshInFlight = new Map();
const ROUTE_CREDITS_TIMEOUT_MS = 10_000;

export async function refreshPoolCredits(options = {}) {
  const force = options.force === true;
  const ttl = Number.isFinite(options.ttlMs) ? options.ttlMs : 300_000;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : ROUTE_CREDITS_TIMEOUT_MS;
  const only = Array.isArray(options.only) && options.only.length > 0 ? new Set(options.only) : undefined;
  const now = Date.now();
  await Promise.all(
    poolRoutes().map((route) => {
      if (only && !only.has(route.key)) return undefined;
      const cached = credits.get(route.key);
      const crossedExpiry = cached?.expiryMs > cached?.at && cached.expiryMs <= now;
      const cacheMs = cached?.error || cached?.stale || cached?.creditsUnknown ? Math.min(ttl, 30_000) : ttl;
      if (!force && cached && !crossedExpiry && now - cached.at >= 0 && now - cached.at < cacheMs) return undefined;
      if (force && typeof route.invalidateCredits === "function") {
        try { route.invalidateCredits(); } catch {}
      }
      return singleFlight(creditRefreshInFlight, route.key, () => refreshOneRoute(route, entryOf(route.key), timeoutMs));
    }),
  );
}

// 抛错和渠道返回错误共用同一规则。只有成功过的快照可以保留，不能把错误占位值当成历史余额。
function retainLastReading(key, at, error) {
  const previous = credits.get(key);
  if (!Number.isFinite(previous?.lastGoodAt)) return false;
  if (!Number.isFinite(previous.remaining) && !previous.accounts?.length && !Number.isFinite(previous.expiryMs)) return false;
  credits.set(key, { ...previous, at, error, stale: true });
  return true;
}

/** 单条路由的余额拉取（refreshPoolCredits 的内部实现，带单路由硬超时防止拖垮整池）。 */
async function refreshOneRoute(route, registration, timeoutMs = ROUTE_CREDITS_TIMEOUT_MS) {
      // A settings write can retire a probe while its upstream response is still in flight.
      const job = creditRefreshInFlight.get(route.key);
      const obsolete = () => entryOf(route.key) !== registration || creditRefreshInFlight.get(route.key) !== job;
      let doc, parsed, doneAt;
      let timer;
      const ac = typeof AbortController === "function" ? new AbortController() : undefined;
      try {
        const readPromise = typeof route.credits === "function"
          ? route.credits(ac?.signal)
          : (typeof route.status === "function" ? route.status(ac?.signal) : Promise.resolve({ status: "ok" }));
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            try { ac?.abort(); } catch {}
            reject(new Error("credits refresh timeout (" + timeoutMs + "ms)"));
          }, timeoutMs);
        });
        doc = await Promise.race([Promise.resolve(readPromise), timeoutPromise]);
        if (obsolete() || doc?.obsolete === true) return;
        if (doc === undefined || doc === null) doc = { status: "signed-out" };
        doneAt = Date.now();
        parsed = extractCredits(doc, route, doneAt);
      } catch (error) {
        if (obsolete()) return;
        const doneAt = Date.now();
        const message = stripHtmlSummary(error instanceof Error ? error.message : String(error), 240);
        const isAuthErr = error?.status === 401 || error?.kind === "session_dead" || looksLikeAuthFailure(0, message) || /\bsession_dead\b|\biam_stale\b/iu.test(message);
        if (isAuthErr) {
          releaseLatchesForRoute(route.key);
          credits.set(route.key, { at: doneAt, error: message, accounts: [], signedOut: true, stale: false });
          return;
        }
        if (retainLastReading(route.key, doneAt, message)) return;
        // 无历史读数的网络错误不能当作退出登录。
        credits.set(route.key, { at: doneAt, error: message, accounts: [] });
        return;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      const readFailed = typeof parsed?.error === "string" && parsed.error !== "";
      const hasNumericRemaining = typeof parsed?.remaining === "number" && Number.isFinite(parsed.remaining);
      const parsedIsAuthErr = readFailed && (looksLikeAuthFailure(0, parsed.error) || /\bsession_dead\b|\biam_stale\b/iu.test(parsed.error));
      if (parsedIsAuthErr) {
        releaseLatchesForRoute(route.key);
        credits.set(route.key, { at: doneAt, error: parsed.error, accounts: [], signedOut: true, stale: false });
        return;
      }
      if (readFailed && !hasNumericRemaining && parsed?.syntheticBalance !== true && parsed?.signedOut !== true) {
        if (retainLastReading(route.key, doneAt, parsed.error)) return;
      }
      const isGoodReading = !readFailed && !parsed?.stale && !parsed?.signedOut && !parsed?.creditsUnknown;
      credits.set(route.key, {
        at: doneAt,
        ...(parsed ?? { accounts: [] }),
        stale: parsed?.stale === true,
        ...(isGoodReading ? { lastGoodAt: doneAt } : {}),
      });
      // 错误响应附带的零值不能推动用量账本的余额基线。
      if (isGoodReading && !parsed?.syntheticBalance && hasNumericRemaining) {
        noteCreditObservation(route.key, parsed.remaining, new Date(doneAt).toISOString());
      }
}

/** 用量账本积分采样：成功服务后按最小间隔强刷单条路由余额，让余额差落到账本。
 *  只刷刚服务过的这一条（only），20 秒节流，避免每个请求都打上游。 */
export const creditSampleAt = new Map();
const CREDIT_SAMPLE_MIN_MS = 20_000;
export function sampleUsageCredits(routeKey) {
  if (typeof routeKey !== "string" || routeKey === "") return;
  const now = Date.now();
  if (now - (creditSampleAt.get(routeKey) ?? 0) < CREDIT_SAMPLE_MIN_MS) return;
  creditSampleAt.set(routeKey, now);
  void refreshPoolCredits({ force: true, only: [routeKey] }).catch(() => {});
}

export function poolRouteCredits(routeKey) {
  return credits.get(routeKey);
}

// 后台签到后可能长时间没有面板请求。立即补读到账渠道，避免只读额度一直缺项。
export function refreshClaimedCredits(channelId) {
  if (typeof channelId !== "string" || !channelId.trim()) return;
  // 独立渠道可能仅有按 id 保存的旧读数，不能把同名的其他账号路由一起清掉。
  if (!entryOf(channelId)) credits.delete(channelId);
  const only = poolRoutes().filter(route => (route.channelId ?? route.key) === channelId).map(route => route.key);
  if (!only.length) return; // refreshPoolCredits 的空列表代表全池。
  for (const key of only) {
    credits.delete(key);
    // 签到前已经发出的余额查询不能合并进本次刷新，也不能覆盖新读数。
    creditRefreshInFlight.delete(key);
  }
  void refreshPoolCredits({ only, force: true }).catch(() => {});
}

/** 清除指定路由（支持 route.key / channelId / providerId）或全池的积分缓存与驱动内部缓存。 */
export function invalidatePoolCredits(target = "") {
  const wanted = typeof target === "string" ? target.trim() : "";
  if (wanted === "") {
    credits.clear();
    creditRefreshInFlight.clear();
    for (const route of poolRoutes()) {
      if (typeof route.invalidateCredits === "function") {
        try { route.invalidateCredits(); } catch {}
      }
    }
    return;
  }
  credits.delete(wanted);
  for (const route of poolRoutes()) {
    if (route.key === wanted || route.channelId === wanted || route.providerId === wanted) {
      credits.delete(route.key);
      creditRefreshInFlight.delete(route.key);
      if (typeof route.invalidateCredits === "function") {
        try { route.invalidateCredits(); } catch {}
      }
    }
  }
}

export { packageExpiry, packageRemaining };

/** 同一钱包只选一条有效读数。面板只拿可展示的数据，不另起余额探针。 */
export async function calendarWallets(hidden = []) {
  const routes = poolRoutes().filter(route => !hidden.includes(route.channelId ?? route.key));
  if (!routes.length) return [];
  await refreshPoolCredits({ only: routes.map(route => route.key) });
  const { counted } = summarizeCredits(routes, credits, { includeExpiryOnly: true });
  return routes.filter(route => counted.has(route.key) && entryOf(route.key)?.route === route).map(route => ({
    key: route.key, displayName: route.displayName ?? route.key, credit: credits.get(route.key),
  }));
}
