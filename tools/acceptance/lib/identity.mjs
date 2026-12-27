import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PINS = Object.freeze({
  A: "ce36cb307e3590aa6aa2b3d2690039187d2a5fe9",
  B: "ac79bf8d02ec309926e61bf5e48ba9ae43507f14",
});
export const HERE = fileURLToPath(new URL("../", import.meta.url));
const repo = resolve(HERE, "../..");

export function ensure(value, code) {
  if (!value) throw Object.assign(new Error(code), { code });
}

function inside(parent, path) {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

export function canonical(path) {
  let current = path;
  while (current !== dirname(current)) {
    ensure(!lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink(), "ERR_LINK");
    current = dirname(current);
  }
  return realpathSync(path);
}

function files(root, prefix = "") {
  const list = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const path = prefix + name;
    const entry = lstatSync(join(root, path));
    if (entry.isDirectory()) {
      const sub = files(root, path + "/");
      ensure(sub.length > 0, "ERR_TREE_MISMATCH");
      list.push(...sub);
    } else {
      ensure(entry.isFile() && entry.nlink === 1, "ERR_TREE_MISMATCH");
      list.push(path);
    }
  }
  return list;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const blob = (bytes) => createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");

function git(...args) {
  return execFileSync("git", ["--no-replace-objects", "-C", repo, ...args], {
    windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
}

// pin → 完整 Git blob 清单，导出目录不能夹带未跟踪文件、依赖目录或链接。
function manifest(sha) {
  const entries = git("ls-tree", "-r", "-z", sha).split("\0").filter(Boolean);
  return new Map(entries.map((line) => {
    const match = /^100(?:644|755) blob (\w{40})\t(.+)$/u.exec(line);
    ensure(match, "ERR_TREE_MISMATCH");
    return [match[2], match[1]];
  }));
}

export function treeDigest(root, expected) {
  const paths = files(root);
  if (expected) ensure(expected.size === paths.length, "ERR_TREE_MISMATCH");
  const hashes = [];
  for (const name of paths) {
    if (expected) ensure(expected.has(name), "ERR_TREE_MISMATCH");
    const bytes = readFileSync(join(root, name));
    if (expected && blob(bytes) !== expected.get(name)) {
      // Windows 的 git archive 可能导出 CRLF。只允许这一个可逆差异，另存原始字节摘要。
      const lf = Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
      ensure(!bytes.includes(0) && blob(lf) === expected.get(name), "ERR_TREE_MISMATCH");
    }
    hashes.push([name, sha256(bytes)]);
  }
  return sha256(JSON.stringify(hashes));
}

export function preflight(options) {
  const a = canonical(options.a);
  const b = canonical(options.b);
  const out = lstatSync(options.out, { throwIfNoEntry: false }) ? canonical(options.out)
    : join(canonical(dirname(options.out)), basename(options.out));
  const roots = [canonical(repo), a, b, out];
  for (const parent of roots) {
    ensure(roots.filter((path) => inside(parent, path)).length === 1, "ERR_OVERLAP");
  }
  const trees = {};
  for (const [id, sha] of Object.entries(PINS)) {
    const expected = manifest(sha);
    const digest = treeDigest(id === "A" ? a : b, expected);
    trees[id] = { sha, gitTree: git("rev-parse", sha + "^{tree}").trim(), files: expected.size, digest };
  }
  return { trees, harness: treeDigest(HERE), node: process.version, platform: process.platform, arch: process.arch };
}
