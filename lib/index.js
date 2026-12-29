/**
 * dsh-connect —— 唯一的 connect 插件（宿主侧编排）。
 *
 * ## 为什么是"编排"而不是"重写"
 *
 * 三个渠道（WorkBuddy ×3 / Trae / Qoder）的实现各自成熟：凭据生命周期、
 * 目录缓存、回环 shim、协议怪癖都已在线上跑顺。三合一的目的是**一个插件、一处接线、
 * 一个面板**，不是把三份实现揉成一份 —— 所以这里把它们作为**子模块**在本进程内
 * `apply(ctx)`，各自的作用域、状态文件、路由路径、provider id 全部保持不变。
 *
 * 好处：
 * - 三个渠道的代码零改动（只有"禁用模型"那一处小钩子）→ 风险最小，日后仍可与上游对照；
 * - provider id（workbuddy1/2/3、trae、qoder1）不变 → 用户已选的模型不用重选；
 * - 状态文件路径不变（`$DSH_HOME/.workbuddy*-catalog.json` 等）→ 不丢缓存；
 * - 一个 `try/catch` 一层 → 某个渠道挂了不会连累其余，也不影响面板。
 *
 * ## 路由（都挂在同一个 webServer 上，路径沿用各自的历史前缀）
 *
 *   渠道：/plugins/dsh-workbuddy-connect/<N>/{status,checkin,probe,login/start,login/poll}
 *         （`<N>` 是注册表里声明的槽位号，内置默认 1/2；用户可继续加）
 *         /plugins/dsh-trae-connect/{status,checkin}
 *         /plugins/dsh-qoder-connect/{status,checkin}
 *   面板：/plugins/dsh-connect/{status,checkin,checkin/<id>,settings,models,auth}
 *
 * 面板走 HTTP 扇出去聚合上面那些路由 —— 这条缝已经在线上验证过，见 panel.js 的头部注释。
 *
 * ## 偏好怎么到达 provider
 *
 * 面板偏好（含"国际版用最大上下文窗口"）只存在**插件条目自己的 `Config`** 里
 * （见下面的 `export const Config`）；子模块的 `Config` 宿主从不投影，而且
 * `apply(ctx, {})` 传的是空对象。所以这里显式把 `hubPreferences`（面板那段
 * `Config` 的活读写通道）注入需要它的子模块 —— 见下面 apply 里的第 0.6 步。
 *
 * ## 禁用模型怎么生效
 *
 * 面板把"要隐藏的模型"存在自己的设置段（`<provider id>/<模型 id>` 字符串数组）；
 * 这里在**渠道启动之前**把 {@link disabledModelsFor} 注入三个 provider，它们在构建模型
 * 列表时现读现用 —— 所以在面板里勾一下，模型选择器里立刻就没了。
 *
 * ## 池启用时「下拉只留合并模型」
 *
 * 另有一条独立的 picker 隐藏钩子（{@link pickerHiddenFor}）：池启用时把三个上游
 * 渠道的原生分组从会话模型选择器整体收起，只留 dsh-pool 的 30 个白名单合并模型。
 * 之所以另起一条而不复用 disabledModelsFor：trae/qoder 的 buildModels() 同时
 * 供「池路由候选」用，复用会让池启用时 route.models() 变空、转发断流。
 */

import { emitCatalogChange } from "./core/route-table.js";
import { injectOptional, optionalProvider } from "./shared/host.js";
import { optionalProviders } from "./providers/optional.js";
const [workbuddy, trae, qoder, pool, optional] = await Promise.all([
  optionalProvider(() => import("./providers/workbuddy/index.js")),
  optionalProvider(() => import("./providers/trae/index.js")),
  optionalProvider(() => import("./providers/qoder/index.js")),
  optionalProvider(() => import("./providers/pool/index.js")),
  optionalProviders,
]);
const poolProviders = Object.fromEntries(optional.map(({ kind, provider }) => [kind, provider]));
const { codearts, doubao, dumate, xiaohuanxiong, lingxi } = poolProviders;
import { refreshCustomModels } from "./providers/pool/custom-routes.js";
import { registerPanel, loopbackBaseStrict, disabledModelsFor, pickerHiddenFor, hubPreferences, HUB_SECTION } from "./panel.js";
import { initializeRegistry, readRegistry, resolveDshHome } from "./channel-registry.js";
import { runtimeCompatibility } from "./shared/compatibility.js";
import { configureDshHome } from "./shared/dsh-home.js";
import { acquireFetchRescue } from "./shared/net-rescue.js";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url));

