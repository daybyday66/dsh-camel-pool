# M7 离线测量、生命周期与长稳

R3.1 基于 `48eadd7`，R2 基于 `0e629d1`，沿用 R1 的隔离与源码校验。固定导出树 A 为 `ce36cb307e3590aa6aa2b3d2690039187d2a5fe9`，B 为 `ac79bf8d02ec309926e61bf5e48ba9ae43507f14`。B03 要另记**本次干净检出的完整提交**。B 的原始测试在真实 Undici 8 上有失败记录，不能回填通过。

## 2.0.0 正式版验收

使用独立的 `refactor/v2` 检出，确认 `2.0.0 / ux-v94`、完整 SHA、Git 树和干净状态。沿用下方的宿主边界与 RC3 回归。仅在仓库外新工具副本中固定 `lib/identity.mjs` 的 B 和 `rollback/safety.mjs` 的目标到正式提交，记录两处替换与摘要。A 和旧版标签不变。为本次验收新建数据目录，不复用历史轮次。

1. 先跑隔离预检、五条回归、短测、干净打包与解包、生命周期和回退。对照 RC3 清单逐文件解释差异。用隔离桌面核对实载包和退出清理。
2. H02 关闭插件、空表、多路静置、多路交互各 5 次，每次至少 120 秒。区分首次打开面板、后续切页和可见性，记录动作至第二次动画帧回调的中位数、最差值及缺测。缺失回调不得以超时值充当绘制耗时。
3. 性能与长稳严格串行。首测 60 轮，每轮 120 秒。触发复测的格另跑 5 对。排空后运行 15 分钟长稳，最后同一提交完成 K04 和摘要复核。所有历史失败和重试单列。原版评审的技术目标为离线 26/26、含桌面 34/34，V01–V03 待维护者确认，O01–O04 保持观察。

## RC3 复验

沿用下方 RC2 的宿主版本、独立检出和装包核验。RC3 冻结后重新核对包内文件、版本与 `ux-v93`。旧的固定 SHA 脚本只验证其指定版本。为 RC3 复跑回退与短测时，在独立工具副本把目标固定到 RC3 的完整 SHA，保留旧版参照、完整性检查和隔离限制。长时配对与长稳须另行实测，不能用历史通过项代替。

- H06 用 `POST /plugins/dsh-connect/auth` 及 `{ "op": "refresh", "channel": "<合成槽位>" }`。校验 HTTP 200、业务结果、模型来源、目录回读与对照槽位。400、404 不能作为刷新成功。离线回归见 `scripts/check-proxy-settings.mjs`。
- H07 对只读驱动和托管路由同时加入合成身份私有字段。两条状态、日历、配额和日志的命中数都必须为零。验证共享钱包单次计入，冲突提醒正确，原缓存保持不变。离线回归见 `scripts/check-driver-e2e.mjs`。

## dsh 0.4.0-rc.1 和 0.4.0-rc.2 的离线核验

用独立检出和已核对的宿主依赖副本，在隔离的 HOME、DSH_HOME 和临时目录中运行。将 `DSH_HOST_DEPS_DIR` 指向该副本的绝对 `node_modules` 路径，将 `$unpacked` 指向 K01 解出的 `package` 目录。使用与目标宿主匹配的 Node 24。无需启动桌面或创建版本豁免。

```powershell
node --experimental-import-meta-resolve tools/acceptance/verify-host.mjs . --profile=0.4.0-rc.1
if ($LASTEXITCODE) { throw '源码依赖校验失败' }
node --experimental-import-meta-resolve tools/acceptance/verify-host.mjs $unpacked --profile=0.4.0-rc.1
if ($LASTEXITCODE) { throw '解包依赖校验失败' }
node --experimental-vm-modules tools/acceptance/package/verify-dsh04.mjs $unpacked
if ($LASTEXITCODE) { throw '宿主加载或版本边界校验失败' }
```

核验 0.4.0-rc.2 时，将上面两条命令中的宿主参数换成 `--profile=0.4.0-rc.2` 并切换至对应依赖副本。两个版本共用相同的入口摘要，按所选宿主逐包核对版本。

