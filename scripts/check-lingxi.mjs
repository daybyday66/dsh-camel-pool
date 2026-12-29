#!/usr/bin/env node
// check-lingxi.mjs —— WPS 灵犀渠道单元测试
// 覆盖：模型目录归一与倍率解析、reasoning_effort 映射、智点余额/分包/到期计算、签到解析、跨渠道并池合并。
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mountOptionalRoute } from "../lib/providers/pool/auto-routes.js";
import { entryOf } from "../lib/core/route-table.js";
import {
  normalizeLingxiModelId,
  parsePlansCatalog,
  resolveLingxiEffort,
  formatLingxiCredits,
  parseLingxiCheckin,
  lingxiRoute,
  models as lingxiModels,
} from "../lib/providers/lingxi/index.js";
import { mergedModelGroups, registerPoolRoute } from "../lib/shared/pool.js";

// ── 1. 模型 ID 归一化 ───────────────────────────────────────────────────────
const idCases = [
  ["deepseek-v4.1-flash-1214", "deepseek-v4.1-flash"],
  ["deepseek-v4-pro-0813", "deepseek-v4-pro"],
  ["qwen3.8_flash", "qwen3.8-flash"],
  ["qwen4_max", "qwen4-max"],
  ["mimo-v2.6-pro", "mimo-v2.6-pro"],
  ["GLM-5.4", "glm-5.4"],
  ["GLM-5.3-Flash", "glm-5.3-flash"],
  ["GLM-5.3", "glm-5.3"],
  ["minimax_m4", "minimax-m4"],
  ["doubao_seed_2_1_pro_260628", "doubao-seed-2.1-pro"],
  ["kimi-k3", "kimi-k3"],
  ["kimi-k3.1-pro", "kimi-k3.1-pro"],
  ["hy4", "hy4std"],
  ["hy4-flash", "hy4flash"],
  ["deepseek-v4.1-flash-1299", "deepseek-v4.1-flash"],
];
for (const [upstream, expected] of idCases) {
  assert.equal(normalizeLingxiModelId(upstream), expected, `${upstream} -> ${expected}`);
}

// ── 2. parsePlansCatalog ───────────────────────────────────────────────────
const samplePlansDoc = {
  result: "ok",
  v7code: 0,
  data: {
    plans: [
      { key: "plan_pro", name: "Pro 模式" },
      { key: "plan_max", name: "Max 模式" },
    ],
    models: [
      { key: "deepseek-v4.1-flash-1214", name: "DeepSeek V4.1 Flash", multiplier: "～0.12x", max_context_tokens: 1048576, max_new_tokens: 393216, reasoning_efforts: ["low", "high", "max"] },
      { key: "deepseek-v4-pro-0813", name: "DeepSeek V4 Pro", multiplier: "0.40x", max_context_tokens: 1048576, max_new_tokens: 393216, reasoning_efforts: ["low", "high", "max"] },
      { key: "qwen3.8_flash", name: "Qwen3.8-Flash", multiplier: "～0.08x", max_context_tokens: 1048576, max_new_tokens: 131072, reasoning_efforts: ["low", "high", "max"] },
      { key: "qwen4_max", name: "Qwen4-Max", multiplier: "0.65x", max_context_tokens: 1000000, max_new_tokens: 262144, reasoning_efforts: ["low", "high", "max"] },
      { key: "mimo-v2.6-pro", name: "Xiaomi MiMo-V2.6 Pro", multiplier: "0.10x", max_context_tokens: 1048576, max_new_tokens: 131072 },
      { key: "GLM-5.4", name: "GLM-5.4", multiplier: "～0.75x", max_context_tokens: 1048576, max_new_tokens: 131072, reasoning_efforts: ["low", "high", "max"] },
      { key: "GLM-5.3-Flash", name: "GLM-5.3-Flash", multiplier: "~0.11x", max_context_tokens: 1048576, max_new_tokens: 131072, reasoning_efforts: ["low", "high", "max"] },
      { key: "GLM-5.3", name: "GLM-5.3", multiplier: "~0.75x", max_context_tokens: 1048576, max_new_tokens: 131072, reasoning_efforts: ["low", "high", "max"] },
      { key: "minimax_m4", name: "MiniMax-M4", multiplier: "～0.32x", max_context_tokens: 1000000, max_new_tokens: 262144, reasoning_efforts: ["low", "high", "max"] },
      { key: "doubao_seed_2_1_pro_260628", name: "Doubao-Seed-2.1 Pro", multiplier: "～0.50x", max_context_tokens: 262144, max_new_tokens: 262144, reasoning_efforts: ["low", "high", "max"] },
      { key: "kimi-k3", name: "Kimi-K3", multiplier: "1.60x", max_context_tokens: 1048576, max_new_tokens: 1048576, reasoning_efforts: ["low", "high", "max"] },
      { key: "kimi-k3.1-pro", name: "Kimi-K3.1 Pro", multiplier: "~1.10x", max_context_tokens: 1048576, max_new_tokens: 1048576, reasoning_efforts: ["low", "high", "max"] },
      { key: "hy4", name: "Hy4", multiplier: "0.40x", max_context_tokens: 1048576, max_new_tokens: 65536 },
      { key: "hy4-flash", name: "Hy4-Flash", multiplier: "0.04x", max_context_tokens: 1048576, max_new_tokens: 65536 },
    ],
  },
};
const parsedSpecs = parsePlansCatalog(samplePlansDoc);
assert.equal(parsedSpecs.length, 16, "14 builtin models + 2 modes");
assert.equal(parsedSpecs.find((s) => s.id === "deepseek-v4.1-flash")?.rate, 0.12);
assert.equal(parsedSpecs.find((s) => s.id === "glm-5.3-flash")?.rate, 0.11);
assert.equal(parsedSpecs.find((s) => s.id === "deepseek-v4-pro")?.rate, 0.4);
assert.equal(parsedSpecs.find((s) => s.id === "lingxi-max")?.isMode, true);
assert.equal(parsedSpecs.find((s) => s.id === "lingxi-pro")?.isMode, true);

