import { registerPoolRoute } from "../../core/route-registry.js";
import { entryOf } from "../../core/route-table.js";
import { disabledModelsFor, HUB_DEFAULTS } from "../../core/panel-preferences.js";
import { observeAutoDrivers, startDriverRoute } from "../../drivers/registry.js";

/** Start existing and later single-route drivers. Keep async starts tied to their registration. */
export function mountAutoRoutes({ ctx, readPreferences, load: loadDriver, tasks }) {
  const mounts = new Map();
  let starting = true;
  const stop = observeAutoDrivers((kind, driver) => {
    mounts.get(kind)?.();
    if (!driver) return;
    const controller = new AbortController();
    const { signal } = controller;
    let unregister;
    mounts.set(kind, () => {
      mounts.delete(kind);
      controller.abort();
      unregister?.();
    });
    const job = loadDriver(kind, async () => {
      const route = await startDriverRoute(kind, { ctx, signal, readPreferences });
      if (!route) return;
      if (signal.aborted || entryOf(route.key)) {
        route.dispose?.();
        if (!signal.aborted) throw new Error("duplicate route key: " + route.key);
        return;
      }
      const hidden = route.hidden;
      route.hidden = () => [
        ...(hidden?.call(route) ?? []),
        ...disabledModelsFor(route.providerId, { ...HUB_DEFAULTS, ...readPreferences() }, route.channelId),
      ];
      const remove = registerPoolRoute(route);
      unregister = () => {
        remove();
        try { route.dispose?.(); } catch (error) { ctx.logger?.warn?.("driver cleanup failed", error); }
      };
      if (signal.aborted) unregister();
    });
    if (starting) tasks.push(job);
  });
  starting = false;
  return () => {
    stop();
    for (const unmount of mounts.values()) unmount();
  };
}
