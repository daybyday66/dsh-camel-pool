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
  writeFileSync(join(dumateDir, "auth.json"), JSON.stringify({ activeProviderType: "bce", cookies: enc }));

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
  let dmMode = "normal"; // normal | unconfirmed | unauthorized
  let dmPostCount = 0;
  let dmSawVersion = "";

  let astMode = "claimable"; // claimable | granted_today | none
  let astBalance = 1306;
  let astCompleteCount = 0;

  let xhxStatus = "claimable"; // claimable | claimed | weird_status

  mockServer = http.createServer(async (req, res) => {
    const url = req.url || "/";
    // DuMate routes
    if (url === "/api/dumate/points/loginBonusInfo") {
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
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { daily_point_claim: { enabled: true, status: xhxStatus, points: 300 } } }));
      return;
    }
    if (url === "/api/web/points/v1/balance") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { available_points: 6000, total_chargeable_points: 6000, daily_points: 300 } }));
      return;
    }
    if (url.startsWith("/api/web/points/v2/bills")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, data: { items: [] } }));
      return;
    }
    res.writeHead(404);
    res.end("{}");
  });
  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const port = mockServer.address().port;
  process.env.DSH_DUMATE_API_BASE_URL = `http://127.0.0.1:${port}`;
  process.env.DSH_ASTRON_API_BASE = `http://127.0.0.1:${port}/xingchen-studio/`;
  process.env.DSH_XIAOHUANXIONG_ORIGIN = `http://127.0.0.1:${port}`;

  // DuMate assertions
  const dmCookieBuilt = dumateMod.buildDumateCookieAuth(dec, `http://127.0.0.1:${port}`);
  assert.ok(dmCookieBuilt.cookieStr.includes("bce-user-info=mock-csrf"));
  assert.equal(dmCookieBuilt.csrftoken, "mock-csrf");
  const dmStBefore = await dumateMod.dumateStatus();
  assert.equal(dmStBefore.status, "signed-in");
  assert.equal(dmStBefore.checkin.claimable, true);
  const dmFirst = await dumateMod.dumateClaimCheckin();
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
  const xhxManual = await xhxMod.xiaohuanxiongClaimCheckin();
  assert.equal(xhxManual.state, "manual-required");
  xhxStatus = "claimed";
  const xhxDone = await xhxMod.xiaohuanxiongClaimCheckin();
  assert.equal(xhxDone.state, "already-claimed");
  xhxStatus = "weird_status";
  const xhxWeird = await xhxMod.xiaohuanxiongClaimCheckin();
  assert.equal(xhxWeird.state, "failed"); // 未知状态不误报 already-claimed
  const xhxWeirdStatus = await xhxMod.xiaohuanxiongStatus({ force: true });
  assert.equal(xhxWeirdStatus.checkin.claimedToday, false);
  console.log("[claims] Xiaohuanxiong tightened status/claim states: PASS");
} finally {
  mockServer?.close();
  if (prevDshHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDshHome;
  if (prevDumateDir === undefined) delete process.env.DSH_DUMATE_DIR; else process.env.DSH_DUMATE_DIR = prevDumateDir;
  if (prevDumateBase === undefined) delete process.env.DSH_DUMATE_API_BASE_URL; else process.env.DSH_DUMATE_API_BASE_URL = prevDumateBase;
  if (prevAstronBase === undefined) delete process.env.DSH_ASTRON_API_BASE; else process.env.DSH_ASTRON_API_BASE = prevAstronBase;
  if (prevXhxOrigin === undefined) delete process.env.DSH_XIAOHUANXIONG_ORIGIN; else process.env.DSH_XIAOHUANXIONG_ORIGIN = prevXhxOrigin;
  if (prevXhxAuth === undefined) delete process.env.DSH_XIAOHUANXIONG_AUTH_FILE; else process.env.DSH_XIAOHUANXIONG_AUTH_FILE = prevXhxAuth;
  rmSync(tempRoot, { recursive: true, force: true });
}
