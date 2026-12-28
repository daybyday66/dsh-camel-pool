import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, rmdirSync, realpathSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setImmediate as settle } from "node:timers/promises";
import { installGuard } from "../lib/guard.mjs";
import { registerHostDepsHook } from "../lib/host-deps.mjs";
import { treeDigest } from "../lib/identity.mjs";
import { localServer } from "../lib/virtual.mjs";
import { now, sha } from "./safety.mjs";

const [phase, tree, digest, deps] = process.argv.slice(2);
const root = dirname(process.cwd()), home = join(root, "dsh-home");
assert(process.permission && !process.permission.has("child") && !process.permission.has("worker"));
assert(!process.permission.has("fs.read", dirname(root)));
for (const dir of [deps, tree, import.meta.dirname]) assert(!process.permission.has("fs.write", dir));
for (const [k, dir] of Object.entries({ HOME: "home", USERPROFILE: "home", TEMP: "temp", TMP: "temp",
  TMPDIR: "temp", DSH_HOME: "dsh-home", APPDATA: "home/AppData/Roaming",
  LOCALAPPDATA: "home/AppData/Local", XDG_CONFIG_HOME: "home/.config" })) {
  assert.equal(realpathSync(process.env[k]), join(root, dir));
}
assert.equal(phase, process.env.DSH_ACCEPTANCE_RUN);
assert.equal(process.env.DSH_POOL_SHIM_TOKEN, "random");
assert.equal(process.env.DSH_POOL_SHIM_PORT, "0");
assert.equal(process.env.DSH_POOL_EXPIRY_REGISTRY, join(home, "expiry-registry.json"));
assert.equal(treeDigest(tree), digest);
const guard = installGuard({ failures: 0 });
registerHostDepsHook(deps);
const load = file => import(pathToFileURL(join(tree, file)));
const entry = sha(readFileSync(join(tree, "lib/index.js")));
const file = name => join(home, name);
const effects = [], errors = [], endpoints = [];
const fixture = { guard, errors, ctx: { effect(fn) { endpoints.push(fn()); } } };
const serve = async fn => guard.allow(await localServer(fixture, fn));
const adapters = new Map(), web = new Map();
function own(map, key, value) {
  assert(!map.has(key));
  map.set(key, value);
  return () => assert(map.delete(key));
}
let origin;
const ctx = {
  effect(fn) { const off = fn(); if (typeof off === "function") effects.push(off); },
  inject(keys, fn) { if (keys.includes("webServer")) fn(ctx); },
  webServer: { register({ path, kind = "exact", handler }) { return own(web, kind + path, handler); } },
  llm: { registerAdapter(ids, value) { return own(adapters, ids[0], value); } },
  emit() {},
  logger: {
    info(msg) {
      const prefix = "dsh-pool: 积分池已挂载 → ";
      if (msg.startsWith(prefix)) {
        origin = msg.slice(prefix.length);
        guard.shim(origin, true);
      }
    },
    warn(msg) { if (msg !== "dsh-pool: 七牛 暂不可用") errors.push("unexpected-warning"); },
    error() { errors.push("host-error"); },
  },
};
const clock = now + ({ matrix: 0, "legacy-audit": 0, S0: 0, S1: 10000, "S1-restart": 11000, S2: 20000, S3: 30000, "S3-restart": 31000 })[phase];
assert(Number.isSafeInteger(clock));
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
};
let rejects = 0;
process.on("unhandledRejection", () => { rejects++; });
let result;
try {
  const plugin = await load("lib/index.js");
  const usage = await load("lib/shared/usage.js");
  const pool = await load("lib/shared/pool.js");
  const args = { phase, load, plugin, usage, pool, file, ctx, serve, guard, origin: () => origin,
    adapter: () => adapters.get("dsh-pool") };
  try {
    if (phase === "matrix") {
      const { matrix } = await import("./matrix.mjs");
      const { extras } = await import("./extras.mjs");
      result = { ...await matrix(load), ...await extras(args) };
    } else if (phase === "legacy-audit") {
      const { auditLegacy } = await import("./extras.mjs");
      result = auditLegacy(args);
    } else {
      const { step } = await import("./step.mjs");
      result = await step(args);
    }
  } finally {
    for (const off of effects.reverse()) await off();
    await settle();
    usage.flushUsage();
  }
  assert.equal(adapters.size + web.size + pool.poolRoutes().length, 0);
  assert.deepEqual(errors, []);
  assert(!existsSync(file(".pool-shim.json")));
  if (phase !== "matrix" && existsSync(file("connect-auth"))) {
    assert.deepEqual(readdirSync(file("connect-auth")), []);
    rmdirSync(file("connect-auth"));
  }
  // No runtime trace or connection metadata crosses into the next process.
  for (const name of [".pool-route.log", ".pool-route.log.1"]) {
    if (existsSync(file(name))) unlinkSync(file(name));
  }
} finally {
  for (const stop of endpoints.reverse()) await stop();
  await guard.release(true);
}
await settle();
assert.equal(guard.denied + rejects, 0);
process.on("beforeExit", () => { if (guard.denied || rejects || errors.length) process.exitCode = 1; });
console.log(JSON.stringify({ phase, clock, entry, ...result, denied: guard.denied, rejects, drained: true }));
