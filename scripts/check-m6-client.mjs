import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));
const response = (total = 7) => Response.json({ provider: "dsh-pool", credits: { total }, pool: { routes: [] }, models: [] });

// Exercise the built classic script, without adding any globals to the shipped plugin.
function harness() {
  const intervals = new Map(), timers = new Map(), events = new Set(), reads = [];
  let effects = [], entry, id = 0;
  const react = {
    Component: class {}, createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: (subscribe, snapshot) => { effects.push(() => subscribe(() => {})); return snapshot(); },
    useState: initial => [initial, () => {}], useRef: current => ({ current }),
    useEffect: fn => effects.push(fn), useCallback: fn => fn,
  };
  const doc = {
    visibilityState: "visible", getElementById: () => null,
    addEventListener(name, fn) { if (name === "visibilitychange") events.add(fn); },
    removeEventListener(name, fn) { if (name === "visibilitychange") events.delete(fn); },
  };
  const window = { __ModuleLoader__: { load(value) { entry = value; } } };
  const ctx = {
    window, document: doc, console, AbortController, URL, navigator: { language: "zh-CN" },
    setInterval(fn, ms) { intervals.set(++id, { fn, ms }); return id; },
    clearInterval(key) { intervals.delete(key); },
    setTimeout(fn, ms) { timers.set(++id, { fn, ms }); return id; },
    clearTimeout(key) { timers.delete(key); },
    fetch(url, init) {
      if (url === "/plugins/dsh-connect/settings") return Promise.resolve(Response.json({ autoCheckin: false }));
      const job = Promise.withResolvers();
      reads.push({ url, init, ...job });
      return job.promise; // an upstream can still resolve after abort
    },
  };
  const marker = "function PoolCreditsPanel(props)";
  assert.ok(source.includes(marker));
  new vm.Script(source.replace(marker,
    "window.test = { storeInternals: [typeof shared, typeof readers, typeof patch, typeof statusRead], usePool, snapshotShared, clearBreaker, getJson, postJson, useAddRoute, setupGuide, safeT, poolHandlePanelKeyDown, PoolCalendarView, PoolRouteProxySettings }; " + marker)).runInNewContext(ctx);
  entry.factory(name => name === "react" ? react : {});
  function mount(live) {
    effects = [];
    window.test.usePool(live);
    const disposers = effects.map(fn => fn());
    return () => disposers.reverse().forEach(fn => fn?.());
  }
  function visibility(value) {
    doc.visibilityState = value;
    for (const fn of [...events]) fn();
  }
  function child(component, props) {
    const state = [], refs = [];
    let i = 0, j = 0;
    react.useState = value => {
      const slot = i++;
      if (!(slot in state)) state[slot] = value;
      return [state[slot], next => { state[slot] = typeof next === "function" ? next(state[slot]) : next; }];
    };
    react.useRef = value => refs[j++] ??= { current: value };
    function render() {
      i = j = 0;
      effects = [];
      return component({ t: key => key, fmt: String, chevron: () => null, ...props });
    }
    render();
    const stops = effects.map(fn => fn());
    return { render, state, stop() { stops.forEach(fn => fn?.()); } };
  }
  return { child, mount, visibility, intervals, events, timers, reads, ...window.test };
}

test("sidebar and expanded panels share the first read, visibility listener and poll clock", async () => {
  const h = harness();
  const sidebar = h.mount(false), first = h.mount(true), second = h.mount(true);
  await settle();
  assert.equal(h.reads.length, 1);
  h.reads[0].resolve(response());
  await settle();
  assert.equal(h.reads.length, 1, "opening the panel during a cold read must not queue a second fetch");
  assert.equal(h.intervals.size, 1);
  assert.equal(h.events.size, 1);
  h.visibility("hidden");
  for (const timer of h.intervals.values()) timer.fn();
  await settle();
  assert.equal(h.reads.length, 1);
  h.visibility("visible");
  await settle();
  assert.equal(h.reads.length, 2);
  first(); second();
  assert.equal(h.intervals.size, 1);
  sidebar();
  assert.equal(h.reads[1].init.signal.aborted, true);
  assert.deepEqual([h.intervals.size, h.timers.size, h.events.size], [0, 0, 0]);
});

