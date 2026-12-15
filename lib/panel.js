/**
 * 面板与聚合（宿主侧）—— 属于 dsh-connect 这个唯一插件。
 *
 * ## 它是什么 / 不是什么
 *
 * 它**不是** provider 插件：不注册模型、不起回环 shim、**完全不碰凭据**
 * （token / PAT / 凭据文件都不读）。它只做两件事：
 *
 *   1. 把各插件**既有的**回环路由扇出、归一化成一份统一文档给浏览器侧；
 *   2. 提供「一键签到」——并发调各插件既有的 POST /checkin。
 *
 * 因此它不依赖任何插件的内部结构，**加渠道 = 在 HUB_CHANNELS 里加一行**；
 * 某个渠道插件没装 / 没登录 / 上游挂了，也只影响它自己那一行。
 *
 * ## 为什么走 HTTP 扇出而不是进程内直连
 *
 * 三个插件各自把状态/签到路由挂在 DSH 自己的 webServer 上，守卫统一是
 * 「Host + Origin 双回环」（**缺失 Origin 放行** —— 宿主进程内 fetch 不带 Origin，
 * 天然通过）。这条缝已经存在且稳定，复用它比自己另开一套进程内注册表更省事：
 * 三插件零改动，hub 可整体卸载。
 *
 * ## 安全
 *
 * - hub 自己的三个路由沿用同款回环守卫（非回环一律 403 `request-not-trusted`）。
 * - 扇出只发到 `127.0.0.1:<DSH_PORT>`，**不转发任何 Authorization**。
 * - 唯一可写的是 hub 自己的 settings 段（`dsh-connect`），字段仅三个布尔/字符串数组。
 */

import z from "@deepseek-ai/schemastery";
import { briefMessage, loopbackBaseFrom, loopbackRequest, writeJson } from "./shared/http.js";
import { HIDE_ALL_SENTINEL, hiddenMatcher } from "./shared/hidden.js";
import { policyCreditExpiry } from "./shared/credit-expiry-policy.js";
import { rollRegistryExpiry } from "./shared/expiry-registry.js";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CHANNEL_KINDS,
  CHANNEL_REGIONS,
  channelIdMatches,
  allChannels,
  channelOf,
  nextWorkbuddySlot,
  normalizeCustomApiPath,
  normalizeCustomBaseUrl,
  normalizeCustomKeyHint,
  normalizeCustomModels,
  readRegistry,
  registryPath,
  resolveDshHome,
  writeRegistry,
} from "./channel-registry.js";
import { usageDocument } from "./shared/usage.js";
import { directFetch, fetchRescueInfo } from "./shared/net-rescue.js";
import { bridgeStatePath } from "./providers/doubao/bridge.js";

//#region 常量

/** cordis 插件名，必须与 cordis.patch.yml 里的 `- id:` 逐字一致。 */
export const name = "connect-hub";

/** Hub 路由；客户端侧的字面量必须与这里逐字一致。 */
export const HUB_STATUS_ROUTE = "/plugins/dsh-connect/status";
export const HUB_CHECKIN_ROUTE = "/plugins/dsh-connect/checkin";
export const HUB_SETTINGS_ROUTE = "/plugins/dsh-connect/settings";
export const HUB_MODELS_ROUTE = "/plugins/dsh-connect/models";
export const HUB_AUTH_ROUTE = "/plugins/dsh-connect/auth";
export const HUB_USAGE_ROUTE = "/plugins/dsh-connect/usage";
/**
 * 渠道管理动作**共用 `/auth` 端点**（见该路由里的说明：独立路由在 DSH 里注册不生效），
 * 所以这里没有 `HUB_CHANNELS_ROUTE` —— 那个别名曾在 2026-10 的清理里留下，
 * 全仓库零引用，客户端也只认上面五个字面量。
 */

/**
 * hub 自己的设置命名空间。
 *
 * 名字必须符合 `^[a-z][a-z0-9-]*$`（dsh-settings 的 NAMESPACE_PATTERN）。
 * DSH 0.1.5 的设置 Plugins 页按「宿主在服务哪些命名空间」逐个派发
 * `settings.plugin.item`，所以客户端那张卡片的 key 也必须等于这个字符串。
 */
export const HUB_SETTINGS_NS = "dsh-camel-pool";

/** 单渠道扇出的超时。状态接口内部各自还有 20-30s 的上游超时，这里只兜住"连不上自己"。 */
const FANOUT_TIMEOUT_MS = 8000;

//#endregion

//#region 渠道表

/**
 * **全部槽位**的清单 —— 数据驱动。
 *
 * `kind` 决定归一化映射（见 KIND_ADAPTERS）。新增一条渠道需要满足的唯一前提是：
 * 那个插件的 `<statusPath>` / `<checkinPath>` 已挂上且沿用同一套回环守卫。
 *
 * [2026-09-25] 渠道清单的**唯一事实源**已搬进 `lib/channel-registry.js`
 * （`$DSH_HOME/connect-channels.json`）：
 *   - `HUB_CHANNELS` 在这里按注册表生成，仅供「启动时注册一次」的消费方
 *     （单渠道签到 exact 路由、日志计数）取**启动快照**；
 *   - 面板 / `/auth` / `hubChannels` 每次请求都重读注册表（`allChannels()`），
 *     所以注册表改动对面板**即时生效**；
 *   - provider 侧（workbuddy 变体表）在模块加载时从同一份注册表生成 ——
 *     新**增**的 workbuddy 槽位要重启 DSH 才会真的注册 provider 与路由；
 *     改名/删除则面板即时、provider 下次启动跟上。
 *
 * 旧部署兼容：注册表文件不存在时回落与旧版逐字相同的内置默认
 * （workbuddy 1/2/3 + trae + qoder），见 channel-registry.js 的 DEFAULT_REGISTRY_CHANNELS。
 *
 * ⚠️ 槽位与 provider 变体表（`providers/workbuddy/variants-CnrmSn0Q.js` 的
 * `WORKBUDDY_VARIANTS`）**必须一一对应** —— 那张表决定 provider 侧真的注册了几个；
 * 这里多写一条只会得到一个永远 unavailable 的行。
 */
export const HUB_CHANNELS = allChannels();

/**
 * 认证页要展示的全部渠道（含空闲槽位）：每读一次注册表。
 *
 * 与 {@link HUB_CHANNELS}（启动快照）分开：认证页的「添加渠道」改注册表后，
 * 不重启也能立刻看到新槽位并给它粘贴凭据。
 */
function registryChannels() {
  return allChannels();
}

/**
 * 各渠道的凭据落点。
 *
 * ⚠️ 这里**只存路径、不存密钥内容**：页面把用户粘贴的凭据写进这些文件（0600），
 * 密钥永不进 settings.yaml，也永不回显。
 *
 * [2026-09-25] 落点已**统一**到 `$DSH_HOME/connect-auth/`，一渠道一文件：
 *
 *   connect-auth/workbuddy1.json       workbuddy 个人账号 1（明文快照，需 auth.accessToken）
 *   connect-auth/workbuddy2.json       workbuddy 个人账号 2
 *   connect-auth/workbuddy3.json       workbuddy 企业版账号
 *   connect-auth/trae.json             Trae 明文凭据快照（JSON）
 *   connect-auth/qoder.pat             官方 PAT（纯文本，读取时 trim）
 *   connect-auth/qoder-session.json    Qoder App 会话（优先于 PAT，由 qoder-vault.mjs 写出）
 *
 * 以前散在 `workbuddy/`、`trae/`、`qoder/` 三处，迁移或多端部署要逐个记路径、很容易漏
 * （实测 `devbox/secrets/` 里就少了企业版那份）。现在**搬这一个目录就能迁移**。
 *
 * workbuddy 仍保留环境变量覆盖（`WORKBUDDY{N}_AUTH_FILE`）：容器里由 compose 显式钉死，
 * 换成别的位置时不用改代码。三个 provider 的默认路径与这张表必须一致。
 */
function authTargets() {
  const dir = join(resolveDshHome(), "connect-auth");
  const env = (name) => {
    const value = process.env[name];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
  };
  const targets = {};
  for (const channel of registryChannels()) {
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
        hint: "粘贴 export-connect-credentials 导出的 Trae 凭据快照（JSON）",
      };
      continue;
    }
    if (channel.kind === "qoder") {
      targets[channel.id] = {
        kind: "qoder",
        path: join(dir, `${channel.id}.pat`),
        source: `connect-auth/${channel.id}.pat`,
        hint: "粘贴官方 PAT（pt- 前缀）；也可用 qoder-vault.mjs 装 App 会话",
      };
      continue;
    }
    if (channel.kind === "custom") {
      /**
       * [custom 2026-11-21] 自定义路由的密钥 —— 落 `connect-auth/<id>.key`，纯文本。
       *
       * 为什么不是 `.json`：workbuddy / trae 的 `.json` 是「宿主导出的登录快照」，
       * 面板对它们的形状有强校验（必须有 auth.accessToken）。自定义路由的密钥是各家
       * 自己的 Bearer token，形状任意（sk- / 32 位 hex / 甚至空口令的本地 vLLM），
       * 与其放宽 JSON 校验去误伤那两家，不如给它一个独立后缀：一眼能看出这是
       * 「一条自定义线路的密钥」，删渠道时也不会和别的槽位混淆。
       */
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
 * Qoder 是"会话优先、PAT 兜底"，所以有两个候选；其余槽位各一个。
 */
function candidatePaths(channelId) {
  const dir = authDir();
  if (/^qoder\d+$/.test(channelId)) return [join(dir, `${channelId}-session.json`), join(dir, `${channelId}.pat`)];
  const target = authTargets()[channelId];
  const paths = typeof target?.path === "string" ? [target.path] : [];
  /**
   * workbuddy 的**扫码登录**把凭据写进插件自有副本 `$DSH_HOME/.<id>-auth.json`，
   * 而不是 `connect-auth/<id>.json`（后者是「粘贴」的落点）。两者都是合法凭据来源，
   * 判定"这个槽位在不在用"必须都算上 —— 只看 connect-auth 会把纯扫码进来的账号
   * 当成空闲槽位：渠道页看不到它、一键签到也漏掉它，但它其实**已经登录**，
   * 直接打它的 status 路由就是 `signed-in`。这跟 README「扫码会接管这个槽位」
   * 的语义是矛盾的。
   */
  if (typeof channelId === "string" && /^workbuddy\d+$/.test(channelId)) {
    paths.push(join(resolveDshHome(), `.${channelId}-auth.json`));
  }
  /**
   * codearts 是单例 provider：多账号全在 `$DSH_HOME/.codearts-accounts.json` 里轮转
   * （老单账号版是 `.codearts-auth.json`），`connect-auth/` 下**永远不会有**它的文件。
   * 不补这两个候选，slotConfigured 就恒为 false —— 渠道页看不到它、一键签到
   * 也永远跳过它，只能手动 POST /plugins/dsh-connect/codearts/checkin。
   */
  if (channelId === "codearts") {
    paths.push(join(resolveDshHome(), ".codearts-accounts.json"), join(resolveDshHome(), ".codearts-auth.json"));
  }
  // [doubao 2026-12] 豆包工作没有 API Key，「配没配」的判据是桥接状态文件
  // （connect-auth/doubao-bridge.json）：用户点过「打开登录窗口」、插件拉起过浏览器，
  // 这个文件就存在，渠道也就出现在渠道中心列表里。真实登录态由 /status 路由现读
  // 浏览器 cookie（sessionid）判断，与这个文件是否存在是两回事。
  if (channelId === "doubao") {
    paths.push(bridgeStatePath());
  }
  return paths;
}

/**
 * 该槽位是否**已配置**（凭据文件存在）。
 *
 * 这是"这个渠道在不在用"的唯一判据：空槽位的 provider 一样会被注册、
 * 一样会回 `signed-out`，只能靠它把空位从渠道列表里剔除。
 */
export function slotConfigured(channelId) {
  // 匿名线路不需要凭据文件：注册表里有这条条目，它就该出现在渠道页。
  // 不加这一条，authless 渠道会永远停在「空闲槽位」——模型选择器里也不会有它。
  if (authTargets()[channelId]?.authless === true) return true;
  return candidatePaths(channelId).some((path) => existsSync(path));
}

/**
 * 面板**渠道页**要展示的渠道 = 已配置的槽位（含被禁用的，好让用户看到"已禁用"并能启用回来）。
 *
 * 空槽位不出现在这里（否则就有一排"未登录"的噪音），但它们会出现在**认证页**里，
 * 等着被粘贴凭据 —— 那就是「添加渠道」。
 */
export function hubChannels(options = {}) {
  const prefs = livePrefs();
  const hidden = new Set(prefs.hiddenChannels);
  const disabled = new Set(prefs.disabledChannels);
  return registryChannels().filter(
    // `hiddenChannels` 只影响"面板列表里显不显示"，**不影响它参不参与** ——
    // 所以签到与单渠道路由（includeHidden）必须把它算进来，否则被隐藏的渠道
    // 会悄悄漏掉每日签到（用户只是不想看见它，不是不想签）。
    (channel) => slotConfigured(channel.id) && (options.includeHidden === true || !hidden.has(channel.id)),
  ).map((channel) => ({
    ...channel,
    disabled: disabled.has(channel.id),
  }));
}
//#endregion

//#region 小工具

const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/**
 * 模型倍率（展示用字符串）。
 *
 * 三个渠道的形态不一样，这里统一成显示字符串：
 *   workbuddy 在 `model.credits`，是字符串（形如 "x0.79"）
 *   qoder     在 `model.rate`，是字符串（形如 "0.5×"）
 *   trae      在 `model.rate`，是**数字**（0.78）—— 来自 `consumption_rate.data.rate`
 *
 * ⚠️ 早先只认字符串，于是 trae 的 `0.78`（number）被当成"没有倍率"直接丢掉。
 * 这里把数字补上格式化成 `x0.78`，与 workbuddy 的写法保持一致。
 */
function modelRate(model) {
  if (typeof model?.rate === "string" && model.rate !== "") return model.rate;
  if (typeof model?.rate === "number" && Number.isFinite(model.rate)) return `x${model.rate}`;
  if (typeof model?.credits === "string" && model.credits !== "") return model.credits;
  return undefined;
}

/** 展示用数字：整数不带小数，最多两位，带千分位。 */
function formatNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(value);
}

/**
 * 账号脱敏：只做"别在截图里裸奔"这一层。
 *
 * 星号固定 3 颗，**不随长度变化** —— 否则打码本身就泄露了账号长度。
 * 短串（≤8）原样返回：那种长度掩掉之后就认不出是哪个账号了，反而有害。
 */
