/**
 * 给本机其它程序用的两个接口，挂在池代理（默认 5850）上，沿用同一个 bearer：
 *
 *   GET    /v1/quota               只读额度：总积分、各渠道余额与状态、冷却时间、7 天健康度
 *   POST   /v1/delegate            派一件活给 dsh，body: { task, cwd, model_route? }
 *   GET    /v1/delegate?thread=ID  查这件活的进度和结果
 *   DELETE /v1/delegate?thread=ID  停下这件活
 *
 * 回环校验和鉴权在 index.js 的 handle() 里已经做完，这里只处理已鉴权的请求。
 *
 *   · 额度只读缓存（插件自己每 10 分钟更新），不向上游发请求，也不碰签到。字段逐个挑出，
 *     账号标识、昵称、原始报错不外带。
 *   · 派活只走 dsh-nats-collab 已有的 MCP 工具 delegate_to_dsh，目录白名单、写锁和
 *     并发上限都由它把关。
 *   · 它的 dsh_status 读不到真实会话的状态和结果，因此进度直接读宿主的会话事件，
 *     并且只限本入口派出的会话。
 *   · 它的写锁要到会话卸载才放，而 dsh 不会主动卸载会话（归档也不会）。所以同一个目录
 *     再来活时，接着用本入口上次派出、已经空闲的会话，否则返工要先重启 dsh。
 */
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { dshHomeDir } from "../../shared/dsh-home.js";
import { optionalService } from "../../shared/host.js";
import { safeMessage, writeJson } from "../../shared/http.js";

const BRIDGE = {
  schema: "dsh-nats-collab/bridge-runtime@1",
  kind: "dsh-nats-collab.mcp-bridge",
  host: "127.0.0.1",
  mcpPath: "/plugins/dsh-nats-collab/mcp",
};
/** 桥要建会话（最多 20 秒）、等会话就绪（15 秒）、落盘（3 秒）才返回。 */
const BRIDGE_TIMEOUT_MS = 60_000;
/** 桥的请求体上限是 128 KB，留出目录和 JSON-RPC 外壳。 */
const MAX_TASK_BYTES = 120_000;
const MAX_REPLY_CHARS = 100_000;
const MAX_STEPS = 200;
const MAX_THREADS = 50;
/** 刚通过 MCP 桥建好会话时，给宿主 agents 表留出短暂挂载宽限，避免首轮轮询误判 gone */
const START_GRACE_MS = 10_000;

class ApiError extends Error {
  constructor(status, type, message) {
    super(message);
    this.status = status;
    this.type = type;
  }
}

const tooLarge = () => new ApiError(413, "task_too_large", "任务内容太长，超过了 MCP 桥的上限（约 4 万个汉字）");

const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

// ── 额度 ─────────────────────────────────────────────────────────────────

/**
 * @param {object} status poolQuotaSnapshot() 的结果
 * @param {Array<object>} health usageHealth() 的结果
 */
export function quotaDocument(status, health, now = Date.now()) {
  const cooling = new Map((status?.pool?.broken ?? []).map((hit) => [hit.key, hit.leftMs]));
  const byKey = new Map((health ?? []).map((row) => [row.key, row]));
  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    total: finite(status?.credits?.total) ?? 0,
    channels: (status?.pool?.routes ?? []).map((route) => {
      const leftMs = Math.max(finite(cooling.get(route.key)) ?? 0, finite(route.windowWaitMs) ?? 0);
      const row = byKey.get(route.key);
      return {
        key: route.key,
        name: String(route.displayName ?? route.key),
        // 匿名和免费线路的余额是占位值，不当真实积分给出去
        balance: route.syntheticBalance === true ? null : finite(route.remaining),
        status: route.fallbackReason ?? (route.syntheticBalance === true ? "unmetered" : "ok"),
        cooldownUntil: leftMs > 0 ? new Date(now + leftMs).toISOString() : null,
        health: row === undefined ? null : {
          served: row.served,
          failed: row.failed,
          successRate: row.successRate,
          days: row.days.map(({ date, served, failed }) => ({ date, served, failed })),
        },
      };
    }),
  };
}

