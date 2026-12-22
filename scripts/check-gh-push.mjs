#!/usr/bin/env node
/**
 * scripts/check-gh-push.mjs — 同步脚本不得覆盖远端、不得误推分支、自检不过不推。
 *
 * 全程离线：每个场景建一套临时仓库，git push 用 pushInsteadOf 指到本地裸仓库，
 * GitHub API 换成同一个裸仓库上的假实现（本文件带 FAKE_REMOTE 时作为预加载模块）。
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classifyPushFailure } from "./_push-policy.mjs";

const SELF = fileURLToPath(import.meta.url);

// 从提交钩子里启动时会带上 GIT_DIR / GIT_INDEX_FILE，不清掉就会改到真实仓库。
function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^(?:GIT_|GH_|DSH_|SKIP_GIT_PUSH$|(?:HTTPS?|ALL|NO)_PROXY$|NODE_USE_ENV_PROXY$|NODE_OPTIONS$)/iu.test(key)) env[key] = value;
  }
  return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", ...extra };
}
const gitIn = (cwd, args, options = {}) => execFileSync("git", args, {
  cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], windowsHide: true, ...options, env: cleanEnv(options.env),
}).trim();

if (process.env.FAKE_REMOTE) installFakeGithub(process.env.FAKE_REMOTE, process.env.FAKE_LOG);
else await run();

/** 够用的 Git Data API：对象真的写进裸仓库，PATCH 按 force 判断是否快进。 */
function installFakeGithub(bare, logFile) {
  const git = (args, options) => gitIn(bare, args, options);
  function handle(method, path, body) {
    const [, tail] = /^\/repos\/fixture\/repo\/git\/(.+)$/u.exec(path) ?? [];
    const [kind, sha] = (tail ?? "").split(/[/?]/u);
    if (method === "GET" && kind === "ref") return { object: { sha: git(["rev-parse", "refs/heads/main"]) } };
    if (method === "GET" && kind === "commits") return { tree: { sha: git(["rev-parse", sha + "^{tree}"]) } };
    if (method === "GET" && kind === "trees") {
      const rows = git(["ls-tree", "-r", sha]).split("\n").filter(Boolean);
      return { tree: rows.map((row) => { const [info, file] = row.split("\t"); const [mode, type, id] = info.split(" "); return { path: file, mode, type, sha: id }; }) };
    }
    if (method === "POST" && kind === "blobs") return { sha: git(["hash-object", "-w", "--stdin"], { input: Buffer.from(body.content, "base64") }) };
    if (method === "POST" && kind === "trees") {
      const env = { GIT_INDEX_FILE: join(bare, "fake-index") };
      git(["read-tree", body.base_tree ?? "--empty"], { env });
      for (const item of body.tree) {
        git(item.sha === null ? ["update-index", "--force-remove", item.path] : ["update-index", "--add", "--cacheinfo", item.mode + "," + item.sha + "," + item.path], { env });
      }
      return { sha: git(["write-tree"], { env }) };
    }
    if (method === "POST" && kind === "commits") {
      const who = (item) => {
        const [, sign, hours, minutes] = /([+-])(\d\d):(\d\d)$/u.exec(item.date);
        return item.name + " <" + item.email + "> " + Date.parse(item.date) / 1000 + " " + sign + hours + minutes;
      };
      const raw = ["tree " + body.tree, ...body.parents.map((id) => "parent " + id), "author " + who(body.author), "committer " + who(body.committer), "", body.message].join("\n");
      const made = git(["hash-object", "-t", "commit", "-w", "--stdin"], { input: raw });
      // 模拟别人恰好在这时推送。
      if (process.env.FAKE_RACE) git(["update-ref", "refs/heads/main", process.env.FAKE_RACE]);
      return { sha: made };
    }
    if (method === "PATCH" && kind === "refs") {
      try { git(["merge-base", "--is-ancestor", "refs/heads/main", body.sha]); } catch { if (!body.force) return undefined; }
      git(["update-ref", "refs/heads/main", body.sha]);
      return { object: { sha: body.sha } };
    }
    throw new Error("未模拟的接口 " + method + " " + path);
  }
  https.request = (options, onResponse) => {
    const req = new EventEmitter();
    let sent = "";
    req.setTimeout = () => {};
    req.write = (chunk) => { sent += chunk; };
    req.end = () => setImmediate(() => {
      try {
        assert.equal(options.host, "api.github.com");
        const body = sent ? JSON.parse(sent) : undefined;
        appendFileSync(logFile, JSON.stringify({ method: options.method, path: options.path, force: body?.force }) + "\n");
        const doc = handle(options.method, options.path, body);
        const res = new EventEmitter();
        res.statusCode = doc === undefined ? 422 : 200;
        onResponse(res);
        res.emit("data", Buffer.from(JSON.stringify(doc ?? { message: "Update is not a fast forward" })));
        res.emit("end");
      } catch (error) { req.emit("error", error); }
    });
    return req;
  };
  syncBuiltinESMExports();
}

