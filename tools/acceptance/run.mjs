#!/usr/bin/env node
/**
 * P04 入口：父进程只做矩阵、spawn、超时、拒绝重复与汇总，绝不导入插件。
 * 用法：
 *   node tools/acceptance/run.mjs --mode smoke --a <TreeA> --b <TreeB> --out <空目录> --sha <40位SHA>
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createGate, createFailure, summarize } from "./lib/metrics.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCENARIOS = ["E", "T"];
const LOADS = ["idle", "replay", "calendar"];
const TREES = ["A", "B"];

function error(code, message) {
  return Object.assign(new Error(message), { code });
}

export function matrix(mode = "smoke") {
  const runs = [];
  for (const tree of TREES) {
    for (const scenario of SCENARIOS) {
      for (const load of LOADS) runs.push({ id: scenario + "-" + tree + "-" + load, tree, scenario, load });
    }
  }
  if (mode === "smoke") return runs;
  return runs; // full 用同一矩阵，仅 duration 不同
}

export function parseCli(argv, io = {}) {
  const exists = io.exists ?? existsSync;
  const emptyDir = io.emptyDir ?? ((path) => !existsSync(path) || readdirSync(path).length === 0);
  const allowed = new Set(["mode", "a", "b", "out", "sha", "duration"]);
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (typeof flag !== "string" || !flag.startsWith("--")) throw error("ERR_UNKNOWN_FLAG", "未知参数：" + flag);
    const name = flag.slice(2);
    if (!allowed.has(name)) throw error("ERR_UNKNOWN_FLAG", "拒绝参数：" + flag + "（不接受真实账户凭据或远端地址）");
    if (index + 1 >= argv.length) throw error("ERR_MISSING_VALUE", flag + " 缺少值");
    options[name] = argv[index + 1];
  }
  const mode = options.mode ?? "smoke";
  if (mode !== "smoke" && mode !== "full") throw error("ERR_UNKNOWN_MODE", "只允许 smoke|full");
  const sha = String(options.sha ?? "").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) throw error("ERR_SHA_MISMATCH", "必须提供 40 位十六进制基线 SHA：" + (options.sha ?? ""));
  const a = resolve(options.a ?? "");
  const b = resolve(options.b ?? "");
  if (!exists(a) || !exists(b)) throw error("ERR_TREE_MISSING", "源码树不存在：" + (!exists(a) ? a : b));
  if (a === b) throw error("ERR_SAME_TREE", "A/B 不能是同一目录");
  const out = resolve(options.out ?? "");
  if (!emptyDir(out)) throw error("ERR_OUT_NOT_EMPTY", "输出目录必须不存在或为空：" + out);
  const duration = Number(options.duration ?? (mode === "full" ? 120 : 2));
  if (!Number.isFinite(duration) || duration <= 0) throw error("ERR_DURATION", "duration 必须为正数秒");
  return { mode, a, b, out, sha, duration, runs: matrix(mode) };
}

function spawnWorker(run, options) {
  return new Promise((resolvePromise) => {
    const args = [
      join(HERE, "worker.mjs"),
      "--tree", run.tree === "A" ? options.a : options.b,
      "--tree-id", run.tree,
      "--scenario", run.scenario,
      "--load", run.load,
      "--duration", String(options.duration),
      "--sha", options.sha,
    ];
    const child = spawn(process.execPath, args, {
      cwd: HERE,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { SystemRoot: process.env.SystemRoot ?? "", WINDIR: process.env.WINDIR ?? "", PATH: process.env.PATH ?? "" },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      resolvePromise({ ok: false, error: "timeout", detail: "worker 超过 60s", stderr });
    }, 60_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, error: "spawn", detail: String(error), stderr });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = stdout.split(/\r?\n/).reverse().find((item) => item.startsWith("ACCEPT_RESULT:"));
      if (!line) return resolvePromise({ ok: false, error: "no-result", detail: "exit=" + code, stderr });
      try {
        resolvePromise({ ok: true, result: JSON.parse(line.slice("ACCEPT_RESULT:".length)) });
      } catch (error) {
        resolvePromise({ ok: false, error: "bad-json", detail: String(error), stderr });
      }
    });
  });
}

export async function main(argv = process.argv.slice(2)) {
  const options = parseCli(argv);
  mkdirSync(options.out, { recursive: true });
  const gate = createGate({
    sha: options.sha,
    columns: ["id", "sha", "scenario", "load", "tree", "importMs", "applyMs", "adapterMs", "firstModelMs", "firstModelReason", "firstStatusMs", "cpuMs", "peakRssMiB"],
  });
  const raw = [];
  for (const run of options.runs) {
    const outcome = await spawnWorker(run, options);
    if (!outcome.ok) {
      const failure = createFailure({ kind: outcome.error, reason: outcome.detail, id: run.id });
      gate.addFailure(failure);
      raw.push({ id: run.id, status: "failed", ...failure, stderr: outcome.stderr?.slice(-2000) });
      continue;
    }
    const result = outcome.result;
    try {
      gate.accept({
        id: run.id,
        sha: options.sha,
        scenario: run.scenario,
        load: run.load,
        tree: run.tree,
        importMs: result.importMs,
        applyMs: result.applyMs,
        adapterMs: result.adapterMs,
        firstModelMs: result.firstModelMs,
        firstModelReason: result.firstModelReason,
        firstStatusMs: result.firstStatusMs,
        cpuMs: result.cpuMs,
        peakRssMiB: result.peakRssMiB,
      });
      raw.push({ id: run.id, status: "ok", ...result });
    } catch (error) {
      const failure = createFailure({ kind: "gate", reason: String(error.message), id: run.id });
      gate.addFailure(failure);
      raw.push({ id: run.id, status: "failed", ...failure });
    }
  }
  const rows = gate.rows.sort((left, right) => left.id.localeCompare(right.id));
  const summary = {
    generatedAt: new Date().toISOString(),
    mode: options.mode,
    sha: options.sha,
    trees: { A: options.a, B: options.b },
    durationSeconds: options.duration,
    runs: rows,
    failures: gate.failures,
    stats: Object.fromEntries(
      SCENARIOS.map((scenario) => [
        scenario,
        Object.fromEntries(
          ["importMs", "applyMs", "adapterMs", "firstModelMs", "firstStatusMs", "cpuMs", "peakRssMiB"].map((metric) => [
            metric,
            summarize(rows.filter((row) => row.scenario === scenario).map((row) => row[metric])),
          ]),
        ),
      ]),
    ),
  };
  writeFileSync(join(options.out, "summary.json"), JSON.stringify(summary, null, 2));
  writeFileSync(join(options.out, "summary.md"), renderMarkdown(summary));
  writeFileSync(join(options.out, "runs.json"), JSON.stringify(raw, null, 2));
  const expected = options.runs.length;
  if (rows.length !== expected || gate.failures.length > 0) {
    console.error("acceptance: " + rows.length + "/" + expected + " ok, " + gate.failures.length + " 个失败；见 " + join(options.out, "summary.json"));
    process.exitCode = 1;
    return summary;
  }
  console.log("acceptance: " + rows.length + "/" + expected + " 全部通过 → " + join(options.out, "summary.json"));
  return summary;
}

function renderMarkdown(summary) {
  const lines = [
    "# M7 acceptance " + summary.mode,
    "",
    "- SHA: `" + summary.sha + "`",
    "- Trees: A=`" + summary.trees.A + "` B=`" + summary.trees.B + "`",
    "- Duration: " + summary.durationSeconds + "s/轮",
    "- 成功轮次: " + summary.runs.length + "，失败: " + summary.failures.length,
    "",
    "| id | importMs | applyMs | adapterMs | firstModelMs | firstStatusMs | cpuMs | peakRssMiB |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of summary.runs) {
    lines.push("| " + [row.id, row.importMs, row.applyMs, row.adapterMs, row.firstModelMs, row.firstStatusMs, row.cpuMs, row.peakRssMiB].join(" | ") + " |");
  }
  if (summary.failures.length) {
    lines.push("", "## 失败（不进入正常样本）", "");
    for (const failure of summary.failures) lines.push("- `" + failure.id + "` " + failure.kind + "：" + failure.reason);
  }
  return lines.join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("acceptance: " + error.message);
    process.exitCode = 2;
  });
}
