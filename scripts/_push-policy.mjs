// scripts/_push-policy.mjs —— 原生 git push 失败后能不能改走 GitHub API。
//
// 单独成文件是为了能直接测：gh-push.mjs 一被导入就会真的执行同步。

/**
 * 按 git 的输出判断失败原因（调用方须设 LC_ALL=C，文案才稳定）：
 *   rejected  远端拒绝（非快进、分支保护、远端钩子）—— 远端有本地没有的内容，必须停
 *   auth      凭据缺失、失效或没有权限，停
 *   network   连不上、代理或 TLS 失败、超时
 *   unknown   认不出，按最坏情况处理，停
 * 先判 rejected：它后面常跟着 "the remote end hung up" 之类像网络故障的附带文案。
 */
export function classifyPushFailure(output, timedOut = false) {
  const text = String(output ?? "");
  if (/\[(?:remote )?rejected\]|non-fast-forward|fetch first|failed to push some refs|hook declined|protected branch/iu.test(text)) return "rejected";
  if (/Authentication failed|could not read (?:Username|Password)|Permission (?:to \S+ )?denied|Invalid username or|terminal prompts disabled|(?:returned error|HTTP):? (?:401|403|404)\b|Repository not found/iu.test(text)) return "auth";
  if (timedOut) return "network";
  if (/Could not resolve (?:host|proxy)|Failed to connect|Couldn't connect|Connection (?:refused|timed out|was reset|reset|closed|aborted)|Recv failure|Send failure|Operation timed out|SSL_connect|SSL_ERROR|SSL connection|schannel:|gnutls_handshake|TLS connect|CONNECT tunnel failed|from proxy after CONNECT|Empty reply from server|early EOF|unexpected disconnect|remote end hung up|returned error: 5\d\d\b/iu.test(text)) return "network";
  return "unknown";
}

/**
 * 可以改走 API 的原因：只有网络问题，以及用 SKIP_GIT_PUSH=1 明确跳过原生推送。
 * 本机 git 没配凭据、平时靠令牌文件走 API 的，应当显式设这个开关，而不是靠失败后回退。
 */
export const API_FALLBACK = new Set(["network", "skipped"]);
