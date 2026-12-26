import assert from "node:assert/strict";
import test, { after } from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { testHost } from "./_m4-host.mjs";
import { virtualDriver } from "./fixtures/virtual-driver.js";

const { ctx, prefs, base } = await testHost({ after });
const { registerDriver, createDriverRoute } = await import("../lib/drivers/registry.js");
const { mountAutoRoutes, mountOptionalRoute } = await import("../lib/providers/pool/auto-routes.js");
const { entryOf, onPoolRoutesChanged, poolRoutes } = await import("../lib/core/route-table.js");
const { registerPoolRoute } = await import("../lib/core/route-registry.js");
const { registerCustomRoutes } = await import("../lib/providers/pool/custom-routes.js");
const { writeRegistry } = await import("../lib/channel-registry.js");
const { credits } = await import("../lib/core/credits-service.js");

function spec(kind, key, displayName) {
  return { kind, key, displayName, models: () => [], token: () => "test", chatUrl: () => "http://127.0.0.1:1/chat" };
}

function harness(t) {
  const errors = [], releases = [], disposed = [];
  const starts = new Map();
  const stop = mountAutoRoutes({
    ctx, readPreferences: prefs, tasks: [],
    load(kind, run) {
      const job = run().catch(error => errors.push(error));
      starts.set(kind, job);
      return job;
    },
  });
  t.after(() => {
    stop();
    for (const release of releases.reverse()) release();
  });
  function add(name, options = {}, kind = "hot", key = kind) {
    const create = () => ({ ...spec(kind, key, name), dispose: () => disposed.push(name) });
    const off = registerDriver({ kind, autoMount: true, create, ...options });
    releases.push(off);
    return { off, job: starts.get(kind), create };
  }
  return { add, errors, disposed, stop };
}

async function bounded(job, ms = 500) {
  assert.equal(await Promise.race([job.then(() => true), delay(ms, false, { ref: false })]), true, "startup still waiting for an uncooperative driver");
}

for (const failure of ["throw", "empty", "invalid", "timeout"]) {
  test("failed replacement retains incumbent and registration: " + failure, async t => {
    const { add, errors, disposed } = harness(t);
    const a = add("A");
    await a.job;
    const current = entryOf("hot");
    const gate = Promise.withResolvers();
    t.after(gate.resolve);
    const changes = [];
    t.after(onPoolRoutesChanged(() => changes.push(entryOf("hot")?.route.displayName)));
    let signal;
    const b = add("B", { startTimeoutMs: 40, start: async context => {
      signal = context.signal;
      if (failure === "throw") throw new Error("broken");
      if (failure === "empty") return undefined;
      if (failure === "invalid") return { ...spec("hot", "hot", "bad"), token: null, dispose: () => disposed.push("B") };
      await gate.promise;
      return b.create();
    } });
    await bounded(b.job);
    gate.resolve();
    await tick();
    assert.equal(entryOf("hot"), current);
    assert.equal(createDriverRoute("hot").displayName, "A");
    assert.deepEqual(changes, []);
    assert.equal(signal.aborted, true);
    assert.deepEqual(disposed, ["timeout", "invalid"].includes(failure) ? ["B"] : []);
    if (failure !== "empty") assert.equal(errors.length, 1);
    assert.equal(b.off(), false);
    assert.equal(a.off(), true);
    assert.equal(entryOf("hot"), undefined);
  });
}

test("superseded start cannot displace winner, swap publishes once", async t => {
  const { add, disposed, errors } = harness(t);
  const a = add("A");
  await a.job;
  const changes = [];
  t.after(onPoolRoutesChanged(() => changes.push(entryOf("hot")?.route.displayName)));
  const gate = Promise.withResolvers();
  const b = add("B", { start: async () => { await gate.promise; return b.create(); } });
  const c = add("C");
  await c.job;
  gate.resolve();
  await b.job;
  await tick();
  assert.deepEqual(changes, ["C"]);
  assert.deepEqual(disposed, ["A", "B"]);
  assert.deepEqual(errors, []);
  assert.equal(a.off(), false);
  assert.equal(b.off(), false);
  assert.equal(c.off(), true);
  assert.deepEqual(disposed, ["A", "B", "C"]);
});

