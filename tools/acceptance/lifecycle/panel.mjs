import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as settle, setTimeout as delay } from "node:timers/promises";
import vm from "node:vm";

const status = "/plugins/dsh-pool/status";
const settings = "/plugins/dsh-connect/settings";
const documentOf = total => ({ provider: "dsh-pool", credits: { total }, pool: { routes: [] }, models: [] });

// Run the shipped classic script in one realm. Expose only hook entry points in memory.
export function panel(tree, respond, fake = false) {
  const timers = new Map(), listeners = new Set(), requests = [];
  let entry, effects, clock = Date.now(), seq = 0, active = 0;
  const now = () => fake ? clock : Date.now();
  const schedule = repeat => (fn, ms) => {
    const fire = () => {
      if (repeat) timers.get(id).at += ms;
      else timers.delete(id);
      fn();
    };
    const id = fake ? ++seq : (repeat ? setInterval : setTimeout)(fire, ms);
    timers.set(id, { fire, repeat, ms, at: now() + ms });
    return id;
  };
  function clear(id) {
    if (!fake) clearTimeout(id);
    timers.delete(id);
  }
  const window = { open: () => ({}), __ModuleLoader__: { load(value) { entry = value; } } };
  const document = {
    visibilityState: "visible", getElementById: () => null,
    addEventListener(name, fn) { assert.equal(name, "visibilitychange"); listeners.add(fn); },
    removeEventListener(name, fn) { assert.equal(name, "visibilitychange"); listeners.delete(fn); },
  };
  const react = {
    Component: class {}, createElement: () => null,
    useSyncExternalStore(sub, read) { effects.push(() => sub(() => {})); return read(); },
    useEffect(fn) { effects.push(fn); }, useState: value => [value, () => {}],
    useRef: current => ({ current }), useCallback: fn => fn,
  };
  const source = readFileSync(join(tree, "lib/client.js"), "utf8");
  const marker = "function PoolCreditsPanel(props)";
  assert.equal(source.split(marker).length, 2);
  const expose = "window.probe = { usePool, usePoolUsage, PoolCalendarView, useRouteLogin, " +
    "observePoolPrefs, snapshotShared, setPref, loadPool, refreshDueBreakers, POLL_MS, REQUEST_TIMEOUT_MS }; ";
  new vm.Script(source.replace(marker, expose + marker)).runInNewContext({
    window, document, navigator: { language: "zh-CN" }, AbortController, URL,
    Date: class extends Date { static now() { return now(); } },
    setInterval: schedule(true), setTimeout: schedule(false), clearInterval: clear, clearTimeout: clear,
    async fetch(url, init) {
      const event = { url, method: init.method, at: now() };
      requests.push(event);
      active++;
      try {
        const response = await respond(url, init);
        event.status = response.status;
        return response;
      } finally { active--; }
    },
  });
  entry.factory(name => name === "react" ? react : {});
  const api = window.probe;
  assert.equal(api.POLL_MS, 120000);
  function mount(fn) {
    effects = [];
    const value = fn();
    const stops = effects.map(f => f()).reverse();
    return { value, stop() { for (const f of stops.splice(0)) f?.(); } };
  }
  return {
    api, requests, mount,
    reader: live => mount(() => api.usePool(live)).stop,
    calendar: () => mount(() => api.PoolCalendarView({ at: api.snapshotShared().at, t: String })).stop,
    usage: () => mount(() => api.usePoolUsage(true, api.POLL_MS, api.REQUEST_TIMEOUT_MS)).stop,
    resources: () => ({ activeRequests: active, ownedTimers: timers.size, listeners: listeners.size,
      intervals: [...timers.values()].filter(t => t.repeat).map(t => t.ms) }),
    visible(state) { document.visibilityState = state; for (const fn of [...listeners]) fn(); },
    later: schedule(false), cancelLater: clear,
    async tick(ms) {
      assert(fake);
      const end = clock + ms;
      for (;;) {
        const due = [...timers.values()].sort((a, b) => a.at - b.at)[0];
        if (!due || due.at > end) break;
        clock = due.at;
        due.fire();
        await settle();
      }
      clock = end;
    },
  };
}

