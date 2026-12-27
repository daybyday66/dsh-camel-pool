import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { register } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listen, testHost } from "./_m4-host.mjs";

// Separate module graphs: a missing package and a host with HTTP(S) only.
// Only this process's optional transport import is substituted.
const scenario = process.argv[2];
if (!scenario) {
  for (const mode of ["missing", "http-only", "broken-socks"]) {
    test("proxy capability: " + mode, () => {
      try { execFileSync(process.execPath, [fileURLToPath(import.meta.url), mode], { timeout: 15000, stdio: "pipe" }); }
      catch (error) { assert.fail(error.message + "\n" + error.stdout); }
    });
  }
} else test(scenario, { timeout: 10000 }, async t => {
  const { base } = await testHost(t);
  const { writeRegistry, readRegistry } = await import("../lib/channel-registry.js");
  const { routeFetch } = await import("../lib/shared/proxy.js");
  const { migrateRouteProxy } = await import("../lib/state/migrations.js");
  const loader = [
    "export function resolve(name, ctx, next) {",
    "  if (name !== 'undici') return next(name, ctx);",
    scenario === "missing"
      ? "  throw Object.assign(new Error('mock private host path'), {code:'ERR_MODULE_NOT_FOUND'});"
      : "  return {shortCircuit:true, url:" + JSON.stringify("data:text/javascript," + encodeURIComponent(
        "export class ProxyAgent { dispatch() {} async close() {} } " +
        "export function fetch(){throw new Error('unexpected dispatch')} " +
        (scenario === "broken-socks" ? "export class Socks5ProxyAgent { constructor(){throw new Error('mock private host path')} }" : "")
      )) + "};",
    "}",
  ].join("\n");
  register("data:text/javascript," + encodeURIComponent(loader));
  let hits = 0;
  const server = createServer((_, res) => { hits++; res.end("ok"); });
  const baseUrl = await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });
  const unsupported = { proxyMode: "custom", proxyUrl: (scenario === "missing" ? "http" : "socks5") + "://127.0.0.1:1080" };
  assert.deepEqual(migrateRouteProxy(unsupported), unsupported);
  const common = { kind: "custom", baseUrl, authless: true, models: ["m"] };
  writeRegistry([{ ...common, id: "ok", proxyMode: "direct" }, { ...common, id: "legacy", ...unsupported }]);
  const snapshot = readRegistry();
  const hub = base + "/plugins/dsh-connect/";
  const post = (path, patch) => fetch(hub + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
  });
  const settings = await (await fetch(hub + "settings?section=routeProxies")).json();
  assert.equal(settings.routeProxies.find(row => row.id === "legacy").proxyUrl, unsupported.proxyUrl);
  const expected = scenario === "missing" ? /undici/i : /socks5/i;
  for (const response of [
    await post("settings", { routeProxy: { id: "ok", ...unsupported } }),
    await post("auth", { op: "create", ...common, id: "added", ...unsupported }),
  ]) {
    const body = await response.json();
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.match(body.message, expected);
    assert.doesNotMatch(JSON.stringify(body), /mock private/);
  }
  assert.deepEqual(readRegistry(), snapshot);
  await assert.rejects(routeFetch(snapshot.channels[1], baseUrl), expected);
  assert.equal(hits, 0, "unsupported proxy must never fall back");
  assert.equal((await post("settings", { routeProxy: { id: "legacy", proxyMode: "inherit" } })).status, 200);
  for (const entry of readRegistry().channels) assert.equal(await (await routeFetch(entry, baseUrl)).text(), "ok");
  assert.equal(hits, 2, "direct and inherit remain available");
  if (scenario !== "missing") {
    const httpOnly = { id: "ok", proxyMode: "custom", proxyUrl: "http://127.0.0.1:8080" };
    assert.equal((await post("settings", { routeProxy: httpOnly })).status, 200);
  }
});