test("strict remount rejects a stale result and releases even uncooperative request timers", async () => {
  const h = harness();
  const drop = h.mount(true);
  await settle();
  drop();
  assert.equal(h.timers.size, 0);
  const stop = h.mount(true);
  await settle();
  h.reads[1].resolve(response(2));
  await settle();
  h.reads[0].resolve(response(1000));
  await settle();
  assert.equal(h.snapshotShared().doc.credits.total, 2);
  stop();
  assert.equal(h.intervals.size + h.events.size + h.timers.size, 0);
});

test("cold retry is shared and cancelled on final unsubscribe", async () => {
  const h = harness();
  const a = h.mount(true), b = h.mount(true);
  await settle();
  h.reads[0].resolve(new Response("", { status: 503 }));
  await settle();
  assert.equal(h.reads.length, 1);
  assert.deepEqual([...h.timers.values()].map(row => row.ms), [1500]);
  a(); b();
  assert.equal(h.timers.size + h.events.size + h.intervals.size, 0);
});

test("GET and POST honor cancellation even for a late JSON response and preserve HTTP errors", async () => {
  const h = harness();
  for (const method of ["GET", "POST"]) {
    const ctrl = new AbortController();
    const promise = method === "GET" ? h.getJson("/read", 100, ctrl.signal) : h.postJson("/write", { ok: true }, 100, {}, ctrl.signal);
    const job = h.reads.at(-1);
    ctrl.abort();
    assert.equal(job.init.signal.aborted, true);
    job.resolve(response());
    await assert.rejects(promise, e => e.name === "AbortError");
    assert.equal(h.timers.size, 0);
  }
  const failed = h.getJson("/read");
  h.reads.at(-1).resolve(Response.json({ error: "test-error" }, { status: 422 }));
  await assert.rejects(failed, /test-error/);
  assert.equal(h.timers.size, 0);
});

test("slash focuses the active search, Escape clears without closing, IME ignored", () => {
  const h = harness();
  for (const [view, search, query, setter] of [["overview", "routeSearch", "routeQuery", "setRouteQuery"],
    ["models", "modelSearch", "libQuery", "setLibQuery"], ["detail", "packageSearch", "query", "setQuery"]]) {
    let focused = 0, value = "hello", stopped = 0;
    const ctx = { view, showingPacks: true, [search]: { current: { focus() { focused++; } } },
      [query]: value, [setter](next) { value = next; } };
    const event = { key: "/", preventDefault() {}, stopPropagation() { stopped++; } };
    h.poolHandlePanelKeyDown({ ...event, isComposing: true }, ctx);
    h.poolHandlePanelKeyDown(event, ctx);
    h.poolHandlePanelKeyDown({ ...event, key: "Escape", target: { tagName: "INPUT" } }, ctx);
    assert.deepEqual([focused, stopped, value], [1, 1, ""]);
  }
});

test("calendar unmount cancels pending reads and a late answer cannot update the abandoned page", async () => {
  const h = harness();
  const first = h.child(h.PoolCalendarView, { at: 1 });
  first.stop();
  assert.ok(h.reads[0].init.signal.aborted);
  const next = h.child(h.PoolCalendarView, { at: 2 });
  for (const index of [1, 0]) h.reads[index].resolve(Response.json({ days: [], totals: { within24h: index } }));
  await settle();
  assert.equal(first.state[0], null);
  assert.equal(next.state[0].totals.within24h, 1);
  next.stop();
  assert.equal(h.timers.size, 0);
});

test("proxy drafts survive a tab round trip without saving, synchronous double click submits only once", async () => {
  const h = harness();
  const props = { settingsPath: "/proxy", drafts: new Map() };
  const mount = async () => {
    const child = h.child(h.PoolRouteProxySettings, props);
    h.reads.at(-1).resolve(Response.json({ routeProxies: [{ id: "a", proxyMode: "custom", proxyUrl: "http://old:80" }] }));
    await settle();
    return child;
  };
  const nodes = el => Array.isArray(el) ? el.flatMap(nodes)
    : el && typeof el === "object" ? [el, ...nodes(el.children)] : [];
  const field = instance => nodes(instance.render()).find(n => n.type === "input").props;
  const first = await mount();
  field(first).onChange({ target: { value: "http://draft:80" } });
  first.stop();
  const second = await mount();
  assert.equal(field(second).value, "http://draft:80");
  assert.ok(h.reads.every(item => item.init.method !== "POST"));
  const save = nodes(second.render()).find(n => n.type === "button").props.onClick;
  save(); save();
  assert.equal(h.reads.filter(item => item.init.method === "POST").length, 1);
  h.reads.at(-1).resolve(Response.json({ routeProxies: [{ id: "a", proxyMode: "custom", proxyUrl: "http://draft:80" }] }));
  await settle();
  assert.equal(props.drafts.size, 0);
  second.stop();
});

