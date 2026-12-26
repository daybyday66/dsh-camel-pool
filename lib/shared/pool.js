/**
 * 驼峰积分池 —— 跨渠道模型池化的共享层。
 *
 * 设计要点：
 *   1. 渠道模块只负责"把自己的路由报进来"（registerPoolRoute），池不反向依赖渠道。
 *   2. 同名模型跨路由合并成一个选择器条目（poolId）——用户只挑模型，不挑渠道。
 *   3. 条目内部的真实路由顺序 = 最早过期的积分包优先（先烧快过期的），
 *      无过期信息的渠道按 priority 垫后，代金券（bailian）默认最后一级。
 *   4. 任务粘性（latch）：同一条对话第二次请求仍走上次成功的路由，避免模型漂移。
 *   5. 熔断：某路由报配额/限流 → 本次让位，换路由不换模型；一段时间后自愈。
 *   6. 档位翻译：DSH 的抽象档位（low/high/xhigh/max）落到各渠道自己的档位名。
 *
 * 本文件不 import 任何渠道代码，也不 import pi-ai —— 纯逻辑，可直接单测。
 */
import { appendFileSync, closeSync, copyFileSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { noteCreditObservation, recordUsageEvent, registerPlatformMeta } from "./usage.js";
import { modelPricing } from "./model-pricing.js";
import { resolveCreditExpiry } from "./credit-expiry.js";
import { policyCreditExpiry } from "./credit-expiry-policy.js";
import { registryExpiry } from "./expiry-registry.js";
import { dshHomeDir } from "./dsh-home.js";
import { summarizeCredits } from "./pool-credits.js";
import { hiddenMatcher } from "./hidden.js";
import { stripHtmlSummary } from "./http.js";
import { looksLikeAuthFailure } from "../providers/pool/classifier.js";

/** DSH 抽象推理档位，从弱到强。 */
export const EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** 上游展示名里的倍率尾巴，例如 "GLM-5.3-Flash · x0.08"、"Kimi K3 · 0.1×"。 */
// 尾巴有两种写法：前缀式 "· x0.08" 与后缀式 "· 0.1×"，都要剥掉。
const RATE_TAIL = /[\s·・|/-]*(?:[x×]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*[x×])\s*$/iu;

/** 去掉渠道展示名里的倍率后缀，只留模型名。 */
export function stripRateSuffix(name) {
  if (typeof name !== "string") return "";
  let out = name.trim();
  for (let i = 0; i < 3; i += 1) {
    const next = out.replace(RATE_TAIL, "").trim();
    if (next === out || next === "") break;
    out = next;
  }
  return out;
}

/** 名称归一：小写、去分隔符、去尾部数字版本（kimi-k3 ≈ kimi k3）。 */
function normName(name) {
  return stripRateSuffix(name)
    .toLowerCase()
    .replace(/\([^)]*\)/gu, "")
    .replace(/[^a-z0-9]+/gu, "");
}

/** 不同渠道对同一模型的叫法差异（左侧为上游 id 的小写形式）。 */
const ID_ALIASES = new Map([
  // ux-v61：qoder 的 DeepSeek-Flash（dfmodel，0.1×）就是池里的 deepseek-v4.1-flash。
  // 以前它被指到裸名 deepseek-v4-flash，而白名单只收了 deepseek-v4-flash-official，
  // 于是这条最便宜的 qoder 档位被静默丢弃（status.droppedModels 里常年躺着 dfmodel）。
  ["dfmodel", "deepseek-v4.1-flash"],
  ["deepseek-v4.1-flash-1017", "deepseek-v4.1-flash"],
  ["deepseekv4flash", "deepseek-v4-flash"],
  ["kimi-k3-1", "kimi-k3-1"],
  ["kimik3", "kimi-k3-1"],
  // ux-v53：qoder 上游的指针别名（display name 会漂移，不能只靠名称 fuzzy 兜底）。
  // 按 id 直接钉到白名单条目，让合并走 id 键——上游改 display name 也不影响这两个已知别名。
  ["qmodel_latest", "qwen4-max"],
  ["gmodel_latest", "glm-5.4"],
  // ux-v62：qoder 的 mmodel_latest 与 WorkBuddy 直出的 minimax-m4 是同一档。
  // 钉死 id 后，即使 qoder 改 display_name，两条渠道仍合并到同一个选择器模型。
  ["mmodel_latest", "minimax-m4"],
  // Trae 的 DeepSeek-V4-Pro-Official 与 WorkBuddy/豆包/搭子的 deepseek-v4-pro 是同一模型，合并为一条。
  ["deepseek-v4-pro-official", "deepseek-v4-pro"],
]);

function canonicalId(id) {
  const key = String(id ?? "").trim().toLowerCase();
  if (!key) return "";
  return ID_ALIASES.get(key) ?? key;
}

function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// ── 路由注册表 ───────────────────────────────────────────────────────────

const registry = [];
let nextIndex = 0;
let topologyVersion = 0;
const indexedTurnCache = new Map();
let turnCacheClearScheduled = false;
const listeners = new Set();
let providerActive = false;
let voucherFirstDefault = false;

function bumpTopologyVersion() {
  topologyVersion += 1;
  indexedTurnCache.clear();
}

function notifyRoutesChanged() {
  bumpTopologyVersion();
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* 面板刷新失败不能影响路由本身 */
    }
  }
}

/** 路由表变化（渠道上线/下线/目录刷新）时回调，用于让 DSH 重新拉模型列表。 */
export function onPoolRoutesChanged(fn) {
  if (typeof fn !== "function") return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 主动通知「模型目录变了」：供后台动态拉清单的 provider 复用，不重新注册路由（避免清掉粘性锁/熔断）。 */
export function notifyPoolRoutesChanged() {
  notifyRoutesChanged();
}

function assertRoute(route) {
  if (!route || typeof route !== "object") throw new TypeError("pool route must be an object");
  if (typeof route.key !== "string" || route.key === "") throw new TypeError("pool route needs a non-empty key");
  if (typeof route.chatUrl !== "function") throw new TypeError("pool route needs chatUrl()");
  if (typeof route.token !== "function") throw new TypeError("pool route needs token()");
  if (typeof route.models !== "function") throw new TypeError("pool route needs models()");
}

/**
 * 注册一条可路由的渠道。
 * route = {key, kind, providerId, channelId, displayName, priority, voucher,
 *          chatUrl(), token(), models(), hidden(), status(), credits()}
 */
export function registerPoolRoute(route) {
  assertRoute(route);
  registerPlatformMeta(route);
  const entry = { route, index: nextIndex++ };
  const at = registry.findIndex((item) => item.route.key === route.key);
  if (at >= 0) {
    entry.index = registry[at].index;
    registry[at] = entry;
  } else {
    registry.push(entry);
  }
  routeGenerations.set(route.key, (routeGenerations.get(route.key) ?? 0) + 1);
  bumpTopologyVersion();
  routePerf.delete(route.key);
  inflight.delete(route.key);
  creditRefreshInFlight.delete(route.key);
  creditSampleAt.delete(route.key);
  credits.delete(route.key);
  breakers.delete(route.key);
  consecutiveCapacityFails.delete(route.key);
  rateStreaks.delete(route.key);
  modelDenials.delete(route.key);
  modelRefusals.delete(route.key);
  restoreAccountHold(route);
  for (const [poolId, routeKey] of latches) {
    if (routeKey === route.key) latches.delete(poolId);
  }
  const wins = routeOpenWindows(route);
  const maxSpan = wins.reduce((m, w) => Math.max(m, w.windowMs), 0);
  if (maxSpan >= 5 * 60_000) seedRouteOpenWindowFromLog(route.key, maxSpan);
  notifyRoutesChanged();
  return () => unregisterPoolRoute(route.key, route);
}

/** 注销路由；传 route 时只在同一条实例上生效，避免旧渠道下线踢掉新渠道。 */
export function unregisterPoolRoute(key, route) {
  const at = registry.findIndex((item) => item.route.key === key && (!route || item.route === route));
  if (at < 0) return false;
  registry.splice(at, 1);
  credits.delete(key);
  breakers.delete(key);
  consecutiveCapacityFails.delete(key);
  rateStreaks.delete(key);
  modelDenials.delete(key);
  modelRefusals.delete(key);
  routeGenerations.set(key, (routeGenerations.get(key) ?? 0) + 1);
  bumpTopologyVersion();
  routePerf.delete(key);
  openWindows.delete(key);
  inflight.delete(key);
  creditRefreshInFlight.delete(key);
  // 注销时同步清掉粘性 latch 与采样时间戳：否则 pool.latches 会永久暴露已下线路由。
  for (const [poolId, routeKey] of latches) {
    if (routeKey === key) latches.delete(poolId);
  }
  creditSampleAt.delete(key);
  routeDiagnostics.delete(key); // ux-v30: 注销不同步清诊断会留幽灵条目
  // ux-v47：注销同时清均衡偏好，否则同档剩下的路由会一直对一条已下线的 routeKey 记状态。
  for (const [tier, routeKey] of balanceCurrent) {
    if (routeKey === key) balanceCurrent.delete(tier);
  }
  notifyRoutesChanged();
  return true;
}

/** 当前路由，按 (priority, 注册序) 排序 —— 仅用于展示与兜底，真实路由顺序见 orderedRoutesFor。 */
export function poolRoutes() {
  return registry
    .slice()
    .sort((a, b) => (a.route.priority ?? 0) - (b.route.priority ?? 0) || a.index - b.index)
    .map((item) => item.route);
}

function entryOf(key) {
  return registry.find((item) => item.route.key === key);
}

/** 池 provider 是否启用（面板开关；关掉后模型列表为空，DSH 里就看不到积分池）。 */
export function setPoolProviderActive(active) {
  providerActive = active === true;
  bumpTopologyVersion();
  notifyRoutesChanged();
}

export function poolProviderActive() {
  return providerActive;
}

/** 面板里的"代金券优先"默认值；单次调用可用 opts.voucherFirst 覆盖。 */
export function setPoolVoucherPreference(on) {
  voucherFirstDefault = on === true;
  bumpTopologyVersion();
}

export function poolVoucherPreference() {
  return voucherFirstDefault;
}

/**
 * 「不同渠道的相同模型合并」开关。
 * 默认 true（历史行为）。关掉后每条路由的模型各自成为一个可选条目，
 * 名称带上渠道名 —— 这样某个合并后的模型失灵时，仍能手动挑到运行正常的路由。
 */
let mergeModelsDefault = true;
export function setPoolMergePreference(on) {
  const next = on !== false;
  if (next === mergeModelsDefault) return;
  mergeModelsDefault = next;
  bumpTopologyVersion();
  notifyRoutesChanged();
}
export function poolMergePreference() {
  return mergeModelsDefault;
}

/** 「按性价比排序」开关：只影响模型列表顺序，不影响路由。 */
let costFirstDefault = false;
export function setPoolCostFirstPreference(on) {
  const next = on === true;
  if (next === costFirstDefault) return;
  costFirstDefault = next;
  bumpTopologyVersion();
  notifyRoutesChanged();
}
export function poolCostFirstPreference() {
  return costFirstDefault;
}

// ── 模型合并 ─────────────────────────────────────────────────────────────

/** 归一化出用于排序匹配的规范模型 ID（剥离拆分模式下的 `<routeKey>/` 前缀）。 */
function canonicalPoolModelKey(group) {
  let id = String(group?.poolId ?? "").trim().toLowerCase();
  if (!id) return "";
  const rk = typeof group?.routeKey === "string" ? group.routeKey.trim().toLowerCase() : "";
  if (rk !== "" && id.startsWith(rk + "/")) {
    id = id.slice(rk.length + 1);
  } else if (group?.unmerged === true && id.includes("/") && !id.startsWith("qiniu/") && !id.startsWith("nvidia/")) {
    id = id.slice(id.indexOf("/") + 1);
  }
  return canonicalId(id);
}

/** 近期高频调用前三名：固定置顶在模型选择器最前排（不区分是否免费）。 */
const PINNED_TOP_MODELS = new Map([
  ["deepseek-v4.1-flash", 0],
  ["hy4.1-flash", 1],
  ["hy4flash-free", 1],
  ["qwen4-max", 2],
]);

function pinnedRankOf(group) {
  const key = canonicalPoolModelKey(group);
  const rank = PINNED_TOP_MODELS.get(key);
  return rank === undefined ? Number.POSITIVE_INFINITY : rank;
}

/** 已知现役模型的显式智能水平分（降序）：前沿 GPT-6 > 国产旗舰/Pro > 上代/专用 > 高速 Flash/免费。 */
const INTELLIGENCE_SCORE = new Map([
  // Frontier GPT-6.x family
  ["gpt-6.3-astra", 1000],
  ["gpt-6.2-astra", 970],
  ["gpt-6.2-sol", 950],
  ["gpt-6.1-sol", 930],
  ["gpt-6-astra", 910],
  ["gpt-6-sol", 890],
  ["gpt-6.1-terra", 870],
  ["gpt-6-luna", 850],
  // Top domestic flagships & Pro models
  ["deepseek-v4-pro", 830],
  ["deepseek-v4-pro-official", 825],
  ["qwen4-max", 820],
  ["glm-5.4", 810],
  ["kimi-k3.1-pro", 795],
  ["kimi-k3.1-pro-highspeed", 785],
  ["minimax-m4", 770],
  ["doubao-seed-2.1-pro", 755],
  ["doubao-seed-code", 745],
  ["doubao-seed-evolving", 735],
  ["glm-5.3", 720],
  ["qwen3.8-max", 705],
  ["kimi-k3", 690],
  ["kimi-k3-1", 690],
  ["step-5-preview", 675],
  ["mimo-v2.6-pro", 660],
  ["hy4std", 645],
  ["nvidia/nemotron-3-ultra-550b-a55b0-free", 640],
  // Previous-gen GPT-5.6 & mid-tier / specialized
  ["gpt-5.6-sol", 620],
  ["gpt-5.6-terra", 600],
  ["gpt-5.6-luna", 580],
  ["codex-auto-review", 560],
  ["minimax-m3", 540],
  ["space-bunny", 520],
  ["qiniu/conatus-free", 500],
  // High-speed / Flash / Turbo
  ["deepseek-v4.1-flash", 490],
  ["deepseek-v4-flash-official", 480],
  ["doubao-seed-2.1-turbo", 460],
  ["glm-5.3-flashx", 440],
  ["glm-5.3-flash", 420],
  ["qwen3.8-flash", 400],
  ["minimax-m3.1-flash", 380],
  ["mimo-v2.6-flash", 360],
  ["hy4.1-flash", 350],
  ["hy4flash-free", 345],
  ["hy4flash", 340],
]);

/** 综合能力的启发式打分：优先查显式智能分表，未收录模型走启发式（旗舰族 > Pro 族 > 普通 > flash/mini/air/lite）。 */
function strengthOf(group) {
  const known = INTELLIGENCE_SCORE.get(canonicalPoolModelKey(group));
  if (known !== undefined) return known;
  const text = (String(group.poolId) + " " + String(group.name)).toLowerCase();
  let score = 0;
  if (/ultra|opus|550b|nemotron|o3|o4|gpt-?6|gpt-?5|claude-?4|gemini-?2\.5|kimi-?k3|hy4|conatus/i.test(text)) score += 100;
  if (/\bpro\b|v4[-_. ]?pro|qwen3\.?8|qwen4|glm-?5\.[3-9](?![-_. ]?flash)|deepseek-?v4[-_. ]?pro|kimi-?k3|minimax-?m[4-9](?![-_. ]?(?:flash|lite|air))/i.test(text)) score += 60;
  // minimax 中的 "mini" 是厂商名前缀，不是 mini 小模型档位。
  if (/flash|mini(?!max)|lite|air|small|tiny|haiku|nano|turbo/i.test(text)) score -= 40;
  score += Math.log10(Math.max(1, group.contextWindow ?? 0)) * 8;
  score += Math.log10(Math.max(1, group.maxTokens ?? 0)) * 4;
  if (group.reasoning) score += 12;
  if (Array.isArray(group.input) && group.input.includes("image")) score += 8;
  return score;
}

/**
 * 用户点名的「模型库」白名单：积分池分组只保留这 30 个模型（老渠道 23 + Trae
 * 兜底名单里的 3 个真实上游 id；Gemini 6 个已于 ux-v22 按需求整组移出，不再登记）；
 * ux-v29：Trae SOLO 兜底名单里的 DeepSeek-V4-Flash-Official / Pro-Official /
 * MiniMax-M3 以前不在白名单里，产品误判成 solo 或快照缺失时它们会被静默过滤，
 * 表现为「Trae 路由莫名其妙掉了」——现在显式登记，id 原样保留，不做错误映射。
 * CodeArts 只放行 5 个 id，且全部与老渠道同 id 合并成一条，不单独登记。
 * tier 语义：0=免费组（组内按综合能力降序）、1/2/3=三个固定顺位、4=其余（组内按综合能力降序）。
 * index 为用户给出的先后顺序，作为平局时的稳定兜底。
 * 匹配以 poolId / candidate.id 的精确小写为主，slug 兜底应对上游命名差异。
 */
const CURATED_MODELS = [
  ["qiniu/conatus-free", 0],
  // 2026-11-16：hy4free 与 hy3 已从 WorkBuddy 上游目录消失（被 hy4 家族顶掉），
  // 换成现役 id；hy4flash-free 是 0 倍率免费档（960k ctx），进免费组前排。
  ["hy4.1-flash", 0],
  ["hy4flash-free", 0],
  ["nvidia/nemotron-3-ultra-550b-a55b0-free", 0],
  ["qwen3.8-flash", 4], // ux-v6：0.04 倍率不是免费模型，退出具免费前排
  ["deepseek-v4.1-flash", 1],
  ["glm-5.3-flash", 2],
  ["glm-5.3-flashx", 3],
  ["kimi-k3.1-pro", 4],
  ["kimi-k3", 4],
  ["deepseek-v4-pro", 4],
  ["step-5-preview", 4],
  ["mimo-v2.6-pro", 4],
  ["doubao-seed-2.1-pro", 4],
  ["doubao-seed-2.1-turbo", 4],
  ["doubao-seed-code", 4],
  ["doubao-seed-evolving", 4],
  ["mimo-v2.6-flash", 4],
  ["qwen3.8-max", 4],
  ["space-bunny", 4],
  ["minimax-m3.1-flash", 4],
  ["glm-5.3", 4],
  ["hy4std", 4],
  ["hy4flash", 4],
  // ux-v29：Trae 兜底/快照里的真实 id（见 lib/providers/trae/index.js 的
  // FALLBACK_TRAE_MODELS），不在白名单会被 mergedModelGroups 静默丢掉。
  ["deepseek-v4-flash-official", 4],
  ["deepseek-v4-pro-official", 4],
  ["minimax-m3", 4],
  // ux-v51：上游新上架的 3 个真新模型（2026-11-26 实测 rawModelCount / droppedModels）——
  //   Trae：qwen4-max（qwen3.8-max 的下一代）、kimi-k3.1-pro-highspeed（k3.1-pro 高速档）；
  //   WorkBuddy：glm-5.4（glm-5.3 的下一代）。不登记就会被 mergedModelGroups 静默丢弃。
  // 同批被滤掉的 glm-5.2 / minimax-m2.7 / kimi-k2.8-preview 是上一代存量，不新增登记。
  ["glm-5.4", 4],
  ["qwen4-max", 4],
  ["kimi-k3.1-pro-highspeed", 4],
  // ux-v62：2026-12-06 实测 WorkBuddy 上架 MiniMax-M4（0.35×），
  // Qoder 以 mmodel_latest 指针提供同一档（0.16×）；后者经 ID_ALIASES 合并到这里。
  ["minimax-m4", 4],
  // CodeArts 只保留用户点名的 5 个：deepseek-v4.1-flash / glm-5.3-flash 已在上表，
  // glm-5.3 / kimi-k3 / kimi-k3.1-pro 也已在上表，无需重复登记。
].map(([id, tier], index) => ({
  id,
  idLower: id.toLowerCase(),
  slug: id.toLowerCase().replace(/[^a-z0-9]+/gu, ""),
  tier,
  index,
}));

const CURATED_BY_ID = new Map(CURATED_MODELS.map((c) => [c.idLower, c]));
const CURATED_BY_SLUG = new Map(CURATED_MODELS.map((c) => [c.slug, c]));

/**
 * 给裸 id 求它归属的白名单条目（精确 id 优先，slug 兜底）。名称归并前用它判定
 * 「两个模型是不是同一个点名模型」，因此绝不能把 display name 掺进来。
 */
function curatedEntryOfId(raw) {
  const key = String(raw ?? "").toLowerCase();
  if (key === "") return undefined;
  return CURATED_BY_ID.get(key) ?? CURATED_BY_SLUG.get(nameSlug(key));
}

function nameSlug(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "");
}

