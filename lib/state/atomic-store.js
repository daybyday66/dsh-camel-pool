import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

/** Replace one file on the same volume. Never truncate the live copy. */
export function atomicWrite(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, text, { encoding: "utf8", flag: "wx", mode: 0o600, flush: true });
    renameSync(tmp, file);
  } catch (error) {
    if (error.code !== "EEXIST") {
      try { unlinkSync(tmp); } catch { /* creation may have failed */ }
    }
    throw error;
  }
}

export function writeJsonAtomic(file, value) {
  atomicWrite(file, JSON.stringify(value));
}
