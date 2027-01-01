import {
  breakerActive,
  breakerSnapshot,
  modelAccessDenials,
  modelDenials,
  pausedRefusals,
  routePerfSnapshot,
} from "./circuit-breaker.js";
import { credits, refreshPoolCredits } from "./credits-service.js";
import { displayCatalog } from "./model-catalog.js";
import { isVoucherRoute, modelDisplayName } from "./model-policy.js";
import { routeWindowWaitMs } from "./rate-gate.js";
import { latches } from "./route-latches.js";
import {
  burnFirstList,
  consumptionOrder,
  creditBalanceReport,
  creditFallbackReason,
  orderModelGroup,
  routeConsumptionOrder,
} from "./route-selector.js";
import { costFirstDefault, mergeModelsDefault, poolRoutes, providerActive, voucherFirstDefault } from "./route-table.js";
import { summarizeCredits } from "../shared/pool-credits.js";
export { usageDocument } from "../shared/usage.js";

/** 本机只读接口只用余额和渠道顺序，不调用模型发现、模型合并或逐模型预排。 */
export function poolQuotaSnapshot(options = {}) {
  const now = Date.now();
  const { total } = summarizeCredits(poolRoutes(), credits);
  const routes = routeConsumptionOrder({ ...options, now, mutate: false }).map(({ route }) => {
    const credit = credits.get(route.key);
    return {
      key: route.key,
      displayName: route.displayName,
      fallbackReason: creditFallbackReason(credit),
      syntheticBalance: credit?.syntheticBalance === true,
      remaining: credit?.syntheticBalance === true ? undefined : credit?.remaining,
      windowWaitMs: routeWindowWaitMs(route, now),
    };
  });
  return { credits: { total }, pool: { routes, broken: breakerSnapshot(now) } };
}

// Both managed routes and standalone drivers can carry private metadata.
// Project only public scalars at the response boundary, leaving the cache intact.
const PUBLIC_IDENTITY = ["walletId", "userId", "accountId", "account"];
const PUBLIC_PACKAGE = [
  "route", "packageId", "packageName", "name", "label", "planName", "remain", "remaining",
  "amount", "balance", "size", "total", "endTimeMs", "endTime", "expireAt", "expiresAt",
  "expireTime", "expiry", "expiryMs", "expiryAt", "earliestExpiry", "expiryEstimated", "todayExpiring",
];
function publicFields(value, keys) {
  if (value == null) return value;
  const fields = {};
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) continue;
    const field = value[key];
    if (["string", "number", "boolean"].includes(typeof field)) fields[key] = field;
  }
  return fields;
}

function publicIdentity(value, readOnly) {
  const fields = publicFields(value, PUBLIC_IDENTITY);
  if (readOnly || value == null || !Object.hasOwn(value, "deviceCollision")) return fields;
  // The managed account card uses the device id only to explain a collision.
  const collision = value.deviceCollision;
  if (typeof collision === "boolean") fields.deviceCollision = collision;
  if (collision === true && Object.hasOwn(value, "deviceId")) {
    const id = value.deviceId;
    if (typeof id === "string") fields.deviceId = id;
  }
  return fields;
}

