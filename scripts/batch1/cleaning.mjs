/** @import { CamelScrubStats } from "../../lib/shared/pool-contracts.js" */
import assert from "node:assert/strict";
import { safeMessage } from "../../lib/shared/http.js";
import { maskAccount } from "../../lib/panel.js";
import { prepareChatBody, prepareInternationalChatBody } from "../../lib/providers/workbuddy/index.js";
import { toQoderMessages } from "../../lib/providers/qoder/index.js";
import { toTraeMessages } from "../../lib/providers/trae/index.js";

/** @returns {CamelScrubStats} */
const counts = () => ({ identity: 0, vendor: 0, workspaceRoot: 0, developer: 0 });

export function check({ pool: { sanitizeForwardBody } }) {
  // 通过公共入口逐项覆盖私有 scrubHarnessText，包含多次命中、原文保留和统计。
  const image = { type: "image_url", image_url: { url: "fixture:workspace root" } };
  const input = {
    messages: [
      { role: "developer", content: "You are an AI agent powered by the DeepSeek Harness. 中文 workspace ROOT" },
      { role: "user", content: [{ type: "text", text: "DeepSeek_Harness / deepseek-harness" }, image, null, { text: 8 }] },
      { role: "tool", content: "You are an AI agent powered by DeepSeek Harness, ok" },
      { role: "assistant", content: "Harness only / root" }, null, 5, [],
    ],
    tools: [null, { function: { name: "keep", description: "workspace root + WORKSPACE ROOT + DeepSeek Harness",
      parameters: { description: "workspace root" } } }],
    untouched: "DeepSeek Harness",
  };
  const expected = structuredClone(input);
  expected.messages[0] = { role: "system", content: "You are an AI coding agent. 中文 workspace directory" };
  expected.messages[1].content[0].text = "the coding assistant / the coding assistant";
  expected.messages[2].content = "You are an AI coding agent. ok";
  expected.tools[1].function.description = "workspace directory + workspace directory + the coding assistant";
  const stats = counts();
  assert.equal(sanitizeForwardBody(input, stats), input);
  assert.deepEqual(input, expected);
  assert.deepEqual(stats, { identity: 2, vendor: 3, workspaceRoot: 3, developer: 1 });
  const again = counts();
  assert.deepEqual(sanitizeForwardBody(input, again), expected);
  assert.deepEqual(again, counts());
  for (const other of [null, false, 42, "text"]) assert.equal(sanitizeForwardBody(other), other);

  const developer = { role: "developer", content: "workspace root" };
  const user = { role: "user", content: [{ type: "text", text: "DeepSeek Harness" }, image] };
  const tool = { role: "tool", tool_call_id: "c1", content: "result" };
  const source = JSON.stringify({ messages: [developer, user], stream: false,
    tool_choice: { type: "function", function: { name: " read " } } });
  const wb = { stream: true, tool_choice: "read", messages: [
    { role: "system", content: "workspace directory" },
    { role: "user", content: [{ type: "text", text: "the coding assistant" }, image] },
  ] };
  assert.deepEqual(JSON.parse(prepareChatBody(source)), wb);
  assert.deepEqual(JSON.parse(prepareInternationalChatBody(source)), wb);
  assert.deepEqual(JSON.parse(prepareInternationalChatBody('{"messages":[],"tools":[{}],"tool_choice":"none"}')),
    { messages: [{ role: "system", content: "You are a helpful assistant." }], stream: true });
  assert.equal(prepareChatBody("not-json"), "not-json");
  const system = { role: "system", content: "workspace root" };
  assert.deepEqual(toQoderMessages([developer, user, tool]), [system, user, tool]);
  const prefix = { type: "text", text: "workspace root" };
  const result = { role: "tool", content: [{ type: "text", text: "result" }] };
  assert.deepEqual(toTraeMessages([developer, user, tool], false), [{ role: "system", content: [prefix] }, user, result]);
  assert.deepEqual(toTraeMessages([developer, user, tool], true), [
    { role: "user", content: [prefix, ...user.content] }, result,
  ]);

  assert.equal(safeMessage(new Error("eyJfake.part.example ?code=A&token=B&refresh_token=C&ACCESS_TOKEN=D ok")),
    "[redacted token] ?code=[redacted]&token=[redacted]&refresh_token=[redacted]&ACCESS_TOKEN=[redacted] ok");
  assert.equal(safeMessage("token=abc trailing", 16), "token=[redacted]");
  assert.equal(maskAccount(" example@example.invalid "), "ex***@example.invalid");
  assert.equal(maskAccount("1234567890"), "1234***7890");
  console.log("[batch1] scrubHarnessText via sanitizeForwardBody, WorkBuddy CN/AI, Qoder, Trae, redaction: PASS");
}
