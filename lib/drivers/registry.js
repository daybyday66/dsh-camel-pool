import { assertRoute, specDriver } from "./contract.js";
import { bailianDriver } from "./bailian.js";
import { qiniuDriver } from "./qiniu.js";

/** @type {Map<string, import("./contract.js").Driver>} */
const drivers = new Map();

/** @param {import("./contract.js").Driver} driver */
export function registerDriver(driver) {
  if (!driver || typeof driver.kind !== "string" || !driver.kind.trim() || typeof driver.create !== "function") {
    throw new TypeError("driver requires kind and create()");
  }
  const { kind } = driver;
  if (drivers.has(kind)) throw new Error("duplicate driver: " + kind);
  drivers.set(kind, driver);
  return () => drivers.get(kind) === driver && drivers.delete(kind);
}

/** @returns {import("./contract.js").PoolRoute} */
export function createDriverRoute(kind, ...args) {
  const driver = drivers.get(kind);
  if (!driver) throw new Error("unknown driver: " + kind);
  const route = driver.create(...args);
  assertRoute(route);
  if (route.kind !== kind) throw new TypeError("driver returned a different route kind");
  return route;
}

/**
 * 预检 + 构造：startDriverRoute 给需要先读凭据/预热会话的渠道用。
 *
 * 有 driver.start 就跑 start（它自己可能返回 undefined 表示"条件不足，先不注册"），
 * 没有就直接 create。返回值同样过一遍契约校验 —— 任何渠道都不许绕开注册入口。
 *
 * @param {string} kind
 * @param {...any} args
 * @returns {Promise<import("./contract.js").PoolRoute | undefined>}
 */
export async function startDriverRoute(kind, ...args) {
  const driver = drivers.get(kind);
  if (!driver) throw new Error("unknown driver: " + kind);
  const route = await (driver.start ?? driver.create)(...args);
  if (route == null) return undefined;
  if (route.kind !== kind) throw new TypeError("driver returned a different route kind");
  assertRoute(route);
  return route;
}

registerDriver(bailianDriver);
registerDriver(qiniuDriver);
// workbuddy / trae / qoder / custom：路由规格由 provider 现算（账号级 key、原生闸门、
// credits 全在渠道内），驱动层只补 kind 并过契约。custom 由 registerCustomRoutes()
// 逐个注册（要挂 addDisposer），这里的 create() 只用来让 unknown-driver 报错保持精确。
registerDriver(specDriver("workbuddy"));
registerDriver(specDriver("trae"));
registerDriver(specDriver("qoder"));
// custom 的规格由 registerCustomRoutes() 逐条现算后同样经 createDriverRoute("custom", ...) 进池。
registerDriver(specDriver("custom"));
