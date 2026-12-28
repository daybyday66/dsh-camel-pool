// L05 augments scripts/check-stream-replay.mjs with per-attempt accounting.
// Use a real local shim, deterministic upstream bytes and a fresh ledger.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { installGuard } from "../lib/guard.mjs";
import { createSandbox } from "../lib/sandbox.mjs";
import { seed } from "../lib/fixtures.mjs";

const cases = ["complete", "empty", "timeout", "reset", "cancel"];
if (process.argv[2] === "--ledger-worker") {
  assert(process.permission && !process.permission.has("child") && !process.permission.has("worker"));
  await exercise();
} else {
  test("L05: one upstream attempt and one ledger result per route, including after reload", () => {
    const box = createSandbox();
    try {
      seed("E", { sandbox: box });
      const root = resolve(import.meta.dirname, "../../..");
      const child = spawnSync(process.execPath, ["--permission", "--allow-fs-write=" + box.root,
        ...[root, box.root].map(dir => "--allow-fs-read=" + dir), import.meta.filename, "--ledger-worker"], {
        env: { ...box.env, DSH_POOL_SHIM_TOKEN: "random" }, cwd: box.dirs.cwd, timeout: 30000, windowsHide: true, encoding: "utf8",
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr);
      assert.deepEqual(JSON.parse(child.stdout), cases);
    } finally {
      box.dispose();
      assert.deepEqual(box.errors, []);
    }
  });
}

async function exercise() {
  const guard = installGuard({ failures: 0 });
  const { installHostDepsStub } = await import("../../../scripts/_hostdeps-stub.mjs");
  installHostDepsStub({ force: true });
  const { createPoolProxy } = await import("../../../lib/providers/pool/proxy.js");
  const { registerPoolRoute } = await import("../../../lib/core/route-registry.js");
  const { flushUsage, usagePath } = await import("../../../lib/shared/usage.js");
  const proxy = createPoolProxy({ readPreferences: () => ({ poolEnabled: true }) });
  const frame = 'data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"prompt_tokens":6,"completion_tokens":3}}\n\n';
  const end = "data: [DONE]\n\n";
  const headers = { "content-type": "text/event-stream" };
  const expectations = new Map();
  function audit() {
    const days = Object.values(JSON.parse(readFileSync(usagePath(), "utf8")).days);
    for (const [key, expected] of expectations) {
      const totals = [0, 0, 0, 0];
      for (const day of days) {
        const row = day.platforms[key];
        if (row) [row.requests, row.served, row.failed, row.tokens.total].forEach((n, i) => { totals[i] += n; });
      }
      assert.deepEqual(totals, expected, key);
    }
  }
  try {
    await proxy.ready;
    guard.shim(proxy.baseUrl(), true);
    for (const mode of cases) {
      const first = mode + "-primary", backup = mode + "-backup";
      const fallback = mode === "empty" || mode === "timeout";
      const calls = [];
      let pending, cancels = 0;
      const disposers = [first, backup].map((key, priority) => registerPoolRoute({
        key, priority, kind: "fixture", probeTimeoutMs: 60, token: () => "",
        models: () => [{ id: "deepseek-v4.1-flash", rate: 0 }],
        chatUrl: () => "http://127.0.0.1:1",
        fetch() {
          calls.push(key);
          if (key === backup || mode === "complete") return new Response(frame + end, { headers });
          if (mode === "empty") return new Response(end, { headers });
          return new Response(new ReadableStream({
            start(controller) {
              pending = controller;
              if (mode !== "timeout") controller.enqueue(Buffer.from(frame));
            },
            cancel() { cancels++; },
          }), { headers });
        },
      }));
      try {
        const controller = new AbortController();
        const response = await fetch(proxy.baseUrl() + "/v1/chat/completions", {
          method: "POST", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
          headers: { authorization: "Bearer " + proxy.token(), "content-type": "application/json" },
          body: JSON.stringify({ model: "free-auto", stream: true, messages: [{ role: "user", content: "ping" }] }),
        });
        assert.equal(response.status, 200, mode);
        if (mode === "cancel" || mode === "reset") {
          const reader = response.body.getReader();
          let data = "";
          while (data.length < frame.length) {
            const chunk = await reader.read();
            assert(!chunk.done);
            data += Buffer.from(chunk.value).toString();
          }
          assert.equal(data, frame);
          if (mode === "reset") {
            pending.error(new Error("fixture reset"));
            assert((await reader.read()).done);
          } else {
            controller.abort();
            await assert.rejects(reader.read(), { name: "AbortError" });
            const deadline = performance.now() + 2000;
            while (!cancels && performance.now() < deadline) await delay(10);
          }
        } else assert.equal(await response.text(), frame + end);
        await settle();
        assert.equal(cancels, Number(mode === "cancel" || mode === "timeout"), mode);
        assert.deepEqual(calls, fallback ? [first, backup] : [first]);
        expectations.set(first, fallback ? [1, 0, 1, 0] : [1, 1, 0, 9]);
        expectations.set(backup, fallback ? [1, 1, 0, 9] : [0, 0, 0, 0]);
        flushUsage();
        audit();
      } finally { for (const dispose of disposers) dispose(); }
    }
    const restart = await import("../../../lib/shared/usage.js?l05-restart");
    restart.usageDocument();
    restart.flushUsage();
    audit();
    assert.equal(guard.denied, 0);
  } finally {
    proxy.close();
    await guard.release(true);
  }
  console.log(JSON.stringify(cases));
}
