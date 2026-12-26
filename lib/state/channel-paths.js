import { join } from "node:path";
import { resolveDshHome } from "../channel-registry.js";

/** 桥接状态文件：记住上次用的端口与 profile 目录，重启后能接上同一个窗口。 */
export const BRIDGE_STATE_FILE = "doubao-bridge.json";

export function bridgeStatePath() {
  return join(resolveDshHome(), "connect-auth", BRIDGE_STATE_FILE);
}

/**
 * 自定义路由对应的环境变量名：`CUSTOM_<ID>_API_KEY`（id 里非字母数字变下划线）。
 *
 * @param {string} id 渠道 id
 * @returns {string}
 */
export function keyEnvName(id) {
  return "CUSTOM_" + id.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase() + "_API_KEY";
}
