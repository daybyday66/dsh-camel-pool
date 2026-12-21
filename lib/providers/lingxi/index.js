/**
 * WPS 灵犀（lingxi）池渠道。
 *
 * 灵犀桌面端自带一个 app-server（`lingxi.exe --stdin`），用换行分隔的 JSON-RPC 对话。
 * 这里把它当成上游：一个常驻子进程，把 OpenAI /chat/completions 的请求
 * 桥成 session/start + run/start + session/subscribe，再把事件流翻成标准 OpenAI SSE。
 * 每次请求都新起一个灵犀会话（session/start），避免上一轮对话的上下文串进本轮。
 *
 * 三条实测结论决定了实现形状（2026-12-22，lingxi 222 / app_server 7.7.0）：
 *   1. 事件是**双份**的：顶级 `method:"component.content"` 与 `method:"session/subscription/event"`
 *      （`params.event` 才是原名，`params.data` 才是原载荷）各来一次。只认镜像这一路，
 *      否则每个 delta 会吐两遍。
 *   2. 首 token 约 2.5–4.3 秒。池层多路由探测窗口只有 6 秒，所以 `fetch` 必须**立刻**返回
 *      Response，body 先吐一帧 role chunk 占位，避免被判 empty-stream 换路。
 *   3. `component.end.full_content` 是整段全文，只能当兜底（某组件没吐过 delta 才用），
 *      否则正文重复。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { hostDisposer } from "../../shared/host.js";
import { resolveDshHome } from "../../channel-registry.js";
import { registerPoolRoute } from "../../shared/pool.js";
import { loopbackRequest, safeMessage } from "../../shared/http.js";

export const LINGXI_ROUTE_KEY = "lingxi";
export const LINGXI_STATUS_PATH = "/plugins/dsh-connect/lingxi/status";
export const LINGXI_CHECKIN_PATH = "/plugins/dsh-connect/lingxi/checkin";

const PROTOCOL_VERSION = "2026-08-13";
const CLIENT_INFO = { name: "wps-lingxi-desktop", version: "7.7.0" };
const INIT_CAPABILITIES = {
  bash_approval: false,
  skill_management: true,
  timer_task: true,
  auth_refresh: true,
};
const DEVICE_ID = "dsh-camel-pool";
const DEVICE_NAME = "dsh-camel-pool";
const SESSION_IDLE_MS = 25 * 60_000;
const RUN_IDLE_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;
const START_TIMEOUT_MS = 60_000;
const CREDENTIAL_TTL_MS = 60_000;
const CREDENTIAL_FILE = "lingxi.key";
const CREDENTIAL_ENV = ["DSH_LINGXI_WPS_SID", "LINGXI_WPS_SID"];
const CHAT_URL = "lingxi://app-server/run";

/** 上游模型：`model` 即 run/start 的 model_name。contextWindow 用 token_usage 里的 limit。 */
const MODEL_SPECS = [
  { id: "lingxi-max", name: "灵犀 Max", model: "max", weight: 3, contextWindow: 1048576, maxTokens: 32768, reasoning: true },
  { id: "lingxi-pro", name: "灵犀 Pro", model: "pro", weight: 2, contextWindow: 1048576, maxTokens: 32768, reasoning: true },
];

let routeRegistered = null;
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };
let credentialCache = { value: "", at: 0, error: "" };

export function setExternalHidden(fn) {
  externalHidden = typeof fn === "function" ? fn : function () { return []; };
}

export function setPickerHidden(fn) {
  pickerHidden = typeof fn === "function" ? fn : function () { return []; };
}

// ── 定位桌面端 ───────────────────────────────────────────────────────────────

function desktopRoots() {
  const roots = [];
  if (process.env.LINGXI_HOME) roots.push(process.env.LINGXI_HOME);
  const appData = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  roots.push(join(appData, "WPS 灵犀"));
  return roots;
}

/**
 * 找到可执行的 app-server 与它的 config.json。
 * 目录形如 `<APPDATA>\WPS 灵犀\app_server_7.7.0\service\lingxi.exe`，配置在
 * `<APPDATA>\WPS 灵犀\app-server-data\config.json`；两边版本号都可能变，故按目录名前缀扫。
 */
