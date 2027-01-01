/**
 * 网络兜底 —— 主 `fetch` 撞上坏代理/瞬时断连时，改走**真正绕开代理**的直连重试。
 *
 * 为什么需要这个文件（2026-11-16 在宿主同版本运行时 Electron 44.7.0 / Node 24.21.0
 * 里逐条实测过）：
 *   1) 宿主启动带着 本地 HTTP(S)_PROXY 与 NODE_USE_ENV_PROXY=1，
 *      Node 24 会按 env 给每条出站请求装 EnvHttpProxyAgent；本机代理一关，
 *      插件到上游的探针就齐刷刷 `TypeError: fetch failed`，cause 是 ECONNREFUSED；
 *   2) 直连是通的（node:https 打 https://api.trae.cn 得到 404），坏的只是代理链路；
 *   3) 启动时就 delete process.env.*_PROXY 没用 —— env 代理的 dispatcher 在引导阶段
 *      就建好了，删变量不会回退直连；
 *   4) `import("undici")` 在**宿主进程**里能解析（渠道依赖带了 undici），但传
 *      `{ dispatcher }` 也只对走 undici 的 fetch 生效；一旦别的插件在它外面又包了
 *      一层 fetch，dispatcher 就被丢掉。
 *
 * 因此这里做两层：
 *   · 首选：用 undici 显式直连 Agent 重试（成功路径零开销，只在网络型失败时触发）；
 *   · 兜底：用 node:https / node:http 发一次裸请求，把结果包成标准 `Response`
 *     （body 走 Readable.toWeb，SSE 这类流式响应照样能读），完全不经过任何代理。
 *
 * 作用范围：插件自己的请求点全部显式调用 directFetch，**默认不碰宿主的 globalThis.fetch**。
 * 全局接管会改变宿主和其他插件的请求（代理失败时悄悄改成直连），所以只在显式设置
 * DSH_POOL_FETCH_RESCUE=1 时才安装。
 *
 * 全局接管的安装方式用**属性访问器**而不是直接赋值：billion-context 这类插件会替换
 * globalThis.fetch，普通赋值会被它覆盖掉（实测：日志里兜底装着、rescued 却永远是 0）。
 * 用 getter/setter 后，别人再赋值也只是换掉我们包裹的底层，我们始终在最外层。
 *
 * 纪律：只在网络型失败时重试一次；POST / PATCH 这类非幂等请求只有确定没发出去才重试，
 * 否则上游可能已经处理并计费；不改响应形状、不缓存、幂等安装（Symbol 标记），
 * 插件热重载多次也不会套娃。
 */

import { AsyncLocalStorage } from "node:async_hooks";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";

const INSTALLED = Symbol.for("dsh-camel-pool.fetch-rescue");
const STATE = Symbol.for("dsh-camel-pool.fetch-rescue.state");
const TAG = Symbol.for("dsh-camel-pool.fetch-rescue.wrapper");
const ORIG = Symbol.for("dsh-camel-pool.fetch-rescue.original");

/** 安装版号：插件热重载后版号变了就重建，避免老版本占着茅坑。 */
const VERSION = 5;

/** 防止第三方重复包装 globalThis.fetch 形成循环调用链，导致调用栈溢出。 */
const rescueDepth = new AsyncLocalStorage();

/** undici/Node 里能识别的网络型错误码；命中这些才值得换直连重试。 */
const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "EAI_AGAIN",
  "ENOTFOUND",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_ABORTED",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

const NETWORK_TEXT = /fetch failed|network|socket|timed? ?out|timeout|ECONN|EPIPE|aborted|handshake|tunnel|proxy/i;

/** 沿 cause 链判一次：这次失败是不是「链路坏了」而不是「上游回了 4xx」。 */
export function networkFailure(error) {
  let cursor = error;
  let depth = 0;
  while (cursor !== undefined && cursor !== null && depth < 6) {
    const code = typeof cursor.code === "string" ? cursor.code : "";
    if (code !== "" && NETWORK_CODES.has(code)) return true;
    const errno = typeof cursor.errno === "string" ? cursor.errno : "";
    if (errno !== "" && NETWORK_CODES.has(errno)) return true;
    const message = typeof cursor.message === "string" ? cursor.message : "";
    if (code.startsWith("UND_ERR_") || code.startsWith("ERR_")) {
      if (NETWORK_CODES.has(code)) return true;
    }
    if (/fetch failed|terminated|other side closed/i.test(message)) return true;
    if (/proxy/i.test(message) && /connect|tunnel|closed|refused|reset/i.test(message)) return true;
    cursor = cursor.cause;
    depth += 1;
  }
  if (typeof error === "string" && NETWORK_TEXT.test(error)) return true;
  return false;
}

