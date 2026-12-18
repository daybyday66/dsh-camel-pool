/**
 * 豆包工作真实端到端探测：调用真实 doubaoRoute.fetch，走 CDP 浏览器桥，
 * 从已登录页面发一条最小请求，校验 SSE 的 role/content/[DONE] 结构。
 * 只读探测，不改仓库/配置；凭据不出本机。
 */
import { installHostDepsStub } from "./_hostdeps-stub.mjs";
installHostDepsStub();

const { doubaoRoute } = await import("../lib/providers/doubao/index.js");
const route = doubaoRoute({ logger: console });
const models = route.models();
async function once(model, attempt) {
  const body = JSON.stringify({
    model: model.id,
    messages: [{ role: "user", content: "只回复四个字：豆包在线" }],
    stream: true,
  });
  console.log(`[e2e] attempt ${attempt} model:`, model.id, "chatUrl:", route.chatUrl());
  const resp = await route.fetch(route.chatUrl(), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + (await route.token()) },
    body,
  });
  console.log("[e2e] http status:", resp.status, "content-type:", resp.headers.get("content-type"));
  if (!resp.ok || !resp.body) {
    console.log("[e2e] body:", (await resp.text()).slice(0, 1000));
    return { ok: false, reason: "http" };
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "", text = "", roleSeen = false, done = false, chunks = 0, streamErr = null;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const { value, done: streamDone } = await reader.read();
    if (streamDone) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, i).trim();
      buf = buf.slice(i + 2);
      if (!frame.startsWith("data:")) continue;
      const data = frame.slice(5).trim();
      if (data === "[DONE]") { done = true; continue; }
      let evt;
      try { evt = JSON.parse(data); } catch { continue; }
      if (evt.error) { streamErr = evt.error; console.log("[e2e] stream error:", JSON.stringify(evt.error)); continue; }
      const delta = evt.choices?.[0]?.delta || {};
      if (delta.role) roleSeen = true;
      if (typeof delta.content === "string" && delta.content) { text += delta.content; chunks++; }
    }
  }
  console.log("[e2e] roleSeen:", roleSeen, "chunks:", chunks, "done:", done);
  console.log("[e2e] text:", text.slice(0, 200));
  const gotText = roleSeen && chunks > 0 && done && text.includes("豆包");
  // 即便限流，只要拿到结构化业务码也证明链路到达后端
  const reachedBackend = !!streamErr && /quota|auth|7100/.test(JSON.stringify(streamErr));
  return { ok: gotText, reachedBackend, text, streamErr };
}

let result = null;
for (let attempt = 1; attempt <= 4; attempt++) {
  const model = models[(attempt - 1) % models.length];
  result = await once(model, attempt);
  if (result.ok) break;
  if (attempt < 4) {
    console.log(`[e2e] 等待 25s 后重试（限流窗口）...`);
    await new Promise((r) => setTimeout(r, 25_000));
  }
}
console.log("[e2e] FINAL:", JSON.stringify({ gotText: !!result.ok, reachedBackend: !!result.reachedBackend, text: (result.text || "").slice(0, 80) }));
process.exit(result.ok ? 0 : result.reachedBackend ? 4 : 3);
