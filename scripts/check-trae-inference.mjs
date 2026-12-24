#!/usr/bin/env node
/**
 * Trae v5 推理客户端回归：离线本地回环网关，不读凭据、不访问真实上游。
 *
 * 2026-12-23：旧 `/api/agent/v3/llm_utils_chat` 两账号一律 4011，上游客户端已切到
 * 原生 `/api/agent/v5/generate`。本脚本锁定 v5 契约：
 *   · 请求头：派生 15 位 X-Device-Id（不是 OAuth 注册设备号）、三处令牌头、v5 IDE 版本头；
 *   · 请求体：turn / input.user_message / run_context.agent（无 function 字段）、
 *     system → raw_rules、多轮历史内联 transcript、工具 → capabilities（mcp_codex_ 前缀）；
 *   · 响应：reasoning_delta / output_text_delta / tool_call_delta / token_usage /
 *     request_completion 翻成 OpenAI SSE（内容、思考、工具名还原、参数合并、usage）。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();
const { createTraeClient, createSseReader, traeInferenceDeviceId, resolveTraeV5AgentType, parseTraeV5Usage, normalizeTraeV5Args, buildTraeV5Request } = await import("../lib/providers/trae/index.js");

// —— 纯函数：派生设备号 / agent_type / usage / 参数合并 ————————————————
assert.equal(traeInferenceDeviceId("fixture-user-0"), "723985728491568");
assert.equal(traeInferenceDeviceId(" fixture-user-0 "), "723985728491568");
assert.equal(traeInferenceDeviceId("fixture-user-1"), "454823777882360");
assert.equal(traeInferenceDeviceId("fixture-user-2"), "106299637099404");
assert.notEqual(traeInferenceDeviceId("fixture-user-0"), traeInferenceDeviceId("fixture-user-1"));
for (const input of ["fixture-user-0", "fixture-user-1", "fixture-user-2"]) assert.match(traeInferenceDeviceId(input), /^[1-9]\d{14}$/);
for (const empty of ["", "   ", undefined, null]) assert.equal(traeInferenceDeviceId(empty), undefined);
assert.equal(resolveTraeV5AgentType("deepseek-v4.1-flash"), "solo_agent_lite");
assert.equal(resolveTraeV5AgentType("Doubao-Seed-2.1-Pro"), "solo_agent_lite");
assert.equal(resolveTraeV5AgentType("minimax-m2.7"), "solo_coder");
assert.equal(resolveTraeV5AgentType("qwen-3.6-plus"), "solo_coder");
assert.equal(resolveTraeV5AgentType("qwen3.8-flash"), "solo_agent_remote");
assert.equal(resolveTraeV5AgentType("Kuka-T"), "solo_agent_remote");
assert.equal(resolveTraeV5AgentType(""), "solo_agent_lite");
assert.deepEqual(parseTraeV5Usage({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }), { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 });
assert.deepEqual(parseTraeV5Usage({ prompt_tokens: "10", completion_tokens: 4, cache_read_input_tokens: 6, reasoning_tokens: 3 }), { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, prompt_tokens_details: { cached_tokens: 6 }, completion_tokens_details: { reasoning_tokens: 3 } });
assert.deepEqual(parseTraeV5Usage({ prompt_tokens_details: { cached_tokens: 2 }, completion_tokens_details: { reasoning_tokens: 1 } }), { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, prompt_tokens_details: { cached_tokens: 2 }, completion_tokens_details: { reasoning_tokens: 1 } });
assert.equal(normalizeTraeV5Args(""), "{}");
assert.equal(normalizeTraeV5Args('{"path":"a.txt","n":1}'), '{"path":"a.txt","n":1}');
assert.equal(normalizeTraeV5Args('{"cmd":"cd C:\\\\de"}{"cmd":"anc"}{"tty":true}'), '{"cmd":"cd C:\\\\deanc","tty":true}');
assert.equal(normalizeTraeV5Args('{"a":"x"},{"a":"y"}'), '{"a":"x"},{"a":"y"}');
console.log("[trae-v5] pure helpers (device id, agent type, usage, args merge): PASS");

// —— 契约断言：fresh 请求体形状 ————————————————————————
{
  const { payload, fullToOrig } = buildTraeV5Request({ token: "t", userId: "u" }, {
    model: "deepseek-v4.1-flash",
    messages: [
      { role: "system", content: "Be terse." },
      { role: "developer", content: "No markdown." },
      { role: "user", content: [{ type: "text", text: "Say OK" }] },
    ],
    effort: "high",
    maxMode: true,
    tools: [{ type: "function", function: { name: "fs.read-file", description: "read", parameters: { type: "object", properties: { p: { type: "string" } } } } }],
  });
  assert.deepEqual(Object.keys(payload).sort(), ["history_id_list", "input", "run_context", "turn"].sort());
  assert.deepEqual(payload.history_id_list, []);
  assert.match(payload.turn.conversation_id, /^[0-9a-f]{24}$/);
  assert.equal(payload.turn.session_id, payload.turn.conversation_id);
  assert.match(payload.turn.user_message_id, /^[0-9a-f-]{36}$/);
  assert.match(payload.turn.agent_run_id, /^[0-9a-f-]{36}$/);
  assert.equal(payload.input.user_message.messages.length, 1);
  assert.deepEqual(payload.input.user_message.messages[0], { type: "text", text_content: "Say OK" });
  assert.deepEqual(payload.run_context.agent, {
    agent_type: "solo_agent_lite", config_name: "deepseek-v4.1-flash", model_name: "deepseek-v4.1-flash",
    mode_type: 2, reasoning_effort: "high", reasoning_effort_level: "high",
  });
  assert.equal(payload.run_context.base_render_context.raw_rules.length, 1);
  assert.equal(payload.run_context.base_render_context.raw_rules[0].content, "Be terse.\n\nNo markdown.");
  const caps = payload.run_context.capabilities;
  assert.deepEqual(caps.available_tool_list, ["mcp_codex_fs_read_file"]);
  assert.deepEqual(caps.mcp_tool_names, { codex: ["fs_read_file"] });
  assert.equal(caps.mcp_tools[0].server_name, "codex");
  assert.equal(caps.mcp_tools[0].defer_loading, false);
  const def = caps.mcp_tools[0].tools[0];
  assert.equal(def.full_label, "mcp_codex_fs_read_file");
  assert.equal(def.input_schema, '{"type":"object","properties":{"p":{"type":"string"}}}');
  assert.equal(fullToOrig.get("mcp_codex_fs_read_file"), "fs.read-file");
  assert.equal(fullToOrig.get("fs_read_file"), "fs.read-file");
}
{
  // 多轮工具往返内联 + 长工具名哈希 + 冲突序号 + effort 归一
  const long = "mcp__server__" + "x".repeat(60);
  const { payload, fullToOrig, origToFull } = buildTraeV5Request({ token: "t", userId: "u" }, {
    model: "minimax-m2.7",
    effort: "xhigh",
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "do it" },
      { role: "assistant", content: [{ type: "text", text: "calling" }], tool_calls: [{ id: "call_1", type: "function", function: { name: "fs.read-file", arguments: '{"p":"a"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "file body" },
    ],
    tools: [
      { type: "function", function: { name: "fs.read-file", parameters: "{\"type\":\"object\"}" } },
      { type: "function", function: { name: "fs_read_file", parameters: {} } },
      { type: "function", function: { name: long, parameters: "{not json" } },
      { type: "function", function: { name: "bad!!name", parameters: { type: "object" } } },
      { type: "function", function: { name: "___", parameters: { type: "object" } } },
    ],
  });
  assert.equal(payload.run_context.agent.agent_type, "solo_coder");
  assert.equal(payload.run_context.agent.reasoning_effort, "extra_high");
  assert.equal(payload.input.user_message.messages[0].text_content, "## Conversation Transcript\n\nUser: do it\n\nAssistant: calling\n\nAssistant [tool_call fs.read-file(call_1)]: {\"p\":\"a\"}\n\nTool(call_1): file body\n\nContinue directly from the latest tool outputs above. Do NOT re-read files already shown in the transcript unless they changed.");
  const names = payload.run_context.capabilities.mcp_tools[0].tools.map((t) => t.name);
  assert.equal(names[0], "fs_read_file");
  assert.equal(names[1], "fs_read_file_2");
  assert.match(names[2], /^mcp__server__x{25,}_[0-9a-f]{6}$/);
  assert.equal(names[3], "bad_name");
  assert.equal(names[4], "tool");
  const last = payload.run_context.capabilities.mcp_tools[0].tools[2];
  assert.equal(last.description, "");
  assert.equal(last.input_schema, '{"type":"object","properties":{}}');
  assert.equal(origToFull.get(long), `mcp_codex_${names[2]}`);
  assert.equal(fullToOrig.get(`mcp_codex_${names[2]}`), long);
  assert.equal(origToFull.get("bad!!name"), "mcp_codex_bad_name");
  assert.equal(fullToOrig.get("bad_name"), "bad!!name");
  assert.equal(fullToOrig.get("fs_read_file"), "fs.read-file");
  assert.equal(fullToOrig.get("fs_read_file_2"), "fs_read_file");
}
{
  // effort none / max_tokens 不落进 v5 体 / 单轮 user 不套 transcript
  const { payload } = buildTraeV5Request({}, { model: "glm-5.3", messages: [{ role: "user", content: "hi" }], effort: "none", maxTokens: 128 });
  assert.deepEqual(payload.run_context.agent, { agent_type: "solo_agent_lite", config_name: "glm-5.3", model_name: "glm-5.3", reasoning_effort: "none", reasoning_effort_level: "none", thinking_type: "disabled" });
  assert.equal(payload.input.user_message.messages[0].text_content, "hi");
  assert.equal(payload.max_tokens, undefined);
  assert.equal(payload.run_context.capabilities, undefined);
  assert.equal(payload.run_context.base_render_context, undefined);
}
console.log("[trae-v5] request body contract (turn/agent/raw_rules/transcript/capabilities): PASS");

// —— 契约断言：超长历史本地压缩（4026 防线）————————————
{
  // 未超预算：原样拼接，不出现压缩标记
  const { payload: small } = buildTraeV5Request({}, {
    model: "m",
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ],
  });
  const smallText = small.input.user_message.messages[0].text_content;
  assert.equal(smallText, "## Conversation Transcript\n\nUser: a\n\nAssistant: b\n\nUser: c\n\nRespond to the latest user message above.");
}
{
  // 默认 120k 预算：保留首条 user 与最近尾部，中段丢弃；总长不超预算
  const big = [{ role: "user", content: "HEAD-TASK " + "h".repeat(3_000) }];
  for (let i = 0; i < 60; i += 1) {
    big.push({ role: "assistant", content: `step ${i}`, tool_calls: [{ id: `c${i}`, type: "function", function: { name: "shell", arguments: "{}" } }] });
    big.push({ role: "tool", tool_call_id: `c${i}`, content: `R${i} ` + "x".repeat(20_000) });
  }
  big.push({ role: "user", content: "FINAL-INSTRUCTION" });
  const { payload } = buildTraeV5Request({}, { model: "m", messages: big });
  const text = payload.input.user_message.messages[0].text_content;
  assert.ok(text.length <= 120_200, `transcript must respect the 120k budget, got ${text.length}`);
  assert.ok(text.length > 100_000, `budget should be used, got ${text.length}`);
  assert.ok(text.startsWith("## Conversation Transcript\n\nUser: HEAD-TASK"), "first user turn pinned at head");
  assert.ok(text.includes("...(earlier history compacted)..."), "compaction marker present");
  assert.ok(text.includes("FINAL-INSTRUCTION"), "latest user turn kept");
  assert.ok(text.endsWith("Respond to the latest user message above."), "user-tail hint unchanged when compacted");
}
{
  // env 下调预算 + 单轮超长 user 消息中段截断（保留开头与结尾）
  process.env.DSH_TRAE_TRANSCRIPT_MAX_CHARS = "5000";
  try {
    const single = buildTraeV5Request({}, {
      model: "m",
      messages: [{ role: "user", content: "A".repeat(4_000) + "B".repeat(4_000) }],
    });
    const clipped = single.payload.input.user_message.messages[0].text_content;
    assert.ok(clipped.length <= 5_000, `single user text clipped to budget, got ${clipped.length}`);
    assert.ok(clipped.includes("...(middle truncated)..."));
    assert.ok(clipped.startsWith("AAAA") && clipped.endsWith("BBBB"));

    const turns = [];
    for (let i = 0; i < 10; i += 1) {
      turns.push({ role: "user", content: `u${i} ` + "y".repeat(1_500) });
      turns.push({ role: "assistant", content: `a${i} ` + "z".repeat(1_500) });
    }
    const compacted = buildTraeV5Request({}, { model: "m", messages: turns });
    const budgeted = compacted.payload.input.user_message.messages[0].text_content;
    assert.ok(budgeted.length <= 5_400, `env budget applied, got ${budgeted.length}`);
    assert.ok(budgeted.includes("...(earlier history compacted)..."));
    assert.ok(budgeted.includes("a9 "), "tail assistant turn kept");
  } finally {
    delete process.env.DSH_TRAE_TRANSCRIPT_MAX_CHARS;
  }
}
{
  // 尾部是工具结果：未压缩说「别重读」，压缩后必须改口（否则缺信息又不让补）
  const toolTurns = (pad) => [
    { role: "user", content: "fix the bug" },
    { role: "assistant", content: "reading", tool_calls: [{ id: "c0", type: "function", function: { name: "shell", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c0", content: "short output" },
    ...Array.from({ length: 8 }, (_, i) => ([
      { role: "assistant", content: `step ${i}`, tool_calls: [{ id: `d${i}`, type: "function", function: { name: "shell", arguments: "{}" } }] },
      { role: "tool", tool_call_id: `d${i}`, content: `${pad(i)}` },
    ])).flat(),
  ];
  const plain = buildTraeV5Request({}, { model: "m", messages: toolTurns((i) => `R${i}`) });
  const plainText = plain.payload.input.user_message.messages[0].text_content;
  assert.ok(plainText.endsWith("Do NOT re-read files already shown in the transcript unless they changed."), "uncompacted tool tail keeps the original hint");
  assert.ok(!plainText.includes("...(earlier history compacted)..."));

  process.env.DSH_TRAE_TRANSCRIPT_MAX_CHARS = "6000";
  try {
    const squeezed = buildTraeV5Request({}, { model: "m", messages: toolTurns((i) => `R${i} ` + "k".repeat(1_500)) });
    const squeezedText = squeezed.payload.input.user_message.messages[0].text_content;
    assert.ok(squeezedText.includes("...(earlier history compacted)..."), "compaction happened");
    assert.ok(squeezedText.endsWith("re-read it instead of assuming it is known."), "compacted tool tail switches to the re-read hint");
    assert.ok(!squeezedText.includes("Do NOT re-read files already shown"), "no contradicting hint after compaction");
    assert.ok(squeezedText.includes("Tool(d7): R7"), "latest tool output intact");
  } finally {
    delete process.env.DSH_TRAE_TRANSCRIPT_MAX_CHARS;
  }
}
console.log("[trae-v5] oversized transcript compaction (default budget, env override, head/tail keep): PASS");

// —— 回环网关：真实客户端 → 翻译器 ————————————————————————
const requests = [];
let nextScript = null;
const gateway = createServer((req, res) => {
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body: raw });
    const script = nextScript;
    nextScript = null;
    if (script.status !== undefined) { res.writeHead(script.status, { "Content-Type": "application/json", ...(script.headers ?? {}) }); res.end(script.raw ?? ""); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // 用字符串分片模拟真实 TCP 切分：事件被切断也要能解析
    const full = script.sse;
    let i = 0;
    const step = script.chunk ?? 7;
    const pump = () => {
      if (i >= full.length) { res.end(); return; }
      res.write(full.slice(i, i + step));
      i += step;
      setTimeout(pump, 1);
    };
    pump();
  });
});
gateway.listen(0, "127.0.0.1");
await once(gateway, "listening");
const { port } = gateway.address();

const authDeviceId = "8765432109876543";
const fixtureCredential = {
  token: "fixture-token-0",
  userId: "fixture-user-0",
  deviceId: authDeviceId,
  device: { deviceId: authDeviceId, machineId: "fixture-machine", privateKeyPEM: "fixture-private-key", publicKeyPEM: "fixture-public-key" },
  gateway: `http://127.0.0.1:${port}/`,
  appId: "fixture-app-id",
  appVersion: "3.4.28",
  appVersionCode: 1238630385922,
  product: { id: "cn", appVersion: "3.4.33", functions: ["solo_agent"] },
};
const body = {
  model: "fixture-model",
  messages: [{ role: "user", content: "Say OK" }],
  maxTokens: 8,
};
const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

async function readOpenAiStream(result) {
  assert.equal(result.ok, true);
  const reader = result.response.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  raw += decoder.decode();
  assert.ok(raw.endsWith("data: [DONE]\n\n"), "done marker must terminate an SSE event");
  const lines = raw.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
  assert.equal(lines.at(-1), "[DONE]", "SSE must end with the OpenAI done marker");
  const chunks = lines.slice(0, -1).map((line) => JSON.parse(line));
  assert.ok(chunks.length > 0 && chunks.every((chunk) => chunk.object === "chat.completion.chunk" && chunk.id.startsWith("chatcmpl-trae-")));
  let content = "", reasoning = "", finish = null, usage;
  const toolCalls = [];
  for (const chunk of chunks) {
    const choice = chunk.choices[0];
    if (typeof choice.delta.content === "string") content += choice.delta.content;
    if (typeof choice.delta.reasoning_content === "string") reasoning += choice.delta.reasoning_content;
    if (Array.isArray(choice.delta.tool_calls)) toolCalls.push(...choice.delta.tool_calls);
    if (choice.finish_reason !== null) finish = choice.finish_reason;
    if (chunk.usage) usage = chunk.usage;
  }
  return { content, reasoning, finish, usage, toolCalls, chunks };
}

try {
  const client = createTraeClient({ logger: { warn() {}, info() {}, error() {} } });
  const credential = structuredClone(fixtureCredential);
  const snapshot = structuredClone(credential);

  // 场景 1：纯文本 + 思考 + usage；带 metadata/history 簿记事件、progress_notice 噪声
  nextScript = { chunk: 5, sse: [
    'event: progress_notice\ndata: {"message":"fixture"}\n\n',
    sse("metadata", { allowed_tool_names: [] }),
    sse("context_config", { context_id: "ctx-1" }),
    sse("reasoning_delta", { delta: "check " }),
    sse("output_text_delta", { delta: "O" }),
    sse("output_text_delta", { delta: "K" }),
    sse("token_usage", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }),
    sse("request_completion", { finish_reason: "stop" }),
  ].join("") };
  const text = await readOpenAiStream(await client.chatStream(credential, body, AbortSignal.timeout(8000)));
  assert.deepEqual(credential, snapshot, "building the inference header must not change auth identity or key material");
  assert.equal(text.content, "OK");
  assert.equal(text.reasoning, "check ");
  assert.equal(text.finish, "stop");
  assert.deepEqual(text.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
  const call = requests.at(-1);
  assert.equal(call.method, "POST");
  assert.equal(call.url, "/api/agent/v5/generate");
  assert.equal(call.headers["x-device-id"], traeInferenceDeviceId(snapshot.userId));
  assert.notEqual(call.headers["x-device-id"], authDeviceId);
  assert.notEqual(call.headers["x-device-id"], snapshot.device.deviceId);
  assert.equal(call.headers.authorization, "Cloud-IDE-JWT fixture-token-0");
  assert.equal(call.headers["x-ide-token"], "fixture-token-0");
  assert.equal(call.headers["x-cloudide-token"], "fixture-token-0");
  assert.equal(call.headers["x-app-id"], "fixture-app-id");
  assert.equal(call.headers["x-uid"], "fixture-user-0");
  assert.equal(call.headers["x-machine-id"], "fixture-machine");
  assert.equal(call.headers["x-ide-version"], "3.4.38");
  assert.equal(call.headers["x-ide-version-code"], "20261216");
  assert.equal(call.headers["x-harness"], "true");
  assert.equal(call.headers["request-traffic-type"], "prod");
  assert.match(call.headers["x-trae-request-id"], /^[0-9a-f-]{36}$/);
  const payload = JSON.parse(call.body);
  assert.equal(payload.app_id, undefined, "v5 has no v3 app_id field");
  assert.equal(payload.function, undefined, "v5 has no v3 function field");
  assert.equal(payload.run_context.agent.config_name, "fixture-model");
  assert.equal(payload.run_context.agent.agent_type, "solo_agent_lite");
  assert.equal(payload.turn.conversation_id, payload.turn.session_id);
  console.log("[trae-v5] real client headers, payload and translated text SSE: PASS");

  // 场景 2：工具调用分片 → OpenAI tool_calls（名字从 mcp_codex_ 还原，多对象增量合并）
  nextScript = { chunk: 3, sse: [
    sse("metadata", { allowed_tool_names: ["mcp_codex_fs_read_file"] }),
    sse("reasoning_delta", { delta: "need file" }),
    sse("tool_call_delta", { tool_call_id: "call_a", index: 0, tool_name: "mcp_codex_fs_read_file", arguments_delta: '{"path":"a.txt","re' }),
    sse("tool_call_delta", { tool_call_id: "call_a", index: 0, arguments_delta: 'ad":true}' }),
    sse("tool_call_delta", { tool_call_id: "call_b", index: 1, tool_name: "mcp_codex_fs_list", arguments_delta: '{"dir":"src"}' }),
    sse("tool_call_delta", { tool_call_id: "call_c", tool_name: "mcp_codex_shell", arguments_delta: '{"cmd":"cd"}{"cmd":" x"}{"tty":true}' }),
    sse("token_usage", { prompt_tokens: 20, completion_tokens: 9, total_tokens: 29 }),
    sse("request_completion", { finish_reason: "stop" }),
  ].join("") };
  const toolBody = {
    model: "fixture-model",
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "go" },
      { role: "assistant", content: "", tool_calls: [{ id: "call_prev", type: "function", function: { name: "fs.read-file", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call_prev", content: "done" },
    ],
    tools: [
      { type: "function", function: { name: "fs.read-file", parameters: { type: "object", properties: { path: { type: "string" }, read: { type: "boolean" } } } } },
      { type: "function", function: { name: "fs.list", parameters: { type: "object" } } },
      { type: "function", function: { name: "shell", parameters: { type: "object" } } },
    ],
  };
  const tools = await readOpenAiStream(await client.chatStream(credential, toolBody, AbortSignal.timeout(8000)));
  assert.equal(tools.content, "");
  assert.equal(tools.reasoning, "need file");
  assert.equal(tools.finish, "tool_calls");
  assert.equal(tools.toolCalls.length, 3);
  assert.deepEqual(tools.toolCalls.map((c) => c.id), ["call_a", "call_b", "call_c"]);
  assert.deepEqual(tools.toolCalls.map((c) => c.function.name), ["fs.read-file", "fs.list", "shell"]);
  assert.deepEqual(tools.toolCalls.map((c) => JSON.parse(c.function.arguments)), [
    { path: "a.txt", read: true },
    { dir: "src" },
    { cmd: "cd x", tty: true },
  ]);
  assert.deepEqual(tools.chunks.at(-1).usage, { prompt_tokens: 20, completion_tokens: 9, total_tokens: 29 });
  const toolPayload = JSON.parse(requests.at(-1).body);
  assert.equal(toolPayload.run_context.capabilities.mcp_tools[0].tools.length, 3);
  assert.match(toolPayload.input.user_message.messages[0].text_content, /^## Conversation Transcript\n\nUser: go\n\nAssistant \[tool_call fs\.read-file\(call_prev\)\]: \{\}\n\nTool\(call_prev\): done\n\nContinue directly/);
  console.log("[trae-v5] tool_call_delta → OpenAI tool_calls (name restore, arg merge, finish_reason): PASS");

  // 场景 3：错误映射
  nextScript = { sse: [sse("error", { code: 4011, message: "exceeded the rate limit" })].join("") };
  let err = await client.chatStream(credential, body, AbortSignal.timeout(8000));
  assert.equal(err.ok, false); assert.equal(err.status, 429); assert.equal(err.kind, "quota");
  nextScript = { sse: [sse("error", { code: 5100013, message: "context not found" })].join("") };
  err = await client.chatStream(credential, body, AbortSignal.timeout(8000));
  assert.equal(err.ok, false); assert.equal(err.status, 502); assert.equal(err.kind, "upstream");
  assert.match(err.message, /5100013: context not found/);
  nextScript = { status: 429, raw: "{}", headers: { "retry-after": "7" } };
  err = await client.chatStream(credential, body, AbortSignal.timeout(8000));
  assert.equal(err.ok, false); assert.equal(err.status, 429); assert.equal(err.kind, "quota"); assert.equal(err.retryAfterMs, 7000);
  nextScript = { status: 401, raw: '{"message":"bad token"}' };
  err = await client.chatStream(credential, body, AbortSignal.timeout(8000));
  assert.equal(err.ok, false); assert.equal(err.status, 401); assert.equal(err.kind, "auth");
  console.log("[trae-v5] error mapping (SSE error, HTTP 429/401): PASS");

  // 场景 4：缺 userId 不发 X-Device-Id 也不发 X-Uid；队列事件 → 503 capacity
  nextScript = { sse: [sse("output_text_delta", { delta: "x" }), sse("request_completion", { finish_reason: "stop" })].join("") };
  await readOpenAiStream(await client.chatStream({ ...fixtureCredential, userId: "", token: "fixture-token-9" }, body, AbortSignal.timeout(8000)));
  assert.equal(requests.at(-1).headers["x-device-id"], undefined);
  assert.equal(requests.at(-1).headers["x-uid"], undefined);
  assert.equal(requests.at(-1).headers.authorization, "Cloud-IDE-JWT fixture-token-9");
  nextScript = { sse: [sse("queue_begin", { queue_id: "q", position: 3 }), sse("output_text_delta", { delta: "late" })].join("") };
  err = await client.chatStream(credential, body, AbortSignal.timeout(8000));
  assert.equal(err.ok, false); assert.equal(err.status, 503); assert.equal(err.kind, "capacity");
  console.log("[trae-v5] missing userId isolation + queue capacity mapping: PASS");

  // 场景 5：中途 error 事件写进正文并保留 done；流截断兜底 stop
  nextScript = { sse: [sse("output_text_delta", { delta: "part" }), sse("error", { message: "content filtered" }), sse("request_completion", { finish_reason: "content_filter" })].join("") };
  const mid = await readOpenAiStream(await client.chatStream(credential, body, AbortSignal.timeout(8000)));
  assert.equal(mid.content, "part\n\n[Trae 错误] content filtered");
  assert.equal(mid.finish, "content_filter");
  nextScript = { sse: [sse("output_text_delta", { delta: "half" })].join("") };
  const trunc = await readOpenAiStream(await client.chatStream(credential, body, AbortSignal.timeout(8000)));
  assert.equal(trunc.content, "half");
  assert.equal(trunc.finish, "stop");
  console.log("[trae-v5] mid-stream error event + truncated stream fallback: PASS");

  // 场景 6：SseReader 残留收尾
  const parser = createSseReader();
  assert.deepEqual(parser.push(new TextEncoder().encode("event: a\ndata: 1")), []);
  assert.deepEqual(parser.end(), [{ event: "a", data: 1 }]);
  console.log("[trae-v5] SSE reader tail flush: PASS");
  console.log("[trae-v5] ALL PASS");
} finally {
  gateway.closeAllConnections();
  gateway.close();
}
