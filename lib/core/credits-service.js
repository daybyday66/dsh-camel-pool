import { singleFlight } from "../state/single-flight.js";
import { num } from "./model-policy.js";
import { releaseLatchesForRoute } from "./route-latches.js";
import { entryOf, poolRoutes } from "./route-table.js";
import { looksLikeAuthFailure } from "../drivers/errors.js";
import { policyCreditExpiry } from "../shared/credit-expiry-policy.js";
import { summarizeCredits } from "../shared/pool-credits.js";
import { packageExpiry, packageRemaining, resolveCreditExpiry } from "../shared/credit-expiry.js";
import { registryExpiry } from "../shared/expiry-registry.js";
import { stripHtmlSummary } from "../shared/http.js";
import { noteCreditObservation } from "../shared/usage.js";

export const credits = new Map();

// ── 积分 / 状态 ─────────────────────────────────────────────────────────

function extractCredits(doc, route, now = Date.now()) {
  if (!doc || typeof doc !== "object") return undefined;
  const voucher = doc.voucher && typeof doc.voucher === "object" ? doc.voucher : undefined;
  /**
   * 渠道自报的**账号归属**（谁登的）。
   *
   * 池里多条同 kind 路由（trae / trae2、qoder1 / qoder2）以前在面板上只能看到
   * 余额与到期时间 —— 两个槽被 adopt 成同一个号时，两行数字一模一样，却没有任何
   * 字段能证明「这是同一个号」。仅将明确身份用于余额去重和界面提示，保留所有路由。
   */
  const identity = doc.identity !== null && typeof doc.identity === "object" ? doc.identity : undefined;
  // 免费无限量渠道的 remaining 是"占位大数"，不能计入真实积分总额。
  const syntheticBalance = doc.syntheticBalance === true || doc.credits?.syntheticBalance === true;
  const docError = typeof doc.error === "string" && doc.error.trim() !== "" ? stripHtmlSummary(doc.error.trim(), 240) : undefined;
  const creditsUnknown = doc.creditsUnknown === true;
  const errorFields = {
    ...(docError !== undefined ? { error: docError } : {}),
    ...(creditsUnknown ? { creditsUnknown: true } : {}),
  };
  if (typeof doc.status === "string" && doc.status !== "signed-in" && doc.status !== "ok") {
    return { signedOut: true, accounts: [], ...errorFields };
  }
  const policy = policyCreditExpiry(route, doc, now);
  const reg = registryExpiry(route?.key);
  const expiryFor = data => resolveCreditExpiry(data, voucher, reg, policy, now);
  const quotaDoc = doc.quota && typeof doc.quota === "object" ? doc.quota : undefined;
  const flat = [doc.total, doc.remaining, doc.remain, doc.balance].some(Number.isFinite) || Array.isArray(doc.accounts);
  const rawCredits = doc.credits && typeof doc.credits === "object" ? doc.credits
    : flat ? doc
    : Array.isArray(doc.packages) || doc.earliestExpiry != null ? (quotaDoc ?? doc) : undefined;
  // 驱动的 packages/earliestExpiry 与旧 accounts/endTime 合流，再按原来的登记和政策顺序回退。
  const packages = rawCredits?.packages ?? doc.packages;
  const earliestExpiry = rawCredits?.earliestExpiry ?? doc.earliestExpiry;
  const creditsDoc = rawCredits && {
    ...rawCredits,
    ...(Array.isArray(packages) && packages.length ? { accounts: packages } : {}),
    ...(earliestExpiry != null ? { earliestExpiry, expiryAmount: rawCredits.expiryAmount ?? doc.expiryAmount } : {}),
  };
  if (creditsDoc) {
    const accounts = Array.isArray(creditsDoc.accounts) ? creditsDoc.accounts.filter(a => a && typeof a === "object" && !Array.isArray(a)) : [];
    const explicitRemain = num(creditsDoc.remain) ?? num(creditsDoc.remaining) ?? num(creditsDoc.balance) ?? num(creditsDoc.totalCredits);
    const calculated = Array.isArray(packages) && accounts.length && accounts.every(a => packageRemaining(a) !== undefined)
      ? accounts.reduce((sum, a) => sum + (packageExpiry(a) <= now ? 0 : Math.max(0, packageRemaining(a))), 0)
      : undefined;
    const remaining = explicitRemain ?? calculated ?? num(creditsDoc.total);
    const packSizeSum = accounts.reduce((acc, a) => {
      const sz = num(a?.size) ?? num(a?.total);
      return sz !== undefined && sz > 0 ? acc + sz : acc;
    }, 0);
    const explicitTotal = num(creditsDoc.capacity) ?? num(creditsDoc.size) ??
      (explicitRemain !== undefined ? num(creditsDoc.total) : undefined) ?? num(creditsDoc.quota);
    const total = explicitTotal ?? (packSizeSum > 0 ? Math.max(remaining ?? 0, Math.round(packSizeSum * 100) / 100) : num(creditsDoc.total));
    return {
      remaining,
      total,
      accounts,
      ...expiryFor({ ...creditsDoc, accounts }),
      signedOut: false,
      voucher,
      syntheticBalance,
      ...errorFields,
      ...(identity === undefined ? {} : { identity }),
    };
  }
  if (quotaDoc) {
    const remaining = num(quotaDoc.remaining) ?? num(quotaDoc.total) ?? num(quotaDoc.totalCredits);
    return { remaining, total: num(quotaDoc.total), accounts: [], ...expiryFor(quotaDoc), signedOut: false, voucher, syntheticBalance, ...errorFields, ...(identity === undefined ? {} : { identity }) };
  }
  if (policy || reg || voucher) {
    return { accounts: [], ...expiryFor(doc), signedOut: false, voucher, syntheticBalance, ...errorFields };
  }
  // 有些渠道只返回状态标记。显式失败或未知需要降级，普通无计量响应仍照常使用。
  if (docError || creditsUnknown || syntheticBalance || voucher) {
    return { accounts: [], signedOut: false, syntheticBalance, voucher, identity, ...errorFields };
  }
  return undefined;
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
        credits.set(route.key, { at: doneAt, error: message, accounts: [], signedOut: true });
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
      const isGoodReading = !readFailed && parsed?.signedOut !== true && parsed?.creditsUnknown !== true;
      credits.set(route.key, {
        at: doneAt,
        ...(parsed ?? { accounts: [] }),
        stale: false,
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
