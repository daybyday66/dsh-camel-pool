// M7.1-R3: 正式 60 轮 × 120 秒编排、rig 摘要、原始分轮归档和性能摘要导出。
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { ensure } from "./identity.mjs";

export const FULL_DURATION_SECONDS = 120;
export const FULL_WINDOWS = 120;
export const FULL_BATCH_SECONDS = Object.freeze([5, 35, 65, 95]);
export const FULL_CHAT_SECOND = 15;
export const FULL_TIMEOUT_MARGIN_MS = 30_000;

const round3 = (n) => Math.round(n * 1000) / 1000;
const profiles = ["E", "T"];
const loads = ["idle", "replay", "calendar"];

export function fullMatrix() {
  const runs = [];
  for (const profile of profiles) {
    for (const load of loads) {
      for (let round = 1; round <= 5; round++) {
        for (const side of round % 2 ? ["A", "B"] : ["B", "A"]) {
          runs.push({
            id: [profile, side, load, "r" + round].join("-"),
            tree: side,
            scenario: profile,
            load,
            round,
          });
        }
      }
    }
  }
  return runs;
}

export function defaultTimeoutMs(duration, mode) {
  return duration * 1000 + (mode === "full" ? FULL_TIMEOUT_MARGIN_MS : 20_000);
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

// rig 不含被测源码 SHA、绝对路径、凭据、时间戳或具体轮次。
export function computeRig({
  harness,
  mode,
  durationSeconds,
  schedule,
  fixtures,
  observation,
  dependencies,
  node,
  platform,
  arch,
  machineGroup = process.env.DSH_ACCEPTANCE_MACHINE_GROUP || `${platform}-${arch}-cpu${cpus().length}`,
} = {}) {
  ensure(typeof harness === "string" && /^[0-9a-f]{64}$/.test(harness), "ERR_RIG");
  ensure(typeof machineGroup === "string" && /^[A-Za-z0-9._-]{1,48}$/.test(machineGroup), "ERR_RIG");
  ensure(typeof mode === "string" && mode.length > 0, "ERR_RIG");
  ensure(Number.isFinite(durationSeconds) && durationSeconds > 0, "ERR_RIG");
  ensure(typeof node === "string" && node.length > 0, "ERR_RIG");
  ensure(typeof platform === "string" && platform.length > 0, "ERR_RIG");
  ensure(typeof arch === "string" && arch.length > 0, "ERR_RIG");
  const payload = canonicalize({
    arch,
    dependencies,
    durationSeconds,
    fixtures,
    harness,
    machineGroup,
    mode,
    node,
    observation,
    platform,
    schedule,
  });
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function toPerformanceRow(row, run, rig) {
  const windows = row.stats.windows;
  const windowCpuMs = round3(windows.reduce((sum, w) => sum + w.cpuMs, 0));
  const lastAt = windows[windows.length - 1].at;
  return {
    side: run.tree,
    profile: run.scenario,
    load: run.load,
    round: run.round,
    sha: row.sha,
    rig,
    windows: windows.length,
    durationMs: round3(lastAt),
    applyMs: round3(row.applyMs),
    adapterMs: round3(row.adapterMs),
    mountedMs: round3(row.mountedMs),
    cpuMs: windowCpuMs,
    peakCpuMs: round3(row.stats.peakCpuMs),
    loopP99Ms: round3(row.stats.loopP99Ms),
    peakRssMiB: round3(row.peakRssMiB),
    registryReads: row.stats.io.registryReads,
    authScans: row.stats.io.authScans,
    modelCalls: row.observed.modelCalls,
    probeCalls: row.observed.probeCalls,
    firstStatusMs: row.firstStatusMs === null ? null : round3(row.firstStatusMs),
    firstModelMs: row.firstModelMs === null ? null : round3(row.firstModelMs),
    firstChunkMs: row.firstChunkMs === null ? null : round3(row.firstChunkMs),
  };
}

export function buildPerformance({ a, b, rig, entries }) {
  ensure(typeof a === "string" && typeof b === "string" && a !== b, "ERR_PERFORMANCE");
  ensure(typeof rig === "string" && /^[0-9a-f]{64}$/.test(rig), "ERR_PERFORMANCE");
  ensure(Array.isArray(entries) && entries.length === 60, "ERR_PERFORMANCE");
  const seen = new Set();
  const runs = entries.map(({ run, row }) => {
    const cell = [run.scenario, run.load, run.round, run.tree].join(".");
    ensure(!seen.has(cell), "ERR_DUPLICATE_RUN");
    seen.add(cell);
    return toPerformanceRow(row, run, rig);
  });
  return { schema: 1, a, b, rig, runs };
}

function toJsonl(items) {
  return items.length ? items.map((item) => JSON.stringify(item)).join("\n") + "\n" : "";
}

export function writeRawRound(outDir, run, outcome, meta) {
  const dir = join(outDir, "raw", run.id);
  mkdirSync(dir, { recursive: true });
  const write = (name, text) => writeFileSync(join(dir, name), text, { flag: "wx", encoding: "utf8" });

  const metadata = {
    runId: run.id,
    side: run.tree,
    profile: run.scenario,
    load: run.load,
    round: run.round,
    sha: meta.sha,
    digest: meta.digest,
    rig: meta.rig,
    harness: meta.harness,
    node: meta.node,
    platform: meta.platform,
    arch: meta.arch,
    dependencies: meta.dependencies ?? null,
    observation: meta.observation,
    performance: true,
  };
  write("metadata.json", JSON.stringify(metadata, null, 2) + "\n");

  if (!outcome.ok) {
    const partial = outcome.partial;
    if (partial) {
      const events = Object.entries(partial.timeline ?? {})
        .filter(([, atMs]) => Number.isFinite(atMs))
        .sort((a, b) => a[1] - b[1])
        .map(([event, atMs]) => ({ runId: run.id, event, atMs }));
      const windows = Array.isArray(partial.windows) ? partial.windows : [];
      const resources = [];
      if (partial.initial) resources.push({ runId: run.id, phase: "initial", ...partial.initial, cumulativeTcpConnects: null, pendingProbes: null });
      if (partial.final) resources.push({ runId: run.id, phase: "final", ...partial.final, cumulativeTcpConnects: null, pendingProbes: null });
      if (partial.quiet) resources.push({ runId: run.id, phase: "quiet", ...partial.quiet, cumulativeTcpConnects: null, pendingProbes: null });
      write("events.jsonl", toJsonl(events));
      write("windows.jsonl", toJsonl(windows.map((w, i) => ({ runId: run.id, index: i + 1, ...w }))));
      write("resources.jsonl", toJsonl(resources));
    }
    write("outcome.json", JSON.stringify({
      runId: run.id,
      ok: false,
      exitCode: outcome.exitCode ?? null,
      signal: outcome.signal ?? null,
      unhandledRejections: outcome.unhandledRejections ?? 0,
      reason: outcome.error,
      denied: outcome.denied ?? 0,
      gap: outcome.gap ?? null,
      gaps: partial?.gaps ?? [],
      warmAtMs: partial?.warmAtMs ?? null,
      firstObservableMs: partial?.firstObservableMs ?? null,
      sampleStartMs: partial?.sampleStartMs ?? null,
      beforeImportCpuMs: partial?.beforeImportCpuMs ?? null,
      elapsedMs: outcome.elapsedMs ?? null,
      stdoutBytes: outcome.stdoutBytes ?? null,
      performance: false,
    }, null, 2) + "\n");
    return dir;
  }

  const row = outcome.result;
  const windowCpuMs = round3(row.stats.windows.reduce((sum, w) => sum + w.cpuMs, 0));
  const events = Object.entries(row.timeline)
    .sort((a, b) => a[1] - b[1])
    .map(([event, atMs]) => ({ runId: run.id, event, atMs }));
  for (const task of row.schedule) {
    events.push({ runId: run.id, event: "batch:" + task.kind, scheduledAt: task.scheduledAt, actualAt: task.actualAt, endAt: task.end });
  }
  const resources = [
    { runId: run.id, phase: "initial", ...row.stats.initial, cumulativeTcpConnects: 0, pendingProbes: 0 },
    { runId: run.id, phase: "final", ...row.stats.final, cumulativeTcpConnects: row.connections, pendingProbes: row.observed.pending },
    { runId: run.id, phase: "quiet", ...row.stats.quiet, cumulativeTcpConnects: row.connections, pendingProbes: 0 },
  ];
  write("events.jsonl", toJsonl(events));
  write("windows.jsonl", toJsonl(row.stats.windows.map((w, i) => ({ runId: run.id, index: i + 1, ...w }))));
  write("resources.jsonl", toJsonl(resources));
  write("outcome.json", JSON.stringify({
    runId: run.id,
    ok: true,
    exit: row.exit,
    exitCode: outcome.exitCode ?? 0,
    signal: outcome.signal ?? null,
    unhandledRejections: 0,
    cleaned: row.cleaned,
    denied: row.denied,
    warnings: row.warnings,
    errors: row.errors,
    cumulativeTcpConnects: row.connections,
    counters: row.counters,
    observed: row.observed,
    elapsedMs: outcome.elapsedMs ?? null,
    stdoutBytes: outcome.stdoutBytes ?? null,
    firstObservableMs: row.stats.firstObservableMs,
    sampleStartMs: row.stats.sampleStartMs,
    beforeImportCpuMs: row.stats.beforeImportCpuMs,
    windowCpuMs,
    tailCpuMs: row.stats.tailCpuMs,
    totalCpuMs: row.cpuMs,
    cpuMs: row.cpuMs,
    peakCpuMs: row.stats.peakCpuMs,
    loopP99Ms: row.stats.loopP99Ms,
    loopSamples: row.stats.loopSamples,
    peakRssMiB: row.peakRssMiB,
    warmAtMs: row.warmAtMs,
    firstModelMs: row.firstModelMs,
    firstStatusMs: row.firstStatusMs,
    firstChunkMs: row.firstChunkMs,
    io: row.stats.io,
    gaps: row.stats.gaps,
    firstModelReason: row.firstModelReason,
    firstStatusReason: row.firstStatusReason,
    firstChunkReason: row.firstChunkReason,
    warmAtReason: row.warmAtReason,
    performance: true,
  }, null, 2) + "\n");
  return dir;
}
