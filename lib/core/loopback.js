import { createHash } from "node:crypto";
import { configuredLoopback, loopbackBaseFrom, loopbackRequest } from "../shared/http.js";
import { directFetch } from "../shared/net-rescue.js";
import { singleFlight } from "../state/single-flight.js";
export { fetchRescueInfo } from "../shared/net-rescue.js";

/** 单渠道扇出的超时。状态接口内部各自还有 20-30s 的上游超时，这里只兜住"连不上自己"。 */
const FANOUT_TIMEOUT_MS = 8000;

// 后台补领只复用已确认的宿主端口，不向猜测的端口转发登录信息。
let lastKnownBase = null;
export function loopbackBaseStrict() {
  return lastKnownBase ?? configuredLoopback() ?? null;
}

// 先使用当前连接，再看请求的回环 Host。最后才使用已知地址或显式配置。
const LOOPBACK_HEADERS_TTL_MS = 12 * 3600 * 1000;
let cachedLoopbackHeaders = {};
let cachedLoopbackHeadersAt = 0;
function clearCachedLoopbackHeaders() {
  cachedLoopbackHeaders = {};
  cachedLoopbackHeadersAt = 0;
}
export function freshCachedLoopbackHeaders() {
  if (cachedLoopbackHeadersAt > 0 && Date.now() - cachedLoopbackHeadersAt < LOOPBACK_HEADERS_TTL_MS) {
    return cachedLoopbackHeaders;
  }
  clearCachedLoopbackHeaders();
  return cachedLoopbackHeaders;
}
function fanoutHeadersOf(req) {
  const out = {};
  if (typeof req?.headers?.cookie === "string" && req.headers.cookie !== "") out.cookie = req.headers.cookie;
  if (typeof req?.headers?.authorization === "string" && req.headers.authorization !== "") out.authorization = req.headers.authorization;
  if (Object.keys(out).length > 0 && loopbackRequest(req)) {
    cachedLoopbackHeaders = { ...out };
    cachedLoopbackHeadersAt = Date.now();
  }
  return out;
}

function fanoutBaseOf(req) {
  const localHost = req?.socket?.localAddress === "::1" ? "[::1]" : "127.0.0.1";
  const fromRequest = loopbackBaseFrom(localHost + ":" + req?.socket?.localPort) ?? loopbackBaseFrom(req?.headers?.host);
  if (fromRequest) {
    const first = lastKnownBase === null;
    if (lastKnownBase !== fromRequest) clearCachedLoopbackHeaders();
    lastKnownBase = fromRequest;
    if (first && typeof onFirstBase === "function") {
      try { onFirstBase(); } catch {}
    }
  }
  return fromRequest ?? loopbackBaseStrict();
}
let onFirstBase = null;

export async function fetchRoute(path, { method = "GET", timeoutMs = FANOUT_TIMEOUT_MS, base = loopbackBaseStrict(), headers: extraHeaders, verification } = {}) {
  if (!base) throw new Error("尚未获取 dsh 回环地址，请打开面板或设置 DSH_PORT");
  const hdrs = { Accept: "application/json", Origin: base, ...(extraHeaders ?? {}) };
  const response = await directFetch(`${base}${path}`, {
    method, redirect: "manual",
    headers: verification ? { ...hdrs, "content-type": "application/json", "x-camel-interactive": "1" } : hdrs,
    ...(verification ? { body: JSON.stringify(verification) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    if ((response.status === 401 || response.status === 403) && extraHeaders && extraHeaders === cachedLoopbackHeaders) {
      clearCachedLoopbackHeaders();
    }
    // 404 = 该渠道插件没装；其余按错误透出。
    throw new Error(response.status === 404 ? "404（该渠道插件未安装）" : `HTTP ${response.status}：${text.slice(0, 200)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`返回的不是 JSON：${text.slice(0, 120)}`);
  }
}

export function fanoutOptions(req) {
  return { base: fanoutBaseOf(req), headers: fanoutHeadersOf(req) };
}

export function setFirstBaseHandler(handler) {
  onFirstBase = handler;
}

export function clearLoopback() {
  lastKnownBase = null;
  clearCachedLoopbackHeaders();
  onFirstBase = null;
  invalidateProbes();
}

// 当前宿主进程内按回环端口及会话隔离，不把原始 cookie/token 放入缓存键。
export function sessionKey(base, headers) {
  return createHash("sha256").update(JSON.stringify([base, headers ?? {}])).digest("hex");
}

const pending = new Map();
const snapshots = new Map();
const PROBE_TTL_MS = 1500;

export function invalidateProbes(channel) {
  // 一条渠道完成签到时，其他渠道可能仍在探测。不要清空它们的在途请求。
  for (const store of [snapshots, pending]) {
    if (!channel) {
      store.clear();
      continue;
    }
    for (const key of store.keys()) {
      const path = key.slice(key.indexOf(":") + 1);
      if (path === channel.statusPath || path === channel.checkinPath) store.delete(key);
    }
  }
}

/** 只合并只读扇出。失败、未登录及不可用结果不留存，允许首屏重试立即恢复。 */
export function readProbe(path, { base, headers, session = sessionKey(base, headers), cache = false }) {
  const key = session + ":" + path;
  const hit = snapshots.get(key);
  if (cache && hit?.until > Date.now()) return Promise.resolve(hit.doc);
  const job = singleFlight(pending, key, async () => {
    const doc = await fetchRoute(path, { base, headers });
    if (cache && pending.get(key) === job && (doc?.status === "signed-in" || doc?.ok === true)) {
      if (snapshots.size >= 128) snapshots.delete(snapshots.keys().next().value);
      snapshots.set(key, { until: Date.now() + PROBE_TTL_MS, doc });
    }
    return doc;
  });
  return job;
}
