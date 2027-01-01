import { noteModelAccessDenied, clearContentRefusal, noteContentRefusal, noteRouteFailure, noteRouteServed, retryAfterFromText } from "./circuit-breaker.js";
import { poolRouteCredits, refreshPoolCredits, sampleUsageCredits } from "./credits-service.js";
import { releaseLatchesForRoute, setLatch } from "./route-latches.js";
import { hasReadyBackup } from "./route-selector.js";
import { openPoolReader } from "./stream-reader.js";
import { createQuotaScanner, quotaErrorFrame, streamBodyError, streamQuotaError, streamRateLimitScope } from "../drivers/errors.js";
import { safeMessage, writeJson } from "../shared/http.js";
import { createUsageTap, recordUsageProbe } from "../shared/usage.js";
import { logPoolEvent } from "../state/route-log.js";
import { randomUUID } from "node:crypto";

/** 多一跳转发 + 上游长思考，比单渠道宽一档。 */
export const POOL_STREAM_IDLE_TIMEOUT_MS = 600000;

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

// Some streams announce the assistant before checking the daily allowance.
// Buffer only known empty deltas. Any tool call, reasoning or unfamiliar data
// commits the stream as usual, even when a subsequent frame reports an error.
function openingDelta(data) {
  let doc;
  try { doc = JSON.parse(data); } catch { return false; }
  return !doc?.error && !doc?.usage && Array.isArray(doc?.choices) && doc.choices.every(choice => {
    const delta = choice?.delta;
    if (!delta || typeof delta !== "object" || Array.isArray(delta) || choice.finish_reason ||
        choice.message || choice.text || choice.logprobs) return false;
    return Object.entries(delta).every(([key, value]) => key === "role" ? value === "assistant"
      : (key === "content" || key === "reasoning_content") && (value === "" || value === null));
  });
}

/**
 * Only the pre-header probe may return "retry". Once committed, any error
 * ends the response. The reader and usage tap belong to this attempt alone.
 * @param {object} context
 */