function locateDesktop() {
  for (const root of desktopRoots()) {
    if (!existsSync(root)) continue;
    const configFile = join(root, "app-server-data", "config.json");
    if (!existsSync(configFile)) continue;
    let serviceDirs = [];
    try {
      serviceDirs = readdirSync(root)
        .filter((name) => name.startsWith("app_server"))
        .map((name) => ({ name, dir: join(root, name, "service") }))
        .filter((item) => existsSync(join(item.dir, "lingxi.exe")))
        // 目录名里的版本号按字符串倒序排即可选出较新的那份
        .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
    } catch {
      serviceDirs = [];
    }
    if (serviceDirs.length === 0) continue;
    return { root, exe: join(serviceDirs[0].dir, "lingxi.exe"), configFile };
  }
  return undefined;
}

/** 桥接用的数据目录：跟桌面端那份隔离，避免抢会话状态。 */
function bridgeDataDir() {
  const home = resolveDshHome();
  return home ? join(home, "lingxi-bridge") : join(tmpdir(), "dsh-lingxi-bridge");
}

function ensureDirSync(dir) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    if (!existsSync(dir)) throw error;
  }
}

// ── 凭据（wps_sid） ──────────────────────────────────────────────────────────

function credentialPath() {
  const home = resolveDshHome();
  return home ? join(home, "connect-auth", CREDENTIAL_FILE) : undefined;
}

/**
 * 读 wps_sid。顺序：env → `<DSH_HOME>/connect-auth/lingxi.key`。
 * 灵犀的 sid 是浏览器 Cookie 里的明文 `wps_sid=V02...`，粘贴带前缀也认。
 */
export async function readWpsSid(force = false) {
  const now = Date.now();
  if (!force && credentialCache.value !== "" && now - credentialCache.at < CREDENTIAL_TTL_MS) {
    return credentialCache.value;
  }
  const fromEnv = CREDENTIAL_ENV.map((name) => process.env[name]?.trim() ?? "").find((value) => value !== "");
  if (fromEnv) {
    credentialCache = { value: normalizeSid(fromEnv), at: now, error: "" };
    return credentialCache.value;
  }
  const path = credentialPath();
  if (!path || !existsSync(path)) {
    credentialCache = { value: "", at: now, error: "未找到凭据：请在渠道页粘贴 wps_sid，或设置 DSH_LINGXI_WPS_SID" };
    return "";
  }
  try {
    const text = await readFile(path, "utf8");
    const value = normalizeSid(text);
    if (value === "") {
      credentialCache = { value: "", at: now, error: "凭据文件是空的：" + path };
      return "";
    }
    credentialCache = { value, at: now, error: "" };
    return value;
  } catch (error) {
    credentialCache = { value: "", at: now, error: "凭据文件读取失败：" + safeMessage(error) };
    return "";
  }
}

