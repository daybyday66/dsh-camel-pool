import { checkinFailureState } from "./errors.js";

export const num = (value) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

// CodeArts 旧版只回 { claim }。顶层有状态时以它为准，并统一做渠道业务码兜底（如 DuMate 410105）。
export function claimPayload(raw, kind) {
  const payload = raw?.state === undefined && raw?.claim && typeof raw.claim === "object" ? raw.claim : raw;
  if (payload && typeof payload === "object" && payload.state === undefined && typeof kind === "string" && kind !== "") {
    const mapped = checkinFailureState(kind, payload.code ?? payload.result?.code);
    if (mapped !== undefined) {
      return {
        ...payload,
        state: mapped,
        ...(payload.message === undefined && typeof payload.result?.message === "string" ? { message: payload.result.message } : {}),
      };
    }
  }
  return payload;
}

/**
 * 签到状态归一化。
 *
 * 统一成 `claimable` / `claimed` / `done` / `manual` / `unsupported` / `unavailable` /
 * `unknown` / `failed` 八态。其中 `unsupported`（渠道明确说不支持，重试无用）与
 * `unavailable`（现在问不到，重试可能就好）**必须分开** —— 前者不该给动作入口。
 * `checkinDoc` 是 GET `<checkinPath>` 的返回，**只有 workbuddy 需要**（它的状态文档
 * 不含签到字段，必须额外探一次）；trae / qoder 的状态文档里已经带了。
 * @param {string} kind
 * @param {object} doc
 * @param {object} [checkinDoc]
 */
