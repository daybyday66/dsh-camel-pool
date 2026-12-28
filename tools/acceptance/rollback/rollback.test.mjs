import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createSandbox } from "../lib/sandbox.mjs";
import { beforeLegacy, checkPin, cloneState, guardWriter, manifest, policy, read, REG, USAGE, HOLD, RETRY, write, restorePolicy, TAG, TARGET } from "./safety.mjs";

test("R01 rejects an abbreviated or reversed pin before export", () => {
  for (const pair of [[TARGET, TAG], [TAG.slice(0, 7), TARGET], [TAG, TAG], [TARGET, TARGET]]) {
    assert.throws(() => checkPin(...pair));
  }
  checkPin(TAG, TARGET);
});

test("R03 legacy launch requires the exact empty registry and a clean synthetic home", t => {
  const box = createSandbox();
  t.after(() => box.dispose());
  const home = box.dirs.dshHome, path = join(home, "connect-channels.json");
  const empty = { version: 1, channels: [] };
  const write = doc => writeFileSync(path, JSON.stringify(doc));
  assert.throws(() => beforeLegacy(home, path));
  for (const doc of [{}, { version: 1 }, { ...empty, version: 2 }, { ...empty, auto: true },
    ...["direct", "custom", "unknown", "inherit"].map(proxyMode => ({ ...empty, channels: [{ kind: "custom", proxyMode }] }))]) {
    write(doc);
    assert.throws(() => beforeLegacy(home, path));
  }
  write(empty);
  beforeLegacy(home, path);
  assert.throws(() => beforeLegacy(home, join(home, "..", "connect-channels.json")));
  mkdirSync(join(home, "connect-auth"));
  assert.throws(() => beforeLegacy(home, path));
});

test("R06 preserve intervening data, reject duplicate writer, interrupted output and policy conflicts", t => {
  const box = createSandbox();
  t.after(() => box.dispose());
  const home = box.dirs.dshHome;
  const unlock = guardWriter(home);
  assert.throws(() => guardWriter(home));
  assert.throws(() => cloneState(home, box.dirs.out));
  unlock();
  writeFileSync(join(home, "unknown.tmp"), "partial");
  assert.throws(() => cloneState(home, box.dirs.out));
  assert.throws(() => restorePolicy(policy, [{ ...policy[0], models: ["different"] }]));
  assert.throws(() => restorePolicy(policy, [policy[0], policy[1]]));
  assert.throws(() => restorePolicy([{ ...policy[0], proxyMode: "unsafe" }], [policy[0]]));
  assert.deepEqual(restorePolicy(policy, [policy[0]]), policy);
});

test("R03 rejects a nonportable cursor, missing state and dismissed-but-active holds before v1", t => {
  const box = createSandbox();
  t.after(() => box.dispose());
  const home = box.dirs.dshHome;
  const path = name => join(home, name);
  const preflight = () => beforeLegacy(home, path(REG), true);
  write(path(REG), { version: 1, channels: [] });
  assert.throws(preflight);
  write(path(HOLD), { version: 1, holds: { a: { at: 1, ttlMs: 40 } }, dismissed: { a: 2 } });
  write(path(RETRY), { version: 1, days: {}, pending: {} });
  write(path(USAGE), { version: 1, days: {}, cursor: { routeLogLastAt: "" } });
  assert.throws(preflight);
  write(path(HOLD), { version: 1, holds: {}, dismissed: { a: 2 } });
  preflight();
  write(path(USAGE), { version: 1, days: {}, cursor: { extension: 5 } });
  assert.throws(preflight);
  write(path(USAGE), { version: 2, days: {} });
  assert.throws(preflight);
});

test("R06 an interrupted child leaves its copy quarantined, never reverse-copies onto the sealed state", t => {
  const box = createSandbox();
  t.after(() => box.dispose());
  const stable = box.dirs.dshHome, partial = box.dirs.out;
  write(join(stable, REG), { version: 1, channels: [policy[0]] });
  write(join(stable, USAGE), { version: 1, days: {}, increment: 9 });
  const sealed = manifest(stable);
  cloneState(stable, partial);
  const interrupted = spawnSync(process.execPath, ["--permission", "--allow-fs-write=" + partial, "-e",
    'const fs = require("node:fs"); fs.writeFileSync(".writer", "busy", { flag: "wx" });' +
    'fs.writeFileSync("unfinished.tmp", "{"); process.exit(31);'], {
    windowsHide: true, env: box.env, cwd: partial, timeout: 5000,
  });
  assert.equal(interrupted.status, 31);
  assert.throws(() => guardWriter(partial));
  assert.throws(() => cloneState(partial, box.dirs.cwd));
  assert.deepEqual(readdirSync(box.dirs.cwd), []);
  assert.deepEqual(manifest(stable), sealed);
  assert.equal(read(join(stable, USAGE)).increment, 9);
});

test("R06 stale cleanup cannot unlock the next writer", t => {
  const box = createSandbox();
  t.after(() => box.dispose());
  const home = box.dirs.dshHome;
  const first = guardWriter(home);
  first();
  const second = guardWriter(home);
  first();
  assert.throws(() => guardWriter(home));
  second();
});
