import { hostDisposer } from "../../shared/host.js";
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

import { loopbackRequest, safeMessage } from "../../shared/http.js";
import { modelDisplayName, notifyPoolRoutesChanged } from "../../shared/pool.js";
import {
  DOUBAO_ORIGIN,
  ensureBrowser,
  ensureDoubaoPage,
  bridgePort,
  bridgeProfileDir,
  bridgeStatePath,
  listTargets,
  loginState,
  fetchWithPageCookies,
  pickDoubaoPage,
  probeBrowser,
  readBridgeState,
  terminateProfileProcesses,
  writeBridgeState,
} from "./bridge.js";
import { fetchPageQuota, fetchPageWorkModels, pageIdentityOf, startChatJob } from "./chat.js";

export const DOUBAO_ROUTE_KEY = "doubao";
export const DOUBAO_STATUS_PATH = "/plugins/dsh-connect/doubao/status";
export const DOUBAO_LOGIN_PATH = "/plugins/dsh-connect/doubao/login";
export const DOUBAO_CHECKIN_PATH = "/plugins/dsh-connect/doubao/checkin";
export const DOUBAO_CHECKIN_SCENE = "pc_incentive_task_mvp_v3";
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
/** 额度查询缓存时长：避免频繁打 /alice/commerce 额度接口。 */
const QUOTA_TTL_MS = 60000;

/** 单个任务的兜底超时：10 分钟，够跑一个长任务。 */
const DEFAULT_TASK_TIMEOUT_MS = 600000;

/**
 * 工作模式模型表（来自首页 _ROUTER_DATA mode_list[1]，2026-12-07 实测 18 项）。
 *
 * key 是上游的 model_item_key（要原样塞进请求体），id 是**池里**的名字 ——
 * 两者分开是有意的：model_item_key 里有 person- 前缀和一串日期后缀，直接当
 * 模型 id 会污染选择器；而这批 id 大多数与 CURATED_MODELS 里的点名条目重合
 * （deepseek-v4.1-flash / glm-5.3 / glm-5.4 / qwen4-max / kimi-k3.1-pro …），
 * 于是同名归并后它们会与其它渠道的同一个模型并成一个条目的多条候选，按积分过期时间调度。
 *
 * effort 是 reasoning_effort 的默认取值，levels 是该模型支持的档位列表：
 * 3 低 / 4 中 / 5 高 / 6 极高 / 7 最高 / 8 自动。
 */
const DOUBAO_MODELS = [
  { id: "doubao-auto", key: "9", name: "豆包·自动（工作任务）", effort: 8, levels: [8, 3, 4, 5], badges: ["小额免费"], contextWindow: 256000 },
  { id: "doubao-seed-2.1-lite", key: "seed-lite-7b", name: "豆包 2.1 Lite", effort: 8, levels: [8, 3, 4, 5], rate: 0.01, contextWindow: 256000 },
  { id: "doubao-seed-2.1-pro", key: "5", name: "豆包 2.1 Pro", effort: 5, levels: [3, 4, 5], rate: 0.65, contextWindow: 256000 },
  { id: "deepseek-v4.1-flash", key: "person-deepseek-v4-1-flash-261017", name: "DeepSeek V4.1 Flash", effort: 5, levels: [3, 4, 5, 6, 7], rate: 0.01, contextWindow: 300000 },
  { id: "deepseek-v4-pro", key: "person-deepseek-v4-pro-ga-260813", name: "DeepSeek V4 Pro", effort: 5, levels: [3, 4, 5, 6, 7], rate: 0.46, contextWindow: 256000 },
  { id: "glm-5.4", key: "person-glm-5-4", name: "GLM 5.4", effort: 5, levels: [3, 5, 7], rate: 0.80, contextWindow: 256000 },
  { id: "glm-5.3", key: "person-glm-5-3-261111", name: "GLM 5.3", effort: 5, levels: [3, 5, 7], rate: 0.80, contextWindow: 256000 },
  { id: "glm-5.3-flash", key: "person-glm-5-3-flash-261111", name: "GLM 5.3 Flash", effort: 5, levels: [3, 5, 7], rate: 0.08, contextWindow: 256000 },
  { id: "qwen4-max", key: "person-qwen4-max", name: "Qwen 4 Max", effort: 6, levels: [3, 5, 6], rate: 0.47, contextWindow: 256000 },
  { id: "qwen3.8-max", key: "person-qwen3-8-max", name: "Qwen 3.8 Max", effort: 5, levels: [3, 5, 6], rate: 0.74, contextWindow: 256000 },
  { id: "qwen3.8-flash", key: "person-qwen3-8-flash", name: "Qwen 3.8 Flash", effort: 5, levels: [3, 5, 6], rate: 0.05, contextWindow: 256000 },
  { id: "kimi-k3.1-pro", key: "person-kimi-k3-1-pro-261111", name: "Kimi K3.1 Pro", effort: 5, levels: [3, 4, 5, 6, 7], rate: 0.95, contextWindow: 256000 },
  { id: "kimi-k3.1-pro-highspeed", key: "person-kimi-k3-1-pro-highspeed-261111", name: "Kimi K3.1 Pro 高速", effort: 5, levels: [3, 4, 5, 6, 7], rate: 1.44, contextWindow: 256000 },
  { id: "kimi-k3", key: "person-kimi-k3-261111", name: "Kimi K3", effort: 5, levels: [3, 4, 5, 6, 7], rate: 1.48, contextWindow: 256000 },
  { id: "minimax-m4", key: "person-minimax-m4", name: "MiniMax M4", effort: 5, levels: [3, 4, 5, 6, 7], rate: 0.38, contextWindow: 256000 },
  { id: "step-5", key: "person-step-5", name: "Step 5", effort: 5, levels: [3, 4, 5, 6, 7], rate: 0.38, contextWindow: 256000 },
  { id: "mimo-v2.6-pro", key: "person-mimo-v2-6-pro", name: "MiMo V2.6 Pro", effort: 5, levels: [3, 4, 5], rate: 0.07, contextWindow: 256000 },
  { id: "mimo-v2.6-flash", key: "person-mimo-v2-6-flash", name: "MiMo V2.6 Flash", effort: 5, levels: [3, 4, 5], rate: 0.03, contextWindow: 256000 },
];

