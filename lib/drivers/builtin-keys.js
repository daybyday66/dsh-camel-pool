import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { dshHomeDir } from "../shared/dsh-home.js";

// Keep pool-only accounts out of the channel registry. In particular a custom
// route named "bailian" must never inherit a key intended for a different host.
export const builtinIds = ["bailian", "qiniu"];
function location(id) {
  if (!builtinIds.includes(id)) throw new Error("unknown-builtin");
  const dir = join(dshHomeDir(), "connect-auth", "builtin");
  return { dir, file: join(dir, id + ".key") };
}

export function hasLocalKey(id) {
  return existsSync(location(id).file);
}

export function readLocalKey(id) {
  try { return readFileSync(location(id).file, "utf8").trim(); }
  catch { return ""; }
}

export function saveLocalKey(id, secret, replace) {
  if (typeof secret !== "string" || !/^[!-~]{1,4096}$/u.test(secret.trim())) return "bad-key";
  const { dir, file } = location(id);
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(temp, secret.trim() + "\n", { flag: "wx", mode: 0o600 });
    if (replace === true) renameSync(temp, file);
    else linkSync(temp, file); // Atomic create, including between profiles.
    return undefined;
  } catch (error) {
    return error.code === "EEXIST" ? "key-exists" : "key-write-failed";
  } finally {
    try { unlinkSync(temp); } catch {}
  }
}