/** 判断合并后的组是否命中白名单；精确 id 优先，candidate.id 次之，名称 slug 兜底。 */
function curatedKeyOf(group) {
  const exact = [];
  const pushExact = (v) => {
    if (typeof v !== "string" || !v) return;
    const lower = v.toLowerCase();
    exact.push(lower);
    const canon = canonicalId(lower);
    if (canon && canon !== lower) exact.push(canon);
  };
  pushExact(group.poolId);
  if (typeof group.poolId === "string" && group.poolId.includes("/")) {
    pushExact(group.poolId.slice(group.poolId.lastIndexOf("/") + 1));
  }
  for (const list of group.candidates?.values?.() ?? []) {
    for (const candidate of list ?? []) pushExact(candidate?.id);
  }
  for (const key of exact) {
    const hit = CURATED_BY_ID.get(key);
    if (hit) return hit;
  }
  for (const key of exact) {
    const hit = CURATED_BY_SLUG.get(nameSlug(key));
    if (hit) return hit;
  }
  const paidGroup = group.free !== true && Number.isFinite(group.rate) && group.rate > 0;
  const fuzzy = [group.name];
  for (const list of group.candidates?.values?.() ?? []) {
    for (const candidate of list ?? []) fuzzy.push(candidate?.name);
  }
  for (const key of fuzzy) {
    const hit = CURATED_BY_ID.get(String(key ?? "").toLowerCase()) ?? CURATED_BY_SLUG.get(nameSlug(key));
    if (hit && !(paidGroup && hit.tier === 0)) return hit;
  }
  return undefined;
}

/** 默认排序：近期高频前三名固定置顶，其余全部严格按智能水平（power）降序排列。 */
function curatedDefaultCompare(pa, pb) {
  const ra = pinnedRankOf(pa.g);
  const rb = pinnedRankOf(pb.g);
  if (ra !== rb) return ra - rb;
  return pb.power - pa.power || pa.c.tier - pb.c.tier || pa.c.index - pb.c.index || (pa.g.order ?? 0) - (pb.g.order ?? 0);
}

/** 性价比序：免费优先，其余按倍率升序；同档按能力降序。集合恒为同一批 30 个模型。 */
function curatedCostCompare(pa, pb) {
  // 免费判定（ux-v6 收窄）：运行时 free 之外，tier0 白名单只在「没有正倍率」时兜底。
  // 白名单里若混进了带倍率的模型（如 qwen3.8-flash 按 0.04 扣分），按真实成本排序，
  // 不再把它标成免费 —— 渠道数据缺失时宁可少标免费，也不虚标。
  const tier0Free = (c) => c.c.tier === 0 && !(Number.isFinite(c.g.rate) && c.g.rate > 0);
  const fa = tier0Free(pa) || pa.g.free === true;
  const fb = tier0Free(pb) || pb.g.free === true;
  if (fa !== fb) return fa ? -1 : 1;
  if (!fa) {
    const ra = pa.g.rate ?? Number.POSITIVE_INFINITY;
    const rb = pb.g.rate ?? Number.POSITIVE_INFINITY;
    if (ra !== rb) return ra - rb;
  }
  return pb.power - pa.power || pa.c.index - pb.c.index || (pa.g.order ?? 0) - (pb.g.order ?? 0);
}

/** 展示名：限免模型补标「(限免)」以与付费同档区分；打开路由显示时再拼来源渠道。 */
export function modelDisplayName(group, showRoutes) {
  let base = String(group.name ?? group.poolId ?? "model");
  if (group.free === true && !/限免|免费|\bfree\b/i.test(base)) {
    base += " (限免)";
  }
  if (!showRoutes) return base;
  const labels = Array.isArray(group.channelLabels) && group.channelLabels.length > 0
    ? group.channelLabels
    : [...(group.candidates?.keys?.() ?? [])];
  if (labels.length === 0) return base;
  return base + " · " + [...new Set(labels)].join(" / ");
}

/** 用户点名的两个次优先模型：deepseek-v4.1-flash 与 glm-5.3-flash（词尾边界避免误命中 flashx）。 */
function isFlashPreferred(group) {
  const text = (String(group.poolId) + " " + String(group.name)).toLowerCase();
  return /deepseek[-_. ]?v4\.?1[-_. ]?flash\b|deepseekv4\.?1flash\b|glm[-_. ]?5\.?3[-_. ]?flash\b|glm5\.?3flash\b/u.test(text);
}

/** 旧的全量排序器（保留备用）；实际输出顺序由 curated*Compare 决定。 */
function groupSort(a, b, costFirst) {
  if (costFirst) {
    const ra = a.free ? -1 : (a.rate ?? Number.POSITIVE_INFINITY);
    const rb = b.free ? -1 : (b.rate ?? Number.POSITIVE_INFINITY);
    if (ra !== rb) return ra - rb;
    return strengthOf(b) - strengthOf(a) || a.order - b.order;
  }
  const tier = (g) => (g.free ? 0 : isFlashPreferred(g) ? 1 : 2);
  if (tier(a) !== tier(b)) return tier(a) - tier(b);
  return strengthOf(b) - strengthOf(a) || a.order - b.order;
}

function describeCandidate(route, model) {
  const name = stripRateSuffix(model.name ?? model.id);
  const thinking = model.thinkingLevelMap && typeof model.thinkingLevelMap === "object" ? model.thinkingLevelMap : undefined;
  const billing = model.billing && typeof model.billing === "object" ? model.billing : {};
  const { rate, free, freeFrom, freeUntil, freeLabel } = modelPricing(model);
  const badges = Array.isArray(model.badges) ? model.badges.filter((x) => typeof x === "string")
    : Array.isArray(billing.badges) ? billing.badges.filter((x) => typeof x === "string") : [];
  return {
    routeKey: route.key,
    routeDisplayName: route.displayName ?? route.key,
    id: String(model.id),
    name: name === "" ? String(model.id) : name,
    input: Array.isArray(model.input) ? model.input.slice() : ["text"],
    contextWindow: num(model.contextWindow),
    maxTokens: num(model.maxTokens),
    reasoning: model.reasoning === true,
    thinkingLevelMap: thinking,
    priority: route.priority ?? 0,
    free: free === true,
    freeFrom,
    freeUntil,
    freeLabel,
    rate,
    badges,
  };
}

/**
 * 把"路由 × 模型"摊平成组：一个 poolId = 一个用户可见的模型。
 * 返回 [{poolId, name, candidates: Map<routeKey, candidate[]>, contextWindow, maxTokens,
 *        input, reasoning, thinkingLevelMap, routes}]
 */
// ux-v29：每次 mergedModelGroups() 的诊断快照——某条路由「掉了」时，不再靠猜。
// rawModelCount = 该路由 models() 原样返回的条数；curatedModelCount = 进白名单
// 的条数；droppedModels = 被白名单过滤掉的上游 id（最多记 8 个，排查用）。
const routeDiagnostics = new Map();
export function routeModelDiagnostics() {
  return [...routeDiagnostics.entries()].map(([key, value]) => ({ key, ...value }));
}
export function mergedModelGroups(options = {}) {
  // ux-v30: 主循环那次 route.models() 的结果存下来给诊断复用——此前诊断段又调了
  // 两次，注释却写着“不重复调”，热路径上 Trae 的 buildModels() 无缓存，每次重建目录。
  // poolMergeModels=true 时，白名单「模型库」按「一个模型 = 一条 + 多渠道候选」合并输出；
  // poolMergeModels=false 时，按「路由 × 模型」独立输出（poolId=<routeKey>/<modelId>），便于绕过异常路由。
  const merge = options.merge ?? mergeModelsDefault;
  const costFirst = options.costFirst ?? costFirstDefault;
  const diagRawIds = new Map();
  const groups = new Map();
  /**
   * 自定义路由的 key 集合（ux-custom）：白名单旁路用。
   *
   * CURATED_MODELS 是「模型库」白名单 —— 只放行我们点名的那 30 个模型。
   * 自定义路由的存在意义恰恰是**用户自己填的任意模型名**，拿白名单卡它等于
   * 让这个功能彻底无效（新建完一条线路，模型选择器里空空如也）。
   * 所以 custom 路由的模型一律放行，但仍**参与同名归并**：别人那台机器上
   * 接了同样的上游，两条线路会并成一个模型的两条候选，按积分/优先级调度。
   */
  const customRouteKeys = new Set();
  for (const item of registry) {
    const route = item.route;
    // [lingxi 2026-12] 灵犀的模型是自有 id（lingxi-max / lingxi-pro），不在白名单里，
    // 但它是真实的池内渠道，同样要放行并参与同名归并。
    if (route.kind === "custom" || route.kind === "doubao" || route.kind === "lingxi") customRouteKeys.add(route.key);
    let isHidden;
    try {
      isHidden = hiddenMatcher(route.hidden?.() ?? []);
    } catch {
      isHidden = () => false;
    }
    let models = [];
    let modelList = [];
    try {
      models = route.models() ?? [];
      // ux-v31（P0 回归修复）：models() 的返回值不受 assertRoute 约束——它只校验
      // typeof models === "function"，不校验返回值。先归一化成数组再用：
      // 数组原样、其他可迭代（Set）展开、字符串与普通对象一律当空（字符串逐字符迭代是旧版的另一个坑）。
      // ux-v32：展开本身也可能抛（迭代器中途抛错 / Symbol.iterator 的 getter 抛错），
      // 必须和调用一起包在这个 try 里——ux-v31 只兜住了调用，没兜住展开，照样打穿 status。
      modelList = Array.isArray(models)
        ? models
        : models != null && typeof models !== "string" && typeof models[Symbol.iterator] === "function"
          ? [...models]
          : [];
    } catch {
      models = [];
      modelList = [];
    }
    // ux-v30: 诊断用的原始条数 / 隐藏条数 / 原始 id 在这里一次算完，诊断段不再调 models()。
    diagRawIds.set(route.key, modelList.filter((m) => m && typeof m.id === "string").map((m) => m.id.toLowerCase()));
    routeDiagnostics.set(route.key, {
      ...(routeDiagnostics.get(route.key) ?? {}),
      rawModelCount: modelList.length,
      hiddenModelCount: modelList.filter((m) => m && typeof m.id === "string" && isHidden(m.id)).length,
    });
    for (const model of modelList) {
      if (!model || typeof model !== "object" || typeof model.id !== "string" || model.id === "") continue;
      if (isHidden(model.id)) continue;
      const candidate = describeCandidate(route, model);
      // merge=true：跨渠道同一模型聚合为一个条目（多渠道候选并进 candidates），
      // 这样选择模型后 orderedRoutesFor 才能跨渠道按积分过期顺序调用。
      // merge=false：按「路由 × 模型」独立成组（poolId = <routeKey>/<modelId>），不同渠道各自列出。
      const idLower = model.id.toLowerCase();
      const canonId = canonicalId(model.id) || idLower;
      let keys;
      if (merge) {
        const ownCurated = curatedEntryOfId(idLower);
        const nameGroupKey = "name:" + normName(candidate.name);
        // 白名单身份 > 名称归并：同名不同价的两档（hy4flash-free 与 hy4flash 的 name 都是
        // "Hy4 flash"）绝不能被名称键并成一组 —— 一个组只能输出一个 poolId，被并掉的那档
        // 在 /v1/models 里彻底消失，请求它只拿到 402 pool_exhausted（2026-11-16 实测）。
        // 允许归并的只有两种情况：本组还没归属任何点名条目，或两者点名的就是同一条目。
        const nameOwner = groups.get(nameGroupKey);
        const ownerCurated = nameOwner === undefined ? undefined : curatedEntryOfId(nameOwner.poolId);
        const ownerHasFree = nameOwner !== undefined && [...nameOwner.candidates.values()].some((list) => list.some((c) => c.free === true));
        const ownerHasPaid = nameOwner !== undefined && [...nameOwner.candidates.values()].some((list) => list.some((c) => c.free !== true && Number.isFinite(c.rate) && c.rate > 0));
        const candPaid = candidate.free !== true && Number.isFinite(candidate.rate) && candidate.rate > 0;
        const freeConflict = (candidate.free === true && ownerHasPaid) || (candPaid && ownerHasFree);
        const nameKeyUsable = !freeConflict && (nameOwner === undefined || ownCurated === undefined || ownerCurated === ownCurated);
        keys = [idLower, canonId];
        if (nameKeyUsable) keys.push(nameGroupKey);
      } else {
        // poolMergeModels=false：按「路由 × 模型」独立成组，不同渠道绝不跨路由聚合；
        // 同一路由内仍按 id / canonicalId 归并，避免单渠道内重复条。
        keys = [route.key + "\0id:" + idLower, route.key + "\0cid:" + canonId];
      }
      let group;
      for (const key of keys) {
        if (groups.has(key)) {
          group = groups.get(key);
          break;
        }
      }
      if (!group) {
        group = {
          poolId: merge ? (canonicalId(model.id) || model.id) : route.key + "/" + (canonicalId(model.id) || model.id),
          keepPoolId: !merge,
          unmerged: !merge,
          routeKey: merge ? undefined : route.key,
          label: undefined,
          candidates: new Map(),
          names: new Map(),
          ids: new Map(),
          order: groups.size,
        };
      }
      for (const key of keys) {
        if (!groups.has(key)) groups.set(key, group);
      }
      const list = group.candidates.get(route.key) ?? [];
      list.push(candidate);
      group.candidates.set(route.key, list);
      const nameKey = normName(candidate.name);
      const seen = group.names.get(nameKey);
      group.names.set(nameKey, { name: seen && seen.name !== candidate.name ? pickName(seen.name, candidate.name) : candidate.name, count: (seen?.count ?? 0) + 1 });
      group.ids.set(candidate.id, (group.ids.get(candidate.id) ?? 0) + 1);
    }
  }

  const unique = [...new Set(groups.values())];
  // 「模型库」白名单：只保留点名的 30 个模型；costFirst 仅在这批里切换排序，集合不变。
  //
  // ux-v14（P2-3）：删掉了 route.libraryBypass 的绕过分支。历史上来历是「Gemini / CodeArts
  // 这类上游 id 会漂移，写死白名单会漏模型」，实际后果是 13 个动态模型以 tier:4 / index:1000+
  // 静默灌进模型库，白名单形同虚设。现在两家 id 都已显式登记在 CURATED_MODELS 里，
  // **白名单是唯一真相源**：上游多出任何未登记 id 一律不进池（要加模型 = 往表里加一行）。
  const curated = [];
  for (let i = 0; i < unique.length; i += 1) {
    const group = summarizeGroup(unique[i]);
    group.order = i;
    const c = curatedKeyOf(group);
    if (!c) {
      // —— 白名单旁路：只要本组有**自定义路由**的候选就保留 ——
      //
      // 自定义线路的模型名是用户从上游文档抄来的，我们无从预知，也不可能往
      // CURATED_MODELS 里登记 —— 所以这里给它们一条专用的合成条目。
      //
      // 合成条目的两个字段只是为了让排序比较器不炸（它读 pa.c.tier / pa.c.index）：
      //   tier: 5 —— 排在白名单四档之后（自建线路是「兜底」，不该抢前排）；
      //   index: 用 group.order 保序，避免所有自定义组比较器相等导致顺序抖动。
      // poolId **不改写**：它就是上游声明的模型 id，改写会把请求路由到不存在的名字。
      const hasBypass = [...group.candidates.keys()].some((routeKey) => customRouteKeys.has(routeKey));
      if (!hasBypass) continue;
      curated.push({
        g: group,
        c: { idLower: String(group.poolId).toLowerCase(), tier: 5, index: group.order, synthetic: true },
        power: strengthOf(group),
      });
      continue;
    }
    // 统一规范 poolId 为白名单 id：让 buildModels / v1/models / orderedRoutesFor /
    // poolStatusDocument 四处一致，避免上游别名或渠道前缀导致「选中模型找不到路由」。
    group.poolId = merge ? c.idLower : (group.routeKey + "/" + c.idLower);
    curated.push({ g: group, c, power: strengthOf(group) });
  }
  // ux-v53：poolId 唯一性不变量。alias-first 注册顺序下，同一白名单 id 的候选会散在
  // 两个 group 对象里（各自在上面被改写成同一个 poolId）——不合并则 /v1/models 出现
  // 两条同名，请求第二条永远 402 pool_exhausted。按 poolId 合并候选，保证输出去重，
  // 且与注册顺序无关（canonical-first 与 alias-first 结果一致）。
  const mergedByPoolId = new Map();
  const dirtyMerged = new Set();
  for (const entry of curated) {
    const existing = mergedByPoolId.get(entry.g.poolId);
    if (!existing) { mergedByPoolId.set(entry.g.poolId, entry); continue; }
    const target = existing.g;
    for (const [routeKey, list] of entry.g.candidates) {
      const slot = target.candidates.get(routeKey) ?? [];
      slot.push(...list);
      target.candidates.set(routeKey, slot);
    }
    for (const [nameKey, info] of entry.g.names) {
      const seen = target.names.get(nameKey);
      target.names.set(nameKey, {
        name: seen && seen.name !== info.name ? pickName(seen.name, info.name) : info.name,
        count: (seen?.count ?? 0) + info.count,
      });
    }
    for (const [id, n] of entry.g.ids) target.ids.set(id, (target.ids.get(id) ?? 0) + n);
    dirtyMerged.add(existing);
  }
  for (const existing of dirtyMerged) {
    const resummarized = summarizeGroup(existing.g);
    resummarized.poolId = existing.g.poolId;
    resummarized.unmerged = existing.g.unmerged;
    resummarized.routeKey = existing.g.routeKey;
    resummarized.order = existing.g.order;
    existing.g = resummarized;
  }
  const deduped = [...mergedByPoolId.values()].map((entry) => ({ ...entry, power: strengthOf(entry.g) }));
  deduped.sort(costFirst ? curatedCostCompare : curatedDefaultCompare);
  curated.length = 0;
  curated.push(...deduped);
  // ux-v29 诊断：白名单后每条路由还剩几条、丢了哪些 id（id 来自主循环存下的那份，不再调 models()）。
  {
    const kept = new Map();
    const keptIds = new Map();
    for (const entry of curated) {
      for (const routeKey of entry.g.candidates.keys()) {
        kept.set(routeKey, (kept.get(routeKey) ?? 0) + 1);
        const ids = keptIds.get(routeKey) ?? new Set();
        for (const list of entry.g.candidates.get(routeKey) ?? []) ids.add(String(list.id).toLowerCase());
        keptIds.set(routeKey, ids);
      }
    }
    for (const [key, diag] of routeDiagnostics) {
      const rawIds = new Set(diagRawIds.get(key) ?? []);
      const dropped = [...rawIds].filter((id) => !(keptIds.get(key)?.has(id) ?? false)).slice(0, 8);
      routeDiagnostics.set(key, { ...diag, curatedModelCount: kept.get(key) ?? 0, droppedModels: dropped });
    }
  }
  return curated.map((entry) => entry.g);
}

