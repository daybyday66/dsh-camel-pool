import { hostDisposer } from "../../shared/host.js";
import { dshHomeDir } from "../../shared/dsh-home.js";
import { registerDriver } from "../../drivers/registry.js";
/**
 * CodeArts 渠道 —— 驼峰积分池 dsh-camel-pool 的一条 registerPoolRoute。
 *
 * 架构（按驼峰规则，不复刻市场插件、不起独立 shim）：
 *  · 协议引擎是 vendor/ 下四个实测构建产物，由 engine.js 重导出可读名；
 *  · 本文件只做 registerPoolRoute 契约、账号/登录会话、模型目录、web 路由、池状态挂载；
 *  · route.fetch 忽略池塞进来的 Bearer 头，把最终 init.body 交给 prepareChatBody
 *    白名单重建，再用真实凭据签名，经 transport.js 的 node:https 直连出网并转
 *    OpenAI SSE。签名字节就是发出的字节，中间没有代理可以改写。
 *    注意不能用全局 fetch：billion-context 会接管 globalThis.fetch，对它认出的
 *    SDK-HMAC-SHA256 签名请求先压缩再重签，而它没有 CodeArts 凭据，于是本地
 *    403 signed_request_requires_resign / bili_resign_unavailable —— 这正是旧
 *    shim 与上一版的失败点。
 *  · 积分 / 签到 / 上游排队位置 / 本机用量经 credits() 与 /plugins/dsh-pool/status
 *    的 doc.codearts 汇入统一面板；两个开关单独控制「积分」「排队位置」的显示。
 *
 * 凭证纪律：token / AK / SK / refresh_token / DPoP 私钥一律不出进程，
 * 日志与端点零密文，凭据只由 CodeArtsAccountStore 以 0600 落盘。
 */
import {
  prepareChatBody,
  SNAP_HOST,
  fetchModels,
  canonicalModel,
  isBenefitModel,
  fetchCallerIdentity,
  upstreamErrorMessage,
  maxTokensCeilingFor,
  modelDisplayName,
  isIamTokenError,
  startLogin,
  defaultLoginConfig,
  credentialFromOAuth,
  MANUAL_ACCOUNT_ID,
  codeartsAccountsPath,
  codeartsAuthPath,
  CodeArtsAccountStore,
  refreshToken,
} from './engine.js';
import { chatStreamDirect, signedJson } from './transport.js';
import {
  fetchAccountCreditsWithIamRetry,
  accountRow,
  placeholderRow,
  claimCheckin,
  probeQueue,
  usageSnapshot,
  usageReady,
  noteRequest,
  noteUsage,
  noteFailure,
} from './credits.js';
import { writeJson, loopbackRequest, safeMessage } from '../../shared/http.js';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { CodeartsAccountRefresher } from './account-refresh.js';
import { classifyRefreshError, classifyUiError, expirationMs, credentialMaterial, forcedRefreshBackoffOptions, hasNewSts, stsNeedsNormalization } from './refresh-policy.js';
/* ux-v41：保活结果要能落到 `~/.dsh/.pool-route.log`，否则掉了只能靠猜。 */
import { logPoolEvent, notifyPoolRoutesChanged } from '../../shared/pool.js';

export const CODEARTS_ROUTE_KEY = 'codearts';
export const CODEARTS_OAUTH_PATH = '/plugins/dsh-pool/codearts-oauth';
export const CODEARTS_STATUS_PATH = '/plugins/dsh-connect/codearts/status';
export const CODEARTS_CHECKIN_PATH = '/plugins/dsh-connect/codearts/checkin';
export const CODEARTS_QUEUE_PATH = '/plugins/dsh-pool/codearts-queue';
const CHAT_PATH = '/api/v2/chat/completions';
const CREDITS_TTL_MS = 60000;
const THINKING_PATH = '/v1/model/thinking-variants';

