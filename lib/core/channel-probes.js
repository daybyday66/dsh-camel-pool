import { briefMessage } from "../shared/http.js";
import { authTargets, registryChannels, slotConfigured } from "../drivers/channel-slots.js";
import { channelCapabilities, creditsOf, isLocalChannel, normalizeChannel } from "../drivers/channel-status.js";
import { num, checkinOf } from "../drivers/checkin-status.js";
import { hasCustomCheckin, hasCustomCreditsProbe, isCurrentCustomProbe, probeCustomCheckin, probeCustomCredits } from "../drivers/custom-credits.js";
import { autoClaim, dayKeyOf, noteClaimOutcome, readRetryDoc, retrySnapshot } from "./checkin.js";
import { loopbackBaseStrict, readProbe, sessionKey } from "./loopback.js";

/**
 * 自定义路由的状态行 —— **本地合成**。
 *
 * 为什么不在 provider 侧给它开一个 /plugins/dsh-connect/custom/<id>/status：
 * 那需要新增 web 路由，而 DSH 里新注册的路由要重启才生效（README 已有说明），
 * 恰恰是「别人下载插件、在面板里加一条线路」这个场景最不能接受的代价。
 * 而这里要回答的问题本来就只有三个，全部在本地就能答：
 *   ① 密钥配了没（看 `connect-auth/<id>.key` 在不在）；
 *   ② 这条线路声明了哪些模型（注册表里的 models）；
 *   ③ 上游地址是什么（注册表里的 baseUrl + apiPath，展示给用户核对）。
 * 真实的连通性由第一次转发去验证 —— 那才是唯一有意义的证据。
 *
 * ## 唯一的例外：声明了余额探针的线路
 *
 * 注册表条目带 `creditsProbe`（目前只有讯飞 AStudio 的 `astron`）时，这里会
 * **额外问一次余额** —— 但问的不是这条线路自己的 baseUrl（那是本机垫片，根本不
 * 认识 /points），而是**厂商账户接口**，由 `providers/pool/custom-credits.js` 的
 * 探针负责（同一份实现，积分池那边也走它，两边数字必然一致）。
 *
 * 没有声明探针的条目一个字节都不发出去：面板刷新一次会扇出十几条渠道，
 * 谁都不想因为加了一条中转站就把整页刷成一堆红色。
 */
async function probeCustomChannel(channel, options = {}) {
  const configured = options.configured ?? slotConfigured(channel.id, options.authTargets);
  const models = Array.isArray(channel.models) ? channel.models : [];
  /**
   * 余额只在"配好了 + 声明了探针"时才问。
   *
   * 没配密钥时上游必然拒，问也是白问；探针会重读客户端登录态，
   * 所以这里不缓存它的结果（探针自己带 15 秒缓存，够挡重复点击）。
   */
  const balance = configured && hasCustomCreditsProbe(channel)
    ? await probeCustomCredits(channel)
    : undefined;
  let checkin;
  if (configured && hasCustomCheckin(channel) && isCurrentCustomProbe(channel)) {
    const disabled = options.disabledChannels instanceof Set ? options.disabledChannels : undefined;
    const isDisabled = disabled ? disabled.has(channel.id) : channel.disabled === true;
    if (options.autoCheckin === true && !isDisabled) {
      const retryDoc = options.retrySnapshot?.() ?? readRetryDoc();
      const todayEntry = retryDoc.days?.[dayKeyOf()]?.[channel.id];
      let claimRes;
      if (todayEntry?.state === "done") {
        claimRes = { state: "already-claimed", at: todayEntry.at };
      } else if (todayEntry?.state === "unsupported") {
        claimRes = { state: "unsupported", at: todayEntry.at };
      } else {
        claimRes = await autoClaim(channel, options);
      }
      checkin = checkinOf("custom", { status: "signed-in" }, { claim: claimRes });
    } else {
      const probe = await probeCustomCheckin(channel);
      if (probe && typeof probe === "object") {
        checkin = {
          state: probe.state,
          ...(probe.reward === undefined ? {} : { reward: num(probe.reward) }),
          ...(probe.message ? { note: probe.message } : {}),
        };
      }
    }
  }
  if (!isCurrentCustomProbe(channel)) {
    return normalizeChannel(channel, undefined, undefined, new Error("自定义路由已变更，请刷新后重试"));
  }
  /**
   * 余额**在这里就归一化**，不把探针的原始文档直接交给前端。
   *
   * `probeCustomChannel` 是 `probeChannel` 的提前返回分支，**不走** `normalizeChannel`，
   * 所以 `creditsOf("custom", …)` 得自己调一次 —— 否则前端拿到的只有
   * `{remaining,total,accounts,expiry}`，而它读的是 `credits.label/progress/creditExpiry`，
   * 那一行仍然只会显示「—」（2026-12-24 真机发现：池侧已是 1308，面板却没数字）。
   *
   * `creditsUnknown` 的情形（登录态读不到、上游拒答）不塞 credits，只塞
   * creditsError：`credits: { accounts: [] }` 会让面板以为"读到了，就是 0 分"。
   */
  let credits;
  let creditsError;
  if (balance !== undefined) {
    if (balance.creditsUnknown === true || balance.status === "signed-out") {
      creditsError = typeof balance.error === "string" && balance.error !== "" ? balance.error.slice(0, 300) : "余额查询失败";
    } else {
      try {
        credits = creditsOf("custom", balance, channel.id);
      } catch (error) {
        creditsError = briefMessage(error);
      }
    }
  }
  return {
    id: channel.id,
    provider: channel.provider,
    displayName: channel.displayName,
    kind: channel.kind,
    credentialHint: channel.credentialHint,
    // 密钥文件在 = 配好了。这里不探上游连通性：面板刷新一次就发 N 个外网请求，
    // 既慢又会把没配好的线路刷成一堆红色。
    state: configured ? "signed-in" : "signed-out",
    ...configured ? {} : { error: "尚未写入 API Key" },
    account: configured ? `自定义 · ${hostOf(channel.baseUrl)}` : undefined,
    ...credits === undefined ? {} : { credits },
    ...creditsError === undefined ? {} : { creditsError },
    ...checkin === undefined ? {} : { checkin },
    modelCount: models.length,
    // normalizeChannel 的 models 形状（{id,name}），面板据此画模型清单/禁用项。
    models: models.map((id) => ({ id, name: id })),
  };
}

