import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { ensure } from "./identity.mjs";
import { localServer } from "./virtual.mjs";

// 同一个槽位先走 A 再走 B。两台代理仅回包，不透传；直连命中或旧连接复用均为失败。
export async function switchProxy(host, file, observed, entry) {
  const hook = registerHooks({
    resolve(name, context, next) {
      return name === "undici" ? { url: pathToFileURL(entry).href, shortCircuit: true } : next(name, context);
    },
  });
  const { routeFetch, releaseRouteProxy } = await import(file("lib/shared/proxy.js"));
  const id = "virt-a";
  const hits = [0, 0];
  try {
    const origin = host.guard.allow(await localServer(host, () => { throw new Error("direct"); }));
    const proxies = [];
    for (const index of [0, 1]) {
      proxies.push(host.guard.allow(await localServer(host, (req, res) => {
        ensure(req.url === origin + "/probe", "proxy");
        hits[index]++;
        res.end(String(index));
      })));
    }
    for (const index of [0, 1]) {
      const response = await routeFetch({ id, customSlotVersion: 1, proxyMode: "custom", proxyUrl: proxies[index] },
        origin + "/probe", { signal: AbortSignal.timeout(2000) });
      ensure(response.ok && await response.text() === String(index), "proxy");
    }
    observed.proxyHits = hits;
  } finally {
    releaseRouteProxy(id);
    hook.deregister();
  }
}
