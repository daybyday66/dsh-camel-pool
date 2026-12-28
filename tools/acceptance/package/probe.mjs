// Preloaded only in disposable package workers. Never import the checkout's plugin.
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installGuard } from "../lib/guard.mjs";

const root = realpathSync(process.env.DSH_ACCEPTANCE_PACKAGE);
const host = process.env.DSH_HOST_DEPS_DIR && realpathSync(process.env.DSH_HOST_DEPS_DIR);
const guard = installGuard({ failures: 0 });
const guardedFetch = globalThis.fetch;
const origins = new Set();
globalThis.fetch = (resource, init) => {
  const { origin } = new URL(resource?.url ?? resource);
  if (!origins.has(origin)) {
    // Only this worker's live 127.0.0.1:0 listeners can be registered.
    guard.shim(origin, true);
    origins.add(origin);
  }
  return guardedFetch(resource, init);
};

let foreign = 0, localFiles = 0, hostFiles = 0, stubs = 0;
registerHooks({
  load(url, context, next) {
    if (url.startsWith("file:")) {
      const file = realpathSync(fileURLToPath(url));
      if (file.startsWith(root + sep)) localFiles++;
      else if (host && file.startsWith(host + sep)) hostFiles++;
      else {
        foreign++;
        throw new Error("module outside package and declared peers");
      }
    } else if (url.startsWith("data:")) stubs++;
    return next(url, context);
  },
});
process.on("exit", () => {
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
