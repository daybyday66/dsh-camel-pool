/**
 * 宿主侧 HTTP 小工具 —— 面板与三个渠道共用的**唯一一份**实现。
 *
 * 为什么要有这个文件：回环守卫（`loopbackRequest` 那一组）与 `writeJson` 曾经在
 * **四个文件里各有一份逐字相同的副本**（panel + workbuddy + trae + qoder）。
 * 这种重复在安全相关代码上尤其危险 —— 改一处漏三处等于留后门，而且没人会去核对
 * 四份是否还一致。现在只有这一份。
 *
 * 四份原实现里有两处细节差异，这里取**并集里更严的**：
 *   - 空/缺失 Host：原 panel/qoder 靠 `String(host ?? "")` 得到 `""` 再判不在白名单，
 *     结果是 false；这里显式提前返回 false（行为相同，意图更清楚）。
 *   - 端口剥离：原 panel/qoder 用 `replace(/:\d+$/, "")`，workbuddy 额外要求端口是纯数字、
 *     且 IPv6 无方括号时不去尾。这里采用后者的写法（对 `localhost:abc` 这类畸形值更稳）。
 *   - 白名单补上无方括号的 `::1`：它同样是回环地址，之前只有 `[::1]` 能过 —— 是个缺口。
 *
 * 面板与小浣熊验证回调共用有超时和 64KB 上限的 JSON 读取器，其它渠道的二进制接口不变。
 */

/** 回环主机名白名单（IPv6 两种写法都收）。 */
export const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Host 头里的主机名：去端口、去大小写、IPv6 方括号保留。
 *
 * `[::1]:3088` → `[::1]`；`127.0.0.1:3088` → `127.0.0.1`；
 * `localhost:abc` → 原样（端口必须是纯数字才剥，否则不猜）。
 */
export function hostnameOfHost(host) {
  const text = String(host ?? "").trim().toLowerCase();
  if (text === "") return "";
  // 裸 IPv6 没有端口。带方括号的 IPv6 后方只接受合法的端口。
  const match = /^(\[[^\]]+\]|[^:\[\]]+):(\d{1,5})$/.exec(text);
  return match && Number(match[2]) > 0 && Number(match[2]) <= 65535 ? match[1] : text;
}

/** Host 头是不是回环地址。空/缺失一律 false。 */
export function hostIsLoopback(host) {
  if (host === undefined || host === null || String(host).trim() === "") return false;
  return LOOPBACK_HOSTS.has(hostnameOfHost(host));
}

/**
 * Origin 是回环吗。
 *
 * **缺失即放行**：宿主进程内的 fetch 不带 Origin，而浏览器页面一定带 ——
 * 所以这条规则挡住的是 DNS rebinding/第三方页面，不影响自己人。
 */
