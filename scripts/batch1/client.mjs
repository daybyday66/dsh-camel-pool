import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const code = readFileSync(new URL("../../lib/client.js", import.meta.url), "utf8");
const loaderId = "dsh-camel-pool";
const slots = [
  ["settings.plugin.item", "workbuddy1"],
  ["settings.plugin.item", "workbuddy2"],
  ["settings.plugin.item", loaderId],
  ["settings.plugins.tab", loaderId],
  ["sidebar.footer.action", "dsh-camel-pool-credits"],
  ["conversation.input.right", "dsh-camel-pool-auto-effort"],
  ["settings.plugin.item", "dsh-camel-pool-codearts"],
  ["settings.plugins.tab", "dsh-camel-pool-codearts"],
  ["plugins.bundle.config", loaderId],
];

function classicScript() {
  const entries = [], mounts = [], locales = [], errors = [], styles = [];
  const ctx = {
    effect: fn => fn(),
    inject: (_deps, fn) => fn(ctx),
    slots: {
      inject: (_name, fn) => fn(),
      register(meta) { mounts.push([meta.name, meta.key ?? meta.id]); return () => {}; },
    },
    locale: {
      bind: () => key => key,
      register(name) { locales.push(name); return () => {}; },
    },
  };
  const realm = vm.createContext({
    __ModuleLoader__: Object.freeze({ load: entry => entries.push(entry) }),
    document: {
      head: { querySelector: () => null, appendChild: node => styles.push(node) },
      createElement: () => ({ setAttribute(name, value) { this[name] = value; } }),
    },
    console: { error: (...args) => errors.push(args) },
  });
  vm.runInContext("window = self = globalThis", realm);
  const globals = () => vm.runInContext("Object.getOwnPropertyDescriptors(globalThis)", realm);
  const before = globals();
  // Script 语法拒绝静态 import/export、import.meta 及顶层 await。
  const script = new vm.Script(code, { filename: "lib/client.js" });
  script.runInContext(realm, { timeout: 2000 });
  assert.deepEqual(globals(), before, "classic script global leak");
  assert.deepEqual(entries.map(e => e.id), [loaderId]);
  const plugin = entries[0].factory(id => {
    assert.ok(["react", "react-dom", "react/jsx-runtime"].includes(id), id);
    return { Component: class {}, createElement: () => ({}) };
  });
  assert.equal(plugin.name, "dsh-connect-client");
  assert.deepEqual([...plugin.inject], ["slots", "locale"]);
  assert.deepEqual(Object.keys(plugin).sort(), ["apply", "inject", "name"]);
  assert.deepEqual(globals(), before, "factory global leak");
  plugin.apply(ctx);
  assert.deepEqual(errors, []);
  assert.deepEqual(globals(), before, "apply global leak");
  // 顶层 let/const/class 不出现在 window 的属性里，重复执行可捕捉声明冲突。
  script.runInContext(realm, { timeout: 2000 });
  assert.deepEqual(entries.map(e => e.id), [loaderId, loaderId]);
  assert.deepEqual(mounts, slots);
  assert.deepEqual(locales, ["settings.workbuddy", "settings.trae", "settings.qoder",
    loaderId, "dsh-camel-pool-credits", "dsh-camel-pool-codearts"]);
  assert.equal(styles.length, 1);
  assert.equal(styles[0]["data-dsh-camel-polish"], "");
  console.log("[batch1] Classic Script + loader/factory/apply globals, 9 mounts, 6 locales: PASS");
  return styles[0].textContent;
}

