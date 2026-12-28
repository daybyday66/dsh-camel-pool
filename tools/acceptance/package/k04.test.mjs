import assert from "node:assert/strict";
import test from "node:test";
import { auditPaths, compareBytes, verifyDifferences, verifyEntry } from "./k04.mjs";

test("K04 compares actual bytes and requires the same complete path set", () => {
  const original = new Map([["lib/a.js", Buffer.from("a")], ["scripts/check.js", Buffer.from("x")]]);
  assert.deepEqual(compareBytes(original, new Map(original)), []);
  const changed = new Map(original);
  changed.set("lib/a.js", Buffer.from("b"));
  const diff = compareBytes(original, changed);
  assert.deepEqual(diff.map(r => r.path), ["lib/a.js"]);
  assert.notEqual(diff[0].before, diff[0].after);
  changed.delete("scripts/check.js");
  changed.set("scripts/other.js", Buffer.from("x"));
  assert.throws(() => compareBytes(original, changed));
});

test("K04 denies changes outside the board and acceptance tools, even outside npm files", () => {
  auditPaths(["TODO.md", "tools/acceptance/package/k04.mjs"]);
  for (const path of ["AGENTS.md", "tools/acceptance2/x", "package.json", "lib/client.js",
    "scripts/check-proxy-credits.mjs", "scripts/new.mjs", "tools/unrelated.mjs"]) {
    assert.throws(() => auditPaths(["TODO.md", path]), /outside/);
  }
});

test("K04 never promotes a stale, failed, missing or reassigned original record", () => {
  const record = { id: "P06", status: "PASS", proof: "M72-P06", sha: "a".repeat(40) };
  const proof = { id: record.id, sha: record.sha };
  const before = structuredClone(record);
  verifyEntry(record, proof, "P06", "M72-P06", record.sha);
  assert.deepEqual(record, before);
  for (const change of [{ status: "FAIL" }, { proof: "" }, { sha: "b".repeat(40) }, { id: "P05" }]) {
    assert.throws(() => verifyEntry({ ...record, ...change }, proof, "P06", "M72-P06", record.sha));
  }
  assert.throws(() => verifyEntry(record, { ...proof, sha: "b".repeat(40) }, "P06", "M72-P06", record.sha));
});

test("K04 limits the B-side exception to one pinned SHA, path and pair of byte digests", () => {
  const b = "ac79bf8d02ec309926e61bf5e48ba9ae43507f14";
  const diff = {
    path: "scripts/check-proxy-credits.mjs",
    before: "524c15730a64d8f30de74f9cbfcb9c4b52e3239c7bc6245046ceaa642fec7caa",
    after: "bcf49f407b07e93a8b8ab009acfbbdf99020c91f7fa89faa43034ca7aac3b938",
  };
  verifyDifferences(b, [diff]);
  auditPaths([diff.path, "TODO.md"], b);
  assert.throws(() => auditPaths([diff.path, "scripts/check-drivers.mjs"], b));
  assert.throws(() => verifyDifferences("675f8dcc64064ebae8a671d8562bb3fd4a11296c", [diff]));
  for (const change of [{ path: "scripts/check-drivers.mjs" }, { before: diff.after }, { after: diff.before }]) {
    assert.throws(() => verifyDifferences(b, [{ ...diff, ...change }]));
  }
  assert.throws(() => verifyDifferences(b, [diff, diff]));
});