/**
 * 跑一遍 Trae 凭据/目录导出脚本（等价于用户在终端手动跑 export-trae-plain.mjs）。
 *
 * 脚本纯本地：读 Trae 桌面端的 storage.json / state.vscdb（trae-vault.mjs 用
 * node:crypto 自包含解密），再写 ~/.dsh/trae-cn/models.json 与 connect-auth/trae.json。
 * Electron 下要用它自带的二进制 + ELECTRON_RUN_AS_NODE 才是 node 运行时。
 */
function runTraeExport() {
  return new Promise((resolve) => {
    const script = join(PACKAGE_DIR, "..", "scripts", "export-trae-plain.mjs");
    const env = { ...process.env, DSH_HOME: resolveDshHome() };
    if (process.versions?.electron !== undefined) env.ELECTRON_RUN_AS_NODE = "1";
    const child = spawn(process.execPath, [script], {
      shell: false,
      env,
      cwd: PACKAGE_DIR,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ ok: false, code: -1, output: (out + "\n" + err).slice(-1200), error: "导出超时（90 秒）" });
    }, 90000);
    timer?.unref?.();
    child.stdout?.on("data", (chunk) => { out = (out + chunk).slice(-16384); });
    child.stderr?.on("data", (chunk) => { err = (err + chunk).slice(-16384); });
    child.on("error", (error) => {
      finish({ ok: false, code: -1, output: String(error), error: String(error) });
    });
    child.on("close", (code) => {
      finish({ ok: code === 0, code, output: (out + "\n" + err).slice(-1200) });
    });
  }).catch(error => ({ ok: false, code: -1, error: "无法启动导出脚本：" + String(error) }));
}

/** cordis 插件名，必须与 cordis.patch.yml 里的 `- id:` 逐字一致。 */
export const name = "dsh-camel-pool";

/**
 * 本插件的配置 schema（= 面板偏好段）。
 *
 * ## 为什么必须导出它
 *
 * DSH 0.1.7-rc.2 把 `ctx.settings` 从 `SettingsProvider`（插件用
 * `register(ns, schema, {base})` **自建**一个设置命名空间）换成了 `SettingsForms`
 * ——**插件自己导出的 `Config` 就是那张设置表单**：`describe()` 按 profile 条目
 * 遍历，`entry.fiber.runtime.Config` 就是该条目的 schema，且只有带 `.volatile()`
 * 的字段算「可编辑」。
 *
 * 所以这里不导出 `Config`，就会：
 *   - `update('dsh-camel-pool', …)` → `No configurable plugin entry "dsh-camel-pool"`；
 *   - 设置页看不到本插件的卡片；
 *   - 面板的 `/settings`、`/models` 写入全 503。
 *
 * 命名空间（= profile 条目 id）就是 `name`（`dsh-camel-pool`），与
 * panel.js 的 `HUB_SETTINGS_NS` 逐字一致 —— 这两处必须同源，改一处即改两处。
 */
export const Config = HUB_SECTION;

/** 三个渠道都要注册模型 provider，所以硬依赖 `llm`。 */
export const inject = ["llm"];

/** 渠道清单：`[标签, 子模块]`。加载顺序即此顺序（互不依赖，只是日志顺序）。 */
const PROVIDERS = [
  ["workbuddy", workbuddy],
  ["trae", trae],
  ["qoder", qoder],
];

