import {
  EFFORT_LEVELS,
  canonicalId,
  canonicalPoolModelKey,
  curatedCostCompare,
  curatedDefaultCompare,
  curatedEntryOfId,
  curatedKeyOf,
  hasRegisteredRoutePrefix,
  isVoucherRoute,
  normName,
  num,
  strengthOf,
  stripRateSuffix,
} from "./model-policy.js";
import { FREE_AUTO_MODEL } from "./pool-options.js";
import {
  costFirstDefault,
  entryOf,
  indexedTurnCache,
  mergeModelsDefault,
  poolRoutes,
  registry,
  topologyVersion,
} from "./route-table.js";
import { hiddenMatcher } from "../shared/hidden.js";
import { creditTime } from "../shared/credit-expiry.js";
import { modelPricing } from "../shared/model-pricing.js";

function readHidden(route) {
  try {
    const ids = route.hidden?.();
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
  } catch {
    return null;
  }
}

/** One materialized iterable per route and listing. Never reused for dispatch. */
function readCatalog(visibility) {
  const snapshot = new Map();
  for (const { route } of registry.slice()) {
    const ids = visibility ? visibility.get(route) : readHidden(route);
    const isHidden = ids === null ? () => true : hiddenMatcher(ids);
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
      modelList = [];
    }
    snapshot.set(route, { modelList, isHidden });
  }
  return snapshot;
}

// 宿主重列、状态页和 /v1/models 共用一次展示目录。派发和发请求前的限免检查始终现读。
// 只留一份，拓扑/可见性/排序变化立即失效，命中也不缓存余额、熔断或调度顺序。
let listing;
export function displayCatalog(view = {}) {
  const now = Date.now();
  const visibility = new Map(registry.map(({ route }) => [route, readHidden(route)]));
  const key = JSON.stringify([topologyVersion, view.merge ?? mergeModelsDefault,
    view.costFirst ?? costFirstDefault, [...visibility.values()]]);
  if (listing?.key === key && now >= listing.at && now < listing.until) return listing;

  const snapshot = readCatalog(visibility);
  const groups = mergedModelGroups(view, snapshot);
  const free = freeModelGroups(view, snapshot);
  // 短 TTL 也不能跨越定时优惠的开始/结束边界。
  let until = now + 1000;
  const cap = value => {
    const at = creditTime(value);
    if (at > now && at < until) until = at;
  };
  for (const { modelList } of snapshot.values()) {
    for (const model of modelList) {
      if (!model || typeof model.id !== "string") continue;
      cap(model.freeFrom);
      cap(model.freeUntil);
      if (Array.isArray(model.promotions)) {
        for (const offer of model.promotions) { cap(offer?.start); cap(offer?.end); }
      }
    }
  }
  // 后续派发可能按另一合并模式覆盖全局诊断，状态页取与本次目录配套的快照。
  listing = { key, at: now, until, groups, free, diagnostics: new Map(routeDiagnostics) };
  return listing;
}

/** @param {{merge?:boolean, costFirst?:boolean}} [view] */
export function modelCatalog(view = {}) {
  const { groups, free } = displayCatalog(view);
  return { groups: groups.filter(group => group.poolId !== FREE_AUTO_MODEL), free };
}

let turnCacheClearScheduled = false;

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
export const routeDiagnostics = new Map();
export function routeModelDiagnostics() {
  return [...routeDiagnostics.entries()].map(([key, value]) => ({ key, ...value }));
}
export function mergedModelGroups(options = {}, snapshot = readCatalog()) {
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
    // 通过路由契约 allowUncuratedModels 放行非白名单模型（如自定义线路、豆包、灵犀），仍参与同名归并。
    if (route.allowUncuratedModels === true) customRouteKeys.add(route.key);
    if (!snapshot.has(route)) continue;
    const { modelList, isHidden } = snapshot.get(route);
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
export function freeModelGroups(options = {}, snapshot = readCatalog()) {
  const groups = new Map();
  for (const route of poolRoutes()) {
    if (isVoucherRoute(route)) continue;
    if (!snapshot.has(route)) continue;
    const { modelList, isHidden } = snapshot.get(route);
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
  const hasRoutePrefix = hasRegisteredRoutePrefix(lower);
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
