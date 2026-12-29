import { readLocalKey } from "./builtin-keys.js";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { directFetch } from "../shared/net-rescue.js";
import { configuredLoopback, safeMessage } from "../shared/http.js";
import { logPoolEvent } from "../state/route-log.js";
import { optionalService } from "../shared/host.js";

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

//#region 百炼代金券路由

/**
 * 代金券路由的固定事实（2026-11-01 从 cordis.patch.yml 的 aliyun-bailian 段搬到池里）。
 *
 * 这一段不是"又一个渠道"：它没有积分包、没有过期时间，只能兜底。所以它固定
 * priority 9 + voucher:true，由 shared/pool.js 排到所有积分路由之后；偏好里开了
 * poolVoucherFirst 才手动提到最前。
 */
const BAILIAN_KEY = "bailian";
function bailianBaseUrl() {
  const configured = process.env.ALIYUN_BAILIAN_BASE_URL?.trim();
  const url = new URL(configured || "https://dashscope.aliyuncs.com/compatible-mode/v1");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("ALIYUN_BAILIAN_BASE_URL 须为不含凭据或查询参数的 HTTPS 基址");
  }
  return url.href.replace(/\/+$/, "");
}
const BAILIAN_KEY_ENV = "ALIYUN_BAILIAN_API_KEY";
/** yml 里实测过的 5 个模型：识图能力与 off/high/max 档照抄，不与渠道争名字。 */
const BAILIAN_MODELS = [
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", input: ["text"] },
  { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", input: ["text", "image"] },
  { id: "qwen3.8-max", name: "Qwen3.8-Max", input: ["text", "image"] },
  { id: "kimi-k3", name: "Kimi K3", input: ["text", "image"] },
  { id: "glm-5.3", name: "GLM-5.3", input: ["text"] },
];
/** 百炼的档位映射（yml reasoningEfforts：off 不支持，high/max 直通，其余取最近档）。 */
const BAILIAN_EFFORT_MAP = { off: null, low: null, medium: null, high: "high", xhigh: "max", max: "max" };

/**
 * 代金券 key 的读取：先环境变量，再凭据服务（~/.dsh/.credentials.yaml 里加密存着）。
 * 结果缓存 60 秒 —— 凭据服务本身也有开销，而 key 不该每个请求解一次。
 */
export function createBailianKeyReader(ctx, { externalOnly = false } = {}) {
  let cached = { value: "", at: 0 };
  return async () => {
    const fromEnv = typeof process.env[BAILIAN_KEY_ENV] === "string" ? process.env[BAILIAN_KEY_ENV].trim() : "";
    if (fromEnv !== "") return fromEnv;
    const now = Date.now();
    if (cached.value !== "" && now - cached.at < 60_000) return cached.value;
    let resolved = "";
    try {
      const service = optionalService(ctx, "credentials");
      const hit = await service?.resolve?.(BAILIAN_KEY_ENV);
      if (typeof hit?.value === "string") resolved = hit.value.trim();
    } catch (error) {
      logPoolEvent({ ev: "bailian-key", error: safeMessage(error) });
    }
    if (!resolved && !externalOnly) return readLocalKey("bailian");
    cached = { value: resolved, at: now };
    return resolved;
  };
}

/** 券时间来自 BSS（"yyyy-MM-dd HH:mm"，北京时间）或带时区 ISO 串 → 毫秒；解析不出来就给 undefined。 */
export function couponLocalMs(value) {
  const text = String(value ?? "").trim();
  if (text === "") return undefined;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(text)) {
    const at = Date.parse(text);
    return Number.isFinite(at) ? at : undefined;
  }
  const normalized = text.replace(" ", "T");
  const withSec = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(normalized) ? normalized + ":00" : normalized;
  const at = Date.parse(withSec + "+08:00");
  return Number.isFinite(at) ? at : undefined;
}

