import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { atomicWrite, writeJsonAtomic } from "./atomic-store.js";

export const USAGE_FILE = ".dsh-pool-usage.json";
export const HOLD_FILE = ".pool-account-holds.json";
export const RETRY_FILE = ".dsh-checkin-retry.json";
export const ACCOUNT_HOLD_TTL_MS = 3 * 3600_000;
const readOnly = new WeakSet();
const record = value => !!value && typeof value === "object" && !Array.isArray(value);

function ensureMap(doc, key) {
  if (record(doc[key])) return false;
  if (doc[key] != null && (!Array.isArray(doc[key]) || doc[key].length)) {
    throw new Error("Invalid v1 state field: " + key);
  }
  doc[key] = {};
  return true;
}

// Preserve the v1 envelope and every existing cursor, including extensions
// unknown to this version. The historical CodeArts fix runs once, as in ux-v34.
function upgradeUsage(doc) {
  if (!record(doc.days)) throw new Error("Missing v1 usage days");
  let changed = false;
  for (const key of ["meta", "snapshots", "cursor"]) changed = ensureMap(doc, key) || changed;
  for (const key of ["codeartsModels", "codeartsFailures", "codeartsTokens"]) {
    changed = ensureMap(doc.cursor, key) || changed;
  }
  if (doc.cursor.routeLogLastAt === undefined) {
    doc.cursor.routeLogLastAt = "";
    changed = true;
  }
  if (doc.meta.__usageV2Migrated !== true) {
    let cleared = 0;
    const amount = value => {
      const n = typeof value === "string" ? Number(value) : value;
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    for (const day of Object.values(doc.days)) {
      if (!record(day?.platforms)) continue;
      for (const [key, row] of Object.entries(day.platforms)) {
        if (!record(row) || (key !== "codearts" && doc.meta[key]?.kind !== "codearts")) continue;
        const direct = amount(row.directCredits);
        cleared += Math.max(0, amount(row.credits) - direct);
        row.credits = direct;
      }
    }
    doc.meta.__usageV2Migrated = true;
    doc.meta.__usageV2ClearedCredits = Math.round((cleared + Number.EPSILON) * 100) / 100;
    changed = true;
  }
  return changed;
}

function upgradeHolds(doc) {
  let changed = ensureMap(doc, "holds");
  changed = ensureMap(doc, "dismissed") || changed;
  for (const hold of Object.values(doc.holds)) {
    if (!record(hold)) continue;
    if (!Number.isSafeInteger(hold.ttlMs) || hold.ttlMs <= 0 || !Number.isSafeInteger(hold.at + hold.ttlMs)) {
      hold.ttlMs = ACCOUNT_HOLD_TTL_MS;
      changed = true;
    }
  }
  return changed;
}

// Leave scheduling and the daily attempts limit to the existing check-in sweep.
function upgradeRetry(doc) {
  const changed = ensureMap(doc, "days");
  return ensureMap(doc, "pending") || changed;
}

const upgrades = new Map([[USAGE_FILE, upgradeUsage], [HOLD_FILE, upgradeHolds], [RETRY_FILE, upgradeRetry]]);

/** Decode first. Unknown versions or damaged JSON must never be overwritten. */
function decode(file, raw) {
  const upgrade = upgrades.get(basename(file));
  if (!upgrade) throw new Error("Unknown pool state file");
  const doc = JSON.parse(raw);
  if (!record(doc) || (doc.version !== undefined && doc.version !== 1)) {
    throw new Error("Unsupported pool state version");
  }
  if (doc.version === undefined && !["days", "pending", "holds", "dismissed"].some(k => record(doc[k]))) {
    throw new Error("Unrecognized legacy state");
  }
  const changed = upgrade(doc) || doc.version !== 1;
  doc.version = 1;
  return { doc, changed };
}

export function rollbackState(file) {
  const raw = readFileSync(file + ".v1.bak", "utf8");
  decode(file, raw);
  atomicWrite(file, raw);
}

/**
 * Lazy, per-file upgrade. Back up exact original bytes only when changing data.
 * A failed atomic replacement leaves the previous file in place. If validation
 * after replacement fails, restore the backup before returning to the caller.
 * @param {string} file
 */
export function migrateState(file) {
  let raw;
  try { raw = readFileSync(file, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return { doc: undefined, changed: false };
    throw error;
  }
  const result = decode(file, raw);
  if (!result.changed) return result;
  const next = JSON.stringify(result.doc);
  try {
    atomicWrite(file + ".v1.bak", raw);
    if (readFileSync(file, "utf8") !== raw) throw new Error("Pool state changed during migration");
    atomicWrite(file, next);
    try {
      if (readFileSync(file, "utf8") !== next) throw new Error("Pool state verification failed");
    } catch (error) {
      rollbackState(file);
      throw error;
    }
  } catch (error) {
    // Still serve compatible reads on a read-only installation. Do not let a
    // later flush bypass a failed backup or overwrite an unreadable original.
    readOnly.add(result.doc);
    return { doc: result.doc, changed: false, error };
  }
  return result;
}

/** @template T @param {string} file @param {() => T} fresh @returns {T} */
export function loadState(file, fresh) {
  try { return migrateState(file).doc ?? fresh(); }
  catch {
    const doc = fresh();
    readOnly.add(doc);
    return doc;
  }
}

export function saveState(file, doc) {
  if (readOnly.has(doc)) return false;
  writeJsonAtomic(file, doc);
  return true;
}

/**
 * v1 注册表的可选字段，读取时投影，不重写旧文件。省略字段等价于 inherit。
 * 不接受路径、查询串、片段或内嵌凭据，避免将凭据写入可回显的设置。
 * @param {{proxyMode?: "inherit"|"direct"|"custom", proxyUrl?: string}} entry
 * @returns {{proxyMode: "inherit"|"direct"|"custom", proxyUrl?: string}}
 */
export function migrateRouteProxy(entry) {
  const proxyMode = entry?.proxyMode === undefined ? "inherit" : entry.proxyMode;
  if (proxyMode === "inherit" || proxyMode === "direct") return { proxyMode };
  if (proxyMode !== "custom") throw new TypeError("invalid-proxy-mode");
  const raw = typeof entry.proxyUrl === "string" ? entry.proxyUrl.trim() : "";
  if (raw.length <= 2048 && /^(?:https?|socks5):\/\/[^\s\\/?#@]+\/?$/i.test(raw)) {
    try {
      const url = new URL(raw);
      if (url.hostname && url.port !== "0" && (url.protocol !== "socks5:" || url.port)) {
        return { proxyMode, proxyUrl: url.protocol + "//" + url.host };
      }
    } catch { /* 下方统一返回稳定的错误码 */ }
  }
  throw new TypeError("invalid-proxy-url");
}
