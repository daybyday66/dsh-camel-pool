#!/usr/bin/env node
// 用归一化与回环服务验证手动、自动签到与一键汇总。只使用合成账号和离线验证组件。
import assert from "node:assert/strict";
import { listenForBrowser } from "../lib/shared/browser-loopback.js";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();
await import("./check-dumate-checkin.mjs");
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

// ── 离线全流程：DuMate 加密 Cookie 双端签到 / AStudio custom 签到 / 小浣熊状态收紧 ──
import http from "node:http";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const panelMod = await import("../lib/panel.js");
const dumateMod = await import("../lib/providers/dumate/index.js");
const customCreditsMod = await import("../lib/providers/pool/custom-credits.js");
const xhxMod = await import("../lib/providers/xiaohuanxiong/index.js");

function beijingYmd(now = Date.now()) {
  const d = new Date(now + 8 * 60 * 60 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function encryptDumate(cookies, keyBuf) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBuf, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(cookies), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => { try { resolve(JSON.parse(raw || "{}")); } catch { resolve({}); } });
  });
}

const tempRoot = mkdtempSync(join(tmpdir(), "dsh-claims-test-"));
const prevDshHome = process.env.DSH_HOME;
const prevDumateDir = process.env.DSH_DUMATE_DIR;
const prevPort = process.env.DSH_DUMATE_PORT;
const prevDumateBase = process.env.DSH_DUMATE_API_BASE_URL;
const prevAstronBase = process.env.DSH_ASTRON_API_BASE;
const prevXhxOrigin = process.env.DSH_XIAOHUANXIONG_ORIGIN;
const prevXhxAuth = process.env.DSH_XIAOHUANXIONG_AUTH_FILE;
let mockServer;

