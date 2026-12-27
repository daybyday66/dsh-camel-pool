#!/usr/bin/env node
// node scripts/check-batch1.mjs — 独立运行，所有模块只在临时 DSH_HOME 下加载。
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

const tmpRoot = realpathSync(tmpdir());
const home = mkdtempSync(join(tmpRoot, "camel-batch1-"));
Object.assign(process.env, {
  DSH_HOME: home, DSH_POOL_SHIM_TOKEN: "", DSH_POOL_SHIM_PORT: "0", DSH_POOL_BURN_FIRST_DISABLE: "1",
  DSH_POOL_EXPIRY_REGISTRY: "", DSH_POOL_EXPIRY_REGISTRY_DISABLE: "0",
});
installHostDepsStub();
const entry = new URL("../lib/providers/pool/index.js", import.meta.url).href;
const proxy = new URL("../lib/providers/pool/proxy.js", import.meta.url).href;
const fixture = new URL("./batch1/host.mjs", import.meta.url).href;
const hostDeps = new Set([
  "@earendil-works/pi-ai", "@deepseek-ai/dsh-llm-pi-ai", "@deepseek-ai/dsh-atomic-write",
]);
const optional = new URL("../lib/providers/optional.js", import.meta.url).href;
const poolDeps = new Set(["./routes-builtin.js", "./custom-routes.js"]);
const optionalDeps = new Set([
  "./codearts/index.js", "./doubao/index.js", "./dumate/index.js", "./xiaohuanxiong/index.js", "./lingxi/index.js",
]);
registerHooks({
  resolve(id, ctx, next) {
    if (hostDeps.has(id) || (ctx.parentURL === proxy && id === "node:http") || (ctx.parentURL === entry && poolDeps.has(id)) ||
        (ctx.parentURL === optional && optionalDeps.has(id))) {
      return { url: fixture, shortCircuit: true };
    }
    return next(id, ctx);
  },
});

const dispose = [];
function unload() {
  while (dispose.length) dispose.pop()?.();
}
try {
  const pool = await import(entry);
  const core = await import("../lib/shared/pool.js");
  const registry = await import("../lib/channel-registry.js");
  assert.equal(registry.resolveDshHome(), home);
  // 显式空表，禁止按本机默认渠道自动发现。
  registry.writeRegistry([]);
  const prefs = { poolEnabled: true };
  const routes = [], events = [];
  const mounted = new Set();
  let adapterReleases = 0;
  const ready = Promise.withResolvers();
  const ctx = {
    effect(fn) { dispose.push(fn()); },
    inject(_deps, fn) { fn(ctx); },
    emit(name) { events.push(name); },
    logger: { error(message, error) { ready.reject(error ?? new Error(message)); } },
    llm: { registerAdapter(ids, adapter) {
      ready.resolve({ ids, adapter });
      return () => { adapterReleases++; };
    } },
    webServer: { register(spec) {
      routes.push(spec);
      mounted.add(spec);
      return () => mounted.delete(spec);
    } },
  };
  pool.apply(ctx, { readPreferences: () => prefs });
  assert.equal(events.length, 0, "adapter registration must precede route discovery");
  const timeout = setTimeout(() => ready.reject(new Error("adapter timeout")), 5000);
  const { ids, adapter } = await ready.promise.finally(() => clearTimeout(timeout));
  assert.deepEqual(ids, ["dsh-pool"]);
  const first = await adapter.listModels("dsh-pool");
  assert.deepEqual(first.map(m => m.id), ["dsh-pool-booting"]);
  const provider = adapter.options.profiles().get("dsh-pool").piProvider;
  const env = { home, ctx, routes, events, prefs, adapter, provider, pool, core, registry };
  for (const name of ["status", "cleaning", "stream", "client", "contracts"]) {
    const { check } = await import("./batch1/" + name + ".mjs");
    await check(env);
  }
  const { loopbackServer } = await import(fixture);
  assert.equal(mounted.size, routes.length);
  assert.ok(loopbackServer.listening);
  unload();
  assert.equal(mounted.size, 0);
  assert.equal(adapterReleases, 1);
  assert.equal(loopbackServer.listening, false);
  assert.deepEqual(core.poolRoutes(), []);
  const before = events.length;
  core.notifyPoolRoutesChanged();
  assert.equal(events.length, before, "listener survived unload");
  console.log("[batch1] adapter, web routes, loopback server and listener teardown: PASS");
} finally {
  try {
    unload();
  } finally {
    assert.equal(dirname(home), tmpRoot);
    assert.equal(realpathSync(home), home);
    rmSync(home, { recursive: true, maxRetries: 3 });
  }
}
console.log("[batch1] PASS (isolated host, loopback only)");
