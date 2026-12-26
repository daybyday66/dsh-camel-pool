/**
 * 用量账本纯投影（单一事实源）。
 * 供 lib/shared/usage.js（带缓存）与 lib/panel/services/usage.js 共用，零外部依赖、零渠道硬编码漏入 panel。
 */
export const USAGE_TIMEZONE = "Asia/Shanghai (UTC+8)";
const TZ_SHIFT_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
export const TREND_DAYS = 14;
export const TOKEN_KEYS = ["input", "output", "cacheRead", "cacheWrite", "total", "reasoning"];

export function emptyTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, reasoning: 0 };
}

export function emptyAgg() {
  return {
    requests: 0,
    served: 0,
    failed: 0,
    credits: 0,
    directCredits: 0,
    tokens: emptyTokens(),
  };
}

export function nonNegNum(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

export function roundDecimal(value, digits) {
  if (!Number.isFinite(value)) return 0;
  // 用十进制位移避开 1.005 * 100 = 100.49999999999999 这类二进制误差。
  const shifted = Number(String(value) + "e" + String(digits));
  if (!Number.isFinite(shifted)) {
    const scale = Math.pow(10, digits);
    return Math.round(value * scale) / scale;
  }
  return Number(String(Math.round(shifted)) + "e-" + String(digits));
}

/**
 * 解析时间戳；不带时区标记的 ISO 串按 Asia/Shanghai（UTC+8）解释。
 * 否则同一串在不同宿主 TZ 下会落到不同日桶，日/周/月窗口整体漂移。
 */
export function parseStampMs(at) {
  if (typeof at === "number" && Number.isFinite(at)) return at;
  const raw = typeof at === "string" ? at.trim() : "";
  if (raw === "") return Date.now();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/u.test(raw)) {
    const ms = Date.parse(raw + "Z");
    if (Number.isFinite(ms)) return ms - TZ_SHIFT_MS;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : Date.now();
}

/** 将时间戳转换为 Asia/Shanghai（UTC+8，无夏令时）的自然日 YYYY-MM-DD。 */
export function shanghaiDayKey(at) {
  return new Date(parseStampMs(at) + TZ_SHIFT_MS).toISOString().slice(0, 10);
}

/** 返回指定自然日所在周的周一（YYYY-MM-DD）。 */
export function shanghaiWeekStart(day) {
  const ms = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(ms)) return day;
  const weekday = new Date(ms).getUTCDay();
  const back = (weekday + 6) % 7;
  return new Date(ms - back * DAY_MS).toISOString().slice(0, 10);
}

