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
  const unregister = registerDriver(virtualDriver(origin, expires));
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
  const { port, token } = JSON.parse(readFileSync(join(home, ".pool-shim.json"), "utf8"));
  const model = status.models.find(group => group.routes.includes(route.key)).id;
  const res = await fetch("http://127.0.0.1:" + port + "/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(5000),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "ping" }], stream: true }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, text);
  assert.match(text, /fixture reply/);
  assert.deepEqual(requests, [["/v1/chat/completions", "Bearer fixture-token", "virtual-lab/example-4"]]);
  unregister();
  assert.equal((await get("/plugins/dsh-pool/status")).pool.routes.length, 0);
  assert.equal((await get("/plugins/dsh-connect/calendar")).days.length, 0);
  // TODO(dsh): 补启动中注销、同 kind 热替换和 key 冲突，验证旧实例不会删除新路由。
});
