import { creditTime } from "../../shared/credit-expiry.js";
import { hostDisposer } from "../../shared/host.js";
/**
 * 小浣熊渠道 —— 驼峰积分池的一条 registerPoolRoute。
 *
 * 商汤小浣熊桌面端（Electron 41）把 hosted 模型挂在小浣熊云网关上，标准
 * OpenAI 兼容形状，Bearer 鉴权：
 *   POST https://xiaohuanxiong.com/api/web/llm/v2/chat/completions
 *   Authorization: Bearer <access_token>
 *
 * 鉴权来源：桌面端本地 auth.json（可用 DSH_XIAOHUANXIONG_AUTH_FILE 覆盖），
 * 只读字段 access_token（JWT，iss=/iam）。**本机只读加载、内存缓存、零落盘、零外传**；
 * 池转发层日志只记 token 长度。当前是 IAM token，无独立 refresh grant：到期靠桌面端
 * 重新登录刷新 auth.json，本 route 短缓存过期后自动重读（不做独立 OAuth 续期）。
 *
 * 并发按裁决 maxConcurrent=2；429/限流交给池层的 quota 熔断 + Retry-After 退避。
 * 模型目录实测 12 项（9 visible + 3 内部 raccoon-* 隐藏），池只接 visible 的 chat 模型。
 */
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { registerPoolRoute } from "../../shared/pool.js";
import { directFetch } from "../../shared/net-rescue.js";
import { loopbackRequest, safeMessage } from "../../shared/http.js";

const XIAOHUANXIONG_ROUTE_KEY = "xiaohuanxiong";
export const XIAOHUANXIONG_STATUS_PATH = "/plugins/dsh-connect/xiaohuanxiong/status";
export const XIAOHUANXIONG_CHECKIN_PATH = "/plugins/dsh-connect/xiaohuanxiong/checkin";
const CHAT_URL = "https://xiaohuanxiong.com/api/web/llm/v2/chat/completions";
const BALANCE_URL = "https://xiaohuanxiong.com/api/web/points/v1/balance";
const BILLS_URL = "https://xiaohuanxiong.com/api/web/points/v2/bills?page=1&page_size=20";
const SETTING_INFO_URL = "https://xiaohuanxiong.com/api/web/office/v3/setting_info";
const TOKEN_CACHE_MS = 60_000;

function authPath() {
  return process.env.DSH_XIAOHUANXIONG_AUTH_FILE?.trim() || join(homedir(), ".office-raccoon", "agent", "config", "auth.json");
}

function nextBeijingMidnightMs(now = Date.now()) {
  const shift = 8 * 60 * 60 * 1000;
  const day = 24 * 60 * 60 * 1000;
  return Math.floor((now + shift) / day) * day + day - shift;
}

// 规范池 ID（命中 CURATED_MODELS 并池）→ 小浣熊实测 200 上游模型 ID。
// 2026-12-16 实测：sn-glm-5-3 返回 400 param model unsupport，已剔除；其余 5 项均 HTTP 200。
const UPSTREAM_MODEL_MAP = {
  "deepseek-v4.1-flash": "sn-deepseek-v4-1-flash-1017",
  "glm-5.3-flash": "sn-glm-5-3-flash",
  "qwen4-max": "sn-qwen4-max",
  "kimi-k3.1-pro": "sn-kimi-k3-1-pro",
  "minimax-m4": "sn-minimax-m4",
};

const MODEL_SPECS = [
  { id: "deepseek-v4.1-flash", tier: 1, contextWindow: 1000000, maxTokens: 100000 },
  { id: "glm-5.3-flash", tier: 1, contextWindow: 1000000, maxTokens: 100000 },
  { id: "qwen4-max", tier: 3, contextWindow: 1000000, maxTokens: 100000 },
  { id: "kimi-k3.1-pro", tier: 3, contextWindow: 1000000, maxTokens: 100000 },
  { id: "minimax-m4", tier: 3, contextWindow: 1000000, maxTokens: 262144 },
];
const COST_HINT = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

const MODELS = MODEL_SPECS.map((spec) => ({
  id: spec.id,
  name: spec.id,
  api: "openai-completions",
  provider: XIAOHUANXIONG_ROUTE_KEY,
  input: ["text"],
  // 设 false 避免宿主因缺少 thinkingLevelMap 校验清空整池模型列表
  reasoning: false,
  // 积分以余额端点展示，不谎报免费：cost 全 0 仅表达「本机不声称单次计费」。
  cost: COST_HINT,
  contextWindow: spec.contextWindow,
  maxTokens: spec.maxTokens,
  weight: spec.tier === 1 ? 3 : spec.tier === 2 ? 2 : 1,
  compat: { maxTokensField: "max_tokens" },
}));

