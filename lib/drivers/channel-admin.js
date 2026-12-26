import { chmodSync, existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  CHANNEL_KINDS, CHANNEL_REGIONS, channelIdMatches, channelOf, nextWorkbuddySlot,
  normalizeCustomApiPath, normalizeCustomBaseUrl, normalizeCustomKeyHint, normalizeCustomModels,
  readRegistry, registryPath, writeRegistry,
} from "../channel-registry.js";
import { briefMessage } from "../shared/http.js";
import { authTargets, candidatePaths, registryChannels, slotConfigured } from "./channel-slots.js";

const reply = (status, body) => ({ status, body });

/**
 * 认证页列出全部槽位，含未配置和已禁用的槽位。只返回提示与路径。
 * @param {{deps: {prefs: Function}, probeAll: Function, options: object}} params
 * @returns {Promise<{status: number, body: object}>}
 */
export async function listAccounts(params) {
  const { deps, probeAll, options } = params;
  const channelsSnapshot = registryChannels();
  const targets = authTargets(channelsSnapshot);
  const rows = await probeAll(channelsSnapshot, { ...options, authTargets: targets });
  const byProvider = new Map(rows.map((row) => [row.provider, row]));
  const disabledNow = new Set(deps.prefs().disabledChannels);
  return reply(200, {
    channels: channelsSnapshot.map((channel) => {
      const target = targets[channel.id] ?? {};
      const row = byProvider.get(channel.provider);
      // 有会话文件时优先显示它。写入目标仍走 target.path。
      const present = candidatePaths(channel.id, channel.kind, targets).find((candidate) => existsSync(candidate));
      return {
        id: channel.id,
        provider: channel.provider,
        displayName: channel.displayName,
        kind: channel.kind,
        state: row === undefined ? "unavailable" : row.state,
        account: row === undefined ? undefined : row.account,
        /** 账号 id（Trae 有）；前端登录时当 expectUserId 回传，池浮层据此判同号。 */
        userId: row === undefined ? undefined : row.userId,
        // Trae 用同一份凭据文件接两条产品线，认证页也必须看得出当前是哪个。
        product: row === undefined ? undefined : row.product,
        productLabel: row === undefined ? undefined : row.productLabel,
        source: target.source,
        targetPath: present ?? (typeof target.path === "string" ? target.path : null),
        hint: target.hint,
        writable: typeof target.path === "string" && target.path !== "" && target.authless !== true,
        authless: target.authless === true,
        /** 是否已有凭据 —— 认证页据此区分「已配置」与「空闲槽位（可添加）」。 */
        configured: slotConfigured(channel.id, targets, present !== undefined),
        disabled: disabledNow.has(channel.id),
      };
    }),
    /** 下一个空闲 workbuddy 槽位号，添加表单预填用。 */
    nextWorkbuddySlot: nextWorkbuddySlot(),
    // 导出脚本只跑在宿主上（要读桌面 App / 钥匙串），容器里给不出，只能提示。
    exportHint: "宿主上执行：node scripts/export-trae-plain.mjs（默认导 Trae CN IDE；旧 SOLO 快照用 --app solo）；WorkBuddy 可直接在面板扫码登录或执行 node scripts/workbuddy-login.mjs",
  });
}

// TODO(dsh): 将创建校验与凭据编码下沉至各驱动，补测错误码、残留文件拦截及删除失败回滚。
/**
 * 与旧宿主共用 /auth 协议，管理操作由 op 指定。未提供 op 则写凭据。
 * @param {{deps: object, body: object, namespace: string}} params
 * @returns {Promise<{status: number, body: object}>}
 */
