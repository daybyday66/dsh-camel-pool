# 驼峰开发看板

更新于 2026-12-27 · 1.0.50 / ux-v90 · [发布记录](./CHANGELOG.md) · [维护约定](./AGENTS.md)

## 下次从这里开始

M5.1 驱动生命周期与故障隔离已验收，`refactor/v2` 仅本地提交。复查时先用宿主依赖跑 `node scripts/check-driver-lifecycle.mjs` 和 `node scripts/check-driver-e2e.mjs`，预期 15 + 3 项通过。M5.2 尚未启动。下次桌面验收时打开「驼峰积分池」的到期与设置页，按 `src/client/pool/calendar-view.js`、`proxy-view.js` 核对真实宿主主题、焦点、代理错误与重试。此次 380px 验证使用 Edge 和 React 18 加模拟宿主，未重载桌面版。下列宿主观察项保留。

1. 在桌面版 DeepSeek Harness 重新加载 `dsh-camel-pool` 后，打开侧栏「驼峰积分池」核对：概览余额卡/交互分布条/快捷跳转/折叠代金券/签到明细回执、路由搜索与筛选、路由↔模型互跳、用量页 14 天多指标趋势与平台展开明细、设置页「偏好设置 / 积分包」子页签、`/` 与 `Escape` 快捷键以及「展开工作台」宽视图。
2. 此前待观察项保持不变：小浣熊下次实际领取、冷启动后 `bailian` 自动补挂（预期 10 条路由）、概览与用量页瞬态重试及 `workbuddy2` 扫码重登。

小浣熊的最小请求间隔、Trae 超长会话和新版通道、真实派活、灵犀选择器与面板交互按「正在做」各条继续观察。以下是 ux-v83 留下的观察项。当天的签到积分用完后打开设置页 CodeArts，预期账号行只剩「套餐周期至 2027-01-03」。下次遇到断网时看积分池面板，预期刚启动、没有历史余额的路由标「连不上」，有历史余额的标「离线 · 时间」，下面都是中文原因；恢复网络后余额自动回来。再看 `.codearts-usage.json`：12-23 起用过 CodeArts 后，预期同时保留 12-22 和当天的记录。然后正常使用 CodeArts，查 `.pool-route.log`：连续两次 `stream-content_filter` 后应出现 `content-pause`，随后同一模型先走其他路由。

## 正在做

- [ ] **各路由模型目录梳理与对齐（待排期，暂不修改代码）**　后续修模型目录时统一按以下四项处理：① **小浣熊补齐模型**：`lib/providers/xiaohuanxiong/index.js` 当前静态写死 5 项（12-16 快照，且当时 `sn-glm-5-3` 报 400 被剔除），漏了客户端新增的 `sn-glm-5-4`、`sn-kimi-k3-2-flash`、`sn-deepseek-v4-1-flash-1214`（及商汤自研 `sn-sensenova-6-9-flash` / `sn-sensenova-6-8-flash-lite`；3 个内部 `raccoon-*` 隐藏项不接）；后续实测补齐映射，新模型按需同步到 `lib/core/model-policy.js` 的 `CURATED_MODELS` 白名单（注意遵循 200109 频控节拍）。② **全渠道 `deepseek-v4.1-flash` 1017/1214 取舍规则**：若某条路由同时提供 `1017` 和 `1214` 两个版本，只保留 `1214`（例如小浣熊现同时有 `sn-deepseek-v4-1-flash-1017` 与 `sn-deepseek-v4-1-flash-1214`，需切到 `1214`）；若某条路由只有一个版本，则保留那一个；修复时全渠道排查（小浣熊、`codearts`、`doubao`、`lingxi`、`workbuddy`、`trae`、`dumate`、`astudio` 等）并核对 `ID_ALIASES`。③ **AStudio 路由精简为指定 6 个模型**：只保留 `Spark-X2.6`、`Spark-X2.6-Lite`（限免）、`GLM-5.4`、`GLM-5.3`、`GLM-5.3-Flash`、`DeepSeek-V4.1-Flash`（移除 `Auto`、`GLM-5.2`、`DeepSeek-V4-Pro`、`DeepSeek-V4-Flash`、`Kimi-K2.8` 及本地暂不支持项），修复时同步核对新增项（如 `Spark-X2.6-Lite`、`GLM-5.4`）的真实上游 ID，并更新 `~/.astudio-shim/astudio-shim.mjs` 与 `$DSH_HOME/connect-channels.json`。④ **DuMate 内置模型可用性排查**：复查 `lib/providers/dumate/index.js` 与本机 `opencode.json`（`QianfanPersonalQuota.models`）及云端目录中尚未映射的内置模型（如 `doubao-seed-2-0-pro`、`doubao-seed-2-1-lite`、`ernie-v55-flash-preview`、`glm-5`、`qwen3.5-*` 等，排除内部路由/OCR/embedding/多模态/mock），实测筛选可用纯文本对话模型并按需补进映射与 `CURATED_MODELS`。