/** 请求发出之前才会出现的错误码。带 syscall 时还要核对，读写阶段也可能报同样的码。 */
const UNSENT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  // 参数校验失败。Node 内置 fetch 不认另一版本 undici 的 dispatcher 时就是这个错。
  "UND_ERR_INVALID_ARG",
]);
/** 错误码不足以区分、但文案明确指向「连接还没建好」的两种：TLS 握手前断开、代理隧道没建成。 */
const CONNECT_TEXT = /before secure TLS connection was established|when HTTP Tunneling/u;
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "TRACE", "PUT", "DELETE"]);

/**
 * 请求是否**确定没有发出去**。
 *
 * 只认参数校验和建连阶段的失败。收发阶段断开（ECONNRESET / other side closed / terminated）时，
 * 上游可能已经收完请求并开始计费，一律返回 false；说不清的也返回 false。
 */
export function requestNotSent(error) {
  let cursor = error;
  for (let depth = 0; cursor !== undefined && cursor !== null && depth < 6; depth += 1) {
    if (CONNECT_TEXT.test(String(cursor.message ?? ""))) return true;
    // Node 逐个尝试多个地址都失败时抛 AggregateError：每个地址都没连上才算。
    if (Array.isArray(cursor.errors) && cursor.errors.length > 0) return cursor.errors.every(requestNotSent);
    const code = typeof cursor.code === "string" ? cursor.code : "";
    const syscall = typeof cursor.syscall === "string" ? cursor.syscall : "";
    if (code === "ETIMEDOUT") return syscall === "connect";
    if (UNSENT_CODES.has(code)) return syscall === "" || /^(?:connect|getaddrinfo|query)/u.test(syscall);
    if (code !== "") return false;
    cursor = cursor.cause;
  }
  return false;
}

/** 再发一次会不会让上游处理两遍。跳转后的失败按同样规则判断，不追溯跳转前的请求。 */
function repeatIsSafe(input, init, error) {
  const method = String(init?.method ?? (typeof input === "object" ? input?.method : undefined) ?? "GET").toUpperCase();
  return IDEMPOTENT_METHODS.has(method) || requestNotSent(error);
}

/** 失败后能否把同一个请求再发一次。 */
function canResend(input, init, error) {
  return networkFailure(error) && isReplayableBody(input, init) && repeatIsSafe(input, init, error);
}

let directAgent = null;
let agentPromise = null;
/** undici 命名空间缓存：directFetch 用它拿 undici.fetch（不碰 globalThis.fetch）。 */
let undiciNs = null;

/** 懒加载直连 Agent：不读 HTTP(S)_PROXY，也不复用宿主的全局 dispatcher。 */
async function directDispatcher() {
  if (directAgent !== null) return directAgent;
  if (agentPromise === null) {
    agentPromise = (async () => {
      try {
        const undici = await import("undici");
        undiciNs = undici;
        directAgent = new undici.Agent({
          connect: { timeout: 15000 },
          keepAliveTimeout: 10000,
          keepAliveMaxTimeout: 15000,
          connections: 12,
        });
      } catch {
        directAgent = null;
      }
      return directAgent;
    })();
  }
  return agentPromise;
}

/* ────────────────────────── 裸直连（不依赖 undici） ────────────────────────── */

const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16, timeout: 30000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16, timeout: 30000 });

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;

/** HeadersInit（Headers 实例 / 数组 / 普通对象）→ 普通对象。 */
function headersToObject(source) {
  const out = Object.create(null);
  if (source === undefined || source === null) return out;
  if (typeof source.forEach === "function" && typeof source.get === "function") {
    source.forEach((value, key) => {
      out[String(key).toLowerCase()] = String(value);
    });
    return out;
  }
  if (Array.isArray(source)) {
    for (const pair of source) {
      if (Array.isArray(pair) && pair.length >= 2) out[String(pair[0]).toLowerCase()] = String(pair[1]);
    }
    return out;
  }
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || value === null) continue;
    out[key.toLowerCase()] = String(value);
  }
  return out;
}

