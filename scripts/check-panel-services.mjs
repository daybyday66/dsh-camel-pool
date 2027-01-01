#!/usr/bin/env node
/**
 * 面板后端服务与驱动管理单测（check-panel-services）。
 * 全程隔离在临时 DSH_HOME 与本机回环假服务，零外网调用、零跳过。
 */
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { installHostDeps } from "./_paths.mjs";
import { listenForBrowser } from "../lib/shared/browser-loopback.js";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";
import { findLayerViolations } from "./check-imports.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "camel-panel-services-"));
const authDir = join(home, "connect-auth");
mkdirSync(authDir, { recursive: true });
process.env.DSH_HOME = home;
if (process.env.DSH_HOST_DEPS_DIR) installHostDeps();
else installHostDepsStub({ force: true });

const { configureDshHome } = await import("../lib/shared/dsh-home.js");
configureDshHome(home);

const {
  readRegistry, registryPath, writeRegistry,
} = await import("../lib/channel-registry.js");
const { encodeChannelCredential, validateChannelCreate } = await import("../lib/drivers/channel-codecs.js");
const { updateAccount } = await import("../lib/drivers/channel-admin.js");
const { normalizeClaim } = await import("../lib/drivers/channel-status.js");
const { checkinOf, claimPayload } = await import("../lib/drivers/checkin-status.js");
const { bailianRoute, createBailianCreditsReader } = await import("../lib/drivers/bailian.js");
const { resetCustomCreditsCache } = await import("../lib/drivers/custom-credits.js");
const { createCustomRoute } = await import("../lib/providers/pool/custom-routes.js");
const { apply: applyPool, POOL_BREAKERS_PATH } = await import("../lib/providers/pool/index.js");
const {
  HUB_DEFAULTS, HUB_SECTION, HUB_SETTINGS_NS, hubPreferences, preferenceFieldTypes,
} = await import("../lib/core/panel-preferences.js");
const { registerPanel } = await import("../lib/panel.js");
const { breakerReport, clearBreakers, noteRouteFailure } = await import("../lib/core/circuit-breaker.js");
const { credits, invalidatePoolCredits, refreshPoolCredits } = await import("../lib/core/credits-service.js");
const { registerPoolRoute } = await import("../lib/core/route-registry.js");
const { autoClaim, dayKeyOf, noteClaimOutcome, observeClaimOutcome, readRetryDoc, runCheckinRetrySweep } = await import("../lib/core/checkin.js");
const { readProbe } = await import("../lib/core/loopback.js");
const { probeChannel } = await import("../lib/core/channel-probes.js");
const { RETRY_FILE } = await import("../lib/state/migrations.js");
const { logPoolEvent, setPoolEventObserver } = await import("../lib/state/route-log.js");
const {
  HUB_AUTH_ROUTE, HUB_CHECKIN_ROUTE, HUB_STATUS_ROUTE, registerHubRoutes,
} = await import("../lib/panel/router.js");
const {
  assembleCheckinReceipt, checkin, runCheckinRetry, scheduleCheckinRetry, summarizeClaims,
} = await import("../lib/panel/services/checkin.js");
const {
  saveModels, saveSettings, settingsPatch, settingsWhitelist,
} = await import("../lib/panel/services/settings.js");
const {
  USAGE_TIMEZONE, projectUsageDocument, projectUsageTrend, projectUsageWindows,
  shanghaiDayKey, shanghaiWeekStart, shiftShanghaiDay, usage,
} = await import("../lib/panel/services/usage.js");
const {
  flushUsage, recordUsageEvent, resolvePlatformMeta, usageDocument, usageLedgerSnapshot,
} = await import("../lib/shared/usage.js");

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`[panel-services] ok: ${name}`);
}

function makeMockRouter(deps, port = 3079) {
  const routes = new Map();
  registerHubRoutes({
    effect: (fn) => fn(),
    webServer: {
      register: ({ kind, path, handler }) => {
        routes.set(`${kind}:${path}`, handler);
        return () => {};
      },
    },
  }, deps);
  return async (kind, routePath, method, url, payload, headers = {}) => {
    const handler = routes.get(`${kind}:${routePath}`);
    assert.ok(handler, `missing route ${kind}:${routePath}`);
    const bodyBuf = payload === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(payload));
    const req = Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []);
    Object.assign(req, {
      method,
      url,
      headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", ...headers },
      socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: port },
    });
    let status = 0;
    let raw = "";
    const res = {
      writableEnded: false,
      destroyed: false,
      writeHead(code) { status = code; },
      end(body) { raw = String(body ?? ""); this.writableEnded = true; },
    };
    await handler(req, res);
    return { status, body: raw ? JSON.parse(raw) : undefined };
  };
}

