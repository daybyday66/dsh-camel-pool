import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { ensure } from "./identity.mjs";
import { creditDocument, modelId, wallets } from "./fixtures.mjs";

// 仅重选夹具监听，不重发请求。与 scripts/_m4-host 的 Fetch 端口范围一致。
const forbidden = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061,
  6000, 6566, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
export async function localServer(host, handle) {
  const server = createServer((req, res) => {
    Promise.resolve().then(() => handle(req, res)).catch(() => {
      host.errors.push("fixture");
      res.destroy();
    });
  });
  for (let i = 0; i < 16; i++) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    if (port >= 1024 && !forbidden.has(port)) {
      host.ctx.effect(() => () => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      }));
      return server;
    }
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error("fixture port");
}

export async function prepareFixture(host, scenario, fault, timeline) {
  const active = scenario === "T" || scenario === "X";
  const observed = {
    modelCalls: 0, probeCalls: 0, creditHits: 0, chatHits: 0, failedProbes: 0, pending: 0,
    total: null, keys: [], expiry: null, catalogEvents: 0, modelChecks: 0, settled: [],
  };
  if (!active) return { observed, register() {} };
  const settled = new Set();
  const originMs = Math.floor(performance.timeOrigin);
  const upstream = await localServer(host, async (req, res) => {
    const wallet = wallets.find(w => req.url === "/balance/" + w.key);
    if (req.method === "GET" && wallet) {
      observed.creditHits++;
      if (fault === "refused" && wallet.key === "virt-a") return res.writeHead(503).end();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(creditDocument(wallet, originMs)));
      return;
    }
    ensure(req.method === "POST" && req.url === "/v1/chat/completions", "chat-path");
    let body = "";
    for await (const chunk of req) body += chunk;
    ensure(JSON.parse(body).model === modelId("virt-a") && req.headers.authorization === "Bearer fixture-token", "chat-model");
    observed.chatHits++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(': ping\n\ndata: {"choices":[{"delta":{"content":""}}]}\n\n');
    await delay(20);
    res.end('data: {"choices":[{"delta":{"content":"fixture reply"}}]}\n\ndata: [DONE]\n\n');
  });
  const origin = host.guard.allow(upstream);
  if (fault === "portOccupied") {
    const occupied = await localServer(host, () => { throw new Error("reserved port hit"); });
    host.guard.reserve(occupied);
    process.env.DSH_POOL_SHIM_PORT = String(occupied.address().port);
  }
  function register(registerDriver, virtualDriver) {
    for (const wallet of wallets) {
      const { key } = wallet;
      const base = virtualDriver(origin, creditDocument(wallet, originMs).earliestExpiry);
      const create = () => ({
        ...base.create(),
        models() {
          observed.modelCalls++;
          return [{ id: modelId(key), name: "Virtual " + key, rate: 1 }];
        },
        async credits() {
          observed.probeCalls++;
          observed.pending++;
          try {
            const response = await fetch(origin + "/balance/" + key, { signal: AbortSignal.timeout(3000) });
            if (!response.ok) {
              await response.body.cancel();
              throw new Error("probe refused");
            }
            return await response.json();
          } catch (error) {
            observed.failedProbes++;
            throw error;
          } finally {
            observed.pending--;
            settled.add(key);
            observed.settled = [...settled].sort();
          }
        },
      });
      const remove = registerDriver({
        ...base, kind: key, displayName: "Virtual " + key, create,
        async start() {
          if (key === "virt-a") {
            timeline.driverStart = performance.now();
            if (fault === "lateCredentials") await delay(500);
          }
          return create();
        },
      });
      host.ctx.effect(() => remove);
    }
  }
  return { observed, register };
}
