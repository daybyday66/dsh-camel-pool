// CodeArts 单账号续期协调器：插件与 keeper 共用 .keeper-lock。
// 关键纪律：锁必须在刷新 POST 之前拿到；抢不到锁只读盘采纳，绝不先发请求。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withAccountFileLock, atomicWriteText } from './file-lock.mjs'
import { classifyRefreshError, expirationMs, storedAtMs, credentialMaterial, normalizeStsCredential } from './refresh-policy.js'

const REFRESH_SKEW_MS = 18 * 60 * 1000
const STALE_RETRY_MS = 5 * 60 * 1000
const CONNECT_BACKOFF = [15_000, 30_000, 60_000, 120_000, 300_000]
const UNKNOWN_BACKOFF = [60_000, 120_000, 300_000]
const OTHER_BACKOFF = [60_000, 180_000, 300_000]

function backoffFor(kind, fails) {
  const table = kind === 'connect_fail' ? CONNECT_BACKOFF
    : (kind === 'unknown_timeout' || kind === 'unknown_after_send') ? UNKNOWN_BACKOFF : OTHER_BACKOFF
  return table[Math.min(Math.max(1, fails), table.length) - 1]
}
function errorText(error) { return error instanceof Error ? error.message : String(error == null ? '' : error) }
function rtFingerprint(token) { return token ? crypto.createHash('sha256').update(token).digest('hex').slice(0, 12) : 'none' }

