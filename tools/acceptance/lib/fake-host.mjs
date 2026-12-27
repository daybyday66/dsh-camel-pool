/**
 * 最小宿主替身：只实现插件装配实际用到的四类能力。
 * - effect：收集并逆序释放，模拟宿主生命周期；
 * - logger：把告警/错误留在本轮里，供失败归因；
 * - webServer.register：路由表，测试直接调用 handler；
 * - llm.registerAdapter：记录 dsh-pool 适配器与首次注册时刻。
 * 不连接真实宿主、不读真实 profile、不发真实上游请求。
 */
import { Socket } from "node:net";

export function createHost({ id = "host", scenario = "T" } = {}) {
  const routes = new Map();
  const effects = [];
  const warnings = [];
  const errors = [];
  const counters = { requests: 0, status: 0, statusOk: 0, modelCalls: 0, failures: 0 };
  const outbound = [];
  const startedAt = performance.now();
  let poolAdapter = null;
  let adapterAtMs = null;
  let released = false;

  const originalConnect = Socket.prototype.connect;
  Socket.prototype.connect = function guardedConnect(...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = options?.host;
    const port = Number(options?.port);
    if (host === "127.0.0.1" || host === "::1" || host === "localhost") {
      outbound.push({ host, port });
      return originalConnect.apply(this, args);
    }
    outbound.push({ host, port, rejected: true });
    counters.failures += 1;
    throw new Error("验收宿主禁止非回环连接：" + host + ":" + port);
  };

  const ctx = {
    effect(fn) {
      const release = fn();
      if (typeof release === "function") effects.push(release);
    },
    logger: {
      info() {},
      warn(message) { warnings.push(String(message)); },
      error(...args) { errors.push(args.map(String).join(" ")); },
    },
    webServer: {
      register({ path, handler }) {
        routes.set(path, handler);
        return () => routes.delete(path);
      },
    },
    llm: {
      registerAdapter(ids, adapter) {
        if (ids.includes("dsh-pool")) {
          poolAdapter = adapter;
          // 与 worker 同一进程时钟：从进程原点起算，不是相对 host 创建。
          adapterAtMs = performance.now();
        }
        return () => {};
      },
    },
    inject(names, fn) {
      if (names.includes("webServer")) fn(ctx);
    },
  };

  function route(path) {
    const handler = routes.get(path);
    if (typeof handler !== "function") throw new Error("路由未注册：" + path);
    return handler;
  }

  async function get(path) {
    counters.requests += 1;
    let handler;
    try {
      handler = route(path);
    } catch (error) {
      counters.failures += 1;
      throw error;
    }
    let status;
    let body = "";
    const req = {
      method: "GET",
      url: path,
      // Host 必须是「回环主机 + 合法端口」：插件 loopbackRequest 会剥端口校验，
      // 端口为 0 或缺失会被判成不可信并回 403 request-not-trusted。
      headers: { host: "127.0.0.1:4494", accept: "application/json" },
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = {
      writeHead(code) { status = code; },
      end(text) { body = String(text ?? ""); },
    };
    await handler(req, res);
    if (status !== 200) {
      counters.failures += 1;
      throw new Error(path + " 返回 " + status + "：" + body.slice(0, 300));
    }
    if (path.startsWith("/plugins/dsh-pool/status")) {
      counters.status += 1;
      counters.statusOk += 1;
    }
    return JSON.parse(body);
  }

  return {
    id,
    scenario,
    ctx,
    routes,
    counters,
    warnings,
    errors,
    outbound,
    get,
    adapter() { return poolAdapter; },
    adapterAt() { return adapterAtMs; },
    markModelCall() { counters.modelCalls += 1; },
    release() {
      if (released) return;
      released = true;
      Socket.prototype.connect = originalConnect;
      for (const fn of effects.reverse()) {
        try { fn(); } catch (error) { errors.push(String(error)); }
      }
    },
  };
}