export function maskAccount(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return undefined;
  const at = text.indexOf("@");
  if (at > 0) return `${text.slice(0, Math.min(2, at))}***${text.slice(at)}`;
  if (text.length <= 8) return text;
  return `${text.slice(0, 4)}***${text.slice(-4)}`;
}

//#endregion

//#region 归一化

/**
 * 额度归一化。
 *
 * 三个渠道的额度文档形状完全不同，这里各自收敛成
 * `{ value, label, resetAt?, progress? }`，**展示文案在宿主侧拼好**，客户端不做业务判断。
 */
/**
 * 从渠道套餐行里取「仍有余额」包的最早积分到期（ISO 字符串）。
 * 已耗尽的裂变包 endTimeMs 往往最早，却不再承载可用积分；
 * 整条渠道都没给到期字段时，回退到上层聚合的 endTime 数值。
 */
function earliestLiveExpiry(accounts, fallbackEndTime) {
  let best;
  for (const a of Array.isArray(accounts) ? accounts : []) {
    if (!a || typeof a !== "object") continue;
    const remain = num(a.remain) ?? num(a.remaining);
    if (remain !== undefined && remain <= 0) continue;
    const raw = a.endTimeMs ?? a.endTime ?? a.expireAt ?? a.expiresAt ?? a.expiry ?? a.expireTime;
    const ms = typeof raw === "number" ? raw : (typeof raw === "string" && raw !== "" ? Date.parse(raw) : undefined);
    if (typeof ms === "number" && Number.isFinite(ms) && ms > 0 && (best === undefined || ms < best)) best = ms;
  }
  if (best === undefined && typeof fallbackEndTime === "number" && Number.isFinite(fallbackEndTime)) best = fallbackEndTime;
  return best === undefined ? undefined : new Date(best).toISOString();
}

/**
 * 官网政策兜底：Trae / Qoder 上游没有逐包到期字段时，按免费用户政策给出有限估算。
 * 估算值只影响「最早过期优先」排序和展示，不改余额，也不冒充上游精确值。
 */
function policyCreditExpiryFields(kind, doc) {
  const policy = policyCreditExpiry({ kind, key: kind, providerId: kind, channelId: kind }, doc, Date.now());
  if (!policy) return {};
  return {
    creditExpiry: new Date(policy.expiryMs).toISOString(),
    creditExpiryEstimated: true,
    creditExpirySource: policy.source,
    creditExpiryPolicy: policy.policy,
    creditExpiryUrls: policy.urls,
  };
}

function creditsOf(kind, doc) {
  if (kind === "workbuddy") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts : [];
    /**
     * 个人版与企业版**共用一套算法**：把各包的 size / remain 分别求和。
     *
     * 企业版只有一条 `enterprise` 包（周期总额），求和就是它自己；
     * 个人版是**一长串裂变包** —— 实测 40 个（1 个在消耗 + 39 个满额赠送包），
     * 求和得到的是"总池子"。早先这里只认 `accounts.length === 1`，于是个人版
     * **完全没有进度条**；而其实每个包都带 size（实测 40/40），总量是算得出来的。
     *
     * 这个条反映的是**总池子**的消耗比例（个人版实测 4394/4795 ≈ 92%），
     * 而不是某一个包 —— 后者放在 40 个包的场景里会被误读成"总额度只有 500"。
     */
    const sumSize = accounts.reduce((acc, account) => acc + (num(account.size) ?? 0), 0);
    const sumRemain = accounts.reduce((acc, account) => acc + (num(account.remain) ?? 0), 0);
    const pooled = accounts.length > 0 && sumSize > 0;
    return {
      value: total,
      label:
        total === undefined
          ? undefined
          : pooled
            ? `${formatNumber(total)} / ${formatNumber(sumSize)}`
            : formatNumber(total),
      resetAt: typeof credits.cycleResetTime === "string" ? credits.cycleResetTime : undefined,
      creditExpiry: earliestLiveExpiry(accounts),
      ...pooled && sumRemain > 0 ? { progress: Math.min(1, sumRemain / sumSize) } : {},
      // 包数：个人版动辄几十个包，值得让界面点明"这个数字是几十个包加起来的"。
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  if (kind === "trae") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remain);
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts : [];
    const upstreamExpiry = earliestLiveExpiry(accounts, typeof credits.endTime === "number" ? credits.endTime : undefined);
    return {
      value: remain,
      label:
        remain === undefined
          ? undefined
          : total === undefined
            ? formatNumber(remain)
            : `${formatNumber(remain)} / ${formatNumber(total)}`,
      // Trae 优先使用上游逐包到期时间；拿不到逐包到期时再按官网政策保守估算。
      ...(upstreamExpiry !== undefined ? { creditExpiry: upstreamExpiry } : policyCreditExpiryFields("trae", doc)),
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: remain / total } : {},
    };
  }
  if (kind === "qoder") {
    const quota = doc.quota;
    if (quota === undefined || quota === null) return undefined;
    if (quota.unlimited === true) return { label: "不限量", ...policyCreditExpiryFields("qoder", doc) };
    if (quota.enterprise === true) return { label: "按组织计量", ...policyCreditExpiryFields("qoder", doc) };
    const remaining = num(quota.remaining);
    const total = num(quota.total);
    const used = num(quota.used);
    if (remaining !== undefined) {
      return {
        value: remaining,
        label: total === undefined ? formatNumber(remaining) : `${formatNumber(remaining)} / ${formatNumber(total)}`,
        ...policyCreditExpiryFields("qoder", doc),
        ...total !== undefined && total > 0 ? { progress: remaining / total } : {},
      };
    }
    if (used !== undefined) return { value: undefined, label: `已用 ${formatNumber(used)}`, ...policyCreditExpiryFields("qoder", doc) };
    return undefined;
  }
  if (kind === "codearts") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remain);
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts : [];
    return {
      value: remain,
      label: remain === undefined ? undefined : total === undefined ? formatNumber(remain) : `${formatNumber(remain)} / ${formatNumber(total)}`,
      resetAt: typeof credits.endTime === "number" ? new Date(credits.endTime).toISOString() : (typeof credits.endTime === "string" ? credits.endTime : undefined),
      creditExpiry: earliestLiveExpiry(accounts, typeof credits.endTime === "number" ? credits.endTime : undefined),
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: remain / total } : {},
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  if (kind === "doubao") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remain) ?? num(credits.remaining);
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts : [];
    const upstreamExpiry = earliestLiveExpiry(accounts, typeof credits.endTime === "number" ? credits.endTime : undefined);
    return {
      value: remain,
      label:
        remain === undefined
          ? undefined
          : total === undefined
            ? formatNumber(remain)
            : `${formatNumber(remain)} / ${formatNumber(total)}`,
      resetAt: typeof credits.endTime === "number" ? new Date(credits.endTime).toISOString() : (typeof credits.endTime === "string" ? credits.endTime : undefined),
      ...(upstreamExpiry !== undefined ? { creditExpiry: upstreamExpiry } : policyCreditExpiryFields("doubao", doc)),
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: Math.min(1, remain / total) } : {},
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  return undefined;
}

/**
 * 签到状态归一化。
 *
 * 统一成 `claimable` / `claimed` / `done` / `manual` / `unsupported` / `unavailable` /
 * `unknown` / `failed` 八态。其中 `unsupported`（渠道明确说不支持，重试无用）与
 * `unavailable`（现在问不到，重试可能就好）**必须分开** —— 前者不该给动作入口。
 * `checkinDoc` 是 GET `<checkinPath>` 的返回，**只有 workbuddy 需要**（它的状态文档
 * 不含签到字段，必须额外探一次）；trae / qoder 的状态文档里已经带了。
 */
function checkinOf(kind, doc, checkinDoc) {
  /**
   * [dsh-connect 2026-09-24] 自动签到那一趟拿的是 **POST <checkinPath> 的返回**，
   * 与渠道无关（三个渠道的 claim 都回 `{state}`），所以这段统一放在最前面。
   *
   * 为什么必须走 POST：workbuddy 的活动看板在活动未开放时整份都是默认值，
   * 判不出"今天签没签"；而 POST 的 10001（已签）/ `claimed`（刚领到）是可靠的。
   */
  if (checkinDoc !== undefined && checkinDoc.claim !== undefined) {
    const claim = checkinDoc.claim;
    const state = claim?.state;
    if (state === "claimed") return { state: "claimed", note: "刚刚领取" };
    if (state === "already-claimed" || state === "done") return { state: "done" };
    if (state === "manual-required") return { state: "manual", note: claim?.message };
    if (state === "unsupported") return { state: "unsupported", note: claim?.message };
    if (state === "disabled") return { state: "unavailable", note: claim?.message };
    if (state === "signed-out") return { state: "signed-out" };
    return { state: "failed", note: typeof claim?.message === "string" ? claim.message : "签到返回了未知结果" };
  }
  if (kind === "codearts") {
    // CodeArts 的状态文档直接带 checkin（supported / claimable / claimedToday）；
    // 未登录时必须先判状态，否则主面板签到列会停在 unknown。
    if (doc !== undefined && doc !== null && doc.status === "signed-out") return { state: "signed-out" };
    const ci = doc === undefined || doc === null ? undefined : doc.checkin;
    if (ci === undefined || ci === null) return { state: "unknown" };
    if (ci.supported === false) return { state: "unsupported", note: ci.message };
    if (ci.claimedToday === true || ci.checkedIn === true) return { state: "done" };
    if (ci.claimable === true) return { state: "claimable", note: ci.message };
    return { state: "unknown" };
  }
  if (kind === "doubao") {
    // 豆包工作的状态文档直接带 checkin（supported / claimable / checkedIn / claimedToday / reward）。
    if (doc !== undefined && doc !== null && doc.status === "signed-out") return { state: "signed-out" };
    const ci = doc === undefined || doc === null ? undefined : doc.checkin;
    if (ci === undefined || ci === null) return { state: "unknown" };
    if (ci.supported === false) return { state: "unsupported", note: ci.message };
    if (ci.claimedToday === true || ci.checkedIn === true) return { state: "done" };
    if (ci.claimable === true) {
      return {
        state: "claimable",
        ...(ci.reward === undefined ? {} : { reward: num(ci.reward) }),
        note: ci.message,
      };
    }
    return { state: "unknown" };
  }
  if (kind === "workbuddy") {
    // workbuddy 的 GET /checkin 回 `{ok:true,data:{active,today_checked_in,…}}`
    // 或 `{ok:false,code,message}`；它读的是**活动看板**，活动未开放时整份都是默认值，
    // 所以 active !== true 时只能给 unknown，不能断言"今天没签"。
    if (checkinDoc === undefined) return { state: "unknown" };
    if (checkinDoc.ok !== true) {
      return checkinDoc.code === undefined
        ? { state: "unknown" }
        : { state: "failed", note: checkinDoc.message };
    }
    const data = checkinDoc.data ?? {};
    // 企业账号：provider 已经明说不支持，别再渲染成可点的「签到」。
    if (data.unsupported === true) return { state: "unsupported", note: data.message };
    /**
     * 国际版（WorkBuddy AI）**没有签到活动** —— 2026-10-11 实测：它的
     * `daily-checkin` 回 10001「签到活动未开启或已过期」，而国区个人号同期回
     * 「今天已签到，请明天再来」。所以它的看板默认值不是"今天还没签"，而是
     * "这里根本没有这个活动"，不该给动作入口。
     *
     * 判据用状态文档里的 `domain`：国际版是 `*.workbuddy.ai`，与 provider 侧
     * `regionOf` 同一套规则（那边是唯一事实源，这里只是读同一个字段，不重复定义区域表）。
     *
     * 自动签到开着时通常走不到这里（`10001 未开启` 已归一成 unsupported）；这条是
     * 用户关掉自动签到、或自动那一趟失败时的兜底 —— 否则界面会给出一个**可点的『签到』**，
     * 用户点一下才发现什么都没有，正是上面企业号那条注释要避免的"假动作入口"。
     */
    const domain = typeof doc.domain === "string" ? doc.domain.trim().toLowerCase() : "";
    if (domain === "workbuddy.ai" || domain.endsWith(".workbuddy.ai")) {
      return { state: "unsupported", note: "WorkBuddy AI 国际版没有签到活动" };
    }
    // ⚠️ 看板 `active:false` / `today_checked_in:false` 是**默认值**（上游在活动未开放时
    // 整份文档都是默认值，插件自己的注释也警告过不能据此断言"今天没签"）。
    // 实测国区渠道的看板长期 active=false，而 daily-checkin 是活的、
    // 幂等（已签回 code 10001 → already-claimed）。所以这种情况给**可点的签到**，
    // 点了以真实结果为准，而不是给一个死的"未知"。
    if (data.today_checked_in === true) return { state: "done" };
    return {
      state: "claimable",
      ...data.active === true ? {} : { note: "签到看板未开放（默认值）；点『签到』以实际结果为准" },
    };
  }
  if (kind === "trae") {
    const checkin = doc.checkin;
    if (doc.checkinError !== undefined) return { state: "failed", note: String(doc.checkinError).slice(0, 300) };
    if (checkin === undefined || checkin === null) return { state: "unknown" };
    if (checkin.enable === false) return { state: "unsupported", note: "Trae 当前未开放签到" };
    if (checkin.checkedIn === true) return { state: "done" };
    return { state: "claimable", ...checkin.credits === undefined ? {} : { reward: num(checkin.credits) } };
  }
  if (kind === "qoder") {
    const checkin = doc.checkin;
    if (doc.checkinError !== undefined) return { state: "failed", note: String(doc.checkinError).slice(0, 300) };
    if (checkin === undefined || checkin === null) return { state: "unknown" };
    if (checkin.supported === false) return { state: "unsupported", note: checkin.reason };
    // 有可领 → 就给**可点的签到**：领取接口是真的（`POST /sash/api/v1/me/campaigns/<id>/claim`），
    // 见 providers/qoder/index.js 的 createQoderAccountClient 函数头。
    // 这里曾经只能报 `manual`（"去桌面 App 领"），那是基于「OpenAPI 平面没有 claim 端点」的
    // 错误结论 —— 那条路径是活动页拼出来的，静态搜字符串搜不到（2026-09-27 更正）。
    if (checkin.claimable === true) {
      return {
        state: "claimable",
        ...checkin.reward === undefined ? {} : { reward: num(checkin.reward) },
        note: checkin.reason,
      };
    }
    // 只有「今天真已领过」才算 done。showCampaign=true 但 claimable=false、claimedToday=false
    // 只是「活动页开着、今天签到福利未刷新」（Qoder 通常 10:00 才放）；旧逻辑在这里误报 done，
    // 用户以为签到了却不到账（2026-11-21 修正）。
    if (checkin.claimedToday === true) return { state: "done" };
    if (checkin.retryable === true || checkin.showCampaign === true) {
      return {
        state: "unsupported",
        note: checkin.reason ?? "签到窗口尚未开放，将在开放后自动补领",
        ...Number.isFinite(checkin.retryAt) ? { retryAt: checkin.retryAt } : {},
      };
    }
    // [dsh-connect 2026-09-27] 「压根没有活动」：`showCampaign=false` 且 `claimable=false`
    // 且 `campaigns:[]`。必须报 unsupported → 界面显示"不适用"、不给动作入口。
    //
    // ⚠️ 注意这个形状**有两种来源**，必须都能覆盖：
    //   1. 账号确实没有任何进行中的活动（企业号、活动之间的空档）；
    //   2. **请求头 `Cosy-ClientType` 用错**——服务端不报错，只回一份同样形状的空文档。
    //      这正是 2026-09-27「Qoder 签到看着没成功」的根因（当时用的是 5，本端点是门控的，
    //      正确值是 10）。所以看到这一支先怀疑头，别急着下"账号没活动"的结论。
    // 无论如何**不能**报 already-claimed —— 那会被 normalizeClaim 映射成 done，
    // 界面显示"已签到"，用户以为签到成功却看不到积分增加。
    return { state: "unsupported", note: checkin.reason ?? "当前账号没有进行中的签到活动" };
  }
  return { state: "unknown" };
}

