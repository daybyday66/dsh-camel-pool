import { HUB_SETTINGS_NS, preferenceFieldTypes } from "../../core/panel-preferences.js";
import { probeAll, probeChannel } from "../../core/channel-probes.js";
import { invalidatePoolCredits } from "../../core/credits-service.js";
import { listAccounts, updateAccount, routeProxySettings, updateRouteProxy } from "../../drivers/channel-admin.js";
import { runSerializedSettings } from "../../state/write-queue.js";

const ARRAY_RULES = {
  hiddenChannels: { maxItems: 128, itemOk: (v) => v.length > 0 && v.length <= 64 },
  disabledChannels: { maxItems: 128, itemOk: (v) => v.length > 0 && v.length <= 64 },
  disabledModels: { maxItems: 2000, itemOk: (v) => v.includes("/") && v.length <= 256 },
};
const DEFAULT_ARRAY_RULE = { maxItems: 128, itemOk: (v) => v.length > 0 && v.length <= 64 };
const MODEL_AFFECTING_KEYS = new Set([
  "useMaximumContextWindow",
  "poolEnabled",
  "poolVoucherFirst",
  "poolMergeModels",
  "poolCostFirst",
  "poolShowRoutes",
  "poolAutoBoostEffort",
  "poolBurnExpiringFirst",
  "disabledChannels",
  "disabledModels",
]);

/** 返回从偏好 schema 派生的写入白名单快照（字段名 -> 类型）。 */
export function settingsWhitelist() {
  return { ...preferenceFieldTypes() };
}

function sanitizeStringArray(raw, rule) {
  const seen = new Set();
  const out = [];
  for (const value of raw) {
    if (typeof value !== "string" || !rule.itemOk(value) || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= rule.maxItems) break;
  }
  return out;
}

/** @param {object} patch @returns {object} 仅返回 schema 派生白名单内允许持久化的字段。 */
export function settingsPatch(patch) {
  const safe = {};
  if (patch === null || typeof patch !== "object") return safe;
  const fieldTypes = preferenceFieldTypes();
  for (const [key, type] of Object.entries(fieldTypes)) {
    if (!Object.hasOwn(patch, key)) continue;
    if (type === "boolean") {
      if (typeof patch[key] === "boolean") safe[key] = patch[key];
    } else if (type === "string[]" && Array.isArray(patch[key])) {
      safe[key] = sanitizeStringArray(patch[key], ARRAY_RULES[key] ?? DEFAULT_ARRAY_RULE);
    }
  }
  return safe;
}

function sameValue(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }
  return false;
}

function notifyModels(deps) {
  try { deps.onModelsChanged?.(); } catch { /* 通知失败不影响已完成的写入 */ }
}

/** @param {{prefs: Function}} deps @param {object} settingsApi @param {object} safe @returns {Promise<object>} */
export async function saveSettings(deps, settingsApi, safe) {
  return runSerializedSettings(settingsApi, async () => {
    const before = deps.prefs() ?? {};
    const changedModelKey = Object.keys(safe).some(
      (key) => MODEL_AFFECTING_KEYS.has(key) && !sameValue(before[key], safe[key]),
    );
    await settingsApi.update(HUB_SETTINGS_NS, safe);
    const resolved = deps.prefs();
    if (changedModelKey) notifyModels(deps);
    return resolved;
  });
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
  return runSerializedSettings(settingsApi, async () => {
    const currentDisabled = Array.isArray(deps.prefs()?.disabledModels) ? deps.prefs().disabledModels : [];
    const beforeSorted = [...new Set(currentDisabled)].sort();
    const next = new Set(beforeSorted);
    const prefix = body.channel + "/";
    let changed;
    if (body.all === true) {
      const probe = typeof options?.probe === "function" ? options.probe : probeChannel;
      const row = await probe(target, options);
      const models = (Array.isArray(row?.models) ? row.models : []).filter(
        (item) => typeof item?.id === "string" && item.id !== "",
      );
      changed = models.length;
      if (body.disabled === true) {
        if (models.length > 0) {
          for (const item of next) if (item.startsWith(prefix)) next.delete(item);
          for (const item of models) next.add(prefix + item.id);
        }
      } else {
        for (const item of next) if (item.startsWith(prefix)) next.delete(item);
      }
    } else if (body.disabled === true) {
      next.add(prefix + body.model);
    } else {
      next.delete(prefix + body.model);
    }
    const rule = ARRAY_RULES.disabledModels;
    const nextSorted = sanitizeStringArray([...next].sort(), rule);
    if (sameValue(beforeSorted, nextSorted)) {
      return { disabledModels: deps.prefs().disabledModels, ...(changed === undefined ? {} : { changed }) };
    }
    await settingsApi.update(HUB_SETTINGS_NS, { disabledModels: nextSorted });
    notifyModels(deps);
    return { disabledModels: deps.prefs().disabledModels, ...(changed === undefined ? {} : { changed }) };
  });
}

/** @returns {Promise<{status: number, body: object}>} */
export function accounts(deps, options) {
  return listAccounts({ deps, probeAll, options: { ...options, cache: true } }).then(result => {
    if (typeof deps.setupStatus === "function") {
      result.body.setup = {
        ...deps.setupStatus(), settings: typeof deps.settingsApi?.()?.update === "function",
        enabled: deps.prefs()?.poolEnabled !== false,
      };
    }
    return result;
  });
}

/** @returns {Promise<{status: number, body: object}>} */
export async function saveAccount(deps, body) {
  const result = await updateAccount({ deps, body, namespace: HUB_SETTINGS_NS });
  if (result.status !== 200) return result;
  if (body?.op === "delete") {
    invalidatePoolCredits(body.channel);
    deps.removeChannel?.(body.channel);
  }
  if (deps.activateChannel && (!body?.op || ["create", "builtin", "refresh"].includes(body.op))) {
    const id = result.body.created?.id ?? body.channel;
    let activation;
    try { activation = await deps.activateChannel(id, body.op); }
    catch { activation = "failed"; }
    const restartRequired = ["host", "failed", "conflict", "missing"].includes(activation);
    const note = restartRequired ? "已保存，未能加载，请检查宿主或路由冲突后重新加载插件。"
      : activation === "credential" ? "已创建，请补充凭据。" : activation === "dependency"
        ? "请检查依赖和客户端登录状态，再次检测。" : "已自动载入，请确认登录状态和模型列表。";
    Object.assign(result.body, { activation, restartRequired, note });
    notifyModels(deps);
  }
  return result;
}

export { routeProxySettings };

/** POST /settings {routeProxy:{id, proxyMode, proxyUrl?}} writes a single slot, not a profile key. */
export async function saveRouteProxy(api, patch) {
  const result = await updateRouteProxy(api, patch);
  if (result.status === 200) invalidatePoolCredits(patch.id);
  return result;
}