function normalizeSid(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return "";
  // 允许直接粘整条 `wps_sid=V02...;` 或者 JSON 里的一段
  const match = text.match(/wps_sid=([^\s;,"'}]+)/u);
  const value = match ? match[1] : text.split(/[\s;,"']+/u)[0];
  return String(value ?? "").trim();
}

/** 凭据变更后让路由的 token() 立刻拿新的。 */
export function invalidateCredential() {
  credentialCache = { value: "", at: 0, error: "" };
}

// ── JSON-RPC 桥 ──────────────────────────────────────────────────────────────

class LingxiBridge {
  constructor(desktop) {
    this.desktop = desktop;
    this.child = null;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.sessionId = "";
    this.sessionStartedAt = 0;
    this.buffer = "";
    this.stderrTail = "";
    this.readyPromise = null;
    this.dead = false;
    this.loggedInSid = "";
  }

  ensure() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this.#bootstrap().catch((error) => {
      this.readyPromise = null;
      this.#kill();
      throw error;
    });
    return this.readyPromise;
  }

  async #bootstrap() {
    const desktop = this.desktop;
    if (!desktop) throw new Error("没找到 WPS 灵犀桌面端（app_server_*/service/lingxi.exe）");
    const dataDir = bridgeDataDir();
    ensureDirSync(dataDir);
    const child = spawn(
      desktop.exe,
      ["--stdin", "--auth-storage=runtime", "--config", desktop.configFile, "--data-dir", dataDir],
      {
        windowsHide: true,
        // 清掉环境里的 LINGXI_WPS_SID：登录只走 account/login/start，别让子进程读到第二份
        env: { ...process.env, LINGXI_WPS_SID: "" },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    this.child = child;
    this.dead = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => this.#onData(chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.on("exit", (code, signal) => this.#onExit(code, signal));
    child.on("error", (error) => this.#onExit("error", String(error?.message ?? error)));
    child.stdin.on("error", () => { /* 写失败交给超时兜底 */ });
    await this.call("initialize", {
      protocol_version: PROTOCOL_VERSION,
      client_info: CLIENT_INFO,
      capabilities: INIT_CAPABILITIES,
      device_id: DEVICE_ID,
      device_name: DEVICE_NAME,
    }, START_TIMEOUT_MS);
    this.notify("initialized", {});
    return true;
  }

  #onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line === "") continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      this.#dispatch(message);
    }
    if (this.buffer.length > 1_000_000) this.buffer = "";
  }

  #dispatch(message) {
    if (!message || typeof message !== "object") return;
    if (message.id !== undefined && message.method === undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
      return;
    }
    if (typeof message.method === "string") {
      for (const listener of [...this.listeners]) {
        try { listener(message); } catch { /* 订阅者异常不影响桥 */ }
      }
    }
  }

  #onExit(code, signal) {
    const wasDead = this.dead;
    this.dead = true;
    this.child = null;
    this.readyPromise = null;
    this.sessionId = "";
    this.loggedInSid = "";
    const error = new Error("灵犀 app-server 已退出（" + String(code ?? signal) + "）");
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.resolve({ error: { code: -32000, message: error.message } });
    }
    this.pending.clear();
    if (!wasDead) {
      for (const listener of [...this.listeners]) {
        try { listener({ method: "bridge.exit", params: { message: error.message } }); } catch { /* ignore */ }
      }
    }
  }

  #kill() {
    const child = this.child;
    this.child = null;
    this.dead = true;
    this.sessionId = "";
    this.loggedInSid = "";
    if (!child) return;
    try { child.stdin.end(); } catch { /* ignore */ }
    try { child.kill(); } catch { /* ignore */ }
  }

  close() {
    this.#kill();
    this.readyPromise = null;
  }

  notify(method, params) {
    const child = this.child;
    if (!child || !child.stdin.writable) return;
    try { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); } catch { /* ignore */ }
  }

  /** 发一条 JSON-RPC 请求；返回整条消息（含 error），不抛。 */
  request(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
    const child = this.child;
    if (!child || !child.stdin.writable) {
      return Promise.resolve({ error: { code: -32000, message: "灵犀 app-server 未就绪" } });
    }
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ error: { code: -32001, message: "灵犀请求超时：" + method } });
      }, Math.max(1000, Number(timeoutMs) || REQUEST_TIMEOUT_MS));
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, { resolve, timer });
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (error) {
        this.pending.delete(id);
        clearTimeout(timer);
        resolve({ error: { code: -32000, message: String(error?.message ?? error) } });
      }
    });
  }

  async call(method, params, timeoutMs) {
    const message = await this.request(method, params, timeoutMs);
    if (message && message.error) {
      const error = new Error(String(message.error.message ?? "lingxi error"));
      error.detail = message.error;
      throw error;
    }
    return message ? message.result : undefined;
  }

  async login(sid) {
    await this.ensure();
    // app-server 的登录是「一次会话内一次登录」：重复 account/login/start 会回
    // ResourceConflict（40901）。同一个 sid 已经登录过就直接复用。
    if (this.loggedInSid === sid) return { logged_in: true, auth_mode: "wps_sid", source: "runtime" };
    const result = await this.call("account/login/start", { auth_mode: "wps_sid", wps_sid: sid }, START_TIMEOUT_MS);
    if (!result || result.logged_in !== true) {
      throw new Error("灵犀登录未成功（wps_sid 可能已过期）");
    }
    this.loggedInSid = sid;
    return result;
  }

  workspaceDir() {
    const base = join(bridgeDataDir(), "workspace");
    ensureDirSync(base);
    return base;
  }

  async ensureSession(force = false) {
    await this.ensure();
    const fresh = this.sessionId !== "" && Date.now() - this.sessionStartedAt < SESSION_IDLE_MS;
    if (!force && fresh) return this.sessionId;
    const workspace = this.workspaceDir();
    const skillsDir = join(process.env.USERPROFILE ?? homedir(), "serverdir", "official_skills");
    const params = {
      client_type: "lingxi_claw",
      session_type: "cowork_client",
      workspace_dir: workspace,
      official_skills_dir: skillsDir,
      user_skills_dir: skillsDir,
      target_skills_dir: skillsDir,
      env: { device_id: DEVICE_ID, device_name: DEVICE_NAME, work_space_dir: workspace },
    };
    const result = await this.call("session/start", params, START_TIMEOUT_MS);
    const id = result && typeof result.session_id === "string" ? result.session_id : "";
    if (id === "") throw new Error("session/start 未返回 session_id");
    this.sessionId = id;
    this.sessionStartedAt = Date.now();
    return id;
  }

  /** 丢弃当前会话，下一轮重新起一个（上下文被打满或会话报错时用）。 */
  resetSession() {
    this.sessionId = "";
    this.sessionStartedAt = 0;
  }

  /** 记住的登录态作废（换号或收到鉴权错误后调用）。 */
  forgetLogin() {
    this.loggedInSid = "";
  }

  async startRun({ sessionId, text, model, signal, idleTimeoutMs }) {
    const run = await this.call("run/start", {
      session_id: sessionId,
      agent_input: { text, permission_mode: "default" },
      model: { provider: "lingxi", model_name: model },
    }, START_TIMEOUT_MS);
    const runId = run && typeof run.run_id === "string" ? run.run_id : "";
    if (runId === "") throw new Error("run/start 未返回 run_id");
    const output = this.#iterateRun({ runId, signal, idleTimeoutMs: Number(idleTimeoutMs) || RUN_IDLE_TIMEOUT_MS });
    // 订阅要在 run/start 之后立刻挂上：事件可能比 subscribe 的响应更早到，listener 先于订阅就绪。
    this.request("session/subscribe", { session_id: sessionId, run_id: runId }, REQUEST_TIMEOUT_MS)
      .then((message) => {
        if (message && message.error) {
          output.fail(new Error("session/subscribe 失败：" + String(message.error.message ?? "error")));
        }
      })
      .catch((error) => output.fail(error));
    return { runId, output };
  }

  #iterateRun({ runId, signal, idleTimeoutMs }) {
    let resolveNext = null;
    let rejectNext = null;
    const queue = [];
    let ended = false;
    let failure = null;
    let timer = null;
    let settled = false;

    const finish = (error) => {
      if (settled) return;
      settled = true;
      ended = true;
      failure = error || null;
      if (timer) clearTimeout(timer);
      timer = null;
      this.listeners.delete(listener);
      if (signal) signal.removeEventListener("abort", onAbort);
      // 队列里剩下的value仍然要吐完，只有拿不到新值时才兑现结束
      if (queue.length === 0 && resolveNext) {
        const done = resolveNext;
        resolveNext = null;
        rejectNext = null;
        if (failure) done(Promise.reject(failure));
        else done(Promise.resolve({ done: true }));
      }
    };

    const onAbort = () => finish(new Error("aborted"));
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => finish(new Error("灵犀输出空闲超时")), Math.max(1000, idleTimeoutMs));
      if (typeof timer.unref === "function") timer.unref();
    };
    const push = (value) => {
      if (ended) return;
      if (resolveNext) {
        const deliver = resolveNext;
        resolveNext = null;
        rejectNext = null;
        deliver(Promise.resolve({ value, done: false }));
      } else {
        queue.push(value);
      }
      arm();
    };

    const listener = (message) => {
      const method = message && message.method;
      const params = message && message.params;
      if (method === "bridge.exit") {
        finish(new Error(String(params?.message ?? "灵犀 app-server 已退出")));
        return;
      }
      if (!params || params.run_id !== runId) return;
      // 订阅结束只有顶级通知（没有镜像），必须在这里收尾，否则会一直等到空闲超时。
      if (method === "session/subscription/end") {
        finish(null);
        return;
      }
      // 其余事件只认镜像这一路；顶级通知是同一事件的第一份，接了就重复。
      if (method !== "session/subscription/event") return;
      const inner = params.event;
      const data = params.data && typeof params.data === "object" ? params.data : {};
      switch (inner) {
        case "component.content": {
          const delta = typeof data.delta === "string" ? data.delta : "";
          if (delta === "") break;
          if (data.type === "c_reasoning") push({ kind: "reasoning", text: delta });
          else if (typeof data.type === "string" && data.type !== "c_text") break;
          else push({ kind: "text", text: delta });
          break;
        }
        case "component.end": {
          push({
            kind: "component_end",
            id: String(data.id ?? ""),
            type: String(data.type ?? ""),
            full: typeof data.full_content === "string" ? data.full_content : "",
          });
          break;
        }
        case "token_usage.updated": {
          push({ kind: "usage", usage: data.usage, context: data.context });
          break;
        }
        case "run.end": {
          push({ kind: "run_end", usage: data });
          break;
        }
        case "stream.end": {
          finish(null);
          break;
        }
        default:
          break;
      }
    };

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    this.listeners.add(listener);
    arm();

    const output = {
      runId,
      [Symbol.asyncIterator]() { return this; },
      next() {
        if (queue.length > 0) return Promise.resolve({ value: queue.shift(), done: false });
        if (ended) {
          if (failure) return Promise.reject(failure);
          return Promise.resolve({ done: true });
        }
        return new Promise((resolve, reject) => {
          resolveNext = resolve;
          rejectNext = reject;
        });
      },
      return() {
        finish(null);
        return Promise.resolve({ done: true });
      },
      fail(error) { finish(error || new Error("failed")); },
    };
    return output;
  }
}