const MODEL_BY_ID = new Map(DOUBAO_MODELS.map(function (m) { return [m.id.toLowerCase(), m]; }));
const MODEL_BY_KEY = new Map(DOUBAO_MODELS.map(function (m) { return [m.key.toLowerCase(), m]; }));
// 兼容旧写法的别名（此前 kimi-k3-1-pro-highspeed 用了连字符）
MODEL_BY_ID.set("kimi-k3-1-pro-highspeed", MODEL_BY_ID.get("kimi-k3.1-pro-highspeed"));

/** 把 DSH 抽象档位映射成豆包的整数 reasoning_effort（3低/4中/5高/6极高/7最高/8自动）。 */
const EFFORT_TO_DOUBAO = {
  off: 3,
  minimal: 3,
  low: 3,
  medium: 4,
  high: 5,
  xhigh: 6,
  max: 7,
  auto: 8,
};

export function resolveDoubaoEffort(model, requested) {
  const fallback = positiveNum(model && model.effort) || 5;
  if (requested === undefined || requested === null || requested === "") return fallback;
  const target = typeof requested === "number" && Number.isFinite(requested)
    ? requested
    : EFFORT_TO_DOUBAO[String(requested).trim().toLowerCase()];
  if (!Number.isFinite(target)) return fallback;
  const levels = Array.isArray(model && model.levels) && model.levels.length > 0 ? model.levels : [3, 4, 5, 6, 7];
  if (levels.includes(target)) return target;
  const numericLevels = levels.filter(function (v) { return v >= 3 && v <= 7; });
  if (numericLevels.length === 0) return fallback;
  // 距离相同偏向更强档位（与池的 translateEffort 口径一致）。
  let best = numericLevels[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const lv of numericLevels) {
    const score = Math.abs(lv - target) * 2 + (lv >= target ? 0 : 1);
    if (score < bestScore) { best = lv; bestScore = score; }
  }
  return best;
}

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
    provider: "doubao",
    input: ["text"],
    reasoning: true,
    // 宿主对推理模型的档位是硬校验：声明 reasoning=true 就必须给出档位映射，
    // 否则整个 provider 的模型列表会被清空（CodeArts 那边踩过，见其注释）。
    thinkingLevelMap: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
    cost: NO_COST,
    contextWindow: positiveNum(m.contextWindow) || 256000,
    maxTokens: 32000,
    compat: { maxTokensField: "max_tokens" },
    ...(typeof m.rate === "number" && Number.isFinite(m.rate) ? { rate: m.rate } : {}),
    ...(Array.isArray(m.badges) && m.badges.length > 0 ? { badges: m.badges.slice() } : {}),
  };
}

let currentModels = DOUBAO_MODELS.map(toPoolModel);
let lockedModelKeys = new Set();
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };

