import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../lib/sandbox.mjs";
import { PINS } from "../lib/identity.mjs";
import { replay } from "../lib/load.mjs";
import { createWindows } from "../lib/sampler.mjs";
import { matrix, parseCli, main, runOne, treeDigest, validateResult } from "../run.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const TREE_A = "C:/nonexistent/r3-tree-a";
const TREE_B = "C:/nonexistent/r3-tree-b";
const PERF_KEYS = [
  "side", "profile", "load", "round", "sha", "rig", "windows", "durationMs",
  "applyMs", "adapterMs", "mountedMs", "cpuMs", "peakCpuMs", "loopP99Ms", "peakRssMiB",
  "registryReads", "authScans", "modelCalls", "probeCalls",
  "firstStatusMs", "firstModelMs", "firstChunkMs",
];
const SENSITIVE_RE = /(?:[a-z]:[\\/]|file:\/|\\\\Users\\\\|Users\\|\/home\/|\/Users\/|camel-accept-|127\.0\.0\.1:|https?:\/\/|Bearer\s+\w+|\bsk-[A-Za-z0-9]+|Authorization:|cookie:|private-key)/i;

function sandbox(t) {
  const box = createSandbox();
  t.after(() => box.dispose());
  return box;
}

function exportTree(t, name) {
  const tree = sandbox(t).dirs.out;
  const archive = execFileSync("git", ["-c", "core.autocrlf=false", "archive", "--format=tar", PINS[name]],
    { cwd: repo, maxBuffer: 32 * 1024 * 1024 });
  execFileSync("tar", ["-xf", "-", "-C", tree], { input: archive });
  return tree;
}

function makeFakeClock() {
  let now = 0;
  return {
    clock: () => now,
    set: (t) => { now = t; },
    wait: async (ms) => { now += Math.max(0, ms); },
  };
}

