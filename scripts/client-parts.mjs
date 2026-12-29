import fs from "node:fs";
import path from "node:path";

// Every pool shard belongs to one private contribution scope in the classic script.
export const clientParts = Object.freeze([
  "shared/error-boundary.js",
  "shared/net-error.js",
  "contributions/workbuddy.js",
  "contributions/trae.js",
  "contributions/qoder.js",
  "contributions/panel.js",
  "styles/pool-credits.js",
  "pool/config.js",
  "pool/copy.js",
  "pool/format.js",
  "pool/requests.js",
  "pool/store.js",
  "pool/overview-view.js",
  "pool/route-search.js",
  "pool/credits-view.js",
  "pool/checkin-view.js",
  "pool/settings-view.js",
  "pool/usage-view.js",
  "pool/calendar-view.js",
  "pool/proxy-view.js",
  "pool/auth.js",
  "pool/setup.js",
  "pool/add-route.js",
  "pool/route-cards.js",
  "pool/models.js",
  "pool/account-actions.js",
  "pool/workbench.js",
  "pool/sidebar.js",
  "contributions/pool-credits.js",
  "contributions/codearts.js",
  "styles/polish.js",
  "entry.js",
]);
export const poolEntry = "contributions/pool-credits.js";
export const poolParts = clientParts.filter(part => part.startsWith("pool/"));

export function validateClientParts(root, parts = clientParts) {
  const folder = path.join(root, "src/client");
  const names = fs.readdirSync(folder, { recursive: true })
    .filter(name => name.endsWith(".js")).map(name => name.replaceAll("\\", "/"));
  if (names.length !== parts.length || names.some(name => !parts.includes(name))) {
    throw new Error("client manifest must contain each source file exactly once");
  }
  if (parts.at(-1) !== "entry.js" || parts[0] !== "shared/error-boundary.js") throw new Error("invalid client entry order");
  const first = parts.indexOf("pool/config.js");
  if (first < 0 || parts.indexOf(poolEntry) !== first + poolParts.length ||
      !parts.slice(first, first + poolParts.length).every(p => p.startsWith("pool/"))) {
    throw new Error("pool shards must form one scope ending at the contribution entry");
  }
  for (const [before, after] of [
    ["pool/copy.js", "pool/format.js"], ["pool/requests.js", "pool/store.js"],
    ["pool/store.js", "pool/calendar-view.js"], ["pool/requests.js", "pool/proxy-view.js"],
    ["pool/checkin-view.js", "pool/account-actions.js"], ["pool/auth.js", "pool/add-route.js"],
    ["pool/route-search.js", "pool/route-cards.js"], ["pool/workbench.js", "pool/sidebar.js"],
  ]) {
    if (parts.indexOf(before) < 0 || parts.indexOf(before) >= parts.indexOf(after)) {
      throw new Error(before + " must precede " + after);
    }
  }
}
