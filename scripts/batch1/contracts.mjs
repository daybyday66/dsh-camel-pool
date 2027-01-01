/** @import { CamelPreferences, CamelChannel } from "../../lib/shared/pool-contracts.js" */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import vm from "node:vm";
import * as plugin from "../../lib/index.js";
import * as hub from "../../lib/panel.js";
import { summarizeCredits } from "../../lib/shared/pool-credits.js";
import { registerQoderStatusRoutes } from "../../lib/providers/qoder/index.js";
import { registerTraeStatusRoutes } from "../../lib/providers/trae/index.js";
import { readWorkbuddyVariants } from "../../lib/providers/workbuddy/variants-CnrmSn0Q.js";
import { writeRegistryEntry, registryExpiry } from "../../lib/shared/expiry-registry.js";
import { flushUsage } from "../../lib/shared/usage.js";
import { route, MODEL } from "./host.mjs";

const read = file => readFileSync(new URL("../../" + file, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const keys = (obj, names) => assert.deepEqual(Object.keys(obj).sort(), names.split(" ").sort());
const ns = "dsh-camel-pool";

function packageContract(pkg) {
  assert.deepEqual(pkg.exports, {
    ".": { default: "./lib/index.js" }, "./client": "./lib/client.js", "./icon": "./icon.svg",
    "./cordis.patch.yml": "./cordis.patch.yml", "./package.json": "./package.json",
  });
  assert.equal(pkg.type, "module");
  assert.equal(pkg.engines.node, "^22.19.0 || >=24.0.0");
  assert.equal(pkg.dsh.compatibility.dsh, ">=0.1.7 <0.4.0-0 || 0.4.0-rc.1 || 0.4.0-rc.2");
  assert(!Object.hasOwn(pkg.engines, "dsh"), "dsh-app-boot must evaluate all dsh peers");
  for (const section of ["dependencies", "devDependencies", "optionalDependencies", "bundledDependencies"]) {
    assert.deepEqual(Object.keys(pkg[section] ?? {}), [], "Review " + section + " before adding dependencies");
  }
  const peers = ["cordis", "dsh-atomic-write", "dsh-attachment", "dsh-home-paths", "dsh-host-webserver",
    "dsh-llm", "dsh-llm-pi-ai", "dsh-settings", "schemastery"].map(id => "@deepseek-ai/" + id);
  peers.push("@earendil-works/pi-ai", "react", "react-dom", "undici");
  const dshRange = "^0.1.5-rc.1 || ^0.1.6-alpha.1 || ^0.1.7-alpha.1 || ^0.2.0-rc.2 || >=0.2.0-rc.1 <0.4.0-0 || 0.4.0-rc.1 || 0.4.0-rc.2";
  for (const peer of peers) {
    assert.equal(pkg.peerDependenciesMeta[peer]?.optional, true, peer);
    if (peer.startsWith("@deepseek-ai/dsh-")) assert.equal(pkg.peerDependencies[peer], dshRange, peer);
  }
  assert.deepEqual(Object.keys(pkg.peerDependencies).sort(), peers.sort());
  assert.equal(pkg.scripts["build:client"], "node scripts/build-client.mjs");
  for (const name of ["prebuild:client", "postbuild:client", "preinstall", "install", "postinstall", "prepare"]) {
    assert.ok(!Object.hasOwn(pkg.scripts, name), name);
  }
  const builder = read("scripts/build-client.mjs");
  assert.deepEqual([...builder.matchAll(/^import .* from ["']([^"']+)["']/gm)].map(m => m[1]).sort(),
    ["./client-parts.mjs", "node:fs", "node:path", "node:url", "node:vm"]);
  const manifest = read("scripts/client-parts.mjs");
  assert.deepEqual([...manifest.matchAll(/^import .* from ["']([^"']+)["']/gm)].map(m => m[1]).sort(),
    ["node:fs", "node:path"]);
  assert.equal(pkg.icon, "./icon.svg");
  const icon = read("icon.svg");
  assert.match(icon, /<svg\b/);
  assert.doesNotMatch(icon, /<script\b|(?:href|src)\s*=\s*["'](?:https?:)?\/\/|@import\b/i);
  console.log("[batch1] exports, host peers, Node-only build and local icon: PASS");
}

/** @type {CamelPreferences} */
const defaults = {
  autoCheckin: true, showDockButton: true, hiddenChannels: [], disabledChannels: [], disabledModels: [],
  useMaximumContextWindow: true, poolEnabled: true, poolVoucherFirst: false, poolMergeModels: true,
  poolCostFirst: false, poolShowRoutes: false, poolAutoBoostEffort: false, poolBurnExpiringFirst: true,
};

async function settings({ ctx, routes }) {
  const pkg = JSON.parse(read("package.json"));
  packageContract(pkg);
  assert.equal(pkg.name, ns);
  assert.equal(pkg.main, "lib/index.js");
  assert.equal(pkg.exports["./client"], "./lib/client.js");
  assert.equal(pkg.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(pkg.dsh.client.platform, "web");
  assert.deepEqual(pkg.dsh.client.inject, ["api-remotes", "api-session-controller", "client-ui-renderer",
    "client-ui-conversation", "client-ui-model-selection", "client-ui-plugin-manager",
    "client-ui-sidebar", "client-locale"].map(x => "@deepseek-ai/dsh-" + x));
  const patch = read("cordis.patch.yml").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
  assert.deepEqual(patch, ["- insert:", "- id: " + ns, "name: " + ns]);
  assert.equal(plugin.name, ns);
  assert.deepEqual(plugin.inject, ["llm"]);
  assert.equal(plugin.Config, hub.HUB_SECTION);
  assert.equal(hub.HUB_SETTINGS_NS, ns);
  assert.deepEqual(hub.HUB_DEFAULTS, defaults);
  assert.deepEqual(hub.resolvePrefs({}), defaults);

  const schema = read("lib/core/panel-preferences.js").split("return z.object({")[1].split(/\r?\n\s*\}\);/)[0];
  const fields = [...schema.matchAll(/^\s*(\w+): z\.(boolean\(\)|array\(z\.string\(\)\))\.default\((true|false|\[\])\).*\.volatile\(\)/gm)];
  assert.deepEqual(fields.map(m => m[1]), Object.keys(defaults));
  for (const [, key, type, value] of fields) {
    assert.deepEqual(JSON.parse(value), defaults[key], key);
    assert.equal(type, Array.isArray(defaults[key]) ? "array(z.string())" : "boolean()");
  }

  const updates = [];
  hub.registerHubRoutes(ctx, {
    prefs: () => updates.at(-1)?.[1] ?? defaults,
    settingsApi: () => ({ update: (...args) => updates.push(args) }),
  });
  const spec = routes.find(r => r.path === "/plugins/dsh-connect/settings");
  const changed = Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, Array.isArray(v) ? ["x/y"] : !v]));
  const req = Readable.from([Buffer.from(JSON.stringify({ ...changed, unexpected: true }))]);
  Object.assign(req, { method: "POST", headers: { host: "127.0.0.1" }, socket: { remoteAddress: "127.0.0.1" } });
  let status, body;
  await spec.handler(req, { writeHead(code) { status = code; }, end(text) { body = text; } });
  assert.equal(status, 200);
  assert.deepEqual(updates, [[ns, changed]]);
  assert.deepEqual(JSON.parse(body), changed);
  assert.deepEqual(hub.resolvePrefs(changed), changed);
}