// ── 3. models() & thinkingLevelMap / resolveLingxiEffort ───────────────────
const exportedModels = lingxiModels();
assert.equal(exportedModels.length, 16);
const glmFlash = exportedModels.find((m) => m.id === "glm-5.3-flash");
assert.ok(glmFlash);
assert.equal(glmFlash.reasoning, true);
assert.deepEqual(glmFlash.thinkingLevelMap, {
  off: null,
  minimal: null,
  low: "low",
  medium: "low",
  high: "high",
  xhigh: "max",
  max: "max",
});
const hy4Flash = exportedModels.find((m) => m.id === "hy4flash");
assert.ok(hy4Flash);
assert.equal(hy4Flash.reasoning, false);
assert.equal(hy4Flash.thinkingLevelMap, undefined);

const reasoningSpec = parsedSpecs.find((s) => s.id === "glm-5.3-flash");
assert.equal(resolveLingxiEffort("low", reasoningSpec), "low");
assert.equal(resolveLingxiEffort("medium", reasoningSpec), "low");
assert.equal(resolveLingxiEffort("high", reasoningSpec), "high");
assert.equal(resolveLingxiEffort("xhigh", reasoningSpec), "max");
assert.equal(resolveLingxiEffort("max", reasoningSpec), "max");
assert.equal(resolveLingxiEffort("off", reasoningSpec), undefined);
assert.equal(resolveLingxiEffort("minimal", reasoningSpec), undefined);
assert.equal(resolveLingxiEffort("high", parsedSpecs.find((s) => s.id === "hy4flash")), undefined);
assert.equal(resolveLingxiEffort("high", parsedSpecs.find((s) => s.id === "mimo-v2.6-pro")), undefined);
assert.equal(resolveLingxiEffort("high", parsedSpecs.find((s) => s.id === "lingxi-pro")), undefined);

