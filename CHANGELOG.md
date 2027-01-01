# 更新记录

本文件记录池内核与面板的行为变更。`patch` 字段（`GET /plugins/dsh-pool/status` 的
`patch`）就是这里的版本号——面板页脚会把它显示成「内核标记」，两者逐字对应。

## 补丁 ux-v101 · 2.0.1（2027-01-02，源码更新）

- 概览支持单独验证小浣熊。打开面板或切回窗口时核对领取结果，保留其他渠道当天的签到进度。
- 开启自动签到后，后台每 20 分钟只读复查待验证的小浣熊，首次确认外部已领时更新已缓存的余额。后台不会启动验证或提交领取。
- 旧版留下的「已尝试」记录可以继续核对。切换账号、跨日、停用渠道或卸载时，过期结果不会被当作当天的成功回执。

## 补丁 ux-v100 · 2.0.1（2027-01-02，源码更新）

- 后台签到到账后立即补查对应账号的余额。无需打开面板或等下一轮定时刷新，积分池只读接口即可在查询完成后计入新余额。
- 忽略签到前发出、到账后才返回的旧余额。已签、待验证和失败回执不会触发额外查询，找不到对应渠道时不会刷新全池。

## 补丁 ux-v99 · 2.0.1（2027-01-01）

- WorkBuddy 的限免按账号和模型独立刷新。模型页会在活动开始、结束或额度重置时复查。短暂读不到凭据时保留当天的用尽记录，恢复后自动核价。
- 普通合并模型也会在发送前复核 WorkBuddy 免费候选。遇到变价、6004 或可重试的上游错误时，按原顺序换路。仅出现空开场帧时仍可换路。开始输出正文、推理或工具调用后不重发。普通线路可能收费，`free-auto` 仍严格限于免费候选。
- 改善 WorkBuddy 双账号只读余额查询的断线恢复，增加 DSH 0.4.0-rc.2 兼容性，保留 rc.1 支持。包含下列 ux-v96 至 ux-v98 的签到和限免修复。

## 补丁 ux-v98 · 2.0.0（2027-01-01，源码更新）

- WorkBuddy 国区与国际版按账号、模型 ID 和活动时间计算实际倍率。默认每分钟检查目录，已知的限免起止点自动刷新。更新失败时暂停使用旧免费价。
- `free-auto` 发送前会复查超过 15 秒的 WorkBuddy 价格。收到 6004 额度用尽提示后，只暂停对应账号的该模型，按上游重置时间恢复，未给时间时按北京时间次日零点恢复。
- 模型库展开后标出具体免费线路，按单条路由筛选时只显示该路的免费状态。手动更新模型会提示倍率变化。普通合并模型沿用原有路由顺序，仍可能消耗积分。

## 补丁 ux-v97 · 2.0.0（2027-01-01，源码更新）

- 修复 WorkBuddy 两个个人账号的签到连接同时中断、再次点击后已签数下降的问题。先读活动看板，在同一官方域名的有效地址中选择可用连接，再提交签到。领奖响应断开时只核对状态。
- 同一账号与日期合并并发签到请求。换号或跨日重新核对，企业账号、活动未开启及含义不明的错误不计为已签。已确认的记录不会因复查断线降为失败。
- 开启自动签到后，宿主可以直接对已挂载的 WorkBuddy 账号签到。无需保持面板开启，关闭开关或停用渠道后停止后台提交。
- 修复 Windows 偶尔分配到浏览器受限端口导致百度搭子验证页无法打开的问题。仅在启动浏览器前重选本地端口，不改系统设置。

## 补丁 ux-v96 · 2.0.0（2027-01-01，源码更新）

- 百度搭子个人版支持在客户端退出后通过「一键签到」或已有的「自动签到」领取。当天已签只核对，未签时才用临时浏览器加载百度验证组件。登录失效、组件不可用或服务要求进一步确认时给出操作提示。
- 合并并发请求，提交前核对登录和北京时间日期。响应丢失时只查结果，登录赠送不计为签到，未确认到账不计为成功。
- 修复换号沿用旧号已签状态、切回面板重复报错及跨日回执残留。午夜前发出的请求不能占用次日自动签到。单条新领后只强制刷新对应路由。
- 宿主后台可通过已挂载的百度搭子渠道直接签到。即使没打开面板或面板会话已失效，仍会按原有开关执行，无需保留面板凭据。

## 补丁 ux-v95 · 2.0.0（2026-12-29，修订 2）

- 新安装打开积分池后自动引导添加第一个账号，按所选渠道展示宿主 SDK、依赖、登录状态和可选模型。现有用户从「＋ 添加路由」打开。
- 统一 11 个入口，支持百炼、七牛、灵犀、百度搭子和小浣熊。原有宿主凭据和环境变量继续优先，API Key 不写入路由表。
- 创建槽位和保存凭据后按渠道载入，保留其他账号和模型。只在明确勾选时使用第三方匿名端点。上游未验证、客户端缺失和模型不可选分开提示。
- 以 v2.0.0 为基础，保留原标签和发布包。修订包请核对 v2.0.0+rev.2、摘要及 ux-v95。

## 补丁 ux-v94 · 2.0.0（2026-12-29）

- WPS 灵犀注册路由时不再等待桌面端登录和建立会话。目录读取与注册分离，桌面端慢启动不再占用路由注册的等待时间。
- WorkBuddy 区分登录失效与额度读取故障。重新扫码时清理旧额度请求，延迟返回的续期不能覆盖新登录，保留已有频控与模型限制。

- 从 1.0.50 升级后，可在概览、模型、用量、到期、设置五页查看路由和额度。统一钱包按归属去重，未知金额与估算值不计入真实到期总额。内核支持只读单路驱动的注册、排空与卸载。
- 自定义路由支持继承全局出口、直连和独立代理。代理配置非法或运行时缺少能力时保留旧值，代理故障不会静默切换到直连。模型刷新走面板认证入口。
- 池状态筛选身份字段。托管路由仅在设备冲突时返回提示所需的设备号。依赖驱动私有字段的调用方需要改用公开字段。
- 保留 RC3 的宿主依赖、客户端和账本格式。0.4 系列宿主仅支持 `0.4.0-rc.1`。从 v1 升级前停写并备份，回退时停用独立出口路由，重升时保留新增账。详见 README 的安装与回滚说明。
- RC3 已在 Windows x64 隔离宿主完成验收，首开仅为初测。正式版验收按自身提交和安装包单独归档。其他平台、真实用户事件和生产环境原地降级不在这份验证范围内。

## 补丁 ux-v93 · 2.0.0-rc.3（2026-12-28，未发布候选）

- 池状态接口对托管路由和只读驱动统一筛选身份字段。保留钱包归属与同号提示，托管路由仅在设备冲突时返回提示所需的设备号。内部余额缓存与钱包去重逻辑保持不变。
- 增加身份字段回归测试。自定义路由的模型刷新测试改用面板实际调用的 `/plugins/dsh-connect/auth`，核对代理、直连、故障不回落和目录保留。原先发往 `/models` 的刷新请求仅用作拒绝错误参数的负例。
- 保持 RC2 的依赖范围、客户端构建与账本格式。回退前先停写并备份账本、游标和出口策略。回到 RC2 会恢复原来的身份字段输出行为。

## 补丁 ux-v92 · 2.0.0-rc.2（2026-12-28，未发布候选）

- 保留原有宿主支持范围，在插件清单和七项可选依赖中精确加入 `0.4.0-rc.1`。其他 0.4 预发布版及正式版仍不在范围内。
- 沿用 RC1 的客户端与路由逻辑。池状态接口的 `patch` 更新为 `ux-v92`。RC1 的包和验收记录独立保留。
- 新增离线核验，检查宿主依赖来源、默认加载、七项依赖逐项缺失目标版本及相邻版本拒绝。桌面验收另行安排。

## 补丁 ux-v91 · 2.0.0-rc.1（2026-12-28，未发布候选）

> 状态：`refactor/v2` 分支本地预发布候选版本，**未发布**（未合并 `main`、未同步 GitHub、未打标签、未安装至桌面宿主）。

- **架构与驱动**：完成 M1–M6 四层单向依赖重构与驱动注册表切换，拆分为可维护的面板服务与客户端分片；引入单文件只读驱动契约（`registerDriver`），支持分阶段替换、在途排空与隔离卸载。
- **五页工作台与到期日历**：整合概览、模型、用量、到期、设置五页；新增到期日历（24 小时内 / 1–7 天 / 7–30 天 / 30 天后筛选），工作台与设置页均从 `/plugins/dsh-pool/status` 读取并显示 `patch: "ux-v91"`。
- **自定义路由单路代理**：新增 `inherit` / `direct` / `custom`（支持 `http`、`https`、`socks5`，严格校验端口、IPv6 方括号及禁止凭据与路径），旧路由缺失 `proxyMode` 时按 `inherit` 读取；缺少运行时代理能力或配置非法时拒绝修改并保留旧值，禁止静默回退直连。
- **统一钱包与回退保护**：统一同快照去重、套餐与当日到期桶不重复计入，保持估计、合成与未知余额边界；补齐状态迁移与损坏恢复契约，明确旧版回退须停写排空并隔离 `direct`/`custom` 路由、保留游标扩展与最新账本。
- **兼容范围**：保留 `dsh >=0.1.7 <0.4.0`、`Node ^22.19.0 || >=24.0.0` 及可选 peer（React / React DOM 18.2 或 19、Undici 6–8）；**RC1 暂不支持 dsh `0.4.x`（含 `0.4.0-rc.1`）**。
- **验证范围与已知限制**：仅在 Windows x64、Node v22.20.0、仓库外隔离官方 npm 宿主依赖（`0.3.0-rc.5` + `undici 8.12.4`，7 个入口版本与 SHA-256 同 K04 一致）完成离线验证。macOS、Linux 及声明区间内其他版本未在本批验证；真实桌面验收（`H01–H08`）与自然观察项（`O01–O04`）待单独授权；先前 `P05/P06`、`L01–L07`、`R01–R06`、`K04` 结论仅对应旧冻结提交，RC1 包内容变更后已标为 `RETEST`，不自动转移或改签。未验证生产环境原地降级。

## 补丁 ux-v90 · 1.0.50（2026-12-25）

- **WorkBuddy 精确小数、总容量与翻页**：`fetchCredits()` 优先读取 `*Precise` 字符串小数（如 `2808.98` 不再被整型截断为 `2808`），按 `TotalCount` 自动翻页（最多 5 页 / 500 条），同时返回 `total`（余量，兼容旧消费者）与 `capacity`（总容量，`fetchEnterpriseCredits` 同步补充）；`workbuddy/index.js` 增加 `fetchCreditsSingleFlight()` 合并设置页与池路由的并发账单请求，并向池显式传 `{ remain, total: capacity, accounts }`。
- **小浣熊真实总容量、FIFO 分包与精确到期**：账单查询改为 `type=income&page_size=100`（按 `has_more` 翻页）；新增 `parseGrantExpiryMs()` 支持解析 `subtitle` 中的「有效期 N 天/月/年」；`formatBalance()` 基于未过期收入包计算真实总量（如 `6,373 / 7,800` 而非误用 `total_chargeable_points` 显示 `6,373 / 6,373`），按 FIFO（先到期先消耗）把余量分配进有效包 `accounts[]`，最早到期仅取 `remain > 0` 的包（避免把已耗尽的旧包误报为即将到期）。保留旧签名兼容。
- **池内核防呆、灵犀对齐与路由卡进度条**：`lib/shared/pool.js` `extractCredits()` 在显式 `remain` 缺席时从分包 `size`/`total` 汇总真实容量，杜绝任何渠道退化成 `remain / remain`；`lib/providers/lingxi/index.js` 为 `accounts[]` 补充 `size` 与可读 `packageName`；面板 `groupedAccounts` 兼容 `a.size ?? a.total`，路由卡片数字悬停显示精确剩余百分比并增加极简 2px 进度条（低余额自动切换警告色）。
- **回归测试**：在 `scripts/check-workbuddy-auth.mjs` 新增 WorkBuddy 总容量回退/显式分离、小浣熊收入包 FIFO 与精确到期、灵犀分包字段断言。

## 补丁 ux-v89 · 1.0.49（2026-12-25）

- **WorkBuddy 401 响应式续期与误分类修复**：`classifyUpstreamError` 将 HTTP 401 归为 `session_dead`（不再落成 `client`/400）；`WorkBuddyCredentialStore` 新增 `forceRefresh()`（单飞、同步占位防并发竞态、已轮换跳过、失败 60s 冷却且绝不回退旧 token）；在余额探测、池路由额度、`fetchCatalog`、签到与回环 shim 对话（`chatCompletions`）全链路接入 `withAuthRetry`/401 自动续期并单次重试；登录成功即时清熔断并强刷单路余额。
- **HTML 错误页净化**：`lib/shared/http.js` 新增并导出 `stripHtmlSummary`，`safeMessage` 与 WorkBuddy `readEnvelope`/`envelopeError` 及 `lib/shared/pool.js` 均不再向前端泄漏 OpenResty 原始 HTML 标签。
- **Windows 国区版本探测与热路径优化**：`installedCnApp()` 支持读取 `~/.workbuddy/last-launch.json`；`repairToolPairing` 由 $O(M \times T)$ 改为 $O(M + T)$（预建 `answeredToolIds`）；`chatCompletions` 补齐 `releaseAbort()` 清理防止监听器残留；`pool.js` 遇到 401/`session_dead` 时不再保留旧正余额（`stale: false, signedOut: true`）并清理粘性 latch；`forwardChat` 将 `sanitizeForwardBody` 提到路由重试循环之外，避免多路切换重复扫描大体积消息。
- **面板鉴权失活告警与一键重登**：`src/client/shared/net-error.js` 新增 `cleanErrorText` 与 `authIssue`；概览「需要处理」横幅与路由卡片均识别非 CodeArts 渠道登录失效，将原始 HTML 收敛为中文提示并提供「重新登录」快捷入口（复用现有 `AUTH_PATH` 与平台页签，不新增白名单外路由）。
- **回归测试**：新增 `scripts/check-workbuddy-auth.mjs`（10 项断言）并并入 `npm run check`。

## 补丁 ux-v88 · 1.0.48（2026-12-25）

- DuMate 个人版按当前登录账号获取短期应用票据，余额、签到和模型请求可脱离桌面进程。按本地模型目录筛选可选项，保留显式回环配置和旧版兼容路径。
- 一键签到在小浣熊可领取时启动官方安全验证，按服务端回执确认积分。需要交互时在驼峰面板内完成。自动刷新不弹窗，取消或验证失败不计作已签。
- 合并并发取票、领取预检和余额请求，切换账号、跨日或领取到账时更新状态。超时后仅查询确认，不重复提交。

## 补丁 ux-v87 · 1.0.47（2026-12-25）

- **排查并修复「已签 7」假阳性误报**：确认此前 7 条 `done` 为 `workbuddy1`、`workbuddy2`、`trae`、`trae2`、`codearts`、`dumate`、`lingxi`；其中 `dumate`（仅调本地 `quota_overview?ignoreLoginBonus=false` 且兜底硬返回 `done`）与 `lingxi`（把当日 `period_key === todayKey && status === "claimable"` 误判为已领）为假阳性，`xiaohuanxiong` 返回 `manual`、`astudio`（`kind: "custom"`）返回 `unsupported` 被旧 Toast 静默省略。
- **WPS 灵犀**：`parseLingxiCheckin` 改为同时校验 `growthStatus === "claimed"`、`claimed_at` 与今日行状态，支持 `limit_reached`（返回 `unsupported`）；`lingxiClaimCheckin` 真正调用 `POST /api/public/v1/tasks/daily_check_in/claim` 并透出 `credited` 增量。
- **百度搭子（DuMate）**：新增只读 `.cookie-key` + `auth.json`（AES-256-GCM，内存缓存）解密与 Cookie/`csrftoken` 组装，接入官方双端签到接口 `GET /api/dumate/points/loginBonusInfo` 与 `POST /api/dumate/points/loginBonus`（`+500`，携带 `dumate-version` 头，优先读本地配置并兜底 `1.0.103`，可用 `DSH_DUMATE_VERSION` 覆盖）；彻底移除假阳性 `done` 兜底，未确认到账返回 `failed`。
- **讯飞 AStudio（custom 渠道）**：在 `lib/providers/pool/custom-credits.js` 扩展签到探针表 `CHECKIN_PROBES.astron`，接入 `GET client-popups/pending`、`GET points/details` 与 `POST client-popups/complete`（`completed: true`）；`panel.js` 对声明了签到探针的自定义路由放开 `claimOne`、`probeChannel({ autoCheckin })` 与 `runCheckinRetrySweep`，普通 custom 行为不变。
- **商汤小浣熊**：收紧 `daily_point_claim.status` 判定（仅 `claimed` / `already_claimed` / `already-claimed` / `done` 计为已领，未知状态返回 `failed`），`claimable` 明确提示需在桌面端完成阿里云人机验证（不绕过验证）。
- **面板 Toast**：一键签到汇总补充「需手动 N（渠道名）」与「未登录/离线 N」，悬停 `title` 列出全部渠道逐行状态（含无 `note` 的已签渠道），便于核对每次签到结果。

## 补丁 ux-v86 · 1.0.46（2026-12-25）

- 积分池在宿主挂载期间同步注册 `dsh-pool`，随后启动回环代理，各渠道分别预热。恢复会话时仅等待所选模型，取消请求或卸载会释放等待。新旧实例短时冲突会限次重试，旧实例退出前不会改写回环端点。
- 增加可选 `credentials` 服务晚到挂载（`injectOptional(ctx, "credentials", ...)`），并统一使用 `optionalService(ctx, "credentials")` 读取凭据；即使宿主在 `llm` 之后才挂载凭据服务，`bailian`、`qiniu` 与依赖凭据服务的自定义路由也能在冷启动后自动补挂，不重复注册。
- 对仅声明支持思考、没有列出可用档位的渠道，不再向宿主提交空的档位列表。
- 用量页在连接超时和服务暂不可用时自动重试，保留已有统计并显示重连状态；离开用量页、隐藏页面或关闭面板时复位状态并停止等待。权限错误不重试。
- 面板首屏尚无快照时（`shared.doc === undefined` / `shared.prefs === undefined`），对超时、断连和瞬态 HTTP（404/408/502/503/504）增加有限次自动重试，保持骨架并支持卸载取消；已有快照后的刷新失败仍立即提示并保留上次结果。
- 卸载停机期间若 `listModels` 等待被取消，干净返回空列表而不抛出 `AbortError`。
- 已完整导入的轮转日志会随账本保存文件标记。再次启动时跳过未变化的归档，替换和追加后重新核对，当前日志继续按完整行导入。
- 增加模型服务晚到、凭据服务晚到、重载交接、会话启动即调用、首屏瞬态重试、用量断线恢复/切页复位与归档变动的回归用例。宿主若提示更新需要重启，仍须正常重新打开应用才能载入新代码。

## 补丁 ux-v85 · 1.0.45（2026-12-25）

- **限流与恢复**　同一路由取并发、开窗和上游暂停中最长的等待时间，多条可用路由取最早的重试时间。自动选模不再对同一路由的每个模型重复记录满窗，混合限流响应只返回路由状态与排期。恢复长窗口和账号暂停时，按字节预算跨当前日志和上一份轮转日志取样，保留同毫秒多笔请求。
- **流式转发**　按完整数据行识别终止标记，回答中出现 `[DONE]` 不会提前释放并发名额。非流式 `hindsight-auto` 能读取独立用量帧。缺少结束信号、上游中途报错或超时的聚合请求返回 `pool_stream_error`，不再把半截回答记作成功。
- **账本与额度接口**　分块读日志，先补上一份再读当前文件，只提交完整行的偏移。复用未改变的统计结果，数据变化和上海时间跨日后重新计算。路由和模型名使用无原型字典。额度接口跳过模型发现，单独汇总近七日成功率。冷却结束时间同时考虑本地频控窗口。
- **面板**　普通轮询中仍可点刷新此路由，相同路由只排一次，全量强刷合并待办。只有正在刷新的路由显示刷新中。后台不主动启动用量轮询请求。
- **兼容性**　沿用账本 v1、既有配置、渠道和登录态。下列 12 月 24 日的池内核更新一并纳入本版。

### 驼峰池深度优化（2026-12-24）

根据路由日志与静态检查调整了下列行为。

- **修复模型别名与大小写解析漏配（消除 `pool-empty` 402）**：`resolvePoolModelGroup` 改为走微任务级索引缓存并依次匹配精确 ID、大小写无关 ID、`canonicalId`、白名单 ID 与唯一候选 ID（拆分模式 `<routeKey>/<modelId>` 在 `merge: true` 下不剥斜杠，保留跨模式回退语义）。`deepseek-v4.1-flash-1017`、`dfmodel`、`qmodel_latest` 等变体均不再误报 402。
- **消除本地并发/频控窗口占满引发的 502 重试风暴**：`openWindowPlan` 精确计算多窗口中瓶颈窗口的 `retryAfterMs`（导出 `routeWindowWaitMs`）；候选路由均因 `open-window-full`、`inflight-full` 或限流暂停时，返回 HTTP 429（`code: "local_window_full"`）并附带 `Retry-After` 秒数，不再跌落为无排期的 502。
- **热路径 CPU 与 I/O 减负**：`resolvePoolModelGroup` 引入按拓扑代数失效的微任务索引缓存；`hindsightAutoOrder` 改为直接调用 `orderRoutesForGroup` 消除多模型重复合并；`route-skip` 同路由/原因/模型在 15 秒内节流去重并附 `suppressed` 计数；`usage.js` 将非计数事件（`attempt`/`route-skip` 等）的游标推进改为 `cursorDirty` 惰性落盘，显著减少 258KB 账本的全量序列化写盘。
- **跨渠道同档健康度与响应头耗时择优**：新增 `noteRouteServed` 与 `routePerfSnapshot` 维护 16 样本成功环与 EWMA 响应头耗时；仅在到期时间与 `priority` 相同且渠道 `kind` 不同时按 500ms/10% 滞回带择优，同渠道多槽位严格保留注册序与 300 分滞回。
- **面板可观测性增强**：路由行与模型候选 chip 在满窗等待时展示「频控等待」倒计时并接入到期自动补刷，路由展开详情展示 EWMA 响应耗时；无活跃满窗且无耗时样本的常规快照不增加额外字段。
- **修复 WorkBuddy Windows WMI 时区解析与同步阻塞**：`processStartTimeMs` 修正为匹配三位分钟偏移（如 `+480`）与四位偏移并正确换算 UTC，遇到 `ENOENT` 时停用 `wmic` 调用；`isHeartbeatProcessAlive` 缓存进程启动时间 60 秒（上限 32 条）。
- **静态门禁、脏文件与文档卫生**：`scripts/check-imports.mjs` 补齐数组解构识别并新增 `findClientPartLeaks` 跨 IIFE 裸调用检查（含 `--selftest` 负向断言）；清理仓库根目录遗留的 `.backup-20261210`、`.dsh-pool-usage.json`、`.dsh-unresolved`；修正 `lib/panel.js`、`lib/index.js`、`lib/providers/trae/index.js` 与 `README.md` 中过时的脚本名与白名单模型数量（30 个）。

## 未发布 · 自定义路由的余额探针（2026-12-24）

背景：讯飞 AStudio 以 `kind: "custom"` 接入积分池后，面板与 `/v1/quota` 里这一行一直只有名字，没有余额（`balance: null`）。原因是 `custom-routes.js` 当初的判断——「自定义路由的上游不提供余额接口」，对中转站成立，但对「本机桌面客户端垫片」不成立：垫片只暴露 OpenAI 兼容的 `/chat/completions`，余额在客户端自己的账户接口上。原有渠道一条未动，只有显式声明了探针的自定义线路才会多出余额行。

- **新增 `providers/pool/custom-credits.js`**：探针按注册表条目的 `creditsProbe` 取值分派，目前只有 `astron`（讯飞 AStudio）。它读客户端自己维护的 `<userdata>/astron-session.json`，用 `buildAstronCookieHeader` 拼出与客户端逐段一致的四键 Cookie（`ssoSessionId`/`sso_sessionid`/`account_id`/`token`），打 `GET https://agent.xfyun.cn/xingchen-studio/points/balance`。成功判据与客户端一致：HTTP 2xx 且信封 `flag === true && code === 0 && data`。整个模块**永不抛异常**：读不到登录态文件、上游拒答、返回体不认识都归成 `creditsUnknown` + 中文原因，让用户分得清是「去登录」还是「报 bug」。
- **回包翻译**：`totalBalance → remaining`、`totalAmount → total`，三类分包（活动赠送/会员权益/购买）各自成 account，字段名照 `expireTime`（**不写 `endTime`**，否则 `credit-expiry.js` 会把它误判成最早到期）；`expiry` 只取「有余额的那一类」的到期时间——会员包 0 分却带到期时间时，拿它当 expiry 会显示成「0 分明天过期」。信封 code 80000 判 `signed-out` 并点名「在 AStudio 客户端里重新登录一次」。探针带 15 秒缓存与单飞去重（面板 30 秒轮询一次，够挡重复点击）。
- **池侧**：`createCustomRoute` 只在 `hasCustomCreditsProbe(entry)` 为真时才挂 `credits()`，否则**不声明这个键**——与探针出现之前逐字一致。声明一个空的 credits() 会被 `refreshOneRoute` 当成「读到了 0」，把这条线路从总额里抹掉。
- **面板侧**：`channelOf(entry)` 的 custom 分支多透传 `creditsProbe`/`creditsFile`；`creditsOf` 新增 custom 分支（`remaining/remain`、`total`、`accounts`、`expiry`→`resetAt`，`total > 0` 才画进度条）；`probeCustomChannel` 从同步改为 async，**只有**「配好了密钥 + 声明了探针」才去问余额，问的不是线路自己的 baseUrl（垫片不认识 `/points`）而是厂商账户接口，与积分池同一份实现，两边数字必然一致。其它 custom 条目一个字节都不发出去。
- **注册表字段**：`channel-registry.js` 新增 `normalizeCustomCreditsProbe`（小写字母开头、≤32 位）与 `normalizeCustomCreditsFile`（必须是绝对路径、≤500 字符；相对路径一律丢弃——相对谁都不对）。两个字段**默认都不写**。
- 实测：AStudio 读回「活动赠送 1308 / 1400，2027-01-13 到期」；面板 `probeChannel` 与池 `probeCustomCredits` 两侧读数一致，`/v1/quota` 里 `astudio` 由 `balance: null` 变为 `1308`，总额随之从 17 165 涨到 18 577。`npm run check` 全绿。
- 本机注册表 `~/.dsh/connect-channels.json` 的 astudio 条目补了 `creditsProbe: "astron"` 与 `creditsFile`（原文件备份为 `connect-channels.json.bak-astudio-credits-20261224`）。

## 未发布 · Trae 超长会话本地压缩（2026-12-24）

背景：12-24 凌晨 `trae`/`trae2` 连续返回 502 `4026: no consumed history prefix available for compaction`。用真实凭据逐级放大内联历史复现到根因：v5 通道走的是 fresh 请求（`history_id_list` 为空），几千次工具往返后 transcript 涨到约 180 万字符时，上游想做历史压缩却发现没有可复用的前缀，于是直接拒绝。与账号、effort、工具名都无关，同一路由紧接着的小会话全部 200。

- **上传前先压缩**：`buildTraeV5Request` 拼内联 transcript 时按字符预算裁剪，默认 12 万字符。超预算时保留首条用户消息（≤2000 字符）与最近的尾部轮次，中段丢弃并留一行 `...(earlier history compacted)...`；单轮消息本身超预算时保留开头 60%、结尾 40%，中段留 `...(middle truncated)...`。单条消息原有的 8k/6k 截断不变，两层预算叠加后总长不会超上限。
- **尾部提示随压缩改口**：未压缩时仍是原来的「接着最新工具输出做，别重读已展示过的文件」；一旦中段被丢弃，改为明说中段为省预算已省略、最新工具输出完整，需要早先的文件或命令输出就重新读，别当成已知。否则会一边缺信息一边被禁止补读。压缩只影响发往 Trae 的内联历史，池层与其它渠道的消息不受影响。
- **预算可调**：`DSH_TRAE_TRANSCRIPT_MAX_CHARS` 覆盖默认值（≥4000 才生效，非法值回落默认）。
- 测试：`scripts/check-trae-inference.mjs` 新增「oversized transcript compaction」一组，断言未超预算时逐字不变、默认预算下保留首条与末尾指令且不超上限、env 下调预算与单轮中段截断，以及尾部是工具结果时未压缩保留原提示、压缩后换成「需要就重读」且不再出现原提示。真机复测 90 轮、180 万字符的用例由 502 4026 变为 200（1835ms）。

