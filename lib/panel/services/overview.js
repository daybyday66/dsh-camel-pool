import { driverRows } from "../../core/driver-rows.js";
import { probeAll } from "../../core/channel-probes.js";
import { decorateModels, hubChannels } from "../../core/panel-preferences.js";
import { fetchRescueInfo } from "../../core/loopback.js";
import { registryChannels } from "../../drivers/channel-slots.js";

async function overviewRows(slots, prefs, options) {
  const [rows, extra] = await Promise.all([probeAll(slots, options), driverRows(prefs, slots)]);
  return rows.concat(extra);
}

/** 汇总行：给 dock 按钮的角标用。 */
export function summarize(rows) {
  const summary = { total: rows.length, signedIn: 0, claimable: 0, done: 0, manual: 0, unsupported: 0, issues: 0 };
  for (const row of rows) {
    if (row.state === "signed-in") summary.signedIn += 1;
    else summary.issues += 1;
    const state = row.checkin?.state;
    if (state === "claimable") summary.claimable += 1;
    // `claimed`（**本次刚领到**，来自自动签到那一趟的 POST 返回）与 `done`（今天已领过）
    // 对用户是同一件事，都要算进「已签」。漏掉 claimed 的话，每天**第一次**签到的那一刻
    // 汇总会少一档（当天后续刷新才补上）—— 2026-09-27 发现并修掉。
    else if (state === "done" || state === "claimed") summary.done += 1;
    else if (state === "manual") summary.manual += 1;
    else if (state === "unsupported") summary.unsupported += 1;
  }
  return summary;
}

/**
 * 只在一轮扇出内复用偏好和槽位快照。禁用、隐藏和模型标记不进入读探针缓存。
 * @param {{prefs: Function}} deps
 * @param {{base: string|null, headers: object, auto?: boolean}} options
 * @returns {Promise<{channels: object[], summary: object, preferences: object, netRescue: object, fetchedAt: number}>}
 */
export async function overview(deps, options) {
  const prefs = deps.prefs();
  const disabledChannels = new Set(prefs.disabledChannels);
  const rows = await overviewRows(hubChannels({ prefs }), prefs, {
    ...options, cache: true, configured: true, disabledChannels,
    autoCheckin: prefs.autoCheckin === true && options.auto === true,
  });
  const channels = rows.map(row => {
    const entry = decorateModels(row, prefs.disabledModels, prefs);
    return disabledChannels.has(row.id) ? { ...entry, disabled: true } : entry;
  });
  return {
    channels, summary: summarize(channels), preferences: deps.prefs(),
    netRescue: fetchRescueInfo(), fetchedAt: Date.now(),
  };
}

/** 模型管理还展示未配置槽位，与概览共用底层只读请求。 */
export async function modelOverview(deps, options) {
  const prefs = deps.prefs();
  const hidden = new Set(prefs.hiddenChannels);
  const rows = await overviewRows(registryChannels(), prefs, { ...options, cache: true });
  return {
    channels: rows.filter(row => !hidden.has(row.id)).map(row => {
      const { id, provider, displayName, state, models, disabledModels } = decorateModels(row, prefs.disabledModels, prefs);
      return { id, provider, displayName, state, ...(row.readOnly ? { readOnly: true } : {}), models: models ?? [], disabledModels: disabledModels ?? [] };
    }),
  };
}
