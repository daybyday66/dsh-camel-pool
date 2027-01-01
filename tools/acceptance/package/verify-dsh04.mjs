#!/usr/bin/env node
// 在一次性 profile 中走宿主默认兼容性判断与补丁加载，不启动桌面或写入用户配置。
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createSandbox } from "../lib/sandbox.mjs";
import { digest } from "./manifest.mjs";
import { snapshot } from "./source.mjs";

assert.equal(process.argv.length, 3);
assert(isAbsolute(process.env.DSH_HOST_DEPS_DIR ?? ""));
const host = realpathSync(process.env.DSH_HOST_DEPS_DIR);
const root = realpathSync(process.argv[2]);
for (const name of [".git", "node_modules"]) assert(!existsSync(join(root, name)), "use unpacked package");
const files = snapshot(root);
const pkg = JSON.parse(readFileSync(join(root, "package.json")));
assert.equal(pkg.name, "dsh-camel-pool");
assert.equal(pkg.dsh.compatibility.dsh, ">=0.1.7 <0.4.0-0 || 0.4.0-rc.1 || 0.4.0-rc.2");
assert(!Object.hasOwn(pkg.engines, "dsh"));
const peers = Object.keys(pkg.peerDependencies).filter(name => name.startsWith("@deepseek-ai/dsh-")).sort();
assert.equal(peers.length, 7);

const anchor = join(host, "@deepseek-ai/dsh-app-boot/package.json");
const entry = join(host, "@deepseek-ai/dsh-app-boot/lib/index.js");
const appBootSha256 = digest(readFileSync(entry));
assert.equal(appBootSha256, "301398a745bafd73cae5137f0b580c6dfe484f281da67ebc3845a1c89ebc589e");
const boot = await import(pathToFileURL(entry));
const runtime = boot.getDshRuntimeVersion();
const supported04 = ["0.4.0-rc.1", "0.4.0-rc.2"];
assert.ok(supported04.includes(runtime));
assert.equal(JSON.parse(readFileSync(anchor)).version, runtime);
assert.equal(boot.evaluatePluginCompatibility(pkg), undefined);
const matrix = [];
for (const version of ["0.3.0-rc.5", ...supported04, "0.4.0-rc.0", "0.4.0-rc.3", "0.4.0", "0.4.1"]) {
  const result = boot.evaluatePluginCompatibility(pkg, {}, version);
  if (supported04.includes(version) || version === "0.3.0-rc.5") assert.equal(result, undefined);
  else {
    assert.equal(result.exempted, false);
    assert.deepEqual(Object.keys(result.requirements).sort(), peers);
  }
  matrix.push({ version, accepted: !result, unmet: Object.keys(result?.requirements ?? {}).length });
}
// 防止今后改成整包豁免，或仅检查其中一项依赖。
for (const peer of peers) {
  const partial = structuredClone(pkg);
  const range = partial.peerDependencies[peer];
  const alternatives = range.split(" || ");
  assert.ok(alternatives.includes(runtime));
  partial.peerDependencies[peer] = alternatives.filter(value => value !== runtime).join(" || ");
  const result = boot.evaluatePluginCompatibility(partial);
  assert.equal(result.exempted, false);
  assert.deepEqual(Object.keys(result.requirements), [peer]);
}

const box = createSandbox();
try {
  const site = box.path("profile");
  const dir = join(site, "node_modules", pkg.name);
  mkdirSync(dir, { recursive: true });
  cpSync(root, dir, { recursive: true });
  assert.deepEqual(snapshot(dir), files);
  const profile = { name: "fixture", version: "0.0.1", private: true, dsh: { profile: { bundles: [pkg.name] } } };
  writeFileSync(join(site, "package.json"), JSON.stringify(profile));
  const { layers, skippedBundles } = boot.loadProfileDirectory("fixture", site, anchor, { userLayer: false });
  assert(!existsSync(join(site, "compatibility.json")));
  assert.deepEqual(skippedBundles, []);
  assert.equal(layers.length, 1);
  const [layer] = layers;
  assert.equal(layer.packageName, pkg.name);
  assert.equal(realpathSync(layer.packageDir), dir);
  assert.deepEqual(layer.patchPaths, [join(dir, "cordis.patch.yml")]);
  assert.deepEqual(layer.patches, [{ insert: [{ id: pkg.name, name: pkg.name }] }]);
  console.log(JSON.stringify({ runtime, appBootSha256, plugin: pkg.version, matrix, singleOmissions: peers,
    layers: layers.length, patches: layer.patches, skippedBundles, exemptions: false }, null, 2));
} finally {
  box.dispose();
  assert.equal(box.errors.length, 0);
}
