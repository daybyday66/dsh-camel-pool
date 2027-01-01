#!/usr/bin/env node
import assert from "node:assert/strict";
import { workBuddyCapResetAt, workBuddyStreamError } from "../lib/providers/workbuddy/model-cap.js";

const now = Date.parse("2026-12-31T23:45:00+08:00");
const midnight = Date.parse("2027-01-01T00:00:00+08:00");
const reset = Date.parse("2027-01-01T08:30:15+08:00");
const message = "免费额度已用尽，2027-01-01 08:30:15 (UTC+8) 恢复";
const cap = { code: 6004, message };
let checks = 0;
function check(input, expected, time = now) {
  assert.equal(workBuddyCapResetAt(input, time), expected, JSON.stringify(input));
  checks++;
}

check(cap, reset);
check(JSON.stringify({ code: "6004", msg: message }), reset);
check({ bizCode: 6004, details: "2027-01-01T08:30:15" }, reset);
check({ terminal: { bizCode: 6004, details: message } }, reset);
check({ error: { terminal: { bizCode: 6004 }, message } }, reset);
check({ data: { error: cap } }, reset);
check(`data: ${JSON.stringify({ error: cap })}\r\n\r\n`, reset);
check({ error: { code: "6004" }, message }, reset);
check('event: error\r\ndata: {"error":{"code":6004}}\r\n\r\n', midnight);
check('data: {"code":6004}\n\ndata: {"choices":[]}', undefined);
check({ code: 6004, details: "2026-12-01 01:02:03", message }, reset);
check({ code: 6004, details: "2027-02-30 01:00:00" }, midnight);
check({ code: 6004, message: "2026-12-31 23:45:00" }, midnight);
check({ code: 6004 }, midnight);
check({ error: { bizCode: "6004" } }, midnight + 86400_000, midnight);

for (const bad of [
  undefined, null, true, 6004, [cap], "", "data: [DONE]", "HTTP 429 code=6004",
  '{"code":6004', { code: "60040" }, { code: [6004] }, { code: 14018, message },
  { code: 429, message: JSON.stringify(cap) }, { code: 0, data: cap },
  { role: "user", content: JSON.stringify(cap), error: cap },
  { messages: [{ role: "user", content: JSON.stringify(cap) }] },
  { choices: [{ delta: { content: JSON.stringify(cap) } }] },
  { choices: [{ message: { error: cap } }], code: 6004 },
  { error: { code: 500, details: JSON.stringify(cap) } },
  { error: "reported code 6004" }, { tool_calls: [{ arguments: cap }] },
]) check(bad, undefined);
for (const [frame, expected] of [
  ['data: {"code":500,"msg":"busy"}', "upstream"],
  [{ bizCode: "12153", message: "expired" }, "auth"],
  [{ code: 14018 }, "quota"],
  [{ error: { type: "invalid_request_error" } }, "invalid"],
  [{ error: { type: "invalid_request_error", code: "context_length_exceeded" } }, "context_overflow"],
  [{ code: 200, message: "OK" }, undefined],
  [{ code: 0, msg: "OK" }, undefined],
  [{ choices: [{ delta: { content: '{"code":500,"msg":"busy"}' } }] }, undefined],
  [{ error: { type: "content_filter" } }, undefined],
]) {
  assert.equal(workBuddyStreamError(frame)?.kind, expected);
  checks++;
}
console.log(`[wb-cap] ${checks} checks passed`);
