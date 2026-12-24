/**
 * 驼峰积分池 —— 用量账本（dsh-pool usage ledger）。
 *
 * 记什么：每个平台（routeKey）每天的成功/失败请求数、token（输入/输出/缓存/推理/合计）、
 *         积分消耗，以及按模型的明细；面板再按 日 / 周 / 月 / 总 四个窗口聚合。
 *
 * 数据来源（三路合一，互不重复计数）：
 *   1. logPoolEvent() 实时事件：served / route-fail / transport / usage。实时记账会同步
 *      推进 cursor.routeLogLastAt，所以自己刚写的那行日志不会被下面的补导入算第二遍。
 *   2. .pool-route.log 历史：首次调用时按 cursor 增量补导入（日志被 8MB 截断重来也安全）。
 *   3. .codearts-usage.json：CodeArts 由插件外的层单独记账，按「日期|模型」增量导入；
 *      同一天里路径日志中的 codearts 事件跳过，以这份专用账本为准。
 *
 * 积分消耗：优先采用上游 usage 事件直接上报的 credits（directCredits），余额差推算仅作
 *          无直接上报渠道的兜底。CodeArts 余额口径含赠送包/当日到期包，套餐重置与赠包
 *          过期会被高频采样拆成多次小下降，故该渠道不按余额差记账，只认直接上报。
 * ux-v34 一次性迁移：历史账本各平台的 codearts 余额差虚高收敛到 directCredits。
 *
 * 时区：Asia/Shanghai（固定 UTC+8，无夏令时）；周从周一开始。
 * 写盘：tmp + rename 原子替换，1.5s 去抖；任何异常都吞掉，绝不影响聊天请求。
 */
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { dshHomeDir } from "./dsh-home.js";
import { Transform } from "node:stream";

const FILE_NAME = ".dsh-pool-usage.json";
const ROUTE_LOG_NAME = ".pool-route.log";
const CODEARTS_USAGE_NAME = ".codearts-usage.json";
/** Asia/Shanghai 是固定 UTC+8，没有夏令时，直接位移即可。 */
const TZ_SHIFT_MS = 8 * 60 * 60 * 1000;
const FLUSH_DELAY_MS = 1500;
const SCAN_KEEP = 16 * 1024;
/** 余额单次下降超过这个数视为重置/单位切换，不记消耗。 */
const MAX_CREDIT_DELTA = 10000;
const TREND_DAYS = 14;

const TOKEN_KEYS = ["input", "output", "cacheRead", "cacheWrite", "total", "reasoning"];

function emptyTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, reasoning: 0 };
}

function emptyAgg() {
  return {
    requests: 0,
    served: 0,
    failed: 0,
    credits: 0,
    directCredits: 0,
    tokens: emptyTokens(),
  };
}

function num(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

function round(value, digits) {
  if (!Number.isFinite(value)) return 0;
  // 用十进制位移避开 1.005 * 100 = 100.49999999999999 这类二进制误差。
  const shifted = Number(String(value) + "e" + String(digits));
  if (!Number.isFinite(shifted)) {
    const scale = Math.pow(10, digits);
    return Math.round(value * scale) / scale;
  }
  return Number(String(Math.round(shifted)) + "e-" + String(digits));
}

function usageHome() {
  return dshHomeDir();
}

export function usagePath() {
  return join(usageHome(), FILE_NAME);
}

/**
 * 解析时间戳；不带时区标记的 ISO 串按 Asia/Shanghai（UTC+8）解释。
 * 否则同一串在不同宿主 TZ 下会落到不同日桶，日/周/月窗口整体漂移。
 */
function stampMs(at) {
  const raw = typeof at === "string" ? at.trim() : "";
  if (raw === "") return Date.now();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/u.test(raw)) {
    const ms = Date.parse(raw + "Z");
    if (Number.isFinite(ms)) return ms - TZ_SHIFT_MS;
  }
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : Date.now();
}

function dayKey(at) {
  return new Date(stampMs(at) + TZ_SHIFT_MS).toISOString().slice(0, 10);
}

function weekStartKey(day) {
  const ms = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(ms)) return day;
  const weekday = new Date(ms).getUTCDay();
  const back = (weekday + 6) % 7;
  return new Date(ms - back * 86400000).toISOString().slice(0, 10);
}

function shiftDay(day, delta) {
  const ms = Date.parse(day + "T00:00:00Z");
  return new Date((Number.isFinite(ms) ? ms : Date.now()) + delta * 86400000).toISOString().slice(0, 10);
}

