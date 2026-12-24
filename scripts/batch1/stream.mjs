/** @import { CamelTokens } from "../../lib/shared/pool-contracts.js" */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";
import { mock } from "node:test";
import { flushUsage } from "../../lib/shared/usage.js";
import { structuredFailureKind } from "../../lib/providers/pool/classifier.js";
import { loopbackServer, MODEL, PiAiAdapter, route } from "./host.mjs";

const first = Buffer.from('data: {"choices":[{"delta":{"content":"首"}}]}\n\n');
const done = Buffer.from("data: [DONE]\n\n");
const messages = [{ role: "developer", content: "workspace root" }];

async function post(shim, path = "/v1/chat/completions", options = {}) {
  const req = request({ host: "127.0.0.1", port: shim.port, agent: false, path, method: "POST",
    signal: AbortSignal.timeout(5000), headers: {
      authorization: "Bearer " + shim.token, "content-type": "application/json",
    } });
  const response = once(req, "response");
  req.end(JSON.stringify({ model: MODEL, stream: true, messages, ...options }));
  const [res] = await response;
  return res;
}

async function open(shim, core, key, path) {
  let stream, signal, body;
  const release = core.registerPoolRoute({
    ...route(key), maxInflight: 1,
    fetch(_url, init) {
      signal = init.signal;
      body = JSON.parse(init.body);
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
          signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
          stream.enqueue(first);
        },
      }), { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    const res = await post(shim, path);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-type"], "text/event-stream");
    // 未读到首帧就绝不发送下一块。缓冲到 EOF 的回归会被请求超时捕获。
    const chunks = res[Symbol.asyncIterator]();
    const head = await chunks.next();
    assert.deepEqual(head.value, first);
    assert.equal(core.inflightCountOf(key), 1);
    assert.equal(core.acquireRouteInflight(key, 1), null);
    assert.deepEqual(body.messages, [{ role: "system", content: "workspace directory" }]);
    return { stream, chunks, res, signal, release };
  } catch (error) {
    release();
    throw error;
  }
}

async function complete(shim, core, home) {
  const { stream, chunks, release } = await open(shim, core, "stream");
  try {
    const tail = Buffer.from(
      'data: {broken}\r\n\r\n: ping\n\n' +
      'data: {"choices":[{"delta":{"content":"驼峰🐪"}}],"usage":{"prompt_tokens":11,"cached_tokens":3}}\r\n\r\n' +
      'data: {"message":{"usage":{"output_tokens":7,"total_tokens":18,"reasoning_tokens":2}}}\n\n' +
      'data: {"usage":{"prompt_tokens":1,"completion_tokens":2}}\n\n' +
      'data: [DONE]\n\n');
    // 每字节一块，强制切开中文、四字节字符、CRLF、usage 键和值。
    for (const byte of tail) stream.enqueue(Uint8Array.of(byte));
    stream.close();
    const received = [];
    for await (const part of chunks) received.push(part);
    assert.deepEqual(Buffer.concat(received), tail);
    assert.equal(core.inflightCountOf("stream"), 0);
    flushUsage();
    const ledger = JSON.parse(readFileSync(join(home, ".dsh-pool-usage.json"), "utf8"));
    const rows = Object.values(ledger.days).map(day => day.platforms.stream).filter(Boolean);
    const usage = rows.find(row => row.tokens.total > 0);
    /** @type {CamelTokens} */
    const tokens = { input: 11, output: 7, total: 18, cacheRead: 3, cacheWrite: 0, reasoning: 2 };
    assert.equal(rows.reduce((sum, row) => sum + row.served, 0), 1);
    assert.deepEqual(usage.tokens, tokens);
    assert.deepEqual(usage.models[MODEL].tokens, tokens);
  } finally {
    release();
  }
}

