#!/usr/bin/env node
/**
 * scripts/gh-push.mjs — 把本地提交同步到 GitHub。
 *
 * 策略：
 *   0. 推前三道闸：当前在 main 分支、盘上内容与提交一致、npm run check 通过。任一不过就不推。
 *   1. 先试原生 git push（仅 DSH_SYNC_DIRECT=1 时清空代理环境变量）；成功即结束。
 *   2. 仅因网络失败时走 GitHub Git Data API：blob -> tree -> commit 链 -> PATCH ref。
 *      被远端拒绝（非快进、分支保护等）、鉴权失败或原因不明时直接停下，不走后备。
 *   3. 提交对象按本地原始字节（git cat-file commit 的 body）重建，因此远端 SHA 与本地一致，
 *      下一次同步可以走增量（rev-list remote..HEAD），不需要强推。
 *   4. 任何路径都只做快进更新。远端有本地没有的内容时停下，由人先合并。
 *
 * token 依次取自 GH_TOK、GH_TOKEN_FILE 或 DSH_HOME 下的 camel-pool-gh.token。
 *
 * 用法：
 *   node scripts/gh-push.mjs            # 正常输出
 *   node scripts/gh-push.mjs --quiet    # 静默（git hook 用）
 *   node scripts/gh-push.mjs --allow-branch    # 明确要把非 main 分支的 HEAD 推到 main
 *   SKIP_GIT_PUSH=1 node scripts/gh-push.mjs   # 跳过 git push，直接走 API（git 没配凭据时用）
 */
import { execFileSync, spawnSync } from "node:child_process";
import { request as httpsRequest } from "node:https";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lookup as dnsLookup, resolve4 } from "node:dns";
import { API_FALLBACK, classifyPushFailure } from "./_push-policy.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const QUIET = process.argv.includes("--quiet");
const log = (...a) => { if (!QUIET) console.log(...a); };
// quiet 模式也要留痕：钩子把输出重定向到 ~/.dsh/gh-sync.log
const stamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " +
    p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
};
const note = (...a) => console.log(stamp() + "  " + a.join(" "));

const git = (args, opts = {}) => execFileSync("git", args, { cwd: ROOT, maxBuffer: 1 << 28, ...opts }).toString();

const direct = process.env.DSH_SYNC_DIRECT === "1";
function noProxyEnv() {
  const env = { ...process.env };
  for (const k of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NODE_USE_ENV_PROXY"]) delete env[k];
  return env;
}

function readToken() {
  if (process.env.GH_TOK) return process.env.GH_TOK.trim();
  const cands = [process.env.GH_TOKEN_FILE, join(process.env.DSH_HOME?.trim() || join(homedir(), ".dsh"), "camel-pool-gh.token")].filter(Boolean);
  for (const p of cands) if (existsSync(p)) return readFileSync(p, "utf8").trim();
  throw new Error("缺少 GitHub token：设置 GH_TOK，或写入 ~/.dsh/camel-pool-gh.token");
}

function repoInfo() {
  const url = git(["remote", "get-url", "origin"]).trim();
  const m = /github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/.exec(url);
  if (!m) throw new Error("origin 不是 GitHub 仓库：" + url);
  return { full: m[1] + "/" + m[2] };
}

// 默认使用系统解析。仅显式选择直连时尝试 DNS IPv4 地址，并保持 TLS 主机名校验。
const resolvedHosts = new Map();
function pinAddress(hostname) {
  if (!direct) return Promise.resolve(undefined);
  if (resolvedHosts.has(hostname)) return resolvedHosts.get(hostname);
  const pending = new Promise((resolve) => {
    resolve4(hostname, (error, addresses) => {
      const address = error || !Array.isArray(addresses) ? undefined : addresses.find((item) => !item.startsWith("127."));
      if (address !== undefined) return resolve(address);
      dnsLookup(hostname, { family: 4, all: false }, (fallbackError, fallback) => {
        if (fallbackError || typeof fallback !== "string" || fallback.startsWith("127.")) resolve(undefined);
        else resolve(fallback);
      });
    });
  });
  resolvedHosts.set(hostname, pending);
  return pending;
}

function httpsJson(url, init) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    pinAddress(target.hostname).then((address) => {
      const headers = { ...(init && init.headers ? init.headers : {}) };
      /**
       * 拿到真实 IP 时用 `host: <ip>` + `servername: <域名>` 的写法，
       * 而不是给 Agent 传 `lookup` 回调。
       *
       * 实测（Node 22 + Windows schannel）：走 lookup 回调会报
       * `Invalid IP address: undefined` —— 那个三参回调在 TLS 建立路径上拿到的
       * options 里 family/all 混着传，返回值被丢掉。改成直接把 IP 当 host，
       * 用 servername 做 SNI + 证书校验，等价且不碰那套回调。
       */
      const req = httpsRequest({
        host: address === undefined ? target.hostname : address,
        port: Number(target.port === "" ? 443 : target.port),
        path: target.pathname + target.search,
        method: (init && init.method) || "GET",
        servername: target.hostname,
        headers: { ...headers, host: target.hostname },
      }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", reject);
      req.setTimeout(60000, () => req.destroy(new Error("api.github.com 请求超时（60s）")));
      if (init && init.body !== undefined) req.write(init.body);
      req.end();
    }, reject);
  });
}

