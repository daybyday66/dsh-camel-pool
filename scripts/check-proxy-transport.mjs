import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test, { after } from "node:test";
import { listen, testHost } from "./_m4-host.mjs";

const host = await testHost({ after });
const { ProxyAgent, getGlobalDispatcher, setGlobalDispatcher } = await import("undici");
const { writeRegistry } = await import("../lib/channel-registry.js");
const { registerCustomRoutes } = await import("../lib/providers/pool/custom-routes.js");
const { poolRoutes } = await import("../lib/core/route-table.js");
const { updateRouteProxy } = await import("../lib/drivers/channel-admin.js");
const { releaseRouteProxy } = await import("../lib/shared/proxy.js");

// Real HTTP sockets for both proxy wire formats. Never forward to the origin:
// a hit on that listener proves that a request escaped the configured proxy.
async function endpoint(t, name) {
  const hits = [];
  const sockets = new Set();
  let connections = 0;
  const finish = Promise.withResolvers();
  function respond(req, res) {
    const tag = new URL(req.url, "http://localhost").searchParams.get("tag");
    hits.push(tag);
    req.resume();
    if (name === "deny") return res.writeHead(407).end();
    if (tag === "stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: " + name + "\n\n");
      void finish.promise.then(() => res.end("data: tail\n\ndata: [DONE]\n\n"));
      return;
    }
    res.end(name);
  }
  const proxy = createServer(respond);
  const tunnel = createServer(respond);
  // A leaked socket cannot pass by idling out during this test.
  proxy.keepAliveTimeout = tunnel.keepAliveTimeout = 60000;
  proxy.on("connection", socket => {
    connections++;
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  proxy.on("connect", (_, socket) => {
    if (name === "deny") {
      hits.push("CONNECT");
      return socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n");
    }
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    tunnel.emit("connection", socket);
  });
  t.after(() => {
    finish.resolve();
    proxy.close();
    for (const socket of sockets) socket.destroy();
  });
  const url = await listen(proxy);
  async function drained() {
    await Promise.all([...sockets].map(socket => once(socket, "close", { signal: t.signal })));
    assert.equal(sockets.size, 0, name + " still connected");
  }
  return { url, hits, sockets, finish: finish.resolve, drained, get connections() { return connections; } };
}

function slot(id, target, proxy) {
  return { id, kind: "custom", authless: true, baseUrl: target.url, models: ["example"],
    ...(proxy && { proxyMode: "custom", proxyUrl: proxy.url }) };
}

async function mount(t, entries) {
  writeRegistry(entries);
  const releases = await registerCustomRoutes();
  t.after(() => {
    for (const off of releases) off();
    for (const { id } of entries) releaseRouteProxy(id);
    writeRegistry([]);
  });
  assert.equal(releases.length, entries.length);
  return { routes: entries.map(entry => poolRoutes().find(r => r.key === entry.id)), releases };
}

function send(route, tag, beforeSend) {
  return route.fetch(route.chatUrl() + "?tag=" + tag, {
    method: "POST", body: "{}", beforeSend, signal: AbortSignal.timeout(8000),
  });
}

test("two custom proxies and the real host dispatcher stay isolated while an old SSE drains",
  { timeout: 12000 }, async t => {
    const [target, a, b, inherited, denied] = await Promise.all(
      ["direct", "a", "b", "inherited", "deny"].map(name => endpoint(t, name)));
    const previous = getGlobalDispatcher();
    const nativeFetch = globalThis.fetch;
    const dispatcher = new ProxyAgent(inherited.url);
    setGlobalDispatcher(dispatcher);
    t.after(async () => {
      setGlobalDispatcher(previous);
      await dispatcher.destroy();
    });
    const checkHost = () => {
      assert.equal(getGlobalDispatcher(), dispatcher);
      assert.equal(globalThis.fetch, nativeFetch);
    };
    const { routes: [alpha, beta, gamma], releases } = await mount(t, [
      slot("alpha", target, a), slot("beta", target, b), slot("gamma", target),
    ]);
    const chat = async (route, tag) => (await send(route, tag, checkHost)).text();
    const switchTo = async proxy => {
      const result = await updateRouteProxy(host.settings, { id: "alpha", proxyMode: "custom", proxyUrl: proxy.url });
      assert.equal(result.status, 200);
      checkHost();
    };

    const [stream, second, third] = await Promise.all([
      send(alpha, "stream", checkHost), chat(beta, "beta"), chat(gamma, "gamma"),
    ]);
    assert.deepEqual([second, third], ["b", "inherited"]);
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let body = "";
    while (!body.includes("\n\n")) {
      const part = await reader.read();
      assert.equal(part.done, false);
      body += part.value;
    }
    assert.equal(body, "data: a\n\n");
    await switchTo(b);
    assert.equal(await chat(alpha, "moved"), "b");
    assert.ok(a.sockets.size, "old stream closed before its terminal frame");
    a.finish();
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      body += part.value;
    }
    assert.equal(body, "data: a\n\ndata: tail\n\ndata: [DONE]\n\n");
    await a.drained();

    await switchTo(denied);
    const rejection = await send(alpha, "blocked", checkHost).catch(error => {
      assert.equal(error.name, "TypeError");
      return null;
    });
    if (rejection) {
      await rejection.text();
      assert.equal(rejection.status, 407);
    }
    assert.equal(denied.hits.length, 1);
    assert.equal(await chat(beta, "beta-still-live"), "b");
    for (const off of releases) off();
    await Promise.all([b.drained(), denied.drained()]);
    checkHost();
    assert.equal(await (await fetch(target.url + "?tag=host-after-unload")).text(), "inherited");
    assert.deepEqual(a.hits, ["stream"]);
    assert.deepEqual(b.hits, ["beta", "moved", "beta-still-live"]);
    assert.deepEqual(inherited.hits, ["gamma", "host-after-unload"]);
    assert.deepEqual(target.hits, []);
    assert.equal(target.connections, 0);
    t.diagnostic("HTTP hits: " + JSON.stringify({
      a: a.hits.length, b: b.hits.length, inherited: inherited.hits.length,
      refused: denied.hits.length, direct: target.hits.length,
    }));
  });

for (const operation of ["unload", "switch"]) {
  test(operation + " retires an unsent request waiting on the dispatcher import", { timeout: 10000 }, async t => {
    const [target, old, next] = await Promise.all(["direct", "old", "next"].map(name => endpoint(t, name)));
    const { routes: [route], releases } = await mount(t, [slot("race", target, old)]);
    let sends = 0;
    const pending = send(route, "retired", () => { sends++; });
    // Stay on the same stack as route.fetch: no polling or guessing the time of the import.
    if (operation === "unload") releases[0]();
    else {
      writeRegistry([slot("race", target, next)]);
      releaseRouteProxy("race");
    }
    const first = pending.then(response => response.text(), error => error);
    const second = operation === "switch" ? send(route, "fresh").then(response => response.text()) : null;
    const [failure, result] = await Promise.all([first, second]);
    assert.equal(sends, 0, "stale request crossed beforeSend");
    assert.ok(failure instanceof Error && failure.name !== "TimeoutError");
    assert.equal(old.connections, 0, "retired proxy must not receive any new connection");
    assert.deepEqual(old.hits, []);
    assert.deepEqual(target.hits, []);
    assert.equal(result, operation === "switch" ? "next" : null);
    assert.deepEqual(next.hits, operation === "switch" ? ["fresh"] : []);
  });
}