test("a host ignoring abort cannot hold the status read open past its deadline", async () => {
  const h = harness();
  const stop = h.mount(true);
  await settle();
  const deadline = [...h.timers.values()].find(timer => timer.ms === 12000);
  deadline.fn();
  await settle();
  assert.ok(h.reads[0].init.signal.aborted);
  assert.deepEqual([...h.timers.values()].map(timer => timer.ms), [1500]);
  h.reads[0].resolve(response(123));
  await settle();
  assert.equal(h.snapshotShared().doc, undefined);
  stop();
  assert.equal(h.timers.size, 0);
});

test("views only see the store API and a breaker reset cannot restart polling after unmount", async () => {
  const h = harness();
  assert.deepEqual([...h.storeInternals], Array(4).fill("undefined"));
  const leave = h.mount(true);
  await settle();
  h.reads[0].resolve(response());
  await settle();
  const reset = h.clearBreaker("abc");
  assert.equal(h.reads[1].init.method, "POST");
  assert.match(h.reads[1].url, /breakers\?route=abc$/);
  leave();
  h.reads[1].resolve(Response.json({ cleared: 1 }));
  assert.equal((await reset).cleared, 1);
  await settle();
  assert.equal(h.reads.length, 2);
  assert.equal(h.intervals.size + h.timers.size, 0);
});

test("first-use guide distinguishes empty and configured profiles and maps WorkBuddy model keys", async () => {
  const { compatibility } = await import("../lib/shared/compatibility.js");
  assert.equal(compatibility("22.18.0", "0.1.6").nodeOk, false);
  assert.equal(compatibility("22.19.0", "0.1.7").sdkOk, true);
  assert.equal(compatibility("23.0.0", "0.4.0").sdkOk, false);
  for (const sdk of ["0.4.0-rc.1", "0.4.0-rc.2", "0.4.0-rc.2+local"]) {
    assert.equal(compatibility("24.22.3", sdk).sdkOk, true, sdk);
  }
  for (const sdk of ["0.4.0-rc.0", "0.4.0-rc.3", "0.4.0-rc.20", "0.4.0", "0.4.1"]) {
    assert.equal(compatibility("24.22.3", sdk).sdkOk, false, sdk);
  }
  assert.equal(compatibility("24.22.3", null).sdkOk, null);
  for (const configured of [true, false]) {
    const h = harness();
    const setup = { ...compatibility("24.22.3", "0.4.0-rc.2"), running: true, llm: true,
      enabled: true, schema: true, settings: true, mounted: ["workbuddy1"], desktop: { lingxi: false } };
    const feedback = { panelAlive: { current: true }, cancelLater() {}, later() {} };
    const page = { t: h.safeT(), st: {}, view: "overview", doc: { firstUse: true } };
    const component = h.child(() => h.useAddRoute(page, feedback), {});
    assert.equal(h.reads.length, 1);
    const channels = [{ id: "workbuddy1", kind: "workbuddy", configured, state: "signed-out" }];
    h.reads[0].resolve(Response.json({ channels, setup }));
    await settle();
    assert.equal(component.render().addOpen, !configured);
    const nodes = x => Array.isArray(x) ? x.flatMap(nodes)
      : x && typeof x === "object" ? [x, ...nodes(x.children)] : [];
    if (!configured) {
      const tabs = nodes(component.render().addSec).filter(n => n.props?.role === "tab");
      assert.equal(tabs.length, 11);
      for (const tab of tabs) {
        tab.props.onClick();
        assert.ok(component.render().addSec);
      }
    }
    const row = { key: "workbuddy:workbuddy1", channelId: "workbuddy1" };
    const doc = { pool: { routes: [row] }, models: [{ id: "sample", routes: [row.key] }] };
    const showsModel = () => JSON.stringify(h.setupGuide({ t: page.t, setup, channels, doc, tab: "workbuddy" })).includes("sample");
    assert.equal(showsModel(), false);
    channels[0].state = "signed-in";
    assert.equal(showsModel(), true);
    row.signedOut = true;
    assert.equal(showsModel(), false);
    component.stop();
  }
});