function paths({ ctx, routes, registry }) {
  registerTraeStatusRoutes(ctx, {});
  registerQoderStatusRoutes(ctx, {
    statusRoute: "/plugins/dsh-qoder-connect/1/status", checkinRoute: "/plugins/dsh-qoder-connect/1/checkin",
    probeRoute: "/plugins/dsh-qoder-connect/1/probe",
  });
  const expected = {
    "dsh-connect": "status checkin settings models auth usage calendar",
    "dsh-connect/codearts": "status checkin",
    "dsh-connect/doubao": "status login checkin",
    "dsh-connect/dumate": "status checkin",
    "dsh-connect/xiaohuanxiong": "status checkin verify",
    "dsh-connect/lingxi": "status checkin",
    "dsh-pool": "status breakers codearts-oauth codearts-queue",
    "dsh-trae-connect": "status checkin keepalive login",
    "dsh-qoder-connect": "status checkin probe",
    "dsh-qoder-connect/1": "status checkin probe",
  };
  const snapshot = Object.entries(expected).flatMap(([prefix, suffixes]) =>
    suffixes.split(" ").map(s => "exact /plugins/" + prefix + "/" + s));
  snapshot.push("prefix /plugins/dsh-connect/checkin");
  assert.deepEqual(routes.map(r => r.kind + " " + r.path).sort(), snapshot.sort());
  for (const r of routes) assert.equal(typeof r.handler, "function", r.path);

  for (const [id, kind, suffix] of [["workbuddy2", "workbuddy", "/2"], ["trae", "trae", ""],
    ["trae2", "trae", "/2"], ["qoder1", "qoder", "/1"], ["qoder3", "qoder", "/3"]]) {
    const channel = registry.channelOf({ id, kind, displayName: id });
    const base = "/plugins/dsh-" + kind + "-connect" + suffix;
    assert.equal(channel.provider, id);
    assert.equal(channel.statusPath, base + "/status");
    assert.equal(channel.checkinPath, base + "/checkin");
    assert.equal(channel.credentialHint, "connect-auth/" + id + (kind === "qoder" ? ".pat" : ".json"));
  }
  // WorkBuddy 的注册器是私有的。用真实变体映射和启动代码的路径字面量保护，不启动桌面渠道。
  const wb = read("lib/providers/workbuddy/index.js");
  for (const path of ["status", "checkin", "probe", "login"]) {
    assert.ok(wb.includes('deps.path ?? "/plugins/dsh-workbuddy-connect/' + path + '"'), path);
  }
  for (const path of ["/start", "/poll"]) assert.ok(wb.includes("${prefix}" + path));
  assert.deepEqual(readWorkbuddyVariants().map(v => [v.statusPath, v.probePath]),
    [["/plugins/dsh-workbuddy-connect/2/status", "/plugins/dsh-workbuddy-connect/2/probe"]]);
  const proxy = read("lib/providers/pool/proxy.js");
  assert.deepEqual([...proxy.matchAll(/url\.pathname === "([^"]+)"/g)].map(m => m[1]),
    ["/healthz", "/v1/models", "/models", "/v1/chat/completions", "/chat/completions"]);
  console.log("[batch1] " + snapshot.length + " route registrations, aliases, proxy paths, 13 preferences: PASS");
}

