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
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { createRequire } from "node:module";

const DAY = 24 * 60 * 60 * 1000;

function dshHome() {
  // dsh-home-paths 是 peerDependency：宿主里一定有，独立跑 check 的沙箱里不一定。
  // 同步解析失败时回退到 ~/.dsh（与 connect-auth / checkin-retry 同一棵目录）。
  try { return createRequire(import.meta.url)("@deepseek-ai/dsh-home-paths").resolveDshHome(); }
  catch { return join(homedir(), ".dsh"); }
}

function registryPath() {
  if (process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE === "1") return undefined;
  const override = process.env.DSH_POOL_EXPIRY_REGISTRY;
  if (typeof override === "string" && override !== "") return override;
  try { return join(dshHome(), "pool-expiry-real.json"); }
  catch { return undefined; }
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

function writeDoc(doc) {
  const path = registryPath();
  if (path === undefined) return undefined;
  try {
    doc.updatedAt = new Date().toISOString();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = path + ".tmp";
    writeFileSync(tmp, JSON.stringify(doc, null, 2), { encoding: "utf8" });
    renameSync(tmp, path);
    try { cache = { path, mtime: statSync(path).mtimeMs, doc }; } catch {}
    return doc;
  } catch { return undefined; }
}

/** 把某路由的登记到期日往后推 days 天（签到真到账后调用）；未登记则不动。返回新条目。 */
export function rollRegistryExpiry(routeKey, days = 1) {
  if (typeof routeKey !== "string" || routeKey === "") return undefined;
  const doc = readDoc();
  const entry = doc?.routes?.[routeKey];
  if (!entry || typeof entry !== "object") return undefined;
  const expiryMs = toMs(entry.expiryAt);
  if (expiryMs === undefined) return undefined;
  entry.expiryAt = new Date(expiryMs + days * DAY).toISOString();
  entry.rolledAt = new Date().toISOString();
  entry.rollDays = (entry.rollDays ?? 0) + days;
  writeDoc(doc);
  return entry;
}

/** 供操作员 / 测试写入一条登记（覆盖）。 */
export function writeRegistryEntry(routeKey, entry) {
  if (typeof routeKey !== "string" || routeKey === "") return undefined;
  let doc = readDoc();
  if (!doc) doc = { version: 1, updatedAt: "", routes: {} };
  doc.routes[routeKey] = { ...entry };
  return writeDoc(doc)?.routes?.[routeKey];
}
