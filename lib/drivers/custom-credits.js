/**
 * 自定义路由的余额探测 —— 让 kind:"custom" 的线路也能在面板上显示积分余量。
 *
 * ## 为什么单独一个文件
 *
 * `custom-routes.js` 的注释原来写死「上游不提供余额接口，不声明 credits()」。
 * 对绝大多数中转站成立，但**对"本机桌面客户端垫片"这类线路不成立**：上游确实是
 * OpenAI 兼容的 `/chat/completions`，可余额不在那条协议里 —— 它在客户端自己的
 * 账户接口上。把探测逻辑塞回 custom-routes.js 会让那个文件同时承担路由翻译与
 * 五家厂商的凭据读取，所以拆出来，由注册表条目的 `creditsProbe` 字段选择探针。
 *
 * ## 契约
 *
 * 探针签名统一为 `(entry, signal) => Promise<{status, credits?, creditsUnknown?, error?}>`：
 *
 *   · `status: "ok"` + `credits{remaining, total, accounts, expiry}` → 池正常记账；
 *   · `creditsUnknown: true` + `error` → 面板显示「余额查询失败：<原因>」，
 *     **不计入总额**（`summarizeCredits` 会跳过 creditsUnknown）；
 *   · `status: "signed-out"` → 面板这一行标未登录。
 *
 * 探针**永不抛异常**：`refreshOneRoute` 虽然有 try/catch，但把"上游没登录"和
 * "代码炸了"混在同一条 error 里，用户就分不清该去登录还是该报 bug。
 *
 * ## 已实现的探针
 *
 *   · `astron` —— 讯飞 AStudio（星辰 Agent Studio）的积分。见 {@link probeAstronCredits}。
 *
 * @module dsh-pool/custom-credits
 */
import { singleFlight } from "../state/single-flight.js";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { customRouteVersion } from "../channel-registry.js";
import { routeFetch } from "../shared/proxy.js";

/** 余额读数的缓存时长：面板 30 秒轮询一次，这里 15 秒，挡住重复点击。 */
const CREDITS_TTL_MS = 15_000;

/** 单次探测的超时：账户接口很快，10 秒已经属于"上游挂了"。 */
const PROBE_TIMEOUT_MS = 10_000;

/**
 * AStudio 桌面端的账户接口基址。
 *
 * 与客户端自己 `ASTRON_RUNTIME_PROFILE.studioApiBaseUrl` 的生产值一致：
 *   production     https://agent.xfyun.cn/xingchen-studio/
 *   preproduction  https://pre-agent.xfyun.cn/xingchen-studio/
 *   development    http://dev-agent.xfyun.cn/xingchen-studio/
 *
 * 只认生产：注册表里没有环境字段，跟着客户端切环境反而会把余额读到别的账号池。
 */
const ASTRON_STUDIO_API_BASE = "https://agent.xfyun.cn/xingchen-studio/";

/**
 * AStudio 登录态文件的默认位置（Windows）。
 *
 * 用户数据目录是 `<安装目录> Data/userdata`，安装目录随安装位置变化，所以
 * 这里只放**默认安装位置**作兜底；真实路径优先取注册表条目的 `creditsFile`。
 */
const ASTRON_SESSION_FALLBACKS = [
  join(homedir(), "AppData", "Local", "Programs", "AStudio Data", "userdata", "astron-session.json"),
];

/** 探针缓存：`<渠道 id> → {at, result}`。同一渠道 15 秒内复用上一次读数。 */
const probeCache = new Map();
const probing = new Map();
const checking = new Map();
const CHANGED = "自定义路由已变更，请刷新后重试";

// 池侧可能传来临时拼装的传输参数。读会话前固定版本，后续请求不得借用新配置。
function snapshot(entry) {
  return entry.customRouteVersion === undefined ? { ...entry, customRouteVersion: customRouteVersion(entry.id) } : entry;
}

