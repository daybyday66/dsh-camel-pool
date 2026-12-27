import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { listen, testHost } from "./_m4-host.mjs";

const { base, settings } = await testHost({ after });
const { writeRegistry, readRegistry, registryPath } = await import("../lib/channel-registry.js");
const { registerCustomRoutes, refreshCustomModels } = await import("../lib/providers/pool/custom-routes.js");
const { entryOf } = await import("../lib/core/route-table.js");
const { runSerializedSettings } = await import("../lib/state/write-queue.js");

const post = (path, patch) => fetch(base + "/plugins/dsh-connect/" + path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(patch),
  signal: AbortSignal.timeout(3000),
});
const auth = (op, fields) => post("auth", { op, channel: "alpha", ...fields });
const proxy = proxyMode => post("settings", { routeProxy: { id: "alpha", proxyMode } });

for (const action of ["rename", "switch", "switch-back", "recreate", "rollback"]) {
  test("delayed model refresh vs " + action, { timeout: 9000 }, async t => {
    const requested = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const parsed = Promise.withResolvers();
    let chats = 0;
    const server = createServer(async (req, res) => {
      if (req.url === "/models") {
        requested.resolve();
        await finish.promise;
        res.end(JSON.stringify({ data: [{ id: "fresh" }] }));
      } else {
        chats++;
        res.end("ok");
      }
    });
    const baseUrl = await listen(server);
    t.after(() => {
      finish.resolve();
      server.close();
      server.closeAllConnections();
      settings.update = () => {};
    });
    const alpha = { id: "alpha", kind: "custom", baseUrl, authless: true, models: ["original"], proxyMode: "inherit" };
    const beta = { ...alpha, id: "beta", proxyMode: "direct" };
    writeRegistry([alpha, beta]);
    const other = readRegistry().channels[1];
    const releases = await registerCustomRoutes();
    t.after(() => releases.forEach(off => off()));
    const route = entryOf("alpha").route;
    const chat = async () => (await route.fetch(route.chatUrl())).text();
    // This fixture inherits Node fetch. Observe actual JSON consumption rather
    // than the server's finish event, which can precede receipt by the client.
    const json = Response.prototype.json;
    t.mock.method(Response.prototype, "json", async function () {
      const value = await json.call(this);
      if (this.url === baseUrl + "/models") setImmediate(parsed.resolve);
      return value;
    });
    const pending = refreshCustomModels("alpha", { settingsApi: settings });
    await Promise.race([requested.promise, pending.then(result => assert.fail(JSON.stringify(result)))]);
    // The model HTTP wait must not own the write queue.
    assert.equal((await auth("update", { displayName: "renamed" })).status, 200);
    if (action.startsWith("switch")) {
      assert.equal((await proxy("direct")).status, 200);
      if (action === "switch-back") assert.equal((await proxy("inherit")).status, 200);
    }
    if (action === "recreate") {
      assert.equal((await auth("delete")).status, 200);
      assert.equal((await auth("create", alpha)).status, 200);
    }
    if (action === "rollback") {
      settings.update = async () => { throw new Error("simulated save error"); };
      assert.equal((await auth("delete")).status, 500);
      assert.equal(await chat(), "ok", "failed deletion keeps the mounted slot usable");
    }
    const locked = Promise.withResolvers();
    const unlocked = Promise.withResolvers();
    const writing = runSerializedSettings(settings, async () => { locked.resolve(); await unlocked.promise; });
    await locked.promise;
    finish.resolve();
    try {
      await Promise.race([parsed.promise, pending.then(() => assert.fail("refresh bypassed the settings queue"))]);
      assert.deepEqual(readRegistry().channels.find(c => c.id === "alpha").models, ["original"]);
    } finally {
      unlocked.resolve();
    }
    await writing;
    const result = await pending;
    const latest = readRegistry().channels.find(item => item.id === "alpha");
    assert.deepEqual(readRegistry().channels.find(item => item.id === "beta"), other);
    if (action !== "recreate") assert.equal(latest.displayName, "renamed");
    if (action === "rename" || action === "rollback") {
      assert.equal(result.ok, true);
      assert.deepEqual(latest.models, ["fresh"]);
    } else {
      assert.equal(result.ok, false);
      assert.match(result.error, /变更/);
      assert.deepEqual(latest.models, ["original"]);
    }
    if (action === "recreate") {
      await assert.rejects(chat(), /路由已变更/);
      assert.equal(chats, 0);
    }
  });
}

test("failed atomic save keeps the active route and does not poison queued writes", { timeout: 7000 }, async t => {
  const entry = { kind: "custom", authless: true, baseUrl: base, models: ["old"] };
  writeRegistry([{ ...entry, id: "alpha" }, { ...entry, id: "beta" }]);
  const snapshot = readRegistry();
  const rename = fs.renameSync;
  const path = registryPath();
  const fault = t.mock.method(fs, "renameSync", (from, to) => {
    if (to === path) throw new Error("fixture: atomic replace failed");
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await proxy("direct")).status, 500);
    assert.deepEqual(readRegistry(), snapshot);
    assert.equal(readRegistry().channels[0].customRouteVersion, snapshot.channels[0].customRouteVersion);
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal((await auth("update", { channel: "beta", displayName: "kept" })).status, 200);
  assert.equal((await proxy("direct")).status, 200);
  assert.equal(readRegistry().channels[1].displayName, "kept");
});

test("late credentials cannot send or mount the deleted instance", { timeout: 7000 }, async t => {
  let hits = 0;
  const origin = createServer((req, res) => { hits++; res.end('{"data":["secret"]}'); });
  const baseUrl = await listen(origin);
  t.after(() => { origin.close(); origin.closeAllConnections(); });
  delete process.env.CUSTOM_RETIRED_API_KEY;
  const entry = { id: "retired", kind: "custom", baseUrl, models: ["original"] };
  writeRegistry([entry]);
  const gate = Promise.withResolvers();
  t.after(gate.resolve);
  const waiting = Promise.withResolvers();
  let reads = 0;
  const credentials = { async resolve() {
    if (++reads === 2) waiting.resolve();
    await gate.promise;
    return { value: "temporary-token" };
  } };
  const ctx = { get: name => name === "credentials" ? credentials : undefined };
  const mount = registerCustomRoutes({ ctx, addDisposer: off => t.after(off) });
  const refresh = refreshCustomModels(entry.id, { ctx, settingsApi: settings });
  await waiting.promise;
  writeRegistry([]);
  writeRegistry([entry]);
  gate.resolve();
  assert.deepEqual(await mount, []);
  assert.equal((await refresh).ok, false);
  assert.equal(hits, 0);
  assert.deepEqual(readRegistry().channels[0].models, ["original"]);
});
