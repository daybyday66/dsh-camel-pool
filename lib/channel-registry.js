/**
 * 渠道注册表 —— dsh-connect 的**唯一渠道事实源**。
 *
 * 「任意添加、删改渠道」的边界，先说清楚再动手：
 *
 * 1. **面板/聚合侧是全动态的**：本模块把渠道清单从 panel.js 的硬编码数组
 *    改成 `$DSH_HOME/connect-channels.json` 驱动。面板每读一次注册表就重新
 *    渲染，加一条、改个名、删一条，面板与汇总立刻跟着变（无需重启）。
 *
 * 2. **provider 侧是重启装载的**：workbuddy 的 provider 变体表
 *    （variants-CnrmSn0Q.js 的 WORKBUDDY_VARIANTS）在模块加载时从注册表
 *    生成 —— 变体决定 provider 注册、回环路由、状态文件名，这些都挂在
 *    cordis 的 apply 生命周期上，进程内动态增删要改三个 provider 的运行时
 *    结构，风险远大于收益（README 里对「不动渠道」的论证仍然成立）。
 *    所以注册表改动会在**下次启动**时改变 provider 拓扑；面板侧则即时可见。
 *
 * 3. **kind 是有限集合**：workbuddy / trae / qoder / codearts / custom（见下方
 *    CHANNEL_KINDS；workbuddy / trae / qoder / custom 多实例，codearts 单例 ——
 *    多账号由 .codearts-accounts.json 内部轮转）。
 *
 *    **custom 是「自带 baseUrl 的 OpenAI 兼容路由」**：kind 固定一个、实例任意多，
 *    每个实例的上游地址（baseUrl）、请求路径（apiPath）、模型清单（models）都写在
 *    条目里。provider 侧由 lib/providers/pool/custom-routes.js 把每条 custom 条目
 *    变成一条池路由 —— 所以它既不是新 provider、也不需要改代码，而是注册表真正
 *    能表达的「新线路」：填好地址 + 密钥就能用，这是给别人用的那个入口。
 *
 *    其余情况（另一种厂商、另一种私有协议、另一种鉴权握手）仍要先写 provider
 *    驱动，那是代码工作，不是注册表能表达的事。
 *
 * 设计取舍：为什么不用 settings 段存渠道清单 —— settings.yaml 是明文全局
 * 配置，往里写渠道元数据容易和 `hiddenChannels` / `disabledChannels` 这类
 * 面板偏好纠缠（前者是「有哪些渠道」，后者是「怎么展示」）。一个独立的
 * 注册表文件把两件事分开，备份/迁移时也和 connect-auth/ 一起搬。
 */

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { migrateRouteProxy } from "./state/migrations.js";
import { dshHomeDir } from "./shared/dsh-home.js";
import { dirname, join } from "node:path";

/**
 * 小模块自行解析 DSH_HOME，避免注册表基础层反向依赖宿主包。
 *
 * 导出给 lib/providers/pool/custom-routes.js：面板写凭据、provider 读凭据必须用
 * 同一个函数算路径，否则 DSH_HOME 指向别处时“粘贴了却不生效”。
 */
export function resolveDshHome() {
  return dshHomeDir();
}

