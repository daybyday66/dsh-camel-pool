/**
 * B02 隔离负例（先红后绿）。
 * 这三条在实现 tools/acceptance/lib/sandbox.mjs 之前必须失败：
 *   1. 父环境哨兵不得进入子环境；
 *   2. 越界路径必须在读盘之前失败；
 *   3. 未登记地址必须在连接之前被拒，且已登记的回环请求仍要通。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listen } from "../../../scripts/_m4-host.mjs";
import { createSandbox } from "../lib/sandbox.mjs";

const SENTINELS = {
  DSH_ACCEPTANCE_SENTINEL: "parent-secret",
  NODE_OPTIONS: "--require=./parent-hook.cjs",
  DSH_CAMEL_POOL_ROOT: "C:/parent/repo",
  CAMEL_COLD_SCENARIO: "fresh",
  DSH_POOL_SHIM_TOKEN: "parent-token",
  DSH_POOL_FETCH_RESCUE: "1",
};

const HOME_KEYS = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "TEMP", "TMP", "TMPDIR", "DSH_HOME"];

test("隔离：父进程哨兵变量不得出现在子环境", () => {
  Object.assign(process.env, SENTINELS);
  const box = createSandbox({ id: "sentinel" });
  try {
    for (const key of Object.keys(SENTINELS)) {
      assert.equal(Object.hasOwn(box.env, key), false, key + " 不得被子进程继承");
    }
    for (const key of HOME_KEYS) {
      assert.ok(box.env[key], key + " 必须显式指向本轮临时根");
      assert.ok(box.env[key].startsWith(box.root), key + " 必须落在 " + box.root + " 内");
      assert.ok(existsSync(box.env[key]), key + " 指向的目录必须已建好");
    }
    assert.equal(box.env.DSH_POOL_SHIM_PORT, "0");
    assert.equal(box.env.DSH_NO_AUTOSYNC, "1");
    if (process.env.USERPROFILE) assert.notEqual(box.env.USERPROFILE, process.env.USERPROFILE);
    // 子进程要能启动 node / 找到系统 DLL，故只放行极少数系统级变量。
    if (process.env.SystemRoot) assert.equal(box.env.SystemRoot, process.env.SystemRoot);
    assert.equal(Object.hasOwn(box.env, "DSH_HOST_DEPS_DIR"), false);
  } finally {
    box.dispose();
    for (const key of Object.keys(SENTINELS)) delete process.env[key];
  }
});

test("隔离：越界路径在读盘之前失败", () => {
  const box = createSandbox({ id: "escape" });
  const outside = fileURLToPath(import.meta.url);
  try {
    let error;
    try {
      box.readJson(outside);
    } catch (thrown) {
      error = thrown;
    }
    assert.ok(error, "越界读必须抛出");
    assert.equal(error.code, "ERR_SANDBOX_ESCAPE");
    assert.throws(() => box.path("..", "..", "outside.json"), { code: "ERR_SANDBOX_ESCAPE" });
    assert.throws(() => box.path("C:/Windows/win.ini"), { code: "ERR_SANDBOX_ESCAPE" });
    const inside = box.path("dsh-home", "connect-channels.json");
    assert.ok(inside.startsWith(box.root));
    writeFileSync(inside, '{"version":1,"channels":[]}');
    assert.deepEqual(box.readJson("dsh-home", "connect-channels.json"), { version: 1, channels: [] });
  } finally {
    box.dispose();
  }
});

test("隔离：未登记地址在连接前被拒，登记后回环仍通", async () => {
  const hits = [];
  const server = createServer((request, response) => {
    hits.push(request.url);
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
  });
  await listen(server);
  const port = server.address().port;
  const box = createSandbox({ id: "endpoint" });
  try {
    const url = "http://127.0.0.1:" + port + "/plugins/dsh-connect/status";
    await assert.rejects(box.fetch(url), { code: "ERR_SANDBOX_ENDPOINT" });
    assert.equal(hits.length, 0, "拒绝必须发生在 TCP 连接之前");

    assert.throws(() => box.allowEndpoint("https://api.example.com/v1"), { code: "ERR_SANDBOX_ENDPOINT" }, "非回环地址永不放行");

    box.allowEndpoint(url, server);
    const response = await box.fetch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(hits.length, 1, "守卫不得吞掉已登记的回环请求");
    assert.equal(join(box.root, "dsh-home").startsWith(box.root), true);
  } finally {
    box.dispose();
    server.close();
    server.closeAllConnections?.();
  }
});

test("隔离：dispose 逆序执行且不因单个钩子抛错而中断", () => {
  const order = [];
  const box = createSandbox({ id: "hooks" });
  box.effect(() => order.push("first"));
  box.effect(() => {
    order.push("second");
    throw new Error("boom");
  });
  box.effect(() => order.push("third"));
  box.dispose();
  box.dispose();
  assert.deepEqual(order, ["third", "second", "first"]);
  assert.equal(box.errors.length, 1);
});