async function disconnect(shim, core, terminal, literal = false) {
  const key = terminal ? "after-done" : "interrupted";
  const { res, stream, signal, release, chunks } = await open(shim, core, key, "/chat/completions");
  // 截获断连的回收计时器，检验延时区间，显式推进回调，不等待真实的 15–30 秒。
  const pending = [];
  const nativeTimer = globalThis.setTimeout;
  const clock = mock.method(globalThis, "setTimeout", (fn, delay, ...args) => {
    if (delay >= 15000 && delay < 30000) {
      pending.push(fn);
      return { unref() {} };
    }
    return nativeTimer(fn, delay, ...args);
  });
  try {
    if (literal) {
      const content = Buffer.from('data: {"choices":[{"delta":{"content":"文档中有 [DONE] 标记"}}]}\n\n');
      stream.enqueue(content);
      assert.deepEqual((await chunks.next()).value, content);
    }
    if (terminal) {
      stream.enqueue(done);
      assert.deepEqual((await chunks.next()).value, done);
    }
    res.destroy();
    for (let i = 0; !signal.aborted && i < 200; i++) await sleep(5);
    assert.ok(signal.aborted, "disconnect must abort upstream");
    await setImmediate();
    assert.equal(pending.length, terminal ? 0 : 1);
    if (!terminal) {
      assert.equal(core.inflightCountOf(key), 1);
      assert.equal(core.acquireRouteInflight(key, 1), null);
      pending[0]();
    }
    assert.equal(core.inflightCountOf(key), 0);
    const next = core.acquireRouteInflight(key, 1);
    assert.equal(typeof next, "function");
    next();
  } finally {
    clock.mock.restore();
    release();
  }
}

// 只让本次响应的第一次写返回 false。下游明确发出 drain 前，上游不应再被读取。
async function backpressure(shim, core) {
  let output, pulls = 0;
  const hold = (_req, res) => {
    output = res;
    const write = res.write;
    res.write = function (...args) {
      this.write = write;
      write.apply(this, args);
      return false;
    };
  };
  loopbackServer.prependOnceListener("request", hold);
  const release = core.registerPoolRoute({
    ...route("slow-client"),
    fetch: () => new Response(new ReadableStream({
      pull(controller) {
        controller.enqueue(++pulls === 1 ? first : done);
        if (pulls === 2) controller.close();
      },
    }, { highWaterMark: 0 })),
  });
  try {
    const res = await post(shim);
    const chunks = res[Symbol.asyncIterator]();
    assert.deepEqual((await chunks.next()).value, first);
    await setImmediate();
    assert.equal(pulls, 1);
    assert.equal(output.listenerCount("drain"), 1);
    output.emit("drain");
    assert.deepEqual((await chunks.next()).value, done);
    assert.equal((await chunks.next()).done, true);
    assert.equal(pulls, 2);
    assert.equal(output.listenerCount("drain"), 0);
  } finally {
    loopbackServer.off("request", hold);
    output?.emit("drain");
    release();
  }
}

