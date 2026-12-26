#!/usr/bin/env node
/**
 * 加固回归自检（check-hardening）。
 *
 * 覆盖三件以前没人拦的事：
 *   1. fetch 兜底重复安装必须空操作 —— 标记存的是 tag 字符串，守卫曾经只比 === true，
 *      于是每次 install 都把已包装的 fetch 再包一层，网络错误时触发嵌套直连重试。
 *   2. lib/client.js 的 classic-script / module-loader 契约 —— node --check 对 ESM 同样放行，
 *      一旦出现顶层 import/export，宿主 combo bundle 会整批抛 SyntaxError 且报错指向无辜插件。
 *   3. 本轮修复的落盘 / 并发 / 路由锚点，防止回退。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { installFetchRescue, fetchRescueInfo } from "../lib/shared/net-rescue.js";
import { configureDshHome } from "../lib/shared/dsh-home.js";
import { registerHubRoutes, HUB_AUTH_ROUTE, HUB_DEFAULTS } from "../lib/panel.js";
import { readRegistry, writeRegistry } from "../lib/channel-registry.js";
import { dumateRoute, setExternalHidden as setDumateHidden } from "../lib/providers/dumate/index.js";
import { xiaohuanxiongRoute, setExternalHidden as setXiaohuanxiongHidden } from "../lib/providers/xiaohuanxiong/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;

function ok(label, condition, detail) {
  if (condition) {
    console.log("[hardening] ok: " + label);
    return;
  }
  failed += 1;
  console.error("[hardening] FAIL: " + label + (detail === undefined ? "" : " :: " + JSON.stringify(detail)));
}

function mustContain(rel, needle, label) {
  ok(label + " (" + rel + ")", readFileSync(join(ROOT, rel), "utf8").includes(needle), needle);
}

// ① fetch 兜底幂等
{
  const SYM = Symbol.for("dsh-camel-pool.fetch-rescue");
  const savedFetch = globalThis.fetch;
  const had = Object.prototype.hasOwnProperty.call(globalThis, SYM);
  const savedTag = globalThis[SYM];
  delete globalThis[SYM];
  globalThis.fetch = async function baseFetch() { return "base"; };
  const first = installFetchRescue({ tag: "selftest" });
  const wrapped = globalThis.fetch;
  const second = installFetchRescue({ tag: "selftest-again" });
  const info = fetchRescueInfo();
  const value = await wrapped("https://example.invalid/");
  ok("fetch rescue 首次安装", first.installed === true && first.reason === "ok", first);
  ok("fetch rescue 重复安装是空操作", second.installed === false && second.reason === "already" && globalThis.fetch === wrapped, second);
  ok("fetch rescue 诊断保留字符串 tag", info.installed === true && info.tag === "selftest", info);
  ok("fetch rescue 首次安装不改写成功路径", value === "base", value);
  globalThis.fetch = savedFetch;
  if (had) globalThis[SYM] = savedTag;
  else delete globalThis[SYM];
}

// ①b 第三方（如 dsh-cost-meter observeSearchFetch.refresh）反复读/赋值 globalThis.fetch 不得叠出栈溢出
{
  const SYM = Symbol.for("dsh-camel-pool.fetch-rescue");
  const STATE_SYM = Symbol.for("dsh-camel-pool.fetch-rescue.state");
  const savedDesc = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const hadTag = Object.prototype.hasOwnProperty.call(globalThis, SYM);
  const savedTag = globalThis[SYM];
  const hadState = Object.prototype.hasOwnProperty.call(globalThis, STATE_SYM);
  const savedState = globalThis[STATE_SYM];
  let outerCalls = 0;
  let baseCalls = 0;
  try {
    delete globalThis[SYM];
    delete globalThis[STATE_SYM];
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: async function baseFetch() {
        baseCalls += 1;
        return "ok";
      },
    });
    installFetchRescue({ tag: "reentry-selftest" });
    const wrapped = globalThis.fetch;
    for (let i = 0; i < 4000; i += 1) {
      const original = globalThis.fetch;
      globalThis.fetch = function obs(...args) {
        outerCalls += 1;
        return Reflect.apply(original, this, args);
      };
    }
    outerCalls = 0;
    baseCalls = 0;
    const result = await globalThis.fetch("https://example.invalid/");
    const info = fetchRescueInfo();
    ok("fetch rescue 4000 次第三方重包后引用仍稳定", globalThis.fetch === wrapped, { same: globalThis.fetch === wrapped });
    ok("fetch rescue 4000 次第三方重包后正常返回", result === "ok", result);
    ok("fetch rescue 4000 次第三方重包不套娃调用（outerCalls===1, baseCalls===1）", outerCalls === 1 && baseCalls === 1, { outerCalls, baseCalls });
    ok("fetch rescue 重入截断已计数", info.reentries >= 1, info.reentries);
  } finally {
    if (savedDesc) Object.defineProperty(globalThis, "fetch", savedDesc);
    else delete globalThis.fetch;
    if (hadTag) globalThis[SYM] = savedTag;
    else delete globalThis[SYM];
    if (hadState) globalThis[STATE_SYM] = savedState;
    else delete globalThis[STATE_SYM];
  }
}

// ② client.js classic-script / module-loader 契约
{
  const rel = "lib/client.js";
  const lines = readFileSync(join(ROOT, rel), "utf8").split("\n");
  const offenders = [];
  lines.forEach((line, i) => {
    if (/^\s*(?:import|export)\b/u.test(line)) offenders.push((i + 1) + ": " + line.trim().slice(0, 80));
  });
  ok("client.js 无顶层 import/export", offenders.length === 0, offenders.slice(0, 5));
  for (const needle of ["window.__ModuleLoader__.load({", "id: \"dsh-camel-pool\"", "factory: (require) => {", "var module = { exports: {} };", "var exports = module.exports;"]) {
    mustContain(rel, needle, "module-loader 契约");
  }
  mustContain(rel, "let inFlight = false;", "useUsage 请求去重");
  mustContain(rel, "document.addEventListener('visibilitychange', onVis);", "useUsage 可见性恢复刷新");
  mustContain(rel, "document.removeEventListener('visibilitychange', onVis);", "useUsage 可见性监听清理");
  mustContain(rel, "let forcePending = false;", "强制刷新排队");
  mustContain(rel, "!Array.isArray(v)", "状态文档形状校验");
}

// ③ 落盘 / 并发 / 路由锚点
mustContain("lib/shared/net-rescue.js", "typeof existing === \"string\" || existing === true", "fetch 兜底幂等兼容字符串/旧布尔");
mustContain("lib/shared/net-rescue.js", "AsyncLocalStorage", "fetch 兜底引入异步上下文防重入");
mustContain("lib/shared/net-rescue.js", "rescueDepth.getStore() === true", "fetch 兜底重入守卫在位");
// ux-v43：直连通道的自定义 UA 不能在「分叉」之后才补 —— undici 那条会自己塞 "undici"，
// 裸 node:https 那条干脆不发；两条都实测被 Trae 网关回 4011。
mustContain("lib/shared/net-rescue.js", "const DEFAULT_USER_AGENT =", "直连通道默认 UA 在位");
mustContain("lib/shared/net-rescue.js", "withDefaultUserAgent(input, raw)", "directFetch 分叉前补默认 UA");
mustContain("lib/shared/usage.js", "function scheduleFlushRetry(fails)", "账本落盘失败重试");
mustContain("lib/shared/usage-projection.js", "export function parseStampMs(at)", "无时区时间戳按 Asia/Shanghai 解释");
mustContain("lib/shared/usage.js", "suspect: true", "异常积分跳变保留基线");
mustContain("lib/core/credits-service.js", "const creditRefreshInFlight = new Map();", "余额刷新 in-flight 合并");
mustContain("lib/core/route-registry.js", "creditSampleAt.delete(key);", "注销清理采样时间戳");
mustContain("lib/shared/node.js", "renameSync(tmp, path);", "状态文件原子写");
mustContain("lib/channel-registry.js", "${process.pid}", "注册表临时文件唯一化");
mustContain("lib/panel/router.js", "path: HUB_CHECKIN_ROUTE", "签到前缀路由不带尾部斜杠以匹配 /checkin/<id>");
mustContain("lib/panel/router.js", "if (id === \"\") {", "裸签到路径回退一键签到");
mustContain("lib/drivers/errors.js", "function firstJsonObject(text)", "结构化错误体宽松解析");
// 取消失败要被接住并带上下文报告。实际超时、拒绝和切路由由 batch1/stream.mjs 验证。
mustContain("lib/core/stream-pipeline.js", "reader = openPoolReader(upstream.body, controller.signal, reportStreamIssue);", "上游读取绑定客户端取消信号");
mustContain("lib/core/stream-pipeline.js", "reader.arm(probeTimeoutMs,", "首帧探测超时已接入读取器");
mustContain("lib/core/stream-reader.js", 'Promise.resolve(reader.cancel()).catch(error => report("cancel", error));', "probe 超时取消不产生未处理 rejection");
mustContain("lib/core/stream-reader.js", 'signal.removeEventListener("abort", cancel);', "关闭后不残留取消监听");
mustContain("lib/core/response-errors.js", "kind });", "失败路由带分类");
mustContain("lib/core/forward-pipeline.js", "const routeFetch = typeof entry.route.fetch === \"function\" ? entry.route.fetch : directFetch;", "池转发兜底直连（billion-context 接管全局 fetch 后不再被本地 422）");
mustContain("lib/drivers/errors.js", "function localGateRefusal(status, text)", "本机拦截层（bili gate）单独可辨识");
// 匿名线路（authless）须贯通注册表、路由、转发和面板，避免向上游发送空 Bearer。
mustContain("lib/channel-registry.js", "authless: true } : {}", "authless 从注册表读取侧透传");
mustContain("lib/channel-registry.js", "匿名线路（无需密钥）", "authless 凭据提示改为无需密钥");
mustContain("lib/providers/pool/custom-routes.js", "entry.authless === true ? async () => \"\" : readKey", "authless 线路 token() 恒为空串");
mustContain("lib/providers/pool/custom-routes.js", "if (entry.authless === true) {", "authless 线路跳过「无 key 不注册」闸门");
mustContain("lib/core/forward-pipeline.js", "if (typeof token === \"string\" && token !== \"\")", "空 token 不发 Authorization 头");
mustContain("lib/drivers/channel-slots.js", "if (target?.authless === true) return true;", "authless 空槽位视为已配置");

// ④ 面板残留凭据拦截 + 原子删除回滚（隔离临时 DSH_HOME）
{
  const tmpHome = mkdtempSync(join(tmpdir(), "camel-hardening-"));
  const authDir = join(tmpHome, "connect-auth");
  mkdirSync(authDir, { recursive: true });
  configureDshHome(tmpHome);
  try {
    writeRegistry([]);
    const registered = new Map();
    const mockCtx = {
      effect: (fn) => fn(),
      webServer: {
        register: ({ kind, path, handler }) => {
          registered.set(`${kind}:${path}`, handler);
          return () => {};
        },
      },
    };
    let failSettingsUpdate = false;
    let prefsState = { ...HUB_DEFAULTS };
    registerHubRoutes(mockCtx, {
      prefs: () => prefsState,
      channels: () => [],
      settingsApi: () => ({
        update: async (_ns, patch) => {
          if (failSettingsUpdate) throw new Error("mock-settings-write-failed");
          prefsState = { ...prefsState, ...patch };
        },
      }),
    });
    const authHandler = registered.get(`exact:${HUB_AUTH_ROUTE}`);
    const postAuth = async (payload) => {
      const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
      Object.assign(req, {
        method: "POST",
        url: HUB_AUTH_ROUTE,
        headers: { host: "127.0.0.1:3079", "content-type": "application/json" },
        socket: { remoteAddress: "127.0.0.1", localAddress: "127.0.0.1", localPort: 3079 },
      });
      let status = 0;
      let raw = "";
      const res = {
        writableEnded: false,
        destroyed: false,
        writeHead(code) { status = code; },
        end(body) { raw = String(body ?? ""); this.writableEnded = true; },
      };
      await authHandler(req, res);
      return { status, body: raw ? JSON.parse(raw) : undefined };
    };

    writeFileSync(join(authDir, "trae9.json"), '{"token":"old"}');
    const traeStray = await postAuth({ op: "create", kind: "trae", id: "trae9", displayName: "Trae 9" });
    ok("create 拦截未注册 trae 残留凭据", traeStray.status === 409 && traeStray.body?.error === "stray-credential", traeStray);

    writeFileSync(join(authDir, "my-custom.key"), "sk-old\n");
    const customStray = await postAuth({ op: "create", kind: "custom", id: "my-custom", baseUrl: "https://example.com/v1", models: "m1" });
    ok("create 拦截未注册 custom 残留凭据", customStray.status === 409 && customStray.body?.error === "stray-credential", customStray);

    writeFileSync(join(authDir, "workbuddy9.json"), '{"auth":{"accessToken":"tok"}}');
    const wbStray = await postAuth({ op: "create", kind: "workbuddy", id: "workbuddy9", displayName: "WB 9" });
    ok("create 拦截未注册 workbuddy 残留凭据", wbStray.status === 409 && wbStray.body?.error === "stray-credential", wbStray);

    // 原子删除回滚：settingsApi.update 失败时，注册表与凭据文件必须恢复原状
    const delKey = join(authDir, "rollback-api.key");
    writeRegistry([{ id: "rollback-api", kind: "custom", displayName: "Rollback", baseUrl: "https://example.com/v1", apiPath: "/chat/completions", models: ["m1"] }]);
    writeFileSync(delKey, "sk-keep\n");
    failSettingsUpdate = true;
    const failedDel = await postAuth({ op: "delete", channel: "rollback-api" });
    ok("delete 在设置写入失败时返回 500 并完整回滚凭据与注册表",
      failedDel.status === 500
      && existsSync(delKey)
      && readRegistry().channels.some((c) => c.id === "rollback-api"),
      { failedDel, keyExists: existsSync(delKey), channels: readRegistry().channels });

    failSettingsUpdate = false;
    const okDel = await postAuth({ op: "delete", channel: "rollback-api" });
    ok("delete 正常完成后同时清理凭据文件与注册表条目",
      okDel.status === 200
      && !existsSync(delKey)
      && !readRegistry().channels.some((c) => c.id === "rollback-api"),
      { okDel, keyExists: existsSync(delKey) });
  } finally {
    configureDshHome("");
    rmSync(tmpHome, { recursive: true, force: true });
  }
}

// ⑤ dumate 与 xiaohuanxiong 池路由隐藏钩子生效
{
  // 自检封闭性：小浣熊路由注册会读取 $DSH_HOME 下的账号暂停持久记录并写 account-hold-restore 日志，
  // 必须隔离到临时家目录，不能借自检去恢复/改写操作员真实 ~/.dsh 的熔断状态。
  const holdHome = mkdtempSync(join(tmpdir(), "camel-hardening-holds-"));
  configureDshHome(holdHome);
  const dRoute = dumateRoute();
  const xRoute = xiaohuanxiongRoute();
  try {
    setDumateHidden(() => ["__all__"]);
    setXiaohuanxiongHidden(() => ["m1"]);
    ok("dumateRoute().hidden 透出 externalHidden 黑名单",
      typeof dRoute.hidden === "function" && JSON.stringify(dRoute.hidden()) === '["__all__"]',
      dRoute.hidden?.());
    ok("xiaohuanxiongRoute().hidden 透出 externalHidden 黑名单",
      typeof xRoute.hidden === "function" && JSON.stringify(xRoute.hidden()) === '["m1"]',
      xRoute.hidden?.());
  } finally {
    setDumateHidden(() => []);
    setXiaohuanxiongHidden(() => []);
    dRoute._release?.();
    xRoute._release?.();
    configureDshHome("");
    rmSync(holdHome, { recursive: true, force: true });
  }
}

// ⑥ 客户端缺少 react/jsx-runtime、useSyncExternalStore 与 useMemo 时的降级兼容
{
  const clientCode = readFileSync(join(ROOT, "lib/client.js"), "utf8");
  let loaded = null;
  const slots = [];
  class MockComp {
    constructor(props) { this.props = props; }
  }
  const react17Mock = {
    Component: MockComp,
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol.for("react.fragment"),
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useRef: (init) => ({ current: init }),
    useEffect: () => {},
    useCallback: (fn) => fn,
  };
  const sandbox = {
    window: { __ModuleLoader__: { load: (entry) => { loaded = entry; } }, setInterval, clearInterval, setTimeout, clearTimeout },
    document: { head: { querySelector: () => null, appendChild: () => {} }, createElement: () => ({ setAttribute: () => {}, style: {}, textContent: "" }), addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible" },
    navigator: { language: "zh-CN" },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, Symbol, Object, Array, Map, Set, Math, Number, String, Promise, Error, Date, JSON,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(clientCode, sandbox, { filename: "lib/client.js" });
  const mod = loaded.factory((id) => {
    if (id === "react") return react17Mock;
    if (id === "react-dom") return { createPortal: (n) => n };
    if (id === "react/jsx-runtime") throw new Error("Cannot find module 'react/jsx-runtime'");
    return {};
  });
  const makeSlots = () => ({
    inject: (_name, cb) => cb(),
    register: (meta, comp) => { slots.push({ meta, comp }); return () => {}; },
  });
  mod.apply({
    slots: makeSlots(),
    locale: { register: () => () => {}, bind: () => (k) => k },
    effect: (fn) => { try { return fn(); } catch { return () => {}; } },
    inject: (_deps, cb) => cb({
      slots: makeSlots(),
      sessions: {},
      modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({ current: null }), subscribe: () => () => {} } }) },
      remote: {},
    }),
  });
  const caSlot = slots.find((s) => s.meta?.id === "dsh-camel-pool-codearts");
  const wbSlot = slots.find((s) => s.meta?.key === "workbuddy1");
  const caRendered = caSlot?.comp?.({ t: (k) => k });
  const wbRendered = wbSlot?.comp?.({ t: (k) => k });
  ok("客户端缺失 react/jsx-runtime 与 React 18 API 时仍正常加载并渲染核心槽位",
    Boolean(caRendered) && Boolean(wbRendered),
    { slots: slots.length, hasCa: Boolean(caRendered), hasWb: Boolean(wbRendered) });
}

if (failed > 0) {
  console.error("[hardening] FAILED " + failed + " assertion(s)");
  process.exitCode = 1;
} else {
  console.log("[hardening] ALL_HARDENING_ASSERTIONS_PASSED");
}
