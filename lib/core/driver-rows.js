import { poolRouteCredits, refreshPoolCredits } from "./credits-service.js";
import { entryOf, poolRoutes } from "./route-table.js";

/** Read-only channels do not own a persistent login slot. Never serialize route objects or raw driver status. */
export async function driverRows(prefs, slots) {
  const skip = new Set([...(prefs.hiddenChannels ?? []), ...slots.map(slot => slot.id)]);
  const routes = poolRoutes().filter(route => route.panel?.readOnly && !skip.has(route.channelId));
  if (!routes.length) return [];
  await refreshPoolCredits({ only: routes.map(route => route.key) });
  return routes.filter(route => entryOf(route.key)?.route === route).map(route => {
    const credit = poolRouteCredits(route.key);
    const row = {
      id: route.channelId, provider: route.providerId, kind: route.kind, displayName: route.displayName,
      readOnly: true, description: route.panel.description, checkin: { state: "unsupported" },
      state: credit?.signedOut ? "signed-out" : credit?.error ? "unavailable" : "signed-in",
    };
    if (!credit?.syntheticBalance && !credit?.stale && !credit?.error && Number.isFinite(credit?.remaining)) {
      row.credits = {
        value: credit.remaining, label: String(credit.remaining),
        creditExpiry: credit.expiryMs ? new Date(credit.expiryMs).toISOString() : undefined,
        creditExpiryEstimated: !!credit.expiryEstimated, creditExpirySource: credit.expirySource,
      };
    }
    try {
      const models = Array.from(route.models(), ({ id, name }) => ({ id, name: name ?? id }));
      return { ...row, models, modelCount: models.length };
    } catch {
      return { ...row, state: "unavailable", models: [], modelCount: 0 };
    }
  });
}
