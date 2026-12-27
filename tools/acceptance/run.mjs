#!/usr/bin/env node
// 父进程验证 Git 来源、轮次和观测数据。短测、故障、开关对照分开存放。
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { canonical, ensure, PINS, preflight } from "./lib/identity.mjs";
import { inspectHostDeps } from "./lib/host-deps.mjs";
import { faults, wallets } from "./lib/fixtures.mjs";
import { runOne } from "./lib/round.mjs";
import { createFailure } from "./lib/metrics.mjs";
import {
  buildPerformance,
  computeRig,
  defaultTimeoutMs,
  FULL_BATCH_SECONDS,
  FULL_CHAT_SECOND,
  FULL_DURATION_SECONDS,
  fullMatrix,
  writeRawRound,
} from "./lib/full.mjs";

export { preflight, treeDigest } from "./lib/identity.mjs";
export { runOne, validateResult } from "./lib/round.mjs";
export { computeRig, defaultTimeoutMs };

export function matrix(mode) {
  if (mode === "full") return fullMatrix();
  const runs = [];
  for (const tree of ["A", "B"]) {
    if (mode === "diagnose") {
      runs.push({ id: "F-" + tree + "-idle", tree, scenario: "F", load: "idle" });
      for (const fault of faults) runs.push({ id: "X-" + tree + "-replay-" + fault, tree, scenario: "X", load: "replay", fault });
      continue;
    }
    if (mode === "calibrate") {
      for (const collection of ["off", "on"]) runs.push({
        id: "T-" + tree + "-calendar-" + collection, tree, scenario: "T", load: "calendar", collection,
      });
      continue;
    }
    for (const scenario of mode === "isolate" ? ["E"] : ["E", "T"]) {
      for (const load of ["idle", "replay", "calendar"]) {
        runs.push({ id: [scenario, tree, load].join("-"), tree, scenario, load });
      }
    }
  }
  return runs;
}

export function parseCli(argv, io = {}) {
  const exists = io.exists ?? existsSync;
  const emptyDir = io.emptyDir ?? ((path) => !existsSync(path) || readdirSync(canonical(path)).length === 0);
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    ensure(/^--(mode|a|b|out|sha|duration)$/.test(flag), "ERR_UNKNOWN_FLAG");
    const key = flag.slice(2);
    ensure(!Object.hasOwn(options, key), "ERR_DUPLICATE_FLAG");
    const value = argv[index + 1];
    ensure(value?.trim() && !value.startsWith("--"), "ERR_MISSING_VALUE");
    options[key] = value;
  }
  const { mode, sha } = options;
  ensure(["isolate", "smoke", "diagnose", "calibrate", "full"].includes(mode), "ERR_UNKNOWN_MODE");
  ensure(sha === PINS.B, "ERR_SHA_MISMATCH");
  ensure(options.a && options.b && options.out, "ERR_MISSING_VALUE");
  const a = resolve(options.a), b = resolve(options.b), out = resolve(options.out);
  ensure(exists(a) && exists(b), "ERR_TREE_MISSING");
  ensure(a !== b, "ERR_SAME_TREE");
  ensure(emptyDir(out), "ERR_OUT_NOT_EMPTY");
  const duration = Number(options.duration ?? (mode === "full" ? FULL_DURATION_SECONDS : 2));
  ensure(mode === "full"
    ? duration === FULL_DURATION_SECONDS
    : Number.isFinite(duration) && duration >= (mode === "isolate" ? 0.2 : 1.5) && duration <= 10, "ERR_DURATION");
  return { mode, a, b, out, sha, duration, runs: matrix(mode) };
}