export function checkinOf(kind, doc, checkinDoc) {
  /**
   * [dsh-connect 2026-09-24] 自动签到那一趟拿的是 **POST <checkinPath> 的返回**，
   * 与渠道无关（三个渠道的 claim 都回 `{state}`），所以这段统一放在最前面。
   *
   * 为什么必须走 POST：workbuddy 的活动看板在活动未开放时整份都是默认值，
   * 判不出"今天签没签"；而 POST 的 10001（已签）/ `claimed`（刚领到）是可靠的。
   */
  if (checkinDoc?.claim !== undefined) {
    const claim = claimPayload(checkinDoc.claim, kind);
    const state = claim?.state;
    if (state === "claimed") return { state: "claimed", note: "刚刚领取" };
    if (state === "already-claimed" || state === "done") return { state: "done" };
    if (state === "manual-required") return { state: "manual", note: claim?.message };
    if (state === "unsupported") return { state: "unsupported", note: claim?.message };
    if (state === "disabled") return { state: "unavailable", note: claim?.message };
    if (state === "signed-out") return { state: "signed-out" };
    return { state: "failed", note: typeof claim?.message === "string" ? claim.message : "签到返回了未知结果" };
  }
  if (kind === "codearts") {
    // CodeArts 的状态文档直接带 checkin（supported / claimable / claimedToday）；
    // 未登录时必须先判状态，否则主面板签到列会停在 unknown。
    if (doc !== undefined && doc !== null && doc.status === "signed-out") return { state: "signed-out" };
    const ci = doc === undefined || doc === null ? undefined : doc.checkin;
    if (ci === undefined || ci === null) return { state: "unknown" };
    if (ci.supported === false) return { state: "unsupported", note: ci.message };
    if (ci.claimedToday === true || ci.checkedIn === true) return { state: "done" };
    if (ci.claimable === true) return { state: "claimable", note: ci.message };
    return { state: "unknown" };
  }
  if (kind === "doubao" || kind === "dumate" || kind === "xiaohuanxiong" || kind === "lingxi") {
    // 状态文档直接带 checkin（supported / claimable / checkedIn / claimedToday / reward）。
    if (doc !== undefined && doc !== null && doc.status === "signed-out") return { state: "signed-out" };
    const ci = doc === undefined || doc === null ? undefined : doc.checkin;
    if (ci === undefined || ci === null) return { state: "unknown" };
    if (ci.supported === false) return { state: "unsupported", note: ci.message };
    if (ci.claimedToday === true || ci.checkedIn === true) return { state: "done", ...(ci.message ? { note: ci.message } : {}) };
    if (ci.claimable === true) {
      return {
        state: "claimable",
        ...(ci.reward === undefined ? {} : { reward: num(ci.reward) }),
        note: ci.message,
      };
    }
    return { state: "unknown" };
  }
  if (kind === "workbuddy") {
    // workbuddy 的 GET /checkin 回 `{ok:true,data:{active,today_checked_in,…}}`
    // 或 `{ok:false,code,message}`；它读的是**活动看板**，活动未开放时整份都是默认值，
    // 所以 active !== true 时只能给 unknown，不能断言"今天没签"。
    if (checkinDoc == null) return { state: "unknown" };
    if (checkinDoc.ok !== true) {
      return checkinDoc.code === undefined
        ? { state: "unknown" }
        : { state: "failed", note: checkinDoc.message };
    }
    const data = checkinDoc.data ?? {};
    // 企业账号：provider 已经明说不支持，别再渲染成可点的「签到」。
    if (data.unsupported === true) return { state: "unsupported", note: data.message };
    /**
     * 国际版（WorkBuddy AI）**没有签到活动** —— 2026-10-11 实测：它的
     * `daily-checkin` 回 10001「签到活动未开启或已过期」，而国区个人号同期回
     * 「今天已签到，请明天再来」。所以它的看板默认值不是"今天还没签"，而是
     * "这里根本没有这个活动"，不该给动作入口。
     *
     * 判据用状态文档里的 `domain`：国际版是 `*.workbuddy.ai`，与 provider 侧
     * `regionOf` 同一套规则（那边是唯一事实源，这里只是读同一个字段，不重复定义区域表）。
     *
     * 自动签到开着时通常走不到这里（`10001 未开启` 已归一成 unsupported）；这条是
     * 用户关掉自动签到、或自动那一趟失败时的兜底 —— 否则界面会给出一个**可点的『签到』**，
     * 用户点一下才发现什么都没有，正是上面企业号那条注释要避免的"假动作入口"。
     */
    const domain = typeof doc.domain === "string" ? doc.domain.trim().toLowerCase() : "";
    if (domain === "workbuddy.ai" || domain.endsWith(".workbuddy.ai")) {
      return { state: "unsupported", note: "WorkBuddy AI 国际版没有签到活动" };
    }
    // ⚠️ 看板 `active:false` / `today_checked_in:false` 是**默认值**（上游在活动未开放时
    // 整份文档都是默认值，插件自己的注释也警告过不能据此断言"今天没签"）。
    // 实测国区渠道的看板长期 active=false，而 daily-checkin 是活的、
    // 幂等（已签回 code 10001 → already-claimed）。所以这种情况给**可点的签到**，
    // 点了以真实结果为准，而不是给一个死的"未知"。
    if (data.today_checked_in === true) return { state: "done" };
    return {
      state: "claimable",
      ...data.active === true ? {} : { note: "签到看板未开放（默认值）；点『签到』以实际结果为准" },
    };
  }
  if (kind === "trae") {
    const checkin = doc.checkin;
    if (doc.checkinError !== undefined) return { state: "failed", note: String(doc.checkinError).slice(0, 300) };
    if (checkin === undefined || checkin === null) return { state: "unknown" };
    if (checkin.enable === false) return { state: "unsupported", note: "Trae 当前未开放签到" };
    if (checkin.checkedIn === true) return { state: "done" };
    return { state: "claimable", ...checkin.credits === undefined ? {} : { reward: num(checkin.credits) } };
  }
  if (kind === "qoder") {
    const checkin = doc.checkin;
    if (doc.checkinError !== undefined) return { state: "failed", note: String(doc.checkinError).slice(0, 300) };
    if (checkin === undefined || checkin === null) return { state: "unknown" };
    if (checkin.supported === false) return { state: "unsupported", note: checkin.reason };
    // 有可领 → 就给**可点的签到**：领取接口是真的（`POST /sash/api/v1/me/campaigns/<id>/claim`），
    // 见 providers/qoder/index.js 的 createQoderAccountClient 函数头。
    // 这里曾经只能报 `manual`（"去桌面 App 领"），那是基于「OpenAPI 平面没有 claim 端点」的
    // 错误结论 —— 那条路径是活动页拼出来的，静态搜字符串搜不到（2026-09-27 更正）。
    if (checkin.claimable === true) {
      return {
        state: "claimable",
        ...checkin.reward === undefined ? {} : { reward: num(checkin.reward) },
        note: checkin.reason,
      };
    }
    // 只有「今天真已领过」才算 done。showCampaign=true 但 claimable=false、claimedToday=false
    // 只是「活动页开着、今天签到福利未刷新」（Qoder 通常 10:00 才放）；旧逻辑在这里误报 done，
    // 用户以为签到了却不到账（2026-11-21 修正）。
    if (checkin.claimedToday === true) return { state: "done" };
    if (checkin.retryable === true || checkin.showCampaign === true) {
      return {
        state: "unsupported",
        note: checkin.reason ?? "签到窗口尚未开放，将在开放后自动补领",
        ...Number.isFinite(checkin.retryAt) ? { retryAt: checkin.retryAt } : {},
      };
    }
    // [dsh-connect 2026-09-27] 「压根没有活动」：`showCampaign=false` 且 `claimable=false`
    // 且 `campaigns:[]`。必须报 unsupported → 界面显示"不适用"、不给动作入口。
    //
    // ⚠️ 注意这个形状**有两种来源**，必须都能覆盖：
    //   1. 账号确实没有任何进行中的活动（企业号、活动之间的空档）；
    //   2. **请求头 `Cosy-ClientType` 用错**——服务端不报错，只回一份同样形状的空文档。
    //      这正是 2026-09-27「Qoder 签到看着没成功」的根因（当时用的是 5，本端点是门控的，
    //      正确值是 10）。所以看到这一支先怀疑头，别急着下"账号没活动"的结论。
    // 无论如何**不能**报 already-claimed —— 那会被 normalizeClaim 映射成 done，
    // 界面显示"已签到"，用户以为签到成功却看不到积分增加。
    return { state: "unsupported", note: checkin.reason ?? "当前账号没有进行中的签到活动" };
  }
  return { state: "unknown" };
}

