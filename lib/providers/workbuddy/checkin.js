import { singleFlight } from "../../state/single-flight.js";
import { openCheckinSession } from "./checkin-transport.js";

const today = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const enterprise = credential => credential.enterpriseId != null && credential.enterpriseId !== "";
const unsupported = () => ({ state: "unsupported", code: "enterprise", message: "企业账号不支持每日签到" });
const already = () => ({ state: "already-claimed" });
const changed = () => ({ state: "failed", message: "日期或 WorkBuddy 账号已变化，请刷新后重试" });
const unknown = () => ({ state: "failed", message: "WorkBuddy 签到结果尚未确认，请稍后核对" });
const offline = () => ({ state: "failed", message: "WorkBuddy 签到服务连接中断，请稍后重试" });

// HTTP 400 / 10001 同时用于已签、未开放和企业版不支持。没有明确回执不能标为已签。
function dailyResult(response, envelope) {
  const { code, msg } = envelope;
  if (response.ok && code === 0) return { state: "claimed", data: envelope.data ?? null };
  if (code === 10001 && (response.ok || response.status === 400)) {
    if (/不支持|未开启|未开放|已过期|not supported|unsupported|not available|no longer/i.test(msg)) {
      return { state: "unsupported", code, message: "当前 WorkBuddy 账号无可用签到活动" };
    }
    if (/(?:今[天日]|您|你|^)(?:已|已经)(?:完成)?签到|already (?:checked|signed)[ -]?in/i.test(msg)) {
      return { ...already(), code };
    }
  }
  return { state: "failed", code, message: "WorkBuddy 暂未确认签到（" + code + "）" };
}

// 同一客户端内按当前账号、日期合并并发领取。只缓存有明确证据的成功，不把令牌或账号写入账本。
export function createWorkBuddyCheckin(ops) {
  const dayKey = ops.dayKey ?? today;
  const openSession = ops.open ?? openCheckinSession;
  const pending = new Map();
  let confirmed, uncertain;
  const keyOf = (c, day) => c.uid ? JSON.stringify([day, ops.origin(c), c.uid]) : undefined;

  async function read(response) {
    const envelope = await ops.readEnvelope(response);
    if (response.status === 401 || envelope.code === 12153) throw ops.envelopeError(response.status, envelope);
    // 通用解析器允许没有 code 的模型目录。签到只能接受带明确数字业务码的响应。
    if (!Number.isInteger(envelope.document?.code)) throw new Error("WorkBuddy 签到回执格式异常");
    return envelope;
  }

  async function inspect(credential, signal, visit) {
    const session = await openSession(ops.origin(credential), await ops.headers(credential), signal);
    try {
      const doc = await read(session.status);
      const status = session.status.ok && doc.code === 0 && typeof doc.data?.today_checked_in === "boolean"
        ? { ok: true, data: doc.data }
        : { ok: false, code: doc.code || session.status.status, message: "WorkBuddy 签到看板暂不可用" };
      return visit ? await visit(status, session) : status;
    } finally { session.close(); }
  }

  async function claim(credential, isCurrent) {
    if (enterprise(credential)) return unsupported();
    const day = dayKey();
    const key = keyOf(credential, day);
    const current = async () => (!isCurrent || await isCurrent(credential)) && dayKey() === day;
    if (key && key === confirmed) return await current() ? already() : changed();
    return singleFlight(pending, key ?? credential, async () => {
      const signal = AbortSignal.timeout(21_000);
      let submitted = false;
      const remember = result => {
        if (key && (result.state === "claimed" || result.state === "already-claimed")) {
          confirmed = key;
          uncertain = undefined;
        }
        return result;
      };
      try {
        const outcome = await inspect(credential, signal, async (status, session) => {
          if (!status.ok) return { ...status, state: "failed" };
          // 活动未开时看板常回 active:false 和默认 false，只有 true 是正向证据。
          if (status.data.today_checked_in === true) return already();
          if (key && uncertain?.key === key && Date.now() < uncertain.until) return unknown();
          if (!await current()) return changed();
          submitted = true;
          const response = await session.submit();
          const doc = await read(response);
          return dailyResult(response, doc);
        });
        return await current() ? remember(outcome) : changed();
      } catch (error) {
        // 明确的未授权交由宿主原有的单次续期逻辑处理。
        if (error?.status === 401 || error?.kind === "session_dead") throw error;
        if (!submitted) return offline();
        if (key) uncertain = { key, until: Date.now() + 60_000 };
        // 响应丢失时只读看板，绝不换地址重发 daily-checkin。
        if (!signal.aborted && await current()) {
          const retry = await inspect(credential, signal).catch(() => null);
          if (retry?.ok && retry.data.today_checked_in === true && await current()) return remember(already());
        }
        return unknown();
      }
    });
  }

  async function status(credential) {
    if (enterprise(credential)) return { ok: true, data: { unsupported: true, message: unsupported().message } };
    const key = keyOf(credential, dayKey());
    if (key && key === confirmed) return { ok: true, data: { today_checked_in: true } };
    return inspect(credential, AbortSignal.timeout(7000));
  }

  function hasReceipt(credential) {
    return !enterprise(credential) && !!confirmed && confirmed === keyOf(credential, dayKey());
  }

  return { claim, status, hasReceipt };
}