export function bailianRoute(readKey, readVoucher) {
  let forceNextVoucher = false;
  return {
    key: BAILIAN_KEY,
    kind: "bailian",
    providerId: "aliyun-bailian",
    channelId: "aliyun-bailian",
    displayName: "阿里云百炼代金券",
    priority: 9,
    voucher: true,
    chatUrl: () => bailianBaseUrl() + "/chat/completions",
    token: async () => {
      const key = await readKey();
      if (key === "") throw new Error("ALIYUN_BAILIAN_API_KEY 未配置（环境变量与凭据服务都没有）");
      return key;
    },
    models: () =>
      BAILIAN_MODELS.map((model) => ({
        id: model.id,
        name: model.name,
        api: "openai-completions",
        provider: BAILIAN_KEY,
        input: model.input,
        reasoning: true,
        thinkingLevelMap: BAILIAN_EFFORT_MAP,
        cost: NO_COST,
        contextWindow: 131072,
        maxTokens: 32768,
        compat: { maxTokensField: "max_tokens" },
      })),
    hidden: () => [],
    invalidateCredits: () => {
      forceNextVoucher = true;
      readVoucher?.invalidate?.();
    },
    // 需求 1：给 refreshPoolCredits / poolStatusDocument 提供代金券余额。
    // 本机 /plugins/aliyun-voucher/balance 优先，没装那个插件就直签 BSS。
    credits: async () => {
      const force = forceNextVoucher;
      forceNextVoucher = false;
      const voucher = await readVoucher(force);
      return {
        status: "ok",
        credits: {
          remaining: voucher.remaining,
          total: voucher.maxBudget,
          accounts: Array.isArray(voucher.coupons)
            ? voucher.coupons.map((coupon) => ({
                name: coupon.no ?? coupon.id ?? "代金券",
                packageName: coupon.description ?? coupon.no ?? "代金券",
                remaining: coupon.remaining,
                remain: coupon.remaining,
                // effectiveTime 是"生效时间"，绝不能叫 endTime —— minExpiry 会把它
                // 当成到期时间，导致代金券被误判成"最早过期"而抢先烧掉。
                effectiveTime: couponLocalMs(coupon.effectiveTime),
                expireTime: couponLocalMs(coupon.expiryTime),
              }))
            : [],
          // 券的到期时间（北京时间字符串 → ms）；minExpiry 会据此排到真正的到期点。
          expiry: couponLocalMs(voucher.expiresSoonest),
        },
        voucher,
      };
    },
  };
}

//#endregion

//#region 阿里云百炼代金券余额（需求 1）

/**
 * 内联一份 BSS OpenAPI v3 (ACS3-HMAC-SHA256) 只读签名。
 * 为什么不 import dsh-aliyun-voucher：池不能对另一个插件产生硬依赖，
 * 那个插件没装 / 没启用时余额照样要显示。逻辑与
 * ~/.dsh/plugins/dsh-aliyun-voucher/lib/aliyun-voucher.js 保持一致。
 */
const BSS_ENDPOINT = "https://business.aliyuncs.com/";
const BSS_HOST = "business.aliyuncs.com";
const VOUCHER_CREDENTIAL_VARS = [
  "ALIBABA_CLOUD_ACCESS_KEY_ID",
  "ALIBABA_CLOUD_ACCESS_KEY_SECRET",
  "ALIBABA_CLOUD_SECURITY_TOKEN",
];
const BAILIAN_VOUCHER_TTL_MS = 300_000;

const bssHash = (value) => createHash("sha256").update(value).digest("hex");

function canonicalQueryString(params) {
  const enc = (value) => encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return Object.entries(params ?? {})
    .map(([key, value]) => enc(key) + "=" + enc(value))
    .sort()
    .join("&");
}

async function resolveVoucherCredential(ctx, name) {
  try {
    const service = optionalService(ctx, "credentials");
    const hit = await service?.resolve?.(name);
    if (typeof hit?.value === "string" && hit.value.trim() !== "") return hit.value.trim();
  } catch {
    /* 回落到环境变量 */
  }
  return String(process.env[name] ?? "").trim();
}

function signBssRequest(accessKeyId, accessKeySecret, securityToken, spec, { now = new Date(), nonce = randomUUID() } = {}) {
  const query = canonicalQueryString(spec.query);
  const headers = {
    accept: "application/json",
    "content-type": "application/x-www-form-urlencoded",
    host: BSS_HOST,
    "x-acs-action": spec.action,
    "x-acs-content-sha256": bssHash(""),
    "x-acs-date": now.toISOString().replace(/\.\d{3}Z$/u, "Z"),
    "x-acs-signature-nonce": nonce,
    "x-acs-version": spec.version,
  };
  if (securityToken) headers["x-acs-security-token"] = securityToken;
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((key) => key + ":" + String(headers[key]).trim() + "\n")
    .join("");
  const canonical = ["POST", "/", query, canonicalHeaders, signedHeaders, bssHash("")].join("\n");
  const signature = createHmac("sha256", accessKeySecret).update("ACS3-HMAC-SHA256\n" + bssHash(canonical)).digest("hex");
  headers.authorization = "ACS3-HMAC-SHA256 Credential=" + accessKeyId + ",SignedHeaders=" + signedHeaders + ",Signature=" + signature;
  const url = query ? BSS_ENDPOINT + "?" + query : BSS_ENDPOINT;
  return { url, init: { method: "POST", headers, body: "", redirect: "manual" } };
}

function toAmount(value) {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  return Number.isFinite(n) ? n : null;
}

/** ISO(yyyy-MM-ddTHH:mm:ssZ) → yyyy-MM-dd HH:mm（北京时间 UTC+8），券列表与面板展示共用。 */
export function isoToLocalText(iso) {
  const text = String(iso ?? "").trim();
  if (text === "") return null;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/iu.test(text)) {
    const ms = Date.parse(text);
    if (Number.isFinite(ms)) {
      const sh = new Date(ms + 8 * 3600_000);
      const pad = (n) => String(n).padStart(2, "0");
      return (
        sh.getUTCFullYear() +
        "-" +
        pad(sh.getUTCMonth() + 1) +
        "-" +
        pad(sh.getUTCDate()) +
        " " +
        pad(sh.getUTCHours()) +
        ":" +
        pad(sh.getUTCMinutes())
      );
    }
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/u.exec(text);
  return m ? m[1] + "-" + m[2] + "-" + m[3] + " " + m[4] + ":" + m[5] : text;
}

