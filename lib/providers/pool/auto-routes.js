import { registerPoolRoute } from "../../core/route-registry.js";
import { afterRouteDrained } from "../../core/route-table.js";
import { disabledModelsFor, HUB_DEFAULTS } from "../../core/panel-preferences.js";
import { waitForRoute } from "../../core/stream-reader.js";
import { disposeDriverRoute, observeAutoDrivers, startDriverInstance, startDriverRoute } from "../../drivers/registry.js";

// Abort the wait even when the driver ignores its signal. A late result belongs
// to the abandoned attempt and must never be offered to the registry.
async function startWithinBudget(controller, driver, start, logger) {
  const ms = driver.startTimeoutMs;
  const budget = Number.isFinite(ms) && ms > 0 ? ms : 8000;
  const timer = setTimeout(() => controller.abort(new Error("driver start timed out: " + driver.kind)), budget);
  timer.unref?.();
  try {
    return await waitForRoute(start, controller.signal, route => disposeDriverRoute(route, logger));
  } finally {
    clearTimeout(timer);
  }
}

function retire({ route, controller }, logger) {
  afterRouteDrained(route, () => {
    controller.abort();
    disposeDriverRoute(route, logger);
  });
}

/** Start optional account drivers independently of the host's ready notification. */
export async function mountOptionalRoute(options) {
  const { driver, ctx, configured, addDisposer } = options;
  const controller = new AbortController();
  const { signal } = controller;
  let active;
  addDisposer(() => {
    if (!active) return controller.abort();
    active.remove();
    retire(active, ctx.logger);
  });
  let route;
  try {
    route = await startWithinBudget(controller, driver,
      () => startDriverRoute(driver.kind, ctx.logger, { configured, signal }), ctx.logger);
    if (!route || signal.aborted) return;
    registerPoolRoute(route, { onCommit(remove) { active = { route, controller, remove }; } });
  } finally {
    if (!active) {
      controller.abort();
      disposeDriverRoute(route, ctx.logger);
    }
  }
}

/** Each kind has one serving instance and at most one uncommitted start. */
export function mountAutoRoutes({ ctx, readPreferences, load: loadDriver, tasks }) {
  const slots = new Map();
  function unmount(kind) {
    const slot = slots.get(kind);
    if (!slot) return;
    slots.delete(kind);
    slot.pending?.controller.abort();
    slot.pending?.settle(false);
    slot.pending = undefined;
    if (slot.active) {
      slot.active.remove();
      retire(slot.active, ctx.logger);
    }
  }

  let starting = true;
  const stop = observeAutoDrivers((kind, driver, settle) => {
    if (!driver) return unmount(kind);
    const slot = slots.get(kind) ?? { owner: Symbol(kind) };
    slots.set(kind, slot);
    const controller = new AbortController();
    const { signal } = controller;
    const attempt = { controller, settle };
    const pending = slot.pending;
    slot.pending = attempt;
    pending?.controller.abort();
    const job = loadDriver(kind, async () => {
      let route, committed = false;
      try {
        route = await startWithinBudget(controller, driver,
          () => startDriverInstance(driver, { ctx, signal, readPreferences }), ctx.logger);
        if (!route || signal.aborted || slot.pending !== attempt) return;
        const hidden = route.hidden;
        route.hidden = () => [
          ...(hidden?.call(route) ?? []),
          ...disabledModelsFor(route.providerId, { ...HUB_DEFAULTS, ...readPreferences() }, route.channelId),
        ];
        const previous = slot.active;
        registerPoolRoute(route, {
          owner: slot.owner, previous: previous?.route,
          onCommit(remove) {
            committed = true;
            slot.active = { route, controller, remove };
            slot.pending = undefined;
            settle(true);
          },
        });
        if (previous) retire(previous, ctx.logger);
      } catch (error) {
        if (slot.pending === attempt) throw error;
      } finally {
        if (!committed) {
          if (slot.pending === attempt) {
            slot.pending = undefined;
            settle(false);
            if (!slot.active) slots.delete(kind);
          }
          controller.abort();
          disposeDriverRoute(route, ctx.logger);
        }
      }
    });
    if (starting) tasks.push(job);
  });
  starting = false;
  return () => {
    stop();
    for (const kind of slots.keys()) unmount(kind);
  };
}
