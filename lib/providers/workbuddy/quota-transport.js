import { lookup as lookupHost } from "node:dns/promises";
import { isIP } from "node:net";
import https from "node:https";
import { singleFlight } from "../../state/single-flight.js";

const QUOTA_URLS = new Set([
  "https://www.codebuddy.cn/v2/billing/meter/get-user-resource",
  "https://www.codebuddy.cn/v2/billing/meter/get-enterprise-user-usage",
  "https://www.workbuddy.ai/v2/billing/meter/get-user-resource",
]);
const TTL_MS = 30_000;
const FAIL_COOLDOWN_MS = 5 * 60_000;
const MAX_ATTEMPTS = 4;

const RETRYABLE_TRANSPORT_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ECONNREFUSED",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "ERR_STREAM_PREMATURE_CLOSE",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_ABORTED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const RETRYABLE_TRANSPORT_TEXT = /socket hang up|before secure TLS connection was established|other side closed|terminated|fetch failed|ECONNRESET/i;
const CERT_ERROR_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
]);

function isQuotaCertError(error) {
  let cursor = error;
  for (let depth = 0; cursor !== undefined && cursor !== null && depth < 6; depth += 1) {
    const code = typeof cursor.code === "string" ? cursor.code : "";
    if (CERT_ERROR_CODES.has(code) || code.startsWith("CERT_") || code.startsWith("ERR_TLS_CERT_")) {
      return true;
    }
    cursor = cursor.cause;
  }
  return false;
}

function isQuotaTransportRetryable(error) {
  if (!error || error.name === "AbortError" || isQuotaCertError(error)) return false;
  let cursor = error;
  for (let depth = 0; cursor !== undefined && cursor !== null && depth < 6; depth += 1) {
    const code = typeof cursor.code === "string" ? cursor.code : "";
    const errno = typeof cursor.errno === "string" ? cursor.errno : "";
    const message = typeof cursor.message === "string" ? cursor.message : "";
    if ((code !== "" && RETRYABLE_TRANSPORT_CODES.has(code)) || (errno !== "" && RETRYABLE_TRANSPORT_CODES.has(errno))) {
      return true;
    }
    if (RETRYABLE_TRANSPORT_TEXT.test(message)) return true;
    cursor = cursor.cause;
  }
  return false;
}

function isQuotaBodyReplayable(body) {
  if (typeof ReadableStream === "function" && body instanceof ReadableStream) return false;
  return true;
}

function createQuotaAbortError() {
  if (typeof DOMException === "function") return new DOMException("The operation was aborted.", "AbortError");
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

// TCP 和 TLS 都成功后仍可能被重置。只探测公开根路径，404 等 HTTP 响应也能证明连接已通。
// 不使用业务请求的 URL、请求头或请求体，不跟随重定向。
function probeOrigin(hostname, candidate, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname, servername: hostname, port: 443, method: "HEAD", path: "/",
      agent: false, rejectUnauthorized: true, autoSelectFamily: false, signal,
      lookup: (_host, _options, done) => done(null, candidate.address, candidate.family),
    }, res => {
      res.on("error", () => {});
      res.resume();
      resolve();
    });
    req.once("error", reject);
    req.end();
  });
}

