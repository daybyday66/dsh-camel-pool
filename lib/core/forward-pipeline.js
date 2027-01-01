import { breakerActive, breakerReport, noteRouteFailure, routeLimitActive } from "./circuit-breaker.js";
import { stillFree } from "./model-catalog.js";
import { highestEffortOf, translateEffort, viewOptionsOf } from "./model-policy.js";
import { FREE_AUTO_MODEL, HINDSIGHT_AUTO_MODEL } from "./pool-options.js";
import {
  acquireRouteInflight,
  acquireRouteOpenWindow,
  inflightCountOf,
  inflightReleasePlan,
  openWindowPlan,
  openWindowStampsOf,
  routeOpenWindows,
  routeWindowWaitMs,
} from "./rate-gate.js";
import { readBody, sanitizeForwardBody } from "./request-body.js";
import { handleResponseError } from "./response-errors.js";
import { releaseLatchesForRoute } from "./route-latches.js";
import { freeAutoOrder, hasReadyBackup, hindsightAutoOrder, modelCooling, orderedRoutesFor } from "./route-selector.js";
import { entryOf, poolRoutes, registry, retainRoute } from "./route-table.js";
import { relayStream } from "./stream-pipeline.js";
import { waitForRoute } from "./stream-reader.js";
import { freeAttempt } from "../shared/free-guard.js";
import { abortOnClientDisconnect, safeMessage, writeJson } from "../shared/http.js";
import { directFetch } from "../shared/net-rescue.js";
import { logPoolEvent } from "../state/route-log.js";

function retrySeconds(cooling, failures = []) {
  const waits = new Map();
  for (const { route, reason, leftMs } of cooling) {
    if (reason === "rate-limit" || reason === "account-restricted") waits.set(route, leftMs);
  }
  for (const { route, gateReason } of failures) {
    if (!gateReason) continue;
    waits.set(route, Math.max(waits.get(route) ?? 0, gateReason === "inflight-full" ? 3000 : 1000));
  }
  const now = Date.now();
  let first = Infinity;
  for (const route of poolRoutes()) {
    if (waits.has(route.key)) first = Math.min(first, Math.max(waits.get(route.key), routeWindowWaitMs(route, now)));
  }
  return Number.isFinite(first) ? Math.max(1, Math.ceil(first / 1000)) : 5;
}

// 不把真实欠费、失效登录或混合故障伪装成限流。不要把上游原始错误正文回显给客户端。
function writeLimitResponse(res, { cooling, allCooling }) {
  if (!allCooling || !cooling.every(item => item.reason === "rate-limit" || item.reason === "account-restricted")) return false;
  const seconds = retrySeconds(cooling);
  const restricted = cooling.every(item => item.reason === "account-restricted");
  const message = (restricted ? "可用账号暂时受限" : "该模型的可用路由均被限流") +
    "，本地将在 " + seconds + " 秒后允许重试。也可切换其他渠道的模型。";
  res.setHeader("Retry-After", String(seconds));
  writeJson(res, 429, { error: {
    message, type: "rate_limit_error", code: restricted ? "account_restricted" : "rate_limit_exceeded",
    retryAfterSeconds: seconds, routes: cooling,
  } });
  return true;
}

/**
 * 单条路由的请求头：只带必要项，不复制客户端的 accept-encoding（避免解压错乱）。
 *
 * 自定义匿名线路的 token 为空时省略 Authorization，部分网关会拒绝空 Bearer。
 * 内置渠道在取不到 token 时会直接抛错。
 */