try {
  // ── 0. Static constraint: zero hardcoded channel names in lib/panel/ ──────
  {
    const panelDir = join(ROOT, "lib/panel");
    const forbidden = /\b(workbuddy|trae|qoder|codearts|doubao|dumate|xiaohuanxiong|lingxi|bailian|qiniu|astron)\b/i;
    for (const rel of readdirSync(panelDir, { recursive: true })) {
      if (!String(rel).endsWith(".js")) continue;
      const src = readFileSync(join(panelDir, String(rel)), "utf8");
      const m = forbidden.exec(src);
      assert.equal(m, null, `lib/panel/${rel} contains hardcoded channel name: ${m?.[0]}`);
    }
    ok("static: lib/panel/ has zero hardcoded channel names");
  }

  // ── 1. channel-admin codecs, validation, stray files & rollback ───────────
  {
    // Direct codec validation error codes
    assert.equal(validateChannelCreate("unknown", "foo", {}).error, "unknown-kind");
    assert.equal(validateChannelCreate("custom", "BAD_ID", {}).error, "bad-id");
    assert.equal(validateChannelCreate("codearts", "codearts2", {}).error, "singleton-id");
    assert.equal(validateChannelCreate("trae", "trae-bad", {}).error, "bad-trae-id");
    assert.equal(validateChannelCreate("qoder", "qoder", {}).error, "bad-qoder-id");
    assert.equal(validateChannelCreate("workbuddy", "workbuddy0", {}).error, "bad-workbuddy-id");
    assert.equal(validateChannelCreate("custom", "my-api", { baseUrl: "http://169.254.169.254/latest", models: "m1" }).error, "bad-base-url");
    assert.equal(validateChannelCreate("custom", "my-api", { baseUrl: "https://example.invalid/v1", models: "  ,  " }).error, "empty-models");
    const wbFields = validateChannelCreate("workbuddy", "workbuddy7", { region: "global", followDesktop: true });
    assert.deepEqual(wbFields, { ok: true, fields: { region: "global", followDesktop: true } });

    // Direct credential encoding per driver
    assert.equal(encodeChannelCredential("workbuddy", "   ").error, "empty-secret");
    assert.equal(encodeChannelCredential("workbuddy", "not-json").error, "bad-json");
    assert.equal(encodeChannelCredential("workbuddy", "[]").error, "bad-json");
    assert.equal(encodeChannelCredential("workbuddy", "{}").error, "no-access-token");
    assert.equal(encodeChannelCredential("workbuddy", '{"auth":{"accessToken":"tok"}}').ok, true);
    assert.equal(encodeChannelCredential("trae", '{"userId":"u1"}').ok, true);
    assert.equal(encodeChannelCredential("trae", "not-json").error, "bad-json");
    assert.equal(encodeChannelCredential("qoder", "sk-wrong").error, "not-a-pat");
    assert.equal(encodeChannelCredential("qoder", "pt-abc\r\n").content, "pt-abc\n");
    assert.equal(encodeChannelCredential("custom", "sk-123\r\n").content, "sk-123\n");
    assert.equal(encodeChannelCredential("lingxi", "wps_sid=V02abc; foo=bar").content, "V02abc\n");
    assert.equal(encodeChannelCredential("lingxi", 'wps_sid="V02quoted"; path=/').content, "V02quoted\n");
    assert.equal(encodeChannelCredential("lingxi", "wps_sid='V02single'").content, "V02single\n");
    assert.equal(encodeChannelCredential("lingxi", 'Cookie: a=1; wps_sid="V02hdr"; b=2').content, "V02hdr\n");
    assert.equal(encodeChannelCredential("lingxi", "V02xyz").content, "V02xyz\n");
    assert.equal(encodeChannelCredential("lingxi", "wps_sid=;").error, "bad-wps-sid");
    assert.equal(encodeChannelCredential("lingxi", 'wps_sid=""').error, "bad-wps-sid");
    assert.equal(encodeChannelCredential("lingxi", "foo=bar; baz=1").error, "bad-wps-sid");
    assert.equal(encodeChannelCredential("lingxi", "my_wps_sid=V02fake").error, "bad-wps-sid");
    assert.equal(encodeChannelCredential("codearts", "anything").error, "unsupported-credential");
    ok("channel-codecs: validation and encoding for all drivers");

    // Admin op error codes via updateAccount
    let prefsState = { ...HUB_DEFAULTS };
    let settingsErr = null;
    let modelBroadcasts = 0;
    const settingsSvc = {
      update: async (_ns, patch) => {
        if (settingsErr) throw settingsErr;
        prefsState = { ...prefsState, ...patch };
      },
    };
    const deps = {
      prefs: () => prefsState,
      channels: () => [],
      settingsApi: () => settingsSvc,
      onModelsChanged: () => { modelBroadcasts += 1; },
    };

    writeRegistry([{ id: "wb1", kind: "workbuddy", displayName: "bad" }]); // filtered on read
    writeRegistry([{ id: "workbuddy1", kind: "workbuddy", displayName: "WB1" }]);
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "refresh" } })).body.error, "missing-channel");
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "refresh", channel: "nope" } })).body.error, "unknown-channel");
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "refresh", channel: "workbuddy1" } })).status, 503);
    assert.equal((await updateAccount({ deps: { ...deps, settingsApi: () => undefined }, namespace: HUB_SETTINGS_NS, body: { op: "create", kind: "custom", id: "x", baseUrl: "https://e.invalid/v1", models: "m" } })).status, 503);
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "create", kind: "workbuddy", id: "workbuddy1" } })).status, 409);
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "update", channel: "workbuddy1", displayName: "   " } })).body.error, "empty-display-name");
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "update", channel: "nope", displayName: "X" } })).body.error, "unknown-channel");
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "bogus", channel: "workbuddy1" } })).body.error, "unknown-action");
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { channel: "nope", secret: "x" } })).body.error, "unknown-channel");
    ok("channel-admin: management error codes and guards");

    // Stray credential interception across qoder (.pat & -session.json) and lingxi (.key)
    writeRegistry([]);
    writeFileSync(join(authDir, "qoder5-session.json"), '{"dt":"old"}');
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "create", kind: "qoder", id: "qoder5" } })).status, 409);
    writeFileSync(join(authDir, "lingxi.key"), "V02old\n");
    assert.equal((await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "create", kind: "lingxi", id: "lingxi" } })).status, 409);
    rmSync(join(authDir, "qoder5-session.json"));
    rmSync(join(authDir, "lingxi.key"));
    ok("channel-admin: stray credential interception (qoder session & lingxi key)");

    // Lingxi credential write works end-to-end (no longer rejected as not-a-pat)
    writeRegistry([{ id: "lingxi", kind: "lingxi", displayName: "Lingxi" }]);
    const lxWrite = await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { channel: "lingxi", secret: "wps_sid=V02saved; path=/" } });
    assert.equal(lxWrite.status, 200);
    assert.equal(readFileSync(join(authDir, "lingxi.key"), "utf8"), "V02saved\n");
    ok("channel-admin: lingxi wps_sid credential encoding & atomic write");

    // Delete rollback when settingsApi.update fails (restores multi-file creds + exact registry bytes)
    const wbCred1 = join(authDir, "workbuddy7.json");
    const wbCred2 = join(home, ".workbuddy7-auth.json");
    writeFileSync(wbCred1, '{"auth":{"accessToken":"keep-1"}}\n');
    writeFileSync(wbCred2, '{"auth":{"accessToken":"keep-2"}}\n');
    writeRegistry([
      { id: "workbuddy7", kind: "workbuddy", displayName: "WB7", region: "cn" },
      { id: "api-keep", kind: "custom", displayName: "Keep", baseUrl: "https://e.invalid/v1", apiPath: "/chat/completions", models: ["m1"] },
    ]);
    const origRegBytes = readFileSync(registryPath(), "utf8");
    prefsState = { ...HUB_DEFAULTS, disabledModels: ["workbuddy7/m1", "api-keep/m1"], disabledChannels: ["workbuddy7"], hiddenChannels: ["workbuddy7"] };
    settingsErr = new Error("mock-settings-fail");
    const failDel = await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "delete", channel: "workbuddy7" } });
    assert.equal(failDel.status, 500);
    assert.equal(readFileSync(wbCred1, "utf8"), '{"auth":{"accessToken":"keep-1"}}\n');
    assert.equal(readFileSync(wbCred2, "utf8"), '{"auth":{"accessToken":"keep-2"}}\n');
    assert.equal(readFileSync(registryPath(), "utf8"), origRegBytes);
    assert.ok(readRegistry().channels.some((c) => c.id === "workbuddy7"));
    assert.equal(modelBroadcasts, 0);
    assert.ok(!readdirSync(authDir).some((n) => n.includes(".bak-del-")));
    ok("channel-admin: delete rolls back multi-file creds and exact registry on settings failure");

    // Successful delete cleans up creds, registry, prefs, backups, and broadcasts once
    settingsErr = null;
    const okDel = await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "delete", channel: "workbuddy7" } });
    assert.equal(okDel.status, 200);
    assert.equal(existsSync(wbCred1), false);
    assert.equal(existsSync(wbCred2), false);
    assert.equal(readRegistry().channels.some((c) => c.id === "workbuddy7"), false);
    assert.deepEqual(prefsState.disabledModels, ["api-keep/m1"]);
    assert.deepEqual(prefsState.disabledChannels, []);
    assert.deepEqual(prefsState.hiddenChannels, []);
    assert.equal(modelBroadcasts, 1);
    assert.ok(!readdirSync(authDir).some((n) => n.includes(".bak-del-")));
    ok("channel-admin: successful delete cleans creds, prefs, backups and notifies once");

    // Router /auth endpoint exposes userId and propagates create error
    const callRouter = makeMockRouter(deps);
    const badCreate = await callRouter("exact", HUB_AUTH_ROUTE, "POST", HUB_AUTH_ROUTE, { op: "create", kind: "custom", id: "bad", baseUrl: "ftp://bad", models: "m1" });
    assert.equal(badCreate.status, 400);
    assert.equal(badCreate.body.error, "bad-base-url");
    ok("channel-admin: router integration returns 400 on invalid create");

    // P1-5: restoreRegistry cleans up .restore-*.tmp when renameSync throws
    {
      const failRegCred = join(authDir, "workbuddy8.json");
      writeFileSync(failRegCred, '{"auth":{"accessToken":"keep-8"}}\n');
      writeRegistry([{ id: "workbuddy8", kind: "workbuddy", displayName: "WB8", region: "cn" }]);
      settingsErr = new Error("mock-settings-fail-tmp");
      const origRename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (String(from).includes(".restore-")) throw new Error("mock-restore-rename-fail");
        return origRename(from, to);
      };
      syncBuiltinESMExports();
      try {
        const res = await updateAccount({ deps, namespace: HUB_SETTINGS_NS, body: { op: "delete", channel: "workbuddy8" } });
        assert.equal(res.status, 500);
      } finally {
        fs.renameSync = origRename;
        syncBuiltinESMExports();
        settingsErr = null;
      }
      assert.ok(!readdirSync(home).some((n) => n.includes(".restore-")), "no .restore-*.tmp leaked");
      assert.equal(readFileSync(failRegCred, "utf8"), '{"auth":{"accessToken":"keep-8"}}\n');
      assert.ok(readRegistry().channels.some((c) => c.id === "workbuddy8"));
      rmSync(failRegCred);
      ok("channel-admin: restoreRegistry cleans up .restore-*.tmp on renameSync failure");
    }

    // P1-5: concurrent disable/disable/saveSettings and failing delete/create share one serial queue
    {
      writeRegistry([
        { id: "workbuddy1", kind: "workbuddy", displayName: "WB1", region: "cn" },
        { id: "workbuddy2", kind: "workbuddy", displayName: "WB2", region: "cn" },
        { id: "workbuddy3", kind: "workbuddy", displayName: "WB3", region: "cn" },
      ]);
      prefsState = { ...HUB_DEFAULTS, disabledChannels: [], disabledModels: [], hiddenChannels: [] };
      let active = 0;
      let maxActive = 0;
      let failDeleteUpdate = false;
      const serialApi = {
        update: async (_ns, patch) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 15));
          try {
            if (failDeleteUpdate) {
              failDeleteUpdate = false;
              throw new Error("serial-delete-fail");
            }
            prefsState = { ...prefsState, ...patch };
          } finally {
            active -= 1;
          }
        },
      };
      const serialDeps = {
        prefs: () => prefsState,
        channels: () => [],
        settingsApi: () => serialApi,
        onModelsChanged: () => {},
      };
      await Promise.all([
        updateAccount({ deps: serialDeps, namespace: HUB_SETTINGS_NS, body: { op: "disable", channel: "workbuddy1" } }),
        updateAccount({ deps: serialDeps, namespace: HUB_SETTINGS_NS, body: { op: "disable", channel: "workbuddy2" } }),
        saveSettings(serialDeps, serialApi, { poolCostFirst: true }),
      ]);
      assert.equal(maxActive, 1, "settings writes must execute strictly serially");
      assert.deepEqual([...prefsState.disabledChannels].sort(), ["workbuddy1", "workbuddy2"]);
      assert.equal(prefsState.poolCostFirst, true);

      failDeleteUpdate = true;
      const [delRes, createRes] = await Promise.all([
        updateAccount({ deps: serialDeps, namespace: HUB_SETTINGS_NS, body: { op: "delete", channel: "workbuddy3" } }),
        updateAccount({
          deps: serialDeps,
          namespace: HUB_SETTINGS_NS,
          body: { op: "create", kind: "custom", id: "new-one", baseUrl: "https://example.invalid/v1", models: "m1" },
        }),
      ]);
      assert.equal(delRes.status, 500);
      assert.equal(createRes.status, 200);
      const finalIds = readRegistry().channels.map((c) => c.id);
      assert.ok(finalIds.includes("workbuddy3"), "failed delete restored workbuddy3");
      assert.ok(finalIds.includes("new-one"), "concurrent create preserved new-one");
      ok("channel-admin + settings: shared serial queue prevents lost updates & rollback clobber");
    }
  }

  // ── 2. checkin service: scheduling, confirm, interactive, 410105, retry cap ─
  {
    const hits = [];
    let dmStatus = { status: "signed-in", checkin: { supported: true, claimable: true, checkedIn: false } };
    let dmSubmit;
    let xhxPostBody = null;
    const xhxCh = { id: "xiaohuanxiong", kind: "xiaohuanxiong", displayName: "小浣熊",
      statusPath: "/plugins/dsh-connect/xiaohuanxiong/status", checkinPath: "/plugins/dsh-connect/xiaohuanxiong/checkin" };
    let xhxCheckin = { checkedIn: false, claimable: true };
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        hits.push({ method: req.method, url: req.url, interactive: req.headers["x-camel-interactive"], body: raw });
        res.writeHead(200, { "content-type": "application/json" });
        if (req.url === "/plugins/dsh-connect/dumate/status" && req.method === "GET") {
          return res.end(JSON.stringify(dmStatus));
        }
        if (req.url === "/plugins/dsh-connect/dumate/checkin" && req.method === "GET") {
          return res.end(JSON.stringify(dmStatus.checkin));
        }
        if (req.url === "/plugins/dsh-connect/dumate/checkin" && req.method === "POST") {
          if (dmSubmit) return res.end(JSON.stringify(dmSubmit()));
          // Raw 410105 response without pre-mapped state
          return res.end(JSON.stringify({ result: { code: 410105, success: false, message: "请更新成最新版本" } }));
        }
        if (req.url === xhxCh.statusPath && req.method === "GET") {
          return res.end(JSON.stringify({ status: "signed-in", checkin: xhxCheckin }));
        }
        if (req.url === xhxCh.checkinPath && req.method === "POST") {
          xhxPostBody = raw ? JSON.parse(raw) : null;
          if (xhxPostBody?.action === "prepare") {
            return res.end(JSON.stringify({ state: "manual-required", challengeId: "cid-1", message: "需验证" }));
          }
          if (xhxPostBody?.action === "complete") {
            return res.end(JSON.stringify({ state: "claimed", message: "+300" }));
          }
          return res.end(JSON.stringify({ state: "manual-required", message: "需交互验证" }));
        }
        if (req.url === "/plugins/dsh-trae-connect/checkin" && req.method === "POST") {
          return res.end(JSON.stringify({ state: "retryable", message: "窗口未开" }));
        }
        res.end(JSON.stringify({ state: "unsupported" }));
      });
    });
    await listenForBrowser(server);
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    try {
      // Raw DuMate 410105 → manual-required → manual, zero breaker trip
      clearBreakers();
      const dmCh = { id: "dumate", kind: "dumate", displayName: "DuMate", statusPath: "/plugins/dsh-connect/dumate/status", checkinPath: "/plugins/dsh-connect/dumate/checkin" };
      const rawDmPayload = { result: { code: 410105, message: "需桌面端" } };
      assert.equal(claimPayload(rawDmPayload, "dumate").state, "manual-required");
      assert.equal(checkinOf("dumate", { status: "signed-in" }, { claim: rawDmPayload }).state, "manual");
      const raw410105 = normalizeClaim(dmCh, rawDmPayload);
      assert.equal(raw410105.state, "manual");
      const retryFileRaw = join(home, RETRY_FILE);
      writeFileSync(retryFileRaw, JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
      observeClaimOutcome(dmCh, rawDmPayload);
      assert.equal(readRetryDoc().days[dayKeyOf()]?.dumate?.state, "attempted");
      const post410105 = await checkin({ prefs: () => ({ disabledChannels: [] }), channels: () => [dmCh] }, { base, interactive: false, channel: dmCh });
      assert.equal(post410105.state, "manual");
      assert.deepEqual(breakerReport(), []);
      ok("checkin: DuMate 410105 maps consistently in claimPayload/checkinOf/normalizeClaim/observeClaimOutcome");

      // 本机账本仅按路由记，用户换号后不能把旧账号的 done 盖在实时返回之上。
      observeClaimOutcome(dmCh, { state: "already-claimed" });
      const liveDm = () => probeChannel(dmCh, { base, autoCheckin: true });
      hits.length = 0;
      assert.equal((await liveDm()).checkin.state, "manual");
      assert.equal(hits.filter(x => x.method === "POST").length, 1);
      dmStatus.checkin = { checkedIn: false, claimable: false };
      assert.equal((await liveDm()).checkin.state, "unknown");
      dmStatus.checkin = { checkedIn: true, claimable: false };
      assert.equal((await liveDm()).checkin.state, "done");
      assert.equal(hits.filter(x => x.method === "POST").length, 1, "状态不明和已签都不提交");
      dmStatus.checkin = { checkedIn: false, claimable: true };
      ok("checkin: current DuMate status supersedes a prior account receipt; unknown stays read-only");

      // Disabled channel skipped in single and batch checkin
      const hitsBeforeDisabled = hits.length;
      const disabledSingle = await checkin({ prefs: () => ({ disabledChannels: ["dumate"] }), channels: () => [dmCh] }, { base, interactive: false, channel: dmCh });
      assert.equal(disabledSingle.state, "unsupported");
      assert.equal(disabledSingle.note, "渠道已禁用");
      const disabledBatch = await checkin({ prefs: () => ({ disabledChannels: ["dumate"] }), channels: () => [dmCh] }, { base, interactive: false });
      assert.equal(disabledBatch.results[0].state, "unsupported");
      assert.equal(disabledBatch.summary.unsupported, 1);
      assert.equal(hits.length, hitsBeforeDisabled);
      ok("checkin: disabled channel short-circuits without network call");

      // Receipt assembly
      const receipt = assembleCheckinReceipt([
        { state: "claimed" }, { state: "done" }, { state: "manual" },
        { state: "unsupported" }, { state: "unavailable" }, { state: "signed-out" }, { state: "failed" },
      ]);
      assert.deepEqual(receipt.summary, { total: 7, claimed: 1, done: 1, manual: 1, unsupported: 1, unavailable: 2, failed: 1 });
      assert.deepEqual(summarizeClaims(receipt.results), receipt.summary);
      ok("checkin: assembleCheckinReceipt and summarizeClaims match");

      // Read-only confirm & interactive verification via router
      writeRegistry([
        { id: "dumate", kind: "dumate", displayName: "DuMate" },
        { id: "xiaohuanxiong", kind: "xiaohuanxiong", displayName: "小浣熊" },
        { id: "trae", kind: "trae", displayName: "Trae" },
      ]);
      const callRouter = makeMockRouter({
        prefs: () => ({ ...HUB_DEFAULTS, disabledChannels: [] }),
        channels: () => [
          { id: "dumate", kind: "dumate", displayName: "DuMate", statusPath: "/plugins/dsh-connect/dumate/status", checkinPath: "/plugins/dsh-connect/dumate/checkin" },
          xhxCh,
        ],
        settingsApi: () => ({ update: async () => {} }),
      }, port);
      const badConfirmBare = await callRouter("prefix", HUB_CHECKIN_ROUTE, "POST", `${HUB_CHECKIN_ROUTE}?confirm=1`, undefined);
      assert.equal(badConfirmBare.status, 400);
      assert.equal(badConfirmBare.body.error, "bad-confirm-target");
      const badConfirmTrae = await callRouter("prefix", HUB_CHECKIN_ROUTE, "POST", `${HUB_CHECKIN_ROUTE}/trae?confirm=1`, undefined);
      assert.equal(badConfirmTrae.status, 400);
      assert.equal(badConfirmTrae.body.error, "bad-confirm-target");
      hits.length = 0;
      dmStatus.checkin = { checkedIn: false, claimable: true, message: "待确认" };
      const confirmPending = await callRouter("prefix", HUB_CHECKIN_ROUTE, "POST", `${HUB_CHECKIN_ROUTE}/dumate?confirm=1`, undefined);
      assert.equal(confirmPending.status, 200);
      assert.equal(confirmPending.body.state, "manual");
      assert.equal(hits.every((h) => h.method === "GET"), true);
      dmStatus.checkin = { checkedIn: true };
      credits.set(dmCh.id, { remaining: 1 });
      const confirmDone = await callRouter("prefix", HUB_CHECKIN_ROUTE, "POST", `${HUB_CHECKIN_ROUTE}/dumate?confirm=1`, undefined);
      assert.equal(confirmDone.body.state, "done");
      assert.equal(credits.has(dmCh.id), false, "确认成功后不得保留旧余额");
      assert.equal(hits.every((h) => h.method === "GET"), true);
      ok("checkin: read-only confirm enforces capability and uses GET only");

      // Interactive verification prepare & complete
      const badVerify = await callRouter("prefix", HUB_CHECKIN_ROUTE, "POST", `${HUB_CHECKIN_ROUTE}/xiaohuanxiong`, { action: "invalid" }, { "x-camel-interactive": "1" });
      assert.equal(badVerify.status, 400);
      assert.equal(badVerify.body.error, "bad-verification");
      const batchInteractive = await callRouter("exact", HUB_CHECKIN_ROUTE, "POST", HUB_CHECKIN_ROUTE, undefined, { "x-camel-interactive": "1" });
      assert.equal(batchInteractive.status, 200);
      assert.equal(batchInteractive.body.summary.manual, 2);
      const xhxPrepare = batchInteractive.body.results.find((r) => r.id === "xiaohuanxiong");
      assert.equal(xhxPrepare.challengeId, "cid-1");
      assert.deepEqual(xhxPostBody, { action: "prepare" });
      const completeRes = await callRouter("prefix", HUB_CHECKIN_ROUTE, "POST", `${HUB_CHECKIN_ROUTE}/xiaohuanxiong`, { action: "complete", challengeId: "cid-1", captchaParam: "p" }, { "x-camel-interactive": "1" });
      assert.equal(completeRes.status, 200);
      assert.equal(completeRes.body.state, "claimed");
      assert.deepEqual(xhxPostBody, { action: "complete", challengeId: "cid-1", captchaParam: "p" });
      ok("checkin: interactive verification prepare and complete flows");

      // Same-day 24-attempt cap & cross-day UTC+8 rollover
      const retryFile = join(home, RETRY_FILE);
      const traeCh = { id: "trae", kind: "trae", displayName: "Trae", statusPath: "/plugins/dsh-trae-connect/status", checkinPath: "/plugins/dsh-trae-connect/checkin" };
      writeFileSync(retryFile, JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
      for (let i = 0; i < 24; i += 1) {
        observeClaimOutcome(traeCh, { state: "retryable", message: "try-" + i });
      }
      const after24 = JSON.parse(readFileSync(retryFile, "utf8"));
      const today = dayKeyOf();
      assert.equal(after24.pending.trae, undefined);
      assert.equal(after24.days[today].trae.state, "exhausted");
      assert.equal(after24.days[today].trae.attempts, 24);
      hits.length = 0;
      await runCheckinRetry({ prefs: () => ({ autoCheckin: true, disabledChannels: [] }), channels: () => [traeCh] });
      assert.equal(hits.length, 0, "exhausted channel must not be retried again today");
      // Pre-existing today entry with attempts=24 on disk is promoted to exhausted
      writeFileSync(retryFile, JSON.stringify({
        version: 1, updatedAt: "", days: {},
        pending: { trae: { id: "trae", kind: "trae", day: today, attempts: 24, nextAt: 0, lastAt: new Date().toISOString() } },
      }));
      assert.equal(readRetryDoc().days[today].trae.state, "exhausted");
      assert.equal(readRetryDoc().pending.trae, undefined);
      // Corrupted today entries with missing/non-numeric attempts are deleted WITHOUT exhausting today
      writeFileSync(retryFile, JSON.stringify({
        version: 1, updatedAt: "", days: {},
        pending: {
          "corrupt-undef": { id: "corrupt-undef", kind: "trae", day: today, nextAt: 0, lastAt: new Date().toISOString() },
          "corrupt-str": { id: "corrupt-str", kind: "trae", day: today, attempts: "bad", nextAt: 0, lastAt: new Date().toISOString() },
        },
      }));
      const cleanCorrupt = readRetryDoc();
      assert.equal(cleanCorrupt.pending["corrupt-undef"], undefined);
      assert.equal(cleanCorrupt.pending["corrupt-str"], undefined);
      assert.equal(cleanCorrupt.days[today]?.["corrupt-undef"], undefined);
      assert.equal(cleanCorrupt.days[today]?.["corrupt-str"], undefined);
      // In-loop guard skips channels transitioned mid-sweep to exhausted (retry) or attempted (non-retry)
      writeFileSync(retryFile, JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
      const dmSweepCh = { id: "dm-sweep", kind: "dumate", displayName: "DM", statusPath: "/plugins/dsh-connect/dumate/status", checkinPath: "/plugins/dsh-connect/dumate/checkin" };
      const qdSweepCh = { id: "qd-sweep", kind: "trae", displayName: "QD", statusPath: "/plugins/dsh-trae-connect/status", checkinPath: "/plugins/dsh-trae-connect/checkin" };
      const origProbeHits = [];
      let mutateBeforeLoop = true;
      const sweepServer = http.createServer((req, res) => {
        origProbeHits.push(req.url);
        res.writeHead(200, { "content-type": "application/json" });
        if (mutateBeforeLoop) {
          mutateBeforeLoop = false;
          // Transition dmSweepCh -> attempted and qdSweepCh -> exhausted before loop reaches them
          observeClaimOutcome(dmSweepCh, { result: { code: 410105 } });
          for (let i = 0; i < 24; i += 1) observeClaimOutcome(qdSweepCh, { state: "retryable" });
        }
        res.end(JSON.stringify({ state: "already-claimed" }));
      });
      await listenForBrowser(sweepServer);
      try {
        const triggerCh = { id: "wb-first", kind: "workbuddy", displayName: "WB0", statusPath: "/plugins/dsh-workbuddy-connect/1/status", checkinPath: "/plugins/dsh-workbuddy-connect/1/checkin" };
        const { fanoutOptions } = await import("../lib/core/loopback.js");
        fanoutOptions({ headers: { host: `127.0.0.1:${sweepServer.address().port}` }, socket: { localAddress: "127.0.0.1", localPort: sweepServer.address().port } });
        await runCheckinRetrySweep({
          prefs: () => ({ autoCheckin: true, disabledChannels: [] }),
          channels: () => [triggerCh, dmSweepCh, qdSweepCh],
        });
        assert.deepEqual(origProbeHits, [triggerCh.checkinPath]);
      } finally {
        sweepServer.close();
        sweepServer.closeAllConnections();
      }
      // Re-seed retryFile with trae exhausted for probeChannel check below
      writeFileSync(retryFile, JSON.stringify({
        version: 1, updatedAt: "", days: { [today]: { trae: { state: "exhausted", at: new Date().toISOString(), attempts: 24 } } },
        pending: {},
      }));
      // probeChannel with autoCheckin skips exhausted channel
      const probeRes = await probeChannel(traeCh, { base, autoCheckin: true });
      assert.notEqual(probeRes.checkin?.state, "claimed");
      // Cross-day rollover: yesterday's pending (even attempts=24) is purged WITHOUT exhausting today
      const RealDate = globalThis.Date;
      const tomorrowMs = RealDate.parse(today + "T16:00:00.000Z"); // 00:00 UTC+8 next day
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [tomorrowMs])); }
        static now() { return tomorrowMs; }
      };
      try {
        const nextDoc = readRetryDoc();
        assert.equal(nextDoc.pending.trae, undefined);
        assert.equal(nextDoc.days[dayKeyOf()], undefined);
        // autoCheckin: false does nothing
        hits.length = 0;
        await runCheckinRetrySweep({ prefs: () => ({ autoCheckin: false, disabledChannels: [] }), channels: () => [traeCh] });
        assert.equal(hits.length, 0);
      } finally {
        globalThis.Date = RealDate;
      }
      // Schedule lifecycle registers disposer cleanly
      const effects = [];
      scheduleCheckinRetry({ effect: (fn) => effects.push(fn()) }, { prefs: () => ({ autoCheckin: false }), channels: () => [] });
      assert.equal(effects.length, 1);
      // 前一晚发出的请求跨日返回，不能把新一天标成已签或尝试过。下一轮应可正常首次领取。
      const { fanoutOptions } = await import("../lib/core/loopback.js");
      fanoutOptions({ headers: { host: `127.0.0.1:${port}` }, socket: { localAddress: "127.0.0.1", localPort: port } });
      const deps = { prefs: () => ({ autoCheckin: true, disabledChannels: [] }), channels: () => [dmCh] };
      let clock = tomorrowMs - 200;
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [clock])); }
        static now() { return clock; }
      };
      try {
        dmSubmit = () => { clock = tomorrowMs + 300; return { state: "failed", message: "日期已变化" }; };
        hits.length = 0;
        await runCheckinRetrySweep(deps);
        assert.equal(hits.length, 1, "before midnight");
        assert.equal(readRetryDoc().days[dayKeyOf()]?.dumate, undefined, "late response must not consume the next day");
        dmSubmit = () => ({ state: "claimed" });
        await Promise.all([runCheckinRetrySweep(deps), runCheckinRetrySweep(deps)]);
        await runCheckinRetrySweep(deps);
        assert.equal(hits.length, 2, "only one first claim in the new day");
        assert.equal(readRetryDoc().days[dayKeyOf()]?.dumate?.state, "done");
      } finally {
        globalThis.Date = RealDate;
        effects[0]?.();
      }
      ok("checkin: overnight DuMate responses cannot suppress the next automatic check-in");
      ok("checkin: 24-attempt cap, exhausted promotion, cross-day rollover & scheduler cleanup");
      // 启动后一直没有打开过面板，或面板已闲置超过宿主回环凭据的有效期。
      const { clearLoopback, freshCachedLoopbackHeaders } = await import("../lib/core/loopback.js");
      const { buildDumateRouteSpec } = await import("../lib/providers/dumate/index.js");
      const dmRoute = buildDumateRouteSpec();
      const hasHook = typeof dmRoute.claimCheckin === "function";
      const savedPort = process.env.DSH_PORT;
      const savedURL = process.env.DSH_WEB_URL;
      delete process.env.DSH_PORT;
      delete process.env.DSH_WEB_URL;
      clearLoopback();
      let direct = 0;
      const calls = [];
      dmRoute.claimCheckin = async (...args) => {
        direct++;
        calls.push(args);
        return { state: "claimed", credited: 300 };
      };
      const off = registerPoolRoute(dmRoute);
      const stops = [];
      scheduleCheckinRetry({ effect: fn => stops.push(fn()) }, { prefs: () => ({ autoCheckin: false }), channels: () => [] });
      try {
        writeFileSync(retryFile, JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
        hits.length = 0;
        await runCheckinRetrySweep({ ...deps, prefs: () => ({ autoCheckin: false }) });
        await runCheckinRetrySweep({ ...deps, prefs: () => ({ autoCheckin: true, disabledChannels: ["dumate"] }) });
        await runCheckinRetrySweep({ ...deps, channels: () => [{ ...dmCh, disabled: true }] });
        assert.equal(direct, 0, "disabled routes and auto check-in preference must be respected");
        await Promise.all([runCheckinRetrySweep(deps), runCheckinRetrySweep(deps)]);
        await runCheckinRetrySweep(deps);
        assert.equal(direct, 1, "mounted driver handles check-in before the first panel request");
        assert.ok(hasHook, "production driver must expose the same hook");
        assert.equal(readRetryDoc().days[dayKeyOf()]?.dumate?.state, "done");
        fanoutOptions({ headers: { host: `127.0.0.1:${port}`, cookie: "fixture=session" },
          socket: { localAddress: "127.0.0.1", localPort: port, remoteAddress: "127.0.0.1" } });
        assert.ok(freshCachedLoopbackHeaders().cookie);
        clock = tomorrowMs + 13 * 3600000;
        globalThis.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [clock])); }
          static now() { return clock; }
        };
        assert.deepEqual(freshCachedLoopbackHeaders(), {});
        await runCheckinRetrySweep(deps);
        assert.equal(direct, 2);
        assert.deepEqual(calls, [[], []], "host headers never enter the provider");
        assert.equal(hits.length, 0, "no HTTP call to the host");
        clock += 86400000;
        let checks = 0;
        await runCheckinRetrySweep({ ...deps, prefs: () => ({ autoCheckin: ++checks === 1 }) });
        assert.equal(direct, 2, "respect preferences changed during a sweep");
        dmRoute.claimCheckin = async () => {
          off();
          return { state: "claimed" };
        };
        await runCheckinRetrySweep(deps);
        assert.equal(readRetryDoc().days[dayKeyOf()]?.dumate, undefined, "do not write back after a driver was removed");
      } finally {
        globalThis.Date = RealDate;
        off();
        dmRoute.dispose();
        for (const stop of stops) stop?.();
        clearLoopback();
        if (savedPort !== undefined) process.env.DSH_PORT = savedPort;
        if (savedURL !== undefined) process.env.DSH_WEB_URL = savedURL;
      }
      ok("checkin: mounted DuMate driver works without an open panel or cached host authorization");

      await import("./check-workbuddy-checkin.mjs");
      const workSlots = [1, 2].map(n => ({ id: "workbuddy" + n, kind: "workbuddy", displayName: "WB" + n }));
      const receipts = [];
      const cleanups = [];
      const wbDeps = { channels: () => workSlots, prefs: () => ({ autoCheckin: true, disabledChannels: [] }) };
      const remove = workSlots.map(slot => registerPoolRoute({
        key: "workbuddy:" + slot.id, channelId: slot.id, kind: slot.kind,
        chatUrl: () => "http://127.0.0.1:1", token: () => "fixture", models: () => [],
        claimCheckin: async active => {
          assert.equal(active(), true);
          receipts.push(slot.id);
          return { state: "already-claimed" };
        },
      }));
      scheduleCheckinRetry({ effect: fn => cleanups.push(fn()) }, { prefs: () => ({ autoCheckin: false }), channels: () => [] });
      try {
        writeFileSync(retryFile, JSON.stringify({ version: 1, updatedAt: "", days: {}, pending: {} }));
        await runCheckinRetrySweep({ ...wbDeps, prefs: () => ({ autoCheckin: true, disabledChannels: ["workbuddy2"] }) });
        assert.deepEqual(receipts, ["workbuddy1"]);
        await Promise.all(Array.from({ length: 8 }, () => runCheckinRetrySweep(wbDeps)));
        assert.deepEqual(receipts, ["workbuddy1", "workbuddy2"]);
        const before = readRetryDoc().days[dayKeyOf()];
        assert.deepEqual(workSlots.map(c => before[c.id].state), ["done", "done"]);
        observeClaimOutcome(workSlots[0], { state: "failed", message: "connection reset" });
        assert.deepEqual(readRetryDoc().days[dayKeyOf()], before, "late transport failure must preserve a confirmed receipt");
        observeClaimOutcome(workSlots[1], { state: "signed-out" });
        assert.equal(readRetryDoc().days[dayKeyOf()].workbuddy2.state, "attempted");
        assert.equal(readRetryDoc().days[dayKeyOf()].workbuddy1.state, "done");
      } finally {
        remove.forEach(dispose => dispose());
        cleanups.forEach(dispose => dispose());
      }
      ok("checkin: isolated WorkBuddy accounts, direct sweeps and stable same-day receipts");

      // 小浣熊后台只核对官方状态，不能从回环 HTTP 启动验证或领取。
      const xhxPrefs = { autoCheckin: true, disabledChannels: [] };
      const xhxDeps = { channels: () => [xhxCh], prefs: () => xhxPrefs };
      const sweep = () => runCheckinRetrySweep(xhxDeps);
      const row = () => readRetryDoc().days[dayKeyOf()]?.[xhxCh.id];
      const xhxStops = [];
      const start = () => scheduleCheckinRetry({ effect: fn => xhxStops.push(fn()) }, xhxDeps);
      const callbacks = [];
      let creditReads = 0;
      let reply = () => ({ state: "manual-required" });
      const route = {
        key: xhxCh.id, channelId: xhxCh.id, kind: xhxCh.kind,
        chatUrl: () => "http://127.0.0.1:1", token: () => "fixture", models: () => [],
        credits: async () => { creditReads++; return { remaining: 300 }; },
        claimCheckin: async active => {
          callbacks.push(active());
          return reply(active);
        },
      };
      let unmount;
      try {
        clock = tomorrowMs - 3 * 3600000;
        globalThis.Date = class extends RealDate {
          constructor(...args) { super(...(args.length ? args : [clock])); }
          static now() { return clock; }
        };
        const legacy = JSON.stringify({ version: 1, updatedAt: "", pending: {},
          days: { [dayKeyOf()]: { [xhxCh.id]: { state: "attempted", at: new Date().toISOString() } } } });
        writeFileSync(retryFile, legacy);
        hits.length = 0;
        fanoutOptions({ headers: { host: `127.0.0.1:${port}` }, socket: { localAddress: "127.0.0.1", localPort: port } });
        await sweep();
        assert.equal(hits.length, 0, "an unmounted channel cannot fall back to the panel API");
        clearLoopback();
        delete process.env.DSH_PORT;
        delete process.env.DSH_WEB_URL;
        unmount = registerPoolRoute(route);
        start();
        assert.equal((await autoClaim(xhxCh, { mounted: route })).state, "unavailable", "no direct auto claim without an opt-in check");
        xhxPrefs.autoCheckin = false;
        await sweep();
        xhxPrefs.autoCheckin = true;
        xhxPrefs.disabledChannels = [xhxCh.id];
        await sweep();
        xhxPrefs.disabledChannels = [];
        assert.deepEqual(callbacks, []);
        await Promise.all(Array.from({ length: 10 }, sweep));
        assert.deepEqual(callbacks, [true]);
        assert.equal(readFileSync(retryFile, "utf8"), legacy, "manual confirmation must not rewrite attempted");
        xhxStops.pop()();
        start();
        clock += 20 * 60000;
        reply = () => ({ state: "failed" });
        await sweep();
        assert.deepEqual(callbacks, [true, true]);
        assert.equal(readFileSync(retryFile, "utf8"), legacy, "a transient failure is still just attempted");
        assert.equal(creditReads, 0);
        clock += 20 * 60000;
        credits.set(route.key, { remaining: 0, accounts: [] });
        reply = () => ({ state: "already-claimed" });
        await sweep();
        await sweep();
        assert.deepEqual(callbacks, [true, true, true], "do not keep polling a confirmed channel");
        assert.equal(row().state, "done");
        assert.equal(creditReads, 1, "the external reward supersedes the cached wallet exactly once");
        assert.equal(credits.get(route.key)?.remaining, 300);
        assert.equal(hits.length, 0);
        ok("checkin: mounted raccoon reconciles existing attempts after manual verification or network failure");

        const probe = async () => (await probeChannel(xhxCh, { base, cache: true, autoCheckin: true })).checkin.state;
        xhxCheckin = { checkedIn: true, claimable: false };
        assert.equal(await probe(), "done");
        xhxCheckin = { checkedIn: false, claimable: false };
        assert.equal(await probe(), "unknown");
        xhxCheckin = { checkedIn: false, claimable: true };
        assert.equal(await probe(), "claimable");
        assert.deepEqual(hits.map(h => h.method), ["GET", "GET", "GET"]);
        assert.equal(callbacks.length, 3);
        assert.equal(creditReads, 1);
        clock = tomorrowMs;
        reply = () => ({ state: "manual-required" });
        await sweep();
        assert.equal(row().state, "attempted", "yesterday's receipt must not suppress a fresh status check");
        const pending = readFileSync(retryFile, "utf8");
        clock += 20 * 60000;
        await sweep();
        assert.equal(readFileSync(retryFile, "utf8"), pending);
        xhxCheckin = { checkedIn: true, claimable: false };
        assert.equal(await probe(), "done");
        assert.equal(await probe(), "done");
        await sweep();
        assert.equal(row().state, "done");
        assert.equal(callbacks.length, 5);
        assert.equal(creditReads, 2, "the panel and sweep share one daily reconciliation");
        assert.ok(hits.every(h => h.method === "GET"));
        clock += 86400000;
        invalidatePoolCredits(route.key);
        reply = () => ({ state: "already-claimed" });
        await sweep();
        assert.equal(row().state, "done");
        assert.equal(creditReads, 2, "no additional wallet query without a cached balance");
        ok("checkin: raccoon panel never starts verification or trusts a stale receipt");

        const stillActive = [];
        clock += 86400000;
        reply = active => {
          xhxPrefs.autoCheckin = false;
          stillActive.push(active());
          return { state: "manual-required" };
        };
        await sweep();
        assert.equal(row(), undefined);
        xhxPrefs.autoCheckin = true;
        let running = true;
        reply = active => {
          running = false;
          stillActive.push(active());
          return { state: "already-claimed" };
        };
        await runCheckinRetrySweep(xhxDeps, () => running);
        assert.equal(row(), undefined, "stopping the scheduler must cancel a pending check-in");
        reply = active => {
          clock += 86400000;
          stillActive.push(active());
          return { state: "already-claimed" };
        };
        await sweep();
        assert.equal(row(), undefined);
        reply = () => {
          noteClaimOutcome(xhxCh, { state: "already-claimed" });
          return { state: "manual-required" };
        };
        await sweep();
        noteClaimOutcome(xhxCh, { state: "failed" });
        assert.equal(row().state, "done", "a late callback cannot overwrite a confirmed receipt");
        clock += 86400000;
        reply = active => {
          unmount();
          stillActive.push(active());
          return { state: "already-claimed" };
        };
        await sweep();
        assert.equal(row(), undefined);
        assert.deepEqual(stillActive, [false, false, false, false]);
        ok("checkin: raccoon discards late results after opt-out, midnight and unmount");
        unmount = registerPoolRoute(route);
        const other = Array.from({ length: 8 }, (_, i) => ({ id: "slot" + i, displayName: "Slot " + i, kind: "workbuddy" }));
        for (const ch of other) noteClaimOutcome(ch, { state: "already-claimed" });
        const all = [...other, xhxCh, { id: "off", kind: "trae", disabled: true }, { id: "local", kind: "custom" }];
        const router = makeMockRouter({ ...xhxDeps, channels: () => all }, port);
        const receipt = async (id = xhxCh.id) => (await router("exact", HUB_STATUS_ROUTE, "GET",
          HUB_STATUS_ROUTE + "?auto=1&checkin=" + id)).body;
        hits.length = 0;
        callbacks.length = 0;
        xhxPrefs.autoCheckin = false;
        assert.deepEqual((await receipt()).results, []);
        xhxPrefs.autoCheckin = true;
        xhxPrefs.disabledChannels = [xhxCh.id];
        assert.deepEqual((await receipt()).results, []);
        xhxPrefs.disabledChannels = [];
        assert.deepEqual((await receipt("slot0")).results, []);
        assert.equal(callbacks.length, 0);
        reply = () => ({ state: "manual-required", reward: 300, challengeId: "private", note: "private" });
        const before = await receipt();
        assert.equal(before.day, dayKeyOf());
        assert.equal(before.results.length, 9);
        assert.equal(before.summary.done, 8);
        assert.equal(before.summary.manual, 1);
        assert.equal(before.results.at(-1).reward, 300);
        assert.doesNotMatch(JSON.stringify(before), /private|challengeId/);
        reply = () => ({ state: "already-claimed" });
        assert.equal((await receipt()).summary.done, 9);
        assert.equal(row().state, "done");
        reply = () => ({ state: "claimed" });
        assert.equal((await receipt()).summary.done, 8, "a non-query payload cannot claim today's reward");
        clock += 86400000;
        reply = () => ({ state: "manual-required" });
        const tomorrow = await receipt();
        assert.equal(tomorrow.summary.done, 0);
        assert.equal(tomorrow.summary.pending, 8);
        assert.equal(tomorrow.summary.failed, 0);
        const waiting = Promise.withResolvers();
        const late = Promise.withResolvers();
        reply = () => { waiting.resolve(); return late.promise; };
        const inFlight = receipt();
        await waiting.promise;
        clock += 86400000;
        reply = () => ({ state: "manual-required" });
        const next = receipt();
        late.resolve({ state: "already-claimed" });
        assert.equal((await inFlight).results.length, 0);
        assert.equal((await next).summary.manual, 1, "do not coalesce checks across midnight");
        assert.equal(row().state, "attempted");
        assert.equal(hits.length, 0, "checkin query with auto=1 must never fan out");
        ok("checkin: scoped read-only receipt reflects 8/9, 9/9 and a clean next day");
      } finally {
        globalThis.Date = RealDate;
        unmount?.();
        for (const stop of xhxStops) stop();
        clearLoopback();
        if (savedPort !== undefined) process.env.DSH_PORT = savedPort;
        if (savedURL !== undefined) process.env.DSH_WEB_URL = savedURL;
      }
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }

  // ── 3. settings service: schema whitelist, caps, atomicity & broadcast dedupe ─
  {
    const wl = settingsWhitelist();
    assert.deepEqual(wl, preferenceFieldTypes());
    assert.deepEqual(Object.keys(wl).sort(), Object.keys(HUB_DEFAULTS).sort());
    if (HUB_SECTION?.dict) {
      assert.deepEqual(Object.keys(wl).sort(), Object.keys(HUB_SECTION.dict).sort());
    }
    const invalidPatch = settingsPatch({
      unknownField: true,
      autoCheckin: "yes",
      hiddenChannels: ["ok", "ok", "", 123, "x".repeat(65), ...Array.from({ length: 140 }, (_, i) => "h" + i)],
      disabledChannels: ["c1", "c1", "y".repeat(65), ...Array.from({ length: 140 }, (_, i) => "d" + i)],
      disabledModels: ["bad-no-slash", "p/" + "z".repeat(255), "p/m1", "p/m1", ...Array.from({ length: 2050 }, (_, i) => "p/m" + i)],
    });
    assert.equal(Object.hasOwn(invalidPatch, "unknownField"), false);
    assert.equal(Object.hasOwn(invalidPatch, "autoCheckin"), false);
    assert.equal(invalidPatch.hiddenChannels.length, 128);
    assert.equal(invalidPatch.hiddenChannels[0], "ok");
    assert.equal(invalidPatch.hiddenChannels[1], "h0");
    assert.equal(invalidPatch.disabledChannels.length, 128);
    assert.equal(invalidPatch.disabledModels.length, 2000);
    assert.equal(invalidPatch.disabledModels[0], "p/m1");
    ok("settings: schema-derived whitelist, type filtering, dedupe & array caps");

    let prefsState = { ...HUB_DEFAULTS };
    const updates = [];
    let broadcasts = 0;
    let failNext = false;
    const api = {
      update: async (ns, patch) => {
        updates.push({ ns, patch });
        if (failNext) {
          failNext = false;
          throw new Error("settings-write-boom");
        }
        await new Promise((r) => setImmediate(r));
        prefsState = { ...prefsState, ...patch };
      },
    };
    const deps = { prefs: () => prefsState, onModelsChanged: () => { broadcasts += 1; } };

    // Non-model key -> 0 broadcasts
    await saveSettings(deps, api, { autoCheckin: false });
    assert.equal(broadcasts, 0);
    // Identical model key -> 0 broadcasts
    await saveSettings(deps, api, { poolEnabled: true });
    assert.equal(broadcasts, 0);
    // Multi-key model update -> 1 atomic update, 1 broadcast
    const beforeUpdates = updates.length;
    await saveSettings(deps, api, { poolEnabled: false, poolCostFirst: true, poolShowRoutes: true });
    assert.equal(updates.length - beforeUpdates, 1);
    assert.equal(broadcasts, 1);
    // Failed update -> throws, 0 broadcasts
    failNext = true;
    await assert.rejects(() => saveSettings(deps, api, { poolMergeModels: false }), /settings-write-boom/);
    assert.equal(broadcasts, 1);

    // saveModels: batch all=true disable, no-op, empty-probe safety, concurrent serialization
    prefsState = { ...HUB_DEFAULTS, disabledModels: ["other/m0", "prov/old"] };
    updates.length = 0;
    broadcasts = 0;
    const target = { id: "prov", kind: "custom", provider: "prov" };
    const rEmpty = await saveModels(deps, api, { channel: "prov", all: true, disabled: true }, target, {
      probe: async () => ({ models: [] }),
    });
    assert.deepEqual(rEmpty.disabledModels, ["other/m0", "prov/old"], "empty probe must not wipe existing disabled models");
    assert.equal(updates.length, 0);
    assert.equal(broadcasts, 0);

    const rAllOff = await saveModels(deps, api, { channel: "prov", all: true, disabled: true }, target, {
      probe: async () => ({ models: [{ id: "m2" }, { id: "m1" }] }),
    });
    assert.deepEqual(rAllOff.disabledModels, ["other/m0", "prov/m1", "prov/m2"]);
    assert.equal(rAllOff.changed, 2);
    assert.equal(updates.length, 1);
    assert.equal(broadcasts, 1);

    // No-op repeat produces 0 updates & 0 broadcasts
    await saveModels(deps, api, { channel: "prov", model: "m1", disabled: true }, target, {});
    assert.equal(updates.length, 1);
    assert.equal(broadcasts, 1);

    // Concurrent single model updates serialize cleanly with zero lost updates
    await Promise.all([
      saveModels(deps, api, { channel: "prov", model: "c1", disabled: true }, target, {}),
      saveModels(deps, api, { channel: "prov", model: "c2", disabled: true }, target, {}),
      saveModels(deps, api, { channel: "prov", model: "c3", disabled: true }, target, {}),
    ]);
    assert.deepEqual(prefsState.disabledModels, ["other/m0", "prov/c1", "prov/c2", "prov/c3", "prov/m1", "prov/m2"]);
    assert.equal(updates.length, 4);
    assert.equal(broadcasts, 4);

    // Failed batch write throws and does not broadcast
    failNext = true;
    await assert.rejects(() => saveModels(deps, api, { channel: "prov", all: true, disabled: false }, target, { probe: async () => ({ models: [{ id: "m1" }] }) }), /settings-write-boom/);
    assert.equal(broadcasts, 4);
    assert.deepEqual(prefsState.disabledModels, ["other/m0", "prov/c1", "prov/c2", "prov/c3", "prov/m1", "prov/m2"]);
    // Subsequent write still works after failure
    await saveModels(deps, api, { channel: "prov", all: true, disabled: false }, target, { probe: async () => ({ models: [] }) });
    assert.deepEqual(prefsState.disabledModels, ["other/m0"]);
    assert.equal(broadcasts, 5);
    ok("settings: atomic batch updates, empty-probe guard, serialization & broadcast dedupe");
  }

  // ── 4. usage service projection & route-log <-> shared/usage decoupling ───
  {
    assert.deepEqual(findLayerViolations(ROOT), []);
    const sharedHostSrc = readFileSync(join(ROOT, "lib/shared/host.js"), "utf8");
    assert.doesNotMatch(sharedHostSrc, /\.\.\/core\//);
    const routeLogSrc = readFileSync(join(ROOT, "lib/state/route-log.js"), "utf8");
    assert.doesNotMatch(routeLogSrc, /from\s+["']\.\.\/shared\/usage\.js["']/);
    // Seed a known timestamp cursor so importRouteLog skips events <= cursor,
    // proving the live observer itself receives events after restoration.
    recordUsageEvent({ ev: "attempt", route: "cursor-seed", at: "2026-12-26T00:00:00.000Z" });
    const seen = [];
    const restore = setPoolEventObserver((ev) => seen.push(ev));
    try {
      logPoolEvent({ ev: "served", route: "decouple-test", model: "m1" });
      assert.equal(seen.length, 1);
      assert.equal(seen[0].route, "decouple-test");
      const restoreNull = setPoolEventObserver(null);
      try {
        logPoolEvent({ ev: "served", route: "no-observer-test", model: "m1" });
        assert.equal(seen.length, 1);
      } finally {
        restoreNull();
      }
      // Passing undefined must also restore prev properly
      const restoreUndef = setPoolEventObserver(undefined);
      try {
        logPoolEvent({ ev: "served", route: "undef-observer-test", model: "m1" });
        assert.equal(seen.length, 1);
      } finally {
        restoreUndef();
      }
      // Previous disposer must not clobber a newer observer
      const seen2 = [];
      const restoreA = setPoolEventObserver((ev) => seen.push(ev));
      const restoreB = setPoolEventObserver((ev) => seen2.push(ev));
      restoreA();
      logPoolEvent({ ev: "served", route: "newer-wins", model: "m1" });
      assert.equal(seen2.length, 1);
      restoreB();
      restoreA();
    } finally {
      restore();
    }
    const beforeCursor = usageDocument().ledger.cursor.routeLogLastAt;
    assert.ok(beforeCursor !== "");
    logPoolEvent({ ev: "served", route: "observer-restored-live", model: "m-live", at: beforeCursor });
    const afterRestoreDoc = usageDocument();
    assert.equal(afterRestoreDoc.windows.all.platforms.find((p) => p.key === "observer-restored-live")?.served, 1);
    ok("route-log: decoupled from shared/usage, layer check clean, observer restored cleanly");

    // Empty ledger projection
    const nowIso = "2026-12-31T16:30:00.000Z"; // 2027-01-01 00:30 UTC+8 (Friday, cross-year!)
    const emptyDoc = usage({ snapshot: { days: {}, generatedAt: nowIso, ledger: { path: "/tmp/empty.json" } } });
    assert.equal(emptyDoc.ok, true);
    assert.equal(emptyDoc.timezone, USAGE_TIMEZONE);
    assert.equal(emptyDoc.today, "2027-01-01");
    assert.equal(emptyDoc.weekStart, "2026-12-28");
    assert.equal(emptyDoc.month, "2027-01");
    assert.deepEqual(Object.keys(emptyDoc.windows), ["day", "week", "month", "all"]);
    assert.equal(emptyDoc.windows.all.requests, 0);
    assert.equal(emptyDoc.trend.length, 14);
    assert.equal(emptyDoc.trend[0].date, "2026-12-19");
    assert.equal(emptyDoc.trend[13].date, "2027-01-01");
    assert.deepEqual(emptyDoc.health, []);
    assert.deepEqual(emptyDoc.creditHistory, []);
    assert.equal(emptyDoc.ledger.days, 0);
    ok("usage: empty ledger projection preserves fields, UTC+8 & 14-day trend");

    // Cross-day / cross-week / cross-month / cross-year split
    assert.equal(shanghaiDayKey("2026-12-31T15:59:59.999Z"), "2026-12-31");
    assert.equal(shanghaiDayKey("2026-12-31T16:00:00.000Z"), "2027-01-01");
    assert.equal(shanghaiWeekStart("2027-01-01"), "2026-12-28");
    assert.equal(shiftShanghaiDay("2027-01-01", -1), "2026-12-31");
    const sampleDays = {
      "2026-12-18": { platforms: { p1: { requests: 99, served: 99, failed: 0, credits: 50, tokens: { input: 100, output: 0 } } } }, // day -14 (excluded from trend)
      "2026-12-26": { platforms: { p1: { requests: 5, served: 4, failed: 1, credits: 10, directCredits: 10, tokens: { input: 50, output: 10 } } } }, // within 14d & 7d creditHistory
      "2026-12-31": { platforms: { p1: { requests: 3, served: 3, failed: 0, credits: 6, directCredits: 2, tokens: { input: 30, output: 5 } } } }, // yesterday, same week, prev month/year
      "2027-01-01": { platforms: { p2: { requests: 2, served: 1, failed: 1, credits: 4, tokens: { input: 20, output: 10 } } } }, // today
    };
    const win = projectUsageWindows(sampleDays, { now: nowIso, resolveMeta: resolvePlatformMeta });
    assert.equal(win.windows.day.requests, 2);
    assert.equal(win.windows.week.requests, 5);
    assert.equal(win.windows.month.requests, 2);
    assert.equal(win.windows.all.requests, 109);
    const tr = projectUsageTrend(sampleDays, { now: nowIso, from: win.from, resolveMeta: resolvePlatformMeta });
    assert.equal(tr.trend.length, 14);
    assert.equal(tr.trend.reduce((s, d) => s + d.requests, 0), 10);
    assert.equal(tr.creditHistory.length, 7);
    assert.equal(tr.creditHistory.at(-1).date, "2026-12-31");
    assert.equal(tr.creditHistory.some((d) => d.date === "2027-01-01"), false);
    assert.equal(tr.health.find((r) => r.key === "p1").successRate, 87.5);
    assert.equal(tr.health.find((r) => r.key === "p2").successRate, 50);
    ok("usage: cross-day/week/month/year window split & 14-day trend summary");

    // Parity between usageDocument() and projectUsageDocument(usageLedgerSnapshot())
    recordUsageEvent({ ev: "served", route: "parity-a", model: "m-parity", at: new Date().toISOString() });
    flushUsage();
    const liveDoc = usageDocument();
    const projectedDoc = projectUsageDocument(usageLedgerSnapshot(), {
      now: liveDoc.generatedAt,
      resolveMeta: resolvePlatformMeta,
    });
    assert.deepEqual(projectedDoc, liveDoc);
    // P2-2: snapshot.meta provides fallback displayName when day row omits it
    const metaDoc = projectUsageDocument({
      generatedAt: nowIso,
      days: { "2027-01-01": { platforms: { customx: { requests: 1, served: 1, failed: 0, credits: 0, tokens: {} } } } },
      meta: { customx: { displayName: "自定义显示名", kind: "custom", providerId: "customx", channelId: "customx" } },
      ledger: { path: "/tmp/meta.json" },
    });
    assert.equal(metaDoc.windows.day.platforms[0].displayName, "自定义显示名");
    assert.equal(metaDoc.health[0].displayName, "自定义显示名");
    ok("usage: projectUsageDocument matches usageDocument() & resolves snapshot.meta");
  }

  // ── 5. P1-1: cache invalidation across force refresh / breakers / checkin / prefs ─
  {
    let customHits = 0;
    let voucherHits = 0;
    let probeHits = 0;
    const mockSrv = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/points/balance") {
        customHits += 1;
        return res.end(JSON.stringify({ flag: true, code: 0, data: { totalBalance: 100 - customHits, totalAmount: 100 } }));
      }
      if (req.url === "/plugins/aliyun-voucher/balance") {
        voucherHits += 1;
        return res.end(JSON.stringify({ remaining: 200 - voucherHits, maxBudget: 200, coupons: [] }));
      }
      probeHits += 1;
      return res.end(JSON.stringify({ status: "signed-in", account: "p1-probe" }));
    });
    await listenForBrowser(mockSrv);
    const mockPort = mockSrv.address().port;
    const mockBase = `http://127.0.0.1:${mockPort}`;
    const prevAstronBase = process.env.DSH_ASTRON_API_BASE;
    const prevVoucherPort = process.env.DSH_VOUCHER_PORT;
    process.env.DSH_ASTRON_API_BASE = mockBase + "/";
    process.env.DSH_VOUCHER_PORT = String(mockPort);
    const astronSession = join(home, "astron-session.json");
    writeFileSync(astronSession, JSON.stringify({ ssoSessionId: "s-1", token: "t-1", accountId: "a-1" }));
    const disposers = [];
    try {
      // a) refreshPoolCredits({ force: true }) calls invalidateCredits before credits(); non-forced skips both
      const events = [];
      let callCount = 0;
      disposers.push(registerPoolRoute({
        key: "p1-inv-a",
        kind: "custom",
        chatUrl: () => mockBase + "/chat",
        token: () => "tok",
        models: () => [],
        invalidateCredits: () => events.push("invalidate"),
        credits: async () => { events.push("credits"); callCount += 1; return { status: "ok", credits: { remaining: 100 - callCount } }; },
      }));
      await refreshPoolCredits({ only: ["p1-inv-a"] });
      assert.deepEqual(events, ["credits"]);
      await refreshPoolCredits({ only: ["p1-inv-a"] });
      assert.deepEqual(events, ["credits"]);
      await refreshPoolCredits({ force: true, only: ["p1-inv-a"] });
      assert.deepEqual(events, ["credits", "invalidate", "credits"]);

      // b) custom(astron) route exposes invalidateCredits and clears probeCache
      resetCustomCreditsCache();
      const customRoute = createCustomRoute({
        id: "astron-test", displayName: "Astron", baseUrl: mockBase, apiPath: "/v1/chat/completions",
        models: ["m1"], authless: true, creditsProbe: "astron", creditsFile: astronSession,
      });
      assert.equal(typeof customRoute.invalidateCredits, "function");
      await customRoute.credits();
      await customRoute.credits();
      assert.equal(customHits, 1);
      customRoute.invalidateCredits();
      await customRoute.credits();
      assert.equal(customHits, 2);

      // c) bailian route + createBailianCreditsReader expose invalidateCredits
      const voucherReader = createBailianCreditsReader({}, () => mockBase);
      const bRoute = bailianRoute(async () => "k", voucherReader);
      assert.equal(typeof bRoute.invalidateCredits, "function");
      await bRoute.credits();
      await bRoute.credits();
      assert.equal(voucherHits, 1);
      bRoute.invalidateCredits();
      await bRoute.credits();
      assert.equal(voucherHits, 2);

      // d) noteClaimOutcome clears pool credits & driver cache ONLY on state==="claimed", matching channelId
      let wbInv = 0;
      disposers.push(registerPoolRoute({
        key: "workbuddy:wb-cache",
        kind: "workbuddy",
        channelId: "wb-cache",
        providerId: "wb-cache",
        chatUrl: () => mockBase + "/chat",
        token: () => "tok",
        models: () => [],
        invalidateCredits: () => { wbInv += 1; },
        credits: async () => ({ status: "ok", credits: { remaining: 50 } }),
      }));
      await refreshPoolCredits({ only: ["workbuddy:wb-cache"] });
      assert.ok(credits.has("workbuddy:wb-cache"));
      noteClaimOutcome({ id: "wb-cache", kind: "workbuddy" }, { state: "already-claimed" });
      assert.ok(credits.has("workbuddy:wb-cache"));
      assert.equal(wbInv, 0);
      noteClaimOutcome({ id: "wb-cache", kind: "workbuddy" }, { state: "claimed" });
      assert.equal(credits.has("workbuddy:wb-cache"), false);
      assert.equal(wbInv, 1);

      // e) invalidatePoolCredits("") clears all; POST /plugins/dsh-pool/breakers clears breaker + pool/driver credits
      credits.set("p1-inv-a", { at: Date.now(), remaining: 1, accounts: [] });
      invalidatePoolCredits("");
      assert.equal(credits.has("p1-inv-a"), false);
      await refreshPoolCredits({ only: ["workbuddy:wb-cache"] });
      noteRouteFailure("workbuddy:wb-cache", "quota");
      const poolEffects = [];
      let breakerHandler;
      applyPool({
        effect: (fn) => { const d = fn(); if (typeof d === "function") poolEffects.push(d); },
        inject: (names, cb) => {
          if (names.includes("webServer")) {
            cb({
              webServer: {
                register: ({ path: p, handler }) => {
                  if (p === POOL_BREAKERS_PATH) breakerHandler = handler;
                  return () => {};
                },
              },
            });
          }
        },
        llm: { registerAdapter: () => () => {} },
      }, { readPreferences: () => ({ ...HUB_DEFAULTS, poolEnabled: false }) });
      try {
        assert.equal(typeof breakerHandler, "function");
        const invBefore = wbInv;
        const bReq = {
          method: "POST",
          url: `${POOL_BREAKERS_PATH}?route=workbuddy:wb-cache`,
          headers: { host: `127.0.0.1:${mockPort}` },
          socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: mockPort },
        };
        let bStatus = 0;
        await breakerHandler(bReq, {
          writeHead(code) { bStatus = code; },
          end() {},
        });
        assert.equal(bStatus, 200);
        assert.equal(credits.has("workbuddy:wb-cache"), false);
        assert.equal(wbInv, invBefore + 1);
      } finally {
        for (const d of poolEffects.reverse()) { try { d(); } catch {} }
      }

      // f) hubPreferences.write invalidates readProbe cache
      const panelEffects = [];
      let fakeSettings = { ...HUB_DEFAULTS };
      registerPanel({
        effect: (fn) => { const d = fn(); if (typeof d === "function") panelEffects.push(d); },
        inject: (names, cb) => {
          if (names.includes("settings")) {
            cb({ settings: { update: async (_ns, p) => { fakeSettings = { ...fakeSettings, ...p }; } } });
          }
        },
      }, fakeSettings);
      try {
        await readProbe("/probe-p1", { base: mockBase, cache: true });
        await readProbe("/probe-p1", { base: mockBase, cache: true });
        assert.equal(probeHits, 1);
        await hubPreferences.write({ useMaximumContextWindow: false });
        await readProbe("/probe-p1", { base: mockBase, cache: true });
        assert.equal(probeHits, 2);
      } finally {
        for (const d of panelEffects.reverse()) { try { d(); } catch {} }
      }
      ok("P1-1: cache invalidation wired across force refresh, custom/bailian, checkin, breakers & prefs");
    } finally {
      for (const d of disposers) d();
      if (prevAstronBase === undefined) delete process.env.DSH_ASTRON_API_BASE;
      else process.env.DSH_ASTRON_API_BASE = prevAstronBase;
      if (prevVoucherPort === undefined) delete process.env.DSH_VOUCHER_PORT;
      else process.env.DSH_VOUCHER_PORT = prevVoucherPort;
      resetCustomCreditsCache();
      mockSrv.close();
      mockSrv.closeAllConnections();
    }
  }

  console.log(`[panel-services] ALL_${passed}_SUITES_PASSED`);
} finally {
  configureDshHome("");
  rmSync(home, { recursive: true, force: true });
}
