import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { day, now, read, write, empty, policy, model, REG, USAGE, HOLD, RETRY } from "./safety.mjs";

const original = [7, 5.25, 44], upgraded = [8, 5.5, 54], final = [9, 6, 62];
const plans = {
  S0: [original, original], S1: [original, upgraded], "S1-restart": [upgraded, upgraded],
  S2: [upgraded, final], S3: [final, final], "S3-restart": [final, final],
};
const iso = ms => new Date(ms).toISOString();

function record(usage, cost, tokens, at) {
  const event = { route: "shared", at: iso(at), model };
  usage.recordUsageEvent({ ...event, ev: "served" });
  usage.recordUsageProbe({ ...event, ev: "usage", usage: { credits: cost, total_tokens: tokens } });
  usage.flushUsage();
}
function seed({ usage, file }) {
  for (let i = 0; i < 7; i++) record(usage, 0.75, i === 6 ? 8 : 6, now - 7000 + i * 1000);
  write(file(HOLD), { version: 1, holds: {
    active: { at: now - 1000, ttlMs: 120000 }, legacy: { at: now - 2000 },
    expired: { at: now - 10000, ttlMs: 5000 },
  }, dismissed: { cleared: now - 3000 } });
  write(file(RETRY), { version: 1, days: {}, pending: {
    mock: { id: "mock", kind: "trae", day, attempts: 2, nextAt: now + 25000 },
  } });
}
function totals(file) {
  const p = read(file(USAGE)).days[day].platforms.shared;
  return [p.requests, p.credits, p.tokens.total];
}
function restrictions(pool) {
  const remaining = {};
  for (const [key, end] of Object.entries({ active: now + 119000, legacy: now + 10798000, expired: 0, cleared: 0 })) {
    const release = pool.registerPoolRoute({ key, kind: "fixture", persistAccountRestriction: true,
      token: () => "", models: () => [], chatUrl: () => "" });
    try {
      remaining[key] = pool.accountRestrictedLeftMs(key);
      assert.equal(remaining[key], Math.max(0, end - Date.now()), key);
    } finally { release(); }
  }
  return remaining;
}

async function endpoints(serve) {
  const hits = { global: 0, direct: 0, custom: 0, claims: 0, unexpected: 0 };
  const endpoint = (kind, expected) => serve((req, res) => {
    const path = new URL(req.url, "http://fixture.invalid").pathname;
    if (path !== expected || req.method !== "POST") hits.unexpected++;
    hits[kind]++;
    res.writeHead(200, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify(kind === "claims" ? { state: "claimed" } : { via: kind }));
  });
  const base = await endpoint("direct", "/private-a/chat/completions");
  const proxy = await endpoint("custom", "/private-b/chat/completions");
  const inherited = await endpoint("global", "/shared/chat/completions");
  const claim = await endpoint("claims", "/mock-claim");
  process.env.DSH_PORT = new URL(claim).port;
  // The host-level fetch replacement routes only fixture addresses to the
  // fake global exit. Direct and custom dispatchers must not enter this path.
  const guarded = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input?.url ?? input);
    return guarded(url.origin === base ? inherited + url.pathname : input, init);
  };
  return { base, proxy, hits };
}

export async function step(args) {
  const { phase, load, usage, pool, file, plugin, ctx, serve, origin, adapter } = args;
  const legacy = phase === "S0" || phase === "S2";
  const [before, after] = plans[phase];
  const { readRegistry, writeRegistry } = await load("lib/channel-registry.js");
  if (legacy) {
    assert.deepEqual(read(file(REG)), empty);
    const registry = readRegistry();
    assert(registry.explicit && !registry.channels.length);
    assert(!existsSync(file("connect-auth")));
  } else {
    const input = phase === "S1" ? [policy[0]] : policy;
    assert.deepEqual(read(file(REG)), { version: 1, channels: input });
    assert.equal(read(file(USAGE)).cursor.extension, 73);
    const { migrateRouteProxy } = await load("lib/state/migrations.js");
    assert.deepEqual(readRegistry().channels.map(migrateRouteProxy), input.map(migrateRouteProxy));
  }
  if (phase === "S0") seed(args);
  assert.deepEqual(totals(file), before);
  const { base, proxy, hits } = await endpoints(serve);
  const allowed = legacy ? [policy[0]] : policy;
  const bound = allowed.map(row => ({ ...row, baseUrl: base + "/" + row.id,
    ...(row.proxyMode === "custom" ? { proxyUrl: proxy } : {}) }));
  writeRegistry(bound);
  const live = readRegistry();
  assert(live.explicit);
  assert.deepEqual(live.channels.map(c => c.id), allowed.map(c => c.id));
  const remaining = restrictions(pool);
  plugin.apply(ctx, { autoCheckin: false });
  const end = performance.now() + 6000;
  while (!origin() && performance.now() < end) await delay(10);
  assert(origin() && adapter(), "adapter or shim did not become ready");
  assert(!existsSync(file(".pool-shim.json")));
  const routes = pool.poolRoutes();
  assert.deepEqual(routes.map(r => r.key).sort(), allowed.map(c => c.id).sort());
  assert(pool.resolvePoolModelGroup(model), "old model id must still resolve");
  const health = await fetch(origin() + "/healthz");
  assert.equal((await health.json()).status, "ok");
  for (const route of routes) {
    assert(route.models().some(m => m.id === model));
    const response = await (route.fetch ?? globalThis.fetch)(route.chatUrl(), {
      method: "POST", body: "{}", signal: AbortSignal.timeout(3000),
    });
    assert.equal((await response.json()).via, allowed.find(c => c.id === route.key).proxyMode ?? "global");
  }
  assert.deepEqual(hits, { global: 1, direct: +!legacy, custom: +!legacy, claims: 0, unexpected: 0 });

  const checkin = await load(legacy ? "lib/panel.js" : "lib/core/checkin.js");
  const deps = { prefs: () => ({ autoCheckin: true }),
    channels: () => [{ id: "mock", kind: "trae", checkinPath: "/mock-claim" }] };
  for (let i = 0; i < 2; i++) await checkin.runCheckinRetrySweep(deps);
  const retry = read(file(RETRY));
  assert.equal(hits.claims, phase === "S3" ? 1 : 0);
  assert.equal(hits.unexpected, 0);
  if (phase.startsWith("S3")) {
    assert.equal(retry.days[day].mock.state, "done");
    assert.equal(retry.days[day].mock.attempts, 2);
    assert(!retry.pending.mock);
  } else {
    assert.equal(retry.pending.mock.attempts, 2);
    assert.equal(retry.pending.mock.nextAt, now + 25000);
  }
  usage.refreshUsageImports();
  assert.deepEqual(totals(file), before);
  if (phase === "S1") record(usage, 0.25, 10, Date.now());
  if (phase === "S2") record(usage, 0.50, 8, Date.now());
  usage.refreshUsageImports();
  usage.flushUsage();
  assert.deepEqual(totals(file), after);
  const cursor = read(file(USAGE)).cursor;
  if (!legacy) assert.equal(cursor.extension, 73);
  assert(Date.parse(cursor.routeLogLastAt) >= now - 1000);
  // Preserve exact logical policies. Never persist ephemeral port bindings.
  assert.deepEqual(read(file(REG)).channels, bound);
  writeRegistry(allowed);
  return { before, totals: totals(file), remaining, attempts: 2, done: !retry.pending.mock,
    hits, oldModel: true, explicit: true, routes: routes.length, cursorAt: cursor.routeLogLastAt };
}
