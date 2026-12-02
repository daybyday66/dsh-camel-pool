/**
 * 豆包工作（DoubaoWork / 工作任务）渠道。
 *
 * ## 它为什么与其它渠道都不一样
 *
 * workbuddy / trae / qoder / codearts 都是「拿一份 token，直接打上游 HTTP」。
 * 豆包工作没有可离线复现的 API Key：/chat/completion 认的是 httpOnly 的 sessionid
 * 与浏览器指纹，任何在 Node 里重放的尝试都会拿到 710012001（登录已过期）。
 *
 * 所以这条渠道的传输层是**本机浏览器**：插件用 CDP 拉起一个独立 profile 的 Edge，
 * 在已登录的豆包页面里用同源 fetch 发请求，再把 SSE 翻成 OpenAI 形状回给积分池。
 * 这条路线 2026-12 实测可用：不带 a_bogus / msToken 也能跑，只要 credentials:'include'。
 *
 * ## 只接「工作」模式
 *
 * 豆包的 /chat/completion 有两副面孔：mode_id 1 是「对话」，mode_id 3 + agent_mode 1
 * 是「工作任务」。本渠道只发后者 —— 请求体里 conversation_mode='2'、mode_id='3'、
 * agent_mode=1，这三个字段缺一个就会掉回普通对话。
 */

import { safeMessage } from "../../shared/http.js";
import { modelDisplayName } from "../../shared/pool.js";
import {
  DOUBAO_ORIGIN,
  ensureBrowser,
  ensureDoubaoPage,
  bridgePort,
  bridgeProfileDir,
  bridgeStatePath,
  closeBrowser,
  listTargets,
  loginState,
  pickDoubaoPage,
  probeBrowser,
  readBridgeState,
} from "./bridge.js";
import { pageIdentityOf, startChatJob } from "./chat.js";

export const DOUBAO_ROUTE_KEY = "doubao";
export const DOUBAO_STATUS_PATH = "/plugins/dsh-connect/doubao/status";
export const DOUBAO_LOGIN_PATH = "/plugins/dsh-connect/doubao/login";
export const DOUBAO_CHAT_PAGE = DOUBAO_ORIGIN + "/chat/";

/**
 * 路由优先级：落在 codearts（3）之后、自定义线路（5）之前。
 *
 * 理由：豆包工作是「本机浏览器转发」，比自建中转更容易被页面改版打断，
 * 但不该像兜底线路那样排到最后 —— 它的模型（Qwen 4 Max / GLM 5.4 / Kimi K3.1）
 * 在池里是稀缺货。
 */
const DOUBAO_PRIORITY = 4;

/** 状态探测的缓存时长：CDP 往返几百毫秒，面板一次刷新会问好几遍。 */
const STATUS_TTL_MS = 15000;

/** 单个任务的兜底超时：10 分钟，够跑一个长任务。 */
const DEFAULT_TASK_TIMEOUT_MS = 600000;

/**
 * 工作模式模型表。
 *
 * key 是上游的 model_item_key（要原样塞进请求体），id 是**池里**的名字 ——
 * 两者分开是有意的：model_item_key 里有 person- 前缀和一串日期后缀，直接当
 * 模型 id 会污染选择器；而这批 id 大多数与 CURATED_MODELS 里的点名条目重合
 * （deepseek-v4.1-flash / glm-5.3 / kimi-k3.1-pro / qwen3.8-max …），
 * 于是同名归并后它们会与其它渠道的同一个模型并成一个条目的多条候选。
 *
 * effort 是 reasoning_effort 的取值，来自首页 mode_list 的 default_level：
 * 3 低 / 4 中 / 5 高 / 6 极高 / 7 最高 / 8 自动。
 */