async function boundaries(tree) {
  let next, writes = 0, polls = 0, reloads = 0, starts = 0;
  const write = Promise.withResolvers(), poll = Promise.withResolvers();
  const p = panel(tree, (url, init) => {
    if (url === settings) {
      if (init.method === "POST") { writes++; return write.promise; }
      return Response.json({ autoCheckin: false });
    }
    if (url.endsWith("/login/start")) { starts++; return Response.json({ ok: true, authUrl: "about:blank" }); }
    if (url.includes("/login/poll")) { polls++; return poll.promise; }
    const response = next;
    next = null;
    return response ?? Response.json(documentOf(2));
  }, true);
  const baseline = p.resources();
  const reads = () => p.requests.filter(r => r.url.startsWith(status)).length;
  const effort = p.api.observePoolPrefs(() => {});
  await settle();
  assert.equal(reads(), 0);
  assert.deepEqual(p.resources(), baseline);
  next = new Response(null, { status: 503 });
  const first = p.reader(false);
  await settle();
  await p.tick(1499);
  assert.equal(reads(), 1);
  next = Response.json({ ...documentOf(1), pool: { broken: [{ leftMs: 1000 }] } });
  await p.tick(1);
  assert.equal(reads(), 2);
  await p.tick(999);
  p.api.refreshDueBreakers();
  await settle();
  assert.equal(reads(), 2);
  await p.tick(1);
  p.api.refreshDueBreakers();
  await settle();
  assert.equal(reads(), 3);
  await p.tick(117499);
  assert.equal(reads(), 3);
  await p.tick(1);
  assert.equal(reads(), 4);
  p.visible("hidden");
  await p.tick(120000);
  assert.equal(reads(), 4);
  p.visible("visible");
  await settle();
  assert.equal(reads(), 5);

  const json = Promise.withResolvers();
  let parsing = false;
  next = { ok: true, status: 200, json() { parsing = true; return json.promise; } };
  const stale = p.api.loadPool(true, "virt-a");
  await settle();
  assert(parsing);
  p.api.loadPool(true, "virt-b");
  first();
  assert.deepEqual(p.resources(), baseline);
  const second = p.reader(true);
  await p.api.loadPool(true);
  await settle();
  json.resolve(documentOf(999));
  await stale;
  await settle();
  assert.equal(p.api.snapshotShared().doc.credits.total, 2);
  assert(!p.requests.some(r => r.url.includes("virt-b")));
  const save = p.api.setPref("poolEnabled", true);
  p.api.setPref("poolEnabled", true);
  second();
  const count = reads();
  write.resolve(Response.json({ autoCheckin: false, poolEnabled: true }));
  await save;
  await p.tick(120000);
  assert.equal(writes, 1);
  assert.equal(reads(), count);
  effort();

  const reload = () => { reloads++; };
  const login = p.mount(() => p.api.useRouteLogin({ view: "overview", t: String, st: { reload } },
    { panelAlive: { current: true }, later: p.later, cancelLater: p.cancelLater },
    reload, () => {}, () => {}, { current: false }));
  const account = { id: "workbuddy1", kind: "workbuddy" };
  login.value.addLogin(account);
  login.value.addLogin(account);
  await settle();
  await p.tick(1999);
  assert.equal(polls, 0);
  await p.tick(1);
  login.value.cancelLogin();
  poll.resolve(Response.json({ status: "signed-in" }));
  await settle();
  await p.tick(10000);
  login.stop();
  assert.deepEqual([starts, polls, reloads], [1, 1, 0]);
  assert.deepEqual(p.resources(), baseline);
  return { reads: reads(), writes, starts, polls, reloads, final: p.resources() };
}

export async function exercisePanel({ tree, rejections }) {
  const edges = await boundaries(tree);
  const p = panel(tree, url => Response.json(url === settings ? { autoCheckin: false } : documentOf(7)));
  const baseline = p.resources(), rounds = [];
  const started = performance.now();
  let sidebar = p.reader(false);
  for (let round = 1; round <= 20; round++) {
    if (round > 10) sidebar = p.reader(false);
    const stop = p.reader(true);
    await settle();
    const mounted = p.resources();
    assert.deepEqual(mounted, { activeRequests: 0, ownedTimers: 1, listeners: 1, intervals: [120000] });
    if (round === 1) {
      await delay(120500);
      const reads = p.requests.filter(r => r.url.startsWith(status));
      assert.equal(reads.length, 2);
      assert(reads[1].at - reads[0].at >= 119950);
    }
    if (round > 10) await p.api.loadPool(true, "virt-a");
    stop();
    assert.deepEqual(p.resources(), mounted);
    if (round >= 10) sidebar();
    assert.deepEqual(p.resources(), round >= 10 ? baseline : mounted);
    assert.equal(rejections(), 0);
    rounds.push({ round, mounted, after: p.resources(), requests: p.requests.length });
  }
  assert.equal(p.requests.filter(r => r.url.endsWith("?refresh=1&route=virt-a")).length, 10);
  return { edges, baseline, rounds, requests: p.requests, elapsedMs: performance.now() - started };
}
