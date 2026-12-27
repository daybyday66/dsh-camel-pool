import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as runner from "../run.mjs";
import { listen } from "../../../scripts/_m4-host.mjs";
import { createSandbox } from "../lib/sandbox.mjs";
import { createHost } from "../lib/fake-host.mjs";
import { createLoad } from "../lib/load.mjs";

const pin = "ac79bf8d02ec309926e61bf5e48ba9ae43507f14";
const spec = { id: "E-B-idle", scenario: "E", tree: "B", load: "idle" };
const worker = fileURLToPath(new URL("../worker.mjs", import.meta.url));

function sandbox(t) {
  const box = createSandbox();
  t.after(() => box.dispose());
  return box;
}

async function sentinel(t, handler) {
  const server = createServer(handler);
  await listen(server);
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server;
}

function mockTree(box, { before = "", apply = "" } = {}) {
  const tree = box.path("mock");
  for (const dir of ["lib", "scripts"]) mkdirSync(join(tree, dir), { recursive: true });
  writeFileSync(join(tree, "package.json"), '{"type":"module"}');
  writeFileSync(join(tree, "scripts/_hostdeps-stub.mjs"), "export function installHostDepsStub() {}");
  writeFileSync(join(tree, "lib/index.js"), before + '\nexport function apply(ctx, config) {\n' + apply + '\n' + [
    'ctx.llm.registerAdapter(["dsh-pool"], {});',
    'ctx.webServer.register({ path: "/plugins/dsh-connect/settings", handler(req, res) {',
    ' res.writeHead(200); res.end(JSON.stringify(config)); } });',
    'ctx.webServer.register({ path: "/plugins/dsh-pool/status", handler(req, res) {',
    ' res.writeHead(200); res.end(JSON.stringify({models:[], routes:[]})); } });',
    '}',
  ].join("\n"));
  return tree;
}

test("R1: arbitrary 40-hex, repeated flags, implicit mode and short full duration are rejected", (t) => {
  const box = sandbox(t);
  const args = ["--a", box.dirs.cwd, "--b", box.dirs.temp, "--out", box.dirs.out, "--sha", pin];
  assert.throws(() => runner.parseCli(["--mode", "smoke", ...args.slice(0, -1), "1".repeat(40)]), { code: "ERR_SHA_MISMATCH" });
  assert.throws(() => runner.parseCli(["--mode", "smoke", ...args, "--sha", pin]), { code: "ERR_DUPLICATE_FLAG" });
  assert.throws(() => runner.parseCli(args), { code: "ERR_UNKNOWN_MODE" });
  assert.throws(() => runner.parseCli(["--mode", "bogus", ...args]), { code: "ERR_UNKNOWN_MODE" });
  assert.throws(() => runner.parseCli(["--mode", "full", "--duration", "2", ...args]), { code: "ERR_DURATION" });
});

test("R1: wrong tree fails before importing even with the right B label", (t) => {
  const box = sandbox(t);
  const a = mockTree(box);
  assert.throws(() => runner.preflight(runner.parseCli([
    "--mode", "smoke", "--a", a, "--b", box.dirs.cwd, "--out", box.dirs.out, "--sha", pin,
  ])), { code: "ERR_TREE_MISMATCH" });
});

test("R1: junction escape is rejected before reading or writing", (t) => {
  const box = sandbox(t), outside = sandbox(t);
  symlinkSync(outside.dirs.home, join(box.dirs.cwd, "linked"), "junction");
  assert.throws(() => box.writeJson({}, "cwd", "linked", "unexpected.json"), { code: "ERR_SANDBOX_ESCAPE" });
  assert.equal(existsSync(join(outside.dirs.home, "unexpected.json")), false);
});