function str(value) {
  return typeof value === 'string' ? value : '';
}
function rec(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
function positiveNum(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

const store = new CodeArtsAccountStore(codeartsAccountsPath(dshHomeDir()), codeartsAuthPath(dshHomeDir()));
const codeartsHome = dirname(codeartsAccountsPath(dshHomeDir()));
const accountRefresher = new CodeartsAccountRefresher({
  store,
  accountsPath: codeartsAccountsPath(dshHomeDir()),
  lockPath: join(codeartsHome, '.keeper-lock'),
  refreshToken,
  defaultLoginConfig,
  credentialFromOAuth,
});

// 用户点名保留的 5 个 CodeArts 模型（按模型库里展示顺序）。上游目录会漂移，
// 这里只放行这 5 个 id；其余（openpangu / speed / glm-5.2* / 1017 等）一律不进池。
const ALLOWED_CODEARTS_MODELS = [
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', contextWindow: 1048576, maxTokens: 65536, supportsImages: true },
  { id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek-V4.1-Flash', contextWindow: 1048576, maxTokens: 65536, supportsImages: true },
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', contextWindow: 1048576, maxTokens: 65536, supportsImages: true },
  { id: 'glm-5.3', name: 'GLM-5.3', contextWindow: 1048576, maxTokens: 65536, supportsImages: true },
  { id: 'kimi-k3', name: 'Kimi-K3', contextWindow: 1048576, maxTokens: 65536, supportsImages: true },
  { id: 'kimi-k3.1-pro', name: 'Kimi-K3.1-Pro', contextWindow: 1048576, maxTokens: 65536, supportsImages: true },
];
const ALLOWED_IDS = new Set(ALLOWED_CODEARTS_MODELS.map(function (m) { return m.id.toLowerCase(); }));
function isAllowedModel(id) { return ALLOWED_IDS.has(String(id).toLowerCase()); }

// —— 模型目录 ——
// 思考档位（宿主叫 reasoning metadata）必须来自上游真实 strengths：
// dsh-llm 对 reasoning=true 但 efforts 为空的模型直接抛
//   adapter returned invalid reasoning metadata for provider "dsh-pool" model "..."
// 并把整个 provider 的模型列表清空（2026-11-13 实测，openpangu-2.0-pro 触发）。
// 所以：拿到 strengths 才标 reasoning=true 并给出 thinkingLevelMap；拿不到就
// reasoning=false —— 模型照常进模型库、照常可选，只是宿主不显示档位选择器。
const EFFORT_WORDS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
let thinkingByModel = new Map();

function thinkingLevelsFor(id) {
  const entry = thinkingByModel.get(String(id).toLowerCase());
  const list = entry && Array.isArray(entry.strengths) ? entry.strengths : [];
  const levels = [];
  for (const raw of list) {
    const word = String(raw).toLowerCase();
    if (EFFORT_WORDS.has(word) && !levels.includes(word)) levels.push(word);
  }
  return levels;
}

async function fetchThinking(credential, ids) {
  const names = ids.filter(function (v) { return typeof v === 'string' && v !== ''; }).slice(0, 50);
  if (names.length === 0) return new Map();
  const res = await signedJson(credential, SNAP_HOST + THINKING_PATH, 'POST', { model_names: names }, AbortSignal.timeout(15000));
  if (!res.ok) throw new Error('thinking-variants HTTP ' + res.status);
  const out = new Map();
  const variants = rec(res.json && res.json.variants);
  for (const name of Object.keys(variants)) {
    const item = rec(variants[name]);
    const list = Array.isArray(item.strengths) ? item.strengths.map(str).filter(function (v) { return v !== ''; }) : [];
    if (list.length === 0) continue;
    out.set(String(name).trim().toLowerCase(), { strengths: list, default: str(item.default_strength) });
  }
  return out;
}

function toPoolModel(m) {
  const id = str(m.id);
  const name = str(m.name) || modelDisplayName(id) || id;
  const ceiling = maxTokensCeilingFor(id);
  const levels = thinkingLevelsFor(id);
  const thinkingLevelMap = {};
  for (const level of levels) thinkingLevelMap[level] = level;
  const model = {
    id,
    name,
    input: m.supportsImages === true ? ['text', 'image'] : ['text'],
    contextWindow: positiveNum(m.contextWindow) || 32768,
    maxTokens: Math.min(positiveNum(m.maxTokens) || 8000, ceiling > 0 ? ceiling : 65536) || 8000,
    reasoning: levels.length > 0,
  };
  if (levels.length > 0) model.thinkingLevelMap = thinkingLevelMap;
  return {
    ...model,
    ...Number.isFinite(m.ratio) ? { rate: m.ratio } : {},
    ...m.benefit === true ? { badges: ['限时福利'] } : {},
  };
}
let currentModels = ALLOWED_CODEARTS_MODELS.map(toPoolModel);
let modelSource = { source: 'allowlist', count: currentModels.length, at: Date.now(), error: '' };
let refreshing = false;
// 模型库可见性与其他渠道（workbuddy / trae / qoder）完全一致：登录与否都恒定给出
// 目录；未登录时点选拿到的是 401 + 中文提示，而不是条目凭空消失。
// 面板下发的两条钩子，形状与三个老渠道一致：
//   setExternalHidden —— 「禁用模型 / 禁用渠道」黑名单
//   setPickerHidden   —— 池启用时把本渠道原生分组从选择器收起（池路由里的哨兵不命中任何 id）
let externalHidden = function () { return []; };
let pickerHidden = function () { return []; };
export function setExternalHidden(fn) {
  externalHidden = typeof fn === 'function' ? fn : function () { return []; };
}
export function setPickerHidden(fn) {
  pickerHidden = typeof fn === 'function' ? fn : function () { return []; };
}

async function firstCredential() {
  const ids = await store.dispatchIds().catch(function () { return []; });
  for (const id of ids) {
    /* [k030 P0-1] 走统一取号口（含 keeper 让位语义），别绕过去直调 store.resolve 造成第三个刷新触发面。 */
    const c = await resolveCredential(id).catch(function () { return undefined; });
    if (c) return { ...c, id, securityToken: c.securityToken || c.token };
  }
  return undefined;
}

export async function refreshCodeartsModels() {
  if (refreshing) return { ok: false, reason: 'inflight' };
  refreshing = true;
  try {
    const credential = await firstCredential();
    if (!credential) {
      return { ok: false, reason: 'signed-out' };
    }
    const result = await fetchModels(credential, AbortSignal.timeout(30000));
    const rows = (Array.isArray(result.models) ? result.models : []).filter(function (m) { return typeof m.id === 'string' && isAllowedModel(m.id); });
    if (rows.length === 0) {
      modelSource = { ...modelSource, at: Date.now(), error: '上游目录里没有允许的 5 个模型，保留本地清单' };
      return { ok: true, count: currentModels.length, kept: true };
    }
    // 宿主对 reasoning 元数据是硬校验（efforts 为空即抛 INVALID_MODEL_REASONING，
    // 整个 dsh-pool 的模型列表会被清空）。档位只信上游 thinking-variants；
    // 拿不到就整批标非推理模型，模型仍然在库里。
    let thinking = new Map();
    try {
      thinking = await fetchThinking(credential, rows.map(function (m) { return m.id; }));
    } catch (error) {
      thinking = new Map();
    }
    thinkingByModel = thinking;
    // 按用户点名的固定顺序输出，只保留上游真实放行返回的模型（不拿未授权的兜底条目硬充数）。
    const upstreamById = new Map(rows.map(function (r) { return [String(r.id).toLowerCase(), r]; }));
    currentModels = ALLOWED_CODEARTS_MODELS
      .map(function (m) { return upstreamById.get(m.id.toLowerCase()); })
      .filter(Boolean)
      .map(toPoolModel);
    notifyPoolRoutesChanged();
    modelSource = { source: 'upstream', count: currentModels.length, at: Date.now(), sources: result.sources, errors: result.errors, error: '' };
    return { ok: true, count: currentModels.length };
  } catch (error) {
    modelSource = { ...modelSource, at: Date.now(), error: safeMessage(error) };
    return { ok: false, error: safeMessage(error) };
  } finally {
    refreshing = false;
  }
}

let refreshTimer = null;
let keepAliveTimer = null;
let wakeWatchTimer = null;
let refreshSeq = 0;
let lastAliveNote = '';
/**
 * 保活结果的可观测性。
 *
 * ux-v41：以前这里是 `void store.keepAlive().catch(function () {})` —— 失败被完全吞掉，
 * 日志里连一条 stale 都没有，用户说「又掉了」时只能靠猜。现在把 keepAlive 的返回值
 * （刷了几个、哪些要重登）和每个槽位最近一次的续期失败原文写进宿主日志。
 * 同一句话只打一次：保活每 5 分钟一轮，不去重会把日志刷满。
 */
function reportAlive(logger, text, warn) {
  if (text === '') { lastAliveNote = ''; return; }
  if (text === lastAliveNote) return;
  lastAliveNote = text;
  if (warn === true) logger?.warn?.(text); else logger?.info?.(text);
  /*
   * 同时写一行进 `~/.dsh/.pool-route.log`：宿主 logger 只到控制台，用户回头说
   * 「又掉了」时没有文件可查。`ev:'keepalive'` 不在用量账本的 countable 名单里，
   * 所以只落路径日志、不会污染请求/失败计数。
   */
  try { logPoolEvent({ ev: 'keepalive', kind: 'codearts', ok: warn !== true, note: text.slice(0, 500) }); } catch {}
}
/**
 * 本机并发上限。默认 2：上游免费档是 3，留一格给被打断还没回收的会话和偶发重试；
 * 设 0 关掉闸门。非法值一律回落到默认值，不让一个手滑的 env 把整条路由关死。
 */
function codeartsMaxInflight() {
  const raw = process.env.DSH_CODEARTS_MAX_INFLIGHT;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return 2;
}

/**
 * ux-v57：上游会话尾。SSE 结束后 CodeArts 侧会话还要几秒才释放，这段时间内再开新会话
 * 会撞「免费档同时只允许 3 个会话」（TM.00001041）。把这段尾巴并进本地槽位计数，
 * 并发才算真实。默认 5000ms，env DSH_CODEARTS_SESSION_TAIL_MS 可调，0 = 关。
 */
function codeartsSessionTailMs() {
  const raw = process.env.DSH_CODEARTS_SESSION_TAIL_MS;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return 5000;
}

/**
 * ux-v59：开窗闸门 —— 最近 window 毫秒内最多开几次新会话。
 * 11-29 全量回放：60 秒内第 4 次失败率 49%（第 3 次仅 9%），故默认 3 次 / 60 秒。
 * env DSH_CODEARTS_MAX_OPENS / DSH_CODEARTS_OPEN_WINDOW_MS 可调，0 = 关。
 */
function codeartsMaxOpens() {
  const raw = process.env.DSH_CODEARTS_MAX_OPENS;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return 3;
}

function codeartsOpenWindowMs() {
  const raw = process.env.DSH_CODEARTS_OPEN_WINDOW_MS;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
  }
  return 60_000;
}
/*
 * ux-v55（P0，c003 裁决 · index.js 层包装，严禁改 vendor）
 *
 * 「账号隔两天就要重新登录」的根因是 STS5.1806 `the refresh token has been used`：
 *  1) refresh_token 是一次性的，上游换新后旧的那枚就作废；
 *  2) vendor 把这句话按「明确拒绝」判死并落 stale，之后每轮续期都拿那枚作废 token 重试，
 *     永远回同一个错误 —— 只有人工重登能救；
 *  3) 触发点是「同一枚旧 token 被提交两次」：保活与按需续期并发，而 reloadFromDisk()
 *     会把所有槽位 invalidate（清掉在飞的 _inflight），让第二次刷新拿同一枚旧 token 重撞。
 *
 * 本层做五件事（vendor 一字节不改）：
 *  · withDocLock（原 withRefreshLock）：进程内全局单飞——**凡能触发 vendor persistDoc 的入口全走这条链**
 *    （续期 / 按需 resolve / 登录 settle / 粘贴 / 登出 / 暂停 / 置顶 / 手动 refresh），绝不并发；
 *  · 每个写入口先 reloadFromDisk()：别处（keeper / 另一实例）刚轮换的新链先采纳；
 *  · STS5.1806 自愈：重读后磁盘上已是另一枚且 expiration 有效 → 清 stale 并采纳，算续期成功；
 *  · 网络类失败（ENOTFOUND / ETIMEDOUT / aborted）在 1s / 3s 各补一次，不等下一个 5 分钟窗口；
 *    [k010 P0-B] ECONNRESET 已移出重试分类——建连后回包阶段断开时 RT 很可能已被上游消费，重发即造 STS5.1806。
 */
/* [k030 P0-1] 单写者选举 —— keeper 是唯一续期者，本插件只采纳它写的链。
 *
 * 07:44–07:48 现场：keeper 用 .keeper-lock 串行，本插件用进程内 Promise 链串行，
 * 两把锁互不认识 —— 同一枚一次性 refresh_token 被两边各提交一次，先到者成功、
 * 后到者必 STS5.1806，随后磁盘被更旧的快照整份覆盖，exp 从 09:44Z 回退到 08:14Z。
 * 跨进程互斥不存在，唯一的修法是不让第二个写者出现：keeper 心跳新鲜（engine_ready、
 * fatal_failures=0、last_tick 在 2×轮询内）时，本插件保活只读盘采纳、绝不调上游。
 * 心跳缺失/过期/异常（keeper 没起、崩了、引擎加载失败）→ 立刻恢复旧行为，凭证不能裸奔。
 */
const REFRESH_SKEW_MS = 18 * 60 * 1000;

/**
 * 进程内全局单飞（[k010 P1-E③]）：同一时刻只允许一次「读盘 + 写盘」在飞。
 * 覆盖范围从「仅续期」扩大到**所有能触发 vendor persistDoc 的入口**——登录 settle / 粘贴 / 登出 / 暂停 / 置顶 /
 * 手动 refresh 此前都在锁外直调 store.*，与 keeper 的 readMergeWrite 交叉时可能用旧快照整份覆盖（Lost Update）。
 * 注意：调用方必须把不写盘的后续动作（refreshCodeartsModels 等）留在锁外，锁内二次进锁会自锁死。
 */
let refreshChain = Promise.resolve();
function withDocLock(task) {
  const run = refreshChain.then(task, task);
  refreshChain = run.then(function () { return undefined; }, function () { return undefined; });
  return run;
}
const withRefreshLock = withDocLock; // 兼容旧名（内部调用点保留）
/** 写盘入口统一前置：先读盘采纳别处轮换的新链，再在锁内做变更。 */
function lockedWrite(mutate) {
  return withDocLock(async function () {
    const { withAccountFileLock } = await import('./file-lock.mjs');
    const result = await withAccountFileLock(join(codeartsHome, '.keeper-lock'), async function () {
      await store.reloadFromDisk().catch(function () { return false; });
      return mutate();
    }, { waitMs: 35_000, txDeadlineMs: 60_000 });
    if (result === null) throw new Error('CodeArts 账号锁被 keeper 占用，请稍后重试');
    return result;
  });
}

/**
 * STS5.1806 自愈：失败后重读磁盘，若某账号已经是**另一枚** refresh_token 且 expiration 仍有效，
 * 说明真正轮换成功的是另一次刷新（本轮拿的是旧 token），把它从「必须重新登录」里救回来。
 */
/** 一轮保活：逐账号持有与 keeper 相同的跨进程锁，锁内重读后才允许 POST。 */
async function keepAlivePass(options = {}) {
  let reloaded = false;
  try { reloaded = await store.reloadFromDisk(); } catch {}
  const ids = await store.ids().catch(function () { return []; });
  const aggregate = { checked: 0, refreshed: 0, needsLogin: [] };
  let rotated = 0;
  let network = false;
  let retryAfterMs = 0;
  let lockBusy = 0;
  const healed = [];
  const failures = [];
  for (const id of ids) {
    const before = await store.credential(id).catch(function () { return undefined; });
    if (!before) continue;
    const exp = expirationMs(before);
    const left = Number.isNaN(exp) ? -1 : exp - Date.now();
    // stale 只表示上一次刷新被明确拒绝；只要当前 STS 仍在有效窗口内，就不再每 5 分钟拿同一枚 RT 自残。
    // 历史版本留下的 token/securityToken 失配即使新鲜，也要进锁做一次无 POST 的规范化落盘。
    if (left >= REFRESH_SKEW_MS && !stsNeedsNormalization(before)) continue;
    const outcome = await accountRefresher.refreshAccount(id, {
      beforeRt: before.refreshToken,
      ignoreBackoff: options.ignoreBackoff === true,
      ignoreConnectBackoff: options.ignoreConnectBackoff === true,
    }).catch(function (error) {
      return { status: 'error', checked: 0, refreshed: 0, needsLogin: [], error: safeMessage(error), errorKind: 'other' };
    });
    aggregate.checked += outcome.checked || 0;
    aggregate.refreshed += outcome.refreshed || 0;
    for (const staleId of outcome.needsLogin || []) if (!aggregate.needsLogin.includes(staleId)) aggregate.needsLogin.push(staleId);
    rotated += outcome.rotated || 0;
    if (outcome.status === 'adopted' || outcome.status === 'superseded-after-refresh') healed.push(id);
    if (outcome.status === 'lock-busy') { lockBusy += 1; retryAfterMs = Math.max(retryAfterMs, outcome.retryAfterMs || 15000); }
    if (outcome.error && outcome.errorKind !== 'hard') {
      if (['connect_fail', 'unknown_timeout', 'unknown_after_send', 'network_other'].includes(outcome.errorKind)) network = true;
      failures.push({ id, ...outcome });
      retryAfterMs = Math.max(retryAfterMs, outcome.retryAfterMs || 15000);
    }
  }
  const rows = await store.list().catch(function () { return []; });
  return { result: aggregate, rows: await accountRefresher.withRuntimeRows(rows), rotated, reloaded, healed, network, retryAfterMs, lockBusy, failures };
}

let keepAliveRetryTimer = null;
let keepAliveRetryStep = 0;
/* 重试回调由 startCodeartsRefresh 注入：aliveTick 是它的闭包变量，模块层拿不到。 */
let aliveTickRef = null;
const KEEPALIVE_RETRY_DELAYS = [15_000, 30_000, 60_000, 120_000, 300_000];
function cancelKeepAliveRetry() {
  if (keepAliveRetryTimer !== null) {
    clearTimeout(keepAliveRetryTimer);
    keepAliveRetryTimer = null;
  }
  keepAliveRetryStep = 0;
}
function scheduleKeepAliveRetry(logger, delayOverride) {
  if (keepAliveRetryTimer !== null) return;
  const delay = Number.isFinite(delayOverride) && delayOverride > 0
    ? Math.min(300_000, Math.max(1000, Math.ceil(delayOverride)))
    : KEEPALIVE_RETRY_DELAYS[Math.min(keepAliveRetryStep, KEEPALIVE_RETRY_DELAYS.length - 1)];
  keepAliveRetryStep += 1;
  keepAliveRetryTimer = setTimeout(function () {
    keepAliveRetryTimer = null;
    if (typeof aliveTickRef === 'function') aliveTickRef();
  }, delay);
  if (typeof keepAliveRetryTimer.unref === 'function') keepAliveRetryTimer.unref();
  try { logPoolEvent({ ev: 'keepalive-retry', kind: 'codearts', delay }); } catch {}
}

function wakeKeeper(reason) {
  try {
    writeFileSync(join(codeartsHome, '.keeper-wake'), JSON.stringify({ at: new Date().toISOString(), reason }));
  } catch {}
}

async function probeCodeartsNetwork() {
  const host = 'sts.cn-north-4.myhuaweicloud.com';
  try {
    const addresses = await lookup(host, { family: 4 });
    if (!addresses || !addresses.address) return false;
    return await new Promise(function (resolve) {
      const socket = net.connect({ host: addresses.address, port: 443 });
      let settled = false;
      const finish = function (ok) { if (settled) return; settled = true; try { socket.destroy(); } catch {} resolve(ok); };
      socket.setTimeout(3000);
      socket.once('connect', function () { finish(true); });
      socket.once('timeout', function () { finish(false); });
      socket.once('error', function () { finish(false); });
    });
  } catch { return false; }
}

/** 按需取号：需要刷新时进入与 keeper 共用的跨进程锁；普通新鲜凭据直接读取。 */
async function resolveCredential(id, options) {
  const force = options && options.force === true;
  const previousToken = options ? str(options.previousToken) : '';
  let cred = await store.credential(id).catch(function () { return undefined; });
  if (!cred) return undefined;
  let exp = expirationMs(cred);
  let needsRefresh = Number.isNaN(exp) || exp - Date.now() < REFRESH_SKEW_MS;
  let needsStsNormalization = stsNeedsNormalization(cred);
  if (!force && !needsRefresh && !needsStsNormalization) return credentialMaterial(cred);
  return withRefreshLock(async function () {
    await store.reloadFromDisk().catch(function () { return false; });
    cred = await store.credential(id).catch(function () { return undefined; });
    if (!cred) return undefined;
    exp = expirationMs(cred);
    needsRefresh = Number.isNaN(exp) || exp - Date.now() < REFRESH_SKEW_MS;
    needsStsNormalization = stsNeedsNormalization(cred);
    // 多个并发请求同时撞 IAM 401 时，第一个完成后 token 已换代；其余直接采纳，不再刷 RT。
    const tokenRotated = force && previousToken !== '' && str(cred.token) !== previousToken &&
      !Number.isNaN(exp) && exp - Date.now() > 60_000;
    if (!needsStsNormalization && (tokenRotated || (!force && !needsRefresh))) return credentialMaterial(cred);
    const outcome = await accountRefresher.refreshAccount(id, {
      beforeRt: cred.refreshToken,
      // 已观察到并发请求完成换代时，本次只做锁内复查/规范化，不能再强制消费新 RT；
      // 即使新 STS 已进入 18 分钟刷新窗口，也留给下一轮保活，避免紧跟换代再次消费 RT。
      force: force && !tokenRotated,
      normalizeOnly: tokenRotated,
      ...forcedRefreshBackoffOptions(force),
    }).catch(function (error) {
      return { status: 'error', error: safeMessage(error), errorKind: classifyRefreshError(error) };
    });
    const latest = outcome && outcome.cred ? outcome.cred : await store.credential(id).catch(function () { return cred; });
    const latestExp = expirationMs(latest);
    const tokenUsable = latest && typeof latest.token === 'string' && latest.token !== '' &&
      (Number.isNaN(latestExp) || latestExp - Date.now() > 60_000);
    // IAM 401 触发的强刷即使遇到网络失败，outcome.cred 仍可能是本地未过期的旧 STS。
    // 同一枚已被上游判死的 token 绝不能当成“刷新成功”再重放一次。
    const unchangedForcedSts = force && previousToken !== '' && latest && !hasNewSts(previousToken, latest);
    if (!tokenUsable || unchangedForcedSts) {
      const fallback = unchangedForcedSts
        ? 'IAM 已判定当前 STS 失效，自动续期未产生新的 STS'
        : 'CodeArts 凭据已过期，自动续期未完成';
      const error = new Error((outcome && outcome.error) || fallback);
      const explicitAuth = outcome && (outcome.status === 'unavailable' || outcome.errorKind === 'auth' || outcome.errorKind === 'hard');
      const needsLogin = explicitAuth || (outcome && Array.isArray(outcome.needsLogin) && outcome.needsLogin.length > 0) || latest?.stale === true;
      const transient = outcome && ['connect_fail', 'unknown_timeout', 'unknown_after_send', 'network_other', 'reused', 'other'].includes(outcome.errorKind);
      error.errorKind = needsLogin ? 'auth' : (transient ? 'network' : (unchangedForcedSts ? 'auth' : classifyUiError(error)));
      error.refreshOutcome = outcome && outcome.status;
      error.retryAfterMs = outcome && outcome.retryAfterMs;
      error.unchangedSts = !!unchangedForcedSts;
      throw error;
    }
    return credentialMaterial(latest);
  });
}

export function startCodeartsRefresh(intervalMs = 30 * 60 * 1000, keepAliveMs = 5 * 60 * 1000, logger) {
  const seq = ++refreshSeq;
  if (refreshTimer) clearInterval(refreshTimer);
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (wakeWatchTimer) clearInterval(wakeWatchTimer);
  const tick = function () { void refreshCodeartsModels(); };
  const aliveTick = function (passOptions) {
    void (async function () {
      try {
        const pass = await withRefreshLock(function () { return keepAlivePass(passOptions || {}); });
        const result = pass.result;
        const rows = pass.rows;
        const healed = pass.healed;
        const stillNeedsLogin = result.needsLogin.filter(function (id) { return healed.indexOf(id) < 0; });
        if (pass.rotated > 0 || healed.length > 0) {
          try { logPoolEvent({ ev: 'keepalive-reload', kind: 'codearts', reloaded: !!pass.reloaded, rotated: pass.rotated, healed }); } catch {}
        }
        const failed = rows.filter(function (row) {
          return typeof row.refreshError === 'string' && row.refreshError !== '';
        });
        const parts = [];
        if (result.refreshed > 0) parts.push('已续期 ' + result.refreshed + ' 个');
        /* 检查了却没续成、也没报错（例如上游回了非 4xx 的怪响应）—— 也要留痕，否则是盲区。 */
        else if (result.checked > 0) parts.push('检查 ' + result.checked + ' 个未续成');
        if (healed.length > 0) parts.push('已自愈 ' + healed.join(','));
        if (stillNeedsLogin.length > 0) parts.push('需要重新登录：' + stillNeedsLogin.join(','));
        if (failed.length > 0) parts.push('最近一次失败：' + failed.map(function (row) { return row.id + ' ' + row.refreshError; }).join(' | '));
        reportAlive(logger, parts.length === 0 ? '' : '[codearts] ' + parts.join('；'), stillNeedsLogin.length > 0 || failed.length > 0);
        // 网络类失败：1s / 3s 各补一次，别等下一个 5 分钟窗口；成功或非网络类失败则收起重试。
        if ((pass.network || pass.lockBusy > 0 || pass.retryAfterMs > 0) && stillNeedsLogin.length === 0 && healed.length === 0) {
          scheduleKeepAliveRetry(logger, pass.retryAfterMs);
        } else if (stillNeedsLogin.length === 0) {
          cancelKeepAliveRetry();
        }
      } catch (error) {
        reportAlive(logger, '[codearts] 保活异常：' + safeMessage(error), true);
        scheduleKeepAliveRetry(logger);
      }
    })();
  };
  aliveTickRef = aliveTick;
  void refreshCodeartsModels();
  aliveTick();
  refreshTimer = setInterval(tick, intervalMs);
  keepAliveTimer = setInterval(aliveTick, keepAliveMs);
  let expectedAt = Date.now() + 15_000;
  wakeWatchTimer = setInterval(function () {
    const now = Date.now();
    const drift = now - expectedAt;
    expectedAt = now + 15_000;
    if (drift <= 60_000) return;
    cancelKeepAliveRetry();
    keepAliveRetryStep = 0;
    wakeKeeper('resume-' + Math.round(drift / 1000) + 's');
    void (async function () {
      if (await probeCodeartsNetwork()) {
        if (typeof aliveTickRef === 'function') aliveTickRef({ ignoreConnectBackoff: true });
      } else {
        scheduleKeepAliveRetry(logger, 15_000);
      }
    })();
  }, 15_000);
  if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
  if (typeof keepAliveTimer.unref === 'function') keepAliveTimer.unref();
  if (typeof wakeWatchTimer.unref === 'function') wakeWatchTimer.unref();
  return function () {
    if (seq !== refreshSeq) return;
    cancelKeepAliveRetry();
    aliveTickRef = null;
    if (refreshTimer) clearInterval(refreshTimer);
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    if (wakeWatchTimer) clearInterval(wakeWatchTimer);
    refreshTimer = null;
    keepAliveTimer = null;
    wakeWatchTimer = null;
  };
}

// —— 账号轮转（粘性）——
let lastAccountId = '';
async function pickCredential() {
  const ids = await store.dispatchIds().catch(function () { return []; });
  if (ids.length === 0) return undefined;
  const ordered = ids.includes(lastAccountId)
    ? [lastAccountId, ...ids.filter(function (id) { return id !== lastAccountId; })]
    : ids;
  let lastError;
  for (const id of ordered) {
    const c = await resolveCredential(id).catch(function (error) {
      lastError = error;
      return undefined;
    });
    if (c) {
      lastAccountId = id;
      return { ...c, id, securityToken: c.securityToken || c.token };
    }
  }
  if (lastError) {
    const error = new Error('CodeArts 账号暂时不可用：' + safeMessage(lastError));
    error.errorKind = lastError.errorKind || classifyUiError(lastError);
    error.cause = lastError;
    throw error;
  }
  return undefined;
}

export function createCodeartsTokenReader() {
  return async function () {
    const c = await pickCredential().catch(function () { return undefined; });
    return c ? str(c.token) : '';
  };
}

// —— 最后一公里重签 + SSE ——
let creditsCache = { at: 0, doc: undefined, inflight: null };
const lastGoodCreditRows = new Map();
let lastQueue = undefined;
function invalidateCredits() { creditsCache.at = 0; }

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

// —— ux-v14（P2-5）：错误体结构化 ——
//
// 历史问题：本适配层回给池的正文是中文人话（upstreamErrorMessage 的产物），而池侧的
// 分类器 looksLikeAuthFailure 只认英文正则，于是「IAM token 失效」被误判成 transport，
// 只冷却 60 秒，之后每个请求都白撞一次上游。
//
// 现在错误体统一带 kind，取值是**池内核的词汇表**（shared/pool.js:682 noteRouteFailure 的
// 四类 + upstream），池侧优先读它，正则只作无 kind 时的兜底：
//   session_dead —— 掉登录 / 被封号 / 无权限（池会记 10 分钟 auth 冷却并清 latch）
//   iam_stale    —— IAM token 失效（同上，可自动续期）
//   quota        —— 额度/福利耗尽（池记 60 秒 quota 并清 latch）
//   upstream     —— 上游短时波动（15 秒，下一请求立刻探测）
//   transport    —— 网络/协议层失败（60 秒）
const KIND_BY_TRANSPORT = {
  session_dead: 'session_dead',
  iam_stale: 'iam_stale',
  hard_credit: 'quota',
  soft_rate: 'quota',
  not_found: 'upstream',
  client: 'transport',
  server: 'transport',
  upstream: 'upstream',
  capacity: 'capacity',
};
/*
 * capacity —— 免费档「同时只允许 3 个会话」。它是**容量**，既不是额度耗尽、也不是账号
 * 坏了；池对它的处置必须是短冷却 + 原地重试，而不是 auth 那种 10 分钟锁死。
 */
const CAPACITY_TEXT = /TM\.00001041|同时只允许\s*\d+\s*个会话|会话槽位/i;
/**
 * 把 transport.classify 的原始 kind 归一成池词汇。
 * IAM token 失效在 transport 里被判成 session_dead（401/403），但它的语义更窄、
 * 且能自动续期，所以先用 isIamTokenError 探一次再回落。
 */
function poolKindOf(rawKind, status, message) {
  const raw = str(rawKind);
  const text = str(message);
  if (isIamTokenError(text)) return 'iam_stale';
  /*
   * 容量文案优先于 kind 查表：transport.classify 只按状态码把 400 判成 upstream，
   * 一旦走查表就会被池记成 15 秒的 upstream 冷却 —— 而这条失败其实一分钟后自愈，
   * 且换路由毫无意义（同一份额度）。所以在归一层的唯一入口先认它。
   */
  if (CAPACITY_TEXT.test(text)) return 'capacity';
  const mapped = KIND_BY_TRANSPORT[raw];
  if (mapped !== undefined) return mapped;
  // 流内帧错误没有 transport kind：按状态码兜底判。
  if (status === 401 || status === 403) return 'session_dead';
  if (status === 402 || status === 429) return 'quota';
  return 'upstream';
}

/** 从 SSE 流里顺手抽出 usage 帧记进本机账本，不改变转发字节。 */
function tapUsage(stream, accountId, model) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const consumeLine = function (rawLine) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1).trim() : rawLine.trim();
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '' || payload === '[DONE]') return;
    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed.usage === 'object' && parsed.usage !== null) {
        noteUsage(accountId, model, parsed.usage);
      }
    } catch { /* 忽略畸形帧 */ }
  };
  return new ReadableStream({
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) {
        if (buf.length > 0) { consumeLine(buf); buf = ''; }
        controller.close();
        return;
      }
      buf += decoder.decode(chunk.value, { stream: true });
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        consumeLine(line);
        nl = buf.indexOf('\n');
      }
      if (buf.length > 65536) buf = buf.slice(-4096);
      controller.enqueue(chunk.value);
    },
    cancel(reason) { return reader.cancel(reason); }
  });
}

