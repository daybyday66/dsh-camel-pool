import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HOLD_FILE, RETRY_FILE, USAGE_FILE, loadState, migrateState, rollbackState, saveState,
} from "../lib/state/migrations.js";

const home = mkdtempSync(join(tmpdir(), "camel-v1-"));
process.env.DSH_HOME = home;
const now = Date.now();
const day = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
const path = name => join(home, name);
const read = file => readFileSync(file, "utf8");
const seed = (name, value) => writeFileSync(path(name), JSON.stringify(value, null, 2) + "\n");

function checkMigration(name, value, verify) {
  const file = path(name);
  seed(name, value);
  const old = read(file);
  const migrated = migrateState(file);
  assert.equal(migrated.changed, true);
  assert.equal(migrated.doc.version, 1);
  verify(migrated.doc);
  assert.equal(read(file + ".v1.bak"), old);
  const next = read(file);
  assert.deepEqual(migrateState(file), { doc: migrated.doc, changed: false });
  assert.equal(read(file), next);
  assert.equal(read(file + ".v1.bak"), old);
  assert.doesNotMatch(next, /"(?:apiBase|retryCount)"/);
  rollbackState(file);
  assert.equal(read(file), old);
  console.log("[migration] " + name + " upgrade, idempotence, byte-exact rollback PASS");
}

try {
  const ledger = {
    version: 1, days: { [day]: { platforms: { test: { requests: 7, credits: 5.25, tokens: { total: 44 } } } } },
    snapshots: { test: { at: now, remaining: 30, direct: 2 } },
    cursor: { routeLogLastAt: new Date(now).toISOString(), archive: "example", codeartsModels: { test: 3 }, extra: 42 },
    meta: { test: { kind: "workbuddy" } },
  };
  checkMigration(USAGE_FILE, ledger, doc => {
    assert.deepEqual(doc.days, ledger.days);
    assert.deepEqual(doc.snapshots, ledger.snapshots);
    for (const [key, value] of Object.entries(ledger.cursor)) assert.deepEqual(doc.cursor[key], value);
  });
  const holds = {
    version: 1, holds: {
      legacy: { at: now - 3600_000 }, timed: { at: now - 1000, ttlMs: 30_000 },
      expired: { at: now - 10_000, ttlMs: 5000 }, dismissed: { at: now - 3000 },
      stale: { at: now - 3 * 3600_000 },
    }, dismissed: { dismissed: now - 1000, old: now - 6000 },
  };
  checkMigration(HOLD_FILE, holds, doc => {
    assert.equal(doc.holds.legacy.ttlMs, 3 * 3600_000);
    assert.equal(doc.holds.timed.ttlMs, 30_000);
    assert.deepEqual(doc.dismissed, holds.dismissed);
  });
  const pending = { test: { kind: "trae", day, attempts: 2, nextAt: now + 60_000, reason: "pending" } };
  checkMigration(RETRY_FILE, { version: 1, pending }, doc => assert.deepEqual(doc.pending, pending));

  const core = await import("../lib/shared/pool.js");
  const usage = await import("../lib/shared/usage.js");
  const original = Date.now;
  Date.now = () => now;
  try {
    for (const [key, left] of Object.entries({ legacy: 2 * 3600_000, timed: 29_000, expired: 0, dismissed: 0, stale: 0 })) {
      const release = core.registerPoolRoute({
        key, kind: "xiaohuanxiong", persistAccountRestriction: true,
        chatUrl: () => "", models: () => [], token: () => "",
      });
      try { assert.equal(core.accountRestrictedLeftMs(key), left, key); }
      finally { release(); }
    }
    usage.flushUsage();
    const saved = JSON.parse(read(path(USAGE_FILE)));
    assert.equal(saved.days[day].platforms.test.requests, 7);
    assert.equal(saved.days[day].platforms.test.tokens.total, 44);
    assert.deepEqual(saved.snapshots, ledger.snapshots);
    assert.equal(saved.cursor.extra, 42);
    assert.ok(saved.cursor.routeLogLastAt >= ledger.cursor.routeLogLastAt, "restoration logs can advance the cursor");
    assert.equal(JSON.parse(read(path(HOLD_FILE))).dismissed.dismissed, holds.dismissed.dismissed);
  } finally { Date.now = original; }
  console.log("[migration] live v1 ledger and remaining hold duration PASS");

  const retry = path(RETRY_FILE);
  rmSync(retry + ".v1.bak");
  mkdirSync(retry + ".v1.bak"); // force backup failure even when running as administrator
  const before = read(retry);
  const blocked = migrateState(retry);
  assert.ok(blocked.error);
  assert.deepEqual(blocked.doc.pending, pending);
  assert.equal(saveState(retry, blocked.doc), false);
  assert.equal(read(retry), before);
  assert.ok(!readdirSync(home).some(name => name.endsWith(".tmp")));
  console.log("[migration] failed backup preserves readable original PASS");

  for (const bad of ['{', '{"version":2,"pending":{}}']) {
    writeFileSync(retry, bad);
    assert.throws(() => migrateState(retry));
    assert.equal(saveState(retry, loadState(retry, () => ({}))), false);
    assert.equal(read(retry), bad);
  }
  rmSync(retry);
  assert.deepEqual(migrateState(retry), { doc: undefined, changed: false });
  assert.equal(existsSync(retry), false);
  console.log("[migration] missing, malformed and unknown versions protected PASS");
} finally {
  rmSync(home, { recursive: true, force: true });
}