// ── 派活：状态 ───────────────────────────────────────────────────────────

/** 上游报错常是「状态码: {json}」，取出里面给人看的那句。 */
function failureText(error) {
  const raw = typeof error?.message === "string" ? error.message : "";
  const at = raw.indexOf("{");
  if (at !== -1) {
    try {
      const body = JSON.parse(raw.slice(at));
      const inner = body?.error?.message ?? body?.message;
      if (typeof inner === "string" && inner !== "") return safeMessage(inner, 300);
    } catch { /* 不是 JSON，用原文 */ }
  }
  return safeMessage(raw || "没有错误说明", 300);
}

/** 会话事件 → 进度，从第 from 条算起。只看第一轮：用户之后可能在 dsh 界面里接着聊，那不是这件活的结果。 */
export function delegateState(events, from = 0) {
  const modelOf = (event) => String(event?.data.header?.config?.model ?? "");
  // 宿主只在模型变化时记一条，接着做的这一轮可能要往前找
  const model = modelOf(events.slice(0, from).findLast(({ type }) => type === "request/header"));
  const out = { state: "queued", model, text: "", error: "", steps: [] };
  let turn;
  const steps = new Map();
  for (const event of events.slice(from)) {
    const { type, data } = event;
    if (type === "turn/start") {
      if (turn !== undefined) break;
      turn = data.turn;
      out.state = "running";
    } else if (type === "request/header") {
      out.model = modelOf(event) || out.model;
    } else if (type === "assistant/message") {
      const text = (data.message?.content ?? []).filter((part) => part?.type === "text").map((part) => part.text).join("");
      if (text.trim() !== "") out.text = text;
    } else if (type === "tool/call") {
      steps.set(data.callId, { id: String(data.callId), name: String(data.name), status: "in_progress" });
    } else if (type === "tool/result") {
      const step = steps.get(data.message?.toolCallId);
      if (step) step.status = data.message.isError === true ? "failed" : "completed";
    } else if (type === "turn/end" && data.turn === turn) {
      const kind = data.reason?.kind;
      if (kind === "completed") out.state = "done";
      else if (kind === "aborted" || kind === "interrupted") out.state = "stopped";
      else {
        out.state = "failed";
        out.error = kind === "max-tokens" ? "回复达到长度上限，没有做完"
          : kind === "blocked" ? "被 dsh 拦下，没有开始。如果归档过这个会话，请先取消归档"
          : failureText(data.reason?.error);
      }
      break;
    }
  }
  out.steps = [...steps.values()].slice(-MAX_STEPS);
  if (out.text.length > MAX_REPLY_CHARS) out.text = out.text.slice(0, MAX_REPLY_CHARS) + "\n……（内容过长，完整内容请到 dsh 里看）";
  return out;
}

// ── 派活：经现有的 MCP 桥 ────────────────────────────────────────────────

function readBridge() {
  let value;
  try {
    value = JSON.parse(readFileSync(join(dshHomeDir(), "bridge-runtime.json"), "utf8"));
  } catch {
    value = null;
  }
  const valid = value !== null && typeof value === "object"
    && Object.entries(BRIDGE).every(([field, expected]) => value[field] === expected)
    && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535
    // 别的 dsh 进程的桥会把会话建在那边，这里既看不到进度也停不下来
    && value.pid === process.pid;
  if (!valid) throw new ApiError(503, "bridge_offline", "dsh 的 MCP 桥（dsh-nats-collab）不在线，请确认它已启用，必要时重启 dsh");
  return value.port;
}

