import assert from "node:assert/strict";
import test, { after } from "node:test";
import { testHost } from "./_m4-host.mjs";

await testHost({ after });
const { registerPoolRoute } = await import("../lib/core/route-registry.js");
const { calendarWallets, poolRouteCredits } = await import("../lib/core/credits-service.js");
const { poolQuotaSnapshot, poolStatusDocument } = await import("../lib/core/status-document.js");
const { expiryCalendar } = await import("../lib/panel/services/calendar.js");

const now = Date.parse("2030-12-31T15:30:00Z"); // Shanghai 23:30
const day = 86400000;
const pack = (name, remaining, expiresAt, rest) => ({ name, remaining, expiresAt, ...rest });
const totals = (within24h, within7d = within24h, within30d = within7d) => ({ within24h, within7d, within30d });

async function read(t, doc) {
  t.mock.method(Date, "now", () => now);
  t.after(registerPoolRoute({
    kind: "fixture", key: "one", displayName: "Wallet",
    chatUrl: () => "", token: () => "", models: () => [], credits: async () => doc,
  }));
  const status = await poolStatusDocument();
  const quota = poolQuotaSnapshot();
  assert.equal(status.credits.total, quota.credits.total);
  const calendar = expiryCalendar(await calendarWallets(), now);
  const rows = calendar.days.flatMap(d => d.items);
  return { ...calendar, rows, total: status.credits.total, route: status.pool.routes[0], credit: poolRouteCredits("one") };
}

test("round only after summing raw amounts for each Shanghai day and window", async t => {
  const a = now + 1000;
  const b = now + 2000;
  const result = await read(t, { packages: [pack("a", 0.004, a), pack("b", 0.004, b)] });
  assert.equal(result.total, 0.01);
  assert.deepEqual(result.totals, totals(0.01));
  assert.equal(result.days[0].amount, 0.01);
  assert.deepEqual(result.rows.map(r => r.amount), [0.004, 0.004]);
});

test("daily amount belongs to its package even with unallocated wallet balance", async t => {
  const result = await read(t, { credits: {
    remaining: 50, expiring: 3, expiringAt: now + 1000,
    accounts: [pack("separate", 2, now + day * 2), pack("owner", 7, now + day * 9, { expiring: 3 })],
  } });
  assert.equal(result.total, 50);
  assert.deepEqual(result.totals, totals(3, 5, 9));
  assert.equal(result.rows.find(r => r.packageName === "owner" && r.tier === "30d").amount, 4);
});

test("a later daily bucket survives an earlier unrelated package", async t => {
  const result = await read(t, {
    remaining: 14, expiring: 4, expiringAt: now + day,
    packages: [pack("early", 2, now + 1000), pack("split", 12, now + day * 12, { expiring: 4 })],
  });
  assert.equal(result.route.expiryAmount, 2);
  assert.deepEqual(result.totals, totals(6, 6, 14));
  assert.deepEqual(result.rows.map(r => r.amount), [2, 4, 8]);
});

test("dedupe only explicit package IDs, never labels or identical values", async t => {
  const one = pack("same", 4, now + day, { packageId: "p" });
  const another = pack("same", 4, now + day);
  const result = await read(t, { packages: [one, { ...one }, another, { ...another }] });
  assert.equal(result.total, 12);
  assert.equal(result.route.expiryAmount, 12);
  assert.deepEqual(result.totals, totals(12));
  assert.equal(result.rows.length, 3);
});

test("same-time bucket is not a second package, zero top-level bucket wins", async t => {
  const at = now + day;
  const result = await read(t, { remaining: 100, expiring: 0, expiringAt: now + 1000,
    packages: [pack("one", 6, at, { expiring: 3 }), pack("two", 4, at)] });
  assert.deepEqual(result.totals, totals(10));
  assert.equal(result.route.expiring, undefined);
  const echoed = expiryCalendar([{ key: "one", credit: { ...result.credit, expiring: 6, expiringAtMs: at } }], now);
  assert.deepEqual(echoed.totals, totals(10));
});

test("the measured balance caps status and all calendar windows, including zero", async t => {
  const result = await read(t, { remaining: 2, packages: [pack("oversized", 5, now + day)] });
  assert.equal(result.route.expiryAmount, 2);
  assert.deepEqual(result.totals, totals(2));
  assert.deepEqual(expiryCalendar([{ key: "zero", credit: { ...result.credit, remaining: 0 } }], now).days, []);
});

