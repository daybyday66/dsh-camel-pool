import { ensure } from "./identity.mjs";
import { wallets } from "./fixtures.mjs";

export const stages = ["measure", "registry", "gap", "unexpectedRoute", "chat", "model", "provider",
  "routes", "total", "kind", "refusal", "balance", "group", "expiry", "package", "panel", "readonly",
  "mounted", "warm", "hits", "collision", "proxy", "ERR_MODULE_NOT_FOUND", "ERR_ACCESS_DENIED"];

const check = value => ensure(value, "ERR_RESULT");
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const number = n => Number.isFinite(n) && n >= 0;
const count = n => Number.isSafeInteger(n) && n >= 0;
const ordered = (...values) => values.every((n, i) => number(n) && (!i || n >= values[i - 1]));
function fields(object, names, optional = "") {
  const keys = names.split(" ");
  const allowed = new Set([...keys, ...optional.split(" ").filter(Boolean)]);
  check(keys.every(k => Object.hasOwn(object, k)) && Object.keys(object).every(k => allowed.has(k)));
}
function counters(object, names) {
  fields(object, names);
  check(Object.values(object).every(count));
}
function io(value) {
  counters(value, "registryReads authScans reads bytes stats writes failures pending");
}
function memory(value) {
  check(number(value.rssMiB) && value.rssMiB > 0 && number(value.heapMiB));
}

function validateStats(s, enabled, row, formal) {
  fields(s, "enabled firstObservableMs sampleStartMs beforeImportCpuMs endMs cpuMs tailCpuMs peakCpuMs windows gaps loopP99Ms loopSamples initial final quiet peakRssMiB io");
  check(s.enabled === enabled && Array.isArray(s.gaps) && !s.gaps.length && Array.isArray(s.windows));
  if (formal) check(enabled === true);
  check(number(s.cpuMs) && number(s.tailCpuMs) && s.firstObservableMs > 0 && s.sampleStartMs < 1000);
  check(ordered(s.firstObservableMs, s.sampleStartMs, row.timeline.importStart) && ordered(s.beforeImportCpuMs, s.cpuMs));
  for (const snapshot of [s.initial, s.final, s.quiet]) {
    fields(snapshot, "rssMiB heapMiB");
    memory(snapshot);
  }
  check(s.peakRssMiB === Math.max(...[s.initial, s.final, ...s.windows].map(w => w.rssMiB)));
  if (!enabled) {
    check(s.io === null && s.loopP99Ms === null && s.peakCpuMs === null && !s.windows.length && s.loopSamples === 0);
    return;
  }
  check(count(s.loopSamples) && s.loopSamples > 0 && number(s.loopP99Ms) && s.loopP99Ms > 0);
  if (formal) {
    check(s.windows.length === 120 && s.endMs >= 120000);
    check(s.windows[119].scheduledAt === 120000 && s.windows[119].at >= 120000 && s.windows[119].at <= 120500);
  } else {
    check(s.windows.length > 0 && s.windows.length === Math.floor(s.endMs / 1000));
  }
  let start = 0, cpu = 0;
  let previous = { modelCalls: 0, probeCalls: 0, requests: 0, io: {} };
  for (const [index, w] of s.windows.entries()) {
    fields(w, "start scheduledAt at cpuMs rssMiB heapMiB io modelCalls probeCalls pending requests");
    check(w.start === start && w.scheduledAt === (index + 1) * 1000 && ordered(start, w.scheduledAt, w.at, s.endMs));
    check(w.at - w.scheduledAt <= 500 && number(w.cpuMs));
    check([w.modelCalls, w.probeCalls, w.pending, w.requests].every(count));
    memory(w);
    io(w.io);
    check(ordered(previous.modelCalls, w.modelCalls, row.observed.modelCalls));
    check(ordered(previous.probeCalls, w.probeCalls, row.observed.probeCalls));
    check(ordered(previous.requests, w.requests, row.counters.requests));
    for (const key of Object.keys(w.io)) {
      if (key !== "pending") check(ordered(previous.io[key] ?? 0, w.io[key], s.io[key]));
    }
    previous = w;
    start = w.at;
    cpu += w.cpuMs;
  }
  check(s.peakCpuMs === Math.max(...s.windows.map(w => w.cpuMs)) && Math.abs(cpu + s.tailCpuMs - s.cpuMs) < 0.001);
  if (formal) check(s.peakCpuMs <= cpu + 0.001);
  io(s.io);
  check(s.io.registryReads > 0 && s.io.pending === 0);
}