export function applyDoubaoModelLockStates(liveList) {
  if (!Array.isArray(liveList) || liveList.length === 0) return false;
  const prevIds = currentModels.map((m) => m.id).join(",");
  const nextLocked = new Set();
  for (const item of liveList) {
    if (!item || typeof item !== "object") continue;
    const key = str(item.key).toLowerCase();
    if (key !== "" && item.needUpgrade === true) nextLocked.add(key);
  }
  lockedModelKeys = nextLocked;
  currentModels = DOUBAO_MODELS
    .filter((m) => !lockedModelKeys.has(m.key.toLowerCase()))
    .map(toPoolModel);
  const nextIds = currentModels.map((m) => m.id).join(",");
  if (prevIds !== nextIds) {
    notifyPoolRoutesChanged();
    return true;
  }
  return false;
}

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
  const effort = resolveDoubaoEffort(model, opts.effort);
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
  const tz = str(id.tzName) || "Asia/Shanghai";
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
              const errMsg = String(tick.error || "");
              const isAuth = /710012001|HTTP 401\b|unauth|登录|login/i.test(errMsg);
              const isQuota = !isAuth && /710022004|HTTP 402\b|HTTP 429\b|quota|配额|额度|rate.?limit/i.test(errMsg);
              if (isAuth) invalidateDoubaoSession();
              const errKind = isAuth ? "auth" : isQuota ? "quota" : "upstream";
              const errStatus = isAuth ? 401 : isQuota ? 429 : 200;
              try {
                controller.enqueue(
                  encoder.encode(
                    sseChunk({ error: { message: errMsg, kind: errKind, code: "doubao_stream", status: errStatus } }),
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

//#region 额度解析与会话登录
function finiteNum(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (cleaned === "") return undefined;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function toMs(value) {
  if (value === undefined || value === null || value === "") return undefined;
  const n = finiteNum(value);
  if (n !== undefined) return n > 0 ? (n < 1e12 ? n * 1000 : n) : undefined;
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function isBeijingTodayOrBefore(ms, now) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return false;
  if (ms <= now) return false;
  const sh = new Date(now + 8 * 3600000);
  const dayEnd = Date.UTC(sh.getUTCFullYear(), sh.getUTCMonth(), sh.getUTCDate()) + 16 * 3600000;
  return ms <= dayEnd;
}

function extractWindowItems(section, sectionName, fallbackEndMs, fallbackName) {
  const out = [];
  if (!section || typeof section !== "object") return out;
  const groups = Array.isArray(section.window_limit_groups) ? section.window_limit_groups : [];
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const rawGroupName = str(group.feature_group_name);
    const rawGroupKey = str(group.feature_group);
    const gName =
      rawGroupName ||
      ((rawGroupKey === "general" || rawGroupKey === "monthly_quota") && fallbackName ? fallbackName : rawGroupKey) ||
      fallbackName ||
      sectionName;
    const limits = Array.isArray(group.window_limits) ? group.window_limits : [];
    for (const item of limits) {
      if (!item || typeof item !== "object") continue;
      let total = finiteNum(item.total_amount ?? item.total_quota ?? item.total ?? item.size);
      const used = finiteNum(item.used_amount ?? item.used_quota ?? item.used);
      let remain = finiteNum(item.remaining_amount ?? item.remain_amount ?? item.remain ?? item.remaining);
      const usedPercent = finiteNum(item.used_percent);
      let isPercent = false;
      if (remain === undefined && total !== undefined && used !== undefined) {
        remain = Math.max(0, round2(total - used));
      } else if (remain === undefined && total === undefined && usedPercent !== undefined) {
        remain = Math.max(0, round2(100 - usedPercent));
        total = 100;
        isPercent = true;
      }
      let endTimeMs =
        toMs(item.expire_time ?? item.expire_at ?? item.end_time ?? item.end_at ?? item.reset_time);
      if (endTimeMs === undefined && fallbackEndMs !== undefined && (remain === undefined || remain > 0)) {
        endTimeMs = fallbackEndMs;
      }
      const windowType = finiteNum(item.window_type);
      if (remain === undefined && total === undefined && endTimeMs === undefined) continue;
      out.push({
        name: gName,
        remain,
        size: total,
        used,
        endTimeMs,
        windowType,
        isPercent,
        section: sectionName,
      });
    }
  }
  return out;
}

function extractDetailItems(detailData) {
  const out = [];
  if (!detailData || typeof detailData !== "object") return out;
  const listKeys = [
    "quota_packages",
    "packages",
    "package_list",
    "balance_list",
    "balance_details",
    "quota_list",
    "entitlements",
    "items",
    "records",
    "details",
    "list",
  ];
  const arrays = [];
  for (const k of listKeys) {
    if (Array.isArray(detailData[k])) arrays.push(detailData[k]);
  }
  if (Array.isArray(detailData)) arrays.push(detailData);
  for (const arr of arrays) {
    for (const raw of arr) {
      if (!raw || typeof raw !== "object") continue;
      const total = finiteNum(raw.total_amount ?? raw.total_quota ?? raw.total ?? raw.size ?? raw.grant_amount);
      const used = finiteNum(raw.used_amount ?? raw.used_quota ?? raw.used);
      let remain = finiteNum(raw.remaining_amount ?? raw.remain_amount ?? raw.remain ?? raw.remaining ?? raw.balance ?? raw.available_amount);
      if (remain === undefined && total !== undefined && used !== undefined) {
        remain = Math.max(0, round2(total - used));
      }
      const endTimeMs = toMs(
        raw.expire_time ?? raw.expire_at ?? raw.expires_at ?? raw.end_time ?? raw.end_at ?? raw.valid_until ?? raw.invalid_time,
      );
      if (remain === undefined && total === undefined && endTimeMs === undefined) continue;
      out.push({
        name: str(raw.name || raw.title || raw.package_name || raw.quota_name || raw.desc) || "豆包额度包",
        remain,
        size: total,
        used,
        endTimeMs,
        fromDetail: true,
      });
    }
  }
  return out;
}

/**
 * 把豆包 /quota/summary/ 与 /quota_balance/detail/ 的原始返回归一化成积分池标准 credits 对象。
 *
 * 返回形状对齐 workbuddy/codearts：
 *   { remain, total, endTime, accounts: [{ name, remain, size, endTimeMs }], expiring?, expiringAt? }
 * 这样 lib/shared/pool.js 的 extractCredits 与 lib/panel.js 的 creditsOf 都能直接消费，
 * 既在积分池面板可见，又参与「按最早过期时间优先」调度。
 */
export function parseDoubaoQuota(summaryPayload, detailPayload, now = Date.now()) {
  const sJson = rec(summaryPayload && summaryPayload.json ? summaryPayload.json : summaryPayload);
  const sData = sJson.data && typeof sJson.data === "object" ? sJson.data : sJson;
  const dJson = rec(detailPayload && detailPayload.json ? detailPayload.json : detailPayload);
  const dData = dJson.data && typeof dJson.data === "object" ? dJson.data : dJson;

  const topRemain = finiteNum(
    sData.quota_remaining_amount ??
      sData.remaining_amount ??
      sData.remain_amount ??
      dData.quota_remaining_amount ??
      dData.total_remaining_amount ??
      dData.remaining_amount ??
      dData.balance,
  );
  const topTotal = finiteNum(
    sData.quota_total_amount ??
      sData.total_amount ??
      dData.quota_total_amount ??
      dData.total_amount,
  );

  const sub = sData.current_subscription && typeof sData.current_subscription === "object"
    ? sData.current_subscription
    : undefined;
  const subEndMs = toMs(sub && (sub.end_time ?? sub.expire_time));
  const subDisplay = sub && sub.display && typeof sub.display === "object" ? sub.display : undefined;
  const subLabel = [str(subDisplay && subDisplay.product_name), str(subDisplay && subDisplay.short_name)]
    .filter(Boolean)
    .join(" · ");

  const detailItems = extractDetailItems(dData);
  const summaryItems = [
    ...extractWindowItems(sData.quota_package_section, "额度包", subEndMs, subLabel),
    ...extractWindowItems(sData.incentive_quota_section, "激励额度", undefined, undefined),
    ...extractWindowItems(sData.window_limit_section, "周期额度", subEndMs, subLabel),
    ...extractWindowItems(sData.enterprise_window_limit_section, "团队额度", subEndMs, subLabel),
  ];

  const accounts = detailItems.length > 0 ? detailItems : summaryItems;

  // 计算最早有效到期时间：优先选真正有余量的额度包/月度周期，跳过 5 小时短窗（windowType === 1 / H5）除非没有更长期到期。
  let bestPkgExpiry;
  let bestAnyExpiry;
  for (const acc of [...detailItems, ...summaryItems]) {
    const t = acc.endTimeMs;
    if (typeof t !== "number" || !Number.isFinite(t) || t <= now) continue;
    const live = acc.remain === undefined || acc.remain > 0;
    if (!live) continue;
    if (bestAnyExpiry === undefined || t < bestAnyExpiry) bestAnyExpiry = t;
    // windowType === 1 通常是 5 小时滑动限速窗，不代表积分过期日；detail 包与其它周期项代表真实到期。
    const isShortRateWindow = acc.fromDetail !== true && acc.windowType === 1;
    if (!isShortRateWindow && (bestPkgExpiry === undefined || t < bestPkgExpiry)) {
      bestPkgExpiry = t;
    }
  }
  const endTime =
    bestPkgExpiry ??
    bestAnyExpiry ??
    subEndMs ??
    toMs(sData.expire_time ?? sData.end_time ?? dData.expire_time ?? dData.end_time);

  let sumRemain;
  let sumSize;
  const measuredAccounts = accounts.filter(function (a) { return typeof a.remain === "number" || typeof a.size === "number"; });
  const allPercent = measuredAccounts.length > 0 && measuredAccounts.every(function (a) { return a.isPercent === true; });
  const liveAccounts = measuredAccounts.filter(function (a) { return typeof a.remain === "number" && a.remain > 0; });
  const sumSource = allPercent && liveAccounts.length > 0 ? liveAccounts : accounts;
  const sizeSource = topRemain !== undefined && liveAccounts.length > 0 ? liveAccounts : sumSource;
  const remainVals = sumSource.map(function (a) { return a.remain; }).filter(function (v) { return typeof v === "number"; });
  const sizeVals = sizeSource.map(function (a) { return a.size; }).filter(function (v) { return typeof v === "number"; });
  if (remainVals.length > 0) sumRemain = round2(remainVals.reduce(function (a, b) { return a + b; }, 0));
  if (sizeVals.length > 0) sumSize = round2(sizeVals.reduce(function (a, b) { return a + b; }, 0));

  const remain = topRemain !== undefined ? round2(topRemain) : sumRemain;
  const total = topTotal !== undefined ? round2(topTotal) : sumSize;

  if (remain === undefined && total === undefined && endTime === undefined && accounts.length === 0) {
    return undefined;
  }

  // 检查当日将过期的额度包（与池内核 expiringToday 口径一致）
  let expiring = 0;
  let expiringAt;
  for (const acc of accounts) {
    if (typeof acc.endTimeMs === "number" && isBeijingTodayOrBefore(acc.endTimeMs, now) && typeof acc.remain === "number" && acc.remain > 0) {
      expiring = round2(expiring + acc.remain);
      if (expiringAt === undefined || acc.endTimeMs < expiringAt) expiringAt = acc.endTimeMs;
    }
  }

  return {
    ...(remain === undefined ? {} : { remain }),
    ...(total === undefined ? {} : { total }),
    ...(endTime === undefined ? {} : { endTime }),
    accounts: accounts.map(function (a) {
      return {
        name: a.name,
        ...(a.remain === undefined ? {} : { remain: a.remain }),
        ...(a.size === undefined ? {} : { size: a.size }),
        ...(a.endTimeMs === undefined ? {} : { endTimeMs: a.endTimeMs }),
      };
    }),
    ...(expiring > 0 && expiringAt !== undefined ? { expiring, expiringAt } : {}),
  };
}

let lastSession = { at: 0, pageKey: "", doc: undefined };
let lastQuota = { at: 0, pageKey: "", credits: undefined, error: undefined };
let lastCheckin = { at: 0, pageKey: "", doc: undefined };
let switchingToHeadless = false;

function pageKeyOf(page) {
  return str(page && page.id) || str(page && page.webSocketDebuggerUrl);
}

/**
 * 读当前登录态（带 15 秒缓存）。
 *
 * 默认不主动拉起浏览器，以免面板探针超时；但若 opts.autoLaunch === true 且桥接状态里
 * 记着此前已登录过（signedIn:true），会在后台以 headless 模式静默拉起浏览器复用登录态
 * （若当前有残留/系统重启的非无头实例，也会自动切换回无头模式）。
 */
let sessionInflight = null;
const identityCache = new Map();

export async function doubaoSession(options) {
  const opts = options || {};
  const force = opts.force === true;
  if (!force && lastSession.doc && Date.now() - lastSession.at < STATUS_TTL_MS) {
    return lastSession.doc;
  }
  if (sessionInflight && !force) return sessionInflight;
  const run = (async () => {
    const port = bridgePort();
    const state = readBridgeState();
    if (opts.autoLaunch === true && !state.port && !state.signedIn && !process.env.DSH_DOUBAO_CDP_PORT) {
      return { signedIn: false, reason: "请先在渠道中心登录豆包工作" };
    }
    if (opts.autoLaunch === true && state.signedIn === true) {
      try {
        await ensureBrowser({ port: port, headless: true, logger: opts.logger });
      } catch { /* 静默回退到探测结果 */ }
    }
    let probe = await probeBrowser(port).catch(function () { return { alive: false }; });
    if (!probe.alive) {
      lastSession = { at: Date.now(), pageKey: "", doc: { signedIn: false, reason: "浏览器未启动" } };
      return lastSession.doc;
    }
    let page;
    try {
      page = pickDoubaoPage(await listTargets(port));
      if (!page && opts.autoLaunch === true) {
        page = await ensureDoubaoPage({ port: port, waitMs: 3500 });
      }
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
      doc = await loginState(page, { retries: opts.autoLaunch === true ? 3 : 1 });
    } catch (error) {
      doc = { signedIn: false, reason: safeMessage(error) };
    }
    if (doc && doc.signedIn === true) {
      const prev = readBridgeState();
      writeBridgeState({
        signedIn: true,
        account: doc.account || undefined,
        at: Date.now(),
        ...(prev.loginPending === true ? { loginPending: false } : {}),
      });
      if (prev.loginPending === true && prev.headless !== true && !switchingToHeadless) {
        switchingToHeadless = true;
        const timer = setTimeout(function () {
          void ensureBrowser({ port: port, headless: true, logger: opts.logger })
            .then(function () { invalidateDoubaoSession(); })
            .catch(function () {})
            .finally(function () { switchingToHeadless = false; });
        }, 1500);
        if (typeof timer.unref === "function") timer.unref();
      }
    }
    lastSession = { at: Date.now(), pageKey: key, doc: doc };
    return doc;
  })();
  sessionInflight = run.finally(() => {
    if (sessionInflight === run) sessionInflight = null;
  });
  return sessionInflight;
}

export function invalidateDoubaoSession() {
  lastSession = { at: 0, pageKey: "", doc: undefined };
  lastQuota = { at: 0, pageKey: "", credits: undefined, error: undefined };
  lastCheckin = { at: 0, pageKey: "", doc: undefined };
}

/** 读豆包工作剩余额度与到期时间（带 60 秒缓存）。 */
export async function doubaoCredits(options) {
  const opts = options || {};
  const force = opts.force === true;
  const port = bridgePort();
  const session = opts.session ?? await doubaoSession({ force: force, autoLaunch: opts.autoLaunch === true, logger: opts.logger });
  if (!session.signedIn) {
    return { status: "signed-out", error: session.reason || "未登录" };
  }
  let page;
  try {
    page = pickDoubaoPage(await listTargets(port));
  } catch { page = undefined; }
  if (!page) {
    return { status: "signed-out", error: "豆包页面未打开" };
  }
  const key = pageKeyOf(page);
  if (!force && lastQuota.pageKey === key && Date.now() - lastQuota.at < QUOTA_TTL_MS && lastQuota.credits !== undefined) {
    return {
      status: "signed-in",
      account: session.account || undefined,
      credits: lastQuota.credits,
      ...(lastQuota.error ? { creditsError: lastQuota.error } : {}),
    };
  }
  let credits;
  let creditsError;
  try {
    const qs = new URLSearchParams(buildQuery({})).toString();
    const bodyStr = JSON.stringify({ product_line: "membership" });
    const [summaryRes, detailRes] = await Promise.all([
      fetchWithPageCookies(page, "/alice/commerce/sale/subscription/quota/summary/?" + qs, {
        body: bodyStr,
        timeoutMs: 10000,
      }).catch(() => undefined),
      fetchWithPageCookies(page, "/alice/commerce/sale/subscription/quota_balance/detail/?" + qs, {
        body: bodyStr,
        timeoutMs: 10000,
      }).catch(() => undefined),
    ]);
    if (summaryRes && summaryRes.ok && summaryRes.json) {
      credits = parseDoubaoQuota(summaryRes, detailRes);
      if (credits === undefined) {
        const sCode = summaryRes.json.code;
        if (sCode !== undefined && sCode !== 0) {
          creditsError = "豆包额度接口返回 code=" + String(sCode);
        }
      }
    } else {
      const raw = await fetchPageQuota(page, { query: qs, timeoutMs: 12000 });
      if (raw && raw.ok) {
        credits = parseDoubaoQuota(raw.summary, raw.detail);
        if (credits === undefined) {
          const sCode = raw.summary && raw.summary.json && raw.summary.json.code;
          if (sCode !== undefined && sCode !== 0) {
            creditsError = "豆包额度接口返回 code=" + String(sCode);
          }
        }
      } else {
        creditsError = str(raw && raw.error) || "额度查询失败";
      }
    }
  } catch (error) {
    creditsError = safeMessage(error);
  }
  if (credits !== undefined) {
    writeBridgeState({ lastCredits: credits, lastCreditsAt: Date.now() });
  }
  // 2026-12-07：会员模型门控已关闭，不再按 needUpgrade 过滤豆包模型。
  lastQuota = { at: Date.now(), pageKey: key, credits: credits, error: creditsError };
  return {
    status: "signed-in",
    account: session.account || undefined,
    ...(credits === undefined ? {} : { credits }),
    ...(creditsError === undefined ? {} : { creditsError }),
  };
}

/** 解析 /alice/ug/campaign/v3/detail/ 中的每日签到任务（daily_signin）。 */
export function parseDoubaoCheckin(detailPayload) {
  const json = rec(detailPayload && detailPayload.json ? detailPayload.json : detailPayload);
  const data = json.data && typeof json.data === "object" ? json.data : json;
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const task = tasks.find(function (t) {
    return t && typeof t === "object" && (t.campaign_code === "daily_signin" || t.task_kind === "daily_signin");
  });
  if (!task) {
    return { supported: false, claimable: false, checkedIn: false, claimedToday: false };
  }
  const dc = rec(task.daily_checkin);
  const checkedIn = dc.checked_in_today === true;
  const reward = finiteNum(dc.reward && dc.reward.reward_amount);
  const continuousDays = finiteNum(dc.continuous_days);
  const totalDays = finiteNum(dc.total_days);
  const lastDate = str(dc.last_checkin_date);
  return {
    supported: true,
    claimable: !checkedIn,
    checkedIn: checkedIn,
    claimedToday: checkedIn,
    ...(reward === undefined ? {} : { reward }),
    ...(continuousDays === undefined ? {} : { continuousDays }),
    ...(totalDays === undefined ? {} : { totalDays }),
    ...(lastDate === "" ? {} : { lastDate }),
  };
}

/** 查豆包工作每日签到状态（带 60 秒缓存）。 */
export async function doubaoCheckinStatus(options) {
  const opts = options || {};
  const force = opts.force === true;
  const port = bridgePort();
  const session = await doubaoSession({ force: force, autoLaunch: opts.autoLaunch === true, logger: opts.logger });
  if (!session.signedIn) {
    return { supported: true, claimable: false, checkedIn: false, claimedToday: false, signedOut: true };
  }
  let page;
  try {
    page = pickDoubaoPage(await listTargets(port));
  } catch { page = undefined; }
  if (!page) {
    return { supported: true, claimable: false, checkedIn: false, claimedToday: false, signedOut: true };
  }
  const key = pageKeyOf(page);
  if (!force && lastCheckin.pageKey === key && Date.now() - lastCheckin.at < QUOTA_TTL_MS && lastCheckin.doc) {
    return lastCheckin.doc;
  }
  try {
    const qs = new URLSearchParams(buildQuery({})).toString();
    const res = await fetchWithPageCookies(page, "/alice/ug/campaign/v3/detail/?" + qs, {
      body: JSON.stringify({ campaign_group_code: DOUBAO_CHECKIN_SCENE }),
      timeoutMs: 8000,
    });
    const parsed = parseDoubaoCheckin(res);
    lastCheckin = { at: Date.now(), pageKey: key, doc: parsed };
    return parsed;
  } catch (error) {
    return { supported: true, claimable: false, checkedIn: false, claimedToday: false, message: safeMessage(error) };
  }
}

/** 执行豆包工作每日签到（POST /alice/ug/campaign/landing/checkin）。 */
export async function doubaoClaimCheckin(options) {
  const opts = options || {};
  const port = bridgePort();
  const session = await doubaoSession({ force: true, autoLaunch: true, logger: opts.logger });
  if (!session.signedIn) {
    return { state: "signed-out", message: "豆包工作未登录" };
  }
  const status = await doubaoCheckinStatus({ force: true, autoLaunch: true, logger: opts.logger });
  if (status.supported === false) {
    return { state: "unsupported", message: "当前账号没有每日签到活动" };
  }
  if (status.claimedToday === true || status.checkedIn === true) {
    return { state: "already-claimed", message: "今日已签到" };
  }
  let page;
  try {
    page = pickDoubaoPage(await listTargets(port));
  } catch { page = undefined; }
  if (!page) {
    return { state: "signed-out", message: "豆包页面未打开" };
  }
  try {
    const qs = new URLSearchParams(buildQuery({})).toString();
    const res = await fetchWithPageCookies(page, "/alice/ug/campaign/landing/checkin?" + qs, {
      body: JSON.stringify({ scene: DOUBAO_CHECKIN_SCENE }),
      timeoutMs: 10000,
    });
    const json = rec(res && res.json);
    const data = rec(json.data);
    if (res && res.ok && json.code === 0 && data.checked_in === true) {
      lastQuota = { at: 0, pageKey: "", credits: undefined, error: undefined };
      lastCheckin = { at: 0, pageKey: "", doc: undefined };
      await doubaoCredits({ force: true, autoLaunch: false }).catch(function () {});
      const credited = finiteNum(data.reward_amount ?? (data.reward && data.reward.reward_amount)) ?? status.reward ?? 0;
      return {
        state: "claimed",
        ...(credited > 0 ? { credited } : {}),
        message: "豆包每日签到成功" + (credited > 0 ? "（+" + String(credited) + " 额度）" : ""),
      };
    }
    const msg = str(json.msg || json.message);
    if (msg.includes("已签到") || json.code === 10001) {
      lastCheckin = { at: 0, pageKey: "", doc: undefined };
      return { state: "already-claimed", message: msg || "今日已签到" };
    }
    if (json.code === 710010702) {
      return {
        state: "manual-required",
        campaignUrl: DOUBAO_ORIGIN + "/pc/agent-explore",
        message: "豆包每日签到需在豆包工作客户端「免费领额度」页完成" + (status.reward ? "（+" + String(status.reward) + " 额度）" : ""),
      };
    }
    return { state: "failed", message: msg || ("HTTP " + String((res && res.status) || 0)) };
  } catch (error) {
    return { state: "failed", message: safeMessage(error) };
  }
}

/** 状态文档（状态路由与面板共用）。 */
export async function doubaoStatus(options) {
  const opts = options || {};
  const session = await doubaoSession(opts);
  const port = bridgePort();
  const state = readBridgeState();
  const probe = await probeBrowser(port).catch(function () { return { alive: false }; });
  let credits;
  let creditsError;
  let checkin = { supported: true, claimable: false, checkedIn: false, claimedToday: false };
  if (session.signedIn) {
    const pair = await Promise.all([
      doubaoCredits({ force: opts.force === true, autoLaunch: false, session }),
      doubaoCheckinStatus({ force: opts.force === true, autoLaunch: false }),
    ]);
    credits = pair[0].credits;
    creditsError = pair[0].creditsError;
    checkin = pair[1];
  }
  return {
    status: session.signedIn ? "signed-in" : "signed-out",
    provider: "doubao",
    kind: "doubao",
    product: "豆包工作",
    productLabel: "豆包工作",
    account: session.account || state.account || undefined,
    error: session.signedIn ? undefined : session.reason || "未登录",
    ...(credits === undefined ? {} : { credits }),
    ...(creditsError === undefined ? {} : { creditsError }),
    modelCount: currentModels.length,
    models: currentModels.map(function (m) {
      return {
        id: m.id,
        name: m.name,
        ...(typeof m.rate === "number" ? { rate: m.rate } : {}),
      };
    }),
    checkin: checkin,
    bridge: {
      port: port,
      running: probe.alive === true,
      profile: bridgeProfileDir(),
      statePath: bridgeStatePath(),
    },
    at: Date.now(),
  };
}

/** 拉起浏览器并打开豆包页面（登录窗口，始终可视化以便扫码）。 */
export async function doubaoOpenLogin(options) {
  const opts = options || {};
  const port = bridgePort();
  const prev = readBridgeState();
  writeBridgeState({
    loginPending: prev.signedIn !== true,
    loginOpenedAt: Date.now(),
    manualVisible: prev.signedIn === true,
    manualOpenedAt: Date.now(),
  });
  await ensureBrowser({ port: port, logger: opts.logger, headless: false, reopenVisible: true });
  const page = await ensureDoubaoPage({ port: port, waitMs: 5000 });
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
  writeBridgeState({ loginPending: false, manualVisible: false });
  return terminateProfileProcesses(bridgeProfileDir(), bridgePort());
}
//#endregion

//#region 路由
async function resolvePage(options) {
  const opts = options || {};
  const port = bridgePort();
  // 后台模型调用始终强制无头模式，绝不自动弹出可见浏览器窗口。
  const headless = true;
  await ensureBrowser({ port: port, logger: opts.logger, headless: headless });
  return ensureDoubaoPage({ port: port, waitMs: 5000 });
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
  const reqModel = str(payload.model).trim();
  const model = reqModel === "" ? MODEL_BY_ID.get(DOUBAO_MODELS[0].id.toLowerCase()) : modelOf(reqModel);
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
    session = await loginState(page, { retries: 3 });
  } catch (error) {
    return failResponse(503, "读不到豆包登录态：" + safeMessage(error), "transport", "bridge_unavailable");
  }
  if (!session.signedIn) {
    invalidateDoubaoSession();
    writeBridgeState({ signedIn: false });
    return failResponse(
      401,
      "豆包工作未登录：请在渠道页点「打开登录窗口」，在弹出的浏览器里扫码登录后重试",
      "auth",
      "doubao_signed_out",
    );
  }
  writeBridgeState({ signedIn: true, account: session.account || undefined, at: Date.now() });
  const pKey = pageKeyOf(page);
  let identity = identityCache.get(pKey);
  if (!identity) {
    try {
      identity = await pageIdentityOf(page, { deviceId: "0", teaUuid: "0", webId: "0", tzName: "Asia/Shanghai" });
      if (identity && Object.keys(identity).length > 0) identityCache.set(pKey, identity);
    } catch { identity = {}; }
  }
  const body = buildRequestBody({
    prompt: prompt,
    model: model,
    effort: payload.reasoning_effort,
  });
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
    // 裁决：账号级串行，maxConcurrent=1；上一次会话尾延迟归还槽位，避免撞隐性人机验证。
    maxInflight: 1,
    // 3-5s 间隔（取 5s 稳妥值）：开窗闸门限制单位时间开新会话数量。
    maxOpens: 1,
    openWindowMs: 5000,
    inflightTailMs: 8000,
    // chatUrl 只是个占位：真正发请求的是下面的 fetch（它直接驱动浏览器）。
    chatUrl: function () { return DOUBAO_ORIGIN + "/chat/completion"; },
    token: async function () { return "browser"; },
    fetch: function (target, init) { return doubaoFetch(target, init, opts.logger); },
    models: function () { return currentModels.slice(); },
    hidden: function () {
      return externalHidden(DOUBAO_ROUTE_KEY);
    },
    credits: function () { return doubaoCredits({ autoLaunch: true, logger: opts.logger }); },
    status: function () { return doubaoStatus(); },
    invalidateCredits: function () { invalidateDoubaoSession(); },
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
      disposers.push(hostDisposer(dispose));
    } catch (error) {
      if (logger && typeof logger.warn === "function") {
        logger.warn("doubao: 路由注册失败 " + path, safeMessage(error));
      }
    }
  }
  register(DOUBAO_STATUS_PATH, async function (req, res) {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    const method = str(req.method).toUpperCase();
    if (method !== "GET") {
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    let doc;
    try {
      const force = String(req.url || "").includes("refresh=1");
      doc = await doubaoStatus({ force });
    } catch (error) {
      doc = { status: "signed-out", error: safeMessage(error) };
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(doc));
  });
  register(DOUBAO_LOGIN_PATH, async function (req, res) {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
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
  register(DOUBAO_CHECKIN_PATH, async function (req, res) {
    if (!loopbackRequest(req)) {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "request-not-trusted" }));
      return;
    }
    const method = str(req.method).toUpperCase();
    if (method === "GET") {
      try {
        const doc = await doubaoCheckinStatus({ force: true, logger: logger });
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(doc));
      } catch (error) {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ supported: true, claimable: false, checkedIn: false, message: safeMessage(error) }));
      }
      return;
    }
    if (method === "POST") {
      try {
        const result = await doubaoClaimCheckin({ logger: logger });
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify({ state: "failed", message: safeMessage(error) }));
      }
      return;
    }
    res.writeHead(405, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "method_not_allowed" }));
  });
  return function () {
    for (const d of disposers) {
      try { d(); } catch { /* 清理失败不影响其它路由 */ }
    }
  };
}
//#endregion

