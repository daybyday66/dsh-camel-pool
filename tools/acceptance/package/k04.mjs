// One review for the frozen M8.2 package. No measurements, source execution,
// evidence edits or policy for future packages. All input fingerprints are fixed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { digest, expectedNames, inspectTar, verifyPack } from "./manifest.mjs";

const measuredB = "ac79bf8d02ec309926e61bf5e48ba9ae43507f14";
const performance = "675f8dcc64064ebae8a671d8562bb3fd4a11296c";
const rollback = "272a75bef2b29f973be571203b4dd5e6bfb055f9";
const candidate = "215bf794ab7cd850cfbd9f6ee34643ab5a7e7cd6";
const baseline = "c7728322a524dc4a8af03f1d8741e9a173bb05f8";
const exception = {
  path: "scripts/check-proxy-credits.mjs",
  before: "524c15730a64d8f30de74f9cbfcb9c4b52e3239c7bc6245046ceaa642fec7caa",
  after: "bcf49f407b07e93a8b8ab009acfbbdf99020c91f7fa89faa43034ca7aac3b938",
};

// Hash of sorted [name, SHA-256] pairs. ZIP timestamps and encoding do not enter the decision.
const batches = [
  ["M7.1-R3.1-675f8dc", performance, "452b047b595da3c764f1628b221d4e562cd54e5fcfc1e5b0b13198c3e99ccf42"],
  ["M7.2-P05-P06-675f8dc", performance, "65a45469893e3c92d493d8fa219b7f32b066e99b7518997a5d3e1bf2f9a270ac"],
  ["M7.3-L01-L07-675f8dc", performance, "f4610e9fc2cbbf5eadf1ac071403fb30c824415ed438903c7ed39ff0070cfdae"],
  ["M8.1-R01-R06-272a75b", rollback, "d45a60b70b0f4fc3a3ee071069e75833c1ef10e0e7a9b1a1decf4f782d41296f"],
  ["M8.2-K01-K03-215bf79", candidate, "2e111b0a5ce713b16898e6e5a4931df4adf5efdf417930e71e8fc6380dc52ae1"],
];

function archive(dir, [name, sha, fingerprint]) {
  const root = join(dir, name);
  assert(lstatSync(root).isDirectory());
  const files = new Map(readdirSync(root).sort().map(key => {
    const path = join(root, key);
    assert(lstatSync(path).isFile());
    return [key, readFileSync(path)];
  }));
  assert.equal(digest(JSON.stringify([...files].map(([key, data]) => [key, digest(data)]))), fingerprint, name);
  const json = id => JSON.parse(files.get(id + ".json"));
  const sheet = json("evidence");
  assert.equal(sheet.sha, sha);
  return { name, sha, fingerprint, files, json, sheet };
}

export function compareBytes(before, after) {
  assert.deepEqual([...before.keys()].sort(), [...after.keys()].sort(), "different package paths");
  const diff = [];
  for (const [path, data] of before) {
    if (!data.equals(after.get(path))) diff.push({ path, before: digest(data), after: digest(after.get(path)) });
  }
  return diff;
}

export function auditPaths(paths, revision) {
  for (const path of paths) {
    if (revision === measuredB && path === exception.path) continue;
    assert(path === "TODO.md" || path.startsWith("tools/acceptance/"), "outside approved scope: " + path);
  }
}

export function verifyDifferences(sha, differences) {
  assert.deepEqual(differences, sha === measuredB ? [exception] : [], "package byte mismatch");
}

export function verifyEntry(record, proof, id, key, sha) {
  assert.deepEqual(record, { id, proof: key, status: "PASS", sha });
  assert.equal(proof.id, id);
  assert.equal(proof.sha, sha);
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", windowsHide: true }).trimEnd();
}

function paths(from, to) {
  return git("diff", "--no-renames", "--name-only", "-z", from, to, "--").split("\0").filter(Boolean);
}