// ── 桥实例管理（单进程单桥） ──────────────────────────────────────────────────

let bridge = null;
let bridgeDesktop = null;

function ensureBridge() {
  const desktop = locateDesktop();
  if (!desktop) return undefined;
  if (bridge && bridgeDesktop && bridgeDesktop.exe === desktop.exe && bridge.dead !== true) return bridge;
  if (bridge) bridge.close();
  bridge = new LingxiBridge(desktop);
  bridgeDesktop = desktop;
  return bridge;
}

/** 渠道页「刷新凭据」按钮：清缓存并重登一次。 */
export async function refreshLingxiCredential() {
  invalidateCredential();
  const sid = await readWpsSid(true);
  if (sid === "") return { ok: false, note: credentialCache.error || "未找到 wps_sid" };
  try {
    const instance = ensureBridge();
    if (!instance) return { ok: false, note: "没找到 WPS 灵犀桌面端" };
    // 刷新凭据 = 下次用新的 sid 重新登录一次
    instance.forgetLogin();
    instance.resetSession();
    await instance.login(sid);
    instance.resetSession();
    return { ok: true, note: "已用新的 wps_sid 登录灵犀" };
  } catch (error) {
    return { ok: false, note: safeMessage(error) };
  }
}

// ── 请求翻译 ────────────────────────────────────────────────────────────────

