#!/usr/bin/env node
/**
 * 唯一导入目标插件的进程：先隔离与计量，再导入单一源码根，跑一个场景后返回脱敏结果。
 * 用法：worker.mjs --tree <dir> --tree-id A|B --scenario E|T|F|X --load idle|replay|calendar --duration 2 --sha <40hex>
 * 输出一行：ACCEPT_RESULT:{...}
 */
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSandbox } from "./lib/sandbox.mjs";
import { seed } from "./lib/fixtures.mjs";
import { createHost } from "./lib/fake-host.mjs";
import { createLoad } from "./lib/load.mjs";

function fail(message) {
  const error = new Error(message);
  error.code = "ERR_WORKER_ARG";
  throw error;
}

function parseArgs(argv) {
  const allowed = new Set(["tree", "tree-id", "scenario", "load", "duration", "sha"]);
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (typeof flag !== "string" || !flag.startsWith("--")) fail("未知参数：" + String(flag));
    const name = flag.slice(2);
    if (!allowed.has(name)) fail("拒绝参数：" + flag);
    if (index + 1 >= argv.length) fail(flag + " 缺少值");
    options[name] = argv[index + 1];
  }
  for (const required of ["tree", "tree-id", "scenario", "load", "duration", "sha"]) {
    if (!options[required]) fail("缺少参数 --" + required);
  }
  if (!["A", "B"].includes(options["tree-id"])) fail("tree-id 只允许 A/B");
  if (!["E", "T", "F", "X"].includes(options.scenario)) fail("scenario 只允许 E/T/F/X");
  if (!["idle", "replay", "calendar"].includes(options.load)) fail("load 只允许 idle/replay/calendar");
  if (!/^[0-9a-f]{40}$/.test(options.sha)) fail("sha 必须为 40 位十六进制");
  const duration = Number(options.duration);
  if (!Number.isFinite(duration) || duration <= 0) fail("duration 必须为正数秒");
  const tree = resolve(options.tree);
  if (!existsSync(join(tree, "lib", "index.js"))) fail("源码根缺少 lib/index.js：" + tree);
  if (!statSync(join(tree, "lib", "index.js")).isFile()) fail("lib/index.js 不是文件：" + tree);
  return { ...options, duration, tree };
}

const options = parseArgs(process.argv.slice(2));
const box = createSandbox({ id: options["tree-id"] + "-" + options.scenario });
const startedAt = performance.now();
let host;
let load;

try {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, box.env);
  seed(options.scenario, { sandbox: box });

  // 目标树自带的离线宿主桩；必须在导入插件入口之前注册。
  const stubUrl = pathToFileURL(join(options.tree, "scripts", "_hostdeps-stub.mjs")).href;
  const stub = await import(stubUrl);
  stub.installHostDepsStub({ force: true });

  const importStart = performance.now();
  const plugin = await import(pathToFileURL(join(options.tree, "lib", "index.js")).href);
  const importMs = performance.now() - importStart;
  if (typeof plugin.apply !== "function") throw new Error("入口没有导出 apply()");

  host = createHost({ id: options["tree-id"] + "-" + options.scenario, scenario: options.scenario });
  const applyStart = performance.now();
  plugin.apply(host.ctx, {});
  const applyMs = performance.now() - applyStart;

  const adapterDeadline = Date.now() + 10_000;
  while (!host.adapter() && Date.now() < adapterDeadline) await new Promise((r) => setTimeout(r, 10));
  if (!host.adapter()) throw new Error("apply 后 10s 内未注册 dsh-pool 适配器");

  // firstStatusMs 是首次快照请求本身的耗时；statusAtMs 是从进程原点到首次成功返回。
  let firstStatusMs = null;
  let statusAtMs = null;
  let document = null;
  const statusStart = performance.now();
  while (performance.now() - statusStart < 10_000) {
    const requestStart = performance.now();
    try {
      document = await host.get("/plugins/dsh-pool/status");
      firstStatusMs = performance.now() - requestStart;
      statusAtMs = performance.now();
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  if (!document) throw new Error("10s 内未能取得 /plugins/dsh-pool/status 快照");

  // firstModelMs：以状态文档中目标夹具模型首次可见为准；E 场景允许缺席并注明原因。
  let firstModelMs = null;
  let firstModelReason = "absent: 场景预期无模型";
  if (options.scenario !== "E") {
    const modelStart = performance.now();
    while (performance.now() - modelStart < 8000) {
      const models = Array.isArray(document?.models) ? document.models : [];
      if (models.length > 0) {
        firstModelMs = performance.now();
        firstModelReason = "observed: status.models";
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
      try { document = await host.get("/plugins/dsh-pool/status"); } catch { /* 下一轮再试 */ }
    }
    if (firstModelMs === null) firstModelReason = "absent: 8s 内状态文档无模型";
  }

  const cpuStart = process.cpuUsage();
  let peakRss = process.memoryUsage().rss;
  const rssTimer = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 100);
  load = createLoad({ kind: options.load, durationMs: options.duration * 1000, host });
  load.start();
  await new Promise((resolve) => setTimeout(resolve, options.duration * 1000));
  const loadResult = await load.stop();
  clearInterval(rssTimer);
  const cpu = process.cpuUsage(cpuStart);

  const result = {
    sha: options.sha,
    tree: options["tree-id"],
    scenario: options.scenario,
    load: options.load,
    importMs: round(importMs),
    applyMs: round(applyMs),
    adapterMs: round(host.adapterAt() ?? 0),
    firstModelMs: firstModelMs === null ? null : round(firstModelMs),
    firstModelReason,
    firstStatusMs: round(firstStatusMs ?? 0),
    statusAtMs: round(statusAtMs ?? 0),
    cpuMs: round((cpu.user + cpu.system) / 1000),
    peakRssMiB: round(peakRss / 1048576),
    loopP99Ms: null,
    counters: host.counters,
    loadSamples: loadResult.samples,
    loadGaps: loadResult.gaps,
    warnings: host.warnings.slice(0, 20),
    errors: host.errors.slice(0, 20),
    exit: "ok",
  };
  console.log("ACCEPT_RESULT:" + JSON.stringify(result));
} catch (error) {
  console.log("ACCEPT_RESULT:" + JSON.stringify({
    sha: options.sha,
    tree: options["tree-id"],
    scenario: options.scenario,
    load: options.load,
    exit: "failed",
    reason: String(error?.stack ?? error),
    warnings: host?.warnings?.slice(0, 20) ?? [],
    errors: host?.errors?.slice(0, 20) ?? [],
  }));
  process.exitCode = 1;
} finally {
  try { await load?.stop(); } catch { /* 已停止 */ }
  try { host?.release(); } catch { /* 释放失败由父端记录 */ }
  try { box.dispose(); } catch { /* 临时目录清理失败不掩盖结果 */ }
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
