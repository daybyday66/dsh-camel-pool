import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createSandbox } from "../lib/sandbox.mjs";
import { seed } from "../lib/fixtures.mjs";
import { createHost } from "../lib/fake-host.mjs";
import { createSampler } from "../lib/sampler.mjs";
import * as metrics from "../lib/metrics.mjs";
import * as sampling from "../lib/sampler.mjs";
import { PINS } from "../lib/identity.mjs";
import { matrix, runOne, treeDigest, validateResult } from "../run.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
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
async function measure(tree, scenario, load, fault) {
  const run = { id: [scenario, "B", load, fault].filter(Boolean).join("-"), tree: "B", scenario, load, fault };
  const identity = { sha: PINS.B, digest: treeDigest(tree) };
  const outcome = await runOne(run, tree, identity, { mode: "smoke", duration: 1.5 });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return { row: outcome.result, run, identity };
}

test("R2 T starts explicitly empty, not three static custom entries; X is one fault per worker", (t) => {
  const box = sandbox(t);
  const fixture = seed("T", { sandbox: box });
  assert.deepEqual(box.readJson("dsh-home", "connect-channels.json").channels, []);
  assert.deepEqual(fixture.expect.totals, [19, 27, 32]);
  assert.throws(() => seed("X", { sandbox: box, fault: "all" }));
});

test("R2 duplicate adapter registration never rewrites the first observation", async () => {
  const host = createHost();
  try {
    host.ctx.llm.registerAdapter(["dsh-pool"], {});
    const first = host.adapterAt();
    host.ctx.llm.registerAdapter(["dsh-pool"], {});
    assert.equal(host.adapterAt(), first);
    assert.equal(host.registrations(), 2);
  } finally { await host.release(); }
});

test("R2 nonzero clock origin, duplicate ticks and disposed marks", () => {
  let time = 700;
  const clock = createSampler({ clock: () => time });
  time = 1700;
  assert.equal(clock.tick(1000), true);
  assert.equal(clock.tick(1000), false);
  assert.deepEqual(clock.snapshot().samples, [{ scheduledAt: 1000, at: 1000 }]);
  clock.dispose();
  assert.equal(clock.markOnce("late"), false);
});

test("R2 cumulative CPU since origin, one-second peak and missed window evidence", () => {
  const meter = sampling.createWindows();
  meter.observe(1000, { user: 3000, system: 2000 });
  meter.observe(2000, { user: 4000, system: 2000 });
  assert.equal(meter.total(), 6);
  assert.equal(meter.peak(), 5);
  meter.observe(4200, { user: 9000, system: 2000 });
  assert.equal(meter.gaps[0].scheduledAt, 3000);
  assert.equal(meter.gaps[0].actualAt, 4200);
  assert.equal(meter.windows.length, 2);
  assert.equal(meter.peak(), null);
});

test("R2 comments, headers, empty deltas and DONE do not count as content", async () => {
  const chunks = [": ping\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"\"}}]}\n\n",
    "data: {\"choices\":[{\"delta\":{\"content\":\"", "reply\"}}]}\n\ndata: [DONE]\n\n"];
  let at = 10;
  const frames = async function* () {
    for (const s of chunks) { at += 10; yield Buffer.from(s); }
  };
  const result = await metrics.readStream(frames(), () => at);
  assert.equal(result.contentAtMs, 40);
  await assert.rejects(metrics.readStream([Buffer.from("data: [DONE]\n\n")]));
  await assert.rejects(metrics.readStream([Buffer.from(chunks.join("").split("data: [DONE]")[0])]));
});

test("R2 real E idle never pre-polls and distinguishes missing measurements", async (t) => {
  const { row } = await measure(exportTree(t, "B"), "E", "idle");
  assert.equal(row.counters.requests, 0);
  for (const key of ["firstStatus", "firstChunk", "firstModel"]) {
    assert.equal(row[key + "Ms"], null);
    assert.ok(row[key + "Reason"]);
  }
  assert.equal(row.connections, 0);
  assert.ok(row.adapterMs <= row.timeline.applyEnd && row.adapterMs >= row.timeline.applyStart);
  assert.ok(row.mountedMs >= row.adapterMs);
  assert.ok(row.stats.io.registryReads > 0);
  assert.ok(row.stats.windows.length >= 1 && row.stats.peakCpuMs > 0 && row.stats.loopP99Ms > 0);
});

