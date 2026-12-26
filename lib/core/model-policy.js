import { registry } from "./route-table.js";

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
export function normName(name) {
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

export function canonicalId(id) {
  const key = String(id ?? "").trim().toLowerCase();
  if (!key) return "";
  return ID_ALIASES.get(key) ?? key;
}

export function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// ── 模型合并 ─────────────────────────────────────────────────────────────

/**
 * 判断 `<prefix>/<rest>` 里的 `<prefix>` 是否为已注册池路由的 routeKey。
 * 若整串本身命中某个以 `<prefix>/` 命名的白名单模型（如七牛路由 key="qiniu" 下的
 * 自有模型 id `qiniu/conatus-free`），而剥掉前缀后的 `<rest>` 并非白名单模型，
 * 则视为模型自身命名空间而非拆分模式的 `<routeKey>/<modelId>`。
 */
export function hasRegisteredRoutePrefix(idLower) {
  const slash = idLower.indexOf("/");
  if (slash <= 0 || slash === idLower.length - 1) return false;
  const prefix = idLower.slice(0, slash);
  if (!registry.some((item) => item.route.key.toLowerCase() === prefix)) return false;
  const rest = idLower.slice(slash + 1);
  const wholeCurated = curatedEntryOfId(idLower);
  if (wholeCurated && wholeCurated.idLower.startsWith(prefix + "/") && !curatedEntryOfId(rest)) {
    return false;
  }
  return true;
}

/** 归一化出用于排序匹配的规范模型 ID（剥离拆分模式下的 `<routeKey>/` 前缀）。 */
export function canonicalPoolModelKey(group) {
  let id = String(group?.poolId ?? "").trim().toLowerCase();
  if (!id) return "";
  const rk = typeof group?.routeKey === "string" ? group.routeKey.trim().toLowerCase() : "";
  if (rk !== "" && id.startsWith(rk + "/")) {
    id = id.slice(rk.length + 1);
  } else if (group?.unmerged === true && id.includes("/")) {
    if (hasRegisteredRoutePrefix(id) || !curatedEntryOfId(id)) {
      id = id.slice(id.indexOf("/") + 1);
    }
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
export function strengthOf(group) {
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
export function curatedEntryOfId(raw) {
  const key = String(raw ?? "").toLowerCase();
  if (key === "") return undefined;
  return CURATED_BY_ID.get(key) ?? CURATED_BY_SLUG.get(nameSlug(key));
}

function nameSlug(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/gu, "");
}

/** 判断合并后的组是否命中白名单；精确 id 优先，candidate.id 次之，名称 slug 兜底。 */
export function curatedKeyOf(group) {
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
export function curatedDefaultCompare(pa, pb) {
  const ra = pinnedRankOf(pa.g);
  const rb = pinnedRankOf(pb.g);
  if (ra !== rb) return ra - rb;
  return pb.power - pa.power || pa.c.tier - pb.c.tier || pa.c.index - pb.c.index || (pa.g.order ?? 0) - (pb.g.order ?? 0);
}

/** 性价比序：免费优先，其余按倍率升序；同档按能力降序。集合恒为同一批 30 个模型。 */
export function curatedCostCompare(pa, pb) {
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

export function isVoucherRoute(route) {
  return route?.voucher === true;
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
/** 池视图参数统一现读面板偏好：合并开关、性价比排序、代金券优先。 */
export function viewOptionsOf(readPreferences) {
  let prefs;
  try {
    prefs = typeof readPreferences === "function" ? readPreferences() : undefined;
  } catch {
    prefs = undefined;
  }
  return {
    merge: prefs && typeof prefs === "object" && typeof prefs.poolMergeModels === "boolean" ? prefs.poolMergeModels : undefined,
    costFirst: prefs && typeof prefs === "object" && typeof prefs.poolCostFirst === "boolean" ? prefs.poolCostFirst : undefined,
    voucherFirst: prefs && typeof prefs === "object" && prefs.poolVoucherFirst === true,
    showRoutes: prefs && typeof prefs === "object" && prefs.poolShowRoutes === true,
    autoBoostEffort: prefs && typeof prefs === "object" && prefs.poolAutoBoostEffort === true,
    // ux-v14：当日将过期积分优先烧（默认开）；关掉后完全回到旧行为（粘性与静态排序压过一切）。
    burnExpiringFirst: !(prefs && typeof prefs === "object" && prefs.poolBurnExpiringFirst === false),
  };
}

/**
 * 需求 7：切模型时把思考强度自动调到该候选的**最高声明档**。
 * 从 thinkingLevelMap（EFFORT_LEVELS 从弱到强）取最后一个非 null 档，
 * 再用 translateEffort 落到上游拼写。没有声明档位就沿用调用方的值（或删掉）。
 */
export function highestEffortOf(candidate, incoming) {
  const map = candidate?.thinkingLevelMap;
  if (!map || typeof map !== "object") {
    return { wire: translateEffort(candidate, incoming), from: incoming, boosted: false };
  }
  let top;
  for (const level of EFFORT_LEVELS) {
    if (map[level] !== null && map[level] !== undefined) top = level;
  }
  if (top === undefined) {
    return { wire: translateEffort(candidate, incoming), from: incoming, boosted: false };
  }
  const wire = translateEffort(candidate, top);
  const boosted = (incoming === undefined || String(incoming).toLowerCase() !== String(top).toLowerCase());
  return { wire, from: incoming, boosted };
}
