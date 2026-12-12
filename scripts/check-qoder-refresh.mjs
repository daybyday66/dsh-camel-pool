#!/usr/bin/env node
/**
 * qoder 会话票（`drt-`）自续的离线自检。
 *
 * 只覆盖 `createSessionStore().current()` 里 2026-12-11 新加的那一级：
 * 「本地会话文件过期 → 用文件里的 `drt-` 打 `/api/v1/deviceToken/refresh` → 把
 * **轮换后的** refreshToken 落盘」。用一个本地 HTTP 假上游，不碰真 Qoder。
 *
 * 为什么值得单独一个脚本：这条路径的失败是**静默**的。服务端每刷一次就换一枚
 * 一次性 drt-，代码若在拿到响应后没能落盘（抛异常、写错字段、少写 refreshToken），
 * 表面上 current() 还能回一个新 dt-，但下一次就永远救不回来了 —— 必须由断言钉死
 * 「响应一回来就把新 drt- 写进文件」。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();
const { createSessionStore } = await import("../lib/providers/qoder/index.js");

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [refresh] ok: ${label}`);
}

/** 假上游：记录打进来的请求，按 `mode` 决定回什么。 */
function startUpstream() {
  /** @type {{path: string, method: string, headers: Record<string, string>, body: string}[]} */
  const hits = [];
  const state = { mode: "ok", rotate: 0 };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      hits.push({ path: req.url ?? "", method: req.method ?? "", headers: req.headers, body });
      if (state.mode === "unauthorized") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end('{"errorCode":"Unauthorized","message":"refresh token revoked"}');
        return;
      }
      if (state.mode === "empty") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"refresh_token":"drt-new"}');
        return;
      }
      state.rotate += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        device_token: `dt-new-${state.rotate}`,
        refresh_token: `drt-new-${state.rotate}`,
        token_type: "Bearer",
        expires_at: "2027-03-01T00:00:00Z",
        refresh_token_expires_at: "2028-01-01T00:00:00Z",
        created_at: new Date().toISOString(),
      }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({ server, hits, state, port: typeof address === "object" && address !== null ? address.port : 0 });
    });
  });
}

const dir = mkdtempSync(join(tmpdir(), "qoder-refresh-"));
const upstream = await startUpstream();
const sessionPath = join(dir, "qoder2-session.json");

