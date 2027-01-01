import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../lib/sandbox.mjs";

const probe = fileURLToPath(new URL("../verify-host.mjs", import.meta.url));

test("B03: use the actual importer and reject even same-version shadowing and directory links", (t) => {
  const box = createSandbox();
  t.after(() => box.dispose());
  const deps = box.path("host", "node_modules");
  const tree = box.dirs.cwd;
  const packages = {
    "@deepseek-ai/dsh-llm-pi-ai": "0.3.0-rc.5", undici: "8.12.4", "@earendil-works/pi-ai": "1.9.0",
    "@deepseek-ai/schemastery": "3.20.1", "@deepseek-ai/dsh-home-paths": "0.3.0-rc.5",
    "@deepseek-ai/dsh-atomic-write": "0.3.0-rc.5", "@deepseek-ai/dsh-llm": "0.3.0-rc.5",
  };
  function install(root, name) {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, main: "index.js", version: packages[name] }));
    writeFileSync(join(dir, "index.js"), "throw Error('resolution must not evaluate package code')");
  }
  for (const name of Object.keys(packages)) install(deps, name);
  mkdirSync(join(tree, "scripts"));
  copyFileSync(new URL("../../../scripts/_hostdeps-hooks.mjs", import.meta.url), join(tree, "scripts/_hostdeps-hooks.mjs"));
  function run(...args) {
    return spawnSync(process.execPath, ["--experimental-import-meta-resolve", probe, tree, ...args],
      { env: { ...box.env, DSH_HOST_DEPS_DIR: deps }, encoding: "utf8", cwd: tree, timeout: 8000 });
  }
  const clean = run();
  assert.equal(clean.status, 0);
  assert.equal(JSON.parse(clean.stdout).packages.undici.version, "8.12.4");
  assert.ok(!clean.stdout.includes("camel-accept-"));
  assert.match(run("--profile=0.4.0-rc.1").stderr, /ERR_HOST_VERSION/);
  assert.match(run("--profile=0.4.0-rc.2").stderr, /ERR_HOST_VERSION/);
  assert.match(run("--profile=0.4.0-rc.3").stderr, /ERR_HOST_ARGS/);
  assert.match(run("--profile=0.4.0").stderr, /ERR_HOST_ARGS/);
  install(join(tree, "lib/providers/pool/node_modules"), "undici");
  const shadow = run();
  assert.equal(shadow.status, 1);
  assert.match(shadow.stderr, /ERR_HOST_SOURCE/);
  assert.doesNotMatch(shadow.stderr, /camel-accept-/);
  const first = "@deepseek-ai/dsh-llm-pi-ai";
  packages[first] = "0.4.0-rc.1";
  install(deps, first);
  assert.match(run("--profile=0.4.0-rc.1").stderr, /ERR_HOST_HASH/);
  symlinkSync(deps, join(tree, "node_modules"), "junction");
  assert.match(run().stderr, /ERR_HOST_LINK/);
});
