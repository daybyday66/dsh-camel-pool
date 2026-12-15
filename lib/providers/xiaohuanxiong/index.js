/**
 * 小浣熊渠道 —— 驼峰积分池的一条 registerPoolRoute。
 *
 * 商汤小浣熊桌面端（Electron 41）把 hosted 模型挂在小浣熊云网关上，标准
 * OpenAI 兼容形状，Bearer 鉴权：
 *   POST https://xiaohuanxiong.com/api/web/llm/v2/chat/completions
 *   Authorization: Bearer <access_token>
 *
 * 鉴权来源：桌面端本地 auth.json（C:\Users\00\.office-raccoon\agent\config\auth.json），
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

const XIAOHUANXIONG_ROUTE_KEY = "xiaohuanxiong";
const CHAT_URL = "https://xiaohuanxiong.com/api/web/llm/v2/chat/completions";
const BALANCE_URL = "https://xiaohuanxiong.com/api/web/points/v1/balance";
const TOKEN_CACHE_MS = 60_000;

function authPath() {
  return join(homedir(), ".office-raccoon", "agent", "config", "auth.json");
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

let tokenCache = { value: "", at: 0 };
let routeRegistered = null;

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

/** 额度展示：只读余额端点，返回 remain/total；失败回退 unknown，绝不外传 token。 */
export async function credits() {
  const token = await readAccessToken();
  if (token === "") return { status: "ok", credits: { accounts: [] }, creditsUnknown: true };
  try {
    const resp = await directFetch(BALANCE_URL, {
      headers: { authorization: "Bearer " + token },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      // 401/403：强制重读 token 一次（桌面端刚刷新后第一撞）。
      if (resp.status === 401 || resp.status === 403) {
        const fresh = await readAccessToken(true);
        if (fresh === "" || fresh === token) {
          return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "token rejected" };
        }
        const retry = await directFetch(BALANCE_URL, {
          headers: { authorization: "Bearer " + fresh },
          signal: AbortSignal.timeout(8000),
        });
        if (!retry.ok) return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "http " + retry.status };
        return formatBalance(await retry.json());
      }
      return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "http " + resp.status };
    }
    return formatBalance(await resp.json());
  } catch (error) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: String(error?.message ?? error) };
  }
}

export function formatBalance(doc) {
  const d = doc?.data;
  const avail = Number(d?.available_points);
  if (!Number.isFinite(avail)) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const total = Number(d?.total_chargeable_points);
  const daily = Number(d?.daily_points);
  const expiring = Number.isFinite(daily) && daily > 0 ? Math.min(avail, daily) : 0;
  const midnightMs = nextBeijingMidnightMs();
  // daily_points 为平台每日自动发放的当日积分，当日 24:00 作废；标成 expiring 桶让池优先消耗。
  return {
    status: "ok",
    credits: {
      remain: Math.max(0, avail),
      total: Number.isFinite(total) ? Math.max(avail, total) : avail,
      accounts: [],
      expiring,
      ...(expiring > 0 ? { expiringAt: new Date(midnightMs).toISOString(), expiry: midnightMs } : {}),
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
    chatUrl: () => CHAT_URL,
    token: async () => {
      const token = await readAccessToken();
      if (token === "") throw new Error("小浣熊未登录或凭据不可读，请在桌面端登录后重试");
      return token;
    },
    fetch: xiaohuanxiongFetch,
    models,
    credits,
    invalidateCredits: function () {
      tokenCache = { value: "", at: 0 };
    },
  };
  route._release = registerPoolRoute(route);
  routeRegistered = route;
  return route;
}

export async function startXiaohuanxiongRoute(logger) {
  try {
    const token = await readAccessToken(true);
    if (token === "") {
      logger?.warn?.("dsh-pool: 小浣熊凭据未就绪，路由先注册；请在桌面端登录后使用");
    } else {
      logger?.info?.("dsh-pool: 小浣熊路由已就绪 → xiaohuanxiong.com（tokenLen=" + token.length + "）");
    }
  } catch (error) {
    logger?.warn?.("dsh-pool: 小浣熊凭据预热失败", error);
  }
  return xiaohuanxiongRoute();
}

export default {
  xiaohuanxiongRoute,
  startXiaohuanxiongRoute,
  readAccessToken,
  models,
  credits,
  XIAOHUANXIONG_ROUTE_KEY,
};
