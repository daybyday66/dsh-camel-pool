import { assertRoute, specDriver } from "./contract.js";
import { bailianDriver } from "./bailian.js";
import { qiniuDriver } from "./qiniu.js";

// A replacement is visible to its host first. Public factories keep serving the
// committed registration until the host publishes the candidate route.
const drivers = new Map();
const observers = new Set();

function activeDriver(kind) {
  const record = drivers.get(kind);
  return (record?.previous ?? record)?.driver;
}

function announce(listener, record) {
  const { driver } = record;
  listener(driver.kind, driver, accepted => {
    if (drivers.get(driver.kind) !== record || !record.previous) return;
    if (!accepted) drivers.set(driver.kind, record.previous);
    record.previous = undefined;
  });
}

/** Only opt-in drivers participate. The host owns mounting, cancellation and disposal. */
export function observeAutoDrivers(listener) {
  observers.add(listener);
  for (const record of drivers.values()) if (record.driver.autoMount) announce(listener, record);
  return () => observers.delete(listener);
}

function finishRoute(driver, spec) {
  let route = spec;
  if (driver.autoMount && spec) {
    const { kind, defaults, displayName, panel } = driver;
    route = { kind, key: kind, displayName: displayName ?? kind, allowUncuratedModels: true, ...defaults, ...spec };
    route.providerId ??= route.key;
    route.channelId ??= route.key;
    route.panel = { readOnly: true, description: typeof panel?.description === "string" ? panel.description : undefined };
  }
  assertRoute(route);
  if (route.kind !== driver.kind) throw new TypeError("driver returned a different route kind");
  return route;
}
/** @type {Map<string, () => Promise<any>>} */
const driverLoaders = new Map();
/** @type {Map<string, Promise<any>>} */
const loadingDrivers = new Map();
const LAZY_DRIVER_KINDS = new Set(["codearts", "doubao", "dumate", "lingxi", "xiaohuanxiong"]);

function missingDriverError(kind) {
  if (driverLoaders.has(kind) || LAZY_DRIVER_KINDS.has(kind)) {
    return new Error(`driver "${kind}" is not loaded yet (use await startDriverRoute("${kind}", ...) or import its provider module first)`);
  }
  return new Error("unknown driver: " + kind);
}

/**
 * 登记驱动（模块重载时幂等覆盖；旧世代的注销函数不会误删新驱动）。
 * @param {import("./contract.js").Driver} driver
 */
export function registerDriver(driver) {
  if (!driver || typeof driver.kind !== "string" || !driver.kind.trim() || typeof driver.create !== "function") {
    throw new TypeError("driver requires kind and create()");
  }
  if (driver.start !== undefined && typeof driver.start !== "function") {
    throw new TypeError("driver.start must be a function");
  }
  const { kind } = driver;
  const current = drivers.get(kind);
  const staging = observers.size && driver.autoMount && current?.driver.autoMount;
  const record = current?.driver === driver ? current
    : { driver, previous: staging ? current.previous ?? current : undefined };
  // Same object: renew the handle without booting another copy or losing a pending start.
  const token = Symbol(kind);
  record.token = token;
  if (record !== current) {
    drivers.set(kind, record);
    if (driver.autoMount) {
      for (const notify of observers) announce(notify, record);
    } else if (current?.driver.autoMount) {
      for (const notify of observers) notify(kind, undefined);
    }
  }
  return () => {
    if (drivers.get(kind) !== record || record.token !== token) return false;
    drivers.delete(kind);
    if (driver.autoMount) for (const notify of observers) notify(kind, undefined);
    return true;
  };
}

/**
 * 由装配层登记可选 provider 的懒加载器，避免 drivers 层反向静态依赖 providers。
 * @param {import("./contract.js").DriverKind | string} kind
 * @param {() => Promise<any>} loader
 */
export function registerDriverLoader(kind, loader) {
  if (typeof kind !== "string" || !kind.trim() || typeof loader !== "function") {
    throw new TypeError("driver loader requires kind and loader()");
  }
  driverLoaders.set(kind, loader);
  return () => driverLoaders.get(kind) === loader && driverLoaders.delete(kind);
}

/** @returns {import("./contract.js").PoolRoute} */
export function createDriverRoute(kind, ...args) {
  const driver = activeDriver(kind);
  if (!driver) throw missingDriverError(kind);
  return finishRoute(driver, driver.create(...args));
}

/**
 * 预检 + 构造：startDriverRoute 给需要先读凭据/预热会话的渠道用。
 *
 * 未命中登记表但已登记懒加载器时，按需触发 loader 完成自登记后再派发；
 * 有 driver.start 就跑 start（它自己可能返回 undefined 表示"条件不足，先不注册"），
 * 没有就直接 create。返回值同样过一遍契约校验 —— 任何渠道都不许绕开注册入口。
 *
 * @param {string} kind
 * @param {...any} args
 * @returns {Promise<import("./contract.js").PoolRoute | undefined>}
 */
export async function startDriverRoute(kind, ...args) {
  let driver = activeDriver(kind);
  if (!driver) {
    const loader = driverLoaders.get(kind);
    if (loader) {
      let pending = loadingDrivers.get(kind);
      if (!pending) {
        pending = Promise.resolve().then(() => loader()).finally(() => {
          if (loadingDrivers.get(kind) === pending) loadingDrivers.delete(kind);
        });
        loadingDrivers.set(kind, pending);
      }
      const mod = await pending;
      driver = activeDriver(kind);
      if (!driver && mod && typeof mod === "object") {
        const candidate = mod[kind + "Driver"] ?? mod.driver ?? mod.default?.[kind + "Driver"];
        if (candidate && candidate.kind === kind && typeof candidate.create === "function") {
          registerDriver(candidate);
          driver = activeDriver(kind);
        }
      }
    }
    if (!driver) throw missingDriverError(kind);
  }
  return startDriverInstance(driver, ...args);
}

/** Use the exact candidate delivered by the observer, even during preflight. */
export async function startDriverInstance(driver, ...args) {
  const route = await (driver.start ?? driver.create)(...args);
  if (route == null) return undefined;
  try {
    return finishRoute(driver, route);
  } catch (error) {
    disposeDriverRoute(route);
    throw error;
  }
}

/** A failing or uncooperative disposer must never block the next driver. */
export function disposeDriverRoute(route, logger) {
  const warn = error => logger?.warn?.("driver cleanup failed", error);
  try { Promise.resolve(route?.dispose?.()).catch(warn); }
  catch (error) { warn(error); }
}

registerDriver(bailianDriver);
registerDriver(qiniuDriver);
// workbuddy / trae / qoder / custom：路由规格由 provider 现算（账号级 key、原生闸门、
// credits 全在渠道内），驱动层只补 kind 并过契约。custom 由 registerCustomRoutes()
// 逐个注册（要挂 addDisposer），这里的 create() 只用来让 unknown-driver 报错保持精确。
registerDriver(specDriver("workbuddy"));
registerDriver(specDriver("trae", { probeTimeoutMs: 12_000 }));
registerDriver(specDriver("qoder"));
// custom 的规格由 registerCustomRoutes() 逐条现算后同样经 createDriverRoute("custom", ...) 进池。
registerDriver(specDriver("custom", { allowUncuratedModels: true }));
