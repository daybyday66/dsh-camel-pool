/** @import { CamelPoolRoute, CamelRouteCredit } from "./pool-contracts.js" */

import { roundCreditTotal } from "./credit-expiry.js";

// 钱包可以有多个成员，一个成员也可以有多个钱包。只比较同渠道、同类型的明确 ID。
// account 可能是昵称，不能用它、设备号或余额推断身份。
function walletKey(route, credit) {
  const kind = typeof route.kind === "string" ? route.kind.trim() : "";
  if (kind) {
    for (const field of ["walletId", "userId", "accountId"]) {
      const raw = credit.identity?.[field];
      const id = typeof raw === "string" ? raw.trim() : Number.isSafeInteger(raw) ? String(raw) : "";
      if (id) return JSON.stringify([kind, field, id]);
    }
  }
  return JSON.stringify([route.key]);
}

/**
 * 仅汇总传入的读数，不触发刷新，也不改变路由列表或余额缓存。
 * @param {readonly CamelPoolRoute[]} routes
 * @param {ReadonlyMap<string, CamelRouteCredit>} credits
 * @param {{includeExpiryOnly?:boolean}} [options]
 * @returns {{total: number, accounts: object[], balanceOwners: Map<string,string>, counted: Set<string>}}
 */
export function summarizeCredits(routes, credits, options = {}) {
  const wallets = new Map();
  const balanceOwners = new Map();
  const counted = new Set();
  const accounts = [];
  let total = 0;
  for (const route of routes) {
    const credit = credits.get(route.key);
    if (!credit || credit.syntheticBalance) continue;
    const key = walletKey(route, credit);
    let wallet = wallets.get(key);
    if (!wallet) {
      wallet = { keys: [], owner: undefined };
      wallets.set(key, wallet);
    }
    wallet.keys.push(route.key);
    if (credit.signedOut || credit.stale || credit.error || credit.creditsUnknown) continue;
    if (!Number.isFinite(credit.remaining) && !credit.accounts?.length && !credit.voucher
        && !(options.includeExpiryOnly && Number.isFinite(credit.expiryMs))) continue;
    // 优先有余额的有效读数。同毫秒的不同余额取较低值，避免高估。
    const previous = credits.get(wallet.owner);
    const measured = Number.isFinite(credit.remaining);
    const hadAmount = Number.isFinite(previous?.remaining);
    if (!previous || (measured && !hadAmount) || (measured === hadAmount &&
        (credit.at > previous.at || (credit.at === previous.at && credit.remaining < previous.remaining)))) {
      wallet.owner = route.key;
    }
  }
  for (const { keys, owner } of wallets.values()) {
    if (keys.length > 1) for (const key of keys) balanceOwners.set(key, owner ?? keys[0]);
    if (owner === undefined) continue;
    const credit = credits.get(owner);
    counted.add(owner);
    if (Number.isFinite(credit.remaining)) total += credit.remaining;
    for (const account of credit.accounts ?? []) accounts.push({ ...account, route: owner });
  }
  return { total: roundCreditTotal(total), accounts, balanceOwners, counted };
}
