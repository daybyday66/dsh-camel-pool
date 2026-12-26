/**
 * WPS 灵犀（lingxi）池渠道。
 *
 * 灵犀桌面端自带一个 app-server（`lingxi.exe --stdin`），用换行分隔的 JSON-RPC 对话。
 * 这里把它当成上游：一个常驻子进程，把 OpenAI /chat/completions 的请求
 * 桥成 session/start + run/start + session/subscribe，再把事件流翻成标准 OpenAI SSE。
 * 每次请求都新起一个灵犀会话（session/start），避免上一轮对话的上下文串进本轮。
 *
 * 三条实测结论决定了实现形状（2026-12-22，lingxi 222 / app_server 7.7.0）：
 *   1. 事件是**双份**的：顶级 `method:"component.content"` 与 `method:"session/subscription/event"`
 *      （`params.event` 才是原名，`params.data` 才是原载荷）各来一次。只认镜像这一路，
 *      否则每个 delta 会吐两遍。
 *   2. 首 token 约 2.5–4.3 秒。池层多路由探测窗口只有 6 秒，所以 `fetch` 必须**立刻**返回
 *      Response，body 先吐一帧 role chunk 占位，避免被判 empty-stream 换路。
 *   3. `component.end.full_content` 是整段全文，只能当兜底（某组件没吐过 delta 才用），
 *      否则正文重复。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { hostDisposer } from "../../shared/host.js";
import { resolveDshHome } from "../../channel-registry.js";
import { creditTime } from "../../shared/credit-expiry.js";
import { directFetch } from "../../shared/net-rescue.js";
import { notifyPoolRoutesChanged, poolRoutes, registerPoolRoute } from "../../shared/pool.js";
import { registerDriver } from "../../drivers/registry.js";
import { loopbackRequest, safeMessage } from "../../shared/http.js";

export const LINGXI_ROUTE_KEY = "lingxi";
export const LINGXI_STATUS_PATH = "/plugins/dsh-connect/lingxi/status";
export const LINGXI_CHECKIN_PATH = "/plugins/dsh-connect/lingxi/checkin";

const DEFAULT_LINGXI_ORIGIN = "https://lingxi.wps.cn";
function lingxiOrigin() {
  const override = process.env.DSH_LINGXI_ORIGIN?.trim();
  if (override && /^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(override)) {
    try {
      const parsed = new URL(override);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return override.replace(/\/+$/, "");
      }
    } catch { /* ignore invalid override */ }
  }
  return DEFAULT_LINGXI_ORIGIN;
}
function lingxiUrl(path) {
  return lingxiOrigin() + path;
}
const PLANS_PATH = "/api/aioffice/v1/sessions/plans";
const BALANCE_PATH = "/api/public/v1/credits/balance";
const GROWTH_PLAN_PATH = "/api/public/v1/growth_plan?entry_scope=lingxi_client";
const TASKS_PATH = "/api/public/v1/tasks";
const DAILY_CHECKIN_CLAIM_PATH = "/api/public/v1/tasks/daily_check_in/claim";
const CATALOG_TTL_MS = 10 * 60_000;
const CREDITS_TTL_MS = 15_000;

const PROTOCOL_VERSION = "2026-08-13";
const CLIENT_INFO = { name: "wps-lingxi-desktop", version: "7.7.0" };
const INIT_CAPABILITIES = {
  bash_approval: false,
  skill_management: true,
  timer_task: true,
  auth_refresh: true,
};
const DEVICE_ID = "dsh-camel-pool";
const DEVICE_NAME = "dsh-camel-pool";
const SESSION_IDLE_MS = 25 * 60_000;
const RUN_IDLE_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 60_000;
const CREDENTIAL_TTL_MS = 60_000;
const CREDENTIAL_FILE = "lingxi.key";
const CREDENTIAL_ENV = ["DSH_LINGXI_WPS_SID", "LINGXI_WPS_SID"];
const CHAT_URL = "lingxi://app-server/run";

const LINGXI_EFFORT_MAP = {
  off: null,
  minimal: null,
  low: "low",
  medium: "low",
  high: "high",
  xhigh: "max",
  max: "max",
};

const KNOWN_EFFORTS = ["low", "high", "max"];

/** 内置模型 key → 驼峰池规范 id 映射（对齐 CURATED_MODELS 以便跨渠道归并）。 */
const UPSTREAM_TO_POOL_ID = new Map([
  ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash"],
  ["deepseek-v4-pro-0813", "deepseek-v4-pro"],
  ["qwen3.8_flash", "qwen3.8-flash"],
  ["qwen4_max", "qwen4-max"],
  ["mimo-v2.6-pro", "mimo-v2.6-pro"],
  ["glm-5.4", "glm-5.4"],
  ["glm-5.3-flash", "glm-5.3-flash"],
  ["glm-5.3", "glm-5.3"],
  ["minimax_m4", "minimax-m4"],
  ["doubao_seed_2_1_pro_260628", "doubao-seed-2.1-pro"],
  ["kimi-k3", "kimi-k3"],
  ["kimi-k3.1-pro", "kimi-k3.1-pro"],
  ["hy4", "hy4std"],
  ["hy4-flash", "hy4flash"],
]);

const KNOWN_POOL_BASES = [
  "deepseek-v4.1-flash",
  "deepseek-v4-pro",
  "qwen3.8-flash",
  "qwen4-max",
  "mimo-v2.6-pro",
  "glm-5.4",
  "glm-5.3-flash",
  "glm-5.3",
  "minimax-m4",
  "doubao-seed-2.1-pro",
  "kimi-k3.1-pro",
  "kimi-k3",
  "hy4std",
  "hy4flash",
];

/** 14 个实测内置模型兜底目录（来自 /api/aioffice/v1/sessions/plans）。 */
const BUILTIN_FALLBACK_SPECS = [
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", model: "deepseek-v4.1-flash-1214", rate: 0.12, weight: 3, contextWindow: 1048576, maxTokens: 393216, efforts: ["low", "high", "max"] },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", model: "deepseek-v4-pro-0813", rate: 0.40, weight: 2, contextWindow: 1048576, maxTokens: 393216, efforts: ["low", "high", "max"] },
  { id: "qwen3.8-flash", name: "Qwen3.8-Flash", model: "qwen3.8_flash", rate: 0.08, weight: 3, contextWindow: 1048576, maxTokens: 131072, efforts: ["low", "high", "max"] },
  { id: "qwen4-max", name: "Qwen4-Max", model: "qwen4_max", rate: 0.65, weight: 2, contextWindow: 1000000, maxTokens: 262144, efforts: ["low", "high", "max"] },
  { id: "mimo-v2.6-pro", name: "Xiaomi MiMo-V2.6 Pro", model: "mimo-v2.6-pro", rate: 0.10, weight: 3, contextWindow: 1048576, maxTokens: 131072, efforts: [] },
  { id: "glm-5.4", name: "GLM-5.4", model: "GLM-5.4", rate: 0.75, weight: 2, contextWindow: 1048576, maxTokens: 131072, efforts: ["low", "high", "max"] },
  { id: "glm-5.3-flash", name: "GLM-5.3-Flash", model: "GLM-5.3-Flash", rate: 0.11, weight: 3, contextWindow: 1048576, maxTokens: 131072, efforts: ["low", "high", "max"] },
  { id: "glm-5.3", name: "GLM-5.3", model: "GLM-5.3", rate: 0.75, weight: 2, contextWindow: 1048576, maxTokens: 131072, efforts: ["low", "high", "max"] },
  { id: "minimax-m4", name: "MiniMax-M4", model: "minimax_m4", rate: 0.32, weight: 2, contextWindow: 1000000, maxTokens: 262144, efforts: ["low", "high", "max"] },
  { id: "doubao-seed-2.1-pro", name: "Doubao-Seed-2.1 Pro", model: "doubao_seed_2_1_pro_260628", rate: 0.50, weight: 2, contextWindow: 262144, maxTokens: 262144, efforts: ["low", "high", "max"] },
  { id: "kimi-k3", name: "Kimi-K3", model: "kimi-k3", rate: 1.60, weight: 1, contextWindow: 1048576, maxTokens: 1048576, efforts: ["low", "high", "max"] },
  { id: "kimi-k3.1-pro", name: "Kimi-K3.1 Pro", model: "kimi-k3.1-pro", rate: 1.10, weight: 1, contextWindow: 1048576, maxTokens: 1048576, efforts: ["low", "high", "max"] },
  { id: "hy4std", name: "Hy4", model: "hy4", rate: 0.40, weight: 2, contextWindow: 1048576, maxTokens: 65536, efforts: [] },
  { id: "hy4flash", name: "Hy4-Flash", model: "hy4-flash", rate: 0.04, weight: 3, contextWindow: 1048576, maxTokens: 65536, efforts: [] },
];

