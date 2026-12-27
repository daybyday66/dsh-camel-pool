#!/usr/bin/env node
// B03 单独进程，复用目标脚本的解析钩子。只解析入口，不执行依赖，不向日志输出路径。
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { register } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const versions = {
  "@deepseek-ai/dsh-llm-pi-ai": "0.3.0-rc.5", undici: "8.12.4", "@earendil-works/pi-ai": "1.9.0",
  "@deepseek-ai/schemastery": "3.20.1", "@deepseek-ai/dsh-home-paths": "0.3.0-rc.5",
  "@deepseek-ai/dsh-atomic-write": "0.3.0-rc.5", "@deepseek-ai/dsh-llm": "0.3.0-rc.5",
};
const importers = ["scripts/check-m6-host.mjs", "lib/index.js", "lib/providers/pool/index.js", "lib/shared/proxy.js"];

function requireMatch(ok, code) {
  if (!ok) throw new Error(code);
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function verify() {
  requireMatch(process.argv.length === 3 && process.execArgv.includes("--experimental-import-meta-resolve") &&
    isAbsolute(process.env.DSH_HOST_DEPS_DIR ?? ""), "ERR_HOST_ARGS");
  const root = realpathSync(process.argv[2]);
  const host = realpathSync(process.env.DSH_HOST_DEPS_DIR);
  requireMatch(!lstatSync(join(root, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink(), "ERR_HOST_LINK");
  const hook = join(root, "scripts/_hostdeps-hooks.mjs");
  const text = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  requireMatch(text(hook) === text(new URL("../../scripts/_hostdeps-hooks.mjs", import.meta.url)), "ERR_HOST_HOOK");
  register(pathToFileURL(hook));

  const packages = {};
  for (const [name, version] of Object.entries(versions)) {
    const dir = realpathSync(join(host, name));
    const pkg = JSON.parse(text(join(dir, "package.json")));
    requireMatch(inside(host, dir) && pkg.name === name && pkg.version === version, "ERR_HOST_VERSION");
    const entries = importers.map((file) => {
      const from = pathToFileURL(resolve(root, file)).href;
      const entry = realpathSync(fileURLToPath(import.meta.resolve(name, from)));
      requireMatch(inside(dir, entry), "ERR_HOST_SOURCE");
      return entry;
    });
    requireMatch(new Set(entries).size === 1, "ERR_HOST_SOURCE");
    packages[name] = { version: pkg.version, sha256: createHash("sha256").update(readFileSync(entries[0])).digest("hex") };
  }
  return { node: process.version, source: "DSH_HOST_DEPS_DIR", importers, packages };
}

try {
  console.log(JSON.stringify(verify(), null, 2));
} catch (error) {
  console.error(/^ERR_HOST_[A-Z]+$/.test(error.message) ? error.message : "ERR_HOST_RESOLVE");
  process.exitCode = 1;
}
