// Real loopback proxy and WorkBuddy parser, synthetic catalogs, no external I/O.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";
import { shimFreeCheck } from "../lib/shared/free-guard.js";
import { modelPricing } from "../lib/shared/model-pricing.js";

const home = mkdtempSync(join(tmpdir(), "camel-free-"));
Object.assign(process.env, {
  DSH_HOME: home, DSH_POOL_SHIM_PORT: "0", DSH_POOL_SHIM_TOKEN: "offline-test",
  DSH_POOL_BURN_FIRST_DISABLE: "1", DSH_POOL_EXPIRY_REGISTRY_DISABLE: "1",
});
installHostDepsStub({ force: true });
const id = "hy4.1-flash";
const now = Date.now();
const iso = ms => new Date(now + ms).toISOString();
function campaign(factor, priority, promoId, start = -60000, end = 60000) {
  return { enabled: true, modelIds: [id], promoId, priority,
    schedule: { validFrom: iso(start), validUntil: iso(end) },
    badge: { label: promoId }, discount: { displayMode: "replace", factor } };
}

function pricing(wb) {
  const original = Date.now;
  Date.now = () => now;
  try {
    let current;
    const catalog = { current: () => current ? [current] : [] };
    const adapter = wb.createWorkBuddyAdapter({ catalog, shim: { baseUrl: () => "http://127.0.0.1:1" } });
    function price(credits, offers) {
      const [model] = wb.parseModelCatalog({
        agents: [{ name: "cli", models: [id] }],
        models: [{ id, credits, maxInputTokens: 64000, maxOutputTokens: 4096 }],
        modelPromotions: offers,
      }, true);
      current = wb.modelWithCurrentPromotion(model, now);
      const [result] = adapter.models();
      assert.equal(result.free, modelPricing(result, now).free);
      return result;
    }
    const windows = [[-40, -5], [-40, 0], [-40, 100], [0, 100], [10, 100]];
    const inputs = [];
    for (const factor of [0, 0.1, 0.5, 1]) for (const priority of [1, 2]) {
      for (const [start, end] of windows) inputs.push({ factor, priority, start, end });
    }
    let count = 0;
    for (const base of [1, 0.01]) for (const a of inputs) for (const b of inputs) {
      const live = x => x.start <= 0 && x.end > 0;
      // "a" wins a tie even though the source lists "b" first.
      const winner = live(a) && (!live(b) || a.priority >= b.priority) ? a : live(b) ? b : null;
      const result = price("x" + base, [
        campaign(b.factor, b.priority, "b", b.start, b.end),
        campaign(a.factor, a.priority, "a", a.start, a.end),
      ]);
      assert.equal(result.free, winner?.factor === 0, JSON.stringify({ a, b, base }));
      count++;
    }
    const tiny = price("x0.01", [campaign(0.1, 1, "tiny")]);
    assert.equal(current.billing.credits, "x0.00");
    assert.equal(tiny.rate, 0.001);
    assert.equal(tiny.free, false);
    for (const rate of [undefined, null, "", "0", "0.0", "x0.00", "0.5", false, -1, NaN, Infinity]) {
      assert.equal(modelPricing({ rate, free: true, freeUntil: now + 1 }, now).free, false);
      assert.equal(price("x1.00", [campaign(rate, 10, "a"), campaign(0, 5, "b")]).free, false);
    }
    assert.equal(price("x0.00 credits", []).free, true);
    const noBadge = campaign(1, 10, "paid");
    delete noBadge.badge;
    assert.equal(price("x1.00", [noBadge, campaign(0, 5, "free")]).free, false);
    delete noBadge.discount;
    assert.equal(price("x1.00", [noBadge, campaign(0, 5, "free")]).free, false);
    for (const invalid of [null, undefined, -1, "x-1", "x0.01 error", "x1e-500", false]) {
      assert.equal(price(invalid, [campaign(0, 1, "zero")]).free, false);
    }
    assert.equal(modelPricing({ rate: Number.MIN_VALUE, promotions: [{ factor: 0.1 }] }).free, false);
    assert.equal(modelPricing({ rate: 1, promotions: [{ enabled: false, factor: 0 }] }).free, false);
    assert.equal(price("x1.00", [campaign(0, 1, "a"), campaign(1, 1, "a")]).free, false);
    assert.equal(modelPricing({ rate: 0, freeUntil: now }, now).free, false);
    assert.equal(modelPricing({ rate: 0, freeFrom: now + 1 }, now).free, false);
    assert.equal(modelPricing({ rate: 0.5, freeUntil: now + 1 }, now).free, false);
    console.log("[free-auto] " + count + " promotion combinations, raw prices, invalid values: PASS");
  } finally { Date.now = original; }
}

