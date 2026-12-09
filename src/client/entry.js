		const CONTRIBUTIONS = [
			["dsh-workbuddy-connect", workbuddyClient],
			["dsh-trae-connect", traeClient],
			["dsh-qoder-connect", qoderClient],
			["panel", panelClient],
			["poolCredits", poolCreditsClient],
			["codearts", codeartsClient],
		];

		const name = "dsh-connect-client";
		/** 并集：四份贡献分别用到 slots / locale；modelDirectories 由各自的 inject 处理。 */
		const inject = ["slots", "locale"];

		/**
		 * 逐份 apply。**一份失败不连累其余** —— 面板挂了，三个渠道的信息行照旧。
		 */
		function apply(ctx) {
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
		}

		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
