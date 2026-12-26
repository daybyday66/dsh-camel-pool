import { assertRoute } from "./contract.js";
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

registerDriver(bailianDriver);
registerDriver(qiniuDriver);
// TODO(dsh): 按 qiniuDriver 的 create 接入 workbuddy、trae、qoder、codearts、doubao、dumate、lingxi、xiaohuanxiong、custom。保留可选加载和各渠道原生闸门，按账号实例注册。
