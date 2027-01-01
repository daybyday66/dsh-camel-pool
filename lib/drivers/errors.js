/**
 * @typedef {"auth"|"quota"|"rate-limit"|"account-restricted"|"capacity"|"transport"|"upstream"|"invalid"|"model_access_denied"|"context_overflow"|"content_filter"|"local_gate"|"aborted"|"model_cap"} DriverFailure
 * The v1 facade still reports gate/model-access and quota + reason.
 */

/** Check-in actions are not inference failures and must not trip a breaker. */
export function checkinFailureState(kind, code) {
  return kind === "dumate" && String(code) === "410105" ? "manual-required" : undefined;
}

/**
 * dsh-pool —— 上游错误与流内异常纯函数分类器。
 *
 * 从 lib/providers/pool/index.js 抽离的零状态纯函数：
 * 识别配额耗尽、流内假 200 额度错误、上游时间窗拒绝、结构化错误体（error.kind）、
 * 本机拦截层（bili_gate_*）与账号级鉴权失败。
 */

/** 上游是不是在说"没额度了"（各家文案不同，认几个稳定特征）。 */
export function looksLikeQuota(text) {
  if (typeof text !== "string" || text === "") return false;
  return /insufficient[_ ]?(quota|balance|credit)|quota[_ ]?exceed|rate[_ ]?limit|too many requests|积分不足|额度不足|余额不足|配额不足|限流|频率限制|usage limit/iu.test(text);
}

/** 一段 data 负载是不是额度错误。只看解析后的顶层字段，模型正文里写什么都不影响。 */
function quotaPayload(payload, errorEvent) {
  if (!looksLikeQuota(payload)) return false;
  if (errorEvent) return true;
  const doc = firstJsonObject(payload);
  if (doc === undefined) return false;
  const { error } = doc;
  // 有的上游会同时回 "choices": [] 与 "error": {...}，所以先看 error。"error": null 是正常帧。
  if (typeof error === "string" ? error.trim() !== "" : error !== null && typeof error === "object" && Object.keys(error).length > 0) {
    return looksLikeQuota([JSON.stringify(error), str(doc.message)].join("\n"));
  }
  if ("choices" in doc) return false;
  // 不带 error、整份就是业务错误的写法，如 {"code":4011,"message":"rate limit"}。
  return looksLikeQuota([doc.code, doc.type, doc.message, doc.msg].map(str).join("\n"));
}

/**
 * 流内额度错误扫描器：有些渠道 HTTP 200 但 SSE/JSON body 里才吐额度错误。
 *
 * 按行喂入，跨块的半行会留到下一次，每行只解析一遍。命中时返回那一帧的原文，
 * 供调用方从**同一帧**读业务码和重试时间，没有命中返回空串。
 */
export function createQuotaScanner() {
  // 单行超过这个长度就不是错误帧，整行跳过，避免缓冲无限增长。
  const LINE_LIMIT = 64 * 1024;
  let carry = "";
  let skipping = false;
  let errorEvent = false;
  let finished = false;
  function line(text) {
    if (text === "") { errorEvent = false; return ""; }
    const event = /^event:\s*(\S+)/iu.exec(text);
    if (event !== null) { errorEvent = event[1].toLowerCase() === "error"; return ""; }
    const payload = /^data:(.*)$/su.exec(text)?.[1] ?? (text.startsWith("{") ? text : "");
    if (!finished && payload.includes("[DONE]") && payload.trim() === "[DONE]") finished = true;
    if (!finished && /"finish_reason"\s*:\s*"/u.test(payload)) {
      try {
        const doc = JSON.parse(payload);
        finished = Array.isArray(doc?.choices) && doc.choices.some(c => typeof c?.finish_reason === "string" && c.finish_reason !== "");
      } catch { /* 模型正文或不完整 JSON 都不是终止信号 */ }
    }
    if (payload === "" || !quotaPayload(payload, errorEvent)) return "";
    return (errorEvent ? "event: error\n" : "") + text;
  }
  return {
    get finished() { return finished; },
    push(chunk) {
      const lines = (carry + chunk).split("\n");
      carry = lines.pop();
      let hit = "";
      for (const item of lines) {
        const found = skipping || item.length > LINE_LIMIT ? "" : line(item.replace(/\r$/u, ""));
        skipping = false;
        if (hit === "") hit = found;
      }
      if (carry.length > LINE_LIMIT) { carry = ""; skipping = true; }
      return hit;
    },
  };
}