export function mapXiaohuanxiongModel(poolModelId) {
  const key = String(poolModelId ?? "").trim();
  return UPSTREAM_MODEL_MAP[key] ?? key;
}

/** 官方桌面端 package.json 的 clientName，及 getClientRequestInfo().version 的兜底值。 */
const CLIENT_NAME = "raccoon-work";
const CLIENT_VERSION_FALLBACK = "1.3.3";
const CLIENT_PLATFORMS = { win32: "desktop-windows", darwin: "desktop-macos", linux: "desktop-linux" };

/**
 * 官方桌面端 buildClientHeaders() 生成的四个来源/诊断头（仅 ASCII 可见字符、≤100）。
 * 官方注释写明「来源信息只用于诊断，缺失不影响内容检测」；这里只是让出站请求带上与官方
 * 同口径的客户端标识，不伪造设备指纹、不改 User-Agent，也不承诺能避免风控。
 * version 随官方桌面端升级可用 DSH_XIAOHUANXIONG_CLIENT_VERSION 覆盖。
 */
export function xiaohuanxiongClientHeaders(env = process.env, platform = process.platform) {
  const version = String(env?.DSH_XIAOHUANXIONG_CLIENT_VERSION ?? "").trim();
  return {
    "x-client-name": CLIENT_NAME,
    "x-client-platform": CLIENT_PLATFORMS[platform] ?? "desktop-windows",
    "x-client-version": /^[\x21-\x7e]{1,100}$/.test(version) ? version : CLIENT_VERSION_FALLBACK,
    "x-client-page": "background",
  };
}

/**
 * 开窗闸门（双滚动窗口，池层按 route.openWindows 记账，长窗口在注册时从 .pool-route.log 预热）：
 *   1. 短窗：默认 8 次 / 60 秒，规避 200113 短时用量限流（日志实测第 14 次/分触发）。
 *   2. 小时窗：默认 45 次 / 60 分钟，规避 200109 账号临时受限（日志实测 9/9 次均在滚动 60 分钟第 51 次触发）。
 * env 可调（0 = 关闭对应窗口）：
 *   DSH_XIAOHUANXIONG_MAX_OPENS / DSH_XIAOHUANXIONG_OPEN_WINDOW_MS
 *   DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS / DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS
 * 这些是保守的本地上限，不是官方公布的阈值。
 */
function openWindowNumber(raw, fallback) {
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return fallback;
}

export function xiaohuanxiongOpenWindow(env = process.env) {
  const maxOpens = openWindowNumber(env?.DSH_XIAOHUANXIONG_MAX_OPENS, 8);
  const openWindowMs = openWindowNumber(env?.DSH_XIAOHUANXIONG_OPEN_WINDOW_MS, 60_000);
  const hourlyMaxOpens = openWindowNumber(env?.DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS, 45);
  const hourlyWindowMs = openWindowNumber(env?.DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS, 60 * 60_000);
  const openWindows = [];
  if (maxOpens > 0 && openWindowMs > 0) openWindows.push({ maxOpens, windowMs: openWindowMs });
  if (hourlyMaxOpens > 0 && hourlyWindowMs > 0) openWindows.push({ maxOpens: hourlyMaxOpens, windowMs: hourlyWindowMs });
  return { maxOpens, openWindowMs, hourlyMaxOpens, hourlyWindowMs, openWindows };
}

let tokenCache = { value: "", at: 0 };
let routeRegistered = null;
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };
export function setExternalHidden(fn) {
  externalHidden = typeof fn === "function" ? fn : function () { return []; };
}
export function setPickerHidden(fn) {
  pickerHidden = typeof fn === "function" ? fn : function () { return []; };
}

/** 从本地 auth.json 只读加载 access_token；内存缓存、脱敏、零落盘零外传。 */
export async function readAccessToken(force = false) {
  const now = Date.now();
  if (!force && tokenCache.value !== "" && now - tokenCache.at < TOKEN_CACHE_MS) return tokenCache.value;
  try {
    const raw = await readFile(authPath(), "utf8");
    const doc = JSON.parse(raw);
    const token = typeof doc?.access_token === "string" ? doc.access_token.trim() : "";
    if (token !== "") {
      tokenCache = { value: token, at: now };
      return token;
    }
  } catch {
    // 未登录 / 文件被占用：保留旧值供 stale，返回空交给池层判 auth failure。
  }
  return tokenCache.value;
}