async function api(path, init, token) {
  const res = await httpsJson("https://api.github.com" + path, {
    method: (init && init.method) || "GET",
    body: init && init.body,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "dsh-camel-pool-sync",
      ...(init && init.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  const text = res.text;
  let doc;
  try { doc = JSON.parse(text); } catch { doc = text; }
  if (res.status < 200 || res.status >= 300) throw new Error(path + " -> " + res.status + " " + JSON.stringify(doc).slice(0, 300));
  return doc;
}

/** 推的是自检过的那个提交，不是 HEAD：自检期间又有新提交时，不能把没检查过的一起带上去。 */
function tryGitPush(sha) {
  if (process.env.SKIP_GIT_PUSH === "1") return { ok: false, reason: "skipped", detail: "" };
  try {
    execFileSync("git", [...(direct ? ["-c", "http.proxy=", "-c", "https.proxy="] : []), "push", "origin", sha + ":refs/heads/main"], {
      cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], timeout: 25000, env: {
        ...(direct ? noProxyEnv() : process.env),
        LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        GIT_ASKPASS: "echo",
        SSH_ASKPASS: "echo",
      },
    });
    return { ok: true };
  } catch (error) {
    const output = String(error?.stderr ?? "") + String(error?.stdout ?? "");
    const reason = classifyPushFailure(output, error?.code === "ETIMEDOUT" || error?.signal === "SIGTERM");
    // 只取最能说明问题的一行，并去掉 URL 里可能带的凭据。
    const lines = output.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
    const detail = lines.find((line) => /rejected|^(?:fatal|error|remote):/iu.test(line)) ?? lines[0] ?? "";
    return { ok: false, reason, detail: detail.replace(/\/\/[^/\s@]*@/gu, "//").slice(0, 300) };
  }
}

const succeeds = (args) => {
  try { git(args, { stdio: ["ignore", "pipe", "pipe"] }); return true; } catch { return false; }
};

function splitCommit(sha) {
  const raw = execFileSync("git", ["cat-file", "commit", sha], { cwd: ROOT, maxBuffer: 1 << 28 }).toString();
  const i = raw.indexOf("\n\n");
  const meta = raw.slice(0, i);
  const body = raw.slice(i + 2);
  const pick = (re) => { const m = re.exec(meta); return m ? m[1] : undefined; };
  return {
    body,
    tree: pick(/^tree ([0-9a-f]+)$/m),
    authorName: pick(/^author ([^<]*) </m)?.trim(),
    authorEmail: pick(/^author [^<]*<([^>]*)>/m),
    authorDate: pick(/^author .*> (\d+ [+-]\d{4})$/m),
    committerName: pick(/^committer ([^<]*) </m)?.trim(),
    committerEmail: pick(/^committer [^<]*<([^>]*)>/m),
    committerDate: pick(/^committer .*> (\d+ [+-]\d{4})$/m),
  };
}

const toIso = (gitDate) => {
  const [secs, tz] = gitDate.split(" ");
  const sign = tz[0] === "-" ? -1 : 1;
  const offMin = sign * (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3, 5)));
  const utc = (Number(secs) - offMin * 60) * 1000;
  const local = new Date(utc + offMin * 60 * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return local.getFullYear() + "-" + p(local.getMonth() + 1) + "-" + p(local.getDate()) + "T" +
    p(local.getHours()) + ":" + p(local.getMinutes()) + ":" + p(local.getSeconds()) +
    (offMin >= 0 ? "+" : "-") + p(Math.floor(Math.abs(offMin) / 60)) + ":" + p(Math.abs(offMin) % 60);
};

const modeOf = (sha, path) => {
  const out = git(["ls-tree", sha, "--", path]).trim();
  return out ? out.split(" ")[0] : "100644";
};

async function uploadBlob(sha, token, full, cache, force = false) {
  if (!force && cache.has(sha)) return cache.get(sha);
  const buf = execFileSync("git", ["cat-file", "blob", sha], { cwd: ROOT, maxBuffer: 1 << 28 });
  const made = await api("/repos/" + full + "/git/blobs", { method: "POST", body: JSON.stringify({ content: buf.toString("base64"), encoding: "base64" }) }, token);
  cache.set(sha, made.sha);
  return made.sha;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 建树重试闸。
 * 现象：blob 刚上传完就 POST /git/trees，GitHub 偶发回
 *   422 {"message":"tree.sha <sha> is not a valid blob"}
 * 而同一个 sha 的 GET /git/blobs/<sha> 明明 200，稍后原样重发同一条请求就 200。
 * 这是 GitHub 侧对象可见性的抖动，不是我们的树内容有问题 —— 但一次失败就会让
 * 整个同步中断（2025-11-29 493ab69 卡在这里）。所以：识别该错误 → 清掉 blob 缓存
 * 强制重传涉及的 blob → 指数退避重试。其它 4xx 一律照原样抛出，不掩盖真实错误。
 */
async function postTree(full, token, body, ctx = {}) {
  const cache = ctx.cache ?? new Map();
  const blobs = ctx.blobs ?? [];
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      return await api("/repos/" + full + "/git/trees", { method: "POST", body: JSON.stringify(body) }, token);
    } catch (err) {
      lastErr = err;
      const msg = String((err && err.message) || "");
      if (!/is not a valid blob/.test(msg)) throw err;
      log("  建树被拒（not a valid blob），第 " + (attempt + 1) + " 次重试：重传 " + blobs.length + " 个 blob");
      cache.clear();
      for (const sha of blobs) {
        try { await uploadBlob(sha, token, full, cache, true); } catch { /* 下一轮还会重试 */ }
      }
      await sleep(1200 * (attempt + 1));
    }
  }
  throw lastErr;
}