function compareTree(sha, contents) {
  const objects = new Map(git("ls-tree", "-r", "-z", sha).split("\0").filter(Boolean).map(row => {
    const [, oid, path] = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(row);
    return [path, oid];
  }));
  const pkg = JSON.parse(git("show", sha + ":package.json"));
  const names = expectedNames([...objects.keys()], pkg.files);
  assert.deepEqual(names, [...contents.keys()].sort());
  const ids = names.map(name => objects.get(name));
  const stream = execFileSync("git", ["cat-file", "--batch"], {
    input: ids.join("\n") + "\n", windowsHide: true, maxBuffer: 32 * 1024 * 1024,
  });
  let offset = 0;
  const files = new Map(names.map((name, i) => {
    const end = stream.indexOf(10, offset);
    const [id, kind, size] = stream.toString("ascii", offset, end).split(" ");
    assert.equal(id, ids[i]);
    assert.equal(kind, "blob");
    offset = end + 1 + Number(size);
    assert.equal(stream[offset++], 10);
    return [name, stream.subarray(end + 1, offset - 1)];
  }));
  assert.equal(offset, stream.length);
  const differences = compareBytes(files, contents);
  verifyDifferences(sha, differences);
  const changed = paths(sha, candidate);
  auditPaths(changed, sha);
  return { sha, tree: git("rev-parse", sha + "^{tree}"), matches: names.length - differences.length, differences, changed };
}

function verifyChain(sources, cases) {
  const frozen = sources.at(-1).sheet;
  const graph = new Map(cases.filter(row => row.scope === "offline").map(row => [row.id, row.deps]));
  const receipts = new Map();
  const covered = new Set();
  function visit(batch, id) {
    const record = batch.sheet.items.find(row => row.id === id);
    const key = record.proof;
    const owner = sources.find(src => src.files.has(key + ".json"));
    assert(owner && owner.sha === batch.sha, "cross-batch proof mismatch");
    const proof = owner.json(key);
    verifyEntry(record, proof, id, key, owner.sha);
    if (receipts.has(key)) return;
    for (const dep of graph.get(id)) visit(batch, dep);
    receipts.set(key, { ...record, batch: owner.name, sha256: digest(owner.files.get(key + ".json")) });
    covered.add(id);
  }
  for (const [id, index] of [["B03", 4], ["P06", 1], ["L07", 2], ["R06", 3], ["K03", 4]]) {
    visit(sources[index], id);
  }
  for (const id of covered) {
    const row = frozen.items.find(item => item.id === id);
    const { batch, sha256, ...original } = receipts.get(row.proof);
    assert.deepEqual(original, row);
  }
  assert.deepEqual([...covered, "K04"].sort(), [...graph.keys()].sort());
  return [...receipts.values()];
}

function verifyResults([, perf, soak, back, pkg]) {
  const p = perf.json("M72-P06");
  assert.equal(p.sha, performance);
  assert.equal(p.treeB, measuredB);
  assert.equal(p.conclusion, "NO_REPEATABLE_REGRESSION_REPRODUCED");
  assert.equal(p.retests.totalRunsPassed, 20);
  assert.equal(p.retests.totalRunsFailed, 0);
  for (const [id, count] of [["performance", 60], ["retest-E-calendar", 10], ["retest-E-replay", 10]]) {
    const sample = perf.json(id);
    assert.equal(sample.b, measuredB);
    assert.equal(sample.runs.length, count);
    assert.equal(sample.runs.filter(r => r.side === "B").length, count / 2);
    for (const row of sample.runs) {
      assert.equal(row.sha, row.side === "B" ? measuredB : p.treeA);
      assert.equal(row.rig, p.rig);
      assert(row.windows === 120 && row.durationMs >= 120000);
    }
  }
  const l = soak.json("M73-L07");
  assert(l.cleaned && !l.denied && !l.unhandledRejections && l.final.ms >= 900000);
  assert(Object.values(l.final.pool).every(value => value === 0));
  assert.deepEqual(l.final.panel, { activeRequests: 0, ownedTimers: 0, listeners: 0, intervals: [] });
  const r = back.json("M81-R06");
  assert(r.uncommittedWriterRejected && !r.productionRollback && r.independentChangesPreserved === 3);
  assert.equal(back.json("M81-R01").candidate.pin, rollback);
  const b = pkg.json("M82-B03");
  assert.deepEqual(b.commands.map(c => c.task), ["build:client", "check", "check:imports", "check:cold", "verify"]);
  assert(b.commands.every(c => c.sha === candidate && c.exit === 0));
  assert(b.clean && b.checks === b.checkScripts.length && !b.skipped && b.shards === 31);
  assert(b.coldChecks.length === 13 && b.dedupe === 4);
  assert.equal(b.clientSha256, pkg.json("M82-K01").clientSha256);
  assert.deepEqual(b.checkScripts, JSON.parse(git("show", candidate + ":package.json")).scripts.check.split(" && "));
  for (const id of ["M82-K02", "M82-K03"]) {
    const results = pkg.json(id);
    assert.equal(results.packageSha256, pkg.json("M82-K01").packageSha256);
    assert.equal(results.skipped, 0);
    assert(results.checks.length === 5 && results.checks.every(c => c.exit === 0));
  }
  return { performanceReference: p.treeA, measuredB, performanceRig: p.rig, legacy: back.json("M81-R01").old.pin,
    checks: b.checks, commands: b.commands, skipped: b.skipped, shards: b.shards, strictIndexFiles: b.strictIndexFiles };
}