// Re-read the exact registered instance after token acquisition. A cached
// candidate or alias can outlive its promotion or even its account.
export function stillFree(route, modelId) {
  try {
    if (entryOf(route.key)?.route !== route || isVoucherRoute(route)) return false;
    if (hiddenMatcher(route.hidden?.() ?? [])(modelId)) return false;
    const matches = [...route.models()].filter(model => model?.id === modelId);
    const now = Date.now();
    return matches.length > 0 && matches.every(model => modelPricing(model, now).free);
  } catch {
    return false;
  }
}

function freeMemoryRank(group) {
  const key = canonicalPoolModelKey(group);
  if (key === "hy4.1-flash") return 0;
  if (key === "hy4flash-free") return 1;
  if (/^hy4(?:\.\d+)?[-_.]?flash\b/i.test(key)) return 2;
  return 10;
}

/**
 * 扫描全部非代金券渠道，返回严格免费（0 倍率或有效限免窗口）的模型组。
 * 不受 CURATED_MODELS 白名单限制，优先排 hy4.1-flash / hy4flash-free。
 */
export function freeModelGroups(options = {}) {
  const groups = new Map();
  for (const route of poolRoutes()) {
    if (isVoucherRoute(route)) continue;
    let isHidden;
    try {
      isHidden = hiddenMatcher(route.hidden?.() ?? []);
    } catch {
      isHidden = () => false;
    }
    let models = [];
    let modelList = [];
    try {
      models = route.models() ?? [];
      modelList = Array.isArray(models)
        ? models
        : models != null && typeof models !== "string" && typeof models[Symbol.iterator] === "function"
          ? [...models]
          : [];
    } catch {
      models = [];
      modelList = [];
    }
    for (const model of modelList) {
      if (!model || typeof model !== "object" || typeof model.id !== "string" || model.id === "") continue;
      if (isHidden(model.id)) continue;
      const candidate = describeCandidate(route, model);
      if (!candidate.free) continue;
      const idLower = model.id.toLowerCase();
      const canon = canonicalId(model.id) || idLower;
      let group = groups.get(canon);
      if (!group) {
        group = {
          poolId: canon,
          keepPoolId: false,
          unmerged: false,
          routeKey: undefined,
          label: undefined,
          candidates: new Map(),
          names: new Map(),
          ids: new Map(),
          order: groups.size,
        };
        groups.set(canon, group);
      }
      const list = group.candidates.get(route.key) ?? [];
      list.push(candidate);
      group.candidates.set(route.key, list);
      const nameKey = normName(candidate.name);
      const seen = group.names.get(nameKey);
      group.names.set(nameKey, { name: seen && seen.name !== candidate.name ? pickName(seen.name, candidate.name) : candidate.name, count: (seen?.count ?? 0) + 1 });
      group.ids.set(candidate.id, (group.ids.get(candidate.id) ?? 0) + 1);
    }
  }
  const list = [];
  let order = 0;
  for (const raw of groups.values()) {
    const group = summarizeGroup(raw);
    if (group.free !== true) continue;
    group.poolId = canonicalId(group.poolId) || group.poolId;
    group.order = order++;
    list.push(group);
  }
  list.sort((a, b) => freeMemoryRank(a) - freeMemoryRank(b) || strengthOf(b) - strengthOf(a) || (a.order ?? 0) - (b.order ?? 0));
  return list;
}

/** 同一个模型在多个渠道的写法里挑一个当展示名：票多者胜，平票偏向带大写的写法。 */
function pickName(left, right) {
  const upperLeft = /[A-Z]/u.test(left);
  const upperRight = /[A-Z]/u.test(right);
  if (upperLeft !== upperRight) return upperRight ? right : left;
  return left.length <= right.length ? left : right;
}

function mostCommon(entries) {
  if (entries.length === 0) return undefined;
  let best;
  for (const value of entries) {
    if (!best || value.count > best.count) best = value;
  }
  return best?.name;
}

function summarizeGroup(group) {
  let contextWindow;
  let maxTokens;
  let reasoning = false;
  let input = ["text"];
  let free = false;
  let freeUntil;
  let freeFrom;
  let freeLabel;
  let rate;
  const badges = new Set();
  const levels = new Set();
  const routes = [];
  const channelLabels = [];
  for (const [routeKey, list] of group.candidates) {
    routes.push(routeKey);
    const channelLabel = list?.[0]?.routeDisplayName;
    if (channelLabel) channelLabels.push(channelLabel);
    for (const candidate of list) {
      if (candidate.contextWindow !== undefined) {
        contextWindow = contextWindow === undefined ? candidate.contextWindow : Math.max(contextWindow, candidate.contextWindow);
      }
      if (candidate.maxTokens !== undefined) {
        maxTokens = maxTokens === undefined ? candidate.maxTokens : Math.max(maxTokens, candidate.maxTokens);
      }
      if (candidate.reasoning) reasoning = true;
      if (candidate.input.includes("image")) input = ["text", "image"];
      if (candidate.free) {
        free = true;
        if (candidate.freeUntil !== undefined && (freeUntil === undefined || candidate.freeUntil > freeUntil)) {
          freeUntil = candidate.freeUntil;
          freeFrom = candidate.freeFrom;
          freeLabel = candidate.freeLabel;
        } else if (freeUntil === undefined && candidate.freeLabel) {
          freeLabel = candidate.freeLabel;
        }
      }
      if (candidate.rate !== undefined && (rate === undefined || candidate.rate < rate)) rate = candidate.rate;
      for (const badge of candidate.badges ?? []) badges.add(badge);
      if (candidate.thinkingLevelMap) {
        for (const [level, wire] of Object.entries(candidate.thinkingLevelMap)) {
          if (wire === null || wire === undefined) continue;
          levels.add(level);
        }
      }
    }
  }
  const thinkingLevelMap = {};
  for (const level of EFFORT_LEVELS) {
    if (levels.has(level)) thinkingLevelMap[level] = level;
  }
  // ux-v6 组级纠错：跨渠道 OR 聚合可能让「一条限免渠道」把整组标免费，
  // 但组倍率取的是 min —— 若纠错后仍有正倍率且没有任何生效限免窗口，撤销免费。
  if (free && rate !== undefined && rate > 0 && freeUntil === undefined) {
    free = false;
    freeFrom = undefined;
    freeLabel = undefined;
  }
  const idVotes = [...group.ids.entries()].sort((a, b) => b[1] - a[1]);
  const rawPoolId = String(group.poolId);
  const canonical = canonicalId(rawPoolId);
  const votedId = idVotes.length > 0 && idVotes[0][1] > 1 ? idVotes[0][0] : undefined;
  const poolId = group.keepPoolId
    ? rawPoolId
    : canonical !== rawPoolId.toLowerCase() || votedId === undefined ? canonical : votedId;
  return {
    poolId: String(poolId),
    name: group.label ?? mostCommon([...group.names.values()]) ?? rawPoolId,
    unmerged: group.unmerged === true,
    routeKey: group.routeKey,
    candidates: group.candidates,
    // ux-豆包：poolId 去重合并（下面 mergedByPoolId 那段）要遍历 names / ids，
    // 旧版本 summarizeGroup 没把这两张表带出来，一旦出现同 poolId 的两个分组
    // （豆包路由带过来 deepseek-v4.1-flash / glm-5.3 / qwen3.8-max 等白名单 id 就必然撞）
    // 就在 for...of 上抛 "names is not iterable"，整个 createPoolAdapter 失败 →
    // DSH 侧 no adapter registered for provider dsh_pool。原样带出即可。
    names: group.names,
    ids: group.ids,
    contextWindow,
    maxTokens,
    input,
    reasoning,
    thinkingLevelMap,
    routes,
    channelLabels: [...new Set(channelLabels)],
    order: group.order,
    free,
    freeFrom,
    freeUntil,
    freeLabel,
    rate,
    badges: [...badges],
  };
}

// ── 路由顺序 / 粘性 / 熔断 ──────────────────────────────────────────────

const credits = new Map();
const latches = new Map();
const breakers = new Map();
const BREAKER_MS = 60_000;
/**
 * 不同失败原因的冷却时长。
 * · quota     —— 额度耗尽：60 秒后重试（可能换号、可能整点恢复）；
 * · transport —— 502/超时/连接断：60 秒；
 * · auth      —— 账号被封 / 掉登录 / 上游 401·403：10 分钟。这类失败不会自己好，
 *               60 秒一撞只会让每个请求都白打一遍上游（workbuddy4 被封时就是这样）；
 *               又不能太长，否则重新登录后要干等。
 */
const BREAKER_TTL_MS = { quota: 60_000, transport: 60_000, auth: 10 * 60_000, upstream: 15_000, capacity: 20_000 };
/*
 * capacity —— 上游「并发会话占满」（CodeArts 免费档只允许 3 个会话，第 4 个请求必被
 * 400 打回，TM.00001041）。它不是额度耗尽、也不是账号坏了：被打断的会话约一分钟才
 * 释放，所以冷却要短（20 秒），且绝不该像 auth 那样锁 10 分钟。
 */

/**
 * 上游「多久之后再来」（Retry-After）的解析上限。
 *
 * 2026-11-29 实测：Qoder 的 10605 排队回包里带着
 *   {"headers":{"Retry-After":["60"]}, ..., "retryAfterSeconds":60, "waitTime":60}
 * 而本机所有 capacity 失败一律按 20 秒冷却 —— 上游明说等 60 秒，本机 20 秒就去撞，
 * 622 次 attempt 里 621 次就是这么白撞的（每次还先白等约 0.46 秒才切下一路由）。
 *
 * 上限 15 分钟：上游偶尔给个 3600 也不能把一条路由锁一小时，那会静默掉光可用额。
 */
const RETRY_AFTER_MAX_MS = 15 * 60_000;
/** 下限 1 秒：Retry-After: 0 与「没给」不是一回事，给 0 只会让本机立刻回撞。 */
const RETRY_AFTER_MIN_MS = 1_000;

/**
 * 解析上游排期（Retry-After）：接受秒数字符串（"60"）、number（按秒）、HTTP-date 字符串。
 * 认不出 / 空 / 非正数一律返回 0 —— 0 表示「上游没有给排期」，调用方沿用该失败种类的默认冷却。
 * 纯函数，不读全局状态。
 */
export function parseRetryAfterMs(value, now = Date.now()) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(value * 1000)));
  }
  if (typeof value !== "string") return 0;
  const raw = value.trim();
  if (raw === "") return 0;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (!Number.isFinite(sec) || sec <= 0) return 0;
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(sec * 1000)));
  }
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return 0;
  const delta = at - now;
  if (delta <= 0) return 0;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(delta)));
}

