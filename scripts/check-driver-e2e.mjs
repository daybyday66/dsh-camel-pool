import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { testHost, listen } from "./_m4-host.mjs";
import { virtualDriver } from "./fixtures/virtual-driver.js";

test("one driver registration → chat, balance, calendar and both status endpoints", { timeout: 15000 }, async t => {
  const { base, ctx, home, prefs } = await testHost(t);
  const requests = [];
  const upstream = createServer(async (req, res) => {
    let payload = "";
    for await (const chunk of req) payload += chunk;
    requests.push([req.url, req.headers.authorization, JSON.parse(payload).model]);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end('data: {"choices":[{"delta":{"content":"fixture reply"}}]}\n\ndata: [DONE]\n\n');
  });
  const origin = await listen(upstream);
  t.after(() => { upstream.close(); upstream.closeAllConnections(); });
  const { registerDriver } = await import("../lib/drivers/registry.js");
  const pool = await import("../lib/providers/pool/index.js");
  const expires = new Date(Date.now() + 3600000).toISOString();
  const example = virtualDriver(origin, expires);
  const unregister = registerDriver(example);
  t.after(unregister);
  const ready = Promise.withResolvers();
  ctx.logger.info = text => { if (text.includes("积分池已挂载")) ready.resolve(); };
  ctx.logger.error = (_, error) => ready.reject(error);
  pool.apply(ctx, { readPreferences: prefs });
  await Promise.race([ready.promise, delay(7000, undefined, { ref: false }).then(() => assert.fail("pool failed to start"))]);
  const get = async path => {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 200, path);
    return res.json();
  };
  const [status, hub, timeline] = await Promise.all([
    get("/plugins/dsh-pool/status"), get("/plugins/dsh-connect/status"), get("/plugins/dsh-connect/calendar"),
  ]);
  assert.equal(status.credits.total, 49);
  assert.equal(status.pool.routes.length, 1);
  const route = status.pool.routes[0];
  assert.equal(route.priority, 17);
  assert.equal(route.remaining, 49);
  assert.equal(route.expiry, expires);
  assert.equal(route.displayName, "Virtual credits");
  const row = hub.channels.find(item => item.id === route.key);
  assert.equal(row.readOnly, true);
  assert.equal(row.description, "Isolated test wallet");
  assert.equal(row.credits.value, 49);
  assert.equal(row.state, "signed-in");
  assert.equal(JSON.stringify(hub).includes("fixture-token"), false);
  assert.equal(timeline.totals.within24h, 19);
  assert.equal(timeline.days.length, 1);
  assert.equal(timeline.days[0].items[0].packageName, "Trial");
  assert.equal(timeline.days[0].items[0].route, route.key);
  // A failed update must leave the existing slot usable through the actual shim.
  const failed = Promise.withResolvers();
  ctx.logger.warn = (_, error) => { if (error?.message === "candidate failed") failed.resolve(); };
  t.after(registerDriver({ ...virtualDriver(origin, expires), start() { throw new Error("candidate failed"); } }));
  await failed.promise;
  const { port, token } = JSON.parse(readFileSync(join(home, ".pool-shim.json"), "utf8"));
  const quota = async () => {
    const res = await fetch("http://127.0.0.1:" + port + "/v1/quota", {
      headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const coldQuota = await quota();
  assert.equal(coldQuota.total, 49);
  assert.equal(coldQuota.channels.find(r => r.key === route.key).balance, 49);
  const model = status.models.find(group => group.routes.includes(route.key)).id;
  const chat = () => fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(5000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], stream: true }),
  });
  const res = await chat();
  const text = await res.text();
  assert.equal(res.status, 200, text);
  assert.match(text, /fixture reply/);
  assert.deepEqual(requests, [["/v1/chat/completions", "Bearer fixture-token", "virtual-lab/example-4"]]);
  assert.equal(unregister(), true);
  assert.equal((await get("/plugins/dsh-pool/status")).pool.routes.length, 0);
  assert.equal((await get("/plugins/dsh-connect/calendar")).days.length, 0);
  assert.equal((await quota()).channels.length, 0);

  // Register the same one-file driver after startup. Extra driver-only metadata
  // is never part of the read-only contract, even in a nested credit package.
  const { onPoolRoutesChanged, entryOf } = await import("../lib/core/route-table.js");
  const mounted = Promise.withResolvers();
  t.after(onPoolRoutesChanged(() => { if (entryOf(example.kind)) mounted.resolve(); }));
  const remove = registerDriver({
    ...example, panel: { ...example.panel, token: "private-fixture" },
    async start() {
      const spec = example.create();
      const credits = await spec.credits();
      credits.packages[0].apiKey = "private-fixture";
      credits.identity = { walletId: "demo", refreshToken: "private-fixture",
        deviceCollision: true, deviceId: "private-fixture" };
      return { ...spec, credits: async () => credits };
    },
  });
  t.after(remove);
  await mounted.promise;
  const live = await get("/plugins/dsh-pool/status");
  const panel = await get("/plugins/dsh-connect/status");
  const calendar = await get("/plugins/dsh-connect/calendar");
  const current = await quota();
  assert.deepEqual(live.pool.routes[0].identity, { walletId: "demo" });
  assert.equal(live.credits.accounts[0].name, "Trial");
  assert.equal(panel.channels.find(item => item.id === route.key).readOnly, true);
  assert.equal(current.total, 49);
  assert.equal(calendar.totals.within24h, 19);
  assert.match(await (await chat()).text(), /fixture reply/);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify([live, panel, calendar, current]), /private-fixture|fixture-token/);
  assert.equal(remove(), true);
  assert.equal((await quota()).total, 0);
  assert.equal((await get("/plugins/dsh-connect/status")).channels.some(c => c.id === route.key), false);

  // Managed routes also contribute private identity fields. Only the existing
  // device-collision warning needs the device id, never a read-only driver.
  const { registerPoolRoute } = await import("../lib/core/route-registry.js");
  const { poolRouteCredits } = await import("../lib/core/credits-service.js");
  const shared = { walletId: "pair", userId: 7, account: "demo" };
  for (const [key, collision] of [["pair-a", true], ["pair-b", false]]) {
    const identity = { ...shared, deviceCollision: collision,
      deviceId: collision ? "demo-device" : "private-fixture",
      secretField: "private-fixture", accountId: { nested: "private-fixture" } };
    t.after(registerPoolRoute({
      kind: "pair", key, channelId: key, displayName: key,
      chatUrl: () => "", token: () => "", models: () => [],
      credits: async () => ({ identity, remaining: 17 }),
    }));
  }
  const paired = await get("/plugins/dsh-pool/status");
  const byKey = key => paired.pool.routes.find(r => r.key === key);
  assert.equal(paired.credits.total, 17);
  assert.equal(paired.pool.routes.filter(r => r.includedInTotal).length, 1);
  assert.deepEqual(byKey("pair-a").identity, { ...shared, deviceCollision: true, deviceId: "demo-device" });
  assert.deepEqual(byKey("pair-b").identity, { ...shared, deviceCollision: false });
  assert.equal(poolRouteCredits("pair-a").identity.secretField, "private-fixture");
  const otherSurfaces = await Promise.all([
    get("/plugins/dsh-connect/status"), get("/plugins/dsh-connect/calendar"), quota(),
  ]);
  assert.doesNotMatch(JSON.stringify([paired, ...otherSurfaces]), /private-fixture/);
  assert.doesNotMatch(readFileSync(join(home, ".pool-route.log"), "utf8"), /private-fixture|fixture-token/);
});

