import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../lib/sandbox.mjs";

export function check(root, mode, script, args = [], tests = 0) {
  const box = createSandbox({ id: mode });
  try {
    const env = { ...box.env, NODE_DISABLE_COMPILE_CACHE: "1", DSH_ACCEPTANCE_PACKAGE: root };
    const flags = ["--unhandled-rejections=strict"];
    // Node 24 defaults to spec even on a pipe. The counters below require TAP.
    if (tests) flags.push("--test-reporter=tap");
    const cold = ["partial", "no-peers"].includes(mode);
    const full = !cold && script !== "check-proxy-capabilities";
    if (full) env.DSH_HOST_DEPS_DIR = realpathSync(process.env.DSH_HOST_DEPS_DIR);
    let cwd = box.dirs.cwd;
    if (cold) {
      cwd = box.path("camel 空目录-" + mode);
      mkdirSync(cwd);
      for (const key of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "TEMP", "TMP", "TMPDIR"]) env[key] = cwd;
      delete env.DSH_POOL_EXPIRY_REGISTRY;
      if (mode === "no-peers") delete env.DSH_HOME;
      else env.DSH_HOME = join(cwd, "自定义 dsh");
      env.CAMEL_COLD_SCENARIO = mode;
    }
    const runtime = !["build-client", "check-plugin-structure"].includes(script);
    if (runtime) {
      if (full) flags.push("--allow-fs-read=" + env.DSH_HOST_DEPS_DIR);
      flags.push("--permission", "--allow-worker",
        "--allow-fs-read=" + root, "--allow-fs-read=" + box.root, "--allow-fs-write=" + box.root,
        "--allow-fs-read=" + fileURLToPath(new URL("../", import.meta.url)),
        "--experimental-import-meta-resolve", "--import=" + new URL("./probe.mjs", import.meta.url).href);
    }
    const entry = script ? [join(root, "scripts", script + ".mjs"), ...args] : ["--eval", ""];
    const start = performance.now();
    const result = spawnSync(process.execPath, [...flags, ...entry], {
      cwd, env, timeout: 45000, windowsHide: true, encoding: "utf8",
    });
    const ms = Math.round(performance.now() - start);
    if (result.error) throw result.error;
    const log = result.stdout + result.stderr;
    assert.equal(result.status, 0, mode + "\n" + log.slice(-2500));
    assert.doesNotMatch(log, /^(?:SKIP\b|not ok\b|\[.*?\] skip:|# (?:skipped|todo|cancelled|fail) [1-9])/im);
    if (tests) {
      assert.equal(Number(log.match(/^# tests (\d+)$/m)?.[1]), tests);
      assert.equal(Number(log.match(/^# pass (\d+)$/m)?.[1]), tests);
    }
    if (mode === "build") assert.match(log, /\[build-client\] ok:/);
    if (mode === "structure") assert.match(log, /ALL_STRUCTURE_ASSERTIONS_PASSED/);
    const probe = runtime ? JSON.parse(log.match(/^PACKAGE_PROBE (.+)$/m)?.[1]) : undefined;
    if (probe) {
      assert.equal(probe.foreign + probe.denied, 0);
      if (tests) assert(probe.connections > 0);
      if (mode === "no-peers") assert.equal(probe.stubs, 0);
      if (mode === "partial") assert(probe.stubs > 0);
    }
    return { mode, ms, exit: result.status, tests, dependencyMode: full ? "host" : "isolated", probe };
  } finally {
    box.dispose();
    assert.equal(box.errors.length, 0, "sandbox cleanup");
  }
}

export function unpacked(root) {
  const full = [
    check(root, "build", "build-client", ["--check"]),
    check(root, "structure", "check-plugin-structure"),
    check(root, "exports"),
    check(root, "contract", "check-m6-host", [], 4),
    check(root, "driver", "check-driver-e2e", [], 3),
  ];
  // Run the existing scripts' child entry points, with independent guards on each.
  const degraded = [
    ...["partial", "no-peers"].map(id => check(root, id, "check-cold-start")),
    ...["missing", "http-only", "broken-socks"].map(id => check(root, id, "check-proxy-capabilities", [id], 1)),
  ];
  return { full, degraded };
}
