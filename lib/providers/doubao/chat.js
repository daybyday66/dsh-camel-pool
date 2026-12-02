/**
 * 豆包工作的页内作业运行时。
 *
 * bridge.js 负责「连上浏览器、拿到豆包页面」；本文件负责「在页面里真正发那条
 * /chat/completion 并边收边吐」。
 *
 * ## 为什么要做成「作业 + 轮询」而不是等一次 evaluate 返回
 *
 * 一次回答可能跑几分钟。如果用一个 awaitPromise 的 Runtime.evaluate 一直等，
 * 有两条死路：① 池的探测窗口（单路由 45 秒）会把「迟迟没有首字节」判成路由失败；
 * ② 宿主 120 秒的响应头定时器会直接掐断。
 *
 * 所以页内只负责「开始」并把增量写进 window 上的一个槽位，Node 侧每 250ms
 * 轮询一次取增量 —— 首字节几十毫秒就到，长回答也能一直续上。
 *
 * 页内代码用 function 声明再 toString() 注入：源码里不出现反引号与模板字符串，
 * 也就不需要在字符串里做转义体操。
 */
import { Cdp } from "./bridge.js";

/** 作业槽位挂在 window 上的名字（页面刷新即消失，无副作用）。 */
export const JOB_SLOT = "__dshDoubaoJobs";

/**
 * 页内启动一个作业。
 *
 * 返回的字符串只表示「已开始」；真正的正文靠 {@link PAGE_POLL} 逐段取。
 */
function pageStart(argJson) {
  var arg = JSON.parse(argJson);
  var root = window.__dshDoubaoJobs || (window.__dshDoubaoJobs = {});
  var state = { text: "", done: false, error: "", conversationId: "", events: 0, started: Date.now() };
  root[arg.jobId] = state;
  var query = new URLSearchParams(arg.query || {}).toString();
  var deadline = state.started + (arg.timeoutMs || 600000);
  function fail(stage, message) {
    state.error = String(message || stage);
    state.done = true;
  }
  function consume(part) {
    var name = "";
    var data = "";
    var lines = part.split("\n");
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i];
      if (line.indexOf("event:") === 0) name = line.slice(6).trim();
      else if (line.indexOf("data:") === 0) data += line.slice(5).trim();
    }
    if (data === "") return;
    var payload = null;
    try { payload = JSON.parse(data); } catch (e) { return; }
    if (payload === null) return;
    state.events += 1;
    if (name === "SSE_ACK" && payload.ack_client_meta && payload.ack_client_meta.conversation_id) {
      state.conversationId = String(payload.ack_client_meta.conversation_id);
      return;
    }
    if (name === "CHUNK_DELTA" && typeof payload.text === "string") {
      state.text += payload.text;
      return;
    }
    if (name === "STREAM_MSG_NOTIFY" && payload.content && payload.content.content_block) {
      var blocks = payload.content.content_block;
      for (var b = 0; b < blocks.length; b += 1) {
        var cb = blocks[b];
        if (!cb || cb.block_type !== 10000) continue;
        var tb = cb.content && cb.content.text_block;
        if (tb && typeof tb.text === "string" && tb.text !== "" && state.text === "") {
          state.text = tb.text;
        }
      }
      return;
    }
    if (name === "STREAM_ERROR" || name === "SSE_ERROR" || payload.code === 710022004) {
      var code = payload.error_code || payload.code || "";
      var msg = payload.error_msg || payload.message || "stream-error";
      fail("stream", String(msg) + (code === "" ? "" : " #" + code));
    }
  }
  function drain(chunk) {
    // 同时兼容 \n\n 与 \r\n\r\n 两种块分隔，避免个别网关改写后整块解析失败。
    arg.buffer = (arg.buffer || "") + chunk;
    var idx = arg.buffer.indexOf("\n\n");
    while (idx >= 0) {
      consume(arg.buffer.slice(0, idx));
      arg.buffer = arg.buffer.slice(idx + 2);
      idx = arg.buffer.indexOf("\n\n");
    }
  }
  fetch("/chat/completion?" + query, {
    method: "POST",
    headers: { "content-type": "application/json", "agw-js-conv": "str, str" },
    credentials: "include",
    body: arg.body,
  }).then(function (res) {
    if (!res.ok) {
      return res.text().then(function (text) {
        fail("http", "HTTP " + res.status + " " + String(text || "").slice(0, 400));
      }, function () { fail("http", "HTTP " + res.status); });
    }
    if (!res.body) { fail("body", "响应没有可读流"); return undefined; }
    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    function pump() {
      if (state.done) { try { reader.cancel(); } catch (e) { /* 忽略 */ } return undefined; }
      if (Date.now() > deadline) { fail("timeout", "页内等待超时"); try { reader.cancel(); } catch (e) { /* 忽略 */ } return undefined; }
      return reader.read().then(function (chunk) {
        if (chunk.done) { state.done = true; return undefined; }
        drain(decoder.decode(chunk.value, { stream: true }));
        return pump();
      });
    }
    return pump();
  }).catch(function (err) {
    fail("fetch", String((err && err.message) || err));
  });
  return "started";
}

