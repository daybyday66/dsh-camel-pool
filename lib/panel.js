/** 兼容宿主和 provider 的公共入口。只在这里装配可选服务与宿主生命周期。 */
import { injectOptional } from "./shared/host.js";
import { registryChannels } from "./drivers/channel-slots.js";
import { clearLoopback, invalidateProbes } from "./core/loopback.js";
import { runSerializedSettings } from "./state/write-queue.js";
import { startCheckinRetry } from "./core/checkin.js";
import {
  HUB_DEFAULTS, HUB_SETTINGS_NS, hubChannels, hubPreferences,
  readHubSection, resolvePrefs, setPreferenceReader, unwrapConfig,
} from "./core/panel-preferences.js";
import { registerHubRoutes } from "./panel/router.js";

export const name = "connect-hub";
export {
  HUB_STATUS_ROUTE, HUB_CHECKIN_ROUTE, HUB_SETTINGS_ROUTE, HUB_MODELS_ROUTE,
  HUB_AUTH_ROUTE, HUB_CALENDAR_ROUTE, HUB_USAGE_ROUTE, registerHubRoutes,
} from "./panel/router.js";
export { HUB_CHANNELS, slotConfigured } from "./drivers/channel-slots.js";
export { maskAccount, normalizeChannel, normalizeClaim } from "./drivers/channel-status.js";
export { loopbackBaseStrict } from "./core/loopback.js";
export { claimOne, observeClaimOutcome, runCheckinRetrySweep } from "./core/checkin.js";
export { probeAll, probeChannel } from "./core/channel-probes.js";
export {
  HUB_DEFAULTS, HUB_SECTION, HUB_SETTINGS_NS, readHubSection, resolvePrefs,
  hubChannels, hubPreferences, decorateModels, disabledModelsFor, pickerHiddenFor,
} from "./core/panel-preferences.js";
export { summarize } from "./panel/services/overview.js";
export { claimAll, summarizeClaims } from "./panel/services/checkin.js";

export function registerPanel(ctx, config) {
  let stopped = false;
  let settingsApi;
  // 优先读取宿主原地更新的 volatile 引用。仅当插件没有自己的配置时才重建宿主表单。
  const prefs = () => {
    let own;
    try { own = unwrapConfig(config); } catch {}
    if (own && Object.keys(HUB_DEFAULTS).some(key => Object.hasOwn(own, key))) return resolvePrefs(own);
    return resolvePrefs(readHubSection(settingsApi) ?? HUB_DEFAULTS);
  };
  setPreferenceReader(prefs);
  const deps = {
    prefs,
    setupStatus: config?.setupStatus,
    activateChannel: config?.activateChannel,
    canBindBuiltin: config?.canBindBuiltin,
    removeChannel: config?.removeChannel,
    channels: () => hubChannels({ includeHidden: true }),
    settingsApi: () => settingsApi,
    onModelsChanged: typeof config?.onModelsChanged === "function" ? config.onModelsChanged : undefined,
    refreshChannel: typeof config?.refreshChannel === "function" ? config.refreshChannel : undefined,
  };
  startCheckinRetry(ctx, deps);

  injectOptional(ctx, "webServer", (webCtx) => {
    if (stopped) return;
    try {
      registerHubRoutes(webCtx, deps);
      ctx.logger?.info?.(`dsh-connect: 面板已挂 8 组路由（注册表渠道 ${registryChannels().length} 条）`);
    } catch (error) {
      ctx.logger?.warn?.("dsh-connect: 面板路由注册失败（面板不可用，各渠道不受影响）", error);
    }
  });

  injectOptional(ctx, "settings", (settingsCtx) => {
    if (stopped) return;
    const svc = settingsCtx.settings;
    if (typeof svc?.update !== "function") {
      ctx.logger?.warn?.("dsh-connect: 宿主 settings 无 update，偏好项不可改（面板其余功能正常）");
      return;
    }
    settingsApi = svc;
    hubPreferences.write = (patch) => runSerializedSettings(svc, async () => {
      await svc.update(HUB_SETTINGS_NS, patch);
      invalidateProbes();
      return prefs();
    });
  });

  ctx.effect(() => () => {
    stopped = true;
    hubPreferences.write = undefined;
    setPreferenceReader();
    clearLoopback();
  });
}
