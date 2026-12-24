#!/usr/bin/env node
/**
 * node scripts/check-local-api.mjs —— 本机只读额度接口与 delegate 调用入口。
 * 全程离线：临时 DSH_HOME、真实回环代理、假的 MCP 桥和假的宿主会话。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

const home = realpathSync(mkdtempSync(join(tmpdir(), "camel-local-api-")));
Object.assign(process.env, {
  DSH_HOME: home, DSH_POOL_SHIM_TOKEN: "check-local-api-key", DSH_POOL_SHIM_PORT: "0",
  DSH_POOL_BURN_FIRST_DISABLE: "1", DSH_POOL_EXPIRY_REGISTRY_DISABLE: "1",
});
installHostDepsStub({ force: true });
const KEY = "check-local-api-key";
const SECRET = "绝不能带出来的内容";
const ok = (label) => console.log("[local-api] ok: " + label);

const { createPoolProxy } = await import("../lib/providers/pool/index.js");
const { quotaDocument, delegateState } = await import("../lib/providers/pool/local-api.js");
const core = await import("../lib/shared/pool.js");

// ── 1. 额度文档：白名单字段 ──────────────────────────────────────────────
{
  const now = Date.parse("2026-12-23T08:00:00.000Z");
  const days = Array.from({ length: 7 }, (_, i) => ({ date: "2026-12-" + (17 + i), served: 1, failed: 0, extra: SECRET }));
  const doc = quotaDocument({
    credits: { total: 1200.5, accounts: [{ route: "a", nickname: SECRET }] },
    models: [{ id: SECRET }], codearts: { token: SECRET },
    pool: {
      routes: [
        { key: "a", displayName: "渠道 A", remaining: 1000.5, identity: { userId: SECRET }, expiryNote: SECRET },
        { key: "b", displayName: "渠道 B", remaining: 200, fallbackReason: "stale", error: SECRET },
        { key: "c", displayName: "渠道 C", remaining: 0, fallbackReason: "empty", windowWaitMs: 120_000 },
        { key: "d", displayName: "渠道 D", fallbackReason: "offline", error: SECRET },
        { key: "e", displayName: "渠道 E", syntheticBalance: true },
        { key: "f", displayName: "渠道 F", fallbackReason: "unknown" },
      ],
      broken: [{ key: "a", kind: "quota", leftMs: 90_000, reason: SECRET }, { key: "c", kind: "quota", leftMs: 45_000 }],
    },
  }, [
    { key: "a", displayName: "渠道 A", served: 7, failed: 0, successRate: 100, days },
    { key: "已删除的渠道", displayName: SECRET, served: 1, failed: 1, successRate: 50, days },
  ], now);
  assert.deepEqual(Object.keys(doc), ["ok", "generatedAt", "total", "channels"]);
  assert.equal(doc.total, 1200.5);
  for (const c of doc.channels) assert.deepEqual(Object.keys(c), ["key", "name", "balance", "status", "cooldownUntil", "health"]);
  assert.deepEqual(doc.channels.map((c) => [c.key, c.balance, c.status]),
    [["a", 1000.5, "ok"], ["b", 200, "stale"], ["c", 0, "empty"], ["d", null, "offline"], ["e", null, "unmetered"], ["f", null, "unknown"]]);
  assert.equal(doc.channels[0].cooldownUntil, "2026-12-23T08:01:30.000Z");
  assert.equal(doc.channels[1].cooldownUntil, null);
  assert.equal(doc.channels[2].cooldownUntil, "2026-12-23T08:02:00.000Z");
  assert.deepEqual(Object.keys(doc.channels[0].health), ["served", "failed", "successRate", "days"]);
  assert.deepEqual(doc.channels[0].health.days[0], { date: "2026-12-17", served: 1, failed: 0 });
  assert.equal(doc.channels[1].health, null);
  assert.ok(!JSON.stringify(doc).includes(SECRET), "账号标识、原始报错、凭据都不能出现");
  ok("额度文档只含总积分、渠道余额/状态、冷却时间和 7 天健康度");
}

// ── 2. 会话事件 → 状态 ───────────────────────────────────────────────────
const say = (turn, text) => ({ type: "assistant/message", data: { turn, message: { content: [{ type: "text", text }] } } });
{
  const start = { type: "turn/start", data: { turn: 1 } };
  const end = (reason) => ({ type: "turn/end", data: { turn: 1, reason } });
  const header = { type: "request/header", data: { header: { config: { provider: "dsh-pool", model: "m-real" } } } };
  assert.equal(delegateState([]).state, "queued");
  assert.deepEqual(delegateState([start, header, say(1, "先看看")]),
    { state: "running", model: "m-real", text: "先看看", error: "", steps: [] });
  const done = delegateState([start, header, say(1, "先看看"),
    { type: "tool/call", data: { callId: "1", name: "write_file", arguments: SECRET } },
    { type: "tool/call", data: { callId: "2", name: "shell" } },
    { type: "tool/result", data: { message: { toolCallId: "1", content: [{ type: "text", text: SECRET }] } } },
    { type: "tool/result", data: { message: { toolCallId: "2", isError: true, content: [] } } },
    say(1, "改好了"), say(1, ""), end({ kind: "completed" }),
    { type: "turn/start", data: { turn: 2 } }, say(2, "用户后来在界面里接着聊的")]);
  assert.equal(done.state, "done");
  assert.equal(done.text, "改好了", "只取自己这一轮的最后一条正文");
  assert.deepEqual(done.steps, [{ id: "1", name: "write_file", status: "completed" }, { id: "2", name: "shell", status: "failed" }]);
  assert.ok(!JSON.stringify(done).includes(SECRET), "工具参数和输出不带出来");
  const failed = delegateState([start, end({ kind: "error", error: { message: '429: {"message":"路由均被限流","routes":[{"route":"trae"}]}' } })]);
  assert.deepEqual([failed.state, failed.error], ["failed", "路由均被限流"]);
  assert.equal(delegateState([start, end({ kind: "aborted", reason: { kind: "user" } })]).state, "stopped");
  assert.equal(delegateState([start, say(1, "半截"), end({ kind: "max-tokens" })]).state, "failed");
  ok("状态取自真实会话事件：排队、进行中、完成、失败、停止");
}

// ── 3. 真实回环代理 ──────────────────────────────────────────────────────
const bridgeCalls = [];
let bridgeReply;
const bridge = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const rpc = JSON.parse(raw);
  bridgeCalls.push({ path: req.url, host: req.headers.host, auth: req.headers.authorization, params: rpc.params });
  const text = typeof bridgeReply === "string" ? bridgeReply : JSON.stringify(bridgeReply);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text }], ...(typeof bridgeReply === "string" ? { isError: true } : {}) } }));
});
await new Promise((resolve) => bridge.listen(0, "127.0.0.1", resolve));
const runtimeFile = join(home, "bridge-runtime.json");
const runtime = (patch = {}) => writeFileSync(runtimeFile, JSON.stringify({
  schema: "dsh-nats-collab/bridge-runtime@1", kind: "dsh-nats-collab.mcp-bridge", host: "127.0.0.1",
  port: bridge.address().port, mcpPath: "/plugins/dsh-nats-collab/mcp", pid: process.pid, ...patch,
}));

const agents = new Map();
let creditReads = 0, modelReads = 0;
const release = core.registerPoolRoute({
  key: "one", kind: "fixture", providerId: "one", channelId: "one", displayName: "渠道一", priority: 1,
  token: async () => SECRET, chatUrl: () => "http://127.0.0.1:1/x", fetch: () => { throw new Error("不应请求上游"); },
  hidden: () => [], credits: async () => { creditReads++; return { status: "signed-in", credits: { remaining: 100, total: 120 } }; },
  models: () => { modelReads++; return [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", input: ["text"], contextWindow: 64000, maxTokens: 4096 }]; },
});
const proxy = createPoolProxy({
  readPreferences: () => ({ poolEnabled: true }),
  ctx: { get: (name) => (name === "agents" ? agents : undefined) },
});
try {
  await proxy.ready;
  const call = async (method, path, { key = KEY, body, headers = {} } = {}) => {
    const res = await fetch(proxy.baseUrl() + path, {
      method, headers: { ...(key ? { authorization: "Bearer " + key } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const type = (r) => [r.status, r.json.error?.type];

  for (const [method, path] of [["GET", "/v1/quota"], ["POST", "/v1/delegate"], ["GET", "/v1/delegate?thread=x"], ["DELETE", "/v1/delegate?thread=x"]]) {
    assert.deepEqual(type(await call(method, path, { key: "" })), [401, "pool_unauthorized"], method + path);
    assert.deepEqual(type(await call(method, path, { key: "wrong" })), [401, "pool_unauthorized"], method + path);
    assert.deepEqual(type(await call(method, path, { headers: { origin: "https://evil.example" } })), [403, "pool_forbidden"], method + path);
  }
  assert.equal(bridgeCalls.length, 0);
  ok("没有 Key、Key 错误、非本机来源一律拒绝，且不触达桥");

  const beforeModels = modelReads;
  const quota = await call("GET", "/v1/quota");
  assert.equal(quota.status, 200);
  assert.deepEqual(quota.json.channels.map((c) => c.key), ["one"]);
  assert.equal(creditReads, 0, "只读缓存，不向上游刷新余额");
  await core.refreshPoolCredits({ force: true });
  const fresh = await call("GET", "/v1/quota?refresh=1&auto=1");
  assert.deepEqual([fresh.json.total, fresh.json.channels[0].balance], [100, 100]);
  assert.equal(creditReads, 1, "带参数也不能触发刷新");
  assert.deepEqual(type(await call("POST", "/v1/quota", { body: {} })), [405, "method_not_allowed"]);
  assert.equal(modelReads, beforeModels, "只读额度不应全量发现和排序模型");
  const reference = await core.poolStatusDocument({ refresh: false });
  const now = Date.now();
  assert.deepEqual(quotaDocument(core.poolQuotaSnapshot(), [], now), quotaDocument(reference, [], now));
  ok("额度接口只读缓存，跳过模型发现且结果与完整快照一致");

  const project = join(home, "项目");
  mkdirSync(project);
  const send = (extra = {}) => call("POST", "/v1/delegate", { body: { task: "改一行", cwd: project, ...extra } });
  assert.deepEqual(type(await send({ task: " " })), [400, "invalid_request_error"]);
  assert.deepEqual(type(await send({ cwd: "相对路径" })), [400, "invalid_request_error"]);
  assert.deepEqual(type(await send({ cwd: join(home, "不存在") })), [400, "invalid_request_error"]);
  assert.deepEqual(type(await send({ task: "长".repeat(50_000) })), [413, "task_too_large"]);
  assert.deepEqual(type(await call("POST", "/v1/delegate", { body: "{" })), [400, "invalid_request_error"]);
  assert.deepEqual(type(await send()), [503, "bridge_offline"]);
  for (const bad of [{ host: "10.0.0.1" }, { schema: "x" }, { mcpPath: "/else" }, { port: 0 }, { pid: process.pid + 1 }]) {
    runtime(bad);
    assert.deepEqual(type(await send()), [503, "bridge_offline"], JSON.stringify(bad));
  }
  assert.equal(bridgeCalls.length, 0);
  runtime();
  ok("参数不对、桥不在线或不属于本进程时不派活");

  for (const [text, status, kind] of [
    ["CWD_NOT_ALLOWED: cwd outside spawn allowlist", 403, "cwd_not_allowed"],
    ["workspace_locked: write-lock (holder=session-x)", 409, "workspace_locked"],
    ["workspace_locked: active-limit (holder=)", 409, "active_limit"],
    ["POOL_ROUTES_UNAVAILABLE: pool registry empty", 503, "delegate_failed"],
    ["SPAWN_FAILED: create-failed: boom", 502, "delegate_failed"],
  ]) {
    bridgeReply = text;
    assert.deepEqual(type(await send()), [status, kind], text);
  }
  bridgeReply = { ok: true, sessionId: "s-lost", delivered: false, deliveryError: "agent-not-ready-within-timeout" };
  assert.deepEqual(type(await send()), [502, "delegate_failed"]);
  ok("桥拒绝时原因明确");

  bridgeCalls.length = 0;
  let cancelled = 0;
  const events = [{ type: "turn/start", data: { turn: 1 } }];
  agents.set("s-1", { id: "s-1", status: "running", cancel: (cause) => { cancelled++; assert.deepEqual(cause, { kind: "user" }); }, session: { readEvents: () => events } });
  agents.set("别人的会话", { id: "别人的会话", status: "running", cancel: () => { throw new Error("不许动"); }, session: { readEvents: () => { throw new Error("不许读"); } } });
  bridgeReply = { ok: true, sessionId: "s-1", delivered: true };
  const started = await send();
  assert.deepEqual([started.status, started.json], [202, { ok: true, thread: "s-1", state: "queued" }]);
  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].path, "/plugins/dsh-nats-collab/mcp");
  assert.equal(bridgeCalls[0].host, "127.0.0.1:" + bridge.address().port);
  assert.equal(bridgeCalls[0].auth, undefined, "池的 Key 不转交给桥");
  assert.deepEqual(bridgeCalls[0].params, { name: "delegate_to_dsh", arguments: { task: "改一行", model_route: "one", cwd: project, notify_target: "none" } });
  ok("调用走现有 MCP 桥的 delegate_to_dsh");

  const look = (thread, method = "GET") => call(method, "/v1/delegate?thread=" + encodeURIComponent(thread));
  assert.equal((await look("s-1")).json.state, "running");
  assert.deepEqual(type(await look("别人的会话")), [404, "thread_not_found"]);
  assert.deepEqual(type(await look("别人的会话", "DELETE")), [404, "thread_not_found"]);
  assert.equal((await look("s-1", "DELETE")).status, 200);
  assert.equal(cancelled, 1);
  events.push({ type: "request/header", data: { header: { config: { model: "m-real" } } } }, say(1, "好了"), { type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } });
  assert.deepEqual([(await look("s-1")).json.state, (await look("s-1")).json.text], ["done", "好了"]);
  // 同一个项目再来活：桥的写锁要到会话卸载才放，所以接着用自己上次开的会话，不再找桥
  const sent = [];
  const s1 = agents.get("s-1");
  s1.followup = (message) => { sent.push(message); };
  assert.deepEqual(type(await send({ task: "返工" })), [409, "workspace_locked"], "用户正在那个会话里聊，不插队");
  s1.status = "idle";
  const [again, twice] = await Promise.all([send({ task: "返工" }), send({ task: "重复点击" })]);
  assert.deepEqual([again.status, again.json], [202, { ok: true, thread: "s-1", state: "queued" }]);
  assert.deepEqual(type(twice), [409, "workspace_locked"], "同时来两件只接一件");
  assert.equal(bridgeCalls.length, 1, "没有再开会话");
  assert.deepEqual([sent.length, sent[0].role, sent[0].content], [1, "user", [{ type: "text", text: "返工" }]]);
  assert.ok(typeof sent[0].id === "string" && sent[0].source.kind.startsWith("plugin:"));
  assert.deepEqual([(await look("s-1")).json.state, (await look("s-1")).json.text], ["queued", ""], "不能把上一件的结果当成这一件的");
  events.push({ type: "turn/start", data: { turn: 2 } }, say(2, "返工好了"), { type: "turn/end", data: { turn: 2, reason: { kind: "completed" } } });
  const redone = (await look("s-1")).json;
  assert.deepEqual([redone.state, redone.text, redone.model], ["done", "返工好了", "m-real"], "宿主只在模型变化时记一条，要往前找");
  const other = join(home, "另一个项目");
  mkdirSync(other);
  bridgeReply = "workspace_locked: write-lock (holder=别人的会话)";
  assert.deepEqual(type(await send({ cwd: other })), [409, "workspace_locked"]);
  assert.equal(bridgeCalls.length, 2, "别的项目照常走桥，别人的会话不接手");
  ok("同一个项目再派活时接着用自己开的会话");

  agents.delete("s-1");
  assert.equal((await look("s-1")).json.text, "返工好了", "会话关掉后仍能取到已经读过的结果");
  assert.equal((await look("s-1", "DELETE")).status, 200);
  assert.equal(cancelled, 1, "已经结束的不再取消");
  agents.set("s-2", { id: "s-2", session: { readEvents: () => [{ type: "turn/start", data: { turn: 1 } }] } });
  bridgeReply = { ok: true, sessionId: "s-2", delivered: true };
  await send();
  agents.delete("s-2");
  assert.equal((await look("s-2")).json.state, "gone", "没做完就被关掉，要说清楚");
  ok("只能查看和停止自己派出的会话");

  // ── 4. 现有接口不变 ────────────────────────────────────────────────────
  assert.deepEqual((await call("GET", "/healthz", { key: "" })).json, { status: "ok", provider: "dsh-pool", routes: 1 });
  assert.deepEqual((await call("GET", "/v1/models")).json.data.map((m) => m.id), (await call("GET", "/models")).json.data.map((m) => m.id));
  assert.deepEqual(type(await call("POST", "/v1/chat/completions", { body: { model: "没有这个模型" } })), [402, "pool_exhausted"]);
  assert.deepEqual(type(await call("GET", "/v1/other")), [404, "pool_not_found"]);
  const own = [...readFileSync(new URL("../lib/providers/pool/local-api.js", import.meta.url), "utf8").matchAll(/url\.pathname === "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(own, ["/v1/quota", "/v1/delegate"]);
  ok("原有路径和返回不变，只多了 /v1/quota 和 /v1/delegate");
} finally {
  release?.();
  proxy.close();
  bridge.closeAllConnections();
  bridge.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 3 });
}
console.log("check-local-api: 全部通过");
