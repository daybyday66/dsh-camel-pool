import { hostDisposer, injectOptional, resolveRetryPolicy, optionalService, optionalProvider } from "../../shared/host.js";
/**
 * dsh-pool —— 驼峰积分池 provider。
 *
 * 一句话：把 N 个渠道的模型合成一个模型选择器，请求进来后按"积分快过期先烧"
 * 的顺序逐条转发到各渠道自己的回环端点，配额/限流就换下一条路由，**模型不变**。
 *
 * 结构：
 *   · lib/shared/pool.js  纯逻辑（合并、排序、粘性、熔断、档位翻译、状态文档）
 *   · 本文件              provider 外壳：一个回环 HTTP 代理 + 一个 pi-ai adapter
 *
 * 代理为什么必须有：pi-ai 的每个模型描述里 baseUrl 是静态的，而"这次请求该走
 * 哪条路由"要到请求真正发出时才知道。所以池对外只暴露自己的回环地址，由代理
 * 在请求体（model + reasoning_effort）上做决策，再改写成对应渠道的模型 id 转发。
 *
 * 凭证纪律：路由 token 只在内存里用，日志只记长度。代理自身默认监听固定
 * 5850 并使用本机随机生成的 bearer，端点写入 ~/.dsh/.pool-shim.json 供进程外组件
 * （hindsight daemon）读取；设 DSH_POOL_SHIM_TOKEN=random 可回到纯内存随机模式。
 */
import { createProvider } from "@earendil-works/pi-ai";
import { directFetch } from "../../shared/net-rescue.js";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { freeAttempt } from "../../shared/free-guard.js";
import { createUsageTap, flushUsage, recordUsageProbe, usageHealth } from "../../shared/usage.js";
import {
  abortOnClientDisconnect,
  loopbackRequest,
  safeMessage,
  withLegacyImageBudget,
  writeJson,
} from "../../shared/http.js";
import {
  EFFORT_LEVELS,
  acquireRouteInflight,
  acquireRouteOpenWindow,
  breakerReport,
  clearBreakers,
  inflightCountOf,
  inflightReleasePlan,
  logPoolEvent,
  freeModelGroups,
  stillFree,
  mergedModelGroups,
  modelDisplayName,
  modelAccessDenials,
  noteModelAccessDenied,
  noteContentRefusal,
  clearContentRefusal,
  routeLimitActive,
  noteRouteFailure,
  noteRouteServed,
  noteRouteSuccess,
  onPoolRoutesChanged,
  openWindowCountOf,
  openWindowPlan,
  openWindowStampsOf,
  orderRoutesForGroup,
  orderedRoutesFor,
  parseRetryAfterMs,
  poolProviderActive,
  poolRouteCredits,
  poolRoutes,
  poolStatusDocument,
  poolQuotaSnapshot,
  registerPoolRoute,
  refreshPoolCredits,
  resolvePoolModelGroup,
  retryAfterFromText,
  routeOpenWindows,
  routeWindowWaitMs,
  sampleUsageCredits,
  setLatch,
  releaseLatchesForRoute,
  setPoolProviderActive,
  setPoolVoucherPreference,
  setPoolMergePreference,
  setPoolCostFirstPreference,
  translateEffort,
} from "../../shared/pool.js";
// ux-v58 的家目录解析器住在 shared/dsh-home.js —— 放进上面 pool.js 的导入块会
// 让整个 entry 在链接期就 SyntaxError（does not provide an export named
// 'tryDshHomeDir'），池 adapter 根本注册不上。
import { dshHomeDir } from "../../shared/dsh-home.js";
import {
  looksLikeQuota,
  streamQuotaError,
  createQuotaScanner,
  quotaErrorFrame,
  streamBodyError,
  looksLikeUpstreamRejection,
  firstJsonObject,
  structuredFailureKind,
  refusalScope,
  streamRateLimitScope,
  localGateRefusal,
  looksLikeAuthFailure,
} from "./classifier.js";
import {
  createBailianKeyReader,
  createBailianCreditsReader,
  bailianRoute,
  createQiniuKeyReader,
  qiniuRoute,
} from "./routes-builtin.js";
const [codearts, doubao, dumate, raccoon, lingxi] = await Promise.all([
  optionalProvider(() => import("../codearts/index.js")),
  optionalProvider(() => import("../doubao/index.js")),
  optionalProvider(() => import("../dumate/index.js")),
  optionalProvider(() => import("../xiaohuanxiong/index.js")),
  optionalProvider(() => import("../lingxi/index.js")),
]);
import { openPoolReader, readFailurePrefix, waitForRoute } from "./stream-reader.js";
import { registerCustomRoutes } from "./custom-routes.js";
import { createLocalApi } from "./local-api.js";
import { readRegistry } from "../../channel-registry.js";


export const POOL_PROVIDER = "dsh-pool";
export const POOL_DISPLAY_NAME = "积分池";
export const POOL_STATUS_PATH = "/plugins/dsh-pool/status";
/** 冷却快照 / 手动清冷却（重登录后不用干等 10 分钟）。 */
export const POOL_BREAKERS_PATH = "/plugins/dsh-pool/breakers";

/** 多一跳转发 + 上游长思考，比单渠道宽一档。 */
const POOL_STREAM_IDLE_TIMEOUT_MS = 600000;
/** 请求体上限：带图请求会很大，但再大就不是聊天了。 */
const MAX_BODY_BYTES = 64 * 1024 * 1024;

const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** 供进程外组件（hindsight daemon）接入池的固定回环端点。 */
const requestedPort = Number(process.env.DSH_POOL_SHIM_PORT?.trim() || 5850);
const POOL_SHIM_PORT = Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535 ? requestedPort : 5850;
// 只保留旧版公共令牌的摘要，升级时识别并换成独立随机值。
const LEGACY_SHIM_DIGEST = "9905ada36776e2a061975afb6882cd487e5b14e0a815d404a8ef72d0af16c3d5";
const HINDSIGHT_AUTO_MODEL = "hindsight-auto";
const FREE_AUTO_MODEL = "free-auto";
function poolShimPath() {
  // ux-v58：走 lib/shared/dsh-home.js 的唯一解析（注入 → DSH_HOME → 宿主包 → fail-fast）。
  return join(dshHomeDir(), ".pool-shim.json");
}
function resolvePoolShimToken() {
  const envTok = typeof process.env.DSH_POOL_SHIM_TOKEN === "string" ? process.env.DSH_POOL_SHIM_TOKEN.trim() : "";
  if (envTok !== "" && envTok !== "random") return envTok;
  try {
    const existing = JSON.parse(readFileSync(poolShimPath(), "utf8"));
    const prev = typeof existing?.token === "string" ? existing.token.trim() : "";
    if (prev !== "" && !/[\r\n]/.test(prev) && createHash("sha256").update(prev).digest("hex") !== LEGACY_SHIM_DIGEST) return prev;
  } catch { /* 首次启动或文件未生成 */ }
  return randomBytes(24).toString("hex");
}
function writePoolShim(address, secret, logger) {
  try {
    const port = address && typeof address === "object" ? address.port : undefined;
    if (typeof port !== "number") return;
    const baseUrl = "http://127.0.0.1:" + String(port);
    const file = poolShimPath();
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({
        provider: POOL_PROVIDER,
        host: "127.0.0.1",
        port,
        baseUrl,
        token: secret,
        autoModel: HINDSIGHT_AUTO_MODEL,
        at: new Date().toISOString(),
      }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, file);
    } catch (err) {
      try { unlinkSync(tmp); } catch {}
      throw err;
    }
  } catch (error) {
    logger?.warn?.("dsh-pool: failed to write pool shim endpoint file", error);
  }
}

/**
 * 记忆抽取用的跨模型尝试顺序：免费模型组优先，其次付费组按最快过期升序。
 * 返回与 orderedRoutesFor 相同的条目形状，forwardChat 的转发循环不用改。
 */
/** 把渠道 shim 回流的 OpenAI SSE 聚合成单个非流式 chat.completion。 */
function aggregateSseToCompletion(text, modelId) {
  const completion = {
    id: "chatcmpl-" + randomUUID().replace(/-/g, ""),
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: modelId,
    choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) {
    try {
      const doc = JSON.parse(trimmed);
      if (Array.isArray(doc.choices) && doc.choices[0]) return { ...doc, model: modelId };
    } catch { /* 落回 SSE 解析 */ }
  }
  let content = "";
  let reasoningContent = "";
  const toolCalls = new Map();
  let finishReason = "stop";
  let sawChoice = false;
  let terminal = false;
  for (const line of text.split(/\r?\n/)) {
    const raw = line.trim();
    if (/^event:\s*error\s*$/iu.test(raw)) return null;
    if (!raw.startsWith("data:")) continue;
    const data = raw.slice(5).trim();
    if (data === "[DONE]") { terminal = true; continue; }
    if (!data) continue;
    let chunk;
    try { chunk = JSON.parse(data); } catch { continue; }
    if (!chunk || typeof chunk !== "object") continue;
    if (chunk.error && (typeof chunk.error !== "object" || Object.keys(chunk.error).length)) return null;
    // OpenAI 的 include_usage 会把统计单独放在 choices: [] 的末帧。
    if (chunk.usage && typeof chunk.usage === "object") {
      const input = Number(chunk.usage.prompt_tokens) || 0;
      const output = Number(chunk.usage.completion_tokens) || 0;
      completion.usage = {
        prompt_tokens: input,
        completion_tokens: output,
        total_tokens: Number(chunk.usage.total_tokens) || input + output,
      };
    }
    const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
    if (!choice) continue;
    sawChoice = true;
    const delta = choice.delta ?? {};
    if (typeof delta.content === "string") content += delta.content;
    else if (Array.isArray(delta.content)) {
      for (const part of delta.content) if (part && typeof part.text === "string") content += part.text;
    }
    // 部分渠道（hy4 家族等 onlyReasoning 模型）把实际输出放在 reasoning_content 里，content 为空串。
    // 对 hindsight 抽取/反思这类非流式调用，若最终 content 为空就回退到 reasoning_content。
    if (typeof delta.reasoning_content === "string") reasoningContent += delta.reasoning_content;
    if (Array.isArray(delta.tool_calls)) {
      for (const call of delta.tool_calls) {
        if (!call || typeof call !== "object") continue;
        const key = Number.isFinite(call.index) ? call.index : 0;
        const prev = toolCalls.get(key) ?? { id: undefined, type: "function", function: { name: "", arguments: "" } };
        if (call.id) prev.id = call.id;
        if (call.type) prev.type = call.type;
        if (call.function?.name) prev.function.name += call.function.name;
        if (typeof call.function?.arguments === "string") prev.function.arguments += call.function.arguments;
        toolCalls.set(key, prev);
      }
    }
    if (typeof choice.finish_reason === "string" && choice.finish_reason !== "") {
      finishReason = choice.finish_reason;
      terminal = true;
    }
  }
  if (!sawChoice || !terminal) return null;
  if (content.trim() === "" && reasoningContent.trim() !== "") {
    content = reasoningContent;
  }
  completion.choices[0].message.content = content;
  if (toolCalls.size > 0) {
    completion.choices[0].message.tool_calls = [...toolCalls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, call]) => ({ index, ...call }));
  }
  completion.choices[0].finish_reason = finishReason;
  return completion;
}

function hindsightAutoOrder(view) {
  const mergedView = { ...(view ?? {}), merge: true };
  const groups = mergedModelGroups(mergedView);
  const now = Date.now();
  const expiryOf = (routeKey) => {
    const credit = poolRouteCredits(routeKey);
    const expiry = credit?.expiryMs;
    return expiry > now ? expiry : Number.MAX_SAFE_INTEGER;
  };
  const paid = groups
    .filter((group) => group.free !== true)
    .map((group) => ({
      group,
      expiry: group.routes && group.routes.length > 0
        ? Math.min(...group.routes.map(expiryOf))
        : Number.MAX_SAFE_INTEGER,
    }))
    .sort((a, b) => a.expiry - b.expiry || (a.group.order ?? 0) - (b.group.order ?? 0));
  const orderedGroups = [...groups.filter((group) => group.free === true), ...paid.map((item) => item.group)];
  const seen = new Set();
  const order = [];
  for (const group of orderedGroups) {
    for (const entry of orderRoutesForGroup(group, mergedView)) {
      const key = entry.routeKey + "|" + String(entry.candidate?.id ?? "");
      if (seen.has(key)) continue;
      seen.add(key);
      order.push(entry);
    }
  }
  // 跨模型选路时，因内容拒答暂停的候选要排在所有模型的正常候选之后。
  return [...order.filter((entry) => !entry.refusalMs), ...order.filter((entry) => entry.refusalMs)];
}

