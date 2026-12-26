import { shimFreeCheck } from "../../shared/free-guard.js";
import { creditTime } from "../../shared/credit-expiry.js";
import { emitCatalogChange } from "../../core/route-table.js";
import { hostDisposer, injectOptional, resolveRetryPolicy, optionalService } from "../../shared/host.js";
import { singleFlight } from "../../state/single-flight.js";
/**
 * dsh-trae-connect —— 把 Trae 订阅里的模型接入 DeepSeek Harness。
 *
 * 契约速查（完整背景见 docs/IMPLEMENTATION-NOTES.md「Trae 渠道总览」）：
 *   · 在用的产品只有一个：**Trae CN IDE**（`product` = cn）。旧的独立客户端
 *     TRAE SOLO CN 已被厂商并进 IDE，`solo` 那条只留给**并入前导出的旧快照**继续跑。
 *     两条线共用同一端点与 appId，差异全收在 `TRAE_PRODUCTS` 一张表；
 *     重导快照（`export-trae-plain.mjs --app cn|solo`）即切换，30 秒巡检内生效，不用重启 DSH。
 *   · 推理走 agent 服务 `/api/agent/v3/llm_utils_chat` —— 不是
 *     `llm_raw_chat`（那是 BYOK 通道，外部调用必得 2001 record not found）。
 *     必需三样：`app_id`+`app_version_code`（产品级常量）、注册过的
 *     `function`（见 TRAE_FUNCTIONS）、`content` 为对象数组（字符串会被拒）。
 *   · 数据流：DSH ──OpenAI──▶ 回环 shim ──Trae SSE──▶ trae-api-cn.mchost.guru
 *     （shim 与 workbuddy 同构；上游非 OpenAI 形状，本模块逐事件翻译）。
 *   · 凭据：宿主脚本解密 Trae 客户端信封后写明文快照到
 *     `$DSH_HOME/trae{,-cn}/`，本模块只读快照，不碰 App 目录。
 *
 * @module dsh-trae-connect
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { dshHomeDir as resolveDshHome } from "../../shared/dsh-home.js";
import { abortOnClientDisconnect, briefMessage, hostIsLoopback, loopbackRequest, originIsLoopback, withLegacyImageBudget, writeJson } from "../../shared/http.js";
import { pollInterval, readBody, writeState as writeChannelState } from "../../shared/node.js";
import { hiddenMatcher } from "../../shared/hidden.js";
import { clearBreakers, notifyPoolRoutesChanged, parseRetryAfterMs, tryRegisterPoolRoute } from "../../shared/pool.js";
import { createDriverRoute } from "../../drivers/registry.js";
import { diffCatalog } from "../../shared/catalog-diff.js";
import { directFetch } from "../../shared/net-rescue.js";
import { createTraeKeepalive, credentialFromLogin, newDeviceId, slotIdentity, TRAE_CLIENT_IDS } from "./keepalive.js";
import { createCheckinDevices } from "./checkin-device.js";
import { createTraeLogin } from "./login.js";
import { DESKTOP_APP_DIRS, readDesktopSession, writeCredentialFile } from "./vault.js";

//#region 常量

/** Cordis 插件名。必须与 cordis.patch.yml 里的 `id` 一致。 */
export const name = "llm-trae";
/** 注册 provider 之前必须先拿到模型注册表。 */
export const inject = ["llm"];

/** DSH 里对用户展示的 provider id，也是模型选择器上那一组的名字。 */
const TRAE_PROVIDER = "trae";
const TRAE_DISPLAY_NAME = "Trae";

/** 控制类 POST 路由的请求体上限（只有一行 JSON，超了就是异常请求）。 */
const MAX_CONTROL_BODY_BYTES = 64 * 1024;

/** 推理网关。product.json 的 bootConfig.agent/hub/remote 全部指向它。 */
const DEFAULT_GATEWAY = "https://trae-api-cn.mchost.guru";
/** 账号/计费网关。凭据里的 `host` 就是它，签到与额度都打这里。 */
const DEFAULT_ACCOUNT_BASE = "https://api.trae.cn";
/**
 * 浏览器登录页所在域 —— **不是** api.trae.cn。
 *
 * Trae CN 的 product.json 里 `consoleHost` 是 https://www.trae.cn，客户端
 * `getAccountUrl().loginHost` 直接取自它；而 `/authorization` 这个页面只挂在
 * www 上，打 api.trae.cn 会回 404（body 只有 <center>TLB</center>）。
 * 交换令牌的 ExchangeToken 仍然打 api.trae.cn（见 {@link DEFAULT_ACCOUNT_BASE}）。
 */
const LOGIN_BASE = "https://www.trae.cn";
/** 产品级 App 身份（bootConfig.hub.appId / agent.appId）。两条接法共用同一个串。 */
const DEFAULT_APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8";

/**
 * 模型配置注册表 —— 倍率的**唯一权威来源**。
 *
 * 同一台网关（`trae-api-cn.mchost.guru`）下的 `/api/ide/v1/**` 命名空间，
 * 与推理同源，不需要额外主机常量。
 *
 * 三个请求头缺一不可，且行为都不直观（实测矩阵见 {@link createTraeRateClient}）：
 * `X-Ide-Token` 缺 → 401；`X-App-Id` 缺 → 只回 1.3 KB 空壳；
 * `X-Ide-Version-Code` 用小值 → **静默降级**成 6.5 KB 的不带 function_configs 的壳。
 */
const DETAIL_PARAM_PATH = "/api/ide/v1/batch_get_detail_param";

/**
 * 倍率刷新间隔。**与 30s 的凭据巡检解耦** —— 定价变动以小时计，
 * 而一次全量响应约 1.4 MB（约 96 次/天 = 130 MB/天），按凭据频率打会把上游打疼。
 */
const RATE_REFRESH_MS = 900000;
const MIN_RATE_REFRESH_MS = 60000;
const MAX_RATE_REFRESH_MS = 86400000;
/** 倍率请求超时：响应 1.4 MB，实测 0.4–27 s（上游会抖），别用默认的短超时。 */
const RATE_TIMEOUT_MS = 60000;
/**
 * 倍率注册表的**单次查询 function 数上限**。
 *
 * 实测（2026-10-07，Trae CN，同一份凭据）上游延迟对 `functions` 长度是**非线性**的：
 *   3 个 → 2.4 s   5 个 → 8.1 s   7 个 → 7.2 s   9 个 → 10.2 s
 *   12 个 → **60 s 超时**（不是慢，是整条请求被掐住）  17 个 → 同样超时
 * 所以按 9 个一批切开顺序查，一批失败只丢那一批的模型，不至于整列倍率消失。
 *
 * 两条接法的默认名单（现役 CN 3 个 / 冻结的 SOLO 11 个）走这条分别是 1 批和 2 批。
 * 留在 9 而不是调小，是为了兜住**用户自己在配置里写长 `rateFunctions`** 的情况 ——
 * 那是唯一能把名单撑到 12 个以上的入口，而它一旦撑过去，不分批就是整列倍率超时。
 */
const RATE_QUERY_CHUNK = 9;

/**
 * 积分与签到的两个上游端点。
 *
 * 两者都是 **POST**（`out/main.js` 里 `eb(path, "POST", ...)`），尽管 GET 也回 200 ——
 * 但只有 POST 是 App 自己用的那条路，所以照抄 POST。
 *
 * 返回形状：
 *   status → {code, message, enable, checked_in, did_checked_in, credits, extra_credits}
 *   claim  → {code, message}            // code === 0 即成功
 *   usage  → {usage_summary:{consumed_amount,total_amount,consumption_ratio}, ...}
 */
const CHECKIN_STATUS_PATH = "/trae/api/v2/ug/checkin_credits/status";
const CHECKIN_CLAIM_PATH = "/trae/api/v2/ug/checkin_credits/claim";
const ENTITLEMENT_USAGE_PATH = "/trae/api/v2/pay/ide_user_ent_usage";

/**
 * 请求体里的 `req_source`，**漏了它 claim 会回 9004**。
 *
 * App 侧（`out/main.js` 的 `eb()`）发的是 `{req_source: a}`，其中
 * `a = Pr(product) ? 2 : 1`；而 `Pr` 判定 `packageType ∈ {SOLO_CN, SOLO_I18N,
 * SOLO_CN_ENTERPRISE}`。本机 `product.json` 是 `packageType: "SOLO_CN"`，
 * 所以是 **2**（"work/lite" 产品线，与 `sendEvent` 里的 `product: "trae_work"` 一致）。
 *
 * 实测：不带这个字段时 status 仍回 200，但 claim 回
 * `9004 The submitted order parameters are incorrect` —— 只读接口不校验它，
 * 写接口校验。这种"只读能过、写入被拒"的差异很容易被误判成鉴权问题。
 */
const TRAE_REQ_SOURCE = 2;

/**
 * claim 的两个"设备门"业务码 —— 换一个当天没用过的 x-device-id 就能过。
 *
 * 9074「当前参与用户太多，请稍后再试」：看着像排队，实测是**发券资格层**按设备判的。
 *   同一个 token 换成当天没签过的设备号立刻 code 0 并 +100 到账；
 *   请求头、machineId、UA、Origin 全试过，都不是变量。
 * 9095「当前设备今日已经签到」：设备今天签过了，换号即过。
 *
 * 注意 code 0 **不等于**到账：同一个号当天第二次领，随便换什么设备号都回 code 0，
 * 但余额一分不涨 —— 账号级每人每天封顶 100。所以领完必须比余额，不能只看 code。
 */
const CHECKIN_DEVICE_GATE_CODES = new Set([9074, 9095]);

/** 浏览器侧读的那两个路由，与 client.js 里的字面量必须一致。 */
const TRAE_STATUS_ROUTE = "/plugins/dsh-trae-connect/status";
const TRAE_CHECKIN_ROUTE = "/plugins/dsh-trae-connect/checkin";

/**
 * 服务端为该 App 注册过的 function 名。在这个集合之外的任何名字都会被
 * `no function config found for appId=...` 拒绝（实测 86 个候选里只有这 9 个通过）。
 *
 * 前 7 个对应 Trae 的 agent 分组（与 state.vscdb 的 model_list_map 分组名一致），
 * 后 2 个是工具型 function。
 *
 * [产品变体] 这张表是 **TRAE SOLO CN 那条产品线**的白名单 —— 独立客户端已被厂商
 * 并进 IDE，所以它现在只服务并入前导出的旧快照（见 {@link TRAE_PRODUCTS} 的 `solo`）。
 * 现役的 Trae CN IDE 有自己的一套 function，在 {@link TRAE_PRODUCTS} 的 `cn.functions`
 * ——两条接法共用同一个 appId 与推理端点，但 function 名单、buildId、倍率注册表
 * 覆盖的模型各不相同，所以按产品分别持有，不再共用一张全局表。
 */
export const TRAE_FUNCTIONS = [
  "solo_work_lite",
  "solo_agent_lite",
  "solo_coder",
  "solo_work_remote",
  "solo_agent_remote",
  "solo_design_lite",
  "solo_design_remote",
  "multimodal",
  "refactor",
];

/**
 * 拿不到 models.json 时的兜底名单（SOLO 产品线）。
 *
 * 只放确定存在的 preset 模型；不在名单里的 id 照样能用（catalog 是建议性的），
 * 这里的作用只是让模型选择器在首次导出前不至于空着。
 *
 * ⚠️ 声明位置在 {@link TRAE_PRODUCTS} **之前**：那张变体表要引用它，
 * 而 `const` 在初始化前是不可见的（TDZ）——放后面会让整个模块加载就抛 ReferenceError。
 */
export const FALLBACK_TRAE_MODELS = [
  { id: "DeepSeek-V4-Flash-Official", name: "DeepSeek-V4-Flash 正式版", contextWindow: 200000, maxTokens: 32768, supportsImages: false },
  { id: "DeepSeek-V4-Pro-Official", name: "DeepSeek-V4-Pro 正式版", contextWindow: 200000, maxTokens: 32768, supportsImages: false },
  { id: "Doubao-Seed-Evolving", name: "Seed-Evolving", contextWindow: 256000, maxTokens: 32768, supportsImages: true },
  { id: "glm-5.3", name: "GLM-5.3", contextWindow: 200000, maxTokens: 32768, supportsImages: false },
  { id: "kimi-k3", name: "Kimi-K3", contextWindow: 200000, maxTokens: 32768, supportsImages: true },
  { id: "minimax-m3", name: "MiniMax-M3", contextWindow: 128000, maxTokens: 32768, supportsImages: true },
  { id: "qwen3.8-max", name: "Qwen3.8-Max", contextWindow: 200000, maxTokens: 32768, supportsImages: true },
];

/**
 * SOLO 产品线的默认 function（能力槽位）。
 *
 * ⚠️ **思考档位是按 (模型 × function) 配对下发的**，这是选它的唯一理由：
 *
 * | function | 支持档位的模型数 | 三档齐全 |
 * |---|---|---|
 * | `solo_agent_lite` / `solo_agent_remote` | 11 / 18 | 6 |
 * | `solo_work_lite`（旧默认） | **0 / 17** | 0 |
 * | 其余 5 个 | 0 | 0 |
 *
 * 实测（2026-10-06，同一账号）：`deepseek-v4.1-flash` 在 `solo_agent_lite` 下
 * 是 `{support_thinking:true, options:["light","high","extra_high"]}`，
 * 而在 `solo_work_lite` 下是 `{support_thinking:false}` —— 传任何档位都无效。
 *
 * 切换代价为零：`solo_work_lite` 的 17 个模型**全部**包含在 `solo_agent_lite`
 * 的 18 个里（还多一个 Seed-Code），不会丢模型。
 */
const DEFAULT_FUNCTION = "solo_agent_lite";

/**
 * Trae CN IDE 的三个能力槽位：`model_list_map` 的分组名 = 可推理 function =
 * 倍率注册表的查询键，三个身份在这一侧是同名的同一批字符串。
 *
 * 所以只写一次：`functions` / `rateFunctions` / `catalogGroups` 都从这里展开。
 * 分头维护的话，「快照里带了哪几个分组」和「请求发哪个槽位」就会漂移，
 * 而漂移的表现是静默丢档位（见 {@link TRAE_PRODUCTS} 里 `cn.functions` 的注释）。
 */
const TRAE_CN_SLOTS = ["solo_agent", "chat_v3", "builder_v3"];

/**
 * Trae 的产品变体表 —— 「同一个渠道，两种接法」的唯一事实源。
 *
 * ## 现役产品只有一个
 *
 * 2026-10-11 本机实测：卸载表里只剩 `TRAE CN 3.4.2` 一条，旧的独立可执行文件
 * 这个文件已经不存在，而残留的那份 `product.json` 与 Trae CN 的 `commit` / `buildId`
 * **逐字节相同** —— 即 **TRAE SOLO CN 作为独立客户端被并进了 Trae CN IDE**，
 * SOLO 变成 IDE 里的一个模式，不再是单独安装、单独登录的 App。
 * 所以 `cn` 是唯一的现役条目，`solo` 留着只服务两种存量场景：
 *
 *   1. 并入前导出的那份旧快照（`$DSH_HOME/trae/`）要继续能跑，不必重导；
 *   2. 尚未迁移的机器上独立客户端还在，仍能 `--app solo` 导出。
 *
 * 新用户一律 `--app cn`：IDE 里看到的那排模型就是全部，SOLO 的旧分组不再往外暴露
 * （理由见下面 `cn.functions` 的注释）。
 *
 * ## 为什么要做成表而不是分叉两份代码
 *
 * 两条产品在**协议层几乎同构**：同一个推理端点 `/api/agent/v3/llm_utils_chat`、
 * 同一个 `appId`、同一个账号网关、同一套 byteCrypto 信封。差别集中在**数据**上，
 * 而且每组都是实测出来的硬事实，不能猜：
 *
 * | 维度 | `cn`（Trae CN IDE，现役） | `solo`（TRAE SOLO CN，已并入 IDE） |
 * |---|---|---|
 * | `packageType` | `TRAE_CN` → `req_source=1` | `SOLO_CN` → `req_source=2` |
 * | `buildId`（= 倍率接口的 `X-Ide-Version-Code`） | 1238630385922 | 1227681842690 |
 * | 数据根目录（宿主） | `%APPDATA%\Trae CN` | `%APPDATA%\TRAE SOLO CN` |
 * | 有效 function 集 | `solo_agent` / `chat_v3` / `builder_v3` | {@link TRAE_FUNCTIONS} |
 * | 模型目录快照 | `$DSH_HOME/trae-cn/models.json` | `$DSH_HOME/trae/models.json` |
 *
 * 实测（2026-10-07 两份凭据对照，2026-10-11 合并后复算，同一账号、同一 deviceId）：
 * - **两份 token 是独立的**（`iCubeAuthInfo://icube.cloudide` 各存各的，
 *   到期时间也不同）。所以「换产品」= 换一份导出的快照，不是换个头。
 * - **Trae CN 的账号能打通 SOLO 的 function**（`solo_agent_lite` 等实测可用），
 *   但反过来不行 —— SOLO 的 `model_list_map` 里没有 CN 独占的
 *   `glm-5.3-flash` / `glm-5.3-flashx` / `kimi-k2.8-preview` / `qwen3.8-flash`。
 *   这正是「CN 模型更多更全」的技术成因，也是这次要切过去的原因。
 * - `builder` 在 CN 下报 `4001 param is invalid`、`chat` 报 `4023 model is unknown`
 *   ——它们只出现在**倍率注册表**里，不是可推理的 function，所以别放进 functions。
 *
 * ## 怎么选
 *
 * 由**凭据快照**里的 `product` 字段决定（`export-trae-plain.mjs --app cn|solo` 写进去）。
 * 老快照没有这个字段 → 由 buildId / `packageType` 嗅探认成 `solo`（见 {@link resolveProduct}），
 * 与升级前行为逐字相同：认不出来的快照只可能出自 SOLO 还独立发行的年代，判成 CN 会把
 * `req_source` 和 function 白名单一起换错，而且只在上游换来指不到根因的 4001。
 * 这样「切换」只是重跑一次导出脚本（30 秒巡检内生效，不用重启 DSH）。
 */