B03 新参数固定七个运行依赖的版本和入口摘要，省略时仍按旧宿主表核对。加载测试用宿主 `dsh-app-boot` 读取一次性 profile，检查插件层、补丁内容、七项依赖逐个移除目标版本的结果及相邻版本拒绝。K02/K03 中需要解析测试计数的子进程显式指定 TAP。用旧版 kit 扫描五命令日志时也要为 Node 24 指定 `--test-reporter=tap`。

历史 P/L/R、K04 的固定提交与结果不变。复用须另列包差异、原实测 SHA 和本次专项结果，不能用新提交覆盖旧回执。

## 复跑隔离负例和 A/B 诊断

在仓库根使用 PowerShell 7、Node 22.20。先运行单测。下例在仓库外创建独占目录，只从本地 Git 对象导出源码，不切换当前分支。

```powershell
$ErrorActionPreference = 'Stop'
$env:DSH_NO_AUTOSYNC = '1'
$env:DSH_HOST_DEPS_DIR = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\app\dsh\node_modules'
node --test --test-concurrency=1 "tools/acceptance/test/*.test.mjs"
if ($LASTEXITCODE) { throw '隔离单测失败' }
$run = Join-Path ([IO.Path]::GetTempPath()) ('camel-r1-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null
$pins = @{ A='ce36cb307e3590aa6aa2b3d2690039187d2a5fe9'; B='ac79bf8d02ec309926e61bf5e48ba9ae43507f14' }
foreach ($id in 'A','B') {
  $zip = Join-Path $run "$id.zip"
  git -c core.autocrlf=false archive --format=zip "--output=$zip" $pins[$id]
  if ($LASTEXITCODE) { throw '导出失败' }
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, (Join-Path $run $id))
}
node tools/acceptance/run.mjs --mode isolate --a "$run\A" --b "$run\B" --out "$run\diagnostic" --sha $pins.B --duration 1
if ($LASTEXITCODE) { throw '诊断失败，保留本轮失败分类' }
```

- 父进程核对完整 Git blob 清单。Windows 导出时只兼容文本 CRLF 差异，原始字节摘要另计。拒绝链接、额外文件、重叠目录与非空输出。子进程在导入前复核目标摘要，父进程在落报告前再校验双树与测量器。
- 一轮一个子进程。专用 cwd、空注册表或合成数据、独立 home/temp、随机内存 shim 票据、动态端口，显式验证自动签到已关闭。Node 权限限制可读范围和写入根，禁子进程。网络守卫在离线桩及插件之前安装，持续到进程退出。只对这两份已核实的 JS 源码使用，不作为运行任意不受信任程序的安全容器。
- 诊断使用导出树自带宿主桩。每轮先核对设置和状态，随后 idle 无额外请求，replay 读池状态，calendar 读到期日历。1 秒诊断负载从 100 ms 到 900 ms，共 9 次。所有耗时只作排障，包含预检的 idle 不进入性能统计。
- 退出 2 表示参数、来源、目录或汇总校验失败。退出 1 表示轮次不完整或失败。父进程等待子进程退出与临时目录清理后再决定结果，失败单列。只保留脱敏的 `runs.json`、`summary.json`、`summary.md` 和本地复核记录。重跑另建目录。
- `isolate` 保留 R1 的 E 双树六轮快速隔离诊断。以下短测单独运行，不混入正式性能数据。

## R3 / R3.1 正式 60 轮编排与性能摘要

`--mode full` 实现 P05 正式离线配对编排。M7.2 在 `675f8dc` 已归档首测 60 轮和复测 20 轮，M7.3 沿用该记录。

