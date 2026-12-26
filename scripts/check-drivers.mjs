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
  const { registerDriver, createDriverRoute } = await import("../lib/drivers/registry.js");
  const { assertRoute } = await import("../lib/drivers/contract.js");
  const { structuredFailureKind, checkinFailureState, streamBodyError } = await import("../lib/drivers/errors.js");
  const { routeOpenWindows, acquireRouteInflight, inflightCountOf, noteRouteFailure, breakerReport } =
    await import("../lib/shared/pool.js");
  const windows = list => list.map(([maxOpens, windowMs]) => ({ maxOpens, windowMs }));
  for (const [kind, limit, tail, opens] of [
    ["codearts", 2, 5000, [[3, 60000]]], ["doubao", 1, 8000, [[1, 5000]]],
    ["dumate", 2, 0, []], ["lingxi", 1, 0, []],
    ["xiaohuanxiong", 1, 0, [[1, 12000], [4, 60000], [20, 3600000]]],
  ]) {
    const provider = await import("../lib/providers/" + kind + "/index.js");
    const route = provider[kind + "Route"](kind === "codearts" ? async () => "" : undefined);
    assertRoute(route);
    assert.equal(route.kind, kind);
    assert.equal(route.maxInflight, limit);
    assert.equal(route.inflightTailMs ?? 0, tail);
    assert.deepEqual(routeOpenWindows(route), windows(opens));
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
  // TODO(dsh): M2 每迁入一种渠道驱动，将上方直调 provider[kind + "Route"] 改为 createDriverRoute(kind, ...)，并在删除 legacy-adapter.js 后把下方边界断言收紧为禁止任何文件残留 legacy-adapter 引用。
  const fixture = { kind: "custom", create: () => ({ kind: "other" }) };
  const remove = registerDriver(fixture);
  assert.throws(() => registerDriver(fixture), /duplicate/);
  assert.throws(() => createDriverRoute("custom"), /key/);
  assert.equal(remove(), true);
  assert.throws(() => createDriverRoute("custom"), /unknown/);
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
    if (!name.endsWith(".js") || name.startsWith("core/") || name === "providers/pool/index.js") continue;
    assert.doesNotMatch(readFileSync(join(root, file), "utf8"), /["'][^"'\n]*legacy-adapter\.js["']/, name);
  }
  console.log("[drivers] legacy adapter import boundary PASS");
} finally {
  rmSync(home, { recursive: true, force: true });
}
