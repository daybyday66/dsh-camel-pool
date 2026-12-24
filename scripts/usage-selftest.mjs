/**
 * 用量账本离线自测：在临时 DSH_HOME 里跑，不碰真实账本。
 *   node scripts/usage-selftest.mjs
 * 覆盖：字段别名归一化、路径日志/CodeArts 历史补导入、重复导入去重、
 *       SSE 分块 usage 探针零修改透传、余额下降估算积分（扣除上游直报）、
 *       日/周/月/总四窗口与平台拆分、落盘后"重启"不重复计数。
 */
import assert from "node:assert/strict";
import { appendFileSync, renameSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const usageModule = pathToFileURL(join(root, "lib", "shared", "usage.js")).href;
const home = mkdtempSync(join(tmpdir(), "dsh-usage-selftest-"));
process.env.DSH_HOME = home;

const dayOf = (iso) => new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, 10);
const now = new Date().toISOString();
const today = dayOf(now);
const yesterday = "2026-11-13";

/* 历史路径日志：3 条可计数 + 1 条 attempt（应被忽略）+ 1 条 codearts（当天应被专用账本覆盖） */
const history = [
  { at: "2026-11-13T02:00:00.000Z", ev: "served", route: "workbuddy:wb1", model: "m-a" },
  { at: "2026-11-13T02:01:00.000Z", ev: "route-fail", route: "workbuddy:wb1", status: 401 },
  { at: "2026-11-13T02:02:00.000Z", ev: "served", route: "trae", model: "m-b" },
  { at: "2026-11-13T02:03:00.000Z", ev: "attempt", route: "trae", model: "m-b" },
  { at: "2026-11-13T02:04:00.000Z", ev: "served", route: "codearts", model: "glm-5.3-flash" },
].map((x) => JSON.stringify(x)).join("\n") + "\n";
writeFileSync(join(home, ".pool-route.log"), history, "utf8");

writeFileSync(join(home, ".codearts-usage.json"), JSON.stringify({
  version: 1,
  days: {
    [yesterday]: {
      models: {
        "glm-5.3-flash": { requests: 10, promptTokens: 1000, completionTokens: 200, totalTokens: 1200, cachedTokens: 300, reasoningTokens: 0 },
      },
      failures: { upstream: 2 },
    },
  },
}), "utf8");

const ok = [];
const check = (name, fn) => { fn(); ok.push(name); };

const m = await import(usageModule);

/* 1. usage 字段别名 */
check("normalizeUsage 别名", () => {
  const u = m.normalizeUsage({ prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 3 } });
  assert.deepEqual(u, { input: 10, output: 5, total: 15, cacheRead: 3, cacheWrite: 0, reasoning: 0, credits: 0 });
  assert.equal(m.normalizeUsage({}), undefined);
  assert.equal(m.normalizeUsage({ credits: 4 }).credits, 4);
});

/* 2. 渠道真名登记 */
check("registerPlatformMeta", () => {
  m.registerPlatformMeta({ key: "workbuddy:wb1", displayName: "WorkBuddy 主号", kind: "workbuddy", providerId: "wb1", channelId: "wb1" });
});

/* 3. 首次聚合：历史补导入 */
let first;
check("历史补导入与四窗口", () => {
  first = m.usageDocument();
  assert.equal(first.ok, true);
  assert.equal(first.timezone, "Asia/Shanghai (UTC+8)");
  assert.deepEqual(Object.keys(first.windows), ["day", "week", "month", "all"]);
  assert.equal(first.windows.day.key, "day");
  assert.equal(first.windows.week.from, first.weekStart);
  assert.equal(first.trend.length, 14);
  const all = first.windows.all;
  assert.equal(all.requests, 15, "3 条路径日志 + 10 个 codearts 请求 + 2 个 codearts 失败");
  assert.equal(all.served, 12);
  assert.equal(all.failed, 3);
  assert.equal(all.tokens.input, 1000);
  assert.equal(all.tokens.output, 200);
  assert.equal(all.tokens.total, 1200);
  assert.equal(all.tokens.cacheRead, 300);
  const byKey = Object.fromEntries(all.platforms.map((p) => [p.key, p]));
  assert.equal(byKey.codearts.displayName, "CodeArts / 华为云");
  assert.equal(byKey.codearts.requests, 12, "codearts 以专用账本为准，路径日志那条 served 被跳过");
  assert.equal(byKey["workbuddy:wb1"].displayName, "WorkBuddy 主号");
  assert.equal(byKey["workbuddy:wb1"].requests, 2);
  assert.equal(byKey.trae.requests, 1, "attempt 事件不计入请求数");
  assert.equal(Number(all.platforms.reduce((s, p) => s + p.share, 0).toFixed(2)), 1, "占比合计为 1");
  assert.equal(first.ledger.path, join(home, ".dsh-pool-usage.json"));
});