/** 三个字段写法：retryAfterSeconds / Retry-After / waitTime。反斜杠一律先剥掉（SSE 信封是双重编码的）。 */
const RETRY_AFTER_FIELDS = [
  /retry[-_ ]?after[-_ ]?seconds["']?\s*[:=]\s*\[?\s*["']?\s*(\d+(?:\.\d+)?)/i,
  /retry[-_ ]?after["']?\s*[:=]\s*\[?\s*["']?\s*(\d+(?:\.\d+)?)/i,
  /wait[-_ ]?time["']?\s*[:=]\s*\[?\s*["']?\s*(\d+(?:\.\d+)?)/i,
];

/**
 * 从任意错误正文里捞排期，返回毫秒（0 = 没找到）。
 *
 * 为什么要在正文里捞而不是只读响应头：渠道 shim 把上游错误重新包成
 * {"error":{"message":...}} 之后，上游那个 Retry-After 头早就丢了；
 * 而 Qoder 的排期本来就藏在 SSE 信封的 body 里（不是 HTTP 头）。
 */
export function retryAfterFromText(text) {
  if (typeof text !== "string" || text === "") return 0;
  const flat = text.replace(/\\+/g, "");
  for (const re of RETRY_AFTER_FIELDS) {
    const hit = re.exec(flat);
    if (hit === null) continue;
    const ms = parseRetryAfterMs(hit[1]);
    if (ms > 0) return ms;
  }
  return 0;
}

/** 单条熔断记录的有效 TTL：有上游排期就用它，否则用该失败种类的默认值。 */
function breakerTtlOf(hit) {
  const custom = Number(hit === null || hit === undefined ? NaN : hit.ttlMs);
  if (Number.isFinite(custom) && custom > 0) return custom;
  return BREAKER_TTL_MS[hit.kind] ?? BREAKER_MS;
}
/**
 * 记住某条路由刚刚报过的失败，冷却期内不再优先尝试。
 * capacity 单独成一档：它既不能按 60 秒（那会把唯一能用的免费路由锁死），
 * 也不能并进 auth。
 */
/**
 * ux-v60：第三参 retryAfterMs —— 上游明说了「等 N 秒再来」就按 N 秒冷却。
 * 没给（0/undefined）时完全退回旧的按种类 TTL，行为与 ux-v59 一致。
 * 只往上抬、不往下压：上游给 1 秒也至少等该种类的默认值（capacity 20s），
 * 因为「上游说可以了」不等于「本机该立刻再撞一次」。
 */
const consecutiveCapacityFails = new Map();
const routeGenerations = new Map();
const rateStreaks = new Map();
const modelDenials = new Map();
// 近期健康度与响应头耗时（EWMA）：routeKey -> { ewmaHeaderMs, samples, outcomes: number[] }
const routePerf = new Map();
const ROUTE_PERF_WINDOW = 16;
const ROUTE_PERF_MIN_SAMPLES = 3;
const ROUTE_PERF_HYSTERESIS = 500;
const ROUTE_PERF_FAIL_PENALTY_MS = 5000;

function recordRouteOutcome(routeKey, ok) {
  if (typeof routeKey !== "string" || routeKey === "") return;
  const prev = routePerf.get(routeKey);
  const outcomes = prev ? prev.outcomes.slice(-(ROUTE_PERF_WINDOW - 1)) : [];
  outcomes.push(ok ? 1 : 0);
  if (prev) {
    prev.outcomes = outcomes;
  } else {
    routePerf.set(routeKey, { ewmaHeaderMs: 0, samples: 0, outcomes });
  }
}

function clearRouteNegativeOutcomes(routeKey) {
  if (typeof routeKey !== "string" || routeKey === "") {
    for (const perf of routePerf.values()) {
      perf.outcomes = perf.outcomes.filter((x) => x === 1);
    }
    return;
  }
  const perf = routePerf.get(routeKey);
  if (perf) perf.outcomes = perf.outcomes.filter((x) => x === 1);
}

/** 路由成功吐出响应头时调用：清除熔断并记录 EWMA 响应头耗时与成功样本。 */
export function noteRouteServed(routeKey, headerMs) {
  noteRouteSuccess(routeKey);
  if (typeof routeKey !== "string" || routeKey === "") return;
  const prev = routePerf.get(routeKey);
  const outcomes = prev ? prev.outcomes.slice(-(ROUTE_PERF_WINDOW - 1)) : [];
  outcomes.push(1);
  if (Number.isFinite(headerMs) && headerMs >= 0) {
    const rounded = Math.round(headerMs);
    const ewmaHeaderMs = prev && prev.samples > 0
      ? Math.round(prev.ewmaHeaderMs * 0.7 + rounded * 0.3)
      : rounded;
    routePerf.set(routeKey, {
      ewmaHeaderMs,
      samples: (prev?.samples ?? 0) + 1,
      outcomes,
    });
  } else if (prev) {
    prev.outcomes = outcomes;
  } else {
    routePerf.set(routeKey, { ewmaHeaderMs: 0, samples: 0, outcomes });
  }
}

/** 读取某条路由近期的健康度与响应头耗时快照；没有足够成功耗时样本时返回 undefined。 */
export function routePerfSnapshot(routeKey) {
  const cur = routePerf.get(routeKey);
  if (!cur || !(cur.samples > 0)) return undefined;
  const okCount = cur.outcomes.reduce((a, b) => a + b, 0);
  const successRate = cur.outcomes.length > 0
    ? Math.round((okCount / cur.outcomes.length) * 1000) / 10
    : 100;
  return { avgHeaderMs: cur.ewmaHeaderMs, samples: cur.samples, successRate };
}

// 权限与上游模型 ID 绑定。合并、拆分两种展示方式共用，不影响该渠道其余模型。
export function noteModelAccessDenied(routeKey, modelId) {
  if (!modelId) return;
  const denied = modelDenials.get(routeKey) ?? new Map();
  denied.set(modelId, Date.now() + BREAKER_TTL_MS.auth);
  modelDenials.set(routeKey, denied);
}

function deniedMs(routeKey, modelId, now) {
  const denied = modelDenials.get(routeKey);
  if (!denied?.has(modelId)) return 0;
  const left = denied.get(modelId) - now;
  if (left > 0) return left;
  denied.delete(modelId);
  if (!denied.size) modelDenials.delete(routeKey);
  return 0;
}

export function modelAccessDenials(group, now = Date.now()) {
  const blocked = [];
  if (group && modelDenials.size) {
    for (const [key, list] of group.candidates) {
      const leftMs = deniedMs(key, list[0]?.id, now);
      if (leftMs > 0) blocked.push({ key, leftMs });
    }
  }
  return blocked;
}

/**
 * 内容拒答（content_filter）按「路由 + 上游模型 ID」连续计数。
 *
 * 拒答针对的是这次的内容，不代表账号或整条路由有问题，所以不进 breakers。
 * 但同一段对话的下一次请求多半还会被拒：回放 12-04 → 12-22 的路由日志，CodeArts
 * 拒答 1466 次，上一次拒答后下一次仍被拒的比例是 89%。连续 2 次后暂停 3 分钟，
 * 到期再被拒暂停 5 分钟，可避开其中 1307 次；代价是 2298 次成功里有 185 次改走别的路由。
 *
 * 暂停只是让位，不是禁用：该路由排到全部候选之后（见 orderModelGroup）。只有它一条路，
 * 或前面的都失败时照常尝试，不会因为暂停而无路可走。
 */
const REFUSAL_LIMIT = 2;
const REFUSAL_PAUSE_MS = [3 * 60_000, 5 * 60_000];
/** 超过这么久没有再被拒，下一次按首次计。 */
const REFUSAL_STALE_MS = 10 * 60_000;
const modelRefusals = new Map(); // routeKey -> Map(modelId -> { count, at, until })

/** 记一次内容拒答，返回本次触发的暂停毫秒数（0 = 还没到阈值）。 */
export function noteContentRefusal(routeKey, modelId) {
  if (!modelId) return 0;
  const now = Date.now();
  const models = modelRefusals.get(routeKey) ?? new Map();
  const previous = models.get(modelId);
  // 暂停期内的拒答来自并发中的旧请求或最后探测，不叠加也不续期。
  if (previous && previous.until > now) return 0;
  const stale = !previous || now - Math.max(previous.at, previous.until) > REFUSAL_STALE_MS;
  const count = stale ? 1 : previous.count + 1;
  const pauseMs = count < REFUSAL_LIMIT ? 0
    : REFUSAL_PAUSE_MS[Math.min(count - REFUSAL_LIMIT, REFUSAL_PAUSE_MS.length - 1)];
  models.set(modelId, { count, at: now, until: pauseMs ? now + pauseMs : 0 });
  modelRefusals.set(routeKey, models);
  return pauseMs;
}

/** 该模型在这条路由上正常出流：清掉计数和暂停，不影响同路由的其他模型。 */
export function clearContentRefusal(routeKey, modelId) {
  const models = modelRefusals.get(routeKey);
  if (!models?.delete(modelId)) return;
  if (!models.size) modelRefusals.delete(routeKey);
}

/** 剩余暂停毫秒数，0 表示没有暂停。 */
export function contentRefusalMs(routeKey, modelId, now = Date.now()) {
  return Math.max(0, (modelRefusals.get(routeKey)?.get(modelId)?.until ?? 0) - now);
}

function pausedRefusals(group, now) {
  const paused = [];
  if (!modelRefusals.size) return paused;
  for (const [key, list] of group.candidates) {
    const leftMs = contentRefusalMs(key, list[0]?.id, now);
    if (leftMs > 0) paused.push({ key, leftMs });
  }
  return paused;
}

// ── 账号级暂停的跨重载持久化 ────────────────────────────────────────────
/**
 * 200109 这类「账号被临时限制」不能只记在内存里：breakers 是内存表，
 * registerPoolRoute 会清掉旧标记，热重载/重启后的第一笔普通请求就会再去探测上游，
 * 在受限期内再撞一次 200109（12-23 10:28、11:53 两次都紧跟在重新加载之后）。
 *
 * 这里把 account-restricted 写进 $DSH_HOME/.pool-account-holds.json，只对显式声明
 * `persistAccountRestriction: true` 的路由生效（目前只有小浣熊）。其它渠道/测试假路由的
 * 内存熔断语义不变。文件里只有路由 key、时间戳和时长，没有任何凭据或响应内容。
 * 手动「解除冷却」会在 dismissed 里记下解除时间并删掉 hold，之后重载不会拿旧日志把
 * 已解除的暂停复活；状态文件缺失时，才回退到 .pool-route.log 找最近一条 200109 记录重建。
 */
const ACCOUNT_HOLD_FILE = ".pool-account-holds.json";
const ACCOUNT_HOLD_TTL_MS = 3 * 3600_000;
const ACCOUNT_HOLD_LOG_TAIL_BYTES = 2 * 1024 * 1024;

function accountHoldPath() {
  return join(dshHomeDir(), ACCOUNT_HOLD_FILE);
}

function readAccountHolds() {
  try {
    const doc = JSON.parse(readFileSync(accountHoldPath(), "utf8"));
    if (doc && typeof doc === "object" && !Array.isArray(doc)) {
      return {
        holds: doc.holds && typeof doc.holds === "object" && !Array.isArray(doc.holds) ? doc.holds : {},
        dismissed: doc.dismissed && typeof doc.dismissed === "object" && !Array.isArray(doc.dismissed) ? doc.dismissed : {},
      };
    }
  } catch {
    /* 还没有状态文件或内容损坏：当作没有持久记录，由调用方按日志兜底 */
  }
  return { holds: {}, dismissed: {} };
}

function writeAccountHolds(doc) {
  try {
    const file = accountHoldPath();
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, holds: doc.holds ?? {}, dismissed: doc.dismissed ?? {} }, null, 2) + "\n", "utf8");
    renameSync(tmp, file);
  } catch {
    /* 写不了状态文件只影响跨重载恢复，不能影响熔断本身 */
  }
}

/** 把当前内存里的 account-restricted 记录落盘（由 noteRouteFailure 在记下暂停后调用）。 */
function persistAccountHold(routeKey) {
  const hit = breakers.get(routeKey);
  if (hit?.reason !== "account-restricted") return;
  const doc = readAccountHolds();
  doc.holds[routeKey] = { reason: "account-restricted", at: hit.at, ttlMs: breakerTtlOf(hit) };
  delete doc.dismissed[routeKey];
  writeAccountHolds(doc);
}

// 跨轮转读尾部。两份文件共享字节预算，当前日志为空或在改名间隙也能从 .1 恢复。
// 从偏移前一字节开始读，避免恰好落在行首时丢掉第一条完整事件。
function* recentLogLines(budget) {
  let path;
  try { path = logPath(); } catch { return; }
  for (const file of [path, path + ".1"]) {
    if (budget <= 0) break;
    let fd;
    let text;
    try {
      const size = statSync(file).size;
      if (!size) continue;
      const offset = Math.max(0, size - budget - 1);
      const buf = Buffer.allocUnsafe(size - offset);
      fd = openSync(file, "r");
      const n = readSync(fd, buf, 0, buf.length, offset);
      budget -= n;
      const start = offset ? buf.subarray(0, n).indexOf(10) + 1 : 0;
      if (offset && (!start || start > n)) continue;
      text = buf.toString("utf8", start, n);
    } catch {
      continue;
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
    }
    yield* text.split("\n");
  }
}

function recentRestrictionFromLog(routeKey, now) {
  const routeNeedle = JSON.stringify(routeKey);
  let latest = null;
  for (const line of recentLogLines(ACCOUNT_HOLD_LOG_TAIL_BYTES)) {
    if (!line || !line.includes(routeNeedle)) continue;
    if (!line.includes('"ev":"route-fail"') && !line.includes('"ev":"stream-quota"')) continue;
    try {
      const doc = JSON.parse(line);
      if (doc?.route !== routeKey) continue;
      if (doc.ev !== "route-fail" && doc.ev !== "stream-quota") continue;
      const restricted = doc.scope === "account-restricted" || (typeof doc.error === "string" && doc.error.includes("200109"));
      if (!restricted) continue;
      const t = Date.parse(doc.at);
      if (Number.isFinite(t) && t <= now && (latest === null || t > latest)) latest = t;
    } catch {
      /* 忽略坏行 */
    }
  }
  return latest;
}

/**
 * registerPoolRoute 清空内存熔断后调用：先看状态文件里的 hold 是否仍在时长内，
 * 没有可用记录时再看日志里最近一次 200109（且晚于手动解除时间、距今不足 3 小时）。
 * 恢复成功后写一条 account-hold-restore 事件，便于在 .pool-route.log 核对。
 */
function restoreAccountHold(route) {
  if (route?.persistAccountRestriction !== true) return false;
  const now = Date.now();
  const doc = readAccountHolds();
  const saved = doc.holds[route.key];
  let restored = null;
  let source = "";
  if (saved && typeof saved === "object" && Number.isFinite(saved.at) && saved.at <= now) {
    const ttlMs = Number.isFinite(saved.ttlMs) && saved.ttlMs > 0 ? saved.ttlMs : ACCOUNT_HOLD_TTL_MS;
    if (now - saved.at < ttlMs) {
      restored = { at: saved.at, ttlMs };
      source = "state";
    } else {
      delete doc.holds[route.key];
      writeAccountHolds(doc);
    }
  }
  if (restored === null) {
    const logAt = recentRestrictionFromLog(route.key, now);
    const dismissedAt = Number(doc.dismissed?.[route.key]) || 0;
    if (logAt !== null && logAt > dismissedAt && now - logAt < ACCOUNT_HOLD_TTL_MS) {
      restored = { at: logAt, ttlMs: ACCOUNT_HOLD_TTL_MS };
      source = "log";
      doc.holds[route.key] = { reason: "account-restricted", at: logAt, ttlMs: ACCOUNT_HOLD_TTL_MS };
      delete doc.dismissed[route.key];
      writeAccountHolds(doc);
    }
  }
  if (restored === null) return false;
  breakers.set(route.key, { kind: "quota", reason: "account-restricted", at: restored.at, ttlMs: restored.ttlMs });
  rateStreaks.set(route.key, { until: restored.at + restored.ttlMs, count: 1 });
  try {
    logPoolEvent({ ev: "account-hold-restore", route: route.key, source, leftMs: restored.at + restored.ttlMs - now });
  } catch {
    /* 诊断日志失败不影响恢复 */
  }
  return true;
}

/** 限制已自然到期且对话真的成功了：顺手清掉磁盘上那条过期记录。 */
function forgetExpiredAccountHold(routeKey) {
  const now = Date.now();
  const doc = readAccountHolds();
  const saved = doc.holds[routeKey];
  if (!saved || typeof saved !== "object") return;
  const ttlMs = Number.isFinite(saved.ttlMs) && saved.ttlMs > 0 ? saved.ttlMs : ACCOUNT_HOLD_TTL_MS;
  if (Number.isFinite(saved.at) && now - saved.at < ttlMs) return;
  delete doc.holds[routeKey];
  writeAccountHolds(doc);
}