function persistence({ home, registry, core }) {
  const json = name => JSON.parse(readFileSync(join(home, name), "utf8"));
  const iso = stamp => assert.equal(new Date(stamp).toISOString(), stamp);
  assert.deepEqual(registry.DEFAULT_REGISTRY_CHANNELS.map(c => c.id),
    ["workbuddy1", "workbuddy2", "trae", "qoder1", "codearts", "doubao"]);
  /** @type {CamelChannel[]} */
  const channels = [
    { id: "workbuddy2", kind: "workbuddy", displayName: "fixture", region: "cn" },
    { id: "test", kind: "custom", displayName: "test", baseUrl: "https://example.invalid",
      models: [MODEL], apiPath: "/chat/completions", authless: true },
  ];
  registry.writeRegistry(channels);
  assert.deepEqual(json("connect-channels.json"), { version: 1, channels });
  assert.deepEqual(registry.readRegistry(), { explicit: true, channels });

  const shim = json(".pool-shim.json");
  keys(shim, "at autoModel baseUrl host port provider token");
  iso(shim.at);
  assert.equal(shim.provider, "dsh-pool");
  assert.equal(shim.host, "127.0.0.1");
  assert.equal(shim.autoModel, "hindsight-auto");
  assert.ok(Number.isInteger(shim.port) && shim.port > 0);
  assert.equal(shim.baseUrl, "http://127.0.0.1:" + shim.port);
  assert.ok(typeof shim.token === "string" && shim.token.length > 0);

  const channel = { id: "trae", kind: "trae" };
  hub.observeClaimOutcome(channel, { state: "pending", message: "fixture" });
  const retry = json(".dsh-checkin-retry.json");
  keys(retry, "version updatedAt days pending");
  assert.equal(retry.version, 1);
  iso(retry.updatedAt);
  const pending = retry.pending.trae;
  keys(pending, "id kind day reason message firstAt lastAt nextAt attempts");
  assert.equal(pending.attempts, 1);
  assert.equal(pending.reason, "pending");
  assert.ok(Number.isFinite(pending.nextAt));
  assert.deepEqual(retry.days[pending.day], {});
  hub.observeClaimOutcome(channel, { state: "already-claimed" });
  const claimed = json(".dsh-checkin-retry.json");
  assert.deepEqual(claimed.pending, {});
  const done = Object.values(claimed.days).find(d => d.trae)?.trae;
  keys(done, "state at attempts");
  assert.equal(done.state, "done");
  iso(done.at);

  const expiry = { expiryAt: "2099-01-02T00:00:00.000Z", source: "fixture", note: "test" };
  writeRegistryEntry("test", expiry);
  const doc = json("pool-expiry-real.json");
  iso(doc.updatedAt);
  assert.deepEqual(doc, { version: 1, updatedAt: doc.updatedAt, routes: { test: expiry } });
  assert.equal(registryExpiry("test").expiryMs, Date.parse(expiry.expiryAt));
  writeFileSync(join(home, "pool-burn-first.json"), '{"prefer":["prefer-b"]}');
  const remove = ["prefer-a", "prefer-b"].map(key => core.registerPoolRoute(route(key)));
  try {
    process.env.DSH_POOL_BURN_FIRST_DISABLE = "0";
    assert.deepEqual(core.routeConsumptionOrder().map(r => r.routeKey), ["prefer-b", "prefer-a"]);
  } finally {
    process.env.DSH_POOL_BURN_FIRST_DISABLE = "1";
    for (const release of remove) release();
  }

  flushUsage();
  const ledger = json(".dsh-pool-usage.json");
  keys(ledger, "version updatedAt days meta snapshots cursor");
  assert.equal(ledger.version, 1);
  iso(ledger.updatedAt);
  keys(ledger.cursor, "routeLogLastAt codeartsModels codeartsFailures codeartsTokens");
  iso(ledger.cursor.routeLogLastAt);
  keys(ledger.snapshots.one, "remaining at direct");
  iso(ledger.snapshots.one.at);
  assert.equal(ledger.snapshots.one.remaining, 100);
  keys(ledger.meta.stream, "displayName kind providerId channelId");
  for (const [day, entry] of Object.entries(ledger.days)) {
    assert.match(day, /^\d{4}-\d\d-\d\d$/);
    keys(entry, "platforms");
    for (const platform of Object.values(entry.platforms)) {
      keys(platform, "displayName kind providerId channelId requests served failed credits directCredits tokens models");
      keys(platform.tokens, "input output cacheRead cacheWrite total reasoning");
      for (const model of Object.values(platform.models)) keys(model, "requests served failed credits directCredits tokens");
    }
  }
  console.log("[batch1] registry, shim, check-in retry, expiry, burn-first and usage v1 snapshots: PASS");
}

