import { existsSync } from "node:fs";
import { join } from "node:path";
import { allChannels, resolveDshHome } from "../channel-registry.js";
import { bridgeStatePath, keyEnvName } from "../state/channel-paths.js";

/** 保留启动快照给旧调用方。后续查询走 registryChannels()，让新增、改名和删除即时生效。 */
export const HUB_CHANNELS = (() => {
  try { return allChannels(); }
  catch { return []; } // 路径服务故障由 apply 统一报告
})();

export function registryChannels() {
  return allChannels();
}

/** 只返回路径和填表提示，不读取密钥内容。 */
export function authTargets(channels = registryChannels()) {
  const dir = authDir();
  const env = (name) => {
    const value = process.env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  const targets = {};
  for (const channel of channels) {
    if (channel.kind === "workbuddy") {
      const slot = /^workbuddy(\d+)$/.exec(channel.id)?.[1];
      const envPath = slot === undefined ? undefined : env(`WORKBUDDY${slot}_AUTH_FILE`);
      targets[channel.id] = {
        kind: "workbuddy",
        // 注册表 id 与凭据文件名一一对应；老 compose 的环境变量仍然优先。
        path: envPath ?? join(dir, `${channel.id}.json`),
        source: `connect-auth/${channel.id}.json`,
        hint: `粘贴宿主导出的 ${channel.displayName} 明文快照（JSON，含 auth.accessToken）`,
      };
      continue;
    }
    if (channel.kind === "trae") {
      targets[channel.id] = {
        kind: "trae",
        path: join(dir, `${channel.id}.json`),
        source: `connect-auth/${channel.id}.json`,
        hint: "粘贴 scripts/export-trae-plain.mjs 导出的 Trae 凭据快照（JSON）",
      };
      continue;
    }
    if (channel.kind === "qoder") {
      targets[channel.id] = {
        kind: "qoder",
        path: join(dir, `${channel.id}.pat`),
        source: `connect-auth/${channel.id}.pat`,
        hint: "粘贴官方 PAT（pt- 前缀）；也可导入已有的桌面会话",
      };
      continue;
    }
    if (channel.kind === "custom") {
      // 自定义 Bearer 凭据独立存放，不能按登录快照或 PAT 校验。
      targets[channel.id] = {
        kind: "custom",
        path: join(dir, `${channel.id}.key`),
        source: `connect-auth/${channel.id}.key`,
        hint: channel.authless === true
          ? "该线路是匿名网关（上游不校验 Authorization），无需粘贴密钥；建好槽位重启 DSH 即可用"
          : channel.apiKeyHint ?? "粘贴该线路的 API Key（Bearer token，形状不限；本地无鉴权端点可填任意占位符）",
        // 匿名线路（上游不校验 Authorization）没有密钥可粘：它只要注册表条目就成立。
        // 这个标记只影响「配没配」的判定与提示文案，不改凭据落点。
        ...channel.authless === true ? { authless: true } : {},
      };
    }
    if (channel.kind === "lingxi") {
      // [lingxi 2026-12] WPS 灵犀：浏览器 Cookie 里的 wps_sid，明文贴进 connect-auth/lingxi.key。
      targets[channel.id] = {
        kind: "lingxi",
        path: join(dir, `${channel.id}.key`),
        source: `connect-auth/${channel.id}.key`,
        hint: "粘贴 WPS 灵犀的 wps_sid Cookie 值（V02… 开头，可带 wps_sid= 前缀）",
      };
    }
  }
  return targets;
}

/** 统一认证目录（`authTargets` 与下面这几个判定必须用同一个）。 */
function authDir() {
  return join(resolveDshHome(), "connect-auth");
}

/**
 * 某槽位**可能**存在的凭据文件。
 *
 * Qoder 选择会话优先、PAT 兜底。扫码副本、账号台账等路径也参与判定。
 * 显式传入 `kind` 时即使该槽位尚未写入注册表（如 create 阶段检测残留凭据），
 * 也能准确推导出 `connect-auth/` 下的目标落点，避免漏检。
 */
export function candidatePaths(channelId, kind, targets) {
  const dir = authDir();
  const target = (targets ?? authTargets())[channelId];
  const effectiveKind = kind ?? target?.kind;
  if (effectiveKind === "qoder" || /^qoder\d+$/.test(channelId)) {
    return [join(dir, `${channelId}-session.json`), join(dir, `${channelId}.pat`)];
  }
  const paths = [];
  if (typeof target?.path === "string" && target.path !== "") {
    paths.push(target.path);
  }
  const wbMatch = typeof channelId === "string" ? /^workbuddy(\d+)$/.exec(channelId) : null;
  if (effectiveKind === "workbuddy" || wbMatch !== null) {
    const slot = wbMatch?.[1];
    const envPath = slot === undefined ? undefined : process.env[`WORKBUDDY${slot}_AUTH_FILE`]?.trim();
    if (envPath) paths.push(envPath);
    paths.push(join(dir, `${channelId}.json`));
    // 扫码副本与粘贴的快照都能启用该槽位。
    paths.push(join(resolveDshHome(), `.${channelId}-auth.json`));
  } else if (effectiveKind === "trae") {
    paths.push(join(dir, `${channelId}.json`));
  } else if (effectiveKind === "custom") {
    paths.push(join(dir, `${channelId}.key`));
  } else if (effectiveKind === "lingxi") {
    paths.push(join(dir, `${channelId}.key`));
  }
  // 多账号台账和旧版凭据均保存在 DSH_HOME 根目录。
  if (channelId === "codearts" || effectiveKind === "codearts") {
    paths.push(join(resolveDshHome(), ".codearts-accounts.json"), join(resolveDshHome(), ".codearts-auth.json"));
  }
  // 桥接文件只表示开过登录窗口。真实登录态由状态探针读取。
  if (channelId === "doubao" || effectiveKind === "doubao") {
    paths.push(bridgeStatePath());
  }
  return [...new Set(paths)];
}

/**
 * 凭据文件、环境变量和免密线路均可使槽位生效。
 * 列举账号时传入 hasFile，复用刚刚查询候选路径的结果。
 */
export function slotConfigured(channelId, targets = authTargets(), hasFile) {
  // 匿名线路不需要凭据文件：注册表里有这条条目，它就该出现在渠道页。
  // 不加这一条，authless 渠道会永远停在「空闲槽位」——模型选择器里也不会有它。
  const target = targets[channelId];
  if (target?.authless === true) return true;
  if (target?.kind === "custom" && process.env[keyEnvName(channelId)]?.trim()) return true;
  if (target?.kind === "qoder" && ["QODERCN_PAT", "QODERCN_PERSONAL_ACCESS_TOKEN", "QODERCN_API_KEY"]
    .some(name => process.env[name]?.trim())) return true;
  if (channelId === "dumate" || channelId === "xiaohuanxiong" || channelId === "lingxi") return true;
  return hasFile ?? candidatePaths(channelId, target?.kind, targets).some((path) => existsSync(path));
}
