import { usageDocument } from "../../shared/usage.js";
import { projectUsageDocument } from "../../shared/usage-projection.js";

export {
  USAGE_TIMEZONE,
  projectUsageDocument,
  projectUsageTrend,
  projectUsageWindows,
  shanghaiDayKey,
  shanghaiWeekStart,
  shiftShanghaiDay,
} from "../../shared/usage-projection.js";

/** @returns {ReturnType<typeof usageDocument>} 兼容既有用量响应，也可传入快照做纯投影。 */
export function usage(options) {
  if (options && typeof options === "object" && options.snapshot) {
    return projectUsageDocument(options.snapshot, options);
  }
  return usageDocument();
}
