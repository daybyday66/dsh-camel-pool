import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import { createServer } from "node:http";
import { listen, testHost } from "./_m4-host.mjs";

const { base } = await testHost({ after });
// Contract captured at 002db17. Additions are permitted, missing names are not.
const required = {
  "index.js": "Config apply inject name",
  "shared/pool.js": "EFFORT_LEVELS accountRestrictedLeftMs acquireRouteInflight acquireRouteOpenWindow breakerReport breakerSnapshot clearBreakers clearContentRefusal contentRefusalMs creditBalanceReport expiringToday freeModelGroups inflightCountOf inflightReleasePlan latchOf logPoolEvent mergedModelGroups modelAccessDenials modelDisplayName normalizeOpenWindows noteContentRefusal noteModelAccessDenied noteRouteFailure noteRouteServed noteRouteSuccess notifyPoolRoutesChanged onPoolRoutesChanged openWindowCountOf openWindowPlan openWindowStampsOf orderRoutesForGroup orderedRoutesFor parseRetryAfterMs poolCostFirstPreference poolLogPath poolMergePreference poolProviderActive poolQuotaSnapshot poolRouteCredits poolRoutes poolStatusDocument poolVoucherPreference refreshPoolCredits registerPoolRoute releaseLatchesForRoute resolvePoolModelGroup retryAfterFromText routeConsumptionOrder routeLimitActive routeModelDiagnostics routeOpenWindows routePerfSnapshot routeWindowWaitMs sampleUsageCredits seedRouteOpenWindowFromLog setLatch setPoolCostFirstPreference setPoolMergePreference setPoolProviderActive setPoolVoucherPreference stillFree stripRateSuffix translateEffort tryRegisterPoolRoute unregisterPoolRoute",
  "providers/pool/index.js": "POOL_BREAKERS_PATH POOL_DISPLAY_NAME POOL_PROVIDER POOL_STATUS_PATH apply createPoolAdapter createPoolProxy sanitizeForwardBody",
  "panel.js": "HUB_AUTH_ROUTE HUB_CALENDAR_ROUTE HUB_CHANNELS HUB_CHECKIN_ROUTE HUB_DEFAULTS HUB_MODELS_ROUTE HUB_SECTION HUB_SETTINGS_NS HUB_SETTINGS_ROUTE HUB_STATUS_ROUTE HUB_USAGE_ROUTE claimAll claimOne decorateModels disabledModelsFor hubChannels hubPreferences loopbackBaseStrict maskAccount name normalizeChannel normalizeClaim observeClaimOutcome pickerHiddenFor probeAll probeChannel readHubSection registerHubRoutes registerPanel resolvePrefs runCheckinRetrySweep slotConfigured summarize summarizeClaims"
};
const optional = ["codearts", "doubao", "dumate", "xiaohuanxiong", "lingxi"];
const attempts = new Map();
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (ctx.parentURL?.includes("/lib/") && id.startsWith(".")) {
      const url = new URL(id, ctx.parentURL);
      const kind = optional.find(k => url.pathname.endsWith("/lib/providers/" + k + "/index.js"));
      if (kind && !ctx.parentURL.includes("/providers/" + kind + "/")) {
        attempts.set(kind, 1 + (attempts.get(kind) ?? 0));
        if (kind === "doubao") throw new Error("isolated test provider unavailable");
      }
    }
    return next(id, ctx);
  },
});
const [plugin, pool] = await Promise.all([import("../lib/index.js"), import("../lib/providers/pool/index.js")])
  .finally(() => hooks.deregister());

test("host and pool share a single load attempt per optional provider, including failures", () => {
  assert.equal(typeof plugin.apply, "function");
  assert.equal(typeof pool.apply, "function");
  assert.deepEqual(optional.map(k => [k, attempts.get(k)]), optional.map(k => [k, 1]));
});

test("v1 exports and fixed HTTP entry points survive assembly", async () => {
  for (const [file, fields] of Object.entries(required)) {
    const api = await import("../lib/" + file);
    for (const name of fields.split(" ")) assert.ok(name in api, file + " missing " + name);
  }
  assert.equal(pool.POOL_STATUS_PATH, "/plugins/dsh-pool/status");
  assert.equal(pool.POOL_BREAKERS_PATH, "/plugins/dsh-pool/breakers");
  const panel = await import("../lib/panel.js");
  for (const name of ["status", "checkin", "settings", "models", "auth", "calendar", "usage"]) {
    assert.equal(panel["HUB_" + name.toUpperCase() + "_ROUTE"], "/plugins/dsh-connect/" + name);
  }
  for (const [method, path, status, error] of [
    ["POST", "status", 405, "method not allowed"], ["GET", "checkin", 405, "method not allowed"],
    ["POST", "calendar", 405, "method not allowed"], ["POST", "settings", 400, "no-whitelisted-field"],
  ]) {
    const response = await fetch(base + "/plugins/dsh-connect/" + path, { method, body: method === "POST" ? "{}" : undefined });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error });
  }
});

test("quota preserves nullable fields and never projects private route material", async () => {
  const { quotaDocument } = await import("../lib/providers/pool/local-api.js");
  const result = quotaDocument({ pool: { routes: [{ key: "x", apiKey: "fixture-secret",
    identity: { token: "fixture-secret" }, proxyUrl: "fixture-secret" }] } }, [], 0);
  assert.deepEqual(result.channels, [{ key: "x", name: "x", balance: null, status: "ok", cooldownUntil: null, health: null }]);
  assert.equal(JSON.stringify(result).includes("fixture-secret"), false);
});

test("loopback fixtures avoid Fetch bad ports before any test request", async t => {
  let hits = 0;
  const server = createServer((req, res) => { hits++; res.end("ok"); });
  t.after(() => { server.close(); server.closeAllConnections(); });
  // Simulate a low OS dynamic port without reserving a fixed port on CI.
  const bad = [6000, 6665, 6669, 10080];
  let attempt = 0;
  t.mock.method(server, "address", () => ({ port: bad[attempt++] }), { times: bad.length });
  const url = await listen(server);
  assert.equal(attempt, bad.length);
  assert.ok(!bad.includes(Number(new URL(url).port)));
  assert.equal(await (await fetch(url)).text(), "ok");
  assert.equal(hits, 1);
});
