import { monitorEventLoopDelay } from "node:perf_hooks";

/**
 * 单调时间采样器。时钟可注入，计时漂移必须显式记录，不复制样本。
 * 所有时间都以“本轮起点”为零点，跨进程不相减 performance.now()。
 */
export function createSampler({ clock = () => performance.now(), gapToleranceMs = 500 } = {}) {
  // clock 可以是函数，也可以是 { now() } 对象（测试注入的假时钟就是后者）。
  const now = typeof clock === "function" ? clock : () => clock.now();
  const startedAt = now();
  const marks = {};
  const samples = [];
  const gaps = [];
  let disposed = false;
  let last = -Infinity;

  const at = () => round(now() - startedAt);

  return {
    startedAt,
    markOnce(name, extra = {}) {
      if (disposed || Object.hasOwn(marks, name)) return false;
      marks[name] = { ...extra, at: at() };
      return true;
    },
    mark(name, extra = {}) {
      if (disposed) return false;
      marks[name] = { ...extra, at: at() };
      return marks[name];
    },
    tick(scheduledAt) {
      if (disposed || scheduledAt <= last) return false;
      const current = at();
      if (current < scheduledAt) return false;
      last = scheduledAt;
      const lateMs = current - scheduledAt;
      if (lateMs > gapToleranceMs) {
        gaps.push({ scheduledAt: round(scheduledAt), actualAt: round(current), lateMs: round(lateMs) });
        return false;
      }
      samples.push({ scheduledAt: round(scheduledAt), at: round(current) });
      return true;
    },
    snapshot() {
      return {
        startedAt,
        marks: Object.fromEntries(Object.entries(marks).map(([key, value]) => [key, value.at ?? value])),
        markDetails: { ...marks },
        samples: [...samples],
        gaps: [...gaps],
      };
    },
    dispose() {
      disposed = true;
    },
  };
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// 窗口锚定进程原点，首个 CPU 数值包括 JS 可见之前的进程开销。
// 跨窗只记一次实际观测，保留迟到量并使整轮失效，绝不平均分配 CPU。
export function createWindows({ maxWindows = Infinity } = {}) {
  const windows = [], gaps = [];
  let next = 1000, previous = 0, start = 0;
  return {
    windows, gaps,
    deadline: () => next,
    done: () => windows.length >= maxWindows || gaps.length > 0,
    observe(at, { user, system }, details = {}) {
      if (windows.length >= maxWindows) return;
      const total = user + system;
      if (at < next || total < previous) throw new Error("non-monotonic observation");
      const scheduledAt = next;
      next = (Math.floor(at / 1000) + 1) * 1000;
      if (at - scheduledAt > 500) {
        gaps.push({ scheduledAt, actualAt: at, lateMs: round(at - scheduledAt) });
      } else {
        windows.push({ start, scheduledAt, at, cpuMs: (total - previous) / 1000, ...details });
      }
      previous = total;
      start = at;
    },
    total: () => previous / 1000,
    windowCpuMs: () => round(windows.reduce((sum, w) => sum + w.cpuMs, 0)),
    peak: () => gaps.length || !windows.length ? null : Math.max(...windows.map(w => w.cpuMs)),
  };
}

const memory = () => {
  const { rss, heapUsed } = process.memoryUsage();
  return { rssMiB: round(rss / 1048576), heapMiB: round(heapUsed / 1048576) };
};

const emptyIo = () => ({ registryReads: 0, authScans: 0, reads: 0, bytes: 0, stats: 0, writes: 0, failures: 0, pending: 0 });

export function startObservation(enabled, firstObservableMs = performance.now(), { maxWindows = Infinity, onGap } = {}) {
  const sampleStartMs = performance.now();
  const initial = memory();
  const meter = createWindows({ maxWindows });
  const loop = monitorEventLoopDelay({ resolution: 10 });
  let timer, stopped = false;
  let counters = () => ({ io: emptyIo(), modelCalls: 0, probeCalls: 0, pending: 0, requests: 0 });
  function schedule() {
    if (stopped || meter.done()) return;
    const wait = Math.max(0, Math.ceil(meter.deadline() - performance.now()));
    timer = setTimeout(() => {
      if (stopped || meter.done()) return;
      const now = performance.now();
      if (now >= meter.deadline()) {
        meter.observe(now, process.cpuUsage(), { ...memory(), ...counters() });
        if (meter.gaps.length > 0) {
          onGap?.(meter.gaps[0]);
          return;
        }
      }
      schedule();
    }, wait);
  }
  if (enabled) {
    loop.enable();
    schedule();
  }
  function dispose() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    loop.disable();
  }
  return {
    enabled,
    track(fn) { counters = fn; },
    dispose,
    partial() {
      return {
        enabled,
        firstObservableMs,
        sampleStartMs,
        windows: [...meter.windows],
        gaps: [...meter.gaps],
        initial,
        final: memory(),
      };
    },
    finish() {
      const endMs = performance.now();
      const cpu = process.cpuUsage();
      dispose();
      if (enabled && !meter.done() && endMs >= meter.deadline()) meter.observe(endMs, cpu, { ...memory(), ...counters() });
      const final = memory();
      const cpuMs = (cpu.user + cpu.system) / 1000;
      return {
        enabled, firstObservableMs, sampleStartMs, endMs, cpuMs, tailCpuMs: round(cpuMs - meter.total()),
        peakCpuMs: meter.peak(), windows: meter.windows, gaps: meter.gaps,
        loopP99Ms: enabled && loop.count ? round(loop.percentile(99) / 1e6) : null,
        loopSamples: loop.count, initial, final,
        peakRssMiB: Math.max(initial.rssMiB, final.rssMiB, ...meter.windows.map(w => w.rssMiB)),
      };
    },
  };
}
