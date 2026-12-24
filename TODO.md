# 驼峰开发看板

更新于 2026-12-24 · 工作区有未提交改动：Trae 改走 `/api/agent/v5/generate`（已真机可用）、Trae 超长会话本地压缩、小浣熊调用安全化（已热重载生效），都还没提交/同步 GitHub · [发布记录](./CHANGELOG.md) · [维护约定](./AGENTS.md)

## 下次从这里开始

小浣熊账号级暂停到 2026-12-23 22:53（本地）自然到期。到期后先看 `~/.dsh/.pool-route.log` 有没有新的 `attempt:xiaohuanxiong`：应只有一笔、间隔 ≥12 秒、且不连续；同时 `GET http://127.0.0.1:5850/v1/quota` 里 xiaohuanxiong 的 `cooldownUntil` 已消失。然后按「正在做」第一条验收派活。

Trae：`trae`/`trae2` 已在新通道上 `attempt → served 200`（热重载后 5 次全成），剩下重启桌面端复验一次并补 CHANGELOG 段。

以下是 ux-v83 留下的观察项。当天的签到积分用完后打开设置页 CodeArts，预期账号行只剩「套餐周期至 2027-01-03」。下次遇到断网时看积分池面板，预期刚启动、没有历史余额的路由标「连不上」，有历史余额的标「离线 · 时间」，下面都是中文原因；恢复网络后余额自动回来。再看 `.codearts-usage.json`：12-23 起用过 CodeArts 后，预期同时保留 12-22 和当天的记录。然后正常使用 CodeArts，查 `.pool-route.log`：连续两次 `stream-content_filter` 后应出现 `content-pause`，随后同一模型先走其他路由。

## 正在做

- [ ] **自定义路由的余额探针（AStudio）**　2026-12-24 已实现并真机验证：新增 `lib/providers/pool/custom-credits.js`，按注册表条目的 `creditsProbe` 分派；目前只有 `astron`（讯飞 AStudio），读客户端 `<userdata>/astron-session.json` 拼四键 Cookie 打 `points/balance`。池侧 `createCustomRoute` 只在声明了探针时挂 `credits()`（不声明就与改动前逐字一致），面板侧 `probeCustomChannel` 改为 async、同样只有声明了探针才问余额。实测 `/v1/quota` 里 astudio 由 `balance: null` 变 `1308`，总额 17 165 → 18 577；面板 `probeChannel` 与池侧读数一致；`npm run check` 全绿。剩余：在桌面端积分池面板按一次刷新，确认 AStudio 那一行显示「1308 / 1400」与 2027-01-13 到期。

- [ ] **Trae 超长会话 4026**　2026-12-24 已定位并修复：v5 是 fresh 请求（`history_id_list` 为空），内联 transcript 涨到约 180 万字符时上游返回 `4026: no consumed history prefix available for compaction`。现在发送前按预算压缩（默认 12 万字符，`DSH_TRAE_TRANSCRIPT_MAX_CHARS` 可调）：保留首条用户消息与最近尾部轮次，中段留 `...(earlier history compacted)...`；单轮超长消息保留头 60% + 尾 40%。`check-trae-inference.mjs` 新增压缩断言，9 组全 PASS；真机复测 90 轮/180 万字符由 502 变 200（1835ms），40k/120k system + 90 轮同样 200。剩余：重启桌面端让宿主加载新代码，再跑一次原来那类超大会话确认池日志里不再出现 4026。

- [ ] **小浣熊调用安全化**　2026-12-23 已实现并离线全绿（`npm run check`）。串行 `maxInflight=1` + 最小间隔 12 秒 + 短窗 4 次/60 秒 + 小时窗 20 次/60 分钟；`account-restricted`（200109，本地 3 小时）落盘到 `$DSH_HOME/.pool-account-holds.json`，热重载/重启按剩余时长恢复，状态文件缺失时从 `.pool-route.log` 重建，面板「解除冷却」会作废磁盘记录并记 `dismissed`；受限期间连余额/账单/签到都不打上游；`credits()`/`xiaohuanxiongStatus()` 加 60 秒缓存与单飞；`x-client-version` 兜底 1.3.3 → 1.3.6。已热重载：`12:46:47.866Z account-hold-restore route=xiaohuanxiong source=log leftMs≈2.1h`，之后无任何 `attempt:xiaohuanxiong`，`/v1/quota` 里 `cooldownUntil` 为 14:53:23Z（本地 22:53）。剩余：解限后观察是否只探测一次、12 秒节拍是否被池层记录成 `route-skip open-window-full`；待用户确认后提交并 `npm run sync`。

- [ ] **本机额度接口与派活入口**　1.0.44 / ux-v84 已实现：`lib/providers/pool/local-api.js` 新增 `/v1/quota` 和 `/v1/delegate`，`scripts/check-local-api.mjs` 已并入 `npm run check`。已用临时 DSH_HOME、真实 dsh 0.3.0-rc.4、真实 MCP 桥和假模型验证派活、接着派、停止和白名单拒绝。剩余：重启桌面版 dsh 后真机核对额度，并在白名单目录里派一件只回一句话的活，预期 `GET` 依次返回 `running`、`done` 和正文。