// 首帧探测：上游把业务错误（如 TM.000010051 未开通）塞进 200 的 SSE 里，
// 直接透传会让池以为是成功、既不换路由也不报错。这里先看第一帧，
// 命中 error 就整条作废、按失败返回，让池走分类/熔断/换路由。
async function peekFirstFrame(stream) {
  const reader = stream.getReader();
  let first;
  let timer;
  try {
    first = await Promise.race([
      reader.read(),
      new Promise(function (_, reject) {
        timer = setTimeout(function () {
          try { reader.cancel().catch(function () {}); } catch {}
          reject(new Error('first frame timeout'));
        }, 12_000);
        timer?.unref?.();
      }),
    ]);
  } catch (error) {
    return { error: { message: safeMessage(error), kind: 'transport' } };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (first.done === true) {
    return { stream: new ReadableStream({ start(controller) { controller.close(); } }) };
  }
  const text = typeof first.value === 'string' ? first.value : Buffer.from(first.value).toString('utf8');
  let frameErr;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload);
      const hasChoices = Array.isArray(parsed?.choices) && parsed.choices.length > 0;
      if (parsed && parsed.error && !hasChoices) {
        frameErr = parsed.error.message || parsed.error.code || JSON.stringify(parsed.error);
        break;
      }
    } catch { /* 非 JSON 行忽略 */ }
  }
  if (frameErr !== undefined) {
    try { await reader.cancel(); } catch { /* 忽略 */ }
    return { error: { message: String(frameErr).slice(0, 300), kind: 'upstream' } };
  }
  const replay = new ReadableStream({
    start(controller) { controller.enqueue(first.value); },
    async pull(controller) {
      const next = await reader.read();
      if (next.done === true) controller.close(); else controller.enqueue(next.value);
    },
    cancel(reason) { return reader.cancel(reason); }
  });
  return { stream: replay };
}

