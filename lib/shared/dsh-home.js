/**
 * 所有持久化路径共用同一来源。宿主包可以是 ESM，不能假设 require 能加载。
 * 只有宿主路径模块确实缺席时才采用标准用户目录，解析器自身出错不能跨实例读写。
 */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const hostPaths = await import("@deepseek-ai/dsh-home-paths").catch(error => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("package '@deepseek-ai/dsh-home-paths'")) return null;
  return { resolveDshHome() { throw error; } };
});

function absoluteHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return resolve(homedir(), value.slice(2));
  return resolve(value);
}

let injectedDir;
let hostRequireOverride;

/**
 * 显式注入家目录；传空 / 非字符串等于清空注入。
 * 第二个参数仅供自检替换宿主包解析器，验证“宿主包不可用”的 fail-fast 分支；
 * 省略时同时清掉该测试替换，避免污染后续断言。
 */
export function configureDshHome(dir, options) {
  const value = typeof dir === "string" ? dir.trim() : "";
  injectedDir = value === "" ? undefined : absoluteHome(value);
  hostRequireOverride = typeof options?.hostRequire === "function" ? options.hostRequire : undefined;
}

/** 当前生效的家目录；解析不到就抛错（调用方要兜住）。 */
export function dshHomeDir() {
  if (typeof injectedDir === "string" && injectedDir !== "") return injectedDir;
  const env = process.env.DSH_HOME?.trim();
  if (env !== undefined && env !== "") return absoluteHome(env);
  let reason = "宿主包不可用";
  try {
    const mod = hostRequireOverride ? hostRequireOverride("@deepseek-ai/dsh-home-paths") : hostPaths;
    if (mod === null) return join(homedir(), ".dsh");
    const resolveHome = mod.resolveDshHome ?? mod.getDshHomeDir;
    const dir = typeof resolveHome === "function" ? resolveHome() : undefined;
    if (typeof dir === "string" && dir.trim() !== "") return absoluteHome(dir.trim());
    reason = "宿主包 resolveDshHome() 返回空目录";
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  throw new Error(
    "无法解析 DSH 家目录：未注入（configureDshHome）、未设 DSH_HOME、宿主包 @deepseek-ai/dsh-home-paths 也不可用（"
      + reason + "）。拒绝静默回退 ~/.dsh —— 那会让插件与宿主读写不同的目录。",
  );
}

/**
 * 同上，但解析不到只返回 undefined（热路径：日志 / 账本不该因此抛断请求）。
 *
 * 出口一定要有声音：静默是这轮故障最难查的地方。第一次解析失败时打一条 warn，
 * 之后不再刷（每请求一条会把日志淹掉）。
 */
let warnedOnce = false;
export function tryDshHomeDir() {
  try { return dshHomeDir(); }
  catch (error) {
    if (!warnedOnce) {
      warnedOnce = true;
      try { console.warn("[dsh-camel-pool] DSH 家目录解析失败，已跳过依赖此目录的操作：", error instanceof Error ? error.message : String(error)); } catch { /* 没有 console */ }
    }
    return undefined;
  }
}

/** 拼一个家目录下的路径；解析不到返回 undefined。 */
export function dshHomePath(...segments) {
  const home = tryDshHomeDir();
  return home === undefined ? undefined : join(home, ...segments);
}

/** 供自检读：解析状态与失败原因，不抛。 */
export function dshHomeStatus() {
  try { return { dir: dshHomeDir(), error: "" }; }
  catch (error) { return { dir: undefined, error: error instanceof Error ? error.message : String(error) }; }
}