export function review(dir, casesPath) {
  const head = git("rev-parse", "HEAD");
  assert.equal(git("branch", "--show-current"), "refactor/v2");
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  git("merge-base", "--is-ancestor", baseline, head);
  const cases = readFileSync(casesPath);
  assert.equal(digest(cases), "e36eadbffbd3c71feff68325a4faea196f8c979b9af381a531dfae9369a4a2d6");
  const sources = batches.map(batch => archive(dir, batch));
  const rows = JSON.parse(cases);
  const receipts = verifyChain(sources, rows);
  const total = rows.filter(row => row.scope === "offline").length;
  const accepted = new Set(receipts.map(entry => entry.id)).size + 1;
  assert.equal(accepted, total);
  const results = verifyResults(sources);
  const pkg = sources.at(-1);
  const prior = pkg.json("M82-K04");
  assert.deepEqual(pkg.json("review").unresolved.filter(item => item.id === "K04"),
    [{ id: "K04", status: "BLOCKED", deps: ["P06", "L07", "R06"] }]);
  const manifest = pkg.json("manifest");
  const tgz = pkg.files.get(pkg.json("M82-K01").filename);
  assert.equal(manifest.length, 213); // Approval is for this package only.
  assert.equal(digest(tgz), prior.packageSha256);
  assert.equal(digest(pkg.files.get("manifest.json")), prior.manifestSha256);
  for (const id of ["dry", "actual"]) verifyPack(pkg.json(id), manifest, tgz);
  const contents = inspectTar(tgz, manifest);
  assert.equal(digest(contents.get("lib/client.js")), prior.clientSha256);
  const revisions = [...new Set([measuredB, performance, rollback, candidate, baseline, head])];
  for (let i = 1; i < revisions.length; i++) {
    const from = revisions[i - 1], to = revisions[i];
    git("merge-base", "--is-ancestor", from, to);
    const paths = git("log", "--format=", "--name-only", "--no-renames", from + ".." + to).split("\n");
    auditPaths(paths.filter(Boolean), from);
  }
  const comparisons = revisions.map(sha => compareTree(sha, contents));
  const target = comparisons.find(c => c.sha === candidate);
  assert.equal(target.tree, prior.tree);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  const { tree, packageSha256, clientSha256, manifestSha256, rig, probeRig, platform, node,
    host, peerVersions, dependencyMode } = prior;
  return {
    id: "K04", status: "PASS", mode: "APPROVED_REUSE", sha: candidate, tree, baseline, reviewHead: head,
    at: new Date().toISOString(), offline: { accepted, total, reused: ["P06", "L07", "R06"] },
    approval: { archivedPerformance: performance, measuredB, onlyException: exception,
      allowedPaths: ["tools/acceptance/", "TODO.md"], originalEvidenceUnchanged: true },
    strictReview: { complete: false, original: digest(pkg.files.get("review.json")) },
    packageSha256, clientSha256, manifestSha256, rig, probeRig, platform, node, host, peerVersions, dependencyMode,
    results, comparisons, receipts, sources: sources.map(({ name, fingerprint }) => ({ name, fingerprint })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(review(process.argv[2], process.argv[3]), null, 2));
}