/**
 * 本次请求要用的上下文窗口（来自本地模型目录，与池面板展示的 contextWindow 同源）。
 *
 * ux-v14（T5）：以前这里恒传 0 —— 引擎把 0 解释成「不知道窗口，只钳 max_tokens 上限」，
 * 于是装不下的请求照样签名发到上游，只能等上游回 400；prepareChatBody 里那条
 * 「上下文放不下」的预先拦截分支永远走不到，是死代码。改为按请求里的 model id
 * 查目录后传真窗口：能本地拦下就本地拦下，省一次出网与一次 upstream 冷却。
 *
 * 目录里没有这个 id（未登录 / 上游漂移）时返回 0，退化为原来的行为。
 */
function contextWindowFor(rawJson) {
  let parsed;
  try { parsed = JSON.parse(rawJson); } catch { return 0; }
  const raw = parsed && typeof parsed === 'object' && typeof parsed.model === 'string' ? parsed.model.trim() : '';
  if (raw === '') return 0;
  const id = canonicalModel(raw).trim().toLowerCase();
  for (const model of currentModels) {
    if (String(model.id).toLowerCase() === id) return positiveNum(model.contextWindow);
  }
  return 0;
}

async function codeartsFetch(url, init) {
  const body = init && typeof init.body === 'string' ? init.body : '{}';
  // 真窗口交给引擎做「装不下」预检；引擎只在请求带 max_tokens 时才估 token，
  // 宿主（dsh-llm）每次都会带，所以这条判断在实际流量上是活的。
  const prepared = prepareChatBody(body, contextWindowFor(body));
  if (prepared.error) {
    return jsonResponse(400, {
      error: {
        message: str(prepared.error),
        // 本地预检失败，不是上游拒绝：按「请求体非法」上报，池侧只跳过本条路由、
        // 不记熔断，也不会把这个路由从下次选择里踢掉 —— 换小一点的请求就能用。
        kind: 'invalid',
        code: 'context_overflow',
        status: 400,
      },
    });
  }
  let credential;
  try {
    credential = await pickCredential();
  } catch (error) {
    const errorKind = (error && error.errorKind) || classifyUiError(error);
    const auth = errorKind === 'auth';
    return jsonResponse(auth ? 401 : 503, {
      error: {
        message: safeMessage(error),
        kind: auth ? 'session_dead' : 'transport',
        code: 'credential_refresh_' + errorKind,
        status: auth ? 401 : 503,
        retryable: !auth,
      },
    });
  }
  if (!credential) return jsonResponse(401, { error: { message: 'CodeArts 未登录：请在设置卡片里登录华为云账号或粘贴 security_token' } });
  noteRequest(credential.id, prepared.model || CODEARTS_ROUTE_KEY);
  let result = await chatStreamDirect(credential, prepared, init ? init.signal : undefined, { benefit: isBenefitModel(prepared.model), beforeSend: init?.beforeSend });
  // IAM token 可能早于本地 expiration 被上游作废（睡眠唤醒、服务端轮换等）。
  // 这时 exp 仍新鲜，普通保活不会碰它；若不主动强刷，路由会一直撞同一枚坏 token。
  // 只对明确的 IAM 失效重试一次；403 模型未开通等权限错误绝不触发刷新或重放。
  if (!result.ok && (result.status === 401 || result.status === 403) && isIamTokenError(result.message)) {
    try {
      const refreshed = await resolveCredential(credential.id, { force: true, previousToken: credential.token });
      if (refreshed && hasNewSts(credential.token, refreshed)) {
        credential = { ...refreshed, id: credential.id, securityToken: refreshed.securityToken || refreshed.token };
        noteRequest(credential.id, prepared.model || CODEARTS_ROUTE_KEY);
        result = await chatStreamDirect(credential, prepared, init ? init.signal : undefined, { benefit: isBenefitModel(prepared.model), beforeSend: init?.beforeSend });
      }
    } catch (error) {
      try { logPoolEvent({ ev: 'codearts-iam-refresh', kind: 'codearts', id: credential.id, ok: false, error: safeMessage(error).slice(0, 200) }); } catch {}
    }
  }
  /*
   * ux-v55：容量满（TM.00001041「同时只允许 3 个会话」）**不做原地重试**。
   * 上游对被打断的会话约 60 秒才回收槽位；1.5 秒的原地等待与真实回收时间差一个量级，
   * 空等多半还是满，反而白占一个闸门槽位。池里有 trae2 / workbuddy2 这类零成本回退，
   * 这里只把 kind=capacity 回报出去，池记 20s 短熔断后立刻换下一条（c003 裁决）。
   */

  if (!result.ok) {
    noteFailure(str(result.kind) || 'client', credential.id);
    invalidateCredits();
    const status = result.status && result.status > 0 ? result.status : 502;
    return jsonResponse(status, {
      error: {
        message: upstreamErrorMessage(str(result.message), status),
        // ux-v14（P2-5）：kind 用池词汇，code 保留上游原始分类，池侧优先读 kind。
        kind: poolKindOf(result.kind, status, result.message),
        code: str(result.kind) || undefined,
        status,
      },
    });
  }
  const peeked = await peekFirstFrame(result.stream);
  if (peeked.error) {
    noteFailure('upstream', credential.id);
    invalidateCredits();
    return jsonResponse(400, {
      error: {
        message: upstreamErrorMessage(str(peeked.error.message), 400),
        kind: poolKindOf('upstream', 400, peeked.error.message),
        code: 'stream_frame',
        status: 400,
      },
    });
  }
  const stream = tapUsage(peeked.stream, credential.id, prepared.model || CODEARTS_ROUTE_KEY);
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
}