for (const action of ["unregister", "shutdown"]) {
  test(action + " detaches pending start immediately and disposes late result once", async t => {
    const { add, stop, disposed, errors } = harness(t);
    const gate = Promise.withResolvers();
    t.after(gate.resolve);
    let signal;
    const a = add("pending", { start: async context => {
      signal = context.signal;
      await gate.promise;
      return a.create();
    } });
    if (action === "shutdown") stop();
    else assert.equal(a.off(), true);
    assert.equal(signal.aborted, true);
    await bounded(a.job);
    gate.resolve();
    await tick();
    stop();
    assert.deepEqual(disposed, ["pending"]);
    assert.deepEqual(errors, []);
    assert.equal(entryOf("hot"), undefined);
  });
}

test("unregister during replacement removes A and never publishes late B", async t => {
  const { add, disposed, errors } = harness(t);
  const a = add("A");
  await a.job;
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  const b = add("B", { start: async () => { await gate.promise; return b.create(); } });
  assert.equal(entryOf("hot").route.displayName, "A");
  assert.equal(createDriverRoute("hot").displayName, "A");
  assert.equal(b.off(), true);
  assert.equal(a.off(), false);
  await bounded(b.job);
  gate.resolve();
  await tick();
  assert.equal(entryOf("hot"), undefined);
  assert.throws(() => createDriverRoute("hot"), /unknown driver/);
  assert.deepEqual(disposed, ["A", "B"]);
  assert.deepEqual(errors, []);
});

test("key acquired during preflight rolls back to A without a second notification", async t => {
  const { add, errors, disposed } = harness(t);
  const a = add("A");
  await a.job;
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  const b = add("B", { start: async () => { await gate.promise; return b.create(); } }, "hot", "busy");
  t.after(registerPoolRoute(spec("native", "busy", "native")));
  let changes = 0;
  t.after(onPoolRoutesChanged(() => changes++));
  gate.resolve();
  await b.job;
  assert.equal(changes, 0);
  assert.equal(errors[0]?.code, "DUPLICATE_ROUTE_KEY");
  assert.equal(entryOf("hot").route.displayName, "A");
  assert.equal(entryOf("busy").route.displayName, "native");
  assert.deepEqual(disposed, ["B"]);
  assert.equal(b.off(), false);
  assert.equal(a.off(), true);
});

test("optional account start has its own budget and late release", async t => {
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  let signal, releases = 0;
  const driver = {
    kind: "optional", startTimeoutMs: 40,
    create: () => ({ ...spec("optional", "optional", "late"), dispose: () => releases++ }),
    async start(logger, context) {
      signal = context.signal;
      await gate.promise;
      return driver.create();
    },
  };
  t.after(registerDriver(driver));
  const job = mountOptionalRoute({ driver, ctx, configured: true, addDisposer: fn => t.after(fn) });
  await bounded(assert.rejects(job, /timed out/));
  assert.equal(signal.aborted, true);
  gate.resolve();
  await tick();
  assert.equal(entryOf("optional"), undefined);
  assert.equal(releases, 1);
});

test("automatic, custom and built-in route ownership is symmetric", async t => {
  const { add, errors, disposed } = harness(t);
  const auto = add("auto", {}, "plug", "shared");
  await auto.job;
  const original = entryOf("shared");
  const balance = { remaining: 123 };
  credits.set("shared", balance);
  for (const kind of ["custom", "builtin", "plug"]) {
    assert.throws(() => registerPoolRoute(spec(kind, "shared", kind)), /duplicate route key: shared/);
    assert.equal(entryOf("shared"), original);
    assert.equal(credits.get("shared"), balance);
  }
  auto.off();
  for (const kind of ["custom", "builtin"]) {
    const release = registerPoolRoute(spec(kind, "shared", kind));
    t.after(release);
    const other = add("rejected", {}, "plug", "shared");
    await other.job;
    assert.equal(entryOf("shared").route.kind, kind);
    assert.match(errors.at(-1).message, /duplicate route key: shared/);
    other.off();
    release();
  }
  assert.deepEqual(disposed, ["auto", "rejected", "rejected"]);
});

