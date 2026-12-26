import { bumpTopologyVersion } from "../core/route-table.js";

/** 宿主收到通知可能同步重列。先失效目录，再广播，不重复触发池路由监听器。 */
export function emitCatalogChange(ctx) {
  bumpTopologyVersion();
  ctx.emit?.("llm/adapters-updated");
}

// 重试策略的解析辅助函数在旧版宿主上可能不存在，保留调用方传入的策略。
const llm = await import("@deepseek-ai/dsh-llm").catch(() => undefined);
export const resolveRetryPolicy = typeof llm?.resolveRetryPolicy === "function"
  ? llm.resolveRetryPolicy : policy => policy;

/** 可选能力可能不存在，或仅在特定 profile 的 Cordis 子作用域中提供。 */
export function optionalService(ctx, name) {
  try {
    const service = ctx?.get?.(name);
    if (service != null) return service;
  } catch { /* 老版 get 可能拒绝检索可选服务。 */ }
  try { return ctx?.[name]; } catch { return undefined; }
}

export function injectOptional(ctx, service, register) {
  const warn = error => ctx.logger?.warn?.(`dsh-camel-pool: 跳过不可用的 ${service} 扩展`, error);
  const mount = scope => {
    try {
      if (!scope?.[service]) return;
      if (service === "webServer" && typeof scope.webServer.register !== "function") return;
      const handle = register(scope);
      return typeof handle?.catch === "function" ? handle.catch(warn) : handle;
    } catch (error) { warn(error); }
  };
  try {
    if (typeof ctx.inject !== "function") return mount(ctx);
    const result = ctx.inject([service], mount);
    return typeof result?.catch === "function" ? result.catch(warn) : result;
  } catch (error) { warn(error); }
}

/** 兼容宿主返回的清理函数、可释放对象或空值。 */
export function hostDisposer(handle) {
  if (typeof handle === "function") return handle;
  if (typeof handle?.dispose === "function") return () => handle.dispose();
  return () => {};
}

/** 模块链接失败发生在 apply 之前，必须在 import 边界隔离。 */
export async function optionalProvider(load) {
  try { return await load(); }
  catch (error) { return { loadError: error }; }
}