/** 把 OpenAI messages 压成一段给灵犀的文本。 */
export function flattenMessages(messages) {
  const parts = [];
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!message || typeof message !== "object") continue;
    const role = typeof message.role === "string" ? message.role : "user";
    const text = contentText(message.content);
    if (text === "") continue;
    if (role === "system" || role === "developer") parts.push("[系统]\n" + text);
    else if (role === "assistant") parts.push("[助手]\n" + text);
    else if (role === "tool") parts.push("[工具结果]\n" + text);
    else parts.push("[用户]\n" + text);
  }
  return parts.join("\n\n");
}

function contentText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const pieces = [];
  for (const part of content) {
    if (typeof part === "string") pieces.push(part);
    else if (part && typeof part === "object" && typeof part.text === "string") pieces.push(part.text);
  }
  return pieces.join("\n");
}

function sseFrame(payload) {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

function chunkBase(id, model) {
  return { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
}

/**
 * 把上游失败译成池层认识的错误体。
 * kind 用池层词汇（auth / quota / invalid / transport / upstream / capacity），
 * `structuredFailureKind` 会照单全收，不用再靠正则猜。
 */
function upstreamKind(error) {
  const detail = error && error.detail;
  const v7 = Number(detail?.data?.v7code ?? 0);
  const result = String(detail?.data?.result ?? "");
  const message = String(detail?.message ?? (error && error.message) ?? "");
  if (v7 === 401020001 || result === "UserUnauthorized" || /登录|unauthor|sid/iu.test(message)) return "auth";
  if (v7 === 400000007 || result === "InvalidArgument") return "invalid";
  if (/quota|额度|积分|限流|rate/iu.test(message)) return "quota";
  if (/timeout|超时|exited|退出|未就绪|subscribe/iu.test(message)) return "transport";
  return "upstream";
}

function errorResponse(kind, message, status) {
  return new Response(JSON.stringify({ error: { kind, message } }), {
    status: status ?? (kind === "auth" ? 401 : kind === "invalid" ? 400 : kind === "quota" ? 429 : 502),
    headers: { "content-type": "application/json" },
  });
}

// ── route.fetch ─────────────────────────────────────────────────────────────

export async function lingxiFetch(_target, init = {}) {
  let body;
  try {
    body = JSON.parse(String(init.body ?? "{}"));
  } catch {
    return errorResponse("invalid", "请求体不是合法 JSON");
  }
  const modelEntry = modelOf(body.model);
  if (!modelEntry) {
    return errorResponse("invalid", "灵犀渠道不认识这个模型：" + String(body.model ?? ""));
  }
  const prompt = flattenMessages(body.messages);
  if (prompt.trim() === "") return errorResponse("invalid", "messages 里没有可发送的文本");

  const sid = await readWpsSid();
  if (sid === "") {
    return errorResponse("auth", credentialCache.error || "WPS 灵犀未登录：请粘贴 wps_sid");
  }

  const signal = init.signal instanceof AbortSignal ? init.signal : undefined;
  const textStream = new TextDecoder();

  // 立刻建流：池层探测窗口只有 6 秒，等不到首帧就会被判 empty-stream 换路。
  const id = "lingxi-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const modelId = String(body.model ?? modelEntry.id);
  let controllerRef = null;
  let iterator = null;
  let sawText = false;
  let fullText = "";
  let usage = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try { iterator?.return?.(); } catch { /* ignore */ }
  };
  if (signal) {
    if (signal.aborted) cleanup();
    else signal.addEventListener("abort", () => { cleanup(); try { controllerRef?.error(new Error("aborted")); } catch { /* ignore */ } }, { once: true });
  }

  const stream = new ReadableStream({
    async start(controller) {
      controllerRef = controller;
      const enqueue = (text) => {
        if (closed) return;
        try { controller.enqueue(new TextEncoder().encode(text)); } catch { closed = true; }
      };
      // 占位帧：满足池层的 data 帧探测，也让客户端知道有响应了
      enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] }));
      try {
        const instance = ensureBridge();
        if (!instance) throw new Error("没找到 WPS 灵犀桌面端（app_server_*/service/lingxi.exe）");
        await instance.login(sid);
        // 每轮都开新会话：OpenAI 协议是无状态的，复用会话会把上一轮的对话带进来。
        const sessionId = await instance.ensureSession(true);
        const run = await instance.startRun({ sessionId, text: prompt, model: modelEntry.model, signal });
        iterator = run.output;
        for await (const item of iterator) {
          if (closed) break;
          if (item.kind === "text") {
            sawText = true;
            fullText += item.text;
            enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { content: item.text }, finish_reason: null }] }));
          } else if (item.kind === "reasoning") {
            enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { reasoning_content: item.text }, finish_reason: null }] }));
          } else if (item.kind === "component_end" && item.type === "c_text" && !sawText && item.full !== "") {
            // 没有 delta 的组件（例如上游直接给全文）用它兜底
            sawText = true;
            fullText += item.full;
            enqueue(sseFrame({ ...chunkBase(id, modelId), choices: [{ index: 0, delta: { content: item.full }, finish_reason: null }] }));
          } else if (item.kind === "usage" && item.usage) {
            usage = item.usage;
          } else if (item.kind === "run_end" && !usage && item.usage) {
            usage = item.usage;
          }
        }
        if (closed) return;
        if (!sawText) {
          // 上游跑完了却一个字没给：当作上游故障，让池层换路而不是回空答案
          enqueue(sseFrame({ error: { kind: "upstream", message: "灵犀没有返回任何正文" } }));
          try { controller.close(); } catch { /* ignore */ }
          closed = true;
          return;
        }
        const promptTokens = Number(usage?.input_tokens ?? 0);
        const completionTokens = Number(usage?.output_tokens ?? 0);
        enqueue(sseFrame({
          ...chunkBase(id, modelId),
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: {
            prompt_tokens: Number.isFinite(promptTokens) ? promptTokens : 0,
            completion_tokens: Number.isFinite(completionTokens) ? completionTokens : 0,
            total_tokens: Number(usage?.total_tokens ?? 0) || promptTokens + completionTokens,
          },
        }));
        enqueue("data: [DONE]\n\n");
        try { controller.close(); } catch { /* ignore */ }
        closed = true;
      } catch (error) {
        if (closed) return;
        const kind = upstreamKind(error);
        enqueue(sseFrame({ error: { kind, message: String(error?.message ?? error) } }));
        try { controller.close(); } catch { /* ignore */ }
        closed = true;
        if (kind === "auth") invalidateCredential();
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

function modelOf(requested) {
  const raw = String(requested ?? "").trim();
  if (raw === "") return MODEL_SPECS[0];
  const lower = raw.toLowerCase();
  const byId = MODEL_SPECS.find((item) => item.id === lower);
  if (byId) return byId;
  const byModel = MODEL_SPECS.find((item) => item.model === lower);
  if (byModel) return byModel;
  // 池里可能带路由前缀（lingxi/lingxi-pro）
  const tail = lower.split("/").pop();
  return MODEL_SPECS.find((item) => item.id === tail) ?? MODEL_SPECS.find((item) => item.model === tail);
}

// ── 模型与积分 ───────────────────────────────────────────────────────────────

export function models() {
  return MODEL_SPECS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    api: "openai-completions",
    provider: LINGXI_ROUTE_KEY,
    input: ["text"],
    reasoning: spec.reasoning === true,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: spec.contextWindow,
    maxTokens: spec.maxTokens,
    weight: spec.weight,
    compat: { maxTokensField: "max_tokens" },
  }));
}

