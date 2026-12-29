import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  captureCustomSlot, channelOf, nextWorkbuddySlot,
  readRegistry, registryPath, writeRegistry,
} from "../channel-registry.js";
import { builtinIds, hasLocalKey, saveLocalKey } from "./builtin-keys.js";
import { briefMessage } from "../shared/http.js";
import { runSerializedSettings } from "../state/write-queue.js";
import { checkRouteProxy, releaseRouteProxy } from "../shared/proxy.js";
import { parseRouteProxy, encodeChannelCredential, validateChannelCreate } from "./channel-codecs.js";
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
    const result = await deps.refreshChannel(channelId, { settingsApi: deps.settingsApi?.() });
    return reply(result?.ok === false ? 502 : 200, result);
  }

  const settingsApi = deps.settingsApi();
  if (settingsApi === undefined) return reply(503, { error: "settings-unavailable" });
  return runSerializedSettings(settingsApi, async () => {
  if (manageAction === "builtin") {
    const id = body.channel;
    if (!builtinIds.includes(id)) return reply(400, { error: "unknown-builtin" });
    if (typeof deps.canBindBuiltin !== "function" || !await deps.canBindBuiltin(id)) {
      return reply(409, { error: "external-key", message: "已有环境变量、宿主凭据或同名路由，请在原来源管理。" });
    }
    const error = saveLocalKey(id, body.secret, body.replace === true && hasLocalKey(id));
    if (error) return reply(error === "bad-key" ? 400 : error === "key-exists" ? 409 : 500, { error });
    return reply(200, { ok: true });
  }
  if (manageAction === "create") return createSlot(body);
  const registry = readRegistry();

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
    const regFile = registryPath();
    const hadRegFile = existsSync(regFile);
    let rawRegBytes;
    if (hadRegFile) {
      try { rawRegBytes = readFileSync(regFile); } catch (error) {
        rollbackStaged();
        return reply(500, { error: briefMessage(error), path: regFile });
      }
    }
    const restoreRegistry = () => {
      let restoreTmp;
      try {
        if (!hadRegFile) {
          if (existsSync(regFile)) unlinkSync(regFile);
          return;
        }
        restoreTmp = `${regFile}.restore-${process.pid}-${Date.now().toString(36)}.tmp`;
        writeFileSync(restoreTmp, rawRegBytes, { mode: 0o600 });
        chmodSync(restoreTmp, 0o600);
        renameSync(restoreTmp, regFile);
        restoreTmp = undefined;
        // Sync registry cache cleanly when original bytes are unparsed or explicit.
      } catch {
        if (restoreTmp !== undefined) {
          try { unlinkSync(restoreTmp); } catch {}
        }
        try { writeRegistry(registry.channels); } catch {}
      }
    };
    const restoreSlot = captureCustomSlot(managed.id);
    const nextChannels = registry.channels.filter((entry) => entry.id !== managed.id);
    try {
      writeRegistry(nextChannels);
    } catch (error) {
      rollbackStaged();
      return reply(500, { error: briefMessage(error) });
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
      restoreRegistry();
      restoreSlot();
      rollbackStaged();
      return reply(500, { error: briefMessage(error) });
    }
    for (const item of staged) {
      try { unlinkSync(item.backup); } catch {}
    }
    releaseRouteProxy(managed.id);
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
  });
}

async function proxyRejection(fields) {
  try { await checkRouteProxy(fields); }
  catch (error) { return reply(422, { error: error.code, message: error.message }); }
}

async function createSlot(body) {
  const kind = typeof body?.kind === "string" ? body.kind.trim() : "";
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  const displayName = (typeof body?.displayName === "string" ? body.displayName.trim() : "").slice(0, 120);
  // id 形状与各驱动专属字段统一由 channel-codecs 校验。
  if (kind === "custom" && builtinIds.includes(id)) {
    return reply(409, { error: "reserved-id", message: "该 id 已留给内置渠道，请另选名称" });
  }
  const checked = validateChannelCreate(kind, id, body);
  if (!checked.ok) {
    return reply(checked.status ?? 400, { error: checked.error, message: checked.message });
  }
  if (checked.fields?.proxyMode === "custom") {
    const failure = await proxyRejection(checked.fields);
    if (failure) return failure;
  }
  const registry = readRegistry();
  if (registry.channels.some((entry) => entry.id === id)) {
    return reply(409, { error: "duplicate-id", message: `渠道 id "${id}" 已存在` });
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
    ...checked.fields,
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
  const encoded = encodeChannelCredential(target.kind, secret);
  if (!encoded.ok) {
    return reply(
      encoded.status ?? 400,
      encoded.message === undefined ? { error: encoded.error } : { error: encoded.error, message: encoded.message },
    );
  }
  const content = encoded.content;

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

/** Whitelist transport settings. Registry keys, sessions and upstream addresses stay private. */
export function routeProxySettings() {
  return { routeProxies: readRegistry().channels.filter(item => item.kind === "custom").map(item => ({
    id: item.id, displayName: item.displayName, proxyMode: item.proxyMode ?? "inherit",
    ...(item.proxyMode === "custom" ? { proxyUrl: item.proxyUrl } : {}),
  })) };
}

/** Registry writes share the host settings queue with slot creation and deletion. */
export function updateRouteProxy(api, patch) {
  return runSerializedSettings(api, async () => {
    if (typeof patch?.id !== "string" || !patch.id) return reply(400, { error: "missing-channel" });
    if (patch.proxyMode === undefined) return reply(400, { error: "invalid-proxy-mode" });
    const checked = parseRouteProxy(patch);
    if (!checked.ok) return reply(400, { error: checked.error });
    const failure = await proxyRejection(checked.fields);
    if (failure) return failure;
    const { channels } = readRegistry();
    const entry = channels.find(item => item.id === patch.id);
    if (entry?.kind !== "custom") return reply(400, { error: "unknown-custom-route" });
    if ((entry.proxyMode ?? "inherit") === checked.fields.proxyMode && entry.proxyUrl === checked.fields.proxyUrl) {
      return reply(200, routeProxySettings());
    }
    delete entry.proxyUrl;
    Object.assign(entry, checked.fields);
    writeRegistry(channels);
    releaseRouteProxy(entry.id);
    return reply(200, routeProxySettings());
  });
}
