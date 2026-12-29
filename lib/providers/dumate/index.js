import { checkinFailureState } from "../../drivers/errors.js";
import { creditTime } from "../../shared/credit-expiry.js";
import { hostDisposer } from "../../shared/host.js";
/**
 * DuMate 渠道 —— 驼峰积分池的一条 registerPoolRoute。
 *
 * 个人版优先用已登录的百度云会话获取短期应用票据，直接请求 DuMate 网关。
 * 明确指定回环端口、旧版或企业版仍沿用桌面服务。两种通道不互相重放推理请求。
 *
 * 模型：opencode.json 共 59 项，但大量是内部路由/多模态/OCR/embedding/mock，
 * 池只接 chat，故按「倍率分层 + 白名单」筛出纯文本对话模型；旗舰低权重。
 */
import { createDecipheriv } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { resolveDshHome } from "../../channel-registry.js";
import { registerPoolRoute } from "../../shared/pool.js";
import { registerDriver } from "../../drivers/registry.js";
import { directFetch, requestNotSent } from "../../shared/net-rescue.js";
import { loopbackRequest, safeMessage } from "../../shared/http.js";

const execFileAsync = promisify(execFile);
const PORT_CACHE_MS = 30_000;
const DUMATE_ROUTE_KEY = "dumate";
export const DUMATE_STATUS_PATH = "/plugins/dsh-connect/dumate/status";
export const DUMATE_CHECKIN_PATH = "/plugins/dsh-connect/dumate/checkin";
const MODELS_CACHE_MS = 5 * 60_000;

// 规范池 ID（命中 CURATED_MODELS 并池）→ DuMate 上游模型 ID 映射。
const UPSTREAM_MODEL_MAP = {
  "deepseek-v4.1-flash": "deepseek-v41-flash",
  "glm-5.3-flash": "glm-53-flash",
  "glm-5.4": "glm-54",
  "glm-5.3": "glm-53",
  "qwen3.8-flash": "qwen38-flash",
  "qwen3.8-max": "qwen3.8-max",
  "qwen4-max": "qwen4-max",
  "kimi-k3": "kimi-k3",
  "kimi-k3.1-pro": "kimi-k31",
  "minimax-m4": "minimax-m4",
  "deepseek-v4-pro": "deepseek-v4-pro",
};

const POOL_MODEL_BY_UPSTREAM = new Map(
  Object.entries(UPSTREAM_MODEL_MAP).map(([poolId, upId]) => [upId, poolId]),
);

// 倍率分层：tier1 高性价比（flash/lite），tier2 标准，tier3 旗舰（点名/低权重）。
const TIER1 = [
  "glm-5.3-flash", "glm-5.4", "deepseek-v4.1-flash", "qwen3.8-flash",
];
const TIER2 = ["glm-5.3", "qwen3.8-max", "kimi-k3"];
const TIER3 = ["deepseek-v4-pro", "qwen4-max", "kimi-k3.1-pro", "minimax-m4"];
const CHAT_MODELS = [...TIER1, ...TIER2, ...TIER3];
const COST_HINT = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const TIER_CONTEXT = { 1: 200000, 2: 160000, 3: 128000 };
const TIER_MAX = { 1: 32000, 2: 24000, 3: 16000 };

export function mapDumateModel(poolModelId) {
  const key = String(poolModelId ?? "").trim();
  return UPSTREAM_MODEL_MAP[key] ?? key;
}

let portCache = { port: 0, at: 0 };
let modelCache = { ids: [], at: 0, path: "" };
let routeRegistered = null;

// in-app key：主进程随机生成、重启轮换，从 Main.log 尾部反向分块动态提取（内存驻留、零落盘）。
// DuMate 有时只打脱敏后的 INFO [Access] 行，导致最后一条含明文 key 的 DEBUG 行可能距文件尾数 MB，
// 甚至被轮转进最新的 Main-*.log；因此不能整文件读入后只截尾部 512KB。
const KEY_CACHE_MS = 30_000;
const COOKIE_CACHE_MS = 30_000;
const DEFAULT_DUMATE_API_BASE = "https://console.bce.baidu.com";
const DEFAULT_DUMATE_VERSION = "1.0.104";
const CLOUD_CHAT_URL = "https://dumate-svc.baidu.com/gateway/apis/v1/chat/completions";
const QUOTA_PATH = "/api/dumate/points/quota_overview?clientType=desktop&timezone=Asia%2FShanghai";
let cloudProfile = false;
let ticket = null;
let ticketFlight = null;
let quotaFlight = null;
let catalogFlight = null;
const KEY_SCAN_CHUNK_BYTES = 1024 * 1024;
const KEY_SCAN_OVERLAP_BYTES = 256;
const KEY_SCAN_MAX_BYTES = 128 * 1024 * 1024;
const MAX_ROTATED_LOGS = 3;
const INAPP_KEY_RE = /X-Dumate-Inapp-Key:\[([0-9a-f]{64})\]/g;
let keyCache = { value: "", at: 0 };
let cookieCache = { value: null, at: 0 };
let dumateVersionCache = { value: "", at: 0 };
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };
export function setExternalHidden(fn) {
  externalHidden = typeof fn === "function" ? fn : function () { return []; };
}
export function setPickerHidden(fn) {
  pickerHidden = typeof fn === "function" ? fn : function () { return []; };
}
function dumateDirs() {
  const custom = process.env.DSH_DUMATE_DIR?.trim();
  if (custom) return [custom];
  const appData = process.platform === "win32" ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
    : process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
    : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return [appData, resolveDshHome()].map(root => join(root, "qianfan-desktop-app"));
}

