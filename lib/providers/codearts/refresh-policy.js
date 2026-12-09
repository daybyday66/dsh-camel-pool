// CodeArts 续期错误分类与时间工具。零密钥、零日志副作用。
const CONNECT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'])
const TIMEOUT_CODES = new Set(['ABORT_ERR', 'ETIMEDOUT', 'TimeoutError', 'AbortError', 'UND_ERR_CONNECT_TIMEOUT'])
const REUSED_TEXT = /STS5\.1806|the refresh token has been used|refresh token has already been used|has already been used/iu
const HARD_TEXT = /invalid_grant|invalid_token|invalid_request|InvalidDPoPHeader|use_dpop_nonce|refresh token failed:\s*(400|401|403)/iu
const NETWORK_TEXT = /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|socket hang up|timed? ?out|aborted|fetch failed|getaddrinfo|TLS|CERT_HAS_EXPIRED|UNABLE_TO_VERIFY_LEAF_SIGNATURE/iu

// IAM 401 触发的按需强刷只能绕过明确的建连失败退避；unknown_after_send、
// reused、hard 和 other 的共享退避必须保留，避免并发请求重发已消费的一次性 RT。
export function forcedRefreshBackoffOptions(force) {
  return force === true ? { ignoreConnectBackoff: true } : {}
}

export function storedAtMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
    const numeric = Number(value)
    if (Number.isFinite(numeric) && numeric > 0) return numeric
  }
  return 0
}

export function expirationMs(cred) {
  if (!cred || typeof cred.expiration !== 'string') return NaN
  return Date.parse(cred.expiration)
}

function collectCodes(error, output = new Set(), depth = 0) {
  if (!error || typeof error !== 'object' || depth > 5) return output
  if (typeof error.code === 'string') output.add(error.code)
  if (typeof error.name === 'string') output.add(error.name)
  if (error.cause) collectCodes(error.cause, output, depth + 1)
  return output
}

export function refreshErrorText(error) {
  if (error instanceof Error) return error.message
  return String(error == null ? '' : error)
}

/** connect_fail=请求确定未送达，可安全短重试；unknown_*=RT 可能已消费，禁止立即重发。 */
export function classifyRefreshError(error) {
  const text = refreshErrorText(error)
  const codes = collectCodes(error)
  if (REUSED_TEXT.test(text)) return 'reused'
  if (HARD_TEXT.test(text)) return 'hard'
  for (const code of codes) if (TIMEOUT_CODES.has(code)) return 'unknown_timeout'
  if (/ETIMEDOUT|timed? ?out|aborted|timeout/iu.test(text)) return 'unknown_timeout'
  if (codes.has('ECONNRESET') || /ECONNRESET|socket hang up/iu.test(text)) return 'unknown_after_send'
  for (const code of codes) if (CONNECT_CODES.has(code)) return 'connect_fail'
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|getaddrinfo/iu.test(text)) return 'connect_fail'
  if (NETWORK_TEXT.test(text)) return 'network_other'
  return 'other'
}

export function isNetworkFailure(error) {
  const kind = classifyRefreshError(error)
  return kind === 'connect_fail' || kind === 'unknown_timeout' || kind === 'unknown_after_send' || kind === 'network_other'
}

export function classifyUiError(error) {
  const text = refreshErrorText(error)
  if (/invalid_grant|invalid_token|STS5\.1806|security token has expired|APIG\.0602|iam.{0,30}(invalid|expired|unauthorized)|invalid_iam_token/iu.test(text)) return 'auth'
  if (isNetworkFailure(error) || /ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|socket hang up|fetch failed/iu.test(text)) return 'network'
  return 'upstream'
}

export function hasNewSts(previousToken, cred) {
  return !!cred && typeof cred.token === 'string' && cred.token !== '' && cred.token !== previousToken;
}

export function canonicalStsToken(cred) {
  if (!cred || typeof cred !== 'object') return ''
  if (typeof cred.token === 'string' && cred.token !== '') return cred.token
  return typeof cred.securityToken === 'string' ? cred.securityToken : ''
}

/** 临时 AK/SK、x-auth-token 与 X-Security-Token 必须来自同一代 STS。 */
export function stsNeedsNormalization(cred) {
  if (!cred || typeof cred !== 'object') return false
  const token = typeof cred.token === 'string' ? cred.token : ''
  const securityToken = typeof cred.securityToken === 'string' ? cred.securityToken : ''
  if (!token && !securityToken) return false
  return token !== securityToken
}

export function normalizeStsCredential(cred) {
  const token = canonicalStsToken(cred)
  if (!token || (cred.token === token && cred.securityToken === token)) return cred
  return { ...cred, token, securityToken: token }
}

export function credentialMaterial(cred) {
  if (!cred) return undefined
  const token = canonicalStsToken(cred)
  return {
    token,
    accessKeyId: cred.accessKeyId,
    secretAccessKey: cred.secretAccessKey,
    securityToken: token,
  }
}
