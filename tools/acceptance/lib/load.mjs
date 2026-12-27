/**
 * 固定负载生成：idle 不产生请求；replay 周期性重放状态快照；
 * calendar 周期性请求到期日历。绝对时间触发，迟到样本记入 gaps，不补发。
 */
export function createLoad({ kind = "idle", durationMs = 2000, host, gapToleranceMs = 50 } = {}) {
  if (!["idle", "replay", "calendar"].includes(kind)) throw new Error("未知负载：" + kind);
  let startedAt = 0;
  const samples = [];
  const gaps = [];
  let timer = null;
  let stopped = false;
  let seq = 0;
  let pending;
  let failed = 0;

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
      if (kind === "calendar") await host.get("/plugins/dsh-connect/calendar");
      samples.push(actualAt);
    } catch {
      failed++;
    }
  }

  function scheduleNext() {
    if (kind === "idle" || stopped) return;
    if ((seq + 1) * 100 >= durationMs) return;
    const index = seq++;
    const delay = Math.max(0, (index + 1) * 100 - (performance.now() - startedAt));
    timer = setTimeout(async () => {
      pending = tick(index);
      await pending;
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
      await pending;
      const expected = kind === "idle" ? 0 : Math.max(0, Math.ceil(durationMs / 100) - 1);
      return { kind, samples: samples.length, gaps, failed, expected };
    },
  };
}

// 只用于短测。四个固定批次各含三次并发扇出和一次池快照，聊天独立记账。
export async function replay({ idle, calendar, start, durationMs, fault, batch, chat }) {
  const schedule = [];
  const pause = async deadline => {
    while (performance.now() < deadline) await new Promise(r => setTimeout(r, Math.ceil(deadline - performance.now())));
  };
  if (!idle) {
    const first = fault === "lateCredentials" ? 0.5 : 0.2;
    const interval = (0.88 - first) / 3;
    const jobs = Array.from({ length: 4 }, (_, i) => ({ at: first + i * interval, run: batch, kind: calendar ? "calendar" : "replay" }));
    if (chat) jobs.splice(1, 0, { at: first + interval / 2, run: chat, kind: "chat" });
    for (const job of jobs) {
      const scheduledAt = start + job.at * durationMs;
      await pause(scheduledAt);
      const actualAt = performance.now();
      if (actualAt - scheduledAt > 100) throw Object.assign(new Error("late load"), {
        code: "gap", gap: { kind: "load", scheduledAt, actualAt },
      });
      await job.run();
      schedule.push({ kind: job.kind, scheduledAt, actualAt, end: performance.now() });
    }
  }
  await pause(start + durationMs);
  return schedule;
}
