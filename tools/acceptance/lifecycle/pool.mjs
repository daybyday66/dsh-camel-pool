import assert from "node:assert/strict";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import { localServer } from "../lib/virtual.mjs";
import { createRig, until } from "./host.mjs";

export async function streamSource(rig) {
  const state = { hits: 0, closed: 0 };
  const server = await localServer(rig.fixture, async (req, res) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.method, "POST");
    let data = "";
    for await (const chunk of req) data += chunk;
    assert.equal(JSON.parse(data).model, "virtual-lab/example-4");
    state.hits++;
    res.on("close", () => { state.closed++; });
    res.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    res.write('data: {"choices":[{"delta":{"content":"first"}}]}\n\n');
    state.finish = () => res.end('data: {"choices":[{"delta":{"content":"last"}}]}\n\ndata: [DONE]\n\n');
  });
  const origin = rig.fixture.guard.allow(server);
  async function start(model) {
    const ctrl = new AbortController();
    const response = await fetch(rig.origin + "/v1/chat/completions", {
      method: "POST", signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(5000)]),
      headers: { authorization: "Bearer " + await rig.token(), "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], stream: true }),
    });
    assert.equal(response.status, 200);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes("first")) {
      const { done, value } = await reader.read();
      assert(!done);
      text += value;
    }
    return {
      async finish() {
        state.finish();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += value;
        }
        assert.match(text, /first[\s\S]*last[\s\S]*\[DONE\]/);
      },
      async cancel(shutdown = false) {
        if (!shutdown) ctrl.abort();
        await assert.rejects(async () => { while (!(await reader.read()).done) {} });
        await until(() => state.closed === state.hits, "upstream still active");
      },
    };
  }
  return { start, origin, state };
}

async function proxyRound(rig) {
  const { routeFetch, releaseRouteProxy } = await import(rig.file("lib/shared/proxy.js"));
  const hits = [0, 0, 0];
  const endpoints = [];
  for (let i = 0; i < 3; i++) {
    const server = await localServer(rig.fixture, (req, res) => {
      hits[i]++;
      assert.equal(req.url, endpoints[0] + "/probe");
      res.end(String(i));
    });
    endpoints.push(rig.fixture.guard.allow(server));
  }
  try {
    for (const index of [1, 2, 1]) {
      const response = await routeFetch({ id: "slot", customSlotVersion: 1, proxyMode: "custom", proxyUrl: endpoints[index] },
        endpoints[0] + "/probe", { signal: AbortSignal.timeout(3000) });
      assert.equal(await response.text(), String(index));
    }
  } finally { releaseRouteProxy("slot"); }
  assert.deepEqual(hits, [0, 2, 1]);
  return hits;
}

async function occupiedPort(rig) {
  const { guard } = rig.fixture;
  const reserved = await localServer(rig.fixture, () => assert.fail("reserved port reached"));
  guard.reserve(reserved);
  // The proxy reads its requested port once at module evaluation. Give only
  // this extra instance the occupied port. Keep the primary shim on port 0.
  process.env.DSH_POOL_SHIM_PORT = String(reserved.address().port);
  let extra;
  try {
    const { createPoolProxy } = await import(rig.file("lib/providers/pool/proxy.js") + "?collision");
    extra = createPoolProxy({ readPreferences: () => ({}), ctx: {} });
    await extra.ready;
    const origin = extra.baseUrl();
    assert.notEqual(origin, rig.origin);
    guard.shim(origin, true);
    const response = await fetch(origin + "/healthz");
    assert.equal((await response.json()).status, "ok");
  } finally {
    process.env.DSH_POOL_SHIM_PORT = "0";
    extra?.close();
  }
}