/** 在一段完整文本里找额度错误帧，返回该帧原文或空串。 */
export function quotaErrorFrame(text) {
  if (!looksLikeQuota(text)) return "";
  const hit = createQuotaScanner().push(text + "\n");
  if (hit !== "") return hit;
  // 带缩进的多行 JSON：逐行看不出结构，按整份解析。
  return /^\uFEFF?\s*\{/u.test(text) && quotaPayload(text, false) ? text : "";
}

export function streamQuotaError(text) {
  return quotaErrorFrame(text) !== "";
}

/**
 * 流内非限流错误判定：部分上游（如 CodeArts 内容审核拒答）会回 HTTP 200，
 * 但首帧即吐出带 `error` 字段的 SSE 块（无有效正文内容）。
 * 返回 `{ kind, message }` 或 `null`；只有未携带非空正文时才拦截。
 */
export function streamBodyError(text) {
  if (typeof text !== "string" || text === "") return null;
  const doc = firstJsonObject(text);
  if (doc !== undefined && doc !== null && typeof doc === "object" && doc.error && typeof doc.error === "object") {
    const firstChoice = Array.isArray(doc.choices) ? doc.choices[0] : undefined;
    const delta = firstChoice && typeof firstChoice === "object" ? firstChoice.delta : undefined;
    const hasContent = typeof delta?.content === "string" && delta.content !== "";
    const hasReasoning = typeof delta?.reasoning_content === "string" && delta.reasoning_content !== "";
    const hasTools = Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0;
    if (!hasContent && !hasReasoning && !hasTools) {
      const rawKind = str(doc.error.kind) || str(doc.error.type) || str(doc.error.code);
      const msg = str(doc.error.message) || str(doc.error.code) || "stream error";
      let kind = "upstream";
      // `input_sensitive_content` 是另一套上游审核码（不带 kind），同样属于内容拒答：判成
      // content_filter 才会触发暂停该路由 + 换线，否则只会当成普通过错重试同一路由。
      if (rawKind === "content_filter" || /input.?sensitive/iu.test(rawKind)) kind = "content_filter";
      else if (rawKind === "session_dead" || rawKind === "iam_stale" || rawKind === "auth") kind = "auth";
      else if (rawKind === "quota") kind = "quota";
      else if (rawKind === "capacity") kind = "capacity";
      else if (rawKind === "context_overflow" || doc.error.code === "context_overflow") kind = "context_overflow";
      else if (rawKind === "model_access_denied" || doc.error.code === "model_access_denied") kind = "model_access_denied";
      else if (rawKind === "local_gate" || rawKind === "gate") kind = "local_gate";
      else if (rawKind === "aborted") kind = "aborted";
      else if (rawKind === "invalid") kind = "invalid";
      else if (rawKind === "transport") kind = "transport";
      else if (/无法提供.*建议|编程助手|content.?filter|敏感|违规|safety|policy/iu.test(msg)) kind = "content_filter";
      else if (looksLikeQuota(msg)) kind = "quota";
      return { kind, message: msg };
    }
  }
  if (/event:\s*error/iu.test(text) && !/"content"\s*:\s*"[^"]+"/u.test(text)) {
    return { kind: "upstream", message: "SSE error event" };
  }
  return null;
}

/**
 * 「上游拒绝窗口」判定：Code Assist 这个 standard-tier 账号会按时间窗整段拒 generate，
 * 三种文案轮着来 ——
 *   400 FAILED_PRECONDITION "User location is not supported for the API use."
 *   404 NOT_FOUND       "Requested entity was not found."
 *   503 UNAVAILABLE     "No capacity available for model ..."
 * 它们既不是账号失效（不记 10 分钟 auth），也不是额度耗尽（不该清 latch / 记 60s），
 * 而是上游短时波动：窗口一翻转请求就通。故单独归一类 upstream，只冷却 15 秒，
 * 下一请求立刻 probe，避免 60s 硬锁死把用户按在 402/502 上。
 */