export function isCurrentCustomProbe(entry) {
  return entry?.customRouteVersion === undefined || entry.customRouteVersion === customRouteVersion(entry.id);
}

function obsoleteBalance() {
  return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, obsolete: true, error: CHANGED };
}

function probeKey(entry) {
  return JSON.stringify([entry?.id, entry?.customRouteVersion ?? customRouteVersion(entry?.id), entry?.creditsProbe,
    entry?.creditsFile, entry?.proxyMode ?? "inherit", entry?.proxyUrl, process.env.DSH_ASTRON_API_BASE]);
}

/**
 * 请求头里那句"我是 AStudio 客户端"。
 *
 * 服务端会按 platform 推 clientType（win32 → 21、darwin → 22），并带上版本号。
 * 实测不带也能取到余额，但带上更接近客户端真实行为 —— 服务端将来若按客户端版本
 * 做区分，不至于突然 4xx。
 */
const ASTRON_CLIENT_TYPE = process.platform === "darwin" ? "22" : "21";
const ASTRON_STUDIO_VERSION = "3.8.5";

/**
 * 组装 AStudio 账户接口要的 Cookie。
 *
 * 与客户端 `buildAstronCookieHeader()` 逐段一致：四个键里有三个是同一个 token 的
 * 不同拼法（服务端各处读的键名不统一），缺任何一段都会偶发「登录异常」。
 *
 * @param {{token?: string, ssoSessionId?: string, accountId?: string, uid?: string}} session
 * @returns {string}
 */
export function buildAstronCookieHeader(session) {
  const sso = typeof session?.ssoSessionId === "string" && session.ssoSessionId !== ""
    ? session.ssoSessionId
    : typeof session?.token === "string" ? session.token : "";
  const token = typeof session?.token === "string" ? session.token : sso;
  const accountId = typeof session?.accountId === "string" && session.accountId !== ""
    ? session.accountId
    : typeof session?.uid === "string" ? session.uid : "";
  const parts = [];
  if (sso !== "") parts.push("ssoSessionId=" + sso);
  if (sso !== "") parts.push("sso_sessionid=" + sso);
  if (accountId !== "") parts.push("account_id=" + accountId);
  if (token !== "") parts.push("token=" + token);
  return parts.join("; ");
}

/**
 * 读 AStudio 的登录态文件。
 *
 * 这个文件由客户端自己维护（`<userdata>/astron-session.json`），我们只读不改。
 * 路径来源优先级：注册表条目 `creditsFile` → 默认安装位置的已知路径。
 *
 * @param {object} entry 注册表条目
 * @returns {Promise<{session?: object, file?: string, error?: string}>}
 */
async function readAstronSession(entry) {
  const candidates = [];
  if (typeof entry?.creditsFile === "string" && entry.creditsFile !== "") candidates.push(entry.creditsFile);
  for (const file of ASTRON_SESSION_FALLBACKS) if (!candidates.includes(file)) candidates.push(file);
  let lastError = "";
  for (const file of candidates) {
    let text;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      lastError = file + " 读不到（" + (error?.code ?? error?.message ?? "未知错误") + "）";
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      lastError = file + " 不是合法 JSON";
      continue;
    }
    const cookie = buildAstronCookieHeader(parsed);
    if (cookie === "") {
      lastError = file + " 里没有可用的登录态（缺 ssoSessionId / token）";
      continue;
    }
    return { session: parsed, file };
  }
  return { error: lastError === "" ? "找不到 AStudio 登录态文件" : lastError };
}

