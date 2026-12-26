import { dshHomeDir } from "../shared/dsh-home.js";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
} from "node:fs";
import { dirname, join } from "node:path";

// 跨轮转读尾部。两份文件共享字节预算，当前日志为空或在改名间隙也能从 .1 恢复。
// 从偏移前一字节开始读，避免恰好落在行首时丢掉第一条完整事件。
export function* recentLogLines(budget) {
  let path;
  try { path = logPath(); } catch { return; }
  for (const file of [path, path + ".1"]) {
    if (budget <= 0) break;
    let fd;
    let text;
    try {
      const size = statSync(file).size;
      if (!size) continue;
      const offset = Math.max(0, size - budget - 1);
      const buf = Buffer.allocUnsafe(size - offset);
      fd = openSync(file, "r");
      const n = readSync(fd, buf, 0, buf.length, offset);
      budget -= n;
      const start = offset ? buf.subarray(0, n).indexOf(10) + 1 : 0;
      if (offset && (!start || start > n)) continue;
      text = buf.toString("utf8", start, n);
    } catch {
      continue;
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch {} }
    }
    yield* text.split("\n");
  }
}

// ── 路由日志 ─────────────────────────────────────────────────────────────

function logPath() {
  // ux-v58：与账本 / 登记表同一处解析（lib/shared/dsh-home.js）。日志写错目录时
  // 「路径日志一片空白、面板像没转发」是以前最难查的一类故障。
  return join(dshHomeDir(), ".pool-route.log");
}

/**
 * 追加一行 JSON 事件。凭证零输出：token 只记长度，永不记内容。
 *
 * 这条在每次 attempt/served/route-fail 上都会跑，是池里最热的路径：
 *  - 目录只在首次写入时创建一次，之后不再 mkdirSync；
 *  - 体积检查每 100 行才做一次（不是每次都 statSync）；
 *  - 超限时改名轮转保留一份 .1 备份，不再 truncateSync(0) 把历史一刀清零，
 *    也不会在别的进程正在 append 时把文件截成半行。
 */
let eventObserver = null;
/**
 * 注入实时路由事件观察者（由 lib/shared/usage.js 注册），避免 state 层反向依赖 shared/usage.js。
 * 返回恢复先前观察者的注销函数。
 */
export function setPoolEventObserver(observer) {
  const prev = eventObserver;
  const next = typeof observer === "function" ? observer : null;
  eventObserver = next;
  return () => {
    if (eventObserver === next) eventObserver = prev;
  };
}

let logDirReadyFor = "";
let logLinesSinceStat = 0;
export function logPoolEvent(event) {
  const line = { at: new Date().toISOString(), ...event };
  /* 用量账本唯一实时入口：先记账并推进补导入游标，再落路径日志，避免重启重复计数。 */
  if (eventObserver !== null) {
    try { eventObserver(line); } catch { /* 观察者异常不能影响路由日志 */ }
  }
  try {
    const file = logPath();
    const dir = dirname(file);
    if (logDirReadyFor !== dir) {
      mkdirSync(dir, { recursive: true });
      logDirReadyFor = dir;
    }
    if (logLinesSinceStat++ % 100 === 0) {
      try {
        if (statSync(file).size > 8 * 1024 * 1024) {
          const backup = file + ".1";
          try { rmSync(backup, { force: true }); } catch { /* 旧备份清不掉就算了 */ }
          try {
            renameSync(file, backup);
          } catch {
            try {
              copyFileSync(file, backup);
              truncateSync(file, 0);
            } catch {}
          }
        }
      } catch {
        /* 文件还不存在 —— 下一行 append 会创建 */
      }
    }
    appendFileSync(file, JSON.stringify(line) + "\n", "utf8");
  } catch {
    /* 日志写不了不能影响请求 */
  }
}

export function poolLogPath() {
  return logPath();
}