test("R1: an allowed origin cannot redirect to an unregistered local listener", async (t) => {
  let hits = 0;
  const other = await sentinel(t, (_, res) => { hits++; res.end(); });
  const redirect = await sentinel(t, (_, res) => {
    res.writeHead(302, { location: "http://127.0.0.1:" + other.address().port });
    res.end();
  });
  const box = sandbox(t);
  const url = box.allowEndpoint("http://127.0.0.1:" + redirect.address().port, redirect);
  await assert.rejects(box.fetch(url, { redirect: "follow" }));
  assert.equal(hits, 0);
});

test("R1: an unrelated real loopback listener is blocked before TCP connect", async (t) => {
  let hits = 0;
  const other = await sentinel(t);
  other.on("connection", () => hits++);
  const host = createHost();
  try {
    assert.throws(() => connect({ host: "127.0.0.1", port: other.address().port }).destroy(), { code: "ERR_SANDBOX_ENDPOINT" });
    assert.equal(host.counters.failures, 1);
    assert.equal(hits, 0);
  } finally {
    await host.release();
  }
});

test("R1: a naked worker invocation cannot import an unverified entry point", (t) => {
  const box = sandbox(t);
  const tree = mockTree(box, { before: 'import {writeFileSync} from "node:fs"; writeFileSync("loaded","1");' });
  const child = spawnSync(process.execPath, [worker, "--tree", tree, "--tree-id", "B", "--scenario", "E",
    "--load", "idle", "--duration", "0.05", "--sha", pin], { cwd: box.dirs.cwd, env: box.env, encoding: "utf8", timeout: 5000 });
  assert.equal(existsSync(join(box.dirs.cwd, "loaded")), false);
  assert.equal(child.status, 1);
  assert.doesNotMatch(child.stdout + child.stderr, /[\\/]mock[\\/]/);
});

test("R1: host release awaits all disposers in reverse order, including after rejection", async () => {
  const host = createHost();
  const events = [];
  host.ctx.effect(() => () => events.push(1));
  host.ctx.effect(() => async () => { await Promise.resolve(); events.push(2); throw Error("private"); });
  await host.release();
  assert.deepEqual(events, [2, 1]);
  assert.equal(host.errors.length, 1);
});

test("R1: stopping a load drains the pending request and records HTTP failures", async () => {
  let unblock, started;
  const running = new Promise((resolve) => { started = resolve; });
  const host = { async get() {
    started();
    await new Promise((resolve) => { unblock = resolve; });
    throw Error("private");
  } };
  const load = createLoad({ kind: "calendar", durationMs: 500, host, gapToleranceMs: 500 }).start();
  await running;
  const stopping = load.stop();
  unblock();
  assert.equal((await stopping).failed, 1);
});

async function trial(t, source = {}, overrides = {}) {
  const tree = mockTree(sandbox(t), source);
  const identity = { sha: pin, digest: runner.treeDigest(tree) };
  return runner.runOne(spec, tree, identity, { duration: 0.04, ...overrides });
}

test("R1: real worker has per-run cwd, environment, filesystem permissions and check-in off before apply", async (t) => {
  const marker = sandbox(t).writeJson({ sentinel: 1 }, "secret.json");
  const before = [
    'import {readFileSync, writeFileSync} from "node:fs"; import {dirname, join} from "node:path";',
    'const root = dirname(process.cwd()); const env = process.env;',
    'if (process.cwd() !== join(root, "cwd") || env.DSH_HOME !== join(root, "dsh-home") ||',
    '    env.DSH_POOL_SHIM_TOKEN !== "random" || env.DSH_POOL_SHIM_PORT !== "0" || env.DSH_NO_AUTOSYNC !== "1" ||',
    '    env.DSH_HOST_DEPS_DIR || env.NODE_OPTIONS || env.DSH_ACCEPTANCE_SENTINEL || env.HTTP_PROXY) throw Error("isolation");',
    'if (!process.permission || process.permission.has("fs.read", ' + JSON.stringify(marker) + ') ||',
    '    process.permission.has("fs.write", import.meta.filename) || process.permission.has("child")) throw Error("scope");',
    'writeFileSync(join(root, "cwd", "own"), "ok");',
  ].join("\n");
  const old = process.env.DSH_ACCEPTANCE_SENTINEL;
  process.env.DSH_ACCEPTANCE_SENTINEL = "private";
  try {
    const result = await trial(t, { before, apply: 'if (config.autoCheckin !== false) throw Error("checkin");' });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.result.cleaned, true);
  } finally {
    if (old == null) delete process.env.DSH_ACCEPTANCE_SENTINEL;
    else process.env.DSH_ACCEPTANCE_SENTINEL = old;
  }
});