/* 4. 重复调用不重复计数 */
check("重复调用 usageDocument 去重", () => {
  const again = m.usageDocument();
  assert.equal(again.windows.all.requests, first.windows.all.requests);
  assert.equal(again.windows.all.tokens.input, first.windows.all.tokens.input);
});

/* 5. 实时路由事件 */
check("recordUsageEvent 实时记账", () => {
  m.recordUsageEvent({ ev: "served", at: now, route: "workbuddy:wb1", model: "m-a" });
  m.recordUsageEvent({ ev: "transport", at: new Date(Date.now() + 1).toISOString(), route: "qoder:q1" });
  const d = m.usageDocument();
  assert.equal(d.windows.all.requests, 17);
  assert.equal(d.windows.day.requests, 2);
  const byKey = Object.fromEntries(d.windows.all.platforms.map((p) => [p.key, p]));
  assert.equal(byKey["qoder:q1"].failed, 1);
});

/* 6. SSE 分块 usage 探针：零修改透传 + 取 max 不翻倍 */
let tapped;
const sse = [
  'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
  'data: {"choices":[],"usage":{"prompt_tokens":', 
  '10,"completion_tokens":5,"total_tokens":15,"credits":1}}\n\n',
].join("");
tapped = await new Promise((resolve, reject) => {
  let seen;
  const tap = m.createUsageTap((u) => { seen = u; });
  const chunks = [];
  tap.on("data", (c) => chunks.push(c.toString("utf8")));
  tap.on("end", () => resolve({ usage: seen, text: chunks.join("") }));
  tap.on("error", reject);
  const parts = [
    'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\n',
    'data: {"choices":[],"usage":{"prompt_tok',
    'ens":10,"completion_tokens":5,"total_tokens":15,"credits":1}}\n\n',
  ];
  for (const p of parts) tap.write(Buffer.from(p, "utf8"));
  tap.end();
});
check("SSE 探针结果", () => {
  assert.equal(tapped.text, 'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5}}\n\ndata: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"credits":1}}\n\n');
  assert.equal(tapped.usage.input, 10);
  assert.equal(tapped.usage.output, 5);
  assert.equal(tapped.usage.total, 15);
  assert.equal(tapped.usage.credits, 1);
});

/* 6b. SSE 帧跨多个 chunk + 正文伪 usage 防污染 + 非流式整包 JSON */
const chunkedSse = await new Promise((resolve, reject) => {
  let seen;
  const tap = m.createUsageTap((u) => { seen = u; });
  tap.on("data", () => {});
  tap.on("end", () => resolve(seen));
  tap.on("error", reject);
  for (const part of ["da", "ta: {\"id\":\"1\",\"us", "age\":{\"prompt_tok", "ens\":42,\"completion_tokens\":8}}\r\n\r\n"]) {
    tap.write(Buffer.from(part, "utf8"));
  }
  tap.end();
});
check("SSE 帧跨多个 chunk 切分准确提取 usage", () => {
  assert.ok(chunkedSse);
  assert.equal(chunkedSse.input, 42);
  assert.equal(chunkedSse.output, 8);
  assert.equal(chunkedSse.total, 50);
});

const fakeInDelta = await new Promise((resolve, reject) => {
  let seen;
  const tap = m.createUsageTap((u) => { seen = u; });
  tap.on("data", () => {});
  tap.on("end", () => resolve(seen));
  tap.on("error", reject);
  const frame = 'data: {"choices":[{"delta":{"content":"Here is code: {\\"usage\\": {\\"prompt_tokens\\": 999999}}"}}]}' + "\n\ndata: [DONE]\n\n";
  tap.write(Buffer.from(frame, "utf8"));
  tap.end();
});
check("SSE delta.content 含伪 usage 字面量不误记账", () => {
  assert.equal(fakeInDelta, undefined);
});

