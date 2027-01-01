/** @import { CamelPoolStatus, CamelRouteCredit } from "../../lib/shared/pool-contracts.js" */
import assert from "node:assert/strict";
import { MODEL, route } from "./host.mjs";

const boot = [{
  id: "dsh-pool-booting", name: "积分池（等待渠道就绪）", api: "openai-completions",
  provider: "dsh-pool", baseUrl: "http://127.0.0.1:1/v1", input: ["text"], reasoning: false,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128000,
  maxTokens: 32000, compat: { maxTokensField: "max_tokens" },
}];

// 断言实际响应正文，包含 JSON 序列化省略 undefined 的行为。
async function request(spec, query = "", method = "GET") {
  const req = { method, url: spec.path + query, headers: { host: "127.0.0.1" },
    socket: { remoteAddress: "127.0.0.1" } };
  let status, headers, body;
  await spec.handler(req, {
    writeHead(code, fields) { status = code; headers = fields; },
    end(text) { body = text; },
  });
  assert.equal(status, method === "GET" ? 200 : 405);
  assert.equal(headers["Content-Type"], "application/json");
  assert.equal(headers["Content-Length"], Buffer.byteLength(body));
  return JSON.parse(body);
}

/** @param {CamelPoolStatus} doc */
function checkWallet(doc) {
  const candidates = ["empty", "one", "two"];
  const order = ["one", "two", "empty"];
  const owner = doc.credits.accounts[0].route;
  assert.ok(["one", "two"].includes(owner)); // 同毫秒保留首条，跨毫秒取最新
  assert.deepEqual(doc.credits, { total: 100, accounts: [{ remain: 100, route: owner }] });
  assert.deepEqual(doc.models, [{
    id: MODEL, name: "DeepSeek-V4.1-Flash", baseName: "DeepSeek-V4.1-Flash",
    routeName: "DeepSeek-V4.1-Flash", unmerged: false, contextWindow: 64000, maxTokens: 4096,
    reasoning: false, input: ["text"], routes: candidates, channels: candidates, channelLabels: candidates,
    free: false, badges: [], attemptOrder: order,
  }]);
  const { routes, ...summary } = doc.pool;
  assert.deepEqual(summary, {
    order: "credits-first", voucherFirst: false, mergeModels: true, costFirst: false,
    supportsRouteRefresh: true, burnFirst: [], latches: {}, balance: [], broken: [],
  });
  assert.deepEqual(routes.map(r => r.key), order);
  for (const [i, { lastGoodAt, ...row }] of routes.entries()) {
    assert.equal(new Date(lastGoodAt).toISOString(), lastGoodAt);
    const key = order[i], empty = key === "empty";
    assert.deepEqual(row, {
      key, kind: "fixture", providerId: key, channelId: key, displayName: key, priority: 1,
      ...(empty ? { fallbackReason: "empty" } : { balanceOwner: owner, consumeRank: i + 1 }),
      includedInTotal: empty || owner === key, burnFirst: false, expiringToday: false,
      modelCount: 1, rawModelCount: 1, hiddenModelCount: 0, droppedModels: [], voucher: false,
      identity: { userId: empty ? "other" : "shared" }, syntheticBalance: false, remaining: empty ? 0 : 100,
      total: 120, expiryEstimated: false, creditsUnknown: false, stale: false,
    });
  }
}