async function switchTiming(shim, core, started) {
  const quota = Buffer.from('data: {"error":{"kind":"quota","message":"quota exceeded"}}\n\n');
  const calls = [], bodies = [];
  const releases = ["primary", "reserve"].map(key => core.registerPoolRoute({
    ...route(key),
    fetch() {
      calls.push(key);
      const parts = key === "reserve" ? [first, done] : started ? [first, quota, done] : [quota];
      if (started === "coalesced" && key === "primary") parts.splice(0, parts.length, Buffer.concat(parts));
      const body = new ReadableStream({
        start(c) { for (const part of parts) c.enqueue(part); c.close(); },
      });
      bodies.push(body);
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  }));
  try {
    const res = await post(shim);
    assert.equal(res.statusCode, 200);
    const received = [];
    for await (const chunk of res) received.push(chunk);
    assert.deepEqual(calls, started ? ["primary"] : ["primary", "reserve"]);
    assert.deepEqual(Buffer.concat(received), Buffer.concat(started ? [first, quota, done] : [first, done]));
    assert.ok(bodies.every(body => !body.locked), "release every reader, even on pre-header quota");
    assert.equal(core.breakerSnapshot().find(r => r.key === "primary")?.kind, "quota");
    assert.equal(core.orderedRoutesFor(MODEL, { mutate: false })[0].routeKey, "reserve");
  } finally {
    core.clearBreakers("primary");
    for (const release of releases) release();
  }
}

// 开流以后：正文提到限流不能让路由冷却，真的错误帧即使被切成几块也要认出来。
async function streamQuotaFrames(shim, core) {
  const say = (content) => Buffer.from("data: " + JSON.stringify({ choices: [{ delta: { content } }], error: null }) + "\n\n");
  const quota = Buffer.from('data: {"error":{"message":"账号额度不足"}}\n\n');
  const cut = quota.indexOf(Buffer.from("额")) + 1; // 切在一个汉字中间
  const chat = [say('返回 "error": 就是 rate limit'), say("too many requests，限流了"), done];
  for (const [parts, limited] of [
    [[first, ...chat], false],
    [chat, false],
    [[first, chat[0], quota.subarray(0, cut), quota.subarray(cut), done], true],
    [[Buffer.concat([first, quota.subarray(0, cut)]), quota.subarray(cut), done], true],
    [[first, quota.subarray(0, -2)], true], // 没有结尾换行就断流
  ]) {
    const release = core.registerPoolRoute({ ...route("talker"), async fetch() {
      return new Response(new ReadableStream({ async start(c) {
        for (const part of parts) { c.enqueue(part); await sleep(5); }
        c.close();
      } }), { headers: { "content-type": "text/event-stream" } });
    } });
    try {
      const received = [];
      for await (const chunk of await post(shim)) received.push(chunk);
      assert.deepEqual(Buffer.concat(received), Buffer.concat(parts), "正文必须原样转发");
      assert.equal(core.breakerSnapshot().find(hit => hit.key === "talker")?.kind, limited ? "quota" : undefined);
    } finally {
      core.clearBreakers("talker");
      release();
    }
  }
}

// 宿主给出思考档时补上默认档：不得抛 ReferenceError，且与模型列表里的默认档一致。
async function defaultEffort(core) {
  const { createPoolAdapter } = await import("../../lib/providers/pool/index.js");
  const sample = route("thinker");
  const release = core.registerPoolRoute({ ...sample, models: () => [{ ...sample.models()[0], id: "qwen4-max", name: "Qwen4-Max",
    reasoning: true, thinkingLevelMap: { minimal: "minimal", low: "low", high: "high" } }] });
  let reasoning;
  PiAiAdapter.prototype.modelInfo = () => ({ reasoning });
  try {
    const adapter = createPoolAdapter({ proxy: { baseUrl: () => "http://127.0.0.1:1", token: () => "fixture" },
      readPreferences: () => ({ poolEnabled: true, poolMergeModels: true }) });
    const listed = (await adapter.listModels("dsh-pool")).find(model => model.id === "qwen4-max");
    const pick = (value) => { reasoning = value; return adapter.modelInfo({}, "dsh-pool", "qwen4-max").reasoning.defaultEffort; };
    assert.equal(listed.defaultEffort, "low");
    assert.equal(pick({ supported: true, efforts: ["minimal", "low", "high"] }), listed.defaultEffort);
    assert.equal(pick({ efforts: [{ id: "low", name: "低" }, { id: "high", name: "高" }] }), listed.defaultEffort);
    assert.equal(pick({ efforts: [{ id: "high" }] }), undefined, "宿主没有这一档时不硬塞");
    assert.equal(pick({ supported: false, efforts: ["low"] }), undefined);
  } finally {
    delete PiAiAdapter.prototype.modelInfo;
    release();
  }
}

// 有响应头但没有内容、错误正文不结束、适配器完全忽略取消，均应在写下游前换路。
async function badResponse(shim, core, phase) {
  const calls = [];
  let cancelled = false, body;
  const nativeTimer = globalThis.setTimeout;
  const clock = mock.method(globalThis, "setTimeout", (fn, ms, ...args) =>
    nativeTimer(fn, ms === 4000 || ms === 20000 ? 15 : ms, ...args));
  const late = Promise.withResolvers();
  const releases = ["bad-first", "good-next"].map(key => core.registerPoolRoute({
    ...route(key),
    fetch() {
      calls.push(key);
      if (key === "good-next") return new Response(Buffer.concat([first, done]));
      if (phase === "headers") return late.promise;
      if (phase === "null") return new Response(null, { status: 204 });
      if (phase === "empty") return new Response("  ");
      if (phase === "done") return new Response(done);
      if (phase === "html") return new Response("<html>gateway error</html>");
      if (phase === "heartbeat") return new Response(": keepalive\r\n\r\n");
      if (phase === "sse-ping") return new Response('event: ping\ndata: {"type":"ping"}\n\n');
      if (phase === "invalid") return { ok: true, headers: new Headers(), body: {} };
      body = new ReadableStream({
        start(c) {
          if (phase === "large") c.enqueue(Buffer.alloc(20000, 32));
          else c.enqueue(Buffer.from('{"error":{"kind":"quota"}}'));
        },
        cancel() { cancelled = true; },
      });
      return new Response(body, { status: 429 });
    },
  }));
  try {
    const res = await post(shim);
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    assert.deepEqual(calls, ["bad-first", "good-next"], phase);
    assert.deepEqual(Buffer.concat(chunks), Buffer.concat([first, done]));
    assert.equal(core.latchOf(MODEL), "good-next");
    if (body) {
      assert.equal(body.locked, false);
      assert.equal(cancelled, true);
    }
    if (phase === "headers") {
      late.resolve(new Response(new ReadableStream({ cancel() { cancelled = true; } })));
      await setImmediate();
      assert.equal(cancelled, true, "late response must be reclaimed");
    }
  } finally {
    clock.mock.restore();
    for (const release of releases) release();
  }
}

async function backupTiming(shim, core) {
  for (const gate of ["none", "busy", "window", "ready"]) {
    const durations = [];
    const nativeTimer = globalThis.setTimeout;
    const clock = mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
      if ([20000, 120000, 45000, 6000].includes(ms)) durations.push(ms);
      return nativeTimer(fn, ms, ...args);
    });
    const releases = [core.registerPoolRoute({
      ...route("timer-primary"), fetch: () => new Response(Buffer.concat([first, done])),
    })];
    try {
      if (gate !== "none") releases.push(core.registerPoolRoute({
        ...route("timer-other"), maxInflight: 1, maxOpens: 1, openWindowMs: 60000,
      }));
      if (gate === "busy") releases.push(core.acquireRouteInflight("timer-other", 1));
      if (gate === "window") core.acquireRouteOpenWindow("timer-other", 1, 60000);
      const res = await post(shim);
      res.resume();
      await once(res, "end");
      assert.equal(res.statusCode, 200);
      assert.deepEqual(durations, gate === "ready" ? [20000, 6000] : [120000, 45000], gate);
    } finally {
      clock.mock.restore();
      releases.reverse().forEach(release => release());
    }
  }
}

