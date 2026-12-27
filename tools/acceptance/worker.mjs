#!/usr/bin/env node
// 只接受父进程创建的单轮目录。唯一加载插件的进程，自身不创建或删除运行根。
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { createHost } from "./lib/fake-host.mjs";
import { createLoad } from "./lib/load.mjs";
import { ensure, PINS, treeDigest } from "./lib/identity.mjs";

const round = (value) => Math.round(value * 1000) / 1000;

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

let stage = "sandbox";
let failure;
let host;
let load;
let timer;
let row;
let cleaned = false;

try {
  const [tree, name, scenario, kind, seconds] = process.argv.slice(2);
  const durationMs = Number(seconds) * 1000;
  checkScope(tree);
  stage = "identity";
  const id = [scenario, name, kind].join("-");
  ensure(["A", "B"].includes(name) && ["E", "T"].includes(scenario) && ["idle", "replay", "calendar"].includes(kind) &&
    id === process.env.DSH_ACCEPTANCE_RUN && durationMs > 0 && durationMs <= 10000, "identity");
  const digest = treeDigest(tree);
  ensure(digest === process.env.DSH_ACCEPTANCE_DIGEST, "digest");

  stage = "guard";
  host = createHost({ id, scenario, keepGuard: true });
  stage = "stub";
  const stub = await import(pathToFileURL(join(tree, "scripts", "_hostdeps-stub.mjs")));
  stub.installHostDepsStub({ force: true });

  stage = "import";
  const cpuStart = process.cpuUsage();
  let peakRss = process.memoryUsage().rss;
  const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss); };
  timer = setInterval(sample, 100);
  const importStart = performance.now();
  const plugin = await import(pathToFileURL(join(tree, "lib", "index.js")));
  const importMs = performance.now() - importStart;

  stage = "apply";
  const applyStart = performance.now();
  plugin.apply(host.ctx, { autoCheckin: false });
  const applyMs = performance.now() - applyStart;
  stage = "adapter";
  while (!host.adapter() && performance.now() - applyStart < 10000) await delay(10);
  ensure(host.adapter(), "adapter");

  // R1 只做离线自检。这些请求计入诊断计数，不能当正式 idle 或首屏性能样本。
  stage = "settings";
  const settings = await host.get("/plugins/dsh-connect/settings");
  ensure(settings.autoCheckin === false, "settings");
  stage = "status";
  const start = performance.now();
  const status = await host.get("/plugins/dsh-pool/status");
  const statusAtMs = performance.now();
  const target = scenario === "T" && status.models.some((item) => item?.id === "virtual-lab/virt-a");
  stage = "fixture";
  ensure(scenario === "E" ? status.models.length === 0 : target, "fixture");

  stage = "load";
  load = createLoad({ kind, durationMs, host }).start();
  await delay(durationMs);
  const stats = await load.stop();
  load = null;
  const cpu = process.cpuUsage(cpuStart);
  sample();
  row = {
    id, sha: PINS[name], digest, tree: name, scenario, load: kind,
    importMs: round(importMs), applyMs: round(applyMs), adapterMs: round(host.adapterAt()),
    firstModelMs: target ? round(statusAtMs) : null, firstModelReason: target ? "observed" : "empty",
    firstStatusMs: round(statusAtMs - start), statusAtMs: round(statusAtMs),
    cpuMs: round((cpu.user + cpu.system) / 1000), peakRssMiB: round(peakRss / 1048576),
    loadSamples: stats.samples, loadExpected: stats.expected, loadGaps: stats.gaps.length, loadFailures: stats.failed,
  };
  if (stats.failed || stats.gaps.length || stats.samples !== stats.expected || (kind !== "idle" && !stats.samples)) {
    failure = "load";
  }
} catch {
  failure = stage;
} finally {
  clearInterval(timer);
  try { await load?.stop(); } catch { failure = "load"; }
  try {
    await host?.release();
    cleaned = !!host && !host.errors.includes("cleanup");
    if (host && !cleaned) failure = "cleanup";
  } catch { failure = "cleanup"; }
}

// 等事件循环排空。迟到的拒绝、未处理异常、泄漏句柄和非零退出码仍会被父端判失败。
process.once("beforeExit", () => {
  const denied = host?.guard.denied ?? 0;
  if (denied) failure = "isolation";
  else if (!failure && (host.errors.length || host.counters.failures)) failure = "host";
  const result = failure ? { exit: "failed", reason: failure, denied, cleaned } : {
    ...row, exit: "ok", denied, cleaned, connections: host.guard.connected,
    counters: host.counters, warnings: host.warnings.length, errors: host.errors.length,
  };
  if (failure) process.exitCode = 1;
  console.log("ACCEPT_RESULT:" + JSON.stringify(result));
});