function writeExpiredSession(overrides = {}) {
  const doc = {
    token: "dt-old-stale",
    refreshToken: "drt-old-once",
    expiresAt: "2020-01-01T00:00:00Z",
    uid: "uid-selftest",
    name: "selftest",
    email: "",
    ...overrides,
  };
  writeFileSync(sessionPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
  return doc;
}

function makeStore() {
  return createSessionStore({
    config: () => ({ openapiBase: `http://127.0.0.1:${upstream.port}` }),
    sessionFile: sessionPath,
    desktopImport: false,
    channelId: "qoder2",
    logger: { info: () => {}, warn: () => {}, debug: () => {} },
  });
}

try {
  // 1. 过期 + 有 drt- → 自动续期，并把轮换后的 drt- 落盘
  {
    const before = writeExpiredSession();
    upstream.hits.length = 0;
    upstream.state.mode = "ok";
    const store = makeStore();
    const cred = await store.current();
    assert.ok(cred !== undefined, "current() 应带回续期后的凭据");
    assert.equal(cred.token, "dt-new-1");
    assert.equal(cred.uid, "uid-selftest");
    ok("过期会话被 drt- 自动续期，返回新 dt-");

    assert.equal(upstream.hits.length, 1, "只打一次上游");
    const hit = upstream.hits[0];
    assert.equal(hit.method, "POST");
    assert.equal(hit.path, "/api/v1/deviceToken/refresh");
    assert.equal(hit.headers["authorization"], undefined, "刷新必须不带 Authorization");
    assert.deepEqual(JSON.parse(hit.body), { refresh_token: "drt-old-once" });
    ok("请求 = 裸 POST /api/v1/deviceToken/refresh，body 用 snake_case 的 refresh_token");

    const onDisk = JSON.parse(readFileSync(sessionPath, "utf8"));
    assert.equal(onDisk.token, "dt-new-1");
    assert.equal(onDisk.refreshToken, "drt-new-1");
    assert.notEqual(onDisk.refreshToken, before.refreshToken);
    assert.equal(onDisk.refreshTokenExpiresAt, "2028-01-01T00:00:00Z");
    assert.equal(Date.parse(onDisk.expiresAt), Date.parse("2027-03-01T00:00:00Z"));
    assert.equal(onDisk.uid, "uid-selftest", "uid 不能被写丢");
    assert.ok(typeof onDisk.refreshedAt === "string" && onDisk.refreshedAt.length > 0);
    ok("轮换后的 refreshToken 立刻落盘，uid/expiresAt 同步更新");
  }

  // 2. 续期后不再重复打上游
  {
    upstream.hits.length = 0;
    const store = makeStore();
    const cred = await store.current();
    assert.equal(cred?.token, "dt-new-1");
    assert.equal(upstream.hits.length, 0);
    ok("续期成功后 current() 只读文件，不重复打上游");
  }

  // 3. refreshState() 能区分「过期救得回来」与「必须重新登录」
  {
    writeExpiredSession();
    const state = makeStore().refreshState();
    assert.equal(state.expired, true);
    assert.equal(state.hasRefreshToken, true);
    assert.equal(state.renewable, true);
    ok("refreshState: 过期但带 drt- → renewable=true");

    writeExpiredSession({ refreshToken: "jrt-other-kind" });
    const other = makeStore().refreshState();
    assert.equal(other.hasRefreshToken, false);
    assert.equal(other.renewable, false);
    ok("refreshState: 非 drt- 前缀 → renewable=false（不会去打错端点）");

    const live = makeStore().refreshState();
    assert.equal(typeof live.expired, "boolean");
    ok("refreshState 在缺字段时也不抛");
  }

  // 4. 401 → 不抛、回 undefined、文件不动
  {
    const before = writeExpiredSession();
    upstream.hits.length = 0;
    upstream.state.mode = "unauthorized";
    const store = makeStore();
    const cred = await store.current();
    assert.equal(cred, undefined);
    const onDisk = JSON.parse(readFileSync(sessionPath, "utf8"));
    assert.equal(onDisk.refreshToken, before.refreshToken, "失败时不能动文件");
    assert.equal(onDisk.token, before.token);
    assert.equal(upstream.hits.length, 1);
    ok("refreshToken 被吊销（401）时不抛、不改文件，交给上层兜底");

    // 冷却：紧接着再问一次不打上游
    upstream.hits.length = 0;
    const again = await store.current();
    assert.equal(again, undefined);
    assert.equal(upstream.hits.length, 0, "失败后进入冷却，不应连打上游");
    ok("续期失败后进入冷却，避免每次状态查询都撞上游");
  }

  // 5. 响应缺 device_token → 视为失败（不能把空 token 写进文件）
  {
    writeExpiredSession({ refreshToken: "drt-cool-down-bypass" });
    upstream.hits.length = 0;
    upstream.state.mode = "empty";
    // 新 store = 新冷却计时
    const store = makeStore();
    const cred = await store.current();
    assert.equal(cred, undefined);
    const onDisk = JSON.parse(readFileSync(sessionPath, "utf8"));
    assert.equal(onDisk.token, "dt-old-stale");
    ok("响应没有 device_token 时按失败处理，不写坏文件");
  }

  // 6. 没有 refreshToken 的文件不触发任何请求
  {
    writeExpiredSession({ refreshToken: "" });
    upstream.hits.length = 0;
    upstream.state.mode = "ok";
    const store = makeStore();
    const cred = await store.current();
    assert.equal(cred, undefined);
    assert.equal(upstream.hits.length, 0);
    ok("没有 refreshToken 时直接返回 undefined，不打上游");
  }
} finally {
  upstream.server.close();
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\ncheck-qoder-refresh: 全部通过（${passed} 项）`);