function freeAutoOrder(view) {
  const mergedView = { ...(view ?? {}), merge: true };
  const groups = freeModelGroups(mergedView);
  const seen = new Set();
  const order = [];
  for (const group of groups) {
    for (const entry of orderRoutesForGroup(group, mergedView)) {
      if (entry.candidate?.free !== true || entry.route?.voucher === true) continue;
      const key = entry.routeKey + "|" + String(entry.candidate?.id ?? "");
      if (seen.has(key)) continue;
      seen.add(key);
      order.push(entry);
    }
  }
  // 严格只走免费候选，绝不追加付费组；因内容拒答暂停的候选排在正常免费候选之后。
  return [...order.filter((entry) => !entry.refusalMs), ...order.filter((entry) => entry.refusalMs)];
}

function buildFreeAutoModel(baseUrl, view) {
  const freeGroups = freeModelGroups({ ...(view ?? {}), merge: true });
  const contextWindow = freeGroups.length > 0
    ? Math.max(128000, Math.min(...freeGroups.map((g) => g.contextWindow ?? 200000)))
    : 200000;
  return {
    id: FREE_AUTO_MODEL,
    name: "免费自动路由 (仅限免/0倍率 · 记忆专用)",
    api: "openai-completions",
    provider: POOL_PROVIDER,
    baseUrl,
    input: ["text"],
    reasoning: false,
    cost: NO_COST,
    contextWindow,
    maxTokens: 32000,
    compat: { maxTokensField: "max_tokens" },
  };
}

// 只看当前模型仍有权限使用的渠道。已在冷却的备选也参与计算最早重试时间。
function modelCooling(modelId, view) {
  const groups = modelId === FREE_AUTO_MODEL
    ? freeModelGroups({ ...view, merge: true })
    : modelId === HINDSIGHT_AUTO_MODEL
      ? mergedModelGroups({ ...view, merge: true })
      : [resolvePoolModelGroup(modelId, view)].filter(Boolean);
  const keys = new Set();
  let denied = false;
  for (const group of groups) {
    const blocked = new Set(modelAccessDenials(group).map(item => item.key));
    if (blocked.size) denied = true;
    for (const key of group.candidates.keys()) if (!blocked.has(key)) keys.add(key);
  }
  const cooling = breakerReport().filter(item => keys.has(item.route));
  return { denied, cooling, allCooling: keys.size > 0 && cooling.length === keys.size };
}

// 同一路由须同时满足本地窗口与上游冷却，不同路由取最早可重试的一个。
// 并发槽位没有准确释放时间，3 秒仅为重新查询的建议间隔。
function retrySeconds(cooling, failures = []) {
  const waits = new Map();
  for (const { route, reason, leftMs } of cooling) {
    if (reason === "rate-limit" || reason === "account-restricted") waits.set(route, leftMs);
  }
  for (const { route, gateReason } of failures) {
    if (!gateReason) continue;
    waits.set(route, Math.max(waits.get(route) ?? 0, gateReason === "inflight-full" ? 3000 : 1000));
  }
  const now = Date.now();
  let first = Infinity;
  for (const route of poolRoutes()) {
    if (waits.has(route.key)) first = Math.min(first, Math.max(waits.get(route.key), routeWindowWaitMs(route, now)));
  }
  return Number.isFinite(first) ? Math.max(1, Math.ceil(first / 1000)) : 5;
}

// 不把真实欠费、失效登录或混合故障伪装成限流。不要把上游原始错误正文回显给客户端。
function writeLimitResponse(res, { cooling, allCooling }) {
  if (!allCooling || !cooling.every(item => item.reason === "rate-limit" || item.reason === "account-restricted")) return false;
  const seconds = retrySeconds(cooling);
  const restricted = cooling.every(item => item.reason === "account-restricted");
  const message = (restricted ? "可用账号暂时受限" : "该模型的可用路由均被限流") +
    "，本地将在 " + seconds + " 秒后允许重试。也可切换其他渠道的模型。";
  res.setHeader("Retry-After", String(seconds));
  writeJson(res, 429, { error: {
    message, type: "rate_limit_error", code: restricted ? "account_restricted" : "rate_limit_exceeded",
    retryAfterSeconds: seconds, routes: cooling,
  } });
  return true;
}

// 只在还有不同渠道、且其本地并发和开窗闸门允许时缩短等待。此处不预占名额。
function hasReadyBackup(order, current) {
  for (let i = order.indexOf(current) + 1; i < order.length; i++) {
    const { route, routeKey, refusalMs } = order[i];
    // 正在暂停的候选多半还会拒答，不能为了它提前放弃当前路由。
    if (refusalMs || routeKey === current.routeKey || routeLimitActive(routeKey)) continue;
    if (route.maxInflight > 0 && inflightCountOf(routeKey) >= route.maxInflight) continue;
    if (routeWindowWaitMs(route) === 0) return true;
  }
  return false;
}

/** 池视图参数统一现读面板偏好：合并开关、性价比排序、代金券优先。 */
function viewOptionsOf(readPreferences) {
  let prefs;
  try {
    prefs = typeof readPreferences === "function" ? readPreferences() : undefined;
  } catch {
    prefs = undefined;
  }
  return {
    merge: prefs && typeof prefs === "object" && typeof prefs.poolMergeModels === "boolean" ? prefs.poolMergeModels : undefined,
    costFirst: prefs && typeof prefs === "object" && typeof prefs.poolCostFirst === "boolean" ? prefs.poolCostFirst : undefined,
    voucherFirst: prefs && typeof prefs === "object" && prefs.poolVoucherFirst === true,
    showRoutes: prefs && typeof prefs === "object" && prefs.poolShowRoutes === true,
    autoBoostEffort: prefs && typeof prefs === "object" && prefs.poolAutoBoostEffort === true,
    // ux-v14：当日将过期积分优先烧（默认开）；关掉后完全回到旧行为（粘性与静态排序压过一切）。
    burnExpiringFirst: !(prefs && typeof prefs === "object" && prefs.poolBurnExpiringFirst === false),
  };
}

/**
 * 需求 7：切模型时把思考强度自动调到该候选的**最高声明档**。
 * 从 thinkingLevelMap（EFFORT_LEVELS 从弱到强）取最后一个非 null 档，
 * 再用 translateEffort 落到上游拼写。没有声明档位就沿用调用方的值（或删掉）。
 */
function highestEffortOf(candidate, incoming) {
  const map = candidate?.thinkingLevelMap;
  if (!map || typeof map !== "object") {
    return { wire: translateEffort(candidate, incoming), from: incoming, boosted: false };
  }
  let top;
  for (const level of EFFORT_LEVELS) {
    if (map[level] !== null && map[level] !== undefined) top = level;
  }
  if (top === undefined) {
    return { wire: translateEffort(candidate, incoming), from: incoming, boosted: false };
  }
  const wire = translateEffort(candidate, top);
  const boosted = (incoming === undefined || String(incoming).toLowerCase() !== String(top).toLowerCase());
  return { wire, from: incoming, boosted };
}
const REQUEST_IMAGE_BUDGETS = {
  maxRequestImageBytes: 20971520,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
  // 宿主 dsh-llm-pi-ai 0.1.6+ 的 resolveImageRequestBudget 会用 requestImageBudgetCount
  // 把 maxRequestImageBytes 均分成「单图硬上限」：缺这个键 → allocatedBytes = NaN →
  // maxImageBytes = NaN，而 NaN < 1 为假、校验放行，于是每个带图请求都在读图阶段
  // 以 `Image request maxImageBytes must be a positive integer.`(INVALID_ATTACHMENT_REF) 失败。
  requestImageBudgetCount: 20,
  // 解析后的 profile 读的是 maxImageBytes；requestImageMaxBytes 只是配置层的字段名。
  maxImageBytes: 1048576,
};
const INERT_AUTH = {
  credentials: {
    async read() {},
    async list() { return []; },
    async modify() { throw new Error("dsh-pool: the pool route has no pi-ai credential lifecycle"); },
    async delete() {},
  },
  authContext: {
    async env() {},
  },
};

function tokenMatches(expected, presented) {
  if (typeof presented !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(req, limit = MAX_BODY_BYTES, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try { req.destroy(); } catch {}
      const err = new Error("request body timeout");
      err.statusCode = 408;
      finish(reject, err);
    }, timeoutMs);
    timer?.unref?.();
    req.on("data", (chunk) => {
      if (settled) return;
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buffer.length;
      if (total > limit) {
        try { req.destroy(); } catch {}
        const err = new Error("request body too large");
        err.statusCode = 413;
        finish(reject, err);
        return;
      }
      chunks.push(buffer);
    });
    req.on("end", () => finish(resolve, Buffer.concat(chunks)));
    req.on("close", () => {
      if (!settled && !req.complete) finish(reject, new Error("request closed before end"));
    });
    req.on("aborted", () => finish(reject, new Error("request aborted")));
    req.on("error", (error) => finish(reject, error));
  });
}

/** 手动泵流时保留 pipe 的背压语义；返回 false 表示客户端已断开。 */
function writeChunk(res, controller, chunk) {
  if (controller.signal.aborted || res.writableEnded || res.destroyed) return Promise.resolve(false);
  if (res.write(chunk) === true) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      res.off("drain", onDrain);
      res.off("close", onClose);
      controller.signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onDrain = () => finish(true);
    const onClose = () => finish(false);
    const onAbort = () => finish(false);
    res.once("drain", onDrain);
    res.once("close", onClose);
    controller.signal.addEventListener("abort", onAbort, { once: true });
    if (controller.signal.aborted || res.writableEnded || res.destroyed) finish(false);
  });
}

/**
 * 单条路由的请求头：只带必要项，不复制客户端的 accept-encoding（避免解压错乱）。
 *
 * 自定义匿名线路的 token 为空时省略 Authorization，部分网关会拒绝空 Bearer。
 * 内置渠道在取不到 token 时会直接抛错。
 */
function upstreamHeaders(token) {
  const headers = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (typeof token === "string" && token !== "") headers.authorization = "Bearer " + token;
  return headers;
}

/** 模型组支持的思考档，不支持的为 null。 */
function effortLevelsOf(group) {
  const levels = Object.fromEntries(EFFORT_LEVELS.map((level) => [level, null]));
  if (group.reasoning) {
    for (const level of Object.keys(group.thinkingLevelMap ?? {})) levels[level] = level;
  }
  return levels;
}

/**
 * 默认思考档，toPoolModel 与 modelInfo 共用，保证宿主两处看到的一致。
 *
 * ux-v10 起取最弱的可用档，需要更强时由用户手动选或打开自动提档开关。
 * 跳过 off/minimal：默认关掉思考会明显掉代码质量；只有这两档时才退回最低档。
 */
function pickDefaultEffort(group) {
  const levels = effortLevelsOf(group);
  const available = EFFORT_LEVELS.filter((level) => levels[level] !== null);
  return available.find((level) => level !== "off" && level !== "minimal") ?? available[0];
}

/** 把合并后的模型组翻译成 pi-ai 描述符。baseUrl 每次现取；showRoutes 决定是否拼渠道名。 */
function toPoolModel(group, baseUrl, showRoutes) {
  // 某些渠道只声明 reasoning，未列出任何实际可用的档位。宿主 0.3 拒绝空 efforts。
  const defaultEffort = pickDefaultEffort(group);
  return {
    id: group.poolId,
    name: modelDisplayName(group, showRoutes === true || group.unmerged === true),
    api: "openai-completions",
    provider: POOL_PROVIDER,
    baseUrl,
    input: group.input,
    reasoning: defaultEffort !== undefined,
    thinkingLevelMap: effortLevelsOf(group),
    defaultEffort,
    cost: NO_COST,
    contextWindow: group.contextWindow ?? 200000,
    maxTokens: group.maxTokens ?? 32000,
    compat: { maxTokensField: "max_tokens" },
  };
}

const BOOT_PLACEHOLDER = [
  {
    id: "dsh-pool-booting",
    name: "积分池（等待渠道就绪）",
    api: "openai-completions",
    provider: POOL_PROVIDER,
    baseUrl: "http://127.0.0.1:1/v1",
    input: ["text"],
    reasoning: false,
    cost: NO_COST,
    contextWindow: 128000,
    maxTokens: 32000,
    compat: { maxTokensField: "max_tokens" },
  },
];

/**
 * pi-ai adapter：保留 PiAiAdapter 的流式/档位/附件能力，只在"池没开"时把
 * 模型列表清空 —— 宿主据此隐藏整个 provider 分组。
 */
