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
    "const p=new Proxy(function(){},{get(t,k){if(k in t)return t[k];return ()=>p;}});export default p;",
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