// —— 积分聚合（逐号明细）——
function signedOutDoc(error) {
  // 刻意**不带** credits 对象：池内核 extractCredits（shared/pool.js:858-892）只要看到
  // doc.credits 就判 signedOut:false，会把未登录的 CodeArts 当成"可用但余额 0"的路由。
  // 未登录就该是扁平 signed-out，与 workbuddy/trae/qoder 的态一致。
  return { status: 'signed-out', ...error ? { error } : {} };
}

export function dailyExpiringOfRow(r, dayEndMs, now = 0) {
  if (!r || typeof r !== 'object' || r.stale || r.error || (r.endTimeMs > 0 && r.endTimeMs <= now)) return 0;
  if (typeof r.endTimeMs === 'number' && r.endTimeMs > 0 && r.endTimeMs <= dayEndMs) {
    return Math.max(0, Number(r.expiring) || 0);
  }
  const bonusRemain = Number(r.bonus && r.bonus.remain) || 0;
  const bonusExpiring = Number(r.bonus && r.bonus.expiring) || 0;
  const bonusSize = Number(r.bonus && r.bonus.size) || 0;
  const claimedToday = !!(r.checkin && r.checkin.claimedToday === true);
  if (bonusRemain > 0 && bonusExpiring > 0 && (claimedToday || (r.checkin === undefined && bonusSize <= 100))) {
    const cap = claimedToday && Number(r.checkin.amount) > 0 ? Number(r.checkin.amount) : 100;
    return Math.min(bonusRemain, bonusExpiring, cap);
  }
  return 0;
}