/**
 * 把 AStudio 的 `points/balance` 返回体翻译成池的 credits 形状。
 *
 * 字段对应（实测 200 的 data）：
 *   totalBalance            当前可用积分            → remaining
 *   totalAmount             累计发放积分            → total
 *   activityBalance/Total   活动赠送的那部分（同上）
 *   memberBalance/Total     会员权益那部分
 *   buyBalance/Total        购买那部分
 *   activityNextExpireTime  最近到期时间（无时区）  → expiry
 *
 * 三类分包各自有 `*NextExpireTime`，但只有**有余额**的那一类才算到期时间：
 * 会员包 0 分却带一个到期时间时拿它当 expiry，面板会显示"0 分明天过期"。
 *
 * @param {object} data 上游 data
 * @returns {{remaining: number, total: number, accounts: object[], expiry?: string} | undefined}
 */
export function formatAstronCredits(data) {
  if (typeof data !== "object" || data === null) return undefined;
  const remaining = Number.isFinite(data.totalBalance) ? data.totalBalance : undefined;
  if (remaining === undefined || remaining < 0) return undefined;
  const total = Number.isFinite(data.totalAmount) && data.totalAmount > 0 ? data.totalAmount : undefined;
  const buckets = [
    { key: "activity", name: "活动赠送", balance: data.activityBalance, amount: data.activityTotal, expire: data.activityNextExpireTime },
    { key: "member", name: "会员权益", balance: data.memberBalance, amount: data.memberTotal, expire: data.memberNextExpireTime },
    { key: "buy", name: "购买积分", balance: data.buyBalance, amount: data.buyTotal, expire: data.buyNextExpireTime },
  ];
  const accounts = [];
  let expiry;
  for (const bucket of buckets) {
    const left = Number.isFinite(bucket.balance) ? bucket.balance : 0;
    const size = Number.isFinite(bucket.amount) ? bucket.amount : 0;
    if (left <= 0 && size <= 0) continue;
    accounts.push({
      name: bucket.name,
      packageName: bucket.name,
      remaining: left,
      remain: left,
      total: size,
      // 上游没有"生效时间"这个概念，这里刻意不写 effectiveTime ——
      // credit-expiry.js 只认 effectiveTime/expireTime，多写一个 endTime 会被误判成最早过期。
      ...typeof bucket.expire === "string" && bucket.expire !== "" ? { expireTime: bucket.expire } : {},
    });
    if (expiry === undefined && left > 0 && typeof bucket.expire === "string" && bucket.expire !== "") expiry = bucket.expire;
  }
  return {
    remaining,
    ...total === undefined ? {} : { total },
    accounts,
    ...expiry === undefined ? {} : { expiry },
  };
}

function astronApiBase(options) {
  const candidate = options?.baseUrl || process.env.DSH_ASTRON_API_BASE || "";
  if (typeof candidate === "string" && candidate.trim() !== "") {
    try {
      const parsed = new URL(candidate.trim());
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.toString().endsWith("/") ? parsed.toString() : parsed.toString() + "/";
      }
    } catch { /* ignore invalid override */ }
  }
  return ASTRON_STUDIO_API_BASE;
}