function upstreamHeaders(token) {
  const headers = {
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  if (typeof token === "string" && token !== "") headers.authorization = "Bearer " + token;
  return headers;
}

/** @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @param {object} hooks Per-proxy preferences and diagnostic throttling.
 */
export async function forwardChat(req, res, hooks) {
  const { readPreferences, clearSkipLogForRoute } = hooks;
  // 每条候选路由都会挂一次 res 'close' 监听（abortOnClientDisconnect）。
  // 路由多时可能撞上 Node 的默认 10 监听上限并刷 MaxListenersExceededWarning；
  // res 是每请求独立对象、响应结束即回收，提高上限即可，不改变任何行为。
  if (typeof res.setMaxListeners === "function") res.setMaxListeners(0);
  let body;
  try {
    const raw = await readBody(req);
    body = JSON.parse(raw.toString("utf8"));
  } catch (error) {
    const status = error?.statusCode === 413 ? 413 : error?.statusCode === 408 ? 408 : 400;
    writeJson(res, status, { error: { message: "bad request body: " + safeMessage(error), type: "invalid_request_error" } });
    return;
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    writeJson(res, 400, { error: { message: "request body must be a JSON object", type: "invalid_request_error" } });
    return;
  }
  const modelId = typeof body.model === "string" ? body.model : "";
  const view = viewOptionsOf(readPreferences);
  // hindsight daemon 的抽取/反思是 OpenAI 非流式调用，而渠道 shim 只回流 SSE。
  // 故强制上游流式，成功后再聚合成单个 chat.completion JSON 回给调用方。
  const aggregate = (modelId === HINDSIGHT_AUTO_MODEL || modelId === FREE_AUTO_MODEL) && body.stream !== true;
  if (aggregate) body.stream = true;
  // hindsight-auto：进程外组件（记忆抽取/反思）用的虚拟模型，跨模型选路。
  // 免费组优先；付费组按「积分最早过期」升序；组内仍走 orderedRoutesFor 的
  // 过期优先/熔断/粘性逻辑。全池失败才 502。
  // free-auto：严格只选免费候选，绝不兜底付费模型。
  let order = modelId === FREE_AUTO_MODEL
    ? freeAutoOrder(view)
    : modelId === HINDSIGHT_AUTO_MODEL
      ? hindsightAutoOrder(view)
      : orderedRoutesFor(modelId, view);
  if (order.length === 0 && modelId !== HINDSIGHT_AUTO_MODEL && modelId !== FREE_AUTO_MODEL) {
    const cooling = breakerReport();
    // 单路由组被偶发 429/网络抖动标成 quota/transport
    // 冷却后，60 秒内「换路由」没有任何收益，只会把用户锁死在 402。对非账号层
    // 失效的冷却，本次请求忽略熔断做一次探测：上游自愈了由 noteRouteSuccess 清标记，
    // 仍失败则 noteRouteFailure 续期，下一次请求再决定，不会无限硬打上游。
    const probed = orderedRoutesFor(modelId, { ...view, ignoreBreakers: true });
    const authKeys = new Set(cooling.filter((item) => item.kind === "auth").map((item) => item.route));
    const candidates = probed.filter((item) => !authKeys.has(item.routeKey));
    const candidateKeys = new Set(candidates.map((item) => item.routeKey));
    const modelCooling = cooling.filter((item) => candidateKeys.has(item.route));
    if (candidates.length > 0 && modelCooling.length > 0) {
      logPoolEvent({ ev: "breaker-probe", model: modelId, routes: candidates.map((item) => item.routeKey), cooling: modelCooling });
      order = candidates;
    }
  }
  if (order.length === 0) {
    const state = modelCooling(modelId, view);
    const { cooling, denied } = state;
    logPoolEvent({ ev: "pool-empty", model: modelId, cooling });
    if (writeLimitResponse(res, state)) return;
    const hint = cooling.length === 0
      ? ""
      : "；冷却中：" + cooling.map((item) => item.route + "(" + item.kind + "，" + Math.ceil(item.leftMs / 60000) + " 分钟)").join("、");
    writeJson(res, 402, {
      error: {
        message: modelId === FREE_AUTO_MODEL
          ? "免费池里没有可用于 free-auto 的免费模型路由（已禁用付费兜底）" +
            (denied ? "（部分渠道无权访问该模型）" : "（渠道未登录、模型被隐藏或全部熔断）") + hint
          : "积分池里没有可用于 " + modelId + " 的路由" +
            (denied ? "（部分渠道无权访问该模型）" : "（渠道未登录、模型被隐藏或全部熔断）") + hint,
        type: "pool_exhausted",
        routes: cooling,
      },
    });
    return;
  }

  const incomingEffort = typeof body.reasoning_effort === "string" ? body.reasoning_effort : undefined;
  // 转发前统一做一次"对外拼写"清洗（developer→system + 抹 harness 指纹），
  // 在路由循环外执行一次，避免多路由故障切换时对大体积历史消息重复跑正则。
  const scrubStats = { identity: 0, vendor: 0, workspaceRoot: 0, developer: 0 };
  const sanitizedBody = sanitizeForwardBody({ ...body }, scrubStats);
  const hasScrub = scrubStats.identity + scrubStats.vendor + scrubStats.workspaceRoot + scrubStats.developer > 0;
  const failures = [];
  const gatedRoutes = new Set();
  // 先前候选的异步等待可能跨过热替换。旧名单不能向新实例取号或发送旧令牌。
  const registrations = new Map(registry.map(item => [item.route, item]));
  /** 全池都判「请求体非法」时，把上游原文回给宿主（400），而不是笼统的 502。 */
  let invalidMessage = "";
  for (const entry of order) {
    if (res.headersSent || res.destroyed || res.writableEnded) return;
    const registration = registrations.get(entry.route);
    const isCurrent = () => registration !== undefined && entryOf(entry.routeKey) === registration;
    if (!isCurrent()) continue;
    // 自动选模会预先列出同一渠道的多个模型。前面刚收到限流时，后面的候选也要让行。
    if (gatedRoutes.has(entry.routeKey) || routeLimitActive(entry.routeKey)) continue;
    // 账号故障影响后续模型，单模型日限不设路由熔断，不应连带跳过其余模型。
    if (entry.route.protectFreePrice && (modelId === FREE_AUTO_MODEL || modelId === HINDSIGHT_AUTO_MODEL)
        && breakerActive(entry.routeKey, Date.now())) continue;
    /*
     * ux-v54：进程内并发闸门（CodeArts 免费档同时只允许 3 个会话）。
     *
     * 闸门在**发请求之前**取，取不到就整条跳过 —— 不记熔断。它记的是「这条路正忙」，
     * 不是「这条路坏了」；熔断会把路由锁 20s~10min，而忙只应该让本次请求换个顺序。
     * 槽位持有到本轮结束（含流式泵完、abort、超时），finally 里释放：
     * 释放早了等于闸门失效，上游照样撞 3 会话上限。
     */
    const releaseInflight = acquireRouteInflight(entry.routeKey, entry.route?.maxInflight);
    if (releaseInflight === null) {
      gatedRoutes.add(entry.routeKey);
      failures.push({ route: entry.routeKey, kind: "capacity", gateReason: "inflight-full", retryAfterMs: 3_000, error: "inflight gate full" });
      hooks.logRouteSkipThrottled(`${entry.routeKey}:inflight-full:${modelId}`, { ev: "route-skip", model: modelId, route: entry.routeKey, kind: "capacity", reason: "inflight-full", inflight: inflightCountOf(entry.routeKey), maxInflight: entry.route?.maxInflight });
      continue;
    }
    /*
     * ux-v59：开窗闸门。ux-v54 的 maxInflight 管「同时在线」，但 11-29 全量回放显示
     * codearts 失败率的分界线在「最近 60 秒内开了第 4 次」（9% → 49%），不在并发数上
     * （conc=2 全场只出现 68 次）。窗口满了就跳过这条路由：它没坏，只是现在不该敲，
     * 所以不记熔断。窗口槽位按时间自然过期（不是信号量），取号成功无需归还；
     * 但取号排在 inflight 之后 —— 否则「槽位满被跳过」的那些 attempt 也会白烧一格
     * 窗口，把闸门越收越紧（11-29 全量回放里 codearts 有 75 次 inflight-full 跳过）。
     */
    const windows = routeOpenWindows(entry.route);
    const openPlan = acquireRouteOpenWindow(entry.routeKey, windows);
    if (openPlan === null) {
      gatedRoutes.add(entry.routeKey);
      releaseInflight();
      const blocked = openWindowPlan({ stamps: openWindowStampsOf(entry.routeKey), windows });
      const waitMs = Math.max(1_000, Number(blocked.retryAfterMs) || 5_000);
      failures.push({ route: entry.routeKey, kind: "capacity", gateReason: "open-window-full", retryAfterMs: waitMs, error: "open window full" });
      hooks.logRouteSkipThrottled(`${entry.routeKey}:open-window-full:${modelId}:${blocked.limit}:${blocked.windowMs}`, {
        ev: "route-skip",
        model: modelId,
        route: entry.routeKey,
        kind: "capacity",
        reason: "open-window-full",
        recent: blocked.recent,
        maxOpens: blocked.limit,
        openWindowMs: blocked.windowMs,
        retryAfterMs: waitMs,
      });
      continue;
    }
    /*
     * ux-v55（c003 裁决）：被打断的会话，上游网关约 60 秒才回收槽位；本地若在
     * abort/超时那一刻立刻归还信号量，下一轮请求就会撞上「上游还占着、本地已放行」
     * 的幽灵占槽（相位差最大 60s）。因此 controller/headerController 提到 try 外，
     * finally 里判断本轮是不是被中断的：中断 → 延迟 15–30s 归还，正常完成立即归还。
     */
    const controller = new AbortController();
    const releaseAbort = abortOnClientDisconnect(res, controller);
    let headerController = null;
    // ux-v56：本轮上游流是否已经跑完（读到 `[DONE]`/`finish_reason` 或 reader done）。
    // 宿主读到终止块就关连接，res 的 'close' 会先于我们的 res.end() 到达，
    // abortOnClientDisconnect 于是把 controller abort 掉 —— 那不是中断。

    const progress = { streamEnded: false };
    const reportStreamIssue = (stage, error) => {
      logPoolEvent({ ev: "stream-error", stage, model: modelId, route: entry.routeKey, error: safeMessage(error) });
    };

    const releaseRoute = retainRoute(entry.route);
    try {
      const candidate = entry.candidate;
      const payload = { ...sanitizedBody, model: candidate.id };
      // 需求 7：切换模型选择时思考强度自动拉到该模型声明的**最高**档。
      // 逐 candidate 判定，避免给不支持 reasoning_effort 的裸模型发非法值（DSH 会
      // 抛 UNSUPPORTED_REASONING_EFFORT）。没有声明档位的候选干脆删掉这个参数。
      // ux-v10：自动提档改为面板开关 poolAutoBoostEffort（默认关）——
      // 关闭时沿用调用方 effort（distance-match 落档），首 token 更快。
      const topEffort = view.autoBoostEffort
        ? highestEffortOf(candidate, incomingEffort)
        : { wire: translateEffort(candidate, incomingEffort), from: incomingEffort, boosted: false };
      if (topEffort.wire === undefined || topEffort.wire === null) delete payload.reasoning_effort;
      else payload.reasoning_effort = topEffort.wire;
      if (topEffort.boosted) {
        logPoolEvent({ ev: "effort-boost", model: modelId, route: entry.routeKey, from: topEffort.from ?? "unset", to: topEffort.wire });
      }
      let token;
      try {
        const tokenSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        token = await waitForRoute(() => entry.route.token(), tokenSignal);
        if (!isCurrent()) continue;
      } catch (error) {
        if (controller.signal.aborted) return;
        failures.push({ route: entry.routeKey, error: safeMessage(error) });
        if (isCurrent()) noteRouteFailure(entry.routeKey, "transport");
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, reason: "token", error: safeMessage(error) });
        continue;
      }
      let chatUrl = "";
      try {
        chatUrl = entry.route.chatUrl();
      } catch (error) {
        failures.push({ route: entry.routeKey, error: safeMessage(error) });
        if (isCurrent()) noteRouteFailure(entry.routeKey, "transport");
        continue;
      }
      // 上游可能「接了连接但永远不吐响应头」（半开连接 / 代理隧道僵死）：此前只有
      // 部分渠道首帧到达才发头。有备选时等 20 秒，只有一条可用路时保留 120 秒。
      // 收到响应头后立即撤销定时器，已经开流的长回答不受影响。
      // 用独立的 headerController 而不是直接 controller.abort()，是为了让超时
      // 能被识别成「换下一条路由」而不是被当成客户端断开直接 return（那样会挂住客户端）。
      headerController = new AbortController();
      // 路由可以自己声明 headerTimeoutMs（小浣熊实测 4.9–9.4 秒才回响应头，起伏大，
      // 20 秒只留了约 2 倍余量，偶发一次就被记成 transport 熔断 60 秒）。只允许放宽，
      // 不能比通用值更短；未声明的路由行为完全不变。
      const declaredHeaderMs = Number(entry.route?.headerTimeoutMs);
      const headerTimeoutMs = hasReadyBackup(order, entry)
        ? (Number.isFinite(declaredHeaderMs) && declaredHeaderMs > 20_000 ? declaredHeaderMs : 20_000)
        : (Number.isFinite(declaredHeaderMs) && declaredHeaderMs > 120_000 ? declaredHeaderMs : 120_000);
      const startedAt = performance.now();
      const elapsed = () => Math.round(performance.now() - startedAt);
      const headerTimer = setTimeout(() => headerController?.abort(), headerTimeoutMs);
      const fetchSignal = AbortSignal.any([controller.signal, headerController.signal]);
      let upstream;
      // 普通模型仍按原有顺序尝试。入选时免费的候选不能在等待或重试中悄悄变价。
      const protectPrice = entry.route.protectFreePrice === true && candidate.free === true;
      const guard = modelId === FREE_AUTO_MODEL || protectPrice
        ? freeAttempt(() => isCurrent() && stillFree(entry.route, candidate.id)) : undefined;
      try {
        // 外部上游（如 Google Gemini）可能自带「走本机代理隧道」的 fetch；
        // 未声明 fetch 的路由走 net-rescue 的 directFetch —— **不是**全局 fetch。
        //
        // 为什么（ux-v19）：billion-context 会用 Object.defineProperty 接管
        // globalThis.fetch，而且一检测到别人又装了一层就把自己重新包到最外层
        // （BILI_RECLAIM_FETCH_PATCH=0 才不回收），所以「装个兜底」永远抢不到调用。
        // 它的闸门只看两件事：这条请求有没有被认成它自己管理的会话、body 有多大；
        // 不满足就本地 422（bili_gate_oversize_refusal_unattributed_bytes，默认
        // 8MB 上限、BILI_SILENT_DIRECT_MAX_MB 可调），请求一个字节都没出网。
        //
        // 池里 trae / trae2 / qoder / workbuddy / bailian / qiniu 都没声明 fetch，
        // 于是一条多兆 prompt 会被同一条进程级闸门逐条拒掉，最后汇总成
        // 「积分池所有路由都失败」的 502 —— 上游一次都没被打到，面板上却像是
        // 十个渠道同时挂了。directFetch 走 undici 显式 Agent → 裸 node:https/http，
        // 完全不经过 globalThis.fetch，装配顺序不再是变量。
        const routeFetch = typeof entry.route.fetch === "function" ? entry.route.fetch : directFetch;
        const init = {
          method: "POST",
          headers: upstreamHeaders(token),
          body: JSON.stringify(payload),
          signal: fetchSignal,
          beforeSend() {
            guard?.check();
            if (!isCurrent()) throw new Error("route retired before send");
          },
        };
        if (guard && entry.route.freeShim === true) guard.attach(init.headers);
        logPoolEvent({
          ev: "attempt", model: modelId, poolModel: candidate.id, route: entry.routeKey,
          ...(entry.refusalMs ? { probe: "content-refusal", pauseLeftMs: entry.refusalMs } : {}),
          chatUrl, effort: payload.reasoning_effort,
          tokenLen: typeof token === "string" ? token.length : 0,
          scrub: hasScrub ? scrubStats : undefined,
        });
        upstream = await waitForRoute(() => {
          init.beforeSend();
          return routeFetch(chatUrl, init);
        }, fetchSignal, response => response?.body?.cancel());
        if (guard?.expired) {
          await upstream.body?.cancel().catch(() => {});
          failures.push({ route: entry.routeKey, kind: "free-expired" });
          continue;
        }
        if (!upstream?.headers?.get || (upstream.ok && upstream.body && (typeof upstream.body.getReader !== "function" || upstream.body.locked))) {
          throw new Error("invalid route response");
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        if (guard?.expired) {
          failures.push({ route: entry.routeKey, kind: "free-expired" });
          continue;
        }
        const timedOut = headerController.signal.aborted;
        const detail = timedOut ? "等待响应头超时（" + headerTimeoutMs / 1000 + " 秒）" : safeMessage(error);
        failures.push({ route: entry.routeKey, kind: "transport", error: detail });
        if (isCurrent()) {
          noteRouteFailure(entry.routeKey, "transport");
          if (timedOut) releaseLatchesForRoute(entry.routeKey);
        }
        logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey,
          reason: timedOut ? "header-timeout" : "transport", headerMs: elapsed(), error: detail });
        continue;
      } finally {
        guard?.close();
        clearTimeout(headerTimer);
      }
      const headerMs = elapsed();

      if (!upstream.ok) {
        const detail = await handleResponseError({ upstream, controller, reportStreamIssue, entry, candidate, modelId, failures, isCurrent });
        if (controller.signal.aborted) return;
        if (detail && !invalidMessage) invalidMessage = detail;
      } else {
        const result = await relayStream({
          res, upstream, controller, entry, candidate, modelId, aggregate, order, headerMs,
          elapsed, failures, reportStreamIssue, clearSkipLogForRoute, progress, isCurrent,
        });
        if (result !== "retry" || res.headersSent || res.writableEnded || res.destroyed) return;
      }
      // 请求本身无效或已取消时，不能由免费候选继续投递到下一条计费线路。
      if (protectPrice) {
        const failureKind = failures.at(-1)?.kind;
        if (failureKind === "invalid" || failureKind === "context_overflow") {
          writeJson(res, 400, { error: { type: "invalid_request_error", code: failureKind,
            message: failureKind === "context_overflow" ? "上下文超出模型限制" : "模型拒绝了请求参数" } });
          return;
        }
        if (failureKind === "aborted") {
          writeJson(res, 502, { error: { type: "aborted", message: "上游请求已取消" } });
          return;
        }
      }
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      reportStreamIssue("forward", error);
      if (isCurrent()) {
        noteRouteFailure(entry.routeKey, "transport");
        releaseLatchesForRoute(entry.routeKey);
      }
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      failures.push({ route: entry.routeKey, kind: "transport", error: safeMessage(error) });
    } finally {
      releaseRoute();
      releaseAbort?.();
      // 中断类（客户端断连 / 等头超时）：延迟 15–30s 归还，对齐上游回收相位。
      // 正常完成、4xx 快速失败、闸门跳过：立即归还。
      // ux-v56：abort 不再等于「被打断」。
      // 宿主读到 [DONE]/finish_reason 那一块就关连接，此时我们还没 res.end()，
      // res 的 'close' 先到、writableEnded 仍为 false，于是 controller 被 abort；
      // 旧判据把每一次**成功**响应都算成中断，槽位延迟 15–30s 才归还
      // （11-29 实测 codearts 100 次幽灵占槽，紧跟在 served 200 之后），
      // maxInflight=2 的 codearts 因此被自己的成功请求锁死。
      // 现在按三件事判：有没有闸门、是否 abort、上游流是否已经跑完。
      const plan = inflightReleasePlan({
        gated: Number.isFinite(entry.route?.maxInflight) && entry.route.maxInflight > 0,
        aborted: controller.signal.aborted === true || headerController?.signal?.aborted === true || progress.idleTimedOut === true,
        streamEnded: progress.streamEnded,
        tailMs: Number.isFinite(entry.route?.inflightTailMs) ? entry.route.inflightTailMs : 0,
      });
      if (plan.action === "delay") {
        const delay = plan.reason === "session-tail"
          ? plan.delayMs
          : 15_000 + Math.floor(Math.random() * 15_000);
        const timer = setTimeout(releaseInflight, delay);
        if (typeof timer.unref === "function") timer.unref();
        logPoolEvent({
          ev: plan.reason === "session-tail" ? "route-inflight-tail" : "route-inflight-ghost",
          model: modelId,
          route: entry.routeKey,
          delay,
        });
      } else {
        if (plan.reason === "stream-complete") {
          logPoolEvent({ ev: "route-inflight-release", model: modelId, route: entry.routeKey, reason: plan.reason });
        }
        releaseInflight();
      }
    }
  }

  logPoolEvent({ ev: "pool-exhausted", model: modelId, failures });
  if ((modelId === FREE_AUTO_MODEL || failures.length > 0) &&
      failures.every(item => ["free-expired", "model_cap"].includes(item.kind))) {
    writeJson(res, 402, { error: { type: "pool_exhausted", message: "模型免费额度已用完或免费资格无法核实，未调用付费路由" } });
    return;
  }
  if (failures.every(item => routeLimitActive(item.route)) && writeLimitResponse(res, modelCooling(modelId, view))) return;
  if (
    failures.length > 0 &&
    failures.every((item) => item.gateReason === "open-window-full" || item.gateReason === "inflight-full" || routeLimitActive(item.route))
  ) {
    const seconds = retrySeconds(modelCooling(modelId, view).cooling, failures);
    res.setHeader("Retry-After", String(seconds));
    writeJson(res, 429, {
      error: {
        message: "该模型的可用路由当前并发或频控窗口已满，请在 " + seconds + " 秒后重试。也可切换其他渠道的模型。",
        type: "rate_limit_error",
        code: "local_window_full",
        retryAfterSeconds: seconds,
        // 混合限流时禁止回显上游错误正文。
        routes: failures.map(({ route, kind, status, gateReason, retryAfterMs }) =>
          ({ route, kind, status, gateReason, retryAfterMs })),
      },
    });
    return;
  }
  if (invalidMessage !== "" && failures.every((item) => item.kind === "invalid")) {
    writeJson(res, 400, { error: { message: invalidMessage, type: "invalid_request_error" }, routes: failures });
    return;
  }
  // 全池都被本机拦截层拒：这不是渠道故障，别再让用户以为十个号一起挂了。
  if (failures.length > 0 && failures.every((item) => item.kind === "gate")) {
    const gate = failures[0].gate ?? "bili_gate";
    writeJson(res, 502, {
      error: {
        message:
          "请求被本机拦截层拒绝（" + gate + "）：请求体超过 billion-context 的 silent-direct 上限" +
          "（默认 8MB，BILI_SILENT_DIRECT_MAX_MB 可调），或它没有把这次转发认成自己的会话，" +
          "于是在本地就返回 422，上游一次都没被打到。池转发已改用直连通道" +
          "（net-rescue.directFetch，不经过 globalThis.fetch）；若仍出现，说明该路由显式声明了" +
          "route.fetch 且那条 fetch 内部走了全局 fetch。",
        type: "pool_gate_blocked",
        gate,
        routes: failures,
      },
    });
    return;
  }
  writeJson(res, 502, {
    error: {
      message:
        "积分池所有路由都失败：" +
        failures.map((item) => item.route + (item.status === undefined ? "" : " " + String(item.status)) +
          (item.kind === "model-access" ? "（无权访问该模型）" : "")).join(", "),
      type: "pool_exhausted",
      routes: failures,
    },
  });
}
