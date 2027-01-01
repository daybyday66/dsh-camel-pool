/**
 * @typedef {string} DriverKind
 * @typedef {{id:string, name?:string, rate?:number, freeUntil?:number, freeFrom?:number, promotions?:object[]}} DriverModel
 * @typedef {{maxOpens:number, windowMs:number}} OpenWindow
 * @typedef {object} CreditPackage
 * @property {string|number} [packageId] Unique grant within this wallet. A product id or name may repeat.
 * @property {string} [name]
 * @property {string} [packageName]
 * @property {number} [remaining] Unrounded amount, omitted when unknown.
 * @property {string|number} [expiresAt]
 * @property {number} [todayExpiring] Portion of remaining included in the daily bucket, including explicit zero.
 * @property {boolean} [expiryEstimated] Forecast only, excluded from real expiry totals.
 * @typedef {object} DriverCredits
 * @property {{walletId?:string|number,userId?:string|number,accountId?:string|number}} [identity]
 * @property {number} [remaining]
 * @property {number} [total]
 * @property {string|number} [earliestExpiry]
 * @property {number} [expiryAmount]
 * @property {boolean} [expiryEstimated]
 * @property {number} [expiring]
 * @property {string|number} [expiringAt]
 * @property {CreditPackage[]} [packages]
 * @property {boolean} [syntheticBalance]
 * @typedef {object} PoolRoute
 * @property {string} key Stable account/slot identifier, unique among active routes.
 * @property {DriverKind} kind
 * @property {string} [providerId]
 * @property {string} [channelId]
 * @property {string} [displayName]
 * @property {{readOnly:true,description?:string}} [panel]
 * @property {number} [priority]
 * @property {boolean} [voucher]
 * @property {boolean} [allowUncuratedModels] Bypass CURATED_MODELS whitelist while keeping same-name merging.
 * @property {number} [probeTimeoutMs] Multi-route pre-header first-byte probe timeout override in ms.
 * @property {boolean} [persistAccountRestriction]
 * @property {boolean} [freeShim] Only for a local shim which checks the free attempt at dispatch.
 * @property {number} [maxInflight] Absent or zero disables this gate.
 * @property {number} [inflightTailMs]
 * @property {number} [maxOpens]
 * @property {number} [openWindowMs]
 * @property {OpenWindow[]} [openWindows]
 * @property {number} [headerTimeoutMs]
 * @property {() => Iterable<DriverModel>} models Current tariffs, including active windows.
 * @property {() => string[]} [hidden]
 * @property {() => string} chatUrl
 * @property {() => string | Promise<string>} token
 * @property {(url:string, init:RequestInit & {beforeSend?:()=>void}) => Promise<Response>} [fetch] Call beforeSend before each physical send including retries.
 * @property {(signal?:AbortSignal) => Promise<DriverCredits|{credits?:DriverCredits,status?:string,quota?:object}|undefined>} [credits]
 * @property {() => void} [invalidateCredits]
 * @property {(active?:()=>boolean) => Promise<{state:string, message?:string, credited?:number}>} [claimCheckin] Optional in-process check-in for the active built-in account.
 * @property {() => unknown} [status]
 * @property {() => void|Promise<void>} [dispose] Optional cleanup callback invoked when the route leaves the pool.
 * @typedef {Pick<PoolRoute,"chatUrl"|"token"|"models"> & Partial<PoolRoute>} RouteSpec
 * @typedef {object} Driver
 * @property {DriverKind} kind
 * @property {boolean} [autoMount] One self-contained route. No account slot or writable auth codec required.
 * @property {string} [displayName]
 * @property {number} [startTimeoutMs] Startup budget in ms, defaults to 8000. Respect the supplied AbortSignal.
 * @property {Partial<PoolRoute>} [defaults] Route capabilities, overridable by the instance.
 * @property {{description?:string}} [panel] Public metadata only.
 * @property {(...args:any[])=>RouteSpec} create
 * @property {(...args:any[])=>RouteSpec|undefined|Promise<RouteSpec|undefined>} [start]
 */

/** @param {PoolRoute} route */
export function assertRoute(route) {
  if (!route || typeof route !== "object") throw new TypeError("pool route must be an object");
  if (typeof route.key !== "string" || route.key === "") throw new TypeError("pool route needs a non-empty key");
  if (typeof route.chatUrl !== "function") throw new TypeError("pool route needs chatUrl()");
  if (typeof route.token !== "function") throw new TypeError("pool route needs token()");
  if (typeof route.models !== "function") throw new TypeError("pool route needs models()");
}

/**
 * 规格驱动：渠道自己组装路由规格（账号级 key、原生闸门、credits、hidden 都在
 * provider 里现算），驱动层只补 kind 并统一过契约校验。
 *
 * 用于 workbuddy / trae / qoder / custom 这类没有独立协议实现、接线完全在
 * provider 内的渠道 —— 它们和 qiniu/bailian 一样必须经 createDriverRoute 注册，
 * 但不该为了驱动化把整份 provider 搬进 lib/drivers/。
 *
 * @param {import("./contract.js").DriverKind} kind
 * @param {Partial<PoolRoute>} [defaults]
 * @returns {import("./contract.js").Driver}
 */
export function specDriver(kind, defaults) {
  return {
    kind,
    create: route => ({ ...defaults, ...route, kind }),
  };
}
