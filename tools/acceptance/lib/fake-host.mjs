/**
 * 最小宿主替身：只实现插件装配实际用到的四类能力。
 * - effect：收集并逆序释放，模拟宿主生命周期；
 * - logger：把告警/错误留在本轮里，供失败归因；
 * - webServer.register：路由表，测试直接调用 handler；
 * - llm.registerAdapter：记录 dsh-pool 适配器与首次注册时刻。
 * 不连接真实宿主、不读真实 profile、不发真实上游请求。
 */
import { installGuard } from "./guard.mjs";

export function createHost({ id = "host", scenario = "T", keepGuard = false, onCatalog, onMount } = {}) {
  const routes = new Map();
  const effects = [];
  const warnings = [];
  const errors = [];
  const counters = { requests: 0, status: 0, statusOk: 0, calendar: 0, failures: 0 };
  const guard = installGuard(counters);
  let registrations = 0;
  let poolAdapter = null;
  let adapterAtMs = null;
  let released = false;

  const ctx = {
    effect(fn) {
      const release = fn();
      if (typeof release === "function") effects.push(release);
    },
    logger: {
      info(message) {
        const prefix = "dsh-pool: 积分池已挂载 → ";
        if (typeof message === "string" && message.startsWith(prefix)) onMount?.(message.slice(prefix.length));
      },
      warn(message) {
        const missing = scenario === "F" && /^dsh-(?:trae-connect: 未就绪 — 未登录|qoder-connect: qoder1 未就绪 — 未配置 Qoder PAT)/.test(message);
        const known = message === "dsh-pool: 七牛 暂不可用" ? "no-credentials"
          : missing ? message.split(":")[0] : undefined;
        if (known && !warnings.includes(known)) warnings.push(known);
        else errors.push("unexpected-warning");
      },
      error() { errors.push("host"); },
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
          registrations++;
          poolAdapter ??= adapter;
          // 与 worker 同一进程时钟：从进程原点起算，不是相对 host 创建。
          adapterAtMs ??= performance.now();
        }
        return () => {};
      },
    },
    emit(event) { if (event === "llm/adapters-updated") onCatalog?.(); },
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
    const calendar = path === "/plugins/dsh-connect/calendar";
    if (calendar) counters.calendar++;
    let status;
    let body = "";
    const req = {
      method: "GET",
      url: path,
      // 只在内存内调用处理器，不借用桌面端的实际监听地址。
      headers: { host: "127.0.0.1:1", accept: "application/json" },
      socket: { remoteAddress: "127.0.0.1" },
    };
    const res = {
      writeHead(code) { status = code; },
      end(text) { body = String(text ?? ""); },
    };
    try {
      await route(path)(req, res);
      if (status !== 200) throw new Error("HTTP");
      const value = JSON.parse(body);
      if (value == null || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON");
      if (calendar && (!Array.isArray(value.days) || !value.totals)) throw new Error("calendar");
      if (path === "/plugins/dsh-pool/status") {
        if (!Array.isArray(value.models)) throw new Error("status");
        counters.status++;
        counters.statusOk++;
      }
      return value;
    } catch (error) {
      counters.failures++;
      throw error;
    }
  }

  return {
    id,
    scenario,
    ctx,
    routes,
    counters,
    warnings,
    errors,
    guard,
    get,
    adapter() { return poolAdapter; },
    registrations() { return registrations; },
    adapterAt() { return adapterAtMs; },
    async release() {
      if (released) return;
      released = true;
      for (const fn of effects.reverse()) {
        try { await fn(); } catch { errors.push("cleanup"); }
      }
      try { await guard.release(keepGuard); } catch { errors.push("cleanup"); }
    },
  };
}