test("quota packages and date-only expiry use Shanghai end of day without inventing amounts", async t => {
  const result = await read(t, { quota: { remaining: 20, total: 50,
    packages: [pack("timed", 3, "2030-12-31"), pack("date", undefined, "2031-01-01")] } });
  assert.equal(result.total, 20);
  assert.equal(result.route.total, 50);
  assert.deepEqual(result.days.map(d => [d.date, d.amount]), [["2030-12-31", 3], ["2031-01-01", 0]]);
  assert.deepEqual(result.rows.map(r => r.amount), [3, null]);
  assert.equal(result.rows[0].expiresAt, "2030-12-31T15:59:59.999Z");
});

test("an unknown share stays unknown alongside measured amounts", async t => {
  const result = await read(t, { credits: { remaining: 70, accounts: [
    pack("known", 5, now + day), pack("no amount", undefined, now + day),
  ] } });
  assert.equal(result.route.expiryAmount, undefined);
  assert.deepEqual(result.rows.map(r => r.amount), [5, null]);
  assert.deepEqual(result.totals, totals(5));
});

test("expired and untrusted packages cannot inflate balance or expiry", async t => {
  const at = now + day;
  const result = await read(t, { packages: [
    pack("live", 2, at), pack("expired", 20, now), pack("empty", 0, at),
    ...[{ stale: true }, { error: "offline" }, { creditsUnknown: true }, { syntheticBalance: true },
      { status: "expired" }].map(flags => pack("invalid", 8, at, flags)),
  ] });
  assert.equal(result.total, 2);
  assert.deepEqual(result.totals, totals(2));
  assert.deepEqual(result.rows.map(r => r.packageName), ["live"]);
});

test("a provider estimate must not become real because it also has a package amount", async t => {
  const result = await read(t, { remaining: 10, packages: [pack("hint", 10, now + day, { expiryEstimated: true })] });
  assert.equal(result.total, 10);
  assert.equal(result.route.expiryEstimated, true);
  assert.equal(result.route.expiryAmount, undefined);
  assert.equal(result.rows[0].estimated, true);
  assert.deepEqual(result.totals, totals(0));
});

test("only future instants count, windows are inclusive elapsed durations across New Year", async t => {
  const times = [0, 1, day, day + 1, 7 * day, 7 * day + 1, 30 * day, 30 * day + 1];
  const result = await read(t, { packages: times.map((delta, i) => pack(String(i), 1, now + delta)) });
  assert.equal(result.total, 7);
  assert.equal(result.days[0].date, "2030-12-31");
  assert.equal(result.days[1].date, "2031-01-01");
  assert.deepEqual(result.rows.map(r => r.tier), ["24h", "24h", "7d", "7d", "30d", "30d", "later"]);
  assert.deepEqual(result.totals, totals(2, 4, 6));
});

test("legacy accounts-only balances sum live packages without treating size as remaining", async t => {
  const result = await read(t, { credits: { accounts: [
    { remain: 2.1, size: 6, endTime: now + day }, { remain: "3.4", size: 4 },
    { remain: 19, size: 20, endTime: now - 1 },
  ] } });
  assert.equal(result.total, 5.5);
  assert.deepEqual(result.totals, totals(2.1));
});

test("partial allocation retains the rest of the reported daily bucket", async t => {
  const result = await read(t, { remaining: 30, expiring: 7, expiringAt: now + day,
    accounts: [pack("mapped", 7, now + 9 * day, { todayExpiring: 3 })] });
  assert.equal(result.route.expiryAmount, 7);
  assert.deepEqual(result.totals, totals(7, 7, 11));
  assert.deepEqual(result.days.map(d => d.amount), [7, 4]);
});

test("same instant combines an independent grant and an explicitly attributed daily share", async t => {
  const result = await read(t, { remaining: 50, expiring: 3, expiringAt: now + day,
    accounts: [pack("independent", 4, now + day),
      pack("linked", 9, now + 20 * day, { todayExpiring: 3, expiring: 9 })] });
  assert.equal(result.route.expiryAmount, 7);
  assert.deepEqual(result.totals, totals(7, 7, 13));
});

