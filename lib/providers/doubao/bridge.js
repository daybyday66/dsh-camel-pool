/**
 * 豆包工作（Doubao Work / 工作任务）浏览器桥。
 *
 * ## 为什么必须是「浏览器桥」而不是直连 HTTP
 *
 * 豆包工作跑在 www.doubao.com 的同源页面里，POST /chat/completion 的鉴权靠
 * **httpOnly 的 sessionid**（外加 msToken / a_bogus 之类的风控字段）。sessionid
 * 不落盘、不进 document.cookie、Chrome/Edge 的 Cookies 库在运行期被独占
 * （cp / esentutl / FileShare 三种读法全被拒），所以插件进程里永远读不到它。
 *
 * 唯一稳定可行的路径：让**浏览器自己**发这条请求。我们起一个独立的 Edge
 * profile（不与用户日常浏览器抢配置），由用户在里面登录一次豆包，此后
 * 我们用 CDP 在该页面的上下文里跑 fetch —— 同源 + credentials:include，
 * httpOnly cookie 由浏览器自己补上，一个字节的鉴权信息都不出浏览器。
 *
 * 实测结论（2026-12）：a_bogus / msToken 在这条同源 fetch 路径上**不是必需的**；
 * 只要 origin 是 https://www.doubao.com 且 credentials 为 include 就能拿满 SSE。
 * 这让我们完全不必逆向 webmssdk。
 *
 * ## 依赖
 *
 * CDP 只有 WebSocket 接口，没有 HTTP 执行入口。仓库里没有 ws 依赖，所以直接用
 * Node 22 内置的 globalThis.WebSocket（Electron 主进程同样具备）。
 * 探测 / 建页 / 取 cookie 这些元操作走 node:http —— 刻意不用全局 fetch，
 * 因为 billion-context 会接管 globalThis.fetch。
 */
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveDshHome } from "../../channel-registry.js";

export const BRIDGE_HOST = "127.0.0.1";
/** 默认调试端口。可用 DSH_DOUBAO_CDP_PORT 覆盖（多开时换号）。 */
export const DEFAULT_PORT = 9223;
/** 桥接状态文件：记住上次用的端口与 profile 目录，重启后能接上同一个窗口。 */
export const BRIDGE_STATE_FILE = "doubao-bridge.json";
/** 独立 profile 目录名（放在 connect-auth 下，与其他凭据同处一地）。 */
export const BRIDGE_PROFILE_DIR = "doubao-cdp";
export const DOUBAO_ORIGIN = "https://www.doubao.com";
export const DOUBAO_CHAT_PAGE = DOUBAO_ORIGIN + "/chat/";

/** Edge 的三个常见安装位置（按优先级）。 */
function browserCandidates() {
  const fromEnv = String(process.env.DSH_DOUBAO_BROWSER || "").trim();
  return [
    fromEnv,
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  ].filter(function (v) { return v !== ""; });
}

export function browserExecutable() {
  const list = browserCandidates();
  for (const path of list) {
    try { if (existsSync(path)) return path; } catch { /* 忽略权限错误 */ }
  }
  return "";
}

export function bridgePort() {
  const raw = Number(process.env.DSH_DOUBAO_CDP_PORT);
  if (Number.isInteger(raw) && raw > 1024 && raw < 65536) return raw;
  return DEFAULT_PORT;
}

export function bridgeProfileDir() {
  const custom = String(process.env.DSH_DOUBAO_PROFILE || "").trim();
  if (custom !== "") return custom;
  return join(resolveDshHome(), "connect-auth", BRIDGE_PROFILE_DIR);
}

export function bridgeStatePath() {
  return join(resolveDshHome(), "connect-auth", BRIDGE_STATE_FILE);
}

export function readBridgeState() {
  try {
    const doc = JSON.parse(readFileSync(bridgeStatePath(), "utf8"));
    return doc !== null && typeof doc === "object" ? doc : {};
  } catch { return {}; }
}

