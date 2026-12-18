		// ══ dsh-trae-connect 的客户端半侧（原样搬入，独立作用域）══
		const traeClient = (() => {
			var module = { exports: {} };
			var exports = module.exports;
			Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		
		
		

		/** 只用 createElement，不 require jsx-runtime —— 少一个依赖面。 */
		const react = require("react");

		//#region 常量
		/** 与宿主侧 index.js 里的 TRAE_STATUS_ROUTE / TRAE_CHECKIN_ROUTE 必须逐字一致。 */
		const STATUS_PATH = "/plugins/dsh-trae-connect/status";
		const CHECKIN_PATH = "/plugins/dsh-trae-connect/checkin";
		/** 选中模型所属的 provider id。 */
		const PROVIDER_ID = "trae";

		/** 底刷新间隔：这一行是装饰信息，不值得频繁打上游。 */
		const REFRESH_MS = 300000;
		/** 焦点/可见性抖动的保护间隔。 */
		const MIN_GAP_MS = 30000;

		/**
		 * 当天已签到的记忆，键是 `${账号}:${本地日期}`。
		 *
		 * 模块级而不是组件级：DSH 会在切换会话时重挂载这个组件，放组件里会导致
		 * 「签到完了、切个会话回来又变成未签到」。服务端本来就是幂等的，
		 * 这里只是让界面别闪。
		 */
		const checkedInByDay = new Map();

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
		/** 槽契约异常时的空目录：永远没有选中项，组件因此不渲染任何东西。 */
		const EMPTY_DIRECTORY = {
			subscribe: () => () => {},
			getSnapshot: () => ({ current: undefined }),
		};
		//#endregion

		//#region 工具
		/** 本地日期（YYYY-MM-DD）。用本地而不是 UTC，否则时区一偏就跨天。 */
		function localDayKey() {
			const now = new Date();
			return [
				now.getFullYear(),
				String(now.getMonth() + 1).padStart(2, "0"),
				String(now.getDate()).padStart(2, "0"),
			].join("-");
		}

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
		 * 刷新策略与 WorkBuddy 那条一致：只在挂载 / 窗口获得焦点 / 标签页重新可见时
		 * 拉，5 分钟兜底，页面隐藏时不拉 —— 宿主对状态接口不做缓存，每次请求都会
		 * 实打实打一次 Trae 的额度接口。
		 */
		function TraeMetaLine(props) {
			/**
			 * `directory` 正常一定由槽的 inject 提供；万一 DSH 换了槽契约，
			 * 这里退化成一个空目录而不是让渲染抛错（渲染期抛错会连累整个 composer）。
			 */
			const directory = props.directory ?? EMPTY_DIRECTORY;
			const t = props.t;

			const subscribe = react.useCallback((listener) => directory.subscribe(listener), [directory]);
			const snapshot = react.useCallback(() => directory.getSnapshot(), [directory]);
			const selection = react.useSyncExternalStore(subscribe, snapshot, snapshot).current;

			const [status, setStatus] = react.useState(undefined);
			const [claim, setClaim] = react.useState("idle");
			const [note, setNote] = react.useState(undefined);

			/** 只有选中 trae 的模型时才需要这些网络请求。 */
			// `getSnapshot().current` 没选中模型时是 `null` 而非 `undefined` ——
			// 用 `!== undefined` 判断会放过 null，下一句读 `.provider` 就抛。
			const active = selection != null && selection.provider === PROVIDER_ID;
			const loadRef = react.useRef(undefined);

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
						const response = await fetch(STATUS_PATH, {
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
			}, [active]);

			const aliveRef = react.useRef(true);
			const checkinCtrlRef = react.useRef(null);
			react.useEffect(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
					if (checkinCtrlRef.current !== null) checkinCtrlRef.current.abort();
				};
			}, []);
			/** 换账号或跨天要重置签到记忆。 */
			const account = status === undefined ? undefined : status.account;
			const dayKey = account === undefined || account === "" ? undefined : `${account}:${localDayKey()}`;
			react.useEffect(() => {
				if (dayKey === undefined) return;
				setClaim(checkedInByDay.has(dayKey) ? "done" : "idle");
				setNote(undefined);
			}, [dayKey]);

			/** 记住了「今天已签」时，也要让按钮显示成已签（服务端可能还没被重新拉取）。 */
			const checkedInNow =
				(status !== undefined && status.checkin !== undefined && status.checkin.checkedIn === true) ||
				(dayKey !== undefined && checkedInByDay.has(dayKey));

			if (!active) return null;

			const accountLabel = status === undefined ? undefined : status.account;
			const credits = status === undefined ? undefined : status.credits;
			const creditsText =
				status === undefined
					? t("loading")
					: status.creditsError !== undefined
						? t("creditsUnavailable")
						: credits === undefined
							? t("loading")
							: credits.remain !== undefined && credits.total !== undefined
								? t("creditsPair", { remain: formatNumber(credits.remain), total: formatNumber(credits.total) })
								: credits.remain !== undefined
									? t("creditsSolo", { remain: formatNumber(credits.remain) })
									: "—";

			const reward =
				status === undefined || status.checkin === undefined ? undefined : status.checkin.credits;

			const onCheckin = async () => {
				if (claim === "busy") return;
				if (checkinCtrlRef.current !== null) checkinCtrlRef.current.abort();
				const ctrl = new AbortController();
				checkinCtrlRef.current = ctrl;
				const to = setTimeout(() => ctrl.abort(), 25000);
				setClaim("busy");
				setNote(undefined);
				try {
					const response = await fetch(CHECKIN_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json" },
						signal: ctrl.signal,
					});
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					const state = body === undefined ? undefined : body.state;
					if (state === "claimed" || state === "already-claimed") {
						setClaim("done");
						// ux-v46：成功也要透出 note，见 panel.js normalizeClaim 同款说明。
						if (body !== undefined && typeof body.note === "string" && body.note !== "") setNote(body.note);
						if (dayKey !== undefined) checkedInByDay.set(dayKey, true);
						if (loadRef.current !== undefined) void loadRef.current(true);
					} else {
						setClaim("failed");
						const message = body !== undefined && typeof body.message === "string" && body.message !== "" ? body.message : `HTTP ${response.status}`;
						setNote(state === "disabled" ? t("checkinDisabled") : message);
					}
				} catch (error) {
					if (!aliveRef.current) return;
					setClaim("failed");
					setNote(error instanceof Error ? error.message : String(error));
				} finally {
					clearTimeout(to);
					if (checkinCtrlRef.current === ctrl) checkinCtrlRef.current = null;
				}
			};

			const checkinTitle =
				claim === "failed" && note !== undefined
					? t("checkinFailed", { message: note })
					: note !== undefined
						? note
						: reward !== undefined
							? t("checkinRewardHint", { credits: formatNumber(reward) })
							: t("checkinHint");

			let checkinNode;
			if (checkedInNow && claim !== "busy") {
				checkinNode = react.createElement("span", { key: "checkin", style: doneStyle, title: checkinTitle }, "✓ " + t("checkinDone"));
			} else if (claim === "busy") {
				checkinNode = react.createElement("span", { key: "checkin", style: doneStyle }, t("checkinBusy"));
			} else {
				checkinNode = react.createElement(
					"button",
					{ key: "checkin", type: "button", style: linkStyle, title: checkinTitle, onClick: onCheckin },
					claim === "failed" ? t("checkinRetry") : reward !== undefined ? t("checkinActionWith", { credits: formatNumber(reward) }) : t("checkinAction"),
				);
			}

			const segments = [t("channelLine", { channel: status !== undefined && status.channel ? status.channel : "Trae", credits: creditsText })];
			if (accountLabel !== undefined && accountLabel !== "") segments.push(accountLabel);

			return react.createElement(
				"div",
				{
					style: lineStyle,
					title: `${PROVIDER_ID}/${selection.model} · ${checkinTitle}`,
				},
				react.createElement("span", { key: "meta" }, segments.join(" · ")),
				" · ",
				checkinNode,
			);
		}
		//#endregion

		//#region 文案
		const zh = {
			channelLine: "渠道 {channel} · 剩余积分 {credits}",
			creditsPair: "{remain} / {total}",
			creditsSolo: "{remain}",
			creditsUnavailable: "查询失败",
			loading: "读取中…",
			checkinAction: "签到",
			checkinActionWith: "签到 +{credits}",
			checkinBusy: "签到中…",
			checkinDone: "已签到",
			checkinRetry: "重试签到",
			checkinHint: "领取今日签到积分",
			checkinRewardHint: "领取今日签到积分（+{credits}）",
			checkinDisabled: "Trae 当前未开放签到",
			checkinFailed: "签到失败：{message}",
		};
		const en = {
			channelLine: "Channel {channel} · Credit {credits}",
			creditsPair: "{remain} / {total}",
			creditsSolo: "{remain}",
			creditsUnavailable: "unavailable",
			loading: "loading…",
			checkinAction: "Check in",
			checkinActionWith: "Check in +{credits}",
			checkinBusy: "Checking in…",
			checkinDone: "Checked in",
			checkinRetry: "Retry check-in",
			checkinHint: "Claim today’s check-in credit",
			checkinRewardHint: "Claim today’s check-in credit (+{credits})",
			checkinDisabled: "Trae check-in is not open right now",
			checkinFailed: "Check-in failed: {message}",
		};
		//#endregion

		//#region 插件入口
		/** 稳定浏览器插件名。 */
		const name = "dsh-trae-connect-client";
		const inject = ["slots", "locale"];

		/** 某个贡献抛错时降级成 console.error，不要毒死整个客户端加载器。 */
		const CONTRIBUTION_FAILED = "[dsh-trae-connect] client contribution failed to load (host provider unaffected):";
		function guard(label, fn) {
			try {
				return fn();
			} catch (error) {
				console.error(CONTRIBUTION_FAILED + " " + label, error);
				return undefined;
			}
		}

		function apply(ctx, options) {
			const namespace = "settings.trae";
			guard("copy", () => {
				ctx.effect?.(() => ctx.locale?.register?.(namespace, { zh, en }), "dsh-trae-connect: copy");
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
										id: "trae-meta",
										order: 21,
										inject: (sessionId) => ({
											directory: scope.modelDirectories.directoryFor(sessionId).store,
											t,
										}),
									},
									TraeMetaLine,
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