export class CodeartsAccountRefresher {
  constructor(options) {
    this.store = options.store
    this.accountsPath = options.accountsPath
    this.lockPath = options.lockPath || path.join(path.dirname(options.accountsPath), '.keeper-lock')
    this.refreshToken = options.refreshToken
    this.defaultLoginConfig = options.defaultLoginConfig
    this.credentialFromOAuth = options.credentialFromOAuth
    this.errors = new Map()
    this.attempts = new Map()
  }
  runtimeRow(id) {
    const error = this.errors.get(id)
    return error ? { refreshError: error.text, refreshErrorKind: error.kind, refreshErrorAt: error.at } : {}
  }
  async withRuntimeRows(rows) {
    const accounts = this.readDocument()?.accounts || {}
    const userIdToKey = new Map()
    for (const [key, account] of Object.entries(accounts)) {
      if (account && typeof account.userId === 'string' && account.userId !== '') userIdToKey.set(account.userId, key)
    }
    return (rows || []).map((row) => {
      const key = Object.prototype.hasOwnProperty.call(accounts, row.id) ? row.id : (userIdToKey.get(row.id) || row.id)
      const disk = accounts[key] || {}
      const runtime = this.runtimeRow(key)
      const merged = { ...row }
      for (const field of ['refreshError', 'refreshErrorKind', 'refreshErrorAt']) {
        const value = runtime[field] !== undefined ? runtime[field] : disk[field]
        if (value === undefined || value === null || value === '') delete merged[field]
        else merged[field] = value
      }
      return merged
    })
  }
  readDocument() {
    try {
      const doc = JSON.parse(fs.readFileSync(this.accountsPath, 'utf8'))
      if (!doc || typeof doc !== 'object' || !doc.accounts || typeof doc.accounts !== 'object') return undefined
      if (!Array.isArray(doc.order)) doc.order = Object.keys(doc.accounts)
      return doc
    } catch { return undefined }
  }
  async writeDocument(doc) {
    const body = JSON.stringify(doc, null, 2)
    await atomicWriteText(this.accountsPath, body)
    // 与主文档完全同内容的兜底副本；主写成功后才更新，备份失败不影响本轮。
    try { await atomicWriteText(this.accountsPath + '.bak', body) } catch {}
  }
  recoveryPath(id) { return path.join(path.dirname(this.accountsPath), '.codearts-recovery.' + id + '.json') }
  readRecovery(id) {
    try {
      const rec = JSON.parse(fs.readFileSync(this.recoveryPath(id), 'utf8'))
      return rec && rec.accountId === id && rec.cred ? rec : undefined
    } catch { return undefined }
  }
  clearRecovery(id) { try { fs.unlinkSync(this.recoveryPath(id)) } catch {} }
  async replayRecovery(doc, id) {
    const rec = this.readRecovery(id)
    const current = doc.accounts[id]
    if (!rec || !current) return 'none'
    if (current.refreshToken === rec.cred.refreshToken) { this.clearRecovery(id); return 'applied' }
    if (rec.previousRefreshToken && current.refreshToken && current.refreshToken !== rec.previousRefreshToken) {
      // 磁盘已经走到第三条 RT 链；不能用更早的 recovery 覆盖它。
      const diskAt = storedAtMs(current.storedAt)
      const recAt = storedAtMs(rec.receivedAt)
      if (diskAt > 0 && recAt > 0 && diskAt >= recAt) this.clearRecovery(id)
      return 'superseded'
    }
    if (!rec.previousRefreshToken) {
      const diskAt = storedAtMs(current.storedAt)
      const recAt = storedAtMs(rec.receivedAt)
      if (diskAt > 0 && recAt > 0 && diskAt > recAt) return 'superseded'
    }
    const recovered = normalizeStsCredential(rec.cred)
    doc.accounts[id] = normalizeStsCredential({ ...current, ...recovered, storedAt: new Date().toISOString() })
    for (const key of ['stale','refreshError','refreshErrorKind','refreshErrorAt','refreshRetryAt','refreshRetryRt']) delete doc.accounts[id][key]
    await this.writeDocument(doc)
    this.clearRecovery(id)
    return 'written'
  }
  async markFailure(id, cred, text, kind, notBefore, signal) {
    if (signal?.aborted) {
      return { status: 'aborted', checked: 1, refreshed: 0, needsLogin: [], errorKind: 'timeout', error: text, retryAfterMs: 0, cred }
    }
    // reused 只表示“这次提交撞上了旧 RT”，可能是另一写者已轮换；没有读到第三条链之前，
    // 不能把它直接判成需要人工重登。只有明确的 invalid_grant 才落 stale。
    const stale = kind === 'hard'
    const doc = this.readDocument()
    const current = doc && doc.accounts[id]
    if (current && (!cred.refreshToken || current.refreshToken === cred.refreshToken)) {
      current.refreshError = text.slice(0, 240)
      current.refreshErrorKind = kind
      current.refreshErrorAt = new Date().toISOString()
      current.refreshRetryAt = new Date(notBefore).toISOString()
      current.refreshRetryRt = rtFingerprint(current.refreshToken)
      if (stale) current.stale = true
      else if (kind === 'reused') delete current.stale
      if (signal?.aborted) {
        return { status: 'aborted', checked: 1, refreshed: 0, needsLogin: [], errorKind: 'timeout', error: text, retryAfterMs: 0, cred }
      }
      try { await this.writeDocument(doc) } catch {}
    }
    this.errors.set(id, { text: text.slice(0, 300), kind, at: Date.now() })
    const previous = this.attempts.get(id)
    const fails = (previous && previous.kind === kind ? previous.fails : 0) + 1
    this.attempts.set(id, { fails, kind, at: Date.now(), notBefore })
    await this.store.reloadFromDisk().catch(() => false)
    return { status: stale ? 'needs-login' : 'failed', errorKind: kind, error: text, needsLogin: (stale || cred.stale === true) ? [id] : [], checked: 1, refreshed: 0, retryAfterMs: Math.max(0, notBefore - Date.now()), cred }
  }
  async refreshAccount(id, options = {}) {
    const beforeRt = typeof options.beforeRt === 'string' ? options.beforeRt : ''
    const waitMs = Number.isFinite(options.waitMs) ? options.waitMs : 35_000
    const txDeadlineMs = Number.isFinite(options.txDeadlineMs) ? options.txDeadlineMs : 60_000
    const lockResult = await withAccountFileLock(this.lockPath, async (signal) => {
      const doc = this.readDocument()
      if (!doc || !doc.accounts[id]) return { status: 'gone', needsLogin: [], checked: 0, refreshed: 0 }
      const replay = await this.replayRecovery(doc, id).catch(() => 'none')
      const latest = replay === 'written' ? this.readDocument() : doc
      let cred = latest && latest.accounts[id]
      if (!cred) return { status: 'gone', needsLogin: [], checked: 0, refreshed: 0 }
      const stsNormalized = normalizeStsCredential(cred)
      if (stsNormalized !== cred) {
        latest.accounts[id] = stsNormalized
        cred = stsNormalized
        await this.writeDocument(latest)
        await this.store.reloadFromDisk().catch(() => false)
      }
      if (beforeRt && cred.refreshToken && beforeRt !== cred.refreshToken) {
        const hadRuntimeFlags = cred.stale === true || cred.refreshError || cred.refreshRetryAt || cred.refreshRetryRt
        delete cred.stale
        delete cred.refreshError
        delete cred.refreshErrorKind
        delete cred.refreshErrorAt
        delete cred.refreshRetryAt
        delete cred.refreshRetryRt
        if (hadRuntimeFlags) await this.writeDocument(latest).catch(() => {})
        this.errors.delete(id)
        this.attempts.delete(id)
        await this.store.reloadFromDisk().catch(() => false)
        return { status: 'adopted', rotated: 1, checked: 0, refreshed: 0, needsLogin: [], cred }
      }
      const exp = expirationMs(cred)
      const left = Number.isNaN(exp) ? -1 : exp - Date.now()
      // stale 不是“立刻重发 RT”的理由：STS 尚新鲜时继续用，避免每 5 分钟撞同一枚被拒 RT。
      const needsRefresh = options.normalizeOnly !== true &&
        (options.force === true || !Number.isFinite(left) || left < REFRESH_SKEW_MS)
      if (!needsRefresh) {
        this.errors.delete(id)
        return { status: 'fresh', checked: 0, refreshed: 0, needsLogin: [], cred }
      }
      if (!cred.refreshToken || !cred.dpopPrivateKey || !cred.clientId) {
        const text = '缺少 refreshToken、DPoP 私钥或 clientId，无法自动续期'
        return { status: 'unavailable', checked: 0, refreshed: 0, needsLogin: [id], errorKind: 'auth', error: text, cred }
      }
      const prior = this.attempts.get(id)
      const diskRetryAt = Date.parse(cred.refreshRetryAt || '')
      const sharedActive = Number.isFinite(diskRetryAt) &&
        (!cred.refreshRetryRt || cred.refreshRetryRt === rtFingerprint(cred.refreshToken))
      const diskKind = sharedActive ? (cred.refreshErrorKind || '') : ''
      const localKind = prior?.kind || ''
      // 本地与磁盘退避分别判定：唤醒只能绕过双方各自的 connect_fail，不能用旧的本地
      // connect 状态绕过 keeper 刚写入的 other/hard 共享退避。
      const bypassDisk = options.ignoreBackoff === true ||
        (options.ignoreConnectBackoff === true && diskKind === 'connect_fail')
      const bypassLocal = options.ignoreBackoff === true ||
        (options.ignoreConnectBackoff === true && localKind === 'connect_fail')
      const blockedUntil = Math.max(
        bypassDisk ? 0 : (sharedActive ? diskRetryAt : 0),
        bypassLocal ? 0 : (prior?.notBefore || 0),
      )
      const now = Date.now()
      if (blockedUntil > now) {
        const kind = diskKind || localKind
        const text = (sharedActive && diskKind ? cred.refreshError : undefined) || this.errors.get(id)?.text
        return { status: 'backoff', checked: 0, refreshed: 0, needsLogin: cred.stale === true ? [id] : [], retryAfterMs: blockedUntil - now, errorKind: kind, error: text, cred }
      }
      let refreshSignal = signal
      try { refreshSignal = AbortSignal.any([signal, AbortSignal.timeout(25_000)]) } catch {}
      let raw
      try {
        raw = await this.refreshToken(this.defaultLoginConfig(), {
          userId: cred.userId ?? '', userName: cred.userName ?? '', domainId: cred.domainId ?? '',
          securityToken: cred.token, accessKeyId: cred.accessKeyId ?? '', secretAccessKey: cred.secretAccessKey ?? '',
          expiration: cred.expiration ?? '', refreshToken: cred.refreshToken, clientId: cred.clientId,
          dpopPrivateKey: cred.dpopPrivateKey,
        }, refreshSignal)
      } catch (error) {
        const text = errorText(error)
        const kind = classifyRefreshError(error)
        if (kind === 'reused' || kind === 'hard') {
          // 锁内 POST 失败后再读一次：旧版插件或人工操作可能刚把新 RT 写进来。
          // 只要 RT 已代际前进，就采纳新链，绝不把 stale/旧错误覆盖到新链上。
          const newest = this.readDocument()
          const current = newest && newest.accounts[id]
          if (current && current.refreshToken && current.refreshToken !== cred.refreshToken) {
            this.errors.delete(id)
            this.attempts.delete(id)
            await this.store.reloadFromDisk().catch(() => false)
            return { status: 'adopted-after-rejection', rotated: 1, checked: 1, refreshed: 0, needsLogin: [], cred: current }
          }
        }
        const previousFails = prior && prior.kind === kind ? prior.fails : 0
        const fails = previousFails + 1
        const baseDelay = kind === 'hard' || kind === 'reused' ? STALE_RETRY_MS : backoffFor(kind, fails)
        const jitter = Math.round(baseDelay * (0.85 + Math.random() * 0.3))
        return this.markFailure(id, cred, text, kind, Date.now() + jitter, signal)
      }
      const next = this.credentialFromOAuth(raw, cred.label)
      const merged = normalizeStsCredential({ ...cred, ...next, storedAt: new Date().toISOString() })
      delete merged.stale
      delete merged.refreshError
      delete merged.refreshErrorKind
      delete merged.refreshErrorAt
      delete merged.refreshRetryAt
      delete merged.refreshRetryRt
      try {
        await atomicWriteText(this.recoveryPath(id), JSON.stringify({ accountId: id, previousRefreshToken: cred.refreshToken, cred: merged, receivedAt: new Date().toISOString() }))
      } catch {}
      const newest = this.readDocument()
      if (!newest || !newest.accounts[id]) {
        this.clearRecovery(id)
        return { status: 'gone-after-refresh', checked: 1, refreshed: 1, needsLogin: [], cred: merged }
      }
      const current = newest.accounts[id]
      if (current.refreshToken !== cred.refreshToken) {
        this.clearRecovery(id)
        await this.store.reloadFromDisk().catch(() => false)
        return { status: 'superseded-after-refresh', checked: 1, refreshed: 0, rotated: 1, needsLogin: [], cred: current }
      }
      // 锁事务超时只发 abort，不提前释放锁。此时 RT 可能已经轮换，recovery 必须保留给下一轮；
      // 但绝不能继续把旧快照写入主文档。
      if (signal?.aborted) {
        return { status: 'aborted-after-refresh', checked: 1, refreshed: 0, needsLogin: [], errorKind: 'timeout', error: 'account lock deadline exceeded before document commit', cred: merged }
      }
      newest.accounts[id] = merged
      await this.writeDocument(newest)
      this.clearRecovery(id)
      this.errors.delete(id)
      this.attempts.delete(id)
      await this.store.reloadFromDisk().catch(() => false)
      return { status: 'refreshed', checked: 1, refreshed: 1, rotated: 1, needsLogin: [], cred: merged }
    }, { waitMs, txDeadlineMs })
    if (lockResult === null) {
      await this.store.reloadFromDisk().catch(() => false)
      const cred = await this.store.credential(id).catch(() => undefined)
      return { status: 'lock-busy', checked: 0, refreshed: 0, needsLogin: [], retryAfterMs: 15_000, cred }
    }
    return lockResult
  }
  credential(cred) { return credentialMaterial(cred) }
}