/**
 * 灵犀没有可读的智点余额接口（内置技能脚本里也搜不到），所以这里给出「无计量」而不是假零，
 * 让路由照常参与排序而不是被当成余额耗尽排到 fallback。
 */
export async function credits() {
  return { status: "ok", credits: { accounts: [] } };
}

// ── 状态 / 签到 ──────────────────────────────────────────────────────────────

export async function lingxiStatus() {
  const desktop = locateDesktop();
  const sid = await readWpsSid();
  const modelList = MODEL_SPECS.map((spec) => ({ id: spec.id, name: spec.name }));
  const checkin = { supported: false, claimedToday: false, checkedIn: false, claimable: false, message: "灵犀没有网页签到，智点在客户端内按套餐发放" };
  if (sid === "") {
    return { status: "signed-out", error: credentialCache.error || "未找到 wps_sid", models: modelList, checkin };
  }
  if (!desktop) {
    return {
      status: "signed-out",
      error: "没找到 WPS 灵犀桌面端（需要 app_server_*/service/lingxi.exe）",
      models: modelList,
      checkin,
    };
  }
  try {
    const instance = ensureBridge();
    if (!instance) throw new Error("没找到 WPS 灵犀桌面端");
    const login = await instance.login(sid);
    const sessionId = await instance.ensureSession();
    return {
      status: "signed-in",
      account: "WPS 灵犀（" + String(login?.auth_mode ?? "wps_sid") + "）",
      sessionId,
      models: modelList,
      checkin,
    };
  } catch (error) {
    return { status: "signed-out", error: safeMessage(error), models: modelList, checkin };
  }
}

