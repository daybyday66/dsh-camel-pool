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

export function creditAmount(value) {
  if (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
  return Number.isFinite(value) ? value : undefined;
}

// 消除二进制浮点运算末位误差。中间值保留有效数字，只有汇总出口舍入到分。
const clean = value => Number(value.toPrecision(15));

export function roundCreditTotal(value) {
  return Math.round(clean(value * 100)) / 100;
}

export function creditRemainder(balance, used) {
  if (!Number.isFinite(balance)) return balance;
  const left = balance - used;
  return left <= Number.EPSILON * balance ? 0 : clean(left);
}

export function packageRemaining(pack) {
  return creditAmount(pack?.remain) ?? creditAmount(pack?.remaining) ?? creditAmount(pack?.balance) ?? creditAmount(pack?.amount);
}

// Only a packageId denotes one grant. A plain id can be a shared SKU.
export function creditPackages(data) {
  const packs = Array.isArray(data?.packages) && data.packages.length ? data.packages : data?.accounts;
  const seen = new Set();
  return (Array.isArray(packs) ? packs : []).filter(pack => {
    if (!pack || typeof pack !== "object" || Array.isArray(pack) || pack.signedOut || pack.stale ||
        pack.error || pack.creditsUnknown || pack.syntheticBalance ||
        ["expired", "invalid", "revoked", "signed-out", "unavailable", "error"].includes(pack.status)) return false;
    const raw = pack.packageId;
    const id = typeof raw === "string" ? raw.trim() : Number.isSafeInteger(raw) ? String(raw) : "";
    if (!id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// 当日桶可能是分包的子集，也可能只是回显当天的分包合计。
// 只按明确归属拆包，不能从碰巧最早到期的其他套餐扣减。
export function packageTimeline(data, now) {
  const entries = [];
  let daily = 0;
  for (const pack of creditPackages(data)) {
    const at = packageExpiry(pack);
    const amount = packageRemaining(pack);
    if (at <= now || amount <= 0) continue;
    const estimated = pack.expiryEstimated === true;
    const share = estimated ? 0 : Math.max(0, creditAmount(pack.todayExpiring) ?? creditAmount(pack.expiring) ?? 0);
    daily += share;
    entries.push({ at, amount, share, estimated, source: estimated ? "provider-estimate" : "upstream",
      name: pack.packageName ?? pack.planName ?? pack.name ?? pack.label });
  }
  const expiring = creditAmount(data?.expiring) ?? daily;
  const bucket = creditTime(data?.expiringAt) ?? creditTime(data?.dailyExpiringAt) ?? creditTime(data?.expiringAtMs);
  const signals = !data?.expiryEstimated && expiring > 0 && (bucket === undefined || bucket > now)
    ? { expiring, expiringAtMs: bucket } : {};
  const items = [];
  let unassigned = signals.expiringAtMs ? expiring : 0;
  let covered = false;
  let hasDatedPackage = false;
  for (const entry of entries) {
    const { at, share, name, estimated } = entry;
    if (at && !estimated) {
      hasDatedPackage = true;
      if (at === bucket) covered = true;
    }
    if (unassigned > 0 && share > 0) {
      const portion = Math.min(share, entry.amount ?? Infinity, unassigned);
      unassigned = creditRemainder(unassigned, portion);
      // 套餐本身已在当天更早或同时到期时，保留原时刻和全额。
      if (at === undefined || at > bucket) {
        items.push({ at: bucket, amount: portion, name, estimated: false, source: "upstream" });
        if (entry.amount !== undefined) entry.amount = creditRemainder(entry.amount, portion);
      }
    }
    if (at && entry.amount !== 0) items.push(entry);
  }
  if (!covered && unassigned > 0) {
    items.push({ at: bucket, amount: unassigned, name: "", estimated: false, source: "upstream" });
  }
  return { items, signals, hasDatedPackage, bucket };
}

export function resolveCreditExpiry(data, voucher, reg, policy, now = Date.now()) {
  const { items, signals, hasDatedPackage, bucket } = packageTimeline(data, now);
  const plan = packageExpiry(data);
  const earliest = data?.expiryEstimated ? undefined : creditTime(data?.earliestExpiry);
  const candidates = [hasDatedPackage || data?.expiryEstimated ? undefined : plan, earliest, creditTime(voucher?.expiresSoonest)];
  let first = Math.min(...candidates.filter(at => at > now));
  let estimate;
  for (const item of items) {
    if (item.estimated) estimate = Math.min(estimate ?? Infinity, item.at);
    else first = Math.min(first, item.at);
  }
  if (Number.isFinite(first)) {
    const due = items.filter(item => !item.estimated && item.at === first);
    let expiryAmount;
    if (due.length) {
      if (due.every(item => item.amount !== undefined)) {
        expiryAmount = clean(due.reduce((sum, item) => sum + item.amount, 0));
      }
    } else if (first === plan || first === earliest) {
      expiryAmount = creditAmount(data?.expiryAmount);
    }
    return { ...signals, expiryMs: first, expirySource: "upstream", expiryAmount };
  }
  if (reg?.expiryMs > now) {
    return { ...signals, expiryMs: reg.expiryMs, expiryEstimated: false, expirySource: "operator-registry",
      expiryNote: typeof reg.entry.note === "string" ? reg.entry.note : undefined };
  }
  if (data?.expiryEstimated === true) {
    for (const at of [plan, bucket]) {
      if (at > now) estimate = Math.min(estimate ?? Infinity, at);
    }
  }
  if (estimate !== undefined) {
    return { ...signals, expiryMs: estimate, expiryEstimated: true, expirySource: "provider-estimate" };
  }
  if (policy?.expiryMs > now) {
    return { ...signals, expiryMs: policy.expiryMs, expiryEstimated: true, expirySource: policy.source,
      expiryPolicy: policy.policy, expiryUrls: policy.urls };
  }
  return signals;
}