async function aggregateTail(shim, core, home) {
  const usage = Buffer.from('data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n');
  const quota = Buffer.from('data: {"error":{"message":"quota exceeded"}}\n\n');
  for (const [key, frames, expected] of [
    ["usage-tail", [first, usage, done], 200],
    ["cut-tail", [first], 502],
    ["quota-tail", [first, quota, done], 502],
    ["error-tail", [first, Buffer.from('data: {"error":{"message":"offline"}}\n\n'), done], 502],
    ["coalesced-tail", [Buffer.concat([first, quota, done])], 502],
  ]) {
    const release = core.registerPoolRoute({
      ...route(key), fetch: () => new Response(new ReadableStream({
        start(c) { for (const frame of frames) c.enqueue(frame); c.close(); },
      })),
    });
    try {
      const res = await post(shim, "/v1/chat/completions", { model: "hindsight-auto", stream: false });
      const data = [];
      for await (const chunk of res) data.push(chunk);
      assert.equal(res.statusCode, expected, key);
      const parsed = JSON.parse(Buffer.concat(data).toString());
      if (expected === 200) assert.deepEqual(parsed.usage, { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 });
      else assert.equal(parsed.error.type, "pool_stream_error");
      const events = readFileSync(join(home, ".pool-route.log"), "utf8").trim().split("\n")
        .map(line => JSON.parse(line)).filter(row => row.route === key);
      assert.equal(events.filter(row => row.ev === "served").length, expected === 200 ? 1 : 0);
      assert.equal(events.filter(row => row.ev === "route-fail").length, expected === 200 ? 0 : 1);
      if (frames.includes(quota) || key === "coalesced-tail") {
        assert.equal(core.breakerSnapshot().find(hit => hit.key === key)?.kind, "quota");
      }
    } finally { release(); }
  }
}

async function nonStreaming(shim, core) {
  let upstream;
  const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
  const release = core.registerPoolRoute({
    ...route("aggregate"),
    fetch(_url, init) {
      upstream = JSON.parse(init.body);
      const final = { choices: [{ delta: { content: "尾" }, finish_reason: "stop" }], usage };
      return new Response(first.toString() + "data: " + JSON.stringify(final) + "\n\n" + done.toString());
    },
  });
  try {
    const res = await post(shim, "/v1/chat/completions", { model: "hindsight-auto", stream: false });
    const chunks = [];
    for await (const part of res) chunks.push(part);
    assert.equal(upstream.stream, true);
    assert.equal(upstream.model, MODEL);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["content-type"], "application/json");
    const result = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(result.model, "hindsight-auto");
    assert.equal(result.object, "chat.completion");
    assert.equal(result.choices[0].message.content, "首尾");
    assert.deepEqual(result.usage, usage);
  } finally {
    release();
  }
}

