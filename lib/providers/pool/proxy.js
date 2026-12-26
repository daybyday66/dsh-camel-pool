import { forwardChat } from "../../core/forward-pipeline.js";
import { mergedModelGroups } from "../../core/model-catalog.js";
import { modelDisplayName, viewOptionsOf } from "../../core/model-policy.js";
import { FREE_AUTO_MODEL, HINDSIGHT_AUTO_MODEL, POOL_PROVIDER } from "../../core/pool-options.js";
import { readBody } from "../../core/request-body.js";
import { poolRoutes } from "../../core/route-table.js";
import { poolQuotaSnapshot } from "../../core/status-document.js";
import { createLocalApi } from "./local-api.js";
import { dshHomeDir } from "../../shared/dsh-home.js";
import { loopbackRequest, safeMessage, writeJson } from "../../shared/http.js";
import { usageHealth } from "../../shared/usage.js";
import { logPoolEvent } from "../../state/route-log.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";

/** 供进程外组件（hindsight daemon）接入池的固定回环端点。 */
const requestedPort = Number(process.env.DSH_POOL_SHIM_PORT?.trim() || 5850);
const POOL_SHIM_PORT = Number.isInteger(requestedPort) && requestedPort >= 0 && requestedPort <= 65535 ? requestedPort : 5850;
// 只保留旧版公共令牌的摘要，升级时识别并换成独立随机值。
const LEGACY_SHIM_DIGEST = "9905ada36776e2a061975afb6882cd487e5b14e0a815d404a8ef72d0af16c3d5";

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

function tokenMatches(expected, presented) {
  if (typeof presented !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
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
      await forwardChat(req, res, { readPreferences, logRouteSkipThrottled, clearSkipLogForRoute });
      return;
    }
    if (await localApi(req, res, url)) return;
    writeJson(res, 404, { error: { message: "not found", type: "pool_not_found" } });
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