/**
 * 直连通道的默认 User-Agent —— **必须是 "node"，不能是 undici 的默认 "undici"**。
 *
 * 2026-11-25 实测（Trae 网关 /api/agent/v3/llm_utils_chat，同 token / 同 payload /
 * 同出口 IP 101.71.37.28，逐个换 UA）：
 *   undici / curl/8.4.0 / Go-http-client / python-requests → HTTP 200 但首事件就是
 *     {"code":4011,"message":"We're sorry, your requests have exceeded the rate limit."}
 *   node / TraeIDE/3.4.2 / dsh-camel-pool/1.0.9 → 正常 SSE（9K~25K）
 * 也就是说上游按 UA 认「裸 HTTP 客户端」并回 4011 伪装成限流；undici.fetch 默认
 * 就带 UA=undici，所以插件从 11-20 起 trae/trae2 100% 502。Node 内建 fetch 默认
 * UA 是 "node"，这是它一直好用的原因。
 *
 * 纪律：调用方显式给了 User-Agent 就绝不覆盖；没给才补这个默认值。
 */
const DEFAULT_USER_AGENT = typeof process !== "undefined" && process.env && typeof process.env.DSH_POOL_USER_AGENT === "string" && process.env.DSH_POOL_USER_AGENT !== ""
  ? process.env.DSH_POOL_USER_AGENT
  : "node";

/** 给一次请求补默认 UA（input 的 headers 与 init.headers 都算「调用方给的」）。 */
function withDefaultUserAgent(input, options) {
  const inputHeaders = input !== null && input !== undefined && typeof input === "object" && typeof input.url === "string" ? input.headers : undefined;
  const headers = { ...headersToObject(inputHeaders), ...headersToObject(options.headers) };
  if (headers["user-agent"] === undefined || headers["user-agent"] === "") headers["user-agent"] = DEFAULT_USER_AGENT;
  return { ...options, headers };
}

/** 请求体归一：字符串 / Buffer / TypedArray / URLSearchParams / 流。 */
async function bodyToBuffer(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (Buffer.isBuffer(body)) return body;
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (typeof body.toString === "function" && body.constructor?.name === "URLSearchParams") {
    return Buffer.from(body.toString(), "utf8");
  }
  if (typeof body.getReader === "function") {
    const chunks = [];
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  return null;
}

function responseHeaders(raw) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw || {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, String(item));
    } else {
      headers.append(key, String(value));
    }
  }
  return headers;
}

function toError(error) {
  return error instanceof Error ? error : new Error(String(error));
}

function abortedError() {
  if (typeof DOMException === "function") return new DOMException("The operation was aborted.", "AbortError");
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

const INSTALL_MARK = Symbol.for("dsh.fetchRescue.accessor");
const BLOCKED_METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "[fd00:ec2::254]"]);

function isReplayableBody(input, init) {
  if (typeof ReadableStream === "function" && init?.body instanceof ReadableStream) return false;
  if (typeof Request === "function" && input instanceof Request && input.body !== null) return false;
  return true;
}

/** 单次直连请求 → 标准 Response（3xx 原样返回，跳转交给上层）。 */
function directOnce(url, method, headers, body, signal, lookup) {
  return new Promise((resolve, reject) => {
    if (signal !== undefined && signal !== null && signal.aborted === true) {
      reject(abortedError());
      return;
    }
    const isHttps = url.protocol === "https:";
    const transport = isHttps ? https : http;
    let activeResponse = null;
    const request = transport.request(
      {
        protocol: url.protocol,
        // URL.hostname 保留 IPv6 方括号，node:http 的 hostname 参数需要裸地址。
        hostname: url.hostname.replace(/^\[(.+)\]$/, "$1"),
        port: url.port === "" ? (isHttps ? 443 : 80) : Number(url.port),
        path: url.pathname + url.search,
        method,
        headers,
        // 指定解析器时不能复用指向旧地址的连接。证书和 SNI 仍绑定 URL 中的域名。
        ...(lookup ? { agent: false, lookup, autoSelectFamily: false, rejectUnauthorized: true }
          : { agent: isHttps ? httpsAgent : httpAgent }),
      },
      (response) => {
        activeResponse = response;
        response.on("error", () => {});
        if (signal !== undefined && signal !== null) {
          response.on("close", () => signal.removeEventListener("abort", onAbort));
        }
        const status = response.statusCode ?? 0;
        const noBody = method === "HEAD" || status === 204 || status === 304;
        const stream = noBody ? null : Readable.toWeb(response);
        let out;
        try {
          out = new Response(stream, {
            status,
            statusText: response.statusMessage ?? "",
            headers: responseHeaders(response.headers),
          });
        } catch (error) {
          response.destroy();
          reject(toError(error));
          return;
        }
        resolve(out);
      },
    );
    request.on("error", (error) => reject(toError(error)));
    const onAbort = () => {
      request.destroy();
      try { activeResponse?.destroy(); } catch {}
      reject(abortedError());
    };
    if (signal !== undefined && signal !== null) {
      signal.addEventListener("abort", onAbort, { once: true });
      request.on("close", () => {
        if (activeResponse === null) signal.removeEventListener("abort", onAbort);
      });
    }
    if (body !== null) request.write(body);
    request.end();
  });
}