- [ ] **积分池工作台与 DuMate 签到修复（本地已实现并离线/预览验证，待宿主重载）**　已完成：① DuMate `410105` 客户端引导、会话内待核对标记、聚焦自动复查、签到汇总点名失败/手动路由，以及登录积分与签到积分区分；② 用量页 14 天请求/Token/积分多指标趋势、平台可排序表与展开模型明细、容器查询窄屏适配；③ 概览余额卡、交互式扣费分布条、快捷跳转（路由/模型/套餐）、签到明细回执、可折叠代金券卡（兼容 `remain`）、路由搜索与「即将到期/需关注」筛选、路由↔模型互跳、模型 ID 快捷复制、设置页「偏好设置 / 积分包」子页签、`/` 聚焦搜索与 `Escape` 清空、`展开工作台` 双栏宽视图、非遮挡底部 Toast 及 `320px`/`390px` 窄屏适配。已验证：`npm run build:client`（12 分片 / 9067 行）、`npm run check`（24/24 全绿）、`npm run check:imports` 全绿、本地 Edge 无头预览（desktop/wide/narrow/320/errors/empty 全部 `widthOverflow: 0`、无控制台报错）。跳过：`verify:gate`/`verify:authless` 与 `undici` 分支（未设置 `DSH_HOST_DEPS_DIR`）。剩余：桌面端重载实机目视验收。封板时一并提交并 `npm run sync`。

- [ ] **小浣熊下一次实际领取**　当日接口已报已领，未进行重复领取。模拟服务的预检、到账、重复回调、响应丢失和换号已通过。独立浏览器中官方组件可加载，但受到沙箱跨窗口访问限制，部分情形仍会出现「继续验证」。待验证实际首领，只有服务端确认后才可标已领。

- [ ] **旧会话与冷启动**　九条在线渠道及合并 `deepseek-v4.1-flash`（`effort=max`）真实流式推理已全部通过（10/10 HTTP 200、`OK` 与完整结束帧）。适配器改为同步注册、并行预热、重载冲突退避，并修复冷启动 `credentials` 晚到导致 `bailian`/凭据自定义路由漏挂问题；用量页与首屏状态/设置补齐瞬态重试与切页复位。独立宿主回放旧会话配置通过（`readyMs=59`，`NO_ADAPTER` 消除）。剩余：桌面端重开加载本次补丁后核对 `bailian` 自动补挂（10 渠道）、首屏冷启动与原会话直聊复验。仅记录汇总。

- [x] **自定义路由的余额探针（AStudio）**　2026-12-24 已实现、真机验证并提交同步（`10a453a`）：新增 `lib/providers/pool/custom-credits.js`，按注册表条目的 `creditsProbe` 分派；目前只有 `astron`（讯飞 AStudio），读客户端 `<userdata>/astron-session.json` 拼四键 Cookie 打 `points/balance`。池侧 `createCustomRoute` 只在声明了探针时挂 `credits()`（不声明就与改动前逐字一致），面板侧 `probeCustomChannel` 改为 async、同样只有声明了探针才问余额。实测 `/v1/quota` 里 astudio 由 `balance: null` 变 `1308`，总额 17 165 → 18 577；`probeChannel` 真机返回 `credits.remaining=1308 / total=1400 / expiry=2027-01-13T17:44:02`，与池侧读数一致；`npm run check` 全绿；已热重载。剩余：在桌面端积分池面板按一次刷新，肉眼确认 AStudio 那一行显示「1308 / 1400」与 2027-01-13 到期（前端未改，按 `credits.label/progress/creditExpiry` 渲染）。