- **矩阵与轮换**：`E`、`T` × `idle`、`replay`、`calendar` × 5 轮 × A/B，共 60 个独立子进程；奇数轮（1/3/5）先 A 后 B，偶数轮（2/4）先 B 后 A，唯一 ID 为 `[scenario, tree, load, "r" + round].join("-")`。
- **真实宿主依赖（R3.1）**：`--mode full` 强制校验只读 `DSH_HOST_DEPS_DIR` 中的 7 个宿主包（版本与入口 SHA-256），worker 通过同步线程内 `registerHooks` 解析（无需 `--allow-worker`，拒绝写 `hostDepsDir`），并将 7 包摘要纳入 `rig`；短测模式（`isolate`/`smoke`/`diagnose`/`calibrate`）继续使用导出树自带 `offline-stub`。
- **时长与调度**：强制 `duration=120`（拒绝 `--duration 2` / `60` 等短时长），worker 超时预算 `150000 ms`（`120s + 30s` 余量），stdout 上限 `256 KiB`（短测仍为 `16 KiB`）。主动负载按进程原点 `5/35/65/95s` 发四批，`T` 组在 `15s` 发一次指定模型流式聊天；晚于 `100 ms` 直接记 `gap` 并中止，绝不补发。
- **窗口与采集（R3.1）**：`startObservation` 在 `checkScope` 与 `treeDigest` 完成后启动并使用安全默认计数器；采样器封顶 120 个一秒窗（晚于 `500 ms` 记 `gap` 并通过 `AbortSignal` 立即中止），末尾超出 CPU 单独计入 `tailCpuMs`；`T`/`E` 完成预热与首模型确认后停止 10 ms 观察定时器。
- **`rig` 与落盘（R3.1）**：`rig` 为规范化工具摘要、调度、夹具、采集配置、7 个宿主包版本/摘要、Node/平台/架构与匿名机器分组（`DSH_ACCEPTANCE_MACHINE_GROUP` 可覆盖）的 SHA-256（不含源码 SHA、路径、时间戳或轮次）。每轮写入 `raw/<runId>/{metadata.json,outcome.json,events.jsonl,windows.jsonl,resources.jsonl}`（失败轮同样保留退出码、`unhandledRejections`、采样开销与已采明细）；`resources.jsonl` 统一记录 `cumulativeTcpConnects` 与 `pendingProbes`。仅当 60 轮全部成功且零漂移时写出兼容 `kit.mjs compare` 的 `performance.json`（含精确 22 列，`cpuMs` 为 120 窗累计，`durationMs` 为第 120 窗结束时刻）。

```powershell
# 历史命令，仅供复核参数。M7.3 不执行此段
node tools/acceptance/run.mjs --mode full --a "$run\A" --b "$run\B" --out "$run\perf" --sha $pins.B
node "$Kit\kit.mjs" compare "$run\perf\performance.json"
```

## R2 短测、故障和采集开关

使用上述同一对导出树和进程环境。要求本机有 Git、tar，代理切换用例使用 B03 核实的宿主 Undici。以下三组各存到独立的空目录。复跑请另建输出目录。

```powershell
foreach ($mode in 'smoke','diagnose','calibrate') {
  node tools/acceptance/run.mjs --mode $mode --a "$run\A" --b "$run\B" --out "$run\$mode" --sha $pins.B --duration 2
  if ($LASTEXITCODE) { throw "短测失败 $mode" }
}
```

| 模式 | 双树轮数 | 验收点 |
| --- | ---: | --- |
| smoke | 12 | E 显式空表、T 三个虚拟驱动，分别跑 idle、replay、calendar |
| diagnose | 10 | F 新装观察真实默认表，X 独立验证 500 ms 延迟、余额返回 503、端口占用回退、同槽代理切换 |
| calibrate | 4 | 各树固定 T/calendar，分别关闭和开启 IO、事件循环与逐秒观察器。保留配对差值，不从单对样本推断稳定的系统开销 |

### 测量口径

