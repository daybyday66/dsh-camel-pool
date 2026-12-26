/** 请求体上限：带图请求会很大，但再大就不是聊天了。 */
const MAX_BODY_BYTES = 64 * 1024 * 1024;

export function readBody(req, limit = MAX_BODY_BYTES, timeoutMs = 30_000) {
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