export function apply(ctx, config) {
  if (!ctx) return;
  // —— 0) 家目录注入（必须先于任何读盘模块）——
  // ux-v58：宿主解析出来的家目录在这里**显式注入**给 shared/dsh-home.js，
  // 之后日志、账本、登记表、qiniu/gemini key、burn-first 覆盖层全部读同一棵树。
  // 以前各模块自己「DSH_HOME 优先，否则 join(homedir(), '.dsh')」，宿主一旦用
  // --dsh-home 指到别处，就会出现「宿主写 A、插件读 B」而不报错的静默脑裂。
  try {
    configureDshHome(resolveDshHome());
  } catch (error) {
    ctx.logger?.warn?.("dsh-camel-pool: 无法确定配置目录，请设置 DSH_HOME 后重新加载", error);
    return;
  }
  try {
    initializeRegistry();
  } catch (error) {
    ctx.logger?.warn?.("dsh-camel-pool: 家目录不可写，请检查 DSH_HOME 和目录权限", error);
  }
  if (typeof ctx?.effect !== "function") {
    ctx?.logger?.warn?.("dsh-camel-pool: 宿主缺少生命周期服务 effect，已跳过挂载，请升级 dsh");
    return;
  }
  let canRegister = false;
  try { canRegister = typeof ctx.llm?.registerAdapter === "function"; }
  catch { /* 某些宿主读取未注册的服务会抛错，仍可挂载面板。 */ }
  if (!canRegister || pool.loadError) {
    ctx.logger?.warn?.("dsh-camel-pool: 模型适配器不可用，请检查 dsh 版本和宿主依赖。面板仍可使用", pool.loadError?.message);
  }
  if (!Config) ctx.logger?.warn?.("dsh-camel-pool: 设置表单不可用，使用已有配置或默认值");

  // —— 0.05) 全局 fetch 兜底（默认关闭）——
  // 插件自己的请求都直接调用 directFetch，本机代理抽风时不受影响，不需要接管全局 fetch。
  // 接管会连宿主和其他插件的请求一起改成「代理失败就直连」，因此只在显式设置
  // DSH_POOL_FETCH_RESCUE=1 时安装，供仍依赖旧行为的环境使用（见 shared/net-rescue.js）。
  try {
    if (process.env.DSH_POOL_FETCH_RESCUE === "1") {
      ctx.effect(() => {
        const rescue = acquireFetchRescue({ tag: "dsh-camel-pool" });
        if (rescue.installed) ctx.logger?.info?.("dsh-camel-pool: 已装 fetch 直连兜底");
        return rescue.release;
      });
    }
  } catch (error) {
    ctx.logger?.warn?.("dsh-camel-pool: fetch 直连兜底安装失败（渠道行为不变）", error);
  }

  // —— 0.1) 渠道注册表快照 ——
  // provider 拓扑（变体表、路由、provider id）在模块加载时已按注册表生成；
  // 这里只打一条日志，把"本次启动装载了哪些渠道"留在 dsh 日志里，方便核对
  // 面板即时视图（registryChannels）与 provider 实际拓扑的差异。
  const registry = readRegistry();
  ctx.logger?.info?.(
    `dsh-camel-pool: 注册表装载 ${registry.channels.length} 条渠道（${registry.explicit ? "显式" : "默认+孤儿收纳"}）：${registry.channels.map((entry) => entry.id).join(", ")}`,
  );

  // —— 0.5) 先注入"禁用模型"钩子 ——
  // 必须在渠道 apply 之前：它们在 apply 时就会构建首次模型列表。
  // codearts 是纯池内渠道（没有独立 provider 分组），但两条钩子照样要接：
  // 这样「禁用模型 / 禁用渠道」和「池启用时收起原生分组」对它和对老渠道是同一套规则。
  // gemini 已于 ux-v22 整组移出驼峰池（用户要求「把 gemini 的模型从驼峰模型里删去」），
  // 因此它不再进 HOOKED_PROVIDERS：providers/gemini 模块本身保留给脚本与历史快照用，
  // 但池里不再注册它的路由、不再出现在模型库。
  // doubao 与 codearts 同构：纯池内渠道，没有独立 provider 分组，但禁用模型 / 池启用
  // 收起原生分组这两条钩子要接，否则「禁用模型」对豆包不生效。
  const HOOKED_PROVIDERS = PROVIDERS.concat(Object.entries(poolProviders));
  for (const [label, mod] of HOOKED_PROVIDERS) {
    if (mod.loadError) continue;
    if (typeof mod.setExternalHidden !== "function") {
      ctx.logger?.warn?.(`dsh-connect: ${label} 子模块没有 setExternalHidden，禁用模型对它不生效`);
      continue;
    }
    try {
      mod.setExternalHidden(disabledModelsFor);
    } catch (error) {
      ctx.logger?.warn?.(`dsh-connect: ${label} 注入禁用模型钩子失败`, error);
    }
  }

  // —— 0.55) 再注入「picker 专用隐藏」钩子 ——
  // 池启用时把三个上游渠道的原生分组从会话模型选择器里整体收起，只留池里
  // 30 个白名单合并后的干净模型（同名跨渠道只一条、无倍率尾巴、无路由标注）。
  // 必须与 setExternalHidden 分开：后者进 route 候选，前者只进 listModels()，
  // 于是「下拉只显示合并模型」不会把转发用的渠道候选一起隐藏掉。
  for (const [label, mod] of HOOKED_PROVIDERS) {
    if (mod.loadError) continue;
    if (typeof mod.setPickerHidden !== "function") {
      ctx.logger?.warn?.("dsh-connect: " + label + " 子模块没有 setPickerHidden，池启用时该渠道仍会出现在选择器里");
      continue;
    }
    try {
      mod.setPickerHidden(pickerHiddenFor);
    } catch (error) {
      ctx.logger?.warn?.("dsh-connect: " + label + " 注入 picker 隐藏钩子失败", error);
    }
  }

  // —— 0.6) 再注入"面板偏好"读写通道 ——
  // 传给子模块的是 `hubPreferences` **对象本身**（不是它当前的字段值）：
  // 面板的 `write` 要等它自己的 `ctx.inject(["settings"])` 跑完才有值，必须现取。
  // 只有 workbuddy 认这个钩子（国际版的最大上下文窗口偏好）；其余子模块忽略。
  if (typeof workbuddy.setPreferences === "function") {
    try {
      workbuddy.setPreferences(hubPreferences);
    } catch (error) {
      ctx.logger?.warn?.("dsh-connect: 注入面板偏好钩子失败（国际版窗口档位偏好将取默认值）", error);
    }
  }

  // —— 1) 按 PROVIDERS 注册宿主侧渠道，Trae 可有多个实例 ——
  // 传给渠道的空 config 与宿主 options.config 独立（凭据走环境变量/文件，
  // 偏好走面板设置段 + 上面的 hubPreferences 钩子），传 {} 即取各自的内置默认值。
  const handles = new Map();
  let runtime, liveCtx;
  const modules = new Map(HOOKED_PROVIDERS);
  const started = new Set();
  function setupStatus() {
    const missing = [], desktop = {};
    for (const [kind, mod] of modules) {
      if (mod.loadError) missing.push(kind);
      try { if (mod.desktopAvailable) desktop[kind] = mod.desktopAvailable(); }
      catch { desktop[kind] = false; }
    }
    return {
      ...runtimeCompatibility(), llm: Boolean(liveCtx), schema: Boolean(Config),
      missing, desktop, running: false, ...runtime?.status(),
    };
  }

  async function activateChannel(id, op) {
    if (!liveCtx || !runtime) return "host";
    if (op === "builtin") return runtime.activate({ id, kind: id }, true);
    const entry = readRegistry().channels.find(item => item.id === id);
    if (!entry) return "missing";
    const { kind } = entry;
    const mod = modules.get(kind);
    if (mod?.loadError) return "dependency";
    if (!PROVIDERS.some(([label]) => label === kind)) return runtime.activate(entry, !op || (op === "refresh" && kind === "custom"));
    if (!started.has(id)) {
      const options = kind === "trae" ? {
        instanceId: id, displayName: entry.displayName,
        config: { credentialFile: join(resolveDshHome(), "connect-auth", id + ".json") },
      } : { onlyId: id };
      handles.set(id, mod.apply(liveCtx, options));
      started.add(id);
    }
    if (!op) {
      const handle = handles.get(id) ?? handles.get(kind);
      // Never re-export credentials from a desktop on a panel write.
      await handle?.forceRefresh?.(id);
    }
    return "registered";
  }
  // [trae2 2026-11-09] trae 多实例：按注册表逐实例 apply，每个实例拿自己的
  // instanceId / credentialFile / modelCatalogFile / displayName；handle 按**实例 id** 存。
  // 其余 kind 仍是单实例：整个 kind 只 apply 一次，handle 按 kind 存（历史行为不变）。
  const traeInstances = registry.channels.filter((entry) => entry.kind === "trae");
  const traeInstanceOptions = new Map(
    traeInstances.map((entry) => [entry.id, {
      instanceId: entry.id,
      displayName: entry.displayName,
      // 注意：providers/trae 的 apply 只在 options.config 里找 credentialFile /
      // modelCatalogFile（current = () => options.config ?? {}），平铺传进去会被忽略，
      // 于是 trae2 拿着默认凭据、默认目录跑成了「老号的第二份副本」。
      config: {
        credentialFile: join(resolveDshHome(), "connect-auth", `${entry.id}.json`),
        // ux-v29：trae2 不再用 trae-cn/models-<id>.json——导出脚本只写
        // trae-cn/models.json，旧路径永远不存在，trae2 只能读 5 条兜底模型，
        // 看起来就是「trae2 路由掉了 / 模型只剩几条」。同产品目录共用，账号
        // 靠各槽自己的 credentialFile 区分，目录与账号本来就是两回事。
      },
    }]),
  );
  function mountProviders(ctx) {
    liveCtx = ctx;
    ctx.effect(() => () => {
      if (liveCtx !== ctx) return;
      started.clear();
      handles.clear();
      liveCtx = runtime = undefined;
    });
    for (const [label, mod] of PROVIDERS) {
      const entries = registry.channels.filter((entry) => entry.kind === label);
      if (entries.length === 0) continue;
      if (mod.loadError) {
        ctx.logger?.warn?.(`dsh-camel-pool: 跳过未能加载的 ${label} 渠道`, mod.loadError.message);
        continue;
      }
      if (label === "trae") {
        for (const entry of entries) {
          try {
            if (typeof mod.apply !== "function") throw new Error("子模块没有导出 apply");
            handles.set(entry.id, mod.apply(ctx, traeInstanceOptions.get(entry.id) ?? {}));
            started.add(entry.id);
          } catch (error) {
            ctx.logger?.error?.(`dsh-connect: ${label}(${entry.id}) 渠道加载失败（其余渠道与面板不受影响）`, error);
          }
        }
        continue;
      }
      try {
        if (typeof mod.apply !== "function") throw new Error("子模块没有导出 apply");
        handles.set(label, mod.apply(ctx, {}));
        for (const entry of entries) started.add(entry.id);
      } catch (error) {
        ctx.logger?.error?.(`dsh-connect: ${label} 渠道加载失败（其余渠道与面板不受影响）`, error);
      }
    }

    // —— 1.5) 积分池（「驼峰」）——
    // 池按需读取注册表中的 route，在渠道之后注册便于按顺序核对启动日志。
    // 传 hubPreferences.read 作为偏好源：池每次请求都现读 poolVoucherFirst，
    // 面板一改立即生效（路由顺序是纯内存计算，不需要重启）。
    try {
      if (typeof pool.apply === "function") {
        pool.apply(ctx, { readPreferences: hubPreferences.read, loopbackBase: loopbackBaseStrict,
          onRuntime: handle => { runtime = handle; },
        });
      }
    } catch (error) {
      ctx.logger?.error?.("dsh-connect: 积分池挂载失败（各渠道仍可单独使用）", error);
    }
  }
  if (canRegister) mountProviders(ctx);
  else injectOptional(ctx, "llm", scope => {
    if (typeof scope.llm?.registerAdapter === "function") mountProviders(scope);
  });

  /**
   * 面板「更新模型」的渠道调度：
   * · trae    —— 先跑导出脚本重抓桌面端目录，再让 provider 立刻 reload；
   * · 其余    —— 直接强制重取（workbuddy 句柄按渠道实例 id 分派）。
   */
  const refreshChannel = async (channelId, { settingsApi } = {}) => {
    const entry = readRegistry().channels.find((item) => item.id === channelId);
    if (entry === undefined) return { ok: false, error: `未知渠道 ${channelId}` };
    const provider = { workbuddy, trae, qoder, ...poolProviders }[entry.kind];
    if (provider?.loadError) return { ok: false, error: "当前宿主无法加载该渠道，请检查 dsh 版本和依赖" };
    if (entry.kind === "trae") {
      // [trae2 2026-11-09] 首个实例（trae）保持历史行为：先跑导出脚本（快照跟随桌面端
      // 当前登录账号），再 forceRefresh。编号实例（trae2+）的凭据是独立快照文件，
      // 不跟随桌面端，直接 forceRefresh 即可。
      if (entry.id !== "trae") {
        const diff = await handles.get(entry.id)?.forceRefresh?.();
        return { ok: diff !== undefined, ...(diff ?? {}) };
      }
      const exported = await runTraeExport();
      if (!exported.ok) {
        return { ok: false, stage: "export", code: exported.code, output: exported.output, error: exported.error ?? "导出脚本失败" };
      }
      const diff = await handles.get("trae")?.forceRefresh?.();
      return { ok: true, exported: exported.output, ...(diff ?? {}) };
    }
    if (entry.kind === "workbuddy") {
      const diff = await (handles.get(channelId) ?? handles.get("workbuddy"))?.forceRefresh?.(channelId);
      return { ok: diff !== undefined, ...(diff ?? {}) };
    }
    if (entry.kind === "qoder") {
      const diff = await (handles.get(channelId) ?? handles.get("qoder"))?.forceRefresh?.(channelId);
      return { ok: diff !== undefined, ...(diff ?? {}) };
    }
    if (entry.kind === "codearts") {
      // 「更新模型」= 重拉上游目录；登录态由 /plugins/dsh-pool/codearts-oauth 管理。
      const diff = await codearts.refreshCodeartsModels();
      return { ok: diff.ok === true, ...diff };
    }
    if (entry.kind === "doubao") {
      // 豆包工作的模型表是内置清单（provider/doubao/index.js 的 DOUBAO_MODELS），
      // 不随上游漂移 —— 没有「刷新目录」这回事。但要顺手失效一次登录态缓存，
      // 让渠道页的探针重新去浏览器里问一次，避免用户刚扫码完还看到「未登录」。
      try {
        doubao.invalidateDoubaoSession?.();
      } catch { /* 忽略 */ }
      return { ok: true, note: "豆包工作的模型表为内置清单，无需刷新；已清登录态缓存" };
    }
    if (entry.kind === "dumate") {
      return dumate.refreshDumate();
    }
    if (entry.kind === "xiaohuanxiong") {
      const token = await xiaohuanxiong.readAccessToken(true);
      return {
        ok: token !== "",
        note: token !== "" ? "已刷新商汤小浣熊本地登录凭据" : "小浣熊未登录或凭据不可读",
      };
    }
    if (entry.kind === "custom") {
      // 自定义线路没有 provider 句柄，也没有桌面端可抓 —— 只能问上游 /models。
      // 拿不到不算故障：模型 id 本来就允许手填，文案里要说清楚。
      return refreshCustomModels(channelId, { ctx, settingsApi });
    }
    if (entry.kind === "lingxi") {
      // [lingxi 2026-12] 凭据是粘贴的 wps_sid：重读文件 + 重新登录一次灵犀 app-server。
      if (typeof lingxi.refreshLingxiCredential !== "function") return { ok: false, note: "灵犀模块不可用" };
      return lingxi.refreshLingxiCredential();
    }
    return { ok: false, error: `渠道类型 ${entry.kind} 暂不支持更新` };
  };

  // —— 2) 面板与聚合（渠道表 / 状态归一化 / 一键签到 / 偏好 / 禁用模型）——
  try {
    registerPanel(ctx, {
      // 先摊开 profile 里的配置，再压上我们自己的回调（避免被 config 里的同名键盖掉）。
      //
      // ⚠️ 这个展开是**有意为之且必须保留**：`config` 里标了 `.volatile()` 的字段是
      // **引用对象**（不是快照），展开后仍是同一个引用 —— panel.js 靠 `config.<字段>.get()`
      // 现读现值，从而免疫"写入 → profile patch 变更 → 本插件热重载"的窗口。
      // 千万不要改成 `structuredClone`/`JSON.parse(JSON.stringify(...))` 之类，
      // 那会把引用拍平成快照，偏好就会变成"改了不生效 / 重载后回退"。
      ...(config ?? {}),
      // 模型列表变了要让宿主重新问各 provider 要列表，否则模型选择器里还是旧的。
      // 与 workbuddy 改可见性时的做法一致：发一次 adapters-updated。
      onModelsChanged: () => {
        try {
          emitCatalogChange(ctx);
        } catch (error) {
          ctx.logger?.warn?.("dsh-connect: 广播模型列表更新失败（重启后生效）", error);
        }
      },
      // 面板「更新模型」：按渠道重抓目录（trae 先跑导出脚本），返回前后差异。
      refreshChannel,
      setupStatus, activateChannel,
      canBindBuiltin: id => runtime?.canBindBuiltin(id),
      removeChannel: id => runtime?.remove(id),
    });
  } catch (error) {
    ctx.logger?.warn?.("dsh-connect: 面板加载失败（各渠道不受影响）", error);
  }
}