1. 两棵树均导入完整插件入口，在同步 apply 前调用本树的 registerDriver。T 从空表起步，三个唯一 kind 的模型、余额、套餐来自虚拟驱动和本轮回环服务。过期时间相对本轮进程时间原点。校验只读面板、池路由、指定可选模型、余额 49/20/11、累计到期 19/27/32 及对应套餐。X 的拒绝用例保留另两条路由的 31 分。只允许代理切换的 worker 额外只读加载指定的 Undici 包。
2. 短测的 duration 为 apply 返回后的负载时长，1.5–10 秒。idle 不开面板、不查目标模型、不聊天。主动负载按绝对单调时钟排四批，常规第一批和末批在 20% 和 88%，延迟故障为 50% 和 88%，中间等距。每批三次并发请求 status、models、auth，再读一次池快照。calendar 每批再读一次到期日历。面板合计 0/40/44 次。T 仅在前两批中点向已验证的本轮 shim 发一次指定模型聊天，和余额请求分开计数。
3. 子进程原点为 performance.timeOrigin，timeline 是相对该原点的毫秒。模块导入、夹具注册、同步 apply 各自有边界。适配器必须在 apply 内注册，挂载标记须匹配真实监听。目录事件及 10 ms 检测点共同验证目标模型可解析，完成预热与首模型确认后停止 10 ms 轮询。预热记录可观察的路由集合、余额入缓存、无在途探针并稳定 20 ms 的首个时点。F 无确定的预期路由集，预热时间留空。首状态从首次池 GET 到解析和身份校验完成，首内容从发出聊天到首个有效非空 delta，另验正常结束。退出前分别记录释放开始、结束和事件循环静置时点。父端另记 spawn 至 close，不跨进程减时钟。
4. CPU 取进程累计 user+system 微秒差，除以 1000。首段从进程启动计，beforeImportCpuMs 单列入口前的测量器成本。完整秒窗按实际时刻记增量，末尾不足一秒的 CPU 另记，不能算入峰值。事件循环 p99 取全观察期一个 10 ms 分辨率直方图，单位毫秒。RSS 峰值来自起点、秒窗、终点，静置后内存另列。firstObservableMs 和 sampleStartMs 之间不补采。负载超期 100 ms 或秒窗晚超 500 ms 使本轮失效，保留计划与实际时间，不补发。
5. IO 观察范围是被测 DSH_HOME 下的同步、回调、Promise 文件 API，字节按成功读取的内容计，失败包含正常的文件不存在。模型调用、余额探针、服务命中和面板请求分别统计。无法从公共接口确认的目录构建和缓存命中数为 null。回环服务同进程，CPU 和内存包含服务与工具开销。所有结果均为离线诊断，不推断桌面性能。

## B03 宿主依赖和完整回归

在**无 node_modules、无目录链接**的独立干净 Git 检出中，用上面的宿主依赖目录和自动同步开关。将认证、用户配置、临时目录重定向到本轮空目录之前先解析宿主依赖绝对路径。清除代理和 Node 注入变量。按交接手册 B01 运行 `kit.mjs preflight`，再执行以下命令。

```powershell
node --experimental-import-meta-resolve tools/acceptance/verify-host.mjs .
if ($LASTEXITCODE) { throw '宿主依赖解析不符' }
```

探针复用目标版本的解析钩子，按四个导入位置解析七个包，核对真实入口位于指定包内、版本及入口摘要一致。只读包文件，不执行包代码。依赖版本变化或解析来源不符需重新复核，不能用本地依赖覆盖。该探针和离线 worker 的桩分开记账。

按 B03 顺序执行 `build:client`、`check`、`check:imports`、`check:cold`、`verify`。每项分别保存退出码、耗时和本地日志，逐份经 `kit.mjs scan` 复核，拒绝失败、取消及跳过。检查数从该提交的 `package.json` 命令链统计，末尾 TAP 子套件的 9 项不能代表整条链。再运行 `node scripts/build-client.mjs --check` 和 `node scripts/check-index-fresh.mjs --strict`，核对 HEAD、Git 状态与依赖摘要未变。证据按提交和项目分别登记，不沿用旧版批量 PASS。

## 已复现的反例

- 初始 R1 负例 12 项失败，包括旧工具接受任意完整 SHA、链接逃逸、跨端口重定向、裸 worker 导入、未等待异步清理。另测同版本依赖遮蔽、启动后出口、迟到请求、漏关监听、退出码、重复结果、漏采和错误日历响应。保持相同测试入口复跑。
- 对分离导出树改动入口文件、互换 A/B、冒充 B 的 SHA 或复用报告目录，均应在启动子进程前以 2 退出。
- 原始 B 的 `scripts/check-proxy-credits.mjs` 第九项在宿主 Undici 8.12.4 下超时。HTTP 目标默认走正向代理，旧夹具只接 CONNECT。R1 仅在测试中接收两种线格式，校验目的地址、四次请求、直连零命中和所有连接关闭。超时仍为 10 秒。