function callBridge(port, args) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "delegate_to_dsh", arguments: args } }));
  return new Promise((resolve, reject) => {
    const fail = (error) => reject(error instanceof ApiError ? error : new ApiError(502, "delegate_failed", "MCP 桥没有正常返回：" + safeMessage(error, 200)));
    // 不走 fetch：宿主可能给它装了代理，这里只能连本机
    const req = httpRequest({
      host: BRIDGE.host, port, method: "POST", path: BRIDGE.mcpPath,
      headers: { "content-type": "application/json", "content-length": body.length, connection: "close" },
    }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", fail);
      res.on("end", () => {
        try {
          if (res.statusCode !== 200) throw new Error("HTTP " + res.statusCode);
          const { result, error } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const text = result?.content?.[0]?.text;
          if (typeof text !== "string") throw new Error(error?.message ?? "返回格式不对");
          resolve({ text, isError: result.isError === true });
        } catch (error) { fail(error); }
      });
    });
    req.setTimeout(BRIDGE_TIMEOUT_MS, () => req.destroy(new ApiError(504, "delegate_unknown", "MCP 桥超时没有返回，任务可能已经开始，请到 dsh 里确认")));
    req.on("error", fail);
    req.end(body);
  });
}

function bridgeRefusal(text) {
  if (text.startsWith("CWD_NOT_ALLOWED")) return new ApiError(403, "cwd_not_allowed", "这个目录不在 dsh 的派活白名单（spawnAllowedRoots）里");
  if (text.startsWith("workspace_locked: active-limit")) return new ApiError(409, "active_limit", "dsh 里派活开的会话已到上限，重启 dsh 后才能再开新的");
  if (text.startsWith("workspace_locked")) return new ApiError(409, "workspace_locked", "这个项目被另一个派活会话占着，重启 dsh 后才会释放");
  return new ApiError(text.startsWith("POOL_ROUTES_UNAVAILABLE") ? 503 : 502, "delegate_failed", "dsh 没有接下这件活：" + safeMessage(text, 200));
}

// ── 入口 ─────────────────────────────────────────────────────────────────

/**
 * @param {{ ctx?: object, readStatus: () => object | Promise<object>, readHealth: () => Array<object>,
 *   readBody: (req: object, limit?: number) => Promise<Buffer> }} deps
 * @returns {(req: object, res: object, url: URL) => Promise<boolean>} 不是这里的路径时返回 false
 */