const DOUBAO_MODELS = [
  { id: "doubao-auto", key: "9", name: "豆包·自动（工作任务）", effort: 8, contextWindow: 256000 },
  { id: "doubao-seed-2.1-lite", key: "seed-lite-7b", name: "豆包 2.1 Lite", effort: 8, contextWindow: 256000 },
  { id: "doubao-seed-2.1-pro", key: "5", name: "豆包 2.1 Pro", effort: 5, contextWindow: 256000 },
  { id: "deepseek-v4.1-flash", key: "person-deepseek-v4-1-flash-261017", name: "DeepSeek V4.1 Flash", effort: 5, contextWindow: 300000 },
  { id: "deepseek-v4-pro", key: "person-deepseek-v4-pro-ga-260813", name: "DeepSeek V4 Pro", effort: 5, contextWindow: 256000 },
  { id: "glm-5.4", key: "person-glm-5-4", name: "GLM 5.4", effort: 5, contextWindow: 256000 },
  { id: "glm-5.3", key: "person-glm-5-3-261111", name: "GLM 5.3", effort: 5, contextWindow: 256000 },
  { id: "glm-5.3-flash", key: "person-glm-5-3-flash-261111", name: "GLM 5.3 Flash", effort: 5, contextWindow: 256000 },
  { id: "qwen4-max", key: "person-qwen4-max", name: "Qwen 4 Max", effort: 6, contextWindow: 256000 },
  { id: "qwen3.8-max", key: "person-qwen3-8-max", name: "Qwen 3.8 Max", effort: 5, contextWindow: 256000 },
  { id: "qwen3.8-flash", key: "person-qwen3-8-flash", name: "Qwen 3.8 Flash", effort: 5, contextWindow: 256000 },
  { id: "kimi-k3.1-pro", key: "person-kimi-k3-1-pro-261111", name: "Kimi K3.1 Pro", effort: 5, contextWindow: 256000 },
  { id: "kimi-k3-1-pro-highspeed", key: "person-kimi-k3-1-pro-highspeed-261111", name: "Kimi K3.1 Pro 高速", effort: 5, contextWindow: 256000 },
  { id: "kimi-k3", key: "person-kimi-k3-261111", name: "Kimi K3", effort: 5, contextWindow: 256000 },
  { id: "step-5", key: "person-step-5", name: "Step 5", effort: 5, contextWindow: 256000 },
  { id: "mimo-v2.6-pro", key: "person-mimo-v2-6-pro", name: "MiMo V2.6 Pro", effort: 5, contextWindow: 256000 },
  { id: "mimo-v2.6-flash", key: "person-mimo-v2-6-flash", name: "MiMo V2.6 Flash", effort: 5, contextWindow: 256000 },
];

const MODEL_BY_ID = new Map(DOUBAO_MODELS.map(function (m) { return [m.id.toLowerCase(), m]; }));
const MODEL_BY_KEY = new Map(DOUBAO_MODELS.map(function (m) { return [m.key.toLowerCase(), m]; }));

/** 工作模式模型一律是纯文本入、纯文本出（它的图片/文件入口走另一套预上传）。 */
const NO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function str(value) {
  return typeof value === "string" ? value : "";
}

function rec(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function positiveNum(value) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function makeId(prefix) {
  return prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
}

/**
 * 池里声明的模型 id → 上游条目。
 *
 * 两种写法都认：池 id（doubao-auto）与上游 key（9 / person-qwen4-max）。
 * 后者是给「用户直接拿上游名字点单」留的后门，也方便 curl 手测。
 */
export function modelOf(raw) {
  const id = str(raw).trim();
  if (id === "") return undefined;
  return MODEL_BY_ID.get(id.toLowerCase()) ?? MODEL_BY_KEY.get(id.toLowerCase());
}

function toPoolModel(m) {
  return {
    id: m.id,
    name: m.name || modelDisplayName(m.id) || m.id,
    api: "openai-completions",
    provider: m.id,
    input: ["text"],
    reasoning: true,
    // 宿主对推理模型的档位是硬校验：声明 reasoning=true 就必须给出档位映射，
    // 否则整个 provider 的模型列表会被清空（CodeArts 那边踩过，见其注释）。
    thinkingLevelMap: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
    cost: NO_COST,
    contextWindow: positiveNum(m.contextWindow) || 256000,
    maxTokens: 32000,
    compat: { maxTokensField: "max_tokens" },
  };
}

let currentModels = DOUBAO_MODELS.map(toPoolModel);
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };

export function setExternalHidden(fn) {
  externalHidden = typeof fn === "function" ? fn : function () { return []; };
}
export function setPickerHidden(fn) {
  pickerHidden = typeof fn === "function" ? fn : function () { return []; };
}

export function doubaoModels() {
  return currentModels.slice();
}

//#region 请求体
/**
 * 把 OpenAI 的 messages 压成一段文本。
 *
 * 工作模式是 agent：它接受的是一个「任务」，不是一问一答的消息数组。单轮时直接用
 * 用户那句；多轮时把历史压平并冠以说明行 —— 实测这样上下文照样连贯，
 * 也避免把助手的历史回答误当成新任务的一部分去执行。
 */
export function promptOf(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const turns = [];
  for (const item of list) {
    const msg = rec(item);
    const role = str(msg.role) || "user";
    if (role === "system") continue;
    const content = msg.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      text = content
        .map(function (part) {
          const p = rec(part);
          return p.type === "text" || typeof p.text === "string" ? str(p.text) : "";
        })
        .filter(function (v) { return v !== ""; })
        .join("\n");
    }
    if (text.trim() === "") continue;
    turns.push({ role, text });
  }
  if (turns.length === 0) return "";
  if (turns.length === 1) return turns[0].text;
  const lines = ["以下是本次任务之前的对话记录，请在此基础上继续完成最后一条需求："];
  for (const turn of turns) {
    lines.push((turn.role === "assistant" ? "助手：" : "用户：") + turn.text);
  }
  return lines.join("\n\n");
}

/**
 * 组装 /chat/completion 的请求体。
 *
 * 形状是 2026-12 从工作台 UI 的 window.fetch 上原样抓下来的：顶层五个键
 * client_meta / messages / option / ext / user_context。工作模式的三个开关是
 * conversation_mode:"2" + mode_id:"3" + agent_mode:1 —— 少任何一个都会掉回对话模式。
 */
export function buildRequestBody(options) {
  const opts = options || {};
  const model = opts.model;
  const text = str(opts.prompt);
  const localMessageId = makeId("lm");
  const localConversationId = str(opts.localConversationId) || "local_" + Date.now();
  const nowSec = Math.floor(Date.now() / 1000);
  const agentTaskParam = {
    runtime_type: 1,
    folder_name: "",
    device_name: "",
    workspace: "",
    local_app_id: "",
    local_device_id: "",
  };
  const generalTaskParam = {
    action: 0,
    thread_local_message_id: [localMessageId],
    project_id: "",
    runtime_type: 1,
    agent_task_param: agentTaskParam,
    server_do_compare: true,
    task_input_json: JSON.stringify({
      agents_md: { files: [], state: 2 },
      schema_version: 1,
      localConnectors: [],
      project_context: {},
    }),
  };
  const modelItemKey = model.key;
  const effort = positiveNum(model.effort) || 8;
  return {
    client_meta: {
      conversation_id: str(opts.conversationId),
      local_conversation_id: localConversationId,
      bot_id: "7338286299411103781",
      last_section_id: str(opts.lastSectionId),
      last_message_index: opts.lastMessageIndex === undefined ? null : opts.lastMessageIndex,
      local_permissions: [],
    },
    messages: [
      {
        local_message_id: localMessageId,
        content_block: [
          {
            block_type: 10000,
            content: {
              text_block: { text: text, icon_url: "", icon_url_dark: "", summary: "" },
              pc_event_block: "",
            },
            block_id: makeId("bk"),
            parent_id: "",
            meta_info: [],
            extra_info: {},
            append_fields: [],
          },
        ],
        message_status: 0,
      },
    ],
    option: {
      create_time_ms: Date.now(),
      agent_mode: 1,
      need_deep_think: 9,
      unique_key: makeId("uk"),
      regen_query_id: [],
      edit_query_id: [],
      need_create_conversation: true,
      sse_recv_event_options: { support_chunk_delta: true },
      support_lazy_fetch_stream: true,
      is_old_user: true,
      general_task_param: generalTaskParam,
      queue_client_state: { queue_enabled: true, queue_is_empty: true, queue_submit_mode: 2 },
      recovery_option: { is_recovery: false, req_create_time_sec: nowSec, append_sse_event_scene: 0 },
      related_deleted_message_ids: {},
      connector_info_list: [],
      model_config: {
        model_item_key: modelItemKey,
        model_extra_params: { total_window_size: String(positiveNum(model.contextWindow) || 256000) },
        reasoning_effort: effort,
      },
      aggregate_params: {
        mention_skill_list: "[]",
        mention_plugin_list: "[]",
        mention_ext: "[{}]",
        conversation_mode: "2",
        mode_id: "3",
        model_item_key: modelItemKey,
        agent_mode: "1",
        reasoning_effort: String(effort),
        provider_id: "",
      },
    },
    ext: {
      general_task_param: JSON.stringify(generalTaskParam),
      use_deep_think: "9",
      agent_mode: "1",
      collection_id: "",
      is_finish: "1",
      commerce_credit_config_enable: "0",
    },
    user_context: [],
  };
}

