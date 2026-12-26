import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import test, { after } from "node:test";
import { listen, testHost } from "./_m4-host.mjs";

const host = await testHost({ after });

test("custom route proxy: migration, settings, live transport and isolated probes", { timeout: 20000 }, async t => {
  const { base, home } = host;
  const { migrateRouteProxy } = await import("../lib/state/migrations.js");
  const { writeRegistry, readRegistry, channelOf } = await import("../lib/channel-registry.js");
  const { registerCustomRoutes, refreshCustomModels } = await import("../lib/providers/pool/custom-routes.js");
  const { poolRoutes } = await import("../lib/core/route-table.js");
  const { probeCustomCheckin } = await import("../lib/drivers/custom-credits.js");
  assert.deepEqual(migrateRouteProxy({}), { proxyMode: "inherit" });
  for (const proxyUrl of ["https://localhost:8443/", "http://localhost", "socks5://[::1]:1080"]) {
    const fields = migrateRouteProxy({ proxyMode: "custom", proxyUrl });
    assert.deepEqual(migrateRouteProxy(fields), fields);
  }
  const traffic = [];
  const respond = (via, req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    traffic.push([via, path]);
    req.resume();
    const data = path.endsWith("/models") ? [{ id: "next" }] : path.endsWith("/balance") ? { totalBalance: 29 } : [];
    res.writeHead(200, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ flag: true, code: 0, data }));
  };
  const direct = http.createServer((req, res) => respond("direct", req, res));
  const tunnel = http.createServer((req, res) => respond("proxy", req, res));
  const proxy = http.createServer((req, res) => respond("proxy", req, res));
  proxy.on("connect", (_, socket) => {
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    tunnel.emit("connection", socket);
  });
  const socksTarget = http.createServer((req, res) => respond("socks", req, res));
  const socks = net.createServer(socket => {
    socket.on("error", () => {});
    socket.once("data", hello => {
      if (hello[0] !== 5) return socket.destroy();
      socket.write(Buffer.from([5, 0]));
      socket.once("data", request => {
        if (request[0] !== 5 || request[1] !== 1) return socket.destroy();
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        socksTarget.emit("connection", socket);
      });
    });
  });
  const origin = await listen(direct);
  const proxyUrl = await listen(proxy);
  const socksUrl = (await listen(socks)).replace("http:", "socks5:");
  t.after(() => {
    for (const server of [direct, proxy, socks, tunnel, socksTarget]) {
      server.close();
      server.closeAllConnections?.();
    }
  });
  process.env.DSH_ASTRON_API_BASE = origin;
  const creditsFile = join(home, "session.json");
  writeFileSync(creditsFile, JSON.stringify({ token: "fixture" }));
  const common = { kind: "custom", baseUrl: origin, models: ["old"], authless: true };
  writeRegistry([{ ...common, id: "alpha", creditsProbe: "astron", creditsFile }, { ...common, id: "beta" }]);
  const releases = await registerCustomRoutes();
  t.after(() => releases.forEach(off => off()));
  const [alpha, beta] = poolRoutes();
  const rawFetch = globalThis.fetch;
  let inherited = 0;
  const inheritedFetch = (...args) => { inherited++; return rawFetch(...args); };
  globalThis.fetch = inheritedFetch;
  t.after(() => { globalThis.fetch = rawFetch; });
  const endpoint = base + "/plugins/dsh-connect/settings";
  const save = (proxyMode, url) => rawFetch(endpoint, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ routeProxy: { id: "alpha", proxyMode, proxyUrl: url } }),
  });
  const read = async () => (await rawFetch(endpoint + "?section=routeProxies")).json();
  assert.deepEqual((await read()).routeProxies.map(row => row.proxyMode), ["inherit", "inherit"]);
  for (const bad of ["file:///tmp", "https://user:pass@host", "socks5://localhost", "http://host:99999", "http://a/b"]) {
    assert.equal((await save("custom", bad)).status, 400);
  }
  assert.equal((await save("unknown")).status, 400);
  assert.equal((await save("custom", proxyUrl)).status, 200);
  assert.equal((await read()).routeProxies[0].proxyUrl, proxyUrl);
  const chat = async route => (await route.fetch(route.chatUrl(), {
    method: "POST", body: "{}", signal: AbortSignal.timeout(4000),
  })).json();
  await chat(alpha);
  assert.equal((await refreshCustomModels("alpha")).ok, true);
  assert.equal((await alpha.credits()).credits.remaining, 29);
  const checkin = await probeCustomCheckin(channelOf(readRegistry().channels[0]));
  assert.equal(checkin.state, "unsupported");
  assert.deepEqual(traffic, ["/chat/completions", "/models", "/points/balance", "/client-popups/pending", "/points/details"]
    .map(path => ["proxy", path]));
  assert.equal(inherited, 0);
  assert.equal((await save("custom", socksUrl)).status, 200);
  await chat(alpha);
  assert.equal(traffic.at(-1)[0], "socks");
  assert.equal((await save("direct")).status, 200);
  await chat(alpha);
  assert.equal(traffic.at(-1)[0], "direct");
  assert.equal(inherited, 0);
  await chat(beta);
  assert.equal(inherited, 1);
  assert.equal((await save("inherit")).status, 200);
  await chat(alpha);
  assert.equal(inherited, 2);
  assert.equal((await read()).routeProxies[0].proxyUrl, undefined);
  assert.deepEqual(readRegistry().channels[0].models, ["next"]);
  assert.equal(globalThis.fetch, inheritedFetch);
  assert.equal((await save("custom", "http://127.0.0.1:1")).status, 200);
  await assert.rejects(chat(alpha));
  assert.equal(inherited, 2);
  assert.equal(traffic.length, 9);
  // TODO(dsh): 补 HTTPS 代理证书校验、SOCKS5 拒绝、长流切换和并发删除槽位的边界回归。
});