async function buildTree(commitSha, parentSha, baseTree, token, full, cache) {
  if (baseTree === null) {
    const rows = git(["ls-tree", "-r", commitSha]).trim().split("\n").filter(Boolean);
    const entries = [];
    const blobs = [];
    for (const row of rows) {
      const tab = row.indexOf("\t");
      const [mode, type, sha] = row.slice(0, tab).split(" ");
      const path = row.slice(tab + 1);
      if (type === "blob") blobs.push(sha);
      entries.push({ path, mode, type, sha: type === "blob" ? await uploadBlob(sha, token, full, cache) : sha });
    }
    return (await postTree(full, token, { tree: entries }, { cache, blobs })).sha;
  }
  const diff = git(["diff", "--name-status", parentSha, commitSha]).trim();
  if (!diff) return baseTree;
  const entries = [];
  const blobs = [];
  for (const line of diff.split("\n")) {
    const [status, ...rest] = line.split("\t");
    if (status.startsWith("R") || status.startsWith("C")) {
      const [from, to] = rest;
      entries.push({ path: from, mode: "100644", type: "blob", sha: null });
      const sha = git(["rev-parse", commitSha + ":" + to]).trim();
      blobs.push(sha);
      entries.push({ path: to, mode: modeOf(commitSha, to), type: "blob", sha: await uploadBlob(sha, token, full, cache) });
      continue;
    }
    const path = rest[0];
    if (status === "D") { entries.push({ path, mode: "100644", type: "blob", sha: null }); continue; }
    const sha = git(["rev-parse", commitSha + ":" + path]).trim();
    blobs.push(sha);
    entries.push({ path, mode: modeOf(commitSha, path), type: "blob", sha: await uploadBlob(sha, token, full, cache) });
  }
  if (!entries.length) return baseTree;
  return (await postTree(full, token, { base_tree: baseTree, tree: entries }, { cache, blobs })).sha;
}

