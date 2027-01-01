import { briefMessage } from "../shared/http.js";
import { creditIso, resolveCreditExpiry } from "../shared/credit-expiry.js";
import { policyCreditExpiry } from "../shared/credit-expiry-policy.js";
import { registryExpiry } from "../shared/expiry-registry.js";
import { num, checkinOf, claimPayload, claimResult } from "./checkin-status.js";

/**
 * 模型倍率（展示用字符串）。
 *
 * 三个渠道的形态不一样，这里统一成显示字符串：
 *   workbuddy 在 `model.credits`，是字符串（形如 "x0.79"）
 *   qoder     在 `model.rate`，是字符串（形如 "0.5×"）
 *   trae      在 `model.rate`，是**数字**（0.78）—— 来自 `consumption_rate.data.rate`
 *
 * ⚠️ 早先只认字符串，于是 trae 的 `0.78`（number）被当成"没有倍率"直接丢掉。
 * 这里把数字补上格式化成 `x0.78`，与 workbuddy 的写法保持一致。
 */
function modelRate(model) {
  if (typeof model?.rate === "string" && model.rate !== "") return model.rate;
  if (typeof model?.rate === "number" && Number.isFinite(model.rate)) return `x${model.rate}`;
  if (typeof model?.credits === "string" && model.credits !== "") return model.credits;
  return undefined;
}

/** 展示用数字：整数不带小数，最多两位，带千分位。 */
const numberFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
function formatNumber(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return numberFormat.format(value);
}

/**
 * 账号脱敏：只做"别在截图里裸奔"这一层。
 *
 * 星号固定 3 颗，**不随长度变化** —— 否则打码本身就泄露了账号长度。
 * 短串（≤8）原样返回：那种长度掩掉之后就认不出是哪个账号了，反而有害。
 */
export function maskAccount(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return undefined;
  const at = text.indexOf("@");
  if (at > 0) return `${text.slice(0, Math.min(2, at))}***${text.slice(at)}`;
  if (text.length <= 8) return text;
  return `${text.slice(0, 4)}***${text.slice(-4)}`;
}

//#endregion

//#region 归一化

/**
 * 额度归一化。
 *
 * 三个渠道的额度文档形状完全不同，这里各自收敛成
 * `{ value, label, resetAt?, progress? }`，**展示文案在宿主侧拼好**，客户端不做业务判断。
 */
// 渠道页与池内核使用相同的有效分包、登记和政策优先级。
function policyCreditExpiryFields(kind, doc, key) {
  const now = Date.now();
  const expiry = resolveCreditExpiry(doc.credits ?? doc.quota, doc.voucher,
    registryExpiry(key), policyCreditExpiry({ kind }, doc, now), now);
  if (!expiry.expiryMs) return {};
  return {
    creditExpiry: new Date(expiry.expiryMs).toISOString(),
    creditExpiryEstimated: !!expiry.expiryEstimated,
    creditExpirySource: expiry.expirySource,
    creditExpiryPolicy: expiry.expiryPolicy,
    creditExpiryUrls: expiry.expiryUrls,
  };
}