- [ ] **Trae 超长会话 4026**　2026-12-24 已定位并修复：v5 是 fresh 请求（`history_id_list` 为空），内联 transcript 涨到约 180 万字符时上游返回 `4026: no consumed history prefix available for compaction`。现在发送前按预算压缩（默认 12 万字符，`DSH_TRAE_TRANSCRIPT_MAX_CHARS` 可调）：保留首条用户消息与最近尾部轮次，中段留 `...(earlier history compacted)...`；单轮超长消息保留头 60% + 尾 40%。`check-trae-inference.mjs` 新增压缩断言，9 组全 PASS；真机复测 90 轮/180 万字符由 502 变 200（1835ms），40k/120k system + 90 轮同样 200。剩余：重启桌面端让宿主加载新代码，再跑一次原来那类超大会话确认池日志里不再出现 4026。

- [ ] **小浣熊调用安全化**　2026-12-23 已实现并离线全绿（`npm run check`）。串行 `maxInflight=1` + 最小间隔 12 秒 + 短窗 4 次/60 秒 + 小时窗 20 次/60 分钟；`account-restricted`（200109，本地 3 小时）落盘到 `$DSH_HOME/.pool-account-holds.json`，热重载/重启按剩余时长恢复，状态文件缺失时从 `.pool-route.log` 重建，面板「解除冷却」会作废磁盘记录并记 `dismissed`；受限期间连余额/账单/签到都不打上游；`credits()`/`xiaohuanxiongStatus()` 加 60 秒缓存与单飞；`x-client-version` 兜底 1.3.3 → 1.3.6。已热重载：`12:46:47.866Z account-hold-restore route=xiaohuanxiong source=log leftMs≈2.1h`，之后无任何 `attempt:xiaohuanxiong`，`/v1/quota` 里 `cooldownUntil` 为 14:53:23Z（本地 22:53）。剩余：解限后观察是否只探测一次、12 秒节拍是否被池层记录成 `route-skip open-window-full`；待用户确认后提交并 `npm run sync`。

- [ ] **本机额度接口与派活入口**　1.0.44 / ux-v84 已实现：`lib/providers/pool/local-api.js` 新增 `/v1/quota` 和 `/v1/delegate`，`scripts/check-local-api.mjs` 已并入 `npm run check`。已用临时 DSH_HOME、真实 dsh 0.3.0-rc.4、真实 MCP 桥和假模型验证派活、接着派、停止和白名单拒绝。剩余：重启桌面版 dsh 后真机核对额度，并在白名单目录里派一件只回一句话的活，预期 `GET` 依次返回 `running`、`done` 和正文。

- [ ] **WPS 灵犀渠道并入积分池**　已实现并真机验证桥接与池代理全链路（流式 / 非流式 / `hindsight-auto` 聚合），`npm run check` 全绿，本机 `connect-channels.json` 与 `connect-auth/lingxi.key` 已就位。桌面端渠道卡片已核对（签到状态、余额、模型数量显示正常）。剩余：在对话的模型选择器里选用灵犀模型。
- [ ] **宿主交互**　桌面端已核对积分预测。待核对单路刷新、受限提示（429 / Retry-After）、未知余额卡片。七日健康度的明细已在桌面端看过。等待正常使用产生的请求，再核对实际选路和到期恢复。

## 暂停