// 真实渲染设置页入口：四个标签都有文案，WorkBuddy 页不能把查不到的键名当文字显示。
function configPage() {
  const h = (type, props, ...children) => ({ type, props: { ...props, children: children.length ? children.flat(9) : props?.children } });
  const dicts = {};
  let Config, entry, tab, rows, open = false;
  const initialState = initial => typeof initial === "function" ? initial() : initial === false ? open : initial;
  const react = {
    Component: class {}, createElement: h, jsx: h, jsxs: h, Fragment: "fragment",
    useState: initial => [tab ?? initialState(initial) ?? rows, () => {}], useEffect() {}, useRef: current => ({ current }), useCallback: fn => fn,
  };
  const realm = vm.createContext({ __ModuleLoader__: { load: value => { entry = value; } }, console });
  vm.runInContext("window = self = globalThis", realm);
  vm.runInContext(code, realm, { timeout: 2000 });
  const locale = {
    register: (name, value) => { dicts[name] = value; return () => {}; },
    bind: name => (key, values) => (dicts[name]?.zh[key] ?? key).replace(/\{(\w+)\}/g, (raw, id) => values?.[id] ?? raw),
  };
  const ctx = {
    effect: fn => fn(), inject: (_deps, fn) => fn(ctx), locale,
    slots: { inject: (_name, fn) => fn(), register(meta, Component) { if (meta.name === "plugins.bundle.config") Config = Component; return () => {}; } },
  };
  entry.factory(() => react).apply(ctx);
  const all = node => node && typeof node === "object" ? [node, ...[].concat(node.props?.children ?? []).flatMap(all)] : [];
  const render = id => { tab = id; try { return all(Config({ t: locale.bind(loaderId) })); } finally { tab = undefined; } };
  const tabs = render("channels").filter(node => node.props?.role === "tab");
  assert.deepEqual(tabs.map(node => node.props.children[0]), ["渠道", "认证", "CodeArts", "WorkBuddy"]);
  for (const id of ["channels", "auth"]) assert.ok(render(id).some(node => node.props?.section === id), id);
  const page = render("workbuddy").find(node => typeof node.type === "function" && node.type.name === "WorkBuddyConfigPage");
  const cards = all(page.type(page.props)).filter(node => node.props?.variant);
  assert.equal(cards.length, 2);
  for (const { props } of cards) assert.match(props.t(props.variant.titleKey), /^WorkBuddy /);
  // 昵称可能是看不见的填充字符（真实账号用过 U+3164），不能只留一个冒号。
  const signedIn = nickname => {
    [rows, open] = [{ status: "signed-in", nickname }, true];
    try { return all(cards[1].type(cards[1].props)).flatMap(node => node.props.children).find(item => /^已登录/.test(item)); }
    finally { [rows, open] = [undefined, false]; }
  };
  assert.deepEqual(["\u3164\u3164", " ", undefined, "演示"].map(signedIn), ["已登录", "已登录", "已登录", "已登录：演示"]);
  // 模型列表更新失败：断网说人话，上游明确的报错照原文。
  const catalogNote = error => {
    [rows, open] = [{ status: "signed-in", catalog: { source: "saved", fetchedAt: 0, error } }, true];
    try { return all(cards[1].type(cards[1].props)).flatMap(node => node.props.children).find(item => /^上次更新失败/.test(item)); }
    finally { [rows, open] = [undefined, false]; }
  };
  assert.deepEqual(["The operation was aborted due to timeout", "fetch failed", "HTTP 503", "runtime out of memory"].map(catalogNote),
    ["请求超时", "连接失败", "HTTP 503", "runtime out of memory"].map(text => "上次更新失败：" + text));
  // CodeArts 账号行，按接口真实字段渲染（总额是 size，不是 total）。
  const accountRow = (credit) => {
    const doc = { codearts: { credits: { accounts: [{ id: "a1", remain: 100, expireAt: "2099-01-03", ...credit }] } }, codeartsAuth: { accounts: [{ id: "a1", label: "demo" }] } };
    react.useSyncExternalStore = () => ({ doc, error: "" });
    try {
      let layer = render("codearts"), next;
      while (!layer.some(node => node.props?.className === "dca-acc__meta")) {
        next = layer.find(node => typeof node.type === "function" && /SettingsCard|SettingsBody/.test(node.type.name)) ?? assert.fail("CodeArts page not rendered");
        layer = all(next.type(next.props));
      }
      const texts = node => typeof node === "string" ? [node] : [].concat(node?.props?.children ?? []).flatMap(texts);
      const cls = name => layer.find(node => node.props?.className === name);
      return {
        amount: texts(cls("dca-acc__num")).join(""),
        bar: layer.find(node => /dshc-bar__fill/.test(node.props?.className))?.props.style.width,
        dates: cls("dca-acc__meta").props.children.filter(node => node?.type === "span").flatMap(node => node.props.className === "dca-end" ? [] : texts(node)),
      };
    } finally { delete react.useSyncExternalStore; }
  };
  const accountDates = credit => accountRow(credit).dates;
  const quota = credit => { const { amount, bar } = accountRow(credit); return [amount, bar]; };
  assert.deepEqual([{ size: 400 }, { size: 0 }, {}, { total: 200 }].map(quota), [["100 / 400", "25%"], ["100", undefined], ["100", undefined], ["100 / 200", "50%"]]);
  // 套餐周期和当天作废的积分是两个日期，过了时间点就不再提示。
  assert.deepEqual(accountDates({ todayExpiring: 37.5, todayExpiringAt: "2098-12-22T16:00:00.000Z" }), ["37.5 积分 2098-12-22 24:00 到期", "套餐周期至 2099-01-03"]);
  assert.deepEqual(accountDates({ todayExpiring: 37.5, todayExpiringAt: "2020-12-22T16:00:00.000Z" }), ["套餐周期至 2099-01-03"]);
  assert.deepEqual(accountDates({}), ["套餐周期至 2099-01-03"]);
  // 认证行：能粘贴的给粘贴提示，凭据来自别处的说明去哪登录，只有真的不知道落点才警告。
  let layer = render("auth"), section;
  while (!(section = layer.find(node => node.type?.name === "AuthSection"))) {
    const wrapper = layer.find(node => node.props?.section === "auth");
    layer = all(wrapper.type(wrapper.props));
  }
  rows = [
    { id: "workbuddy9", kind: "workbuddy", writable: true },
    { id: "dumate", kind: "dumate", configured: true, state: "signed-in", targetPath: null },
    { id: "codearts", kind: "codearts", configured: true, state: "signed-in", source: "/demo/accounts.json" },
    { id: "free", kind: "custom", configured: true, authless: true },
    { id: "lost", kind: "custom", configured: true },
  ];
  const authRows = all(section.type(section.props)).filter(node => node.type?.name === "AuthRow");
  rows = undefined;
  const hints = Object.fromEntries(authRows.map(node => {
    const tree = all(node.type(node.props)), text = item => item.props.children.join("");
    return [node.props.row.id, tree.filter(item => /dshc-(?:path|ellipsis|note)/.test(item.props?.className)).map(item => text(item) + (/dshc-warn/.test(item.props.className) ? " !" : ""))];
  }));
  const zh = dicts[loaderId].zh;
  assert.deepEqual(hints, {
    workbuddy9: [zh.authSlotHint], dumate: [zh.authManagedClient], codearts: ["/demo/accounts.json", zh.authManagedCodearts],
    free: [zh.authManagedNone], lost: [zh.authNoTarget + " !"],
  });
  console.log("[batch1] bundle config page: 4 tabs, WorkBuddy uses its own copy, auth hints match the source: PASS");
}

