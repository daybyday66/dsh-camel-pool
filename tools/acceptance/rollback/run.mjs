// No path to migrate is accepted. All trees, child homes and snapshots are disposable.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createSandbox } from "../lib/sandbox.mjs";
import { treeDigest } from "../lib/identity.mjs";
import { inspectHostDeps } from "../lib/host-deps.mjs";
import { beforeLegacy, checkPin, cloneState, empty, guardWriter, manifest, read, REG, sha, TAG, TARGET, USAGE, write } from "./safety.mjs";

const root = resolve(import.meta.dirname, "../../..");
const git = (...args) => execFileSync("git", ["--no-replace-objects", "-C", root, ...args],
  { encoding: "utf8", windowsHide: true }).trim();
assert.equal(process.argv.length, 2, "no external profile or export paths allowed");
checkPin(git("rev-parse", "v1.0.50^{commit}"), git("rev-parse", TARGET + "^{commit}"));
const deps = inspectHostDeps();
const archive = createSandbox();
const phases = [];
const homeOf = phase => join(archive.dirs.out, phase);

function source(pin) {
  const expected = new Map(git("ls-tree", "-r", "-z", pin).split("\0").filter(Boolean).map(line => {
    const match = /^100(?:644|755) blob (\w{40})\t(.+)$/u.exec(line);
    assert(match && !match[2].split("/").includes(".."));
    return [match[2], match[1]];
  }));
  const dir = archive.path(pin);
  mkdirSync(dir);
  const tar = execFileSync("git", ["--no-replace-objects", "-C", root, "-c", "core.autocrlf=false", "archive", "--format=tar", pin],
    { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  execFileSync("tar", ["-xf", "-", "-C", dir], { input: tar, windowsHide: true });
  const digest = treeDigest(dir, expected);
  const info = { pin, digest, gitTree: git("rev-parse", pin + "^{tree}"), files: expected.size,
    entry: sha(readFileSync(join(dir, "lib/index.js"))) };
  return { dir, info, check: () => assert.equal(treeDigest(dir, expected), digest) };
}

function launch(phase, src, from) {
  src.check();
  const legacy = src.info.pin === TAG;
  assert.equal(legacy, ["legacy-audit", "S0", "S2"].includes(phase));
  const box = createSandbox({ id: phase });
  const home = box.dirs.dshHome;
  const file = name => join(home, name);
  try {
    if (!from) write(file(REG), empty);
    else {
      const prior = homeOf(from);
      assert.deepEqual(manifest(prior), phases.find(p => p.phase === from).files);
      if (phase === "S3") {
        assert.deepEqual(manifest(homeOf("S1-restart")), phases.find(p => p.phase === "S1-restart").files);
      }
      const restore = phase === "S3" ? read(join(homeOf("S1-restart"), REG)) : undefined;
      cloneState(prior, home, { legacy, restore });
      const usage = read(file(USAGE));
      // v1 reconstructs the cursor. Keep the candidate-only extension out of
      // its working copy. Bring back just that field, never an entire old ledger.
      if (phase === "S1") usage.cursor.extension = 73;
      if (legacy) {
        assert.equal(usage.cursor.extension, 73);
        delete usage.cursor.extension;
      }
      if (restore) {
        const original = read(join(homeOf("S1-restart"), USAGE));
        assert.equal(usage.cursor.extension, undefined);
        usage.cursor.extension = original.cursor.extension;
      }
      write(file(USAGE), usage);
    }
    if (legacy) beforeLegacy(home, file(REG), phase === "S2");
    const release = guardWriter(home);
    const roots = [box.root, src.dir, deps.dir, resolve(import.meta.dirname, "..")];
    const child = spawnSync(process.execPath, ["--permission", ...roots.map(p => "--allow-fs-read=" + p),
      "--allow-fs-write=" + box.root, join(import.meta.dirname, "worker.mjs"), phase, src.dir, src.info.digest, deps.dir], {
      cwd: box.dirs.cwd, env: { ...box.env, DSH_POOL_SHIM_TOKEN: "random" }, timeout: 45000,
      stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", windowsHide: true,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, phase);
    const result = JSON.parse(child.stdout);
    assert.equal(result.phase, phase);
    assert.equal(result.entry, src.info.entry);
    assert.equal(result.denied, 0);
    assert.equal(result.drained, true);
    release();
    src.check();
    if (from || phase === "S0") {
      const saved = homeOf(phase);
      mkdirSync(saved);
      cloneState(home, saved);
      assert.deepEqual(manifest(home), manifest(saved));
      result.files = manifest(saved);
    }
    phases.push({ ...result, pin: src.info.pin, from });
    console.error("PASS", phase, result.totals ?? (result.results ? result.results.length + " state files" : "cursor compatibility"));
  } finally {
    box.dispose();
    assert.deepEqual(box.errors, []);
  }
}

let report;
try {
  const old = source(TAG), candidate = source(TARGET);
  assert.notEqual(old.info.entry, candidate.info.entry);
  launch("matrix", candidate);
  launch("legacy-audit", old);
  launch("S0", old);
  launch("S1", candidate, "S0");
  launch("S1-restart", candidate, "S1");
  launch("S2", old, "S1-restart");
  launch("S3", candidate, "S2");
  launch("S3-restart", candidate, "S3");
  for (const name of readdirSync(archive.dirs.out)) {
    assert.deepEqual(manifest(homeOf(name)), phases.find(p => p.phase === name).files);
  }
  assert.deepEqual(inspectHostDeps(), deps);
  report = { old: old.info, candidate: candidate.info, node: process.version, host: deps.summary,
    tool: treeDigest(import.meta.dirname), phases };
} finally {
  archive.dispose();
  assert.deepEqual(archive.errors, []);
}
console.log(JSON.stringify({ ...report, cleaned: true }));