// 接口文档不进入任何执行路径。用已验证的响应和偏好键检查注释漏项。
function types() {
  const source = read("lib/shared/pool-contracts.js");
  assert.equal(source.replace(/\/\*\*[\s\S]*?\*\//g, "").trim(), "");
  const schema = name => {
    const block = source.split("@typedef {object} " + name + "\n")[1].split("*/")[0];
    return [...block.matchAll(/@property \{.+\} \[?(\w+)/g)].map(m => m[1]).sort();
  };
  assert.deepEqual(schema("CamelPreferences"), Object.keys(defaults).sort());
  assert.deepEqual(schema("CamelPoolStatus"), "status provider nickname patch firstUse active credits models pool codearts codeartsAuth".split(" ").sort());
  assert.deepEqual(schema("CamelPoolSummary"), "order voucherFirst mergeModels costFirst burnFirst routes latches balance broken supportsRouteRefresh nextPriceChangeAt".split(" ").sort());
  assert.deepEqual(schema("CamelTokens"), "input output cacheRead cacheWrite total reasoning".split(" ").sort());
  assert.deepEqual(schema("CamelRouteCredit"),
    "at lastGoodAt remaining total accounts signedOut stale creditsUnknown error syntheticBalance identity expiryMs expiryAmount expiryEstimated expirySource expiryPolicy expiryUrls expiryNote expiring expiringAtMs voucher".split(" ").sort());
  assert.ok(schema("CamelStatusModel").includes("attemptOrder"));
  for (const key of ["balanceOwner", "fallbackReason", "includedInTotal"]) assert.ok(schema("CamelStatusRoute").includes(key));
  console.log("[batch1] JSDoc-only file and contract fields: PASS");
}

function anchors() {
  // 只取断言调用，不执行 check-all 的子进程。元组保留路径、原字面量、正负及次数，忽略标签与顺序。
  const rows = read("scripts/check-all.mjs").match(/^(?:const (?:expectedPatch|AUTH_VENDOR) = .*|must(?:Contain|NotContain|Count)\(.*)$/gm);
  const cases = [];
  const capture = type => (file, needle, n) => cases.push([type, file, needle, ...(type === "count" ? [n] : [])]);
  vm.runInNewContext(rows.join("\n"), {
    ROOT: "", path: { join: (_, file) => file },
    mustContain: capture("include"), mustNotContain: capture("exclude"), mustCount: capture("count"),
  }, { timeout: 1000 });
  assert.equal(cases.length, 268);
  const digest = createHash("sha256").update(JSON.stringify(cases.sort())).digest("hex");
  assert.equal(digest, "a9ee990d8b128318521cd08d0ae5ade2906f646dbd07b25276f2c1d53a8e69cb",
    "check-all literal contracts changed");
  const sources = new Map();
  for (const [type, file, needle, n] of cases) {
    if (!sources.has(file)) sources.set(file, read(file));
    const count = sources.get(file).split(needle).length - 1;
    assert.ok(type === "include" ? count > 0 : count === (n ?? 0), file + " " + type + " " + needle);
  }
  console.log("[batch1] check-all literals: 246 required, 19 forbidden, 3 counts PASS");
}

function walletExamples() {
  const credit = (userId, remaining, at = 1) => ({ identity: { userId }, remaining, at, accounts: [{}] });
  const readings = new Map([
    ["a", credit(7, 100)], ["b", credit("7", 90)], ["c", credit("7", 130)],
    ["d", credit(undefined, 10)], ["e", credit(undefined, 10)],
    ["f", { ...credit("7", 500, 2), stale: true }], ["g", { ...credit("8", 9), syntheticBalance: true }],
  ]);
  const routes = [...readings.keys()].map(key => ({ key, kind: key === "c" ? "different" : "same" }));
  const copy = structuredClone(readings);
  const summary = summarizeCredits(routes, readings);
  assert.equal(summary.total, 240);
  assert.deepEqual([...summary.counted], ["b", "c", "d", "e"]);
  assert.equal(summary.balanceOwners.get("a"), "b");
  assert.equal(summary.balanceOwners.get("f"), "b");
  assert.deepEqual(summary.accounts.map(a => a.route), ["b", "c", "d", "e"]);
  assert.deepEqual(readings, copy);
  readings.set("a", credit(7, 125, 3));
  assert.equal(summarizeCredits(routes, readings).total, 275);
  console.log("[batch1] wallet grouping, ties, stale readings and immutability PASS");
}

function panelExamples() {
  for (const kind of ["dumate", "xiaohuanxiong", "codearts", "lingxi"]) {
    const channel = { kind, id: kind, displayName: kind };
    const status = (checkin, extra) => hub.normalizeChannel(channel, { status: "signed-in", checkin }, extra).checkin;
    assert.equal(status({ claimable: true }).state, "claimable");
    assert.equal(status({ checkedIn: true, claimable: true }).state, "done");
    assert.equal(status({ claimedToday: true }).state, "done");
    assert.equal(status({ supported: false, claimable: true }).state, "unsupported");
    assert.equal(status(undefined).state, "unknown");
    assert.equal(status({}, { claim: { state: "claimed" } }).state, "claimed");
    assert.equal(status({}, { claim: { state: "already-claimed" } }).state, "done");
    assert.equal(status({}, { claim: { state: "failed" } }).state, "failed");
    const claim = payload => hub.normalizeClaim(channel, payload);
    assert.equal(claim({ state: "claimed", note: "first", message: "second" }).note, "first");
    assert.equal(claim({ claim: { state: "claimed" } }).state, "claimed");
    assert.equal(claim({ state: "already-claimed" }).state, "done");
    assert.equal(claim({ state: "failed", note: "x".repeat(320) }).note.length, 300);
    assert.equal(claim({ state: "disabled" }).state, "unavailable");
    assert.equal(claim({ state: "manual-required" }).state, "manual");
    assert.equal(claim({ state: "retryable", retryAt: 77 }).retryAt, 77);
    assert.equal(claim(null).state, "failed");
    assert.equal(hub.normalizeClaim(channel, undefined, Error("offline")).state, "failed");
  }
  console.log("[batch1] panel: DuMate, Xiaohuanxiong, CodeArts and Lingxi status + claims PASS");
}

export async function check(env) {
  walletExamples();
  panelExamples();
  await settings(env);
  persistence(env);
  paths(env);
  types();
  anchors();
}