function fallbackMeta(key) {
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

let state;
const dayAggCache = new Map();
let windowCache;

// 路由与模型名来自外部。无原型字典保证 constructor、__proto__ 等名字也只是普通行。
function dictionary(value) {
  return Object.assign(Object.create(null), isUsageObject(value) ? value : {});
}

function isUsageObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// 逐层修复旧账本。一个坏模型不应抹掉同一天其它平台的记录。
function cleanUsageDays(days) {
  if (!isUsageObject(days)) return {};
  const normalize = row => {
    for (const key of ["requests", "served", "failed", "credits", "directCredits"]) row[key] = num(row[key]);
    const tokens = row.tokens;
    row.tokens = emptyTokens();
    for (const key of TOKEN_KEYS) row.tokens[key] = num(tokens?.[key]);
  };
  for (const [date, day] of Object.entries(days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isUsageObject(day?.platforms)) {
      delete days[date];
      continue;
    }
    day.platforms = dictionary(day.platforms);
    for (const [key, row] of Object.entries(day.platforms)) {
      if (!isUsageObject(row)) { delete day.platforms[key]; continue; }
      normalize(row);
      row.models = dictionary(row.models);
      for (const [name, model] of Object.entries(row.models)) {
        if (isUsageObject(model)) normalize(model);
        else delete row.models[name];
      }
    }
  }
  return days;
}

function freshDoc() {
  return {
    version: 1,
    updatedAt: "",
    days: {},
    meta: {},
    snapshots: {},
    cursor: {
      routeLogLastAt: "",
      codeartsModels: {},
      codeartsFailures: {},
      codeartsTokens: {},
    },
  };
}

function ensureLoaded() {
  if (state !== undefined) return;
  let doc = freshDoc();
  let migrated = false;
  try {
    const raw = JSON.parse(readFileSync(usagePath(), "utf8"));
    if (raw && raw.version === 1 && raw.days && typeof raw.days === "object") doc = raw;
  } catch {
    /* 账本不存在或写坏了：重建，不影响请求 */
  }
  doc.days = cleanUsageDays(doc.days);
  doc.meta = dictionary(doc.meta);
  doc.snapshots = dictionary(doc.snapshots);
  const c = isUsageObject(doc.cursor) ? doc.cursor : {};
  doc.cursor = {
    routeLogLastAt: typeof c.routeLogLastAt === "string" ? c.routeLogLastAt : "",
    ...(typeof c.archive === "string" && c.archive.length < 180 && Number.isFinite(Date.parse(c.routeLogLastAt)) ?
      { archive: c.archive } : {}),
    codeartsModels: isUsageObject(c.codeartsModels) ? c.codeartsModels : {},
    codeartsFailures: isUsageObject(c.codeartsFailures) ? c.codeartsFailures : {},
    codeartsTokens: isUsageObject(c.codeartsTokens) ? c.codeartsTokens : {},
  };
  // ux-v34 一次性账本迁移：旧版把余额差（含套餐重置/赠包过期）累加进 credits，CodeArts
  // 尤其虚高（11 万+）。只把 codearts 平台每天的 credits 收敛到 directCredits，抹掉非消费性
  // 余额变动；其它平台（WorkBuddy/Trae 等）的余额差推算基本准确，保持不变。
  // meta.__usageV2Migrated 保证只跑一次。
  if (doc.meta.__usageV2Migrated !== true) {
    let cleared = 0;
    for (const day of Object.values(doc.days)) {
      if (!day || typeof day.platforms !== "object" || day.platforms === null) continue;
      for (const [key, p] of Object.entries(day.platforms)) {
        if (!p || typeof p !== "object") continue;
        const meta = doc.meta[key];
        const isCodeArts = key === "codearts" || (meta && meta.kind === "codearts");
        if (!isCodeArts) continue;
        const direct = num(p.directCredits);
        const before = num(p.credits);
        if (before !== direct) {
          cleared += Math.max(0, before - direct);
          p.credits = direct;
        }
      }
    }
    doc.meta.__usageV2Migrated = true;
    doc.meta.__usageV2ClearedCredits = round(cleared, 2);
    migrated = true;
  }
  dayAggCache.clear();
  state = { doc, imported: false, dirty: false, cursorDirty: false, timer: undefined };
  if (migrated) touch();
}

function touch() {
  windowCache = undefined;
  state.dirty = true;
  scheduleFlush();
}

function scheduleFlush() {
  if (state.timer !== undefined) return;
  const timer = setTimeout(() => {
    state.timer = undefined;
    flushUsage();
  }, FLUSH_DELAY_MS);
  if (typeof timer.unref === "function") timer.unref();
  state.timer = timer;
}

/** 落盘失败后的指数退避重试（1.5s→60s，最多 5 次）。 */
function scheduleFlushRetry(fails) {
  if (state.timer !== undefined) return;
  const delay = Math.min(60_000, FLUSH_DELAY_MS * Math.pow(2, Math.min(fails, 5)));
  const timer = setTimeout(() => {
    state.timer = undefined;
    flushUsage();
  }, delay);
  if (typeof timer.unref === "function") timer.unref();
  state.timer = timer;
}

export function flushUsage() {
  if (state === undefined) return;
  if (state.timer !== undefined) {
    clearTimeout(state.timer);
    state.timer = undefined;
  }
  if (!state.dirty && !state.cursorDirty) return;
  const file = usagePath();
  // 临时名必须唯一：两个进程/两次 flush 共用固定 .tmp 会互相覆盖或 rename 失败。
  const tmp = file + "." + process.pid + "." + Date.now().toString(36) + "." + Math.random().toString(36).slice(2) + ".tmp";
  try {
    mkdirSync(usageHome(), { recursive: true });
    state.doc.updatedAt = new Date().toISOString();
    writeFileSync(tmp, JSON.stringify(state.doc), "utf8");
    renameSync(tmp, file);
    state.dirty = false;
    state.cursorDirty = false;
    state.flushFails = 0;
  } catch {
    /* 写不了盘就留在内存里，绝不影响请求；但必须稍后重试，否则进程退出即丢账本。 */
    try { unlinkSync(tmp); } catch { /* 临时文件可能根本没写出来 */ }
    state.flushFails = (Number(state.flushFails) || 0) + 1;
    if (state.flushFails <= 5) scheduleFlushRetry(state.flushFails);
  }
}

function dayBucket(day) {
  let bucket = state.doc.days[day];
  if (bucket === undefined || typeof bucket !== "object") {
    bucket = { platforms: dictionary() };
    state.doc.days[day] = bucket;
  }
  if (bucket.platforms === undefined || typeof bucket.platforms !== "object") bucket.platforms = dictionary();
  return bucket;
}

function platformBucket(day, key, meta) {
  dayAggCache.delete(day);
  const bucket = dayBucket(day);
  const known = state.doc.meta[key] || meta || fallbackMeta(key);
  if (meta !== undefined && Object.keys(meta).length > 0) {
    state.doc.meta[key] = {
      displayName: meta.displayName || state.doc.meta[key]?.displayName || fallbackMeta(key).displayName,
      kind: meta.kind || state.doc.meta[key]?.kind || fallbackMeta(key).kind,
      providerId: meta.providerId || state.doc.meta[key]?.providerId || key,
      channelId: meta.channelId || state.doc.meta[key]?.channelId || key,
    };
  } else if (state.doc.meta[key] === undefined) {
    state.doc.meta[key] = { ...fallbackMeta(key) };
  }
  const finalMeta = state.doc.meta[key] || known;
  let p = bucket.platforms[key];
  if (p === undefined || typeof p !== "object") {
    p = { ...emptyAgg(), ...finalMeta, models: dictionary() };
    bucket.platforms[key] = p;
  }
  if (p.models === undefined || typeof p.models !== "object") p.models = dictionary();
  if (p.tokens === undefined) p.tokens = emptyTokens();
  /* 后注册的路由带真名，覆盖历史兜底名。 */
  if (finalMeta.displayName && p.displayName !== finalMeta.displayName) {
    p.displayName = finalMeta.displayName;
    p.kind = finalMeta.kind || p.kind;
    p.providerId = finalMeta.providerId || p.providerId;
    p.channelId = finalMeta.channelId || p.channelId;
    touch();
  }
  return p;
}

function modelBucket(p, model) {
  if (model === "") return undefined;
  let m = p.models[model];
  if (m === undefined || typeof m !== "object") {
    m = emptyAgg();
    p.models[model] = m;
  }
  if (m.tokens === undefined) m.tokens = emptyTokens();
  return m;
}

function platformKeyOf(ev) {
  return typeof ev.route === "string" && ev.route !== "" ? ev.route : "";
}

function modelOf(ev) {
  if (typeof ev.poolModel === "string" && ev.poolModel !== "") return ev.poolModel;
  if (typeof ev.model === "string" && ev.model !== "") return ev.model;
  return "";
}

function advanceCursor(at, countable = true) {
  if (typeof at === "string" && at > (state.doc.cursor.routeLogLastAt || "")) {
    state.doc.cursor.routeLogLastAt = at;
    if (countable) touch();
    else state.cursorDirty = true;
  }
}

function mergeAgg(target, source) {
  target.requests += num(source.requests);
  target.served += num(source.served);
  target.failed += num(source.failed);
  target.credits += num(source.credits);
  target.directCredits += num(source.directCredits);
  const st = source.tokens || {};
  for (const k of TOKEN_KEYS) target.tokens[k] += num(st[k]);
}

function addRequests(p, m, served, failed) {
  const n = served + failed;
  p.requests += n;
  p.served += served;
  p.failed += failed;
  if (m !== undefined) {
    m.requests += n;
    m.served += served;
    m.failed += failed;
  }
  touch();
}

function addTokens(p, m, u) {
  for (const target of [p, m]) {
    if (target === undefined) continue;
    for (const k of TOKEN_KEYS) target.tokens[k] += num(u[k]);
    if (u.credits > 0) {
      target.credits += u.credits;
      target.directCredits += u.credits;
    }
  }
  touch();
}

/** 从任意形状的上游 usage 对象里抽归一化字段。 */
export function normalizeUsage(raw) {
  if (raw === undefined || raw === null || typeof raw !== "object") return undefined;
  const pick = (obj, keys) => {
    for (const k of keys) {
      if (obj === undefined || obj === null) return 0;
      const v = obj[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
      if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0) return Number(v);
    }
    return 0;
  };
  const details = raw.prompt_tokens_details || raw.promptTokensDetails || raw.input_tokens_details || {};
  const cacheDetails = raw.usage_details || raw.usageDetails || {};
  const input = pick(raw, ["input", "input_tokens", "inputTokens", "prompt_tokens", "promptTokens"]);
  const output = pick(raw, ["output", "output_tokens", "outputTokens", "completion_tokens", "completionTokens"]);
  let total = pick(raw, ["total", "total_tokens", "totalTokens"]);
  if (total === 0) total = input + output;
  const cacheRead =
    pick(raw, ["cacheRead", "cache_read", "cached_tokens", "cache_read_input_tokens", "cacheReadTokens", "cachedTokens"]) ||
    pick(details, ["cached_tokens", "cache_read_tokens", "cachedTokens"]) ||
    pick(cacheDetails, ["cache_read", "cached_tokens"]);
  const cacheWrite =
    pick(raw, ["cacheWrite", "cache_write", "cache_creation_input_tokens", "cacheWriteTokens"]) ||
    pick(details, ["cache_creation_tokens"]) ||
    pick(cacheDetails, ["cache_write", "cache_creation_input_tokens"]);
  const reasoning =
    pick(raw, ["reasoning", "reasoning_tokens", "reasoningTokens"]) ||
    pick(details, ["reasoning_tokens"]) ||
    pick(cacheDetails, ["reasoning_tokens"]);
  const credits = pick(raw, ["credits", "credit", "creditCost", "credit_cost", "creditUsed", "credit_used", "points"]);
  let any = false;
  for (const v of [input, output, total, cacheRead, cacheWrite, reasoning, credits]) if (v > 0) any = true;
  if (!any) return undefined;
  return { input, output, total, cacheRead, cacheWrite, reasoning, credits };
}

function usageSourceOf(ev) {
  const u = ev.usage && typeof ev.usage === "object" ? ev.usage : {};
  return Object.assign({}, ev, u);
}

function applyEvent(ev, meta, advance) {
  const at = typeof ev.at === "string" && ev.at !== "" ? ev.at : new Date().toISOString();
  const key = platformKeyOf(ev);
  const countable = ev.ev === "served" || ev.ev === "route-fail" || ev.ev === "transport" || ev.ev === "usage";
  if (key === "" || !countable) {
    if (advance) advanceCursor(at, false);
    return;
  }
  /* CodeArts 有插件外那层专用的 .codearts-usage.json，同一天以它为准，跳过路径日志里的事件。 */
  if (key === "codearts" && state.codeartsDays && state.codeartsDays[dayKey(at)] !== undefined) {
    if (advance) advanceCursor(at, false);
    return;
  }
  const p = platformBucket(dayKey(at), key, meta);
  const m = modelBucket(p, modelOf(ev));
  if (ev.ev === "served") addRequests(p, m, 1, 0);
  else if (ev.ev === "route-fail" || ev.ev === "transport") addRequests(p, m, 0, 1);
  else if (ev.ev === "usage") {
    const u = normalizeUsage(usageSourceOf(ev));
    if (u !== undefined) addTokens(p, m, u);
  }
  if (advance) advanceCursor(at, true);
}

let codeartsDaysCache = { path: "", mtimeMs: -1, size: -1, days: {} };

function readCodeartsDays() {
  const file = join(usageHome(), CODEARTS_USAGE_NAME);
  try {
    const st = statSync(file);
    if (codeartsDaysCache.path === file && codeartsDaysCache.mtimeMs === st.mtimeMs && codeartsDaysCache.size === st.size) {
      return codeartsDaysCache.days;
    }
    const out = {};
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const days = raw && raw.days && typeof raw.days === "object" ? raw.days : {};
    for (const [date, day] of Object.entries(days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || day === null || typeof day !== "object") continue;
      const models = isUsageObject(day.models) ? day.models : {};
      let failures = 0;
      if (day.failures && typeof day.failures === "object") {
        for (const v of Object.values(day.failures)) failures += num(v);
      }
      out[date] = { models, failures };
    }
    codeartsDaysCache = { path: file, mtimeMs: st.mtimeMs, size: st.size, days: out };
    return out;
  } catch {
    return {};
  }
}

// 轮转后同一路径可能已经是更大的新文件。按文件身份跟踪完整行的字节偏移，先补 .1 再读当前日志。
const logOffsets = new Map();
const LOG_BLOCK = 128 * 1024;
const MAX_LOG_LINE = 1024 * 1024;
function scanRouteLog(file, visit, archived = false) {
  let st;
  try { st = statSync(file); } catch { return; }
  const id = st.ino ? st.dev + ":" + st.ino + ":" + st.birthtimeMs : file + ":" + st.birthtimeMs;
  // 只对已经轮转的只读日志使用跨进程检查点，且必须与账本一起原子保存。
  // 不保存路径或日志内容。文件替换、补写、截短或时间变化都重新核对。
  const stamp = archived && st.ino && st.size > 0
    ? [id, st.size, st.mtimeMs, st.ctimeMs].join(":") : undefined;
  if (stamp && stamp === state.doc.cursor.archive) return;
  const prev = logOffsets.get(id);
  if (prev && prev.size === st.size && prev.mtime === st.mtimeMs) return;
  let offset = prev && st.size > prev.size ? prev.offset : 0;
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.allocUnsafe(Math.min(st.size - offset, LOG_BLOCK));
    let carry = Buffer.alloc(0);
    let skipping = false;
    for (let pos = offset; pos < st.size;) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, st.size - pos), pos);
      if (!n) return;
      const block = buf.subarray(0, n);
      let start = 0;
      for (let end; (end = block.indexOf(10, start)) !== -1; start = end + 1) {
        if (!skipping && carry.length + end - start <= MAX_LOG_LINE) {
          const part = block.subarray(start, end);
          const line = carry.length ? Buffer.concat([carry, part]) : part;
          if (line[0] === 123) visit(line.toString("utf8"));
        }
        if (carry.length) carry = Buffer.alloc(0);
        skipping = false;
        offset = pos + end + 1;
      }
      pos += n;
      if (carry.length + n - start > MAX_LOG_LINE) skipping = true;
      if (!skipping && start < n) carry = Buffer.concat([carry, block.subarray(start)]);
    }
    if (stamp && offset === st.size) {
      state.doc.cursor.archive = stamp;
      state.cursorDirty = true;
    }
    logOffsets.delete(id);
    logOffsets.set(id, { offset, size: st.size, mtime: st.mtimeMs });
    if (logOffsets.size > 2) logOffsets.delete(logOffsets.keys().next().value);
  } catch {
    // 文件可能正在轮转，保留旧偏移供下次重读。
  } finally {
    if (fd !== undefined) { try { closeSync(fd); } catch {} }
  }
}