- [ ] **WPS 灵犀渠道并入积分池**　已实现并真机验证桥接与池代理全链路（流式 / 非流式 / `hindsight-auto` 聚合），`npm run check` 全绿，本机 `connect-channels.json` 与 `connect-auth/lingxi.key` 已就位。桌面端渠道卡片已核对（签到状态、余额、模型数量显示正常）。剩余：在对话的模型选择器里选用灵犀模型。
- [ ] **宿主交互**　桌面端已核对积分预测。待核对单路刷新、受限提示（429 / Retry-After）、未知余额卡片。七日健康度的明细已在桌面端看过。等待正常使用产生的请求，再核对实际选路和到期恢复。

## 暂停

- [ ] **Trae 偶发 429**　只读核验结论：设备号修复有效，仍有少量上游拒绝，暂不改代码。12-22 修复加载前两槽共 62 次 429，加载后 6 次全部成功；17:38 `trae` 有 2 个同时发出的请求被上游拒绝（都有实际往返，不是本地冷却拦截）。样本太少，分不清是真限流还是并发触发。继续条件：修复后再积累约 30 次 `attempt`，按「是否并发」分组看 429 比例，并发明显偏高再给 Trae 加单路并发上限。

- [ ] **渠道和模型列表**　WorkBuddy 槽位、错误分类、模型合并及排序已有离线断言，待宿主验收。本轮开始时工作区已干净。

## 验收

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

- 按近期成功率和首字耗时选路。
- ESLint `no-undef` 与 CI，防止再出现未定义调用。
- 拆分 `forwardChat` 和 `PoolCreditsPanel`。
- 自定义路由支持单独设置代理。
- 文档清理：`panel.js`、`trae/index.js` 提到不存在的 `export-connect-credentials.mjs`；白名单数量实际 30，README 写 26、`lib/index.js` 注释写 22；精简 README。
- 渠道插件化（可选）。
- 积分到期日历。
- 启动后界面卡顿，待观察：12-22 21:26 重启后，约 5 分钟内点击和滚动要等几秒才刷新，后台服务进程在前两分钟用了约 90 秒 CPU，之后恢复。上一次重启没有这样，还不清楚是宿主、其他插件还是本插件引起。再出现时先记录是哪个进程在占 CPU，再逐个停用插件对照。
- 新渠道候选和旧自定义渠道去留，等确定优先级后再安排。

## 最近完成

- [x] 2026-12-22　**桌面核对与修复**　1.0.39 / ux-v79 已实现并通过离线验收。桌面端核对 ux-v78 后修复 CodeArts 账本重启清空、零点到期误写成明天、缓存命中率重复计算、已登录渠道的误导警告。重启后在桌面端核对生效，并在 1.0.40 / ux-v80 补上认证页冷启动超时、隐形昵称和健康度截断三处，ux-v80 已在桌面端核对生效。核对时遇到断网，1.0.41 / ux-v81 把提示改成中文，桌面端已加载核对，真实断网未测。1.0.42 / ux-v82 修正 CodeArts 设置页的到期日，1.0.43 / ux-v83 补上总额和进度条，桌面端已加载核对。见[发布记录](./CHANGELOG.md)。

- [x] 2026-12-22　**界面改版**　1.0.38 / ux-v78 已实现并通过离线验收。概览按扣费先后显示余额色带，异常集中到「需要处理」，设置页改成一层标签，样式对齐宿主。顺带修复 WorkBuddy 设置页显示原始键名、卡片内容被裁、保存失败误报成签到失败。接口与选路不变。见[发布记录](./CHANGELOG.md)。桌面端已重启加载并核对。

- [x] 2026-12-22　**稳定性六项**　1.0.37 / ux-v77 已实现并通过离线验收。内容拒答按「路由 + 模型」暂停（2 次起，3 分钟后升到 5 分钟）、POST 只在确定没发出时重试且默认不接管全局 `fetch`、同步脚本不再覆盖远端并限定 `main` 与推前自检、补回默认思考档、流内额度错误按帧解析、Trae 429 只读核验。见[发布记录](./CHANGELOG.md)。桌面端已随 ux-v78 加载，真实拒答场景待出现。

- [x] 2026-12-22　**Trae 渠道恢复**　1.0.36 / ux-v76 已实现、验证、提交并同步。旧 `/api/agent/v3/llm_utils_chat` 仍可用，根因是池把 16 位 OAuth 注册设备号直接用作推理端 `X-Device-Id` 触发上游伪限流 4011；新增 `traeInferenceDeviceId(userId)` 派生稳定 15 位标识，保留认证设备/密钥与续期链路。新增 `scripts/check-trae-inference.mjs` 并接入 `npm run check`；直调客户端与重启宿主后的池入口（`trae`/`trae2`）均 `attempt → served` 返回 `OK` 与 `[DONE]`。

- [x] 2026-12-22　**WPS 灵犀并入积分池**　1.0.35 / ux-v75 已实现并验证。新增 `lib/providers/lingxi/index.js`（stdio JSON-RPC 桥 → OpenAI SSE，`lingxi-max` / `lingxi-pro`），接线注册表、HOOKED_PROVIDERS、refreshChannel、panel 卡片/签到归一化与 `mergedModelGroups` 白名单旁路。修了三个真机问题：订阅结束只有顶级通知（否则 180s 空闲超时）、重复登录 `ResourceConflict 40901`（同 sid 复用登录态）、每轮新开会话避免上下文串轮。真机池代理回环流式 / 非流式聚合 / 未知模型均符合预期。