/** 模式路由保留向后兼容。 */
const MODE_SPECS = [
  { id: "lingxi-max", name: "灵犀 Max", model: "max", weight: 2, contextWindow: 1048576, maxTokens: 131072, efforts: [], isMode: true },
  { id: "lingxi-pro", name: "灵犀 Pro", model: "pro", weight: 2, contextWindow: 1048576, maxTokens: 131072, efforts: [], isMode: true },
];

let activeModelSpecs = [...BUILTIN_FALLBACK_SPECS, ...MODE_SPECS];
let catalogCache = { at: 0, sig: "" };
let creditsCache = { at: 0, result: null };
let cachedUserId = "";

let routeRegistered = null;
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };
let credentialCache = { value: "", at: 0, error: "" };

function buildThinkingLevelMap(efforts) {
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined;
  const supported = new Set(efforts.map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  const map = {};
  let hasAny = false;
  for (const [level, mapped] of Object.entries(LINGXI_EFFORT_MAP)) {
    if (mapped !== null && supported.has(mapped)) {
      map[level] = mapped;
      hasAny = true;
    } else {
      map[level] = null;
    }
  }
  return hasAny ? map : undefined;
}

export function normalizeLingxiModelId(upstreamKey, displayName) {
  const raw = String(upstreamKey ?? "").trim();
  const lower = raw.toLowerCase();
  if (UPSTREAM_TO_POOL_ID.has(lower)) return UPSTREAM_TO_POOL_ID.get(lower);
  const normalized = lower.replace(/_/g, "-");
  if (UPSTREAM_TO_POOL_ID.has(normalized)) return UPSTREAM_TO_POOL_ID.get(normalized);
  // 去掉版本日期尾巴（如 -1214 / -0813 / -260628），仅当匹配已知规范名时归一。
  const stripped = normalized.replace(/-\d{4,8}$/u, "");
  if (stripped !== normalized && KNOWN_POOL_BASES.includes(stripped)) return stripped;
  if (KNOWN_POOL_BASES.includes(normalized)) return normalized;
  const doubaoMatch = normalized.match(/^doubao-seed-(\d+)-(\d+)-(pro|turbo|lite)(?:-\d{4,8})?$/u);
  if (doubaoMatch) return `doubao-seed-${doubaoMatch[1]}.${doubaoMatch[2]}-${doubaoMatch[3]}`;
  if (normalized === "" && typeof displayName === "string" && displayName.trim() !== "") {
    return displayName.trim().toLowerCase().replace(/[^a-z0-9.]+/gu, "-").replace(/^-+|-+$/gu, "");
  }
  return normalized;
}

function parseMultiplier(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw !== "string") return undefined;
  const match = raw.match(/(\d+(?:\.\d+)?)\s*[x×]?/iu);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function weightForRate(rate) {
  if (!Number.isFinite(rate)) return 2;
  if (rate <= 0.15) return 3;
  if (rate <= 0.80) return 2;
  return 1;
}

export function parsePlansCatalog(doc) {
  const models = Array.isArray(doc?.data?.models) ? doc.data.models : [];
  const specs = [];
  const seen = new Set();
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const upstreamKey = typeof item.key === "string" ? item.key.trim() : "";
    if (upstreamKey === "") continue;
    const name = typeof item.name === "string" && item.name.trim() !== "" ? item.name.trim() : upstreamKey;
    const id = normalizeLingxiModelId(upstreamKey, name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rate = parseMultiplier(item.multiplier);
    const ctx = Number(item.max_context_tokens);
    const out = Number(item.max_new_tokens);
    const efforts = Array.isArray(item.reasoning_efforts)
      ? item.reasoning_efforts.map((e) => String(e).trim().toLowerCase()).filter((e) => KNOWN_EFFORTS.includes(e))
      : [];
    specs.push({
      id,
      name,
      model: upstreamKey,
      ...(rate !== undefined ? { rate } : {}),
      weight: weightForRate(rate),
      contextWindow: Number.isFinite(ctx) && ctx > 0 ? ctx : 1048576,
      maxTokens: Number.isFinite(out) && out > 0 ? out : 131072,
      efforts,
    });
  }
  if (specs.length === 0) return [];
  return [...specs, ...MODE_SPECS];
}

function catalogSignature(specs) {
  return specs
    .map((s) => `${s.id}:${s.model}:${s.rate ?? ""}:${(s.efforts ?? []).join(",")}`)
    .join("|");
}

export function resolveLingxiEffort(requestedEffort, spec) {
  if (!spec || !Array.isArray(spec.efforts) || spec.efforts.length === 0) return undefined;
  const raw = typeof requestedEffort === "string" ? requestedEffort.trim().toLowerCase() : "";
  if (raw === "") return undefined;
  const mapped = LINGXI_EFFORT_MAP[raw];
  if (typeof mapped === "string" && spec.efforts.includes(mapped)) return mapped;
  if (spec.efforts.includes(raw)) return raw;
  return undefined;
}

export function invalidateCreditsCache() {
  creditsCache = { at: 0, result: null };
}

function nextBeijingMidnightMs(now = Date.now()) {
  const shift = 8 * 60 * 60 * 1000;
  const day = 24 * 60 * 60 * 1000;
  return Math.floor((now + shift) / day) * day + day - shift;
}

/** 北京时间的 YYYYMMDD（`period_key` 为 `YYYYMMDD`，`/tasks` 的 `check_in_days[].date` 为 `YYYY-MM-DD`，比对前需先归一化）。 */
function beijingDayKey(ms = Date.now()) {
  const d = new Date(Number.isFinite(ms) ? ms + 8 * 60 * 60 * 1000 : Date.now() + 8 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

function normalizeDayKey(raw) {
  return String(raw ?? "").trim().replace(/-/gu, "");
}

async function fetchLingxiJson(url, { sid, method = "GET", body, timeoutMs = 10_000, signal } = {}) {
  const origin = lingxiOrigin();
  const headers = {
    cookie: "wps_sid=" + sid,
    accept: "application/json",
    origin,
    referer: origin + "/",
  };
  if (method !== "GET") headers["content-type"] = "application/json";
  const reqSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  try {
    const resp = await directFetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
      signal: reqSignal,
    });
    if (resp.status === 401 || resp.status === 403) {
      return { ok: false, status: resp.status, signedOut: true, error: "http " + resp.status };
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, signedOut: false, error: "http " + resp.status };
    }
    const doc = await resp.json();
    const v7 = Number(doc?.v7code);
    const result = String(doc?.result ?? "");
    if (v7 === 401020001 || result === "UserUnauthorized") {
      return {
        ok: false,
        status: resp.status,
        doc,
        signedOut: true,
        error: String(doc?.hint || doc?.msg || "wps_sid 已过期"),
      };
    }
    return { ok: true, status: resp.status, doc, signedOut: false };
  } catch (error) {
    return { ok: false, status: 0, signedOut: false, error: safeMessage(error) };
  }
}

async function refreshCatalog(sid, force = false) {
  if (!sid) return false;
  const now = Date.now();
  if (!force && catalogCache.at > 0 && now - catalogCache.at < CATALOG_TTL_MS) return true;
  const res = await fetchLingxiJson(lingxiUrl(PLANS_PATH), { sid, timeoutMs: 8000 });
  if (!res.ok) return false;
  const nextSpecs = parsePlansCatalog(res.doc);
  if (nextSpecs.length === 0) return false;
  const sig = catalogSignature(nextSpecs);
  const changed = sig !== catalogCache.sig;
  activeModelSpecs = nextSpecs;
  catalogCache = { at: now, sig };
  if (changed && (routeRegistered || poolRoutes().some((r) => r.key === LINGXI_ROUTE_KEY))) {
    notifyPoolRoutesChanged();
  }
  return true;
}

export function setExternalHidden(fn) {
  externalHidden = typeof fn === "function" ? fn : function () { return []; };
}

