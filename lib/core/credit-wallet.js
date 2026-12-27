import {
  creditAmount, creditPackages, packageExpiry, packageRemaining, resolveCreditExpiry, roundCreditTotal,
} from "../shared/credit-expiry.js";
import { stripHtmlSummary } from "../shared/http.js";

const record = value => value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
const nonnegative = value => value === undefined ? undefined : Math.max(0, value);

// Missing amounts are unknown. A capacity is never a substitute for a remaining
// balance. An expired package contributes zero, even when it has no amount.
function packageBalance(accounts, now) {
  if (!accounts.length) return undefined;
  let sum = 0;
  for (const pack of accounts) {
    if (packageExpiry(pack) <= now) continue;
    const value = packageRemaining(pack);
    if (value === undefined) return undefined;
    sum += Math.max(0, value);
  }
  return sum;
}

/** Normalize one driver snapshot. No registry access, I/O or clock reads here. */
export function normalizeWallet(doc, reg, policy, now) {
  if (!record(doc)) return undefined;
  const nested = record(doc.credits) ?? record(doc.quota);
  const data = nested ? { ...doc, ...nested } : doc;
  const identity = record(doc.identity) ?? record(data.identity);
  const voucher = record(doc.voucher) ?? record(data.voucher);
  const syntheticBalance = doc.syntheticBalance === true || data.syntheticBalance === true;
  const error = [doc.error, data.error].find(value => typeof value === "string" && value.trim());
  const flags = {
    ...(identity && { identity }),
    ...(error && { error: stripHtmlSummary(error.trim(), 240) }),
    ...(doc.stale === true || data.stale === true ? { stale: true } : {}),
    ...(doc.creditsUnknown === true || data.creditsUnknown === true ? { creditsUnknown: true } : {}),
  };
  if (doc.signedOut || data.signedOut || (typeof doc.status === "string" && !["signed-in", "ok"].includes(doc.status))
      || ["signed-out", "unavailable", "error"].includes(data.status)) {
    return { signedOut: true, accounts: [], syntheticBalance, ...flags };
  }

  const accounts = creditPackages(data);
  const measured = creditAmount(data.remain) ?? creditAmount(data.remaining) ??
    creditAmount(data.balance) ?? creditAmount(data.totalCredits);
  const legacy = creditAmount(data.total);
  // With legacy accounts, total alone means balance. With packages, known
  // live amounts determine the balance. A nominal total is only capacity.
  const remaining = nonnegative(measured ?? (data.packages?.length ? undefined : legacy) ??
    packageBalance(accounts, now));
  const sizes = accounts.reduce((sum, pack) => sum + Math.max(0, creditAmount(pack.size) ?? creditAmount(pack.total) ?? 0), 0);
  const total = creditAmount(data.capacity) ?? creditAmount(data.size) ??
    (measured !== undefined ? legacy : undefined) ?? creditAmount(data.quota) ??
    (sizes > 0 ? Math.max(remaining ?? 0, roundCreditTotal(sizes)) : legacy);

  const expiry = resolveCreditExpiry({ ...data, packages: undefined, accounts }, voucher, reg, policy, now);
  if (!nested && remaining === undefined && !accounts.length && !expiry.expiryMs &&
      !voucher && !syntheticBalance && !error && !flags.creditsUnknown && !flags.stale) return undefined;
  if (syntheticBalance || flags.creditsUnknown || flags.stale || error || expiry.expiryEstimated) {
    delete expiry.expiryAmount;
  } else if (remaining !== undefined) {
    if (expiry.expiryAmount !== undefined) expiry.expiryAmount = Math.min(remaining, expiry.expiryAmount);
    if (expiry.expiring !== undefined) expiry.expiring = Math.min(remaining, expiry.expiring);
  }
  return { remaining, total, accounts, ...expiry, signedOut: false, voucher, syntheticBalance, ...flags };
}