try {
  const dumateDir = join(tempRoot, "dumate");
  const dshHome = join(tempRoot, "dsh");
  mkdirSync(dumateDir, { recursive: true });
  mkdirSync(join(dshHome, "connect-auth"), { recursive: true });
  process.env.DSH_HOME = dshHome;
  process.env.DSH_DUMATE_DIR = dumateDir;
  process.env.DSH_DUMATE_PORT = "";

  // DuMate fixtures
  const keyBuf = randomBytes(32);
  const dumateCookies = [
    { name: "BDUSS", value: "mock-bduss", domain: ".baidu.com", expirationDate: Math.floor(Date.now() / 1000) + 3600 },
    { name: "bce-user-info", value: "\"mock-csrf\"", domain: "127.0.0.1", expirationDate: Math.floor(Date.now() / 1000) + 3600 },
  ];
  const enc = encryptDumate(dumateCookies, keyBuf);
  const dec = dumateMod.decryptDumateCookies(enc, keyBuf);
  assert.equal(dec.length, 2);
  writeFileSync(join(dumateDir, ".cookie-key"), keyBuf);
  const account = id => writeFileSync(join(dumateDir, "auth.json"), JSON.stringify({
    activeProviderType: "bce", cookies: enc, activeProfileId: id,
    accountProfiles: [{ profileId: id, loginType: "bce", bceAccountId: id }],
  }));
  account("fixture-1");
  const catalog = join(dumateDir, "xdg", "test", "config", "opencode");
  mkdirSync(catalog, { recursive: true });
  writeFileSync(join(catalog, "opencode.json"), JSON.stringify({
    provider: { QianfanPersonalQuota: { options: { baseURL: "http://127.0.0.1:1" }, models: { "qwen38-flash": {}, "model-routing": {} } } },
  }));

  // AStudio fixtures
  const astronFile = join(tempRoot, "astron-session.json");
  writeFileSync(astronFile, JSON.stringify({ ssoSessionId: "mock-sso", token: "mock-tok", accountId: "mock-acc" }));
  writeFileSync(join(dshHome, "connect-auth", "astudio.key"), "mock-key\n");
  writeFileSync(join(dshHome, "connect-auth", "plain.key"), "mock-key\n");
  writeFileSync(join(dshHome, "connect-channels.json"), JSON.stringify({
    version: 1,
    channels: [
      { id: "astudio", kind: "custom", displayName: "讯飞 AStudio", baseUrl: "http://127.0.0.1:18771/v1", apiPath: "/chat/completions", models: ["xdeepseek-flash-in"], creditsProbe: "astron", creditsFile: astronFile },
      { id: "plain", kind: "custom", displayName: "普通自定义", baseUrl: "https://example.invalid/v1", apiPath: "/chat/completions", models: ["m"] },
    ],
  }, null, 2));

  // Xiaohuanxiong fixtures
  const xhxFile = join(tempRoot, "xhx-auth.json");
  writeFileSync(xhxFile, JSON.stringify({ access_token: "mock-xhx-token" }));
  process.env.DSH_XIAOHUANXIONG_AUTH_FILE = xhxFile;

  const today = beijingYmd();
  let dmIssued = false;
  let dmTotal = 4500;
  let dmMode = "normal";
  let dmGrants = [];
  let dmPostCount = 0;
  let dmSawVersion = "";

  let astMode = "claimable"; // claimable | granted_today | none
  let astBalance = 1306;
  let astCompleteCount = 0;

  let xhxStatus = "claimable"; // claimable | claimed | weird_status

  const handlers = new Map();
  const webCtx = { webServer: { register({ path, handler }) {
    handlers.set(path, handler);
    return () => handlers.delete(path);
  } } };
  const stopXhx = xhxMod.applyXiaohuanxiongRoutes(webCtx, {});
  const stopDuMate = dumateMod.applyDumateRoutes(webCtx, {});
  let balanceReads = 0, billReads = 0;
  let tickets = 0, quotas = 0, prepared = 0, submitted = 0;
  let upstreamStatus = 200, claimMode = "ok";
  const chats = [];
  mockServer = http.createServer(async (req, res) => {
    if (handlers.has(req.url)) return handlers.get(req.url)(req, res);
    function send(doc, status = 200) {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(doc));
    }
    if (req.url.startsWith("/api/dumate/points/quota_overview?")) {
      quotas++;
      return send({ code: 0, result: { totalPoints: 800, usedPoints: 20, incremental: dmGrants } });
    }
    if (req.url === "/api/dumate/app/token/get") {
      tickets++;
      return send({ code: 0, result: { token: "fixture-" + tickets, expired_at: new Date(Date.now() + 3600000).toISOString() } });
    }
    if (req.url === "/gateway/apis/v1/chat/completions") {
      chats.push({ headers: req.headers, body: await readJsonBody(req) });
      if (upstreamStatus !== 200) return send({ error: { code: "fixture" } }, upstreamStatus);
      res.writeHead(200, { "content-type": "text/event-stream" });
      return res.end("data: OK\n\ndata: [DONE]\n\n");
    }
    if (req.url === "/api/web/points/v2/daily-claim/prepare") {
      prepared++;
      if (claimMode === "already") return send({ code: 1000204 });
      return send({ code: 0, data: { claim_token: "server-only-fixture", points: 300 } });
    }
    if (req.url === "/api/web/points/v2/daily-claim") {
      submitted++;
      const body = await readJsonBody(req);
      if (claimMode === "expired") return send({ code: 1000203 });
      if (claimMode === "invalid") return send({ code: 1000201 });
      if (claimMode === "ambiguous") return send({ code: 0, data: { status: "claimed" } });
      if (body.claim_token !== "server-only-fixture" || body.captcha_param !== "fixture") return send({ code: -1 });
      xhxStatus = "claimed";
      if (claimMode === "lost-response") return req.socket.destroy();
      return send({ code: 0, data: { status: "claimed", granted_points: 300, available_points: 6300 } });
    }
    const url = req.url || "/";
    // DuMate routes
    if (url === "/api/dumate/points/loginBonusInfo") {
      if (dmMode === "info-down") return send({}, 503);
      if (dmMode === "info-malformed") return send({ code: 0, result: {} });
      if (dmMode === "info-partial") return send({ code: 0, result: { signInDays: [] } });
      if (dmMode === "info-dated") return send({ code: 0, result: { signInDays: [today] } });
      if (dmMode === "unauthorized") {
        res.writeHead(302, { location: "https://login.bce.baidu.com" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        code: 0,
        success: true,
        result: { totalTimes: dmIssued ? 10 : 9, totalPoints: dmTotal, hasIssued: dmIssued, signInDays: dmIssued ? [today] : [] },
      }));
      return;
    }
    if (url === "/api/dumate/points/loginBonus" && req.method === "POST") {
      dmPostCount += 1;
      dmSawVersion = String(req.headers["dumate-version"] || "");
      if (dmMode === "desktop") return send({ result: {
        code: 410105, success: false, message: "您当前版本无法参加此活动，请更新成最新版本", result: false,
      } });
      if (dmMode === "other-error") return send({ code: 410106, success: false, message: "活动暂不可用" });
      if (dmMode === "busy") return send({ code: 410107, success: false, message: "请勿重复请求" });
      if (dmMode === "lost") {
        dmIssued = true;
        dmTotal += 300;
        return req.socket.destroy();
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (dmMode === "unconfirmed") {
        res.end(JSON.stringify({ code: 0, success: true, result: false }));
        return;
      }
      dmIssued = true;
      dmTotal += 500;
      res.end(JSON.stringify({ code: 0, success: true, result: true }));
      return;
    }

    // AStudio routes
    if (url === "/xingchen-studio/client-popups/pending") {
      res.writeHead(200, { "content-type": "application/json" });
      const data = astMode === "claimable"
        ? [{ popupId: 2, popupCode: "DAILY_LOGIN_REWARD_V1", componentType: "DAILY_REWARD_DIALOG", priority: 100, instanceKey: today.replace(/-/g, ""), payload: { title: "今日登录积分" } }]
        : [];
      res.end(JSON.stringify({ flag: true, code: 0, desc: "成功", data }));
      return;
    }
    if (url === "/xingchen-studio/points/balance") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ flag: true, code: 0, desc: "成功", data: { totalBalance: astBalance, totalAmount: 1400, activityBalance: astBalance, activityTotal: 1400 } }));
      return;
    }
    if (url.startsWith("/xingchen-studio/points/details")) {
      res.writeHead(200, { "content-type": "application/json" });
      const items = astMode === "granted_today"
        ? [{ direction: "CREDIT", operation: "GRANT", amount: 100, sourceType: "ACTIVITY", reason: "每日登录赠送", createTime: `${today}T04:00:00` }]
        : [];
      res.end(JSON.stringify({ flag: true, code: 0, desc: "成功", data: { total: items.length, items } }));
      return;
    }
    if (url === "/xingchen-studio/client-popups/complete" && req.method === "POST") {
      const body = await readJsonBody(req);
      assert.equal(body.popupId, 2);
      assert.equal(body.completed, true);
      astCompleteCount += 1;
      astMode = "granted_today";
      astBalance += 100;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ flag: true, code: 0, desc: "成功", data: { dailyRewardStatus: "GRANTED" } }));
      return;
    }

    // Xiaohuanxiong routes
    if (url === "/api/web/office/v3/setting_info") {
      assert.equal(req.method, "GET");
      if (claimMode === "switch-on-read") writeFileSync(xhxFile, JSON.stringify({ access_token: "changed" }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { daily_point_claim: { enabled: true, status: xhxStatus, points: 300 } } }));
      return;
    }
    if (url === "/api/web/points/v1/balance") {
      balanceReads++;
      if (claimMode === "switch-on-balance") writeFileSync(xhxFile, JSON.stringify({ access_token: "different" }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { available_points: 6000, total_chargeable_points: 6000, daily_points: 300 } }));
      return;
    }
    if (url.startsWith("/api/web/points/v2/bills")) {
      billReads++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { items: [] } }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await listenForBrowser(mockServer);
  const port = mockServer.address().port;
  process.env.DSH_DUMATE_API_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.DSH_ASTRON_API_BASE = `http://127.0.0.1:${port}/xingchen-studio/`;
  process.env.DSH_XIAOHUANXIONG_ORIGIN = `http://127.0.0.1:${port}`;

  // DuMate assertions
  const dmCookieBuilt = dumateMod.buildDumateCookieAuth(dec, `http://127.0.0.1:${port}`);
  assert.ok(dmCookieBuilt.cookieStr.includes("bce-user-info=mock-csrf"));
  assert.equal(dmCookieBuilt.csrftoken, "mock-csrf");
  const route = await dumateMod.startDumateRoute();
  const [dmStBefore, dmCredits] = await Promise.all([dumateMod.dumateStatus(), route.credits()]);
  assert.equal(quotas, 1);
  assert.equal(dmCredits.credits.remain, 780);
  assert.deepEqual(route.models().map(m => m.id), ["qwen3.8-flash"]);
  const runChat = (model = "qwen3.8-flash", signal) => route.fetch(route.chatUrl(), {
    method: "POST", signal, headers: { authorization: "wrong", cookie: "wrong" },
    body: JSON.stringify({ model, stream: true, reasoning_effort: "high", messages: [], extra_parameters: { user_domain_id: "wrong" } }),
  });
  const responses = await Promise.all([runChat(), runChat()]);
  for (const resp of responses) assert.match(await resp.text(), /OK[\s\S]*DONE/);
  assert.equal(tickets, 1);
  assert.equal(chats[0].headers.authorization, "Bearer fixture-1");
  assert.equal(chats[0].headers.cookie, undefined);
  assert.equal(chats[0].body.extra_parameters.user_domain_id, "fixture-1");
  assert.equal(chats[0].body.model, "qwen38-flash");
  assert.equal(chats[0].body.reasoning_effort, undefined);
  assert.equal((await runChat("deepseek-v4.1-flash")).status, 403);
  await assert.rejects(runChat(undefined, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(chats.length, 2);
  account("fixture-2");
  upstreamStatus = 401;
  assert.equal((await runChat()).status, 401);
  assert.equal(chats.length, 3);
  assert.equal(tickets, 2);
  upstreamStatus = 200;
  assert.equal((await runChat()).status, 200);
  assert.equal(tickets, 3);
  assert.equal(chats.at(-1).headers["x-dumate-account-id"], "fixture-2");
  route._release();
  console.log("[claims] DuMate cloud stream, catalog, auth rotation, abort and no replay: PASS");
  assert.equal(dmStBefore.status, "signed-in");
  assert.equal(dmStBefore.checkin.claimable, true);
  const [dmFirst] = await Promise.all([dumateMod.dumateClaimCheckin(), dumateMod.dumateClaimCheckin()]);
  assert.deepEqual({ state: dmFirst.state, credited: dmFirst.credited }, { state: "claimed", credited: 500 });
  assert.equal(dmPostCount, 1);
  assert.match(dmSawVersion, /^\d+\.\d+\.\d+/);
  const dmSecond = await dumateMod.dumateClaimCheckin();
  assert.equal(dmSecond.state, "already-claimed");
  assert.equal(dmPostCount, 1);
  dmIssued = false;
  dmMode = "unconfirmed";
  const dmUnconf = await dumateMod.dumateClaimCheckin();
  assert.equal(dmUnconf.state, "failed"); // 绝不能误报 done
  const priorPosts = dmPostCount;
  dmMode = "info-malformed";
  assert.equal((await dumateMod.dumateClaimCheckin()).state, "failed");
  dmMode = "info-partial";
  assert.equal((await dumateMod.dumateClaimCheckin()).state, "failed");
  dmMode = "info-dated";
  assert.equal((await dumateMod.dumateClaimCheckin()).state, "already-claimed");
  assert.equal(dmPostCount, priorPosts, "缺失签到字段时不得盲领");
  dmMode = "lost";
  const recovered = await dumateMod.dumateClaimCheckin();
  assert.equal(recovered.state, "claimed");
  assert.equal(recovered.credited, 300);
  assert.equal(dmPostCount, priorPosts + 1, "断连时只核账、不重发");
  dmIssued = false;
  dmMode = "other-error";
  assert.equal((await dumateMod.dumateClaimCheckin()).state, "failed");
  dmMode = "busy";
  assert.equal((await dumateMod.dumateClaimCheckin()).state, "failed", "重复请求提示不能证明已签到");
  const dmChannel = { id: "dumate", kind: "dumate", displayName: "DuMate",
    statusPath: dumateMod.DUMATE_STATUS_PATH, checkinPath: dumateMod.DUMATE_CHECKIN_PATH };
  const dmOptions = { base: process.env.DSH_DUMATE_API_BASE_URL };
  const confirmDm = () => panelMod.claimOne(dmChannel, { ...dmOptions, confirmOnly: true });
  dmMode = "desktop";
  const dmRows = await panelMod.claimAll([dmChannel], { ...dmOptions, interactive: true });
  assert.equal(dmRows[0].state, "manual");
  assert.match(dmRows[0].note, /百度搭子.*立即签到/);
  assert.equal(summarizeClaims(dmRows).failed, 0);
  const postsAtGate = dmPostCount;
  const quotasAtGate = quotas;
  assert.equal((await panelMod.claimOne(dmChannel, dmOptions)).state, "manual");
  assert.equal((await confirmDm()).state, "manual");
  dmIssued = true;
  assert.equal((await confirmDm()).state, "done");
  assert.equal(dmPostCount, postsAtGate, "切回或重复点击不得重放被拒的签到");
  assert.equal(quotas, quotasAtGate, "正常确认不探余额或模型");
  dmIssued = false;
  dmMode = "info-down";
  const nowSec = Math.floor(Date.now() / 1000);
  const grant = (source, startDate) => ({ status: "active", source, startDate });
  dmGrants = [grant("daily_login_grant", nowSec), grant("login_bonus", nowSec - 86400), grant("login_bonus", nowSec + 86400)];
  assert.equal((await confirmDm()).state, "failed", "每日登录、昨日和未来签到都不能代替今日签到");
  dmGrants.push(grant("login_bonus", nowSec));
  assert.equal((await confirmDm()).state, "done");
  dmGrants = [];
  assert.equal(dmPostCount, postsAtGate);
  account("fixture-3");
  dmMode = "normal";
  assert.equal((await dumateMod.dumateClaimCheckin()).state, "claimed", "换号不继承客户端确认提示");
  assert.equal(dmPostCount, postsAtGate + 1);
  stopDuMate();
  console.log("[claims] DuMate 410105, read-only confirmation, account switch and distinct daily grants: PASS");
  dmMode = "unauthorized";
  const dmUnauth = await dumateMod.dumateClaimCheckin();
  assert.equal(dmUnauth.state, "signed-out");
  console.log("[claims] DuMate encrypted cookie dual check-in: PASS");

  // AStudio custom check-in assertions
  const astChannel = { id: "astudio", provider: "astudio", displayName: "讯飞 AStudio", kind: "custom", localOnly: true, baseUrl: "http://127.0.0.1:18771/v1", models: ["xdeepseek-flash-in"], creditsProbe: "astron", creditsFile: astronFile };
  const plainChannel = { id: "plain", provider: "plain", displayName: "普通自定义", kind: "custom", localOnly: true, baseUrl: "https://example.invalid/v1", models: ["m"] };
  assert.equal(customCreditsMod.hasCustomCheckin(astChannel), true);
  assert.equal(customCreditsMod.hasCustomCheckin(plainChannel), false);
  const astProbe = await customCreditsMod.probeCustomCheckin(astChannel);
  assert.equal(astProbe.state, "claimable");
  const astClaim1 = await panelMod.claimOne(astChannel);
  assert.equal(astClaim1.state, "claimed");
  assert.equal(astCompleteCount, 1);
  const astClaim2 = await panelMod.claimOne(astChannel);
  assert.equal(astClaim2.state, "done");
  assert.equal(astCompleteCount, 1);
  astMode = "none";
  const astNone = await panelMod.claimOne(astChannel);
  assert.equal(astNone.state, "unsupported");
  const plainClaim = await panelMod.claimOne(plainChannel);
  assert.equal(plainClaim.state, "unsupported");
  // probeChannel({ autoCheckin: true }) & runCheckinRetrySweep
  astMode = "claimable";
  writeFileSync(join(dshHome, ".dsh-checkin-retry.json"), JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
  const astAuto = await panelMod.probeChannel(astChannel, { autoCheckin: true });
  assert.equal(astAuto.checkin.state, "claimed");
  assert.equal(astCompleteCount, 2);
  astMode = "claimable";
  writeFileSync(join(dshHome, ".dsh-checkin-retry.json"), JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
  await panelMod.runCheckinRetrySweep({ prefs: () => ({ autoCheckin: true, disabledChannels: [] }), channels: () => [astChannel, plainChannel] });
  assert.equal(astCompleteCount, 3);
  console.log("[claims] AStudio custom check-in probe/claim/auto/sweep: PASS");

  // Xiaohuanxiong assertions
  await Promise.all([xhxMod.credits(), xhxMod.xiaohuanxiongStatus(), xhxMod.credits()]);
  assert.deepEqual([balanceReads, billReads], [1, 1]);
  const xhxManual = await xhxMod.xiaohuanxiongClaimCheckin();
  assert.equal(xhxManual.state, "manual-required");
  const mounted = xhxMod.buildXiaohuanxiongRouteSpec();
  assert.equal((await mounted.claimCheckin(() => false)).state, "unavailable");
  assert.equal((await mounted.claimCheckin()).reward, 300);
  assert.equal(submitted, 0);
  assert.equal(prepared, 0);
  const channel = { id: "xiaohuanxiong", kind: "xiaohuanxiong", displayName: "小浣熊",
    statusPath: xhxMod.XIAOHUANXIONG_STATUS_PATH, checkinPath: xhxMod.XIAOHUANXIONG_CHECKIN_PATH };
  const base = process.env.DSH_XIAOHUANXIONG_ORIGIN;
  const begin = async () => (await panelMod.claimAll([channel], { base, interactive: true }))[0];
  const complete = async (challenge, param = "fixture") => panelMod.claimOne(channel, { base,
    verification: { action: "complete", challengeId: challenge.challengeId, captchaParam: param } });
  assert.equal((await panelMod.probeChannel(channel, { base, autoCheckin: true })).checkin.state, "claimable");
  assert.equal(prepared, 0);
  const [a, b] = await Promise.all([1, 2].map(() => xhxMod.xiaohuanxiongClaimCheckin({ action: "prepare" })));
  assert.equal(a.challengeId, b.challengeId);
  assert.equal(prepared, 1);
  assert.ok(a.challengeId && !JSON.stringify(a).includes("server-only-fixture"));
  assert.equal((await complete(a, "")).state, "manual");
  assert.equal(submitted, 0);
  const resultsOnce = await Promise.all([complete(a), complete(a)]);
  assert.equal(resultsOnce.filter(x => x.state === "claimed").length, 1);
  assert.equal(submitted, 1);
  assert.equal((await xhxMod.xiaohuanxiongStatus()).checkin.checkedIn, true);
  assert.equal((await begin()).state, "done");
  assert.equal(prepared, 1);
  for (const [mode, state] of [["expired", "manual"], ["invalid", "manual"], ["ambiguous", "failed"], ["lost-response", "done"]]) {
    xhxStatus = "claimable";
    claimMode = mode;
    const start = await begin();
    assert.equal(start.state, "manual");
    assert.ok(start.challengeId);
    const prior = submitted;
    assert.equal((await complete(start)).state, state, mode);
    assert.equal(submitted, prior + 1);
  }
  xhxStatus = "claimable";
  claimMode = "already";
  assert.equal((await begin()).state, "done");
  claimMode = "ok";
  const switched = await begin();
  const beforeSwitch = submitted;
  writeFileSync(xhxFile, JSON.stringify({ access_token: "changed" }));
  assert.equal((await complete(switched)).state, "signed-out");
  assert.equal(submitted, beforeSwitch);
  writeFileSync(xhxFile, "{}");
  assert.equal((await begin()).state, "signed-out");
  writeFileSync(xhxFile, JSON.stringify({ access_token: "mock-xhx-token" }));
  const widget = await fetch(base + "/plugins/dsh-connect/xiaohuanxiong/verify", { headers: { "sec-fetch-dest": "iframe" } });
  assert.equal(widget.status, 200);
  assert.match(widget.headers.get("content-security-policy"), /sandbox allow-scripts;/);
  assert.doesNotMatch(await widget.text(), /mock-xhx-token|server-only-fixture|allow-same-origin/);
  stopXhx();
  console.log("[claims] Xiaohuanxiong interactive, duplicate, expiry, rejection, lost response and account switch: PASS");
  xhxStatus = "claimed";
  const xhxDone = await xhxMod.xiaohuanxiongClaimCheckin();
  assert.equal(xhxDone.state, "already-claimed");
  xhxStatus = "weird_status";
  const xhxWeird = await xhxMod.xiaohuanxiongClaimCheckin();
  assert.equal(xhxWeird.state, "failed"); // 未知状态不误报 already-claimed
  const xhxWeirdStatus = await xhxMod.xiaohuanxiongStatus({ force: true });
  assert.equal(xhxWeirdStatus.checkin.claimedToday, false);
  const requests = [prepared, submitted];
  xhxStatus = "claimed";
  assert.equal((await mounted.claimCheckin()).state, "already-claimed");
  claimMode = "switch-on-read";
  assert.equal((await mounted.claimCheckin()).state, "signed-out", "do not credit a stale account");
  claimMode = "switch-on-balance";
  assert.equal((await xhxMod.credits(null, { force: true })).obsolete, true, "drop the previous account's late balance");
  claimMode = "ok";
  writeFileSync(xhxFile, "{}");
  assert.equal((await xhxMod.xiaohuanxiongStatus()).status, "signed-out");
  writeFileSync(xhxFile, JSON.stringify({ access_token: "restored" }));
  assert.equal((await xhxMod.xiaohuanxiongStatus()).status, "signed-in", "do not reuse a signed-out snapshot after login");
  mounted.dispose();
  assert.equal((await mounted.claimCheckin()).state, "unavailable");
  assert.deepEqual([prepared, submitted], requests, "the scheduler cannot prepare or submit verification");
  console.log("[claims] Xiaohuanxiong tightened status/claim states: PASS");
} finally {
  mockServer?.close();
  if (prevPort === undefined) delete process.env.DSH_DUMATE_PORT; else process.env.DSH_DUMATE_PORT = prevPort;
  if (prevDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDshHome;
  if (prevDumateDir === undefined) delete process.env.DSH_DUMATE_DIR; else process.env.DSH_DUMATE_DIR = prevDumateDir;
  if (prevDumateBase === undefined) delete process.env.DSH_DUMATE_API_BASE_URL; else process.env.DSH_DUMATE_API_BASE_URL = prevDumateBase;
  if (prevAstronBase === undefined) delete process.env.DSH_ASTRON_API_BASE; else process.env.DSH_ASTRON_API_BASE = prevAstronBase;
  if (prevXhxOrigin === undefined) delete process.env.DSH_XIAOHUANXIONG_ORIGIN; else process.env.DSH_XIAOHUANXIONG_ORIGIN = prevXhxOrigin;
  if (prevXhxAuth === undefined) delete process.env.DSH_XIAOHUANXIONG_AUTH_FILE; else process.env.DSH_XIAOHUANXIONG_AUTH_FILE = prevXhxAuth;
  rmSync(tempRoot, { recursive: true, force: true });
}
