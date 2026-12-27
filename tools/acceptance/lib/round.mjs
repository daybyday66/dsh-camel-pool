import { spawn } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { ensure, HERE } from "./identity.mjs";
import { createSandbox } from "./sandbox.mjs";
import { validateMeasurement, stages as measurementStages } from "./validation.mjs";
import { defaultTimeoutMs } from "./full.mjs";
import { inspectHostDeps } from "./host-deps.mjs";
import { seed } from "./fixtures.mjs";
import { createGate } from "./metrics.mjs";

export { defaultTimeoutMs };

const times = ["importMs", "applyMs", "adapterMs", "firstStatusMs", "statusAtMs", "cpuMs", "peakRssMiB", "firstModelMs"];
const counts = ["loadSamples", "loadExpected", "loadGaps", "loadFailures", "denied", "connections", "warnings", "errors"];
const counterNames = ["requests", "status", "statusOk", "calendar", "failures"];
const columns = ["id", "tree", "scenario", "load", "sha", "digest", "exit", "cleaned", "firstModelReason",
  "counters", ...times, ...counts];
const stages = new Set(["sandbox", "identity", "guard", "stub", "import", "apply", "adapter", "settings",
  "status", "fixture", "load", "cleanup", "isolation", "host", "unhandled", ...measurementStages]);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const failed = (error, denied = 0) => ({ ok: false, error, denied, exitCode: null, signal: null, unhandledRejections: 0 });
const PARTIAL_KEYS = ["timeline", "windows", "gaps", "initial", "final", "quiet", "firstObservableMs", "sampleStartMs", "beforeImportCpuMs", "warmAtMs"];

// 不将期望标签覆盖在返回值上，也不把未经检查的额外字段写入报告。
export function validateResult(row, run, identity, duration, mode = run.round ? "full" : "smoke") {
  const check = (ok) => ensure(ok, "ERR_RESULT");
  for (const key of ["id", "tree", "scenario", "load"]) check(row[key] === run[key]);
  check(row.sha === identity.sha && row.digest === identity.digest && row.exit === "ok" && row.cleaned === true);
  if (row.timeline) return validateMeasurement(row, run, duration, mode);
  check(Object.keys(row).length === columns.length);
  createGate({ sha: identity.sha, columns }).accept(row);
  check(times.every((key) => row[key] === null || row[key] >= 0));
  check(row.peakRssMiB > 0 && row.statusAtMs >= row.adapterMs && row.statusAtMs >= row.firstStatusMs);
  check(run.scenario === "E" && row.firstModelMs === null && row.firstModelReason === "empty");
  check(counts.every((key) => count(row[key])));
  check(!row.connections && !row.errors && !row.denied && !row.loadGaps && !row.loadFailures);
  const idle = run.load === "idle";
  check(row.loadSamples === row.loadExpected && (idle ? row.loadSamples === 0 : row.loadSamples > 0));
  if (duration !== undefined && !idle) check(row.loadExpected === Math.ceil(duration * 1000 / 100) - 1);
  const c = row.counters;
  check(Object.keys(c).length === counterNames.length && counterNames.every((key) => count(c[key])));
  check(!c.failures && c.requests === row.loadSamples + 2 && c.status === c.statusOk &&
    c.statusOk === 1 + (run.load === "replay" ? row.loadSamples : 0) &&
    c.calendar === (run.load === "calendar" ? row.loadSamples : 0));
  return row;
}