export function originIsLoopback(origin) {
  if (origin === undefined || origin === null || String(origin).trim() === "") return true;
  try {
    const { hostname } = new URL(String(origin));
    return LOOPBACK_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

const LOOPBACK_REMOTE_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/** 两条一起判：这是"可以信任的本地调用"吗。所有 /plugins/* 路由都用它。 */
export function loopbackRequest(req) {
  const remoteAddr = req?.socket?.remoteAddress;
  if (typeof remoteAddr === "string" && remoteAddr.length > 0 && !LOOPBACK_REMOTE_ADDRS.has(remoteAddr)) {
    return false;
  }
  return hostIsLoopback(req?.headers?.host) && originIsLoopback(req?.headers?.origin);
}

/** 仅解析有明确端口的回环 Host，裸 ::1 中的 1 不代表端口。 */
export function loopbackBaseFrom(host) {
  if (typeof host !== "string" || !hostIsLoopback(host)) return undefined;
  const text = host.trim().toLowerCase();
  const name = hostnameOfHost(text);
  if (name === text) return undefined;
  const port = Number(text.slice(name.length + 1));
  return "http://" + (name === "[::1]" ? "[::1]" : "127.0.0.1") + ":" + port;
}

/** 显式端口、宿主环境变量或已校验的回环 URL。绝不向历史端口列表试发请求。 */
export function configuredLoopback(port = process.env.DSH_PORT, base = process.env.DSH_WEB_URL) {
  const raw = String(port ?? "").trim();
  if (raw) return /^\d{1,5}$/.test(raw) ? loopbackBaseFrom("127.0.0.1:" + raw) : undefined;
  try {
    const url = new URL(base);
    if (url.protocol === "http:" && !url.username && !url.password) {
      return loopbackBaseFrom(url.hostname + ":" + (url.port || "80"));
    }
  } catch { /* 未设置或不是 URL */ }
}

/**
 * 客户端断开时中止上游请求 —— 三个渠道的回环 shim 共用。
 *
 * ⚠️ **判据必须是 `ServerResponse` 的 `'close'`，不能是 `IncomingMessage` 的**。
 *
 * `req` 的 `'close'` 在**请求体读完**时就触发（Node ≥16 的语义是"消息已完成"，
 * 不是"连接断了"），所以它一响就 `abort()` 等于**每个正常请求都被判成已取消**：
 * Qoder 侧表现为每轮对话都回 499「客户端已取消」，而 Qoder 桌面端一切正常 ——
 * 极容易被误判成凭据或额度问题（2026-10-09 实测复现）。
 *
 * 反过来，若为了躲开这个坑而把监听注册到 `readBody` **之后**，那时 `'close'`
 * 早已触发过，监听永远不会再响 —— 用户在流式阶段取消，上游**不被 abort**，
 * 仍在生成并计费（trae / workbuddy 长期如此）。
 *
 * `res` 的 `'close'` 才是"这个响应结束了"，再用 `writableEnded` 区分两种结束：
 * 正常收尾（`true`，我们自己 `end()` 过）不动，真断开（`false`）才 abort。
 */
export function abortOnClientDisconnect(res, controller) {
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", onClose);
  res.on("error", onClose);
  return () => {
    if (typeof res.off === "function") {
      res.off("close", onClose);
      res.off("error", onClose);
    } else if (typeof res.removeListener === "function") {
      res.removeListener("close", onClose);
      res.removeListener("error", onClose);
    }
  };
}

/** 回一个 JSON 响应（带 Content-Length）。 */
export function writeJson(res, status, payload) {
  if (!res || res.writableEnded || res.destroyed || res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

/** 错误信息截断：只读装饰/日志用，没必要把整个栈送出去。 */
export function briefMessage(error, limit = 300) {
  return (error instanceof Error ? error.message : String(error)).slice(0, limit);
}

/**
 * 将 HTML 错误页（如网关 OpenResty 401/502 页面）浓缩成简短纯文本摘要。
 * 非 HTML 字符串原样返回（仅按 limit 截断），避免改变普通错误消息。
 */
export function stripHtmlSummary(input, limit = 240) {
  const text = typeof input === "string" ? input : String(input ?? "");
  if (text === "") return "";
  if (!/<(?:!doctype|html|head|body|title|h1)\b/i.test(text)) {
    return limit > 0 ? text.slice(0, limit) : text;
  }
  const htmlStart = text.search(/<(?:!doctype|html|head|body|title|h1)\b/i);
  const prefix = htmlStart > 0 ? text.slice(0, htmlStart).trimEnd() : "";
  const htmlPart = htmlStart > 0 ? text.slice(htmlStart) : text;
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlPart);
  const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(htmlPart);
  const picked = (titleMatch?.[1] ?? h1Match?.[1] ?? htmlPart.replace(/<[^>]+>/g, " "))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const combined = prefix ? (picked ? `${prefix} ${picked}` : prefix) : picked;
  return limit > 0 ? combined.slice(0, limit) : combined;
}

/**
 * 同 `briefMessage`，但先把"看起来像凭据"的片段洗掉，并将 HTML 错误页压成纯文本摘要。
 *
 * 之所以保留两个函数而不是合成一个：WorkBuddy 那条 shim 会把**上游响应的原文**
 * 塞进 Error.message，再经 `/status` 送回浏览器 —— 那里面可能夹着 JWT 或
 * `?token=`，也可能整段都是 OpenResty 的 HTML 错误页。
 *
 * 洗法两条：JWT 形状的整串，以及 `code=` / `token=` / `refresh_token=` /
 * `access_token=` 这类查询参数的值。
 */
export function safeMessage(error, limit = 500) {
  const text = error instanceof Error ? error.message : String(error);
  const redacted = text
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gu, "[redacted token]")
    .replace(/(\b(?:code|token|refresh_token|access_token)=)[^&\s]+/giu, "$1[redacted]");
  return stripHtmlSummary(redacted, limit);
}

/**
 * 附件契约的跨版本垫片 —— 把宿主附件服务（`ctx.get("attachments")`）包一层，
 * 让 pi-ai 与宿主**两代** attachment 服务都能正确读图。
 *
 * ## 为什么存在（所有 provider 都要用，别只给一条路接线）
 *
 * pi-ai 调 store 的 `readImageRequest(ref, policyOrTarget, signal)` 时，第二个参数在两代
 * 附件服务之间**语义不同**：
 *
 * - `dsh-attachment-local` ≤0.1.5：收到「路由策略」`{ maxPixels, maxBytes }`；
 *   缺 `maxPixels` 时 `validatePolicy` 抛 `Image request maxPixels must be a positive integer.`。
 * - 0.1.6+：收到「单图目标」`{ width, height, maxBytes }`，**根本没有** `maxPixels`，
 *   由 `validateTarget` 校验。
 *
 * 于是「0.1.6 编的 pi-ai 装在 0.1.5 的宿主上」会把 target 递给旧 store 而被旧 store 拒收，
 * **每一个带图请求在发出之前就失败**。本垫片把路由自己算出的像素预算补进缺 `maxPixels`
 * 的 target：旧 store 于是按 pi-ai 已选的同样尺寸计算，而 0.1.6+ 的 store 会忽略多出来的键。
 *
 * ## 为什么放在 shared 而不是某个 provider 里
 *
 * 这层适配与「哪个渠道」无关，是**宿主契约**的适配。三条路（workbuddy / trae / qoder）
 * 都会用到它；而 2026-10-07 的真实故障正是 —— 只有 workbuddy 路接了这个垫片，trae / qoder
 * 两路连 `resolveAttachments` 都没往 adapter 传，于是带图请求在进 pi-ai 之前就被
 * `UNSUPPORTED_CONTENT` 拒掉，**症状却像「模型不支持读图」**，极难定位。把它放进 shared
 * 并让三家统一 import，是为了让「漏了」这件事在源码上一眼可见，且能被
 * `probes/verify-attachment-wiring.mjs` 断言住。
 *
 * @param store - `ctx.get("attachments")` 的返回值；`undefined` 原样返回（宿主据此判定「没有附件服务」）。
 * @param pixelBudget - 该路由的像素预算（各 provider 的 `REQUEST_IMAGE_BUDGETS.requestImagePixelBudget`）。
 */
export function withLegacyImageBudget(store, pixelBudget) {
  if (store === undefined || store === null) return store;
  return new Proxy(store, {
    get(target, property, receiver) {
      if (property !== "readImageRequest") return Reflect.get(target, property, receiver);
      return (...args) => {
        const [ref, policy, signal] = args;
        const present = policy?.maxPixels;
        const withPixels = Number.isSafeInteger(present) && present > 0 ? policy : {
          ...policy,
          maxPixels: pixelBudget
        };
        return target.readImageRequest(ref, withPixels, signal);
      };
    }
  });
}

export async function readJsonBody(req, res) {
  let raw;
  try {
    raw = await readBody(req);
  } catch (error) {
    if (res.writableEnded || res.destroyed) return undefined;
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("too large")) writeJson(res, 413, { error: "body-too-large" });
    else if (msg.includes("timeout")) writeJson(res, 408, { error: "body-timeout" });
    else writeJson(res, 400, { error: "bad-body" });
    return undefined;
  }
  try {
    return JSON.parse(raw);
  } catch {
    if (!res.writableEnded && !res.destroyed) writeJson(res, 400, { error: "bad-json" });
    return undefined;
  }
}

/** 请求体读取：只用于 POST 写入路由，带长度上限、读取超时与防重复结算守卫。 */
function readBody(req, limit = 64 * 1024, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let size = 0;
    const chunks = [];
    const timer = setTimeout(() => {
      finish(new Error("body read timeout"));
      try { req.destroy(); } catch {}
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err !== undefined) reject(err);
      else resolve(value);
    };

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        finish(new Error("body too large"));
        try { req.destroy(); } catch {}
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => finish(undefined, Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => finish(err));
    req.on("close", () => {
      if (!settled) finish(new Error("request closed before body completed"));
    });
  });
}