function buildFormalRow(run, identity, { windowsCount = 120, lastWindowAt = 120005, firstBatchAt = 5000, performance = true, peakOverride } = {}) {
  const idle = run.load === "idle";
  const calendar = run.load === "calendar";
  const virtual = run.scenario === "T";
  const streaming = virtual && !idle;
  const io = { registryReads: 1, authScans: 0, reads: 1, bytes: 36, stats: 6, writes: 0, failures: 1, pending: 0 };
  const windows = [];
  let start = 0;
  let cpuTotal = 0;
  for (let i = 1; i <= windowsCount; i++) {
    const scheduledAt = i * 1000;
    const at = i === windowsCount ? lastWindowAt : scheduledAt + 5;
    const cpuMs = i === 1 ? 500 : 10;
    cpuTotal += cpuMs;
    windows.push({
      start, scheduledAt, at, cpuMs, rssMiB: 70, heapMiB: 15, io: { ...io },
      modelCalls: streaming ? 3 : 0, probeCalls: virtual ? 3 : 0, pending: 0,
      requests: idle ? 0 : calendar ? 44 : 40,
    });
    start = at;
  }
  const tailCpuMs = 5;
  const endMs = Math.max(120020, lastWindowAt + 10);
  const timeline = {
    importStart: 200, importEnd: 400, registerStart: 401, registerEnd: 405,
    applyStart: 406, applyEnd: 416, mounted: 450, warm: 520,
    releaseStart: endMs + 2, releaseEnd: endMs + 5, quiet: endMs + 8,
  };
  const schedule = [];
  if (!idle) {
    timeline.statusStart = firstBatchAt + 2;
    timeline.status = firstBatchAt + 12;
    const batchTimes = [firstBatchAt, 35000, 65000, 95000];
    for (const [i, t0] of batchTimes.entries()) {
      schedule.push({ kind: run.load, scheduledAt: t0, actualAt: t0 + 1, end: t0 + 25 });
      if (streaming && i === 0) {
        timeline.driverStart = 420;
        timeline.model = 440;
        timeline.chatStart = 15002;
        timeline.headers = 15030;
        timeline.content = 15055;
        timeline.streamEnd = 15060;
        schedule.push({ kind: "chat", scheduledAt: 15000, actualAt: 15001, end: 15065 });
      }
    }
  }
  const peakCpuMs = peakOverride ?? Math.max(...windows.map((w) => w.cpuMs));
  return {
    id: run.id,
    tree: run.tree,
    scenario: run.scenario,
    load: run.load,
    sha: identity.sha,
    digest: identity.digest,
    exit: "ok",
    cleaned: true,
    denied: 0,
    connections: virtual ? (idle ? 3 : 5) : 0,
    warnings: 1,
    errors: 0,
    counters: {
      requests: idle ? 0 : calendar ? 44 : 40,
      status: idle ? 0 : 4,
      statusOk: idle ? 0 : 4,
      calendar: calendar ? 4 : 0,
      failures: 0,
    },
    performance,
    fault: null,
    timeline,
    observed: {
      modelCalls: streaming ? 6 : 0,
      probeCalls: virtual ? 3 : 0,
      creditHits: virtual ? 3 : 0,
      chatHits: streaming ? 1 : 0,
      failedProbes: 0,
      pending: 0,
      total: idle ? null : virtual ? 80 : 0,
      keys: virtual ? ["virt-a", "virt-b", "virt-c"] : [],
      expiry: calendar ? (virtual ? [19, 27, 32] : [0, 0, 0]) : null,
      catalogEvents: 1,
      modelChecks: streaming ? 1 : 0,
      settled: virtual ? ["virt-a", "virt-b", "virt-c"] : [],
      explicit: true,
      collisions: 0,
    },
    stats: {
      enabled: true,
      firstObservableMs: 100,
      sampleStartMs: 101,
      beforeImportCpuMs: 180,
      endMs,
      cpuMs: cpuTotal + tailCpuMs,
      tailCpuMs,
      peakCpuMs,
      windows,
      gaps: [],
      loopP99Ms: 20,
      loopSamples: 1000,
      initial: { rssMiB: 50, heapMiB: 10 },
      final: { rssMiB: 70, heapMiB: 15 },
      quiet: { rssMiB: 70, heapMiB: 15 },
      peakRssMiB: 70,
      io: { ...io },
    },
    schedule,
    importMs: 200,
    applyMs: 10,
    adapterMs: 412,
    mountedMs: 450,
    warmAtMs: 520,
    warmAtReason: "observed",
    firstModelMs: streaming ? 440 : null,
    firstModelReason: streaming ? "observed" : idle ? "idle" : "empty",
    firstStatusMs: idle ? null : 10,
    firstStatusReason: idle ? "idle" : "observed",
    statusAtMs: idle ? null : timeline.status,
    firstChunkMs: streaming ? 53 : null,
    firstChunkReason: streaming ? "observed" : idle ? "idle" : "empty",
    cpuMs: cpuTotal + tailCpuMs,
    peakRssMiB: 70,
  };
}

test("R3 full matrix has 60 unique runs with odd A->B and even B->A alternation", () => {
  const runs = matrix("full");
  assert.equal(runs.length, 60);
  const ids = new Set(runs.map((r) => r.id));
  assert.equal(ids.size, 60);
  for (const profile of ["E", "T"]) {
    for (const load of ["idle", "replay", "calendar"]) {
      for (let round = 1; round <= 5; round++) {
        const pair = runs.filter((r) => r.scenario === profile && r.load === load && r.round === round);
        assert.deepEqual(pair.map((r) => r.tree), round % 2 ? ["A", "B"] : ["B", "A"]);
        for (const r of pair) {
          assert.equal(r.id, [profile, r.tree, load, "r" + round].join("-"));
        }
      }
    }
  }
});

test("R3 CLI enforces 120s duration for full mode and timeout budget exceeds 120s", async () => {
  const opts = { exists: () => true, emptyDir: () => true };
  const parsed = parseCli(["--mode", "full", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PINS.B], opts);
  assert.equal(parsed.mode, "full");
  assert.equal(parsed.duration, 120);
  assert.equal(parsed.runs.length, 60);
  assert.throws(
    () => parseCli(["--mode", "full", "--duration", "2", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PINS.B], opts),
    { code: "ERR_DURATION" },
  );
  assert.throws(
    () => parseCli(["--mode", "full", "--duration", "60", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PINS.B], opts),
    { code: "ERR_DURATION" },
  );
  const { defaultTimeoutMs } = await import("../lib/full.mjs");
  assert.ok(defaultTimeoutMs(120, "full") >= 150000);
  assert.equal(defaultTimeoutMs(2, "smoke"), 22000);
});