export function createLocalApi(deps) {
  /** 本入口派出的会话：thread → { cwd, from: 这件活从第几条事件算起, progress: 最近一次读到的进度 } */
  const threads = new Map();
  const queued = () => ({ state: "queued", model: "", text: "", error: "", steps: [] });
  const isActive = ({ state }) => state === "queued" || state === "running";
  const agentsService = () => optionalService(deps.ctx, "agents");
  const agentOf = (thread) => agentsService()?.get?.(thread);

  function look(thread) {
    const job = threads.get(thread);
    if (job === undefined) throw new ApiError(404, "thread_not_found", "没有这件活，它可能不是从这里派出的，或者 dsh 已经重启过");
    return job;
  }

  async function refresh(thread) {
    const job = look(thread);
    if (!isActive(job.progress)) return job.progress;
    const agents = agentsService();
    if (!agents) {
      if (Date.now() - job.startedAt < START_GRACE_MS) return job.progress;
      job.progress = {
        ...job.progress,
        state: "failed",
        error: "插件未能获取 dsh 的会话服务（agents），无法读取进度；任务可能仍在 dsh 里运行，请到 dsh 界面查看",
      };
      return job.progress;
    }
    const session = agents.get?.(thread)?.session;
    const events = await session?.readEvents();
    if (events === undefined) {
      if (!job.seen && Date.now() - job.startedAt < START_GRACE_MS) return job.progress;
      job.progress = { ...job.progress, state: "gone", error: "会话在做完之前就被关掉了" };
      return job.progress;
    }
    job.seen = true;
    job.progress = delegateState(events, job.from);
    return job.progress;
  }

  /** 同一个目录上次派出的会话还在，就在里面接着做；没有则返回 undefined。 */
  async function resume(cwd, task) {
    const [thread, job] = [...threads].find(([id, { cwd: used }]) => relative(used, cwd) === "" && agentOf(id) !== undefined) ?? [];
    if (thread === undefined) return undefined;
    await refresh(thread);
    const agent = agentOf(thread);
    const events = await agent?.session.readEvents();
    // 从这里到送出任务之间不能有 await，否则同时来的两件活会都送进去
    if (events === undefined || isActive(job.progress) || agent.status !== "idle") {
      throw new ApiError(409, "workspace_locked", "这个项目的派活会话正在忙，等它做完再派");
    }
    job.from = events.length;
    job.startedAt = Date.now();
    job.seen = true;
    job.progress = queued();
    agent.followup(Object.freeze({
      id: randomUUID(), role: "user",
      content: Object.freeze([{ type: "text", text: task }]),
      source: Object.freeze({ kind: "plugin:dsh-camel-pool", form: "delegate" }),
    }));
    return thread;
  }

  async function start(req) {
    let body;
    try {
      body = JSON.parse((await deps.readBody(req, MAX_TASK_BYTES * 2)).toString("utf8"));
    } catch (error) {
      if (error?.statusCode === 413) throw tooLarge();
      throw new ApiError(400, "invalid_request_error", "请求体不是合法的 JSON");
    }
    const { task, cwd, model_route: route } = body ?? {};
    if (typeof task !== "string" || task.trim() === "") throw new ApiError(400, "invalid_request_error", "缺少 task");
    if (typeof cwd !== "string" || !isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      throw new ApiError(400, "invalid_request_error", "cwd 要填已存在目录的完整路径");
    }
    // 按转义后的长度算，换行和引号在 JSON 里会变长
    if (Buffer.byteLength(JSON.stringify(task)) > MAX_TASK_BYTES) throw tooLarge();
    const resumed = await resume(cwd, task);
    if (resumed !== undefined) return { ok: true, thread: resumed, state: "queued" };
    const port = readBridge();
    // 桥要求给一个存在的路由，但只做校验：实际模型由 dsh 的默认设置决定，以查询接口返回的 model 为准
    const model_route = typeof route === "string" && route !== "" ? route : (await deps.readStatus()).pool.routes[0]?.key ?? "";
    const { text, isError } = await callBridge(port, { task, model_route, cwd, notify_target: "none" });
    if (isError) throw bridgeRefusal(text);
    const reply = JSON.parse(text);
    if (reply?.delivered !== true || typeof reply.sessionId !== "string") {
      throw new ApiError(502, "delegate_failed", "dsh 开了会话但没有收到任务，请重启 dsh 后再试");
    }
    if (threads.size >= MAX_THREADS) threads.delete(threads.keys().next().value);
    threads.set(reply.sessionId, { cwd, from: 0, startedAt: Date.now(), seen: agentOf(reply.sessionId) !== undefined, progress: queued() });
    return { ok: true, thread: reply.sessionId, state: "queued" };
  }

  async function stop(thread) {
    if (isActive(await refresh(thread))) agentOf(thread)?.cancel({ kind: "user" });
    return { ok: true, thread };
  }

  async function route(req, url) {
    if (url.pathname === "/v1/quota") {
      if (req.method === "GET") return [200, quotaDocument(await deps.readStatus(), deps.readHealth())];
    } else if (url.pathname === "/v1/delegate") {
      if (req.method === "POST") return [202, await start(req)];
      const thread = url.searchParams.get("thread") ?? "";
      if (req.method === "GET") return [200, { ok: true, thread, ...(await refresh(thread)) }];
      if (req.method === "DELETE") return [200, await stop(thread)];
    } else return undefined;
    throw new ApiError(405, "method_not_allowed", "不支持这个请求方法");
  }

  return async (req, res, url) => {
    let answer;
    try {
      answer = await route(req, url);
      if (answer === undefined) return false;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      answer = [error.status, { error: { message: error.message, type: error.type } }];
    }
    writeJson(res, ...answer);
    return true;
  };
}