export async function exercisePool(context) {
  const rig = await createRig(context);
  const { table, drivers, warnings } = rig;
  const rounds = [];
  const baseline = rig.snapshot();
  let previous;
  for (let round = 1; round <= 20; round++) {
    const start = performance.now();
    const fixture = await streamSource(rig);
    const adapterBusy = round === 6, early = round === 7;
    const slow = round >= 8 && round <= 15;
    const template = rig.virtualDriver(fixture.origin, new Date(Date.now() + 3600000).toISOString());
    const { kind } = template;
    const releases = [], made = [], disposed = [];
    const register = driver => {
      const off = drivers.registerDriver(driver);
      releases.push(off);
      return off;
    };
    function create(label) {
      made.push(label);
      return { ...template.create(), displayName: label, dispose: () => disposed.push(label) };
    }
    const offA = register({ ...template, create: () => create("A") });
    const gate = Promise.withResolvers();
    let signal;
    if (slow) register({ ...template, kind: "late", async start(options) {
      signal = options.signal;
      await gate.promise;
      return create("late");
    } });
    const attempts = rig.attempts, collisions = context.guard.collisions;
    const stop = rig.mount(adapterBusy);
    const evidence = { round };
    try {
      assert.equal(rig.attempts, attempts + 1);
      if (adapterBusy || early) {
        evidence.mode = adapterBusy ? "adapter-retry" : "listen-pending";
        evidence.mounted = rig.snapshot();
        const settings = rig.read("/plugins/dsh-connect/settings");
        stop();
        assert.equal((await settings).autoCheckin, false);
        await delay(100);
        assert.equal(rig.attempts, attempts + 1);
        assert(!rig.origin);
      } else {
        const doc = await rig.ready();
        assert.equal(context.guard.collisions, collisions);
        assert.deepEqual(doc.pool.routes.map(r => r.key), [kind]);
        evidence.mode = slow ? "driver-pending" : "ready";
        if (slow) assert(signal && !signal.aborted);
        evidence.mounted = rig.snapshot();
        assert.equal(evidence.mounted.listeners, 2);
        assert.equal(evidence.mounted.adapters, 1);
        const health = await fetch(rig.origin + "/healthz");
        assert.equal(health.status, 200);
        assert.equal((await health.json()).status, "ok");
        if (round === 20) {
          previous();
          assert.equal((await rig.read("/plugins/dsh-pool/status")).pool.routes.length, 1);
        }
        const model = doc.models.find(m => m.routes.includes(kind)).id;
        const stream = [16, 18, 19].includes(round) ? await fixture.start(model) : null;
        if ((round >= 11 && round <= 15) || round === 16) {
          const a = table.entryOf(kind);
          const before = rig.emitted;
          const failed = register({ ...template, start() { throw new Error("expected"); } });
          await settle();
          assert.equal(warnings.shift(), "dsh-pool: " + kind + " 暂不可用");
          assert.equal(failed(), false);
          assert.equal(table.entryOf(kind), a);
          assert.throws(() => rig.registerPoolRoute({ ...a.route, kind: "custom" }), { code: "DUPLICATE_ROUTE_KEY" });
          assert.equal((await rig.read("/plugins/dsh-pool/status")).pool.routes[0].key, kind);
          assert.equal(rig.emitted, before);
          register({ ...template, create: () => create("B") });
          await settle();
          assert.equal(offA(), false);
          assert.equal(table.entryOf(kind).route.displayName, "B");
          assert.equal(rig.emitted - before, 1);
          evidence.publications = rig.emitted - before;
          if (stream) {
            assert.deepEqual(disposed, []);
            await stream.finish();
            await until(() => disposed.includes("A"), "old stream retained");
          }
          assert.deepEqual(disposed, ["A"]);
        }
        if (round === 17) evidence.proxyHits = await proxyRound(rig);
        if (round === 18) await stream.cancel();
        if (round === 19) {
          await occupiedPort(rig);
          assert.equal(context.guard.collisions, collisions + 1);
          stop();
          await stream.cancel(true);
        }
      }
    } finally {
      stop();
      stop();
      previous = stop;
      gate.resolve();
      await settle();
      for (const release of releases.reverse()) release();
      await rig.close();
    }
    if (slow) assert(signal.aborted && disposed.includes("late"));
    assert.equal(warnings.length, 0, warnings[0]);
    assert.deepEqual(disposed.sort(), made.sort());
    assert.equal(new Set(disposed).size, disposed.length);
    assert.equal(fixture.state.hits, [16, 18, 19].includes(round) ? 1 : 0);
    assert.equal(fixture.state.closed, fixture.state.hits);
    evidence.beforeDrain = rig.snapshot();
    await rig.drain(baseline, round === 18 || round === 19 ? 32000 : 5500);
    rounds.push({ ...evidence, disposed, after: rig.snapshot(), streamHits: fixture.state.hits,
      collisions: context.guard.collisions - collisions, elapsedMs: performance.now() - start });
  }
  assert.equal(context.guard.collisions, 1);
  assert.equal(rig.tails.length, 2);
  const final = rig.snapshot();
  assert.equal(final.listeningServers, 0);
  return { baseline, rounds, final, tails: rig.tails };
}
