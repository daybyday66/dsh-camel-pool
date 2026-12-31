import { setTimeout as wait } from "node:timers/promises";
import { checkinFailureState } from "../../drivers/errors.js";

export function sameLogin(a, b) {
  return a?.ok === true && b?.ok === true && a.accountId === b.accountId &&
    a.apiBaseUrl === b.apiBaseUrl && a.cookieStr === b.cookieStr;
}

const already = () => ({ state: "already-claimed", message: "今日百度搭子已签到" });
const changed = () => ({ state: "failed", message: "日期或百度搭子登录已变化，请刷新后重试" });
const unconfirmed = () => ({ state: "failed", message: "尚未确认百度搭子签到到账，请稍后核对" });
const stopped = signal => ({ state: "failed", message: signal?.reason?.name === "TimeoutError"
  ? "百度搭子签到核对超时，请稍后刷新" : "百度搭子签到已停止，请刷新后重试" });

function claimed(before, after) {
  const delta = after?.totalPoints - before?.totalPoints;
  const amount = Number.isFinite(delta) ? Number(delta.toFixed(2)) : 0;
  return amount > 0
    ? { state: "claimed", credited: amount, message: "百度搭子每日签到已领取 (+" + amount + ")" }
    : { state: "claimed", message: "今日百度搭子签到已确认" };
}

// 只在闭包里持有当次会话。用户点击、自动签到、后台扫描可并发，但每次只提交一次。
export function createBonusClaim(ops, timeoutMs = 22_000) {
  let flight, gate, generation = 0;
  function matches(session, day) {
    return session?.ok && !!session.accountId && gate?.account === session.accountId &&
      gate.base === session.apiBaseUrl && gate.day === day;
  }
  function remember(session, day, reason, ttl = Infinity) {
    gate = { account: session.accountId, base: session.apiBaseUrl, day, reason, until: Date.now() + ttl };
  }
  function fallback(reason, session) {
    if (reason === "uncertain") return unconfirmed();
    return { state: "manual-required", canOpenDesktop: !!session.accountId && !!ops.canOpen(),
      message: reason === "browser" ? "浏览器验证暂不可用，请稍后重试或在百度搭子点击「立即签到」"
        : "百度搭子要求客户端确认，请在客户端点击「立即签到」" };
  }
  function clear(session) {
    if (matches(session, ops.dayKey())) gate = undefined;
  }
  async function run(session, day, signal) {
    const current = async () => !signal.aborted && sameLogin(session, await ops.login()) && ops.dayKey() === day && !signal.aborted;
    const interrupted = () => signal.aborted ? stopped(signal) : changed();
    const before = await ops.info(session, signal);
    if (!await current()) return interrupted();
    if (!before.ok) return { state: before.signedOut ? "signed-out" : "failed",
      message: before.signedOut ? "请重新登录百度搭子" : "暂时无法核对百度搭子签到" };
    if (ops.issued(before.info)) { clear(session); return already(); }
    if (matches(session, day) && Date.now() < gate.until) return fallback(gate.reason, session);

    // undefined 表示旧通道沿用原接口，null 表示验证未完成，不把空报告当成验证通过。
    const report = await ops.verify(session, signal);
    if (!await current()) return interrupted();
    if (report === null) {
      remember(session, day, "browser", 60_000);
      return fallback("browser", session);
    }
    // 浏览器加载过程中，用户有可能已在别处完成签到。
    if (report) {
      const latest = await ops.info(session, signal);
      if (!await current()) return interrupted();
      if (!latest.ok) return { state: latest.signedOut ? "signed-out" : "failed", message: "无法核对百度搭子签到，请稍后重试" };
      if (ops.issued(latest.info)) { clear(session); return already(); }
    }
    let sent;
    try { sent = await ops.post(session, report, signal); }
    catch { sent = { ok: false }; }
    if (signal.aborted && signal.reason?.name === "TimeoutError") remember(session, day, "uncertain", 60_000);
    if (!await current()) return interrupted();
    if (sent.signedOut) return { state: "signed-out", message: "请重新登录百度搭子" };
    const manual = checkinFailureState("dumate", sent.code) === "manual-required";
    const duplicate = /已签|already|重复|已领取/iu.test(sent.error || "");
    if (!sent.ok && sent.code != null && !duplicate && !manual) {
      return { state: "failed", message: "百度搭子暂未接受签到请求，请稍后重试" };
    }

    // 丢回包、重复提示、甚至 result:true 都不是到账证据。只回读，不补发 POST。
    const uncertain = (sent.ok && sent.result === true) || (!sent.ok && sent.code == null);
    if (uncertain) remember(session, day, "uncertain", 60_000);
    const delays = uncertain ? [0, 450, 1100] : [0];
    for (const delay of delays) {
      if (delay) await (ops.pause ?? wait)(delay, undefined, { signal }).catch(() => {});
      if (signal.aborted || ops.dayKey() !== day) return interrupted();
      const after = await ops.info(session, signal);
      if (!await current()) return interrupted();
      if (after.ok && ops.issued(after.info)) {
        clear(session);
        return duplicate || manual ? already() : claimed(before.info, after.info);
      }
      if (after.signedOut) return { state: "signed-out", message: "请重新登录百度搭子" };
    }
    if (manual) {
      remember(session, day, "desktop");
      return fallback("desktop", session);
    }
    if (uncertain) {
      const confirmed = await ops.quotaProof(session, signal);
      if (!await current()) return interrupted();
      if (confirmed) { clear(session); return claimed(before.info); }
    }
    return unconfirmed();
  }
  return {
    async claim() {
      const started = generation;
      const session = await ops.login();
      if (generation !== started) return stopped();
      if (!session.ok) return { state: "signed-out", message: "请先登录百度搭子个人版" };
      const day = ops.dayKey();
      if (flight) return sameLogin(session, flight.session) && flight.day === day ? flight.job : changed();
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
      const job = run(session, day, signal).finally(() => { if (flight?.job === job) flight = undefined; });
      flight = { session, day, job, controller };
      return job;
    },
    canLaunch(session) { return matches(session, ops.dayKey()) && gate.reason !== "uncertain"; },
    clear,
    dispose() {
      generation++;
      flight?.controller.abort();
      flight = undefined;
      gate = undefined;
    },
  };
}
