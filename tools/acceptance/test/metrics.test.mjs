/**
 * P01 口径负例（先红后绿）。十条口径异常各自至少一条失败用例。
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  createCounters,
  createCpuMeter,
  createFailure,
  createGate,
  createRunTracker,
  isFirstFrame,
  summarize,
} from "../lib/metrics.mjs";
import { createSampler } from "../lib/sampler.mjs";

const PIN = "ac79bf8d02ec309926e61bf5e48ba9ae43507f14";

function fakeClock() {
  return {
    t: 0,
    now() {
      return this.t;
    },
  };
}

test("P01-1 apply 完成不等于首个模型可用", () => {
  const clock = fakeClock();
  const sampler = createSampler({ clock });
  try {
    sampler.markOnce("import");
    clock.t = 40;
    sampler.markOnce("apply");
    const pending = sampler.snapshot();
    assert.equal(pending.marks.apply, 40);
    assert.equal(pending.marks.firstModel, undefined, "apply 之后首个模型还不可用");
    clock.t = 75;
    sampler.markOnce("firstModel");
    assert.equal(sampler.snapshot().marks.firstModel, 75);
    assert.equal(sampler.snapshot().marks.apply, 40, "markOnce 不得被后续调用覆盖");
  } finally {
    sampler.dispose();
  }
});

test("P01-2 重复与迟到事件按 run + generation 丢弃", () => {
  const tracker = createRunTracker();
  const first = tracker.begin("run-1");
  assert.equal(tracker.accept("run-1", first), true);
  const second = tracker.begin("run-1");
  assert.equal(tracker.accept("run-1", first), false, "旧 generation 的迟到事件必须丢弃");
  assert.equal(tracker.accept("run-1", second), true);
  assert.equal(tracker.accept("run-2", second), false, "错误 run 必须丢弃");
  assert.equal(tracker.dropped, 2);
});

test("P01-3 空样本表不得伪造 0ms", () => {
  const empty = summarize([]);
  assert.equal(empty.n, 0);
  assert.equal(empty.median, null);
  assert.equal(empty.p95, null);
  assert.equal(empty.mean, null);
  const one = summarize([12]);
  assert.equal(one.n, 1);
  assert.equal(one.median, 12);
  assert.equal(one.p95, 12);
});

test("P01-4 headers、心跳与空 delta 都不算首帧", () => {
  assert.equal(isFirstFrame({ type: "headers" }), false);
  assert.equal(isFirstFrame({ type: "heartbeat" }), false);
  assert.equal(isFirstFrame({ type: "delta", text: "" }), false);
  assert.equal(isFirstFrame({ type: "delta", text: "  " }), false);
  assert.equal(isFirstFrame({ type: "delta", text: "你" }), true);
  assert.equal(isFirstFrame({ type: "usage" }), false);
});

test("P01-5 CPU 只累加增量，不二次累加历史累计值", () => {
  const meter = createCpuMeter();
  assert.equal(meter.sample({ user: 3000, system: 2000 }), 5);
  assert.equal(meter.ms(), 5);
  assert.equal(meter.sample({ user: 4000, system: 2000 }), 1);
  assert.equal(meter.ms(), 6, "第二次只应补 1ms 增量");
  assert.equal(meter.sample({ user: 1000, system: 0 }), 0 - 5, "累计值回退必须暴露为负增量而不是静默归零");
});

test("P01-6 计时器漂移要显式记 gap，且不得复制上一轮样本", () => {
  const clock = fakeClock();
  const sampler = createSampler({ clock, gapToleranceMs: 500 });
  try {
    clock.t = 20_000;
    sampler.tick(20_000);
    clock.t = 22_000;
    sampler.tick(21_000);
    const snapshot = sampler.snapshot();
    assert.equal(snapshot.gaps.length, 1);
    assert.equal(snapshot.gaps[0].lateMs, 1_000);
    assert.equal(snapshot.samples.length, 1, "迟到 tick 不得复制样本凑数");
  } finally {
    sampler.dispose();
  }
});

test("P01-7 请求、命中、真实 I/O、真实上游、失败分开计数", () => {
  const counters = createCounters(["requests", "cacheHits", "realIo", "upstream", "failures"]);
  counters.bump("requests");
  counters.bump("requests");
  counters.bump("cacheHits");
  counters.bump("failures");
  assert.deepEqual(counters.snapshot(), { requests: 2, cacheHits: 1, realIo: 0, upstream: 0, failures: 1 });
  assert.throws(() => counters.bump("unknown"), { code: "ERR_UNKNOWN_COUNTER" });
});

test("P01-8 超时/拒绝/中断/取消必须可溯因且不进正常样本", () => {
  assert.throws(() => createFailure({ kind: "timeout" }), { code: "ERR_FAILURE_WITHOUT_REASON" });
  const gate = createGate({ sha: PIN, columns: ["id", "sha", "firstModelMs"] });
  for (const kind of ["timeout", "refused", "interrupt", "cancel"]) {
    gate.addFailure(createFailure({ kind, reason: kind + "：worker 未在预算内就绪", id: "run-" + kind }));
  }
  assert.equal(gate.failures.length, 4);
  assert.equal(gate.summary().rows, 0);
  assert.deepEqual(gate.failures.map((item) => item.kind), ["timeout", "refused", "interrupt", "cancel"]);
});

test("P01-9 汇总器拒绝错 SHA、重复轮次、缺列与字符串数字", () => {
  const gate = createGate({ sha: PIN, columns: ["id", "sha", "firstModelMs"] });
  gate.accept({ id: "E-A-idle-01", sha: PIN.toUpperCase(), firstModelMs: 12 });
  assert.equal(gate.rows.length, 1, "SHA 大小写不该导致拒绝");
  assert.throws(() => gate.accept({ id: "E-A-idle-02", sha: "deadbeef" }), { code: "SHA_MISMATCH" });
  assert.throws(() => gate.accept({ id: "E-A-idle-01", sha: PIN, firstModelMs: 13 }), { code: "DUPLICATE_ROUND" });
  assert.throws(() => gate.accept({ id: "E-A-idle-03", sha: PIN }), { code: "MISSING_COLUMN" });
  assert.throws(() => gate.accept({ id: "E-A-idle-04", sha: PIN, firstModelMs: "12" }), { code: "STRING_NUMBER" });
});

test("P01-3 E 新装的 firstModelMs 允许显式 null 但必须带原因，且不许冒充为 0", () => {
  const gate = createGate({ sha: PIN, columns: ["id", "sha", "importMs", "firstModelMs", "firstModelReason"] });
  gate.accept({ id: "E-A-idle-01", sha: PIN, importMs: 12, firstModelMs: null, firstModelReason: "absent: 场景预期无模型" });
  assert.equal(gate.rows[0].firstModelMs, null);
  assert.throws(
    () => gate.accept({ id: "E-A-idle-02", sha: PIN, importMs: 12, firstModelMs: null, firstModelReason: "" }),
    { code: "NULL_WITHOUT_REASON" },
  );
  assert.throws(
    () => gate.accept({ id: "E-A-idle-03", sha: PIN, importMs: null, importMsReason: "丢了", firstModelMs: 1, firstModelReason: "x" }),
    { code: "NULL_NUMBER" },
  );
});
