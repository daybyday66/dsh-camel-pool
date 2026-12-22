# AGENTS.md — 给后续会话的操作约定

## 开工、换任务和收工

用仓库根目录的 [TODO.md](./TODO.md) 交接当前进度。已发布的功能和行为变化记在 [CHANGELOG.md](./CHANGELOG.md)。

- **开工**　先读看板顶部，再用 `git status --short`、`git log -1 --oneline` 和相关文件核对现场。用户有新指令时优先执行。只读咨询不改看板。
- **开始或切换任务**　写明做到哪里、下一步具体动作和验收条件。默认聚焦一件事，最多同时两件。切走前给未完任务留下继续入口。临时想法先记到「灵感池」，用户明确要做时再排入当前工作。
- **完成一步就记录**　遇到阻塞就写下原因和解除条件。验收通过再勾选，把结果和验证方式移到「最近完成」。区分已实现、已验证、已提交和已同步，跳过的测试单列。
- **收工前**　重读看板，保留其他会话的进度，更新日期并重写「下次从这里开始」。写清要打开的文件、第一步操作和预期结果。没有未完成项时就写「当前已清空」，不自行开新任务。

直接更新原条目，避免每天追加流水账。「最近完成」只保留最近 5 项。不要写入凭据、账号标识或原始日志。看板里的计划不代表用户已授权执行、提交或发布。

## 必须遵守：插件更新后同步上传 GitHub

本仓库镜像在 **https://github.com/daybyday66/dsh-camel-pool**（2026-12-17 核实为公开仓库）。用户要求：**每次插件改动都要同步上去**。

### 一条命令

```bash
npm run sync        # = node scripts/gh-push.mjs
```

脚本行为：

0. 推前检查：当前分支必须是 `main`（`--allow-branch` 可显式放行），盘上内容与提交一致，`npm run check` 通过。任一不过就不推；
1. 先试原生 `git push` 到 `main`（默认沿用开发者的网络配置，仅显式设置 `DSH_SYNC_DIRECT=1` 时清除代理并尝试直接解析 GitHub 地址）；
2. **仅网络失败**时自动改走 **GitHub Git Data API**：blob → tree → commit 链 → `PATCH /repos/:owner/:repo/git/refs/heads/main`。远端拒绝（非快进等）、鉴权失败或原因不明时直接报错。本机 git 没配 GitHub 凭据时设 `SKIP_GIT_PUSH=1`，跳过第 1 步直接走 API；
3. commit 对象用本地 `git cat-file commit` 的原始字节重建，因此远端 SHA 与本地一致，下次同步走增量（`rev-list remote..HEAD`），不依赖强推；
4. 依次读取 `GH_TOK`、`GH_TOKEN_FILE` 指定的文件和 `DSH_HOME` 下的 `camel-pool-gh.token`（默认目录为 `~/.dsh`）。

### 自动化

维护者的本地检出已安装 `.git/hooks/post-commit`，该钩子不会随仓库分发。在 `main` 上每次 commit 后，后台以 `SKIP_GIT_PUSH=1` 跑 `node scripts/gh-push.mjs --quiet`（含约一分钟自检），其他分支不触发，日志在 `~/.dsh/gh-sync.log`。

临时关掉：`git config --local dsh.autosync false`，或 `DSH_NO_AUTOSYNC=1 git commit ...`。

### 注意

- `git push` 走不通时不要用 `--force` 硬试；直接 `npm run sync`，提示鉴权失败时加 `SKIP_GIT_PUSH=1`。
- 脚本任何路径都不强推。远端 `main` 的内容与本地某个历史提交一致、只是 SHA 不同时，会在远端提交之上叠加；远端有本地没有的改动时停下，先 `git fetch origin` 并合并再同步。
- 仓库可见性可能变更，发布前留意提交内容，避免包含本地配置、凭据或原始日志。

## 其它

- 维护者的开发实例通过符号链接引用源码，改完跑热重载（`unlag_refresh`）。其他实例按实际安装目录和宿主支持的重载方式操作，详见 [安装与上线](./README.md#安装与上线)。
- 自检：`npm run check`（check-all / check-imports / check-pool-core / check-hardening / check-qoder-vault / check-net-rescue / check-gh-push 等）。带真实宿主依赖时设 `DSH_HOST_DEPS_DIR`。