test("R2 real T through plugin.apply, panel, calendar and shim validates observations, not fixture metadata", async (t) => {
  const { row, run, identity } = await measure(exportTree(t, "B"), "T", "calendar");
  assert.equal(row.observed.total, 80);
  assert.deepEqual(row.observed.expiry, [19, 27, 32]);
  assert.deepEqual(row.observed.keys, ["virt-a", "virt-b", "virt-c"]);
  assert.equal(row.observed.chatHits, 1);
  assert.ok(row.observed.modelCalls >= 3 && row.observed.probeCalls >= 3);
  assert.ok(row.observed.probeCalls === row.observed.creditHits);
  assert.ok(row.firstChunkMs > 0 && row.firstModelMs > row.adapterMs);
  assert.ok(row.timeline.headers <= row.timeline.content && row.timeline.content <= row.timeline.streamEnd);
  assert.ok(row.warmAtMs >= row.mountedMs);
  assert.equal(row.counters.requests, 44);
  assert.equal(row.counters.calendar, 4);
  assert.equal(row.counters.statusOk, 4);
  for (const bad of [
    { firstChunkMs: null }, { firstModelMs: 0 }, { warmAtMs: 0 }, { mountedMs: 0 },
    { observed: { ...row.observed, total: 79 } }, { observed: { ...row.observed, expiry: [49, 69, 80] } },
    { schedule: row.schedule.map((s, i) => i ? s : { ...s, scheduledAt: s.scheduledAt - 1 }) },
    { timeline: { ...row.timeline, statusStart: row.timeline.status + 1 } },
    { stats: { ...row.stats, windows: row.stats.windows.map(w => ({ ...w, probeCalls: 9999 })) } },
    { stats: { ...row.stats, peakCpuMs: -1 } }, { stats: { ...row.stats, windows: [] } },
    { timeline: { ...row.timeline, content: row.timeline.headers - 1 } },
  ]) assert.throws(() => validateResult({ ...row, ...bad }, run, identity, 1.5));
});

test("R2 X delayed driver cannot be timed at apply, placeholder or other route", async (t) => {
  const { row } = await measure(exportTree(t, "B"), "X", "replay", "lateCredentials");
  assert.ok(row.firstModelMs - row.timeline.driverStart >= 499);
  assert.equal(row.observed.chatHits, 1);
  assert.equal(row.performance, false);
});

test("R2 diagnostics and collector controls cannot enter the twelve smoke cells", () => {
  assert.equal(matrix("smoke").length, 12);
  const cases = matrix("diagnose");
  assert.equal(cases.length, 10);
  for (const tree of ["A", "B"]) {
    const runs = cases.filter(run => run.tree === tree);
    assert.equal(runs.filter(run => run.scenario === "F").length, 1);
    assert.deepEqual(runs.filter(run => run.scenario === "X").map(run => run.fault),
      ["lateCredentials", "refused", "portOccupied", "proxySwitch"]);
  }
  assert.deepEqual(matrix("calibrate").map(r => r.collection), ["off", "on", "off", "on"]);
});

test("R2 fs observer counts real sync, callback and promise operations once and restores bindings", async (t) => {
  const { observeIO } = await import("../lib/io.mjs");
  const box = sandbox(t);
  const file = box.writeJson({}, "dsh-home", "connect-channels.json");
  const auth = join(box.dirs.dshHome, "connect-auth");
  fs.mkdirSync(auth);
  const original = readFileSync;
  const io = observeIO(box.dirs.dshHome);
  try {
    assert.throws(() => observeIO(box.dirs.dshHome));
    readFileSync(file);
    await fs.promises.readFile(file);
    await new Promise((resolve, reject) => fs.readFile(file, error => error ? reject(error) : resolve()));
    fs.readdirSync(auth);
    await fs.promises.readdir(auth);
    await assert.rejects(fs.promises.readFile(join(auth, "absent")));
    assert.equal(io.snapshot().registryReads, 3);
    assert.equal(io.snapshot().bytes, 6);
    assert.equal(io.snapshot().authScans, 2);
    assert.equal(io.snapshot().pending, 0);
    assert.equal(io.snapshot().failures, 1);
  } finally { io.dispose(); io.dispose(); }
  assert.equal(readFileSync, original);
  readFileSync(file);
  assert.equal(io.snapshot().registryReads, 3);
});

test("R2 late batches preserve timestamps without catch-up requests", async () => {
  const { replay } = await import("../lib/load.mjs");
  let calls = 0;
  await assert.rejects(replay({ idle: false, calendar: false, start: performance.now() - 2000,
    durationMs: 1500, batch() { calls++; } }), error => {
    assert.equal(error.code, "gap");
    assert.ok(error.gap.actualAt - error.gap.scheduledAt >= 100);
    assert.equal(error.gap.kind, "load");
    return true;
  });
  assert.equal(calls, 0);
});

test("R2 CPU windows reject cumulative regression and do not cap multi-core usage", () => {
  const meter = sampling.createWindows();
  meter.observe(1002, { user: 1500000, system: 250000 });
  assert.equal(meter.peak(), 1750);
  assert.throws(() => meter.observe(2010, { user: 1000, system: 2000 }));
});
