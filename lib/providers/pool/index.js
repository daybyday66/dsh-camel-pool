// Host composition root and compatibility exports. Business logic lives in core/.
import { setTimeout as delay } from "node:timers/promises";
import { readRegistry } from "../../channel-registry.js";
import { breakerReport, clearBreakers } from "../../core/circuit-breaker.js";
import { invalidatePoolCredits, refreshPoolCredits } from "../../core/credits-service.js";
import { displayCatalog, resolvePoolModelGroup } from "../../core/model-catalog.js";
import { viewOptionsOf } from "../../core/model-policy.js";
import { FREE_AUTO_MODEL, POOL_PROVIDER } from "../../core/pool-options.js";
import { registerPoolRoute } from "../../core/route-registry.js";
import {
  onPoolRoutesChanged,
  poolRoutes,
  setPoolCostFirstPreference,
  setPoolMergePreference,
  setPoolProviderActive,
  setPoolVoucherPreference,
} from "../../core/route-table.js";
import { poolStatusDocument } from "../../core/status-document.js";
import { waitForRoute } from "../../core/stream-reader.js";
import { optionalProviders } from "../optional.js";
import { createDriverRoute } from "../../drivers/registry.js";
import { createPoolAdapter } from "./adapter.js";
import { mountAutoRoutes, mountOptionalRoute } from "./auto-routes.js";
import { createPoolSetup } from "./onboarding.js";
import { registerCustomRoutes } from "./custom-routes.js";
import { createPoolProxy } from "./proxy.js";
import {
  bailianRoute,
  createBailianCreditsReader,
  createBailianKeyReader,
  createQiniuKeyReader,
  qiniuRoute,
} from "./routes-builtin.js";
import { dshHomeDir } from "../../shared/dsh-home.js";
import { hostDisposer, injectOptional, optionalService } from "../../shared/host.js";
import { loopbackRequest, safeMessage, writeJson } from "../../shared/http.js";
import { flushUsage } from "../../shared/usage.js";
import { logPoolEvent } from "../../state/route-log.js";
import { singleFlight } from "../../state/single-flight.js";
import { existsSync } from "node:fs";
import { join } from "node:path";

const providers = await optionalProviders;
const { codearts, doubao } = Object.fromEntries(providers.map(({ kind, provider }) => [kind, provider]));

export const POOL_STATUS_PATH = "/plugins/dsh-pool/status";
/** 冷却快照 / 手动清冷却（重登录后不用干等 10 分钟）。 */
export const POOL_BREAKERS_PATH = "/plugins/dsh-pool/breakers";

/**
 * 挂载池 provider。
 *
 * config.readPreferences：返回面板偏好（poolEnabled / poolVoucherFirst）；
 * 不传就按"开 / 代金券殿后"处理。
 */