/** 按自然日偏移 delta 天。 */
export function shiftShanghaiDay(day, delta) {
  const ms = Date.parse(day + "T00:00:00Z");
  return new Date((Number.isFinite(ms) ? ms : Date.now()) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function fallbackPlatformMeta(key) {
  if (key === "codearts") {
    return { displayName: "CodeArts / 华为云", kind: "codearts", providerId: "codearts", channelId: "codearts" };
  }
  if (key === "trae") {
    return { displayName: "Trae", kind: "trae", providerId: "trae", channelId: "trae" };
  }
  if (key === "aliyun-bailian" || key.includes("bailian")) {
    return { displayName: "阿里云百炼代金券", kind: "bailian", providerId: "aliyun-bailian", channelId: "aliyun-bailian" };
  }
  if (key.startsWith("workbuddy:")) {
    const id = key.slice("workbuddy:".length);
    return { displayName: "WorkBuddy · " + id, kind: "workbuddy", providerId: id, channelId: id };
  }
  if (key.startsWith("qoder:") || key.startsWith("qoder")) {
    const id = key.startsWith("qoder:") ? key.slice("qoder:".length) : key;
    return { displayName: "Qoder · " + id, kind: "qoder", providerId: id, channelId: id };
  }
  const kind = key.split(":")[0];
  return { displayName: key, kind, providerId: key, channelId: key };
}

/** 优先从 snapshot.meta[key] 补全平台展示名与元信息，避免覆盖已有字段或踩原型键。 */
export function resolveMetaWithSnapshot(metaMap, baseResolve = fallbackPlatformMeta) {
  const dict = metaMap && typeof metaMap === "object" && !Array.isArray(metaMap) ? metaMap : undefined;
  const fallback = typeof baseResolve === "function" ? baseResolve : fallbackPlatformMeta;
  return (key) => {
    const base = fallback(key);
    if (!dict || !Object.hasOwn(dict, key)) return base;
    const saved = dict[key];
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return base;
    return {
      displayName: saved.displayName || base.displayName,
      kind: saved.kind || base.kind,
      providerId: saved.providerId || base.providerId || key,
      channelId: saved.channelId || base.channelId || key,
    };
  };
}

export function mergeAgg(target, source) {
  target.requests += nonNegNum(source.requests);
  target.served += nonNegNum(source.served);
  target.failed += nonNegNum(source.failed);
  target.credits += nonNegNum(source.credits);
  target.directCredits += nonNegNum(source.directCredits);
  const st = source.tokens && typeof source.tokens === "object" ? source.tokens : {};
  for (const key of TOKEN_KEYS) target.tokens[key] += nonNegNum(st[key]);
}

export function aggregateDayPairs(pairs, resolveMeta = fallbackPlatformMeta) {
  const total = { ...emptyAgg(), platforms: [] };
  const byKey = new Map();
  for (const [, day] of pairs) {
    const platforms = day && day.platforms && typeof day.platforms === "object" ? day.platforms : {};
    for (const [key, p] of Object.entries(platforms)) {
      if (p === null || typeof p !== "object") continue;
      let acc = byKey.get(key);
      if (acc === undefined) {
        const meta = resolveMeta(key);
        acc = {
          ...emptyAgg(),
          key,
          displayName: p.displayName || meta.displayName,
          kind: p.kind || meta.kind,
          providerId: p.providerId || meta.providerId || key,
          channelId: p.channelId || meta.channelId || key,
          models: new Map(),
        };
        byKey.set(key, acc);
      }
      if (p.displayName && p.displayName !== acc.displayName) acc.displayName = p.displayName;
      mergeAgg(acc, p);
      const models = p.models && typeof p.models === "object" ? p.models : {};
      for (const [name, m] of Object.entries(models)) {
        if (m === null || typeof m !== "object") continue;
        let mm = acc.models.get(name);
        if (mm === undefined) {
          mm = emptyAgg();
          acc.models.set(name, mm);
        }
        mergeAgg(mm, m);
      }
    }
  }
  for (const p of byKey.values()) mergeAgg(total, p);
  const list = [...byKey.values()];
  for (const p of list) {
    p.credits = roundDecimal(p.credits, 2);
    p.tokens.total = p.tokens.total || p.tokens.input + p.tokens.output;
    p.share =
      total.credits > 0
        ? roundDecimal(p.credits / total.credits, 4)
        : total.requests > 0
          ? roundDecimal(p.requests / total.requests, 4)
          : 0;
    p.models = [...p.models.entries()]
      .map(([name, m]) => ({
        name,
        ...m,
        tokens: { ...m.tokens, total: m.tokens.total || m.tokens.input + m.tokens.output },
      }))
      .sort((a, b) => b.requests - a.requests || b.tokens.total - a.tokens.total)
      .slice(0, 12);
  }
  list.sort((a, b) => b.credits - a.credits || b.requests - a.requests || a.key.localeCompare(b.key));
  total.credits = roundDecimal(total.credits, 2);
  total.tokens.total = total.tokens.total || total.tokens.input + total.tokens.output;
  total.platforms = list;
  return total;
}

// 近七个上海自然日（含今天），复用趋势的逐日汇总。重试按路由尝试计，纯用量采样不算请求。
export function projectHealthRows(days) {
  const rows = new Map();
  for (const [i, day] of days.entries()) {
    for (const { key, displayName, served, failed } of day.platforms) {
      if (!rows.has(key)) {
        rows.set(key, {
          key,
          displayName,
          served: 0,
          failed: 0,
          days: days.map(({ date }) => ({ date, served: 0, failed: 0 })),
        });
      }
      const row = rows.get(key);
      row.displayName = displayName;
      row.days[i] = { date: day.date, served, failed };
      row.served += served;
      row.failed += failed;
    }
  }
  for (const row of rows.values()) {
    const attempts = row.served + row.failed;
    row.successRate = attempts > 0 ? roundDecimal((100 * row.served) / attempts, 1) : null;
  }
  return [...rows.values()].sort((a, b) => b.failed - a.failed || b.served - a.served || a.key.localeCompare(b.key));
}

function validDaysObject(days) {
  return days && typeof days === "object" && !Array.isArray(days) ? days : {};
}

/**
 * 窗口投影：从账本 days 计算 日 / 周 / 月 / 总 四个统计窗口（Asia/Shanghai）。
 * @param {Record<string, object>} days
 * @param {{now?: string|number, resolveMeta?: Function, meta?: object}} [options]
 */
export function projectUsageWindows(days, options = {}) {
  const source = validDaysObject(days);
  const generatedAt = typeof options.now === "string" && options.now !== ""
    ? options.now
    : new Date(parseStampMs(options.now)).toISOString();
  const resolveMeta = options.meta
    ? resolveMetaWithSnapshot(options.meta, options.resolveMeta)
    : (typeof options.resolveMeta === "function" ? options.resolveMeta : fallbackPlatformMeta);
  const today = shanghaiDayKey(generatedAt);
  const weekStart = shanghaiWeekStart(today);
  const month = today.slice(0, 7);
  const entries = Object.entries(source).filter(([date]) => /^\d{4}-\d{2}-\d{2}$/.test(date));
  const allDays = entries.map(([date]) => date).sort();
  const from = allDays.length > 0 ? allDays[0] : today;
  const buildWindow = (predicate, key, label, wFrom, wTo) => ({
    key,
    label,
    from: wFrom,
    to: wTo,
    ...aggregateDayPairs(entries.filter(([date]) => predicate(date)), resolveMeta),
  });
  return {
    generatedAt,
    today,
    weekStart,
    month,
    from,
    dayCount: allDays.length,
    windows: {
      day: buildWindow((d) => d === today, "day", "今日", today, today),
      week: buildWindow((d) => d >= weekStart && d <= today, "week", "本周", weekStart, today),
      month: buildWindow((d) => d.startsWith(month), "month", "本月", month + "-01", today),
      all: buildWindow(() => true, "all", "总计", from, today),
    },
  };
}

/**
 * 趋势投影：输出近 trendDays 天（默认 14 天）趋势、近 7 天健康度与昨日往前 7 天积分历史（不含今天）。
 * @param {Record<string, object>} days
 * @param {{now?: string|number, trendDays?: number, from?: string, resolveMeta?: Function, meta?: object, getDayAgg?: (date: string, day: object) => object}} [options]
 */
export function projectUsageTrend(days, options = {}) {
  const source = validDaysObject(days);
  const generatedAt = typeof options.now === "string" && options.now !== ""
    ? options.now
    : new Date(parseStampMs(options.now)).toISOString();
  const resolveMeta = options.meta
    ? resolveMetaWithSnapshot(options.meta, options.resolveMeta)
    : (typeof options.resolveMeta === "function" ? options.resolveMeta : fallbackPlatformMeta);
  const today = shanghaiDayKey(generatedAt);
  const count = Number.isInteger(options.trendDays) && options.trendDays > 0 ? options.trendDays : TREND_DAYS;
  const validDates = Object.keys(source).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)).sort();
  const from = typeof options.from === "string" && options.from !== ""
    ? options.from
    : (validDates.length > 0 ? validDates[0] : today);
  const getDayAgg = typeof options.getDayAgg === "function"
    ? options.getDayAgg
    : (date, day) => aggregateDayPairs([[date, day]], resolveMeta);
  const trend = [];
  const healthDays = [];
  const creditHistory = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const date = shiftShanghaiDay(today, -i);
    const agg = getDayAgg(date, source[date] || {}, today);
    if (i < 7) healthDays.push({ date, platforms: agg.platforms });
    // 与日历筛选无关。保留账本起始日之后的空闲日，不把今天当成一整天。
    if (i > 0 && i <= 7 && date >= from) {
      creditHistory.push({
        date,
        platforms: agg.platforms.map(({ key, credits, directCredits }) => ({ key, credits, directCredits })),
      });
    }
    trend.push({
      date,
      requests: agg.requests,
      served: agg.served,
      failed: agg.failed,
      credits: agg.credits,
      tokens: { ...agg.tokens },
    });
  }
  return { trend, health: projectHealthRows(healthDays), creditHistory };
}

/** 组合窗口投影与趋势投影，生成与 usageDocument() 完全一致的响应结构。 */
export function projectUsageDocument(snapshot, options = {}) {
  const days = validDaysObject(snapshot?.days);
  const now = options.now ?? snapshot?.generatedAt ?? new Date().toISOString();
  const resolveMeta = resolveMetaWithSnapshot(snapshot?.meta, options.resolveMeta);
  const win = projectUsageWindows(days, { now, resolveMeta });
  const tr = projectUsageTrend(days, { now: win.generatedAt, from: win.from, trendDays: options.trendDays, resolveMeta });
  return {
    ok: true,
    generatedAt: win.generatedAt,
    timezone: USAGE_TIMEZONE,
    today: win.today,
    weekStart: win.weekStart,
    month: win.month,
    windows: win.windows,
    trend: tr.trend,
    health: tr.health,
    creditHistory: tr.creditHistory,
    ledger: {
      path: snapshot?.ledger?.path ?? "",
      updatedAt: snapshot?.ledger?.updatedAt || win.generatedAt,
      cursor: { routeLogLastAt: snapshot?.ledger?.cursor?.routeLogLastAt ?? "" },
      days: win.dayCount,
    },
  };
}
