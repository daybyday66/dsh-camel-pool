import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { USAGE, HOLD, RETRY, stateNames, day, now, read, sha, write, REG, empty, policy } from "./safety.mjs";

const ledger = {
  days: { [day]: { platforms: {
    shared: { requests: 7, credits: 5.25, tokens: { total: 44 } },
    codearts: { credits: 12, directCredits: 2.5 },
  } } },
  snapshots: { shared: { remaining: 33 } }, cursor: { extra: 4, routeLogLastAt: new Date(now - 2000).toISOString() },
};
const holds = {
  holds: {
    old: { at: now - 10000 }, timed: { at: now - 3000, ttlMs: 9000 },
    invalid: { at: now - 1000, ttlMs: -1 }, overflow: { at: now - 20, ttlMs: Number.MAX_SAFE_INTEGER },
    expired: { at: now - 2000, ttlMs: 1000 },
  }, dismissed: { cleared: now - 500 },
};
const retry = { pending: { sample: { day, attempts: 2, nextAt: now + 5000 } } };
const fixtures = [ledger, holds, retry];

// Inject only into the temporary directory in this one worker. Keep real atomic
// writes and replacement semantics everywhere else, including the recovery path.
function inject(file, mode, run) {
  const rename = fs.renameSync, readFile = fs.readFileSync;
  let injected = false, replaced = false;
  fs.renameSync = (from, to) => {
    if (to === file && mode === "replace") {
      injected = true;
      throw new Error("simulated rename failure");
    }
    rename(from, to);
    if (to === file) replaced = true;
    if (to === file + ".v1.bak" && mode === "intervening") {
      write(file, { ...read(file), newer: 1 });
      injected = true;
    }
  };
  fs.readFileSync = (f, ...args) => {
    if (f === file && !injected && replaced && mode === "verify") {
      injected = true;
      throw new Error("simulated verification read failure");
    }
    return readFile(f, ...args);
  };
  syncBuiltinESMExports();
  try {
    const result = run();
    assert(injected);
    return result;
  } finally {
    fs.renameSync = rename;
    fs.readFileSync = readFile;
    syncBuiltinESMExports();
  }
}

export async function matrix(load) {
  const { migrateState, rollbackState, saveState, loadState, migrateRouteProxy } = await load("lib/state/migrations.js");
  const { runSerializedSettings } = await load("lib/state/write-queue.js");
  const results = [];
  for (const [i, name] of stateNames.entries()) {
    const file = join(process.cwd(), name);
    const backup = file + ".v1.bak";
    const bytes = () => fs.readFileSync(file);
    const hash = () => sha(bytes());
    const cases = [];
    assert.deepEqual(migrateState(file), { changed: false, doc: undefined });
    assert(!fs.existsSync(file) && !fs.existsSync(backup));
    cases.push({ mode: "absent" });
    write(file, fixtures[i]);
    const raw = bytes();
    const { doc, changed } = migrateState(file);
    assert(changed && doc.version === 1);
    assert.deepEqual(fs.readFileSync(backup), raw);
    if (name === USAGE) {
      assert.deepEqual(doc.days[day].platforms.shared, ledger.days[day].platforms.shared);
      assert.equal(doc.days[day].platforms.codearts.credits, 2.5);
      assert.equal(doc.meta.__usageV2ClearedCredits, 9.5);
      assert.equal(doc.cursor.extra, 4);
      assert.deepEqual(doc.snapshots, ledger.snapshots);
    } else if (name === HOLD) {
      for (const key of ["old", "invalid", "overflow"]) assert.equal(doc.holds[key].ttlMs, 10800000);
      assert.equal(doc.holds.timed.ttlMs, 9000);
      assert.deepEqual(doc.dismissed, holds.dismissed);
    } else assert.deepEqual(doc.pending, retry.pending);
    const next = hash();
    assert.deepEqual(migrateState(file), { doc, changed: false });
    assert.equal(hash(), next);
    assert.deepEqual(fs.readFileSync(backup), raw);
    rollbackState(file);
    assert.deepEqual(bytes(), raw);
    cases.push({ mode: "historical", before: sha(raw), after: next, rollback: hash() });
    fs.unlinkSync(backup);
    write(file, doc);
    const complete = hash();
    assert.equal(migrateState(file).changed, false);
    assert.equal(hash(), complete);
    assert(!fs.existsSync(backup));
    cases.push({ mode: "complete", before: complete, after: hash() });
    for (const [mode, input] of [
      ["malformed", "{"], ["future", JSON.stringify({ ...doc, version: 9 })],
      ["shape", JSON.stringify({ ...doc, [name === USAGE ? "days" : name === HOLD ? "holds" : "pending"]: "bad" })],
    ]) {
      fs.writeFileSync(file, input);
      assert.throws(() => migrateState(file));
      assert.equal(saveState(file, loadState(file, () => ({}))), false);
      assert.equal(hash(), sha(input));
      assert(!fs.existsSync(backup));
      cases.push({ mode, before: sha(input), after: hash() });
    }
    for (const mode of ["backup", "replace", "intervening", "verify"]) {
      fs.writeFileSync(file, raw);
      if (mode === "backup") fs.mkdirSync(backup);
      const migrate = () => migrateState(file);
      const failed = mode === "backup" ? migrate() : inject(file, mode, migrate);
      assert(failed.error && !failed.changed);
      assert.equal(saveState(file, failed.doc), false);
      if (mode === "intervening") assert.deepEqual(read(file), { ...fixtures[i], newer: 1 });
      else assert.deepEqual(bytes(), raw);
      if (mode === "backup") fs.rmdirSync(backup);
      else {
        assert.deepEqual(fs.readFileSync(backup), raw);
        fs.unlinkSync(backup);
      }
      assert(!fs.readdirSync(process.cwd()).some(f => f.endsWith(".tmp")));
      cases.push({ mode, before: sha(raw), after: hash() });
    }
    results.push({ name, cases });
  }
  const api = {}, order = [], gate = Promise.withResolvers();
  const failed = runSerializedSettings(api, async () => {
    order.push("start");
    await gate.promise;
    throw new Error("write interrupted");
  });
  const second = runSerializedSettings(api, () => order.push("second"));
  await Promise.resolve();
  assert.deepEqual(order, ["start"]);
  gate.resolve();
  await assert.rejects(failed, /write interrupted/);
  await second;
  assert.deepEqual(order, ["start", "second"]);

  const registry = await load("lib/channel-registry.js");
  const file = join(process.env.DSH_HOME, REG);
  fs.unlinkSync(file);
  assert(!registry.readRegistry().explicit && !fs.existsSync(file));
  for (const [input, explicit] of [["{", false], ['{"version":1,"default":true}', false],
    [JSON.stringify(empty), true], [JSON.stringify({ version: 1, channels: policy, extra: 3 }), true]]) {
    fs.writeFileSync(file, input);
    const row = registry.readRegistry();
    assert.equal(row.explicit, explicit);
    if (explicit && row.channels.length) {
      assert.deepEqual(row.channels.map(ch => migrateRouteProxy(ch).proxyMode), ["inherit", "direct", "custom"]);
    } else if (explicit) assert.deepEqual(row.channels, []);
    else assert(row.channels.length > 0);
    assert.equal(fs.readFileSync(file, "utf8"), input);
  }
  write(file, empty);
  return { results, order, registryCases: 5 };
}