## M7.3 离线生命周期与故障回放

在开发检出运行下列命令，目标为独立的干净本地克隆。克隆时使用 `--no-hardlinks --single-branch --branch refactor/v2`，不要复制现用实例的配置、状态或 node_modules。先核对目标完整提交、真实宿主依赖和手册第 5 节的合同脚本。下例固定本批实测目标，后续目标应另建记录。输出目录使用仓库外的新目录，每个文件仅写一次。

```powershell
$env:DSH_NO_AUTOSYNC = '1'
$env:DSH_HOST_DEPS_DIR = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\app\dsh\node_modules'
$pin = '675f8dcc64064ebae8a671d8562bb3fd4a11296c'
# $tree 为核实过的干净检出绝对路径，$out 为新的本地证据目录
New-Item -ItemType Directory -Path $out -ErrorAction Stop | Out-Null
node --test tools/acceptance/test/stream-ledger.test.mjs
if ($LASTEXITCODE) { throw '流式记账失败' }
foreach ($suite in 'pool','panel','preview','soak') {
  node tools/acceptance/lifecycle/run.mjs $suite $tree $pin |
    Set-Content -Encoding utf8 (Join-Path $out "$suite.json")
  if ($LASTEXITCODE) { throw "验证失败 $suite" }
}
```

- **L01** 在一个受限子进程、同一个宿主替身内装卸 20 轮。前五轮检查双清理，随后覆盖适配器冲突重试中、监听中、驱动启动中卸载，热替换失败与成功、同键归属、慢驱动、旧流排空、代理 A→B→A、客户端取消、占用端口和旧清理句柄。用匹配类型与路径共同识别 HTTP 路由。端口冲突仅给额外的回环代理实例注入，主池始终使用随机端口。
- **L02** 在同一 VM 中执行构建后的 classic script，模拟 React 钩子的订阅、挂载和清理。前十轮侧栏常驻，第十轮结束后移除，后十轮每次清空读者。首轮跨过真实 120 秒。独立假时钟检查重试、冷却、可见性、偏好观察、定向队列、迟到 JSON、重复提交和登录取消。无真实浏览器、登录、签到或写设置。
- **L03–L06** 沿用手册列出的 `npm run check` 合同。额外的 `stream-ledger.test.mjs` 在隔离目录用本地 shim 和合成字节检查正常结束、空流、首帧超时、首帧后失败和下游取消。每次上游尝试单独核对成功、失败、请求数和 Token，重读账本后再次核对。可重试的失败与后备路由成功各有一条记录。
- **L07** `preview` 只压缩动作间隔，真实计时器仍按原周期运行。仅 `soak` 的真实 15 分钟结果可用于长稳。单独运行，勿并行执行其他测量。第 2 分钟挂侧栏和工作台，第 5 分钟开始切换日历与用量，第 7 分钟注入离线、16 个同批请求和恢复，随后取消已出流请求，第 10 分钟检查池刷新回调，第 12 分钟卸载后重挂，第 14 分钟卸载并静置到第 15 分钟。TTL 有效时定时回调可复用余额。

计数范围包括该子进程的回环服务及连接、池和驱动的订阅数、宿主注册、插件直接创建的全局定时器、面板 VM 的定时器和可见性监听。只在内存中给两个模块附加只读计数导出。取消后按现有并发闸门等待 15–30 秒归还，再断言归零。面板 HTTP 用内存处理器，聊天经过回环 shim。每次输出绑定目标 SHA、工具摘要和宿主包摘要。长稳样本中 CPU 是进程累计毫秒，内存以字节计，包含测量器自身开销。每秒采集一次，保留实际间隔和阶段标记。桌面交互、真实账户和升级回退另验。

## M8.1 离线升级、回退与再升级

