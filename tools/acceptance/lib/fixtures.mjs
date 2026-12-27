// 同一份合成数据给两棵树。金额和过期时间通过驱动回执进入插件，绝不写入 channels。
export const wallets = [
  { key: "virt-a", remaining: 49, expiring: 19, hours: 1 },
  { key: "virt-b", remaining: 20, expiring: 8, hours: 72 },
  { key: "virt-c", remaining: 11, expiring: 5, hours: 360 },
];
export const faults = ["lateCredentials", "refused", "portOccupied", "proxySwitch"];
export const modelId = (key) => "virtual-lab/" + key;

export function creditDocument(wallet, originMs) {
  const { remaining, expiring, hours } = wallet;
  const expiresAt = new Date(originMs + hours * 3600000).toISOString();
  return {
    remaining, earliestExpiry: expiresAt, expiryAmount: expiring,
    packages: [
      { name: "Trial", remaining: expiring, expiresAt },
      { name: "Standard", remaining: remaining - expiring },
    ],
  };
}

export function seed(profile, { sandbox, fault } = {}) {
  if (!sandbox || !["E", "F", "T", "X"].includes(profile)) throw new Error("invalid fixture");
  if (profile === "X" ? !faults.includes(fault) : fault !== undefined) throw new Error("invalid fault");
  if (profile === "F") return { profile, written: [], expect: { registryPresent: false, channels: 0 } };
  const registry = sandbox.writeJson({ version: 1, channels: [] }, "dsh-home", "connect-channels.json");
  const expect = { explicit: true, channels: 0, firstModel: "absent", statusRoutes: [] };
  if (profile === "T") Object.assign(expect, {
    statusRoutes: wallets.map(w => w.key), firstModel: modelId(wallets[0].key),
    totalBalance: 80, totals: [19, 27, 32],
  });
  if (profile === "X") Object.assign(expect, { fault, performanceSamples: 0, countsTowardMatrix: false });
  return { profile, written: [registry], expect };
}
