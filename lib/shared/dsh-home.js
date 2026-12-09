/**
 * DSH 家目录解析 —— 全插件唯一一处（ux-v58，Muse / Gemini 定稿）。
 *
 * 为什么收敛：以前每个小模块各写一份「DSH_HOME 优先，否则 join(homedir(), '.dsh')」，
 * 连路径都分散在六处。宿主一旦用 --dsh-home / DSH_HOME 指向别的目录，任何一处回退
 * 成功都会造成「宿主写 A、插件读 B」的静默脑裂 —— 症状是面板一直显示政策估算、
 * 登记像没生效、凭据粘贴了却不认，而且**没有任何报错**。
 *
 * 解析顺序（严格按定稿）：
 *   ① 显式注入 configureDshHome(dir) —— 宿主加载时传 resolveDshHome()，单测传 tmpdir；
 *   ② 环境变量 DSH_HOME；
 *   ③ 宿主包 @deepseek-ai/dsh-home-paths 的 resolveDshHome()；
 *   ④ 三者皆无 → 抛错（fail-fast），不再静默猜 ~/.dsh。
 *
 * 宿主包用 createRequire 惰性解析：它在真宿主里一定有，独立跑 check 的沙箱里不一定
 * ——惰性 + 只在③才尝试，才能既保证生产正确、又让 check 脚本用 env / 注入绕过。
 */
import { createRequire } from "node:module";
import { join } from "node:path";

let injectedDir;
let hostRequireOverride;

/**
 * 显式注入家目录；传空 / 非字符串等于清空注入。
 * 第二个参数仅供自检替换宿主包解析器，验证“宿主包不可用”的 fail-fast 分支；
 * 省略时同时清掉该测试替换，避免污染后续断言。
 */
export function configureDshHome(dir, options) {
  const value = typeof dir === "string" ? dir.trim() : "";
  injectedDir = value === "" ? undefined : value;
  hostRequireOverride = typeof options?.hostRequire === "function" ? options.hostRequire : undefined;
}

/** 当前生效的家目录；解析不到就抛错（调用方要兜住）。 */
export function dshHomeDir() {
  if (typeof injectedDir === "string" && injectedDir !== "") return injectedDir;
  const env = process.env.DSH_HOME?.trim();
  if (env !== undefined && env !== "") return env;
  let reason = "宿主包不可用";
  try {
    const loadHostPackage = hostRequireOverride || createRequire(import.meta.url);
    const mod = loadHostPackage("@deepseek-ai/dsh-home-paths");
    const dir = typeof mod.resolveDshHome === "function" ? mod.resolveDshHome() : undefined;
    if (typeof dir === "string" && dir.trim() !== "") return dir.trim();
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
      try { console.warn("[dsh-camel-pool] DSH 家目录解析失败，改用进程目录兜底：", error instanceof Error ? error.message : String(error)); } catch { /* 没有 console */ }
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
