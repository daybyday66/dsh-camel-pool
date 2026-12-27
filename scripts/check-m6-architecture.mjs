import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as gates from "./check-imports.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
function fixture(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "camel-layers-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  for (const [file, src] of Object.entries(files)) {
    const full = join(dir, "lib", file);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, src);
  }
  return dir;
}

test("side effects, re-exports and dynamic imports through shared cannot reverse layers", t => {
  const dir = fixture(t, {
    "drivers/a.js": 'import /* seam */ "../shared/bridge.js";',
    "shared/bridge.js": 'export * from "../core/up.js";',
    "core/up.js": 'export const up = 1;',
    "drivers/b.js": 'export { up } from "../core/up.js";',
    "drivers/c.js": 'void import("../core/up.js");',
    "drivers/d.js": 'import "../core/up.js";',
    "drivers/e.js": 'import "../missing.js";',
    "state/s.js": 'import "../shared/other.mjs";',
    "shared/other.mjs": 'export * from "../core/up.js";',
    "drivers/ok.js": '// import "../core/up.js";\nconst example = \'import "../core/up.js";\';',
  });
  const edges = gates.findLayerViolations(dir);
  assert.deepEqual(edges.map(e => e.from).sort(), ["lib/drivers/a.js", "lib/drivers/b.js",
    "lib/drivers/c.js", "lib/drivers/d.js", "lib/state/s.js"]);
  assert.deepEqual(edges.find(e => e.from.endsWith("/a.js")).via, ["lib/shared/bridge.js"]);
  assert.deepEqual(gates.findUnresolvedRelativeImports(dir).map(row => row.spec), ["../missing.js"]);
});

test("channel comparisons are rejected, model data, comments and failure kinds pass", t => {
  const dir = fixture(t, {
    "core/a.js": 'if (route?.kind === "new-provider") run();',
    "panel/b.js": 'if ("qoder2" !== r.providerId) run();',
    "core/c.js": 'switch (route.key) { case "custom-one": break; }',
    "core/d.js": 'if (["trae","new"].includes(routeKey)) run();',
    "panel/e.js": 'const x = provider == "codearts" ? 0 : 1;',
    "core/good.js": 'const models = ["qoder2", "trae"]; if (model.id === "qoder2" || error.kind === "auth") run();\n' +
      '// if (route.kind === "trae")\nconst doc = \'if (route.key === "qoder2")\';',
    "drivers/native.js": 'if (route.kind === "new-provider") run();',
  });
  assert.deepEqual(gates.findChannelBranches(dir).map(hit => hit.file).sort(),
    ["lib/core/a.js", "lib/core/c.js", "lib/core/d.js", "lib/panel/b.js", "lib/panel/e.js"]);
});

test("size cap uses actual bytes for each of the three facades", t => {
  const files = ["shared/pool.js", "providers/pool/index.js", "panel.js"];
  const dir = fixture(t, Object.fromEntries(files.map(f => [f, "池".repeat(10000)])));
  assert.equal(gates.facadeSizes(dir).filter(r => r.bytes >= 30000).length, 3);
  const sizes = gates.facadeSizes(root);
  assert.deepEqual(sizes.map(r => r.file).sort(), files.map(f => "lib/" + f).sort());
  for (const item of sizes) assert.ok(item.bytes < 30000, item.file);
});

test("one client manifest, no lost, duplicate or misordered shards", async () => {
  const { clientParts, validateClientParts } = await import("./client-parts.mjs");
  const validate = list => validateClientParts(root, list);
  validate(clientParts);
  assert.throws(() => validate(clientParts.slice(1)));
  assert.throws(() => validate([...clientParts, clientParts[0]]));
  assert.throws(() => validate([...clientParts].reverse()));
  const swapped = clientParts.slice();
  const a = swapped.indexOf("pool/requests.js"), b = swapped.indexOf("pool/calendar-view.js");
  assert.ok(a >= 0 && a < b);
  [swapped[a], swapped[b]] = [swapped[b], swapped[a]];
  assert.throws(() => validate(swapped));
  const bundle = readFileSync(join(root, "lib/client.js"), "utf8").replaceAll("\r\n", "\n");
  let start = 0;
  for (const file of clientParts) {
    const src = readFileSync(join(root, "src/client", file), "utf8").replaceAll("\r\n", "\n").trimEnd();
    const pos = bundle.indexOf(src, start);
    assert.ok(pos >= start, file);
    start = pos + src.length;
  }
});