const malformed = Buffer.from('data: {"usage":{"prompt_tokens":999}\r\n\r\ndata: {"usage":{"prompt_tokens":4,"completion_tokens":3}}');
const seenAfterError = [];
const recovering = m.createUsageTap(u => seenAfterError.push(u));
recovering.end(malformed);
const forwarded = [];
for await (const part of recovering) forwarded.push(part);
check("畸形帧原样透传，末帧无换行仍单次记账", () => {
  assert.deepEqual(Buffer.concat(forwarded), malformed);
  assert.equal(seenAfterError.length, 1);
  assert.equal(seenAfterError[0].total, 7);
});

const nonStreamJson = await new Promise((resolve, reject) => {
  let seen;
  const tap = m.createUsageTap((u) => { seen = u; });
  tap.on("data", () => {});
  tap.on("end", () => resolve(seen));
  tap.on("error", reject);
  const body = JSON.stringify({
    id: "chatcmpl-nonstream",
    object: "chat.completion",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
    usage: { prompt_tokens: 33, completion_tokens: 17, total_tokens: 50 },
  });
  tap.write(Buffer.from(body.slice(0, 40), "utf8"));
  tap.write(Buffer.from(body.slice(40), "utf8"));
  tap.end();
});
check("非流式整包 JSON 响应提取 usage", () => {
  assert.ok(nonStreamJson);
  assert.equal(nonStreamJson.input, 33);
  assert.equal(nonStreamJson.output, 17);
  assert.equal(nonStreamJson.total, 50);
});


/* 7. 积分余额下降，扣掉上游直报 credits */
check("noteCreditObservation 基线", () => {
  m.noteCreditObservation("workbuddy:wb1", 1000, now);
});
m.recordUsageProbe({ ev: "usage", at: now, route: "workbuddy:wb1", poolModel: "m-a", usage: tapped.usage });
check("余额差积分扣除上游直报", () => {
  m.noteCreditObservation("workbuddy:wb1", 997.5, new Date(Date.now() + 2).toISOString());
  const d = m.usageDocument();
  const p = d.windows.all.platforms.find((x) => x.key === "workbuddy:wb1");
  assert.equal(p.credits, 2.5, "余额差 2.5 = 直报 1 + 估算 1.5，合计就是实际消耗");
  assert.equal(p.directCredits, 1);
  assert.equal(p.tokens.input, 10);
  assert.equal(p.tokens.total, 15);
  assert.equal(p.models.find((x) => x.name === "m-a").tokens.total, 15);
});

/* 8. 异常余额（上涨 / 超过 MAX_CREDIT_DELTA 的跳变）不记消耗 */
check("余额上涨与超阈值跳变不记消耗", () => {
  const before = m.usageDocument().windows.all.platforms.find((x) => x.key === "workbuddy:wb1").credits;
  m.noteCreditObservation("workbuddy:wb1", 1500, new Date(Date.now() + 3).toISOString());
  m.noteCreditObservation("workbuddy:wb1", 20000, new Date(Date.now() + 4).toISOString());
  m.noteCreditObservation("workbuddy:wb1", 0, new Date(Date.now() + 5).toISOString());
  const after = m.usageDocument().windows.all.platforms.find((x) => x.key === "workbuddy:wb1").credits;
  assert.equal(after, before);
});

