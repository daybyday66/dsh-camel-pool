#!/usr/bin/env node
/**
 * Trae 推理设备头回归：离线本地回环网关，不读凭据、不访问真实上游。
 * 推理 X-Device-Id 是按槽位 userId 派生的 15 位十进制标识，不是绑定密钥对的
 * OAuth 注册设备号；也不能因为 userId 缺失偷偷退回注册设备号。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();
const { createTraeClient, traeInferenceDeviceId } = await import("../lib/providers/trae/index.js");

// 固定输入、固定输出：同一账号跨进程稳定；不同账号互不复用；前导零仍为合法 15 位。
assert.equal(traeInferenceDeviceId("fixture-user-0"), "723985728491568");
assert.equal(traeInferenceDeviceId(" fixture-user-0 "), "723985728491568");
assert.equal(traeInferenceDeviceId("fixture-user-1"), "454823777882360");
assert.equal(traeInferenceDeviceId("fixture-user-2"), "106299637099404");
assert.notEqual(traeInferenceDeviceId("fixture-user-0"), traeInferenceDeviceId("fixture-user-1"));
for (const input of ["fixture-user-0", "fixture-user-1", "fixture-user-2"]) {
  assert.match(traeInferenceDeviceId(input), /^[1-9]\d{14}$/);
}
assert.equal(traeInferenceDeviceId(123), traeInferenceDeviceId("123"));
for (const empty of ["", "   ", undefined, null]) assert.equal(traeInferenceDeviceId(empty), undefined);
console.log("[trae-inference] stable 15-digit per-user id, leading-zero normalization and missing userId: PASS");

const requests = [];
const gateway = createServer((req, res) => {
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    requests.push({ method: req.method, url: req.url, headers: { ...req.headers }, body: raw });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    // 全部用假 token；真实上游此刻不参与本测试。
    res.end([
      'event: progress_notice\ndata: {"message":"fixture"}\n\n',
      'event: metadata\ndata: {"request_id":"fixture-request"}\n\n',
      'event: output\ndata: {"response":"O","reasoning_content":"check "}\n\n',
      'event: output\ndata: {"response":"K","reasoning_content":""}\n\n',
      'event: token_usage\ndata: {"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}\n\n',
      'event: done\ndata: {"finish_reason":"stop"}\n\n',
    ].join(""));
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
  function: "solo_agent",
  messages: [{ role: "user", content: [{ type: "text", text: "Say OK" }] }],
  maxTokens: 8,
};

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
  const lines = raw.split("\n").filter((line) => line.startsWith("data: ")).map((line) => line.slice(6));
  assert.equal(lines.at(-1), "[DONE]", "SSE must end with the OpenAI done marker");
  assert.ok(raw.endsWith("data: [DONE]\n\n"), "done marker must terminate an SSE event");
  const chunks = lines.slice(0, -1).map((line) => JSON.parse(line));
  assert.ok(chunks.length > 0 && chunks.every((chunk) => chunk.object === "chat.completion.chunk" && chunk.id.startsWith("chatcmpl-trae-")));
  let content = "", reasoning = "", finish = null, usage;
  for (const chunk of chunks) {
    const choice = chunk.choices[0];
    if (typeof choice.delta.content === "string") content += choice.delta.content;
    if (typeof choice.delta.reasoning_content === "string") reasoning += choice.delta.reasoning_content;
    if (choice.finish_reason !== null) finish = choice.finish_reason;
    if (chunk.usage) usage = chunk.usage;
  }
  assert.equal(content, "OK");
  assert.equal(reasoning, "check ");
  assert.equal(finish, "stop");
  assert.deepEqual(usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
}

try {
  const client = createTraeClient({ logger: { warn() {}, info() {}, error() {} } });
  const credential = structuredClone(fixtureCredential);
  const snapshot = structuredClone(credential);
  await readOpenAiStream(await client.chatStream(credential, body, AbortSignal.timeout(5000)));
  assert.deepEqual(credential, snapshot, "building the inference header must not change auth identity or key material");

  let call = requests.at(-1);
  assert.equal(call.method, "POST");
  assert.equal(call.url, "/api/agent/v3/llm_utils_chat");
  assert.equal(call.headers["x-device-id"], traeInferenceDeviceId(snapshot.userId));
  assert.notEqual(call.headers["x-device-id"], authDeviceId);
  assert.notEqual(call.headers["x-device-id"], snapshot.device.deviceId);
  assert.equal(call.headers.authorization, "Cloud-IDE-JWT fixture-token-0");
  assert.equal(call.headers["x-ide-token"], "fixture-token-0");
  assert.equal(call.headers["x-app-id"], "fixture-app-id");
  const payload = JSON.parse(call.body);
  assert.equal(payload.app_id, "fixture-app-id");
  assert.equal(payload.app_version_code, 1269683551234);
  assert.equal(payload.function, "solo_agent");
  assert.equal(payload.model_name, "fixture-model");
  assert.equal(payload.max_tokens, 8);
  assert.equal(payload.stream, true);
  assert.deepEqual(payload.messages, body.messages);

  // 另一个账号只换自己的标识；缺 userId 时留空，不用认证设备号兜底。
  await readOpenAiStream(await client.chatStream({ ...fixtureCredential, userId: "fixture-user-1", token: "fixture-token-1" }, body, AbortSignal.timeout(5000)));
  assert.equal(requests.at(-1).headers["x-device-id"], traeInferenceDeviceId("fixture-user-1"));
  await readOpenAiStream(await client.chatStream({ ...fixtureCredential, userId: "", token: "fixture-token-2" }, body, AbortSignal.timeout(5000)));
  assert.equal(requests.at(-1).headers["x-device-id"], undefined);
  assert.equal(requests.at(-1).headers.authorization, "Cloud-IDE-JWT fixture-token-2");
  assert.equal(requests.length, 3);
  console.log("[trae-inference] real client headers, auth isolation, payload and translated SSE: PASS");
} finally {
  gateway.closeAllConnections();
  gateway.close();
}
