/**
 * 每轮一个一次性沙箱根：环境变量从零构造，路径只能落在本轮根内。
 * 任何写盘 / 读盘 helper 先做词法越界检查，再碰文件系统。
 */
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const SYSTEM_ENV = [
  "SystemRoot",
  "WINDIR",
];

function escapeError(message) {
  return Object.assign(new Error(message), { code: "ERR_SANDBOX_ESCAPE" });
}

function endpointError(message) {
  return Object.assign(new Error(message), { code: "ERR_SANDBOX_ENDPOINT" });
}

export function createSandbox(runSpec = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "camel-accept-")));
  // 只有创建者能清理。即使 worker 崩溃，父进程也保有本轮目录身份。
  const identity = lstatSync(root);
  const dirs = {
    home: join(root, "home"),
    dshHome: join(root, "dsh-home"),
    temp: join(root, "temp"),
    cwd: join(root, "cwd"),
    out: join(root, "out"),
    appDataRoaming: join(root, "home", "AppData", "Roaming"),
    appDataLocal: join(root, "home", "AppData", "Local"),
    xdgConfig: join(root, "home", ".config"),
  };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });

  const env = {
    HOME: dirs.home,
    USERPROFILE: dirs.home,
    APPDATA: dirs.appDataRoaming,
    LOCALAPPDATA: dirs.appDataLocal,
    XDG_CONFIG_HOME: dirs.xdgConfig,
    TEMP: dirs.temp,
    TMP: dirs.temp,
    TMPDIR: dirs.temp,
    DSH_HOME: dirs.dshHome,
    DSH_POOL_EXPIRY_REGISTRY: join(dirs.dshHome, "expiry-registry.json"),
    DSH_POOL_SHIM_PORT: "0",
    DSH_NO_AUTOSYNC: "1",
    DSH_ACCEPTANCE_RUN: String(runSpec.id ?? "run"),
  };
  for (const key of SYSTEM_ENV) if (process.env[key]) env[key] = process.env[key];

  const allowedOrigins = new Map();
  const effects = [];
  const errors = [];
  let disposed = false;

  const box = {
    id: runSpec.id ?? "run",
    root,
    dirs,
    env,
    errors,
    get disposed() {
      return disposed;
    },
    path(...segments) {
      const candidate = resolve(root, ...segments.map(String));
      const rel = relative(root, candidate);
      let current = root;
      if (process.platform !== "win32" && segments.some((part) => /^[a-z]:[\\/]/i.test(String(part)))) {
        throw escapeError("跨盘路径");
      }
      if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) throw escapeError("路径越界");
      for (const part of rel.split(sep)) {
        current = join(current, part);
        const stat = lstatSync(current, { throwIfNoEntry: false });
        if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink > 1)) throw escapeError("链接越界");
      }
      return candidate;
    },
    readJson(...segments) {
      return JSON.parse(readFileSync(box.path(...segments), "utf8"));
    },
    writeJson(value, ...segments) {
      const file = box.path(...segments);
      writeFileSync(file, JSON.stringify(value, null, 2));
      return file;
    },
    effect(fn) {
      effects.push(fn);
      return fn;
    },
    allowEndpoint(url, server) {
      const parsed = new URL(String(url));
      const address = server?.address?.();
      if (!server?.listening || address?.address !== "127.0.0.1" ||
          parsed.origin !== "http://127.0.0.1:" + address.port || parsed.username || parsed.password) {
        throw endpointError("未提供本轮回环服务");
      }
      allowedOrigins.set(parsed.origin, server);
      server.once("close", () => allowedOrigins.delete(parsed.origin));
      return parsed.origin;
    },
    assertEndpoint(url) {
      const parsed = new URL(String(url));
      const server = allowedOrigins.get(parsed.origin);
      if (!server?.listening || parsed.username || parsed.password || server.address()?.port !== Number(parsed.port)) {
        throw endpointError("未登记地址");
      }
      return parsed.origin;
    },
    async fetch(url, init) {
      box.assertEndpoint(url);
      if (init?.dispatcher) throw endpointError("拒绝外部调度器");
      return globalThis.fetch(url, { ...init, redirect: "error" });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const fn of effects.reverse()) {
        try {
          fn();
        } catch (error) {
          errors.push(error);
        }
      }
      try {
        const current = lstatSync(root);
        if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino ||
            realpathSync(root) !== root) throw escapeError("临时根已被替换");
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) {
        errors.push(error);
      }
    },
  };
  return box;
}
