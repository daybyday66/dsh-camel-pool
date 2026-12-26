#!/usr/bin/env node
// 同一启动批次里的注册表读取、目录重列与余额扇出。仅用临时目录与本机假服务。
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDeps } from "./_paths.mjs";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

const home = process.env.DSH_HOME = fs.mkdtempSync(join(tmpdir(), "camel-cold-dedupe-"));
try {
  if (process.env.DSH_HOST_DEPS_DIR) installHostDeps();
  else installHostDepsStub();
  await checkRegistry();
  await checkListing();
  await checkProbes();
  await checkPanelBoot();
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}

async function checkRegistry() {
  const reg = await import("../lib/channel-registry.js");
  reg.initializeRegistry();
  const auth = join(home, "connect-auth");
  const { readFileSync, readdirSync } = fs;
  let reads = 0, scans = 0;
  try {
    fs.readFileSync = (path, ...args) => {
      if (path === reg.registryPath()) reads++;
      return readFileSync(path, ...args);
    };
    fs.readdirSync = (path, ...args) => {
      if (path === auth) scans++;
      return readdirSync(path, ...args);
    };
    syncBuiltinESMExports();
    for (let i = 0; i < 16; i++) assert.equal(reg.readRegistry().explicit, false);
    assert.deepEqual({ reads, scans }, { reads: 1, scans: 1 });
  } finally {
    Object.assign(fs, { readFileSync, readdirSync });
    syncBuiltinESMExports();
  }
  fs.writeFileSync(join(auth, "workbuddy8.json"), "{}");
  assert.ok(reg.readRegistry().channels.some(c => c.id === "workbuddy8"));
  reg.writeRegistry([]);
  assert.deepEqual(reg.readRegistry(), { channels: [], explicit: true });
  console.log("[cold-dedupe] PASS registry x16 -> 1 read + 1 scan, orphan & explicit write visible");
}

async function checkListing() {
  const core = await import("../lib/shared/pool.js");
  const { modelCatalog } = await import("../lib/core/model-catalog.js");
  const { emitCatalogChange } = await import("../lib/core/route-table.js");
  const id = "deepseek-v4.1-flash";
  const originalNow = Date.now;
  let now = Date.now(), calls = 0, hidden = [];
  const model = { id, rate: 0, freeUntil: now + 300 };
  const release = core.registerPoolRoute({
    key: "fixture", kind: "custom", token: () => "", chatUrl: () => "http://127.0.0.1",
    hidden: () => hidden, models: () => { calls++; return [model]; },
  });
  try {
    Date.now = () => now;
    const status = () => core.poolStatusDocument({ refresh: false });
    assert.equal(modelCatalog().free.length, 1);
    const batch = await Promise.all(Array.from({ length: 16 }, status));
    assert.ok(batch.every(doc => doc.models[0].id === id && doc.models[0].free));
    assert.equal(calls, 1);
    now += 300;
    assert.equal(modelCatalog().free.length, 0);
    hidden = [id];
    assert.equal((await status()).models.length, 0);
    hidden = [];
    assert.equal(modelCatalog({ merge: false }).groups[0].poolId, "fixture/" + id);
    assert.equal((await status()).models[0].id, id);
    emitCatalogChange({});
    await status();
    now += 1001;
    await status();
    assert.equal(calls, 7);
  } finally {
    Date.now = originalNow;
    release();
  }
  assert.equal(modelCatalog().groups.length, 0);
  console.log("[cold-dedupe] PASS picker + 16 status reads -> 1 build, expiry/hidden/view/notify/TTL/unload");
}

async function checkProbes() {
  const { createTraeAccountClient } = await import("../lib/providers/trae/index.js");
  const account = createTraeAccountClient({ checkinDevices: {} });
  let reads = 0;
  const server = createServer((req, res) => {
    reads++;
    if (reads === 1) res.writeHead(503);
    res.end(JSON.stringify({ usage_summary: { total_amount: 10, consumed_amount: 3 } }));
  });
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const accountBase = "http://127.0.0.1:" + server.address().port;
    const probe = (token = "fixture") => account.fetchCredits({ token, accountBase });
    const failed = await Promise.allSettled(Array.from({ length: 16 }, () => probe()));
    assert.ok(failed.every(result => result.status === "rejected" && /503/.test(result.reason.message)));
    assert.equal(reads, 1);
    const results = await Promise.all([probe(), probe(), probe("another")]);
    assert.ok(results.every(doc => doc.remain === 7));
    assert.equal(reads, 3);
  } finally {
    server.close();
    server.closeAllConnections();
  }
  console.log("[cold-dedupe] PASS 16 parallel probes -> 1 request, failure retry & credential isolation");
}


async function checkPanelBoot() {
  const registry = await import("../lib/channel-registry.js");
  const hub = await import("../lib/panel.js");
  registry.writeRegistry([{ kind: "trae", id: "trae", displayName: "Fixture" }]);
  fs.writeFileSync(join(home, "connect-auth", "trae.json"), "{}");
  let reads = 0, posts = 0;
  const server = createServer((req, res) => {
    if (req.method === "POST") {
      posts++;
      return res.end(JSON.stringify({ state: "already-claimed" }));
    }
    reads++;
    res.end(JSON.stringify({ status: "signed-in", account: "sample", models: [{ id: "m" }] }));
  });
  const handlers = new Map();
  try {
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const host = "127.0.0.1:" + server.address().port;
    hub.registerHubRoutes({
      effect(fn) { fn(); },
      webServer: { register({ path, kind, handler }) {
        if (kind === "exact") handlers.set(path, handler);
        return () => handlers.delete(path);
      } },
    }, { prefs: () => hub.HUB_DEFAULTS, channels: hub.hubChannels });
    async function request(path, cookie = "session=1", query = "") {
      const method = path === hub.HUB_CHECKIN_ROUTE ? "POST" : "GET";
      const req = { url: path + query, method, headers: { host, cookie } };
      let doc;
      await handlers.get(path)(req, {
        writeHead(code) { assert.equal(code, 200); },
        end(text) { doc = JSON.parse(text); },
      });
      return doc;
    }
    const routes = [hub.HUB_STATUS_ROUTE, hub.HUB_MODELS_ROUTE, hub.HUB_AUTH_ROUTE];
    const docs = await Promise.all(routes.map(path => request(path)));
    assert.ok(docs.every(doc => doc.channels[0].state === "signed-in"));
    assert.equal(docs[0].summary.signedIn, 1);
    assert.equal(docs[1].channels[0].models[0].id, "m");
    assert.equal(docs[2].channels[0].configured, true);
    await request(routes[0]);
    assert.equal(reads, 1);
    await request(routes[0], "session=2");
    assert.equal(reads, 2);
    await Promise.all(Array.from({ length: 8 }, () => request(routes[0], "session=1", "?auto=1")));
    assert.equal(posts, 1);
    await request(routes[0]);
    assert.equal(reads, 3);
    await request(hub.HUB_CHECKIN_ROUTE);
    assert.equal(posts, 2);
    await request(routes[0]);
    assert.equal(reads, 4);
  } finally {
    server.close();
    server.closeAllConnections();
  }
  console.log("[cold-dedupe] PASS status + models + auth -> 1 read, distinct session, auto claim and write invalidation");
}
