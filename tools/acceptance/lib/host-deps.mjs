// M7.1-R3.1: 真实宿主依赖校验与同步线程内 ESM 解析钩子（不执行包代码，不用 worker 线程）。
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { canonical, ensure } from "./identity.mjs";

export const HOST_PACKAGES = Object.freeze([
  "@deepseek-ai/dsh-llm-pi-ai",
  "undici",
  "@earendil-works/pi-ai",
  "@deepseek-ai/schemastery",
  "@deepseek-ai/dsh-home-paths",
  "@deepseek-ai/dsh-atomic-write",
  "@deepseek-ai/dsh-llm",
]);

function inside(parent, target) {
  const rel = relative(parent, target);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function splitName(specifier) {
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return [parts.slice(0, 2).join("/"), parts.slice(2).join("/")];
  return [parts[0], parts.slice(1).join("/")];
}

function pickCond(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const picked = pickCond(item);
      if (picked) return picked;
    }
    return null;
  }
  if (value && typeof value === "object") {
    return pickCond(value.import ?? value.default ?? value.node ?? value.module ?? null);
  }
  return null;
}

function entryOf(dir, sub = "") {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
  const ex = pkg.exports ?? null;
  if (!sub) {
    let rel = null;
    if (typeof ex === "string") rel = ex;
    else if (ex && typeof ex === "object") rel = pickCond(ex["."] ?? (ex.import || ex.default ? ex : null));
    if (!rel) rel = pkg.module || pkg.main || "index.js";
    const candidate = join(dir, rel);
    return existsSync(candidate) ? candidate : null;
  }
  const key = "./" + sub;
  let target = null;
  let mid = "";
  if (ex && typeof ex === "object") {
    target = ex[key] ?? null;
    if (!target) {
      for (const [pattern, val] of Object.entries(ex)) {
        if (!pattern.includes("*")) continue;
        const [pre, post] = pattern.split("*");
        if (key.startsWith(pre) && key.endsWith(post || "")) {
          mid = key.slice(pre.length, key.length - (post || "").length);
          target = val;
          break;
        }
      }
    }
  }
  let rel = pickCond(target);
  if (rel && mid) rel = rel.replace("*", mid);
  if (rel) {
    const candidate = join(dir, rel);
    if (existsSync(candidate)) return candidate;
  }
  const direct = join(dir, sub);
  for (const candidate of [direct, direct + ".js", direct + ".mjs"]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** 校验真实宿主依赖目录与 7 个必需包，返回不含绝对路径的版本与入口摘要。 */
export function inspectHostDeps(rawDir = process.env.DSH_HOST_DEPS_DIR) {
  ensure(typeof rawDir === "string" && rawDir.trim().length > 0 && isAbsolute(rawDir), "ERR_HOST_SOURCE");
  let dir;
  try {
    dir = canonical(rawDir);
    ensure(statSync(dir).isDirectory(), "ERR_HOST_SOURCE");
  } catch (error) {
    if (error?.code === "ERR_LINK") throw error;
    throw Object.assign(new Error("ERR_HOST_SOURCE"), { code: "ERR_HOST_SOURCE" });
  }
  const packages = {};
  for (const name of HOST_PACKAGES) {
    let pkgDir;
    try {
      pkgDir = realpathSync(join(dir, ...name.split("/")));
    } catch {
      ensure(false, "ERR_HOST_SOURCE");
    }
    ensure(inside(dir, pkgDir), "ERR_HOST_SOURCE");
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
    } catch {
      ensure(false, "ERR_HOST_SOURCE");
    }
    ensure(pkg.name === name && typeof pkg.version === "string" && pkg.version.length > 0, "ERR_HOST_SOURCE");
    const entry = entryOf(pkgDir, "");
    ensure(entry !== null, "ERR_HOST_SOURCE");
    const realEntry = realpathSync(entry);
    ensure(inside(pkgDir, realEntry), "ERR_HOST_SOURCE");
    const sha256 = createHash("sha256").update(readFileSync(realEntry)).digest("hex");
    packages[name] = { version: pkg.version, sha256 };
  }
  return { dir, summary: { source: "DSH_HOST_DEPS_DIR", packages } };
}

/** 同步线程内解析钩子：仅在默认解析失败时回落到已核验的只读 hostRoot。 */
export function registerHostDepsHook(hostRoot) {
  const root = realpathSync(hostRoot);
  const found = new Map();
  const resolvedPkgs = new Set();
  const locate = (name) => {
    if (found.has(name)) return found.get(name);
    const candidate = join(root, ...name.split("/"));
    const hit = existsSync(join(candidate, "package.json")) ? candidate : null;
    found.set(name, hit);
    return hit;
  };
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (err) {
        if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:") ||
            specifier.includes("://") || specifier.startsWith("data:")) {
          throw err;
        }
        const [name, sub] = splitName(specifier);
        const dir = locate(name);
        if (!dir) throw err;
        const hit = entryOf(dir, sub);
        if (!hit) throw err;
        const realHit = realpathSync(hit);
        if (!inside(root, realHit)) throw err;
        resolvedPkgs.add(name);
        return { url: pathToFileURL(realHit).href, shortCircuit: true };
      }
    },
  });
  return {
    deregister: () => hook.deregister(),
    resolved: () => [...resolvedPkgs].sort(),
  };
}
