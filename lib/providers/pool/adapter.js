import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { freeModelGroups, modelCatalog, resolvePoolModelGroup } from "../../core/model-catalog.js";
import { EFFORT_LEVELS, modelDisplayName, viewOptionsOf } from "../../core/model-policy.js";
import { FREE_AUTO_MODEL, NO_COST, POOL_DISPLAY_NAME, POOL_PROVIDER } from "../../core/pool-options.js";
import { poolProviderActive } from "../../core/route-table.js";
import { POOL_STREAM_IDLE_TIMEOUT_MS } from "../../core/stream-pipeline.js";
import { resolveRetryPolicy } from "../../shared/host.js";
import { withLegacyImageBudget } from "../../shared/http.js";

function buildFreeAutoModel(baseUrl, freeGroups) {
  const contextWindow = freeGroups.length > 0
    ? Math.max(128000, Math.min(...freeGroups.map((g) => g.contextWindow ?? 200000)))
    : 200000;
  return {
    id: FREE_AUTO_MODEL,
    name: "免费自动路由 (仅限免/0倍率 · 记忆专用)",
    api: "openai-completions",
    provider: POOL_PROVIDER,
    baseUrl,
    input: ["text"],
    reasoning: false,
    cost: NO_COST,
    contextWindow,
    maxTokens: 32000,
    compat: { maxTokensField: "max_tokens" },
  };
}

const REQUEST_IMAGE_BUDGETS = {
  maxRequestImageBytes: 20971520,
  requestImagePixelBudget: 4194304,
  requestImageMaxBytes: 1048576,
  // 宿主 dsh-llm-pi-ai 0.1.6+ 的 resolveImageRequestBudget 会用 requestImageBudgetCount
  // 把 maxRequestImageBytes 均分成「单图硬上限」：缺这个键 → allocatedBytes = NaN →
  // maxImageBytes = NaN，而 NaN < 1 为假、校验放行，于是每个带图请求都在读图阶段
  // 以 `Image request maxImageBytes must be a positive integer.`(INVALID_ATTACHMENT_REF) 失败。
  requestImageBudgetCount: 20,
  // 解析后的 profile 读的是 maxImageBytes；requestImageMaxBytes 只是配置层的字段名。
  maxImageBytes: 1048576,
};
const INERT_AUTH = {
  credentials: {
    async read() {},
    async list() { return []; },
    async modify() { throw new Error("dsh-pool: the pool route has no pi-ai credential lifecycle"); },
    async delete() {},
  },
  authContext: {
    async env() {},
  },
};

/** 模型组支持的思考档，不支持的为 null。 */
function effortLevelsOf(group) {
  const levels = Object.fromEntries(EFFORT_LEVELS.map((level) => [level, null]));
  if (group.reasoning) {
    for (const level of Object.keys(group.thinkingLevelMap ?? {})) levels[level] = level;
  }
  return levels;
}

/**
 * 默认思考档，toPoolModel 与 modelInfo 共用，保证宿主两处看到的一致。
 *
 * ux-v10 起取最弱的可用档，需要更强时由用户手动选或打开自动提档开关。
 * 跳过 off/minimal：默认关掉思考会明显掉代码质量；只有这两档时才退回最低档。
 */
function pickDefaultEffort(group) {
  const levels = effortLevelsOf(group);
  const available = EFFORT_LEVELS.filter((level) => levels[level] !== null);
  return available.find((level) => level !== "off" && level !== "minimal") ?? available[0];
}

/** 把合并后的模型组翻译成 pi-ai 描述符。baseUrl 每次现取；showRoutes 决定是否拼渠道名。 */
function toPoolModel(group, baseUrl, showRoutes) {
  // 某些渠道只声明 reasoning，未列出任何实际可用的档位。宿主 0.3 拒绝空 efforts。
  const defaultEffort = pickDefaultEffort(group);
  return {
    id: group.poolId,
    name: modelDisplayName(group, showRoutes === true || group.unmerged === true),
    api: "openai-completions",
    provider: POOL_PROVIDER,
    baseUrl,
    input: group.input.slice(),
    reasoning: defaultEffort !== undefined,
    thinkingLevelMap: effortLevelsOf(group),
    defaultEffort,
    cost: NO_COST,
    contextWindow: group.contextWindow ?? 200000,
    maxTokens: group.maxTokens ?? 32000,
    compat: { maxTokensField: "max_tokens" },
  };
}