// 近七日按上海日期分桶。先读趋势预热缓存，再往历史日期补记，检查缓存失效。
const days = m.usageDocument().trend.slice(-7).map(d => d.date);
const record = (route, ev, at) => m.recordUsageEvent({ route, ev, at });
const boundary = Date.parse(days[0] + "T00:00:00+08:00");
record("health-a", "route-fail", new Date(boundary - 1).toISOString());
record("health-a", "served", new Date(boundary).toISOString());
record("health-a", "served", now);
record("health-a", "transport", now);
record("health-a", "attempt", now);
record("health-b", "route-fail", now);
m.recordUsageProbe({ ev: "usage", route: "health-idle", at: now, usage: { credits: 1 } });
const health = m.usageDocument().health;
const forecastProbe = (at, credits) => m.recordUsageProbe({ ev: "usage", route: "health-idle", at: new Date(at).toISOString(), usage: { credits } });
forecastProbe(boundary - 86400001, 250);
forecastProbe(boundary - 1, 7);
forecastProbe(Date.parse(today + "T00:00:00+08:00") - 1, 14);
forecastProbe(Date.parse(now), 800);
const creditHistory = m.usageDocument().creditHistory;
check("预测只看上海时间昨天往前七天，排除今天和更早的记录，复用缓存后仍能补记", () => {
  assert.deepEqual(creditHistory.map(d => d.date), m.usageDocument().trend.slice(-8, -1).map(d => d.date));
  const cost = creditHistory.map(d => d.platforms.find(p => p.key === "health-idle"));
  assert.deepEqual(cost.map(p => p?.credits ?? 0), [7, 0, 0, 0, 0, 0, 14]);
  assert.equal(cost[0].directCredits, 7);
});
check("近七天含今日，按尝试量计算成功率，窗口外的失败不计", () => {
  const row = health.find(r => r.key === "health-a");
  assert.deepEqual(row.days.map(d => d.date), days);
  assert.deepEqual(row.days[0], { date: days[0], served: 1, failed: 0 });
  assert.deepEqual(row.days.at(-1), { date: today, served: 1, failed: 1 });
  assert.deepEqual([row.served, row.failed, row.successRate], [2, 1, 66.7]);
});
check("全失败为 0%，纯用量采样无成功率，重复读取不累加", () => {
  assert.equal(health.find(r => r.key === "health-b").successRate, 0);
  assert.equal(health.find(r => r.key === "health-idle").successRate, null);
  assert.deepEqual(m.usageDocument().health, health);
});

/* 9. 非计数事件只推进内存游标；flushUsage 后重启游标精确保留且不计入请求数 */
const cursorStamp = new Date(Date.now() + 60_000).toISOString();
const reqsBeforeSkip = m.usageDocument().windows.all.requests;
m.recordUsageEvent({ ev: "attempt", at: new Date(Date.now() + 50_000).toISOString(), route: "workbuddy:wb1", model: "m-a" });
m.recordUsageEvent({ ev: "route-skip", at: cursorStamp, route: "xiaohuanxiong", reason: "open-window-full" });
check("非计数事件不计入请求数", () => {
  assert.equal(m.usageDocument().windows.all.requests, reqsBeforeSkip);
  assert.equal(m.usageDocument().ledger.cursor.routeLogLastAt, cursorStamp);
});

/* 10. 落盘 + 模拟重启：新模块实例重新导入，数字与游标不变 */
m.flushUsage();
check("flushUsage 落盘", () => {
  assert.equal(existsSync(join(home, ".dsh-pool-usage.json")), true);
  const raw = JSON.parse(readFileSync(join(home, ".dsh-pool-usage.json"), "utf8"));
  assert.equal(raw.version, 1);
  assert.equal(raw.cursor.routeLogLastAt, cursorStamp);
  assert.ok(Object.keys(raw.days).length >= 2);
});
const beforeRestart = m.usageDocument().windows.all;
const m2 = await import(usageModule + "?restart=1");
const afterRestart = m2.usageDocument().windows.all;
check("重启后不重复计数", () => {
  assert.equal(m2.usageDocument().ledger.cursor.routeLogLastAt, cursorStamp);
  assert.deepEqual(m2.usageDocument().health, health);
  assert.deepEqual(m2.usageDocument().creditHistory, creditHistory);
  assert.equal(afterRestart.requests, beforeRestart.requests);
  assert.equal(afterRestart.served, beforeRestart.served);
  assert.equal(afterRestart.failed, beforeRestart.failed);
  assert.equal(afterRestart.tokens.input, beforeRestart.tokens.input);
  assert.equal(afterRestart.tokens.total, beforeRestart.tokens.total);
  assert.equal(afterRestart.credits, beforeRestart.credits);
});

