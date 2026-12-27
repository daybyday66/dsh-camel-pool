#!/usr/bin/env node
// CodeArts 单账号续期协调器回归：临时目录 + 假上游，不访问网络、不读真实账号。
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CodeartsAccountRefresher } from '../lib/providers/codearts/account-refresh.js'
import { dailyExpiringOfRow, todayExpiryOfRow } from '../lib/providers/codearts/index.js'
import { atomicWriteText } from '../lib/providers/codearts/file-lock.mjs'
import { classifyRefreshError, classifyUiError, credentialMaterial, hasNewSts } from '../lib/providers/codearts/refresh-policy.js'
import * as engine from '../lib/providers/codearts/engine.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codearts-refresh-check-'))
const accountsPath = path.join(tmp, '.codearts-accounts.json')
const lockPath = path.join(tmp, '.keeper-lock')
const id = 'account-a'
let seq = 0

function future(ms) { return new Date(Date.now() + ms).toISOString() }
function docWith(accounts) { return { version: 1, order: Object.keys(accounts), accounts } }
function cred(rt, extra = {}) {
  return {
    userId: 'user', userName: 'tester', domainId: 'domain', label: 'fixture',
    refreshToken: rt, token: 'sts-old', securityToken: 'sts-old',
    clientId: 'codearts-agent', dpopPrivateKey: 'fixture-key',
    expiration: future(-60000), storedAt: new Date().toISOString(), ...extra,
  }
}
async function writeDoc(doc) { await atomicWriteText(accountsPath, JSON.stringify(doc, null, 2)) }
function readDoc() { return JSON.parse(fs.readFileSync(accountsPath, 'utf8')) }
function makeStore() {
  return {
    async ids() { return Object.keys(readDoc().accounts) },
    async credential(accountId) { const c = readDoc().accounts[accountId]; return c ? { ...c } : undefined },
    async list() { return Object.values(readDoc().accounts).map((c) => ({ ...c, id: c.userId })) },
    async reloadFromDisk() { return true },
  }
}
function nextCredential(rt) {
  seq += 1
  return {
    refreshToken: rt || ('rt-new-' + seq), token: 'sts-new-' + seq, securityToken: 'sts-new-' + seq,
    expiration: future(7200000), storedAt: new Date().toISOString(),
  }
}
function makeRefresher(refreshToken) {
  return new CodeartsAccountRefresher({
    store: makeStore(), accountsPath, lockPath, refreshToken,
    defaultLoginConfig: () => ({}), credentialFromOAuth: (raw, label) => ({ ...raw, label }),
  })
}
async function reset(accounts) {
  for (const name of fs.readdirSync(tmp)) if (name.startsWith('.codearts-recovery.')) fs.unlinkSync(path.join(tmp, name))
  await writeDoc(docWith(accounts))
}

let passed = 0
async function test(name, fn) { await fn(); passed += 1; console.log('[codearts-refresh] ok:', name) }

