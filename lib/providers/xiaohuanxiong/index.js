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
 * 调用节拍（2026-12-23 安全化）：串行（maxInflight=1）+ 最小请求间隔 + 双滚动窗口
 *   + 账号级受限（200109）跨热重载/重启持久保留 + 余额/状态缓存去重。
 * 2026-12-23 18:04–18:08 本地实测：8 次/分上限内连续 31 次背靠背调用后收到 200109
 * 「检测到异常调用行为，当前账号已被临时限制使用」；随后每次热重载清空内存熔断，
 * 又去探测受限账号并再次撞墙。这些阈值是保守的本地上限，不是官方公布的数值。
 * 模型目录实测 12 项（9 visible + 3 内部 raccoon-* 隐藏），池只接 visible 的 chat 模型。
 */
import { serveVerification } from "./verification.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { accountRestrictedLeftMs, registerPoolRoute } from "../../shared/pool.js";
import { registerDriver } from "../../drivers/registry.js";
import { directFetch } from "../../shared/net-rescue.js";
import { loopbackRequest, safeMessage, readJsonBody } from "../../shared/http.js";

const XIAOHUANXIONG_ROUTE_KEY = "xiaohuanxiong";
export const XIAOHUANXIONG_STATUS_PATH = "/plugins/dsh-connect/xiaohuanxiong/status";
export const XIAOHUANXIONG_CHECKIN_PATH = "/plugins/dsh-connect/xiaohuanxiong/checkin";
const DEFAULT_XIAOHUANXIONG_ORIGIN = "https://xiaohuanxiong.com";
function xiaohuanxiongOrigin() {
  const override = process.env.DSH_XIAOHUANXIONG_ORIGIN?.trim();
  if (override && /^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(override)) {
    try {
      const parsed = new URL(override);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return override.replace(/\/+$/, "");
      }
    } catch { /* ignore invalid override */ }
  }
  return DEFAULT_XIAOHUANXIONG_ORIGIN;
}
function xiaohuanxiongUrl(path) {
  return xiaohuanxiongOrigin() + path;
}
const CHAT_PATH = "/api/web/llm/v2/chat/completions";
const BALANCE_PATH = "/api/web/points/v1/balance";
const INCOME_BILLS_PATH = "/api/web/points/v2/bills?type=income&page_size=100&page=";
const SETTING_INFO_PATH = "/api/web/office/v3/setting_info";
const TOKEN_CACHE_MS = 60_000;
/** 余额 / 状态面板读取的本地缓存时长：面板轮询比池层刷新快得多，不能每次都打上游。 */
const STATUS_CACHE_MS = 60_000;

export function desktopAvailable() { return existsSync(authPath()); }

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

/** 官方桌面端 package.json 的 clientName，及 getClientRequestInfo().version 的兜底值（2026-12-23 安装的桌面端为 1.3.6）。 */
const CLIENT_NAME = "raccoon-work";
const CLIENT_VERSION_FALLBACK = "1.3.6";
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
 * 开窗闸门（三档滚动窗口，池层按 route.openWindows 记账，长窗口在注册时从 .pool-route.log 预热）：
 *   0. 最小间隔：默认 12 秒 / 次（{maxOpens:1, windowMs:12_000}），把突发摊平成平稳节拍。
 *   1. 短窗：默认 4 次 / 60 秒（旧值 8 次）。12-21/12-22 按 8 次/分 + 45 次/时虽未受限，
 *      12-23 却在上限内以约 7 次/分持续 4 分多钟就触发了 200109——单纯的小时总量不够，
 *      短时间连续消耗同样危险，所以短窗再减半、并加最小间隔。
 *   2. 小时窗：默认 20 次 / 60 分钟（旧值 45 次），留出比旧值更大的余量。
 * 三者任一打满，池层都会跳过该路由（route-skip open-window-full）走别的渠道，不会排队打上游。
 * env 可调（0 = 关闭对应窗口）：
 *   DSH_XIAOHUANXIONG_MIN_INTERVAL_MS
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
  const minIntervalMs = openWindowNumber(env?.DSH_XIAOHUANXIONG_MIN_INTERVAL_MS, 12_000);
  const maxOpens = openWindowNumber(env?.DSH_XIAOHUANXIONG_MAX_OPENS, 4);
  const openWindowMs = openWindowNumber(env?.DSH_XIAOHUANXIONG_OPEN_WINDOW_MS, 60_000);
  const hourlyMaxOpens = openWindowNumber(env?.DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS, 20);
  const hourlyWindowMs = openWindowNumber(env?.DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS, 60 * 60_000);
  const openWindows = [];
  if (minIntervalMs > 0) openWindows.push({ maxOpens: 1, windowMs: minIntervalMs });
  if (maxOpens > 0 && openWindowMs > 0) openWindows.push({ maxOpens, windowMs: openWindowMs });
  if (hourlyMaxOpens > 0 && hourlyWindowMs > 0) openWindows.push({ maxOpens: hourlyMaxOpens, windowMs: hourlyWindowMs });
  return { minIntervalMs, maxOpens, openWindowMs, hourlyMaxOpens, hourlyWindowMs, openWindows };
}

