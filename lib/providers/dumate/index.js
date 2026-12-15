/**
 * DuMate 渠道 —— 驼峰积分池的一条 registerPoolRoute。
 *
 * DuMate 桌面端（Baidu Qianfan）在本机暴露一个 OpenAI 兼容的回环端点：
 *   http://127.0.0.1:<port>/api/qianfanproxy/v1/chat/completions
 * 无需 Authorization（发空 token，池转发层据此不发 authorization 头）。
 *
 * 动态端口两级解析（Gemini 裁决）：
 *   ① 主：读运行时 opencode.json 的 QianfanPersonalQuota.options.baseURL 端口；
 *   ② 辅：按 DuMate 主服务进程命令行 --port=<n>；
 *   严禁盲扫 loopback 端口。
 *
 * 模型：opencode.json 共 59 项，但大量是内部路由/多模态/OCR/embedding/mock，
 * 池只接 chat，故按「倍率分层 + 白名单」筛出纯文本对话模型；旗舰低权重。
 */
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveDshHome } from "../../channel-registry.js";
import { registerPoolRoute } from "../../shared/pool.js";
import { directFetch } from "../../shared/net-rescue.js";

const execFileAsync = promisify(execFile);
const PORT_CACHE_MS = 30_000;
const DUMATE_ROUTE_KEY = "dumate";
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
  "doubao-seed-2.1-lite": "doubao-seed-2-1-lite",
};

const POOL_MODEL_BY_UPSTREAM = new Map(
  Object.entries(UPSTREAM_MODEL_MAP).map(([poolId, upId]) => [upId, poolId]),
);

// 倍率分层：tier1 高性价比（flash/lite），tier2 标准，tier3 旗舰（点名/低权重）。
const TIER1 = [
  "glm-5.3-flash", "glm-5.4", "deepseek-v4.1-flash", "qwen3.8-flash", "doubao-seed-2.1-lite",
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

// in-app key：主进程随机生成、重启轮换，从 Main.log 尾部动态提取（内存驻留、零落盘）。
const KEY_CACHE_MS = 30_000;
let keyCache = { value: "", at: 0 };
let logPathCache = "";

function dumateLogPath() {
  if (logPathCache !== "") return logPathCache;
  const roots = [process.env.APPDATA, process.env.USERPROFILE ? process.env.USERPROFILE + "\\AppData\\Roaming" : ""].filter(Boolean);
  for (const root of roots) {
    const candidate = root + "\\qianfan-desktop-app\\log\\desktop-main\\Main.log";
    try {
      // 存在性检查交给调用方的 readFile；这里只产出最可能的路径。
      logPathCache = candidate;
      return candidate;
    } catch {
      // 继续
    }
  }
  return "";
}

/** 从 Main.log 尾部读最近的 X-Dumate-Inapp-Key（64hex），只读、脱敏、内存缓存。 */
async function readInappKey(force = false) {
  const now = Date.now();
  if (!force && keyCache.value !== "" && now - keyCache.at < KEY_CACHE_MS) return keyCache.value;
  const file = dumateLogPath();
  if (file === "") return "";
  try {
    const raw = await readFile(file, "utf8");
    // 日志可能很大：只取尾部 512KB，key 每 3 秒写一条，尾部一定有。
    const tail = raw.length > 524288 ? raw.slice(raw.length - 524288) : raw;
    const lines = tail.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const match = lines[i].match(/X-Dumate-Inapp-Key:\[([0-9a-f]{64})\]/);
      if (match) {
        keyCache = { value: match[1], at: now };
        return match[1];
      }
    }
  } catch {
    // 日志被占用/未生成
  }
  return keyCache.value; // 保留旧值，供「客户端关闭置 offline 保留 stale 快照」
}