export function looksLikeUpstreamRejection(status, text) {
  const s = typeof text === "string" ? text.slice(0, 2000) : "";
  // 503 不等于「上游拒绝窗口」：过载/限流的空正文按 transport 处理，只有明确的容量文案才进 15s upstream。
  if (status === 503) return s === "" ? false : /no capacity|capacity available|UNAVAILABLE|overloaded|service unavailable/iu.test(s);
  if (status === 502) return s === "" ? false : /"code"\s*:\s*11134\b|model provider is temporarily unavailable/iu.test(s);
  if (s === "") return false;
  if (status === 400) return /FAILED_PRECONDITION|not supported for the API use|User location is not supported/iu.test(s);
  if (status === 404) return /Requested entity was not found|NOT_FOUND/iu.test(s);
  return false;
}


/**
 * ux-v14（P2-5）：优先读结构化错误体。
 *
 * 各适配层现在都会在错误体里挂 error.kind（池内核词汇：session_dead / iam_stale /
 * quota / upstream / transport / invalid）。以前池只能拿正文跑英文正则，而 codearts 适配层回的是
 * 中文人话（upstreamErrorMessage 的产物），「IAM token 已失效」永远匹配不上
 * looksLikeAuthFailure，被降级成 60 秒 transport 冷却 —— 掉登录的号每 60 秒白撞一次上游。
 *
 * 返回池内核四类之一或 invalid；没有结构化 kind 时返回 null，交回正则兜底。
 *
 * invalid 是「这个请求本身不合法」——典型是 codearts 适配层用本地窗口预检
 * 判定装不下（code=context_overflow）。它必须跟 auth / transport 分开：
 * 记熔断会把一条完全健康的路由冷却 60 秒，而换个更小的请求本来就能成功。
 */
export function str(value) {
  return typeof value === "string" ? value : "";
}

/**
 * 从任意错误正文里挖出第一个完整 JSON 对象。
 * 兼容 BOM、SSE 的 data: 前缀、以及后面跟着的日志尾巴 —— 以前只认整段纯 JSON，
 * 于是 "data: {...}" 或截断到 4000 字节内但后面还有内容时直接失效，auth 被降级成 60s transport。
 */
export function firstJsonObject(text) {
  const stripped = text.replace(/^\uFEFF/u, "").replace(/^\s*data:\s*/u, "");
  const start = stripped.indexOf("{");
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  const limit = Math.min(stripped.length, start + 40000);
  for (let i = start; i < limit; i += 1) {
    const ch = stripped[i];
    if (inString) {
      if (ch === String.fromCharCode(92)) i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(stripped.slice(start, i + 1)); } catch { return undefined; }
      }
    }
  }
  return undefined;
}

/**
 * 小浣熊限流错误的本地作用域（只认 type=rate_limit_error，其它业务码交回调用方）：
 *   200109 = 账号级临时限制（检测到异常调用或非官方客户端访问，数小时后自动解除）→ account-restricted
 *   200113 = 短时用量限流（「短时间内使用量较高，请稍后再试」）→ rate-limit
 * 官方没有给出触发阈值；这里只做归类，不改变上游的判定。
 */
export function xiaohuanxiongRateLimitScope(channel, error) {
  if (channel !== "xiaohuanxiong") return null;
  if (!error || typeof error !== "object" || error.type !== "rate_limit_error") return null;
  const code = String(error.code);
  if (code === "200109") return "account-restricted";
  if (code === "200113") return "rate-limit";
  return null;
}

/** HTTP 200 但流内/正文里才吐出的限流错误：取第一个 JSON 对象的 error 再判作用域。 */
export function streamRateLimitScope(channel, text) {
  return xiaohuanxiongRateLimitScope(channel, firstJsonObject(str(text))?.error);
}

function traeRateLimit(status, kind, error) {
  return status === 502 && kind === "upstream" &&
    /^trae upstream \(http 502\):[^\r\n]*\b(?:exceeded the rate limit|too many requests)\b/iu.test(str(error?.message));
}

