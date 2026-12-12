/**
 * 操作员登记的真实到期时间 —— 兜底 trae / qoder 这类上游不返回逐包到期字段的渠道。
 *
 * 为什么需要它：trae 的 fetchCredits 只读 usage_summary（consumed/total/ratio），
 * 没有任何逐包到期字段；qoder 同理。credit-expiry-policy 只能给「当前自然月末」的
 * 保守估算，导致两条 trae 都被标成同一天到期、烧钱顺序失真（dd 其实 12/11 就到期，
 * 特依安要到 2027/01/09）。操作员把用量管理页截图里的真实到期登记到
 * ~/.dsh/pool-expiry-real.json，池内核优先用登记值；每天签到真到账（credited>0）后，
 * 把该路由的登记到期日 +1 天（签到 +100，新那笔比前一笔晚一天过期）。
 *
 * 登记文件格式：
 * {
 *   "version": 1,
 *   "updatedAt": "2026-11-29T06:50:00.000Z",
 *   "routes": {
 *     "trae":  { "expiryAt": "2027-01-09T13:44:00.000Z", "note": "特依安，大学生认证奖励 2027/01/09 21:44", "source": "screenshot" },
 *     "trae2": { "expiryAt": "2026-12-11T00:26:00.000Z", "note": "dd，最早一笔 2026/12/11 08:26", "source": "screenshot" }
 *   }
 * }
 * 键 = routeKey（= channelId）。DSH_POOL_EXPIRY_REGISTRY 改路径；DSH_POOL_EXPIRY_REGISTRY_DISABLE=1 关闭。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dshHomeStatus, tryDshHomeDir } from "./dsh-home.js";

const DAY = 24 * 60 * 60 * 1000;

// ux-v58：路径来源不再自己兜底，统一交给 lib/shared/dsh-home.js。
//
// 删除的那段是「宿主包解析不到就静默回退 ~/.dsh」——Muse / Gemini 定稿点名要删：
// 宿主用 --dsh-home / DSH_HOME 指向别的目录时，插件会读写另一棵目录且**毫无报错**，
// 症状恰好是「面板一直显示 11/30 政策估算，登记像没生效」这种静默脑裂。
// 现在的顺序是 注入 → DSH_HOME → 宿主包 → fail-fast，理由见 dsh-home.js 顶部。
let lastError = "";

function registryPath() {
  if (process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE === "1") return undefined;
  const override = process.env.DSH_POOL_EXPIRY_REGISTRY;
  if (typeof override === "string" && override !== "") return override;
  const home = tryDshHomeDir();
  if (home === undefined) {
    lastError = dshHomeStatus().error;
    return undefined;
  }
  lastError = "";
  return join(home, "pool-expiry-real.json");
}

/**
 * 登记表的路径与最近一次解析失败原因（给面板 / 自检看）。
 * path===undefined 且 error!=="" 表示「路径来源全空」：登记表整条失效，
 * 到期日退回政策估算（expiryEstimated:true），面板能直接显示原因。
 */
export function registryStatus() {
  return { path: registryPath(), error: lastError, disabled: process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE === "1" };
}

let cache = { path: undefined, mtime: -1, doc: undefined };

function readDoc() {
  const path = registryPath();
  if (path === undefined) return undefined;
  try {
    const st = statSync(path);
    if (cache.path === path && cache.mtime === st.mtimeMs && cache.doc !== undefined) return cache.doc;
    if (!existsSync(path)) { cache = { path, mtime: -1, doc: undefined }; return undefined; }
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const doc = raw && raw.version === 1 && raw.routes && typeof raw.routes === "object" ? raw : undefined;
    cache = { path, mtime: st.mtimeMs, doc };
    return doc;
  } catch {
    cache = { path, mtime: -1, doc: undefined };
    return undefined;
  }
}

function toMs(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") { const t = Date.parse(v); return Number.isNaN(t) ? undefined : t; }
  return undefined;
}

/** 返回登记的到期毫秒数 + 原始条目；未登记 / 禁用 / 解析失败 → undefined。 */
export function registryExpiry(routeKey) {
  if (typeof routeKey !== "string" || routeKey === "") return undefined;
  const doc = readDoc();
  const entry = doc?.routes?.[routeKey];
  if (!entry || typeof entry !== "object") return undefined;
  const expiryMs = toMs(entry.expiryAt);
  if (expiryMs === undefined) return undefined;
  return { expiryMs, entry };
}

function beijingDayOf(ms) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function writeDoc(doc) {
  const path = registryPath();
  if (path === undefined) return undefined;
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    doc.updatedAt = new Date().toISOString();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: "utf8" });
    renameSync(tmp, path);
    try { cache = { path, mtime: statSync(path).mtimeMs, doc }; } catch {}
    return doc;
  } catch {
    try { unlinkSync(tmp); } catch {}
    return undefined;
  }
}

/** 把某路由的登记到期日往后推 days 天（签到真到账后调用）；未登记则不动。返回新条目。 */
export function rollRegistryExpiry(routeKey, days = 1, options = {}) {
  if (typeof routeKey !== "string" || routeKey === "") return undefined;
  const rawDoc = readDoc();
  const rawEntry = rawDoc?.routes?.[routeKey];
  if (!rawEntry || typeof rawEntry !== "object") return undefined;
  const expiryMs = toMs(rawEntry.expiryAt);
  if (expiryMs === undefined) return undefined;
  const nowMs = Date.now();
  if (options?.force !== true && typeof rawEntry.rolledAt === "string") {
    const rolledMs = Date.parse(rawEntry.rolledAt);
    if (!Number.isNaN(rolledMs) && beijingDayOf(rolledMs) === beijingDayOf(nowMs)) {
      return { ...rawEntry };
    }
  }
  const nextDoc = structuredClone(rawDoc);
  const nextEntry = nextDoc.routes[routeKey];
  nextEntry.expiryAt = new Date(expiryMs + days * DAY).toISOString();
  nextEntry.rolledAt = new Date(nowMs).toISOString();
  nextEntry.rollDays = (nextEntry.rollDays ?? 0) + days;
  return writeDoc(nextDoc)?.routes?.[routeKey];
}

/** 供操作员 / 测试写入一条登记（覆盖）。 */
export function writeRegistryEntry(routeKey, entry) {
  if (typeof routeKey !== "string" || routeKey === "") return undefined;
  const rawDoc = readDoc();
  const nextDoc = rawDoc ? structuredClone(rawDoc) : { version: 1, updatedAt: "", routes: {} };
  if (!nextDoc.routes || typeof nextDoc.routes !== "object") nextDoc.routes = {};
  nextDoc.routes[routeKey] = { ...entry };
  return writeDoc(nextDoc)?.routes?.[routeKey];
}
