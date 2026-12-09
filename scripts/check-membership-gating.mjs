/**
 * 会员模型门控与路由修复回归测试（离线确定性）：
 *   1. detectTraeUserIdentities：免费号 [0]、付费 Pro/Lite 识别、trial_status 放行、空包未知
 *   2. parseRateRegistry：提取 access.data.identity_list + rate
 *   3. createCatalog + createTraeAdapter：免费号过滤 qwen4-max / kimi-k3.1-pro* / glm-5.4 并记入 lockedModels，透出数值 rate
 *   4. qiniuRoute：已过期的 qiniu/conatus-free 自动下架，未过期的 nemotron 保留
 *   5. shared/pool.js：deepseek-v4.1-flash-1017 别名合并进 deepseek-v4.1-flash
 *   6. doubao：applyDoubaoModelLockStates 隐藏 needUpgrade:true 模型并在取消锁定时恢复
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tempHome = mkdtempSync(join(tmpdir(), "camel-gate-test-"));
process.env.DSH_HOME = tempHome;
process.env.DSH_POOL_BURN_FIRST_DISABLE = "1";
process.env.DSH_POOL_EXPIRY_REGISTRY_DISABLE = "1";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@deepseek-ai/dsh-home-paths") {
      return {
        url: "data:text/javascript,export function getDshHomeDir(){return process.env.DSH_HOME||process.cwd();}export function resolveDshHome(){return process.env.DSH_HOME||process.cwd();}",
        shortCircuit: true,
      };
    }
    if (specifier === "@deepseek-ai/schemastery") {
      return {
        url: "data:text/javascript,const p=new Proxy(function(){},{get(t,k){if(k in t)return t[k];return ()=>p;}});export default p;",
        shortCircuit: true,
      };
    }
    if (specifier === "@earendil-works/pi-ai") {
      return {
        url: "data:text/javascript,export function createProvider(cfg){return {id:cfg.id,name:cfg.name,models:cfg.models};}",
        shortCircuit: true,
      };
    }
    if (specifier === "@earendil-works/pi-ai/api/openai-completions.lazy") {
      return {
        url: "data:text/javascript,export function openAICompletionsApi(){return {};}",
        shortCircuit: true,
      };
    }
    if (specifier === "@deepseek-ai/dsh-llm-pi-ai") {
      return {
        url: "data:text/javascript,export class PiAiAdapter{constructor(o){this.options=o;}async listModels(){return [];}}",
        shortCircuit: true,
      };
    }
    if (specifier === "@deepseek-ai/dsh-llm") {
      return {
        url: "data:text/javascript,export function resolveRetryPolicy(v){return v||{};}",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  detectTraeUserIdentities,
  parseRateRegistry,
  createCatalog,
  createTraeAdapter,
} = await import("../lib/providers/trae/index.js");
const { qiniuRoute } = await import("../lib/providers/pool/routes-builtin.js");
const {
  registerPoolRoute,
  mergedModelGroups,
  routeModelDiagnostics,
} = await import("../lib/shared/pool.js");
const {
  doubaoModels,
  applyDoubaoModelLockStates,
} = await import("../lib/providers/doubao/index.js");

try {
  // 1) detectTraeUserIdentities
  assert.deepEqual(
    detectTraeUserIdentities({
      trial_status: { is_in_trial: false },
      user_entitlement_pack_list: [
        { display_desc: "大学生身份认证奖励", expire_time: 1999502261, entitlement_base_info: { product_type: 2, ent_status: 0 } },
        { display_desc: "免费", expire_time: 1998732799, entitlement_base_info: { product_type: 0, ent_status: 0, entitlement_id: "free_utc_1", product_extra: { subscription_extra: { period_type: 0 } } } },
      ],
    }),
    [0],
    "免费账号仅含 product_type=0 订阅 + 积分包时应识别为 [0]",
  );

  assert.deepEqual(
    detectTraeUserIdentities({
      trial_status: { is_in_trial: false },
      user_entitlement_pack_list: [
        { display_desc: "免费", expire_time: 1998732799, entitlement_base_info: { product_type: 0, ent_status: 0 } },
        { display_desc: "会员 Pro", group_name: "Pro", expire_time: 1999999999, entitlement_base_info: { product_type: 1, ent_status: 0, product_extra: { subscription_extra: { period_type: 1 } } } },
      ],
    }),
    [0, 1],
    "有效 Pro 会员应识别为 [0, 1]",
  );

  assert.deepEqual(
    detectTraeUserIdentities({
      trial_status: { is_in_trial: false },
      user_entitlement_pack_list: [
        { display_desc: "会员 Lite", expire_time: 1999999999, entitlement_base_info: { product_type: 1, ent_status: 0 } },
      ],
    }),
    [0, 5],
    "有效 Lite 会员应识别为 [0, 5]",
  );

  assert.equal(
    detectTraeUserIdentities({
      trial_status: { is_in_trial: true },
      user_entitlement_pack_list: [
        { display_desc: "免费", expire_time: 1998732799, entitlement_base_info: { product_type: 0, ent_status: 0 } },
      ],
    }),
    null,
    "试用期账号应返回 null（不拦截）",
  );

  assert.equal(detectTraeUserIdentities({}), undefined, "缺少 pack 列表时返回 undefined");

  // 2) parseRateRegistry 提取 identityList + rate
  const parsedRates = parseRateRegistry({
    function_configs: [
      {
        config_info_list: [
          {
            config_name: "qwen4-max",
            display_contact_config: JSON.stringify({
              consumption_rate: { data: { rate: 0.69 } },
              access: { data: { identity_list: [5, 1, 2, 3, 100] } },
            }),
          },
          {
            config_name: "qwen3.8-max",
            display_contact_config: JSON.stringify({
              consumption_rate: { data: { rate: 1.5 } },
              access: { data: { identity_list: [0, 5, 1, 2, 3, 100] } },
            }),
          },
        ],
      },
    ],
  });
  assert.deepEqual(parsedRates.get("qwen4-max")?.identityList, [5, 1, 2, 3, 100]);
  assert.equal(parsedRates.get("qwen4-max")?.rate, 0.69);
  assert.deepEqual(parsedRates.get("qwen3.8-max")?.identityList, [0, 5, 1, 2, 3, 100]);

  // 3) createCatalog + createTraeAdapter 过滤未解锁模型并透传数值 rate
  const catalogPath = join(tempHome, "trae-models-test.json");
  writeFileSync(
    catalogPath,
    JSON.stringify({
      models: [
        {
          id: "qwen4-max",
          name: "Qwen4-Max",
          contextWindow: 1000000,
          maxTokens: 64000,
          supportsImages: true,
          rate: 0.69,
          raw: { features: { access: { data: { identity_list: [1, 2, 3, 100] } } } },
        },
        {
          id: "kimi-k3.1-pro",
          name: "Kimi-K3.1-Pro",
          contextWindow: 256000,
          maxTokens: 64000,
          supportsImages: true,
          rate: 1.2,
          raw: { features: { access: { data: { identity_list: [5, 1, 2, 3, 100] } } } },
        },
        {
          id: "glm-5.4",
          name: "GLM-5.4",
          contextWindow: 200000,
          maxTokens: 64000,
          supportsImages: true,
          raw: { features: { access: { data: { identity_list: [0, 5, 1, 2, 3, 100] } } } },
        },
        {
          id: "qwen3.8-max",
          name: "Qwen3.8-Max",
          contextWindow: 1000000,
          maxTokens: 64000,
          supportsImages: true,
          rate: 1.5,
          raw: { features: { access: { data: { identity_list: [0, 5, 1, 2, 3, 100] } } } },
        },
      ],
    }),
    "utf8",
  );
  const catalog = createCatalog({ config: () => ({ modelCatalogFile: catalogPath }) });
  // live rates 更新 glm-5.4 为付费专属（模拟上游把旧快照里免费模型改成付费）
  catalog.setRates(
    new Map([
      ["glm-5.4", { id: "glm-5.4", rate: 0.78, identityList: [5, 1, 2, 3, 100] }],
      ["qwen4-max", { id: "qwen4-max", rate: 0.69, identityList: [5, 1, 2, 3, 100] }],
      ["kimi-k3.1-pro", { id: "kimi-k3.1-pro", rate: 1.2, identityList: [5, 1, 2, 3, 100] }],
      ["qwen3.8-max", { id: "qwen3.8-max", rate: 1.5, identityList: [0, 5, 1, 2, 3, 100] }],
    ]),
  );
  catalog.setUserIdentities([0]);
  assert.deepEqual(catalog.current().map((m) => m.id), ["qwen4-max", "kimi-k3.1-pro", "glm-5.4", "qwen3.8-max"], "会员门控关闭后免费号也能看见全部模型");
  assert.deepEqual(catalog.lockedModels(), [], "门控关闭后不应有 lockedModels");

  const adapter = createTraeAdapter({
    shim: { baseUrl: () => "http://127.0.0.1:1" },
    catalog,
    settings: () => ({ function: "solo_agent" }),
  });
  const adapterModels = adapter.models();
  assert.equal(adapterModels.length, 4);
  assert.equal(adapterModels[0].id, "qwen4-max");
  assert.equal(adapterModels[0].rate, 0.69, "createTraeAdapter.models() 必须透出数值 rate");

  catalog.setUserIdentities(null);
  assert.equal(catalog.current().length, 4, "付费/无限身份应放行全部 4 个模型");
  assert.deepEqual(catalog.lockedModels(), []);

  // 4) qiniuRoute：已过期的 qiniu/conatus-free 自动过滤
  const qRoute = qiniuRoute(async () => "fake-key");
  const qModels = qRoute.models();
  assert.equal(
    qModels.some((m) => m.id === "qiniu/conatus-free"),
    false,
    "已过期的 qiniu/conatus-free 不应继续出现在七牛免费路由里",
  );
  assert.equal(
    qModels.some((m) => m.id === "nvidia/nemotron-3-ultra-550b-a55b0-free"),
    true,
    "长期免费的 nemotron 应保留在七牛路由里",
  );

  // 5) shared/pool.js：deepseek-v4.1-flash-1017 别名合并进 deepseek-v4.1-flash
  const relCodearts = registerPoolRoute({
    key: "mock-codearts",
    kind: "codearts",
    displayName: "MockCodeArts",
    priority: 3,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: async () => "t",
    models: () => [
      { id: "deepseek-v4.1-flash-1017", name: "DeepSeek-V4.1-Flash-1017", contextWindow: 1048576, maxTokens: 65536, input: ["text", "image"], reasoning: true, rate: 0.18 },
    ],
  });
  const relOther = registerPoolRoute({
    key: "mock-trae",
    kind: "trae",
    displayName: "MockTrae",
    priority: 1,
    chatUrl: () => "http://127.0.0.1:1/v1/chat/completions",
    token: async () => "t",
    models: () => [
      { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", contextWindow: 1000000, maxTokens: 64000, input: ["text", "image"], reasoning: true, rate: 0.06 },
    ],
  });
  try {
    const groups = mergedModelGroups();
    const flashGroup = groups.find((g) => g.poolId === "deepseek-v4.1-flash");
    assert.ok(flashGroup, "deepseek-v4.1-flash 组应存在");
    assert.deepEqual([...flashGroup.candidates.keys()].sort(), ["mock-codearts", "mock-trae"], "deepseek-v4.1-flash-1017 应合并进 deepseek-v4.1-flash");
    const diag = routeModelDiagnostics().find((d) => d.key === "mock-codearts");
    assert.deepEqual(diag?.droppedModels ?? [], [], "deepseek-v4.1-flash-1017 不应被丢弃");
  } finally {
    relCodearts();
    relOther();
  }

  // 6) doubao：applyDoubaoModelLockStates 隐藏 needUpgrade:true 模型并支持恢复
  const initialCount = doubaoModels().length;
  const changedLock = applyDoubaoModelLockStates([
    { key: "person-qwen4-max", needUpgrade: true },
    { key: "person-glm-5-4", needUpgrade: false },
  ]);
  assert.equal(changedLock, true, "锁定 qwen4-max 后应触发目录变更");
  assert.equal(doubaoModels().some((m) => m.id === "qwen4-max"), false, "needUpgrade=true 时豆包应过滤 qwen4-max");
  assert.equal(doubaoModels().length, initialCount - 1);

  const changedUnlock = applyDoubaoModelLockStates([
    { key: "person-qwen4-max", needUpgrade: false },
    { key: "person-glm-5-4", needUpgrade: false },
  ]);
  assert.equal(changedUnlock, true, "解锁后应触发恢复");
  assert.equal(doubaoModels().some((m) => m.id === "qwen4-max"), true);
  assert.equal(doubaoModels().length, initialCount);

  console.log("CHECK_MEMBERSHIP_GATING_PASSED");
} finally {
  try { rmSync(tempHome, { recursive: true, force: true }); } catch {}
}