export async function relayStream(context) {
  const { res, upstream, controller, entry, candidate, modelId, aggregate, order,
    headerMs, elapsed, failures, reportStreamIssue, clearSkipLogForRoute, progress, isCurrent } = context;
  let reader, usageTap;
  progress.idleTimedOut = false;
  const observeChunk = chunk => {
    try { usageTap.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); }
    catch (error) { reportStreamIssue("usage-write", error); }
  };
  // 旧流可以继续交付和记账，但不得把熔断、粘性或余额刷新写给同 key 的新路由。
  const failRoute = (kind, retryAfterMs, clearLatch = true) => {
    if (!isCurrent()) return;
    noteRouteFailure(entry.routeKey, kind, retryAfterMs);
    if (clearLatch) releaseLatchesForRoute(entry.routeKey);
  };
  try {
    // 需求 5：手动泵流。先在「还没写响应头」的探测窗口里识别
    // 「HTTP 200 但 body 里才是额度错误」——此时能静默切到下一顺序路由；
    // 一旦 writeHead 开流后才出现额度错误，就不打断本轮思考，只清 latch +
    // 标熔断，当前任务照常完成，下一次请求按最早过期顺序落到下一条路由。
    const headers = { "content-type": upstream.headers.get("content-type") ?? "text/event-stream", "cache-control": "no-cache" };
    const requestId = upstream.headers.get("x-request-id");
    if (requestId !== null) headers["x-request-id"] = requestId;
    if (!upstream.body) {
      progress.streamEnded = true;
      failures.push({ route: entry.routeKey, status: upstream.status, error: "empty response" });
      failRoute("transport");
      logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "empty-body" });
      return "retry";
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
    // 多路由默认 6s 首字节快速失败；慢冷启动渠道可在 PoolRoute.probeTimeoutMs 中显式放宽（单路由仍 45s）。
    const multiRouteProbeMs = Number.isFinite(entry.route.probeTimeoutMs) && entry.route.probeTimeoutMs > 0
      ? entry.route.probeTimeoutMs
      : 6000;
    const probeTimeoutMs = hasReadyBackup(order, entry) ? multiRouteProbeMs : 45000;
    reader.arm(probeTimeoutMs, () => { probeTimedOut = true; });
    const PROBE_LIMIT = 16 * 1024;
    const probeDecoder = new TextDecoder("utf-8");
    let probeText = "";
    let sawDataFrame = false;
    const holdOpening = entry.route.protectFreePrice === true && candidate.free === true;
    let sawOpening = false;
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
        if (entry.route.isModelCapFrame?.(frame)) {
          bodyErr = { kind: "model_cap", message: "该模型免费额度已用完" };
          break;
        }
        if (streamQuotaError(frame)) { quotaHit = true; break; }
        bodyErr = entry.route.streamBodyError?.(frame) ?? streamBodyError(frame);
        if (bodyErr) break;
        const data = frame.match(/(?:^|\n)data:[ \t]*([^\r\n]+)/u)?.[1]?.trim();
        if (!data || /^(?:ping|pong|\[PING\])$/iu.test(data) ||
            /"type"\s*:\s*"(?:ping|heartbeat|keepalive)"/iu.test(data) && !data.includes('"choices"')) continue;
        if (data === "[DONE]") { terminalOnly = true; break; }
        if (/^event:\s*(?:ping|heartbeat|keepalive)\s*$/imu.test(frame)) continue;
        if (holdOpening && openingDelta(data)) { sawOpening = true; continue; }
        sawDataFrame = true;
        break;
      }
      if (sawDataFrame || terminalOnly || quotaHit || bodyErr) break;
      // 兼容普通 JSON 以及只用单个换行的适配器。
      const partial = probeText.slice(scanned);
      if (partial.trimEnd().endsWith("}")) {
        if (entry.route.isModelCapFrame?.(partial)) {
          bodyErr = { kind: "model_cap", message: "该模型免费额度已用完" };
          break;
        }
        quotaHit = streamQuotaError(partial);
        bodyErr = entry.route.streamBodyError?.(partial) ?? streamBodyError(partial);
        if (quotaHit || bodyErr) break;
        if (partial.includes('"choices"')) {
          if (holdOpening && openingDelta(partial.trim().replace(/^data:\s*/u, ""))) {
            sawOpening = true;
            continue;
          }
          sawDataFrame = true;
          break;
        }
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
      failRoute(limitScope ?? "quota", retryAfterFromText(probeText));
      logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "stream-quota", ...(limitScope ? { scope: limitScope } : {}), status: upstream.status, ...(snippet ? { error: snippet } : {}) });
      return "retry"; // 静默切换：还没写头，下一条路由对客户端完全透明
    }
    if (bodyErr !== null) {
      const snippet = probeText.replace(/\s+/g, " ").trim().slice(0, 240);
      failures.push({ route: entry.routeKey, status: upstream.status, kind: bodyErr.kind, error: snippet || bodyErr.message });
      if (bodyErr.kind === "model_access_denied" && isCurrent()) noteModelAccessDenied(entry.routeKey, candidate.id);
      if (bodyErr.kind === "capacity" || bodyErr.kind === "auth" || bodyErr.kind === "quota" || bodyErr.kind === "upstream" || bodyErr.kind === "transport") {
        failRoute(streamRateLimitScope(entry.route.kind, probeText) ?? bodyErr.kind, retryAfterFromText(probeText),
          bodyErr.kind === "auth" || bodyErr.kind === "quota");
      }
      const pauseMs = bodyErr.kind === "content_filter" && isCurrent() ? noteContentRefusal(entry.routeKey, candidate.id) : 0;
      logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "stream-" + bodyErr.kind, status: upstream.status, ...(snippet ? { error: snippet } : {}) });
      if (pauseMs > 0) logPoolEvent({ ev: "content-pause", model: modelId, poolModel: candidate.id, route: entry.routeKey, pauseMs });
      return "retry";
    }
    const incomplete = !sawDataFrame && (sawOpening || !probeText.includes('"choices"'));
    if (incomplete && (readError !== undefined || probeTimedOut || terminalOnly || !probeText.trim() ||
        /^\s*(?:<!doctype html|<html|data:|event:|:)/iu.test(probeText))) {
      if (controller.signal.aborted) return;
      const reason = probeTimedOut ? "probe-timeout" : readError ? "stream-read" : "empty-stream";
      const detail = probeTimedOut ? `probe first-byte timeout (${probeTimeoutMs}ms)` : readError ? safeMessage(readError) : "no completion data";
      failures.push({ route: entry.routeKey, error: detail });
      failRoute("transport");
      logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason, error: detail });
      return "retry";
    }
    const probeMs = elapsed() - headerMs;
    let quotaNoted = false;
    const markServed = () => {
      if (isCurrent()) {
        setLatch(modelId, entry.routeKey);
        noteRouteServed(entry.routeKey, headerMs);
        clearSkipLogForRoute(entry.routeKey);
        clearContentRefusal(entry.routeKey, candidate.id);
      }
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
    if (isCurrent() && typeof entry.route.invalidateCredits === "function") {
      try { entry.route.invalidateCredits(); } catch { /* 失效失败只影响记账新鲜度 */ }
    }
    if (isCurrent()) {
      if ((poolRouteCredits(entry.routeKey)?.expiring ?? 0) > 0) {
        // 当日额度见底要立刻强刷：下一请求按最新余额切路由，不能等节流窗口。
        void refreshPoolCredits({ force: true, only: [entry.routeKey] }).catch(() => {});
      } else {
        // 普通路由成功后按节流采样余额差，落到用量账本的按平台积分消耗。
        sampleUsageCredits(entry.routeKey);
      }
    }
    const markInterrupted = () => {
      if (progress.streamEnded || quotaNoted || controller.signal.aborted) return;
      failRoute("transport");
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
          next = await reader.readWithin(POOL_STREAM_IDLE_TIMEOUT_MS, () => { progress.idleTimedOut = true; });
        } catch (error) {
          if (!controller.signal.aborted) reportStreamIssue("aggregate-read", error);
          aggFailed = true;
          break;
        }
        if (controller.signal.aborted || progress.idleTimedOut) { aggFailed = true; break; }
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
          if (!entry.route.isModelCapFrame?.(quota)) {
            failRoute(streamRateLimitScope(entry.route.kind, quota) ?? "quota", retryAfterFromText(quota));
          }
        } else if (aggBytes <= AGG_MAX_BYTES) markInterrupted();
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: quota ? "stream-quota" : "aggregate-incomplete" });
        writeJson(res, 502, { error: { message: "aggregate stream incomplete", type: "pool_stream_error" } });
        return;
      }
      progress.streamEnded = true;
      writeJson(res, 200, completion);
      markServed();
      return;
    }
    const quotaScanner = createQuotaScanner();
    const noteStreamQuota = (frame) => {
      if (quotaNoted || frame === "") return;
      quotaNoted = true;
      if (entry.route.isModelCapFrame?.(frame)) return;
      // 已经出流，不重放请求。仅暂停该路由，让下一轮换线。
      const limitScope = streamRateLimitScope(entry.route.kind, frame);
      failRoute(limitScope ?? "quota", retryAfterFromText(frame));
      logPoolEvent({ ev: "stream-quota", model: modelId, route: entry.routeKey, ...(limitScope ? { scope: limitScope } : {}), action: "switch-after-task" });
    };
    // 首帧可能和终止帧、错误帧一起到达。沿用同一扫描器衔接半行，每行只处理一次。
    res.writeHead(upstream.status, headers);
    markServed();
    noteStreamQuota(quotaScanner.push(probeText));
    progress.streamEnded = quotaScanner.finished;
    for (const buffered of probe) {
      observeChunk(buffered);
      if ((await writeChunk(res, controller, buffered)) === false) {
        return;
      }
    }
    if (probedDone || readError !== undefined) {
      if (probedDone) progress.streamEnded = true;
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }
    for (;;) {
      let next;
      try {
        next = await reader.readWithin(POOL_STREAM_IDLE_TIMEOUT_MS, () => { progress.idleTimedOut = true; });
      } catch (error) {
        if (!controller.signal.aborted && !progress.idleTimedOut) reportStreamIssue("read", error);
        markInterrupted();
        break;
      }
      if (controller.signal.aborted) return;
      if (progress.idleTimedOut) {
        markInterrupted();
        logPoolEvent({ ev: "stream-idle-timeout", model: modelId, route: entry.routeKey, timeoutMs: POOL_STREAM_IDLE_TIMEOUT_MS });
        break;
      }
      if (next.done) {
        progress.streamEnded = true;
        noteStreamQuota(quotaScanner.push("\n")); // 最后一帧可能没有换行
        break;
      }
      const chunkText = probeDecoder.decode(next.value, { stream: true });
      noteStreamQuota(quotaScanner.push(chunkText));
      if (quotaScanner.finished) progress.streamEnded = true;
      observeChunk(next.value);
      if ((await writeChunk(res, controller, next.value)) === false) {
        return;
      }
    }
    if (!res.writableEnded && !res.destroyed) res.end();
    return;
  } finally {
    reader?.close();
    if (usageTap) {
      try { usageTap.end(); }
      catch (error) { reportStreamIssue("usage-end", error); }
    }
  }
}
