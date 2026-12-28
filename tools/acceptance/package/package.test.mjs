import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSandbox } from "../lib/sandbox.mjs";
import { check } from "./unpacked.mjs";
import { gzipSync } from "node:zlib";
import { expectedNames, inspectTar, verifyPack, digest } from "./manifest.mjs";

const rules = ["lib", "!lib/**/*.bak*", "scripts", "!scripts/probes", "!scripts/_doubao_live_*.mjs",
  "!scripts/sync-to-profile.mjs", "!scripts/reverse-verify-bugfix.mjs"];
const files = ["lib/a.js", "scripts/check-all.mjs", "package.json", "README.md", "LICENSE"];

test("K01 derives the list from tracked files, exclusions and mandatory metadata", () => {
  const extra = ["tools/one.js", "lib/x/a.bak3", "lib/b.bak", "scripts/probes/a.js",
    "scripts/_doubao_live_status.mjs", "scripts/sync-to-profile.mjs", "scripts/reverse-verify-bugfix.mjs"];
  assert.deepEqual(expectedNames([...extra, ...files], rules), [...files].sort());
  for (const bad of ["lib/.env", "lib/node_modules/b.js", "lib/A.js", "lib/backup/a.js",
    "lib/connect-auth/key.js", "lib/local.key", "lib/CON.js", "lib/../a.js", "lib/state.log"]) {
    assert.throws(() => expectedNames([...files, bad], rules));
  }
});

// Small ustar records, including well-checksummed hostile headers.
function entry(name, data = "x", type = "0") {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write("0000644", 100);
  header.write(data.length.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write("ustar", 257);
  header.write(header.reduce((a, b) => a + b).toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, Buffer.from(data), Buffer.alloc(512 - data.length)]);
}
const tar = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
const path = "package/lib/a.js";
const expected = [{ path: "lib/a.js", size: 1, sha256: digest("x") }];

test("K01 rejects escapes, aliases, links, devices, extended headers and bad checksums before writing", () => {
  for (const name of ["/x", "package/../a", "package/C:/x", "package/lib\\a.js", "package/lib/a.js:alt", "other/lib/a.js"]) {
    assert.throws(() => inspectTar(tar(entry(name)), expected));
  }
  for (const type of ["1", "2", "3", "4", "5", "6", "x", "L"]) {
    assert.throws(() => inspectTar(tar(entry(path, "x", type)), expected));
  }
  const corrupt = entry(path);
  corrupt[100]++;
  assert.throws(() => inspectTar(tar(corrupt), expected));
  assert.throws(() => inspectTar(tar(entry(path), entry("package/lib/A.js")), expected));
});

test("K01 same file count and length cannot mask substitutions or dry-run drift", () => {
  const bytes = tar(entry(path));
  assert.equal(inspectTar(bytes, expected).get("lib/a.js").toString(), "x");
  assert.throws(() => inspectTar(tar(entry(path, "y")), expected));
  assert.throws(() => inspectTar(tar(entry("package/lib/b.js")), expected));
  assert.throws(() => inspectTar(tar(), expected));
  const report = { files: [{ path: "lib/a.js", size: 1 }], entryCount: 1, unpackedSize: 1,
    size: bytes.length, integrity: "sha512-" + digest(bytes, "sha512", "base64") };
  verifyPack(report, expected, bytes);
  assert.throws(() => verifyPack({ ...report, files: [{ path: "lib/b.js", size: 1 }] }, expected, bytes));
  assert.throws(() => verifyPack({ ...report, integrity: "sha512-invalid" }, expected, bytes));
});

test("K03 child drops inherited host injection and rejects foreign sources and unregistered loopback", t => {
  const box = createSandbox();
  t.after(() => { box.dispose(); assert.deepEqual(box.errors, []); });
  const root = box.path("package");
  mkdirSync(join(root, "scripts"), { recursive: true });
  const script = join(root, "scripts/check-proxy-capabilities.mjs");
  const run = code => {
    writeFileSync(script, code);
    return check(root, "missing", "check-proxy-capabilities");
  };
  const saved = process.env.DSH_HOST_DEPS_DIR;
  try {
    process.env.DSH_HOST_DEPS_DIR = "inherited-sentinel";
    const valid = run([
      'import assert from "node:assert/strict";',
      'import { createServer, get } from "node:http";',
      'assert.equal(process.env.DSH_HOST_DEPS_DIR, undefined);',
      'const server = createServer((req, res) => res.end("ok"));',
      'await new Promise(ready => server.listen(0, "127.0.0.1", ready));',
      'try {',
      '  const url = "http://127.0.0.1:" + server.address().port;',
      '  await new Promise((resolve, reject) => get(url, res => res.resume().once("end", resolve)).on("error", reject));',
      '  assert.equal(await (await fetch(url)).text(), "ok");',
      '}',
      'finally { server.close(); server.closeAllConnections(); }',
    ].join("\n"));
    assert.equal(valid.probe.connections, 2);
    assert.equal(valid.probe.hostFiles, 0);
    assert.throws(() => run('try { await fetch("http://127.0.0.1:1/"); } catch {}'), /"denied":1/);
    assert.throws(() => run('import { connect } from "node:net"; try { connect(1, "127.0.0.1"); } catch {}'), /"denied":1/);
    writeFileSync(box.path("foreign.mjs"), 'throw Error("foreign executed");');
    assert.throws(() => run('await import("../../foreign.mjs")'), /ERR_ACCESS_DENIED|module outside package/);
  } finally {
    if (saved === undefined) delete process.env.DSH_HOST_DEPS_DIR;
    else process.env.DSH_HOST_DEPS_DIR = saved;
  }
});

test("K02 observes a CommonJS peer behind the host ESM resolver without replacing its source", t => {
  const box = createSandbox();
  t.after(() => { box.dispose(); assert.deepEqual(box.errors, []); });
  const root = box.path("package");
  mkdirSync(join(root, "scripts"), { recursive: true });
  const peers = box.path("peers");
  mkdirSync(peers);
  writeFileSync(join(peers, "package.json"), JSON.stringify({ type: "commonjs" }));
  writeFileSync(join(peers, "index.js"), "module.exports = 42;");
  writeFileSync(join(root, "scripts/fixture.mjs"), [
    'import { register } from "node:module";',
    'import assert from "node:assert/strict";',
    'register("data:text/javascript,export function resolve(id, ctx, next){ return next(id, ctx) }");',
    'assert.equal((await import("../../peers/index.js")).default, 42);',
  ].join("\n"));
  const saved = process.env.DSH_HOST_DEPS_DIR;
  try {
    process.env.DSH_HOST_DEPS_DIR = peers;
    const { probe } = check(root, "contract", "fixture");
    assert(probe.hostFiles > 0 && probe.localFiles > 0);
    assert.equal(probe.foreign, 0);
  } finally {
    if (saved === undefined) delete process.env.DSH_HOST_DEPS_DIR;
    else process.env.DSH_HOST_DEPS_DIR = saved;
  }
});
