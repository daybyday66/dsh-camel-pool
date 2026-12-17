#!/usr/bin/env node
// 用渠道 POST 的返回形状验证手动、自动签到与一键汇总。只调用归一化函数，不发请求。
import assert from "node:assert/strict";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();
const { normalizeChannel, normalizeClaim, summarizeClaims } = await import("../lib/panel.js");
const results = [];
const channels = [
  ["dumate", "DuMate", { credited: 20 }, "触发登录奖励失败"],
  // 小浣熊当前可领时提示手动验证；claimed 仅模拟渠道确认成功后的契约。
  ["xiaohuanxiong", "小浣熊", {}, "未能读取小浣熊每日积分领取状态"],
  ["codearts", "CodeArts", { amount: 100 }, "签到请求失败"],
];
for (const [kind, displayName, reward, failure] of channels) {
  const base = { id: kind, displayName };
  const channel = { ...base, kind };
  const cases = [
    [{ state: "claimed", ...reward, message: "领取成功" }, { state: "claimed", note: "领取成功" }],
    [{ state: "already-claimed", message: "今日已领取" }, { state: "done" }],
    [{ state: "failed", message: failure }, { state: "failed", note: failure }],
  ];
  if (kind === "dumate") cases.push([{ state: "done", message: "已刷新登录奖励状态" }, { state: "done" }]);
  if (kind === "xiaohuanxiong") {
    cases.push([{ state: "manual-required", message: "需手动验证" }, { state: "manual", note: "需手动验证" }]);
  }
  for (const [claim, expected] of cases) {
    // CodeArts 旧响应只有 claim，新的同时提供顶层字段。
    const responses = kind === "codearts" ? [{ ...claim, claim }, { claim }] : [claim];
    for (const payload of responses) {
      const result = normalizeClaim(channel, payload);
      assert.deepEqual(result, { ...base, ...expected }, kind + " " + claim.state);
      const auto = normalizeChannel(channel, { status: "signed-in" }, { claim: payload });
      assert.equal(auto.checkin.state, expected.state, kind + " auto " + claim.state);
      if (expected.state === "failed") assert.equal(auto.checkin.note, failure);
      if (payload === responses[0]) results.push(result);
    }
  }
  assert.equal(normalizeClaim(channel, null).state, "failed");
  assert.equal(normalizeClaim(channel, undefined, Error("offline")).note, "offline");
  assert.equal(normalizeClaim(channel, { state: "failed", claim: { state: "claimed" } }).state, "failed");
  console.log("[claims] " + displayName + " OK");
}
assert.deepEqual(summarizeClaims(results), {
  total: 11, claimed: 3, done: 4, failed: 3, manual: 1, unsupported: 0, unavailable: 0,
});
console.log("[claims] 手动、自动与一键汇总通过");