// 上游故意不监听 fetch 的 signal。代理必须自行结束读取并释放锁。
async function streamLifecycle(shim, core, phase) {
  const probe = phase === "probe";
  const aggregate = phase === "aggregate";
  const primary = "lifecycle-" + phase, backup = primary + "-backup";
  let cancelled = 0, fired = 0, body;
  const calls = [];
  const nativeTimer = globalThis.setTimeout;
  const clock = mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    if (ms === (probe ? 6000 : 600000) && !fired && phase !== "error") {
      return nativeTimer(() => { fired++; fn(...args); }, 5);
    }
    return nativeTimer(fn, ms, ...args);
  });
  const releases = [primary, backup].map(key => core.registerPoolRoute({
    ...route(key),
    fetch() {
      calls.push(key);
      if (key === backup) return new Response(Buffer.concat([first, done]));
      body = new ReadableStream({
        start(c) { if (!probe) c.enqueue(first); },
        pull(c) { if (phase === "error") c.error(Error("fixture read interrupted")); },
        cancel() {
          cancelled++;
          if (probe) return Promise.reject(Error("fixture timeout cancellation failed"));
        },
      }, { highWaterMark: 0 });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  }));
  try {
    const res = await post(shim, "/v1/chat/completions", aggregate ? { model: "hindsight-auto", stream: false } : {});
    const parts = [];
    for await (const part of res) parts.push(part);
    const received = Buffer.concat(parts);
    assert.deepEqual(calls, probe ? [primary, backup] : [primary], phase);
    assert.equal(res.statusCode, aggregate ? 502 : 200);
    if (aggregate) assert.equal(JSON.parse(received.toString()).error.type, "pool_stream_error");
    else assert.deepEqual(received, probe ? Buffer.concat([first, done]) : first);
    assert.equal(fired, phase === "error" ? 0 : 1);
    assert.equal(cancelled, phase === "error" ? 0 : 1);
    assert.equal(body.locked, false, phase);
    assert.equal(core.breakerSnapshot().find(item => item.key === primary)?.kind, "transport", phase);
  } finally {
    clock.mock.restore();
    core.clearBreakers(primary);
    for (const release of releases) release();
  }
}

