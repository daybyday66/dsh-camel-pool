# 驼峰开发看板

更新于 2026-12-22 · 1.0.36（ux-v76）Trae 推理恢复与 WPS 灵犀增强已提交并同步至 GitHub main · [发布记录](./CHANGELOG.md) · [维护约定](./AGENTS.md)

## 下次从这里开始

1.0.36（ux-v76）Trae 推理 `X-Device-Id` 修复已完成宿主重启与池入口复测（`trae`、`trae2` 均 `attempt → served` 返回 `OK` 与 `[DONE]`），`check-trae-inference.mjs` 已接入 `npm run check`。下一步：在已加载 `ux-v76` 的桌面端继续核对 **WPS 灵犀渠道**（UI 卡片与模型选择器人工核验）以及 **宿主交互** 验收项。

## 正在做

- [ ] **WPS 灵犀渠道并入积分池**　已实现并真机验证桥接与池代理全链路（流式 / 非流式 / `hindsight-auto` 聚合），`npm run check` 全绿，本机 `connect-channels.json` 与 `connect-auth/lingxi.key` 已就位。剩余：桌面端 UI 卡片与模型选择器人工核验。
- [ ] **宿主交互**　待在已加载 ux-v76 的桌面实例核对单路刷新、真机预测、受限提示（429 / Retry-After）、未知余额卡片及七日健康度。等待正常使用产生的请求，再核对实际选路和到期恢复。

## 暂停

- [ ] **渠道和模型列表**　WorkBuddy 槽位、错误分类、模型合并及排序已有离线断言，待宿主验收。本轮开始时工作区已干净。

## 验收

1.0.36（ux-v76）：`npm run check` 全绿（新增 `check-trae-inference.mjs` 与 `check-lingxi.mjs`，并清理 `check-lingxi.mjs` 中的硬编码 UID）。Trae 恢复真机验收：直调 `createTraeClient`（`trae` 1506ms、`trae2` 1580ms）与重启宿主后经池代理 9130 入口两轮流式实测 `trae/deepseek-v4.1-flash`（首轮 `headerMs=873`，复测 `headerMs=670`）及 `trae2/deepseek-v4.1-flash`（首轮 `headerMs=660`，复测 `headerMs=562`）均返回 HTTP 200、正文 `OK`/`OK.` 与 `[DONE]`，`.pool-route.log` 全部记录 `attempt → served`，无 4011/伪限流；合并流量 `deepseek-v4.1-flash`（含 `effort=extra_high`）也已两次自然路由到 `route=trae` 并 `status=200` `served`。WPS 灵犀：14 个内置模型归一、推理档位映射、余额/分包/到期计算、签到解析与跨渠道并池合并均通过单元测试。

1.0.35（ux-v75）：`npm run check` 全绿（含 batch1 新增 lingxi 契约行与签到归一化用例）。真机 app-server（lingxi 222 / app_server 7.7.0，Windows）直调桥接：pro 两轮分别返回「收到」「2」，max 返回带 `reasoning_content` 的完整回答与 `usage`；经池代理回环实测 `/v1/chat/completions` 流式 3 轮均 200 且以 `[DONE]` 收尾，`hindsight-auto` 非流式聚合返回 200 `chat.completion`，未知模型 402。未做：macOS、真实智点扣费核对、UI 重载后人工核验。

1.0.34（ux-v74）：`npm run check`（18 项全通过，含 Trae 429/SSE/502 兼容与备用路由等头超时本地回环测试）与 `npm run check:imports` 均通过；隔离运行新版内核回放实测 Trae 限流错误返回 HTTP 429 与 `Retry-After: 60` 且未重复请求上游，并实测接入 4 条真实可用路由（WorkBuddy、CodeArts、DuMate、小浣熊）流式返回完整 `OK` 与 `[DONE]`。桌面 `ux-v73` 全量 84 个“路由 × 模型”组合实测中，44 个返回完整 `OK`（其中 6 个首字超 5s 的组合复测均降至 1.01–3.46s，1 次 DuMate 连接失败重试成功），8 个收到 Trae 上游限流，32 个被本地冷却拦截（未发往上游，标为未验证）。桌面实例待重载/重启以激活 ux-v74。