export function setPickerHidden(fn) {
  pickerHidden = typeof fn === "function" ? fn : function () { return []; };
}

// ── 定位桌面端 ───────────────────────────────────────────────────────────────

function desktopRoots() {
  const roots = [];
  if (process.env.LINGXI_HOME) roots.push(process.env.LINGXI_HOME);
  const appData = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  roots.push(join(appData, "WPS 灵犀"));
  return roots;
}

/**
 * 找到可执行的 app-server 与它的 config.json。
 * 目录形如 `<APPDATA>\WPS 灵犀\app_server_7.7.0\service\lingxi.exe`，配置在
 * `<APPDATA>\WPS 灵犀\app-server-data\config.json`；两边版本号都可能变，故按目录名前缀扫。
 */
function locateDesktop() {
  for (const root of desktopRoots()) {
    if (!existsSync(root)) continue;
    const configFile = join(root, "app-server-data", "config.json");
    if (!existsSync(configFile)) continue;
    let serviceDirs = [];
    try {
      serviceDirs = readdirSync(root)
        .filter((name) => name.startsWith("app_server"))
        .map((name) => ({ name, dir: join(root, name, "service") }))
        .filter((item) => existsSync(join(item.dir, "lingxi.exe")))
        // 目录名里的版本号按字符串倒序排即可选出较新的那份
        .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    } catch {
      serviceDirs = [];
    }
    if (serviceDirs.length === 0) continue;
    return { root, exe: join(serviceDirs[0].dir, "lingxi.exe"), configFile };
  }
  return undefined;
}

/** 桥接用的数据目录：跟桌面端那份隔离，避免抢会话状态。 */
function bridgeDataDir() {
  const home = resolveDshHome();
  return home ? join(home, "lingxi-bridge") : join(tmpdir(), "dsh-lingxi-bridge");
}

function ensureDirSync(dir) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    if (!existsSync(dir)) throw error;
  }
}

// ── 凭据（wps_sid） ──────────────────────────────────────────────────────────

function credentialPath() {
  const home = resolveDshHome();
  return home ? join(home, "connect-auth", CREDENTIAL_FILE) : undefined;
}

/**
 * 读 wps_sid。顺序：env → `<DSH_HOME>/connect-auth/lingxi.key`。
 * 灵犀的 sid 是浏览器 Cookie 里的明文 `wps_sid=V02...`，粘贴带前缀也认。
 */
export async function readWpsSid(force = false) {
  const now = Date.now();
  if (!force && credentialCache.value !== "" && now - credentialCache.at < CREDENTIAL_TTL_MS) {
    return credentialCache.value;
  }
  const fromEnv = CREDENTIAL_ENV.map((name) => process.env[name]?.trim() ?? "").find((value) => value !== "");
  if (fromEnv) {
    const value = normalizeSid(fromEnv);
    if (credentialCache.value !== "" && value !== credentialCache.value) {
      cachedUserId = "";
      invalidateCreditsCache();
    }
    credentialCache = { value, at: now, error: "" };
    return credentialCache.value;
  }
  const path = credentialPath();
  if (!path || !existsSync(path)) {
    credentialCache = { value: "", at: now, error: "未找到凭据：请在渠道页粘贴 wps_sid，或设置 DSH_LINGXI_WPS_SID" };
    return "";
  }
  try {
    const text = await readFile(path, "utf8");
    const value = normalizeSid(text);
    if (value === "") {
      credentialCache = { value: "", at: now, error: "凭据文件是空的：" + path };
      return "";
    }
    if (credentialCache.value !== "" && value !== credentialCache.value) {
      cachedUserId = "";
      invalidateCreditsCache();
    }
    credentialCache = { value, at: now, error: "" };
    return value;
  } catch (error) {
    credentialCache = { value: "", at: now, error: "凭据文件读取失败：" + safeMessage(error) };
    return "";
  }
}