function importRouteLog() {
  const file = join(usageHome(), ROUTE_LOG_NAME);
  const lastAt = state.doc.cursor.routeLogLastAt || "";
  let newest = lastAt;
  const visit = line => {
    // 本插件的日志总是首先写入 24 字节 ISO 日期。已记账的前缀不再反序列化整个对象。
    if (lastAt && line.startsWith('{"at":"') && line[30] === "Z" && line[31] === '"' &&
        line.slice(7, 31) <= lastAt) return;
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    const at = ev.at;
    if (typeof at !== "string" || at <= lastAt || !Number.isFinite(Date.parse(at))) return;
    if (at > newest) newest = at;
    applyEvent(ev, undefined, false);
  };
  scanRouteLog(file + ".1", visit, true);
  scanRouteLog(file, visit);
  advanceCursor(newest, false);
}

function importCodearts(codeartsDays) {
  const meta = fallbackMeta("codearts");
  let dirty = false;
  for (const [date, info] of Object.entries(codeartsDays)) {
    const p = platformBucket(date, "codearts", meta);
    for (const [model, stat] of Object.entries(info.models)) {
      if (stat === null || typeof stat !== "object") continue;
      const ck = date + "|" + model;
      const want = num(stat.requests);
      const already = num(state.doc.cursor.codeartsModels[ck]);
      const delta = want - already;
      const m = modelBucket(p, model);
      if (delta > 0) { addRequests(p, m, delta, 0); dirty = true; }
      /* token 也按「本次累计 - 上次累计」导入，防止文件重写时重复累加。 */
      const wanted = [
        num(stat.promptTokens),
        num(stat.completionTokens),
        num(stat.totalTokens),
        num(stat.cachedTokens),
        num(stat.reasoningTokens),
      ];
      const prev = Array.isArray(state.doc.cursor.codeartsTokens[ck]) ? state.doc.cursor.codeartsTokens[ck] : [0, 0, 0, 0, 0];
      const inc = {
        input: Math.max(0, wanted[0] - num(prev[0])),
        output: Math.max(0, wanted[1] - num(prev[1])),
        total: Math.max(0, wanted[2] - num(prev[2])),
        cacheRead: Math.max(0, wanted[3] - num(prev[3])),
        cacheWrite: 0,
        reasoning: Math.max(0, wanted[4] - num(prev[4])),
        credits: 0,
      };
      if (TOKEN_KEYS.some((k) => inc[k] > 0)) { addTokens(p, m, inc); dirty = true; }
      if (state.doc.cursor.codeartsModels[ck] !== want) {
        state.doc.cursor.codeartsModels[ck] = want;
        dirty = true;
      }
      if (wanted.some((v, idx) => v !== num(prev[idx]))) {
        state.doc.cursor.codeartsTokens[ck] = wanted;
        dirty = true;
      }
    }
    const fWant = num(info.failures);
    const fAlready = num(state.doc.cursor.codeartsFailures[date]);
    if (fWant > fAlready) { addRequests(p, undefined, 0, fWant - fAlready); dirty = true; }
    if (state.doc.cursor.codeartsFailures[date] !== fWant) {
      state.doc.cursor.codeartsFailures[date] = fWant;
      dirty = true;
    }
  }
  if (dirty) touch();
}