test("R3 computeRig produces deterministic 64-hex invariant to source SHAs and sensitive to config", async () => {
  const { computeRig } = await import("../lib/full.mjs");
  const base = {
    harness: "a".repeat(64),
    mode: "full",
    durationSeconds: 120,
    schedule: { batchesSec: [5, 35, 65, 95], chatSec: 15, loadToleranceMs: 100, windowMs: 1000, windowToleranceMs: 500 },
    fixtures: { modelPrefix: "virtual-lab/" },
    observation: { windowMs: 1000, loopResolutionMs: 10 },
    dependencies: "offline-stub",
    node: "v22.20.0",
    platform: "win32",
    arch: "x64",
    machineGroup: "win32-x64-cpu8",
  };
  const rig1 = computeRig(base);
  const rig2 = computeRig({ ...base, a: PINS.A, b: PINS.B, timestamp: 12345 });
  assert.match(rig1, /^[0-9a-f]{64}$/);
  assert.equal(rig1, rig2);
  assert.notEqual(rig1, computeRig({ ...base, harness: "b".repeat(64) }));
  assert.notEqual(rig1, computeRig({ ...base, durationSeconds: 60 }));
  assert.notEqual(rig1, computeRig({ ...base, schedule: { ...base.schedule, chatSec: 20 } }));
  assert.notEqual(rig1, computeRig({ ...base, node: "v24.0.0" }));
  assert.notEqual(rig1, computeRig({ ...base, platform: "linux" }));
  assert.notEqual(rig1, computeRig({ ...base, machineGroup: "other-box" }));
  assert.throws(() => computeRig({ ...base, harness: "bad" }));
  assert.throws(() => computeRig({ ...base, machineGroup: "bad/path" }));
});

test("R3 formal 120s schedule with fake clock triggers 5/35/65/95s batches, 15s chat, and rejects late batch without catch-up", async () => {
  const fc = makeFakeClock();
  fc.set(600);
  const events = [];
  const schedule = await replay({
    idle: false,
    calendar: true,
    start: 600,
    durationMs: 120000,
    formal: true,
    clock: fc.clock,
    wait: fc.wait,
    batch: async () => { events.push({ kind: "batch", at: fc.clock() }); },
    chat: async () => { events.push({ kind: "chat", at: fc.clock() }); },
  });
  assert.equal(fc.clock(), 120000);
  assert.deepEqual(schedule.map((s) => [s.kind, s.scheduledAt, s.actualAt]), [
    ["calendar", 5000, 5000],
    ["chat", 15000, 15000],
    ["calendar", 35000, 35000],
    ["calendar", 65000, 65000],
    ["calendar", 95000, 95000],
  ]);
  assert.equal(events.length, 5);

  let lateCalls = 0;
  const late = makeFakeClock();
  late.set(5200);
  await assert.rejects(
    replay({
      idle: false, calendar: false, start: 600, durationMs: 120000, formal: true,
      clock: late.clock, wait: late.wait, batch: async () => { lateCalls++; },
    }),
    (err) => err.code === "gap" && err.gap?.kind === "load" && err.gap.scheduledAt === 5000 && err.gap.actualAt === 5200,
  );
  assert.equal(lateCalls, 0);
});

test("R3 120-window sampler with fake clock caps at exact 120 windows even when startup exceeds 1s and separates tailCpuMs", () => {
  const meter = createWindows({ maxWindows: 120 });
  for (let i = 1; i <= 120; i++) {
    meter.observe(i * 1000 + 3, { user: i * 10000, system: i * 2000 });
  }
  assert.equal(meter.windows.length, 120);
  assert.equal(meter.done(), true);
  assert.equal(meter.windowCpuMs(), 1440);
  assert.equal(meter.peak(), 12);
  // Extra observation after 120 windows must not append window 121.
  meter.observe(121200, { user: 9999999, system: 0 });
  assert.equal(meter.windows.length, 120);
  assert.equal(meter.windowCpuMs(), 1440);

  const gapped = createWindows({ maxWindows: 120 });
  gapped.observe(1000, { user: 5000, system: 0 });
  gapped.observe(2600, { user: 9000, system: 0 });
  assert.equal(gapped.gaps.length, 1);
  assert.equal(gapped.done(), true);
  assert.equal(gapped.peak(), null);
});

