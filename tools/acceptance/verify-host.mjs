#!/usr/bin/env node
// B03 单独进程，复用目标脚本的解析钩子。只解析入口，不执行依赖，不向日志输出路径。
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { register } from "node:module";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const legacyVersions = {
  "@deepseek-ai/dsh-llm-pi-ai": "0.3.0-rc.5", undici: "8.12.4", "@earendil-works/pi-ai": "1.9.0",
  "@deepseek-ai/schemastery": "3.20.1", "@deepseek-ai/dsh-home-paths": "0.3.0-rc.5",
  "@deepseek-ai/dsh-atomic-write": "0.3.0-rc.5", "@deepseek-ai/dsh-llm": "0.3.0-rc.5",
};
// 仅显式选择新宿主时使用安装包的版本与入口摘要。历史 B03 仍按原版本表校验。
const rc1Entries = {
  "@deepseek-ai/dsh-llm-pi-ai": ["0.4.0-rc.1", "d4138071d53feeb831299499e786668fe31db082180d6a4814d18e686f5aaed1"],
  "undici": ["8.12.4", "93fc85c00a59b58f410c901e5477d56770de3816bfbe183e751624aeb4a5e6a5"],
  "@earendil-works/pi-ai": ["1.11.0", "dae2e8973404eab96233f9c36a99f0981fbb14205f07fec1b0bcbc84f476fffe"],
  "@deepseek-ai/schemastery": ["3.21.0", "cfcbe46c7416bdb35ce891c252152bbf519e08199bede5930dd7cb880c65f1ef"],
  "@deepseek-ai/dsh-home-paths": ["0.4.0-rc.1", "eb8d2b6b458f5bf578b8252dc75e0ac695504cdb40b6a1ccfe4353fb14e3833f"],
  "@deepseek-ai/dsh-atomic-write": ["0.4.0-rc.1", "96c137875cb06d9cbf53f0e3ed2d910f0d759b049fe9d19c9d1f49ecb46b0e50"],
  "@deepseek-ai/dsh-llm": ["0.4.0-rc.1", "b23434626938745477f239bec0910eacf9fc935853a08340fd0f5ba4014a9614"],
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
  // rc.2 与 rc.1 的七个入口摘要相同，只有四个 DSH 包的版本号变化。
  const profile = new Map([
    ["--profile=0.4.0-rc.1", "0.4.0-rc.1"],
    ["--profile=0.4.0-rc.2", "0.4.0-rc.2"],
  ]).get(process.argv[3]);
  requireMatch(process.argv.length === (profile ? 4 : 3) && process.execArgv.includes("--experimental-import-meta-resolve") &&
    isAbsolute(process.env.DSH_HOST_DEPS_DIR ?? ""), "ERR_HOST_ARGS");
  const root = realpathSync(process.argv[2]);
  const host = realpathSync(process.env.DSH_HOST_DEPS_DIR);
  requireMatch(!lstatSync(join(root, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink(), "ERR_HOST_LINK");
  const hook = join(root, "scripts/_hostdeps-hooks.mjs");
  const text = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  requireMatch(text(hook) === text(new URL("../../scripts/_hostdeps-hooks.mjs", import.meta.url)), "ERR_HOST_HOOK");
  register(pathToFileURL(hook));

  const versions = profile
    ? Object.fromEntries(Object.entries(rc1Entries).map(([name, [version]]) =>
      [name, name.startsWith("@deepseek-ai/dsh-") ? profile : version]))
    : legacyVersions;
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
    const sha256 = createHash("sha256").update(readFileSync(entries[0])).digest("hex");
    if (profile) requireMatch(sha256 === rc1Entries[name][1], "ERR_HOST_HASH");
    packages[name] = { version: pkg.version, sha256 };
  }
  return { node: process.version, source: "DSH_HOST_DEPS_DIR", importers, packages };
}

try {
  console.log(JSON.stringify(verify(), null, 2));
} catch (error) {
  console.error(/^ERR_HOST_[A-Z]+$/.test(error.message) ? error.message : "ERR_HOST_RESOLVE");
  process.exitCode = 1;
}
