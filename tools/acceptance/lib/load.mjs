/**
 * 固定负载生成：idle 不产生请求；replay 周期性重放状态快照；
 * calendar 周期性请求用量日历。绝对时间触发，迟到样本记入 gaps，不补发。
 */
export function createLoad({ kind = "idle", durationMs = 2000, host, gapToleranceMs = 50 } = {}) {
  if (!["idle", "replay", "calendar"].includes(kind)) throw new Error("未知负载：" + kind);
  let startedAt = 0;
  const samples = [];
  const gaps = [];
  let timer = null;
  let stopped = false;
  let seq = 0;

  async function tick(index) {
    if (stopped) return;
    // 第 index 拍（从 0 起）安排在 (index + 1) * 100ms；0ms 处不排拍，
    // 否则首拍总是恰好晚一个周期，且之后每个 tick 都被误判为迟到。
    const scheduledAt = (index + 1) * 100;
    const actualAt = performance.now() - startedAt;
    if (actualAt - scheduledAt > gapToleranceMs) {
      gaps.push({ scheduledAt, actualAt });
      return;
    }
    try {
      if (kind === "replay") await host.get("/plugins/dsh-pool/status");
      if (kind === "calendar") await host.get("/plugins/dsh-connect/usage");
      samples.push(actualAt);
    } catch {
      /* 负载失败由 host.counters.failures 记录，不在这里吞掉指标口径 */
    }
  }

  function scheduleNext() {
    if (kind === "idle" || stopped) return;
    const index = seq++;
    const delay = Math.max(0, (index + 1) * 100 - (performance.now() - startedAt));
    timer = setTimeout(async () => {
      await tick(index);
      scheduleNext();
    }, delay);
  }

  return {
    kind,
    start() {
      startedAt = performance.now();
      if (kind !== "idle") {
        scheduleNext();
      }
      return this;
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      return { kind, samples: samples.length, gaps };
    },
  };
}
