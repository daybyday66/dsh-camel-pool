		const CONTRIBUTIONS = [
			["dsh-workbuddy-connect", workbuddyClient],
			["dsh-trae-connect", traeClient],
			["dsh-qoder-connect", qoderClient],
			["panel", panelClient],
			["poolCredits", poolCreditsClient],
			["codearts", codeartsClient],
		];

		const name = "dsh-connect-client";
		/** 并集：各贡献按需使用 slots / locale；modelDirectories 由各自的 inject 处理。 */
		const inject = ["slots", "locale"];

		/**
		 * 逐份 apply。**一份失败不连累其余** —— 面板挂了，其他渠道的信息行照旧。
		 */
		const BundleConfigBoundary = createContributionBoundary(react);
		function CamelPoolBundleConfig(props) {
			const view = props && props.view;
			const [tab, setTab] = react.useState("hub");
			if (view === "summary") {
				return react.createElement(
					"div",
					{ className: "dshc-config", style: { fontSize: "var(--cp-size-body,12px)", color: "var(--cp-text-2, #57606a)", padding: "4px 0" } },
					"驼峰渠道池 · 渠道中心 / CodeArts / WorkBuddy",
				);
			}
			const tabs = [
				["hub", "渠道中心"],
				["codearts", "CodeArts"],
				["workbuddy", "WorkBuddy"],
			];
			const body = tab === "codearts"
				? (codeartsClient && codeartsClient.SettingsCard ? react.createElement(codeartsClient.SettingsCard, props) : null)
				: (tab === "workbuddy"
					? (workbuddyClient && workbuddyClient.ConfigPage ? react.createElement(workbuddyClient.ConfigPage, props) : null)
					: (panelClient && panelClient.HubSettingsCard ? react.createElement(panelClient.HubSettingsCard, props) : null));
			return react.createElement(
				"div",
				{ className: "dshc-config", style: { display: "flex", flexDirection: "column", gap: "var(--cp-gap-section,10px)", fontFamily: "var(--cp-font, sans-serif)" } },
				react.createElement(
					"div",
					{ role: "tablist", style: { display: "inline-flex", gap: "4px", padding: "3px", borderRadius: "9px", background: "var(--cp-bg-2, rgba(127,127,127,.08))", alignSelf: "flex-start" } },
					tabs.map(([id, label]) =>
						react.createElement(
							"button",
							{
								key: id,
								type: "button",
								role: "tab",
								className: "dshc-config-tab",
								"aria-selected": tab === id ? "true" : "false",
								onClick: () => setTab(id),
								style: {
									padding: "5px 12px",
									borderRadius: "7px",
									border: tab === id ? "1px solid var(--cp-brand-border, rgba(37,99,235,.30))" : "1px solid transparent",
									cursor: "pointer",
									fontSize: "12px",
									fontWeight: tab === id ? 600 : 500,
									background: tab === id ? "var(--cp-brand-soft, rgba(37,99,235,.10))" : "transparent",
									color: tab === id ? "var(--cp-brand, #2563eb)" : "var(--cp-text-2, #475569)",
									boxShadow: tab === id ? "0 1px 2px rgba(0,0,0,.08)" : "none",
								},
							},
							label,
						),
					),
				),
				react.createElement(BundleConfigBoundary, { label: "dsh-camel-pool" }, body),
			);
		}

		function apply(ctx) {
			if (typeof ctx?.slots?.inject !== "function" || typeof ctx.slots.register !== "function") return;
			try { ensurePolishStyle(); } catch (error) { console.error('[dsh-camel-pool] 质感样式注入失败（不影响功能）：', error); }
			for (const [label, contribution] of CONTRIBUTIONS) {
				try {
					const fn = contribution === null || contribution === undefined ? undefined : contribution.apply;
					if (typeof fn !== "function") throw new Error("该半侧没有导出 apply");
					// 三个渠道各自还会往 composer dock 注册一条信息行；三合一后那些信息已经
					// 并进面板按钮里了，用 skipDock 拦掉（只拦 dock，其余贡献照旧）。
					fn(ctx, label === "panel" ? undefined : { skipDock: true });
				} catch (error) {
					console.error(`[dsh-connect] ${label} 的客户端半侧加载失败（其余贡献与宿主不受影响）：`, error);
				}
			}
			try {
				ctx.slots.inject("plugins.bundle.config", () => {
					try {
						return ctx.slots.register(
							{ name: "plugins.bundle.config", key: "dsh-camel-pool", locale: "dsh-camel-pool" },
							CamelPoolBundleConfig,
						);
					} catch (e) {
						return () => {};
					}
				});
			} catch (error) {
				console.error("[dsh-camel-pool] plugins.bundle.config 注册失败（不影响其余功能）：", error);
			}
		}

		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