function normalizeSid(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return "";
  // 允许直接粘整条 `wps_sid=V02...;` 或者 JSON 里的一段
  const match = text.match(/wps_sid=([^\s;,"'}]+)/u);
  const value = match ? match[1] : text.split(/[\s;,"']+/u)[0];
  return String(value ?? "").trim();
}

/** 凭据变更后让路由的 token() 立刻拿新的。 */
export function invalidateCredential() {
  credentialCache = { value: "", at: 0, error: "" };
  cachedUserId = "";
}

// ── JSON-RPC 桥 ──────────────────────────────────────────────────────────────

class LingxiBridge {
  constructor(desktop) {
    this.desktop = desktop;
    this.child = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.sessionId = "";
    this.sessionStartedAt = 0;
    this.buffer = "";
    this.stderrTail = "";
    this.readyPromise = null;
    this.dead = false;
    this.loggedInSid = "";
  }

  ensure() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.#bootstrap().catch((error) => {
      this.readyPromise = null;
      this.#kill();
      throw error;
    });
    return this.readyPromise;
  }

  async #bootstrap() {
    const desktop = this.desktop;
    if (!desktop) throw new Error("没找到 WPS 灵犀桌面端（app_server_*/service/lingxi.exe）");
    const dataDir = bridgeDataDir();
    ensureDirSync(dataDir);
    // 清掉环境里的 LINGXI_WPS_SID：登录只走 account/login/start，别让子进程读到第二份。
    // 同时默认绕开本地 HTTP(S)_PROXY / ALL_PROXY，避免 lingxi.exe 走坏代理触发 NetworkConnectionClosed (500433030)。
    const childEnv = { ...process.env, LINGXI_WPS_SID: "" };
    if (process.env.DSH_LINGXI_USE_PROXY !== "1") {
      for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) {
        delete childEnv[key];
      }
    }
    const child = spawn(
      desktop.exe,
      ["--stdin", "--auth-storage=runtime", "--config", desktop.configFile, "--data-dir", dataDir],
      {
        windowsHide: true,
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    this.child = child;
    this.dead = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this.#onData(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.on("exit", (code, signal) => this.#onExit(code, signal));
    child.on("error", (error) => this.#onExit("error", String(error?.message ?? error)));
    child.stdin.on("error", () => { /* 写失败交给超时兜底 */ });
    await this.call("initialize", {
      protocol_version: PROTOCOL_VERSION,
      client_info: CLIENT_INFO,
      capabilities: INIT_CAPABILITIES,
      device_id: DEVICE_ID,
      device_name: DEVICE_NAME,
    }, START_TIMEOUT_MS);
    this.notify("initialized", {});
    return true;
  }

  #onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line === "") continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#dispatch(message);
    }
    if (this.buffer.length > 1_000_000) this.buffer = "";
  }

  #dispatch(message) {
    if (!message || typeof message !== "object") return;
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
      return;
    }
    if (typeof message.method === "string") {
      for (const listener of [...this.listeners]) {
        try { listener(message); } catch { /* 订阅者异常不影响桥 */ }
      }
    }
  }

  #onExit(code, signal) {
    const wasDead = this.dead;
    this.dead = true;
    this.child = null;
    this.readyPromise = null;
    this.sessionId = "";
    this.loggedInSid = "";
    const error = new Error("灵犀 app-server 已退出（" + String(code ?? signal) + "）");
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ error: { code: -32000, message: error.message } });
    }
    this.pending.clear();
    if (!wasDead) {
      for (const listener of [...this.listeners]) {
        try { listener({ method: "bridge.exit", params: { message: error.message } }); } catch { /* ignore */ }
      }
    }
  }

  #kill() {
    const child = this.child;
    this.child = null;
    this.dead = true;
    this.sessionId = "";
    this.loggedInSid = "";
    if (!child) return;
    try { child.stdin.end(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
  }

  close() {
    this.#kill();
    this.readyPromise = null;
  }

  notify(method, params) {
    const child = this.child;
    if (!child || !child.stdin.writable) return;
    try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); } catch { /* ignore */ }
  }

  /** 发一条 JSON-RPC 请求；返回整条消息（含 error），不抛。 */
  request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
    const child = this.child;
    if (!child || !child.stdin.writable) {
      return Promise.resolve({ error: { code: -32000, message: "灵犀 app-server 未就绪" } });
    }
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ error: { code: -32001, message: "灵犀请求超时：" + method } });
      }, Math.max(1000, Number(timeoutMs) || REQUEST_TIMEOUT_MS));
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, timer });
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve({ error: { code: -32000, message: String(error?.message ?? error) } });
      }
    });
  }

  async call(method, params, timeoutMs) {
    const message = await this.request(method, params, timeoutMs);
    if (message && message.error) {
      const error = new Error(String(message.error.message ?? "lingxi error"));
      error.detail = message.error;
      throw error;
    }
    return message ? message.result : undefined;
  }

  async login(sid) {
    await this.ensure();
    // app-server 的登录是「一次会话内一次登录」：重复 account/login/start 会回
    // ResourceConflict（40901）。同一个 sid 已经登录过就直接复用。
    if (this.loggedInSid === sid) return { logged_in: true, auth_mode: "wps_sid", source: "runtime" };
    const result = await this.call("account/login/start", { auth_mode: "wps_sid", wps_sid: sid }, START_TIMEOUT_MS);
    if (!result || result.logged_in !== true) {
      throw new Error("灵犀登录未成功（wps_sid 可能已过期）");
    }
    this.loggedInSid = sid;
    return result;
  }

  workspaceDir() {
    const base = join(bridgeDataDir(), "workspace");
    ensureDirSync(base);
    return base;
  }

  async ensureSession(force = false) {
    await this.ensure();
    const fresh = this.sessionId !== "" && Date.now() - this.sessionStartedAt < SESSION_IDLE_MS;
    if (!force && fresh) return this.sessionId;
    const workspace = this.workspaceDir();
    const skillsDir = join(process.env.USERPROFILE ?? homedir(), "serverdir", "official_skills");
    const params = {
      client_type: "lingxi_claw",
      session_type: "cowork_client",
      workspace_dir: workspace,
      official_skills_dir: skillsDir,
      user_skills_dir: skillsDir,
      target_skills_dir: skillsDir,
      env: { device_id: DEVICE_ID, device_name: DEVICE_NAME, work_space_dir: workspace },
    };
    const result = await this.call("session/start", params, START_TIMEOUT_MS);
    const id = result && typeof result.session_id === "string" ? result.session_id : "";
    if (id === "") throw new Error("session/start 未返回 session_id");
    this.sessionId = id;
    this.sessionStartedAt = Date.now();
    return id;
  }

  /** 丢弃当前会话，下一轮重新起一个（上下文被打满或会话报错时用）。 */
  resetSession() {
    this.sessionId = "";
    this.sessionStartedAt = 0;
  }

  /** 记住的登录态作废（换号或收到鉴权错误后调用）。 */
  forgetLogin() {
    this.loggedInSid = "";
  }

  async startRun({ sessionId, text, model, isMode = false, reasoningEffort, signal, idleTimeoutMs }) {
    const agentInput = { text, permission_mode: "default" };
    if (!isMode) agentInput.expect_model = model;
    if (reasoningEffort) agentInput.reasoning_effort = reasoningEffort;
    const run = await this.call("run/start", {
      session_id: sessionId,
      agent_input: agentInput,
      model: { provider: "lingxi", model_name: model },
    }, START_TIMEOUT_MS);
    const runId = run && typeof run.run_id === "string" ? run.run_id : "";
    if (runId === "") throw new Error("run/start 未返回 run_id");
    const output = this.#iterateRun({ runId, signal, idleTimeoutMs: Number(idleTimeoutMs) || RUN_IDLE_TIMEOUT_MS });
    // 订阅要在 run/start 之后立刻挂上：事件可能比 subscribe 的响应更早到，listener 先于订阅就绪。
    this.request("session/subscribe", { session_id: sessionId, run_id: runId }, REQUEST_TIMEOUT_MS)
      .then((message) => {
        if (message && message.error) {
          output.fail(new Error("session/subscribe 失败：" + String(message.error.message ?? "error")));
        }
      })
      .catch((error) => output.fail(error));
    return { runId, output };
  }

  #iterateRun({ runId, signal, idleTimeoutMs }) {
    let resolveNext = null;
    let rejectNext = null;
    const queue = [];
    let ended = false;
    let failure = null;
    let timer = null;
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      ended = true;
      failure = error || null;
      if (timer) clearTimeout(timer);
      timer = null;
      this.listeners.delete(listener);
      if (signal) signal.removeEventListener("abort", onAbort);
      // 队列里剩下的value仍然要吐完，只有拿不到新值时才兑现结束
      if (queue.length === 0 && resolveNext) {
        const done = resolveNext;
        resolveNext = null;
        rejectNext = null;
        if (failure) done(Promise.reject(failure));
        else done(Promise.resolve({ done: true }));
      }
    };

    const onAbort = () => finish(new Error("aborted"));
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish(new Error("灵犀输出空闲超时")), Math.max(1000, idleTimeoutMs));
      if (typeof timer.unref === "function") timer.unref();
    };
    const push = (value) => {
      if (ended) return;
      if (resolveNext) {
        const deliver = resolveNext;
        resolveNext = null;
        rejectNext = null;
        deliver(Promise.resolve({ value, done: false }));
      } else {
        queue.push(value);
      }
      arm();
    };

    const listener = (message) => {
      const method = message && message.method;
      const params = message && message.params;
      if (method === "bridge.exit") {
        finish(new Error(String(params?.message ?? "灵犀 app-server 已退出")));
        return;
      }
      if (!params || params.run_id !== runId) return;
      // 订阅结束只有顶级通知（没有镜像），必须在这里收尾，否则会一直等到空闲超时。
      if (method === "session/subscription/end") {
        finish(null);
        return;
      }
      if (method === "run/error" || method === "run.error" || method === "error") {
        const message = String(params.details?.hint || params.message || params.details?.msg || "灵犀运行失败");
        const err = new Error(message);
        err.detail = { data: params.details ?? params, message };
        finish(err);
        return;
      }
      // 其余事件只认镜像这一路；顶级通知是同一事件的第一份，接了就重复。
      if (method !== "session/subscription/event") return;
      const inner = params.event;
      const data = params.data && typeof params.data === "object" ? params.data : {};
      switch (inner) {
        case "component.content": {
          const delta = typeof data.delta === "string" ? data.delta : "";
          if (delta === "") break;
          if (data.type === "c_reasoning") push({ kind: "reasoning", text: delta });
          else if (typeof data.type === "string" && data.type !== "c_text") break;
          else push({ kind: "text", text: delta });
          break;
        }
        case "component.end": {
          push({
            kind: "component_end",
            id: String(data.id ?? ""),
            type: String(data.type ?? ""),
            full: typeof data.full_content === "string" ? data.full_content : "",
          });
          break;
        }
        case "token_usage.updated": {
          push({ kind: "usage", usage: data.usage, context: data.context });
          break;
        }
        case "run.end": {
          push({ kind: "run_end", usage: data });
          break;
        }
        case "run.error":
        case "error": {
          const message = String(data.details?.hint || data.message || data.details?.msg || "灵犀运行失败");
          const err = new Error(message);
          err.detail = { data: data.details ?? data, message };
          finish(err);
          break;
        }
        case "stream.end": {
          finish(null);
          break;
        }
        default:
          break;
      }
    };

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    this.listeners.add(listener);
    arm();

    const output = {
      runId,
      [Symbol.asyncIterator]() { return this; },
      next() {
        if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
        if (ended) {
          if (failure) return Promise.reject(failure);
          return Promise.resolve({ done: true });
        }
        return new Promise((resolve, reject) => {
          resolveNext = resolve;
          rejectNext = reject;
        });
      },
      return() {
        finish(null);
        return Promise.resolve({ done: true });
      },
      fail(error) { finish(error || new Error("failed")); },
    };
    return output;
  }
}

// ── 桥实例管理（单进程单桥） ──────────────────────────────────────────────────

let bridge = null;
let bridgeDesktop = null;

function ensureBridge() {
  const desktop = locateDesktop();
  if (!desktop) return undefined;
  if (bridge && bridgeDesktop && bridgeDesktop.exe === desktop.exe && bridge.dead !== true) return bridge;
  if (bridge) bridge.close();
  bridge = new LingxiBridge(desktop);
  bridgeDesktop = desktop;
  return bridge;
}