async function fetchAuthedJson(url, forceToken = false) {
  const token = await readAccessToken(forceToken);
  if (token === "") {
    return { ok: false, error: "小浣熊未登录或凭据不可读", signedOut: true };
  }
  try {
    const resp = await directFetch(url, {
      headers: { authorization: "Bearer " + token, ...xiaohuanxiongClientHeaders() },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      // 401/403：强制重读 token 一次（桌面端刚刷新后第一撞）。
      if (resp.status === 401 || resp.status === 403) {
        const fresh = await readAccessToken(true);
        if (fresh === "" || fresh === token) {
          return { ok: false, error: "token rejected", signedOut: true };
        }
        const retry = await directFetch(url, {
          headers: { authorization: "Bearer " + fresh, ...xiaohuanxiongClientHeaders() },
          signal: AbortSignal.timeout(8000),
        });
        if (!retry.ok) {
          return {
            ok: false,
            error: "http " + retry.status,
            signedOut: retry.status === 401 || retry.status === 403,
          };
        }
        return { ok: true, doc: await retry.json() };
      }
      return { ok: false, error: "http " + resp.status, signedOut: false };
    }
    return { ok: true, doc: await resp.json() };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), signedOut: false };
  }
}

async function fetchBalanceRaw(forceToken = false) {
  return fetchAuthedJson(BALANCE_URL, forceToken);
}

async function fetchDailyClaimStatus(forceToken = false) {
  const res = await fetchAuthedJson(SETTING_INFO_URL, forceToken);
  if (!res.ok) return res;
  return { ok: true, claim: res.doc?.data?.daily_point_claim };
}

async function fetchEarliestDailyExpiryMs(forceToken = false) {
  const res = await fetchAuthedJson(BILLS_URL, forceToken);
  if (!res.ok) return undefined;
  const items = Array.isArray(res.doc?.data?.items) ? res.doc.data.items : [];
  const now = Date.now();
  let earliest;
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    if (!(Number(item.points) > 0)) continue;
    const ms = creditTime(item.expire_at);
    if (Number.isFinite(ms) && ms > now && (earliest === undefined || ms < earliest)) {
      earliest = ms;
    }
  }
  return earliest;
}

/** 额度展示：只读余额端点与账单过期时间，返回 remain/total；失败回退 unknown，绝不外传 token。 */
export async function credits() {
  const [res, earliestExpiryMs] = await Promise.all([
    fetchBalanceRaw(false),
    fetchEarliestDailyExpiryMs(false),
  ]);
  if (!res.ok) {
    return {
      status: res.signedOut ? "unavailable" : "ok",
      credits: { accounts: [] },
      creditsUnknown: true,
      error: res.error,
    };
  }
  return formatBalance(res.doc, earliestExpiryMs);
}

export function formatBalance(doc, earliestExpiryMs) {
  const d = doc?.data;
  const avail = Number(d?.available_points);
  if (d?.available_points == null || d.available_points === "" || !Number.isFinite(avail)) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const total = Number(d?.total_chargeable_points);
  const daily = Number(d?.daily_points);
  const hasDaily = Number.isFinite(daily) && daily > 0 && avail > 0;
  // 小浣熊每日领取的积分有效期为 7 天（expire_at 来自账单接口，如 7 天后 23:59:59），
  // 只有当真实最早到期时间落在今天 24:00 之前时才标成当日 expiring 桶。
  const now = Date.now();
  const actualMs = creditTime(earliestExpiryMs);
  const estimated = !(actualMs > now);
  const resolvedExpiryMs = !estimated ? actualMs : hasDaily ? now + 7 * 86400_000 : undefined;
  const expiresToday = !estimated && resolvedExpiryMs <= nextBeijingMidnightMs();
  const expiring = hasDaily && expiresToday ? Math.min(avail, daily) : 0;
  return {
    status: "ok",
    credits: {
      remain: Math.max(0, avail),
      total: Number.isFinite(total) ? Math.max(avail, total) : avail,
      accounts: [],
      ...(estimated && hasDaily ? { expiryEstimated: true } : {}),
      ...(resolvedExpiryMs !== undefined ? { endTime: resolvedExpiryMs, expiry: resolvedExpiryMs } : {}),
      expiring,
      ...(expiring > 0 ? { expiringAt: new Date(resolvedExpiryMs).toISOString() } : {}),
    },
    dailyPoints: d?.daily_points,
    rewardPoints: d?.reward_points,
  };
}

