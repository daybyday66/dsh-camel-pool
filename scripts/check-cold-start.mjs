#!/usr/bin/env node
/** 离线验证。每个场景都用全新进程，且不继承用户凭据、代理或其它插件。 */
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

const script = fileURLToPath(import.meta.url);
const scenario = process.env.CAMEL_COLD_SCENARIO;
if (!scenario) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "camel 空目录-")));
  try {
    for (const name of ["fresh", "restart", "broken", "single", "empty", "partial", "no-peers", "occupied", "memory", "reload", "late-llm", "late-credentials", "handoff"]) {
      const dir = join(root, name === "restart" ? "fresh" : name);
      mkdirSync(dir, { recursive: true });
      const env = {
        CAMEL_COLD_SCENARIO: name, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, XDG_CONFIG_HOME: dir,
        TMP: dir, TEMP: dir, TMPDIR: dir, DSH_POOL_SHIM_PORT: "0",
      };
      for (const k of ["SystemRoot", "WINDIR"]) if (process.env[k]) env[k] = process.env[k];
      if (process.env.DSH_HOST_DEPS_DIR && !["partial", "no-peers"].includes(name)) {
        env.DSH_HOST_DEPS_DIR = process.env.DSH_HOST_DEPS_DIR;
      }
      if (name !== "no-peers") env.DSH_HOME = join(dir, "自定义 dsh");
      const child = spawnSync(process.execPath, ["--unhandled-rejections=strict", script], {
        cwd: dir, env, timeout: 15000, windowsHide: true, encoding: "utf8",
      });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, name + "\n" + child.stdout + child.stderr);
      console.log("[cold] " + name + " PASS");
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
} else {
  await run();
}