function refreshImports() {
  const codeartsDays = readCodeartsDays();
  const changed = state.codeartsDays !== codeartsDays;
  state.codeartsDays = codeartsDays;
  importRouteLog();
  if (changed) importCodearts(codeartsDays);
}

function ensureImported() {
  if (state.imported) return;
  state.imported = true;
  try {
    refreshImports();
    flushUsage();
  } catch {
    /* 历史补导入失败不影响实时记账 */
  }
}

/** 由 registerPoolRoute() 调用，把渠道真名写进账本（重启后仍在）。 */
export function registerPlatformMeta(route) {
  try {
    ensureLoaded();
    if (route === undefined || typeof route.key !== "string" || route.key === "") return;
    const meta = {
      displayName: typeof route.displayName === "string" ? route.displayName : "",
      kind: typeof route.kind === "string" ? route.kind : "",
      providerId: typeof route.providerId === "string" ? route.providerId : "",
      channelId: typeof route.channelId === "string" ? route.channelId : "",
    };
    const prev = state.doc.meta[route.key];
    const changed = !prev
      || prev.displayName !== meta.displayName
      || prev.kind !== meta.kind
      || prev.providerId !== meta.providerId
      || prev.channelId !== meta.channelId;
    if (!changed) return;
    state.doc.meta[route.key] = { ...prev, ...meta };
    for (const [date, day] of Object.entries(state.doc.days)) {
      const p = day?.platforms?.[route.key];
      if (p) dayAggCache.delete(date);
      if (p) {
        if (meta.displayName) p.displayName = meta.displayName;
        if (meta.kind) p.kind = meta.kind;
        if (meta.providerId) p.providerId = meta.providerId;
        if (meta.channelId) p.channelId = meta.channelId;
      }
    }
    touch();
  } catch {
    /* 元数据登记失败不影响路由 */
  }
}

