import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Deliberately specific to this rehearsal. Never accept a user profile as input.
export const TAG = "653c8b09cd6555437fc230cb39cdba6e4dd183be";
export const TARGET = "272a75bef2b29f973be571203b4dd5e6bfb055f9";
export const REG = "connect-channels.json";
export const USAGE = ".dsh-pool-usage.json", HOLD = ".pool-account-holds.json", RETRY = ".dsh-checkin-retry.json";
export const stateNames = [USAGE, HOLD, RETRY];
const allowed = new Set([REG, ...stateNames, ...stateNames.map(f => f + ".v1.bak"), "expiry-registry.json"]);
export const empty = { version: 1, channels: [] };
export const model = "deepseek-v4.1-flash";
export const now = Date.parse("2026-12-01T04:00:00.000Z");
export const day = "2026-12-01";
export const sha = bytes => createHash("sha256").update(bytes).digest("hex");
export const read = file => JSON.parse(readFileSync(file, "utf8"));
export const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

// Stable logical addresses in snapshots. Only a worker may bind these to its own ports.
const sample = id => ({ id, kind: "custom", baseUrl: "http://fixture.invalid/" + id, authless: true, models: [model] });
export const policy = [
  sample("shared"),
  { ...sample("private-a"), proxyMode: "direct" },
  { ...sample("private-b"), proxyMode: "custom", proxyUrl: "http://proxy.invalid:8080" },
];
export function checkPin(old, candidate) {
  assert.equal(old, TAG, "wrong legacy revision");
  assert.equal(candidate, TARGET, "wrong candidate revision");
}

export function restorePolicy(sealed, compatible) {
  // A conflict in an identity, model or policy must stop the merge.
  assert.deepEqual(sealed, policy);
  assert.deepEqual(compatible, [policy[0]]);
  return structuredClone(sealed);
}

function regular(home, name) {
  assert(allowed.has(name), "unexpected state or active writer: " + name);
  const file = join(home, name);
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(file) === file);
  return readFileSync(file);
}

export function beforeLegacy(home, path, downgrade = false) {
  assert.equal(realpathSync(home), home);
  assert.equal(path, join(home, REG));
  const files = readdirSync(home);
  if (downgrade) assert(stateNames.every(name => files.includes(name)), "incomplete downgrade");
  const map = obj => obj && typeof obj === "object" && !Array.isArray(obj);
  for (const name of files) {
    assert(name === REG || stateNames.includes(name), "legacy input must be explicitly portable");
    const doc = JSON.parse(regular(home, name));
    assert.equal(doc.version, 1);
    if (name === USAGE) {
      const keys = ["routeLogLastAt", "archive", "codeartsModels", "codeartsFailures", "codeartsTokens"];
      assert(map(doc.days) && map(doc.cursor) && typeof doc.cursor.routeLogLastAt === "string");
      assert(Object.keys(doc.cursor).every(key => keys.includes(key)), "v1 discards cursor extensions");
    }
    if (name === HOLD) {
      assert(map(doc.holds) && map(doc.dismissed));
      for (const [id, hold] of Object.entries(doc.holds)) {
        assert(Number.isSafeInteger(hold.at) && hold.at > (doc.dismissed[id] ?? 0));
        assert(Number.isSafeInteger(hold.ttlMs) && hold.ttlMs > 0);
      }
    }
    if (name === RETRY) assert(map(doc.pending) && map(doc.days));
  }
  assert.deepEqual(JSON.parse(regular(home, REG)), empty);
}

export function guardWriter(home) {
  const lock = join(home, ".writer");
  const owner = randomUUID();
  writeFileSync(lock, owner, { flag: "wx" });
  let released = false;
  return () => {
    if (released) return;
    assert(readFileSync(lock, "utf8") === owner, "writer changed");
    unlinkSync(lock);
    released = true;
  };
}

export function manifest(home) {
  assert.equal(realpathSync(home), home);
  return readdirSync(home).sort().map(name => {
    const bytes = regular(home, name);
    return { name, bytes: bytes.length, hash: sha(bytes), schema: JSON.parse(bytes).version ?? null };
  });
}

export function cloneState(home, dest, { legacy = false, restore } = {}) {
  const before = manifest(home);
  assert.deepEqual(readdirSync(dest), []);
  assert.equal(realpathSync(dest), dest);
  assert(before.some(row => row.name === REG));
  const doc = read(join(home, REG));
  if (legacy) assert.deepEqual(doc, { version: 1, channels: policy });
  if (restore) {
    assert.deepEqual(doc, { version: 1, channels: [policy[0]] });
    assert.deepEqual(restore, { version: 1, channels: policy });
    doc.channels = restorePolicy(restore.channels, doc.channels);
  }
  for (const item of before) {
    if (item.name === REG || (legacy && !stateNames.includes(item.name))) continue;
    const bytes = regular(home, item.name);
    assert.equal(sha(bytes), item.hash);
    writeFileSync(join(dest, item.name), bytes, { flag: "wx" });
  }
  write(join(dest, REG), legacy ? empty : doc);
  assert.deepEqual(manifest(home), before, "snapshot changed during copy");
}
