#!/usr/bin/env node
// check-pool-core.mjs —— 池内核运行时断言（不是静态 grep，是真 import 真跑）。
//
// 用法: node scripts/check-pool-core.mjs
//
// 为什么要有它：池的先后顺序全靠三条看不见的规则——
//   ① extractCredits 认出 expiring 之后把 expiryMs 拉近到当日午夜；
//   ② orderedRoutesFor 按「到期时间 → priority → 注册序」排序（最早的先烧）；
//   ③ 任务粘性（latch）只能在同一档内部换先后，不得越过更早到期或还有当日余额的路由。
// 这两条用 grep 断言不出来（改一个 `??` 成 `||` 照样过静态检查），只能跑。
// 全部用假路由注入，不碰网络、不碰真实凭据，可在 CI 直接跑。
import {
  refreshPoolCredits,
  resolvePoolModelGroup,
  poolRouteCredits,
  registerPoolRoute,
  orderedRoutesFor,
  setLatch,
  clearBreakers,
  poolStatusDocument,
  routeConsumptionOrder,
  mergedModelGroups,
  routeModelDiagnostics,
  creditBalanceReport,
  noteRouteFailure,
  accountRestrictedLeftMs,
  noteModelAccessDenied,
  noteContentRefusal,
  clearContentRefusal,
  noteRouteServed,
  noteRouteSuccess,
  routePerfSnapshot,
  orderRoutesForGroup,
  breakerSnapshot,
  breakerReport,
  expiringToday,
  inflightReleasePlan,
  openWindowPlan,
  acquireRouteOpenWindow,
  openWindowCountOf,
  openWindowStampsOf,
  poolLogPath,
  routeOpenWindows,
  routeWindowWaitMs,
  seedRouteOpenWindowFromLog,
  parseRetryAfterMs,
  retryAfterFromText,
} from "../lib/shared/pool.js";
import { HIDE_ALL_SENTINEL } from "../lib/shared/hidden.js";
import { writeRegistryEntry, rollRegistryExpiry, registryExpiry, registryStatus } from "../lib/shared/expiry-registry.js";
import { configureDshHome, dshHomeDir, dshHomePath, dshHomeStatus, tryDshHomeDir } from "../lib/shared/dsh-home.js";
import { isoToLocalText, couponLocalMs } from "../lib/providers/pool/routes-builtin.js";
import { createQuotaScanner, looksLikeUpstreamRejection, refusalScope, streamQuotaError, xiaohuanxiongRateLimitScope, streamRateLimitScope } from "../lib/providers/pool/classifier.js";
import { xiaohuanxiongClientHeaders, xiaohuanxiongOpenWindow } from "../lib/providers/xiaohuanxiong/index.js";
import { noteCreditObservation, usageDocument } from "../lib/shared/usage.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 自检封闭性：把 DSH 家目录指到临时目录 —— 否则账本 / 日志会落到仓库里（.dsh-unresolved）。
// 必须写在任何断言之前：usage.js / pool.js 都是**调用时**才解析家目录的。
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), "dsh-check-home-"));
// 自检封闭性：屏蔽操作员本机 pool-burn-first.json 覆盖层（ee4026d 之后顺序断言必须不受本地配置干扰）
process.env.DSH_POOL_BURN_FIRST_DISABLE = "1";
// 自检封闭性：同样屏蔽操作员本机 pool-expiry-real.json（ux-v55 的登记断言自带临时文件）
process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "1";

function fsExists(target) {
  try { statSync(target); return true; } catch { return false; }
}

let failed = 0;
function ok(label, cond, extra) {
  if (cond) {
    console.log("[core] ok: " + label);
    return;
  }
  failed += 1;
  console.error("[core] FAIL: " + label + "  " + (extra === undefined ? "" : JSON.stringify(extra)));
}

// 依赖「仍有余额且尚未过期」的排序测试不应在某个自然日后失效。
const baseDay = Date.now();
const futureDate = days => new Date(baseDay + days * 86400_000).toISOString();
const EXPIRE_AT = futureDate(1);
const TIE_END = futureDate(16);
const PLAN_END = futureDate(20);
const MODEL = "deepseek-v4.1-flash";

