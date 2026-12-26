// scripts/_paths.mjs —— 脚本自定位与宿主依赖预检
//
// 背景（ux-v15 补丁）：
//  1) 老脚本用 `process.argv[2] || process.cwd()` 当仓库根。只要不是「在仓库根下执行」，
//     ROOT 就静默指向别处，import 拼出的路径不存在 → ERR_MODULE_NOT_FOUND 一堆栈。
//     这里改成从 import.meta.url 推导，cwd 完全不参与；确需覆盖时走 argv[2] / 环境变量。
//  2) lib/providers/pool/index.js 依赖宿主运行时提供的 @earendil-works/pi-ai 等包。
//     宿主换包形式（asar）或 node_modules 链接断掉时，独立跑脚本会抛 ERR_MODULE_NOT_FOUND。
//     这类失败是环境问题，不是插件缺陷 —— 打印 SKIP 并 exit 0，别伪装成代码崩了。

import fs from "node:fs";
import path from "node:path";
import { createRequire, register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPTS_DIR, "..");

/** 仓库根：argv[2] / DSH_CAMEL_POOL_ROOT 显式指定 > 从本文件位置推导。*/
export function repoRoot(explicit) {
  const cand = explicit || process.env.DSH_CAMEL_POOL_ROOT;
  if (cand) {
    const abs = path.resolve(cand);
    if (!fs.existsSync(path.join(abs, "package.json"))) {
      throw new Error("[paths] 指定的仓库根里没有 package.json：" + abs);
    }
    return abs;
  }
  return REPO_ROOT;
}

/** 以仓库根为基准 import 相对模块，避免手写 path.join + pathToFileURL。*/
export function importFromRoot(rel, root = REPO_ROOT) {
  return import(pathToFileURL(path.join(root, rel)).href);
}

/** 宿主依赖里哪些解析不到（插件在宿主内跑时由宿主提供）。*/
export function missingHostDeps(names, root = REPO_ROOT) {
  const req = createRequire(path.join(root, "package.json"));
  const missing = [];
  for (const name of names) {
    try {
      req.resolve(name);
      continue;
    } catch {
      // ESM-only 包若 exports 不含 require 条件，require.resolve 也会失败；
      // 再用包目录兜底探测一次，避免把「能 import 但 require 不了」误判成缺失。
      const dir = path.join(root, "node_modules", ...name.split("/"));
      if (fs.existsSync(path.join(dir, "package.json"))) continue;
      missing.push(name);
    }
  }
  return missing;
}

const REQUIRED_HOST_DEP_PACKAGES = [
  "@deepseek-ai/dsh-llm-pi-ai",
  "undici",
];

/** 校验显式设置的 DSH_HOST_DEPS_DIR 是否存在且包含必需宿主依赖包。 */
export function assertValidHostDepsDir() {
  const raw = process.env.DSH_HOST_DEPS_DIR;
  if (!raw || raw.trim() === "") return undefined;
  const resolved = path.resolve(raw.trim());
  let reason = "";
  let isDir = false;
  try {
    isDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) {
    reason = "目录不存在";
  } else {
    const missing = REQUIRED_HOST_DEP_PACKAGES.filter(
      (name) => !fs.existsSync(path.join(resolved, ...name.split("/"), "package.json")),
    );
    if (missing.length > 0) reason = "缺少 " + missing.map((name) => name + "/package.json").join("、");
  }
  if (reason) {
    console.error(`[hostdeps] DSH_HOST_DEPS_DIR 无效：${resolved}（${reason}）`);
    console.error(`[hostdeps] Windows 宿主依赖路径应为：%LOCALAPPDATA%\\Programs\\DeepSeek Harness\\resources\\app\\dsh\\node_modules（注意不是显示名 "the coding assistant" 目录）`);
    process.exit(1);
  }
  return resolved;
}

/** 注册宿主依赖兜底解析（详见 _hostdeps-hooks.mjs）。
 *
 * 必须在 import lib/providers/pool/index.js 之前调用：
 *   import { installHostDeps } from "./_paths.mjs";
 *   installHostDeps();
 * 只影响本进程，不动 profile、不动宿主。*/
export function installHostDeps() {
  assertValidHostDepsDir();
  const hookUrl = pathToFileURL(path.join(SCRIPTS_DIR, "_hostdeps-hooks.mjs")).href;
  register(hookUrl);
}

/** 环境不满足时优雅跳过：退出码 0，且输出里带 SKIP 便于 CI 过滤。*/
export function skip(script, reason) {
  console.log("SKIP " + script + " —— " + reason);
  process.exit(0);
}

/** 历史工具只能随可选的旧版 Gemini 源码运行，启动监听前先检查入口。 */
export function legacyGemini(root, files) {
  const dir = path.join(root, "lib", "providers", "gemini");
  if (!files.every(file => fs.existsSync(path.join(dir, file)))) {
    skip("Gemini", "当前发行版不含旧版 Gemini 模块，驼峰运行不需要它");
  }
  return dir;
}
