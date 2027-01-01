import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { SourceTextModule } from "node:vm";
import { digest, expectedNames } from "./manifest.mjs";

export function snapshot(root, { checkout = false } = {}) {
  const list = [];
  function walk(dir) {
    for (const name of readdirSync(join(root, dir))) {
      if (checkout && !dir && name === ".git") continue;
      const path = dir + name;
      const file = join(root, path);
      const stat = lstatSync(file);
      assert(!stat.isSymbolicLink() && realpathSync(file) === file, "linked entry");
      if (stat.isDirectory()) walk(path + "/");
      else {
        assert(stat.isFile() && stat.nlink === 1, "not a plain file");
        list.push({ path, size: stat.size, sha256: digest(readFileSync(file)) });
      }
    }
  }
  walk("");
  return list.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function contract(pkg, names) {
  assert.equal(pkg.name, "dsh-camel-pool");
  assert.equal(pkg.main, "lib/index.js");
  assert.equal(pkg.icon, "./icon.svg");
  assert.deepEqual(pkg.exports, {
    ".": { default: "./lib/index.js" }, "./client": "./lib/client.js", "./icon": pkg.icon,
    "./cordis.patch.yml": "./cordis.patch.yml", "./package.json": "./package.json",
  });
  assert.equal(pkg.dsh.bundle.patch, pkg.exports["./cordis.patch.yml"]);
  assert.equal(pkg.dsh.compatibility.dsh, ">=0.1.7 <0.4.0-0 || 0.4.0-rc.1 || 0.4.0-rc.2");
  assert(!Object.hasOwn(pkg.engines, "dsh"), "engines.dsh would override all dsh peer checks");
  const peers = Object.entries(pkg.peerDependencies).filter(([name]) => name.startsWith("@deepseek-ai/dsh-"));
  assert.equal(peers.length, 7);
  for (const [name, range] of peers) {
    assert.equal(range, "^0.1.5-rc.1 || ^0.1.6-alpha.1 || ^0.1.7-alpha.1 || ^0.2.0-rc.2 || >=0.2.0-rc.1 <0.4.0-0 || 0.4.0-rc.1 || 0.4.0-rc.2",
      "unexpected dsh range: " + name);
    assert.equal(pkg.peerDependenciesMeta[name].optional, true);
  }
  assert.equal(pkg.engines.node, "^22.19.0 || >=24.0.0");
  assert.equal(pkg.dsh.client.platform, "web");
  assert.deepEqual(pkg.dsh.client.inject, ["api-remotes", "api-session-controller", "client-ui-renderer",
    "client-ui-conversation", "client-ui-model-selection", "client-ui-plugin-manager", "client-ui-sidebar",
    "client-locale"].map(id => "@deepseek-ai/dsh-" + id));
  for (const key of Object.keys(pkg.scripts)) {
    assert(!/^(?:pre|post)?(?:pack|prepare|install|publish|publishOnly|version|shrinkwrap)$/.test(key), "lifecycle script");
  }
  const required = ["lib/providers/optional.js", "lib/providers/pool/index.js", "scripts/client-parts.mjs",
    "scripts/fixtures/virtual-driver.js", "icon.svg", "cordis.patch.yml", "lib/client.js", "lib/index.js", "CHANGELOG.md"];
  for (const command of Object.values(pkg.scripts)) {
    for (const [, script] of command.matchAll(/\bnode (scripts\/[\w./-]+\.mjs)/g)) required.push(script);
  }
  for (const file of required) assert(names.includes(file), "missing entry: " + file);
}

export function source(root, sha) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trimEnd();
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(realpathSync(root), resolve(root));
  assert.equal(realpathSync(git("rev-parse", "--show-toplevel")), root);
  assert(lstatSync(join(root, ".git")).isDirectory(), "independent clone required");
  assert.equal(git("branch", "--show-current"), "refactor/v2");
  assert.equal(git("rev-parse", "HEAD"), sha);
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  const blobs = new Map(git("ls-tree", "-r", "-z", sha).split("\0").filter(Boolean).map(line => {
    const [, hash, name] = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(line);
    return [name, hash];
  }));
  const tracked = [...blobs.keys()].sort();
  const disk = snapshot(root, { checkout: true });
  assert.deepEqual(disk.map(f => f.path), tracked, "checkout has missing or extra files");
  for (const { path, size } of disk) {
    const bytes = readFileSync(join(root, path));
    const id = digest(Buffer.concat([Buffer.from("blob " + size + "\0"), bytes]), "sha1");
    assert.equal(id, blobs.get(path), "Git byte mismatch: " + path);
  }
  const pkg = JSON.parse(readFileSync(join(root, "package.json")));
  const names = expectedNames(tracked, pkg.files);
  contract(pkg, names);
  let relativeImports = 0;
  for (const file of names) {
    const text = readFileSync(join(root, file), "utf8");
    assert(!/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|(?:ghp_|github_pat_)[A-Za-z0-9_]{30,}/.test(text), "review secret marker");
    if (!/^(?:lib|scripts)\/.*\.m?js$/.test(file)) continue;
    const mod = new SourceTextModule(text, { identifier: file });
    for (const spec of mod.dependencySpecifiers) {
      if (!spec.startsWith(".")) continue;
      const to = posix.join(posix.dirname(file), spec.split(/[?#]/)[0]);
      assert(names.includes(to), "missing import: " + to);
      relativeImports++;
    }
  }
  return { sha, tree: git("rev-parse", "HEAD^{tree}"), tracked: tracked.length, relativeImports,
    name: pkg.name, version: pkg.version, expected: disk.filter(f => names.includes(f.path)) };
}