// 现存全局例外的完整规则指纹（含值）。浅色 40 项、深色 38 项，仅 --cp-*。
const themes = new Map([
  [":root,body", "4d0a54791206bbfc84d79039b8b076141313d8afc4aad6116020e2152e28610d"],
  ['html body[data-ds-dark-theme],:root[data-ds-dark-theme],html[data-ds-dark-theme],html[data-theme="dark"] body,body[data-theme="dark"]',
    "c8de848bf50c2957cd86c44e4c36175067c5c058f8388959d2b689819fe0487e"],
]);

// 仅接受这五个实际挂载根。用旧名字校验原始声明指纹，不再允许旧规则出现在产物中。
const roots = ".dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap";
const darkRoots = ':is(html[data-ds-dark-theme],body[data-ds-dark-theme],html[data-theme="dark"],body[data-theme="dark"]) :is(.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap)';
const scopedThemes = new Map([[roots, [...themes.keys()][0]], [darkRoots, [...themes.keys()][1]]]);

// 仅支持当前合成器输出的平面规则、媒体查询、关键帧。不认识的新语法先报错。
function audit(css, allowThemes = false) {
  assert.doesNotMatch(css, /@import\b|url\s*\(\s*["']?\s*(?:https?:)?\/\//i, "external CSS resource");
  // 元素上一旦写了这两个属性，Chromium 就不再套用宿主的 ::-webkit-scrollbar 皮肤。
  assert.doesNotMatch(css, /scrollbar-(?:width|color)\s*:/, "host scrollbar skin disabled");
  const stack = [], found = [];
  const parts = css.replace(/\/\*[\s\S]*?\*\//g, "").split(/([{}])/);
  for (let i = 0; i < parts.length - 1; i += 2) {
    const text = parts[i].trim();
    if (parts[i + 1] === "}") {
      const rule = stack.pop();
      assert.ok(rule, "unmatched CSS brace");
      if (rule.type === "theme") {
        const hash = createHash("sha256").update(rule.name + "{" + text + "}").digest("hex");
        assert.equal(hash, themes.get(rule.name), "global theme changed: " + rule.name);
        found.push(rule.name);
      }
      if (rule.type === "group" || rule.type === "frames") assert.equal(text, "");
      continue;
    }
    const parent = stack.at(-1)?.type;
    assert.ok(!parent || parent === "group" || parent === "frames", "unexpected CSS nesting");
    let type = "local";
    if (parent === "frames") assert.match(text, /^(?:from|to|\d+%(?:,\d+%)*)$/);
    else if (/^@media [^;]+$/.test(text)) type = "group";
    else if (/^@keyframes (?:dshc|dcp|dca)-[\w-]+$/.test(text)) type = "frames";
    else if (!parent && allowThemes && scopedThemes.has(text)) type = "theme";
    else {
      for (const item of text.split(",")) {
        const selector = item.trim().replace(/^html(?:\[data-dsh-glass\]|:not\(\[data-dsh-glass\]\))? body(?:\[data-ds-dark-theme\])? /, "");
        assert.match(selector, /^\.(?:dshc|dcp|dca)-[\w-]+/, item);
        assert.doesNotMatch(selector, /[;~+]/, "unscoped sibling or statement: " + item);
      }
    }
    stack.push({ name: type === "theme" ? scopedThemes.get(text) : text, type });
  }
  assert.deepEqual(stack, []);
  assert.equal(parts.at(-1).trim(), "");
  assert.deepEqual(found, allowThemes ? [...themes.keys()] : []);
}

function clientPaths() {
  const paths = new Set([...code.matchAll(/["'\x60]\/plugins\/([^"'\x60\s]+)["'\x60]/g)].map(m => m[1]));
  const workbuddy = [1, 2, 3].flatMap(n => ["status", "probe"].map(s => "dsh-workbuddy-connect/" + n + "/" + s));
  assert.deepEqual([...paths].sort(), [
    ...workbuddy, "dsh-workbuddy-connect/", "dsh-trae-connect", "dsh-trae-connect/status", "dsh-trae-connect/checkin",
    "dsh-qoder-connect/status", "dsh-qoder-connect/checkin",
    "dsh-qoder-connect/${n}/status", "dsh-qoder-connect/${n}/checkin",
    "dsh-connect/status", "dsh-connect/checkin", "dsh-connect/dumate/checkin", "dsh-connect/settings", "dsh-connect/models",
    "dsh-connect/usage", "dsh-connect/calendar", "dsh-connect/auth", "dsh-connect/xiaohuanxiong/verify", "dsh-connect/doubao/login", "dsh-connect/doubao/status",
    "dsh-pool/status", "dsh-pool/breakers", "dsh-pool/codearts-oauth", "dsh-pool/codearts-queue",
  ].sort());
}

function offlineClient(source) {
  assert.doesNotMatch(source, /\bimport\s*\(|\bcreateElement\s*\(\s*['"](?:script|link|iframe)['"]/i);
  assert.doesNotMatch(source, /(?:\bsrc\b|\.href)\s*[:=]\s*["'\x60](?:https?:)?\/\//i);
  for (const [, id] of source.matchAll(/\brequire\s*\(([^)]*)\)/g)) {
    assert.match(id, /^\s*(["'])react(?:-dom|\/jsx-runtime)?\1\s*$/, "unexpected client dependency");
  }
}

export function check() {
  offlineClient(code);
  for (const bad of ["import('remote')", "require('new-ui')", "document.createElement('script')",
    "node.src='https://example.invalid/asset'"]) assert.throws(() => offlineClient(bad));
  clientPaths();
  const polish = classicScript();
  configPage();
  // 其余三份样式在组件挂载时才注入，直接读取构建产物中的完整数组。
  const arrays = [...code.matchAll(/const (\w*CSS) = (\[[\s\S]*?\]\.join\(['"]{2}\))/g)];
  assert.deepEqual(arrays.map(m => m[1]), ["HUB_CSS", "PCSS", "CSS", "POLISH_CSS"]);
  const assignments = [...code.matchAll(/\.textContent\s*=\s*([^=;][^;]*);/g)].map(m => m[1]);
  assert.deepEqual(assignments, arrays.flatMap(([, name]) => [name, name]));
  assert.doesNotMatch(code, /\.(?:insertRule|addRule|adoptedStyleSheets)\b/);
  assert.equal(code.match(/createElement\(\s*["']style["']/g)?.length, arrays.length);
  assert.deepEqual([...code.matchAll(/const (?:STYLE_ID|POOL_PANEL_ID) = ['"]([^'"]+)/g)].map(m => m[1]),
    ["dsh-camel-pool-hub-style", "dsh-camel-pool-credits-panel", "dsh-camel-pool-credits-style",
      "dsh-camel-pool-codearts-style"]);
  for (const [, name, source] of arrays) {
    const css = vm.runInNewContext(source, {}, { timeout: 1000 });
    assert.ok(css.length > 0);
    if (name === "POLISH_CSS") assert.equal(css, polish);
    audit(css, name === "POLISH_CSS");
  }
  for (const bad of ["body{}", ".dcp-card,button{}", "@media print{*{}}", ".dcp-side + div{}",
    ".dcp-card{background:url(//example.invalid/image.png)}", "@import 'https://example.invalid/style.css';"]) {
    assert.throws(() => audit(bad));
  }
  for (const [selector, legacy] of scopedThemes) {
    assert.throws(() => audit(polish.replace(selector + "{", selector + "{color:red;"), true));
    assert.throws(() => audit(polish.replace(selector + "{", legacy + "{"), true));
    assert.throws(() => audit(polish + legacy + "{}", true));
  }
  assert.throws(() => audit(polish + ":root,body{color:red;}", true));
  assert.throws(() => audit('[class*="dcp-"]{color:red;}'));
  console.log("[batch1] CSS scope: 4 sheets, 2 pinned local themes, no global rules, negative cases PASS");
}