## 未发布 · 小浣熊调用安全化（2026-12-23）

背景：12-23 18:04–18:08（本地）小浣熊路由在 262 秒内背靠背放行 31 次（8 次/分、45 次/时的旧闸门都没拦住），第 31 次后收到 `[200109]`「检测到异常调用行为，当前账号已被临时限制使用」。随后每次热重载都会清掉内存里的 3 小时暂停，下一笔普通请求（18:28、19:53）又去打上游，再收一次 200109。这次把节拍收紧、把账号级暂停落到磁盘，并减少不必要的上游读取。

- **串行与更慢的节拍**：`maxInflight` 2 → 1；新增最小间隔 12 秒（`{maxOpens:1, windowMs:12_000}`）；短窗 8 → 4 次/60 秒；小时窗 45 → 20 次/60 分钟。任一窗口打满时池层照旧跳过小浣熊（`route-skip open-window-full`）改走其它渠道，不排队、不重试上游。`DSH_XIAOHUANXIONG_MIN_INTERVAL_MS` 可调最小间隔，原有 `MAX_OPENS` / `OPEN_WINDOW_MS` / `HOURLY_MAX_OPENS` / `HOURLY_WINDOW_MS` 仍可覆盖，`0` 关闭对应窗口。这些是本机保守上限，不是官方公布的阈值，也不承诺一定不被风控。
- **200109 暂停跨热重载/重启保留**：`account-restricted`（本地暂停 3 小时）除了内存熔断，还写入 `$DSH_HOME/.pool-account-holds.json`（只有路由 key、时间、时长，无凭据/响应内容）。路由重新注册（热重载）时恢复剩余时长；状态文件缺失时从 `.pool-route.log` 尾部最近一条 200109 记录重建；恢复时记 `account-hold-restore` 事件。只对声明了 `persistAccountRestriction: true` 的路由生效（目前只有小浣熊），其它渠道与测试假路由的纯内存语义不变。
- **手动解除仍有效**：面板「解除冷却 / 全部解除」（`clearBreakers`）会同时作废磁盘上的账号级暂停并记下解除时间（`dismissed`），之后重载不会拿旧日志把已解除的暂停复活；再次收到 200109 会重新落盘。暂停自然到期且对话成功后才清理过期记录。
- **受限期间不发任何上游请求**：`xiaohuanxiongFetch` 在受限时直接返回合成的 429（带 200109 业务码），不读 token、不发网络——即使有调用绕过选路也不会撞上游；余额/账单/签到等辅助读取（`fetchAuthedJson`、`xiaohuanxiongClaimCheckin`）在受限期间同样短路。
- **余额与状态缓存去重**：`credits()`（余额 + 账单，原来每次 2 个上游请求）和 `xiaohuanxiongStatus()`（余额 + 账单 + setting_info，原来每次 3 个）各加 60 秒缓存与单飞去重；受限期间回上一次缓存或「暂时受限」占位，不再请求上游。对话成功时 `invalidateCredits()` 只清余额缓存以便刷新花掉的积分，不碰 token 缓存。未登录/出错的状态只缓存 15 秒。
- **出站标识对齐**：`x-client-version` 兜底值 1.3.3 → 1.3.6（本机安装的官方桌面端 package.json 为 1.3.6）；其余头（`x-client-name: raccoon-work`、平台、`x-client-page: background`）不变，不伪造设备指纹、不改 User-Agent。
- **响应头等待放宽**：路由可以自己声明 `headerTimeoutMs`，池层只接受比通用值更长的设置（有其他渠道可接手仍是 20 秒、只有一条可用时 120 秒，未声明的路由行为不变）。小浣熊实测响应头 4.9–9.4 秒且起伏大，单条路由时声明 90 秒，避免偶发一次超时就被记成 60 秒 transport 熔断。
- 测试：`scripts/check-pool-core.mjs` 的小浣熊开窗断言更新为三档默认并新增最小间隔/短窗第 5 次/20 次小时窗三条；新增持久化测试块（写入→注销重注册恢复剩余时长→手动解除不复活→自然到期清理→状态文件缺失按日志重建→非持久路由不落盘）；`scripts/check-hardening.mjs` 的⑤块改用临时 `DSH_HOME`，不再在真实 `~/.dsh` 留下暂停文件。`npm run check` 全绿。

## 补丁 ux-v84 · 1.0.44（2026-12-23）

池代理（默认 5850）新增两个给本机其它程序用的接口，沿用同一个 Key，仅限本机访问。原有路径、选路和签到不变。用法见 README「给本机其它程序用的接口」。

- **`GET /v1/quota`**：只读额度。返回总积分、各渠道余额与状态、冷却结束时间和 7 天健康度，不含账号标识、昵称和原始报错。只读缓存，不向上游请求，带参数也不会强刷。
- **`/v1/delegate`**：派活给 dsh。经 dsh-nats-collab 已有的 MCP 工具 `delegate_to_dsh` 开会话，目录白名单、写锁和并发上限照旧由它把关。`GET` 查进度和结果，`DELETE` 停止，两者只认从这个入口派出的会话。
- 同一目录再派活时，接着用上次派出、已经空闲的会话。桥的写锁要到会话卸载才放，而 dsh 归档会话时并不卸载，每次都开新会话的话，第二次派活必须先重启 dsh。
- 桥自带的 `dsh_status` 对真实会话始终返回 `idle` 和 `found: false`，任务因限流失败也看不出来，所以进度改为直接读宿主的会话事件。

## 补丁 ux-v83 · 1.0.43（2026-12-22）

- **修复：CodeArts 设置页的账号行缺总额和余额进度条。** 原来只写「100」，现在写「100 / 600」并显示进度条，与积分池一致。原因是页面读的字段名（`total`）和接口给的（`size`）不同。接口没有给出总额时，仍只显示余额。只改界面，接口字段、余额和选路不变。

## 补丁 ux-v82 · 1.0.42（2026-12-22）

- **修复：CodeArts 设置页的到期日容易误会。** 原来写「到期 2027-01-03」，其实是套餐周期的结束日，同一笔签到积分当晚 24:00 就作废。现在分开写：「100 积分 12-22 24:00 到期」和「套餐周期至 2027-01-03」。当天没有要作废的积分时，只显示套餐周期。
- 当天到期的数量和时间与积分池用同一份计算，状态接口的 CodeArts 账号行为此增加可选字段 `todayExpiring`、`todayExpiringAt`。余额和选路不变。

## 补丁 ux-v81 · 1.0.41（2026-12-22）

断网时的提示改成中文，并和「未登录」分开。只改界面文字，接口字段、余额和选路不变。

- 连不上上游的路由标「连不上」，下面写「请求超时，稍后自动重试」或「连接失败，稍后自动重试」。以前标「不可用」，并显示 `credits refresh timeout (10000ms)` 这类英文原文。
- 「未登录」仍写「备选 · 未登录」；上游明确返回的错误（如 HTTP 503、登录过期）仍标「不可用」并显示原文。
- 有历史余额的路由只标「离线 · 时间」，不再同时标「不可用」。
- 面板刷新失败、保存设置失败，以及设置页的渠道、认证、CodeArts、WorkBuddy 用同一套说法。积分池路由和 CodeArts 账号的英文原文保留在悬停提示里。

## 补丁 ux-v80 · 1.0.40（2026-12-22）

重启 DSH 核对 ux-v79 时发现的三处界面问题，接口字段和选路不变。

- **修复：刚启动就打开「认证」会报 `signal is aborted without reason`。** 服务端逐条探测渠道，读状态最多 8 秒，首次自动签到最多再等 25 秒，而界面 15 秒就放弃。渠道和认证列表现在最多等 35 秒，真的超时会写「请求超时，请重试」，点「刷新」后显示读取中。
- **修复：WorkBuddy 账号的昵称全是隐形字符时，仍显示「已登录：」后面空着。** ux-v79 只处理了空昵称。
- 7 天健康度的次数不再被截断。

## 补丁 ux-v79 · 1.0.39（2026-12-22）

在桌面端用真实数据核对 ux-v78 时发现的问题，接口字段和选路不变。

- **修复：CodeArts 用量账本每次重启都被清空。** 启动后没有先读 `.codearts-usage.json` 就开始记账，第一次落盘用空账本盖掉历史，CodeArts 页的「今日请求」因此显示 0。现在先读完旧账再记，请求时间按调用当时算。已丢失的 CodeArts 单独历史无法找回，积分池「用量」页的统计存在另一份账本里，不受影响。
- **修复：今晚零点到期的积分显示成「明天」。** 整点零点现在写成前一天的 24:00，例如「今天 12-22 24:00」，设置页和用量预测的到期日期同步改正。
- **修复：缓存命中率偏低。** 输入 Token 已包含缓存读取，原来又加了一遍，真实 89% 会显示成 47%。
- **修复：已登录的渠道提示「凭据落点不可知」。** CodeArts、DuMate、小浣熊、豆包和匿名线路的凭据本来就不需要粘贴，现在写明去哪里登录，只有确实不知道写到哪里时才警告。
- WorkBuddy 账号没有昵称时不再显示「已登录：」后面空着，渠道预测末行说明与列表留出间距。

## 补丁 ux-v78 · 1.0.38（2026-12-22）

界面改版，接口、选路和计费逻辑不变。

- **扣费顺序看得见**：概览的余额条按实际扣费先后从左到右排列，每段颜色与下方路由行的编号一致，点一段直接跳到那条路由。
- **异常集中到「需要处理」**：冷却中的路由、失效的 CodeArts 凭据合并成一块，写明原因、倒计时和对应操作，超过 3 条时折叠。没有异常时整块不出现，侧栏圆点也只在需要处理时亮起。
- **模型页**：受限的模型直接在行内标出，展开后按预计尝试顺序列出路由，写明无权限或因内容拒答暂停的剩余时间，模型 ID 可点击复制。
- **用量页**：先给出「积分还能用多久」，再列时间窗口、平台明细、14 天趋势和渠道健康度。大数字按万 / 亿缩写，悬停看原值。
- **设置页改成一层标签**（渠道 / 认证 / CodeArts / WorkBuddy）：去掉卡片套卡片和页内二次滚动，模型勾选改为多列，认证页的 AI 提示词可一键复制，低频操作（改名、禁用、删除）收到第二行。
- **样式对齐宿主**：按钮、开关、标签、圆角、焦点环和滚动条使用宿主的尺寸与颜色，强调色只用于可操作项，琥珀和红只表达状态。浅色、深色、玻璃主题和窄屏均适配。
- **修复：设置页的 WorkBuddy 标签显示 `title1`、`intro1` 等原始键名。** 入口传入的文案函数绑在另一个命名空间，现改用渠道自己的文案。
- **修复：WorkBuddy 卡片展开后，超出高度的内容被裁掉。** 渠道中心的限高样式误用在了卡片上。
- **修复：模型勾选、上下文窗口或自动签到保存失败时，提示写成「签到请求失败」。** 现在写明是保存失败，并可关闭。认证页的「刷新」也会重读凭据状态，此前只刷新渠道列表。

## 补丁 ux-v77 · 1.0.37（2026-12-22）

- **内容拒答按「路由 + 模型」暂停**：CodeArts 等渠道的 `content_filter` 连续 2 次后，只暂停该路由上的这一个模型，首次 3 分钟，到期再犯 5 分钟。同路由其他模型不受影响，不进整条路由的熔断，成功出流即清零，超过 10 分钟没有再被拒则重新计数。暂停的候选排到所有候选之后而不是移除，只剩它时仍会尝试。状态接口的模型条目新增 `contentPaused`（路由键与剩余毫秒），路由日志新增 `content-pause` 事件，最后一次试探在 `attempt` 上标记 `probe: "content-refusal"`。
- **POST 不再重复发送**：`directFetch` 与可选的全局兜底只在请求确定没有发出时（连接被拒、域名解析失败、建连超时、TLS 握手前断开等）重试 POST / PATCH。收发阶段断开时直接报错，由池换下一条路由，避免上游处理两遍并重复计费。GET 等幂等请求保留原有重试。DuMate 换端口重试遵守同一规则。
- **默认不再接管宿主的全局 `fetch`**：插件自己的请求都直接走 `directFetch`，不需要接管。需要旧行为时设置 `DSH_POOL_FETCH_RESCUE=1`，原来的 `=0` 等同默认。
- **流内额度错误按帧解析**：只看每一帧的顶层 `error`、`event: error` 或不带 `choices` 的业务错误。模型正文里提到 `rate limit`、限流时，不再让正在正常工作的路由冷却。业务码和重试时间从出错的那一帧读取。
- **补回默认思考档**：`modelInfo` 引用的 `pickDefaultEffort` 此前未定义，且判断条件与宿主 0.3 的返回结构不符，默认档一直没有生效。现与模型列表共用同一函数，取最弱的可用档（跳过 off / minimal）。请求自己指定的档位不受影响。
- **同步脚本加固**：`npm run sync` 只从 `main` 推送（`--allow-branch` 显式放行），推送前必须通过 `npm run check`。仅网络失败才改走 GitHub API，远端拒绝、鉴权失败和不明原因直接报错。API 路径只做快进更新，远端有本地没有的改动时停下。git 没配凭据的机器用 `SKIP_GIT_PUSH=1` 直接走 API。
- 新增 `scripts/check-net-rescue.mjs` 与 `scripts/check-gh-push.mjs` 并接入 `npm run check`，均使用本机套接字和临时仓库，不访问外网。

## 补丁 ux-v76 · 1.0.36（2026-12-22）

- **Trae 恢复出流**：旧 HTTP 接口 `/api/agent/v3/llm_utils_chat` 仍然可用；池此前把 OAuth 注册设备号（16 位，绑定续期密钥）直接放进推理端 `X-Device-Id`，上游以 `{"code":4011,...exceeded the rate limit...}` 拒绝，看起来像限流。新增 `traeInferenceDeviceId(userId)`，由槽位自己的 userId 派生稳定的 15 位十进制推理标识，`createTraeClient.chatStream` 只在该请求头发送它；认证设备、密钥、续期与账户查询不变，也不借用桌面端或其他槽位的设备号。
- 新增 `scripts/check-trae-inference.mjs` 并接入 `npm run check`：覆盖派生稳定 15 位、账号隔离、换认证设备号不影响推理标识、真实请求头不再泄露认证设备号，以及 429/401/SSE 现有错误分支。真机验收：直调 `createTraeClient` 与重启宿主后经池代理入口（`trae/deepseek-v4.1-flash`、`trae2/deepseek-v4.1-flash`）均返回 HTTP 200、正文 `OK` 和 `[DONE]`，`.pool-route.log` 记录 `route=trae` 与 `route=trae2` 的 `attempt → served`。
- **WPS 灵犀内置模型库接入与并池**：不再局限 `lingxi-max` / `lingxi-pro` 两种模式，现内置兜底并动态拉取 `GET /api/aioffice/v1/sessions/plans` 的全部 14 个内置模型（`deepseek-v4.1-flash`、`deepseek-v4-pro`、`qwen3.8-flash`、`qwen4-max`、`mimo-v2.6-pro`、`glm-5.4`、`glm-5.3-flash`、`glm-5.3`、`minimax-m4`、`doubao-seed-2.1-pro`、`kimi-k3`、`kimi-k3.1-pro`、`hy4std`、`hy4flash`），规范化为驼峰池标准 ID 参与跨渠道归并；支持 `expect_model` 与 `reasoning_effort`（`low` / `high` / `max`）透传与 `thinkingLevelMap`；保留 `lingxi-max` / `lingxi-pro` 模式向后兼容。
- **智点余额与分包到期读数**：接入 `GET /api/public/v1/credits/balance`，返回真实 `remain`、`total`、逐包 `accounts`（含 `endTime` / `expireTime`）、最早到期时间与当日即将过期额度；支持 15s 内存短缓存与 `invalidateCredits` 失效，附带 `userId` 用于共享钱包去重。
- **每日签到与自动签到**：接入 `GET /api/public/v1/growth_plan?entry_scope=lingxi_client`（兜底 `GET /api/public/v1/tasks`）查询 `daily_check_in` 状态，接入 `POST /api/public/v1/tasks/daily_check_in/claim` 领取并比对前后余额增量；`lib/panel.js` 启用 `lingxi` 的 `autoClaim: true`；`GET /plugins/dsh-connect/lingxi/checkin` 返回实时签到状态。
- **可靠性修复**：`lingxi.exe` 子进程默认剥离本地 `HTTP(S)_PROXY` / `ALL_PROXY` 环境变量直连 WPS 上游（规避 `NetworkConnectionClosed 500433030`，可设 `DSH_LINGXI_USE_PROXY=1` 覆盖）；监听并正确抛出 `run/error` / `run.error` / `error` 事件；完善 `upstreamKind` 对网络断开与智点不足的分类。
- 新增单元测试 `scripts/check-lingxi.mjs`，覆盖模型归一、推理档位映射、余额/分包/到期计算、签到解析与跨渠道并池合并。

## 补丁 ux-v75 · 1.0.35（2026-12-22）

- 新增池内渠道 **WPS 灵犀**（`lingxi`，模型 `lingxi-max` / `lingxi-pro`）：用桌面端自带的 `lingxi.exe --stdin` app-server 做 JSON-RPC 桥，把 `/chat/completions` 翻成 `session/start` → `run/start` → `session/subscribe`，再把 `component.content` 事件流翻回标准 OpenAI SSE（`c_text` → `delta.content`，`c_reasoning` → `delta.reasoning_content`）。桥接只认镜像事件 `session/subscription/event`，避免同一 delta 吐两遍；`component.end.full_content` 仅在组件从未吐过 delta 时兜底；末帧带 `usage`（来自 `token_usage.updated`）与 `finish_reason:"stop"` 后发 `[DONE]`。
- 首帧立即返回 role chunk 占住池层 6 秒探测窗口（实测灵犀首 token 约 2–4 秒）；单桥 `maxInflight:1`，每轮开新会话避免上下文串轮；app-server 一次进程内只允许登录一次，同一 `wps_sid` 复用已登录态（重复 `account/login/start` 会回 `ResourceConflict 40901`），换 sid 或刷新凭据时才重新登录。
- 凭据：`connect-auth/lingxi.key`（贴 `wps_sid=V02…` 整条 Cookie 值或纯值），或环境变量 `DSH_LINGXI_WPS_SID` / `LINGXI_WPS_SID`。渠道页提供「刷新凭据」（重读文件并重新登录）。没有可读的智点余额与网页签到接口，故 `credits()` 返回无计量、签到状态为 unsupported，路由照常参与排序。
- 接入点：`lib/channel-registry.js`（`lingxi: {multi:false}` + `channelOf` 分支）、`lib/index.js`（import / HOOKED_PROVIDERS / refreshChannel）、`lib/panel.js`（authTargets、slotConfigured、creditsOf、KIND_ADAPTERS）、`lib/panel/normalize.js`（checkinOf）、`lib/providers/pool/index.js`（启动表与 web 路由注册）、`lib/shared/pool.js`（`mergedModelGroups` 白名单旁路加 `route.kind === "lingxi"`，让自有模型 id 进入模型库）。
- 新渠道不在默认注册表里（默认表保持不变）；已有部署在 `connect-channels.json` 追加 `{ "id":"lingxi","kind":"lingxi","displayName":"WPS 灵犀" }` 即可见，或在渠道页新建。已在 Windows 上用真机 app-server 走通池代理全链路：流式、非流式透传、`hindsight-auto` 聚合三种模式均返回 200 且内容完整，未知模型返回 402。

## 补丁 ux-v74 · 1.0.34（2026-12-21）

- Trae 的 HTTP 429 和首帧明确的频率限制都保留为 429，仍兼容旧版本的 502 包装。渠道提供的 Retry-After 会参与本地冷却计算。同一账号后台续期只解除鉴权错误，保留模型权限限制与限流冷却。
- 池内有可用备选时继续换路。当前模型的可用渠道全部受限时，返回 429、Retry-After 和最早允许重试的秒数，冷却期间不重复请求。错误信息只列当前模型的候选，真实余额不足、模型权限错误和登录失效分别处理。
- 有其他渠道可接手且其并发和滚动窗口仍有余量时，响应头等待从 120 秒缩短到 20 秒。只有一条可用渠道时保留 120 秒等头和 45 秒首帧探测。开流后不重放请求。成功日志分开记录等待响应头和首帧探测的耗时。
- 新增本地回环测试，覆盖上游限流、错误正文挂起、冷却倒计时、备用路由满载和正常切换。冷却到期只代表可重试，最终是否恢复取决于上游。

## 补丁 ux-v73 · 1.0.33（2026-12-21）

- 概览按上海时间列出最近一笔到期的日期、时分、来源和已知金额。点按可展开对应路由，单独刷新或直接查看该钱包的分包。同名不同到期时刻分行，零余额、失效分包和重复钱包不进入近期到期列表。
- 池内核和渠道页共用上游时间、手动登记及政策估算规则。跳过非法日期，处理秒、毫秒和数字字符串。跨过到期点后下次读取重查该路由，异常读数缩短缓存，同键替换隔离旧请求。
- 为令牌、响应头和错误正文增加等待上限，回收迟到响应。空正文、纯心跳、无输出的结束帧和异常适配器在发出正文前尝试备选。已输出的内容不重放，最后一个候选保留慢启动时间。
- 增加回环流式转发、跨年日期、分包筛选、定向刷新和注册替换测试。修复小窗口弹层超出视口的问题。

## 未发布 · 小浣熊 60 分钟滚动开窗闸门（2026-12-20）

- 根据 `.pool-route.log` 全量回放（9/9 次 `200109` 账号受限均出现在滚动 60 分钟第 51 次请求；3/3 次 `200113` 均出现在滚动 1 分钟第 14 次请求），将池层开窗闸门扩展为支持多滚动窗口（`route.openWindows`）与最长窗口时间戳保留。
- 小浣熊路由在保留 `8 次/60 秒` 短窗的同时，新增 `45 次/60 分钟` 滚动上限（留出 5 次缓冲），可通过 `DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS` / `DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS` 调整或设为 `0` 关闭。
- 注册长窗口（`≥ 5 分钟`）路由时自动从 `.pool-route.log` 尾部回填最近窗口内的 `attempt` 时间戳，避免热重载或重启后小时计数归零。

## 未发布 · 面板前后端加固与渠道禁用钩子修复（2026-12-20）

- 补齐 DuMate 与小浣熊路由的 `setExternalHidden`/`setPickerHidden` 导出与 `hidden()` 钩子并接入 `HOOKED_PROVIDERS`，面板禁用这两个渠道或单模型时池转发层立即生效。
- 修复面板新建槽位时未注册 `workbuddy`/`trae`/`qoder`/`custom` 槽位漏检 `connect-auth/` 残留凭据的问题；优化 `hubChannels()` 与 `GET /auth` 避免重复扫描注册表；回环会话头增加 12 小时 TTL 并在 401/403 时自动清除；限制 `POST /settings` 数组长度与单项长度；为 `GET /auth` 补充异常处理；删除槽位改为先暂存凭据、失败时完整回滚注册表与凭据文件。
- 客户端隔离 `workbuddy.js` 的 `react/jsx-runtime` 加载，全包统一 React 17 `useExternalStoreCompat` 降级与上海日期/自定义路由校验（阻断云元数据 SSRF 地址），补齐面板卸载守卫与表单重置、15 秒可见性节流刷新、登录弹窗拦截提示与终态轮询早停，并缓存用量页重型子树以避免悬停趋势柱触发全页重算。
- 清理仓库遗留 `Microsoft/` 缓存目录与历史 `.bak-*` 备份并补充 `.gitignore`，新增 8 项加固回归断言。

## 未发布 · 小浣熊流内限流与出站标识（2026-12-19）

- 小浣熊用 HTTP 200 在流内返回 `error` 时，按业务码细分作用域：`200109`（账号临时限制）记入账号级限制，本地暂停 3 小时；`200113`（短时用量限流）记入请求限流，走 1、2、4、8、15 分钟退避；其余流内额度错误仍按配额冷却。开流前命中会静默切换下一条路由，开流后命中不打断本轮，只清掉粘性让下一轮换路。
- 小浣熊的出站请求带上与官方桌面端同口径的四个诊断头（`x-client-name`、`x-client-platform`、`x-client-version`、`x-client-page`）。不伪造设备指纹，不改 User-Agent。版本号可用 `DSH_XIAOHUANXIONG_CLIENT_VERSION` 覆盖。
- 小浣熊每 60 秒最多新开 8 次上游请求，只统计本进程池层放行的请求。可用 `DSH_XIAOHUANXIONG_MAX_OPENS` / `DSH_XIAOHUANXIONG_OPEN_WINDOW_MS` 调整，设为 0 关闭。以上阈值是本地上限，不是官方公布的数值，上游的判定与解除时间仍以服务商为准。

## 未发布 · 安装与兼容性（2026-12-18）

- 首次启动创建凭据目录和默认注册表。已有渠道、显式空表及历史 WorkBuddy 槽位继续沿用。
- 统一 DSH_HOME，隔离不可用的渠道与宿主钩子。无密钥时跳过百炼和七牛，未安装桌面应用时跳过相应的自动探测。
- 百炼默认使用公共兼容端点。专有工作区请设置 ALIYUN_BAILIAN_BASE_URL。可选服务改用宿主端口或显式端口。详见 README 的安装说明。
- 增加 npm run check:cold，覆盖空目录、重启、损坏文件、单路由、空表、部分宿主能力、缺少宿主包、端口冲突、纯内存令牌与快速重载。
- 修复回环端口选择和 IPv6 连接。WorkBuddy 登录脚本允许端口选项写在槽位前。
- 修复 `DSH_POOL_SHIM_TOKEN=random` 仍将令牌写入文件的问题。卸载时释放全局 fetch 包装，保留其他插件的后续修改。

## ux-v72 维护更新 · 积分可用时间预测（2026-12-17）

- 在驼峰「用量」页查看可计量的剩余积分、今日消耗、日均消耗、可用天数和上海时间的预计耗尽日期。展开分渠道预测可查看各钱包的结果。日、周、月和累计筛选不改变预测。
- 使用截至昨天最多 7 个上海自然日，保留账本开始后的空闲日。少于 3 天、无消耗、零余额或没有有效读数时单独说明。共享钱包按已有归属去重，每日取各槽直扣合计与最大单槽观测消耗中的较大值。
- 对预计 3 天内用完或可能先到期的积分提示风险。预测按当前余额静态推算，余额差可能包含过期和套餐调整，未计未来签到、充值和过期扣减。
- 用量接口复用每日汇总，增加可选字段 `creditHistory`，旧响应自动隐藏预测。无需额外请求，不参与实际选路。

## ux-v72 维护更新 · 模型权限和渠道限流（2026-12-17）

- 当 403 明确返回 `model_access_denied` 时，仅暂停该渠道的对应模型 10 分钟，其他模型照常参与。普通鉴权失败仍按原有渠道规则处理。
- 识别 HTTP 429 和 Trae 明确的 502 限流提示。连续受限时，本地等待依次为 1、2、4、8、15 分钟，保留既有的上游排期处理。恢复成功后重置。并发失败不重复加倍，跨模型自动选择也会跳过已限流的渠道。
- 小浣熊明确返回账号临时限制时，本地暂停 3 小时。面板显示的是本地等待时间，实际上游解限时间以服务商为准。重载后不保留内存中的冷却。
- 模型库和路由卡分别提示模型权限、请求限流及账号限制。状态接口只在发生相关问题时提供可选的 `models[].accessDenied` 或 `pool.broken[].reason`，保留原有字段。

## ux-v72 维护更新 · 冷却恢复与余额提示（2026-12-17）

- 在模型库展开模型可查看冷却剩余秒数。切换页签或收起面板后，侧栏仍会在冷却结束时读取最新顺序。窗口隐藏时等回到前台再更新。
- 概览排名、模型尝试顺序和冷却列表使用同一时刻判断到期。到期即恢复候选资格，能否成功仍取决于上游。
- 有模型但未登录的路由默认可见。错误或余额未知时返回的占位数字不再显示为真实余额。侧栏和复制摘要区分无读数、确认为零和不限额。

## 自定义线路清理（2026-12-17）

- 移除两条已停用的自定义线路及专属排序规则。其他匿名线路仍可通过 `authless: true` 注册并免密转发。

## 补丁 ux-v72 · 共享余额、尝试顺序和渠道健康度（2026-12-17）