/** 渠道页「刷新凭据」按钮：清缓存并重登一次。 */
export async function refreshLingxiCredential() {
  invalidateCredential();
  invalidateCreditsCache();
  const sid = await readWpsSid(true);
  if (sid === "") return { ok: false, note: credentialCache.error || "未找到 wps_sid" };
  try {
    const instance = ensureBridge();
    if (!instance) return { ok: false, note: "没找到 WPS 灵犀桌面端" };
    // 刷新凭据 = 下次用新的 sid 重新登录一次，并顺带刷一次内置模型目录
    instance.forgetLogin();
    instance.resetSession();
    await instance.login(sid);
    instance.resetSession();
    void refreshCatalog(sid, true).catch(() => {});
    return { ok: true, note: "已用新的 wps_sid 登录灵犀" };
  } catch (error) {
    return { ok: false, note: safeMessage(error) };
  }
}

// ── 请求翻译 ────────────────────────────────────────────────────────────────

/** 把 OpenAI messages 压成一段给灵犀的文本。 */
export function flattenMessages(messages) {
  const parts = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") continue;
    const role = typeof message.role === "string" ? message.role : "user";
    const text = contentText(message.content);
    if (text === "") continue;
    if (role === "system" || role === "developer") parts.push("[系统]\n" + text);
    else if (role === "assistant") parts.push("[助手]\n" + text);
    else if (role === "tool") parts.push("[工具结果]\n" + text);
    else parts.push("[用户]\n" + text);
  }
  return parts.join("\n\n");
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const pieces = [];
  for (const part of content) {
    if (typeof part === "string") pieces.push(part);
    else if (part && typeof part === "object" && typeof part.text === "string") pieces.push(part.text);
  }
  return pieces.join("\n");
}

function sseFrame(payload) {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

function chunkBase(id, model) {
  return { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
}

/**
 * 把上游失败译成池层认识的错误体。
 * kind 用池层词汇（auth / quota / invalid / transport / upstream / capacity），
 * `structuredFailureKind` 会照单全收，不用再靠正则猜。
 */
function upstreamKind(error) {
  const detail = error && error.detail;
  const v7 = Number(detail?.data?.v7code ?? 0);
  const result = String(detail?.data?.result ?? "");
  const message = String(detail?.message ?? (error && error.message) ?? "");
  if (v7 === 401020001 || result === "UserUnauthorized" || /登录|unauthor|sid/iu.test(message)) return "auth";
  if (v7 === 400000007 || result === "InvalidArgument") return "invalid";
  if (/智点不足|余额不足|credits?.*insufficient|quota|额度|积分|限流|rate/iu.test(message)) return "quota";
  if (v7 === 500433030 || result === "NetworkConnectionClosed" || /timeout|超时|exited|退出|未就绪|subscribe|网络异常/iu.test(message)) return "transport";
  return "upstream";
}

function errorResponse(kind, message, status) {
  return new Response(JSON.stringify({ error: { kind, message } }), {
    status: status ?? (kind === "auth" ? 401 : kind === "invalid" ? 400 : kind === "quota" ? 429 : 502),
    headers: { "content-type": "application/json" },
  });
}

// ── route.fetch ─────────────────────────────────────────────────────────────

export async function lingxiFetch(_target, init = {}) {
  let body;
  try {
    body = JSON.parse(String(init.body ?? "{}"));
  } catch {
    return errorResponse("invalid", "请求体不是合法 JSON");
  }
  const modelEntry = modelOf(body.model);
  if (!modelEntry) {
    return errorResponse("invalid", "灵犀渠道不认识这个模型：" + String(body.model ?? ""));
  }
  const prompt = flattenMessages(body.messages);
  if (prompt.trim() === "") return errorResponse("invalid", "messages 里没有可发送的文本");

  const sid = await readWpsSid();
  if (sid === "") {
    return errorResponse("auth", credentialCache.error || "WPS 灵犀未登录：请粘贴 wps_sid");
  }

  const signal = init.signal instanceof AbortSignal ? init.signal : undefined;
  const textStream = new TextDecoder();

  // 立刻建流：池层探测窗口只有 6 秒，等不到首帧就会被判 empty-stream 换路。
  const id = "lingxi-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const modelId = String(body.model ?? modelEntry.id);
  let controllerRef = null;
  let iterator = null;
  let sawText = false;
  let fullText = "";
  let usage = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try { iterator?.return?.(); } catch { /* ignore */ }
  };
  if (signal) {
    if (signal.aborted) cleanup();
    else signal.addEventListener("abort", () => { cleanup(); try { controllerRef?.error(new Error("aborted")); } catch { /* ignore */ } }, { once: true });
  }

  const stream = new ReadableStream({
    async start(controller) {
      controllerRef = controller;
      const enqueue = (text) => {
        if (closed) return;
        try { controller.enqueue(new TextEncoder().encode(text)); } catch { closed = true; }
      };
      // 占位帧：满足池层的 data 帧探测，也让客户端知道有响应了
      enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] }));
      try {
        const instance = ensureBridge();
        if (!instance) throw new Error("没找到 WPS 灵犀桌面端（app_server_*/service/lingxi.exe）");
        await instance.login(sid);
        // 每轮都开新会话：OpenAI 协议是无状态的，复用会话会把上一轮的对话带进来。
        const sessionId = await instance.ensureSession(true);
        const reasoningEffort = resolveLingxiEffort(body.reasoning_effort, modelEntry);
        const run = await instance.startRun({
          sessionId,
          text: prompt,
          model: modelEntry.model,
          isMode: modelEntry.isMode === true,
          reasoningEffort,
          signal,
        });
        iterator = run.output;
        for await (const item of iterator) {
          if (closed) break;
          if (item.kind === "text") {
            sawText = true;
            fullText += item.text;
            enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { content: item.text }, finish_reason: null }] }));
          } else if (item.kind === "reasoning") {
            enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { reasoning_content: item.text }, finish_reason: null }] }));
          } else if (item.kind === "component_end" && item.type === "c_text" && !sawText && item.full !== "") {
            // 没有 delta 的组件（例如上游直接给全文）用它兜底
            sawText = true;
            fullText += item.full;
            enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { content: item.full }, finish_reason: null }] }));
          } else if (item.kind === "usage" && item.usage) {
            usage = item.usage;
          } else if (item.kind === "run_end" && !usage && item.usage) {
            usage = item.usage;
          }
        }
        if (closed) return;
        if (!sawText) {
          // 上游跑完了却一个字没给：当作上游故障，让池层换路而不是回空答案
          enqueue(sseFrame({ error: { kind: "upstream", message: "灵犀没有返回任何正文" } }));
          try { controller.close(); } catch { /* ignore */ }
          closed = true;
          return;
        }
        const promptTokens = Number(usage?.input_tokens ?? 0);
        const completionTokens = Number(usage?.output_tokens ?? 0);
        enqueue(sseFrame({
          ...chunkBase(id, modelId),
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: Number.isFinite(promptTokens) ? promptTokens : 0,
            completion_tokens: Number.isFinite(completionTokens) ? completionTokens : 0,
            total_tokens: Number(usage?.total_tokens ?? 0) || promptTokens + completionTokens,
          },
        }));
        enqueue("data: [DONE]\n\n");
        try { controller.close(); } catch { /* ignore */ }
        closed = true;
      } catch (error) {
        if (closed) return;
        const kind = upstreamKind(error);
        enqueue(sseFrame({ error: { kind, message: String(error?.message ?? error) } }));
        try { controller.close(); } catch { /* ignore */ }
        closed = true;
        if (kind === "auth") invalidateCredential();
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

function modelOf(requested) {
  const raw = String(requested ?? "").trim();
  if (raw === "") return activeModelSpecs[0];
  const lower = raw.toLowerCase();
  if (lower === "plan_pro") return activeModelSpecs.find((item) => item.id === "lingxi-pro");
  if (lower === "plan_max") return activeModelSpecs.find((item) => item.id === "lingxi-max");
  const byId = activeModelSpecs.find((item) => item.id.toLowerCase() === lower);
  if (byId) return byId;
  const byModel = activeModelSpecs.find((item) => item.model.toLowerCase() === lower);
  if (byModel) return byModel;
  // 池里可能带路由前缀（lingxi/glm-5.3-flash、lingxi/lingxi-pro）
  const tail = lower.split("/").pop();
  return activeModelSpecs.find((item) => item.id.toLowerCase() === tail)
    ?? activeModelSpecs.find((item) => item.model.toLowerCase() === tail);
}

// ── 模型与积分 ───────────────────────────────────────────────────────────────

export function models() {
  return activeModelSpecs.map((spec) => {
    const thinkingLevelMap = buildThinkingLevelMap(spec.efforts);
    return {
      id: spec.id,
      name: spec.name,
      api: "openai-completions",
      provider: LINGXI_ROUTE_KEY,
      input: ["text"],
      reasoning: Array.isArray(spec.efforts) && spec.efforts.length > 0,
      ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(Number.isFinite(spec.rate) ? { rate: spec.rate } : {}),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: spec.contextWindow,
      maxTokens: spec.maxTokens,
      weight: spec.weight,
      compat: { maxTokensField: "max_tokens" },
    };
  });
}

/**
 * 格式化智点余额接口（/api/public/v1/credits/balance）的返回。
 * 提取总余额、总面值、逐包过期时间与当日即将过期额度。
 */
export function formatLingxiCredits(doc, { userId, now = Date.now() } = {}) {
  const d = doc?.result === "ok" && doc?.data && typeof doc.data === "object" ? doc.data : undefined;
  if (!d) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const remainRaw = Number(d.total_balance);
  if (d.total_balance == null || d.total_balance === "" || !Number.isFinite(remainRaw)) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const remain = Math.max(0, remainRaw);
  const bonusList = Array.isArray(d.bonus_credits) ? d.bonus_credits : [];
  const purchasedList = Array.isArray(d.purchased_credits) ? d.purchased_credits : [];
  const allItems = [...bonusList, ...purchasedList];

  const summaryTotal =
    (Number.isFinite(Number(d.bonus_summary?.total_value)) ? Number(d.bonus_summary.total_value) : 0) +
    (Number.isFinite(Number(d.purchased_summary?.total_value)) ? Number(d.purchased_summary.total_value) : 0) +
    (Number.isFinite(Number(d.total_contract)) ? Number(d.total_contract) : 0);
  const itemTotal = allItems.reduce((sum, item) => {
    const val = Number(item?.value);
    return Number.isFinite(val) && val > 0 ? sum + val : sum;
  }, 0);
  const total = Math.max(remain, summaryTotal > 0 ? summaryTotal : itemTotal);

  const accounts = [];
  let earliestMs;
  let expiring = 0;
  let expiringAtMs;
  const midnightMs = nextBeijingMidnightMs(now);

  for (const item of allItems) {
    if (!item || typeof item !== "object") continue;
    const itemRemain = Number(item.balance);
    if (!Number.isFinite(itemRemain) || itemRemain <= 0) continue;
    const itemValue = Number(item.value);
    const endMs = creditTime(item.expire_time);
    const pkgTotal = Number.isFinite(itemValue) && itemValue > 0 ? itemValue : itemRemain;
    const skuKey = String(item.sku_key || "ai_credits_grant");
    const pkgName = typeof item.name === "string" && item.name.trim() !== ""
      ? item.name.trim()
      : (skuKey.includes("purchase") ? "灵犀购买智点" : "灵犀赠送智点");
    accounts.push({
      id: skuKey,
      packageName: pkgName,
      remain: itemRemain,
      total: pkgTotal,
      size: pkgTotal,
      ...(endMs !== undefined ? { endTime: endMs } : {}),
      ...(typeof item.expire_time === "string" ? { expireTime: item.expire_time } : {}),
    });
    if (endMs !== undefined && endMs > now) {
      if (earliestMs === undefined || endMs < earliestMs) earliestMs = endMs;
      if (endMs <= midnightMs) {
        expiring += itemRemain;
        if (expiringAtMs === undefined || endMs < expiringAtMs) expiringAtMs = endMs;
      }
    }
  }

  return {
    status: "ok",
    credits: {
      remain,
      total: Math.max(0, total),
      accounts,
      ...(earliestMs !== undefined ? { endTime: earliestMs, expiry: earliestMs } : {}),
      expiring,
      ...(expiring > 0 && expiringAtMs !== undefined ? { expiringAt: new Date(expiringAtMs).toISOString() } : {}),
    },
    ...(userId ? { identity: { userId: String(userId) } } : {}),
  };
}

export async function credits(signal) {
  const sid = await readWpsSid();
  if (sid === "") {
    return { status: "signed-out", credits: { accounts: [] }, error: credentialCache.error || "WPS 灵犀未登录" };
  }
  const now = Date.now();
  // 只有「带上钱包归属」的读才进缓存：之前缓存里没有 identity，短 TTL 内会一直吐出无主读数。
  if (creditsCache.result?.status === "ok" && creditsCache.result.identity && now - creditsCache.at < CREDITS_TTL_MS) {
    return creditsCache.result;
  }
  const res = await fetchLingxiJson(lingxiUrl(BALANCE_PATH), { sid, timeoutMs: 8000, signal });
  if (!res.ok) {
    if (res.signedOut) {
      invalidateCredential();
      return { status: "signed-out", credits: { accounts: [] }, error: res.error || "wps_sid 已过期" };
    }
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: res.error || "智点余额读取失败" };
  }
  // 余额响应里没有 user_id（实测 2026-12-22）；钱包归属只能靠 /tasks 或 /growth_plan 的 user_id。
  // 没拿到就补一个状态查询（带缓存），否则 extractCredits 拿不到 identity，
  // 同账号多槽时的钱包去重 / balanceOwner 全部失效，creditBalanceReport 也看不到它。
  let userId = cachedUserId;
  if (userId === "") {
    const checkinRes = await fetchLingxiCheckin(sid, { signal }).catch(() => undefined);
    userId = cachedUserId || (checkinRes?.ok && checkinRes.userId ? String(checkinRes.userId) : "");
  }
  const formatted = formatLingxiCredits(res.doc, { userId: userId || undefined, now });
  if (formatted.status === "ok" && !formatted.creditsUnknown) {
    creditsCache = { at: now, result: formatted };
  }
  return formatted;
}