function decode(stdout, code, run, identity, duration, mode) {
  const prefix = "ACCEPT_RESULT:";
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1 || !lines[0].startsWith(prefix)) return failed("protocol");
  try {
    const row = JSON.parse(lines[0].slice(prefix.length));
    if (row.exit === "failed" && stages.has(row.reason) && count(row.denied)) {
      const outcome = failed(row.reason, row.denied);
      outcome.unhandledRejections = count(row.unhandledRejections) ? row.unhandledRejections : 0;
      if (row.reason === "gap" && row.gap) {
        const { kind, scheduledAt, actualAt } = row.gap;
        if (["load", "cpu"].includes(kind) && Number.isFinite(scheduledAt) && Number.isFinite(actualAt) && actualAt > scheduledAt) {
          outcome.gap = { kind, scheduledAt, actualAt, lateMs: actualAt - scheduledAt };
        }
      }
      if (mode === "full" && row.partial && typeof row.partial === "object" && !Array.isArray(row.partial)) {
        const partial = {};
        for (const key of PARTIAL_KEYS) {
          if (Object.hasOwn(row.partial, key)) partial[key] = row.partial[key];
        }
        outcome.partial = partial;
      }
      return outcome;
    }
    if (code !== 0) return failed("exit");
    if ((mode !== "isolate") !== Boolean(row.timeline)) return failed("protocol");
    return { ok: true, result: validateResult(row, run, identity, duration, mode) };
  } catch {
    return failed("protocol");
  }
}

function spawnWorker(box, run, tree, identity, duration, timeoutMs, mode, hostDepsDir) {
  const args = ["--permission", ...[HERE, tree, box.root].map((dir) => "--allow-fs-read=" + dir),
    "--allow-fs-write=" + box.root, join(HERE, "worker.mjs"), tree, run.tree, run.scenario, run.load, String(duration), mode, run.fault ?? "", run.collection ?? ""];
  let transportEntry = "";
  if (mode === "full") {
    const deps = inspectHostDeps(hostDepsDir);
    args.splice(1, 0, "--allow-fs-read=" + deps.dir);
    transportEntry = deps.dir;
  } else if (run.fault === "proxySwitch") {
    // 只有这一个独立故障进程需要宿主传输包。不能把整个宿主目录交给 worker。
    const base = process.env.DSH_HOST_DEPS_DIR;
    ensure(isAbsolute(base ?? ""), "ERR_HOST_SOURCE");
    const dir = join(realpathSync(base), "undici");
    const entry = join(dir, "index.js");
    ensure(realpathSync(entry) === entry && JSON.parse(readFileSync(join(dir, "package.json"))).version === "8.12.4", "ERR_HOST_SOURCE");
    args.splice(1, 0, "--allow-fs-read=" + dir);
    transportEntry = entry;
  }
  args.push(transportEntry, run.round ? String(run.round) : "");
  const maxStdout = mode === "full" ? 262144 : 16384;
  return new Promise((resolve) => {
    const spawned = performance.now();
    const child = spawn(process.execPath, args, {
      cwd: box.dirs.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...box.env, DSH_POOL_SHIM_TOKEN: "random", DSH_ACCEPTANCE_DIGEST: identity.digest },
    });
    let stdout = "";
    let failure;
    const stop = (reason) => {
      failure ??= reason;
      child.kill();
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (stdout.length + chunk.length > maxStdout) stop("protocol");
      else stdout += chunk;
    });
    // 错误栈可能包含目录、URL 或凭据。仅保存故障类别。
    child.stderr.on("data", () => { failure ??= "stderr"; });
    child.once("error", () => { failure ??= "spawn"; });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) failure ??= "signal";
      const outcome = failure ? failed(failure) : decode(stdout, code, run, identity, duration, mode);
      outcome.exitCode = code ?? null;
      outcome.signal = signal ?? null;
      outcome.elapsedMs = performance.now() - spawned;
      if (mode === "full") outcome.stdoutBytes = Buffer.byteLength(stdout, "utf8");
      resolve(outcome);
    });
  });
}

export async function runOne(run, tree, identity, { duration, mode = "isolate", timeoutMs = defaultTimeoutMs(duration, mode), hostDepsDir }) {
  const box = createSandbox(run);
  let outcome;
  try {
    seed(run.scenario, { sandbox: box, fault: run.fault });
    outcome = await spawnWorker(box, run, tree, identity, duration, timeoutMs, mode, hostDepsDir);
  } catch (error) {
    outcome = failed(error.code === "ERR_HOST_SOURCE" ? "host-source" : "sandbox");
  } finally {
    box.dispose();
  }
  return box.errors.length ? failed("cleanup") : outcome;
}
