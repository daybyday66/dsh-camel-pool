import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createSandbox } from "../lib/sandbox.mjs";
import { digest, inspectTar, verifyPack } from "./manifest.mjs";
import { snapshot, source } from "./source.mjs";
import { unpacked } from "./unpacked.mjs";

const [sha, target] = process.argv.slice(2);
const root = realpathSync(process.cwd());
assert.equal(root, realpathSync(fileURLToPath(new URL("../../../", import.meta.url))));
assert(isAbsolute(target) && resolve(target) === target, "new absolute output directory required");
assert.equal(realpathSync(dirname(target)), dirname(target), "linked parent");
const rel = relative(root, target);
assert(isAbsolute(rel) || rel.startsWith(".." + sep), "output inside checkout");
const start = new Date().toISOString();
const before = source(root, sha);
const { expected, ...identity } = before;
mkdirSync(target);
const save = (name, value) => {
  const data = JSON.stringify(value, null, 2) + "\n";
  writeFileSync(join(target, name), data, { flag: "wx" });
  return digest(data);
};
const manifestSha256 = save("manifest.json", expected);

function pack() {
  const box = createSandbox({ id: "pack" });
  try {
    // Use the installed npm CLI directly. No shell interpolation, npx or registry.
    const npm = realpathSync(join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"));
    const env = { ...box.env, npm_config_cache: box.path("cache"), npm_config_update_notifier: "false" };
    function run(args) {
      const result = JSON.parse(execFileSync(process.execPath,
        [npm, "pack", "--offline", "--ignore-scripts", "--json", ...args],
        { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 60000 }));
      assert.equal(result.length, 1);
      const [info] = result;
      assert.equal(info.name, identity.name);
      assert.equal(info.version, identity.version);
      assert.deepEqual(info.bundled, []);
      return info;
    }
    const dry = run(["--dry-run"]);
    save("dry.json", dry);
    const actual = run(["--pack-destination", target]);
    save("actual.json", actual);
    const archives = readdirSync(target).filter(name => name.endsWith(".tgz"));
    assert.deepEqual(archives, [actual.filename]);
    const path = join(target, archives[0]);
    const bytes = readFileSync(path);
    for (const report of [dry, actual]) verifyPack(report, expected, bytes);
    const contents = inspectTar(bytes, expected);
    const listed = execFileSync("tar", ["-tf", path], { encoding: "utf8", windowsHide: true }).trimEnd().split(/\r?\n/);
    assert.deepEqual(listed, [...contents.keys()].map(name => "package/" + name));
    writeFileSync(join(target, "entries.txt"), listed.join("\n") + "\n", { flag: "wx" });
    return { filename: basename(path), contents, packageSha256: digest(bytes), size: bytes.length };
  } finally {
    box.dispose();
    assert.equal(box.errors.length, 0);
  }
}

const { filename, contents, packageSha256, size } = pack();
const dir = join(target, "package");
mkdirSync(dir);
for (const [name, bytes] of contents) {
  const file = join(dir, name);
  mkdirSync(dirname(file), { recursive: true });
  assert.equal(realpathSync(dirname(file)), dirname(file));
  writeFileSync(file, bytes, { flag: "wx" });
}
assert.deepEqual(snapshot(dir), expected);
const k01 = { ...identity, start, filename, size, packageSha256, manifestSha256,
  clientSha256: expected.find(file => file.path === "lib/client.js").sha256, files: expected.length };
save("K01.json", k01);
console.log("K01", k01);
const result = unpacked(dir);
assert.deepEqual(snapshot(dir), expected);
assert.deepEqual(source(root, sha), before);
assert.equal(digest(readFileSync(join(target, filename))), packageSha256);
for (const [id, checks] of [["K02", result.full], ["K03", result.degraded]]) {
  save(id + ".json", { sha, packageSha256, checks, end: new Date().toISOString() });
  console.log(id, checks.map(c => c.mode).join(", "));
}
