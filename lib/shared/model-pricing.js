import { creditTime } from "./credit-expiry.js";

// Only a numeric tariff establishes eligibility. Display labels, flags and
// wallet balances are not prices. Never turn null, "" or false into zero.
function validRate(value) {
  return Number.isFinite(value) && value >= 0;
}

function inWindow(start, end, now) {
  return (start === undefined || creditTime(start) <= now) &&
    (end === undefined || now < creditTime(end));
}

// Select before examining the discount. Filtering for factor=0 first would
// allow a lower priority free campaign to override the actual price.
export function activePromotion(promotions, now = Date.now()) {
  if (!Array.isArray(promotions)) return undefined;
  let winner;
  for (const offer of promotions) {
    if (!offer || typeof offer !== "object" || offer.enabled === false || !inWindow(offer.start, offer.end, now)) continue;
    const priority = Number.isFinite(offer.priority) ? offer.priority : 0;
    const id = String(offer.promoId ?? "");
    if (!winner || priority > winner.priority || (priority === winner.priority && id < winner.id)) {
      winner = { priority, id, offer };
    } else if (priority === winner.priority && id === winner.id && offer.factor !== winner.offer.factor) {
      // Older catalogs can lack IDs. Ambiguous prices cannot prove zero cost.
      winner.offer = { ...offer, factor: null };
    }
  }
  return winner?.offer;
}

export function discountedRate(base, factor) {
  if (!validRate(base) || !validRate(factor)) return undefined;
  const rate = base * factor;
  if (rate === 0 && base !== 0 && factor !== 0) return undefined;
  return Number.isFinite(rate) ? rate : undefined;
}

export function modelPricing(model, now = Date.now()) {
  const billing = model.billing ?? {};
  const base = Object.hasOwn(model, "rate") ? model.rate
    : Object.hasOwn(model, "credits") ? model.credits : billing.credits;
  const offer = activePromotion(model.promotions, now);
  const rate = offer ? discountedRate(base, offer.factor) : validRate(base) ? base : undefined;
  const free = Number.isFinite(rate) && rate === 0 && !billing.rateUnknown && !model.rateUnknown &&
    inWindow(model.freeFrom, model.freeUntil, now);
  const label = offer?.label ?? model.freeLabel;
  return {
    rate, free,
    freeFrom: free ? creditTime(offer?.start ?? model.freeFrom) : undefined,
    freeUntil: free ? creditTime(offer?.end ?? model.freeUntil) : undefined,
    freeLabel: free && typeof label === "string" ? label : undefined,
  };
}