test("driver lifecycle: startup cancellation, same-kind hot swap and duplicate keys", { timeout: 15000 }, async t => {
  await testHost(t);
  const { registerDriver } = await import("../lib/drivers/registry.js");
  const { mountAutoRoutes } = await import("../lib/providers/pool/auto-routes.js");
  const { poolRoutes, entryOf } = await import("../lib/core/route-table.js");
  const { registerPoolRoute } = await import("../lib/core/route-registry.js");
  const disposed = [];
  const errors = [];
  const tasks = [];
  const routeFor = (kind, key, name) => ({
    kind, key, displayName: name,
    chatUrl: () => "http://127.0.0.1:1/chat",
    token: () => "fixture-token",
    models: () => [],
    dispose: () => disposed.push(key + ":" + name),
  });
  const starts = new Map();
  const mount = async driver => {
    const remove = registerDriver(driver);
    t.after(remove);
    const job = starts.get(driver.kind);
    assert.ok(job, "registration must trigger the loader");
    await job;
    return remove;
  };

  // 启动中注销：start 尚未返回时撤销注册，返回的路由只能被释放，不能落进池子。
  const gate = Promise.withResolvers();
  const slow = {
    kind: "virtual-slow", autoMount: true, displayName: "Slow",
    create: () => routeFor("virtual-slow", "virtual-slow", "Slow"),
    start: async () => { await gate.promise; return slow.create(); },
  };
  const unregisterSlow = registerDriver(slow);
  const stop = mountAutoRoutes({
    ctx: { logger: { warn() {} } },
    readPreferences: () => ({}),
    load: (kind, run) => {
      const job = run().catch(error => errors.push([kind, error]));
      starts.set(kind, job);
      return job;
    },
    tasks,
  });
  t.after(() => stop());
  assert.equal(unregisterSlow(), true);
  gate.resolve();
  await Promise.all(tasks);
  assert.equal(entryOf("virtual-slow"), undefined);
  assert.deepEqual(disposed, ["virtual-slow:Slow"]);

  // 同 kind 热替换：旧路由被释放，新路由接管；旧世代注销函数不能删除新驱动。
  const firstDriver = { kind: "virtual-hot", autoMount: true, displayName: "First", create: () => routeFor("virtual-hot", "virtual-hot", "First") };
  const removeFirst = await mount(firstDriver);
  assert.equal(entryOf("virtual-hot")?.route.displayName, "First");
  const removeSecond = await mount({ kind: "virtual-hot", autoMount: true, displayName: "Second", create: () => routeFor("virtual-hot", "virtual-hot", "Second") });
  assert.equal(entryOf("virtual-hot")?.route.displayName, "Second");
  assert.equal(poolRoutes().filter(route => route.key === "virtual-hot").length, 1);
  assert.ok(disposed.includes("virtual-hot:First"));
  assert.equal(removeFirst(), false);
  assert.equal(entryOf("virtual-hot").route.displayName, "Second");

  // key 冲突：第二条同名路由被释放并报错，第一条保持可路由。
  const removeKeyA = await mount({ kind: "virtual-key-a", autoMount: true, create: () => routeFor("virtual-key-a", "shared-key", "A") });
  assert.equal(entryOf("shared-key")?.route.displayName, "A");
  const removeKeyB = await mount({ kind: "virtual-key-b", autoMount: true, create: () => routeFor("virtual-key-b", "shared-key", "B") });
  assert.deepEqual(errors.map(([kind]) => kind), ["virtual-key-b"]);
  assert.match(errors[0][1].message, /duplicate route key: shared-key/);
  assert.equal(poolRoutes().filter(route => route.key === "shared-key").length, 1);
  assert.equal(entryOf("shared-key").route.displayName, "A");
  assert.equal(removeKeyB(), true);
  assert.equal(entryOf("shared-key").route.displayName, "A");
  assert.equal(removeKeyA(), true);
  assert.equal(removeSecond(), true);
  assert.equal(entryOf("shared-key"), undefined);
  assert.equal(entryOf("virtual-hot"), undefined);
  assert.deepEqual(disposed, [
    "virtual-slow:Slow", "virtual-hot:First", "shared-key:B", "shared-key:A", "virtual-hot:Second",
  ]);

  // 旧实例的注销函数不会删除同 key 的新实例。
  const removeOld = registerPoolRoute(routeFor("virtual-old", "generation", "old"));
  const removeNew = registerPoolRoute(routeFor("virtual-old", "generation", "new"));
  assert.equal(entryOf("generation").route.displayName, "new");
  assert.equal(removeOld(), false);
  assert.equal(entryOf("generation").route.displayName, "new");
  assert.equal(removeNew(), true);
  assert.equal(entryOf("generation"), undefined);
});

