import { directFetch } from "./net-rescue.js";
import { migrateRouteProxy } from "../state/migrations.js";

// Keep connections scoped to a slot. Closing a replaced dispatcher drains active SSE streams.
const dispatchers = new Map();

export function releaseRouteProxy(id) {
  const current = dispatchers.get(id);
  if (!current) return;
  dispatchers.delete(id);
  void current.agent.close().catch(() => {});
}

/**
 * @param {import("./pool-contracts.js").CamelChannel} entry
 * @param {string} url
 * @param {RequestInit & {beforeSend?: () => void}} [init]
 * @returns {Promise<Response>}
 */
export async function routeFetch(entry, url, init = {}) {
  const { proxyMode, proxyUrl } = migrateRouteProxy(entry);
  if (proxyMode === "direct") return directFetch(url, init);
  const { beforeSend, ...options } = init;
  if (proxyMode === "inherit") {
    beforeSend?.();
    return globalThis.fetch(url, options);
  }

  // Never retry a failed tunnel via global fetch or directFetch.
  const undici = await import("undici");
  if (proxyUrl.startsWith("socks5:") && !undici.Socks5ProxyAgent) {
    throw new Error("宿主 Undici 不支持 SOCKS5");
  }
  let current = dispatchers.get(entry.id);
  if (current?.proxyUrl !== proxyUrl) {
    releaseRouteProxy(entry.id);
    current = { proxyUrl, agent: new undici.ProxyAgent(proxyUrl) };
    dispatchers.set(entry.id, current);
  }
  beforeSend?.();
  return undici.fetch(url, { ...options, dispatcher: current.agent });
}
