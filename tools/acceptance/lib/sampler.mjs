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

  const at = () => round(now() - startedAt);

  return {
    startedAt,
    markOnce(name, extra = {}) {
      if (Object.hasOwn(marks, name)) return false;
      marks[name] = { at: at(), ...extra };
      return true;
    },
    mark(name, extra = {}) {
      marks[name] = { at: at(), ...extra };
      return marks[name];
    },
    tick(scheduledAt) {
      if (disposed) return false;
      const current = now();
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