export async function updateAccount({ deps, body, namespace }) {
  const manageAction = typeof body?.op === "string" ? body.op : "";
  if (!manageAction) return saveCredential(body, authTargets());

  // 刷新目录不写设置，宿主尚未注入 settings 时也可以使用。
  if (manageAction === "refresh") {
    const channelId = typeof body?.channel === "string" ? body.channel : "";
    if (channelId === "") return reply(400, { error: "missing-channel" });
    if (!registryChannels().some((channel) => channel.id === channelId)) {
      return reply(400, { error: "unknown-channel" });
    }
    if (typeof deps.refreshChannel !== "function") {
      return reply(503, { error: "refresh-unavailable" });
    }
    const result = await deps.refreshChannel(channelId);
    return reply(result?.ok === false ? 502 : 200, result);
  }

  const settingsApi = deps.settingsApi();
  if (settingsApi === undefined) return reply(503, { error: "settings-unavailable" });
  const registry = readRegistry();
  if (manageAction === "create") return createSlot(body, registry);

  // —— update：改 displayName ——
  if (manageAction === "update") {
    const wanted = typeof body?.channel === "string" ? body.channel : "";
    const displayName = (typeof body?.displayName === "string" ? body.displayName.trim() : "").slice(0, 120);
    const entry = registry.channels.find((item) => item.id === wanted);
    if (entry === undefined) return reply(400, { error: "unknown-channel" });
    if (displayName === "") return reply(400, { error: "empty-display-name" });
    const next = registry.channels.map((item) => (item.id === wanted ? { ...item, displayName } : item));
    writeRegistry(next);
    return reply(200, {
      updated: channelOf({ ...entry, displayName }),
      registryPath: registryPath(),
      note: "已改名；面板即时生效，模型选择器里的渠道组名下次启动跟上。",
    });
  }

  const wanted = typeof body?.channel === "string" ? body.channel : "";
  const managed = registry.channels.map(channelOf).find(item => item?.id === wanted);
  if (managed === undefined) return reply(400, { error: "unknown-channel" });
  const prefs = deps.prefs();
  const snapshot = () => {
    const { disabledChannels, disabledModels } = deps.prefs();
    return { disabledChannels, disabledModels };
  };

  if (manageAction === "delete") {
    // 删除 = 凭据文件 + 注册表条目 + 偏好清理原子提交；任一步失败完整回滚。
    const targets = authTargets([managed]);
    const staged = [];
    const rollbackStaged = () => {
      for (const item of staged.slice().reverse()) {
        try { renameSync(item.backup, item.from); } catch {}
      }
    };
    const stamp = `${process.pid}.${Date.now().toString(36)}`;
    for (const path of candidatePaths(managed.id, managed.kind, targets)) {
      if (!existsSync(path)) continue;
      const backup = `${path}.bak-del-${stamp}.${Math.random().toString(36).slice(2, 8)}`;
      try {
        renameSync(path, backup);
        staged.push({ from: path, backup });
      } catch (error) {
        rollbackStaged();
        return reply(500, { error: briefMessage(error), path });
      }
    }
    // 注册表条目删除（即使没有凭据文件也删 —— 「删一个空槽位」是合法操作）。
    const nextChannels = registry.channels.filter((entry) => entry.id !== managed.id);
    try {
      writeRegistry(nextChannels);
    } catch (error) {
      rollbackStaged();
      throw error;
    }
    // 只有删除才清理模型偏好，禁用后再启用应保留原有勾选。
    const keptModels = prefs.disabledModels.filter((entry) => !entry.startsWith(`${managed.provider}/`));
    try {
      await settingsApi.update(namespace, {
        disabledModels: keptModels,
        disabledChannels: prefs.disabledChannels.filter((id) => id !== managed.id),
        hiddenChannels: prefs.hiddenChannels.filter((id) => id !== managed.id),
      });
    } catch (error) {
      try { writeRegistry(registry.channels); } catch {}
      rollbackStaged();
      throw error;
    }
    for (const item of staged) {
      try { unlinkSync(item.backup); } catch {}
    }
    try { deps.onModelsChanged?.(); } catch { /* 通知失败不影响写入结果 */ }
    return reply(200, {
      removed: staged.map((item) => item.from),
      registryPath: registryPath(),
      restartRequired: true,
      ...snapshot(),
    });
  }

  if (manageAction === "disable" || manageAction === "enable") {
    const disabledChannels = manageAction === "disable"
      ? [...new Set([...prefs.disabledChannels, managed.id])]
      : prefs.disabledChannels.filter((id) => id !== managed.id);
    await settingsApi.update(namespace, { disabledChannels });
    try { deps.onModelsChanged?.(); } catch { /* 通知失败不影响写入结果 */ }
    return reply(200, snapshot());
  }

  return reply(400, { error: "unknown-action" });
}

