import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDeps } from "./_paths.mjs";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

export async function listen(server) {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

// Isolate every source of desktop credentials before importing the provider graph.
export async function testHost(t) {
  if (process.env.DSH_HOST_DEPS_DIR) installHostDeps();
  else installHostDepsStub();
  const home = mkdtempSync(join(tmpdir(), "camel-m4-"));
  for (const key of ["DSH_HOME", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) process.env[key] = home;
  delete process.env.DSH_POOL_SHIM_TOKEN;
  delete process.env.QINIU_API_KEY;
  delete process.env.ALIYUN_BAILIAN_API_KEY;
  process.env.DSH_POOL_SHIM_PORT = "0";
  const effects = [];
  const routes = new Map();
  const web = createServer((req, res) => {
    const handler = routes.get(req.url.split("?")[0]);
    if (handler) return handler(req, res);
    res.writeHead(404).end();
  });
  t.after(async () => {
    for (const fn of effects.reverse()) fn();
    web.close();
    web.closeAllConnections();
    (await import("../lib/shared/usage.js")).flushUsage();
    rmSync(home, { force: true, recursive: true, maxRetries: 3 });
  });
  const base = await listen(web);
  const ctx = {
    effect(fn) { const off = fn(); if (typeof off === "function") effects.push(off); },
    llm: { registerAdapter() { return () => {}; } },
    webServer: { register({ kind, path, handler }) {
      if (kind === "prefix") return;
      routes.set(path, handler);
      return () => routes.delete(path);
    } },
    logger: { warn() {}, error: console.error },
  };
  (await import("../lib/shared/dsh-home.js")).configureDshHome(home);
  const { writeRegistry } = await import("../lib/channel-registry.js");
  writeRegistry([]);
  const { HUB_DEFAULTS } = await import("../lib/core/panel-preferences.js");
  const { registerHubRoutes } = await import("../lib/panel/router.js");
  const settings = { update() {} };
  const prefs = () => ({ ...HUB_DEFAULTS, autoCheckin: false });
  registerHubRoutes(ctx, { prefs, settingsApi: () => settings });
  return { base, ctx, home, prefs };
}
