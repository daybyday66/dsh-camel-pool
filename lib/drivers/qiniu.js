import { readLocalKey } from "./builtin-keys.js";
import { readFile } from "node:fs/promises";
import { dshHomePath } from "../shared/dsh-home.js";
import { optionalService } from "../shared/host.js";

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
//#region 七牛云免费模型（需求 8）

const QINIU_ROUTE_KEY = "qiniu";
const QINIU_BASE_URL = "https://api.qnaigc.com/v1";
const QINIU_KEY_ENV = "QINIU_API_KEY";
const QINIU_KEY_FILE = "qiniu-api-key";
/** 2026-11-08 官网活动页：Conatus 限免 10.24 00:00 ~ 11.30 23:59（北京时间）。 */
const QINIU_CONATUS_FREE_UNTIL = Date.parse("2026-11-30T15:59:00Z");
const QINIU_FREE_MODELS = [
  {
    id: "qiniu/conatus-free",
    name: "七牛 Conatus 免费",
    input: ["text", "image"],
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    freeUntil: QINIU_CONATUS_FREE_UNTIL,
    freeLabel: "限时免费至 11.30",
  },
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b0-free",
    name: "Nemotron 3 Ultra 550B 免费",
    input: ["text"],
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    freeUntil: undefined,
    freeLabel: "免费（不承诺稳定性）",
  },
];
const QINIU_EFFORT_MAP = { off: null, minimal: null, low: null, medium: null, high: "high", xhigh: "max", max: "max" };

function qiniuFreeModels(now = Date.now()) {
  const override = String(process.env.QINIU_FREE_MODELS ?? "").trim();
  if (override === "") {
    return QINIU_FREE_MODELS.filter((item) => item.freeUntil === undefined || now < item.freeUntil);
  }
  const ids = override.split(",").map((item) => item.trim()).filter(Boolean);
  // 按 ID 绑定费率和期限。重排覆盖列表不能把短期活动变成永久限免。
  return ids.map(id => ({
    ...(QINIU_FREE_MODELS.find(item => item.id === id) ?? { contextWindow: 1_000_000, maxTokens: 131_072 }),
    id,
    name: "七牛 " + id,
    input: ["text"],
  }));
}

export function createQiniuKeyReader(ctx, { externalOnly = false } = {}) {
  let cached = { value: "", at: 0 };
  return async () => {
    const fromEnv = String(process.env[QINIU_KEY_ENV] ?? "").trim();
    if (fromEnv !== "") return fromEnv;
    const now = Date.now();
    if (cached.value !== "" && now - cached.at < 60_000) return cached.value;
    let value = "";
    // ux-v58：只在**宿主实际的家目录**里找（lib/shared/dsh-home.js 统一解析）。
    // 以前这里并列查 DSH_HOME 与 ~/.dsh 两个位置：宿主用别的 --dsh-home 时，
    // 第二处会读到旧 key —— 看着「有 key」，实际是另一棵目录里的过期凭据。
    const unified = dshHomePath(QINIU_KEY_FILE);
    const candidates = unified === undefined ? [] : [unified];
    for (const file of candidates) {
      try {
        const text = (await readFile(file, "utf8")).trim();
        if (text !== "") {
          value = text;
          break;
        }
      } catch {
        /* 试下一个位置 */
      }
    }
    if (value === "") {
      try {
        const service = optionalService(ctx, "credentials");
        const hit = await service?.resolve?.(QINIU_KEY_ENV);
        if (typeof hit?.value === "string") value = hit.value.trim();
      } catch {
        /* 没有凭据服务 */
      }
    }
    if (!value && externalOnly) return "";
    if (!value) {
      const local = readLocalKey("qiniu");
      if (local) return local;
    }
    if (value === "") throw new Error("QINIU_API_KEY 未配置（环境变量、~/.dsh/qiniu-api-key 与凭据服务都没有）");
    cached = { value, at: now };
    return value;
  };
}

export function qiniuRoute(readKey) {
  return {
    key: QINIU_ROUTE_KEY,
    kind: "qiniu",
    providerId: QINIU_ROUTE_KEY,
    channelId: QINIU_ROUTE_KEY,
    displayName: "七牛云免费 API",
    // 免费额度每日 00:00 重置、不结转，优先烧掉不浪费。
    priority: -1,
    voucher: false,
    free: true,
    chatUrl: () => QINIU_BASE_URL + "/chat/completions",
    token: readKey,
    models: () =>
      qiniuFreeModels().map((model) => ({
        id: model.id,
        name: model.name,
        api: "openai-completions",
        provider: QINIU_ROUTE_KEY,
        input: model.input,
        reasoning: true,
        thinkingLevelMap: QINIU_EFFORT_MAP,
        cost: NO_COST,
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
        free: QINIU_FREE_MODELS.some(item => item.id === model.id),
        // Only the built-in tariff is known. An arbitrary env override may be paid.
        rate: QINIU_FREE_MODELS.some(item => item.id === model.id) ? 0 : undefined,
        freeUntil: model.freeUntil,
        freeLabel: model.freeLabel,
        badges: ["免费"],
        compat: { maxTokensField: "max_tokens" },
      })),
    hidden: () => [],
    // 免费额度每日 00:00（北京时间）重置、不结转 → 当天到期即"最早过期"，
    // 理应优先烧掉。但它是无限量占位值，不是真实积分：标记 syntheticBalance，
    // 让状态文档不要把它加进 credits.total、也不要用它撑爆前端进度条。
    credits: async () => {
      // ux-v32：没配 key 时别再谎报 synthetic ok——readKey() 抛错或回空串就抛出去，
      // refreshOneRoute 会记 error + signedOut，面板上是报错不是绿标健康。
      const key = await readKey();
      if (key === "") throw new Error("QINIU_API_KEY 未配置（环境变量、~/.dsh/qiniu-api-key 与凭据服务都没有）");
      return {
        status: "ok",
        syntheticBalance: true,
        credits: { remaining: 1e12, accounts: [], expiry: nextBeijingMidnight() },
      };
    },
  };
}

/** 下一个北京时间 00:00（UTC+8）的 UTC 毫秒时间戳。 */
function nextBeijingMidnight(now = Date.now()) {
  const shift = 8 * 60 * 60 * 1000;
  const day = 24 * 60 * 60 * 1000;
  return Math.floor((now + shift) / day) * day + day - shift;
}

//#endregion

/** @type {import("./contract.js").Driver} */
export const qiniuDriver = { kind: "qiniu", create: qiniuRoute };