// 区分短时频控与上游明确的账户限制。两种状态对旧客户端都保持 quota 语义。
function noteLimit(routeKey, reason, asked, now) {
  const active = breakers.get(routeKey);
  const previous = rateStreaks.get(routeKey);
  const pending = active?.reason && now - active.at < breakerTtlOf(active);
  if (pending && active.reason === "account-restricted") return;
  const restricted = reason === "account-restricted";
  const streak = !previous || now - previous.until > 10 * 60_000 ? 1
    : pending ? previous.count : Math.min(5, previous.count + 1);
  // 上游只说明数小时后解限。这里是本地暂停时间，不代表届时一定恢复。
  const backoff = restricted ? 3 * 3600_000 : Math.min(RETRY_AFTER_MAX_MS, BREAKER_TTL_MS.quota * 2 ** (streak - 1));
  const retry = Number.isFinite(asked) && asked > 0 ? Math.min(RETRY_AFTER_MAX_MS, Math.round(asked)) : 0;
  // 同一批并发失败不叠加次数，也不因晚返回的短排期缩短等待。
  if (pending && !restricted && now + retry <= active.at + breakerTtlOf(active)) return;
  const ttlMs = Math.max(backoff, retry);
  rateStreaks.set(routeKey, { until: now + ttlMs, count: streak });
  consecutiveCapacityFails.delete(routeKey);
  breakers.set(routeKey, { kind: "quota", reason, at: now, ttlMs });
}

export function routeLimitActive(routeKey, now = Date.now()) {
  const hit = breakers.get(routeKey);
  return !!hit?.reason && now - hit.at < breakerTtlOf(hit);
}

/**
 * 账号级受限还剩多少毫秒；其它冷却/限流返回 0。
 * 给渠道层在受限期间跳过余额、账单、签到等辅助请求用（这些请求不进开窗闸门，
 * 但同样会到达上游、同样有账号标识）。
 */
export function accountRestrictedLeftMs(routeKey, now = Date.now()) {
  const hit = breakers.get(routeKey);
  if (hit?.reason !== "account-restricted") return 0;
  const left = breakerTtlOf(hit) - (now - hit.at);
  return left > 0 ? left : 0;
}

export function noteRouteFailure(routeKey, kind, retryAfterMs = 0) {
  recordRouteOutcome(routeKey, false);
  if (kind === "rate-limit" || kind === "account-restricted") {
    noteLimit(routeKey, kind, Number(retryAfterMs), Date.now());
    if (kind === "account-restricted" && entryOf(routeKey)?.route.persistAccountRestriction === true) {
      persistAccountHold(routeKey);
    }
    return;
  }
  if (routeLimitActive(routeKey)) return;
  const normalized = kind === "quota"
    ? "quota"
    : kind === "auth"
      ? "auth"
      : kind === "upstream"
        ? "upstream"
        : kind === "capacity"
          ? "capacity"
          : "transport";
  const base = BREAKER_TTL_MS[normalized] ?? BREAKER_MS;
  const asked = Number(retryAfterMs);
  const now = Date.now();
  let ttlMs = 0;
  if (normalized === "capacity") {
    const prev = consecutiveCapacityFails.get(routeKey);
    const baseStale = Math.max(2 * base, 10 * 60_000);
    const stale = prev !== undefined && now - prev.at > Math.max(baseStale, 2 * (prev.ttlMs ?? base));
    const streak = (prev === undefined || stale ? 0 : prev.streak) + 1;
    const hasAsked = Number.isFinite(asked) && asked > 0;
    if (streak > 1 || hasAsked) {
      const rawTtl = hasAsked ? Math.max(base, Math.round(asked)) : base;
      const mult = streak <= 1 ? 1 : streak === 2 ? 3 : 10;
      ttlMs = Math.min(RETRY_AFTER_MAX_MS, rawTtl * mult);
    }
    consecutiveCapacityFails.set(routeKey, { streak, at: now, ttlMs: ttlMs > 0 ? ttlMs : base });
  } else {
    consecutiveCapacityFails.delete(routeKey);
    ttlMs = Number.isFinite(asked) && asked > 0
      ? Math.min(RETRY_AFTER_MAX_MS, Math.max(base, Math.round(asked)))
      : 0;
  }
  breakers.set(routeKey, ttlMs > 0 ? { kind: normalized, at: now, ttlMs } : { kind: normalized, at: now });
}

/** 路由成功后清掉熔断标记（成功即自愈）。 */
export function noteRouteSuccess(routeKey) {
  if (routeLimitActive(routeKey)) return;
  rateStreaks.delete(routeKey);
  breakers.delete(routeKey);
  consecutiveCapacityFails.delete(routeKey);
  // 账号已能正常对话：若磁盘上还留着已过期的受限记录，顺手清掉（未到期的不动）。
  if (entryOf(routeKey)?.route.persistAccountRestriction === true) forgetExpiredAccountHold(routeKey);
}

/**
 * 状态快照：和 breakerReport 用同一套 TTL 口径，顺手把已经过期的条目删掉。
 * 之前直接摊 breakers.entries()，一条路由熔断后若没被再次探测（当前模型不在它的候选里），
 * 20 秒的 capacity 冷却也能在面板上挂几个小时，看起来像永远熔断。
 */
export function breakerSnapshot(now = Date.now()) {
  const out = [];
  for (const [routeKey, hit] of breakers) {
    const ttl = breakerTtlOf(hit);
    if (now - hit.at >= ttl) {
      breakers.delete(routeKey);
      continue;
    }
    out.push({ key: routeKey, kind: hit.kind, at: hit.at, leftMs: ttl - (now - hit.at),
      ...(hit.reason ? { reason: hit.reason } : {}) });
  }
  return out.sort((a, b) => a.leftMs - b.leftMs);
}

/** 当前处于冷却中的路由（给状态接口 / 报错文案用，只读快照）。 */
export function breakerReport() {
  return breakerSnapshot().map(({ key, kind, leftMs, reason }) => ({
    route: key, kind, leftMs, ...(reason ? { reason } : {}),
  }));
}

/**
 * 手动清冷却：重新登录 / 换号之后不必干等冷却走完。
 * 传 routeKey 清那一条；不传（或空串）清全部。返回清掉的条数。
 */
export function clearBreakers(routeKey, { authOnly = false } = {}) {
  // 同一账号后台续期只能说明凭据变了，不能取消上游限流或该账号的模型权限限制。
  if (authOnly) return breakers.get(routeKey)?.kind === "auth" && breakers.delete(routeKey) ? 1 : 0;
  if (typeof routeKey !== "string" || routeKey === "") {
    const paused = [...modelRefusals.keys()].filter(hasPausedModel);
    const count = new Set([...breakers.keys(), ...modelDenials.keys(), ...paused]).size;
    breakers.clear();
    consecutiveCapacityFails.clear();
    rateStreaks.clear();
    modelDenials.clear();
    modelRefusals.clear();
    clearRouteNegativeOutcomes();
    // 手动「全部解除」也要作废磁盘上的账号级暂停，并记下解除时间，防止重载时被旧日志复活。
    const doc = readAccountHolds();
    const heldKeys = Object.keys(doc.holds);
    if (heldKeys.length > 0) {
      const at = Date.now();
      for (const key of heldKeys) {
        doc.dismissed[key] = at;
        delete doc.holds[key];
      }
      writeAccountHolds(doc);
    }
    return count;
  }
  const hit = breakers.get(routeKey);
  consecutiveCapacityFails.delete(routeKey);
  rateStreaks.delete(routeKey);
  const paused = hasPausedModel(routeKey);
  modelRefusals.delete(routeKey);
  const removedModels = modelDenials.delete(routeKey);
  const removedBreaker = breakers.delete(routeKey);
  clearRouteNegativeOutcomes(routeKey);
  // 手动解除某条路由：磁盘上若还有它的账号级暂停，一并作废并留下解除时间。
  const doc = readAccountHolds();
  const persisted = Object.prototype.hasOwnProperty.call(doc.holds, routeKey);
  const wasPersistedRestriction = removedBreaker && hit?.reason === "account-restricted" && entryOf(routeKey)?.route.persistAccountRestriction === true;
  if (persisted || wasPersistedRestriction) {
    doc.dismissed[routeKey] = Date.now();
    delete doc.holds[routeKey];
    writeAccountHolds(doc);
  }
  return removedBreaker || removedModels || paused ? 1 : 0;
}

// 只有一次拒答、还没暂停的不算冷却，清掉它不计入「清了几条」。
function hasPausedModel(routeKey) {
  const now = Date.now();
  return [...(modelRefusals.get(routeKey)?.values() ?? [])].some((item) => item.until > now);
}

function breakerActive(routeKey, now) {
  const hit = breakers.get(routeKey);
  if (!hit) return false;
  if (now - hit.at >= breakerTtlOf(hit)) {
    breakers.delete(routeKey);
    return false;
  }
  return true;
}

/**
 * 当日桶判据：expiring 只有在「今天（Asia/Shanghai）结束前就过期」时才算当日将作废余额。
 * 否则它只是套餐期末到期量（CodeArts 的 periodEnd 是 12-03），拿它抢队首会让
 * 真正更早到期的路由（trae/trae2，11-30）永远烧不到。
 */
export function expiringToday(credit, now) {
  if (!credit || typeof credit !== "object") return false;
  const amount = credit.expiring;
  const at = credit.expiringAtMs;
  if (typeof amount !== "number" || !(amount > 0)) return false;
  if (typeof at !== "number" || !Number.isFinite(at)) return false;
  const sh = new Date(now + 8 * 3600_000);
  const dayEnd = Date.UTC(sh.getUTCFullYear(), sh.getUTCMonth(), sh.getUTCDate()) + 16 * 3600_000;
  if (at <= now) return false;
  return at <= dayEnd;
}

/** 任务粘性：让 poolId 下次优先走 routeKey。 */
export function setLatch(poolId, routeKey) {
  if (!poolId || !routeKey) return;
  latches.set(String(poolId), String(routeKey));
}

export function latchOf(poolId) {
  return latches.get(String(poolId));
}

/**
 * 某路由额度耗尽/熔断后，清掉所有指向它的任务粘性。
 * 下一次请求会自然按「最早过期优先」走到下一条路由，不会中断当前这一轮思考。
 */
export function releaseLatchesForRoute(routeKey) {
  let removed = 0;
  for (const [poolId, key] of latches) {
    if (key === routeKey) {
      latches.delete(poolId);
      removed += 1;
    }
  }
  return removed;
}

function isVoucherRoute(route) {
  return route.kind === "bailian" || route.voucher === true;
}

function routeRank(entry, now) {
  const credit = credits.get(entry.route.key);
  const expiry = credit?.expiryMs;
  return [
    expiry > now ? expiry : Number.MAX_SAFE_INTEGER,
    Number.isFinite(entry.route.priority) ? entry.route.priority : 0,
    entry.index,
  ];
}

function compareRank(a, b, now) {
  const ra = routeRank(a, now);
  const rb = routeRank(b, now);
  for (let i = 0; i < ra.length; i += 1) {
    if (ra[i] !== rb[i]) return ra[i] - rb[i];
  }
  return 0;
}

function perfPenaltyOf(routeKey) {
  const p = routePerf.get(routeKey);
  if (!p || p.samples < ROUTE_PERF_MIN_SAMPLES || p.outcomes.length < ROUTE_PERF_MIN_SAMPLES) return undefined;
  const ok = p.outcomes.reduce((acc, v) => acc + v, 0);
  return (1 - ok / p.outcomes.length) * ROUTE_PERF_FAIL_PENALTY_MS + p.ewmaHeaderMs;
}

/**
 * 跨渠道同档（到期时间与 priority 相同、kind 不同）健康度与响应头耗时择优。
 * 必须按 (tier -> kind 组) 整体重排，避免把 kind 条件混进 pairwise compareRank 破坏传递性：
 * 同一 kind 的多槽位始终保持注册序，交由 applyCreditBalance 的 300 分滞回控制。
 */
function applyCrossKindPerfOrder(items, now) {
  if (items.length < 2 || routePerf.size < 2) return items;
  const out = items.slice();
  const tiers = new Map();
  for (let i = 0; i < out.length; i += 1) {
    const r = routeRank(out[i], now);
    const tierKey = r[0] + "|" + r[1];
    const list = tiers.get(tierKey);
    if (list) list.push(i);
    else tiers.set(tierKey, [i]);
  }
  for (const positions of tiers.values()) {
    if (positions.length < 2) continue;
    const byKind = new Map();
    const kindOrder = [];
    for (const pos of positions) {
      const item = out[pos];
      const kind = typeof item.route.kind === "string" ? item.route.kind : "";
      let group = byKind.get(kind);
      if (!group) {
        group = [];
        byKind.set(kind, group);
        kindOrder.push({ kind, items: group, order: kindOrder.length });
      }
      group.push(item);
    }
    if (kindOrder.length < 2) continue;
    const scored = [];
    const unscored = [];
    for (const entry of kindOrder) {
      const penalty = perfPenaltyOf(entry.items[0].routeKey);
      if (penalty === undefined) unscored.push(entry);
      else scored.push({ ...entry, penalty });
    }
    if (scored.length < 2) continue;
    let minPen = Infinity;
    let maxPen = -Infinity;
    for (const s of scored) {
      if (s.penalty < minPen) minPen = s.penalty;
      if (s.penalty > maxPen) maxPen = s.penalty;
    }
    if (maxPen - minPen < ROUTE_PERF_HYSTERESIS) continue;
    scored.sort((a, b) => a.penalty - b.penalty || a.order - b.order);
    const reordered = [];
    let si = 0;
    let ui = 0;
    for (const entry of kindOrder) {
      const next = perfPenaltyOf(entry.items[0].routeKey) === undefined ? unscored[ui++] : scored[si++];
      for (const item of next.items) reordered.push(item);
    }
    for (let i = 0; i < positions.length; i += 1) out[positions[i]] = reordered[i];
  }
  return out;
}

/**
 * a 是否在「到期时间 → priority」这两级上严格排在 b 前面（ux-v36）。
 * 第三级注册序不参与判定：两条路由只在注册序上不同，才算「同一档」，
 * 粘性才允许在它们之间换先后。
 */
function ranksBefore(a, b, now) {
  const ra = routeRank(a, now);
  const rb = routeRank(b, now);
  return ra[0] < rb[0] || (ra[0] === rb[0] && ra[1] < rb[1]);
}

// ── 同档同类路由的积分均衡（ux-v47）──────────────────────────────────────

/**
 * 用户规则：正常按「最早过期优先」调用时，两条同类路由（如 trae / trae2）若到期时间
 * 相同，就一直烧其中一条；直到另一条比它多出 300 分以上才换过去，换过去后同样烧到
 * 反过来比另一条少 300 分以上再换回来。300 分是滞回带，避免每消耗一点就来回切。
 *
 * 「同档同类」判据 = 同 kind + 同 expiryMs + 同 priority。只有同一渠道的多槽
 * （trae/trae2、workbuddy1..3、qoder1/qoder2）才互相均衡；不同渠道就算到期时间
 * 撞在一起也不混着算。
 */
const CREDIT_BALANCE_GAP = 300;
const balanceCurrent = new Map(); // tierKey -> 当前正在烧的 routeKey

function balanceTierKeyOf(route, credit, now) {
  const expiry = credit?.expiryMs;
  const expiryKey = expiry > now ? String(expiry) : "none";
  const priority = Number.isFinite(route.priority) ? route.priority : 0;
  const kind = typeof route.kind === "string" ? route.kind : "";
  return kind + "|" + expiryKey + "|" + priority;
}

