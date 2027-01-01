const SHANGHAI = 8 * 3600_000;
const DAY = 24 * 3600_000;

function envelope(value) {
  if (typeof value === "string") {
    // Accept only a complete HTTP error or a single JSON data frame.
    try { value = JSON.parse(value.trim().replace(/^(?:event:[^\r\n]*\r?\n)?data:\s*/, "")); }
    catch { return; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  if (value.role || value.delta || value.messages || value.choices?.length) return;
  return value;
}

// WorkBuddy formats reset times as Shanghai wall time, optionally marked (UTC+8).
function resetTime(text, now) {
  if (typeof text !== "string") return;
  for (const match of text.matchAll(/(?<!\d)(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?!\d)/g)) {
    const local = `${match[1]}T${match[2]}`;
    const at = Date.parse(local + "+08:00");
    // Date.parse accepts day overflow, e.g. February 30. Require an exact match.
    if (at > now && new Date(at + SHANGHAI).toISOString().startsWith(local)) return at;
  }
}

/** Business code 6004 applies to the requested model, not the account balance. */
export function workBuddyCapResetAt(value, now = Date.now()) {
  const root = envelope(value);
  if (!root) return;
  // Never search a generated message or the text of a tool call for a business code.
  const error = envelope(root.error);
  const frames = [root, error, envelope(root.terminal), envelope(error?.terminal), envelope(root.data?.error)];
  const hit = frames.find(row => row && [row.bizCode, row.code].some(code => code === 6004 || code === "6004"));
  if (!hit) return;
  for (const row of [hit, error, root]) {
    const at = resetTime(row?.details, now) ?? resetTime(row?.message, now) ?? resetTime(row?.msg, now);
    if (at !== undefined) return at;
  }
  return (Math.floor((now + SHANGHAI) / DAY) + 1) * DAY - SHANGHAI;
}
