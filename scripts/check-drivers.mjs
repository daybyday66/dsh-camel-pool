import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { installHostDepsStub } from "./_hostdeps-stub.mjs";

const home = mkdtempSync(join(tmpdir(), "camel-drivers-"));
process.env.DSH_HOME = home;
installHostDepsStub({ force: true });
for (const key of Object.keys(process.env)) {
  if (/^DSH_(?:CODEARTS|XIAOHUANXIONG)_/.test(key)) delete process.env[key];
}

try {
  const { registerDriver, registerDriverLoader, createDriverRoute, startDriverRoute } = await import("../lib/drivers/registry.js");
  const { assertRoute } = await import("../lib/drivers/contract.js");
  const { structuredFailureKind, checkinFailureState, streamBodyError } = await import("../lib/drivers/errors.js");
  const { poolRoutes, routeOpenWindows, acquireRouteInflight, inflightCountOf, noteRouteFailure, breakerReport } =
    await import("../lib/shared/pool.js");
  const windows = list => list.map(([maxOpens, windowMs]) => ({ maxOpens, windowMs }));
  // 未导入尾自登记 provider 前，createDriverRoute 应明确区分“尚未加载”与“未知驱动”。
  assert.throws(() => createDriverRoute("codearts"), /not loaded|startDriverRoute/);
  const removeCodeartsLoader = registerDriverLoader("codearts", () => import("../lib/providers/codearts/index.js"));
  const lazyCodearts = await startDriverRoute("codearts", async () => "");
  assertRoute(lazyCodearts);
  assert.equal(lazyCodearts.kind, "codearts");
  assert.deepEqual(poolRoutes(), []);
  removeCodeartsLoader();
  // 先 import 各渠道 provider（模块尾 registerDriver 登记），再经统一入口造路由：
  // 断言面必须与生产面走同一条路，否则驱动登记写错时这里看不见。
  for (const [kind, limit, tail, opens] of [
    ["codearts", 2, 5000, [[3, 60000]]], ["doubao", 1, 8000, [[1, 5000]]],
    ["dumate", 2, 0, []], ["lingxi", 1, 0, []],
    ["xiaohuanxiong", 1, 0, [[1, 12000], [4, 60000], [20, 3600000]]],
  ]) {
    await import("../lib/providers/" + kind + "/index.js");
    const route = createDriverRoute(kind, kind === "codearts" ? async () => "" : undefined);
    assertRoute(route);
    assert.equal(route.kind, kind);
    assert.equal(route.maxInflight, limit);
    assert.equal(route.inflightTailMs ?? 0, tail);
    assert.deepEqual(routeOpenWindows(route), windows(opens));
    assert.deepEqual(poolRoutes(), [], kind + " driver.create() must not register into pool");
  }
  for (const kind of ["qiniu", "bailian"]) {
    const route = createDriverRoute(kind, async () => "", async () => ({}));
    assert.equal(route.kind, kind);
    assert.equal(route.maxInflight, undefined);
    assert.deepEqual(routeOpenWindows(route), []);
    const release = [1, 2, 3].map(() => acquireRouteInflight(route.key, route.maxInflight));
    assert.equal(inflightCountOf(route.key), 0);
    for (const fn of release) fn();
  }
  // 规格驱动（workbuddy / trae / qoder / custom）由 registry.js 内置登记，没有 create 参数
  // 时返回的路由缺 key —— 用「registration 存在」这条路径断言它们确实登记过。
  for (const kind of ["workbuddy", "trae", "qoder", "custom"]) {
    assert.throws(() => createDriverRoute(kind), /key/, kind + " 未登记");
  }
  assert.equal(createDriverRoute("trae", {
    key: "trae-spec-check", chatUrl: () => "http://127.0.0.1/", token: () => "t", models: () => [],
  }).probeTimeoutMs, 12_000);
  assert.equal(createDriverRoute("custom", {
    key: "custom-spec-check", chatUrl: () => "http://127.0.0.1/", token: () => "t", models: () => [],
  }).allowUncuratedModels, true);
  const fixture = { kind: "fixture", create: () => ({ kind: "other" }) };
  const fixtureReloaded = {
    kind: "fixture",
    create: () => ({ kind: "fixture", key: "fx", chatUrl: () => "http://127.0.0.1/", token: () => "t", models: () => [] }),
  };
  const remove = registerDriver(fixture);
  const removeReloaded = registerDriver(fixtureReloaded);
  assert.equal(remove(), false);
  assert.equal(createDriverRoute("fixture").key, "fx");
  assert.equal(removeReloaded(), true);
  assert.throws(() => createDriverRoute("fixture"), /unknown driver:/);
  console.log("[drivers] real gate defaults, optional gates and registry PASS");

  for (const code of ["capacity", "model_access_denied", "context_overflow", "local_gate", "auth", "transport", "content_filter"]) {
    const text = JSON.stringify({ error: { code } });
    assert.equal(structuredFailureKind(403, text), code);
    assert.equal(streamBodyError("data: " + text).kind, code);
  }
  assert.equal(checkinFailureState("dumate", 410105), "manual-required");
  assert.equal(checkinFailureState("dumate", "410105"), "manual-required");
  assert.equal(checkinFailureState("other", 410105), undefined);
  for (const error of ["manual-required", "context_overflow", "model_access_denied", "local_gate"]) noteRouteFailure("dumate", error);
  assert.deepEqual(breakerReport(), []);
  assert.deepEqual(readdirSync(home), []);
  console.log("[drivers] HTTP/SSE errors and DuMate check-in isolation PASS");

  const root = fileURLToPath(new URL("../lib/", import.meta.url));
  for (const file of readdirSync(root, { recursive: true })) {
    const name = file.replaceAll("\\", "/");
    if (!/\.(?:m?js)$/.test(name)) continue;
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /legacy-adapter/, name);
  }
  console.log("[drivers] legacy adapter fully removed PASS");
} finally {
  rmSync(home, { recursive: true, force: true });
}
