import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createRig, until } from "./host.mjs";
import { streamSource } from "./pool.mjs";
import { panel } from "./panel.mjs";

export async function soak(context, preview) {
  const rig = await createRig(context);
  const baseline = rig.snapshot();
  const source = await streamSource(rig);
  const { poolRouteCredits } = await import(rig.file("lib/core/credits-service.js"));
  const template = rig.virtualDriver(source.origin, new Date(Date.now() + 3600000).toISOString());
  const { kind } = template;
  const probes = [], actions = [], samples = [], failures = [];
  const start = performance.now(), elapsed = () => Math.round(performance.now() - start);
  let offline = false, panelOffline = false, mounts = 0, disposals = 0;
  const release = rig.drivers.registerDriver({ ...template, create() {
    mounts++;
    const route = template.create();
    return { ...route, dispose() { disposals++; }, async credits() {
      probes.push({ ms: elapsed(), offline });
      await delay(30);
      if (offline) throw new Error("offline fixture");
      return route.credits();
    } };
  } });
  const ui = panel(context.tree, async url => {
    if (panelOffline) return new Response(null, { status: 503 });
    try {
      const doc = await rig.read(url);
      if (url.endsWith("/calendar")) assert.equal(doc.totals.within24h, 19);
      if (url.endsWith("/usage")) assert(doc.ok && doc.windows.day);
      return Response.json(doc);
    } catch (error) { failures.push(error); throw error; }
  });
  const empty = ui.resources();
  const minute = preview ? 800 : 60000;
  const status = "/plugins/dsh-pool/status";
  let stop, sidebar, workbench, view, sampler;
  const snap = () => {
    const { rss, heapUsed } = process.memoryUsage();
    const { user, system } = process.cpuUsage();
    return { ms: elapsed(), rss, heapUsed, cpuMs: (user + system) / 1000, pool: rig.snapshot(),
      panel: ui.resources(), probes: probes.length, requests: ui.requests.length, refreshes: rig.refresh.length };
  };
  async function at(minutes, action) {
    const target = minutes * minute;
    while (elapsed() < target) await delay(Math.max(1, target - elapsed()));
    if (!preview) assert(elapsed() < target + 2000, "missed stage " + action);
    if (failures.length) throw failures[0];
    actions.push({ action, ...snap() });
    console.error(action, elapsed() + "ms", "probes=" + probes.length, "refreshes=" + rig.refresh.length);
  }
  async function activate() {
    stop = rig.mount();
    const doc = await rig.ready();
    assert.equal(doc.credits.total, 49);
    assert.equal(doc.pool.routes.length, 1);
    return doc.models.find(m => m.routes.includes(kind)).id;
  }
  const joined = () => {
    sidebar = ui.reader(false);
    workbench = ui.reader(true);
  };
  const idle = async () => {
    await until(() => ui.resources().activeRequests === 0 && !ui.api.snapshotShared().busy, "UI pending");
    if (failures.length) throw failures[0];
    assert.equal(ui.api.snapshotShared().doc.credits.total, 49);
    assert.equal(ui.api.snapshotShared().error, "");
  };
  function leave() {
    view?.(); workbench?.(); sidebar?.();
    view = workbench = sidebar = undefined;
    assert.deepEqual(ui.resources(), empty);
    stop?.();
    stop = undefined;
  }
  try {
    samples.push(snap());
    sampler = setInterval(() => samples.push(snap()), preview ? 100 : 1000);
    const model = await activate();
    await at(2, "join");
    assert.equal(ui.requests.length, 0);
    joined();
    await idle();
    assert.deepEqual(ui.resources().intervals, [120000]);
    await at(5, "calendar");
    if (!preview) assert.equal(ui.requests.filter(r => r.url === status).length, 2);
    view = ui.calendar();
    await idle();
    await at(5.5, "usage");
    view();
    view = ui.usage();
    await idle();
    assert.deepEqual(ui.resources().intervals, [120000, 120000]);
    await at(6.25, "calendar-return");
    view();
    view = ui.calendar();
    await idle();
    assert.deepEqual(ui.resources().intervals, [120000]);
    await at(7, "offline");
    view();
    view = undefined;
    offline = true;
    const before = probes.length;
    const batch = await Promise.all(Array.from({ length: 16 }, () => rig.read(status + "?refresh=1&route=" + kind)));
    assert.equal(probes.length - before, 1);
    assert.equal(batch.length, 16);
    const stale = poolRouteCredits(kind);
    assert(stale.stale && stale.error && stale.remaining === 49);
    panelOffline = true;
    await ui.api.loadPool(true);
    assert(ui.api.snapshotShared().error);
    assert.equal(ui.api.snapshotShared().doc.credits.total, 49);
    await at(7.5, "recover");
    offline = panelOffline = false;
    await ui.api.loadPool(true, kind);
    await idle();
    assert(!poolRouteCredits(kind).stale && !poolRouteCredits(kind).error);
    await at(8.25, "cancel");
    await (await source.start(model)).cancel();
    await at(9, "stable");
    await idle();
    await at(10.25, "refresh-check");
    if (!preview) {
      assert.equal(rig.refresh.length, 1);
      assert(rig.refresh[0] - start >= 599950 && rig.refresh[0] - start < 610000);
    }
    await at(12, "unload");
    await idle();
    leave();
    await rig.drain({ ...baseline, listeningServers: 1 }, 32000);
    assert.equal(disposals, 1);
    await at(12.5, "remount");
    assert.equal(await activate(), model);
    joined();
    await idle();
    assert.deepEqual(ui.resources().intervals, [120000]);
    await at(14, "drain");
    await idle();
    leave();
    assert.equal(disposals, 2);
    await rig.close();
    await rig.drain(baseline);
    const frozen = [probes.length, ui.requests.length];
    await at(15, "quiet");
    assert.deepEqual([probes.length, ui.requests.length], frozen);
    assert.equal(rig.warnings.length, 0);
    assert.equal(mounts, 2);
    assert.equal(source.state.hits, 1);
    assert.equal(source.state.closed, 1);
    assert.equal(probes.filter(p => p.offline).length, 1);
    assert.deepEqual(rig.snapshot(), baseline);
    assert.deepEqual(ui.resources(), empty);
    const final = snap();
    const gaps = samples.slice(1).map((s, i) => s.ms - samples[i].ms);
    const maxGapMs = Math.max(...gaps, final.ms - samples.at(-1).ms);
    if (!preview) {
      assert(final.ms >= 900000 && maxGapMs < 2000);
      assert.equal(rig.refresh.length, 1);
    }
    return { preview, baseline, actions, samples, maxGapMs, final, probes, forcedReads: batch.length,
      mergedProbes: 1, requests: ui.requests, mounts, disposals, cancelTailMs: rig.tails,
      refreshMs: rig.refresh.map(t => t - start) };
  } finally {
    clearInterval(sampler);
    stop?.();
    release();
    await rig.close();
  }
}