/** logPoolEvent() 的唯一记账入口：先记账推进 cursor，再落日志，避免同一行被补导入算两遍。 */
export function recordUsageEvent(event) {
  try {
    ensureLoaded();
    ensureImported();
    applyEvent(event, undefined, true);
  } catch {
    /* 记账不能影响请求 */
  }
}

/** 响应流探针专用：usage 不写路径日志，也不推进 cursor（账本已持久化，重启不会重复）。 */
export function recordUsageProbe(event) {
  try {
    ensureLoaded();
    ensureImported();
    applyEvent(event, undefined, false);
  } catch {
    /* 记账不能影响请求 */
  }
}

/** 面板/定时调用时把外部持续更新的两个历史源再增量同步一次。 */
export function refreshUsageImports() {
  try {
    ensureLoaded();
    ensureImported();
    refreshImports();
    flushUsage();
  } catch {
    /* 增量同步失败就展示已有账本 */
  }
}

function totalDirectCredits(routeKey) {
  let sum = 0;
  for (const day of Object.values(state.doc.days)) {
    const p = day && day.platforms ? day.platforms[routeKey] : undefined;
    if (p !== undefined) sum += num(p.directCredits);
  }
  return sum;
}

/**
 * refreshPoolCredits() 拉到新余额时调用。余额下降 = 积分消耗；
 * 减去同一时段上游 usage 直接上报的 credits，防止双计。
 */