export function apply(ctx, config = {}) {
  for (const { kind, provider } of providers) {
    if (provider.loadError) ctx.logger?.warn?.("dsh-pool: 跳过无法加载的可选渠道 " + kind, provider.loadError);
  }
  const readPreferences =
    typeof config.readPreferences === "function"
      ? config.readPreferences
      : typeof config.preferences?.read === "function"
        ? config.preferences.read
        : () => undefined;
  const initial = readPreferences() ?? {};
  setPoolProviderActive(initial.poolEnabled !== false);
  setPoolVoucherPreference(initial.poolVoucherFirst === true);
  // 需求 2/3：合并开关与性价比排序开关写进模块级默认值；真正的活值仍由
  // viewOptionsOf(readPreferences) 每次请求现读，这里只保证未提供配置时的初值。
  setPoolMergePreference(initial.poolMergeModels !== false);
  setPoolCostFirstPreference(initial.poolCostFirst === true);

  const disposers = [];
  let disposed = false;
  const initialCreds = Promise.withResolvers();
  const live = new Map();
  const setupReady = Promise.withResolvers();
  let credCtx = ctx;
  const credScope = {
    get: (name) => optionalService(credCtx, name) ?? optionalService(ctx, name),
  };
  let agentsCtx = ctx;
  const localApiCtx = {
    get: (name) => optionalService(agentsCtx, name) ?? optionalService(ctx, name) ?? optionalService(ctx?.root, name),
  };
  const addDisposer = (fn) => {
    if (typeof fn !== "function") return;
    if (disposed) {
      try { fn(); } catch {}
      return;
    }
    disposers.push(fn);
  };
  const disposeAll = () => {
    if (disposed) return;
    disposed = true;
    initialCreds.resolve();
    setupReady.resolve();
    try { flushUsage(); } catch { /* 退出落盘失败不影响回收 */ }
    for (const fn of disposers.reverse()) {
      try { fn(); } catch { /* 单个清理失败不影响其余 */ }
    }
  };
  try {
    ctx.effect(() => disposeAll, "dsh-pool: lifecycle");
  } catch {
    /* 宿主没有 effect 平面：进程退出时自然回收 */
  }

  const { channels, explicit } = readRegistry();
  const hasKind = kind => channels.some(entry => entry.kind === kind);
  // llm.registerAdapter 必须在 apply 的同步阶段执行。先占用 provider，再启动
  // 回环端口与渠道。重载交接期间仅旧实例持有端点，避免新端点覆盖后又被关闭。
  const proxy = createPoolProxy({ readPreferences, logger: ctx.logger, ctx: localApiCtx, deferListen: true });
  const shutdown = new AbortController();
  const waiting = new Set();
  let warming = true;
  let queued = false;
  const publish = () => {
    if (disposed) return;
    for (const check of [...waiting]) check();
    try { ctx.emit?.("llm/adapters-updated"); } catch { /* 兼容旧版宿主 */ }
  };
  // 多个驱动在同一轮预热中陆续挂载，合并同步突发的全量重列。就绪后仍逐次即时通知。
  const notify = () => {
    if (disposed || queued) return;
    if (!warming) return publish();
    queued = true;
    queueMicrotask(() => { queued = false; publish(); });
  };
  addDisposer(() => {
    shutdown.abort();
    proxy.close();
  });
  const waitForModel = async (model, signal) => {
    const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal;
    await waitForRoute(() => proxy.ready, stop);
    stop.throwIfAborted();
    if (!warming || readPreferences()?.poolEnabled === false) return;
    const available = () => model === undefined
      ? displayCatalog(viewOptionsOf(readPreferences)).groups.length > 0
      : model === FREE_AUTO_MODEL
        ? displayCatalog(viewOptionsOf(readPreferences)).free.length > 0
        : !!resolvePoolModelGroup(model, viewOptionsOf(readPreferences));
    if (available()) return;
    // 仅等待当前会话所需的模型，独立于其它渠道的登录与目录刷新。
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        stop.removeEventListener("abort", cancel);
        waiting.delete(check);
        if (error) reject(error); else resolve();
      };
      const cancel = () => finish(stop.reason);
      const check = () => {
        try { if (!warming || available()) finish(); }
        catch (error) { finish(error); }
      };
      const timer = setTimeout(finish, 8000);
      waiting.add(check);
      stop.addEventListener("abort", cancel, { once: true });
      if (stop.aborted) cancel();
    });
  };

  const start = async () => {
    const adapter = createPoolAdapter({
      proxy,
      readPreferences,
      waitForModel,
      isShutdown: () => disposed || shutdown.signal.aborted,
      resolveAttachments: () => optionalService(ctx, "attachments"),
    });
    for (let attempt = 0; ; attempt++) {
      if (disposed) return;
      try {
        addDisposer(hostDisposer(ctx.llm.registerAdapter([POOL_PROVIDER], adapter)));
        break;
      } catch (error) {
        // Cordis 可能在旧实例清理完成之前创建下一代。只重试注册冲突，不接管其它插件的句柄。
        if (error?.code !== "DUPLICATE_ADAPTER" || attempt >= 10) throw error;
        await delay(Math.min(50 * 2 ** attempt, 1000), undefined, { signal: shutdown.signal });
      }
    }
    if (disposed) return;
    addDisposer(onPoolRoutesChanged(notify));
    proxy.listen();
    await proxy.ready;
    if (disposed) return;

    const load = async (kind, run) => {
      try { await run(); }
      catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: " + kind + " 暂不可用", error);
      }
    };
    const tasks = [];
    const optional = [];
    addDisposer(mountAutoRoutes({ ctx, readPreferences, load, tasks: optional }));
    // 所有渠道一律经 lib/drivers/registry.js 的 createDriverRoute / startDriverRoute 进池：
    // 驱动只管"怎么造路由"，可选加载、账号预检与释放语义留在这里。
    const hasCodearts = hasKind("codearts") || [".codearts-accounts.json", ".codearts-auth.json"]
      .some(name => existsSync(join(dshHomeDir(), name)));
    if (hasCodearts && codearts.codeartsRoute) {
      tasks.push(load("CodeArts", () => {
        addDisposer(registerPoolRoute(createDriverRoute("codearts", codearts.createCodeartsTokenReader())));
        addDisposer(codearts.startCodeartsRefresh?.(undefined, undefined, ctx.logger));
      }));
    }
    if (hasKind("doubao") && doubao.doubaoRoute) {
      tasks.push(load("豆包工作", () => addDisposer(registerPoolRoute(createDriverRoute("doubao", { logger: ctx.logger })))));
    }
    const credTasks = [
      load("百炼", async () => {
        const read = createBailianKeyReader(credScope);
        if (await read() && !disposed) {
          addDisposer(registerPoolRoute(bailianRoute(read, createBailianCreditsReader(credScope, config.loopbackBase))));
        }
      }),
      load("七牛", async () => {
        const read = createQiniuKeyReader(credScope);
        if (await read() && !disposed) addDisposer(registerPoolRoute(qiniuRoute(read)));
      }),
      load("自定义路由", async () => {
        await registerCustomRoutes({ live, readPreferences, ctx, logger: ctx.logger, signal: shutdown.signal, addDisposer });
      }),
    ];
    tasks.push(...credTasks);
    Promise.allSettled(credTasks).finally(() => initialCreds.resolve());
    for (const { kind, driver } of providers) {
      if (typeof driver?.start !== "function") continue;
      optional.push(load(kind, () => mountOptionalRoute({ driver, ctx, configured: hasKind(kind), addDisposer })));
    }
    await Promise.all(tasks);
    if (disposed) return;
    // A pending login must not delay ready, healthy models or the first credits
    // refresh. Keep waitForModel open for missing models until preflight ends.
    void Promise.allSettled(optional).then(() => {
      if (disposed) return;
      setupReady.resolve();
      warming = false;
      notify();
      void refreshPoolCredits({}).catch(() => {});
    });
    const timer = setInterval(() => {
      void refreshPoolCredits({}).catch(() => {});
    }, 10 * 60 * 1000);
    if (typeof timer.unref === "function") timer.unref();
    addDisposer(() => clearInterval(timer));
    void refreshPoolCredits({}).catch(() => {});
    ctx.logger?.info?.("dsh-pool: 积分池已挂载 → " + proxy.baseUrl());
  };

  config.onRuntime?.(createPoolSetup({
    ctx, config, credScope, providers, readPreferences, signal: shutdown.signal,
    addDisposer, live, ready: setupReady.promise, notify,
  }));
  void start().catch((error) => {
    if (disposed) return; // 热重载可早于代理完成 listen，主动关闭不算启动失败。
    ctx.logger?.error?.("dsh-pool: 积分池启动失败（其它渠道不受影响）", error);
    // 失败时把可能已经建起来的 timer/adapter/监听收掉，不能只关代理。
    disposeAll();
  });

  injectOptional(ctx, "agents", (scope) => {
    agentsCtx = scope;
  });

  injectOptional(ctx, "credentials", async (scope) => {
    credCtx = scope;
    await initialCreds.promise;
    if (disposed || shutdown.signal.aborted) return;
    try {
      await waitForRoute(() => proxy.ready, shutdown.signal);
    } catch {
      return;
    }
    if (disposed || shutdown.signal.aborted) return;
    const added = [];
    const hasRoute = (key) => poolRoutes().some((route) => route.key === key);
    if (!hasRoute("bailian")) {
      try {
        const read = createBailianKeyReader(credScope);
        if (await read() && !disposed && !hasRoute("bailian")) {
          addDisposer(registerPoolRoute(bailianRoute(read, createBailianCreditsReader(credScope, config.loopbackBase))));
          added.push("bailian");
        }
      } catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: 百炼 暂不可用", error);
      }
    }
    if (!hasRoute("qiniu")) {
      try {
        const read = createQiniuKeyReader(credScope);
        const key = await read().catch(() => "");
        if (key && !disposed && !hasRoute("qiniu")) {
          addDisposer(registerPoolRoute(qiniuRoute(read)));
          added.push("qiniu");
        }
      } catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: 七牛 暂不可用", error);
      }
    }
    if (!disposed && !shutdown.signal.aborted) {
      try {
        const before = new Set(poolRoutes().map((route) => route.key));
        await registerCustomRoutes({
          live, readPreferences,
          ctx: credScope,
          logger: ctx.logger,
          signal: shutdown.signal,
          addDisposer,
          skipExisting: true,
        });
        for (const route of poolRoutes()) {
          if (!before.has(route.key)) added.push(route.key);
        }
      } catch (error) {
        if (!disposed) ctx.logger?.warn?.("dsh-pool: 自定义路由 暂不可用", error);
      }
    }
    if (disposed || shutdown.signal.aborted) return;
    void refreshPoolCredits(added.length > 0 ? { only: added } : {}).catch(() => {});
  });

  injectOptional(ctx, "webServer", (webCtx) => {
    const details = new Map();
    try {
      ctx.effect(() => {
        const dispose = webCtx.webServer.register({
          kind: "exact",
          path: POOL_STATUS_PATH,
          handler: async (req, res) => {
            if (!loopbackRequest(req)) {
              writeJson(res, 403, { error: "request-not-trusted" });
              return;
            }
            if (req.method !== "GET") {
              writeJson(res, 405, { error: "method not allowed" });
              return;
            }
            try {
              const url = new URL(req.url ?? "/", "http://127.0.0.1");
              // 状态快照现读面板偏好：Config 字段是 volatile 引用，settings.update() 走
              // updateVolatile() 原地改内存，不写 profile patch、不触发 apply() 重跑；
              // 启动时写一次的模块级旗标会永久滞后，故把活值显式传给文档，与
              // forwardChat / enabled() 的现读口径保持一致（8.4 第 6/7 项）。
              const prefs = readPreferences() ?? {};
              const target = url.searchParams.get("route");
              // 详情复用账号摘要。超时也结束单飞，避免后续轮询一直复用挂起的请求。
              const optionalDetail = (key, read) => target !== null && target !== "codearts" ? undefined
                : singleFlight(details, key, () => waitForRoute(read, AbortSignal.timeout(5000))).catch(() => undefined);
              const auth = optionalDetail("auth", () => codearts.codeartsAuthStatus?.());
              const [doc, caDetail, caAuth] = await Promise.all([
                poolStatusDocument({
                  force: url.searchParams.get("refresh") === "1",
                  only: target === null ? undefined : [target],
                  ...viewOptionsOf(() => prefs),
                }),
                optionalDetail("detail", () => codearts.codeartsDetail?.(auth)),
                auth,
              ]);
              doc.active = prefs.poolEnabled !== false;
              doc.codearts = caDetail;
              doc.codeartsAuth = caAuth;
              // patch 标记：宿主是否已加载这一版池代码（26 模型白名单 / 确定性排序 /
              // 性价比开关 / 路由显示开关 / 积分过期跨路由 / 下拉只留合并模型 /
              // ux-v5 面板开关归入模型库 / ux-v6 免费语义收窄+思考强度默认最高档+
              // 下拉显示开关重整+渠道中心残留入口清理 / ux-v7 Gemini 4 模型收敛+
              // 官方用量限额区块与本机同步端点 / ux-v8 OAuth2 Code Assist 复用
              // Google AI Pro 订阅、免绑卡 / ux-v9 修复 Gemini 偶发 429 导致的
              // 60 秒 quota 熔断锁死（route.fetch 内短退避重试 + 单路由组熔断兜底探测），
              // ux-v10 修复 Gemini「整段无法回答」的两个真实缺陷：① 拒绝窗口自愈 ——
              // 400 FAILED_PRECONDITION / 404 NOT_FOUND / 503 不再被当成「模型名非法」
              // 立刻放弃，也不再记 60s transport 熔断；改为 route.fetch 内短退避重试 +
              // 候选轮换（5s 单请求 / 12s 整轮封顶），池侧单独记 15s upstream 冷却并即时探测。
              // ② 补 gemini-3.5-pro / gemini-3.1-pro-high 两个宿主下拉里真实存在的档位
              // （此前不在模型白名单 → 池里没有 gemini 候选 → 直接 402）。
              // 附带：探测窗口首字节 6s 超时 + 自动提档改面板开关，首 token 更快。
              // ux-v14：① 当日将过期积分优先烧（expiring/expiringAt + latch 让位 +
              // 成功后失效积分缓存）；② 错误分类优先读结构化 error.kind，不再靠英文
              // 正则猜中文错误体；③ 删掉 gemini 的 libraryBypass 白名单旁路。
              // ux-v15：① codearts 适配层补回漏掉的 isIamTokenError 导入（此前走到
              // IAM 失效分支才 ReferenceError，被兜成 transport，真实 auth 分类丢失）；
              // ② 设置写入白名单补齐 poolAutoBoostEffort / disabledChannels /
              // disabledModels 三个键（此前面板开关点了 400 no-whitelisted-field）。
              // ux-v16：① 池内核补回漏掉的 str 助手 —— structuredFailureKind 用它，
              // 而它只存在于 codearts 适配层，于是任何 JSON 错误体都会让分类器自己
              // 抛 ReferenceError 被兜成 500，真实 auth/quota/upstream 分类全丢；
              // ② check-imports 加跨模块裸调用闸，这类「抄了逻辑没抄助手」静态可查。
              // 一眼可查。
              // ux-v17：无上游逐包到期的免费/签到渠道按官网政策补有限估算到期，
              // 避免 expiryMs 缺失时按 MAX_SAFE_INTEGER 永远垫后。
              // ux-v36：任意 OpenAI 兼容自定义路由 —— 注册表 kind:"custom" 直接变成
              // 一条池路由（custom-routes.js），不经白名单（旁路合成 curated 条目），
              // 面板可新增/贴 Key/更新模型；provider 侧冷装载，改完重启 DSH 生效。
              // ux-v39：Trae 多槽设备身份隔离 —— 每个槽强制使用自己的 (deviceId, 密钥对)，
              // 不再复用桌面端身份；keyMaterial 检测到「共用 deviceId 但账号不同」时拒签并
              // 停续期（device-collision），writeBackToDesktop 也只在该槽设备号等于桌面端时
              // 才写回，避免把不属于它设备的 refreshToken 投毒给桌面端。
              // ux-v40：CodeArts 续期加固 —— 续期 POST 带 25s 硬超时（否则挂一次就永久占死
              // _inflight，号在进程存活期内再也不会续）、失败按「上游明确拒绝 vs 链路问题」
              // 分流（只有前者标 stale 落盘）、成功但写盘失败也不丢新 refresh_token、
              // 并给非 stale 的失败留 20s 最短重试间隔，避免拿一次性 refreshToken 连撞。
              // ux-v41：轮换成功但槽位被 invalidate（重读磁盘/暂停置顶/重登）时，结果以前被
              // 直接丢掉 —— 上游已轮换、磁盘还是旧 token，之后必然 invalid_grant。现在带
              // 「文档里仍是本次消费的那一枚」守卫补落盘；保活结果与续期失败原因也写进日志。
              // ux-v42：路由顺序就是「到期时间 → priority → 注册序」，任务粘性（latch）只
              // 允许在同一档（前两级相同、仅注册序不同）内部换先后。此前 latch 只让位给
              // 「当日桶」头部块，于是钉在 12-05 到期的 workbuddy2 上时会把 11-30 到期的
              // trae 顶到身后 —— 晚到期的先烧、早到期的先作废，与「最早过期优先」正好相反。
              // 现在 orderedRoutesFor 用 ranksBefore 把让位条件扩成两级排序。
              // ux-v43：Trae 网关按 User-Agent 认「裸 HTTP 客户端」——undici / curl / Go-http-client /
              // python-requests / 空 UA 一律回 {"code":4011,"message":"...exceeded the rate limit..."}
              // （HTTP 200 + SSE error 事件，响应体仅 189B），而 node / TraeIDE/3.4.2 / 自建 UA 正常出流。
              // undici.fetch 默认 UA 就是 "undici"，于是 11-20 起 trae/trae2 100% 502，池里一路降级到
              // workbuddy。现在 net-rescue 的 directFetch 在分叉前补默认 UA=node（两条分支都补），
              // 调用方显式传 UA 则不覆盖。
              // ux-v47：同档同类路由加「差 >300 才换手」的滞回均衡（trae/trae2 之间来回烧），
              // 否则注册序靠前的那条会被一直烧穿，另一条几乎不动。状态里 pool.balance 可查当前燃烧目标。
              // ux-v72：共享余额去重，模型展开页展示常规尝试顺序与备选原因。
              // ux-v73：逐路刷新、分包到期来源、开流前异常切换。
              // ux-v75：WPS 灵犀 app-server 桥接渠道上线。
              // ux-v76：Trae 推理端 X-Device-Id 改为按槽位 userId 稳定派生的 15 位标识（消除伪限流 4011）；灵犀接入 14 个内置模型并入池模型库、智点余额与分包到期读数、每日签到与自动签到、子进程直连绕代理。
              // ux-v77：内容拒答按「路由 + 模型」暂停；POST 断连不再重发，默认不接管全局 fetch；流内额度错误按帧解析；补回默认思考档。
              // ux-v82：CodeArts 账号行增加可选字段 todayExpiring / todayExpiringAt，设置页区分套餐周期和当天到期。
              // ux-v83：设置页 CodeArts 账号行按 size 显示总额和进度条，只改界面，接口字段不变。
              // ux-v84：池代理新增 /v1/quota 与 /v1/delegate（local-api.js），本接口和选路不变。
              // ux-v86：适配器同步注册与冷启动用量恢复。
              // ux-v88：DuMate 云端路由、小浣熊面板验证。
              // ux-v89：WorkBuddy 401 响应式续期、HTML 错误净化、鉴权失活告警与一键重登、转发热路径优化。
              // ux-v90：修复 WorkBuddy 精确小数/总容量/翻页、小浣熊收入包总容量/FIFO 到期、灵犀分包 size 与路由卡进度条。
              // ux-v91：2.0.0-rc.1 候选版本收口（五页工作台、到期日历、自定义路由单路代理、只读单路驱动与统一钱包口径）。
              // ux-v92：2.0.0-rc.2 在宿主清单与可选依赖中精确加入 dsh 0.4.0-rc.1。
              // ux-v93：2.0.0-rc.3 统一过滤路由身份字段，保留设备冲突提示。
              // ux-v94 对应 2.0.0，沿用 RC3 的身份字段与出口策略。
              // ux-v95 只提示尚未管理过渠道的用户，客户端再核对登录状态。
              // ux-v96 百度搭子使用隔离浏览器完成签到，按当前账号回查到账记录。
              // ux-v98 按账号和时段更新 WorkBuddy 免费线路。
              // ux-v99：限免状态跨日恢复，空开场帧后的错误可以顺序换路。
              writeJson(res, 200, { ...doc, patch: "ux-v99", firstUse: !explicit });
            } catch (error) {
              writeJson(res, 500, { error: safeMessage(error) });
            }
          },
        });
        return hostDisposer(dispose);
      }, "dsh-pool: status route");

      // GET   /plugins/dsh-pool/breakers             → 当前冷却快照
      // POST  /plugins/dsh-pool/breakers?route=KEY   → 清那一条（不传 route 清全部）
      // 用途：重新登录被封/掉线的渠道后，别为了等 auth 冷却（10 分钟）干着急。
      ctx.effect(() => {
        const dispose = webCtx.webServer.register({
          kind: "exact",
          path: POOL_BREAKERS_PATH,
          handler: async (req, res) => {
            if (!loopbackRequest(req)) {
              writeJson(res, 403, { error: "request-not-trusted" });
              return;
            }
            if (req.method === "POST" || req.method === "DELETE") {
              let route = "";
              try {
                route = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("route") ?? "";
              } catch {
                route = "";
              }
              const cleared = clearBreakers(route);
              invalidatePoolCredits(route);
              logPoolEvent({ ev: "breaker-clear", route: route === "" ? "*" : route, cleared });
              writeJson(res, 200, { ok: true, cleared, cooling: breakerReport() });
              return;
            }
            if (req.method !== "GET") {
              writeJson(res, 405, { error: "method not allowed" });
              return;
            }
            writeJson(res, 200, { cooling: breakerReport() });
          },
        });
        return hostDisposer(dispose);
      }, "dsh-pool: breakers route");

    } catch (error) {
      ctx.logger?.warn?.("dsh-pool: 状态路由注册失败（池本身不受影响）", error);
    }
    for (const { kind, registerRoutes } of providers) {
      if (typeof registerRoutes !== "function") continue;
      try { ctx.effect(() => registerRoutes(webCtx, ctx), "dsh-pool: " + kind + " routes"); }
      catch (error) { ctx.logger?.warn?.("dsh-pool: 跳过 " + kind + " 路由", error); }
    }
  });
}

export { POOL_DISPLAY_NAME, POOL_PROVIDER } from "../../core/pool-options.js";
export { sanitizeForwardBody } from "../../core/request-body.js";
export { createPoolAdapter } from "./adapter.js";
export { createPoolProxy } from "./proxy.js";