/** 直连抓取：不读 env 代理、不用宿主全局 dispatcher，手动跟最多 5 次跳转。 */
async function rawDirectFetch(input, init, lookup) {
  const options = init === undefined || init === null ? {} : init;
  let rawUrl;
  let inputMethod;
  let inputHeaders;
  let inputBody;
  if (typeof input === "string") {
    rawUrl = input;
  } else if (input instanceof URL) {
    rawUrl = input.href;
  } else if (input !== null && typeof input === "object" && typeof input.url === "string") {
    rawUrl = input.url;
    inputMethod = typeof input.method === "string" ? input.method : undefined;
    inputHeaders = input.headers;
    if (typeof input.arrayBuffer === "function" && typeof input.clone === "function") {
      const clone = input.clone();
      const buffer = await clone.arrayBuffer();
      if (buffer.byteLength > 0) inputBody = Buffer.from(buffer);
    }
  } else {
    throw new TypeError("net-rescue: 无法识别的 fetch 入参");
  }
  const method = String(options.method ?? inputMethod ?? "GET").toUpperCase();
  const headers = { ...headersToObject(inputHeaders), ...headersToObject(options.headers) };
  // 裸 node:https 默认不发 UA，而上游（实测 Trae）把「没有 UA」也当裸客户端 → 补一个。
  if (headers["user-agent"] === undefined || headers["user-agent"] === "") headers["user-agent"] = DEFAULT_USER_AGENT;
  const body = await bodyToBuffer(options.body ?? inputBody);
  if (body !== null) {
    if (headers["content-length"] === undefined) headers["content-length"] = String(body.byteLength);
    if (headers["content-type"] === undefined && options.body instanceof URLSearchParams) {
      headers["content-type"] = "application/x-www-form-urlencoded;charset=UTF-8";
    }
  }
  const signal = options.signal ?? null;
  const redirectMode = typeof options.redirect === "string" ? options.redirect : "follow";

  let url = new URL(rawUrl);
  let currentMethod = method;
  let currentBody = body;
  let currentHeaders = headers;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await directOnce(url, currentMethod, currentHeaders, currentBody, signal, lookup);
    if (redirectMode !== "follow" || !REDIRECT_STATUS.has(response.status)) return response;
    const location = response.headers.get("location");
    if (location === null || location === "") return response;
    await response.body?.cancel().catch(() => {});
    const nextUrl = new URL(location, url);
    if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
      throw new Error("net-rescue: 非法跳转协议");
    }
    if (BLOCKED_METADATA_HOSTS.has(nextUrl.hostname.toLowerCase())) {
      throw new Error("net-rescue: 拒绝跳转到元数据地址");
    }
    if (nextUrl.origin !== url.origin) {
      delete currentHeaders.authorization;
      delete currentHeaders.cookie;
      delete currentHeaders["x-api-key"];
      delete currentHeaders["proxy-authorization"];
    }
    url = nextUrl;
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === "POST")) {
      currentMethod = "GET";
      currentBody = null;
      delete currentHeaders["content-length"];
      delete currentHeaders["content-type"];
    }
  }
  throw new Error("net-rescue: 跳转次数超限");
}