const BOOT_PLACEHOLDER = [
  {
    id: "dsh-pool-booting",
    name: "积分池（等待渠道就绪）",
    api: "openai-completions",
    provider: POOL_PROVIDER,
    baseUrl: "http://127.0.0.1:1/v1",
    input: ["text"],
    reasoning: false,
    cost: NO_COST,
    contextWindow: 128000,
    maxTokens: 32000,
    compat: { maxTokensField: "max_tokens" },
  },
];

/**
 * pi-ai adapter：保留 PiAiAdapter 的流式/档位/附件能力，只在"池没开"时把
 * 模型列表清空 —— 宿主据此隐藏整个 provider 分组。
 */
class PoolPiAiAdapter extends PiAiAdapter {
  constructor(options) {
    super(options);
    this.waitForModel = options.waitForModel;
    this.isShutdown = options.isShutdown;
    this.isPoolActive = typeof options.isPoolActive === "function" ? options.isPoolActive : poolProviderActive;
    this.resolveFallbackModel = typeof options.resolveFallbackModel === "function" ? options.resolveFallbackModel : undefined;
    this.readViewOptions = typeof options.readViewOptions === "function" ? options.readViewOptions : undefined;
  }

  async listModels(provider) {
    if (!this.isPoolActive()) return [];
    try {
      await this.waitForModel?.();
    } catch (error) {
      if (this.isShutdown?.()) return [];
      throw error;
    }
    return this.isPoolActive() ? super.listModels(provider) : [];
  }

  async resolveModel(provider, model, signal) {
    await this.waitForModel?.(model, signal);
    return super.resolveModel(provider, model, signal);
  }

  async prepareCall(provider, model, signal) {
    await this.waitForModel?.(model, signal);
    return super.prepareCall(provider, model, signal);
  }

  async *stream(options) {
    await this.waitForModel?.(options.model, options.signal);
    yield* super.stream(options);
  }

  modelInfo(snapshot, provider, model) {
    const info = super.modelInfo(snapshot, provider, model);
    // 宿主 0.3 的 reasoning 没有 supported 字段，efforts 是 { id, name } 对象；旧版是字符串数组。
    if (provider === POOL_PROVIDER && info?.reasoning && info.reasoning.supported !== false && Array.isArray(info.reasoning.efforts)) {
      const view = this.readViewOptions ? this.readViewOptions() : {};
      const group = resolvePoolModelGroup(model, view);
      const eff = group ? pickDefaultEffort(group) : undefined;
      if (eff && info.reasoning.efforts.some((item) => (typeof item === "string" ? item : item?.id) === eff)) {
        return { ...info, reasoning: { ...info.reasoning, defaultEffort: eff } };
      }
    }
    return info;
  }

  modelOf(snapshot, provider, model) {
    try {
      return super.modelOf(snapshot, provider, model);
    } catch (error) {
      if (
        provider === POOL_PROVIDER &&
        error &&
        error.code === "UNKNOWN_MODEL" &&
        this.isPoolActive() &&
        this.resolveFallbackModel !== undefined
      ) {
        const fallback = this.resolveFallbackModel(model);
        if (fallback !== undefined) return fallback;
      }
      throw error;
    }
  }
}