export default {
  DOUBAO_ROUTE_KEY: DOUBAO_ROUTE_KEY,
  DOUBAO_STATUS_PATH: DOUBAO_STATUS_PATH,
  DOUBAO_LOGIN_PATH: DOUBAO_LOGIN_PATH,
  DOUBAO_CHECKIN_PATH: DOUBAO_CHECKIN_PATH,
  doubaoRoute: doubaoRoute,
  doubaoStatus: doubaoStatus,
  doubaoCredits: doubaoCredits,
  doubaoCheckinStatus: doubaoCheckinStatus,
  doubaoClaimCheckin: doubaoClaimCheckin,
  doubaoFetch: doubaoFetch,
  doubaoSession: doubaoSession,
  doubaoOpenLogin: doubaoOpenLogin,
  doubaoCloseBrowser: doubaoCloseBrowser,
  doubaoModels: doubaoModels,
  applyDoubaoModelLockStates: applyDoubaoModelLockStates,
  invalidateDoubaoSession: invalidateDoubaoSession,
  setExternalHidden: setExternalHidden,
  setPickerHidden: setPickerHidden,
  applyDoubaoRoutes: applyDoubaoRoutes,
  modelOf: modelOf,
  resolveDoubaoEffort: resolveDoubaoEffort,
  parseDoubaoQuota: parseDoubaoQuota,
  parseDoubaoCheckin: parseDoubaoCheckin,
  promptOf: promptOf,
  buildRequestBody: buildRequestBody,
  buildQuery: buildQuery,
};