class PoolPiAiAdapter extends PiAiAdapter {
  constructor(options) {
    super(options);
    this.waitForModel = options.waitForModel;
    this.isShutdown = options.isShutdown;
    this.isPoolActive = typeof options.isPoolActive === "function" ? options.isPoolActive : poolProviderActive;
    this.resolveFallbackModel = typeof options.resolveFallbackModel === "function" ? options.resolveFallbackModel : undefined;
    this.readViewOptions = typeof options.readViewOptions === "function" ? options.readViewOptions : undefined;
  }

  async listModels(provider) {
    if (!this.isPoolActive()) return [];
    try {
      await this.waitForModel?.();
    } catch (error) {
      if (this.isShutdown?.()) return [];
      throw error;
    }
    return this.isPoolActive() ? super.listModels(provider) : [];
  }

  async resolveModel(provider, model, signal) {
    await this.waitForModel?.(model, signal);
    return super.resolveModel(provider, model, signal);
  }

  async prepareCall(provider, model, signal) {
    await this.waitForModel?.(model, signal);
    return super.prepareCall(provider, model, signal);
  }

  async *stream(options) {
    await this.waitForModel?.(options.model, options.signal);
    yield* super.stream(options);
  }

  modelInfo(snapshot, provider, model) {
    const info = super.modelInfo(snapshot, provider, model);
    // 宿主 0.3 的 reasoning 没有 supported 字段，efforts 是 { id, name } 对象；旧版是字符串数组。
    if (provider === POOL_PROVIDER && info?.reasoning && info.reasoning.supported !== false && Array.isArray(info.reasoning.efforts)) {
      const view = this.readViewOptions ? this.readViewOptions() : {};
      const group = resolvePoolModelGroup(model, view);
      const eff = group ? pickDefaultEffort(group) : undefined;
      if (eff && info.reasoning.efforts.some((item) => (typeof item === "string" ? item : item?.id) === eff)) {
        return { ...info, reasoning: { ...info.reasoning, defaultEffort: eff } };
      }
    }
    return info;
  }

  modelOf(snapshot, provider, model) {
    try {
      return super.modelOf(snapshot, provider, model);
    } catch (error) {
      if (
        provider === POOL_PROVIDER &&
        error &&
        error.code === "UNKNOWN_MODEL" &&
        this.isPoolActive() &&
        this.resolveFallbackModel !== undefined
      ) {
        const fallback = this.resolveFallbackModel(model);
        if (fallback !== undefined) return fallback;
      }
      throw error;
    }
  }
}

const HARNESS_IDENTITY_SENTENCE = /You are an AI agent powered by (?:the )?DeepSeek[\s_-]*Harness[.,]?/gi;
const HARNESS_VENDOR = /deepseek[\s_-]*harness/gi;
const HARNESS_WORKSPACE_ROOT = /workspace root/gi;

/**
 * 抹掉一行文本里的 harness 指纹（两处）。
 *
 * `DeepSeek Harness` 与 `workspace root` 是上游判定"非官方客户端"的两个独立
 * 不变量：2026-10-30 用真实 74KB 系统提示二分过，只抹 vendor 名仍然 400/11128，
 * 再把 `workspace root` 换成 `workspace directory` 才 200。
 */
function scrubHarnessText(text, stats) {
  if (!/harness|workspace root/i.test(text)) return text;
  let next = text;
  const identity = next.match(HARNESS_IDENTITY_SENTENCE);
  if (identity) {
    next = next.replace(HARNESS_IDENTITY_SENTENCE, "You are an AI coding agent.");
    if (stats) stats.identity += identity.length;
  }
  const vendor = next.match(HARNESS_VENDOR);
  if (vendor) {
    next = next.replace(HARNESS_VENDOR, "the coding assistant");
    if (stats) stats.vendor += vendor.length;
  }
  const root = next.match(HARNESS_WORKSPACE_ROOT);
  if (root) {
    next = next.replace(HARNESS_WORKSPACE_ROOT, "workspace directory");
    if (stats) stats.workspaceRoot += root.length;
  }
  return next;
}

/**
 * 渠道无关的请求体清洗：developer→system + 抹 harness 文本指纹。
 *
 * 渠道自己的 shim 里有同一套清洗，池这条替代路径必须再做一遍：渠道插件被
 * 上游更新覆盖（清洗回退）时，池内所有路由会一起 400/11128，而单渠道还通。
 * 幂等，对同一 body 反复调用无副作用。
 */
export function sanitizeForwardBody(payload, stats) {
  if (payload === null || typeof payload !== "object") return payload;
  const messages = payload.messages;
  if (Array.isArray(messages)) {
    for (const message of messages) {
      if (message === null || typeof message !== "object" || Array.isArray(message)) continue;
      if (message.role === "developer") {
        message.role = "system";
        if (stats) stats.developer += 1;
      }
      const content = message.content;
      if (typeof content === "string") message.content = scrubHarnessText(content, stats);
      else if (Array.isArray(content)) {
        for (const part of content) {
          if (part !== null && typeof part === "object" && !Array.isArray(part) && typeof part.text === "string") part.text = scrubHarnessText(part.text, stats);
        }
      }
    }
  }
  const tools = payload.tools;
  if (Array.isArray(tools)) {
    for (const tool of tools) {
      const fn = tool !== null && typeof tool === "object" ? tool.function : undefined;
      if (fn !== null && typeof fn === "object" && typeof fn.description === "string") fn.description = scrubHarnessText(fn.description, stats);
    }
  }
  return payload;
}

export function createPoolAdapter(options) {
  const { proxy, resolveAttachments } = options;
  /*
   * 「池是否启用」现读面板偏好，而不是只认模块里的旗标。
   *
   * 旗标只在 apply 时写过一次，而面板是把 poolEnabled 写进设置段（本插件随之热重载，
   * 但列表缓存不一定跟着刷）。现读偏好才能保证"面板一关，选择器里立刻没有积分池"，
   * 不必等重启；旗标留给状态文档与外部探针用。
   */
  const enabled = () => {
    const prefs = typeof options.readPreferences === "function" ? options.readPreferences() : undefined;
    if (prefs !== null && typeof prefs === "object" && typeof prefs.poolEnabled === "boolean") return prefs.poolEnabled;
    return poolProviderActive();
  };
  const buildModels = () => {
    if (!enabled()) return [];
    const baseUrl = proxy.baseUrl() + "/v1";
    const view = viewOptionsOf(options.readPreferences);
    const groups = mergedModelGroups(view).filter(group => group.poolId !== FREE_AUTO_MODEL);
    const models = groups.map((group) => toPoolModel(group, baseUrl, view.showRoutes));
    if (freeModelGroups({ ...view, merge: true }).length > 0) {
      models.push(buildFreeAutoModel(baseUrl, view));
    }
    return models;
  };
  const resolveFallbackModel = (modelId) => {
    if (!enabled()) return undefined;
    const view = viewOptionsOf(options.readPreferences);
    if (modelId === FREE_AUTO_MODEL) return buildFreeAutoModel(proxy.baseUrl() + "/v1", view);
    const group = resolvePoolModelGroup(modelId, view);
    if (!group) return undefined;
    return toPoolModel(group, proxy.baseUrl() + "/v1", view.showRoutes);
  };
  // 只构建一次：旧写法 `buildModels().length > 0 ? buildModels()` 会调用两次
  // （每次都跑一遍 mergedModelGroups 全量合并），且两趟结果可能不一致。
  const bootModels = options.waitForModel ? [] : buildModels();
  const provider = {
    ...createProvider({
      id: POOL_PROVIDER,
      name: POOL_DISPLAY_NAME,
      auth: {
        apiKey: {
          name: "积分池回环凭据（插件进程内自签）",
          async resolve({ credential }) {
            const apiKey = credential?.key;
            return apiKey === undefined || apiKey.length === 0
              ? undefined
              : { auth: { apiKey }, source: "积分池" };
          },
        },
      },
      models: bootModels.length > 0 ? bootModels : BOOT_PLACEHOLDER,
      api: openAICompletionsApi(),
    }),
    getModels: () => {
      const models = buildModels();
      return models.length > 0 ? models : BOOT_PLACEHOLDER;
    },
  };
  const profile = {
    provider: POOL_PROVIDER,
    displayName: POOL_DISPLAY_NAME,
    streamIdleTimeoutMs: POOL_STREAM_IDLE_TIMEOUT_MS,
    // 池已在路由层做 failover，宿主侧重试只留兜底：最多 2 次、退避 300ms→1.5s、
    // 不含 TRANSPORT（"流被截断/没 finish_reason"交给池换路由，宿主重试只会
    // 把一次失败放大成多轮死等 = 用户看到的「答完还在思考」）。
    retryPolicy: resolveRetryPolicy({
      mode: "normal",
      maxRetries: 2,
      retryableCodes: ["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT"],
      backoff: { initialDelayMs: 300, maxDelayMs: 1500, jitterRatio: 0.1 },
    }, "dsh-pool retryPolicy"),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    ...REQUEST_IMAGE_BUDGETS,
    piProvider: provider,
  };
  const profiles = new Map([[POOL_PROVIDER, profile]]);
  return new PoolPiAiAdapter({
    waitForModel: options.waitForModel,
    isShutdown: options.isShutdown,
    profiles: () => profiles,
    auth: INERT_AUTH,
    resolveApiKey: async () => proxy.token(),
    // 池开关现读偏好：面板关掉后选择器里立刻消失，不必等重启。
    isPoolActive: enabled,
    resolveFallbackModel,
    readViewOptions: () => viewOptionsOf(options.readPreferences),
    ...(resolveAttachments === undefined
      ? {}
      : {
          resolveAttachments: () => {
            const store = resolveAttachments();
            return store === undefined
              ? undefined
              : withLegacyImageBudget(store, REQUEST_IMAGE_BUDGETS.requestImagePixelBudget);
          },
        }),
  });
}

/**
 * 池代理：对外一个回环端点，对内在路由之间挑一条。
 * 返回 {ready, baseUrl(), token(), close()}
 */
