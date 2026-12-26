// Real loopback transport, deterministic upstream failures. Never contact a provider.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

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

try {
  await proxy.ready;
  for (const phase of ["connect", "probe", "committed"]) await exercise(phase);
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