/** 额度展示：动态 key 请求 quota_overview；失败回退 unknown，绝不外传 key。 */
async function credits() {
  const key = await readInappKey();
  if (key === "") return { status: "ok", credits: { accounts: [] }, creditsUnknown: true };
  const port = portCache.port > 0 ? portCache.port : await resolveDumatePort();
  const url = "http://127.0.0.1:" + String(port) + "/api/dumate/points/quota_overview?timezone=Asia%2FShanghai&clientType=desktop&ignoreLoginBonus=false";
  let first;
  try {
    first = await directFetch(url, {
      headers: { "X-Dumate-Inapp-Key": key },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: String(error?.message ?? error) };
  }
  // 401/403：清缓存重读 key 一次再试（重启轮换后的第一撞）。
  if (first.status === 401 || first.status === 403) {
    keyCache = { value: "", at: 0 };
    const fresh = await readInappKey(true);
    if (fresh === "" || fresh === key) {
      return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "inapp-key rejected" };
    }
    try {
      const retry = await directFetch(url, {
        headers: { "X-Dumate-Inapp-Key": fresh },
        signal: AbortSignal.timeout(8000),
      });
      if (!retry.ok) return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "http " + retry.status };
      const doc = await retry.json();
      return formatQuota(doc);
    } catch (error) {
      return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: String(error?.message ?? error) };
    }
  }
  if (!first.ok) return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "http " + first.status };
  try {
    return formatQuota(await first.json());
  } catch (error) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: String(error?.message ?? error) };
  }
}

function formatQuota(doc) {
  const r = doc?.result;
  if (r === null || typeof r !== "object") {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  const total = Number(r.totalPoints);
  const used = Number(r.usedPoints);
  if (!Number.isFinite(total)) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "format drift" };
  }
  return {
    status: "ok",
    credits: {
      remain: Math.max(0, total - (Number.isFinite(used) ? used : 0)),
      total,
      accounts: [],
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
  const match = String(value ?? "").match(/127\.0\.0\.1:(\d+)/);
  if (match) return Number(match[1]);
  const matchAny = String(value ?? "").match(/:(\d+)(?:\/|$)/);
  return matchAny ? Number(matchAny[1]) : 0;
}

async function findOpencodeJson() {
  const roots = [
    process.env.APPDATA,
    process.env.USERPROFILE ? process.env.USERPROFILE + "\\AppData\\Roaming" : "",
    resolveDshHome(),
  ].filter(Boolean);
  for (const root of roots) {
    const base = root + "\\qianfan-desktop-app";
    let entries;
    try {
      const { readdir } = await import("node:fs/promises");
      entries = await readdir(base);
    } catch {
      continue;
    }
    for (const entry of entries) {
      // 实际布局是 <root>\qianfan-desktop-app\qianfan_desk_xdg\<hash>\config\opencode\opencode.json，
      // 中间有一层 hash 目录。先试一层，再试两层，兼容不同版本。
      const candidates = [
        base + "\\" + entry + "\\config\\opencode\\opencode.json",
      ];
      try {
        const { readdir } = await import("node:fs/promises");
        const inner = await readdir(base + "\\" + entry, { withFileTypes: true });
        for (const sub of inner) {
          if (sub.isDirectory()) candidates.push(base + "\\" + entry + "\\" + sub.name + "\\config\\opencode\\opencode.json");
        }
      } catch {
        // 没有二层目录
      }
      for (const candidate of candidates) {
        try {
          const raw = await readFile(candidate, "utf8");
          const doc = JSON.parse(raw);
          const quota = doc?.provider?.QianfanPersonalQuota ?? doc?.providers?.QianfanPersonalQuota;
          const baseUrl = quota?.options?.baseURL ?? quota?.baseURL ?? quota?.options?.baseUrl ?? "";
          const port = portFromUrl(baseUrl);
          const ids = Object.keys(quota?.models ?? {});
          modelCache = { ids, at: Date.now(), path: candidate };
          return { port, path: candidate, ids };
        } catch {
          // 下一个候选
        }
      }
    }
  }
  return { port: 0, path: "", ids: [] };
}

async function portFromProcess() {
  if (process.platform !== "win32") return 0;
  try {
    const { stdout } = await execFileAsync("powershell.exe", [
      "-NoProfile", "-Command",
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -like '*dumate*' -or $_.Name -like '*qianfan*' } | ForEach-Object { $_.CommandLine }",
    ], { timeout: 5000 });
    for (const line of String(stdout).split(/\r?\n/)) {
      const match = line.match(/--port=(\d+)/);
      if (match) return Number(match[1]);
    }
  } catch {
    // 进程查询失败
  }
  return 0;
}