function beijingTodayYmd(now = Date.now()) {
  const d = new Date(now + 8 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

async function astronRequest(entry, path, { session, method = "GET", body, signal, baseUrl } = {}) {
  const cookie = buildAstronCookieHeader(session);
  const url = new URL(path, astronApiBase({ baseUrl })).toString();
  let response;
  let payload;
  try {
    response = await routeFetch(entry, url, {
      method,
      headers: {
        accept: "application/json",
        cookie,
        clientType: ASTRON_CLIENT_TYPE,
        studioVersion: ASTRON_STUDIO_VERSION,
        "user-agent": "dsh-camel-pool/" + ASTRON_STUDIO_VERSION,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
      signal: signal ?? AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    payload = await response.json();
    if (!isCurrentCustomProbe(entry)) return { ok: false, error: CHANGED };
  } catch (error) {
    const message = typeof error?.message === "string" ? error.message : String(error);
    return { ok: false, signedOut: false, error: "连不上 " + url + "：" + message };
  }
  const envelope = typeof payload === "object" && payload !== null ? payload : {};
  const desc = typeof envelope.desc === "string" && envelope.desc !== "" ? envelope.desc : undefined;
  if (response.status === 401 || response.status === 403 || envelope.code === 80000) {
    const hint = envelope.code === 80000 ? " —— 在 AStudio 客户端里重新登录一次" : "";
    return { ok: false, signedOut: true, code: envelope.code, error: (desc ?? "AStudio 账户接口拒绝了这次请求") + hint };
  }
  if (response.ok !== true) {
    return { ok: false, signedOut: false, status: response.status, error: "上游 HTTP " + String(response.status) + (desc === undefined ? "" : "（" + desc + "）") };
  }
  if (envelope.flag !== true || envelope.code !== 0) {
    return { ok: false, signedOut: false, code: envelope.code, error: desc ?? "AStudio 账户接口拒绝了这次请求" };
  }
  return { ok: true, data: envelope.data, envelope };
}

/**
 * 讯飞 AStudio 的积分探针。
 *
 * 打 `GET <studioApiBaseUrl>/points/balance`，用客户端自己的四段 Cookie 鉴权。
 * 成功判据与客户端一致：HTTP 2xx 且信封 `flag === true && code === 0 && data`。
 *
 * 失败分两类，文案必须能指导下一步：
 *   · 信封 code 80000「登录异常」→ AStudio 客户端里重新登录，指路要准；
 *   · 连不上 → 报主机名，别把 ECONNRESET 原样丢给用户。
 *
 * @param {object} entry 注册表条目
 * @param {AbortSignal} [signal]
 * @returns {Promise<{status: string, credits?: object, creditsUnknown?: boolean, error?: string}>}
 */
export async function probeAstronCredits(entry, signal) {
  entry = snapshot(entry);
  const found = await readAstronSession(entry);
  if (found.session === undefined) {
    // 读不到会话文件 ≠ 没登录：用户可能根本没装 AStudio，也可能装到了别的盘。
    // 按「余额查询失败」处理，把路径原样报出来，比一句"未登录"更能让人动手修。
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: found.error ?? "找不到 AStudio 登录态文件" };
  }
  const res = await astronRequest(entry, "points/balance", { session: found.session, signal });
  if (!isCurrentCustomProbe(entry)) return obsoleteBalance();
  if (!res.ok) {
    if (res.signedOut) return { status: "signed-out", error: res.error };
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: res.error };
  }
  const credits = formatAstronCredits(res.data);
  if (credits === undefined) {
    return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: "积分接口返回体形状不认识" };
  }
  return { status: "ok", credits };
}

export function findDailyRewardPopup(popups) {
  if (!Array.isArray(popups)) return undefined;
  return popups.find((item) => {
    if (!item || typeof item !== "object") return false;
    const isDaily = item.componentType === "DAILY_REWARD_DIALOG" || item.popupCode === "DAILY_LOGIN_REWARD_V1";
    const idOk = Number.isSafeInteger(item.popupId) && Number(item.popupId) > 0;
    const keyOk = typeof item.instanceKey === "string" && item.instanceKey.trim() !== "";
    return isDaily && idOk && keyOk;
  });
}

export function dailyRewardPopupState(popup) {
  const payload = popup?.payload;
  if (!payload || typeof payload !== "object" || !("dailyRewardStatus" in payload)) return "CLAIMABLE";
  const status = payload.dailyRewardStatus;
  if (status === "CLAIMABLE") return "CLAIMABLE";
  if (status === "GRANTED" || status === "ALREADY_CLAIMED") return "GRANTED";
  return "UNKNOWN";
}

async function hasTodayAstronDailyGrant(entry, session, options = {}) {
  const ymd = beijingTodayYmd(options.now);
  const query = new URLSearchParams({
    startTime: `${ymd} 00:00:00`,
    endTime: `${ymd} 23:59:59`,
    pageNum: "1",
    pageSize: "10",
    direction: "CREDIT",
  }).toString();
  const res = await astronRequest(entry, `points/details?${query}`, { session, signal: options.signal, baseUrl: options.baseUrl });
  if (!res.ok) return { checked: false, granted: false, signedOut: res.signedOut, error: res.error };
  const items = Array.isArray(res.data?.items) ? res.data.items : [];
  const granted = items.some((item) => {
    if (!item || typeof item !== "object") return false;
    const createTime = typeof item.createTime === "string" ? item.createTime : "";
    const reason = typeof item.reason === "string" ? item.reason : "";
    return createTime.startsWith(ymd) && item.operation === "GRANT" && (reason.includes("每日登录") || item.sourceType === "ACTIVITY");
  });
  return { checked: true, granted };
}

export async function probeAstronCheckin(entry, options = {}) {
  entry = snapshot(entry);
  const found = await readAstronSession(entry);
  if (found.session === undefined) {
    return { state: "signed-out", message: found.error ?? "找不到 AStudio 登录态文件" };
  }
  const pendingRes = await astronRequest(entry, "client-popups/pending", { session: found.session, signal: options.signal, baseUrl: options.baseUrl });
  if (!isCurrentCustomProbe(entry)) return { state: "unknown", message: CHANGED };
  if (!pendingRes.ok) {
    return { state: pendingRes.signedOut ? "signed-out" : "failed", message: pendingRes.error };
  }
  const popup = findDailyRewardPopup(pendingRes.data);
  if (popup) {
    const pState = dailyRewardPopupState(popup);
    if (pState === "CLAIMABLE") {
      return { state: "claimable", reward: 100, message: "今日可领取 AStudio 每日登录福利" };
    }
    if (pState === "GRANTED") {
      return { state: "done", message: "今日 AStudio 每日登录福利已领取" };
    }
  }
  const todayRes = await hasTodayAstronDailyGrant(entry, found.session, options);
  if (!isCurrentCustomProbe(entry)) return { state: "unknown", message: CHANGED };
  if (todayRes.granted) return { state: "done", message: "今日 AStudio 每日登录福利已领取" };
  if (todayRes.checked) return { state: "unsupported", message: "当前没有可领取的 AStudio 每日登录福利" };
  if (todayRes.signedOut) return { state: "signed-out", message: todayRes.error };
  return { state: "unknown", ...(todayRes.error ? { message: todayRes.error } : {}) };
}

export async function claimAstronCheckin(entry, options = {}) {
  entry = snapshot(entry);
  const found = await readAstronSession(entry);
  if (found.session === undefined) {
    return { state: "signed-out", message: found.error ?? "找不到 AStudio 登录态文件" };
  }
  const [pendingRes, beforeBalRes] = await Promise.all([
    astronRequest(entry, "client-popups/pending", { session: found.session, signal: options.signal, baseUrl: options.baseUrl }),
    astronRequest(entry, "points/balance", { session: found.session, signal: options.signal, baseUrl: options.baseUrl }),
  ]);
  if (!isCurrentCustomProbe(entry)) return { state: "failed", message: CHANGED };
  if (!pendingRes.ok) {
    return { state: pendingRes.signedOut ? "signed-out" : "failed", message: pendingRes.error };
  }
  const popup = findDailyRewardPopup(pendingRes.data);
  if (!popup) {
    const todayRes = await hasTodayAstronDailyGrant(entry, found.session, options);
    if (!isCurrentCustomProbe(entry)) return { state: "failed", message: CHANGED };
    if (todayRes.granted) return { state: "already-claimed", message: "今日讯飞 AStudio 每日登录福利已领取" };
    if (todayRes.checked) return { state: "unsupported", message: "当前没有可领取的讯飞 AStudio 每日登录福利" };
    if (todayRes.signedOut) return { state: "signed-out", message: todayRes.error };
    return { state: "failed", message: todayRes.error || "未能查询 AStudio 每日福利领取状态" };
  }
  const pState = dailyRewardPopupState(popup);
  if (pState === "GRANTED") {
    return { state: "already-claimed", message: "今日讯飞 AStudio 每日登录福利已领取" };
  }
  if (pState !== "CLAIMABLE") {
    return { state: "failed", message: "AStudio 每日登录福利弹窗状态异常" };
  }
  const beforeBalance = beforeBalRes.ok && Number.isFinite(beforeBalRes.data?.totalBalance)
    ? Number(beforeBalRes.data.totalBalance)
    : undefined;
  const completeRes = await astronRequest(entry, "client-popups/complete", {
    session: found.session,
    method: "POST",
    body: { popupId: popup.popupId, instanceKey: popup.instanceKey, completed: true },
    signal: options.signal,
    baseUrl: options.baseUrl,
  });
  if (!isCurrentCustomProbe(entry)) return { state: "failed", message: CHANGED };
  if (!completeRes.ok) {
    return { state: completeRes.signedOut ? "signed-out" : "failed", message: completeRes.error };
  }
  probeCache.delete(probeKey(entry));
  probing.delete(probeKey(entry));
  checking.delete(JSON.stringify([probeKey(entry), options.baseUrl]));
  const data = completeRes.data;
  if (data && typeof data === "object") {
    if (data.dailyRewardStatus === "ALREADY_CLAIMED") {
      return { state: "already-claimed", message: "今日讯飞 AStudio 每日登录福利已领取" };
    }
    if (data.dailyRewardStatus === "GRANTED") {
      const afterBalRes = await astronRequest(entry, "points/balance", { session: found.session, signal: options.signal, baseUrl: options.baseUrl });
      if (!isCurrentCustomProbe(entry)) return { state: "failed", message: CHANGED };
      const afterBalance = afterBalRes.ok && Number.isFinite(afterBalRes.data?.totalBalance)
        ? Number(afterBalRes.data.totalBalance)
        : undefined;
      const diff = Number.isFinite(beforeBalance) && Number.isFinite(afterBalance) && afterBalance > beforeBalance
        ? Number((afterBalance - beforeBalance).toFixed(2))
        : 100;
      return { state: "claimed", credited: diff, note: `讯飞 AStudio 每日登录福利已领取 (+${diff})` };
    }
    return { state: "failed", message: "AStudio 每日福利返回了未知状态" };
  }
  if (data === null) {
    const [afterBalRes, todayRes] = await Promise.all([
      astronRequest(entry, "points/balance", { session: found.session, signal: options.signal, baseUrl: options.baseUrl }),
      hasTodayAstronDailyGrant(entry, found.session, options),
    ]);
    if (!isCurrentCustomProbe(entry)) return { state: "failed", message: CHANGED };
    const afterBalance = afterBalRes.ok && Number.isFinite(afterBalRes.data?.totalBalance)
      ? Number(afterBalRes.data.totalBalance)
      : undefined;
    if (Number.isFinite(beforeBalance) && Number.isFinite(afterBalance) && afterBalance > beforeBalance) {
      const diff = Number((afterBalance - beforeBalance).toFixed(2));
      return { state: "claimed", credited: diff, note: `讯飞 AStudio 每日登录福利已领取 (+${diff})` };
    }
    if (todayRes.granted) {
      return { state: "claimed", credited: 100, note: "讯飞 AStudio 每日登录福利已领取 (+100)" };
    }
    return { state: "failed", message: "AStudio 每日福利提交后未确认到账" };
  }
  return { state: "failed", message: "AStudio 每日福利返回体无效" };
}

/**
 * 探针表：注册表条目的 `creditsProbe` 取值 → 探针实现。
 *
 * 新增一家只要在这里加一行，面板与池两侧自动生效（两边都走 {@link probeCustomCredits}）。
 */
const CREDITS_PROBES = {
  astron: probeAstronCredits,
};

const CHECKIN_PROBES = {
  astron: {
    status: probeAstronCheckin,
    claim: claimAstronCheckin,
  },
};

export function hasCustomCheckin(entry) {
  return typeof entry?.creditsProbe === "string" && CHECKIN_PROBES[entry.creditsProbe] !== undefined;
}

export async function probeCustomCheckin(entry, options = {}) {
  const probe = typeof entry?.creditsProbe === "string" ? CHECKIN_PROBES[entry.creditsProbe] : undefined;
  if (probe === undefined) return undefined;
  try {
    const read = () => probe.status(entry, options);
    if (options.signal) return await read();
    return await singleFlight(checking, JSON.stringify([probeKey(entry), options.baseUrl]), read);
  } catch (error) {
    return { state: "unknown", message: typeof error?.message === "string" ? error.message : String(error) };
  }
}

export async function claimCustomCheckin(entry, options = {}) {
  const probe = typeof entry?.creditsProbe === "string" ? CHECKIN_PROBES[entry.creditsProbe] : undefined;
  if (probe === undefined) return { state: "unsupported", message: "自定义路由没有签到" };
  try {
    return await probe.claim(entry, options);
  } catch (error) {
    return { state: "failed", message: typeof error?.message === "string" ? error.message : String(error) };
  }
}

/**
 * 该渠道是否有可用的余额探针。
 *
 * @param {object} entry 注册表条目
 * @returns {boolean}
 */
export function hasCustomCreditsProbe(entry) {
  return typeof entry?.creditsProbe === "string" && CREDITS_PROBES[entry.creditsProbe] !== undefined;
}

/**
 * 按条目的 `creditsProbe` 探测余额，带 15 秒缓存。
 *
 * 没声明探针或者探针名字不认识 → 返回 undefined（调用方按"没有余额信息"处理，
 * 与本次改动之前的行为逐字一致）。
 *
 * @param {object} entry 注册表条目
 * @param {{signal?: AbortSignal, force?: boolean}} [options]
 * @returns {Promise<object|undefined>}
 */
export async function probeCustomCredits(entry, options = {}) {
  const name = entry?.creditsProbe;
  const probe = typeof name === "string" ? CREDITS_PROBES[name] : undefined;
  if (probe === undefined) return undefined;
  entry = snapshot(entry);
  if (!isCurrentCustomProbe(entry)) return obsoleteBalance();
  const id = probeKey(entry);
  const now = Date.now();
  const cached = probeCache.get(id);
  if (options.force !== true && cached !== undefined && cached.probe === name && now >= cached.at && now - cached.at < CREDITS_TTL_MS) {
    return cached.result;
  }
  // 池预热与面板可能同时未命中。单个等待者取消不应中断另一方的探测。
  options.signal?.throwIfAborted();
  const job = singleFlight(probing, id, async () => {
    try {
      const result = await probe(entry);
      if (!isCurrentCustomProbe(entry)) return obsoleteBalance();
      if (probing.get(id) === job && result?.status === "ok" && !result.creditsUnknown) {
        if (probeCache.size >= 128) probeCache.delete(probeCache.keys().next().value);
        probeCache.set(id, { at: Date.now(), result, probe: name });
      }
      return result;
    } catch (error) {
      const message = typeof error?.message === "string" ? error.message : String(error);
      return { status: "ok", credits: { accounts: [] }, creditsUnknown: true, error: message };
    }
  });
  if (!options.signal) return job;
  const signal = options.signal;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    job.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** 清除指定自定义渠道的余额缓存与在飞探测。 */
export function invalidateCustomCredits(entry) {
  const id = probeKey(entry);
  probeCache.delete(id);
  probing.delete(id);
}

/** 测试用：清掉缓存。 */
export function resetCustomCreditsCache() {
  probeCache.clear();
  probing.clear();
  checking.clear();
}