/**
 * 页内 fetch 要带的 query。
 *
 * 实测**不需要** msToken / a_bogus / fp / web_tab_id —— 只要同源且 credentials:'include'，
 * sessionid 会由浏览器自动补上。这里仍从页面里取 device_id / tea_uuid / web_id，
 * 是因为服务端会把它们和会话绑定：换值不一定报错，但会新建一份身份记录。
 */
export function buildQuery(identity) {
  const id = identity || {};
  const tz = encodeURIComponent(str(id.tzName) || "Asia/Shanghai");
  const deviceId = str(id.deviceId) || "0";
  const webId = str(id.webId) || str(id.teaUuid) || "0";
  const teaUuid = str(id.teaUuid) || webId;
  return {
    aid: "497858",
    device_id: deviceId,
    device_platform: "web",
    doubao_device_platform: "web",
    doubao_pc_version: "3.48.1",
    language: "zh",
    os: "windows",
    pc_version: "3.48.1",
    pkg_type: "release_version",
    real_aid: "497858",
    region: "CN",
    samantha_web: "1",
    sys_region: "CN",
    tea_uuid: teaUuid,
    tz_name: tz,
    "use-olympus-account": "1",
    version_code: "20800",
    web_id: webId,
    web_platform: "browser",
  };
}
//#endregion

//#region 响应
function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status: status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * 失败响应。
 *
 * kind 用池的词汇（invalid / auth / upstream / quota / transport）：池侧优先读它，
 * 决定这条路由是「跳过」还是「熔断 60 秒」。这里最要紧的是 auth ——
 * 浏览器没登录属于本机可修的态，不该让整条路由冷却到把用户挡在门外。
 */
function failResponse(status, message, kind, code) {
  return jsonResponse(status, {
    error: {
      message: message,
      kind: kind || "upstream",
      code: code || kind || "error",
      status: status,
    },
  });
}

