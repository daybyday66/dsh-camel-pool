import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import test, { after } from "node:test";
import { listen, testHost } from "./_m4-host.mjs";

const { home, base } = await testHost({ after });
const { channelOf, readRegistry, writeRegistry } = await import("../lib/channel-registry.js");
const { probeCustomCredits, probeCustomCheckin, claimCustomCheckin } = await import("../lib/drivers/custom-credits.js");
const { hubChannels } = await import("../lib/core/panel-preferences.js");
const { probeChannel } = await import("../lib/core/channel-probes.js");
const { autoClaim, dayKeyOf, readRetryDoc, startCheckinRetry } = await import("../lib/core/checkin.js");
const { registerCustomRoutes } = await import("../lib/providers/pool/custom-routes.js");
const { poolRouteCredits, refreshPoolCredits } = await import("../lib/core/credits-service.js");
const creditsFile = join(home, "session.json");
writeFileSync(creditsFile, JSON.stringify({ token: "fixture" }));
const current = () => channelOf(readRegistry().channels[0]);
const popup = { componentType: "DAILY_REWARD_DIALOG", popupId: 1, instanceKey: "fixture" };
const balance = "/points/balance";
const pending = "/client-popups/pending";
const complete = "/client-popups/complete";
const options = { timeout: 10000 };

async function fixture(t, hold, popups = [popup]) {
  const started = Promise.withResolvers();
  const done = Promise.withResolvers();
  const hits = [];
  let amount = 10;
  const server = http.createServer(async (req, res) => {
    req.resume();
    const path = new URL(req.url, "http://localhost").pathname;
    hits.push(path);
    const data = path === balance ? { totalBalance: amount }
      : path === pending ? popups : path === complete ? { dailyRewardStatus: "GRANTED" } : [];
    if (path === hold && hits.filter(p => p === path).length === 1) {
      started.resolve();
      await done.promise;
    }
    res.writeHead(200, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ flag: true, code: 0, data }));
  });
  const origin = await listen(server);
  process.env.DSH_ASTRON_API_BASE = origin;
  const entry = { id: "alpha", kind: "custom", authless: true, baseUrl: origin, models: ["old"],
    creditsProbe: "astron", creditsFile, proxyMode: "direct" };
  writeRegistry([entry]);
  t.after(() => {
    done.resolve();
    server.close();
    server.closeAllConnections();
    writeRegistry([]);
  });
  return { entry, hits, started: started.promise, release: done.resolve, changeAmount: () => { amount = 20; } };
}

async function save(proxyMode, proxyUrl) {
  const res = await fetch(base + "/plugins/dsh-connect/settings", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ routeProxy: { id: "alpha", proxyMode, proxyUrl } }),
  });
  assert.equal(res.status, 200, await res.text());
}

test("balance cache survives display edits but not delete/recreate of the same slot", options, async t => {
  const f = await fixture(t);
  assert.equal((await probeCustomCredits(current())).credits.remaining, 10);
  f.changeAmount();
  writeRegistry([{ ...f.entry, displayName: "renamed", models: ["new"] }]);
  assert.equal((await probeCustomCredits(current())).credits.remaining, 10);
  writeRegistry([]);
  writeRegistry([f.entry]);
  assert.equal((await probeCustomCredits(current())).credits.remaining, 20);
  assert.deepEqual(f.hits, [balance, balance]);
});

test("balance single-flight cannot cross a proxy switch and switch back", options, async t => {
  const f = await fixture(t, balance);
  const first = probeCustomCredits(current());
  await f.started;
  await save("inherit");
  await save("direct");
  f.changeAmount();
  const second = probeCustomCredits(current());
  f.release();
  assert.equal((await second).credits.remaining, 20);
  assert.equal((await first).creditsUnknown, true);
  assert.equal((await probeCustomCredits(current())).credits.remaining, 20);
  assert.deepEqual(f.hits, [balance, balance]);
});

test("obsolete checkin status skips the follow-up details request", options, async t => {
  const f = await fixture(t, pending, []);
  const status = probeCustomCheckin(current());
  await f.started;
  await save("inherit");
  f.release();
  assert.equal((await status).state, "unknown");
  assert.deepEqual(f.hits, [pending]);
});

