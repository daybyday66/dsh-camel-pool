// Real loopback transport, deterministic upstream failures. Never contact a provider.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";
import { workBuddyCapResetAt, workBuddyStreamError } from "../lib/providers/workbuddy/model-cap.js";
import { shimFreeCheck } from "../lib/shared/free-guard.js";

const home = mkdtempSync(join(tmpdir(), "camel-replay-"));
Object.assign(process.env, {
  DSH_HOME: home, DSH_POOL_SHIM_PORT: "0", DSH_POOL_SHIM_TOKEN: "random",
  DSH_POOL_BURN_FIRST_DISABLE: "1", DSH_POOL_EXPIRY_REGISTRY_DISABLE: "1",
});
installHostDepsStub({ force: true });
const { createPoolProxy } = await import("../lib/providers/pool/index.js");
const { registerPoolRoute, inflightCountOf } = await import("../lib/shared/pool.js");
const { flushUsage, usagePath } = await import("../lib/shared/usage.js");
const model = "deepseek-v4.1-flash";
const frame = 'data: {"choices":[{"delta":{"content":"first"}}],"usage":{"prompt_tokens":6,"completion_tokens":3}}\n\n';
const good = frame + "data: [DONE]\n\n";
const headers = { "content-type": "text/event-stream" };
const proxy = createPoolProxy({ readPreferences: () => ({ poolEnabled: true }) });

function totals(route) {
  const data = JSON.parse(readFileSync(usagePath(), "utf8"));
  return Object.values(data.days).reduce((sum, day) => {
    const row = day.platforms[route];
    if (row) {
      sum.served += row.served;
      sum.requests += row.requests;
      sum.tokens += row.tokens.total;
    }
    return sum;
  }, { served: 0, requests: 0, tokens: 0 });
}

async function exercise(phase) {
  const primary = phase + "-primary", backup = phase + "-backup";
  let stream;
  const calls = [];
  const release = [primary, backup].map((key, priority) => registerPoolRoute({
    key, priority, kind: "workbuddy", maxInflight: 1,
    models: () => [{ id: model, rate: 0 }],
    token: async () => "", chatUrl: () => "http://127.0.0.1:1",
    fetch() {
      calls.push(key);
      if (key === backup) return new Response(good, { headers });
      if (phase === "connect") throw new Error("no upstream headers");
      return new Response(new ReadableStream({
        start(controller) {
          stream = controller;
          if (phase === "probe") controller.error(new Error("no usable first frame"));
          else controller.enqueue(Buffer.from(frame));
        },
      }), { headers });
    },
  }));
  try {
    const response = await fetch(proxy.baseUrl() + "/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(5000),
      headers: { authorization: "Bearer " + proxy.token(), "content-type": "application/json" },
      body: JSON.stringify({ model: "free-auto", stream: true, messages: [{ role: "user", content: "test" }] }),
    });
    assert.equal(response.status, 200);
    if (phase === "committed") {
      // Fail only after the client has actually observed a frame.
      const reader = response.body.getReader();
      const first = await reader.read();
      assert.equal(Buffer.from(first.value).toString(), frame);
      stream.error(new Error("upstream reset after first frame"));
      assert.equal((await reader.read()).done, true);
      assert.deepEqual(calls, [primary]);
    } else {
      assert.equal(await response.text(), good);
      assert.deepEqual(calls, [primary, backup]);
    }
    for (const key of [primary, backup]) assert.equal(inflightCountOf(key), 0);
    flushUsage();
    const winner = phase === "committed" ? primary : backup;
    assert.deepEqual(totals(winner), { served: 1, requests: 1, tokens: 9 });
    assert.equal(totals(primary).served + totals(backup).served, 1);
    assert.equal(totals(primary).tokens + totals(backup).tokens, 9);
    console.log("[replay] " + phase + " PASS");
  } finally {
    for (const dispose of release) dispose();
  }
}