check("缓存快照隔离、修改后失效，轻量健康统计与完整面板一致", () => {
  const original = m2.usageDocument();
  const copy = m2.usageDocument();
  copy.windows.all.platforms.find(p => p.models.length).models[0].tokens.input = -100;
  copy.trend[0].tokens.total = -200;
  assert.deepEqual(m2.usageDocument().windows, original.windows);
  assert.deepEqual(m2.usageDocument().trend, original.trend);
  m2.recordUsageEvent({ ev: "served", route: "constructor", model: "__proto__", at: now });
  assert.equal(m2.usageDocument().windows.all.requests, original.windows.all.requests + 1);
  const row = m2.usageDocument().windows.day.platforms.find(r => r.key === "constructor");
  assert.equal(row.models[0].name, "__proto__");
  assert.equal(row.models[0].served, 1);
  assert.equal(Object.hasOwn(Object.prototype, "tokens"), false);
  const last = new Date(Date.now() - 86400000).toISOString();
  m2.recordUsageEvent({ ev: "served", route: "rename-me", at: last });
  m2.usageDocument();
  m2.registerPlatformMeta({ key: "rename-me", displayName: "新名称" });
  assert.equal(m2.usageDocument().health.find(r => r.key === "rename-me").displayName, "新名称");
  assert.deepEqual(m2.usageHealth(), m2.usageDocument().health);
});

const log = join(home, ".pool-route.log");
const extra = (n, model) => JSON.stringify({
  at: new Date(Date.parse(cursorStamp) + n).toISOString(), ev: "served", route: "rotate", model,
}) + "\n";
const count = mod => mod.usageDocument().windows.all.platforms.find(r => r.key === "rotate")?.served ?? 0;
check("轮转补齐未读尾部，同毫秒的跨文件事件只计一次，损坏行与跨块 UTF-8 不干扰后续行", () => {
  appendFileSync(log, extra(1, "旧"));
  renameSync(log, log + ".1");
  const large = extra(1, "中".repeat(48 * 1024));
  writeFileSync(log, large + "{broken\n" + '{"at":"bad"}\n' + extra(2, "新").trimEnd());
  assert.equal(count(m2), 2);
  assert.equal(count(m2), 2);
  appendFileSync(log, "\n");
  assert.equal(count(m2), 3);
  m2.flushUsage();
});
const m3 = await import(usageModule + "?restart=2");
check("上海时间跨日后不沿用昨天的今日统计", () => {
  const Clock = globalThis.Date;
  const old = m3.usageDocument();
  try {
    const next = Clock.parse(old.today + "T16:00:00Z");
    globalThis.Date = class extends Clock {
      constructor(...args) { super(...(args.length ? args : [next])); }
      static now() { return next; }
    };
    const after = m3.usageDocument();
    assert.notEqual(after.today, old.today);
    assert.equal(after.windows.day.from, after.today);
    assert.equal(after.windows.all.requests, old.windows.all.requests);
    assert.deepEqual(m3.usageHealth(), after.health);
  } finally { globalThis.Date = Clock; }
});
check("重新启动读两份日志不会重复计数，后续追加可读", () => {
  assert.equal(count(m3), 3);
  appendFileSync(log, extra(3, "追加"));
  assert.equal(count(m3), 4);
  assert.deepEqual(m3.usageHealth(), m3.usageDocument().health);
});

m3.flushUsage();
const restored = await import(usageModule + "?restart=3");
check("重开后跳过已导入归档，归档被替换时重新核对", () => {
  assert.equal(count(restored), 4);
  writeFileSync(log + ".1", extra(4, "归档替换后的新事件"));
  assert.equal(count(restored), 5);
  assert.equal(count(restored), 5);
});
restored.flushUsage();
const withArchive = await import(usageModule + "?restart=4");
check("归档检查点与账本同次落盘，归档追加可恢复", () => {
  assert.equal(count(withArchive), 5);
  appendFileSync(log + ".1", extra(5, "补写"));
  assert.equal(count(withArchive), 6);
});

console.log(JSON.stringify({
  pass: ok.length,
  cases: ok,
  windows: Object.fromEntries(Object.entries(afterRestart).filter(([k]) => ["requests","served","failed","credits","tokens"].includes(k))),
  platforms: afterRestart.platforms.map((p) => ({ key: p.key, displayName: p.displayName, requests: p.requests, credits: p.credits, tokens: p.tokens.total, share: p.share })),
  today,
  ledger: join(home, ".dsh-pool-usage.json"),
}, null, 2));
