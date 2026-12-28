// Preloaded only in disposable package workers. Never import the checkout's plugin.
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { Socket } from "node:net";
import { registerHooks } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installGuard } from "../lib/guard.mjs";

const root = realpathSync(process.env.DSH_ACCEPTANCE_PACKAGE);
const host = process.env.DSH_HOST_DEPS_DIR && realpathSync(process.env.DSH_HOST_DEPS_DIR);
const guard = installGuard({ failures: 0 });
const guardedFetch = globalThis.fetch;
const origins = new Set();
function registerOrigin(origin) {
  if (!origins.has(origin)) {
    // Only this worker's live 127.0.0.1:0 listeners can be registered.
    guard.shim(origin, true);
    origins.add(origin);
  }
}
globalThis.fetch = (resource, init) => {
  registerOrigin(new URL(resource?.url ?? resource).origin);
  return guardedFetch(resource, init);
};

// The forwarding path can call Undici directly, without global fetch.
// The existing guard still checks the live listener, host and socket options.
const guardedConnect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const { host, port } = typeof first === "object" ? first : { host: second, port: first };
  if (host === "127.0.0.1") registerOrigin("http://127.0.0.1:" + port);
  return guardedConnect.apply(this, args);
};

let foreign = 0, stubs = 0;
const local = new Set(), peers = new Set();
function inspect(url) {
  if (url.startsWith("file:")) {
    const file = realpathSync(fileURLToPath(url));
    if (file.startsWith(root + sep)) local.add(file);
    else if (host && file.startsWith(host + sep)) peers.add(file);
    else {
      foreign++;
      throw new Error("module outside package and declared peers");
    }
  } else if (url.startsWith("data:")) stubs++;
}
// A synchronous load hook above the async host resolver breaks Node 22 CJS
// modules with a null source. Inspect resolved URLs, leaving loading to Node.
// Stub resolvers short-circuit resolution, so observe those ESM-only graphs at load.
registerHooks(host ? {
  resolve(id, context, next) {
    const result = next(id, context);
    inspect(result.url);
    return result;
  },
} : {
  load(url, context, next) {
    inspect(url);
    return next(url, context);
  },
});
process.on("exit", () => {
  const localFiles = local.size, hostFiles = peers.size;
  const report = { localFiles, hostFiles, stubs, foreign, denied: guard.denied, connections: guard.connected };
  console.log("PACKAGE_PROBE " + JSON.stringify(report));
  if (!localFiles || foreign || guard.denied || (host ? !hostFiles : hostFiles)) process.exitCode = 1;
});

if (process.env.DSH_ACCEPTANCE_RUN === "exports") {
  const url = name => pathToFileURL(join(root, name)).href;
  const { installHostDeps } = await import(url("scripts/_paths.mjs"));
  installHostDeps();
  const pkg = JSON.parse(readFileSync(join(root, "package.json")));
  for (const [key, value] of Object.entries(pkg.exports)) {
    const entry = import.meta.resolve(pkg.name + key.slice(1), url("lib/index.js"));
    assert.equal(realpathSync(fileURLToPath(entry)), join(root, value.default ?? value));
    if (key === ".") {
      const plugin = await import(entry);
      assert.equal(plugin.name, pkg.name);
      assert.equal(typeof plugin.apply, "function");
      assert(plugin.Config);
    }
  }
}