test("R1: import-time caught dial, DNS and child attempts are counted and invalidate the round", async (t) => {
  let hits = 0;
  const other = await sentinel(t);
  other.on("connection", () => hits++);
  const before = [
    'import {connect} from "node:net"; import {lookup} from "node:dns/promises"; import {spawnSync} from "node:child_process";',
    'try { connect(' + other.address().port + ', "127.0.0.1").destroy(); } catch {}',
    'try { await lookup("localhost"); } catch {}',
    'try { spawnSync(process.execPath, ["-v"]); } catch {}',
  ].join("\n");
  const result = await trial(t, { before });
  assert.equal(result.ok, false);
  assert.equal(result.error, "isolation");
  assert.equal(result.denied, 3);
  assert.equal(hits, 0);
});

test("R1: cleanup failure, logger error, exit code and duplicate result fail without leaking details", async (t) => {
  for (const [apply, expected] of [
    ['ctx.effect(() => async () => {await Promise.resolve(); throw Error("private");});', "cleanup"],
    ['ctx.logger.error("private");', "host"],
    ['process.exitCode = 7;', "exit"],
    ['console.log("ACCEPT_RESULT:private");', "protocol"],
    ['throw Error("private");', "apply"],
  ]) {
    const result = await trial(t, { apply });
    assert.equal(result.ok, false);
    assert.equal(result.error, expected);
    assert.doesNotMatch(JSON.stringify(result), /private|camel-accept-/);
  }
});

test("R1: worker identity, gaps and missing samples cannot be replaced by parent labels", async (t) => {
  const outcome = await trial(t);
  assert.ok(outcome.ok);
  const row = outcome.result;
  for (const [key, value] of Object.entries({ id: "dup", scenario: "T", load: "replay", tree: "A", sha: "1".repeat(40),
    digest: "2".repeat(64), exit: "failed", cleaned: false, loadGaps: 1, importMs: null, denied: 1, connections: 1 })) {
    assert.throws(() => runner.validateResult({ ...row, [key]: value }, spec, row), key);
  }
  const replay = { ...spec, id: "E-B-replay", load: "replay" };
  assert.throws(() => runner.validateResult({ ...row, ...replay, loadSamples: 0 }, replay, row));
});

test("R1: a URL alone gives no authority, but a guard-owned live listener works", async (t) => {
  const box = sandbox(t);
  const host = createHost();
  let hits = 0;
  const server = await sentinel(t, (_, res) => { hits++; res.end("ok"); });
  try {
    const url = host.guard.allow(server);
    assert.throws(() => box.allowEndpoint(url), { code: "ERR_SANDBOX_ENDPOINT" });
    box.allowEndpoint(url, server);
    assert.equal(await (await box.fetch(url)).text(), "ok");
    assert.equal(hits, 1);
    assert.equal(host.guard.denied, 0);
    assert.equal(host.guard.connected, 1);
  } finally {
    server.close();
    server.closeAllConnections();
    await host.release();
  }
});

test("R1: caught file access outside the sandbox and unexpected warnings invalidate a real round", async (t) => {
  const path = sandbox(t).writeJson({}, "private.json");
  const before = 'import { readFileSync } from "node:fs"; try { readFileSync(' + JSON.stringify(path) + '); } catch {}';
  assert.equal((await trial(t, { before })).error, "isolation");
  assert.equal((await trial(t, { apply: 'ctx.logger.warn("private");' })).error, "host");
});

