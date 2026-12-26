// Standalone driver. No slot, auth codec, model whitelist or panel registration.
export function virtualDriver(origin, expiresAt) {
  return {
    kind: "virtual-m4",
    autoMount: true,
    displayName: "Virtual credits",
    defaults: { priority: 17, maxInflight: 2 },
    panel: { description: "Isolated test wallet" },
    create: () => ({
      chatUrl: () => origin + "/v1/chat/completions",
      token: () => "fixture-token",
      models: () => [{ id: "virtual-lab/example-4", name: "Virtual Model", rate: 1 }],
      credits: async () => ({
        remaining: 49, earliestExpiry: expiresAt,
        packages: [{ name: "Trial", remaining: 19, expiresAt }, { name: "Standard", remaining: 30 }],
      }),
    }),
  };
}