/**
 * 显式直连抓取 —— **完全不经过 globalThis.fetch**。
 *
 * 为什么 provider 的请求点要用它：billion-context 之类插件会用 defineProperty 把
 * globalThis.fetch 换成自己的包装（实测 name === "patched"），装在我们外面的兜底
 * 因此可能永远拿不到调用（fetchRescueInfo().outermost === false，rescue 计数不涨，
 * 调用方却照旧抛 "fetch failed"）。请求点改成显式调用这里，装配顺序就再也不是变量。
 *
 * 顺序：undici 直连 Agent（不读 env 代理）→ 裸 node:https/http。两者都不碰代理。
 * 第二步只在 canResend 允许时才走，POST 断在收发阶段会直接抛出，由调用方决定换路还是报错。
 */
export async function directFetch(input, init, lookup) {
  const raw = init === undefined || init === null ? {} : init;
  /**
   * ux-v43：分叉之前先补默认 UA。
   * undici.fetch 不补会自己塞 "undici" —— 实测被 Trae 网关按裸客户端回 4011；
   * rawDirectFetch 那条压根不发 UA，同样中招。补在这里，两种走法一致。
   */
  const options = withDefaultUserAgent(input, raw);
  // 只有显式传入的 HTTPS 解析器走一次性连接。禁止把选中的地址或认证头带到跳转目标。
  if (typeof lookup === "function") {
    if (typeof input !== "string" || new URL(input).protocol !== "https:") throw new TypeError("Expected an HTTPS URL");
    return rawDirectFetch(input, { ...options, redirect: "manual" }, lookup);
  }
  const urlOf = typeof input === "string" ? input : input !== null && input !== undefined && typeof input.url === "string" ? input.url : "";
  const dispatcher = await directDispatcher();
  if (dispatcher !== null && undiciNs !== null) {
    try {
      raw.beforeSend?.();
      const response = await undiciNs.fetch(input, { ...options, dispatcher });
      stats.directOk += 1;
      return response;
    } catch (error) {
      stats.directFail += 1;
      stats.lastDirectError = noteError(error);
      if (!canResend(input, options, error)) throw error;
    }
  }
  try {
    raw.beforeSend?.();
    const response = await rawDirectFetch(input, options);
    stats.directOk += 1;
    return response;
  } catch (rawError) {
    stats.directFail += 1;
    stats.lastDirectError = noteError(rawError) + " @raw " + urlOf;
    throw rawError;
  }
}

/* ────────────────────────── 安装与诊断 ────────────────────────── */

/** 最近若干次「进过兜底」的调用，供状态接口排障用。 */
const recent = [];

