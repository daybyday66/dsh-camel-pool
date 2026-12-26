import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { join } from "node:path";
import test, { after } from "node:test";
import { listen, testHost, untrustedLoopbackTLS } from "./_m4-host.mjs";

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
  const finishStream = Promise.withResolvers();
  let socksRefusals = 0;
  const respond = (via, req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    traffic.push([via, path]);
    req.resume();
    if (path === "/stream") {
      res.writeHead(200, { "content-type": "text/event-stream", connection: "keep-alive" });
      res.write("data: chunk-0\n\n");
      void finishStream.promise.then(() => res.end("data: chunk-1\n\ndata: chunk-2\n\ndata: done\n\n"));
      return;
    }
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
  const httpsProxy = https.createServer(untrustedLoopbackTLS(home), (req, res) => respond("proxy", req, res));
  httpsProxy.on("connect", (_, socket) => {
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
  const socksReject = net.createServer(socket => {
    socket.on("error", () => {});
    socket.once("data", hello => {
      if (hello[0] !== 5) return socket.destroy();
      socksRefusals++;
      socket.end(Buffer.from([5, 0xff]));
    });
  });
  const origin = await listen(direct);
  const proxyUrl = await listen(proxy);
  const socksUrl = (await listen(socks)).replace("http:", "socks5:");
  const httpsProxyUrl = (await listen(httpsProxy)).replace("http://127.0.0.1", "https://localhost");
  const socksRejectUrl = (await listen(socksReject)).replace("http:", "socks5:");
  t.after(() => {
    for (const server of [direct, proxy, socks, tunnel, socksTarget, httpsProxy, socksReject]) {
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

  // 长流切换：SSE 正在读取时切换代理，旧连接必须排空而不能截断；新请求走新通道。
  assert.equal((await save("custom", proxyUrl)).status, 200);
  const stream = await alpha.fetch(origin + "/stream", { signal: AbortSignal.timeout(4000) });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let streamed = "";
  try {
    const first = await reader.read();
    assert.equal(first.done, false);
    streamed = decoder.decode(first.value, { stream: true });
    assert.deepEqual(traffic.at(-1), ["proxy", "/stream"]);
    assert.equal((await save("direct")).status, 200);
    await chat(alpha);
    assert.deepEqual(traffic.at(-1), ["direct", "/chat/completions"]);
  } finally {
    finishStream.resolve();
  }
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    streamed += decoder.decode(value, { stream: true });
  }
  assert.equal(streamed + decoder.decode(), "data: chunk-0\n\ndata: chunk-1\n\ndata: chunk-2\n\ndata: done\n\n");

  // HTTPS 代理：自签证书必须被 TLS 校验拒绝，且失败后不回落直连。
  const beforeHttps = traffic.length;
  assert.equal((await save("custom", httpsProxyUrl)).status, 200);
  const httpsError = await chat(alpha).then(() => null, error => error);
  assert.ok(httpsError, "self-signed HTTPS proxy must fail TLS verification");
  const httpsCode = String(httpsError.cause?.code ?? httpsError.code ?? httpsError.cause?.message ?? httpsError.message ?? "");
  assert.match(httpsCode, /CERT|SELF_SIGNED|VERIFY|self-signed/i);
  assert.equal(traffic.length, beforeHttps);
  assert.equal(inherited, 2);

  // SOCKS5 拒绝：握手被拒绝时直接失败，不回落直连。
  const beforeSocksReject = traffic.length;
  assert.equal((await save("custom", socksRejectUrl)).status, 200);
  await assert.rejects(chat(alpha), error => !["TimeoutError", "AbortError"].includes(error.name));
  assert.equal(socksRefusals, 1);
  assert.equal(traffic.length, beforeSocksReject);
  assert.equal(inherited, 2);

  // 删除和设置写入共用队列。失败回滚后仍能保存，同槽并发删除只成功一次。
  const authEndpoint = base + "/plugins/dsh-connect/auth";
  const removeBeta = () => rawFetch(authEndpoint, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "delete", channel: "beta" }),
  });
  // Keep deletion inside settings.update while racing a save. A failed update
  // must restore the slot before the queued save reads the registry.
  const updating = Promise.withResolvers();
  const rollback = Promise.withResolvers();
  host.settings.update = async () => {
    updating.resolve();
    await rollback.promise;
    throw new Error("test rollback");
  };
  const deleting = removeBeta();
  await Promise.race([updating.promise, deleting.then(() => assert.fail("delete did not reach settings.update"))]);
  const { updateRouteProxy } = await import("../lib/drivers/channel-admin.js");
  const queued = updateRouteProxy(host.settings, { id: "beta", proxyMode: "direct" });
  rollback.resolve();
  assert.equal((await deleting).status, 500);
  assert.equal((await queued).status, 200);
  assert.equal((await read()).routeProxies.find(row => row.id === "beta").proxyMode, "direct");
  host.settings.update = () => {};
  const removals = await Promise.all([removeBeta(), removeBeta()]);
  assert.deepEqual(removals.map(res => res.status).sort((a, b) => a - b), [200, 400]);
  const removalBodies = await Promise.all(removals.map(res => res.json()));
  assert.equal(removalBodies.find(body => body.error)?.error, "unknown-channel");
  assert.deepEqual(readRegistry().channels.map(channel => channel.id), ["alpha"]);
  await assert.rejects(chat(beta), /路由已变更/);
  assert.equal(traffic.length, beforeSocksReject);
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

  // 跨年：日分组按 UTC+8 自然日 —— 北京时间 2026-12-31 23:00 的 2 小时后已是 2027-01-01。
  const crossNow = Date.UTC(2026, 11, 31, 15, 0, 0);
  const cross = expiryCalendar([{ key: "cross", displayName: "跨年", credit: {
    remaining: 3, expiryMs: crossNow + 2 * 3600000, expiryAmount: 3, expirySource: "upstream",
  } }], crossNow);
  assert.equal(cross.days[0].date, "2027-01-01");
  assert.equal(new Date(crossNow + 2 * 3600000).toISOString().slice(0, 10), "2026-12-31");

  // 登记表优先于政策估算；政策估算只在没有登记时兜底，并标记 estimated。
  const { writeRegistryEntry, registryExpiry } = await import("../lib/shared/expiry-registry.js");
  const { resolveCreditExpiry } = await import("../lib/shared/credit-expiry.js");
  const { policyCreditExpiry } = await import("../lib/shared/credit-expiry-policy.js");
  const registeredAt = now + 11 * day;
  writeRegistryEntry("trae-registered", { expiryAt: new Date(registeredAt).toISOString(), note: "截图登记" });
  const registered = resolveCreditExpiry({ remaining: 10 }, undefined,
    registryExpiry("trae-registered"), policyCreditExpiry({ kind: "trae" }, {}, now), now);
  assert.equal(registered.expiryMs, registeredAt);
  assert.equal(registered.expirySource, "operator-registry");
  assert.equal(registered.expiryEstimated, false);
  assert.equal(registered.expiryNote, "截图登记");
  const estimated = resolveCreditExpiry({ remaining: 10 }, undefined,
    undefined, policyCreditExpiry({ kind: "trae" }, {}, now), now);
  assert.equal(estimated.expirySource, "official-policy");
  assert.equal(estimated.expiryEstimated, true);
  assert.equal(estimated.expiryMs, policyCreditExpiry({ kind: "trae" }, {}, now).expiryMs);
  const providerEstimate = resolveCreditExpiry(
    { remaining: 4, expiryEstimated: true, earliestExpiry: now + 3 * day }, undefined, undefined, undefined, now);
  assert.equal(providerEstimate.expirySource, "provider-estimate");
  assert.equal(providerEstimate.expiryEstimated, true);

  const fallback = expiryCalendar([
    { key: "registered", credit: { remaining: 10, ...registered } },
    { key: "estimate", credit: { remaining: 10, ...estimated, expiryAmount: 10 } },
    { key: "provider", credit: { remaining: 4, ...providerEstimate } },
  ], now);
  const sources = fallback.days.flatMap(d => d.items).map(row => [row.source, row.estimated]).sort();
  assert.deepEqual(sources, [["official-policy", true], ["operator-registry", false], ["provider-estimate", true]]);
  assert.equal(fallback.totals.within30d, 0);
  assert.ok(fallback.days.every(d => d.amount === 0));

  // 未知金额同日多包：缺读数的那包只展示 null，不拿整笔余额冒充，也不计汇总。
  const unknown = expiryCalendar([{ key: "unknown", displayName: "未知金额", credit: {
    remaining: 9,
    accounts: [
      { name: "known", remain: 4, endTime: now + day },
      { name: "no-read", endTime: now + day },
    ],
  } }], now);
  assert.equal(unknown.totals.within24h, 4);
  assert.equal(unknown.days[0].amount, 4);
  assert.deepEqual(unknown.days[0].items.map(row => row.amount), [4, null]);

  // 隐藏渠道：按 channelId 优先于 route.key 过滤；calendar(deps) 走 prefs().hiddenChannels。
  t.after(registerPoolRoute({
    key: "channel-route", kind: "test", channelId: "channel-id-x",
    chatUrl: () => "", token: () => "", models: () => [],
    credits: async () => ({ remaining: 2, expiryMs: now + day, expiryAmount: 2, expirySource: "upstream" }),
  }));
  assert.equal((await calendarWallets(["b"])).some(wallet => wallet.key === "b"), false);
  assert.equal((await calendarWallets(["b"])).some(wallet => wallet.key === "a"), true);
  assert.deepEqual((await calendarWallets(["a", "b"])).filter(wallet => wallet.key === "a" || wallet.key === "b"), []);
  assert.equal((await calendarWallets(["channel-id-x"])).some(wallet => wallet.key === "channel-route"), false);
  const { calendar } = await import("../lib/panel/services/calendar.js");
  const viaPrefs = hiddenChannels => calendar({ prefs: () => ({ hiddenChannels }) });
  const visible = await viaPrefs([]);
  const hidden = await viaPrefs(["channel-id-x"]);
  const hasChannel = doc => doc.days.some(d => d.items.some(row => row.route === "channel-route"));
  assert.equal(hasChannel(visible), true);
  assert.equal(hasChannel(hidden), false);
  assert.equal(visible.totals.within7d - hidden.totals.within7d, 2);
});
