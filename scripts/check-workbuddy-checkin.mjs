// 离线复现同一个域名返回多个地址、前两个在请求已发出后断开的情况。
import assert from "node:assert/strict";
import { createCheckinTransport } from "../lib/providers/workbuddy/checkin-transport.js";
import { createWorkBuddyCheckin } from "../lib/providers/workbuddy/checkin.js";

const origin = "https://www.codebuddy.cn";
const account = { uid: "sample" };
const ok = data => ({ ok: true, status: 200, document: { code: 0, data } });
const board = checked => ok({ active: false, today_checked_in: checked });
const rejectClaim = msg => ({ ok: false, status: 400, document: { code: 10001, msg } });
const failure = code => Object.assign(new Error("fixture"), { code });

function driver(open, now = () => "2030-04-03") {
  return createWorkBuddyCheckin({
    dayKey: now, origin: () => origin, headers: c => ({ account: c.uid }), open,
    readEnvelope: r => ({ code: r.document.code ?? 0, msg: r.document.msg ?? "", data: r.document.data, document: r.document }),
    envelopeError: status => Object.assign(new Error("auth"), { status }),
  });
}

function fixture() {
  const f = { day: 1, reads: 0, closes: 0, writes: 0, signed: false, response: ok({ reward: 50 }) };
  const wb = driver(async () => {
    f.reads++;
    return {
      status: f.status ?? board(f.signed),
      async submit() {
        f.writes++;
        if (f.write) return f.write();
        return f.response;
      },
      close() { f.closes++; },
    };
  }, () => f.day);
  return { wb, f };
}

{
  const actions = [];
  const seen = new Set();
  let failed = 2;
  const transport = createCheckinTransport({
    async resolveHost(name) {
      assert.equal(name, "www.codebuddy.cn");
      return [1, 1, 2, 3].map(n => ({ address: "192.0.2." + n, family: 4 }));
    },
    async request(host, agent, headers, method) {
      assert.equal(agent.options.rejectUnauthorized, true);
      assert.equal(agent.options.autoSelectFamily, false);
      let address;
      agent.options.lookup(host, {}, (err, value) => { assert.ifError(err); address = value; });
      agent.options.lookup("other.invalid", {}, err => assert.ok(err));
      actions.push([headers.account, address, method]);
      if (method === "checkin-status") {
        if (failed-- > 0) throw failure("ECONNRESET");
        seen.add(agent);
        return board(false);
      }
      assert.ok(seen.delete(agent), "the submitting connection must first pass the read-only check");
      return rejectClaim("今天已签到，请明天再来");
    },
  });
  await assert.rejects(transport("https://bad.invalid", {}, AbortSignal.timeout(500)), /未知/);
  const wb = driver(transport);
  assert.equal((await wb.claim(account)).state, "already-claimed");
  assert.equal((await wb.claim({ uid: "second" })).state, "already-claimed");
  assert.deepEqual(actions.map(([id, ip, path]) => [id, ip.split(".").at(-1), path]), [
    ["sample", "1", "checkin-status"], ["sample", "2", "checkin-status"], ["sample", "3", "checkin-status"],
    ["sample", "3", "daily-checkin"], ["second", "3", "checkin-status"], ["second", "3", "daily-checkin"],
  ]);
}
{
  const { wb, f } = fixture();
  const results = await Promise.all(Array.from({ length: 20 }, () => wb.claim({ ...account })));
  assert.ok(results.every(r => r.state === "claimed"));
  assert.deepEqual([f.reads, f.writes, f.closes], [1, 1, 1]);
  assert.equal((await wb.claim(account)).state, "already-claimed");
  assert.equal((await wb.status(account)).data.today_checked_in, true);
  assert.equal(wb.hasReceipt({ uid: "other" }), false);
  assert.equal(wb.hasReceipt({ ...account, enterpriseId: "org" }), false);
  assert.equal((await wb.claim({ ...account, enterpriseId: "org" })).state, "unsupported");
  assert.equal(f.reads, 1);
  f.day++;
  assert.equal(wb.hasReceipt(account), false);
  await wb.claim(account);
  assert.equal(f.writes, 2);
  assert.equal((await wb.claim(account, async () => false)).state, "failed");
}
{
  const { wb, f } = fixture();
  f.signed = true;
  assert.equal((await wb.claim(account)).state, "already-claimed");
  assert.equal(f.writes, 0);
  f.day++;
  f.signed = false;
  assert.equal((await wb.claim(account, async () => false)).state, "failed");
  assert.equal((await wb.claim(account, async () => { f.day++; return true; })).state, "failed");
  assert.equal(f.writes, 0);
  assert.equal(f.closes, f.reads);
}
for (const [reply, expected] of [
  [rejectClaim("今天已签到，请明天再来"), "already-claimed"],
  [rejectClaim("企业账号不支持该操作"), "unsupported"],
  [rejectClaim("签到活动未开启或已过期"), "unsupported"],
  [rejectClaim("请检查参数"), "failed"],
  [{ ok: true, status: 200, document: {} }, "failed"],
  [{ ok: true, status: 200, document: { code: "0" } }, "failed"],
  [{ ok: false, status: 503, document: { code: 0 } }, "failed"],
]) {
  const { wb, f } = fixture();
  f.response = reply;
  assert.equal((await wb.claim(account)).state, expected);
  assert.equal(f.writes, 1);
  assert.equal(f.closes, f.reads);
}
for (const received of [false, true]) {
  const { wb, f } = fixture();
  f.write = () => { f.signed = received; throw failure("ECONNRESET"); };
  const expected = received ? "already-claimed" : "failed";
  assert.equal((await wb.claim(account)).state, expected);
  assert.equal(f.reads, 2);
  assert.equal((await wb.claim(account)).state, expected);
  assert.equal(f.writes, 1, "an ambiguous POST must never be replayed");
  assert.equal(f.reads, f.closes);
}
{
  const { wb, f } = fixture();
  f.status = { ok: false, status: 401, document: { code: 12153 } };
  await assert.rejects(wb.claim(account), { status: 401 });
  f.status = { ok: false, status: 429, document: { code: 429 } };
  assert.equal((await wb.claim(account)).state, "failed");
  assert.equal(f.writes, 0);
}
{
  let sent = 0;
  const transport = createCheckinTransport({
    resolveHost: async () => [{ address: "192.0.2.7", family: 4 }, { address: "192.0.2.8", family: 4 }],
    request: async () => { sent++; throw failure("ERR_TLS_CERT_ALTNAME_INVALID"); },
  });
  assert.equal((await driver(transport).claim(account)).state, "failed");
  assert.equal(sent, 1, "certificate errors are terminal");
  await assert.rejects(transport(origin, {}, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(sent, 1);
}
console.log("[wb-checkin] PASS: failover, same-session submit, account, day, ambiguous replies, status and auth");