export async function lingxiClaimCheckin() {
  return { state: "unsupported", message: "灵犀没有网页签到，智点在客户端内按套餐发放" };
}

// ── 路由对象 ─────────────────────────────────────────────────────────────────

export function lingxiRoute() {
  if (routeRegistered) return routeRegistered;
  const route = {
    key: LINGXI_ROUTE_KEY,
    kind: "lingxi",
    providerId: LINGXI_ROUTE_KEY,
    channelId: LINGXI_ROUTE_KEY,
    displayName: "WPS 灵犀",
    priority: 5,
    voucher: false,
    // 一个桥只有一个会话，串行跑；并发交给池层排队。
    maxInflight: 1,
    chatUrl: () => CHAT_URL,
    token: async () => {
      const sid = await readWpsSid();
      if (sid === "") throw new Error("WPS 灵犀未登录：请粘贴 wps_sid");
      return sid;
    },
    fetch: lingxiFetch,
    models,
    hidden: function () {
      return [...externalHidden(LINGXI_ROUTE_KEY)];
    },
    credits,
    invalidateCredits: function () {
      // 智点余额不可读，无需失效
    },
  };
  const rawRelease = registerPoolRoute(route);
  route._release = () => {
    if (routeRegistered === route) routeRegistered = null;
    if (bridge) { bridge.close(); bridge = null; bridgeDesktop = null; }
    return rawRelease();
  };
  routeRegistered = route;
  return route;
}