// ── 4. formatLingxiCredits ─────────────────────────────────────────────────
const fixedNow = Date.parse("2026-12-22T10:00:00+08:00");
const creditDoc = {
  result: "ok",
  v7code: 0,
  data: {
    total_balance: 1161,
    total_contract: 0,
    bonus_summary: { total_value: 1200, total_consumed: 39 },
    purchased_summary: { total_value: 0, total_consumed: 0 },
    bonus_credits: [
      { balance: 61, value: 100, expire_time: "2027-01-15T04:25:29+08:00", sku_key: "ai_credits_grant" },
      { balance: 100, value: 100, expire_time: "2026-12-22T23:00:00+08:00", sku_key: "ai_credits_daily" },
      { balance: 0, value: 50, expire_time: "2026-12-22T18:00:00+08:00", sku_key: "ai_credits_empty" },
    ],
    purchased_credits: [
      { balance: 1000, value: 1000, expire_time: "2027-06-01T00:00:00+08:00", sku_key: "ai_credits_pack" },
    ],
  },
};
const formatted = formatLingxiCredits(creditDoc, { userId: "fixture-uid-1", now: fixedNow });
assert.equal(formatted.status, "ok");
assert.equal(formatted.credits.remain, 1161);
assert.equal(formatted.credits.total, 1200);
assert.equal(formatted.credits.accounts.length, 3, "zero-balance package filtered out");
assert.equal(formatted.credits.endTime, Date.parse("2026-12-22T23:00:00+08:00"));
assert.equal(formatted.credits.expiry, formatted.credits.endTime);
assert.equal(formatted.credits.expiring, 100);
assert.equal(formatted.credits.expiringAt, new Date("2026-12-22T23:00:00+08:00").toISOString());
assert.deepEqual(formatted.identity, { userId: "fixture-uid-1" });

const drift = formatLingxiCredits({ result: "ok", data: {} }, { now: fixedNow });
assert.equal(drift.creditsUnknown, true);
assert.equal(drift.error, "format drift");

// ── 5. parseLingxiCheckin ──────────────────────────────────────────────────
const claimedGrowth = parseLingxiCheckin({
  result: "ok",
  v7code: 0,
  data: {
    user_id: "fixture-uid-1",
    login_reward: [{ task_key: "daily_check_in", status: "claimed", reward_amount: 100 }],
  },
});
assert.equal(claimedGrowth.userId, "fixture-uid-1");
assert.equal(claimedGrowth.checkin.supported, true);
assert.equal(claimedGrowth.checkin.claimedToday, true);
assert.equal(claimedGrowth.checkin.checkedIn, true);
assert.equal(claimedGrowth.checkin.claimable, false);
assert.equal(claimedGrowth.checkin.reward, 100);

const claimableFallback = parseLingxiCheckin(
  { result: "ok", data: { user_id: "99", login_reward: [] } },
  { result: "ok", data: { tasks: [{ task_key: "daily_check_in", status: "claimable", reward_amount: 200 }] } },
);
assert.equal(claimableFallback.userId, "99");
assert.equal(claimableFallback.checkin.supported, true);
assert.equal(claimableFallback.checkin.claimable, true);
assert.equal(claimableFallback.checkin.reward, 200);

const unsupported = parseLingxiCheckin({ result: "ok", data: { login_reward: [] } }, { result: "ok", data: { tasks: [] } });
assert.equal(unsupported.checkin.supported, false);
assert.equal(unsupported.checkin.claimable, false);

// 5a. 真实返回形态：当天已领（period_key=YYYYMMDD, check_in_days[].date=YYYY-MM-DD）
const realClaimed = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      next_reset_at: "2026-12-23T00:00:00+08:00",
      login_reward: [
        {
          task_key: "daily_check_in",
          period_key: "20261222",
          claimed_at: "2026-12-22T01:05:08+08:00",
          reward_amount: 100,
          status: "claimed",
        },
      ],
    },
  },
  {
    result: "ok",
    data: {
      tasks: [
        {
          task_key: "daily_check_in",
          status: "claimed",
          reward_amount: 100,
          extra: {
            today_day: 1,
            today_reward: 100,
            check_in_days: [
              { day: 1, date: "2026-12-22", reward: 100, status: "claimed" },
              { day: 2, date: "2026-12-23", reward: 100, status: "locked" },
            ],
          },
        },
      ],
    },
  },
  fixedNow,
);
assert.equal(realClaimed.checkin.claimedToday, true);
assert.equal(realClaimed.checkin.claimable, false);
assert.equal(realClaimed.checkin.reward, 100);

