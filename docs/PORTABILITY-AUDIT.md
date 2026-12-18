# GitHub 发布前通用性审计

基线为 2026-12-18 的 1.0.32 工作树（HEAD 7aa6abf 加当时的本地改动）。行号均指修改前，便于核对原问题。按 Git 跟踪文件及未忽略的新文件扫描 146 个文件，包括生成的前端、vendor、清单、开发工具和历史文档。另检查实际打包清单、被忽略的备份及本机依赖来源。历史发布记录中的路径举例不参与执行。

## 1. 个人环境与硬编码

| 原位置 | 风险 | 处理方案 |
| --- | --- | --- |
| lib/providers/pool/routes-builtin.js:26,235–265 | 百炼将任意用户的请求发到固定工作区。余额探测碰两个无关端口 | 使用公共端点，允许显式指定原工作区。余额只用已知回环地址，无插件时保留 BSS 回退 |
| lib/panel.js:691–741, scripts/workbuddy-login.mjs:22, scripts/verify-uxv14-live.mjs:26–52 | 多处对宿主端口的猜测不一致，重载后可能串实例 | 从请求或环境解析并校验回环端口，无地址时跳过，不向猜测的服务转发会话 |
| lib/index.js:79,246, lib/providers/codearts/index.js:82–87, credits.js:262, scripts/export-trae-plain.mjs:698,797 | 子进程和 CodeArts 在宿主注入前选用另一目录，导致导出后找不到凭据 | 统一家目录解析，传给子进程及 vendor 的路径参数 |
| lib/channel-registry.js:140–151,342–370, lib/providers/workbuddy/variants-CnrmSn0Q.js:3901 | 默认槽位有个人化注释，首次写死默认表会阻止旧凭据自动发现 | 保留既有槽位、显式空表与孤儿收纳语义，首次配置区分默认和人工管理 |
| lib/providers/dumate/index.js:77–79,300–324,476, lib/providers/xiaohuanxiong/index.js:9,34 | 本地目录、回环端口和特定桌面用户约定不可迁移 | 提供路径和端口覆盖，探测系统目录，未安装时返回未登录或离线 |
| scripts/probe-apikey-*.mjs:6–9, probe-ca-*.mjs:3–30, probe-models-list.mjs:6–7, gemini-oauth-login.mjs:29–38, gh-push.mjs:41–49,72 起, AGENTS.md:26–33,45 | 维护脚本写死用户目录、代理和控制端口，发布工具假设定制网络 | 改为按需配置和显式启用，隔离在线诊断与发布命令 |
| scripts/probe-ca-node-token.mjs:49–50, scripts/probe-ca-nodes-v2.mjs:25 | 历史诊断代码含 OAuth 客户端常量，复制代码会共用同一配置 | 使用 GEMINI_CLIENT_ID 和 GEMINI_CLIENT_SECRET，缺少配置时跳过。只处理当前源码，未重写 Git 历史 |
| lib/providers/pool/index.js:125–141 | 旧回环令牌常量用于升级识别，明文留在源码可能被当成默认凭据 | 仅保留摘要用于迁移。继续复用每个实例的随机令牌和显式设置 |

## 2. 可选渠道与钩子

| 原位置 | 风险 | 处理方案 |
| --- | --- | --- |
| lib/index.js:48–61,146–175, lib/providers/workbuddy/variants-CnrmSn0Q.js:4–5, lib/providers/{trae,qoder,workbuddy,pool}/index.js:1–34 | 静态依赖先于各 apply 的 try/catch 解析，单项 API 变动可能阻断整包 | 分离宿主能力检测、渠道加载与注册。核心能力缺失时说明限制，保留面板 |
| lib/providers/pool/index.js:1441–1515, lib/providers/pool/routes-builtin.js:43–60,257 起 | 无凭据仍创建路由、探测桌面进程或余额，单渠道配置下有无关噪音 | 按注册表、配置与实际凭据决定激活，保留登录入口和可用的老配置 |
| lib/panel.js:942–987,2220–2279, lib/providers/{trae,qoder,workbuddy}/index.js:3036,3237,2447 | 缺失可选服务或异步注入失败会中断后续注册。重试任务需防未处理拒绝 | 保护可选服务访问和异步回调，分别处理路由失败、未配置与服务不可用 |