export async function startLingxiRoute(logger, { configured = true } = {}) {
  const desktop = locateDesktop();
  if (!desktop) {
    logger?.info?.("dsh-pool: 没找到 WPS 灵犀桌面端，跳过 lingxi 路由");
    return undefined;
  }
  const sid = await readWpsSid(true);
  if (sid === "") {
    if (!configured) return undefined;
    logger?.info?.("dsh-pool: 灵犀凭据未就绪，路由先注册；粘贴 wps_sid 后可用");
    return lingxiRoute();
  }
  try {
    const instance = ensureBridge();
    await instance.login(sid);
    await instance.ensureSession();
    logger?.info?.("dsh-pool: 灵犀路由已就绪 → " + desktop.exe + "（sidLen=" + sid.length + "）");
  } catch (error) {
    logger?.warn?.("dsh-pool: 灵犀预热失败，路由仍注册", safeMessage(error));
  }
  return lingxiRoute();
}

// ── HTTP 端点 ───────────────────────────────────────────────────────────────

function json(res, doc) {
  res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(doc));
}

export function applyLingxiRoutes(webCtx, ctx) {
  const disposers = [];
  const logger = ctx?.logger;
  const register = (path, handler) => {
    try {
      const dispose = webCtx.webServer.register({ kind: "exact", path, handler });
      disposers.push(hostDisposer(dispose));
    } catch (error) {
      logger?.warn?.("lingxi: 路由注册失败 " + path, safeMessage(error));
    }
  };

  register(LINGXI_STATUS_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    if ((req.method ?? "GET") !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    let doc;
    try {
      doc = await lingxiStatus();
    } catch (error) {
      doc = { status: "signed-out", error: safeMessage(error) };
    }
    json(res, doc);
  });

  register(LINGXI_CHECKIN_PATH, async (req, res) => {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    const method = req.method ?? "GET";
    if (method === "GET") {
      json(res, { supported: false, claimable: false, checkedIn: false, message: "灵犀没有网页签到" });
      return;
    }
    if (method === "POST") {
      let doc;
      try {
        doc = await lingxiClaimCheckin();
      } catch (error) {
        doc = { state: "failed", message: safeMessage(error) };
      }
      json(res, doc);
      return;
    }
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
  });

  return () => {
    for (const dispose of disposers) {
      try { dispose(); } catch { /* ignore */ }
    }
  };
}

/** 关闭常驻桥（插件卸载/热重载）。 */
export function closeLingxiBridge() {
  if (!bridge) return;
  bridge.close();
  bridge = null;
  bridgeDesktop = null;
}

export default {
  models,
  credits,
  lingxiRoute,
  startLingxiRoute,
  lingxiStatus,
  lingxiClaimCheckin,
  applyLingxiRoutes,
  readWpsSid,
  refreshLingxiCredential,
  flattenMessages,
  lingxiFetch,
  setExternalHidden,
  setPickerHidden,
  closeLingxiBridge,
  LINGXI_ROUTE_KEY,
  LINGXI_STATUS_PATH,
  LINGXI_CHECKIN_PATH,
};