function writeBridgeState(patch) {
  try {
    const path = bridgeStatePath();
    mkdirSync(join(resolveDshHome(), "connect-auth"), { recursive: true });
    writeFileSync(path, JSON.stringify({ ...readBridgeState(), ...patch }, null, 2) + "\n", { mode: 0o600 });
  } catch { /* 写不进去不影响当次请求 */ }
}

/** 极小 HTTP 客户端：只打本机 CDP 的 /json/* 接口。 */
function httpJson(method, path, port, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const req = http.request(
      { host: BRIDGE_HOST, port, path, method, timeout: timeoutMs, headers: { accept: "application/json" } },
      function (res) {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", function (chunk) { raw += chunk; });
        res.on("end", function () {
          if (res.statusCode !== 200) { reject(new Error("CDP HTTP " + res.statusCode)); return; }
          if (raw.trim() === "") { resolve({}); return; }
          try { resolve(JSON.parse(raw)); } catch { reject(new Error("CDP 返回非 JSON")); }
        });
      },
    );
    req.on("timeout", function () { req.destroy(new Error("CDP 请求超时")); });
    req.on("error", reject);
    req.end();
  });
}

/** 浏览器是否已在本机监听调试端口。 */
export async function probeBrowser(port) {
  try {
    const info = await httpJson("GET", "/json/version", port, 1500);
    return { alive: true, browser: String(info.Browser || ""), wsUrl: String(info.webSocketDebuggerUrl || "") };
  } catch { return { alive: false, browser: "", wsUrl: "" }; }
}

