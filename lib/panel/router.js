import { hostDisposer } from "../shared/host.js";
import { briefMessage, loopbackRequest, readJsonBody, writeJson } from "../shared/http.js";
import { fanoutOptions, invalidateProbes } from "../core/loopback.js";
import { registryChannels } from "../drivers/channel-slots.js";
import { channelCapabilities } from "../drivers/channel-status.js";
import { overview, modelOverview } from "./services/overview.js";
import { checkin, verificationReceipt } from "./services/checkin.js";
import { accounts, saveAccount, saveModels, saveSettings, settingsPatch, routeProxySettings, saveRouteProxy } from "./services/settings.js";
import { calendar } from "./services/calendar.js";
import { usage } from "./services/usage.js";

/** Hub 路由；客户端侧的字面量必须与这里逐字一致。 */
export const HUB_STATUS_ROUTE = "/plugins/dsh-connect/status";
export const HUB_CHECKIN_ROUTE = "/plugins/dsh-connect/checkin";
export const HUB_SETTINGS_ROUTE = "/plugins/dsh-connect/settings";
export const HUB_MODELS_ROUTE = "/plugins/dsh-connect/models";
export const HUB_AUTH_ROUTE = "/plugins/dsh-connect/auth";
export const HUB_CALENDAR_ROUTE = "/plugins/dsh-connect/calendar";
export const HUB_USAGE_ROUTE = "/plugins/dsh-connect/usage";

const routes = [
  { path: HUB_STATUS_ROUTE, methods: ["GET"] },
  { path: HUB_CALENDAR_ROUTE, methods: ["GET"] },
  { path: HUB_USAGE_ROUTE, methods: ["GET"] },
  { path: HUB_CHECKIN_ROUTE, methods: ["POST"] },
  { path: HUB_SETTINGS_ROUTE, methods: ["GET", "POST"] },
  { path: HUB_MODELS_ROUTE, methods: ["GET", "POST"] },
  { path: HUB_AUTH_ROUTE, methods: ["GET", "POST"] },
  // 单渠道必须在请求时查找，因启动后还可以添加和登录槽位。
  { path: HUB_CHECKIN_ROUTE, methods: ["POST"], kind: "prefix" },
];

const ok = body => ({ status: 200, body });
const bad = error => ({ status: 400, body: { error } });

async function dispatchCheckin(req, res, deps, prefix) {
  const options = { ...fanoutOptions(req), interactive: req.headers?.["x-camel-interactive"] === "1" };
  let id = "";
  if (prefix) {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      options.confirmOnly = url.searchParams.get("confirm") === "1";
      const start = HUB_CHECKIN_ROUTE + "/";
      if (url.pathname.startsWith(start)) id = decodeURIComponent(url.pathname.slice(start.length));
    } catch { return bad("bad-channel"); }
  }
  if (id === "") {
    if (options.confirmOnly) return bad("bad-confirm-target");
    // 裸路径也可能由宿主分给 prefix。
    return ok(await checkin(deps, options));
  }
  const channel = registryChannels().find(entry => entry.id === id);
  if (!channel) return { status: 404, body: { error: "unknown-channel", id } };
  if (options.confirmOnly && !channelCapabilities(channel.kind).confirm) return bad("bad-confirm-target");
  if (options.interactive && channelCapabilities(channel.kind).verification) {
    const verification = await readJsonBody(req, res);
    if (verification === undefined) return;
    if (!["prepare", "complete"].includes(verification?.action)) return bad("bad-verification");
    options.verification = verification;
  }
  return ok(await checkin(deps, { ...options, channel }));
}

async function dispatchHubRequest({ path, kind }, req, res, deps) {
  if (path === HUB_CHECKIN_ROUTE) return dispatchCheckin(req, res, deps, kind === "prefix");
  if (req.method === "GET") {
    switch (path) {
      case HUB_STATUS_ROUTE: {
        const params = new URL(req.url ?? "/", "http://127.0.0.1").searchParams;
        if (params.has("checkin")) return ok(await verificationReceipt(deps, params.get("checkin")));
        const auto = params.get("auto") === "1";
        return ok(await overview(deps, { ...fanoutOptions(req), auto }));
      }
      case HUB_CALENDAR_ROUTE: return ok(await calendar(deps));
      case HUB_USAGE_ROUTE: return ok(usage());
      case HUB_SETTINGS_ROUTE: {
        const section = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("section");
        return ok(section === "routeProxies" ? routeProxySettings() : deps.prefs());
      }
      case HUB_MODELS_ROUTE: return ok(await modelOverview(deps, fanoutOptions(req)));
      case HUB_AUTH_ROUTE: return accounts(deps, fanoutOptions(req));
    }
  }

  // 认证和目录刷新支持 settings 尚未注入的宿主。其余写入先检查服务，再消费请求体。
  const api = path === HUB_AUTH_ROUTE ? undefined : deps.settingsApi?.();
  if (path !== HUB_AUTH_ROUTE && typeof api?.update !== "function") {
    return { status: 503, body: { error: "settings-unavailable" } };
  }
  const body = await readJsonBody(req, res);
  if (body === undefined) return;
  if (path === HUB_AUTH_ROUTE) return saveAccount(deps, body);
  if (path === HUB_SETTINGS_ROUTE) {
    if (body && Object.hasOwn(body, "routeProxy")) {
      if (Object.keys(body).length !== 1) return bad("mixed-settings-patch");
      return saveRouteProxy(api, body.routeProxy);
    }
    const patch = settingsPatch(body);
    if (!Object.keys(patch).length) return bad("no-whitelisted-field");
    return ok(await saveSettings(deps, api, patch));
  }
  if (typeof body?.channel !== "string" || !body.channel) return bad("missing-channel");
  const target = registryChannels().find(entry => entry.provider === body.channel);
  if (!target) return bad("unknown-channel");
  // 批量全选/全不选没有 model 字段。
  if (body.all !== true) {
    if (typeof body.model !== "string" || !body.model) return bad("missing-model");
    if (body.model.length > 200 || /[\x00-\x1f\s]/.test(body.model)) return bad("invalid-model");
  }
  return ok(await saveModels(deps, api, body, target, body.all === true ? fanoutOptions(req) : {}));
}

/**
 * 所有路由共用回环、方法、JSON 限制及错误处理。服务返回值不再额外包一层。
 * @param {object} ctx
 * @param {{prefs: Function, channels: Function, settingsApi: Function, onModelsChanged?: Function, refreshChannel?: Function}} deps
 */
export function registerHubRoutes(ctx, deps) {
  for (const spec of routes) {
    const handler = async (req, res) => {
      if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
      if (!spec.methods.includes(req.method)) return writeJson(res, 405, { error: "method not allowed" });
      try {
        const result = await dispatchHubRequest(spec, req, res, deps);
        if (!result) return; // readJsonBody 已处理超时、超限、无效 JSON 或客户端断开。
        if (req.method === "POST" && spec.path !== HUB_CHECKIN_ROUTE && result.status === 200) invalidateProbes();
        writeJson(res, result.status, result.body);
      } catch (error) {
        writeJson(res, 500, { error: briefMessage(error) });
      }
    };
    try {
      ctx.effect(() => hostDisposer(ctx.webServer.register({
        kind: spec.kind ?? "exact", path: spec.path, handler,
      })), "dsh-connect: " + spec.path);
    } catch (error) {
      ctx.logger?.warn?.("dsh-connect: 跳过不可用的路由 " + spec.path, error);
    }
  }
}