// ── 状态 / 签到 ──────────────────────────────────────────────────────────────

/**
 * 每日签到的服务端状态归一。
 *
 * 两处服务端细节（2026-12-22 实测）：
 * 1. `/tasks` 的 `daily_check_in` 带 `extra.check_in_days` 七日表（`date` 为 `YYYY-MM-DD`，未来天为 `locked`），
 *    今天那一格优先按 `today_day` 匹配，缺失时按归一化后的 `date`（去掉连字符）兜底。
 * 2. 一旦今天领过，`/growth_plan` 的 `login_reward` 会带 `period_key`（`YYYYMMDD`）与 `claimed_at` 标记本次奖励；
 *    跨天或 `/tasks` 不可用时，仍需根据当天日期与顶层状态判定是否可领。
 */
export function parseLingxiCheckin(growthDoc, tasksDoc, now = Date.now()) {
  const userId = growthDoc?.data?.user_id ? String(growthDoc.data.user_id) : "";
  const growthData = growthDoc?.data && typeof growthDoc.data === "object" ? growthDoc.data : undefined;
  const growthItems = Array.isArray(growthData?.login_reward) ? growthData.login_reward : [];
  const growthDaily = growthItems.find((row) => row && row.task_key === "daily_check_in");
  const taskItems = Array.isArray(tasksDoc?.data?.tasks) ? tasksDoc.data.tasks : [];
  const taskDaily = taskItems.find((row) => row && row.task_key === "daily_check_in");
  const item = growthDaily ?? taskDaily;
  if (!item) {
    return {
      userId,
      checkin: {
        supported: false,
        claimedToday: false,
        checkedIn: false,
        claimable: false,
        message: "当前账号暂无每日签到活动",
      },
    };
  }
  const nowMs = Number.isFinite(now) ? now : Date.now();
  // 服务端给的「今天」优先（账号时区可能不是本机时区），拿不到才回退本机日期。
  const serverToday =
    typeof growthData?.next_reset_at === "string" && growthData.next_reset_at !== ""
      ? new Date(Date.parse(growthData.next_reset_at) - 86400000)
      : undefined;
  const todayKey = serverToday && Number.isFinite(serverToday.getTime())
    ? beijingDayKey(serverToday.getTime())
    : beijingDayKey(nowMs);
  const periodKey = growthDaily ? normalizeDayKey(growthDaily.period_key) : "";
  const claimedAtMs = growthDaily?.claimed_at ? Date.parse(growthDaily.claimed_at) : NaN;
  const claimedAtKey = Number.isFinite(claimedAtMs) ? beijingDayKey(claimedAtMs) : "";
  const extra = taskDaily?.extra && typeof taskDaily.extra === "object" ? taskDaily.extra : undefined;
  const todayDay = Number(extra?.today_day);
  const days = Array.isArray(extra?.check_in_days) ? extra.check_in_days : [];
  const todayRow =
    days.find((row) => row && Number(row.day) === todayDay) ??
    days.find((row) => row && normalizeDayKey(row.date) === todayKey);
  const growthStatus = String(growthDaily?.status ?? "").toLowerCase();
  const taskStatus = String(taskDaily?.status ?? "").toLowerCase();
  const status = String(item.status ?? "").toLowerCase();
  const todayRowStatus = String(todayRow?.status ?? "").toLowerCase();
  const todayReward = Number(extra?.today_reward);
  const reward = Number(
    todayRow?.reward ??
      (Number.isFinite(todayReward) && todayReward > 0 ? todayReward : undefined) ??
      item.reward_amount,
  );
  const hasReward = Number.isFinite(reward) && reward > 0;
  // period_key === todayKey 只表示「这条奖励属于今天」，不能单独判定已领（claimable 也会带今天的 period_key）。
  const claimedTodayByPeriod = growthStatus === "claimed" && periodKey !== "" && periodKey === todayKey;
  const claimedTodayByAt = claimedAtKey !== "" && claimedAtKey === todayKey;
  const claimedTodayByTask = todayRowStatus === "claimed";
  // 服务端给了任一「日期信号」就按日期判；什么日期都没有（老接口 / 极简文档）才退回看顶层 status。
  const hasDateSignal = periodKey !== "" || claimedAtKey !== "" || todayRow !== undefined;
  const claimedToday = hasDateSignal
    ? claimedTodayByPeriod || claimedTodayByAt || claimedTodayByTask
    : status === "claimed";
  if (claimedToday) {
    return {
      userId,
      checkin: {
        supported: true,
        claimedToday: true,
        checkedIn: true,
        claimable: false,
        ...(hasReward ? { reward } : {}),
        message: hasReward ? `今日已签到（+${reward} 智点）` : "今日已签到",
      },
    };
  }
  if (growthStatus === "limit_reached") {
    return {
      userId,
      checkin: {
        supported: true,
        claimedToday: false,
        checkedIn: false,
        claimable: false,
        limitReached: true,
        ...(hasReward ? { reward } : {}),
        message: "本月免费登录奖励已达上限",
      },
    };
  }
  // 可领判定：growth_plan 明确 claimable/available 或今日行未领时可领。
  const claimable =
    growthStatus === "claimable" ||
    growthStatus === "available" ||
    (todayRow !== undefined
      ? todayRowStatus !== "claimed"
      : status === "claimable" || status === "available" || taskStatus === "claimable");
  if (claimable) {
    return {
      userId,
      checkin: {
        supported: true,
        claimedToday: false,
        checkedIn: false,
        claimable: true,
        ...(hasReward ? { reward } : {}),
        message: `今日可签到领取 ${hasReward ? reward : 100} 智点`,
      },
    };
  }
  return {
    userId,
    checkin: {
      supported: true,
      claimedToday: false,
      checkedIn: false,
      claimable: false,
      message: `每日签到状态：${status || "未知"}`,
    },
  };
}