export function noteCreditObservation(routeKey, remaining, at) {
  try {
    ensureLoaded();
    ensureImported();
    if (typeof routeKey !== "string" || routeKey === "" || !Number.isFinite(remaining)) return;
    const stamp = typeof at === "string" && at !== "" ? at : new Date().toISOString();
    const prev = state.doc.snapshots[routeKey];
    const directNow = totalDirectCredits(routeKey);
    // ux-v34：CodeArts 余额口径（usageTotalPackageCredit.package_credit_remain）含赠送包与
    // 当日到期包，套餐周期重置/赠包过期会被 20s 高频采样拆成无数 <10000 的小下降，累加后
    // 严重虚高（实测 11 万+ vs 真实 ~500）。该渠道只认上游直接上报的 directCredits，
    // 这里仅推进基线、不记余额差消耗。
    const caMeta = state.doc.meta[routeKey];
    if (routeKey === 'codearts' || (caMeta && caMeta.kind === 'codearts')) {
      state.doc.snapshots[routeKey] = { remaining, at: stamp, direct: directNow };
      touch();
      return;
    }
    if (prev === undefined) {
      // 首次只建基线。
      state.doc.snapshots[routeKey] = { remaining, at: stamp, direct: directNow };
      touch();
      return;
    }
    const delta = num(prev.remaining) - remaining;
    if (!(delta > 0)) {
      // 充值/重置：新余额就是新基线，之前的下降不该再补记。
      state.doc.snapshots[routeKey] = { remaining, at: stamp, direct: directNow };
      touch();
      return;
    }
    if (delta > MAX_CREDIT_DELTA) {
      // 异常跳变（单位切换/脏数据）：推进基线并标记 suspect，避免后续采样永久卡死。
      state.doc.snapshots[routeKey] = { remaining, at: stamp, direct: directNow, suspect: true };
      touch();
      return;
    }
    const directDelta = Math.max(0, directNow - num(prev.direct));
    const effective = round(Math.max(0, delta - directDelta), 2);
    state.doc.snapshots[routeKey] = { remaining, at: stamp, direct: directNow };
    if (effective <= 0) {
      touch();
      return;
    }
    const p = platformBucket(dayKey(stamp), routeKey);
    p.credits = round(p.credits + effective, 2);
    touch();
  } catch {
    /* 积分快照不能影响额度刷新 */
  }
}

