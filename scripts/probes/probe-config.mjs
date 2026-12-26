/** 仅用于手动运行的历史诊断，不随插件打包。 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { legacyGemini, repoRoot, skip } from "../_paths.mjs";
import { dshHomeDir } from "../../lib/shared/dsh-home.js";

export function prepareProbe({ legacy, key, oauth, proxy, controller, refresh, nodes }) {
  const root = repoRoot(process.argv[2]);
  const env = process.env;
  if (legacy) legacyGemini(root, legacy);
  const required = name => env[name]?.trim() || skip("probe", "请显式设置 " + name);
  const file = join(dshHomeDir(), key ? "gemini-api-key" : "gemini-oauth.json");
  if (key || oauth) {
    try {
      if (!existsSync(file)) skip("probe", "未配置所需的 Gemini 凭据");
      const raw = readFileSync(file, "utf8").trim();
      if (!raw || (oauth && !JSON.parse(raw)?.access_token)) skip("probe", "Gemini 凭据为空");
    } catch { skip("probe", "无法读取 Gemini 凭据，请检查文件格式和权限"); }
  }
  let proxyUrl;
  if (proxy) {
    try { createRequire(join(root, "package.json")).resolve("undici"); }
    catch { skip("probe", "此诊断工具需要可选依赖 undici"); }
    proxyUrl = env.DSH_PROBE_PROXY || env.HTTPS_PROXY || env.HTTP_PROXY;
    if (!proxyUrl) skip("probe", "此代理诊断需要 DSH_PROBE_PROXY 或 HTTP(S)_PROXY");
  }
  const settings = { root, file, proxyUrl };
  if (controller) {
    settings.controlUrl = required("DSH_PROBE_CONTROLLER").replace(/\/+$/, "");
    settings.group = required("DSH_PROBE_GROUP");
    settings.nodes = required("DSH_PROBE_NODES").split(",").map(s => s.trim()).filter(Boolean);
    if (settings.nodes.length < nodes) skip("probe", "请至少配置 " + nodes + " 个节点");
  }
  if (refresh) {
    settings.clientId = required("GEMINI_CLIENT_ID");
    settings.clientSecret = required("GEMINI_CLIENT_SECRET");
  }
  return settings;
}
