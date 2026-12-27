/**
 * P02 夹具与 P04 入口校验（先红后绿）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createSandbox } from "../lib/sandbox.mjs";
import { creditDocument, seed, wallets, faults } from "../lib/fixtures.mjs";
import { parseCli } from "../run.mjs";

const PIN = "ac79bf8d02ec309926e61bf5e48ba9ae43507f14";
const TREE_A = "C:/nonexistent/tree-a";
const TREE_B = "C:/nonexistent/tree-b";

function sandbox(id) {
  return createSandbox({ id });
}

test("P02-E 显式空表：写出 channels=[] 且不伪造渠道", () => {
  const box = sandbox("fixture-e");
  try {
    const fixture = seed("E", { sandbox: box });
    const registry = JSON.parse(readFileSync(join(box.env.DSH_HOME, "connect-channels.json"), "utf8"));
    assert.deepEqual(registry, { version: 1, channels: [] });
    assert.equal(fixture.expect.channels, 0);
    assert.equal(fixture.expect.firstModel, "absent");
  } finally {
    box.dispose();
  }
});

test("P02-F 纯新装：注册表不存在且目录保持干净", () => {
  const box = sandbox("fixture-f");
  try {
    const fixture = seed("F", { sandbox: box });
    assert.equal(fixture.expect.registryPresent, false);
    assert.equal(fixture.expect.channels, 0);
    assert.equal(fixture.written.length, 0);
  } finally {
    box.dispose();
  }
});

test("P02-T 三个只读虚拟驱动：余额合计 80，到期窗口各自独立", () => {
  const box = sandbox("fixture-t");
  try {
    const fixture = seed("T", { sandbox: box });
    const registry = JSON.parse(readFileSync(join(box.env.DSH_HOME, "connect-channels.json"), "utf8"));
    assert.deepEqual(registry.channels, []);
    assert.deepEqual(fixture.expect.statusRoutes, ["virt-a", "virt-b", "virt-c"]);
    assert.equal(fixture.expect.totalBalance, 80);
    const t0 = Date.now();
    const docs = wallets.map(wallet => creditDocument(wallet, t0));
    assert.deepEqual(docs.map(d => d.remaining), [49, 20, 11]);
    assert.deepEqual(docs.map(d => (Date.parse(d.earliestExpiry) - t0) / 3600000), [1, 72, 360]);
    assert.deepEqual(docs.map(d => d.packages[0].remaining), [19, 8, 5]);
    for (const doc of docs) {
      assert.equal(doc.packages[1].expiresAt, undefined);
      assert.equal(doc.packages[0].remaining + doc.packages[1].remaining, doc.remaining);
    }
  } finally {
    box.dispose();
  }
});

test("P02-X 故障注入逐项隔离，且不污染性能样本", () => {
  const box = sandbox("fixture-x");
  try {
    assert.deepEqual(faults, ["lateCredentials", "refused", "portOccupied", "proxySwitch"]);
    for (const fault of faults) {
      const fixture = seed("X", { sandbox: box, fault });
      assert.equal(fixture.expect.fault, fault);
      assert.equal(fixture.expect.performanceSamples, 0);
    }
  } finally {
    box.dispose();
  }
});

test("P04 入口在启动前拒绝非法组合", () => {
  assert.throws(
    () => parseCli(["--mode", "smoke", "--a", TREE_A, "--b", TREE_A, "--out", "out", "--sha", PIN], { exists: () => true, emptyDir: () => true }),
    { code: "ERR_SAME_TREE" },
  );
  assert.throws(
    () => parseCli(["--mode", "smoke", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", "deadbeef"], { exists: () => true, emptyDir: () => true }),
    { code: "ERR_SHA_MISMATCH" },
  );
  assert.throws(
    () => parseCli(["--mode", "smoke", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PIN], { exists: () => true, emptyDir: () => false }),
    { code: "ERR_OUT_NOT_EMPTY" },
  );
  assert.throws(
    () => parseCli(["--mode", "live", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PIN], { exists: () => true, emptyDir: () => true }),
    { code: "ERR_UNKNOWN_MODE" },
  );
  assert.throws(
    () => parseCli(["--mode", "smoke", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PIN, "--token", "sk-live"], { exists: () => true, emptyDir: () => true }),
    { code: "ERR_UNKNOWN_FLAG" },
  );
  const ok = parseCli(["--mode", "smoke", "--a", TREE_A, "--b", TREE_B, "--out", "out", "--sha", PIN], { exists: () => true, emptyDir: () => true });
  assert.equal(ok.sha, PIN);
  assert.equal(ok.mode, "smoke");
  assert.equal(ok.runs.length, 12, "smoke 矩阵固定 E/T × idle/replay/calendar × A/B");
});