function createSlot(body, registry) {
  const kind = typeof body?.kind === "string" ? body.kind.trim() : "";
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  const displayName = (typeof body?.displayName === "string" ? body.displayName.trim() : "").slice(0, 120);
  if (!Object.hasOwn(CHANNEL_KINDS, kind)) {
    return reply(400, { error: "unknown-kind", message: `kind 只能是 ${Object.keys(CHANNEL_KINDS).join(" / ")}` });
  }
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
    return reply(400, { error: "bad-id", message: "id 须为小写字母开头，仅含小写字母/数字/连字符，≤32 位" });
  }
  // id 形状统一由 channel-registry 的 channelIdMatches 判定（与注册表读取侧同表），
  // 这里只负责把失败翻译成面向用户的文案。kind 已在上方 Object.hasOwn 校验过。
  if (!channelIdMatches(kind, id)) {
    const spec = CHANNEL_KINDS[kind];
    if (spec.multi !== true) {
      return reply(400, { error: "singleton-id", message: `${kind} 是单例渠道，id 必须是 "${kind}"` });
    }
    if (kind === "trae") {
      return reply(400, { error: "bad-trae-id", message: 'trae 渠道的 id 须形如 trae / trae2 / trae3' });
    }
    if (kind === "qoder") {
      return reply(400, { error: "bad-qoder-id", message: 'qoder 渠道的 id 须形如 qoder1 / qoder2 / qoder3' });
    }
    if (kind === "workbuddy") {
      // 变体路由 /plugins/dsh-workbuddy-connect/<N>/… 按 id 里的数字推导，
      // 不带数字或 0 开头的 workbuddy id 会拿到幽灵路由。
      return reply(400, { error: "bad-workbuddy-id", message: "workbuddy 渠道的 id 须形如 workbuddy<N>（N≥1），如 workbuddy4" });
    }
    return reply(400, { error: "bad-id", message: `${kind} 渠道的 id 形状不合法` });
  }
  if (registry.channels.some((entry) => entry.id === id)) {
    return reply(409, { error: "duplicate-id", message: `渠道 id "${id}" 已存在` });
  }
  // 国际版新槽位默认不借用桌面登录态，仅在显式勾选时跟随。
  const rawRegion = typeof body?.region === "string" ? body.region.trim() : "";
  const region = kind === "workbuddy" && CHANNEL_REGIONS.includes(rawRegion) ? rawRegion : undefined;
  const followDesktop = kind === "workbuddy" && region === "global" ? body?.followDesktop === true : undefined;
  let customFields = {};
  if (kind === "custom") {
    const baseUrl = normalizeCustomBaseUrl(body?.baseUrl);
    if (baseUrl === undefined) {
      return reply(400, {
        error: "bad-base-url",
        message: "自定义路由必须填上游地址，且须以 http:// 或 https:// 开头（如 https://api.example.com/v1）",
      });
    }
    const models = normalizeCustomModels(body?.models);
    if (models.length === 0) {
      return reply(400, {
        error: "empty-models",
        message: "至少填一个模型 id（上游 /models 或文档里那些名字，逗号或换行分隔）",
      });
    }
    customFields = {
      baseUrl,
      apiPath: normalizeCustomApiPath(body?.apiPath),
      models,
      // 仅在显式启用匿名线路时写入 authless，普通线路仍需密钥。
      ...body?.authless === true ? { authless: true } : {},
      ...normalizeCustomKeyHint(body?.apiKeyHint) === undefined
        ? {}
        : { apiKeyHint: normalizeCustomKeyHint(body?.apiKeyHint) },
    };
  }
  // 新 id 未注册，仍需检查由渠道类型和 id 推导的所有候选文件。
  const credentialPaths = candidatePaths(id, kind, {});
  if (credentialPaths.some((path) => existsSync(path))) {
    return reply(409, {
      error: "stray-credential",
      message: `connect-auth/ 下已有 ${id} 的残留凭据文件；先删除它（或换一个 id），避免新槽位静默继承旧凭据`,
    });
  }
  const entry = {
    id,
    kind,
    displayName: displayName === "" ? id : displayName,
    ...region === undefined ? {} : { region },
    ...followDesktop === undefined ? {} : { followDesktop },
    ...customFields,
  };
  writeRegistry([...registry.channels, entry]);
  return reply(200, {
    created: channelOf(entry),
    registryPath: registryPath(),
    restartRequired: true,
    note: "槽位已加入注册表；面板立即可粘贴凭据，provider 路由重启 DSH 后生效。",
  });
}