test("expiry calendar: UTC+8 groups, cumulative windows, wallet deduplication and synthetic exclusion", async t => {
  const { calendarWallets } = await import("../lib/core/credits-service.js");
  const { registerPoolRoute } = await import("../lib/core/route-registry.js");
  const { expiryCalendar } = await import("../lib/panel/services/calendar.js");
  const { qiniuRoute } = await import("../lib/drivers/qiniu.js");
  const now = Date.now();
  const day = 86400000;
  const credit = {
    identity: { walletId: "shared" }, remaining: 100,
    packages: [1, 7, 30, 45, -1].map(n => ({ name: "pack-" + n, amount: Math.abs(n), expiresAt: now + day * n })),
  };
  const mount = (key, data) => t.after(registerPoolRoute({
    key, kind: "test", chatUrl: () => "", token: () => "", models: () => [], credits: async () => data,
  }));
  mount("a", credit);
  mount("b", credit);
  mount("plan", { remaining: 500, earliestExpiry: now + day });
  t.after(registerPoolRoute(qiniuRoute(async () => "fixture")));
  const { days, totals } = expiryCalendar(await calendarWallets(), now);
  assert.deepEqual(totals, { within24h: 1, within7d: 8, within30d: 38 });
  assert.equal(days.length, 4);
  assert.equal(days[0].date, new Date(now + day + 8 * 3600000).toISOString().slice(0, 10));
  assert.equal(days[0].amount, 1);
  assert.equal(days[0].items.find(row => row.route === "plan").amount, null);
  assert.deepEqual(days.flatMap(d => d.items.map(r => r.tier)), ["24h", "24h", "7d", "30d", "later"]);
  const overlap = expiryCalendar([{ key: "daily", credit: {
    remaining: 20, expiryMs: now + day, expiryAmount: 5, accounts: [{ remain: 20, endTime: now + 2 * day }],
  } }], now);
  assert.equal(overlap.totals.within7d, 20);
  assert.equal(overlap.days[1].amount, 15);
  // TODO(dsh): 补跨年、登记表与估算政策回退、未知金额同日多包和隐藏渠道组合用例。
});