function validateTimeline(row, duration, idle, streaming, formal) {
  const t = row.timeline;
  const end = row.stats.endMs;
  fields(t, "importStart importEnd registerStart registerEnd applyStart applyEnd mounted releaseStart releaseEnd quiet",
    "driverStart warm model statusStart status chatStart headers content streamEnd");
  check(ordered(end, t.releaseStart, t.releaseEnd, t.quiet));
  check(Object.values(t).every(n => number(n) && n <= t.quiet));
  check(ordered(row.stats.firstObservableMs, t.importStart, t.importEnd, t.registerStart, t.registerEnd,
    t.applyStart, row.adapterMs, t.applyEnd, t.mounted, end));
  check(row.importMs === t.importEnd - t.importStart && row.applyMs === t.applyEnd - t.applyStart);
  check(row.mountedMs === t.mounted && (duration === undefined || end >= (formal ? duration * 1000 : t.applyEnd + duration * 1000)));
  if (row.scenario === "F") check(!("warm" in t) && row.warmAtMs === null && row.warmAtReason === "defaults");
  else check(ordered(t.mounted, t.warm, end) && row.warmAtMs === t.warm && row.warmAtReason === "observed");
  if (idle) {
    check(row.firstStatusMs === null && row.firstStatusReason === "idle" && row.statusAtMs === null);
    check(!("statusStart" in t || "status" in t));
  } else {
    check(ordered(t.applyEnd, t.statusStart, t.status, end) && row.statusAtMs === t.status && row.firstStatusReason === "observed");
    check(row.firstStatusMs > 0 && row.firstStatusMs === t.status - t.statusStart);
  }
  if (streaming) {
    check(ordered(row.adapterMs, t.driverStart, t.model, t.chatStart, t.headers, t.content, t.streamEnd, end));
    check(row.firstModelMs === t.model && row.firstChunkMs === t.content - t.chatStart && row.firstChunkMs > 0);
    check(row.firstModelReason === "observed" && row.firstChunkReason === "observed");
    if (row.fault === "lateCredentials") check(t.model - t.driverStart >= 499);
  } else {
    const why = idle ? "idle" : row.fault === "refused" ? "refused" : "empty";
    check(row.firstModelMs === null && row.firstChunkMs === null && row.firstModelReason === why && row.firstChunkReason === why);
    check(!["model", "chatStart", "headers", "content", "streamEnd"].some(k => k in t));
  }
  const jobs = idle ? [] : Array(4).fill(row.load);
  if (streaming) jobs.splice(1, 0, "chat");
  check(equal(row.schedule.map(task => task.kind), jobs));
  let previous = t.applyEnd;
  const formalBatches = [5000, 35000, 65000, 95000];
  const first = row.fault === "lateCredentials" ? 0.5 : 0.2;
  const interval = (0.88 - first) / 3;
  let batch = 0;
  for (const task of row.schedule) {
    fields(task, "kind scheduledAt actualAt end");
    check(ordered(t.applyEnd, task.scheduledAt, task.actualAt, task.end, end) && task.actualAt >= previous);
    check(task.actualAt - task.scheduledAt <= 100);
    const index = task.kind === "chat" ? 0.5 : batch++;
    if (formal) {
      const planned = task.kind === "chat" ? 15000 : formalBatches[index];
      check(Math.abs(task.scheduledAt - planned) < 0.001);
    } else if (duration !== undefined) {
      const planned = t.applyEnd + (first + index * interval) * duration * 1000;
      check(Math.abs(task.scheduledAt - planned) < 0.001);
    }
    if (index === 0) check(ordered(task.actualAt, t.statusStart, t.status, task.end));
    if (task.kind === "chat") check(ordered(task.actualAt, t.chatStart, t.streamEnd, task.end));
    previous = task.end;
  }
}

// 父端独立验算。未测、空表、观测失败与观察器关闭四种情况不可混用。
export function validateMeasurement(row, run, duration, mode = "smoke") {
  const formal = mode === "full";
  fields(row, "id tree scenario load sha digest exit cleaned denied connections warnings errors counters performance fault timeline observed stats schedule importMs applyMs adapterMs mountedMs warmAtMs warmAtReason firstModelMs firstModelReason firstStatusMs firstStatusReason statusAtMs firstChunkMs firstChunkReason cpuMs peakRssMiB");
  const idle = run.load === "idle", calendar = run.load === "calendar";
  const virtual = ["T", "X"].includes(run.scenario), refused = run.fault === "refused";
  const streaming = virtual && !idle && !refused;
  check(row.performance === formal && row.fault === (run.fault ?? null));
  check(row.denied === 0 && row.errors === 0 && count(row.warnings) && count(row.connections));
  check(virtual ? row.connections > 0 : row.connections === 0);
  const c = row.counters;
  counters(c, "requests status statusOk calendar failures");
  check(c.failures === 0 && c.status === c.statusOk && c.status === (idle ? 0 : 4));
  check(c.calendar === (calendar ? 4 : 0) && c.requests === (idle ? 0 : calendar ? 44 : 40));
  const o = row.observed;
  fields(o, "modelCalls probeCalls creditHits chatHits failedProbes pending total keys expiry catalogEvents modelChecks settled explicit collisions", "proxyHits");
  check([o.modelCalls, o.probeCalls, o.creditHits, o.catalogEvents, o.modelChecks].every(count));
  check(o.chatHits === Number(streaming) && o.probeCalls === o.creditHits && o.pending === 0);
  check(o.failedProbes === Number(refused) && o.collisions === Number(run.fault === "portOccupied"));
  check(run.fault === "proxySwitch" ? equal(o.proxyHits, [1, 1]) : !("proxyHits" in o));
  check(o.explicit === (run.scenario !== "F") && o.total === (idle ? null : virtual ? refused ? 31 : 80 : 0));
  check(equal(o.expiry, calendar ? virtual ? [19, 27, 32] : [0, 0, 0] : null));
  const expected = virtual ? wallets.map(w => w.key) : [];
  if (run.scenario === "F") check(Array.isArray(o.keys) && o.keys.every(k => /^[a-z0-9:-]{1,48}$/.test(k)));
  else check(equal(o.keys, expected));
  check(equal(o.settled, expected) && (virtual ? o.probeCalls >= 3 : o.probeCalls === 0));
  check(streaming ? o.modelChecks > 0 && o.modelCalls >= 3 : o.modelChecks === 0);
  validateStats(row.stats, run.collection !== "off", row, formal);
  check(row.cpuMs === row.stats.cpuMs && row.peakRssMiB === row.stats.peakRssMiB);
  validateTimeline(row, duration, idle, streaming, formal);
  return row;
}
