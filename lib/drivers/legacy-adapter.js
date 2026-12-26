// M2 完成后删除，禁止新增依赖
import { assertRoute } from "./contract.js";

// TODO(dsh): 将其余九种旧路由逐个接到 registry.js 的 createDriverRoute，保持槽位、刷新回调与注销语义。最后让 route-registry.js 直接使用 assertRoute。
/** @param {import("./contract.js").PoolRoute} route */
export function acceptDriverRoute(route) {
  // Preserve object identity, method receivers and omitted gates on v1 registrations.
  assertRoute(route);
  return route;
}