try {
  await test('connect_fail 只写可重试错误，不落 stale，并触发共享退避', async () => {
    await reset({ [id]: cred('rt-network') })
    let calls = 0
    const refresher = makeRefresher(async () => {
      calls += 1
      const e = new Error('getaddrinfo ENOTFOUND sts.cn-north-4.myhuaweicloud.com')
      e.code = 'ENOTFOUND'
      throw e
    })
    const first = await refresher.refreshAccount(id)
    assert.equal(first.status, 'failed')
    assert.equal(first.errorKind, 'connect_fail')
    assert.ok(first.retryAfterMs > 0)
    const disk = readDoc().accounts[id]
    assert.notEqual(disk.stale, true)
    assert.equal(disk.refreshErrorKind, 'connect_fail')
    assert.ok(Date.parse(disk.refreshRetryAt) > Date.now())
    assert.match(disk.refreshRetryRt, /^[a-f0-9]{12}$/)
    const second = makeRefresher(async () => { calls += 1; throw new Error('must not POST') })
    const blocked = await second.refreshAccount(id, { beforeRt: 'rt-network' })
    assert.equal(blocked.status, 'backoff')
    assert.equal(calls, 1)
  })

  await test('hard invalid_grant 才落 stale；reused 不直接判人工重登', async () => {
    await reset({ [id]: cred('rt-hard') })
    const hard = makeRefresher(async () => { throw new Error('refresh token failed: 400 invalid_grant') })
    const r1 = await hard.refreshAccount(id)
    assert.equal(r1.status, 'needs-login')
    assert.equal(readDoc().accounts[id].stale, true)

    await reset({ [id]: cred('rt-reused') })
    const reused = makeRefresher(async () => { throw new Error('STS5.1806 refresh token has been used') })
    const r2 = await reused.refreshAccount(id)
    assert.equal(r2.status, 'failed')
    assert.equal(r2.errorKind, 'reused')
    assert.notEqual(readDoc().accounts[id].stale, true)
  })

  await test('RT 换代后采纳新链并清除旧 stale/退避', async () => {
    await reset({ [id]: cred('rt-newest', { stale: true, refreshError: 'old', refreshErrorKind: 'connect_fail', refreshRetryAt: future(600000), refreshRetryRt: 'deadbeefdead' }) })
    const refresher = makeRefresher(async () => { throw new Error('must not POST') })
    const result = await refresher.refreshAccount(id, { beforeRt: 'rt-old' })
    assert.equal(result.status, 'adopted')
    const disk = readDoc().accounts[id]
    assert.notEqual(disk.stale, true)
    assert.equal(disk.refreshError, undefined)
    assert.equal(disk.refreshRetryAt, undefined)
  })

  await test('两个独立协调器并发同账号：只 POST 一次，后者采纳新 RT', async () => {
    await reset({ [id]: cred('rt-concurrent') })
    let calls = 0
    const refreshToken = async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 250))
      return nextCredential('rt-rotated')
    }
    const a = makeRefresher(refreshToken)
    const b = makeRefresher(refreshToken)
    const [ra, rb] = await Promise.all([
      a.refreshAccount(id, { beforeRt: 'rt-concurrent' }),
      b.refreshAccount(id, { beforeRt: 'rt-concurrent' }),
    ])
    assert.equal(calls, 1)
    assert.deepEqual([ra.status, rb.status].sort(), ['adopted', 'refreshed'])
    assert.equal(readDoc().accounts[id].refreshToken, 'rt-rotated')
    assert.equal(readDoc().accounts[id].stale, undefined)
  })

  await test('旧 recovery 不能覆盖第三代 RT，且会被淘汰清理', async () => {
    await reset({ [id]: cred('rt-third', { expiration: future(7200000), storedAt: new Date().toISOString() }) })
    const recPath = path.join(tmp, '.codearts-recovery.' + id + '.json')
    fs.writeFileSync(recPath, JSON.stringify({
      accountId: id, previousRefreshToken: 'rt-second', receivedAt: future(-60000),
      cred: cred('rt-second', { token: 'stale-second', expiration: future(3600000) }),
    }))
    const refresher = makeRefresher(async () => { throw new Error('must not POST') })
    const result = await refresher.refreshAccount(id, { beforeRt: 'rt-third' })
    assert.equal(result.status, 'fresh')
    assert.equal(readDoc().accounts[id].refreshToken, 'rt-third')
    assert.equal(fs.existsSync(recPath), false)
  })

  await test('活锁占用时返回 lock-busy，不发 POST', async () => {
    await reset({ [id]: cred('rt-locked') })
    const payload = { pid: process.pid, owner: 'fixture', lockId: 'fixture', createdAt: Date.now(), expiresAt: Date.now() + 60000 }
    fs.writeFileSync(lockPath, JSON.stringify(payload))
    try {
      const refresher = makeRefresher(async () => { throw new Error('must not POST') })
      const result = await refresher.refreshAccount(id, { waitMs: 120 })
      assert.equal(result.status, 'lock-busy')
      assert.equal(readDoc().accounts[id].refreshToken, 'rt-locked')
    } finally { fs.unlinkSync(lockPath) }
  })

  await test('唤醒不能用旧本地 connect 状态越过磁盘 other 退避；失败计数按种类重置', async () => {
    await reset({ [id]: cred('rt-wake-backoff') })
    let calls = 0
    let mode = 'connect'
    const refresher = makeRefresher(async () => {
      calls += 1
      if (mode === 'connect') {
        const e = new Error('getaddrinfo ENOTFOUND sts.example.test')
        e.code = 'ENOTFOUND'
        throw e
      }
      throw new Error('unexpected upstream response 500')
    })
    const first = await refresher.refreshAccount(id)
    assert.equal(first.errorKind, 'connect_fail')
    assert.equal(refresher.attempts.get(id).fails, 1)

    // keeper 已在共享文档写入 other 退避；本地仍保留旧的 connect_fail。
    const doc = readDoc()
    Object.assign(doc.accounts[id], {
      refreshErrorKind: 'other', refreshError: 'keeper shared backoff',
      refreshRetryAt: future(600000),
    })
    // RT 指纹必须匹配当前链，否则共享退避会被视为属于旧 RT。
    doc.accounts[id].refreshRetryRt = crypto.createHash('sha256').update('rt-wake-backoff').digest('hex').slice(0, 12)
    await writeDoc(doc)
    const blocked = await refresher.refreshAccount(id, { ignoreConnectBackoff: true })
    assert.equal(blocked.status, 'backoff')
    assert.equal(blocked.errorKind, 'other')
    assert.match(blocked.error, /keeper shared backoff/)
    assert.equal(calls, 1, 'disk other backoff must not be bypassed by stale local connect state')

    mode = 'other'
    const other = await refresher.refreshAccount(id, { ignoreBackoff: true })
    assert.equal(other.errorKind, 'other')
    assert.equal(refresher.attempts.get(id).fails, 1, 'new error kind restarts backoff at the first step')
    mode = 'connect'
    const connectAgain = await refresher.refreshAccount(id, { ignoreBackoff: true })
    assert.equal(connectAgain.errorKind, 'connect_fail')
    assert.equal(refresher.attempts.get(id).fails, 1, 'kind change must reset consecutive failure count')
  })

  await test('OAuth 只映射 token 时，落盘仍补齐同代 securityToken；历史失配读路径统一 STS', async () => {
    assert.equal(typeof engine.credentialFromOAuth, 'function', 'engine must export credentialFromOAuth')
    await reset({ [id]: cred('rt-sts-fields', { token: 'sts-prev', securityToken: 'sts-prev', accessKeyId: 'ak-prev', secretAccessKey: 'sk-prev' }) })
    const refresher = new CodeartsAccountRefresher({
      store: makeStore(), accountsPath, lockPath,
      refreshToken: async () => ({
        securityToken: 'sts-oauth-new', accessKeyId: 'ak-new', secretAccessKey: 'sk-new',
        refreshToken: 'rt-sts-rotated', expiration: future(7200000),
      }),
      defaultLoginConfig: () => ({}), credentialFromOAuth: engine.credentialFromOAuth,
    })
    const outcome = await refresher.refreshAccount(id, { force: true })
    assert.equal(outcome.status, 'refreshed')
    const disk = readDoc().accounts[id]
    assert.equal(disk.token, 'sts-oauth-new')
    assert.equal(disk.securityToken, 'sts-oauth-new')
    assert.equal(disk.accessKeyId, 'ak-new')
    assert.equal(disk.secretAccessKey, 'sk-new')

    const mixed = cred('rt-history', { token: 'sts-current', securityToken: 'sts-stale' })
    const material = credentialMaterial(mixed)
    assert.equal(material.token, 'sts-current')
    assert.equal(material.securityToken, 'sts-current')

    // 新鲜但历史失配：保活必须进锁落盘修复，同时不能消费仍有效的 RT。
    await reset({ [id]: cred('rt-sts-fresh-mixed', {
      token: 'sts-current', securityToken: 'sts-stale', expiration: future(7200000),
    }) })
    let posts = 0
    const repair = makeRefresher(async () => { posts += 1; throw new Error('must not POST') })
    const repaired = await repair.refreshAccount(id, { beforeRt: 'rt-sts-fresh-mixed' })
    assert.equal(repaired.status, 'fresh')
    assert.equal(posts, 0)
    const repairedDisk = readDoc().accounts[id]
    assert.equal(repairedDisk.token, 'sts-current')
    assert.equal(repairedDisk.securityToken, 'sts-current')
    assert.equal(repairedDisk.refreshToken, 'rt-sts-fresh-mixed')

    // 并发请求已观察到 RT 换代时，即使新 STS 很快进入刷新窗口，当轮也只能规范化。
    await reset({ [id]: cred('rt-sts-normalize-only', {
      token: 'sts-new-generation', securityToken: 'sts-old-generation', expiration: future(-60000),
    }) })
    let normalizeOnlyPosts = 0
    const normalizeOnly = makeRefresher(async () => { normalizeOnlyPosts += 1; throw new Error('must not POST') })
    const held = await normalizeOnly.refreshAccount(id, { beforeRt: 'rt-sts-normalize-only', normalizeOnly: true })
    assert.equal(held.status, 'fresh')
    assert.equal(normalizeOnlyPosts, 0)
    assert.equal(readDoc().accounts[id].securityToken, 'sts-new-generation')
  })

  await test('错误 UI 分类：网络与明确鉴权分开', () => {
    assert.equal(classifyRefreshError(new Error('getaddrinfo ENOTFOUND x')), 'connect_fail')
    assert.equal(classifyUiError(new Error('invalid_grant')), 'auth')
    assert.equal(classifyUiError(new Error('socket hang up')), 'network')
    assert.equal(hasNewSts('sts-old', { token: 'sts-old' }), false)
    assert.equal(hasNewSts('sts-old', { token: '' }), false)
    assert.equal(hasNewSts('sts-old', { token: 'sts-new' }), true)
  })


  await test('withRuntimeRows 合并磁盘与本进程错误，且兼容 userId 作为 row.id', async () => {
    await reset({ [id]: cred('rt-runtime-rows', {
      expiration: future(7200000), refreshError: 'keeper disk failure', refreshErrorKind: 'connect_fail',
      refreshErrorAt: '2026-12-04T12:00:00.000Z',
    }) })
    const refresher = makeRefresher(async () => { throw new Error('must not POST') })
    const store = makeStore()
    const diskRows = await refresher.withRuntimeRows(await store.list())
    assert.equal(diskRows[0].id, 'user')
    assert.equal(diskRows[0].refreshError, 'keeper disk failure')
    assert.equal(diskRows[0].refreshErrorKind, 'connect_fail')
    assert.equal(diskRows[0].refreshErrorAt, '2026-12-04T12:00:00.000Z')
    refresher.errors.set(id, { text: 'local newer failure', kind: 'unknown_timeout', at: 1796380000000 })
    const localRows = await refresher.withRuntimeRows(await store.list())
    assert.equal(localRows[0].refreshError, 'local newer failure')
    assert.equal(localRows[0].refreshErrorKind, 'unknown_timeout')
  })

  await test('CodeArts 用量账本：重启后先读旧账再记账，不清零也不覆盖历史', async () => {
    const home = fs.mkdtempSync(path.join(tmp, 'ledger-'))
    const file = path.join(home, '.codearts-usage.json')
    const key = (ms) => { const d = new Date(ms); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-') }
    const now = Date.now(), today = key(now), before = key(now - 3 * 86400000)
    const day = (requests) => ({ models: { m: { requests } }, accounts: { [id]: { requests } } })
    fs.writeFileSync(file, JSON.stringify({ version: 1, days: { [before]: day(30), [today]: day(14) } }))
    const saved = process.env.DSH_HOME
    process.env.DSH_HOME = home
    try {
      const ledger = await import('../lib/providers/codearts/credits.js')
      ledger.noteRequest(id, 'm') // 冷启动第一笔，此时旧文件还没读完
      await ledger.usageReady()
      await new Promise((resolve) => setImmediate(resolve))
      assert.equal(ledger.usageSnapshot().today.requests, 15)
      await ledger.usageTracker().flush()
      const { days } = JSON.parse(fs.readFileSync(file, 'utf8'))
      assert.deepEqual([days[before].models.m.requests, days[today].models.m.requests], [30, 15])
    } finally {
      if (saved === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = saved
    }
  })

  await test('IAM 强刷只绕过 connect 退避；积分仅用新 STS 重放一次', async () => {
    const { forcedRefreshBackoffOptions } = await import('../lib/providers/codearts/refresh-policy.js')
    const { fetchAccountCreditsWithIamRetry } = await import('../lib/providers/codearts/credits.js')
    assert.deepEqual(forcedRefreshBackoffOptions(true), { ignoreConnectBackoff: true })
    assert.equal(Object.prototype.hasOwnProperty.call(forcedRefreshBackoffOptions(true), 'ignoreBackoff'), false)
    await reset({ [id]: cred('rt-force-backoff') })
    const doc = readDoc()
    Object.assign(doc.accounts[id], {
      refreshErrorKind: 'unknown_after_send', refreshError: 'unknown after send',
      refreshRetryAt: future(600000),
      refreshRetryRt: crypto.createHash('sha256').update('rt-force-backoff').digest('hex').slice(0, 12),
    })
    await writeDoc(doc)
    let posts = 0
    const refresher = makeRefresher(async () => { posts += 1; throw new Error('must not POST') })
    const blocked = await refresher.refreshAccount(id, {
      beforeRt: 'rt-force-backoff', force: true, ...forcedRefreshBackoffOptions(true),
    })
    assert.equal(blocked.status, 'backoff')
    assert.equal(posts, 0)

    const seen = []
    const read = async (c) => {
      seen.push(c.token)
      if (c.token === 'sts-old') {
        const error = new Error('APIG.0301 IAM token invalid')
        error.iamTokenInvalid = true
        throw error
      }
      return { credits: { remain: 1 } }
    }
    const ok = await fetchAccountCreditsWithIamRetry(
      { token: 'sts-old' }, undefined,
      async () => ({ token: 'sts-new', securityToken: 'sts-new' }), read,
    )
    assert.equal(ok.credits.remain, 1)
    assert.deepEqual(seen, ['sts-old', 'sts-new'])
    await assert.rejects(
      fetchAccountCreditsWithIamRetry({ token: 'sts-old' }, undefined, async () => ({ token: 'sts-old' }), read),
      (error) => error.errorKind === 'auth',
    )
  })

  await test('主文档写成功同步 .bak；gone/superseded 后清理 recovery', async () => {
    await reset({ [id]: cred('rt-backup') })
    const okRefresher = makeRefresher(async () => nextCredential('rt-backup-new'))
    const success = await okRefresher.refreshAccount(id)
    assert.equal(success.status, 'refreshed')
    const bak = JSON.parse(fs.readFileSync(accountsPath + '.bak', 'utf8'))
    assert.equal(bak.accounts[id].refreshToken, 'rt-backup-new')
    assert.equal(bak.accounts[id].token, readDoc().accounts[id].token)

    await reset({ [id]: cred('rt-gone') })
    const goneRefresher = makeRefresher(async () => {
      await writeDoc(docWith({}))
      return nextCredential('rt-gone-new')
    })
    const gone = await goneRefresher.refreshAccount(id)
    assert.equal(gone.status, 'gone-after-refresh')
    assert.equal(fs.existsSync(path.join(tmp, '.codearts-recovery.' + id + '.json')), false)

    await reset({ [id]: cred('rt-superseded') })
    const supersededRefresher = makeRefresher(async () => {
      await writeDoc(docWith({ [id]: cred('rt-third-generation', { expiration: future(7200000) }) }))
      return nextCredential('rt-second-generation')
    })
    const superseded = await supersededRefresher.refreshAccount(id)
    assert.equal(superseded.status, 'superseded-after-refresh')
    assert.equal(readDoc().accounts[id].refreshToken, 'rt-third-generation')
    assert.equal(fs.existsSync(path.join(tmp, '.codearts-recovery.' + id + '.json')), false)
  })

  await test('锁事务超时后只保留 recovery，不覆盖主文档；下轮重放采纳新链', async () => {
    await reset({ [id]: cred('rt-tx-deadline') })
    const slow = makeRefresher(async () => {
      await new Promise((resolve) => setTimeout(resolve, 140))
      return nextCredential('rt-tx-new')
    })
    await assert.rejects(
      slow.refreshAccount(id, { txDeadlineMs: 40 }),
      (error) => error.code === 'TX_DEADLINE',
    )
    assert.equal(readDoc().accounts[id].refreshToken, 'rt-tx-deadline')
    const recoveryPath = path.join(tmp, '.codearts-recovery.' + id + '.json')
    assert.equal(fs.existsSync(recoveryPath), true)

    const next = makeRefresher(async () => { throw new Error('must not POST after recovery') })
    const replayed = await next.refreshAccount(id)
    assert.equal(replayed.status, 'fresh')
    assert.equal(readDoc().accounts[id].refreshToken, 'rt-tx-new')
    assert.equal(fs.existsSync(recoveryPath), false)
  })

  await test('dailyExpiringOfRow 仅识别当天 100 签到积分与当天到期套餐', () => {
    const dayEndMs = Date.UTC(2026, 11, 11, 16, 0, 0)
    const future2027 = Date.UTC(2027, 0, 3, 15, 59, 59)
    const future5d = dayEndMs + 5 * 86400_000
    assert.equal(
      dailyExpiringOfRow({
        endTimeMs: future2027,
        expiring: 100,
        bonus: { size: 100, remain: 100, expiring: 100 },
        checkin: { claimedToday: true, amount: 100 },
      }, dayEndMs),
      100,
    )
    assert.equal(
      dailyExpiringOfRow({
        endTimeMs: future2027,
        expiring: 100,
        bonus: { size: 100, remain: 37.5, expiring: 100 },
        checkin: { claimedToday: true, amount: 100 },
      }, dayEndMs),
      37.5,
    )
    assert.equal(
      dailyExpiringOfRow({
        endTimeMs: future2027,
        expiring: 100,
        bonus: { size: 100, remain: 0, expiring: 100 },
        checkin: { claimedToday: true, amount: 100 },
      }, dayEndMs),
      0,
    )
    assert.equal(
      dailyExpiringOfRow({
        endTimeMs: future5d,
        expiring: 4774.54,
        bonus: { size: 0, remain: 0, expiring: 0 },
      }, dayEndMs),
      0,
    )
    assert.equal(
      dailyExpiringOfRow({
        endTimeMs: dayEndMs,
        expiring: 200,
      }, dayEndMs),
      200,
    )
  })

  await test('设置页的当天到期与积分池同一时间点，烧完或没有当天桶时不显示', () => {
    const at = '2026-12-11T16:00:00.000Z'
    const row = (remain) => ({ endTimeMs: Date.UTC(2027, 0, 3, 15, 59, 59), expiring: 100,
      bonus: { size: 100, remain, expiring: 100 }, checkin: { claimedToday: true, amount: 100 } })
    assert.deepEqual(todayExpiryOfRow(row(37.456), at), { todayExpiring: 37.46, todayExpiringAt: at })
    assert.deepEqual(todayExpiryOfRow(row(0), at), {})
    assert.deepEqual(todayExpiryOfRow(row(100), undefined), {})
    assert.deepEqual(todayExpiryOfRow(undefined, at), {})
  })

  await test('缓存的失败、过时或已经到期的账号不能贡献当日桶', () => {
    const now = Date.UTC(2030, 0, 1, 12)
    const end = Date.UTC(2030, 0, 1, 16)
    const row = { endTimeMs: end, expiring: 100 }
    for (const flags of [{ error: 'offline' }, { stale: true }, { endTimeMs: now }]) {
      assert.equal(dailyExpiringOfRow({ ...row, ...flags }, end, now), 0)
    }
    assert.equal(dailyExpiringOfRow(row, end, now), 100)
  })

  console.log('[codearts-refresh] ALL ' + passed + ' GROUPS PASSED (' + ROOT + ')')
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {}
}