function fakeRoute(key, priority, creditsDoc) {
  return {
    key,
    kind: "fake",
    providerId: "fake-" + key,
    channelId: "fake-" + key,
    displayName: key,
    priority,
    chatUrl: () => "http://127.0.0.1/",
    token: async () => "test-token",
    models: () => [{ id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"], reasoning: false }],
    hidden: () => [],
    status: async () => ({ status: "signed-in" }),
    credits: async () => creditsDoc,
  };
}

const releaseCodearts = registerPoolRoute(fakeRoute("codearts", 3, {
  status: "signed-in",
  credits: { remaining: 5276.35, total: 5600, expiring: 70.03, expiringAt: EXPIRE_AT, endTime: PLAN_END },
}));
const releaseTrae = registerPoolRoute(fakeRoute("trae", 1, {
  status: "signed-in",
  credits: { remaining: 1800, total: 2000, endTime: TIE_END },
}));
const releaseQoder = registerPoolRoute(fakeRoute("qoder", 2, {
  status: "signed-in",
  // expiring 显式为 0 的账号不该把自己标成「有当日桶」。
  credits: { accounts: [{ remain: 50, expiring: 0, endTime: PLAN_END }, { remain: 10 }] },
}));

await refreshPoolCredits({ force: true });

// ① 当日桶存在 → expiring 透出，expiryMs 跟着拉近
const codearts = poolRouteCredits("codearts");
ok("expiring 透出", codearts?.expiring === 70.03, codearts?.expiring);
ok("expiringAtMs 解析", codearts?.expiringAtMs === Date.parse(EXPIRE_AT), codearts?.expiringAtMs);
ok("expiryMs=当日午夜而非套餐期末", codearts?.expiryMs === Date.parse(EXPIRE_AT), new Date(codearts?.expiryMs ?? 0).toISOString());

// ② 没有当日桶 → 保持套餐期末，行为与 ux-v13 一致
const trae = poolRouteCredits("trae");
ok("无当日桶 expiryMs=套餐期末", trae?.expiryMs === Date.parse(TIE_END) && trae?.expiring === undefined, trae);

// ③ expiring=0 不能被当成「有当日桶」
const qoder = poolRouteCredits("qoder");
ok("accounts expiring=0 视为无当日桶", qoder?.expiring === undefined && qoder?.expiryMs === Date.parse(PLAN_END), { expiring: qoder?.expiring, expiryMs: qoder?.expiryMs });

// ④ 排序：还有当日余额的路由排最前
clearBreakers();
const plain = orderedRoutesFor(MODEL, {}).map((item) => item.routeKey);
ok("无 latch：当日过期路由排第一", plain[0] === "codearts", plain);

// ⑤ latch 让位：粘性不得越过还有当日余额的路由
setLatch(MODEL, "qoder");
const latched = orderedRoutesFor(MODEL, {}).map((item) => item.routeKey);
ok("latch 让位给当日额度", latched[0] === "codearts", latched);
// ux-v36：粘性也不得越过「到期更早」的路由。这里 qoder 是 12-03 到期、trae 是 11-30 到期，
// 于是 latch 只能贴在 trae 后面 —— 否则晚到期的先烧、早到期的先作废，正好反过来。
ok("latch 不得越过更早到期的路由", latched[1] === "trae" && latched[2] === "qoder", latched);

// ⑤b ux-v36：同一档（到期时间与 priority 都相同，只有注册序不同）之间粘性仍然生效。
// 真机上这就是「同为 11-30 到期、priority 都是 1 的 trae / trae2」之间来回钉住。
// ux-v47：kind 必须独立成 "fake-tie"，否则 tie-a/tie-b 会和上面的 trae(1800) 落进
// 同一个均衡档（同 kind + 同 11-30 + 同 priority 1），余额差 1700>300，粘性被均衡压住。
const releaseTieA = registerPoolRoute({
  ...fakeRoute("tie-a", 1, {
    status: "signed-in",
    credits: { remaining: 100, total: 100, endTime: TIE_END },
  }),
  kind: "fake-tie",
});
const releaseTieB = registerPoolRoute({
  ...fakeRoute("tie-b", 1, {
    status: "signed-in",
    credits: { remaining: 100, total: 100, endTime: TIE_END },
  }),
  kind: "fake-tie",
});
await refreshPoolCredits({ force: true, only: ["tie-a", "tie-b"] });
setLatch(MODEL, "tie-b");
const sameTier = orderedRoutesFor(MODEL, {}).map((item) => item.routeKey);
// ux-v47：同档内余额相同（100/100，差 0 ≤300）时均衡不换手，latch 仍能换先后。
// 但 trae 与 tie 同 expiry/priority、注册序更靠前，会稳定排在 tie 之前，故只断言相对序。
ok(
  "同档路由之间粘性仍生效",
  sameTier[0] === "codearts" &&
    sameTier.indexOf("tie-b") !== -1 &&
    sameTier.indexOf("tie-b") < sameTier.indexOf("tie-a"),
  sameTier,
);
releaseTieA();
releaseTieB();

// ⑤c ux-v36 真实形状回归（用户报的那一例）：workbuddy 两条 12-05 / 12-11 到期、priority 0，
// trae 11-30 到期、priority 1。latch 钉在 workbuddy2 上时，trae 必须仍然排在它前面 ——
// priority 更小只是「同档内的次序」，压不过「更早到期」。
const releaseWb2 = registerPoolRoute(fakeRoute("wb2", 0, {
  status: "signed-in",
  credits: { remaining: 1843, total: 2000, endTime: futureDate(22) },
}));
const releaseWb1 = registerPoolRoute(fakeRoute("wb1", 0, {
  status: "signed-in",
  credits: { remaining: 2284, total: 2400, endTime: futureDate(28) },
}));
await refreshPoolCredits({ force: true, only: ["wb1", "wb2"] });
setLatch(MODEL, "wb2");
const realShape = orderedRoutesFor(MODEL, {}).map((item) => item.routeKey);
ok("真实形状：11-30 的 trae 必须排在 12-05 的 wb2 之前", realShape.indexOf("trae") < realShape.indexOf("wb2") && realShape.indexOf("wb2") < realShape.indexOf("wb1"), realShape);
releaseWb2();
releaseWb1();

// ⑥ 开关关掉时保留 ux-v13 的旧行为（粘性压过一切）
setLatch(MODEL, "qoder");
const legacy = orderedRoutesFor(MODEL, { burnExpiringFirst: false }).map((item) => item.routeKey);
ok("burnExpiringFirst=false 保留旧粘性行为", legacy[0] === "qoder", legacy);

// ⑦ only：只刷指定路由。成功服务后如果 force 全池，10 条路由就是 10 次上游请求，
//    而那时只有刚服务过的那条余额真的变了。
let traeHits = 0;
const traeRoute = { ...fakeRoute("trae", 1, { status: "signed-in", credits: { remaining: 1, total: 2 } }) };
traeRoute.credits = async () => {
  traeHits += 1;
  return { status: "signed-in", credits: { remaining: 1, total: 2 } };
};
const releaseTrae2 = registerPoolRoute(traeRoute);
await refreshPoolCredits({ force: true, only: ["codearts"] });
ok("only 只刷指定路由", traeHits === 0, traeHits);
await refreshPoolCredits({ force: true });
ok("不带 only 时全刷", traeHits === 1, traeHits);
releaseTrae2();

// ⑧ 状态接口要能把这两个字段透出去（面板就是靠它们画「当日将过期」）
const doc = await poolStatusDocument({ refresh: false });
const row = (doc.pool?.routes ?? []).find((item) => item.key === "codearts");
ok("status 行带 expiring", row?.expiring === 70.03, row?.expiring);
ok("status 行带 expiringAt ISO", row?.expiringAt === EXPIRE_AT, row?.expiringAt);

// ⑨ 官方政策兜底：无上游逐包到期的 Trae / Gemini 也必须有有限 expiryMs。
function policyRoute(key, kind, creditsDoc) {
  const route = fakeRoute(key, 9, creditsDoc);
  route.kind = kind;
  return route;
}
const releaseTraePolicy = registerPoolRoute(policyRoute("trae-policy", "trae", {
  status: "signed-in",
  credits: { remaining: 10, total: 10 },
}));
const geminiPolicyRoute = policyRoute("gemini-policy", "gemini", { status: "ok" });
delete geminiPolicyRoute.credits;
geminiPolicyRoute.status = async () => ({ status: "ok" });
const releaseGeminiPolicy = registerPoolRoute(geminiPolicyRoute);
await refreshPoolCredits({ force: true, only: ["trae-policy", "gemini-policy"] });
const traePolicy = poolRouteCredits("trae-policy");
ok("Trae 无逐包到期时按官网政策估算", traePolicy?.expiryEstimated === true && Number.isFinite(traePolicy?.expiryMs), traePolicy);
const geminiPolicy = poolRouteCredits("gemini-policy");
ok("Gemini 无积分包时按 RPD 重置窗口估算", geminiPolicy?.expiryEstimated === true && Number.isFinite(geminiPolicy?.expiryMs), geminiPolicy);
releaseTraePolicy();
releaseGeminiPolicy();

// ⑩ 渠道级禁用哨兵（HIDE_ALL_SENTINEL）在池内核生效
const hiddenRoute = fakeRoute("disabled-wb", 0, { status: "signed-in", credits: { remaining: 9999, total: 9999 } });
hiddenRoute.hidden = () => [HIDE_ALL_SENTINEL];
const releaseHidden = registerPoolRoute(hiddenRoute);
const activeRoutes = orderedRoutesFor(MODEL, {}).map((item) => item.routeKey);
ok("HIDE_ALL_SENTINEL 禁用整条池路由", !activeRoutes.includes("disabled-wb"), activeRoutes);
releaseHidden();

// ux-v29：Trae 兜底 id 不再被白名单静默过滤 + 诊断能说出丢了谁
const releaseOfficial = registerPoolRoute({
  ...fakeRoute("trae-official", 1, { status: "signed-in", credits: { remaining: 5, total: 5 } }),
  models: () => [
    { id: "DeepSeek-V4-Flash-Official", name: "DeepSeek-V4-Flash Official", contextWindow: 1000, maxTokens: 100, input: ["text"] },
    { id: "Some-Unlisted-Model-XYZ", name: "Some Unlisted", contextWindow: 1000, maxTokens: 100, input: ["text"] },
  ],
});
const groups = mergedModelGroups({});
ok("Trae 兜底 Official id 进模型库", groups.some((g) => g.poolId === "deepseek-v4-flash-official"), groups.map((g) => g.poolId));
const diag = routeModelDiagnostics().find((d) => d.key === "trae-official");
ok("诊断记下被过滤的 id", diag?.rawModelCount === 2 && diag?.curatedModelCount === 1 && (diag?.droppedModels ?? []).includes("some-unlisted-model-xyz"), diag);
releaseOfficial();

// ux-v30：mergedModelGroups 每路由只调一次 models()，且注销清诊断
let modelCalls = 0;
const countingRoute = {
  ...fakeRoute("counting", 1, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => { modelCalls += 1; return [{ id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"] }]; },
};
const releaseCounting = registerPoolRoute(countingRoute);
modelCalls = 0;
mergedModelGroups({});
ok("mergedModelGroups 每路由只调一次 models()", modelCalls === 1, modelCalls);
const diagBefore = routeModelDiagnostics().find((d) => d.key === "counting");
ok("诊断里有 counting 路由", diagBefore?.rawModelCount === 1, diagBefore);
releaseCounting();
ok("注销后诊断不再有幽灵条目", !routeModelDiagnostics().some((d) => d.key === "counting"), routeModelDiagnostics().map((d) => d.key));

// ux-v31：非数组 models() 不得打挂整池（v1.0.4 回归：Set / 字符串 / 对象）
for (const bad of [new Set([{ id: MODEL }]), "nope", { a: 1 }]) {
  const off = registerPoolRoute({ ...fakeRoute("bad-models", 1, { status: "signed-in", credits: { remaining: 1 } }), models: () => bad });
  let threw = false;
  try { mergedModelGroups({}); } catch { threw = true; }
  ok("非数组 models() 不抛（" + Object.prototype.toString.call(bad) + "）", !threw);
  // Set 应被展开成 1 条，字符串 / 对象当空；无论如何不影响其他路由
  const diagBad = routeModelDiagnostics().find((d) => d.key === "bad-models");
  ok("非数组 models() 诊断条数合理", diagBad?.rawModelCount === (bad instanceof Set ? 1 : 0), diagBad);
  off();
}
// ux-v32：归一化展开本身抛错也不得打穿整池（迭代器中途抛 / getter 抛）
for (const [label, bad] of [
  ["迭代器中途抛", { [Symbol.iterator]: function* () { yield { id: MODEL }; throw new Error("mid-iteration"); } }],
  ["Symbol.iterator getter 抛", (() => { const o = {}; Object.defineProperty(o, Symbol.iterator, { get() { throw new Error("getter blew up"); } }); return o; })()],
  ["迭代器立即抛", { [Symbol.iterator]: () => { throw new Error("iterator blew up"); } }],
]) {
  const off = registerPoolRoute({ ...fakeRoute("bad-iterator", 1, { status: "signed-in", credits: { remaining: 1 } }), models: () => bad });
  let threw = false;
  try { mergedModelGroups({}); } catch { threw = true; }
  ok("抛错的迭代器不打挂整池（" + label + "）", !threw);
  const diagBad = routeModelDiagnostics().find((d) => d.key === "bad-iterator");
  ok("抛错的迭代器诊断记 0 条（" + label + "）", diagBad?.rawModelCount === 0, diagBad);
  off();
}
// droppedModels 上限 8 条
const manyUnlisted = Array.from({ length: 12 }, (_, i) => ({ id: "unlisted-" + i, name: "U" + i, contextWindow: 1000, maxTokens: 100, input: ["text"] }));
const offMany = registerPoolRoute({ ...fakeRoute("many-unlisted", 1, { status: "signed-in", credits: { remaining: 1 } }), models: () => manyUnlisted });
mergedModelGroups({});
const diagMany = routeModelDiagnostics().find((d) => d.key === "many-unlisted");
ok("droppedModels 上限 8 条", (diagMany?.droppedModels ?? []).length === 8 && diagMany?.rawModelCount === 12, diagMany);
offMany();
// hiddenModelCount 有读数
const offHidden = registerPoolRoute({ ...fakeRoute("hidden-one", 1, { status: "signed-in", credits: { remaining: 1 } }), hidden: () => [MODEL], models: () => [{ id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"] }, { id: "hy4flash-free", name: "Hy4 flash", contextWindow: 1000, maxTokens: 100, input: ["text"] }] });
mergedModelGroups({});
const diagHidden = routeModelDiagnostics().find((d) => d.key === "hidden-one");
ok("hiddenModelCount 计入被 hidden() 滤掉的模型", diagHidden?.hiddenModelCount === 1 && diagHidden?.rawModelCount === 2, diagHidden);
offHidden();

// ux-v47：同档同类路由的 300 分滞回均衡（trae/trae2 同到期时，差 >300 才换手）
function fakeBalanceRoute(key, priority, kind, holder) {
  return {
    key,
    kind,
    providerId: "bal-" + key,
    channelId: "bal-" + key,
    displayName: key,
    priority,
    chatUrl: () => "http://127.0.0.1/",
    token: async () => "test-token",
    models: () => [{ id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"] }],
    hidden: () => [],
    status: async () => ({ status: "signed-in" }),
    credits: async () => holder.doc,
  };
}
const BAL_END = futureDate(37);
const balA = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const balB = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const releaseBalA = registerPoolRoute(fakeBalanceRoute("bal-a", 1, "bal-trae", balA));
const releaseBalB = registerPoolRoute(fakeBalanceRoute("bal-b", 1, "bal-trae", balB));
await refreshPoolCredits({ force: true, only: ["bal-a", "bal-b"] });
const balOrder = () => orderedRoutesFor(MODEL, {}).map((item) => item.routeKey).filter((key) => key.startsWith("bal-"));

ok("ux-v47 同余额时保持注册序，不来回切", balOrder().join(",") === "bal-a,bal-b", balOrder());
balA.doc.credits.remaining = 1500;
await refreshPoolCredits({ force: true, only: ["bal-a"] });
ok("ux-v47 积分差 >300 换到积分多的一方", balOrder().join(",") === "bal-b,bal-a", balOrder());
ok("ux-v47 均衡状态可查（当前烧 bal-b）", creditBalanceReport().some((item) => item.routeKey === "bal-b"), creditBalanceReport());
balB.doc.credits.remaining = 1700;
await refreshPoolCredits({ force: true, only: ["bal-b"] });
ok("ux-v47 差 200 落在滞回带内不切回", balOrder().join(",") === "bal-b,bal-a", balOrder());
balB.doc.credits.remaining = 1100;
await refreshPoolCredits({ force: true, only: ["bal-b"] });
ok("ux-v47 反向差 >300 切回另一条", balOrder().join(",") === "bal-a,bal-b", balOrder());
// 跨渠道：到期时间与 priority 完全相同，但 kind 不同 —— 不得互相均衡
const balC = { doc: { status: "signed-in", credits: { remaining: 9000, total: 9000, endTime: BAL_END } } };
const releaseBalC = registerPoolRoute(fakeBalanceRoute("bal-c", 1, "bal-qoder", balC));
await refreshPoolCredits({ force: true, only: ["bal-c"] });
const balOrder2 = balOrder();
ok("ux-v47 跨渠道不混着均衡（bal-c 不抢 bal-trae 档的首位）", balOrder2.join(",") === "bal-a,bal-b,bal-c", balOrder2);
releaseBalC();
balB.doc.credits.remaining = 5000;
await refreshPoolCredits({ force: true, only: ["bal-b"] });
ok("ux-v47 差 3500 再次换到 bal-b", balOrder().join(",") === "bal-b,bal-a", balOrder());
const balOff = orderedRoutesFor(MODEL, { balanceCredits: false }).map((item) => item.routeKey).filter((key) => key.startsWith("bal-"));
ok("ux-v47 可关闭均衡（balanceCredits:false 回纯注册序）", balOff.join(",") === "bal-a,bal-b", balOff);

// ---- ux-v48：report 观测补齐 + 边界加固（Muse 复核建议） ----
// ① 没换过手的档也要出现在 creditBalanceReport（ux-v48 修复点）
const repA = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const repB = { doc: { status: "signed-in", credits: { remaining: 1800, total: 4000, endTime: BAL_END } } };
const releaseRepA = registerPoolRoute(fakeBalanceRoute("rep-a", 1, "bal-report", repA));
const releaseRepB = registerPoolRoute(fakeBalanceRoute("rep-b", 1, "bal-report", repB));
await refreshPoolCredits({ force: true, only: ["rep-a", "rep-b"] });
const repKeys = () => orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("rep-"));
const repOrder = repKeys();
ok("ux-v48 未换手的档也在 balance 报告里", creditBalanceReport().some((i) => i.routeKey === "rep-a"), creditBalanceReport());
ok("ux-v48 差值 200 ≤300 不换手，保持注册序", repOrder.join(",") === "rep-a,rep-b", repOrder);

// ② 差值恰好 =300 严格不切（滞回上沿，gap > 300 才切）
const exA = { doc: { status: "signed-in", credits: { remaining: 1700, total: 4000, endTime: BAL_END } } };
const exB = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const releaseExA = registerPoolRoute(fakeBalanceRoute("ex-a", 1, "bal-exact", exA));
const releaseExB = registerPoolRoute(fakeBalanceRoute("ex-b", 1, "bal-exact", exB));
await refreshPoolCredits({ force: true, only: ["ex-a", "ex-b"] });
const exKeys = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("ex-"));
ok("ux-v48 差值恰好=300 严格不切", exKeys.join(",") === "ex-a,ex-b", exKeys);
releaseExA(); releaseExB();

// ③ 3 路由档：换手后其余保持相对注册序
const triA = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const triB = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const triC = { doc: { status: "signed-in", credits: { remaining: 5000, total: 4000, endTime: BAL_END } } };
const releaseTriA = registerPoolRoute(fakeBalanceRoute("tri-a", 1, "bal-tri", triA));
const releaseTriB = registerPoolRoute(fakeBalanceRoute("tri-b", 1, "bal-tri", triB));
const releaseTriC = registerPoolRoute(fakeBalanceRoute("tri-c", 1, "bal-tri", triC));
await refreshPoolCredits({ force: true, only: ["tri-a", "tri-b", "tri-c"] });
const triKeys = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("tri-"));
ok("ux-v48 3 路由档换手后其余保序", triKeys.join(",") === "tri-c,tri-a,tri-b", triKeys);
releaseTriA(); releaseTriB(); releaseTriC();

// ④ expiry 不同 / priority 不同 → 分属不同档，不互相均衡（保持注册序）
const dA = { doc: { status: "signed-in", credits: { remaining: 100, total: 4000, endTime: BAL_END } } };
const dB = { doc: { status: "signed-in", credits: { remaining: 9000, total: 4000, endTime: futureDate(38) } } };
const releaseDA = registerPoolRoute(fakeBalanceRoute("diff-a", 1, "bal-diff", dA));
const releaseDB = registerPoolRoute(fakeBalanceRoute("diff-b", 1, "bal-diff", dB));
await refreshPoolCredits({ force: true, only: ["diff-a", "diff-b"] });
const diffExp = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("diff-"));
ok("ux-v48 expiry 不同不混算（保持注册序）", diffExp.join(",") === "diff-a,diff-b", diffExp);
releaseDA(); releaseDB();
const pA = { doc: { status: "signed-in", credits: { remaining: 100, total: 4000, endTime: BAL_END } } };
const pB = { doc: { status: "signed-in", credits: { remaining: 9000, total: 4000, endTime: BAL_END } } };
const releasePA = registerPoolRoute(fakeBalanceRoute("prio-a", 1, "bal-prio", pA));
const releasePB = registerPoolRoute(fakeBalanceRoute("prio-b", 2, "bal-prio", pB));
await refreshPoolCredits({ force: true, only: ["prio-a", "prio-b"] });
const diffPri = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("prio-"));
ok("ux-v48 priority 不同不混算（保持注册序）", diffPri.join(",") === "prio-a,prio-b", diffPri);
releasePA(); releasePB();

// ⑤ 块内余额非有限 → 整块跳过不猜，保持注册序
const nfA = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const nfB = { doc: { status: "signed-out" } }; // 无 credits.remaining
const releaseNfA = registerPoolRoute(fakeBalanceRoute("nf-a", 1, "bal-nf", nfA));
const releaseNfB = registerPoolRoute(fakeBalanceRoute("nf-b", 1, "bal-nf", nfB));
await refreshPoolCredits({ force: true, only: ["nf-a", "nf-b"] });
const nfKeys = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("nf-"));
ok("ux-v48 块内余额非有限整块跳过", nfKeys.join(",") === "nf-a,nf-b", nfKeys);
releaseNfA(); releaseNfB();

// ⑥ latch + 均衡联动：latch 播种 A，B 多 >300 切走 B，下一轮不再切回
const lkA = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const lkB = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const releaseLkA = registerPoolRoute(fakeBalanceRoute("lk-a", 1, "bal-lk", lkA));
const releaseLkB = registerPoolRoute(fakeBalanceRoute("lk-b", 1, "bal-lk", lkB));
await refreshPoolCredits({ force: true, only: ["lk-a", "lk-b"] });
setLatch(MODEL, "lk-a");
const lk1 = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("lk-"));
ok("ux-v48 latch 播种 A 后 B 多>300 切走 B", lk1[0] === "lk-b", lk1);
const lk2 = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("lk-"));
ok("ux-v48 切到 B 后下一轮不切回（滞回收敛）", lk2[0] === "lk-b", lk2);
releaseLkA(); releaseLkB();

// ⑦ unregisterPoolRoute 清掉该档的均衡记忆
const repAfter = creditBalanceReport().filter((i) => i.routeKey === "rep-a");
ok("ux-v48 注销当前首选后该档从报告消失", repAfter.length === 1, creditBalanceReport());
releaseRepA();
const repGone = creditBalanceReport().filter((i) => i.routeKey === "rep-a");
ok("ux-v48 注销后 balanceCurrent 清记忆", repGone.length === 0, creditBalanceReport());

// ---- ux-v49：Muse 复核补测（精确回归 + report 过滤 + 反向分支） ----
// ① 精确回归：3 路由档，latch 播种到非锚点，均衡锚点仍排在 latch 前面
//    （ux-v48 真 bug 的精确复现：floor 在同档非锚点路由处提前 break，把 latch 插到锚点前）
const rgA = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const rgB = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const rgC = { doc: { status: "signed-in", credits: { remaining: 5000, total: 4000, endTime: BAL_END } } };
const releaseRgA = registerPoolRoute(fakeBalanceRoute("rg-a", 1, "bal-reg", rgA));
const releaseRgB = registerPoolRoute(fakeBalanceRoute("rg-b", 1, "bal-reg", rgB));
const releaseRgC = registerPoolRoute(fakeBalanceRoute("rg-c", 1, "bal-reg", rgC));
await refreshPoolCredits({ force: true, only: ["rg-a", "rg-b", "rg-c"] });
orderedRoutesFor(MODEL, {}); // 先跑一次，均衡把 rg-c 设为锚点
setLatch(MODEL, "rg-a"); // latch 播种到非锚点
const regKeys = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("rg-"));
ok("ux-v49 3 路由档 latch 播种非锚点，均衡锚点仍排前（bug 回归）", regKeys.join(",") === "rg-c,rg-a,rg-b", regKeys);
releaseRgA(); releaseRgB(); releaseRgC();

// ② report 过滤单条档：同档注销到只剩 1 条后，该档从 report 消失（无均衡意义）
const sA = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const sB = { doc: { status: "signed-in", credits: { remaining: 1800, total: 4000, endTime: BAL_END } } };
const releaseSA = registerPoolRoute(fakeBalanceRoute("sg-a", 1, "bal-single", sA));
const releaseSB = registerPoolRoute(fakeBalanceRoute("sg-b", 1, "bal-single", sB));
await refreshPoolCredits({ force: true, only: ["sg-a", "sg-b"] });
orderedRoutesFor(MODEL, {});
ok("ux-v49 两条同档时进 report", creditBalanceReport().some((i) => i.routeKey === "sg-a"), creditBalanceReport());
releaseSB(); // 注销非首选，档内只剩 1 条
ok("ux-v49 档内只剩 1 条后从 report 过滤掉", !creditBalanceReport().some((i) => i.routeKey.startsWith("sg-")), creditBalanceReport());
releaseSA();

// ③ 反向分支：balancedTo === latch 时粘性不被跳过（不崩，首位是均衡锚点 = latch）
const vkA = { doc: { status: "signed-in", credits: { remaining: 2000, total: 4000, endTime: BAL_END } } };
const vkB = { doc: { status: "signed-in", credits: { remaining: 1000, total: 4000, endTime: BAL_END } } };
const releaseVkA = registerPoolRoute(fakeBalanceRoute("vk-a", 1, "bal-vk", vkA));
const releaseVkB = registerPoolRoute(fakeBalanceRoute("vk-b", 1, "bal-vk", vkB));
await refreshPoolCredits({ force: true, only: ["vk-a", "vk-b"] });
orderedRoutesFor(MODEL, {}); // 均衡选 vk-a 为锚点
setLatch(MODEL, "vk-a"); // latch 设在锚点上 → balancedTo === latch
const vkKeys = orderedRoutesFor(MODEL, {}).map((i) => i.routeKey).filter((k) => k.startsWith("vk-"));
ok("ux-v49 balancedTo===latch 时粘性正常生效", vkKeys.join(",") === "vk-a,vk-b", vkKeys);
releaseVkA(); releaseVkB();

// ux-v51：上游新上架的 3 个真新模型必须过白名单（否则被静默丢弃），老一代存量仍按原样滤掉。
const releaseNew = registerPoolRoute({
  ...fakeRoute("new-models", 1, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => [
    { id: "glm-5.4", name: "GLM-5.4", contextWindow: 1000000, maxTokens: 32768, input: ["text"] },
    { id: "qwen4-max", name: "Qwen4-Max", contextWindow: 1000000, maxTokens: 200000, input: ["text"] },
    { id: "kimi-k3.1-pro-highspeed", name: "Kimi-K3.1-Pro-Highspeed", contextWindow: 1000000, maxTokens: 200000, input: ["text"] },
    { id: "glm-5.2", name: "GLM-5.2", contextWindow: 1000000, maxTokens: 64000, input: ["text"] },
    { id: "minimax-m2.7", name: "MiniMax-M2.7", contextWindow: 200000, maxTokens: 48000, input: ["text"] },
    { id: "kimi-k2.8-preview", name: "Kimi-K2.8-Preview", contextWindow: 1000000, maxTokens: 64000, input: ["text"] },
  ],
});
const newGroups = mergedModelGroups({});
const newIds = new Set(newGroups.map((g) => g.poolId));
ok("ux-v51 glm-5.4 过白名单", newIds.has("glm-5.4"), [...newIds].filter((x) => x.startsWith("glm")));
ok("ux-v51 qwen4-max 过白名单", newIds.has("qwen4-max"), [...newIds].filter((x) => x.startsWith("qwen")));
ok("ux-v51 kimi-k3.1-pro-highspeed 过白名单", newIds.has("kimi-k3.1-pro-highspeed"), [...newIds].filter((x) => x.startsWith("kimi")));
const diagNew = routeModelDiagnostics().find((d) => d.key === "new-models");
ok("ux-v51 老一代存量仍被滤掉（glm-5.2 / minimax-m2.7 / kimi-k2.8-preview）",
  diagNew?.rawModelCount === 6 && diagNew?.curatedModelCount === 3
  && ["glm-5.2", "minimax-m2.7", "kimi-k2.8-preview"].every((id) => (diagNew?.droppedModels ?? []).includes(id)), diagNew);
// ux-v52：上游指针别名（qoder 的 qmodel_latest / gmodel_latest）凭 display name 合并进白名单组。
// 真机里这两个 id 没在 CURATED_MODELS 点名，却没出现在 droppedModels —— 唯一解释是 curatedKeyOf
// 的名称模糊匹配（candidate.name === "Qwen4-Max" / "GLM-5.4"）让它被吸进 qwen4-max / glm-5.4 组。
// 上游哪天把 display name 改了，这两个别名会悄悄重新掉出池，所以用断言钉死这个行为。
const releaseAlias = registerPoolRoute({
  ...fakeRoute("alias-models", 2, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => [
    { id: "qmodel_latest", name: "Qwen4-Max", contextWindow: 1000000, maxTokens: 200000, input: ["text"] },
    { id: "gmodel_latest", name: "GLM-5.4", contextWindow: 1000000, maxTokens: 32768, input: ["text"] },
    { id: "stranger_alias", name: "Some Random Model", contextWindow: 1000, maxTokens: 100, input: ["text"] },
  ],
});
const aliasGroups = mergedModelGroups({});
const qwenGroup = aliasGroups.find((g) => g.poolId === "qwen4-max");
const glmGroup = aliasGroups.find((g) => g.poolId === "glm-5.4");
const aliasCandIds = (group) => {
  if (!group) return [];
  const out = [];
  for (const list of group.candidates.values()) for (const c of list ?? []) out.push(c.id);
  return out;
};
ok("ux-v52 qmodel_latest 凭名称合并进 qwen4-max 组",
  qwenGroup && aliasCandIds(qwenGroup).includes("qmodel_latest"), aliasCandIds(qwenGroup));
ok("ux-v52 gmodel_latest 凭名称合并进 glm-5.4 组",
  glmGroup && aliasCandIds(glmGroup).includes("gmodel_latest"), aliasCandIds(glmGroup));
ok("ux-v52 合并后别名不再作为独立 poolId 出现",
  !aliasGroups.some((g) => ["qmodel_latest", "gmodel_latest"].includes(g.poolId)),
  aliasGroups.map((g) => g.poolId));
const diagAlias = routeModelDiagnostics().find((d) => d.key === "alias-models");
ok("ux-v52 已合并的别名不出现在 droppedModels（只有陌生名 stranger_alias 被滤）",
  diagAlias && !["qmodel_latest", "gmodel_latest"].some((id) => (diagAlias.droppedModels ?? []).includes(id))
  && (diagAlias.droppedModels ?? []).includes("stranger_alias"), diagAlias);
releaseAlias();

// ux-v53：别名合并改成按 id 钉死（ID_ALIASES），不再只靠 display name 模糊匹配。
// 上游把 display name 改掉的场景：名称归一化已经匹配不上，但 id 别名仍能把候选并进白名单组。
// 这正是 ux-v52 那 4 条断言的盲区——fixture 写死当前 display name，上游改名后测试照样全过。
const releaseRenamed = registerPoolRoute({
  ...fakeRoute("renamed-alias", 2, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => [
    { id: "qmodel_latest", name: "Qwen-4-Max-Latest-Pointer", contextWindow: 1000000, maxTokens: 200000, input: ["text"] },
    { id: "gmodel_latest", name: "GLM-5.4-Exclusive-New", contextWindow: 1000000, maxTokens: 32768, input: ["text"] },
    // 归一化不跨词：多一段 "Preview" 就是另一个名字，不该被并进 qwen4-max。
    { id: "qwen4-max-preview", name: "Qwen4-Max Preview", contextWindow: 1000000, maxTokens: 200000, input: ["text"] },
  ],
});
const renamedGroups = mergedModelGroups({});
const renamedQwen = renamedGroups.find((g) => g.poolId === "qwen4-max");
const renamedGlm = renamedGroups.find((g) => g.poolId === "glm-5.4");
const renamedIds = (group) => {
  const out = [];
  for (const list of group?.candidates?.values?.() ?? []) for (const c of list ?? []) out.push(c.id);
  return out;
};
ok("ux-v53 上游改 display name 后 qmodel_latest 仍凭 ID 别名并入 qwen4-max",
  renamedQwen && renamedIds(renamedQwen).includes("qmodel_latest"), renamedIds(renamedQwen));
ok("ux-v53 上游改 display name 后 gmodel_latest 仍凭 ID 别名并入 glm-5.4",
  renamedGlm && renamedIds(renamedGlm).includes("gmodel_latest"), renamedIds(renamedGlm));
const renamedPoolIds = renamedGroups.map((g) => g.poolId);
ok("ux-v53 mergedModelGroups 输出 poolId 无重复（唯一性不变量，与注册顺序无关）",
  renamedPoolIds.length === new Set(renamedPoolIds).size, renamedPoolIds);
ok("ux-v53 名称变体 Qwen4-Max Preview 不并进 qwen4-max（归一化不跨词）",
  !renamedIds(renamedQwen).includes("qwen4-max-preview")
  && (routeModelDiagnostics().find((d) => d.key === "renamed-alias")?.droppedModels ?? []).includes("qwen4-max-preview"),
  routeModelDiagnostics().find((d) => d.key === "renamed-alias"));

// ux-v61：qoder 的 DeepSeek-Flash（dfmodel，0.1×）必须归到 deepseek-v4.1-flash 组。
// 旧别名指到裸名 deepseek-v4-flash，白名单只收 deepseek-v4-flash-official，于是整档被丢。
const releaseQoderFlash = registerPoolRoute({
  ...fakeRoute("qoder-flash", 2, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => [
    { id: "dfmodel", name: "DeepSeek-Flash", contextWindow: 1000000, maxTokens: 200000, input: ["text"] },
  ],
});
const qoderFlashGroups = mergedModelGroups({});
const dsFlashGroup = qoderFlashGroups.find((g) => g.poolId === "deepseek-v4.1-flash");
const dsFlashIds = [];
for (const list of dsFlashGroup?.candidates?.values?.() ?? []) for (const c of list ?? []) dsFlashIds.push(String(c.id).toLowerCase());
ok("ux-v61 qoder DeepSeek-Flash（dfmodel）并入 deepseek-v4.1-flash", dsFlashIds.includes("dfmodel"), dsFlashIds);
ok("ux-v61 dfmodel 不再出现在 droppedModels", !(routeModelDiagnostics().find((d) => d.key === "qoder-flash")?.droppedModels ?? []).includes("dfmodel"), routeModelDiagnostics().find((d) => d.key === "qoder-flash"));
releaseQoderFlash();

// ux-v62：WorkBuddy 直出 minimax-m4，Qoder 用 mmodel_latest 指针指向同一档。
// Qoder 条目故意使用漂移后的 display name，确保合并依赖 ID_ALIASES 而不是名称模糊匹配。
const releaseM4WorkBuddy = registerPoolRoute({
  ...fakeRoute("m4-workbuddy", 2, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => [
    { id: "minimax-m4", name: "MiniMax-M4", contextWindow: 1000000, maxTokens: 64000, input: ["text"] },
    { id: "auto", name: "Auto", contextWindow: 1000000, maxTokens: 64000, input: ["text"] },
  ],
});
const releaseM4Qoder = registerPoolRoute({
  ...fakeRoute("m4-qoder", 2, { status: "signed-in", credits: { remaining: 1, total: 1 } }),
  models: () => [
    { id: "mmodel_latest", name: "MiniMax-M4-Latest-Pointer", contextWindow: 1000000, maxTokens: 64000, input: ["text"] },
    { id: "auto", name: "Auto", contextWindow: 1000000, maxTokens: 64000, input: ["text"] },
  ],
});
const m4Groups = mergedModelGroups({});
const m4Group = m4Groups.find((g) => g.poolId === "minimax-m4");
const m4CandidateIds = [];
for (const list of m4Group?.candidates?.values?.() ?? []) for (const c of list ?? []) m4CandidateIds.push(String(c.id).toLowerCase());
ok("ux-v62 WorkBuddy minimax-m4 与 Qoder mmodel_latest 并入同一选择器模型",
  m4Group && m4CandidateIds.includes("minimax-m4") && m4CandidateIds.includes("mmodel_latest"), m4CandidateIds);
ok("ux-v62 mmodel_latest 不再作为独立 poolId 出现",
  !m4Groups.some((g) => g.poolId === "mmodel_latest"), m4Groups.map((g) => g.poolId));
const diagM4Wb = routeModelDiagnostics().find((d) => d.key === "m4-workbuddy");
const diagM4Qoder = routeModelDiagnostics().find((d) => d.key === "m4-qoder");
ok("ux-v62 两个渠道的 M4 均通过白名单且 auto 仍被过滤",
  diagM4Wb?.curatedModelCount === 1 && diagM4Qoder?.curatedModelCount === 1
  && !(diagM4Wb?.droppedModels ?? []).includes("minimax-m4")
  && !(diagM4Qoder?.droppedModels ?? []).includes("mmodel_latest")
  && (diagM4Wb?.droppedModels ?? []).includes("auto")
  && (diagM4Qoder?.droppedModels ?? []).includes("auto"),
  { workbuddy: diagM4Wb, qoder: diagM4Qoder });
releaseM4WorkBuddy();
releaseM4Qoder();

releaseRenamed();

releaseNew();

releaseRepB();
releaseBalA();
releaseBalB();

releaseCodearts();
releaseTrae();
releaseQoder();

// ux-v54：两处「面板像坏了」的真因回归闸。
// ① 状态快照 broken 之前直接摊 breakers.entries()，不看 TTL：一条路由熔断后若不再被探测
//    （当前模型不在它候选里），20 秒的 capacity 冷却能在面板上挂几个小时，看着像永远熔断。
// ② CodeArts 把 package_credit_expiring_amount（套餐期末 12-03 才作废的整包余额）一律盖成
//    今天 16:00Z，当日桶判据因此成立 → 抢队首 → 11-30 到期的 trae/trae2 永远烧不到。
clearBreakers();
noteRouteFailure("snapshot-now", "capacity");
const snapNow = breakerSnapshot();
ok("ux-v54 未过期的熔断条目进状态快照", snapNow.some((b) => b.key === "snapshot-now" && b.kind === "capacity"), snapNow);
const snapLater = breakerSnapshot(Date.now() + 21_000);
ok("ux-v54 已过期的熔断条目不进状态快照", !snapLater.some((b) => b.key === "snapshot-now"), snapLater);
ok("ux-v54 快照顺手清掉过期条目", !breakerSnapshot().some((b) => b.key === "snapshot-now"), breakerSnapshot());
clearBreakers();

const uxNow = Date.now();
const shNow = new Date(uxNow + 8 * 3600_000);
const todayEnd = Date.UTC(shNow.getUTCFullYear(), shNow.getUTCMonth(), shNow.getUTCDate()) + 16 * 3600_000;
ok("ux-v54 今天到期的 expiring 算当日桶", expiringToday({ expiring: 100, expiringAtMs: todayEnd }, uxNow) === true);
ok("ux-v54 套餐期末到期不算当日桶",
  expiringToday({ expiring: 4774.54, expiringAtMs: todayEnd + 5 * 86400_000 }, uxNow) === false);
ok("ux-v54 无 expiringAt 的 expiring 不算当日桶", expiringToday({ expiring: 100 }, uxNow) === false);


// ── qoder 10605 / isQueued 守卫（ee4026d，s001 裁决加）────────────────
// 用源码契约断言，不动态 import qoder 模块（它拉 @earendil-works/pi-ai 重依赖，check 该封闭）。
// 若有人把 isQueuedRejection 的正则改漏 10605、或池分类器不再把 capacity 短路出来，CI 直接红。
const qSrc = readFileSync(new URL("../lib/providers/qoder/index.js", import.meta.url), "utf8");
const classifierSrc = readFileSync(new URL("../lib/drivers/errors.js", import.meta.url), "utf8");
ok("ee4026d: isQueuedRejection 正则含 10605", /\/10605\|/.test(qSrc) || qSrc.includes("10605"), "qoder index missing 10605 token");
ok("ee4026d: isQueuedRejection 正则含 isQueued", qSrc.includes("isQueued"), "qoder index missing isQueued token");
ok("ee4026d: isQueuedRejection 出口映射 capacity", /return\s+['"]capacity['"]/.test(qSrc) || qSrc.includes('"capacity"'), "qoder index not returning capacity");
ok("ee4026d: 池分类器保留 capacity 分类通道", classifierSrc.includes("capacity"), "classifier missing capacity branch");
ok("ee4026d: 池侧 capacity TTL=20000（BREAKER_TTL_MS）", /capacity\s*:\s*20_?000|capacity\s*:\s*20000/.test(readFileSync(new URL("../lib/core/circuit-breaker.js", import.meta.url), "utf8")));


// ── ux-v55：操作员登记的真实到期覆盖政策估算 + 签到滚动 +1 天 ──────────
// trae/qoder 上游不返逐包到期，面板以前一律显示「当前自然月末」估算，把 dd（12/11）
// 和特依安（2027/01/09）当成同一天。登记值必须覆盖估算、标非估算来源，并且 credited>0 后 +1 天。
{
  const tmp = mkdtempSync(join(tmpdir(), "dsh-reg-"));
  const regFile = join(tmp, "pool-expiry-real.json");
  process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "";
  process.env.DSH_POOL_EXPIRY_REGISTRY = regFile;
  const mk = (key) => ({
    key, kind: "trae", providerId: key, channelId: key, displayName: key, priority: 1,
    chatUrl: () => "http://127.0.0.1/", token: async () => "t",
    models: () => [{ id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"], reasoning: false }],
    hidden: () => [], status: async () => ({ status: "signed-in" }),
    credits: async () => ({ status: "signed-in", credits: { remaining: 1000, total: 2000 } }),
  });
  const relReg = registerPoolRoute(mk("trae-reg-test"));
  const relNo = registerPoolRoute(mk("trae-noreg-test"));
  const upstreamMs = Date.parse(futureDate(40));
  const relUpstream = registerPoolRoute({
    ...mk("trae-upstream-test"),
    credits: async () => ({
      status: "signed-in",
      credits: { remaining: 1000, total: 2000, accounts: [{ remain: 50, endTimeMs: upstreamMs }] },
    }),
  });
  const expAt = futureDate(49);
  writeRegistryEntry("trae-reg-test", { expiryAt: expAt, note: "特依安，大学生认证奖励", source: "screenshot" });
  writeRegistryEntry("trae-upstream-test", { expiryAt: expAt, note: "旧手工登记不应覆盖真实上游", source: "screenshot" });
  await refreshPoolCredits({ force: true });
  const cReg = poolRouteCredits("trae-reg-test");
  ok("ux-v55 登记值覆盖政策估算", cReg && cReg.expiryMs === Date.parse(expAt), cReg);
  ok("ux-v55 登记路由标非估算", cReg && cReg.expiryEstimated === false && cReg.expirySource === "operator-registry", cReg);
  const cUp = poolRouteCredits("trae-upstream-test");
  ok("真实上游逐包到期优先于操作员登记", cUp && cUp.expiryMs === upstreamMs && cUp.expirySource !== "operator-registry", cUp);
  const cNo = poolRouteCredits("trae-noreg-test");
  ok("ux-v55 未登记路由仍走政策估算", cNo && cNo.expiryEstimated === true && cNo.expirySource === "official-policy", cNo);
  const rolled = rollRegistryExpiry("trae-reg-test", 1);
  ok("ux-v55 签到滚动 +1 天", rolled && rolled.expiryAt === new Date(Date.parse(expAt) + 86400000).toISOString(), rolled);
  await refreshPoolCredits({ force: true });
  const cAfter = poolRouteCredits("trae-reg-test");
  ok("ux-v55 滚动后池读到新到期", cAfter && cAfter.expiryMs === Date.parse(expAt) + 86400000, cAfter);
  ok("ux-v55 registryExpiry 读回与盘一致", registryExpiry("trae-reg-test")?.expiryMs === Date.parse(expAt) + 86400000);
  relReg();
  relNo();
  relUpstream();
  process.env.DSH_POOL_EXPIRY_REGISTRY = "";
  process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "1";
  try { rmSync(tmp, { recursive: true, force: true }); } catch {}
}

// ── 百炼代金券 UTC→北京时间 (+08:00) 转换 ─────────────────────────────────
{
  ok("isoToLocalText 将 UTC Z 转成北京时间 YYYY-MM-DD HH:mm",
    isoToLocalText("2027-10-18T06:00:00Z") === "2027-10-18 14:00",
    isoToLocalText("2027-10-18T06:00:00Z"));
  ok("couponLocalMs 将北京时间还原为同一 UTC 毫秒",
    couponLocalMs("2027-10-18 14:00") === Date.parse("2027-10-18T06:00:00Z"),
    couponLocalMs("2027-10-18 14:00"));
}

// ── ux-v56：闸门槽位归还判据（abort ≠ 被打断）──────────────────────────
// 11-29 实测：codearts 100 次 route-inflight-ghost，每一条都紧跟在 served 200 之后。
// 原因是宿主读到 [DONE] 就关连接，res 的 'close' 先于 res.end() 到达 → controller.abort()
// → 旧判据把成功交付当中断，槽位延迟 15–30s 归还，maxInflight=2 自我锁死。
{
  const p = inflightReleasePlan;
  ok("ux-v56 无闸门路由立即归还（ghost 只是空转定时器）",
    p({ gated: false, aborted: true, streamEnded: false }).action === "release", p({ gated: false }));
  ok("ux-v56 有闸门未中断立即归还",
    p({ gated: true, aborted: false, streamEnded: false }).action === "release");
  ok("ux-v56 流已跑完（宿主读完就走）即使 abort 也立即归还",
    p({ gated: true, aborted: true, streamEnded: true }).reason === "stream-complete");
  ok("ux-v56 只有中途真断才延迟归还",
    p({ gated: true, aborted: true, streamEnded: false }).action === "delay");
  ok("ux-v57 成功交付默认立即归还（tailMs 未设）",
    p({ gated: true, aborted: true, streamEnded: true }).action === "release");
  ok("ux-v57 配了会话尾则按 tailMs 延迟（且只延迟那么久）",
    p({ gated: true, aborted: true, streamEnded: true, tailMs: 5000 }).delayMs === 5000
      && p({ gated: true, aborted: true, streamEnded: true, tailMs: 5000 }).reason === "session-tail");
  ok("ux-v57 会话尾不叠加在真中断上（真中断仍走 15-30s）",
    p({ gated: true, aborted: true, streamEnded: false, tailMs: 5000 }).reason === "interrupted");
  ok("ux-v57 无闸门路由不吃会话尾", p({ gated: false, aborted: true, streamEnded: true, tailMs: 5000 }).action === "release");
  ok("ux-v57 tailMs=0 等于关闭", p({ gated: true, aborted: true, streamEnded: true, tailMs: 0 }).action === "release");
}

// ── ux-v59：开窗闸门（单位时间内开新会话数）────────────────────────────────
// 11-29 全量回放 2580 次 codearts attempt，失败率的分界线在「最近 60 秒内开了第 4 次」
// （n=1 7% / n=2 3% / n=3 9% / n=4 49% / n=5 76%），而瞬时并发 conc=2 全场只出现 68 次
// —— 墙按创建速率计，不按同时在线计。这组断言钉住三件事：窗口按时间滑动、满额即拦、
// 取号与记账是同一步（只判不记等于闸门失效）。
{
  const T0 = 1_700_000_000_000;
  const plan = (stamps, maxOpens, windowMs, now = T0) => openWindowPlan({ stamps, now, maxOpens, windowMs });
  ok("ux-v59 未声明上限 = 不设闸门", plan([T0 - 1, T0 - 2, T0 - 3, T0 - 4], 0, 60_000).action === "allow");
  ok("ux-v59 窗口长度 0 = 不设闸门", plan([T0 - 1, T0 - 2, T0 - 3, T0 - 4], 3, 0).action === "allow");
  ok("ux-v59 60s 内第 4 次被拦", plan([T0 - 1_000, T0 - 2_000, T0 - 3_000, T0 - 4_000], 3, 60_000).reason === "open-window-full");
  ok("ux-v59 60s 内前 3 次放行", plan([T0 - 1_000, T0 - 2_000], 3, 60_000).action === "allow");
  ok("ux-v59 窗口按时间滑动（61s 前的记录不算）", plan([T0 - 61_000, T0 - 62_000, T0 - 63_000], 3, 60_000).action === "allow");
  ok("ux-v59 未来时间戳不参与计数（时钟回拨不放大闸门）", plan([T0 + 5_000, T0 + 6_000, T0 + 7_000], 3, 60_000).recent === 0);
  const seam = "ux-v59-seam-test";
  ok("ux-v59 取号即记账（allow 后再查就少一格）",
    acquireRouteOpenWindow(seam, 2, 60_000, T0)?.action === "allow"
      && acquireRouteOpenWindow(seam, 2, 60_000, T0 + 1)?.action === "allow"
      && acquireRouteOpenWindow(seam, 2, 60_000, T0 + 2) === null);
  ok("ux-v59 满窗时不再记账（窗口不会越拦越长）", openWindowCountOf(seam, 60_000, T0 + 3) === 2, openWindowCountOf(seam, 60_000, T0 + 3));
  ok("ux-v59 窗口过期后自动恢复", acquireRouteOpenWindow(seam, 2, 60_000, T0 + 60_001)?.action === "allow");
}
// ── ux-v60：上游排期（Retry-After）进熔断 ──────────────────────────────────
// 11-29 实测：Qoder 10605 的排期写在 SSE 信封里（Retry-After:["60"]、retryAfterSeconds:60,
// waitTime:60），而池侧一律按 capacity 的 20 秒去撞 —— 622 次 attempt 白撞 621 次。
// 这组断言钉住：解析三种来源、夹住上下限、给了排期只往上抬不往下压、没给时完全退化。
{
  const T0 = 1_700_000_000_000;
  ok("ux-v60 秒数字符串按秒解", parseRetryAfterMs("60") === 60_000);
  ok("ux-v60 数字按秒解", parseRetryAfterMs(120) === 120_000);
  ok("ux-v60 HTTP-date 按差值解", Math.abs(parseRetryAfterMs(new Date(T0 + 30_000).toUTCString(), T0) - 30_000) < 2_000);
  ok("ux-v60 空值与垃圾返回 0（= 上游没给排期）", parseRetryAfterMs("") === 0 && parseRetryAfterMs(null) === 0 && parseRetryAfterMs("soon") === 0);
  ok("ux-v60 上限夹 15 分钟（不许一个 3600 把路由锁死）", parseRetryAfterMs("3600") === 15 * 60_000);
  ok("ux-v60 下限夹 1 秒（Retry-After: 0 不等于没给）", parseRetryAfterMs(0.2) === 1_000);
  ok("ux-v60 正文捞排期（SSE 信封双重转义）",
    retryAfterFromText('{"headers":{\"Retry-After\":[\"60\"]},"body":"{\\\"retryAfterSeconds\\\":60}"}') === 60_000);
  ok("ux-v60 正文捞 waitTime", retryAfterFromText('{"waitTime":45}') === 45_000);
  ok("ux-v60 正文没排期返回 0", retryAfterFromText("upstream 502 without any hint") === 0);
  const seam = "ux-v60-seam-test";
  clearBreakers(seam);
  noteRouteFailure(seam, "capacity");
  const base = breakerSnapshot().find((hit) => hit.key === seam);
  ok("ux-v60 没给排期时行为与 ux-v59 一致", base !== undefined && base.kind === "capacity" && base.leftMs <= 20_000 && base.leftMs > 15_000, JSON.stringify(base));
  noteRouteFailure(seam, "capacity", 60_000);
  const longer = breakerSnapshot().find((hit) => hit.key === seam);
  ok("ux-v60 给了 60s 排期就按 60s 冷却", longer !== undefined && longer.leftMs > 55_000, JSON.stringify(longer));
  noteRouteFailure(seam, "capacity", 1_000);
  const shorter = breakerSnapshot().find((hit) => hit.key === seam);
  ok("ux-v60 排期只往上抬不往下压", shorter !== undefined && shorter.leftMs > 15_000, JSON.stringify(shorter));
  clearBreakers(seam);
}

// ── ux-v58：家目录解析只有一处，且解析不到必须炸（Muse / Gemini 定稿门禁）────
// 背景：以前六处各写一份「DSH_HOME 优先，否则 join(homedir(), '.dsh')」。宿主一旦用
// --dsh-home 指到别的目录，任何一处回退成功都会造成「宿主写 A、插件读 B」而**没有报错**
// —— 症状是面板一直显示政策估算、登记表像没生效。这里把三条门禁钉进自检：
//   ① 不注入 + 无 DSH_HOME + 宿主包不可用 → dshHomeDir() 必须抛错（不许静默回退）；
//   ② 注入 tmpDir 后，所有读盘落点都在 tmpDir 里，一棵目录都没有写进真家目录；
//   ③ 登记表路径来自同一解析器（不再自己拼字符串）。
{
  const sentinelRoot = mkdtempSync(join(tmpdir(), "dsh-home-sentinel-"));
  const savedDshHome = process.env.DSH_HOME;
  const savedRegistry = process.env.DSH_POOL_EXPIRY_REGISTRY;
  try {
    delete process.env.DSH_HOME;
    process.env.DSH_POOL_EXPIRY_REGISTRY = "";
    // 本机仓库经 Node 向上解析能看到真实宿主包；显式模拟“宿主包不可用”，
    // 否则这组 fail-fast 门禁会随运行机器的安装布局而失效。
    configureDshHome(undefined, { hostRequire: () => { throw new Error("宿主包不可用（自检模拟）"); } });
    let thrown = "";
    try { dshHomeDir(); } catch (error) { thrown = error instanceof Error ? error.message : String(error); }
    ok("ux-v58 解析不到家目录必须抛错（不静默回退 ~/.dsh）", thrown !== "", { thrown });
    ok("ux-v58 报错文案点明拒绝静默回退", thrown.includes("拒绝静默回退"), { thrown });
    ok("ux-v58 tryDshHomeDir 同名场景只返回 undefined", tryDshHomeDir() === undefined);
    ok("ux-v58 dshHomePath 无家目录时返回 undefined", dshHomePath("x.json") === undefined);
    ok("ux-v58 dshHomeStatus 不抛且带原因", (() => {
      const st = dshHomeStatus();
      return st.dir === undefined && typeof st.error === "string" && st.error !== "";
    })());

    // ② 注入后：登记表 / 日志 / 账本全部落到注入目录
    // 先解掉文件顶部的 DISABLE（那是给其它断言封闭用的），否则登记表整条被关掉。
    process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "";
    configureDshHome(sentinelRoot);
    ok("ux-v58 注入优先于一切", dshHomeDir() === sentinelRoot, { got: dshHomeDir() });
    ok("ux-v58 dshHomePath 拼在注入目录下", dshHomePath("a", "b.json") === join(sentinelRoot, "a", "b.json"));
    const status = registryStatus();
    ok("ux-v58 登记表路径来自统一解析器", status.path === join(sentinelRoot, "pool-expiry-real.json"), status);
    writeRegistryEntry("trae-home-test", { expiryAt: "2027-01-09T13:44:00.000Z", note: "注入目录写入", source: "test" });
    const written = readFileSync(join(sentinelRoot, "pool-expiry-real.json"), "utf8");
    ok("ux-v58 登记表真的写进注入目录", written.includes("trae-home-test"));
    ok("ux-v58 注入目录外没有多写一棵 .dsh", !fsExists(join(sentinelRoot, ".dsh")));
  } finally {
    configureDshHome(undefined);
    if (savedDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = savedDshHome;
    if (savedRegistry === undefined) delete process.env.DSH_POOL_EXPIRY_REGISTRY; else process.env.DSH_POOL_EXPIRY_REGISTRY = savedRegistry;
    process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "1";
    try { rmSync(sentinelRoot, { recursive: true, force: true }); } catch {}
  }
}

// ── poolMergeModels=false：按路由 × 模型拆条 + 跨模式回退 ─────────────────
{
  const relA = registerPoolRoute({
    ...fakeRoute("merge-off-wb", 1, { status: "signed-in", credits: { remaining: 500, total: 1000, endTime: PLAN_END } }),
    displayName: "WorkBuddy 测试",
    models: () => [
      { id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"] },
      { id: "minimax-m4", name: "MiniMax-M4", contextWindow: 1000, maxTokens: 100, input: ["text"] },
    ],
  });
  const relB = registerPoolRoute({
    ...fakeRoute("merge-off-qoder", 2, { status: "signed-in", credits: { remaining: 600, total: 1000, endTime: PLAN_END } }),
    displayName: "Qoder 测试",
    models: () => [
      { id: "dfmodel", name: "Drifted-Flash-Name", contextWindow: 1000, maxTokens: 100, input: ["text"] },
      { id: "mmodel_latest", name: "Drifted-M4-Name", contextWindow: 1000, maxTokens: 100, input: ["text"] },
      // 同一路由内同一白名单模型（别名 + 正名）仍应去重成单条
      { id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 1000, maxTokens: 100, input: ["text"] },
    ],
  });
  try {
    await refreshPoolCredits({ force: true, only: ["merge-off-wb", "merge-off-qoder"] });
    const merged = mergedModelGroups({ merge: true });
    const mergedDefault = mergedModelGroups({});
    const mergedFlash = merged.find((g) => g.poolId === MODEL);
    const defaultFlash = mergedDefault.find((g) => g.poolId === MODEL);
    ok("poolMergeModels=true 同名模型仍合并为一条且含两个路由候选",
      mergedFlash !== undefined && mergedFlash.unmerged === false &&
      mergedFlash.candidates.has("merge-off-wb") && mergedFlash.candidates.has("merge-off-qoder") &&
      defaultFlash !== undefined && defaultFlash.candidates.has("merge-off-wb") && defaultFlash.candidates.has("merge-off-qoder"),
      mergedFlash);

    const unmerged = mergedModelGroups({ merge: false });
    const unmergedIds = unmerged.map((g) => g.poolId);
    ok("poolMergeModels=false 输出 poolId 无重复",
      unmergedIds.length === new Set(unmergedIds).size, unmergedIds);

    const wbFlash = unmerged.find((g) => g.poolId === "merge-off-wb/" + MODEL);
    const qoderFlash = unmerged.find((g) => g.poolId === "merge-off-qoder/" + MODEL);
    const qoderM4 = unmerged.find((g) => g.poolId === "merge-off-qoder/minimax-m4");
    const qoderM4CandIds = [...(qoderM4?.candidates?.get("merge-off-qoder") ?? [])].map((c) => c.id);
    const qoderFlashCandIds = [...(qoderFlash?.candidates?.get("merge-off-qoder") ?? [])].map((c) => c.id);

    ok("poolMergeModels=false 按路由拆分条目并各自只含单路由候选",
      wbFlash?.unmerged === true && wbFlash?.candidates?.size === 1 &&
      qoderFlash?.unmerged === true && qoderFlash?.candidates?.size === 1 &&
      !unmergedIds.includes(MODEL),
      unmergedIds);

    ok("poolMergeModels=false 别名模型（dfmodel / mmodel_latest）名称漂移仍过白名单且保留原 candidate.id",
      qoderM4?.unmerged === true &&
      qoderM4CandIds.includes("mmodel_latest") &&
      qoderFlashCandIds.includes("dfmodel"),
      { qoderM4CandIds, qoderFlashCandIds });

    const wbOnlyOrder = orderedRoutesFor("merge-off-wb/" + MODEL, { merge: false }).map((r) => r.routeKey);
    const qoderOnlyOrder = orderedRoutesFor("merge-off-qoder/" + MODEL, { merge: false }).map((r) => r.routeKey);
    ok("poolMergeModels=false 选单路由模型时只走该路由（不跨渠道故障转移）",
      wbOnlyOrder.length === 1 && wbOnlyOrder[0] === "merge-off-wb" &&
      qoderOnlyOrder.length === 1 && qoderOnlyOrder[0] === "merge-off-qoder",
      { wbOnlyOrder, qoderOnlyOrder });

    const crossToMerged = orderedRoutesFor(MODEL, { merge: false }).map((r) => r.routeKey);
    const crossToUnmerged = orderedRoutesFor("merge-off-qoder/" + MODEL, { merge: true }).map((r) => r.routeKey);
    ok("poolMergeModels 双向跨模式回退（旧会话/默认模型不断流）",
      crossToMerged.includes("merge-off-wb") && crossToMerged.includes("merge-off-qoder") &&
      crossToUnmerged.length === 1 && crossToUnmerged[0] === "merge-off-qoder",
      { crossToMerged, crossToUnmerged });

    const unmergedDoc = await poolStatusDocument({ refresh: false, merge: false, showRoutes: false });
    const docWbFlash = (unmergedDoc.models ?? []).find((m) => m.id === "merge-off-wb/" + MODEL);
    const docQoderFlash = (unmergedDoc.models ?? []).find((m) => m.id === "merge-off-qoder/" + MODEL);
    ok("poolStatusDocument merge=false 标记 unmerged 且 routeName 带渠道名",
      docWbFlash?.unmerged === true && String(docWbFlash?.routeName || "").includes("WorkBuddy 测试") &&
      docQoderFlash?.unmerged === true && String(docQoderFlash?.routeName || "").includes("Qoder 测试"),
      { docWbFlash, docQoderFlash });
  } finally {
    relA();
    relB();
    clearBreakers();
  }
}

{
  const reason = (channel, status, error) => refusalScope(channel, status, JSON.stringify({ error }));
  const message = "trae upstream (http 502): requests have exceeded the rate limit.";
  ok("只有明确的 Trae 限流进入退避", reason("trae", 502, { type: "upstream", message }) === "rate-limit" &&
    !reason("trae", 502, { type: "upstream", message: "timeout" }) && !reason("other", 502, { type: "upstream", message }));
  const restricted = { code: 200109, type: "rate_limit_error" };
  ok("小浣熊账号限制精确匹配渠道、状态和业务码", reason("xiaohuanxiong", 429, restricted) === "account-restricted" &&
    reason("other", 429, restricted) === "rate-limit" && !reason("xiaohuanxiong", 403, restricted) &&
    reason("xiaohuanxiong", 429, { code: 200109 }) === "rate-limit");
  const brief = { code: 200113, type: "rate_limit_error" };
  ok("小浣熊短时用量限流归 rate-limit，不误判为账号级封禁", reason("xiaohuanxiong", 429, brief) === "rate-limit" &&
    reason("xiaohuanxiong", 429, { code: 200113 }) === "rate-limit" &&
    reason("other", 429, brief) === "rate-limit" &&
    !reason("xiaohuanxiong", 403, brief) && xiaohuanxiongRateLimitScope("xiaohuanxiong", brief) === "rate-limit" &&
    xiaohuanxiongRateLimitScope("xiaohuanxiong", { code: "200113", type: "rate_limit_error" }) === "rate-limit" &&
    xiaohuanxiongRateLimitScope("xiaohuanxiong", { code: 200113, type: "invalid_request_error" }) === null &&
    xiaohuanxiongRateLimitScope("xiaohuanxiong", { code: 999999, type: "rate_limit_error" }) === null &&
    xiaohuanxiongRateLimitScope("xiaohuanxiong", null) === null);
  ok("小浣熊流内 200109/200113 按业务码分作用域，普通文本与其它渠道不受影响",
    streamRateLimitScope("xiaohuanxiong", 'data: {"error":{"code":200113,"message":"短时间内使用量较高，请稍后再试 [200113]","type":"rate_limit_error"}}\n\n') === "rate-limit" &&
    streamRateLimitScope("xiaohuanxiong", 'data: {"error":{"code":200109,"message":"检测到异常调用或非官方客户端访问 [200109]","type":"rate_limit_error"}}') === "account-restricted" &&
    streamRateLimitScope("xiaohuanxiong", '{"error":{"code":200109,"type":"rate_limit_error","message":"x"}}') === "account-restricted" &&
    streamRateLimitScope("xiaohuanxiong", 'data: {"choices":[{"delta":{"content":"200109 rate_limit_error"}}]}') === null &&
    streamRateLimitScope("xiaohuanxiong", 'data: {"error":{"kind":"quota","message":"quota exceeded"}}') === null &&
    streamRateLimitScope("other", '{"error":{"code":200109,"type":"rate_limit_error"}}') === null &&
    streamRateLimitScope("xiaohuanxiong", "") === null);
  const clientHeaders = xiaohuanxiongClientHeaders({}, "win32");
  ok("小浣熊出站带官方四个诊断头，无设备指纹与 UA 覆盖", clientHeaders["x-client-name"] === "raccoon-work" &&
    clientHeaders["x-client-platform"] === "desktop-windows" && clientHeaders["x-client-version"] === "1.3.6" &&
    clientHeaders["x-client-page"] === "background" && Object.keys(clientHeaders).length === 4 &&
    xiaohuanxiongClientHeaders({}, "darwin")["x-client-platform"] === "desktop-macos" &&
    xiaohuanxiongClientHeaders({}, "linux")["x-client-platform"] === "desktop-linux" &&
    xiaohuanxiongClientHeaders({ DSH_XIAOHUANXIONG_CLIENT_VERSION: "2.0.0" }, "win32")["x-client-version"] === "2.0.0" &&
    xiaohuanxiongClientHeaders({ DSH_XIAOHUANXIONG_CLIENT_VERSION: "bad version" }, "win32")["x-client-version"] === "1.3.6");
  ok("小浣熊开窗闸门默认 最小间隔 12 秒 + 4 次/分钟 + 20 次/小时，env 可调可关", (() => {
    const d = xiaohuanxiongOpenWindow({});
    const disableHourly = xiaohuanxiongOpenWindow({ DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS: "0" });
    const disableShort = xiaohuanxiongOpenWindow({ DSH_XIAOHUANXIONG_MAX_OPENS: "0" });
    const disableGap = xiaohuanxiongOpenWindow({ DSH_XIAOHUANXIONG_MIN_INTERVAL_MS: "0" });
    const custom = xiaohuanxiongOpenWindow({
      DSH_XIAOHUANXIONG_MIN_INTERVAL_MS: "7500.9",
      DSH_XIAOHUANXIONG_MAX_OPENS: "3.9",
      DSH_XIAOHUANXIONG_OPEN_WINDOW_MS: "30000",
      DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS: "20.7",
      DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS: "1800000",
    });
    const invalid = xiaohuanxiongOpenWindow({
      DSH_XIAOHUANXIONG_MIN_INTERVAL_MS: "-3",
      DSH_XIAOHUANXIONG_MAX_OPENS: "-1",
      DSH_XIAOHUANXIONG_OPEN_WINDOW_MS: "abc",
      DSH_XIAOHUANXIONG_HOURLY_MAX_OPENS: "-5",
      DSH_XIAOHUANXIONG_HOURLY_WINDOW_MS: "xyz",
    });
    return d.minIntervalMs === 12_000 && d.maxOpens === 4 && d.openWindowMs === 60_000 &&
      d.hourlyMaxOpens === 20 && d.hourlyWindowMs === 3_600_000 &&
      Array.isArray(d.openWindows) && d.openWindows.length === 3 &&
      d.openWindows[0].maxOpens === 1 && d.openWindows[0].windowMs === 12_000 &&
      d.openWindows[1].maxOpens === 4 && d.openWindows[1].windowMs === 60_000 &&
      d.openWindows[2].maxOpens === 20 && d.openWindows[2].windowMs === 3_600_000 &&
      disableShort.maxOpens === 0 && disableShort.openWindows.length === 2 &&
      disableShort.openWindows[1].windowMs === 3_600_000 &&
      disableHourly.hourlyMaxOpens === 0 && disableHourly.openWindows.length === 2 &&
      disableHourly.openWindows[1].windowMs === 60_000 &&
      disableGap.minIntervalMs === 0 && disableGap.openWindows.length === 2 && disableGap.openWindows[0].windowMs === 60_000 &&
      custom.minIntervalMs === 7_500 && custom.maxOpens === 3 && custom.openWindowMs === 30_000 &&
      custom.hourlyMaxOpens === 20 && custom.hourlyWindowMs === 1_800_000 &&
      invalid.minIntervalMs === 12_000 && invalid.maxOpens === 4 && invalid.openWindowMs === 60_000 &&
      invalid.hourlyMaxOpens === 20 && invalid.hourlyWindowMs === 3_600_000;
  })());
  ok("小浣熊开窗闸门真实拦截超额请求", (() => {
    const key = "xhz-open-window-test";
    const T0 = 1_800_000_000_000;
    const first = [1, 2, 3].map(() => acquireRouteOpenWindow(key, 3, 60_000, T0));
    const blocked = acquireRouteOpenWindow(key, 3, 60_000, T0 + 1);
    const next = acquireRouteOpenWindow(key, 3, 60_000, T0 + 60_001);
    return first.every(p => p?.action === "allow") && blocked === null && next?.action === "allow";
  })());
  ok("小浣熊最小间隔 12 秒：同一窗口内第二次立刻被拦，满 12 秒后放行", (() => {
    const key = "xhz-min-interval-test";
    const wins = routeOpenWindows(xiaohuanxiongOpenWindow({}));
    const T0 = 1_800_020_000_000;
    const first = acquireRouteOpenWindow(key, wins, T0);
    const tooSoon = acquireRouteOpenWindow(key, wins, T0 + 11_999);
    const blockedPlan = openWindowPlan({ stamps: openWindowStampsOf(key), now: T0 + 11_999, windows: wins });
    const justEnough = acquireRouteOpenWindow(key, wins, T0 + 12_000);
    return first?.action === "allow" && tooSoon === null && justEnough?.action === "allow" &&
      blockedPlan.action === "skip" && blockedPlan.limit === 1 && blockedPlan.windowMs === 12_000;
  })());
  ok("小浣熊三档开窗闸门：12 秒节拍放行 20 次后被小时窗拦住，窗口滑过后放行", (() => {
    const key = "xhz-multi-window-test";
    const wins = routeOpenWindows(xiaohuanxiongOpenWindow({}));
    const T0 = 1_800_000_000_000;
    const allowed = [];
    // 分 5 个不同分钟发 20 次：每分钟 4 次、间隔 12 秒（不撞最小间隔，也不撞每分钟 4 次短窗）
    for (let i = 0; i < 20; i += 1) {
      const minute = Math.floor(i / 4);
      const t = T0 + minute * 60_000 + (i % 4) * 12_000;
      allowed.push(acquireRouteOpenWindow(key, wins, t));
    }
    const atBlock = T0 + 10 * 60_000; // 第 10 分钟：距上一次已 9 分多钟，短窗与最小间隔都空闲，但小时窗已满 20
    const blockedAcquire = acquireRouteOpenWindow(key, wins, atBlock);
    const blockedPlan = openWindowPlan({ stamps: openWindowStampsOf(key), now: atBlock, windows: wins });
    const recovered = acquireRouteOpenWindow(key, wins, T0 + 3_600_000);
    return wins.length === 3 &&
      allowed.every(p => p?.action === "allow") &&
      blockedAcquire === null &&
      blockedPlan.action === "skip" && blockedPlan.limit === 20 && blockedPlan.windowMs === 3_600_000 &&
      recovered?.action === "allow";
  })());
  ok("小浣熊每分钟短窗从 8 收紧到 4：12 秒节拍下第 5 次被短窗拦住", (() => {
    const key = "xhz-short-window-test";
    const wins = routeOpenWindows(xiaohuanxiongOpenWindow({}));
    const T0 = 1_800_030_000_000;
    const allowed = [0, 1, 2, 3].map(i => acquireRouteOpenWindow(key, wins, T0 + i * 12_000));
    const blockedAcquire = acquireRouteOpenWindow(key, wins, T0 + 48_000);
    const blockedPlan = openWindowPlan({ stamps: openWindowStampsOf(key), now: T0 + 48_000, windows: wins });
    const next = acquireRouteOpenWindow(key, wins, T0 + 60_000);
    return allowed.every(p => p?.action === "allow") && blockedAcquire === null &&
      blockedPlan.action === "skip" && blockedPlan.limit === 4 && blockedPlan.windowMs === 60_000 &&
      next?.action === "allow";
  })());
  ok("seedRouteOpenWindowFromLog 只回填目标路由窗口内的 attempt 并立即生效", (() => {
    const key = "xhz-seed-log-test";
    const T0 = 1_800_010_000_000;
    const logFile = poolLogPath();
    const prevLog = fsExists(logFile) ? readFileSync(logFile, "utf8") : null;
    try {
      const lines = [
        JSON.stringify({ at: new Date(T0 - 70 * 60_000).toISOString(), ev: "attempt", route: key }), // 过期
        JSON.stringify({ at: new Date(T0 - 10 * 60_000).toISOString(), ev: "attempt", route: "other-route" }), // 其他路由
        JSON.stringify({ at: new Date(T0 - 15 * 60_000).toISOString(), ev: "served", route: key }), // 非 attempt
        JSON.stringify({ at: new Date(T0 - 20 * 60_000).toISOString(), ev: "attempt", route: key }), // 命中 1
        JSON.stringify({ at: new Date(T0 - 5 * 60_000).toISOString(), ev: "attempt", route: key }),  // 命中 2
      ];
      writeFileSync(logFile, lines.join("\n") + "\n", "utf8");
      const seededCount = seedRouteOpenWindowFromLog(key, 60 * 60_000, T0);
      const blocked = acquireRouteOpenWindow(key, [{ maxOpens: 2, windowMs: 60 * 60_000 }], T0);
      const recovered = acquireRouteOpenWindow(key, [{ maxOpens: 2, windowMs: 60 * 60_000 }], T0 + 40 * 60_001);
      return seededCount === 2 && blocked === null && recovered?.action === "allow";
    } finally {
      if (prevLog === null) rmSync(logFile, { force: true });
      else writeFileSync(logFile, prevLog, "utf8");
    }
  })());
  ok("轮转日志恢复同毫秒多次开窗、重读幂等且可恢复账号暂停", (() => {
    const key = "restore-both";
    const log = poolLogPath();
    const saved = fsExists(log) ? readFileSync(log) : null;
    const t = Date.now() - 2000;
    const row = ev => JSON.stringify({ at: new Date(t).toISOString(), ev, route: key, scope: "account-restricted" }) + "\n";
    let stop;
    try {
      writeFileSync(log + ".1", row("attempt") + row("stream-quota"));
      writeFileSync(log, row("attempt") + row("attempt"));
      stop = registerPoolRoute({ ...fakeRoute(key, 0, { status: "ok" }), persistAccountRestriction: true });
      seedRouteOpenWindowFromLog(key, 3600_000);
      seedRouteOpenWindowFromLog(key, 3600_000);
      return openWindowCountOf(key, 3600_000) === 3 && accountRestrictedLeftMs(key) > 0;
    } finally {
      clearBreakers(key);
      stop?.();
      rmSync(log + ".1", { force: true });
      if (saved) writeFileSync(log, saved);
      else rmSync(log, { force: true });
    }
  })());
  ok("乱序、同毫秒与未来时间戳下按最晚瓶颈放行", (() => {
    const plan = openWindowPlan({ stamps: [900, 820, 900, NaN, 1001, 500], now: 1000,
      windows: [{ maxOpens: 2, windowMs: 120 }, { maxOpens: 3, windowMs: 300 }] });
    return plan.action === "skip" && plan.retryAfterMs === 120 && plan.recent === 3;
  })());
  ok("模型权限需要明确代码，普通鉴权不误判", reason("dumate", 403, { code: "model_access_denied" }) === "model-access" &&
    !reason("dumate", 403, { message: "无权访问" }) && !reason("dumate", 401, { code: "model_access_denied" }) &&
    !reason("dumate", 403, { kind: "session_dead", code: "model_access_denied" }));
  const key = "permission-test";
  const route = fakeRoute(key, 0, { status: "ok" });
  const other = "qwen4-max";
  const release = registerPoolRoute({ ...route, models: () => [...route.models(), { ...route.models()[0], id: other, name: other }] });
  const status = () => poolStatusDocument({ refresh: false, merge: true });
  const realNow = Date.now;
  let now = realNow();
  try {
    Date.now = () => now;
    noteModelAccessDenied(key, MODEL);
    const doc = await status();
    const model = doc.models.find(m => m.id === MODEL);
    ok("单模型权限不影响渠道其他模型及概览排名", !model.attemptOrder.includes(key) &&
      model.accessDenied?.some(item => item.key === key && item.leftMs === 600000) &&
      doc.models.find(m => m.id === other)?.attemptOrder.includes(key) &&
      doc.pool.routes.find(r => r.key === key).consumeRank > 0 && !doc.pool.broken.some(b => b.key === key));
    ok("拆分 ID 和最后探测也遵守模型限制", !orderedRoutesFor(key + "/" + MODEL, { merge: false, ignoreBreakers: true }).length);
    noteModelAccessDenied(key, other);
    ok("没有可用模型的渠道不占排名", !(await status()).pool.routes.find(r => r.key === key).consumeRank);
    now += 600000;
    const recovered = (await status()).models.find(m => m.id === MODEL);
    ok("模型权限到期自动恢复，正常快照不增加字段", recovered.attemptOrder.includes(key) && !("accessDenied" in recovered));
    noteRouteFailure(key, "rate-limit");
    ok("后台续期不能取消上游限流", clearBreakers(key, { authOnly: true }) === 0);
    ok("限流期间不允许提前探测", !orderedRoutesFor(MODEL, { ignoreBreakers: true }).some(item => item.routeKey === key));
    clearBreakers(key);
    noteModelAccessDenied(key, MODEL);
    noteRouteFailure(key, "auth");
    ok("凭据更新解除登录失败，但保留单模型限制", clearBreakers(key, { authOnly: true }) === 1 &&
      !orderedRoutesFor(MODEL).some(item => item.routeKey === key) &&
      orderedRoutesFor(other).some(item => item.routeKey === key));
    ok("清除单条限制只计一次", clearBreakers(key) === 1 && clearBreakers(key) === 0 &&
      orderedRoutesFor(MODEL).some(item => item.routeKey === key));
  } finally {
    Date.now = realNow;
    release();
  }
}

// 流内额度错误只看帧的顶层结构，模型正文里提到限流不算。
{
  const talk = JSON.stringify({ choices: [{ delta: { content: '返回体里有 "error": {...}，说明触发了 rate limit / 限流' } }], error: null });
  for (const [label, text, expected] of [
    ["正文提到 rate limit 且 error 为 null", 'data: {"choices":[{"delta":{"content":"rate limit"}}],"error":null}', false],
    ["正文里写着 \"error\": 和 rate limit", "data: " + talk, false],
    ["正文帧后面跟着正常结束帧", "data: " + talk + "\n\ndata: [DONE]\n\n", false],
    ["error 是空对象或空串", 'data: {"choices":[{"delta":{"content":"限流"}}],"error":{}}\ndata: {"choices":[],"error":"","note":"限流"}', false],
    ["与额度无关的 error", 'data: {"choices":[{"delta":{"content":"rate limit"}}],"error":{"message":"bad request"}}', false],
    ["假 200：choices 为空并带 error", 'data: {"choices":[],"error":{"code":"insufficient_quota","message":"insufficient quota"}}', true],
    ["error 为字符串", 'data: {"error":"Too Many Requests"}', true],
    ["event: error 帧", 'event: error\ndata: {"message":"Requests have exceeded the rate limit."}', true],
    ["event: error 只管本帧", 'event: error\ndata: {"message":"boom"}\n\ndata: ' + talk, false],
    ["正文帧之后的错误帧", "data: " + talk + '\n\ndata: {"error":{"message":"额度不足"}}', true],
    ["不带 error 的业务错误", '{"code":4011,"message":"rate limit exceeded"}', true],
    ["带缩进的整份 JSON", '{\n  "error": {\n    "message": "余额不足"\n  }\n}', true],
    ["带缩进的整份正文", '{\n  "choices": [{ "message": { "content": "余额不足" } }],\n  "error": null\n}', false],
  ]) ok("流内额度错误：" + label + " → " + expected, streamQuotaError(text) === expected);
  const scanner = createQuotaScanner();
  const stream = "data: " + talk + '\r\n\r\nevent: error\r\ndata: {"code":7,"message":"rate limit"}\r\n\r\ndata: [DONE]\r\n\r\n';
  const hits = [...stream].map((char) => scanner.push(char)).filter(Boolean);
  ok("流内额度错误：逐字到达也只命中一次，且返回出错的那一帧", hits.length === 1 && hits[0] === 'event: error\ndata: {"code":7,"message":"rate limit"}', hits);
  const long = createQuotaScanner();
  long.push('data: {"error":{"message":"rate limit ' + "x".repeat(70000));
  ok("流内额度错误：超长行整行跳过，不影响后面的帧", long.push('"}}\n') === "" && long.push('data: {"error":"rate limit"}\n') !== "");
}

// 内容拒答按「路由 + 模型」暂停：单次不影响，连续才让位，且永远留着最后一次尝试。
{
  const key = "refusal-test", backup = "refusal-backup", other = "qwen4-max";
  const base = fakeRoute(key, -20, { status: "ok" });
  const releases = [
    registerPoolRoute({ ...base, models: () => [...base.models(), { ...base.models()[0], id: other, name: other }] }),
    registerPoolRoute(fakeRoute(backup, -10, { status: "ok" })),
  ];
  const realNow = Date.now;
  let now = realNow();
  const order = (model = MODEL) => orderedRoutesFor(model, { mutate: false }).map(item => item.routeKey);
  const last = (model) => order(model).at(-1) === key;
  try {
    Date.now = () => now;
    ok("内容拒答：基线排在备选之前", order().indexOf(key) >= 0 && order().indexOf(key) < order().indexOf(backup), order());
    ok("内容拒答：单次不暂停", noteContentRefusal(key, MODEL) === 0 && !last(), order());
    ok("内容拒答：连续 2 次暂停 3 分钟并让位到队尾", noteContentRefusal(key, MODEL) === 180000 && last(), order());
    ok("内容拒答：同路由其他模型不受影响", order(other)[0] === key, order(other));
    ok("内容拒答：不进整条路由的熔断", !breakerSnapshot().some(hit => hit.key === key));
    const doc = await poolStatusDocument({ refresh: false, merge: true });
    const model = doc.models.find(item => item.id === MODEL);
    ok("内容拒答：状态里单独标明剩余时间", model.contentPaused?.length === 1 && model.contentPaused[0].key === key &&
      model.contentPaused[0].leftMs === 180000 && model.attemptOrder.at(-1) === key && !("accessDenied" in model) &&
      !("contentPaused" in doc.models.find(item => item.id === other)), model.contentPaused);
    now += 60000;
    ok("内容拒答：暂停期内的迟到拒答不叠加、不续期", noteContentRefusal(key, MODEL) === 0 &&
      orderedRoutesFor(MODEL, { mutate: false }).at(-1).refusalMs === 120000);
    now += 120000;
    ok("内容拒答：到期自动恢复原位", !last(), order());
    ok("内容拒答：恢复后马上再犯，暂停 5 分钟封顶", noteContentRefusal(key, MODEL) === 300000);
    now += 300000;
    ok("内容拒答：封顶后不再加长", noteContentRefusal(key, MODEL) === 300000);
    clearContentRefusal(key, MODEL);
    ok("内容拒答：成功后清零，下一次重新从首次算起", !last() && noteContentRefusal(key, MODEL) === 0 && !last());
    now += 11 * 60000;
    ok("内容拒答：隔得太久不算连续", noteContentRefusal(key, MODEL) === 0 && !last());
    ok("内容拒答：未到阈值不计入「清掉几条」", clearBreakers(key) === 0);
    noteContentRefusal(key, MODEL);
    noteContentRefusal(key, MODEL);
    ok("内容拒答：手动清冷却立即恢复", last() && clearBreakers(key) === 1 && !last());
    noteContentRefusal(key, MODEL);
    noteContentRefusal(key, MODEL);
    noteRouteFailure(backup, "rate-limit");
    ok("内容拒答：其余候选冷却时仍可试探", orderedRoutesFor(key + "/" + MODEL, { merge: false, mutate: false }).length === 1 && order().includes(key));
  } finally {
    Date.now = realNow;
    releases.forEach(release => release());
  }
}

// 连续限流只在实际冷却结束后升级，同一窗口内的并发失败合并。
{
  const key = "rate-test";
  const realNow = Date.now;
  let now = realNow();
  const snapshot = () => breakerSnapshot().find(hit => hit.key === key);
  try {
    Date.now = () => now;
    const waits = [];
    for (const seconds of [60, 120, 240, 480, 900, 900]) {
      noteRouteFailure(key, "rate-limit");
      waits.push(snapshot()?.leftMs / 1000);
      now += seconds * 1000;
    }
    ok("连续限流按渠道退避，最长 15 分钟", waits.join() === "60,120,240,480,900,900", waits);
    noteRouteSuccess(key);
    noteRouteFailure(key, "rate-limit");
    const first = snapshot();
    now += 1000;
    noteRouteFailure(key, "rate-limit");
    ok("成功后限流从一分钟开始，并发失败不重复翻倍", first.leftMs === 60000 &&
      snapshot().leftMs === 59000 && snapshot().reason === "rate-limit");
    noteRouteFailure(key, "rate-limit", 180000);
    ok("更长的上游排期可延长当前限流窗口", snapshot().leftMs === 180000);
    noteRouteFailure(key, "rate-limit", 5000);
    ok("较短排期不覆盖现有等待", snapshot().leftMs === 180000);
    clearBreakers(key);
    noteRouteFailure(key, "account-restricted");
    const hold = snapshot();
    ok("账号临时限制沿用 quota 类型，并单独说明原因", hold.kind === "quota" &&
      hold.reason === "account-restricted" && hold.leftMs === 3 * 3600_000);
    noteRouteSuccess(key);
    ok("早先发出的请求晚到成功不能提前解除账号限制", snapshot()?.leftMs === hold.leftMs);
    clearBreakers(key);
    noteRouteFailure(key, "quota");
    ok("普通额度耗尽不沿用限流次数或账号限制", !snapshot().reason && snapshot().leftMs === 60000);
  } finally {
    Date.now = realNow;
    clearBreakers(key);
  }
}

// 账号级受限（200109）跨重载持久化：只对显式声明 persistAccountRestriction 的路由生效。
{
  const holdFile = join(dshHomeDir(), ".pool-account-holds.json");
  const readHolds = () => { try { return JSON.parse(readFileSync(holdFile, "utf8")); } catch { return null; } };
  const realNow = Date.now;
  const T0 = realNow();
  let now = T0;
  const key = "xhx-hold-test";
  const logKey = "xhx-hold-log-test";
  const volatileKey = "xhx-hold-volatile-test";
  const persistent = k => ({ ...fakeRoute(k, 0, { status: "ok" }), maxInflight: 1, persistAccountRestriction: true });
  let release = null;
  const mount = k => { release = registerPoolRoute(k === key ? persistent(k) : persistent(k)); };
  try {
    Date.now = () => now;
    rmSync(holdFile, { force: true });
    mount(key);
    noteRouteFailure(key, "account-restricted");
    const saved = readHolds();
    ok("200109 受限写入 $DSH_HOME/.pool-account-holds.json（只有路由、时间、时长）",
      accountRestrictedLeftMs(key) === 3 * 3600_000 && saved?.holds?.[key]?.reason === "account-restricted" &&
      saved.holds[key].at === T0 && saved.holds[key].ttlMs === 3 * 3600_000 &&
      Object.keys(saved.holds[key]).sort().join() === "at,reason,ttlMs");
    release(); // 模拟热重载：注销后重新注册，内存熔断被清空
    ok("注销后内存态清空（对照：恢复前确实没有熔断）", accountRestrictedLeftMs(key) === 0);
    mount(key);
    const hold = breakerSnapshot().find(h => h.key === key);
    ok("热重载/重新注册后从状态文件恢复账号级暂停，探测路径不提前打上游",
      hold?.kind === "quota" && hold?.reason === "account-restricted" && accountRestrictedLeftMs(key) === 3 * 3600_000 &&
      !orderedRoutesFor(MODEL, { ignoreBreakers: true }).some(item => item.routeKey === key));
    noteRouteSuccess(key);
    ok("恢复后的账号级暂停不会被迟到的成功清掉", accountRestrictedLeftMs(key) === 3 * 3600_000);
    now = T0 + 3600_000;
    release();
    mount(key);
    ok("一小时后再次重载，剩余暂停时间按时长递减为 2 小时", accountRestrictedLeftMs(key) === 2 * 3600_000);
    ok("手动解除冷却：清除内存与磁盘记录并记下解除时间，返回 1",
      clearBreakers(key) === 1 && accountRestrictedLeftMs(key) === 0 &&
      !(key in (readHolds()?.holds ?? {})) && readHolds()?.dismissed?.[key] === now);
    release();
    mount(key);
    ok("手动解除后重载不复活（dismissed 优先于日志回填）", accountRestrictedLeftMs(key) === 0 &&
      !breakerSnapshot().some(h => h.key === key));
    // 自然到期：释放后重载不再恢复，并清掉磁盘上的过期条目
    noteRouteFailure(key, "account-restricted");
    ok("解除后再次命中 200109 会重新写入并清掉旧的解除时间",
      readHolds()?.holds?.[key]?.at === now && !(key in (readHolds()?.dismissed ?? {})));
    now += 3 * 3600_000 + 1;
    release();
    mount(key);
    ok("暂停自然到期后重载不再恢复，过期条目被清理", accountRestrictedLeftMs(key) === 0 &&
      !(key in (readHolds()?.holds ?? {})) && !breakerSnapshot().some(h => h.key === key));
    release();
    // 状态文件缺失时从 .pool-route.log 最近的 200109 记录兜底重建
    rmSync(holdFile, { force: true });
    now = realNow();
    const logLine = JSON.stringify({ at: new Date(realNow()).toISOString(), ev: "route-fail", model: MODEL, route: logKey, status: 429, kind: "quota",
      error: '{"error":{"code":200109,"message":"检测到异常调用行为，当前账号已被临时限制使用 [200109]","type":"rate_limit_error"}}' });
    writeFileSync(poolLogPath(), logLine + "\n", "utf8");
    now = realNow();
    const logAt = JSON.parse(logLine).at ? Date.parse(JSON.parse(logLine).at) : NaN;
    release = registerPoolRoute(persistent(logKey));
    ok("状态文件缺失时由日志里最近一条 200109 重建暂停（约剩 3 小时减去已过时间）",
      readHolds()?.holds?.[logKey]?.at === logAt && accountRestrictedLeftMs(logKey) === 3 * 3600_000 - (now - logAt) &&
      accountRestrictedLeftMs(logKey) > 2.9 * 3600_000);
    noteRouteFailure(logKey, "quota"); // 账号暂停期间普通 quota 失败不覆盖、不续期账号级暂停
    ok("账号暂停期间其它限流原因不覆盖、不续期账号级暂停", accountRestrictedLeftMs(logKey) === 3 * 3600_000 - (now - logAt));
    clearBreakers();
    ok("全部解除：清掉所有持久 hold 并记下解除时间", !(logKey in (readHolds()?.holds ?? {})) && readHolds()?.dismissed?.[logKey] === now &&
      accountRestrictedLeftMs(logKey) === 0);
    release();
    release = registerPoolRoute(persistent(logKey));
    ok("全部解除后重载同样不拿旧日志复活", accountRestrictedLeftMs(logKey) === 0);
    release();
    // 未声明持久化的普通路由：语义与以前一致，内存熔断随注销清空、不写盘
    release = registerPoolRoute(fakeRoute(volatileKey, 0, { status: "ok" }));
    noteRouteFailure(volatileKey, "account-restricted");
    const beforeReload = accountRestrictedLeftMs(volatileKey);
    release();
    release = registerPoolRoute(fakeRoute(volatileKey, 0, { status: "ok" }));
    ok("未声明持久化的路由不写盘、重载后不恢复（其它渠道语义不变）",
      beforeReload === 3 * 3600_000 && accountRestrictedLeftMs(volatileKey) === 0 && !(volatileKey in (readHolds()?.holds ?? {})));
  } finally {
    Date.now = realNow;
    try { release?.(); } catch {}
    clearBreakers(key);
    clearBreakers(logKey);
    clearBreakers(volatileKey);
    rmSync(holdFile, { force: true });
  }
}

// 到期选择、异常输入隔离及同键热替换。
{
  const now = Date.parse("2030-12-31T12:00:00Z");
  const later = now + 86400_000;
  const { creditTime, resolveCreditExpiry } = await import("../lib/shared/credit-expiry.js");
  const read = data => resolveCreditExpiry(data, null, undefined, undefined, now);
  ok("秒、毫秒与数字字符串使用相同时间", [later, String(later), later / 1000, String(later / 1000)]
    .every(value => creditTime(value) === later));
  ok("上海自然日末与跨年无偏移", creditTime("2030-12-31") === Date.parse("2030-12-31T15:59:59.999Z") &&
    creditTime("2031-01-01 20:00:00") === later);
  ok("越界、零、无效日期均拒绝", [Infinity, -100, 0, 1e30, "2030-02-30", {}, "invalid"]
    .every(v => creditTime(v) === undefined));
  const packs = [null, { remaining: 100, endTimeMs: now - 1 }, { remain: 0, expiry: now + 1 },
    { remain: 2.11, expiry: later }, { remaining: "1.2", expireAt: String(later / 1000) },
    { remain: 10, endTime: later + 1 }];
  const live = read({ accounts: packs, expiring: 100, expiringAt: now });
  ok("不把过期、耗尽包拉到最前，只加总同一时刻到期的已知积分",
    live.expiryMs === later && live.expiryAmount === 3.31 && live.expiring === undefined, live);
  ok("同一时刻存在未知金额则隐藏到期量", read({ accounts: [...packs, { expiry: later }] }).expiryAmount === undefined);
  ok("只剩失效分包不再显示历史最早到期", !read({ accounts: packs.slice(0, 3) }).expiryMs);
  const bucket = resolveCreditExpiry({ expiringAt: later, expiring: 6 }, null,
    { expiryMs: later + 1, entry: { note: "old" } }, null, now);
  ok("上游当日桶优先于登记，来源与到期量一致", bucket.expiryAmount === 6 &&
    bucket.expirySource === "upstream" && !bucket.expiryNote);
  const { formatQuota, readInappKey } = await import("../lib/providers/dumate/index.js");
  const { formatBalance } = await import("../lib/providers/xiaohuanxiong/index.js");
  const grants = [later, now - 1, later / 1000 + 86400, 1e30, later / 1000].map(expireDate =>
    ({ status: "active", totalPoints: 10, usedPoints: 2, expireDate, source: "daily_login_grant" }));
  const studio = formatQuota({ result: { totalPoints: 50, usedPoints: 0, incremental: grants } }, now).credits;
  ok("DuMate 略过失效包，分开多日赠送，只汇总最早时刻", studio.accounts.length === 3 &&
    studio.expiring === 16 && read(studio).expiryAmount === 16 && read(studio).expiryMs === later);
  {
    const prevDumateDir = process.env.DSH_DUMATE_DIR;
    const tmpDumate = mkdtempSync(join(tmpdir(), "dsh-dumate-log-"));
    try {
      const logDir = join(tmpDumate, "log", "desktop-main");
      mkdirSync(logDir, { recursive: true });
      process.env.DSH_DUMATE_DIR = tmpDumate;
      const oldKey = "1".repeat(64);
      const buriedKey = "a".repeat(64);
      const boundaryKey = "b".repeat(64);
      const freshKey = "c".repeat(64);
      const redactedTail = "INFO X-Dumate-Inapp-Key:[<redacted>]\n";
      const mainLog = join(logDir, "Main.log");
      // 1) key 在距文件尾 > 2MB 处（超过旧版 512KB 截断窗）
      const filler2m = redactedTail.repeat(Math.ceil((2.1 * 1024 * 1024) / redactedTail.length));
      writeFileSync(mainLog, `DEBUG X-Dumate-Inapp-Key:[${buriedKey}]\n${filler2m}`);
      ok("DuMate readInappKey 越过 512KB 脱敏日志找到明文 key", await readInappKey(true) === buriedKey);
      // 2) key 横跨 1MB 分块边界（由重叠窗覆盖）
      const exact1m = "x".repeat(1024 * 1024 - 20);
      writeFileSync(mainLog, `DEBUG X-Dumate-Inapp-Key:[${boundaryKey}]\n${exact1m}`);
      ok("DuMate readInappKey 分块边界重叠不截断 key", await readInappKey(true) === boundaryKey);
      // 3) Main.log 全脱敏时回退最新轮转日志 Main-*.log
      const olderRot = join(logDir, "Main-2026-12-18T15-29-56.411.log");
      const newerRot = join(logDir, "Main-2026-12-21T17-28-59.550.log");
      writeFileSync(olderRot, `DEBUG X-Dumate-Inapp-Key:[${oldKey}]\n`);
      writeFileSync(newerRot, `DEBUG X-Dumate-Inapp-Key:[${freshKey}]\n`);
      const t = Date.now() / 1000;
      utimesSync(olderRot, t - 600, t - 600);
      utimesSync(newerRot, t - 60, t - 60);
      writeFileSync(mainLog, redactedTail.repeat(100));
      ok("DuMate readInappKey 在 Main.log 无明文时回退最新轮转日志", await readInappKey(true) === freshKey);
    } finally {
      if (prevDumateDir === undefined) delete process.env.DSH_DUMATE_DIR;
      else process.env.DSH_DUMATE_DIR = prevDumateDir;
      rmSync(tmpDumate, { recursive: true, force: true });
    }
  }
  const balance = { data: { available_points: 50, daily_points: 10 } };
  const real = Date.now() + 86400_000;
  ok("小浣熊区分账单返回与本地估算",
    resolveCreditExpiry(formatBalance(balance).credits).expiryEstimated === true &&
    resolveCreditExpiry(formatBalance(balance, real).credits).expirySource === "upstream");
  ok("渠道返回空余额不误记零", formatBalance({ data: { available_points: null } }).creditsUnknown &&
    formatQuota({ result: { totalPoints: null } }).creditsUnknown);
  const old = Promise.withResolvers();
  const key = "credit-generation";
  let calls = 0;
  const slot = { ...fakeRoute(key, 1), credits: () => ++calls === 1 ? old.promise :
    { status: "signed-in", quota: { remaining: 54, expiresAt: 1e30 } } };
  registerPoolRoute(slot);
  const pending = refreshPoolCredits({ only: [key], force: true });
  const release = registerPoolRoute(slot);
  const bad = registerPoolRoute(fakeRoute("parse-error", 2, { get credits() { throw Error("bad payload"); } }));
  try {
    const refresh = refreshPoolCredits({ only: [key, "parse-error"], force: true });
    old.resolve({ credits: { remaining: 555 } });
    await Promise.all([refresh, pending]);
    const snap = await poolStatusDocument({ refresh: false });
    const fresh = snap.pool.routes.find(r => r.key === key);
    ok("同键重挂不会复用旧请求，非法日期不破坏快照", calls === 2 && fresh.remaining === 54 && !fresh.expiry);
    ok("单路由解析异常不会拖垮其他余额", poolRouteCredits("parse-error")?.error === "bad payload");
  } finally {
    release(); bad();
  }
}

if (failed > 0) {
  console.error("\ncheck-pool-core: " + failed + " 项失败");
  process.exit(1);
}

// ── 2026-12-09 深度审计回归断言 ───────────────────────────────────────────
{
  // 1. 连续 capacity 失败指数退避 + noteRouteSuccess 重置
  clearBreakers();
  noteRouteFailure("cap-backoff-test", "capacity", 60_000);
  const b1 = breakerSnapshot().find((x) => x.key === "cap-backoff-test");
  noteRouteFailure("cap-backoff-test", "capacity", 60_000);
  const b2 = breakerSnapshot().find((x) => x.key === "cap-backoff-test");
  noteRouteFailure("cap-backoff-test", "capacity", 60_000);
  const b3 = breakerSnapshot().find((x) => x.key === "cap-backoff-test");
  ok("连续 capacity 失败指数退避（60s -> 180s -> 600s）",
    b1 && b1.leftMs <= 60_000 && b1.leftMs > 50_000 &&
    b2 && b2.leftMs <= 180_000 && b2.leftMs > 170_000 &&
    b3 && b3.leftMs <= 600_000 && b3.leftMs > 590_000,
    { b1: b1?.leftMs, b2: b2?.leftMs, b3: b3?.leftMs });
  noteRouteSuccess("cap-backoff-test");
  noteRouteFailure("cap-backoff-test", "capacity", 60_000);
  const bReset = breakerSnapshot().find((x) => x.key === "cap-backoff-test");
  ok("noteRouteSuccess 重置连续 capacity 退避计数",
    bReset && bReset.leftMs <= 60_000 && bReset.leftMs > 50_000,
    bReset?.leftMs);
  clearBreakers();

  // 2. expiringToday 不把已过期包当当日桶
  const tNow = Date.parse("2026-12-09T10:00:00+08:00");
  ok("expiringToday 已过期时间返回 false",
    expiringToday({ expiring: 100, expiringAtMs: tNow - 1000 }, tNow) === false &&
    expiringToday({ expiring: 100, expiringAtMs: tNow + 3600_000 }, tNow) === true);

  // 3. 空 503 归类为 transport（looksLikeUpstreamRejection 返回 false）
  ok("空正文 HTTP 503 不进 upstream（按 transport 60s 处理）",
    looksLikeUpstreamRejection(503, "") === false &&
    looksLikeUpstreamRejection(503, "No capacity available") === true);

  // 4. mergedByPoolId 合并后重算元数据
  const relM1 = registerPoolRoute({
    key: "merge-meta-a", kind: "workbuddy", providerId: "merge-meta-a", channelId: "merge-meta-a",
    displayName: "MetaA", priority: 1,
    chatUrl: () => "http://127.0.0.1/", token: async () => "t",
    models: () => [{ id: "mmodel_latest", name: "MiniMax-M4", contextWindow: 128000, maxTokens: 8192, input: ["text"], reasoning: false }],
    hidden: () => [], status: async () => ({ status: "signed-in" }),
  });
  const relM2 = registerPoolRoute({
    key: "merge-meta-b", kind: "workbuddy", providerId: "merge-meta-b", channelId: "merge-meta-b",
    displayName: "MetaB", priority: 2,
    chatUrl: () => "http://127.0.0.1/", token: async () => "t",
    models: () => [{ id: "minimax-m4", name: "MiniMax-M4", contextWindow: 256000, maxTokens: 16384, input: ["text", "image"], reasoning: true }],
    hidden: () => [], status: async () => ({ status: "signed-in" }),
  });
  try {
    const m4 = mergedModelGroups({ merge: true }).find((g) => g.poolId === "minimax-m4");
    ok("mergedByPoolId 合并后重算 routes/contextWindow/reasoning",
      m4 && m4.routes.includes("merge-meta-a") && m4.routes.includes("merge-meta-b") && m4.contextWindow === 256000 && m4.reasoning === true,
      { routes: m4?.routes, contextWindow: m4?.contextWindow, reasoning: m4?.reasoning });
  } finally {
    relM1();
    relM2();
  }

  // 5. noteCreditObservation 大跌后推进基线不永久卡死
  const wedgeKey = "wedge-test-route";
  noteCreditObservation(wedgeKey, 20000, "2026-12-09T01:00:00.000Z");
  noteCreditObservation(wedgeKey, 500, "2026-12-09T01:01:00.000Z"); // delta=19500 > 10000
  noteCreditObservation(wedgeKey, 490, "2026-12-09T01:02:00.000Z"); // delta=10 应正常记账
  const pWedge = usageDocument().windows.all.platforms.find((p) => p.key === wedgeKey);
  ok("noteCreditObservation 超阈值跳变后基线推进、后续正常记账",
    pWedge && pWedge.credits === 10,
    pWedge);

  // 6. 跨模式模型查找与 PoolPiAiAdapter.modelOf 兜底（poolMergeModels 切换兼容老会话/压缩）
  const relCross = registerPoolRoute({
    key: "cross-mode-test", kind: "workbuddy", providerId: "cross-mode-test", channelId: "cross-mode-test",
    displayName: "CrossMode", priority: 1,
    chatUrl: () => "http://127.0.0.1/", token: async () => "t",
    models: () => [{ id: MODEL, name: "DeepSeek-V4.1-Flash", contextWindow: 128000, maxTokens: 8192, input: ["text"], reasoning: false }],
    hidden: () => [], status: async () => ({ status: "signed-in" }),
  });
  try {
    const gMerged = resolvePoolModelGroup(MODEL, { merge: false });
    const gUnmerged = resolvePoolModelGroup("cross-mode-test/" + MODEL, { merge: true });
    const gUnknown = resolvePoolModelGroup("no-such-pool-model", { merge: false });
    ok("resolvePoolModelGroup 支持跨模式（合并 ↔ 拆分）回退",
      gMerged?.poolId === MODEL && gUnmerged?.poolId === "cross-mode-test/" + MODEL && gUnknown === undefined,
      { gMerged: gMerged?.poolId, gUnmerged: gUnmerged?.poolId, gUnknown });

    let createPoolAdapter;
    // 可显式提供宿主依赖目录。指定后若仍缺依赖应让测试失败，避免误报覆盖。
    if (process.env.DSH_HOST_DEPS_DIR) {
      const { installHostDeps } = await import("./_paths.mjs");
      installHostDeps();
    }
    try {
      ({ createPoolAdapter } = await import("../lib/providers/pool/index.js"));
    } catch (err) {
      if (err?.code === "ERR_MODULE_NOT_FOUND" && !process.env.DSH_HOST_DEPS_DIR) {
        console.log("[core] skip: createPoolAdapter（可选 peer 依赖未安装）");
      } else {
        throw err;
      }
    }
    if (createPoolAdapter) {
      let prefs = { poolEnabled: true, poolMergeModels: false };
      const adapter = createPoolAdapter({
        proxy: { baseUrl: () => "http://127.0.0.1:5999", token: () => "test-tok" },
        readPreferences: () => prefs,
      });

      const listSplit = await adapter.listModels("dsh-pool");
      ok("拆分模式 listModels 只包含拆分 ID、不含裸合并 ID",
        listSplit.some((m) => m.id === "cross-mode-test/" + MODEL) && !listSplit.some((m) => m.id === MODEL),
        listSplit.map((m) => m.id));

      const resolvedMerged = await adapter.resolveModel("dsh-pool", MODEL);
      const preparedMerged = await adapter.prepareCall("dsh-pool", MODEL);
      ok("拆分模式下 resolveModel/prepareCall 可回退解析合并 ID",
        resolvedMerged?.id === MODEL &&
        resolvedMerged?.provider === "dsh-pool" &&
        typeof resolvedMerged?.context?.contextWindow === "number" &&
        preparedMerged?.model?.id === MODEL,
        { resolvedMerged, preparedId: preparedMerged?.model?.id });

      prefs = { poolEnabled: true, poolMergeModels: true };
      const listMerged = await adapter.listModels("dsh-pool");
      ok("合并模式 listModels 只包含裸合并 ID、不含拆分 ID",
        listMerged.some((m) => m.id === MODEL) && !listMerged.some((m) => m.id === "cross-mode-test/" + MODEL),
        listMerged.map((m) => m.id));

      const resolvedSplit = await adapter.resolveModel("dsh-pool", "cross-mode-test/" + MODEL);
      ok("合并模式下 resolveModel 可回退解析拆分 ID",
        resolvedSplit?.id === "cross-mode-test/" + MODEL,
        resolvedSplit);

      let missingCode;
      try {
        await adapter.resolveModel("dsh-pool", "definitely-nonexistent-model");
      } catch (err) {
        missingCode = err?.code;
      }
      ok("不存在的模型 ID 仍抛 UNKNOWN_MODEL", missingCode === "UNKNOWN_MODEL", missingCode);

      // 真实宿主的 reasoning 形状由宿主包给出，这里只断言最终默认档。
      const relEffort = registerPoolRoute({
        ...fakeRoute("effort-test", 5, { status: "ok" }),
        models: () => [{ id: "qwen4-max", name: "Qwen4-Max", contextWindow: 1000, maxTokens: 100, input: ["text"], reasoning: true,
          thinkingLevelMap: { minimal: "minimal", medium: "medium", high: "high" } }],
      });
      try {
        const info = await adapter.resolveModel("dsh-pool", "qwen4-max");
        ok("思考模型在真实宿主上带默认档，且取最弱的可用档", info?.reasoning?.defaultEffort === "medium", info?.reasoning);
      } finally {
        relEffort();
      }

      const noEffort = registerPoolRoute({
        ...fakeRoute("no-effort", 5, { status: "ok" }),
        models: () => [{ id: "qwen4-max", name: "Qwen4-Max", input: ["text"], reasoning: true, thinkingLevelMap: {} }],
      });
      try {
        const prepared = await adapter.prepareCall("dsh-pool", "qwen4-max");
        ok("没有可用思考档时不向宿主发布空的 efforts", !prepared.model.reasoning?.supported &&
          !prepared.model.reasoning?.efforts, prepared.model.reasoning);
      } finally { noEffort(); }

      prefs = { poolEnabled: false, poolMergeModels: false };
      const listOff = await adapter.listModels("dsh-pool");
      let offCode;
      try {
        await adapter.resolveModel("dsh-pool", MODEL);
      } catch (err) {
        offCode = err?.code;
      }
      ok("池关闭时 listModels 为空且 resolveModel 抛 UNKNOWN_MODEL",
        Array.isArray(listOff) && listOff.length === 0 && offCode === "UNKNOWN_MODEL",
        { listOffLen: listOff?.length, offCode });
    }
  } finally {
    relCross();
  }
}

// ux-v67：CodeArts 优先级仅限当天 100 签到积分；烧完后立即回落到 2027 正常排序（不被 latch 粘住）。
{
  const caNow = Date.now();
  const shCa = new Date(caNow + 8 * 3600_000);
  const caDayEnd = Date.UTC(shCa.getUTCFullYear(), shCa.getUTCMonth(), shCa.getUTCDate()) + 16 * 3600_000;
  const future2027 = caDayEnd + 20 * 86400_000;
  const sooner6d = caDayEnd + 6 * 86400_000;
  let caDoc = {
    remain: 108.06,
    total: 600,
    endTime: future2027,
    expiring: 100,
    expiringAt: new Date(caDayEnd).toISOString(),
    accounts: [{ id: "ca1", remain: 108.06, expiring: 100, endTimeMs: future2027 }],
  };
  const relCa = registerPoolRoute({
    key: "uxv67-codearts",
    kind: "codearts",
    providerId: "codearts",
    displayName: "CodeArts",
    priority: 3,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "tok",
    models: () => [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" }],
    credits: async () => ({ status: "signed-in", credits: caDoc }),
  });
  const relWb = registerPoolRoute({
    key: "uxv67-wb2",
    kind: "workbuddy",
    providerId: "workbuddy2",
    displayName: "WorkBuddy2",
    priority: 0,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "tok",
    models: () => [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" }],
    credits: async () => ({
      status: "signed-in",
      credits: { remain: 2468, total: 2468, endTime: sooner6d, accounts: [{ id: "wb2", remain: 2468, endTimeMs: sooner6d }] },
    }),
  });
  try {
    await refreshPoolCredits({ force: true, only: ["uxv67-codearts", "uxv67-wb2"] });
    setLatch("deepseek-v4.1-flash", "uxv67-wb2");
    const orderWithDaily = orderedRoutesFor("deepseek-v4.1-flash", { balanceCredits: false }).map((r) => r.routeKey);
    ok("ux-v67 有当日 100 签到积分时 CodeArts 优先于 6 天后到期的 WorkBuddy2",
      orderWithDaily.indexOf("uxv67-codearts") < orderWithDaily.indexOf("uxv67-wb2"),
      orderWithDaily);

    caDoc = {
      remain: 8.06,
      total: 600,
      endTime: future2027,
      expiring: 0,
      accounts: [{ id: "ca1", remain: 8.06, expiring: 100, endTimeMs: future2027 }],
    };
    await refreshPoolCredits({ force: true, only: ["uxv67-codearts"] });
    setLatch("deepseek-v4.1-flash", "uxv67-codearts");
    const orderAfterBurn = orderedRoutesFor("deepseek-v4.1-flash", { balanceCredits: false }).map((r) => r.routeKey);
    ok("ux-v67 当日 100 积分烧完后即使有 latch 也立即回落到 WorkBuddy2 之后",
      orderAfterBurn.indexOf("uxv67-wb2") < orderAfterBurn.indexOf("uxv67-codearts"),
      orderAfterBurn);
  } finally {
    relCa();
    relWb();
    clearBreakers();
  }
}

// ux-v68：routeConsumptionOrder / poolStatusDocument 按真实消耗序排列 + 单路由刷新超时不拖垮整池。
{
  const now68 = Date.now();
  const expEarly = now68 + 2 * 86400_000;
  const expLate = now68 + 20 * 86400_000;
  const relLate = registerPoolRoute({
    key: "uxv68-late",
    kind: "trae",
    providerId: "trae",
    displayName: "Trae Late",
    priority: 1,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "tok",
    models: () => [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" }],
    credits: async () => ({ status: "signed-in", credits: { remain: 500, total: 500, endTime: expLate } }),
  });
  const relEarly = registerPoolRoute({
    key: "uxv68-early",
    kind: "workbuddy",
    providerId: "workbuddy1",
    displayName: "WorkBuddy Early",
    priority: 0,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "tok",
    models: () => [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" }],
    credits: async () => ({ status: "signed-in", credits: { remain: 300, total: 300, endTime: expEarly } }),
  });
  const relHang = registerPoolRoute({
    key: "uxv68-hang",
    kind: "qoder",
    providerId: "qoder1",
    displayName: "Hanging Route",
    priority: 2,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "tok",
    models: () => [{ id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash" }],
    credits: () => new Promise(() => {}),
  });
  try {
    await refreshPoolCredits({ force: true, timeoutMs: 60, only: ["uxv68-late", "uxv68-early", "uxv68-hang"] });
    const hangCred = poolRouteCredits("uxv68-hang");
    ok("ux-v68 挂起路由触发单路由超时保护而不是永久卡死",
      typeof hangCred?.error === "string" && hangCred.error.includes("timeout"),
      hangCred);
    const orderedKeys = routeConsumptionOrder({ voucherFirst: false }).map((x) => x.routeKey);
    ok("ux-v68 routeConsumptionOrder 把更早到期的路由排在前面",
      orderedKeys.indexOf("uxv68-early") < orderedKeys.indexOf("uxv68-late"),
      orderedKeys);
    const status68 = await poolStatusDocument({ refresh: false });
    const sEarly = status68.pool.routes.find((r) => r.key === "uxv68-early");
    const sLate = status68.pool.routes.find((r) => r.key === "uxv68-late");
    ok("ux-v68 poolStatusDocument routes 带 consumeRank 且早到期排前",
      Number.isFinite(sEarly?.consumeRank) && Number.isFinite(sLate?.consumeRank) && sEarly.consumeRank < sLate.consumeRank,
      { sEarly: sEarly?.consumeRank, sLate: sLate?.consumeRank });
  } finally {
    relLate();
    relEarly();
    relHang();
    clearBreakers();
  }
}

// ── 模型选择器排序（高频前三置顶 + 其余按智能水平降序）& 502 11134 分类 ───────
{
  ok("WorkBuddy 502 code 11134 进 upstream（15s 短冷却而非 60s）",
    looksLikeUpstreamRejection(502, '{"code":11134,"msg":"the model provider is temporarily unavailable"}') === true &&
    looksLikeUpstreamRejection(502, "") === false);

  const sampleModels = [
    { id: "hy4flash", name: "Hy4 flash", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "glm-5.3-flash", name: "GLM-5.3-Flash", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "minimax-m4", name: "MiniMax-M4", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "kimi-k3.1-pro", name: "Kimi-K3.1-Pro", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "glm-5.4", name: "GLM-5.4", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "qwen4-max", name: "Qwen4-Max", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    { id: "hy4flash-free", name: "Hy4 flash", contextWindow: 960000, maxTokens: 16000, input: ["text"], rate: 0 },
    { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
  ];
  const relStd = registerPoolRoute({
    ...fakeRoute("order-std", 0, { status: "signed-in", credits: { remaining: 100, total: 100 } }),
    kind: "workbuddy",
    models: () => sampleModels,
  });
  const relCustom = registerPoolRoute({
    ...fakeRoute("order-custom", 5, { status: "signed-in", credits: { remaining: 100, total: 100 } }),
    kind: "custom",
    allowUncuratedModels: true,
    models: () => [
      { id: "mock-authless/free", name: "mock-authless/free", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
      { id: "gpt-6.3-astra", name: "gpt-6.3-astra", contextWindow: 200000, maxTokens: 16000, input: ["text"] },
    ],
  });
  try {
    const mergedIds = mergedModelGroups({ merge: true, costFirst: false }).map((g) => g.poolId);
    const expectedMerged = [
      "deepseek-v4.1-flash",
      "hy4flash-free",
      "qwen4-max",
      "gpt-6.3-astra",
      "deepseek-v4-pro",
      "glm-5.4",
      "kimi-k3.1-pro",
      "minimax-m4",
      "glm-5.3-flash",
      "hy4flash",
      "mock-authless/free",
    ];
    ok("默认模型选择器：高频前三置顶 + 其余按智能水平降序（含 custom 模型）",
      JSON.stringify(mergedIds) === JSON.stringify(expectedMerged),
      { got: mergedIds, expected: expectedMerged });

    const unmergedIds = mergedModelGroups({ merge: false, costFirst: false }).map((g) => g.poolId);
    const expectedUnmerged = [
      "order-std/deepseek-v4.1-flash",
      "order-std/hy4flash-free",
      "order-std/qwen4-max",
      "order-custom/gpt-6.3-astra",
      "order-std/deepseek-v4-pro",
      "order-std/glm-5.4",
      "order-std/kimi-k3.1-pro",
      "order-std/minimax-m4",
      "order-std/glm-5.3-flash",
      "order-std/hy4flash",
      "order-custom/mock-authless/free",
    ];
    ok("拆分模式下仍保持高频前三置顶 + 其余按智能水平降序",
      JSON.stringify(unmergedIds) === JSON.stringify(expectedUnmerged),
      { got: unmergedIds, expected: expectedUnmerged });
  } finally {
    relStd();
    relCustom();
  }
}

// ── DuMate 类路由：不可用/未知余额透出错误，不填历史余额，恢复后自愈 ───────────
{
  const holder = {
    doc: {
      status: "unavailable",
      credits: { accounts: [] },
      creditsUnknown: true,
      error: "DuMate 桌面端未运行",
    },
  };
  const relUnknown = registerPoolRoute({
    ...fakeRoute("dm-unknown", 5, holder.doc),
    credits: async () => holder.doc,
  });
  try {
    const beforeDoc = await poolStatusDocument({ refresh: false });
    const baseTotal = beforeDoc.credits.total;

    await refreshPoolCredits({ force: true, only: ["dm-unknown"] });
    const s1 = await poolStatusDocument({ refresh: false });
    const r1 = s1.pool.routes.find((r) => r.key === "dm-unknown");
    ok("冷启动不可用：透出 error 与 creditsUnknown，不填历史余额",
      r1?.error === "DuMate 桌面端未运行" &&
      r1?.creditsUnknown === true &&
      r1?.remaining === undefined &&
      r1?.stale === false &&
      r1?.lastGoodAt === undefined &&
      s1.credits.total === baseTotal,
      { r1, total: s1.credits.total, baseTotal });

    holder.doc = {
      status: "ok",
      credits: { remain: 6072.16, total: 6100, accounts: [] },
    };
    await refreshPoolCredits({ force: true, only: ["dm-unknown"] });
    const s2 = await poolStatusDocument({ refresh: false });
    const r2 = s2.pool.routes.find((r) => r.key === "dm-unknown");
    ok("恢复在线：清除 error/creditsUnknown/stale，余额入池合计",
      r2?.error === undefined &&
      r2?.creditsUnknown === false &&
      r2?.stale === false &&
      r2?.remaining === 6072.16 &&
      typeof r2?.lastGoodAt === "string" &&
      Math.abs(s2.credits.total - (baseTotal + 6072.16)) < 0.01,
      { r2, total: s2.credits.total, baseTotal });
    const goodAt = r2?.lastGoodAt;

    holder.doc = {
      status: "ok",
      credits: { accounts: [] },
      creditsUnknown: true,
      error: "http 502",
    };
    await refreshPoolCredits({ force: true, only: ["dm-unknown"] });
    const s3 = await poolStatusDocument({ refresh: false });
    const r3 = s3.pool.routes.find((r) => r.key === "dm-unknown");
    ok("瞬时错误：保留上次成功余额并标记 stale + error",
      r3?.remaining === 6072.16 &&
      r3?.stale === true &&
      r3?.error === "http 502" &&
      r3?.lastGoodAt === goodAt,
      r3);

    holder.doc = {
      status: "unavailable",
      credits: { accounts: [] },
      creditsUnknown: true,
      error: "DuMate 桌面端未运行",
    };
    await refreshPoolCredits({ force: true, only: ["dm-unknown"] });
    const s4 = await poolStatusDocument({ refresh: false });
    const r4 = s4.pool.routes.find((r) => r.key === "dm-unknown");
    ok("切回离线：清空余额不回填历史，保留 error 与 creditsUnknown",
      r4?.remaining === undefined &&
      r4?.error === "DuMate 桌面端未运行" &&
      r4?.creditsUnknown === true &&
      r4?.stale === false,
      r4);
  } finally {
    relUnknown();
  }
}

// 同号只影响积分汇总，不删除候选。用同一模型逐次改快照，验证刷新后的选择。
{
  const status = (opts = {}) => poolStatusDocument({ refresh: false, merge: true, ...opts });
  const before = await status();
  const reading = (userId, remaining = 100) => ({
    status: "signed-in", identity: { userId },
    credits: { remaining, accounts: [{ remain: remaining }] },
  });
  const docs = new Map();
  const add = (key, userId, kind = "wallet") => {
    docs.set(key, reading(userId));
    return registerPoolRoute({ ...fakeRoute(key, 6), kind, credits: async () => {
      const doc = docs.get(key);
      if (doc instanceof Error) throw doc;
      return doc;
    } });
  };
  const a = "wallet-a", b = "wallet-b";
  const release = [add(a, "shared"), add(b, "shared")];
  const refresh = async (...only) => {
    await refreshPoolCredits({ force: true, only });
    return status();
  };
  const delta = (doc) => Math.round((doc.credits.total - before.credits.total) * 100) / 100;
  const row = (doc, key) => doc.pool.routes.find((r) => r.key === key);
  const model = (doc) => doc.models.find((m) => m.id === MODEL);
  const order = (opts = {}) => orderedRoutesFor(MODEL, { merge: true, ...opts }).map((r) => r.routeKey);
  try {
    let doc = await refresh(a, b);
    ok("共享 100 分只计 100 分，包明细也只留一份", delta(doc) === 100 &&
      doc.credits.accounts.length === before.credits.accounts.length + 1, delta(doc));
    ok("同号双槽仍可见且均可调用", [a, b].every((k) => row(doc, k) && model(doc).routes.includes(k)) &&
      row(doc, a).balanceOwner === row(doc, b).balanceOwner &&
      [a, b].filter((k) => row(doc, k).includedInTotal).length === 1);
    docs.set(b, reading("other"));
    ok("两个独立账号各 100 分合计 200 分", delta(await refresh(b)) === 200);
    docs.set(a, reading("  "));
    docs.set(b, reading(undefined));
    ok("两条无 ID 的等额路由独立计分", delta(await refresh(a, b)) === 200);
    const identified = (identity, remaining) => ({ ...reading(undefined, remaining), identity });
    docs.set(a, identified({ account: "同名", userId: " " }));
    docs.set(b, identified({ account: "同名", userId: {} }));
    doc = await refresh(a, b);
    ok("昵称相同且没有有效 ID 不合并", delta(doc) === 200 &&
      [a, b].every((k) => !row(doc, k).balanceOwner && row(doc, k).includedInTotal));
    docs.set(a, identified({ userId: "one", walletId: 7 }));
    docs.set(b, identified({ userId: "two", walletId: " 7 " }));
    doc = await refresh(a, b);
    ok("不同成员共用同一钱包只计一次，保留两张卡与两个候选", delta(doc) === 100 &&
      [a, b].every((k) => row(doc, k).balanceOwner && model(doc).attemptOrder.includes(k)) &&
      doc.credits.accounts.length === before.credits.accounts.length + 1, delta(doc));
    docs.set(b, identified({ userId: "one", walletId: "8" }));
    doc = await refresh(b);
    ok("同一成员的两个独立钱包分别计分", delta(doc) === 200 && !row(doc, a).balanceOwner, delta(doc));
    docs.set(b, identified({ userId: "7" }));
    ok("钱包 ID 与用户 ID 值相同不串号", delta(await refresh(b)) === 200);
    docs.set(a, identified({ accountId: "acct" }));
    docs.set(b, identified({ walletId: " ", accountId: "acct" }));
    ok("缺少有效钱包和用户 ID 时支持明确的账号 ID", delta(await refresh(a, b)) === 100);
    docs.set(a, reading(42));
    docs.set(b, reading(" 42 "));
    release.push(add("wallet-c", "42", "other-kind"));
    doc = await refresh(a, b, "wallet-c");
    ok("同渠道兼容数字和字符串 ID，跨渠道不合并", delta(doc) === 200, delta(doc));
    release.pop()();
    // 同一毫秒内两个不同读数优先取低值。只在这个用例中固定时钟。
    const clock = Date.now;
    let tick = clock();
    try {
      Date.now = () => tick;
      docs.set(b, reading(42, 120));
      doc = await refresh(a, b);
      ok("同毫秒冲突读数不高估", delta(doc) === 100 && row(doc, b).balanceOwner === a);
      tick++;
      docs.set(b, reading(42, 137.25));
      doc = await refresh(b);
    } finally {
      Date.now = clock;
    }
    ok("仅刷一个槽后取最新有效读数和明细", delta(doc) === 137.25 &&
      row(doc, a).balanceOwner === b && doc.credits.accounts.some((x) => x.route === b && x.remain === 137.25));
    docs.set(b, new Error("offline"));
    doc = await refresh(b);
    ok("同号新读数失败，使用另一个有效槽", delta(doc) === 100 && row(doc, b).remaining === 137.25 &&
      row(doc, b).stale && row(doc, b).balanceOwner === a);
    docs.set(a, new Error("offline"));
    doc = await refresh(a);
    ok("两槽均过期保留卡片，历史余额与包明细不计入总额", delta(doc) === 0 &&
      doc.credits.accounts.length === before.credits.accounts.length && row(doc, a).stale);
    docs.set(a, reading("first", 15));
    docs.set(b, reading("second", 30));
    await refresh(a, b);
    setLatch(MODEL, b);
    const prior = JSON.stringify(creditBalanceReport());
    doc = await status();
    ok("模型预览不写入均衡记忆", prior === JSON.stringify(creditBalanceReport()));
    const actual = order();
    ok("首次粘性播种时预览与真实尝试顺序一致", actual.indexOf(b) < actual.indexOf(a) &&
      JSON.stringify(model(doc).attemptOrder) === JSON.stringify(actual));
    docs.set(b, reading("second", 0));
    doc = await refresh(b);
    const ahead = (list) => list?.includes(a) && list.indexOf(a) < list.indexOf(b);
    ok("零额度即使有粘性也排到有效路由之后", ahead(order()) && ahead(model(doc).attemptOrder) &&
      row(doc, b).fallbackReason === "empty" && !row(doc, b).consumeRank);
    const split = await status({ merge: false });
    const splitId = b + "/" + MODEL;
    ok("拆分模型无其他可用槽时，仅预览并尝试自己的零余额备选",
      split.models.find((m) => m.id === splitId)?.attemptOrder.join() === b &&
      orderedRoutesFor(splitId, { merge: false }).map((r) => r.routeKey).join() === b);
    // DSH_HOME 由自检创建，优先配置仅写入当前测试的临时目录。
    writeFileSync(join(process.env.DSH_HOME, "pool-burn-first.json"), JSON.stringify({ prefer: [b] }));
    try {
      process.env.DSH_POOL_BURN_FIRST_DISABLE = "0";
      doc = await status();
      ok("手动优先不能抬升空额度路由", !row(doc, b).burnFirst && ahead(order()) && ahead(model(doc).attemptOrder));
      docs.set(b, reading("second", 25));
      doc = await refresh(b);
      ok("余额恢复后手动优先重新生效", row(doc, b).burnFirst && order()[0] === b && model(doc).attemptOrder?.[0] === b);
    } finally {
      process.env.DSH_POOL_BURN_FIRST_DISABLE = "1";
    }
    docs.set(b, reading("second", 900));
    await refresh(b);
    docs.set(b, new Error("offline"));
    doc = await refresh(b);
    ok("高额旧读数不抢排，全池和模型顺序一致", ahead(order()) && ahead(model(doc).attemptOrder) &&
      ahead(routeConsumptionOrder().map((x) => x.routeKey)) && row(doc, b).fallbackReason === "stale");
    docs.set(b, { status: "unavailable", creditsUnknown: true, error: "offline" });
    doc = await refresh(b);
    ok("明确未知的余额降为备选", ahead(order()) && row(doc, b).fallbackReason === "unknown");
    docs.set(b, { status: "ok", creditsUnknown: true });
    doc = await refresh(b);
    ok("无 credits 子对象时保留明确的未知标记", row(doc, b).creditsUnknown && ahead(order()));
    docs.set(a, reading("first", 0));
    await refresh(a);
    ok("全为备选时仍保留可尝试的路线", [a, b].every((k) => order().includes(k)));
    docs.set(a, { status: "ok" });
    doc = await refresh(a);
    ok("未提供计量的路由不按零余额处理", !row(doc, a).fallbackReason && ahead(order()));
    noteRouteFailure(a, "capacity", 60_000);
    doc = await status();
    ok("冷却中的路由仍在目录，但退出正常尝试序列", model(doc).routes.includes(a) &&
      model(doc).attemptOrder?.includes(a) === false && !order().includes(a));
    const hit = doc.pool.broken.find(item => item.key === a);
    const realNow = Date.now;
    try {
      Date.now = () => hit.at + 59_999;
      ok("冷却到期前 1ms 仍不可选", !order().includes(a) &&
        breakerReport().some(item => item.route === a && item.leftMs === 1));
      let firstRead = true;
      Date.now = () => {
        const offset = firstRead ? 59_999 : 60_001;
        firstRead = false;
        return hit.at + offset;
      };
      doc = await status();
      ok("生成响应时跨过到期点，排名、模型和冷却快照仍按同一时刻判定",
        !row(doc, a).consumeRank && !model(doc).attemptOrder.includes(a) &&
        doc.pool.broken.some(item => item.key === a && item.leftMs === 1));
      Date.now = () => hit.at + 60_000;
      doc = await status();
      ok("到期瞬间同时恢复模型尝试顺序、全池排名并移除冷却", order().includes(a) &&
        model(doc).attemptOrder.includes(a) && row(doc, a).consumeRank > 0 &&
        !doc.pool.broken.some(item => item.key === a));
      noteRouteFailure("report-edge", "quota");
      noteRouteFailure("snapshot-edge", "quota");
      Date.now = () => hit.at + 120_000;
      ok("冷却快照不返回剩余 0ms 的条目",
        !breakerSnapshot().some(item => item.key === "snapshot-edge"));
      noteRouteFailure("report-edge", "quota");
      Date.now = () => hit.at + 180_000;
      ok("到期时错误报告不再提示等待", !breakerReport().some(item => item.route === "report-edge"));
    } finally {
      Date.now = realNow;
      clearBreakers("snapshot-edge");
      clearBreakers("report-edge");
    }
    noteRouteSuccess(a);
    // 同样有模型，无计量的正常路由不能在概览里丢排名；没有任何可选模型则不应占位。
    const noModel = registerPoolRoute({ ...fakeRoute("no-model", 0, reading("none")), models: () => [] });
    try {
      docs.set(b, reading("second", 15));
      doc = await refresh(b, "no-model");
      ok("无计量路由与有余额路由都参与全池排名", row(doc, a).consumeRank > 0 &&
        row(doc, b).consumeRank > 0 && !row(doc, a).includedInTotal);
      ok("无可选模型的路由保留余额但不占排名", !row(doc, "no-model").consumeRank &&
        row(doc, "no-model").includedInTotal && !model(doc).attemptOrder.includes("no-model"));
    } finally {
      noModel();
    }
    const earlier = reading("first", 50);
    earlier.credits.endTime = Date.now() + 36 * 3600_000;
    docs.set(a, earlier);
    docs.set(b, reading("second", 50));
    await refresh(a, b);
    setLatch(MODEL, b);
    const off = { burnExpiringFirst: false };
    ok("模型预览同步到期优先开关和粘性", ahead(model(await status()).attemptOrder) && ahead(order()) &&
      !ahead(model(await status(off)).attemptOrder) && !ahead(order(off)));
    const spent = () => usageDocument().windows.all.platforms.find((r) => r.key === b)?.credits ?? 0;
    const oldSpent = spent();
    docs.set(b, { ...reading("second", 0), error: "invalid balance" });
    doc = await refresh(b);
    ok("失败响应中的数字不记为消费，不计入余额", row(doc, b).fallbackReason === "error" &&
      !row(doc, b).includedInTotal && spent() === oldSpent);
    docs.set(b, new Error("timeout"));
    doc = await refresh(b);
    ok("连续失败不能将错误响应的零值标为上次成功余额", !row(doc, b).lastGoodAt &&
      row(doc, b).remaining === undefined && !row(doc, b).consumeRank && ahead(model(doc).attemptOrder));
    docs.set(a, { status: "ok" });
    await refresh(a);
    docs.set(b, { ...reading("second", 1e12), syntheticBalance: true });
    doc = await refresh(b);
    ok("无限量占位值不计入总额和包明细，仍有正常顺位", delta(doc) === 0 &&
      doc.credits.accounts.length === before.credits.accounts.length && row(doc, b).consumeRank > 0);
  } finally {
    for (const remove of release) remove();
  }
}

// ── 深度优化回归：别名与跨模式解析 / 多窗口 retryAfterMs / 跨渠道健康度择优 / WMI 时区 ──
{
  const releaseTrae = registerPoolRoute({
    ...fakeRoute("trae-alias-test", 1, { status: "signed-in", credits: { remaining: 50, total: 100 } }),
    kind: "trae",
    models: () => [
      { id: "DeepSeek-V4-Pro-Official", name: "DeepSeek-V4-Pro", contextWindow: 128000, maxTokens: 16000, input: ["text"] },
      { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", contextWindow: 128000, maxTokens: 16000, input: ["text"] },
      { id: "dfmodel", name: "DeepSeek-Flash", contextWindow: 128000, maxTokens: 16000, input: ["text"] },
      { id: "qmodel_latest", name: "Qwen4-Max", contextWindow: 128000, maxTokens: 16000, input: ["text"] },
    ],
  });
  try {
    ok("resolvePoolModelGroup 别名与大小写解析（merge=true）",
      resolvePoolModelGroup("deepseek-v4.1-flash-1017", { merge: true })?.poolId === "deepseek-v4.1-flash" &&
      resolvePoolModelGroup("dfmodel", { merge: true })?.poolId === "deepseek-v4.1-flash" &&
      resolvePoolModelGroup("DeepSeek-V4.1-Flash", { merge: true })?.poolId === "deepseek-v4.1-flash" &&
      resolvePoolModelGroup("qmodel_latest", { merge: true })?.poolId === "qwen4-max");
    ok("resolvePoolModelGroup 别名与大小写解析（merge=false 回退合并组）",
      resolvePoolModelGroup("deepseek-v4.1-flash-1017", { merge: false })?.poolId === "deepseek-v4.1-flash" &&
      resolvePoolModelGroup("dfmodel", { merge: false })?.poolId === "deepseek-v4.1-flash" &&
      resolvePoolModelGroup("DeepSeek-V4.1-Flash", { merge: false })?.poolId === "deepseek-v4.1-flash" &&
      resolvePoolModelGroup("qmodel_latest", { merge: false })?.poolId === "qwen4-max");
    const splitAlias = resolvePoolModelGroup("trae-alias-test/DeepSeek-V4-Pro-Official", { merge: true });
    ok("拆分前缀别名在 merge=true 下精准回退单路由组（不误落合并组）",
      splitAlias?.poolId === "trae-alias-test/deepseek-v4-pro" && splitAlias?.unmerged === true,
      splitAlias?.poolId);
    const directOrder = orderRoutesForGroup(resolvePoolModelGroup("deepseek-v4.1-flash", { merge: true }), { mutate: false });
    ok("orderRoutesForGroup 与 orderedRoutesFor 结果一致",
      directOrder.length > 0 && directOrder.map((x) => x.routeKey).join(",") === orderedRoutesFor("deepseek-v4.1-flash", { merge: true, mutate: false }).map((x) => x.routeKey).join(","));
  } finally {
    releaseTrae();
  }

  // 多窗口 openWindowPlan 取长窗真实 retryAfterMs，及状态文档条件透出 windowWaitMs。
  const T1 = 1_800_050_000_000;
  const multiPlan = openWindowPlan({
    stamps: [T1 - 2_000, T1 - 10_000],
    now: T1,
    windows: [{ maxOpens: 1, windowMs: 12_000 }, { maxOpens: 2, windowMs: 3_600_000 }],
  });
  ok("多窗口满窗 retryAfterMs 取最长瓶颈窗口",
    multiPlan.action === "skip" && multiPlan.windowMs === 3_600_000 && multiPlan.retryAfterMs === 3_590_000,
    multiPlan);
  const winRoute = {
    ...fakeRoute("win-status-test", 2, { status: "signed-in", credits: { remaining: 50, total: 100 } }),
    maxOpens: 1,
    openWindowMs: 60_000,
  };
  const releaseWin = registerPoolRoute(winRoute);
  try {
    const docIdle = await poolStatusDocument({ refresh: false });
    const rowIdle = docIdle.pool.routes.find((r) => r.key === "win-status-test");
    ok("未满窗时状态文档不增加 windowWaitMs 字段", rowIdle && !Object.hasOwn(rowIdle, "windowWaitMs"), rowIdle);
    acquireRouteOpenWindow("win-status-test", 1, 60_000);
    const waitMs = routeWindowWaitMs(winRoute);
    const docFull = await poolStatusDocument({ refresh: false });
    const rowFull = docFull.pool.routes.find((r) => r.key === "win-status-test");
    ok("满窗时 routeWindowWaitMs 与状态文档透出正数等待时间",
      waitMs > 0 && rowFull?.windowWaitMs > 0, { waitMs, rowWait: rowFull?.windowWaitMs });
  } finally {
    releaseWin();
  }

  // 跨渠道同档健康度与响应头耗时择优（同 kind 仍保留注册序与 300 分滞回）。
  const SAME_EXP = new Date(Date.now() + 20 * 86400_000).toISOString();
  const perfSlow = registerPoolRoute({
    ...fakeRoute("perf-slow", 1, { status: "signed-in", credits: { remaining: 100, total: 100, endTime: SAME_EXP } }),
    kind: "perf-a",
  });
  const perfFast = registerPoolRoute({
    ...fakeRoute("perf-fast", 1, { status: "signed-in", credits: { remaining: 100, total: 100, endTime: SAME_EXP } }),
    kind: "perf-b",
  });
  const sameKindSlow = registerPoolRoute({
    ...fakeRoute("same-slow", 1, { status: "signed-in", credits: { remaining: 100, total: 100, endTime: SAME_EXP } }),
    kind: "perf-same",
  });
  const sameKindFast = registerPoolRoute({
    ...fakeRoute("same-fast", 1, { status: "signed-in", credits: { remaining: 100, total: 100, endTime: SAME_EXP } }),
    kind: "perf-same",
  });
  try {
    await refreshPoolCredits({ force: true, only: ["perf-slow", "perf-fast", "same-slow", "same-fast"] });
    for (let i = 0; i < 4; i += 1) {
      noteRouteServed("perf-slow", 2500);
      noteRouteServed("perf-fast", 300);
      noteRouteServed("same-slow", 2500);
      noteRouteServed("same-fast", 300);
    }
    const perfSnap = routePerfSnapshot("perf-fast");
    ok("routePerfSnapshot 记录成功耗时与成功率",
      perfSnap?.samples === 4 && perfSnap.avgHeaderMs === 300 && perfSnap.successRate === 100,
      perfSnap);
    const ranked = orderedRoutesFor(MODEL, { mutate: false }).map((x) => x.routeKey);
    ok("跨渠道同档优先选择响应更快且更健康的路由",
      ranked.indexOf("perf-fast") >= 0 && ranked.indexOf("perf-slow") >= 0 &&
      ranked.indexOf("perf-fast") < ranked.indexOf("perf-slow"),
      ranked);
    ok("同渠道多槽位不受耗时影响，严格保留注册序",
      ranked.indexOf("same-slow") >= 0 && ranked.indexOf("same-fast") >= 0 &&
      ranked.indexOf("same-slow") < ranked.indexOf("same-fast"),
      ranked);
    const perfDoc = await poolStatusDocument({ refresh: false });
    const fastRow = perfDoc.pool.routes.find((r) => r.key === "perf-fast");
    ok("状态文档透出 avgHeaderMs", fastRow?.avgHeaderMs === 300, fastRow?.avgHeaderMs);
  } finally {
    perfSlow();
    perfFast();
    sameKindSlow();
    sameKindFast();
  }

  // WorkBuddy WMI CIM_DATETIME 时区偏移（+480 三位分钟 / -0500 四位）契约验证。
  const wbVariantsSrc = readFileSync(new URL("../lib/providers/workbuddy/variants-CnrmSn0Q.js", import.meta.url), "utf8");
  const wmiReMatch = wbVariantsSrc.match(/\.match\((\/\([^)]+\)[^/]+\/)\)/);
  ok("WorkBuddy WMI 正则支持三位分钟偏移（+480）",
    wbVariantsSrc.includes("([+-]\\d{3,4})") && wbVariantsSrc.includes("wmicUnavailable"),
    wmiReMatch?.[1]);
  const wmiRe = /(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.\d+([+-]\d{3,4})/;
  const parseWmi = (line) => {
    const m = line.match(wmiRe);
    if (!m) return NaN;
    const [, y, mo, d, h, mi, s, off] = m;
    const offsetMinutes = off.length === 4
      ? Number(off)
      : (off[0] === "-" ? -1 : 1) * (Number(off.slice(1, 3)) * 60 + Number(off.slice(3, 5)));
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) - offsetMinutes * 60_000;
  };
  ok("WorkBuddy WMI +480 与 -0500 偏移准确换算为 UTC",
    parseWmi("20261224230000.123456+480") === Date.UTC(2026, 11, 24, 15, 0, 0) &&
    parseWmi("20261224230000.123456-0500") === Date.UTC(2026, 11, 25, 4, 0, 0));
}

if (failed > 0) {
  console.error("\ncheck-pool-core: " + failed + " 项失败");
  process.exit(1);
}
console.log("\ncheck-pool-core: 全部通过");