function models() {
  return MODELS;
}

async function xiaohuanxiongFetch(target, init = {}) {
  let token = await readAccessToken();
  if (token === "") {
    return new Response(JSON.stringify({
      error: { kind: "session_dead", message: "小浣熊未登录或凭据不可读，请在桌面端登录后重试" },
    }), { status: 401, headers: { "content-type": "application/json" } });
  }
  let bodyText = typeof init.body === "string" ? init.body : "";
  if (bodyText !== "") {
    try {
      const doc = JSON.parse(bodyText);
      if (doc && typeof doc === "object" && !Array.isArray(doc)) {
        doc.model = mapXiaohuanxiongModel(doc.model);
        delete doc.reasoning_effort;
        bodyText = JSON.stringify(doc);
      }
    } catch {
      // 非 JSON 原样透传
    }
  }
  const sendWith = async (tok) => {
    const headers = new Headers(init.headers ?? {});
    headers.set("content-type", "application/json");
    headers.set("authorization", "Bearer " + tok);
    for (const [name, value] of Object.entries(xiaohuanxiongClientHeaders())) headers.set(name, value);
    return directFetch(target, { ...init, headers, body: bodyText });
  };
  let resp = await sendWith(token);
  if (resp.status === 401 || resp.status === 403) {
    const fresh = await readAccessToken(true);
    if (fresh !== "" && fresh !== token) {
      resp = await sendWith(fresh);
    }
    if (resp.status === 401 || resp.status === 403) {
      return new Response(JSON.stringify({
        error: { kind: "session_dead", message: "小浣熊登录态已过期，请打开小浣熊桌面端重新登录" },
      }), { status: 401, headers: { "content-type": "application/json" } });
    }
  }
  return resp;
}

/** 返回（并缓存）池路由对象。token() 短缓存跟随桌面端刷新，脱敏由池层日志保证。 */
export function xiaohuanxiongRoute() {
  if (routeRegistered) return routeRegistered;
  const route = {
    key: XIAOHUANXIONG_ROUTE_KEY,
    kind: "xiaohuanxiong",
    providerId: XIAOHUANXIONG_ROUTE_KEY,
    channelId: XIAOHUANXIONG_ROUTE_KEY,
    displayName: "小浣熊",
    priority: 5,
    voucher: false,
    // 裁决：maxConcurrent=2；429/限流交给池层 quota 熔断 + Retry-After 退避。
    maxInflight: 2,
    // 事前开窗闸门：默认 8 次 / 60 秒，env 可调，0 = 关。
    ...xiaohuanxiongOpenWindow(),
    chatUrl: () => CHAT_URL,
    token: async () => {
      const token = await readAccessToken();
      if (token === "") throw new Error("小浣熊未登录或凭据不可读，请在桌面端登录后重试");
      return token;
    },
    fetch: xiaohuanxiongFetch,
    models,
    hidden: function () {
      return [...externalHidden(XIAOHUANXIONG_ROUTE_KEY)];
    },
    credits,
    invalidateCredits: function () {
      // 不在每次成功对话后清 tokenCache；仅在 401/403 时由 readAccessToken(true) 强制重读
    },
  };
  const rawRelease = registerPoolRoute(route);
  route._release = () => {
    if (routeRegistered === route) routeRegistered = null;
    return rawRelease();
  };
  routeRegistered = route;
  return route;
}

export async function startXiaohuanxiongRoute(logger, { configured = true } = {}) {
  try {
    const token = await readAccessToken(true);
    if (token === "") {
      if (!configured) return;
      logger?.info?.("dsh-pool: 小浣熊凭据未就绪，路由先注册；请在桌面端登录后使用");
    } else {
      logger?.info?.("dsh-pool: 小浣熊路由已就绪 → xiaohuanxiong.com（tokenLen=" + token.length + "）");
    }
  } catch (error) {
    logger?.warn?.("dsh-pool: 小浣熊凭据预热失败", error);
  }
  return xiaohuanxiongRoute();
}