/** 账号里当天作废的积分和时间点，与积分池用同一个 expiringAt，保证两处日期一致。 */
export function todayExpiryOfRow(r, expiringAt) {
  const at = Date.parse(str(expiringAt));
  const amount = Number.isFinite(at) ? Math.round(dailyExpiringOfRow(r, at) * 100) / 100 : 0;
  return amount > 0 ? { todayExpiring: amount, todayExpiringAt: new Date(at).toISOString() } : {};
}

export async function codeartsCredits(force = false) {
  const now = Date.now();
  if (!force && creditsCache.doc && now - creditsCache.at < CREDITS_TTL_MS) return creditsCache.doc;
  if (creditsCache.inflight) return creditsCache.inflight;
  creditsCache.inflight = (async function () {
    try {
      const summaries = await accountRefresher.withRuntimeRows(await store.list());
      const active = summaries.filter(function (s) { return s.paused !== true; });
      if (active.length === 0) {
        creditsCache.doc = signedOutDoc();
        creditsCache.at = Date.now();
        return creditsCache.doc;
      }
      const signal = AbortSignal.timeout(25000);
      const rows = await Promise.all(active.map(async function (s) {
        try {
          /* [k030 P0-1] 积分面板每 60s 拉一次，直调 store.resolve 等于每 60s 一次潜在刷新。统一走取号口。 */
          const credential = await resolveCredential(s.id);
          if (!credential) return placeholderRow(s, '凭据不可用');
          const detail = await fetchAccountCreditsWithIamRetry(credential, signal, async function (previous) {
            return resolveCredential(s.id, { force: true, previousToken: previous.token });
          });
          const row = accountRow(s, detail);
          lastGoodCreditRows.set(s.id, row);
          return row;
        } catch (error) {
          const errorKind = error && (error.errorKind === 'auth' || error.errorKind === 'network')
            ? error.errorKind
            : classifyUiError(error);
          const message = safeMessage(error);
          const previous = lastGoodCreditRows.get(s.id);
          if (previous) {
            return {
              ...previous,
              signable: s.signable === true,
              stale: s.stale === true,
              paused: s.paused === true,
              pinned: s.pinned === true,
              expiration: str(s.expiration) || previous.expiration,
              error: message.slice(0, 200),
              errorKind,
            };
          }
          return placeholderRow(s, message, { errorKind, expiration: str(s.expiration) });
        }
      }));
      const observedAt = Date.now();
      // 设置页仍保留逐号错误与上次读数。池内合计只接受本轮有效的账号。
      const activeRows = rows.filter(r => !r.error && !r.stale && !(r.endTimeMs > 0 && r.endTimeMs <= observedAt));
      const total = activeRows.reduce((a, r) => a + (Number(r.size) || 0), 0);
      const remain = activeRows.reduce((a, r) => a + (Number(r.remain) || 0), 0);
      const expiries = activeRows.map(r => r.endTimeMs).filter(n => n > observedAt);
      const endTime = expiries.length ? Math.min.apply(null, expiries) : undefined;
      // ux-v54 + ux-v67：只有「今天（Asia/Shanghai）结束前就作废」的余额才算当日桶。
      // 1) 套餐本身今天到期（r.endTimeMs <= dayEndMs）→ 取 r.expiring；
      // 2) 否则仅识别每日签到赠送的当日 100 积分（r.bonus + r.checkin.claimedToday），
      //    烧完（bonus.remain === 0）立刻归零并显式传 expiring: 0，避免 extractCredits
      //    回退到账户总 expiring，让 CodeArts 立即回到正常 2027-01-03 排序。
      const dayEndMs = (function () {
        const nowSh = new Date(observedAt + 8 * 3600 * 1000);
        const dayUtc = Date.UTC(nowSh.getUTCFullYear(), nowSh.getUTCMonth(), nowSh.getUTCDate());
        return dayUtc + 16 * 3600 * 1000;
      })();
      // expiring 也可能是整个计费周期的额度，显式拆出每个账号的当日份额。
      const accounts = rows.map(r => ({ ...r, todayExpiring: dailyExpiringOfRow(r, dayEndMs, observedAt) }));
      const dailyExpiring = accounts.reduce((sum, row) => sum + row.todayExpiring, 0);
      const dailyExpiryAt = new Date(dayEndMs).toISOString();
      const allFailedNoCache = rows.length > 0 && rows.every(function (r) {
        return typeof r.error === 'string' && r.error !== '' && !lastGoodCreditRows.has(r.id);
      });
      creditsCache.doc = {
        status: 'signed-in',
        ...allFailedNoCache ? { error: rows[0].error, errorKind: rows[0].errorKind || 'network' } : {},
        credits: {
          remain,
          total,
          accounts,
          ...(rows.every(r => r.error || r.stale) && !allFailedNoCache ? { stale: true } : {}),
          ...endTime !== undefined ? { endTime } : {},
          expiring: dailyExpiring,
          ...dailyExpiring > 0 ? { expiringAt: dailyExpiryAt } : {},
        },
      };
      creditsCache.at = Date.now();
      return creditsCache.doc;
    } catch (error) {
      const message = safeMessage(error);
      if (creditsCache.doc && creditsCache.doc.status === 'signed-in') {
        creditsCache.doc = { ...creditsCache.doc, error: message, errorKind: classifyUiError(error) };
      } else {
        creditsCache.doc = signedOutDoc(message);
      }
      creditsCache.at = Date.now();
      return creditsCache.doc;
    } finally {
      creditsCache.inflight = null;
    }
  })();
  return creditsCache.inflight;
}