/**
 * 远端提交的 SHA 本地没有、但内容与本地某个历史提交完全一致时的快速路径
 * （以前经 API 重建的提交偶尔会得到不同的 SHA）。内容不一致时不许走到这里，见 main()。
 * 把本地 HEAD 的完整树挂到远端最新提交上，做成一个 graft 提交，避免把本地全部历史重建成根提交链。
 * 只上传与远端内容不同的 blob，其余按内容寻址直接复用，因此耗时与改动量成正比，而不是仓库体积。
 */
async function graftHead({ full, token, headSha, remoteSha }) {
  log("远端内容与本地历史一致但 SHA 不同，按 HEAD 内容 graft 到 " + remoteSha.slice(0, 8) + "…");
  /**
   * 必须用 commit 的 tree.sha，不能用 commit sha 去请求 /git/trees：GitHub 对
   * `/git/trees/<commit>` 会把对象的 sha 原样回显成 commit sha，拿这个值当
   * base_tree / 新提交的 tree 就报 422 "Tree SHA is not a tree object"。
   */
  const remoteCommit = await api("/repos/" + full + "/git/commits/" + remoteSha, {}, token);
  const remoteTreeSha = remoteCommit.tree.sha;
  const remoteTree = await api("/repos/" + full + "/git/trees/" + remoteTreeSha + "?recursive=1", {}, token);
  /**
   * GitHub 的 recursive=1 在大仓库上会截断（truncated: true）。截断时 remoteBlobs 不全，
   * 「远端有、本地没有」的判定就会漏掉真实存在的路径 —— 表现出来是远端残留旧文件而脚本
   * 自称同步成功。宁可中止，也不要把不完整的树当完整树用。
   */
  if (remoteTree.truncated) {
    throw new Error("远端树被 GitHub 截断（truncated=true），无法可靠判定待删除路径；请先在本机 git fetch origin 取回远端历史后重试");
  }
  const remoteBlobs = new Map();
  for (const item of remoteTree.tree ?? []) {
    if (item.type === "blob") remoteBlobs.set(item.path, item.sha);
  }
  const local = new Map();
  for (const row of git(["ls-tree", "-r", headSha]).trim().split("\n").filter(Boolean)) {
    const tab = row.indexOf("\t");
    if (tab < 0) continue;
    const [mode, type, sha] = row.slice(0, tab).split(" ");
    if (type === "blob") local.set(row.slice(tab + 1), { mode, sha });
  }
  const entries = [];
  const cache = new Map();
  const blobs = [];
  let reused = 0;
  let uploaded = 0;
  for (const [path, info] of local) {
    if (remoteBlobs.get(path) === info.sha) {
      reused += 1;
      continue;
    }
    blobs.push(info.sha);
    entries.push({ path, mode: info.mode, type: "blob", sha: await uploadBlob(info.sha, token, full, cache) });
    uploaded += 1;
  }
  /**
   * 删除条目（sha: null）**必须配 base_tree**。GitHub 的 create-tree 接口在没有
   * base_tree 时把所有条目当成「从空树新建」，遇到 sha: null 就报
   * 422 GitRPC::BadObjectState —— 历史 graft 全是「只加不改不删」所以从没暴露，
   * 直到有一次提交删掉了误提交的临时文件才炸。
   * 带上 base_tree 之后复用条目也可以省略，graft 只发差量。
   */
  for (const path of remoteBlobs.keys()) {
    if (!local.has(path)) entries.push({ path, mode: "100644", type: "blob", sha: null });
  }
  const tree = entries.length === 0
    ? remoteTreeSha
    : (await postTree(full, token, { base_tree: remoteTreeSha, tree: entries }, { cache, blobs })).sha;
  const parts = splitCommit(headSha);
  const made = await api("/repos/" + full + "/git/commits", {
    method: "POST",
    body: JSON.stringify({
      message: parts.body,
      tree,
      parents: [remoteSha],
      author: { name: parts.authorName, email: parts.authorEmail, date: toIso(parts.authorDate) },
      committer: { name: parts.committerName, email: parts.committerEmail, date: toIso(parts.committerDate) },
    }),
  }, token);
  // 新提交的父提交就是 remoteSha，本来就是快进。不强推，别人刚好在这期间推送时由 GitHub 拒绝。
  await api("/repos/" + full + "/git/refs/heads/main", { method: "PATCH", body: JSON.stringify({ sha: made.sha, force: false }) }, token);
  note("main -> " + made.sha.slice(0, 8) + "（graft：复用 " + reused + " 个 blob，上传 " + uploaded + " 个）");
}

