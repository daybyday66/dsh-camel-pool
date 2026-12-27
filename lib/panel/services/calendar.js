import { expiryCalendar } from "../../core/credit-calendar.js";
import { calendarWallets } from "../../core/credits-service.js";

export { expiryCalendar };

/** GET /plugins/dsh-connect/calendar */
export async function calendar(deps) {
  return expiryCalendar(await calendarWallets(deps.prefs().hiddenChannels));
}
