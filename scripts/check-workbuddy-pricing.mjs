// Run by check-free-auto with its isolated DSH_HOME, stubbed host and real HTTP proxy.
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import "./check-workbuddy-cap.mjs";

export async function checkWorkBuddyPricing(wb, core, proxy) {
  const hy = "hy4.1-flash", ds = "deepseek-v4.1-flash", glm = "glm-5.3-flash";
  const ids = [hy, ds, glm];
  const source = ids.flatMap((id, i) => [id, id + "-paid"].map(key => ({
    id: key, credits: key === hy ? "x0.00 credits" : ["x0.03", "x0.11", "x0.08"][i],
    maxInputTokens: 64000, maxOutputTokens: 4096,
  })));
  const start = Date.parse("2029-01-01T08:00:00+08:00");
  const end = start + 3600000;
  const offer = {
    enabled: true, priority: 200, kind: "discount", modelIds: ids, id: "holiday",
    schedule: { validFrom: new Date(start).toISOString(), validUntil: new Date(end).toISOString(), timezone: "Asia/Shanghai" },
    discount: { factor: 0, displayMode: "replace", discountedCredits: "0x" },
    badge: { label: "限时免费", display: "activeOnly" },
  };
  const parse = (offers = [offer]) => wb.parseModelCatalog({
    agents: [{ name: "cli", models: source.map(m => m.id) }], models: source, modelPromotions: offers,
  }, false, new Map(source.map(m => [m.id, ["badge:限时免费:green"]])));
  const original = Date.now;
  let clock = start;
  Date.now = () => clock;
  const catalog = new wb.WorkBuddyCatalog(parse());
  const ad = wb.createWorkBuddyAdapter({ catalog, shim: { baseUrl: () => "http://127.0.0.1:1" } });
  const price = id => ad.models().find(m => m.id === id);
  const free = () => ad.models().filter(m => m.free).map(m => m.id);
  const store = wb.WorkBuddyCredentialStore.prototype;
  const client = wb.WorkBuddyUpstreamClient.prototype;
  const previousStore = { current: store.current, resolve: store.resolve };
  const previousClient = { fetchModels: client.fetchModels, chatStream: client.chatStream, fetchCredits: client.fetchCredits };
  const disposers = [];
  const errors = [];
  const ctx = {
    llm: { registerAdapter: () => () => {} }, effect: mount => disposers.push(mount()),
    logger: { error: (...args) => errors.push(args) },
  };
  const dispose = () => { for (const cb of disposers.splice(0).reverse()) cb(); };
  try {
    clock = start - 1;
    assert.deepEqual(free(), []);
    assert.equal(price(ds).rate, 0.11);
    assert.equal(catalog.nextBoundary(), start);
    clock = start;
    assert.deepEqual(free(), ids);
    assert.deepEqual(price(ds).badges, ["限时免费"]);
    assert.equal(price(ds).freeUntil, end);
    assert.deepEqual(price(ds + "-paid").badges, []);
    assert.equal(price(ds + "-paid").rate, 0.11);
    assert.equal(catalog.nextBoundary(), end);
    clock = end;
    assert.deepEqual(free(), []);
    assert.equal(price(glm).rate, 0.08);
    assert.equal(price(hy).rate, undefined);
    assert.deepEqual(price(glm).badges, []);
    clock = start;
    for (const bad of [{ enabled: false }, { schedule: {} }, { discount: { factor: null } },
      { schedule: { ...offer.schedule, daily: [{start: "20:00", end: "22:00"}] } }]) {
      catalog.set(parse([{ ...offer, ...bad }]));
      assert.deepEqual(free(), []);
    }
    catalog.set(parse(), start);
    assert.deepEqual(free(), []);
    assert.equal(price(hy).rate, undefined);
    assert.ok(!new wb.WorkBuddyCatalog().current().some(m => m.billing?.free));
    console.log("[wb-pricing] CN windows, paid siblings, expired data, stale and invalid prices: PASS");

    const slot = "workbuddy1";
    let uid = "fixture-account";
    store.current = store.resolve = async () => ({ uid, domain: "www.workbuddy.cn", accessToken: "fixture" });
    let offers = [offer], outage = false, reads = 0;
    client.fetchModels = async function () {
      reads++;
      if (outage) throw new Error("fixture outage");
      this.lastCatalog = { source: "workbuddy:cli", fetchedAtMs: clock };
      return parse(offers);
    };
    client.fetchCredits = async () => ({ total: 100 });
    const sent = [];
    client.chatStream = async (credential, raw, signal, beforeSend) => {
      beforeSend?.();
      const model = JSON.parse(raw).model;
      sent.push(model);
      if (model === hy) return { ok: false, kind: "client", status: 400, message: '{"code":6004}' };
      const frame = model === glm ? { choices: [{ delta: { content: "ok" } }] } : { error: { bizCode: 6004, message: "quota exceeded" } };
      return { ok: true, response: new Response("data: " + JSON.stringify(frame) + "\n\ndata: [DONE]\n\n") };
    };
    const request = async () => {
      const response = await fetch(proxy.baseUrl() + "/v1/chat/completions", {
        method: "POST", headers: { authorization: "Bearer " + proxy.token(), "content-type": "application/json" },
        body: JSON.stringify({ model: "free-auto", stream: true, messages: [{ role: "user", content: "fixture" }] }),
        signal: AbortSignal.timeout(5000),
      });
      await response.text();
      return response.status;
    };
    const mount = async () => {
      const before = reads;
      const handle = wb.apply(ctx, { onlyId: slot });
      for (let i = 0; i < 100 && reads === before && !errors.length; i++) await delay(10);
      assert.deepEqual(errors, []);
      assert.ok(reads > before, "the mock slot should have fetched a catalog");
      return () => handle.forceRefresh(slot);
    };
    let refresh = await mount();
    const route = () => core.poolRoutes().find(r => r.key === "workbuddy:" + slot);
    const active = () => ids.filter(id => core.stillFree(route(), id));
    assert.deepEqual(active(), ids);
    const doc = await core.poolStatusDocument({ refresh: false });
    assert.deepEqual(doc.models.find(m => m.id === ds).freeRoutes, [route().key]);
    offers = [];
    const changed = (await refresh()).pricing.changed;
    assert.deepEqual(changed.find(c => c.id === ds), { id: ds, from: 0, to: 0.11 });
    assert.deepEqual(active(), [hy]);
    offers = [offer];
    const prior = reads;
    await Promise.all([refresh(), refresh()]);
    assert.equal(reads, prior + 1);
    assert.deepEqual(active(), ids);
    outage = true;
    assert.equal((await refresh()).ok, false);
    assert.deepEqual(active(), []);
    outage = false;
    await refresh();
    assert.deepEqual(active(), ids);
    clock += 16000;
    offers = [{ ...offer, enabled: false }];
    assert.equal(await request(), 402);
    assert.deepEqual(sent, [], "stale eligibility must be checked before chat");
    offers = [offer];
    await refresh();
    assert.equal(await request(), 200);
    assert.equal(sent[0], hy);
    assert.ok(!active().includes(hy));
    assert.ok(!core.breakerReport().some(b => b.route === route().key));
    assert.ok(sent.every(id => ids.includes(id)));
    if (!sent.includes(ds)) {
      const r = route();
      const response = await fetch(r.chatUrl(), { method: "POST", headers: { authorization: "Bearer " + await r.token(),
        "content-type": "application/json" }, body: JSON.stringify({ model: ds, messages: [] }) });
      await response.text();
    }
    assert.deepEqual(active(), [glm]);
    await refresh();
    assert.deepEqual(active(), [glm]);
    dispose();
    refresh = await mount();
    assert.deepEqual(active(), [glm], "restart must remember this account's caps");
    uid = "different-account";
    await refresh();
    assert.deepEqual(active(), ids);
    uid = "fixture-account";
    await refresh();
    assert.deepEqual(active(), [glm]);
    clock = start + 86400000;
    offers = [{ ...offer, schedule: { ...offer.schedule, validUntil: new Date(clock + 3600000).toISOString() } }];
    await refresh();
    assert.deepEqual(active(), ids);
    console.log("[wb-pricing] live refresh, free-only recheck, HTTP/SSE caps, recovery, restart and account isolation: PASS");
  } finally {
    dispose();
    Object.assign(store, previousStore);
    Object.assign(client, previousClient);
    Date.now = original;
  }
}