export function creditsOf(kind, doc, key) {
  const expiry = policyCreditExpiryFields(kind, doc, key);
  if (kind === "workbuddy") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts.filter(item => item && typeof item === "object") : [];
    /**
     * 个人版与企业版**共用一套算法**：把各包的 size / remain 分别求和。
     *
     * 企业版只有一条 `enterprise` 包（周期总额），求和就是它自己；
     * 个人版是**一长串裂变包** —— 实测 40 个（1 个在消耗 + 39 个满额赠送包），
     * 求和得到的是"总池子"。早先这里只认 `accounts.length === 1`，于是个人版
     * **完全没有进度条**；而其实每个包都带 size（实测 40/40），总量是算得出来的。
     *
     * 这个条反映的是**总池子**的消耗比例（个人版实测 4394/4795 ≈ 92%），
     * 而不是某一个包 —— 后者放在 40 个包的场景里会被误读成"总额度只有 500"。
     */
    const sumSize = accounts.reduce((acc, account) => acc + (num(account.size) ?? 0), 0);
    const sumRemain = accounts.reduce((acc, account) => acc + (num(account.remain) ?? 0), 0);
    const pooled = accounts.length > 0 && sumSize > 0;
    return {
      value: total,
      label:
        total === undefined
          ? undefined
          : pooled
            ? `${formatNumber(total)} / ${formatNumber(sumSize)}`
            : formatNumber(total),
      resetAt: typeof credits.cycleResetTime === "string" ? credits.cycleResetTime : undefined,
      ...expiry,
      ...pooled && sumRemain > 0 ? { progress: Math.min(1, sumRemain / sumSize) } : {},
      // 包数：个人版动辄几十个包，值得让界面点明"这个数字是几十个包加起来的"。
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  if (kind === "trae") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remain);
    const total = num(credits.total);
    return {
      value: remain,
      label:
        remain === undefined
          ? undefined
          : total === undefined
            ? formatNumber(remain)
            : `${formatNumber(remain)} / ${formatNumber(total)}`,
      ...expiry,
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: remain / total } : {},
    };
  }
  if (kind === "qoder") {
    const quota = doc.quota;
    if (quota === undefined || quota === null) return undefined;
    if (quota.unlimited === true) return { label: "不限量", ...expiry };
    if (quota.enterprise === true) return { label: "按组织计量", ...expiry };
    const remaining = num(quota.remaining);
    const total = num(quota.total);
    const used = num(quota.used);
    if (remaining !== undefined) {
      return {
        value: remaining,
        label: total === undefined ? formatNumber(remaining) : `${formatNumber(remaining)} / ${formatNumber(total)}`,
        ...expiry,
        ...total !== undefined && total > 0 ? { progress: remaining / total } : {},
      };
    }
    if (used !== undefined) return { value: undefined, label: `已用 ${formatNumber(used)}`, ...expiry };
    return undefined;
  }
  if (kind === "codearts") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remain);
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts.filter(item => item && typeof item === "object") : [];
    return {
      value: remain,
      label: remain === undefined ? undefined : total === undefined ? formatNumber(remain) : `${formatNumber(remain)} / ${formatNumber(total)}`,
      resetAt: creditIso(credits.endTime),
      ...expiry,
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: remain / total } : {},
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  if (kind === "doubao" || kind === "dumate" || kind === "xiaohuanxiong" || kind === "lingxi") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remain) ?? num(credits.remaining);
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts.filter(item => item && typeof item === "object") : [];
    return {
      value: remain,
      label:
        remain === undefined
          ? undefined
          : total === undefined
            ? formatNumber(remain)
            : `${formatNumber(remain)} / ${formatNumber(total)}`,
      resetAt: creditIso(credits.endTime),
      ...expiry,
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: Math.min(1, remain / total) } : {},
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  /**
   * [custom 2026-12-24] 自定义路由的余额。
   *
   * 绝大多数 custom 条目**没有** credits 字段（中转站没有余额接口），此时返回
   * undefined，面板那一行与改动前逐字一致 —— 只有注册表声明了 `creditsProbe`
   * 的线路（目前是讯飞 AStudio）才会带 credits 进来。
   *
   * 形状照 doubao/lingxi 那支：探针统一产出 `{remaining, total, accounts, expiry}`。
   */
  if (kind === "custom") {
    const credits = doc.credits;
    if (credits === undefined || credits === null) return undefined;
    const remain = num(credits.remaining) ?? num(credits.remain);
    const total = num(credits.total);
    const accounts = Array.isArray(credits.accounts) ? credits.accounts.filter(item => item && typeof item === "object") : [];
    return {
      value: remain,
      label:
        remain === undefined
          ? undefined
          : total === undefined
            ? formatNumber(remain)
            : `${formatNumber(remain)} / ${formatNumber(total)}`,
      resetAt: creditIso(credits.expiry ?? credits.endTime),
      ...expiry,
      ...remain !== undefined && total !== undefined && total > 0 ? { progress: Math.min(1, remain / total) } : {},
      ...accounts.length > 1 ? { packages: accounts.length } : {},
    };
  }
  return undefined;
}