/**
 * 推前硬闸：git 说干净、盘上却与 HEAD 不同（等长编辑触发 stat-cache racy）时，
 * 直接推会把**旧内容**发出去 —— 本轮 ux-v49 就是这么丢的 patch 标记与版本号。
 * 由 check-index-fresh.mjs --strict 判定，失败即中止同步。
 */
function assertIndexFresh() {
  execFileSync(process.execPath, [join(ROOT, "scripts", "check-index-fresh.mjs"), "--strict"], {
    cwd: ROOT, stdio: "inherit",
  });
}

/** 只从 main 同步。功能分支、分离头指针的提交不能顺手推到公开的 main。 */
function assertBranch() {
  let branch = "";
  try { branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"], { stdio: ["ignore", "pipe", "pipe"] }).trim(); } catch { /* 分离头指针 */ }
  if (branch === "main" || process.argv.includes("--allow-branch")) return;
  throw new Error("当前" + (branch === "" ? "不在任何分支上" : "分支是 " + branch) + "，只从 main 同步。确实要推到 main 时加 --allow-branch");
}

/** 自检不过不推。跑的是工作区当前内容，有未提交改动时上一道闸会先提示。 */
function assertChecks() {
  log("推送前自检（npm run check）…");
  // Windows 上 npm 是 .cmd，必须经 shell 启动。命令是固定字符串，没有拼接外部输入。
  const run = spawnSync("npm run check", {
    cwd: ROOT, shell: true, windowsHide: true, encoding: "utf8", maxBuffer: 1 << 26, timeout: 10 * 60_000,
    stdio: ["ignore", QUIET ? "pipe" : "inherit", QUIET ? "pipe" : "inherit"],
  });
  if (run.status === 0) return;
  // 静默模式平时不记自检输出，失败时留下末尾供排查。
  if (QUIET) console.error(((run.stdout ?? "") + (run.stderr ?? "")).trimEnd().split(/\r?\n/u).slice(-20).join("\n"));
  throw new Error("npm run check 未通过（" + (run.error?.message ?? "退出码 " + (run.status ?? run.signal)) + "），已停止同步，没有推送任何内容");
}

async function main() {
  assertBranch();
  assertIndexFresh();
  const { full } = repoInfo();
  const token = readToken();
  const headSha = git(["rev-parse", "HEAD"]).trim();
  assertChecks();
  // graft 用 git cat-file 读本地 blob；浅 clone 里缺失的历史 blob 会让上传报 not our ref。
  if (git(["rev-parse", "--is-shallow-repository"]).trim() === "true") {
    note("提示：当前是浅 clone，graft 需要的历史 blob 可能取不到；建议先 git fetch --unshallow 再同步");
  }

  const push = tryGitPush(headSha);
  if (push.ok) {
    note("同步完成（git push）：" + headSha.slice(0, 8));
    try { git(["update-ref", "refs/remotes/origin/main", headSha]); } catch {}
    return;
  }
  if (!API_FALLBACK.has(push.reason)) {
    const why = {
      rejected: "远端拒绝了这次推送，通常是 main 上有本地没有的提交。请先 git fetch origin 并合并，再重新同步",
      auth: "git 鉴权失败。请检查 git 凭据；若平时用令牌文件同步，设置环境变量 SKIP_GIT_PUSH=1 直接走 API",
    }[push.reason] ?? "git push 失败且原因不明";
    throw new Error(why + "。没有改动远端" + (push.detail ? "：" + push.detail : ""));
  }
  log((push.reason === "skipped" ? "已跳过 git push" : "git push 遇到网络或代理问题") + "，改走 GitHub API…");

  const ref = await api("/repos/" + full + "/git/ref/heads/main", {}, token);
  const remoteSha = ref.object.sha;
  if (remoteSha === headSha) { note("远端已是最新：" + headSha.slice(0, 8)); return; }

  const known = succeeds(["cat-file", "-e", remoteSha + "^{commit}"]);
  if (known && succeeds(["merge-base", "--is-ancestor", headSha, remoteSha])) {
    note("远端 main 已包含本地提交，没有需要同步的内容");
    return;
  }
  if (!known || !succeeds(["merge-base", "--is-ancestor", remoteSha, headSha])) {
    // 不是快进（别处推过 / 远端被强推 / 历史分叉）：先看内容是否已经一致
    // —— graft 出来的提交 SHA 必然与本地不同，内容相同还要再建一棵相同的树纯属浪费。
    const headTree = git(["rev-parse", headSha + "^{tree}"]).trim();
    const remoteTreeNow = (await api("/repos/" + full + "/git/commits/" + remoteSha, {}, token)).tree.sha;
    if (remoteTreeNow === headTree) {
      try { git(["update-ref", "refs/remotes/origin/main", remoteSha]); } catch {}
      note("远端内容已与本地一致（SHA 分叉：远端 " + remoteSha.slice(0, 8) + "，本地 " + headSha.slice(0, 8) + "），无需再 graft");
      return;
    }
    // 远端内容若等于本地某个历史提交，说明没有别人的改动，接着往上叠不会丢东西。否则一律停下。
    if (!git(["log", "--format=%T", headSha]).split("\n").includes(remoteTreeNow)) {
      throw new Error("远端 main（" + remoteSha.slice(0, 8) + "）有本地没有的改动，已停止同步，没有改动远端。请先 git fetch origin 并合并，再重新同步");
    }
    // 重建整条历史既慢又会在根提交上崩，直接把 HEAD 的树 graft 到远端 HEAD 上，只上传有差异的 blob。
    await graftHead({ full, token, headSha, remoteSha });
    const after = await api("/repos/" + full + "/git/ref/heads/main", {}, token);
    if (after.object.sha === headSha) {
      try { git(["update-ref", "refs/remotes/origin/main", headSha]); } catch {}
      note("本地/远端 SHA 一致，下次可增量同步");
    } else {
      log("提示：远端 SHA 与本地不同（graft 提交），下次仍走 graft 快速路径");
    }
    return;
  }
  const range = [remoteSha + ".." + headSha];
  const commits = git(["rev-list", "--reverse", ...range]).trim().split("\n").filter(Boolean);
  if (!commits.length) { log("没有需要同步的提交"); return; }

  let parentRemote = remoteSha;
  let baseTree = (await api("/repos/" + full + "/git/commits/" + remoteSha, {}, token)).tree.sha;

  const cache = new Map();
  const remoteShas = [];
  for (const sha of commits) {
    const parts = splitCommit(sha);
    let parentLocalSha = null;
    try { parentLocalSha = git(["rev-parse", sha + "^"]).trim(); } catch { parentLocalSha = null; }
    const tree = await buildTree(sha, parentLocalSha, baseTree === null ? null : baseTree, token, full, cache);
    const made = await api("/repos/" + full + "/git/commits", {
      method: "POST",
      body: JSON.stringify({
        message: parts.body,
        tree,
        parents: parentRemote ? [parentRemote] : [],
        author: { name: parts.authorName, email: parts.authorEmail, date: toIso(parts.authorDate) },
        committer: { name: parts.committerName, email: parts.committerEmail, date: toIso(parts.committerDate) },
      }),
    }, token);
    if (made.sha !== sha) log("  注意：" + sha.slice(0, 8) + " -> " + made.sha.slice(0, 8) + "（远端 SHA 与本地不同）");
    parentRemote = made.sha;
    baseTree = tree;
    remoteShas.push([sha, made.sha]);
    log("  已上传 " + sha.slice(0, 8) + "  " + parts.body.split("\n")[0].slice(0, 48));
  }

  await api("/repos/" + full + "/git/refs/heads/main", { method: "PATCH", body: JSON.stringify({ sha: parentRemote, force: false }) }, token);
  note("main -> " + parentRemote.slice(0, 8) + "（" + commits.length + " 个提交）");

  const aligned = remoteShas.every(([l, r]) => l === r);
  if (aligned) {
    try { git(["update-ref", "refs/remotes/origin/main", parentRemote]); } catch {}
    note("本地/远端 SHA 一致，下次可增量同步");
  } else {
    log("提示：本地与远端 SHA 有差异（提交消息字节不同），下次会先核对内容再同步");
  }
}

main().catch((e) => { console.error("同步失败：" + (e && e.message ? e.message : e)); process.exitCode = 1; });