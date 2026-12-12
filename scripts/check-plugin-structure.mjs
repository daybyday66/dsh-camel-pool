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
const panelJs = fs.readFileSync(path.join(ROOT, "lib/panel.js"), "utf8");
const clientJs = fs.readFileSync(path.join(ROOT, "lib/client.js"), "utf8");

ok("cordis.patch.yml id=dsh-camel-pool", cordisPatch.includes("- id: dsh-camel-pool"));
ok("cordis.patch.yml name=dsh-camel-pool", cordisPatch.includes("name: dsh-camel-pool"));
ok("lib/index.js export name=dsh-camel-pool", indexJs.includes('export const name = "dsh-camel-pool"'));
ok("lib/panel.js HUB_SETTINGS_NS=dsh-camel-pool", panelJs.includes('export const HUB_SETTINGS_NS = "dsh-camel-pool"'));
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
]) {
  ok(`client anchor: ${label}`, clientJs.includes(needle));
}
ok("panel.js readBody settled guard", panelJs.includes("let settled = false;") && panelJs.includes("body read timeout"));
ok("index.js runTraeExport settled guard", indexJs.includes("let settled = false;"));

if (failed > 0) {
  console.error(`[structure] FAILED ${failed} assertion(s)`);
  process.exit(1);
}
console.log("[structure] ALL_STRUCTURE_ASSERTIONS_PASSED");
