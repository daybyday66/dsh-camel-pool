import { creditAmount, creditRemainder, creditTime, packageTimeline, roundCreditTotal } from "../shared/credit-expiry.js";

const DAY = 86_400_000;
const dateKey = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10);

function walletItems(credit, now) {
  const { items } = packageTimeline(credit, now);
  const at = creditTime(credit.expiryMs);
  const amount = creditAmount(credit.expiryAmount);
  if (at > now && !(amount <= 0) && !items.some(item => item.at === at)) {
    items.push({ at, amount, name: "", source: credit.expirySource ?? "upstream", estimated: credit.expiryEstimated === true });
  }
  return items.sort((a, b) => a.at - b.at);
}

/**
 * One snapshot and one time origin for all wallets. Window boundaries are elapsed
 * durations. Only day labels use Shanghai local dates.
 * @param {{key:string,displayName:string,credit:object}[]} wallets
 * @param {number} now
 */
export function expiryCalendar(wallets, now = Date.now()) {
  const totals = { within24h: 0, within7d: 0, within30d: 0 };
  const rows = [];
  for (const { key, displayName, credit } of wallets) {
    if (!credit || credit.syntheticBalance || credit.signedOut || credit.stale || credit.error ||
        credit.creditsUnknown || creditAmount(credit.remaining) <= 0) continue;
    let available = creditAmount(credit.remaining) ?? Infinity;
    for (const { at, amount, name, source, estimated } of walletItems(credit, now)) {
      const left = at - now;
      const tier = left <= DAY ? "24h" : left <= 7 * DAY ? "7d" : left <= 30 * DAY ? "30d" : "later";
      const value = amount === undefined ? null : Math.min(amount, available);
      if (value === 0) continue;
      if (value !== null && !estimated) {
        available = creditRemainder(available, value);
        if (left <= DAY) totals.within24h += value;
        if (left <= 7 * DAY) totals.within7d += value;
        if (left <= 30 * DAY) totals.within30d += value;
      }
      rows.push({ route: key, displayName, packageName: typeof name === "string" ? name : "",
        expiresAt: new Date(at).toISOString(), amount: value, tier, source, estimated });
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
  for (const day of days) day.amount = roundCreditTotal(day.amount);
  for (const field of Object.keys(totals)) totals[field] = roundCreditTotal(totals[field]);
  return { generatedAt: new Date(now).toISOString(), timezone: "Asia/Shanghai", totals, days };
}