/** 各档当前正在烧的路由（状态接口 / 排查用，只读快照）。 */
export function creditBalanceReport(now = Date.now()) {
  // ux-v49：report 只呈现「当前可均衡的档」——单路由档（该 tier 在注册表只剩 0 或 1 条）没有
  // 均衡意义，留着会让人误以为在均衡（codearts 当日桶曾偶现就是历史 balanceCurrent 残留）；
  // 同时过滤 balanceCurrent 指向已下线路由的孤儿指针（配置重载而非 unregister 时清理走不到）。
  // 只过滤呈现，不删 balanceCurrent 记忆：路由回来还能继续用，unregister 的清记忆路径不变。
  const counts = new Map();
  for (const entry of registry) {
    const key = balanceTierKeyOf(entry.route, credits.get(entry.route.key), now);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out = [];
  for (const [tier, routeKey] of balanceCurrent) {
    if ((counts.get(tier) ?? 0) < 2) continue;
    if (!registry.some((entry) => entry.route.key === routeKey)) continue;
    const remaining = credits.get(routeKey)?.remaining;
    out.push({
      tier,
      routeKey,
      remaining: typeof remaining === "number" && Number.isFinite(remaining) ? remaining : undefined,
    });
  }
  return out;
}

/**
 * 按 300 分滞回对「同档同类」的路由重排，返回新数组与本池的均衡锚点。
 * 锚点 = 该档当前该烧的那条：latch 不得越过锚点，否则粘性会把刚切过去的路由又压回
 * 身后 —— 每轮都「切一次、被 latch 拉回」，差值永远落在 300 以内，均衡等于不生效。
 */
function applyCreditBalance(items, { mutate = true, seed, now }) {
  const anchors = new Set();
  // ux-v48：tier -> 该档当前首选。粘性要知道「本档已经被均衡换给别人了」，
  // 否则 latch 会在同档非锚点路由处提前 break，插到锚点前面，把刚换过去的路由又顶回身后。
  const tiers = new Map();
  if (items.length < 2) return { ordered: items, anchors, tiers };
  const buckets = new Map();
  for (let at = 0; at < items.length; at += 1) {
    const item = items[at];
    const key = balanceTierKeyOf(item.route, credits.get(item.routeKey), now);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(at);
    else buckets.set(key, [at]);
  }
  const out = items.slice();
  for (const [tierKey, slots] of buckets) {
    if (slots.length < 2) continue;
    const block = slots.map((at) => items[at]);
    // 余额还有没拉到的（signed-out / 刚注册）就不猜，保持原序。
    const allMeasured = block.every((item) => {
      const remaining = credits.get(item.routeKey)?.remaining;
      return typeof remaining === "number" && Number.isFinite(remaining);
    });
    if (!allMeasured) continue;
    // 预览也模拟本轮粘性播种，但不写入跨请求的均衡记忆。
    let current = balanceCurrent.get(tierKey) ?? seed;
    if (current === undefined || !block.some((item) => item.routeKey === current)) {
      current = block[0].routeKey;
    }
    let top = block[0];
    for (const item of block) {
      if (credits.get(item.routeKey).remaining > credits.get(top.routeKey).remaining) top = item;
    }
    const gap = credits.get(top.routeKey).remaining - credits.get(current).remaining;
    if (top.routeKey !== current && gap > CREDIT_BALANCE_GAP) {
      current = top.routeKey;
    }
    // ux-v48：没换手的档也要记下来，否则 creditBalanceReport / 面板只看得见换过手的档，
    // 会误以为没换手的档不在均衡。写回是幂等的（同键同值）。
    if (mutate) balanceCurrent.set(tierKey, current);
    anchors.add(current);
    tiers.set(tierKey, current);
    const chosen = block.find((item) => item.routeKey === current) ?? block[0];
    const rest = block.filter((item) => item !== chosen);
    const reordered = [chosen, ...rest];
    for (let i = 0; i < slots.length; i += 1) out[slots[i]] = reordered[i];
  }
  return { ordered: out, anchors, tiers };
}

// 缺少计量能力的路由仍正常参与。只有明确不可用或读数失效时才降级。
function creditFallbackReason(credit) {
  if (credit?.stale) return "stale";
  if (credit?.creditsUnknown) return "unknown";
  if (credit?.error) return "error";
  if (credit?.signedOut) return "offline";
  if (!credit?.syntheticBalance && Number.isFinite(credit?.remaining) && credit.remaining <= 0) return "empty";
  return undefined;
}

// 先分出备选，再执行均衡、粘性和手动优先。保留备选以便免费模型或余额恢复时仍能调用。
function rankedRoutes(items, voucherFirst, now, { includeCooling = false } = {}) {
  const ready = [];
  const fallback = [];
  const normal = applyCrossKindPerfOrder(
    items.filter((item) => !isVoucherRoute(item.route)).sort((a, b) => compareRank(a, b, now)),
    now,
  );
  const vouchers = applyCrossKindPerfOrder(
    items.filter((item) => isVoucherRoute(item.route)).sort((a, b) => compareRank(a, b, now)),
    now,
  );
  for (const item of (voucherFirst ? [...vouchers, ...normal] : [...normal, ...vouchers])) {
    if (creditFallbackReason(credits.get(item.routeKey)) || (!includeCooling && breakerActive(item.routeKey, now))) {
      fallback.push(item);
    } else {
      ready.push(item);
    }
  }
  return { ready, fallback };
}

function getIndexedGroups(options = {}) {
  const merge = options.merge ?? mergeModelsDefault;
  const costFirst = options.costFirst ?? costFirstDefault;
  let hiddenSig = "";
  for (const item of registry) {
    let list;
    try { list = item.route.hidden?.(); } catch { list = undefined; }
    hiddenSig += item.route.key + ":" + (Array.isArray(list) ? list.join(",") : "") + ";";
  }
  const cacheKey = `${topologyVersion}|${merge ? 1 : 0}|${costFirst ? 1 : 0}|${hiddenSig}`;
  const cached = indexedTurnCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const groups = mergedModelGroups({ merge, costFirst });
  const byExact = new Map();
  const byLower = new Map();
  const byUniqueCandidate = new Map();
  const byRouteCandidate = new Map();
  for (const group of groups) {
    const pid = String(group.poolId ?? "");
    if (pid !== "") {
      if (!byExact.has(pid)) byExact.set(pid, group);
      const pidLower = pid.toLowerCase();
      if (!byLower.has(pidLower)) byLower.set(pidLower, group);
    }
    for (const [routeKey, list] of group.candidates?.entries?.() ?? []) {
      const rkLower = String(routeKey ?? "").toLowerCase();
      for (const candidate of list ?? []) {
        const cid = typeof candidate?.id === "string" ? candidate.id.toLowerCase() : "";
        if (!cid) continue;
        const rcKey = rkLower + "\0" + cid;
        if (!byRouteCandidate.has(rcKey)) byRouteCandidate.set(rcKey, group);
        const existing = byUniqueCandidate.get(cid);
        if (existing === undefined) byUniqueCandidate.set(cid, group);
        else if (existing !== group) byUniqueCandidate.set(cid, null);
      }
    }
  }
  const entry = { groups, byExact, byLower, byUniqueCandidate, byRouteCandidate };
  indexedTurnCache.set(cacheKey, entry);
  if (!turnCacheClearScheduled) {
    turnCacheClearScheduled = true;
    queueMicrotask(() => {
      turnCacheClearScheduled = false;
      indexedTurnCache.clear();
    });
  }
  return entry;
}

function findGroupInIndexed(indexed, rawPoolId, isMergedMode) {
  const trimmed = String(rawPoolId ?? "").trim();
  if (!trimmed) return undefined;
  if (indexed.byExact.has(trimmed)) return indexed.byExact.get(trimmed);
  const lower = trimmed.toLowerCase();
  if (indexed.byLower.has(lower)) return indexed.byLower.get(lower);
  const hasRoutePrefix = lower.includes("/") && !lower.startsWith("qiniu/") && !lower.startsWith("nvidia/");
  if (isMergedMode) {
    // 拆分模式的 <routeKey>/<modelId> 不在合并模式剥斜杠匹配，留给 !merge 分支精准回退。
    if (hasRoutePrefix) return undefined;
    const canon = canonicalId(lower);
    const curatedId = curatedEntryOfId(canon)?.idLower ?? curatedEntryOfId(lower)?.idLower ?? canon;
    return indexed.byLower.get(curatedId)
      ?? indexed.byLower.get(canon)
      ?? indexed.byUniqueCandidate.get(lower)
      ?? indexed.byUniqueCandidate.get(canon)
      ?? undefined;
  }
  if (hasRoutePrefix) {
    const slash = lower.indexOf("/");
    const rk = lower.slice(0, slash);
    const rest = lower.slice(slash + 1);
    const canonRest = canonicalId(rest);
    const curatedRest = curatedEntryOfId(canonRest)?.idLower ?? curatedEntryOfId(rest)?.idLower ?? canonRest;
    return indexed.byLower.get(rk + "/" + curatedRest)
      ?? indexed.byLower.get(rk + "/" + canonRest)
      ?? indexed.byRouteCandidate.get(rk + "\0" + rest)
      ?? indexed.byRouteCandidate.get(rk + "\0" + canonRest)
      ?? undefined;
  }
  return undefined;
}

/**
 * 按 poolId 查找模型组；当前模式未命中时自动回退到另一模式（合并 ↔ 拆分），
 * 供路由转发（orderedRoutesFor）与 pi-ai adapter（PoolPiAiAdapter.modelOf）共用，
 * 确保切换 poolMergeModels 后，老会话 / 默认模型 / 上下文压缩都不会因旧 ID 报 UNKNOWN_MODEL 或 402。
 */
export function resolvePoolModelGroup(poolId, options = {}) {
  if (typeof poolId !== "string" || poolId === "") return undefined;
  const merge = options.merge ?? mergeModelsDefault;
  const primary = findGroupInIndexed(getIndexedGroups({ merge, costFirst: options.costFirst }), poolId, merge);
  if (primary) return primary;
  return findGroupInIndexed(getIndexedGroups({ merge: !merge, costFirst: options.costFirst }), poolId, !merge);
}

/** 直接对已解析的模型组排序，避免 hindsight-auto 等多模型选路重复全量合并目录。 */
export function orderRoutesForGroup(group, options = {}) {
  if (!group) return [];
  const now = Date.now();
  return orderModelGroup(group, options, now, burnFirstList(now));
}

export function orderedRoutesFor(poolId, options = {}) {
  const group = resolvePoolModelGroup(poolId, options);
  if (!group) return [];
  const now = Date.now();
  return orderModelGroup(group, options, now, burnFirstList(now));
}

// 状态页复用现成的模型组和同一份手动优先配置，避免为每个模型重复合并目录、读取文件。
function orderModelGroup(group, options, now, prefer) {
  const voucherFirst = options.voucherFirst ?? voucherFirstDefault;
  const live = [];
  // 连续内容拒答的候选不参与均衡、粘性和手动优先，最后整体接到队尾。
  const paused = [];
  for (const [routeKey, list] of group.candidates) {
    // ignoreBreakers：单路由组（gemini）在 quota/transport 冷却期做最后一次探测时用，
    // 避免一次偶发 429 把整组锁死 60 秒；auth 冷却（掉登录/封号）不走这条路径。
    if (deniedMs(routeKey, list[0]?.id, now) > 0 || routeLimitActive(routeKey, now)) continue;
    if (!options.ignoreBreakers && breakerActive(routeKey, now)) continue;
    const entry = entryOf(routeKey);
    if (!entry) continue;
    const refusalMs = contentRefusalMs(routeKey, list[0]?.id, now);
    (refusalMs > 0 ? paused : live).push({
      routeKey, route: entry.route, candidate: list[0], candidates: list, index: entry.index, refusalMs,
    });
  }
  // 熔断过滤已在上面处理，包括显式允许重试的场景。
  const { ready, fallback } = rankedRoutes(live, voucherFirst, now, { includeCooling: true });
  let ordered = ready;
  // ux-v47：「积分差 >300 才换手」的滞回均衡只在同档同类块内换先后，不碰档间顺序。
  // latch 先取：被本池服务成功过的那条路由本身就是该档「当前该烧的那条」，先播种进
  // balanceCurrent，均衡才不会把刚服务的路由立刻换掉（否则每轮都切一次再被粘性拉回）。
  const mutate = options.mutate !== false;
  const latch = latchOf(group.poolId);
  if (mutate && latch && options.balanceCredits !== false && ordered.some((item) => item.routeKey === latch)) {
    const latchEntry = entryOf(latch);
    const latchCredit = credits.get(latch);
    if (latchEntry && latchCredit) {
      const tierKey = balanceTierKeyOf(latchEntry.route, latchCredit, now);
      if (!balanceCurrent.has(tierKey)) balanceCurrent.set(tierKey, latch);
    }
  }
  const balance = options.balanceCredits === false
    ? { ordered, anchors: new Set(), tiers: new Map() }
    : applyCreditBalance(ordered, { mutate, seed: latch, now });
  ordered = balance.ordered;
  const balanceAnchors = balance.anchors;
  // ux-v48：本档若已被均衡判定该烧别的路由，粘性不得再抬升 —— 同档有三条以上路由时，
  // floor 扫描会先在同档非锚点路由处 break，于是 latch 插到锚点前面，差值又被拉回 300 内，
  // 均衡等于不生效（2 路由档正好在锚点处 break，所以只有 3+ 档暴露）。
  const latchCredit = latch ? credits.get(latch) : undefined;
  const latchRoute = latch ? entryOf(latch)?.route : undefined;
  const latchTierKey = latch && latchRoute && latchCredit ? balanceTierKeyOf(latchRoute, latchCredit, now) : "";
  const balancedTo = latchTierKey ? balance.tiers.get(latchTierKey) : undefined;
  const balancedElsewhere = typeof balancedTo === "string" && balancedTo !== latch;
  if (latch && !balancedElsewhere) {
    const at = ordered.findIndex((item) => item.routeKey === latch);
    if (at > 0) {
      const latchIsVoucher = isVoucherRoute(ordered[at].route);
      let floor = 0;
      if (options.burnExpiringFirst !== false) {
        while (floor < at) {
          const head = ordered[floor];
          const headIsVoucher = isVoucherRoute(head.route);
          const burnsToday = expiringToday(credits.get(head.routeKey), now);
          if (headIsVoucher === latchIsVoucher && !burnsToday && !balanceAnchors.has(head.routeKey) && !ranksBefore(head, ordered[at], now)) break;
          floor += 1;
        }
      } else {
        while (floor < at && isVoucherRoute(ordered[floor].route) !== latchIsVoucher) {
          floor += 1;
        }
      }
      if (floor < at) {
        // 把 latch 路由插到 floor 位（紧贴在「当日桶 / 更早到期」的头部块之后），其余相对次序不变。
        const item = ordered[at];
        ordered = [...ordered.slice(0, floor), item, ...ordered.slice(floor, at), ...ordered.slice(at + 1)];
      }
    }
  }
  paused.sort((a, b) => compareRank(a, b, now));
  ordered = applyBurnFirst(ordered, now, prefer).concat(fallback, paused);
  return ordered.map(({ routeKey, route, candidate, candidates, refusalMs }) => ({
    routeKey, route, candidate, candidates, ...(refusalMs > 0 ? { refusalMs } : {}),
  }));
}

// ── 本地优先烧某路由（burn-first，仅本机，不进提交）──────────────────────────
/*
 * ux-local：从 ~/.dsh/pool-burn-first.json 读 {"prefer":[routeKey,...]}，把列表里
 * 仍有余额且未熔断的路由按 prefer 相对序提到队首，先把它的积分烧完；remaining<=0
 * 或 quota/capacity/auth 熔断后自动失效，回落原 ordered 序。文件缺失 / 解析失败 /
 * prefer 为空 → 返回同一数组引用（inert，不产生新数组）。
 * 这是纯本地覆盖层：GitHub 上的 pool.js 不带这段（push 前剥离），配置文件在仓库外。
 */
const burnFirstCache = { at: 0, mtime: 0, prefer: [] };
// ux-v58：本地覆盖层也走统一解析（注入 → DSH_HOME → 宿主包）；解析不到时退回 cwd 下的
// 哨兵目录，宁可读不到配置文件（覆盖层 inert），也不去猜 ~/.dsh 造成跨目录脑裂。
// 注意必须惰性求值：模块 import 早于宿主 apply() 里的 configureDshHome 注入，
// 写成模块级 const 就会把「解析不到」那一刻的空结果永久缓存下来。
function burnFirstPath() {
  return join(dshHomeDir(), "pool-burn-first.json");
}

function burnFirstList(now) {
  if (process.env.DSH_POOL_BURN_FIRST_DISABLE === "1") return []; // 自检/CI 关掉本地覆盖层，保证断言封闭性
  let st;
  const file = burnFirstPath();
  try { st = statSync(file); } catch { return []; }
  const mtime = st.mtimeMs ?? 0;
  if (mtime === burnFirstCache.mtime && now - burnFirstCache.at < 5_000) return burnFirstCache.prefer;
  burnFirstCache.at = now;
  burnFirstCache.mtime = mtime;
  burnFirstCache.prefer = [];
  try {
    const doc = JSON.parse(readFileSync(file, "utf8"));
    if (doc && Array.isArray(doc.prefer)) {
      for (const item of doc.prefer) {
        if (typeof item === "string" && item !== "") burnFirstCache.prefer.push(item);
      }
    }
  } catch {
    burnFirstCache.prefer = [];
  }
  return burnFirstCache.prefer;
}

function applyBurnFirst(ordered, now, prefer) {
  if (prefer.length === 0 || ordered.length < 2) return ordered;
  const picked = [];
  const rest = [];
  for (const entry of ordered) {
    const idx = prefer.indexOf(entry.routeKey);
    if (idx >= 0) {
      if (!breakerActive(entry.routeKey, now)) picked.push({ idx, entry });
      else rest.push(entry);
    } else {
      rest.push(entry);
    }
  }
  if (picked.length === 0) return ordered;
  picked.sort((a, b) => a.idx - b.idx);
  return picked.map((x) => x.entry).concat(rest);
}

// ── 并发闸门 ──────────────────────────────────────────────────────────────

const inflight = new Map();

/**
 * ux-v54：本机并发闸门。
 *
 * CodeArts 免费档「同时只允许 3 个会话」是一堵硬墙：第 4 个并发请求一定被上游 400
 * 打回（TM.00001041）。池的顺序回退在它面前没有意义 —— 三条免费路由本来就是同一份
 * 额度，换一条还是撞同一堵墙，只是白烧一次请求。所以这里做排队而不是失败：
 * 路由声明 maxInflight，池循环发请求前 acquire，拿不到槽位就跳过这条路由（不记熔断），
 * 把并发交还给闸门，选哪条路由才留给池。
 *
 * 语义与熔断正交：熔断记的是这条路刚坏过，闸门记的是这条路正忙。
 *
 * @param {string} routeKey 池内路由 key（qoder1/codearts/...）
 * @param {number} max 上限；非正数或不给 = 不设闸门（返回一个什么都不做的 release）
 * @returns {null | (() => void)} 满额返回 null（调用方跳过该路由），否则返回幂等 release
 */
export function acquireRouteInflight(routeKey, max) {
  const limit = Number.isFinite(max) ? Math.floor(Number(max)) : 0;
  if (limit <= 0) return function noopRelease() {};
  const current = inflight.get(routeKey) ?? 0;
  if (current >= limit) return null;
  const gen = routeGenerations.get(routeKey) ?? 0;
  inflight.set(routeKey, current + 1);
  let released = false;
  return function release() {
    if (released) return;
    released = true;
    if ((routeGenerations.get(routeKey) ?? 0) !== gen) return;
    const left = (inflight.get(routeKey) ?? 1) - 1;
    if (left <= 0) inflight.delete(routeKey);
    else inflight.set(routeKey, left);
  };
}

/** 某路由当前占用（状态接口 / 日志用）。 */
export function inflightCountOf(routeKey) {
  return inflight.get(routeKey) ?? 0;
}
// ── 开窗闸门（单位时间开新会话数）──────────────────────────────────────────

/**
 * ux-v59：上游真正的瓶颈是「单位时间内开了几次」，不是「同时在线几条」。
 *
 * 11-29 全量回放 2580 次 codearts attempt（基线失败率 27.8%）：
 *   · 瞬时并发口径：conc=1 共 2512 次 / 失败 27.0%，conc=2 只有 68 次 / 55.9%
 *     —— 本机几乎从不真并发两条 codearts，maxInflight=2 挡不到东西；
 *   · 换「最近 W 秒内开了几次」口径，层次立刻出来：
 *       W=60s：n=1 7% / n=2 3% / n=3 9% / **n=4 49%** / n=5 76% / n=6 92%
 *       W=30s：n=3 52% / n=4 93%
 *     即 60 秒内开到第 4 次，失败率从 9% 跳到 49% —— 这是一堵按创建速率计的墙。
 *
 * 所以闸门加在「开新会话」这个动作上：路由声明 maxOpens / openWindowMs，池在取
 * inflight 槽位之前先查窗口，满了就跳过这条路由。跳过不记熔断 —— 它没坏，只是
 * 现在不该敲。
 *
 * 定量选择（放行那批 vs 拦下那批，全量模拟）：
 *   现状 tail5s only   放行 2453 / 26.0%   拦下 127 / 61.4%   削减上游 4.9%
 *   tail5s + 3/60s     放行 2018 / 11.0%   拦下 562 / 88.1%   削减上游 21.8%  ← 采用
 *   tail5s + 2/60s     放行 1510 /  7.3%   拦下 1070 / 56.6%  削减上游 41.5%（拦掉 41.5%、
 *                                                            10 次无后续服务，不划算）
 * 拦下的 562 次里 555 次在 15s 内被别的路由 served 接住，仅 7 次（0.27%）无服务。
 * 另：capacity 失败本身 207/207 在 15s 内被接住（≤3s 占 58.5%）——治理目的是省上游
 * 配额与日志噪声，不是救请求。
 *
 * 窗口槽位不归还：它按时间自然过期（不是信号量），所以取号成功不需要 release。
 */
function pushUniqueWindow(out, seen, rawLimit, rawSpan) {
  const limit = Number.isFinite(rawLimit) ? Math.floor(Number(rawLimit)) : 0;
  const windowMs = Number.isFinite(rawSpan) ? Math.floor(Number(rawSpan)) : 0;
  if (limit <= 0 || windowMs <= 0) return;
  const key = `${limit}:${windowMs}`;
  if (seen.has(key)) return;
  seen.add(key);
  out.push({ maxOpens: limit, windowMs });
}

export function normalizeOpenWindows(specOrList, legacyWindowMs) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(specOrList)) {
    for (const item of specOrList) {
      if (!item || typeof item !== "object") continue;
      pushUniqueWindow(out, seen, item.maxOpens, item.windowMs ?? item.openWindowMs);
    }
    return out;
  }
  if (specOrList && typeof specOrList === "object") {
    if (Array.isArray(specOrList.openWindows)) {
      for (const item of specOrList.openWindows) {
        if (!item || typeof item !== "object") continue;
        pushUniqueWindow(out, seen, item.maxOpens, item.windowMs ?? item.openWindowMs);
      }
    }
    pushUniqueWindow(out, seen, specOrList.maxOpens, specOrList.openWindowMs ?? specOrList.windowMs);
    return out;
  }
  pushUniqueWindow(out, seen, specOrList, legacyWindowMs);
  return out;
}