- 同渠道优先按钱包 ID 汇总，其次按用户 ID 或账号 ID。共享余额与套餐明细只计一次，路由卡和候选各自保留。优先取最新有效读数，同毫秒取较低值。身份未知时各自计分。
- 过期快照保留在路由卡片上，并标明未计入总额。失败响应附带的零值不会被记录成消费。余额分布、到期提示和代金券汇总共用去重后的数据。
- 零额度、离线、读数失效或明确标记余额未知的渠道排到正常候选之后，保留重试机会。无计量功能和免费无限量路由可正常参与。
- 概览只给有可选模型且未降级、未冷却的路由编号。模型库展开后显示该模型的预计尝试顺序、上次使用、备选原因和冷却状态。预览不改写均衡记忆。实际请求仍可能因并发限制、临时冷却或故障重试而变化。
- 统一手动和自动签到对完成状态及 CodeArts 嵌套响应的处理。小浣熊需要手动验证时保留操作提示。
- 用量页增加近 7 个上海自然日的渠道健康度，按路由尝试次数展示成功率和逐日结果。无样本单独标记，统计不参与选路。

## 补丁 ux-v71：四渠道并池（豆包串行、DuMate、小浣熊、灵犀台账）（2026-12-15）

### 背景

把四家桌面客户端的可用额度接进积分池，扩大模型选择。四家接线方式与鉴权形态各不相同，
逐渠道做可行性审查 + 本地实证后才落地，凭据一律只存本机、零落盘零外传。

### 改动

- **豆包 CDP 桥串行化（`lib/providers/doubao/index.js`）**：账号级 `maxInflight:1` +
  `maxOpens:1, openWindowMs:5000`（3–5s 间隔取 5s）+ `inflightTailMs:8000`（会话尾延迟归还，
  规避隐性人机验证）。账号级限流 #710022004 期间冷却窗口内零请求。
- **DuMate 免鉴权本机端口并池（新增 `lib/providers/dumate/`）**：运行时从 `opencode.json`
  的 `QianfanPersonalQuota.options.baseURL` 两级解析动态端口（缓存 30s），`token()` 返回空串
  由转发层不发 `authorization` 头；白名单仅 18 个纯文本对话模型（TIER 9/7/2，weight 3/2/1），
  `maxInflight:2`。额度展示动态读 `Main.log` 尾部的 `X-Dumate-Inapp-Key`（内存 30s 缓存、零落盘零外传），
  `credits()` 请求 `quota_overview` 得 remain/total/subscribed；不自动签到。
- **小浣熊云端 Bearer 并池（新增 `lib/providers/xiaohuanxiong/`）**：`POST /api/web/llm/v2/chat/completions`
  直连，`Authorization: Bearer <access_token>`（实测 chat/SSE 均 200）；token 只从
  `~/.office-raccoon/agent/config/auth.json` 只读加载，内存 60s 缓存、脱敏零外传；401/403 强制重读一次后
  优雅降级标「需桌面端重登」，IAM token 无 legacy refresh grant，到期靠桌面端重登。只接 9 个
  visible 模型（TIER 5/1/3，weight 3/2/1，1M context/100k maxTokens，两个实测例外），3 个内部
  `raccoon-*` 隐藏模型不进白名单；`maxInflight:2` + 429 退避；积分只读 `/api/web/points/v1/balance`，不自动签到。
- **灵犀台账（`灵犀渠道台账.md`，插件代码零侵入）**：暂不并池，记录裁决结论、重启触发条件、
  app_server stdin JSON-RPC 唯一未来路线、httpOnly Cookie 凭据档案、签到规则与人工执行方案。
- **发版收尾**：内核标记升 `ux-v71`，插件版本升 `1.0.32`，`package.json` `files` 排除豆包临时探测脚本。

## 补丁 ux-v70：匿名线路（authless）接入自定义路由（2026-12-14）

### 背景

部分匿名上游接受无凭据请求，却会拒绝空令牌或占位令牌。旧版注册时跳过缺少密钥的线路，
转发时始终发送 `Authorization`，面板也仅根据凭据文件判断槽位是否已配置。

### 改动

- **注册表（`lib/channel-registry.js`）**：custom 条目新增可选 `authless: true`；
  `normalizeEntry` 读取侧与 `channelOf()` 归一化都会透传；凭据提示改为「匿名线路（无需密钥）」。
- **路由注册（`lib/providers/pool/custom-routes.js`）**：`createCustomRoute` 对匿名线路
  把 `token()` 换成恒返回空串的实现，并带上 `authless` 标记；`registerCustomRoutes`
  对匿名线路跳过「无 key 不注册」闸门；`refreshCustomModels` 拉 `/models` 时也不发
  `authorization` 头。普通自定义线路（缺 key）行为不变。
- **转发头（`lib/providers/pool/index.js`）**：`upstreamHeaders(token)` 只在 token 是
  非空字符串时才挂 `authorization`。空 token 意味着匿名线路，**不发头**才是正确请求。
- **面板（`lib/panel.js`、`src/client/contributions/panel.js`）**：`slotConfigured()` 把
  匿名线路的空槽位视为已配置（否则模型选择器里永远没有它）；凭据卡片显示匿名说明且
  不可写；新建表单加「匿名线路」勾选框（中英文案齐备）。
- **回归**：`scripts/check-hardening.mjs` 增加 6 条 authless 锚点断言；
  新增 `scripts/verify-authless-e2e.mjs`（`npm run verify:authless`）——用一条
  收到 `authorization` 就返回 401 的模拟上游测试池代理，验证
  ① 无 key 的匿名线路仍被注册、② 转发不带 auth 头、③ 客户端拿到 200 真内容、
  ④ 缺 key 的普通自定义线路仍被拦下。

### 真机实发

- 匿名线路经池代理转发时省略 `Authorization`，非流式和流式请求均返回 200，流式首帧为 `chat.completion.chunk`。

## 补丁 ux-v69：DSH 0.3.0-rc.1 全面兼容、内核与各渠道深度优化及客户端全面升级（2026-12-13）

### 改动

- **DSH 0.3.0-rc.1 宿主与清单适配（`package.json`、`src/client/entry.js`）**：
  - 升级至 `1.0.30`，放宽 `peerDependencies` 对 `@earendil-works/pi-ai` 与 `react`/`react-dom` 的版本区间；
  - 将 `dsh.client.inject` 中的已移除插件包替换为 `@deepseek-ai/dsh-client-ui-plugin-manager` 与 `@deepseek-ai/dsh-client-ui-sidebar`；
  - 在 `entry.js` 统一注册 `plugins.bundle.config`（`key: "dsh-camel-pool"`），支持 `view: "summary"` 与 `view: "page"`（聚合 `渠道中心 / CodeArts / WorkBuddy`），并清理 `workbuddy.js` 过期注册键。
- **池内核与宿主层加固（`lib/shared/*`、`lib/providers/pool/*`、`lib/panel.js`）**：
  - 修复 `net-rescue.js` `INSTALL_MARK` 防递归、重定向协议/元数据域名拦截、不可重放 body 跳过重试及响应中止清理；
  - 修复 `pool.js` 连续容量失败衰减、过期熔断清理、`routeGenerations` 防陈旧释放、`orderedRoutesFor` 读写隔离、干净完成流尊重 `session-tail`、Windows `EBUSY` 日志轮转兜底；
  - 修复 `usage.js` 跨 chunk UTF-8 `StringDecoder`、偏移量仅推进到换行符、`registerPlatformMeta` 不创建空日桶；
  - 加固 `providers/pool/index.js`（`readBody` 上限/超时、`breaker-probe` 仅放行 auth 冷却、预检帧对齐 `data:`、`aggregate` 超时与 16MB 保护、`disposeAll` 同步返回与唯一临时文件）及 `panel.js`（动态 `resolveDshHome`、无尾部斜杠 `HUB_CHECKIN_ROUTE` 匹配 `/plugins/dsh-connect/checkin/<id>`、并发扇出头透传）。
- **五大上游渠道加固（`qoder`、`codearts`、`workbuddy`、`trae`、`doubao`）**：
  - 修复 `qoder` Bearer 鉴权与 single-flight 刷新、`codearts` 文件锁租约与超时/SSE EOF 冲洗、`workbuddy` 跨 chunk SSE 拼接与状态对齐、`trae` 499 中止分类与到期过滤、`doubao` 会话 single-flight 复用、Cdp 关闭清理与额度解析修复。
- **客户端 UI 全面打磨（`src/client/*`）**：
  - `polish.js` 动态适配深浅色 `--cp-*` 语义色；`codearts.js` / `panel.js` / `workbuddy.js` / `qoder.js` / `trae.js` 修复 StrictMode、超时竞态、函数式状态更新、可见性暂停与卸载中止；
  - `pool-credits.js` 引入 `useSyncExternalStore`、实例级定时器、独立 `<BreakerCountdown />` 倒计时组件、非阻塞弹窗与输入法安全快捷键、点击分流条定位路由及 `UsageSection` 错误横幅。

## 补丁 ux-v68：全方位流式稳定性、状态接口与面板体验升级（2026-12-12）

### 改动

- **流式转发与生命周期加固（`lib/providers/pool/index.js`）**：
  - 停用/热重载清理栈 `disposeAll()` 调用 `flushUsage()`，确保内存中的用量增量在重载或退出时不丢失；
  - 探测窗与流式泵改用 `TextDecoder("utf-8", { stream: true })`，避免多字节中文在分块边界被截断成乱码；
  - 修复短响应在探测窗内已含 `[DONE]` / `finish_reason` 时未及时标记 `streamEnded = true` 导致的幽灵占槽延迟；
  - 将 `POOL_STREAM_IDLE_TIMEOUT_MS`（600s）真正接入流式读取循环，防止半开死连接永久挂起并泄漏并发槽位。
- **积分刷新防卡死与真实消耗排序（`lib/shared/pool.js`）**：
  - `refreshOneRoute` 增加单路由 `ROUTE_CREDITS_TIMEOUT_MS`（10s）硬超时，单渠道挂起时立刻回落到 `stale` 缓存，不再拖垮整份 `/plugins/dsh-pool/status`；
  - 新增并导出 `routeConsumptionOrder()`，并在 `poolStatusDocument()` 中按真实消耗顺序返回 `pool.routes`（附带 `consumeRank`、`burnFirst`、`expiringToday` 与 `pool.burnFirst`）。
- **用量账本瘦身与缓存界限（`lib/shared/usage.js`）**：
  - `usageDocument()` 返回的 `ledger.cursor` 收敛为 `{ routeLogLastAt }`，去掉数百条历史数组冗余载荷；`dayAggCache` 增加 64 条上限防长期运行内存增长。
- **积分池前端体验升级（`src/client/contributions/pool-credits.js`）**：
  - 概览 Hero 卡新增多色**额度占比分布条**（hover 显示各渠道额度与占比）；
  - 路由列表按真实消耗顺序展示 `#1 / #2 / #3` 排名徽章与「优先烧」标签，点击路由卡片可展开 inline 诊断详情（模型数、过滤数、优先级、`routeKey`、到期政策）；
  - 模型库展开详情支持一键复制模型 ID；用量页卡片新增缓存命中率与请求成功率副指标；面板支持按 `R` 键快速刷新。
- 包版本 1.0.28 → 1.0.29，状态接口内核标记 ux-v67 → ux-v68。

## 补丁 ux-v67：CodeArts 优先级仅限当天 100 签到积分（2026-12-12）

### 根因

1. 本机 `~/.dsh/pool-burn-first.json` 中包含 `"codearts"`，导致 CodeArts 即使在当日 100 积分耗尽后仍无条件置顶消耗，连带消耗 2027-01-03 才到期的基础包；
2. 同时 `lib/providers/codearts/index.js` 在 `ux-v54` 起只认 `r.endTimeMs <= dayEndMs` 才产出 `dailyExpiring`，而 `r.endTimeMs` 是基础包周期末（2027-01-03），导致每日签到赠送的 100 积分（`r.bonus`）未计入 `expiring` / `expiringAt`。

### 改动

- `lib/providers/codearts/index.js`：新增并导出 `dailyExpiringOfRow(r, dayEndMs)`，在 `r.endTimeMs <= dayEndMs` 之外，显式识别当日签到奖励（`r.bonus.remain` / `r.bonus.expiring` + `r.checkin.claimedToday`，上限按 `checkin.amount` 或 100）；并显式输出 `expiring: dailyExpiringRounded`，当当日 100 积分耗尽时归零且不带 `expiringAt`，使 `extractCredits` 立即回落到 `endTime`（2027-01-03），不再被任务粘性（latch）留住。
- 移除本机 `~/.dsh/pool-burn-first.json` 中的 `"codearts"`（仓库外配置）。
- `scripts/check-codearts-refresh.mjs` 与 `scripts/check-pool-core.mjs` 新增当日 100 积分优先与耗尽回落断言；`scripts/check-all.mjs` 新增契约闸。
- 包版本 1.0.27 → 1.0.28，状态接口内核标记 ux-v66 → ux-v67。

## 补丁 ux-v66：前端全面重构、统一视觉系统与多项 Bug 修复（2026-12-11）

### 改动

- **统一视觉设计系统（`src/client/styles/polish.js`）**：引入语义化 `--cp-*` CSS 变量，
  全部映射到 DSH 宿主原生 `--dsw-alias-*` Token，修复了此前大量无效变量名导致样式回退的问题；
  补齐暗色主题与 `html[data-dsh-glass]` 毛玻璃联动；严格分离 `:hover` 与 `:focus-visible`，
  去除鼠标悬停时误触的蓝色焦点框。
- **驼峰积分池浮层重构（`src/client/contributions/pool-credits.js`）**：
  - 升级为 4 页签结构：**概览 / 模型 / 用量 / 设置**，模型库独立成页、不再埋在设置底部；
  - 概览顶部卡片内置快捷操作栏（一键签到 / 添加路由 / 复制摘要），渠道路由升级为层次清晰的卡片行，
    正在燃烧的路由带脉冲状态点，熔断冷却支持每秒实时倒计时；
  - 「添加路由」抽屉升级为平台标签页切换，减少纵向堆叠；
  - 修复登录轮询竞态（`loginRunIdRef`）、Toast/Claim 定时器覆盖竞态、`caLogin`/`caRetry`
    缺超时与静默吞错、`AutoEffortWatcher` 冷启动未拉取偏好、`useUsage` 重载状态不更新等 Bug。
- **渠道中心与 CodeArts 设置页重构（`src/client/contributions/panel.js`、`codearts.js`）**：
  - 修复 `panel.js` `useHubStatus` 返回 `reload: () => load(true)` 导致的 `ReferenceError` 致命 Bug；
  - 为 `panel.js` 所有 `fetch` 补齐 `AbortController` 超时，替换静默吞错的 `ContributionBoundary`
    为带重试按钮的共享错误边界，修复暗色模式下「更新模型」气泡白底问题、豆包按钮禁用与忙碌态、
    两步删除自动超时重置；升级为卡片行、状态汇总胶囊、切换开关与模型搜索过滤；
  - `codearts.js` 增加顶部 4 格 KPI 概览卡、逐号额度/进度条/到期日与 `refreshError` 展示、
    人类可读的排队状态替代裸 `JSON.stringify(d.queue)`、以及「登出全部」两步确认防误触。
- **其它修复**：`qoder.js` 修复 `useEffect` 缺少 `statusPath` 依赖导致切换实例不刷新的问题；
  `lib/index.js` 的 `refreshChannel` 改为现读 `readRegistry().channels`，新建自定义路由后无需重启即可更新模型。
- 包版本 1.0.26 → 1.0.27，状态接口内核标记 ux-v65 → ux-v66。

## 补丁 ux-v65：Qoder 会话票（`drt-`）自续，过期不再只能等桌面 App（2026-12-11）

### 现象

2026-12-11 面板上 qoder2 那行是「暂不可用」（`signed-out`），
`~/.dsh/connect-auth/qoder2-session.json` 的 `expiresAt` 停在 `2026-12-10T00:46:14Z`。
同一台机器上的 qoder1 正常 —— 它占着桌面 App 那个号。

### 根因

会话过期后有两条救法，此前**只实现了第二条**：

1. 会话文件里的 `refreshToken`（`drt-` 前缀，约 1 年有效）打
   `POST /api/v1/deviceToken/refresh` 换新 `dt-` —— **没实现**；
2. 从 Qoder CN 桌面 App 的 `auth.v1.dat` 重新导入 —— 实现了，但
   `desktopClaimedBy` 规定「同一个 uid 只归一个槽位」，桌面 App 只登一个号，
   于是第二个 qoder 槽位永远等不到补票。

### 改动

- `lib/providers/qoder/index.js`：新增 `PATH_DEVICE_REFRESH` / `refreshDeviceToken()` /
  `persistRefresh()` / `refreshExpired()`；`createSessionStore().current()` 从三级来源
  变四级：本地文件 → **drt- 自续**→ 桌面 App 导入 → `undefined`（上层回落 PAT）。
- 续期只需要 `Content-Type`/`Accept`/`User-Agent` 三个头，**不带 Authorization、不带
  COSY 签名、不带 `Encode=1`**；body 必须是 snake_case 的 `{"refresh_token": "drt-…"}`，
  写成驼峰会 400 `DeviceRefreshTokenRequired`。
- `refreshToken` 是**一次性**的（每刷一次换一枚、旧的立即作废），所以响应一回来就
  同步原子落盘（临时名 + rename）。落盘失败会 warn 明说「新 refreshToken 已丢失」。
- 新增 `refreshState()`（只读诊断）：区分「过期但还救得回来」与「必须重新登录」。
- 失败冷却 10 分钟、单飞，避免状态路由每次打开都撞上游；401/403 判为终态记 warn。
- 包版本 1.0.25 → 1.0.26，状态接口内核标记 ux-v64 → ux-v65。
- 新增离线自检 `scripts/check-qoder-refresh.mjs`（11 项，本地假上游），并入 `npm run check`。

### 验证

- 端到端（真实 qoder2 会话）：把 `expiresAt` 人为改成 2020 后再调 `current()` →
  411ms 拿到新 `dt-`，文件里 `refreshToken` 已轮换、`refreshTokenExpiresAt=2027-12-06`、
  `expiresAt=2027-01-10`；第二次 `current()` 不再打上游。
- `npm run check` 全绿（新增 11 项）。
- qoder2 状态接口回到 `signed-in`（`nick0333693233`，额度 1100/1100）。

## 补丁 ux-v64：WorkBuddy CN 上游域名切到 www.codebuddy.cn（2026-12-10）

### 现象

2026-12-10 晚 WorkBuddy 渠道全部模型 502（`pool_exhausted` / `AggregateError`），
`~/.dsh/.pool-route.log` 连续出现 `workbuddy:workbuddy1 transport AggregateError`；
同期 CodeArts / 豆包 / Trae 正常，说明不是账号或凭据问题。

### 根因

WorkBuddy 的 CN 网关常量 `CN_CHAT_BASE` 指向 `https://copilot.tencent.com`。
本机对该域的两个 A 记录 `43.137.229.34` / `43.141.132.124` 全部 TCP 超时（ping 100% 丢包），
而同一官方网关的 `https://www.codebuddy.cn` 可达（`211.91.8.69` 等），且用
`CLI/2.63.2 CodeBuddy/2.63.2` UA 请求 `/v3/config` 与 `/v2/chat/completions` 均正常返回。

### 改动

- `lib/providers/workbuddy/variants-CnrmSn0Q.js`：`CN_CHAT_BASE` 由
  `https://copilot.tencent.com` 改为 `https://www.codebuddy.cn`（同一网关，host 可换）。
- 包版本 1.0.24 → 1.0.25，状态接口内核标记 ux-v63 → ux-v64。

### 验证

- 热重载（`unlag_refresh`）后经 pool shim 实测：`hy4std` / `hy4flash-free` / `minimax-m4`
  全部 HTTP 200 且正常出流；`pool.broken` 中 workbuddy 的 transport 熔断消失，
  workbuddy1/2 各 15 个模型 `stale=false`。
- `npm run check` 全绿。

## 内核 ux-v63：豆包工作模式接入 MiniMax-M4 候选（2026-12-07）

### 现象

2026-12-07 刷新各渠道目录后比对豆包首页 `_ROUTER_DATA` 的 18 个工作模式条目，
发现 `person-minimax-m4`（MiniMax M4，0.38×）已在豆包上游可用，但 `DOUBAO_MODELS`
仍是 12 月初的 17 条内置清单，豆包渠道没有这条候选；选择器里的 MiniMax-M4 只能走
WorkBuddy（0.35×）与 Qoder（0.16×）。

### 改动

- `DOUBAO_MODELS` 新增 `{ id: "minimax-m4", key: "person-minimax-m4", rate: 0.38 }`，内置清单 17 → 18 条。
- 同名归并后，MiniMax-M4 的候选路由新增 `doubao`，与 WorkBuddy / Qoder 共用同一个选择器模型。
- `check-doubao` 计数断言 17 → 18，并加 `person-minimax-m4` 键与 0.38 倍率断言；`check-all` 加静态契约。
- 包版本 1.0.23 → 1.0.24，状态接口内核标记 ux-v62 → ux-v63。

### 验证

- `npm run check` 全绿。
- 热重载后 status：豆包 modelCount 18，`minimax-m4` 组 routes 含 `doubao`。

## 内核 ux-v62：MiniMax-M4 进入模型选择器，Qoder 的 mmodel_latest 同组合并（2026-12-06）

### 现象

核对当天上游目录时发现 WorkBuddy 已上架 `minimax-m4`（MiniMax-M4，0.35×），
Qoder 也提供 `mmodel_latest` 指针（0.16×）。两个 id 都不在白名单/别名表里，
因此被 `mergedModelGroups` 静默丢弃，选择器里看不到 M4。

同批目录中的 `glm-5.2`、`minimax-m2.7`、`kimi-k2.8-preview` 仍是上一代存量；
`auto`、`kmodel` 等指针也维持原有过滤策略，本次不放开。

### 改动

- `CURATED_MODELS` 新增 `["minimax-m4", 4]`，白名单 29 → 30 条；M4 按 Pro 级能力参与组内排序。
- `ID_ALIASES` 新增 `["mmodel_latest", "minimax-m4"]`：Qoder 与 WorkBuddy 合并为同一个
  选择器模型，候选路由仍保留各自的原始 id，实际请求继续走对应渠道的协议适配。
- 新增 3 条运行时断言：两渠道候选进入同一组、别名不产生独立 poolId、两边均过白名单且 auto 仍被过滤；
  另加 3 条静态契约，防止别名、白名单和回归断言被误删。
- 包版本 1.0.22 → 1.0.23，状态接口内核标记 ux-v61 → ux-v62。

### 验证

- `npm run check` 全绿。
- 热重载后检查活体 status：`minimax-m4` 组同时包含 WorkBuddy 与 Qoder 候选，
  `droppedModels` 不再出现这两个 id。

## 内核 ux-v61：qoder 的 DeepSeek-Flash 归位 —— 最便宜那档不再被白名单丢掉（2026-11-29）

### 现象

qoder 两个号 1779 + 1300 积分烧不掉，除了上游 p4 排队，还有一层是自己把牌丢了：
上游 GET /algo/api/v2/model/list?Encode=1 的 chat 里明明有 13 条，池里 qoder 只挂上 10 条，
status 的 droppedModels 常年写着 ["auto", "dfmodel", "kmodel"]。

### 根因

ID_ALIASES（lib/shared/pool.js:51）里 ["dfmodel", "deepseek-v4-flash"]
把 qoder 的 dfmodel 指向裸名 deepseek-v4-flash，而 CURATED_MODELS（lib/shared/pool.js:261）
只收了 deepseek-v4-flash-official，没有裸名那一版。别名指向一个不在白名单里的 id，
于是 curatedKeyOf 返回空、mergedModelGroups 静默丢弃 —— **最便宜的 0.1× 档位进不了模型库**。

2026-11-29 实测上游目录（两个号各 13 条，HTTP 200）确认两条 DeepSeek：

| key | display_name | price_factor | is_reasoning | max_input_tokens |
| --- | --- | --- | --- | --- |
| dmodel | DeepSeek-V4-Pro | 0.5× | true | 96000 |
| dfmodel | DeepSeek-Flash | 0.1× | false | 180000 |

上游不暴露版本号，只给家族名；dfmodel 就是池里的 deepseek-v4.1-flash 那一档。

### 改动

- ["dfmodel", "deepseek-v4-flash"] → ["dfmodel", "deepseek-v4.1-flash"]。
  改的是别名落点，不动 CURATED_MODELS：白名单仍只有 29 条，池模型总数不变（28），
  变的是 deepseek-v4.1-flash 的候选路由里多了 qoder1 / qoder2。
- 断言两处：check-all 两条 mustContain（别名落点 + 丢弃诊断），
  check-pool-core 两条运行时断言（dfmodel 并进 deepseek-v4.1-flash 组、不再出现在 droppedModels）。

### 验证

- npm run check 全绿，含 [contract] ok: ux-v61 … 3 条与 [core] ok: ux-v61 … 2 条。
- 活体 status：改前 deepseek-v4.1-flash => bailian,codearts,workbuddy:workbuddy1,workbuddy:workbuddy2,trae,trae2，
  改后追加 qoder1,qoder2；池模型总数 28 不变。

### 边界

上游 p4 排队（10605 / isQueued）是账号级软拒绝，归位只保证「排到就烧 qoder」，
不保证夜里一定排得上 —— 排不上时按原序列落到 bailian / codearts / trae 兜底。
## 内核 ux-v60：上游排期进熔断 —— 上游说等多久就等多久（2026-11-29）

### 现象

Qoder 两个号一共 1779 + 1300 积分，burn-first 已把它们排在队首，**一分也没烧掉**。
全天 .pool-route.log 里 qoder 的 attempt 622 次、route-fail 621 次、served **1** 次。失败文案一律是：

```
Qoder 上游排队中（10605 / isQueued）：上游暂时无容量，已切换到其它渠道。
```

而每次失败都要先白等一段时间才切下一条路由：attempt→fail 延迟 p50 **457ms**、p90 863ms。
也就是说，「qoder 优先」在实际观感上是「每个请求先慢半秒，然后照旧走别人」。

### 根因一（上游侧）：这是账号级 p4 排队，本机改不动

把上游原始回包扒到底，10605 的完整形态是 HTTP 200 + 单行 SSE，信封里再套一层：

```json
{"headers":{"Content-Type":["application/json"],"Retry-After":["60"]},
 "body":"{\"code\":\"10605\",\"message\":\"{...}\",\"subCode\":\"RESOURCE_LIMIT\"}",
 "statusCodeValue":403,"statusCode":"FORBIDDEN"}
```

解包后的内层字段全部有效：isQueued:true、queueCount:1、queueType:"p4"、retryAfterSeconds:60、serviceAvailable:true、subCode:"RESOURCE_LIMIT"、waitTime:60。三个方向都排除过了：

| 维度 | 试法 | 结果 |
| --- | --- | --- |
| 模型 | qoder1 全部 10 个可用模型各发一次 | 全部同一 p4 / queueCount 1 / wait 60 |
| 客户端身份 | product app·cli × session_type app·qoderclicn × clienttype 10·5 × business.type chat | 四组变体一字不差 |
| 机器 | 随机 QODERCN_MACHINE_ID 重发 | 仍 10605 |

上游也没有任何排队查询面（/algo/api/v1/queue/status、/algo/api/v2/queue/status、/algo/api/v2/service/queue/status、/algo/api/v2/service/pro/queue/status、/algo/api/v2/model/queue、/algo/api/v2/account/queue 全是 404，且网关 404 体会把 /algo 前缀剥掉 —— 说明签名与路由都生效，只是**没有这个接口**）。用量接口则如实显示：两个号 userType: personal_standard、userQuota{total:0}，余额 100% 在 addOnQuota。**没有套餐额度、只有加油包 ⇒ 固定排在 p4 最低优先级档。** 这一层不是插件能解的。

### 根因二（本机侧，可修）：熔断完全无视上游排期

上游明说 Retry-After: 60 / retryAfterSeconds: 60，而 BREAKER_TTL_MS.capacity 写死 **20 秒**。于是本机每 20 秒就去撞一次必然失败的排队墙 —— 621 次失败里绝大多数就是这么来的。全仓 grep retryAfter|Retry-After|retry_after：**0 命中**（这个能力此前根本不存在）。

顺带一个坑：池侧拿到的错误文本里**捞不到**排期（621 条 route-fail 的 error 字段里 retryAfterSeconds 命中 0 次）—— 因为 describeUpstreamFailure 把原文截到 300 字，排期字段在被截掉的那一段。所以不能只在池侧解析文本，必须由渠道把排期显式转出来。

