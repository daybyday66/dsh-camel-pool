#!/usr/bin/env node
// 无真实登录、浏览器或外网请求。回环模拟仅核对一次性页面和消息边界。
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { createBonusClaim, sameLogin } from "../lib/providers/dumate/checkin.js";
import { runIsolatedVerification } from "../lib/providers/dumate/verification.js";

const fixture = () => {
  const s = {
    day: "2026-12-31", session: { ok: true, accountId: "test-a", apiBaseUrl: "https://example.invalid", cookieStr: "synthetic" },
    issued: false, total: 300, reads: 0, verifies: 0, posts: 0, proofs: 0, accept: false,
    sent: { ok: true, result: true }, proof: false,
  };
  const ops = {
    login: async () => ({ ...s.session }),
    dayKey: () => s.day,
    info: async () => {
      s.reads++;
      return { ok: true, info: { hasIssued: s.issued, totalPoints: s.total } };
    },
    issued: data => data.hasIssued === true,
    verify: async () => { s.verifies++; return { verifiedByFixture: true }; },
    post: async (session, result) => {
      s.posts++;
      assert.equal(result.verifiedByFixture, true);
      assert.equal(sameLogin(session, s.session), true);
      if (s.accept) { s.issued = true; s.total += 300; }
      return s.sent;
    },
    quotaProof: async () => { s.proofs++; return s.proof; },
    canOpen: () => true,
    pause: async () => {},
  };
  return { s, ops, driver: createBonusClaim(ops) };
};

{
  const { driver, s } = fixture();
  s.accept = true;
  const rows = await Promise.all(Array.from({ length: 20 }, () => driver.claim()));
  assert.ok(rows.every(r => r.state === "claimed" && r.credited === 300));
  assert.deepEqual([s.verifies, s.posts, s.proofs], [1, 1, 0]);
  assert.equal((await driver.claim()).state, "already-claimed");
  assert.deepEqual([s.verifies, s.posts], [1, 1]);
  assert.doesNotMatch(JSON.stringify(rows), /synthetic|test-a|verifiedByFixture/);
}
{
  const { s, ops, driver } = fixture();
  ops.verify = async () => { s.issued = true; return { verifiedByFixture: true }; };
  assert.equal((await driver.claim()).state, "already-claimed");
  assert.equal(s.posts, 0);
}
for (const key of ["accountId", "cookieStr", "apiBaseUrl", "day", "logout"]) {
  const { ops, driver, s } = fixture();
  ops.verify = async () => {
    if (key === "day") s.day = "2027-01-01";
    else if (key === "logout") s.session.ok = false;
    else s.session[key] += "-rotated";
    return { verifiedByFixture: true };
  };
  assert.equal((await driver.claim()).state, "failed", key);
  assert.equal(s.posts, 0);
}
{
  const { ops, driver, s } = fixture();
  const posted = ops.post;
  s.accept = true;
  ops.post = async (...args) => { const value = await posted(...args); s.session.accountId = "test-b"; return value; };
  assert.equal((await driver.claim()).state, "failed", "do not transfer the old receipt after a switch");
}
{
  const { driver, ops, s } = fixture();
  const started = Promise.withResolvers();
  ops.verify = async (_, signal) => {
    started.resolve();
    await new Promise(r => signal.addEventListener("abort", r, { once: true }));
    return null;
  };
  const job = driver.claim();
  await started.promise;
  driver.dispose();
  assert.equal((await job).state, "failed");
  assert.equal(s.posts, 0);
}
{
  const { driver, ops, s } = fixture();
  ops.verify = async () => { s.verifies++; return null; };
  assert.equal((await driver.claim()).state, "manual-required");
  assert.equal((await driver.claim()).state, "manual-required");
  assert.deepEqual([s.verifies, s.posts], [1, 0]);
  assert.equal(driver.canLaunch(s.session), true);
  s.session.accountId = "test-b";
  assert.equal(driver.canLaunch(s.session), false);
}
{
  const { s, driver } = fixture();
  s.sent = { ok: false, code: "410105" };
  assert.equal((await driver.claim()).state, "manual-required");
  assert.equal((await driver.claim()).state, "manual-required");
  assert.deepEqual([s.posts, s.verifies], [1, 1]);
  s.day = "2027-01-01";
  assert.equal(driver.canLaunch(s.session), false);
  s.accept = true;
  s.sent = { ok: true, result: true };
  assert.equal((await driver.claim()).state, "claimed");
  assert.deepEqual([s.posts, s.verifies], [2, 2]);
}
{
  const { s, driver } = fixture();
  assert.equal((await driver.claim()).state, "failed", "result:true without a dated receipt is insufficient");
  assert.equal((await driver.claim()).state, "failed");
  assert.deepEqual([s.posts, s.proofs], [1, 1]);
  s.issued = true;
  assert.equal((await driver.claim()).state, "already-claimed");
  assert.equal(s.posts, 1);
}
for (const proof of [false, true]) {
  const { s, driver } = fixture();
  s.sent = { ok: false, error: "response lost" };
  s.proof = proof;
  const result = await driver.claim();
  assert.equal(result.state, proof ? "claimed" : "failed");
  assert.equal("credited" in result, false);
  assert.deepEqual([s.posts, s.proofs], [1, 1]);
}
{
  const { s, ops, driver } = fixture();
  ops.pause = async () => { s.issued = true; s.total = undefined; };
  const claimed = await driver.claim();
  assert.equal(claimed.state, "claimed");
  assert.doesNotMatch(claimed.message, /500/);
  assert.equal(claimed.credited, undefined);
  assert.equal(s.posts, 1);
}
{
  const { s, driver } = fixture();
  s.session.ok = false;
  assert.equal((await driver.claim()).state, "signed-out");
  assert.deepEqual([s.reads, s.verifies, s.posts], [0, 0, 0]);
}
{
  const { s, ops, driver } = fixture();
  const started = Promise.withResolvers();
  ops.login = () => started.promise;
  const job = driver.claim();
  driver.dispose();
  started.resolve(s.session);
  assert.equal((await job).state, "failed");
  assert.deepEqual([s.reads, s.verifies, s.posts], [0, 0, 0]);
}
{
  const { s, ops } = fixture();
  ops.post = async () => { s.posts++; await new Promise(r => setTimeout(r, 40)); return s.sent; };
  const driver = createBonusClaim(ops, 10);
  const first = await driver.claim();
  assert.equal(first.state, "failed");
  assert.match(first.message, /超时/);
  assert.equal((await driver.claim()).state, "failed");
  assert.equal(s.posts, 1, "an ambiguous timeout must not repeat the write");
}
{
  const { s, driver, ops } = fixture();
  ops.post = async () => { s.posts++; s.issued = true; throw Error("socket closed"); };
  assert.equal((await driver.claim()).state, "claimed");
  assert.equal(s.posts, 1);
}
console.log("[dumate] concurrency, read-only recovery, session changes, rollover, timeout and disposal PASS");