export function routeOpenWindows(route) {
  return normalizeOpenWindows(route);
}

export function openWindowPlan({ stamps, now, maxOpens, windowMs, windows } = {}) {
  const at = Number.isFinite(now) ? Number(now) : Date.now();
  const list = Array.isArray(windows)
    ? normalizeOpenWindows(windows)
    : normalizeOpenWindows(maxOpens, windowMs);
  if (list.length === 0) return { action: "allow", reason: "no-window", recent: 0, limit: 0, windowMs: 0 };
  const raw = Array.isArray(stamps) ? stamps : [];
  let first = null;
  let bottleneck = null;
  let maxWaitMs = 0;
  for (const win of list) {
    // 实际开窗记录按时间递增。只在外部传入乱序样本且满窗时才分配数组、排序。
    let recent = 0;
    let latest = -Infinity;
    let ordered = true;
    const fresh = t => Number.isFinite(t) && t <= at && at - t < win.windowMs;
    for (const t of raw) {
      if (!fresh(t)) continue;
      if (t < latest) ordered = false;
      latest = t;
      recent++;
    }
    if (recent >= win.maxOpens) {
      let threshold;
      if (ordered) {
        let remaining = win.maxOpens;
        for (let i = raw.length - 1; i >= 0; i--) {
          if (fresh(raw[i]) && --remaining === 0) { threshold = raw[i]; break; }
        }
      } else {
        threshold = raw.filter(fresh).sort((a, b) => a - b)[recent - win.maxOpens];
      }
      const waitMs = Math.max(1, threshold + win.windowMs - at);
      if (waitMs > maxWaitMs) {
        maxWaitMs = waitMs;
        bottleneck = { recent, limit: win.maxOpens, windowMs: win.windowMs };
      }
      continue;
    }
    if (first === null) {
      first = { action: "allow", reason: "open-window-ok", recent, limit: win.maxOpens, windowMs: win.windowMs };
    }
  }
  if (bottleneck !== null) {
    return { action: "skip", reason: "open-window-full", recent: bottleneck.recent, limit: bottleneck.limit, windowMs: bottleneck.windowMs, retryAfterMs: maxWaitMs };
  }
  return first;
}

/** 某路由当前若被本地开窗限流拦截，返回解封所需剩余毫秒数（0 = 未满窗）。 */
export function routeWindowWaitMs(route, now = Date.now()) {
  const windows = routeOpenWindows(route);
  if (!windows.length) return 0;
  const plan = openWindowPlan({ stamps: openWindows.get(route.key), now, windows });
  return plan.action === "skip" ? Math.max(1, Number(plan.retryAfterMs) || 1000) : 0;
}

const openWindows = new Map();

/**
 * 取一个开窗名额：允许则**同时记账**，满额返回 null（调用方跳过该路由）。
 * 记账与判定必须在同一步 —— 只判不记等于闸门失效。
 * @returns {null | {action: string, reason: string, recent: number, limit: number, windowMs: number}}
 */
export function acquireRouteOpenWindow(routeKey, maxOpensOrWindows, windowMs, now = Date.now()) {
  const isMulti = Array.isArray(maxOpensOrWindows);
  const at = isMulti
    ? (Number.isFinite(windowMs) ? Number(windowMs) : Date.now())
    : (Number.isFinite(now) ? Number(now) : Date.now());
  const windows = isMulti
    ? normalizeOpenWindows(maxOpensOrWindows)
    : normalizeOpenWindows(maxOpensOrWindows, windowMs);
  const plan = openWindowPlan({ stamps: openWindows.get(routeKey), now: at, windows });
  if (plan.action === "skip") return null;
  if (windows.length > 0) {
    const maxSpan = windows.reduce((m, w) => Math.max(m, w.windowMs), 0);
    const kept = (openWindows.get(routeKey) ?? []).filter((t) => Number.isFinite(t) && t <= at && at - t < maxSpan);
    kept.push(at);
    openWindows.set(routeKey, kept);
  }
  return plan;
}

/** 某路由当前记录的开窗时间戳（只读拷贝，供日志/诊断定位命中的窗口）。 */
export function openWindowStampsOf(routeKey) {
  return (openWindows.get(routeKey) ?? []).slice();
}

/**
 * 从 `.pool-route.log` 尾部回填某路由最近 maxSpanMs 内的 `attempt` 时间戳，
 * 让热重载/重启后长窗口（如 60 分钟滚动上限）不至于归零。
 */
export function seedRouteOpenWindowFromLog(routeKey, maxSpanMs, now = Date.now()) {
  const span = Number.isFinite(maxSpanMs) ? Math.floor(Number(maxSpanMs)) : 0;
  if (span <= 0 || typeof routeKey !== "string" || routeKey === "") return 0;
  const at = Number.isFinite(now) ? Number(now) : Date.now();
  const routeNeedle = JSON.stringify(routeKey);
  const seeded = [];
  for (const line of recentLogLines(512 * 1024)) {
    if (!line || !line.includes('"ev":"attempt"') || !line.includes(routeNeedle)) continue;
    try {
      const doc = JSON.parse(line);
      if (doc?.ev !== "attempt" || doc?.route !== routeKey) continue;
      const t = Date.parse(doc.at);
      if (Number.isFinite(t) && t <= at && at - t < span) seeded.push(t);
    } catch {
      /* 忽略坏行 */
    }
  }
  const existing = (openWindows.get(routeKey) ?? []).filter((t) => Number.isFinite(t) && t <= at && at - t < span);
  // 同毫秒可开多次。按时间戳取内存与日志中较大的次数，重复恢复不累加。
  const covered = new Map();
  for (const t of existing) covered.set(t, (covered.get(t) ?? 0) + 1);
  const merged = existing;
  for (const t of seeded) {
    const count = covered.get(t) ?? 0;
    if (count) covered.set(t, count - 1);
    else merged.push(t);
  }
  merged.sort((a, b) => a - b);
  if (merged.length > 0) openWindows.set(routeKey, merged);
  return seeded.length;
}

/** 某路由在窗口内已开几次（状态接口 / 日志用）。 */
export function openWindowCountOf(routeKey, windowMs, now = Date.now()) {
  const span = Number.isFinite(windowMs) ? Math.floor(Number(windowMs)) : 0;
  if (span <= 0) return 0;
  return (openWindows.get(routeKey) ?? []).filter((t) => Number.isFinite(t) && t <= now && now - t < span).length;
}

// ── 推理档位翻译 ─────────────────────────────────────────────────────────

function declaredLevels(candidate) {
  const map = candidate?.thinkingLevelMap;
  if (!map || typeof map !== "object") return [];
  return EFFORT_LEVELS.filter((level) => map[level] !== null && map[level] !== undefined);
}

/**
 * 把 DSH 档位翻译成上游档位：优先原名直通，否则取最近的已声明档位，
 * 距离相同取更强的一侧（宁可多推理，不要悄悄降档）。
 */
export function translateEffort(candidate, effort) {
  if (effort === undefined || effort === null || effort === "") return undefined;
  const level = String(effort).toLowerCase();
  const map = candidate?.thinkingLevelMap;
  if (!map || typeof map !== "object") return level;
  if (Object.prototype.hasOwnProperty.call(map, level) && map[level] !== null && map[level] !== undefined) {
    return map[level];
  }
  if (level === "off") return map.off === null || map.off === undefined ? null : map.off;
  const levels = declaredLevels(candidate);
  if (levels.length === 0) return undefined;
  const target = EFFORT_LEVELS.indexOf(level);
  if (target < 0) return map[levels[levels.length - 1]];
  let best = levels[0];
  let bestScore = Number.POSITIVE_INFINITY;
  for (const candidateLevel of levels) {
    const distance = Math.abs(EFFORT_LEVELS.indexOf(candidateLevel) - target);
    const score = distance * 2 + (EFFORT_LEVELS.indexOf(candidateLevel) >= target ? 0 : 1);
    if (score < bestScore) {
      best = candidateLevel;
      bestScore = score;
    }
  }
  return map[best];
}

/**
 * ux-v56：闸门槽位归还策略（纯函数，给 check-pool-core 断言用）。
 *
 * 为什么要三条判据：`abort` 曾经被当成「本轮被打断」的唯一证据，但宿主（DSH）
 * 读到 SSE 的 `[DONE]` / `finish_reason` 就断开连接，而那时池还没走到 res.end()，
 * `res` 的 'close' 先触发、`writableEnded` 仍为 false，abortOnClientDisconnect 就
 * 把 controller abort 掉了 —— 于是一次**完整交付**被记成中断，槽位要等 15–30s
 * 才归还（codearts maxInflight=2，两次就整条路由锁死）。只有「中途真断」才需要
 * 这段延迟去对齐上游回收相位。
 */
export function inflightReleasePlan({ gated, aborted, streamEnded, tailMs = 0 }) {
  if (gated !== true) return { action: "release", reason: "no-gate" };
  if (streamEnded === true) {
    if (Number.isFinite(tailMs) && tailMs > 0) return { action: "delay", reason: "session-tail", delayMs: tailMs };
    return { action: "release", reason: aborted === true ? "stream-complete" : "completed" };
  }
  if (aborted !== true) return { action: "release", reason: "completed" };
  return { action: "delay", reason: "interrupted" };
}

// ── 积分 / 状态 ─────────────────────────────────────────────────────────

function extractCredits(doc, route, now = Date.now()) {
  if (!doc || typeof doc !== "object") return undefined;
  const voucher = doc.voucher && typeof doc.voucher === "object" ? doc.voucher : undefined;
  /**
   * 渠道自报的**账号归属**（谁登的）。
   *
   * 池里多条同 kind 路由（trae / trae2、qoder1 / qoder2）以前在面板上只能看到
   * 余额与到期时间 —— 两个槽被 adopt 成同一个号时，两行数字一模一样，却没有任何
   * 字段能证明「这是同一个号」。仅将明确身份用于余额去重和界面提示，保留所有路由。
   */
  const identity = doc.identity !== null && typeof doc.identity === "object" ? doc.identity : undefined;
  // 免费无限量渠道的 remaining 是"占位大数"，不能计入真实积分总额。
  const syntheticBalance = doc.syntheticBalance === true;
  const docError = typeof doc.error === "string" && doc.error.trim() !== "" ? stripHtmlSummary(doc.error.trim(), 240) : undefined;
  const creditsUnknown = doc.creditsUnknown === true;
  const errorFields = {
    ...(docError !== undefined ? { error: docError } : {}),
    ...(creditsUnknown ? { creditsUnknown: true } : {}),
  };
  if (typeof doc.status === "string" && doc.status !== "signed-in" && doc.status !== "ok") {
    return { signedOut: true, accounts: [], ...errorFields };
  }
  const policy = policyCreditExpiry(route, doc, now);
  const reg = registryExpiry(route?.key);
  const expiryFor = data => resolveCreditExpiry(data, voucher, reg, policy, now);
  const creditsDoc =
    doc.credits && typeof doc.credits === "object"
      ? doc.credits
      : [doc.total, doc.remaining, doc.remain, doc.balance].some(Number.isFinite) || Array.isArray(doc.accounts)
        ? doc
        : undefined;
  const quotaDoc = doc.quota && typeof doc.quota === "object" ? doc.quota : undefined;
  if (creditsDoc) {
    const accounts = Array.isArray(creditsDoc.accounts) ? creditsDoc.accounts.filter(a => a && typeof a === "object" && !Array.isArray(a)) : [];
    const explicitRemain = num(creditsDoc.remain) ?? num(creditsDoc.remaining) ?? num(creditsDoc.balance);
    const remaining = explicitRemain ?? num(creditsDoc.total);
    const packSizeSum = accounts.reduce((acc, a) => {
      const sz = num(a?.size) ?? num(a?.total);
      return sz !== undefined && sz > 0 ? acc + sz : acc;
    }, 0);
    const explicitTotal = num(creditsDoc.capacity) ?? num(creditsDoc.size) ??
      (explicitRemain !== undefined ? num(creditsDoc.total) : undefined) ?? num(creditsDoc.quota);
    const total = explicitTotal ?? (packSizeSum > 0 ? Math.max(remaining ?? 0, Math.round(packSizeSum * 100) / 100) : num(creditsDoc.total));
    return {
      remaining,
      total,
      accounts,
      ...expiryFor(creditsDoc),
      signedOut: false,
      voucher,
      syntheticBalance,
      ...errorFields,
      ...(identity === undefined ? {} : { identity }),
    };
  }
  if (quotaDoc) {
    const remaining = num(quotaDoc.remaining) ?? num(quotaDoc.total) ?? num(quotaDoc.totalCredits);
    return { remaining, total: num(quotaDoc.total), accounts: [], ...expiryFor(quotaDoc), signedOut: false, voucher, syntheticBalance, ...errorFields, ...(identity === undefined ? {} : { identity }) };
  }
  if (policy || reg || voucher) {
    return { accounts: [], ...expiryFor(doc), signedOut: false, voucher, syntheticBalance, ...errorFields };
  }
  // 有些渠道只返回状态标记。显式失败或未知需要降级，普通无计量响应仍照常使用。
  if (docError || creditsUnknown || syntheticBalance || voucher) {
    return { accounts: [], signedOut: false, syntheticBalance, voucher, identity, ...errorFields };
  }
  return undefined;
}