/** 各 kind 的适配器：要不要额外探签到、怎么归一化。 */
const KIND_ADAPTERS = {
  // probeCheckin：状态文档里没有签到信息、需要额外探一次（只有 workbuddy 这样）
  // autoClaim   ：能被"自动签到"直接领取。
  //                qoder **可以**：`POST /sash/api/v1/me/campaigns/<id>/claim` 是真实存在的
  //                领取接口（2026-09-27 更正；早先以为领取只能在桌面 App 里做，
  //                那条结论来自"静态搜不到 claim 路径"，而该路径是活动页拼出来的）。
  workbuddy: {
    // 回执按账号保存在驱动里，换号后不能把同一槽位的旧账本当作新号已签。
    accountReceipt: true, trustCheckedIn: true, probeCheckin: true, autoClaim: true, creditsOf, checkinOf,
    mounted: { key: id => "workbuddy:" + id, claim: (route, active) => route.claimCheckin(active) },
  },
  trae: { retry: "interval", probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  qoder: { retry: "window", probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  // CodeArts 的每日签到走 POST /plugins/dsh-connect/codearts/checkin（幂等），状态文档里不需要额外探一次。
  codearts: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  /**
   * [custom 2026-11-21] 自定义路由：没有回环端点、没有签到、没有积分。
   *
   * 必须显式登记，否则下面 probeChannel 的 `KIND_ADAPTERS[kind] ?? KIND_ADAPTERS.workbuddy` 会
   * 让它借到 workbuddy 的适配器，然后去 POST 一个根本不存在的 checkinPath —— 结果是
   * 每次刷新面板都多一条无意义的失败请求。两个开关都关死，状态行由我们自己合成。
   */
  custom: { local: true, probeCheckin: false, autoClaim: false, creditsOf, checkinOf },
  // [doubao 2026-12] 豆包工作：有回环状态端点（/plugins/dsh-connect/doubao/status）
  // 与每日签到端点（/plugins/dsh-connect/doubao/checkin），状态文档直接带 checkin 字段，无需额外探一次。
  doubao: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
  dumate: {
    confirm: true, trustCheckedIn: true, liveCheckin: true, probeCheckin: false, autoClaim: true, creditsOf, checkinOf,
    mounted: { key: id => id, claim: route => route.claimCheckin() },
  },
  xiaohuanxiong: {
    // 后台仅通过已挂载驱动核对当天状态。领取和安全验证只在用户主动发起时进行。
    verification: true, trustCheckedIn: true, liveCheckin: true, probeCheckin: false, autoClaim: true, creditsOf, checkinOf,
    mounted: {
      reconciliation: true, key: id => id,
      async claim(route, active) {
        const { state, reward } = await route.claimCheckin(active);
        // 只接受查询已有回执的结果，不能把异常返回解释为一次新的领取。
        if (state === "manual-required" && Number.isFinite(reward) && reward > 0) return { state, reward };
        return { state: ["already-claimed", "manual-required", "unsupported", "signed-out", "unavailable"].includes(state) ? state : "failed" };
      },
    },
  },
  // [lingxi 2026-12] WPS 灵犀：app-server 桥接，余额读 /api/public/v1/credits/balance，
  // 每日签到走 /api/public/v1/tasks/daily_check_in/claim（支持自动签到）。
  lingxi: { probeCheckin: false, autoClaim: true, creditsOf, checkinOf },
};

/**
 * 把一条渠道的原始响应收敛成统一行。
 *
 * 契约：**永不抛**。任何解析失败都降级成 `state:"error"` 的一行，
 * 这样弹窗里能看到"这一条怎么了"，而不是整份文档 500。
 */
export function normalizeChannel(channel, raw, checkinDoc, transportError) {
  const base = {
    id: channel.id,
    provider: channel.provider,
    displayName: channel.displayName,
    kind: channel.kind,
    credentialHint: channel.credentialHint,
  };
  if (raw === undefined) {
    return {
      ...base,
      state: "unavailable",
      error: transportError === undefined ? "插件未响应（未安装或未启动）" : briefMessage(transportError),
    };
  }
  if (typeof raw !== "object" || raw === null) return { ...base, state: "error", error: "状态文档不是对象" };
  if (raw.status === "unavailable") {
    return { ...base, state: "unavailable", error: typeof raw.error === "string" ? raw.error.slice(0, 300) : "暂时无法连接" };
  }
  if (raw.status === "signed-out") {
    const reason = raw.reason ?? raw.error;
    return { ...base, state: "signed-out", error: typeof reason === "string" ? reason.slice(0, 300) : undefined };
  }
  if (raw.status !== "signed-in") return { ...base, state: "error", error: `未知状态 ${JSON.stringify(raw.status)}` };

  const adapter = channelCapabilities(channel.kind);
  const account =
    channel.kind === "workbuddy"
      ? raw.nickname
      : typeof raw.account === "string" && raw.account !== ""
        ? raw.account
        : raw.email;

  let credits;
  let creditsError;
  try {
    credits = adapter.creditsOf(channel.kind, raw, channel.id);
  } catch (error) {
    creditsError = briefMessage(error);
  }

  let checkin;
  try {
    checkin = adapter.checkinOf(channel.kind, raw, checkinDoc);
  } catch (error) {
    checkin = { state: "unknown", note: briefMessage(error) };
  }

  return {
    ...base,
    state: "signed-in",
    account: maskAccount(account),
    /**
     * Trae 渠道把「现在接的是哪个产品」透出（`cn` = Trae CN IDE，现役；
     * `solo` = 并入前导出的那份 TRAE SOLO CN 旧快照）。
     *
     * 为什么不能让面板自己拼进 `displayName`：那个字段是用户在认证页「改名」写的，
     * 覆盖它等于吃掉用户的命名。所以单列一个标签，由界面画成名字旁边的小 chip。
     * 两条接法共用 `connect-auth/trae.json` 这一份凭据（最后一次导出者赢），
     * 界面上没有这个标签就完全看不出当前用的是哪一份 —— 出问题时无从下手。
     */
    ...typeof raw.productLabel === "string" && raw.productLabel !== ""
      ? { product: raw.product, productLabel: raw.productLabel, packageType: raw.packageType }
      : {},
    /**
     * Trae 的**账号 userId**，原样透出去。
     *
     * 认证页与池浮层都靠它区分「trae」与「trae2」是不是同一个号：两个槽被
     * adopt 成同号时 `account` 都是「特依安」，只有 userId 能作为**同一性**判据。
     * 前端登录时也把它当 `expectUserId` 回传，让 login.js 的账号守卫生效 ——
     * 没有这一关时，浏览器记着上一个号，用户点回原号就会静默覆盖另一个槽
     * （2026-11-22 的事故）。
     */
    ...typeof raw.userId === "string" && raw.userId !== "" ? { userId: raw.userId } : {},
    modelCount: Array.isArray(raw.models) ? raw.models.length : num(raw.modelCount),
    /**
     * 「取上游声明的最大上下文窗口」这个偏好，**透到面板每一行**。
     *
     * 上游对同一个模型会声明多档窗口（实测国际版的 `deepseek-v4.1-flash` 是
     * `300000` / `1000000` 两档），而适配器只广告一档。后端只对
     * 「国际版槽位 + 设置可写」下发这个字段（见 providers/workbuddy/index.js 的
     * `maximumContextWindowField`），所以它的**存在与否**就是"这一行该不该显示
     * 那个开关"的完整答案，值就是"现在开着还是关着"。
     *
     * 为什么要透到面板行：它以前只藏在 workbuddy 设置卡片的 Context 页里，
     * 而面板才是用户管渠道的地方 —— 不搜就找不到。
     *
     * ⚠️ 这是**全局**偏好（settings 里只有一个键），不是每个槽位一份：
     * 在 workbuddy4 上点，workbuddy5 也跟着变。所以 tooltip 里写明了这点。
     */
    ...typeof raw.useMaximumContextWindow === "boolean" ? { maximumContextWindow: raw.useMaximumContextWindow } : {},
    // 面板要按渠道列模型做"禁用"配置；上限 200 条，避免把超大目录塞进浏览器。
    ...Array.isArray(raw.models)
      ? {
          models: raw.models
            .slice(0, 200)
            .map((m) => ({
              id: String(m?.id ?? ""),
              name: String(m?.name ?? m?.id ?? ""),
              ...modelRate(m) === undefined ? {} : { rate: modelRate(m) },
            }))
            .filter((m) => m.id !== ""),
        }
      : {},
    credits,
    ...raw.creditsError === undefined && raw.quotaError === undefined ? {} : { creditsError: String(raw.creditsError ?? raw.quotaError).slice(0, 300) },
    ...creditsError === undefined ? {} : { creditsError },
    checkin,
  };
}

/**
 * 签到结果的归一化。
 *
 * 将渠道签到结果映射为一键签到的统一状态，保留失败原因和手动领取提示。
 *
 * `unsupported` 与 `unavailable` 是**两件事**，别合：
 *   - `unsupported` = 渠道**明确**说了不支持（企业版账号、活动未开放）→ 界面显示"不适用"，
 *     不给动作入口，重试也没用；
 *   - `unavailable` = **现在问不到**（插件没装 / 没登录）→ 界面显示"未响应"，重试可能就好了。
 * 早先把两者都压成 `unavailable`，结果企业版账号会显示成一个可点的「签到」按钮。
 */
export function normalizeClaim(channel, rawPayload, transportError) {
  if (transportError !== undefined) {
    return { id: channel.id, displayName: channel.displayName, state: "failed", note: briefMessage(transportError) };
  }
  const base = { id: channel.id, displayName: channel.displayName };
  if (rawPayload === undefined || rawPayload === null || typeof rawPayload !== "object") return { ...base, state: "failed", note: "签到接口没有返回可解析的 JSON" };
  const payload = claimPayload(rawPayload, channel.kind);
  // note 优先取插件自己的 `note`（ux-v46：trae 的「未校验到账」只在 note 里，旧代码只认 message 会把它丢掉），
  // 再退回上游的 `message`；两者都是给人看的一句话，统一截断 300 字。
  const noteSource = typeof payload.note === "string" && payload.note !== "" ? payload.note : payload.message;
  const note = typeof noteSource === "string" && noteSource !== "" ? noteSource.slice(0, 300) : undefined;
  const result = claimResult(base, payload, note);
  if (channel.kind === "dumate" && result.state === "manual" && payload.canOpenDesktop === true) {
    result.canOpenDesktop = true;
  }
  if (channel.kind === "xiaohuanxiong" && result.state === "manual" && typeof payload.challengeId === "string") {
    result.challengeId = payload.challengeId;
  }
  return result;
}

/** 与已有协议兼容的能力表，供路由和自动补签共用。 */
export function channelCapabilities(kind) {
  return KIND_ADAPTERS[kind] ?? KIND_ADAPTERS.workbuddy;
}
// 未知类型的显示兼容规则不能赋予该渠道后台领取能力。
export function mountedCheckin(kind) {
  return KIND_ADAPTERS[kind]?.mounted;
}
export function isLocalChannel(channel) {
  return channel.localOnly === true || channelCapabilities(channel.kind).local === true;
}
