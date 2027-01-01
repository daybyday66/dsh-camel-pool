import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { addAbortListener } from "node:events";

// 两个官方计费源。只读活动看板也使用 POST，绝不能把它的重试策略套到领奖上。
const origins = new Set(["https://www.codebuddy.cn", "https://www.workbuddy.ai"]);
const transient = new Set(["EPIPE", "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ENETUNREACH",
  "EHOSTUNREACH", "ERR_STREAM_PREMATURE_CLOSE", "ABORT_ERR"]);
const maxBytes = 512 * 1024;

function send(host, agent, headers, action, signal) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: host, servername: host, port: 443, agent, method: "POST",
      path: "/v2/billing/meter/" + action, signal, headers,
    }, res => {
      let length = 0;
      const chunks = [];
      res.on("error", reject);
      res.on("data", chunk => {
        length += chunk.length;
        if (length > maxBytes) res.destroy(new Error("WorkBuddy 签到响应过大"));
        else chunks.push(chunk);
      });
      res.on("end", () => {
        const status = res.statusCode;
        resolve({ status, ok: status >= 200 && status < 300, text: () => Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.on("error", reject);
    req.end("{}");
  });
}

function resolveBeforeDeadline(resolveHost, host, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const listener = addAbortListener(signal, () => reject(signal.reason));
    Promise.resolve().then(() => resolveHost(host, { all: true }))
      .then(resolve, reject).finally(() => listener[Symbol.dispose]());
  });
}

// 每次只在同一账号的短会话里复用已读通看板的 HTTPS 连接。跨账号只记最佳地址，
// 使用前必须仍在该域名当次 DNS 结果内。域名、证书校验和 SNI 不变，不跟随跳转。
export function createCheckinTransport(options = {}) {
  const sendRequest = options.request ?? send;
  const resolveHost = options.resolveHost ?? lookup;
  const preferred = new Map();
  return async function open(origin, headers, signal) {
    if (!origins.has(origin)) throw new TypeError("未知 WorkBuddy 签到服务");
    const host = new URL(origin).hostname;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(6500)]);
    const rows = await resolveBeforeDeadline(resolveHost, host, deadline);
    const addresses = new Map();
    for (const row of rows) {
      if ((row.family === 4 || row.family === 6) && isIP(row.address) === row.family) addresses.set(row.address, row.family);
    }
    const previous = preferred.get(host);
    const ordered = [...addresses.keys()].sort((a, b) => Number(b === previous) - Number(a === previous));
    for (const address of ordered.slice(0, 6)) {
      deadline.throwIfAborted();
      const agent = new https.Agent({
        keepAlive: true, maxSockets: 1, maxFreeSockets: 1,
        autoSelectFamily: false, rejectUnauthorized: true,
        lookup(name, _options, done) {
          if (name !== host) return done(new Error("签到服务地址不匹配"));
          done(null, address, addresses.get(address));
        },
      });
      try {
        const status = await sendRequest(host, agent, headers, "checkin-status",
          AbortSignal.any([deadline, AbortSignal.timeout(2000)]));
        if (status.ok) preferred.set(host, address);
        let submitted = false;
        return {
          status,
          submit() {
            if (submitted || !status.ok) throw new Error("本次签到无法再次提交");
            submitted = true;
            signal.throwIfAborted();
            return sendRequest(host, agent, headers, "daily-checkin", AbortSignal.any([signal, AbortSignal.timeout(6500)]));
          },
          close() { agent.destroy(); },
        };
      } catch (error) {
        agent.destroy();
        if (deadline.aborted || !transient.has(error?.code)) throw error;
        if (preferred.get(host) === address) preferred.delete(host);
      }
    }
    throw new Error("WorkBuddy 签到服务暂时无法连接");
  };
}

export const openCheckinSession = createCheckinTransport();