function redactDiagnosticUrl(raw) {
  const text = String(raw ?? "");
  try {
    const u = new URL(text);
    return u.origin + u.pathname;
  } catch {
    return text.split(/[?#]/u)[0];
  }
}

function noteRecent(record) {
  recent.unshift(record);
  if (recent.length > 20) recent.length = 20;
}

const stats = {
  attempts: 0,
  reentries: 0,
  networkFailures: 0,
  dispatcherOk: 0,
  dispatcherFail: 0,
  rawOk: 0,
  rawFail: 0,
  directOk: 0,
  directFail: 0,
  lastDirectError: null,
  lastDispatcherError: null,
  lastRawError: null,
  lastRescue: null,
};

function noteError(error) {
  if (error === undefined || error === null) return "unknown";
  const code = error.code ?? error.cause?.code;
  const message = error instanceof Error ? error.message : String(error);
  return code !== undefined && code !== null ? String(code) + ": " + message : message;
}

/** 剥离己方旧版 wrapper 标记，最多剥 16 层以防环引用。 */
function unwrapFetch(fn) {
  let cursor = fn;
  for (let i = 0; i < 16; i += 1) {
    if (typeof cursor !== "function" || cursor[TAG] !== TAG || typeof cursor[ORIG] !== "function") break;
    const inner = cursor[ORIG];
    if (inner === cursor) break;
    cursor = inner;
  }
  return cursor;
}

/** 造一个绑定到 state 的稳定兜底 fetch；通过 rescueDepth 防止重入套娃。 */
function buildStableWrapper(state) {
  const wrapped = async function fetchRescue(input, init) {
    // 其他插件可能已捕获这层包装。卸载后直接委托给安装前的实现。
    if (state.detached) return state.anchor(input, init);
    if (rescueDepth.getStore() === true) {
      stats.reentries += 1;
      const fallback = typeof state.anchor === "function" ? state.anchor : state.base;
      if (typeof fallback !== "function" || fallback === wrapped) {
        throw new TypeError("net-rescue: re-entrant fetch without valid anchor");
      }
      return await fallback(input, init);
    }
    stats.attempts += 1;
    const target = typeof state.base === "function" ? state.base : state.anchor;
    if (typeof target !== "function" || target === wrapped) {
      throw new TypeError("net-rescue: missing underlying fetch target");
    }
    const urlOf = typeof input === "string" ? input : input !== null && input !== undefined && typeof input.url === "string" ? input.url : "";
    try {
      return await rescueDepth.run(true, () => target(input, init));
    } catch (error) {
      if (!canResend(input, init, error)) throw error;
      stats.networkFailures += 1;
      const abortSignal = init !== undefined && init !== null ? init.signal : undefined;
      if (abortSignal !== undefined && abortSignal !== null && abortSignal.aborted === true) throw error;
      const safeUrl = redactDiagnosticUrl(urlOf);
      const dispatcher = await directDispatcher();
      if (dispatcher !== null) {
        try {
          const response = await rescueDepth.run(true, () => target(input, { ...(init || {}), dispatcher }));
          stats.dispatcherOk += 1;
          noteRecent({ url: safeUrl, stage: "dispatcher", status: response.status, first: noteError(error), at: Date.now() });
          return response;
        } catch (retryError) {
          stats.dispatcherFail += 1;
          stats.lastDispatcherError = noteError(retryError);
          // 第二次也可能已经发到上游，再试之前重新判断。
          if (!repeatIsSafe(input, init, retryError)) throw retryError;
        }
      }
      try {
        const response = await rawDirectFetch(input, init);
        stats.rawOk += 1;
        stats.lastRescue = { url: safeUrl, at: Date.now() };
        noteRecent({ url: safeUrl, stage: "raw", status: response.status, first: noteError(error), at: Date.now() });
        return response;
      } catch (rawError) {
        stats.rawFail += 1;
        stats.lastRawError = noteError(rawError);
        noteRecent({ url: safeUrl, stage: "fail", status: 0, first: noteError(error), second: noteError(rawError), at: Date.now() });
        throw error;
      }
    }
  };
  try {
    Object.defineProperty(wrapped, "name", { value: "fetchRescue", configurable: true });
  } catch {
    /* 名称改不了不影响行为 */
  }
  wrapped[TAG] = TAG;
  Object.defineProperty(wrapped, ORIG, {
    configurable: true,
    enumerable: false,
    get: () => state.anchor ?? state.base,
  });
  return wrapped;
}

/**
 * 安装兜底。返回 { installed, reason, tag, version }；同版本重复调用是空操作。
 * options.tag 只用于日志前缀。
 */
export function installFetchRescue(options = {}) {
  const g = globalThis;
  const previous = g[STATE];
  const tag = typeof options.tag === "string" && options.tag !== "" ? options.tag : "dsh-camel-pool";
  const current = g.fetch;
  if (typeof current !== "function") return { installed: false, reason: "no-fetch", version: VERSION };
  const reusable = previous !== undefined && previous !== null
    && previous.version === VERSION
    && typeof previous.setBase === "function"
    && typeof previous.wrapped === "function";
  const state = reusable
    ? previous
    : { version: VERSION, tag, anchor: null, base: null, wrapped: null, getter: null, setBase: null };

  if (typeof state.wrapped !== "function") {
    state.wrapped = buildStableWrapper(state);
  }

  /**
   * 换底：别人（billion-context / dsh-cost-meter 之类）赋值 globalThis.fetch 时也会走到这里。
   * 保持 state.wrapped 引用稳定、不重建闭包，只更新 base，并通过 rescueDepth 截断重入。
   */
  state.setBase = (next) => {
    if (typeof next !== "function") return;
    if (next === state.base || next === state.wrapped) return;
    const unwrapped = unwrapFetch(next);
    if (typeof unwrapped !== "function" || unwrapped === state.wrapped) return;
    if (typeof state.anchor !== "function") state.anchor = unwrapped;
    state.base = unwrapped;
  };
  /**
   * 重复安装是空操作，不是"再包一层"。
   *
   * 判据三条同时成立：同版本状态可复用、globalThis.fetch 已经是我们的访问器、
   * 且访问器回的就是当前这份 wrapper。少任何一条都得继续往下走 —— 说明中途
   * 有人赋值过 globalThis.fetch（billion-context 那种），需要重新挂底。
   *
   * tag 只在首次安装时写：重复调用换个 tag 不该把已有的诊断标记改掉，
   * 否则日志里分不清是哪次启动装的。
   */
  if (reusable) {
    const desc = Object.getOwnPropertyDescriptor(g, "fetch");
    const stillOurs = desc !== undefined && desc !== null
      && desc.get === state.getter
      && typeof desc.get === "function"
      && desc.get() === state.wrapped;
    if (stillOurs) return { installed: false, reason: "already", tag: state.tag ?? tag, version: VERSION };
  }
  const initialBase = unwrapFetch(current);
  if (typeof initialBase === "function" && initialBase !== state.wrapped) {
    state.anchor = initialBase;
    state.base = initialBase;
  }

  const descriptor = Object.getOwnPropertyDescriptor(g, "fetch");
  const isOurs = descriptor !== undefined && descriptor !== null
    && descriptor.get === state.getter
    && typeof descriptor.set === "function";
  if (!isOurs) {
    if (descriptor !== undefined && descriptor !== null && descriptor.configurable === false) {
      return { installed: false, reason: "non-configurable", tag, version: VERSION };
    }
    const getter = function fetchRescueGet() {
      return state.wrapped;
    };
    getter[INSTALL_MARK] = INSTALL_MARK;
    state.getter = getter;
    const setter = function fetchRescueSet(next) {
      state.setBase(next);
    };
    Object.defineProperty(g, "fetch", {
      configurable: true,
      enumerable: descriptor !== undefined && descriptor !== null ? descriptor.enumerable !== false : true,
      get: getter,
      set: setter,
    });
  } else {
    g.fetch = state.wrapped;
  }
  g[STATE] = state;
  g[INSTALLED] = state.tag;
  const upgraded = previous !== undefined && previous !== null;
  return { installed: true, reason: upgraded ? "upgraded" : "ok", tag, version: VERSION };
}

/** 多个挂载共享一层包装，最后一次卸载只恢复自己接管的 fetch。 */
export function acquireFetchRescue(options) {
  const target = globalThis;
  const saved = Object.getOwnPropertyDescriptor(target, "fetch");
  const result = installFetchRescue(options);
  const state = target[STATE];
  if (result.installed) state.lease = { saved, count: 0 };
  const lease = state?.lease;
  if (!lease || (!result.installed && result.reason !== "already")) return result;
  lease.count++;
  let released = false;
  return { ...result, release() {
    if (released) return;
    released = true;
    if (--lease.count || target[STATE] !== state || state.lease !== lease) return;
    const descriptor = Object.getOwnPropertyDescriptor(target, "fetch");
    // 后装的插件直接替换了属性描述符时，不能把它覆盖掉。
    if (descriptor?.get === state.getter && descriptor.configurable) {
      const old = lease.saved;
      if (!old) {
        delete target.fetch;
        if (state.base !== state.anchor) target.fetch = state.base;
      } else if ("value" in old) {
        Object.defineProperty(target, "fetch", { ...old, value: state.base });
      } else {
        Object.defineProperty(target, "fetch", old);
        if (state.base !== state.anchor) old.set?.call(target, state.base);
      }
    }
    state.detached = true;
    delete target[STATE];
    delete target[INSTALLED];
  } };
}

/** 只读诊断：兜底是否已装、直连通道是否可用、救回过几次（不含任何凭据）。 */
export function fetchRescueInfo() {
  const state = globalThis[STATE];
  // 标记兼容两种历史写法：字符串 tag（当前）与旧版本的 true。
  const existing = globalThis[INSTALLED];
  return {
    version: state !== undefined && state !== null ? state.version : 0,
    installed: typeof existing === "string" || existing === true,
    tag: state !== undefined && state !== null ? state.tag ?? null : null,
    outermost: state !== undefined && state !== null ? globalThis.fetch === state.wrapped : false,
    anchor: state !== undefined && state !== null && typeof state.anchor === "function" ? state.anchor.name || "anonymous" : null,
    base: state !== undefined && state !== null && typeof state.base === "function" ? state.base.name || "anonymous" : null,
    directAgent: directAgent === null ? "none" : "ready",
    rawDirect: true,
    userAgent: DEFAULT_USER_AGENT,
    ...stats,
    recent: recent.map((item) => ({ ...item })),
  };
}