export async function listTargets(port) {
  try {
    const list = await httpJson("GET", "/json/list", port, 3000);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

async function openTarget(port, url) {
  try {
    const target = await httpJson("PUT", "/json/new?" + encodeURIComponent(url), port, 8000);
    return target !== null && typeof target === "object" ? target : undefined;
  } catch { return undefined; }
}

/** 从 target 列表里挑出豆包页面（必须按 url 过滤：列表里还有扩展页）。 */
export function pickDoubaoPage(targets) {
  const pages = targets.filter(function (t) { return t && t.type === "page" && typeof t.url === "string"; });
  const doubao = pages.filter(function (t) { return t.url.indexOf("doubao.com") >= 0; });
  if (doubao.length === 0) return undefined;
  const chat = doubao.filter(function (t) { return t.url.indexOf("/chat") >= 0; });
  return chat.length > 0 ? chat[0] : doubao[0];
}

function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function spawnBrowser(port, profileDir, logger) {
  const exe = browserExecutable();
  if (exe === "") throw new Error("没找到 Edge / Chrome 可执行文件；设 DSH_DOUBAO_BROWSER 指向 msedge.exe");
  try { mkdirSync(profileDir, { recursive: true }); } catch { /* 已存在 */ }
  const args = [
    "--remote-debugging-port=" + String(port),
    "--user-data-dir=" + profileDir,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=msEdgeSidebarV2",
    DOUBAO_CHAT_PAGE,
  ];
  const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
  child.on("error", function (error) { logger?.warn?.("doubao: 浏览器启动失败", String(error)); });
  try { child.unref(); } catch { /* 忽略 */ }
  writeBridgeState({ port, profile: profileDir, at: Date.now(), exe });
  return exe;
}

/**
 * 保证调试端口活着。alreadyAlive 时直接复用（用户已经开着的窗口不会被重启）。
 * 冷启动后最多等 20 秒让 /json/version 起来。
 */
export async function ensureBrowser(options) {
  const opts = options || {};
  const port = opts.port || bridgePort();
  const logger = opts.logger;
  const probe = await probeBrowser(port);
  if (probe.alive) {
    writeBridgeState({ port, at: Date.now() });
    return { port, launched: false, browser: probe.browser, exe: browserExecutable() };
  }
  if (opts.launch === false) return { port, launched: false, browser: "", exe: "" };
  const exe = spawnBrowser(port, opts.profile || bridgeProfileDir(), logger);
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    await delay(400);
    const again = await probeBrowser(port);
    if (again.alive) return { port, launched: true, browser: again.browser, exe };
  }
  throw new Error("浏览器调试端口 " + port + " 在 20 秒内没有就绪（" + exe + "）");
}

/** 取得（必要时新建）豆包页面 target。 */
export async function ensureDoubaoPage(options) {
  const opts = options || {};
  const port = opts.port || bridgePort();
  const targets = await listTargets(port);
  const found = pickDoubaoPage(targets);
  if (found !== undefined) return found;
  const created = await openTarget(port, DOUBAO_CHAT_PAGE);
  if (created !== undefined && typeof created.webSocketDebuggerUrl === "string") return created;
  const retry = await listTargets(port);
  return pickDoubaoPage(retry);
}

/** 极简 CDP 客户端：单连接、请求-响应、按 id 对账。 */
export class Cdp {
  constructor(wsUrl, timeoutMs) {
    this.seq = 0;
    this.pending = new Map();
    this.closed = false;
    const self = this;
    this.ready = new Promise(function (resolve, reject) {
      if (typeof WebSocket !== "function") { reject(new Error("当前运行时不支持内置 WebSocket")); return; }
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error("CDP 连接超时"));
      }, timeoutMs || 8000);
      let ws;
      try { ws = new WebSocket(wsUrl); }
      catch (error) { settled = true; clearTimeout(timer); reject(error); return; }
      self.ws = ws;
      ws.addEventListener("open", function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(self);
      });
      ws.addEventListener("error", function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error("CDP 连接失败（" + wsUrl + "）"));
      });
      ws.addEventListener("message", function (event) {
        let msg;
        try { msg = JSON.parse(typeof event.data === "string" ? event.data : ""); }
        catch { return; }
        if (msg === null || typeof msg !== "object" || typeof msg.id !== "number") return;
        const slot = self.pending.get(msg.id);
        if (slot === undefined) return;
        self.pending.delete(msg.id);
        clearTimeout(slot.timer);
        if (msg.error !== undefined) slot.reject(new Error(String(msg.error.message || "CDP 错误")));
        else slot.resolve(msg.result);
      });
      ws.addEventListener("close", function () {
        self.closed = true;
        for (const slot of self.pending.values()) {
          clearTimeout(slot.timer);
          slot.reject(new Error("CDP 连接已关闭"));
        }
        self.pending.clear();
      });
    });
  }

  async send(method, params, timeoutMs) {
    await this.ready;
    const self = this;
    const id = ++this.seq;
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        self.pending.delete(id);
        reject(new Error("CDP " + method + " 超时"));
      }, timeoutMs || 30000);
      self.pending.set(id, { resolve, reject, timer });
      try { self.ws.send(JSON.stringify({ id, method, params: params || {} })); }
      catch (error) { clearTimeout(timer); self.pending.delete(id); reject(error); }
    });
  }

  close() {
    try { this.ws.close(); } catch { /* 忽略 */ }
  }
}

/**
 * 页面内执行的聊天函数。
 *
 * 刻意写成普通 function 再用 toString() 注入 —— 这样源码里不出现模板字符串，
 * 也不需要把 SSE 解析逻辑写成字符串常量（那是转义地狱）。
 * 入参只有一个 JSON 字符串，避免 CDP 的深拷贝语义踩坑。
 */