export async function check({ core, provider, adapter, prefs, routes, events }) {
  const spec = routes.find(r => r.kind === "exact" && r.path === "/plugins/dsh-pool/status");
  assert.ok(spec);
  assert.deepEqual(provider.models, boot);
  assert.deepEqual(provider.getModels(), boot);
  core.unregisterPoolRoute("cold-a");
  core.unregisterPoolRoute("cold-b");
  const base = {
    status: "signed-out", provider: "dsh-pool", nickname: "积分池", patch: "ux-v100", firstUse: false, active: true,
    credits: { total: 0, accounts: [] }, models: [],
    pool: { order: "credits-first", voucherFirst: false, mergeModels: true, costFirst: false,
      supportsRouteRefresh: true, burnFirst: [], routes: [], latches: {}, balance: [], broken: [] },
    codearts: { loggedIn: false, credits: { remain: 0, total: 0, accounts: [] } },
    codeartsAuth: { loggedIn: false, mode: "none", accountCount: 0, accounts: [] },
  };
  assert.deepEqual(await request(spec), base);
  assert.deepEqual(await request(spec, "", "POST"), { error: "method not allowed" });
  let failure = false;
  const reads = [];
  events.length = 0;
  const releases = ["empty", "one", "two"].map(key => core.registerPoolRoute(route(key, async () => {
    reads.push(key);
    if (failure && key === "one") throw new Error("temporary");
    if (failure && key === "two") return { status: "signed-in", creditsUnknown: true };
    if (failure) return { status: "signed-in", error: "unavailable", credits: { remaining: 0 } };
    return { status: "signed-in", identity: { userId: key === "empty" ? "other" : "shared" },
      credits: { remaining: key === "empty" ? 0 : 100, total: 120, accounts: key === "empty" ? [] : [{ remain: 100 }] } };
  })));
  try {
    assert.deepEqual(events, Array(3).fill("llm/adapters-updated"));
    const models = provider.getModels();
    assert.deepEqual(models.map(m => m.id), [MODEL]);
    assert.equal(models[0].provider, "dsh-pool");
    assert.match(models[0].baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    assert.notEqual(models[0].baseUrl, boot[0].baseUrl);
    assert.deepEqual(await adapter.listModels("dsh-pool"), models);
    const doc = await request(spec, "?refresh=1");
    assert.deepEqual(doc, { ...base, status: "signed-in", models: doc.models, pool: doc.pool, credits: doc.credits });
    checkWallet(doc);
    assert.deepEqual(reads.sort(), ["empty", "one", "two"]);
    assert.deepEqual(core.creditBalanceReport(), []);
    assert.deepEqual(doc.models[0].attemptOrder, core.orderedRoutesFor(MODEL, { mutate: false }).map(x => x.routeKey));
    prefs.poolEnabled = false;
    assert.deepEqual(await adapter.listModels("dsh-pool"), []);
    assert.deepEqual(provider.getModels(), boot);
    assert.equal((await request(spec)).active, false);
    assert.equal(reads.length, 3);
    prefs.poolEnabled = true;
    assert.deepEqual(provider.getModels(), models);
    const targeted = await request(spec, "?refresh=1&route=two");
    assert.deepEqual(reads.slice(3), ["two"]);
    assert.equal(targeted.pool.routes.length, 3);
    assert.equal(targeted.codearts, undefined);
    await request(spec, "?refresh=1&route=unknown");
    assert.equal(reads.length, 4, "unknown key must not trigger a full refresh");
    core.noteRouteFailure("one", "capacity");
    const cooled = await request(spec);
    assert.deepEqual(cooled.models[0].attemptOrder, ["two", "empty"]);
    assert.equal(cooled.pool.broken[0].key, "one");
    assert.equal(cooled.pool.broken[0].kind, "capacity");
    assert.ok(Number.isFinite(cooled.pool.broken[0].at) && cooled.pool.broken[0].leftMs > 0);
    core.clearBreakers();
    failure = true;
    const degraded = await request(spec, "?refresh=1");
    assert.deepEqual(degraded.credits, { total: 0, accounts: [] });
    const rows = Object.fromEntries(degraded.pool.routes.map(r => [r.key, r]));
    assert.equal(rows.one.remaining, 100);
    assert.equal(rows.one.lastGoodAt, doc.pool.routes[0].lastGoodAt);
    /** @type {CamelRouteCredit} */
    const cached = core.poolRouteCredits("one");
    assert.ok(Number.isFinite(cached.at) && cached.at >= cached.lastGoodAt);
    assert.equal(new Date(cached.lastGoodAt).toISOString(), rows.one.lastGoodAt);
    assert.equal(cached.remaining, rows.one.remaining);
    assert.equal(cached.stale, true);
    assert.equal(rows.one.error, "temporary");
    assert.equal(rows.one.stale, true);
    assert.equal(rows.two.creditsUnknown, true);
    assert.ok(!Object.hasOwn(rows.two, "remaining"));
    assert.equal(rows.empty.error, "unavailable");
    assert.equal(rows.empty.remaining, 0);
    for (const [key, reason] of [["one", "stale"], ["two", "unknown"], ["empty", "error"]]) {
      assert.equal(rows[key].fallbackReason, reason);
      assert.equal(rows[key].includedInTotal, false);
      assert.ok(!Object.hasOwn(rows[key], "consumeRank"));
    }
  } finally {
    for (const release of releases) release();
  }
  assert.deepEqual(provider.getModels(), boot);
  assert.deepEqual(events, Array(6).fill("llm/adapters-updated"));
  console.log("[batch1] boot -> ready -> disabled -> ready -> unloaded: PASS");
  console.log("[batch1] GET /plugins/dsh-pool/status ux-v75: PASS (empty, shared, fallback, cooling, stale, unknown, error)");
}
