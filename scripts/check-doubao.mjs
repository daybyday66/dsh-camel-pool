/**
 * 豆包工作渠道全链路离线自检：
 * 1. 模型表完整性 + 同名归并（与白名单/其它渠道合并成多候选条目）
 * 2. 推理档位映射（low/medium/high/xhigh/max → 豆包整数 3..7）与工作模式请求体
 * 3. 额度解析（quota/summary + quota_balance/detail → remain/total/endTime/accounts）
 * 4. 积分池余额汇总 + 按最早过期时间调度（早到期排前、晚到期排后）
 * 5. 面板 normalizeChannel 正确吐出 doubao 的 credits（value/label/creditExpiry/progress）
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();

const { buildBrowserArgs } = await import("../lib/providers/doubao/bridge.js");
const {
  doubaoModels,
  doubaoRoute,
  modelOf,
  resolveDoubaoEffort,
  buildRequestBody,
  parseDoubaoQuota,
  parseDoubaoCheckin,
} = await import("../lib/providers/doubao/index.js");
const {
  registerPoolRoute,
  mergedModelGroups,
  orderedRoutesFor,
  refreshPoolCredits,
  poolStatusDocument,
} = await import("../lib/shared/pool.js");
const { normalizeChannel } = await import("../lib/panel.js");

process.env.DSH_POOL_BURN_FIRST_DISABLE = "1";
process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "1";

function ok(name) {
  console.log("  [doubao] ok:", name);
}

// 1. 模型表与推理档位
const models = doubaoModels();
assert.equal(models.length, 18, "工作模式应有 18 个模型");
assert.ok(modelOf("kimi-k3.1-pro-highspeed"), "标准点号 id 可解析");
assert.ok(modelOf("kimi-k3-1-pro-highspeed"), "兼容旧连字符 id");
assert.equal(modelOf("qwen4-max").key, "person-qwen4-max");
assert.equal(modelOf("qwen4-max").rate, 0.47);
assert.equal(modelOf("minimax-m4").key, "person-minimax-m4", "MiniMax M4 走豆包工作模式键");
assert.equal(modelOf("minimax-m4").rate, 0.38);
assert.equal(resolveDoubaoEffort(modelOf("qwen4-max"), "xhigh"), 6);
assert.equal(resolveDoubaoEffort(modelOf("qwen4-max"), "max"), 6, "qwen4-max 最高档为 6（极高）");
assert.equal(resolveDoubaoEffort(modelOf("glm-5.4"), "max"), 7, "glm-5.4 最高档为 7（最高）");
assert.equal(resolveDoubaoEffort(modelOf("glm-5.4"), "medium"), 5, "glm-5.4 无 4 档时向上取 5");
const reqBody = buildRequestBody({ prompt: "hello", model: modelOf("glm-5.4"), effort: "max" });
assert.equal(reqBody.option.agent_mode, 1);
assert.equal(reqBody.option.aggregate_params.mode_id, "3");
assert.equal(reqBody.option.aggregate_params.conversation_mode, "2");
assert.equal(reqBody.option.model_config.model_item_key, "person-glm-5-4");
assert.equal(reqBody.option.model_config.reasoning_effort, 7);
ok("18 个工作模式模型、倍率、档位映射与工作模式请求体正确");

// 2. 额度与过期时间解析
const now = Date.parse("2026-12-02T12:00:00+08:00");
const tEarly = Date.parse("2026-12-08T23:59:59+08:00");
const tLate = Date.parse("2026-12-25T23:59:59+08:00");
const tShort5h = now + 4 * 3600 * 1000;
const parsed = parseDoubaoQuota(
  {
    ok: true,
    json: {
      code: 0,
      data: {
        quota_remaining_amount: 680.5,
        window_limit_section: {
          window_limit_groups: [
            {
              feature_group_name: "当前时段",
              window_limits: [{ window_type: 1, used_amount: 10, total_amount: 100, end_time: Math.floor(tShort5h / 1000) }],
            },
          ],
        },
      },
    },
  },
  {
    ok: true,
    json: {
      code: 0,
      data: {
        packages: [
          { name: "已用完包", remain: 0, total: 100, expire_time: Math.floor((now + 3600 * 1000) / 1000) },
          { name: "月度包", remain: 480.5, total: 500, expire_time: Math.floor(tEarly / 1000) },
          { name: "赠送包", remain: 200, total: 200, expire_time: Math.floor(tLate / 1000) },
        ],
      },
    },
  },
  now,
);
assert.equal(parsed.remain, 680.5);
assert.equal(parsed.total, 700, "跳过已耗尽的 100 额度包，汇总有效包总额 500 + 200");
assert.equal(parsed.endTime, Math.floor(tEarly / 1000) * 1000, "跳过已耗尽包与 5h 限速窗，取最早有效额度包到期");
assert.equal(parsed.accounts.length, 3);
ok("parseDoubaoQuota 正确提取剩余额度、总额、明细包与最早有效到期时间");

const rateOnly = parseDoubaoQuota({ ok: true, json: { code: 0, data: {
  window_limit_section: { window_limit_groups: [{ window_limits: [
    { window_type: 1, total_amount: 100, used_amount: 0, end_time: tShort5h },
  ] }] },
} } }, { ok: true, json: { code: 0, data: {} } }, now);
assert.equal(rateOnly.accounts.length, 1);
assert.equal(rateOnly.endTime, undefined);
assert.equal(rateOnly.accounts[0].endTimeMs, undefined);
assert.equal(rateOnly.expiringAt, undefined);
ok("仅有短时窗口时不显示虚假的积分到期时间");

// 2b. 真实账号只返回 used_percent + current_subscription.end_time（如免费体验 + 已用完活动包）
const parsedLive = parseDoubaoQuota(
  {
    ok: true,
    json: {
      code: 0,
      data: {
        current_subscription: {
          display: { product_name: "个人订阅", short_name: "免费体验" },
          end_time: 1797679784593,
        },
        incentive_quota_section: {
          window_limit_groups: [
            {
              feature_group: "doubao_activity_reward_quota",
              feature_group_name: "活动赠送额度",
              window_limits: [{ end_time: 1796706902509, used_percent: 100, window_type: 3 }],
            },
          ],
        },
        window_limit_section: {
          window_limit_groups: [
            {
              feature_group: "general",
              feature_group_name: "",
              window_limits: [{ end_time: 0, used_percent: 0, window_type: 2 }],
            },
          ],
        },
      },
    },
  },
  { ok: true, json: { code: 0, data: null } },
  now,
);
assert.equal(parsedLive.remain, 100, "used_percent=0 时应折算为剩余 100");
assert.equal(parsedLive.total, 100, "已用完的活动包不拉高百分比总额");
assert.equal(parsedLive.endTime, 1797679784593, "跳过已耗尽(used_percent=100)的 12-08 活动包，取个人订阅 12-19 到期");
assert.equal(parsedLive.accounts[1].name, "个人订阅 · 免费体验");
ok("parseDoubaoQuota 正确处理百分比额度与已耗尽活动包过滤");

// 2c. 带 version_code=20800 真实返回的精确数值字段（8,491 / 9,000 + 已用完活动包 600/600）
const parsedExact = parseDoubaoQuota(
  {
    ok: true,
    json: {
      code: 0,
      data: {
        quota_remaining_amount: "8,491",
        current_subscription: {
          display: { product_name: "个人订阅", short_name: "免费体验" },
          end_time: 1797679784593,
        },
        incentive_quota_section: {
          window_limit_groups: [
            {
              feature_group: "doubao_activity_reward_quota",
              feature_group_name: "活动赠送额度",
              window_limits: [{ end_time: 1796706902509, total_amount: "600", used_amount: "600", used_percent: 100, window_type: 3 }],
            },
          ],
        },
        window_limit_section: {
          window_limit_groups: [
            {
              feature_group: "monthly_quota",
              feature_group_name: "",
              window_limits: [{ end_time: 1797679784593, total_amount: "9,000", used_amount: "509", used_percent: 5, window_type: 4 }],
            },
          ],
        },
      },
    },
  },
  undefined,
  now,
);
assert.equal(parsedExact.remain, 8491, "正确解析带逗号的 quota_remaining_amount");
assert.equal(parsedExact.total, 9000, "跳过已耗尽的 600 活动包，取有效套餐总额 9,000");
assert.equal(parsedExact.endTime, 1797679784593);
assert.equal(parsedExact.accounts[1].name, "个人订阅 · 免费体验");
ok("parseDoubaoQuota 正确解析带 version_code 的 8,491 / 9,000 精确额度");

// 3. 合并到积分池 + 按积分过期时间调用
const anchor = Date.now();
const day5 = anchor + 5 * 86400_000;
const day10 = anchor + 10 * 86400_000;
const day20 = anchor + 20 * 86400_000;

let doubaoMockExpiry = day5;
const baseDoubao = doubaoRoute({});
const releaseDoubao = registerPoolRoute({
  ...baseDoubao,
  credits: async () => ({
    status: "signed-in",
    credits: { remain: 680.5, total: 1000, endTime: doubaoMockExpiry, accounts: [{ name: "豆包月包", remain: 680.5, size: 1000, endTimeMs: doubaoMockExpiry }] },
  }),
});
const releaseOther = registerPoolRoute({
  key: "mock-other",
  kind: "trae",
  providerId: "mock-other",
  channelId: "mock-other",
  displayName: "MockOther",
  priority: 1,
  chatUrl: () => "https://example.invalid/v1/chat/completions",
  token: async () => "tok",
  models: () => [
    { id: "qwen4-max", name: "Qwen 4 Max", contextWindow: 256000, maxTokens: 32000, reasoning: true },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", contextWindow: 256000, maxTokens: 32000, reasoning: true },
  ],
  credits: async () => ({
    status: "signed-in",
    credits: { remain: 300, total: 500, endTime: day10, accounts: [{ name: "其他包", remain: 300, size: 500, endTimeMs: day10 }] },
  }),
});

try {
  await refreshPoolCredits({ force: true });
  const groups = mergedModelGroups();
  const qwen4 = groups.find((g) => g.poolId === "qwen4-max");
  assert.ok(qwen4, "qwen4-max 应存在于积分池");
  assert.deepEqual([...qwen4.candidates.keys()].sort(), ["doubao", "mock-other"], "qwen4-max 应合并 doubao 与 mock-other");
  assert.ok(groups.some((g) => g.poolId === "doubao-auto"), "旁路模型 doubao-auto 可见");
  assert.ok(groups.some((g) => g.poolId === "doubao-seed-2.1-lite"), "旁路模型 doubao-seed-2.1-lite 可见");
  assert.ok(groups.some((g) => g.poolId === "kimi-k3.1-pro-highspeed"), "kimi-k3.1-pro-highspeed 命中白名单");

  // 场景 A：豆包 5 天后到期 < mock-other 10 天后到期 → 豆包优先（即使 mock-other priority=1 更小）
  const orderA = orderedRoutesFor("qwen4-max").map((r) => r.routeKey);
  assert.deepEqual(orderA, ["doubao", "mock-other"], "豆包更早到期时必须排在最前");

  // 汇总可见性
  const status = await poolStatusDocument({ refresh: false });
  assert.equal(status.credits.total, 980.5, "积分池总剩余额度应并入豆包剩余额度 (680.5 + 300)");
  const dRoute = status.pool.routes.find((r) => r.key === "doubao");
  assert.equal(dRoute.remaining, 680.5);
  assert.equal(dRoute.expiry, new Date(day5).toISOString());

  // 场景 B：豆包 20 天后到期 > mock-other 10 天后到期 → mock-other 优先
  doubaoMockExpiry = day20;
  await refreshPoolCredits({ force: true, only: ["doubao"] });
  const orderB = orderedRoutesFor("qwen4-max").map((r) => r.routeKey);
  assert.deepEqual(orderB, ["mock-other", "doubao"], "豆包更晚到期时必须排在更早到期渠道之后");
  ok("积分池合并模型、总余额并入、按最早过期时间动态调度全部通过");
} finally {
  releaseDoubao();
  releaseOther();
}

// 4. 面板 normalizeChannel 展示豆包余额与过期时间
const row = normalizeChannel(
  { id: "doubao", provider: "doubao", displayName: "豆包工作", kind: "doubao", credentialHint: "本机浏览器登录" },
  {
    status: "signed-in",
    account: "u_test",
    credits: { remain: 680.5, total: 1000, endTime: day5, accounts: [{ name: "月包", remain: 680.5, size: 1000, endTimeMs: day5 }] },
    models: [{ id: "qwen4-max", name: "Qwen 4 Max", rate: 0.47 }],
  },
);
assert.equal(row.state, "signed-in");
assert.equal(row.credits.value, 680.5);
assert.equal(row.credits.label, "680.5 / 1,000");
assert.equal(row.credits.creditExpiry, new Date(day5).toISOString());
assert.ok(Math.abs(row.credits.progress - 0.6805) < 1e-6);
ok("panel.normalizeChannel 正确展示豆包剩余额度、进度条与到期时间");

// 5. 每日签到解析与面板签到态归一化
const ciClaimable = parseDoubaoCheckin({
  ok: true,
  json: {
    code: 0,
    data: {
      tasks: [
        {
          campaign_code: "daily_signin",
          task_kind: "daily_signin",
          daily_checkin: {
            checked_in_today: false,
            continuous_days: 1,
            total_days: 3,
            last_checkin_date: "2026-12-02",
            reward: { reward_amount: 200, reward_type: "quota_grant" },
          },
        },
      ],
    },
  },
});
assert.equal(ciClaimable.supported, true);
assert.equal(ciClaimable.claimable, true);
assert.equal(ciClaimable.checkedIn, false);
assert.equal(ciClaimable.reward, 200);

const ciDone = parseDoubaoCheckin({
  ok: true,
  json: { code: 0, data: { tasks: [{ campaign_code: "daily_signin", daily_checkin: { checked_in_today: true, reward: { reward_amount: 200 } } }] } },
});
assert.equal(ciDone.claimable, false);
assert.equal(ciDone.claimedToday, true);

const ciNone = parseDoubaoCheckin({ ok: true, json: { code: 0, data: { tasks: [] } } });
assert.equal(ciNone.supported, false);

const rowClaimable = normalizeChannel(
  { id: "doubao", provider: "doubao", displayName: "豆包工作", kind: "doubao", credentialHint: "本机浏览器登录" },
  { status: "signed-in", checkin: ciClaimable },
);
assert.equal(rowClaimable.checkin.state, "claimable");
assert.equal(rowClaimable.checkin.reward, 200);

const rowDone = normalizeChannel(
  { id: "doubao", provider: "doubao", displayName: "豆包工作", kind: "doubao", credentialHint: "本机浏览器登录" },
  { status: "signed-in", checkin: ciDone },
);
assert.equal(rowDone.checkin.state, "done");
ok("parseDoubaoCheckin 与面板签到状态归一化正确");

// 6. 浏览器桥默认无头、禁后台常驻与源码防回归断言
const argsExplicitHeadless = buildBrowserArgs(9223, "/tmp/doubao-cdp", { headless: true });
for (const flag of [
  "--headless=new",
  "--disable-background-mode",
  "--disable-extensions",
  "--disable-session-crashed-bubble",
  "--hide-crash-restore-bubble",
]) {
  assert.ok(argsExplicitHeadless.includes(flag), "无头启动参数应包含 " + flag);
}
const featuresArg = argsExplicitHeadless.find((a) => a.startsWith("--disable-features=")) || "";
assert.ok(featuresArg.includes("msEdgeStartupBoost"), "应禁用 msEdgeStartupBoost");
assert.ok(featuresArg.includes("msEdgeBackgroundMode"), "应禁用 msEdgeBackgroundMode");

const argsDefault = buildBrowserArgs(9223, "/tmp/doubao-cdp", {});
assert.ok(argsDefault.includes("--headless=new"), "buildBrowserArgs 默认必须开启 --headless=new");

const argsVisible = buildBrowserArgs(9223, "/tmp/doubao-cdp", { headless: false });
assert.ok(!argsVisible.includes("--headless=new"), "显式 headless:false 时不应带 --headless=new");
assert.ok(argsVisible.includes("--disable-background-mode"), "可见窗口也应禁用后台常驻模式");
assert.ok(argsVisible.includes("--disable-extensions"), "可见窗口也应禁用扩展");

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const doubaoIndexSrc = readFileSync(join(rootDir, "lib/providers/doubao/index.js"), "utf8");
const resolvePageMatch = doubaoIndexSrc.match(/async function resolvePage[\s\S]*?\n\}/);
assert.ok(resolvePageMatch, "应能定位 resolvePage 源码");
assert.ok(resolvePageMatch[0].includes("const headless = true;"), "resolvePage 必须强制 headless = true");
assert.ok(!resolvePageMatch[0].includes("prev.signedIn"), "resolvePage 不得根据 signedIn 回退到可见窗口");
ok("浏览器桥默认无头启动参数与 resolvePage 无头防弹窗回归通过");

console.log("\ncheck-doubao: 全部通过");