test("in-flight A drains after hot swap, new requests use B and late A cannot reset B", { timeout: 15000 }, async t => {
  const { ctx, home, prefs, base } = await testHost(t);
  const { registerDriver } = await import("../lib/drivers/registry.js");
  const { entryOf, onPoolRoutesChanged } = await import("../lib/core/route-table.js");
  const { breakers, routePerf } = await import("../lib/core/circuit-breaker.js");
  const pool = await import("../lib/providers/pool/index.js");
  const gate = Promise.withResolvers();
  const lateFailure = Promise.withResolvers();
  const firstStarted = Promise.withResolvers();
  const secondStarted = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const mounted = Promise.withResolvers();
  const calls = [], disposed = [];
  const template = virtualDriver("http://127.0.0.1:1", new Date(Date.now() + 3600000).toISOString());
  const driver = name => ({
    ...template, displayName: name,
    create: () => ({
      ...template.create(),
      dispose: () => disposed.push(name),
      fetch: async () => {
        calls.push(name);
        if (name === "A") {
          if (calls.length === 2) {
            secondStarted.resolve();
            await lateFailure.promise;
            return new Response("rate limited", { status: 429 });
          }
          firstStarted.resolve();
          await gate.promise;
        }
        return new Response('data: {"choices":[{"delta":{"content":"reply ' + name + '"}}]}\n\ndata: [DONE]\n\n', {
          headers: { "content-type": "text/event-stream" },
        });
      },
    }),
  });
  t.after(gate.resolve);
  t.after(lateFailure.resolve);
  t.after(registerDriver(driver("A")));
  ctx.logger.info = line => { if (line.includes("积分池已挂载")) ready.resolve(); };
  ctx.logger.error = (_, error) => ready.reject(error);
  pool.apply(ctx, { readPreferences: prefs });
  await ready.promise;
  const { port, token } = JSON.parse(readFileSync(join(home, ".pool-shim.json"), "utf8"));
  const status = await (await fetch(base + "/plugins/dsh-pool/status")).json();
  const model = status.models.find(m => m.routes.includes(template.kind)).id;
  const chat = () => fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(5000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], stream: true }),
  }).then(res => res.text());
  const first = chat();
  await Promise.race([firstStarted.promise, first.then(text => assert.fail(text))]);
  const failing = chat();
  await Promise.race([secondStarted.promise, failing.then(text => assert.fail(text))]);
  t.after(onPoolRoutesChanged(() => {
    if (entryOf(template.kind)?.route.displayName === "B") mounted.resolve();
  }));
  t.after(registerDriver(driver("B")));
  await mounted.promise;
  const beforeDrain = [...disposed];
  assert.match(await chat(), /reply B/);
  const health = structuredClone(routePerf.get(template.kind));
  const cooldown = { at: Date.now(), kind: "quota", ttlMs: 60000 };
  breakers.set(template.kind, cooldown);
  lateFailure.resolve();
  await failing;
  assert.equal(breakers.get(template.kind), cooldown);
  assert.deepEqual(disposed, []);
  gate.resolve();
  assert.match(await first, /reply A/);
  await delay(0);
  assert.deepEqual(calls, ["A", "A", "B"]);
  assert.deepEqual(beforeDrain, []);
  assert.deepEqual(disposed, ["A"]);
  assert.equal(breakers.get(template.kind), cooldown);
  assert.deepEqual(routePerf.get(template.kind), health);
});
