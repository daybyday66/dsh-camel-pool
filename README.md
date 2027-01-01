# 驼峰积分池 · dsh-camel-pool

**驼峰积分池**是 DSH 的积分池插件：把 WorkBuddy、Qoder、Trae、CodeArts 等多平台的免费额度与积分汇聚成一个统一的「能量池」——一个面板看余额、一次签到领当天积分、一个下拉选全部模型；调用时自动挑最划算、最快过期的路由。

> **2.0.1 · 源码内核 `ux-v101`**　可在设置页页脚或池状态接口核对当前加载的内核。池状态仅公开钱包归属、同号提示等必要身份信息，托管路由只在设备冲突时提供相关设备号。外部调用方请勿依赖驱动私有字段。
>
> 从 1.0.50 升级前，请先阅读[安装与上线](#安装与上线)和[回滚](#回滚)。2.0.1 支持 DSH `0.4.0-rc.1` 和 `0.4.0-rc.2`。已发布的修订 2 包在 0.4 系列中仅支持 `0.4.0-rc.1`。

首次使用请看[安装与上线](#安装与上线)。只需安装本包，再按需接入渠道。

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> **English** — Camel Pool is a DSH plugin that gathers free credits from WorkBuddy, Qoder, Trae and CodeArts into one pool: a unified balance panel, one-click daily check-in with automatic make-up, and a single model picker across all channels. Requests are routed to the cheapest, soonest-expiring channel automatically.

---

## 名字的来历

「驼峰」取意于骆驼的驼峰——骆驼把能量储存在驼峰里，穿越沙漠时再一点点取用。这个插件做的是同一件事：

- 把散落在多个平台、会过期、会重置的免费积分与额度「存」进一个池子；
- 模型调用时像骆驼消耗驼峰一样按需取用，优先烧当天就过期的部分（见「当日额度优先」）；
- 一个池子统一对外，调用方不必关心背后是哪几家渠道、哪条路由。

`dsh-camel-pool` 即「DSH 的驼峰（camel）积分池」；`camel` 也呼应 camelCase 的写法，插件 id、npm 名、settings 命名空间统一用它。

---

## 主要功能与重点

- **统一额度面板**：侧栏常驻「驼峰积分池」入口，大字显示总积分，逐条路由列出剩余额度、即将过期量、优先级、代金券与额度占比条，套餐明细默认折叠、可搜索展开（详见下一节「你会得到什么」）。
- **自动签到 + 补领到账**：打开面板时幂等领取当天可领积分；Qoder 活动窗口未到（约每日 10:00 开放）或 Trae 上游失败时，持久化队列会在到点后自动补领，确保「点了签到，积分到账」（ux-v35）；Trae 多账号的签到设备号与会话 `deviceId` 分离，撞设备门（9074/9095）自动换号重试、领完比余额增量（ux-v44）。
- **WorkBuddy 签到**　每个账号先读取活动看板，连接中断时在同一官方域名下重新选择地址。签到提交后不会因断线自动重发。收到明确的「已签到」回执后，当天再点「一键签到」会复用同一账号的回执。宿主运行且开启自动签到时，无需保持积分池面板开启。
- **多渠道模型下拉**：WorkBuddy（多槽位）、Qoder CN、Trae CN 与积分池自身的白名单模型合进一个列表，按渠道分组、标积分倍率，中途换渠道历史不断。
- **智能池调度**：本质是**最早过期优先**——先比积分到期时间，再比 priority，最后比注册序；402/429 自动熔断换线；当日即将过期的额度（CodeArts 每日签到分）永远排最前，任务粘性只允许在同一档内部换先后；同档同类路由之间按余额做 300 分滞回均衡（见「同档均衡」）；出站直连统一带 `UA: node`（Trae 网关按 UA 把 undici/curl/空 UA 判成裸客户端回 4011，见 ux-v43）；真实请求只记 token 长度、不含凭据。
- **用量账本**：记录每日请求与消耗；CodeArts 这类余额含赠包/当日到期包的渠道只认上游直接上报的消耗，避免套餐重置被误记成巨额虚高（ux-v34）。
- **即时可配**：`autoCheckin`、额度/券优先、隐藏或禁用渠道与模型、低额度自动提推理档位等均可在设置里切换、即时生效（见「配置」一节）。

---

**对外路由**（均为 loopback 回环端点，仅本机可访问）：

| 端点 | 用途 |
|---|---|
| `GET /plugins/dsh-pool/status` | 积分池状态：`credits.total`、`pool.routes`、`models`、`pool.order`、`pool.broken`；每条路由另带 `modelCount` / `rawModelCount` / `hiddenModelCount` / `droppedModels`（ux-v29 诊断字段，ux-v31 补齐 `hiddenModelCount`） |
| `GET /plugins/dsh-connect/status` | 渠道聚合状态（按实际配置返回登录、额度和签到信息） |
| `POST /plugins/dsh-connect/checkin` | 一键签到（全部渠道） |
| `POST /plugins/dsh-connect/checkin/<id>` | 单渠道签到 |
| `GET/POST /plugins/dsh-connect/settings` | 偏好读写（命名空间 `dsh-camel-pool`） |
| `GET /plugins/dsh-connect/models` / `/auth` | 模型目录 / 授权 |

`POOL_STATUS_PATH` 保持 `/plugins/dsh-pool/status` 不变——这是池内核对外契约，改了会断掉所有消费者。

---

## 你会得到什么

**积分池剩余额度面板。** 侧栏常驻一个「驼峰积分池」入口（`sidebar.footer.action`，`order: 21`），按钮上显示余额，有路由需要处理时才亮起圆点。点开是自己的浮层面板，分五页：

- **概览**　大字显示 `credits.total`（按统一钱包去重，套餐与当日到期桶不重复计入；估计、合成与未知余额保持各自边界），下方余额条按扣费先后排列，颜色与路由编号对应，点击可跳到该路由。有冷却或凭据失效时出现「需要处理」，写明原因、倒计时和操作。随后是近期到期和逐条路由，低额度（`<500`）、代金券、受限状态分别打标记；
- **模型**　可搜索、可按免费或推理筛选，展开后列出各路由的预计尝试顺序和暂停原因；
- **用量**　按近期消耗估算积分还能用多久，附各平台明细、14 天趋势和 7 日健康度；
- **到期**　到期日历汇总各钱包即将到期的真实积分，支持按全部、24 小时内、1–7 天、7–30 天与 30 天后筛选，无可靠分包金额时仅标注时间，不据此推算整条路由余额都会到期；
- **设置**　含偏好开关（按用途分组）、套餐明细（**默认折叠 8 项**，可搜索或展开全部）与「自定义路由代理」独立出口配置，页脚是内核 `patch` 标记与抓取时间（与复制摘要同源）；
- 状态提示区分「刷新中 / 已更新 / 数据过期 / 请求失败（带重试）」；
- 「刷新」按钮走 `?refresh=1` 强制重取额度；面板打开时每 120s 自动轮询，**页面切到后台暂停、切回来立即补刷**；
- 「一键签到」按钮 `POST /plugins/dsh-connect/checkin`，带 busy/done/failed 反馈态；「自动签到」开关直接 `POST /plugins/dsh-connect/settings` 改 `autoCheckin`，`aria-pressed` 显示开关状态；
- 「复制摘要」把额度/路由/内核指纹写进剪贴板（真实换行）；`prefers-reduced-motion` 下关闭动效。

插件设置页分「渠道 / 认证 / CodeArts / WorkBuddy」四个标签，分别管理签到与模型勾选、凭据槽位、华为云账号和 WorkBuddy 账号详情。

### DuMate 个人版和小浣熊签到

**DuMate** 在本机登录一次个人版，生成账号配置和模型目录后即可退出桌面端。驼峰使用当前登录会话查询余额，按需获取短期云端票据并请求模型。票据只存于内存。登录过期时需重新登录，模型列表以账号可用目录和插件支持范围的交集为准。若显式设置了 `DSH_DUMATE_PORT`，会使用指定的本地服务。旧版或企业版缺少个人账号信息时仍沿用桌面服务。

**百度搭子签到**　在概览点「一键签到」，或在设置中开启「自动签到」并保持宿主运行。已接入的个人版登录有效时无需每天打开百度搭子或积分池面板。宿主启动后和每 20 分钟的后台检查会核对当天记录。当天未签才启动独立的临时浏览器进程，使用百度的网页验证组件。浏览器使用全新配置目录，不接收你的登录凭据。核对到账后才显示已签。每天打开客户端的登录赠送与签到是两项独立奖励。

Windows 优先使用常规安装目录中的 Edge 或 Chrome。若缺少浏览器、验证受阻或服务要求客户端确认，可在百度搭子完成后返回面板核对。只想手动领取百度搭子时，可在启动宿主前设置 `DSH_DUMATE_BROWSER_CHECKIN=0`，其他渠道不受影响。

**商汤小浣熊** 开启自动签到后，宿主运行期间每 20 分钟核对一次未完成的签到。打开积分池概览或切回窗口时也会核对小浣熊，其他渠道沿用当天的回执。当天积分待领取时，可以在概览单独发起小浣熊验证，无需重新签到其他渠道。原有「一键签到」和设置页「渠道」入口仍可使用。

小浣熊的[积分规则](https://doc.xiaohuanxiong.com/zh-hans/saas-user/user_manual/office_app/points_rules.html)要求领取时完成安全验证。请本人按提示操作，组件不可用时也可在官方客户端领取后返回。后台只查询状态，不会自动提交验证或领取积分。服务端确认已领后，驼峰更新签到进度和余额。

这两项依赖服务端接口、网络和有效登录。更换账号后需重新发起验证，未完成的验证最多保留两分钟，且不跨北京时间午夜。

面板源码见 [pool-credits.js](./src/client/contributions/pool-credits.js)。修改后运行 `node scripts/build-client.mjs` 生成 `lib/client.js`。组件通过宿主提供的 React、语言服务和插槽显示。

### UX v2 交互优化（相对首版）

| 短板（首版） | UX v2 |
|---|---|
| 侧栏与弹窗各发一份请求、数字会打架 | 模块级 `shared` + `listeners` + 单例 `inFlight`，两份视图共用一份状态；首屏只发 1 次 status，打开弹窗才补 1 次 `?refresh=1` |
| 全部套餐行全量铺开 | 搜索 + 默认折叠 8 项 + 展开全部 |
| 错误 / 关闭 / 过期态没区分 | `aria-live` 状态条、stale 阈值 300s、错误重试按钮、12s `AbortController` 超时 |
| 签到反馈弱、自动签到状态不可见 | 一键签到 busy/done/failed 三段反馈 + 自动签到开关读 `/settings` 并可写回 |
| 无焦点管理与键盘可达 | `role="dialog" aria-modal`、首按钮自动 `data-dcp-autofocus`、Tab 焦点环、Escape 关闭、关闭后焦点还回侧栏按钮、`:focus-visible` 描边 |
| 轮询不看页面可见性 | `visibilitychange` 隐藏暂停 / 可见补刷 |
| 无一键复制 / 无障碍语义 | 复制摘要、智能定位（视口越界回退）、`aria-controls/expanded/busy` |

在插件目录运行 `npm run check` 可检查前端构建、面板注册、路由和账本。首次安装可单独运行 `npm run check:cold`，详见[安装与上线](#安装与上线)。

**自动签到。** 客户端所有 `useHubStatus()` 调用统一带 `?auto=1`（`lib/client.js` 的 `fetch(\`${STATUS_PATH}?auto=1\`)`），宿主 `lib/panel.js` 的 status handler 判 `prefsNow.autoCheckin === true && url.includes("auto=1")`，在扇出 `probeAll(..., { autoCheckin: auto })` 时顺带幂等领取当天可领积分。**没有额外定时器**，重复打开只领一次、不重复扣分。偏好项 `autoCheckin` 默认 `true`，可在设置里关掉（新额度面板的开关也写这个键）。新额度面板**刻意不触发第二次 `?auto=1`**，只读 `/plugins/dsh-pool/status`（首屏不带 refresh，打开弹窗时补一次 `?refresh=1`），避免并发重复 claim。

**一个下拉装下三家 + 池。** WorkBuddy（国区/国际版多槽位）、Qoder CN、Trae CN 的免费额度合进一个模型列表，按渠道分组旁标积分倍率；`dsh-pool` 作为独立一组出现，含 `hy4flash-free` 等 26 个白名单模型（CodeArts 5 个与老渠道同 id 的自动合并成一条；Gemini 6 个已于 ux-v22 整组移出，不再进池）。模型数以 `GET /plugins/dsh-pool/status` 的 `models` 实测为准，README 不再硬写条数。中途换渠道历史不断。三家协议（OpenAI 方言 / 私有 agent 协议 / 自定义编码流）由本包在中间翻译。**外加 ux-v36 起的自定义路由**：面板里自己填 `baseUrl` + 模型清单，任何 OpenAI 兼容上游都能挂进同一个下拉（见下方「自定义路由」一节）。

**池调度。** `order: "credits-first"` 的排序骨架是 **积分到期时间 → priority → 注册序**（最早到期的先烧；可切 `voucherFirst` 让百炼券殿后）；402/429 自动熔断 60s 换下一条；`xhigh` → `max` 档位降级；真实请求写 `.pool-route.log`，只记 `tokenLen` 不含任何凭据。
### 当日额度优先（`poolBurnExpiringFirst`，默认开）

CodeArts 的每日签到 100 积分**当天 24:00 过期**，过期即归零。只按「套餐期末」排序时，池会把它和几天之后才到期的余额一视同仁，签到分常常烧不掉。

现在排序吃第二个信号：

- 适配层在 `credits()` 的 `doc.credits` 里多报两个字段 `expiring`（当日将过期余额合计）与 `expiringAt`（过期时刻，此处是本地当日 24:00 对应的 UTC 时间）；
- 池内核 `extractCredits` 把它收进 credit；有当日桶时 `expiryMs` 取 `min(套餐期末, 当日过期时刻)`，于是这条路由在「最早过期优先」里天然排到最前；
- `orderedRoutesFor` 额外做一次「latch 让位」：粘性 latch 原本压过一切排序，会把请求按在上一条路由上、继续烧掉长期额度。现在只要头部还有当日桶，latch 就退到当日桶之后（`burnExpiringFirst: false` 可关掉这个让位）；
- **ux-v42 起让位是两级的**：除了当日桶，latch 也不得越过「到期时间更早」的路由（`ranksBefore` 比较到期时间与 priority 两级）。此前的窄条件会让钉在 12-05 到期的 workbuddy2 上的粘性把 11-30 到期的 trae 顶到身后——晚到期的先烧、早到期的先作废，与「最早过期优先」正好相反。同一档（到期时间与 priority 都相同、仅注册序不同）之间粘性照旧生效，例如同为 11-30 到期的 trae / trae2；

### 同档均衡（ux-v47，`balanceCredits`，默认开）

同一天到期、同 priority 的两条同类路由（trae / trae2、workbuddy1..3、qoder1/qoder2）如果只按注册序烧，靠前那条会被一直烧穿。ux-v47 起按余额做**300 分滞回**：

- 两条余额差 **>300** 才换手，切到积分多的那条，之后一直烧它；
- 直到它反过来比另一条少超过 300 分，才切回去 —— 差值落在 300 以内不动，避免在边界反复横跳；
- 「同类」判据是 `kind + 到期时间 + priority` 三者都相同，跨渠道就算到期时间撞在一起也不混算；
- 刚被服务成功的那条会直接成为该档的「当前燃烧目标」（latch 播种），不会被下一轮均衡立刻换掉；
- `GET /plugins/dsh-pool/status` 的 `pool.balance` 能直接看到各档当前烧的是谁；**ux-v48 起**只要该档余额已知就会进报告（不再只有换过手的档才出现），排序走过一次即写入；
- **ux-v48**：同一档有 3 条以上路由时，粘性不再把均衡刚换过去的那条顶回身后（此前的 latch 抬升只认锚点集合，会插到同档普通路由前面，把差值拉回滞回带内）；
- 想退回纯注册序：`orderedRoutesFor(poolId, { balanceCredits: false })`。
- 每次走完一条路由都会 `invalidateCredits()`，当日桶还有剩就立刻强制刷新积分，下一次排序读到的是真实剩余，而不是 5 分钟前的缓存。

100 分烧完之后 `expiring` 归 0、`expiryMs` 回到套餐期末，这条路由自然落回原位——**静默切换不需要任何特判**，全部由排序表达。

---

## 配置（profile 层 `- id: dsh-camel-pool`）

| 键 | 默认 | 作用 |
|---|---|---|
| `autoCheckin` | `true` | 打开面板/侧栏时幂等领取当天签到 |
| `showDockButton` | `true` | 左侧栏显示渠道中心入口 |
| `hiddenChannels` | `[]` | 隐藏渠道（只影响展示，不影响参与） |
| `disabledChannels` | `[]` | 禁用渠道（真正下架其模型） |
| `disabledModels` | `[]` | 禁用模型 |
| `useMaximumContextWindow` | `true` | 上游声明多档窗口时取最大档 |
| `poolEnabled` | `true` | 积分池适配器开关（判默认用 `!== false`） |
| `poolVoucherFirst` | `false` | 切换 `pool.order`：券优先 / 额度优先 |
| `poolMergeModels` | `true` | 合并不同渠道的同名模型（关掉后各渠道单独可选，便于绕开失灵路由） |
| `poolCostFirst` | `false` | 模型列表按性价比排序（免费优先，其余按倍率升序） |
| `poolShowRoutes` | `false` | 在模型名后标注来源渠道 |
| `poolAutoBoostEffort` | `false` | 低额度时自动把推理档位提到 `xhigh` |
| `poolBurnExpiringFirst` | `true` | 当日即将过期的额度优先烧（见「当日额度优先」一节） |

`poolEnabled`、`poolVoucherFirst`、`poolMergeModels`、`poolCostFirst`、`poolShowRoutes`、`poolAutoBoostEffort`、`poolBurnExpiringFirst` 都是 `.volatile()` 字段，切换即时生效、不落盘。改模型/渠道相关键会触发 `deps.onModelsChanged?.()` → `ctx.emit("llm/adapters-updated")`。写入走白名单（`lib/panel.js` 的 settings handler），不在表里的键一律丢弃。设置写入走 `settingsApi.update(HUB_SETTINGS_NS, patch)`，`HUB_SETTINGS_NS` 为 `dsh-camel-pool`，与 profile 条目 id 同源，否则会报 `No configurable plugin entry "dsh-connect"`。

---

## CodeArts 渠道（华为云，按驼峰规则接入）

第 7 条 `registerPoolRoute`，详见 [lib/providers/codearts/README.md](lib/providers/codearts/README.md)。要点：

- **内置**协议引擎，不依赖市场插件 `dsh-codearts`、不另起 shim / provider / 面板；
  协议引擎放 `lib/providers/codearts/vendor/`（4 个实测构建产物），`engine.js` 重导出可读名，
  `index.js` 只做池契约 + 状态挂载 + 4 条 loopback 路由。
- `route.fetch` 对池清洗后的最终 `init.body` 做 `prepareChatBody` 白名单重建，再交给
  `lib/providers/codearts/transport.js`：自签 `SDK-HMAC-SHA256`、用 `node:https` 直连、把
  「累计快照 SSE」转成 OpenAI 增量。**不走全局 `fetch`**——它被 billion-context 接管，会先压缩
  再自签，而对方没有 CodeArts 凭据，于是本地 403 `signed_request_requires_resign` /
  `bili_resign_unavailable`（签名覆盖 body，任何改写都会让上游拒）。
- 积分 / 即将过期额度 / 每日签到 / 上游排队位置 / 本机请求数与 token 用量统一挂到
  `/plugins/dsh-pool/status` 的 `doc.codearts`，由驼峰统一面板读取；输入框下方不显示单独状态行。
- OAuth2 登录（PKCE+DPoP）、粘贴 `security_token`、逐账号管理走
  `/plugins/dsh-pool/codearts-oauth`；渠道状态 / 签到 / 排队走
  `/plugins/dsh-connect/codearts/{status,checkin}` 与 `/plugins/dsh-pool/codearts-queue`。
- `lib/client.js` 追加独立 IIFE `codeartsClient`（只保留设置卡片），`CONTRIBUTIONS` 增一行；
  classic script / `BOOT_PLACEHOLDER` / 凭证零输出约束全部保持。输入框下方信息行已按用户要求移除。
- **只保留 5 个模型**：`deepseek-v4.1-flash` / `glm-5.3-flash` / `glm-5.3` / `kimi-k3` /
  `kimi-k3.1-pro`，按用户点名的顺序硬过滤，上游目录里的其余模型一律不进池。
- **与三个老渠道完全同规则**：`models()` 不看登录状态；这 5 个 id 全部已在 `shared/pool.js` 的
  `CURATED_MODELS`（与老渠道同 id 合并成一条）；`hidden()` 接 `setExternalHidden` /
  `setPickerHidden`，受 `disabledModels` / `disabledChannels` / `poolEnabled` 管辖；`credits()`
  与 `checkin` 字段形状和 trae / qoder 一致。
- `POOL_STATUS_PATH` 仍是 `/plugins/dsh-pool/status`；旧 6 条路由、旧面板、旧额度数据不受影响。

**新增 web 路由注册在 `ctx.inject(["webServer"])` 回调里，须重启 DSH 桌面端才生效**（`lib/*.js` 本身热加载）；
**新增模块文件**（如 `lib/providers/codearts/transport.js`）同样要重新加载插件才会进导入图。

---

## 自定义路由：面板里直接加任意 OpenAI 兼容 API（ux-v36）

**别人下载这个插件后，不必改一行代码就能加自己的中转站 / 自建网关 / 任意 OpenAI 兼容上游。**
插件设置「认证」页的「添加渠道」里，类型选 **「自定义路由（任意 OpenAI 兼容 API）」**，填四项即可：

| 字段 | 说明 |
|---|---|
| 渠道 ID | 小写字母开头，`[a-z0-9-]`，≤32 位；它同时是池路由 key、`channelId`、`providerId`、凭据文件名 |
| 上游地址 | `baseUrl`，`http(s)://` 开头，例如 `https://api.example.com/v1`；末尾斜杠会被去掉 |
| 请求路径 | 默认 `/chat/completions`。池转发 `POST <baseUrl><apiPath>`，请求体是标准 OpenAI 方言 |
| 模型清单 | 上游要暴露的模型 id，逗号/分号/换行/顿号都能分隔，最多 64 个，顺序保留 |

创建成功后按提示：

1. **面板立刻可用**：新行出现在渠道列表里，点「粘贴」把 API Key 存进 `~/.dsh/connect-auth/<id>.key`（0600，纯文本，原样当 `Authorization: Bearer <key>` 发出去，不做任何形状校验）；
2. 在面板保存凭据后自动载入。匿名端点需显式勾选「无需鉴权」。打开「模型」确认成功载入，再从 DSH 新对话中选择。
3. 模型名填错了不用重建渠道：改完上游后点该行的「更新模型」，插件会 `GET <baseUrl>/models`（把 `apiPath` 的 `/chat/completions` 换成 `/models`）拉清单并写回注册表；上游没有 `/models` 时会明确告诉你「该线路可能没有 /models，模型清单可以手填」，此时手改注册表里的 `models` 即可。

### 自定义路由代理与失败语义

在面板「设置 → 自定义路由代理」可为每条自定义路由单独指定出口模式：

- `inherit`（继承全局，默认）：缺少 `proxyMode` 的旧自定义路由按此模式读取，兼容既有配置；
- `direct`（直连）：显式绕过全局代理；
- `custom`（独立代理）：支持 `http`、`https`、`socks5`；SOCKS5 必须写明端口（1–65535），IPv6 地址写成 `[::1]` 形式，禁止携带账号密码、路径或查询参数。

实际代理能力由运行时的可选 `undici` 构造器与请求路径共同决定。缺少对应代理能力或配置非法时，保存与运行期会明确拒绝该配置并保留旧值，**禁止静默改走直连**。只读单路渠道（参见[接入只读单路渠道](#接入只读单路渠道)）仅做状态与余额只读展示，不支持添加账号或签到。

### 与内置渠道的差异（都是刻意的）

- **不过白名单**：`shared/pool.js` 的 `CURATED_MODELS` 只点名了 30 个模型 id。自定义路由的模型名由用户自填，因此走一条合成 curated 条目的旁路（`tier: 5`），**不改写 `poolId`**——请求里的 `model` 就是用户填的原名。
- **没有签到、没有额度行**：它只是一条转发线路，「一键签到」对它报 `unsupported`，额度区不编造数字（上游没有余额接口时宁可不显示）。
- **`priority: 5`**：排在 `qiniu`(-1) / `workbuddy`(0) / `trae`(1) / `qoder`(2) / `codearts`(3) 之后、`bailian`(9) 之前，即内置额度先用，自定义线路兜底。
- **探活是本地合成的**：`channelOf()` 给它 `localOnly: true` 与空 `statusPath`，面板不发任何回环请求（否则会打到自己）；状态只看「Key 文件在不在」。
- **禁用照常生效**：`disabledChannels: ["<id>"]` 整条下架，`disabledModels: ["<id>/<model>"]` 只下架单个模型。

### 密钥去哪了

三级读取，与七牛/百炼同一套语义（`lib/providers/pool/custom-routes.js` 的 `createCustomKeyReader`，缓存 10s）：

1. 环境变量 `CUSTOM_<ID>_API_KEY`（id 里非 `[A-Za-z0-9]` 的字符换成 `_` 再大写，例如 `my-router` → `CUSTOM_MY_ROUTER_API_KEY`）；
2. `~/.dsh/connect-auth/<id>.key`（面板「粘贴」写的就是这里）；
3. 宿主凭据服务 `ctx.get("credentials").resolve(...)`。

三者都空时该路由**不注册**（启动日志一条 warn，不影响内置渠道），在面板补齐凭据后自动加载，手工改外部文件后可重新加载插件。**没有任何地方会输出 key 明文**：`.pool-route.log` 只记 `tokenLen`。

---

## 多账号与「同号」保护（ux-v38）

同一个渠道可以加多个槽位（`trae` / `trae2`、`qoder1` / `qoder2`、`workbuddy1` / `workbuddy2`…），它们各自独立持有凭据、各自报余额。但有两件事必须说清楚：

### 桌面端只能登一个 Trae 号 —— 这是上游限制

Trae 桌面 App 的登录态只存在 `%APPDATA%/Trae CN/User/globalStorage/storage.json` 的一个 `iCubeAuthInfo://icube.cloudide` 条目里。**换号登录就是把那一个条目覆盖掉**，所以「桌面上登了小号、另一个号就显示不可用」是必然的，插件无法改变。

插件自己的槽位不走桌面端：每个槽一套 `(deviceId, 私钥)`，凭据落在 `~/.dsh/connect-auth/trae.json` / `trae2.json`，彼此独立。**要让两个槽指向不同账号，必须分别用浏览器登录**（池浮层 → 「＋ 添加路由」→ Trae 卡片 → 「登录」）。

### 自动 adopt 不再替你做决定

`keepalive` 的自动 adopt 原本只有一个用途：**把本槽救活**。但当本槽 token 到期、而桌面端登着另一个号时，旧逻辑会整份搬过来 —— 于是所有 Trae 槽在 30 秒内被统一成桌面端那个号。症状就是「两个 Trae 显示一模一样的额度」。

现在 `lib/providers/trae/keepalive.js` 的 `adopt()` 分三档：

| 本槽状态 | 桌面端 | 行为 |
| --- | --- | --- |
| 还没有账号（新槽 / 快照坏） | 任意 | 放行 —— 这是唯一合理的首次导入 |
| 有自己的账号，且与桌面端**相同** | 同号 | 交给 `newerThan` 判定，谁新用谁（共链续期） |
| 有自己的账号，且与桌面端**不同** | 异号 | **拒绝**，记 `adoptBlocked`，等你在面板里显式换号 |

被拒绝时 `GET /plugins/dsh-trae-connect/status`（以及 `/2/status`）的 `keepalive` 段会带 `adoptBlocked: { at, localUserId, desktopUserId }`，池浮层里这一行也会挂红标「同号」。

### 面板上的三个动作

池浮层 → 「＋ 添加路由」→ Trae 卡片每一行有两个按钮：

- **登录 / 重新登录**：带 `expectUserId`（= 本槽当前绑定的 userId）发起 PKCE。登成别的号会被后端 `login.js` 的账号守卫**当场作废**，不会污染本槽。
- **换号**：故意不带 `expectUserId`，允许登成另一个账号并把本槽改绑过去。这是唯一会改变槽位归属的操作，必须人点。

槽位行还会显示 `账号名 · userId 后 6 位` —— 以前两位都只显示「特依安」，两个槽塌成一个号时界面上完全看不出来。

### 同号告警

池状态文档的每条路由新增 `identity: { userId, account }`（由各 provider 的 `credits()` 自报，目前 trae 提供）。浮层把**同 kind 且 userId 相同**的路由标成「同号」，`title` 里列出是哪几条、userId 是多少。判重在界面 —— 池内核不据此做任何路由决策，请求照样按优先级与余额分发。

### 设备身份隔离：两个号各用一套设备（ux-v39）

ux-v38 只挡住了「自动 adopt 换号」，但还有一条更隐蔽的掉线路径：**两个槽共用同一个 `deviceId`**。

服务端对同一个 `DeviceID` 只保留最近一次 AuthCode 登录注册的那把公钥。实测矩阵：

| 链 | 私钥 | 结果 |
| --- | --- | --- |
| 特依安链 | 特依安钥 | OK |
| 特依安链 | 桌面钥 | 20403 |
| 桌面链 | 特依安钥 | 20403 |
| 同一把钥 | 换 deviceId | 20403 |

也就是说 `(deviceId, 私钥)` 必须成对且唯一。旧实现里 `slotIdentity()` 会在「本槽与桌面端同号」时**故意复用桌面身份**（桌面 `deviceId` + 桌面密钥对），想让桌面端跟着一起活下去。可一旦这个槽换成了别的号，它就变成「拿桌面的设备号给另一个账号续期」—— 谁先重新登录，谁就把对方顶成 20403。旧 `trae2.json` 的 `device.deviceId` 至今仍是桌面端那把，就是这条路径留下的。

ux-v39 改成**一律用本槽自己的身份**：

| 位置 | 行为 |
| --- | --- |
| `slotIdentity(doc, desktop)` | 只取 `doc.device`；发现 `local.deviceId === desktop.deviceId` 就返回 `undefined` → 调用方 `newDeviceId()` 造一套新的。**不再按账号复用桌面身份。** |
| `conflictsWithDesktop()` | 撞车判定抽成单一函数，`renew` / `status` / 池文档三处共用。判不出账号归属时按撞车处理（宁可停下也不乱签）。 |
| `keyMaterial(doc)` | 撞车时**拒签**并记 `deviceCollision`，绝不拿桌面设备号去签别人的链。 |
| `renew()` | 撞车直接早退（`code: "device-collision"`，`dead: true`），不再发出必然 20403 的请求。 |
| `writeBackToDesktop(doc)` | 新增设备号守卫：**本槽设备号 ≠ 桌面端设备号时一律不写回**。独立设备的 refreshToken 写回桌面端会让桌面端拿到不属于它设备的凭据。 |
| `status()` | 透出 `deviceId` 与 `deviceCollision`；池路由 `identity` 仅在 `deviceCollision === true` 时提供设备号，浮层据此挂红标「撞设备号」。 |

**撞车槽的自愈方式**：在池浮层对这一行点「换号」，用浏览器登一次。PKCE 登录会生成一套全新的 `deviceId` + 密钥对（`credentialFromLogin`），本槽从此与桌面端再无交集。

### 自动续期不再「掉一次就废」：CodeArts 的三条加固（ux-v40）

用户反馈原话：*「我的华为的codearts号为什么总是掉，总是要重复登录」*。

华为签发的 token 有效期是**固定 2 小时**（不会因为一直在用而顺延），插件靠 `refresh_token` 每 5 分钟保活、到期前 30 分钟续。链路上有三处会让这条保活静默失效：

| 缺陷 | 现场 | 后果 |
| --- | --- | --- |
| 续期 POST **没有超时** | `refreshToken()` 的 `abort` 由调用方传，而两处 `refresh()` 都没传 | STS 接了连接不回时那个 promise 永不 settle，`_inflight` 永久占位 → 该号在进程存活期内**再也不会续期**，2 小时后必掉，重启 DSH 才好 |
| 失败一律标 `stale` 落盘 | `catch { cred.stale = true; persist(...) }` 不区分原因 | 一次 ECONNRESET / 超时就把号判成「必须重新登录」，写进磁盘后每轮 `keepAlive` 都跳过它 |
| 先落盘再更新内存 | `await persist(next)` 抛错会进 catch | 上游已轮换出的新 `refresh_token` 被丢掉，磁盘上留着已作废的旧那份 → 之后每次续期都是 `invalid_grant`（一次性 + reuse 检测） |

ux-v40 的改法：

| 位置 | 行为 |
| --- | --- |
| `REFRESH_TIMEOUT_MS = 25e3` | 续期请求带 `AbortSignal.timeout`，挂住 25 秒就失败返回，`_inflight` 一定会被 `.finally` 清掉。 |
| `isDefinitiveRefreshRejection()` | 只有 `refresh token failed: 400/401/403` 或 `invalid_grant` / `invalid_token` / `InvalidDPoPHeader` 家族才标 `stale`。超时、ECONNRESET、代理半开这类**保留凭据**，下一轮保活自己会活过来。 |
| `_refreshFailedAt` + `REFRESH_RETRY_GAP_MS = 2e4` | 非 stale 失败后 20 秒内不重撞：`refresh_token` 一次性，请求停在「已送达、响应没回来」时立刻重试就是拿废 token 撞 `invalid_grant`，会把整个 token family 判死。 |
| 先 `this._cred = next` 再 `persist(next)` | 写盘失败只记 `lastRefreshError`，**不丢**上游刚轮换出的新 token，也不回头标 `stale`。 |
| `lastRefreshError` → `store.list()` → `codeartsAuthStatus().accounts[].refreshError` | 面板能说清「这次为什么没续上」，而不是只显示一个 stale 红标。 |

历史证据：`.codearts-accounts.json.bak-1794726787427`（2026-11-14）里 `stale: true` 而 `refreshToken` 的 `counter` 已经是 **15** —— 自动续期实实在在跑通了 15 次，是第 16 次失败把号写死成「必须重新登录」。

#### 还有两条「续期成功了却照样掉」（ux-v41）

`refresh_token` 是**一次性**的：每次续期上游都会把旧的那枚作废、发一枚新的。所以「拿到了新 token 却没写回磁盘」和「续期失败」是同一个下场 —— 之后每次续期都是 `invalid_grant`，整个 token family 判死。ux-v40 之后还剩两条这种通道：

| 通道 | 触发 | 修法 |
| --- | --- | --- |
| 槽位在等 STS 响应期间被 `invalidate()`（重读磁盘、暂停、置顶、重新登录都走它） | `refresh()` 的 `stillCurrent()` 为假 → 刚拿到的新凭证被 `return next` 直接丢弃，磁盘还是已作废的旧 token | 这种情况仍尝试补落盘，但带守卫：**只有文档里该账号的 `refresh_token` 还是本次消费的那一枚**才写；用户刚重登换了新链时守卫不成立，绝不覆盖 |
| 保活失败被静默吞掉 | `void store.keepAlive().catch(function () {})` | 把 `{ checked, refreshed, needsLogin }` 与各槽位 `lastRefreshError` 原文写进宿主日志，同一句话只打一次 |

一句话总结现在的行为：**只要这台机器上还有一份没被判死的 `refresh_token`（活 30 天），插件就会自己续下去**；真正需要重新登录只剩三种情况 —— 上游明确判死（`invalid_grant` / `InvalidDPoPHeader`）、账号被上游吊销、或者 DSH 连续关闭超过 30 天把 `refresh_token` 也放凉了。

---
## 后续：添加更多渠道以扩充模型选择

池内核对外只认一个契约 `registerPoolRoute(route)`（`lib/shared/pool.js:99-105` 硬校验）。新增一条渠道 = 在 `lib/providers/pool/index.js` 的 `apply()` 里多注册一个 route 对象：

```js
registerPoolRoute({
  key: "myprovider:slot1",          // 全局唯一
  kind: "openai",                   // 协议方言
  providerId: "myprovider",        // 宿主适配器 provider
  channelId: "slot1",              // 注意 Qoder 的 channelId ≠ providerId
  displayName: "我的渠道",
  priority: 1,                      // 越小越优先；券类给 9 殿后
  voucher: false,
  chatUrl()     { return "https://…/chat/completions"; },
  token()       { return readAuthFile(); },   // 凭据零输出，只返回字符串
  models()      { return cachedCatalog(); },  // [{id,name,contextWindow,maxTokens,reasoning,input}]
  hidden()      { return prefs.disabledModels; },
  credits()     { return probeRemaining(); }, // TTL 300000 缓存
  status()      { return "signed-in"; },
});
```

注册完 `onPoolRoutesChanged` 会自动 `ctx.emit("llm/adapters-updated")`，模型下拉立刻出现新分组；`pool.status` 的 `routes[]` 也会多一条。参照现有路由（按 `priority` 升序）：`qiniu`(-1，合成余额)、`workbuddy:workbuddy1`/`workbuddy2`(0)、`trae`/`trae2`(1)、`qoder1`/`qoder2`(2)、`codearts`(3)、`custom:<id>`(5，用户在面板里自建，**不需要改代码**，见上方「自定义路由」一节)、`bailian`(9，`providerId: "aliyun-bailian"`，`voucher: true` 强制殿后)。渠道侧的适配器同样在 `lib/index.js` 的渠道循环里按 `PROVIDERS` 追加即可。

**路线 A（后续升级）**：若想把池内核真正拆成一个独立 npm 包、由多个插件共享同一份状态，用 `globalThis[Symbol.for("dsh-pool.state.v1")]` 做跨包单例（规格 8.3 首选方案），避免两份内核各自维护 latches/credits 缓存。当前路线 B 已满足独立化目标，暂不需要。

---

## 查看积分到期与排查路由

从侧栏打开「驼峰积分池」，概览的「近期到期」按上海时间展示每个钱包最近一笔期限。点按一行即可展开对应路由，选择「查看积分包」进入已筛选的明细。点按筛选标签旁的 × 可回到全部渠道。相同套餐按到期时刻分组。

- 「上游」来自服务商返回的时间。「登记」来自本机登记表。「估算」按已有政策推算，实际期限以服务商为准。没有可靠分包金额时只显示时间，不能据此推断整条路由余额都会到期。
- 「刷新此路由」只重读所选渠道的额度，保留其他渠道快照。顶部刷新会更新全部渠道。没有到期时间的余额仍参加汇总，已耗尽、重复或失效的读数不会列入近期到期。
- 首次连接遇到空响应，插件会在当前模型的可用候选中继续尝试。已经开始转发回答后不会自动重发。若没有可用候选，请在路由卡片检查登录状态、上游限制和冷却倒计时。

接口 `GET /plugins/dsh-pool/status?refresh=1&route=<路由键>` 返回全池快照，仅强刷指定键。路由条目的 `expiry` 使用 ISO 时间，`expirySource` 说明来源，`expiryAmount` 仅在当前一笔金额可确认时存在。只有 `pool.supportsRouteRefresh` 为真时才显示单路刷新按钮。旧版客户端可继续省略 `route`。

### WorkBuddy 限免与回退

- DSH 在运行且账号已登录时，驼峰默认每分钟核对一次上游模型目录。按账号和模型 ID 分开判断活动价格，不用对话探测。已知的活动起止和额度重置由本地计时器更新。模型页可见时每 15 秒读取宿主状态，提前下线或延长以最近一次成功同步为准。离线或更新失败时暂停使用过期的免费资格。
- 从候选列表选中免费的 WorkBuddy 线路后，发送前会复核超过 15 秒的报价。若变价、无法确认免费、用尽额度或在实际输出前遇到可重试错误，按原顺序尝试下一条可用线路。普通合并模型的后续线路可能收费。只接受免费调用时请选择 `free-auto`，全部免费候选失效时会停止。
- 上游报 6004 时，仅暂停该账号的这款模型。优先采用上游给出的重置时间，缺失时按北京时间次日零点恢复。手动锁定的线路不会自动扩展。收到正文、推理或工具调用后不跨线路重发，避免重复执行。

### WorkBuddy 额度连接

个人与企业额度查询均为只读余额接口，会从对应官方域名的系统解析结果中选择可响应的地址。探测仅向根路径发送不带账号信息的 HTTPS HEAD，同域名的多个账号共享 30 秒选址结果与 5 分钟单地址故障冷却。额度查询仍使用原域名和证书校验，各账号独立鉴权；若已选地址在只读额度查询期间遇到建连或响应体中途传输层断连（如 `ECONNRESET`），当次会自动切换至同域名尚未尝试的地址（最多 4 个），完整响应后的 HTTP 状态码、TLS 证书错误或主动取消均不重试。本次调整不影响对话、登录、签到或代理配置。

### 频控与重试

遇到 HTTP 429 时，按响应头 `Retry-After` 提示的秒数等待。路由详情可查看频控倒计时和近期响应头耗时。多条路由受限时，等待时间以最早可能恢复的一条为准。并发已满时的 3 秒是建议复查间隔，实际释放时间取决于在途请求。刷新积分不会重置窗口。

用量统计会增量读取当前日志和上一份轮转日志。非流式 `hindsight-auto` 请求如果遇到流中断或错误帧，会返回 HTTP 502 和 `pool_stream_error`，避免将不完整的回答当作成功结果。

## 安装与上线

1. 准备带模型服务的 dsh。清单声明的宿主范围为 `>=0.1.7 <0.4.0-0 || 0.4.0-rc.1 || 0.4.0-rc.2`，0.4 系列仅支持 `0.4.0-rc.1`、`0.4.0-rc.2`，不含其他预发布版和正式版。Node.js 范围为 `^22.19.0 || >=24.0.0`。图形面板需要 dsh 的 Web 服务、React 和客户端插槽。无需预装渠道中心、独立渠道插件、代金券插件或全局 npm 包。
2. 下载并解压完整发布包，或检出完整仓库。在 dsh 插件管理器中选择含 `package.json`、`cordis.patch.yml` 和 `lib/` 的目录。支持插件管理工具的环境也可使用 `plugin_manager action: install_bundle target="<插件目录的绝对路径>"`。前端已经构建，无需手工修改 profile 或执行安装脚本。
3. 按宿主提示重新加载。首次安装或更改装载配置后若未出现入口，重启 dsh 并打开新会话。从侧栏「驼峰积分池」或插件设置进入渠道中心。首次启动显示空账本、未登录状态或「等待渠道就绪」均属正常。
4. 在侧栏打开「驼峰积分池」。未配置账号时，概览自动展开首次使用指南。已配置过的用户可点「＋ 添加路由」随时打开。检查 Node、DSH SDK、模型服务、设置服务和渠道依赖，再选一个渠道。SDK 版本反映已加载的模型组件，宿主版本以 DSH 自身显示为准。
5. 浏览器授权可选 WorkBuddy、Trae、CodeArts、豆包工作。Qoder 使用 PAT。百度搭子和小浣熊需先在本机客户端登录，WPS 灵犀还需要提供本人账号的登录凭据。使用第三方 API 时填写唯一 ID、兼容地址、请求路径、模型 ID 与密钥。仅无鉴权端点可以勾选匿名，避免向不可信地址发送密钥。
6. 创建和保存后自动载入所选渠道。点「重新检测」检查账号状态，再点「查看模型列表」。新建 DSH 对话，选择积分池中对应模型，发一条短消息。能看到模型只代表本地配置已载入，上游授权、余额和计费以服务方为准。删除、修改外部配置或首次装载插件仍可能需要重新加载。
7. 百炼和七牛可直接添加 API Key。百炼代金券余额查询另需授权，使用模型可能产生费用。环境变量、已有七牛文件和宿主凭据优先，保留原有来源。面板添加的内置密钥在当前 DSH 目录的 `connect-auth/builtin/` 下以明文单独保存，请限制本机访问。不要分享凭据、状态文件或含密钥的备份。

**版本核对**　[GitHub v2.0.1](https://github.com/daybyday66/dsh-camel-pool/releases/tag/v2.0.1) 附件的包版本为 2.0.1，设置页页脚显示 `ux-v99`。源码补丁 `ux-v100` 增加了签到到账后的单渠道余额刷新，`ux-v101` 增加了小浣熊的单项验证和自动核对。旧标签 `v2.0.0+rev.2` 对应 `ux-v95`。升级时保留原来的 DSH 配置目录，避免并行启用两份插件。

**从 1.0.50 升级**　先停止新请求，等待在途请求结束，备份当前配置、路由表、用量账本、游标与账号限制记录。备份只保存在本机。旧路由缺少 `proxyMode` 时沿用全局策略。核对独立代理能力后再启用对应路由。首次启动后检查设置页内核标记、模型列表、出口、余额和用量，确认无重复槽位后恢复流量。

**渠道与登录状态**　账号清单来自 `connect-channels.json`。池还会按可用凭据注册百炼代金券等内置路由。检查本机当前正在运行的路由可使用下文的 `GET /v1/quota`。登录失效时，WorkBuddy 显示 `offline`，在对应槽位重新登录后再看余额。临时网络故障有历史读数时显示 `stale`，首次读取失败显示 `error`。登录切换后旧的续期和余额结果不会替换新账号。

WPS 灵犀需要安装桌面端。配置的路由在发现桌面端后即可挂载。目录和余额读取不等待桌面会话，使用桌面桥时再登录。已挂载只代表存在该路由，能否调用还取决于登录状态和桌面服务是否可用。

**已有用户升级**　保留原来的 `DSH_HOME` 和设置。只有已经启用旧版 `dsh-connect` 或重复注册同一组路由的整包时才需先停用旧包。若使用专有百炼工作区，升级前将自己的兼容模式基址设为 `ALIYUN_BAILIAN_BASE_URL`。未设置时使用公共基址，不再使用作者的工作区。百炼和七牛的密钥在加载时检查，补配后请重新加载。

### 首次启动与可选配置

宿主默认目录为 `~/.dsh`。自定义 `DSH_HOME` 时，建议使用可写的绝对路径。首次启动创建 `connect-auth/` 和 `connect-channels.json`，默认模式为 `{"version":1,"mode":"defaults"}`，沿用内置槽位和历史 WorkBuddy 凭据发现。管理渠道后使用显式 `channels` 数组，空数组也会保留。已损坏的注册表在读取时回退，修复或备份后再编辑。用量、日志和缓存按需生成。切勿共享整个目录或含令牌的 `.pool-shim.json`。

| 可选变量 | 用途 |
| --- | --- |
| `DSH_PORT`、`DSH_WEB_URL` | 通常从当前面板请求取得端口。无请求上下文时可指定端口或回环 HTTP 地址，支持 IPv6（如 `http://[::1]:8123`）。WorkBuddy 登录脚本另支持 `--port` |
| `DSH_POOL_SHIM_PORT`、`DSH_POOL_SHIM_TOKEN` | 本机池代理默认优先使用 5850，占用时改用动态端口，设 0 可直接分配。默认生成并复用独立随机令牌，设 `DSH_POOL_SHIM_TOKEN=random` 时仅在内存中生成，不写入或更新 `.pool-shim.json`。依赖该文件的外部工具请使用默认模式 |
| `DSH_POOL_FETCH_RESCUE=1` | 额外接管宿主的全局 `fetch`，代理连不上时改走直连。默认不接管，不会影响内置直连请求；配置了独立代理模式（`inherit`/`direct`/`custom`）的自定义路由始终严格遵守各自出口策略。开启后会在最后一个实例卸载时解除 |
| `WORKBUDDY<N>_AUTH_FILE`、`QODERCN_PAT` | 可选账户凭据。WorkBuddy 按槽号指定文件，例如 `WORKBUDDY1_AUTH_FILE`，Qoder 也可使用面板导入 |
| `DSH_TRAE_DATA_ROOT`、`DSH_TRAE_INSTALL_DIR` | Trae 桌面数据目录的父目录、非标准安装目录。导出模型目录优先用内置 SQLite，缺失时尝试 Python，再回退到内置模型 |
| `DSH_DOUBAO_BROWSER`、`DSH_DOUBAO_PROFILE`、`DSH_DOUBAO_CDP_PORT` | 豆包工作可指定 Edge、Chrome 或 Chromium 可执行文件、专属浏览器目录和调试端口 |
| `DSH_DUMATE_DIR`、`DSH_DUMATE_PORT`、`DSH_XIAOHUANXIONG_AUTH_FILE` | 分别指定 DuMate 的 `qianfan-desktop-app` 目录、回环端口和小浣熊 `auth.json` |
| `DSH_XIAOHUANXIONG_MIN_INTERVAL_MS`、`DSH_XIAOHUANXIONG_MAX_OPENS`、`DSH_XIAOHUANXIONG_OPEN_WINDOW_MS`、`DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS`、`DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS` | 小浣熊调用节拍的本地上限：默认最小间隔 12 秒、4 次/60 秒、20 次/60 分钟；任一打满就跳过小浣熊改用其它渠道。设为 `0` 关闭对应窗口。另 `DSH_XIAOHUANXIONG_CLIENT_VERSION` 可覆盖出站 `x-client-version`（须为可见 ASCII，否则回退 1.3.6） |
| `ALIYUN_BAILIAN_API_KEY`、`ALIYUN_BAILIAN_BASE_URL`、`DSH_VOUCHER_PORT` | 百炼模型密钥、HTTPS 基址（默认 `https://dashscope.aliyuncs.com/compatible-mode/v1`）、可选的本地余额插件端口。余额查询也支持单独配置的阿里云 BSS 凭据 |
| `QINIU_API_KEY`、`CUSTOM_<ID>_API_KEY` | 七牛和自定义路由的可选环境密钥。自定义 ID 转大写，非字母数字替换为下划线 |

路径按当前系统解析。Windows 的 DPAPI、进程和注册表读取只在对应平台可用。未安装桌面产品或缺少解锁工具时，可使用渠道支持的手工登录或凭据导入方式。缺少设置写入接口时仍可查看状态。缺少核心模型适配器时需要修复宿主安装，普通 Node 进程不能独立提供 dsh 服务。

### 给本机其它程序用的接口

池代理除了 OpenAI 兼容的 `/v1/models` 和 `/v1/chat/completions`，还有两个接口。请求都要带 `Authorization: Bearer <Key>`，Key 就是 `.pool-shim.json` 里的 `token`，只接受本机访问。

**`GET /v1/quota`**　只读额度，数据来自插件每 10 分钟更新一次的缓存。

| 字段 | 含义 |
| --- | --- |
| `total` | 总积分，共用同一余额的渠道只算一次 |
| `channels[].balance` | 余额，读不到或不计余额时为 `null` |
| `channels[].status` | `ok` 正常、`empty` 用完、`stale` 读取失败但有历史余额、`unknown` 能用但余额未知、`error` 读取失败、`offline` 未登录、`unmetered` 不计余额 |
| `channels[].cooldownUntil` | 上游冷却与本地频控窗口中较晚的结束时间，没有限制时为 `null` |
| `channels[].health` | 近 7 天的成功、失败次数和成功率，另有逐日明细，没有记录时为 `null` |

**`/v1/delegate`**　把一件活派给 dsh，需要启用 dsh-nats-collab 和 ds-harness-remote 两个插件（前者靠后者开会话）。

- `POST`，请求体 `{"task": "要做的事", "cwd": "项目完整路径"}`，返回 `thread`。
- `GET ?thread=…` 返回 `state`（`queued`、`running`、`done`、`failed`、`stopped`、`gone`）、实际使用的 `model`、最后一条回复 `text`、失败原因 `error` 和工具步骤 `steps`。
- `DELETE ?thread=…` 停止。

使用前要知道：

- 这样开出来的会话权限是 `danger-full-access`，不会逐步询问，能改文件也能执行命令。
- `cwd` 必须在 dsh-nats-collab 的 `spawnAllowedRoots` 白名单里。
- 每个项目只开一个会话。做完后同一目录再派活，会接着用这个会话，能看到之前的上下文；正忙时返回 409。
- 全局最多 3 个会话，而且 dsh 不会主动卸载它们，归档也不算。要派给第 4 个项目，或者这个项目被 Gemini、Muse 派出的会话占着时，只能重启 dsh。
- 使用的模型由 dsh 的默认设置决定。桥只检查 `model_route` 是否存在，不会据此切换渠道，因此可以不传。

### 开发与自检

```sh
npm run check:cold
npm run check
npm run check:imports
node scripts/build-client.mjs --check
```

`check:cold` 在临时用户目录运行，隔离凭据和代理，禁止访问外网。覆盖 13 个冷启动场景（含 `late-llm`、`late-credentials`、`handoff`、端口冲突、纯内存令牌和快速卸载重载）与 4 项去重校验。WorkBuddy 命令行登录使用本地模拟服务。默认用宿主接口替身，可将 `DSH_HOST_DEPS_DIR` 指向本机 dsh 的实际 `node_modules` 再测。测试不会扫描其它插件或临时解包目录。运行时 `undici` 等可选 peer 缺失时会安全降级；需要独立代理的能力缺失时会明确拒绝不支持的代理配置而不会自动改走直连。历史 Gemini 工具不属于安装步骤，旧模块缺失时会提示跳过。

---

## 验收清单（规格 8.4）

1. `npm run check` 与 `npm run check:imports` 通过。
2. `GET /plugins/dsh-pool/status` 返回 200。未接入渠道时允许空路由表和空模型列表。
3. `GET /plugins/dsh-connect/usage` 在首次启动时返回空历史或零用量。
4. `GET /plugins/dsh-connect/status` 返回已配置渠道，未登录不会使其它渠道失效。
5. 登录一个可用渠道后，模型选择器能显示该渠道可供使用的模型。
6. `poolEnabled` 切换立即生效；
7. `poolVoucherFirst` 切换改变 `pool.order`；
8. 真实池请求写 `.pool-route.log`，`tokenLen` 有值、**无任何凭据**；
9. 402/429 触发熔断 + latch，`xhigh` → `max` 降级；
10. 回滚演练可还原。

### 状态快照现读修复（8.4 第 6/7 项）

8.4 验收时发现 `pool.order` / `active` **永久滞后**：`poolEnabled` / `poolVoucherFirst` 是 `.volatile()` 字段，`settings.update()` 走 `updateVolatile()` 原地改内存，不写 profile patch、不触发 `apply()` 重跑；而 `lib/shared/pool.js` 里 `providerActive` / `voucherFirstDefault` 两个模块级旗标**只在 `apply()` 启动时写一次**，`poolStatusDocument()` 的 `active`(`:543`) 与 `order`(`:555`) 读的正是这两个旗标。真实转发/模型现读偏好（`providers/pool/index.js:399`、`enabled():251-255`）不受影响，只有状态快照字段落后。

修复在**挂载层文档投影**，不动状态机：`lib/providers/pool/index.js:709-718` 的 status handler 现读 `readPreferences()`，把活值传给 `poolStatusDocument({ voucherFirst: prefs.poolVoucherFirst === true })`（`:538` 的 `??` 本就支持覆盖）并覆写 `doc.active = prefs.poolEnabled !== false`。实测（`_tools/verify-fix.mjs`）：切 `poolVoucherFirst` 后 `pool.order` 在 3s 内变 `voucher-first`、关 `poolEnabled` 后 `active=false` 在 1.5s 内跟上，恢复后回到 `credits-first` / `true`，`routes=6` / `models=41` / `broken=[]` 恒定。

---

## 路由掉了怎么查（ux-v31）

路由「莫名其妙掉了」以前只能靠猜，现在按顺序看三处：

1. `GET /plugins/dsh-pool/status` 里那条路由的 `modelCount` / `rawModelCount` / `droppedModels`：`rawModelCount>0` 但 `modelCount=0` 是白名单把上游 id 全滤了（看 `droppedModels` 里是谁，缺了就往 `CURATED_MODELS` 加一行）；`rawModelCount=0` 是目录/凭据层就没给出模型（Trae 看 `trae-cn/models.json` 在不在、产品是不是误判成 solo）；路由整条不在 `pool.routes` 里是 shim/注册层没起来（看 DSH 日志里 `dsh-trae-connect: 回环 shim 启动失败`）。
2. `pool.broken`：`auth` 冷却 10 分钟，`quota`/`transport` 60 秒内自愈；凭据真变了（续期/换号/重登）插件才会清熔断（ux-v31），同条 token 每 30 秒巡检不再清。也可以手动 `POST /plugins/dsh-pool/breakers?route=trae` 清一条。
3. Trae 专用：渠道行上的「续期」「登录」按钮；`needsLogin` 置位说明 refresh 链已废（20101），只能浏览器重新登录造新链，续期再试只会继续失败。

## 回滚

发现异常出口、身份字段泄露、重复请求或新增账不一致时，立即停写并保留现场。RC2 会恢复旧身份字段行为，不建议用作默认回退版本。旧版 v1 不识别独立出口策略，写入时可能丢弃未知游标扩展字段。现有离线演练仅覆盖隔离状态四步回退，**未验证生产环境原地降级**。

1. **回退前**：停止写入并排空在途请求，备份现有 profile、插件配置、增量用量账本、游标扩展与自定义路由代理策略。
2. **启动旧版**：在 dsh 插件管理器里移除当前版本并安装原版本。旧版从显式空路由表开始，仅恢复经核对的兼容路由，保持 `direct` 与 `custom` 代理模式路由停用；原来使用旧版渠道中心时，确认没有重复路由后再启用它。重启 dsh 并核对已登录渠道和模型列表。
3. **重新升级**：以最新账本为准，逐项核对并恢复游标扩展与代理策略，切勿拿旧备份整份覆盖回退期间新增的数据。

---

## 约束

- 运行时 Node `^22.19.0 || >=24.0.0`（实测 v22.20.0）；`type: module`。
- `lib/client.js` 是生成器合成的 **classic script**，禁止顶层 `import`/`export`；新增贡献必须是独立 IIFE 并加进末尾 `CONTRIBUTIONS` 数组。module-loader 的 `id` 必须等于 npm 包名。
- 所有 HTTP 端点只对 loopback 放行（`originIsLoopback` 缺失 Origin 即放行）；`abortOnClientDisconnect` 必须用 `res.on("close")` + `!res.writableEnded`。
- `BOOT_PLACEHOLDER` 不要删。
- **凭证零输出**：日志、端点响应、`.pool-route.log` 都不落任何账号/ token 明文，凭据只存 0600 本地文件。
- `lib/shared/pool.js` 的 scrub 是**非恒等替换**（正则/guard 认 `[R]`、replace 写 `[D]`），不要「顺手统一」成同一个字面量。

## 接入只读单路渠道

从 [最小驱动示例](scripts/fixtures/virtual-driver.js) 开始。新增一个驱动文件，在 [驱动注册表](lib/drivers/registry.js) 的内置注册区导入并调用一次 `registerDriver(driver)`。运行中注册也使用同一函数，保存它返回的注销函数，卸载时调用。无需编辑核心层、面板和账号注册表。

- 将 `autoMount` 设为 `true`，提供稳定唯一的 `kind`、`displayName` 和同步 `create()`。默认路由键、渠道 ID 和 provider ID 随单路驱动确定。用 `defaults` 声明限流、优先级等默认能力，实例可以覆盖。公开说明放在 `panel.description`。
- 路由提供 `models()`、`chatUrl()`、`token()` 和按需的 `credits(signal)`。余额使用 `remaining`，套餐用 `packages`，最早到期时间用 `earliestExpiry`。仅提供公开字段，凭据留在闭包内。面板只读展示，不能添加账号或签到。
- 需要异步准备时另提供 `start({ ctx, signal, readPreferences })`，遵守取消信号，返回同一规格或空值。占用的资源用路由 `dispose()` 释放。多账号、凭据导入、模型刷新和签到仍按各自的可管理渠道契约接入。
- 用 `node scripts/check-driver-e2e.mjs` 复核冷启动、运行中注册、聊天、两个状态接口、配额、日历和注销。示例只连接测试回环服务。