async function dumateLogCandidates() {
  const candidates = [];
  for (const base of dumateDirs()) {
    const dir = join(base, "log", "desktop-main");
    const mainFile = join(dir, "Main.log");
    if (existsSync(mainFile)) candidates.push(mainFile);
    try {
      const names = await readdir(dir);
      const rotated = [];
      for (const name of names) {
        if (!/^Main-.+\.log$/i.test(name)) continue;
        const full = join(dir, name);
        try {
          const info = await stat(full);
          if (info.isFile()) rotated.push({ full, mtimeMs: Number(info.mtimeMs) || 0 });
        } catch {
          // 跳过不可读的轮转日志
        }
      }
      rotated.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const item of rotated.slice(0, MAX_ROTATED_LOGS)) candidates.push(item.full);
    } catch {
      // 目录不存在或无权限
    }
  }
  return candidates;
}

async function findLastInappKeyInFile(file) {
  let handle;
  try {
    handle = await open(file, "r");
    const info = await handle.stat();
    const size = Number(info.size) || 0;
    if (size <= 0) return "";
    let pos = size;
    let scanned = 0;
    while (pos > 0 && scanned < KEY_SCAN_MAX_BYTES) {
      const start = Math.max(0, pos - KEY_SCAN_CHUNK_BYTES);
      const end = Math.min(size, pos + KEY_SCAN_OVERLAP_BYTES);
      const len = end - start;
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await handle.read(buf, 0, len, start);
      if (bytesRead <= 0) break;
      const text = buf.subarray(0, bytesRead).toString("utf8");
      INAPP_KEY_RE.lastIndex = 0;
      let match;
      let last = "";
      while ((match = INAPP_KEY_RE.exec(text)) !== null) {
        last = match[1];
      }
      if (last !== "") return last;
      scanned += pos - start;
      pos = start;
    }
  } catch {
    // 日志被占用/未生成
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
  return "";
}

/** 从 Main.log（必要时回退到最新轮转日志）反向分块读最近的 X-Dumate-Inapp-Key（64hex），只读、脱敏、内存缓存。 */
export async function readInappKey(force = false) {
  const now = Date.now();
  if (!force && keyCache.value !== "" && now - keyCache.at < KEY_CACHE_MS) return keyCache.value;
  const files = await dumateLogCandidates();
  for (const file of files) {
    const key = await findLastInappKeyInFile(file);
    if (key !== "") {
      keyCache = { value: key, at: now };
      return key;
    }
  }
  return keyCache.value; // 保留旧值，供「客户端关闭置 offline 保留 stale 快照」
}

function beijingDayStartSec(now = Date.now()) {
  const shift = 8 * 60 * 60 * 1000;
  const day = 24 * 60 * 60 * 1000;
  return Math.floor((Math.floor((now + shift) / day) * day - shift) / 1000);
}

function beijingTodayYmd(now = Date.now()) {
  const d = new Date(now + 8 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function safeHttpBase(value) {
  const raw = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  if (raw === "") return "";
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return "";
    if (parsed.protocol === "https:" || (parsed.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname))) return raw;
  } catch { /* ignore invalid URL */ }
  return "";
}

/** 与 DuMate 官方 lib/crypto/cookie.js 同构：base64(iv(12) || authTag(16) || ciphertext)，AES-256-GCM。 */
export function decryptDumateCookies(encryptedBase64, keyBuf) {
  if (typeof encryptedBase64 !== "string" || encryptedBase64.trim() === "") return [];
  if (!Buffer.isBuffer(keyBuf) || keyBuf.length !== 32) {
    throw new Error("DuMate .cookie-key 长度无效");
  }
  const raw = Buffer.from(encryptedBase64.trim(), "base64");
  if (raw.length < 29) throw new Error("DuMate cookies 密文长度无效");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", keyBuf, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(plain);
  if (!Array.isArray(parsed)) throw new Error("DuMate cookies 明文不是数组");
  return parsed;
}

/** 与 DuMate 官方 utils/cookie.js 同构：过滤过期项、按域名拼 Cookie 头并提取 bce-user-info csrftoken。 */
export function buildDumateCookieAuth(cookies, apiBaseUrl, nowSec = Date.now() / 1000) {
  const base = safeHttpBase(apiBaseUrl) || DEFAULT_DUMATE_API_BASE;
  const hostname = new URL(base).hostname;
  const valid = (Array.isArray(cookies) ? cookies : []).filter(
    (c) => c && typeof c === "object" && typeof c.name === "string" && (typeof c.expirationDate !== "number" || c.expirationDate > nowSec),
  );
  const matched = valid.filter((c) => {
    if (!c.domain) return true;
    const domain = String(c.domain).startsWith(".") ? String(c.domain).slice(1) : String(c.domain);
    return hostname === domain || hostname.endsWith("." + domain);
  });
  const cookieStr = matched
    .map((c) => {
      let val = String(c.value ?? "").replace(/^["']+|["']+$/g, "");
      if (/[:|;=\s]/.test(val)) val = `"${val}"`;
      return `${c.name}=${val}`;
    })
    .join("; ");
  const csrfCookie = valid.find((c) => {
    if (c.name !== "bce-user-info" || !c.domain) return false;
    const domain = String(c.domain).startsWith(".") ? String(c.domain).slice(1) : String(c.domain);
    return hostname === domain || hostname.endsWith("." + domain);
  });
  const csrftoken = csrfCookie?.value ? String(csrfCookie.value).replace(/^["']+|["']+$/g, "") : "";
  return { apiBaseUrl: base, cookieStr, csrftoken };
}

async function readDumateCookieAuth(force = false) {
  const now = Date.now();
  if (!force && cookieCache.value && now - cookieCache.at < COOKIE_CACHE_MS) {
    return { ok: true, ...cookieCache.value };
  }
  let lastError = "未找到 DuMate 登录凭据（auth.json / .cookie-key）";
  for (const dir of dumateDirs()) {
    const authFile = join(dir, "auth.json");
    const keyFile = join(dir, ".cookie-key");
    if (!existsSync(authFile) || !existsSync(keyFile)) continue;
    try {
      const [authRaw, keyBuf] = await Promise.all([readFile(authFile, "utf8"), readFile(keyFile)]);
      const authDoc = JSON.parse(authRaw);
      const profile = Array.isArray(authDoc?.accountProfiles)
        ? authDoc.accountProfiles.find(p => p?.profileId && p.profileId === authDoc.activeProfileId) : null;
      const encrypted = authDoc?.cookies || profile?.encryptedCookies;
      if (typeof encrypted !== "string" || encrypted === "") {
        lastError = "DuMate auth.json 缺少登录 cookies";
        continue;
      }
      const apiBaseUrl =
        safeHttpBase(process.env.DSH_DUMATE_API_BASE_URL) ||
        (authDoc?.activeProviderType === "enterprise" ? safeHttpBase(authDoc?.enterpriseApiBaseUrl) : "") ||
        DEFAULT_DUMATE_API_BASE;
      const cookies = decryptDumateCookies(encrypted, keyBuf);
      const built = buildDumateCookieAuth(cookies, apiBaseUrl);
      if (!built.cookieStr) {
        lastError = "DuMate 登录 cookies 已过期或域名不匹配";
        continue;
      }
      if (authDoc.activeProviderType === "bce" && profile?.loginType === "bce" &&
          typeof profile.bceAccountId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(profile.bceAccountId) &&
          (apiBaseUrl === DEFAULT_DUMATE_API_BASE || isLocalBase(apiBaseUrl))) {
        built.accountId = profile.bceAccountId;
      }
      cloudProfile = !!built.accountId;
      cookieCache = { value: built, at: now };
      return { ok: true, ...built };
    } catch (error) {
      lastError = "DuMate 登录态读取失败：" + safeMessage(error);
    }
  }
  cookieCache = { value: null, at: 0 };
  ticket = null;
  return { ok: false, signedOut: true, error: lastError };
}

function unwrapDumateBonus(doc) {
  if (!doc || typeof doc !== "object") return { ok: false, error: "DuMate 返回体无效" };
  const inner =
    doc.result && typeof doc.result === "object" && ("code" in doc.result || "success" in doc.result || "result" in doc.result)
      ? doc.result
      : doc;
  if (inner.redirect || (inner.message && typeof inner.message === "object" && inner.message.redirect)) {
    return { ok: false, signedOut: true, error: "DuMate 登录态已过期，请在桌面端重新登录" };
  }
  if ((inner.code !== undefined && inner.code !== 0) || inner.success === false) {
    return { ok: false, signedOut: false, code: inner.code, error: typeof inner.message === "string" && inner.message !== "" ? inner.message : "DuMate 云端接口报错" };
  }
  return { ok: true, result: inner.result };
}

async function readDumateVersion() {
  const envVer = process.env.DSH_DUMATE_VERSION?.trim();
  if (envVer) return envVer;
  const now = Date.now();
  if (dumateVersionCache.value && now - dumateVersionCache.at < 10 * 60_000) {
    return dumateVersionCache.value;
  }
  for (const dir of dumateDirs()) {
    for (const file of ["dumate-install.json", "install.json", "app.json"]) {
      const full = join(dir, file);
      if (!existsSync(full)) continue;
      try {
        const doc = JSON.parse(await readFile(full, "utf8"));
        const ver = typeof doc?.version === "string" ? doc.version.trim() : typeof doc?.appVersion === "string" ? doc.appVersion.trim() : "";
        if (/^\d+\.\d+\.\d+/.test(ver)) {
          dumateVersionCache = { value: ver, at: now };
          return ver;
        }
      } catch { /* try next */ }
    }
  }
  dumateVersionCache = { value: DEFAULT_DUMATE_VERSION, at: now };
  return DEFAULT_DUMATE_VERSION;
}

async function dumateConsoleRequest(path, { method = "GET", body, forceCookie = false, retried = false, session } = {}) {
  const auth = session ?? await readDumateCookieAuth(forceCookie);
  if (!auth.ok) return auth;
  const dumateVersion = await readDumateVersion();
  const headers = {
    "Content-Type": "application/json",
    "X-Requested-With": "XMLHttpRequest",
    Origin: auth.apiBaseUrl,
    Referer: auth.apiBaseUrl + "/",
    "dumate-version": dumateVersion,
    "X-Dumate-Client-Type": "desktop",
    Cookie: auth.cookieStr,
    ...(auth.csrftoken ? { csrftoken: auth.csrftoken } : {}),
  };
  let resp;
  try {
    resp = await directFetch(auth.apiBaseUrl + path, {
      method,
      headers,
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return { ok: false, signedOut: false, error: "DuMate 云端请求失败：" + safeMessage(error) };
  }
  if (resp.status === 301 || resp.status === 302 || resp.status === 401 || resp.status === 403) {
    cookieCache = { value: null, at: 0 };
    if (!retried && !session && method === "GET") return dumateConsoleRequest(path, { method, body, forceCookie: true, retried: true });
    return { ok: false, signedOut: true, error: "DuMate 登录态已过期，请在桌面端重新登录" };
  }
  if (!resp.ok) {
    return { ok: false, signedOut: false, error: "DuMate HTTP " + resp.status };
  }
  let doc;
  try {
    doc = await resp.json();
  } catch {
    return { ok: false, signedOut: false, error: "DuMate 云端返回非 JSON" };
  }
  const unwrapped = unwrapDumateBonus(doc);
  if (!unwrapped.ok && unwrapped.signedOut) {
    cookieCache = { value: null, at: 0 };
    if (!retried && !session && method === "GET") return dumateConsoleRequest(path, { method, body, forceCookie: true, retried: true });
  }
  return unwrapped;
}

async function fetchLoginBonusInfo(session) {
  const res = await dumateConsoleRequest("/api/dumate/points/loginBonusInfo", { method: "GET", session });
  if (!res.ok) return res;
  const info = res.result;
  if (!info || typeof info !== "object") {
    return { ok: false, signedOut: false, error: "DuMate loginBonusInfo 返回体无效" };
  }
  const signInDays = Array.isArray(info.signInDays) ? info.signInDays.filter((d) => typeof d === "string") : [];
  const totalPoints = Number(info.totalPoints);
  const totalTimes = Number(info.totalTimes);
  return {
    ok: true,
    info: {
      hasIssued: info.hasIssued === true,
      signInDays,
      totalPoints: Number.isFinite(totalPoints) ? totalPoints : undefined,
      totalTimes: Number.isFinite(totalTimes) ? totalTimes : undefined,
    },
  };
}

async function postLoginBonus(session) {
  return dumateConsoleRequest("/api/dumate/points/loginBonus", { method: "POST", body: "{}", session });
}

function isDumateIssuedToday(info, now = Date.now()) {
  if (!info) return false;
  return info.hasIssued === true || (Array.isArray(info.signInDays) && info.signInDays.includes(beijingTodayYmd(now)));
}

function hasTodayLoginBonus(doc, now = Date.now()) {
  const list = Array.isArray(doc?.result?.incremental) ? doc.result.incremental : [];
  const dayStart = beijingDayStartSec(now);
  return list.some((item) => {
    if (!item || typeof item !== "object") return false;
    if (item.status !== "active") return false;
    // 每日打开客户端赠送的 daily_login_grant 不等于点击「立即签到」的 login_bonus。
    if (item.source !== "login_bonus") return false;
    const start = creditTime(item.startDate);
    return Number.isFinite(start) && start >= dayStart * 1000 && start <= now;
  });
}

async function resolveLivePortAfterError(failedPort) {
  portCache = { port: 0, at: 0 };
  const next = await resolveDumatePort(true);
  if (next > 0 && next !== failedPort) return next;
  const procPort = await portFromProcess();
  if (procPort > 0) {
    portCache = { port: procPort, at: Date.now() };
    return procPort;
  }
  portCache = { port: 0, at: 0 };
  return 0;
}

async function fetchDesktopQuota({ ignoreLoginBonus = false, forceKey = false } = {}) {
  let port = await resolveDumatePort(false);
  if (port <= 0) {
    return { ok: false, port: 0, error: "DuMate 桌面端未运行", offline: true };
  }
  let activeKey = await readInappKey(forceKey);
  if (activeKey === "") {
    return { ok: false, port, error: "DuMate inapp-key 不可读", offline: false };
  }
  const quotaUrl = (p) =>
    "http://127.0.0.1:" +
    String(p) +
    "/api/dumate/points/quota_overview?timezone=Asia%2FShanghai&clientType=desktop&ignoreLoginBonus=" +
    (ignoreLoginBonus ? "true" : "false");
  let first;
  try {
    first = await directFetch(quotaUrl(port), {
      headers: { "X-Dumate-Inapp-Key": activeKey },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    const freshPort = await resolveLivePortAfterError(port);
    if (freshPort <= 0) {
      return { ok: false, port: 0, error: "DuMate 桌面端未运行", offline: true };
    }
    if (freshPort !== port) {
      port = freshPort;
      const refreshedKey = await readInappKey(true);
      if (refreshedKey !== "") activeKey = refreshedKey;
      try {
        first = await directFetch(quotaUrl(port), {
          headers: { "X-Dumate-Inapp-Key": activeKey },
          signal: AbortSignal.timeout(8000),
        });
      } catch (retryError) {
        return { ok: false, port, error: String(retryError?.message ?? retryError), offline: true };
      }
    } else {
      return { ok: false, port, error: String(error?.message ?? error), offline: true };
    }
  }
  // 401/403：清缓存重读 key 一次再试（重启轮换后的第一撞）。
  if (first.status === 401 || first.status === 403) {
    keyCache = { value: "", at: 0 };
    const fresh = await readInappKey(true);
    if (fresh === "" || fresh === activeKey) {
      return { ok: false, port, error: "inapp-key rejected", offline: false };
    }
    try {
      const retry = await directFetch(quotaUrl(port), {
        headers: { "X-Dumate-Inapp-Key": fresh },
        signal: AbortSignal.timeout(8000),
      });
      if (!retry.ok) return { ok: false, port, error: "http " + retry.status, offline: false };
      return { ok: true, port, doc: await retry.json() };
    } catch (error) {
      return { ok: false, port, error: String(error?.message ?? error), offline: true };
    }
  }
  if (!first.ok) return { ok: false, port, error: "http " + first.status, offline: false };
  try {
    return { ok: true, port, doc: await first.json() };
  } catch (error) {
    return { ok: false, port, error: String(error?.message ?? error), offline: false };
  }
}

function explicitPort() {
  const value = Number(process.env.DSH_DUMATE_PORT);
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : 0;
}

function isLocalBase(base) {
  return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname);
}

// 自测时控制台、网关共用一个回环源。线上票据只交给固定 HTTPS 网关。
function cloudUrl(auth) {
  return isLocalBase(auth.apiBaseUrl)
    ? auth.apiBaseUrl + new URL(CLOUD_CHAT_URL).pathname : CLOUD_CHAT_URL;
}

async function loadQuota() {
  if (explicitPort()) return fetchDesktopQuota({ ignoreLoginBonus: true });
  const session = await readDumateCookieAuth(true);
  if (!session.ok && cloudProfile) return session;
  if (session.ok && session.accountId) {
    const cloud = await dumateConsoleRequest(QUOTA_PATH, { session });
    if (cloud.ok && !formatQuota(cloud).creditsUnknown) {
      return { ok: true, doc: cloud, cloud: true };
    }
    return { ...cloud, ok: false, error: cloud.error || "DuMate 余额格式异常" };
  }
  return fetchDesktopQuota({ ignoreLoginBonus: true });
}

function fetchQuotaDoc() {
  if (!quotaFlight) {
    const job = loadQuota().finally(() => { if (quotaFlight === job) quotaFlight = null; });
    quotaFlight = job;
  }
  return quotaFlight;
}

async function credits() {
  await refreshCatalog();
  const res = await fetchQuotaDoc();
  if (!res.ok) {
    return {
      status: res.offline || res.signedOut ? "unavailable" : "ok",
      credits: { accounts: [] }, creditsUnknown: true,
      error: res.error || "DuMate 余额读取失败",
    };
  }
  return formatQuota(res.doc);
}

export function formatQuota(doc, now = Date.now()) {
  const r = doc?.result;
  if (r === null || typeof r !== "object") {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const total = Number(r.totalPoints);
  const used = Number(r.usedPoints);
  if (r.totalPoints == null || r.totalPoints === "" || !Number.isFinite(total)) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const remain = Math.max(0, total - (Number.isFinite(used) ? used : 0));
  const incremental = Array.isArray(r.incremental) ? r.incremental : [];
  const subscription = Array.isArray(r.subscription) ? r.subscription : [];
  let expiring = 0;
  let earliestDailyMs;
  let earliestPkgMs;
  const accounts = [];
  for (const item of [...subscription, ...incremental]) {
    if (!item || typeof item !== "object" || item.status !== "active") continue;
    const itemTotal = Number(item.totalPoints);
    const itemUsed = Number(item.usedPoints);
    const itemRemain = Number.isFinite(itemTotal)
      ? Math.max(0, itemTotal - (Number.isFinite(itemUsed) ? itemUsed : 0))
      : 0;
    const expMs = creditTime(item.expireDate);
    if (itemRemain <= 0 || !(expMs > now)) continue;
    accounts.push({ remain: itemRemain, size: itemTotal, endTimeMs: expMs,
      name: item.source === "daily_login_grant" ? "DuMate · 每日登录" : "DuMate" });
    if (earliestPkgMs === undefined || expMs < earliestPkgMs) earliestPkgMs = expMs;
    if (item.source === "daily_login_grant") {
      if (earliestDailyMs === undefined || expMs < earliestDailyMs) {
        earliestDailyMs = expMs;
        expiring = 0;
      }
      if (expMs === earliestDailyMs) expiring += itemRemain;
    }
  }
  expiring = Math.min(remain, expiring);
  return {
    status: "ok",
    credits: {
      remain,
      total,
      accounts,
      ...(earliestPkgMs !== undefined ? { endTime: earliestPkgMs } : {}),
      ...(expiring > 0 ? { expiring } : {}),
      ...(expiring > 0 && earliestDailyMs !== undefined
        ? { expiringAt: new Date(earliestDailyMs).toISOString(), expiry: earliestDailyMs }
        : earliestPkgMs !== undefined
          ? { expiry: earliestPkgMs }
          : {}),
    },
    subscribed: r.isSubscribed === true,
    usedPoints: Number.isFinite(used) ? used : undefined,
  };
}

function tierOf(id) {
  if (TIER1.includes(id)) return 1;
  if (TIER2.includes(id)) return 2;
  if (TIER3.includes(id)) return 3;
  return 2;
}

function portFromUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      return Number(url.port || 80);
    }
  } catch { /* 损坏的配置不应阻断其它候选。 */ }
  return 0;
}

async function findOpencodeJson() {
  let best = null;
  for (const base of dumateDirs()) {
    let entries;
    try {
      entries = await readdir(base);
    } catch {
      continue;
    }
    for (const entry of entries) {
      // 实际布局是 <root>\qianfan-desktop-app\qianfan_desk_xdg\<hash>\config\opencode\opencode.json，
      // 中间有一层 hash 目录。先试一层，再试两层，兼容不同版本。
      const candidates = [
        join(base, entry, "config", "opencode", "opencode.json"),
      ];
      try {
        const inner = await readdir(join(base, entry), { withFileTypes: true });
        for (const sub of inner) {
          if (sub.isDirectory()) candidates.push(join(base, entry, sub.name, "config", "opencode", "opencode.json"));
        }
      } catch {
        // 没有二层目录
      }
      for (const candidate of candidates) {
        try {
          const [raw, info] = await Promise.all([
            readFile(candidate, "utf8"),
            stat(candidate).catch(() => null),
          ]);
          const doc = JSON.parse(raw);
          const quota = doc?.provider?.QianfanPersonalQuota ?? doc?.providers?.QianfanPersonalQuota;
          const baseUrl = quota?.options?.baseURL ?? quota?.baseURL ?? quota?.options?.baseUrl ?? "";
          const port = portFromUrl(baseUrl);
          if (!quota || port > 65535) continue;
          const ids = Object.keys(quota?.models ?? {});
          const mtimeMs = Number(info?.mtimeMs) || 0;
          if (!best || mtimeMs > best.mtimeMs) {
            best = { port, path: candidate, ids, mtimeMs };
          }
        } catch {
          // 下一个候选
        }
      }
    }
  }
  return best ? { port: best.port, path: best.path, ids: best.ids } : { port: 0, path: "", ids: [] };
}

async function portFromProcess() {
  if (process.platform !== "win32") return 0;
  try {
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile", "-Command",
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*dumate-main-server*' -or $_.CommandLine -like '*desktop-main*' } | ForEach-Object { $_.CommandLine }",
    ], { timeout: 5000, windowsHide: true });
    for (const line of String(stdout).split(/\r?\n/)) {
      if ((line.includes("base-proxy") || line.includes("dumate-opencode")) && !line.includes("dumate-main-server")) continue;
      const match = line.match(/--port=(\d+)/);
      if (match && Number(match[1]) <= 65535) return Number(match[1]);
    }
  } catch {
    // 进程查询失败
  }
  return 0;
}

// 目录是能力清单，不是服务存活证明。保留最后一次有效目录，避免缓存过期后重新发布无权调用的模型。
async function refreshCatalog(force = false) {
  if (!force && Date.now() - modelCache.at < MODELS_CACHE_MS) return;
  if (catalogFlight) return catalogFlight;
  const job = findOpencodeJson().then(({ port, ids, path }) => {
    if (port && !explicitPort()) portCache = { port, at: Date.now() };
    if (ids.length) {
      modelCache = { ids: ids.map(id => POOL_MODEL_BY_UPSTREAM.get(id)).filter(Boolean), path, at: Date.now() };
    } else {
      modelCache.at = Date.now();
    }
  }).finally(() => { if (catalogFlight === job) catalogFlight = null; });
  catalogFlight = job;
  return job;
}

export async function resolveDumatePort(force = false) {
  const explicit = explicitPort();
  if (explicit) return explicit;
  if (!force && Date.now() - portCache.at < PORT_CACHE_MS) return portCache.port;
  portCache = { port: 0, at: 0 };
  await refreshCatalog(true);
  if (!portCache.port) portCache = { port: await portFromProcess(), at: Date.now() };
  return portCache.port;
}

function models() {
  const ids = modelCache.path ? modelCache.ids : CHAT_MODELS;
  return ids.map((id) => {
    const tier = tierOf(id);
    return {
      id,
      name: id,
      api: "openai-completions",
      provider: DUMATE_ROUTE_KEY,
      input: ["text"],
      // 设 false 避免宿主因缺少 thinkingLevelMap 校验清空整池模型列表
      reasoning: false,
      // 积分标未知：cost 全 0 只表达「本机不声称计费」，不是免费承诺。
      cost: COST_HINT,
      contextWindow: TIER_CONTEXT[tier],
      maxTokens: TIER_MAX[tier],
      // 倍率分层：低权重=旗舰，让同名模型在免费渠道之后才被选中。
      weight: tier === 1 ? 3 : tier === 2 ? 2 : 1,
      compat: { maxTokensField: "max_tokens" },
    };
  });
}

function failure(status, message) {
  return Response.json({ error: { kind: status === 401 ? "session_dead" : "transport", message } }, { status });
}

// 每次发送前重新核对当前登录态。合并同一会话的并发取票，切账号或退出立即失效。
async function cloudTicket(session) {
  const matches = item => item?.id === session.accountId && item.cookie === session.cookieStr && item.base === session.apiBaseUrl;
  if (matches(ticket) && Date.now() < ticket.until) return ticket;
  if (matches(ticketFlight)) return ticketFlight.job;
  const slot = { id: session.accountId, cookie: session.cookieStr, base: session.apiBaseUrl };
  const job = dumateConsoleRequest("/api/dumate/app/token/get", { session }).then(res => {
    const value = res.result?.token;
    if (!res.ok || typeof value !== "string" || !/^[!-~]+$/.test(value)) {
      return { error: res.signedOut ? 401 : 503 };
    }
    const expiry = Date.parse(res.result.expired_at);
    const until = Number.isFinite(expiry) ? Math.min(Date.now() + 300_000, expiry - 60_000) : 0;
    const next = { ...slot, value, until };
    if (ticketFlight?.job === job) ticket = next;
    return next;
  }).finally(() => { if (ticketFlight?.job === job) ticketFlight = null; });
  ticketFlight = { ...slot, job };
  return job;
}

async function dumateFetch(target, init = {}) {
  if (explicitPort()) return desktopFetch(target, init);
  const session = await readDumateCookieAuth(true);
  if (!session.accountId) {
    ticket = null;
    if (session.signedOut && (cloudProfile || !portCache.port)) return failure(401, "DuMate 请先登录一次，登录后即可关闭桌面端");
    return desktopFetch(target, init);
  }
  await refreshCatalog();
  init.signal?.throwIfAborted();
  let doc;
  try { doc = JSON.parse(init.body); } catch { /* 统一报参数错误 */ }
  if (!doc || typeof doc.model !== "string") return Response.json({ error: { kind: "invalid", message: "DuMate 请求缺少模型" } }, { status: 400 });
  const model = mapDumateModel(doc.model);
  if (!POOL_MODEL_BY_UPSTREAM.has(model) || (modelCache.path && !modelCache.ids.includes(POOL_MODEL_BY_UPSTREAM.get(model)))) {
    return Response.json({ error: { code: "model_access_denied", message: "当前 DuMate 目录未提供此模型" } }, { status: 403 });
  }
  const access = await cloudTicket(session);
  init.signal?.throwIfAborted();
  if (access.error) return failure(access.error, access.error === 401 ? "DuMate 登录已过期，请重新登录" : "DuMate 暂时无法获取云端凭据");
  doc.model = model;
  delete doc.reasoning_effort;
  doc.extra_parameters = { request_source: "qianfan-desk", user_domain_id: session.accountId };
  const response = await directFetch(cloudUrl(session), {
    method: "POST", redirect: "manual", signal: init.signal,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + access.value,
      "X-Dumate-Account-Id": session.accountId,
      "X-Appbuilder-Dumate-Account-Id": session.accountId,
      "X-Dumate-Prd-Source": "personal",
    },
    body: JSON.stringify(doc),
  });
  if (response.status === 401 && access === ticket) ticket = null;
  return response;
}

async function desktopFetch(_target, init = {}) {
  const port = await resolveDumatePort(false);
  if (port <= 0) {
    return new Response(JSON.stringify({
      error: { kind: "transport", message: "DuMate 本地服务不可用，请检查个人版登录或指定的回环端口" },
    }), { status: 503, headers: { "content-type": "application/json" } });
  }
  const urlFor = (p) => "http://127.0.0.1:" + String(p) + "/api/qianfanproxy/v1/chat/completions";
  let bodyText = typeof init.body === "string" ? init.body : "";
  if (bodyText !== "") {
    try {
      const doc = JSON.parse(bodyText);
      if (doc && typeof doc === "object" && !Array.isArray(doc)) {
        doc.model = mapDumateModel(doc.model);
        delete doc.reasoning_effort;
        bodyText = JSON.stringify(doc);
      }
    } catch {
      // 非 JSON 原样透传
    }
  }
  const headers = new Headers(init.headers ?? {});
  headers.delete("authorization");
  headers.delete("cookie");
  headers.set("content-type", "application/json");
  try {
    return await directFetch(urlFor(port), { ...init, headers, body: bodyText, redirect: "manual" });
  } catch (error) {
    // 若 DuMate 重启换了端口，清缓存重解一次端口再试
    init.signal?.throwIfAborted();
    const freshPort = explicitPort() ? 0 : await resolveLivePortAfterError(port);
    if (freshPort <= 0) {
      return new Response(JSON.stringify({
        error: { kind: "transport", message: "DuMate 本地服务不可用，请检查个人版登录或指定的回环端口" },
      }), { status: 503, headers: { "content-type": "application/json" } });
    }
    // 旧端口可能已经收下这次请求，只有确定没发出去才能换端口重发。
    if (freshPort !== port && requestNotSent(error)) {
      try {
        return await directFetch(urlFor(freshPort), { ...init, headers, body: bodyText, redirect: "manual" });
      } catch {
        // 落回下方统一报错
      }
    }
    return new Response(JSON.stringify({
      error: { kind: "transport", message: "DuMate 本地服务连接失败：" + String(error?.message ?? error) },
    }), { status: 503, headers: { "content-type": "application/json" } });
  }
}

/** 纯路由规格构造函数：只返回 PoolRoute 与可选 dispose()，绝不内部调用 registerPoolRoute。 */
export function buildDumateRouteSpec() {
  return {
    key: DUMATE_ROUTE_KEY,
    kind: "dumate",
    providerId: DUMATE_ROUTE_KEY,
    channelId: DUMATE_ROUTE_KEY,
    displayName: "DuMate",
    priority: 5,
    voucher: false,
    // 裁决：maxConcurrent=2。
    maxInflight: 2,
    chatUrl: () => explicitPort() || !cookieCache.value?.accountId
      ? "http://127.0.0.1:" + String(explicitPort() || portCache.port) + "/api/qianfanproxy/v1/chat/completions"
      : CLOUD_CHAT_URL,
    // 票据只在实际发送时读取，绝不流向通用转发层或日志。
    token: async () => "",
    fetch: dumateFetch,
    models,
    hidden: function () {
      return [...externalHidden(DUMATE_ROUTE_KEY)];
    },
    // 个人版余额只访问云端，不再反复扫描桌面日志。
    credits,
    invalidateCredits: function () {
      quotaFlight = null;
    },
    dispose() {
      ticket = ticketFlight = quotaFlight = null;
      cloudProfile = false;
      cookieCache = { value: null, at: 0 };
    },
  };
}

/** 返回（并缓存）池路由对象（兼容包装）。chatUrl 每次现取以跟随动态端口。 */
export function dumateRoute() {
  if (routeRegistered) return routeRegistered;
  const route = buildDumateRouteSpec();
  const rawRelease = registerPoolRoute(route);
  route._release = () => {
    if (routeRegistered === route) {
      routeRegistered = null;
      route.dispose();
    }
    return rawRelease();
  };
  routeRegistered = route;
  return route;
}

export async function refreshDumate() {
  await refreshCatalog(true);
  const auth = await readDumateCookieAuth(true);
  if (!explicitPort() && auth.accountId) {
    const access = await cloudTicket(auth);
    return access.error ? { ok: false, note: access.error === 401 ? "请重新登录百度搭子" : "云端凭据暂时不可用" }
      : { ok: true, note: "DuMate 云端登录有效，已刷新模型目录" };
  }
  const port = await resolveDumatePort(true);
  return { ok: port > 0, note: port ? "已刷新百度搭子本地端口配置" : "请登录 DuMate 个人版后再刷新" };
}

export function desktopAvailable() {
  return Boolean(explicitPort() || dumateDirs().some(dir => existsSync(dir)));
}

async function preflightDumateRoute(logger, { configured = true, signal } = {}) {
  if (!configured && !explicitPort() && !dumateDirs().some(dir => existsSync(dir))) return false;
  const [, session] = await Promise.all([refreshCatalog(true), readDumateCookieAuth(true)]);
  if (signal?.aborted) return false;
  if (!explicitPort() && session.accountId) {
    logger?.info?.("dsh-pool: DuMate 使用个人版云端路由");
  } else if (!configured && !explicitPort() && !portCache.port) return false;
  return true;
}

export async function startDumateRoute(logger, options = {}) {
  return (await preflightDumateRoute(logger, options)) ? dumateRoute() : undefined;
}

async function startDumateDriverRoute(logger, options = {}) {
  return (await preflightDumateRoute(logger, options)) ? buildDumateRouteSpec() : undefined;
}

export async function dumateStatus() {
  const [quotaRes, bonusRes] = await Promise.all([
    fetchQuotaDoc(),
    fetchLoginBonusInfo(),
  ]);
  if (!quotaRes.ok && !bonusRes.ok) {
    return {
      status: bonusRes.signedOut || quotaRes.signedOut ? "signed-out" : "unavailable",
      error: bonusRes.error || quotaRes.error || (quotaRes.offline ? "DuMate 桌面端未运行" : "DuMate 登录态不可用"),
    };
  }
  const formatted = quotaRes.ok ? formatQuota(quotaRes.doc) : undefined;
  let checkin;
  if (bonusRes.ok) {
    const claimedToday = isDumateIssuedToday(bonusRes.info);
    checkin = {
      supported: true,
      claimedToday,
      checkedIn: claimedToday,
      claimable: !claimedToday,
      reward: 500,
      message: claimedToday ? "今日百度搭子已签到" : "点击领取今日百度搭子双端签到 +500 积分",
    };
  } else {
    const claimedToday = hasTodayLoginBonus(quotaRes.doc);
    checkin = {
      supported: true,
      claimedToday,
      checkedIn: claimedToday,
      claimable: false,
      message: claimedToday
        ? "今日百度搭子已签到"
        : `暂时无法核对百度搭子签到（${bonusRes.error || "未知"}）`,
    };
  }
  if (checkin.checkedIn) desktopRequired = null;
  return {
    status: "signed-in",
    account: quotaRes.cloud ? "DuMate 云端" : "DuMate",
    ...(formatted ? { credits: formatted.credits } : { creditsError: quotaRes.error || "DuMate 余额暂不可用" }),
    models: models().map((m) => ({ id: m.id, name: m.name })),
    checkin,
  };
}

// 410105 需要由官方客户端完成。只缓存本日、本账号的提示，每次仍先读取真实签到状态。
let desktopRequired = null;
function desktopCheckin() {
  return { state: "manual-required", canOpenDesktop: !!desktopExecutable(),
    message: "请在百度搭子客户端点击「立即签到」，完成后返回积分池核对" };
}
function desktopExecutable() {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA) return;
  const exe = join(process.env.LOCALAPPDATA, "Programs", "DuMate", "DuMate.exe");
  return existsSync(exe) ? exe : undefined;
}

let bonusFlight = null;
export function dumateClaimCheckin() {
  return bonusFlight ??= claimBonus().finally(() => { bonusFlight = null; });
}

async function claimBonus() {
  // 签到前后固定同一登录会话，避免并发刷新或换号把两个账号的记录混在一起。
  const session = await readDumateCookieAuth(true);
  const before = await fetchLoginBonusInfo(session);
  if (!before.ok) {
    return {
      state: before.signedOut ? "signed-out" : "failed",
      message: before.error || "DuMate 登录态不可用，请在桌面端重新登录",
    };
  }
  if (isDumateIssuedToday(before.info)) {
    desktopRequired = null;
    return { state: "already-claimed", message: "今日百度搭子已签到" };
  }
  const day = beijingTodayYmd();
  const account = session.accountId;
  if (account && desktopRequired?.day === day && desktopRequired.account === account) return desktopCheckin();
  const postRes = await postLoginBonus(session);
  if (!postRes.ok) {
    const msg = postRes.error || "百度搭子签到请求失败";
    if (postRes.signedOut) return { state: "signed-out", message: msg };
    if (checkinFailureState("dumate", postRes.code) === "manual-required") {
      desktopRequired = { day, account };
      return desktopCheckin();
    }
    if (/已签|already|重复|已领取/iu.test(msg) && isDumateIssuedToday((await fetchLoginBonusInfo(session)).info)) {
      return { state: "already-claimed", message: msg };
    }
    return { state: "failed", message: msg };
  }
  const after = await fetchLoginBonusInfo(session);
  const confirmed =
    (after.ok && isDumateIssuedToday(after.info)) ||
    postRes.result === true;
  if (confirmed) {
    quotaFlight = null;
    const beforePts = before.info.totalPoints;
    const afterPts = after.ok ? after.info.totalPoints : undefined;
    const gained =
      Number.isFinite(beforePts) && Number.isFinite(afterPts) && afterPts > beforePts
        ? Number((afterPts - beforePts).toFixed(2))
        : 500;
    return {
      state: "claimed",
      credited: gained,
      message: `百度搭子每日签到已领取 (+${gained})`,
    };
  }
  return {
    state: "failed",
    message: "百度搭子签到未确认到账，请稍后重试或打开桌面端查看",
  };
}

export function applyDumateRoutes(webCtx, ctx) {
  const disposers = [];
  const logger = ctx && ctx.logger ? ctx.logger : console;
  function register(path, handler) {
    try {
      const dispose = webCtx.webServer.register({ kind: "exact", path, handler });
      disposers.push(hostDisposer(dispose));
    } catch (error) {
      logger?.warn?.("dumate: 路由注册失败 " + path, safeMessage(error));
    }
  }
  register(DUMATE_STATUS_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    if (String(req.method || "").toUpperCase() !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    let doc;
    try {
      doc = await dumateStatus();
    } catch (error) {
      doc = { status: "signed-out", error: safeMessage(error) };
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(doc));
  });
  register(DUMATE_CHECKIN_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    const method = String(req.method || "").toUpperCase();
    if (method === "GET") {
      try {
        const statusDoc = await dumateStatus();
        const checkin = statusDoc.checkin ?? { supported: true, claimable: false, checkedIn: false, message: statusDoc.error };
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(checkin));
      } catch (error) {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ supported: true, claimable: false, checkedIn: false, message: safeMessage(error) }));
      }
      return;
    }
    if (method === "POST") {
      try {
        // 仅用户点击面板按钮时唤起本机已有客户端。自动签到和后台复查不启动应用。
        if (req.headers?.["x-camel-interactive"] === "open-dumate") {
          const exe = desktopExecutable();
          if (!exe || desktopRequired?.day !== beijingTodayYmd() || desktopRequired.account !== cookieCache.value?.accountId) {
            res.writeHead(409, { "content-type": "application/json" });
            return res.end(JSON.stringify({ error: "请直接打开百度搭子客户端签到" }));
          }
          await new Promise((resolve, reject) => {
            const child = spawn(exe, [], { detached: true, stdio: "ignore" });
            child.once("error", reject);
            child.once("spawn", () => { child.unref(); resolve(); });
          });
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ opened: true }));
        }
        const result = await dumateClaimCheckin();
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ state: "failed", message: safeMessage(error) }));
      }
      return;
    }
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
  });
  return () => {
    for (const d of disposers) {
      try { d(); } catch { /* 清理失败不影响其它路由 */ }
    }
  };
}

export const dumateDriver = { kind: "dumate", create: buildDumateRouteSpec, start: startDumateDriverRoute };

export default {
  buildDumateRouteSpec,
  dumateDriver,
  dumateRoute,
  startDumateRoute,
  refreshDumate,
  resolveDumatePort,
  models,
  credits,
  dumateStatus,
  dumateClaimCheckin,
  decryptDumateCookies,
  buildDumateCookieAuth,
  applyDumateRoutes,
  setExternalHidden,
  setPickerHidden,
  DUMATE_STATUS_PATH,
  DUMATE_CHECKIN_PATH,
  DUMATE_ROUTE_KEY,
};

/**
 * 驱动登记：路由规格里带着账号级 maxInflight=2 与本地端口解析，不能复制到驱动层。
 * startDumateDriverRoute 先做桌面/云端预检，条件不足时返回 undefined（池层据此跳过）。
 * 与装配层懒加载器配合，registerDriver 支持模块重载幂等覆盖。
 */
registerDriver(dumateDriver);