test("custom batch skips only the conflicting slot", async t => {
  t.after(registerPoolRoute(spec("builtin", "occupied", "native")));
  writeRegistry(["occupied", "available"].map(id => ({
    id, kind: "custom", authless: true, baseUrl: "http://127.0.0.1:1", models: ["example"],
  })));
  t.after(() => writeRegistry([]));
  const warnings = [];
  const releases = await registerCustomRoutes({ logger: { warn: msg => warnings.push(msg) }, addDisposer: fn => t.after(fn) });
  assert.equal(entryOf("occupied").route.kind, "builtin");
  assert.equal(entryOf("available").route.kind, "custom");
  assert.equal(releases.length, 1);
  assert.match(warnings.join(), /occupied/);
});

test("registering the same driver twice is idempotent and only the latest handle can remove it", async t => {
  harness(t);
  let starts = 0;
  const driver = { kind: "same", autoMount: true, create() {
    starts++;
    return spec("same", "same", "same");
  } };
  const first = registerDriver(driver);
  t.after(first);
  await tick();
  const entry = entryOf("same");
  const second = registerDriver(driver);
  t.after(second);
  await tick();
  assert.equal(starts, 1);
  assert.equal(entryOf("same"), entry);
  assert.equal(first(), false);
  assert.equal(second(), true);
});

test("direct reload keeps the slot, stale cleanup cannot remove the same object twice", t => {
  const route = { ...spec("local", "slot", "local"), channelId: "one" };
  const first = registerPoolRoute(route);
  t.after(first);
  const second = registerPoolRoute(route);
  t.after(second);
  assert.equal(first(), false);
  assert.throws(() => registerPoolRoute({ ...route, channelId: "two" }), /duplicate route key/);
  assert.equal(second(), true);
});

test("slow startup cannot delay host readiness or resurrect after unregister", { timeout: 10000 }, async t => {
  const pool = await import("../lib/providers/pool/index.js");
  const fixture = virtualDriver("http://127.0.0.1:1", new Date(Date.now() + 3600000).toISOString());
  const gate = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const disposed = [];
  let adapter;
  const off = registerDriver({ ...fixture, kind: "slow", startTimeoutMs: 30000,
    async start() { await gate.promise; return { ...fixture.create(), dispose: () => disposed.push("slow") }; },
  });
  t.after(off);
  t.after(gate.resolve);
  t.after(registerDriver(fixture));
  ctx.logger.info = line => { if (line.includes("积分池已挂载")) ready.resolve(); };
  ctx.logger.error = (_, error) => ready.reject(error);
  ctx.llm.registerAdapter = (_, value) => { adapter = value; return () => {}; };
  pool.apply(ctx, { readPreferences: prefs });
  assert.ok(adapter, "apply must register the adapter synchronously");
  const model = fixture.create().models()[0].id;
  const prepared = process.env.DSH_HOST_DEPS_DIR
    ? adapter.prepareCall("dsh-pool", model).then(call => assert.equal(call.model.id, model))
    : adapter.waitForModel(model);
  await bounded(Promise.all([ready.promise, prepared]), 4000);
  assert.equal(off(), true);
  gate.resolve();
  await tick();
  const get = async path => (await fetch(base + "/plugins/" + path)).json();
  const status = await get("dsh-pool/status");
  assert.deepEqual(poolRoutes().map(r => r.key), [fixture.kind]);
  assert.deepEqual(status.pool.routes.map(r => r.key), [fixture.kind]);
  assert.ok(status.models.some(m => m.routes.includes(fixture.kind)));
  assert.ok(status.models.every(m => !m.routes.includes("slow")));
  assert.equal((await get("dsh-connect/calendar")).totals.within24h, 19);
  assert.deepEqual(disposed, ["slow"]);
});
