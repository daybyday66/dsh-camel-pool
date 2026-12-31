/**
 * Offline stub helper for DSH host packages (@deepseek-ai/*, @earendil-works/pi-ai)
 * used by standalone `scripts/check-*.mjs` tests when host runtime packages are absent.
 */
import { registerHooks } from "node:module";

const STUBS = {
  "@deepseek-ai/dsh-atomic-write":
    "export async function withFileLock(path, fn){return fn();}export {writeFile as writeFileAtomic} from 'node:fs/promises';",
  "@deepseek-ai/dsh-home-paths":
    "export function getDshHomeDir(){return process.env.DSH_HOME||process.cwd();}export function resolveDshHome(){return process.env.DSH_HOME||process.cwd();}",
  "@deepseek-ai/schemastery":
    // 模拟可写字段元数据。旧的万能函数把 .dict 也变成函数，脱离宿主时白名单测试永远得到空键集。
    `function field(type, arg) {
       const target = { type, meta: {}, ...(type === "object" ? { dict: arg } : type === "array" ? { inner: arg } : {}) };
       const proxy = new Proxy(target, { get(obj, key) {
         if (key in obj) return obj[key];
         if (key === "then" || key === "dict") return undefined;
         return value => { obj.meta[key] = value ?? true; return proxy; };
       } });
       return proxy;
     }
     export default new Proxy(function(){}, { get: (_, type) => arg => field(type, arg) });`,
  "@earendil-works/pi-ai":
    "export function createProvider(cfg){return {id:cfg?.id,name:cfg?.name,models:cfg?.models||[]};}",
  "@earendil-works/pi-ai/api/openai-completions.lazy":
    "export function openAICompletionsApi(){return {};}",
  "@deepseek-ai/dsh-llm-pi-ai":
    "export class PiAiAdapter{constructor(o){this.options=o;}async listModels(){return [];}}",
  "@deepseek-ai/dsh-llm":
    "export function resolveRetryPolicy(v){return v||{};}",
};

let installed = false;

export function installHostDepsStub({ force = false } = {}) {
  if (installed) return;
  installed = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (Object.hasOwn(STUBS, specifier)) {
        if (!force) {
          try { return nextResolve(specifier, context); } catch { /* 本机没有宿主包 */ }
        }
        return {
          url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`,
          shortCircuit: true,
        };
      }
      return nextResolve(specifier, context);
    },
  });
}