/** 各 kind 的适配器：要不要额外探签到、怎么归一化。 */
const KIND_ADAPTERS = {
  // probeCheckin：状态文档里没有签到信息、需要额外探一次（只有 workbuddy 这样）
  // autoClaim   ：能被"自动签到"直接领取。
  //                qoder **可以**：`POST /sash/api/v1/me/campaigns/<id>/claim` 是真实存在的
  //                领取接口（2026-09-27 更正；早先以为领取只能在桌面 App 里做，
  //                那条结论来自"静态搜不到 claim 路径"，而该路径是活动页拼出来的）。
  workbuddy: { probeCheckin: true, autoClaim: true, creditsOf, checkinOf },
  trae: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  qoder: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  // CodeArts 的每日签到走 POST /plugins/dsh-connect/codearts/checkin（幂等），状态文档里不需要额外探一次。
  codearts: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  /**
   * [custom 2026-11-21] 自定义路由：没有回环端点、没有签到、没有积分。
   *
   * 必须显式登记，否则下面 probeChannel 的 `KIND_ADAPTERS[kind] ?? KIND_ADAPTERS.workbuddy` 会
   * 让它借到 workbuddy 的适配器，然后去 POST 一个根本不存在的 checkinPath —— 结果是
   * 每次刷新面板都多一条无意义的失败请求。两个开关都关死，状态行由我们自己合成。
   */
  custom: { probeCheckin: false, autoClaim: false, creditsOf, checkinOf },
  // [doubao 2026-12] 豆包工作：有回环状态端点（/plugins/dsh-connect/doubao/status）
  // 与每日签到端点（/plugins/dsh-connect/doubao/checkin），状态文档直接带 checkin 字段，无需额外探一次。
  doubao: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
};

/**
 * 把一条渠道的原始响应收敛成统一行。
 *
 * 契约：**永不抛**。任何解析失败都降级成 `state:"error"` 的一行，
 * 这样弹窗里能看到"这一条怎么了"，而不是整份文档 500。
 */
export function normalizeChannel(channel, raw, checkinDoc, transportError) {
  const base = {
    id: channel.id,
    provider: channel.provider,
    displayName: channel.displayName,
    kind: channel.kind,
    credentialHint: channel.credentialHint,
  };
  if (raw === undefined) {
    return {
      ...base,
      state: "unavailable",
      error: transportError === undefined ? "插件未响应（未安装或未启动）" : briefMessage(transportError),
    };
  }
  if (typeof raw !== "object" || raw === null) return { ...base, state: "error", error: "状态文档不是对象" };
  if (raw.status === "signed-out") {
    return { ...base, state: "signed-out", error: typeof raw.reason === "string" ? raw.reason : undefined };
  }
  if (raw.status !== "signed-in") return { ...base, state: "error", error: `未知状态 ${JSON.stringify(raw.status)}` };

  const adapter = KIND_ADAPTERS[channel.kind] ?? KIND_ADAPTERS.workbuddy;
  const account =
    channel.kind === "workbuddy"
      ? raw.nickname
      : typeof raw.account === "string" && raw.account !== ""
        ? raw.account
        : raw.email;

  let credits;
  let creditsError;
  try {
    credits = adapter.creditsOf(channel.kind, raw);
  } catch (error) {
    creditsError = briefMessage(error);
  }

  let checkin;
  try {
    checkin = adapter.checkinOf(channel.kind, raw, checkinDoc);
  } catch (error) {
    checkin = { state: "unknown", note: briefMessage(error) };
  }

  return {
    ...base,
    state: "signed-in",
    account: maskAccount(account),
    /**
     * Trae 渠道把「现在接的是哪个产品」透出（`cn` = Trae CN IDE，现役；
     * `solo` = 并入前导出的那份 TRAE SOLO CN 旧快照）。
     *
     * 为什么不能让面板自己拼进 `displayName`：那个字段是用户在认证页「改名」写的，
     * 覆盖它等于吃掉用户的命名。所以单列一个标签，由界面画成名字旁边的小 chip。
     * 两条接法共用 `connect-auth/trae.json` 这一份凭据（最后一次导出者赢），
     * 界面上没有这个标签就完全看不出当前用的是哪一份 —— 出问题时无从下手。
     */
    ...typeof raw.productLabel === "string" && raw.productLabel !== ""
      ? { product: raw.product, productLabel: raw.productLabel, packageType: raw.packageType }
      : {},
    /**
     * Trae 的**账号 userId**，原样透出去。
     *
     * 认证页与池浮层都靠它区分「trae」与「trae2」是不是同一个号：两个槽被
     * adopt 成同号时 `account` 都是「特依安」，只有 userId 能作为**同一性**判据。
     * 前端登录时也把它当 `expectUserId` 回传，让 login.js 的账号守卫生效 ——
     * 没有这一关时，浏览器记着上一个号，用户点回原号就会静默覆盖另一个槽
     * （2026-11-22 的事故）。
     */
    ...typeof raw.userId === "string" && raw.userId !== "" ? { userId: raw.userId } : {},
    modelCount: Array.isArray(raw.models) ? raw.models.length : num(raw.modelCount),
    /**
     * 「取上游声明的最大上下文窗口」这个偏好，**透到面板每一行**。
     *
     * 上游对同一个模型会声明多档窗口（实测国际版的 `deepseek-v4.1-flash` 是
     * `300000` / `1000000` 两档），而适配器只广告一档。后端只对
     * 「国际版槽位 + 设置可写」下发这个字段（见 providers/workbuddy/index.js 的
     * `maximumContextWindowField`），所以它的**存在与否**就是"这一行该不该显示
     * 那个开关"的完整答案，值就是"现在开着还是关着"。
     *
     * 为什么要透到面板行：它以前只藏在 workbuddy 设置卡片的 Context 页里，
     * 而面板才是用户管渠道的地方 —— 不搜就找不到。
     *
     * ⚠️ 这是**全局**偏好（settings 里只有一个键），不是每个槽位一份：
     * 在 workbuddy4 上点，workbuddy5 也跟着变。所以 tooltip 里写明了这点。
     */
    ...typeof raw.useMaximumContextWindow === "boolean" ? { maximumContextWindow: raw.useMaximumContextWindow } : {},
    // 面板要按渠道列模型做"禁用"配置；上限 200 条，避免把超大目录塞进浏览器。
    ...Array.isArray(raw.models)
      ? {
          models: raw.models
            .slice(0, 200)
            .map((m) => ({
              id: String(m?.id ?? ""),
              name: String(m?.name ?? m?.id ?? ""),
              ...modelRate(m) === undefined ? {} : { rate: modelRate(m) },
            }))
            .filter((m) => m.id !== ""),
        }
      : {},
    credits,
    ...raw.creditsError === undefined && raw.quotaError === undefined ? {} : { creditsError: String(raw.creditsError ?? raw.quotaError).slice(0, 300) },
    ...creditsError === undefined ? {} : { creditsError },
    checkin,
  };
}

/**
 * 签到结果的归一化。
 *
 * 三个插件的 claim 返回各自的 `state` 字面量，这里映射成统一态 + 原样透出 note。
 * 注意 Qoder **永远不会回 `claimed`**（领取动作在桌面 App 里），只会回 `manual-required`。
 *
 * `unsupported` 与 `unavailable` 是**两件事**，别合：
 *   - `unsupported` = 渠道**明确**说了不支持（企业版账号、活动未开放）→ 界面显示"不适用"，
 *     不给动作入口，重试也没用；
 *   - `unavailable` = **现在问不到**（插件没装 / 没登录）→ 界面显示"未响应"，重试可能就好了。
 * 早先把两者都压成 `unavailable`，结果企业版账号会显示成一个可点的「签到」按钮。
 */
export function normalizeClaim(channel, payload, transportError) {
  if (transportError !== undefined) {
    return { id: channel.id, displayName: channel.displayName, state: "failed", note: briefMessage(transportError) };
  }
  const base = { id: channel.id, displayName: channel.displayName };
  if (payload === undefined || typeof payload !== "object") return { ...base, state: "failed", note: "签到接口没有返回可解析的 JSON" };
  // note 优先取插件自己的 `note`（ux-v46：trae 的「未校验到账」只在 note 里，旧代码只认 message 会把它丢掉），
  // 再退回上游的 `message`；两者都是给人看的一句话，统一截断 300 字。
  const noteSource = typeof payload.note === "string" && payload.note !== "" ? payload.note : payload.message;
  const note = typeof noteSource === "string" && noteSource !== "" ? noteSource.slice(0, 300) : undefined;
  switch (payload.state) {
    case "claimed":
      return { ...base, state: "claimed", ...note === undefined ? {} : { note } };
    case "already-claimed":
      return { ...base, state: "done" };
    case "manual-required":
      return { ...base, state: "manual", ...note === undefined ? {} : { note }, ...typeof payload.campaignUrl === "string" ? { campaignUrl: payload.campaignUrl } : {} };
    case "pending":
    case "retryable":
      return { ...base, state: "unsupported", ...note === undefined ? { note: "签到窗口尚未开放，将在开放后自动补领" } : { note }, ...Number.isFinite(payload.retryAt) ? { retryAt: payload.retryAt } : {} };
    case "unsupported":
      return { ...base, state: "unsupported", ...note === undefined ? {} : { note } };
    case "disabled":
      return { ...base, state: "unavailable", ...note === undefined ? {} : { note } };
    case "signed-out":
      return { ...base, state: "signed-out" };
    default:
      return { ...base, state: "failed", ...note === undefined ? { note: `未知返回 ${JSON.stringify(payload.state)}` } : { note } };
  }
}

//#endregion

//#region 扇出

/**
 * 扇出基址（无请求上下文时的兜底）：`DSH_PORT` → `DSH_WEB_URL` 的端口 → 3079。
 *
 * 正常路径走 {@link fanoutBaseOf}：由**进来的请求 Host** 决定（见 `loopbackBaseFrom`
 * 的说明）。这里只是没有请求可依时的兜底 —— 例如测试直接调 `probeAll()`、
 * 或将来有别的东西在进程内主动探一次状态。
 *
 * `DSH_WEB_URL` 那一档是为桌面宿主加的：它按 `dsh web --port <n>` 起服务，
 * `DSH_PORT` 不在其进程环境里（那是 compose 注入的），但 GUI 地址会以
 * `DSH_WEB_URL` 暴露给宿主侧。
 *
 * 另：后台定时任务没有 req 上下文，会用 {@link lastKnownBase}（由真实请求喂入）兜底。
 */
/**
 * 最近一次由真实请求解析出的回环基址。
 *
 * 后台定时任务（签到补领 sweep）没有 req 上下文，无法走 fanoutBaseOf(req)；
 * 面板被客户端轮询时会不断喂这里，于是后台任务也能拿到与 GUI 一致的正确端口。
 * 这比依赖进程 env 更稳：桌面宿主进程里往往没有 DSH_PORT，写死 3079 更会打空。
 * loopbackBaseFrom 只接受回环 Host，记录值天然安全。
 */
let lastKnownBase = null;

/**
 * 严格回环基址：只返回有证据的端口（最近一次真实请求的 Host，或显式 env），
 * 没有任何可靠来源时返回 null。后台补领 sweep 用它，宁可跳过这一轮，也不猜
 * 3079 把 fetch failed 写进队列——那会把真正的重试机会浪费在一次假失败上。
 */
function loopbackBaseStrict() {
  if (lastKnownBase) return lastKnownBase;
  const fromEnv = String(process.env.DSH_PORT ?? "").trim();
  if (fromEnv !== "") return `http://127.0.0.1:${fromEnv}`;
  try {
    const url = new URL(String(process.env.DSH_WEB_URL ?? "").trim());
    if (url.protocol === "http:" && url.port !== "") return `http://127.0.0.1:${url.port}`;
  } catch {
    /* 缺失/畸形都不算可靠来源 */
  }
  return null;
}

function loopbackBaseFallback() {
  return loopbackBaseStrict() ?? `http://127.0.0.1:3079`;
}

/**
 * 本次扇出该用的基址：**请求 Host 优先**，拿不到再回退。
 *
 * 为什么不是"进程级常量"：桌面宿主的端口是启动参数（动态的），而每个进来的请求
 * 都自带正确的 Host。以请求为准，同一个进程里既不需要读环境变量、也不怕将来
 * 换端口。非回环 Host 会被 `loopbackBaseFrom` 拒掉，不会拿外部输入当跳板。
 */
let cachedLoopbackHeaders = {};
function fanoutHeadersOf(req) {
  const out = {};
  if (typeof req?.headers?.cookie === "string" && req.headers.cookie !== "") out.cookie = req.headers.cookie;
  if (typeof req?.headers?.authorization === "string" && req.headers.authorization !== "") out.authorization = req.headers.authorization;
  if (Object.keys(out).length > 0 && loopbackRequest(req)) cachedLoopbackHeaders = { ...out };
  return out;
}

function fanoutBaseOf(req) {
  const fromRequest = loopbackBaseFrom(req?.headers?.host);
  if (fromRequest) {
    const first = lastKnownBase === null;
    lastKnownBase = fromRequest;
    if (first && typeof onFirstBase === "function") {
      try { onFirstBase(); } catch {}
    }
  }
  return fromRequest ?? loopbackBaseFallback();
}
let onFirstBase = null;