## 3. 依赖与交付

| 原位置 | 风险 | 处理方案 |
| --- | --- | --- |
| package.json:33–74,115 起, lib/shared/net-rescue.js:102, scripts/probe-*.mjs | undici 未声明。构建脚本随包发布但 src 缺席，工作树备份可能混入包 | 声明可选依赖并验证内置回退，校验包内文件及源码构建一致性 |
| lib/providers/pool/index.js 导入 stream-reader.js, package.json:35–36 | stream-reader.js、scripts/check-batch1.mjs 与 scripts/batch1/ 在磁盘上但未跟踪，单独提交引用方将断链 | 核查本次交付文件清单，使用干净副本测试，发布前将所需新增文件一并纳入 |
| scripts/_hostdeps-hooks.mjs:20–28, scripts/verify-uxv10.mjs:9, verify-uxv11-e2e.mjs:73, verify-uxv12-escape.mjs:24, verify-gemini-429*.mjs:45–50 | 借用其它插件和临时解包目录，历史验证依赖已移除的 Gemini | 仅按显式路径解析，旧脚本预检后说明跳过，主冷启动用例不得跳过 |
| scripts/export-trae-plain.mjs:307–363, lib/providers/qoder/desktop-vault.js:66–140 | 导出目录借助 Python，DPAPI 依赖 Windows。未安装时部分能力受限 | 优先内置能力，保留可选回退，标明平台边界 |

## 4. 冷启动与状态

| 原位置 | 风险 | 处理方案 |
| --- | --- | --- |
| lib/shared/dsh-home.js:36–74, lib/channel-registry.js:46–52,375–409, lib/shared/usage.js:80, lib/shared/pool.js:1511,2093, lib/providers/pool/index.js:131 | 缺少解析器时可能把账本、日志和密钥写进项目目录。空目录依赖后续操作才创建 | 提前确认目录，缺失时安全初始化，已有或异常文件不覆盖，避免在 cwd 保存状态 |
| lib/shared/usage.js:165–189,262–288, lib/panel.js:778–817 | JSON 可解析但嵌套为 null、数组或字符串时可能崩溃、丢账或产生错误统计 | 按层校验并保留有效项，补测重启、空文件和损坏状态 |
| lib/providers/pool/index.js:125,145–155,737–742, lib/panel.js:2234–2279 | 非法端口可能使池启动失败，重复加载需确保清理计时器、监听与状态 | 校验范围，保留端口冲突回退，测试加载与卸载 |

## 5. 平台与版本

| 原位置 | 风险 | 处理方案 |
| --- | --- | --- |
| lib/providers/doubao/bridge.js:47–62,225–239, scripts/export-trae-plain.mjs:163–206, lib/providers/dumate/index.js:353–365 | 浏览器、桌面配置、盘符和 PowerShell 探测有平台限制 | path 拼接，系统目录与显式覆盖，平台专用步骤仅在适用时运行 |
| src/client/entry.js:10–12,75–104, src/client/contributions/{panel,workbuddy,trae,qoder,pool-credits}.js:1693,1738,337,398,2530 | slots、locale、modelDirectories 版本差异影响其他贡献，延迟注册时外层捕获已失效 | 检测可用钩子，保留可用入口和渲染边界，重建 lib/client.js |
| scripts/check-imports.mjs 自测分支, README.md:62,76,330–346,390 起, cordis.patch.yml:8–15 | CRLF 影响自测。安装说明假设旧插件和原有 profile，部分凭据示例和 _tools 自检命令过时 | 跨换行自测，区分新安装、升级、可选组件与开发环境 |

复现基线时，从无 node_modules 的副本直接导入 lib/index.js，首先遇到 @deepseek-ai/dsh-home-paths 无法解析。该实验用于暴露加载顺序问题，独立 Node 不能代替 dsh 提供实际模型适配器和 Web UI。

## 实施结果与复验