export async function xiaohuanxiongStatus() {
  const [bal, claimRes, earliestExpiryMs] = await Promise.all([
    fetchBalanceRaw(false),
    fetchDailyClaimStatus(false),
    fetchEarliestDailyExpiryMs(false),
  ]);
  if (!bal.ok) {
    return {
      status: "signed-out",
      error: bal.error || "小浣熊未登录或凭据已过期",
    };
  }
  const formatted = formatBalance(bal.doc, earliestExpiryMs);
  const ownerId = bal.doc?.data?.owner_id;
  const claim = claimRes.ok ? claimRes.claim : undefined;
  let checkin;
  if (claim && claim.enabled === true && claim.status === "claimable") {
    const pts = Number(claim.points);
    checkin = {
      supported: true,
      claimedToday: false,
      checkedIn: false,
      claimable: true,
      ...(Number.isFinite(pts) && pts > 0 ? { reward: pts } : {}),
      message: `今日 ${Number.isFinite(pts) && pts > 0 ? pts : 300} 积分待领取（需在桌面端过安全验证）`,
    };
  } else if (claim && claim.enabled === true) {
    const pts = Number(claim.points);
    checkin = {
      supported: true,
      claimedToday: true,
      checkedIn: true,
      claimable: false,
      ...(Number.isFinite(pts) && pts > 0 ? { reward: pts } : {}),
      message: "今日积分已领取",
    };
  } else if (claim && claim.enabled === false) {
    checkin = {
      supported: false,
      claimedToday: false,
      checkedIn: false,
      claimable: false,
      message: "当前账号未开放每日积分领取",
    };
  } else {
    checkin = {
      supported: true,
      claimedToday: false,
      checkedIn: false,
      claimable: false,
      message: "每日积分状态查询失败",
    };
  }
  return {
    status: "signed-in",
    account: ownerId ? `UID ${ownerId}` : "商汤小浣熊",
    credits: formatted.credits,
    models: MODELS.map((m) => ({ id: m.id, name: m.name })),
    checkin,
  };
}

export async function xiaohuanxiongClaimCheckin() {
  const res = await fetchDailyClaimStatus(true);
  if (!res.ok) {
    return {
      state: res.signedOut ? "signed-out" : "failed",
      message: res.error || "小浣熊未登录，请打开桌面端重新登录",
    };
  }
  const claim = res.claim;
  if (claim?.enabled === false) {
    return { state: "unsupported", message: "当前账号未开放每日积分领取" };
  }
  if (claim?.enabled === true && claim?.status === "claimable") {
    const pts = Number(claim.points);
    return {
      state: "manual-required",
      message: `小浣熊今日 ${Number.isFinite(pts) && pts > 0 ? pts : 300} 积分需过阿里云安全验证，请打开商汤小浣熊桌面端点击左下角「领取积分」`,
    };
  }
  if (claim?.enabled === true) {
    return { state: "already-claimed", message: "今日小浣熊积分已领取" };
  }
  return { state: "failed", message: "未能读取小浣熊每日积分领取状态" };
}

export function applyXiaohuanxiongRoutes(webCtx, ctx) {
  const disposers = [];
  const logger = ctx && ctx.logger ? ctx.logger : console;
  function register(path, handler) {
    try {
      const dispose = webCtx.webServer.register({ kind: "exact", path, handler });
      disposers.push(hostDisposer(dispose));
    } catch (error) {
      logger?.warn?.("xiaohuanxiong: 路由注册失败 " + path, safeMessage(error));
    }
  }
  register(XIAOHUANXIONG_STATUS_PATH, async (req, res) => {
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
      doc = await xiaohuanxiongStatus();
    } catch (error) {
      doc = { status: "signed-out", error: safeMessage(error) };
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(doc));
  });
  register(XIAOHUANXIONG_CHECKIN_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    const method = String(req.method || "").toUpperCase();
    if (method === "GET") {
      try {
        const statusDoc = await xiaohuanxiongStatus();
        const checkin = statusDoc.checkin ?? { supported: true, claimable: false, checkedIn: false };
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
        const result = await xiaohuanxiongClaimCheckin();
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

export default {
  xiaohuanxiongRoute,
  startXiaohuanxiongRoute,
  readAccessToken,
  models,
  credits,
  xiaohuanxiongStatus,
  xiaohuanxiongClaimCheckin,
  applyXiaohuanxiongRoutes,
  setExternalHidden,
  setPickerHidden,
  XIAOHUANXIONG_STATUS_PATH,
  XIAOHUANXIONG_CHECKIN_PATH,
  XIAOHUANXIONG_ROUTE_KEY,
};