async function fetchLingxiCheckin(sid, { signal } = {}) {
  // /tasks 永远要拉：只有它带 `extra.check_in_days`（七日表、today_day、today_reward），
  // 并行拉取以降低延迟，并透传 AbortSignal。
  const [growthRes, tasksRes] = await Promise.all([
    fetchLingxiJson(lingxiUrl(GROWTH_PLAN_PATH), { sid, timeoutMs: 8000, signal }),
    fetchLingxiJson(lingxiUrl(TASKS_PATH), { sid, timeoutMs: 8000, signal }),
  ]);
  if (growthRes.signedOut) {
    return { ok: false, signedOut: true, error: growthRes.error };
  }
  if (tasksRes.signedOut) {
    return { ok: false, signedOut: true, error: tasksRes.error };
  }
  if (!growthRes.ok && !tasksRes.ok) {
    return { ok: false, signedOut: false, error: growthRes.error || tasksRes.error || "签到状态查询失败" };
  }
  const parsed = parseLingxiCheckin(growthRes.ok ? growthRes.doc : undefined, tasksRes.ok ? tasksRes.doc : undefined);
  if (parsed.userId) cachedUserId = parsed.userId;
  return { ok: true, signedOut: false, ...parsed };
}

export async function lingxiStatus() {
  const desktop = locateDesktop();
  const sid = await readWpsSid();
  const modelList = activeModelSpecs.map((spec) => ({ id: spec.id, name: spec.name }));
  const defaultCheckin = { supported: true, claimedToday: false, checkedIn: false, claimable: false };
  if (sid === "") {
    return { status: "signed-out", error: credentialCache.error || "未找到 wps_sid", models: modelList, checkin: defaultCheckin };
  }
  const [, balRes, checkinRes] = await Promise.all([
    refreshCatalog(sid, false).catch(() => false),
    fetchLingxiJson(lingxiUrl(BALANCE_PATH), { sid, timeoutMs: 8000 }),
    fetchLingxiCheckin(sid),
  ]);
  const updatedModelList = activeModelSpecs.map((spec) => ({ id: spec.id, name: spec.name }));
  if (balRes.signedOut || checkinRes.signedOut) {
    invalidateCredential();
    return {
      status: "signed-out",
      error: "WPS 灵犀登录态已过期，请更新 wps_sid",
      models: updatedModelList,
      checkin: defaultCheckin,
    };
  }
  const checkin = checkinRes.ok
    ? checkinRes.checkin
    : { ...defaultCheckin, message: checkinRes.error || "签到状态查询失败" };
  const userId = checkinRes.ok && checkinRes.userId ? checkinRes.userId : cachedUserId;
  const formattedCredits = balRes.ok
    ? formatLingxiCredits(balRes.doc, { userId: userId || undefined })
    : undefined;
  if (formattedCredits?.status === "ok" && !formattedCredits.creditsUnknown) {
    creditsCache = { at: Date.now(), result: formattedCredits };
  }
  if (!desktop) {
    return {
      status: "signed-out",
      error: "没找到 WPS 灵犀桌面端（需要 app_server_*/service/lingxi.exe）",
      ...(formattedCredits?.credits ? { credits: formattedCredits.credits } : {}),
      models: updatedModelList,
      checkin,
    };
  }
  try {
    const instance = ensureBridge();
    if (!instance) throw new Error("没找到 WPS 灵犀桌面端");
    const login = await instance.login(sid);
    const sessionId = await instance.ensureSession();
    return {
      status: "signed-in",
      account: userId ? `WPS 灵犀 (UID ${userId})` : `WPS 灵犀（${String(login?.auth_mode ?? "wps_sid")}）`,
      sessionId,
      ...(formattedCredits?.credits ? { credits: formattedCredits.credits } : {}),
      models: updatedModelList,
      checkin,
    };
  } catch (error) {
    return {
      status: "signed-out",
      error: safeMessage(error),
      ...(formattedCredits?.credits ? { credits: formattedCredits.credits } : {}),
      models: updatedModelList,
      checkin,
    };
  }
}