/**
 * 将单次领取的业务状态映射为面板结果。传输错误、外层包装和提示截断在入口处理。
 * @param {{id: string, displayName: string}} base
 * @param {{state?: string, campaignUrl?: string, retryAt?: number}} payload
 * @param {string | undefined} note
 */
export function claimResult(base, payload, note) {
  switch (payload.state) {
    case "claimed":
      return { ...base, state: "claimed", ...note === undefined ? {} : { note } };
    case "done":
    case "already-claimed":
      return { ...base, state: "done" };
    case "manual-required":
      return { ...base, state: "manual", ...note === undefined ? {} : { note }, ...typeof payload.campaignUrl === "string" ? { campaignUrl: payload.campaignUrl } : {} };
    case "pending":
    case "retryable":
      return { ...base, state: "unsupported", ...note === undefined ? { note: "签到窗口尚未开放，将在开放后自动补领" } : { note }, ...Number.isFinite(payload.retryAt) ? { retryAt: payload.retryAt } : {} };
    case "unsupported":
      return { ...base, state: "unsupported", ...note === undefined ? {} : { note } };
    case "disabled":
      return { ...base, state: "unavailable", ...note === undefined ? {} : { note } };
    case "signed-out":
      return { ...base, state: "signed-out" };
    default:
      return { ...base, state: "failed", ...note === undefined ? { note: `未知返回 ${JSON.stringify(payload.state)}` } : { note } };
  }
}
