// verify-authless-e2e.mjs —— 匿名线路（authless）端到端回归：
//
//   背景：Kilo AI Gateway 这类上游**不校验 Authorization**（实测：不带头 200，
//   带 `Bearer sk-placeholder` 401 INVALID_TOKEN）。旧实现有两道闸把它挡在池外：
//     ① registerCustomRoutes 里「没 key 就跳过注册」；
//     ② upstreamHeaders 无条件发 `authorization: Bearer <token>`，空值反被判非法。
//
//   本脚本用一条真实穿过池代理的请求证明四层都通了：
//     A. authless 条目即使没有 connect-auth/<id>.key，也会被注册进池；
//     B. 池转发时**不发** authorization 头（假上游见到头就回 401，与 Kilo 同款行为）；
//     C. 客户端拿到 200 与上游真内容；
//     D. 对照组：同样没写 key 但**不是** authless 的条目仍然不注册（不能把闸门整体拆了）。
import http from "node:http";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot, skip, installHostDeps } from "./_paths.mjs";

const ROOT = repoRoot(process.argv[2]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-authless-"));
process.env.DSH_HOME = tmp;
process.env.DSH_POOL_SHIM_TOKEN = "hindsight-pool-local-7f3a9c2e1b8d4f6a5c0e9d2b8f4a6c1e";

const AUTH_MODEL = "kilo-auto/free";
const NOKEY_MODEL = "nokey-model";

// ── 假上游：与 Kilo 同款语义 —— 见到 authorization 头就 401，不带才 200 ──
const seen = [];
const upstream = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const auth = req.headers.authorization;
    seen.push(auth === undefined ? null : String(auth));
    if (auth !== undefined) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "Invalid token" } }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
    res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "OK" } }] }) + "\n\n");
    res.write("data: [DONE]\n\n");
    res.end();
  });
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const BASE = "http://127.0.0.1:" + upstream.address().port + "/api/v1";

// ── 注册表：一条匿名线路 + 一条缺 key 的普通自定义线路 ──
fs.writeFileSync(path.join(tmp, "connect-channels.json"), JSON.stringify({
  version: 1,
  channels: [
    { id: "kilo", kind: "custom", displayName: "Kilo", baseUrl: BASE, apiPath: "/chat/completions", models: [AUTH_MODEL], authless: true },
    { id: "nokey", kind: "custom", displayName: "NoKey", baseUrl: BASE, apiPath: "/chat/completions", models: [NOKEY_MODEL] },
  ],
}));

installHostDeps();
let PL;
let CR;
try {
  CR = await import(pathToFileURL(path.join(ROOT, "lib/providers/pool/custom-routes.js")).href);
  PL = await import(pathToFileURL(path.join(ROOT, "lib/providers/pool/index.js")).href);
} catch (e) {
  if (e && e.code === "ERR_MODULE_NOT_FOUND") {
    skip("verify-authless-e2e", "宿主依赖缺失：" + String(e.message).split("\n")[0] + "（见 docs/SELFCHECK.md 的宿主依赖说明）");
  }
  throw e;
}
const S = await import(pathToFileURL(path.join(ROOT, "lib/shared/pool.js")).href);

const results = [];
const ok = (n, d) => results.push("PASS " + n + (d ? " — " + d : ""));

const warns = [];
const releases = await CR.registerCustomRoutes({ logger: { warn: (m) => warns.push(String(m)), info: () => {} } });
const keys = S.poolRoutes().map((r) => r.key);

assert.ok(keys.includes("kilo"), "A 匿名线路应被注册进池，实际路由：" + JSON.stringify(keys));
assert.ok(!keys.includes("nokey"), "D 缺 key 的普通线路不应被注册，实际路由：" + JSON.stringify(keys));
assert.ok(warns.some((w) => w.includes("nokey")), "D 应留下一条「未写 API Key」warn，实际：" + JSON.stringify(warns));
ok("A 无 key 的匿名线路仍被注册", "routes=" + JSON.stringify(keys));
ok("D 缺 key 的普通线路仍被拦下", "warn=" + JSON.stringify(warns));

// ── 穿过池代理发一次真请求 ──
S.setPoolProviderActive(true);
const proxy = PL.createPoolProxy({ readPreferences: () => ({}), logger: { warn: () => {} } });
const addr = await proxy.ready;
const TOKEN = proxy.token();

function post(model) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ model, messages: [{ role: "user", content: "reply with just OK" }], stream: true, max_tokens: 16 });
    const req = http.request({
      host: "127.0.0.1", port: addr.port, method: "POST", path: "/v1/chat/completions",
      headers: { "content-type": "application/json", authorization: "Bearer " + TOKEN, "content-length": Buffer.byteLength(payload) },
    }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => resolve({ status: res.statusCode, body: raw }));
    });
    req.on("error", reject);
    req.setTimeout(30000, () => req.destroy(new Error("client timeout")));
    req.end(payload);
  });
}

const r = await post(AUTH_MODEL);
assert.equal(r.status, 200, "C 应 200，实际 " + r.status + " " + String(r.body).slice(0, 400));
assert.ok(String(r.body).includes("OK"), "C 应拿到上游真内容，实际 " + String(r.body).slice(0, 300));
assert.equal(seen.length, 1, "上游应被调用一次，实际 " + seen.length);
assert.equal(seen[0], null, "B 转发不得携带 authorization 头，实际上游收到：" + JSON.stringify(seen[0]));
ok("B 转发不带 authorization 头", "upstream saw=" + JSON.stringify(seen[0]));
ok("C 客户端拿到 200 真内容", "body 含 OK / status=" + r.status);

proxy.close();
upstream.close();
for (const off of releases) off();
await new Promise((res) => setTimeout(res, 50));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(results.join("\n"));
console.log("ALL_AUTHLESS_E2E_ASSERTIONS_PASSED");