function localRequest(url, options = {}) {
  const { body, headers } = options;
  return new Promise((resolve, reject) => {
    const req = request(url, { method: body ? "POST" : "GET", headers: {
      "sec-fetch-dest": "document", "user-agent": "test-browser",
      ...(body ? { "content-type": "application/json", origin: new URL(url).origin } : {}), ...headers,
    } }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", c => {
        text += c;
        if (!body && text.includes("</script>")) resolve({ status: res.statusCode, headers: res.headers, text });
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}
const synthetic = { jt: "test-jt", z: "", oz: "test-oz", ignored: "private" };
for (const mode of ["normal", "empty", "invalid", "abort", "exit"]) {
  let profile, test, address;
  const ctrl = new AbortController();
  const report = await runIsolatedVerification((url, dir) => {
    profile = dir;
    address = url;
    const child = new EventEmitter();
    test = (async () => {
      assert.ok(existsSync(dir));
      assert.equal(new URL(url).hostname, "127.0.0.1");
      if (mode === "exit") return;
      const body = JSON.stringify(synthetic);
      assert.equal((await localRequest(url, { body })).status, 403, "POST before page");
      assert.equal((await localRequest(url + "-wrong")).status, 403);
      assert.equal((await localRequest(url, { headers: { host: "other.invalid" } })).status, 403);
      const page = await localRequest(url);
      assert.equal(page.status, 200);
      assert.equal(page.headers["cache-control"], "no-store");
      assert.equal(page.headers["referrer-policy"], "no-referrer");
      assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
      assert.match(page.text, /https:\/\/banti-static\.cdn\.bcebos\.com\//);
      assert.doesNotMatch(page.text, /cookieStr|accountId|\.cookie-key|user-data-dir|dsh-connect|authorization/i);
      assert.equal((await localRequest(url)).status, 403, "single-use document");
      assert.equal((await localRequest(url, { body, headers: { origin: "https://example.invalid" } })).status, 403);
      assert.equal((await localRequest(url, { body: "a".repeat(8200) })).status, 403);
      if (mode === "abort") { ctrl.abort(); return; }
      const value = mode === "empty" ? {} : mode === "invalid" ? { ...synthetic, jt: "x".repeat(2049) } : synthetic;
      assert.equal((await localRequest(url, { body: JSON.stringify(value) })).status, 204);
    })().finally(() => queueMicrotask(() => child.emit("close", 0)));
    return child;
  }, ctrl.signal);
  await test;
  if (mode === "normal") assert.deepEqual(report, {
    app: "universe", js_env: "h5", jt: "test-jt", z: "", oz: "test-oz", ua: "test-browser",
  });
  else assert.equal(report, undefined, mode);
  assert.equal(existsSync(profile), false);
  await assert.rejects(localRequest(address));
}
assert.equal(await runIsolatedVerification(() => assert.fail("already aborted"), AbortSignal.abort()), undefined);
console.log("[dumate] isolated browser, loopback origin, single use, size limits, abort and cleanup PASS");
