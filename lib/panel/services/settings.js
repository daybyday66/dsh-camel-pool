import { HUB_SETTINGS_NS } from "../../core/panel-preferences.js";
import { probeAll, probeChannel } from "../../core/channel-probes.js";
import { listAccounts, updateAccount } from "../../drivers/channel-admin.js";

// TODO(dsh): 从偏好 schema 派生写入白名单，补测数组上限、批量模型更新与广播次数。
/** @param {object} patch @returns {object} 仅返回允许持久化的字段。 */
export function settingsPatch(patch) {
  const safe = {};
  if (typeof patch?.autoCheckin === "boolean") safe.autoCheckin = patch.autoCheckin;
  if (typeof patch?.showDockButton === "boolean") safe.showDockButton = patch.showDockButton;
  if (typeof patch?.useMaximumContextWindow === "boolean") safe.useMaximumContextWindow = patch.useMaximumContextWindow;
  if (typeof patch?.poolEnabled === "boolean") safe.poolEnabled = patch.poolEnabled;
  if (typeof patch?.poolVoucherFirst === "boolean") safe.poolVoucherFirst = patch.poolVoucherFirst;
  if (typeof patch?.poolMergeModels === "boolean") safe.poolMergeModels = patch.poolMergeModels;
  if (typeof patch?.poolCostFirst === "boolean") safe.poolCostFirst = patch.poolCostFirst;
  if (typeof patch?.poolShowRoutes === "boolean") safe.poolShowRoutes = patch.poolShowRoutes;
  if (typeof patch?.poolBurnExpiringFirst === "boolean") safe.poolBurnExpiringFirst = patch.poolBurnExpiringFirst;
  if (typeof patch?.poolAutoBoostEffort === "boolean") safe.poolAutoBoostEffort = patch.poolAutoBoostEffort;
  if (Array.isArray(patch?.hiddenChannels)) {
    safe.hiddenChannels = patch.hiddenChannels.filter((value) => typeof value === "string" && value.length <= 64).slice(0, 128);
  }
  if (Array.isArray(patch?.disabledChannels)) {
    safe.disabledChannels = patch.disabledChannels.filter((value) => typeof value === "string" && value.length <= 64).slice(0, 128);
  }
  if (Array.isArray(patch?.disabledModels)) {
    safe.disabledModels = patch.disabledModels.filter((value) => typeof value === "string" && value.includes("/") && value.length <= 256).slice(0, 2000);
  }
  return safe;
}

function notifyModels(deps) {
  try { deps.onModelsChanged?.(); } catch { /* 通知失败不影响已完成的写入 */ }
}

/** @param {{prefs: Function}} deps @param {object} settingsApi @param {object} safe @returns {Promise<object>} */
export async function saveSettings(deps, settingsApi, safe) {
  await settingsApi.update(HUB_SETTINGS_NS, safe);
  const resolved = deps.prefs();
  if (["useMaximumContextWindow", "poolEnabled", "poolVoucherFirst", "poolMergeModels",
    "poolCostFirst", "poolShowRoutes", "poolAutoBoostEffort", "disabledChannels", "disabledModels"]
    .some(key => Object.hasOwn(safe, key))) notifyModels(deps);
  return resolved;
}

/**
 * @param {object} deps
 * @param {object} settingsApi
 * @param {{channel: string, model?: string, disabled?: boolean, all?: boolean}} body
 * @param {object} target 已验证的注册表槽位
 * @param {object} options
 * @returns {Promise<{disabledModels: string[], changed?: number}>}
 */
export async function saveModels(deps, settingsApi, body, target, options) {
  const next = new Set(deps.prefs().disabledModels);
  const prefix = body.channel + "/";
  let changed;
  if (body.all === true) {
    const row = await probeChannel(target, options);
    const models = Array.isArray(row.models) ? row.models : [];
    changed = models.length;
    for (const item of next) if (item.startsWith(prefix)) next.delete(item);
    if (body.disabled === true) for (const item of models) next.add(prefix + item.id);
  } else if (body.disabled === true) next.add(prefix + body.model);
  else next.delete(prefix + body.model);
  await settingsApi.update(HUB_SETTINGS_NS, { disabledModels: [...next].sort() });
  notifyModels(deps);
  return { disabledModels: deps.prefs().disabledModels, ...(changed === undefined ? {} : { changed }) };
}

/** @returns {Promise<{status: number, body: object}>} */
export function accounts(deps, options) {
  return listAccounts({ deps, probeAll, options: { ...options, cache: true } });
}

/** @returns {Promise<{status: number, body: object}>} */
export function saveAccount(deps, body) {
  return updateAccount({ deps, body, namespace: HUB_SETTINGS_NS });
}