`rollback/` 只处理本工具创建的合成数据。它没有用户目录参数或在线切换功能。测试目标锁定为本地标签 `v1.0.50`（`653c8b0`）与候选 `272a75b`，完整 SHA 见 `safety.mjs`。执行前准备 Node 22.20、Git、tar 以及已核实的宿主依赖，输出使用仓库外的新文件。

```powershell
$env:DSH_NO_AUTOSYNC = '1'
$env:DSH_HOST_DEPS_DIR = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\app\dsh\node_modules'
node --test tools/acceptance/rollback/rollback.test.mjs
if ($LASTEXITCODE) { throw '前置检查失败' }
node tools/acceptance/rollback/run.mjs
if ($LASTEXITCODE) { throw '升降级演练失败' }
```

1. **版本与进程**　从 Git 归档两棵树，对照完整 blob 清单。各阶段以独立子进程、临时用户根、只读源码与宿主依赖、回环白名单和独立业务时钟运行。启动前拒绝版本错位、缺少显式空表或存在凭据的旧版根。只有子进程排空、卸载、落账、退出并通过摘要校验后，下一阶段才能读取上一步的副本。退出时清理全部临时目录，仅输出脱敏摘要。
2. **文件迁移**　对用量、账号限制、补领三种文件分别测试缺失、完整、历史形状、损坏、未知版本、备份失败、替换失败、写入竞争和写后校验异常。只在尚无新增业务记录的独立样本上验证单文件字节回退。另查日志轮替、专用账本、隐藏槽位、到期登记、临时票据与重启。
3. **版本切换**　S0 旧版建账，S1 候选新增一笔并重启，S2 隔离旧版新增一笔，S3 候选再启动两次。普通账本按请求、积分和 Token 依次为 `7/5.25/44 → 8/5.50/54 → 9/6.00/62 → 9/6.00/62`。记账使用实际用量模块的合成事件，出口验证另用本轮假服务。两类计数分开核对，不能据此推定真实扣费。合成补领到期前零次，到期一次，重启后零次。
4. **回退限制**　旧版会丢弃未知游标字段，且不识别独立代理策略。演练只允许固定匿名测试路由进入旧版。旧版先确认显式空表，再装入兼容路由。直连与独立代理在旧版均保持停用。重新升级以 S2 最新账本为基础，从封存的 S1 恢复已核对的策略与单个扩展字段。绝不把旧备份整份盖回。日志、临时票据和授权槽位均不跨版本搬运。
5. **中断与冲突**　锁被占用、上个写者未退出、发现临时残片、状态版本未知、受限路由混入或同一字段冲突时，停止该副本，保留最后已核实的状态摘要与冲突证据。重新核准逐文件兼容性及增量后才可继续。此锁只约束演练器。实际用户数据、并发运行的真实实例、原地降级与桌面恢复均不在验证范围内。

## M8.2　K01–K03 离线打包

先冻结本地提交。用 Git 在仓库外新建独立的 `refactor/v2` 检出，指定 `--no-hardlinks --single-branch -c core.autocrlf=false -c core.eol=lf`，核对完整 SHA、旧标签及 Git tree。只读宿主依赖，不安装、不启停实例。先按交接手册第 2 节在干净检出运行预检、隔离自测、五命令、生成物和严格索引检查。包内没有 Git 索引，不能用包内的索引脚本补这一项。

下列命令在已核对的独立检出根运行。`$Pin` 是事先指定的完整提交号，`$Out` 指向仓库外尚不存在的绝对目录，父目录须已存在。使用 Node 22.20.0、随 Node 安装的 npm 10.9.3、Git 和系统 tar。所有清单、归档和解包副本只写到本地验收目录。

```powershell
$env:DSH_NO_AUTOSYNC = '1'
$env:DSH_HOST_DEPS_DIR = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\app\dsh\node_modules'
node --test tools/acceptance/package/package.test.mjs
if ($LASTEXITCODE) { throw '打包工具负例失败' }
node --experimental-vm-modules tools/acceptance/package/run.mjs $Pin $Out
if ($LASTEXITCODE) { throw '保留本批输出，核对失败阶段' }
node --experimental-import-meta-resolve tools/acceptance/verify-host.mjs (Join-Path $Out 'package')
if ($LASTEXITCODE) { throw '解包依赖解析不匹配' }
```