/**
 * 拉一遍各渠道余额（默认 5 分钟软缓存；force 刷指定的那些）。
 *
 * options.only：只刷这些 routeKey。ux-v14 的「烧一次当日额度就更新记账」走这条路——
 * 每次成功服务都 force 全池等于每条路由都打一次上游（10 条就是 10 个 HTTP），
 * 而那时只有刚服务过的那条路由余额真的变了。
 */
/** 同一路由的在飞拉取；并发强刷复用同一个 Promise，避免重复打上游与旧值覆盖新值。 */
const creditRefreshInFlight = new Map();
const ROUTE_CREDITS_TIMEOUT_MS = 10_000;

export async function refreshPoolCredits(options = {}) {
  const force = options.force === true;
  const ttl = Number.isFinite(options.ttlMs) ? options.ttlMs : 300_000;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : ROUTE_CREDITS_TIMEOUT_MS;
  const only = Array.isArray(options.only) && options.only.length > 0 ? new Set(options.only) : undefined;
  const now = Date.now();
  await Promise.all(
    poolRoutes().map((route) => {
      if (only && !only.has(route.key)) return undefined;
      const cached = credits.get(route.key);
      const crossedExpiry = cached?.expiryMs > cached?.at && cached.expiryMs <= now;
      const cacheMs = cached?.error || cached?.stale || cached?.creditsUnknown ? Math.min(ttl, 30_000) : ttl;
      if (!force && cached && !crossedExpiry && now - cached.at >= 0 && now - cached.at < cacheMs) return undefined;
      const inflightRefresh = creditRefreshInFlight.get(route.key);
      if (inflightRefresh !== undefined) return inflightRefresh;
      const job = refreshOneRoute(route, entryOf(route.key), timeoutMs);
      creditRefreshInFlight.set(route.key, job);
      const done = () => {
        if (creditRefreshInFlight.get(route.key) === job) creditRefreshInFlight.delete(route.key);
      };
      void job.then(done, done);
      return job;
    }),
  );
}

// 抛错和渠道返回错误共用同一规则。只有成功过的快照可以保留，不能把错误占位值当成历史余额。
function retainLastReading(key, at, error) {
  const previous = credits.get(key);
  if (!Number.isFinite(previous?.lastGoodAt)) return false;
  if (!Number.isFinite(previous.remaining) && !previous.accounts?.length && !Number.isFinite(previous.expiryMs)) return false;
  credits.set(key, { ...previous, at, error, stale: true });
  return true;
}

/** 单条路由的余额拉取（refreshPoolCredits 的内部实现，带单路由硬超时防止拖垮整池）。 */
async function refreshOneRoute(route, registration, timeoutMs = ROUTE_CREDITS_TIMEOUT_MS) {
      let doc, parsed, doneAt;
      let timer;
      const ac = typeof AbortController === "function" ? new AbortController() : undefined;
      try {
        const readPromise = typeof route.credits === "function"
          ? route.credits(ac?.signal)
          : (typeof route.status === "function" ? route.status(ac?.signal) : Promise.resolve({ status: "ok" }));
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            try { ac?.abort(); } catch {}
            reject(new Error("credits refresh timeout (" + timeoutMs + "ms)"));
          }, timeoutMs);
        });
        doc = await Promise.race([Promise.resolve(readPromise), timeoutPromise]);
        if (entryOf(route.key) !== registration) return;
        if (doc === undefined || doc === null) doc = { status: "signed-out" };
        doneAt = Date.now();
        parsed = extractCredits(doc, route, doneAt);
      } catch (error) {
        if (entryOf(route.key) !== registration) return;
        const doneAt = Date.now();
        const message = stripHtmlSummary(error instanceof Error ? error.message : String(error), 240);
        const isAuthErr = error?.status === 401 || error?.kind === "session_dead" || looksLikeAuthFailure(0, message) || /\bsession_dead\b|\biam_stale\b/iu.test(message);
        if (isAuthErr) {
          releaseLatchesForRoute(route.key);
          credits.set(route.key, { at: doneAt, error: message, accounts: [], signedOut: true, stale: false });
          return;
        }
        if (retainLastReading(route.key, doneAt, message)) return;
        credits.set(route.key, { at: doneAt, error: message, accounts: [], signedOut: true });
        return;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
      const readFailed = typeof parsed?.error === "string" && parsed.error !== "";
      const hasNumericRemaining = typeof parsed?.remaining === "number" && Number.isFinite(parsed.remaining);
      const parsedIsAuthErr = readFailed && (looksLikeAuthFailure(0, parsed.error) || /\bsession_dead\b|\biam_stale\b/iu.test(parsed.error));
      if (parsedIsAuthErr) {
        releaseLatchesForRoute(route.key);
        credits.set(route.key, { at: doneAt, error: parsed.error, accounts: [], signedOut: true, stale: false });
        return;
      }
      if (readFailed && !hasNumericRemaining && parsed?.syntheticBalance !== true && parsed?.signedOut !== true) {
        if (retainLastReading(route.key, doneAt, parsed.error)) return;
      }
      const isGoodReading = !readFailed && parsed?.signedOut !== true && parsed?.creditsUnknown !== true;
      credits.set(route.key, {
        at: doneAt,
        ...(parsed ?? { accounts: [] }),
        stale: false,
        ...(isGoodReading ? { lastGoodAt: doneAt } : {}),
      });
      // 错误响应附带的零值不能推动用量账本的余额基线。
      if (isGoodReading && !parsed?.syntheticBalance && hasNumericRemaining) {
        noteCreditObservation(route.key, parsed.remaining, new Date(doneAt).toISOString());
      }
}

/** 用量账本积分采样：成功服务后按最小间隔强刷单条路由余额，让余额差落到账本。
 *  只刷刚服务过的这一条（only），20 秒节流，避免每个请求都打上游。 */
const creditSampleAt = new Map();
const CREDIT_SAMPLE_MIN_MS = 20_000;
export function sampleUsageCredits(routeKey) {
  if (typeof routeKey !== "string" || routeKey === "") return;
  const now = Date.now();
  if (now - (creditSampleAt.get(routeKey) ?? 0) < CREDIT_SAMPLE_MIN_MS) return;
  creditSampleAt.set(routeKey, now);
  void refreshPoolCredits({ force: true, only: [routeKey] }).catch(() => {});
}

export function poolRouteCredits(routeKey) {
  return credits.get(routeKey);
}

/** 全池参考顺序，未限定模型，不应用某个会话的粘性。 */
export function routeConsumptionOrder(options = {}) {
  const voucherFirst = options.voucherFirst ?? voucherFirstDefault;
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  return consumptionOrder(options, voucherFirst, now, burnFirstList(now));
}

function consumptionOrder(options, voucherFirst, now, prefer) {
  const items = registry.map((entry) => ({
    routeKey: entry.route.key, route: entry.route, index: entry.index, entry,
  }));
  const { ready, fallback } = rankedRoutes(items, voucherFirst, now);
  const balanced = options.balanceCredits === false ? ready
    : applyCreditBalance(ready, { mutate: options.mutate === true, now }).ordered;
  const burned = applyBurnFirst(balanced, now, prefer).concat(fallback);
  const activeBurnKeys = new Set(ready.filter((item) => prefer.includes(item.routeKey)).map((item) => item.routeKey));
  return burned.map((item) => ({
    entry: item.entry,
    route: item.route,
    routeKey: item.routeKey,
    burnFirst: activeBurnKeys.has(item.routeKey),
    expiringToday: expiringToday(credits.get(item.routeKey), now),
  }));
}

/** 本机只读接口只用余额和渠道顺序，不调用模型发现、模型合并或逐模型预排。 */
export function poolQuotaSnapshot(options = {}) {
  const now = Date.now();
  const { total } = summarizeCredits(poolRoutes(), credits);
  const routes = routeConsumptionOrder({ ...options, now, mutate: false }).map(({ route }) => {
    const credit = credits.get(route.key);
    return {
      key: route.key,
      displayName: route.displayName,
      fallbackReason: creditFallbackReason(credit),
      syntheticBalance: credit?.syntheticBalance === true,
      remaining: credit?.syntheticBalance === true ? undefined : credit?.remaining,
      windowWaitMs: routeWindowWaitMs(route, now),
    };
  });
  return { credits: { total }, pool: { routes, broken: breakerSnapshot(now) } };
}

/** 面板/状态接口用的文档；形状与旧版 dsh-pool 保持一致。 */
export async function poolStatusDocument(options = {}) {
  if (options.refresh !== false) await refreshPoolCredits({ force: options.force === true, only: options.only });
  const now = Date.now();
  const groups = mergedModelGroups({ merge: options.merge, costFirst: options.costFirst });
  const routes = poolRoutes();
  const { total, accounts, balanceOwners, counted } = summarizeCredits(routes, credits);
  const prefer = burnFirstList(now);
  const preview = { ...options, mutate: false, ignoreBreakers: false };
  const voucherFirst = options.voucherFirst ?? voucherFirstDefault;
  const orderedEntries = consumptionOrder(preview, voucherFirst, now, prefer);
  const accessByGroup = new Map();
  const deniedCounts = new Map();
  if (modelDenials.size) {
    for (const group of groups) {
      const denied = modelAccessDenials(group, now);
      if (denied.length) accessByGroup.set(group, denied);
      for (const { key } of denied) deniedCounts.set(key, (deniedCounts.get(key) ?? 0) + 1);
    }
  }
  const refusedByGroup = new Map();
  for (const group of groups) {
    const refused = pausedRefusals(group, now);
    if (refused.length) refusedByGroup.set(group, refused);
  }
  let nextRank = 0;
  return {
    status: groups.length > 0 || routes.length > 0 ? "signed-in" : "signed-out",
    provider: "dsh-pool",
    nickname: "积分池",
    active: providerActive,
    credits: { total, accounts },
    models: groups.map((group) => ({
      id: group.poolId,
      name: String(group.name ?? group.poolId ?? "model"),
      baseName: String(group.name ?? group.poolId ?? "model"),
      routeName: modelDisplayName(group, options.showRoutes === true || group.unmerged === true),
      unmerged: group.unmerged === true,
      contextWindow: group.contextWindow,
      maxTokens: group.maxTokens,
      reasoning: group.reasoning,
      input: group.input,
      routes: [...group.candidates.keys()],
      attemptOrder: orderModelGroup(group, preview, now, prefer).map((item) => item.routeKey),
      ...(accessByGroup.has(group) ? { accessDenied: accessByGroup.get(group) } : {}),
      ...(refusedByGroup.has(group) ? { contentPaused: refusedByGroup.get(group) } : {}),
      channels: [...group.candidates.keys()],
      channelLabels: group.channelLabels ?? [],
      free: group.free === true,
      freeFrom: group.freeFrom === undefined ? undefined : new Date(group.freeFrom).toISOString(),
      freeUntil: group.freeUntil === undefined ? undefined : new Date(group.freeUntil).toISOString(),
      freeLabel: group.freeLabel,
      rate: group.rate,
      badges: group.badges,
    })),
    pool: {
      supportsRouteRefresh: true,
      order: voucherFirst ? "voucher-first" : "credits-first",
      voucherFirst,
      mergeModels: options.merge ?? mergeModelsDefault,
      costFirst: options.costFirst ?? costFirstDefault,
      burnFirst: orderedEntries.filter((item) => item.burnFirst).map((item) => item.routeKey),
      routes: orderedEntries.map((item) => {
        const route = item.route;
        const credit = credits.get(route.key);
        const diag = routeDiagnostics.get(route.key) ?? {};
        // 概览只给有可选模型的正常路由编号。无计量也能调用，明确零余额则保留为备选。
        const fallbackReason = creditFallbackReason(credit);
        const hasAvailableModel = diag.curatedModelCount > (deniedCounts.get(route.key) ?? 0);
        const consumeRank = hasAvailableModel && !fallbackReason && !breakerActive(route.key, now) ? ++nextRank : undefined;
        const windowWaitMs = routeWindowWaitMs(route, now);
        const perf = routePerfSnapshot(route.key);
        return {
          key: route.key,
          consumeRank,
          fallbackReason,
          balanceOwner: balanceOwners.get(route.key),
          includedInTotal: counted.has(route.key),
          burnFirst: item.burnFirst,
          expiringToday: item.expiringToday,
          ...(windowWaitMs > 0 ? { windowWaitMs } : {}),
          ...(perf && perf.avgHeaderMs > 0 ? { avgHeaderMs: perf.avgHeaderMs } : {}),
          modelCount: diag.curatedModelCount,
          rawModelCount: diag.rawModelCount,
          hiddenModelCount: diag.hiddenModelCount ?? 0,
          droppedModels: diag.droppedModels ?? [],
          kind: route.kind,
          providerId: route.providerId,
          channelId: route.channelId,
          displayName: route.displayName,
          priority: route.priority ?? 0,
          voucher: isVoucherRoute(route),
          /** 账号归属（userId / account）；同 kind 多槽被登成同一个号时界面据此告警。 */
          identity: credit?.identity,
          syntheticBalance: credit?.syntheticBalance === true,
          remaining: credit?.syntheticBalance === true ? undefined : credit?.remaining,
          total: credit?.total,
          expiry: credit?.expiryMs === undefined ? undefined : new Date(credit.expiryMs).toISOString(),
          expiryAmount: credit?.expiryAmount,
          expiryEstimated: credit?.expiryEstimated === true,
          expirySource: credit?.expirySource,
          expiryPolicy: credit?.expiryPolicy,
          expiryUrls: credit?.expiryUrls,
          expiryNote: credit?.expiryNote,
          expiring: credit?.expiring,
          expiringAt: credit?.expiringAtMs === undefined ? undefined : new Date(credit.expiringAtMs).toISOString(),
          error: credit?.error,
          creditsUnknown: credit?.creditsUnknown === true,
          stale: credit?.stale === true,
          lastGoodAt: typeof credit?.lastGoodAt === "number" ? new Date(credit.lastGoodAt).toISOString() : undefined,
          coupons: credit?.voucher?.coupons,
          maxBudget: credit?.voucher?.maxBudget,
          spend: credit?.voucher?.spend,
          expiresSoonest: credit?.voucher?.expiresSoonest,
          updatedAt: credit?.voucher?.updatedAt,
        };
      }),
      latches: Object.fromEntries(latches),
      balance: creditBalanceReport(now),
      broken: breakerSnapshot(now),
    },
  };
}

// ── 路由日志 ─────────────────────────────────────────────────────────────

function logPath() {
  // ux-v58：与账本 / 登记表同一处解析（lib/shared/dsh-home.js）。日志写错目录时
  // 「路径日志一片空白、面板像没转发」是以前最难查的一类故障。
  return join(dshHomeDir(), ".pool-route.log");
}

/**
 * 追加一行 JSON 事件。凭证零输出：token 只记长度，永不记内容。
 *
 * 这条在每次 attempt/served/route-fail 上都会跑，是池里最热的路径：
 *  - 目录只在首次写入时创建一次，之后不再 mkdirSync；
 *  - 体积检查每 100 行才做一次（不是每次都 statSync）；
 *  - 超限时改名轮转保留一份 .1 备份，不再 truncateSync(0) 把历史一刀清零，
 *    也不会在别的进程正在 append 时把文件截成半行。
 */
let logDirReadyFor = "";
let logLinesSinceStat = 0;
export function logPoolEvent(event) {
  const line = { at: new Date().toISOString(), ...event };
  /* 用量账本唯一实时入口：先记账并推进补导入游标，再落路径日志，避免重启重复计数。 */
  recordUsageEvent(line);
  try {
    const file = logPath();
    const dir = dirname(file);
    if (logDirReadyFor !== dir) {
      mkdirSync(dir, { recursive: true });
      logDirReadyFor = dir;
    }
    if (logLinesSinceStat++ % 100 === 0) {
      try {
        if (statSync(file).size > 8 * 1024 * 1024) {
          const backup = file + ".1";
          try { rmSync(backup, { force: true }); } catch { /* 旧备份清不掉就算了 */ }
          try {
            renameSync(file, backup);
          } catch {
            try {
              copyFileSync(file, backup);
              truncateSync(file, 0);
            } catch {}
          }
        }
      } catch {
        /* 文件还不存在 —— 下一行 append 会创建 */
      }
    }
    appendFileSync(file, JSON.stringify(line) + "\n", "utf8");
  } catch {
    /* 日志写不了不能影响请求 */
  }
}

export function poolLogPath() {
  return logPath();
}