### 改动

lib/shared/pool.js

- 新增 parseRetryAfterMs(value, now)：接受秒数字符串（"60"）、number（按秒）、HTTP-date；认不出/空/非正数返回 **0**（= 上游没给排期）。夹在 [1s, 15min]：上限防上游给个 3600 把路由锁死一小时，下限是因为 Retry-After: 0 与「没给」不是一回事，真按 0 会立刻回撞。
- 新增 retryAfterFromText(text)：先剥掉所有反斜杠（SSE 信封是双重编码的），再依次匹配 retryAfterSeconds / Retry-After / waitTime 三种写法。
- noteRouteFailure(routeKey, kind, retryAfterMs = 0)：第三参给了就把 ttlMs 一并写进熔断记录；**只往上抬、不往下压** —— 上游给 1 秒也至少等该种类的默认值（capacity 20s），「上游说可以了」不等于「本机该立刻再撞一次」。
- 新增内部 breakerTtlOf(hit)，breakerActive / breakerSnapshot / breakerReport 三处统一走它。

lib/providers/qoder/index.js

- 两处 capacity 返回（HTTP 层、首事件层）补 retryAfterMs，分别从响应正文与信封 message 里捞。
- writeOpenAIError(res, status, code, message, extraHeaders) 支持附加响应头；排队类失败回写 Retry-After: 60 给池 shim。

lib/providers/pool/index.js

- 非 2xx 分支算一次 retryAfterMs = max(响应头, 正文)：响应头走 parseRetryAfterMs，正文走 retryAfterFromText。
- 接线到 noteRouteFailure 三处（upstream 分支、兜底 kind 分支、探针窗口的 stream-quota）；开流后的 stream-quota 用当块正文捞。
- 版本标记 ux-v59 → ux-v60。

### 验证

- npm run check 全绿：check-all 新增 12 条 [contract] ok: ux-v60 …；check-pool-core 新增 12 条 [core] ok: ux-v60 …，含：三种来源解析、上下限夹取、「没给排期时行为与 ux-v59 完全一致」（capacity 仍是 20s）、「给了 60s 排期就按 60s 冷却」、「排期只往上抬不往下压」（给 1s 仍为 20s）。
- 真报文回归：真实 10605 信封（双重转义）过 retryAfterFromText 得 60000。

### 边界（必须说明）

- **这条补丁不能把 qoder 的积分烧掉。** 上游是账号级 p4 排队，本机只能做到「按它要求的节奏去问」。真正的解法只有：换一个有套餐额度的号，或等上游把该账号从 p4 队列里放出来。
- capacity 的 20 秒短冷却对 CodeArts 仍然正确 —— 它的 400 容量墙不提供任何排期，只有上游明确给了排期时才覆盖。默认 TTL 常量一个都没改。
- 没有排期的路由，行为与 ux-v59 逐字一致（有断言钉住）。
## 内核 ux-v59：开窗闸门 —— 按「单位时间开新会话数」排队（2026-11-29）

**症状**：codearts 的 400 capacity（`TM.00001041` /「免费档同时只允许 3 个会话」）一直压不下去。
- ux-v54 的 `maxInflight=2`、ux-v57 的 5000ms 会话尾都在跑，日志里 `route-skip inflight-full` 也确实在挡，
  但 11-29 当天 codearts 仍然 `attempt 386 / served 277 / capacity 失败 108`（每次尝试 0.28 的概率撞墙）。

**根因**（全量回放 2580 次 codearts attempt，基线失败率 27.8%）：

- 按**瞬时并发**口径（含自身）：`conc=1` 共 2512 次、失败 27.0%；`conc=2` 只有 68 次、失败 55.9%。
  —— 本机几乎从不真并发两条 codearts，`maxInflight=2` 这堵闸门根本没在挡事情。
- 换成**最近 W 秒内开了几次**口径，墙的形状立刻出来（W=60s）：

  | 60s 内第几次开 | n=1 | n=2 | n=3 | n=4 | n=5 | n=6 |
  |---|---|---|---|---|---|---|
  | 失败率 | 7% | 3% | 9% | **49%** | 76% | 92% |
  | 样本 | 275 | 534 | 743 | 669 | 298 | 52 |

  W=30s 同向：n=3 已 52%、n=4 93%。**失败率的分界线在「60 秒内开了第 4 次」，不在同时在线数上。**
  上游限的是**会话创建速率**。

**闸门选型**（放行那批 vs 拦下那批，全量模拟 2580 attempt）：

| 策略 | 放行 | 放行失败率 | 拦下 | 拦下失败率 | 拦下被接住 | 拦下无服务 | 削减上游 |
|---|---|---|---|---|---|---|---|
| 现状 `tail5s` only | 2453 | 26.0% | 127 | 61.4% | 123 | 4 | 4.9% |
| `tail5s` + 3/60s | 2018 | 11.0% | 562 | 88.1% | 555 | 7 | 21.8% |
| `tail5s` + 2/60s | 1510 | 7.3% | 1070 | 56.6% | 1060 | 10 | 41.5% |
| `tail10s` + 3/60s | 1872 | 19.0% | 708 | 50.8% | 702 | 6 | 27.4% |
| `tail20s` only | 1546 | 21.5% | 1034 | 37.1% | 1026 | 8 | 40.1% |

采用 **`tail5s` + 60 秒内最多 3 次**：放行失败率 26.0% → 11.0%（砍掉 58% 的撞墙），
拦下的 562 次里 555 次在 15s 内被别的路由 served 接住，仅 7 次（0.27% attempt）无服务。
不把尾闸加长：`tail10s + 3/60s` 的放行失败率反而升到 19.0% —— 尾闸变长会搅乱窗口信号。
也不能收成 2/60s：拦掉 41.5% 的尝试、10 次无服务，省下的配额不值这个风险。

**旁证：capacity 失败本身几乎不丢单。** codearts capacity 共 207 次，207/207 在 15s 内被任意路由
served 接住（≤3s 121 次 58.5%、≤10s 204 次 98.6%），15s 内无 served 的真掉单为 0；
严口径（8s 内切非 codearts 路由且该 attempt 8s 内 served）202/207 = 97.6%。
所以这次治理目标是**省上游配额与日志噪声**，不是救请求 —— 这也是为什么宁可跳过、不重试。

**改动**：

- `lib/shared/pool.js` 新增 `openWindowPlan({ stamps, now, maxOpens, windowMs })`（纯判据）、
  `acquireRouteOpenWindow(routeKey, maxOpens, windowMs)`（**取号即记账**，满额返回 `null`）、
  `openWindowCountOf(routeKey, windowMs)`（状态/日志用）。
  窗口槽位**不归还**：它按时间自然过期，不是信号量 —— 这是它和 `acquireRouteInflight` 的本质区别。
- `lib/providers/codearts/index.js` 新增 `codeartsMaxOpens()`（默认 3，env `DSH_CODEARTS_MAX_OPENS`，0=关）
  与 `codeartsOpenWindowMs()`（默认 60000，env `DSH_CODEARTS_OPEN_WINDOW_MS`，0=关），
  接进 `codeartsRoute()` 的 `maxOpens` / `openWindowMs`。
- `lib/providers/pool/index.js` 在**取得 inflight 槽位之后、发请求之前**查窗口，满就跳过并记
  `route-skip reason="open-window-full"`（`kind: "capacity"`，不记熔断 —— 忙 ≠ 坏）。
  取号排在 inflight 之后是有意的：否则「槽位满被跳过」的 attempt 也会白烧一格窗口
  （11-29 全天 codearts 有 75 次 `inflight-full` 跳过），闸门会越收越紧。
- `patch` 标记升 `ux-v59`；`scripts/check-all.mjs` 加 9 条静态断言，
  `scripts/check-pool-core.mjs` 加 9 条运行时断言（窗口滑动、满额即拦、取号即记账、时钟回拨不放大闸门）。

**验证**：`npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening /
check-qoder-vault 14 / checkin-device 12 / checkin-claim 28 / check-index-fresh），
`node --check` 三个改动文件通过。

**边界**：闸门只在路由声明 `maxOpens` + `openWindowMs` 时生效；未声明的路由行为完全不变。
本轮只有 codearts 声明了这两个字段，其余七条路由不受影响。

## 补丁 ux-v58-fix：断链修正 + 同步建树重传闸（2026-11-29）

**症状**：15:46 的 `0f4318c`（ux-v58 家目录收敛）推上 GitHub 后，插件重载直接 import 失败：

```
a plugin was already not running and still is not: dsh-camel-pool (dsh-camel-pool):
failed to import: SyntaxError: The requested module '../../shared/pool.js'
does not provide an export named 'tryDshHomeDir'
```

**两处根因（都出在 ux-v58 的搬家动作里）**：

1. `lib/providers/gemini/{index,oauth,quota,codeassist}.js` 与 `lib/providers/pool/routes-builtin.js` 写成 `../shared/dsh-home.js`。
   它们在 `lib/providers/xxx/` 下，`shared/` 在 `lib/shared/`，正确相对路径是 `../../shared/dsh-home.js`。
   ESM 在静态解析期就断，所以是「插件压根 import 不进来」，不是运行时某个函数取不到。
2. `lib/providers/pool/index.js` 把 `tryDshHomeDir` 塞进了 `../../shared/pool.js` 的导入块，而它住在 `shared/dsh-home.js`。
   `shared/pool.js` 不导出该名字 → 链接期直接 SyntaxError，池 adapter 注册不上（provider 都没挂载，所有模型一次性消失）。

**代价**：16:01:37 插件被判 import 失败而停摆；16:02:57 修好后重载才恢复。这是当天唯一一次真停摆。

**修复**（`493ab69`）：

- 五处 import 各补一层 `../`；`tryDshHomeDir` 归位到 `../../shared/dsh-home.js`。
- 合入 `scripts/check-imports.mjs` 新增的 149 行静态闸：`stripComments` / `findUnresolvedRelativeImports` / `exportedNamesOf` / `findMissingExports`。
  它同时查「相对路径指向的文件是否存在」与「导入名是否真的被该模块导出」，正好覆盖本次故障的两个面。

**验证**：用 `git archive 0f4318c` 导出坏 HEAD 跑新闸 → `PATH FAIL: lib/providers/gemini/codeassist.js 导入了 ../shared/dsh-home.js` 等 5 条 +
`check-imports: 5 处相对路径断链`，RC=1，精确复现线上故障；工作树跑同闸 → 断链 0 处、导出名对不上 0 处，RC=0；
`git archive 493ab69` 快照跑 `npm run check` 全绿 —— 干净克隆可装。

**同步基建**（`963aaaf`）：推 493ab69 时 GitHub 建树偶发
`422 {"message":"tree.sha 0afe67e5… is not a valid blob"}`，而同一 sha 的 `GET /git/blobs/<sha>` 返回 200、内容与本地 `git cat-file blob` 逐字节相同（71369 bytes, equal=true）。
已排除四种假设（blob 缺失 / 去掉 `base_tree` / `type` 字段 / 路径权限 —— 换成父提交 blob 立即 200），判定为 GitHub 侧新上传 blob 的可见性抖动。
新增 `postTree()`：只识别 `is not a valid blob` 这一种 422 → 清 blob 缓存、强制重传涉及的 blob、按 1.2s / 2.4s / 3.6s 退避最多 4 次；其它 4xx 原样抛出，不掩盖真实错误。
`buildTree`（全量/增量两条分支）与 `graftHead` 的建树统一走它，三处建树收成一个实现。

**边界**：`493ab69` 刻意未带 `lib/shared/pool.js` 的本机 burn-first 覆盖层（68 行），该文件的 HEAD 版本原样保留 —— 提交内容与「干净克隆能装」这条要求一致。

**自检**：`npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault 14 / checkin-device 12 / checkin-claim 28 / check-index-fresh），
`node --check scripts/gh-push.mjs` 通过。

## 内核 ux-v58：家目录解析收敛到一处 + 补领队列不再空转（2026-11-29）

- **现象**：① 面板上 trae / trae2 的到期日一直是「11-30 政策估算」，操作员登记表
  ~/.dsh/pool-expiry-real.json 写了真实到期（特依安 2027-01-09 / dd 2026-12-11）却像没生效；
  ② `.dsh-checkin-retry.json` 里 qoder1 留着一条 `{day:"2026-11-22", attempts:24}`，
  每轮补领扫描都会再打一次上游、每次都失败，积分永远不增；③ 自检跑完会在仓库里留下
  `.dsh-unresolved/.dsh-pool-usage.json`。
- **根因 1（静默脑裂）**：家目录解析分散在六处，写法都是「`DSH_HOME` 优先，否则
  `join(homedir(), ".dsh")`」。宿主一旦用 `--dsh-home` / 别处 `DSH_HOME` 指向另一棵目录，
  任何一处回退成功就会「宿主写 A、插件读 B」——**没有任何报错**，表象就是登记表不生效。
  独立跑 check 时宿主包 `@deepseek-ai/dsh-home-paths` 根本解析不到（软链目标随宿主升级消失），
  所以旧代码只能靠回退「看起来能跑」，反而把回退分支当成了生产分支在测。
- **根因 2（补领空转）**：`readRetryDoc` 只裁 `days`（保留最近 7 天），`pending` 永不清理；
  而 `runCheckinRetrySweep` 的 due 过滤写的是 `if (p && p.day === day && p.attempts >= 24) return false`——
  跨天残留的条目 `day` 不等于今天，上限判据永远不成立，于是它被当成「今天待补领」反复重试。
- **修复**：
  1. 新增 `lib/shared/dsh-home.js`：**全插件唯一**的家目录解析，顺序为
     「显式注入 `configureDshHome()` → `DSH_HOME` → 宿主包 → 抛错（fail-fast）」，
     删掉 `~/.dsh` 静默回退；`tryDshHomeDir()` 供日志/账本热路径使用，第一次解析失败打一条 warn。
  2. `lib/index.js` 的 `apply()` 第一步就 `configureDshHome(resolveDshHome())`，完成宿主依赖注入。
  3. 账本 `usage.js`、日志 `pool.js:logPath`、shim `poolShimPath`、登记表 `expiry-registry.js`、
     qiniu key（`routes-builtin.js`）、gemini 三处（`index/quota/oauth/codeassist`）、
     本机 burn-first 覆盖层全部改走该解析器；`burnFirstPath` 改为惰性求值（模块 import 早于注入）。
  4. `panel.js` 的 `readRetryDoc` 增加 pending 清理（只留「今天 + attempts<24」），
     due 过滤的上限判据改为只看 attempts，跨天记录不再空转。
  5. `check-pool-core.mjs` 顶部把 `DSH_HOME` 指到临时目录，自检不再往仓库里写账本。
- **测试**：`check-pool-core` 新增 10 条 ux-v58 断言（解析不到必须抛错 / 文案点明拒绝回退 /
  tryDshHomeDir 返回 undefined / 注入优先于一切 / 登记表写进注入目录 / 注入目录外零写入）；
  `check-all` 新增静态扫描闸（`lib/` 下禁 `homedir() + ".dsh"` 自拼，注释行豁免）与 7 条 mustContain 闸。
  patch → ux-v58。
- **留给 Muse / 云端复核**：① 家目录解析已按 k025 定稿改为「注入优先 + fail-fast」，请复核
  `lib/index.js` 的注入时机是否早于所有读盘模块（目前是 apply() 第一段）；② `routes-builtin.js`
  的 qiniu key 以前并列查 `DSH_HOME` 与 `~/.dsh` 两处，现已收成一处 —— 若有人把 key 只放在
  `~/.dsh` 而宿主用别的 `--dsh-home`，会变成读不到（预期行为，但要确认不会误伤老用户）；
  ③ pending 清理是「按天 + attempts」双条件，qoder 的「活动未开放」类 pending 到次日会被清掉，
  是否符合预期请裁决。

## 内核 ux-v57：闸门补「上游会话尾」，把本地并发计数对齐上游会话（2026-11-29）

- **现象**：ux-v56 让成功交付立即归还槽位后，CodeArts 的 `route-fail kind=capacity`
  比例从 0.22/attempt 抬到 0.50/attempt（15:24–15:28 实测 14 attempt / 7 capfail）。
  微观时间线：07:24:29.569 attempt → 29.916 400 capacity；07:25:12.447 attempt →
  12.781 400；served 之后 6–7 秒内再开新会话必被打回。
- **根因**：上游「免费档同时只允许 3 个会话」（TM.00001041）里的**会话**不等于本地
  的**在途请求**。SSE 结束后上游会话还要几秒才真正释放，而本地闸门在 `res.end()`
  之后立刻把槽位还回去 —— 2 个本地槽位可以无限速连续开新会话，上游实际仍在收尾，
  于是本地看起来「有空位」，上游却已经第 4 个会话。ux-v56 之前的 15–30s 幽灵延迟
  阴差阳错地掩盖了这段相位差（代价是每次成功都白锁 15–30s）。
- **修复**：`inflightReleasePlan` 新增 `tailMs` 参数 —— 成功跑完流（`streamEnded`）且
  路由声明了 `inflightTailMs > 0` 时，返回 `{action:"delay", reason:"session-tail", delayMs}`，
  只延迟这么点；未声明则维持 ux-v56 的立即归还。真中断（`streamEnded=false`）仍走原
  15–30s 随机延迟，会话尾不与之叠加。路由侧 `lib/providers/codearts/index.js` 新增
  `inflightTailMs: codeartsSessionTailMs()`，默认 5000ms，
  `DSH_CODEARTS_SESSION_TAIL_MS` 可调、`0` 关闭。日志新增 `route-inflight-tail`
  事件与 `route-inflight-ghost` 分开统计，不再把正常收尾记成「幽灵」。patch → ux-v57。
- **测试**：`check-pool-core` 加 5 条断言（默认立即归还 / 配了 tail 按 tailMs 延迟 /
  会话尾不叠加真中断 / 无闸门路由不吃会话尾 / tailMs=0 等于关闭）；`check-all` 升
  patch 闸到 ux-v57 并加 4 条静态闸。
- **留给 Muse / 云端复核**：① 5000ms 是实测 6–7s 相位差的下沿，取多少最优需要更长窗口
  的 capfail 统计；② 会话尾把 codearts 的有效并发从 2 降到「2 个槽位各含 5s 尾巴」，
  吞吐会掉，是否改用「按上游会话数动态算」待裁决；③ 其他有闸门的路由（目前只有
  codearts）若将来加闸门，需要各自实测相位差，不能共用 5000。

## 内核 ux-v56：成功交付不再被误判成中断（闸门幽灵占槽 / route-inflight-ghost）（2026-11-29）

- **现象**：DeepSeek-V4.1-Flash 单轮延迟忽高忽低（15–30s），日志里 `route-inflight-ghost`
  与 `route-skip kind=capacity reason=inflight-full inflight=2 maxInflight=2` 交替出现，
  请求在 codearts 与 workbuddy2 之间来回跳；11-29 单日 codearts 幽灵占槽 100 次。
- **根因**：闸门槽位归还判据是 `interrupted = controller.signal.aborted`。但宿主（DSH）读到
  SSE 的 `[DONE]` / `finish_reason` 就主动断开连接，而那时池还没走到 `res.end()`，
  `res` 的 'close' 先触发且 `writableEnded` 仍为 `false`，`abortOnClientDisconnect`
  （`lib/shared/http.js:115-117`）于是 abort 掉 controller —— **每一次成功响应**都被记成
  「被打断」，槽位延迟 15–30s 才归还。实证：served 200 在 07:12:03.774 / 07:12:44.005 /
  07:12:44.320，幽灵占槽紧跟其后 07:12:05.315 / 07:12:48.539 / 07:12:49.559。
  `maxInflight=2` 的 CodeArts 被自己的成功请求锁死，新请求只能被 skip 到别的路由。
- **修复**：新增纯函数 `lib/shared/pool.js#inflightReleasePlan({gated, aborted, streamEnded})`，
  三条判据取代单一 abort：无闸门 → 立即归还；未 abort → 立即归还；上游流已跑完
  （读到 `[DONE]` / `finish_reason` / reader done）→ 立即归还（`reason:"stream-complete"`）；
  只有「中途真断」才保留 15–30s 延迟对齐上游回收相位。`lib/providers/pool/index.js` 在泵流
  循环里维护 `streamEnded`（四个置位点：无 body、probe 已 done、reader done、终止块嗅探
  `chunkText.includes("[DONE]") || /"finish_reason"\s*:\s*"/u`），finally 改为按 plan 执行，
  并在 `stream-complete` 时补一条 `route-inflight-release` 便于验证。
- **配套**：终止块嗅探与 `streamQuotaError` 复用同一份 `chunkText`，少一次 Buffer 解码。
- **测试**：`check-pool-core` 新增 4 条断言（无闸门立即归还 / 有闸门未中断立即归还 /
  流跑完即使 abort 也立即归还 / 只有中途真断才延迟）；`check-all` 升 patch 闸到 ux-v56
  并加 6 条静态闸。`npm run check` 全绿。
- **留给 Muse / 云端复核**：① 终止块嗅探只认 `[DONE]` 与 `finish_reason` 字段名，若上游改用
  别的收尾标记（例如 Anthropic 的 `message_stop`）需补；② `streamEnded` 只在池的直连泵流路径
  维护，聚合（agg）分支与 4xx 快速失败分支依赖 `aborted` 判据，未见幽灵占槽但请复核；
  ③ 延迟归还本身仍是「相位对齐」的启发式，CodeArts 3 会话硬墙（TM.00001041）没被根治，
  只是不再被自己的成功请求放大。

## 内核 ux-v55：真实到期登记表（operator-registry）+ 签到到账后到期日滚动 +1 天（2026-11-29）

- **现象**：Trae 两个号在面板上到期日都显示「2026-11-30 15:59:59Z（估算）」。dd 的真实最早到期是
  2026-12-11 08:26（每日签到剩 21.16/100 那笔），特依安是 2027-01-09 21:44（大学生认证奖励
  1303.45/2000）。两者被当成同一天，「最早过期优先」的烧钱顺序失真（本应 dd 先烧）。
- **根因**：Trae / Qoder 上游不返回逐包积分到期。ux-v14 的 `credit-expiry-policy.js` 只能按
  「当前自然月末」保守估算，估算值对同期所有同渠道路由相同 → 排序键 `[expiryMs, priority, index]`
  无法区分真实先后。
- **修复**：新增 `lib/shared/expiry-registry.js` —— 操作员登记表 `~/.dsh/pool-expiry-real.json`
  （`{version:1, routes:{routeKey:{expiryAt, note, source, rolledAt?, rollDays?}}}`，tmp+rename
  原子写、mtime 缓存；env `DSH_POOL_EXPIRY_REGISTRY` 改路径，`DSH_POOL_EXPIRY_REGISTRY_DISABLE=1`
  关闭）。`extractCredits()` 三个返回分支统一走 `applyRegistry(rawExpiryMs)`：登记值优先于上游与
  政策估算，并标 `expiryEstimated:false / expirySource:"operator-registry" / expiryNote`，
  面板不再画「估算」虚线。状态快照 route 行新增 `expiryNote`。
- **签到滚动**：`lib/panel.js` 的 `observeClaimOutcome` 在 `state==="claimed"` 且
  `payload.credited > 0` 时调用 `rollRegistryExpiry(id, 1)` —— 每天签到 +100 的这笔，
  到期日 = 前一天那笔 + 1 天，逐日往后推。`already-claimed` 不滚（当天已滚过），
  `credited===0`（服务端成功但余额未增加）也不滚，避免凭空推移。
- **测试**：`check-pool-core` 顶部全局置 `DSH_POOL_EXPIRY_REGISTRY_DISABLE=1` 屏蔽本机真实登记表
  （保证顺序断言封闭），ux-v55 块自带临时 `DSH_POOL_EXPIRY_REGISTRY` + 假 trae 路由做 6 条断言：
  登记覆盖估算 / 登记路由标非估算 / 未登记仍走政策估算 / 滚动 +1 天 / 滚动后池读到新到期 /
  登记读回与盘一致。`check-all` 升 patch 闸到 ux-v55 并加 8 条静态闸。`npm run check` 全绿。
- **登记值（本机，`~/.dsh/pool-expiry-real.json` 仓库外）**：`trae = 2027-01-09T13:44:00.000Z`
  （特依安，大学生认证奖励，截图登记）；`trae2 = 2026-12-11T00:26:00.000Z`
  （dd，每日签到最早未花完一笔，截图登记）。
- **留给 Muse / Gemini 复核**：① `expiringToday(credit, now)` 与登记表的「当日桶」都以
  Asia/Shanghai 24:00 为界，跨时区机器需确认；② `rollRegistryExpiry` 目前每次 `claimed` 都 +1 天，
  若同一天多次领取成功（多号共用 routeKey）会重复推进 —— 是否需要按 `day` 去重待裁决；
  ③ 登记表只覆盖 trae/trae2，qoder1/qoder2 的真实到期仍需用户截图后补录。
## 内核 ux-v54：熔断快照按 TTL 过滤 + CodeArts「当日桶」只算今天到期的余额（2026-11-28）

### 症状
1. **面板一直显示「熔断 2」**：qoder1/qoder2 在 06:22:55Z 因上游排队（10605 isQueued）记了
   capacity 熔断，capacity 的 TTL 只有 20 秒，可到 15:00 面板还挂着这两条 —— 已经挂了 8 个
   多小时。原因是状态接口直接把 `breakers.entries()` 摊开，**不看 TTL**；而这两条路由当前
   承载的模型不是正在被请求的模型，`breakerActive()` 根本没机会被调到，过期条目就永远留着。
2. **CodeArts 被当成「今天 16:00 就作废」**：`package_credit_expiring_amount` 是**套餐期末**
   （periodEnd = 2026-12-03）作废的整包余额（当前 4774.54，等于 remain 全量），旧代码一律把它
   盖成「今天 Asia/Shanghai 24:00 = 16:00Z」，于是 `expiryMs` 被拉到今天 → 排序键
   `[expiryMs, priority, index]` 把 CodeArts 钉在所有模型队首。真实更早到期的 trae/trae2
   （11-30，两天后）反而永远烧不到；CodeArts 又被免费档「同时 3 个会话」硬墙卡住，打断的会话
   要 ~60 秒才释放，于是每条 deepseek-v4.1-flash 请求都在 codearts 与 trae2 之间来回，
   并留下 15–30 秒的 `route-inflight-ghost` 延迟（日志里 180 条，全部 codearts）。

### 根因
- `lib/shared/pool.js` 状态快照：`broken: [...breakers.entries()].map(...)` —— 没有 TTL 过滤，
  而 `breakerActive()` 只会在路由被真正探测时惰性清理，形成「越没人用越永远熔断」的死角。
- `lib/providers/codearts/index.js`：`dailyExpiring = rows.reduce(sum(r.expiring))` +
  `dailyExpiryAt` 硬编码今日 16:00Z，两处都把「套餐期末作废量」当成了「当日作废量」。
- `lib/shared/pool.js` latch 让位判据 `burnsToday = (expiring ?? 0) > 0` 同样不看日期，
  于是一个 5 天后才到期的 expiring 也能把 latch 永久压在 CodeArts 上。

### 变更
- `lib/shared/pool.js` 新增 `breakerSnapshot(now)`：与 `breakerReport()` 同一套 TTL 口径，
  过期的**顺手从 Map 里删掉**，返回条目多带 `leftMs`；状态接口 `broken` 改用它。
- `lib/shared/pool.js` 新增 `expiringToday(credit, now)`：`expiring > 0` 且
  `expiringAtMs <= 今天（Asia/Shanghai）24:00` 才算当日桶；latch 让位判据改用它。
- `lib/providers/codearts/index.js`：`dailyExpiring` 只累加 `endTimeMs <= 今日 24:00` 的
  账号行；没有真正今天到期的余额就不写 `expiring/expiringAt`，`expiryMs` 回到套餐期末
  （12-03），排序自然让 11-30 到期的 trae/trae2 先烧。
- `scripts/check-pool-core.mjs` 新增 6 条 ux-v54 运行时断言：未过期条目进快照、过期条目不进
  快照且被清掉、今天到期算当日桶、套餐期末不算当日桶、缺 expiringAt 不算当日桶。
- `scripts/check-all.mjs` 加 6 条静态闸 + 内核标记 ux-v53 → ux-v54。
- `package.json` 1.0.17 → 1.0.18。

### 已知遗留（不属本次代码缺陷）
- CodeArts 免费档「3 个并发会话」是上游硬限制（TM.00001041），被打断的会话要约 1 分钟才释放；
  ux-v55 的 `route-inflight-ghost` 15–30 秒延迟释放就是为它让路，本版只是让 CodeArts 不再
  抢队首，从而大幅减少触发次数，不取消该机制。
