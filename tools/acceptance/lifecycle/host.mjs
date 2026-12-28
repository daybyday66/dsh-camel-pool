import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { Server } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

export async function until(test, message, ms = 5500) {
  const end = performance.now() + ms;
  while (!test()) {
    if (performance.now() > end) assert.fail(message);
    await delay(10);
  }
}

function observe(lib) {
  // This worker exits after the suite. Track plugin-owned timers independently of
  // sampler sleeps, VM timers and the transport's internal keep-alive timers.
  const timers = new Set(), servers = new Set(), sockets = new Set(), tunnels = new Set();
  const refresh = [], tails = [];
  let pending = 0;
  for (const type of ["Timeout", "Interval"]) {
    const set = globalThis["set" + type], clear = globalThis["clear" + type];
    globalThis["set" + type] = function (fn, ms, ...args) {
      const caller = new Error().stack.split("\n")[2];
      if (!caller.includes(lib)) return set(fn, ms, ...args);
      const id = set(function (...params) {
        if (type === "Timeout") timers.delete(id);
        if (type === "Interval" && ms === 600000) refresh.push(performance.now());
        return fn.apply(this, params);
      }, ms, ...args);
      timers.add(id);
      if (caller.includes("/core/forward-pipeline.js:") && ms >= 15000 && ms < 30000 && type === "Timeout") tails.push(ms);
      return id;
    };
    globalThis["clear" + type] = id => { timers.delete(id); clear(id); };
  }
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (...args) {
    if (!servers.has(this)) {
      servers.add(this);
      this.once("close", () => servers.delete(this));
      this.on("connection", socket => {
        sockets.add(socket);
        socket.once("close", () => { sockets.delete(socket); tunnels.delete(socket); });
      });
      this.on("request", (req, res) => {
        pending++;
        res.once("close", () => pending--);
      });
      // Observing CONNECT via emit avoids adding a handler that changes HTTP behavior.
      const emit = this.emit;
      this.emit = function (name, ...values) {
        if (name === "connect") tunnels.add(values[1]);
        return emit.call(this, name, ...values);
      };
    }
    return listen.apply(this, args);
  };
  return { refresh, tails, read: () => ({
    activeRequests: pending, ownedTimers: timers.size, openSockets: sockets.size,
    listeningServers: [...servers].filter(s => s.listening).length, openTunnels: tunnels.size,
  }) };
}

export async function createRig({ tree, guard, rejections }) {
  const file = name => pathToFileURL(join(tree, name)).href;
  const monitor = observe(file("lib/"));
  let callbacks = [];
  const shutdown = [], routes = new Map(), adapters = new Map(), errors = [];
  const fixture = { errors, guard, ctx: { effect(fn) { shutdown.push(fn()); } } };
  // Read-only counters in the isolated module graph. No change to the checkout.
  const probes = new Map([[file("lib/core/route-table.js"), "listeners"], [file("lib/drivers/registry.js"), "observers"]]);
  const hook = registerHooks({ load(url, context, next) {
    const result = next(url, context);
    if (!probes.has(url)) return result;
    return { ...result, source: String(result.source) + "\nexport const listenerCount = () => " + probes.get(url) + ".size;\n" };
  } });
  const plugin = await import(file("lib/index.js"));
  const table = await import(file("lib/core/route-table.js"));
  const drivers = await import(file("lib/drivers/registry.js"));
  const { virtualDriver } = await import(file("scripts/fixtures/virtual-driver.js"));
  hook.deregister();
  const { registerPoolRoute } = await import(file("lib/core/route-registry.js"));
  let origin, inFlight = 0, emitted = 0, blocked = false, attempts = 0;
  const warnings = [];
  function own(map, key, value) {
    if (map.has(key)) { errors.push("duplicate"); throw new Error("duplicate registration"); }
    map.set(key, value);
    return () => {
      if (map.get(key) !== value) errors.push("stale cleanup");
      else map.delete(key);
    };
  }
  const ctx = {
    effect(fn, label) {
      const stop = fn();
      if (typeof stop === "function") callbacks.push({ stop, label });
    },
    inject(names, fn) { if (names.includes("webServer")) fn(ctx); },
    emit(name) { if (name === "llm/adapters-updated") emitted++; },
    logger: {
      info(message) {
        const prefix = "dsh-pool: 积分池已挂载 → ";
        if (!message.startsWith(prefix)) return;
        assert(!origin);
        origin = message.slice(prefix.length);
        guard.shim(origin, true);
      },
      warn(message) {
        if (message !== "dsh-pool: 七牛 暂不可用") warnings.push(message);
      },
      error() { errors.push("host"); },
    },
    llm: { registerAdapter(ids, value) {
      assert.deepEqual(ids, ["dsh-pool"]);
      attempts++;
      if (blocked) throw Object.assign(new Error("busy"), { code: "DUPLICATE_ADAPTER" });
      return own(adapters, ids[0], value);
    } },
    webServer: { register({ path, kind = "exact", handler }) { return own(routes, kind + path, handler); } },
  };
  function snapshot() {
    const net = monitor.read();
    return { ...net, activeRequests: net.activeRequests + inFlight, adapters: adapters.size, webRoutes: routes.size,
      poolRoutes: table.poolRoutes().length, listeners: table.listenerCount() + drivers.listenerCount(),
      unhandledRejections: rejections(), errors: errors.length, denied: guard.denied };
  }
  async function read(url) {
    const handler = routes.get("exact" + url.split("?")[0]);
    assert(handler, "missing handler " + url);
    let code, body;
    inFlight++;
    try {
      await handler({ method: "GET", url, headers: { host: "127.0.0.1:1", accept: "application/json" },
        socket: { remoteAddress: "127.0.0.1" } }, {
        writeHead(status) { code = status; }, end(data) { body = data; },
      });
      assert.equal(code, 200, url);
      return JSON.parse(String(body));
    } finally { inFlight--; }
  }
  return {
    table, drivers, file, virtualDriver, registerPoolRoute, fixture, snapshot, read, warnings,
    refresh: monitor.refresh, tails: monitor.tails,
    get origin() { return origin; }, get emitted() { return emitted; }, get attempts() { return attempts; },
    async token() { return adapters.get("dsh-pool").config.resolveApiKey(); },
    mount(busy = false) {
      assert.equal(callbacks.length, 0);
      blocked = busy;
      origin = undefined;
      plugin.apply(ctx, { autoCheckin: false });
      // A stale pool lifecycle disposer must be harmless even after remount.
      const stops = callbacks;
      const lifecycle = stops.find(c => c.label === "dsh-pool: lifecycle").stop;
      return () => {
        if (stops === callbacks) {
          callbacks = [];
          for (const item of stops.reverse()) item.stop();
        } else lifecycle();
      };
    },
    async ready() {
      await until(() => origin && table.poolRoutes().length > 0, "pool failed to mount");
      assert.equal(adapters.size, 1);
      assert.equal((await read("/plugins/dsh-connect/settings")).autoCheckin, false);
      const doc = await read("/plugins/dsh-pool/status");
      assert(doc.models.length && doc.pool.routes.length);
      return doc;
    },
    async drain(baseline, timeout = 5500) {
      await delay(30);
      const stopAt = performance.now() + timeout;
      while (performance.now() < stopAt) {
        const row = snapshot();
        if (row.openSockets === baseline.openSockets && !row.activeRequests && !row.ownedTimers) break;
        await delay(20);
      }
      assert.deepEqual(snapshot(), baseline);
    },
    async close() { for (const stop of shutdown.splice(0).reverse()) await stop(); },
  };
}
