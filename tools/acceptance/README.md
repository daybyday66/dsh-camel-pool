# M7.1-R1 离线复核

本轮基于 `8348106`。固定导出树 A 为 `ce36cb307e3590aa6aa2b3d2690039187d2a5fe9`，B 为 `ac79bf8d02ec309926e61bf5e48ba9ae43507f14`。B03 要另记**本次干净检出的完整提交**。B 的原始测试在真实 Undici 8 上有失败记录，不能回填通过。

## 复跑隔离负例和 A/B 诊断

在仓库根使用 PowerShell 7、Node 22.20。先运行单测。下例在仓库外创建独占目录，只从本地 Git 对象导出源码，不切换当前分支。

```powershell
$ErrorActionPreference = 'Stop'
$env:DSH_NO_AUTOSYNC = '1'
$env:DSH_HOST_DEPS_DIR = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\app\dsh\node_modules'
node --test "tools/acceptance/test/*.test.mjs"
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
- `isolate` 只有 E 的双树六轮。保留 `smoke` 的 E/T 十二轮入口，T 缺目标模型必须失败。现有自定义路由静态数据不能证明虚拟驱动、余额或到期分布。P01–P04 仍需复验，正式模式关闭，不启动 M7.2。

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