- [ ] **Trae 偶发 429**　只读核验结论：设备号修复有效，仍有少量上游拒绝，暂不改代码。12-22 修复加载前两槽共 62 次 429，加载后 6 次全部成功；17:38 `trae` 有 2 个同时发出的请求被上游拒绝（都有实际往返，不是本地冷却拦截）。样本太少，分不清是真限流还是并发触发。继续条件：修复后再积累约 30 次 `attempt`，按「是否并发」分组看 429 比例，并发明显偏高再给 Trae 加单路并发上限。

- [ ] **渠道和模型列表**　WorkBuddy 槽位、错误分类、模型合并及排序已有离线断言，待宿主验收。本轮开始时工作区已干净。

## 验收

1.0.47（ux-v87）：修复「已签 7」假阳性与 Toast 遗漏明细；独立与真实宿主 0.3.0-rc.5 依赖双环境 23/23 脚本全绿（`check-lingxi` 新增 `5f`/`5g`/`5h`、`check-panel-claims` 覆盖 DuMate/AStudio/小浣熊、`panel-actions` 覆盖 Toast 汇总与悬停明细），`build-client --check`、`check:imports`、`verify:gate`、`verify:authless` 全绿。线上实测（隔离临时 `DSH_HOME`）：WPS 灵犀首签 `+100`（2136 → 2236）二签幂等 `already-claimed`；百度搭子补齐 `dumate-version` 后首签 `+500`（2007.27 → 2507.27）二签幂等 `already-claimed`；讯飞 AStudio 首签 `+100`（1306 → 1406）二签幂等 `already-claimed`；商汤小浣熊只读返回 `manual-required`（服务端强制阿里云人机验证，未绕过）。未做：重开桌面端后在 UI 内目视核对新版 Toast。

1.0.46（ux-v86）：`build-client.mjs --check`、`npm run check`（独立环境与真实宿主 0.3.0-rc.5 依赖两种模式，23/23 脚本、13 个冷启动场景含 `late-credentials`）、`check:imports`、`verify:gate`、`verify:authless` 全绿；独立安装包解包后离线自检通过。真实账本副本（49 天、66,486 条请求、8.4MB 归档日志）冷启动首读 114ms（无归档标记 124ms）、二次缓存读 ~1ms、健康度读取 ~1.8ms。在线实例（`127.0.0.1:13051`）`/healthz`、`/v1/quota`、`/v1/models` 各连续探测 12/12 HTTP 200（均耗时 3–7ms，9 渠道、35 模型、余额 18,748.97）；9 条在线渠道 + 合并 `deepseek-v4.1-flash`（`effort=max`）真实流式推理 10/10 HTTP 200、返回 `OK` 与完整结束帧；独立真实宿主回放旧会话 `Flash Max` 配置从 `NO_ADAPTER` 变为同步注册并真实推理成功。未做：重开桌面端加载 `credentials` 晚到补挂与面板首屏重试后的真机观察、原桌面会话内直发消息、macOS。

1.0.45（ux-v85）在已安装目录用宿主 0.3.0-rc.5 依赖完成 23 项自检，含 10 个冷启动场景、308 条核心断言、125 条结构和客户端断言。独立安装包解包后同样通过；独立模式跳过真实 adapter、undici 和 Git 比对，这三项均在实际仓库中检查。

1.0.43（ux-v83）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过，`check:imports`、`check:structure` 通过。总额和进度条的新增断言在旧产物上失败，改后通过；另测了总额为 0、接口没给总额两种情况。本地预览页看过深色和浅色中文，窄窗口下没有溢出。桌面端（深色主题、真实数据）重启后已核对：版本 1.0.43、内核 ux-v83；账号行写「100 / 600」和进度条，后面是「100 积分 12-22 24:00 到期」「套餐周期至 2027-01-03」，与积分池一致；CodeArts「今日请求」重启前后均为 14。未做：浅色主题、签到积分用完后的账号行。

1.0.42（ux-v82）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过，`check:imports`、`check:structure` 通过。账号行日期的新增断言在旧产物上失败，改后通过；另测了签到积分用完、时间点已过、没有当天到期三种情况。本地预览页看过深色中文和浅色英文。桌面端随 ux-v83 一起核对。

