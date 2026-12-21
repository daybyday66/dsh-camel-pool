# 驼峰开发看板

更新于 2026-12-22 · WPS 灵犀渠道并入积分池 · [发布记录](./CHANGELOG.md) · [维护约定](./AGENTS.md)

## 下次从这里开始

确认驼峰设置页页脚内核为 ux-v75（1.0.35 已提交并同步到 GitHub `main`，待桌面端重载或重启以加载新版）。重载后在 `~/.dsh/connect-channels.json` 追加 `{ "id":"lingxi","kind":"lingxi","displayName":"WPS 灵犀" }`，把桌面端登录后的 `wps_sid` 值贴进 `~/.dsh/connect-auth/lingxi.key`（或设 `DSH_LINGXI_WPS_SID`），打开渠道中心核对 WPS 灵犀是否显示已登录、模型库是否出现 `lingxi-max` / `lingxi-pro`，再各发一轮流式对话。宿主交互一项（见「正在做」）仍待自然使用核对。

## 正在做

- [ ] **WPS 灵犀渠道并入积分池**　已实现并真机验证桥接与池代理全链路（流式 / 非流式 / `hindsight-auto` 聚合），`npm run check` 全绿。剩余：本机注册表还没有 lingxi 条目（需手改 `connect-channels.json` 与 `connect-auth/lingxi.key`），以及桌面端重载后在 UI 上核对渠道卡片与模型选择器。
- [ ] **宿主交互**　待在已加载 ux-v74 的桌面实例核对单路刷新、真机预测、受限提示（429 / Retry-After）、未知余额卡片及七日健康度。等待正常使用产生的请求，再核对实际选路和到期恢复。

## 暂停

- [ ] **渠道和模型列表**　WorkBuddy 槽位、错误分类、模型合并及排序已有离线断言，待宿主验收。本轮开始时工作区已干净。

## 验收

1.0.35（ux-v75）：`npm run check` 全绿（含 batch1 新增 lingxi 契约行与签到归一化用例）。真机 app-server（lingxi 222 / app_server 7.7.0，Windows）直调桥接：pro 两轮分别返回「收到」「2」，max 返回带 `reasoning_content` 的完整回答与 `usage`；经池代理回环实测 `/v1/chat/completions` 流式 3 轮均 200 且以 `[DONE]` 收尾，`hindsight-auto` 非流式聚合返回 200 `chat.completion`，未知模型 402。未做：macOS、真实智点扣费核对、UI 重载后人工核验。

1.0.34（ux-v74）：`npm run check`（18 项全通过，含 Trae 429/SSE/502 兼容与备用路由等头超时本地回环测试）与 `npm run check:imports` 均通过；隔离运行新版内核回放实测 Trae 限流错误返回 HTTP 429 与 `Retry-After: 60` 且未重复请求上游，并实测接入 4 条真实可用路由（WorkBuddy、CodeArts、DuMate、小浣熊）流式返回完整 `OK` 与 `[DONE]`。桌面 `ux-v73` 全量 84 个“路由 × 模型”组合实测中，44 个返回完整 `OK`（其中 6 个首字超 5s 的组合复测均降至 1.01–3.46s，1 次 DuMate 连接失败重试成功），8 个收到 Trae 上游限流，32 个被本地冷却拦截（未发往上游，标为未验证）。桌面实例待重载/重启以激活 ux-v74。

1.0.33 从 Git 暂存树生成安装包。Windows Node 22.20.0、WSL2 Ubuntu Node 24.12.0 解包运行 `npm run check`、导入自测和构建校验，覆盖 10 个冷启动场景。空环境跳过真实适配器，Windows 另用 dsh 0.3.0-rc.4 依赖运行全套测试及 `verify:gate`、`verify:authless`。React 18 严格模式验证上海与纽约时区、跨年、弹层焦点、筛选和单路请求。ZIP 和 npm 包均核对 109 个文件。未做 macOS、第三方账号登录、线上计费或限流压力测试。

## 灵感池

- 积分到期日历。
- 新渠道候选和旧自定义渠道去留，等确定优先级后再安排。

## 最近完成

