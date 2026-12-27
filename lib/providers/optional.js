import { registerDriverLoader } from "../drivers/registry.js";
import { optionalProvider } from "../shared/host.js";

// Both composition roots await this same eager load. Keep failures local to one
// provider and leave the original loader available for explicit driver starts.
const providers = [
  ["codearts", () => import("./codearts/index.js"), "applyCodeartsRoutes"],
  ["doubao", () => import("./doubao/index.js"), "applyDoubaoRoutes"],
  ["dumate", () => import("./dumate/index.js"), "applyDumateRoutes"],
  ["xiaohuanxiong", () => import("./xiaohuanxiong/index.js"), "applyXiaohuanxiongRoutes"],
  ["lingxi", () => import("./lingxi/index.js"), "applyLingxiRoutes"],
];

export const optionalProviders = Promise.all(providers.map(async ([kind, load, web]) => {
  registerDriverLoader(kind, load);
  const provider = await optionalProvider(load);
  return { kind, provider, registerRoutes: provider[web], driver: provider[kind + "Driver"] };
}));
