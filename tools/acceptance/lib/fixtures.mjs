/**
 * P02 夹具：E 显式空表 / F 纯新装 / T 三个只读虚拟驱动 / X 故障注入。
 * 只写本轮沙箱的 DSH_HOME，不读真实用户注册表。
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const FIXED_NOW = Date.parse("2026-12-27T00:00:00.000Z");

function writeRegistry(box, channels) {
  const file = box.writeJson({ version: 1, channels }, "dsh-home", "connect-channels.json");
  return file;
}

export function seed(profile, scope = {}) {
  const box = scope.sandbox;
  if (!box) throw new Error("seed 需要 { sandbox }");
  if (profile === "E") {
    const file = writeRegistry(box, []);
    return {
      profile,
      written: [file],
      expect: { channels: 0, explicit: true, firstModel: "absent", statusRoutes: [] },
    };
  }
  if (profile === "F") {
    return {
      profile,
      written: [],
      expect: { channels: 0, registryPresent: false, firstModel: "absent" },
    };
  }
  if (profile === "T") {
    const expiries = { "virt-a": 1, "virt-b": 72, "virt-c": 360 };
    const balances = { "virt-a": 49, "virt-b": 20, "virt-c": 11 };
    const channels = ["virt-a", "virt-b", "virt-c"].map((id, index) => ({
      id,
      kind: "custom",
      displayName: "Virtual " + id.slice(-1).toUpperCase(),
      readOnly: true,
      authless: true,
      baseUrl: "http://127.0.0.1:" + (49200 + index) + "/v1",
      models: ["virtual-lab/" + id],
      credits: {
        total: balances[id],
        remaining: balances[id],
        expiresAt: new Date(FIXED_NOW + expiries[id] * 3600_000).toISOString(),
      },
    }));
    const file = writeRegistry(box, channels);
    return {
      profile,
      written: [file],
      expect: {
        channels: 3,
        totalBalance: 80,
        remaining: balances,
        expiryHours: expiries,
        models: channels.flatMap((channel) => channel.models),
      },
    };
  }
  if (profile === "X") {
    const faults = ["lateCredentials", "refused", "portOccupied", "proxySwitch"];
    const file = box.writeJson({ version: 1, faults, enabled: true }, "dsh-home", "acceptance-faults.json");
    writeRegistry(box, []);
    return {
      profile,
      written: [file],
      expect: { faults, performanceSamples: 0, countsTowardMatrix: false },
    };
  }
  throw new Error("未知夹具：" + profile);
}

export function fixturePath(box, name) {
  return join(box.env.DSH_HOME, name);
}
