import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";
import { testHost } from "./_m4-host.mjs";

await testHost({ after });
const { registerPoolRoute } = await import("../lib/core/route-registry.js");
const { refreshPoolCredits, invalidatePoolCredits } = await import("../lib/core/credits-service.js");
const { noteClaimOutcome } = await import("../lib/core/checkin.js");
const { poolStatusDocument, poolQuotaSnapshot } = await import("../lib/core/status-document.js");
const { quotaDocument } = await import("../lib/providers/pool/local-api.js");
const { calendar } = await import("../lib/panel/services/calendar.js");
const { qiniuRoute } = await import("../lib/drivers/qiniu.js");

const now = Date.parse("2030-08-02T12:00:00Z");
beforeEach(t => t.mock.method(Date, "now", () => now));

function reading(remaining, identity) {
  return { remaining, identity, earliestExpiry: now + 3_600_000, expiryAmount: remaining };
}

function mount(t, key, read, channelId = key) {
  const calls = { credits: 0, models: 0 };
  t.after(registerPoolRoute({
    key, kind: "fixture", channelId, displayName: key, chatUrl: () => "", token: () => "",
    credits: async () => { calls.credits++; return read(); },
    models: () => { calls.models++; return []; },
  }));
  return calls;
}

const quota = () => quotaDocument(poolQuotaSnapshot(), []);
const timeline = (hiddenChannels = []) => calendar({ prefs: () => ({ hiddenChannels }) });
const items = doc => doc.days.flatMap(day => day.items);
const keys = rows => rows.map(row => row.key).sort();

test("a new check-in refills only its own wallet without a panel or a second claim", async t => {
  const channel = { kind: "workbuddy", id: "wb1" };
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  let read = () => reading(10);
  const a = mount(t, "workbuddy:wb1", () => read(), channel.id);
  const b = mount(t, "workbuddy:wb2", () => reading(20), "wb2");
  await refreshPoolCredits();
  assert.equal(quota().total, 30);
  read = () => old.promise;
  const pending = refreshPoolCredits({ force: true, only: ["workbuddy:wb1"] });
  read = () => next.promise;
  try {
    noteClaimOutcome(channel, { state: "claimed", credited: 100 });
    assert.deepEqual([a.credits, b.credits], [3, 1]);
    const simultaneousRead = refreshPoolCredits({ only: ["workbuddy:wb1"] });
    next.resolve(reading(110));
    await simultaneousRead;
    old.resolve(reading(9));
    await pending;
    assert.equal(quota().total, 130);
    assert.deepEqual([a.credits, b.credits], [3, 1]);
  } finally {
    next.resolve(reading(110));
    old.resolve(reading(9));
    await pending;
  }
});