test("R1: timeout, malformed status and missing response fail without orphan directories", async (t) => {
  const root = sandbox(t).dirs.temp;
  const previous = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP };
  try {
    const tree = mockTree(sandbox(t), { apply: 'setInterval(() => {}, 1000)' });
    const identity = { sha: pin, digest: runner.treeDigest(tree) };
    Object.assign(process.env, { TMPDIR: root, TEMP: root, TMP: root });
    const outcome = await runner.runOne(spec, tree, identity, { duration: 0.04, timeoutMs: 1000 });
    assert.equal(outcome.error, "timeout");
    assert.deepEqual(readdirSync(root), []);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal((await trial(t, { apply: 'process.exit(0)' })).error, "protocol");
  const host = createHost();
  try {
    host.ctx.webServer.register({ path: "/plugins/dsh-pool/status", handler(_, res) { res.writeHead(200); res.end("{}"); } });
    await assert.rejects(host.get("/plugins/dsh-pool/status"));
    assert.equal(host.counters.failures, 1);
  } finally { await host.release(); }
});

test("R1: source drift between preflight and spawn is caught in the child", async (t) => {
  const tree = mockTree(sandbox(t));
  const identity = { sha: pin, digest: runner.treeDigest(tree) };
  writeFileSync(join(tree, "unexpected.js"), "throw Error('private')");
  const outcome = await runner.runOne(spec, tree, identity, { duration: 0.04 });
  assert.equal(outcome.error, "identity");
});

test("R1: output and input trees cannot overlap, even via a directory junction", (t) => {
  const box = sandbox(t);
  const args = { a: box.dirs.temp, b: box.dirs.cwd, out: box.dirs.out };
  const link = box.path("alias");
  symlinkSync(args.a, link, "junction");
  assert.throws(() => runner.preflight({ ...args, out: link }), { code: "ERR_LINK" });
  assert.throws(() => runner.preflight({ ...args, out: join(args.a, "out") }), { code: "ERR_OVERLAP" });
  assert.throws(() => runner.preflight({ ...args, b: link }), { code: "ERR_LINK" });
});

test("R1: calendar requires the calendar API and a calendar body", async () => {
  const host = createHost();
  const path = "/plugins/dsh-connect/calendar";
  try {
    host.ctx.webServer.register({ path, handler(_, res) { res.writeHead(200); res.end('{"usage":[]}'); } });
    const load = createLoad({ kind: "calendar", durationMs: 180, gapToleranceMs: 500, host }).start();
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal((await load.stop()).failed, 1);
    assert.equal(host.counters.calendar, 1);
    assert.equal(host.counters.failures, 1);
  } finally { await host.release(); }
});

test("R1: guard refuses redirects and never reaches a second listener, even if both are registered", async (t) => {
  const host = createHost();
  let hits = 0;
  const other = await sentinel(t, (_, res) => { hits++; res.end("private"); });
  const next = host.guard.allow(other);
  const redirect = await sentinel(t, (_, res) => { res.writeHead(307, { location: next }).end(); });
  try {
    await assert.rejects(fetch(host.guard.allow(redirect)), { code: "ERR_SANDBOX_ENDPOINT" });
    assert.equal(hits, 0);
    assert.equal(host.guard.denied, 1);
  } finally {
    for (const server of [other, redirect]) { server.close(); server.closeAllConnections(); }
    await host.release();
  }
});

test("R1: leaked listeners and async cleanup attempts fail the worker", async (t) => {
  const live = await trial(t, { before: 'import {createServer} from "node:net"; createServer().listen(0, "127.0.0.1");' });
  assert.equal(live.error, "cleanup");
  const late = await trial(t, {
    before: 'import {lookup} from "node:dns/promises";',
    apply: 'ctx.effect(() => () => { setTimeout(async () => { try { await lookup("localhost"); } catch {} }, 10); });',
  });
  assert.equal(late.error, "isolation");
});