// 5b. 跨天翻转：growth_plan 仍带昨日 period_key，today_day=2 未领
const rollover = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      next_reset_at: "2026-12-24T00:00:00+08:00",
      login_reward: [
        {
          task_key: "daily_check_in",
          period_key: "20261222",
          claimed_at: "2026-12-22T01:05:08+08:00",
          reward_amount: 100,
          status: "claimed",
        },
      ],
    },
  },
  {
    result: "ok",
    data: {
      tasks: [
        {
          task_key: "daily_check_in",
          status: "claimed",
          reward_amount: 100,
          extra: {
            today_day: 2,
            today_reward: 100,
            check_in_days: [
              { day: 1, date: "2026-12-22", reward: 100, status: "claimed" },
              { day: 2, date: "2026-12-23", reward: 100, status: "locked" },
            ],
          },
        },
      ],
    },
  },
  Date.parse("2026-12-23T09:00:00+08:00"),
);
assert.equal(rollover.checkin.claimedToday, false);
assert.equal(rollover.checkin.claimable, true);
assert.equal(rollover.checkin.reward, 100);

// 5c. 仅 /tasks 且无 today_day：依赖 YYYY-MM-DD 日期归一化匹配
const tasksOnlyClaimed = parseLingxiCheckin(
  undefined,
  {
    result: "ok",
    data: {
      tasks: [
        {
          task_key: "daily_check_in",
          status: "available",
          reward_amount: 100,
          extra: {
            check_in_days: [
              { day: 1, date: "2026-12-22", reward: 150, status: "claimed" },
            ],
          },
        },
      ],
    },
  },
  fixedNow,
);
assert.equal(tasksOnlyClaimed.checkin.claimedToday, true);
assert.equal(tasksOnlyClaimed.checkin.claimable, false);
assert.equal(tasksOnlyClaimed.checkin.reward, 150);

const tasksOnlyUnclaimed = parseLingxiCheckin(
  undefined,
  {
    result: "ok",
    data: {
      tasks: [
        {
          task_key: "daily_check_in",
          status: "available",
          reward_amount: 100,
          extra: {
            check_in_days: [
              { day: 1, date: "2026-12-22", reward: 120, status: "available" },
            ],
          },
        },
      ],
    },
  },
  fixedNow,
);
assert.equal(tasksOnlyUnclaimed.checkin.claimedToday, false);
assert.equal(tasksOnlyUnclaimed.checkin.claimable, true);
assert.equal(tasksOnlyUnclaimed.checkin.reward, 120);

// 5d. /tasks 失败兜底：growth_plan 有昨日 period_key 且 status=claimable 时仍应判为可领
const tasksDownFallback = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      next_reset_at: "2026-12-23T00:00:00+08:00",
      login_reward: [
        {
          task_key: "daily_check_in",
          period_key: "20261221",
          status: "claimable",
          reward_amount: 100,
        },
      ],
    },
  },
  undefined,
  fixedNow,
);
assert.equal(tasksDownFallback.checkin.claimedToday, false);
assert.equal(tasksDownFallback.checkin.claimable, true);

// 5e. 非法 claimed_at 字符串不应回退成 Date.now() 误判为今日已领
const invalidClaimedAt = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      login_reward: [
        {
          task_key: "daily_check_in",
          claimed_at: "invalid-date",
          status: "claimable",
          reward_amount: 100,
        },
      ],
    },
  },
  undefined,
  fixedNow,
);
assert.equal(invalidClaimedAt.checkin.claimedToday, false);
assert.equal(invalidClaimedAt.checkin.claimable, true);