- qoder1/qoder2 的 10605「上游排队中（isQueued）」是上游暂时无容量，不是账号问题。

## 内核 ux-v53：别名按 id 钉死 + 合并结果按 poolId 去重（2026-11-26）

### 症状
Muse 用 alias-first 顺序的 fixture 复查 ux-v52 时发现：若 alias 路由（`qmodel_latest` /
`gmodel_latest`）先于 canonical 路由（`qwen4-max` / `glm-5.4`）注册，别名会先各成一组，
canonical 后到时 `curatedKeyOf` 的名称 slug 兜底把两组 poolId 都改写成同一个值，但
`buildModels` 对 groups 直接 `map`、不按 poolId 去重 → `/v1/models` 出现**两条同名**
`qwen4-max` / `glm-5.4`，请求第二条永远 `402 pool_exhausted`。ux-v52 的 4 条断言在
canonical-first 顺序下全过，抓不住这个顺序依赖。本机已用独立复现脚本确认 duplicates=2。

另：ux-v52 只靠 display name 模糊匹配，上游哪天把 `qmodel_latest` 的 display name 改掉，
别名就悄悄掉出池且无报错。

### 变更
- `lib/shared/pool.js` 的 `ID_ALIASES` 新增两行：`["qmodel_latest","qwen4-max"]`、
  `["gmodel_latest","glm-5.4"]`，按 id 直接钉到白名单条目，合并走 id 键 —— 上游改
  display name 不影响这两个已知别名；名称 slug 兜底只保留给未知别名。
- `mergedModelGroups` 的 curated 循环后、sort 前，加按 poolId 去重合并（`mergedByPoolId`
  Map：相同 poolId 的 group 把 candidates/names/ids 并入第一个，重算 power）。保证
  canonical-first 与 alias-first 结果一致，输出无重复。
- `scripts/check-pool-core.mjs` 新增 4 条 ux-v53 断言（68 → 72 项）：上游改 display name
  后仍凭 ID 别名合并（display 写成 `Qwen-4-Max-Latest-Pointer` 验证不靠 fuzzy）、
  `mergedModelGroups` 输出 poolId 无重复（唯一性不变量，与注册顺序无关）、名称变体
  `Qwen4-Max Preview` 不并进 `qwen4-max`（归一化不跨词）。
- `scripts/check-all.mjs` 加 7 条静态闸（ID_ALIASES 两行、去重块两条、3 条断言标签）。
- 内核 `patch` ux-v52 → ux-v53，`package.json` 1.0.16 → 1.0.17。

### 试过但回退：tier 4 内「同族新一代优先」排序
见 ux-v52 条目。结论维持：power 交错会成环，非全序；若要做，排序键须是
`familyPower 降序 → genOf 降序 → power 降序 → index 升序`（产品决策，暂不采纳）。

## 内核 ux-v52：钉死上游指针别名的名称合并（2026-11-26）

### 症状
ux-v51 之后真机上 qoder1/qoder2 的 `droppedModels` 从 5 条变成 3 条，少掉的恰好是
`qmodel_latest` / `gmodel_latest` —— 这两个 id 从来没在 `CURATED_MODELS` 点名，却能进池。

### 根因
`curatedKeyOf()` 的白名单匹配有三层：精确 id → `candidate.id` → **名称 slug 兜底**。
qoder 上游把 `qmodel_latest` 的 display name 写成 `Qwen4-Max`、`gmodel_latest` 写成 `GLM-5.4`，
于是它们被 `name:qwen4max` / `name:glm54` 的分组键并进对应白名单组，跟着 ux-v51 新登记的
条目一起进池。**上游哪天改 display name，这两个别名就会悄悄掉出池，而且没有任何报错。**

### 变更
- `scripts/check-pool-core.mjs` 新增 4 条 ux-v52 断言（64 → 68 项）：别名凭名称合并进
  qwen4-max / glm-5.4 组、合并后不再作为独立 poolId 出现、已合并别名不出现在 `droppedModels`
  （陌生名 `stranger_alias` 仍被滤掉，证明过滤本身没被放松）。
- `scripts/check-all.mjs` 加 3 条静态闸锁住这三条断言标签。
- 内核 `patch` ux-v51 → ux-v52，`package.json` 1.0.15 → 1.0.16。

### 试过但回退：同族「新一代优先」
原本想让 glm-5.4 排在 glm-5.3 前面。两种实现都失败，记录在这里免得以后重复踩：
1. **叠进 `strengthOf` 加分**：真机 glm-5.3 的 ctx 1048576 / maxTokens 200000 比 glm-5.4 的
   1000000 / 32768 大，power 高出约 3.3 分，世代加分只有 1 分，被顶掉。
2. **放进比较器**：`glm-5.4 > glm-5.3`（世代）、`glm-5.3 > qwen4-max`（power）、
   `qwen4-max > glm-5.4`（power）构成**环**，比较器不再是全序，V8 的排序结果不稳定 ——
   实测真机 glm-5.4 还是排在 glm-5.3 后面。
结论：tier 4 内「按综合能力降序」是既定契约，跨族比较天然成环，不能只在族内插值。
真要改就得重定义 tier 4 的排序键（例如族内先世代、族间比族内最高 power），那是产品决策，
不在本次范围。当前行为：glm-5.4 与 glm-5.3 同档，glm-5.3 因 ctx/maxTokens 更大排在前面。

## 内核 ux-v51：登记上游新上架的模型（glm-5.4 / qwen4-max / kimi-k3.1-pro-highspeed）（2026-11-26）

### 症状
用户反映「有些路由好像上了新模型」。查 `GET /plugins/dsh-pool/status` 的路由诊断：
- Trae / Trae2 的 `rawModelCount=20` 但 `modelCount=18`，`droppedModels=["kimi-k3.1-pro-highspeed","qwen4-max"]`
- WorkBuddy1/2 的 `rawModelCount=17` 但 `modelCount=13`，`droppedModels=["glm-5.4","glm-5.2","minimax-m2.7","kimi-k2.8-preview"]`

被丢掉的原因不是上游没有，而是池的 `mergedModelGroups` 只放行白名单（`CURATED_MODELS`）里的 id，
新 id 不在表里就被静默过滤 —— 模型在 /v1/models 里彻底消失，请求它只拿到 402 pool_exhausted。

### 变更
- `lib/shared/pool.js` 的 `CURATED_MODELS` 新增 3 个真新模型（2026-11-26 实测）：
  - `glm-5.4`（GLM-5.3 的下一代，WorkBuddy / Qoder）
  - `qwen4-max`（Qwen3.8-Max 的下一代，Trae / Qoder）
  - `kimi-k3.1-pro-highspeed`（Kimi-K3.1-Pro 高速档，Trae）
- `strengthOf` 的能力打分正则放宽：`glm-5.3` → `glm-5.[3-9]`（5.4 不再掉档）、`qwen3.8` → 加 `qwen4` 家族。
- 同批被滤掉的 `glm-5.2` / `minimax-m2.7` / `kimi-k2.8-preview` 是上一代存量，不新增登记（保持
  「只放行点名模型」的白名单语义），仍在 `droppedModels` 里可见。
- 真机验证：Trae/Trae2 kept 18→20、WorkBuddy kept 13→14、Qoder kept 8→10，`droppedModels` 里
  上述三个新 id 消失，/v1/models 总模型 25→28。

### 自检
- `scripts/check-pool-core.mjs` 新增 4 条 ux-v51 运行时断言：3 个新 id 过白名单、老一代存量仍被滤掉（`droppedModels` 含 glm-5.2 / minimax-m2.7 / kimi-k2.8-preview）。
- `scripts/check-all.mjs` 加 5 条 ux-v51 静态闸：3 个 id 登记、`glm-5.[3-9]` 与 `qwen4` 打分正则。
- 内核版本标记 `patch` 升到 ux-v51，`package.json` 1.0.14 → 1.0.15。

## 内核 ux-v50：同步基建两处真实缺陷（graft 不删文件 / 等长编辑漏提交）（2026-11-26）

### 症状 A：远端残留已删除的文件
ux-v49 之后有一次提交删掉了误入库的临时文件，走 `npm run sync` 时远端报
`/git/trees -> 422 GitRPC::BadObjectState`，重试多次完全一致；而在此之前所有 graft
同步都成功。结果是远端那份提交里旧文件仍在（已用 Contents API 单独删除）。

### 根因 A
`scripts/gh-push.mjs` 的 graftHead() 创建 tree 时**没有带 `base_tree`**，却把「这个
路径在新树里删掉」表达成 `{ sha: null }`。GitHub 的 create-tree 在没有 base_tree 时把
条目当成「从空树新建」，遇到 sha:null 无法解释，直接 422。历史 graft 全是「只加不改不删」
（新增/更新走 blob 上传），所以这个分支一直没被走到。

### 症状 B：改了却没进提交（本轮撞两次）
patch ux-v48→ux-v49、版本号 1.0.12→1.0.13 都是**等长替换**；改完之后 `git status` 与
`git diff` 都报干净，`git commit` 成功、`npm run check` 全绿（它读的是工作树），
但提交里的值仍是旧的 —— 本地自检不可能发现，只有远端干净 clone 复跑才炸。
第二次是文档数字（58→60、61 项→60 项），同样是等长替换、同样报干净。

### 根因 B
git 的 stat-cache 用 size + mtime 判「文件未变」，等长替换 + 同秒 mtime 就落进 racy 窗口，
git 直接跳过重算。这不是偶发，只要编辑是等长且快速就必然出现。

### 变更
- `scripts/gh-push.mjs` graftHead()：创建 tree 时带 `base_tree`（取远端 commit 的 tree），
  「与远端同内容」的条目不再重复上报，删除条目有了基准；无任何差异时直接复用远端树。
- 新增 `scripts/check-index-fresh.mjs`：**完全不看 stat-cache**——取 HEAD 全树拿到每个
  路径的 blob sha，用 `git hash-object --stdin-paths` 重算盘上真实内容，逐个比对。
  内容不同且 `git diff --name-only HEAD` 又说干净 = 漏暂存，直接判失败并给出
  `touch … && git add … && git commit --amend` 的处置（这类情况 git add 自己也会跳过，
  必须先 touch 刷 mtime）。git 已承认的未提交改动只提示、不拦，正常开发流不受影响。
- 版本 1.0.13 → 1.0.14，patch ux-v49 → ux-v50；`npm run check` 链末尾接入 index 闸。

### 自检
- check-index-fresh：干净树报 ok；伪造未提交改动只提示；伪造「盘上新值 + HEAD 旧值 +
  git 报干净」判 FAIL（在临时仓库里两种场景都实跑过）。
- gh-push 的 base_tree：代码级闸（graft 与 422 根因注释必须同时在位）。

## 内核 ux-v49：均衡报告只呈现可均衡的档 + 补 4 条精确回归（2026-11-25）

### 症状
ux-v48 交付后 Muse 复核（逻辑层）通过，但指出四点：① 缺 ux-v48 真 bug 的精确回归断言
（3 路由档 + latch 播种在非锚点，同一轮里锚点必须仍排在 latch 前）；② 缺反向分支
（balancedTo === latch 时粘性不被跳过）；③ 缺 report 过滤：单路由档没有均衡意义，
codearts 当日桶曾因 balanceCurrent 历史残留出现在 pool.balance，被误读成均衡在它上面
生效；④ 缺孤儿指针回归（档内路由被删后 balanceCurrent 指向不存在路由）。

### 根因
- creditBalanceReport() 只遍历 balanceCurrent，不校验该 tier 当前还剩几条路由，
  也不校验 routeKey 是否还在注册表 —— 单条档与已下线路由的残留条目都会透出。
- ux-v48 的修法只被 11 条断言间接覆盖，没有一条精确复现「3 路由 + latch 非锚点」形状。

### 变更
- lib/shared/pool.js 的 creditBalanceReport()：按注册表实时统计每个 tier 的路由数，
  只呈现 ≥2 条且 routeKey 仍在注册表的档。只过滤呈现，不删 balanceCurrent 记忆 ——
  路由增删回到 ≥2 条时原来的选择照样能用，unregister 清记忆的路径不变。
- 测试 scripts/check-pool-core.mjs 新增 4 条（56 → 60，实测条数）：
  - ux-v49 3 路由档 latch 播种非锚点，均衡锚点仍排前（bug 回归）—— ux-v48 真 bug 的精确复现；
  - ux-v49 两条同档时进 report —— 过滤前置条件（≥2 条且余额已知必须呈现）；
  - ux-v49 档内只剩 1 条后从 report 过滤掉 —— 单条档不再进报告；
  - ux-v49 balancedTo===latch 时粘性正常生效 —— 反向分支不崩、首位仍是锚点。
- scripts/check-all.mjs：版本闸升 ux-v49，加 4 条 ux-v49 静态闸（report 过滤单条档 /
  孤儿指针 / 两条测试断言在位）。
- 版本 1.0.12 → 1.0.13，patch ux-v48 → ux-v49。

### 未做的（Muse 建议但本轮不动）
- 云端独立 clone 复跑 npm run check：本次 Muse 侧因执行风险检查停下，只做逻辑复核；
  本机 npm run check 全绿 + 真机切流（trae 1936 vs 3372，差 1436 > 300 切到 trae2）仍是有效证据。

## 内核 ux-v48：均衡报告覆盖全档 + 粘性不越过同档均衡锚点（2026-11-25）

### 症状
ux-v47 落地后，Muse 独立 clone 复跑 npm run check 全绿、签字通过，但指出两点：
1. `GET /plugins/dsh-pool/status` 的 `pool.balance` 只列出**换过手的档**，从未换手的档
   （例如注册序靠前那条本来就是余额最多的）从报告里消失，面板上会误以为那档没在均衡。
2. 同档有 3 条以上路由（workbuddy1..3）时，latch 会在同档非锚点路由处提前 break floor，
   插到均衡锚点前面——把刚换过去的路由又顶回身后，差值被拉回 300 内，均衡等于不生效。
   2 路由档恰好卡在锚点处 break，所以这个 bug 只在 3+ 路由档暴露。

### 根因
- `balanceCurrent` 只在真正换手（`gap > 300`）时才写，没换手的档不写入 → report 没数据。
- `applyCreditBalance` 只返回 `anchors`（routeKey 集合），latch 的 floor 扫描只知道
  「这一条是不是锚点」，不知道「latch 自己所在的档已经被均衡判定该烧别的路由了」。3 路由
  档里 floor 先扫到同档的普通路由（非锚点）就 break，于是 latch 被插到锚点之前。

### 变更
- `lib/shared/pool.js`：
  - `applyCreditBalance` 里 `current` 确定后**总是幂等写回** `balanceCurrent`（不换手也写），
    让 `creditBalanceReport()` 列出所有 ≥2 条且余额已知的档的当前首选；
  - `applyCreditBalance` 额外返回 `tiers`（tierKey → 当前首选 routeKey）；
  - `orderedRoutesFor`：latch 抬升前先查 `balance.tiers`，若本档已被均衡判定该烧别的
    路由（`balancedTo !== latch`），粘性整段跳过——本档内的先后交给均衡决定。
- 测试：`scripts/check-pool-core.mjs` 新增 11 条 ux-v48 断言（report 覆盖全档、差值恰好
  =300 不切、3 路由档换手且其余保序、expiry/priority 不同分属不同档、余额非有限整块跳过、
  latch+均衡联动切走且下一轮不切回、unregister 清记忆），check-pool-core 从 45 → 56 项（实测条数）。

### 自检
- `npm run check` 全绿：check-all / check-imports / check-pool-core(58) / check-hardening
  ALL_PASSED / check-qoder-vault(14) / check-checkin-device(12) / check-checkin-claim(28)。
- 真机：`pool.balance` 现在同时列出 trae 档（首选 trae2）与 qoder 档（首选 qoder1，未换手）。

## 内核 ux-v47：同档同类路由的 300 分滞回均衡（2026-11-25）

### 症状
排序骨架只有「到期时间 → priority → 注册序」三级，同一天到期、同 priority 的同类路由
（trae / trae2、workbuddy1..3、qoder1/qoder2）只能按注册序烧：注册序靠前的那条被一直
烧穿，另一条几乎不动。用户要的是**积分均衡**：两条余额差超过 300 分才换手，换过去后
一直烧多的一方，直到它反过来比另一方少超过 300 再切回（滞回，避免在 300 边界抖动）。

### 根因
排序里的第三级是静态注册序，没有任何按余额调度的层；latch（任务粘性）只记「上次服务
成功的是谁」，不能承担均衡。二者混在一起还会互相打架：均衡把 A 换到前面，latch 又把
刚服务过的 B 拉回来，差值永远卡在 300 内，等于没生效。

### 变更
- `lib/shared/pool.js`：
  - `CREDIT_BALANCE_GAP = 300` 与 `balanceCurrent`（tierKey → 当前燃烧目标）；
  - `balanceTierKeyOf(route, credit)` = `kind|expiryMs|priority`：只有同渠道、同到期、
    同 priority 才互相均衡，跨渠道就算到期时间撞在一起也不混算；
  - `applyCreditBalance(items)`：按档分桶，块内任一路由余额未知就整块跳过（不猜）；
    `top.remaining - current.remaining > 300` 才换手，选中的那条挪到本桶第一个槽位，
    其余保持相对序；
  - `orderedRoutesFor`：均衡在 latch 之前算；latch 命中本池 live 路由时先播种进
    `balanceCurrent`（刚服务成功的那条本身就是当前该烧的），否则下一轮均衡会把刚服务
    的路由又换掉；latch 的 floor 扫描把均衡锚点与「当日桶 / 更早到期」同级保护；
  - `unregisterPoolRoute` 清掉指向已注销路由的均衡记忆；`poolStatusDocument` 增加
    `pool.balance`。
- `orderedRoutesFor` 新增选项 `balanceCredits: false`（关掉均衡，回纯注册序）。
- 测试 `scripts/check-pool-core.mjs` 增加 8 条 ux-v47 断言：同余额保持注册序、差 500
  换到多的一方、差 200 落在滞回带内不切回、反向差 400 切回、跨渠道不混算（bal-c 9000
  不抢 bal-trae 档首位）、差 3500 再切、开关可关、`pool.balance` 可查当前燃烧目标。
  原有「同档路由之间粘性仍生效」的 tie 路由改用独立 kind `fake-tie`，否则它会和
  trae(1800) 落进同一个均衡档（同 kind + 同 11-30 + 同 priority 1），断言位置被均衡正常
  改变后误报。

### 自检
- `check-pool-core` 39 → 47 项全过；`npm run check` 全绿（含 check-all 五条 ux-v47
  静态闸、check-imports、check-hardening、check-qoder-vault 14、check-checkin-device 12、
  check-checkin-claim 28）。
- 真机：重载后 `GET /plugins/dsh-pool/status` 的 `patch` 升至 ux-v47，`pool.balance`
  能读到当前燃烧目标。

## 内核 ux-v46：签到结果的 note 从服务端一路透到面板（2026-11-25）

### 症状
ux-v45 修了「claim 成功但余额接口读不到」会静默放过的问题，但补的 `note`
（「本次未校验到账」「余额未增加」）只存在于插件返回值里，**面板上永远看不到**：

- 一键签到：`lib/panel.js` 的 `normalizeClaim` 只从 `payload.message` 取文案，
  插件给的 `payload.note` 在归一化时就被丢掉，下游 `mergeClaim` 拿到的结果里根本没有 note。
- 单渠道手动点签到：`lib/client.js` 三处 `onCheckin` 成功分支（trae / workbuddy /
  qoder meta line）直接 `setClaim("done")`，不读 `body.note`。
- 顺带：`credited`（签到到账的额度增量）全仓库没有任何面板消费方，面板上连 "+100"
  都不显示——本轮先修 note 透出，credited 展示留作后续。

### 根因
服务端返回的签到结果是 `{ state, note, credited }`，面板归一化只认 `message`、
手动签到只认失败分支的 `message`，成功分支的 note 全链路没人接。

### 变更
- `lib/panel.js` `normalizeClaim`：`note` 改为 `payload.note ?? payload.message`，
  覆盖一键签到 sweep 和单渠道行内点击（都走 `mergeClaim`）两条路径。
- `lib/client.js` 三处 `onCheckin` 成功分支：读 `body.note` 进 note state，done
  态把它当 tooltip（hover 可见）。失败分支行为不变。
- 测试修复（`scripts/check-checkin-claim.mjs`）：场景 B 的 USAGE mock 之前按 deviceId
  给不同余额基数（旧号 2700 / 新号 2600），导致 `credited===100` 是「换号换基数」算出来的
  **假通过**，并不是 claim 真挣来的——而真实上游余额是账号级，x-device-id 不影响
  usage_summary。改成账号级有状态余额：只有 claim 成功才 `consumed 2700→2600`，
  `credited===100` 才真正证明「换号重试后到账了」。STATUS mock 也去掉了误导性的
  deviceId 分叉，统一返回 `checked_in:false`。
- 新增场景 F：9095 设备门和 9074 共用 `CHECKIN_DEVICE_GATE_CODES`，单独锁一条回归闸
  （撞 9095 → rotate 一次 → 成功）。`check-checkin-claim` 断言 23 → 28。

### 自检
- `npm run check` 全绿：check-all（含 ux-v46 三条静态闸）/ check-imports /
  check-pool-core（39）/ check-hardening / check-qoder-vault（14）/
  check-checkin-device（12）/ check-checkin-claim（28）。
- 真机：重载后 `GET /plugins/dsh-pool/status` 的 `patch` 升至 ux-v46。

## 内核 ux-v45：签到到账校验不再被余额接口故障静默绕过（2026-11-25）

### 症状

面板显示「签到成功」，但 Trae 余额接口（消费明细）偶发 500 / 超时，导致
claim 返回 code 0 之后 remainBefore / remainAfter 读不到。旧代码只在两个
余额都拿到时才比增量，读不到就直接放行 —— 「code 0 不等于真到账」的防线
被静默跳过，面板会把一次没核实到账的 claim 当成已到账。

### 修复

- `lib/providers/trae/index.js` 的 `claimDailyCheckin`：余额任一侧读不到时，
  不再静默，显式带 `note: "服务端返回成功，但余额接口读不到，本次未校验到账
  （code 0 不等于真到账）"`，`credited` 留空。
- 新增 `scripts/check-checkin-claim.mjs`：起本地 HTTP 服务器伪装 Trae 账号
  网关，喂脚本化响应，覆盖 23 项断言 —— 全链路用签到设备号（不是会话 deviceId）、
  9074/9095 设备门恰好触发一次 rotate 并落盘、code 0 但余额没涨标「余额未增加」、
  **余额读不到标「未校验到账」**（ux-v45 修复点）、已签过不重复 claim。