export function createPoolAdapter(options) {
  const { proxy, resolveAttachments } = options;
  /*
   * 「池是否启用」现读面板偏好，而不是只认模块里的旗标。
   *
   * 旗标只在 apply 时写过一次，而面板是把 poolEnabled 写进设置段（本插件随之热重载，
   * 但列表缓存不一定跟着刷）。现读偏好才能保证"面板一关，选择器里立刻没有积分池"，
   * 不必等重启；旗标留给状态文档与外部探针用。
   */
  const enabled = () => {
    const prefs = typeof options.readPreferences === "function" ? options.readPreferences() : undefined;
    if (prefs !== null && typeof prefs === "object" && typeof prefs.poolEnabled === "boolean") return prefs.poolEnabled;
    return poolProviderActive();
  };
  const buildModels = () => {
    if (!enabled()) return [];
    const baseUrl = proxy.baseUrl() + "/v1";
    const view = viewOptionsOf(options.readPreferences);
    const { groups, free } = modelCatalog(view);
    const models = groups.map((group) => toPoolModel(group, baseUrl, view.showRoutes));
    if (free.length > 0) {
      models.push(buildFreeAutoModel(baseUrl, free));
    }
    return models;
  };
  const resolveFallbackModel = (modelId) => {
    if (!enabled()) return undefined;
    const view = viewOptionsOf(options.readPreferences);
    if (modelId === FREE_AUTO_MODEL) return buildFreeAutoModel(proxy.baseUrl() + "/v1", freeModelGroups(view));
    const group = resolvePoolModelGroup(modelId, view);
    if (!group) return undefined;
    return toPoolModel(group, proxy.baseUrl() + "/v1", view.showRoutes);
  };
  // 只构建一次：旧写法 `buildModels().length > 0 ? buildModels()` 会调用两次
  // （每次都跑一遍 mergedModelGroups 全量合并），且两趟结果可能不一致。
  const bootModels = options.waitForModel ? [] : buildModels();
  const provider = {
    ...createProvider({
      id: POOL_PROVIDER,
      name: POOL_DISPLAY_NAME,
      auth: {
        apiKey: {
          name: "积分池回环凭据（插件进程内自签）",
          async resolve({ credential }) {
            const apiKey = credential?.key;
            return apiKey === undefined || apiKey.length === 0
              ? undefined
              : { auth: { apiKey }, source: "积分池" };
          },
        },
      },
      models: bootModels.length > 0 ? bootModels : BOOT_PLACEHOLDER,
      api: openAICompletionsApi(),
    }),
    getModels: () => {
      const models = buildModels();
      return models.length > 0 ? models : BOOT_PLACEHOLDER;
    },
  };
  const profile = {
    provider: POOL_PROVIDER,
    displayName: POOL_DISPLAY_NAME,
    streamIdleTimeoutMs: POOL_STREAM_IDLE_TIMEOUT_MS,
    // 池已在路由层做 failover，宿主侧重试只留兜底：最多 2 次、退避 300ms→1.5s、
    // 不含 TRANSPORT（"流被截断/没 finish_reason"交给池换路由，宿主重试只会
    // 把一次失败放大成多轮死等 = 用户看到的「答完还在思考」）。
    retryPolicy: resolveRetryPolicy({
      mode: "normal",
      maxRetries: 2,
      retryableCodes: ["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT"],
      backoff: { initialDelayMs: 300, maxDelayMs: 1500, jitterRatio: 0.1 },
    }, "dsh-pool retryPolicy"),
    configuredMaxTokens: new Map(),
    modelErrors: new Map(),
    ...REQUEST_IMAGE_BUDGETS,
    piProvider: provider,
  };
  const profiles = new Map([[POOL_PROVIDER, profile]]);
  return new PoolPiAiAdapter({
    waitForModel: options.waitForModel,
    isShutdown: options.isShutdown,
    profiles: () => profiles,
    auth: INERT_AUTH,
    resolveApiKey: async () => proxy.token(),
    // 池开关现读偏好：面板关掉后选择器里立刻消失，不必等重启。
    isPoolActive: enabled,
    resolveFallbackModel,
    readViewOptions: () => viewOptionsOf(options.readPreferences),
    ...(resolveAttachments === undefined
      ? {}
      : {
          resolveAttachments: () => {
            const store = resolveAttachments();
            return store === undefined
              ? undefined
              : withLegacyImageBudget(store, REQUEST_IMAGE_BUDGETS.requestImagePixelBudget);
          },
        }),
  });
}
