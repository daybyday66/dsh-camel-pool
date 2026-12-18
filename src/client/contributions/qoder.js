		// ══ dsh-qoder-connect 的客户端半侧（原样搬入，独立作用域）══
		const qoderClient = (() => {
			var module = { exports: {} };
			var exports = module.exports;
			Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		
		
		

		/** 只用 createElement，不 require jsx-runtime —— 少一个依赖面。 */
		const react = require("react");

		//#region 常量
		/** 与宿主侧 index.js 里的 QODER_STATUS_ROUTE / QODER_CHECKIN_ROUTE 必须逐字一致。 */
		const STATUS_PATH = "/plugins/dsh-qoder-connect/status";
		const CHECKIN_PATH = "/plugins/dsh-qoder-connect/checkin";
		/** 选中模型所属的 provider id（单实例时代的兜底）。 */
		const PROVIDER_ID = "qoder1";
		/** 多实例：provider id 前缀；qoder1 / qoder2 / ... 全部由这个 dock 接管。 */
		const PROVIDER_PREFIX = "qoder";
		/** provider id -> 状态路由。首个实例沿用旧的无编号路径。 */
		function statusPathFor(providerId) {
			const n = /^qoder(\d+)$/.exec(String(providerId ?? ""))?.[1];
			return n === "1" || n === undefined ? STATUS_PATH : `/plugins/dsh-qoder-connect/${n}/status`;
		}
		/** provider id -> 签到路由。 */
		function checkinPathFor(providerId) {
			const n = /^qoder(\d+)$/.exec(String(providerId ?? ""))?.[1];
			return n === "1" || n === undefined ? CHECKIN_PATH : `/plugins/dsh-qoder-connect/${n}/checkin`;
		}

		/** 底刷新间隔：这一行是装饰信息，不值得频繁打上游。 */
		const REFRESH_MS = 300000;
		/** 焦点/可见性抖动的保护间隔。 */
		const MIN_GAP_MS = 30000;

		const lineStyle = {
			color: "var(--dsw-alias-label-tertiary)",
			textAlign: "right",
			width: "100%",
			paddingRight: "8px",
			fontSize: "12px",
			lineHeight: "18px",
			fontVariantNumeric: "tabular-nums",
			whiteSpace: "nowrap",
			overflow: "hidden",
			textOverflow: "ellipsis",
		};
		const linkStyle = {
			font: "inherit",
			color: "var(--dsw-alias-state-business-primary)",
			background: "0 0",
			border: "none",
			cursor: "pointer",
			padding: "0 2px",
		};
		const doneStyle = { color: "var(--dsw-alias-state-success-primary)" };
		const warnStyle = { color: "var(--dsw-alias-state-warn-primary)" };
		const EMPTY_DIRECTORY = {
			subscribe: () => () => {},
			getSnapshot: () => ({ current: undefined }),
		};
		//#endregion

		//#region 工具
		/** 数字展示：整数不带小数，小数最多两位（顺带加千分位）。 */
		function formatNumber(value) {
			if (typeof value !== "number" || !Number.isFinite(value)) return "—";
			return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
		}

		/** 后端契约的最小校验：形状不对就当没读到，绝不把半成品放进 state。 */
		function isStatusDocument(value) {
			if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
			const status = value.status;
			return status === "signed-out" || status === "signed-in";
		}
		//#endregion

		//#region 组件
		/**
		 * composer 下方那一行。
		 *
		 * 刷新策略与另外两条渠道一致：只在挂载 / 窗口获得焦点 / 标签页重新可见时拉，
		 * 5 分钟兜底，页面隐藏时不拉 —— 宿主对状态接口不做缓存，每次请求都会实打实
		 * 打一次 Qoder 的额度接口。
		 */
		function QoderMetaLine(props) {
			const directory = props.directory ?? EMPTY_DIRECTORY;
			const t = props.t;

			const subscribe = react.useCallback((listener) => directory.subscribe(listener), [directory]);
			const snapshot = react.useCallback(() => directory.getSnapshot(), [directory]);
			const selection = react.useSyncExternalStore(subscribe, snapshot, snapshot).current;

			const [status, setStatus] = react.useState(undefined);
			const [claim, setClaim] = react.useState("idle");
			const [note, setNote] = react.useState(undefined);
			const loadRef = react.useRef(undefined);

			/** 只有选中 qoder1 的模型时才需要这些网络请求。 */
			// `getSnapshot().current` 没选中模型时是 `null` 而非 `undefined` ——
			// 用 `!== undefined` 判断会放过 null，下一句读 `.provider` 就抛。
			const active = selection != null && typeof selection.provider === "string" && selection.provider.startsWith(PROVIDER_PREFIX);
			const statusPath = active ? statusPathFor(selection.provider) : "";
			const checkinPath = active ? checkinPathFor(selection.provider) : "";

			react.useEffect(() => {
				if (!active) {
					setStatus(undefined);
					return undefined;
				}
				let alive = true;
				let lastAt = 0;
				const controller = new AbortController();
				const load = async (force) => {
					if (!force) {
						if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
						if (Date.now() - lastAt < MIN_GAP_MS) return;
					}
					lastAt = Date.now();
					try {
						const response = await fetch(statusPath, {
							credentials: "same-origin",
							headers: { accept: "application/json" },
							signal: controller.signal,
						});
						if (!response.ok) return;
						const value = await response.json().catch(() => undefined);
						if (alive && !controller.signal.aborted && isStatusDocument(value)) setStatus(value);
					} catch {
						/* 只读装饰：失败静默，绝不影响输入框 */
					}
				};
				loadRef.current = load;
				const onFocus = () => { void load(false); };
				const onVisibility = () => {
					if (document.visibilityState === "visible") void load(false);
				};
				void load(true);
				const timer = window.setInterval(() => { void load(false); }, REFRESH_MS);
				window.addEventListener("focus", onFocus);
				document.addEventListener("visibilitychange", onVisibility);
				return () => {
					alive = false;
					controller.abort();
					window.clearInterval(timer);
					window.removeEventListener("focus", onFocus);
					document.removeEventListener("visibilitychange", onVisibility);
					loadRef.current = undefined;
				};
			}, [active, statusPath]);

			const aliveRef = react.useRef(true);
			const checkinCtrlRef = react.useRef(null);
			react.useEffect(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
					if (checkinCtrlRef.current !== null) checkinCtrlRef.current.abort();
				};
			}, []);

			/** 换账号要重置「刚刚领过」的记忆。 */
			const account = status === undefined ? undefined : status.account;
			react.useEffect(() => {
				setClaim("idle");
				setNote(undefined);
			}, [account]);

			if (!active) return null;

			// —— 倍率：来自目录里当前这个模型的 price_factor（宿主已格式化成 "0.8×"）。——
			const entry = status === undefined || status.models === undefined
				? undefined
				: status.models.find((model) => model.id === selection.model);
			const rate = entry === undefined
				? "—"
				: entry.free === true
					? t("rateFree")
					: entry.rate !== undefined && entry.rate !== null && entry.rate !== ""
						? entry.rate
						: "—";

			// —— 额度余量 ——
			const quota = status === undefined ? undefined : status.quota;
			let quotaText;
			if (status === undefined) {
				quotaText = t("loading");
			} else if (status.status === "signed-out") {
				quotaText = t("signedOut");
			} else if (status.quotaError !== undefined) {
				quotaText = t("quotaUnavailable");
			} else if (quota === undefined) {
				quotaText = t("loading");
			} else if (quota.enterprise === true) {
				quotaText = t("quotaEnterprise");
			} else if (quota.unlimited === true) {
				quotaText = t("quotaUnlimited");
			} else if (quota.remaining !== undefined && quota.total !== undefined) {
				quotaText = t("quotaPair", { remain: formatNumber(quota.remaining), total: formatNumber(quota.total) });
			} else if (quota.used !== undefined) {
				quotaText = t("quotaUsed", { used: formatNumber(quota.used) });
			} else {
				quotaText = "—";
			}

			// —— 签到 ——
			const checkin = status === undefined || status.status !== "signed-in" ? undefined : status.checkin;
			const checkinBroken = status !== undefined && status.status === "signed-in" && status.checkinError !== undefined;
			const claimable = checkin !== undefined && checkin.claimable === true;

			const onCheckin = async () => {
				if (claim === "busy" || !claimable) return;
				if (checkinCtrlRef.current !== null) checkinCtrlRef.current.abort();
				const ctrl = new AbortController();
				checkinCtrlRef.current = ctrl;
				const to = setTimeout(() => ctrl.abort(), 25000);
				setClaim("busy");
				setNote(undefined);
				try {
					const response = await fetch(checkinPath, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json" },
						signal: ctrl.signal,
					});
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					const state = body === undefined ? undefined : body.state;
					if (state === "claimed") {
						setClaim("done");
						// ux-v46：成功也要透出 note。
						if (body !== undefined && typeof body.note === "string" && body.note !== "") setNote(body.note);
						if (loadRef.current !== undefined) void loadRef.current(true);
						return;
					}
					if (state === "already-claimed") {
						setClaim("none");
						return;
					}
					// `manual-required` = 有奖可领，但只有桌面 App 能领（正常路径）。
					setClaim("manual");
					const message = body !== undefined && typeof body.message === "string" && body.message !== ""
						? body.message
						: `HTTP ${response.status}`;
					setNote(message);
				} catch (error) {
					if (!aliveRef.current) return;
					setClaim("failed");
					setNote(error instanceof Error ? error.message : String(error));
				} finally {
					clearTimeout(to);
					if (checkinCtrlRef.current === ctrl) checkinCtrlRef.current = null;
				}
			};

			let checkinNode;
			let checkinTitle;
			if (checkinBroken) {
				checkinTitle = status.checkinError;
				checkinNode = react.createElement("span", { key: "checkin" }, t("checkinUnavailable"));
			} else if (claim === "busy") {
				checkinTitle = t("checkinBusy");
				checkinNode = react.createElement("span", { key: "checkin" }, t("checkinBusy"));
			} else if (claim === "manual") {
				checkinTitle = note !== undefined ? note : t("checkinManualHint");
				checkinNode = react.createElement("span", { key: "checkin", style: warnStyle }, t("checkinManual"));
			} else if (claim === "failed") {
				checkinTitle = t("checkinFailed", { message: note === undefined ? "" : note });
				checkinNode = react.createElement(
					"button",
					{ key: "checkin", type: "button", style: linkStyle, title: checkinTitle, onClick: onCheckin },
					t("checkinRetry"),
				);
			} else if (status === undefined || status.status !== "signed-in") {
				// 未登录 / 还没读到：不显示签到，免得给出假的可点状态。
				checkinTitle = t("checkinHint");
				checkinNode = react.createElement("span", { key: "checkin" }, t("checkinNone"));
			} else if (checkableNow(checkin, claim)) {
				checkinTitle = t("checkinClaimableHint");
				checkinNode = react.createElement(
					"button",
					{ key: "checkin", type: "button", style: linkStyle, title: checkinTitle, onClick: onCheckin },
					t("checkinAction"),
				);
			} else if (checkin === undefined) {
				checkinTitle = t("checkinHint");
				checkinNode = react.createElement("span", { key: "checkin" }, t("loading"));
			} else if (checkin.supported === false) {
				checkinTitle = checkin.reason !== undefined ? checkin.reason : t("checkinHint");
				checkinNode = react.createElement("span", { key: "checkin" }, t("checkinNone"));
			} else if (checkin.claimable !== true) {
				checkinTitle = note !== undefined ? note : checkin.reason !== undefined ? checkin.reason : t("checkinNone");
				checkinNode = react.createElement("span", { key: "checkin", style: doneStyle, title: checkinTitle }, "✓ " + t("checkinNothing"));
			} else {
				checkinTitle = t("checkinHint");
				checkinNode = react.createElement("span", { key: "checkin" }, t("checkinNone"));
			}

			const channel = status !== undefined && typeof status.channel === "string" && status.channel !== ""
				? status.channel
				: selection.provider;

			const headline = t("metaLine", { channel, rate, quota: quotaText });

			return react.createElement(
				"div",
				{
					style: lineStyle,
					title: `${selection.provider}/${selection.model} · ${checkinTitle}`,
				},
				react.createElement("span", { key: "meta" }, headline),
				" · ",
				checkinNode,
			);
		}

		/**
		 * 现在能不能点签到。
		 *
		 * `claim === "done"` 是「刚刚这一轮确实领到了」（服务端真的回了 claimed），
		 * 之后按钮变成已领 —— 但 `manual` / `none` 不锁死，因为用户可能刚在 App 里
		 * 领完回来，下一次刷新就会自然变成「今日无可领」。
		 */
		function checkableNow(checkin, claim) {
			if (claim === "done" || claim === "manual") return false;
			return checkin !== undefined && checkin.claimable === true;
		}
		//#endregion

		//#region 文案
		const zh = {
			metaLine: "渠道 {channel} · 倍率 {rate} · 额度余量 {quota}",
			quotaPair: "{remain} / {total}",
			quotaUsed: "已用 {used}",
			quotaUnlimited: "不限量",
			quotaEnterprise: "按组织计量",
			quotaUnavailable: "查询失败",
			signedOut: "未登录",
			loading: "读取中…",
			rateFree: "免费",
			checkinAction: "签到",
			checkinBusy: "查询中…",
			checkinManual: "去 App 领取",
			checkinNothing: "今日无可领",
			checkinNone: "无签到活动",
			checkinUnavailable: "签到不可用",
			checkinRetry: "重试签到",
			checkinHint: "查看今日签到状态",
			checkinClaimableHint: "Qoder CN 今日有可领取的奖励，但领取动作在桌面 App 内嵌页面里，本插件没有可调用的接口。",
			checkinManualHint: "请打开 Qoder CN 的用量面板（左下角礼物图标）领取今日奖励。",
			checkinFailed: "签到失败：{message}",
		};
		const en = {
			metaLine: "Channel {channel} · Rate {rate} · Quota {quota}",
			quotaPair: "{remain} / {total}",
			quotaUsed: "used {used}",
			quotaUnlimited: "unlimited",
			quotaEnterprise: "org-metered",
			quotaUnavailable: "unavailable",
			signedOut: "not signed in",
			loading: "loading…",
			rateFree: "free",
			checkinAction: "Check in",
			checkinBusy: "Checking…",
			checkinManual: "Claim in App",
			checkinNothing: "nothing to claim",
			checkinNone: "no campaign",
			checkinUnavailable: "check-in unavailable",
			checkinRetry: "Retry check-in",
			checkinHint: "Show today’s check-in status",
			checkinClaimableHint: "Qoder CN has a reward to claim today, but claiming happens inside a page hosted by the desktop app — this plugin has no callable endpoint for it.",
			checkinManualHint: "Open Qoder CN’s usage panel (gift icon, bottom-left) to claim today’s reward.",
			checkinFailed: "Check-in failed: {message}",
		};
		//#endregion

		//#region 插件入口
		/** 稳定浏览器插件名。 */
		const name = "dsh-qoder-connect-client";
		const inject = ["slots", "locale"];

		/** 某个贡献抛错时降级成 console.error，不要毒死整个客户端加载器。 */
		const CONTRIBUTION_FAILED = "[dsh-qoder-connect] client contribution failed to load (host provider unaffected):";
		function guard(label, fn) {
			try {
				return fn();
			} catch (error) {
				console.error(CONTRIBUTION_FAILED + " " + label, error);
				return undefined;
			}
		}

		function apply(ctx, options) {
			const namespace = "settings.qoder";
			guard("copy", () => {
				ctx.effect?.(() => ctx.locale?.register?.(namespace, { zh, en }), "dsh-qoder-connect: copy");
			});
			let t;
			try { t = ctx.locale?.bind?.(namespace); } catch { /* 使用内置文案 */ }
			if (typeof t !== "function") t = key => zh[key] ?? key;

			/* [dsh-connect 2026-09-24] 三合一后「渠道 · 倍率 · 积分余量 · 签到」这些信息
			 * 已并进统一面板的按钮里，由 lib/index.js 传 options.skipDock 拦掉，
			 * 免得 composer 下方同时出现两行。其余贡献（设置卡片等）照旧。 */
			if (!options || options.skipDock !== true) guard("conversation meta line", () => {
				ctx.inject(["modelDirectories"], (scope) => {
					guard("conversation meta line", () => {
						scope.slots.inject("conversation.composer.dock", () =>
							guard("conversation composer dock", () =>
								scope.slots.register(
									{
										name: "conversation.composer.dock",
										id: "qoder-meta",
										order: 22,
										inject: (sessionId) => ({
											directory: scope.modelDirectories.directoryFor(sessionId).store,
											t,
										}),
									},
									QoderMetaLine,
								),
							),
						);
					});
				});
			});
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		
			return module.exports;
		})();