/** 从 URL 里抠出 host 给状态行用（抠不出就原样回，绝不抛）。 */
function hostOf(baseUrl) {
  if (typeof baseUrl !== "string" || baseUrl === "") return "未配置地址";
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

/** 扇出一条渠道：拉状态（workbuddy 还要额外探一次签到看板）。 */
export async function probeChannel(channel, options = {}) {
  const base = options.base ?? loopbackBaseStrict();
  const headers = options.headers;
  // custom 没有回环端点：必须在 fetchRoute 之前返回，否则会请求 statusPath="" → 打到自己。
  if (isLocalChannel(channel)) {
    return probeCustomChannel(channel, options);
  }
  const adapter = channelCapabilities(channel.kind);
  let raw;
  try {
    raw = await readProbe(channel.statusPath, { ...options, base, cache: !adapter.liveCheckin && options.cache });
  } catch (error) {
    return normalizeChannel(channel, undefined, undefined, error);
  }
  let checkinDoc;
  const signedIn = raw !== undefined && raw.status === "signed-in";
  const disabled = options.disabledChannels instanceof Set ? options.disabledChannels : undefined;
  const isDisabled = disabled ? disabled.has(channel.id) : channel.disabled === true;
  if (options.autoCheckin === true && adapter.autoClaim === true && signedIn && !isDisabled) {
    const retryDoc = options.retrySnapshot?.() ?? readRetryDoc();
    const todayEntry = retryDoc.days?.[dayKeyOf()]?.[channel.id];
    if (raw.checkin?.checkedIn === true && adapter.trustCheckedIn) {
      checkinDoc = { claim: { state: "already-claimed" } };
      if (todayEntry?.state !== "done") noteClaimOutcome(channel, checkinDoc.claim);
    } else if (adapter.liveCheckin && raw.checkin?.claimable !== true) {
      // 登录账号可在客户端切换。路由账本没有身份信息，实时结果不明时不能沿用旧号的 done。
      checkinDoc = undefined;
    } else if (adapter.verification && raw.checkin?.claimable === true) {
      // 状态里已有实时结果。后台不准备验证，也不重复探测。
      checkinDoc = undefined; // 保留 claimable，渠道列表可直接点击领取。
    } else if (!adapter.liveCheckin && !adapter.accountReceipt && todayEntry?.state === "done") {
      checkinDoc = { claim: { state: "already-claimed", at: todayEntry.at } };
    } else if (todayEntry?.state === "unsupported") {
      checkinDoc = { claim: { state: "unsupported", at: todayEntry.at } };
    } else if (todayEntry?.state === "exhausted") {
      // 当日重试次数已达上限，保留实时状态，不再重复发起自动领取。
      checkinDoc = undefined;
    } else {
      // 自动签到：POST 领取（幂等）。这一趟同时把"今天签没签"带回来。
      try {
        checkinDoc = { claim: await autoClaim(channel, { base, headers }) };
        if ((adapter.liveCheckin || adapter.accountReceipt) && checkinDoc.claim?.state === "claimed") {
          // 首屏探针先于领取。仅刷新这一条的到账余额，不让其他渠道重复探测。
          const latest = await readProbe(channel.statusPath, { base, headers }).catch(() => null);
          if (latest?.checkin?.checkedIn === true && latest.credits) raw = latest;
        }
      } catch (error) {
        checkinDoc = { claim: { state: "failed", message: briefMessage(error) } };
      }
    }
  } else if (adapter.probeCheckin === true && signedIn) {
    try {
      checkinDoc = await readProbe(channel.checkinPath, { ...options, base });
    } catch {
      /* 签到看板拿不到不影响这一行；checkin 会退化成 unknown */
    }
  }
  return normalizeChannel(channel, raw, checkinDoc);
}

/** 扇出所有渠道（并发，互不影响）。 */
export async function probeAll(channels = registryChannels(), options = {}) {
  const base = options.base ?? loopbackBaseStrict();
  const shared = {
    ...options, base, session: sessionKey(base, options.headers),
    authTargets: options.authTargets ?? (options.configured ? undefined : authTargets(channels)),
    retrySnapshot: retrySnapshot(),
  };
  return Promise.all(channels.map(channel => probeChannel(channel, shared)
    .catch(error => normalizeChannel(channel, undefined, undefined, error))));
}