/** 动态端口：opencode.json 为主，进程命令行 --port 为辅；不盲扫。 */
export async function resolveDumatePort(force = false) {
  const now = Date.now();
  if (!force && portCache.port > 0 && now - portCache.at < PORT_CACHE_MS) return portCache.port;
  let { port, ids, path } = await findOpencodeJson();
  if (port === 0) port = await portFromProcess();
  if (ids.length === 0 && modelCache.ids.length > 0) ids = modelCache.ids;
  if (port > 0) portCache = { port, at: now };
  if (ids.length > 0) {
    const mapped = [];
    for (const upId of ids) {
      const poolId = POOL_MODEL_BY_UPSTREAM.get(upId);
      if (poolId && !mapped.includes(poolId)) mapped.push(poolId);
    }
    modelCache = { ids: mapped, at: now, path };
  }
  return port;
}

function models() {
  const configured = Date.now() - modelCache.at < MODELS_CACHE_MS ? modelCache.ids : [];
  const ids = configured.length > 0 ? configured : CHAT_MODELS;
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

async function dumateFetch(_target, init = {}) {
  let port = await resolveDumatePort(false);
  if (port <= 0) port = await resolveDumatePort(true);
  if (port <= 0) {
    return new Response(JSON.stringify({
      error: { kind: "transport", message: "DuMate 桌面端未运行或端口未就绪，请先启动 DuMate" },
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
  headers.set("content-type", "application/json");
  try {
    return await directFetch(urlFor(port), { ...init, headers, body: bodyText });
  } catch (error) {
    // 若 DuMate 重启换了端口，清缓存重解一次端口再试
    const freshPort = await resolveDumatePort(true);
    if (freshPort > 0 && freshPort !== port) {
      try {
        return await directFetch(urlFor(freshPort), { ...init, headers, body: bodyText });
      } catch {
        // 落回下方统一报错
      }
    }
    return new Response(JSON.stringify({
      error: { kind: "transport", message: "DuMate 本地服务连接失败（请确认 DuMate 已启动）：" + String(error?.message ?? error) },
    }), { status: 503, headers: { "content-type": "application/json" } });
  }
}

/** 返回（并缓存）池路由对象。chatUrl 每次现取以跟随动态端口。 */
export function dumateRoute() {
  if (routeRegistered) return routeRegistered;
  const route = {
    key: DUMATE_ROUTE_KEY,
    kind: "dumate",
    providerId: DUMATE_ROUTE_KEY,
    channelId: DUMATE_ROUTE_KEY,
    displayName: "DuMate",
    priority: 5,
    voucher: false,
    // 裁决：maxConcurrent=2。
    maxInflight: 2,
    chatUrl: () => {
      const port = portCache.port > 0 ? portCache.port : 52059;
      return "http://127.0.0.1:" + String(port) + "/api/qianfanproxy/v1/chat/completions";
    },
    // 匿名线路：返回空串，池转发层不发 authorization 头。解析端口只为刷新缓存。
    token: async () => {
      await resolveDumatePort();
      return "";
    },
    fetch: dumateFetch,
    models,
    // 裁决：动态读日志 key 展示额度（本机回环只读、内存驻留、零落盘零外传）。
    credits,
    invalidateCredits: function () {
      keyCache = { value: "", at: 0 };
    },
  };
  route._release = registerPoolRoute(route);
  routeRegistered = route;
  return route;
}

export async function startDumateRoute(logger) {
  try {
    const port = await resolveDumatePort(true);
    if (port === 0) {
      logger?.warn?.("dsh-pool: DuMate 端口解析失败，路由先用默认 52059；确保 DuMate 主服务已启动");
    } else {
      logger?.info?.("dsh-pool: DuMate 路由已就绪 → 127.0.0.1:" + String(port));
    }
  } catch (error) {
    logger?.warn?.("dsh-pool: DuMate 端口预热失败", error);
  }
  return dumateRoute();
}

export default { dumateRoute, startDumateRoute, resolveDumatePort, models, credits, DUMATE_ROUTE_KEY };
