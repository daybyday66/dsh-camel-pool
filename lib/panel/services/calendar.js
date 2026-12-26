import { calendarWallets, packageExpiry, packageRemaining } from "../../core/credits-service.js";

const DAY = 86_400_000;
const round = value => Math.round(value * 100) / 100;
const dateKey = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

/**
 * UTC+8 自然日分组。每条记录只属一个临期档，汇总窗口逐级包含更短的窗口。
 * 未知金额和政策估算只展示，不拿整笔余额充当到期金额。
 * @param {{key:string,displayName:string,credit:object}[]} wallets
 * @param {number} now
 */
export function expiryCalendar(wallets, now = Date.now()) {
  const totals = { within24h: 0, within7d: 0, within30d: 0 };
  const rows = [];
  for (const { key, displayName, credit } of wallets) {
    if (!credit || credit.syntheticBalance || credit.signedOut || credit.stale || credit.error ||
        credit.creditsUnknown || credit.remaining <= 0) continue;
    const items = [];
    const add = (at, amount, name, source, estimated) => {
      if (!Number.isFinite(at) || at <= now || amount <= 0) return;
      items.push({ at, amount, name, source, estimated });
    };
    for (const pack of credit.accounts ?? []) {
      add(packageExpiry(pack), packageRemaining(pack), pack.packageName ?? pack.planName ?? pack.name ?? pack.label,
        pack.expiryEstimated ? "provider-estimate" : "upstream", pack.expiryEstimated === true);
    }
    if (!items.some(item => item.at === credit.expiryMs)) {
      add(credit.expiryMs, credit.expiryAmount, "", credit.expirySource, credit.expiryEstimated === true);
    }
    // 当日到期桶可能已计入套餐余额。从最早到期的额度开始分配，同一钱包最多计一次余额。
    let available = Number.isFinite(credit.remaining) ? credit.remaining : Infinity;
    for (const { at, amount, name, source, estimated } of items.sort((a, b) => a.at - b.at)) {
      const left = at - now;
      const tier = left <= DAY ? "24h" : left <= 7 * DAY ? "7d" : left <= 30 * DAY ? "30d" : "later";
      const value = Number.isFinite(amount) ? Math.min(amount, available) : null;
      if (value === 0) continue;
      if (value !== null && !estimated) {
        available -= value;
        if (left <= DAY) totals.within24h += value;
        if (left <= 7 * DAY) totals.within7d += value;
        if (left <= 30 * DAY) totals.within30d += value;
      }
      rows.push({ route: key, displayName, packageName: typeof name === "string" ? name : "",
        expiresAt: new Date(at).toISOString(), amount: value === null ? null : round(value), tier, source, estimated });
    }
  }
  const days = [];
  for (const row of rows.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))) {
    const date = dateKey(Date.parse(row.expiresAt));
    if (days.at(-1)?.date !== date) days.push({ date, items: [], amount: 0 });
    const day = days.at(-1);
    day.items.push(row);
    if (!row.estimated && row.amount !== null) day.amount += row.amount;
  }
  for (const day of days) day.amount = round(day.amount);
  for (const field of Object.keys(totals)) totals[field] = round(totals[field]);
  return { generatedAt: new Date(now).toISOString(), timezone: "Asia/Shanghai", totals, days };
}

/** GET /plugins/dsh-connect/calendar */
export async function calendar(deps) {
  return expiryCalendar(await calendarWallets(deps.prefs().hiddenChannels));
}
