import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { day, now, read, write, USAGE, RETRY, REG } from "./safety.mjs";

export async function extras({ usage, file, load, guard }) {
  const log = file(".pool-route.log");
  const entry = secs => ({ at: new Date(now - 10000 + secs * 1000).toISOString(), ev: "served", route: "history" });
  const append = secs => appendFileSync(log, JSON.stringify(entry(secs)) + "\n");
  const ca = file(".codearts-usage.json");
  const model = { requests: 2, totalTokens: 7 };
  const sync = expected => {
    usage.refreshUsageImports();
    const p = read(file(USAGE)).days[day].platforms;
    assert.equal(p.history.requests, expected);
    assert.equal(p.codearts.requests, model.requests);
    assert.equal(p.codearts.tokens.total, model.totalTokens);
  };
  append(1);
  write(ca, { version: 1, days: { [day]: { models: { demo: model } } } });
  sync(1);
  append(1);
  append(2);
  sync(2);
  sync(2);
  renameSync(log, log + ".1");
  append(2);
  append(3);
  model.requests++;
  model.totalTokens += 4;
  write(ca, { version: 1, days: { [day]: { models: { demo: model } } } });
  sync(3);
  unlinkSync(log);
  unlinkSync(ca);
  sync(3);
  const { readRetryDoc } = await load("lib/core/checkin.js");
  write(file(RETRY), { version: 1, days: { [day]: { finished: { state: "done" } } }, pending: {
    retired: { day: "2026-11-30", attempts: 2 }, capped: { day, attempts: 24 },
    active: { day, attempts: 2, nextAt: now + 1000 },
  } });
  const retry = readRetryDoc();
  assert.deepEqual(Object.keys(retry.pending), ["active"]);
  assert.equal(retry.days[day].capped.state, "exhausted");
  assert.equal(retry.days[day].finished.state, "done");
  const { readRegistry } = await load("lib/channel-registry.js");
  const auth = join(dirname(file(REG)), "connect-auth");
  mkdirSync(auth);
  write(join(auth, "workbuddy4.json"), {});
  assert.deepEqual(readRegistry().channels, []);
  unlinkSync(file(REG));
  const discovered = readRegistry();
  assert(!discovered.explicit && discovered.channels.some(c => c.id === "workbuddy4"));
  const { resolvePrefs, hubChannels } = await load("lib/core/panel-preferences.js");
  const prefs = resolvePrefs({ hiddenChannels: ["workbuddy4", "workbuddy4"] });
  const slot = ch => ch.id === "workbuddy4";
  assert.equal(hubChannels({ prefs, includeHidden: true }).filter(slot).length, 1);
  assert.equal(hubChannels({ prefs }).filter(slot).length, 0);
  const expiry = await load("lib/shared/expiry-registry.js");
  write(process.env.DSH_POOL_EXPIRY_REGISTRY, { version: 1, routes: {
    shared: { expiryAt: new Date(now + 3600000).toISOString() },
  } });
  assert.equal(expiry.registryExpiry("shared").expiryMs, now + 3600000);

  const { createPoolProxy } = await load("lib/providers/pool/proxy.js");
  const shim = file(".pool-shim.json");
  let ticket;
  try {
    delete process.env.DSH_POOL_SHIM_TOKEN;
    for (let i = 0; i < 2; i++) {
      const proxy = createPoolProxy({ readPreferences: () => ({}), ctx: {} });
      try {
        await proxy.ready;
        guard.shim(proxy.baseUrl(), false);
        ticket ??= proxy.token();
        assert(ticket && read(shim).token === ticket && proxy.token() === ticket);
      } finally { proxy.close(); }
    }
  } finally {
    process.env.DSH_POOL_SHIM_TOKEN = "random";
    if (existsSync(shim)) unlinkSync(shim);
  }
  return { history: 3, codeartsRequests: 3, codeartsTokens: 11, retry: "day-cap-done",
    authDiscovery: true, hiddenCount: 1, expiry: true, isolatedShimStarts: 2 };
}

// Standalone sacrificial input, never an S0–S3 source. Measure v1 rewriting a
// v1 ledger with a future cursor field before relying on the quarantine rule.
export function auditLegacy({ usage, file }) {
  const doc = { version: 1, meta: { __usageV2Migrated: true }, days: {},
    snapshots: { shared: { remaining: 8 } }, cursor: { extension: 73, routeLogLastAt: "" } };
  write(file(USAGE), doc);
  usage.recordUsageEvent({ ev: "served", route: "probe", at: new Date(now).toISOString() });
  usage.flushUsage();
  const reloaded = read(file(USAGE));
  assert.equal(reloaded.days[day].platforms.probe.requests, 1);
  assert.deepEqual(reloaded.snapshots, doc.snapshots);
  assert.equal(Object.hasOwn(reloaded.cursor, "extension"), false, "re-evaluate v1 compatibility");
  return { cursorExtensionPreserved: false, candidateOnlyField: "quarantined", snapshotsPreserved: true };
}
