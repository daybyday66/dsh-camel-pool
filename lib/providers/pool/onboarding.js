import { readRegistry } from "../../channel-registry.js";
import { builtinIds, hasLocalKey } from "../../drivers/builtin-keys.js";
import { createDriverRoute } from "../../drivers/registry.js";
import { registerPoolRoute } from "../../core/route-registry.js";
import { poolRoutes } from "../../core/route-table.js";
import { invalidatePoolCredits, refreshPoolCredits } from "../../core/credits-service.js";
import { registerCustomRoutes } from "./custom-routes.js";
import { mountOptionalRoute } from "./auto-routes.js";
import { bailianRoute, qiniuRoute, createBailianCreditsReader, createBailianKeyReader, createQiniuKeyReader } from "./routes-builtin.js";

const readers = { bailian: createBailianKeyReader, qiniu: createQiniuKeyReader };
const routeFor = id => poolRoutes().find(route => route.key === id);

// Share the owner, credential scope and shutdown signal with the initial pool.
// Only the selected route may be added. Never recycle the proxy or other slots.
export function createPoolSetup(options) {
  const { ctx, config, credScope, providers, readPreferences, signal, addDisposer, live, ready } = options;
  const pending = new Map();
  const external = async id => Boolean(await readers[id](credScope, { externalOnly: true })());
  const canBindBuiltin = async id => {
    if (!builtinIds.includes(id) || signal.aborted) return false;
    await ready;
    const route = routeFor(id);
    return !signal.aborted && (!route || route.kind === id) &&
      !readRegistry().channels.some(entry => entry.id === id) && !await external(id) && !signal.aborted;
  };

  async function mount(entry, saved) {
    await ready;
    signal.throwIfAborted();
    const { id, kind } = entry;
    const driver = providers.find(p => p.kind === kind);
    if (kind === "custom") {
      const current = readRegistry().channels.find(item => item.id === id);
      if (current?.kind !== kind || current.customSlotVersion !== entry.customSlotVersion) return "missing";
      if (saved) live.get(id)?.();
      await registerCustomRoutes({ onlyId: id, skipExisting: true, live, ctx: credScope, logger: ctx.logger,
        readPreferences, signal, addDisposer });
    } else if (builtinIds.includes(kind)) {
      if (!routeFor(id)) {
        const read = readers[id](credScope);
        if (!await read().catch(() => "")) return "credential";
        signal.throwIfAborted();
        if (!routeFor(id)) options.addDisposer(registerPoolRoute(id === "bailian"
          ? bailianRoute(read, createBailianCreditsReader(credScope, config.loopbackBase)) : qiniuRoute(read)));
      }
    } else if (driver && !driver.provider.loadError) {
      if (saved) driver.provider.invalidateCredential?.();
      if (!routeFor(id)) {
        if (kind === "codearts") {
          options.addDisposer(registerPoolRoute(createDriverRoute(kind, driver.provider.createCodeartsTokenReader())));
          options.addDisposer(driver.provider.startCodeartsRefresh?.(undefined, undefined, ctx.logger));
        } else if (kind === "doubao") {
          options.addDisposer(registerPoolRoute(createDriverRoute(kind, { logger: ctx.logger })));
        } else if (typeof driver.driver?.start === "function") {
          await mountOptionalRoute({ driver: driver.driver, ctx, configured: true, addDisposer });
        }
      }
    }
    signal.throwIfAborted();
    if (!routeFor(id)) return kind === "custom" && !saved && !entry.authless ? "credential" : "dependency";
    if (routeFor(id).kind !== kind) return "conflict";
    invalidatePoolCredits(id);
    options.notify();
    void refreshPoolCredits({ only: [id] }).catch(() => {});
    return "mounted";
  }

  return {
    canBindBuiltin,
    remove: id => live.get(id)?.(),
    activate(entry, saved) {
      const previous = pending.get(entry.id) ?? Promise.resolve();
      const job = previous.catch(() => {}).then(() => mount(entry, saved)).finally(() => {
        if (pending.get(entry.id) === job) pending.delete(entry.id);
      });
      pending.set(entry.id, job);
      return job;
    },
    status() {
      return {
        running: !signal.aborted,
        mounted: poolRoutes().map(r => r.channelId ?? r.key),
        builtins: builtinIds.map(id => ({
          id, mounted: routeFor(id)?.kind === id,
          local: hasLocalKey(id),
          conflict: readRegistry().channels.some(entry => entry.id === id),
        })),
      };
    },
  };
}
