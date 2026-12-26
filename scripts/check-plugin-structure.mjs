#!/usr/bin/env node
/**
 * check-plugin-structure.mjs —— 插件结构规范性、构建一致性与客户端沙箱烟雾检查。
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;

function ok(label, condition, detail) {
  if (condition) {
    console.log(`[structure] ok: ${label}`);
    return;
  }
  failed += 1;
  console.error(`[structure] FAIL: ${label}${detail === undefined ? "" : " :: " + JSON.stringify(detail)}`);
}

// 1. package.json manifest & referenced files
const pkgPath = path.join(ROOT, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
ok("package.json name", pkg.name === "dsh-camel-pool", pkg.name);
ok("package.json icon", pkg.icon === "./icon.svg", pkg.icon);
ok("package.json exports ./client", pkg.exports?.["./client"] === "./lib/client.js", pkg.exports);
ok("package.json exports ./icon", pkg.exports?.["./icon"] === "./icon.svg", pkg.exports);
ok("package.json dsh.manifestVersion", pkg.dsh?.manifestVersion === 1, pkg.dsh);
ok("package.json dsh.bundle.patch", pkg.dsh?.bundle?.patch === "./cordis.patch.yml", pkg.dsh?.bundle);
ok("package.json dshhub metadata", pkg.dshhub?.schemaVersion === 1 && Array.isArray(pkg.dshhub?.categories) && Array.isArray(pkg.dshhub?.surfaces), pkg.dshhub);

for (const rel of ["icon.svg", "cordis.patch.yml", "lib/index.js", "lib/client.js", "scripts/build-client.mjs"]) {
  ok(`file exists: ${rel}`, fs.existsSync(path.join(ROOT, rel)));
}

// 2. Cross-file identity alignment
const cordisPatch = fs.readFileSync(path.join(ROOT, "cordis.patch.yml"), "utf8");
const indexJs = fs.readFileSync(path.join(ROOT, "lib/index.js"), "utf8");
const panelJs = fs.readFileSync(path.join(ROOT, "lib/panel/router.js"), "utf8");
const prefsJs = fs.readFileSync(path.join(ROOT, "lib/core/panel-preferences.js"), "utf8");
const clientJs = fs.readFileSync(path.join(ROOT, "lib/client.js"), "utf8");

ok("cordis.patch.yml id=dsh-camel-pool", cordisPatch.includes("- id: dsh-camel-pool"));
ok("cordis.patch.yml name=dsh-camel-pool", cordisPatch.includes("name: dsh-camel-pool"));
ok("lib/index.js export name=dsh-camel-pool", indexJs.includes('export const name = "dsh-camel-pool"'));
ok("panel preferences HUB_SETTINGS_NS=dsh-camel-pool", prefsJs.includes('export const HUB_SETTINGS_NS = "dsh-camel-pool"'));
ok("lib/client.js loader id=dsh-camel-pool", clientJs.includes('id: "dsh-camel-pool"'));

// 3. src/client -> lib/client.js sync check
const buildCheck = spawnSync(process.execPath, [path.join(ROOT, "scripts/build-client.mjs"), "--check"], { encoding: "utf8" });
ok("build-client.mjs --check", buildCheck.status === 0, (buildCheck.stdout + "\n" + buildCheck.stderr).trim());

// 4. Sandbox VM smoke test for lib/client.js
try {
  new vm.Script(clientJs, { filename: "lib/client.js" });
  let loadedEntry = null;
  const registeredSlots = [];
  const registeredLocales = [];

  class MockComponent {
    constructor(props) { this.props = props; }
  }
  const reactMock = {
    Component: MockComponent,
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol.for("react.fragment"),
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useEffect: () => {},
    useCallback: (fn) => fn,
    useSyncExternalStore: (sub, snap) => snap(),
  };
  const reactDomMock = {
    createPortal: (node) => node,
  };
  const reqMock = (mod) => {
    if (mod === "react") return reactMock;
    if (mod === "react-dom") return reactDomMock;
    if (mod === "react/jsx-runtime") return { jsx: reactMock.createElement, jsxs: reactMock.createElement, Fragment: reactMock.Fragment };
    return {};
  };
  const makeSlots = () => ({
    inject: (_name, cb) => cb(),
    register: (meta, comp) => {
      registeredSlots.push({ meta, comp });
      return () => {};
    },
  });
  const ctxMock = {
    slots: makeSlots(),
    locale: {
      register: (ns, dict) => {
        registeredLocales.push({ ns, keys: Object.keys(dict || {}) });
        return () => {};
      },
      bind: (ns) => (k) => `${ns}:${k}`,
    },
    effect: (fn) => { try { return fn(); } catch { return () => {}; } },
    inject: (_deps, cb) => cb({
      slots: makeSlots(),
      sessions: {},
      modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({}), subscribe: () => () => {} } }) },
      remote: {},
    }),
  };

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load: (entry) => { loadedEntry = entry; },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
    },
    document: {
      head: { querySelector: () => null, appendChild: () => {} },
      createElement: () => ({ setAttribute: () => {}, style: {}, textContent: "" }),
      addEventListener: () => {},
      removeEventListener: () => {},
      visibilityState: "visible",
    },
    navigator: { language: "zh-CN" },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    URL,
    Symbol,
    Object,
    Array,
    Map,
    Set,
    Math,
    Number,
    String,
    Promise,
    Error,
    Date,
    JSON,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientJs, sandbox, { filename: "lib/client.js" });

  ok("client loader registered dsh-camel-pool", loadedEntry && loadedEntry.id === "dsh-camel-pool");
  const modExports = loadedEntry.factory(reqMock);
  ok("client factory exports apply", typeof modExports?.apply === "function");
  modExports.apply(ctxMock);

  const slotIds = registeredSlots.map((s) => s.meta?.id || s.meta?.key).filter(Boolean);
  ok("client registered sidebar.footer.action (dsh-camel-pool-credits)", slotIds.includes("dsh-camel-pool-credits"), slotIds);
  ok("client registered settings.plugins.tab (dsh-camel-pool)", registeredSlots.some((s) => s.meta?.name === "settings.plugins.tab" && s.meta?.id === "dsh-camel-pool"), slotIds);
  ok("client registered settings.plugins.tab (dsh-camel-pool-codearts)", registeredSlots.some((s) => s.meta?.name === "settings.plugins.tab" && s.meta?.id === "dsh-camel-pool-codearts"), slotIds);
  ok("client registered plugins.bundle.config (dsh-camel-pool)", registeredSlots.some((s) => s.meta?.name === "plugins.bundle.config" && s.meta?.key === "dsh-camel-pool"), slotIds);
  ok("client registered conversation.input.right (dsh-camel-pool-auto-effort)", slotIds.includes("dsh-camel-pool-auto-effort"), slotIds);
  ok("client registered locales", registeredLocales.length >= 4, registeredLocales.map((l) => l.ns));

  // Render smoke test on registered slot components
  for (const s of registeredSlots) {
    if (typeof s.comp === "function") {
      try {
        const tree = s.comp(s.meta?.name === "plugins.bundle.config" ? { view: "page", t: (k) => k } : { wide: true, t: (k) => k });
        ok(`slot render smoke (${s.meta?.id || s.meta?.key})`, tree !== undefined);
        if (s.meta?.name === "plugins.bundle.config") {
          const sumTree = s.comp({ view: "summary", t: (k) => k });
          ok(`slot render smoke summary (${s.meta?.key})`, sumTree !== undefined);
        }
      } catch (renderErr) {
        ok(`slot render smoke (${s.meta?.id || s.meta?.key})`, false, String(renderErr));
      }
    }
  }
  // 通过真实的侧栏、页签和模型展开按钮验证生成产物。只模拟 React 状态和状态接口。
  const fixture = {
    credits: { total: 150, accounts: [] },
    pool: {
      routes: [
        { key: "a", remaining: 100, balanceOwner: "a", includedInTotal: true, consumeRank: 1 },
        { key: "b", remaining: 100, balanceOwner: "a", includedInTotal: false, consumeRank: 2 },
        { key: "c", remaining: 50, includedInTotal: true },
        { key: "d", remaining: 0, fallbackReason: "empty", includedInTotal: true },
      ],
      latches: { model: "b" }, broken: [{ key: "c", kind: "capacity", leftMs: 60_000 }],
    },
    models: [{ id: "model", routes: ["a", "b", "c", "d"], attemptOrder: ["b", "a", "d"] }],
  };
  reactMock.useSyncExternalStore = (_, snapshot) => ({ ...snapshot(), doc: fixture, at: Date.now() });
  function renderComponent(node) {
    const state = [];
    return () => {
      let pos = 0;
      reactMock.useState = (init) => {
        const i = pos++;
        if (!(i in state)) state[i] = typeof init === "function" ? init() : init;
        return [state[i], (next) => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
      };
      return node.type(node.props);
    };
  }
  const nodes = (el) => Array.isArray(el) ? el.flatMap(nodes)
    : el && typeof el === "object" ? [el, ...nodes(el.children)] : [];
  const textOf = (el) => Array.isArray(el) ? el.map(textOf).join("")
    : el && typeof el === "object" ? textOf(el.children) : String(el ?? "");
  const byClass = (el, name) => nodes(el).filter((n) => n.props?.className?.split(" ").includes(name));
  const slot = registeredSlots.find((s) => s.meta?.id === "dsh-camel-pool-credits");
  const sidebar = renderComponent(slot.comp({ wide: true, t: (key) => key }).children[0]);
  byClass(sidebar(), "dcp-side")[0].props.onClick();
  const panel = renderComponent(nodes(sidebar()).find((n) => n.props?.role === "dialog").children[0]);
  const overview = panel();
  ok("共享余额保留双槽，显示计入与排除标记", textOf(overview).includes("共享余额 · 计入总额") &&
    textOf(overview).includes("未计入总额") && byClass(overview, "dcp-route-card").length === 3);
  ok("余额分布按去重后的两笔计算", byClass(overview, "dcp-dist__seg").length === 2 &&
    textOf(byClass(overview, "dcp-total__value")) === "150");
  const originalRoutes = fixture.pool.routes;
  fixture.pool.routes = originalRoutes.slice(0, 2).map(r => ({ ...r, remaining: 0 }));
  ok("同一钱包用尽后两张卡仍在", byClass(panel(), "dcp-route-card").length === 2);
  fixture.pool.routes = ["a", "b"].map(key => ({ key, kind: "fixture", remaining: 100, identity: { userId: " " } }));
  const legacyCards = () => textOf(byClass(panel(), "dcp-route-card"));
  ok("旧宿主空白 ID 不误标共享", !legacyCards().includes("共享余额"));
  fixture.pool.routes[0].identity.userId = 0;
  fixture.pool.routes[1].identity.userId = " 0 ";
  ok("旧宿主数字与字符串 ID 统一提示", legacyCards().includes("共享余额"));
  fixture.pool.routes = originalRoutes;
  fixture.pool.broken.push({ key: "b", kind: "quota", leftMs: 60_000 });
  ok("限流冷却有直白提示，保留原有倒计时", textOf(byClass(panel(), "dcp-route-card")).includes("额度或限流"));
  const quotaViews = nodes(panel()).filter(n => n.type?.name === "BreakerCountdown" && n.props.kind === "额度或限流");
  ok("冷却栏与路由卡均挂载实时倒计时", quotaViews.length === 2);
  if (quotaViews.length === 2) {
    const clock = new Map(), effects = [], previous = { useEffect: reactMock.useEffect, useState: reactMock.useState };
    const saved = { Date: sandbox.Date, setInterval: sandbox.setInterval, clearInterval: sandbox.clearInterval };
    let now = quotaViews[0].props.fetchedAt;
    sandbox.Date = { now: () => now };
    sandbox.setInterval = fn => { clock.set(fn, fn); return fn; };
    sandbox.clearInterval = id => clock.delete(id);
    reactMock.useEffect = fn => effects.push(fn);
    let expired = 0;
    const views = quotaViews.map(n => renderComponent({ ...n, props: { ...n.props,
      onZero: n.props.onZero ? () => { expired++; } : undefined } }));
    const values = () => views.map(view => textOf(view()));
    const initial = values();
    const stop = effects.map(fn => fn());
    reactMock.useEffect = () => {};
    now += 16_000;
    for (const fn of clock.values()) fn();
    ok("两处共用一个时钟，从 60 秒同步递减至 44 秒",
      clock.size === 1 && initial.every(text => text.includes("60s")) && values().every(text => text.includes("44s")));
    now += 44_000;
    for (const fn of [...clock.values()]) fn();
    ok("到期仅通知一次，最后一个倒计时结束后停表", expired === 1 && clock.size === 0);
    // 回归 1：已到期的 0ms 快照挂载后不触发 onZero，也不起表。
    let expiredZero = 0;
    const zeroEffects = [];
    reactMock.useEffect = fn => zeroEffects.push(fn);
    const zeroView = renderComponent({ ...quotaViews[0], props: { ...quotaViews[0].props,
      leftMs: 0, onZero: () => { expiredZero++; } } });
    const zeroInitial = textOf(zeroView());
    const zeroStop = zeroEffects.map(fn => fn());
    ok("已到期的 0ms 倒计时不触发刷新也不起表", zeroEffects.length === 1 && expiredZero === 0 && clock.size === 0 && zeroInitial.includes("0s"));
    // 回归 2：fetchedAt 缺失/为 0 时仍以挂载时刻为基准正常递减并在到期后停表。
    let expiredNoFetch = 0;
    const noFetchEffects = [];
    reactMock.useEffect = fn => noFetchEffects.push(fn);
    const noFetchView = renderComponent({ ...quotaViews[0], props: { ...quotaViews[0].props,
      leftMs: 60_000, fetchedAt: 0, onZero: () => { expiredNoFetch++; } } });
    textOf(noFetchView());
    const noFetchStop = noFetchEffects.map(fn => fn());
    reactMock.useEffect = () => {};
    now += 16_000;
    for (const fn of clock.values()) fn();
    const midNoFetch = textOf(noFetchView()).includes("44s");
    now += 44_000;
    for (const fn of [...clock.values()]) fn();
    ok("缺失 fetchedAt 仍正常倒计时并在到期后停表", noFetchEffects.length === 1 && midNoFetch && expiredNoFetch === 1 && clock.size === 0);
    for (const dispose of [...stop, ...zeroStop, ...noFetchStop]) dispose?.();
    Object.assign(reactMock, previous);
    Object.assign(sandbox, saved);
    if (saved.Date === undefined) delete sandbox.Date;
  }
  const quotaHold = fixture.pool.broken.at(-1);
  quotaHold.reason = "rate-limit";
  ok("路由卡明确显示请求限流", textOf(byClass(panel(), "dcp-route-card")).includes("请求限流"));
  quotaHold.reason = "account-restricted";
  quotaHold.leftMs = 10800000;
  const paused = nodes(panel()).find(n => n.type?.name === "BreakerCountdown" && n.props.kind === "账号暂时受限" && n.props.format);
  ok("临时限制按本地等待时间展示，不将小时数显示成上万秒",
    !!paused && textOf(renderComponent(paused)()).includes("本地暂停 3h"));
  fixture.pool.broken.pop();
  fixture.models[0].accessDenied = [{ key: "a", leftMs: 600000 }];
  ok("概览提示单模型权限问题并列出受影响模型", nodes(byClass(panel(), "dcp-route-card")).some(n =>
    n.props?.title === "model" && textOf(n) === "1 个模型无权限"));
  delete fixture.models[0].accessDenied;
  fixture.pool.routes.push({ key: "custom", modelCount: 1, includedInTotal: false });
  const unmetered = byClass(panel(), "dcp-route-card").find(n => textOf(n).includes("custom"));
  ok("有模型但不返回读数的路由直接可见，零余额仍可折叠",
    !!unmetered && textOf(unmetered).includes("暂无读数") && byClass(panel(), "dcp-route-card").length === 4);
  fixture.pool.routes.pop();
  fixture.pool.routes.push({ key: "offline", modelCount: 1, fallbackReason: "offline", includedInTotal: false },
    { key: "unknown", modelCount: 1, creditsUnknown: true, remaining: 0, fallbackReason: "unknown", includedInTotal: false });
  const problemCard = key => byClass(panel(), "dcp-route-card").find(n => textOf(n).includes(key));
  ok("未登录的路由默认可见，并解释为何未排名", textOf(problemCard("offline")).includes("未登录"));
  ok("接口明确标记余额未知时，附带的 0 不显示为真实余额", textOf(problemCard("unknown")).includes("余额未知") &&
    textOf(byClass(problemCard("unknown"), "dcp-row__num")) === "—");
  fixture.pool.routes = fixture.pool.routes.slice(0, -2);
  nodes(overview).find((n) => n.props?.id === "dcp-tab-usage").props.onClick();
  const usageSection = nodes(panel()).find(n => n.type?.name === "PoolUsageSection");
  const renderHealth = health => usageSection.type({ ...usageSection.props, doc: { windows: { day: {} }, health } });
  const forecastRoutes = [
    { key: "a", remaining: 80, balanceOwner: "a", includedInTotal: true, expiry: "2026-12-19T08:00:00Z", expiryEstimated: true },
    { key: "b", remaining: 80, balanceOwner: "a", includedInTotal: false },
    { key: "c", remaining: 20, includedInTotal: true },
    { key: "unknown", remaining: 300, creditsUnknown: true },
    { key: "stale", remaining: 800, stale: true },
    { key: "fake", remaining: 90, syntheticBalance: true },
  ];
  const samples = [{ key: "a", credits: 10 }, { key: "b", credits: 10 }, { key: "c", credits: 10 }, { key: "stale", credits: 300 }];
  const forecast = (routes = forecastRoutes, n = 7, platforms = samples) => {
    const doc = { windows: { day: { platforms: [{ key: "a", credits: 99 }] } }, generatedAt: "2026-12-17T16:15:00Z",
      creditHistory: Array.from({ length: n }, () => ({ platforms })) };
    return textOf(byClass(usageSection.type({ ...usageSection.props, doc, routes }), "dcp-forecast"));
  };
  const summary = forecast();
  ok("总池预测去重共享钱包和重复观测，排除未知、过期及无计量读数", summary.includes("剩余 100 分") &&
    summary.includes("日均 20 分") && summary.includes("约 5 天") && summary.includes("2 个钱包") && summary.includes("共享钱包"));
  ok("按上海日期推算，今日用量单列，按钱包显示临期与低余额风险", summary.includes("预计 2026-12-23 用完") &&
    summary.includes("今日已用 99 分") && summary.includes("约 8 天") && summary.includes("约 2 天") &&
    summary.includes("预计 3 天内用完") && summary.includes("估算 最近一笔 2026-12-19 到期") && summary.includes("部分积分可能先到期"));
  ok("共享钱包按槽累加直扣，避免遗漏其他槽的实际消耗", forecast(forecastRoutes.slice(0, 2), 3,
    [{ key: "a", credits: 12, directCredits: 12 }, { key: "b", credits: 8, directCredits: 8 }]).includes("约 4 天"));
  ok("余额未知、零余额、无消耗和样本不足分别展示，兼容旧版本", forecast([]).includes("暂无可预测") &&
    forecast([{ key: "a", remaining: 0 }]).includes("余额已用完") && forecast(undefined, 7, []).includes("近期无消耗") &&
    forecast(undefined, 2).includes("需至少 3 天记录") && !forecast(undefined, 2).includes("预计 2026-") &&
    !byClass(renderHealth(), "dcp-forecast").length);
  ok("预测对极快和极慢消耗不显示零天或遥远的日期", forecast([{ key: "a", remaining: 0.1 }]).includes("不到 0.1 天") &&
    forecast([{ key: "a", remaining: 999999 }]).includes("超过 365 天"));
  const days = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0], [0, 0], [0, 0]]
    .map(([served, failed], i) => ({ date: "2026-12-1" + i, served, failed }));
  const health = renderHealth([{ key: "sample", days, served: 2, failed: 2, successRate: 50 }]);
  const marks = byClass(health, "dcp-health__day");
  ok("健康度表头与七天读数对应", textOf(byClass(health, "dcp-health__head")).includes("10111213141516"));
  ok("健康度逐日区分无样本、成功、部分和全部失败，显示分母", textOf(marks) === "–✓!×–––" &&
    marks[2].props["aria-label"].includes("成功 1 / 2") && textOf(health).includes("50% · 成功 2 / 4"));
  ok("健康度区分全失败与无样本，并兼容旧宿主", !byClass(renderHealth(), "dcp-health").length &&
    textOf(renderHealth([])).includes("无样本") &&
    textOf(renderHealth([{ key: "bad", days: [], served: 0, failed: 3, successRate: 0 }])).includes("0% · 成功 0 / 3"));
  nodes(overview).find((n) => n.props?.id === "dcp-tab-models").props.onClick();
  byClass(panel(), "dcp-lib__row")[0].props.onClick();
  const chips = byClass(byClass(panel(), "dcp-lib__sub"), "dcp-lib__chip").map(textOf);
  const modelTimer = nodes(byClass(panel(), "dcp-lib__sub")).find(n => n.type?.name === "BreakerCountdown");
  ok("模型库展开后冷却路由也显示实时剩余秒数", modelTimer?.props.leftMs === 60_000 &&
    textOf(renderComponent(modelTimer)()).includes("60s"));
  ok("模型顺序使用预览，保留备选说明与未编号的冷却路由",
    chips[0] === "#1 b · 上次使用" && chips[1] === "#2 a" &&
    chips[2] === "#3 d · 备选 · 余额耗尽" && chips[3] === "c · 冷却中", chips);
  fixture.models[0].accessDenied = [{ key: "a", leftMs: 600000 }];
  fixture.models[0].attemptOrder = ["b", "d"];
  const deniedChips = byClass(byClass(panel(), "dcp-lib__sub"), "dcp-lib__chip").map(textOf);
  ok("模型库权限与路由冷却独立，剩余候选连续编号", deniedChips[1].startsWith("#2 d") &&
    deniedChips[2] === "a · 无权访问此模型" && deniedChips[3] === "c · 冷却中", deniedChips);
  delete fixture.models[0].accessDenied;
  delete fixture.models[0].attemptOrder;
  const legacy = textOf(byClass(panel(), "dcp-lib__sub"));
  ok("旧版状态没有顺序时只展示候选，不推测排名", legacy.includes("候选路由") && !legacy.includes("#1"), legacy);
  fixture.credits.total = 0;
  fixture.pool.routes = [{ key: "a", remaining: 100, stale: true, includedInTotal: false, fallbackReason: "stale" }];
  ok("仅有旧余额时侧栏显示暂无读数", textOf(byClass(sidebar(), "dcp-side__value")) === "—");
  fixture.pool.routes = [{ key: "a", remaining: 0, includedInTotal: true, fallbackReason: "empty" }];
  ok("已确认零余额时侧栏显示 0", textOf(byClass(sidebar(), "dcp-side__value")) === "0");
  fixture.pool.routes = [{ key: "unmetered", modelCount: 2, consumeRank: 1, includedInTotal: false }];
  ok("所有渠道都不提供读数时侧栏不显示零余额", textOf(byClass(sidebar(), "dcp-side__value")) === "—");
  nodes(panel()).find(n => n.props?.id === "dcp-tab-overview").props.onClick();
  ok("无计量但有可用模型时概览不一直显示探测中", textOf(byClass(panel(), "dcp-total__sub")).includes("可用模型") &&
    !textOf(byClass(panel(), "dcp-total__sub")).includes("探测中"));
  fixture.pool.routes = [{ key: "bad", remaining: 0, error: "offline" }];
  ok("旧宿主失败附带的零值不计作可用读数", textOf(byClass(sidebar(), "dcp-side__value")) === "—");
  fixture.pool.routes = [{ key: "free", syntheticBalance: true, includedInTotal: false }];
  ok("免费无限量渠道不显示缺少读数", textOf(byClass(sidebar(), "dcp-side__value")) === "不限额");
  // 断网、未登录、上游报错要分得开；断网的英文原文只留在悬停提示里。
  fixture.pool.routes = [
    { key: "slow", error: "credits refresh timeout (10000ms)", fallbackReason: "error" },
    { key: "cut", error: "余额 连不上 http://127.0.0.1:1：fetch failed", fallbackReason: "error" },
    { key: "kept", remaining: 9, stale: true, error: "The operation was aborted due to timeout", fallbackReason: "stale" },
    { key: "gone", fallbackReason: "offline" },
    { key: "gateway", error: "HTTP 504 Gateway Timeout", fallbackReason: "error" },
    { key: "login", error: "session timed out: token expired", fallbackReason: "error" },
  ].map(route => ({ modelCount: 1, includedInTotal: false, ...route }));
  const said = byClass(panel(), "dcp-route-card__top").map(card => [textOf(byClass(card, "dcp-row__name")),
    ...["dcp-tag", "dcp-route-card__error"].map(name => textOf(byClass(card, name)))].join(" | ")).sort();
  ok("断网写「连不上」并给中文原因，与未登录、上游报错分开", JSON.stringify(said) === JSON.stringify([
    "cut | 连不上 | 连接失败，稍后自动重试",
    "gateway | 不可用 | HTTP 504 Gateway Timeout",
    "gone | 备选 · 未登录 | ",
    "kept | 未计入总额离线 · — | 请求超时，稍后自动重试",
    "login | 不可用 | session timed out: token expired",
    "slow | 连不上 | 请求超时，稍后自动重试",
  ]), JSON.stringify(said, null, 1));
  const { checkPanelActions } = await import("./panel-actions.mjs");
  await checkPanelActions({
    sandbox, reactMock, nodes, textOf, byClass, ok, renderComponent,
    renderSidebar: renderComponent(slot.comp({ wide: true, t: (key) => key }).children[0]),
    render: renderComponent(nodes(sidebar()).find((n) => n.props?.role === "dialog").children[0]),
  });
  ok("no :hover rule sets outline:2px", !/:hover[^{]*\{[^}]*outline\s*:\s*2px/.test(clientJs));
} catch (error) {
  ok("client VM sandbox execution", false, error instanceof Error ? error.stack || error.message : String(error));
}

// 5. Robustness & functional anchors
for (const [needle, label] of [
  ["POOL_BREAKERS_PATH", "breakers endpoint constant"],
  ["function clearBreaker(", "breaker reset action"],
  ["function createContributionBoundary(", "shared React error boundary"],
  ["if (force === true) forcePending = true;", "pool refresh queue"],
  ["poolMergeModels", "poolMergeModels switch in popover"],
  ["libSearchPlaceholder", "model library search & filter"],
  ["boostOn ? react.createElement('span', { className: 'dcp-lib__effort'", "effortAuto badge gated by boostOn"],
  ["const ctrl = new AbortController();", "AbortController timeout coverage"],
  [".dcp-usage__trend .dcp-usage__trend-col--active .dcp-usage__trend-bar{background:var(--cp-brand);opacity:1}", "trend active bar hover specificity (0,3,0)"],
]) {
  ok(`client anchor: ${label}`, clientJs.includes(needle));
}
const sharedHttp = fs.readFileSync(path.join(ROOT, "lib/shared/http.js"), "utf8");
ok("shared readBody settled guard", panelJs.includes("readJsonBody(req, res)") && sharedHttp.includes("let settled = false;") && sharedHttp.includes("body read timeout"));
ok("index.js runTraeExport settled guard", indexJs.includes("let settled = false;"));

if (failed > 0) {
  console.error(`[structure] FAILED ${failed} assertion(s)`);
  process.exit(1);
}
console.log("[structure] ALL_STRUCTURE_ASSERTIONS_PASSED");
