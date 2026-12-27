/** 纯函数口径层：不碰 IO，所有判定都可单测。 */

export function summarize(values) {
  const clean = (values ?? []).filter((value) => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  if (clean.length === 0) return { n: 0, min: null, max: null, mean: null, median: null, p95: null };
  const at = (q) => clean[Math.min(clean.length - 1, Math.max(0, Math.ceil(q * clean.length) - 1))];
  const middle = clean.length % 2 === 0 ? (clean[clean.length / 2 - 1] + clean[clean.length / 2]) / 2 : clean[(clean.length - 1) / 2];
  return {
    n: clean.length,
    min: clean[0],
    max: clean[clean.length - 1],
    mean: round(clean.reduce((sum, value) => sum + value, 0) / clean.length),
    median: round(middle),
    p95: round(at(0.95)),
  };
}

export function isFirstFrame(event) {
  if (!event || typeof event !== "object") return false;
  if (event.type !== "delta" && event.type !== "text-delta") return false;
  const text = event.text ?? event.delta ?? event.textDelta;
  return typeof text === "string" && text.trim().length > 0;
}

export function createCpuMeter() {
  let last = 0;
  let total = 0;
  return {
    sample({ user = 0, system = 0 } = {}) {
      const current = user + system;
      const delta = current - last;
      last = current;
      total += delta;
      return delta / 1000;
    },
    ms() {
      return round(total / 1000);
    },
  };
}

export function createCounters(names) {
  const values = Object.fromEntries(names.map((name) => [name, 0]));
  return {
    bump(name, amount = 1) {
      if (!Object.hasOwn(values, name)) throw Object.assign(new Error("未知计数器：" + name), { code: "ERR_UNKNOWN_COUNTER" });
      values[name] += amount;
      return values[name];
    },
    snapshot() {
      return { ...values };
    },
  };
}

export function createFailure({ kind, reason, id } = {}) {
  if (typeof reason !== "string" || reason.trim() === "") {
    throw Object.assign(new Error("失败必须带可溯原因"), { code: "ERR_FAILURE_WITHOUT_REASON" });
  }
  return { id: id ?? null, kind: kind ?? "unknown", reason, performance: false };
}

export function createGate({ sha, columns, numericColumns } = {}) {
  const expected = String(sha ?? "").toLowerCase();
  const required = columns ?? [];
  // 数值列识别：原来的 /(?:Ms|MiB|P\d+|n)$/ 会误伤 firstModelReason、version 这类
  // 以 n 结尾的字符串列，于是「带原因的 null」反而被当成字符串数字拒掉。
  const numeric = new Set(
    numericColumns ?? required.filter((name) => /(?:Ms|MiB|P\d+)$/.test(name) || name === "n"),
  );
  // 显式 null = 测了但本场景预期不存在（如 E 新装的 firstModelMs），必须与「丢了」
  // （缺列）和「字符串数字冒充」（STRING_NUMBER）区分开；只允许这几个天然可缺席的
  // 时延列，required 里的其它数值列一律不许 null。NaN/Infinity 仍属坏值。
  const nullable = new Set(["firstModelMs", "firstChunkMs", "loopP99Ms", "warmAtMs"].filter((name) => numeric.has(name)));
  const rows = [];
  const failures = [];
  const seen = new Set();
  const fail = (code, message) => {
    throw Object.assign(new Error(message), { code });
  };
  return {
    rows,
    failures,
    accept(row) {
      // 先核对身份（SHA/重复轮次），再核对列与数值类型。
      if (String(row?.sha ?? "").toLowerCase() !== expected) fail("SHA_MISMATCH", "SHA 不符：" + row?.sha);
      if (seen.has(row.id)) fail("DUPLICATE_ROUND", "重复轮次：" + row.id);
      for (const column of required) {
        if (!Object.hasOwn(row ?? {}, column)) fail("MISSING_COLUMN", "缺少列：" + column);
      }
      for (const column of numeric) {
        const value = row[column];
        if (value === null) {
          // E 新装无模型：允许显式 null，但必须在行上留下原因，避免把「没测」当「没模型」。
          if (!nullable.has(column)) fail("NULL_NUMBER", "数值列不许为 null：" + column);
          const reasonKey = column.replace(/Ms$/, "") + "Reason";
          const reasons = row[reasonKey];
          const stated = typeof reasons === "string" ? reasons : Array.isArray(reasons) ? reasons.filter((item) => typeof item === "string").join("") : "";
          if (stated.trim() === "") fail("NULL_WITHOUT_REASON", "null 数值列必须附原因：" + reasonKey);
          continue;
        }
        if (typeof value !== "number" || !Number.isFinite(value)) fail("STRING_NUMBER", "数值列必须为数字：" + column);
      }
      seen.add(row.id);
      rows.push({ ...row });
      return row;
    },
    addFailure(failure) {
      failures.push(failure);
      return failure;
    },
    summary() {
      return { rows: rows.length, failures: failures.length, sha: expected };
    },
  };
}

export function createRunTracker() {
  const generations = new Map();
  let counter = 0;
  return {
    dropped: 0,
    begin(run) {
      counter += 1;
      generations.set(run, counter);
      return counter;
    },
    accept(run, generation) {
      const ok = generations.get(run) === generation;
      if (!ok) this.dropped += 1;
      return ok;
    },
  };
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// SSE 按行增量解码。必须观测到有效正文和流终止，不能以首包或空帧充数。
export async function readStream(body, now = () => performance.now()) {
  const decoder = new TextDecoder();
  let buffer = "", contentAtMs, done = false;
  function line(text) {
    if (!text.startsWith("data:")) return;
    const data = text.slice(5).trim();
    if (!data) return;
    if (done) throw new Error("frame after DONE");
    if (data === "[DONE]") { done = true; return; }
    const event = JSON.parse(data);
    if (event.error) throw new Error("stream error");
    const delta = event.choices?.[0]?.delta?.content;
    if (isFirstFrame({ type: "delta", text: delta })) contentAtMs ??= now();
  }
  for await (const bytes of body) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const value of lines) line(value);
  }
  line(buffer + decoder.decode());
  if (!done || contentAtMs === undefined) throw new Error("incomplete stream");
  return { contentAtMs, endAtMs: now() };
}