async function checkFreeFallback() {
  const ds = model, hy = "hy4.1-flash", key = "workbuddy:workbuddy1";
  const opening = 'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\r\n\r\n';
  const cap = 'data: {"error":{"bizCode":6004,"message":"quota exceeded"}}\n\n';
  const error = code => 'data: {"error":{"code":"' + code + '"}}\n\n';
  const stream = (...parts) => new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(Buffer.from(part));
      controller.close();
    },
  }), { headers });
  const capHttp = () => Response.json({ error: { kind: "model_cap" } }, { status: 429 });
  const exercise = async (requested, reply, expected, status = 200, aggregate = false) => {
    const calls = [], automatic = requested === "free-auto";
    let rate = 0;
    // Deliberately register the paid routes in the opposite order of their priority.
    const stops = [key, "late", "next"].map((route, i) => registerPoolRoute({
      key: route, kind: "workbuddy", priority: [0, 2, 1][i], protectFreePrice: true, freeShim: true,
      models: () => i ? [{ id: ds, rate: 0.1 }] : [{ id: ds, rate }, ...(automatic ? [{ id: hy, rate }] : [])],
      token: () => "", chatUrl: () => "http://127.0.0.1:1",
      isModelCapFrame: value => workBuddyCapResetAt(value) !== undefined, streamBodyError: workBuddyStreamError,
      fetch(url, init) {
        const id = JSON.parse(init.body).model;
        const check = shimFreeCheck(init);
        if (i === 0 && reply === "repriced") rate = 0.11;
        check?.();
        calls.push(i ? route : id);
        if (i || automatic && id === ds) return stream(good);
        return reply();
      },
    }));
    try {
      const response = await fetch(proxy.baseUrl() + "/v1/chat/completions", {
        method: "POST", signal: AbortSignal.timeout(5000),
        headers: { authorization: "Bearer " + proxy.token(), "content-type": "application/json" },
        body: JSON.stringify({ model: requested, stream: !aggregate, messages: [{ role: "user", content: "fixture" }] }),
      });
      const body = await response.text();
      assert.equal(response.status, status, body);
      assert.deepEqual(calls, expected);
      if (status === 200 && (automatic || expected.includes("next"))) {
        if (aggregate) assert.equal(JSON.parse(body).choices[0].message.content, "first");
        else assert.equal(body, good);
      }
    } finally {
      for (const stop of stops) stop();
    }
  };
  await exercise(ds, capHttp, [ds, "next"]);
  await exercise(ds, () => stream(opening + cap), [ds, "next"]);
  await exercise(ds, () => stream(opening.trimEnd(), "\r\n\r\n", cap), [ds, "next"]);
  await exercise(ds, () => stream(opening, 'data: {"code":500,"msg":"unavailable"}\n\n'), [ds, "next"]);
  await exercise(ds, "repriced", ["next"]);
  await exercise(key + "/" + ds, capHttp, [ds], 402);
  await exercise(ds, () => stream(opening, error("context_length_exceeded")), [ds], 400);
  await exercise(ds, () => Response.json({ error: { kind: "invalid" } }, { status: 400 }), [ds], 400);
  await exercise("free-auto", () => stream(opening, cap), [hy, ds], 200, true);
  await exercise("free-auto", () => stream(opening, error("upstream")), [hy], 502);
  await exercise("free-auto", "repriced", [], 402);
  // Never splice in a second answer after a visible token, reasoning or a tool call.
  for (const delta of [{ content: "answer" }, { reasoning_content: "thinking" }, { tool_calls: [{ index: 0 }] }]) {
    await exercise(ds, () => stream(opening, "data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n" + cap), [ds]);
  }
  console.log("[replay] free candidate caps, ordered fallback, pinned route, repricing, invalid requests, stream boundary: PASS");
}

try {
  await proxy.ready;
  for (const phase of ["connect", "probe", "committed"]) await exercise(phase);
  await checkFreeFallback();
  const reload = await import("../lib/shared/usage.js?replay-reload");
  reload.usageDocument();
  reload.flushUsage();
  assert.deepEqual(totals("committed-primary"), { served: 1, requests: 1, tokens: 9 });
  console.log("[replay] ledger after reload PASS");
} finally {
  proxy.close();
  flushUsage();
  rmSync(home, { recursive: true, force: true });
}