/** 仅按明确的上游错误确定暂停范围，普通 403 仍由鉴权分支处理。 */
export function refusalScope(channel, status, text) {
  if (status !== 403 && status !== 429 && !(status === 502 && channel === "trae")) return null;
  const error = firstJsonObject(str(text))?.error;
  if (status === 403 && error?.code === "model_access_denied" &&
      (!error.kind || error.kind === "invalid")) return "model-access";
  if (status === 429) {
    return xiaohuanxiongRateLimitScope(channel, error) ?? "rate-limit";
  }
  if (traeRateLimit(status, error?.kind || error?.type || error?.code, error)) return "rate-limit";
  return null;
}

export function structuredFailureKind(status, text) {
  if (typeof text !== "string" || text === "") return null;
  const doc = firstJsonObject(text);
  if (doc === undefined || doc === null || typeof doc !== "object") return null;
  const error = doc.error;
  const raw = error && typeof error === "object" ? str(error.kind) || str(error.type) || str(error.code) : "";
  // 兼容多种写法：error.kind / error.type / error.code，或顶层 kind。
  const kind = raw !== "" ? raw : str(doc.kind);
  if (kind === "session_dead" || kind === "iam_stale" || kind === "auth") return "auth";
  if (kind === "context_overflow" || error?.code === "context_overflow") return "context_overflow";
  if (kind === "model_access_denied" || (status === 403 && error?.code === "model_access_denied" && kind === "invalid")) return "model_access_denied";
  if (kind === "model_cap") return "model_cap";
  if (kind === "local_gate" || kind === "gate") return "local_gate";
  if (kind === "content_filter" || kind === "aborted" || kind === "rate-limit" || kind === "account-restricted") return kind;
  if (kind === "quota") return "quota";
  // Trae 将首帧的限流消息包装成 502/upstream。仅对明确的限流消息沿用 429 冷却，
  // 保留对外响应格式，其他服务的结构化分类不变。
  if (traeRateLimit(status, kind, error)) return "quota";
  if (kind === "upstream") return "upstream";
  if (kind === "transport") return "transport";
  if (kind === "invalid") return "invalid";
  if (kind === "capacity") return "capacity";
  return null;
}

/**
 * 本机拦截层（billion-context 的 silent-direct 闸门）拒绝掉的请求。
 *
 * 它不是上游的错：请求根本没出网，上游一次都没被打到。响应体形如
 * {"error":{"code":"bili_gate_oversize_refusal_unattributed_bytes",...}}，
 * code 前缀 bili_gate_ 是稳定契约，正文里还有
 * "billion-context refused this request locally"。
 *
 * 为什么不并进 transport：transport 会记 60s 熔断，而这是进程级闸门 ——
 * 每条路由都会以同样方式失败，冷却它们只会让下一次请求同样全灭，还掩盖真因。
 * 单独归类后 502 的文案能直接指到拦截层，而不是「十个渠道都挂了」。
 */
export function localGateRefusal(status, text) {
  if (status !== 422) return null;
  if (typeof text !== "string" || text === "") return null;
  const hit = /bili_gate_[a-z0-9_]+/u.exec(text);
  if (hit !== null) return hit[0];
  return /billion-context refused this request locally/iu.test(text) ? "bili_gate_local_refusal" : null;
}

/**
 * 账号层失败判定（和「请求体非法」严格区分）。
 *
 * 渠道 shim 会把上游的 401/403 包成 HTTP 400，正文里留着 "http 403"、code 11140、
 * "request illegal"、"account has been ... disabled" 之类的痕迹。这类错误跟请求内容
 * 无关：换一条路由就能活，而且短时间不会自愈。以前把它当成 invalid_request 直接回
 * 400 结束整轮，于是一个被封的号能把整个模型打死。
 */
export function looksLikeAuthFailure(status, text) {
  if (status === 401 || status === 403) return true;
  if (typeof text !== "string" || text === "") return false;
  return /http\s*40[13]|unauthoriz|invalid[_ ]?(token|api[_ ]?key)|api[_ ]?key[^.]{0,24}(invalid|expired)|token[^.]{0,24}(expired|revoked|invalid)|not (?:logged|signed) in|login required|please (?:log ?in|sign ?in) again|account[^.]{0,48}(?:banned|disabled|suspended|blocked|frozen|illegal)|request illegal|permission denied|access denied|未授权|无权限|账号[^。]{0,20}(?:封|禁用|冻结)/iu.test(text);
}