async function disconnectWithoutUpstreamSignal(shim, core, home) {
  let body, cancelled = 0;
  const key = "detached";
  const frame = Buffer.from('data: {"choices":[{"delta":{"content":"x"}}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n');
  const release = core.registerPoolRoute({
    ...route(key),
    fetch() {
      body = new ReadableStream({
        start(controller) { controller.enqueue(frame); },
        cancel() { cancelled++; return Promise.reject(Error("fixture cancellation failed")); },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    const res = await post(shim);
    const received = await res[Symbol.asyncIterator]().next();
    assert.deepEqual(received.value, frame, "deliver usage without waiting for EOF");
    res.destroy();
    for (let i = 0; body.locked && i < 150; i++) await sleep(5);
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
    flushUsage();
    const ledger = JSON.parse(readFileSync(join(home, ".dsh-pool-usage.json"), "utf8"));
    const rows = Object.values(ledger.days).map(day => day.platforms[key]).filter(Boolean);
    assert.equal(rows.reduce((total, row) => total + row.tokens.total, 0), 7);
  } finally {
    release();
  }
}

async function refusalScope(shim, core) {
  const sample = route("scope");
  const other = "qwen4-max";
  let sends = 0, failure;
  const release = core.registerPoolRoute({
    ...sample, kind: "xiaohuanxiong",
    models: () => [...sample.models(), { ...sample.models()[0], id: other, name: other }],
    fetch(_, init) {
      sends++;
      if (JSON.parse(init.body).model === other) return new Response(Buffer.concat([first, done]));
      return new Response(JSON.stringify({ error: failure.error }), { status: failure.status, headers: failure.headers });
    },
  });
  async function run(model = MODEL) {
    const res = await post(shim, "/v1/chat/completions", { model });
    let body = "";
    for await (const part of res) body += part;
    return { status: res.statusCode, body, retry: Number(res.headers["retry-after"]) };
  }
  try {
    failure = { status: 403, error: { code: "model_access_denied", type: "invalid_request_error" } };
    await run();
    assert.equal(core.breakerSnapshot().length, 0, "模型权限错误不得熔断整个渠道");
    assert.equal((await run(other)).status, 200);
    assert.match((await run()).body, /无权/);
    assert.equal(sends, 2, "同渠道其他模型成功不能清除单模型限制");
    core.clearBreakers("scope");
    failure = { status: 403, error: { code: "forbidden" } };
    await run();
    assert.equal(core.breakerSnapshot()[0]?.kind, "auth");
    core.clearBreakers();
    failure = { status: 429, error: { code: 200109, type: "rate_limit_error" } };
    const before = sends;
    const locked = await run();
    assert.equal(locked.status, 429);
    assert.equal(JSON.parse(locked.body).error.code, "account_restricted");
    assert.ok(locked.retry > 7200);
    const restricted = core.breakerSnapshot()[0];
    assert.equal(restricted.reason, "account-restricted");
    assert.ok(restricted.leftMs > 2 * 3600_000);
    await run();
    assert.equal(sends, before + 1, "所有路由冷却也不得提前探测受限账号");
    core.clearBreakers();
    failure = { status: 429, headers: { "retry-after": "180" }, error: { type: "rate_limit_error" } };
    const throttled = await run();
    assert.equal(throttled.status, 429);
    assert.equal(throttled.retry, 180);
    assert.equal(JSON.parse(throttled.body).error.retryAfterSeconds, 180);
    const limit = core.breakerSnapshot()[0];
    assert.equal(limit.reason, "rate-limit");
    assert.ok(limit.leftMs > 179000 && limit.leftMs <= 180000);
    const paused = sends;
    const again = await run(other);
    assert.equal(again.status, 429);
    assert.ok(again.retry >= 179 && again.retry <= 180);
    assert.equal(sends, paused);
    assert.equal((await run("unknown-xyz")).status, 402);
    assert.doesNotMatch((await run("unknown-xyz")).body, /scope/);
    core.clearBreakers();
    const prior = sends;
    assert.equal((await run("hindsight-auto")).status, 429);
    assert.equal((await run("hindsight-auto")).status, 429);
    assert.equal(sends, prior + 1, "跨模型转发不能在同一次请求里反复打已限流渠道");
  } finally {
    release();
  }
}

// CodeArts 形态的拒答：HTTP 200，首帧带 error 且没有正文。全程走真实回环代理。
async function contentRefusal(shim, core, home) {
  const refusal = 'data: {"choices":[{"delta":{"content":""}}],"error":{"kind":"content_filter","message":"无法提供该建议"}}\n\n';
  const other = "qwen4-max", calls = [];
  let refuse = true;
  const add = (key, priority) => {
    const sample = route(key);
    return core.registerPoolRoute({
      ...sample, priority,
      models: () => [...sample.models(), { ...sample.models()[0], id: other, name: other }],
      fetch(_url, init) {
        const { model } = JSON.parse(init.body);
        calls.push(key + ":" + model);
        const refused = key === "picky" && refuse && model === MODEL;
        return new Response(refused ? refusal : Buffer.concat([first, done]), { headers: { "content-type": "text/event-stream" } });
      },
    });
  };
  const releases = [add("picky", 1), add("steady", 2)];
  async function run(model = MODEL) {
    calls.length = 0;
    core.releaseLatchesForRoute("steady"); // 只看冷却效果，排除粘性的影响
    const res = await post(shim, "/v1/chat/completions", { model });
    res.resume();
    await once(res, "end");
    return [res.statusCode, ...calls];
  }
  try {
    const [bad, good] = ["picky:" + MODEL, "steady:" + MODEL];
    assert.deepEqual(await run(), [200, bad, good]);
    assert.deepEqual(await run(), [200, bad, good], "单次拒答不能锁住路由");
    assert.deepEqual(await run(), [200, good], "连续拒答后不再先撞这条路由");
    assert.deepEqual(await run(other), [200, "picky:" + other], "同路由的其他模型照常使用");
    assert.deepEqual(core.breakerSnapshot(), [], "内容拒答不得熔断整条路由");
    releases.pop()();
    assert.deepEqual(await run(), [502, bad], "只剩这一条时仍要尝试，不能直接报无路可走");
    refuse = false;
    assert.deepEqual(await run(), [200, bad]);
    assert.equal(core.contentRefusalMs("picky", MODEL), 0, "成功后清除暂停");
    refuse = true;
    releases.push(add("steady", 2));
    core.releaseLatchesForRoute("picky");
    assert.deepEqual(await run(), [200, bad, good], "清零后重新从第一次算起");
    const events = readFileSync(join(home, ".pool-route.log"), "utf8").trim().split("\n").map(line => JSON.parse(line))
      .filter(row => row.route === "picky");
    assert.deepEqual(events.filter(row => row.ev === "content-pause").map(row => [row.poolModel, row.pauseMs]), [[MODEL, 180000]]);
    assert.equal(events.filter(row => row.ev === "attempt" && row.probe === "content-refusal").length, 2, "日志能区分试探和正常尝试");
  } finally {
    releases.forEach(release => release());
  }
}

// 真正的本地 HTTP → Trae 首帧解析 → 回环 shim → 积分池，覆盖旧版包装与两种上游排期。
async function traeThrottle(shim, core, limited) {
  const { createTraeClient, createTraeShim } = await import("../../lib/providers/trae/index.js");
  let calls = 0, mode = "sse";
  const gateway = createServer((req, res) => {
    req.resume();
    calls++;
    if (mode === "http") {
      res.writeHead(429, { "Retry-After": "201" });
      res.write("error without EOF");
      return;
    }
    res.writeHead(200, { "Retry-After": "125", "content-type": "text/event-stream" });
    res.end('event: error\ndata: {"message":"Requests have exceeded the rate limit."}\n\n');
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const adapter = createTraeShim({
    store: { resolve: async () => ({ token: "fixture-only", gateway: "http://127.0.0.1:" + gateway.address().port }) },
    catalog: { current: () => [] }, settings: () => ({ function: "agent" }), client: createTraeClient({}),
  });
  const releases = [];
  try {
    await adapter.ready;
    releases.push(core.registerPoolRoute({
      ...route("trae-test"), kind: "trae", token: adapter.token,
      chatUrl: () => adapter.baseUrl() + "/v1/chat/completions",
      fetch(url, options) {
        if (mode === "old") return new Response(JSON.stringify({ error: { type: "upstream", message: limited } }), { status: 502 });
        return fetch(url, options);
      },
    }));
    for (const [variant, delay] of [["sse", 125], ["http", 201], ["old", 60]]) {
      mode = variant;
      core.clearBreakers();
      const res = await post(shim);
      let text = "";
      for await (const chunk of res) text += chunk;
      assert.equal(res.statusCode, 429, text);
      assert.equal(Number(res.headers["retry-after"]), delay);
      assert.equal(JSON.parse(text).error.type, "rate_limit_error");
      assert.doesNotMatch(text, /exceeded the rate limit|fixture-only/i);
    }
    assert.equal(calls, 2);
    releases.push(core.registerPoolRoute({ ...route("reserve"), fetch: () => new Response(Buffer.concat([first, done])) }));
    core.clearBreakers();
    for (let i = 0; i < 2; i++) {
      const res = await post(shim);
      assert.equal(res.statusCode, 200);
      res.resume();
      await once(res, "end");
      assert.equal(core.latchOf(MODEL), "reserve");
    }
    assert.equal(core.breakerSnapshot().find(r => r.key === "trae-test")?.reason, "rate-limit");
  } finally {
    releases.forEach(release => release());
    await adapter.close();
    gateway.close();
    gateway.closeAllConnections();
  }
}

async function combinedLimits(shim, core) {
  const busy = { ...route("gate-a"), maxInflight: 1, maxOpens: 1, openWindowMs: 1800_000 };
  const release = core.registerPoolRoute(busy);
  const unlock = core.acquireRouteInflight(busy.key, 1);
  const checkDelay = async (min, max) => {
    const res = await post(shim);
    const data = [];
    for await (const chunk of res) data.push(chunk);
    const doc = JSON.parse(Buffer.concat(data).toString());
    const seconds = Number(res.headers["retry-after"]);
    assert.equal(res.statusCode, 429);
    assert.equal(seconds, doc.error.retryAfterSeconds);
    assert.ok(seconds >= min && seconds <= max, String(seconds));
    assert.doesNotMatch(JSON.stringify(doc), /fixture-private/);
  };
  try {
    core.acquireRouteOpenWindow(busy.key, 1, busy.openWindowMs);
    await checkDelay(1795, 1800); // 并发与半小时窗口叠加，不能误报 3 秒或截为 900 秒。
    const other = core.registerPoolRoute({
      ...route("gate-b"),
      fetch: () => new Response('{"error":{"message":"fixture-private","type":"rate_limit_error"}}',
        { status: 429, headers: { "retry-after": "180" } }),
    });
    try {
      await checkDelay(175, 180); // 本次调用中刚被限流，错误原文不应回显。
      await checkDelay(175, 180); // 已在冷却，初始顺序里只剩 gate-a。
      core.noteRouteFailure(busy.key, "rate-limit", 90_000);
      await checkDelay(175, 180); // 两路都冷却，gate-a 同时受半小时窗口约束。
    } finally { other(); }
  } finally { unlock(); release(); }
}

async function localWindowLimit(shim, core) {
  const release = core.registerPoolRoute({
    ...route("win-limit-test"),
    maxOpens: 1,
    openWindowMs: 60_000,
    fetch: () => new Response(Buffer.concat([first, done]), { headers: { "content-type": "text/event-stream" } }),
  });
  try {
    const okRes = await post(shim);
    okRes.resume();
    await once(okRes, "end");
    assert.equal(okRes.statusCode, 200);
    const limitedRes = await post(shim);
    const parts = [];
    for await (const chunk of limitedRes) parts.push(chunk);
    const retryAfter = Number(limitedRes.headers["retry-after"]);
    const body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    assert.equal(limitedRes.statusCode, 429);
    assert.equal(body.error?.code, "local_window_full");
    assert.ok(retryAfter > 0 && retryAfter <= 60, String(limitedRes.headers["retry-after"]));
  } finally {
    release();
  }
}

export async function check({ home, core }) {
  const limited = "trae upstream (http 502): We're sorry, your requests have exceeded the rate limit. Please wait and try again later.";
  const upstreamKind = (message, type = "upstream", code = 502) =>
    structuredFailureKind(code, JSON.stringify({ error: { message, type, code: type } }));
  assert.equal(upstreamKind(limited), "quota");
  assert.equal(upstreamKind("trae upstream (http 502): no events"), "upstream");
  assert.equal(upstreamKind("another service: exceeded the rate limit"), "upstream");
  assert.equal(upstreamKind(limited, "capacity"), "capacity");
  assert.equal(upstreamKind(limited, "iam_stale"), "auth");
  assert.equal(upstreamKind(limited, "upstream", 503), "upstream");
  const shim = JSON.parse(readFileSync(join(home, ".pool-shim.json"), "utf8"));
  await refusalScope(shim, core);
  await localWindowLimit(shim, core);
  await combinedLimits(shim, core);
  await traeThrottle(shim, core, limited);
  console.log("[batch1] model permission, ordinary 403, account restriction, retry-after, automatic fallback: PASS");
  await streamQuotaFrames(shim, core);
  await defaultEffort(core);
  console.log("[batch1] quota frames vs. text mentioning rate limit, default effort: PASS");
  await contentRefusal(shim, core, home);
  console.log("[batch1] content refusal: single, repeated, other model, last resort, reset on success: PASS");
  await complete(shim, core, home);
  await disconnect(shim, core, false);
  await disconnect(shim, core, true);
  await disconnect(shim, core, false, true);
  await disconnectWithoutUpstreamSignal(shim, core, home);
  console.log("[batch1] downstream disconnect with independent upstream, rejected cancel and partial usage: PASS");
  await backpressure(shim, core);
  await switchTiming(shim, core, false);
  await switchTiming(shim, core, true);
  await switchTiming(shim, core, "coalesced");
  for (const phase of ["null", "empty", "done", "heartbeat", "sse-ping", "html", "invalid", "large", "stalled", "headers"]) {
    await badResponse(shim, core, phase);
  }
  console.log("[batch1] empty/invalid responses, late headers, bounded HTTP errors, coalesced SSE: PASS");
  await backupTiming(shim, core);
  await nonStreaming(shim, core);
  await aggregateTail(shim, core, home);
  for (const phase of ["probe", "idle", "error", "aggregate"]) await streamLifecycle(shim, core, phase);
  console.log("[batch1] reader release on early switch, probe timeout, idle, read error and aggregate timeout: PASS");
  console.log("[batch1] drain, quota before/after first frame, hindsight-auto JSON: PASS");
  console.log("[batch1] SSE first byte, UTF-8, malformed frames, usage, disconnect before/after DONE: PASS");

  const release = core.registerPoolRoute({
    ...route("log"),
    fetch() { throw new Error("test ?token=fixture-query&code=fixture-code"); },
  });
  try {
    const res = await post(shim);
    assert.equal(res.statusCode, 502);
    res.resume();
    await once(res, "end");
    const text = readFileSync(join(home, ".pool-route.log"), "utf8");
    assert.doesNotMatch(text, /fixture-only|fixture-query|fixture-code|workspace root/);
    assert.ok(!text.includes(shim.token));
    const events = text.trim().split("\n").map(line => JSON.parse(line));
    for (const key of ["lifecycle-probe", "detached"]) {
      const errors = events.filter(r => r.route === key && r.ev === "stream-error" && r.stage === "cancel");
      assert.equal(errors.length, 1, "report rejected cancellation once per reader");
      assert.match(errors[0].error, /cancellation failed/);
    }
    const records = events.filter(row => row.route === "log");
    const attempt = records.find(r => r.ev === "attempt");
    assert.equal(attempt.tokenLen, "fixture-only".length);
    assert.deepEqual(attempt.scrub, { developer: 1, identity: 0, workspaceRoot: 1, vendor: 0 });
    assert.equal(records.find(r => r.ev === "route-fail").error, "test ?token=[redacted]&code=[redacted]");
  } finally {
    release();
  }
  console.log("[batch1] route log attempt + transport failure: PASS");
}
