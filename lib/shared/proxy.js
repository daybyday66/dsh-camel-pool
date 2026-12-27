import { customRouteVersion } from "../channel-registry.js";
import { directFetch } from "./net-rescue.js";
import { migrateRouteProxy } from "../state/migrations.js";

const dispatchers = new Map();
const mounts = new Map();

function drain(agent) {
  // close() stops accepting work but lets an already delivered SSE body finish.
  try { void Promise.resolve(agent?.close()).catch(() => {}); } catch {}
}

export function releaseRouteProxy(id) {
  const current = dispatchers.get(id);
  if (!current) return;
  dispatchers.delete(id);
  drain(current.agent);
}

/** Only mounted slots keep an idle dispatcher. Panel-only probes drain after use. */
export function retainRouteProxy(entry) {
  const { id } = entry;
  mounts.set(id, entry);
  return () => {
    if (mounts.get(id) !== entry) return;
    mounts.delete(id);
    releaseRouteProxy(id);
  };
}

function unsupported(socks) {
  return Object.assign(new Error(socks
    ? "当前宿主的 Undici 不支持 SOCKS5 独立代理"
    : "当前宿主无法加载支持独立代理的 Undici"), {
    code: socks ? "socks5-unavailable" : "undici-unavailable",
  });
}

// Capability is about the installed transport, not reachability of the chosen
// endpoint. Constructing an agent opens no network connection.
async function createTransport(proxyUrl) {
  let undici;
  try { undici = await import("undici"); }
  catch { throw unsupported(false); }
  if (typeof undici.fetch !== "function") throw unsupported(false);
  const socks = proxyUrl.startsWith("socks5:");
  const Agent = socks ? undici.Socks5ProxyAgent : undici.ProxyAgent;
  let agent;
  try {
    agent = new Agent(proxyUrl);
    if (typeof agent.dispatch !== "function" || typeof agent.close !== "function") throw unsupported(socks);
    return { agent, fetch: undici.fetch };
  } catch {
    drain(agent);
    throw unsupported(socks);
  }
}

/** Validate a parsed proxy before writing. Never replace a live agent on failure. */
export async function checkRouteProxy(fields) {
  if (fields.proxyMode !== "custom") return;
  const { agent } = await createTransport(fields.proxyUrl);
  drain(agent);
}

function assertCurrent(entry) {
  if (entry.customRouteVersion !== undefined && entry.customRouteVersion !== customRouteVersion(entry.id)) {
    throw new Error("自定义路由已变更，请重试");
  }
}

/**
 * @param {import("./pool-contracts.js").CamelChannel} entry
 * @param {string} url
 * @param {RequestInit & {beforeSend?: () => void}} [init]
 * @returns {Promise<Response>}
 */
export async function routeFetch(entry, url, init = {}) {
  const { proxyMode, proxyUrl } = migrateRouteProxy(entry);
  const { beforeSend, ...options } = init;
  assertCurrent(entry);
  const check = () => {
    assertCurrent(entry);
    beforeSend?.();
  };
  if (proxyMode === "direct") return directFetch(url, { ...options, beforeSend: check });
  if (proxyMode === "inherit") {
    check();
    return globalThis.fetch(url, options);
  }

  // Reserve before the first await. A switch/unload can retire a pending
  // import, and its late result must not take ownership of the new slot.
  const { id, customRouteVersion: version } = entry;
  let current = dispatchers.get(id);
  if (!current || current.proxyUrl !== proxyUrl || current.version !== version) {
    releaseRouteProxy(id);
    current = { proxyUrl, version, pending: createTransport(proxyUrl), users: 0 };
    dispatchers.set(id, current);
  }
  current.users++;
  try {
    const { agent, fetch } = await current.pending;
    if (dispatchers.get(id) !== current) {
      if (!current.agent && current.users === 1) drain(agent);
      throw new Error("自定义路由代理已切换或卸载");
    }
    current.agent = agent;
    check();
    // No direct/global fallback on a rejected proxy, including a failed CONNECT.
    return await fetch(url, { ...options, dispatcher: agent });
  } finally {
    current.users--;
    const mounted = mounts.get(id);
    if (dispatchers.get(id) === current && (!current.agent ||
        (!current.users && (!mounted || mounted.customSlotVersion !== entry.customSlotVersion)))) {
      releaseRouteProxy(id);
    }
  }
}