test("R3 full-mode validation accepts valid 120-window row and rejects bad window counts, short schedule, duration < 120s, or peak > cpu", () => {
  const run = { id: "T-B-calendar-r1", tree: "B", scenario: "T", load: "calendar", round: 1 };
  const identity = { sha: PINS.B, digest: "d".repeat(64) };
  const valid = buildFormalRow(run, identity);
  assert.equal(validateResult(valid, run, identity, 120, "full").exit, "ok");

  assert.throws(() => validateResult(buildFormalRow(run, identity, { windowsCount: 119 }), run, identity, 120, "full"));
  assert.throws(() => validateResult(buildFormalRow(run, identity, { windowsCount: 121 }), run, identity, 120, "full"));
  assert.throws(() => validateResult(buildFormalRow(run, identity, { lastWindowAt: 119999 }), run, identity, 120, "full"));
  assert.throws(() => validateResult(buildFormalRow(run, identity, { firstBatchAt: 24000 }), run, identity, 120, "full"));
  assert.throws(() => validateResult(buildFormalRow(run, identity, { performance: false }), run, identity, 120, "full"));
  assert.throws(() => validateResult(buildFormalRow(run, identity, { peakOverride: 9999 }), run, identity, 120, "full"));
});

test("R3 60-round mock-worker orchestration writes raw per-round artifacts and valid performance.json", async (t) => {
  const treeA = exportTree(t, "A");
  const treeB = exportTree(t, "B");
  const out = sandbox(t).path("full-out");
  const summary = await main(
    ["--mode", "full", "--a", treeA, "--b", treeB, "--out", out, "--sha", PINS.B],
    {
      runOne: async (run, _tree, identity, opts) => ({
        ok: true,
        elapsedMs: 120500,
        result: validateResult(buildFormalRow(run, identity), run, identity, opts.duration, opts.mode),
      }),
    },
  );
  assert.equal(summary.runs.length, 60);
  assert.equal(summary.failures.length, 0);
  assert.equal(summary.performance, true);
  assert.match(summary.rig, /^[0-9a-f]{64}$/);
  for (const run of summary.runs) {
    const dir = join(out, "raw", run.id);
    for (const file of ["metadata.json", "events.jsonl", "windows.jsonl", "resources.jsonl", "outcome.json"]) {
      const full = join(dir, file);
      assert.ok(existsSync(full), "missing " + full);
      assert.doesNotMatch(readFileSync(full, "utf8"), SENSITIVE_RE, "sensitive text in " + full);
    }
    const winLines = readFileSync(join(dir, "windows.jsonl"), "utf8").trim().split("\n");
    assert.equal(winLines.length, 120);
  }
  const perfText = readFileSync(join(out, "performance.json"), "utf8");
  assert.doesNotMatch(perfText, SENSITIVE_RE);
  const perf = JSON.parse(perfText);
  assert.equal(perf.schema, 1);
  assert.equal(perf.a, PINS.A);
  assert.equal(perf.b, PINS.B);
  assert.equal(perf.rig, summary.rig);
  assert.equal(perf.runs.length, 60);
  for (const r of perf.runs) {
    assert.deepEqual(Object.keys(r), PERF_KEYS);
    assert.equal(r.windows, 120);
    assert.ok(r.durationMs >= 120000);
    assert.ok(r.peakCpuMs <= r.cpuMs + 0.01);
    if (r.load === "idle") {
      assert.equal(r.firstStatusMs, null);
      assert.equal(r.firstModelMs, null);
      assert.equal(r.firstChunkMs, null);
    } else if (r.profile === "E") {
      assert.ok(r.firstStatusMs > 0);
      assert.equal(r.firstModelMs, null);
      assert.equal(r.firstChunkMs, null);
    } else {
      assert.ok(r.firstStatusMs > 0 && r.firstModelMs > 0 && r.firstChunkMs > 0);
    }
  }
});