// ── 上游响应 usage 探针 ───────────────────────────────────────────────────

function emptyUsageMax() {
  return { input: -1, output: -1, total: -1, cacheRead: -1, cacheWrite: -1, reasoning: -1, credits: -1 };
}

function mergeMax(acc, u) {
  for (const k of Object.keys(acc)) if (num(u[k]) > acc[k]) acc[k] = num(u[k]);
}

function maxUsage(acc) {
  const out = {};
  let any = false;
  for (const k of Object.keys(acc)) {
    out[k] = acc[k] < 0 ? 0 : acc[k];
    if (out[k] > 0) any = true;
  }
  return any ? out : undefined;
}

/** 从已解析的顶层帧对象（或 message / response 包装）提取归一化 usage。 */
function extractFrameUsage(parsed) {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const raw = parsed.usage ?? parsed.message?.usage ?? parsed.response?.usage;
  return normalizeUsage(raw);
}

/**
 * 生成一个零修改的 Transform：原样透传 chunk，顺带把响应里的 usage 聚合成一个事件。
 * 各字段取最大值 —— OpenAI 流式最后一帧给的是整次请求总量，取 max 等于最终值，
 * 不会把逐帧重复的 usage 累加成几倍。
 * 按 SSE data: 行解析顶层 usage，避免模型正文里的伪 "usage" 字面量污染账本；
 * 若整条流未出现任何 data: 帧，则在 flush 阶段按非流式整包 JSON 兜底解析一次。
 */
export function createUsageTap(onUsage) {
  let lineBuf = "";
  let rawBuf = "";
  let sawSseData = false;
  const acc = emptyUsageMax();
  let fired = false;
  const consumeLine = (rawLine) => {
    const clean = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const trimmed = clean.trim();
    if (!trimmed.startsWith("data:")) return;
    sawSseData = true;
    const payload = trimmed.slice(5).trim();
    if (payload === "" || payload === "[DONE]") return;
    try {
      const parsed = JSON.parse(payload);
      const u = extractFrameUsage(parsed);
      if (u !== undefined) mergeMax(acc, u);
    } catch {
      /* 畸形 SSE JSON 帧跳过 */
    }
  };
  const finish = () => {
    if (fired) return;
    fired = true;
    const u = maxUsage(acc);
    if (u !== undefined && typeof onUsage === "function") {
      try {
        onUsage(u);
      } catch {
        /* 回调异常不能打断响应流 */
      }
    }
  };
  const decoder = new StringDecoder("utf8");
  const tap = new Transform({
    transform(chunk, _enc, cb) {
      try {
        const text = Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
        lineBuf += text;
        if (!sawSseData) rawBuf = (rawBuf + text).slice(-SCAN_KEEP * 4);
        let nl = lineBuf.indexOf("\n");
        while (nl >= 0) {
          const line = lineBuf.slice(0, nl);
          lineBuf = lineBuf.slice(nl + 1);
          consumeLine(line);
          nl = lineBuf.indexOf("\n");
        }
        if (lineBuf.length > SCAN_KEEP * 4) lineBuf = lineBuf.slice(-SCAN_KEEP * 4);
      } catch {
        /* 探测失败就当没有 usage */
      }
      cb(null, chunk);
    },
    flush(cb) {
      try {
        const tail = decoder.end();
        if (tail) {
          lineBuf += tail;
          if (!sawSseData) rawBuf = (rawBuf + tail).slice(-SCAN_KEEP * 4);
        }
        if (lineBuf.length > 0) {
          consumeLine(lineBuf);
          lineBuf = "";
        }
        if (!sawSseData && rawBuf.trim() !== "") {
          try {
            const parsed = JSON.parse(rawBuf.trim());
            const u = extractFrameUsage(parsed);
            if (u !== undefined) mergeMax(acc, u);
          } catch {
            /* 非 JSON 整包跳过 */
          }
        }
      } catch {
        /* 同上 */
      }
      finish();
      cb();
    },
  });
  tap.on("error", finish);
  return tap;
}

// ── 面板文档：日 / 周 / 月 / 总 四个窗口 ──────────────────────────────────