1.0.41（ux-v81）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过，`check:imports`、`check:structure` 通过。新增的两组断言（路由卡六种状态、模型列表更新失败）在旧产物上失败，改后通过。本地预览页用断网场景看过面板（深色中文、浅色英文）和 WorkBuddy 设置页（浅色中文），并模拟了刷新超时和连接失败。桌面端（深色主题、真实数据）重启后已核对：版本 1.0.41、内核 ux-v81；页面加载约 15 秒后打开「认证」，先显示「读取中…」，几秒内列出渠道，没有报错；8 条路由和合计正常；WorkBuddy 模型列表已恢复实时更新；CodeArts「今日请求」重启前后均为 14。未做：真实断网时的提示、浅色主题、「需要处理」区块。

1.0.40（ux-v80）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过，`check:imports`、`check:structure` 通过。隐形昵称的新增断言在旧产物上失败，改后通过。超时提示在本地预览页让接口不返回并缩短计时核对，点「刷新」会回到读取中。桌面端（深色主题、真实数据）重启后已核对：版本 1.0.40、内核 ux-v80；隐形昵称的账号只写「已登录」；七日健康度最长一行完整显示；「认证」正常列出 8 条渠道（启动约 5 分钟后才打开，没有碰到冷启动的慢读取）。未做：浅色主题、「需要处理」区块、真实慢网下的认证页超时提示。

1.0.39（ux-v79）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过，`check:imports`、`check:structure` 通过。零点到期、缓存命中率、认证提示的新增断言在旧代码上失败，改后通过。账本用临时目录复现：旧代码记一笔后历史由 2 天变 1 天，新代码保留。本地预览页看过概览、用量和认证页（深浅色与英文各抽查）。桌面端（深色主题、真实数据）重启后已核对：零点到期、缓存命中率 89%、分渠道预测、认证提示；CodeArts「今日请求」重启前后均为 14，与账本一致。未做：跨天后账本是否保留多天。

1.0.38（ux-v78）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过，`check:imports` 通过。新增的设置页入口测试在旧代码上失败（标签名取到 `title1`），改后通过。界面在本地预览页用示例数据核对：积分池四页 × 六种场景 × 深浅色，设置页四个标签 × 正常 / 出错 / 空，另抽查英文、玻璃主题和窄屏，检查溢出、文字对比度（不低于 4.5）、最小字号和原始键名。签到、模型勾选、改名、删除确认、登出确认、方向键切标签逐项操作过，接口为模拟。桌面端（深色主题、真实数据）重启后已核对：积分池四页、设置页四个标签、色带跳转、路由与模型展开、提示词复制。未在桌面端做：浅色主题、「需要处理」（当时没有异常路由），以及签到、开关、改名、删除、登出（会改动真实账号）。

1.0.37（ux-v77）：`npm run check` 在带与不带宿主 0.3.0-rc.4 依赖两种环境下均通过（49 秒），`check:imports`、`check:structure`、`verify:gate`、`verify:authless` 通过。内容拒答、流内额度帧、默认思考档均经真实回环代理验证；POST 重发用本机套接字在收完请求体后断开复现，改前 2 次、改后 1 次；同步脚本用临时仓库和离线假 GitHub API 验证 10 个场景，旧脚本有 7 个不通过。全仓 123 个脚本扫描未定义标识符，改前 1 处、改后 0 处。未做：桌面实例加载新版后的真机验收、真实 CodeArts 拒答场景、macOS。

1.0.36（ux-v76）：`npm run check` 全绿（新增 `check-trae-inference.mjs` 与 `check-lingxi.mjs`，并清理 `check-lingxi.mjs` 中的硬编码 UID）。Trae 恢复真机验收：直调 `createTraeClient`（`trae` 1506ms、`trae2` 1580ms）与重启宿主后经池代理 9130 入口两轮流式实测 `trae/deepseek-v4.1-flash`（首轮 `headerMs=873`，复测 `headerMs=670`）及 `trae2/deepseek-v4.1-flash`（首轮 `headerMs=660`，复测 `headerMs=562`）均返回 HTTP 200、正文 `OK`/`OK.` 与 `[DONE]`，`.pool-route.log` 全部记录 `attempt → served`，无 4011/伪限流；合并流量 `deepseek-v4.1-flash`（含 `effort=extra_high`）也已两次自然路由到 `route=trae` 并 `status=200` `served`。WPS 灵犀：14 个内置模型归一、推理档位映射、余额/分包/到期计算、签到解析与跨渠道并池合并均通过单元测试。

