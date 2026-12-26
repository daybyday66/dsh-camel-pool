import { usageDocument } from "../../core/status-document.js";

// TODO(dsh): 将账本窗口和趋势投影拆开，补测跨日、空账本及 14 天趋势，保留字段和时区。
/** @returns {ReturnType<typeof usageDocument>} 兼容既有用量响应。 */
export function usage() {
  return usageDocument();
}