function aggregateDays(pairs) {
  const total = { ...emptyAgg(), platforms: [] };
  const byKey = new Map();
  for (const [, day] of pairs) {
    const platforms = day && day.platforms && typeof day.platforms === "object" ? day.platforms : {};
    for (const [key, p] of Object.entries(platforms)) {
      if (p === null || typeof p !== "object") continue;
      let acc = byKey.get(key);
      if (acc === undefined) {
        acc = {
          ...emptyAgg(),
          key,
          displayName: p.displayName || fallbackMeta(key).displayName,
          kind: p.kind || fallbackMeta(key).kind,
          providerId: p.providerId || key,
          channelId: p.channelId || key,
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
    p.credits = round(p.credits, 2);
    p.tokens.total = p.tokens.total || p.tokens.input + p.tokens.output;
    p.share =
      total.credits > 0
        ? round(p.credits / total.credits, 4)
        : total.requests > 0
          ? round(p.requests / total.requests, 4)
          : 0;
    p.models = [...p.models.entries()]
      .map(([name, m]) => ({ name, ...m, tokens: { ...m.tokens, total: m.tokens.total || m.tokens.input + m.tokens.output } }))
      .sort((a, b) => b.requests - a.requests || b.tokens.total - a.tokens.total)
      .slice(0, 12);
  }
  list.sort((a, b) => b.credits - a.credits || b.requests - a.requests || a.key.localeCompare(b.key));
  total.credits = round(total.credits, 2);
  total.tokens.total = total.tokens.total || total.tokens.input + total.tokens.output;
  total.platforms = list;
  return total;
}

function windowOf(predicate, key, label, from, to) {
  const pairs = Object.entries(state.doc.days).filter(([date]) => predicate(date));
  const agg = aggregateDays(pairs);
  return { key, label, from, to, ...agg };
}

// 近七个上海自然日（含今天），复用趋势的逐日汇总。重试按路由尝试计，纯用量采样不算请求。
function routeHealth(days) {
  const rows = new Map();
  for (const [i, day] of days.entries()) {
    for (const { key, displayName, served, failed } of day.platforms) {
      if (!rows.has(key)) {
        rows.set(key, {
          key, displayName, served: 0, failed: 0,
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
    row.successRate = attempts > 0 ? round(100 * row.served / attempts, 1) : null;
  }
  return [...rows.values()].sort((a, b) => b.failed - a.failed || b.served - a.served || a.key.localeCompare(b.key));
}

function syncUsage() {
  ensureLoaded();
  const wasImported = state.imported;
  ensureImported();
  if (wasImported) refreshImports();
}

// /v1/quota 只需要七天请求结果，无需遍历历史模型或构建四套明细。
export function usageHealth() {
  syncUsage();
  const today = dayKey(new Date().toISOString());
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const date = shiftDay(today, -i);
    const platforms = Object.entries(state.doc.days[date]?.platforms ?? {}).map(([key, p]) => ({
      key, displayName: p.displayName || fallbackMeta(key).displayName, served: p.served, failed: p.failed,
    }));
    days.push({ date, platforms });
  }
  return routeHealth(days);
}

// 仅复制会交给调用方的对象。避免反复序列化、反序列化成百上千条模型统计。
function copyWindows(windows) {
  const result = {};
  for (const [key, w] of Object.entries(windows)) {
    result[key] = { ...w, tokens: { ...w.tokens }, platforms: w.platforms.map(p => ({
      ...p, tokens: { ...p.tokens }, models: p.models.map(m => ({ ...m, tokens: { ...m.tokens } })),
    })) };
  }
  return result;
}

export function usageDocument() {
  syncUsage();
  const now = new Date().toISOString();
  const today = dayKey(now);
  const weekStart = weekStartKey(today);
  const month = today.slice(0, 7);
  const allDays = Object.keys(state.doc.days).sort();
  const from = allDays.length > 0 ? allDays[0] : today;
  // 清单轮询没有新事件时，省掉四次全历史分组与各平台模型排序。副本隔离外部修改。
  if (windowCache?.today !== today) {
    windowCache = { today, windows: {
      day: windowOf((d) => d === today, "day", "今日", today, today),
      week: windowOf((d) => d >= weekStart && d <= today, "week", "本周", weekStart, today),
      month: windowOf((d) => d.startsWith(month), "month", "本月", month + "-01", today),
      all: windowOf(() => true, "all", "总计", from, today),
    } };
  }
  const windows = copyWindows(windowCache.windows);
  const trend = [];
  const healthDays = [];
  const creditHistory = [];
  for (let i = TREND_DAYS - 1; i >= 0; i--) {
    const date = shiftDay(today, -i);
    let agg;
    if (date < today && dayAggCache.has(date)) {
      agg = dayAggCache.get(date);
    } else {
      agg = aggregateDays([[date, state.doc.days[date] || {}]]);
      if (date < today) {
        if (dayAggCache.size >= 64) dayAggCache.delete(dayAggCache.keys().next().value);
        dayAggCache.set(date, agg);
      }
    }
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
  return {
    ok: true,
    generatedAt: now,
    timezone: "Asia/Shanghai (UTC+8)",
    today,
    weekStart,
    month,
    windows,
    trend,
    health: routeHealth(healthDays),
    creditHistory,
    ledger: {
      path: usagePath(),
      updatedAt: state.doc.updatedAt || now,
      cursor: { routeLogLastAt: state.doc.cursor.routeLogLastAt },
      days: allDays.length,
    },
  };
}
