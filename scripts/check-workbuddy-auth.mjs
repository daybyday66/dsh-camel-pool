#!/usr/bin/env node
/**
 * WorkBuddy 401 分类、HTML 错误净化、响应式 forceRefresh、shim 自动续期重试、
 * 池内核鉴权失活不保留 stale 余额与客户端错误翻译回归测试。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

installHostDepsStub();

const { configureDshHome } = await import("../lib/shared/dsh-home.js");
const { stripHtmlSummary, safeMessage } = await import("../lib/shared/http.js");
const {
  O: classifyUpstreamError,
  b: WorkBuddyCredentialStore,
  _: WorkBuddyCatalog,
  D: WorkBuddyUpstreamClient,
  isWorkBuddyAuthError,
} = await import("../lib/providers/workbuddy/variants-CnrmSn0Q.js");
const { formatBalance: formatXhxBalance, parseGrantExpiryMs } = await import("../lib/providers/xiaohuanxiong/index.js");
const { formatLingxiCredits } = await import("../lib/providers/lingxi/index.js");
const { resolveCreditExpiry } = await import("../lib/shared/credit-expiry.js");
const { createWorkBuddyShim } = await import("../lib/providers/workbuddy/index.js");
const {
  registerPoolRoute,
  unregisterPoolRoute,
  refreshPoolCredits,
  poolRouteCredits,
  clearBreakers,
} = await import("../lib/shared/pool.js");

let passed = 0;
function ok(label) {
  passed += 1;
  console.log(`  [wb-auth] ok: ${label}`);
}

const OPENRESTY_401 = "<html>\n<head><title>401 Authorization Required</title></head>\n<body>\n<center><h1>401 Authorization Required</h1></center>\n<hr><center>openresty</center>\n</body>\n</html>";

const tmpHome = mkdtempSync(join(tmpdir(), "camel-wb-auth-"));
configureDshHome(tmpHome);

try {
  // 1. HTML error summarization & safeMessage
  assert.equal(
    stripHtmlSummary(OPENRESTY_401),
    "401 Authorization Required"
  );
  assert.equal(
    stripHtmlSummary(`workbuddy upstream returned non-JSON (http 401): ${OPENRESTY_401}`),
    "workbuddy upstream returned non-JSON (http 401): 401 Authorization Required"
  );
  assert.equal(stripHtmlSummary("HTTP 503"), "HTTP 503");
  const safeHtml = safeMessage(new Error(`bad ${OPENRESTY_401}`));
  assert.doesNotMatch(safeHtml, /<html|<head|<title/i);
  assert.equal(safeHtml, "bad 401 Authorization Required");
  assert.match(safeMessage(new Error("failed token=secret123")), /token=\[redacted\]/);
  ok("stripHtmlSummary and safeMessage condense HTML and redact tokens");

  // 2. classifyUpstreamError & isWorkBuddyAuthError
  assert.equal(classifyUpstreamError(401, ""), "session_dead");
  assert.equal(classifyUpstreamError(401, OPENRESTY_401), "session_dead");
  assert.equal(classifyUpstreamError(400, "401 Authorization Required"), "session_dead");
  assert.equal(classifyUpstreamError(400, "Offline user session not found"), "session_dead");
  assert.equal(isWorkBuddyAuthError(Object.assign(new Error("boom"), { status: 401 })), true);
  assert.equal(isWorkBuddyAuthError(Object.assign(new Error("boom"), { kind: "session_dead" })), true);
  assert.equal(isWorkBuddyAuthError(new Error("workbuddy upstream session_dead (http 401): 401 Authorization Required")), true);
  assert.equal(isWorkBuddyAuthError(new Error("HTTP 503")), false);
  ok("classifyUpstreamError(401) and isWorkBuddyAuthError");

  // 3. readEnvelope via WorkBuddyUpstreamClient against mock 401 HTML server
  //    (Verify via WorkBuddyCredentialStore.forceRefresh + createWorkBuddyShim below;
  //     also directly test readEnvelope shape using a mock response through global fetch? No,
  //     WorkBuddyUpstreamClient uses directFetch with hardcoded HTTPS base; we test the shim
  //     and error helpers end-to-end below.)

  // 4. WorkBuddyCredentialStore.forceRefresh()
  const ownPath = join(tmpHome, ".wbtest-auth.json");
  const desktopPath = join(tmpHome, "absent-desktop.info");
  const farFuture = Date.now() + 25 * 24 * 60 * 60 * 1000;
  writeFileSync(ownPath, JSON.stringify({
    version: 1,
    credential: {
      accessToken: "tok-old",
      refreshToken: "rt-1",
      expiresAtMs: farFuture,
      domain: "www.workbuddy.cn",
      uid: "u-1",
      signedInBy: "scan",
      source: "dsh",
    },
  }));

  let refreshCalls = 0;
  let refreshMode = "ok";
  const store = new WorkBuddyCredentialStore({
    ownPath,
    desktopPath,
    refresh: async (cred) => {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 25));
      if (refreshMode === "fail") {
        throw new Error(`workbuddy upstream session_dead (http 401): ${OPENRESTY_401}`);
      }
      return {
        accessToken: `tok-new-${refreshCalls}`,
        refreshToken: `rt-new-${refreshCalls}`,
        expiresInSec: 3600,
        domain: cred.domain,
      };
    },
  });

  // Far-future token does NOT trigger resolve() refresh
  const initial = await store.resolve();
  assert.equal(initial.accessToken, "tok-old");
  assert.equal(refreshCalls, 0);

  // Concurrent forceRefresh calls share single-flight and persist
  const [r1, r2] = await Promise.all([store.forceRefresh(initial), store.forceRefresh(initial)]);
  assert.equal(refreshCalls, 1);
  assert.equal(r1.accessToken, "tok-new-1");
  assert.equal(r2.accessToken, "tok-new-1");
  const saved = JSON.parse(readFileSync(ownPath, "utf8")).credential;
  assert.equal(saved.accessToken, "tok-new-1");
  assert.equal(saved.refreshToken, "rt-new-1");
  assert.equal(saved.signedInBy, "scan");
  ok("forceRefresh refreshes far-future token, deduplicates single-flight, persists");

  // Already-rotated token returns immediately without hitting refresh again
  const rotated = await store.forceRefresh(initial);
  assert.equal(rotated.accessToken, "tok-new-1");
  assert.equal(refreshCalls, 1);
  ok("forceRefresh skips redundant refresh when accessToken already rotated");

  // Failed forceRefresh NEVER falls back to stale token and cools down for 60s
  refreshMode = "fail";
  await assert.rejects(() => store.forceRefresh(rotated), (err) => {
    assert.equal(err.status, 401);
    assert.equal(err.kind, "session_dead");
    assert.doesNotMatch(err.message, /<html|<head/i);
    return true;
  });
  assert.equal(refreshCalls, 2);
  await assert.rejects(() => store.forceRefresh(rotated), (err) => err.status === 401 && err.kind === "session_dead");
  assert.equal(refreshCalls, 2, "cooldown must prevent hammering refresh endpoint");
  ok("forceRefresh failure throws session_dead without fallback and enforces cooldown");

  // A late refresh must not replace a newer QR sign-in, even across stores.
  for (const proactive of [false, true]) {
    const path = join(tmpHome, "switch-" + proactive + ".json");
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    const active = new WorkBuddyCredentialStore({ ownPath: path, desktopPath, refresh: async () => {
      started.resolve();
      return gate.promise;
    } });
    const newer = new WorkBuddyCredentialStore({ ownPath: path, desktopPath });
    const first = { ...rotated, expiresAtMs: 1, signedInBy: "scan" };
    await active.saveOwn(first);
    const old = proactive ? active.resolve() : active.forceRefresh(first);
    await started.promise;
    await newer.saveOwn({ ...first, uid: "replacement", accessToken: "new-session", expiresAtMs: farFuture });
    gate.resolve({ accessToken: "obsolete-refresh", expiresInSec: 3600 });
    await assert.rejects(old, err => err.kind === "superseded");
    assert.equal((await active.resolve()).uid, "replacement");
    assert.equal((await active.current()).accessToken, "new-session");
  }
  ok("a completed sign-in wins over both late refresh paths");

  // 5. createWorkBuddyShim: upstream 401 -> forceRefresh -> retry 200; and refresh failure -> 401 session_dead
  const ownPath2 = join(tmpHome, ".wbshim-auth.json");
  writeFileSync(ownPath2, JSON.stringify({
    version: 1,
    credential: {
      accessToken: "shim-tok-old",
      refreshToken: "shim-rt-1",
      expiresAtMs: farFuture,
      domain: "www.workbuddy.cn",
      uid: "u-shim",
      source: "dsh",
    },
  }));
  let shimRefreshMode = "ok";
  const shimStore = new WorkBuddyCredentialStore({
    ownPath: ownPath2,
    desktopPath,
    refresh: async () => {
      if (shimRefreshMode === "fail") throw new Error("refresh revoked");
      return { accessToken: "shim-tok-new", refreshToken: "shim-rt-2", expiresInSec: 3600 };
    },
  });
  const chatAttempts = [];
  const shimClient = {
    async chatStream(cred) {
      chatAttempts.push(cred.accessToken);
      if (cred.accessToken === "shim-tok-old" || cred.accessToken === "shim-tok-dead") {
        return { ok: false, status: 401, kind: "session_dead", message: OPENRESTY_401 };
      }
      const sse = 'data: {"id":"1","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
      return { ok: true, response: new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }) };
    },
  };
  const shim = createWorkBuddyShim({ store: shimStore, client: shimClient, catalog: new WorkBuddyCatalog() });
  await shim.ready;
  try {
    // 5a. Auto-refresh + retry succeeds
    const okRes = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${shim.token()}` },
      body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.text();
    assert.match(okBody, /"OK"/);
    assert.deepEqual(chatAttempts, ["shim-tok-old", "shim-tok-new"]);
    ok("createWorkBuddyShim auto-refreshes on 401 and retries once to 200");

    // 5b. Dead token + failed refresh -> HTTP 401 session_dead (clean text)
    writeFileSync(ownPath2, JSON.stringify({
      version: 1,
      credential: {
        accessToken: "shim-tok-dead",
        refreshToken: "shim-rt-bad",
        expiresAtMs: farFuture,
        domain: "www.workbuddy.cn",
        uid: "u-shim",
        source: "dsh",
      },
    }));
    shimRefreshMode = "fail";
    const failRes = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${shim.token()}` },
      body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(failRes.status, 401);
    const failJson = await failRes.json();
    assert.equal(failJson.error.type, "session_dead");
    assert.doesNotMatch(failJson.error.message, /<html|<head/i);
    ok("createWorkBuddyShim returns clean HTTP 401 session_dead when refresh fails");

    // 5c. repairToolPairing large payload sanity (runs via shim)
    writeFileSync(ownPath2, JSON.stringify({
      version: 1,
      credential: {
        accessToken: "shim-tok-new",
        refreshToken: "shim-rt-2",
        expiresAtMs: farFuture,
        domain: "www.workbuddy.cn",
        uid: "u-shim",
        source: "dsh",
      },
    }));
    const bigMessages = [{ role: "tool", tool_call_id: "orphan-0", content: "x" }];
    for (let i = 0; i < 600; i += 1) {
      bigMessages.push({
        role: "assistant",
        tool_calls: [
          { id: `call-${i}`, type: "function", function: { name: "read", arguments: "{}" } },
          { id: `dangling-${i}`, type: "function", function: { name: "write", arguments: "{}" } },
        ],
      });
      bigMessages.push({ role: "tool", tool_call_id: `call-${i}`, content: "ok" });
    }
    const t0 = Date.now();
    const bigRes = await fetch(`${shim.baseUrl()}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${shim.token()}` },
      body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: bigMessages }),
    });
    assert.equal(bigRes.status, 200);
    await bigRes.text();
    assert.ok(Date.now() - t0 < 5000, "repairToolPairing should run in linear time");
    ok("repairToolPairing handles 1200+ messages quickly");
  } finally {
    await shim.close();
  }

  // 6. Pool kernel: auth 401 clears stale balance; transient network keeps stale balance
  const routeKey = "wb-auth-test-route";
  let mode = "ok";
  registerPoolRoute({
    key: routeKey,
    kind: "workbuddy",
    providerId: routeKey,
    channelId: routeKey,
    displayName: "WB Test",
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "t",
    models: () => [],
    credits: async () => {
      if (typeof mode === "function") return mode();
      if (mode === "ok") return { credits: { total: 1234, accounts: [{ remain: 1234 }] } };
      if (mode === "net") throw new Error("fetch failed");
      throw new Error(`workbuddy upstream returned non-JSON (http 401): ${OPENRESTY_401}`);
    },
  });
  try {
    await refreshPoolCredits({ force: true, only: [routeKey] });
    assert.equal(poolRouteCredits(routeKey)?.remaining, 1234);
    assert.equal(poolRouteCredits(routeKey)?.stale, false);

    mode = "net";
    await refreshPoolCredits({ force: true, only: [routeKey] });
    assert.equal(poolRouteCredits(routeKey)?.remaining, 1234);
    assert.equal(poolRouteCredits(routeKey)?.stale, true);

    mode = "auth";
    await refreshPoolCredits({ force: true, only: [routeKey] });
    const afterAuth = poolRouteCredits(routeKey);
    assert.equal(afterAuth?.signedOut, true);
    assert.equal(afterAuth?.stale, false);
    assert.equal(afterAuth?.remaining, undefined);
    assert.doesNotMatch(String(afterAuth?.error ?? ""), /<html|<head/i);
    const { poolQuotaSnapshot } = await import("../lib/core/status-document.js");
    const { quotaDocument } = await import("../lib/providers/pool/local-api.js");
    const { invalidatePoolCredits } = await import("../lib/shared/pool.js");
    const status = () => quotaDocument(poolQuotaSnapshot(), []).channels.find(c => c.key === routeKey);
    assert.equal(status().status, "offline");
    assert.equal(status().balance, null);
    invalidatePoolCredits(routeKey);
    mode = "net";
    await refreshPoolCredits({ force: true, only: [routeKey] });
    assert.equal(status().status, "error");
    assert.ok(!poolRouteCredits(routeKey).signedOut);
    mode = "ok";
    await refreshPoolCredits({ force: true, only: [routeKey] });
    assert.equal(status().status, "ok");
    assert.equal(status().balance, 1234);
    ok("quota distinguishes a dead login from a transient outage and recovers");
    const reading = Promise.withResolvers();
    const pending = Promise.withResolvers();
    mode = () => { reading.resolve(); return pending.promise; };
    const previous = refreshPoolCredits({ force: true, only: [routeKey] });
    await reading.promise;
    invalidatePoolCredits(routeKey);
    mode = "ok";
    await refreshPoolCredits({ force: true, only: [routeKey] });
    pending.reject(new Error("session_dead (http 401)"));
    await previous;
    assert.equal(status().status, "ok");
    assert.equal(status().balance, 1234);
    ok("late expiry from the previous login cannot overwrite the new balance");
  } finally {
    clearBreakers(routeKey);
    unregisterPoolRoute(routeKey);
  }

  // 7. Client error helpers inside lib/client.js sandbox
  const clientCode = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
  const netSlice = readFileSync(new URL("../src/client/shared/net-error.js", import.meta.url), "utf8");
  const ctx = vm.createContext({ navigator: { language: "zh-CN" } });
  vm.runInContext(`${netSlice}\nglobalThis.__helpers = { netIssue, cleanErrorText, authIssue, plainError };`, ctx);
  const { cleanErrorText, authIssue, plainError } = ctx.__helpers;
  assert.equal(cleanErrorText(`workbuddy upstream returned non-JSON (http 401): ${OPENRESTY_401}`), "workbuddy upstream returned non-JSON (http 401): 401 Authorization Required");
  assert.equal(authIssue(`workbuddy upstream returned non-JSON (http 401): ${OPENRESTY_401}`), "expired");
  assert.equal(authIssue("HTTP 503"), "");
  assert.equal(plainError("HTTP 503"), "HTTP 503");
  assert.equal(plainError("fetch failed"), "连接失败");
  assert.equal(plainError("request timed out"), "请求超时");
  assert.match(clientCode, /function cleanErrorText\(/);
  assert.match(clientCode, /function authIssue\(/);
  assert.match(clientCode, /openReloginForRoute/);
  ok("client cleanErrorText / authIssue / plainError and relogin wiring");

  // 8. WorkBuddy precise decimals + capacity + pool extractCredits fallback
  const wbTotalRoute = "wb-total-fallback-test";
  registerPoolRoute({
    key: wbTotalRoute,
    kind: "workbuddy",
    providerId: wbTotalRoute,
    channelId: wbTotalRoute,
    displayName: "WB Total",
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "t",
    models: () => [],
    credits: async () => ({
      credits: {
        total: 2808.98,
        accounts: [
          { packageName: "Base", remain: 0, size: 500 },
          { packageName: "Bonus", remain: 2808.98, size: 4011 },
        ],
      },
    }),
  });
  try {
    await refreshPoolCredits({ force: true, only: [wbTotalRoute] });
    const c = poolRouteCredits(wbTotalRoute);
    assert.equal(c?.remaining, 2808.98);
    assert.equal(c?.total, 4511);
    ok("pool extractCredits derives total capacity from package sizes when only total=remain is passed");
  } finally {
    unregisterPoolRoute(wbTotalRoute);
  }

  // 8b. WorkBuddy explicit { remain, total } preserves capacity even when packages omit sizes
  const wbExplicitRoute = "wb-explicit-total-test";
  registerPoolRoute({
    key: wbExplicitRoute,
    kind: "workbuddy",
    providerId: wbExplicitRoute,
    channelId: wbExplicitRoute,
    displayName: "WB Explicit",
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: () => "t",
    models: () => [],
    credits: async () => ({
      credits: { remain: 2808.98, total: 4511, accounts: [{ remain: 2808.98 }] },
    }),
  });
  try {
    await refreshPoolCredits({ force: true, only: [wbExplicitRoute] });
    const c = poolRouteCredits(wbExplicitRoute);
    assert.equal(c?.remaining, 2808.98);
    assert.equal(c?.total, 4511);
    ok("pool extractCredits keeps explicit remain/total separate");
  } finally {
    unregisterPoolRoute(wbExplicitRoute);
  }

  // 8c. Exercise the real billing parser without loading a desktop identity or sending a request.
  const billingModule = new URL("../lib/providers/workbuddy/variants-CnrmSn0Q.js?precision", import.meta.url);
  const expiry = Date.UTC(2030, 0, 1);
  const Accounts = ["A", "B"].map(PackageName => ({
    PackageName, CycleCapacitySizePrecise: "1", CycleCapacityRemainPrecise: "0.004", DeductionEndTime: expiry,
  }));
  const fixture = { code: 0, data: { Response: { Data: { Accounts } } } };
  let intercepted = false;
  const hook = registerHooks({
    resolve(id, context, next) {
      if (context.parentURL !== billingModule.href || id !== "../../shared/net-rescue.js") return next(id, context);
      intercepted = true;
      const source = "export const directFetch = async () => Response.json(" + JSON.stringify(fixture) + ");";
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
    },
  });
  try {
    const { D: BillingClient } = await import(billingModule);
    assert.ok(intercepted, "the mock billing transport must be installed");
    const client = new BillingClient({ resolveChatIdentity: () => undefined });
    const result = await client.fetchCredits({ domain: "www.workbuddy.cn", uid: "fixture", accessToken: "fixture" });
    assert.equal(result.total, 0.01);
    assert.equal(result.capacity, 2);
    assert.deepEqual(result.accounts.map(pack => pack.remain), [0.004, 0.004]);
    assert.deepEqual(result.accounts.map(pack => pack.endTimeMs), [expiry, expiry]);
    ok("WorkBuddy preserves sub-cent package balances before rounding the wallet total");
  } finally {
    hook.deregister();
  }

  // 9. Xiaohuanxiong type=income bills: expiry parsing, active total, FIFO allocation, earliest active expiry
  const fixedNow = Date.parse("2026-12-25T10:00:00+08:00");
  const xhxDoc = { data: { available_points: 6373, daily_points: 373, reward_points: 6000, total_chargeable_points: 6373 } };
  const xhxBills = {
    items: [
      { biz_type: "daily_grant", event_name: "每日积分领取", points: 300, grant_at: "2026-12-25T00:00:00+08:00", expire_at: "2026-12-31T23:59:59+08:00" },
      { biz_type: "daily_grant", event_name: "每日积分发放", points: 300, grant_at: "2026-12-24T00:00:00+08:00", expire_at: "2026-12-30T23:59:59+08:00" },
      { biz_type: "daily_grant", event_name: "每日积分发放", points: 300, grant_at: "2026-12-19T00:00:00+08:00", expire_at: "2026-12-25T23:59:59+08:00" },
      { biz_type: "daily_grant", event_name: "已过期包", points: 300, grant_at: "2026-12-15T00:00:00+08:00", expire_at: "2026-12-21T23:59:59+08:00" },
      { biz_type: "reward_grant", event_name: "新人注册礼包", points: 3000, created_at: "2026-12-15T04:23:44+08:00", subtitle: "2026-12-15 04:23 · 有效期 1 年" },
      { biz_type: "reward_grant", event_name: "桌面端登录奖励", points: 3000, created_at: "2026-12-15T04:23:57+08:00", subtitle: "2026-12-15 04:23 · 有效期 1 年" },
    ],
  };
  const xhxParsed = formatXhxBalance(xhxDoc, xhxBills, fixedNow);
  assert.equal(xhxParsed.credits.remain, 6373);
  assert.equal(xhxParsed.credits.total, 6900); // 3*300 active daily + 6000 reward (expired excluded)
  assert.equal(xhxParsed.credits.accounts.length, 5);
  assert.equal(xhxParsed.credits.endTime, Date.parse("2026-12-30T23:59:59+08:00"));
  assert.equal(xhxParsed.credits.expiring, 0);
  // Both sides must use the fixture clock, including when the suite runs in a later year.
  const expiryAt = now => resolveCreditExpiry(xhxParsed.credits, undefined, undefined, undefined, now);
  assert.equal(expiryAt(fixedNow).expiryAmount, 73);
  assert.equal(expiryAt(Date.parse("2027-01-01T00:00:00+08:00")).expiryAmount, 3000);
  assert.equal(parseGrantExpiryMs(xhxBills.items[4]), Date.parse("2027-12-15T04:23:44+08:00"));
  // Legacy numeric signature still works
  const xhxLegacy = formatXhxBalance(xhxDoc, Date.parse("2026-12-26T23:59:59+08:00"), fixedNow);
  assert.equal(xhxLegacy.credits.remain, 6373);
  assert.equal(xhxLegacy.credits.endTime, Date.parse("2026-12-26T23:59:59+08:00"));
  ok("xiaohuanxiong formatBalance computes real active total, FIFO packs, and earliest non-empty expiry");

  // 10. Lingxi accounts include size and packageName
  const lx = formatLingxiCredits({
    result: "ok",
    data: {
      total_balance: 100,
      bonus_credits: [{ sku_key: "bonus_daily", balance: 100, value: 300, expire_time: "2026-12-31T23:59:59+08:00" }],
    },
  }, { now: fixedNow });
  assert.equal(lx.credits.accounts[0].size, 300);
  assert.equal(lx.credits.accounts[0].total, 300);
  assert.equal(lx.credits.accounts[0].packageName, "灵犀赠送智点");
  ok("lingxi accounts expose size and packageName");

  // 11. WorkBuddyClient constructor still wired properly
  assert.equal(typeof new WorkBuddyUpstreamClient().fetchCredits, "function");

  console.log(`\n[wb-auth] ${passed} checks PASS`);
} finally {
  rmSync(tmpHome, { recursive: true, force: true });
}