let tokenCache = { value: "", at: 0 };
let routeRegistered = null;
// 余额与状态的两个本地缓存槽：{ value, at }；单飞 Promise 保证并发调用只发一轮上游请求。
let creditsCache = null;
let creditsInFlight = null;
let statusCache = null;
let statusInFlight = null;
let pendingClaim = null;
let prepareFlight = null;
let submitFlight = null;
let generation = 0;
let claimEpoch = 0;

function invalidateBalance() {
  generation++;
  creditsCache = creditsInFlight = statusCache = statusInFlight = null;
}

function clearPending() {
  clearTimeout(pendingClaim?.timer);
  pendingClaim = null;
}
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
  let token = "";
  try {
    const raw = await readFile(authPath(), "utf8");
    const doc = JSON.parse(raw);
    token = typeof doc?.access_token === "string" ? doc.access_token.trim() : "";
  } catch { /* 退出登录或配置不可读时不可复用旧账号。 */ }
  if (tokenCache.at && tokenCache.value !== token) {
    claimEpoch++;
    invalidateBalance();
    clearPending();
  }
  tokenCache = { value: token, at: now };
  return tokenCache.value;
}

async function fetchAuthedJson(url, forceToken = false) {
  if (accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY) > 0) {
    // 账号被临时限制期间，余额/账单/签到等辅助读取也不发：它们同样到达上游、同样带账号标识。
    return { ok: false, error: "小浣熊账号暂时受限，本地暂停中，期间不请求上游", signedOut: false, restricted: true };
  }
  const token = await readAccessToken(forceToken);
  if (token === "") {
    return { ok: false, error: "小浣熊未登录或凭据不可读", signedOut: true };
  }
  try {
    const resp = await directFetch(url, {
      redirect: "manual", headers: { authorization: "Bearer " + token, ...xiaohuanxiongClientHeaders() },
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
          redirect: "manual", headers: { authorization: "Bearer " + fresh, ...xiaohuanxiongClientHeaders() },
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
  return fetchAuthedJson(xiaohuanxiongUrl(BALANCE_PATH), forceToken);
}

async function fetchDailyClaimStatus(forceToken = false) {
  const res = await fetchAuthedJson(xiaohuanxiongUrl(SETTING_INFO_PATH), forceToken);
  if (!res.ok) return res;
  if (res.doc?.code !== undefined && res.doc.code !== 0) return { ok: false, error: "小浣熊领取状态查询失败" };
  return { ok: true, claim: res.doc?.data?.daily_point_claim };
}

async function fetchIncomeBills(forceToken = false) {
  const items = [];
  const maxPages = 5;
  for (let page = 1; page <= maxPages; page += 1) {
    const res = await fetchAuthedJson(xiaohuanxiongUrl(INCOME_BILLS_PATH + page), forceToken && page === 1);
    if (!res.ok) return page === 1 ? { ok: false, items: [] } : { ok: true, items };
    const pageItems = Array.isArray(res.doc?.data?.items) ? res.doc.data.items : [];
    items.push(...pageItems);
    if (res.doc?.data?.has_more !== true || pageItems.length === 0) break;
  }
  return { ok: true, items };
}

/** 解析小浣熊收入包到期时间戳：优先 expire_at，否则从 subtitle「有效期 N 天/月/年」基于发放时间推算。 */
export function parseGrantExpiryMs(item) {
  if (!item || typeof item !== "object") return undefined;
  const direct = creditTime(item.expire_at);
  if (Number.isFinite(direct)) return direct;
  const sub = typeof item.subtitle === "string" ? item.subtitle : "";
  const m = /有效期\s*(\d+)\s*(天|日|个?月|年)/u.exec(sub);
  if (!m) return undefined;
  const amount = Number(m[1]);
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const baseMs = creditTime(item.grant_at ?? item.created_at);
  if (!Number.isFinite(baseMs)) return undefined;
  const unit = m[2];
  if (unit === "年") {
    const d = new Date(baseMs);
    d.setUTCFullYear(d.getUTCFullYear() + amount);
    return d.getTime();
  }
  if (unit === "月" || unit === "个月") {
    const d = new Date(baseMs);
    d.setUTCMonth(d.getUTCMonth() + amount);
    return d.getTime();
  }
  return baseMs + amount * 86400_000;
}

/**
 * 额度展示：只读余额端点与账单过期时间，返回 remain/total；失败回退 unknown，绝不外传 token。
 * 结果本地缓存 STATUS_CACHE_MS 并做单飞去重：池面板、对话成功后的采样可能同时触发多次读取，
 * 以前每次调用都是 2 个上游请求且无缓存；受限期间直接回缓存副本或占位，不再请求上游。
 * 对话成功后池层会先调路由的 invalidateCredits()（清掉本缓存）再按需强刷，所以花掉积分后
 * 的余额刷新仍会真正打上游。
 */
function freshCache(cache, now = Date.now()) {
  return cache && now >= cache.at && now < nextBeijingMidnightMs(cache.at)
    && now - cache.at < (cache.ttlMs ?? STATUS_CACHE_MS);
}

// 余额和状态共用同一次余额、账单请求。账号标识仅用于状态面板。
async function balanceSnapshot(force = false) {
  await readAccessToken(true);
  const midnight = nextBeijingMidnightMs();
  if (!force && freshCache(creditsCache)) return creditsCache;
  if (accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY) > 0) {
    if (creditsCache && nextBeijingMidnightMs(creditsCache.at) === midnight) return creditsCache;
    return { value: {
      status: "ok", credits: { accounts: [] }, creditsUnknown: true, restricted: true,
      error: "小浣熊账号暂时受限，本地暂停中，期间不请求上游",
    } };
  }
  if (creditsInFlight?.midnight === midnight) return creditsInFlight.job;
  const epoch = generation;
  const session = claimEpoch;
  const job = (async () => {
    const [res, incomeRes] = await Promise.all([fetchBalanceRaw(), fetchIncomeBills()]);
    const value = res.ok ? formatBalance(res.doc, incomeRes.ok ? { items: incomeRes.items } : undefined) : {
      status: res.signedOut ? "unavailable" : "ok",
      credits: { accounts: [] }, creditsUnknown: true, error: res.error,
    };
    await readAccessToken(true);
    if (session !== claimEpoch || midnight !== nextBeijingMidnightMs()) return { value: { obsolete: true } };
    const snapshot = {
      value, ownerId: res.doc?.data?.owner_id, signedOut: res.signedOut,
      at: Date.now(), ttlMs: value.creditsUnknown ? 10_000 : STATUS_CACHE_MS,
    };
    if (epoch === generation) creditsCache = snapshot;
    return snapshot;
  })();
  creditsInFlight = { job, midnight };
  try { return await job; }
  finally { if (creditsInFlight?.job === job) creditsInFlight = null; }
}

export async function credits(signal, options = {}) {
  return { ...(await balanceSnapshot(options?.force === true)).value };
}

export function formatBalance(doc, billsOrExpiry, now = Date.now()) {
  const d = doc?.data;
  const avail = Number(d?.available_points);
  if (d?.available_points == null || d.available_points === "" || !Number.isFinite(avail)) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const round2 = (v) => Math.round(v * 100) / 100;
  const safeAvail = Math.max(0, avail);
  const rawTotal = Number(d?.total_chargeable_points);
  const daily = Number(d?.daily_points);
  const reward = Number(d?.reward_points);
  const monthly = Number(d?.monthly_points);
  const topup = Number(d?.topup_points);
  const hasDaily = Number.isFinite(daily) && daily > 0 && safeAvail > 0;
  const billItems = Array.isArray(billsOrExpiry)
    ? billsOrExpiry
    : (billsOrExpiry && typeof billsOrExpiry === "object" && Array.isArray(billsOrExpiry.items) ? billsOrExpiry.items : undefined);

  if (billItems !== undefined) {
    const bucketOf = (item) => {
      const bt = String(item?.biz_type ?? "").toLowerCase();
      if (bt === "daily_grant") return "daily";
      if (bt === "reward_grant") return "reward";
      if (bt === "monthly_grant") return "monthly";
      if (bt.includes("topup")) return "topup";
      return "other";
    };
    const buckets = { daily: [], reward: [], monthly: [], topup: [], other: [] };
    for (const item of billItems) {
      if (!item || typeof item !== "object") continue;
      const pts = Number(item.points);
      if (!Number.isFinite(pts) || pts <= 0) continue;
      const endTimeMs = parseGrantExpiryMs(item);
      if (endTimeMs !== undefined && endTimeMs <= now) continue;
      const grantMs = creditTime(item.grant_at ?? item.created_at) ?? 0;
      const name = typeof item.event_name === "string" && item.event_name.trim() !== ""
        ? item.event_name.trim()
        : (bucketOf(item) === "daily" ? "每日积分" : bucketOf(item) === "reward" ? "奖励积分" : "积分包");
      buckets[bucketOf(item)].push({
        packageName: name,
        size: round2(pts),
        remain: 0,
        grantMs,
        ...(endTimeMs !== undefined ? { endTimeMs } : {}),
      });
    }
    const allocateFifo = (list, balanceRaw) => {
      // 最早过期的先消耗 → 剩余额度留在最晚到期（同到期日取最新发放）的包里
      list.sort((a, b) => (a.endTimeMs ?? Infinity) - (b.endTimeMs ?? Infinity) || a.grantMs - b.grantMs);
      let left = Number.isFinite(balanceRaw) && balanceRaw > 0 ? balanceRaw : 0;
      for (let i = list.length - 1; i >= 0 && left > 0; i -= 1) {
        const take = Math.min(left, list[i].size);
        list[i].remain = round2(take);
        left = round2(left - take);
      }
      return left;
    };
    allocateFifo(buckets.daily, daily);
    allocateFifo(buckets.reward, reward);
    allocateFifo(buckets.monthly, monthly);
    allocateFifo(buckets.topup, topup);
    const allocatedSoFar = [...buckets.daily, ...buckets.reward, ...buckets.monthly, ...buckets.topup]
      .reduce((s, a) => s + a.remain, 0);
    const otherRemain = Math.max(0, round2(safeAvail - allocatedSoFar));
    const otherLeft = allocateFifo(buckets.other, otherRemain);

    const accounts = [...buckets.daily, ...buckets.reward, ...buckets.monthly, ...buckets.topup, ...buckets.other]
      .map(({ grantMs: _g, ...rest }) => rest);
    if (otherLeft > 0) {
      accounts.push({ packageName: "其他可用积分", remain: round2(otherLeft), size: round2(otherLeft) });
    }
    const activeGrantsSum = round2(accounts.reduce((s, a) => s + a.size, 0));
    const total = accounts.length > 0
      ? Math.max(safeAvail, activeGrantsSum)
      : (Number.isFinite(rawTotal) ? Math.max(safeAvail, rawTotal) : safeAvail);

    const midnightMs = nextBeijingMidnightMs(now);
    let earliestActiveMs;
    let expiring = 0;
    let minTodayMs;
    for (const acc of accounts) {
      if (!(acc.remain > 0) || acc.endTimeMs === undefined || acc.endTimeMs <= now) continue;
      if (earliestActiveMs === undefined || acc.endTimeMs < earliestActiveMs) earliestActiveMs = acc.endTimeMs;
      if (acc.endTimeMs <= midnightMs) {
        expiring = round2(expiring + acc.remain);
        if (minTodayMs === undefined || acc.endTimeMs < minTodayMs) minTodayMs = acc.endTimeMs;
      }
    }
    return {
      status: "ok",
      credits: {
        remain: safeAvail,
        total,
        accounts,
        ...(earliestActiveMs !== undefined ? { endTime: earliestActiveMs, expiry: earliestActiveMs } : {}),
        expiring,
        ...(expiring > 0 && minTodayMs !== undefined ? { expiringAt: new Date(minTodayMs).toISOString() } : {}),
      },
      dailyPoints: d?.daily_points,
      rewardPoints: d?.reward_points,
    };
  }

  // 兼容旧签名：formatBalance(doc) 或 formatBalance(doc, earliestExpiryMs)
  const actualMs = creditTime(billsOrExpiry);
  const estimated = !(actualMs > now);
  const resolvedExpiryMs = !estimated ? actualMs : hasDaily ? now + 7 * 86400_000 : undefined;
  const expiresToday = !estimated && resolvedExpiryMs <= nextBeijingMidnightMs(now);
  const expiring = hasDaily && expiresToday ? Math.min(safeAvail, daily) : 0;
  return {
    status: "ok",
    credits: {
      remain: safeAvail,
      total: Number.isFinite(rawTotal) ? Math.max(safeAvail, rawTotal) : safeAvail,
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
  const leftMs = accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY);
  if (leftMs > 0) {
    // 纵深防御：即使有调用绕过了池层的选路/占窗，受限期间也不向小浣熊发任何对话请求。
    // 返回带 200109 业务码的 429，池层按 account-restricted 识别，保持暂停不重置时长。
    return new Response(JSON.stringify({
      error: {
        code: 200109,
        type: "rate_limit_error",
        message: `小浣熊账号暂时受限，本地暂停中（约 ${Math.ceil(leftMs / 60000)} 分钟后允许重试）`,
      },
    }), { status: 429, headers: { "content-type": "application/json" } });
  }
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
    return directFetch(target, { ...init, headers, body: bodyText, redirect: "manual" });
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

/** 纯路由规格构造函数：只返回 PoolRoute 与可选 dispose()，绝不内部调用 registerPoolRoute。 */
export function buildXiaohuanxiongRouteSpec() {
  let disposed = false;
  return {
    key: XIAOHUANXIONG_ROUTE_KEY,
    kind: "xiaohuanxiong",
    providerId: XIAOHUANXIONG_ROUTE_KEY,
    channelId: XIAOHUANXIONG_ROUTE_KEY,
    displayName: "小浣熊",
    priority: 5,
    voucher: false,
    // 账号级受限（200109）需要跨热重载/重启保留，池层只对带此标记的路由读写 .pool-account-holds.json。
    persistAccountRestriction: true,
    // 2026-12-23：并发从 2 收紧到 1（一次只发一条对话，响应头返回后才放下一轮）；429/限流仍交给池层熔断。
    maxInflight: 1,
    // 2026-12-24：实测响应头 4.9–9.4 秒且起伏大，偶发一次超过池层 20 秒就被记成 transport
    // 熔断 60 秒（日志 03:09:05.775Z header-timeout 44660ms）。单条路由时给 90 秒；
    // 有备选时池层仍按 20 秒快速切换，不会让用户等 90 秒。
    headerTimeoutMs: 90_000,
    // 事前开窗闸门：最小间隔 12 秒 + 4 次/分 + 20 次/时，env 可调，0 = 关。
    ...xiaohuanxiongOpenWindow(),
    chatUrl: () => xiaohuanxiongUrl(CHAT_PATH),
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
    invalidateCredits: invalidateBalance,
    // 后台和面板聚焦只读 setting_info，不接收验证参数，也不请求领取。
    claimCheckin: (isStillEnabled = () => true) => beginClaim(false, () => !disposed && isStillEnabled()),
    dispose() {
      disposed = true;
      claimEpoch++;
      clearPending();
      invalidateBalance();
      tokenCache = { value: "", at: 0 };
    },
  };
}

/** 返回（并缓存）池路由对象（兼容包装）。token() 短缓存跟随桌面端刷新，脱敏由池层日志保证。 */
export function xiaohuanxiongRoute() {
  if (routeRegistered) return routeRegistered;
  const route = buildXiaohuanxiongRouteSpec();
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

async function preflightXiaohuanxiongRoute(logger, { configured = true, signal } = {}) {
  try {
    const token = await readAccessToken(true);
    if (token === "") {
      if (!configured) return false;
      logger?.info?.("dsh-pool: 小浣熊凭据未就绪，路由先注册；请在桌面端登录后使用");
    } else {
      logger?.info?.("dsh-pool: 小浣熊路由已就绪 → xiaohuanxiong.com（tokenLen=" + token.length + "）");
    }
  } catch (error) {
    logger?.warn?.("dsh-pool: 小浣熊凭据预热失败", error);
  }
  return !signal?.aborted;
}

export async function startXiaohuanxiongRoute(logger, options = {}) {
  return (await preflightXiaohuanxiongRoute(logger, options)) ? xiaohuanxiongRoute() : undefined;
}

async function startXiaohuanxiongDriverRoute(logger, options = {}) {
  return (await preflightXiaohuanxiongRoute(logger, options)) ? buildXiaohuanxiongRouteSpec() : undefined;
}

/**
 * 面板 / 签到端点读的状态文档。以前每次调用都并发 3 个上游请求（余额 + 账单 + setting_info），
 * 而面板刷新、签到探测可能反复触发；这里加 60 秒缓存 + 单飞，受限期间不发上游：
 * 有上一次成功结果就回它，没有则回 signed-out 之外的「暂时受限」占位（不谎报未登录）。
 */
async function loadXiaohuanxiongStatus(force) {
  const [bal, claimRes] = await Promise.all([balanceSnapshot(force), fetchDailyClaimStatus()]);
  if (bal.signedOut || claimRes.signedOut) {
    return { status: "signed-out", error: "小浣熊未登录或凭据已过期" };
  }
  if (bal.value.creditsUnknown && !claimRes.ok) {
    return { status: "unavailable", error: bal.value.error || "小浣熊暂时无法连接" };
  }
  const { value: formatted, ownerId } = bal;
  const claim = claimRes.ok ? claimRes.claim : undefined;
  const claimStatus = String(claim?.status ?? "").trim().toLowerCase();
  const isClaimedStatus = claimedToday(claim);
  let checkin;
  if (claim && claim.enabled === true && claimStatus === "claimable") {
    const pts = Number(claim.points);
    checkin = {
      supported: true,
      claimedToday: false,
      checkedIn: false,
      claimable: true,
      ...(Number.isFinite(pts) && pts > 0 ? { reward: pts } : {}),
      message: `今日${Number.isFinite(pts) && pts > 0 ? " " + pts + " " : ""}积分待领取，请完成小浣熊安全验证`,
    };
  } else if (claim && claim.enabled === true && isClaimedStatus) {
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
  } else if (claim && claim.enabled === true) {
    checkin = {
      supported: true,
      claimedToday: false,
      checkedIn: false,
      claimable: false,
      message: `每日积分状态未知：${claimStatus || "空"}`,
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
    ...(formatted.creditsUnknown ? { creditsUnknown: true, creditsError: formatted.error } : {}),
    models: MODELS.map((m) => ({ id: m.id, name: m.name })),
    checkin,
  };
}

export async function xiaohuanxiongStatus(options = {}) {
  const force = options?.force === true;
  await readAccessToken(true);
  const epoch = generation;
  const midnight = nextBeijingMidnightMs();
  if (!force && freshCache(statusCache)) return { ...statusCache.value };
  if (statusInFlight?.midnight === midnight) return { ...(await statusInFlight.job) };
  const job = (async () => {
    const leftMs = accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY);
    if (leftMs > 0) {
      // 受限期间不回写新 at：解限后的第一次读取立刻重新拉取。
      if (statusCache && nextBeijingMidnightMs(statusCache.at) === midnight) return { ...statusCache.value };
      return {
        status: "signed-in",
        account: "商汤小浣熊",
        credits: { accounts: [] },
        creditsUnknown: true,
        restricted: true,
        restrictedForMs: leftMs,
        models: MODELS.map((m) => ({ id: m.id, name: m.name })),
        checkin: {
          supported: true,
          claimedToday: false,
          checkedIn: false,
          claimable: false,
          message: "小浣熊账号暂时受限，本地暂停中，期间不请求上游",
        },
        message: "小浣熊账号暂时受限，本地暂停中，期间不请求上游",
      };
    }
    const value = await loadXiaohuanxiongStatus(force);
    await readAccessToken(true);
    if (epoch !== generation || midnight !== nextBeijingMidnightMs()) {
      return { status: "unavailable", error: "小浣熊状态已更新，请重新查询" };
    }
    // 未登录/出错的结果只短暂缓存，避免凭据刚恢复时面板长时间停留在 signed-out。
    statusCache = { value, at: Date.now(), ttlMs: value.status === "signed-in" && !value.creditsUnknown ? STATUS_CACHE_MS : 10_000 };
    return { ...value };
  })();
  statusInFlight = { job, midnight };
  try {
    return await job;
  } finally {
    if (statusInFlight?.job === job) statusInFlight = null;
  }
}

function claimedToday(claim) {
  return claim?.enabled === true && ["claimed", "already_claimed", "already-claimed", "done"]
    .includes(String(claim.status ?? "").trim().toLowerCase());
}

function alreadyClaimed() {
  clearPending();
  invalidateBalance();
  return { state: "already-claimed", message: "今日小浣熊积分已领取" };
}

const FAILED = { state: "failed", message: "小浣熊未确认到账，请稍后刷新" };
const SIGNED_OUT = { state: "signed-out", message: "小浣熊登录态已变更，请重新登录后再试" };
const RESTRICTED = { state: "failed", message: "小浣熊账号暂时受限，暂停领取" };
const MANUAL = { state: "manual-required", message: "请完成小浣熊安全验证，或在官方客户端领取后返回核对" };
const INACTIVE = { state: "unavailable", message: "签到日期或渠道已变化，请重新核对" };

async function dailyPost(path, body, token) {
  if (accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY) > 0) return { outcome: RESTRICTED };
  try {
    const resp = await directFetch(xiaohuanxiongUrl("/api/web/points/v2/daily-claim" + path), {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(path ? 8000 : 14000),
      headers: { ...xiaohuanxiongClientHeaders(), authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const doc = await resp.json().catch(() => null);
    if (resp.status === 401 || resp.status === 403) return { outcome: SIGNED_OUT };
    if (resp.status === 429) return { outcome: { state: "failed", message: "领取频率受限，请稍后再试" } };
    if (resp.ok && doc?.code === 0) return { data: doc.data };
    switch (Number(doc?.code)) {
      case 1000204: return { outcome: { state: "already-claimed" } };
      case 1000201:
      case 1000202: return { outcome: { ...MANUAL, message: "验证未通过或暂不可用，请重新签到或前往商汤小浣熊领取" } };
      case 1000203: return { outcome: { ...MANUAL, message: "本次验证已过期，请重新点击一键签到" } };
      case 1000205: return { outcome: { state: "failed", message: "小浣熊正在确认到账，请稍后刷新" } };
      default: return {};
    }
  } catch { return {}; } // 写入结果可能未知，绝不直接重放。
}

async function beginClaim(interactive, isStillEnabled = () => true) {
  const midnight = nextBeijingMidnightMs();
  const current = () => isStillEnabled() && midnight === nextBeijingMidnightMs();
  if (!current()) return INACTIVE;
  if (accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY) > 0) return RESTRICTED;
  const token = await readAccessToken(true);
  const epoch = claimEpoch;
  if (!token) return SIGNED_OUT;
  if (!current()) return INACTIVE;
  const res = await fetchDailyClaimStatus();
  if (await readAccessToken(true) !== token || epoch !== claimEpoch) return SIGNED_OUT;
  if (!current()) return INACTIVE;
  if (!res.ok) return res.signedOut ? SIGNED_OUT : FAILED;
  const claim = res.claim;
  if (claim?.enabled === false) return { state: "unsupported", message: "当前账号未开放每日积分领取" };
  if (claimedToday(claim)) {
    if (interactive || pendingClaim || statusCache?.value?.checkin?.checkedIn === false) return alreadyClaimed();
    return { state: "already-claimed", message: "今日小浣熊积分已领取" };
  }
  if (claim?.enabled !== true || String(claim.status).trim().toLowerCase() !== "claimable") {
    return { state: "failed", message: "未能读取小浣熊每日积分领取状态" };
  }
  if (!interactive) {
    const reward = Number(claim.points);
    return Number.isFinite(reward) && reward > 0 ? { ...MANUAL, reward } : MANUAL;
  }
  const result = await dailyPost("/prepare", {}, token);
  if (await readAccessToken(true) !== token || epoch !== claimEpoch) return SIGNED_OUT;
  if (!current()) return INACTIVE;
  if (result.outcome?.state === "already-claimed") return alreadyClaimed();
  if (result.outcome) return result.outcome;
  const data = result.data;
  if (typeof data?.claim_token !== "string" || !data.claim_token || !Number.isFinite(data.points)) {
    return { ...MANUAL, message: "小浣熊验证准备失败，请稍后重试或在官方客户端领取" };
  }
  clearPending();
  const id = randomUUID();
  const now = Date.now();
  const ttl = Math.min(120_000, nextBeijingMidnightMs(now) - now);
  const timer = setTimeout(clearPending, ttl);
  timer.unref?.();
  pendingClaim = { id, timer, epoch, midnight, expires: now + ttl, token, claimToken: data.claim_token };
  // 只有一次性本机引用离开宿主。页面及验证码组件都拿不到 claim_token 和账号凭据。
  return { ...MANUAL, challengeId: id, message: "小浣熊待验证，完成后自动确认到账" };
}

async function completeClaim(input) {
  const pending = pendingClaim;
  if (!pending || input.challengeId !== pending.id || pending.expires <= Date.now()) {
    return { ...MANUAL, message: "验证窗口已失效，请重新点击一键签到" };
  }
  if (typeof input.captchaParam !== "string" || !input.captchaParam.trim() || input.captchaParam.length > 32768) {
    return MANUAL;
  }
  clearPending();
  if (await readAccessToken(true) !== pending.token || pending.epoch !== claimEpoch) return SIGNED_OUT;
  if (pending.expires <= Date.now() || pending.midnight !== nextBeijingMidnightMs()) return INACTIVE;
  const result = await dailyPost("", { claim_token: pending.claimToken, captcha_param: input.captchaParam }, pending.token);
  if (await readAccessToken(true) !== pending.token || pending.epoch !== claimEpoch) return SIGNED_OUT;
  if (pending.midnight !== nextBeijingMidnightMs()) return INACTIVE;
  if (result.outcome?.state === "already-claimed") return alreadyClaimed();
  if (result.outcome) return result.outcome;
  invalidateBalance();
  const d = result.data;
  if (d?.status === "claimed" && Number.isFinite(d.granted_points) && d.granted_points > 0 && Number.isFinite(d.available_points)) {
    return { state: "claimed", credited: d.granted_points, message: "小浣熊已到账 +" + d.granted_points + " 积分" };
  }
  // 超时或返回格式变化只复查一次，不能用账户总额差值冒充领取成功。
  const confirm = await fetchDailyClaimStatus();
  if (await readAccessToken(true) !== pending.token || pending.epoch !== claimEpoch) return SIGNED_OUT;
  if (pending.midnight !== nextBeijingMidnightMs()) return INACTIVE;
  return confirm.ok && claimedToday(confirm.claim) ? alreadyClaimed() : FAILED;
}

export async function xiaohuanxiongClaimCheckin(input = {}) {
  if (accountRestrictedLeftMs(XIAOHUANXIONG_ROUTE_KEY) > 0) return RESTRICTED;
  if (input?.action === "complete") {
    if (submitFlight) return { state: "failed", message: "正在确认小浣熊领取结果" };
    return submitFlight = completeClaim(input).finally(() => { submitFlight = null; });
  }
  if (submitFlight) return { state: "failed", message: "正在确认小浣熊领取结果" };
  if (input?.action !== "prepare") return beginClaim(false);
  return prepareFlight ??= beginClaim(true).finally(() => { prepareFlight = null; });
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
  register("/plugins/dsh-connect/xiaohuanxiong/verify", serveVerification);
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
        let input = {};
        if (req.headers?.["x-camel-interactive"] === "1") {
          input = await readJsonBody(req, res);
          if (input === undefined) return;
        }
        const result = await xiaohuanxiongClaimCheckin(input);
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

export const xiaohuanxiongDriver = { kind: "xiaohuanxiong", create: buildXiaohuanxiongRouteSpec, start: startXiaohuanxiongDriverRoute };

export default {
  buildXiaohuanxiongRouteSpec,
  xiaohuanxiongDriver,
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

/**
 * 驱动登记：小浣熊的 maxInflight=1 / 90s headerTimeout / 三段开窗闸门都在路由规格里。
 * startXiaohuanxiongDriverRoute 负责 token 预热；未登录且未配置时返回 undefined。
 * 与装配层懒加载器配合，registerDriver 支持模块重载幂等覆盖。
 */
registerDriver(xiaohuanxiongDriver);