// ── 6. 跨渠道并池合并验证 ──────────────────────────────────────────────────
const peerRelease = registerPoolRoute({
  key: "mock-peer",
  kind: "workbuddy",
  providerId: "mock-peer",
  channelId: "mock-peer",
  displayName: "Mock Peer",
  priority: 1,
  chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
  token: async () => "t",
  models: () => [
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "glm-5.3-flash", name: "GLM-5.3-Flash", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "qwen4-max", name: "Qwen4-Max", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "glm-5.4", name: "GLM-5.4", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "kimi-k3.1-pro", name: "Kimi-K3.1 Pro", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "minimax-m4", name: "MiniMax-M4", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "hy4flash", name: "Hy4-Flash", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
    { id: "hy4std", name: "Hy4", input: ["text"], contextWindow: 1000000, maxTokens: 64000 },
  ],
});
const lxRoute = lingxiRoute();
try {
  const groups = mergedModelGroups({ merge: true });
  for (const id of [
    "deepseek-v4.1-flash",
    "glm-5.3-flash",
    "qwen4-max",
    "glm-5.4",
    "kimi-k3.1-pro",
    "minimax-m4",
    "hy4flash",
    "hy4std",
  ]) {
    const group = groups.find((g) => g.poolId === id);
    assert.ok(group, `missing merged group for ${id}`);
    assert.ok(group.candidates.has("lingxi"), `${id} missing lingxi candidate`);
    assert.ok(group.candidates.has("mock-peer"), `${id} missing mock-peer candidate`);
  }
  assert.ok(groups.some((g) => g.poolId === "lingxi-max"), "lingxi-max mode preserved");
  assert.ok(groups.some((g) => g.poolId === "lingxi-pro"), "lingxi-pro mode preserved");
} finally {
  lxRoute._release();
  peerRelease();
}

// 5f. 今日 period_key 但 status=claimable 且 claimed_at=null：不应误判为已领
const claimableSamePeriod = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      next_reset_at: "2026-12-26T00:00:00+08:00",
      login_reward: [
        {
          task_key: "daily_check_in",
          period_key: "20261225",
          claimed_at: null,
          reward_amount: 100,
          status: "claimable",
        },
      ],
    },
  },
  {
    result: "ok",
    data: {
      tasks: [
        {
          task_key: "daily_check_in",
          status: "incomplete",
          reward_amount: 100,
          extra: {
            today_day: 4,
            today_reward: 100,
            check_in_days: [
              { day: 3, date: "2026-12-24", reward: 100, status: "claimed" },
              { day: 4, date: "2026-12-25", reward: 100, status: "available" },
            ],
          },
        },
      ],
    },
  },
  Date.parse("2026-12-25T04:00:00+08:00"),
);
assert.equal(claimableSamePeriod.checkin.claimedToday, false);
assert.equal(claimableSamePeriod.checkin.claimable, true);
assert.equal(claimableSamePeriod.checkin.reward, 100);

const claimableSamePeriodNoTasks = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      next_reset_at: "2026-12-26T00:00:00+08:00",
      login_reward: [
        {
          task_key: "daily_check_in",
          period_key: "20261225",
          claimed_at: null,
          reward_amount: 100,
          status: "claimable",
        },
      ],
    },
  },
  undefined,
  Date.parse("2026-12-25T04:00:00+08:00"),
);
assert.equal(claimableSamePeriodNoTasks.checkin.claimedToday, false);
assert.equal(claimableSamePeriodNoTasks.checkin.claimable, true);

// 5g. limit_reached 状态不应误判为已领或可领
const limitReached = parseLingxiCheckin(
  {
    result: "ok",
    data: {
      user_id: "fixture-uid-1",
      next_reset_at: "2026-12-26T00:00:00+08:00",
      login_reward: [
        {
          task_key: "daily_check_in",
          period_key: "20261225",
          claimed_at: null,
          reward_amount: 100,
          status: "limit_reached",
        },
      ],
    },
  },
  undefined,
  Date.parse("2026-12-25T04:00:00+08:00"),
);
assert.equal(limitReached.checkin.claimedToday, false);
assert.equal(limitReached.checkin.claimable, false);
assert.equal(limitReached.checkin.limitReached, true);