- 注册表使用独占创建，旧数据、显式空表与历史槽位按原语义读取。路径解析器存在但故障时，提示设置 `DSH_HOME`，避免写入别的实例。缺少渠道、余额扩展或设置写入能力时，其余入口可用。
- 发行包有 108 个文件。逐一按字节对照源码。以 Node 模块解析静态引用，配合字面量动态导入、require 和运行时脚本检查，未发现遗漏的内部文件或未声明的外部包。前端构建源、流式读取器和测试辅助模块在包内。忽略备份、历史探针和线上调试脚本。
- Windows 和 WSL2 Ubuntu 均以 Node.js 22.20.0 在临时目录解包执行 `npm run check`。10 个冷启动场景全部通过，覆盖全新用户、重启、异常状态、单个匿名路由、显式空表、局部模块缺失、宿主包缺失、端口占用、纯内存令牌和快速卸载重载。在用配置、外网和真实登录均不参与。
- 不带宿主包时，原有核心测试跳过真实适配器。无 Git 元数据的发布包跳过索引检查。Windows 另以 `DSH_HOST_DEPS_DIR` 指向 dsh 0.3.0-rc.3 运行库，执行全套检查、`check:imports`、`verify:gate` 和 `verify:authless`。测试中的宿主上下文和上游响应由本地模拟。
- 项目原目录另通过 `npm run check`、`git diff --check`、`node scripts/check-index-fresh.mjs --strict` 和前端构建一致性检查。原目录打包预检和干净目录发行包的文件清单与 SHA-1 一致。
- macOS 只核对代码路径。未验证桌面实际装载、第三方登录、真实计费、线上签到或全部宿主版本。升版及专有百炼端点设置见 [README](../README.md#安装与上线)。

### 二次自检

下表行号以首轮优化完成后的工作树为准。回归测试见 [check-cold-start.mjs](../scripts/check-cold-start.mjs)。

| 复查位置 | 发现及修正 | 复验 |
| --- | --- | --- |
| lib/providers/pool/index.js:701,728,1524 | `random` 模式仍写入令牌，提前卸载被报为启动失败。仅持久模式写端点，主动停止后不再误报 | 随机令牌不写盘，默认模式重启保留令牌。指定已占端口仍能启动，快速卸载后可重新挂载 |
| lib/index.js:170, lib/shared/host.js:8,18 | 服务属性访问抛错可能打断挂载，延迟注入的异步失败可能漏接。对访问和回调分别做保护 | 模型服务读取抛错时仍可请求面板，缺少扩展时测试进程无未处理拒绝 |
| lib/index.js:181, lib/shared/net-rescue.js:587 | 卸载后全局 fetch 包装仍然生效。改为共享计数，最后一个挂载退出时解除包装 | 关闭包装、重叠挂载、重复卸载和第三方后续包装均通过 |
| lib/shared/http.js:29–45,91–112, lib/shared/net-rescue.js:245, lib/panel.js:684–702,1517 | 裸 IPv6 被误解成端口 1，IPv6 回环被改为 IPv4，环境端口可能覆盖请求地址。按连接、Host、已知地址选择，换地址时清空旧会话头 | Windows 和 Linux 分别使用内置 HTTP 客户端访问真实 IPv6 回环服务，均返回 200。无端口和非法 Host 不参与地址选择 |
| scripts/workbuddy-login.mjs:20–24,36 | 端口参数写在槽位前时取错槽位，连接失败时显示原始异常。分离参数并补充连接提示 | 测试通过模拟槽位验证 `--port <端口> workbuddy99 --url-only`，没有调用真实账号 |

### GitHub 发布前核对

本次保留原工作树和版本号，没有提交或上传。原有未跟踪的 `lib/providers/pool/stream-reader.js`、`scripts/check-batch1.mjs`、`scripts/batch1/` 和 `scripts/panel-actions.mjs` 是运行或校验所需文件。本次还新增 `lib/shared/host.js`、`scripts/check-cold-start.mjs`、`scripts/probe-config.mjs` 和本报告。发布源码时须一并收录。请勿用仅包含已跟踪文件的差异代替发行包。Git 历史未做清理，若旧探针中的 OAuth 值属于私密凭据，发布前应核查并轮换。
