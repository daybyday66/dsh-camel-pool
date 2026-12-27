import { spawn } from "node:child_process";
import { join } from "node:path";
import { ensure, HERE } from "./identity.mjs";
import { createSandbox } from "./sandbox.mjs";
import { seed } from "./fixtures.mjs";
import { createGate } from "./metrics.mjs";

const times = ["importMs", "applyMs", "adapterMs", "firstStatusMs", "statusAtMs", "cpuMs", "peakRssMiB", "firstModelMs"];
const counts = ["loadSamples", "loadExpected", "loadGaps", "loadFailures", "denied", "connections", "warnings", "errors"];
const counterNames = ["requests", "status", "statusOk", "calendar", "failures"];
const columns = ["id", "tree", "scenario", "load", "sha", "digest", "exit", "cleaned", "firstModelReason",
  "counters", ...times, ...counts];
const stages = new Set(["sandbox", "identity", "guard", "stub", "import", "apply", "adapter", "settings",
  "status", "fixture", "load", "cleanup", "isolation", "host"]);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const failed = (error, denied = 0) => ({ ok: false, error, denied });

// 不将期望标签覆盖在返回值上，也不把未经检查的额外字段写入报告。
export function validateResult(row, run, identity, duration) {
  const check = (ok) => ensure(ok, "ERR_RESULT");
  for (const key of ["id", "tree", "scenario", "load"]) check(row[key] === run[key]);
  check(row.sha === identity.sha && row.digest === identity.digest && row.exit === "ok" && row.cleaned === true);
  check(Object.keys(row).length === columns.length);
  createGate({ sha: identity.sha, columns }).accept(row);
  check(times.every((key) => row[key] === null || row[key] >= 0));
  check(row.peakRssMiB > 0 && row.statusAtMs >= row.adapterMs && row.statusAtMs >= row.firstStatusMs);
  check(run.scenario === "E" ? row.firstModelMs === null && row.firstModelReason === "empty"
    : row.firstModelMs !== null && row.firstModelReason === "observed");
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

function decode(stdout, code, run, identity, duration) {
  const prefix = "ACCEPT_RESULT:";
  const lines = stdout.split(/\r?\n/).filter(Boolean);
  if (lines.length !== 1 || !lines[0].startsWith(prefix)) return failed("protocol");
  try {
    const row = JSON.parse(lines[0].slice(prefix.length));
    if (row.exit === "failed" && stages.has(row.reason) && count(row.denied)) return failed(row.reason, row.denied);
    if (code !== 0) return failed("exit");
    return { ok: true, result: validateResult(row, run, identity, duration) };
  } catch {
    return failed("protocol");
  }
}

function spawnWorker(box, run, tree, identity, duration, timeoutMs) {
  const args = ["--permission", ...[HERE, tree, box.root].map((dir) => "--allow-fs-read=" + dir),
    "--allow-fs-write=" + box.root, join(HERE, "worker.mjs"), tree, run.tree, run.scenario, run.load, String(duration)];
  return new Promise((resolve) => {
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
      if (stdout.length + chunk.length > 16384) stop("protocol");
      else stdout += chunk;
    });
    // 错误栈可能包含目录、URL 或凭据。仅保存故障类别。
    child.stderr.on("data", () => { failure ??= "stderr"; });
    child.once("error", () => { failure ??= "spawn"; });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) failure ??= "signal";
      resolve(failure ? failed(failure) : decode(stdout, code, run, identity, duration));
    });
  });
}

export async function runOne(run, tree, identity, { duration, timeoutMs = duration * 1000 + 20000 }) {
  const box = createSandbox(run);
  let outcome;
  try {
    seed(run.scenario, { sandbox: box });
    outcome = await spawnWorker(box, run, tree, identity, duration, timeoutMs);
  } catch {
    outcome = failed("sandbox");
  } finally {
    box.dispose();
  }
  return box.errors.length ? failed("cleanup") : outcome;
}