function pageChat(argJson) {
  var arg = JSON.parse(argJson);
  var query = new URLSearchParams(arg.query || {}).toString();
  var headers = { "content-type": "application/json", "agw-js-conv": "str, str" };
  var started = Date.now();
  return fetch("/chat/completion?" + query, {
    method: "POST",
    headers: headers,
    credentials: "include",
    body: arg.body,
  }).then(function (res) {
    if (!res.ok) {
      return res.text().then(function (text) {
        return JSON.stringify({ ok: false, stage: "http", status: res.status, error: String(text || "").slice(0, 800) });
      }, function () {
        return JSON.stringify({ ok: false, stage: "http", status: res.status, error: "" });
      });
    }
    if (!res.body) return JSON.stringify({ ok: false, stage: "body", error: "响应没有可读流" });
    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";
    var text = "";
    var fallback = "";
    var conversationId = "";
    var error = "";
    var events = 0;
    var deadline = started + (arg.timeoutMs || 180000);
    function pump() {
      if (Date.now() > deadline) return Promise.resolve();
      return reader.read().then(function (chunk) {
        if (chunk.done) return undefined;
        buffer += decoder.decode(chunk.value, { stream: true });
        var idx = buffer.indexOf("\n\n");
        while (idx >= 0) {
          var part = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          var name = "";
          var data = "";
          var lines = part.split("\n");
          for (var i = 0; i < lines.length; i += 1) {
            var line = lines[i];
            if (line.indexOf("event:") === 0) name = line.slice(6).trim();
            else if (line.indexOf("data:") === 0) data += line.slice(5).trim();
          }
          if (data !== "") {
            var payload = null;
            try { payload = JSON.parse(data); } catch (e) { payload = null; }
            if (payload !== null) {
              events += 1;
              if (name === "SSE_ACK" && payload.ack_client_meta && payload.ack_client_meta.conversation_id) {
                conversationId = String(payload.ack_client_meta.conversation_id);
              } else if (name === "CHUNK_DELTA" && typeof payload.text === "string") {
                text += payload.text;
              } else if (name === "STREAM_MSG_NOTIFY" && payload.content && payload.content.content_block) {
                var blocks = payload.content.content_block;
                for (var b = 0; b < blocks.length; b += 1) {
                  var cb = blocks[b];
                  if (!cb || cb.block_type !== 10000) continue;
                  var tb = cb.content && cb.content.text_block;
                  if (tb && typeof tb.text === "string" && tb.text.length > fallback.length) fallback = tb.text;
                }
              } else if (name === "STREAM_ERROR" || name === "SSE_ERROR") {
                error = String(payload.error_msg || payload.message || "stream-error") + (payload.error_code ? " #" + payload.error_code : "");
              }
            }
          }
          idx = buffer.indexOf("\n\n");
        }
        return pump();
      });
    }
    return pump().then(function () {
      try { reader.cancel(); } catch (e) { /* 忽略 */ }
      if (text === "") text = fallback;
      return JSON.stringify({
        ok: error === "" && text !== "",
        stage: "stream",
        text: text,
        conversationId: conversationId,
        error: error,
        events: events,
        ms: Date.now() - started,
      });
    });
  }).catch(function (err) {
    return JSON.stringify({ ok: false, stage: "fetch", error: String((err && err.message) || err) });
  });
}

/** 在页面里执行一段表达式，返回值按 JSON 解析。 */
async function evaluateOn(wsUrl, expression, timeoutMs) {
  const cdp = new Cdp(wsUrl, 8000);
  try {
    await cdp.ready;
    const result = await cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true },
      timeoutMs,
    );
    const details = result && result.exceptionDetails;
    if (details !== undefined && details !== null) {
      const desc = details.exception && (details.exception.description || details.exception.value);
      throw new Error("页面脚本异常：" + String(desc || details.text || "unknown"));
    }
    const value = result && result.result ? result.result.value : undefined;
    return value;
  } finally {
    cdp.close();
  }
}

/** 读页面 cookie 里的 sessionid（httpOnly 在 CDP 层依然可见）。 */
async function readCookies(wsUrl, timeoutMs) {
  const cdp = new Cdp(wsUrl, 8000);
  try {
    await cdp.ready;
    const result = await cdp.send("Network.getCookies", { urls: [DOUBAO_ORIGIN + "/", DOUBAO_ORIGIN + "/chat/"] }, timeoutMs || 8000);
    return result && Array.isArray(result.cookies) ? result.cookies : [];
  } finally {
    cdp.close();
  }
}

