import { noteContentRefusal, noteModelAccessDenied, noteRouteFailure, parseRetryAfterMs, retryAfterFromText } from "./circuit-breaker.js";
import { releaseLatchesForRoute } from "./route-latches.js";
import { readFailurePrefix } from "./stream-reader.js";
import {
  localGateRefusal,
  looksLikeAuthFailure,
  looksLikeQuota,
  looksLikeUpstreamRejection,
  refusalScope,
  structuredFailureKind,
} from "../drivers/errors.js";
import { logPoolEvent } from "../state/route-log.js";

/** Record one failed candidate. Return the original validation detail only for HTTP 400. */
export async function handleResponseError(context) {
  const { upstream, controller, reportStreamIssue, entry, candidate, modelId, failures, isCurrent } = context;
  let text = "";
  try {
    text = await readFailurePrefix(upstream.body, controller.signal, reportStreamIssue);
  } catch {
    text = "";
  }
  if (controller.signal.aborted) return;
  // 错误体可能在换代后才读完。保留本轮错误分类，只有当前实例可以更新池状态。
  const current = isCurrent();
  // ⓪ 本机拦截层拒：请求没出网，既不是掉登录也不是额度，更不该熔断。
  //    单独记 kind=gate，全部路由都这样时回一条能指人的 502（见下方汇总）。
  const declared = structuredFailureKind(upstream.status, text);
  const gate = localGateRefusal(upstream.status, text) ?? (declared === "local_gate" ? "local_gate" : null);
  if (gate !== null) {
    failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind: "gate", gate });
    logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: "gate", gate, error: text.slice(0, 200) });
    return;
  }
  // 非 2xx 分类，别再一刀切成「不可重试」把整个模型打死。
  // 判定顺序：① 适配层声明的结构化 kind → ② 正文正则兜底。：
  // ① 账号层失效（被封号 / 掉登录 / 无权限）：渠道 shim 常把上游 403 包成 HTTP 400，
  //    正文里留着 "request illegal" / "http 403"。换一条路由就能活，记 10 分钟长冷却
  //    后立刻切下一条 —— 绝不整轮打死。
  // ux-v14（P2-5）：适配层在错误体里声明了 kind 就照办，没声明才跑文本正则。
  const fromStructured = declared !== null;
  /*
   * ux-v60：上游明说了「等 N 秒再来」就照办。
   *
   * 两个来源取较大值：响应头 Retry-After（渠道 shim 会透传）与正文里的
   * retryAfterSeconds / Retry-After / waitTime（Qoder 的排期藏在 SSE 信封里，
   * 只读头是拿不到的）。没有排期时是 0，noteRouteFailure 会退回该种类的默认 TTL。
   */
  const retryAfterHeader = parseRetryAfterMs(upstream.headers.get("retry-after"));
  const retryAfterBody = retryAfterFromText(text);
  const retryAfterMs = Math.max(retryAfterHeader, retryAfterBody);
  // A model-specific cap is tracked by the provider, never by the route breaker.
  if (declared === "content_filter" || declared === "aborted" || declared === "model_cap") {
    if (current && declared === "content_filter") noteContentRefusal(entry.routeKey, candidate.id);
    failures.push({ route: entry.routeKey, status: upstream.status, kind: declared });
    logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, kind: declared });
    return;
  }
  const scope = declared === "model_access_denied" ? "model-access"
    : refusalScope(entry.route.kind, upstream.status, text);
  if (scope === "model-access") {
    if (current) noteModelAccessDenied(entry.routeKey, candidate.id);
    failures.push({ route: entry.routeKey, status: upstream.status, kind: scope, error: "无权访问该模型" });
    logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: scope });
    return;
  }
  if (declared === "auth" || (!fromStructured && looksLikeAuthFailure(upstream.status, text))) {
    failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind: "auth" });
    if (current) {
      noteRouteFailure(entry.routeKey, "auth");
      releaseLatchesForRoute(entry.routeKey);
    }
    logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: "auth", source: fromStructured ? "structured" : "text", error: text.slice(0, 200) });
    return;
  }
  // ② 确定性的「请求体非法」400（如 Gemini 不认的字段、各家 INVALID_ARGUMENT）：
  //    不再一票否决整轮 —— 有的渠道会忽略那个字段直接成功，先记下来继续试；
  //    只有全池都判非法时才把 400 回给宿主。不设熔断：这不是路由的错，熔断只会
  //    让下一条模型请求也无端绕开它。
  if (declared === "invalid" || declared === "context_overflow" || (!fromStructured && upstream.status === 400 && /INVALID_ARGUMENT|Unknown name|Cannot find field|invalid_request_error/iu.test(text))) {
    const invalidMessage = text.slice(0, 2000);
    failures.push({ route: entry.routeKey, status: 400, error: text.slice(0, 300), kind: "invalid" });
    logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: 400, kind: "invalid", error: text.slice(0, 200) });
    return invalidMessage;
  }
  // ③ 「上游拒绝窗口」（地域 400 / entity-not-found 404 / 无容量 503）：
  //    不进 auth（不是掉登录），也不清 latch、不记 60s；只记 15s upstream，
  //    下一请求立刻探测，窗口翻转即自愈。
  if (scope !== "rate-limit" && (declared === "upstream" || (!fromStructured && looksLikeUpstreamRejection(upstream.status, text)))) {
    failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind: "upstream" });
    if (current) noteRouteFailure(entry.routeKey, "upstream", retryAfterMs);
    logPoolEvent({ ev: "route-fail", model: modelId, route: entry.routeKey, status: upstream.status, kind: "upstream", error: text.slice(0, 200) });
    return;
  }
  const limited = scope && (!declared || declared === "quota" || declared === "upstream");
  const kind = limited ? "quota" : declared ?? (upstream.status === 402 || upstream.status === 429 || looksLikeQuota(text) ? "quota" : "transport");
  failures.push({ route: entry.routeKey, status: upstream.status, error: text.slice(0, 300), kind });
  if (current) {
    if (limited) noteRouteFailure(entry.routeKey, scope, retryAfterMs);
    else noteRouteFailure(entry.routeKey, kind, retryAfterMs);
    // 需求 5：额度耗尽后立刻清掉粘性 latch，下一次请求自然落到下一顺序路由。
    if (kind === "quota") releaseLatchesForRoute(entry.routeKey);
  }
  logPoolEvent({
    ev: "route-fail",
    model: modelId,
    route: entry.routeKey,
    status: upstream.status,
    kind,
    error: text.slice(0, 200),
  });
}
