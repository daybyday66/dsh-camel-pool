// R1 最小隔离诊断。与采样入口分离，不作为性能数据。
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { ensure, PINS } from "./identity.mjs";
import { createLoad } from "./load.mjs";
const round = (value) => Math.round(value * 1000) / 1000;
export async function isolate({ host, tree, scenario, kind, durationMs, name, id, digest }) {
  let stage, timer, load, row, failure;
  try {
    stage = "import";
    const cpuStart = process.cpuUsage();
    let peakRss = process.memoryUsage().rss;
    const sample = () => { peakRss = Math.max(peakRss, process.memoryUsage().rss); };
    timer = setInterval(sample, 100);
    const importStart = performance.now();
    const plugin = await import(pathToFileURL(join(tree, "lib", "index.js")));
    const importMs = performance.now() - importStart;

    stage = "apply";
    const applyStart = performance.now();
    plugin.apply(host.ctx, { autoCheckin: false });
    const applyMs = performance.now() - applyStart;
    stage = "adapter";
    while (!host.adapter() && performance.now() - applyStart < 10000) await delay(10);
    ensure(host.adapter(), "adapter");

    // R1 只做离线自检。这些请求计入诊断计数，不能当正式 idle 或首屏性能样本。
    stage = "settings";
    const settings = await host.get("/plugins/dsh-connect/settings");
    ensure(settings.autoCheckin === false, "settings");
    stage = "status";
    const start = performance.now();
    const status = await host.get("/plugins/dsh-pool/status");
    const statusAtMs = performance.now();
    stage = "fixture";
    ensure(scenario === "E" && !status.pool?.routes?.length && !status.routes?.length, "fixture");

    stage = "load";
    load = createLoad({ kind, durationMs, host }).start();
    await delay(durationMs);
    const stats = await load.stop();
    load = null;
    const cpu = process.cpuUsage(cpuStart);
    sample();
    row = {
      id, sha: PINS[name], digest, tree: name, scenario, load: kind,
      importMs: round(importMs), applyMs: round(applyMs), adapterMs: round(host.adapterAt()),
      firstModelMs: null, firstModelReason: "empty",
      firstStatusMs: round(statusAtMs - start), statusAtMs: round(statusAtMs),
      cpuMs: round((cpu.user + cpu.system) / 1000), peakRssMiB: round(peakRss / 1048576),
      loadSamples: stats.samples, loadExpected: stats.expected, loadGaps: stats.gaps.length, loadFailures: stats.failed,
    };
    if (stats.failed || stats.gaps.length || stats.samples !== stats.expected || (kind !== "idle" && !stats.samples)) {
      failure = "load";
    }
    return { row, failure };
  } catch {
    return { failure: stage };
  } finally {
    clearInterval(timer);
    await load?.stop();
  }
}