test("background check-in refills the read-only snapshot, ignores non-rewards and missing routes", async t => {
  let value = 40;
  const calls = mount(t, "dumate", () => reading(value));
  const channel = { id: "dumate", kind: "dumate" };
  await refreshPoolCredits();
  value = 540;
  for (const state of ["manual-required", "already-claimed", "failed", "unsupported"]) {
    noteClaimOutcome(channel, { state });
  }
  noteClaimOutcome({ ...channel, id: "unmounted" }, { state: "claimed" });
  noteClaimOutcome({ ...channel, id: " " }, { state: "claimed" });
  assert.equal(quota().total, 40);
  assert.equal(calls.credits, 1);
  noteClaimOutcome(channel, { claim: { state: "claimed" } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(quota().total, 540);
  assert.equal(calls.credits, 2);
});

// All measured fixtures expire in one hour, so the three totals must agree for the same visible set.
async function reconcile(total, owners) {
  const status = await poolStatusDocument({ refresh: false });
  const local = quota();
  const expiry = await timeline();
  const routes = status.pool.routes;
  assert.deepEqual([status.credits.total, local.total, expiry.totals.within24h], [total, total, total]);
  assert.deepEqual(keys(local.channels), keys(routes));
  assert.deepEqual(keys(routes.filter(row => row.includedInTotal)), owners);
  assert.deepEqual(items(expiry).map(item => item.route).sort(), owners);
  return { routes, channels: local.channels };
}

test("wallet identity in flat, credits and quota readings merges slots, never matching by nickname", async t => {
  const wallet = { walletId: "shared" };
  mount(t, "first", () => reading(6, wallet));
  mount(t, "second", () => ({ credits: reading(8, wallet) }));
  mount(t, "third", () => ({ quota: reading(9, wallet) }));
  for (const key of ["nick1", "nick2"]) mount(t, key, () => reading(4, { account: "same" }));
  await refreshPoolCredits();
  const { routes } = await reconcile(14, ["first", "nick1", "nick2"]);
  assert.deepEqual(keys(routes), ["first", "nick1", "nick2", "second", "third"]);
  const members = routes.filter(row => row.identity?.walletId === "shared");
  assert.deepEqual(keys(members), ["first", "second", "third"]);
  for (const row of members) assert.equal(row.balanceOwner, "first");
});

test("calendar filters channelId before selecting a wallet owner, leaving the pool intact", async t => {
  const id = { userId: "one" };
  const hidden = mount(t, "cheap", () => reading(2, id), "hidden-slot");
  mount(t, "visible", () => reading(7, id));
  const filtered = () => timeline(["hidden-slot"]);
  assert.equal((await filtered()).totals.within24h, 7);
  assert.equal(hidden.credits, 0);
  await refreshPoolCredits();
  await reconcile(2, ["cheap"]);
  assert.deepEqual(items(await filtered()).map(row => [row.route, row.amount]), [["visible", 7]]);
  assert.equal(quota().total, 2);
});

test("real Qiniu and quota.syntheticBalance remain routable without contributing money or expiry", async t => {
  t.after(registerPoolRoute(qiniuRoute(async () => "fixture")));
  mount(t, "free", () => ({ quota: { ...reading(9000), syntheticBalance: true } }));
  mount(t, "paid", () => reading(3));
  await refreshPoolCredits();
  const { routes, channels } = await reconcile(3, ["paid"]);
  assert.deepEqual(keys(routes.filter(row => row.syntheticBalance)), ["free", "qiniu"]);
  assert.deepEqual(keys(channels.filter(row => row.balance === null && row.status === "unmetered")), ["free", "qiniu"]);
});

test("status and calendar share one probe; cold and warm quota never call credits or models", async t => {
  const pending = Promise.withResolvers();
  const calls = mount(t, "only", () => pending.promise);
  assert.equal(quota().total, 0);
  assert.deepEqual(calls, { credits: 0, models: 0 });
  const reads = Promise.all([poolStatusDocument(), timeline(), refreshPoolCredits({ force: true })]);
  pending.resolve(reading(5));
  const [status, expiry] = await reads;
  assert.deepEqual([status.credits.total, expiry.totals.within24h, calls.credits], [5, 5, 1]);
  const before = { ...calls };
  assert.equal(quota().total, 5);
  await timeline();
  assert.deepEqual(calls, before);
});

test("invalidation on account switch retires a late probe; network failure preserves only a stale reading", async t => {
  const old = Promise.withResolvers();
  const id = { accountId: "old" };
  mount(t, "peer", () => reading(4, id));
  let read = () => reading(5, id);
  const calls = mount(t, "slot", () => read(), "slot-id");
  await refreshPoolCredits();
  await reconcile(4, ["peer"]);
  read = () => old.promise;
  const pending = refreshPoolCredits({ only: ["slot"], force: true });
  invalidatePoolCredits("slot-id");
  assert.equal(quota().channels.find(row => row.key === "slot").balance, null);
  read = () => reading(8, { accountId: "new" });
  await refreshPoolCredits();
  old.resolve(reading(1, id));
  await pending;
  await reconcile(12, ["peer", "slot"]);
  assert.equal(calls.credits, 3);

  read = () => { throw new Error("network unavailable"); };
  await refreshPoolCredits({ only: ["slot"], force: true });
  const { routes, channels } = await reconcile(4, ["peer"]);
  const stale = routes.find(row => row.key === "slot");
  assert.deepEqual([stale.stale, stale.remaining, stale.identity.accountId], [true, 8, "new"]);
  assert.equal(channels.find(row => row.key === "slot").status, "stale");
  assert.equal(calls.credits, 4);
});
