/** @import { CamelPoolRoute } from "../../lib/shared/pool-contracts.js" */
// 仅替代宿主、端口选择和有外部 I/O 的渠道启动。注册函数仍由各渠道自己提供。
import http from "node:http";
export { applyCodeartsRoutes } from "../../lib/providers/codearts/index.js";
export { applyDoubaoRoutes } from "../../lib/providers/doubao/index.js";
export { applyDumateRoutes } from "../../lib/providers/dumate/index.js";
export { applyXiaohuanxiongRoutes } from "../../lib/providers/xiaohuanxiong/index.js";
export { applyLingxiRoutes } from "../../lib/providers/lingxi/index.js";

export const resolveDshHome = () => process.env.DSH_HOME;
export const getDshHomeDir = resolveDshHome;
export const createProvider = (config) => config;
export class PiAiAdapter {
  constructor(options) { this.options = options; }
  async listModels(id) { return this.options.profiles().get(id).piProvider.getModels(); }
}
export let loopbackServer;
export function createServer(handler) {
  const server = http.createServer(handler);
  loopbackServer = server;
  const listen = server.listen.bind(server);
  server.listen = (_port, host, callback) => {
    if (host !== "127.0.0.1") throw new Error("expected loopback");
    return listen(0, host, callback);
  };
  return server;
}

function unexpected() { throw new Error("unexpected channel I/O"); }
export { unexpected as withFileLock, unexpected as writeFileAtomic, unexpected as qiniuRoute,
  unexpected as doubaoRoute };
export const createBailianKeyReader = () => async () => "fixture-only";
export const createBailianCreditsReader = () => unexpected;
export const createCodeartsTokenReader = () => unexpected;
export const createQiniuKeyReader = () => async () => "";
export const startCodeartsRefresh = () => {};
export const startDumateRoute = async () => undefined;
export const startXiaohuanxiongRoute = async () => undefined;
export const startLingxiRoute = async () => undefined;
export const registerCustomRoutes = async () => [];
export const codeartsAuthStatus = async () => ({ loggedIn: false, mode: "none", accountCount: 0, accounts: [] });
export const codeartsDetail = async () => ({ loggedIn: false, credits: { remain: 0, total: 0, accounts: [] } });

export const MODEL = "deepseek-v4.1-flash";
/**
 * @param {string} key
 * @param {CamelPoolRoute["credits"]} [credits]
 * @returns {CamelPoolRoute}
 */
export function route(key, credits) {
  return {
    key, kind: "fixture", providerId: key, channelId: key, displayName: key, priority: 1,
    token: async () => "fixture-only", chatUrl: () => "http://127.0.0.1:1/fixture",
    fetch: unexpected, hidden: () => [], credits,
    models: () => [{ id: MODEL, name: "DeepSeek-V4.1-Flash", reasoning: false,
      contextWindow: 64000, maxTokens: 4096, input: ["text"] }],
  };
}
const coldRoute = (key) => ({ ...route(key), models: () => [] });
export const bailianRoute = () => coldRoute("cold-a");
export const codeartsRoute = () => coldRoute("cold-b");