/** GET /plugins/aliyun-voucher/balance 在就直接用（那边也做了 5 分钟缓存）。 */
async function voucherFromLoopback(loopbackBase) {
  const base = process.env.DSH_VOUCHER_PORT
    ? configuredLoopback(process.env.DSH_VOUCHER_PORT, "")
    : configuredLoopback("", loopbackBase?.()) ?? configuredLoopback();
  if (!base) return undefined;
  try {
    const response = await directFetch(base + "/plugins/aliyun-voucher/balance", {
      signal: AbortSignal.timeout(1500), redirect: "manual",
    });
    if (!response.ok) { await response.body?.cancel(); return undefined; }
    const data = await response.json();
    return Number.isFinite(data?.remaining) ? data : undefined;
  } catch {
    return undefined;
  }
}

export function createBailianCreditsReader(ctx, loopbackBase) {
  let cached = { doc: undefined, at: 0 };
  let inFlight;
  const run = async () => {
    const local = await voucherFromLoopback(loopbackBase);
    if (local !== undefined) return local;
    const [accessKeyId, accessKeySecret, securityToken] = await Promise.all(
      VOUCHER_CREDENTIAL_VARS.map((name) => resolveVoucherCredential(ctx, name)),
    );
    if (!accessKeyId || !accessKeySecret) {
      throw new Error("请先配置 ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET（RAM AccessKey，不是百炼模型 API Key）");
    }
    const spec = { action: "QueryCashCoupons", version: "2017-12-14", query: { EffectiveOrNot: "true" } };
    const { url, init } = signBssRequest(accessKeyId, accessKeySecret, securityToken, spec);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    let response;
    try {
      response = await directFetch(url, { ...init, signal: controller.signal });
    } catch (error) {
      throw new Error("阿里云网络请求失败：" + safeMessage(error));
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      let detail = "";
      try {
        const body = await response.json();
        detail = body?.Message || body?.Code || "";
      } catch {
        /* 无 body */
      }
      throw new Error("QueryCashCoupons HTTP " + response.status + (detail ? "：" + detail : ""));
    }
    const data = await response.json();
    if ((data?.Code && data.Code !== "Success") || data?.Success === false) {
      throw new Error("QueryCashCoupons 未成功：" + (data?.Message || data?.Code || "未知错误") + "（需要 RAM 权限 bss:DescribeCoupons）");
    }
    const list = Array.isArray(data?.Data?.CashCoupon) ? data.Data.CashCoupon : [];
    const coupons = list
      .map((item) => ({
        id: item.CashCouponId ?? null,
        no: item.CashCouponNo ?? null,
        remaining: toAmount(item.Balance),
        nominalValue: toAmount(item.NominalValue),
        status: item.Status ?? null,
        effectiveTime: isoToLocalText(item.EffectiveTime),
        expiryTime: isoToLocalText(item.ExpiryTime),
        description: typeof item.Description === "string" ? item.Description : null,
        applicableScenarios: item.ApplicableScenarios ?? null,
      }))
      .filter((coupon) => coupon.remaining !== null);
    const remaining = coupons.reduce((acc, coupon) => acc + coupon.remaining, 0);
    const maxBudget = coupons.reduce((acc, coupon) => acc + (coupon.nominalValue ?? coupon.remaining), 0);
    const expiresSoonest = coupons
      .filter((coupon) => coupon.remaining > 0 && coupon.status !== "Expired")
      .map((coupon) => coupon.expiryTime)
      .filter(Boolean)
      .sort()[0] ?? null;
    return {
      label: "阿里云百炼代金券",
      unit: "CNY",
      remaining: Math.round(remaining * 100) / 100,
      maxBudget: Math.round(maxBudget * 100) / 100,
      spend: Math.round((maxBudget - remaining) * 100) / 100,
      count: coupons.length,
      coupons,
      expiresSoonest,
      updatedAt: new Date().toISOString(),
    };
  };
  let generation = 0;
  const reader = async (force = false) => {
    const now = Date.now();
    if (!force && cached.doc !== undefined && now - cached.at < BAILIAN_VOUCHER_TTL_MS) return cached.doc;
    if (inFlight !== undefined) return inFlight;
    const gen = generation;
    const job = run()
      .then((doc) => {
        if (generation === gen) cached = { doc, at: Date.now() };
        return doc;
      })
      .finally(() => {
        if (inFlight === job) inFlight = undefined;
      });
    inFlight = job;
    return job;
  };
  reader.invalidate = () => {
    generation += 1;
    cached = { doc: undefined, at: 0 };
    inFlight = undefined;
  };
  return reader;
}

//#endregion

/** @type {import("./contract.js").Driver} */
export const bailianDriver = { kind: "bailian", create: bailianRoute };
