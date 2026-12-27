#!/usr/bin/env node
// 只接受父进程创建的单轮目录。唯一加载插件的进程，自身不创建或删除运行根。
import { firstObservableMs } from "./lib/origin.mjs";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { startObservation } from "./lib/sampler.mjs";
import { pathToFileURL } from "node:url";
import { createHost } from "./lib/fake-host.mjs";
import { measure } from "./lib/measure.mjs";
import { isolate } from "./lib/isolate.mjs";
import { ensure, PINS, treeDigest } from "./lib/identity.mjs";

function checkScope(tree) {
  const env = process.env;
  const root = dirname(process.cwd());
  const permissions = process.permission;
  ensure(permissions && !permissions.has("child") && !permissions.has("worker") &&
    permissions.has("fs.write", root) && !permissions.has("fs.write", tree) &&
    !permissions.has("fs.read", dirname(root)), "scope");
  const dirs = {
    HOME: "home", USERPROFILE: "home", DSH_HOME: "dsh-home", TEMP: "temp", TMP: "temp", TMPDIR: "temp",
    APPDATA: "home/AppData/Roaming", LOCALAPPDATA: "home/AppData/Local", XDG_CONFIG_HOME: "home/.config",
  };
  ensure(realpathSync(process.cwd()) === join(root, "cwd"), "cwd");
  for (const [key, part] of Object.entries(dirs)) ensure(realpathSync(env[key]) === join(root, part), "home");
  ensure(env.DSH_POOL_EXPIRY_REGISTRY === join(root, "dsh-home", "expiry-registry.json") &&
    env.DSH_NO_AUTOSYNC === "1" && env.DSH_POOL_SHIM_TOKEN === "random" && env.DSH_POOL_SHIM_PORT === "0", "env");
}

let stage = "sandbox", failure, gap, host, row, sampler, cleaned = false;
try {
  const [tree, name, scenario, kind, seconds, mode, fault, collection, transport, roundArg] = process.argv.slice(2);
  const durationMs = Number(seconds) * 1000;
  const formal = mode === "full";
  const measuring = ["smoke", "diagnose", "calibrate", "full"].includes(mode);
  if (measuring) sampler = startObservation(collection !== "off", firstObservableMs, { maxWindows: formal ? 120 : Infinity });
  checkScope(tree);
  stage = "identity";
  const roundSuffix = roundArg ? "r" + roundArg : "";
  const id = [scenario, name, kind, fault, collection, roundSuffix].filter(Boolean).join("-");
  const durationOk = formal
    ? ["E", "T"].includes(scenario) && !fault && !collection && /^[1-5]$/.test(roundArg ?? "") && durationMs === 120000
    : mode === "isolate"
      ? scenario === "E" && !roundArg && durationMs > 0 && durationMs <= 10000
      : !roundArg && durationMs >= 1500 && durationMs <= 10000;
  ensure(["A", "B"].includes(name) && ["E", "T", "F", "X"].includes(scenario) && ["idle", "replay", "calendar"].includes(kind) &&
    id === process.env.DSH_ACCEPTANCE_RUN && durationOk, "identity");
  const digest = treeDigest(tree);
  ensure(digest === process.env.DSH_ACCEPTANCE_DIGEST, "digest");

  stage = "guard";
  const timeline = {};
  const events = {};
  host = createHost({
    id, scenario, keepGuard: true,
    onCatalog() { events.catalog?.(); },
    onMount(origin) {
      if (!measuring) return;
      if (events.origin || !host.adapter()) { host.errors.push("mount"); return; }
      host.guard.shim(origin, scenario !== "E" && kind !== "idle");
      events.origin = origin;
      timeline.mounted = performance.now();
    },
  });
  stage = "stub";
  const stub = await import(pathToFileURL(join(tree, "scripts", "_hostdeps-stub.mjs")));
  stub.installHostDepsStub({ force: true });
  const context = { tree, name, scenario, kind, durationMs, id, digest, host };
  if (measuring) {
    stage = "measure";
    const data = await measure({ ...context, mode, sampler, timeline, events, fault, transport });
    if (data.stats.gaps.length) {
      const { scheduledAt, actualAt } = data.stats.gaps[0];
      failure = "gap";
      gap = { kind: "cpu", scheduledAt, actualAt };
    }
    row = { id, sha: PINS[name], digest, tree: name, scenario, load: kind, ...data };
  } else {
    ensure(mode === "isolate" && scenario === "E", "identity");
    ({ row, failure } = await isolate(context));
  }
} catch (error) {
  failure = stage === "measure" ? error.code ?? stage : stage;
  if (failure === "gap") gap = error.gap;
} finally {
  sampler?.dispose();
  try {
    if (row?.timeline) row.timeline.releaseStart = performance.now();
    await host?.release();
    if (row?.timeline) row.timeline.releaseEnd = performance.now();
    cleaned = !!host && !host.errors.includes("cleanup");
    if (host && !cleaned) failure = "cleanup";
  } catch { failure = "cleanup"; }
}

// 等事件循环排空。迟到的拒绝、未处理异常、泄漏句柄和非零退出码仍会被父端判失败。
process.once("beforeExit", () => {
  if (row?.timeline) {
    row.timeline.quiet = performance.now();
    const { rss, heapUsed } = process.memoryUsage();
    row.stats.quiet = {
      rssMiB: Math.round((rss / 1048576) * 1000) / 1000,
      heapMiB: Math.round((heapUsed / 1048576) * 1000) / 1000,
    };
  }
  const denied = host?.guard.denied ?? 0;
  if (denied) failure = "isolation";
  else if (!failure && (host.errors.length || host.counters.failures)) failure = "host";
  const result = failure ? { exit: "failed", reason: failure, denied, cleaned, gap } : {
    ...row, exit: "ok", denied, cleaned, connections: host.guard.connected,
    counters: host.counters, warnings: host.warnings.length, errors: host.errors.length,
  };
  if (failure) process.exitCode = 1;
  console.log("ACCEPT_RESULT:" + JSON.stringify(result));
});