async function run() {
  assert.equal(process.env.HOME, process.cwd());
  assert.ok(process.cwd().includes("camel 空目录-"));
  const home = process.env.DSH_HOME ?? join(process.cwd(), ".dsh");
  assert.ok(home === join(process.cwd(), "自定义 dsh") || home === join(process.cwd(), ".dsh"));
  const registry = join(home, "connect-channels.json");
  const auth = join(home, "connect-auth");
  const usage = join(home, ".dsh-pool-usage.json");
  const shim = join(home, ".pool-shim.json");
  const parse = file => JSON.parse(readFileSync(file, "utf8"));
  const write = (file, data) => writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
  const oldToken = scenario === "restart" ? parse(shim).token : undefined;
  if (scenario !== "restart") assert.equal(existsSync(home), false);
  if (scenario === "broken") {
    mkdirSync(auth, { recursive: true });
    write(registry, "{");
    write(shim, "null");
    write(join(auth, "trae.json"), "");
    write(join(auth, "workbuddy1.json"), "{");
    write(join(auth, "qoder1-session.json"), "null");
    write(join(home, ".dsh-checkin-retry.json"), { version: 1, days: { bad: 1 }, pending: [] });
    write(join(home, ".codearts-usage.json"), "{");
    write(usage, {
      version: 1, meta: [], cursor: null, snapshots: [], days: {
        "2026-02-01": null, "2026-02-02": { platforms: { bad: null,
          good: { served: 3, tokens: null, models: { bad: 1, good: { tokens: [] } } } } },
      },
    });
  }
  if (scenario === "empty") {
    mkdirSync(home, { recursive: true });
    write(registry, { version: 1, channels: [] });
  }
  if (scenario === "single" || scenario === "late-credentials") {
    mkdirSync(home, { recursive: true });
    write(registry, { version: 1, channels: scenario === "late-credentials" ? [
      { id: "cred-custom", kind: "custom", displayName: "CredCustom", baseUrl: "http://127.0.0.1:1/v1",
        models: ["cred-model"] },
    ] : [
      { id: "local", kind: "custom", displayName: "Local", baseUrl: "http://127.0.0.1:1/v1",
        authless: true, models: ["deepseek-v4-pro"] },
      { id: "missing", kind: "custom", displayName: "Missing", baseUrl: "https://example.invalid/v1", models: ["unused"] },
    ] });
  }
  const before = existsSync(registry) ? readFileSync(registry, "utf8") : undefined;
  if (process.env.DSH_HOST_DEPS_DIR) {
    const { installHostDeps } = await import("./_paths.mjs");
    installHostDeps();
  } else if (scenario !== "no-peers") installHostDepsStub({ force: true });
  registerHooks({
    resolve(id, ctx, next) {
      if (id === "undici" || (scenario === "no-peers" && id.startsWith("@")) ||
          (scenario === "partial" && ["@deepseek-ai/dsh-atomic-write", "@deepseek-ai/dsh-llm"].includes(id))) {
        throw Object.assign(new Error("Cannot find package '" + id + "'"), { code: "ERR_MODULE_NOT_FOUND" });
      }
      return next(id, ctx);
    },
  });
  const web = createServer((req, res) => {
    const handler = routes.get(req.url.split("?")[0]);
    if (!handler) { res.writeHead(404); res.end(); return; }
    Promise.resolve(handler(req, res)).catch(error => {
      errors.push(String(error));
      res.destroy();
    });
  });
  await new Promise((resolve, reject) => web.once("error", reject).listen(0, "127.0.0.1", resolve));
  const webPort = web.address().port;
  if (scenario === "occupied") {
    process.env.DSH_POOL_SHIM_PORT = String(webPort);
    process.env.DSH_PORT = "1"; // socket 没有 localPort 时仍应优先用请求的 Host。
  }
  if (scenario === "memory") process.env.DSH_POOL_SHIM_TOKEN = "random";
  if (scenario === "memory") process.env.DSH_POOL_FETCH_RESCUE = "1";
  const originalFetch = globalThis.fetch;
  const outbound = [];
  const connect = Socket.prototype.connect;
  Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (options?.host === "127.0.0.1" && Number(options.port) === webPort) return connect.apply(this, args);
    outbound.push(options?.host || "unexpected connection");
    throw new Error("cold start must stay offline");
  };
  const effects = [], adapters = new Set(), routes = new Map(), errors = [], warnings = [];
  let poolAdapter, registerCount = 0, provideLlm, provideCredentials;
  const ctx = {
    effect(fn) { const release = fn(); if (typeof release === "function") effects.push(release); },
    logger: { info() {}, warn(msg) { warnings.push(msg); }, error(...args) { errors.push(args.map(String).join(" ")); } },
    webServer: { register({ path, handler }) {
      assert.ok(!routes.has(path), "duplicate " + path);
      routes.set(path, handler);
      const dispose = () => routes.delete(path);
      return scenario === "empty" ? { dispose } : dispose;
    } },
    llm: { registerAdapter(ids, adapter) {
      if (ids.includes("dsh-pool")) {
        registerCount++;
        if (scenario === "handoff" && registerCount <= 2) {
          assert.equal(existsSync(shim), false, "pending adapter must not publish a shim");
          throw Object.assign(new Error("previous instance"), { code: "DUPLICATE_ADAPTER" });
        }
        poolAdapter = adapter;
      }
      for (const id of ids) adapters.add(id);
      const dispose = () => ids.forEach(id => adapters.delete(id));
      return scenario === "empty" ? { dispose } : dispose;
    } },
  };
  if (scenario !== "partial") ctx.inject = ([name], fn) => { if (name === "webServer") fn(ctx); };
  if (scenario === "empty") {
    ctx.settings = { async update() {} };
    ctx.inject = ([name], fn) => { if (name === "webServer" || name === "settings") fn(ctx); };
  }
  if (scenario === "late-llm") {
    const service = ctx.llm;
    delete ctx.llm;
    ctx.inject = ([name], fn) => {
      if (name === "webServer") fn(ctx);
      if (name === "llm") provideLlm = () => { ctx.llm = service; fn(ctx); };
    };
  }
  if (scenario === "late-credentials") {
    ctx.inject = ([name], fn) => {
      if (name === "webServer") fn(ctx);
      if (name === "credentials") {
        provideCredentials = () => fn({
          ...ctx,
          credentials: {
            async resolve(key) {
              if (key === "ALIYUN_BAILIAN_API_KEY") return { value: "test-bailian-key" };
              if (key === "CUSTOM_CRED_CUSTOM_API_KEY") return { value: "test-custom-key" };
              return undefined;
            },
          },
          get(service) {
            if (service === "credentials") return this.credentials;
            return ctx[service];
          },
        });
      }
    };
  }
  if (scenario === "no-peers") {
    Object.defineProperty(ctx, "llm", { get() { throw new Error("missing llm"); } });
  }
  const get = async path => {
    const handler = routes.get(path);
    assert.equal(typeof handler, "function", path);
    let status, body;
    const req = { method: "GET", url: path, headers: { host: "127.0.0.1:" + webPort }, socket: { remoteAddress: "127.0.0.1" } };
    await handler(req, { writeHead(code) { status = code; }, end(text) { body = text; } });
    assert.equal(status, 200, path + " " + body);
    return JSON.parse(body);
  };
  try {
    const plugin = await import("../lib/index.js");
    if (scenario !== "no-peers") assert.ok(plugin.Config, "settings schema failed to load");
    if (scenario === "reload") {
      plugin.apply(ctx);
      while (effects.length) effects.pop()();
      await delay(150);
      assert.deepEqual(errors, []);
      assert.equal(adapters.size + routes.size + effects.length, 0);
      assert.equal(globalThis.fetch, originalFetch);
    }
    plugin.apply(ctx);
    if (scenario === "late-llm") {
      assert.equal(adapters.size, 0);
      provideLlm();
    }
    if (!["no-peers", "handoff"].includes(scenario)) {
      assert.ok(adapters.has("dsh-pool"), "restore session provider before returning from apply");
    }
    if (scenario === "single" && process.env.DSH_HOST_DEPS_DIR) {
      const id = "deepseek-v4-pro";
      const abort = new AbortController();
      const cancelled = poolAdapter.prepareCall("dsh-pool", id, abort.signal);
      abort.abort();
      await assert.rejects(cancelled, { name: "AbortError" });
      const [resolved, prepared] = await Promise.all([
        poolAdapter.resolveModel("dsh-pool", id), poolAdapter.prepareCall("dsh-pool", id),
      ]);
      assert.equal(resolved.id, id);
      assert.equal(prepared.model.id, id);
      assert.equal(poolAdapter.modelOf(poolAdapter.current(), "dsh-pool", id).baseUrl, parse(shim).baseUrl + "/v1");
    }
    // 默认不得接管宿主的全局 fetch，只有显式开启才安装（卸载后的还原在最后断言）。
    assert.equal(globalThis.fetch === originalFetch, scenario !== "memory", scenario);
    assert.ok(existsSync(auth));
    if (before !== undefined) assert.equal(readFileSync(registry, "utf8"), before);
    else assert.equal(parse(registry).version, 1);
    const reg = await import("../lib/channel-registry.js");
    assert.equal(reg.registryPath(), registry);
    assert.equal(reg.readRegistry().explicit, ["single", "empty", "late-credentials"].includes(scenario));
    if (scenario !== "no-peers") {
      for (let i = 0; i < 100 && !adapters.has("dsh-pool"); i++) await delay(20);
      await delay(100);
      assert.ok(adapters.has("dsh-pool"), JSON.stringify({ errors, warnings }));
      if (scenario === "handoff") assert.equal(registerCount, 3);
      if (scenario === "memory") {
        assert.equal(existsSync(shim), false, "random token must stay in memory");
      } else {
        const endpoint = parse(shim);
        assert.equal(endpoint.host, "127.0.0.1");
        assert.ok(endpoint.port > 0 && endpoint.token.length > 12);
        if (oldToken) assert.equal(endpoint.token, oldToken);
        if (scenario === "occupied") assert.notEqual(endpoint.port, webPort);
      }
      const status = await get("/plugins/dsh-pool/status");
      assert.ok(Array.isArray(status.pool.routes));
      const keys = status.pool.routes.map(row => row.key);
      if (scenario === "single") {
        assert.equal(keys.length, 1);
        assert.ok(keys[0].includes("local"));
      } else if (scenario === "late-credentials") {
        assert.equal(keys.includes("bailian"), false, "bailian must wait for late credentials");
        assert.equal(keys.includes("cred-custom"), false, "cred-custom must wait for late credentials");
        assert.equal(typeof provideCredentials, "function", "plugin must inject optional credentials");
        provideCredentials();
        let afterKeys = [];
        for (let i = 0; i < 40; i++) {
          await delay(25);
          afterKeys = (await get("/plugins/dsh-pool/status")).pool.routes.map(row => row.key);
          if (afterKeys.includes("bailian") && afterKeys.includes("cred-custom")) break;
        }
        assert.ok(afterKeys.includes("bailian"), "late credentials must mount bailian: " + JSON.stringify(afterKeys));
        assert.ok(afterKeys.includes("cred-custom"), "late credentials must mount cred-custom: " + JSON.stringify(afterKeys));
        assert.equal(new Set(afterKeys).size, afterKeys.length, "no duplicate routes after late credentials");
      } else if (scenario === "empty") {
        assert.deepEqual([...adapters], ["dsh-pool"]);
        assert.deepEqual(keys, []);
      } else if (scenario === "partial") {
        assert.equal(adapters.has("workbuddy1"), false);
        assert.ok(adapters.has("trae") && adapters.has("qoder1"));
        assert.ok(warnings.some(msg => msg.includes("workbuddy")));
      }
      else {
        for (const id of ["trae", "qoder1", "workbuddy1", "workbuddy2"]) assert.ok(adapters.has(id), id + JSON.stringify({ errors, warnings }));
        for (const id of ["bailian", "qiniu", "dumate", "xiaohuanxiong"]) assert.ok(!keys.includes(id), id);
      }
    } else assert.ok(warnings.some(w => w.includes("适配器")));
    const panel = await get("/plugins/dsh-connect/status");
    assert.ok(Array.isArray(panel.channels));
    if (scenario === "occupied") {
      const { loopbackBaseStrict } = await import("../lib/panel.js");
      assert.equal(loopbackBaseStrict(), "http://127.0.0.1:" + webPort);
    }
    assert.equal(panel.preferences.poolEnabled, true);
    const doc = await get("/plugins/dsh-connect/usage");
    assert.equal(doc.ok, true);
    assert.equal(doc.ledger.path, usage);
    if (scenario === "broken") assert.equal(doc.ledger.days, 1);
    if (scenario === "single") {
      assert.deepEqual(panel.channels.map(row => row.id), ["local"]);
      process.env.CUSTOM_MISSING_API_KEY = "test-only";
      const { slotConfigured } = await import("../lib/panel.js");
      assert.equal(slotConfigured("missing"), true);
    }
    if (scenario === "fresh") {
      assert.equal(panel.channels.length, 0);
      // 独立的假槽位，不能调用真实登录路由。测试端口选项写在槽位前的情况。
      const loginPath = "/plugins/dsh-workbuddy-connect/99/login/start";
      routes.set(loginPath, (req, res) => {
        assert.equal(req.method, "POST");
        res.end(JSON.stringify({ ok: true, authUrl: "https://example.invalid/fixture" }));
      });
      try {
        const cli = fileURLToPath(new URL("./workbuddy-login.mjs", import.meta.url));
        const { stdout } = await promisify(execFile)(process.execPath,
          [cli, "--port", String(webPort), "workbuddy99", "--url-only"], { timeout: 5000, windowsHide: true });
        assert.ok(stdout.includes("https://example.invalid/fixture"));
      } finally { routes.delete(loginPath); }
      const { configuredLoopback, hostIsLoopback, loopbackBaseFrom } = await import("../lib/shared/http.js");
      assert.equal(loopbackBaseFrom("::1"), undefined);
      assert.equal(hostIsLoopback("[::1]extra:1234"), false);
      assert.equal(hostIsLoopback("127.0.0.1:65536"), false);
      assert.equal(configuredLoopback("", "http://[::1]:8142"), "http://[::1]:8142");
      assert.equal(configuredLoopback("", "http://localhost:80"), "http://127.0.0.1:80");
      assert.equal(configuredLoopback("70000"), undefined);
      assert.equal(configuredLoopback("", "https://example.invalid:8000"), undefined);
      assert.equal(configuredLoopback("", "http://localhost:8123"), "http://127.0.0.1:8123");
      const { bailianRoute } = await import("../lib/providers/pool/routes-builtin.js");
      const route = bailianRoute(async () => "fixture");
      assert.equal(new URL(route.chatUrl()).hostname, "dashscope.aliyuncs.com");
      process.env.ALIYUN_BAILIAN_BASE_URL = "https://example.invalid/custom/";
      assert.equal(route.chatUrl(), "https://example.invalid/custom/chat/completions");
      const { resolveDumatePort } = await import("../lib/providers/dumate/index.js");
      const desktop = process.env.DSH_DUMATE_DIR = join(home, "本地桌面");
      const conf = join(desktop, "instance", "account", "config", "opencode");
      mkdirSync(conf, { recursive: true });
      write(join(conf, "opencode.json"), { provider: { QianfanPersonalQuota: { baseURL: "http://127.0.0.1:54321/v1" } } });
      assert.equal(await resolveDumatePort(true), 54321);
      process.env.DSH_DUMATE_PORT = "43210";
      assert.equal(await resolveDumatePort(), 43210);
      const { browserExecutable } = await import("../lib/providers/doubao/bridge.js");
      process.env.DSH_DOUBAO_BROWSER = process.execPath;
      assert.equal(browserExecutable(), process.execPath);
      assert.equal(doc.ledger.days, 0);
      write(join(auth, "workbuddy8.json"), {});
      assert.ok(reg.readRegistry().channels.some(c => c.id === "workbuddy8"));
      rmSync(join(auth, "workbuddy8.json"));
    }
    if (scenario === "empty") {
      // Use real panel writes in a profile with no registered providers.
      const origin = "http://127.0.0.1:" + webPort;
      const post = async (body, status = 200) => {
        const response = await fetch(origin + "/plugins/dsh-connect/auth", {
          method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
        });
        const result = await response.json();
        assert.equal(response.status, status);
        if (body.secret) assert(!JSON.stringify(result).includes(body.secret));
        return result;
      };
      const id = "new-api", model = "first-model";
      const action = { op: "create", kind: "custom", id, baseUrl: origin + "/v1", models: [model] };
      const created = await post(action);
      assert.equal(created.restartRequired, false);
      assert.equal(created.activation, "credential");
      assert.equal((await post({ channel: id, secret: "local-fixture" })).activation, "mounted");
      const status = await get("/plugins/dsh-pool/status");
      assert.ok(status.models.some(m => m.id === model && m.routes.includes(id)));
      const before = readFileSync(registry, "utf8");
      await post(action, 409);
      await post({ ...action, id: "bailian" }, 409);
      await post({ op: "builtin", channel: "../other", secret: "invalid" }, 400);
      const binding = { op: "builtin", channel: "qiniu", secret: "local-only" };
      assert.equal((await post(binding)).activation, "mounted");
      await post(binding, 409);
      process.env.QINIU_API_KEY = "host-only";
      await post({ ...binding, replace: true }, 409);
      assert.equal(readFileSync(registry, "utf8"), before);
      for (const [kind, slot] of [["workbuddy", "workbuddy3"], ["trae", "trae2"], ["qoder", "qoder2"]]) {
        assert.equal((await post({ op: "create", kind, id: slot })).activation, "registered");
        for (let i = 0; i < 40 && !adapters.has(slot); i++) await delay(25);
        assert(adapters.has(slot));
      }
      assert(routes.has("/plugins/dsh-workbuddy-connect/3/status"));
      assert(routes.has("/plugins/dsh-qoder-connect/2/status"));
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(outbound, []);
    assert.equal(existsSync(join(process.cwd(), ".dsh-unresolved")), false);
    if (process.env.DSH_HOME) assert.equal(existsSync(join(process.cwd(), ".dsh")), false);
  } finally {
    while (effects.length) effects.pop()();
    Socket.prototype.connect = connect;
    web.close();
    web.closeAllConnections();
  }
  assert.equal(adapters.size, 0);
  assert.equal(routes.size, 0);
  assert.equal(globalThis.fetch, originalFetch, "restore the host fetch on unload");
  if (scenario === "reload") {
    const { acquireFetchRescue, fetchRescueInfo } = await import("../lib/shared/net-rescue.js");
    globalThis.fetch = async () => "fixture";
    const first = acquireFetchRescue(), second = acquireFetchRescue();
    const captured = globalThis.fetch;
    const otherPlugin = (...args) => captured(...args);
    globalThis.fetch = otherPlugin;
    first.release();
    first.release();
    assert.equal(globalThis.fetch, captured);
    second.release();
    assert.equal(globalThis.fetch, otherPlugin);
    assert.equal(await globalThis.fetch("fixture"), "fixture");
    assert.equal(fetchRescueInfo().installed, false);
    globalThis.fetch = originalFetch;
  }
  if (scenario === "partial") {
    const { injectOptional, optionalService } = await import("../lib/shared/host.js");
    const service = {};
    assert.equal(optionalService({ get() { throw Error("old API"); }, attachments: service }, "attachments"), service);
    let onReady;
    const late = { logger: ctx.logger, inject(_names, fn) { onReady = fn; } };
    injectOptional(late, "settings", async () => { throw Error("optional settings unavailable"); });
    await onReady({ settings: {} });
    assert.ok(warnings.some(message => message.includes("settings")));
  }
}