// 两个账号只共享域名探测与故障冷却，永远各自发送自己的额度查询。缓存不落盘。
export function createQuotaFetch(fetchDirect, options = {}) {
  const resolveFn = options.resolve ?? lookupHost;
  const probeFn = options.probe ?? probeOrigin;
  const nowFn = options.now ?? Date.now;
  const failCooldownMs = Number.isFinite(options.failCooldownMs) && options.failCooldownMs >= 0
    ? options.failCooldownMs
    : FAIL_COOLDOWN_MS;
  const pending = new Map();
  const cache = new Map();
  const penalties = new Map();

  function markFailed(host, ip) {
    const currentTime = nowFn();
    let hostPenalties = penalties.get(host);
    if (!hostPenalties) {
      hostPenalties = new Map();
      penalties.set(host, hostPenalties);
    } else {
      for (const [entryIp, expires] of hostPenalties) {
        if (expires <= currentTime) hostPenalties.delete(entryIp);
      }
    }
    hostPenalties.set(ip, currentTime + failCooldownMs);
    if (cache.get(host)?.address === ip) cache.delete(host);
  }

  function isPenalized(host, ip) {
    const hostPenalties = penalties.get(host);
    if (!hostPenalties) return false;
    const expires = hostPenalties.get(ip);
    if (expires === undefined) return false;
    if (expires <= nowFn()) {
      hostPenalties.delete(ip);
      return false;
    }
    return true;
  }

  function clearPenalty(host, ip) {
    const hostPenalties = penalties.get(host);
    if (!hostPenalties) return;
    hostPenalties.delete(ip);
    if (hostPenalties.size === 0) penalties.delete(host);
  }

  async function probeCandidates(host, exclude) {
    const prevCached = cache.get(host);
    // 系统解析不能取消，超时后释放单飞任务，迟到的结果不得启动探测。
    const deadline = AbortSignal.timeout(3500);
    const timeout = new Promise((_, reject) => {
      deadline.addEventListener("abort", () => reject(deadline.reason), { once: true });
    });
    const answers = await Promise.race([resolveFn(host, { all: true }), timeout]);
    const unique = new Map();
    for (const row of answers) {
      if ((row.family === 4 || row.family === 6) && isIP(row.address) === row.family) {
        if (exclude?.has(row.address)) continue;
        unique.set(row.address, row);
      }
    }
    if (exclude?.size > 0 && unique.size === 0) return null;
    const score = ip => isPenalized(host, ip) ? 2 : ip === prevCached?.address ? 0 : 1;
    const ordered = [...unique.values()].sort((a, b) => score(a.address) - score(b.address));
    // 限制探测开销，给积分池的 10 秒超时留出发送额度请求的时间。
    for (const row of ordered.slice(0, 8)) {
      if (deadline.aborted) break;
      try {
        await probeFn(host, row, AbortSignal.any([deadline, AbortSignal.timeout(1200)]));
      } catch {
        markFailed(host, row.address);
        continue;
      }
      const choice = { address: row.address, family: row.family, expires: nowFn() + TTL_MS };
      cache.set(host, choice);
      clearPenalty(host, row.address);
      return choice;
    }
    if (exclude?.size > 0) return null;
    throw new Error("WorkBuddy 额度服务连接失败 (fetch failed)");
  }

  async function select(host, exclude) {
    const cached = cache.get(host);
    if (cached && cached.expires > nowFn() && !exclude?.has(cached.address)) return cached;

    const inflight = pending.get(host);
    if (inflight) {
      try {
        const resolved = await inflight;
        if (resolved && !exclude?.has(resolved.address)) return resolved;
      } catch (error) {
        if (!exclude?.size) throw error;
      }
    }

    const refreshed = cache.get(host);
    if (refreshed && refreshed.expires > nowFn() && !exclude?.has(refreshed.address)) return refreshed;

    if (!exclude || exclude.size === 0) {
      return singleFlight(pending, host, () => probeCandidates(host));
    }

    if (!pending.has(host)) {
      const picked = await singleFlight(pending, host, () => probeCandidates(host, exclude));
      if (picked && !exclude.has(picked.address)) return picked;
      if (picked === null) return null;
    }
    return probeCandidates(host, exclude);
  }

  return async function fetchQuota(url, init) {
    if (!QUOTA_URLS.has(url) || init?.method !== "POST") throw new TypeError("Invalid WorkBuddy quota endpoint");
    const host = new URL(url).hostname;
    const tried = new Set();
    let lastError;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      if (init.signal?.aborted) throw lastError ?? createQuotaAbortError();
      let chosen;
      let noMoreCandidates = false;
      const lookup = (name, _options, done) => {
        if (name !== host) return done(new Error("WorkBuddy quota host mismatch"));
        select(host, tried.size > 0 ? tried : undefined).then(row => {
          if (row === null) {
            noMoreCandidates = true;
            done(lastError ?? new Error("WorkBuddy 额度服务连接失败 (fetch failed)"));
            return;
          }
          chosen = row;
          done(null, row.address, row.family);
        }, done);
      };
      try {
        // 只替换本次连接的解析结果，原域名仍用于 Host、SNI 和证书校验。
        const rawResponse = await fetchDirect(url, init, lookup);
        // 必须把只读额度响应体完整读完才算本次传输成功：部分同域名地址会在返回 HTTP 200
        // 响应头之后于 chunked 传输中途 ECONNRESET (aborted)。在此完整读入后再包装返回，
        // 中途断连才能被当次捕获、记入冷却并切换至同域名其它地址。
        const nullBody = rawResponse.status === 204 || rawResponse.status === 205 || rawResponse.status === 304;
        const payload = nullBody || rawResponse.body === null ? null : await rawResponse.arrayBuffer();
        return new Response(payload, {
          status: rawResponse.status,
          statusText: rawResponse.statusText,
          headers: rawResponse.headers,
        });
      } catch (error) {
        if (init.signal?.aborted || noMoreCandidates || !chosen) throw error;
        markFailed(host, chosen.address);
        tried.add(chosen.address);
        lastError = error;
        // 仅针对上述 3 个只读额度查询端点，在传输层断连时切换到同域名未尝试的地址。
        if (attempt + 1 < MAX_ATTEMPTS && isQuotaBodyReplayable(init.body) && isQuotaTransportRetryable(error)) {
          continue;
        }
        throw error;
      }
    }
    throw lastError ?? new Error("WorkBuddy 额度服务连接失败 (fetch failed)");
  };
}
