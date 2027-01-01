import { claimChannels, claimOne, dayKeyOf, readVerificationRows, runCheckinRetrySweep, startCheckinRetry } from "../../core/checkin.js";
import { hubChannels } from "../../core/panel-preferences.js";

/** 签到汇总：给"一键签到"的按钮文案用。 */
export function summarizeClaims(results) {
  const summary = { total: results.length, claimed: 0, done: 0, manual: 0, unsupported: 0, failed: 0, unavailable: 0 };
  for (const row of results) {
    if (row.state === "claimed") summary.claimed += 1;
    else if (row.state === "done") summary.done += 1;
    else if (row.state === "manual") summary.manual += 1;
    else if (row.state === "pending") summary.pending = (summary.pending ?? 0) + 1;
    else if (row.state === "unsupported") summary.unsupported += 1;
    else if (row.state === "unavailable" || row.state === "signed-out") summary.unavailable += 1;
    else summary.failed += 1;
  }
  return summary;
}

/** 回执组装：统一输出批量结果与汇总计数。 */
export function assembleCheckinReceipt(results) {
  const list = Array.isArray(results) ? results : [];
  return { results: list, summary: summarizeClaims(list) };
}

export async function verificationReceipt(deps, id) {
  const day = dayKeyOf();
  return { day, ...assembleCheckinReceipt(await readVerificationRows(deps, id)) };
}

/** 补领调度入口：挂载后台定时扫描生命周期。 */
export function scheduleCheckinRetry(ctx, deps) {
  return startCheckinRetry(ctx, deps);
}

/** 补领调度入口：执行一轮到期补领扫描。 */
export async function runCheckinRetry(deps) {
  return runCheckinRetrySweep(deps);
}

export async function claimAll(channels = hubChannels(), options = {}) {
  return claimChannels(channels, options);
}

/**
 * 面板签到入口：执行单渠道领取/核对或批量领取并组装回执。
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
  return assembleCheckinReceipt(results);
}