1.0.35（ux-v75）：`npm run check` 全绿（含 batch1 新增 lingxi 契约行与签到归一化用例）。真机 app-server（lingxi 222 / app_server 7.7.0，Windows）直调桥接：pro 两轮分别返回「收到」「2」，max 返回带 `reasoning_content` 的完整回答与 `usage`；经池代理回环实测 `/v1/chat/completions` 流式 3 轮均 200 且以 `[DONE]` 收尾，`hindsight-auto` 非流式聚合返回 200 `chat.completion`，未知模型 402。未做：macOS、真实智点扣费核对、UI 重载后人工核验。

1.0.34（ux-v74）：`npm run check`（18 项全通过，含 Trae 429/SSE/502 兼容与备用路由等头超时本地回环测试）与 `npm run check:imports` 均通过；隔离运行新版内核回放实测 Trae 限流错误返回 HTTP 429 与 `Retry-After: 60` 且未重复请求上游，并实测接入 4 条真实可用路由（WorkBuddy、CodeArts、DuMate、小浣熊）流式返回完整 `OK` 与 `[DONE]`。桌面 `ux-v73` 全量 84 个“路由 × 模型”组合实测中，44 个返回完整 `OK`（其中 6 个首字超 5s 的组合复测均降至 1.01–3.46s，1 次 DuMate 连接失败重试成功），8 个收到 Trae 上游限流，32 个被本地冷却拦截（未发往上游，标为未验证）。桌面实例待重载/重启以激活 ux-v74。

1.0.33 从 Git 暂存树生成安装包。Windows Node 22.20.0、WSL2 Ubuntu Node 24.12.0 解包运行 `npm run check`、导入自测和构建校验，覆盖 10 个冷启动场景。空环境跳过真实适配器，Windows 另用 dsh 0.3.0-rc.4 依赖运行全套测试及 `verify:gate`、`verify:authless`。React 18 严格模式验证上海与纽约时区、跨年、弹层焦点、筛选和单路请求。ZIP 和 npm 包均核对 109 个文件。未做 macOS、第三方账号登录、线上计费或限流压力测试。

## 灵感池

- 拆分 `forwardChat` 和 `PoolCreditsPanel`。
- 自定义路由支持单独设置代理。
- 精简 README（过时脚本名 `export-connect-credentials.mjs` 与白名单数量 30 已于 2026-12-24 深度优化中修正）。
- 渠道插件化（可选）。
- 积分到期日历。
- 启动后界面卡顿，待观察：12-22 21:26 重启后，约 5 分钟内点击和滚动要等几秒才刷新，后台服务进程在前两分钟用了约 90 秒 CPU，之后恢复。上一次重启没有这样，还不清楚是宿主、其他插件还是本插件引起。再出现时先记录是哪个进程在占 CPU，再逐个停用插件对照。
- 新渠道候选和旧自定义渠道去留，等确定优先级后再安排。

## 最近完成

- [x] 2026-12-27　**M5.1 驱动生命周期与故障隔离（refactor/v2）**　在 `ce36cb3` 上先复现 11 项失败及两处回环问题（替换失败后聊天返回 402、旧请求尚未完成就释放实例）。候选通过校验后同步交接，失败保留旧路由，异源同 key 拒绝后到者。可选驱动默认独立等待 8 秒，可用 `startTimeoutMs` 覆盖。注销或超时后只释放迟到实例，旧流结束后回收资源。生命周期 15/15、驱动端到端 3/3，宿主依赖下构建、`check`（33/33，89.52 秒，0 跳过）、`check:imports`（含传递边 0 违例）、`check:cold`（13 + 4）及 `verify` 通过。仅本地提交，未合并、同步或重载桌面宿主。