- **K01**　用 Git blob 核对检出字节，独立应用本项目的 `files` 子集和必带元数据。只解析静态相对导入，不执行源码。动态入口由必备文件检查和运行测试补足。两次 `npm pack` 都指定 `--offline --ignore-scripts --json`。预演与实际输出逐路径比对大小，两个 SHA-512 完整性值必须绑定到同一归档。只接受短路径、普通文件、单一 `package/` 根的 ustar 子集。拒绝扩展头、链接、设备、重名和越界。全包核对通过才从已验证的字节写入新目录。忽略文件时间、所有者和解包权限，内容不转换换行。解包前后及运行后核对逐文件 SHA-256。
- **管理入口**　`export-trae-plain.mjs` 和 `trae-vault.mjs` 是现有导出链，`workbuddy-login.mjs` 供登录提示与离线自检使用。`gh-push.mjs` 和 `_push-policy.mjs` 有同步命令及离线模拟测试引用，`verify-uxv14-live.mjs` 对应显式在线诊断命令。保留当前随包契约，打包工具不调用这些入口。静态管理脚本与真实登录、同步、在线诊断授权分开。变更白名单时须重新审查这些用途及脚本依赖。
- **K02**　从解包目录检查 classic script、结构、全部自引用导出、旧契约及虚拟驱动的模型、转发、余额、双状态、日历、卸载。运行探针只允许解包模块和指定依赖根，宿主解析摘要须与干净检出一致。
- **K03**　每个场景都用新进程、新临时根，无宿主依赖注入。直接调用包内冷启动的 partial / no-peers 子入口和代理 missing / http-only / broken-socks 子入口。探针限制文件写入、子进程和网络连接，记录模块来源、回环连接和拒绝次数。模拟依赖单独计数，不能并入完整宿主测试。
- **K04**　外部验收单保留提交、树、包、清单、客户端及环境指纹。B03、P06、L07、R06、K03 必须逐项对照实测提交及前置链。即使包内文件完全相同也保留历史 SHA。没有经确认的复用规则或同提交复测时标记缺口，不改签、不发布。

### K04　冻结包的授权复核

本次只复核 `215bf79` 的既有包和同提交的五项命令。以 `c772832` 为复核起点。维护者批准复用 P06、L07、R06，原始记录、时间、实测 SHA 和手册严格检查均保留。授权结论只适用于这一个包，不延伸到后续版本、桌面验收或发布。

- P06 归档、L07 的 `675f8dc` 和 R06 的 `272a75b` 与冻结包逐文件相同，均为 213/213。允许的仓库差异仅有 `tools/acceptance/` 和 `TODO.md`。
- P06 原始性能 B 侧为 `ac79bf8`，实际相同 212/213。维护者另行批准仅允许随包测试脚本 `scripts/check-proxy-credits.mjs` 的这一对字节摘要。该脚本的代理测试兼容两种 HTTP 请求形式，运行时代码无差异。性能 A 侧与旧版回退参照独立保留。
- 复核使用五份既有证据包。将 M7.1-R3.1、M7.2、M7.3、M8.1、M8.2 K01–K03 分别解到仓库外 `$Evidence` 下与 ZIP 同名的子目录（去掉 .zip）。使用原交接手册 `$Kit` 中的 cases.json。在干净的 refactor/v2 根目录执行以下命令。工具只读本地 Git 对象与已归档文件。

```powershell
node --test tools/acceptance/package/k04.test.mjs tools/acceptance/package/package.test.mjs
if ($LASTEXITCODE) { throw '复核工具自检失败' }
node tools/acceptance/package/k04.mjs $Evidence (Join-Path $Kit 'cases.json')
if ($LASTEXITCODE) { throw '证据或授权范围不匹配' }
```

原版手册会继续按 SHA 报告 STALE_SHA。授权复核单用 `APPROVED_REUSE` 单独列出来源、前置链、归档提交、实载提交和文件差异。验收项按编号去重，同一前置项在不同批次的凭据分别保留。任何未授权的路径、字节、证据或指纹差异均使复核失败。