test("R3 failed round in 60-round orchestration is retained in failures and raw outcome without writing performance.json", async (t) => {
  const treeA = exportTree(t, "A");
  const treeB = exportTree(t, "B");
  const out = sandbox(t).path("full-fail");
  let index = 0;
  let failedId = "";
  const summary = await main(
    ["--mode", "full", "--a", treeA, "--b", treeB, "--out", out, "--sha", PINS.B],
    {
      runOne: async (run, _tree, identity, opts) => {
        index++;
        if (index === 17) {
          failedId = run.id;
          return {
            ok: false, error: "gap", denied: 0, elapsedMs: 43000,
            gap: { kind: "cpu", scheduledAt: 42000, actualAt: 42700, lateMs: 700 },
          };
        }
        return {
          ok: true, elapsedMs: 120500,
          result: validateResult(buildFormalRow(run, identity), run, identity, opts.duration, opts.mode),
        };
      },
    },
  );
  assert.equal(summary.runs.length, 59);
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0].id, failedId);
  assert.equal(summary.failures[0].gap.lateMs, 700);
  const outcome = JSON.parse(readFileSync(join(out, "raw", failedId, "outcome.json"), "utf8"));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "gap");
  assert.equal(existsSync(join(out, "performance.json")), false);
  assert.equal(readdirSync(join(out, "raw")).length, 60);
});

test("R3 full-mode worker decodes >16KB 120-window stdout payload and still rejects >256KB", async (t) => {
  const makeMock = (padLen) => {
    const tree = sandbox(t).path("mock-" + padLen);
    for (const dir of ["lib/core", "scripts"]) mkdirSync(join(tree, dir), { recursive: true });
    writeFileSync(join(tree, "package.json"), '{"type":"module"}');
    writeFileSync(join(tree, "scripts/_hostdeps-stub.mjs"), "export function installHostDepsStub() {}");
    writeFileSync(join(tree, "lib/core/route-table.js"), "export function poolRoutes() { return []; }");
    writeFileSync(join(tree, "lib/core/credits-service.js"), "export function poolRouteCredits() { return null; }");
    writeFileSync(join(tree, "lib/channel-registry.js"), "export function readRegistry() { return { explicit: true }; }");
    writeFileSync(
      join(tree, "lib/index.js"),
      `export function apply() { console.log("ACCEPT_RESULT:" + JSON.stringify({ exit: "failed", reason: "apply", denied: 0, pad: "x".repeat(${padLen}) })); process.exit(1); }`,
    );
    return tree;
  };
  const run = { id: "E-B-idle-r1", tree: "B", scenario: "E", load: "idle", round: 1 };

  const tree40 = makeMock(40000);
  const ok40 = await runOne(run, tree40, { sha: PINS.B, digest: treeDigest(tree40) }, { mode: "full", duration: 120, timeoutMs: 5000 });
  assert.equal(ok40.ok, false);
  assert.equal(ok40.error, "apply");

  const tree270 = makeMock(270000);
  const bad270 = await runOne(run, tree270, { sha: PINS.B, digest: treeDigest(tree270) }, { mode: "full", duration: 120, timeoutMs: 5000 });
  assert.equal(bad270.ok, false);
  assert.equal(bad270.error, "protocol");
});

test("R3 real short smoke E-idle and T-calendar pass cleanly with early watch-stop", async (t) => {
  const tree = exportTree(t, "B");
  const digest = treeDigest(tree);
  for (const [scenario, load, reqs, total, expiry] of [
    ["E", "idle", 0, null, null],
    ["T", "calendar", 44, 80, [19, 27, 32]],
  ]) {
    const run = { id: [scenario, "B", load].join("-"), tree: "B", scenario, load };
    const outcome = await runOne(run, tree, { sha: PINS.B, digest }, { mode: "smoke", duration: 1.5 });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    assert.equal(outcome.result.counters.requests, reqs);
    assert.equal(outcome.result.observed.total, total);
    assert.deepEqual(outcome.result.observed.expiry, expiry);
  }
});