for (const hold of [pending, complete]) {
  test("changed proxy during " + hold + " prevents further claim requests and stale success", options, async t => {
    const f = await fixture(t, hold);
    const claim = claimCustomCheckin(current());
    await f.started;
    await save("inherit");
    f.release();
    assert.equal((await claim).state, "failed");
    assert.equal(f.hits.filter(path => path === complete).length, hold === pending ? 0 : 1);
    assert.equal(f.hits.filter(path => path === balance).length, 1);
  });
}

test("panel fan-out cannot follow a retired balance with a claim", options, async t => {
  const f = await fixture(t, balance);
  const row = probeChannel(current(), { base, configured: true, autoCheckin: true });
  await f.started;
  await save("inherit");
  f.release();
  const result = await row;
  assert.equal(result.credits, undefined);
  assert.equal(result.checkin, undefined);
  assert.deepEqual(f.hits, [balance]);
});

test("pool drops a retired balance even when the registry changes outside settings", options, async t => {
  const f = await fixture(t, balance);
  const releases = await registerCustomRoutes();
  t.after(() => releases.forEach(off => off()));
  const refresh = refreshPoolCredits({ only: ["alpha"] });
  await f.started;
  writeRegistry([]);
  writeRegistry([f.entry]);
  f.release();
  await refresh;
  assert.equal(poolRouteCredits("alpha"), undefined);
});

test("new auto-claim is independent, late failure cannot overwrite today's success", options, async t => {
  const f = await fixture(t, pending);
  startCheckinRetry({ effect(fn) { t.after(fn()); } }, { prefs: () => ({ autoCheckin: false }) });
  const selected = () => hubChannels({ prefs: { disabledChannels: [], hiddenChannels: [] } })[0];
  const first = autoClaim(selected(), { base });
  await f.started;
  await save("inherit");
  const second = autoClaim(selected(), { base });
  assert.notEqual(first, second);
  assert.equal((await second).state, "claimed");
  f.release();
  assert.equal((await first).state, "failed");
  assert.equal(f.hits.filter(path => path === complete).length, 1);
  assert.equal(readRetryDoc().days[dayKeyOf()].alpha.state, "done");
});

test("panel-only claims use the configured proxy for every stage and release idle sockets", options, async t => {
  const f = await fixture(t);
  const requests = [];
  const closed = [];
  const target = new URL(f.entry.baseUrl);
  const destinations = [];
  function respond(req, res) {
    req.resume();
    const parsed = new URL(req.url, target);
    const path = parsed.pathname + parsed.search;
    requests.push([req.method, path]);
    const data = path === pending ? [popup]
      : path === complete ? { dailyRewardStatus: "GRANTED" }
        : { totalBalance: requests.some(([method]) => method === "POST") ? 37 : 10 };
    res.writeHead(200, { "content-type": "application/json", connection: "keep-alive" });
    res.end(JSON.stringify({ flag: true, code: 0, data }));
  }
  // Older Undici tunnels HTTP. Undici 8 uses absolute-form HTTP requests by default.
  // Never forward to the target. Check the destination and lifetime of both wire formats.
  const tunnel = http.createServer(respond);
  const proxy = http.createServer((req, res) => {
    destinations.push(new URL(req.url).origin);
    respond(req, res);
  });
  proxy.keepAliveTimeout = tunnel.keepAliveTimeout = 30000;
  proxy.on("connection", socket => {
    closed.push(new Promise(resolve => socket.once("close", resolve)));
  });
  proxy.on("connect", (req, socket) => {
    destinations.push("http://" + req.url);
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    tunnel.emit("connection", socket);
  });
  const url = await listen(proxy);
  t.after(() => {
    proxy.close();
    proxy.closeAllConnections();
    tunnel.closeAllConnections();
  });
  await save("custom", url);
  const result = await claimCustomCheckin(current());
  assert.equal(result.state, "claimed");
  assert.equal(result.credited, 27);
  assert.deepEqual(requests.slice(0, 2).sort(), [["GET", pending], ["GET", balance]].sort());
  assert.deepEqual(requests.slice(2), [["POST", complete], ["GET", balance]]);
  assert.deepEqual(f.hits, []);
  assert.ok(destinations.length > 0);
  for (const origin of destinations) assert.equal(origin, target.origin);
  assert.ok(closed.length > 0);
  await Promise.all(closed);
});
