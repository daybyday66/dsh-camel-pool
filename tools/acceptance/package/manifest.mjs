import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { gunzipSync } from "node:zlib";

export const digest = (bytes, algorithm = "sha256", encoding = "hex") =>
  createHash(algorithm).update(bytes).digest(encoding);

function safePath(name, seen) {
  for (const part of name.split("/")) {
    assert.match(part, /^[a-z0-9_-][a-z0-9_.-]*$/i, "unsafe package path");
    assert(!part.endsWith(".") && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part), "unsafe Windows name");
  }
  assert(!seen.has(name.toLowerCase()), "duplicate path");
  seen.add(name.toLowerCase());
}

// Deliberately restricted to this plugin's files syntax. A new rule needs review.
export function expectedNames(tracked, files) {
  const required = ["package.json", "README.md", "LICENSE"];
  const included = new Set();
  for (const rule of files) {
    const exclude = rule.startsWith("!");
    const pattern = exclude ? rule.slice(1) : rule;
    assert.match(pattern, /^[a-z0-9_./*-]+$/i);
    for (const name of tracked) {
      if (name === pattern || name.startsWith(pattern + "/") || posix.matchesGlob(name, pattern)) {
        if (exclude) included.delete(name);
        else included.add(name);
      }
    }
  }
  for (const name of required) {
    assert(tracked.includes(name), "missing required metadata");
    included.add(name);
  }
  const seen = new Set();
  for (const name of included) {
    safePath(name, seen);
    assert(!/(^|\/)(node_modules|connect-auth|backups?|logs?|preview|tmp|probes|credentials?|secrets?|certs?)(\/|$)/i.test(name));
    assert(!/\.bak|\/(?:_doubao_live_[^/]*|reverse-verify-bugfix|sync-to-profile)\.mjs$/i.test(name));
    assert(required.includes(name) || ["icon.svg", "cordis.patch.yml", "CHANGELOG.md"].includes(name) ||
      /^(lib|src\/client|scripts)\/.+\.(?:m?js|md)$/.test(name), "unreviewed file type");
  }
  return [...included].sort();
}

// npm's JSON lists sizes, not per-file hashes. Bind BOTH reports to the very
// same compressed bytes via SRI, then verify each tar member against Git.
export function verifyPack(report, expected, bytes) {
  assert.equal(report.entryCount, expected.length);
  assert.equal(report.size, bytes.length);
  assert.equal(report.unpackedSize, expected.reduce((sum, file) => sum + file.size, 0));
  assert.equal(report.integrity, "sha512-" + digest(bytes, "sha512", "base64"));
  assert.deepEqual(report.files.map(({ path, size }) => ({ path, size }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  expected.map(({ path, size }) => ({ path, size })));
}

function octal(field) {
  const value = field.toString("latin1").replace(/[\0 ]+$/, "");
  assert.match(value, /^[0-7]+$/);
  return parseInt(value, 8);
}

// Only short, regular npm ustar members. No PAX/GNU overrides, sparse files,
// devices, links or second extractor interpreting headers differently.
export function inspectTar(bytes, expected) {
  const limit = expected.reduce((n, file) => n + 512 + Math.ceil(file.size / 512) * 512, 0) + 10240;
  const raw = gunzipSync(bytes, { maxOutputLength: limit });
  const wanted = new Map(expected.map(file => [file.path, file]));
  const seen = new Set();
  const contents = new Map();
  let offset = 0;
  assert.equal(raw.length % 512, 0);
  while (offset < raw.length && raw[offset]) {
    const h = raw.subarray(offset, offset + 512);
    const sum = h.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    assert.equal(octal(h.subarray(148, 156)), sum, "invalid tar checksum");
    assert.equal(h.toString("latin1", 257, 263), "ustar\0");
    assert([0, 48].includes(h[156]) && !h.subarray(157, 257).some(Boolean) &&
      !h.subarray(345).some(Boolean), "only regular short names allowed");
    const full = h.toString("latin1", 0, 100).replace(/\0+$/, "");
    assert(full.startsWith("package/"), "wrong package root");
    const path = full.slice("package/".length);
    safePath(path, seen);
    const size = octal(h.subarray(124, 136));
    const file = wanted.get(path);
    assert(file && file.size === size, "unexpected path or size");
    offset += 512;
    const data = raw.subarray(offset, offset + size);
    assert.equal(digest(data), file.sha256, path);
    contents.set(path, data);
    offset += 512 * Math.ceil(size / 512);
  }
  assert(raw.length - offset >= 1024 && !raw.subarray(offset).some(Boolean), "invalid tar trailer");
  assert.equal(contents.size, expected.length, "incomplete archive");
  return contents;
}
