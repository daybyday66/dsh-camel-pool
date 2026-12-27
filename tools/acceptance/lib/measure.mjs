// 短测用实际入口及其路由表。模块级只依赖测量器，不预热任一目标树。
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { ensure } from "./identity.mjs";
import { modelId, wallets } from "./fixtures.mjs";
import { prepareFixture } from "./virtual.mjs";
import { observeIO } from "./io.mjs";
import { readStream } from "./metrics.mjs";
import { replay } from "./load.mjs";

const now = () => performance.now();
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const target = modelId("virt-a");

function checkStatus(status, keys, observed, refused) {
  ensure(status.provider === "dsh-pool" && Array.isArray(status.credits?.accounts), "provider");
  const routes = status.pool.routes;
  ensure(equal(routes.map(route => route.key).sort(), keys), "routes");
  const total = status.credits.total;
  ensure(total === (keys.length ? refused ? 31 : 80 : 0), "total");
  if (keys.length) {
    for (const wallet of wallets) {
      const route = routes.find(r => r.key === wallet.key);
      ensure(route.kind === wallet.key && !route.syntheticBalance, "kind");
      if (refused && wallet.key === "virt-a") ensure(route.remaining == null, "refusal");
      else ensure(route.remaining === wallet.remaining, "balance");
      ensure(status.models.some(m => m.id === modelId(wallet.key) && equal(m.routes, [wallet.key])), "group");
    }
  }
  observed.total = total;
}

function checkCalendar(calendar, keys, observed) {
  const { within24h, within7d, within30d } = calendar.totals;
  const totals = [within24h, within7d, within30d];
  const items = calendar.days.flatMap(day => day.items);
  ensure(equal(totals, keys.length ? [19, 27, 32] : [0, 0, 0]) && items.length === keys.length, "expiry");
  for (const key of keys) {
    const item = items.find(entry => entry.route === key);
    const w = wallets.find(wallet => wallet.key === key);
    ensure(item?.amount === w.expiring && item.packageName === "Trial" && !item.estimated &&
      Date.parse(item.expiresAt) === Math.floor(performance.timeOrigin) + w.hours * 3600000, "package");
  }
  observed.expiry = totals;
}

async function chat(host, origin, timeline) {
  const adapter = host.adapter();
  const cfg = adapter.config ?? adapter.options;
  const apiKey = await cfg.resolveApiKey();
  const init = {
    method: "POST", headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
    body: JSON.stringify({ model: target, messages: [{ role: "user", content: "ping" }], stream: true }),
    signal: AbortSignal.timeout(3000),
  };
  timeline.chatStart = now();
  const response = await fetch(origin + "/v1/chat/completions", init);
  timeline.headers = now();
  ensure(response.ok && response.headers.get("content-type")?.includes("text/event-stream"), "chat");
  const frame = await readStream(response.body);
  timeline.content = frame.contentAtMs;
  timeline.streamEnd = frame.endAtMs;
}

const emptyIo = () => ({ registryReads: 0, authScans: 0, reads: 0, bytes: 0, stats: 0, writes: 0, failures: 0, pending: 0 });