- [x] 2026-12-27　**M4 单路代理、积分到期日历、驱动注册（refactor/v2）**　自定义路由代理设置按槽位即时生效，日历按上海日期分组并剔除合成余额。只读驱动示例见 `scripts/fixtures/virtual-driver.js`。19 个分片构建通过，宿主依赖下 `check` 32/32（69.35 秒，0 跳过），含传递边的 `check:imports` 零违例，`check:cold` 与 `verify` 通过。回环测试覆盖三种代理协议，新视图已模拟验证。接力收尾完成代理校验、保存重试、日历筛选和套餐折叠。Edge 380px 中英文与深浅色 4 组通过，`scripts/check-m4.mjs`、`check-driver-e2e.mjs` 共 4 组通过。收尾构建、`check`（32/32，86.17 秒，0 跳过）、四层门禁、冷启动与 `verify` 全绿。证书由 OpenSSL 临时生成。仅本地提交，未合并、同步或发布。

- [x] 2026-12-26　**M3 面板与冷启动（refactor/v2）**　`lib/panel.js` 收至 3,341 字节，概览服务和其余服务的兼容入口已接通。前端 17 分片，模拟宿主 380px 深浅色 10 个场景无横向溢出。宿主依赖下 `npm run build:client`、`npm run check`（29/29，79.42 秒，零跳过）、`npm run check:imports`、`npm run check:cold`（13 个原场景及 4 个去重场景）通过。离线默认配置并发回放 120 秒，每 30 秒模拟 3 组面板读取及 1 次池状态查询，单秒 CPU 用时峰值从 172 降至 94 ms。桌面宿主仍需实测。

- [x] 2026-12-26　**M2 驱动层收口（refactor/v2）**　九类渠道全部经 `createDriverRoute` / `startDriverRoute` 注册：`lib/drivers/contract.js` 增可选 `start` 与 `specDriver()`，`lib/drivers/registry.js` 增 `startDriverRoute`（`start` 返回 `undefined` 表示条件不足先不挂），codearts/doubao/dumate/lingxi/xiaohuanxiong 在 provider 尾自登记，workbuddy/trae/qoder/custom 走 `specDriver` 保留 provider 内现算的路由规格，原生闸门（`maxInflight` / 开窗 / 超时）语义未改；`lib/drivers/legacy-adapter.js` 已删，`scripts/check-drivers.mjs` 增「legacy adapter fully removed」断言；`package.json` 的 `verify` 入口换成 `verify-uxv19-gate`、删 `verify:e2e`/`verify:net`，`files` 改为排除 `scripts/probes`，26 个 `probe-*.mjs` 已 `git mv` 到 `scripts/probes/`；另删除 6 个无入口孤儿脚本（`verify-uxv10`/`verify-uxv11-e2e`/`verify-uxv12-escape`/`verify-gemini-429`/`verify-gemini-429-e2e`/`gemini-oauth-login`）并清掉对应 `files` 排除项。宿主 0.3.0-rc.5 依赖下 `build:client`（12 分片 / 9067 行）与 `npm run check`（28/28 脚本）全绿，无跳过项。已实现、已验证并在 `refactor/v2` 本地提交；未推送远端，未做实机渠道调用。宿主重载后的目视验收见「下次从这里开始」。

- [x] 2026-12-26　**M1 四层架构与内核拆解（refactor/v2）**　落盘脱敏 `baseline-v1.0.50.md`，建立 `lib/drivers/`、`lib/core/` 与 `lib/state/` 并在 `lib/shared/pool.js`（1.9 KB）与 `lib/providers/pool/index.js`（24.9 KB）保留顶层 Facade；目录单次读取、`forwardChat` 流式重放边界、三份状态文件幂等迁移与原样回滚均已补齐单测。宿主 0.3.0-rc.5 依赖下 `build:client`、`check`（28/28 脚本、81/81 JS 语法）、`check:imports` 与 `check:cold`（13/13）全绿，无跳过项；未做实机渠道调用，未推送远端。