1.0.33 从 Git 暂存树生成安装包。Windows Node 22.20.0、WSL2 Ubuntu Node 24.12.0 解包运行 `npm run check`、导入自测和构建校验，覆盖 10 个冷启动场景。空环境跳过真实适配器，Windows 另用 dsh 0.3.0-rc.4 依赖运行全套测试及 `verify:gate`、`verify:authless`。React 18 严格模式验证上海与纽约时区、跨年、弹层焦点、筛选和单路请求。ZIP 和 npm 包均核对 109 个文件。未做 macOS、第三方账号登录、线上计费或限流压力测试。

## 灵感池

- 积分到期日历。
- 新渠道候选和旧自定义渠道去留，等确定优先级后再安排。

## 最近完成

- [x] 2026-12-22　**Trae 渠道恢复**　1.0.36 / ux-v76 已实现、验证、提交并同步。旧 `/api/agent/v3/llm_utils_chat` 仍可用，根因是池把 16 位 OAuth 注册设备号直接用作推理端 `X-Device-Id` 触发上游伪限流 4011；新增 `traeInferenceDeviceId(userId)` 派生稳定 15 位标识，保留认证设备/密钥与续期链路。新增 `scripts/check-trae-inference.mjs` 并接入 `npm run check`；直调客户端与重启宿主后的池入口（`trae`/`trae2`）均 `attempt → served` 返回 `OK` 与 `[DONE]`。

- [x] 2026-12-22　**WPS 灵犀并入积分池**　1.0.35 / ux-v75 已实现并验证。新增 `lib/providers/lingxi/index.js`（stdio JSON-RPC 桥 → OpenAI SSE，`lingxi-max` / `lingxi-pro`），接线注册表、HOOKED_PROVIDERS、refreshChannel、panel 卡片/签到归一化与 `mergedModelGroups` 白名单旁路。修了三个真机问题：订阅结束只有顶级通知（否则 180s 空闲超时）、重复登录 `ResourceConflict 40901`（同 sid 复用登录态）、每轮新开会话避免上下文串轮。真机池代理回环流式 / 非流式聚合 / 未知模型均符合预期。

- [x] 2026-12-21　**逐路模型实测与限流/等头优化**　1.0.34 / ux-v74 已实现并验证。桌面 `ux-v73` 完成 7 路由 / 26 模型 / 84 组合实测（44 OK、8 Trae 限流、32 本地冷却未验证；6 个慢组合复测首字 1.01–3.46s；1 次 DuMate 瞬时断连重试成功）。修复 Trae HTTP 429 与首帧限流保留为 429 及 `Retry-After`（兼容旧 502 包装），后台续期仅解除 `auth` 熔断，全限流时直接返回 429 与最早重试秒数，有可用备选时响应头等待由 120s 缩至 20s 并记录 `headerMs`/`probeMs`。已通过 `npm run check`、隔离回放及 4 路流式验证，桌面端待重载/重启加载 ux-v74。

- [x] 2026-12-21　**到期明细与路由容错**　1.0.33 / ux-v73 已实现并通过离线验收。见[发布记录](./CHANGELOG.md)，提交与同步状态以 Git main 为准。桌面实例待重启核验。

- [x] 2026-12-20　**小浣熊 60 分钟滚动开窗闸门与重启日志预热**　根据 `.pool-route.log` 全量统计（9/9 次 `200109` 发生在滚动 60m 第 51 次请求，3/3 次 `200113` 发生在滚动 1m 第 14 次），在池层扩展多窗口开窗闸门（`route.openWindows`）与最长窗口保留、`registerPoolRoute` 注册长窗口路由时从 `.pool-route.log` 尾部回填 `attempt` 时间戳，并在小浣熊路由增加默认 `45 次/60 分钟` 滚动上限（保留 `8 次/60 秒` 短窗，环境变量可调可关）。待热重载并观察本轮 3 小时上游受限到期后的表现。