async function run() {
  // 安装包用户可能没有 git，也用不到同步脚本。
  try { gitIn(tmpdir(), ["--version"]); } catch {
    console.log("[push] skip: 本机没有 git");
    return;
  }
  // —— 失败原因判定：真实文案 ——
  for (const [text, expected] of [
    [" ! [rejected]        abc -> main (non-fast-forward)\nerror: failed to push some refs to 'https://github.com/a/b.git'", "rejected"],
    [" ! [rejected]        abc -> main (fetch first)", "rejected"],
    [" ! [remote rejected] abc -> main (protected branch hook declined)\nfatal: the remote end hung up unexpectedly", "rejected"],
    ["fatal: Authentication failed for 'https://github.com/a/b.git/'", "auth"],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", "auth"],
    ["remote: Permission to a/b.git denied to c.\nfatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403", "auth"],
    ["git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.", "auth"],
    ["fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", "network"],
    ["fatal: unable to access 'https://github.com/a/b.git/': Failed to connect to 127.0.0.1 port 7890 after 2045 ms: Couldn't connect to server", "network"],
    ["fatal: unable to access 'https://github.com/a/b.git/': CONNECT tunnel failed, response 502", "network"],
    ["fatal: unable to access 'https://github.com/a/b.git/': schannel: failed to receive handshake, SSL/TLS connection failed", "network"],
    ["fatal: unable to access 'https://github.com/a/b.git/': Recv failure: Connection was reset", "network"],
    ["fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 503", "network"],
    ["fatal: something new", "unknown"],
    ["", "unknown"],
  ]) assert.equal(classifyPushFailure(text), expected, text);
  assert.equal(classifyPushFailure("", true), "network");
  assert.equal(classifyPushFailure("! [rejected] x (fetch first)", true), "rejected");
  console.log("[push] ok: 失败原因：远端拒绝、鉴权、网络和不明原因各自归类");

  const root = mkdtempSync(join(tmpdir(), "camel-push-"));
  const denied = createServer((_req, res) => { res.writeHead(401, { "www-authenticate": 'Basic realm="fixture"' }); res.end(); });
  const closed = createServer();
  const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
  const deniedUrl = "http://127.0.0.1:" + await listen(denied) + "/repo.git";
  const offlineUrl = "http://127.0.0.1:" + await listen(closed) + "/repo.git";
  await new Promise((resolve) => closed.close(resolve));

  /**
   * 模板只建一次，各场景复制一份：本地比远端多一个提交；远端另存两个「别人的提交」，
   * theirs 改了文件，same 内容不变只有 SHA 不同。Windows 上启动一次 git 约 80 毫秒，逐个场景重建太慢。
   */
  const template = join(root, "template");
  const { base, head, theirs, same } = (() => {
    const work = join(template, "work"), bare = join(template, "remote.git");
    mkdirSync(join(work, "scripts"), { recursive: true });
    for (const name of ["gh-push.mjs", "_push-policy.mjs", "check-index-fresh.mjs"]) copyFileSync(join(dirname(SELF), name), join(work, "scripts", name));
    writeFileSync(join(work, "package.json"), JSON.stringify({ private: true, scripts: { check: "node check.mjs" } }));
    writeFileSync(join(work, "check.mjs"), "console.log('fixture check ran'); process.exit(process.env.FIXTURE_CHECK_FAIL ? 1 : 0);\n");
    writeFileSync(join(work, "a.txt"), "one");
    gitIn(work, ["init", "-q", "-b", "main"]);
    appendFileSync(join(work, ".git", "config"), [
      '[user]', '\tname = fixture', '\temail = fixture@example.invalid', '[commit]', '\tgpgsign = false',
      '[core]', '\thooksPath = no-hooks', '[remote "origin"]', '\turl = https://github.com/fixture/repo.git', '',
    ].join("\n"));
    const commit = (text, ...flags) => { gitIn(work, ["add", "-A"]); gitIn(work, ["commit", "-q", "-m", text, ...flags]); return gitIn(work, ["rev-parse", "HEAD"]); };
    const base = commit("base");
    const same = commit("same content", "--allow-empty");
    gitIn(work, ["reset", "-q", "--hard", base]);
    writeFileSync(join(work, "b.txt"), "theirs");
    const theirs = commit("theirs");
    gitIn(template, ["init", "-q", "--bare", "-b", "main", bare]);
    gitIn(work, ["push", "-q", bare, base + ":refs/heads/main", same + ":refs/heads/same", theirs + ":refs/heads/theirs"]);
    // 本地不能留着别人的提交对象，否则测不到「远端有本地不认识的提交」。
    gitIn(work, ["reset", "-q", "--hard", base]);
    gitIn(work, ["reflog", "expire", "--expire=now", "--all"]);
    gitIn(work, ["prune", "--expire=now"]);
    writeFileSync(join(work, "a.txt"), "two");
    return { base, same, theirs, head: commit("local change") };
  })();
  /** push 决定原生推送会遇到什么，main 是远端当前的提交。 */
  function setup(name, push, main = base) {
    const dir = join(root, name), work = join(dir, "work"), bare = join(dir, "remote.git");
    cpSync(template, dir, { recursive: true });
    const target = { ok: bare.replaceAll("\\", "/"), auth: deniedUrl, network: offlineUrl }[push];
    appendFileSync(join(work, ".git", "config"), '[url "' + target + '"]\n\tpushInsteadOf = https://github.com/fixture/repo.git\n');
    writeFileSync(join(bare, "refs", "heads", "main"), main + "\n");
    return { dir, work, bare, git: (...args) => gitIn(work, args), remote: () => gitIn(bare, ["rev-parse", "refs/heads/main"]) };
  }
  async function sync(repo, args = [], extra = {}) {
    const logFile = join(repo.dir, "api.log");
    rmSync(logFile, { force: true });
    const child = spawn(process.execPath, ["--import=" + pathToFileURL(SELF).href, join(repo.work, "scripts", "gh-push.mjs"), ...args], {
      cwd: repo.work, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: cleanEnv({
        GH_TOK: "fixture", HOME: repo.dir, USERPROFILE: repo.dir, FAKE_REMOTE: repo.bare, FAKE_LOG: logFile, ...extra,
      }),
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const code = await new Promise((resolve) => child.on("close", resolve));
    const calls = existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
    return { code, output, calls, patches: calls.filter((call) => call.method === "PATCH") };
  }

  const cases = {
    async "快进：原生推送成功，不碰 API"() {
      const repo = setup("ok", "ok");
      const result = await sync(repo);
      assert.equal(result.code, 0, result.output);
      assert.match(result.output, /fixture check ran/u);
      assert.equal(repo.remote(), head);
      assert.equal(result.calls.length, 0);
    },
    async "非快进：直接报错，不走 API，远端原样"() {
      const repo = setup("rejected", "ok", theirs);
      const result = await sync(repo);
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /远端拒绝了这次推送/u);
      assert.equal(result.calls.length, 0);
      assert.equal(repo.remote(), theirs);
    },
    async "鉴权失败：直接报错，不走 API"() {
      const repo = setup("auth", "auth");
      const result = await sync(repo);
      assert.equal(result.code, 1, result.output);
      assert.match(result.output, /鉴权失败/u);
      assert.equal(result.calls.length, 0);
      assert.equal(repo.remote(), base);
    },
    async "网络失败：改走 API，快进更新且 SHA 一致"() {
      const repo = setup("network", "network");
      const result = await sync(repo);
      assert.equal(result.code, 0, result.output);
      assert.equal(repo.remote(), head);
      assert.deepEqual(result.patches.map((call) => call.force), [false]);
    },
    async "走 API 时远端有别人的改动：停下，不更新引用"() {
      const repo = setup("api-foreign", "network", theirs);
      for (const env of [{}, { SKIP_GIT_PUSH: "1" }]) {
        const result = await sync(repo, [], env);
        assert.equal(result.code, 1, result.output);
        assert.match(result.output, /有本地没有的改动/u);
        assert.equal(result.calls.filter((call) => call.method !== "GET").length, 0);
        assert.equal(repo.remote(), theirs);
      }
    },
    async "同步期间远端被别人更新：由快进校验拦下"() {
      const repo = setup("race", "network");
      const result = await sync(repo, [], { FAKE_RACE: theirs });
      assert.equal(result.code, 1, result.output);
      assert.deepEqual(result.patches.map((call) => call.force), [false]);
      assert.equal(repo.remote(), theirs);
    },
    async "仅 SHA 不同、内容与本地历史一致：叠加提交，保留远端历史"() {
      const repo = setup("graft", "network", same);
      const result = await sync(repo);
      assert.equal(result.code, 0, result.output);
      assert.deepEqual(result.patches.map((call) => call.force), [false]);
      assert.equal(gitIn(repo.bare, ["rev-parse", "main^"]), same);
      assert.equal(gitIn(repo.bare, ["rev-parse", "main^{tree}"]), repo.git("rev-parse", "HEAD^{tree}"));
    },
    async "远端已领先本地：不回退"() {
      const repo = setup("ahead", "network");
      gitIn(repo.work, ["push", "-q", repo.bare, "HEAD:refs/heads/main"]);
      repo.git("reset", "-q", "--hard", base);
      const result = await sync(repo);
      assert.equal(result.code, 0, result.output);
      assert.equal(result.patches.length, 0);
      assert.equal(repo.remote(), head);
    },
    async "功能分支与分离头指针：不推，显式参数才放行"() {
      const repo = setup("branch", "ok");
      repo.git("switch", "-q", "-c", "feature");
      const refused = await sync(repo);
      assert.equal(refused.code, 1);
      assert.match(refused.output, /分支是 feature/u);
      assert.doesNotMatch(refused.output, /fixture check ran/u);
      repo.git("switch", "-q", "--detach");
      assert.equal((await sync(repo)).code, 1);
      assert.equal(repo.remote(), base);
      assert.equal((await sync(repo, ["--allow-branch"])).code, 0);
      assert.equal(repo.remote(), head);
    },
    async "自检未通过：不推，静默模式也留下原因"() {
      const repo = setup("check-fail", "ok");
      const result = await sync(repo, ["--quiet"], { FIXTURE_CHECK_FAIL: "1" });
      assert.equal(result.code, 1);
      assert.match(result.output, /fixture check ran[\s\S]*npm run check 未通过/u);
      assert.equal(result.calls.length, 0);
      assert.equal(repo.remote(), base);
    },
  };
  try {
    // 各场景互不共享目录，并行跑以免拖慢 npm run check。
    const results = await Promise.allSettled(Object.values(cases).map((fn) => fn()));
    Object.keys(cases).forEach((name, i) => {
      console.log("[push] " + (results[i].status === "fulfilled" ? "ok: " : "FAIL: ") + name);
      if (results[i].status === "rejected") console.error(results[i].reason);
    });
    if (results.some((item) => item.status === "rejected")) process.exitCode = 1;
    else console.log("check-gh-push: 全部通过");
  } finally {
    denied.close();
    denied.closeAllConnections();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