/** 只创建缺失文件，保留损坏的原件供用户恢复。默认模式继续动态收纳旧账号。 */
export function initializeRegistry() {
  mkdirSync(join(resolveDshHome(), "connect-auth"), { recursive: true, mode: 0o700 });
  const file = registryPath();
  if (existsSync(file)) return;
  try {
    const doc = { version: REGISTRY_VERSION, mode: "defaults" };
    writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

//#region 常量

/** 注册表文件名（落在 `$DSH_HOME/` 下，随 ~/.dsh 一起挂载与迁移）。 */
export const REGISTRY_FILENAME = "connect-channels.json";

/** 注册表文档版本；读不出这个版本的整份丢弃，回落内置默认。 */
const REGISTRY_VERSION = 1;

/**
 * 渠道 kind 元数据：归一化映射与实例上限。
 *
 * - workbuddy：多实例（一个变体 = 一个账号，各自独立的凭据/状态文件）。
 * - trae / qoder：单实例 —— 两个 provider 的路由与状态文件都是单例写死的，
 *   注册表允许第二条只会得到一个永远 unavailable 的行。
 */
export const CHANNEL_KINDS = {
  workbuddy: { multi: true, idPattern: /^workbuddy[1-9]\d*$/ },
  trae: { multi: true, idPattern: /^trae(?:[1-9]\d*)?$/ },
  qoder: { multi: true, idPattern: /^qoder[1-9]\d*$/ },
  // 华为云 CodeArts：注册表里只占一个单例槽位，多账号由 .codearts-accounts.json 内部轮转。
  codearts: { multi: false },
  /**
   * [doubao 2026-12] 豆包工作（DoubaoWork / 工作任务）。
   *
   * 单例：一个本机只能登录一个豆包账号，浏览器 profile 也只有一份
   * （`$DSH_HOME/connect-auth/doubao-cdp`）—— 开第二个槽位只会得到一条
   * 指向同一份登录态的行，没有意义。
   *
   * 它**没有 API Key**：/chat/completion 认的是 httpOnly 的 sessionid 与浏览器
   * 指纹，Node 里重放一律 710012001。传输层是本机浏览器（CDP 拉起独立 profile
   * 的 Edge，在豆包页面里同源 fetch），登录态由渠道页「打开登录窗口」按钮接管。
   */
  doubao: { multi: false },
  dumate: { multi: false },
  xiaohuanxiong: { multi: false },
  // [lingxi 2026-12] WPS 灵犀：桌面端单账号，sid 从粘贴的 wps_sid 或环境变量读。
  lingxi: { multi: false },
  /**
   * [custom 2026-11-21] 自定义 OpenAI 兼容路由 —— 给人「自己填一条线路」的入口。
   *
   * **故意没有 idPattern**：channelIdMatches 对 `multi: true` 且无 idPattern 的 kind
   * 直接放行，id 只受 ID_PATTERN（小写字母开头、≤32 位）约束，叫 openrouter /
   * my-vllm / deepseek-official 都行。约束留给上游地址与密钥，不留给名字。
   *
   * 每条实例自带 baseUrl / apiPath / models（见 normalizeEntry 的 custom 段）；
   * provider 侧不区分厂商，统一按 OpenAI 的 /chat/completions 协议转发。
   */
  custom: { multi: true },
};

/**
 * 渠道 id 形状校验 —— 注册表读取（normalizeEntry）与面板 create 共用同一张表。
 *
 * 以前两边各写一遍硬编码 if：`kind === "workbuddy" && !/^workbuddy[1-9]\d*$/`、
 * 再一条 `kind !== "workbuddy" && kind !== "trae" && kind !== "qoder" && id !== kind`。
 * 加 codearts 时那条多实例白名单没跟着扩，单例校验就漏掉了 —— 说明「哪些 kind 是
 * 单例」这种事实不该散落在两个文件的 if 里，只在 CHANNEL_KINDS 写一次。
 *
 * 多实例 kind：id 必须匹配自己的 idPattern（workbuddy1 / trae2 / qoder3）。
 * 单例 kind：id 必须逐字等于 kind（codearts）。
 */
export function channelIdMatches(kind, id, spec = Object.hasOwn(CHANNEL_KINDS, kind) ? CHANNEL_KINDS[kind] : undefined) {
  if (spec === undefined) return false;
  if (spec.multi === true) return spec.idPattern === undefined || spec.idPattern.test(id);
  return id === kind;
}

/**
 * 内置默认注册表 —— 注册表文件不存在时的兜底。
 *
 * 只用于尚未管理的安装。用户添加、重命名或删除渠道后，显式列表（含空表）
 * 优先。历史多槽凭据在默认模式下动态收纳，不再假定固定的国际版槽号。
 */
export const DEFAULT_REGISTRY_CHANNELS = [
  { id: "workbuddy1", kind: "workbuddy", displayName: "WorkBuddy 账号 1", region: "cn" },
  { id: "workbuddy2", kind: "workbuddy", displayName: "WorkBuddy 账号 2", region: "cn" },
  { id: "trae", kind: "trae", displayName: "Trae" },
  { id: "qoder1", kind: "qoder", displayName: "Qoder CN" },
  { id: "codearts", kind: "codearts", displayName: "CodeArts 积分池" },
  // [doubao 2026-12] 豆包工作（DoubaoWork / 工作任务）。单例：一个本机一份浏览器
  // profile、一个豆包账号。默认表收录是为了「新装即在添加渠道里可见」；已有显式
  // 注册表的部署不会自动多出这一条（显式注册表 = 用户自己管过，一律尊重）。
  { id: "doubao", kind: "doubao", displayName: "豆包工作" },
];

//#endregion

//#region 读取与校验

/** 注册表文件路径。 */
export function registryPath() {
  return join(resolveDshHome(), REGISTRY_FILENAME);
}

/** 渠道 id 的合法形状：小写字母开头，后接小写字母/数字/连字符，≤32 位。 */
const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * workbuddy 渠道的区域白名单：`cn`（WorkBuddy 国区版）/ `global`（WorkBuddy AI 国际版）。
 *
 * 两个产品是独立安装、共享同一个凭据目录（只差 basename），协议相同 —— 所以
 * region 是**渠道属性**，由注册表声明，provider 侧据此派生 `appName` /
 * `desktopFilename` / 上游 base。缺省 `cn`：旧注册表（无此字段）行为不变。
 *
 * 见 variants-CnrmSn0Q.js 的 `VARIANT_REGIONS`。
 */
export const CHANNEL_REGIONS = ["cn", "global"];

/** custom 路由的缺省请求路径：OpenAI 兼容端点几乎都是这个。 */
export const CUSTOM_DEFAULT_API_PATH = "/chat/completions";

/** custom 路由最多收录多少个模型 id（防止手滑粘进一整份目录把选择器撑爆）。 */
const CUSTOM_MAX_MODELS = 64;

/** 上游地址的合法形状：只认 http/https，别的一律丢弃（file:// / 空地址都不该被转发）。 */
const CUSTOM_BASE_URL_PATTERN = /^https?:\/\/[^\s]+$/;

/**
 * 归一化 custom 路由的上游地址：去空白、去尾斜杠。
 *
 * 尾斜杠必须去：拼接时是 `baseUrl + apiPath`，留着就是 `//chat/completions`，
 * 多数网关对双斜杠直接 404 —— 而用户看不出差别（浏览器/curl 常替我们折叠）。
 * 形状不对返回 undefined，由调用方决定是丢弃条目还是回 400。
 */
export function normalizeCustomBaseUrl(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (trimmed === "" || trimmed.length > 500) return undefined;
  if (!CUSTOM_BASE_URL_PATTERN.test(trimmed)) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    const host = parsed.hostname.toLowerCase();
    if (host === "169.254.169.254" || host === "metadata.google.internal" || host === "[fd00:ec2::254]") return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

/**
 * 归一化 custom 路由的请求路径：补前导斜杠、去尾斜杠。
 *
 * 空值回落到 `/chat/completions`（OpenAI 兼容的通用路径）。允许用户填
 * `/v1/chat/completions` 这种相对路径，也允许填带查询串的私有端点 —— 只挡空白。
 */
export function normalizeCustomApiPath(value) {
  const fallback = CUSTOM_DEFAULT_API_PATH;
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (trimmed === "") return fallback;
  if (trimmed.length > 200 || /\s/.test(trimmed)) return fallback;
  return trimmed.startsWith("/") ? trimmed : "/" + trimmed;
}

/**
 * 归一化 custom 路由的模型清单。
 *
 * 接受两种形状：
 *   · 数组（注册表里存的就是这个）：逐个 trim、去空、去重、截断；
 *   · 单个字符串（面板的 textarea 直接提交）：按逗号 / 换行 / 分号切开。
 *
 * 判重按**原样**（大小写敏感）：上游就是靠 id 逐字匹配的，把 `GPT-4o` 折成 `gpt-4o` 只会让转发 400。
 * 顺序保留用户填写的顺序 —— 那就是选择器里的展示顺序。
 */
export function normalizeCustomModels(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,\n;，、]+/)
      : [];
  const seen = new Set();
  const models = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (id === "" || id.length > 200 || /\s/.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push(id);
    if (models.length >= CUSTOM_MAX_MODELS) break;
  }
  return models;
}

/**
 * 归一化自定义路由在面板上那句「密钥去哪儿取」的提示：纯展示，可选。
 * 只做长度与类型收敛，不做任何形状判断 —— 各家密钥格式自己定。
 */
export function normalizeCustomKeyHint(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  return trimmed.slice(0, 120);
}

/**
 * [credits 2026-12] 归一化余额探针名：`astron` 这类短标识。
 *
 * 白名单在这里**不校验**（探针表在 `providers/pool/custom-credits.js`，注册表层
 * 不该反向依赖 provider）。只挡形状：小写字母开头、≤32 位。名字写错的条目会被
 * provider 侧当成"没有探针"，与字段出现之前的行为一致，不会炸。
 */
export function normalizeCustomCreditsProbe(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,31}$/u.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * 归一化余额探针要读的登录态文件路径（可选）。
 *
 * 只做长度与「是不是绝对路径」的收敛：这个文件在别人家 App 的数据目录里，
 * 位置随安装方式变化，只能由用户在注册表里写准。相对路径一律丢弃 ——
 * 相对谁都不对（DSH 的 cwd、插件目录都不该被拿去拼别人的数据文件）。
 */
export function normalizeCustomCreditsFile(value) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 500) return undefined;
  if (!/^(?:[a-zA-Z]:[\\/]|\/)/u.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * 把一条原始注册表条目收敛成规范形状；形状不对返回 undefined（调用方丢弃）。
 *
 * 读取侧即做完整校验（kind 白名单、workbuddy 编号形状、单例 id === kind）：
 * 注册表文件可能被手写或跨版本拷贝，这里过滤掉的结构性坏条目不需要任何
 * 调用方再兜底；面板 create op（panel.js 的 /auth POST）另有面向用户的
 * 400 报错文案，两边校验规则保持同步。
 */
function normalizeEntry(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const id = typeof value.id === "string" ? value.id.trim() : "";
  const kind = typeof value.kind === "string" ? value.kind.trim() : "";
  const displayName = typeof value.displayName === "string" ? value.displayName.trim() : "";
  if (!ID_PATTERN.test(id)) return undefined;
  // 表驱动：多实例 kind 走自己的 idPattern、单例 kind 要求 id === kind。
  // 新增一种渠道只要往 CHANNEL_KINDS 加一行，读取侧与面板侧同时生效。
  if (!channelIdMatches(kind, id)) return undefined;
  // region 只对 workbuddy 有意义（两个产品是独立安装）。认不出的值一律丢弃字段、
  // 回落到缺省 cn —— 与其让一个拼错的区域把渠道标成另一个产品，不如按国区处理。
  const rawRegion = typeof value.region === "string" ? value.region.trim() : "";
  const region = kind === "workbuddy" && CHANNEL_REGIONS.includes(rawRegion) ? rawRegion : undefined;
  /**
   * `followDesktop`：该槽位是否允许**直接读桌面 App 的登录态**（只对国际版有意义）。
   *
   * 缺失时按 `true` 处理（见 variants 的 `entry.followDesktop !== false`）—— 这是本
   * 字段出现**之前**的唯一行为（当时国际版槽位一律跟随桌面 App），所以旧注册表逐字
   * 保持原样，不会因为升级而突然"未登录"。面板新增槽位时会**显式**写 `false`：
   * 多槽位是为了多账号，跟着桌面 App 只会一起变成同一个号；更糟的是未认证的空槽位
   * 会因此"看起来已登录"，把模型漏进模型选择器。
   */
  const followDesktop = kind === "workbuddy" && typeof value.followDesktop === "boolean" ? value.followDesktop : undefined;
  /**
   * custom 路由的三件套：上游地址 / 请求路径 / 模型清单。
   *
   * **baseUrl 缺失即整条丢弃**：没有上游地址的 custom 条目只是一行永远报错的噪音，
   * 而它又不像 trae/qoder 那样能靠「装个插件」补齐 —— 与其让面板画出一行点不动的
   * 渠道，不如让它在读取侧就消失（面板 create 那边会给出明确 400 文案）。
   *
   * apiPath 缺省 `/chat/completions`、models 缺省空数组（面板仍能建行、
   * 只是选择器里暂时没有它的模型 —— 用户补上模型名即可，不用删了重建）。
   */
  const customBaseUrl = kind === "custom" ? normalizeCustomBaseUrl(value.baseUrl) : undefined;
  if (kind === "custom" && customBaseUrl === undefined) return undefined;
  // 旧版 v1 条目的原有形状保持不变。损坏的显式代理不得静默改走直连。
  let proxy = {};
  if (kind === "custom" && value.proxyMode !== undefined) {
    try { proxy = migrateRouteProxy(value); }
    catch { proxy = { proxyMode: "custom", proxyUrl: "" }; }
  }
  const customFields =
    kind === "custom"
      ? {
          baseUrl: customBaseUrl,
          ...proxy,
          apiPath: normalizeCustomApiPath(value.apiPath),
          models: normalizeCustomModels(value.models),
          // authless：该上游不需要 Authorization（匿名网关）。只对 custom 有意义；
          // 非 true 一律不写，旧注册表逐字不变。
          ...value.authless === true ? { authless: true } : {},
          ...normalizeCustomKeyHint(value.apiKeyHint) === undefined
            ? {}
            : { apiKeyHint: normalizeCustomKeyHint(value.apiKeyHint) },
          /**
           * creditsProbe / creditsFile：这条线路的余额从哪里读。
           *
           * 绝大多数自定义路由（中转站、自建 vLLM）根本没有余额接口，所以两个字段
           * **默认都不写**，读取侧与 provider 侧都按"无额度信息"处理 —— 与这两个
           * 字段出现之前逐字一致。声明了探针的条目（目前只有讯飞 AStudio）才会在
           * 面板上多出一条余额行。
           */
          ...normalizeCustomCreditsProbe(value.creditsProbe) === undefined
            ? {}
            : { creditsProbe: normalizeCustomCreditsProbe(value.creditsProbe) },
          ...normalizeCustomCreditsFile(value.creditsFile) === undefined
            ? {}
            : { creditsFile: normalizeCustomCreditsFile(value.creditsFile) },
        }
      : {};
  return {
    id,
    kind,
    displayName: displayName === "" ? id : displayName,
    ...region === undefined ? {} : { region },
    ...followDesktop === undefined ? {} : { followDesktop },
    ...customFields,
  };
}

// 注册表默认模式也会被各 provider 和首屏反复读取。分开校验文件和凭据目录，
// 收纳孤儿槽位时仅保存公开渠道信息，不读取或缓存凭据内容。
function fileStamp(path) {
  const s = statSync(path, { bigint: true, throwIfNoEntry: false });
  return s && [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}

let defaultsCache;
function defaultChannelsWithOrphans() {
  const dir = join(resolveDshHome(), "connect-auth");
  const base = DEFAULT_REGISTRY_CHANNELS.slice();
  const known = new Set(base.map((entry) => entry.id));
  // 兼容旧版固定 workbuddy4/5/6 槽位：只有凭据真实存在时才自动收纳，避免空槽位噪音。
  let orphans, stamp;
  try {
    stamp = fileStamp(dir);
    if (!stamp) return base;
    const age = Date.now() - defaultsCache?.at;
    if (defaultsCache?.dir === dir && defaultsCache.stamp === stamp && age >= 0 && age < 2000) {
      return defaultsCache.channels;
    }
    orphans = readdirSync(dir);
  } catch {
    return base; // 目录不存在 = 从未有孤儿凭据
  }
  for (const filename of orphans) {
    const match = /^workbuddy(\d+)\.json$/.exec(filename);
    if (match === null) continue;
    const id = `workbuddy${match[1]}`;
    if (known.has(id)) continue;
    base.push({ id, kind: "workbuddy", displayName: `WorkBuddy 账号 ${match[1]}` });
    known.add(id);
  }
  // 排序稳定化：workbuddy 按编号升序在前，trae/qoder 保持默认表相对顺序。
  base.sort((a, b) => {
    const na = /^workbuddy(\d+)$/.exec(a.id)?.[1];
    const nb = /^workbuddy(\d+)$/.exec(b.id)?.[1];
    if (na !== undefined && nb !== undefined) return Number(na) - Number(nb);
    if (na !== undefined) return -1;
    if (nb !== undefined) return 1;
    return 0;
  });
  defaultsCache = { dir, stamp, at: Date.now(), channels: base };
  return base;
}

let registryCache;

// Process-local generations, never persisted. A proxy switch supersedes network
// results but keeps the mounted account. Delete/recreate also retires its token.
let nextVersion = 0;
let customSlots = new Map();
export function customRouteVersion(id) { return customSlots.get(id)?.version ?? 0; }
export function customSlotVersion(id) { return customSlots.get(id)?.slot ?? 0; }

function observeCustomSlots(path, entries) {
  const next = new Map();
  for (const entry of entries ?? []) {
    if (entry?.kind !== "custom" || next.has(entry.id)) continue;
    const { id, baseUrl, apiPath, authless, creditsProbe, creditsFile, proxyMode, proxyUrl } = entry;
    const identity = JSON.stringify([path, baseUrl, apiPath, !!authless, creditsProbe, creditsFile]);
    const proxy = JSON.stringify([proxyMode ?? "inherit", proxyUrl]);
    const prior = customSlots.get(id);
    const slot = prior?.identity === identity ? prior.slot : ++nextVersion;
    next.set(id, slot === prior?.slot && proxy === prior.proxy
      ? prior : { identity, proxy, slot, version: ++nextVersion });
  }
  customSlots = next;
}

// A failed settings update restores the file from its exact original bytes.
// Reinstate only that same slot, not a concurrent replacement.
export function captureCustomSlot(id) {
  const saved = customSlots.get(id);
  return () => {
    if (!saved) return;
    readRegistry();
    const restored = customSlots.get(id);
    if (restored?.identity === saved.identity && restored.proxy === saved.proxy) customSlots.set(id, saved);
  };
}

function versionedChannel(channel, snapshot = channel) {
  if (channel.kind === "custom") {
    Object.defineProperties(channel, {
      customRouteVersion: { value: snapshot.customRouteVersion ?? customRouteVersion(channel.id) },
      customSlotVersion: { value: snapshot.customSlotVersion ?? customSlotVersion(channel.id) },
    });
  }
  return channel;
}

function parseChannels(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  // 手工填入 channels（包括 []）即视为显式管理，优先于默认标记。
  if (parsed?.version !== REGISTRY_VERSION || !Array.isArray(parsed.channels)) return undefined;
  const raw = parsed.channels;
  const seen = new Set();
  const channels = [];
  for (const value of raw) {
    const entry = normalizeEntry(value);
    if (entry === undefined) continue; // 坏条目丢弃，不连坐整份文件
    if (seen.has(entry.id)) continue; // 重复 id 保留首个
    seen.add(entry.id);
    channels.push(entry);
  }
  return channels;
}

/** 读失败回落默认，尊重显式空表。外部替换文件或增删槽位无需等待重启。 */
export function readRegistry() {
  const path = registryPath();
  let entries;
  try {
    const stamp = fileStamp(path);
    if (registryCache?.path !== path || registryCache.stamp !== stamp) {
      registryCache = { path, stamp, entries: stamp ? parseChannels(readFileSync(path, "utf8")) : undefined };
      observeCustomSlots(path, registryCache.entries);
    }
    entries = registryCache.entries;
  } catch {
    registryCache = undefined; // 临时读失败，下次重试。
  }
  const channels = entries ?? defaultChannelsWithOrphans();
  return {
    channels: channels.map(c => versionedChannel(c.models ? { ...c, models: c.models.slice() } : { ...c })),
    explicit: entries !== undefined,
  };
}

//#endregion

//#region 写入

/**
 * 原子写注册表：同目录 tmp + rename。
 *
 * 与 panel.js 写凭据同一套纪律：读到一半的 JSON 会被当成「文件损坏 →
 * 回落默认表」，那等于静默丢掉用户全部渠道管理，必须用原子替换杜绝。
 *
 * version 检查（读侧）：不认识的版本整份回落默认 —— 旧代码遇到未来 v2
 * 形状的文档时宁可丢配置也不猜结构，避免半兼容解析静默错绑渠道。
 */
export function writeRegistry(channels) {
  const path = registryPath();
  const document = JSON.stringify({ version: REGISTRY_VERSION, channels }, null, 2);
  const entries = parseChannels(document);
  const tmp = join(dirname(path), `.${REGISTRY_FILENAME}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`);
  mkdirSync(dirname(path), { recursive: true });
  try {
    // 残留的 tmp 可能带着旧权限（0o600 只在创建时生效），写完显式收紧再改名。
    writeFileSync(tmp, document + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
    registryCache = undefined;
    // Record every successful write, including intervening deletes with no read.
    observeCustomSlots(path, entries);
  } catch (error) {
    try { unlinkSync(tmp); } catch {}
    throw error;
  }
}

//#endregion

//#region 派生

/**
 * 注册表条目 → 面板渠道行（panel.js 的 HUB_CHANNELS 形状）。
 *
 * 路由路径按 kind 推导：workbuddy 的每实例路由是
 * `/plugins/dsh-workbuddy-connect/<N>/…`，N 取 id 里的数字；trae / qoder
 * 是固定单例路径。凭据落点统一在 connect-auth/ 下按 id 命名 —— 这让
 * 「注册表 id」与「凭据文件名」永远一致，删渠道时删哪个文件不用猜。
 */
export function channelOf(entry) {
  if (entry.kind === "workbuddy") {
    const n = /^workbuddy(\d+)$/.exec(entry.id)?.[1] ?? "0";
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "workbuddy",
      statusPath: `/plugins/dsh-workbuddy-connect/${n}/status`,
      checkinPath: `/plugins/dsh-workbuddy-connect/${n}/checkin`,
      credentialHint: `connect-auth/${entry.id}.json`,
    };
  }
  if (entry.kind === "trae") {
    // [trae2 2026-11-09] 多实例：id 形如 trae / trae2 / trae3；首个实例（trae）保持
    // 历史路由与凭据路径逐字不变，编号实例走各自的 provider id / 状态路由 / 凭据文件。
    const suffix = entry.id === "trae" ? "" : entry.id.slice("trae".length);
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "trae",
      statusPath: `/plugins/dsh-trae-connect${suffix === "" ? "" : "/" + suffix}/status`,
      checkinPath: `/plugins/dsh-trae-connect${suffix === "" ? "" : "/" + suffix}/checkin`,
      credentialHint: `connect-auth/${entry.id}.json`,
    };
  }
  if (entry.kind === "qoder") {
    // [qoder multi 2026-11-10] 多实例：id 形如 qoder1 / qoder2 / ...；首个实例
    // 沿用旧的无编号路由别名（见 registerQoderStatusRoutes），编号实例走各自的
    // provider id / 状态路由 / 凭据文件。
    const n = /^qoder(\d+)$/.exec(entry.id)?.[1] ?? "1";
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "qoder",
      statusPath: `/plugins/dsh-qoder-connect/${n}/status`,
      checkinPath: `/plugins/dsh-qoder-connect/${n}/checkin`,
      credentialHint: `connect-auth/${entry.id}.pat`,
    };
  }
  if (entry.kind === "codearts") {
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: "codearts",
      kind: "codearts",
      statusPath: "/plugins/dsh-connect/codearts/status",
      checkinPath: "/plugins/dsh-connect/codearts/checkin",
      credentialHint: ".codearts-accounts.json",
    };
  }
  if (entry.kind === "doubao") {
    /**
     * [doubao 2026-12] 豆包工作。
     *
     * 有回环状态端点（/plugins/dsh-connect/doubao/status）与每日签到端点
     * （/plugins/dsh-connect/doubao/checkin）；credentialHint 是给用户看的说明，不是密钥路径。
     */
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "doubao",
      statusPath: "/plugins/dsh-connect/doubao/status",
      checkinPath: "/plugins/dsh-connect/doubao/checkin",
      credentialHint: "本机浏览器登录（无需粘贴密钥）",
    };
  }
  if (entry.kind === "dumate") {
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "dumate",
      statusPath: "/plugins/dsh-connect/dumate/status",
      checkinPath: "/plugins/dsh-connect/dumate/checkin",
      credentialHint: "百度搭子个人版登录后可关闭桌面端。签到需要客户端确认时，请打开百度搭子点击「立即签到」",
    };
  }
  if (entry.kind === "xiaohuanxiong") {
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "xiaohuanxiong",
      statusPath: "/plugins/dsh-connect/xiaohuanxiong/status",
      checkinPath: "/plugins/dsh-connect/xiaohuanxiong/checkin",
      credentialHint: "商汤小浣熊桌面端自动读取（~/.office-raccoon/agent/config/auth.json）",
    };
  }
  if (entry.kind === "lingxi") {
    return {
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "lingxi",
      statusPath: "/plugins/dsh-connect/lingxi/status",
      checkinPath: "/plugins/dsh-connect/lingxi/checkin",
      credentialHint: "WPS 灵犀 wps_sid：在桌面端登录后从浏览器 Cookie 粘贴，或设 DSH_LINGXI_WPS_SID",
    };
  }
  if (entry.kind === "custom") {
    /**
     * [custom 2026-11-21] 自定义 OpenAI 兼容路由。
     *
     * **没有 statusPath / checkinPath**：这条线路不是本进程里的一个 provider，
     * 没有回环端点可问 —— 状态由面板本地合成（见 panel.js 的 probeChannel），
     * 密钥文件在不在就是「配没配」。所以这里把两个路径留空，同时挂上 
     * `localOnly: true`：凡是要发请求的地方（probeChannel / claimOne）都必须先看这个
     * 标记短路，否则会拼出 `/undefined` 这种请求打到自己身上。
     *
     * 上游三件套（baseUrl / apiPath / models）跟着条目走：面板要靠它们画行、
     * 池路由（providers/pool/custom-routes.js）要靠它们发请求。
     */
    return versionedChannel({
      id: entry.id,
      displayName: entry.displayName,
      provider: entry.id,
      kind: "custom",
      localOnly: true,
      statusPath: "",
      checkinPath: "",
      credentialHint: entry.authless === true ? "匿名线路（无需密钥）" : `connect-auth/${entry.id}.key`,
      baseUrl: entry.baseUrl,
      proxyMode: entry.proxyMode ?? "inherit",
      ...entry.proxyMode === "custom" ? { proxyUrl: entry.proxyUrl } : {},
      apiPath: entry.apiPath,
      models: Array.isArray(entry.models) ? entry.models : [],
      ...entry.authless === true ? { authless: true } : {},
      ...typeof entry.apiKeyHint === "string" ? { apiKeyHint: entry.apiKeyHint } : {},
      /**
       * 余额探针名与它要读的登录态文件（都是可选的）。
       *
       * 面板侧靠这两个字段决定「这一行要不要去问余额」：没有 creditsProbe 就完全
       * 不碰上游（与这两字段出现之前逐字一致）；有就调同一个探针
       * （providers/pool/custom-credits.js），保证面板与积分池显示的是同一个读数。
       */
      ...typeof entry.creditsProbe === "string" ? { creditsProbe: entry.creditsProbe } : {},
      ...typeof entry.creditsFile === "string" ? { creditsFile: entry.creditsFile } : {},
    }, entry);
  }
  return undefined;
}

/**
 * 全部渠道（含未配置凭据的空闲槽位）—— 面板认证页与 `/auth` GET 用。
 *
 * 每次调用都重读注册表：注册表是热事实，面板刷新就能看到别的入口
 * （或未来的 CLI）写进来的改动，不依赖进程重启。
 */
export function allChannels() {
  return readRegistry().channels.map((entry) => channelOf(entry)).filter((channel) => channel !== undefined);
}

/**
 * 当前注册表里的下一个空闲 workbuddy 槽位号。
 *
 * 添加渠道 UI 用它预填 id（`workbuddy7`），用户可改 —— 但改动要过
 * `^[a-z][a-z0-9-]{0,31}$` 且不与现有 id 冲突。数字连续性不做强制：
 * 删了 7 号再添加，会拿到 8 号而不是复用 7（凭据文件名是按 id 命名的，
 * 复用已删槽位的 id 容易把旧文件的残留当成新渠道的凭据）。
 */
export function nextWorkbuddySlot() {
  const used = new Set(readRegistry().channels.filter((entry) => entry.kind === "workbuddy").map((entry) => entry.id));
  for (let n = 1; n <= 999; n += 1) {
    if (!used.has(`workbuddy${n}`)) return n;
  }
  return undefined;
}

//#endregion