export async function lingxiClaimCheckin() {
  const sid = await readWpsSid(true);
  if (sid === "") {
    return { state: "signed-out", message: credentialCache.error || "WPS 灵犀未登录：请粘贴 wps_sid" };
  }
  const [checkinRes, preBalRes] = await Promise.all([
    fetchLingxiCheckin(sid),
    fetchLingxiJson(lingxiUrl(BALANCE_PATH), { sid, timeoutMs: 8000 }),
  ]);
  if (checkinRes.signedOut || preBalRes.signedOut) {
    invalidateCredential();
    return { state: "signed-out", message: "WPS 灵犀登录态已过期，请重新粘贴 wps_sid" };
  }
  if (checkinRes.ok) {
    if (checkinRes.checkin.supported === false) {
      return { state: "unsupported", message: checkinRes.checkin.message || "当前账号暂无每日签到活动" };
    }
    if (checkinRes.checkin.limitReached === true) {
      return { state: "unsupported", message: checkinRes.checkin.message || "本月免费登录奖励已达上限" };
    }
    if (checkinRes.checkin.claimedToday === true || checkinRes.checkin.checkedIn === true) {
      return { state: "already-claimed", message: checkinRes.checkin.message || "今日 WPS 灵犀已签到" };
    }
  }
  const remainBefore = preBalRes.ok ? Number(preBalRes.doc?.data?.total_balance) : NaN;
  const claimRes = await fetchLingxiJson(lingxiUrl(DAILY_CHECKIN_CLAIM_PATH), {
    sid,
    method: "POST",
    timeoutMs: 10_000,
  });
  if (claimRes.signedOut) {
    invalidateCredential();
    return { state: "signed-out", message: "WPS 灵犀登录态已过期，请重新粘贴 wps_sid" };
  }
  if (!claimRes.ok) {
    return { state: "failed", message: claimRes.error || "灵犀签到请求失败" };
  }
  const doc = claimRes.doc;
  const v7 = doc?.v7code;
  if (doc?.result !== "ok" || (v7 !== undefined && v7 !== 0)) {
    const hint = String(doc?.hint || doc?.msg || "").trim();
    if (/已签到|already|重复/iu.test(hint)) {
      return { state: "already-claimed", message: hint || "今日已签到" };
    }
    return { state: "failed", message: hint || "签到失败" };
  }
  invalidateCreditsCache();
  const postBalRes = await fetchLingxiJson(lingxiUrl(BALANCE_PATH), { sid, timeoutMs: 8000 });
  const remainAfter = postBalRes.ok ? Number(postBalRes.doc?.data?.total_balance) : NaN;
  const credited = Number.isFinite(remainBefore) && Number.isFinite(remainAfter)
    ? Math.round((remainAfter - remainBefore) * 100) / 100
    : NaN;
  const reward = Number(doc?.data?.reward_amount);
  const hasReward = Number.isFinite(reward) && reward > 0;
  return {
    state: "claimed",
    ...(Number.isFinite(credited) && credited > 0 ? { credited } : {}),
    ...(hasReward ? { reward } : {}),
    note: Number.isFinite(credited) && credited > 0
      ? `签到成功，+${credited} 智点`
      : hasReward
        ? `签到成功，领取 ${reward} 智点`
        : "WPS 灵犀签到成功",
  };
}

// ── 路由对象 ─────────────────────────────────────────────────────────────────

/** 纯路由规格构造函数：只返回 PoolRoute 与可选 dispose()，绝不内部调用 registerPoolRoute。 */
export function buildLingxiRouteSpec() {
  return {
    key: LINGXI_ROUTE_KEY,
    kind: "lingxi",
    providerId: LINGXI_ROUTE_KEY,
    channelId: LINGXI_ROUTE_KEY,
    displayName: "WPS 灵犀",
    priority: 5,
    voucher: false,
    allowUncuratedModels: true,
    // 一个桥只有一个会话，串行跑；并发交给池层排队。
    maxInflight: 1,
    chatUrl: () => CHAT_URL,
    token: async () => {
      const sid = await readWpsSid();
      if (sid === "") throw new Error("WPS 灵犀未登录：请粘贴 wps_sid");
      return sid;
    },
    fetch: lingxiFetch,
    models,
    hidden: function () {
      return [...externalHidden(LINGXI_ROUTE_KEY)];
    },
    credits,
    invalidateCredits: function () {
      invalidateCreditsCache();
    },
    dispose() {
      closeLingxiBridge();
    },
  };
}

export function lingxiRoute() {
  if (routeRegistered) return routeRegistered;
  const route = buildLingxiRouteSpec();
  const rawRelease = registerPoolRoute(route);
  route._release = () => {
    if (routeRegistered === route) routeRegistered = null;
    route.dispose();
    return rawRelease();
  };
  routeRegistered = route;
  return route;
}

async function preflightLingxiRoute(logger, { configured = true, signal } = {}) {
  const desktop = locateDesktop();
  if (!desktop) {
    logger?.info?.("dsh-pool: 没找到 WPS 灵犀桌面端，跳过 lingxi 路由");
    return false;
  }
  const sid = await readWpsSid(true);
  if (sid === "") {
    if (!configured) return false;
    logger?.info?.("dsh-pool: 灵犀凭据未就绪，路由先注册；粘贴 wps_sid 后可用");
    return !signal?.aborted;
  }
  try {
    void refreshCatalog(sid, true).catch(() => {});
    const instance = ensureBridge();
    await instance.login(sid);
    await instance.ensureSession();
    logger?.info?.("dsh-pool: 灵犀路由已就绪 → " + desktop.exe + "（sidLen=" + sid.length + "）");
  } catch (error) {
    logger?.warn?.("dsh-pool: 灵犀预热失败，路由仍注册", safeMessage(error));
  }
  if (signal?.aborted) {
    closeLingxiBridge();
    return false;
  }
  return true;
}

export async function startLingxiRoute(logger, options = {}) {
  return (await preflightLingxiRoute(logger, options)) ? lingxiRoute() : undefined;
}

async function startLingxiDriverRoute(logger, options = {}) {
  return (await preflightLingxiRoute(logger, options)) ? buildLingxiRouteSpec() : undefined;
}

// ── HTTP 端点 ───────────────────────────────────────────────────────────────

function json(res, doc) {
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(doc));
}

export function applyLingxiRoutes(webCtx, ctx) {
  const disposers = [];
  const logger = ctx?.logger;
  const register = (path, handler) => {
    try {
      const dispose = webCtx.webServer.register({ kind: "exact", path, handler });
      disposers.push(hostDisposer(dispose));
    } catch (error) {
      logger?.warn?.("lingxi: 路由注册失败 " + path, safeMessage(error));
    }
  };

  register(LINGXI_STATUS_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    if ((req.method ?? "GET") !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    let doc;
    try {
      doc = await lingxiStatus();
    } catch (error) {
      doc = { status: "signed-out", error: safeMessage(error) };
    }
    json(res, doc);
  });

  register(LINGXI_CHECKIN_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    const method = req.method ?? "GET";
    if (method === "GET") {
      try {
        const sid = await readWpsSid();
        if (sid === "") {
          json(res, { supported: true, claimable: false, checkedIn: false, message: "未找到 wps_sid" });
          return;
        }
        const checkinRes = await fetchLingxiCheckin(sid);
        if (checkinRes.ok) json(res, checkinRes.checkin);
        else json(res, { supported: true, claimable: false, checkedIn: false, message: checkinRes.error || "签到状态查询失败" });
      } catch (error) {
        json(res, { supported: true, claimable: false, checkedIn: false, message: safeMessage(error) });
      }
      return;
    }
    if (method === "POST") {
      let doc;
      try {
        doc = await lingxiClaimCheckin();
      } catch (error) {
        doc = { state: "failed", message: safeMessage(error) };
      }
      json(res, doc);
      return;
    }
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
  });

  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
  };
}

/** 关闭常驻桥（插件卸载/热重载）。 */
export function closeLingxiBridge() {
  if (!bridge) return;
  bridge.close();
  bridge = null;
  bridgeDesktop = null;
}

export const lingxiDriver = { kind: "lingxi", create: buildLingxiRouteSpec, start: startLingxiDriverRoute };

export default {
  models,
  credits,
  buildLingxiRouteSpec,
  lingxiDriver,
  lingxiRoute,
  startLingxiRoute,
  lingxiStatus,
  lingxiClaimCheckin,
  applyLingxiRoutes,
  readWpsSid,
  refreshLingxiCredential,
  invalidateCreditsCache,
  formatLingxiCredits,
  parseLingxiCheckin,
  parsePlansCatalog,
  normalizeLingxiModelId,
  resolveLingxiEffort,
  flattenMessages,
  lingxiFetch,
  setExternalHidden,
  setPickerHidden,
  closeLingxiBridge,
  LINGXI_ROUTE_KEY,
  LINGXI_STATUS_PATH,
  LINGXI_CHECKIN_PATH,
};

/**
 * 驱动登记：灵犀的路由规格（maxInflight=1、wps_sid 登录态）留在 provider 现算。
 * startLingxiDriverRoute 负责预读 wps_sid / 预热桌面桥，未就绪时返回 undefined。
 * 与装配层懒加载器配合，registerDriver 支持模块重载幂等覆盖。
 */
registerDriver(lingxiDriver);
