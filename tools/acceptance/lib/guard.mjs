// 仅用于一次性 worker。Node permission 负责文件和子进程边界，这里限制被测 JS 的网络出口。
// 在 stub 和插件导入前安装。回环服务须显式登记，绑定并不等于获准访问。
import child from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { Server, Socket } from "node:net";

const loopback = "127.0.0.1";

export function installGuard(counters) {
  const undo = [];
  const allowed = new Map();
  const servers = new Set();
  let occupied;
  let collisions = 0;
  let denied = 0;
  let connected = 0;

  function patch(object, key, fn) {
    const original = object[key];
    if (typeof original !== "function") return;
    object[key] = fn(original);
    undo.push(() => { object[key] = original; });
  }

  function reject() {
    denied++;
    counters.failures++;
    throw Object.assign(new Error("出口未登记"), { code: "ERR_SANDBOX_ENDPOINT" });
  }

  function authorize(host, port) {
    const server = allowed.get(Number(port));
    if (host !== loopback || !server?.listening || server.address()?.port !== Number(port)) reject();
  }

  patch(Server.prototype, "listen", (listen) => function (...args) {
    const [first, second] = args;
    const opts = typeof first === "object" ? first : { port: first, host: second };
    if (opts?.host !== loopback || (opts.port !== 0 && (!occupied?.listening || opts.port !== occupied.address().port)) || opts.path || opts.handle || opts.fd != null) reject();
    if (opts.port) this.once("error", error => { if (error.code === "EADDRINUSE") collisions++; });
    servers.add(this);
    this.once("close", () => servers.delete(this));
    return listen.apply(this, args);
  });

  patch(Socket.prototype, "connect", (connect) => function (...args) {
    const [first, second] = Array.isArray(args[0]) ? args[0] : args;
    const opts = typeof first === "object" ? first : { port: first, host: second };
    if (!opts || opts.path || opts.lookup || opts.socketPath) reject();
    authorize(opts.host, opts.port);
    connected++;
    return connect.apply(this, args);
  });

  patch(globalThis, "fetch", (fetch) => async (input, init) => {
    const url = new URL(input?.url ?? input);
    if (url.protocol !== "http:" || url.username || url.password || init?.dispatcher) reject();
    authorize(url.hostname, url.port);
    const response = await fetch(input, { ...init, redirect: "manual" });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      reject();
    }
    return response;
  });

  for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const key of Object.getOwnPropertyNames(api)) {
      if (!/^(lookup|resolve|reverse)/.test(key)) continue;
      patch(api, key, (fn) => function (name, ...args) {
        // net.listen 对数字 IP 也会调用 lookup，数字字面量不会触发 DNS。
        if (key === "lookup" && name === loopback) return fn.call(this, name, ...args);
        return reject();
      });
    }
  }
  for (const key of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
    patch(child, key, () => reject);
  }
  patch(child.ChildProcess.prototype, "spawn", () => reject);
  // 权限模型负责实际拦截。额外记录被调用方 catch 掉的常用文件访问，禁止借链接改写指向。
  for (const api of [fs, fs.promises]) {
    for (const name of ["symlink", "link", "symlinkSync", "linkSync"]) patch(api, name, () => reject);
    if (!process.permission) continue;
    for (const name of ["readFile", "readFileSync", "writeFile", "writeFileSync", "appendFile", "appendFileSync"]) {
      const scope = name.startsWith("read") ? "fs.read" : "fs.write";
      patch(api, name, (fn) => function (path, ...args) {
        if (typeof path === "string" || path instanceof URL || Buffer.isBuffer(path)) {
          const absolute = resolve(path instanceof URL ? fileURLToPath(path) : String(path));
          if (!process.permission.has(scope, absolute)) reject();
        }
        return fn.call(this, path, ...args);
      });
    }
  }
  patch(dgram, "createSocket", () => reject);
  patch(dgram.Socket.prototype, "bind", () => reject);
  patch(dgram.Socket.prototype, "send", () => reject);
  syncBuiltinESMExports();

  return {
    get denied() { return denied; },
    get connected() { return connected; },
    reserve(server) {
      if (!servers.has(server) || !server.listening) reject();
      occupied = server;
    },
    get collisions() { return collisions; },
    // 只匹配本轮 guard 捕获的真实监听。挂载日志不能单独授权任意端口。
    shim(origin, allow) {
      const server = [...servers].find(s => s.listening && "http://" + loopback + ":" + s.address().port === origin);
      if (!server || server === occupied || allowed.has(server.address().port)) reject();
      if (allow) this.allow(server);
      return true;
    },
    allow(server) {
      const addr = server.address();
      if (!servers.has(server) || addr?.address !== loopback || !addr.port) reject();
      allowed.set(addr.port, server);
      server.once("close", () => allowed.delete(addr.port));
      return "http://" + loopback + ":" + addr.port;
    },
    async release(keepGuard) {
      // 插件应自行关停监听。清理漏出的服务也应把本轮判为失败。
      const leaked = [...servers].some((server) => server.listening);
      try {
        await Promise.all([...servers].map((server) => new Promise((resolve) => {
          server.once("close", resolve);
          if (server.listening) {
            server.closeAllConnections?.();
            server.close();
          }
        })));
      } finally {
        if (!keepGuard) {
          for (const restore of undo.reverse()) restore();
          syncBuiltinESMExports();
        }
      }
      if (leaked) throw new Error("监听未释放");
    },
  };
}