function markdown(summary) {
  const note = summary.performance
    ? "正式 60 轮 × 120 秒离线配对记录（宿主接口使用桩，不推断桌面性能）。"
    : "离线短测，宿主接口使用桩。只核对测量链路，不作为正式性能数据。";
  const lines = ["# M7.1 · " + summary.mode, "", note, ""];
  for (const [name, tree] of Object.entries(summary.trees)) {
    lines.push("- " + name + " " + tree.sha + " · " + tree.files + " files · " + tree.digest);
  }
  lines.push("", "| 轮次 | 结果 | 请求 | 窗口或诊断样本 | 拒绝 |", "| --- | --- | ---: | ---: | ---: |");
  for (const row of summary.runs) {
    lines.push("| " + [row.id, row.exit, row.counters.requests, row.stats?.windows.length ?? row.loadSamples, row.denied].join(" | ") + " |");
  }
  for (const row of summary.failures) {
    lines.push("| " + [row.id, row.reason, "—", "—", row.denied].join(" | ") + " |");
  }
  return lines.join("\n") + "\n";
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const options = parseCli(argv);
  const doPreflight = deps.preflight ?? preflight;
  const executeRun = deps.runOne ?? runOne;
  const identity = doPreflight(options);
  const formal = options.mode === "full";
  const hostDeps = formal ? (deps.inspectHostDeps ?? inspectHostDeps)(deps.hostDepsDir) : null;
  const observation = options.mode === "isolate" ? null : {
    clock: "worker performance.timeOrigin", windowMs: 1000, loopResolutionMs: 10, modelPollMs: 10,
    stableMs: 20, catalogBuilds: null, cacheHits: null, missingReason: "no public counters",
  };
  const dependencies = formal
    ? hostDeps.summary
    : options.mode === "diagnose" ? "offline-stub + undici@8.12.4 (proxySwitch)" : "offline-stub";
  const rig = formal ? computeRig({
    harness: identity.harness,
    mode: "full",
    durationSeconds: options.duration,
    schedule: { batchesSec: [...FULL_BATCH_SECONDS], chatSec: FULL_CHAT_SECOND, loadToleranceMs: 100, windowMs: 1000, windowToleranceMs: 500 },
    fixtures: { wallets, modelPrefix: "virtual-lab/" },
    observation,
    dependencies,
    node: identity.node,
    platform: identity.platform,
    arch: identity.arch,
  }) : undefined;
  const summary = {
    ...identity, generatedAt: new Date().toISOString(), mode: options.mode, durationSeconds: options.duration,
    dependencies, observation,
    performance: formal, ...(formal ? { rig } : {}), expected: options.runs.length, runs: [], failures: [], spawnToCloseMs: {},
  };
  if (!existsSync(options.out)) mkdirSync(options.out);
  const seen = new Set();
  const entries = [];
  for (const run of options.runs) {
    ensure(!seen.has(run.id), "ERR_DUPLICATE_RUN");
    seen.add(run.id);
    const tree = run.tree === "A" ? options.a : options.b;
    const outcome = await executeRun(run, tree, identity.trees[run.tree], {
      ...options,
      ...(formal ? { hostDepsDir: hostDeps.dir } : {}),
    });
    summary.spawnToCloseMs[run.id] = outcome.elapsedMs ?? null;
    if (formal) {
      writeRawRound(options.out, run, outcome, {
        sha: identity.trees[run.tree].sha, digest: identity.trees[run.tree].digest, rig,
        harness: identity.harness, node: identity.node, platform: identity.platform, arch: identity.arch,
        dependencies, observation,
      });
    }
    if (outcome.ok) {
      summary.runs.push(outcome.result);
      if (formal) entries.push({ run, row: outcome.result });
    } else summary.failures.push({
      ...createFailure({ kind: "worker", reason: outcome.error, id: run.id }),
      denied: outcome.denied, gap: outcome.gap,
      exitCode: outcome.exitCode ?? null, unhandledRejections: outcome.unhandledRejections ?? 0,
    });
  }
  ensure(JSON.stringify(doPreflight(options)) === JSON.stringify(identity), "ERR_DRIFT");
  if (options.mode === "calibrate" && !summary.failures.length) {
    summary.pairedDeltas = ["A", "B"].map(tree => {
      const [off, on] = summary.runs.filter(row => row.tree === tree);
      return { tree, onMinusOffMs: Object.fromEntries(["cpuMs", "importMs", "applyMs", "firstStatusMs", "firstChunkMs"]
        .map(key => [key, on[key] - off[key]])) };
    });
  }
  const raw = [...summary.runs, ...summary.failures];
  const save = (file, text) => writeFileSync(join(options.out, file), text, { flag: "wx" });
  save("runs.json", JSON.stringify(raw, null, 2));
  save("summary.md", markdown(summary));
  save("summary.json", JSON.stringify(summary, null, 2));
  if (formal && summary.runs.length === options.runs.length && summary.failures.length === 0) {
    save("performance.json", JSON.stringify(buildPerformance({
      a: identity.trees.A.sha, b: identity.trees.B.sha, rig, entries,
    }), null, 2) + "\n");
  }
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((summary) => {
    for (const row of summary.failures) console.error(row.id + " " + row.reason);
    console.log("acceptance " + summary.mode + " diagnostic: " + summary.runs.length + "/" + summary.expected);
    if (summary.runs.length !== summary.expected || summary.failures.length) process.exitCode = 1;
  }).catch((error) => {
    console.error("acceptance: " + (/^ERR_[A-Z_]+$/.test(error.code) ? error.code : "preflight"));
    process.exitCode = 2;
  });
}