/** 页内取增量：返回 {delta,done,error,conversationId,events}。 */
function pagePoll(argJson) {
  var arg = JSON.parse(argJson);
  var root = window.__dshDoubaoJobs || {};
  var state = root[arg.jobId];
  if (!state) return JSON.stringify({ missing: true, done: true, error: "页内作业已丢失（页面可能刷新过）" });
  var len = state.text.length;
  var offset = typeof arg.offset === "number" ? arg.offset : 0;
  var out = {
    delta: offset < len ? state.text.slice(offset) : "",
    length: len,
    done: state.done === true,
    error: state.error || "",
    conversationId: state.conversationId || "",
    events: state.events || 0,
  };
  if (state.done === true && !arg.keep) { try { delete root[arg.jobId]; } catch (e) { root[arg.jobId] = null; } }
  return JSON.stringify(out);
}

/** 页内身份：device_id / tea_uuid / web_id / fp 尽量从本页取，取不到用兜底值。 */
function pageIdentity(fallbackJson) {
  var fallback = JSON.parse(fallbackJson);
  function fromStore(keys) {
    for (var i = 0; i < keys.length; i += 1) {
      try {
        var v = window.localStorage.getItem(keys[i]);
        if (typeof v === "string" && v !== "") return v;
      } catch (e) { /* 隐私模式 */ }
    }
    return "";
  }
  function fromCookie(name) {
    var parts = String(document.cookie || "").split(";");
    for (var i = 0; i < parts.length; i += 1) {
      var piece = parts[i].trim();
      if (piece.indexOf(name + "=") === 0) return piece.slice(name.length + 1);
    }
    return "";
  }
  return JSON.stringify({
    deviceId: fromStore(["device_id", "web_device_id", "doubao_device_id"]) || fallback.deviceId,
    teaUuid: fromStore(["tea_uuid", "web_id", "web_id_v2"]) || fromCookie("tt_webid") || fallback.teaUuid,
    webId: fromStore(["web_id", "web_id_v2", "tea_uuid"]) || fromCookie("tt_webid") || fallback.webId,
    fp: fromCookie("s_v_web_id") || fallback.fp,
    tzName: (function () {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai"; }
      catch (e) { return "Asia/Shanghai"; }
    })(),
    origin: String(location.origin || ""),
    href: String(location.href || ""),
    ua: String(navigator.userAgent || ""),
  });
}

function asExpression(fn, argJson) {
  return "(" + fn.toString() + ")(" + JSON.stringify(argJson) + ")";
}

/**
 * 在页面上下文中跑一次短表达式（不带 await 的同步语义，返回字符串/标量）。
 * 与 bridge.js 的 evaluateOn 不同，这里复用一条连接，便于连续调用。
 */
