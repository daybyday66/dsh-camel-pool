import { claimChannels, claimOne } from "../../core/checkin.js";
import { hubChannels } from "../../core/panel-preferences.js";

export async function claimAll(channels = hubChannels(), options = {}) {
  return claimChannels(channels, options);
}

/** 签到汇总：给"一键签到"的按钮文案用。 */
export function summarizeClaims(results) {
  const summary = { total: results.length, claimed: 0, done: 0, manual: 0, unsupported: 0, failed: 0, unavailable: 0 };
  for (const row of results) {
    if (row.state === "claimed") summary.claimed += 1;
    else if (row.state === "done") summary.done += 1;
    else if (row.state === "manual") summary.manual += 1;
    else if (row.state === "unsupported") summary.unsupported += 1;
    else if (row.state === "unavailable" || row.state === "signed-out") summary.unavailable += 1;
    else summary.failed += 1;
  }
  return summary;
}

// TODO(dsh): 分离补领调度与回执组装，补测禁用、只读确认、交互验证及跨天重试上限。
/**
 * @param {{prefs: Function, channels: Function}} deps
 * @param {{base: string|null, headers: object, interactive: boolean, channel?: object, confirmOnly?: boolean, verification?: object}} options
 * @returns {Promise<object>} 单渠道回执或批量回执与汇总
 */
export async function checkin(deps, options) {
  const disabled = new Set(deps.prefs().disabledChannels);
  if (options.channel) {
    return claimOne(options.channel, { ...options, disabled: disabled.has(options.channel.id) });
  }
  const results = await claimAll(deps.channels(), { ...options, disabledChannels: disabled });
  return { results, summary: summarizeClaims(results) };
}