function saveCredential(body, targets) {
  const channel = typeof body?.channel === "string" ? body.channel : "";
  const secret = typeof body?.secret === "string" ? body.secret : "";
  const target = targets[channel];
  if (target === undefined) return reply(400, { error: "unknown-channel" });
  if (typeof target.path !== "string" || target.path === "") {
    return reply(409, {
      error: "no-target-path",
      message: "该渠道的凭据落点不可知（对应的环境变量没设），请改 compose 或用导出脚本",
    });
  }
  if (secret.trim() === "") return reply(400, { error: "empty-secret" });

  // —— 按渠道校验形状：宁可在写入前拒绝，也别写一个"静默未登录"的文件 ——
  let content = secret;
  if (target.kind === "workbuddy" || target.kind === "trae") {
    let parsed;
    try {
      parsed = JSON.parse(secret);
    } catch {
      return reply(400, { error: "bad-json", message: "该渠道要粘贴 JSON（导出脚本产出的那一份）" });
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return reply(400, { error: "bad-json", message: "顶层应是 JSON 对象" });
    }
    if (target.kind === "workbuddy") {
      // 插件的 parseWorkBuddyAuth 只认 auth.accessToken 非空，否则静默判"未登录"。
      const token = parsed?.auth?.accessToken ?? parsed?.accessToken;
      if (typeof token !== "string" || token === "") {
        return reply(400, {
          error: "no-access-token",
          message: "快照里找不到非空的 auth.accessToken，插件会判为未登录",
        });
      }
    }
    content = JSON.stringify(parsed, null, 2) + "\n";
  } else if (target.kind === "custom") {
    // 自定义线路接受任意 Bearer 格式，去除可能破坏请求头的换行。
    content = secret.replace(/[\r\n]+/g, "").trim() + "\n";
  } else {
    if (!secret.trim().startsWith("pt-")) {
      return reply(400, { error: "not-a-pat", message: "Qoder 的凭据应是 pt- 开头的官方 PAT" });
    }
    content = secret.replace(/[\r\n]+/g, "").trim() + "\n";
  }

  const tmp = `${target.path}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    mkdirSync(dirname(target.path), { recursive: true });
    // 原子写：tmp + rename。半截 JSON 会被凭据轮询当成「文件损坏 → 未登录」，
    // 一次失败的写入不该把一个原本健康的凭据变成这样。
    writeFileSync(tmp, content, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, target.path);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }

  return reply(200, {
    ok: true,
    targetPath: target.path,
    note: "已写入（0600）。插件按 30 秒轮询凭据，最多半分钟生效。",
  });
}