- 宿主包（@deepseek-ai/* 与 @earendil-works/*）在独立 node 下解析不到，
  脚本用 `module.register` 注册 resolve 钩子换成最小替身；CI 里能解析真实包
  时自动跳过替身。

## 内核 ux-v44：Trae 签到设备号与会话身份分离（2026-11-25）

排查「trae 调用不了」时顺带撞见的第二个 bug，与 ux-v43 的 UA 无关。

### 症状

同一台机器上两个 Trae 账号（trae / trae2）只有先签的那个号能到账。第二个号点签到，要么回 `9074 当前参与用户太多，请稍后再试`，要么回 `code 0` 但余额一分不涨；面板两种都显示「已领取」。

### 根因（2026-11-25 实测）

签到接口有两层门，`x-device-id` 都参与判定：

1. `checked_in` —— **账号级**：该号今天领没领；
2. `did_checked_in` —— **设备级**：这台设备今天签没签；
3. 每人每天封顶 100 —— 同号当天第二次领，换什么设备号都回 `code 0` 空转。

`9074` 看着像排队，实测是**发券资格层按设备判**：同一个 token 换成当天没签过的设备号，立刻 `code 0` 且 `+100` 到账（请求头、machineId、UA、Origin 都试过，都不是变量）。而凭据里的 `deviceId` 是**会话身份**、与私钥配对，动它就会把同机另一条链顶成 `20403`。所以不能拿会话 deviceId 去顶设备门。

### 变更

1. 新增 `lib/providers/trae/checkin-device.js`：`$DSH_HOME/.trae-checkin-devices.json` 台账（`{"<userId>":"<deviceId>"}`），`get` / `rotate`，tmp+rename 原子写 0600，坏文件当空表。
2. `lib/providers/trae/index.js`：新增 `CHECKIN_DEVICE_GATE_CODES = Set([9074, 9095])`；`checkinCredential()` 读状态用签到设备号；`claimDailyCheckin()` 先用签到号读状态 → 未签才 claim → 撞 9074/9095 就 `rotate` 换号重试一次 → 成功后比 `remain` 增量，`credited === 0` 时写 `note`「服务端返回成功但余额未增加：该账号今天已经领过了」，不再假报成功。
3. `lib/panel.js`：`candidatePaths` 为 `codearts` 补 `.codearts-accounts.json` / `.codearts-auth.json`。不补则 `slotConfigured` 恒为 `false` —— 渠道页看不到 codearts、一键签到永远跳过它。
4. `package.json` 1.0.10；新增 `scripts/check-checkin-device.mjs` 运行时闸并接进 `npm run check`。

### 自检

`npm run check` 全绿。`check-checkin-device.mjs` 12 项（真实 import + 临时台账）：导出面、首次 get 登记 fallback 并落盘、已有值不被覆盖、两账号隔离、rotate 换号/落盘/不动他人、不与已有号重复、连续 rotate 不重号、空 key 直通且不写表、坏台账当空表重建、无 tmp 残留、0600 权限。静态层 `check-all.mjs` 加 8 条闸。

真机：两号签到设备号分离（`1729384655102837` / `4180492747601067`），trae 签到 `checkedIn: true`、`+100` 到账、`remain 2126.48/4700`。

## 内核 ux-v43：直连通道换成非 undici 的 User-Agent（2026-11-25）

用户原话：*「为什么 trae 调用不了，限流是什么原因，之前都好好的」*。

### 症状

`.pool-route.log` 里 trae / trae2 从 2026-11-24T08:36Z 起是 **121 次尝试 / 121 次失败**，零成功；轮转前的 `.pool-route.log.1` 里最后一次成功是 2026-11-20T08:29Z（历史 674 次 served）。失败原文逐字一致：

```
trae upstream (http 502): We're sorry, your requests have exceeded the rate limit. Please wait and try again later.
```

池因此一路降级：deepseek-v4.1-flash 的尝试落在 workbuddy:workbuddy2（359 次）、codearts（356 次，几乎全失败）、trae2（78）、trae（76）。

### 根因（不是限流，不是号，不是 IP）

同一 token、同一 endpoint、同一 payload、同一台机器（出口 IP 恒 101.71.37.28），**只改 User-Agent**：

| UA | 结果 |
| --- | --- |
| `undici`（undici.fetch 默认值） | HTTP 200，但 SSE 首事件就是 `{"code":4011,"message":"...exceeded the rate limit..."}`，响应体 189B |
| （不发 UA） | 同样 4011 |
| `curl/8.4.0` / `Go-http-client/2.0` / `python-requests/2.31` | 同样 4011 |
| `node`（Node 内建 fetch 默认值） | 正常 SSE，9K~25K |
| `TraeIDE/3.4.2` / `dsh-camel-pool/1.0.9` | 正常 SSE |

交替 4 轮 undici/node 稳定复现。结论：**Trae 网关按 UA 把裸 HTTP 客户端认出来，回 4011 伪装成限流**；4011 与真正的鉴权失败（HTTP 401 `code:1001`）是两回事。插件自 2026-11-16 起在 net-rescue 里改用 `undici.fetch` 做直连（为了绕开宿主 env 代理），从那一刻起就带上了 `UA: undici`。

### 变更

1. `lib/shared/net-rescue.js`：新增 `DEFAULT_USER_AGENT`（默认 `"node"`，可用 `DSH_POOL_USER_AGENT` 覆盖）与 `withDefaultUserAgent(input, options)`。
2. `directFetch` 在「undici 分支 / 裸 node:https 分支」**分叉之前**就补默认 UA —— undici 不补会自己塞 `undici`，裸分支压根不发；补在分叉前两条走法才一致。
3. `rawDirectFetch` 内部对最终的 headers 再兜一次（`input` 自带的 headers 也算调用方给的）；**调用方显式给了 `User-Agent` 就绝不覆盖**。
4. `fetchRescueInfo()` 增加 `userAgent` 字段，状态端点能直接看到当前值。
5. `lib/providers/pool/index.js` 内核标记 `ux-v42` → `ux-v43`。

### 自检

`npm run check` 全绿。`check-all.mjs` 与 `check-hardening.mjs` 各加三条静态闸（`const DEFAULT_USER_AGENT =` 在位、`withDefaultUserAgent(input, raw)` 在 `directFetch` 分叉前、裸分支的 `user-agent` 兜底在位），版本契约改到 `ux-v43`。真机复验：不带 UA 直接 `directFetch` 打 Trae 网关连 3 轮全部正常出流；显式传 `User-Agent: undici` 仍 4011（证明不覆盖调用方值是生效的）。

## 内核 ux-v42：最早过期优先，粘性不许插队（2026-11-25）

用户原话：*「第一，本质调用路由是按过期时间；第二因为 codearts 当天过期，所以每天优先调用它；第三，消耗完 codearts 当天过期的 100 分后，就继续按积分过期时间来调用，比如这回 trae 过期时间分明就是比 workbuddy 早，但你不调用 trae 的模型，就是你的问题了」*。

### 症状

`.pool-route.log` 里 `deepseek-v4.1-flash` 的尝试分布极不均衡：workbuddy:workbuddy2 命中 359 次、codearts 356 次（后者几乎全是 `400 CodeArts 免费档同时只允许 3 个会话` 与 `华为侧共享 TPM 超限` 失败），而 11-30 到期的 trae / trae2 分别只有 76 / 78 次。总积分还能用，但快到期的额度在闲置，晚到期的额度在狂烧。

### 根因

排序内核 `routeRank` 本来就是 `[expiryMs, priority, index]`，方向是对的。问题在**粘性 latch 的让位条件太窄**：ux-v14 只让它给 `expiring > 0`（当日桶）的头部块让位，而 workbuddy2 的 `expiring` 是 undefined —— 于是 `latch = {"deepseek-v4.1-flash": "workbuddy:workbuddy2"}` 把它顶到 expiring 块之后、trae 之前；它一成功就 `setLatch` 自我续期，形成闭环。结果「最早过期优先」在排序层成立、在最终顺序上被粘性推翻。

### 变更（三个文件）

1. `lib/shared/pool.js`：新增 `function ranksBefore(a, b)`，只比 `routeRank` 的前两级（到期时间、priority），第三级注册序不参与判定——只在注册序上不同的两条路由才算「同一档」。
2. `lib/shared/pool.js` 的 latch 让位循环改为两级条件：
   `while (floor < at) { const head = ordered[floor]; const burnsToday = (credits.get(head.routeKey)?.expiring ?? 0) > 0; if (!burnsToday && !ranksBefore(head, ordered[at])) break; floor += 1; }`
   即头部路由要么「有当日桶」，要么「到期更早」，latch 都必须让位；两者都不满足才停在它后面。
3. `lib/providers/pool/index.js` 内核标记 `ux-v41` → `ux-v42`。

`burnExpiringFirst: false` 的旧行为（粘性压过一切）保持不变。

### 效果（对应三条要求）

- ① 路由本质按过期时间：`credits-first` 的第一级就是 `expiryMs`，粘性只能在同档内换先后；
- ② CodeArts 当天过期：`expiring > 0` 让它的 `expiryMs` 被拉近到当日 24:00，加上让位条件的第一条，它每天必然排最前；
- ③ 烧完当日 100 分后：`expiring` 归 0，CodeArts 退回自己的套餐期末，顺序回到纯「到期时间 → priority」，11-30 到期的 trae/trae2 自然排在 12-05 的 workbuddy2 之前。

### 自检

`npm run check` 全绿。`check-pool-core.mjs` 扩到 39 项，新增三条：⑤ 拆成「让位给当日桶」+「不得越过更早到期」；⑤b 同档粘性仍生效（同为 11-30 到期、priority 1 的 tie-a/tie-b）；⑤c 真实形状回归（trae 必须排在 wb2 之前，wb2 排在 wb1 之前）。`check-all.mjs` 加两条静态闸（`ranksBefore` 在位、让位条件含 `!burnsToday && !ranksBefore`），并把版本契约改到 `ux-v42`。

## 内核 ux-v41：续期成功的两种掉线通道（2026-11-24）

ux-v40 修好了「失败一次就判死」，但 `refresh_token` 是**一次性轮换**的 —— 拿到了新 token 却没落盘，下场和续期失败一样：旧的那枚已作废，之后每次续期都是 `invalid_grant`，整个 family 判死。还剩两条这种通道：

1. **槽位在等 STS 响应期间被 `invalidate()`。** `reloadFromDisk()`、`setPaused()`、`setPinned()`、`upsert()` 都会调它。`AccountSlot.refresh()` 里 `if (!stillCurrent()) return next;` 把刚拿到的新凭证直接丢掉，磁盘上留着仍然是旧 token。
   - 现在改为补落盘，但带守卫：`persisterFor(id)` 增加可选参数 `expectRefreshToken`，只有文档里该账号的 `refresh_token` 仍等于本次消费的那一枚时才写。用户刚重新登录换了新链时守卫不成立，绝不覆盖。
2. **保活失败完全静默。** `startCodeartsRefresh()` 的 `aliveTick` 是 `void store.keepAlive().catch(function () {})`，`.pool-route.log` 里连一条 stale 都没有，用户说「又掉了」时只能靠猜。
   - 现在 `startCodeartsRefresh(intervalMs, keepAliveMs, logger)` 接宿主 logger，把 `{ checked, refreshed, needsLogin }` 和每个槽位最近一次的 `lastRefreshError` 写进日志；`reportAlive()` 做同文去重，避免 5 分钟一条刷屏。
   - `lib/providers/pool/index.js` 的调用改为 `startCodeartsRefresh(undefined, undefined, ctx.logger)`。

自检：`npm run check` 全绿，新增 5 条 ux-v41 回归闸（落库守卫、轮换后补落盘、`reportAlive` 在位、logger 已接、旧空 catch 必须消失）。
## 内核 ux-v40：CodeArts 续期不再「失败一次就判死」（2026-11-24）

用户反馈原话：*「我的华为的codearts号为什么总是掉，总是要重复登录」*。

华为签发的 token 固定 2 小时有效，插件已经有一套完整的保活链路：`startCodeartsRefresh()` 每 5 分钟调 `store.keepAlive()`，`REFRESH_SKEW_MS = 18e5` 提前 30 分钟续，`STALE_RETRY_MS = 3e5` 给 stale 号留 5 分钟冷却。链路本身是对的，但三个缺陷会让它在关键时刻静默失效。

### 根因

1. **续期 POST 没有超时**。`refreshToken(cfg, prev, abort)` 的 `abort` 由调用方传，而 `CodeArtsCredentialStore.refresh()` 与 `AccountSlot.refresh()` 两处都没传。`directFetch` 的 agent 只设了 `connect.timeout`，没有整体响应超时 —— STS 接了连接却不回时，那个 promise 永远不 settle，`this._inflight` 上挂的 `.finally` 永远不跑，`_inflight` 就永久占位。之后每一轮 `ensureFresh()` 都拿到同一个挂起 promise，这个号在进程存活期间**再也不会续期**，2 小时后 token 到期。表现就是「CodeArts 又掉了」，而重启 DSH 立刻好。
2. **任何失败都把 `stale = true` 落盘**。`catch { cred.stale = true; ... persist(cred) }` 不区分「上游明确拒绝」与「链路抖动」。一次 ECONNRESET、一次超时、一次本地代理半开，就把账号判成「必须重新登录」写进磁盘，之后每轮 `keepAlive` 都跳过它 —— 用户只能手动重登。
3. **先落盘再更新内存**。`await persist(next)` 抛错会直接进 catch，而 `next`（上游已经轮换出来的新 `refresh_token`）就此丢失，磁盘上留着的是刚被作废的旧那份。`refresh_token` 一次性且有 reuse 检测，之后每次续期都是 `invalid_grant`，只能重登。

现场证据：`~/.dsh/.codearts-accounts.json.bak-1794726787427`（2026-11-14 20:00）里 `stale: true`，而它的 `refreshToken` JWT 里 `counter` 已经是 **15** —— 说明自动续期正常工作了 15 次，是第 16 次失败把号写死。

### 变更（`lib/providers/codearts/vendor/auth-CF9XHMX-.mjs`）

1. 新增 `const REFRESH_TIMEOUT_MS = 25e3;`，两处 `refresh()` 都给 `refreshToken()` 传 `AbortSignal.timeout(REFRESH_TIMEOUT_MS)` —— `_inflight` 一定会在 25 秒内被清掉。
2. 新增 `refreshFailureText(error)` 与 `isDefinitiveRefreshRejection(text)`：只有 `refresh token failed: 400/401/403` 或 `invalid_grant` / `invalid_token` / `invalid_request` / `InvalidDPoPHeader` / `use_dpop_nonce` 才判「上游明确拒绝」。
3. 两处 `catch` 改为分流：明确拒绝 → 标 `stale` 并落盘（照旧）；链路问题 → 保留凭据、不标 `stale`、只记 `lastRefreshError` 与 `_refreshFailedAt`。
4. 新增 `const REFRESH_RETRY_GAP_MS = 2e4;`，`AccountSlot.forceRefresh()` 对**非 stale** 的失败留 20 秒最短重试间隔：`refresh_token` 一次性，请求停在「已送达、响应没回来」时立刻重试就是拿废 token 撞 `invalid_grant`，会把整个 token family 判死。stale 号仍走 `_retryStale()` 的 5 分钟冷却。
5. 成功分支改为**先 `this._cred = next` 再 `persist(next)`**；写盘失败只记 `lastRefreshError` 并返回 `next`，既不丢新 token 也不回头标 `stale`。
6. `AccountSlot` 新增字段 `_refreshFailedAt` 与 `lastRefreshError`。
7. `CodeArtsAccountStore.list()` 把 `slot.lastRefreshError` 合并进账号摘要（`refreshError` 字段，仅在有值时出现）。
8. `lib/providers/codearts/index.js` 的 `codeartsAuthStatus()` 把 `refreshError` 透到 `accounts[]`（截 200 字），面板能说清「这次为什么没续上」。
9. `lib/providers/pool/index.js` 内核标记升 `ux-v40`。

### 自检

- `npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault）。
- `scripts/check-all.mjs` 追加 9 条 ux-v40 回归闸：超时常量、分类器、两处超时传入、catch 不再无条件标 stale、`_refreshFailedAt` 清空、重试间隔、`refreshError` 透出两处。
## 内核 ux-v39：Trae 多槽设备身份隔离，谁续期都不再顶掉别人（2026-11-22）

用户反馈原话：*「不管桌面端如何，反正就是能不能保证我这些路由在登录不同的两个号到插件里时间不会莫名其妙掉」*。

ux-v38 挡住了「自动 adopt 换号」，但漏了一条更隐蔽的掉线路径：**两个槽共用同一个 `deviceId`**。服务端对同一个 `DeviceID` 只保留最近一次 AuthCode 登录注册的那把公钥，实测矩阵是「特依安链 + 特依安钥 → OK；特依安链 + 桌面钥 → 20403；桌面链 + 特依安钥 → 20403；同一把钥换 deviceId → 20403」。所以 `(deviceId, 私钥)` 必须成对且唯一。

### 根因

`slotIdentity()` 旧实现里有一个「同号就复用桌面身份」的分支：本槽账号与桌面端相同时，直接返回桌面的 `deviceId` + 桌面密钥对，本意是让桌面端跟槽位共链、一起活下去。可这个槽一旦换成别的号，就变成**拿桌面的设备号给另一个账号续期** —— 两边谁先重新登录，谁就把对方判成 20403。`~/.dsh/connect-auth/trae2.json` 里 `device.deviceId` 至今仍是桌面端那把（`3119781355468217`），账号却已经是 `dd`，就是这条路径留下的现场。

更糟的是 `writeBackToDesktop()` 无条件把续期结果写回桌面 `storage.json`：独立设备的 refreshToken 被写进桌面端后，桌面端下次启动会拿它续期，而它绑的是另一个 `deviceId` —— 桌面端被投毒，槽位也保不住。

### 变更

- **`slotIdentity()` 只认本槽身份**（`lib/providers/trae/keepalive.js`）：删掉「同号复用桌面身份」分支。现在只取 `doc.device`；发现 `local.deviceId === desktop.deviceId` 就返回 `undefined`，调用方 `newDeviceId()` 造一套新的。撞车槽点一次「换号」即自愈（PKCE 登录必然生成新 `deviceId` + 新密钥对）。
- **`conflictsWithDesktop()` 抽出单一判定**（同上）：`renew` / `keyMaterial` / `status` / 池文档四处共用同一份逻辑。判不出账号归属时按撞车处理 —— 宁可停下也不乱签。
- **`keyMaterial()` 撞车拒签**（同上）：用 `doc.device` 密钥与回落桌面密钥两条分支都加撞车判定，命中则记 `deviceCollision = { deviceId, localUserId, desktopDeviceId, at }` 并返回 `undefined`。
- **`renew()` 遇撞车早退**（同上）：`code: "device-collision"`、`dead: true`、`lastAction: "device-collision"`，并置 `needsLogin`，不再发出必然 20403 的请求；`lastCollisionDeviceId` 去重，同一设备号只 warn 一次。
- **`writeBackToDesktop()` 加设备号守卫**（同上）：本槽设备号 ≠ 桌面端设备号时一律不写回，理由写明「写回会让桌面端拿到不属于它设备的 refreshToken」。这条把「续期」与「污染桌面端」彻底解耦。
- **`status()` 透出 `deviceId` / `deviceCollision`**（同上）；**池路由 `identity` 一并带出**（`lib/providers/trae/index.js`），浮层才能解释「为什么这条 Trae 需要点一次换号」。
- **池浮层「撞设备号」告警**（`lib/client.js`）：路由行在「同号」标签旁新增红标，`title` 里给设备号与可执行动作（点「换号」重登一次）。中英各补 `deviceCollision` / `deviceCollisionHint` 两键。
- **登录侧同步简化**（`lib/providers/trae/index.js`）：`slotIdentity(doc, { deviceId: desktop.deviceId })` —— 只按设备号判撞车，不再把 `userId` / `keyPair` 传进去诱导复用。
- **内核标记**：`patch` 从 `ux-v38` 升到 `ux-v39`。

### 自检

- `npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault 14 项）。新增 10 条 ux-v39 回归闸，逐环覆盖：`slotIdentity` 撞车返回 `undefined`、`conflictsWithDesktop` 存在、`keyMaterial` 记 `deviceCollision`、`renew` 的 `code: "device-collision"`、`writeBackToDesktop` 的投毒守卫、`status()` 的 `deviceCollision`、登录侧的 `slotIdentity(doc, { deviceId: desktop.deviceId })`、池路由 `identity.deviceCollision`、前端 `r.identity.deviceCollision === true` 与 `deviceCollisionHint`。
- 隔离单测（临时脚本，已删）：造假快照（userId 999、过期假 JWT、假 refreshToken）+ 真桌面快照（userId 2539239213373945），跑 `tick()` → 返回 `code: "device-collision"`、`userId` 保持 `999` 未被覆盖、`adoptBlocked` 记录正确、连跑两轮只 warn 一次。
- 现状：`trae2.json` 的 `device.deviceId` 仍是桌面端那把，所以 ux-v39 上线后 `/plugins/dsh-trae-connect/2/keepalive` 会报 `deviceCollision: true`，浮层那一行挂红标 —— **这是预期的**：对这一行点一次「换号」即彻底分离。
## 内核 ux-v38：Trae 多槽不再被自动 adopt 成同一个号（2026-11-22）

用户反馈原话：*「我 trae 桌面平常只有一个号能登，好像登了一个号，另一个号就显示不可用了，刚刚两个号又都变成同一个号了」*。

两件事分开看：**「桌面端只能登一个号」是上游限制**（`storage.json` 里只有一个 `iCubeAuthInfo://icube.cloudide` 条目，换号就是覆盖它）；**「两个号变成同一个号」是插件的 bug** —— 桌面端一换号，所有 Trae 槽位在 30 秒内被自动 adopt 统一成桌面端那个号。

### 根因

`lib/providers/trae/keepalive.js` 的 `tick()` 判出本槽 `localStale`（token 到期，或某轮读快照失败）时，无条件调 `adopt(false)`，而 `adopt()` 唯一的守卫是 `localUserId === userId && !newerThan(...)` —— **只拦同号**。本槽是小号、桌面端是主号时 `localUserId !== userId`，守卫直接放行，整份凭据（含 userId / account）被覆盖。

比这更早的一层：`login.js` 本来就有账号守卫（`handleCallback` 里 `wantedUser !== arrivedUser` 直接作废这次登录），但前端 `loginSpec` 的 trae 分支 `postJson(path, { action: "start" })` **从来没传 `expectUserId`**，`session.userIdWanted` 永远是空 —— 守卫形同不存在。浏览器记着上一个号，用户点回原号也能登完，结果是静默覆盖另一个槽。

实证：`~/.dsh/connect-auth/trae2.json` 的 `adoptedAt: 2026-11-22T08:02:09.209Z`、`adoptedFrom: ...\Trae CN\User\globalStorage\storage.json`；而 `trae2.json.adopted-main-2026-11-22T08-01-43-694Z` 备份里 `loggedInFrom: "browser-pkce"`，说明 trae2 本来是一次独立登录（虽然服务端回的 userId 与 trae 相同）。两条路由的余额逐个相同（1965.31 / 4900）。

### 变更

- **adopt 三档语义**（`lib/providers/trae/keepalive.js`）：本槽没有账号 → 放行（唯一合理的首次导入）；同号 → 交给 `newerThan` 续期；**异号 → 拒绝**，记 `adoptBlocked: { at, localUserId, desktopUserId }` 并 warn。要换号只能由人在面板里显式发起。`noteLogin()` 与成功 adopt 各自清空 `adoptBlocked`。
- **`status()` 透出账号归属**（同上）：新增 `localUserId` / `localAccount` / `desktopUserId` / `adoptBlocked` 四个字段 —— 以前 `trae` 与 `trae2` 的 `account` 都显示「特依安」，界面上没有任何字段能证明它们是同一个号。
- **池路由上报 identity**（`lib/providers/trae/index.js`）：`credits()` 的返回值加 `identity: { userId, account }`。
- **池状态文档带出 identity**（`lib/shared/pool.js`）：`extractCredits()` 认出 `doc.identity` 对象，`creditsDoc` / `quotaDoc` 两支都带出去，`poolStatusDocument()` 写到每条路由的 `identity` 字段。**判重在界面，池内核不据此做路由决策。**
- **面板透出 userId**（`lib/panel.js`）：`normalizeChannel()` 放行 `raw.userId`；`HUB_AUTH_ROUTE` GET 的每一行加 `userId` —— 前端登录要用它当 `expectUserId`，池浮层要用它判同号。
- **前端登录带 expectUserId / 新增「换号」**（`lib/client.js`）：`loginSpec(channel, options)` 接受 `options.rebind`；trae 分支默认把 `channel.userId` 作为 `expectUserId` 传过去，`rebind === true` 时才不传。Trae 槽位行多一个「换号」按钮，`addBusy` 用 `login:` / `rebind:` 两个 key 区分。
- **账号名不再是 deviceId**（同上）：trae 的 poll 以前用 `login.deviceId` 当账号名显示，现在读 `login.result.credential.account.username`（兜底 userId）—— 以前那串数字是设备 id，两行显示同一串字看起来就像「登上了同一个号」。
- **同号告警**（同上）：池浮层算出 `sameAccountKeys`（同 kind + 同 `identity.userId` 且多余一条），命中的路由行挂红标「同号」，`title` 里写明是哪几条、userId 多少；槽位行显示 `账号名 · userId 后 6 位`。中英各补 5 个 i18n 键（`sameAccount` / `sameAccountHint` / `addRebind` / `addRebindHint` / `addKeepAccount`）。
- **样式**：`.dcp-add__slot` 加 `flex-wrap: wrap`（Trae 行三个按钮，440px 浮层里挤不开）。
- **内核标记**：`patch` 从 `ux-v36` 升到 `ux-v38`（ux-v37 是上一版池浮层「添加路由」）。

### 自检

- `npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault）。新增 13 条 ux-v38 回归闸，逐环覆盖：`code: "other-account"` 换号保护、`adoptBlocked` 记录、`status()` 的 `localUserId` / `desktopUserId`、trae 路由的 `identity`、池文档的 `identity: credit?.identity`、面板的 `userId` 透出（两处）、前端 `expectUserId: wanted` 与 `rebind`、`sameAccountKeys` 与 `sameAccountHint`，外加一条 mustNotContain 防止「重新登录又不传 expectUserId」回潮。
- 实测两槽现状：`GET /plugins/dsh-trae-connect/status` 与 `/2/status` 的 `userId` 都是 `2539239213373945`、`account` 都是「特依安」，只有 `expiresAt` 与 `deviceId` 不同 —— 这就是事故现场。修完后 `adopt` 不会再让第三个槽变成这个号；已有的两个同号槽需要人在面板里对其中一个点「换号」重新登一次（旧数据无法自动分离，插件不猜用户想留哪个）。
## 内核 ux-v37：池浮层里直接添加路由，一键拉起浏览器登录（2026-11-22）

用户原话：*「我想要就是那种在这个界面可以有直接的按钮，不是那么复杂的还要到设置界面才能加，有 workbuddy 的，trae 的还有 qoder 和 codearts 的，还有第三方 api 导入的，点一下对应路由下的『添加路由』的按钮，就会自动跳转到浏览器的登录界面……登录之后一次性就自动导入到积分池的路由里了」*。

结论：**纯前端改动**。四家的登录端点本来就注册在每种 kind 的 `statusPath` 隔壁（workbuddy 的 `/login/start` + `/poll`、trae 的 `/login`、codearts 的 `/codearts-oauth`），前端直接打即可 —— 不新增宿主路由，所以不需要重启 DSH 就上线。

### 变更

- 池浮层「渠道路由」区标题栏右侧加「＋ 添加路由」按钮，展开后按平台分五张卡：WorkBuddy / Trae / CodeArts / Qoder / 第三方 API。
- 数据源是 `/plugins/dsh-connect/auth`（注册表 + 凭据状态的唯一真相），**不自己猜有哪些槽位**。哪些槽位现在能登录，就看它有没有出现在池路由里 —— 池路由 = 活 runtime = 登录路由存在。
- 已登录的槽位点「重新登录」，未登录的点「登录」；Qoder 没有浏览器登录，只能粘 `pt-` PAT 或从桌面 App 导入会话，卡片如实这么写；新建槽位回 `restartRequired: true` 并在界面提示重启。
- 第三方 API 复用 ux-v36 的 `kind: "custom"`（渠道 ID / 上游地址 / 请求路径 / 模型清单 / API Key 五个输入）。
- 中英各补 38 个 `add*` 文案键；新增 15 条 `.dcp-add*` 样式。

### 自检

- `npm run check` 全绿。实测四条登录路由：`POST /plugins/dsh-workbuddy-connect/1/login/start` 与 `/2/...` 都回 200 带 authUrl；`GET /plugins/dsh-trae-connect/login` 与 `/2/login` 都 200；`GET /plugins/dsh-pool/codearts-oauth` 200；qoder 走 PAT。
- `workbuddy3` 在注册表里但进程无 runtime（`/3/login/start` 回 405、`/3/status` 回 404），因此它不会出现在「添加路由」的可登录列表里 —— 与「新槽位必须重启」的结论一致。
## 内核 ux-v36：面板直接添加任意 OpenAI 兼容路由（2026-11-21）

用户提问原话：*「假如别人下载我这个插件之后，能在插件界面直接添加不同路由渠道吗，不能的话请你添加入口，我这暂时只支持 trae，workbuddy，qoder，codearts，阿里云百炼代金券，或者别的 api 路由」*。

结论：能加**同厂商多实例**（`workbuddy2` / `trae2` / `qoder3`），但**加不了任意 API 路由**——`CHANNEL_KINDS` 是闭集、`channelOf()` 对未知 kind 返回 `undefined`（于是 `allChannels()` 把它滤掉、面板连行都不显示）。本轮补的正是这条缺口，新增第 5 种 kind：`custom`。

### 变更

- **注册表**（`lib/channel-registry.js`）：`CHANNEL_KINDS` 增 `custom: { multi: true }`（故意不给 `idPattern`，id 只受 `ID_PATTERN` 约束）；新增 `normalizeCustomBaseUrl` / `normalizeCustomApiPath` / `normalizeCustomModels` / `normalizeCustomKeyHint` 四个归一化助手，`normalizeEntry` 对 custom 强制要求合法 `baseUrl`（缺则整条丢弃）并把四个字段放行——否则读回即丢；`channelOf()` 增 custom 支，输出 `localOnly: true`、空 `statusPath`/`checkinPath`、`credentialHint: connect-auth/<id>.key`；本地 `resolveDshHome()` 改成 export，让 provider 侧与面板侧用同一处路径推导。
- **面板**（`lib/panel.js`）：`authTargets()` 增 custom 支（密钥落 `connect-auth/<id>.key`）；`KIND_ADAPTERS` 显式登记 custom（不登记会借到 workbuddy 适配器去 POST 不存在的签到路由）；新增 `probeCustomChannel()` 本地合成状态（`signed-in` / `signed-out`，account 显示 `自定义 · <host>`），`probeChannel()` 首行短路——必须在 `fetchRoute` 之前，否则会请求空 `statusPath` 打到自己；`create` 分支校 `baseUrl`（400 `bad-base-url`）与 `models`（400 `empty-models`）并落四个自定义字段；凭据写入增 custom 分支，**放在 `pt-` 校验之前**，不做形状校验；`claimOne()` 对 custom 直接返回 `unsupported`（自定义路由没有签到）。
- **池路由**（新增 `lib/providers/pool/custom-routes.js`）：`createCustomRoute()` 把一条注册表条目变成池路由（`key`/`providerId`/`channelId` 都是条目 id、`chatUrl() = baseUrl + apiPath`、`token()` 走三级读取、`models()` 按条目里的 id 列表原样输出、`hidden()` 接 `disabledChannels`/`disabledModels`）；`registerCustomRoutes()` 在 `start()` 里逐条试读 key，读不到就跳过并 warn；`refreshCustomModels()` 实现面板的「更新模型」（GET `<baseUrl>/models` → `normalizeCustomModels` → 写回注册表，幂等不重复写盘）。**刻意不声明 `credits()`**：上游没有余额接口时不编假 0。
- **白名单旁路**（`lib/shared/pool.js`）：`mergedModelGroups()` 的丢弃点原本是 `if (!c) continue;`，会让自定义模型**全部静默消失**（自定义 id 当然不在 `CURATED_MODELS` 里）。改成：本组含 `kind: "custom"` 的候选时补一条合成 curated 条目（`tier: 5`、`index: group.order`、`synthetic: true`）并继续——比较器会读 `pa.c.tier`，没有合成条目会抛；**不改写 `group.poolId`**（改写会让请求打到不存在的模型名）。
- **挂载**（`lib/providers/pool/index.js`）：`start()` 里七牛之后、`createPoolAdapter` 之前调用 `registerCustomRoutes()`，release 推进 `disposers` 随热重载回收；整段包 try/catch —— 自定义路由出错不连累内置渠道。
- **刷新模型**（`lib/index.js`）：`refreshChannel()` 在「暂不支持更新」兜底之前加 custom 支，转调 `refreshCustomModels()`。
- **前端**（`lib/client.js`）：添加表单的类型下拉加第 4 项；custom 时展开「上游地址 / 请求路径 / 模型清单」三输入 + 一行说明；提交按钮的禁用条件抽成 `customFormBlocked`（custom 必须填 `baseUrl` 与 `models`）；中英各补 9 个 i18n 键。
- **内核标记**：`patch` 从 `ux-v33` 升到 `ux-v36`。

### 自检

- `npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault），含本轮新增的 12 条 ux-v36 回归闸：注册表认 custom、baseUrl 归一化在位、缺 baseUrl 丢弃、`channelOf` 有 custom 支、探活走本地合成、`createCustomRoute` 在位、`refreshCustomModels` 在位、`start()` 真调用装载、release 回收、白名单旁路与合成 curated 条目——少任何一环都表现为「表单能填、模型不出现」。
- 端到端冒烟（临时 `DSH_HOME` + 手写注册表，跑完即删）：`chatUrl` / `token` / `models` 全部符合预期；**白名单旁路实证**——`gpt-4o-mini`、`deepseek-chat` 这两个不在 `CURATED_MODELS` 的 id 都出现在了 `mergedModelGroups()` 里，`orderedRoutesFor('gpt-4o-mini')` 能选到这条路由，`release()` 后分组干净消失。
- 「更新模型」用本地假上游验证：无 key → 提示先粘贴；有 key → `added: ["local-b", "local-c"], count: 3` 并真写回注册表；再点一次 `added: []`（幂等不重复写盘）；错 key → `上游 ... 回 HTTP 401（该线路可能没有 /models，模型清单可以手填）`。
- 隐藏链路验证：`disabledChannels: ["local"]` → 分组为 `[]`；`disabledModels: ["local/local-b"]` → `hidden()` 返回 `["local-b"]`、分组只剩 `local-a` / `local-c`。
- 仍无真机渲染截图：面板表单的实际观感需在本机 DSH 里看一眼。

## 内核 ux-v35：签到补领到账修正（2026-11-21）

修「点了签到却不到账」：Qoder 活动窗口未到（每日约 10:00 才放签到福利）时，旧逻辑把 `showCampaign=true` 误判成 `done`，面板显示已签却不加分；Trae 上游偶发「参与用户太多」失败后没有重试。本版只动面板调度与 Qoder provider 判定，池内核状态机 `lib/shared/pool.js` 仍未改动。

### 变更

- **判定**：Qoder `claimCampaign()` 仅在 `claimedToday` 时返回 `already-claimed`；无可领奖励且窗口未到时返回 `pending` + `retryAt`（当天 10:05 或未来 CLAIM_BENEFIT 活动开始 +1 分钟），不再假报成功。面板 `checkinOf()` 同样只认 `claimedToday` 为 `done`，`showCampaign` 但不可领改为「待补领」提示。
- **补领队列**：`lib/panel.js` 新增持久化队列 `.dsh-checkin-retry.json`（仅 qoder / trae，原子写、0600、保留 7 天），记录当天成功 / 待重试状态。
- **后台扫描**：`registerPanel()` 内启动 15s 首次 + 20min 周期扫描，尊重 `autoCheckin` 与 `disabledChannels`，对到期队列 POST 各自 `checkinPath` 重试；Trae 失败 20min 后重试，Qoder 到点后重试；面板卸载时清理定时器。
- **端口兜底**：后台 sweep 无 req 上下文，原 `loopbackBaseFallback()` 只读 env、缺 `DSH_PORT` 时写死 3079 会打空；改为记录最近一次真实请求解析出的回环基址 `lastKnownBase`（由 `fanoutBaseOf(req)` 喂入），后台任务复用与 GUI 一致的正确端口。进一步抽出 `loopbackBaseStrict()`：没有任何可靠端口来源（面板尚未轮询、env 也缺失）时返回 null，sweep 直接跳过本轮，不再把 `fetch failed` 写进补领队列、浪费真正的重试机会。
- **归一化**：`normalizeClaim()` 把 `pending/retryable` 映射成 `unsupported` + 说明文案，一键签到不再把「窗口未开」算成失败。

### 自检

- `node --check lib/panel.js lib/providers/qoder/index.js` 通过；`npm run check` 全绿。
- 热重载后 `GET /plugins/dsh-qoder-connect/1/status` 的 checkin 带 `retryable/retryAt`；到点后台 sweep 自动补领，积分到账。

## 内核 ux-v34：用量记账口径修正（2026-11-21）

修用量页「累计积分消耗」虚高（实测显示 11 万+，真实消费约几百）。纯记账口径修正，池内核状态机 `lib/shared/pool.js` 仍未改动。

### 变更

- **根因**：`lib/shared/usage.js` 的 `noteCreditObservation()` 把每次余额下降都记成消耗。CodeArts 余额口径 `usageTotalPackageCredit.package_credit_remain` 含赠送包与当日到期包，套餐周期重置 / 赠包过期会被 20s 高频采样拆成无数小于 `MAX_CREDIT_DELTA`（10000）的小下降，绕过单次护栏后被不断累加（零请求日也记 1.5 万～3.5 万）。
- **治本**：CodeArts（routeKey `codearts` / meta.kind `codearts`）不再按余额差记账，只认上游 usage 事件直接上报的 `directCredits`；其余渠道余额差推算保持不变。
- **一次性账本迁移**：`ensureLoaded()` 里把 codearts 每天 platform.credits 收敛到 directCredits，`meta.__usageV2Migrated` 幂等标记，抹掉历史虚高而不动 token / 请求数 / 其它平台。
- **面板**：zh/en `usageNote` 改成自解释文案；累计消耗远超当前额度时，用量页顶部挂醒目提示，说明含非消费性余额变动、仅供参考。

### 自检

- `npm run check`、`node --check` 均通过；热重载后 `GET /plugins/dsh-connect/usage` 累计 credits 回落，`/plugins/dsh-pool/status` patch 保持兼容。

## 内核 ux-v33：面板显示优化（2026-11-20）

只改 `lib/client.js`（纯展示层），池内核、路由、调度一行未动。

### 变更

- **`unlimitedQuota` 文案泄漏**：`unlimitedQuota: '不限额'` 只存在于 WorkBuddy
  卡片的文案表里，积分池面板自己的 zh/en 表没有这个 key，`safeT` 查不到就原样
  返回，七牛行绿标上印着 `unlimitedQuota`。在面板自己的两张表里各补一行。
- **概览路由行**：数字拼总额（「余 1,838 / 2,000」，有总额时）；进度条改按本路由
  余/总额算，总额未知时退回按最大路由相对算；七牛行「余 —」改成「不限额」。
- **用量页百分比**：旧文案把「占总请求比」跟在 fail 后写成 `(94%)`，Trae
  12 请求全失败也显示 `(1%)`。改成成功率 + 明确标注的占比，fail>0 标红。
- **用量页零活动平台**：默认折叠（Gemini Pro 历史残留行、Qoder、七牛等），
  底部「显示空闲平台 (N)」按钮可展开。
- **趋势图**：图下补起止日期一行。
- **套餐明细聚合**：同渠道同名套餐按 (route, packageName) 合并，余额/总额求和、
  行上挂 ×N、到期取最早；标题与「展开全部」计数改成组数。

### 自检

- `npm run check` 全绿，含新增静态断言；`node --check` 过 `lib/client.js`。
- 仍无真机联调：面板实际渲染需在本机 DSH 里看截图确认。


## 内核 ux-v32：DeepSeek 第三轮审计——七牛两处 P1 + 归一化 P0 残留（2026-11-20）

### 变更

- **P0 残留：归一化展开进 try**（`lib/shared/pool.js`）：`[...models]` 与
  `route.models()` 调用包进同一个 try。ux-v31 只兜住了调用，迭代器中途抛错 /
  立即抛错 / `Symbol.iterator` 的 getter 抛错三种都照样打穿 status。
- **P1-1：顶部总额不再和七牛行自相矛盾**（`lib/client.js`）：`emptyCredits`
  加 `hasSynthetic` 旁路；只剩 synthetic 路由且总额为 0 时顶部显示「不限额」
  而不是「不可用 / 探测中」。旧逻辑是 ux-v29 就有的，ux-v31 把七牛行放进首屏
  后才第一次被用户看见。
- **P1-2：七牛有 key 才注册**（`lib/providers/pool/index.js` / `routes-builtin.js`）：
  注册从 `apply()` 同步段移到 `start()` 里，先读一次 key，空或抛错都跳过，
  配好后重启 DSH；release 进 `disposers` 随热重载回收。纵深防御：
  `qiniuRoute().credits()` 先 `await readKey()`，没 key 就抛错，
  `refreshOneRoute` 记 error + signedOut（旧数据可保留时记 stale + error）。
- **无路由文案**（`lib/client.js`）：`routesSecEmpty` 一条路由都没有时显示
  「暂无路由」而不是永远「加载中」（中英双语文案 `noRoutes`）。
- **文档补齐**：`docs/` 补写 ux-v30 报告（当时只写了 CHANGELOG），本轮新增
  ux-v32 报告；四份报告齐了。

### 自检

- `npm run check` 全绿，含新增断言：归一化展开在 try 里、synthetic 旁路在位、
  `noRoutes` 文案在位、七牛注册有 key 门、credits() 没 key 抛错；
  `check-pool-core` 新增「抛错的迭代器不打挂整池」三项运行时断言（中途抛 /
  getter 抛 / 立即抛，诊断均记 0 条）。
- 仍无真机联调：需挂真实 Trae 号跑一轮 402/429 切换确认；七牛有/无 key 两种
  机器也需各跑一轮启动，确认路由出现与不出现都符合预期。

### 已知未决

- `dfmodel` 仍是死 alias，目标 id 不在白名单里；`hiddenModelCount` 进了 status
  但面板仍不展示（诊断字段，可接受）。


## 内核 ux-v31：DeepSeek 第二轮审计——P0 回归 + 活路由看不见补齐（2026-11-20）

### 变更

- **P0：脏路由不再打挂整池**（`lib/shared/pool.js`）：`models()` 返回值先归一化
  成数组再算诊断与分组（数组原样、可迭代展开、字符串与普通对象当空）。ux-v30
  在 `try/catch` 之外裸调 `models.filter()`，一条路由回 `Set` / 字符串就
  `TypeError`，打穿 `mergedModelGroups()` 与 `poolStatusDocument()`（status 500、
  面板全空）。`rawModelCount` 改成归一化后的长度（`Set` 没有 `length`）。
- **七牛首屏可见**（`lib/client.js`）：折叠谓词补 `syntheticBalance === true`；
  行上挂「不限额」标签（`unlimitedQuota`，已有文案）。`priority: -1`、每天 00:00
  重置、最该优先烧的那条路由此前因 `remaining` 为 `undefined` 被折叠掉。
- **账号区死锁**（`lib/client.js`）：「全部套餐」按钮条件去掉 `positiveCount > 0`。
  所有套餐归零时旧条件让按钮消失，用户切不回全量，只能等余额回来。
- **Trae 只在凭据真变时清熔断**（`lib/providers/trae/index.js`）：凭据是
  `keepalive.tick()` 返回 `renewed` / `adopted`，或 token 指纹（内存内哈希，
  不存 token、不记日志）变了，才调 `clearBreakers`。同条 token 每 30 秒巡检
  不再清 auth 冷却。未采用审计的「只看 userId」方案：同一账号续期/重登时
  userId 不变，那样会把 ux-v29 修的问题带回来。
- **`hiddenModelCount` 透出**（`lib/shared/pool.js` / `README.md`）：status 路由
  条目补上该字段，不再是只写不读的死字段。

### 自检

- `npm run check` 全绿，含新增断言：归一化在位、hidden 透出、synthetic 放行、
  账号按钮条件、tick 结果判据；`check-pool-core` 新增「非数组 `models()` 不抛
  且诊断条数合理（Set 展开 1 条、字符串/对象当空）」「`droppedModels` 上限 8 条」
  「`hiddenModelCount` 计入被 `hidden()` 滤掉的模型」三项运行时断言。
- 仍无真机联调：需挂真实 Trae 号跑一轮 402/429 切换确认。

### 已知未决

- v27/v28 仍无 CHANGELOG 条目（不补编）；`dfmodel` 仍是死 alias，目标 id 不在
  白名单里，Qoder 的 `dfmodel` 仍被静默滤掉——没有证据证明它就是 v4.1 那档，
  猜映射比留着更糟。


## 内核 ux-v30：DeepSeek 审计四补丁（2026-11-20）

本条是 DeepSeek V4.1 Flash 对 ux-v29 的逐行审计后打的补丁，四条问题经本机
逐项核对全部属实，另加它指出的一处误导性别名。

### 变更

- **折叠按钮进去出不来**（`lib/client.js`）：`hiddenRouteCount` 改成与
  `showAllRoutes` 无关的常量（`routes.length - filteredRoutes.length`）。此前
  展开后它变 0，按钮直接消失，只能刷新面板。
- **`route.models()` 调 3 次变 1 次**（`lib/shared/pool.js`）：主循环那次的结果
  存进 `diagRawIds`，诊断段复用，不再另调两次；`hiddenMatcher` 也只算一遍。
  注释曾写着“不重复调”，代码正好相反，一并改掉。
- **注销清诊断**（`lib/shared/pool.js`）：`unregisterPoolRoute()` 补
  `routeDiagnostics.delete(key)`，长跑不再留幽灵条目。
- **死代码收尾**（`lib/client.js` / `lib/providers/gemini/oauth.js`）：删掉
  `.dcp-gq-grid` / `.dcp-gq-box` 两条 CSS；两处 Gemini 登录报错不再指向已删的
  `scripts/gemini-oauth-login.mjs`，改成说明 Gemini 已于 ux-v22 移出、如需恢复
  先重新注册路由。
- **误导性别名**（`lib/shared/pool.js`）：删掉 `ID_ALIASES` 里
  `deepseek-v4-flash-official → deepseek-v4-flash` 这一行。`deepseek-v4-flash`
  本身不在白名单里，任何直接请求它都会 402；official id 本身已在白名单，
  靠 `curatedKeyOf` 从 candidate.id 就能进库，alias 纯属多余。行为无变化，
  只是不再把两个 id 混成一组。
  - 另注：`dfmodel → deepseek-v4-flash` 这条 alias 仍指向同一个不在白名单的
    目标，Qoder 的 `dfmodel` 目前在池里仍是被滤掉的状态；没敢直接把它改指
    `deepseek-v4.1-flash`，因为没有证据证明 Qoder 的 DeepSeek-Flash 就是
    v4.1 那档，猜映射比留着更糟，留待有实测再定。

### 自检

- `npm run check` 全绿，含新增断言：折叠计数恒定、注销清诊断、Gemini CSS 与
  旧提示已删、误导性别名已删；`check-pool-core` 新增「每路由只调一次
  `models()`」「注销后诊断无幽灵条目」两项运行时断言。
- 仍无真机联调：12s 探测、清熔断、trae2 目录与本次四补丁都只过了静态断言与
  `npm run check`，需挂真实 Trae 号跑一轮 402/429 切换确认。


## 内核 ux-v29：Trae 路由掉线根因修复 + 面板降噪 + Gemini 死代码清理（2026-11-20）

> 注：代码里的 `patch` 在 ux-v26 之后已升到 ux-v28，但 CHANGELOG 没有 v27/v28 的
> 条目（文档漂移）。本条只写 v29 实际改动，不补编 v27/v28 的内容。

### 变更

- **Trae 兜底 id 进白名单**（`lib/shared/pool.js`）：`CURATED_MODELS` 23 → 26 条，
  新增 `deepseek-v4-flash-official` / `deepseek-v4-pro-official` / `minimax-m3`。
  根因：Trae SOLO 兜底名单 / 快照里的这三个真实 id 不在白名单里，产品误判成 solo
  或快照缺失时它们会被 `mergedModelGroups()` 静默过滤，表现为「Trae 路由莫名其妙掉了」。
- **路由掉线可诊断**（`lib/shared/pool.js`）：新增 `routeModelDiagnostics()`，
  `pool.status` 每条路由透出 `modelCount` / `rawModelCount` / `droppedModels`（最多 8 个）。
  排查口径见 README「路由掉了怎么查（ux-v29）」。
- **Trae 首字节探测放宽**（`lib/providers/pool/index.js`）：多路由时 Trae 由 6s 放到 12s，
  其余路由仍 6s，单路由仍 45s。一次 agent 槽位冷启动慢不再记 60s transport 熔断。
- **登录/续期成功清熔断**（`lib/providers/trae/index.js`）：浏览器登录落盘后与每轮巡检
  `store.resolve()` 成功后各调一次 `clearBreakers(instanceId)`——此前一次 auth 失败记的
  10 分钟冷却会让刚登好的号继续「掉线」10 分钟。
- **trae2 目录修复**（`lib/index.js`）：trae2 不再读 `trae-cn/models-<id>.json`（导出脚本
  只写 `trae-cn/models.json`，旧路径永远不存在，trae2 只能读 5 条兜底模型）。同产品目录
  共用，账号靠各槽自己的 `credentialFile` 区分。
- **面板降噪**（`lib/client.js`）：删掉 Gemini 死代码（`geminiQuotaSec` / `gqBucket` /
  18 条 `geminiQuota*` 文案——`doc.geminiQuota` 自 ux-v22 起已不再下发，整块恒为 null）；
  路由默认只显示有余额 / 报错 / 过期 / 熔断的，其余折叠到「显示全部路由」；套餐明细
  `hideZero` 默认开（0 余额套餐默认折叠）。第一屏路由行从 9-10 行压到 3-5 行。
- **瘦身发布包**（`package.json` / `scripts/`）：删掉 25 个一次性 `probe-*.mjs`、
  `verify-gemini-429*.mjs`、`gemini-oauth-login.mjs`（其中多份 probe 脚本还硬编码了
  `$DSH_HOME/gemini-oauth.json` 绝对路径）；`package.json` 的 `files` 显式排除
  `probe-*` / `verify-gemini-*` / `gemini-oauth-login.mjs`，以后再加 probe 脚本也不会
  跟着发版。`lib/providers/gemini/**` 本体保留（`verify-uxv10.mjs` 仍在用它做回归）。
- **版本与文档统一**：`package.json` 1.0.2 → 1.0.3，`patch` ux-v28 → ux-v29；
  README 里 `routes=10` / `models=29` / 含 Gemini 6 个等已过期数字全部改成以
  `GET /plugins/dsh-pool/status` 实测为准，备份路径里的用户名绝对路径已删。

### 影响面

- 池模型库 23 → 26 条（只加了 Trae 已有的三个真实 id，不改任何已有模型的路由与排序）。
- 面板第一屏变短；想看全量路由点「显示全部路由」，想看 0 余额套餐点「全部套餐」。
- Trae 冷启动慢、重新登录后 10 分钟内仍掉线、trae2 只有 5 个模型这三类症状应消失；
  若仍出现，先看状态文档的 `droppedModels` / `pool.broken` 再报问题。
- `npm pack` 不再含 probe 脚本；本地调试 probe 脚本需自行从 git 历史取回。

### 自检

- `npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening /
  check-qoder-vault），含新增断言：Trae 兜底 id 进库、诊断字段在位、Trae 探测 12s、
  登录清熔断、trae2 无旧目录路径、客户端无 `geminiQuotaSec`、路由折叠开关在位。
- 云端无真实凭据，无法做 DSH 真机联调：见 `docs/OPTIMIZATION-REPORT-ux-v29.md`。


## 内核 ux-v22：Gemini 整组移出驼峰池（2026-11-20）

### 变更

- **Gemini 路由摘接线**（`lib/providers/pool/index.js`）：删掉 gemini 模块的 9 个符号与
  `quota.js` 两个函数的 import、`POOL_GEMINI_OAUTH_PATH` 常量、`registerPoolRoute(geminiRoute(...))`
  与 `startGeminiModelRefresh(...)`、`ctx.effect` 里的两条清理、转发体里 `kind === "gemini"`
  的字段删除分支、`POST /plugins/dsh-pool/status` 的本机额度同步桥（`writeGeminiQuota`）、
  `doc.geminiQuota` / `doc.geminiAuth` 两个状态字段，以及整段 `/plugins/dsh-pool/gemini-oauth`
  路由（原 start/submit/cancel/status 四动作）。`patch` 由 `ux-v21` 升到 `ux-v22`。
- **模型白名单**（`lib/shared/pool.js`）：`CURATED_MODELS` 移除 6 条 gemini 条目
  （gemini-4-argon / gemini-3.1-pro-preview / gemini-3.8-flash / gemini-3.5-flash-lite /
  gemini-3.5-pro / gemini-3.1-pro-high），`GEMINI_STRENGTH` 强度表与其在 `strengthOf()`
  里的固定值分支一并删除。白名单 29 → 23 条。
- **隐藏钩子**（`lib/index.js`）：删除 `import * as gemini`，`HOOKED_PROVIDERS` 由
  `[[workbuddy], [trae], [qoder], ["codearts", codearts], ["gemini", gemini]]` 收敛为
  只多带 codearts；面板的 `disabledModels` / `pickerHidden` 规则不再派发给 gemini。
- `lib/providers/gemini/**` 与 `scripts/gemini-oauth-login.mjs` 文件本身保留（历史快照与
  离线脚本仍在用），只是不再被注册进池。

### 影响面

- 池里不再有 gemini 候选：`GET /plugins/dsh-pool/status` 的 `models` 由 29 → 23，
  响应里不再出现 `geminiQuota` / `geminiAuth`；`GET /plugins/dsh-connect/models` 不再列出
  任何 gemini model id。面板 UI 无需改动 —— `doc.geminiQuota` 缺失时 `lib/client.js` 的
  `gq` 为 null，整块不渲染。
- 若以后要把 Gemini 加回来：反向恢复上述四处接线即可，`providers/gemini` 模块的导出面未动。

### 自检

- `scripts/check-all.mjs` 的 `["gemini", gemini]` 断言改为 5 条反向断言：
  HOOKED_PROVIDERS 不含 gemini、`lib/index.js` 不 import gemini 模块、
  `lib/providers/pool/index.js` 不含 `geminiRoute(` 与 `gemini-oauth`、
  `lib/shared/pool.js` 不含 `gemini-4-argon`；`patch` 断言同步升到 `ux-v22`。
- `npm run check` 全绿（check-all / check-imports / check-pool-core / check-hardening /
  check-qoder-vault）。

## 内核 ux-v23～v26：Trae 自续期 / 自登录 / 面板入口（2026-11-20）

### 变更

- **`lib/providers/trae/vault.js`（新建）**：把 `scripts/trae-vault.mjs` 的 dGMF 加密内核
  （AES-128-CBC + SHA-512 掩码表、`seal` / `unseal`、`HDR`、`MAGIC`）原样搬进插件进程，
  并加 `readDesktopSession(appDir)`（一次解出登录态 + 设备密钥对 + machineId）与
  `writeCredentialFile(path, doc)`（tmp + rename 原子替换、0600）。插件从此不再要求用户手工
  跑 `export-trae-plain.mjs` 才能读到桌面端登录态。
- **`lib/providers/trae/keepalive.js`（新建）**：Trae 的续期器。`exchangeRefreshToken()` 逐字
  复刻桌面端 `exchangeTokenByRefreshToken`（`POST /trae/api/v3/oauth/ExchangeToken`，body
  `{ClientID, ClientSecret:"", RefreshToken, DeviceInfo, DeviceProof, IDEVersion}`，头只有
  `x-cloudide-token`）；三个必踩坑写进文件头：DeviceProof 键首字母大写、签名串用 `\n` 分隔、
  `DevicePublicKey` 必须是**登录时那把**。`adopt()` 从桌面端 storage.json 搬整份快照
  （`adoptedFrom`/`adoptedAt` 落盘），`renew()` 做一次性令牌的「换到即落盘」，
  `writeBackToDesktop()` 把新链回写桌面端（先备份 `storage.json.bak-<ts>`、校验键集不变、
  保持 4 空格缩进、桌面端更新则拒写）。单飞 + 失效冷却 + `needsLogin` 置位。
- **`lib/providers/trae/login.js`（新建）**：浏览器授权码登录。`createPkce()` + `createDeviceKeyPair()`
  （P-256）+ `buildLoginUrl()`（字段与 `main.js` 的 `Vhe.buildLoginUrl` 对齐）+ 回环回调服务
  （`127.0.0.1:0/authorize`，GET/POST/OPTIONS 全收，TTL 10 分钟）+ `exchangeAuthCode()` +
  `fetchUserInfo()`；`submit()` 供反代/换 host 时手动投递。`account.username` 取
  **`info.ScreenName`** —— `GetUserInfo` 的 Result 里没有 `Username` 字段，取错会让快照里
  的账号名恒为 `undefined`、面板上「是谁登的」整格消失。
- **`lib/providers/trae/index.js`**：新增 `traeKeepaliveAction` / `traeLoginAction` 与三条派生
  路由（`/keepalive`、`/login` 由 `statusRoute` 把结尾换掉得到，多实例序号自动跟随）；
  `traeRouteHandler` 改为把解析后的 body 传给 handle（POST 上限 64 KiB，超限 413、非法 JSON 400）；
  `apply()` 里创建 keepalive / login 实例并塞进 deps，`refresh()` 开头先 `keepalive.tick()`
  （顺序不能反：`store.resolve()` 遇过期直接抛）。
- **登录 host 修正**：`/authorization` 只挂在 `https://www.trae.cn`（打 `api.trae.cn` 回 404，
  body 是 `<center>TLB</center>`），ExchangeToken 仍走 `https://api.trae.cn`。新增常量 `LOGIN_BASE`。
- **面板入口**（`lib/client.js`）：渠道中心每个 `kind === "trae"` 的行头新增「续期」「登录」两个
  按钮（`onTraeKeepalive` / `onTraeLogin`，路径按 `row.id.slice(4)` 派生槽位序号），结果就地显示在
  该行下方；两套文案各补 `traeRenew*` / `traeLogin*` / `traeNeedsLogin`。
- `patch`：`ux-v22` → `ux-v23` → `ux-v24` → `ux-v25` → **`ux-v26`**。

### 影响面

- Trae 槽位此前**完全没有自续期路径**（`providers/trae` 的 6 处 `refresh` 全是模型目录/倍率，
  凭据只按 JWT exp 判过期，过期就抛）。现在两个槽位各自独立：`trae` 与 `trae2` 分别绑定自己的
  `connect-auth/trae*.json`、自己的 deviceId 与密钥对，巡检不再互相覆盖（自动 adopt 只在
  「本槽自己已过期或没有快照」时触发，避免每 30 秒把所有槽位统一成桌面端当前号）。
- 实测：四条历史 refresh token 全被判 `20101 refresh token is invalid`，只能靠浏览器登录造新链；
  登录后 `POST /keepalive {action:"renew"}` 首次成功（`renewed:true`），并正确回写桌面端
  storage.json（10188 B / 29 键 / 4 空格缩进不变，另存 `.bak-<ts>`）。
- 其余渠道（workbuddy / qoder / codearts）与池路由、额度账本一行未动。

### 自检

- `scripts/check-all.mjs` 的 `patch` 断言同步升到 `ux-v26`；`npm run check` 五套全绿
  （check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault 14 项）。
- `node --check` 过 `index.js` / `keepalive.js` / `login.js` / `vault.js` / `client.js`。
## 客户端 UI 升级（覆盖 dsh-camel-pool-v1.0.2-ui-upgraded.zip，2026-11-16）

### 变更

- `lib/client.js`：UI 文案与布局升级，纯客户端改动，`+446 / -328` 行，集中在第 5 个
  独立 IIFE `poolCreditsClient`（`CONTRIBUTIONS` 契约不变，classic script 无顶层
  `import`/`export`）。
- 面板标题 `驼峰积分池 · 剩余额度` → `驼峰积分池`；页脚 `内核标记 {patch}` → `内核 {patch}`；
  `刷新额度` → `刷新`；`{count} 个模型` → `{count} 模型`。
- 新增缩写文案：`caShort`（CodeArts）、`expiryMore`（`+{count} 项`）、
  `autoCheckinShort`、`costFirstShort`、`voucherFirstShort`、`poolEnabledShort`、
  `showRoutesShort`；新增 `EXPIRY_PREVIEW_COUNT = 2` 控制到期项预览条数。
- 新增 0 余额过滤开关：`hideZero` / `showZero`（`仅看可用 ({count})` / `全部套餐 ({count})`）。
- `polish-preview.png` 同步替换为发行版内新图（该文件被 `.gitignore:12` 忽略，不入库）。

### 影响面

- 仅 UI：`POOL_STATUS_PATH` 仍是 `/plugins/dsh-pool/status`，内核 `patch` 仍为 `ux-v21`，
  路由、额度、账本、渠道注册逻辑一行未动；其余 97 个文件与 `dsh-camel-pool-v1.0.2-improved.zip`
  逐字节一致。
- 自检：`npm run check` 全绿（`check-all: 全部通过` / `check-imports` 53 个导出名全先导入后使用）。

## 维护：记忆插件换成 hy4flash + 思考强度 medium（2026-11-16）

### 现象

- daemon 的 `HINDSIGHT_API_*_LLM_MODEL` 想改成 `hy4flash`，池却回 402
  `pool_exhausted`「积分池里没有可用于 hy4flash 的路由」——`/v1/models` 里只有
  `hy4flash-free` 与 `hy4std`；同时 `reasoning_effort: "medium"` 被静默改写成 `high`。

### 根因

- `hy4flash` 与 `hy4flash-free` 的上游 `name` 都是 `Hy4 flash`，`normName` 归一后同是
  `hy4flash`。`mergedModelGroups` 的第三把 key（`"name:" + normName(...)`）把后来的
  `hy4flash` 并进先建的 `hy4flash-free` 组；一个组只产出一个 `poolId`，于是 `hy4flash`
  作为一个独立模型彻底消失，`orderedRoutesFor("hy4flash")` 返回空 → 402。
- hy4 家族目录里只声明 `supportedEfforts: ["high"]`，`reasoningFields` 生成的
  `thinkingLevelMap` 只有 `high`；`translateEffort` 于是把 `medium` 按距离打分改写成
  `high`。实测上游对 `reasoning_effort` 完全不校验：hy4flash / hy4flash-free / hy4std ×
  low|medium|high|xhigh|max 共 18 次探测全部 200，从未出现 400
  `invalid_reasoning_effort` / code 11133。声明面比接受面窄。

### 修复

- `lib/shared/pool.js`：新增 `curatedEntryOfId(raw)`；`mergedModelGroups` 只有在
  「本组未被白名单点名」或「两组的白名单条目是同一条」时才允许按 `name` key 合并。
  同名但各自被点名的模型（`hy4flash` / `hy4flash-free`）于是保持两个独立 `poolId`。
- `lib/providers/workbuddy/index.js`：新增 `MEASURED_EFFORT_ACCEPTANCE` 实测表与
  `measuredEfforts(id)`，`reasoningFields` 里以「实测 > 目录声明 > 探测结果」取值。
  目前只登记 `/^hy4(?:std|flash|flash-free)?$/`，放宽为 low/medium/high/xhigh/max；
  `off` / `minimal` 仍恒为 `null`，不会因为放宽而多出关思考的档位。
- `~/.hindsight/start-daemon.ps1` / `run-daemon.ps1`：5 个 scope 的 `_LLM_MODEL` 改成
  `hy4flash`，5 个 `_REASONING_EFFORT` 改成 `medium`。

### 回归

- 池 `/v1/models` 从 29 → 30 条，`hy4flash-free` / `hy4std` / `hy4flash` 三条并存。
- 直打池 `model=hy4flash` + `reasoning_effort=medium`：200，SSE 正常（先
  `reasoning_content` 后 `content`，上游 `model` 字段 `hy4-flash`）。
- `translateEffort` 单元探针：新 map 下 `medium → medium`，旧 map（只有 high）下
  `medium → high` —— 证明改写确由白名单表达力造成。
- daemon 重启后 5 个 scope 全部 `model=hy4flash`；`hindsight_ingest_document` 触发真实
  调用：bridge 记录 `aggregated hy4flash -> 5850 content.len=1822/4172 finish=stop`，
  daemon `STREAMING RETAIN COMPLETE: 3 units` / `CONSOLIDATION COMPLETE: 73.137s` /
  `completed: 3 processed`。

### 静态防线

- `scripts/check-all.mjs` 新增四条断言：`curatedEntryOfId` 存在、`nameKeyUsable` 参与
  keys 构造、`MEASURED_EFFORT_ACCEPTANCE` 存在、`reasoningFields` 用 `measured ??`。
## 工具链：插件改动自动同步 GitHub（2026-11-16）

- 新增 `scripts/gh-push.mjs`（`npm run sync`）：先试原生 `git push`，本机 `github.com:443`
  被阻断时自动改走 GitHub Git Data API（blob → tree → commit → `PATCH .../git/refs/heads/main`）。
  commit 对象按 `git cat-file commit` 的原始字节重建，远端 SHA 与本地逐字一致，后续走增量。
- token 存放在 `~/.dsh/camel-pool-gh.token`（ACL 只给当前 SID 读权限），不写进仓库与 `.git/config`。
- `.git/hooks/post-commit` 提交后后台执行同步，日志 `~/.dsh/gh-sync.log`；
  `git config --local dsh.autosync false` 或 `DSH_NO_AUTOSYNC=1` 可临时关闭。
- 约定写进 `AGENTS.md`，后续会话据此执行。
## 维护：记忆插件的 LLM 从 hy3 迁到 minimax-m3.1-flash（2026-11-16）

### 现象

- Hindsight 记忆 daemon（`~/.hindsight`，监听 9077）的 retain / reflect / consolidation
  全部失败，`daemon-stdout.log` 里每 5 分钟一行 `Scheduled mental model refresh:
  scheduled 0 model(s), 6 paused after a failed refresh`。
### 根因

- WorkBuddy 上游目录把 `hy3` / `hy3-x` / `hy4-preview` / `hy4free` 全部换成了 hy4 家族
  （`hy4std` / `hy4flash-free` / `hy4flash`），旧 id 在目录里已不存在；
  池的 `CURATED_MODELS` 白名单又没登记新 id → `/v1/models` 里查不到、请求直接 402
  `pool_exhausted`，daemon 拿不到任何可用模型。
- 另外 hy4 家族全部 `onlyReasoning: true`，正文写在 `reasoning_content` 里，
  `content` 是空串；`hindsight-sse-bridge` 聚合 SSE 时不回填，记忆抽取会拿到空正文。
### 修复

- `lib/shared/pool.js` 的 `CURATED_MODELS`：删掉死 id `hy4free` / `hy3`，
  新增 `hy4flash-free`（0 倍率免费档、960k ctx）、`hy4std`、`hy4flash`，共 29 条。
- `hindsight-sse-bridge/bridge.mjs`：聚合时若 `content` 为空而 `reasoning_content` 非空，
  回填 `reasoning_content`（与池内核同语义）。
- `~/.hindsight/start-daemon.ps1` / `run-daemon.ps1`：5 个 scope 的 `_LLM_MODEL`
  从 `hy3` 改为 `minimax-m3.1-flash`（0.08x、1M ctx、实测 ~3s、strict-JSON 3/3 稳定）。
### 回归

- 真桥实测：`minimax-m3.1-flash` / `glm-5.3-flash` / `step-5-preview` / `deepseek-v4.1-flash`
  / `space-bunny` / `kimi-k3.1-pro` 均 200 且 JSON 合法；`hindsight-auto` 落到 `gemini-4-argon`
  慢 5-10 倍；`nvidia/nemotron-3-ultra-550b-a55b0-free`、`doubao-seed-2.1-turbo`、
  `mimo-v2.6-flash`、`qwen3.8-flash` 都是 502。
- daemon 重启后 `LLM: provider=openai, model=minimax-m3.1-flash` 五行齐全；
  写一条文档触发 retain → `store=PostgresMemories docs=1`、`[CONSOLIDATION] processed=2/2`。
## ux-v21（2026-11-16）

- 同步内核版本标记 `ux-v21`，完成全方位自检加固、用量账本 SSE 帧解析与池分类器模块化拆分。

## ux-v20（2026-11-16）

### 修复：Qoder 会话一过期，面板那条路由就红「暂不可用」，只能手工重灌

- 现象：`/plugins/dsh-pool/status` 里 qoder1 一条带 `error`，面板渲染成红字「暂不可用」；
  其余九条正常。用户的观感是「总有一条路由莫名其妙挂掉」。
- 根因：`createSessionStore.current()` 只读 `$DSH_HOME/connect-auth/<id>-session.json`，
  `expiresAt` 一过就 `return undefined`，上层回落 PAT —— 而 qoder1 从来没配 PAT，
  于是整条路由掉成 signed-out。文件里的 `refreshToken` 没有任何代码消费；
  `POST /api/v1/jobToken/refresh` 无论带什么 body 都是 400，`/api/v1/auth/refresh` 一类
  是 401 `TOKEN_INVALID`，**上游没有可用的续期端点**。真正会续期的只有 Qoder CN 桌面
  App 自己（它登录一次就把新会话写进 `%APPDATA%/com.qodercn.app.stable/auth.v1.dat`）。
- 修复：新增 `lib/providers/qoder/desktop-vault.js`，把桌面 App 的会话解出来当作第三级来源。
  加密是 `v10` 前缀 + AES-256-GCM（12B nonce + 密文 + 16B tag），密钥在 `Local State` 的
  `os_crypt.encrypted_key`（去 5 字节 `DPAPI` 标记后由 Windows DPAPI 解封，`CurrentUser` 域）。
  DPAPI 那一步必须走 PowerShell（`Add-Type -AssemblyName System.Security`），AES-GCM 放 Node
  （PowerShell 5.1 没有 `AesGcm`）。
- 接法：`current()` 的三级来源变成 本地会话文件 → 桌面 App（自动导入并落盘）→ undefined。
  **已经有效的本地文件绝不覆盖**（否则手工配的 PAT 会话会被 App 的号顶掉）；导入带 5 分钟
  冷却与 in-flight 去重（解一次 DPAPI 要几百毫秒，状态路由每轮都会问）；状态路由最多等 3 秒，
  等不到就先回 undefined、导入继续在后台跑完。
- 防抢号：`desktopClaimedBy()` 扫同目录的 `qoder*<n>-session.json`，同一个 uid 只能占一个槽位
  （并发限制按账号算）—— 桌面 App 只登一个号，qoder2 不会被顶成同一个账号。
- 同时修掉一个自己挖的坑：`readLocal()` 的 `expired` 分支**也带 credential**（留给诊断看
  「过期的是哪一份」），而 `current()` 原本只判 `credential !== undefined`，于是过期会话被当成
  本地可用、导入永远不触发 —— 面板那行红字一直好不了。现在显式先排 `expired`。
- 顺手：`installFetchRescue()` 的重复安装改成真正的空操作（同版本 + `globalThis.fetch` 仍是我们
  的访问器时返回 `{installed:false, reason:"already"}`），tag 只在首次安装写；`setBase` 在底没变
  时不再重建 wrapper，保住引用相等性。
- 回归：`scripts/check-qoder-vault.mjs` 14 项（v10 密文往返、错密钥被 GCM 拦、魔数与长度校验、
  会话收敛、落盘字段、占用判定的五种情形、authDir 缺失不抛），已并入 `npm run check`。

## ux-v19（2026-11-16）

### 修复：一条多兆 prompt 让「积分池所有路由都失败」（每条路由同一个 422）

- 现象：DSH 面板连出三张「处理失败 / 已重试模型请求 (2/2)」，正文是
  `502 {"message":"积分池所有路由都失败: trae 422, trae2 422", "type":"pool_exhausted"}`，
  每条路由的 error 都是同一个
  `bili_gate_oversize_refusal_unattributed_bytes`："billion-context refused this request
  locally: it is not attributed to a bili-managed session and its body is larger than the
  silent-direct byte ceiling"。看起来像十个渠道同时挂，其实上游一次都没被打到。
- 根因：`lib/providers/pool/index.js` 的转发兜底写的是
  `typeof entry.route.fetch === "function" ? entry.route.fetch : fetch` —— 没声明
  `route.fetch` 的路由（trae / trae2 / qoder / workbuddy / bailian / qiniu）全部回落
  **全局** `fetch`。而 `billion-context` 用 `Object.defineProperty(globalThis,"fetch",…)`
  接管了它，一检测到第三方又包一层就把自己重链到最外层（`BILI_RECLAIM_FETCH_PATCH=0`
  才不回收），于是它的闸门永远在最前面：只要请求没被认成它自己管的会话、body 超过
  silent-direct 上限（`MAX_SILENT_DIRECT_BODY_BYTES = 8MB`，`BILI_SILENT_DIRECT_MAX_MB`
  可调），就在本地 422，请求一个字节都没出网。因为这是**进程级**包装，与路由无关，
  所以池里每一条未声明 fetch 的路由都以同样方式失败，最后汇总成 pool_exhausted。
- 修复：兜底改成 `shared/net-rescue.js` 的 `directFetch`（undici 显式 Agent → 裸
  `node:https/http`，完全不经过 `globalThis.fetch`）。这与 codearts / gemini 适配层
  早就采用的绕行方式一致 —— 装配顺序不再是变量。
- 修复：新增 `localGateRefusal(status, text)` 分类。422 且正文含 `bili_gate_*` 时记
  `kind:"gate"`，**不记熔断**（进程级闸门会把十条路由一起冷却 60s，下一个请求照样全灭），
  并把汇总从 `pool_exhausted` 改成 `pool_gate_blocked`，文案直接指出是请求体超了
  silent-direct 上限、以及该调哪个环境变量。
- 回归：`scripts/verify-uxv19-gate.mjs` 把全局 fetch 换成「凡是池转发就 422」的假闸门，
  断言池仍能 200 打通上游（全局 fetch 调用次数必须为 0），并断言声明了 route.fetch 且
  被闸门拒的路由得到 `pool_gate_blocked` 而不是 pool_exhausted、且不产生熔断。
- 静态防线：check-all 新增三条（兜底是 directFetch / 不再回落全局 fetch / 闸门单独分类），
  check-hardening 新增两条，防止这次修复被下一次「顺手改回去」抹掉。

## ux-v18（2026-11-15）

### 修复：网络一抖，十个渠道余额全变 0 / 到期时间全空

- 现象：宿主重启后 `GET /plugins/dsh-pool/status` 十条路由里九条 `fetch failed`、`credits.total=0`，CodeArts 卡片同样 `积分统计接口失败 (0): ... fetch failed`，面板上余额与到期时间同时消失。
- 根因一：宿主进程按 `HTTP(S)_PROXY` 装过全局 dispatcher；本机代理当时返回 502 / TLS 握手失败，而同一时刻子进程直连 `https://api.trae.cn`、`https://snap-access.cn-north-4.myhuaweicloud.com` 全部可达 —— 坏的是代理链路，不是上游或 DNS。
- 根因二：`refreshPoolCredits()` 的 catch 直接把缓存覆盖成 `{accounts: [], signedOut: true}`，一次瞬时失败就把已显示的余额清零，且没有 `stale` 语义区分「真的没额度」与「这次没读到」。
- 修复：新增 `lib/shared/net-rescue.js` —— 主 `fetch` 只在网络型错误（`fetch failed` / `UND_ERR_*` / `ECONNRESET` / 超时 / 代理隧道失败）时，用 undici 显式 `Agent`（不读 env proxy）重试一次；成功路径与流式 body 形状完全不变。`lib/index.js` 在渠道首次打上游之前安装。
- 修复：`refreshPoolCredits()` 失败时保留上一份好数据，只加 `stale` / `error` / `lastGoodAt`；`pool.routes[]` 新增 `stale` 与 `lastGoodAt`；面板路由行显示「离线 · 上次 {time}」，余额继续显示而不是「—」。

## ux-v17（2026-11-15）

### 新增：免费用户积分到期政策估算

- 现象：Trae / Qoder / Gemini 等渠道上游不返回逐包积分到期；池内核把缺失 `expiryMs` 视作 `Number.MAX_SAFE_INTEGER`，按「最早积分过期优先」排序时这些渠道永远垫后。
- 官方依据：Trae CN《套餐与计费》（https://docs.trae.cn/ide_plans-and-billing）每月登录赠送 500 积分「当前自然月」、签到/邀请/新用户等 31 个自然日；Qoder《每日领取 100 Credits》（http://docs.qoder.com/zh/events/100credits）每笔奖励自领取日起 30 天、Qoder《Pricing》（http://docs.qoder.com/account/pricing）Plan Credits 当前计费周期末不结转；Google AI Studio《Rate limits》（https://aistudio.google.com/docs/rate-limits）RPD 于太平洋时间午夜重置；华为云《每日签到得积分》（https://support.huaweicloud.com/offers-codeartsagent/codeartsagent_offers_0004.md）签到积分当日有效、华为云《新版上线》（https://support.huaweicloud.com/price-codeartsagent/codeartsagent_billing_0028.md）优先消耗剩余有效期最短的积分且未使用额度不结转。
- 修复：新增 `lib/shared/credit-expiry-policy.js`，对无上游逐包到期的 Trae / Qoder 按当前自然月末作保守估算，对 Gemini 按下一个太平洋午夜估算；`extractCredits()` / `refreshPoolCredits()` 让无 `credits()` 的订阅制路由也得到有限 `expiryMs`；状态文档新增 `expiryEstimated` / `expirySource` / `expiryPolicy` / `expiryUrls`，渠道卡与常显条用「估算」虚线标签区分，真实上游到期始终优先。
- 排序：估算值只参与路由排序与展示，不改余额、不冒充上游精确值；`hindsightAutoOrder` 与 `orderedRoutesFor` 因此不再把免费/签到渠道当成无限期。

## ux-v16（2026-11-14）

### 修复：池内核 `str` 未定义 —— 结构化错误分类整条路 500

- 现象：`verify-gemini-429-e2e` / `verify-uxv11-e2e` 的红字不是脚本挑剔，池真的回了
  `500 {"error":{"message":"str is not defined","type":"pool_internal_error"}}`；
- 根因：ux-v14 新增的 `structuredFailureKind` 用 `str()` 判结构化 `error.kind`，但
  `lib/providers/pool/index.js` 里没有这个助手（它只定义在
  `providers/codearts/index.js` 与 `providers/codearts/credits.js`）；
- 伤害面：只要上游回的是 JSON 错误体（`text` 以 `{` 开头），分类器自己先抛
  ReferenceError，被最外层兜成 500 —— 真实分类（auth / quota / upstream）全丢，熔断、
  latch 清理、切下一条路由全不发生。纯文本错误体反而能正常分类，所以线上只表现为
  「偶发 500」，最不该 500 的配额/掉登录路径恰恰最容易踩到；
- 修复：补回本地 `str`（非字符串一律空串）；并把这道缺口做成静态可查（见下）。

### 新增：跨模块「裸调用」静态闸

- `scripts/check-imports.mjs` 加第二道闸 `findLeakedHelpers`：先收集 `lib/` 全部文件里
  声明过的名字（任意缩进 —— 池内核整个主体缩在工厂函数里，按第 0 列收会把自己人也算成
  「别人的」），再逐文件找「裸调用了某名字，但本文件既没 import 也没声明」，报出它定义在
  哪几个文件。ux-v16 的 `str` 事故就是它抓的；
- 为了让这道闸可信，`stripNonCode` 补了两处：① 认正则字面量（此前
  `/"error"|"code"|"message"…/` 这种带引号的正则会把后面二十行当字符串吃掉，于是
  `toPoolModel` 这种本文件明明有的函数反被判成漏定义）；② 收集形参名
  （`resolve` / `res` / `quota` 这类以形参身份被调用的名字不算漏定义）；
- `--selftest` 现在复现两起真实事故：删掉 codearts 的 `isIamTokenError` 导入、删掉池内核的
  `str` 定义，都必须被抓回来，干净树必须零误报。

### 工程化：历史 verify 脚本不再「开箱崩」

- 三个脚本的 `ROOT` 原是 `process.argv[2] || process.cwd()`，在仓库根以外执行会拼出不存在
  的路径。改为从 `import.meta.url` 推导（`scripts/_paths.mjs` 的 `repoRoot`），
  `argv[2]` / `DSH_CAMEL_POOL_ROOT` 只作覆盖；
- 宿主依赖（`@earendil-works/pi-ai`、`@deepseek-ai/dsh-llm*`）在本机 node_modules 里是指向
  宿主安装目录的软链，宿主改 asar 打包后全断。新增 `scripts/_hostdeps-hooks.mjs`：只在本进程内
  给这些裸包加一条兜底解析（按 `exports` 条件表手写，含 `*` 通配），真找不到才 SKIP ——
  不动 profile、不动宿主；
- `verify-uxv12-escape.mjs` 这类需要真网络的活体测试加门控：`DSH_LIVE_NET=1` 才跑，否则打印
  SKIP 并退出 0，不再用一个连不上 Google 的超时栈冒充代码缺陷；
- 顺手修好三处真实断言：`verify-uxv11-e2e` 的「单路由 45s 探测窗口」、`verify-gemini-429-e2e`
  的「全池失败 502」、`verify-uxv10` 的硬编码路径 —— 现在四个脚本开箱全绿，`npm run verify:e2e`
  一键跑两个真起 HTTP 服务的端到端脚本；
- `verify-gemini-429.mjs` 的 A2 断言改契约（不是改松）：它还在验 ux-v11 之前的「持续 429 应换多个
  候选模型」，而 `codeassist.js:758` 起已经明确「项目级 429 换候选共享同一配额、换过去只白烧预算，
  原地退避走完就把 429 回池」。新断言 = 单候选 + 恰好 4 次调用（首发 + 3 格阶梯）+ 响应体保留
  `RESOURCE_EXHAUSTED`；同时给它加 `GEMINI_NO_APIKEY_ESCAPE=1` 与压短的
  `GEMINI_CA_QUOTA_LADDER`，跑时从 86s 降到 0.4s（之前它会真去连 apikey 端点等超时）；
- `verify-uxv14-live.mjs` 的 patch 断言不再写死版本号，改成从 `lib/providers/pool/index.js`
  读 `patch: "ux-vN"` 自推导 —— 写死的代价是每次升 patch 都得回来改一行，忘改就是「脚本红了但
  一切正常」，和它要防的「磁盘改了进程还是旧的」同样有毒性；现在失败信息直接写明
  「源码 ux-v16 / 宿主 ux-v15，重启宿主后再验」。

## ux-v15（2026-11-14）

### 修复：设置写入白名单漏键

- POST `/plugins/dsh-connect/settings` 的白名单漏了 schema 里可切换的
  `poolAutoBoostEffort` / `disabledChannels` / `disabledModels`：面板
  「切换模型自动提档」开关一点就 400 `no-whitelisted-field`，客户端把 400 当失败
  静默回弹、无任何错误提示（实机 curl 复现，修后 200）；
- 补齐三键（数组键沿用归一规则：channels 只要 string，models 还要含 `/`），
  三者写入后会触发 `onModelsChanged` 广播，模型列表与开关状态不再自相矛盾；
- `scripts/check-all.mjs` 同步断言三键都在白名单里；内核 `patch` 升为 **ux-v15**。

### 修复：漏导入导致的 ReferenceError

- 实机路由日志 `~/.dsh/.pool-route.log` 出现
  `route-fail reason=transport error="isIamTokenError is not defined"`：
  `lib/providers/codearts/index.js` 的 `poolKindOf` 用了 `isIamTokenError`，但
  engine.js 重导出的 53 个可读名里这一个没进导入表 —— 只在有非 2xx / 流内错误帧时
  才炸，正常流量与 `node --check` 都发现不了；
- 后果：ReferenceError 被 forwardChat 兜成 `kind: "transport"`（60 秒冷却），本来该
  记 10 分钟的 `iam_stale` 被降级成 60 秒普通冷却，真实分类彻底丢失；
- 修复：导入表补回 `isIamTokenError`；新增 `scripts/check-imports.mjs` 防线：把
  `engine.js` 重导出的 53 个可读名当白名单，扫 `lib/` 下每个文件的**代码区**（注释
  与字符串先剥掉）里有没有裸引用却既没 `import` 也没本地声明；`--selftest` 在内存里
  把这次事故复现一遍，扫描器必须抓回来且干净树零误报。接进 `npm run check`，
  同类漏导入从「上线踩雷」变成「提交即红」。

## ux-v14（2026-11-14）

### 当日额度优先烧

- `credits()` 现在额外报 `expiring`（当日将过期余额合计）与 `expiringAt`（过期时刻）；
- `extractCredits` 收下这两个字段；有当日桶时 `expiryMs` 取 `min(套餐期末, 当日过期时刻)`，
  于是该路由在「最早过期优先」里自然排第一；
- `orderedRoutesFor` 新增 latch 让位：头部还有当日桶时，粘性 latch 退到当日桶之后
  （`poolBurnExpiringFirst: false` 可关，关掉完全回到旧行为）；
- 服务成功后 `invalidateCredits()` + 当日桶有剩则强制刷新积分（`refreshPoolCredits({ force: true, only: [routeKey] })`
  只刷这一条——force 全池等于每个成功请求都打一轮上游），下一次排序读到真实剩余；
- 面板新增「当日积分优先」开关（默认开），状态文档 `pool.routes[]` 多两个字段
  `expiring` / `expiringAt`。

### 错误分类改为结构化优先

- 各适配层错误体现在都带 `error.kind`，取值是池内核词汇：
  `session_dead` / `iam_stale` / `quota` / `upstream` / `transport`，另带 `error.code`
  保留上游原始分类；
- 池侧新增 `structuredFailureKind()`，非 2xx 时先读它，读不到才跑原来的英文正则。

  修的是：CodeArts 适配层把错误翻译成中文人话（`upstreamErrorMessage` 的产物），
  而 `looksLikeAuthFailure` 只认英文，于是「IAM token 已失效」被降级成 60 秒 transport
  冷却——掉登录的号每 60 秒白撞一次上游，而不是记 10 分钟 auth 冷却并切走。

### 模型目录

- 删掉 Gemini 路由的 `libraryBypass`：上游多出任何未登记 id 一律不进池，
  `CURATED_MODELS` 是唯一事实源（此前动态模型会以 tier 4 兜底注入，绕过白名单）；
- `hidden()` 改为读 `setExternalHidden` / `setPickerHidden`，与 CodeArts、
  老渠道同一套 `disabledModels` / `disabledChannels` / `poolEnabled` 规则。

### 渠道注册表与上下文预检

- `CHANNEL_KINDS` 从「只写 `multi`」升级成真正的单一事实源：每条渠道带自己的
  `idPattern`，新增 `channelIdMatches(kind, id)`；`normalizeEntry` 与面板的
  `create` 校验都调它，原来的五条硬编码 `if`（workbuddy 正则 / trae 正则 /
  qoder 正则 / `id !== kind` 单例判断）全部删除。加新渠道只改一处表。
- CodeArts 的 `prepareChatBody` 现在传真窗口（`contextWindowFor` 从
  `currentModels` 里查），此前恒传 0，`prepared.error` 是不可达死分支，超长上下文
  只能撞上游 400；现在本地就能拦，并归到 `kind: "invalid"`，
  不会被记成 60 秒熔断白冷却一条健康路由。

### 工程化

- `npm run check` = `check-all.mjs`（25 个文件语法检查 + 35 条契约断言）
  + `check-imports.mjs`（53 个引擎导出名的漏导入扫描）
  + `check-pool-core.mjs`（12 项池内核运行时断言）；
- `scripts/check-pool-core.mjs` 是真 import 真跑：当日桶排队、latch 让位、
  `expiring=0` 不误判、状态文档字段透出——这些改一个 `??` 成 `||` 照样过静态
  检查，只能靠运行时断言兜住。全程假路由注入，不碰网络与真实凭据；
- `scripts/verify-uxv11-e2e.mjs` / `verify-uxv12-escape.mjs` / `verify-gemini-429.mjs`
  三处 `ROOT` 补默认值，不再需要手传入参即可跑；
- `npm run verify:live`（`scripts/verify-uxv14-live.mjs`，端口自动发现）：对着跑着的
  宿主验 `patch` 是否已是 `ux-v15`、每条有当日桶的路由是否把 `expiring`/`expiringAt`
  报全——静态断言全绿只证明磁盘改了，证明不了进程加载了新模块；
- README 的路由数 / 模型数 / 套餐数 / 配置键表 / 端点表与代码对齐，图床缺失的头图移除。

## ux-v13（历史）

省略 `stream` 时按非流式处理（此前写 `!== false`，省略即被当成流式）。

## ux-v12

API-key 逃生通道：OAuth project 配额耗尽与 apikey 配额是两套账，
OAuth 候选全败时改道 apikey 再兜一次底。

## ux-v11

- 429 `RESOURCE_EXHAUSTED` 按 project 级时间窗处理（实测单窗 40s+）；
- 单次 fetch 的超时只覆盖「拿到响应头」这一段，不再把 pro 档的长首字节误判成超时；
- 无 signal 时必须照常等满 ms。

## ux-v10

- 拒绝窗口自愈：400 `FAILED_PRECONDITION` / 404 `NOT_FOUND` / 503 不再当成模型名非法
  立刻放弃，也不再记 60 秒 transport 熔断；改为内部短退避重试 + 候选轮换，
  池侧单独记 15 秒 upstream 冷却；
- 补 `gemini-3.5-pro` / `gemini-3.1-pro-high` 两个宿主下拉里真实存在的档位；
- 探测窗口首字节 6 秒超时；自动提档改成面板开关 `poolAutoBoostEffort`（默认关）。

## ux-v9

修复 Gemini 偶发 429 导致的 60 秒 quota 熔断锁死（route.fetch 内短退避重试 +
单路由组熔断兜底探测）。

## ux-v8

OAuth2 Code Assist 复用 Google AI Pro 订阅，免绑卡。

## ux-v7

Gemini 模型收敛到 4 个；官方用量限额区块与本机同步端点。

## ux-v6

- 免费语义收窄、思考强度默认最高档、下拉显示开关重整；
- 渠道中心残留入口清理（`showDockButton` 自此只作配置兼容保留）。

## ux-v5

面板开关归入模型库。

## 首版

26 模型白名单 / 确定性排序 / 性价比开关 / 路由显示开关 / 积分过期跨路由 /
下拉只留合并模型。