export async function measure({ host, tree, scenario, kind, mode = "smoke", fault, transport, durationMs, sampler, timeline, events, gapSignal }) {
  const formal = mode === "full";
  const file = path => pathToFileURL(join(tree, path));
  const registry = join(process.env.DSH_HOME, "connect-channels.json");
  ensure(existsSync(registry) === (scenario !== "F"), "registry");
  const keys = ["T", "X"].includes(scenario) ? wallets.map(w => w.key) : [];
  const idle = kind === "idle";
  const refused = fault === "refused";
  const streaming = !idle && keys.length && !refused;
  const io = sampler.enabled ? observeIO(process.env.DSH_HOME) : null;
  let fixture;
  sampler.track(() => ({
    io: io ? io.snapshot() : emptyIo(),
    modelCalls: fixture?.observed.modelCalls ?? 0,
    probeCalls: fixture?.observed.probeCalls ?? 0,
    pending: fixture?.observed.pending ?? 0,
    requests: host.counters.requests,
  }));
  let watch;
  try {
    fixture = await prepareFixture(host, scenario, fault, timeline);
    const { observed } = fixture;
    const setup = process.cpuUsage();
    events.beforeImportCpuMs = (setup.user + setup.system) / 1000;
    timeline.importStart = now();
    const plugin = await import(file("lib/index.js"));
    timeline.importEnd = now();
    timeline.registerStart = now();
    const { poolRoutes } = await import(file("lib/core/route-table.js"));
    const { poolRouteCredits } = await import(file("lib/core/credits-service.js"));
    const { readRegistry } = await import(file("lib/channel-registry.js"));
    if (keys.length) {
      const { registerDriver } = await import(file("lib/drivers/registry.js"));
      const { virtualDriver } = await import(file("scripts/fixtures/virtual-driver.js"));
      fixture.register(registerDriver, virtualDriver);
    }
    timeline.registerEnd = now();
    let stableSince;
    let failure;
    function inspect() {
      if (failure) return;
      try {
        const routes = poolRoutes();
        observed.keys = routes.map(r => r.key).sort();
        if (scenario !== "F") ensure(observed.keys.every(key => keys.includes(key)), "unexpectedRoute");
        if (streaming && timeline.model === undefined && host.adapter()) {
          observed.modelChecks++;
          const adapter = host.adapter();
          const cfg = adapter.config ?? adapter.options;
          const listed = cfg.profiles().get("dsh-pool").piProvider.getModels();
          const resolveFallback = adapter.resolveFallbackModel ?? cfg.resolveFallbackModel;
          if (listed.some(m => m.id === target) && resolveFallback(target)?.id === target &&
              routes.some(r => r.key === "virt-a" && r.panel?.readOnly)) timeline.model = now();
        }
        if (timeline.warm === undefined && timeline.mounted !== undefined && scenario !== "F") {
          const ready = equal(keys, observed.keys) && !observed.pending && equal(keys, observed.settled) &&
            routes.every(r => r.panel?.readOnly && (refused && r.key === "virt-a"
              ? observed.failedProbes > 0 : poolRouteCredits(r.key)?.remaining === wallets.find(w => w.key === r.key).remaining));
          if (!ready) stableSince = undefined;
          else {
            stableSince ??= now();
            if (now() - stableSince >= 20) timeline.warm = now();
          }
        }
        if (watch && scenario !== "F" && timeline.warm !== undefined && (!streaming || timeline.model !== undefined)) {
          clearInterval(watch);
          watch = null;
        }
      } catch (error) { failure = error; }
    }
    events.catalog = () => {
      observed.catalogEvents++;
      if (streaming && !timeline.model) queueMicrotask(inspect);
    };
    timeline.applyStart = now();
    plugin.apply(host.ctx, { autoCheckin: false });
    timeline.applyEnd = now();
    ensure(host.adapterAt() >= timeline.applyStart && host.adapterAt() <= timeline.applyEnd, "adapter");
    watch = setInterval(inspect, 10);
    const result = await replay({
      idle, calendar: kind === "calendar", start: timeline.applyEnd, durationMs, fault, formal, signal: gapSignal,
      async batch() {
        if (failure) throw failure;
        for (let i = 0; i < 3; i++) {
          const replies = await Promise.allSettled(["status", "models", "auth"].map(path => host.get("/plugins/dsh-connect/" + path)));
          ensure(replies.every(reply => reply.status === "fulfilled"), "panel");
          const hub = replies[0].value;
          ensure(hub.preferences?.autoCheckin === false, "settings");
          for (const key of keys) ensure(hub.channels.some(c => c.id === key && c.readOnly === true), "readonly");
        }
        const statusStart = now();
        checkStatus(await host.get("/plugins/dsh-pool/status"), keys, observed, refused);
        if (timeline.status === undefined) {
          timeline.statusStart = statusStart;
          timeline.status = now();
        }
        if (kind === "calendar") checkCalendar(await host.get("/plugins/dsh-connect/calendar"), keys, observed);
      },
      chat: streaming ? async () => {
        ensure(timeline.model && timeline.mounted, "model");
        await chat(host, events.origin, timeline);
      } : undefined,
    });
    inspect();
    if (failure) throw failure;
    ensure(timeline.mounted && host.registrations() === 1, "mounted");
    ensure(scenario === "F" || timeline.warm, "warm");
    ensure(observed.chatHits === Number(Boolean(streaming)), "hits");
    if (fault === "portOccupied") ensure(host.guard.collisions === 1, "collision");
    if (fault === "proxySwitch") {
      const { switchProxy } = await import("./proxy-switch.mjs");
      await switchProxy(host, file, observed, transport);
    }
    const stats = sampler.finish();
    stats.beforeImportCpuMs = (setup.user + setup.system) / 1000;
    stats.io = io?.snapshot() ?? null;
    io?.dispose();
    // 事后只读核对，不把工具主动读注册表计入被测 I/O。
    ensure(existsSync(registry), "registry");
    const explicit = readRegistry().explicit;
    ensure(explicit === (scenario !== "F"), "registry");
    observed.explicit = explicit;
    observed.collisions = host.guard.collisions;
    const reason = idle ? "idle" : refused ? "refused" : "empty";
    return {
      performance: formal, fault: fault || null, timeline, observed, stats, schedule: result,
      importMs: timeline.importEnd - timeline.importStart, applyMs: timeline.applyEnd - timeline.applyStart,
      adapterMs: host.adapterAt(), mountedMs: timeline.mounted, warmAtMs: timeline.warm ?? null,
      warmAtReason: timeline.warm ? "observed" : "defaults",
      firstModelMs: timeline.model ?? null, firstModelReason: timeline.model ? "observed" : reason,
      firstStatusMs: idle ? null : timeline.status - timeline.statusStart,
      firstStatusReason: idle ? "idle" : "observed", statusAtMs: timeline.status ?? null,
      firstChunkMs: streaming ? timeline.content - timeline.chatStart : null, firstChunkReason: streaming ? "observed" : reason,
      cpuMs: stats.cpuMs, peakRssMiB: stats.peakRssMiB,
    };
  } finally {
    clearInterval(watch);
    events.catalog = undefined;
    io?.dispose();
  }
}