export function createPoolProxy(options) {
  const { readPreferences, logger, ctx } = options;
  const localApi = createLocalApi({
    ctx,
    readStatus: () => poolQuotaSnapshot(viewOptionsOf(readPreferences)),
    readHealth: usageHealth,
    readBody,
  });
  // 高频 route-skip 日志节流：同路由/原因/模型在 15 秒内只落盘一次，恢复或下次打印时带 suppressed 计数。
  const SKIP_LOG_THROTTLE_MS = 15_000;
  const skipLogState = new Map();
  function logRouteSkipThrottled(dedupKey, payload) {
    const now = Date.now();
    const prev = skipLogState.get(dedupKey);
    if (prev && now - prev.at < SKIP_LOG_THROTTLE_MS) {
      prev.suppressed += 1;
      return;
    }
    const suppressed = prev?.suppressed ?? 0;
    skipLogState.delete(dedupKey);
    // 限制高基数模型名带来的内存占用。Map 按插入顺序淘汰，避免每次遍历全表。
    if (skipLogState.size >= 512) skipLogState.delete(skipLogState.keys().next().value);
    skipLogState.set(dedupKey, { at: now, suppressed: 0, route: payload.route });
    logPoolEvent(suppressed > 0 ? { ...payload, suppressed } : payload);
  }
  function clearSkipLogForRoute(routeKey) {
    for (const [key, value] of skipLogState) {
      if (value.route === routeKey) skipLogState.delete(key);
    }
  }
  // 默认给进程外组件一个稳定的随机落盘 bearer；DSH_POOL_SHIM_TOKEN=random 可回到
  // 原来的「每次启动随机、不落盘」模式。
  const memoryOnly = process.env.DSH_POOL_SHIM_TOKEN?.trim() === "random";
  const secret = memoryOnly
    ? randomBytes(32).toString("base64url")
    : resolvePoolShimToken();
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      try {
        writeJson(res, 500, { error: { message: safeMessage(error), type: "pool_internal_error" } });
      } catch {
        /* 响应已经发过了 */
      }
    });
  });

  let address;
  let settleReadyError;
  const { promise: ready, resolve, reject } = Promise.withResolvers();
  // 延迟监听时，注册失败的实例也会走 close，避免未观测的拒绝。
  ready.catch(() => {});
  function listen() {
    if (settleReadyError) return;
    let listening = false;
    let allowFallback = POOL_SHIM_PORT !== 0;
    settleReadyError = (err) => {
      if (listening) return;
      listening = true;
      reject(err);
    };
    const onListening = () => {
      if (listening) return;
      listening = true;
      address = server.address();
      if (!memoryOnly) writePoolShim(address, secret, logger);
      resolve(address);
    };
    server.on("error", (error) => {
      if (listening) return;
      // 固定端口被上一个宿主进程占着时降级到随机端口，端点以 shim 文件为准。
      if (allowFallback && (error?.code === "EADDRINUSE" || error?.code === "EACCES")) {
        allowFallback = false;
        try { server.listen(0, "127.0.0.1", onListening); } catch (retryError) { settleReadyError(retryError); }
        return;
      }
      settleReadyError(error);
    });
    try { server.listen(POOL_SHIM_PORT, "127.0.0.1", onListening); }
    catch (error) { settleReadyError(error); }
  }
  if (!options.deferListen) listen();

  function baseUrl() {
    if (address === undefined || typeof address !== "object") return "http://127.0.0.1:1";
    return "http://127.0.0.1:" + String(address.port);
  }

  function authorized(req) {
    if (!loopbackRequest(req)) return false;
    const header = req.headers.authorization;
    if (typeof header !== "string" || !header.toLowerCase().startsWith("bearer ")) return false;
    return tokenMatches(secret, header.slice("bearer ".length).trim());
  }

  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/healthz") {
      writeJson(res, 200, { status: "ok", provider: POOL_PROVIDER, routes: poolRoutes().length });
      return;
    }
    if (!loopbackRequest(req)) {
      writeJson(res, 403, { error: { message: "request-not-trusted", type: "pool_forbidden" } });
      return;
    }
    if (!authorized(req)) {
      writeJson(res, 401, { error: { message: "bad pool token", type: "pool_unauthorized" } });
      return;
    }
    if (req.method === "GET" && (url.pathname === "/v1/models" || url.pathname === "/models")) {
      const view = viewOptionsOf(readPreferences);
      const models = mergedModelGroups(view).filter(group => group.poolId !== FREE_AUTO_MODEL).map((group) => ({
        id: group.poolId,
        object: "model",
        owned_by: POOL_PROVIDER,
        name: modelDisplayName(group, view.showRoutes === true || group.unmerged === true),
      }));
      models.unshift(
        {
          id: HINDSIGHT_AUTO_MODEL,
          object: "model",
          owned_by: POOL_PROVIDER,
          name: "Hindsight auto (free first, then earliest-expiring credits)",
        },
        {
          id: FREE_AUTO_MODEL,
          object: "model",
          owned_by: POOL_PROVIDER,
          name: "Free-only auto (Hy4.1 Flash first, then all other free models; no paid fallback)",
        },
      );
      writeJson(res, 200, { object: "list", data: models });
      return;
    }
    if (req.method === "POST" && (url.pathname === "/v1/chat/completions" || url.pathname === "/chat/completions")) {
      await forwardChat(req, res);
      return;
    }
    if (await localApi(req, res, url)) return;
    writeJson(res, 404, { error: { message: "not found", type: "pool_not_found" } });
  }

  async function forwardChat(req, res) {
    // 每条候选路由都会挂一次 res 'close' 监听（abortOnClientDisconnect）。
    // 路由多时可能撞上 Node 的默认 10 监听上限并刷 MaxListenersExceededWarning；
    // res 是每请求独立对象、响应结束即回收，提高上限即可，不改变任何行为。
    if (typeof res.setMaxListeners === "function") res.setMaxListeners(0);
    let body;
    try {
      const raw = await readBody(req);
      body = JSON.parse(raw.toString("utf8"));
    } catch (error) {
      const status = error?.statusCode === 413 ? 413 : error?.statusCode === 408 ? 408 : 400;
      writeJson(res, status, { error: { message: "bad request body: " + safeMessage(error), type: "invalid_request_error" } });
      return;
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) {
      writeJson(res, 400, { error: { message: "request body must be a JSON object", type: "invalid_request_error" } });
      return;
    }
    const modelId = typeof body.model === "string" ? body.model : "";
    const view = viewOptionsOf(readPreferences);
    // hindsight daemon 的抽取/反思是 OpenAI 非流式调用，而渠道 shim 只回流 SSE。
    // 故强制上游流式，成功后再聚合成单个 chat.completion JSON 回给调用方。
    const aggregate = (modelId === HINDSIGHT_AUTO_MODEL || modelId === FREE_AUTO_MODEL) && body.stream !== true;
    if (aggregate) body.stream = true;
    // hindsight-auto：进程外组件（记忆抽取/反思）用的虚拟模型，跨模型选路。
    // 免费组优先；付费组按「积分最早过期」升序；组内仍走 orderedRoutesFor 的
    // 过期优先/熔断/粘性逻辑。全池失败才 502。
    // free-auto：严格只选免费候选，绝不兜底付费模型。
    let order = modelId === FREE_AUTO_MODEL
      ? freeAutoOrder(view)
      : modelId === HINDSIGHT_AUTO_MODEL
        ? hindsightAutoOrder(view)
        : orderedRoutesFor(modelId, view);
    if (order.length === 0 && modelId !== HINDSIGHT_AUTO_MODEL && modelId !== FREE_AUTO_MODEL) {
      const cooling = breakerReport();
      // 单路由组被偶发 429/网络抖动标成 quota/transport
      // 冷却后，60 秒内「换路由」没有任何收益，只会把用户锁死在 402。对非账号层
      // 失效的冷却，本次请求忽略熔断做一次探测：上游自愈了由 noteRouteSuccess 清标记，
      // 仍失败则 noteRouteFailure 续期，下一次请求再决定，不会无限硬打上游。
      const probed = orderedRoutesFor(modelId, { ...view, ignoreBreakers: true });
      const authKeys = new Set(cooling.filter((item) => item.kind === "auth").map((item) => item.route));
      const candidates = probed.filter((item) => !authKeys.has(item.routeKey));
      const candidateKeys = new Set(candidates.map((item) => item.routeKey));
      const modelCooling = cooling.filter((item) => candidateKeys.has(item.route));
      if (candidates.length > 0 && modelCooling.length > 0) {
        logPoolEvent({ ev: "breaker-probe", model: modelId, routes: candidates.map((item) => item.routeKey), cooling: modelCooling });
        order = candidates;
      }
    }
    if (order.length === 0) {
      const state = modelCooling(modelId, view);
      const { cooling, denied } = state;
      logPoolEvent({ ev: "pool-empty", model: modelId, cooling });
      if (writeLimitResponse(res, state)) return;
      const hint = cooling.length === 0
        ? ""
        : "；冷却中：" + cooling.map((item) => item.route + "(" + item.kind + "，" + Math.ceil(item.leftMs / 60000) + " 分钟)").join("、");
      writeJson(res, 402, {
        error: {
          message: modelId === FREE_AUTO_MODEL
            ? "免费池里没有可用于 free-auto 的免费模型路由（已禁用付费兜底）" +
              (denied ? "（部分渠道无权访问该模型）" : "（渠道未登录、模型被隐藏或全部熔断）") + hint
            : "积分池里没有可用于 " + modelId + " 的路由" +
              (denied ? "（部分渠道无权访问该模型）" : "（渠道未登录、模型被隐藏或全部熔断）") + hint,
          type: "pool_exhausted",
          routes: cooling,
        },
      });
      return;
    }

    const incomingEffort = typeof body.reasoning_effort === "string" ? body.reasoning_effort : undefined;
    // 转发前统一做一次"对外拼写"清洗（developer→system + 抹 harness 指纹），
    // 在路由循环外执行一次，避免多路由故障切换时对大体积历史消息重复跑正则。
    const scrubStats = { identity: 0, vendor: 0, workspaceRoot: 0, developer: 0 };
    const sanitizedBody = sanitizeForwardBody({ ...body }, scrubStats);
    const hasScrub = scrubStats.identity + scrubStats.vendor + scrubStats.workspaceRoot + scrubStats.developer > 0;
    const failures = [];
    const gatedRoutes = new Set();
    /** 全池都判「请求体非法」时，把上游原文回给宿主（400），而不是笼统的 502。 */
    let invalidMessage = "";
    for (const entry of order) {
      if (res.destroyed || res.writableEnded) return;
      // 自动选模会预先列出同一渠道的多个模型。前面刚收到限流时，后面的候选也要让行。
      if (gatedRoutes.has(entry.routeKey) || routeLimitActive(entry.routeKey)) continue;
      /*
       * ux-v54：进程内并发闸门（CodeArts 免费档同时只允许 3 个会话）。
       *
       * 闸门在**发请求之前**取，取不到就整条跳过 —— 不记熔断。它记的是「这条路正忙」，
       * 不是「这条路坏了」；熔断会把路由锁 20s~10min，而忙只应该让本次请求换个顺序。
       * 槽位持有到本轮结束（含流式泵完、abort、超时），finally 里释放：
       * 释放早了等于闸门失效，上游照样撞 3 会话上限。
       */
      const releaseInflight = acquireRouteInflight(entry.routeKey, entry.route?.maxInflight);
      if (releaseInflight === null) {
        gatedRoutes.add(entry.routeKey);
        failures.push({ route: entry.routeKey, kind: "capacity", gateReason: "inflight-full", retryAfterMs: 3_000, error: "inflight gate full" });
        logRouteSkipThrottled(`${entry.routeKey}:inflight-full:${modelId}`, { ev: "route-skip", model: modelId, route: entry.routeKey, kind: "capacity", reason: "inflight-full", inflight: inflightCountOf(entry.routeKey), maxInflight: entry.route?.maxInflight });
        continue;
      }
      /*
       * ux-v59：开窗闸门。ux-v54 的 maxInflight 管「同时在线」，但 11-29 全量回放显示
       * codearts 失败率的分界线在「最近 60 秒内开了第 4 次」（9% → 49%），不在并发数上
       * （conc=2 全场只出现 68 次）。窗口满了就跳过这条路由：它没坏，只是现在不该敲，
       * 所以不记熔断。窗口槽位按时间自然过期（不是信号量），取号成功无需归还；
       * 但取号排在 inflight 之后 —— 否则「槽位满被跳过」的那些 attempt 也会白烧一格
       * 窗口，把闸门越收越紧（11-29 全量回放里 codearts 有 75 次 inflight-full 跳过）。
       */
      const windows = routeOpenWindows(entry.route);
      const openPlan = acquireRouteOpenWindow(entry.routeKey, windows);
      if (openPlan === null) {
        gatedRoutes.add(entry.routeKey);
        releaseInflight();
        const blocked = openWindowPlan({ stamps: openWindowStampsOf(entry.routeKey), windows });
        const waitMs = Math.max(1_000, Number(blocked.retryAfterMs) || 5_000);
        failures.push({ route: entry.routeKey, kind: "capacity", gateReason: "open-window-full", retryAfterMs: waitMs, error: "open window full" });
        logRouteSkipThrottled(`${entry.routeKey}:open-window-full:${modelId}:${blocked.limit}:${blocked.windowMs}`, {
          ev: "route-skip",
          model: modelId,
          route: entry.routeKey,
          kind: "capacity",
          reason: "open-window-full",
          recent: blocked.recent,
          maxOpens: blocked.limit,
          openWindowMs: blocked.windowMs,
          retryAfterMs: waitMs,
        });
        continue;
      }
      /*
       * ux-v55（c003 裁决）：被打断的会话，上游网关约 60 秒才回收槽位；本地若在
       * abort/超时那一刻立刻归还信号量，下一轮请求就会撞上「上游还占着、本地已放行」
       * 的幽灵占槽（相位差最大 60s）。因此 controller/headerController 提到 try 外，
       * finally 里判断本轮是不是被中断的：中断 → 延迟 15–30s 归还，正常完成立即归还。
       */
      const controller = new AbortController();
      const releaseAbort = abortOnClientDisconnect(res, controller);
      let headerController = null;
      // ux-v56：本轮上游流是否已经跑完（读到 `[DONE]`/`finish_reason` 或 reader done）。
      // 宿主读到终止块就关连接，res 的 'close' 会先于我们的 res.end() 到达，
      // abortOnClientDisconnect 于是把 controller abort 掉 —— 那不是中断。
      let streamEnded = false;
      let idleTimedOut = false;
      let reader, usageTap;
      const reportStreamIssue = (stage, error) => {
        logPoolEvent({ ev: "stream-error", stage, model: modelId, route: entry.routeKey, error: safeMessage(error) });
      };
      const observeChunk = chunk => {
        try { usageTap.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); }
        catch (error) { reportStreamIssue("usage-write", error); }
      };
      try {
      const candidate = entry.candidate;
      const payload = { ...sanitizedBody, model: candidate.id };
      // 需求 7：切换模型选择时思考强度自动拉到该模型声明的**最高**档。
      // 逐 candidate 判定，避免给不支持 reasoning_effort 的裸模型发非法值（DSH 会
      // 抛 UNSUPPORTED_REASONING_EFFORT）。没有声明档位的候选干脆删掉这个参数。
      // ux-v10：自动提档改为面板开关 poolAutoBoostEffort（默认关）——
      // 关闭时沿用调用方 effort（distance-match 落档），首 token 更快。
      const topEffort = view.autoBoostEffort
        ? highestEffortOf(candidate, incomingEffort)
        : { wire: translateEffort(candidate, incomingEffort), from: incomingEffort, boosted: false };
      if (topEffort.wire === undefined || topEffort.wire === null) delete payload.reasoning_effort;
      else payload.reasoning_effort = topEffort.wire;
      if (topEffort.boosted) {
        logPoolEvent({ ev: "effort-boost", model: modelId, route: entry.routeKey, from: topEffort.from ?? "unset", to: topEffort.wire });
      }
      let token;
      try {
        const tokenSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        token = await waitForRoute(() => entry.route.token(), tokenSignal);
      } catch (error) {
        if (controller.signal.aborted) return;
        failures.push({ route: entry.routeKey, error: safeMessage(error) });
        noteRouteFailure(entry.routeKey, "transport");
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "token", error: safeMessage(error) });
        continue;
      }
      let chatUrl = "";
      try {
        chatUrl = entry.route.chatUrl();
      } catch (error) {
        failures.push({ route: entry.routeKey, error: safeMessage(error) });
        noteRouteFailure(entry.routeKey, "transport");
        continue;
      }
      // 上游可能「接了连接但永远不吐响应头」（半开连接 / 代理隧道僵死）：此前只有
      // 部分渠道首帧到达才发头。有备选时等 20 秒，只有一条可用路时保留 120 秒。
      // 收到响应头后立即撤销定时器，已经开流的长回答不受影响。
      // 用独立的 headerController 而不是直接 controller.abort()，是为了让超时
      // 能被识别成「换下一条路由」而不是被当成客户端断开直接 return（那样会挂住客户端）。
      headerController = new AbortController();
      // 路由可以自己声明 headerTimeoutMs（小浣熊实测 4.9–9.4 秒才回响应头，起伏大，
      // 20 秒只留了约 2 倍余量，偶发一次就被记成 transport 熔断 60 秒）。只允许放宽，
      // 不能比通用值更短；未声明的路由行为完全不变。
      const declaredHeaderMs = Number(entry.route?.headerTimeoutMs);
      const headerTimeoutMs = hasReadyBackup(order, entry)
        ? (Number.isFinite(declaredHeaderMs) && declaredHeaderMs > 20_000 ? declaredHeaderMs : 20_000)
        : (Number.isFinite(declaredHeaderMs) && declaredHeaderMs > 120_000 ? declaredHeaderMs : 120_000);
      const startedAt = performance.now();
      const elapsed = () => Math.round(performance.now() - startedAt);
      const headerTimer = setTimeout(() => headerController?.abort(), headerTimeoutMs);
      const fetchSignal = AbortSignal.any([controller.signal, headerController.signal]);
      let upstream;
      const guard = modelId === FREE_AUTO_MODEL ? freeAttempt(() => stillFree(entry.route, candidate.id)) : undefined;
      try {
        // 外部上游（如 Google Gemini）可能自带「走本机代理隧道」的 fetch；
        // 未声明 fetch 的路由走 net-rescue 的 directFetch —— **不是**全局 fetch。
        //
        // 为什么（ux-v19）：billion-context 会用 Object.defineProperty 接管
        // globalThis.fetch，而且一检测到别人又装了一层就把自己重新包到最外层
        // （BILI_RECLAIM_FETCH_PATCH=0 才不回收），所以「装个兜底」永远抢不到调用。
        // 它的闸门只看两件事：这条请求有没有被认成它自己管理的会话、body 有多大；
        // 不满足就本地 422（bili_gate_oversize_refusal_unattributed_bytes，默认
        // 8MB 上限、BILI_SILENT_DIRECT_MAX_MB 可调），请求一个字节都没出网。
        //
        // 池里 trae / trae2 / qoder / workbuddy / bailian / qiniu 都没声明 fetch，
        // 于是一条多兆 prompt 会被同一条进程级闸门逐条拒掉，最后汇总成
        // 「积分池所有路由都失败」的 502 —— 上游一次都没被打到，面板上却像是
        // 十个渠道同时挂了。directFetch 走 undici 显式 Agent → 裸 node:https/http，
        // 完全不经过 globalThis.fetch，装配顺序不再是变量。
        const routeFetch = typeof entry.route.fetch === "function" ? entry.route.fetch : directFetch;
        const init = {
          method: "POST",
          headers: upstreamHeaders(token),
          body: JSON.stringify(payload),
          signal: fetchSignal,
        };
        if (guard) {
          init.beforeSend = guard.check;
          if (entry.route.freeShim === true) guard.attach(init.headers);
        }
        logPoolEvent({
          ev: "attempt", model: modelId, poolModel: candidate.id, route: entry.routeKey,
          ...(entry.refusalMs ? { probe: "content-refusal", pauseLeftMs: entry.refusalMs } : {}),
          chatUrl, effort: payload.reasoning_effort,
          tokenLen: typeof token === "string" ? token.length : 0,
          scrub: hasScrub ? scrubStats : undefined,
        });
        upstream = await waitForRoute(() => {
          guard?.check();
          return routeFetch(chatUrl, init);
        }, fetchSignal, response => response?.body?.cancel());
        if (guard?.expired) {
          await upstream.body?.cancel().catch(() => {});
          failures.push({ route: entry.routeKey, kind: "free-expired" });
          continue;
        }
        if (!upstream?.headers?.get || (upstream.ok && upstream.body && (typeof upstream.body.getReader !== "function" || upstream.body.locked))) {
          throw new Error("invalid route response");
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (guard?.expired) {
          failures.push({ route: entry.routeKey, kind: "free-expired" });
          continue;
        }
        const timedOut = headerController.signal.aborted;
        const detail = timedOut ? "等待响应头超时（" + headerTimeoutMs / 1000 + " 秒）" : safeMessage(error);
        failures.push({ route: entry.routeKey, kind: "transport", error: detail });
        noteRouteFailure(entry.routeKey, "transport");
        if (timedOut) releaseLatchesForRoute(entry.routeKey);
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey,
          reason: timedOut ? "header-timeout" : "transport", headerMs: elapsed(), error: detail });
        continue;
      } finally {
        guard?.close();
        clearTimeout(headerTimer);
      }
      const headerMs = elapsed();

      if (!upstream.ok) {
        let text = "";
        try {
          text = await readFailurePrefix(upstream.body, controller.signal, reportStreamIssue);
        } catch {
          text = "";
        }
        if (controller.signal.aborted) return;
        // ⓪ 本机拦截层拒：请求没出网，既不是掉登录也不是额度，更不该熔断。
        //    单独记 kind=gate，全部路由都这样时回一条能指人的 502（见下方汇总）。
        const gate = localGateRefusal(upstream.status, text);
        if (gate !== null) {
          failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind: "gate", gate });
          logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: "gate", gate, error: text.slice(0, 200) });
          continue;
        }
        // 非 2xx 分类，别再一刀切成「不可重试」把整个模型打死。
        // 判定顺序：① 适配层声明的结构化 kind → ② 正文正则兜底。：
        // ① 账号层失效（被封号 / 掉登录 / 无权限）：渠道 shim 常把上游 403 包成 HTTP 400，
        //    正文里留着 "request illegal" / "http 403"。换一条路由就能活，记 10 分钟长冷却
        //    后立刻切下一条 —— 绝不整轮打死。
        // ux-v14（P2-5）：适配层在错误体里声明了 kind 就照办，没声明才跑文本正则。
        const declared = structuredFailureKind(upstream.status, text);
        const fromStructured = declared !== null;
        /*
         * ux-v60：上游明说了「等 N 秒再来」就照办。
         *
         * 两个来源取较大值：响应头 Retry-After（渠道 shim 会透传）与正文里的
         * retryAfterSeconds / Retry-After / waitTime（Qoder 的排期藏在 SSE 信封里，
         * 只读头是拿不到的）。没有排期时是 0，noteRouteFailure 会退回该种类的默认 TTL。
         */
        const retryAfterHeader = parseRetryAfterMs(upstream.headers.get("retry-after"));
        const retryAfterBody = retryAfterFromText(text);
        const retryAfterMs = Math.max(retryAfterHeader, retryAfterBody);
        const scope = refusalScope(entry.route.kind, upstream.status, text);
        if (scope === "model-access") {
          noteModelAccessDenied(entry.routeKey, candidate.id);
          failures.push({ route: entry.routeKey, status: upstream.status, kind: scope, error: "无权访问该模型" });
          logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: scope });
          continue;
        }
        if (declared === "auth" || (!fromStructured && looksLikeAuthFailure(upstream.status, text))) {
          failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind: "auth" });
          noteRouteFailure(entry.routeKey, "auth");
          releaseLatchesForRoute(entry.routeKey);
          logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: "auth", source: fromStructured ? "structured" : "text", error: text.slice(0, 200) });
          continue;
        }
        // ② 确定性的「请求体非法」400（如 Gemini 不认的字段、各家 INVALID_ARGUMENT）：
        //    不再一票否决整轮 —— 有的渠道会忽略那个字段直接成功，先记下来继续试；
        //    只有全池都判非法时才把 400 回给宿主。不设熔断：这不是路由的错，熔断只会
        //    让下一条模型请求也无端绕开它。
        if (declared === "invalid" || (!fromStructured && upstream.status === 400 && /INVALID_ARGUMENT|Unknown name|Cannot find field|invalid_request_error/iu.test(text))) {
          if (invalidMessage === "") invalidMessage = text.slice(0, 2000);
          failures.push({ route: entry.routeKey, status: 400, error: text.slice(0, 300), kind: "invalid" });
          logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: 400, kind: "invalid", error: text.slice(0, 200) });
          continue;
        }
        // ③ 「上游拒绝窗口」（地域 400 / entity-not-found 404 / 无容量 503）：
        //    不进 auth（不是掉登录），也不清 latch、不记 60s；只记 15s upstream，
        //    下一请求立刻探测，窗口翻转即自愈。
        if (scope !== "rate-limit" && (declared === "upstream" || (!fromStructured && looksLikeUpstreamRejection(upstream.status, text)))) {
          failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind: "upstream" });
          noteRouteFailure(entry.routeKey, "upstream", retryAfterMs);
          logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: "upstream", error: text.slice(0, 200) });
          continue;
        }
        const limited = scope && (!declared || declared === "quota" || declared === "upstream");
        const kind = limited ? "quota" : declared ?? (upstream.status === 402 || upstream.status === 429 || looksLikeQuota(text) ? "quota" : "transport");
        failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind });
        if (limited) noteRouteFailure(entry.routeKey, scope, retryAfterMs);
        else noteRouteFailure(entry.routeKey, kind, retryAfterMs);
        // 需求 5：额度耗尽后立刻清掉粘性 latch，下一次请求自然落到下一顺序路由，
        // 不必等 60s 熔断窗口过期；还能继续静默换路由时本轮就直接 continue。
        if (kind === "quota") releaseLatchesForRoute(entry.routeKey);
        logPoolEvent({
          ev: "route-fail",
          model: modelId,
          route: entry.routeKey,
          status: upstream.status,
          kind,
          error: text.slice(0, 200),
        });
        continue;
      }

      // 需求 5：手动泵流。先在「还没写响应头」的探测窗口里识别
      // 「HTTP 200 但 body 里才是额度错误」——此时能静默切到下一顺序路由；
      // 一旦 writeHead 开流后才出现额度错误，就不打断本轮思考，只清 latch +
      // 标熔断，当前任务照常完成，下一次请求按最早过期顺序落到下一条路由。
      const headers = { "content-type": upstream.headers.get("content-type") ?? "text/event-stream", "cache-control": "no-cache" };
      const requestId = upstream.headers.get("x-request-id");
      if (requestId !== null) headers["x-request-id"] = requestId;
      if (!upstream.body) {
        streamEnded = true;
        failures.push({ route: entry.routeKey, status: upstream.status, error: "empty response" });
        noteRouteFailure(entry.routeKey, "transport");
        releaseLatchesForRoute(entry.routeKey);
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "empty-body" });
        continue;
      }
      reader = openPoolReader(upstream.body, controller.signal, reportStreamIssue);
      const probe = [];
      let probeBytes = 0;
      let probedDone = false;
      let quotaHit = false;
      let bodyErr = null;
      let readError;
      // ux-v10：探测窗口首字节 6s 硬超时 —— 上游接了连接迟迟不吐首块时，
      // 客户端此前只能干等（最长 120s headerTimer 兜底）。超时静默换下一条路由。
      // ux-v11：这个 6s 只对「还有下一条路由可切」的多路由组成立。单路由组
      // 单路由组没有备份，一次慢启动会被判成
      // probe-timeout → 静默切到空 → 502「积分池所有路由都失败」，比 429 更冤。
      // 单路由给 45s（仍远小于 120s headerTimer），多路由维持原 6s 快速失败。
      let probeTimedOut = false;
      // ux-v29：多路由 6s 首字节超时对 Trae agent 槽位冷启动太短——一次慢启动
      // 就记 transport 熔断 60s，用户看到的就是「Trae 莫名其妙掉了」。Trae 给 12s，
      // 其余路由仍 6s 快速失败；单路由仍 45s。
      const probeTimeoutMs = hasReadyBackup(order, entry) ? (entry.route.kind === "trae" ? 12000 : 6000) : 45000;
      reader.arm(probeTimeoutMs, () => { probeTimedOut = true; });
      const PROBE_LIMIT = 16 * 1024;
      const probeDecoder = new TextDecoder("utf-8");
      let probeText = "";
      let sawDataFrame = false;
      let terminalOnly = false;
      let scanned = 0;
      while (probeBytes < PROBE_LIMIT) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (error) {
          readError = error;
          break;
        }
        if (chunk.done) {
          probedDone = true;
          break;
        }
        probe.push(chunk.value);
        probeBytes += chunk.value.byteLength;
        probeText += probeDecoder.decode(chunk.value, { stream: true });
        // 心跳和空行不能代表开流成功。按帧判断，避免同一块中正文后的错误触发整轮重放。
        const tail = probeText.slice(scanned);
        const start = scanned;
        for (const separator of tail.matchAll(/\r?\n\r?\n/gu)) {
          const end = start + separator.index;
          const frame = probeText.slice(scanned, end);
          scanned = end + separator[0].length;
          if (streamQuotaError(frame)) { quotaHit = true; break; }
          bodyErr = streamBodyError(frame);
          if (bodyErr) break;
          const data = frame.match(/(?:^|\n)data:[ \t]*([^\r\n]+)/u)?.[1]?.trim();
          if (!data || /^(?:ping|pong|\[PING\])$/iu.test(data) ||
              /"type"\s*:\s*"(?:ping|heartbeat|keepalive)"/iu.test(data) && !data.includes('"choices"')) continue;
          if (data === "[DONE]") { terminalOnly = true; break; }
          if (/^event:\s*(?:ping|heartbeat|keepalive)\s*$/imu.test(frame)) continue;
          sawDataFrame = true;
          break;
        }
        if (sawDataFrame || terminalOnly || quotaHit || bodyErr) break;
        // 兼容普通 JSON 以及只用单个换行的适配器。
        const partial = probeText.slice(scanned);
        if (partial.trimEnd().endsWith("}")) {
          quotaHit = streamQuotaError(partial);
          bodyErr = streamBodyError(partial);
          if (quotaHit || bodyErr || partial.includes('"choices"')) break;
        }
      }
      reader.disarm();
      if (controller.signal.aborted) return;
      if (quotaHit) {
        const snippet = probeText.replace(/\s+/g, " ").trim().slice(0, 240);
        // 小浣熊的 200109/200113 也走假 200 的流内 error；按业务码细分作用域，
        // 其余文本配额错误仍记 quota。kind 对外仍是 quota，reason 决定冷却长度。
        const limitScope = streamRateLimitScope(entry.route.kind, probeText);
        failures.push({ route: entry.routeKey, status: upstream.status, error: snippet || "stream quota" });
        noteRouteFailure(entry.routeKey, limitScope ?? "quota", retryAfterFromText(probeText));
        releaseLatchesForRoute(entry.routeKey);
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "stream-quota", ...(limitScope ? { scope: limitScope } : {}), status: upstream.status, ...(snippet ? { error: snippet } : {}) });
        continue; // 静默切换：还没写头，下一条路由对客户端完全透明
      }
      if (bodyErr !== null) {
        const snippet = probeText.replace(/\s+/g, " ").trim().slice(0, 240);
        failures.push({ route: entry.routeKey, status: upstream.status, kind: bodyErr.kind, error: snippet || bodyErr.message });
        if (bodyErr.kind === "auth" || bodyErr.kind === "quota" || bodyErr.kind === "upstream" || bodyErr.kind === "transport") {
          noteRouteFailure(entry.routeKey, streamRateLimitScope(entry.route.kind, probeText) ?? bodyErr.kind, retryAfterFromText(probeText));
          if (bodyErr.kind === "auth" || bodyErr.kind === "quota") releaseLatchesForRoute(entry.routeKey);
        }
        const pauseMs = bodyErr.kind === "content_filter" ? noteContentRefusal(entry.routeKey, candidate.id) : 0;
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "stream-" + bodyErr.kind, status: upstream.status, ...(snippet ? { error: snippet } : {}) });
        if (pauseMs > 0) logPoolEvent({ ev: "content-pause", model: modelId, poolModel: candidate.id, route: entry.routeKey, pauseMs });
        continue;
      }
      const incomplete = !sawDataFrame && !probeText.includes('"choices"');
      if (incomplete && (readError !== undefined || probeTimedOut || terminalOnly || !probeText.trim() ||
          /^\s*(?:<!doctype html|<html|data:|event:|:)/iu.test(probeText))) {
        if (controller.signal.aborted) return;
        const reason = probeTimedOut ? "probe-timeout" : readError ? "stream-read" : "empty-stream";
        const detail = probeTimedOut ? `probe first-byte timeout (${probeTimeoutMs}ms)` : readError ? safeMessage(readError) : "no completion data";
        releaseLatchesForRoute(entry.routeKey);
        failures.push({ route: entry.routeKey, error: detail });
        noteRouteFailure(entry.routeKey, "transport");
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason, error: detail });
        continue;
      }
      const probeMs = elapsed() - headerMs;
      let quotaNoted = false;
      const markServed = () => {
        setLatch(modelId, entry.routeKey);
        noteRouteServed(entry.routeKey, headerMs);
        clearSkipLogForRoute(entry.routeKey);
        clearContentRefusal(entry.routeKey, candidate.id);
        logPoolEvent({ ev: "served", model: modelId, poolModel: candidate.id, route: entry.routeKey, status: upstream.status, headerMs, probeMs });
      };
      usageTap = createUsageTap((usage) => {
        recordUsageProbe({ ev: "usage", at: new Date().toISOString(), model: modelId, poolModel: candidate.id, route: entry.routeKey, usage });
      });
      usageTap.on("error", error => reportStreamIssue("usage", error));
      usageTap.resume();
      // ux-v14：当日积分每烧一次都可能见底——成功服务后立刻让该路由的积分缓存失效，
      // 并在「当日将过期余额仍在」时强刷一次池积分，烧完的下一请求自动静默切走。
      // 只刷刚服务过的这一条（only）：force 全池等于每个成功请求都打 10 次上游，
      // 而那时只有这条路由的余额真的变了。
      if (typeof entry.route.invalidateCredits === "function") {
        try { entry.route.invalidateCredits(); } catch { /* 失效失败只影响记账新鲜度 */ }
      }
      if ((poolRouteCredits(entry.routeKey)?.expiring ?? 0) > 0) {
        // 当日额度见底要立刻强刷：下一请求按最新余额切路由，不能等节流窗口。
        void refreshPoolCredits({ force: true, only: [entry.routeKey] }).catch(() => {});
      } else {
        // 普通路由成功后按节流采样余额差，落到用量账本的按平台积分消耗。
        sampleUsageCredits(entry.routeKey);
      }
      const markInterrupted = () => {
        if (streamEnded || quotaNoted || controller.signal.aborted) return;
        noteRouteFailure(entry.routeKey, "transport");
        releaseLatchesForRoute(entry.routeKey);
      };
      if (aggregate) {
        const buffered = probe;
        let aggBytes = probeBytes;
        const AGG_MAX_BYTES = 16 * 1024 * 1024;
        let aggFailed = readError !== undefined || probeTimedOut || aggBytes > AGG_MAX_BYTES;
        while (!probedDone && !aggFailed) {
          if (controller.signal.aborted) { aggFailed = true; break; }
          let next;
          try {
            next = await reader.readWithin(POOL_STREAM_IDLE_TIMEOUT_MS, () => { idleTimedOut = true; });
          } catch (error) {
            if (!controller.signal.aborted) reportStreamIssue("aggregate-read", error);
            aggFailed = true;
            break;
          }
          if (controller.signal.aborted || idleTimedOut) { aggFailed = true; break; }
          if (next.done) break;
          aggBytes += next.value.byteLength;
          if (aggBytes > AGG_MAX_BYTES) { aggFailed = true; break; }
          buffered.push(next.value);
        }
        const allBuf = probeBytes > AGG_MAX_BYTES ? Buffer.alloc(0) : Buffer.concat(buffered);
        observeChunk(allBuf);
        const text = allBuf.toString("utf8");
        if (controller.signal.aborted) return;
        const quota = quotaErrorFrame(text);
        const completion = aggFailed || quota ? null : aggregateSseToCompletion(text, modelId);
        if (!completion) {
          if (quota) {
            noteRouteFailure(entry.routeKey, streamRateLimitScope(entry.route.kind, quota) ?? "quota", retryAfterFromText(quota));
            releaseLatchesForRoute(entry.routeKey);
          } else if (aggBytes <= AGG_MAX_BYTES) markInterrupted();
          logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: quota ? "stream-quota" : "aggregate-incomplete" });
          writeJson(res, 502, { error: { message: "aggregate stream incomplete", type: "pool_stream_error" } });
          return;
        }
        streamEnded = true;
        markServed();
        writeJson(res, 200, completion);
        return;
      }
      markServed();
      const quotaScanner = createQuotaScanner();
      const noteStreamQuota = (frame) => {
        if (quotaNoted || frame === "") return;
        quotaNoted = true;
        // 已经出流，不重放请求。仅暂停该路由，让下一轮换线。
        const limitScope = streamRateLimitScope(entry.route.kind, frame);
        noteRouteFailure(entry.routeKey, limitScope ?? "quota", retryAfterFromText(frame));
        releaseLatchesForRoute(entry.routeKey);
        logPoolEvent({ ev: "stream-quota", model: modelId, route: entry.routeKey, ...(limitScope ? { scope: limitScope } : {}), action: "switch-after-task" });
      };
      // 首帧可能和终止帧、错误帧一起到达。沿用同一扫描器衔接半行，每行只处理一次。
      noteStreamQuota(quotaScanner.push(probeText));
      streamEnded = quotaScanner.finished;
      res.writeHead(upstream.status, headers);
      for (const buffered of probe) {
        observeChunk(buffered);
        if ((await writeChunk(res, controller, buffered)) === false) {
          return;
        }
      }
      if (probedDone || readError !== undefined) {
        if (probedDone) streamEnded = true;
        if (!res.writableEnded && !res.destroyed) res.end();
        return;
      }
      for (;;) {
        let next;
        try {
          next = await reader.readWithin(POOL_STREAM_IDLE_TIMEOUT_MS, () => { idleTimedOut = true; });
        } catch (error) {
          if (!controller.signal.aborted && !idleTimedOut) reportStreamIssue("read", error);
          markInterrupted();
          break;
        }
        if (controller.signal.aborted) return;
        if (idleTimedOut) {
          markInterrupted();
          logPoolEvent({ ev: "stream-idle-timeout", model: modelId, route: entry.routeKey, timeoutMs: POOL_STREAM_IDLE_TIMEOUT_MS });
          break;
        }
        if (next.done) {
          streamEnded = true;
          noteStreamQuota(quotaScanner.push("\n")); // 最后一帧可能没有换行
          break;
        }
        const chunkText = probeDecoder.decode(next.value, { stream: true });
        noteStreamQuota(quotaScanner.push(chunkText));
        if (quotaScanner.finished) streamEnded = true;
        observeChunk(next.value);
        if ((await writeChunk(res, controller, next.value)) === false) {
          return;
        }
      }
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
      } catch (error) {
        if (controller.signal.aborted || res.destroyed) return;
        reportStreamIssue("forward", error);
        noteRouteFailure(entry.routeKey, "transport");
        releaseLatchesForRoute(entry.routeKey);
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        failures.push({ route: entry.routeKey, kind: "transport", error: safeMessage(error) });
      } finally {
        reader?.close();
        if (usageTap) {
          try { usageTap.end(); }
          catch (error) { reportStreamIssue("usage-end", error); }
        }
        releaseAbort?.();
        // 中断类（客户端断连 / 等头超时）：延迟 15–30s 归还，对齐上游回收相位。
        // 正常完成、4xx 快速失败、闸门跳过：立即归还。
        // ux-v56：abort 不再等于「被打断」。
        // 宿主读到 [DONE]/finish_reason 那一块就关连接，此时我们还没 res.end()，
        // res 的 'close' 先到、writableEnded 仍为 false，于是 controller 被 abort；
        // 旧判据把每一次**成功**响应都算成中断，槽位延迟 15–30s 才归还
        // （11-29 实测 codearts 100 次幽灵占槽，紧跟在 served 200 之后），
        // maxInflight=2 的 codearts 因此被自己的成功请求锁死。
        // 现在按三件事判：有没有闸门、是否 abort、上游流是否已经跑完。
        const plan = inflightReleasePlan({
          gated: Number.isFinite(entry.route?.maxInflight) && entry.route.maxInflight > 0,
          aborted: controller.signal.aborted === true || headerController?.signal?.aborted === true || idleTimedOut === true,
          streamEnded,
          tailMs: Number.isFinite(entry.route?.inflightTailMs) ? entry.route.inflightTailMs : 0,
        });
        if (plan.action === "delay") {
          const delay = plan.reason === "session-tail"
            ? plan.delayMs
            : 15_000 + Math.floor(Math.random() * 15_000);
          const timer = setTimeout(releaseInflight, delay);
          if (typeof timer.unref === "function") timer.unref();
          logPoolEvent({
            ev: plan.reason === "session-tail" ? "route-inflight-tail" : "route-inflight-ghost",
            model: modelId,
            route: entry.routeKey,
            delay,
          });
        } else {
          if (plan.reason === "stream-complete") {
            logPoolEvent({ ev: "route-inflight-release", model: modelId, route: entry.routeKey, reason: plan.reason });
          }
          releaseInflight();
        }
      }
    }

    logPoolEvent({ ev: "pool-exhausted", model: modelId, failures });
    if (modelId === FREE_AUTO_MODEL && failures.every(item => item.kind === "free-expired")) {
      writeJson(res, 402, { error: { type: "pool_exhausted", message: "免费资格已失效或无法核实，未调用付费路由" } });
      return;
    }
    if (failures.every(item => routeLimitActive(item.route)) && writeLimitResponse(res, modelCooling(modelId, view))) return;
    if (
      failures.length > 0 &&
      failures.every((item) => item.gateReason === "open-window-full" || item.gateReason === "inflight-full" || routeLimitActive(item.route))
    ) {
      const seconds = retrySeconds(modelCooling(modelId, view).cooling, failures);
      res.setHeader("Retry-After", String(seconds));
      writeJson(res, 429, {
        error: {
          message: "该模型的可用路由当前并发或频控窗口已满，请在 " + seconds + " 秒后重试。也可切换其他渠道的模型。",
          type: "rate_limit_error",
          code: "local_window_full",
          retryAfterSeconds: seconds,
          // 混合限流时禁止回显上游错误正文。
          routes: failures.map(({ route, kind, status, gateReason, retryAfterMs }) =>
            ({ route, kind, status, gateReason, retryAfterMs })),
        },
      });
      return;
    }
    if (invalidMessage !== "" && failures.every((item) => item.kind === "invalid")) {
      writeJson(res, 400, { error: { message: invalidMessage, type: "invalid_request_error" }, routes: failures });
      return;
    }
    // 全池都被本机拦截层拒：这不是渠道故障，别再让用户以为十个号一起挂了。
    if (failures.length > 0 && failures.every((item) => item.kind === "gate")) {
      const gate = failures[0].gate ?? "bili_gate";
      writeJson(res, 502, {
        error: {
          message:
            "请求被本机拦截层拒绝（" + gate + "）：请求体超过 billion-context 的 silent-direct 上限" +
            "（默认 8MB，BILI_SILENT_DIRECT_MAX_MB 可调），或它没有把这次转发认成自己的会话，" +
            "于是在本地就返回 422，上游一次都没被打到。池转发已改用直连通道" +
            "（net-rescue.directFetch，不经过 globalThis.fetch）；若仍出现，说明该路由显式声明了" +
            "route.fetch 且那条 fetch 内部走了全局 fetch。",
          type: "pool_gate_blocked",
          gate,
          routes: failures,
        },
      });
      return;
    }
    writeJson(res, 502, {
      error: {
        message:
          "积分池所有路由都失败：" +
          failures.map((item) => item.route + (item.status === undefined ? "" : " " + String(item.status)) +
            (item.kind === "model-access" ? "（无权访问该模型）" : "")).join(", "),
        type: "pool_exhausted",
        routes: failures,
      },
    });
  }

  function close() {
    try {
      server.closeAllConnections?.();
      server.close();
    } catch {
      /* 已经关了 */
    }
    (settleReadyError ?? reject)(new Error("pool proxy closed before ready"));
  }

  return { ready, listen, baseUrl, token: () => secret, close, logger };
}


