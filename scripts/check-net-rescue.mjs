#!/usr/bin/env node
/**
 * scripts/check-net-rescue.mjs — 网络兜底不得把同一个 POST 发两遍。
 *
 * 全部用本机真实套接字，不打外网。每个场景都在独立子进程里跑两轮：
 *   · bare    没有 undici，directFetch 直接走 node:http；
 *   · undici  有 undici（宿主实际情况），失败后可能再走一次 node:http。
 * undici 只取 DSH_HOST_DEPS_DIR 里的真实包，没有就跳过那一轮并明说。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer as createHttp } from "node:http";
import { createServer as createTcp } from "node:net";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertValidHostDepsDir } from "./_paths.mjs";

const SELF = fileURLToPath(import.meta.url);
const mode = process.argv[2];

if (mode === undefined) {
  const deps = process.env.DSH_HOST_DEPS_DIR?.trim() ? assertValidHostDepsDir() : "";
  const undici = deps ? join(deps, "undici", "index.js") : "";
  const modes = existsSync(undici) ? ["bare", "undici"] : ["bare"];
  if (modes.length === 1) console.log("[net] skip: undici 分支（未指定 DSH_HOST_DEPS_DIR，或其中没有 undici）");
  for (const item of modes) {
    const env = { ...process.env, NET_RESCUE_UNDICI: item === "undici" ? undici : "" };
    for (const key of ["DSH_POOL_FETCH_RESCUE", "NODE_USE_ENV_PROXY"]) delete env[key];
    const run = spawnSync(process.execPath, [SELF, item], { stdio: "inherit", env, timeout: 60_000 });
    if (run.status !== 0) {
      console.error("check-net-rescue: " + item + " 失败");
      process.exit(1);
    }
  }
  console.log("check-net-rescue: 全部通过");
  process.exit(0);
}

const undiciFile = process.env.NET_RESCUE_UNDICI;
registerHooks({
  resolve(id, context, next) {
    if (id !== "undici") return next(id, context);
    if (!undiciFile) throw Object.assign(new Error("undici unavailable (fixture)"), { code: "ERR_MODULE_NOT_FOUND" });
    return { url: pathToFileURL(undiciFile).href, shortCircuit: true };
  },
});

const nativeFetch = globalThis.fetch;
const { directFetch, acquireFetchRescue, fetchRescueInfo, requestNotSent } = await import("../lib/shared/net-rescue.js");
const ok = (label) => console.log("[net:" + mode + "] ok: " + label);

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
async function closedPort() {
  const server = createTcp();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// 收完整个请求体后立即断开：上游可能已经开始处理并计费。
const hits = [];
const dropper = createHttp((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    hits.push(req.method + " " + Buffer.concat(chunks).toString());
    if (req.url === "/half") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: {}\n\n", () => req.socket.destroy());
    } else req.socket.destroy();
  });
});
const echo = createHttp((req, res) => {
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => res.end(req.method + ":" + body));
});
const drop = "http://127.0.0.1:" + await listen(dropper);
const live = "http://127.0.0.1:" + await listen(echo);
const dead = "http://127.0.0.1:" + await closedPort();
const post = { method: "POST", headers: { "content-type": "application/json" }, body: '{"n":1}' };
async function countHits(run) {
  hits.length = 0;
  let error;
  try { await run(); } catch (caught) { error = caught; }
  return { count: hits.length, error };
}

try {
  // —— directFetch：插件自己的请求 ——
  for (const method of ["POST", "PATCH"]) {
    const { count, error } = await countHits(() => directFetch(drop, { ...post, method }));
    assert.equal(count, 1, method + " 只能到达一次");
    assert.ok(error, "断连必须如实抛给调用方");
    assert.equal(requestNotSent(error), false);
  }
  ok("directFetch：上游收完 body 后断连，POST / PATCH 只到达 1 次");
  {
    // 独立安装的 undici 不认 Node 内置的 Request，插件也不这样调用，只在裸通道里验证。
    if (mode === "bare") {
      const { count } = await countHits(() => directFetch(new Request(drop, post)));
      assert.equal(count, 1);
    }
    const half = await countHits(async () => (await directFetch(drop + "/half", post)).text());
    assert.equal(half.count, 1);
    ok("directFetch：响应中途断连，POST 同样只到达 1 次");
  }
  {
    const { count } = await countHits(() => directFetch(drop));
    assert.equal(count, mode === "undici" ? 2 : 1, "GET 可安全重试一次");
    assert.equal(await (await directFetch(live, post)).text(), 'POST:{"n":1}');
    let error;
    try { await directFetch(dead, post); } catch (caught) { error = caught; }
    assert.equal(requestNotSent(error), true, "端口未监听属于确定没发出去");
    ok("directFetch：GET 保留重试，正常请求不变，连接被拒识别为未发出");
  }

  // —— 失败阶段判定 ——
  const wrap = (cause) => new TypeError("fetch failed", { cause });
  const fail = (code, extra = {}) => wrap(Object.assign(new Error(extra.message ?? code), { code, ...extra }));
  for (const [label, error, expected] of [
    ["连接被拒", fail("ECONNREFUSED", { syscall: "connect" }), true],
    ["域名解析失败", fail("ENOTFOUND", { syscall: "getaddrinfo" }), true],
    ["undici 建连超时", fail("UND_ERR_CONNECT_TIMEOUT"), true],
    ["建连阶段 ETIMEDOUT", fail("ETIMEDOUT", { syscall: "connect" }), true],
    ["多地址建连全部失败", wrap(Object.assign(new AggregateError([
      Object.assign(new Error("a"), { code: "ETIMEDOUT", syscall: "connect" }),
      Object.assign(new Error("b"), { code: "ENETUNREACH", syscall: "connect" }),
    ]), { code: "ETIMEDOUT" })), true],
    ["TLS 握手前断开", fail("ECONNRESET", { message: "Client network socket disconnected before secure TLS connection was established" }), true],
    ["代理隧道没建成", fail("UND_ERR_ABORTED", { message: "Proxy response (502) !== 200 when HTTP Tunneling" }), true],
    ["dispatcher 版本不兼容", fail("UND_ERR_INVALID_ARG", { message: "invalid onRequestStart method" }), true],
    ["读阶段 ETIMEDOUT", fail("ETIMEDOUT", { syscall: "read" }), false],
    ["写阶段 ENETUNREACH", fail("ENETUNREACH", { syscall: "write" }), false],
    ["连接被重置", fail("ECONNRESET", { syscall: "read" }), false],
    ["写入时管道断开", fail("EPIPE", { syscall: "write" }), false],
    ["对端关闭", fail("UND_ERR_SOCKET", { message: "other side closed" }), false],
    ["等响应头超时", fail("UND_ERR_HEADERS_TIMEOUT"), false],
    ["terminated", new TypeError("terminated"), false],
    ["原因不明", new TypeError("fetch failed"), false],
    ["空值", undefined, false],
  ]) assert.equal(requestNotSent(error), expected, label);
  ok("失败阶段判定：只有发出前的失败算未发出，说不清的一律当作可能已发出");

  // —— 全局接管：默认不装，显式开启后遵守同一规则 ——
  assert.equal(globalThis.fetch, nativeFetch);
  assert.equal(fetchRescueInfo().installed, false);
  // 模拟宿主按环境变量走代理：代理口没监听时必定连接被拒。
  const viaDeadProxy = (_input, init) => nativeFetch(dead, init);
  globalThis.fetch = (input, init) => String(input).startsWith(live) && !init?.dispatcher ? viaDeadProxy(input, init) : nativeFetch(input, init);
  const lease = acquireFetchRescue();
  try {
    const { count } = await countHits(() => fetch(drop, post));
    assert.equal(count, 1);
    const viaRequest = await countHits(() => fetch(new Request(drop, { method: "POST" })));
    assert.equal(viaRequest.count, 1, "方法写在 Request 里也要识别");
    assert.equal(await (await fetch(live, post)).text(), 'POST:{"n":1}');
    ok("显式接管：断连的 POST 只到达 1 次，代理口未监听时仍能切直连");
  } finally {
    lease.release();
    globalThis.fetch = nativeFetch;
  }
} finally {
  for (const server of [dropper, echo]) {
    server.close();
    server.closeAllConnections();
  }
}
process.exit(0);