function sseChunk(payload) {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

/**
 * 把页内作业的增量翻成 OpenAI 的 chat.completion.chunk 流。
 *
 * 池拿到 upstream.body 后是**原样泵**给 dsh-llm 的（只有探测窗口会窥视首字节），
 * 所以这里必须吐标准 SSE：客户端只认 choices[0].delta.content 与末尾的 [DONE]。
 */
function streamFromJob(job, model, signal) {
  const id = makeId("chatcmpl");
  const created = Math.floor(Date.now() / 1000);
  let closed = false;
  const encoder = new TextEncoder();
  function chunkOf(delta, finish) {
    return {
      id: id,
      object: "chat.completion.chunk",
      created: created,
      model: model.id,
      choices: [{ index: 0, delta: delta, finish_reason: finish === undefined ? null : finish }],
    };
  }
  return new ReadableStream({
    async start(controller) {
      let sentRole = false;
      let sentAny = false;
      async function stop(reason) {
        if (closed) return;
        closed = true;
        try {
          controller.enqueue(encoder.encode(sseChunk(chunkOf({}, reason))));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch { /* 客户端已断开 */ }
        try { controller.close(); } catch { /* 已关闭 */ }
      }
      try {
        while (!closed) {
          if (signal && signal.aborted) { await stop("stop"); break; }
          const tick = await job.poll().catch(function (error) {
            return { delta: "", done: true, error: safeMessage(error) };
          });
          const delta = str(tick.delta);
          if (delta !== "") {
            if (!sentRole) {
              sentRole = true;
              controller.enqueue(encoder.encode(sseChunk(chunkOf({ role: "assistant", content: "" }))));
            }
            sentAny = true;
            controller.enqueue(encoder.encode(sseChunk(chunkOf({ content: delta }))));
          }
          if (tick.error && tick.error !== "") {
            // 已经吐过正文就按正常结束收尾：对用户来说这句回答是完整的，
            // 只是被截断了 —— 报错反而会让宿主丢掉已生成的部分。
            if (!sentAny) {
              await job.close().catch(function () {});
              closed = true;
              try {
                controller.enqueue(
                  encoder.encode(
                    sseChunk({ error: { message: tick.error, kind: "upstream", code: "doubao_stream", status: 200 } }),
                  ),
                );
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                controller.close();
              } catch { /* 已关闭 */ }
              return;
            }
            await stop("stop");
            break;
          }
          if (tick.done === true) {
            await stop("stop");
            break;
          }
          await new Promise(function (r) { setTimeout(r, 120); });
        }
      } finally {
        await job.close().catch(function () {});
      }
    },
    async cancel() {
      closed = true;
      await job.close().catch(function () {});
    },
  });
}
//#endregion

//#region 会话与登录
let lastSession = { at: 0, pageKey: "", doc: undefined };

function pageKeyOf(page) {
  return str(page && page.id) || str(page && page.webSocketDebuggerUrl);
}

/**
 * 读当前登录态（带 15 秒缓存）。
 *
 * 刻意**不在这里拉起浏览器**：面板的探针窗口只有几秒，拉浏览器要轮询 20 秒，
 * 会让整张渠道页一起超时。浏览器没起来就是「未登录」，理由文案让用户去点登录按钮。
 */
export async function doubaoSession(options) {
  const opts = options || {};
  const force = opts.force === true;
  const port = bridgePort();
  const probe = await probeBrowser(port).catch(function () { return { alive: false }; });
  if (!probe.alive) {
    lastSession = { at: Date.now(), pageKey: "", doc: { signedIn: false, reason: "浏览器未启动" } };
    return lastSession.doc;
  }
  let page;
  try {
    page = pickDoubaoPage(await listTargets(port));
  } catch (error) {
    return { signedIn: false, reason: safeMessage(error) };
  }
  if (!page) return { signedIn: false, reason: "豆包页面未打开" };
  const key = pageKeyOf(page);
  if (!force && lastSession.doc && lastSession.pageKey === key && Date.now() - lastSession.at < STATUS_TTL_MS) {
    return lastSession.doc;
  }
  let doc;
  try {
    doc = await loginState(page);
  } catch (error) {
    doc = { signedIn: false, reason: safeMessage(error) };
  }
  lastSession = { at: Date.now(), pageKey: key, doc: doc };
  return doc;
}

export function invalidateDoubaoSession() {
  lastSession = { at: 0, pageKey: "", doc: undefined };
}

/** 状态文档（状态路由与面板共用）。 */
export async function doubaoStatus(options) {
  const session = await doubaoSession(options);
  const port = bridgePort();
  const state = readBridgeState();
  const probe = await probeBrowser(port).catch(function () { return { alive: false }; });
  return {
    status: session.signedIn ? "signed-in" : "signed-out",
    provider: "doubao",
    kind: "doubao",
    product: "豆包工作",
    productLabel: "豆包工作",
    account: session.account || state.account || undefined,
    error: session.signedIn ? undefined : session.reason || "未登录",
    modelCount: currentModels.length,
    models: currentModels.map(function (m) { return { id: m.id, name: m.name }; }),
    checkin: { supported: false, claimable: false, checkedIn: false },
    bridge: {
      port: port,
      running: probe.alive === true,
      profile: bridgeProfileDir(),
      statePath: bridgeStatePath(),
    },
    at: Date.now(),
  };
}

/** 拉起浏览器并打开豆包页面（登录窗口）。 */
export async function doubaoOpenLogin(options) {
  const opts = options || {};
  const port = bridgePort();
  await ensureBrowser({ port: port, logger: opts.logger });
  const page = await ensureDoubaoPage({ port: port });
  invalidateDoubaoSession();
  const session = await doubaoSession({ force: true });
  return {
    started: true,
    port: port,
    url: str(page && page.url) || DOUBAO_CHAT_PAGE,
    profile: bridgeProfileDir(),
    signedIn: session.signedIn === true,
    account: session.account || undefined,
  };
}

/** 关掉插件自己拉起的那个浏览器（不动用户日常用的 Edge）。 */
export async function doubaoCloseBrowser() {
  invalidateDoubaoSession();
  return closeBrowser({ port: bridgePort() });
}
//#endregion

//#region 路由
async function resolvePage(options) {
  const opts = options || {};
  const port = bridgePort();
  await ensureBrowser({ port: port, logger: opts.logger });
  return ensureDoubaoPage({ port: port });
}

/**
 * 池路由的 fetch 实现。
 *
 * 池在调用它之前已经把 body 的 model 换成了 candidate.id（也就是本文件的池模型 id），
 * 这里再翻回上游的 model_item_key —— 于是同一段请求体既能被池调度，也能被上游认识。
 */
export async function doubaoFetch(url, init, logger) {
  const raw = init && typeof init.body === "string" ? init.body : "";
  let payload = {};
  if (raw !== "") {
    try { payload = rec(JSON.parse(raw)); } catch { payload = {}; }
  }
  const model = modelOf(payload.model) || MODEL_BY_ID.get(DOUBAO_MODELS[0].id.toLowerCase());
  if (!model) {
    return failResponse(400, "豆包工作没有模型 " + str(payload.model), "invalid", "unknown_model");
  }
  const prompt = promptOf(payload.messages);
  if (prompt.trim() === "") {
    return failResponse(400, "豆包工作需要非空的 messages", "invalid", "empty_prompt");
  }
  let page;
  try {
    page = await resolvePage({ logger: logger });
  } catch (error) {
    return failResponse(503, "豆包工作的浏览器没起来：" + safeMessage(error), "transport", "bridge_unavailable");
  }
  let session;
  try {
    session = await loginState(page);
  } catch (error) {
    return failResponse(503, "读不到豆包登录态：" + safeMessage(error), "transport", "bridge_unavailable");
  }
  if (!session.signedIn) {
    invalidateDoubaoSession();
    return failResponse(
      401,
      "豆包工作未登录：请在渠道页点「打开登录窗口」，在弹出的浏览器里扫码登录后重试",
      "auth",
      "doubao_signed_out",
    );
  }
  let identity = {};
  try {
    identity = await pageIdentityOf(page, { deviceId: "0", teaUuid: "0", webId: "0", tzName: "Asia/Shanghai" });
  } catch { identity = {}; }
  const body = buildRequestBody({ prompt: prompt, model: model });
  let job;
  try {
    job = await startChatJob(
      page,
      { query: buildQuery(identity), body: JSON.stringify(body) },
      { timeoutMs: DEFAULT_TASK_TIMEOUT_MS },
    );
  } catch (error) {
    return failResponse(503, "在豆包页面里发请求失败：" + safeMessage(error), "transport", "bridge_failed");
  }
  return new Response(streamFromJob(job, model, init ? init.signal : undefined), {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

/** 池路由对象（契约见 shared/pool.js 的 assertRoute）。 */
export function doubaoRoute(options) {
  const opts = options || {};
  return {
    key: DOUBAO_ROUTE_KEY,
    kind: "doubao",
    providerId: DOUBAO_ROUTE_KEY,
    channelId: DOUBAO_ROUTE_KEY,
    displayName: "豆包工作",
    priority: DOUBAO_PRIORITY,
    voucher: false,
    // chatUrl 只是个占位：真正发请求的是下面的 fetch（它直接驱动浏览器）。
    chatUrl: function () { return DOUBAO_ORIGIN + "/chat/completion"; },
    token: async function () { return "browser"; },
    fetch: function (target, init) { return doubaoFetch(target, init, opts.logger); },
    models: function () { return currentModels.slice(); },
    hidden: function () {
      const hidden = new Set(externalHidden());
      return currentModels
        .map(function (m) { return m.id; })
        .filter(function (id) { return hidden.has(id); });
    },
    status: function () { return doubaoStatus(); },
    invalidateStatus: function () { invalidateDoubaoSession(); },
  };
}
//#endregion

//#region 面板路由
function readBodyJson(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const parts = [];
    req.on("data", function (buf) {
      size += buf.length;
      if (size > limit) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      parts.push(buf);
    });
    req.on("end", function () {
      const raw = Buffer.concat(parts).toString("utf8");
      if (raw.trim() === "") { resolve({}); return; }
      try { resolve(rec(JSON.parse(raw))); } catch { resolve({}); }
    });
    req.on("error", reject);
  });
}

export function applyDoubaoRoutes(webCtx, ctx) {
  const disposers = [];
  const logger = ctx && ctx.logger ? ctx.logger : console;
  function register(path, handler) {
    try {
      const dispose = webCtx.webServer.register({ kind: "exact", path: path, handler: handler });
      disposers.push(typeof dispose === "function" ? dispose : function () {});
    } catch (error) {
      if (logger && typeof logger.warn === "function") {
        logger.warn("doubao: 路由注册失败 " + path, safeMessage(error));
      }
    }
  }
  register(DOUBAO_STATUS_PATH, async function (req, res) {
    const method = str(req.method).toUpperCase();
    if (method !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    let doc;
    try {
      doc = await doubaoStatus({ force: true });
    } catch (error) {
      doc = { status: "signed-out", error: safeMessage(error) };
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(doc));
  });
  register(DOUBAO_LOGIN_PATH, async function (req, res) {
    const method = str(req.method).toUpperCase();
    if (method !== "POST") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    let body = {};
    try { body = await readBodyJson(req, 64 * 1024); } catch { body = {}; }
    const action = str(body.action) || "start";
    try {
      if (action === "close") {
        const closed = await doubaoCloseBrowser();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ state: "closed", result: closed }));
        return;
      }
      if (action === "status") {
        const doc = await doubaoStatus({ force: true });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(doc));
        return;
      }
      const started = await doubaoOpenLogin({ logger: logger });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(started));
    } catch (error) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ state: "failed", error: safeMessage(error) }));
    }
  });
  return disposers;
}
//#endregion

export default {
  DOUBAO_ROUTE_KEY: DOUBAO_ROUTE_KEY,
  DOUBAO_STATUS_PATH: DOUBAO_STATUS_PATH,
  DOUBAO_LOGIN_PATH: DOUBAO_LOGIN_PATH,
  doubaoRoute: doubaoRoute,
  doubaoStatus: doubaoStatus,
  doubaoFetch: doubaoFetch,
  doubaoSession: doubaoSession,
  doubaoOpenLogin: doubaoOpenLogin,
  doubaoCloseBrowser: doubaoCloseBrowser,
  doubaoModels: doubaoModels,
  invalidateDoubaoSession: invalidateDoubaoSession,
  setExternalHidden: setExternalHidden,
  setPickerHidden: setPickerHidden,
  applyDoubaoRoutes: applyDoubaoRoutes,
  modelOf: modelOf,
  promptOf: promptOf,
  buildRequestBody: buildRequestBody,
  buildQuery: buildQuery,
};