async function loopback(pool, core, proxy) {
  const adapter = pool.createPoolAdapter({ proxy, readPreferences: () => ({ poolEnabled: true }) });
  const models = () => adapter.options.profiles().get("dsh-pool").piProvider.getModels();
  const calls = [];
  const releases = [];
  const headers = { authorization: "Bearer " + proxy.token(), "content-type": "application/json" };
  const request = async (path, body) => fetch(proxy.baseUrl() + path, {
    headers, ...(body && { method: "POST", body: JSON.stringify(body) }), signal: AbortSignal.timeout(5000),
  });
  const chat = () => request("/v1/chat/completions", {
    model: "free-auto", stream: true, messages: [{ role: "user", content: "fixture" }],
  });
  function mount(key, list, extra = {}) {
    const release = core.registerPoolRoute({
      key, kind: "workbuddy", models: () => list,
      token: async () => "", chatUrl: () => "http://127.0.0.1:1",
      fetch(_url, init) {
        calls.push([key, JSON.parse(init.body).model]);
        return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } });
      },
      ...extra,
    });
    releases.push(release);
    return release;
  }
  const original = Date.now;
  try {
    const unknown = "outside-catalog-only";
    const clearFree = mount("only", [{ id: unknown, rate: 0 }]);
    let reads = 0;
    const countCatalog = mount("count", [], { models() { reads++; return new Set([{ id: unknown, rate: 0 }]); } });
    const before = reads;
    assert.deepEqual(models().map(m => m.id), ["free-auto"]);
    assert.equal(reads - before, 1, "one catalog read for both regular and free models");
    countCatalog();
    const clearCustom = mount("custom", [{ id: "free-auto" }], { kind: "custom", allowUncuratedModels: true });
    const listed = models().filter(m => m.id === "free-auto");
    assert.equal(listed.length, 1);
    assert.notEqual(listed[0].name, "free-auto");
    const apiList = await (await request("/v1/models")).json();
    assert.equal(apiList.data.filter(m => m.id === "free-auto").length, 1);
    const ok = await chat();
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /\[DONE\]/);
    assert.deepEqual(calls.splice(0), [["only", unknown]]);
    clearFree();
    clearCustom();
    mount("paid", [{ id, rate: 0.001, free: true }]);
    mount("voucher", [{ id, rate: 0 }], { voucher: true });
    mount("hidden", [{ id, rate: 0 }], { hidden: () => [id] });
    mount("missing", [{ id, free: true }]);
    assert.equal((await chat()).status, 402);
    assert.deepEqual(calls, []);
    let clock = now;
    Date.now = () => clock;
    const expire = mount("expiring", [{ id, rate: 0, freeUntil: now + 10 }], {
      maxInflight: 1, token: async () => { clock += 10; return ""; },
    });
    const expired = await chat();
    assert.equal(expired.status, 402);
    assert.equal((await expired.json()).error.type, "pool_exhausted");
    assert.equal(clock, now + 10, "expiry occurred during auth");
    assert.equal(core.inflightCountOf("expiring"), 0);
    assert.deepEqual(calls, []);
    expire();
    let retry;
    const releaseShim = mount("shim", [{ id, rate: 0, freeUntil: clock + 20 }], {
      freeShim: true,
      async fetch(_url, init) {
        retry = shimFreeCheck(init);
        retry();
        await Promise.resolve();
        clock += 20;
        retry(); // expiry during credential refresh, before second send
        assert.fail("paid retry");
      },
    });
    assert.equal((await chat()).status, 402);
    assert.throws(retry, /ended/);
    assert.deepEqual(calls, []);
    releaseShim();
    const duplicate = mount("duplicate", [{ id, rate: 0 }, { id, rate: 1 }]);
    assert.equal((await chat()).status, 402);
    assert.deepEqual(calls, []);
    duplicate();
    const repriced = { id, rate: 0 };
    mount("changed", [repriced], { token: async () => { repriced.rate = 1; return ""; } });
    mount("reserve", [{ id, rate: 0 }]);
    const backup = await chat();
    assert.equal(backup.status, 200);
    await backup.text();
    assert.equal(repriced.rate, 1);
    assert.deepEqual(calls, [["reserve", id]]);
    console.log("[free-auto] catalog, deduplication, pre-send expiry, repricing, no paid fallback: PASS");
  } finally {
    Date.now = original;
    for (const release of releases) release();
  }
}

let proxy;
try {
  const { qiniuRoute } = await import("../lib/providers/pool/routes-builtin.js");
  process.env.QINIU_FREE_MODELS = "unpriced,qiniu/conatus-free";
  const [unknown, expired] = qiniuRoute(async () => "").models();
  assert.equal(modelPricing(unknown).free, false);
  assert.equal(modelPricing(expired, Date.parse("2026-12-01")).free, false);
  delete process.env.QINIU_FREE_MODELS;
  pricing(await import("../lib/providers/workbuddy/index.js"));
  const pool = await import("../lib/providers/pool/index.js");
  const core = await import("../lib/shared/pool.js");
  proxy = pool.createPoolProxy({ readPreferences: () => ({ poolEnabled: true }) });
  await proxy.ready;
  await loopback(pool, core, proxy);
  const { checkWorkBuddyPricing } = await import("./check-workbuddy-pricing.mjs");
  await checkWorkBuddyPricing(await import("../lib/providers/workbuddy/index.js"), core, proxy);
  (await import("../lib/shared/usage.js")).flushUsage();
} finally {
  proxy?.close();
  rmSync(home, { recursive: true, force: true });
}