// —— OAuth2 登录会话 ——
const activeLogins = new Map();
const recentLogins = [];
function recordLogin(url, outcome) {
  recentLogins.push({ url, at: Date.now(), ...outcome });
  while (recentLogins.length > 5) recentLogins.shift();
}
export function codeartsLoginInfo() {
  const sessions = [];
  activeLogins.forEach(function (entry) {
    sessions.push({ url: entry.session.url, port: entry.session.port, at: entry.at, ...entry.targetId ? { account: entry.targetId } : {} });
  });
  return { pending: sessions.length, sessions, recent: recentLogins.slice(-5) };
}

async function settleLogin(token, targetId) {
  const probeCred = {
    token: str(token.securityToken),
    securityToken: str(token.securityToken),
    accessKeyId: str(token.accessKeyId),
    secretAccessKey: str(token.secretAccessKey),
  };
  let identity = null;
  try { identity = await fetchCallerIdentity(probeCred, AbortSignal.timeout(15000)); } catch { identity = null; }
  // [k010 P1-E③] 登录落盘（upsert / adoptIdentity）进全局锁 + 先 reload：不得与续期或 keeper 的 readMergeWrite 并发
  return lockedWrite(async function () {
    if (targetId) {
      const target = await store.credential(targetId).catch(function () { return undefined; });
      if (target) {
        const known = typeof target.userId === 'string' && target.userId !== '';
        if (!(identity && known && target.userId !== identity.userId)) {
          const cred = credentialFromOAuth(token, target.label);
          cred.userId = cred.userId || target.userId;
          cred.userName = cred.userName || target.userName;
          cred.domainId = cred.domainId || target.domainId;
          const id = await store.upsert(cred, targetId);
          if (identity && identity.userId && identity.userId !== id) {
            await store.adoptIdentity(id, identity);
            return { id: identity.userId, replaced: true };
          }
          return { id, replaced: true };
        }
      }
    }
    const id = await store.upsertFromOAuth(token, undefined, identity || undefined);
    if (identity && identity.userId && id !== identity.userId) await store.adoptIdentity(id, identity);
    return { id, replaced: false };
  });
}

async function startCodeartsLogin(targetId) {
  const session = await startLogin(defaultLoginConfig());
  const at = Date.now();
  const timer = setTimeout(function () {
    if (activeLogins.delete(session.url)) {
      try { session.close(); } catch { /* 忽略 */ }
      recordLogin(session.url, { status: 'error', message: '登录超时（5 分钟）' });
    }
  }, 5 * 60 * 1000);
  timer?.unref?.();
  activeLogins.set(session.url, { session, targetId, at, timer });
  session.promise.then(async function (token) {
    clearTimeout(timer);
    activeLogins.delete(session.url);
    try {
      const result = await settleLogin(token, targetId);
      invalidateCredits();
      await refreshCodeartsModels();
      recordLogin(session.url, { status: 'done', ...result });
    } catch (error) {
      recordLogin(session.url, { status: 'error', message: safeMessage(error) });
    }
  }, function (error) {
    clearTimeout(timer);
    activeLogins.delete(session.url);
    recordLogin(session.url, { status: 'error', message: safeMessage(error) });
  });
  return { url: session.url, port: session.port };
}

// —— 零密文状态 / 详情 ——
export async function codeartsAuthStatus() {
  const list = await accountRefresher.withRuntimeRows(await store.list().catch(function () { return []; }));
  return {
    loggedIn: list.length > 0,
    accountCount: list.length,
    mode: list.some(function (a) { return a.id === MANUAL_ACCOUNT_ID; }) ? 'paste' : (list.length ? 'oauth' : 'none'),
    accounts: list.map(function (a) {
      return {
        id: str(a.id),
        label: str(a.label) || str(a.userName) || str(a.id),
        userName: str(a.userName),
        signable: a.signable === true,
        stale: a.stale === true,
        paused: a.paused === true,
        pinned: a.pinned === true,
        expiration: str(a.expiration),
        // ux-v40：最近一次自动续期失败的原文。空 = 没失败过。
        // 旧实现续期一失败就把号标成 stale 落盘，用户只看到「又掉了」却不知道为什么；
        // 现在网络类失败不再标 stale，靠这个字段告诉面板「这次是链路问题，自己在重试」。
        ...str(a.refreshError) ? { refreshError: str(a.refreshError).slice(0, 200) } : {},
        ...str(a.refreshErrorKind) ? { refreshErrorKind: str(a.refreshErrorKind) } : {},
        ...str(a.refreshErrorAt) ? { refreshErrorAt: str(a.refreshErrorAt) } : {},
      };
    }),
  };
}

export async function codeartsDetail(authStatus = codeartsAuthStatus()) {
  const [credits, auth] = await Promise.all([codeartsCredits(false), authStatus]);
  if (!auth) return undefined;
  await usageReady();
  const authById = new Map(auth.accounts.map(function (a) { return [a.id, a]; }));
  const accounts = (credits.credits && Array.isArray(credits.credits.accounts) ? credits.credits.accounts : []).map(function (r) {
    const a = authById.get(r.id);
    return {
      id: r.id, label: r.label, userName: r.userName,
      size: r.size, remain: r.remain, expiring: r.expiring,
      // expireAt 是套餐周期结束日，不是余额的到期时间；当天作废的签到积分单独给出。
      expireAt: r.expireAt, ...todayExpiryOfRow(r, credits.credits.expiringAt), planName: r.planName, planStatus: r.planStatus,
      basic: r.basic, bonus: r.bonus, onDemand: r.onDemand,
      tokens: r.tokens, checkin: r.checkin,
      signable: r.signable, stale: r.stale === true || (a && a.stale === true), paused: r.paused, pinned: r.pinned,
      expiration: r.expiration || (a && a.expiration),
      error: r.error, errorKind: r.errorKind || (a && a.refreshErrorKind) || undefined,
      refreshError: a && a.refreshError, refreshErrorKind: a && a.refreshErrorKind,
    };
  });
  return {
    loggedIn: auth.loggedIn,
    mode: auth.mode,
    accountCount: auth.accountCount,
    credits: {
      remain: credits.credits ? credits.credits.remain : 0,
      total: credits.credits ? credits.credits.total : 0,
      accounts,
      endTime: credits.credits ? credits.credits.endTime : undefined,
    },
    checkin: accounts.map(function (r) { return { id: r.id, label: r.label, ...r.checkin }; }),
    queue: lastQueue,
    usage: usageSnapshot(),
    models: modelSource,
    modelCount: currentModels.length,
    fetchedAt: creditsCache.at,
  };
}

