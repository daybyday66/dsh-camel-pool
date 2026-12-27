// 只观察沙箱中的文件操作。同步、callback、Promise 三条入口分别包一次，完成时计成功与字节。
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";

let active = false;
export function observeIO(root) {
  if (active) throw new Error("duplicate observer");
  active = true;
  const undo = [];
  const counts = { registryReads: 0, authScans: 0, reads: 0, bytes: 0, stats: 0, writes: 0, failures: 0, pending: 0 };
  for (const api of [fs, fs.promises]) {
    for (const op of ["readFile", "readdir", "stat", "lstat", "writeFile", "appendFile"]) {
      for (const suffix of api === fs ? ["Sync", ""] : [""]) {
        const key = op + suffix;
        const original = api[key];
        api[key] = function (file, ...args) {
          const path = file instanceof URL ? fileURLToPath(file) : Buffer.isBuffer(file) ? String(file) : file;
          const rel = typeof path === "string" ? relative(root, path) : "..";
          if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return original.call(this, file, ...args);
          counts.pending++;
          function finish(error, value) {
            counts.pending--;
            if (error) counts.failures++;
            else if (op === "readFile") {
              counts.reads++;
              counts.bytes += Buffer.byteLength(value);
              if (rel === "connect-channels.json") counts.registryReads++;
            } else if (op === "readdir") {
              if (rel === "connect-auth") counts.authScans++;
            } else if (op.endsWith("stat")) counts.stats++;
            else counts.writes++;
            return value;
          }
          try {
            if (suffix) return finish(null, original.call(this, file, ...args));
            if (api === fs.promises) return original.call(this, file, ...args).then(
              value => finish(null, value), error => { finish(error); throw error; });
            const callback = args.pop();
            return original.call(this, file, ...args, function (error, value) {
              finish(error, value);
              return callback.call(this, error, value);
            });
          } catch (error) { finish(error); throw error; }
        };
        undo.push(() => { api[key] = original; });
      }
    }
  }
  syncBuiltinESMExports();
  return {
    snapshot: () => ({ ...counts }),
    dispose() {
      if (!undo.length) return;
      for (const restore of undo.splice(0).reverse()) restore();
      syncBuiltinESMExports();
      active = false;
    },
  };
}