export const TRAE_PRODUCTS = {
  cn: {
    id: "cn",
    /** 面板与状态文档里显示的产品名。 */
    label: "Trae CN（IDE）",
    /** 宿主数据根目录名（Windows 在 %APPDATA%、macOS 在 ~/Library/Application Support）。 */
    appDir: "Trae CN",
    packageType: "TRAE_CN",
    /** 账号网关写接口（签到 claim）的 `req_source`。由 packageType 决定，填错只会被 9004 拒。 */
    reqSource: 1,
    /**
     * product.json 的 buildId —— 倍率接口的筛选键，用错值不报错、只回空壳。
     *
     * ⚠️ 这**不是**必须与宿主相符的常量：运行时取值优先级是
     * `配置 ?? 快照 ?? 这里`，厂商升级后快照里的新值本来就赢，这里只是快照没带
     * `appVersionCode` 时的兜底。2026-10-11 按本机 `TRAE CN 3.4.2` 更新
     * （旧值 1232067209986 打同一个倍率接口返回逐字节相同，所以旧值也不会空壳，
     * 但兜底值理应当前版本）。
     */
    appVersionCode: 1269683551234,
    appVersion: "3.4.33",
    /**
     * 默认 function：CN 的 Agent 智能体槽位。
     *
     * 选它的理由与 SOLO 选 `solo_agent_lite` 同一条：**档位与上下文窗口是按
     * (模型 × function) 配对下发的**。实测 CN 的 `solo_agent` 分组里 14/18 个模型
     * 带 `support_thinking`，其中 11 个三档齐全（light/high/extra_high），
     * 且每个模型都带 `{dev, max}` 双窗口（Max 模式可扩到 1M）。
     */
    defaultFunction: "solo_agent",
    /**
     * IDE 模型表（`model_list_map`）里的三个分组，也是本产品**全部的**槽位名。
     *
     * 目录只从这三组收模型、倍率只查这三个名字、`@<槽位>` 后缀的白名单也只放这
     * 三个，所以写成一份常量 —— 分头维护必然漂移。
     *
     * 为什么不再带上 SOLO 那 4 个槽位名（`solo_agent_lite` / `solo_work_lite` /
     * `solo_agent_remote` / `solo_work_remote`）和工具型的 `multimodal` / `refactor`，
     * 两条实测依据（2026-10-11，同一份 CN 凭据）：
     *
     * | 倍率查询集 | 耗时 | 目录模型的倍率覆盖 |
     * |---|---|---|
     * | 就这三个分组名 | 250 ms | **24 / 24** |
     * | 上面 4 个 + `assistant` / `builder`（共 11 个） | 962 ms | 24 / 24，一条没多 |
     *
     * 逐个查还算过边际贡献：`solo_agent` 21 条、`builder_v3` 补最后 3 条，SOLO 那
     * 4 个各自覆盖 19~20 条但**边际新增 0**，`multimodal` / `refactor` 直接 0。
     * 多出来的 12 条倍率属于 `refactor_scoper` / `file_search_agent` / `sagitta`
     * 这类内部流水线模型，一个都不在目录里；而同一模型跨 function 的取值实测一致
     * （0 处冲突），所以多查纯粹是多一次上游往返。
     *
     * ⚠️ 从**推理**白名单里去掉它们还有更硬的一条：档位与上下文窗口是按
     * (模型 × 分组) 下发的，而快照只带这三组的数据。真用 `@solo_work_lite` 去请求，
     * `reasoningByGroup` 与 `contextWindowByGroup` 都查不到这个键 → 思考档位静默
     * 失效、窗口退回兜底值，正是最难排查的那类静默降级。
     * （SOLO 那几个名字在 CN 凭据下**确实还能推理**，只是对我们的目录毫无意义。）
     */
    functions: [...TRAE_CN_SLOTS],
    /** 倍率注册表的查询键，见 {@link TRAE_CN_SLOTS} 上面那张覆盖表。 */
    rateFunctions: [...TRAE_CN_SLOTS],
    /**
     * 导出模型目录时读取的分组（= {@link TRAE_CN_SLOTS}）。
     *
     * 只从这几个分组收模型，`code_reviewer` / `code_review_summary` / `refactor` 里的
     * `refactor_scoper`、`code-review-judge` 这类**内部流水线小模型**就不会污染
     * DSH 的模型选择器。`scripts/export-trae-plain.mjs` 的 `APPS.cn.catalogGroups`
     * 是这份名单在宿主侧的镜像，两边要一起改。
     */
    catalogGroups: [...TRAE_CN_SLOTS],
    /** 读不到 models.json 时的兜底名单（CN 侧确定存在的 preset）。 */
    fallbackModels: [
      { id: "glm-5.3", name: "GLM-5.3", contextWindow: 1000000, maxTokens: 32768, supportsImages: false },
      { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", contextWindow: 1000000, maxTokens: 32768, supportsImages: true },
      { id: "kimi-k3", name: "Kimi-K3", contextWindow: 1000000, maxTokens: 32768, supportsImages: true },
      { id: "qwen3.8-max", name: "Qwen3.8-Max", contextWindow: 1000000, maxTokens: 32768, supportsImages: true },
      { id: "Doubao-Seed-2.1-Pro", name: "Doubao-Seed-2.1-Pro", contextWindow: 1000000, maxTokens: 32768, supportsImages: true },
    ],
    /** 模型目录快照的默认落点（$DSH_HOME 下）。 */
    catalogSubdir: "trae-cn",
  },
  solo: {
    id: "solo",
    label: "TRAE SOLO CN（已并入 Trae CN IDE）",
    appDir: "TRAE SOLO CN",
    packageType: "SOLO_CN",
    /** 与插件历史常量逐字相同（SOLO_* 产品线 = 2）。 */
    reqSource: TRAE_REQ_SOURCE,
    /** 独立客户端 `product.json` 的 buildId，逐字保留 —— 老快照就靠它被嗅探认出来。 */
    appVersionCode: 1227681842690,
    appVersion: "0.1.66",
    defaultFunction: DEFAULT_FUNCTION,
    /**
     * 整条产品线**逐字冻结**：白名单、倍率查询集、目录分组、兜底名单、目录子目录
     * 全部保持并入前的值。这里不是"还没清理"，而是刻意不动 ——
     * 手里拿着 SOLO 快照的人没有重导的机会（独立客户端已经装不回来了），
     * 任何一项跟着 CN 改都会让他们在某次重启之后突然掉模型、掉倍率、掉档位。
     */
    functions: [...TRAE_FUNCTIONS],
    /** 历史查询集（9 个可推理名 + 只在注册表里出现的 `assistant` / `builder`）。 */
    rateFunctions: [...TRAE_FUNCTIONS, "assistant", "builder"],
    catalogGroups: ["solo_agent_lite", "solo_coder", "solo_work_lite", "solo_agent_remote", "solo_work_remote", "solo_design_lite", "solo_design_remote"],
    fallbackModels: [...FALLBACK_TRAE_MODELS],
    /** 历史路径，逐字保留 —— 已有的 SOLO 快照不用重导也能继续跑。 */
    catalogSubdir: "trae",
  },
};

/**
 * 手上没有任何凭据可依据时，按哪个产品接线（目录路径、槽位、状态标签的兜底）。
 *
 * 2026-10-11 从 `solo` 翻成 `cn`：独立客户端 TRAE SOLO CN 已被并进 Trae CN IDE，
 * 新装的人只会装 IDE，`export-trae-plain.mjs` 的默认也是 `--app cn`。
 * 继续兜到 SOLO 会让一个还没登录过的新渠道在面板上自称「已并入的旧产品」。
 *
 * ⚠️ 这次翻转**碰不到任何存量快照**：老快照一定带 `appVersionCode`（v1 就有），
 * 由 {@link resolveProduct} 的嗅探显式认成 solo，不再靠这条兜底猜。
 */
export const TRAE_DEFAULT_PRODUCT = "cn";

/**
 * 思考档位映射：Trae 线上值 → pi-ai 的档位键。
 *
 * Trae 只有三个值（服务端下发的 `options` 与客户端常量表里都只出现它们）：
 *   `light` → 轻、`high` → 高、`extra_high` → 极高
 * 依次对应 pi-ai 的 `low` / `high` / `xhigh`。
 *
 * ⚠️ 不能照搬 Qoder/WorkBuddy 的 `low/medium/high/xhigh/max`：Trae 对不认识的
 * 值会**静默忽略**（实测乱填同样返回 200），错值不报错、只会让人误判"档位无效"。
 *
 * 这张表是**唯一事实来源**，声明（正向）与请求（反向）都从这里取，
 * 免得两处各写一份而漂移。
 */
const TRAE_EFFORT_TO_LEVEL = {
  light: "low",
  high: "high",
  extra_high: "xhigh",
};
/** 反向查表：pi-ai 档位键 → Trae 线上值。 */
const LEVEL_TO_TRAE_EFFORT = new Map(
  Object.entries(TRAE_EFFORT_TO_LEVEL).map(([wire, level]) => [level, wire]),
);

/** 流式请求在两次数据之间允许的最长静默。 */
const TRAE_STREAM_IDLE_TIMEOUT_MS = 300000;

/** pi-ai 模型描述里要显式写 0，否则计费面板会按未知价格处理。 */
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const REQUEST_IMAGE_BUDGETS = {
  maxRequestImageBytes: 20971520,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
  // 缺 requestImageBudgetCount 时宿主会把单图硬上限算成 NaN，带图请求全部以
  // `Image request maxImageBytes must be a positive integer.` 失败；maxImageBytes 才是
  // 解析后 profile 读取的字段名。
  requestImageBudgetCount: 20,
  maxImageBytes: 1048576,
};

/**
 * pi-ai 的 auth 平面在本插件里必须是惰性的：认证只走 shim 的共享密钥，
 * 由 `resolveApiKey` 每个请求现取，pi-ai 自己不该凭空造一份凭据出来。
 */
const INERT_AUTH = {
  credentials: {
    async read() {},
    async list() { return []; },
    async modify() { throw new Error("dsh-trae-connect: the trae route has no pi-ai credential lifecycle"); },
    async delete() {},
  },
  authContext: {
    async env() {},
  },
};

//#endregion
//#region 配置

/**
 * ⚠️ **本模块不导出 `Config`，也不接受用户配置**（2026-10-08 收口）。
 *
 * ## 为什么
 *
 * 三合一时（见 lib/index.js 头注释）各渠道被有意收编为**内部子模块**：
 * `lib/index.js` 以 `apply(ctx, {})` 手动调起 —— 第二个参数恒为空对象，
 * 这里导出的 `Config` 对宿主**不可见**（宿主只认 bundle 入口
 * `lib/index.js` 的 `Config`，即面板那段 HUB_SECTION）。
 *
 * 保留 schema 的后果是**双重误导**：
 *   - 读者会以为这些键可以设；
 *   - 注释里"设为 false 退回纯聊天"之类的承诺实际不成立 —— 逃生阀不存在。
 *
 * 因此 20 个键（含默认值语义）从 schema 撤下，代码内的读取点保持
 * `config?.x` / `current().x` 原样：config 恒空时自然落到内置默认，
 * **运行时行为与收口前逐字节一致**（有 17 个确定性探针钉着）。
 *
 * ## 这里保留的一段防回归知识
 *
 * schemastery 没有 `z.enum()`：可选值必须用 `z.union([z.const(...), …])` 表达。
 * 写成 `z.enum` 会在模块求值阶段抛 TypeError，整个插件（含 workbuddy /
 * qoder 两个渠道）一起加载失败 —— 见 probes/verify-provider-config-schema.mjs。
 * 将来若把某个键重新接成可配置项，仍然要守这条。
 *
 * @param {Record<string, never>} _config 恒为 `{}`（由 lib/index.js 传入）
 */

// schemastery 没有 z.enum()：可选值用 z.union([z.const(...), ...]) 表达。
// 写成 z.enum 会在模块求值阶段抛 TypeError，整个插件（含 workbuddy /
// qoder 两个渠道）一起加载失败 —— 见 probes/verify-provider-config-schema.mjs。

/**
 * 解析路径默认值 —— 必须在 DSH_HOME 可用之后才能求值。
 *
 * [2026-09-25] 认证统一收进 `$DSH_HOME/connect-auth/`：迁移或多端部署时只需搬这一个目录，
 * 不必再逐渠道记路径。旧位置 `$DSH_HOME/trae/credential.json` 仍可通过
 * `credentialFile` 配置项指回（导出脚本为 `scripts/export-trae-plain.mjs`）。
 */
function defaultCredentialPath() {
  return join(resolveDshHome(), "connect-auth", "trae.json");
}
/**
 * 模型目录缓存 —— 这不是凭据，留在 `$DSH_HOME` 下，但**按产品分目录**。
 *
 * SOLO 用历史路径 `$DSH_HOME/trae/models.json`（逐字不变，已有的快照不用重导），
 * Trae CN 用 `$DSH_HOME/trae-cn/models.json`。两份目录的分组名、上下文窗口、档位
 * 都是各产品自己的数据，混用会把 CN 的 1M 窗口配到 SOLO 的 function 名上。
 */
function defaultCatalogPath(product) {
  return join(resolveDshHome(), (product ?? TRAE_PRODUCTS[TRAE_DEFAULT_PRODUCT]).catalogSubdir, "models.json");
}

/**
 * 这条凭据属于哪个产品。优先级：**配置强制** > **快照声明** > **嗅探** > 现役产品兜底。
 *
 * 为什么以快照为主、配置只做覆盖：token 是**从哪个 App 导出来**的就属于那个产品，
 * 用配置把一份 SOLO 的 token 硬说成 CN，只会在上游换来 4001/4023 这种指不到根因的错。
 * 反过来（快照是 CN、配置覆盖成 SOLO）是能跑的 —— CN 账号实测能吃 SOLO 的 function，
 * 但那样做只会少模型，所以真需要时才有意义。
 *
 * 两条嗅探（`packageType` / `appVersionCode`）是**双向**的，认不出的才落到兜底。
 * 之所以敢双向：老快照（`formatVersion` 1）虽然不带 `product` 字段，但一定带
 * `appVersionCode`，而 SOLO 那个值在 {@link TRAE_PRODUCTS} 里逐字留着，
 * 所以存量 SOLO 用户永远走嗅探命中，不依赖兜底 —— 兜底才敢在 2026-10-11
 * 从 solo 翻成 cn（{@link TRAE_DEFAULT_PRODUCT}）。
 */
export function resolveProduct(config, doc) {
  const forced = typeof config?.product === "string" ? config.product : "";
  if (forced === "cn" || forced === "solo") return TRAE_PRODUCTS[forced];
  const declared = typeof doc?.product === "string" ? doc.product.trim() : "";
  if (declared === "cn" || declared === "solo") return TRAE_PRODUCTS[declared];
  const pkg = typeof doc?.packageType === "string" ? doc.packageType.trim().toUpperCase() : "";
  if (pkg === "TRAE_CN" || pkg === "TRAE" || pkg === "TRAE_I18N") return TRAE_PRODUCTS.cn;
  if (pkg.startsWith("SOLO_")) return TRAE_PRODUCTS.solo;
  const code = doc?.appVersionCode;
  if (Number.isFinite(code)) {
    // 先认 SOLO 的 buildId：它是"老快照"唯一的识别特征（见上面那段）。
    if (code === TRAE_PRODUCTS.solo.appVersionCode) return TRAE_PRODUCTS.solo;
    if (code === TRAE_PRODUCTS.cn.appVersionCode) return TRAE_PRODUCTS.cn;
  }
  return TRAE_PRODUCTS[TRAE_DEFAULT_PRODUCT];
}

//#endregion
//#region 凭据与目录

/** 读 JSON 文件；不存在或格式坏都返回 undefined，绝不抛。 */
function readJsonFile(path) {
  if (typeof path !== "string" || path.length === 0 || !existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 当前生效的产品变体 —— **不校验 token 有效性**的轻量判定。
 *
 * `store.resolve()` 那份是「带过期校验、失败就抛」的正式路径；这里要的是另一种东西：
 * 目录（models.json 该读哪个目录）、倍率（该查哪些 function）、状态页（该显示哪个产品名）
 * 这三处都需要「现在按哪个产品接线」，但**都不能因为 token 过期就没答案** ——
 * 未登录时面板仍要显示「这是什么渠道、模型目录空不空」。
 *
 * 所以这里只读文件、不判过期；`resolve()` 那边每次也调同一个 {@link resolveProduct}，
 * 两处判定同源，不会出现「目录读 CN、请求发 SOLO」的分裂。
 */
const activeProductCache = { file: "", mtimeMs: -1, size: -1, doc: undefined };
function readCachedProductDoc(file) {
  try {
    const st = statSync(file);
    if (activeProductCache.file === file && activeProductCache.mtimeMs === st.mtimeMs && activeProductCache.size === st.size) {
      return activeProductCache.doc;
    }
    const doc = readJsonFile(file);
    activeProductCache.file = file;
    activeProductCache.mtimeMs = st.mtimeMs;
    activeProductCache.size = st.size;
    activeProductCache.doc = doc;
    return doc;
  } catch {
    return readJsonFile(file);
  }
}

export function activeProduct(config) {
  const cfg = typeof config === "function" ? config() ?? {} : config ?? {};
  return resolveProduct(cfg, readCachedProductDoc(cfg.credentialFile || defaultCredentialPath()));
}

/** JWT payload（不验签，只用来读 exp 做提前预警）。 */
function jwtExpirySeconds(token) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return typeof payload?.exp === "number" ? payload.exp : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 凭据读取器。每次 `resolve()` 都重新读盘 —— 宿主侧重新导出快照后无需重启 DSH
 * 即可生效，这与 WorkBuddy 那条路一致。
 */
export function createCredentialStore(options) {
  const { config, logger } = options;
  let lastWarn = 0;
  return {
    path: () => config().credentialFile || defaultCredentialPath(),
    async resolve() {
      const doc = readJsonFile(this.path());
      if (doc === undefined || typeof doc.token !== "string" || doc.token.length === 0) {
        throw new Error(`未登录：读不到 Trae 凭据快照（${this.path()}）。先在宿主机跑 scripts/export-trae-plain.mjs。`);
      }
      const exp = jwtExpirySeconds(doc.token);
      if (exp !== undefined && exp * 1000 < Date.now()) {
        const now = Date.now();
        if (now - lastWarn > 3600000) {
          lastWarn = now;
          logger?.warn?.(`dsh-trae-connect: Trae token 已于 ${new Date(exp * 1000).toISOString()} 过期，请在 Trae 重新登录后重跑 export-trae-plain.mjs`);
        }
        throw new Error("Trae token 已过期；请在 Trae 桌面端重新登录后重跑 scripts/export-trae-plain.mjs。");
      }
      /** 先定产品，后面每个字段都从它取默认值（避免半 CN 半 SOLO 的组合）。 */
      const product = resolveProduct(config(), doc);
      return {
        token: doc.token,
        userId: typeof doc.userId === "string" ? doc.userId : "",
        /** 展示用账号名（Trae 的 `account.username`，形如 `用户7381384633`）。 */
        account: typeof doc.account?.username === "string" ? doc.account.username : "",
        gateway: config().gateway || doc.gateway || DEFAULT_GATEWAY,
        /** 签到与额度打的是账号网关，与推理网关不同。 */
        accountBase: config().accountBase || doc.host || DEFAULT_ACCOUNT_BASE,
        appId: config().appId || doc.appId || DEFAULT_APP_ID,
        /**
         * **产品变体**（cn / solo）—— 一次读盘只判一次，随凭据一起往外传，
         * 让 function 白名单、`req_source`、目录路径、状态标签都用同一个判定结果，
         * 免得出现「模型目录按 CN 读、签到按 SOLO 发」这种自相矛盾的请求。
         */
        product: resolveProduct(config(), doc),
        appVersionCode: config().appVersionCode ?? doc.appVersionCode ?? product.appVersionCode,
        /**
         * 设备号，**写接口必需**（签到 claim 缺它会回 9004）。
         * 由 export-trae-plain.mjs 从 storage.json 的 `iCubeAuthInfo://icube-dc:<id>` 键取出。
         * 缺了不阻止插件启动 —— 只读功能（模型、额度、签到状态）都还能用。
         */
        deviceId: typeof doc.deviceId === "string" ? doc.deviceId : "",
        /** ISO 串（导出脚本从 JWT 的 exp 取），供界面显示有效期。 */
        expiresAt: typeof doc.expiredAt === "string" ? doc.expiredAt : undefined,
      };
    },
    async current() {
      try {
        return await this.resolve();
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * 模型目录 = **快照（名单与上下文窗口）** ＋ **实时倍率层**。
 *
 * 两层的来源与生命周期完全不同，所以这里显式分开：
 *
 * 1. **名单层**：`models.json` 快照（`export-trae-plain.mjs` 从 state.vscdb 导出）。
 *    它决定"有哪些模型、上下文多大"——这些值随 App 版本变，但变化很慢，
 *    而且是**必须**由宿主导出的（容器看不到 macOS 的 state.vscdb）。
 * 2. **倍率层**：运行时打 `POST /api/ide/v1/batch_get_detail_param` 现取，
 *    见 {@link createTraeRateClient}。倍率是**定价**，随促销/活动变，不该固化进文件。
 *
 * 叠加规则：live 值优先；拿不到（未启用/首次未回/该模型不在上游清单里）时，
 * 退回快照自带的 rate —— 老版本导出脚本写的离线倍率因此仍然是可用的兜底，
 * 不会因为一次网络抖就把整个倍率列清空。
 *
 * ⚠️ 重建对象时**必须显式透传 rate 三兄弟**。catalog 是按白名单字段重建的，
 * 早先只取 id/name/contextWindow/maxTokens/supportsImages 五项，rate 就算在
 * 上游/快照里存在也会在这里被静默丢掉 —— 表现就是"trae 永远没有倍率"，
 * 而且没有任何报错。这类"重建时漏字段"的 bug 只能靠逐层比对发现。
 */
/**
 * 从 Trae `ide_user_ent_usage` 响应推断当前账号的身份集合（对应 `identity_list` 编码）。
 *
 * 实测（2026-12-07）：
 *   · 免费号：`user_entitlement_pack_list` 只有 `product_type === 0`（`display_desc: "免费"`）
 *     与 `product_type === 2`（积分礼包/签到），返回 `[0]`；
 *   · 试用中（`trial_status.is_in_trial === true`）或存在无法识别档位的有效付费订阅：返回 `null`（放行全部）；
 *   · 有效付费订阅：按 `display_desc` / `group_name` 映射对应身份码并保留 `0`；
 *   · 列表缺失/空：返回 `undefined`（未知，不过滤）。
 */
export function detectTraeUserIdentities(doc, now = Date.now()) {
  const packs = doc?.user_entitlement_pack_list;
  if (!Array.isArray(packs) || packs.length === 0) return undefined;
  if (doc?.trial_status?.is_in_trial === true) return null;

  const isActivePack = (p, b) => {
    if (b?.ent_status !== 0 && b?.ent_status !== undefined) return false;
    const exp = Number(p?.expire_time ?? b?.end_time);
    if (Number.isFinite(exp) && exp > 0 && exp * 1000 <= now) return false;
    return true;
  };
  const isFreeSub = (p, b) => {
    if (b?.product_type === 0) return true;
    if (String(b?.entitlement_id ?? "").startsWith("free_")) return true;
    if (String(p?.display_desc ?? "").trim() === "免费") return true;
    return false;
  };

  let sawFreeSub = false;
  let sawPaidSub = false;
  const paidIds = new Set([0]);
  let unrecognizedPaid = false;

  for (const p of packs) {
    if (!p || typeof p !== "object") continue;
    const b = p.entitlement_base_info ?? {};
    const hasSubExtra = Boolean(b.product_extra?.subscription_extra);
    const isSubPack = hasSubExtra || b.product_type === 0 || b.product_type === 1;
    if (!isSubPack) continue;
    if (!isActivePack(p, b)) continue;

    if (isFreeSub(p, b)) {
      sawFreeSub = true;
      continue;
    }
    sawPaidSub = true;
    const label = `${String(p.display_desc ?? "")} ${String(p.group_name ?? "")}`.toLowerCase();
    let matched = false;
    if (/express/u.test(label)) { paidIds.add(100); matched = true; }
    if (/ultra/u.test(label)) { paidIds.add(3); matched = true; }
    if (/pro\s*\+/u.test(label)) { paidIds.add(2); matched = true; }
    else if (/\bpro\b/u.test(label)) { paidIds.add(1); matched = true; }
    if (/\blite\b/u.test(label)) { paidIds.add(5); matched = true; }
    if (!matched) unrecognizedPaid = true;
  }

  if (sawPaidSub) {
    if (unrecognizedPaid) return null;
    return [...paidIds].sort((a, b) => a - b);
  }
  if (sawFreeSub) return [0];
  return undefined;
}

export function isModelAccessibleForIdentities(identityList, userIdentities) {
  if (!Array.isArray(userIdentities)) return true;
  if (!Array.isArray(identityList) || identityList.length === 0) return true;
  return identityList.some((id) => userIdentities.includes(id));
}

function normalizeUserIdentities(value) {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.filter((n) => typeof n === "number" && Number.isFinite(n)))].sort((a, b) => a - b);
}

function identitiesEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function createCatalog(options) {
  const { config } = options;
  /** 当前产品（cn / solo）——兜底名单与默认目录路径都跟着它走。 */
  const product = () => activeProduct(config);
  /** 名单层：文件/兜底名单解析出来的条目（含文件自带的离线 rate，作兜底）。 */
  let base = [...product().fallbackModels];
  /** 倍率层：`id → {rate, rateDiscount, rateActivity, identityList}`，来自上游注册表。 */
  let rates = new Map();
  let ratesSource = "none";
  let ratesFetchedAt = 0;
  let ratesError;
  let userIdentities = undefined;
  let lockedModels = [];
  let models = [...product().fallbackModels];
  let source = "fallback";

  /** 把两层合成对外可见的模型列表。任何一层变化后都要调用。 */
  const rebuild = () => {
    const nextModels = [];
    for (const m of base) {
      const live = rates.get(m.id);
      const identityList = live?.identityList ?? m.identityList;
      // 2026-12-07：会员模型门控已关闭，不再按 identity_list 过滤模型。
      const rate = live?.rate ?? m.rate;
      const rateDiscount = live?.rateDiscount ?? m.rateDiscount;
      const rateActivity = live?.rateActivity ?? m.rateActivity;
      nextModels.push({
        id: m.id,
        name: m.name,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        supportsImages: m.supportsImages,
        // 档位按 (模型 × function) 配对，原样带下去，由适配器按当前 function 取用。
        ...(m.reasoningByGroup === undefined ? {} : { reasoningByGroup: m.reasoningByGroup }),
        // 上下文窗口/Max 开关同上（rebuild 的输入来自 load 的 base，字段要在这里透传）。
        ...(m.contextWindowByGroup === undefined ? {} : { contextWindowByGroup: m.contextWindowByGroup }),
        ...(m.maxModeByGroup === undefined ? {} : { maxModeByGroup: m.maxModeByGroup }),
        ...(Array.isArray(identityList) && identityList.length > 0 ? { identityList } : {}),
        ...Number.isFinite(rate) ? { rate } : {},
        ...Number.isFinite(rateDiscount) ? { rateDiscount } : {},
        ...Number.isFinite(rateActivity) ? { rateActivity } : {},
      });
    }
    models = nextModels;
    lockedModels = [];
  };

  const load = () => {
    /**
     * 每次重载都重新判定产品：用户换了一份别的 App 导出的快照（30 秒巡检内被发现），
     * 目录就必须跟着换到那个产品的文件，否则 CN 的 token 配 SOLO 的模型清单，
     * 面板里会看到一批上游根本不认识的模型名。
     */
    const p = product();
    const doc = readJsonFile(config().modelCatalogFile || defaultCatalogPath(p));
    const list = Array.isArray(doc?.models) ? doc.models : [];
    const usable = list.filter((m) => m && typeof m.id === "string" && m.id.length > 0);
    if (usable.length > 0) {
      base = usable.map((m) => ({
        id: m.id,
        name: typeof m.name === "string" && m.name.length > 0 ? m.name : m.id,
        contextWindow: Number.isFinite(m.contextWindow) && m.contextWindow > 0 ? m.contextWindow : 128000,
        maxTokens: Number.isFinite(m.maxTokens) && m.maxTokens > 0 ? m.maxTokens : 16384,
        supportsImages: m.supportsImages === true,
        /**
         * 档位配置**按 function 分别保留**。
         *
         * ⚠️ 这里曾经只挑固定几个字段，把 `reasoningByGroup` 整个丢掉了 ——
         * 于是模型列表里再也看不到"这个模型支持哪些思考档位"，档位功能无从实现。
         * 注意它必须是 **per-function 的字典**：同一个模型在 solo_agent_lite 下
         * 支持 light/high/extra_high，在 solo_work_lite 下 support_thinking=false。
         */
        ...(m.reasoningByGroup && typeof m.reasoningByGroup === "object" ? { reasoningByGroup: m.reasoningByGroup } : {}),
        /**
         * 上下文窗口**同样按 function 配对**（与 reasoningByGroup 同一批教训）：
         * `deepseek-v4.1-flash` 在 solo_agent_lite 是 {dev:200000, max:1000000}，
         * 在 solo_work_lite 只有 {dev:200000}。只存一个数会把 1M 丢掉。
         * `maxModeByGroup[group]===true` 表示客户端 UI 有「更大上下文(Max)」开关。
         */
        ...(m.contextWindowByGroup && typeof m.contextWindowByGroup === "object" ? { contextWindowByGroup: m.contextWindowByGroup } : {}),
        ...(m.maxModeByGroup && typeof m.maxModeByGroup === "object" ? { maxModeByGroup: m.maxModeByGroup } : {}),
        ...(Array.isArray(m.raw?.features?.access?.data?.identity_list)
          ? { identityList: m.raw.features.access.data.identity_list.filter((n) => typeof n === "number" && Number.isFinite(n)) }
          : {}),
        ...Number.isFinite(m.rate) ? { rate: m.rate } : {},
        ...Number.isFinite(m.rateDiscount) ? { rateDiscount: m.rateDiscount } : {},
        ...Number.isFinite(m.rateActivity) ? { rateActivity: m.rateActivity } : {},
      }));
      source = "snapshot";
    } else {
      base = p.fallbackModels.map((m) => ({ ...m }));
      source = "fallback";
    }
    rebuild();
  };
  load();
  return {
    reload: load,
    source: () => source,
    current: () => models,
    /**
     * 灌入上游实时倍率。
     *
     * 全量替换而非合并：上游是**权威**，某个模型这次没返回就是"上游不再给这个价"，
     * 继续留着上一次的值只会让人以为它还有效。没被覆盖的模型会退回快照兜底
     * （见 {@link rebuild}），所以不会出现"整列消失"。
     */
    setRates(map) {
      rates = map instanceof Map ? map : new Map();
      ratesSource = "live";
      ratesFetchedAt = Date.now();
      ratesError = undefined;
      rebuild();
    },
    /**
     * 清空倍率层（换账号时用）。
     *
     * 倍率是**账号级**的（会员折扣、活动价都挂在账号上），沿用上一个账号的数值
     * 不只是显示错了 —— 还会让下一次刷新的"降级保护"拿旧账号的覆盖数当基线，
     * 从而误判新账号的正常响应为残缺。所以换账号先把基线清掉。
     */
    clearRates() {
      rates = new Map();
      ratesSource = "none";
      ratesFetchedAt = 0;
      ratesError = undefined;
      rebuild();
    },
    setUserIdentities(next) {
      const normalized = normalizeUserIdentities(next);
      if (identitiesEqual(userIdentities, normalized)) return false;
      userIdentities = normalized;
      rebuild();
      return true;
    },
    clearUserIdentities() {
      if (userIdentities === undefined) return false;
      userIdentities = undefined;
      rebuild();
      return true;
    },
    userIdentities: () => userIdentities,
    lockedModels: () => lockedModels.slice(),
    /** 记录一次失败的刷新：保留旧值，只留错误信息，且把时间推前避免疯狂重试。 */
    markRatesFailed(error) {
      ratesFetchedAt = Date.now();
      ratesError = briefMessage(error);
    },
    ratesSource: () => ratesSource,
    ratesFetchedAt: () => ratesFetchedAt,
    ratesError: () => ratesError,
    /** 当前展示的模型里，有多少个真的拿到了 live 倍率（诊断用）。 */
    rateCoverage: () => {
      let covered = 0;
      for (const m of models) if (rates.has(m.id)) covered += 1;
      return { covered, total: models.length };
    },
  };
}

//#endregion
//#region 请求/响应形状转换

/**
 * 模型 id 里可以写 `@<function>` 覆盖默认 function，例如
 * `DeepSeek-V4-Flash-Official@refactor`。这样既保持了模型选择器里的名字干净，
 * 又不必为每个 function 各铺一份模型列表。
 *
 * ⚠️ 白名单**按产品传进来**：`solo_coder` 在 SOLO 下有效、`chat_v3` 在 CN 下有效，
 * 拿一张全局表放行等于让用户写出一个上游必然拒绝的组合（而且上游只回
 * `no function config found`，看不出是「产品不对」）。
 *
 * 后缀不认识时**只退回默认 function，模型名保持原样**（含那个 `@bogus`）—— 这是上游
 * 历史行为，这里刻意不改：静默剥掉后缀会让拼错的 function 悄悄按默认槽位跑（档位与
 * 上下文窗口都可能不同），比让上游报一句 `model is unknown` 更难查。
 */
export function decodeModelId(raw, fallbackFunction, allowedFunctions) {
  const id = typeof raw === "string" ? raw : "";
  const at = id.lastIndexOf("@");
  if (at > 0) {
    const fn = id.slice(at + 1);
    const model = id.slice(0, at);
    if (Array.isArray(allowedFunctions) && allowedFunctions.includes(fn)) return { model, functionName: fn };
  }
  return { model: id, functionName: fallbackFunction };
}

/** 文本片段 → Trae 的 LLMRawMessageContent。 */
function textPart(text) {
  return { type: "text", text };
}

/**
 * 清理「模型在拿不到工具时自编 agent 标记」的残留。
 *
 * ## 现象（2026-10-08 实测）
 *
 * Trae 的 `solo_agent` 槽位内置了 Trae 自家的 agent 模板。当一轮请求
 * **没有携带 `tools`**、却带着 DSH 的 agent 身份提示时，模型会按它被训练的
 * 方式扮演 agent，而不是正常回答：
 *
 *   · 吐出 GLM 系列的原生工具标记（**整段出现在正文里**）：
 *     `<seed:tool_call><function name="bash"><parameter name="command" ...>`
 *   · 或在正文开头复述任务：`The user says: '...` / `The user asks: ...`
 *
 * 实测 5 种请求形状 × 2 个 function 槽位都出现过，且**不固定**（同一输入
 * 一次吐标记、一次正常回答），所以"换个槽位"绕不开。
 *
 * ## 为什么在这里清洗
 *
 * 上游的 agent 模板我们控制不了，但**下发给 DSH 的内容**可以清洗 —— 这正是
 * 适配层的职责：把上游不合规的输出规整成 OpenAI 形状。
 *
 * ## 安全边界（重要）
 *
 * · 只在**该轮确实没发 tools** 时启用 —— 有工具时调用走结构化 `tool_calls`
 *   通道，正文里出现这些标记本身就是异常，此时清洗会掩盖真问题；
 * · 只删**成对**的标记，以及**整条以标记开头**的残片行。
 *
 * ⚠️ **未闭合残片不能"删到结尾"**（2026-10-08 修）。
 *
 * 上一版把未闭合形态写成 `/<seed:[^>]*>[\s\S]*$/` —— 语义是"从这个标记一直删到
 * 本片结束"。而本函数是按**内容分片**调用的，于是任何**提到**该标记的正常正文都会
 * 被截断，实测：
 *
 *   · `The tag <seed:tool_call> is emitted by GLM models. That is all.`
 *     → `The tag `（后半句全没了）
 *   · `You can write <seed:tool_call> in Trae.` → `You can write `
 *   · 代码块里的 ```` ```xml\n<seed:tool_call>…</seed:tool_call>\n``` ````
 *     会被挖空
 *
 * 也就是说原注释里"正文中间正常提到这些词不会被误伤"的保证**对成对标签和未闭合
 * 形态都不成立**。现在的规则收紧为：只有当标记**独占行首且该行剩余部分仍是标记
 * 形态**时才认定为残片（真正的残片一定长这样：上游把一整段调用标记塞在一行里，
 * 流被截断导致没有收尾标签）。正常行文提到标记时，行首是普通文字，不再命中。
 *
 * @param {string} text 上游正文分片
 * @param {boolean} toolsSent 本轮是否向上游发送了 tools
 * @param {boolean} [leading] 本分片是否是**本轮第一个**正文分片。
 *   只有它为 true 时才删"行首复述前缀"：本函数按分片调用，分片边界可能正好落在
 *   句子中间，此时该片"行首"其实是句中的词 —— 实测 `"Sure. The "` + `"user says:
 *   hello was printed"` 两片，第二片会被原实现删成 `"hello was printed"`，**句中
 *   的词被静默吃掉**。限制在首片即消除这个误伤（首片的行首才是真正的行首）。
 * @returns {string} 清洗后的正文（可能为空串）
 */
export function sanitizeAgentResidue(text, toolsSent, leading = true) {
  if (toolsSent) return text;
  if (typeof text !== "string" || text === "") return text;
  let out = text;
  // 1) 成对标记：GLM 原生 <seed:tool_call>…</seed:tool_call>、
  //    <|FunctionCallBegin|>…<|FunctionCallEnd|>。
  out = out.replace(/<seed:[^>]*>[\s\S]*?<\/seed:[^>]*>/gi, "");
  out = out.replace(/<\|FunctionCallBegin\|>[\s\S]*?<\|FunctionCallEnd\|>/g, "");
  /**
   * 2) 未闭合残片（流被截断时只收到半个标记）。
   *
   * 这里必须"删到片尾"—— 残片本身就是没有收尾标签的半截调用，只删标记本身会把
   * `<function name="bash">` 这类残骸留在正文里。所以维持原语义，但**收紧触发条件**：
   * 只有当标记是**真实调用形态**（后面跟着 `<function`／`{`／`[` 这类调用内容）
   * 时才删到结尾。这样：
   *   · 真残片 `<seed:tool_call><function name="bash">` → 清掉 ✓
   *   · 正常行文 `The tag <seed:tool_call> is emitted by GLM.` → 标记后面是普通
   *     英文/空格，不匹配，**不再截断后半句** ✓
   */
  out = out.replace(/<seed:[^>]*>\s*(?=<function\b|\{|\[)[\s\S]*$/gi, "");
  out = out.replace(/<\|FunctionCallBegin\|>\s*(?=<function\b|\{|\[)[\s\S]*$/g, "");
  // 3) 行首复述前缀。**只在本轮第一个内容分片里删**（见参数说明）。
  //    `[ \t]*` 而非 `\s*`：不跨行吞并，避免把上一片留下的空行一起算进来。
  if (leading === true) {
    out = out.replace(/^[ \t]*(?:the\s+)?user(?:\s+\w+){0,2}\s*(?:says|asks|wants|requests)\s*[:：][ \t]*/i, "");
    out = out.replace(/^[ \t]*(?:用户|提问者)\s*(?:想要|要求|说|问)\s*[:：][ \t]*/, "");
  }
  return out;
}

/**
 * OpenAI `tools` → Trae `tools`。
 *
 * ## 为什么这个函数存在（2026-10-08 实测）
 *
 * 在此之前插件**从不向上游发送 `tools`**，模型因此看不到任何工具定义，
 * DSH 的 agent 回合只能失败：模型要么自造 Trae 原生文本标记
 * （`<|FunctionCallBegin|>[{"name":...}]<|FunctionCallEnd|>`，漏成正文），
 * 要么直接空回合收场。实测三个在用的模型（glm-5.3-flash / deepseek-v4.1-flash /
 * qwen3.8-flash）在**带上 tools 时全部返回结构化 `tool_calls`** ——
 * 缺口一直在插件侧，不在模型、也不在上游。
 *
 * ## 唯一必须记住的上游契约
 *
 * `tools[].function.parameters` 必须是 **JSON 字符串**，不能是对象：
 *   · 传对象 → HTTP 400 + code 4001：
 *     `json: cannot unmarshal object into Go struct field
 *      FunctionDefinition.tools.function.parameters of type string`
 *   · 传字符串 → 正常接受（实测）
 * 对照：某同题材插件的 `raw-chat.ts` 把 parameters 声明成 object，而那份文件
 * 开头自称 "Evidence-bounded … draft … the upstream remains disabled until one
 * controlled probe" —— 即从未通过实测。**以本函数的写法为准。**
 */
export function toTraeTools(tools) {
  if (!Array.isArray(tools)) return undefined;
  const out = [];
  for (const t of tools) {
    const fn = t?.function;
    if (typeof fn?.name !== "string" || fn.name === "") continue;
    let parameters;
    if (typeof fn.parameters === "string") parameters = fn.parameters;
    else if (fn.parameters === undefined || fn.parameters === null) parameters = "{}";
    else {
      try {
        parameters = JSON.stringify(fn.parameters);
      } catch {
        parameters = "{}";
      }
    }
    out.push({
      type: "function",
      function: {
        name: fn.name,
        ...(typeof fn.description === "string" && fn.description !== "" ? { description: fn.description } : {}),
        parameters,
      },
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * OpenAI `assistant.tool_calls` → Trae `assistant.tool_calls`。
 *
 * ## 为什么是 `function_call` 而不是 `function`（2026-10-08，两请求实测）
 *
 * 上游认**自己响应里的那种形状**（`function_call{name,arguments}`，且紧跟的
 * tool 消息**不带** `tool_call_id`）：
 *   · 形状 A（OpenAI 原味 `function{name,arguments}` + `tool_call_id`）
 *     → HTTP 200 但**零 output 事件**，静默失败：模型完全看不到这次往返
 *   · 形状 B（`function_call{name,arguments}`，tool 消息不带 tool_call_id）
 *     → 200 且模型正确接续（实测回复"北京目前气温7℃…建议你穿上外套"）
 * A 的失败形态是**静默**的，不会报错，只会让 agent 回合莫名空转 —— 所以这里
 * 必须用 B，且不能"顺手"补上 tool_call_id。
 */
export function toTraeToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return undefined;
  const out = [];
  for (const tc of toolCalls) {
    const fn = tc?.function ?? tc?.function_call;
    if (fn === undefined || fn === null) continue;
    const name = typeof fn.name === "string" ? fn.name : "";
    let args = fn.arguments;
    if (args !== undefined && args !== null && typeof args !== "string") {
      try {
        args = JSON.stringify(args);
      } catch {
        args = "";
      }
    }
    out.push({
      id: typeof tc?.id === "string" ? tc.id : "",
      type: "function",
      function_call: { name, arguments: typeof args === "string" ? args : "" },
    });
  }
  return out.length > 0 ? out : undefined;
}

/**
 * OpenAI `role:"tool"` 消息的正文 → 文本。
 *
 * 工具结果可能是字符串，也可能是内容片段数组（pi-ai 两种都会发）。
 * 非字符串内容一律 JSON 化，避免工具结果被静默丢掉。
 */
function toolResultText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = [];
    for (const p of content) {
      if (typeof p === "string") texts.push(p);
      else if (typeof p?.text === "string") texts.push(p.text);
    }
    if (texts.length > 0) return texts.join("");
  }
  if (content === undefined || content === null) return "";
  try {
    return JSON.stringify(content);
  } catch {
    return String(content);
  }
}

/**
 * OpenAI `messages` → Trae `messages`。
 *
 * Trae 的 `content` 是对象数组，不是字符串；图片按 `image_url` 形状透传，
 * 服务端不认识时会自行忽略，不会让整个请求失败。
 *
 * 工具往返：`assistant.tool_calls` 与 `role:"tool"` 的**正文都必须保留**，
 * 否则多轮 agent 会话断链（模型看不到自己请求过什么、也看不到工具结果）。
 * 形状细节见 `toTraeToolCalls`。
 */
export function toTraeMessages(messages, inlineSystemPrompt) {
  const out = [];
  /** 被并入首条 user 消息的 system 文本。 */
  const systemTexts = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const role = typeof m?.role === "string" ? m.role : "user";
    const parts = [];
    const pushText = (t) => { if (typeof t === "string" && t.length > 0) parts.push(textPart(t)); };
    if (typeof m?.content === "string") {
      pushText(m.content);
    } else if (Array.isArray(m?.content)) {
      for (const p of m.content) {
        if (p?.type === "text" && typeof p.text === "string") pushText(p.text);
        else if (p?.type === "image_url" && p.image_url?.url) parts.push({ type: "image_url", image_url: { url: p.image_url.url } });
      }
    }
    /**
     * `developer` 是 OpenAI 对系统提示的新拼写（pi-ai 对声明 reasoning 的模型用它）。
     * 语义等同 `system`：必须并进 system 分支，否则会掉进下面的兜底逻辑被当成
     * `user`，把系统指令当用户输入发出去。
     */
    if (role === "system" || role === "developer") {
      if (inlineSystemPrompt) {
        for (const p of parts) if (typeof p.text === "string") systemTexts.push(p.text);
        continue;
      }
      if (parts.length === 0) continue;
      out.push({ role: "system", content: parts });
      continue;
    }
    /**
     * 工具结果：正文可能不是片段数组（pi-ai 会给字符串），单独走一遍转换。
     * `tool_call_id` **刻意不带** —— 带上会让上游静默丢弃整段历史（见上文实测）。
     */
    if (role === "tool" || role === "function") {
      const result = toolResultText(m?.content);
      if (result === "" && parts.length === 0) continue;
      out.push({ role: "tool", content: [textPart(result)] });
      continue;
    }
    /**
     * assistant 的工具调用请求：只保留正文非空的消息会让这一轮彻底消失，
     * 所以下面 `parts.length === 0` 的提前返回对它必须放行。
     */
    const calls = role === "assistant" ? toTraeToolCalls(m?.tool_calls) : undefined;
    if (parts.length === 0 && calls === undefined) continue;
    const mapped = role === "assistant" ? "assistant" : "user";
    out.push({
      role: mapped,
      content: parts.length > 0 ? parts : [textPart("")],
      ...(calls === undefined ? {} : { tool_calls: calls }),
    });
  }
  if (systemTexts.length > 0) {
    const prefix = textPart(systemTexts.join("\n\n"));
    const firstUser = out.find((m) => m.role === "user");
    if (firstUser === undefined) out.unshift({ role: "user", content: [prefix] });
    else firstUser.content = [prefix, ...firstUser.content];
  }
  if (out.length === 0) out.push({ role: "user", content: [textPart("")] });
  return out;
}

/** Trae function 被拒时，服务端返回的是这句；翻译成人话。 */
function explainTraeError(message, allowedFunctions) {
  const text = typeof message === "string" ? message : String(message ?? "");
  const noFn = /no function config found for appId=\S+, function=(\S+)/.exec(text);
  if (noFn !== null) {
    const list = Array.isArray(allowedFunctions) && allowedFunctions.length > 0 ? allowedFunctions.join(", ") : TRAE_FUNCTIONS.join(", ");
    return `Trae 未为该 appId 注册 function="${noFn[1]}"（当前产品可用：${list}；换产品请用 export-trae-plain.mjs --app cn|solo 重导快照）`;
  }
  const unknownModel = /model is unknown/i.test(text);
  if (unknownModel) return "Trae 不认识这个模型名（先用 export-trae-plain.mjs 导出 models.json 取准确 id）";
  if (/param is invalid/i.test(text)) return "Trae 拒绝了请求参数（4001）——多半是当前产品不支持这个 function，见面板的产品标签";
  if (/token|expired|unauthor/i.test(text)) return "Trae 登录态失效，请重新登录后重跑 export-trae-plain.mjs";
  return text === "" ? "Trae 上游返回了空错误" : text;
}

//#endregion
//#region 上游客户端

/**
 * 推理端的 X-Device-Id 是兼容标识，不是 OAuth 注册设备，也不是机器指纹。
 *
 * 注册/续期用 newDeviceId() 生成的 16 位设备号，并绑定独立密钥对；把它原样
 * 带到推理端会被上游以 4011 拒绝。由当前槽位自己的 userId 派生稳定的 15 位
 * 十进制标识，不借用桌面端或其它槽位的设备号，也不改动认证设备与密钥。
 * 输入只用于生成该账号自己的标识，不发送 userId，不用于鉴权。
 */
export function traeInferenceDeviceId(userId) {
  const seed = typeof userId === "string" || typeof userId === "number" ? String(userId).trim() : "";
  if (seed === "") return undefined;
  const digest = createHash("sha256").update(`camel-pool/trae-inference-device/v1\0${seed}`, "utf8").digest();
  const digits = Array.from(digest.subarray(0, 15), (byte) => String(byte % 10));
  if (digits[0] === "0") digits[0] = "1";
  return digits.join("");
}

/**
 * 上游客户端（v5 原生通道）。
 *
 * 2026-12-23 实测：旧 `/api/agent/v3/llm_utils_chat` 对两个账号一律回 4011
 * （伪限流），换派生设备号也不再放行；现役 Trae CN 客户端已改走
 * `/api/agent/v5/generate`。本客户端按 v5 契约组请求：
 *   · 请求体是 `turn` + `input.user_message` + `run_context.agent`（没有 `function` 字段）；
 *   · system/developer 进 `run_context.base_render_context.raw_rules`；
 *   · 多轮历史内联进 user 文本（`## Conversation Transcript`），工具往返同格式；
 *   · 工具定义进 `run_context.capabilities`（MCP 形状，名字加 `mcp_codex_` 前缀），
 *     上游回了再把名字还原；
 *   · 响应事件是 `reasoning_delta` / `output_text_delta` / `tool_call_delta` /
 *     `token_usage` / `request_completion`，由 `translateTraeV5` 翻成 OpenAI SSE。
 */

const V5_GENERATE_PATH = "/api/agent/v5/generate";
/** v5 头里的 IDE 版本与 build 号：桌面端 3.4.38 / 20261216 实测可用。 */
const V5_IDE_VERSION = "3.4.38";
const V5_VERSION_CODE = "20261216";
const V5_MCP_SERVER_NAME = "codex";
const V5_MCP_PREFIX = `mcp_${V5_MCP_SERVER_NAME}_`;
/** 参考实现里核实过要挂远程 agent 的模型；其余落 solo_agent_lite。 */
const V5_REMOTE_AGENT_MODELS = new Set(["Kuka-T", "Doubao-Seed-Code", "qwen3.8-flash"]);
const V5_AGENT_TYPE_DEFAULTS = {
  "Doubao-Seed-2.1-Pro": "solo_agent_lite",
  "minimax-m2.7": "solo_coder",
  "qwen-3.6-plus": "solo_coder",
  "qwen-3.7-plus": "solo_agent_lite",
};
/** v5 `reasoning_effort` 归一表（线上值本身就是 light/high/extra_high）。 */
const V5_EFFORT_CANONICAL = new Map([
  ["none", "none"], ["off", "none"], ["disabled", "none"],
  ["minimal", "light"], ["light", "light"], ["low", "light"],
  ["medium", "medium"], ["med", "medium"], ["balanced", "medium"],
  ["high", "high"],
  ["xhigh", "extra_high"], ["extra_high", "extra_high"], ["ultra", "extra_high"], ["max", "extra_high"],
]);

/** v5 的 agent_type：远程模型走 solo_agent_remote，其余按默认表，兜底 solo_agent_lite。 */
export function resolveTraeV5AgentType(model) {
  const key = typeof model === "string" ? model.trim() : "";
  if (V5_REMOTE_AGENT_MODELS.has(key)) return "solo_agent_remote";
  return V5_AGENT_TYPE_DEFAULTS[key] ?? "solo_agent_lite";
}

/** OpenAI / Trae v3 形状的消息正文 → 纯文本（图片占位，避免整条丢掉）。 */
function traeV5Text(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (typeof item === "string") parts.push(item);
      else if (item !== null && typeof item === "object") {
        if (typeof item.text === "string" && item.text !== "") parts.push(item.text);
        else if (typeof item.text_content === "string") parts.push(item.text_content);
        else if (item.type === "image_url" || item.type === "input_image" || item.type === "image" || item.image_url !== undefined) parts.push("[image attached]");
      }
    }
    return parts.join("\n");
  }
  if (content === undefined || content === null) return "";
  return String(content);
}

/** 工具名安全化：非字母数字下划线折叠成 `_`，超长带 sha1 后缀，冲突追加序号。 */
function traeV5SafeToolName(origName, used) {
  let base = String(origName || "tool").replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "tool";
  if (base.length > 48) base = `${base.slice(0, 41)}_${createHash("sha1").update(String(origName), "utf8").digest("hex").slice(0, 6)}`;
  let cand = base;
  let n = 2;
  while (used.has(cand)) {
    cand = `${base.slice(0, 44)}_${n}`;
    n += 1;
  }
  used.add(cand);
  return cand;
}

/**
 * OpenAI 工具定义 → v5 `run_context.capabilities` + 双向名字表。
 * `parameters` 可能已是 JSON 字符串（toTraeTools 的产物），也可能还是对象；两种都吃。
 */
function buildTraeV5Capabilities(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return null;
  const used = new Set();
  const origToFull = new Map();
  const fullToOrig = new Map();
  const defs = [];
  const toolNames = [];
  const availList = [];
  for (const item of tools) {
    if (item === null || typeof item !== "object") continue;
    const fn = item.function !== null && typeof item.function === "object" ? item.function : item;
    const orig = typeof fn.name === "string" ? fn.name.trim() : "";
    if (orig === "" || origToFull.has(orig)) continue;
    const safe = traeV5SafeToolName(orig, used);
    const fullLabel = V5_MCP_PREFIX + safe;
    origToFull.set(orig, fullLabel);
    fullToOrig.set(fullLabel, orig);
    if (!fullToOrig.has(safe)) fullToOrig.set(safe, orig);
    let params = fn.parameters;
    if (typeof params === "string") {
      try { params = JSON.parse(params); } catch { params = undefined; }
    }
    let inputSchema;
    try {
      inputSchema = JSON.stringify(params !== null && typeof params === "object" ? params : { type: "object", properties: {} });
    } catch {
      inputSchema = '{"type":"object","properties":{}}';
    }
    defs.push({
      name: safe,
      label: safe,
      full_label: fullLabel,
      description: typeof fn.description === "string" ? fn.description.trim() : "",
      input_schema: inputSchema,
    });
    toolNames.push(safe);
    availList.push(fullLabel);
  }
  if (defs.length === 0) return null;
  return {
    capabilities: {
      available_tool_list: availList,
      mcp_tool_names: { [V5_MCP_SERVER_NAME]: toolNames },
      mcp_tools: [{
        server_name: V5_MCP_SERVER_NAME,
        server_label: V5_MCP_SERVER_NAME,
        defer_loading: false,
        tools: defs,
      }],
    },
    origToFull,
    fullToOrig,
  };
}

/** 上游 `mcp_codex_xxx` / `xxx` → OpenAI 原始工具名。 */
function restoreTraeV5ToolName(name, fullToOrig) {
  const raw = typeof name === "string" ? name.trim() : "";
  if (raw === "") return "";
  if (fullToOrig !== undefined && fullToOrig !== null) {
    if (fullToOrig.has(raw)) return fullToOrig.get(raw);
    if (raw.startsWith(V5_MCP_PREFIX)) {
      const stripped = raw.slice(V5_MCP_PREFIX.length);
      if (fullToOrig.has(stripped)) return fullToOrig.get(stripped);
      return stripped;
    }
  }
  return raw.startsWith(V5_MCP_PREFIX) ? raw.slice(V5_MCP_PREFIX.length) : raw;
}

function traeV5Clip(text, cap) {
  return text.length > cap ? `${text.slice(0, cap)}\n...[truncated in transcript (${text.length} chars)]...` : text;
}

/** 一条非 system 消息 → 内联 transcript 的文本行（格式与参考实现一致）。 */
function formatTraeV5Turn(m) {
  const role = typeof m?.role === "string" ? m.role.toLowerCase() : "user";
  const txt = traeV5Text(m?.content).trim();
  if (role === "assistant") {
    const parts = [];
    if (txt !== "") parts.push(`Assistant: ${traeV5Clip(txt, 8000)}`);
    for (const tc of Array.isArray(m?.tool_calls) ? m.tool_calls : []) {
      const fn = tc?.function ?? tc?.function_call ?? {};
      const name = typeof fn.name === "string" && fn.name !== "" ? fn.name : (typeof tc?.name === "string" && tc.name !== "" ? tc.name : "tool");
      let args = fn.arguments;
      if (typeof args !== "string") {
        try { args = JSON.stringify(args ?? {}); } catch { args = "{}"; }
      }
      parts.push(`Assistant [tool_call ${name}(${tc?.id ?? ""})]: ${traeV5Clip(args, 6000)}`);
    }
    return parts.join("\n\n");
  }
  if (role === "tool" || role === "function") {
    return `Tool(${m?.tool_call_id ?? ""}): ${traeV5Clip(txt, 8000)}`;
  }
  return txt === "" ? "" : `User: ${txt}`;
}

/** 内联 transcript 的字符预算（env 可覆盖）：超过就在本地压缩再上传。 */
const V5_TRANSCRIPT_MAX_CHARS = 120_000;
const V5_TRANSCRIPT_COMPACT_MARK = "\n\n...(earlier history compacted)...\n\n";
const V5_TRUNCATE_MARK = "\n\n...(middle truncated)...\n\n";

function traeV5TranscriptMaxChars() {
  const raw = Number(process.env.DSH_TRAE_TRANSCRIPT_MAX_CHARS);
  return Number.isFinite(raw) && raw >= 4_000 ? Math.floor(raw) : V5_TRANSCRIPT_MAX_CHARS;
}

/** 单段文本超预算：保留开头与结尾，中段截断留标记（开头是任务、结尾是最新指令）。 */
function clipTraeV5Middle(text, maxChars) {
  const src = typeof text === "string" ? text : "";
  if (src.length <= maxChars) return src;
  const room = Math.max(0, maxChars - V5_TRUNCATE_MARK.length);
  const headLen = Math.ceil(room * 0.6);
  const tailLen = room - headLen;
  return src.slice(0, headLen) + V5_TRUNCATE_MARK + (tailLen > 0 ? src.slice(-tailLen) : "");
}

/**
 * 多轮历史拼成内联 transcript；总长超预算时保留首条用户消息与最近的尾部轮次，
 * 中段丢弃并留一行标记。返回 { text, compacted }，text 保证不超过 maxChars。
 * compacted 告诉调用方「中段确实被丢了」，尾部提示语要据此改口，不能再说「别重读已展示的文件」。
 */
function compactTraeV5Transcript(turns, maxChars) {
  const lines = turns.map((m) => formatTraeV5Turn(m));
  const full = lines.filter((s) => s !== "").join("\n\n");
  if (full.length <= maxChars) return { text: full, compacted: false };
  const headIdx = turns.findIndex(
    (m, i) => lines[i] !== "" && String(m?.role ?? "").toLowerCase() === "user",
  );
  const head = headIdx >= 0 ? traeV5Clip(lines[headIdx], Math.min(2_000, maxChars)) : "";
  const headPart = head === "" ? "" : `${head}${V5_TRANSCRIPT_COMPACT_MARK}`;
  let rest = maxChars - headPart.length;
  const tail = [];
  for (let i = lines.length - 1; i >= 0 && rest > 0; i -= 1) {
    if (i === headIdx) continue;
    const line = lines[i];
    if (line === "") continue;
    const cost = line.length + (tail.length > 0 ? 2 : 0);
    if (cost > rest) {
      if (tail.length === 0) tail.unshift(line.slice(-rest));
      break;
    }
    tail.unshift(line);
    rest -= cost;
  }
  const out = headPart + tail.join("\n\n");
  return { text: out.length <= maxChars ? out : out.slice(0, maxChars), compacted: true };
}

/**
 * 组一次 v5 fresh 请求体。
 * `body` 是 shim 传来的内部形状：{ model, messages(OpenAI 原味), effort, maxMode, tools, ... }。
 */
export function buildTraeV5Request(credential, body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  const sysParts = [];
  const turns = [];
  for (const m of messages) {
    const role = typeof m?.role === "string" ? m.role.toLowerCase() : "user";
    if (role === "system" || role === "developer") {
      const t = traeV5Text(m?.content).trim();
      if (t !== "") sysParts.push(t);
    } else {
      turns.push(m);
    }
  }
  const last = turns.at(-1);
  const lastRole = typeof last?.role === "string" ? last.role.toLowerCase() : "user";
  let userText;
  if (turns.length === 1 && lastRole === "user") {
    userText = clipTraeV5Middle(traeV5Text(last.content), traeV5TranscriptMaxChars()) || "Hello";
  } else if (turns.length === 0) {
    userText = "Hello";
  } else {
    const tailIsTool = lastRole === "tool" || lastRole === "function";
    const { text: transcript, compacted } = compactTraeV5Transcript(turns, traeV5TranscriptMaxChars());
    let tailHint;
    if (!tailIsTool) {
      tailHint = "\n\nRespond to the latest user message above.";
    } else if (compacted) {
      // 中段被丢了，再说「别重读已展示的文件」会自相矛盾：它会缺信息又不去补。
      tailHint = "\n\nThe middle of the transcript above was omitted to fit a size budget. The latest tool outputs are intact; if you still need an earlier file or command output, re-read it instead of assuming it is known.";
    } else {
      tailHint = "\n\nContinue directly from the latest tool outputs above. Do NOT re-read files already shown in the transcript unless they changed.";
    }
    userText = "## Conversation Transcript\n\n" + transcript + tailHint;
  }
  const model = typeof body?.model === "string" ? body.model : "";
  const agent = {
    agent_type: resolveTraeV5AgentType(model),
    config_name: model,
    model_name: model,
  };
  if (body?.maxMode === true) agent.mode_type = 2;
  const rawEffort = typeof body?.effort === "string" ? body.effort.trim().toLowerCase() : "";
  const effort = rawEffort === "" ? undefined : (V5_EFFORT_CANONICAL.get(rawEffort) ?? rawEffort);
  if (effort !== undefined) {
    agent.reasoning_effort = effort;
    agent.reasoning_effort_level = effort;
    if (effort === "none") agent.thinking_type = "disabled";
  }
  const runContext = { agent };
  if (sysParts.length > 0) {
    runContext.base_render_context = {
      raw_rules: [{ file_path: "SYSTEM_INSTRUCTIONS.md", content: sysParts.join("\n\n"), rule_type: "always_apply" }],
    };
  }
  const caps = buildTraeV5Capabilities(body?.tools);
  if (caps !== null) runContext.capabilities = caps.capabilities;
  const convId = randomUUID().replace(/-/g, "").slice(0, 24);
  const payload = {
    history_id_list: [],
    turn: {
      session_id: convId,
      conversation_id: convId,
      user_message_id: randomUUID(),
      agent_run_id: randomUUID(),
    },
    input: { user_message: { messages: [{ type: "text", text_content: userText }] } },
    run_context: runContext,
  };
  return {
    payload,
    origToFull: caps === null ? new Map() : caps.origToFull,
    fullToOrig: caps === null ? new Map() : caps.fullToOrig,
  };
}

/** v5 请求头。身份与认证设备/密钥原样使用，不改动快照。 */
export function buildTraeV5Headers(credential) {
  const token = String(credential?.token ?? "");
  const userId = credential?.userId === undefined || credential?.userId === null ? "" : String(credential.userId).trim();
  const machineId = typeof credential?.device?.machineId === "string" ? credential.device.machineId.trim() : "";
  const inferenceDeviceId = traeInferenceDeviceId(userId);
  return {
    Accept: "text/event-stream",
    "Content-Type": "application/json",
    "User-Agent": `Trae/${V5_IDE_VERSION}`,
    Authorization: `Cloud-IDE-JWT ${token}`,
    "X-Cloudide-Token": token,
    "X-Ide-Token": token,
    ...(userId === "" ? {} : { "X-Uid": userId }),
    ...(machineId === "" ? {} : { "X-Machine-Id": machineId }),
    // 派生标识只用于这一层；认证设备号（credential.deviceId）不进推理头。
    ...(inferenceDeviceId === undefined ? {} : { "X-Device-Id": inferenceDeviceId }),
    "X-App-Id": credential?.appId || DEFAULT_APP_ID,
    "X-App-Version": V5_IDE_VERSION,
    "X-Ide-Version": V5_IDE_VERSION,
    "X-Ide-Version-Code": V5_VERSION_CODE,
    "X-App-Version-Code": V5_VERSION_CODE,
    "X-Ide-Version-Type": "stable",
    "X-Device-Type": "windows",
    "X-OS-Version": "Windows 11 Pro",
    "Request-Traffic-Type": "prod",
    "X-Trae-Request-ID": randomUUID(),
    "X-Harness": "true",
  };
}

/** v5 错误事件文案：挑出 message，带 code 前缀，便于 explainTraeError 与限流判定。 */
function traeV5ErrorMessage(data) {
  if (data === undefined || data === null) return "";
  if (typeof data === "string") return data;
  if (typeof data !== "object") return String(data);
  let message = "";
  for (const k of ["message", "msg", "error_message", "error_msg"]) {
    if (typeof data[k] === "string" && data[k] !== "") { message = data[k]; break; }
  }
  if (message === "" && data.error !== undefined) {
    if (typeof data.error === "string") message = data.error;
    else if (data.error !== null && typeof data.error === "object" && typeof data.error.message === "string") message = data.error.message;
    else { try { message = JSON.stringify(data.error).slice(0, 400); } catch { message = String(data.error); } }
  }
  if (message === "") { try { message = JSON.stringify(data).slice(0, 400); } catch { message = String(data); } }
  const code = data.code ?? (data.error !== null && typeof data.error === "object" ? data.error.code : undefined);
  return code === undefined || code === null || code === "" ? message : `${code}: ${message}`;
}

/** v5 `token_usage` → OpenAI usage（含缓存/推理明细时一并带上）。 */
export function parseTraeV5Usage(data) {
  const obj = data !== null && typeof data === "object" ? data : {};
  const num = (v) => {
    if (typeof v === "boolean" || (typeof v !== "number" && typeof v !== "string")) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
  };
  const pt = num(obj.prompt_tokens) ?? 0;
  const ct = num(obj.completion_tokens) ?? 0;
  const tt = num(obj.total_tokens) ?? pt + ct;
  const out = { prompt_tokens: pt, completion_tokens: ct, total_tokens: tt };
  const pdet = obj.prompt_tokens_details !== null && typeof obj.prompt_tokens_details === "object" ? obj.prompt_tokens_details : {};
  const cdet = obj.completion_tokens_details !== null && typeof obj.completion_tokens_details === "object" ? obj.completion_tokens_details : {};
  let cached;
  for (const [src, keys] of [
    [obj, ["cache_read_input_tokens", "prompt_cache_hit_tokens", "cached_tokens", "cache_read_input_tokens_total"]],
    [pdet, ["cached_tokens", "cache_read_input_tokens"]],
  ]) {
    for (const k of keys) {
      const v = num(src[k]);
      if (v !== undefined && (cached === undefined || v > cached)) cached = v;
    }
  }
  if (cached !== undefined) out.prompt_tokens_details = { cached_tokens: cached };
  let reasoning;
  for (const [src, keys] of [
    [obj, ["reasoning_tokens", "reasoning_tokens_total"]],
    [cdet, ["reasoning_tokens"]],
  ]) {
    for (const k of keys) {
      const v = num(src[k]);
      if (v !== undefined && (reasoning === undefined || v > reasoning)) reasoning = v;
    }
  }
  if (reasoning !== undefined) out.completion_tokens_details = { reasoning_tokens: reasoning };
  return out;
}

/**
 * v5 tool_call 参数累积：上游按 key 下发 JSON 对象增量（字符串拼接、对象递归合并、
 * 数组追加）；普通单对象分片拼起来则是一次合法 JSON.parse。
 */
function mergeTraeV5ToolArgs(dst, delta) {
  if (delta === null || typeof delta !== "object" || Array.isArray(delta)) return;
  for (const k of Object.keys(delta)) {
    const v = delta[k];
    if (!(k in dst)) { dst[k] = v; continue; }
    const prev = dst[k];
    if (typeof prev === "string" && typeof v === "string") dst[k] = prev + v;
    else if (Array.isArray(prev) && Array.isArray(v)) prev.push(...v);
    else if (prev !== null && v !== null && typeof prev === "object" && typeof v === "object" && !Array.isArray(prev) && !Array.isArray(v)) mergeTraeV5ToolArgs(prev, v);
    else dst[k] = v;
  }
}

/** 累积的参数字符串 → 合法 JSON 字符串（尽力而为，坏数据原样保留让下游报错可见）。 */
export function normalizeTraeV5Args(acc) {
  const text = typeof acc === "string" ? acc.trim() : "";
  if (text === "") return "{}";
  try {
    const parsed = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return JSON.stringify(parsed);
    return text;
  } catch { /* 可能是多对象增量拼接 */ }
  const merged = {};
  let pos = 0;
  let count = 0;
  while (pos < text.length) {
    while (pos < text.length && /\s/.test(text[pos])) pos += 1;
    if (pos >= text.length) break;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = pos; i < text.length; i += 1) {
      const c = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth += 1;
      else if (c === "}") { depth -= 1; if (depth === 0) { end = i + 1; break; } }
    }
    if (end === -1) return text;
    let obj;
    try { obj = JSON.parse(text.slice(pos, end)); } catch { return text; }
    if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return text;
    mergeTraeV5ToolArgs(merged, obj);
    count += 1;
    pos = end;
  }
  return count >= 2 ? JSON.stringify(merged) : text;
}

/** v5 SSE → OpenAI SSE（只在本文件内部用）。 */
function translateTraeV5(reader, parser, initialEvents, body, signal, fullToOrig, allowedFunctions, logger) {
  const model = body.model;
  const id = `chatcmpl-trae-${randomBytes(8).toString("hex")}`;
  const created = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  let usage;
  let finished = false;
  let closed = false;
  let sawToolCall = false;
  let sawContentChunk = false;
  let lastErrorHint;
  let controllerRef = null;
  const toolsSent = Array.isArray(body.tools) && body.tools.length > 0;
  /** index → { id, mappedName, name, args } */
  const slots = new Map();

  const chunk = (delta, finishReason) => {
    const payload = { id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finishReason ?? null }] };
    if (finishReason !== undefined && usage !== undefined) {
      payload.usage = {
        prompt_tokens: usage.prompt_tokens ?? 0,
        completion_tokens: usage.completion_tokens ?? 0,
        total_tokens: usage.total_tokens ?? 0,
        ...(usage.prompt_tokens_details === undefined ? {} : { prompt_tokens_details: usage.prompt_tokens_details }),
        ...(usage.completion_tokens_details === undefined ? {} : { completion_tokens_details: usage.completion_tokens_details }),
      };
    }
    return encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
  };
  const closeStream = () => {
    if (closed) return;
    closed = true;
    try { controllerRef?.close(); } catch { /* 已被下游取消 */ }
  };
  const enqueue = (bytes) => {
    if (closed || controllerRef === null) return;
    try { controllerRef.enqueue(bytes); } catch { closed = true; }
  };

  /** 把累积的工具调用一次性按 OpenAI 形状发出（每个 index 一个完整条目）。 */
  const emitToolCalls = () => {
    if (slots.size === 0) return;
    const calls = [];
    for (const idx of [...slots.keys()].sort((a, b) => a - b)) {
      const slot = slots.get(idx);
      const name = restoreTraeV5ToolName(slot.name, fullToOrig) || slot.name;
      if (name === "") continue;
      calls.push({
        index: idx,
        id: slot.id || `call_${randomBytes(6).toString("hex")}`,
        type: "function",
        function: { name, arguments: normalizeTraeV5Args(slot.args) },
      });
    }
    if (calls.length > 0) {
      sawToolCall = true;
      enqueue(chunk({ tool_calls: calls }));
    }
  };

  const finish = (upstreamReason) => {
    if (finished) return;
    finished = true;
    emitToolCalls();
    let reason = sawToolCall ? "tool_calls" : (typeof upstreamReason === "string" && upstreamReason !== "" ? upstreamReason : "stop");
    if (!sawToolCall && reason === "tool_calls") reason = "stop";
    enqueue(chunk({}, reason));
    enqueue(encoder.encode("data: [DONE]\n\n"));
    closeStream();
  };

  const emit = (event) => {
    if (finished || closed) return;
    const ev = event.event;
    const data = event.data;
    if (ev === "reasoning_delta") {
      const text = typeof data?.delta === "string" ? data.delta : "";
      if (text !== "") enqueue(chunk({ reasoning_content: text }));
      return;
    }
    if (ev === "output_text_delta") {
      const raw = typeof data?.delta === "string" ? data.delta : "";
      if (raw === "") return;
      const isLeading = !sawContentChunk && raw.length > 0;
      const content = sanitizeAgentResidue(raw, toolsSent, isLeading);
      if (content.length > 0) {
        sawContentChunk = true;
        enqueue(chunk({ content }));
      }
      return;
    }
    if (ev === "tool_call_delta") {
      if (data === null || typeof data !== "object") return;
      const tcid = String(data.tool_call_id ?? data.id ?? "").trim();
      let byId;
      if (tcid !== "") {
        for (const [k, s] of slots) if (s.id === tcid) { byId = k; break; }
      }
      let idx;
      if (byId !== undefined) idx = byId;
      else {
        let rawIdx;
        if (Number.isInteger(data.index)) rawIdx = data.index;
        else if (typeof data.index === "string" && data.index !== "" && Number.isInteger(Number(data.index))) rawIdx = Number(data.index);
        if (rawIdx !== undefined) {
          const existing = slots.get(rawIdx);
          if (existing !== undefined && tcid !== "" && existing.id !== "" && existing.id !== tcid) idx = Math.max(...slots.keys()) + 1;
          else idx = rawIdx;
        } else if (tcid !== "" && slots.size > 0 && [...slots.values()].some((s) => s.id !== "" && s.id !== tcid)) {
          idx = Math.max(...slots.keys()) + 1;
        } else if (slots.size > 0) {
          idx = Math.max(...slots.keys());
        } else idx = 0;
      }
      let slot = slots.get(idx);
      if (slot === undefined) { slot = { id: "", mappedName: "", name: "", args: "" }; slots.set(idx, slot); }
      if (tcid !== "") slot.id = tcid;
      if (typeof data.tool_name === "string" && data.tool_name.trim() !== "") {
        slot.mappedName = data.tool_name.trim();
        slot.name = restoreTraeV5ToolName(slot.mappedName, fullToOrig) || slot.mappedName;
      }
      let frag = data.arguments_delta;
      if (frag === undefined || frag === null) frag = data.arguments;
      if (typeof frag === "string") slot.args += frag;
      else if (frag !== null && typeof frag === "object") {
        try { slot.args += JSON.stringify(frag); } catch { /* 忽略坏分片 */ }
      }
      return;
    }
    if (ev === "token_usage") { usage = parseTraeV5Usage(data); return; }
    if (ev === "request_completion") {
      finish(typeof data?.finish_reason === "string" && data.finish_reason !== "" ? data.finish_reason : "stop");
      return;
    }
    if (ev === "error" || (data !== null && typeof data === "object" && data.error !== undefined && data.error !== null)) {
      const message = explainTraeError(traeV5ErrorMessage(data), allowedFunctions);
      lastErrorHint = message;
      enqueue(chunk({ content: `\n\n[Trae 错误] ${message}` }));
      return;
    }
    if (ev === "done" || data === "[DONE]") {
      finish(typeof data?.finish_reason === "string" ? data.finish_reason : "stop");
    }
  };

  return new ReadableStream({
    start(controller) {
      controllerRef = controller;
      const pump = async () => {
        try {
          for (const event of initialEvents) emit(event);
          while (!finished && !closed) {
            const { done, value } = await reader.read();
            if (done) break;
            for (const event of parser.push(value)) emit(event);
          }
          if (!finished && !closed) for (const event of parser.end()) emit(event);
          if (!finished) {
            finished = true;
            emitToolCalls();
            if (lastErrorHint !== undefined && lastErrorHint !== "") enqueue(chunk({ content: `\n\n[Trae 提示] ${lastErrorHint.slice(0, 200)}` }));
            enqueue(chunk({}, sawToolCall ? "tool_calls" : "stop"));
            enqueue(encoder.encode("data: [DONE]\n\n"));
            closeStream();
          }
        } catch (error) {
          logger?.warn?.("dsh-trae-connect: upstream stream failed mid-flight", error);
          if (!finished) {
            finished = true;
            const reason = error instanceof Error && error.message !== "" ? error.message : String(error);
            enqueue(chunk({ content: `\n\n[Trae 上游中断] 本轮回答未完成：${reason.slice(0, 200)}。可重试一次。` }));
            enqueue(chunk({}, "error"));
            enqueue(encoder.encode("data: [DONE]\n\n"));
          }
          closeStream();
        }
      };
      if (signal?.aborted === true) { finished = true; closeStream(); return; }
      pump();
    },
    cancel() { finished = true; closed = true; reader.cancel().catch(() => {}); },
  });
}

/**
 * 上游客户端。`chatStream` 发一次 `/api/agent/v5/generate`（Trae CN 现役原生通道），
 * 返回一个**已经把 Trae SSE 翻译成 OpenAI SSE** 的 ReadableStream，
 * 这样 shim 只要 pipe 出去就行。
 */
export function createTraeClient(options) {
  const { logger } = options ?? {};
  const endpoint = (gateway) => `${String(gateway ?? DEFAULT_GATEWAY).replace(/\/+$/, "")}${V5_GENERATE_PATH}`;

  /**
   * 发一次流式请求。
   *
   * 返回 `{ ok: true, response }`（response.body 是 OpenAI SSE）或
   * `{ ok: false, status, kind, message }`。因为 Trae 永远回 HTTP 200 + SSE，
   * 所以这里会先读到**首个有意义的事件**再决定是成功还是失败，避免已经把 200 写出去
   * 才发现是错误。
   */
  async function chatStream(credential, body, signal, beforeSend) {
    const url = endpoint(credential.gateway);
    const { payload, fullToOrig } = buildTraeV5Request(credential, body);
    let response;
    try {
      response = await directFetch(url, {
        method: "POST",
        headers: buildTraeV5Headers(credential),
        beforeSend,
        body: JSON.stringify(payload),
        signal,
      });
    } catch (error) {
      if (signal?.aborted === true) {
        return { ok: false, status: 499, kind: "aborted", message: "客户端已取消" };
      }
      return { ok: false, status: 0, kind: "network", message: `连不上 Trae 网关：${error instanceof Error ? error.message : String(error)}` };
    }
    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("retry-after"));
    if (!response.ok) {
      // 限流已有明确状态，直接保留排期，不因等待错误正文而错过换路窗口。
      if (response.status === 429) {
        void response.body?.cancel().catch(() => {});
        return { ok: false, status: 429, kind: "quota", retryAfterMs, message: "Trae 请求频率超限" };
      }
      const text = await response.text().catch(() => "");
      return { ok: false, status: response.status, kind: response.status === 401 || response.status === 403 ? "auth" : "upstream", message: text.slice(0, 400) };
    }
    if (response.body === null) return { ok: false, status: response.status, kind: "upstream", message: "Trae 返回了空响应体" };

    const reader = response.body.getReader();
    const parser = createSseReader();
    /**
     * 先读到第一个"有意义"的事件：metadata / context_config / history / progress_notice
     * 只是开场的簿记事件，跳过它们但**留在 initialEvents 里**，交给翻译器按顺序处理
     * （parser.push 返回整批事件，丢掉就会丢首片）。首个有意义事件是 error 时直接变成
     * HTTP 错误返回，不让下游先收到 200。整批都要收下，不能找到首个就 break。
     */
    const initialEvents = [];
    let firstSignificant;
    while (firstSignificant === undefined) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const ev of parser.push(value)) {
        if (ev.event === "queue_begin") {
          try { await reader.cancel(); } catch { /* 已关闭 */ }
          return { ok: false, status: 503, kind: "capacity", message: "Trae 上游排队中（queue_begin），已自动切换至其它可用渠道" };
        }
        if (ev.event === "progress_notice") continue;
        initialEvents.push(ev);
        if (firstSignificant === undefined && (["error", "reasoning_delta", "output_text_delta", "tool_call_delta", "request_completion", "done"].includes(ev.event) || ev.data === "[DONE]")) {
          firstSignificant = ev;
        }
      }
    }
    if (firstSignificant === undefined) {
      try { await reader.cancel(); } catch { /* 已关闭 */ }
      return { ok: false, status: 502, kind: "upstream", message: "Trae 流提前结束，没有读到任何事件" };
    }
    if (firstSignificant.event === "error" || (firstSignificant.data !== null && typeof firstSignificant.data === "object" && firstSignificant.data.error !== undefined && firstSignificant.data.error !== null)) {
      try { await reader.cancel(); } catch { /* 已关闭 */ }
      const raw = traeV5ErrorMessage(firstSignificant.data);
      const message = explainTraeError(raw, credential.product?.functions);
      if (/\b(?:exceeded the rate limit|too many requests)\b|rate[\s_-]?limit|限流|请求频率/iu.test(message)) {
        return { ok: false, status: 429, kind: "quota", retryAfterMs, message };
      }
      return { ok: false, status: 502, kind: "upstream", message };
    }
    return { ok: true, response: translateTraeV5(reader, parser, initialEvents, body, signal, fullToOrig, credential.product?.functions, logger) };
  }

  return { chatStream };
}

/**
 * 账号侧客户端：额度（剩余积分）与每日签到。
 *
 * 与推理完全无关的第二个上游 —— 它在 `api.trae.cn` 而不是 `trae-api-cn.mchost.guru`，
 * 走 `/trae/api/v2/**` 命名空间。接口是从 App 的 `out/main.js` 里挖出来的：
 *
 *   fetchCheckinCreditsStatus() → eb("/trae/api/v2/ug/checkin_credits/status","POST",…)
 *   claimCheckinCredits()       → eb("/trae/api/v2/ug/checkin_credits/claim","POST",…)
 *   ide_user_ent_usage          → 额度（consumed_amount / total_amount / consumption_ratio）
 *
 * 全部是**只读或幂等**的账号操作，不碰推理额度：签到是领取、状态是查询。
 */
export function createTraeAccountClient(options) {
  const { logger } = options;
  const TIMEOUT_MS = 20000;
  // 启动期会员预热、面板与池余额共用只读请求。按槽位隔离，不缓存响应或给签到复查复用旧读数。
  const pendingUsage = new Map();
  /** 每账号一套签到设备号，与会话 deviceId 分离（见 checkin-device.js）。 */
  const checkinDevices = options.checkinDevices ?? createCheckinDevices({ logger });

  /** 打一次账号网关。失败一律抛，由调用方决定降级方式。 */
  async function post(credential, path, label) {
    const base = String(credential.accountBase || DEFAULT_ACCOUNT_BASE).replace(/\/+$/, "");
    let response;
    try {
      response = await directFetch(`${base}${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Cloud-IDE-JWT ${credential.token}`,
          "x-ide-token": credential.token,
          // 写接口（claim）会校验它；缺失时回 9004「order parameters are incorrect」，
          // 而只读接口（额度、签到状态）不校验 —— 所以漏了它只会在点击签到时才暴露。
          ...(credential.deviceId ? { "x-device-id": credential.deviceId } : {}),
        },
        body: JSON.stringify({ req_source: credential.product?.reqSource ?? TRAE_REQ_SOURCE }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(`${label} 连不上 ${base}：${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text().catch(() => "");
    if (!response.ok) throw new Error(`${label} 返回 HTTP ${response.status}：${text.slice(0, 200)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`${label} 返回的不是 JSON：${text.slice(0, 200)}`);
    }
  }

  /** 数字字段的宽容读取：非有限数或负数一律当缺失。 */
  const num = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);

  return {
    /**
     * 剩余积分。
     *
     * Trae 只给「已消耗 / 总额」，剩余要自己减 —— 实测 `usage_summary` 里没有 remain 字段。
     * 拿不到 usage_summary 时抛，由状态文档降级成 `creditsError`，不影响签到等信息。
     */
    async fetchCredits(credential, { fresh = false } = {}) {
      const read = () => post(credential, ENTITLEMENT_USAGE_PATH, "额度");
      const key = createHash("sha256").update(JSON.stringify([credential.accountBase, credential.userId,
        credential.deviceId, credential.product?.reqSource, credential.token])).digest("hex");
      if (fresh) pendingUsage.delete(key);
      const doc = await singleFlight(pendingUsage, key, read);
      const summary = doc?.usage_summary;
      const total = num(summary?.total_amount);
      const consumed = num(summary?.consumed_amount);
      if (total === undefined && consumed === undefined) throw new Error("额度接口没有返回 usage_summary");
      // 相减会带出浮点毛刺（4250 - 3429.47 = 820.5300000000002），
      // 在源头就收敛到 2 位 —— 服务端给的本就是两位小数。
      const remain = total !== undefined && consumed !== undefined
        ? Math.max(0, Math.round((total - consumed) * 100) / 100)
        : undefined;
      const packs = Array.isArray(doc?.user_entitlement_pack_list) ? doc.user_entitlement_pack_list : [];
      const accounts = [];
      const nowMs = Date.now();
      for (const p of packs) {
        if (!p || typeof p !== "object") continue;
        const b = p.entitlement_base_info ?? {};
        if (b?.ent_status !== undefined && b.ent_status !== 0) continue;
        const limit = num(b?.quota?.credits_limit);
        if (limit === undefined || limit <= 0) continue;
        const used = num(p?.usage?.credits_amount) ?? 0;
        const packRemain = Math.max(0, Math.round((limit - used) * 100) / 100);
        const exp = creditTime(p?.expire_time) ?? creditTime(b?.end_time);
        if (exp !== undefined && exp <= nowMs) continue;
        accounts.push({
          packageName: typeof p.display_desc === "string" && p.display_desc !== "" ? p.display_desc : (p.group_name || "Trae 积分包"),
          size: limit,
          remain: packRemain,
          ...(exp === undefined ? {} : { endTimeMs: exp }),
        });
      }
      const userIdentities = detectTraeUserIdentities(doc);
      return {
        total,
        consumed,
        remain,
        ratio: num(summary?.consumption_ratio),
        isCreditsBilling: doc?.is_credits_billing === true,
        unlimited: false,
        ...(accounts.length > 0 ? { accounts } : {}),
        ...(userIdentities !== undefined ? { userIdentities } : {}),
      };
    },

    /** 签到状态。`credits` 是今天签到可得，`extraCredits` 是额外奖励。 */
    async fetchCheckinStatus(credential) {
      const doc = await post(credential, CHECKIN_STATUS_PATH, "签到状态");
      return {
        enable: doc?.enable === true,
        checkedIn: doc?.checked_in === true,
        didCheckedIn: doc?.did_checked_in === true,
        credits: num(doc?.credits),
        extraCredits: num(doc?.extra_credits),
        code: typeof doc?.code === "number" ? doc.code : undefined,
      };
    },

    /**
     * 领取当日签到积分。
     *
     * 返回归一化的 `{state}`：`claimed` / `already-claimed` / `disabled` / `failed`。
     * 先读一次状态是为了区分「刚领到」和「今天已经领过」—— claim 接口本身
     * 只回 `{code, message}`，重复领取时 code 非 0 但语义是"今天领过了"，
     * 光看 code 分不出来。
     */
    /**
     * 换成签到专用设备号再打请求：会话 deviceId 与签到 x-device-id 是两套号。
     */
    checkinCredential(credential) {
      const accountKey = String(credential.userId ?? "");
      const deviceId = checkinDevices.get(accountKey, credential.deviceId);
      if (deviceId === "" || deviceId === credential.deviceId) return credential;
      return { ...credential, deviceId };
    },

    /**
     * 领取当日签到积分。
     *
     * 返回归一化的 {state}：claimed / already-claimed / disabled / failed。
     *
     * 三层事实（2026-11-25 实测确认）：
     *   1. checked_in 是账号级 —— 该号今天领没领；
     *   2. did_checked_in 是设备级 —— 这台设备今天签没签；
     *   3. 每人每天封顶 100 —— 同号换再多设备号也只会回 code 0 空转。
     *
     * 流程：先用本账号的签到设备号读状态 → 没签才 claim → 碰到 9074/9095
     * （设备门）就换一个新号重试一次 → 成功后比余额增量，把"code 0 但没到账"
     * 明确标出来，而不是假报成功。
     */
    async claimDailyCheckin(credential) {
      if (typeof credential.deviceId !== "string" || credential.deviceId === "") {
        return {
          state: "failed",
          message: "凭据快照里没有设备号，签到会被服务端拒绝；请在宿主重跑 scripts/export-trae-plain.mjs",
        };
      }
      const accountKey = String(credential.userId ?? "");
      const scoped = (id) => ({ ...credential, deviceId: id });
      const readStatus = async (id) => {
        try {
          return await this.fetchCheckinStatus(scoped(id));
        } catch {
          return undefined;
        }
      };
      let deviceId = checkinDevices.get(accountKey, credential.deviceId);
      const before = await readStatus(deviceId);
      if (before?.enable === false) return { state: "disabled", message: "Trae 当前未开放签到" };
      if (before?.checkedIn === true) return { state: "already-claimed", checkin: before };

      let remainBefore;
      try {
        remainBefore = (await this.fetchCredits(scoped(deviceId), { fresh: true }))?.remain;
      } catch {
        remainBefore = undefined;
      }

      let last = { state: "failed", message: "签到未执行" };
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const doc = await post(scoped(deviceId), CHECKIN_CLAIM_PATH, "签到");
        if (typeof doc?.code === "number" && doc.code !== 0) {
          last = {
            state: "failed",
            code: doc.code,
            message: typeof doc?.message === "string" ? doc.message : "业务码 " + doc.code,
          };
          if (attempt === 0 && CHECKIN_DEVICE_GATE_CODES.has(doc.code)) {
            deviceId = checkinDevices.rotate(accountKey, deviceId);
            continue;
          }
          return last;
        }
        const after = await readStatus(deviceId);
        let remainAfter;
        try {
          remainAfter = (await this.fetchCredits(scoped(deviceId), { fresh: true }))?.remain;
        } catch {
          remainAfter = undefined;
        }
        const out = { state: "claimed", checkin: after };
        if (typeof remainBefore === "number" && typeof remainAfter === "number") {
          const credited = Math.round((remainAfter - remainBefore) * 100) / 100;
          out.credited = credited;
          if (credited === 0) out.note = "服务端返回成功但余额未增加：该账号今天已经领过了";
        } else {
          // ux-v45：余额读不到时不再静默放过 —— code 0 只代表请求被接受，
          // 「有没有真加额度」只能靠 remaining 增量判断。这里显式标注未校验，
          // 免得面板把一次未核实的 claim 当成确定到账。
          out.note = "服务端返回成功，但余额接口读不到，本次未校验到账（code 0 不等于真到账）";
        }
        return out;
      }
      return last;
    },
  };
}

/**
 * 倍率注册表客户端 —— 运行时现取每个模型的消耗倍率。
 *
 * 端点 `POST {gateway}/api/ide/v1/batch_get_detail_param`（与推理同网关，
 * 命名空间是 `/api/ide/v1/**`）。请求体照抄 App 的抓包，响应约 1.4 MB。
 *
 * ## 三个头，一个都不能少（实测矩阵）
 *
 * | 头 | 缺失/异常时的表现 |
 * |---|---|
 * | `X-Ide-Token` | 401 + `code:1001` |
 * | `X-App-Id` | 200，但正文只剩 **1304 B**（空壳，没有任何 config） |
 * | `X-Ide-Version-Code` | 见下 —— **静默降级**，最坑 |
 *
 * `X-Ide-Version-Code` 不是一个"版本校验"头，而是**配置注册表的筛选键**：
 *
 * ```
 * 1227681842690 (凭据里的 buildId) → 200, 1.45 MB, 302 条 config   ← 正确取值
 * 20260912      (App 抓包里的值)    → 200, 1.45 MB
 * 20260101                          → 200, 0.12 MB（只回一部分）
 * 1 / 不带                          → 200, 6.5 KB（空壳）
 * 非数字                             → 400
 * ```
 *
 * 也就是说用错值**不会报错**，只会拿到一份看似正常、实则没有 `function_configs`
 * 的文档 —— 表现就是"倍率全空"。所以这里取凭据里的 `appVersionCode`（就是
 * product.json 的 buildId），而不是另设一个魔法常量。
 *
 * ## 取值路径
 *
 * ```
 * function_configs[].config_info_list[]
 *   ├─ config_name                          → 模型 id（与 models.json 的 id 同名）
 *   ├─ display_contact_config.consumption_rate.data.rate        → 倍率
 *   ├─ display_contact_config.discount.data.consumption_rate    → 会员折扣价
 *   └─ display_contact_config.activity_discount.data.current.consumption_rate → 活动价
 * ```
 *
 * `display_contact_config` 是**字符串化的 JSON**（不是对象），要先解一层。
 * 同一个模型会出现在多个 function 下，取值完全一致（实测 81 个模型 0 冲突）。
 */

/** 把 `display_contact_config` 这类"JSON 藏在字符串里"的字段解出来。 */
export function parseEmbeddedJson(value) {
  if (typeof value === "object" && value !== null) return value;
  if (typeof value !== "string" || value.trim() === "") return undefined;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 倍率的宽容读取：非有限数一律当缺失（上游会用 `null` 表示"无活动价"）。
 *
 * 同时容忍数字串（`"0.78"`）—— 上游同一份文档里 `rate` 是 number，
 * 但这类"配置下发"接口换个版本改成字符串是很常见的事，而 trae 的倍率一旦读不出来
 * 只会静默消失、不会报错，所以这里宁松勿紧（与 qoder 的 `toNumber` 一致）。
 */
function rateNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

/**
 * 从注册表文档里抽出 `id → {rate, rateDiscount, rateActivity}`。
 *
 * 纯函数，不碰网络 —— 自检脚本直接喂一份抓包文档就能验，见
 * `scripts/trae-rates-selftest.mjs`。
 */
export function parseRateRegistry(doc) {
  const map = new Map();
  const configs = Array.isArray(doc?.function_configs) ? doc.function_configs : [];
  for (const fn of configs) {
    const list = Array.isArray(fn?.config_info_list) ? fn.config_info_list : [];
    for (const entry of list) {
      const id = typeof entry?.config_name === "string" ? entry.config_name.trim() : "";
      if (id === "") continue;
      const contact = parseEmbeddedJson(entry?.display_contact_config);
      if (contact === undefined) continue;

      // `consumption_rate.data.rate` 是当前生效倍率。少数只有会员折扣、没有
      // consumption_rate 的模型（如 glm-5.3）要退回折扣块里的原价，否则整条会丢。
      const discountData = parseEmbeddedJson(contact?.discount)?.data ?? contact?.discount?.data;
      const activityData = parseEmbeddedJson(contact?.activity_discount)?.data ?? contact?.activity_discount?.data;
      const accessData = parseEmbeddedJson(contact?.access)?.data ?? contact?.access?.data;
      const identityList = Array.isArray(accessData?.identity_list)
        ? accessData.identity_list.filter((n) => typeof n === "number" && Number.isFinite(n))
        : undefined;
      const rate = rateNumber(parseEmbeddedJson(contact?.consumption_rate)?.data?.rate)
        ?? rateNumber(discountData?.original_consumption_rate)
        ?? rateNumber(discountData?.consumption_rate);
      const rateDiscount = rateNumber(discountData?.consumption_rate);
      const rateActivity = rateNumber(activityData?.current?.consumption_rate);
      if (rate === undefined && rateDiscount === undefined && rateActivity === undefined && !(identityList && identityList.length > 0)) continue;
      // 先到先得：跨 function 取值一致，真出现冲突时不该由遍历顺序决定显示。
      if (!map.has(id)) {
        map.set(id, {
          id,
          rate,
          rateDiscount,
          rateActivity,
          ...(identityList && identityList.length > 0 ? { identityList } : {}),
        });
      }
    }
  }
  return map;
}

export function createTraeRateClient(options) {
  const { logger } = options;

  /**
   * 一次注册表请求。
   *
   * ⚠️ **必须分批**：`functions` 数组长度对上游延迟的影响是**非线性**的 —— 实测
   * 同一份凭据、同一批模型，CN 侧 9 个 function 约 10 s 回全量，12 个就要 60 s 以上
   * 直接超时（而且**不是慢、是整条请求被上游掐住**）。一次全查历史上是
   * 「偶发拿不到倍率」的根因。
   *
   * 分批后单批小、失败只丢那一批的模型，其余照常返回；比整份失败要好得多。
   */
  async function fetchOne(credential, functions, signal) {
    const base = String(credential.gateway || DEFAULT_GATEWAY).replace(/\/+$/, "");
    const url = `${base}${DETAIL_PARAM_PATH}`;
    const body = {
      functions: [...functions],
      agent_type: '',
      current_config_info: { config_name: '', is_custom_model: false },
      mode_type: 0,
      access_type: 1,
      ab_force_vids: '',
      ab_autotest_advanced_mode: 0,
      show_custom_model: true,
    };
    let response;
    try {
      response = await directFetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "*/*",
          "X-Ide-Token": credential.token,
          "X-App-Id": credential.appId || DEFAULT_APP_ID,
          // 必须是**当前产品**的真实 buildId（现役 CN=1238630385922、旧 SOLO=1227681842690）；
          // 用小值或拿错产品的值都会静默降级成空壳（见上方矩阵）。
          "X-Ide-Version-Code": String(credential.appVersionCode ?? credential.product?.appVersionCode ?? TRAE_PRODUCTS[TRAE_DEFAULT_PRODUCT].appVersionCode),
          ...(credential.deviceId ? { "X-Device-Id": credential.deviceId } : {}),
          "User-Agent": "TraeClient/TTNet",
        },
        body: JSON.stringify(body),
        signal: signal ?? AbortSignal.timeout(RATE_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(`倍率注册表连不上 ${base}：${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text().catch(() => "");
    if (!response.ok) throw new Error(`倍率注册表返回 HTTP ${response.status}：${text.slice(0, 200)}`);
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new Error(`倍率注册表返回的不是 JSON：${text.slice(0, 200)}`);
    }
    return parseRateRegistry(doc);
  }

  return {
    /**
     * 打注册表拿倍率表：按 {@link RATE_QUERY_CHUNK} 分批、顺序合并。
     *
     * 失败一律抛 —— 由调用方决定降级（保留上一次的值），这里不吞。
     * 但**单批失败不影响其它批**：只有第一批就失败（多半是 token 或 buildId 不对）
     * 才整体抛，否则返回已经拿到的那部分，界面上就是"部分模型有倍率"而不是整列空白。
     */
    async fetchRates(credential, functions, signal) {
      const list = Array.isArray(functions) && functions.length > 0
        ? [...new Set(functions.filter((n) => typeof n === "string" && n.trim() !== "").map((n) => n.trim()))]
        : defaultRateFunctions(credential?.product);
      const merged = new Map();
      let failures = 0;
      for (let i = 0; i < list.length; i += RATE_QUERY_CHUNK) {
        const chunk = list.slice(i, i + RATE_QUERY_CHUNK);
        try {
          const part = await fetchOne(credential, chunk, signal);
          for (const [id, value] of part) if (!merged.has(id)) merged.set(id, value);
        } catch (error) {
          failures += 1;
          logger?.warn?.(`dsh-trae-connect: 倍率分批 ${i / RATE_QUERY_CHUNK + 1}（${chunk.join(",")}）失败 — ${briefMessage(error)}`);
          // 一批都没成 → 直接抛，让调用方走"沿用上一次的值"那条路，
          // 别把「一次网络抖」显示成「这个渠道没有倍率」。
          if (merged.size === 0) throw error;
        }
      }
      if (merged.size === 0) {
        // 最常见的成因是 X-Ide-Version-Code 被降级（200 + 6.5 KB 空壳）——
        // 把它写进错误信息，省得下次再去比对整份响应。
        throw new Error("倍率注册表没有返回任何 consumption_rate（多半是 X-Ide-Version-Code 被降级，检查凭据里的 appVersionCode 与产品是否匹配）");
      }
      logger?.info?.(`dsh-trae-connect: 倍率已刷新，上游给出 ${merged.size} 个模型的消耗倍率${failures > 0 ? `（${failures} 批失败）` : ""}`);
      return merged;
    },
  };
}

/** 逐字节喂入的 SSE 读取器：`event:<name>\n` + `data:<json>\n\n`。 */
export function createSseReader() {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";
  const dataLines = [];
  const pending = [];

  const flush = () => {
    if (eventName === "" && dataLines.length === 0) return;
    const raw = dataLines.join("\n");
    let data;
    try { data = JSON.parse(raw); } catch { data = raw; }
    if (raw !== "" || eventName !== "") pending.push({ event: eventName || "message", data });
    eventName = "";
    dataLines.length = 0;
  };

  return {
    push(bytes) {
      buffer += decoder.decode(bytes, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line === "") { flush(); continue; }
        if (line.startsWith("event:")) { eventName = line.slice(6).trim(); continue; }
        if (line.startsWith("data:")) { dataLines.push(line.slice(5).replace(/^ /, "")); continue; }
      }
      const out = pending.slice();
      pending.length = 0;
      return out;
    },
    /**
     * 流结束时的收尾（2026-10-08 加）。
     *
     * 事件分隔靠空行（`\n\n`），所以最后一个事件**没有尾随换行**时会被一直留在
     * `buffer` 里 —— 实测 `"event: a\ndata: 1"` 返回 `[]`，那个事件永久丢失。
     * 上游正常收尾时会给 `done`，但**被截断的流**正是最容易缺尾随空行的情况，
     * 而丢掉的又恰恰可能是 `done`（真实 `finish_reason` 随之被兜底改写成 `stop`）。
     *
     * 这里把残留的最后一行按普通行处理并 flush 一次；同时冲掉 `TextDecoder`
     * 里可能挂着的半个多字节字符（`decode()` 不带 stream 即为终态）。
     */
    end() {
      buffer += decoder.decode();
      const tail = buffer.replace(/\r$/, "");
      buffer = "";
      if (tail !== "") {
        if (tail.startsWith("event:")) eventName = tail.slice(6).trim();
        else if (tail.startsWith("data:")) dataLines.push(tail.slice(5).replace(/^ /, ""));
      }
      flush();
      const out = pending.slice();
      pending.length = 0;
      return out;
    },
    pending() {
      const out = pending.slice();
      pending.length = 0;
      return out;
    },
  };
}

//#endregion
//#region 回环 shim

function writeOpenAIError(res, status, code, message) {
  writeJson(res, status, { error: { message, type: code, code } });
}

/**
 * 回环 OpenAI shim。与 WorkBuddy 那条同构：随机端口 + 随机 bearer，
 * 只服务三个路由；上游换成 Trae 客户端，并把 Trae SSE 转成 OpenAI SSE。
 */
export function createTraeShim(options) {
  const { store, client, catalog } = options;
  const logger = options.logger;
  /** 每次启动一个新的共享密钥；只在本机回环上使用。 */
  const SHARED_SECRET = randomBytes(32).toString("base64url");

  function bearerOk(req) {
    const header = req.headers.authorization;
    if (typeof header !== "string") return false;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match === null) return false;
    const a = Buffer.from(match[1]);
    const b = Buffer.from(SHARED_SECRET);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  const server = createServer((req, res) => { handle(req, res); });
  const ready = new Promise((resolve, reject) => {
    server.once("listening", () => resolve());
    server.once("error", reject);
  });
  server.listen(0, "127.0.0.1");
  const baseUrl = () => {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("dsh-trae-connect: shim 没有监听地址");
    return `http://127.0.0.1:${address.port}`;
  };

  async function handle(req, res) {
    try {
      if (!hostIsLoopback(req.headers.host)) { writeOpenAIError(res, 403, "host_not_allowed", "Host 必须是回环地址"); return; }
      if (!originIsLoopback(req.headers.origin)) { writeOpenAIError(res, 403, "origin_not_allowed", "Origin 必须是回环地址"); return; }
      if (!bearerOk(req)) { writeOpenAIError(res, 401, "unauthorized", "Authorization bearer 缺失或不匹配"); return; }
      const url = req.url ?? "/";
      if (req.method === "GET" && (url === "/healthz" || url === "/healthz/")) { writeJson(res, 200, { ok: true }); return; }
      if (req.method === "GET" && (url === "/v1/models" || url === "/v1/models/")) {
        writeJson(res, 200, { object: "list", data: catalog.current().map((m) => ({ id: m.id, object: "model", created: 0, owned_by: TRAE_PROVIDER })) });
        return;
      }
      if (req.method === "POST" && (url === "/v1/chat/completions" || url === "/v1/chat/completions/")) { await chatCompletions(req, res); return; }
      writeOpenAIError(res, 404, "not_found", `no such route: ${req.method} ${url}`);
    } catch (error) {
      if (!res.headersSent) writeOpenAIError(res, 500, "internal", String(error));
      else res.end();
    }
  }

  async function chatCompletions(req, res) {
    if (typeof req.headers["content-type"] !== "string" || !req.headers["content-type"].toLowerCase().includes("application/json")) {
      writeOpenAIError(res, 415, "unsupported_media_type", "Content-Type 必须是 application/json");
      return;
    }
    let credential;
    try {
      credential = await store.resolve();
    } catch (error) {
      writeOpenAIError(res, 401, "not_signed_in", error instanceof Error ? error.message : String(error));
      return;
    }
    let request;
    try {
      request = JSON.parse((await readBody(req)).toString("utf8"));
    } catch {
      writeOpenAIError(res, 400, "invalid_json", "请求体不是合法 JSON");
      return;
    }
    const settings = options.settings();
    const decoded = decodeModelId(request.model, settings.function, settings.functions);
    const controller = new AbortController();
    abortOnClientDisconnect(res, controller);
    /**
     * 把 pi-ai 下发的档位反查回 Trae 的线上值。
     *
     * pi-ai 依据模型的 `thinkingLevelMap` 把 UI 档位映射成 wire 值写进请求体
     * （`reasoningEffort` → `reasoning_effort`），而 Trae 只认
     * `light`/`high`/`extra_high`。未选择（或选了但映射不到）时回退目录默认档：
     * 快照的 `reasoning_effort_config.default_level` 是上游给的默认（逐
     * 模型 × function 不同），主动发出来 —— 不发的话走"服务端默认档"，
     * 那个默认不受插件控制、也和 UI 展示的目录声明脱节。
     *
     * ⚠️ **`default_level` 已经是 Trae 的线上拼写，不能再过一层 `LEVEL_TO_TRAE_EFFORT`。**
     * 那张反向表的键是 pi-ai 档位（low/high/xhigh），拿 `extra_high` 去查只会得到
     * `undefined` —— 于是默认档为 `extra_high` 的模型（GLM-5.3 系、Kimi-K2.8/K3）
     * 和 `light` 的模型全部丢掉默认档，唯独 `high` 因为两边同名而"看起来是好的"。
     * 这里只做一件事：确认它确在该模型声明的 options 里（不在就别发，宁缺毋错）。
     */
    const level = typeof request.reasoning_effort === "string" && request.reasoning_effort !== "" ? request.reasoning_effort : undefined;
    const tokensInfo = catalog.current().find((m) => m.id === decoded.model);
    const fn = decoded.functionName;
    const effortCfg = tokensInfo?.reasoningByGroup?.[fn];
    const declaredOptions = Array.isArray(effortCfg?.options) ? effortCfg.options : [];
    const defaultWire = effortCfg?.support_thinking === true
      && typeof effortCfg.default_level === "string"
      && declaredOptions.includes(effortCfg.default_level)
      ? effortCfg.default_level
      : undefined;
    const effort = (level === undefined ? undefined : LEVEL_TO_TRAE_EFFORT.get(level)) ?? defaultWire;
    /**
     * Max 模式（更大上下文）按 (模型 × function) 的目录声明决定：
     * `contextWindowByGroup[fn].max` 存在且 > dev 窗口，说明该模型在当前
     * function 下有「更大上下文(Max)」档。
     *
     * 何时实际启用：请求的 max_tokens 超过 dev 窗口 ⇒ 对话确实需要大窗口。
     * 实测（2026-10-06 抓包 Trae 客户端）：Max 开启后请求带
     * prompt_max_tokens=936000（1M 的 93.6%）+ persist_meta.strategy="max"。
     */
    const groupTokens = tokensInfo?.contextWindowByGroup?.[decoded.functionName];
    const devWindow = Number.isFinite(groupTokens?.dev) && groupTokens.dev > 0
      ? groupTokens.dev
      : tokensInfo?.contextWindow;
    const maxWindow = Number.isFinite(groupTokens?.max) && groupTokens.max > 0 ? groupTokens.max : undefined;
    const requested = Number.isFinite(request.max_tokens) ? request.max_tokens : 0;
    const maxMode = maxWindow !== undefined
      && Number.isFinite(devWindow) && devWindow > 0
      && maxWindow > devWindow
      && requested > devWindow;
    const promptMaxTokens = maxMode ? Math.floor(maxWindow * 0.936) : undefined;
    const result = await client.chatStream(credential, {
      model: decoded.model,
      function: decoded.functionName,
      /**
       * v5 原生通道吃 OpenAI 原味 messages：system/developer 进 raw_rules，其余按
       * 角色内联进 transcript（见 buildTraeV5Request）。不再走 toTraeMessages ——
       * 那是给 v3 数组 content 形状用的。
       */
      messages: request.messages,
      maxTokens: request.max_tokens,
      effort,
      maxMode,
      promptMaxTokens,
      /**
       * 工具定义必须一路带到上游，否则模型看不到有工具可用 ——
       * 这正是「Trae 下工具调用漏成文本 / 回合空转」的根因。
       * 转换与上游契约（`parameters` 必须是 JSON 字符串）见 `toTraeTools`。
       *
       * （2026-10-08 收口）原先这里的 `settings.toolsEnabled ? … : undefined`
       * 是一个**不可达的分支**：开关的配置通道已关闭（见本文件「配置」段注释），
       * `toolsEnabled` 恒为 true，所以条件恒真 —— 现在直接表达恒定行为。
       * 这也顺带修正了一个误导：README/注释曾把它当成"退回纯聊天"的逃生阀，
       * 实际那个阀门从来拧不动。
       */
      tools: toTraeTools(request.tools),
      toolChoice: request.tool_choice,
    }, controller.signal, shimFreeCheck(req));

    if (!result.ok) {
      const status = result.status === 429 ? 429 : result.kind === "auth" ? 401 : result.kind === "capacity" ? 503 : 502;
      if (status === 429 && result.retryAfterMs > 0) res.setHeader("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
      writeOpenAIError(res, status, result.kind, `trae upstream (http ${result.status}): ${result.message.slice(0, 500)}`);
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    let sawDone = false;
    const body = Readable.fromWeb(result.response);
    body.on("data", (chunk) => { if (chunk.includes("[DONE]")) sawDone = true; });
    body.on("error", (error) => {
      logger?.warn?.("dsh-trae-connect: 上游流中断", error);
      if (!sawDone && res.writable) res.end("data: [DONE]\n\n");
    });
    body.pipe(res);
  }

  return {
    ready,
    baseUrl,
    token: () => SHARED_SECRET,
    close: () => new Promise((resolve, reject) => {
      server.close(() => resolve());
      server.closeAllConnections();
      server.once("error", reject);
    }),
  };
}

//#endregion
//#region 适配器

/** 组装 pi-ai 的 provider + DSH 的 adapter。 */
/**
 * [dsh-connect] 面板下发的"禁用模型"钩子：`(providerId) => 要隐藏的模型 id[]`。
 *
 * provider 自己不知道面板的存在；lib/index.js 在启动时用 setExternalHidden 注入，
 * 未注入时视为"不隐藏"。每次构建模型列表时重新调用，所以用户在面板里改完立即生效。
 */
let externalHidden = () => [];
export function setExternalHidden(fn) {
  externalHidden = typeof fn === "function" ? fn : () => [];
}

/** [dsh-pool] picker 专用隐藏钩子：池启用时把本渠道分组从会话选择器整体收起。 */
let pickerHidden = () => [];
export function setPickerHidden(fn) {
  pickerHidden = typeof fn === "function" ? fn : () => [];
}

/**
 * [dsh-pool] 只在「给选择器列模型」(listModels) 时叠加 pickerHidden()；
 * buildModels() / models() 不经此类，registerPoolRoute 的候选不受影响 ——
 * 否则池启用会让 route.models() 变空、跨渠道合并与转发全断。
 */
class TraePiAiAdapter extends PiAiAdapter {
  constructor(options) {
    super(options);
    this.pickerHidden = typeof options.pickerHidden === "function" ? options.pickerHidden : () => [];
  }
  async listModels(provider) {
    const models = await super.listModels(provider);
    const isHidden = hiddenMatcher(this.pickerHidden());
    return models.filter((model) => !isHidden(model.id));
  }
}

export function createTraeAdapter(options) {
  const { shim, catalog } = options;
  const providerId = options.providerId ?? TRAE_PROVIDER;
  const displayName = options.displayName ?? TRAE_DISPLAY_NAME;
  /** [dsh-connect] 面板禁用的模型 id（每次构建列表时重读，改完立即生效）。 */
  const hidden = options.hidden ?? (() => []);

  /**
   * 把倍率挂到模型名上：`DeepSeek-V4-Pro` → `DeepSeek-V4-Pro · x0.72`。
   *
   * DSH 0.1.5 的模型下拉（dsh-client-ui-model-selection）只渲染 `model.name`
   * （`modelLabel = currentChoice?.model.name`，列表项也是 `children: model.name`），
   * `description` 根本不读 —— 想让每个模型都看到倍率，只能挂在名字上。
   *
   * 倍率本身是运行时从 `batch_get_detail_param` 现取的（见 `createCatalog` 的 rates 层），
   * 拿不到就原样返回，不硬凑。写法与面板的 `modelRate()` 对齐 —— trae 给的是数字，
   * 所以用 `x0.72` 而不是 qoder 那种 `0.5×`。
   */
  function withRateName(info) {
    const rate = info.rate;
    const text = typeof rate === "number" && Number.isFinite(rate) ? `x${rate}` : undefined;
    return text === undefined ? info.name : `${info.name} · ${text}`;
  }

  /**
   * 某个模型在**当前 function 下**支持的思考档位，转成 pi-ai 的 `thinkingLevelMap`。
   *
   * 为什么按 function 取：档位是 `(模型 × function)` 配对下发的。同一个
   * `deepseek-v4.1-flash` 在 `solo_agent_lite` 下有 light/high/extra_high，
   * 在 `solo_work_lite` 下 `support_thinking=false`。取错槽位就会得出
   * "这个模型不支持档位"的错误结论。
   *
   * 支持的档位集合从 {@link TRAE_EFFORT_TO_LEVEL} 生成：该表里出现过、且**被服务端
   * 声明**的线上值才映射成对应级；其余一律 `null`。置 null 而非省略是有意的 ——
   * pi-ai 对"缺失键"与"null"的处理不对称：缺失会被当成支持并用默认值。
   */
  function reasoningFieldsFor(info, fn) {
    const byGroup = info?.reasoningByGroup;
    const cfg = byGroup !== undefined && typeof byGroup === "object" ? byGroup[fn] : undefined;
    const declared = new Set(Array.isArray(cfg?.options) ? cfg.options : []);
    if (cfg?.support_thinking !== true || declared.size === 0) return { reasoning: false };
    const levels = { off: null, minimal: null, low: null, medium: null, high: null, xhigh: null, max: null };
    for (const [wire, level] of Object.entries(TRAE_EFFORT_TO_LEVEL)) {
      levels[level] = declared.has(wire) ? wire : null;
    }
    return { reasoning: true, thinkingLevelMap: levels };
  }

  /**
   * 某模型在当前 function 下的上下文窗口。
   *
   * 目录按 (模型 × function) 配对下发的又一例：`deepseek-v4.1-flash` 在
   * `solo_agent_lite` 是 {dev:200000, max:1000000}，在 `solo_work_lite` 只有
   * {dev:200000}。早期导出按模型名去重、只留一个数，1M 那份被 work 组覆盖丢失
   * —— 用户在 Trae 客户端看得到「更大上下文扩至 1M」，插件里却只有 200k。
   * 有 `max` 用 max（上游按它计费/放行），否则退回模型级字段。
   */
  function contextWindowFor(info, fn) {
    const g = info?.contextWindowByGroup?.[fn];
    if (Number.isFinite(g?.max) && g.max > 0) return g.max;
    if (Number.isFinite(g?.dev) && g.dev > 0) return g.dev;
    return Number.isFinite(info?.contextWindow) && info.contextWindow > 0 ? info.contextWindow : 128000;
  }

  const buildModels = () => {
    const baseUrl = `${shim.baseUrl()}/v1`;
    // hiddenMatcher 返回的是判定函数（(id) => boolean），按函数调用。
    // 曾把它当 Set 调 .has() —— 每次构建列表都抛 TypeError，选择器里整个渠道消失。
    const isHidden = hiddenMatcher(hidden());
    const fn = options.settings().function;
    return catalog.current().filter((info) => !isHidden(info.id)).map((info) => ({
      id: info.id,
      // 倍率挂在名字上：模型下拉只渲染 `name`（理由见 withRateName）。
      name: withRateName(info),
      api: "openai-completions",
      provider: providerId,
      baseUrl,
      input: info.supportsImages === true ? ["text", "image"] : ["text"],
      ...reasoningFieldsFor(info, fn),
      cost: NO_COST,
      /**
       * 上下文窗口按当前 function 取目录声明（与档位同一教训：目录是
       * (模型 × function) 配对的）。声明里有更大的 `max`（Max 模式档）时
       * 直接上报 max —— pi-ai 会按它裁剪上下文，长会话才不会在 200k 被截。
       * 请求侧 shim 再依据 max_tokens 是否超 dev 窗口决定是否带 Max 标记
       * （见 chatStream 里的 maxMode / promptMaxTokens）。
       */
      contextWindow: contextWindowFor(info, fn),
      maxTokens: info.maxTokens,
      ...(Number.isFinite(info.rate) ? { rate: info.rate } : {}),
      compat: { maxTokensField: "max_tokens" },
    }));
  };

  const provider = {
    ...createProvider({
      id: providerId,
      name: displayName,
      auth: {
        apiKey: {
          name: "Trae 会话 JWT（由 export-trae-plain.mjs 快照提供）",
          async resolve({ credential }) {
            const apiKey = credential?.key;
            return apiKey === undefined || apiKey.length === 0 ? undefined : { auth: { apiKey }, source: "Trae" };
          },
        },
      },
      models: buildModels(),
      api: openAICompletionsApi(),
    }),
    getModels: () => buildModels(),
  };

  const profile = {
    provider: providerId,
    displayName,
    streamIdleTimeoutMs: TRAE_STREAM_IDLE_TIMEOUT_MS,
    retryPolicy: resolveRetryPolicy(undefined, "dsh-trae-connect retryPolicy"),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    ...REQUEST_IMAGE_BUDGETS,
    piProvider: provider,
  };
  let profiles = new Map([[providerId, profile]]);
  return {
    /**
     * 附件服务解析器 —— **带图会话能跑通全靠它**。
     *
     * 宿主 `dsh-llm-pi-ai` 在把请求交给 pi-ai 之前会先问这个函数要附件仓库：
     *
     * ```js
     * const attachments = containsImage ? this.config.resolveAttachments?.() : undefined;
     * if (containsImage && attachments === undefined)
     *   throw new LlmError("pi-ai image input requires the durable attachment service", "UNSUPPORTED_CONTENT");
     * ```
     *
     * 不传就是 `undefined`，于是**任何**带图片的请求都在这里被拒，请求根本到不了
     * Trae 上游 —— 表现为「模型明明标着 multimodal 却报 UNSUPPORTED_CONTENT」，很容易
     * 误判成模型不支持读图。WorkBuddy provider 一直是好的，正是因为它建 adapter 时把
     * 这行传了进去；Trae / Qoder 两路一直漏了，所以只有它们报错（2026-10-07 定位）。
     *
     * `optionalService(ctx, "attachments")` 在本插件这一层能取到服务：`dsh-base` 声明了
     * `id: attachment-local`，且三个渠道共用同一个 ctx（见 lib/index.js 的 `mod.apply(ctx, {})`）。
     * 套 `withLegacyImageBudget` 是为跨版本安装兜底（pi-ai 与附件服务的两代契约在
     * `readImageRequest` 的第二个参数上不一致）；同代 store 上它是 no-op，恒定套用安全。
     *
     * 参考实现：dingminhua/dsh-connect-trae `src/index.ts` 同一写法。
     *
     * 注：这段说明刻意放在 `new PiAiAdapter(` **外面** —— 放进实参里会让
     * `probes/verify-attachment-wiring.mjs` 把注释里的同名字符串当成接线证据。
     */
    adapter: new TraePiAiAdapter({
      profiles: () => profiles,
      auth: INERT_AUTH,
      resolveApiKey: async () => shim.token(),
      resolveAttachments: options.resolveAttachments,
      pickerHidden: () => pickerHidden(providerId),
    }),
    /** [dsh-pool] 当前可见模型描述符（已按倍率改名、已过滤面板禁用项），供积分池跨渠道合并。 */
    models: () => buildModels(),
    invalidate: () => { profiles = new Map([[providerId, profile]]); },
  };
}

//#endregion
//#region 渠道状态路由（供浏览器侧读取）

/**
 * 组装给浏览器侧的状态文档。
 *
 * 设计原则与 WorkBuddy 那条一致：**签到与额度都是"尽力而为"**——
 * 上游任何一段失败都降级成该字段的错误，而不是让整份文档 500。
 * 否则网络抖一下，界面上连渠道名和签到按钮都会消失。
 */
/**
 * 组装给浏览器侧的状态文档。
 *
 * 设计原则与 WorkBuddy 那条一致：**签到与额度都是"尽力而为"**——
 * 上游任何一段失败都降级成该字段的错误，而不是让整份文档 500。
 * 否则网络抖一下，界面上连渠道名和签到按钮都会消失。
 *
 * `deps.product()` 给出当前产品线，渠道名因此带上产品后缀（`Trae · Trae CN（IDE）`）。
 * 两条接法共用一个 provider id（`trae`）与同一份凭据文件，状态文档里的这一行是界面上
 * 唯一能区分「现在接的是哪一份快照」的地方 —— 缺了它，切换完从面板看不出区别，
 * 「换了快照但没重导」这类故障就无从定位。provider id 不变，
 * 所以 DSH 里已选中的模型不会因为切换产品而丢失。
 */
export async function traeWebStatus(deps) {
  const p = typeof deps.product === "function" ? deps.product() : TRAE_PRODUCTS[TRAE_DEFAULT_PRODUCT];
  const base = {
    provider: deps.providerId || TRAE_PROVIDER,
    channel: `${TRAE_DISPLAY_NAME} · ${p.label}`,
    product: p.id,
    productLabel: p.label,
    packageType: p.packageType,
    appVersionCode: p.appVersionCode,
  };
  const credential = await deps.store.current();
  if (credential === undefined) {
    // 未登录也要把产品与目录说清楚：这时面板显示「签出」，用户得知道它读的是哪份快照、
    // 哪个模型目录，否则「签出」到底是没凭据还是路径不对，完全分不开。
    return {
      ...base,
      status: "signed-out",
      credentialFile: typeof deps.credentialFile === "function" ? deps.credentialFile() : undefined,
      catalogFile: typeof deps.catalogFile === "function" ? deps.catalogFile() : undefined,
    };
  }

  const doc = {
    ...base,
    status: "signed-in",
    userId: credential.userId,
    account: credential.account,
    function: deps.settings().function,
    catalogFile: typeof deps.catalogFile === "function" ? deps.catalogFile() : undefined,
    modelCount: deps.catalog.current().length,
    ...(deps.catalog.userIdentities?.() !== undefined ? { userIdentities: deps.catalog.userIdentities() } : {}),
    ...(Array.isArray(deps.catalog.lockedModels?.()) && deps.catalog.lockedModels().length > 0 ? { lockedModels: deps.catalog.lockedModels() } : {}),
    // [dsh-connect] 面板要按渠道列出模型做"禁用"配置，这里把清单带上（只读、最多 200 条）。
    models: deps.catalog.current().slice(0, 200).map((m) => ({
      id: m.id,
      name: m.name,
      /**
       * 面板要显示倍率，所以这里必须把它带出去。
       *
       * ⚠️ 这正是"trae 永远没有倍率"的**真正落点**：`/status` 文档此前只透出
       * `{id, name}` 两个字段 —— 即使 catalog 里读到了 rate（见上方 createCatalog），
       * 也会在这一步被抹掉。provider 内部"重建对象时只挑几个字段"是很常见的丢数据点，
       * 而且没有任何报错，只能靠逐层比对字段发现。
       */
      ...Number.isFinite(m.rate) ? { rate: m.rate } : {},
      ...Number.isFinite(m.rateDiscount) ? { rateDiscount: m.rateDiscount } : {},
      ...Number.isFinite(m.rateActivity) ? { rateActivity: m.rateActivity } : {},
    })),
    expiresAt: credential.expiresAt,
  };

  try {
    doc.credits = await deps.account.fetchCredits(credential);
  } catch (error) {
    doc.creditsError = briefMessage(error);
  }
  try {
    doc.checkin = await deps.account.fetchCheckinStatus(deps.account.checkinCredential(credential));
  } catch (error) {
    doc.checkinError = briefMessage(error);
  }
  return doc;
}

/** 签到路由：GET 读状态（只读），POST 领取。 */
export async function traeCheckinAction(deps, method) {
  const credential = await deps.store.current();
  if (credential === undefined) return { state: "signed-out" };
  if (method === "GET") {
    try {
      return { state: "signed-in", checkin: await deps.account.fetchCheckinStatus(deps.account.checkinCredential(credential)) };
    } catch (error) {
      return { state: "failed", message: briefMessage(error) };
    }
  }
  try {
    return await deps.account.claimDailyCheckin(credential);
  } catch (error) {
    return { state: "failed", message: briefMessage(error) };
  }
}

/**
 * 两个路由的共用外壳。
 *
 * 必须做 loopback 守卫：这两个端点挂在用户自己的 DSH 端口上，而 DSH 端口
 * 可能被反代/局域网暴露。没有这道门，任何能访问该端口的页面都能借同源请求
 * 替用户点签到。Host **和** Origin 都要求是回环，缺一不可
 * （只有 Host 挡不住 DNS rebinding，只有 Origin 挡不住非浏览器客户端，但
 * 这个接口本身不写敏感数据，两者齐备即可）。
 */
function traeRouteHandler(handle) {
  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "POST") {
      writeJson(res, 405, { error: "method not allowed" });
      return;
    }
    if (!loopbackRequest(req)) {
      writeJson(res, 403, { error: "request-not-trusted" });
      return;
    }
    /**
     * POST 才解析 body：保活路由靠 body.action 分发 adopt/renew/tick。
     *
     * 上限 64 KiB —— 这个口只收 {`action`: "adopt"} 这种一行 JSON，超了就是异常请求。
     * 解析失败回 400 而不是 500：那是调用方写错了，不是插件内部故障。
     */
    let body;
    if (req.method === "POST") {
      let raw;
      try {
        raw = await readBody(req);
      } catch (error) {
        writeJson(res, 400, { error: briefMessage(error) });
        return;
      }
      if (raw.length > MAX_CONTROL_BODY_BYTES) {
        writeJson(res, 413, { error: "body too large" });
        return;
      }
      if (raw.length > 0) {
        try {
          body = JSON.parse(raw.toString("utf8"));
        } catch {
          writeJson(res, 400, { error: "body 不是合法 JSON" });
          return;
        }
      }
    }
    try {
      writeJson(res, 200, await handle(req.method, body));
    } catch (error) {
      writeJson(res, 500, { error: briefMessage(error) });
    }
  };
}

/**
 * 保活路由的处理体。
 *
 * GET 只读：返回 token 到期时间、上次 adopt/renew 的结果、是否需要重新登录。
 * POST 按 `body.action` 分发：
 *   - `adopt`：把桌面端 storage.json 里的当前登录态搬进本实例的凭据槽；
 *   - `renew`：用快照里的 refreshToken 走 ExchangeToken 换新 token；
 *   - `tick`（缺省）：跑一轮自动决策（该搬就搬、该换就换、都不需要就跳过）。
 *
 * 为什么 adopt 和 renew 要分开暴露：renew 会**烧掉** refresh（一次性），
 * 用户手动点的时候必须能明确选择"先搬桌面端"还是"直接续"。
 */
export async function traeKeepaliveAction(deps, method, body) {
  const keepalive = deps?.keepalive;
  if (keepalive === undefined) return { state: "disabled" };
  if (method === "GET") return { state: "ok", keepalive: keepalive.status() };
  const action = typeof body?.action === "string" && body.action !== "" ? body.action : "tick";
  try {
    if (action === "adopt") return { state: "ok", action, result: await keepalive.adopt(body?.force === true) };
    if (action === "renew") return { state: "ok", action, result: await keepalive.renew() };
    if (action === "tick") return { state: "ok", action, result: await keepalive.tick() };
    return { state: "failed", action, message: `未知 action：${action}` };
  } catch (error) {
    return { state: "failed", action, message: briefMessage(error) };
  }
}

/**
 * 浏览器登录路由的处理体。
 *
 * GET 只读：返回当前会话状态（含 pending 时的登录 URL）。
 * POST 按 `body.action` 分发：
 *   - `start`：起一个回调服务并返回登录 URL，用户拿去浏览器打开；
 *   - `cancel`：放弃当前会话（释放端口）；
 *   - `submit`：手动投递 `{authCode, codeVerifier}` —— 桌面端被反代/换 host 时用。
 *
 * 为什么登录由**插件自己**起回环服务而不是复用桌面端的回调：桌面端那个回调地址
 * 绑着它自己的端口与 PKCE 会话，插件拿不到它的 codeVerifier。
 */
export async function traeLoginAction(deps, method, body) {
  const login = deps?.login;
  if (login === undefined) return { state: "disabled" };
  if (method === "GET") return { state: "ok", login: login.status() };
  const action = typeof body?.action === "string" && body.action !== "" ? body.action : "start";
  try {
    if (action === "start") {
      const request = {};
      if (typeof body?.expectUserId === "string" && body.expectUserId !== "") request.expectUserId = body.expectUserId;
      if (typeof body?.userId === "string" && body.userId !== "") request.userId = body.userId;
      return { state: "ok", action, ...(await login.start(request)) };
    }
    if (action === "cancel") return { state: "ok", action, result: login.cancel() };
    if (action === "submit") return { state: "ok", action, result: await login.submit(body) };
    return { state: "failed", action, message: `未知 action：${action}` };
  } catch (error) {
    return { state: "failed", action, message: briefMessage(error) };
  }
}

/** 注册 `/plugins/dsh-trae-connect/{status,checkin}`；webServer 缺失时整段跳过。
 *  [trae2 2026-11-09] 多实例：deps.instanceRoutes 缺省时保持历史路径逐字不变。 */
export function registerTraeStatusRoutes(ctx, deps) {
  const [statusRoute, checkinRoute] = Array.isArray(deps?.instanceRoutes) && deps.instanceRoutes.length === 2
    ? deps.instanceRoutes
    : [TRAE_STATUS_ROUTE, TRAE_CHECKIN_ROUTE];
  /**
   * 保活路由 = 状态路由把结尾的 /status 换成 /keepalive。
   *
   * 跟着状态路由派生而不是各写一份常量：多实例（trae2/trae3…）的路径已经由
   * apply() 的 \`instanceRoutes\` 算过一次，这里再硬编码一遍必然在某个实例上漂移。
   */
  const keepaliveRoute = statusRoute.replace(/\/status$/, "/keepalive");
  const loginRoute = statusRoute.replace(/\/status$/, "/login");
  for (const [path, handle] of [
    [statusRoute, (method) => traeWebStatus(deps)],
    [checkinRoute, (method) => traeCheckinAction(deps, method)],
    [keepaliveRoute, (method, body) => traeKeepaliveAction(deps, method, body)],
    [loginRoute, (method, body) => traeLoginAction(deps, method, body)],
  ]) {
    ctx.effect(() => {
      const dispose = ctx.webServer.register({ kind: "exact", path, handler: traeRouteHandler(handle) });
      return hostDisposer(dispose);
    }, `dsh-trae-connect: ${path}`);
  }
}

//#endregion
//#region 插件入口

/** 倍率刷新间隔。下限 60s，避免配错成 0 之后每轮巡检都去打一次 1.4 MB。 */
function rateInterval(config) {
  const override = config?.rateRefreshMs;
  if (!Number.isFinite(override) || override < MIN_RATE_REFRESH_MS) return RATE_REFRESH_MS;
  return Math.min(override, MAX_RATE_REFRESH_MS);
}

/**
 * 拉倍率时要查的 function 清单 = 该产品变体表里的 `rateFunctions`，一个都不再加。
 *
 * ⚠️ 这是**倍率注册表的查询键**，与推理用的 function 白名单（{@link TRAE_PRODUCTS}
 * 的 `functions`）是两件事，只是 CN 侧恰好重合（都等于 {@link TRAE_CN_SLOTS}）。
 * SOLO 那侧就不是了：它的注册表里另有 `assistant` / `builder` 两个只能查价、
 * 不能推理的名字，所以那张表单独列全。
 *
 * 为什么名单必须「刚好铺满目录」，多一个都不加：倍率对同一模型在各 function 下
 * **取值一致**（实测 CN 65 条、SOLO 60 条，0 处冲突），但**哪些模型挂在哪个 function
 * 下**不同，所以名单要能盖住目录里的每个模型；反过来，多出来的名字只会带回
 * `refactor_scoper` 这类**不在目录里**的内部模型的价格，白多一次上游往返。
 * 实测（2026-10-11）：CN 用 3 个分组名 250 ms 覆盖 24/24，扩到 11 个名字 962 ms
 * 仍是 24/24；SOLO 用 7 个分组名 299 ms 覆盖 26/26，扩到 11 个 681 ms 仍是 26/26。
 */
function defaultRateFunctions(product) {
  // 两种形态都要认：`store.resolve()` 传出来的是**产品对象**，而快照 JSON 和手工
  // 调用手上只有 `product: "cn"` 这个串。只认对象的话，传串会在展开时抛 TypeError
  // —— 探针和排查脚本就是这么调的，别让它死在取默认名单这一步。
  const id = typeof product === "string" ? product.trim() : product?.id;
  const p = TRAE_PRODUCTS[id] ?? TRAE_PRODUCTS[TRAE_DEFAULT_PRODUCT];
  return [...p.rateFunctions];
}
function rateFunctions(config, product) {
  const fallback = defaultRateFunctions(product);
  const override = config?.rateFunctions;
  if (!Array.isArray(override)) return fallback;
  const cleaned = override.filter((name) => typeof name === "string" && name.trim() !== "").map((name) => name.trim());
  return cleaned.length === 0 ? fallback : cleaned;
}

const TRAE_STATE_FILENAME = ".trae-connect-state.json";

/**
 * 运行态落盘：`$DSH_HOME/.trae-connect-state.json`。
 *
 * 和 workbuddy 插件的 `-catalog.json` 同思路 —— DSH 的插件日志默认不进
 * `/app/.dsh-web.log`，只看日志无法判断一个渠道到底有没有注册成功、当前是
 * 「未登录」还是「已就绪」。这份文件把结果固化下来，排查时直接看它即可。
 *
 * 实现在 `shared/node.js`（与 qoder 共用同一份，只差文件名）。
 */
function writeStateWith(filename, patch, logger) {
  writeChannelState({ filename, patch, logger });
}

/**
 * 启动：起回环 shim → 注册 `trae` provider → 按凭据轮询刷新。
 *
 * 无论有没有凭据都先注册 provider —— DSH 用「模型组为空」来隐藏一个模型组，
 * 所以登录发生在 DSH 已经跑起来之后也能生效，不需要重新注册。
 */
export function apply(ctx, config) {
  let stopped = false;
  // [trae2 2026-11-09] 多实例：lib/index.js 按注册表逐实例 apply 并传 options；
  // 默认（历史路径）instanceId 为 "trae"，保持单实例行为逐字不变。
  const options = config && typeof config === "object" && !Array.isArray(config) ? config : {};
  const instanceId = typeof options.instanceId === "string" && options.instanceId !== "" ? options.instanceId : "trae";
  const isPrimary = instanceId === "trae";
  const stateFilename = isPrimary ? TRAE_STATE_FILENAME : `.trae-connect-state${instanceId.slice("trae".length)}.json`;
  const statusRoute = isPrimary ? TRAE_STATUS_ROUTE : `/plugins/dsh-trae-connect/${instanceId.slice("trae".length)}/status`;
  const checkinRoute = isPrimary ? TRAE_CHECKIN_ROUTE : `/plugins/dsh-trae-connect/${instanceId.slice("trae".length)}/checkin`;
  const current = () => options.config ?? {};

  /** 强制刷新句柄：shim ready 后挂上；面板「更新模型」走它，拿模型前后差异。 */
  let forceRefreshImpl = null;
  /** 立即跑一轮巡检的句柄：浏览器登录写完新快照后要靠它把渠道拉起来。 */
  let requestRefresh = null;

  /**
   * 当前生效的产品（cn / solo）—— 每次现读，不缓存。
   *
   * 为什么必须每次现读（这是这次切换的**核心机关**）：
   * 用户换一份凭据快照（比如从 SOLO 换成 CN）后，`function` 白名单、默认槽位、
   * models.json 目录、倍率查询集、`req_source` 必须**整套跟着换**。
   * 任何一处缓存了旧产品，都会出现「用 CN 的 function 名去发 SOLO 的目录」这类
   * 上游只回 4001/4023、根因完全看不出来的故障。
   * 判定本身只是读一个小 JSON 文件，30 秒一轮的巡检频率下开销可以忽略。
   */
  const productOf = () => activeProduct(current);

  /**
   * 生效的 function 与系统提示拼法。
   *
   * 配置里的 `function` 只在**当前产品的白名单内**才被采纳，否则回落到该产品的
   * 默认槽位（见 {@link TRAE_PRODUCTS} 里 `defaultFunction` 的注释 —— 那个槽位是
   * 挑「档位 + 1M 上下文覆盖最广」的那个，不是随便选的）。
   */
  const settings = () => {
    const p = productOf();
    const wanted = current().function;
    return {
      product: p.id,
      productLabel: p.label,
      function: p.functions.includes(wanted) ? wanted : p.defaultFunction,
      functions: p.functions,
    };
  };

  const store = createCredentialStore({ config: current, logger: ctx.logger });
  const catalog = createCatalog({ config: current });
  const client = createTraeClient({ logger: ctx.logger });
  const account = createTraeAccountClient({ logger: ctx.logger });
  const rateClient = createTraeRateClient({ logger: ctx.logger });

  /**
   * 目录快照的实际路径 —— 只给状态文档透出，方便一眼看出
   * 「CN 的产品却读着 trae/ 的旧目录」这类没重导快照的故障。
   */
  const catalogFile = () => current().modelCatalogFile || defaultCatalogPath(productOf());

  /**
   * 凭据保活器。
   *
   * Trae 是六个渠道里**唯一没有自续期能力**的那个：refreshToken 14 天有效，
   * 到期后只能靠人重新登录桌面端再导出一遍快照。它同时也是唯一「桌面端与插件
   * 共用同一条 refresh 链」的渠道 —— 谁先用掉，另一边就废。
   *
   * 这个实例负责两件事：①桌面端登录态比我们的新就搬过来（adopt）；
   * ②快到期时用快照里的 refreshToken 走 ExchangeToken 换新（renew），
   * 换完再把新链写回桌面端，避免桌面端下次启动看到「莫名要求重新登录」。
   */
  const keepalive = createTraeKeepalive({
    store,
    logger: ctx.logger,
    config: current,
    instanceId,
    productId: () => productOf().id,
    productOf,
  });

  /**
   * 读本槽当前的凭据快照，读不到就是 undefined。
   *
   * 不走 store.resolve()：那个函数遇到过期 token 会直接抛，而登录路径正是在
   * 「token 已经过期/作废」的场景下被调用的 —— 用它等于在救火的时候先把消防栓锁上。
   */
  const readCredentialDoc = () => {
    try {
      const doc = JSON.parse(readFileSync(store.path(), "utf8"));
      return doc !== null && typeof doc === "object" ? doc : undefined;
    } catch { return undefined; }
  };

  /** 产品 id → 客户端 appKey（决定 ClientID 与 PlatformCode）。 */
  const appKeyOf = () => (productOf().id === "solo" ? "solo" : "cn");

  /**
   * 浏览器登录器。
   *
   * Trae 的 refreshToken 一次性且只活 14 天，插件与桌面端共用同一条链 —— 链一旦
   * 被任何一方用坏（服务端回 20101），续期就永远不可能成功，只能重新登录。
   * keepalive 负责续链，这里负责造链，两者合起来才没有"每两周掉一次"这回事。
   */
  const login = createTraeLogin({
    logger: ctx.logger,
    resolve: () => {
      const product = productOf();
      const appKey = appKeyOf();
      const doc = readCredentialDoc();
      const desktop = readDesktopSession(DESKTOP_APP_DIRS[appKey] ?? DESKTOP_APP_DIRS.cn);
      /**
       * 设备身份：**每个槽各用一套，绝不与桌面端共用**。
       *
       * 服务端对同一个 DeviceID 只保留最近一次 AuthCode 登录注册的那把公钥。
       * 实测矩阵（probe-trae-bindkey.mjs / probe-trae-crosskey.mjs）：
       *   特依安链 + 特依安钥 → OK；特依安链 + 桌面钥 → 20403；
       *   桌面链 + 特依安钥 → 20403；换 deviceId 用同一把钥 → 20403。
       * 也就是说 (deviceId, 私钥) 必须成对且唯一 —— 三方共用一个 deviceId 时，
       * 任何一方登录都会把另外两条链顶成 20403。
       *
       * ux-v39：这里曾经会把「与桌面端同号的槽」直接绑到桌面身份上（复用桌面 deviceId
       * + 桌面密钥），理由是共链可以让桌面端一起活下去。实测被证伪：槽一旦换号，就变成
       * 「拿桌面的设备号给另一个账号续期」，谁先重新登录就把对方顶成 20403。
       * 现在一律取本槽自己的身份；拿不到（老快照 / 借用了桌面 deviceId）就新造一套，
       * 新身份在 AuthCode 那一步注册，之后本槽用自己的钥续期 —— 这同时也是撞车槽的
       * 自愈路径：点一次「换号」，设备号与密钥对一起换新，与桌面端再无交集。
       */
      const own = slotIdentity(doc, { deviceId: desktop.deviceId });
      const deviceId = own?.deviceId ?? newDeviceId();
      const keyPair = own?.keyPair;
      return {
        host: DEFAULT_ACCOUNT_BASE,
        loginHost: LOGIN_BASE,
        appKey,
        clientId: TRAE_CLIENT_IDS[appKey] ?? TRAE_CLIENT_IDS.cn,
        deviceId,
        machineId: doc?.device?.machineId ?? desktop.machineId ?? "",
        ideVersion: product.appVersion,
        appVersion: product.appVersion,
        appType: product.packageType,
        keyPair,
        deviceModel: desktop.session?.deviceModel,
        osName: process.platform === "win32" ? "windows" : process.platform,
        osVersion: desktop.session?.osVersion,
        onCredential: async (credential) => {
          const template = readCredentialDoc();
          const doc = credentialFromLogin({ credential, template, product: productOf(), appKey });
          /**
           * 立刻落盘：新 refreshToken 是单次有效的，这次不写下去，这条刚造出来的
           * 链就没了（连桌面端也救不回来）。
           */
          writeCredentialFile(store.path(), doc);
          // ux-v29：重新登录后立刻清掉这条路由的熔断——否则一次 auth 失败记的
          // 10 分钟冷却会让刚登好的号继续「掉线」10 分钟。
          clearBreakers(instanceId);
          keepalive.noteLogin(credential);
          // 快照换了，立刻跑一轮巡检把 adapter / 目录 / 状态拉起来，不用等 30s。
          requestRefresh?.();
          ctx.logger?.info?.(`dsh-trae-connect[${instanceId}]: 浏览器登录已写入 ${store.path()}（user=${doc.userId}）`);
          return { file: store.path(), userId: doc.userId };
        },
      };
    },
  });

  const shim = createTraeShim({ store, client, catalog, settings, logger: ctx.logger });

  // 渠道状态页（渠道名 / 剩余积分 / 签到）走的是 DSH 自己的 webServer，
  // 不是回环 shim —— 前者给浏览器同源读取，后者只给 pi-ai 发 OpenAI 请求。
  // webServer 在非 web profile 里不存在，所以用 ctx.inject 做可选依赖。
  injectOptional(ctx, "webServer", (webCtx) => {
    if (stopped) return;
    try {
      registerTraeStatusRoutes(webCtx, { instanceRoutes: [statusRoute, checkinRoute],
        providerId: instanceId,
        store,
        catalog,
        account,
        settings,
        keepalive,
        login,
        // 状态文档要说明「现在接的是哪个产品、读的哪两份文件」——排查全靠这三行。
        product: productOf,
        credentialFile: () => store.path(),
        catalogFile,
      });
    } catch (error) {
      ctx.logger?.warn?.("dsh-trae-connect: 状态路由注册失败（渠道本身不受影响）", error);
    }
  });

  shim.ready.then(() => {
    if (stopped) {
      shim.close();
      return;
    }
    const trae = createTraeAdapter({
      shim,
      catalog,
      settings,
      providerId: instanceId,
      displayName: isPrimary ? TRAE_DISPLAY_NAME : (options.displayName || instanceId),
      hidden: () => externalHidden(instanceId),
      /** 附件仓库解析器；缺了它，带图请求会被宿主在进 pi-ai 之前拒掉（UNSUPPORTED_CONTENT）。 */
      resolveAttachments: () => {
        const store = optionalService(ctx, "attachments");
        return store === undefined ? undefined : withLegacyImageBudget(store, REQUEST_IMAGE_BUDGETS.requestImagePixelBudget);
      },
    });
    const { adapter, invalidate } = trae;
    const applyAccountIdentities = (nextIdentities) => {
      if (nextIdentities === undefined) return;
      if (catalog.setUserIdentities(nextIdentities)) {
        invalidate();
        emitCatalogChange(ctx);
        notifyPoolRoutesChanged();
        ctx.logger?.info?.(`dsh-trae-connect[${instanceId}]: 账号会员身份更新为 ${JSON.stringify(nextIdentities)}，已过滤未解锁模型 ${JSON.stringify(catalog.lockedModels())}`);
      }
    };
    const release = hostDisposer(ctx.llm.registerAdapter([instanceId], adapter));
    /*
     * [dsh-pool] 把 Trae 交给积分池。
     *
     * Trae 的积分是「按模型 × function 计价、按月过期」，所以优先级排在
     * WorkBuddy 之后（0 → 1）：池优先烧快到期的包，无过期时间的渠道垫后。
     * 余额走 account.fetchCredits（与状态页同一份登录态接口）。
     */
    const route = createDriverRoute("trae", {
      key: instanceId,
      kind: "trae",
      providerId: instanceId,
      channelId: instanceId,
      displayName: isPrimary ? TRAE_DISPLAY_NAME : (options.displayName || instanceId),
      priority: 1,
      freeShim: true,
      probeTimeoutMs: 12_000,
      chatUrl: () => shim.baseUrl() + "/v1/chat/completions",
      token: () => shim.token(),
      models: () => trae.models(),
      hidden: () => [],
      credits: async () => {
        const credential = await store.current();
        if (credential === undefined) return undefined;
        const creditInfo = await account.fetchCredits(credential);
        applyAccountIdentities(creditInfo?.userIdentities);
        let ka = {};
        try { ka = keepalive.status() || {}; } catch {}
        return {
          credits: creditInfo,
          identity: {
            userId: credential.userId === undefined ? "" : String(credential.userId),
            account: typeof credential.account === "string"
              ? credential.account
              : (credential.account && typeof credential.account.username === "string" ? credential.account.username : ""),
            deviceCollision: ka.deviceCollision === true,
            deviceId: ka.deviceId ?? "",
          },
        };
      },
    });
    const releasePoolRoute = tryRegisterPoolRoute(route, ctx.logger);
    if (!releasePoolRoute) {
      release();
      return shim.close();
    }
    try {
      ctx.effect(() => () => { releasePoolRoute(); release(); shim.close(); });
    } catch {
      releasePoolRoute();
      release();
      shim.close();
      return;
    }
    /**
     * 倍率的刷新状态机。
     *
     * 与凭据/目录巡检**分开计时**（前者 30s，这里默认 15 分钟）：一次全量响应约
     * 1.4 MB，按凭据频率打等于每天几百 MB，而上游定价是按小时甚至按天变的。
     *
     * 三条边界：
     * - **并发去重**：一次刷新还在飞就不再开第二次（上一轮没回来时又到点了）。
     * - **失败也推进时间戳**：否则下一轮巡检（30s 后）又会立刻重试，
     *   上游一挂就变成每 30s 打一次 1.4 MB。失败保留上一次的倍率。
     * - **换账号立刻重拉**：倍率是账号级的（会员折扣不同），沿用上一个账号的
     *   数值比显示"暂无"更糟。
     */
    let ratesAt = 0;
    let tierAt = 0;
    let tierInflight;
    let ratesUserId;
    // ux-v31：上一次成功 resolve 的凭据指纹（token 的内存内哈希，不存 token 本身、不记日志）。
    // 凭据没变时不许清熔断——否则每 30 秒巡检都把 10 分钟 auth 冷却清掉，封号也照样白打上游。
    let lastCredentialTokenHash;
    const tokenFingerprint = (token) => {
      if (typeof token !== "string" || token === "") return "";
      let h = 0;
      for (let i = 0; i < token.length; i += 1) h = (Math.imul(h, 31) + token.charCodeAt(i)) | 0;
      return h + ":" + token.length;
    };
    /**
     * 上一轮倍率属于哪个产品。
     *
     * ⚠️ 换**产品**也必须重拉，哪怕 userId 没变：Trae CN 与 SOLO 是同一个账号
     * （实测 userId 完全相同），只判 `ratesUserId` 的话，从 SOLO 切到 CN 不会清基线，
     * 而 CN 那份响应「条目构成完全不同」，会被下面的残缺判据误杀 ——
     * 倍率整列永远停在 SOLO 那一轮的值，而且没有任何报错。
     */
    let ratesProduct;
    let ratesInflight;
    const refreshAccountTier = (credential) => {
      if (tierInflight !== undefined) return tierInflight;
      tierInflight = account.fetchCredits(credential)
        .then((creditInfo) => {
          if (stopped) return;
          tierAt = Date.now();
          applyAccountIdentities(creditInfo?.userIdentities);
        })
        .catch(() => {
          tierAt = Date.now();
        })
        .finally(() => { tierInflight = undefined; });
      return tierInflight;
    };
    const refreshRates = (credential) => {
      if (current()?.rateEnabled === false) return undefined;
      if (ratesInflight !== undefined) return ratesInflight;
      ratesInflight = rateClient
        .fetchRates(credential, rateFunctions(current(), credential.product ?? productOf()))
        .then(
          (map) => {
            if (stopped) return;
            /**
             * 降级保护：`setRates` 是**全量替换**（上游没给某个模型 = 这个价不在了），
             * 但那条规则的前提是"这份文档是完整的"。上游偶尔会回一份**残缺**文档
             * （实测把 `X-Ide-Version-Code` 换小值就能复现：200、体积正常、条目少一半），
             * 直接替换会让倍率大面积消失 —— 正是这次要根治的症状。
             *
             * 判据：新文档对我们已有倍率的模型覆盖不到一半。真被砍价砍掉一半以上
             * 是极小概率事件，宁可多留一次旧值，也不要整列空掉。
             */
            const before = catalog.rateCoverage().covered;
            const projected = catalog.current().filter((m) => map.has(m.id)).length;
            if (before >= 4 && projected * 2 < before) {
              catalog.markRatesFailed(new Error(`上游只回了 ${map.size} 条、仅覆盖 ${projected}/${before} 个已有倍率的模型，判定为残缺响应`));
              ratesAt = Date.now();
              ctx.logger?.warn?.(`dsh-trae-connect: 倍率响应残缺（${projected}/${before}），保留上一次的值`);
              return;
            }
            catalog.setRates(map);
            ratesAt = Date.now();
            invalidate();
            notifyPoolRoutesChanged();
            const coverage = catalog.rateCoverage();
            ctx.logger?.info?.(`dsh-trae-connect: 倍率已就绪（live ${coverage.covered}/${coverage.total} 个展示模型）`);
          },
          (error) => {
            if (stopped) return;
            catalog.markRatesFailed(error);
            ratesAt = Date.now();
            ctx.logger?.warn?.(`dsh-trae-connect: 倍率刷新失败，沿用上一次的值 — ${briefMessage(error)}`);
          },
        )
        .finally(() => { ratesInflight = undefined; });
      return ratesInflight;
    };

    let lastStateSig = "";
    const refresh = () => {
      if (stopped) return;
      let tickResult;
      return keepalive.tick()
        .catch((error) => {
          ctx.logger?.warn?.("dsh-trae-connect: 保活巡检失败（不影响本轮） — " + briefMessage(error));
        })
        .then((result) => { tickResult = result; return store.resolve(); }).then(
        (credential) => {
          if (stopped) return;
          const fp = tokenFingerprint(credential?.token);
          const switched = ratesUserId != null && credential.userId != null && ratesUserId !== credential.userId;
          if (switched) clearBreakers(instanceId);
          else if (tickResult?.renewed === true || tickResult?.adopted === true ||
            (fp !== "" && lastCredentialTokenHash !== undefined && fp !== lastCredentialTokenHash)) {
            clearBreakers(instanceId, { authOnly: true });
          }
          lastCredentialTokenHash = fp;
          catalog.reload();
          const productId = credential.product?.id ?? TRAE_DEFAULT_PRODUCT;
          const userChanged = ratesUserId !== credential.userId;
          if (userChanged || ratesProduct !== productId) {
            ratesUserId = credential.userId;
            ratesProduct = productId;
            ratesAt = 0;
            catalog.clearRates();
            if (userChanged) {
              tierAt = 0;
              catalog.clearUserIdentities();
            }
          }
          if (Date.now() - ratesAt >= rateInterval(current())) refreshRates(credential);
          if (Date.now() - tierAt >= rateInterval(current())) refreshAccountTier(credential);
          const models = catalog.current();
          const coverage = catalog.rateCoverage();
          const sig = `${credential.userId || ""}:${productId}:${models.length}:${coverage.covered}/${coverage.total}:${settings().function}:ok`;
          if (sig !== lastStateSig) {
            lastStateSig = sig;
            invalidate();
            emitCatalogChange(ctx);
            writeStateWith(stateFilename, {
              ready: true,
              provider: instanceId,
              shim: shim.baseUrl(),
              userId: credential.userId || "",
              product: productId,
              productLabel: credential.product?.label,
              catalogFile: catalogFile(),
              function: settings().function,
              catalogSource: catalog.source(),
              modelCount: models.length,
              models: models.map((m) => m.id),
              userIdentities: catalog.userIdentities(),
              lockedModels: catalog.lockedModels(),
              rateEnabled: current()?.rateEnabled !== false,
              ratesSource: catalog.ratesSource(),
              ratesFetchedAt: catalog.ratesFetchedAt() === 0 ? undefined : new Date(catalog.ratesFetchedAt()).toISOString(),
              rateCoverage: `${coverage.covered}/${coverage.total}`,
              rateError: catalog.ratesError(),
            }, ctx.logger);
            ctx.logger?.info?.(`dsh-trae-connect: Trae 已就绪（${credential.product?.label ?? productId}，user=${credential.userId || "?"}，${models.length} 个模型，function=${settings().function}）`);
          }
        },
        (error) => {
          if (stopped) return;
          const message = error instanceof Error ? error.message : String(error);
          const sig = `err:${message}`;
          if (sig !== lastStateSig) {
            lastStateSig = sig;
            writeStateWith(stateFilename, {
              ready: false,
              provider: instanceId,
              shim: shim.baseUrl(),
              product: productOf().id,
              catalogFile: catalogFile(),
              function: settings().function,
              error: message,
            }, ctx.logger);
            ctx.logger?.warn?.(`dsh-trae-connect: 未就绪 — ${message}`);
          }
        },
      );
    };
    requestRefresh = refresh;
    refresh();
    const timer = setInterval(refresh, pollInterval(current()));
    timer.unref?.();
    ctx.effect(() => () => { clearInterval(timer); });

    // 面板「更新模型」：reload 后比对模型 id **与档位**，新增项因黑名单机制天然可见。
    // 档位按 (模型 × function) 配对，差异按**当前 function** 的集合算 ——
    // 用户切了 function 后点更新，看到的应是新槽位下的档位变化。
    forceRefreshImpl = async () => {
      const fn = settings().function;
      const before = catalog.current();
      await refresh();
      const after = catalog.current();
      return {
        source: catalog.source(),
        function: fn,
        ...diffCatalog(before, after, (entry) => {
          const cfg = entry?.reasoningByGroup?.[fn];
          return cfg?.support_thinking === true && Array.isArray(cfg.options) ? cfg.options : undefined;
        }),
      };
    };
  }).catch((error) => {
    shim.close();
    ctx.logger?.error?.("dsh-trae-connect: 回环 shim 启动失败", error);
  });

  ctx.effect(() => () => {
    stopped = true;
    try { login.cancel(); } catch {}
  });

  return {
    kind: "trae",
    forceRefresh: async () => (forceRefreshImpl === null ? { notReady: true } : forceRefreshImpl()),
  };
}

//#endregion
