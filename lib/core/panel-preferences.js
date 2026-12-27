import { HIDE_ALL_SENTINEL, hiddenMatcher } from "../shared/hidden.js";
import { authTargets, registryChannels, slotConfigured } from "../drivers/channel-slots.js";

export const HUB_SETTINGS_NS = "dsh-camel-pool";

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
const schemaModule = await import("@deepseek-ai/schemastery").catch(() => undefined);
function buildHubSection(z) {
  try {
    return z.object({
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
  } catch { return undefined; }
}
export const HUB_SECTION = buildHubSection(schemaModule?.default);

export const HUB_DEFAULTS = { autoCheckin: true, showDockButton: true, hiddenChannels: [], disabledChannels: [], disabledModels: [], useMaximumContextWindow: true, poolEnabled: true, poolVoucherFirst: false, poolMergeModels: true, poolCostFirst: false, poolShowRoutes: false, poolAutoBoostEffort: false, poolBurnExpiringFirst: true };

/**
 * 从偏好 schema（HUB_SECTION）派生可写字段与类型表；
 * 当宿主未提供 @deepseek-ai/schemastery 时按 HUB_DEFAULTS 形状兜底，确保离线单测与运行态一致。
 * @returns {Record<string, "boolean"|"string[]">}
 */
export function preferenceFieldTypes() {
  const dict = HUB_SECTION?.dict;
  if (dict && typeof dict === "object") {
    const out = {};
    for (const [key, field] of Object.entries(dict)) {
      if (!Object.hasOwn(HUB_DEFAULTS, key) || field?.meta?.volatile !== true) continue;
      if (field.type === "boolean") out[key] = "boolean";
      else if (field.type === "array" && field.inner?.type === "string") out[key] = "string[]";
    }
    if (Object.keys(out).length > 0) return out;
  }
  const fallback = {};
  for (const [key, val] of Object.entries(HUB_DEFAULTS)) {
    fallback[key] = Array.isArray(val) ? "string[]" : "boolean";
  }
  return fallback;
}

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
export const unwrapConfig = (value) => {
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
export function disabledModelsFor(providerId, prefs = livePrefs(), channelId) {
  if (prefs.disabledChannels.length === 0 && prefs.disabledModels.length === 0) return [];
  const entries = prefs.disabledModels;
  const prefix = `${providerId}/`;
  const out = [];
  for (const entry of entries) {
    if (entry.startsWith(prefix)) out.push(entry.slice(prefix.length));
  }
  if (prefs.disabledChannels.length > 0) {
    const channels = new Set(prefs.disabledChannels);
    if (channels.has(providerId) || channels.has(channelId ?? channelIdOfProvider(providerId))) {
      return [HIDE_ALL_SENTINEL];
    }
  }
  return out;
}

/**
 * [dsh-pool] picker 专用隐藏钩子：池启用时，把三个上游渠道的原生分组整体
 * 从会话模型选择器里收起，只留「积分池」那 30 条合并后的干净模型 —— 同名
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
  return disabledModelsFor(providerId, prefs);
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
    const entry = registryChannels().find(item => item.provider === providerId);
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
export function decorateModels(row, disabledModels, prefs = undefined) {
  if (!Array.isArray(row.models)) return row;
  const mine = disabledModelsFor(row.provider, prefs, prefs && row.id);
  const isHidden = hiddenMatcher(mine);
  return {
    ...row,
    models: row.models.map((model) => ({ ...model, disabled: isHidden(model.id) })),
    disabledModels: [...mine],
  };
}

export function setPreferenceReader(reader) {
  livePrefs = reader ?? (() => HUB_DEFAULTS);
}

/**
 * 面板**渠道页**要展示的渠道 = 已配置的槽位（含被禁用的，好让用户看到"已禁用"并能启用回来）。
 *
 * 空槽位不出现在这里（否则就有一排"未登录"的噪音），但它们会出现在**认证页**里，
 * 等着被粘贴凭据 —— 那就是「添加渠道」。
 */
export function hubChannels(options = {}) {
  const prefs = options.prefs ?? livePrefs();
  const hidden = new Set(prefs.hiddenChannels);
  const disabled = new Set(prefs.disabledChannels);
  const channels = registryChannels();
  const targets = authTargets(channels);
  return channels.filter(
    // `hiddenChannels` 只影响"面板列表里显不显示"，**不影响它参不参与** ——
    // 所以签到与单渠道路由（includeHidden）必须把它算进来，否则被隐藏的渠道
    // 会悄悄漏掉每日签到（用户只是不想看见它，不是不想签）。
    (channel) => slotConfigured(channel.id, targets) && (options.includeHidden === true || !hidden.has(channel.id)),
  ).map(channel => {
    // registryChannels returns fresh objects. Preserve their non-enumerable
    // snapshot metadata through both manual and automatic check-in.
    channel.disabled = disabled.has(channel.id);
    return channel;
  });
}