// —— 池路由 ——
export function codeartsRoute(readToken) {
  return {
    key: CODEARTS_ROUTE_KEY,
    kind: 'codearts',
    providerId: 'codearts',
    channelId: 'codearts',
    displayName: 'CodeArts 积分池',
    priority: 3,
    voucher: false,
    // ux-v54：免费档同时只允许 3 个会话，本机先排队（默认 2，留一格给重试/其他工具）。
    // DSH_CODEARTS_MAX_INFLIGHT 可调；设 0 关掉闸门（回到「撞上去再回退」的旧行为）。
    maxInflight: codeartsMaxInflight(),
    inflightTailMs: codeartsSessionTailMs(),
    // ux-v59：开窗闸门 —— 60 秒内最多开 3 次新会话（失败率在 60s 内第 4 次处从 9% 跳到 49%）。
    maxOpens: codeartsMaxOpens(),
    openWindowMs: codeartsOpenWindowMs(),
    chatUrl: function () { return SNAP_HOST + CHAT_PATH; },
    token: readToken,
    fetch: codeartsFetch,
    models: function () { return currentModels.slice(); },
    hidden: function () {
      return [...externalHidden(CODEARTS_ROUTE_KEY)];
    },
    credits: async function () {
      const doc = await codeartsCredits(false);
      if (doc && doc.error && (!doc.credits || doc.credits.remain === 0)) {
        throw new Error(doc.error);
      }
      return doc;
    },
    status: function () { return codeartsCredits(false); },
    // ux-v14：转发层成功服务后调用，让 60s 积分缓存立刻失效（当日桶记账更准）。
    invalidateCredits: function () { invalidateCredits(); },
  };
}

// —— web 路由 ——
async function readBodyJson(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw.trim() === '') return {};
  try { return rec(JSON.parse(raw)); }
  catch { return { action: 'submit', token: raw }; }
}

async function oauthAction(p, action) {
  if (action === 'start') {
    return { ...(await startCodeartsLogin(str(p.account || p.targetId) || undefined)) };
  }
  if (action === 'submit') {
    const token = str(p.token || p.input || p.code || '').trim();
    if (token === '') throw new Error('请粘贴 CodeArts security_token');
    await lockedWrite(function () { return store.set(token, str(p.label) || '粘贴 token'); });
    invalidateCredits();
    await refreshCodeartsModels();
    return { pasted: true };
  }
  if (action === 'logout') {
    const id = str(p.account || p.id);
    await lockedWrite(function () { return id ? store.remove(id) : store.clear(); });
    invalidateCredits();
    return { id: id || '*' };
  }
  if (action === 'pause') {
    const id = str(p.account || p.id);
    const ok = await lockedWrite(function () { return store.setPaused(id, p.paused !== false); });
    return { id, ok };
  }
  if (action === 'pin') {
    const id = str(p.account || p.id);
    const ok = await lockedWrite(function () { return store.setPinned(id, p.pinned !== false); });
    return { id, ok };
  }
  if (action === 'refresh') {
    // 手动刷新与定时保活共用逐账号跨进程锁；模型目录请求留在锁外。
    await withRefreshLock(function () { return keepAlivePass({ ignoreBackoff: true }); }).catch(function () { return undefined; });
    const result = await refreshCodeartsModels();
    invalidateCredits();
    return { ...result, models: modelSource };
  }
  if (action === 'reload') {
    const ok = await withRefreshLock(async function () {
      return store.reloadFromDisk().catch(function () { return false; });
    });
    invalidateCredits();
    await refreshCodeartsModels();
    return { reloaded: ok === true };
  }
  if (action === 'cancel') {
    activeLogins.forEach(function (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.session.close(); } catch { /* 忽略 */ }
    });
    activeLogins.clear();
    return { cancelled: true };
  }
  return { models: modelSource };
}

/** 在 pool 的 ctx.inject([webServer]) 里调一次；返回回收闭包。 */
export function applyCodeartsRoutes(webCtx, ctx) {
  const disposers = [];
  const register = function (path, handler) {
    try {
      const dispose = webCtx.webServer.register({ kind: 'exact', path, handler });
      disposers.push(hostDisposer(dispose));
    } catch (error) {
      if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn('codearts: 路由注册失败 ' + path, safeMessage(error));
    }
  };

  register(CODEARTS_OAUTH_PATH, async function (req, res) {
    if (!loopbackRequest(req)) return writeJson(res, 403, { error: 'request-not-trusted' });
    if (req.method === 'GET') {
      return writeJson(res, 200, { ok: true, auth: await codeartsAuthStatus(), login: codeartsLoginInfo(), models: modelSource });
    }
    if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' });
    try {
      const payload = await readBodyJson(req, 64 * 1024);
      const action = str(payload.action || 'status').toLowerCase();
      const result = await oauthAction(payload, action);
      return writeJson(res, 200, { ok: true, action, ...result, auth: await codeartsAuthStatus(), login: codeartsLoginInfo() });
    } catch (error) {
      return writeJson(res, 400, { ok: false, error: safeMessage(error), auth: await codeartsAuthStatus() });
    }
  });

  register(CODEARTS_STATUS_PATH, async function (req, res) {
    if (!loopbackRequest(req)) return writeJson(res, 403, { error: 'request-not-trusted' });
    if (req.method !== 'GET') return writeJson(res, 405, { error: 'method not allowed' });
    let force = false;
    try { force = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('refresh') === '1'; } catch { force = false; }
    const doc = await codeartsCredits(force);
    const list = await store.list().catch(function () { return []; });
    return writeJson(res, 200, {
      ...doc,
      account: list.length ? (str(list[0].userName) || str(list[0].label) || str(list[0].id)) : '',
      modelCount: currentModels.length,
      models: currentModels.map(function (m) { return { id: m.id, name: m.name, rate: m.rate }; }),
      // 签到列与 workbuddy / trae 同形：直接来自积分统计里当天的福利活动状态，
      // 不再写死 claimable:false（否则面板永远是灰的）。
      checkin: (function () {
        const accounts = doc && doc.credits && Array.isArray(doc.credits.accounts) ? doc.credits.accounts : [];
        const ci = accounts.length && accounts[0] && accounts[0].checkin ? accounts[0].checkin : undefined;
        if (!ci) return { supported: true, claimable: false };
        return {
          supported: true,
          claimable: ci.claimable === true,
          checkedIn: ci.claimedToday === true,
          claimedToday: ci.claimedToday === true,
          reward: ci.amount,
          amount: ci.amount,
        };
      })(),
      source: modelSource,
    });
  });

  register(CODEARTS_CHECKIN_PATH, async function (req, res) {
    if (!loopbackRequest(req)) return writeJson(res, 403, { error: 'request-not-trusted' });
    if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' });
    const c = await pickCredential().catch(function () { return undefined; });
    if (!c) {
      const signedOut = { state: 'signed-out', amount: 0, message: '未登录' };
      return writeJson(res, 200, { ...signedOut, claim: signedOut });
    }
    let claim;
    try { claim = await claimCheckin(c, AbortSignal.timeout(25000)); }
    catch (error) { claim = { state: 'failed', amount: 0, message: safeMessage(error) }; }
    invalidateCredits();
    return writeJson(res, 200, { ...claim, claim });
  });

  register(CODEARTS_QUEUE_PATH, async function (req, res) {
    if (!loopbackRequest(req)) return writeJson(res, 403, { error: 'request-not-trusted' });
    if (req.method === 'GET') return writeJson(res, 200, { ok: true, queue: lastQueue });
    if (req.method !== 'POST') return writeJson(res, 405, { error: 'method not allowed' });
    try {
      const payload = await readBodyJson(req, 8 * 1024);
      const model = canonicalModel(str(payload.model) || (currentModels[0] ? currentModels[0].id : 'GLM-5.2'));
      const chatId = str(payload.chatId) || ('probe-' + Date.now());
      const c = await pickCredential();
      if (!c) return writeJson(res, 200, { ok: false, error: '未登录' });
      lastQueue = await probeQueue(c, model, chatId, AbortSignal.timeout(15000));
      return writeJson(res, 200, { ok: true, queue: lastQueue });
    } catch (error) {
      return writeJson(res, 400, { ok: false, error: safeMessage(error) });
    }
  });

  return function () {
    activeLogins.forEach(function (entry) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.session.close(); } catch { /* 忽略 */ }
    });
    activeLogins.clear();
    for (const d of disposers) { try { d(); } catch { /* 忽略 */ } }
  };
}

/**
 * 驱动登记：池层只经 createDriverRoute("codearts", readToken) 构造路由，
 * 原生闸门（maxInflight / openWindow）留在上面那条规格里，不在这里复制。
 * 与装配层懒加载器配合，registerDriver 支持模块重载幂等覆盖。
 */
export const codeartsDriver = { kind: "codearts", create: codeartsRoute };
registerDriver(codeartsDriver);
