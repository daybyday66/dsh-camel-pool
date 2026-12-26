// 统一处理第三方返回的秒、毫秒、日期和 ISO 时间。无时区的积分日期按上海自然日结算。
export function creditTime(value) {
  const text = typeof value === "string" ? value.trim() : "";
  let ms;
  if (typeof value === "number" || /^\d+(?:\.\d+)?$/.test(text)) {
    const n = Number(value);
    ms = n < 1e12 ? n * 1000 : n;
  } else {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](.*))?$/.exec(text);
    if (!match) return undefined;
    const day = text.slice(0, 10);
    const start = Date.parse(day + "T00:00:00Z");
    if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== day) return undefined;
    const time = match[4] ?? "23:59:59.999";
    ms = Date.parse(day + "T" + time + (/(?:Z|[+-]\d\d:?\d\d)$/i.test(time) ? "" : "+08:00"));
  }
  return ms > 0 && ms < 253402271999999 ? Math.trunc(ms) : undefined;
}

export function creditIso(value) {
  const ms = creditTime(value);
  return ms === undefined ? undefined : new Date(ms).toISOString();
}

export function packageExpiry(pack) {
  return creditTime(pack?.endTimeMs) ?? creditTime(pack?.endTime) ?? creditTime(pack?.expireAt)
    ?? creditTime(pack?.expiresAt) ?? creditTime(pack?.expiry) ?? creditTime(pack?.expireTime)
    ?? creditTime(pack?.expiryMs) ?? creditTime(pack?.expiryAt) ?? creditTime(pack?.earliestExpiry);
}

function amount(value) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
  return Number.isFinite(value) ? value : undefined;
}

export function packageRemaining(pack) {
  return amount(pack?.remain) ?? amount(pack?.remaining) ?? amount(pack?.balance) ?? amount(pack?.amount);
}

// 只给能够对应到同一时刻的分包金额求和，缺少分包读数时不拿整条路由余额代替。
export function resolveCreditExpiry(data, voucher, reg, policy, now = Date.now()) {
  let first, sum = 0, unknown = false, daily = 0;
  for (const pack of Array.isArray(data?.accounts) ? data.accounts : []) {
    if (!pack || typeof pack !== "object") continue;
    const remain = packageRemaining(pack);
    if (remain !== undefined && remain <= 0) continue;
    const at = packageExpiry(pack);
    if (at !== undefined && at <= now) continue;
    daily += amount(pack.expiring) ?? 0;
    if (at === undefined || (first !== undefined && at > first)) continue;
    if (first === undefined || at < first) {
      first = at;
      sum = 0;
      unknown = false;
    }
    if (remain === undefined) unknown = true;
    else sum += remain;
  }
  const expiring = amount(data?.expiring) ?? daily;
  const bucket = creditTime(data?.expiringAt) ?? creditTime(data?.dailyExpiringAt);
  const liveBucket = expiring > 0 && bucket > now;
  const signals = expiring > 0 && (bucket === undefined || liveBucket)
    ? { expiring, expiringAtMs: bucket } : {};
  const plan = packageExpiry(data);
  const earliest = data?.expiryEstimated ? undefined : creditTime(data?.earliestExpiry);
  const upstream = [first ?? (data?.expiryEstimated ? undefined : plan), earliest,
    creditTime(voucher?.expiresSoonest), liveBucket ? bucket : undefined]
    .filter(ms => ms > now);
  if (upstream.length) {
    const expiryMs = Math.min(...upstream);
    const expiryAmount = expiryMs === first && !unknown && sum > 0 ? Math.round(sum * 100) / 100 :
      liveBucket && expiryMs === bucket ? expiring : (expiryMs === plan || expiryMs === earliest) ? amount(data.expiryAmount) : undefined;
    return { ...signals, expiryMs, expirySource: "upstream", expiryAmount };
  }
  if (reg?.expiryMs > now) {
    return { ...signals, expiryMs: reg.expiryMs, expiryEstimated: false, expirySource: "operator-registry",
      expiryNote: typeof reg.entry.note === "string" ? reg.entry.note : undefined };
  }
  if (data?.expiryEstimated === true && plan > now) {
    return { ...signals, expiryMs: plan, expiryEstimated: true, expirySource: "provider-estimate" };
  }
  if (policy?.expiryMs > now) {
    return { ...signals, expiryMs: policy.expiryMs, expiryEstimated: true, expirySource: policy.source,
      expiryPolicy: policy.policy, expiryUrls: policy.urls };
  }
  return signals;
}