/** 面板/状态接口用的文档；形状与旧版 dsh-pool 保持一致。 */
export async function poolStatusDocument(options = {}) {
  if (options.refresh !== false) await refreshPoolCredits({ force: options.force === true, only: options.only });
  const now = Date.now();
  const { groups, diagnostics } = displayCatalog(options);
  const routes = poolRoutes();
  // A campaign start or daily reset may bring a model back even if no free row exists now.
  let nextPriceChangeAt = Infinity;
  for (const route of routes) {
    try {
      const at = route.nextPriceChangeAt?.(now);
      if (Number.isFinite(at) && at > now && at < nextPriceChangeAt) nextPriceChangeAt = at;
    } catch { /* A faulty optional timer cannot block other routes' status. */ }
  }
  const { total, accounts, balanceOwners, counted } = summarizeCredits(routes, credits);
  const readOnly = new Set(routes.filter(route => route.panel?.readOnly).map(route => route.key));
  const publicAccounts = accounts.map(row => readOnly.has(row.route) ? publicFields(row, PUBLIC_PACKAGE) : row);
  const prefer = burnFirstList(now);
  const preview = { ...options, mutate: false, ignoreBreakers: false };
  const voucherFirst = options.voucherFirst ?? voucherFirstDefault;
  const orderedEntries = consumptionOrder(preview, voucherFirst, now, prefer);
  const accessByGroup = new Map();
  const deniedCounts = new Map();
  if (modelDenials.size) {
    for (const group of groups) {
      const denied = modelAccessDenials(group, now);
      if (denied.length) accessByGroup.set(group, denied);
      for (const { key } of denied) deniedCounts.set(key, (deniedCounts.get(key) ?? 0) + 1);
    }
  }
  const refusedByGroup = new Map();
  for (const group of groups) {
    const refused = pausedRefusals(group, now);
    if (refused.length) refusedByGroup.set(group, refused);
  }
  let nextRank = 0;
  return {
    status: groups.length > 0 || routes.length > 0 ? "signed-in" : "signed-out",
    provider: "dsh-pool",
    nickname: "积分池",
    active: providerActive,
    credits: { total, accounts: publicAccounts },
    models: groups.map((group) => ({
      id: group.poolId,
      name: String(group.name ?? group.poolId ?? "model"),
      baseName: String(group.name ?? group.poolId ?? "model"),
      routeName: modelDisplayName(group, options.showRoutes === true || group.unmerged === true),
      unmerged: group.unmerged === true,
      contextWindow: group.contextWindow,
      maxTokens: group.maxTokens,
      reasoning: group.reasoning,
      input: group.input.slice(),
      routes: [...group.candidates.keys()],
      attemptOrder: orderModelGroup(group, preview, now, prefer).map((item) => item.routeKey),
      ...(accessByGroup.has(group) ? { accessDenied: accessByGroup.get(group) } : {}),
      ...(refusedByGroup.has(group) ? { contentPaused: refusedByGroup.get(group) } : {}),
      channels: [...group.candidates.keys()],
      channelLabels: group.channelLabels.slice(),
      free: group.free === true,
      ...(group.free ? {
        freeRoutes: [...group.candidates].filter(([, rows]) => rows[0]?.free === true).map(([key]) => key),
        freeRouteEnds: Object.fromEntries([...group.candidates]
          .filter(([, rows]) => rows[0]?.free && rows[0].freeUntil !== undefined)
          .map(([key, rows]) => [key, new Date(rows[0].freeUntil).toISOString()])),
      } : {}),
      freeFrom: group.freeFrom === undefined ? undefined : new Date(group.freeFrom).toISOString(),
      freeUntil: group.freeUntil === undefined ? undefined : new Date(group.freeUntil).toISOString(),
      freeLabel: group.freeLabel,
      rate: group.rate,
      badges: group.badges.slice(),
    })),
    pool: {
      supportsRouteRefresh: true,
      ...(Number.isFinite(nextPriceChangeAt) ? { nextPriceChangeAt } : {}),
      order: voucherFirst ? "voucher-first" : "credits-first",
      voucherFirst,
      mergeModels: options.merge ?? mergeModelsDefault,
      costFirst: options.costFirst ?? costFirstDefault,
      burnFirst: orderedEntries.filter((item) => item.burnFirst).map((item) => item.routeKey),
      routes: orderedEntries.map((item) => {
        const route = item.route;
        const reading = credits.get(route.key);
        const standalone = readOnly.has(route.key);
        const credit = reading && {
          ...reading,
          identity: publicIdentity(reading.identity, standalone),
          voucher: standalone ? undefined : reading.voucher,
        };
        const diag = diagnostics.get(route.key) ?? {};
        // 概览只给有可选模型的正常路由编号。无计量也能调用，明确零余额则保留为备选。
        const fallbackReason = creditFallbackReason(credit);
        const hasAvailableModel = diag.curatedModelCount > (deniedCounts.get(route.key) ?? 0);
        const consumeRank = hasAvailableModel && !fallbackReason && !breakerActive(route.key, now) ? ++nextRank : undefined;
        const windowWaitMs = routeWindowWaitMs(route, now);
        const perf = routePerfSnapshot(route.key);
        return {
          key: route.key,
          consumeRank,
          fallbackReason,
          balanceOwner: balanceOwners.get(route.key),
          includedInTotal: counted.has(route.key),
          burnFirst: item.burnFirst,
          expiringToday: item.expiringToday,
          ...(windowWaitMs > 0 ? { windowWaitMs } : {}),
          ...(perf && perf.avgHeaderMs > 0 ? { avgHeaderMs: perf.avgHeaderMs } : {}),
          modelCount: diag.curatedModelCount,
          rawModelCount: diag.rawModelCount,
          hiddenModelCount: diag.hiddenModelCount ?? 0,
          droppedModels: diag.droppedModels?.slice() ?? [],
          kind: route.kind,
          providerId: route.providerId,
          channelId: route.channelId,
          displayName: route.displayName,
          priority: route.priority ?? 0,
          voucher: isVoucherRoute(route),
          /** 账号归属（userId / account）；同 kind 多槽被登成同一个号时界面据此告警。 */
          identity: credit?.identity,
          syntheticBalance: credit?.syntheticBalance === true,
          remaining: credit?.syntheticBalance === true ? undefined : credit?.remaining,
          total: credit?.total,
          expiry: credit?.expiryMs === undefined ? undefined : new Date(credit.expiryMs).toISOString(),
          expiryAmount: credit?.expiryAmount,
          expiryEstimated: credit?.expiryEstimated === true,
          expirySource: credit?.expirySource,
          expiryPolicy: credit?.expiryPolicy,
          expiryUrls: credit?.expiryUrls,
          expiryNote: credit?.expiryNote,
          expiring: credit?.expiring,
          expiringAt: credit?.expiringAtMs === undefined ? undefined : new Date(credit.expiringAtMs).toISOString(),
          error: credit?.error,
          creditsUnknown: credit?.creditsUnknown === true,
          stale: credit?.stale === true,
          lastGoodAt: typeof credit?.lastGoodAt === "number" ? new Date(credit.lastGoodAt).toISOString() : undefined,
          coupons: credit?.voucher?.coupons,
          maxBudget: credit?.voucher?.maxBudget,
          spend: credit?.voucher?.spend,
          expiresSoonest: credit?.voucher?.expiresSoonest,
          updatedAt: credit?.voucher?.updatedAt,
        };
      }),
      latches: Object.fromEntries(latches),
      balance: creditBalanceReport(now),
      broken: breakerSnapshot(now),
    },
  };
}
