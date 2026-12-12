// CodeArts 账号文档跨进程锁。与 muse-connect keeper/lock.mjs 的 .keeper-lock 协议兼容：
// 同步独占创建、pid 探活、租约、唯一 owner/lockId、释放验权。
// 插件与 keeper 都必须在「读盘 → 判断 RT → 上游 POST → 写回」整段持有它。
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const KEEPER_LOCK_LEASE_MS = 120_000
const DEFAULT_WAIT_MS = 35_000
const DEFAULT_TX_DEADLINE_MS = 60_000
let ownerSeq = 0
let atomicSeq = 0
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error && error.code === 'EPERM' }
}

function readLock(lockPath) {
  try { return JSON.parse(fs.readFileSync(lockPath, 'utf8')) } catch { return null }
}

function staleReason(lock) {
  if (!lock || typeof lock.pid !== 'number' || !lock.lockId || !lock.owner) return 'corrupt-fields'
  if (!pidAlive(lock.pid)) return 'dead-pid'
  if (Date.now() > (Number(lock.expiresAt) || 0)) return 'expired'
  return null
}

function lockMtimeAge(lockPath) {
  try { return Date.now() - fs.statSync(lockPath).mtimeMs } catch { return Infinity }
}

export async function atomicWriteText(filePath, data) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, '.' + path.basename(filePath) + '.tmp.' + process.pid + '.' + Date.now() + '.' + (++atomicSeq))
  try {
    const handle = await fs.promises.open(tmp, 'w', 0o600)
    try {
      await handle.writeFile(data, 'utf8')
      await handle.sync()
    } finally { await handle.close() }
    try { await fs.promises.chmod(tmp, 0o600) } catch {}
    let lastError = null
    for (let i = 0; i < 5; i++) {
      try { await fs.promises.rename(tmp, filePath); return }
      catch (error) {
        if (error.code !== 'EPERM' && error.code !== 'EBUSY') throw error
        lastError = error
        await sleep(20 + Math.random() * 30)
      }
    }
    throw lastError
  } finally {
    try { fs.unlinkSync(tmp) } catch {}
  }
}

/**
 * 争抢同一把 keeper 锁。waitMs 内拿不到返回 null；fn 的超时只发 abort 信号，
 * 不提前释放锁，避免旧事务在租约易主后继续无锁写盘。
 */
export async function withAccountFileLock(lockPath, fn, options = {}) {
  const waitMs = Number.isFinite(options.waitMs) ? options.waitMs : DEFAULT_WAIT_MS
  const txDeadlineMs = Number.isFinite(options.txDeadlineMs) ? options.txDeadlineMs : DEFAULT_TX_DEADLINE_MS
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const startedAt = Date.now()
  const mine = {
    pid: process.pid,
    owner: process.pid + ':' + process.hrtime.bigint() + ':' + (++ownerSeq),
    lockId: randomUUID(),
    createdAt: startedAt,
    expiresAt: startedAt + KEEPER_LOCK_LEASE_MS,
  }

  function tryCreate() {
    const acquiredAt = Date.now()
    mine.createdAt = acquiredAt
    mine.expiresAt = acquiredAt + KEEPER_LOCK_LEASE_MS
    const payload = JSON.stringify(mine)
    let handle = null
    try { handle = fs.openSync(lockPath, 'wx') }
    catch (error) { return error.code === 'EEXIST' ? false : 'ERR:' + (error.code || 'OPEN') }
    try { fs.writeSync(handle, payload) }
    catch (error) {
      try { fs.closeSync(handle) } catch {}
      try { fs.unlinkSync(lockPath) } catch {}
      return 'ERR:' + (error.code || 'WRITE')
    }
    try { fs.closeSync(handle) } catch {}
    return true
  }

  function evictStale(expectedLockId) {
    const stalePath = lockPath + '.stale.' + process.pid + '.' + Date.now() + '.' + (++ownerSeq)
    try {
      fs.renameSync(lockPath, stalePath)
    } catch {
      return false
    }
    if (expectedLockId !== undefined) {
      const moved = readLock(stalePath)
      if (moved && moved.lockId && moved.lockId !== expectedLockId) {
        try { fs.renameSync(stalePath, lockPath) } catch {}
        return false
      }
    }
    try { fs.unlinkSync(stalePath) } catch {}
    return true
  }

  let acquired = false
  while (Date.now() - startedAt <= waitMs) {
    const result = tryCreate()
    if (result === true) { acquired = true; break }
    if (typeof result === 'string' && result.startsWith('ERR:')) {
      await sleep(20 + Math.random() * 30)
      continue
    }
    const current = readLock(lockPath)
    if (current === null) {
      if (lockMtimeAge(lockPath) < 2000) { await sleep(15 + Math.random() * 30); continue }
      if (!evictStale(undefined)) await sleep(100)
      continue
    }
    if (staleReason(current) === null) { await sleep(20 + Math.random() * 35); continue }
    if (!evictStale(current.lockId)) await sleep(100)
  }
  if (!acquired) {
    const verify = readLock(lockPath)
    if (!verify || verify.lockId !== mine.lockId || verify.owner !== mine.owner) return null
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; try { controller.abort() } catch {} }, txDeadlineMs)
  if (typeof timer.unref === 'function') timer.unref()
  let result, error
  const pending = Promise.resolve().then(() => fn(controller.signal)).then(
    (value) => { result = value },
    (reason) => { error = reason },
  )
  try { await pending } finally { clearTimeout(timer) }

  try {
    const current = readLock(lockPath)
    const leaseSafe = Date.now() < mine.expiresAt - 2000
    if (current && current.lockId === mine.lockId && current.owner === mine.owner && leaseSafe) fs.unlinkSync(lockPath)
  } catch {}

  if (timedOut && !error) {
    const timeoutError = new Error('codearts account lock tx deadline ' + txDeadlineMs + 'ms exceeded')
    timeoutError.code = 'TX_DEADLINE'
    throw timeoutError
  }
  if (error) throw error
  return result
}