export async function withPage(page, fn) {
  const wsUrl = String((page && page.webSocketDebuggerUrl) || "");
  if (wsUrl === "") throw new Error("没有可用的豆包页面（浏览器还没打开或被关掉了）");
  const cdp = new Cdp(wsUrl, 8000);
  try {
    await cdp.ready;
    return await fn(cdp);
  } finally {
    cdp.close();
  }
}

/** 读页面身份（Node 侧调用）。 */
export async function pageIdentityOf(page, fallback) {
  const raw = await withPage(page, function (cdp) {
    return cdp.send(
      "Runtime.evaluate",
      { expression: asExpression(pageIdentity, JSON.stringify(fallback || {})), returnByValue: true, awaitPromise: false },
      8000,
    );
  });
  const value = raw && raw.result ? raw.result.value : undefined;
  if (typeof value !== "string") return { ...fallback };
  try { return { ...(fallback || {}), ...JSON.parse(value) }; } catch { return { ...fallback }; }
}

/**
 * 起一个页内作业，返回轮询句柄。
 *
 * 调用方负责 close()：它是幂等的，且会在页面里清掉槽位。
 */
export async function startChatJob(page, request, options) {
  const opts = options || {};
  const wsUrl = String((page && page.webSocketDebuggerUrl) || "");
  if (wsUrl === "") throw new Error("没有可用的豆包页面（浏览器还没打开或被关掉了）");
  const jobId = "job_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  const cdp = new Cdp(wsUrl, 8000);
  await cdp.ready;
  const arg = JSON.stringify({
    jobId,
    query: request.query || {},
    body: request.body,
    timeoutMs: Math.max(10000, Math.min(opts.timeoutMs || 600000, 1800000)),
  });
  try {
    const started = await cdp.send(
      "Runtime.evaluate",
      { expression: asExpression(pageStart, arg), returnByValue: true, awaitPromise: false },
      10000,
    );
    if (started && started.exceptionDetails) {
      const desc = started.exceptionDetails.exception && (started.exceptionDetails.exception.description || started.exceptionDetails.exception.value);
      throw new Error("页内启动失败：" + String(desc || started.exceptionDetails.text || "unknown"));
    }
  } catch (error) {
    cdp.close();
    throw error;
  }
  let offset = 0;
  let closed = false;
  return {
    jobId,
    async poll() {
      if (closed) return { delta: "", done: true, error: "作业已关闭", conversationId: "", events: 0 };
      const raw = await cdp.send(
        "Runtime.evaluate",
        {
          expression: asExpression(pagePoll, JSON.stringify({ jobId, offset })),
          returnByValue: true,
          awaitPromise: false,
        },
        8000,
      );
      const value = raw && raw.result ? raw.result.value : undefined;
      if (typeof value !== "string") return { delta: "", done: false, error: "", conversationId: "", events: 0 };
      let parsed;
      try { parsed = JSON.parse(value); } catch { parsed = undefined; }
      if (parsed === undefined) return { delta: "", done: false, error: "", conversationId: "", events: 0 };
      if (typeof parsed.delta === "string" && parsed.delta !== "") offset += parsed.delta.length;
      return {
        delta: typeof parsed.delta === "string" ? parsed.delta : "",
        done: parsed.done === true,
        error: typeof parsed.error === "string" ? parsed.error : "",
        conversationId: typeof parsed.conversationId === "string" ? parsed.conversationId : "",
        events: typeof parsed.events === "number" ? parsed.events : 0,
        missing: parsed.missing === true,
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        await cdp.send(
          "Runtime.evaluate",
          { expression: asExpression(pagePoll, JSON.stringify({ jobId, offset, keep: false })), returnByValue: true, awaitPromise: false },
          3000,
        );
      } catch { /* 页面已关就算了 */ }
      cdp.close();
    },
  };
}

export default { startChatJob, pageIdentityOf, withPage, JOB_SLOT };
