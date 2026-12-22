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
			const [tab, setTab] = react.useState("channels");
			const text = (key, fallback) => {
				try {
					const value = typeof props?.t === "function" ? props.t(key) : undefined;
					return typeof value === "string" && value !== "" && value !== key ? value : fallback;
				} catch { return fallback; }
			};
			if (view === "summary") {
				return react.createElement(
					"div",
					{ className: "dshc-config dshc-muted" },
					"驼峰渠道池 · 渠道中心 / CodeArts / WorkBuddy",
				);
			}
			const tabs = [
				["channels", text("tabChannels", "渠道")],
				["auth", text("authTitle", "认证")],
				["codearts", "CodeArts"],
				["workbuddy", "WorkBuddy"],
			];
			const onTabKey = (event) => {
				const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? tabs.length - 1 : 0;
				if (step === 0) return;
				event.preventDefault();
				const next = (tabs.findIndex(([id]) => id === tab) + step) % tabs.length;
				setTab(tabs[next][0]);
				event.currentTarget.children[next]?.focus();
			};
			const body = tab === "codearts"
				? (codeartsClient && codeartsClient.SettingsCard ? react.createElement(codeartsClient.SettingsCard, props) : null)
				: (tab === "workbuddy"
					? (workbuddyClient && workbuddyClient.ConfigPage ? react.createElement(workbuddyClient.ConfigPage, props) : null)
					: (panelClient && panelClient.HubSettingsCard ? react.createElement(panelClient.HubSettingsCard, { ...props, section: tab }) : null));
			return react.createElement(
				"div",
				{ className: "dshc-config" },
				react.createElement(
					"div",
					{ role: "tablist", className: "dshc-seg", onKeyDown: onTabKey },
					tabs.map(([id, label]) =>
						react.createElement(
							"button",
							{
								key: id,
								type: "button",
								role: "tab",
								className: tab === id ? "dshc-seg__btn dshc-seg__btn--on" : "dshc-seg__btn",
								"aria-selected": tab === id ? "true" : "false",
								tabIndex: tab === id ? 0 : -1,
								onClick: () => setTab(id),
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
