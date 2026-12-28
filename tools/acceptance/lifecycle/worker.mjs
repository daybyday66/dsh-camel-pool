import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { realpathSync } from "node:fs";
import { setImmediate as settle } from "node:timers/promises";
import { installGuard } from "../lib/guard.mjs";
import { registerHostDepsHook } from "../lib/host-deps.mjs";

const [suite, tree, deps] = process.argv.slice(2);
const root = dirname(process.cwd());
assert(process.permission && !process.permission.has("child") && !process.permission.has("worker"));
assert(!process.permission.has("fs.read", dirname(root)));
for (const dir of [tree, deps, import.meta.dirname]) assert(!process.permission.has("fs.write", dir));
for (const [key, dir] of Object.entries({
  HOME: "home", USERPROFILE: "home", DSH_HOME: "dsh-home", APPDATA: "home/AppData/Roaming",
  LOCALAPPDATA: "home/AppData/Local", XDG_CONFIG_HOME: "home/.config", TEMP: "temp", TMP: "temp", TMPDIR: "temp",
})) assert.equal(realpathSync(process.env[key]), join(root, dir));
assert.equal(process.env.DSH_POOL_SHIM_PORT, "0");
assert.equal(process.env.DSH_POOL_SHIM_TOKEN, "random");
assert.equal(process.env.DSH_ACCEPTANCE_RUN, suite);

const guard = installGuard({ failures: 0 });
const hook = registerHostDepsHook(deps);
let unhandledRejections = 0;
process.on("unhandledRejection", () => { unhandledRejections++; });
const context = { tree, guard, rejections: () => unhandledRejections };
let result;
try {
  if (suite === "panel") result = await (await import("./panel.mjs")).exercisePanel(context);
  else if (suite === "pool") result = await (await import("./pool.mjs")).exercisePool(context);
  else {
    assert(["soak", "preview"].includes(suite));
    result = await (await import("./soak.mjs")).soak(context, suite === "preview");
  }
} catch (error) {
  try { await guard.release(true); } catch (cleanup) { console.error(cleanup.message); }
  throw error;
}
await guard.release(true);
await settle();
assert.equal(guard.denied, 0);
assert.equal(unhandledRejections, 0);
process.on("beforeExit", () => {
  if (guard.denied || unhandledRejections) process.exitCode = 1;
});
console.log(JSON.stringify({ suite, ...result, resolved: hook.resolved(), denied: guard.denied, unhandledRejections }));