async function fetchRoute(path, { method = "GET", timeoutMs = FANOUT_TIMEOUT_MS, base = loopbackBaseFallback(), headers: extraHeaders } = {}) {
  const hdrs = { Accept: "application/json", Origin: base, ...(extraHeaders ?? {}) };
  const response = await directFetch(`${base}${path}`, {
    method,
    headers: hdrs,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    // 404 = 该渠道插件没装；其余按错误透出。
    throw new Error(response.status === 404 ? "404（该渠道插件未安装）" : `HTTP ${response.status}：${text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`返回的不是 JSON：${text.slice(0, 120)}`);
  }
}

/** 签到补领队列：未到账 / 窗口未开时排队，到点由后台 sweep 自动重试（仅 qoder / trae）。 */
function retryFilePath() {
  return join(resolveDshHome(), ".dsh-checkin-retry.json");
}
let retryObserver = () => {};
function noteClaimOutcome(channel, payload) { try { retryObserver(channel, payload); } catch {} }
function dayKeyOf() { return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10); }
function next1005() {
  const now = Date.now();
  const s = new Date(now + 8 * 3600 * 1000);
  const at = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate(), 10, 5, 0, 0) - 8 * 3600 * 1000;
  return now < at ? at : at + 24 * 3600 * 1000;
}
function today2350() {
  const s = new Date(Date.now() + 8 * 3600 * 1000);
  return Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate(), 23, 50, 0, 0) - 8 * 3600 * 1000;
}
function freshRetryDoc() { return { version: 1, updatedAt: "", days: {}, pending: {} }; }
function readRetryDoc() {
  try {
    const file = retryFilePath();
    if (!existsSync(file)) return freshRetryDoc();
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || raw.version !== 1 || typeof raw.days !== "object" || raw.days === null || typeof raw.pending !== "object" || raw.pending === null) return freshRetryDoc();
    const keys = Object.keys(raw.days).sort();
    for (const old of keys.slice(0, Math.max(0, keys.length - 7))) delete raw.days[old];
    // ux-v58：pending 只保留「今天的、还没撞上限的」条目。
    // 旧实现只裁 days（保留最近 7 天），pending 永不清理 —— 于是 qoder1 那条
    // {day:"2026-11-22", attempts:24} 在每一轮 sweep 里都被当成「今天待补领」：
    // 它的 day 不是今天，于是 due 过滤里的 p.day === day 判据把 attempts 上限绕过去，
    // 每 30 分钟白打一次上游、每次都失败、积分永远不增。这就是「一直补领、积分不涨」的空转来源。
    const today = dayKeyOf();
    for (const [id, entry] of Object.entries(raw.pending)) {
      const okDay = entry && typeof entry === "object" && entry.day === today;
      const okAttempts = entry && Number.isFinite(entry.attempts) && entry.attempts < 24;
      if (!okDay || !okAttempts) delete raw.pending[id];
    }
    return { version: 1, updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "", days: raw.days, pending: raw.pending };
  } catch { return freshRetryDoc(); }
}
function writeRetryDoc(doc) {
  const file = retryFilePath();
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    doc.updatedAt = new Date().toISOString();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(doc), { encoding: "utf8", mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch {
    try { unlinkSync(tmp); } catch {}
  }
}
export function observeClaimOutcome(channel, payload) {
  const state = payload && payload.state;
  const id = channel && channel.id ? channel.id : "unknown";
  const kind = channel && channel.kind;
  const day = dayKeyOf();
  const at = new Date().toISOString();
  const doc = readRetryDoc();
  if (!doc.days[day]) doc.days[day] = {};
  const prev = doc.pending && doc.pending[id];
  const clear = () => { if (doc.pending && doc.pending[id]) delete doc.pending[id]; };
  if (state === "claimed" || state === "already-claimed" || state === "done") {
    doc.days[day][id] = { state: "done", at, attempts: prev ? prev.attempts : 0 };
    clear();
    // ux-v55：签到真到账（credited>0）后，把登记的到期日往后推 1 天（+100 积分晚一天过期）。
    if (state === "claimed" && typeof payload.credited === "number" && payload.credited > 0) {
      try { rollRegistryExpiry(id, 1); } catch {}
    }
  } else if (state === "signed-out" || state === "manual-required" || state === "disabled" || state === "unavailable") {
    if (kind !== "qoder" && kind !== "trae") {
      doc.days[day][id] = { state: "attempted", at };
    }
    clear();
  } else if (state === "unsupported") {
    if (kind === "qoder" && Date.now() < next1005()) {
      doc.pending[id] = { id, kind, day, reason: "unsupported", firstAt: prev ? prev.firstAt : at, lastAt: at, nextAt: next1005(), attempts: prev ? prev.attempts : 0 };
    } else {
      doc.days[day][id] = { state: "unsupported", at };
      clear();
    }
  } else if (state === "pending" || state === "retryable" || state === "failed") {
    if (kind !== "qoder" && kind !== "trae") {
      doc.days[day][id] = { state: "attempted", at };
      clear();
      writeRetryDoc(doc);
      return;
    }
    let nextAt;
    if (kind === "qoder" && Number.isFinite(payload.retryAt)) nextAt = payload.retryAt;
    else if (kind === "qoder") nextAt = next1005();
    else nextAt = Date.now() + 20 * 60 * 1000;
    const cutoff = today2350();
    if (nextAt > cutoff) nextAt = cutoff;
    const attempts = (prev ? prev.attempts : 0) + 1;
    if (attempts > 24) return;
    doc.pending[id] = { id, kind, day, reason: state, message: typeof payload.message === "string" ? payload.message.slice(0, 200) : undefined, firstAt: prev ? prev.firstAt : at, lastAt: at, nextAt, attempts };
  } else return;
  writeRetryDoc(doc);
}
/** 后台补领扫描：尊重 autoCheckin / disabledChannels，覆盖全部可签到渠道的每日幂等首签及 qoder/trae 补领队列。 */
export async function runCheckinRetrySweep(deps) {
  try {
    const prefs = typeof deps.prefs === "function" ? deps.prefs() : {};
    if (prefs.autoCheckin !== true) return;
    const disabled = new Set(Array.isArray(prefs.disabledChannels) ? prefs.disabledChannels : []);
    const doc = readRetryDoc();
    const day = dayKeyOf();
    const now = Date.now();
    const due = (typeof deps.channels === "function" ? deps.channels() : []).filter((ch) => {
      if (!ch || disabled.has(ch.id)) return false;
      if (ch.kind === "custom" || ch.localOnly === true) return false;
      const done = doc.days && doc.days[day] && doc.days[day][ch.id];
      if (done && (done.state === "done" || done.state === "unsupported")) return false;
      if (ch.kind !== "qoder" && ch.kind !== "trae") {
        // workbuddy / codearts / doubao：每天自动幂等尝试一次，不进失败重试队列。
        return !(done && done.state === "attempted");
      }
      const p = doc.pending && doc.pending[ch.id];
      // ux-v58：上限只认 attempts，不再要求 p.day === day —— 跨天残留的旧条目
      // 已被 readRetryDoc 清掉，这里再兜一层，避免任何形态的「永不到期」记录空转。
      if (p && Number.isFinite(p.attempts) && p.attempts >= 24) return false;
      if (p && Number.isFinite(p.nextAt) && p.nextAt > now) return false;
      return true;
    });
    // 无可靠端口（面板尚未轮询、env 也没有）时跳过本轮，避免打 3079 写脏队列；
    // 等面板请求喂入 lastKnownBase 后，周期 sweep 再真正执行补领。
    if (due.length === 0) return;
    const base = loopbackBaseStrict();
    if (!base) return;
    for (const ch of due) {
      try {
        const res = await fetchRoute(ch.checkinPath, { method: "POST", timeoutMs: 25000, base, headers: cachedLoopbackHeaders });
        noteClaimOutcome(ch, res);
      } catch (error) {
        noteClaimOutcome(ch, { state: "failed", message: briefMessage(error) });
      }
    }
  } catch {}
}

/**
 * 自定义路由的状态行 —— **本地合成，不发任何请求**。
 *
 * 为什么不在 provider 侧给它开一个 /plugins/dsh-connect/custom/<id>/status：
 * 那需要新增 web 路由，而 DSH 里新注册的路由要重启才生效（README 已有说明），
 * 恰恰是「别人下载插件、在面板里加一条线路」这个场景最不能接受的代价。
 * 而这里要回答的问题本来就只有三个，全部在本地就能答：
 *   ① 密钥配了没（看 `connect-auth/<id>.key` 在不在）；
 *   ② 这条线路声明了哪些模型（注册表里的 models）；
 *   ③ 上游地址是什么（注册表里的 baseUrl + apiPath，展示给用户核对）。
 * 真实的连通性由第一次转发去验证 —— 那才是唯一有意义的证据。
 */
function probeCustomChannel(channel) {
  const configured = slotConfigured(channel.id);
  const models = Array.isArray(channel.models) ? channel.models : [];
  return {
    id: channel.id,
    provider: channel.provider,
    displayName: channel.displayName,
    kind: channel.kind,
    credentialHint: channel.credentialHint,
    // 密钥文件在 = 配好了。这里不探上游：面板刷新一次就发 N 个外网请求，
    // 既慢又会把没配好的线路刷成一堆红色。
    state: configured ? "signed-in" : "signed-out",
    ...configured ? {} : { error: "尚未写入 API Key" },
    account: configured ? `自定义 · ${hostOf(channel.baseUrl)}` : undefined,
    modelCount: models.length,
    // normalizeChannel 的 models 形状（{id,name}），面板据此画模型清单/禁用项。
    models: models.map((id) => ({ id, name: id })),
  };
}

/** 从 URL 里抠出 host 给状态行用（抠不出就原样回，绝不抛）。 */
function hostOf(baseUrl) {
  if (typeof baseUrl !== "string" || baseUrl === "") return "未配置地址";
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** 扇出一条渠道：拉状态（workbuddy 还要额外探一次签到看板）。 */
export async function probeChannel(channel, options = {}) {
  const base = options.base ?? loopbackBaseFallback();
  const headers = options.headers;
  // custom 没有回环端点：必须在 fetchRoute 之前返回，否则会请求 statusPath="" → 打到自己。
  if (channel.kind === "custom" || channel.localOnly === true) return probeCustomChannel(channel);
  let raw;
  try {
    raw = await fetchRoute(channel.statusPath, { base, headers });
  } catch (error) {
    return normalizeChannel(channel, undefined, undefined, error);
  }
  const adapter = KIND_ADAPTERS[channel.kind] ?? KIND_ADAPTERS.workbuddy;
  let checkinDoc;
  const signedIn = raw !== undefined && raw.status === "signed-in";
  const disabled = options.disabledChannels instanceof Set ? options.disabledChannels : undefined;
  const isDisabled = disabled ? disabled.has(channel.id) : channel.disabled === true;
  if (options.autoCheckin === true && adapter.autoClaim === true && signedIn && !isDisabled) {
    const retryDoc = readRetryDoc();
    const todayEntry = retryDoc.days?.[dayKeyOf()]?.[channel.id];
    if (todayEntry?.state === "done") {
      checkinDoc = { claim: { state: "already-claimed", at: todayEntry.at } };
    } else if (todayEntry?.state === "unsupported") {
      checkinDoc = { claim: { state: "unsupported", at: todayEntry.at } };
    } else {
      // 自动签到：POST 领取（幂等）。这一趟同时把"今天签没签"带回来。
      try {
        const claimPayload = await fetchRoute(channel.checkinPath, { method: "POST", timeoutMs: 25000, base, headers });
        noteClaimOutcome(channel, claimPayload);
        checkinDoc = { claim: claimPayload };
      } catch (error) {
        checkinDoc = { claim: { state: "failed", message: briefMessage(error) } };
        noteClaimOutcome(channel, { state: "failed", message: briefMessage(error) });
      }
    }
  } else if (adapter.probeCheckin === true && signedIn) {
    try {
      checkinDoc = await fetchRoute(channel.checkinPath, { base, headers });
    } catch {
      /* 签到看板拿不到不影响这一行；checkin 会退化成 unknown */
    }
  }
  return normalizeChannel(channel, raw, checkinDoc);
}

/** 扇出所有渠道（并发，互不影响）。 */
export async function probeAll(channels = registryChannels(), options = {}) {
  const results = await Promise.all(channels.map((channel) => probeChannel(channel, options)));
  return results;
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

//#endregion

//#region 设置段

/**
 * hub 自己能改的东西：只有几个偏好项，业务配置一律留在各插件自己那里。
 *
 * ## 为什么每个字段都带 `.volatile()`
 *
 * DSH 0.1.7-rc.2 起 `ctx.settings` 由 `SettingsProvider`（插件 `register(ns, schema)`
 * 自建命名空间）换成了 `SettingsForms`（**插件自己的 `Config` 就是表单**）。
 * 新版只把「**volatile** 字段」当作可编辑字段（见 `dsh-settings` 的
 * `volatileForm` / `isVolatilePath`）：没有 volatile 字段的条目会被直接跳过
 * —— `describe()` 不返回它、`update()` 报 `has no volatile fields`。
 *
 * 约束（`schemastery` 的 `validateVolatileSchema`）：volatile **不能嵌套**，
 * 且数组/字典的**元素内**不能标 volatile（索引不是固定路径）。所以这里的规则是
 * 「根对象不标，每个直接子字段标」；`z.array(z.string())` 标在数组本身上。
 *
 * 这个 schema 现在**同时**是插件的 `Config`（见 lib/index.js 的 `export const Config`），
 * 所以改这里的字段 = 同时改设置表单和插件配置，二者不会再漂移。
 */
export const HUB_SECTION = z.object({
  autoCheckin: z.boolean().default(true).description("打开面板时自动领取各渠道的每日签到（幂等；同时也是 workbuddy 签到状态的唯一可靠来源）").volatile(),
  showDockButton: z.boolean().default(true).description("已停用：渠道中心入口不再注册（ux-v6 起），此键仅为配置兼容保留").volatile(),
  hiddenChannels: z.array(z.string()).default([]).description("在面板里隐藏的渠道 id").volatile(),
  /**
   * 被**禁用**的渠道 id。
   *
   * 与 `hiddenChannels` 是两件事，别混：
   *   - `hiddenChannels` —— 面板列表里不显示，但模型照常可用（少看一眼而已）；
   *   - `disabledChannels` —— 该渠道所有模型对模型选择器**不可见**，也不参与一键签到。
   *     凭据保留，随时可启用回来。
   *
   * 实现复用既有的 `setExternalHidden` 钩子（与"禁用单个模型"同一条路），
   * 所以**运行时即刻生效，不需要重启**。
   */
  disabledChannels: z.array(z.string()).default([]).description("禁用的渠道 id（其模型不可见、不参与签到；凭据保留）").volatile(),
  disabledModels: z.array(z.string()).default([]).description("禁用的模型，条目形如 <provider id>/<模型 id>").volatile(),
  /**
   * 国际版（WorkBuddy AI）模型是否使用上游声明的**最大**上下文窗口。
   *
   * 上游对同一个模型会同时声明多档窗口（实测 `deepseek-v4.1-flash` 是
   * 300K / 1M），而适配器只广告一档。默认取最大 —— 这是用户在国际版客户端里
   * 本来就能开的能力，没有理由在 DSH 里把它砍成 300K。关掉即回到上游的默认档。
   *
   * ⚠️ 这条偏好**必须**挂在这里（面板/插件自己的 `Config`），不能挂在
   * workbuddy 子模块那份 `Config` 上：宿主只投影**插件条目**的 `Config`
   * （= 本 schema），子模块的 schema 没有任何人会读（详见 lib/index.js 的
   * `export const Config` 与 providers/workbuddy/index.js 的 setPreferences）。
   */
  useMaximumContextWindow: z.boolean().default(true).description("国际版模型使用上游声明的最大上下文窗口（如 deepseek-v4.1-flash 的 1M）").volatile(),
  /**
   * 积分池（provider id 为 dsh-pool，昵称「积分池」，也就是「驼峰」）。
   *
   * 打开后各渠道的同名模型会被**合并成一个条目**，选一次即代表整组；
   * 真实发往哪条渠道由池在请求时按「积分最早过期优先」决定，中途换渠道不换模型。
   * 关掉则池 provider 的模型列表为空 —— 选择器里看不到积分池，各渠道照旧单独可选。
   */
  poolEnabled: z.boolean().default(true).description("启用积分池（把 workbuddy / trae / qoder / 代金券合并成一个模型选择器，按积分过期顺序路由）").volatile(),
  /**
   * 代金券（阿里云百炼）是否**优先**于积分包。
   *
   * 默认 false：代金券当最后一级兜底（它按 token 计费、不占积分包额度）。
   * 打开后代金券提到最前，先用完再用积分包。
   */
  poolVoucherFirst: z.boolean().default(false).description("代金券优先于积分包（默认关闭：代金券作为最后一级兜底）").volatile(),
  /**
   * 「不同渠道的相同模型合并」开关。
   * 默认 true：同名模型合并成一个条目，池按积分最早过期挑路由。
   * 关掉：每条渠道的模型都单独列出（名字带渠道名），某个合并模型失灵时
   * 可以直接挑到运行正常的那条路由，不改动池内部的过期顺序算法。
   */
  poolMergeModels: z.boolean().default(true).description("合并不同渠道的相同模型（关掉后各渠道模型单独可选，便于绕过失灵的路由）").volatile(),
  /** 「按性价比排序」开关：只在这批白名单模型里切换排序，集合恒定不变。 */
  poolCostFirst: z.boolean().default(false).description("模型列表按性价比排序（免费优先，其余按倍率升序）").volatile(),
  /** 「显示路由来源」开关：打开后模型名后拼出来自哪个渠道；关闭时只显示模型名（默认）。 */
  poolShowRoutes: z.boolean().default(false).description("显示模型来自哪个渠道（默认关闭：只显示模型名）").volatile(),
  /** 切模型时是否自动把思考强度拉到该模型最高档（默认关：保留手动选择的强度，首字更快）。 */
  poolAutoBoostEffort: z.boolean().default(false).description("切换模型时自动把思考强度提到最高档（默认关闭：保留你手动选的强度，响应更快）").volatile(),
  /** ux-v14「当日积分优先烧」：有当天午夜就作废的签到余额时，先把它烧完再轮到别的路由（默认开）。 */
  poolBurnExpiringFirst: z.boolean().default(true).description("当日将过期的积分优先用完，再切换其他路由（默认开启：签到余额当天作废，不烧就浪费）").volatile(),
});

export const HUB_DEFAULTS = { autoCheckin: true, showDockButton: true, hiddenChannels: [], disabledChannels: [], disabledModels: [], useMaximumContextWindow: true, poolEnabled: true, poolVoucherFirst: false, poolMergeModels: true, poolCostFirst: false, poolShowRoutes: false, poolAutoBoostEffort: false, poolBurnExpiringFirst: true };

/**
 * 从 settings 服务读回本插件那一段的**权威值**（已过 schema，含默认值）。
 *
 * 取代 0.1.7-rc.2 里被删掉的 `settings.section(ns)`：新 API 没有「按 ns 读一段」，
 * 只有 `describe()`（返回所有具备 volatile 字段的 profile 条目），所以这里按
 * `ns === HUB_SETTINGS_NS` 找自己那一行。读不到就交给调用方回退默认值。
 */
/**
 * volatile 配置引用的识别符号 —— 等价于 cosmokit ≥1.8.5 的 `isVolatile()`。
 *
 * `createVolatile()` 返回的是
 * `Object.freeze({ get, [Symbol.for('cosmokit.volatile.write')]: write })`。
 * 这里用**全局 Symbol** 直判，跨版本/跨 ESM-CJS 副本都成立（profile 里钉的
 * cosmokit 与宿主内部那份未必同版本）。
 */
const VOLATILE_WRITE = Symbol.for("cosmokit.volatile.write");
const isVolatileRef = (value) => typeof value === "object" && value !== null && VOLATILE_WRITE in value;

/** 把 volatile 配置引用递归摊平成普通值（引用本身只认 `.get()`）。 */
const unwrapConfig = (value) => {
  if (isVolatileRef(value)) return unwrapConfig(value.get());
  if (Array.isArray(value)) return value.map(unwrapConfig);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unwrapConfig(child)]));
  }
  return value;
};

/**
 * 从 settings 服务按 ns 读回本插件那一段（**兜底读源**，不是主路径）。
 *
 * 取代 0.1.7-rc.2 里被删掉的 `settings.section(ns)`。注意它的**局限**：
 * `describe()` 只列 `entry.fiber.state === 2` 的条目，而 `update()` 写 profile patch
 * 会让本插件条目**热重载** —— 重载窗口里这里读到 `undefined`。所以主路径读的是
 * 插件自己的 volatile 引用；这个函数只在「apply 拿到的 config 不是解析结果」时兜底。
 */
export function readHubSection(settingsApi) {
  try {
    const rows = settingsApi?.describe?.({ redactSecrets: true }) ?? [];
    return rows.find((row) => row.ns === HUB_SETTINGS_NS)?.value;
  } catch {
    return undefined;
  }
}

/** 把用户层（可能残缺）收敛成完整偏好。 */
export function resolvePrefs(raw) {
  const source = raw !== null && typeof raw === "object" ? raw : {};
  return {
    autoCheckin: source.autoCheckin !== false,
    showDockButton: source.showDockButton !== false,
    hiddenChannels: Array.isArray(source.hiddenChannels)
      ? source.hiddenChannels.filter((value) => typeof value === "string")
      : [],
    disabledChannels: Array.isArray(source.disabledChannels)
      ? source.disabledChannels.filter((value) => typeof value === "string")
      : [],
    disabledModels: Array.isArray(source.disabledModels)
      ? source.disabledModels.filter((value) => typeof value === "string" && value.includes("/"))
      : [],
    // 默认 true（取最大窗口）；只有显式 false 才算关掉。
    useMaximumContextWindow: source.useMaximumContextWindow !== false,
    // 池默认开（老配置里没有这两个键，不能被当成"用户关掉了"）。
    poolEnabled: source.poolEnabled !== false,
    poolVoucherFirst: source.poolVoucherFirst === true,
    // 合并默认开（老配置没有这两个键，不能被当成"用户关掉了"）；性价比、路由显示默认关。
    poolMergeModels: source.poolMergeModels !== false,
    poolCostFirst: source.poolCostFirst === true,
    poolShowRoutes: source.poolShowRoutes === true,
    poolAutoBoostEffort: source.poolAutoBoostEffort === true,
    poolBurnExpiringFirst: source.poolBurnExpiringFirst !== false,
  };
}

/**
 * 面板偏好的**读写通道** —— 给 provider 侧（workbuddy 的最大上下文窗口偏好）用。
 *
 * 为什么要有这个对象：偏好现在只存在面板这一段的 `Config` 里，而 provider 是
 * 子模块、拿不到 `settings` 服务的那套接线。与其让 workbuddy 再抄一遍
 * `describe()/update()`（那份读法在热重载窗口里会读到 undefined，见 ownConfig
 * 的说明），不如把**已经修好的**那条读写缝直接交给它：
 *
 *   read()  —— 与面板自己用的同一份活值（volatile 引用 → 现读现值）；
 *   write() —— 面板 settings 注入里拿到的 `settings.update`，写的是同一个 ns。
 *
 * `write` 在 settings 服务到位之前是 undefined，调用方据此判断"这台宿主能不能改"。
 * `read` 从一开始就可用（未装设置段时就是 HUB_DEFAULTS）。
 */
export const hubPreferences = {
  read: () => livePrefs(),
  write: undefined,
};

/**
 * 面板偏好的"活值" —— 供 provider 侧读取。
 *
 * provider 不认识面板，它们通过 lib/index.js 注入的钩子调用 {@link disabledModelsFor}；
 * 这里必须是个**每次重新求值**的闭包（不能缓存快照），否则用户在面板里改完不生效。
 * 未装设置段时它就是 HUB_DEFAULTS。
 */
let livePrefs = () => HUB_DEFAULTS;

/**
 * 某个 provider 要隐藏的模型 id 列表（入参是 **provider id**）。
 *
 * ⚠️ **渠道 id 与 provider id 不是同一个东西**（2026-10-09 修的真实 bug）：
 *
 *   | 渠道 | 渠道 id（面板写进 `disabledChannels`） | provider id（本函数入参） |
 *   |---|---|---|
 *   | Trae        | `trae`       | `trae`       |
 *   | WorkBuddy   | `workbuddy1` | `workbuddy1` |
 *   | **Qoder**   | **`qoder`**  | **`qoder1`** |
 *
 * 以前这里直接 `disabledChannels.includes(providerId)`，于是**禁用 Qoder 完全不生效**：
 * 存进去的是 `qoder`，查的是 `qoder1`，永远匹配不上，哨兵不返回，
 * 模型照常出现在选择器里 —— 而面板那一行却显示"已禁用"（那条路按渠道 id 判定），
 * 界面自相矛盾。所以两边的 id 都要认。
 *
 * ## 两条来源，语义不同，但都收敛到"看不见"
 *
 * 1. **用户逐个勾掉的模型** —— `disabledModels` 里的 `<provider>/<model>` 条目。
 *    这是用户的长期偏好，与渠道开关无关。
 * 2. **整个渠道被禁用** —— `disabledChannels` 里的渠道 id。此时该 provider 的
 *    **全部**模型都不该出现在选择器里。
 *
 * ## 为什么第 2 条必须在这里算，而不能在禁用时写进 `disabledModels`
 *
 * 2026-10-08 修的真实 bug：以前「禁用渠道」的做法是把该渠道**当前所有模型**逐个
 * 写进 `disabledModels`，「启用渠道」则是把该 provider 在 `disabledModels` 里的
 * 条目**全部删掉**。后果是用户的勾选**没有记忆**：
 *
 *   · 禁用时 → `dropProviderModels()` 先把用户原有的勾选清空，再全量填入；
 *   · 启用时 → 该 provider 的条目被删光 → **所有模型又都变回勾选**。
 *
 * 用户的原话是"重新启用之后又会恢复默认勾选所有模型，没有记忆能力"。
 * 根因是把"渠道级开关"和"模型级偏好"混在同一个存储里 —— 覆盖式写入必然互相踩。
 *
 * 现在渠道级禁用在**读取时**叠加（下面这段），`disabledModels` 只由用户勾选驱动，
 * 于是禁用/启用渠道不再触碰任何模型偏好。
 */
export function disabledModelsFor(providerId) {
  const prefs = livePrefs();
  if (prefs.disabledChannels.length === 0 && prefs.disabledModels.length === 0) return [];
  const entries = prefs.disabledModels;
  const prefix = `${providerId}/`;
  const out = [];
  for (const entry of entries) {
    if (entry.startsWith(prefix)) out.push(entry.slice(prefix.length));
  }
  if (prefs.disabledChannels.length > 0) {
    const channels = new Set(prefs.disabledChannels);
    if (channels.has(providerId) || channels.has(channelIdOfProvider(providerId))) {
      return [HIDE_ALL_SENTINEL];
    }
  }
  return out;
}

/**
 * [dsh-pool] picker 专用隐藏钩子：池启用时，把三个上游渠道的原生分组整体
 * 从会话模型选择器里收起，只留「积分池」那 22 条合并后的干净模型 —— 同名
 * 跨渠道只出现一条、无倍率尾巴、无路由标注。
 *
 * 必须与 {@link disabledModelsFor} 分开：后者被 trae/qoder 的 buildModels()
 * 直接吃进「池路由候选」，若把"池启用就全隐藏"塞进去，route.models() 会变空、
 * 池的跨渠道合并与转发全断。本函数只喂给各 adapter 的 listModels()（picker
 * 视图），route 侧完全不看它，于是「下拉只显示合并模型」与「转发仍走全部渠道」
 * 得以解耦。
 *
 * 每次现读 livePrefs()：面板关池 → 返回用户禁用项（各渠道照旧单独可选）；
 * 开池 → 哨兵。判据只用 poolEnabled，与 status / 池 adapter 的 active 口径一致。
 */
export function pickerHiddenFor(providerId) {
  const prefs = livePrefs();
  if (prefs.poolEnabled !== false) return [HIDE_ALL_SENTINEL];
  return disabledModelsFor(providerId);
}

/**
 * provider id → 渠道 id。
 *
 * 单例渠道（trae / qoder）两个 id 不同，必须查注册表映射；workbuddy 的
 * 渠道 id 与 provider id 同名，直接回落即可。注册表读不到（比如还没装载）
 * 时返回 `undefined`，调用方自然判为"没禁用" —— 宁可漏隐藏，也不要误隐藏。
 */
function channelIdOfProvider(providerId) {
  try {
    const entry = readRegistry().channels.find((item) => channelOf(item)?.provider === providerId);
    return entry?.id;
  } catch {
    return undefined;
  }
}



/**
 * 给一行渠道补上每个模型的 `disabled` 标记（面板据此渲染勾选框）。
 *
 * 这里也走 {@link hiddenMatcher}：渠道被整体禁用时，每个模型的勾选框都呈现
 * 「当前被隐藏（因为渠道关了）」，而不是各自按真实偏好显示 —— 但偏好本身没有
 * 被改写，启用后自动还原。
 */
export function decorateModels(row, disabledModels) {
  if (!Array.isArray(row.models)) return row;
  const mine = disabledModelsFor(row.provider);
  const isHidden = hiddenMatcher(mine);
  return {
    ...row,
    models: row.models.map((model) => ({ ...model, disabled: isHidden(model.id) })),
    disabledModels: [...mine],
  };
}

//#endregion

//#region 路由

/**
 * 注册 hub 的四类路由：状态、全部签到、单渠道签到、偏好读写。
 *
 * `prefs` 与 `settingsApi` 用 getter 传进来（而不是值），因为设置段是**可选注入**的：
 * settings 服务晚于 webServer 就绪是正常的，闭包必须在调用时再取。
 */
export function registerHubRoutes(ctx, deps) {
  const routes = [
    [
      HUB_STATUS_ROUTE,
      async (req, res) => {
        if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
        if (req.method !== "GET") return writeJson(res, 405, { error: "method not allowed" });
        try {
          const prefsNow = deps.prefs();
          const auto = prefsNow.autoCheckin === true && String(req.url ?? "").includes("auto=1");
          const disabledChannels = new Set(prefsNow.disabledChannels);
          const rows = hideAll(await probeAll(hubChannels(), { autoCheckin: auto, disabledChannels, base: fanoutBaseOf(req), headers: fanoutHeadersOf(req) }), prefsNow.hiddenChannels)
            .map((row) => decorateModels(row, prefsNow.disabledModels))
            .map((row) => (disabledChannels.has(row.id) ? { ...row, disabled: true } : row));
          writeJson(res, 200, {
            channels: rows,
            summary: summarize(rows),
            preferences: deps.prefs(),
            netRescue: fetchRescueInfo(),
            fetchedAt: Date.now(),
          });
        } catch (error) {
          writeJson(res, 500, { error: briefMessage(error) });
        }
      },
    ],
    [
      HUB_USAGE_ROUTE,
      async (req, res) => {
        if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
        if (req.method !== "GET") return writeJson(res, 405, { error: "method not allowed" });
        try {
          writeJson(res, 200, usageDocument());
        } catch (error) {
          writeJson(res, 500, { error: briefMessage(error) });
        }
      },
    ],
    [
      HUB_CHECKIN_ROUTE,
      async (req, res) => {
        if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
        if (req.method !== "POST") return writeJson(res, 405, { error: "method not allowed" });
        try {
          const disabled = new Set(deps.prefs().disabledChannels);
          const results = await claimAll(deps.channels(), { base: fanoutBaseOf(req), headers: fanoutHeadersOf(req), disabledChannels: disabled });
          writeJson(res, 200, { results, summary: summarizeClaims(results) });
        } catch (error) {
          writeJson(res, 500, { error: briefMessage(error) });
        }
      },
    ],
    [
      HUB_SETTINGS_ROUTE,
      async (req, res) => {
        if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
        if (req.method === "GET") return writeJson(res, 200, deps.prefs());
        if (req.method !== "POST") return writeJson(res, 405, { error: "method not allowed" });
        const settingsApi = deps.settingsApi();
        if (settingsApi === undefined || typeof settingsApi.update !== "function") {
          return writeJson(res, 503, { error: "settings-unavailable" });
        }
        const patch = await readJsonBody(req, res);
        if (patch === undefined) return;
        // 只接受 HUB_SECTION / HUB_DEFAULTS 里的白名单键，其余一律丢弃 —— 免得把任意键写进 settings.yaml。
        const safe = {};
        if (typeof patch?.autoCheckin === "boolean") safe.autoCheckin = patch.autoCheckin;
        if (typeof patch?.showDockButton === "boolean") safe.showDockButton = patch.showDockButton;
        if (typeof patch?.useMaximumContextWindow === "boolean") safe.useMaximumContextWindow = patch.useMaximumContextWindow;
        if (typeof patch?.poolEnabled === "boolean") safe.poolEnabled = patch.poolEnabled;
        if (typeof patch?.poolVoucherFirst === "boolean") safe.poolVoucherFirst = patch.poolVoucherFirst;
        if (typeof patch?.poolMergeModels === "boolean") safe.poolMergeModels = patch.poolMergeModels;
        if (typeof patch?.poolCostFirst === "boolean") safe.poolCostFirst = patch.poolCostFirst;
        if (typeof patch?.poolShowRoutes === "boolean") safe.poolShowRoutes = patch.poolShowRoutes;
        if (typeof patch?.poolBurnExpiringFirst === "boolean") safe.poolBurnExpiringFirst = patch.poolBurnExpiringFirst;
        if (typeof patch?.poolAutoBoostEffort === "boolean") safe.poolAutoBoostEffort = patch.poolAutoBoostEffort;
        if (Array.isArray(patch?.hiddenChannels)) {
          safe.hiddenChannels = patch.hiddenChannels.filter((value) => typeof value === "string");
        }
        if (Array.isArray(patch?.disabledChannels)) {
          safe.disabledChannels = patch.disabledChannels.filter((value) => typeof value === "string");
        }
        if (Array.isArray(patch?.disabledModels)) {
          safe.disabledModels = patch.disabledModels.filter((value) => typeof value === "string" && value.includes("/"));
        }
        if (Object.keys(safe).length === 0) return writeJson(res, 400, { error: "no-whitelisted-field" });
        try {
          await settingsApi.update(HUB_SETTINGS_NS, safe);
        } catch (error) {
          return writeJson(res, 500, { error: briefMessage(error) });
        }
        // 写完回读，让调用方拿到权威值（settings 的合并规则不在 hub 这边）。
        // `deps.prefs()` 每次都现读 describe()，所以这里天然是"写后权威值"；
        // 旧版用的 `settingsApi.section(ns)` 在 0.1.7-rc.2 已被移除。
        //
        // ⚠️ 窗口偏好改完**必须**通知宿主重列模型：provider 那边确实是惰性读
        // （catalog 每次 `current()` 现读 `hubPreferences.read()`），但宿主对
        // 各 provider 的模型列表有缓存，不广播就还是旧窗口 —— 面板行里显示新值、
        // 模型选择器里还是 300K，界面自相矛盾。
        const resolved = deps.prefs();
        // 窗口档位与「积分池开关」都会改变模型列表本身（池关掉时整个 dsh-pool 分组消失），
        // 所以两者都要广播；池的模型内容变化同样走这条广播。
        if (
          typeof safe.useMaximumContextWindow === "boolean" ||
          typeof safe.poolEnabled === "boolean" ||
          typeof safe.poolVoucherFirst === "boolean" ||
          typeof safe.poolMergeModels === "boolean" ||
          typeof safe.poolCostFirst === "boolean" ||
          typeof safe.poolShowRoutes === "boolean" ||
          typeof safe.poolAutoBoostEffort === "boolean" ||
          Array.isArray(safe.disabledChannels) ||
          Array.isArray(safe.disabledModels)
        ) {
          try {
            deps.onModelsChanged?.();
          } catch {
            /* 通知失败不影响写入结果 */
          }
        }
        writeJson(res, 200, resolved);
      },
    ],
    [
      HUB_MODELS_ROUTE,
      async (req, res) => {
        if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
        if (req.method === "GET") {
          try {
            const prefsNow = deps.prefs();
            const rows = hideAll(await probeAll(registryChannels(), { base: fanoutBaseOf(req), headers: fanoutHeadersOf(req) }), prefsNow.hiddenChannels).map((row) => decorateModels(row, prefsNow.disabledModels));
            writeJson(res, 200, {
              channels: rows.map((row) => ({
                id: row.id,
                provider: row.provider,
                displayName: row.displayName,
                state: row.state,
                models: Array.isArray(row.models) ? row.models : [],
                disabledModels: Array.isArray(row.disabledModels) ? row.disabledModels : [],
              })),
            });
          } catch (error) {
            writeJson(res, 500, { error: briefMessage(error) });
          }
          return;
        }
        if (req.method !== "POST") return writeJson(res, 405, { error: "method not allowed" });

        const settingsApi = deps.settingsApi();
        if (settingsApi === undefined || typeof settingsApi.update !== "function") {
          return writeJson(res, 503, { error: "settings-unavailable" });
        }
        const body = await readJsonBody(req, res);
        if (body === undefined) return;
        const channel = typeof body?.channel === "string" ? body.channel : "";
        const model = typeof body?.model === "string" ? body.model : "";
        // ⚠️ 校验顺序是承重的：`all: true`（全选/全不选）**不带 model**，
        // 所以"必须有 model"这条必须放到 all 分支**之后**，
        // 否则全选请求会被 400 挡掉 —— 表现就是按钮像没反应。
        if (channel === "") return writeJson(res, 400, { error: "missing-channel" });
        // 只接受注册表里的 provider —— 免得把任意字符串写进设置。
        const knownChannels = registryChannels();
        if (!knownChannels.some((entry) => entry.provider === channel)) {
          return writeJson(res, 400, { error: "unknown-channel" });
        }
        const next = new Set(deps.prefs().disabledModels);

        // —— 全选 / 全不选：把该渠道的模型一次全设成同一个状态 ——
        if (body.all === true) {
          const target = knownChannels.find((item) => item.provider === channel);
          if (target === undefined) return writeJson(res, 400, { error: "unknown-channel" });
          const row = await probeChannel(target, { base: fanoutBaseOf(req), headers: fanoutHeadersOf(req) });
          const ids = Array.isArray(row.models) ? row.models.map((item) => item.id) : [];
          for (const item of [...next]) {
            if (item.startsWith(`${channel}/`)) next.delete(item);
          }
          if (body.disabled === true) for (const id of ids) next.add(`${channel}/${id}`);
          try {
            await settingsApi.update(HUB_SETTINGS_NS, { disabledModels: [...next].sort() });
          } catch (error) {
            return writeJson(res, 500, { error: briefMessage(error) });
          }
          try {
            deps.onModelsChanged?.();
          } catch {
            /* 通知失败不影响写入结果 */
          }
          return writeJson(res, 200, { disabledModels: deps.prefs().disabledModels, changed: ids.length });
        }

        if (model === "") return writeJson(res, 400, { error: "missing-model" });
        if (model.length > 200 || /[\x00-\x1f\s]/.test(model)) {
          return writeJson(res, 400, { error: "invalid-model" });
        }
        const entry = `${channel}/${model}`;
        if (body.disabled === true) next.add(entry);
        else next.delete(entry);
        try {
          await settingsApi.update(HUB_SETTINGS_NS, { disabledModels: [...next].sort() });
        } catch (error) {
          return writeJson(res, 500, { error: briefMessage(error) });
        }
        // 让宿主重新问各 provider 要模型列表（否则模型选择器还是旧的）。
        try {
          deps.onModelsChanged?.();
        } catch {
          /* 通知失败不影响写入结果 */
        }
        writeJson(res, 200, { disabledModels: deps.prefs().disabledModels });
      },
    ],
    [
      HUB_AUTH_ROUTE,
      async (req, res) => {
        if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
        const targets = authTargets();

        if (req.method === "GET") {
          const rows = await probeAll(registryChannels(), { base: fanoutBaseOf(req) });
          const byProvider = new Map(rows.map((row) => [row.provider, row]));
          writeJson(res, 200, {
            channels: registryChannels().map((channel) => {
              const target = targets[channel.id] ?? {};
              const row = byProvider.get(channel.provider);
              /**
               * 落点提示跟**实际存在的那个**候选文件走。
               *
               * Qoder 是"会话优先、PAT 兜底"，写入目标固定是 `qoder.pat`；但如果已经用
               * `qoder-vault.mjs` 装了 App 会话，凭据其实在 `qoder-session.json` ——
               * 只显示写入目标会让人按一个根本不存在的文件名去找。这里只改**显示**，
               * 写入目标仍是 `target.path`（粘 PAT 就该落在 .pat 上）。
               */
              const present = candidatePaths(channel.id).find((candidate) => existsSync(candidate));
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
                /**
                 * 匿名线路没有可写的密钥文件：`writable:false` 让前端不画粘贴框，
                 * 免得用户对着一个「保存了也没人读」的输入框发呆。
                 */
                writable: typeof target.path === "string" && target.path !== "" && target.authless !== true,
                authless: target.authless === true,
                /** 是否已有凭据 —— 认证页据此区分「已配置」与「空闲槽位（可添加）」。 */
                configured: slotConfigured(channel.id),
                disabled: deps.prefs().disabledChannels.includes(channel.id),
              };
            }),
            /** 下一个空闲 workbuddy 槽位号，添加表单预填用。 */
            nextWorkbuddySlot: nextWorkbuddySlot(),
            // 导出脚本只跑在宿主上（要读桌面 App / 钥匙串），容器里给不出，只能提示。
            exportHint: "宿主上执行：node scripts/export-connect-credentials.mjs（Trae 用 export-trae-plain.mjs，默认导 Trae CN IDE；旧 SOLO 快照用 --app solo）",
          });
          return;
        }

        if (req.method !== "POST") return writeJson(res, 405, { error: "method not allowed" });

        const body = await readJsonBody(req, res);
        if (body === undefined) return;
        /**
         * 渠道管理动作：`create` / `update` / `disable` / `enable` / `delete`，
         * 与凭据写入共用本端点。
         *
         * ⚠️ **协议字段叫 `op` 而不是 `action`。** 实测（2026-09-25）`action` 是 DSH 的
         * **保留字段名**：请求体里只要带 `action`，整个请求就被 DSH 的中间件截走，
         * 回一个**空的 400**，永远到不了插件（同一条路由、同一份 handler，把字段换成
         * `op`/`kind`/`cmd`/`type` 都正常）。这类"字段名撞保留字"没有任何报错提示，
         * 只能靠对照实验发现。
         *
         * ⚠️ **不要再拆成独立路由。** 实测新增的一条路由在 DSH 里注册不生效：
         * 源码里在、用 mock ctx 调 `registerHubRoutes` 也在（能列出 7 条），
         * 但真实请求一律落到兜底 —— POST 回空的 400、GET 回 405；
         * 换路径名（`/channels` → `/channel-admin`）、换注册顺序都一样。
         * 合并进 `/auth` 既绕开它，语义上也更顺：`/auth` 本来就是"渠道凭据管理"。
         *
         * 禁用为什么是"把该渠道的模型全写进 disabledModels"：provider 的隐藏钩子
         * （`setExternalHidden`）只认**模型 id 列表**，它不知道"渠道"这个概念。
         * 复用已有的"全不选"能力即可立刻生效，不必改三个 provider。
         * `disabledChannels` 照样记着，用于面板显示"已禁用"，以及下次打开面板时纠偏。
         *
         * create / update 是**注册表**操作（`connect-channels.json`）：
         *   - create：新增一个 workbuddy 槽位（唯一允许 multi 的 kind）。
         *     注册表写入后面板立即可见、可粘贴凭据；provider 侧的路由与
         *     provider 注册要**重启 DSH** 才跟上 —— 响应里带 `restartRequired: true`，
         *     前端据此提示。凭据粘贴本身不依赖重启（store 轮询文件）。
         *   - update：改 displayName。面板即时生效；provider 的模型组名
         *     （adapter 注册时传入）下次启动跟上。
         *   - delete：删注册表条目 + 凭据文件 + 该渠道的禁用痕迹。
         */
        const manageAction = typeof body?.op === "string" ? body.op : "";
        if (manageAction !== "") {
          // —— refresh：重抓某渠道最新模型目录（trae 由 index.js 先跑导出脚本）——
          // 不碰 settingsApi，所以放在它的 503 守卫之前；独立路由在 DSH 里注册不生效，
          // 与其他管理动作一样并进 /auth（见上面的踩坑注释）。
          if (manageAction === "refresh") {
            const channelId = typeof body?.channel === "string" ? body.channel : "";
            if (channelId === "") return writeJson(res, 400, { error: "missing-channel" });
            if (!registryChannels().some((channel) => channel.id === channelId)) {
              return writeJson(res, 400, { error: "unknown-channel" });
            }
            if (typeof deps.refreshChannel !== "function") {
              return writeJson(res, 503, { error: "refresh-unavailable" });
            }
            try {
              const result = await deps.refreshChannel(channelId);
              return writeJson(res, result?.ok === false ? 502 : 200, result);
            } catch (error) {
              return writeJson(res, 500, { error: briefMessage(error) });
            }
          }

          /**
           * ⚠️ `settingsApi` **必须在这里自己取一次**。
           *
           * 它不是模块级变量，而是各路由 handler 内 `const settingsApi = deps.settingsApi()` 的
           * 局部变量（`/settings` 与 `/models` 各取各的）。早先这里直接引用了它 ——
           * 每次请求都是 `ReferenceError: settingsApi is not defined`，被 DSH 兜住后回一个
           * **空的 400**。现象极具误导性：源码里路由明明注册了、mock 调用也正常，
           * 却像是"路由不存在"。
           */
          const settingsApi = deps.settingsApi();
          if (settingsApi === undefined) return writeJson(res, 503, { error: "settings-unavailable" });

          // —— create：注册表追加一个新渠道槽位 ——
          if (manageAction === "create") {
            const kind = typeof body?.kind === "string" ? body.kind.trim() : "";
            const id = typeof body?.id === "string" ? body.id.trim() : "";
            const displayName = (typeof body?.displayName === "string" ? body.displayName.trim() : "").slice(0, 120);
            if (!Object.hasOwn(CHANNEL_KINDS, kind)) {
              return writeJson(res, 400, { error: "unknown-kind", message: `kind 只能是 ${Object.keys(CHANNEL_KINDS).join(" / ")}` });
            }
            if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
              return writeJson(res, 400, { error: "bad-id", message: "id 须为小写字母开头，仅含小写字母/数字/连字符，≤32 位" });
            }
            // id 形状统一由 channel-registry 的 channelIdMatches 判定（与注册表读取侧同表），
            // 这里只负责把失败翻译成面向用户的文案。kind 已在上方 Object.hasOwn 校验过。
            if (!channelIdMatches(kind, id)) {
              const spec = CHANNEL_KINDS[kind];
              if (spec.multi !== true) {
                return writeJson(res, 400, { error: "singleton-id", message: `${kind} 是单例渠道，id 必须是 "${kind}"` });
              }
              if (kind === "trae") {
                return writeJson(res, 400, { error: "bad-trae-id", message: 'trae 渠道的 id 须形如 trae / trae2 / trae3' });
              }
              if (kind === "qoder") {
                return writeJson(res, 400, { error: "bad-qoder-id", message: 'qoder 渠道的 id 须形如 qoder1 / qoder2 / qoder3' });
              }
              if (kind === "workbuddy") {
                // 变体路由 /plugins/dsh-workbuddy-connect/<N>/… 按 id 里的数字推导，
                // 不带数字或 0 开头的 workbuddy id 会拿到幽灵路由。
                return writeJson(res, 400, { error: "bad-workbuddy-id", message: "workbuddy 渠道的 id 须形如 workbuddy<N>（N≥1），如 workbuddy4" });
              }
              return writeJson(res, 400, { error: "bad-id", message: `${kind} 渠道的 id 形状不合法` });
            }
            const registry = readRegistry();
            if (registry.channels.some((entry) => entry.id === id)) {
              return writeJson(res, 409, { error: "duplicate-id", message: `渠道 id "${id}" 已存在` });
            }
            /**
             * workbuddy 的 region：`cn`（默认）或 `global`（WorkBuddy AI 国际版）。
             * 两个客户端是独立安装、协议相同，由这一条决定用哪个上游 host 与凭据 basename。
             * 只接受白名单值，其它一律按 cn 处理 —— 见 channel-registry.js 的 CHANNEL_REGIONS。
             */
            const rawRegion = typeof body?.region === "string" ? body.region.trim() : "";
            const region = kind === "workbuddy" && CHANNEL_REGIONS.includes(rawRegion) ? rawRegion : undefined;
            /**
             * `followDesktop`：是否允许这个新槽位直接读桌面 App 的登录态。
             *
             * 只对国际版有意义（国区槽位的默认读法本来就是插件自己的
             * `connect-auth/<id>.json`，跟不跟桌面 App 都一样），所以只在
             * `region === "global"` 时写这个字段。
             *
             * **新槽位默认写 false**（表单里可勾选跟随）。理由是一个真实 bug：国际版
             * 槽位若跟随桌面 App，那么"新增一个还没认证的空槽位"会立刻借 App 里那份
             * 凭据看起来已登录，把一整套模型漏进模型选择器 —— 用户看到的是一堆不属于
             * 该槽位的模型。显式勾选跟随的部署、以及本字段出现之前的旧条目，行为不变。
             */
            const followDesktop = kind === "workbuddy" && region === "global" ? body?.followDesktop === true : undefined;
            /**
             * [custom 2026-11-21] 自定义 OpenAI 兼容路由的上游三件套。
             *
             * baseUrl **必填且必须 http/https**：这条线路的全部意义就是「把请求发到那个地址」，
             * 没有地址的条目不是配置不完整，而是根本不该被创建（写进去只会得到一行永远
             * 报错的渠道，还得用户自己回来删）。校验放在这里而不是 normalizeEntry，是为了
             * 能回一句人话 —— 读取侧遇到坏条目只能静默丢弃。
             *
             * apiPath / models / apiKeyHint 可留空：路径有缺省值，模型清单可以事后回填
             * （先建行、后补模型是正常用法，比如要等上游开通才知道模型名）。
             */
            let customFields = {};
            if (kind === "custom") {
              const baseUrl = normalizeCustomBaseUrl(body?.baseUrl);
              if (baseUrl === undefined) {
                return writeJson(res, 400, {
                  error: "bad-base-url",
                  message: "自定义路由必须填上游地址，且须以 http:// 或 https:// 开头（如 https://api.example.com/v1）",
                });
              }
              const models = normalizeCustomModels(body?.models);
              if (models.length === 0) {
                return writeJson(res, 400, {
                  error: "empty-models",
                  message: "至少填一个模型 id（上游 /models 或文档里那些名字，逗号或换行分隔）",
                });
              }
              customFields = {
                baseUrl,
                apiPath: normalizeCustomApiPath(body?.apiPath),
                models,
                // 匿名线路：上游不校验 Authorization（如 Kilo AI Gateway 的 :free）。
                // 只有显式 true 才写进注册表，旧条目与普通 custom 完全不受影响。
                ...body?.authless === true ? { authless: true } : {},
                ...normalizeCustomKeyHint(body?.apiKeyHint) === undefined
                  ? {}
                  : { apiKeyHint: normalizeCustomKeyHint(body?.apiKeyHint) },
              };
            }
            const credentialPaths = candidatePaths(id, kind);
            if (kind === "workbuddy") {
              const override = process.env[`WORKBUDDY${id.slice(9)}_AUTH_FILE`]?.trim();
              if (override) credentialPaths.push(override);
              credentialPaths.push(join(resolveDshHome(), `.${id}-auth.json`));
            }
            if (credentialPaths.some((path) => existsSync(path))) {
              return writeJson(res, 409, {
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
            try {
              writeRegistry([...registry.channels, entry]);
            } catch (error) {
              return writeJson(res, 500, { error: briefMessage(error) });
            }
            return writeJson(res, 200, {
              created: channelOf(entry),
              registryPath: registryPath(),
              restartRequired: true,
              note: "槽位已加入注册表；面板立即可粘贴凭据，provider 路由重启 DSH 后生效。",
            });
          }

          // —— update：改 displayName ——
          if (manageAction === "update") {
            const wanted = typeof body?.channel === "string" ? body.channel : "";
            const displayName = (typeof body?.displayName === "string" ? body.displayName.trim() : "").slice(0, 120);
            const registry = readRegistry();
            const entry = registry.channels.find((item) => item.id === wanted);
            if (entry === undefined) return writeJson(res, 400, { error: "unknown-channel" });
            if (displayName === "") return writeJson(res, 400, { error: "empty-display-name" });
            const next = registry.channels.map((item) => (item.id === wanted ? { ...item, displayName } : item));
            try {
              writeRegistry(next);
            } catch (error) {
              return writeJson(res, 500, { error: briefMessage(error) });
            }
            return writeJson(res, 200, {
              updated: channelOf({ ...entry, displayName }),
              registryPath: registryPath(),
              note: "已改名；面板即时生效，模型选择器里的渠道组名下次启动跟上。",
            });
          }

          const wanted = typeof body?.channel === "string" ? body.channel : "";
          const managed = readRegistry()
            .channels.map((entry) => channelOf(entry))
            .find((item) => item?.id === wanted);
          if (managed === undefined) return writeJson(res, 400, { error: "unknown-channel" });
          const prefs = deps.prefs();
          /**
           * **禁用/启用渠道不能动 `disabledModels`**（2026-10-08 修）。
           *
           * 旧实现禁用时把该渠道当前全部模型逐个写进 `disabledModels`、启用时
           * 再把该 provider 的条目全删 —— 那是覆盖式写入，会把用户**逐个勾掉的
           * 长期偏好**一起抹掉，于是"重新启用后所有模型又都勾上了，没有记忆"。
           *
           * 现在只动 `disabledChannels` 这一个集合；整渠道隐藏是在
           * `disabledModelsFor()` 读取时用哨兵叠加的（见 shared/hidden.js），
           * 偏好文件里用户的勾选原样保留。
           */
          const commit = async (disabledChannels) => {
            try {
              await settingsApi.update(HUB_SETTINGS_NS, { disabledChannels });
            } catch (error) {
              writeJson(res, 500, { error: briefMessage(error) });
              return false;
            }
            // 让宿主重新问各 provider 要模型列表，否则模型选择器还是旧的。
            try {
              deps.onModelsChanged?.();
            } catch {
              /* 通知失败不影响写入结果 */
            }
            return true;
          };
          const snapshot = () => ({
            disabledChannels: deps.prefs().disabledChannels,
            disabledModels: deps.prefs().disabledModels,
          });

          if (manageAction === "delete") {
            // 删除 = 凭据文件 + 注册表条目一起删（两步确认在客户端做过了）。
            const removedPaths = [];
            for (const path of candidatePaths(managed.id)) {
              if (!existsSync(path)) continue;
              try {
                unlinkSync(path);
                removedPaths.push(path);
              } catch (error) {
                return writeJson(res, 500, { error: briefMessage(error), path });
              }
            }
            // 注册表条目删除（即使没有凭据文件也删 —— 「删一个空槽位」是合法操作）。
            const registry = readRegistry();
            const nextChannels = registry.channels.filter((entry) => entry.id !== managed.id);
            try {
              writeRegistry(nextChannels);
            } catch (error) {
              return writeJson(res, 500, { error: briefMessage(error) });
            }
            /**
             * 删除渠道时**可以**清掉该 provider 的模型偏好 —— 与禁用不同，渠道整个
             * 没了，那些 `<provider>/<model>` 条目就是无主的孤儿，留着只会让
             * `disabledModels` 越来越长。这里直接构造提交（不走 disable/enable 的
             * commit，因为要带清理后的列表）。
             */
            const keptModels = prefs.disabledModels.filter((entry) => !entry.startsWith(`${managed.provider}/`));
            try {
              await settingsApi.update(HUB_SETTINGS_NS, {
                disabledModels: keptModels,
                disabledChannels: prefs.disabledChannels.filter((id) => id !== managed.id),
                hiddenChannels: prefs.hiddenChannels.filter((id) => id !== managed.id),
              });
            } catch (error) {
              return writeJson(res, 500, { error: briefMessage(error) });
            }
            try { deps.onModelsChanged?.(); } catch { /* 通知失败不影响写入结果 */ }
            return writeJson(res, 200, {
              removed: removedPaths,
              registryPath: registryPath(),
              restartRequired: true,
              ...snapshot(),
            });
          }

          if (manageAction === "disable") {
            // 只动渠道集合（见上方 commit 注释）；模型级偏好原样保留。
            if (!(await commit([...new Set([...prefs.disabledChannels, managed.id])]))) return;
            return writeJson(res, 200, { ...snapshot() });
          }

          if (manageAction === "enable") {
            // 只移除渠道标记；之前被用户逐模型勾掉的条目保持不动。
            if (!(await commit(prefs.disabledChannels.filter((id) => id !== managed.id)))) return;
            return writeJson(res, 200, snapshot());
          }

          return writeJson(res, 400, { error: "unknown-action" });
        }

        const channel = typeof body?.channel === "string" ? body.channel : "";
        const secret = typeof body?.secret === "string" ? body.secret : "";
        const target = targets[channel];
        if (target === undefined) return writeJson(res, 400, { error: "unknown-channel" });
        if (typeof target.path !== "string" || target.path === "") {
          return writeJson(res, 409, {
            error: "no-target-path",
            message: "该渠道的凭据落点不可知（对应的环境变量没设），请改 compose 或用导出脚本",
          });
        }
        if (secret.trim() === "") return writeJson(res, 400, { error: "empty-secret" });

        // —— 按渠道校验形状：宁可在写入前拒绝，也别写一个"静默未登录"的文件 ——
        let content = secret;
        if (target.kind === "workbuddy" || target.kind === "trae") {
          let parsed;
          try {
            parsed = JSON.parse(secret);
          } catch {
            return writeJson(res, 400, { error: "bad-json", message: "该渠道要粘贴 JSON（导出脚本产出的那一份）" });
          }
          if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return writeJson(res, 400, { error: "bad-json", message: "顶层应是 JSON 对象" });
          }
          if (target.kind === "workbuddy") {
            // 插件的 parseWorkBuddyAuth 只认 auth.accessToken 非空，否则静默判"未登录"。
            const token = parsed?.auth?.accessToken ?? parsed?.accessToken;
            if (typeof token !== "string" || token === "") {
              return writeJson(res, 400, {
                error: "no-access-token",
                message: "快照里找不到非空的 auth.accessToken，插件会判为未登录",
              });
            }
          }
          content = JSON.stringify(parsed, null, 2) + "\n";
        } else if (target.kind === "custom") {
          /**
           * [custom 2026-11-21] 自定义路由的密钥：**不做任何前缀/形状校验**。
           *
           * 这条分支必须放在下面那段 pt- 校验**之前** —— 否则自定义路由的密钥会被
           * 当成 Qoder PAT 拒掉（历史上那段 else 就是硬编码的 pt- 检查）。
           * 各家网关的密钥形状五花八门（sk-、32 位 hex、JWT、甚至本地 vLLM 的空口令），
           * 我们能确定的只有一件事：它要被原样放进 Authorization: Bearer 里。
           * 所以只做 trim + 单行化（换行会把 header 值打断），别的一概不管。
           */
          content = secret.replace(/[\r\n]+/g, "").trim() + "\n";
        } else {
          if (!secret.trim().startsWith("pt-")) {
            return writeJson(res, 400, { error: "not-a-pat", message: "Qoder 的凭据应是 pt- 开头的官方 PAT" });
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
          return writeJson(res, 500, { error: briefMessage(error) });
        }

        writeJson(res, 200, {
          ok: true,
          targetPath: target.path,
          note: "已写入（0600）。插件按 30 秒轮询凭据，最多半分钟生效。",
        });
      },
    ],
  ];

  /**
   * 单渠道签到：`/checkin/<id>`。
   *
   * 原实现为**启动瞬间**的 `deps.channels()`（= 那一刻已有凭据的槽位）逐条注册
   * exact 路由。于是「先建槽位 → 重启 → 再扫码」这个标准流程里，新槽位在启动时
   * 还没有凭据、拿不到自己的 checkin 路由 —— 等它扫码登录成功，面板那一行的
   * 「签到」按钮就一直 405，而「一键签到」走的是每次现算的 claimAll，所以
   * 表现为"总签到说领了、单点没反应"。
   *
   * 这里改成**一条 prefix 路由 + 运行时查注册表**：webServer 只支持
   * `exact`/`prefix` 两种（没有 `:id` 参数路由），所以用 prefix 吃掉整段前缀、
   * 在 handler 里解析 id。路由表因此与注册表解耦：槽位在任何时刻出现都能签，
   * 既不用为它重启，也不需要启动时就知道有哪些 id。未配置的槽位点下去会如实回
   * `signed-out`（与 status 路由一致），不再有幽灵 405。
   */
  routes.push([
    {
      kind: "prefix",
      path: HUB_CHECKIN_ROUTE,
    },
    async (req, res) => {
      if (!loopbackRequest(req)) return writeJson(res, 403, { error: "request-not-trusted" });
      if (req.method !== "POST") return writeJson(res, 405, { error: "method not allowed" });
      try {
        const disabled = new Set(deps.prefs().disabledChannels);
        const headers = fanoutHeadersOf(req);
        const base = fanoutBaseOf(req);
        let id = "";
        try {
          const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
          id = pathname.startsWith(`${HUB_CHECKIN_ROUTE}/`)
            ? decodeURIComponent(pathname.slice(`${HUB_CHECKIN_ROUTE}/`.length))
            : "";
        } catch {
          id = "";
        }
        if (id === "") {
          // 双保险：万一裸 /checkin 仍落到 prefix，就按一键签到处理，而不是回 404。
          const results = await claimAll(deps.channels(), { base, headers, disabledChannels: disabled });
          return writeJson(res, 200, { results, summary: summarizeClaims(results) });
        }
        const channel = registryChannels().find((entry) => entry.id === id);
        if (channel === undefined) return writeJson(res, 404, { error: "unknown-channel", id });
        writeJson(res, 200, await claimOne(channel, { base, headers, disabled: disabled.has(channel.id) }));
      } catch (error) {
        writeJson(res, 500, { error: briefMessage(error) });
      }
    },
  ]);

  for (const [route, handler] of routes) {
    // 路由既可以写成 `${path}`（默认 exact），也可以写成 `{kind, path}`。
    const spec = typeof route === "string" ? { kind: "exact", path: route } : route;
    ctx.effect(() => {
      const dispose = ctx.webServer.register({ kind: spec.kind, path: spec.path, handler });
      return () => {
        dispose();
      };
    }, `dsh-connect: ${spec.path}`);
  }
}

async function readJsonBody(req, res) {
  let raw;
  try {
    raw = await readBody(req);
  } catch (error) {
    if (res.writableEnded || res.destroyed) return undefined;
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("too large")) writeJson(res, 413, { error: "body-too-large" });
    else if (msg.includes("timeout")) writeJson(res, 408, { error: "body-timeout" });
    else writeJson(res, 400, { error: "bad-body" });
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    if (!res.writableEnded && !res.destroyed) writeJson(res, 400, { error: "bad-json" });
    return undefined;
  }
}

/** 请求体读取：只用于 POST 写入路由，带长度上限、读取超时与防重复结算守卫。 */
function readBody(req, limit = 64 * 1024, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let size = 0;
    const chunks = [];
    const timer = setTimeout(() => {
      finish(new Error("body read timeout"));
      try { req.destroy(); } catch {}
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err !== undefined) reject(err);
      else resolve(value);
    };

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        finish(new Error("body too large"));
        try { req.destroy(); } catch {}
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(undefined, Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => finish(err));
    req.on("close", () => {
      if (!settled) finish(new Error("request closed before body completed"));
    });
  });
}

/** 隐藏渠道：**只影响展示与汇总**（角标数字要和列表一致），不影响扇出与签到 ——
 * 把某个渠道从面板里藏起来，不该让人少领那天的积分。 */
function hideAll(rows, hidden) {
  if (!Array.isArray(hidden) || hidden.length === 0) return rows;
  return rows.filter((row) => !hidden.includes(row.id));
}

/** 并发签掉一条渠道；**永不抛**，失败也变成一条结果。 */
export async function claimOne(channel, options = {}) {
  const base = options.base ?? loopbackBaseFallback();
  const headers = options.headers;
  if (options.disabled === true || channel.disabled === true) {
    return { id: channel.id, displayName: channel.displayName, state: "unsupported", note: "渠道已禁用" };
  }
  // custom 没有签到这回事（它只是一条转发线路），直接报「不适用」，别去请求空路径。
  if (channel.kind === "custom" || channel.localOnly === true) {
    return { id: channel.id, displayName: channel.displayName, state: "unsupported", note: "自定义路由没有签到" };
  }
  try {
    const payload = await fetchRoute(channel.checkinPath, { method: "POST", timeoutMs: 25000, base, headers });
    noteClaimOutcome(channel, payload);
    return normalizeClaim(channel, payload);
  } catch (error) {
    noteClaimOutcome(channel, { state: "failed", message: briefMessage(error) });
    return normalizeClaim(channel, undefined, error);
  }
}

/** 并发签掉所有渠道（部分失败不影响其他）。 */
export async function claimAll(channels = hubChannels(), options = {}) {
  const base = options.base ?? loopbackBaseFallback();
  const headers = options.headers;
  const disabled = options.disabledChannels instanceof Set ? options.disabledChannels : undefined;
  return Promise.all(channels.map((channel) => claimOne(channel, { base, headers, disabled: disabled ? disabled.has(channel.id) : channel.disabled === true })));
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

//#endregion

//#region 面板入口

/**
 * 把面板挂到宿主 ctx 上（由 lib/index.js 的编排调用，**不再自己是一个 cordis 插件**）。
 *
 * 无硬依赖：webServer / settings 都用可选注入，缺哪个就少一半能力。
 */
export function registerPanel(ctx, config) {
  let stopped = false;
  let settingsApi;

  /**
   * 面板偏好的「活值」读源。
   *
   * ## 为什么主路径读**自己的配置引用**，而不是 `settings.describe()`
   *
   * `dsh-connect` 在 profile 里的条目现在就带 `config`（= HUB_SECTION），
   * 解析后**标了 `.volatile()` 的字段是引用对象**：`.get()` 现读现值，
   * 宿主写配置时用 `updateVolatile()` **原地更新**它 —— 这正是 volatile 的用途。
   *
   * 反例（实测踩过）：改成每次去 `settings.describe()` 里找自己那一行，会踩两个坑 ——
   *   1. `update()` 会写 profile 的 patch 文档，而 profile 是 `patchReload: live`，
   *      于是一次写入就让本插件条目**热重载**；重载窗口里 `entry.fiber.state !== 2`，
   *      `describe()` 会把该条目**整个跳过** → 读到 `undefined` → 若此时退回内置默认值，
   *      表现就是「刚禁用的模型/渠道又全部放开」（写入后十几秒内 `/models` 全空，
   *      之后自行恢复）。自己的引用不受这个窗口影响。
   *   2. `describe()` 要重建全部 21 个条目的 schema，而 `hubChannels()` 每个请求都调 ——
   *      实测 2 分钟被调 231 次，纯浪费。
   *
   * 兜底：万一 `apply()` 拿到的 config 不是解析结果（缺省值没补上），仍去 settings
   * 服务要权威值。只在「自己一个字段都没有」时才走这条。
   */
  const ownConfig = () => {
    try {
      return unwrapConfig(config) ?? {};
    } catch {
      return {};
    }
  };

  const source = () => {
    const own = ownConfig();
    if (own !== null && typeof own === "object" && Object.keys(HUB_DEFAULTS).some((key) => Object.hasOwn(own, key))) return own;
    return readHubSection(settingsApi) ?? HUB_DEFAULTS;
  };

  const prefs = () => resolvePrefs(source());

  // provider 侧（`disabledModelsFor` / `hubChannels`）读的就是这个活值。
  // 在**这里**（而不是等 settings 注入）就赋上，这样即使 settings 一直不来、
  // 或插件正在热重载，面板偏好也照样是活的。
  livePrefs = () => resolvePrefs(source());

  const deps = {
    prefs,
    /**
     * 用于签到与单渠道路由注册：**已配置**的槽位（空槽位不参与），
     * 但**包含被隐藏的渠道** —— 隐藏只是"面板里不显示"。
     * `/status` 自己会用 `hideAll` 再滤一次，所以两处口径不冲突。
     */
    channels: () => hubChannels({ includeHidden: true }),
    settingsApi: () => settingsApi,
    /** 由编排层注入：模型禁用列表变化后，通知宿主刷新各 provider 的模型列表。 */
    onModelsChanged: typeof config?.onModelsChanged === "function" ? config.onModelsChanged : undefined,
    /** 由编排层注入：认证行「更新模型」按渠道重抓目录（trae 先跑导出脚本）。 */
    refreshChannel: typeof config?.refreshChannel === "function" ? config.refreshChannel : undefined,
  };

  // 签到补领：后台定时扫描到期队列（qoder 10:00 窗口 / trae 失败重试）。
  {
    retryObserver = observeClaimOutcome;
    let retryInitialTimer;
    let retrySweepTimer;
    let firstBaseTimer;
    let retryBusy = false;
    const runSweep = () => {
      if (stopped || retryBusy) return;
      retryBusy = true;
      runCheckinRetrySweep(deps).finally(() => { retryBusy = false; });
    };
    retryInitialTimer = setTimeout(runSweep, 15000);
    retryInitialTimer?.unref?.();
    retrySweepTimer = setInterval(runSweep, 20 * 60 * 1000);
    retrySweepTimer?.unref?.();
    onFirstBase = () => {
      if (firstBaseTimer) clearTimeout(firstBaseTimer);
      firstBaseTimer = setTimeout(runSweep, 200);
      firstBaseTimer?.unref?.();
    };
    ctx.effect(() => () => {
      if (retryInitialTimer) clearTimeout(retryInitialTimer);
      if (retrySweepTimer) clearInterval(retrySweepTimer);
      if (firstBaseTimer) clearTimeout(firstBaseTimer);
      onFirstBase = null;
      if (retryObserver === observeClaimOutcome) retryObserver = () => {};
    });
  }

  ctx.inject(["webServer"], (webCtx) => {
    if (stopped) return;
    try {
      registerHubRoutes(webCtx, deps);
      ctx.logger?.info?.(`dsh-connect: 面板已挂 7 组路由（注册表渠道 ${registryChannels().length} 条）`);
    } catch (error) {
      ctx.logger?.warn?.("dsh-connect: 面板路由注册失败（面板不可用，各渠道不受影响）", error);
    }
  });

  ctx.inject(["settings"], (settingsCtx) => {
    if (stopped) return;
    // 0.1.7-rc.2：`installSection` / `section` 已从 settings 服务移除。
    // 新模型下"本插件的偏好"就是 `Config`（= HUB_SECTION，字段带 volatile）本身，
    // 所以不再"安装一个设置段" —— 这里只需要**写**入通道：
    //   写 → update(ns, patch)（签名与旧版一致，调用点不用动）
    //   读 → 主路径是 ownConfig()，见上面的说明。
    const svc = settingsCtx.settings;
    if (typeof svc?.update !== "function") {
      ctx.logger?.warn?.("dsh-connect: 宿主 settings 无 update，偏好项不可改（面板其余功能正常）");
      return;
    }
    settingsApi = svc;
    // provider 侧（workbuddy 的窗口档位偏好）借这条已经修好的写缝落盘。
    hubPreferences.write = async (patch) => {
      await svc.update(HUB_SETTINGS_NS, patch);
      return resolvePrefs(source());
    };
  });

  ctx.effect(() => () => {
    stopped = true;
    hubPreferences.write = undefined;
    livePrefs = () => HUB_DEFAULTS;
    lastKnownBase = null;
    cachedLoopbackHeaders = {};
  });
}

//#endregion