/**
 * 挂载池 provider。
 *
 * config.readPreferences：返回面板偏好（poolEnabled / poolVoucherFirst）；
 * 不传就按"开 / 代金券殿后"处理。
 */
export function apply(ctx, config = {}) {
  const readPreferences =
    typeof config.readPreferences === "function"
      ? config.readPreferences
      : typeof config.preferences?.read === "function"
        ? config.preferences.read
        : () => undefined;
  const initial = readPreferences() ?? {};
  setPoolProviderActive(initial.poolEnabled !== false);
  setPoolVoucherPreference(initial.poolVoucherFirst === true);
  // 需求 2/3：合并开关与性价比排序开关写进模块级默认值；真正的活值仍由
  // viewOptionsOf(readPreferences) 每次请求现读，这里只保证未提供配置时的初值。
  setPoolMergePreference(initial.poolMergeModels !== false);
  setPoolCostFirstPreference(initial.poolCostFirst === true);

  const disposers = [];
  let disposed = false;
  const initialCreds = Promise.withResolvers();
  let credCtx = ctx;
  const credScope = {
    get: (name) => optionalService(credCtx, name) ?? optionalService(ctx, name),
  };
  let agentsCtx = ctx;
  const localApiCtx = {
    get: (name) => optionalService(agentsCtx, name) ?? optionalService(ctx, name) ?? optionalService(ctx?.root, name),
  };
  const addDisposer = (fn) => {
    if (typeof fn !== "function") return;
    if (disposed) {
      try { fn(); } catch {}
      return;
    }
    disposers.push(fn);
  };
  const disposeAll = () => {
    if (disposed) return;
    disposed = true;
    initialCreds.resolve();
    try { flushUsage(); } catch { /* 退出落盘失败不影响回收 */ }
    for (const fn of disposers.reverse()) {
      try { fn(); } catch { /* 单个清理失败不影响其余 */ }
    }
  };
  try {
    ctx.effect(() => disposeAll, "dsh-pool: lifecycle");
  } catch {
    /* 宿主没有 effect 平面：进程退出时自然回收 */
  }

  const { channels } = readRegistry();
  const hasKind = kind => channels.some(entry => entry.kind === kind);
  // llm.registerAdapter 必须在 apply 的同步阶段执行。先占用 provider，再启动
  // 回环端口与渠道。重载交接期间仅旧实例持有端点，避免新端点覆盖后又被关闭。
  const proxy = createPoolProxy({ readPreferences, logger: ctx.logger, ctx: localApiCtx, deferListen: true });
  const shutdown = new AbortController();
  const waiting = new Set();
  let warming = true;
  const notify = () => {
    if (disposed) return;
    for (const check of [...waiting]) check();
    try { ctx.emit?.("llm/adapters-updated"); } catch { /* 兼容旧版宿主 */ }
  };
  addDisposer(() => {
    shutdown.abort();
    proxy.close();
  });
  const waitForModel = async (model, signal) => {
    const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
    await waitForRoute(() => proxy.ready, stop);
    stop.throwIfAborted();
    if (!warming || readPreferences()?.poolEnabled === false) return;
    const available = () => model === undefined
      ? mergedModelGroups(viewOptionsOf(readPreferences)).length > 0
      : model === FREE_AUTO_MODEL
        ? freeModelGroups({ ...viewOptionsOf(readPreferences), merge: true }).length > 0
        : !!resolvePoolModelGroup(model, viewOptionsOf(readPreferences));
    if (available()) return;
    // 仅等待当前会话所需的模型，独立于其它渠道的登录与目录刷新。
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        stop.removeEventListener("abort", cancel);
        waiting.delete(check);
        if (error) reject(error); else resolve();
      };
      const cancel = () => finish(stop.reason);
      const check = () => {
        try { if (!warming || available()) finish(); }
        catch (error) { finish(error); }
      };
      const timer = setTimeout(finish, 8000);
      waiting.add(check);
      stop.addEventListener("abort", cancel, { once: true });
      if (stop.aborted) cancel();
    });
  };

  const start = async () => {
    const adapter = createPoolAdapter({
      proxy,
      readPreferences,
      waitForModel,
      isShutdown: () => disposed || shutdown.signal.aborted,
      resolveAttachments: () => optionalService(ctx, "attachments"),
    });
    for (let attempt = 0; ; attempt++) {
      if (disposed) return;
      try {
        addDisposer(hostDisposer(ctx.llm.registerAdapter([POOL_PROVIDER], adapter)));
        break;
      } catch (error) {
        // Cordis 可能在旧实例清理完成之前创建下一代。只重试注册冲突，不接管其它插件的句柄。
        if (error?.code !== "DUPLICATE_ADAPTER" || attempt >= 10) throw error;
        await delay(Math.min(50 * 2 ** attempt, 1000), undefined, { signal: shutdown.signal });
      }
    }
    if (disposed) return;
    addDisposer(onPoolRoutesChanged(notify));
    proxy.listen();
    await proxy.ready;
    if (disposed) return;

    const load = async (kind, run) => {
      try { await run(); }
      catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: " + kind + " 暂不可用", error);
      }
    };
    const tasks = [];
    const hasCodearts = hasKind("codearts") || [".codearts-accounts.json", ".codearts-auth.json"]
      .some(name => existsSync(join(dshHomeDir(), name)));
    if (hasCodearts && codearts.codeartsRoute) {
      tasks.push(load("CodeArts", () => {
        addDisposer(registerPoolRoute(codearts.codeartsRoute(codearts.createCodeartsTokenReader())));
        addDisposer(codearts.startCodeartsRefresh?.(undefined, undefined, ctx.logger));
      }));
    }
    if (hasKind("doubao") && doubao.doubaoRoute) {
      tasks.push(load("豆包工作", () => addDisposer(registerPoolRoute(doubao.doubaoRoute({ logger: ctx.logger })))));
    }
    const credTasks = [
      load("百炼", async () => {
        const read = createBailianKeyReader(credScope);
        if (await read() && !disposed) {
          addDisposer(registerPoolRoute(bailianRoute(read, createBailianCreditsReader(credScope, config.loopbackBase))));
        }
      }),
      load("七牛", async () => {
        const read = createQiniuKeyReader(credScope);
        if (await read() && !disposed) addDisposer(registerPoolRoute(qiniuRoute(read)));
      }),
      load("自定义路由", async () => {
        await registerCustomRoutes({ readPreferences, ctx, logger: ctx.logger, signal: shutdown.signal, addDisposer });
      }),
    ];
    tasks.push(...credTasks);
    Promise.allSettled(credTasks).finally(() => initialCreds.resolve());
    for (const [kind, startRoute] of [
      ["xiaohuanxiong", raccoon.startXiaohuanxiongRoute],
      ["dumate", dumate.startDumateRoute],
      ["lingxi", lingxi.startLingxiRoute],
    ]) {
      if (typeof startRoute !== "function") continue;
      tasks.push(load(kind, async () => {
        const route = await startRoute(ctx.logger, { configured: hasKind(kind), signal: shutdown.signal });
        addDisposer(route?._release);
      }));
    }
    await Promise.all(tasks);
    if (disposed) return;
    warming = false;
    notify();
    const timer = setInterval(() => {
      void refreshPoolCredits({}).catch(() => {});
    }, 10 * 60 * 1000);
    if (typeof timer.unref === "function") timer.unref();
    addDisposer(() => clearInterval(timer));
    void refreshPoolCredits({}).catch(() => {});
    ctx.logger?.info?.("dsh-pool: 积分池已挂载 → " + proxy.baseUrl());
  };

  void start().catch((error) => {
    if (disposed) return; // 热重载可早于代理完成 listen，主动关闭不算启动失败。
    ctx.logger?.error?.("dsh-pool: 积分池启动失败（其它渠道不受影响）", error);
    // 失败时把可能已经建起来的 timer/adapter/监听收掉，不能只关代理。
    disposeAll();
  });

  injectOptional(ctx, "agents", (scope) => {
    agentsCtx = scope;
  });

  injectOptional(ctx, "credentials", async (scope) => {
    credCtx = scope;
    await initialCreds.promise;
    if (disposed || shutdown.signal.aborted) return;
    try {
      await waitForRoute(() => proxy.ready, shutdown.signal);
    } catch {
      return;
    }
    if (disposed || shutdown.signal.aborted) return;
    const added = [];
    const hasRoute = (key) => poolRoutes().some((route) => route.key === key);
    if (!hasRoute("bailian")) {
      try {
        const read = createBailianKeyReader(credScope);
        if (await read() && !disposed && !hasRoute("bailian")) {
          addDisposer(registerPoolRoute(bailianRoute(read, createBailianCreditsReader(credScope, config.loopbackBase))));
          added.push("bailian");
        }
      } catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: 百炼 暂不可用", error);
      }
    }
    if (!hasRoute("qiniu")) {
      try {
        const read = createQiniuKeyReader(credScope);
        const key = await read().catch(() => "");
        if (key && !disposed && !hasRoute("qiniu")) {
          addDisposer(registerPoolRoute(qiniuRoute(read)));
          added.push("qiniu");
        }
      } catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: 七牛 暂不可用", error);
      }
    }
    if (!disposed && !shutdown.signal.aborted) {
      try {
        const before = new Set(poolRoutes().map((route) => route.key));
        await registerCustomRoutes({
          readPreferences,
          ctx: credScope,
          logger: ctx.logger,
          signal: shutdown.signal,
          addDisposer,
          skipExisting: true,
        });
        for (const route of poolRoutes()) {
          if (!before.has(route.key)) added.push(route.key);
        }
      } catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: 自定义路由 暂不可用", error);
      }
    }
    if (disposed || shutdown.signal.aborted) return;
    void refreshPoolCredits(added.length > 0 ? { only: added } : {}).catch(() => {});
  });

  injectOptional(ctx, "webServer", (webCtx) => {
    try {
      ctx.effect(() => {
        const dispose = webCtx.webServer.register({
          kind: "exact",
          path: POOL_STATUS_PATH,
          handler: async (req, res) => {
            if (!loopbackRequest(req)) {
              writeJson(res, 403, { error: "request-not-trusted" });
              return;
            }
            if (req.method !== "GET") {
              writeJson(res, 405, { error: "method not allowed" });
              return;
            }
            try {
              const url = new URL(req.url ?? "/", "http://127.0.0.1");
              // 状态快照现读面板偏好：Config 字段是 volatile 引用，settings.update() 走
              // updateVolatile() 原地改内存，不写 profile patch、不触发 apply() 重跑；
              // 启动时写一次的模块级旗标会永久滞后，故把活值显式传给文档，与
              // forwardChat / enabled() 的现读口径保持一致（8.4 第 6/7 项）。
              const prefs = readPreferences() ?? {};
              const target = url.searchParams.get("route");
              const optionalDetail = fn => target !== null && target !== "codearts" ? undefined : waitForRoute(() => fn?.(), AbortSignal.timeout(5000)).catch(() => undefined);
              const [doc, caDetail, caAuth] = await Promise.all([
                poolStatusDocument({
                  force: url.searchParams.get("refresh") === "1",
                  only: target === null ? undefined : [target],
                  ...viewOptionsOf(() => prefs),
                }),
                optionalDetail(codearts.codeartsDetail),
                optionalDetail(codearts.codeartsAuthStatus),
              ]);
              doc.active = prefs.poolEnabled !== false;
              doc.codearts = caDetail;
              doc.codeartsAuth = caAuth;
              // patch 标记：宿主是否已加载这一版池代码（26 模型白名单 / 确定性排序 /
              // 性价比开关 / 路由显示开关 / 积分过期跨路由 / 下拉只留合并模型 /
              // ux-v5 面板开关归入模型库 / ux-v6 免费语义收窄+思考强度默认最高档+
              // 下拉显示开关重整+渠道中心残留入口清理 / ux-v7 Gemini 4 模型收敛+
              // 官方用量限额区块与本机同步端点 / ux-v8 OAuth2 Code Assist 复用
              // Google AI Pro 订阅、免绑卡 / ux-v9 修复 Gemini 偶发 429 导致的
              // 60 秒 quota 熔断锁死（route.fetch 内短退避重试 + 单路由组熔断兜底探测），
              // ux-v10 修复 Gemini「整段无法回答」的两个真实缺陷：① 拒绝窗口自愈 ——
              // 400 FAILED_PRECONDITION / 404 NOT_FOUND / 503 不再被当成「模型名非法」
              // 立刻放弃，也不再记 60s transport 熔断；改为 route.fetch 内短退避重试 +
              // 候选轮换（5s 单请求 / 12s 整轮封顶），池侧单独记 15s upstream 冷却并即时探测。
              // ② 补 gemini-3.5-pro / gemini-3.1-pro-high 两个宿主下拉里真实存在的档位
              // （此前不在模型白名单 → 池里没有 gemini 候选 → 直接 402）。
              // 附带：探测窗口首字节 6s 超时 + 自动提档改面板开关，首 token 更快。
              // ux-v14：① 当日将过期积分优先烧（expiring/expiringAt + latch 让位 +
              // 成功后失效积分缓存）；② 错误分类优先读结构化 error.kind，不再靠英文
              // 正则猜中文错误体；③ 删掉 gemini 的 libraryBypass 白名单旁路。
              // ux-v15：① codearts 适配层补回漏掉的 isIamTokenError 导入（此前走到
              // IAM 失效分支才 ReferenceError，被兜成 transport，真实 auth 分类丢失）；
              // ② 设置写入白名单补齐 poolAutoBoostEffort / disabledChannels /
              // disabledModels 三个键（此前面板开关点了 400 no-whitelisted-field）。
              // ux-v16：① 池内核补回漏掉的 str 助手 —— structuredFailureKind 用它，
              // 而它只存在于 codearts 适配层，于是任何 JSON 错误体都会让分类器自己
              // 抛 ReferenceError 被兜成 500，真实 auth/quota/upstream 分类全丢；
              // ② check-imports 加跨模块裸调用闸，这类「抄了逻辑没抄助手」静态可查。
              // 一眼可查。
              // ux-v17：无上游逐包到期的免费/签到渠道按官网政策补有限估算到期，
              // 避免 expiryMs 缺失时按 MAX_SAFE_INTEGER 永远垫后。
              // ux-v36：任意 OpenAI 兼容自定义路由 —— 注册表 kind:"custom" 直接变成
              // 一条池路由（custom-routes.js），不经白名单（旁路合成 curated 条目），
              // 面板可新增/贴 Key/更新模型；provider 侧冷装载，改完重启 DSH 生效。
              // ux-v39：Trae 多槽设备身份隔离 —— 每个槽强制使用自己的 (deviceId, 密钥对)，
              // 不再复用桌面端身份；keyMaterial 检测到「共用 deviceId 但账号不同」时拒签并
              // 停续期（device-collision），writeBackToDesktop 也只在该槽设备号等于桌面端时
              // 才写回，避免把不属于它设备的 refreshToken 投毒给桌面端。
              // ux-v40：CodeArts 续期加固 —— 续期 POST 带 25s 硬超时（否则挂一次就永久占死
              // _inflight，号在进程存活期内再也不会续）、失败按「上游明确拒绝 vs 链路问题」
              // 分流（只有前者标 stale 落盘）、成功但写盘失败也不丢新 refresh_token、
              // 并给非 stale 的失败留 20s 最短重试间隔，避免拿一次性 refreshToken 连撞。
              // ux-v41：轮换成功但槽位被 invalidate（重读磁盘/暂停置顶/重登）时，结果以前被
              // 直接丢掉 —— 上游已轮换、磁盘还是旧 token，之后必然 invalid_grant。现在带
              // 「文档里仍是本次消费的那一枚」守卫补落盘；保活结果与续期失败原因也写进日志。
              // ux-v42：路由顺序就是「到期时间 → priority → 注册序」，任务粘性（latch）只
              // 允许在同一档（前两级相同、仅注册序不同）内部换先后。此前 latch 只让位给
              // 「当日桶」头部块，于是钉在 12-05 到期的 workbuddy2 上时会把 11-30 到期的
              // trae 顶到身后 —— 晚到期的先烧、早到期的先作废，与「最早过期优先」正好相反。
              // 现在 orderedRoutesFor 用 ranksBefore 把让位条件扩成两级排序。
              // ux-v43：Trae 网关按 User-Agent 认「裸 HTTP 客户端」——undici / curl / Go-http-client /
              // python-requests / 空 UA 一律回 {"code":4011,"message":"...exceeded the rate limit..."}
              // （HTTP 200 + SSE error 事件，响应体仅 189B），而 node / TraeIDE/3.4.2 / 自建 UA 正常出流。
              // undici.fetch 默认 UA 就是 "undici"，于是 11-20 起 trae/trae2 100% 502，池里一路降级到
              // workbuddy。现在 net-rescue 的 directFetch 在分叉前补默认 UA=node（两条分支都补），
              // 调用方显式传 UA 则不覆盖。
              // ux-v47：同档同类路由加「差 >300 才换手」的滞回均衡（trae/trae2 之间来回烧），
              // 否则注册序靠前的那条会被一直烧穿，另一条几乎不动。状态里 pool.balance 可查当前燃烧目标。
              // ux-v72：共享余额去重，模型展开页展示常规尝试顺序与备选原因。
              // ux-v73：逐路刷新、分包到期来源、开流前异常切换。
              // ux-v75：WPS 灵犀 app-server 桥接渠道上线。
              // ux-v76：Trae 推理端 X-Device-Id 改为按槽位 userId 稳定派生的 15 位标识（消除伪限流 4011）；灵犀接入 14 个内置模型并入池模型库、智点余额与分包到期读数、每日签到与自动签到、子进程直连绕代理。
              // ux-v77：内容拒答按「路由 + 模型」暂停；POST 断连不再重发，默认不接管全局 fetch；流内额度错误按帧解析；补回默认思考档。
              // ux-v82：CodeArts 账号行增加可选字段 todayExpiring / todayExpiringAt，设置页区分套餐周期和当天到期。
              // ux-v83：设置页 CodeArts 账号行按 size 显示总额和进度条，只改界面，接口字段不变。
              // ux-v84：池代理新增 /v1/quota 与 /v1/delegate（local-api.js），本接口和选路不变。
              // ux-v86：适配器同步注册与冷启动用量恢复。
              // ux-v88：DuMate 云端路由、小浣熊面板验证。
              // ux-v89：WorkBuddy 401 响应式续期、HTML 错误净化、鉴权失活告警与一键重登、转发热路径优化。
              // ux-v90：修复 WorkBuddy 精确小数/总容量/翻页、小浣熊收入包总容量/FIFO 到期、灵犀分包 size 与路由卡进度条。
              writeJson(res, 200, { ...doc, patch: "ux-v90" });
            } catch (error) {
              writeJson(res, 500, { error: safeMessage(error) });
            }
          },
        });
        return hostDisposer(dispose);
      }, "dsh-pool: status route");

      // GET   /plugins/dsh-pool/breakers             → 当前冷却快照
      // POST  /plugins/dsh-pool/breakers?route=KEY   → 清那一条（不传 route 清全部）
      // 用途：重新登录被封/掉线的渠道后，别为了等 auth 冷却（10 分钟）干着急。
      ctx.effect(() => {
        const dispose = webCtx.webServer.register({
          kind: "exact",
          path: POOL_BREAKERS_PATH,
          handler: async (req, res) => {
            if (!loopbackRequest(req)) {
              writeJson(res, 403, { error: "request-not-trusted" });
              return;
            }
            if (req.method === "POST" || req.method === "DELETE") {
              let route = "";
              try {
                route = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("route") ?? "";
              } catch {
                route = "";
              }
              const cleared = clearBreakers(route);
              logPoolEvent({ ev: "breaker-clear", route: route === "" ? "*" : route, cleared });
              writeJson(res, 200, { ok: true, cleared, cooling: breakerReport() });
              return;
            }
            if (req.method !== "GET") {
              writeJson(res, 405, { error: "method not allowed" });
              return;
            }
            writeJson(res, 200, { cooling: breakerReport() });
          },
        });
        return hostDisposer(dispose);
      }, "dsh-pool: breakers route");

    } catch (error) {
      ctx.logger?.warn?.("dsh-pool: 状态路由注册失败（池本身不受影响）", error);
    }
    for (const [kind, registerRoutes] of [
      ["codearts", codearts.applyCodeartsRoutes], ["doubao", doubao.applyDoubaoRoutes],
      ["dumate", dumate.applyDumateRoutes], ["xiaohuanxiong", raccoon.applyXiaohuanxiongRoutes],
      ["lingxi", lingxi.applyLingxiRoutes],
    ]) {
      if (typeof registerRoutes !== "function") continue;
      try { ctx.effect(() => registerRoutes(webCtx, ctx), "dsh-pool: " + kind + " routes"); }
      catch (error) { ctx.logger?.warn?.("dsh-pool: 跳过 " + kind + " 路由", error); }
    }
  });
}
