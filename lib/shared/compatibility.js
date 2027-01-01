import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Report the loaded SDK version, never guess the desktop version from Node.
function sdkVersion() {
  try {
    let dir = dirname(fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-llm")));
    for (let depth = 0; depth < 5; depth++) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        if (pkg.name === "@deepseek-ai/dsh-llm" && typeof pkg.version === "string") return pkg.version;
      } catch {}
      dir = dirname(dir);
    }
  } catch {}
  return null;
}

export function compatibility(node, sdk) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/;
  const [, major, minor] = match.exec(node) ?? [];
  const version = sdk?.split("+")[0];
  const [, series, train, patch] = match.exec(version) ?? [];
  return {
    node, sdk,
    nodeOk: Number(major) >= 24 || (major === "22" && Number(minor) >= 19),
    sdkOk: !version ? null : ["0.4.0-rc.1", "0.4.0-rc.2"].includes(version) || (series === "0" &&
      ((train === "1" && Number(patch) >= 7) || train === "2" || train === "3")),
  };
}

let runtime;
export function runtimeCompatibility() {
  return runtime ??= compatibility(process.versions.node, sdkVersion());
}