/**
 * 登录态：sessionid 存在即已登录；顺带抠出昵称/uid 供面板显示。
 * 注意这里只返回「有没有、叫什么」，**不返回 sessionid 本身**（凭据纪律）。
 */
export async function loginState(page) {
  const wsUrl = String(page && page.webSocketDebuggerUrl || "");
  if (wsUrl === "") return { signedIn: false, account: "", cookies: 0 };
  let cookies = [];
  try { cookies = await readCookies(wsUrl); } catch { cookies = []; }
  let sessionid = false;
  let account = "";
  for (const cookie of cookies) {
    if (cookie.name === "sessionid" && String(cookie.value || "") !== "") sessionid = true;
    if (cookie.name === "flow_cur_user_sec_id" && String(cookie.value || "") !== "") account = String(cookie.value);
    if (cookie.name === "tt_webid" && account === "") account = String(cookie.value || "");
  }
  return { signedIn: sessionid, account, cookies: cookies.length, at: Date.now() };
}

/** 跑一次 /chat/completion，返回 {ok,text,conversationId,error,events,ms}。 */
export async function chatOnPage(page, request, timeoutMs) {
  const wsUrl = String(page && page.webSocketDebuggerUrl || "");
  if (wsUrl === "") throw new Error("没有可用的豆包页面");
  const arg = {
    query: request.query,
    body: request.body,
    timeoutMs: Math.max(5000, Math.min(timeoutMs || 180000, 600000) - 5000),
  };
  const expression = "(" + pageChat.toString() + ")(" + JSON.stringify(JSON.stringify(arg)) + ")";
  const raw = await evaluateOn(wsUrl, expression, (timeoutMs || 180000) + 15000);
  if (typeof raw !== "string") throw new Error("页面没有返回结果");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error("页面返回值无法解析"); }
  return parsed;
}

export async function openLoginWindow(options) {
  const opts = options || {};
  const ensured = await ensureBrowser({ port: opts.port, logger: opts.logger, profile: opts.profile });
  const page = await ensureDoubaoPage({ port: ensured.port });
  return {
    port: ensured.port,
    launched: ensured.launched,
    browser: ensured.browser,
    exe: ensured.exe,
    url: page !== undefined && typeof page.url === "string" ? page.url : DOUBAO_CHAT_PAGE,
    wsUrl: page !== undefined && typeof page.webSocketDebuggerUrl === "string" ? page.webSocketDebuggerUrl : "",
  };
}

/** 关闭调试浏览器（用户在面板点「关闭窗口」时用；不强杀别人的进程）。 */
export async function closeBrowser(options) {
  const port = (options && options.port) || bridgePort();
  try {
    const targets = await listTargets(port);
    const wsUrl = targets.length > 0 && typeof targets[0].webSocketDebuggerUrl === "string" ? "" : "";
    void wsUrl;
  } catch { /* 忽略 */ }
  try {
    const version = await probeBrowser(port);
    if (!version.alive) return { closed: false, reason: "not-running" };
    const cdp = new Cdp(version.wsUrl, 5000);
    try { await cdp.send("Browser.close", {}, 5000); } finally { cdp.close(); }
    return { closed: true, port };
  } catch (error) {
    return { closed: false, reason: String((error && error.message) || error) };
  }
}

export default {
  ensureBrowser,
  ensureDoubaoPage,
  openLoginWindow,
  closeBrowser,
  loginState,
  chatOnPage,
  probeBrowser,
  listTargets,
  pickDoubaoPage,
  browserExecutable,
  bridgePort,
  bridgeProfileDir,
  bridgeStatePath,
  readBridgeState,
  Cdp,
  DEFAULT_PORT,
  BRIDGE_HOST,
  DOUBAO_ORIGIN,
  DOUBAO_CHAT_PAGE,
};
