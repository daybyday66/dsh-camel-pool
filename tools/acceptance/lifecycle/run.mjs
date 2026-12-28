// Each suite shares one process and one host. The parent owns all disk cleanup.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { createSandbox } from "../lib/sandbox.mjs";
import { inspectHostDeps } from "../lib/host-deps.mjs";
import { seed } from "../lib/fixtures.mjs";

const [suite, checkout, sha] = process.argv.slice(2);
const budgets = new Map([["pool", 90000], ["panel", 150000], ["preview", 45000], ["soak", 960000]]);
assert(budgets.has(suite) && /^[a-f0-9]{40}$/.test(sha), "run.mjs pool|panel|preview|soak CLEAN_CHECKOUT FULL_SHA");
const tree = realpathSync(checkout);
const git = (...args) => execFileSync("git", args, { cwd: tree, encoding: "utf8", windowsHide: true }).trim();
function fingerprint() {
  assert.equal(git("rev-parse", "HEAD"), sha);
  assert.equal(git("branch", "--show-current"), "refactor/v2");
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "");
  assert(!existsSync(join(tree, "node_modules")), "use a clean local clone");
  const hash = createHash("sha256");
  for (const dir of [import.meta.dirname, join(import.meta.dirname, "../lib")]) {
    for (const file of readdirSync(dir).filter(f => f.endsWith(".mjs")).sort()) {
      hash.update(file).update(readFileSync(join(dir, file)));
    }
  }
  return { tool: hash.digest("hex"), deps: inspectHostDeps() };
}
const before = fingerprint();
const box = createSandbox({ id: suite });
let row;
try {
  seed("T", { sandbox: box });
  const roots = [tree, join(import.meta.dirname, ".."), box.root, before.deps.dir];
  const child = spawnSync(process.execPath, ["--permission", ...roots.map(p => "--allow-fs-read=" + p),
    "--allow-fs-write=" + box.root, join(import.meta.dirname, "worker.mjs"), suite, tree, before.deps.dir], {
    cwd: box.dirs.cwd, env: { ...box.env, DSH_POOL_SHIM_TOKEN: "random" },
    stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", windowsHide: true, timeout: budgets.get(suite), maxBuffer: 8 * 1024 * 1024,
  });
  if (child.error) throw child.error;
  assert.equal(child.status, 0, "worker failed");
  row = JSON.parse(child.stdout);
  assert.equal(row.suite, suite);
  assert.deepEqual(fingerprint(), before);
} finally {
  box.dispose();
  assert.equal(box.errors.length, 0);
  assert(!existsSync(box.root));
}
console.log(JSON.stringify({ sha, tool: before.tool, host: before.deps.summary, ...row, cleaned: true }));
