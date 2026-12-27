/**
 * 每轮一个一次性沙箱根：环境变量从零构造，路径只能落在本轮根内。
 * 任何写盘 / 读盘 helper 先做词法越界检查，再碰文件系统。
 */
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

const SYSTEM_ENV = [
  "SystemRoot",
  "WINDIR",
  "ComSpec",
  "PATHEXT",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "PROCESSOR_IDENTIFIER",
  "OS",
];

function escapeError(message) {
  return Object.assign(new Error(message), { code: "ERR_SANDBOX_ESCAPE" });
}

function endpointError(message) {
  return Object.assign(new Error(message), { code: "ERR_SANDBOX_ENDPOINT" });
}

export function createSandbox(runSpec = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "camel-accept-")));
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
    DSH_POOL_SHIM_PORT: "0",
    DSH_NO_AUTOSYNC: "1",
    DSH_ACCEPTANCE_RUN: String(runSpec.id ?? "run"),
  };
  for (const key of SYSTEM_ENV) if (process.env[key]) env[key] = process.env[key];

  const allowedOrigins = new Set();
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
      if (rel === ".." || rel.startsWith(".." + requireSeparator()) || isAbsolute(rel)) {
        throw escapeError("路径越界：" + candidate + " 不在 " + root + " 内");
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
    allowEndpoint(url) {
      const parsed = new URL(String(url));
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw endpointError("只允许 http(s) 回环地址：" + url);
      const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (!["127.0.0.1", "::1", "localhost"].includes(host)) throw endpointError("只允许回环地址，拒绝 " + url);
      allowedOrigins.add(parsed.origin);
      return parsed.origin;
    },
    assertEndpoint(url) {
      const parsed = new URL(String(url));
      if (!allowedOrigins.has(parsed.origin)) throw endpointError("未登记地址被拒绝：" + url);
      return parsed.origin;
    },
    async fetch(url, init) {
      box.assertEndpoint(url);
      return globalThis.fetch(url, init);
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
        rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      } catch (error) {
        errors.push(error);
      }
    },
  };
  return box;
}

function requireSeparator() {
  return process.platform === "win32" ? "\\" : "/";
}
