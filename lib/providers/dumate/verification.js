import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { readJsonBody } from "../../shared/http.js";
import { listenForBrowser } from "../../shared/browser-loopback.js";

// 百度搭子个人版活动使用的公开网页组件。只在独立浏览器内执行，不给它宿主、登录态或文件路径。
const ACTIVITY = "500d9b9f70";
const SCRIPT = "https://banti-static.cdn.bcebos.com/o/static/banti_" + ACTIVITY + ".js";
const LIMIT_MS = 12_000;

function browserPath() {
  const paths = process.platform === "win32"
    ? [process.env["ProgramFiles(x86)"], process.env.ProgramFiles].filter(root => root && isAbsolute(root))
      .flatMap(root => [join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
        join(root, "Google", "Chrome", "Application", "chrome.exe")])
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return paths.find(path => existsSync(path));
}

// 此函数在浏览器运行。SDK 失败、超时或服务端要求进一步验证时交还控制权，不模拟用户操作。
function browserReport(sak) {
  const read = (invoke, ms) => new Promise(resolve => {
    const timer = setTimeout(() => resolve(""), ms);
    const done = value => { clearTimeout(timer); resolve(typeof value === "string" ? value : ""); };
    try { invoke(done); } catch { done(""); }
  });
  async function report() {
    const sdk = window.Banti.create({ sak, autoInit: false });
    await read(done => sdk.initSend(() => done("")), 2500);
    const [jt, z, oz] = await Promise.all([
      read(done => sdk.send({}, (error, data) => done(error ? "" : data?.htj?.jt)), 4200),
      read(done => sdk.hgzAs(done), 2200),
      read(done => sdk.getot(done), 2200),
    ]);
    return { jt, z, oz };
  }
  report().catch(() => ({})).then(fields => fetch(location.href, {
    method: "POST", credentials: "omit", headers: { "content-type": "application/json" },
    body: JSON.stringify(fields),
  }));
}

function checkedFields(doc, ua) {
  const valid = (value, max) => typeof value === "string" && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
  if (!valid(doc?.jt, 2048) || !doc.jt.trim() || !valid(ua, 1024) || !ua ||
      !valid(doc.z, 1024) || !valid(doc.oz, 1024)) return;
  return { app: "universe", js_env: "h5", jt: doc.jt, z: doc.z, oz: doc.oz, ua };
}

// 避免把宿主的 API Key、代理密码或插件配置带给浏览器子进程。
function browserEnv() {
  const allowed = /^(?:path|systemroot|windir|systemdrive|tmp|temp|tmpdir|localappdata|appdata|programfiles(?:\(x86\))?|programdata|userprofile|home|lang|lc_all|xdg_runtime_dir)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
}

export async function collectDumateVerification({ signal } = {}) {
  if (signal?.aborted || process.env.DSH_DUMATE_BROWSER_CHECKIN === "0") return;
  const exe = browserPath();
  if (!exe) return;
  return runIsolatedVerification((url, dir) => spawn(exe, [
    "--headless", "--dump-dom", "--user-data-dir=" + dir, "--no-first-run",
    "--no-default-browser-check", "--disable-extensions", "--disable-sync",
    "--disable-background-networking", url,
  ], { stdio: "ignore", windowsHide: true, env: browserEnv() }), signal);
}

// 用随机回环地址隔离第三方脚本。浏览器只访问一次空白页，结果仅在本次领取的内存中使用。
// 首个响应在回调后结束，让 --dump-dom 自行退出，绝不连接或关闭用户已有的浏览器。
export async function runIsolatedVerification(launchBrowser, signal) {
  if (signal?.aborted) return;
  const dir = await mkdtemp(join(tmpdir(), "camel-dumate-"));
  const path = "/" + randomBytes(24).toString("hex");
  const nonce = randomBytes(18).toString("base64");
  let origin, page, child, timer, received = false;
  const { promise, resolve } = Promise.withResolvers();
  let stopped = false;
  const stop = () => { stopped = true; resolve(undefined); };
  const server = createServer(async (req, res) => {
    const refuse = () => { res.writeHead(403); res.end(); };
    if (!origin || req.socket.remoteAddress !== "127.0.0.1" || "http://" + req.headers.host !== origin ||
        req.url !== path || received) return refuse();
    if (req.method === "GET" && !page && req.headers["sec-fetch-dest"] === "document") {
      page = res;
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
        "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; " +
          "script-src 'nonce-" + nonce + "' 'unsafe-eval' " + SCRIPT + "; worker-src blob:; " +
          "connect-src 'self' https://banti.baidu.com; style-src 'unsafe-inline'; img-src data:",
      });
      res.write('<!doctype html><html><meta charset="utf-8"><title>DuMate</title><body>' +
        '<script src="' + SCRIPT + '"></script><script nonce="' + nonce + '">(' +
        browserReport.toString() + ')("' + ACTIVITY + '")</script>');
      return;
    }
    const size = Number(req.headers["content-length"]);
    if (!page || req.method !== "POST" || req.headers.origin !== origin ||
        req.headers["content-type"] !== "application/json" || !Number.isInteger(size) || size < 2 || size > 8192) return refuse();
    received = true;
    try {
      const doc = await readJsonBody(req, res);
      if (!res.writableEnded && !res.destroyed) { res.writeHead(204); res.end(); }
      resolve(checkedFields(doc, req.headers["user-agent"]));
    } catch { stop(); }
  });
  server.maxConnections = 8;
  const exited = Promise.withResolvers();
  try {
    if (signal?.aborted) return;
    signal?.addEventListener("abort", stop, { once: true });
    timer = setTimeout(stop, LIMIT_MS);
    server.once("error", stop);
    try {
      origin = await listenForBrowser(server);
      if (stopped || signal?.aborted || !server.listening) return;
      child = launchBrowser(origin + path, dir);
      child.once("error", stop);
      child.once("close", () => { exited.resolve(); stop(); });
    } catch { stop(); }
    return await promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    page?.end("</body></html>");
    server.close();
    if (child) {
      const killTimer = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 900);
      const exitTimer = setTimeout(exited.resolve, 1500);
      await exited.promise;
      clearTimeout(killTimer);
      clearTimeout(exitTimer);
    }
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }).catch(() => {});
  }
}