test("an echoed daily total with multiple actual times keeps individual grants", async t => {
  const first = now + 1000;
  const result = await read(t, { remaining: 50, expiring: 5, expiringAt: first,
    accounts: [pack("a", 2, first, { id: "same SKU" }), pack("b", 3, first + 1000, { id: "same SKU" })] });
  assert.equal(result.route.expiryAmount, 2);
  assert.deepEqual(result.rows.map(row => row.amount), [2, 3]);
  assert.deepEqual(result.totals, totals(5));
});

test("date-only forecasts are not counted even when a provider returns its own amount", async t => {
  const result = await read(t, { quota: { remaining: 81, earliestExpiry: "2030-12-31", expiryEstimated: true, expiryAmount: 81 } });
  assert.equal(result.total, 81);
  assert.deepEqual(result.totals, totals(0));
  assert.equal(result.rows[0].amount, null);
  assert.equal(result.rows[0].estimated, true);
});

test("expiry invalidates the soft cache and leaves only live packages", async t => {
  let time = now, calls = 0;
  t.mock.method(Date, "now", () => time);
  t.after(registerPoolRoute({
    kind: "fixture", key: "cross", chatUrl: () => "", token: () => "", models: () => [],
    credits: async () => {
      calls++;
      return { packages: [pack("gone", 8, now + 1), pack("left", 3, now + day)] };
    },
  }));
  assert.equal((await poolStatusDocument()).credits.total, 11);
  time++;
  const [status, wallets] = await Promise.all([poolStatusDocument(), calendarWallets()]);
  assert.equal(calls, 2);
  assert.equal(status.credits.total, 3);
  assert.equal(poolQuotaSnapshot().credits.total, 3);
  assert.deepEqual(expiryCalendar(wallets, time).totals, totals(3));
});

test("an estimated date echoed in the daily bucket stays an estimate", async t => {
  const result = await read(t, { remaining: 17, expiring: 7, expiringAt: now + day,
    earliestExpiry: now + day, expiryEstimated: true });
  assert.equal(result.route.expiryEstimated, true);
  assert.deepEqual(result.totals, totals(0));
  assert.deepEqual(result.rows.map(row => row.amount), [null]);
});

test("a package capacity with no remaining amount is not a wallet balance", async t => {
  const result = await read(t, { total: 50, packages: [pack("unmeasured", undefined, now + day, { size: 50 })] });
  assert.equal(result.credit.remaining, undefined);
  assert.equal(result.credit.total, 50);
  assert.equal(result.total, 0);
  assert.deepEqual(result.rows.map(row => row.amount), [null]);
});

test("nested stale, failed and unknown snapshots do not enter either real total", async t => {
  t.mock.method(Date, "now", () => now);
  for (const [key, flag] of Object.entries({ stale: true, error: "offline", creditsUnknown: true })) {
    t.after(registerPoolRoute({
      kind: "fixture", key, chatUrl: () => "", token: () => "", models: () => [],
      credits: async () => ({ quota: { [key]: flag, remaining: 10, packages: [pack(key, 8, now + day)] } }),
    }));
  }
  const status = await poolStatusDocument();
  assert.equal(status.credits.total, 0);
  assert.equal(poolQuotaSnapshot().credits.total, 0);
  assert.deepEqual(await calendarWallets(), []);
  assert.equal(poolRouteCredits("stale").stale, true);
});

test("status retains a measured sub-cent expiry until presentation", async t => {
  const result = await read(t, { remaining: 10, packages: [pack("small", 0.004, now + 1)] });
  assert.equal(result.route.expiryAmount, 0.004);
  assert.equal(result.rows[0].amount, result.route.expiryAmount);
  assert.equal(result.days[0].amount, 0);
});

test("decimal daily allocation leaves no phantom second expiry from 0.3 - 0.1 - 0.2", async t => {
  const result = await read(t, { remaining: 10, expiring: 0.3, expiringAt: now + 1,
    packages: [0.1, 0.2].map(x => pack(String(x), x, now + day, { todayExpiring: x })) });
  assert.equal(result.days.length, 1);
  assert.deepEqual(result.rows.map(row => row.amount), [0.1, 0.2]);
  assert.deepEqual(result.totals, totals(0.3));
});

test("wallet, day and window round the same decimal half-cent only after summing", async t => {
  const result = await read(t, { packages: [pack("a", 1.001, now + 1), pack("b", 0.004, now + 2)] });
  assert.equal(result.total, 1.01);
  assert.equal(result.days[0].amount, 1.01);
  assert.deepEqual(result.totals, totals(1.01));
});