- [x] 2026-12-22　**WPS 灵犀并入积分池**　1.0.35 / ux-v75 已实现并验证。新增 `lib/providers/lingxi/index.js`（stdio JSON-RPC 桥 → OpenAI SSE，`lingxi-max` / `lingxi-pro`），接线注册表、HOOKED_PROVIDERS、refreshChannel、panel 卡片/签到归一化与 `mergedModelGroups` 白名单旁路。修了三个真机问题：订阅结束只有顶级通知（否则 180s 空闲超时）、重复登录 `ResourceConflict 40901`（同 sid 复用登录态）、每轮新开会话避免上下文串轮。真机池代理回环流式 / 非流式聚合 / 未知模型均符合预期。

- [x] 2026-12-21　**逐路模型实测与限流/等头优化**　1.0.34 / ux-v74 已实现并验证。桌面 `ux-v73` 完成 7 路由 / 26 模型 / 84 组合实测（44 OK、8 Trae 限流、32 本地冷却未验证；6 个慢组合复测首字 1.01–3.46s；1 次 DuMate 瞬时断连重试成功）。修复 Trae HTTP 429 与首帧限流保留为 429 及 `Retry-After`（兼容旧 502 包装），后台续期仅解除 `auth` 熔断，全限流时直接返回 429 与最早重试秒数，有可用备选时响应头等待由 120s 缩至 20s 并记录 `headerMs`/`probeMs`。已通过 `npm run check`、隔离回放及 4 路流式验证，桌面端待重载/重启加载 ux-v74。

- [x] 2026-12-21　**到期明细与路由容错**　1.0.33 / ux-v73 已实现并通过离线验收。见[发布记录](./CHANGELOG.md)，提交与同步状态以 Git main 为准。桌面实例待重启核验。

- [x] 2026-12-20　**小浣熊 60 分钟滚动开窗闸门与重启日志预热**　根据 `.pool-route.log` 全量统计（9/9 次 `200109` 发生在滚动 60m 第 51 次请求，3/3 次 `200113` 发生在滚动 1m 第 14 次），在池层扩展多窗口开窗闸门（`route.openWindows`）与最长窗口保留、`registerPoolRoute` 注册长窗口路由时从 `.pool-route.log` 尾部回填 `attempt` 时间戳，并在小浣熊路由增加默认 `45 次/60 分钟` 滚动上限（保留 `8 次/60 秒` 短窗，环境变量可调可关）。待热重载并观察本轮 3 小时上游受限到期后的表现。
- [x] 2026-12-20　**快速扫描优化与 t90351 面板前后端加固**　① 补齐 `dumate` / `xiaohuanxiong` 的 `setExternalHidden`/`setPickerHidden` 与 `route.hidden()` 接线并挂入 `HOOKED_PROVIDERS`；② 修复 `lib/panel.js` 新建槽位残留凭据漏检（`candidatePaths(id, kind)`）并消除 `hubChannels`/`GET /auth` 重复查表、为回环会话头加 12h TTL 与 401/403 失效清理、为设置数组加边界、给 `GET /auth` 补 `try/catch` 并为删除渠道加原子回滚；③ 客户端隔离 `workbuddy.js` 的 `react/jsx-runtime`、全包统一 React 17 `useExternalStoreCompat` 降级与共享上海日期/自定义路由校验、补 `AuthSection` 卸载守卫与表单重置、`useUsage`/`workbuddy` 可见性节流刷新、弹窗拦截与终态轮询错误提示及 `PoolUsageSection` 悬停重渲 memo；④ 清理仓库 `Microsoft/` 与 4 份历史 `.bak-*` 并更新 `.gitignore`。已重建 `lib/client.js` 并通过 `npm run check`（含 `check-hardening` 新增三组回归）与 `npm run check:imports`，已提交并同步，未热重载。
- [x] 2026-12-19　**小浣熊流内限流与出站标识**　流内 `200109`/`200113` 在开流前与开流后两条路径都按业务码归类并记日志：前者静默换路，后者不打断本轮、下一轮换路。小浣熊出站带官方口径的四个诊断头，不伪造设备指纹、不改 UA。另有默认 8 次/60 秒的池层开窗闸门，可用环境变量调整或关闭。均为本地策略，不保证免 200109。已提交并同步，未热重载。