// 5h. 本地 HTTP mock server 验证 lingxiClaimCheckin 真正 POST /claim 并返回 credited
{
  const http = await import("node:http");
  const lingxiMod = await import("../lib/providers/lingxi/index.js");
  let claimed = false;
  let mode = "normal";
  let balance = 2136;
  let postCount = 0;
  const prevOrigin = process.env.DSH_LINGXI_ORIGIN;
  const prevSid = process.env.DSH_LINGXI_WPS_SID;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url.startsWith("/api/public/v1/growth_plan")) {
      const status = mode === "limit" ? "limit_reached" : claimed ? "claimed" : "claimable";
      res.end(JSON.stringify({
        result: "ok",
        v7code: 0,
        data: {
          user_id: "u-mock",
          next_reset_at: "2026-12-26T00:00:00+08:00",
          login_reward: [{
            task_key: "daily_check_in",
            period_key: "20261225",
            claimed_at: claimed ? "2026-12-25T04:10:00+08:00" : null,
            reward_amount: 100,
            status,
          }],
        },
      }));
      return;
    }
    if (req.url === "/api/public/v1/tasks") {
      res.end(JSON.stringify({
        result: "ok",
        v7code: 0,
        data: {
          tasks: [{
            task_key: "daily_check_in",
            status: claimed ? "claimed" : "incomplete",
            reward_amount: 100,
            extra: {
              today_day: 4,
              today_reward: 100,
              check_in_days: [{ day: 4, date: "2026-12-25", reward: 100, status: claimed ? "claimed" : "available" }],
            },
          }],
        },
      }));
      return;
    }
    if (req.url === "/api/public/v1/credits/balance") {
      res.end(JSON.stringify({ result: "ok", v7code: 0, data: { total_balance: balance } }));
      return;
    }
    if (req.url === "/api/public/v1/tasks/daily_check_in/claim" && req.method === "POST") {
      postCount += 1;
      claimed = true;
      balance += 100;
      res.end(JSON.stringify({ result: "ok", v7code: 0, data: { reward_amount: 100 } }));
      return;
    }
    res.end(JSON.stringify({ result: "ok", v7code: 0, data: {} }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    process.env.DSH_LINGXI_ORIGIN = `http://127.0.0.1:${port}`;
    process.env.DSH_LINGXI_WPS_SID = "mock-sid-token";
    // A slow desktop login must not gate the HTTP balance or route registration.
    const root = mkdtempSync(join(tmpdir(), "camel-lingxi-"));
    const prevRoot = process.env.LINGXI_HOME;
    let release;
    try {
      process.env.LINGXI_HOME = root;
      mkdirSync(join(root, "app-server-data"));
      writeFileSync(join(root, "app-server-data", "config.json"), "{}");
      const dir = join(root, "app_server_7.12.0", "service");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "lingxi.exe"), "");
      const logs = [];
      const driver = lingxiMod.lingxiDriver;
      const options = { driver, configured: true, ctx: { logger: {
        warn: message => logs.push(message), info: () => {},
      } }, addDisposer: dispose => { release = dispose; } };
      const cancelled = AbortSignal.abort();
      assert.equal(await driver.start(options.ctx.logger, { configured: true, signal: cancelled }), undefined);
      await mountOptionalRoute(options);
      const active = entryOf("lingxi")?.route;
      assert.ok(active);
      assert.equal(active.kind, "lingxi");
      const read = await active.credits();
      assert.equal(read.status, "ok");
      assert.equal(read.credits.remain ?? read.credits.remaining ?? read.credits.total, balance);
      assert.equal(postCount, 0);
      assert.deepEqual(logs, []);
      release();
      release = undefined;
      assert.equal(entryOf("lingxi"), undefined);
    } finally {
      release?.();
      if (prevRoot === undefined) delete process.env.LINGXI_HOME; else process.env.LINGXI_HOME = prevRoot;
      rmSync(root, { recursive: true, force: true });
    }
    const first = await lingxiMod.lingxiClaimCheckin();
    assert.equal(first.state, "claimed");
    assert.equal(first.credited, 100);
    assert.equal(postCount, 1);
    const second = await lingxiMod.lingxiClaimCheckin();
    assert.equal(second.state, "already-claimed");
    assert.equal(postCount, 1);
    claimed = false;
    mode = "limit";
    const limited = await lingxiMod.lingxiClaimCheckin();
    assert.equal(limited.state, "unsupported");
    assert.equal(postCount, 1);
  } finally {
    if (prevOrigin === undefined) delete process.env.DSH_LINGXI_ORIGIN; else process.env.DSH_LINGXI_ORIGIN = prevOrigin;
    if (prevSid === undefined) delete process.env.DSH_LINGXI_WPS_SID; else process.env.DSH_LINGXI_WPS_SID = prevSid;
    server.close();
  }
}

console.log("[lingxi] model normalize, catalog, efforts, credits, checkin and pool merge: PASS");
