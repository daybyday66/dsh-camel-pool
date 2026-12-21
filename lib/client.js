/**
 * dsh-camel-pool —— 浏览器侧（由 scripts/build-client.mjs 从 src/client/ 合成，请勿直接手改本文件）。
 *
 * 为什么需要合成而不是拆成运行时 ESM：
 *   DSH 的客户端模块系统「一个包 = 一个客户端入口」（`exports["./client"]`，行 id = 包名），
 *   宿主把它原样拼进 combo bundle 用 classic <script> 执行；一旦出现顶层 import/export，
 *   整批客户端代码都会抛 SyntaxError。因此源码按职责拆分在 src/client/，构建时合成为
 *   单个 classic-script 模块，各贡献靠独立 IIFE 作用域隔离。
 */

window.__ModuleLoader__.load({
	// 行 id 必须等于 npm 包名（dsh-client-modules 的 clientExportOf 契约）
	id: "dsh-camel-pool",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");

		/**
		 * 共享客户端错误边界构造器：任何单个面板或槽位组件在渲染期抛错时，
		 * 隔离故障并给出轻量恢复入口，绝不连累宿主或其它插件槽位。
		 */
		function createContributionBoundary(react) {
			class ContributionErrorBoundary extends react.Component {
				constructor(props) {
					super(props);
					this.state = { error: null };
				}
				static getDerivedStateFromError(error) {
					return { error: error || new Error('render error') };
				}
				componentDidCatch(error, info) {
					try {
						console.error('[dsh-camel-pool] 组件渲染异常 (' + String((this.props && this.props.label) || 'unknown') + '):', error, info);
					} catch {}
				}
				render() {
					if (this.state.error !== null) {
						if (this.props && this.props.silent === true) return null;
						const label = String((this.props && this.props.label) || 'Camel Pool');
						const msg = String((this.state.error && this.state.error.message) || this.state.error || 'Unknown error');
						const retryLabel = String((this.props && this.props.retryLabel) || '重试');
						return react.createElement('div', {
							role: 'alert',
							style: {
								display: 'flex',
								alignItems: 'center',
								justifyContent: 'space-between',
								gap: '8px',
								padding: '8px 10px',
								borderRadius: '8px',
								border: '1px solid var(--dsw-alias-state-error-primary, #d9534f)',
								background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #d9534f) 10%, transparent)',
								color: 'var(--dsw-alias-label-primary, #ddd)',
								fontSize: '12px',
							},
						},
						react.createElement('span', {
							style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
							title: msg,
						}, label + ' · ' + msg),
						react.createElement('button', {
							type: 'button',
							onClick: () => this.setState({ error: null }),
							style: {
								flex: 'none',
								padding: '2px 8px',
								borderRadius: '6px',
								border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3))',
								background: 'transparent',
								color: 'inherit',
								fontSize: '11px',
								cursor: 'pointer',
							},
						}, retryLabel));
					}
					return this.props ? this.props.children : null;
				}
			}
			return ContributionErrorBoundary;
		}

		/** React 17/18/19 兼容外部存储订阅钩子（旧宿主缺少 useSyncExternalStore 时自动降级）。 */
		function useExternalStoreCompat(reactApi, subscribe, getSnapshot) {
			if (typeof reactApi.useSyncExternalStore === 'function') {
				return reactApi.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
			}
			const [, bump] = reactApi.useState(0);
			reactApi.useEffect(() => subscribe(() => bump((v) => v + 1)), [subscribe]);
			return getSnapshot();
		}

		/** 共享上海时区（UTC+8）自然日格式化（YYYY-MM-DD）。 */
		function shanghaiDateStr(ms) {
			return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
		}

		// 只用 UTC 算术，避免宿主时区或缺少 Intl 时区数据导致跨日。
		function creditClock(ms, compact = false, now = Date.now()) {
			if (!Number.isFinite(ms) || ms <= 0 || ms >= 253402271999999) return '';
			const text = new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
			return compact && text.slice(0, 4) === shanghaiDateStr(now).slice(0, 4) ? text.slice(5) : text;
		}

		/** 面板与浮层共用的自定义 OpenAI 路由前置校验（对齐 lib/channel-registry.js）。 */
		function validateCustomRouteInput(input) {
			const id = String((input && input.id) || '').trim();
			const baseUrl = String((input && input.baseUrl) || '').trim();
			const models = String((input && input.models) || '').trim();
			if (!id || !baseUrl || !models) {
				return { ok: false, field: !id ? 'id' : (!baseUrl ? 'baseUrl' : 'models'), code: 'missing' };
			}
			if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
				return { ok: false, field: 'id', code: 'invalid-id' };
			}
			const url = baseUrl.replace(/\/+$/, '');
			if (!/^https?:\/\/[^\s]+$/.test(url) || url.length > 500) {
				return { ok: false, field: 'baseUrl', code: 'invalid-url' };
			}
			try {
				const parsed = new URL(url);
				const host = parsed.hostname.toLowerCase();
				if (!host || host === '169.254.169.254' || host === 'metadata.google.internal' || host === '[fd00:ec2::254]') {
					return { ok: false, field: 'baseUrl', code: 'invalid-url' };
				}
			} catch {
				return { ok: false, field: 'baseUrl', code: 'invalid-url' };
			}
			if (!models.split(/[,\n;，、]+/).some((m) => /^\S{1,200}$/.test(m.trim()))) {
				return { ok: false, field: 'models', code: 'invalid-models' };
			}
			return { ok: true, id, baseUrl: url, models };
		}

		// ══ dsh-workbuddy-connect 的客户端半侧（原样搬入，独立作用域）══
		const workbuddyClient = (() => {
			try {
			var module = { exports: {} };
			var exports = module.exports;
			Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		
		
		
		let react = require("react");
		let react_jsx_runtime;
		try {
			react_jsx_runtime = require("react/jsx-runtime");
		} catch {}
		if (!react_jsx_runtime || typeof react_jsx_runtime.jsx !== "function" || typeof react_jsx_runtime.jsxs !== "function") {
			const fallbackJsx = (type, props, key) => {
				if (key !== void 0) props = Object.assign({}, props, { key });
				return react.createElement(type, props);
			};
			react_jsx_runtime = { jsx: fallbackJsx, jsxs: fallbackJsx, Fragment: react.Fragment };
		}
		//#region src/status-paths.ts
		/** Node-free constants and types shared by the Host and browser halves. */
		/** Plugin-owned status endpoint consumed by its browser half. */
		const WORKBUDDY_STATUS_PATH = "/plugins/dsh-workbuddy-connect/1/status";
		/**
		* Plugin-owned probe control endpoint.
		*
		* Separate from the status route because it accepts writes: the status route's
		* loopback Host/Origin guard protects against a DNS-rebinding *page*, which is
		* not the same as authorizing a state-changing action. This route therefore
		* also requires the in-process key the browser half receives with the status
		* document.
		*/
		const WORKBUDDY_PROBE_PATH = "/plugins/dsh-workbuddy-connect/1/probe";
		/**
		* The international (WorkBuddy AI) variant's own pair of routes.
		*
		* Kept as separate constants rather than a computed suffix so both halves
		* reference literal strings: the browser bundle and the host bundle are built
		* independently, and a shared expression is one build-config drift away from
		* the desk asking a route the host never mounted.
		*/
		const WORKBUDDY_AI_STATUS_PATH = "/plugins/dsh-workbuddy-connect/2/status";
		const WORKBUDDY_AI_PROBE_PATH = "/plugins/dsh-workbuddy-connect/2/probe";
		/** [本地分支 2026-09-24] 企业版渠道（workbuddy3）的一对路由。 */
		const WORKBUDDY_3_STATUS_PATH = "/plugins/dsh-workbuddy-connect/3/status";
		const WORKBUDDY_3_PROBE_PATH = "/plugins/dsh-workbuddy-connect/3/probe";
		//#endregion
		//#region src/client/status-document.ts
		/**
		* Whether a parsed status response really is a status document.
		*
		* A 200 is not a promise about the body: it may be empty, literal `null`, a
		* non-JSON page from a proxy, or an array. Both halves of the browser plugin
		* read the same route, so both must agree on what is valid — storing an
		* unreadable value puts something in state that the next render dereferences.
		*
		* The check is deliberately limited to the discriminator (plus `error`'s
		* `message`, which the error paragraph renders): validating optional fields
		* here would reject documents the host legitimately omits fields from.
		*/
		function isWorkBuddyWebStatus(value) {
			if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
			const wrapped = value;
			const status = wrapped["status"];
			if (status === "signed-out" || status === "signed-in") return true;
			return status === "error" && typeof wrapped["message"] === "string";
		}
		//#endregion
		//#region src/client/WorkBuddyPluginCard.tsx
		/**
		* WorkBuddy status card, rendered on whichever settings surface the host
		* provides: dispatched directly by DSH 0.1.5's settings Plugins tab (one card
		* per variant), or mounted by the bundle configuration page DSH 0.1.6+'s
		* Plugins page renders. The component itself is surface-agnostic — its props
		* are only the injected copy and variant.
		*/
		/** [本地分支] 国区账号 1。 */
		const CN_CARD_VARIANT = {
			id: "workbuddy1",
			titleKey: "title1",
			introKey: "intro1",
			signedOutKey: "signedOutHint1",
			statusPath: WORKBUDDY_STATUS_PATH,
			probePath: WORKBUDDY_PROBE_PATH
		};
		/** [本地分支] 国区账号 2。 */
		const AI_CARD_VARIANT = {
			id: "workbuddy2",
			titleKey: "title2",
			introKey: "intro2",
			signedOutKey: "signedOutHint2",
			statusPath: WORKBUDDY_AI_STATUS_PATH,
			probePath: WORKBUDDY_AI_PROBE_PATH
		};
		/** [本地分支 2026-09-24] 国区企业版账号。 */
		const ENTERPRISE_CARD_VARIANT = {
			id: "workbuddy3",
			titleKey: "title3",
			introKey: "intro3",
			signedOutKey: "signedOutHint3",
			statusPath: WORKBUDDY_3_STATUS_PATH,
			probePath: WORKBUDDY_3_PROBE_PATH
		};
		/** Every card, in display order. */
		// [2026-11-01] 企业版（workbuddy3）用户明确「没有就不要弄到渠道中心」，
		// 不进卡片列表（session-607db76f.md:138）；常量留着只为兼容旧 slot，不渲染。
		const CARD_VARIANTS = [CN_CARD_VARIANT, AI_CARD_VARIANT];
		const POLL_INTERVAL_MS = 6e4;
		const cardStyle = {
			overflow: "hidden",
			border: "1px solid var(--dsw-alias-border-l2)",
			borderRadius: 10,
			background: "var(--dsw-alias-bg-module-platform)",
			listStyle: "none"
		};
		const headerStyle = {
			boxSizing: "border-box",
			width: "100%",
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 16,
			border: 0,
			padding: "13px 14px",
			background: "transparent",
			color: "var(--dsw-alias-label-primary)",
			font: "inherit",
			textAlign: "left",
			cursor: "pointer"
		};
		const headTextStyle = {
			display: "flex",
			minWidth: 0,
			flexDirection: "column",
			gap: 3
		};
		const nameStyle = {
			fontSize: 14,
			lineHeight: "20px",
			fontWeight: 600
		};
		const descriptionStyle = {
			fontSize: 13,
			lineHeight: "18px",
			color: "var(--dsw-alias-label-tertiary)"
		};
		const chevronStyle = {
			flex: "0 0 auto",
			fontSize: 18,
			lineHeight: 1,
			transition: "transform 120ms ease"
		};
		const cardBodyStyle = {
			borderTop: "1px solid var(--dsw-alias-border-l2)",
			padding: "16px 14px 18px"
		};
		const bodyStyle = {
			margin: 0,
			fontSize: 14,
			lineHeight: "22px",
			color: "var(--dsw-alias-label-secondary)"
		};
		const rowStyle = {
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			flexWrap: "wrap",
			gap: 12
		};
		const statusStyle = {
			display: "flex",
			alignItems: "center",
			gap: 9,
			fontSize: 15,
			fontWeight: 500,
			color: "var(--dsw-alias-label-primary)"
		};
		const buttonStyle$1 = {
			boxSizing: "border-box",
			minHeight: 34,
			padding: "6px 14px",
			border: "1px solid var(--dsw-alias-border-l2)",
			borderRadius: 18,
			background: "var(--dsw-alias-bg-layer-1)",
			color: "var(--dsw-alias-label-primary)",
			font: "inherit",
			fontSize: 14,
			cursor: "pointer"
		};
		const errorStyle = {
			...bodyStyle,
			color: "var(--dsw-alias-state-error-primary)"
		};
		const quotaListStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 18,
			paddingTop: 2
		};
		const quotaGroupStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 10
		};
		const quotaTitleStyle = {
			margin: 0,
			fontSize: 14,
			lineHeight: "20px",
			fontWeight: 600,
			color: "var(--dsw-alias-label-primary)"
		};
		const quotaLabelStyle = {
			display: "flex",
			justifyContent: "space-between",
			gap: 12,
			fontSize: 13,
			lineHeight: "20px",
			color: "var(--dsw-alias-label-secondary)"
		};
		const modelBadgeStyle = {
			display: "flex",
			alignItems: "center",
			gap: 6,
			flexWrap: "wrap"
		};
		const modelOfferStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 2
		};
		const modelRateStyle = {
			fontSize: 12,
			lineHeight: "18px",
			color: "var(--dsw-alias-label-tertiary)"
		};
		const contextPreferenceStyle = {
			display: "flex",
			alignItems: "flex-start",
			gap: 9,
			padding: "10px 12px",
			border: "1px solid var(--dsw-alias-border-l2)",
			borderRadius: 8,
			color: "var(--dsw-alias-label-primary)",
			fontSize: 13,
			lineHeight: "20px"
		};
		const contextPreferenceCopyStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 2
		};
		/**
		* Left half of one merged context/visibility row: the visibility checkbox (when
		* the account has one) beside the model's name and rate. Kept as a flex span so
		* the capacity column stays flush right no matter how long the name runs.
		*/
		const contextRowMainStyle = {
			display: "flex",
			alignItems: "center",
			gap: 9,
			minWidth: 0
		};
		const modelBadgeChipStyle = {
			padding: "1px 8px",
			borderRadius: 999,
			fontSize: 11,
			lineHeight: "18px",
			background: "var(--dsw-alias-state-success-subtle, rgba(34, 160, 107, 0.12))",
			color: "var(--dsw-alias-state-success-primary, #22a06b)"
		};
		/**
		* Localize an upstream promotional badge label, with an unknown-badge fallback.
		*
		* The CN catalog spells badges in Chinese (`限时免费`, `夜间折扣`); the
		* international document's `modelPromotions` carries English (`Free now`). Both
		* are mapped so the same promotion reads consistently in either UI language,
		* and anything else passes through verbatim — an unrecognized badge is still
		* information the upstream chose to show.
		*/
		function modelBadgeLabel(badge, t) {
			if (badge === "限时免费") return t("badgeLimitedFree");
			if (badge === "夜间折扣") return t("badgeNightDiscount");
			if (badge === "Free now") return t("badgeFreeNow");
			return badge;
		}
		const progressTrackStyle = {
			height: 8,
			overflow: "hidden",
			borderRadius: 999,
			background: "var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.08))"
		};
		/**
		* Inline confirmation box for a paid detection. Replaces the previous
		* `window.confirm`: the decision is one line plus two buttons, and a modal
		* alert for that is heavier than the action it guards.
		*/
		const confirmBoxStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 10,
			padding: "10px 12px",
			border: "1px solid var(--dsw-alias-border-l2)",
			borderRadius: 8,
			background: "var(--dsw-alias-bg-layer-1)"
		};
		const confirmRowStyle$1 = {
			display: "flex",
			justifyContent: "flex-end",
			gap: 8
		};
		/** One probeable model's row: name on the left, state and action on the right. */
		const probeRowStyle = {
			display: "flex",
			alignItems: "center",
			justifyContent: "space-between",
			gap: 12
		};
		const probeRowEndStyle = {
			display: "inline-flex",
			alignItems: "center",
			gap: 8,
			flex: "0 0 auto"
		};
		/**
		* Tab strip for the card body. Kept visually light — a full pill would compete
		* with the section headings, and the card is already the densest surface the
		* plugin owns.
		*/
		const tabBarStyle = {
			display: "flex",
			gap: 4,
			marginTop: 4,
			borderBottom: "1px solid var(--dsw-alias-border-l2)"
		};
		const tabStyle = {
			padding: "6px 12px",
			border: 0,
			borderBottom: "2px solid transparent",
			background: "transparent",
			color: "var(--dsw-alias-label-tertiary)",
			font: "inherit",
			fontSize: 13,
			lineHeight: "20px",
			cursor: "pointer"
		};
		const tabActiveStyle = {
			borderBottom: "2px solid var(--dsw-alias-brand-primary)",
			color: "var(--dsw-alias-label-primary)",
			fontWeight: 600
		};
		const tabPanelStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 18,
			paddingTop: 16
		};
		/**
		* Primary action of the inline confirmation. Fill and text colour come from the
		* theme as a pair: `brand-primary` is a light accent here, so pairing it with a
		* hardcoded white would render white-on-white.
		*/
		const primaryButtonStyle$1 = {
			...buttonStyle$1,
			border: "1px solid var(--dsw-alias-button-primary-fill)",
			background: "var(--dsw-alias-button-primary-fill)",
			color: "var(--dsw-alias-label-primary-foreground)"
		};
		function progressFillStyle(percent) {
			return {
				width: `${Math.max(0, Math.min(100, percent))}%`,
				height: "100%",
				borderRadius: "inherit",
				background: "var(--dsw-alias-brand-primary, #1677ff)"
			};
		}
		/**
		* Status dot colour. Takes `'loading'` as well as the document's own states:
		* before the first response the card knows nothing about the account, so it must
		* not borrow the signed-out grey — that would read as "nothing is wrong, nobody
		* is signed in" when the truth is "not read yet".
		*/
		function dotStyle(status) {
			return {
				width: 9,
				height: 9,
				borderRadius: "50%",
				flex: "0 0 auto",
				background: status === "signed-in" ? "var(--dsw-alias-state-success-primary, #22a06b)" : status === "error" ? "var(--dsw-alias-state-error-primary, #d92d20)" : "var(--dsw-alias-label-dimmed, #9aa0a6)"
			};
		}
		function formatNumber(value) {
			return new Intl.NumberFormat(void 0).format(value);
		}
		function formatTime(ms) {
			return new Intl.DateTimeFormat(void 0, {
				dateStyle: "medium",
				timeStyle: "short"
			}).format(new Date(ms));
		}
		function formatCycleReset(time) {
			const parsed = Date.parse(time);
			if (!Number.isNaN(parsed)) return formatTime(parsed);
			return time;
		}
		/**
		* One billing package as a labeled progress bar.
		*
		* A package whose allowance the upstream never reported (`size` not positive)
		* has no percentage to state. It must not fall back to 100%: the plugin would be
		* claiming a full quota it knows nothing about, which is the opposite of the
		* honest "remaining N" line printed below it. Unknown size therefore renders the
		* percent slot as unknown copy and an unfilled, indeterminate track.
		*/
		function CreditBar({ label, remain, size, unlimited, t }) {
			if (unlimited === true) {
				const quotaText = t("unlimitedQuota");
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					style: quotaGroupStyle,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: quotaLabelStyle,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: quotaText })]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							style: progressTrackStyle,
							role: "progressbar",
							"aria-label": label,
							"aria-valuetext": quotaText
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							style: bodyStyle,
							children: quotaText
						})
					]
				});
			}
			const sizeKnown = size > 0;
			const detail = sizeKnown ? t("exactRemaining", {
				remain: formatNumber(remain),
				size: formatNumber(size)
			}) : t("creditPackageUnknownSize", { remain: formatNumber(remain) });
			const percent = sizeKnown ? remain / size * 100 : void 0;
			const display = percent === void 0 ? t("percentUnknown") : t("percentRemaining", { percent: new Intl.NumberFormat(void 0, { maximumFractionDigits: 1 }).format(percent) });
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: quotaGroupStyle,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						style: quotaLabelStyle,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: display })]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: progressTrackStyle,
						role: "progressbar",
						"aria-label": label,
						...percent === void 0 ? { "aria-valuetext": detail } : {
							"aria-valuemin": 0,
							"aria-valuemax": 100,
							"aria-valuenow": percent
						},
						children: percent === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", { style: progressFillStyle(percent) })
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: bodyStyle,
						children: detail
					})
				]
			});
		}
		/**
		* One model offer row: name, promotional badges, and the billing rate.
		*
		* The rate sits under the name rather than beside it because the row already
		* spends its horizontal budget on badges; stacking keeps long model names and
		* several badges from squeezing the rate into an ellipsis.
		*/
		function ModelOfferRow({ model, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: modelOfferStyle,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					style: quotaLabelStyle,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: model.name }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
						style: modelBadgeStyle,
						children: [model.badges?.map((badge) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							style: modelBadgeChipStyle,
							children: modelBadgeLabel(badge, t)
						}, badge)), model.free === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							style: modelBadgeChipStyle,
							children: t("freeModel")
						}) : null]
					})]
				}), model.credits === void 0 ? model.rateUnknown === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					style: modelRateStyle,
					children: t("rateUnknown")
				}) : null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					style: modelRateStyle,
					children: t("rate", { rate: model.credits })
				})]
			});
		}
		/**
		* Context window and model visibility, one row per catalog model.
		*
		* The list is driven by the full current catalog, not by context metadata:
		* hiding a model is a statement about the picker, and a model without a
		* declared window is still hideable — its row just shows an em dash where the
		* capacity would be. Rows with a window keep the original ordering (largest
		* first); rows without one trail at the end in catalog order.
		*
		* Each row is one <label>, so the checkbox is named by its row without a
		* duplicated aria string. The checkbox state comes from the status document
		* only — no optimistic flip — so a save that fails leaves the box where the
		* host's truth says it is, next to the failure notice `control` records.
		* Checkboxes render only when the document carries a visibility section (a
		* signed-in account with a stable user id); a uid-less credential shows the
		* plain capacity list rather than editing a bucket every such account would
		* share.
		*
		* Purely a report of the upstream's own numbers otherwise. The plugin offers
		* no tier picker: the CN catalog declares one capacity per model and publishes
		* no alternatives, so a menu there would mean inventing client-side policy.
		* The international document does declare alternatives (`supportedLengths`),
		* and they are shown as a secondary figure rather than merged into one number —
		* the default is the budget actually requested, while the larger value is a
		* ceiling the upstream would accept.
		*/
		function ContextTable({ models, t, useMaximumContextWindow, contextPreferenceDisabled, onUseMaximumContextWindow, visibility, visibilityControlsDisabled, visibilityToggling, onVisibilityToggle }) {
			const rows = [...models ?? []].sort((a, b) => {
				if (a.contextWindow === void 0) return b.contextWindow === void 0 ? 0 : 1;
				if (b.contextWindow === void 0) return -1;
				return b.contextWindow - a.contextWindow;
			});
			const canSelectMaximum = rows.some((model) => model.maxContextWindow !== void 0 && model.maxContextWindow > (model.defaultContextWindow ?? model.contextWindow ?? 0));
			const showPreference = onUseMaximumContextWindow !== void 0 && (canSelectMaximum || useMaximumContextWindow === true);
			if (rows.length === 0 && !showPreference) return null;
			const hidden = new Set(visibility?.disabled ?? []);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: quotaListStyle,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
						style: quotaTitleStyle,
						children: t("contextHeading")
					}),
					showPreference && onUseMaximumContextWindow !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						style: contextPreferenceStyle,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "checkbox",
							checked: useMaximumContextWindow === true,
							disabled: contextPreferenceDisabled,
							onChange: (event) => {
								onUseMaximumContextWindow(event.currentTarget.checked);
							}
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							style: contextPreferenceCopyStyle,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("useMaximumContextWindow") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								style: modelRateStyle,
								children: t("useMaximumContextWindowHint")
							})]
						})]
					}) : null,
					visibility === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: bodyStyle,
						children: t("visibilityIntro")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: quotaGroupStyle,
						children: rows.map((model) => {
							const capacity = model.contextWindow;
							const alternative = capacity !== void 0 && model.maxContextWindow !== void 0 && model.maxContextWindow > capacity ? model.maxContextWindow : void 0;
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								style: quotaLabelStyle,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									style: contextRowMainStyle,
									children: [visibility === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "checkbox",
										checked: !hidden.has(model.id),
										disabled: visibilityControlsDisabled || visibilityToggling.has(model.id),
										onChange: (event) => {
											onVisibilityToggle?.(model.id, event.currentTarget.checked);
										}
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										style: modelOfferStyle,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											style: modelBadgeStyle,
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: model.name }),
												model.badges?.map((badge) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													style: modelBadgeChipStyle,
													children: modelBadgeLabel(badge, t)
												}, badge)),
												model.free === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													style: modelBadgeChipStyle,
													children: t("freeModel")
												}) : null
											]
										}), model.credits === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											style: modelRateStyle,
											children: model.credits
										})]
									})]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									style: modelOfferStyle,
									children: [capacity === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: modelRateStyle,
										"aria-label": t("contextUnknown"),
										children: "—"
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: { textAlign: "right" },
										children: formatTokens(capacity)
									}), alternative !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: modelRateStyle,
										children: t("contextUpTo", { size: formatTokens(alternative) })
									}) : capacity !== void 0 && model.defaultContextWindow !== void 0 && model.defaultContextWindow < capacity ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: modelRateStyle,
										children: t("contextDefault", { size: formatTokens(model.defaultContextWindow) })
									}) : null]
								})]
							}, model.id);
						})
					})
				]
			});
		}
		/**
		* Compact token count for display: the catalog's own round numbers (`200000`,
		* `1000000`) read better as `200K` / `1M`, and no precision is lost because
		* these values are always whole thousands.
		*/
		function formatTokens(tokens) {
			if (tokens >= 1e6 && tokens % 1e6 === 0) return `${tokens / 1e6}M`;
			if (tokens >= 1e3 && tokens % 1e3 === 0) return `${tokens / 1e3}K`;
			return String(tokens);
		}
		/**
		* Reasoning-effort detection section: consent switches, per-model detection,
		* and the recorded observations.
		*
		* Two deliberate UX rules from the plan (§3.1, §3.2):
		* - the confirmation is shown *before* any request, and its copy states the
		*   credit caveat;
		* - a `non-validating` result is presented as an observation about the
		*   parameter ("this model does not check it"), never as a statement that a
		*   level is unsupported.
		*/
		function ProbeSection({ probe, models, t, onDetect, onClear, busy }) {
			const [pending, setPending] = (0, react.useState)();
			const [runningModel, setRunningModel] = (0, react.useState)();
			(0, react.useEffect)(() => {
				if (pending !== void 0 && !probe.candidates.includes(pending)) setPending(void 0);
			}, [pending, probe.candidates]);
			const runningArmed = (0, react.useRef)(false);
			(0, react.useEffect)(() => {
				if (runningModel === void 0) return;
				if (busy || probe.running) {
					runningArmed.current = true;
					return;
				}
				if (!runningArmed.current) return;
				runningArmed.current = false;
				setRunningModel(void 0);
			}, [
				runningModel,
				busy,
				probe.running
			]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: quotaListStyle,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
						style: quotaTitleStyle,
						children: t("probeHeading")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: bodyStyle,
						children: t("probeIntro")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: bodyStyle,
						children: t("probeConsentHint")
					}),
					probe.running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: bodyStyle,
						children: t("probeRunningGeneric")
					}) : null,
					probe.candidates.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						style: bodyStyle,
						children: t("probeResultEmpty")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						style: quotaGroupStyle,
						children: probe.candidates.map((id) => {
							const result = probe.results.find((entry) => entry.id === id);
							const name = models?.find((model) => model.id === id)?.name ?? result?.name ?? id;
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: modelOfferStyle,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: probeRowStyle,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: name }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											style: probeRowEndStyle,
											children: [result === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												style: modelBadgeChipStyle,
												children: result.validation === "validating" && result.efforts.length > 0 ? result.efforts.join(" / ") : t(result.validation === "non-validating" ? "probeResultNotValidating" : "probeResultUnknown")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: buttonStyle$1,
												disabled: probe.running || busy,
												onClick: () => {
													setPending(id);
												},
												children: runningModel === id ? t("probeRunning", { model: name }) : t(result === void 0 ? "probeStart" : "probeRedetect")
											})]
										})]
									}),
									result === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										style: modelRateStyle,
										children: t("probeResultAt", { time: formatTime(result.probedAt) })
									}),
									pending === id ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: confirmBoxStyle,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											style: bodyStyle,
											children: t("probeConfirmBody", { model: name })
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											style: confirmRowStyle$1,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: buttonStyle$1,
												onClick: () => {
													setPending(void 0);
												},
												children: t("cancel")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												style: primaryButtonStyle$1,
												disabled: probe.running || busy,
												onClick: () => {
													setRunningModel(id);
													setPending(void 0);
													onDetect(id);
												},
												children: t("probeConfirmAction")
											})]
										})]
									}) : null
								]
							}, id);
						})
					}),
					probe.results.length === 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						style: buttonStyle$1,
						disabled: busy,
						onClick: () => {
							onClear();
						},
						children: t("probeClear")
					})
				]
			});
		}
		/** Render WorkBuddy sign-in state and credit as one expandable card. */
		function WorkBuddyPluginCard({ t, variant = CN_CARD_VARIANT }) {
			if (t === void 0) throw new Error("WorkBuddy plugin card requires its translation function");
			const [open, setOpen] = (0, react.useState)(false);
			/**
			* The document to render. `undefined` means *not read yet*, which is a
			* distinct state from "signed out": seeding this with a signed-out document
			* told an already-signed-in user they were signed out for the whole first
			* round trip (and forever, if the read never settled).
			*/
			const [status, setStatus] = (0, react.useState)();
			/**
			* Whether the last **successful** read found a usable credential.
			*
			* Kept apart from `status` because the poll's liveness must depend on what the
			* account actually is, not on what the card last displayed: a failed read
			* leaves this untouched, so a transient failure cannot disarm the interval,
			* while a genuine signed-out answer still stops it.
			*
			* `undefined` therefore means "no successful read yet", which is also the
			* condition that decides whether a failed read has anything to preserve.
			*/
			const [signedIn, setSignedIn] = (0, react.useState)();
			/**
			* Why the most recent read failed, when it did. Rendered as a notice beside
			* whatever document is still on screen, rather than replacing it.
			*/
			const [readFailure, setReadFailure] = (0, react.useState)();
			const [busy, setBusy] = (0, react.useState)(false);
			/**
			* The model ids whose visibility writes are in flight, empty when none are.
			* Deliberately NOT the card-wide `busy` (that flag drives the Refresh
			* buttons' labels, which must not claim a refresh the user never pressed)
			* and deliberately per-row rather than whole-list: a visibility write only
			* adds or removes one model's id, so the rows are independent — locking
			* every checkbox for one row's write made the whole list visibly blink for
			* no correctness gain. A set, because two writes can be open at once when
			* the user moves down the list; only the rows being written lock.
			*/
			const [togglingModels, setTogglingModels] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			const [tab, setTab] = (0, react.useState)("status");
			const mounted = (0, react.useRef)(true);
			/**
			* Identity of the newest read that may write. Assigned when a read *starts*,
			* so a response is superseded by anything begun after it — "the response whose
			* request started last wins". Without this, a slow poll begun before a manual
			* action could settle after the action's own refresh and restore the older
			* document.
			*/
			const readSeq = (0, react.useRef)(0);
			/** Manual requests in flight, so unmount can abort them like the poll's. */
			const manualControllers = (0, react.useRef)(/* @__PURE__ */ new Set());
			(0, react.useEffect)(() => {
				mounted.current = true;
				return () => {
					mounted.current = false;
					for (const controller of manualControllers.current) controller.abort();
					manualControllers.current.clear();
				};
			}, []);
			/** Register a manual request's controller so unmount aborts it. */
			const trackController = (0, react.useCallback)(() => {
				const controller = new AbortController();
				manualControllers.current.add(controller);
				return controller;
			}, []);
			/**
			* Read the status document and apply it under the two policies the card's
			* correctness rests on:
			*
			* - a non-document body (empty, `null`, a non-JSON page) is a failed read, not
			*   something to store and then dereference in the render;
			* - a failed read never discards a document already on screen. It is recorded
			*   and shown as a notice beside that document; only when nothing has been
			*   read yet does the failure itself become the rendered state.
			*
			* Returns whether this read produced the current document.
			*/
			const refresh = (0, react.useCallback)(async (signal) => {
				const seq = ++readSeq.current;
				const current = () => mounted.current && signal?.aborted !== true && seq === readSeq.current;
				try {
					const response = await fetch(variant.statusPath, {
						headers: { accept: "application/json" },
						credentials: "same-origin",
						...signal === void 0 ? {} : { signal }
					});
					const value = await response.json().catch(() => void 0);
					if (!response.ok) throw new Error(`HTTP ${response.status}`);
					if (!isWorkBuddyWebStatus(value)) throw new Error(t("statusResponseInvalid"));
					if (!current()) return false;
					setStatus(value);
					if (value.status === "signed-in") setSignedIn(true);
					else if (value.status === "signed-out") setSignedIn(false);
					setReadFailure(void 0);
					return true;
				} catch (error) {
					const message = error instanceof Error ? error.message : t("requestFailed");
					if (current()) {
						setReadFailure(message);
						setStatus((previous) => previous === void 0 ? {
							status: "error",
							message
						} : previous);
					}
					return false;
				}
			}, [t, variant.statusPath]);
			(0, react.useEffect)(() => {
				if (!open) return;
				const controller = new AbortController();
				refresh(controller.signal);
				return () => {
					controller.abort();
				};
			}, [open, refresh]);
			(0, react.useEffect)(() => {
				if (!open || signedIn === false) return;
				const controller = new AbortController();
				let lastVisAt = 0;
				const timer = window.setInterval(() => {
					if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
					refresh(controller.signal);
				}, POLL_INTERVAL_MS);
				const onVis = () => {
					if (typeof document === "undefined" || document.visibilityState !== "visible") return;
					const now = Date.now();
					if (now - lastVisAt < 15e3) return;
					lastVisAt = now;
					refresh(controller.signal);
				};
				if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
					document.addEventListener("visibilitychange", onVis);
				}
				return () => {
					window.clearInterval(timer);
					if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
						document.removeEventListener("visibilitychange", onVis);
					}
					controller.abort();
				};
			}, [
				open,
				refresh,
				signedIn
			]);
			const manualRefresh = async () => {
				setBusy(true);
				const controller = trackController();
				try {
					await refresh(controller.signal);
				} finally {
					manualControllers.current.delete(controller);
					if (mounted.current) setBusy(false);
				}
			};
			/**
			* Ask the host to re-read the credential and re-fetch this variant's catalog.
			*
			* Shares the probe route's key and guards: it is a write that spends an
			* upstream request, so it does not belong on the read-only status GET. A
			* failure is surfaced through the refreshed document's `catalog.error` rather
			* than thrown away, so the reason survives the round trip.
			*/
			const refreshModels = (0, react.useCallback)(async () => {
				const key = status?.status === "signed-in" ? status.probeKey : void 0;
				if (key === void 0) return;
				setBusy(true);
				const controller = trackController();
				try {
					try {
						const response = await fetch(variant.probePath, {
							method: "POST",
							headers: {
								"Content-Type": "application/json",
								"X-WorkBuddy-Probe-Key": key
							},
							credentials: "same-origin",
							signal: controller.signal,
							body: JSON.stringify({ action: "refresh" })
						});
						if (!response.ok) throw new Error(`HTTP ${response.status}`);
					} catch (error) {
						if (mounted.current && controller.signal.aborted !== true) setReadFailure(error instanceof Error ? error.message : t("requestFailed"));
						return;
					}
					await refresh(controller.signal);
				} finally {
					manualControllers.current.delete(controller);
					if (mounted.current) setBusy(false);
				}
			}, [
				refresh,
				status,
				t,
				trackController,
				variant.probePath
			]);
			/**
			* Run one control action and refresh the card's state afterwards.
			*
			* The key travels in a header, not the body: it authorizes the write, and
			* the host never accepts a prompt, a sentinel, or a model outside its own
			* catalog from here.
			*/
			const control = (0, react.useCallback)(async (action) => {
				const key = status?.status === "signed-in" ? status.probeKey : void 0;
				if (key === void 0) return;
				const visibility = action.action === "set-model-visibility";
				if (visibility) setTogglingModels((previous) => new Set(previous).add(action.model));
				else setBusy(true);
				const controller = trackController();
				try {
					const response = await fetch(variant.probePath, {
						method: "POST",
						headers: {
							"Content-Type": "application/json",
							"X-Workbuddy-Probe-Key": key
						},
						credentials: "same-origin",
						signal: controller.signal,
						body: JSON.stringify(action)
					});
					const value = await response.json().catch(() => void 0);
					if (!response.ok) {
						const message = typeof value === "object" && value !== null && "error" in value ? String(value["error"]) : `HTTP ${response.status}`;
						throw new Error(message);
					}
					if ((action.action === "set-maximum-context-window" || action.action === "set-model-visibility") && (typeof value !== "object" || value === null || value["state"] !== "updated")) {
						const state = typeof value === "object" && value !== null ? value["state"] : void 0;
						if (action.action === "set-model-visibility" && state === "stale-account") {
							await refresh(controller.signal);
							throw new Error(t("visibilityStaleAccount"));
						}
						const reason = typeof value === "object" && value !== null && "reason" in value ? String(value["reason"]) : t("requestFailed");
						throw new Error(reason);
					}
					await refresh(controller.signal);
				} catch (error) {
					if (mounted.current && controller.signal.aborted !== true) setReadFailure(error instanceof Error ? error.message : t("requestFailed"));
				} finally {
					manualControllers.current.delete(controller);
					if (!mounted.current) return;
					if (visibility) setTogglingModels((previous) => {
						const next = new Set(previous);
						next.delete(action.model);
						return next;
					});
					else setBusy(false);
				}
			}, [
				refresh,
				status,
				t,
				trackController,
				variant.probePath
			]);
			/**
			* Start a detection. Confirmation happens inline in the section, so this is
			* only ever called after the user has already agreed.
			*/
			const confirmDetect = (0, react.useCallback)((modelId) => {
				control({
					action: "probe",
					model: modelId
				});
			}, [control]);
			const title = t(variant.titleKey);
			const label = status === void 0 ? t("loading") : status.status === "signed-in" ? status.nickname === void 0 ? t("signedInAs", { nickname: "" }).trimEnd().replace(/[:：]$/, "") : t("signedInAs", { nickname: status.nickname }) : status.status === "error" ? t("requestFailed") : t("signedOut");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
				className: "dshc-surface", style: cardStyle,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					style: headerStyle,
					"aria-expanded": open,
					"aria-label": `${t(open ? "collapse" : "expand")}: ${title}`,
					onClick: () => {
						setOpen(!open);
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
						style: headTextStyle,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							style: nameStyle,
							children: title
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							style: descriptionStyle,
							children: t(variant.introKey)
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						"aria-hidden": "true",
						style: {
							...chevronStyle,
							transform: open ? "rotate(180deg)" : "none"
						},
						children: "⌄"
					})]
				}), open ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					style: cardBodyStyle,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
							style: quotaTitleStyle,
							children: t("accountHeading")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							style: rowStyle,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: statusStyle,
								role: "status",
								"aria-busy": status === void 0,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									"aria-hidden": "true",
									style: dotStyle(status === void 0 ? "loading" : status.status)
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label })]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								style: buttonStyle$1,
								disabled: busy,
								onClick: () => {
									manualRefresh();
								},
								children: busy ? t("refreshing") : t("refresh")
							})]
						}),
						readFailure === void 0 || signedIn === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							style: errorStyle,
							children: t("statusRefreshFailed", { message: readFailure })
						}),
						status?.status === "signed-in" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
							status.expiresAt === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								style: bodyStyle,
								children: t("accessTokenExpires", { time: formatTime(status.expiresAt) })
							}),
							status.catalog === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: rowStyle,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									style: bodyStyle,
									children: [status.catalog.source === "live" && status.catalog.fetchedAt !== void 0 ? t("catalogLive", { time: formatTime(status.catalog.fetchedAt) }) : status.catalog.source === "saved" && status.catalog.fetchedAt !== void 0 ? t("catalogSaved", { time: formatTime(status.catalog.fetchedAt) }) : t("catalogFallback"), status.catalog.appVersion === void 0 ? "" : ` · ${t("catalogAppVersion", { version: status.catalog.appVersion })}`]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									style: buttonStyle$1,
									disabled: busy,
									onClick: () => {
										refreshModels();
									},
									children: busy ? t("refreshingModels") : t("refreshModels")
								})]
							}),
							status.catalog?.error === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								style: errorStyle,
								children: t("catalogError", { message: status.catalog.error })
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								role: "tablist",
								style: tabBarStyle,
								children: [
									"status",
									"context",
									"details"
								].map((id) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									role: "tab",
									"aria-selected": tab === id,
									onClick: () => {
										setTab(id);
									},
									style: {
										...tabStyle,
										...tab === id ? tabActiveStyle : {}
									},
									children: t(id === "status" ? "tabStatus" : id === "context" ? "tabContext" : "tabDetails")
								}, id))
							}),
							tab === "status" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: tabPanelStyle,
								children: [
									status.credits === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										style: quotaListStyle,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											style: rowStyle,
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
												style: quotaTitleStyle,
												children: t("creditsHeading")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												style: bodyStyle,
												children: status.credits.unlimited === true ? t("creditsTotalUnlimited") : t("creditsTotal", { total: formatNumber(status.credits.total) })
											})]
										}), status.credits.cycleResetTime === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											style: descriptionStyle,
											children: t("cycleResetAt", { time: formatCycleReset(status.credits.cycleResetTime) })
										})]
									}),
									status.creditsError === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										style: errorStyle,
										children: t("creditsError", { message: status.creditsError })
									}),
									status.probe === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ProbeSection, {
										probe: status.probe,
										models: status.models,
										t,
										busy,
										onDetect: confirmDetect,
										onClear: () => {
											control({ action: "clear" });
										}
									})
								]
							}) : tab === "context" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								style: tabPanelStyle,
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ContextTable, {
									models: status.models,
									t,
									contextPreferenceDisabled: busy,
									/**
									 * 最大窗口偏好：**只看后端给不给这个字段**，不再按卡片 id 门控。
									 *
									 * 后端只在「国际版槽位 + 能写设置」时下发 `useMaximumContextWindow`
									 * （见 providers/workbuddy/index.js 的 maximumContextWindowField），
									 * 所以这个字段在不在，就是"该不该显示复选框"的完整答案。早先这里
									 * 额外钉了 `variant.id === AI_CARD_VARIANT.id`（= workbuddy2），
									 * 于是 workbuddy4/5 这些国际版槽位即使拿到字段也永远不显示复选框。
									 */
									...status.useMaximumContextWindow !== void 0 ? {
										useMaximumContextWindow: status.useMaximumContextWindow,
										onUseMaximumContextWindow: (enabled) => {
											control({
												action: "set-maximum-context-window",
												enabled
											});
										}
									} : {},
									visibility: status.visibility,
									visibilityControlsDisabled: busy,
									visibilityToggling: togglingModels,
									onVisibilityToggle: (modelId, visible) => {
										control({
											action: "set-model-visibility",
											model: modelId,
											visible,
											account: status.visibility?.account ?? ""
										});
									}
								})
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								style: tabPanelStyle,
								children: [status.credits === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: quotaListStyle,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
										style: quotaTitleStyle,
										children: t("creditsDetailHeading")
									}), status.credits.accounts.filter((account) => account.packageName === "enterprise" || account.remain > 0 || account.unlimited === true).map((account, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CreditBar, {
										label: account.packageName === "enterprise" ? t("packageEnterprise") : account.packageName,
										remain: account.remain,
										size: account.size,
										unlimited: account.unlimited,
										t
									}, `${account.packageName}-${String(index)}`))]
								}), status.models === void 0 || status.models.length === 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									style: quotaListStyle,
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
										style: quotaTitleStyle,
										children: t("modelsHeading")
									}), status.models.filter((model) => model.free === true || (model.badges?.length ?? 0) > 0).map((model) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelOfferRow, {
										model,
										t
									}, model.id))]
								})]
							})
						] }) : null,
						status?.status === "signed-out" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							style: status.reason === void 0 ? bodyStyle : errorStyle,
							children: status.reason ?? t(variant.signedOutKey)
						}) : null,
						status?.status === "error" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							style: errorStyle,
							children: status.message
						}) : null
					]
				}) : null]
			});
		}
		//#endregion
		/**
		* [本地补丁 2026-09-23] composer 下方的一行：渠道 / 倍率 / 积分余量 + 签到。
		*
		* 动机：这些信息原本跟在 model.name 后缀里（宿主侧 withCatalogDisplay），
		* 而 DSH 核心 composer 底部行 .uV2eYG_row 是 flex-wrap:wrap、右组
		* .uV2eYG_trailing 又是 flex:none 不可收缩 —— 长模型名会把整组挤到第二行。
		* 本地已停用那个后缀（宿主 displaySuffix 直接返回 undefined），座位只留短名，
		* 这三项改在此处渲染（conversation.composer.dock 槽）。
		*
		* 刷新策略：宿主对该状态接口不做缓存，每次请求都会实时打一次 WorkBuddy
		* 账单接口。这一行是装饰信息，所以只在挂载 / 获得焦点 / 标签页重新可见时
		* 拉，5 分钟做底，隐藏时不拉。
		*
		* 还原：从 ~/.dsh/dsh-patch-backups/ 取回 client.js.<时间戳>.orig。
		*/
		/** 装饰行的兑底刷新间隔（毫秒）：5 分钟。 */
		const META_REFRESH_MS = 3e5;
		/** 焦点/可见性抖动保护：30 秒内不重复拉。 */
		const META_MIN_GAP_MS = 3e4;
		/** 当天已签到的记忆（`${account}:${day}`）：模块级，跨重挂载保留。 */
		const checkedInByDay = /* @__PURE__ */ new Map();
		const metaLineStyle = {
			color: "var(--dsw-alias-label-tertiary)",
			textAlign: "right",
			width: "100%",
			paddingRight: "8px",
			fontSize: "12px",
			lineHeight: "18px",
			fontVariantNumeric: "tabular-nums",
			whiteSpace: "nowrap",
			overflow: "hidden",
			textOverflow: "ellipsis"
		};
		const metaCheckinButtonStyle = {
			font: "inherit",
			color: "var(--dsw-alias-state-business-primary)",
			background: "0 0",
			border: "none",
			cursor: "pointer",
			padding: "0 2px"
		};
		const metaCheckinDoneStyle = {
			color: "var(--dsw-alias-state-success-primary)"
		};
		/** 本地日期串（YYYY-MM-DD），用作"今天"的键。 */
		function localDayKey() {
			const now = /* @__PURE__ */ new Date();
			return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
		}
		const EMPTY_WORKBUDDY_DIRECTORY = {
			subscribe: () => () => {},
			getSnapshot: () => ({ current: void 0 })
		};
		function WorkBuddyMetaLine({ directory, t }) {
			const safeDir = directory && typeof directory.subscribe === "function" && typeof directory.getSnapshot === "function" ? directory : EMPTY_WORKBUDDY_DIRECTORY;
			const subscribe = (0, react.useCallback)((listener) => safeDir.subscribe(listener), [safeDir]);
			const snapshot = (0, react.useCallback)(() => safeDir.getSnapshot(), [safeDir]);
			const selection = useExternalStoreCompat(react, subscribe, snapshot).current;
			const variant = selection == null ? void 0 : CARD_VARIANTS.find((card) => card.id === selection.provider);
			const statusPath = variant === void 0 ? void 0 : variant.statusPath;
			const [status, setStatus] = (0, react.useState)();
			const [claim, setClaim] = (0, react.useState)("idle");
			const [claimNote, setClaimNote] = (0, react.useState)();
			const loadRef = (0, react.useRef)();
			const aliveRef = (0, react.useRef)(true);
			const checkinCtrlRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
					if (checkinCtrlRef.current !== null) checkinCtrlRef.current.abort();
				};
			}, []);
			(0, react.useEffect)(() => {
				if (statusPath === void 0) return;
				let alive = true;
				let lastAt = 0;
				const controller = new AbortController();
				const load = async (force) => {
					if (!force) {
						if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
						if (Date.now() - lastAt < META_MIN_GAP_MS) return;
					}
					lastAt = Date.now();
					try {
						const response = await fetch(statusPath, {
							credentials: "same-origin",
							headers: { accept: "application/json" },
							signal: controller.signal
						});
						if (!response.ok) return;
						const value = await response.json().catch(() => void 0);
						if (alive && !controller.signal.aborted && isWorkBuddyWebStatus(value)) setStatus(value);
					} catch {
						/* 只读装饰：失败静默，绝不影响输入 */
					}
				};
				loadRef.current = load;
				const onFocus = () => {
					void load(false);
				};
				const onVisibility = () => {
					if (document.visibilityState === "visible") void load(false);
				};
				void load(true);
				const timer = window.setInterval(() => {
					void load(false);
				}, META_REFRESH_MS);
				window.addEventListener("focus", onFocus);
				document.addEventListener("visibilitychange", onVisibility);
				return () => {
					alive = false;
					controller.abort();
					window.clearInterval(timer);
					window.removeEventListener("focus", onFocus);
					document.removeEventListener("visibilitychange", onVisibility);
					loadRef.current = void 0;
				};
			}, [statusPath]);
			/** 账号 + 今天 = 签到记忆的键；换账号或跨天自动重置。 */
			const account = status?.visibility?.account ?? status?.nickname;
			const dayKey = account === void 0 ? void 0 : `${account}:${localDayKey()}`;
			(0, react.useEffect)(() => {
				if (dayKey === void 0) return;
				setClaim(checkedInByDay.has(dayKey) ? "done" : "idle");
				setClaimNote(void 0);
			}, [dayKey]);
			if (variant === void 0 || selection == null) return null;
			const checkinPath = statusPath === void 0 ? void 0 : `${statusPath.slice(0, -"/status".length)}/checkin`;
			const entry = status?.models?.find((model) => model.id === selection.model);
			const rate = entry?.credits === void 0 ? "—" : entry.credits;
			const credits = status?.credits === void 0 ? "—" : status.credits.unlimited === true ? t("unlimitedQuota") : formatNumber(status.credits.total);
			const onCheckin = async () => {
				if (checkinPath === void 0 || claim === "busy") return;
				if (checkinCtrlRef.current !== null) checkinCtrlRef.current.abort();
				const ctrl = new AbortController();
				checkinCtrlRef.current = ctrl;
				const to = setTimeout(() => ctrl.abort(), 25000);
				setClaim("busy");
				setClaimNote(void 0);
				try {
					const response = await fetch(checkinPath, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json" },
						signal: ctrl.signal
					});
					const body = await response.json().catch(() => void 0);
					if (!aliveRef.current) return;
					const state = body?.state;
					if (state === "claimed" || state === "already-claimed") {
						setClaim("done");
						// ux-v46：成功也要把插件给的 note 透出来（「余额未增加 / 未校验到账」都只在 note 里）。
						if (typeof body?.note === "string" && body.note !== "") setClaimNote(body.note);
						if (dayKey !== void 0) checkedInByDay.set(dayKey, true);
						if (loadRef.current !== void 0) void loadRef.current(true);
					} else {
						setClaim("failed");
						setClaimNote(typeof body?.message === "string" && body.message !== "" ? body.message : `HTTP ${response.status}`);
					}
				} catch (error) {
					if (!aliveRef.current) return;
					setClaim("failed");
					setClaimNote(error instanceof Error ? error.message : String(error));
				} finally {
					clearTimeout(to);
					if (checkinCtrlRef.current === ctrl) checkinCtrlRef.current = null;
				}
			};
			const checkinTitle = claim === "failed" && claimNote !== void 0
				? t("checkinFailed", { message: claimNote })
				: claimNote !== void 0 ? claimNote : t("checkinHint");
			const checkinNode = claim === "done"
				? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					key: "checkin",
					style: metaCheckinDoneStyle,
					title: checkinTitle,
					children: ["✓ ", t("checkinDone")]
				})
				: claim === "busy"
					? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						key: "checkin",
						style: metaCheckinDoneStyle,
						children: t("checkinBusy")
					})
					: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						key: "checkin",
						type: "button",
						style: metaCheckinButtonStyle,
						title: checkinTitle,
						onClick: onCheckin,
						children: claim === "failed" ? t("checkinRetry") : t("checkinAction")
					});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				style: metaLineStyle,
				title: `${selection.provider}/${selection.model}`,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						key: "meta",
						children: t("metaLine", {
							channel: selection.provider,
							rate,
							credits
						})
					}),
					" · ",
					checkinNode
				]
			});
		}
		//#region src/client/WorkBuddyConfigPage.tsx
		/**
		* The cards' list; the page supplies no other chrome. A semantic `<ul>` —
		* each card below is an `<li>` — with the user-agent list defaults cleared so
		* only the column/gap rhythm remains, keeping the layout identical to the
		* flex column it replaced while giving the page real list semantics.
		*/
		const pageStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 12,
			listStyle: "none",
			margin: 0,
			padding: 0
		};
		/**
		* Render the bundle's configuration: one status card per WorkBuddy variant.
		*
		* Both variants share one page. DSH 0.1.6 replaced the settings section's
		* keyed `settings.plugin.item` slot — dispatched once per served settings
		* namespace, which is why the two variants used to be two cards — with the
		* Plugins page's `plugins.bundle.config`, keyed by the bundle's package name.
		* A bundle therefore carries exactly one configuration entry, so the cards are
		* stacked here instead of being dispatched separately. (The 0.1.5 settings tab
		* and its two dispatched cards still exist on 0.1.5 hosts; this page only
		* mounts where the Plugins page declares its slot.)
		*/
		function WorkBuddyConfigPage({ view, t }) {
			if (view === "summary") return t("intro");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
				style: pageStyle,
				children: CARD_VARIANTS.map((variant) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(WorkBuddyPluginCard, {
					t,
					variant
				}, variant.id))
			});
		}
		//#endregion
		//#region src/client/locales.ts
		/** Plugin-card copy registered under the settings.workbuddy locale namespace. */
		const en = {
			title: "DSH WorkBuddy Connect",
			intro: "Use the models in the WorkBuddy desktop app directly in DSH — zero configuration, ready out of the box.",
			titleAI: "DSH WorkBuddy AI Connect",
			introAI: "Use the models in the WorkBuddy AI international desktop app directly in DSH — zero configuration, ready out of the box.",
			expand: "Expand",
			collapse: "Collapse",
			loading: "Loading account…",
			signedOut: "Not signed in",
			signedOutHint: "Sign in once in the WorkBuddy desktop app; this plugin follows that sign-in automatically.",
			signedOutHintAI: "Sign in once in the WorkBuddy AI desktop app; this plugin follows that sign-in automatically.",
			title1: "WorkBuddy account 1",
			title2: "WorkBuddy account 2",
			intro1: "Models from WorkBuddy account 1 (set WORKBUDDY1_AUTH_FILE to its credential file).",
			intro2: "Models from WorkBuddy account 2 (set WORKBUDDY2_AUTH_FILE to its credential file).",
			signedOutHint1: "Point WORKBUDDY1_AUTH_FILE at account 1's plaintext credential file.",
			signedOutHint2: "Point WORKBUDDY2_AUTH_FILE at account 2's plaintext credential file.",
			title3: "WorkBuddy Enterprise",
			intro3: "Models from the enterprise WorkBuddy account (set WORKBUDDY3_AUTH_FILE to its credential file). Enterprise credit is read from its own quota endpoint.",
			signedOutHint3: "Point WORKBUDDY3_AUTH_FILE at the enterprise account's plaintext credential file.",
			signedInAs: "Signed in as {nickname}",
			accessTokenExpires: "Access token expires {time} (refresh is automatic)",
			creditsHeading: "Remaining credit",
			metaLine: "Channel {channel} · Rate {rate} · Credit {credits}",
			checkinAction: "Check in",
			checkinBusy: "Checking in…",
			checkinDone: "Checked in",
			checkinRetry: "Retry check-in",
			checkinHint: "Claim today’s check-in credit",
			checkinFailed: "Check-in failed: {message}",
			tabStatus: "Status",
			tabContext: "Context window",
			tabDetails: "Credit details",
			creditsDetailHeading: "By package",
			creditsTotal: "Total: {total}",
			creditsTotalUnlimited: "Total: Unlimited",
			unlimitedQuota: "Unlimited",
			packageEnterprise: "Enterprise quota",
			cycleResetAt: "Resets {time}",
			percentRemaining: "{percent}% remaining",
			percentUnknown: "Remaining share unknown",
			exactRemaining: "{remain} / {size} remaining",
			creditPackageUnknownSize: "{remain} remaining",
			creditsError: "Credit unavailable: {message}",
			refresh: "Refresh",
			refreshing: "Refreshing…",
			refreshModels: "Refresh model list",
			refreshingModels: "Refreshing models…",
			catalogLive: "Model list updated {time}",
			catalogSaved: "Showing the saved model list from {time}",
			catalogFallback: "Showing the built-in model list (not yet updated from WorkBuddy)",
			catalogError: "Last update failed: {message}",
			catalogAppVersion: "App version {version}",
			requestFailed: "Request failed",
			statusRefreshFailed: "Refresh failed: {message} — showing the last known state",
			statusResponseInvalid: "WorkBuddy returned an unreadable status reply",
			accountHeading: "Account",
			modelsHeading: "Model offers",
			contextHeading: "Context window",
			contextUpTo: "up to {size}",
			contextDefault: "default {size}",
			contextUnknown: "no declared context window",
			useMaximumContextWindow: "Use the largest declared context window",
			useMaximumContextWindowHint: "Applies to WorkBuddy AI models that offer a larger window.",
			visibilityIntro: "Uncheck a model to hide it from the model picker. Saved per signed-in account; chats already using a hidden model keep working.",
			visibilityStaleAccount: "The signed-in account changed — this change was not saved.",
			freeModel: "Free",
			badgeLimitedFree: "Limited-time free",
			badgeNightDiscount: "Night discount",
			badgeFreeNow: "Free now",
			rate: "{rate} credits per message",
			rateUnknown: "Price unavailable — refresh to update",
			probeConfirmAction: "Confirm",
			probeHeading: "Reasoning effort detection",
			probeResultNoLevels: "No tested levels were accepted.",
			probeIntro: "Some models reason but declare no selectable effort levels. Detecting which levels a model accepts sends a few real requests that may consume credit.",
			probeConsentHint: "Each detection sends test requests to one model to confirm its available reasoning levels, and may consume a small amount of credit.",
			probeStart: "Detect",
			probeRedetect: "Detect again",
			probeRunning: "Detecting {model}…",
			probeRunningGeneric: "Detecting…",
			probeClear: "Clear detected results",
			probeCandidates: "Detectable models: {count}",
			probeConfirmBody: "Send test requests to {model} to confirm its available reasoning levels. May consume a small amount of credit.",
			cancel: "Cancel",
			probeResultVerified: "Verified levels: {levels}",
			probeResultNotValidating: "This model does not check the effort parameter",
			probeResultUnknown: "Detection did not complete",
			probeResultAt: "Detected {time}",
			probeResultEmpty: "No detectable models right now.",
			probeFailed: "Detection failed: {message}"
		};
		const zh = {
			title: "DSH WorkBuddy Connect",
			intro: "在 DSH 中直接使用 WorkBuddy 桌面 App 包含的模型，开箱即用，无需额外配置。",
			titleAI: "DSH WorkBuddy AI Connect",
			introAI: "在 DSH 中直接使用 WorkBuddy AI 国际版桌面 App 包含的模型，开箱即用，无需额外配置。",
			expand: "展开",
			collapse: "收起",
			loading: "正在读取账号…",
			signedOut: "未登录",
			signedOutHint: "在 WorkBuddy 桌面 App 里登录一次即可，插件会自动跟随当前登录的账号。",
			signedOutHintAI: "在 WorkBuddy AI 国际版桌面 App 里登录一次即可，插件会自动跟随当前登录的账号。",
			title1: "WorkBuddy 账号 1",
			title2: "WorkBuddy 账号 2",
			intro1: "使用 WorkBuddy 账号 1 的模型（把 WORKBUDDY1_AUTH_FILE 指向它的凭据文件）。",
			intro2: "使用 WorkBuddy 账号 2 的模型（把 WORKBUDDY2_AUTH_FILE 指向它的凭据文件）。",
			signedOutHint1: "请把 WORKBUDDY1_AUTH_FILE 指向账号 1 的明文凭据文件。",
			signedOutHint2: "请把 WORKBUDDY2_AUTH_FILE 指向账号 2 的明文凭据文件。",
			title3: "WorkBuddy 企业版",
			intro3: "使用企业版 WorkBuddy 账号的模型（把 WORKBUDDY3_AUTH_FILE 指向它的凭据文件）；额度按企业版自己的周期总额读取。",
			signedOutHint3: "请把 WORKBUDDY3_AUTH_FILE 指向企业版账号的明文凭据文件。",
			signedInAs: "已登录：{nickname}",
			accessTokenExpires: "访问令牌 {time} 过期（自动续期）",
			creditsHeading: "剩余积分",
			metaLine: "渠道 {channel} · 倍率 {rate} · 积分余量 {credits}",
			checkinAction: "签到",
			checkinBusy: "签到中…",
			checkinDone: "已签到",
			checkinRetry: "重试签到",
			checkinHint: "领取今日签到积分",
			checkinFailed: "签到失败：{message}",
			tabStatus: "状态",
			tabContext: "上下文窗口",
			tabDetails: "积分详情",
			creditsDetailHeading: "按套餐",
			creditsTotal: "合计：{total}",
			creditsTotalUnlimited: "合计：不限额",
			unlimitedQuota: "不限额",
			packageEnterprise: "企业额度",
			cycleResetAt: "重置时间：{time}",
			percentRemaining: "剩余 {percent}%",
			percentUnknown: "剩余占比未知",
			exactRemaining: "剩余 {remain} / {size}",
			creditPackageUnknownSize: "剩余 {remain}",
			creditsError: "积分查询失败：{message}",
			refresh: "刷新",
			refreshing: "正在刷新…",
			refreshModels: "刷新模型列表",
			refreshingModels: "正在刷新模型…",
			catalogLive: "模型列表更新于 {time}",
			catalogSaved: "当前显示已保存的模型列表，更新于 {time}",
			catalogFallback: "当前显示内置模型列表（尚未从 WorkBuddy 更新）",
			catalogError: "上次更新失败：{message}",
			catalogAppVersion: "App 版本 {version}",
			requestFailed: "请求失败",
			statusRefreshFailed: "刷新失败：{message} — 当前显示的是上次成功获取的状态",
			statusResponseInvalid: "WorkBuddy 返回的状态数据无法识别",
			accountHeading: "账号",
			modelsHeading: "模型优惠",
			contextHeading: "上下文窗口",
			contextUpTo: "最高 {size}",
			contextDefault: "默认 {size}",
			contextUnknown: "未声明上下文窗口",
			useMaximumContextWindow: "使用上游声明的最大上下文窗口",
			useMaximumContextWindowHint: "仅作用于 WorkBuddy AI 中声明了更大窗口的模型。",
			visibilityIntro: "取消勾选即可在模型选择器中隐藏该模型；按当前登录账号分别保存，已在用该模型的会话不受影响。",
			visibilityStaleAccount: "登录账号已切换——本次修改未保存。",
			freeModel: "免费",
			badgeLimitedFree: "限时免费",
			badgeNightDiscount: "夜间折扣",
			badgeFreeNow: "限时免费",
			rate: "{rate} 积分/次",
			rateUnknown: "价格未知 — 刷新后更新",
			probeConfirmAction: "确认检测",
			probeHeading: "推理档位检测",
			probeResultNoLevels: "本次测试的档位均未被接受。",
			probeIntro: "部分模型具备思考能力，但没有声明可选档位。检测会发送少量真实请求，可能消耗积分。",
			probeConsentHint: "每次检测会向该模型发送探测请求，以确认可用推理档位，可能消耗少量积分。",
			probeStart: "开始检测",
			probeRedetect: "重新检测",
			probeRunning: "正在检测 {model}…",
			probeRunningGeneric: "正在检测…",
			probeClear: "清除已探测结果",
			probeCandidates: "可检测模型：{count} 个",
			probeConfirmBody: "向 {model} 发送探测请求，以确认可用推理档位。可能消耗少量积分。",
			cancel: "取消",
			probeResultVerified: "已验证接受的档位：{levels}",
			probeResultNotValidating: "该模型不校验该参数",
			probeResultUnknown: "检测未完成",
			probeResultAt: "检测于 {time}",
			probeResultEmpty: "当前没有可检测的模型。",
			probeFailed: "检测失败：{message}"
		};
		//#endregion
		//#region src/client/index.tsx
		/** Stable browser-plugin name. */
		const name = "dsh-workbuddy-connect-client";
		/**
		* The bundle's package name, which is also this half's configuration key.
		*
		* The Plugins page dispatches `plugins.bundle.config` by the bundle's package
		* name, so the key has to spell exactly what the profile installs.
		*/
		const BUNDLE_NAME = "dsh-workbuddy-connect";
		/**
		* Client services required by this browser half.
		*
		* DSH 0.1.2 removed `@deepseek-ai/dsh-client-runtime` (the package that used to
		* hold the browser `ClientContext` alias and the `slots` service), so the
		* services come from narrower packages: the `slots` registry lives in
		* `@deepseek-ai/dsh-client-ui-renderer` and `locale` in
		* `@deepseek-ai/dsh-client-locale`. Neither slot owner is named here on
		* purpose: `settings.plugin.item`'s declarer (`…-ui-settings-plugins`) is
		* absent from 0.1.6+ hosts and `plugins.bundle.config`'s declarer
		* (`…-ui-plugin-manager`) is absent from 0.1.5 hosts, and the seam choice is
		* made by slot-declaration lifetime, not by activation order — `ctx.slots.inject`
		* fires whenever the declaring package commits the slot, before or after this
		* fiber starts.
		*/
		const inject = [
			"slots",
			"locale",
			"remote",
			"remote.session"
		];
		/** Prefix every guarded client contribution's degradation logs with this. */
		const CLIENT_CONTRIBUTION_FAILED = "[dsh-workbuddy-connect] client contribution failed to load (host provider unaffected):";
		/** Disposer handed back when a deferred registration degraded: nothing to undo. */
		const NOOP_DISPOSER = () => {};
		/**
		* Run ONE browser-side contribution, degrading its failure to a `console.error`
		* instead of throwing into the DSH loader. Returns the contribution's own
		* value on success, or `undefined` when it degraded — the deferred slot
		* callbacks below substitute `NOOP_DISPOSER` for that, because the slot
		* runtime always expects a disposer back.
		*
		* Every contribution is guarded at BOTH boundaries where it can throw:
		*
		* 1. the eager `ctx.slots.inject(...)` / `ctx.inject(...)` call itself, which
		*    runs synchronously inside `apply()` — e.g. a slot-API shape break such as
		*    the rc.6→rc.7 `id`→`key` rename;
		* 2. the deferred callback, which the slot runtime invokes later — when the
		*    owner commits the slot's declaration, or when the injected services
		*    arrive — long after `apply()` has returned, where no enclosing try/catch
		*    could still catch it.
		*
		* The pair is what makes the contributions independent: a failure in one
		* settings seam, or in the probe control, leaves every other registration
		* intact. Guards are for THIS browser half only; the host half reports its own
		* errors through `ctx.logger`.
		*/
		function guardClientContribution(label, fn) {
			try {
				return fn();
			} catch (error) {
				console.error(`${CLIENT_CONTRIBUTION_FAILED} ${label}`, error);
				return;
			}
		}
		/**
		* Register the card copy and both settings-surface seams, one guarded
		* contribution at a time.
		*
		* A DSH slot-API breaking change degrades to a `console.error` per
		* contribution instead of throwing into the DSH loader and raising the red
		* "Failed to load plugins" banner; because each contribution carries its own
		* guard, one failing registration never takes the others with it (the old
		* settings cards survive a broken Plugins-page seam, and the probe control
		* survives either). The host provider keeps working throughout: the
		* `workbuddy` model channel is unaffected, and `dsh-workbuddy-connect status`
		* reports host health via the heartbeat file.
		*
		* The tests import this function directly (`tests/client-fallback.spec.ts`),
		* so its isolation semantics are pinned against the real entry — keep any
		* change to the guarded structure in sync with that spec.
		*/
		function apply(ctx, options) {
			const namespace = "settings.workbuddy";
			guardClientContribution("settings copy", () => {
				ctx.effect?.(() => ctx.locale?.register?.(namespace, {
					zh,
					en
				}), "dsh-workbuddy-connect: settings copy");
			});
			let t;
			try { t = ctx.locale?.bind?.(namespace); } catch { /* 使用内置文案 */ }
			if (typeof t !== "function") t = key => zh[key] ?? key;
			for (const [index, variant] of CARD_VARIANTS.entries()) {
				const label = `settings.plugin.item card "${variant.id}"`;
				guardClientContribution(label, () => {
					ctx.slots.inject("settings.plugin.item", () => guardClientContribution(label, () => ctx.slots.register({
						name: "settings.plugin.item",
						key: variant.id,
						priority: 30 - index,
						inject: () => ({
							t,
							variant
						})
					}, WorkBuddyPluginCard)) ?? NOOP_DISPOSER);
				});
			}
			/* 统一由 entry.js 在 plugins.bundle.config (key: "dsh-camel-pool") 中聚合渲染 WorkBuddyConfigPage */
			/* [本地补丁 2026-09-23] 把「渠道 · 倍率 · 积分余量 · 签到」挂到 composer 下方的 dock 槽。 */
			/* [dsh-connect 2026-09-24] 三合一后「渠道 · 倍率 · 积分余量 · 签到」这些信息
			 * 已并进统一面板的按钮里，由 lib/index.js 传 options.skipDock 拦掉，
			 * 免得 composer 下方同时出现两行。其余贡献（设置卡片等）照旧。 */
			if (!options || options.skipDock !== true) guardClientContribution("conversation meta line", () => {
				ctx.inject(["modelDirectories"], (scope) => {
					guardClientContribution("conversation meta line", () => {
						scope.slots.inject("conversation.composer.dock", () => guardClientContribution("conversation meta line", () => scope.slots.register({
							name: "conversation.composer.dock",
							id: "workbuddy-meta",
							order: 20,
							inject: (sessionId) => ({
								directory: scope.modelDirectories.directoryFor(sessionId).store,
								t
							})
						}, WorkBuddyMetaLine) ?? NOOP_DISPOSER));
					});
				});
			});
		}
		//#endregion
		exports.BUNDLE_NAME = BUNDLE_NAME;
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		exports.ConfigPage = WorkBuddyConfigPage;
		
			return module.exports;
			} catch (error) {
				console.error("[dsh-camel-pool] workbuddy 客户端分片初始化失败：", error);
				return null;
			}
		})();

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
			const selection = useExternalStoreCompat(react, subscribe, snapshot).current;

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
			const selection = useExternalStoreCompat(react, subscribe, snapshot).current;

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

		// ══ dsh-connect 面板 的客户端半侧（独立作用域）══
		const panelClient = (() => {
			var module = { exports: {} };
			var exports = module.exports;
			Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const react = require("react");

		//#region 常量
		const STATUS_PATH = "/plugins/dsh-connect/status";
		const CHECKIN_PATH = "/plugins/dsh-connect/checkin";
		const SETTINGS_PATH = "/plugins/dsh-connect/settings";
		const MODELS_PATH = "/plugins/dsh-connect/models";
		const TRAE_BASE_PATH = "/plugins/dsh-trae-connect";
		const AUTH_PATH = "/plugins/dsh-connect/auth";
		const CHANNELS_PATH = AUTH_PATH;
		const OPEN_REFRESH_MS = 120000;
		const MIN_GAP_MS = 15000;
		const REQUEST_TIMEOUT_MS = 15000;
		const STYLE_ID = "dsh-camel-pool-hub-style";

		function fetchWithTimeout(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), timeoutMs);
			const opts = Object.assign({ credentials: "same-origin" }, options || {}, { signal: ctrl.signal });
			return fetch(url, opts).finally(() => clearTimeout(to));
		}

		function formatCycleReset(time) {
			const parsed = Date.parse(time);
			if (!Number.isNaN(parsed)) return creditClock(parsed) + " UTC+8";
			return time;
		}

		const CHECKIN_STATES = {
			busy: { key: "checkinBusy", tone: "muted" },
			claimable: { key: "checkinClaim", tone: "action" },
			claimed: { key: "checkinClaimed", tone: "ok" },
			done: { key: "checkinDone", tone: "ok" },
			manual: { key: "checkinManual", tone: "warn" },
			unsupported: { key: "checkinUnsupported", tone: "muted" },
			unavailable: { key: "checkinUnavailable", tone: "muted" },
			"signed-out": { key: "checkinNone", tone: "muted" },
			unknown: { key: "checkinUnknown", tone: "muted" },
			failed: { key: "checkinRetry", tone: "error" },
		};
		//#endregion

		//#region 样式
		const HUB_CSS = [
			".dshc-surface{box-sizing:border-box;padding:12px var(--cp-gutter,14px);border-radius:var(--cp-radius-card,12px);border:1px solid var(--cp-border-1,rgba(127,127,127,.22));background:var(--cp-bg-1,#fff);color:var(--cp-text-1,#222);font-family:var(--cp-font);font-size:13px;display:flex;flex-direction:column;max-height:min(74vh,740px);overflow:hidden}",
			".dshc-head{display:flex;align-items:center;gap:var(--cp-gap-md,8px);flex:none;padding-bottom:10px;border-bottom:1px solid var(--cp-border-2,rgba(127,127,127,.14))}",
			".dshc-title{font-weight:700;font-size:var(--cp-size-title,14px);line-height:20px;margin-right:auto;color:var(--cp-text-1)}",
			".dshc-seg{display:inline-flex;gap:3px;padding:3px;border-radius:9px;background:var(--cp-bg-2);border:1px solid var(--cp-border-2)}",
			".dshc-seg__btn{border:1px solid transparent;border-radius:6px;background:transparent;color:var(--cp-text-2);font:inherit;font-size:12px;font-weight:500;line-height:18px;padding:3px 11px;cursor:pointer;transition:background .15s ease,color .15s ease,box-shadow .15s ease}",
			".dshc-seg__btn:hover{color:var(--cp-text-1)}",
			".dshc-seg__btn:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px}",
			".dshc-seg__btn--on{background:color-mix(in srgb,var(--cp-brand) 16%,var(--cp-bg-1));border-color:var(--cp-brand-border);box-shadow:0 1px 2px rgba(0,0,0,.12);color:var(--cp-brand);font-weight:600}",
			".dshc-summary{display:flex;flex-wrap:wrap;align-items:center;gap:6px;flex:none;padding:9px 0 8px;border-bottom:1px solid var(--cp-border-2);font-size:11.5px;font-variant-numeric:tabular-nums}",
			".dshc-stat{display:inline-flex;align-items:center;gap:var(--cp-gap-sm,4px);padding:2px 8px;border-radius:999px;background:var(--cp-bg-2);border:1px solid var(--cp-border-2);color:var(--cp-text-2);font-weight:500}",
			".dshc-stat--ok{background:var(--cp-ok-soft);color:var(--cp-ok);border-color:var(--cp-ok-border)}",
			".dshc-stat--warn{background:var(--cp-warn-soft);color:var(--cp-warn);border-color:var(--cp-warn-border)}",
			".dshc-body{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:10px 2px 6px;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin}",
			".dshc-card-row{display:flex;flex-direction:column;gap:7px;padding:10px 11px;border-radius:10px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);transition:border-color .15s ease,background .15s ease}",
			".dshc-row-head{display:flex;align-items:center;gap:7px;min-height:24px;flex-wrap:wrap}",
			".dshc-row-sub{display:flex;align-items:center;gap:7px;flex-wrap:wrap;font-size:11.5px}",
			".dshc-dot{width:8px;height:8px;border-radius:50%;flex:none}",
			".dshc-name{font-weight:600;font-size:13px;color:var(--cp-text-1)}",
			".dshc-account{color:var(--cp-text-3);font-size:12px;font-variant-numeric:tabular-nums}",
			".dshc-spacer{margin-left:auto}",
			".dshc-quota{color:var(--cp-text-2);font-weight:600;font-variant-numeric:tabular-nums}",
			".dshc-muted{color:var(--cp-text-3);font-size:11.5px}",
			".dshc-ellipsis{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
			".dshc-btn{display:inline-flex;align-items:center;justify-content:center;gap:var(--cp-gap-sm,4px);font:inherit;font-size:11.5px;font-weight:500;line-height:18px;height:25px;padding:0 10px;border-radius:7px;border:1px solid var(--cp-border-1);background:var(--cp-bg-2);color:var(--cp-text-1);cursor:pointer;white-space:nowrap;flex:none}",
			".dshc-btn:hover:not(:disabled){background:var(--cp-hover);color:var(--cp-text-1)}",
			".dshc-btn:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px}",
			".dshc-btn:disabled{opacity:.5;cursor:default}",
			".dshc-btn--primary{border-color:var(--cp-brand-border);background:var(--cp-brand-soft);color:var(--cp-brand)}",
			".dshc-btn--warn{border-color:color-mix(in srgb,var(--cp-warn) 40%,transparent);color:var(--cp-warn);background:var(--cp-warn-soft)}",
			".dshc-btn--danger{border-color:color-mix(in srgb,var(--cp-err) 45%,transparent);color:var(--cp-err);background:var(--cp-err-soft)}",
			".dshc-btn--dashed{border-style:dashed;cursor:default;background:transparent}",
			".dshc-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10.5px;font-weight:600;background:var(--cp-bg-3);color:var(--cp-text-3)}",
			".dshc-pill--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}",
			".dshc-pill--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}",
			".dshc-pill--err{background:var(--cp-err-soft);color:var(--cp-err)}",
			".dshc-bar{height:4px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 20%,transparent);overflow:hidden}",
			".dshc-bar__fill{height:100%;border-radius:999px;background:var(--cp-brand)}",
			".dshc-models{display:flex;flex-direction:column;gap:4px;margin-top:2px;padding:8px 10px;border-radius:8px;border:1px solid var(--cp-border-2);background:var(--cp-bg-1)}",
			".dshc-models__list{display:flex;flex-direction:column;gap:3px;max-height:190px;overflow-y:auto;scrollbar-width:thin}",
			".dshc-model-item{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:12px;line-height:20px;padding:1px 4px;border-radius:5px}",
			".dshc-model-item:hover{background:var(--cp-hover)}",
			".dshc-input{box-sizing:border-box;font:inherit;font-size:var(--cp-size-body,12px);padding:5px 9px;border-radius:7px;border:1px solid var(--cp-border-1);background:var(--cp-bg-1);color:var(--cp-text-1);min-width:0}",
			".dshc-input:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px;border-color:var(--cp-brand)}",
			".dshc-textarea{flex:1 1 auto;min-width:0;font:inherit;font-size:12px;line-height:17px;padding:6px 9px;border-radius:7px;border:1px solid var(--cp-border-1);background:var(--cp-bg-1);color:var(--cp-text-1);resize:vertical}",
			".dshc-textarea:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px;border-color:var(--cp-brand)}",
			".dshc-hint{padding:9px 11px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);color:var(--cp-text-3);font-size:11.5px;line-height:1.55}",
			".dshc-tip{position:absolute;right:calc(100% + 8px);top:50%;transform:translateY(-50%);z-index:50;width:224px;box-sizing:border-box;padding:6px 9px;border-radius:8px;white-space:normal;overflow-wrap:anywhere;font-size:11.5px;line-height:16px;text-align:left;background:var(--cp-bg-1);border:1px solid var(--cp-border-1);box-shadow:var(--dsw-shadow-lv2,0 6px 20px rgba(0,0,0,.18))}",
			".dshc-footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:none;padding-top:10px;border-top:1px solid var(--cp-border-2)}",
			".dshc-primary-btn{flex:1 1 auto;font:inherit;font-size:13px;font-weight:600;line-height:20px;min-height:34px;padding:6px 14px;border-radius:8px;border:none;background:var(--cp-brand-solid,#2f6df0);color:var(--cp-brand-fg,#fff);cursor:pointer;transition:opacity .15s ease,background .15s ease}",
			".dshc-primary-btn:hover:not(:disabled){background:var(--cp-brand-solid-hover,#407cf6)}",
			".dshc-primary-btn:focus-visible{outline:2px solid var(--cp-brand);outline-offset:2px}",
			".dshc-primary-btn:disabled{opacity:.5;cursor:default}",
			".dshc-switch{display:inline-flex;align-items:center;gap:var(--cp-gap-md,8px);padding:6px 10px;border-radius:var(--cp-radius-control,8px);border:1px solid var(--cp-border-2);background:var(--cp-bg-2);color:var(--cp-text-1);font:inherit;font-size:var(--cp-size-body,12px);font-weight:500;cursor:pointer}",
			".dshc-switch:hover:not(:disabled){background:var(--cp-hover)}",
			".dshc-switch:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px}",
			".dshc-switch__track{width:28px;height:16px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 34%,transparent);position:relative;transition:background .15s ease}",
			".dshc-switch__track--on{background:var(--cp-brand-solid,#2f6df0)}",
			".dshc-switch__knob{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .15s ease}",
			".dshc-switch__track--on .dshc-switch__knob{transform:translateX(12px)}",
			".dshc-form{display:flex;flex-direction:column;gap:var(--cp-gap-md,8px);padding:11px;border:1px solid var(--cp-border-1);border-radius:10px;background:var(--cp-bg-2)}",
			".dshc-form__row{display:flex;align-items:center;gap:8px}",
			".dshc-form__label{width:68px;flex:none;font-size:11.5px;color:var(--cp-text-3)}",
		].join("");

		function ensureHubStyle() {
			try { ensurePolishStyle(); } catch (error) {}
			if (typeof document === "undefined" || !document.head) return;
			const existing = document.getElementById(STYLE_ID);
			if (existing !== null) {
				if (existing.textContent !== HUB_CSS) existing.textContent = HUB_CSS;
				return;
			}
			const node = document.createElement("style");
			node.id = STYLE_ID;
			node.textContent = HUB_CSS;
			document.head.appendChild(node);
		}

		const TONE = {
			ok: "var(--cp-ok, #2e9e6b)",
			warn: "var(--cp-warn, #d99316)",
			error: "var(--cp-err, #dc4c46)",
			action: "var(--cp-brand, #4c7cf3)",
			muted: "var(--cp-text-3, #8b949e)",
		};
		const DOT = { signed: "#2ea043", warn: "#d29922", off: "#8b949e" };
		//#endregion

		//#region 工具
		function safeT(t) {
			return (key, vars) => {
				try {
					const raw = typeof t === "function" ? t(key, vars) : undefined;
					const base = typeof raw === "string" && raw !== "" && raw !== key ? raw : (zh[key] ?? en[key] ?? key);
					if (vars === undefined) return base;
					return String(base).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
				} catch {
					return zh[key] ?? en[key] ?? key;
				}
			};
		}

		function isStatusDocument(value) {
			return (
				typeof value === "object" &&
				value !== null &&
				Array.isArray(value.channels) &&
				typeof value.summary === "object" &&
				value.summary !== null
			);
		}

		function stateDot(row) {
			if (row.state === "signed-in") {
				if (row.checkin !== undefined && row.checkin.state === "claimable") return DOT.warn;
				return DOT.signed;
			}
			return DOT.off;
		}

		function mergeClaim(rows, result) {
			return rows.map((row) =>
				row.id === result.id
					? {
							...row,
							checkin: {
								state: result.state,
								...(result.note === undefined ? {} : { note: result.note }),
								...(result.campaignUrl === undefined ? {} : { campaignUrl: result.campaignUrl }),
							},
						}
					: row,
			);
		}
		//#endregion

		//#region 数据
		function useHubStatus(live) {
			const [status, setStatus] = react.useState(undefined);
			const [loadedAt, setLoadedAt] = react.useState(0);
			const [loadError, setLoadError] = react.useState("");
			const [busy, setBusy] = react.useState(false);
			const loadRef = react.useRef(undefined);

			react.useEffect(() => {
				let alive = true;
				let lastAt = 0;
				let seq = 0;
				let activeCtrl = null;
				const load = async (force) => {
					if (!force) {
						if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
						if (Date.now() - lastAt < MIN_GAP_MS) return;
					}
					lastAt = Date.now();
					const mySeq = ++seq;
					if (activeCtrl) activeCtrl.abort();
					const controller = new AbortController();
					activeCtrl = controller;
					let timedOut = false;
					if (alive) setBusy(true);
					const to = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
					try {
						const response = await fetch(`${STATUS_PATH}?auto=1`, {
							credentials: "same-origin",
							headers: { accept: "application/json" },
							signal: controller.signal,
						});
						if (!alive || mySeq !== seq) return;
						if (!response.ok) {
							setLoadError(`HTTP ${response.status}`);
							return;
						}
						const value = await response.json().catch(() => undefined);
						if (!alive || mySeq !== seq) return;
						if (isStatusDocument(value)) {
							setStatus(value);
							setLoadedAt(Date.now());
							setLoadError("");
						}
					} catch (error) {
						if (alive && mySeq === seq) {
							if (timedOut) setLoadError("请求超时");
							else if (!controller.signal.aborted) setLoadError(String((error && error.message) || error || "load failed"));
						}
					} finally {
						clearTimeout(to);
						if (activeCtrl === controller) activeCtrl = null;
						if (alive && mySeq === seq) setBusy(false);
					}
				};
				loadRef.current = load;
				void load(true);
				const onFocus = () => void load(false);
				const onVisibility = () => {
					if (document.visibilityState === "visible") void load(false);
				};
				window.addEventListener("focus", onFocus);
				document.addEventListener("visibilitychange", onVisibility);
				let timer;
				if (live === true) timer = window.setInterval(() => void load(false), OPEN_REFRESH_MS);
				return () => {
					alive = false;
					if (activeCtrl) activeCtrl.abort();
					if (timer !== undefined) window.clearInterval(timer);
					window.removeEventListener("focus", onFocus);
					document.removeEventListener("visibilitychange", onVisibility);
					loadRef.current = undefined;
				};
			}, [live]);

			const reload = react.useCallback(() => {
				const fn = loadRef.current;
				if (fn !== undefined) void fn(true);
			}, []);

			return { status, setStatus, loadedAt, loadError, busy, reload };
		}
		//#endregion

		//#region 组件
		function RefreshModelsButton(props) {
			const { row, t, onUpdated } = props;
			const [busy, setBusy] = react.useState(false);
			const [note, setNote] = react.useState(null);
			const timer = react.useRef(null);

			const showNote = (next) => {
				setNote(next);
				if (timer.current !== null) clearTimeout(timer.current);
				timer.current = setTimeout(() => setNote(null), 6000);
			};
			react.useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);

			const run = async () => {
				if (busy) return;
				setBusy(true);
				setNote(null);
				try {
					const response = await fetchWithTimeout(AUTH_PATH, {
						method: "POST",
						headers: { "content-type": "application/json", accept: "application/json" },
						body: JSON.stringify({ op: "refresh", channel: row.id }),
					}, 30000);
					const body = await response.json().catch(() => undefined);
					if (response.ok !== true || body?.ok === false) {
						showNote({ tone: "error", text: body?.error ?? t("refreshFailed") });
					} else {
						const added = Array.isArray(body?.added) ? body.added : [];
						const effortChanged = Array.isArray(body?.efforts?.changed) ? body.efforts.changed : [];
						if (added.length > 0) {
							showNote({ tone: "ok", text: t("refreshAdded", { count: String(added.length), names: added.slice(0, 6).join(", ") + (added.length > 6 ? "…" : "") }) });
						} else if (effortChanged.length > 0) {
							showNote({ tone: "ok", text: t("refreshEfforts", { count: String(effortChanged.length) }) });
						} else {
							showNote({ tone: "muted", text: t("refreshCurrent", { count: String(body?.count ?? "") }) });
						}
						onUpdated?.();
					}
				} catch (error) {
					showNote({ tone: "error", text: String(error) });
				} finally {
					setBusy(false);
				}
			};

			return react.createElement(
				"span",
				{ style: { position: "relative", display: "inline-flex", flex: "none" } },
				react.createElement(
					"button",
					{
						type: "button",
						className: "dshc-btn",
						disabled: busy,
						title: t("refreshModelsHint"),
						onClick: () => void run(),
					},
					busy ? t("refreshBusy") : t("refreshModels"),
				),
				note === null
					? null
					: react.createElement(
							"span",
							{
								className: "dshc-tip",
								style: { color: note.tone === "error" ? TONE.error : note.tone === "ok" ? TONE.ok : TONE.muted },
							},
							note.text,
						),
			);
		}

		function ChannelRow(props) {
			const { row, t, busy, onCheckin, onToggleModel, onToggleAll, onToggleMaximumContext, onTraeLogin, onTraeKeepalive, onDoubaoLogin, busyAll } = props;
			const checkin = row.checkin === undefined ? { state: "unknown" } : row.checkin;
			const meta = CHECKIN_STATES[checkin.state] ?? CHECKIN_STATES.unknown;
			const credits = row.credits;

			const models = Array.isArray(row.models) ? row.models : [];
			const disabledCount = models.filter((model) => model.disabled === true).length;
			const [showModels, setShowModels] = react.useState(false);
			const [modelQuery, setModelQuery] = react.useState("");
			const [busyModel, setBusyModel] = react.useState(undefined);
			const toggleModel = async (model) => {
				if (busyModel !== undefined) return;
				setBusyModel(model.id);
				try {
					await onToggleModel(row, model.id, model.disabled !== true);
				} finally {
					setBusyModel(undefined);
				}
			};

			const [traeBusy, setTraeBusy] = react.useState("");
			const [traeNote, setTraeNote] = react.useState(undefined);
			const runTrae = async (kind, action) => {
				if (traeBusy !== "") return;
				setTraeBusy(kind);
				setTraeNote(undefined);
				try {
					const message = await action(row);
					if (message !== undefined && message !== "") setTraeNote(message);
				} catch (error) {
					setTraeNote(error instanceof Error ? error.message : String(error));
				} finally {
					setTraeBusy("");
				}
			};
			const traeDisabled = traeBusy !== "" || row.disabled === true;
			const traeActions =
				row.kind !== "trae" || typeof onTraeLogin !== "function"
					? []
					: [
							react.createElement(
								"button",
								{
									key: "trae-renew",
									type: "button",
									className: "dshc-btn",
									disabled: traeDisabled,
									title: t("traeRenewHint"),
									onClick: () => void runTrae("renew", onTraeKeepalive),
								},
								traeBusy === "renew" ? t("traeRenewBusy") : t("traeRenew"),
							),
							react.createElement(
								"button",
								{
									key: "trae-login",
									type: "button",
									className: "dshc-btn",
									disabled: traeDisabled,
									title: t("traeLoginHint"),
									onClick: () => void runTrae("login", onTraeLogin),
								},
								traeBusy === "login" ? t("traeLoginBusy") : t("traeLoginAction"),
							),
						];
			const doubaoBusy = traeBusy === "doubao-login";
			const doubaoActions =
				row.kind !== "doubao" || typeof onDoubaoLogin !== "function"
					? []
					: [
						react.createElement(
							"button",
							{
								key: "doubao-login",
								type: "button",
								className: "dshc-btn",
								disabled: traeBusy !== "" || row.disabled === true,
								title: t("doubaoLoginHint"),
								onClick: () => void runTrae("doubao-login", () => onDoubaoLogin(row)),
							},
							doubaoBusy ? t("doubaoOpening") : (row.state === "signed-in" ? t("doubaoOpenWindow") : t("doubaoLoginAction")),
						),
					];
			const right =
				meta.tone === "action" || meta.tone === "error" ? (
					react.createElement(
						"button",
						{
							key: "act",
							type: "button",
							className: meta.tone === "action" ? "dshc-btn dshc-btn--primary" : "dshc-btn dshc-btn--danger",
							disabled: busy === true,
							title: checkin.note ?? t(meta.key),
							onClick: () => onCheckin(row),
						},
						busy === true ? t("checkinBusy") : t(meta.key),
					)
				) : checkin.campaignUrl !== undefined ? (
					react.createElement(
						"a",
						{
							key: "act",
							href: checkin.campaignUrl,
							target: "_blank",
							rel: "noreferrer",
							className: "dshc-btn dshc-btn--warn",
							style: { textDecoration: "none" },
							title: checkin.note === undefined ? t(meta.key) : checkin.note,
						},
						t(meta.key),
					)
				) : (
					react.createElement(
						"span",
						{
							key: "act",
							className: checkin.state === "unsupported" ? "dshc-btn dshc-btn--dashed" : (meta.tone === "ok" ? "dshc-pill dshc-pill--ok" : "dshc-pill"),
							title: checkin.note,
						},
						t(meta.key),
					)
				);

			const quotaText =
				credits === undefined
					? row.creditsError !== undefined
						? t("creditsUnavailable")
						: row.state === "signed-out"
							? t("signedOut")
							: "—"
					: credits.label !== undefined
						? `${t("creditsLabel")} ${credits.label}`
						: t("creditsUnknown");

			const sub =
				row.state === "signed-in"
					? [
							react.createElement("span", { key: "q", className: "dshc-quota" }, quotaText),
							credits !== undefined && (typeof credits.creditExpiry === "string" || typeof credits.resetAt === "string")
								? react.createElement("span", { key: "r", className: "dshc-muted", title: credits.creditExpiryEstimated === true ? ([credits.creditExpiryPolicy].concat(Array.isArray(credits.creditExpiryUrls) ? credits.creditExpiryUrls : []).filter(Boolean).join(String.fromCharCode(10))) : "" }, typeof credits.creditExpiry === "string" ? (credits.creditExpiryEstimated === true ? t("creditExpiryEstimated", { time: formatCycleReset(credits.creditExpiry) }) : t("creditExpiry", { time: formatCycleReset(credits.creditExpiry) })) : t("resetAt", { time: formatCycleReset(credits.resetAt) }))
								: null,
							credits !== undefined && typeof credits.packages === "number"
								? react.createElement("span", { key: "pk", className: "dshc-muted" }, t("creditsPackages", { count: String(credits.packages) }))
								: null,
							models.length > 0
								? react.createElement(
										"button",
										{
											key: "m",
											type: "button",
											className: disabledCount === 0 ? "dshc-btn" : "dshc-btn dshc-btn--warn",
											title: t("modelsHint"),
											onClick: () => setShowModels((value) => !value),
										},
										t("modelsSelected", { selected: String(models.length - disabledCount), count: String(models.length) }),
									)
								: row.modelCount !== undefined
									? react.createElement("span", { key: "m", className: "dshc-muted" }, t("models", { count: String(row.modelCount) }))
									: null,
							row.maximumContextWindow === undefined
								? null
								: react.createElement(
										"button",
										{
											key: "ctx",
											type: "button",
											className: row.maximumContextWindow === true ? "dshc-btn dshc-btn--primary" : "dshc-btn",
											disabled: busy === true,
											title: t(row.maximumContextWindow === true ? "maxContextOnHint" : "maxContextOffHint"),
											onClick: () => onToggleMaximumContext(row, row.maximumContextWindow !== true),
										},
										t(row.maximumContextWindow === true ? "maxContextOn" : "maxContextOff"),
									),
						].filter(Boolean)
					: [
							react.createElement(
								"span",
								{ key: "e", className: "dshc-muted" },
								row.state === "signed-out"
									? `${t("signedOut")} · ${row.credentialHint ?? ""}`
									: row.error ?? t("unavailable"),
							),
						];

			const mq = modelQuery.trim().toLowerCase();
			const filteredModels = mq === "" ? models : models.filter((m) => (String(m.name || "") + " " + String(m.id || "")).toLowerCase().includes(mq));

			return react.createElement(
				"div",
				{ className: "dshc-card-row" },
				react.createElement(
					"div",
					{ className: "dshc-row-head" },
					react.createElement("span", {
						className: "dshc-dot",
						style: { background: row.disabled === true ? DOT.off : stateDot(row) },
					}),
					react.createElement("span", { className: "dshc-name" }, row.displayName),
					row.productLabel != null && row.productLabel !== ""
						? react.createElement("span", { key: "p", className: "dshc-pill", title: t("productHint", { product: row.productLabel }) }, row.productLabel)
						: null,
					row.disabled === true
						? react.createElement("span", { className: "dshc-pill" }, t("channelDisabled"))
						: null,
					row.account === undefined ? null : react.createElement("span", { className: "dshc-account" }, row.account),
					react.createElement("span", { className: "dshc-spacer" }),
					...traeActions,
					...doubaoActions,
					right,
				),
				react.createElement("div", { className: "dshc-row-sub" }, ...sub),
				traeNote === undefined ? null : react.createElement("div", { className: "dshc-muted" }, traeNote),
				credits !== undefined && typeof credits.progress === "number"
					? react.createElement(
							"div",
							{ className: "dshc-bar" },
							react.createElement("div", {
								className: "dshc-bar__fill dshc-polish-bar",
								style: { width: `${Math.max(0, Math.min(1, credits.progress)) * 100}%` },
							}),
						)
					: null,
				showModels && models.length > 0
					? react.createElement(
							"div",
							{ className: "dshc-models" },
							react.createElement(
								"div",
								{ key: "cap", style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", flexWrap: "wrap" } },
								react.createElement("span", { className: "dshc-muted" }, t("modelsCaption")),
								react.createElement(
									"span",
									{ style: { display: "inline-flex", gap: "5px", flex: "none" } },
									react.createElement("button", { type: "button", className: "dshc-btn", disabled: busyAll === true, onClick: () => onToggleAll(row, false) }, t("modelsAllOn")),
									react.createElement("button", { type: "button", className: "dshc-btn", disabled: busyAll === true, title: t("modelsAllOffHint"), onClick: () => onToggleAll(row, true) }, t("modelsAllOff")),
								),
							),
							models.length > 8
								? react.createElement("input", {
									type: "search",
									className: "dshc-input",
									value: modelQuery,
									placeholder: t("modelsSearchPlaceholder"),
									onChange: (e) => setModelQuery(e.target.value),
								})
								: null,
							react.createElement(
								"div",
								{ className: "dshc-models__list" },
								...filteredModels.map((model) =>
									react.createElement(
										"label",
										{ key: model.id, className: "dshc-model-item", title: model.id },
										react.createElement("input", {
											type: "checkbox",
											checked: model.disabled !== true,
											disabled: busyModel !== undefined,
											onChange: () => void toggleModel(model),
										}),
										react.createElement("span", { style: { color: "var(--cp-text-2)", flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, model.name),
										typeof model.rate === "string" && model.rate !== ""
											? react.createElement("span", { className: "dshc-muted", style: { flex: "none" } }, model.rate)
											: null,
										react.createElement("span", { className: "dshc-muted", style: { fontVariantNumeric: "tabular-nums" } }, model.id),
									),
								),
							),
						)
					: null,
			);
		}

		function Preferences(props) {
			const { prefs, t, onPatch, busy } = props;
			const on = prefs.autoCheckin === true;
			return react.createElement(
				"div",
				{ style: { display: "flex", gap: "10px", flexWrap: "wrap", paddingTop: "2px" } },
				react.createElement(
					"button",
					{
						type: "button",
						className: "dshc-switch",
						disabled: busy === true,
						"aria-pressed": on ? "true" : "false",
						onClick: () => onPatch({ autoCheckin: !on }),
					},
					react.createElement("span", null, t("prefAutoCheckin")),
					react.createElement(
						"span",
						{ className: on ? "dshc-switch__track dshc-switch__track--on" : "dshc-switch__track" },
						react.createElement("span", { className: "dshc-switch__knob" }),
					),
				),
			);
		}

		function AuthRow(props) {
			const { row, t, draft, note, busy, onChange, onSave, onAction, onUpdated, renameDraft, onRenameChange, renaming, onRenameToggle, onRenameCommit } = props;
			const [open, setOpen] = react.useState(false);
			const [confirming, setConfirming] = react.useState(false);
			const confirmTimer = react.useRef(null);
			react.useEffect(() => () => { if (confirmTimer.current !== null) clearTimeout(confirmTimer.current); }, []);

			const signedIn = row.state === "signed-in";
			const configured = row.configured === true;
			const disabled = row.disabled === true;
			const canWrite = row.writable === true;
			const path = row.targetPath === null || row.targetPath === undefined ? row.source ?? "" : row.targetPath;
			return react.createElement(
				"div",
				{ className: "dshc-card-row" },
				react.createElement(
					"div",
					{ className: "dshc-row-head" },
					react.createElement("span", {
						className: "dshc-dot",
						style: { background: signedIn ? DOT.signed : DOT.off },
					}),
					renaming === true ? null : react.createElement("span", { className: "dshc-name" }, row.displayName),
					renaming === true
						? react.createElement(
								"span",
								{ style: { display: "inline-flex", gap: "5px", flex: "1 1 auto", minWidth: "0" } },
								react.createElement("input", {
									value: renameDraft,
									className: "dshc-input",
									style: { flex: "1 1 auto" },
									autoFocus: true,
									onChange: (event) => onRenameChange(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter") onRenameCommit();
										if (event.key === "Escape") onRenameToggle();
									},
								}),
								react.createElement(
									"button",
									{ type: "button", className: "dshc-btn dshc-btn--primary", disabled: renameDraft.trim() === "" || busy === true, onClick: onRenameCommit },
									t("authRenameOk"),
								),
								react.createElement(
									"button",
									{ type: "button", className: "dshc-btn", onClick: onRenameToggle },
									t("authCancel"),
								),
							)
						: react.createElement("span", { className: "dshc-spacer" }),
					configured && signedIn === true
						? react.createElement(RefreshModelsButton, { row, t, onUpdated })
						: null,
					renaming === true
						? null
						: react.createElement("button", { type: "button", className: "dshc-btn", disabled: busy === true, onClick: onRenameToggle, title: t("authRename") }, t("authRename")),
					react.createElement(
						"span",
						{ className: disabled ? "dshc-pill" : (signedIn ? "dshc-pill dshc-pill--ok" : "dshc-pill") },
						configured ? (disabled ? t("channelDisabled") : (signedIn ? t("authSignedIn") : t("authSignedOut"))) : t("authIdle"),
					),
					canWrite
						? react.createElement(
								"button",
								{ type: "button", className: open ? "dshc-btn dshc-btn--primary" : "dshc-btn", disabled: busy === true, onClick: () => setOpen((value) => !value) },
								open ? t("authCollapse") : configured ? t("authPaste") : t("authAdd"),
							)
						: null,
					configured
						? react.createElement(
								"button",
								{ type: "button", className: "dshc-btn", disabled: busy === true, onClick: () => onAction(disabled ? "enable" : "disable", row) },
								disabled ? t("channelEnable") : t("channelDisable"),
							)
						: null,
					confirming
						? react.createElement("button", {
								type: "button", className: "dshc-btn", disabled: busy === true,
								onClick: () => { if (confirmTimer.current !== null) clearTimeout(confirmTimer.current); setConfirming(false); },
							}, t("authCancel"))
						: null,
					react.createElement(
						"button",
						{
							type: "button",
							className: confirming ? "dshc-btn dshc-btn--danger" : "dshc-btn",
							disabled: busy === true,
							title: t("authDeleteWarn"),
							onClick: () => {
								if (!confirming) {
									setConfirming(true);
									if (confirmTimer.current !== null) clearTimeout(confirmTimer.current);
									confirmTimer.current = setTimeout(() => setConfirming(false), 4000);
									return;
								}
								if (confirmTimer.current !== null) clearTimeout(confirmTimer.current);
								setConfirming(false);
								onAction("delete", row);
							},
						},
						confirming ? t("authConfirmDelete") : t("authDelete"),
					),
				),
				react.createElement("div", { className: "dshc-muted dshc-ellipsis", title: path }, configured ? path : t("authSlotHint")),
				canWrite ? null : react.createElement("div", { className: "dshc-muted", style: { color: TONE.warn } }, t("authNoTarget")),
				open && canWrite
					? react.createElement(
							"div",
							{ style: { display: "flex", gap: "6px", alignItems: "flex-start" } },
							react.createElement("textarea", {
								value: draft,
								placeholder: row.hint ?? "",
								rows: 3,
								className: "dshc-textarea",
								onChange: (event) => onChange(event.target.value),
							}),
							react.createElement(
								"button",
								{
									type: "button",
									className: "dshc-btn dshc-btn--primary",
									disabled: busy === true || draft.trim() === "",
									onClick: onSave,
								},
								busy === true ? t("authSaving") : t("authSave"),
							),
						)
					: null,
				note === undefined ? null : react.createElement("div", { className: "dshc-muted" }, note),
			);
		}

		function AuthSection(props) {
			const { t } = props;
			const [rows, setRows] = react.useState(undefined);
			const [loadError, setLoadError] = react.useState("");
			const [drafts, setDrafts] = react.useState({});
			const [notes, setNotes] = react.useState({});
			const [busy, setBusy] = react.useState(undefined);
			const [adding, setAdding] = react.useState(false);
			const [nextSlot, setNextSlot] = react.useState(undefined);
			const [newKind, setNewKind] = react.useState("workbuddy");
			const [newRegion, setNewRegion] = react.useState("cn");
			const [newFollowDesktop, setNewFollowDesktop] = react.useState(false);
			const [newId, setNewId] = react.useState("");
			const [newName, setNewName] = react.useState("");
			const [newBaseUrl, setNewBaseUrl] = react.useState("");
			const [newApiPath, setNewApiPath] = react.useState("");
			const [newModels, setNewModels] = react.useState("");
			const [newAuthless, setNewAuthless] = react.useState(false);
			const [formNote, setFormNote] = react.useState(undefined);
			const [renames, setRenames] = react.useState({});
			const [renaming, setRenaming] = react.useState(undefined);
			const aliveRef = react.useRef(true);
			react.useEffect(() => {
				aliveRef.current = true;
				return () => { aliveRef.current = false; };
			}, []);

			const customFormBlocked =
				newId === "" ||
				(newKind === "custom" && (newBaseUrl === "" || newModels.trim() === "")) ||
				busy === "__form";

			const load = react.useCallback(async () => {
				try {
					const response = await fetchWithTimeout(AUTH_PATH, { headers: { accept: "application/json" } });
					if (!aliveRef.current) return;
					if (!response.ok) { setLoadError(`HTTP ${response.status}`); return; }
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (body !== undefined && Array.isArray(body.channels)) {
						setRows(body.channels);
						setLoadError("");
						if (typeof body.nextWorkbuddySlot === "number") setNextSlot(body.nextWorkbuddySlot);
					} else {
						setLoadError("Invalid response");
					}
				} catch (error) {
					if (aliveRef.current) setLoadError(String((error && error.message) || error || "load failed"));
				}
			}, []);
			react.useEffect(() => { void load(); }, [load]);

			const addRef = react.useRef(null);
			react.useEffect(() => {
				if (adding) addRef.current?.scrollIntoView({ block: "nearest" });
			}, [adding]);

			const save = async (row, secret) => {
				setBusy(row.id);
				try {
					const response = await fetchWithTimeout(AUTH_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.id, secret }),
					});
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					const message = response.ok ? body?.note ?? t("authSaved") : body?.message ?? body?.error ?? `HTTP ${response.status}`;
					setNotes((prev) => ({ ...prev, [row.id]: message }));
					if (response.ok) {
						setDrafts((prev) => ({ ...prev, [row.id]: "" }));
						void load();
					}
				} catch (error) {
					if (aliveRef.current) setNotes((prev) => ({ ...prev, [row.id]: String(error) }));
				} finally {
					if (aliveRef.current) setBusy(undefined);
				}
			};

			const act = async (action, payload) => {
				if (action === "create" && payload?.kind === "custom") {
					const check = validateCustomRouteInput(payload);
					if (!check.ok) {
						const hints = {
							missing: "请完整填写渠道 ID、上游地址和至少一个模型名",
							"invalid-id": "渠道 ID 须以小写字母开头，仅含小写字母/数字/连字符，限 32 位",
							"invalid-url": "上游地址须为有效的 http:// 或 https:// 网址",
							"invalid-models": "请至少填写一个有效模型名（不含空白字符）",
						};
						setFormNote(hints[check.code] || "自定义渠道参数无效");
						return;
					}
				}
				const key = action === "create" ? "__form" : action === "update" ? `__rename:${payload.channel}` : payload.channel;
				setBusy(key);
				try {
					const response = await fetchWithTimeout(CHANNELS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ op: action, ...payload }),
					});
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					const message = response.ok ? body?.note : body?.message ?? body?.error ?? `HTTP ${response.status}`;
					if (action === "create") {
						setFormNote(message);
						if (response.ok) {
							setAdding(false);
							setNewId(""); setNewName(""); setNewBaseUrl(""); setNewApiPath(""); setNewModels("");
							setNewRegion("cn"); setNewFollowDesktop(false); setNewAuthless(false);
						}
					} else if (action === "update") {
						setNotes((prev) => ({ ...prev, [payload.channel]: message }));
						if (response.ok) setRenaming(undefined);
					} else {
						setNotes((prev) => ({ ...prev, [key]: response.ok ? undefined : message }));
					}
					void load();
				} catch (error) {
					if (!aliveRef.current) return;
					if (action === "create") setFormNote(String(error));
					else setNotes((prev) => ({ ...prev, [key]: String(error) }));
				} finally {
					if (aliveRef.current) setBusy(undefined);
				}
			};

			if (rows === undefined) {
				if (loadError !== "") {
					return react.createElement(
						"div",
						{ className: "dshc-muted", style: { display: "flex", alignItems: "center", gap: "8px" } },
						react.createElement("span", null, loadError),
						react.createElement("button", { type: "button", className: "dshc-btn", onClick: () => void load() }, t("refresh")),
					);
				}
				return react.createElement("div", { className: "dshc-muted" }, t("loading"));
			}

			const group = (title, list) =>
				list.length === 0
					? []
					: [
							react.createElement("div", { key: `h:${title}`, className: "dshc-muted", style: { paddingTop: "4px", fontWeight: 600 } }, title),
							...list.map((row) =>
								react.createElement(AuthRow, {
									key: row.id,
									row,
									t,
									draft: drafts[row.id] ?? "",
									note: notes[row.id],
									busy: busy === row.id || busy === `__rename:${row.id}`,
									onChange: (value) => setDrafts((prev) => ({ ...prev, [row.id]: value })),
									onSave: () => void save(row, drafts[row.id] ?? ""),
									onAction: (action, target) => void act(action, { channel: target.id }),
									onUpdated: () => void load(),
									renameDraft: renames[row.id] ?? row.displayName,
									onRenameChange: (value) => setRenames((prev) => ({ ...prev, [row.id]: value })),
									renaming: renaming === row.id,
									onRenameToggle: () => {
										if (renaming === row.id) { setRenaming(undefined); return; }
										setRenames((prev) => ({ ...prev, [row.id]: row.displayName }));
										setRenaming(row.id);
									},
									onRenameCommit: () => {
										const value = (renames[row.id] ?? "").trim();
										if (value === "" || value === row.displayName) { setRenaming(undefined); return; }
										void act("update", { channel: row.id, displayName: value });
									},
								}),
							),
						];

			const addForm =
				adding === false
					? react.createElement(
							"button",
							{
								type: "button",
								className: "dshc-btn dshc-btn--primary",
								style: { alignSelf: "flex-start", marginTop: "4px" },
								onClick: () => {
									setNewKind("workbuddy");
									setNewId(nextSlot === undefined ? "" : `workbuddy${nextSlot}`);
									setNewName(""); setNewRegion("cn"); setNewFollowDesktop(false);
									setNewBaseUrl(""); setNewApiPath(""); setNewModels(""); setNewAuthless(false); setFormNote(undefined);
									setAdding(true);
								},
							},
							t("authAddChannel"),
						)
					: react.createElement(
							"div",
							{ ref: addRef, className: "dshc-form" },
							react.createElement(
								"label",
								{ className: "dshc-form__row" },
								react.createElement("span", { className: "dshc-form__label" }, t("authFormKind")),
								react.createElement(
									"select",
									{
										value: newKind,
										className: "dshc-input",
										style: { flex: "1 1 auto" },
										onChange: (event) => {
											const kind = event.target.value;
											setNewKind(kind);
											setNewRegion("cn");
											setNewFollowDesktop(false);
											setNewAuthless(false);
											setFormNote(undefined);
											if (kind === "workbuddy") setNewId(nextSlot === undefined ? "" : `workbuddy${nextSlot}`);
											else if (kind === "trae") {
												const list = Array.isArray(rows) ? rows : [];
												let nextTrae = "trae";
												for (let i = 1; ; i += 1) {
													const cand = i === 1 ? "trae" : `trae${i}`;
													if (list.every((r) => r && r.id !== cand)) { nextTrae = cand; break; }
												}
												setNewId(nextTrae);
											} else if (kind === "qoder") {
												const list = Array.isArray(rows) ? rows : [];
												let nextQoder = "qoder1";
												for (let i = 1; ; i += 1) {
													const cand = `qoder${i}`;
													if (list.every((r) => r && r.id !== cand)) { nextQoder = cand; break; }
												}
												setNewId(nextQoder);
											} else if (kind === "custom") setNewId("");
											else setNewId(kind);
										},
									},
									react.createElement("option", { value: "workbuddy" }, "WorkBuddy"),
									react.createElement("option", { value: "trae" }, "Trae"),
									react.createElement("option", { value: "qoder" }, "Qoder"),
									react.createElement("option", { value: "doubao" }, t("authKindDoubao")),
									react.createElement("option", { value: "custom" }, t("authKindCustom")),
								),
							),
							newKind === "workbuddy"
								? react.createElement(
										"label",
										{ className: "dshc-form__row" },
										react.createElement("span", { className: "dshc-form__label" }, t("authFormRegion")),
										react.createElement(
											"select",
											{ value: newRegion, className: "dshc-input", style: { flex: "1 1 auto" }, onChange: (event) => setNewRegion(event.target.value) },
											react.createElement("option", { value: "cn" }, t("authRegionCn")),
											react.createElement("option", { value: "global" }, t("authRegionGlobal")),
										),
									)
								: null,
							newKind === "workbuddy" || newKind === "trae" || newKind === "qoder" || newKind === "custom"
								? react.createElement(
										"label",
										{ className: "dshc-form__row" },
										react.createElement("span", { className: "dshc-form__label" }, t("authFormId")),
										react.createElement("input", {
											value: newId, className: "dshc-input", style: { flex: "1 1 auto" },
											placeholder: newKind === "custom" ? t("authCustomIdPlaceholder") : "workbuddy4",
											onChange: (event) => setNewId(event.target.value.trim()),
										}),
									)
								: null,
							newKind === "workbuddy" && newRegion === "global"
								? react.createElement(
										"label",
										{ style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("input", { type: "checkbox", checked: newFollowDesktop === true, onChange: (event) => setNewFollowDesktop(event.target.checked) }),
										react.createElement("span", { className: "dshc-muted" }, t("authFormFollowDesktop")),
									)
								: null,
							newKind === "custom"
								? react.createElement(
									"div",
									{ style: { display: "flex", flexDirection: "column", gap: "6px" } },
									react.createElement("label", { className: "dshc-form__row" },
										react.createElement("span", { className: "dshc-form__label" }, t("authFormBaseUrl")),
										react.createElement("input", { value: newBaseUrl, className: "dshc-input", style: { flex: "1 1 auto" }, placeholder: "https://api.example.com/v1", onChange: (event) => setNewBaseUrl(event.target.value.trim()) }),
									),
									react.createElement("label", { className: "dshc-form__row" },
										react.createElement("span", { className: "dshc-form__label" }, t("authFormApiPath")),
										react.createElement("input", { value: newApiPath, className: "dshc-input", style: { flex: "1 1 auto" }, placeholder: "/chat/completions", onChange: (event) => setNewApiPath(event.target.value.trim()) }),
									),
									react.createElement("label", { className: "dshc-form__row", style: { alignItems: "flex-start" } },
										react.createElement("span", { className: "dshc-form__label", style: { paddingTop: "5px" } }, t("authFormModels")),
										react.createElement("textarea", { value: newModels, className: "dshc-textarea", rows: 2, placeholder: t("authCustomModelsPlaceholder"), onChange: (event) => setNewModels(event.target.value) }),
									),
									react.createElement(
										"label",
										{ style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("input", { type: "checkbox", checked: newAuthless === true, onChange: (event) => setNewAuthless(event.target.checked) }),
										react.createElement("span", { className: "dshc-muted" }, t("authCustomAuthless")),
									),
									react.createElement("div", { className: "dshc-muted" }, t("authCustomHint")),
								)
								: null,
							react.createElement(
								"label",
								{ className: "dshc-form__row" },
								react.createElement("span", { className: "dshc-form__label" }, t("authFormName")),
								react.createElement("input", {
									value: newName, className: "dshc-input", style: { flex: "1 1 auto" },
									placeholder: newKind === "workbuddy" ? "WorkBuddy 账号 4" : newKind === "trae" ? "Trae" : newKind === "qoder" ? "Qoder CN" : newKind === "doubao" ? "豆包工作" : t("authCustomNamePlaceholder"),
									onChange: (event) => setNewName(event.target.value),
								}),
							),
							react.createElement(
								"div",
								{ style: { display: "flex", gap: "6px" } },
								react.createElement(
									"button",
									{
										type: "button",
										className: "dshc-btn dshc-btn--primary",
										disabled: customFormBlocked,
										onClick: () => void act("create", {
											kind: newKind, id: newId, displayName: newName,
											...newKind === "custom" ? { baseUrl: newBaseUrl, apiPath: newApiPath, models: newModels, authless: newAuthless === true } : {},
											...newKind === "workbuddy" ? { region: newRegion } : {},
											...newKind === "workbuddy" && newRegion === "global" ? { followDesktop: newFollowDesktop === true } : {},
										}),
									},
									busy === "__form" ? t("authSaving") : t("authCreate"),
								),
								react.createElement("button", { type: "button", className: "dshc-btn", onClick: () => setAdding(false) }, t("authCancel")),
							),
							formNote === undefined ? null : react.createElement("div", { className: "dshc-muted", style: { whiteSpace: "pre-wrap" } }, formNote),
						);

			return react.createElement(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: "8px" } },
				react.createElement("div", { className: "dshc-hint" },
					react.createElement("div", null, t("authIntro")),
					react.createElement("div", { style: { marginTop: "4px" } }, t("authMigrate")),
				),
				...group(t("authSectionActive"), rows.filter((row) => row.configured === true)),
				...group(t("authSectionIdle"), rows.filter((row) => row.configured !== true)),
				addForm,
			);
		}

		function HubPanel(props) {
			const { t, status, setStatus, reload, loadError, busy } = props;
			const [claim, setClaim] = react.useState("idle");
			const [busyId, setBusyId] = react.useState(undefined);
			const [note, setNote] = react.useState(undefined);
			const [patchBusy, setPatchBusy] = react.useState(false);
			const [busyAll, setBusyAll] = react.useState(undefined);
			const [view, setView] = react.useState("channels");
			const claimResetTimer = react.useRef(null);
			const aliveRef = react.useRef(true);
			react.useEffect(() => {
				aliveRef.current = true;
				return () => {
					aliveRef.current = false;
					if (claimResetTimer.current !== null) clearTimeout(claimResetTimer.current);
				};
			}, []);

			const rows = status === undefined ? [] : status.channels;
			const summary = status === undefined ? undefined : status.summary;
			const prefs = status === undefined ? undefined : status.preferences;

			const onCheckinAll = async () => {
				if (claim === "busy") return;
				if (claimResetTimer.current !== null) { clearTimeout(claimResetTimer.current); claimResetTimer.current = null; }
				setClaim("busy");
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(CHECKIN_PATH, {
						method: "POST",
						headers: { accept: "application/json" },
					}, 30000);
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (body === undefined || !Array.isArray(body.results)) {
						setClaim("failed");
						setNote(`HTTP ${response.status}`);
						return;
					}
					setStatus((prev) => {
						if (prev === undefined) return prev;
						let next = prev.channels;
						for (const result of body.results) next = mergeClaim(next, result);
						return { ...prev, channels: next, summary: { ...prev.summary } };
					});
					setClaim("done");
					reload();
				} catch (error) {
					if (!aliveRef.current) return;
					setClaim("failed");
					setNote(error instanceof Error ? error.message : String(error));
				} finally {
					if (aliveRef.current) {
						claimResetTimer.current = setTimeout(() => { if (aliveRef.current) setClaim("idle"); }, 4000);
					}
				}
			};

			const onCheckinOne = async (row) => {
				if (busyId !== undefined) return;
				setBusyId(row.id);
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(`${CHECKIN_PATH}/${encodeURIComponent(row.id)}`, {
						method: "POST",
						headers: { accept: "application/json" },
					}, 25000);
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (!response.ok) {
						setNote((body && (body.message || body.error)) || `HTTP ${response.status}`);
					} else if (body !== undefined) {
						setStatus((prev) => (prev === undefined ? prev : { ...prev, channels: mergeClaim(prev.channels, body) }));
					}
					reload();
				} catch (error) {
					if (aliveRef.current) setNote(error instanceof Error ? error.message : String(error));
				} finally {
					if (aliveRef.current) setBusyId(undefined);
				}
			};

			const onToggleAll = async (row, disabled) => {
				if (busyAll !== undefined) return;
				setBusyAll(row.id);
				try {
					const response = await fetchWithTimeout(MODELS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.provider, all: true, disabled }),
					});
					if (!aliveRef.current) return;
					if (!response.ok) { setNote(`HTTP ${response.status}`); return; }
					setStatus((prev) => (prev === undefined ? prev : {
						...prev,
						channels: prev.channels.map((channel) =>
							channel.id === row.id
								? { ...channel, models: (channel.models ?? []).map((model) => ({ ...model, disabled })) }
								: channel,
						),
					}));
				} catch (error) {
					if (aliveRef.current) setNote(error instanceof Error ? error.message : String(error));
				} finally {
					if (aliveRef.current) setBusyAll(undefined);
				}
			};

			const onToggleModel = async (row, modelId, disabled) => {
				try {
					const response = await fetchWithTimeout(MODELS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.provider, model: modelId, disabled }),
					});
					if (!aliveRef.current) return;
					if (!response.ok) { setNote(`HTTP ${response.status}`); return; }
					setStatus((prev) => (prev === undefined ? prev : {
						...prev,
						channels: prev.channels.map((channel) =>
							channel.id === row.id
								? {
										...channel,
										models: (channel.models ?? []).map((model) =>
											model.id === modelId ? { ...model, disabled } : model,
										),
									}
								: channel,
						),
					}));
				} catch (error) {
					if (aliveRef.current) setNote(error instanceof Error ? error.message : String(error));
				}
			};

			const onToggleMaximumContext = async (row, enabled) => {
				try {
					const response = await fetchWithTimeout(SETTINGS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ useMaximumContextWindow: enabled }),
					});
					if (!aliveRef.current) return;
					if (!response.ok) { setNote(`HTTP ${response.status}`); return; }
					if (reload !== undefined) void reload();
				} catch (error) {
					if (aliveRef.current) setNote(error instanceof Error ? error.message : String(error));
				}
			};

			const onPatch = async (patch) => {
				setPatchBusy(true);
				try {
					const response = await fetchWithTimeout(SETTINGS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify(patch),
					});
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (!response.ok) { setNote(`HTTP ${response.status}`); return; }
					if (body !== undefined) {
						setStatus((prev) => (prev === undefined ? prev : { ...prev, preferences: body }));
					}
				} catch (error) {
					if (aliveRef.current) setNote(error instanceof Error ? error.message : String(error));
				} finally {
					if (aliveRef.current) setPatchBusy(false);
				}
			};

			const traeSlotOf = (row) => {
				const suffix = typeof row.id === "string" && row.id.startsWith("trae") ? row.id.slice(4) : "";
				return suffix === "" ? TRAE_BASE_PATH : `${TRAE_BASE_PATH}/${suffix}`;
			};

			const onTraeKeepalive = async (row) => {
				const response = await fetchWithTimeout(`${traeSlotOf(row)}/keepalive`, {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify({ action: "renew" }),
				});
				const body = await response.json().catch(() => undefined);
				if (body === undefined) return `HTTP ${response.status}`;
				if (body.state === "failed") return t("traeRenewFailed", { message: String(body.message ?? "") });
				const result = body.result;
				if (reload !== undefined) void reload();
				if (result !== undefined && result.renewed === true) {
					return t("traeRenewOk", { time: String(result.expiresAt ?? "") });
				}
				return t("traeRenewFailed", { message: String(result?.reason ?? result?.code ?? "no-op") });
			};

			const onTraeLogin = async (row) => {
				const wanted = typeof row?.userId === "string" ? row.userId : "";
				const response = await fetchWithTimeout(`${traeSlotOf(row)}/login`, {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify(wanted !== "" ? { action: "start", expectUserId: wanted } : { action: "start" }),
				});
				const body = await response.json().catch(() => undefined);
				if (body === undefined) return `HTTP ${response.status}`;
				if (body.state === "failed" || typeof body.url !== "string") {
					return t("traeLoginFailed", { message: String(body.message ?? "no url") });
				}
				try { window.open(body.url, "_blank", "noopener"); } catch {}
				return t("traeLoginStarted", { url: body.url, port: String(body.port ?? "") });
			};

			const onDoubaoLogin = async () => {
				const response = await fetchWithTimeout("/plugins/dsh-connect/doubao/login", {
					method: "POST",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify({ action: "start" }),
				}, 30000);
				const body = await response.json().catch(() => undefined);
				if (body === undefined) return t("doubaoLoginFailed", { message: "HTTP " + response.status });
				if (body.state === "failed" || body.started !== true) {
					return t("doubaoLoginFailed", { message: String(body.error ?? body.message ?? "no-op") });
				}
				void reload();
				return body.signedIn === true
					? t("doubaoAlreadySignedIn", { account: String(body.account ?? "") })
					: t("doubaoLoginStarted", { url: String(body.url ?? "") });
			};

			const claimable = summary === undefined ? 0 : summary.claimable;
			const claimLabel =
				claim === "busy"
					? t("checkinAllBusy")
					: claimable === 0
						? t("checkinAllNone")
						: t("checkinAll", { count: String(claimable) });

			const inAuth = view === "auth";
			const summaryChips = summary === undefined
				? react.createElement("span", { className: "dshc-muted" }, t("loading"))
				: react.createElement(
					react.Fragment,
					null,
					react.createElement("span", { className: "dshc-stat dshc-stat--ok" }, t("statSignedIn", { signedIn: String(summary.signedIn), total: String(summary.total) })),
					react.createElement("span", { className: "dshc-stat" }, t("statDone", { done: String(summary.done) })),
					claimable > 0 ? react.createElement("span", { className: "dshc-stat dshc-stat--warn" }, t("statClaimable", { count: String(claimable) })) : null,
					summary.manual > 0 ? react.createElement("span", { className: "dshc-stat" }, t("statManual", { manual: String(summary.manual) })) : null,
				);

			return react.createElement(
				"div",
				{ className: "dshc-surface" },
				react.createElement(
					"div",
					{ key: "head", className: "dshc-head" },
					react.createElement("span", { className: "dshc-title" }, inAuth ? t("authTitle") : t("panelTitle")),
					react.createElement(
						"div",
						{ className: "dshc-seg", role: "tablist" },
						react.createElement("button", { key: "tab-channels", type: "button", role: "tab", "aria-selected": !inAuth ? "true" : "false", className: !inAuth ? "dshc-seg__btn dshc-seg__btn--on" : "dshc-seg__btn", onClick: () => setView("channels") }, t("panelTitle")),
						react.createElement("button", { key: "tab-auth", type: "button", role: "tab", "aria-selected": inAuth ? "true" : "false", className: inAuth ? "dshc-seg__btn dshc-seg__btn--on" : "dshc-seg__btn", onClick: () => setView("auth") }, t("authTitle")),
					),
					react.createElement("button", { key: "refresh", type: "button", className: "dshc-btn", disabled: busy === true, onClick: () => reload() }, busy === true ? t("loading") : t("refresh")),
				),
				inAuth ? null : react.createElement("div", { key: "summary", className: "dshc-summary" }, summaryChips),
				react.createElement(
					"div",
					{ key: "body", className: "dshc-body" },
					inAuth
						? react.createElement(AuthSection, { t })
						: react.createElement(
								react.Fragment,
								null,
								...rows.map((row) =>
									react.createElement(ChannelRow, {
										key: row.id,
										row,
										t,
										busy: busyId === row.id || claim === "busy",
										onCheckin: onCheckinOne,
										onToggleModel,
										onToggleAll,
										onToggleMaximumContext,
										onTraeLogin,
										onTraeKeepalive,
										onDoubaoLogin,
										busyAll: busyAll === row.id,
									}),
								),
								rows.length === 0
									? react.createElement(
											"div",
											{ key: "empty", className: "dshc-muted", style: { display: "flex", alignItems: "center", gap: "8px", padding: "12px 0" } },
											react.createElement("span", null, loadError ? loadError : (status === undefined ? t("loading") : t("noChannels"))),
											loadError ? react.createElement("button", { type: "button", className: "dshc-btn", onClick: reload }, t("refresh")) : null,
										)
									: null,
								prefs === undefined ? null : react.createElement(Preferences, { key: "prefs", prefs, t, onPatch, busy: patchBusy }),
							),
				),
				inAuth
					? null
					: react.createElement(
							"div",
							{ key: "footer", className: "dshc-footer" },
							react.createElement(
								"button",
								{
									type: "button",
									className: "dshc-primary-btn",
									disabled: claim === "busy" || claimable === 0,
									onClick: onCheckinAll,
								},
								claimLabel,
							),
							note === undefined
								? null
								: react.createElement("span", { style: { color: TONE.error, fontSize: "12px", flexBasis: "100%" } }, t("checkinFailed", { message: note })),
						),
			);
		}

		function HubSettingsCard(props) {
			react.useEffect(() => { ensureHubStyle(); }, []);
			const { status, setStatus, loadError, busy, reload } = useHubStatus(false);
			return react.createElement(HubPanel, { t: safeT(props.t), status, setStatus, loadError, busy, reload, layout: "card" });
		}
		//#endregion

		//#region 文案
		const zh = {
			panelTitle: "渠道中心",
			nav: "渠道中心",
			noChannels: "暂无渠道",
			refreshModels: "更新模型",
			refreshModelsHint: "从源头重抓最新模型目录（Trae 会现场从桌面端导出）",
			refreshBusy: "更新中…",
			refreshAdded: "新增 {count} 个模型，已自动勾选：{names}",
			refreshEfforts: "{count} 个模型的思考档位已更新",
			refreshCurrent: "已是最新（{count} 个模型）",
			refreshFailed: "更新失败",
			sideTag: "可签 {claimable}",
			sideCount: "{count} 渠道",
			triggerHint: "查看各渠道额度与签到状态，可一键签到",
			refresh: "刷新",
			loading: "读取中…",
			statSignedIn: "已登录 {signedIn}/{total}",
			statDone: "已签 {done}",
			statClaimable: "可签 {count}",
			statManual: "待手动 {manual}",
			creditsLabel: "额度",
			creditsPackages: "{count} 个包",
			creditsUnknown: "额度未知",
			creditsUnavailable: "额度查询失败",
			resetAt: "重置 {time}", creditExpiry: "积分到期 {time}", creditExpiryEstimated: "积分到期（估算）{time}",
			models: "{count} 个模型",
			modelsSelected: "已选 {selected} / {count}",
			modelsHint: "点开配置该渠道在模型选择器里显示的模型",
			modelsSearchPlaceholder: "搜索模型名或 ID…",
			maxContextOn: "1M 上下文",
			maxContextOff: "默认窗口",
			maxContextOnHint: "正在用上游声明的最大窗口（如 deepseek-v4.1-flash 的 1M）。点击退回上游默认档。⚠️ 这是全局设置，所有国际版槽位一起变。",
			maxContextOffHint: "正在用上游声明的默认窗口（如 deepseek-v4.1-flash 的 300K）。点击改用最大窗口。⚠️ 这是全局设置，所有国际版槽位一起变。",
			productHint: "当前接入的产品：{product}（同一份凭据文件，由宿主导出时选择的产品决定）",
			modelsAllOffHint: "取消全部勾选 = 该渠道的模型不再出现在模型选择器里（仍然可以在这里全部勾回）",
			modelsCaption: "勾选 = 在模型选择器里显示；取消勾选即禁用",
			modelsAllOn: "全选",
			modelsAllOff: "全不选",
			authTitle: "认证",
			authIntro: "怎么认证：把这段话发给 AI ——「跑 scripts/ 下的脚本配好 dsh-camel-pool 三个渠道的凭据，WorkBuddy 登录要轮询到成功为止；完成后汇报各渠道状态与模型数，提醒我重启 DSH」。WorkBuddy 由 AI 生成登录链接，在浏览器点开登录即可；Trae / Qoder 在自己的客户端导出凭据后点「粘贴」。",
			authSignedIn: "已登录",
			authSignedOut: "未登录",
			authNoTarget: "该渠道的凭据落点不可知（对应环境变量没设），请用导出脚本或改 compose",
			authSave: "保存",
			authSaving: "写入中…",
			authSaved: "已保存",
			authPaste: "粘贴",
			authCollapse: "收起",
			authBack: "返回",
			authMigrate: "凭据统一存 connect-auth/（0600，不进 settings），写入后最多 30 秒生效",
			channelDisabled: "已禁用",
			channelDisable: "禁用",
			channelEnable: "启用",
			authIdle: "空闲",
			authAdd: "添加",
			authDelete: "删除",
			authConfirmDelete: "确认删除",
			authSlotHint: "粘贴凭据即可启用这个槽位",
			authDeleteWarn: "删除会移除该槽位的凭据文件；不可撤销，但随时可以重新粘贴。",
			authSectionActive: "已配置",
			authSectionIdle: "空闲槽位（粘贴凭据即可添加渠道）",
			authAddChannel: "+ 添加渠道",
			authFormKind: "类型",
			authFormRegion: "区域",
			authRegionCn: "国区（WorkBuddy）",
			authRegionGlobal: "国际版（WorkBuddy AI）",
			authFormId: "渠道 ID",
			authFormName: "显示名称",
			authFormFollowDesktop: "跟随桌面 App 的登录态（默认关：这个槽位只认自己的凭据）",
			authKindCustom: "自定义路由（任意 OpenAI 兼容 API）",
			authFormBaseUrl: "上游地址",
			authFormApiPath: "请求路径",
			authFormModels: "模型清单",
			authCustomIdPlaceholder: "线路名，如 my-proxy（小写字母开头，可含数字与连字符）",
			authCustomNamePlaceholder: "我的中转线路",
			authCustomModelsPlaceholder: "gpt-4o-mini\nclaude-3-5-sonnet\n（逗号或换行分隔，最多 64 个）",
			authCustomHint: "上游地址 + 路径拼成真正的 POST 目标（默认 /chat/completions）。建好槽位后在下面「粘贴」API Key —— 它会以 Authorization: Bearer 原样发出。provider 侧路由需要重启 DSH 才装载。",
			authCustomAuthless: "匿名线路（上游不校验 Authorization，不粘贴密钥也能用）",
			authCreate: "创建槽位",
			authCancel: "取消",
			authRename: "改名",
			authRenameOk: "保存名称",
			signedOut: "未登录",
			unavailable: "不可用",
			checkinClaim: "签到",
			checkinClaimed: "✓ 已领取",
			checkinDone: "✓ 已签到",
			checkinManual: "去 App 领取",
			checkinUnsupported: "不适用",
			checkinUnavailable: "无签到活动",
			checkinUnknown: "签到状态未知",
			checkinNone: "—",
			checkinBusy: "签到中…",
			checkinRetry: "重试签到",
			checkinAll: "一键签到（{count}）",
			checkinAllBusy: "签到中…",
			checkinAllNone: "今日无可签",
			checkinFailed: "签到请求失败：{message}",
			prefAutoCheckin: "打开面板时自动签到",
			traeRenew: "续期",
			traeRenewHint: "用本槽自己的 refresh token 换一份新链（一次性令牌，换完立刻原子落盘并回写桌面端）",
			traeRenewBusy: "续期中…",
			traeRenewOk: "已续期，新到期 {time}",
			traeRenewFailed: "续期失败：{message}",
			traeLoginAction: "登录",
			traeLoginHint: "走浏览器授权码登录（PKCE，回调打在 127.0.0.1 的回环端口）。refresh token 被判死时只有这条路",
			traeLoginBusy: "发起中…",
			traeLoginStarted: "已在浏览器打开登录页（回调端口 {port}）。若没弹出，手动打开：{url}",
			traeLoginFailed: "发起登录失败：{message}",
			authKindDoubao: "豆包工作（本机浏览器登录态）",
			doubaoLoginAction: "打开登录窗口",
			doubaoOpenWindow: "打开豆包窗口",
			doubaoOpening: "打开中…",
			doubaoLoginHint: "拉起一个独立 profile 的 Edge 打开豆包，扫码登录后这条渠道自动可用（不粘贴密钥）",
			doubaoLoginStarted: "已打开豆包登录页（{url}）。在弹出的浏览器里扫码登录，完成后点刷新即可。",
			doubaoAlreadySignedIn: "豆包已登录{account}",
			doubaoLoginFailed: "打开登录窗口失败：{message}",
		};

		const en = {
			panelTitle: "Connect Hub",
			nav: "Connect Hub",
			noChannels: "No channels",
			refreshModels: "Refresh models",
			refreshModelsHint: "Re-fetch the latest model catalog from the source (Trae exports from the desktop app on the spot)",
			refreshBusy: "Updating…",
			refreshAdded: "{count} new model(s), auto-enabled: {names}",
			refreshEfforts: "Thinking levels updated for {count} model(s)",
			refreshCurrent: "Up to date ({count} models)",
			refreshFailed: "Update failed",
			sideTag: "{claimable} to claim",
			sideCount: "{count} channels",
			triggerHint: "See every channel's credit and check-in state; one-click check-in",
			refresh: "Refresh",
			loading: "Loading…",
			statSignedIn: "Signed in {signedIn}/{total}",
			statDone: "Checked in {done}",
			statClaimable: "Claimable {count}",
			statManual: "Manual {manual}",
			creditsLabel: "Credit",
			creditsPackages: "{count} packages",
			creditsUnknown: "credit unknown",
			creditsUnavailable: "credit unavailable",
			resetAt: "resets {time}", creditExpiry: "credits expire {time}", creditExpiryEstimated: "credits expire (est.) {time}",
			models: "{count} models",
			modelsSelected: "{selected} / {count} on",
			modelsHint: "Pick which models this channel shows in the model picker",
			modelsSearchPlaceholder: "Search model name or ID…",
			maxContextOn: "1M context",
			maxContextOff: "default window",
			maxContextOnHint: "Using the largest window the upstream declares (e.g. deepseek-v4.1-flash's 1M). Click to fall back to the upstream default. ⚠️ Global setting — changes every WorkBuddy AI slot.",
			maxContextOffHint: "Using the upstream default window (e.g. deepseek-v4.1-flash's 300K). Click to use the largest declared window. ⚠️ Global setting — changes every WorkBuddy AI slot.",
			productHint: "Connected product: {product} (one shared credential file — whichever product the host export picked)",
			modelsAllOffHint: "Unchecking all = this channel's models disappear from the model picker (tick them back here)",
			modelsCaption: "Checked = shown in picker; uncheck to disable",
			modelsAllOn: "All on",
			modelsAllOff: "All off",
			authTitle: "Auth",
			authIntro: "How to sign in: paste this to your AI — \"Set up the dsh-camel-pool channel credentials by following the AI quick-start in the README\". For WorkBuddy the AI workflow produces a login link — open it in any browser; for Trae / Qoder, export the credential from the client and press Paste.",
			authSignedIn: "signed in",
			authSignedOut: "signed out",
			authNoTarget: "This channel's credential path is unknown (its env var is unset); use the export script or change compose",
			authSave: "Save",
			authSaving: "Writing…",
			authSaved: "Saved",
			authPaste: "Paste",
			authCollapse: "Collapse",
			authBack: "Back",
			authMigrate: "Credentials live in connect-auth/ (0600, never in settings); applies within 30s of writing",
			channelDisabled: "disabled",
			channelDisable: "Disable",
			channelEnable: "Enable",
			authIdle: "idle",
			authAdd: "Add",
			authDelete: "Delete",
			authConfirmDelete: "Confirm delete",
			authSlotHint: "Paste a credential to use this slot",
			authDeleteWarn: "Delete removes this slot's credential file. Not reversible, but you can paste it again anytime.",
			authSectionActive: "Configured",
			authSectionIdle: "Idle slots (paste a credential to add a channel)",
			authAddChannel: "+ Add channel",
			authFormKind: "Type",
			authFormRegion: "Region",
			authRegionCn: "China (WorkBuddy)",
			authRegionGlobal: "International (WorkBuddy AI)",
			authFormId: "Channel ID",
			authFormName: "Display name",
			authFormFollowDesktop: "Follow the desktop app's sign-in (off by default: this slot uses only its own credential)",
			authKindCustom: "Custom route (any OpenAI-compatible API)",
			authFormBaseUrl: "Upstream URL",
			authFormApiPath: "Request path",
			authFormModels: "Models",
			authCustomIdPlaceholder: "route name, e.g. my-proxy (lowercase, digits and dashes)",
			authCustomNamePlaceholder: "My relay",
			authCustomModelsPlaceholder: "gpt-4o-mini\nclaude-3-5-sonnet\n(comma or newline separated, up to 64)",
			authCustomHint: "URL + path makes the real POST target (default /chat/completions). After creating the slot, paste the API key below — it is sent verbatim as Authorization: Bearer. The provider-side route loads on the next DSH restart.",
			authCustomAuthless: "Anonymous route (upstream does not check Authorization; usable without a key)",
			authCreate: "Create slot",
			authCancel: "Cancel",
			authRename: "Rename",
			authRenameOk: "Save name",
			signedOut: "Not signed in",
			unavailable: "unavailable",
			checkinClaim: "Check in",
			checkinClaimed: "✓ Claimed",
			checkinDone: "✓ Checked in",
			checkinManual: "Claim in App",
			checkinUnsupported: "not applicable",
			checkinUnavailable: "no campaign",
			checkinUnknown: "check-in state unknown",
			checkinNone: "—",
			checkinBusy: "Checking…",
			checkinRetry: "Retry",
			checkinAll: "Check in all ({count})",
			checkinAllBusy: "Checking in…",
			checkinAllNone: "nothing to claim",
			checkinFailed: "Check-in request failed: {message}",
			prefAutoCheckin: "Auto check-in when the panel opens",
			traeRenew: "Renew",
			traeRenewHint: "Exchange this slot's own refresh token for a fresh chain (one-shot token: written atomically and echoed back to the desktop app)",
			traeRenewBusy: "Renewing…",
			traeRenewOk: "Renewed, new expiry {time}",
			traeRenewFailed: "Renew failed: {message}",
			traeLoginAction: "Sign in",
			traeLoginHint: "Browser auth-code sign-in (PKCE, callback on a 127.0.0.1 loopback port). This is the only way back once a refresh token is dead",
			traeLoginBusy: "Starting…",
			traeLoginStarted: "Login page opened (callback port {port}). If nothing opened, visit: {url}",
			traeLoginFailed: "Could not start sign-in: {message}",
			authKindDoubao: "Doubao Work (browser login)",
			doubaoLoginAction: "Open login window",
			doubaoOpenWindow: "Open Doubao window",
			doubaoOpening: "Opening…",
			doubaoLoginHint: "Launches a separate Edge profile to open Doubao; scan to sign in and the channel becomes available (no API key)",
			doubaoLoginStarted: "Doubao login page opened ({url}). Sign in there, then refresh.",
			doubaoAlreadySignedIn: "Doubao signed in{account}",
			doubaoLoginFailed: "Failed to open login window: {message}",
		};
		//#endregion

		//#region 插件入口
		const name = "dsh-connect-panel-client";
		const inject = ["slots", "locale"];
		const CONTRIBUTION_FAILED = "[dsh-connect] client contribution failed to load (host routes unaffected):";
		const HubBoundary = createContributionBoundary(react);

		function guarded(Component) {
			function Guarded(props) {
				const st = safeT(props && props.t);
				return react.createElement(
					HubBoundary,
					{ label: st("panelTitle"), retryLabel: st("refresh") },
					react.createElement(Component, props),
				);
			}
			Guarded.displayName = `Guarded(${Component.name || "Contribution"})`;
			return Guarded;
		}

		function guard(label, fn) {
			try {
				return fn();
			} catch (error) {
				console.error(CONTRIBUTION_FAILED + " " + label, error);
				return undefined;
			}
		}

		function apply(ctx) {
			const namespace = "dsh-camel-pool";
			guard("copy", () => {
				ctx.effect?.(() => ctx.locale?.register?.(namespace, { zh, en }), "dsh-connect: copy");
			});
			let t;
			try { t = ctx.locale?.bind?.(namespace); } catch { /* 使用内置文案 */ }
			if (typeof t !== "function") t = key => zh[key] ?? key;

			guard("settings card", () => {
				guard("settings card (0.1.x seam)", () =>
					ctx.slots.inject("settings.plugin.item", () =>
						guard("connect hub settings card", () =>
							ctx.slots.register(
								{
									name: "settings.plugin.item",
									key: "dsh-camel-pool",
									priority: 25,
									inject: () => ({ t: safeT(t) }),
								},
								guarded(HubSettingsCard),
							),
						) || (() => {}),
					),
				);
				guard("settings tab (0.2+ seam)", () =>
					ctx.slots.inject("settings.plugins.tab", () =>
						guard("connect hub settings tab", () =>
							ctx.slots.register(
								{
									name: "settings.plugins.tab",
									id: "dsh-camel-pool",
									order: 10,
									label: () => safeT(t)("panelTitle"),
									locale: namespace,
								},
								guarded(function HubSettingsTab(props) {
									return react.createElement(HubSettingsCard, {
										...(props ?? {}),
										t: safeT(typeof props?.t === "function" ? props.t : t),
									});
								}),
							),
						) || (() => {}),
					),
				);
			});
		}
		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		exports.HubSettingsCard = guarded(HubSettingsCard);

			return module.exports;
		})();

		const PCSS = [
		'.dcp-side{display:flex;align-items:center;gap:var(--cp-gap-md,8px);width:100%;box-sizing:border-box;padding:7px 10px;border:0;border-radius:var(--cp-radius-control,8px);background:transparent;color:inherit;font-size:13px;cursor:pointer;text-align:left;transition:background .15s ease,color .15s ease}',
		'.dcp-side:hover{background:var(--cp-hover,rgba(127,127,127,.10))}',
		'.dcp-side:focus-visible{background:var(--cp-hover,rgba(127,127,127,.10));outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:-2px}',
		'.dcp-side__ico{display:inline-flex;flex:none;width:16px;height:16px;color:var(--cp-ok,#2e9e6b)}',
		'.dcp-side__ico--warn{color:var(--cp-warn,#d99316)}',
		'.dcp-side__label{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-side__value{flex:none;font-variant-numeric:tabular-nums;font-weight:600;font-size:var(--cp-size-body,12px);color:var(--cp-ok,#2e9e6b)}',
		'.dcp-side__value--warn{color:var(--cp-warn,#d99316)}',
		'.dcp-side__value--off{color:var(--cp-text-3,#888)}',
		'.dcp-side__dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--cp-ok,#2e9e6b)}',
		'.dcp-side__dot--warn{background:var(--cp-warn,#d99316)}',
		'.dcp-side__dot--off{background:var(--cp-text-3,#888)}',
		'.dcp-side--rail{justify-content:center;padding:7px 0;position:relative}',
		'.dcp-side--rail .dcp-side__label,.dcp-side--rail .dcp-side__value{display:none}',
		'.dcp-side--rail .dcp-side__dot{position:absolute;top:5px;right:5px;width:5px;height:5px}',
		'.dcp-pop{position:fixed;z-index:9999;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;border-radius:var(--cp-radius-panel,14px);border:1px solid var(--cp-border-1,rgba(127,127,127,.22));background:var(--cp-bg-1,#fff);box-shadow:var(--dsw-shadow-lv2,0 12px 36px rgba(0,0,0,.22));color:var(--cp-text-1,#222);font-family:var(--cp-font);font-size:13px;backdrop-filter:blur(12px)}',
		'.dcp-pop:focus{outline:none}',
		'.dcp-head{display:flex;align-items:center;gap:var(--cp-gap-md,8px);flex:none;padding:11px 14px 9px;border-bottom:1px solid var(--cp-border-2,rgba(127,127,127,.14));background:linear-gradient(135deg,color-mix(in srgb,var(--cp-brand,#4c7cf3) 9%,transparent),transparent 70%)}',
		'.dcp-head__badge{flex:none;width:24px;height:24px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;background:var(--cp-brand-soft);color:var(--cp-brand,#4c7cf3);border:1px solid var(--cp-brand-border)}',
		'.dcp-head__title{flex:1;min-width:0;display:flex;align-items:baseline;gap:var(--cp-gap-md,8px);font-size:var(--cp-size-title,14px);font-weight:600;letter-spacing:.01em;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-head__state{flex:none;font-size:11px;font-weight:400;color:var(--cp-text-3,#888);font-variant-numeric:tabular-nums}',
		'.dcp-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:var(--cp-gap-sm,4px);padding:4px 10px;border:1px solid var(--cp-border-1,rgba(127,127,127,.22));border-radius:7px;background:var(--cp-bg-2);color:var(--cp-text-1);font-size:var(--cp-size-body,12px);font-weight:500;cursor:pointer;transition:background .15s ease,border-color .15s ease,opacity .15s ease}',
		'.dcp-btn:hover:not(:disabled){background:var(--cp-bg-3);border-color:var(--cp-brand-border)}',
		'.dcp-btn:focus-visible{background:var(--cp-hover,rgba(127,127,127,.1));outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		'.dcp-btn:disabled{opacity:.5;cursor:default}',
		'.dcp-btn--primary{border-color:var(--cp-brand-border);color:var(--cp-brand,#4c7cf3);background:var(--cp-brand-soft)}',
		'.dcp-btn--primary:hover:not(:disabled){background:color-mix(in srgb,var(--cp-brand,#4c7cf3) 24%,transparent)}',
		'.dcp-btn--solid{border-color:transparent;background:var(--cp-brand-solid,#2f6df0);color:var(--cp-brand-fg,#fff);font-weight:600}',
		'.dcp-btn--solid:hover:not(:disabled){background:var(--cp-brand-solid-hover,#407cf6)}',
		'.dcp-btn--sm{padding:2.5px 8px;font-size:11px;border-radius:6px}',
		'.dcp-btn--xs{padding:1px 6px;font-size:10px;border-radius:5px}',
		'.dcp-btn--icon{width:26px;height:26px;padding:0;font-size:15px;line-height:1}',
		'.dcp-live{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 14px;font-size:11px;color:var(--cp-warn,#d99316);background:var(--cp-warn-soft);border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-live--err{color:var(--cp-err,#dc4c46);background:var(--cp-err-soft)}',
		'.dcp-live--sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
		'.dcp-toast{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 14px;font-size:11px;border-bottom:1px solid var(--cp-border-2);background:var(--cp-ok-soft);color:var(--cp-ok,#2e9e6b)}',
		'.dcp-toast--err{background:var(--cp-err-soft);color:var(--cp-err,#dc4c46)}',
		'.dcp-toast__text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-cabar{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 14px;font-size:11px;border-bottom:1px solid var(--cp-border-2);color:var(--cp-text-2)}',
		'.dcp-cabar--warn{background:var(--cp-warn-soft);color:var(--cp-warn,#d99316)}',
		'.dcp-cabar__label{font-weight:600;flex:none}',
		'.dcp-cabar__value{flex:1;min-width:0;font-variant-numeric:tabular-nums;font-size:11px;font-weight:500}',
		'.dcp-cabar__tag{font-size:11px;opacity:.95}',
		'.dcp-brkbar{padding:8px 10px;margin-bottom:9px;border-radius:10px;border:1px solid color-mix(in srgb,var(--cp-warn) 34%,transparent);background:var(--cp-warn-soft);font-size:11px}',
		'.dcp-brkbar__head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}',
		'.dcp-brkbar__title{font-weight:600;color:var(--cp-warn,#d99316)}',
		'.dcp-brkbar__list{display:flex;flex-wrap:wrap;gap:5px}',
		'.dcp-brkbar__chip{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:6px;background:var(--cp-bg-1);border:1px solid var(--cp-border-2);font-size:10.5px;font-variant-numeric:tabular-nums}',
		'.dcp-expbar{padding:7px 9px;margin-bottom:9px;border-radius:9px;font-size:11px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);color:var(--cp-text-2)}',
		'.dcp-expbar__head{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap;color:var(--cp-text-3)}',
		'.dcp-expbar__head strong{color:var(--cp-text-1);font-size:12px}',
		'.dcp-expbar__chip{display:flex;align-items:center;flex-wrap:wrap;gap:3px 7px;width:100%;box-sizing:border-box;border:0;border-radius:6px;background:var(--cp-bg-1);padding:6px 7px;margin-top:5px;font:inherit;line-height:1.4;color:inherit;text-align:left;cursor:pointer;font-variant-numeric:tabular-nums}',
		'.dcp-expbar__chip:hover{background:var(--cp-hover)}',
		'.dcp-expbar__chip:focus-visible,.dcp-expbar__toggle:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		'.dcp-expbar__name{flex:1 1 64px;min-width:50px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:600;color:var(--cp-text-1)}',
		'.dcp-expbar__time{display:flex;align-items:center;gap:4px 6px;flex-wrap:wrap;margin-left:auto}',
		'.dcp-expbar__source{padding:1px 4px;background:var(--cp-bg-2);border-radius:4px;font-size:10px}',
		'.dcp-expbar__relative{color:var(--cp-text-1);font-weight:500}',
		'.dcp-expbar__chip--soon .dcp-expbar__relative{color:var(--cp-warn,#d99316);font-weight:700}',
		'.dcp-expbar__toggle{margin-left:auto;padding:2px 6px;border:0;border-radius:4px;background:transparent;color:var(--cp-brand,#4c7cf3);font:inherit;font-weight:600;cursor:pointer}',
		'.dcp-expbar__toggle:hover{background:var(--cp-hover)}',
		'.dcp-body{flex:1 1 auto;overflow:auto;padding:10px 14px 14px;scrollbar-width:thin;scroll-behavior:smooth}',
		'.dcp-total{padding:12px 13px;border-radius:var(--cp-radius-card,12px);border:1px solid var(--cp-ok-border,rgba(74,222,128,.36));background:linear-gradient(145deg,color-mix(in srgb,var(--cp-ok,#2e9e6b) 11%,var(--cp-bg-1)),color-mix(in srgb,var(--cp-brand,#4c7cf3) 6%,var(--cp-bg-1)));box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 4px 16px color-mix(in srgb,var(--cp-ok,#2e9e6b) 8%,transparent);margin-bottom:9px}',
		'.dcp-total--off{border-color:var(--cp-border-1);background:var(--cp-bg-2);box-shadow:none}',
		'.dcp-total__top{display:flex;align-items:center;justify-content:space-between;gap:8px}',
		'.dcp-total__label{font-size:var(--cp-size-caption,11px);font-weight:600;color:var(--cp-text-2);letter-spacing:.02em}',
		'.dcp-total__badges{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
		'.dcp-total__main{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-top:4px;flex-wrap:wrap}',
		'.dcp-total__value{font-size:28px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.15;letter-spacing:-.025em;color:var(--cp-ok,#2e9e6b)}',
		'.dcp-total__value--off{color:var(--cp-text-3)}',
		'.dcp-total__sub{margin-top:4px;font-size:11px;color:var(--cp-text-3)}',
		'.dcp-dist{display:flex;gap:2px;height:5px;border-radius:999px;overflow:hidden;margin-top:8px;background:color-mix(in srgb,var(--cp-text-3) 14%,transparent)}',
		'.dcp-dist__seg{height:100%;min-width:3px;transition:width .35s ease}',
		'.dcp-hero-actions{display:flex;align-items:center;gap:6px;margin-top:10px;padding-top:9px;border-top:1px solid color-mix(in srgb,var(--cp-border-2) 80%,transparent);flex-wrap:wrap}',
		'.dcp-meta{display:flex;flex-wrap:wrap;gap:4px 6px;font-size:11px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-meta__item{display:inline-flex;align-items:center;gap:3px}',
		'.dcp-sec{margin-top:11px}',
		'.dcp-sec:first-child{margin-top:0}',
		'.dcp-sec__head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px;flex-wrap:wrap}',
		'.dcp-sec__title{flex:1;min-width:0;display:inline-flex;align-items:center;gap:6px;font-size:var(--cp-size-caption,11px);font-weight:600;letter-spacing:.03em;color:var(--cp-text-2);text-transform:uppercase}',
		'.dcp-sec__title::before{content:" ";width:3px;height:11px;border-radius:2px;background:var(--cp-brand,#4c7cf3);opacity:.9}',
		'.dcp-routes-list{display:flex;flex-direction:column;gap:6px}',
		'.dcp-route-card{padding:8px 10px;border-radius:10px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);transition:border-color .15s ease,background .15s ease}',
		'.dcp-route-card:hover{border-color:var(--cp-border-1);background:color-mix(in srgb,var(--cp-bg-2) 70%,var(--cp-bg-1))}',
		'.dcp-route-card--burn{border-color:var(--cp-brand-border);background:color-mix(in srgb,var(--cp-brand) 6%,var(--cp-bg-2))}',
		'.dcp-route-card--err{border-color:color-mix(in srgb,var(--cp-err) 35%,transparent)}',
		'.dcp-route-card__top{display:flex;align-items:center;gap:7px;width:100%;box-sizing:border-box;padding:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer;min-width:0}',
		'.dcp-route-card__top:focus-visible{outline:2px solid var(--cp-brand);outline-offset:2px;border-radius:5px}',
		'.dcp-rank{flex:none;padding:0 5px;border-radius:5px;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;background:var(--cp-bg-3);color:var(--cp-text-2);border:1px solid var(--cp-border-2);line-height:16px}',
		'.dcp-rank--first{background:var(--cp-ok-soft);color:var(--cp-ok);border-color:var(--cp-ok-border)}',
		'.dcp-route-card__actions{display:flex;gap:6px;flex-wrap:wrap;flex-basis:100%}',
		'.dcp-route-card__detail{overflow-wrap:anywhere;margin-top:6px;padding-top:6px;border-top:1px dashed var(--cp-border-2);display:flex;flex-wrap:wrap;gap:4px 8px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-route-card__tags{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:5px}',
		'.dcp-row{display:flex;align-items:center;gap:var(--cp-gap-md,8px);padding:6px 6px;border-bottom:1px solid var(--cp-border-2);border-radius:7px;transition:background .15s ease}',
		'.dcp-row:hover{background:var(--cp-hover)}',
		'.dcp-row:last-child{border-bottom:0}',
		'.dcp-row--zero{opacity:.52}',
		'.dcp-row__main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}',
		'.dcp-row__line{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}',
		'.dcp-row__sub{display:flex;flex-wrap:wrap;overflow-wrap:anywhere;align-items:center;justify-content:space-between;gap:8px;min-width:0;margin-top:5px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-row__dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--cp-ok-bar,var(--cp-ok,#2e9e6b))}',
		'.dcp-row__dot--warn{background:var(--cp-warn-bar,var(--cp-warn,#d99316))}',
		'.dcp-row__dot--err{background:var(--cp-err-bar,var(--cp-err,#dc4c46))}',
		'.dcp-row__name{flex:1 1 auto;min-width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12.5px;font-weight:600;color:var(--cp-text-1)}',
		'.dcp-row__num{flex:none;font-variant-numeric:tabular-nums;font-size:12px;font-weight:700;color:var(--cp-text-1)}',
		'.dcp-row__bar{height:4px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 26%,transparent);overflow:hidden;margin-top:5px}',
		'.dcp-row__barfill{height:100%;border-radius:999px;background:var(--cp-ok-bar,var(--cp-ok,#2e9e6b))}',
		'.dcp-row__barfill--low{background:var(--cp-warn-bar,var(--cp-warn,#d99316))}',
		'.dcp-row__barfill--err{background:var(--cp-err-bar,var(--cp-err,#dc4c46))}',
		'.dcp-tag{flex:none;padding:1.5px 7px;border-radius:999px;border:1px solid var(--cp-border-2);font-size:10px;line-height:14px;font-weight:500;background:var(--cp-bg-3);color:var(--cp-text-2)}',
		'.dcp-tag--ok{background:var(--cp-ok-soft);border-color:var(--cp-ok-border);color:var(--cp-ok);font-weight:600}',
		'.dcp-tag--warn{background:var(--cp-warn-soft);border-color:var(--cp-warn-border);color:var(--cp-warn);font-weight:600}',
		'.dcp-tag--err{background:var(--cp-err-soft);border-color:var(--cp-err-border);color:var(--cp-err);font-weight:600}',
		'.dcp-tag--voucher{background:var(--cp-brand-soft);border-color:var(--cp-brand-border);color:var(--cp-brand);font-weight:600}',
		'.dcp-tag--burn{background:var(--cp-brand-soft);border-color:var(--cp-brand-border);color:var(--cp-brand);font-weight:600}',
		'.dcp-switch{display:flex;align-items:center;gap:var(--cp-gap-md,8px);width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--cp-border-2);border-radius:9px;background:var(--cp-bg-2);color:inherit;font-size:11.5px;cursor:pointer;text-align:left;transition:background .15s ease,border-color .15s ease}',
		'.dcp-switch:hover:not(:disabled){background:var(--cp-hover);border-color:var(--cp-border-1)}',
		'.dcp-switch:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:-2px}',
		'.dcp-switch:disabled{opacity:.55;cursor:default}',
		'.dcp-switch__text{flex:1;min-width:0;font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-switch__hint{display:block;margin-top:1.5px;font-size:10px;font-weight:400;color:var(--cp-text-3);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-switch__track{flex:none;width:28px;height:16px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 34%,transparent);position:relative;transition:background .15s ease}',
		'.dcp-switch__track--on{background:var(--cp-brand-solid,#2f6df0)}',
		'.dcp-switch__knob{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .15s ease}',
		'.dcp-switch__track--on .dcp-switch__knob{transform:translateX(12px)}',
		'.dcp-filterbar{display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap}',
		'.dcp-input{flex:1;min-width:120px;box-sizing:border-box;padding:5.5px 9px;border:1px solid var(--cp-border-1);border-radius:var(--cp-radius-control,8px);background:var(--cp-bg-1);color:inherit;font-size:11.5px;transition:border-color .15s ease}',
		'.dcp-input:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px;border-color:var(--cp-brand)}',
		'.dcp-more{margin-top:6px;width:100%;padding:5px;border:1px dashed var(--cp-border-1);border-radius:8px;background:transparent;color:var(--cp-text-2);font-size:11px;font-weight:500;cursor:pointer;transition:background .15s ease}',
		'.dcp-more:hover{background:var(--cp-hover)}',
		'.dcp-more:focus-visible{background:var(--cp-hover);outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		'.dcp-note{margin-top:10px;padding-top:8px;border-top:1px solid var(--cp-border-2);display:flex;align-items:center;gap:var(--cp-gap-md,8px);font-size:10.5px;color:var(--cp-text-3);word-break:break-all}',
		'.dcp-note__text{flex:1;min-width:0;opacity:.9;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-warn{color:var(--cp-warn)}',
		'.dcp-err{color:var(--cp-err)}',
		'.dcp-skeleton{display:grid;gap:var(--cp-gap-md,8px);padding:var(--cp-gutter,14px) 0;color:var(--cp-text-2);font-size:var(--cp-size-body,12px)}',
		'.dcp-skeleton__line{display:block;border-radius:var(--cp-radius-control,8px);height:28px;background:var(--cp-bg-2);border:1px solid var(--cp-border-2)}',
		'.dcp-skeleton__line:first-of-type{height:64px;background:var(--cp-brand-soft)}',
		'.dcp-skeleton__line:last-child{width:70%}',
		'.dcp-pref-feedback{display:flex;align-items:center;justify-content:space-between;gap:var(--cp-gap-md,8px);padding:6px 0;color:var(--cp-text-2);font-size:var(--cp-size-body,12px)}',
		'.dcp-pref-feedback--err{color:var(--cp-err);overflow-wrap:anywhere}',
		'.dcp-add__form .dcp-input[aria-invalid="true"]{border-color:var(--cp-err)}',
		'.dcp-add__form .dcp-model-list{min-height:48px;resize:vertical;font-family:var(--cp-mono)}',
		'.dcp-empty{padding:14px 0;font-size:11.5px;color:var(--cp-text-3);text-align:center}',
		'.dcp-card{margin-top:9px;padding:8px 10px;border-radius:10px;border:1px solid var(--cp-brand-border);background:color-mix(in srgb,var(--cp-bg-1) 76%,var(--cp-brand-soft))}',
		'.dcp-card__head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
		'.dcp-card__title{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:var(--cp-text-1)}',
		'.dcp-card__value{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-brand)}',
		'.dcp-card__sub{margin-top:2px;font-size:10.5px;color:var(--cp-text-2)}',
		'.dcp-card__bar{margin-top:5px;height:3.5px;border-radius:999px;background:color-mix(in srgb,var(--cp-brand) 22%,transparent);overflow:hidden}',
		'.dcp-card__barfill{height:100%;border-radius:999px;background:var(--cp-brand);transition:width .35s ease}',
		'.dcp-card__row{display:flex;align-items:center;gap:8px;padding:3px 0;border-top:1px dashed var(--cp-border-2);margin-top:4px;font-size:11px}',
		'.dcp-card__rowname{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-offers{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:6px 9px;margin-bottom:8px;border-radius:9px;border:1px solid color-mix(in srgb,var(--cp-ok) 28%,transparent);background:var(--cp-ok-soft);font-size:10.5px}',
		'.dcp-offers__label{font-weight:600;color:var(--cp-ok);margin-right:2px}',
		'.dcp-offers__chip{display:inline-flex;align-items:center;gap:4px;padding:1.5px 6px;border-radius:5px;background:var(--cp-bg-1);border:1px solid color-mix(in srgb,var(--cp-ok) 22%,transparent);color:var(--cp-text-1)}',
		'.dcp-offers__sub{color:var(--cp-ok);font-variant-numeric:tabular-nums;font-weight:600}',
		'.dcp-row:has(.dcp-expiry){flex-wrap:wrap}',
		'.dcp-expiry{max-width:100%;overflow-wrap:anywhere;font-size:10.5px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-switch--span{grid-column:1 / -1}',
		'.dcp-lib{margin-top:2px}',
		'.dcp-lib__head{display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap}',
		'.dcp-lib__count{flex:none;padding:1.5px 7px;border-radius:999px;font-size:10px;font-weight:600;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-lib__opts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:4px 0 8px}',
		'.dcp-lib__pills{display:inline-flex;gap:3px;flex:none}',
		'.dcp-lib__pill{padding:3px 8px;border:1px solid var(--cp-border-1);border-radius:999px;background:transparent;color:var(--cp-text-2);font-size:11px;cursor:pointer;transition:background .15s ease,color .15s ease}',
		'.dcp-lib__pill:hover{background:var(--cp-hover)}',
		'.dcp-lib__pill--on{border-color:var(--cp-brand);background:var(--cp-brand-soft);color:var(--cp-brand);font-weight:600}',
		'.dcp-lib__list{display:flex;flex-direction:column;gap:3px}',
		'.dcp-lib__item{display:flex;flex-direction:column;border-radius:8px;border:1px solid transparent;transition:background .15s ease,border-color .15s ease}',
		'.dcp-lib__item:hover{background:var(--cp-bg-2);border-color:var(--cp-border-2)}',
		'.dcp-lib__row{display:flex;align-items:center;gap:7px;width:100%;box-sizing:border-box;padding:5px 7px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;cursor:pointer}',
		'.dcp-lib__row:focus-visible{outline:2px solid var(--cp-brand);outline-offset:-2px}',
		'.dcp-lib__sub{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:3px 8px 7px 32px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-lib__rank{flex:none;width:19px;height:19px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;background:var(--cp-bg-3);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-text-3)}',
		'.dcp-lib__rank--top{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-lib__main{flex:1;min-width:0;display:flex;align-items:center;gap:6px}',
		'.dcp-lib__name{font-size:12px;font-weight:500;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-lib__src{display:inline-flex;flex-wrap:wrap;align-items:center;gap:3px}',
		'.dcp-lib__chip{padding:0 5px;border-radius:999px;font-size:9.5px;line-height:15px;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-lib__chip--latch{background:var(--cp-ok-soft);color:var(--cp-ok);font-weight:600}',
		'.dcp-lib__tags{flex:none;display:flex;align-items:center;gap:4px}',
		'.dcp-lib__free{padding:1px 6px;border-radius:999px;font-size:9.5px;font-weight:600;background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-lib__rate{padding:1px 6px;border-radius:999px;font-size:9.5px;font-variant-numeric:tabular-nums;background:var(--cp-bg-3);color:var(--cp-text-3)}',
		'.dcp-lib__effort{display:inline-flex;align-items:center;gap:4px;padding:1.5px 7px;border-radius:999px;font-size:9.5px;font-weight:600;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-tabs{display:flex;gap:3px;flex:none;margin:8px 14px 0;padding:3px;border-radius:10px;background:var(--cp-bg-2);border:1px solid var(--cp-border-2)}',
		'.dcp-tab{position:relative;flex:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:5px 6px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--cp-text-2);font-size:var(--cp-size-body,12px);font-weight:500;cursor:pointer;transition:background .15s ease,color .15s ease,box-shadow .15s ease}',
		'.dcp-tab:hover{color:var(--cp-text-1)}',
		'.dcp-tab:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px}',
		'.dcp-tab--on{background:color-mix(in srgb,var(--cp-brand) 16%,var(--cp-bg-1));border-color:var(--cp-brand-border);box-shadow:0 1px 3px rgba(0,0,0,.14);color:var(--cp-brand);font-weight:600}',
		'.dcp-tab__dot{width:5px;height:5px;border-radius:50%;background:var(--cp-warn)}',
		'.dcp-usage{display:flex;flex-direction:column;gap:8px}',
		'.dcp-usage__tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
		'.dcp-usage__tab{padding:3.5px 9px;border:1px solid var(--cp-border-1);border-radius:7px;background:transparent;color:var(--cp-text-2);font-size:11px;font-weight:500;cursor:pointer}',
		'.dcp-usage__tab:hover{background:var(--cp-hover)}',
		'.dcp-usage__tab--on{border-color:var(--cp-brand);background:var(--cp-brand-soft);color:var(--cp-brand);font-weight:600}',
		'.dcp-usage__range{margin-left:auto;font-size:10.5px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}',
		'.dcp-usage__stat{padding:7px 9px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2)}',
		'.dcp-usage__stat-label{font-size:10px;color:var(--cp-text-3)}',
		'.dcp-usage__stat-value{margin-top:2px;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-usage__stat-sub{margin-top:1px;font-size:9.5px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__h3{margin-top:4px;display:flex;align-items:center;justify-content:space-between;gap:8px}',
		'.dcp-usage__plat{padding:6px 8px;margin-bottom:5px;border-radius:8px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2)}',
		'.dcp-health__row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;padding:5px 0;border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-health__row .dcp-usage__plat-name{flex:1 1 80px}',
		'.dcp-health__rate{flex:0 0 158px;text-align:right;margin-left:auto;color:var(--cp-text-2);font-size:11px;font-variant-numeric:tabular-nums}',
		'.dcp-health__days{display:flex;gap:2px}',
		'.dcp-health__head,.dcp-health__head .dcp-usage__plat-name,.dcp-health__head .dcp-health__rate{font-size:10px;font-weight:500;color:var(--cp-text-3)}',
		'.dcp-health__head .dcp-health__days span{width:16px;text-align:center;font-variant-numeric:tabular-nums}',
		'.dcp-health__day{width:16px;line-height:18px;text-align:center;border-radius:4px;font-size:11px;font-weight:600}',
		'.dcp-health__day.dcp-rate-pill--idle{background:var(--cp-bg-2);color:var(--cp-text-3)}',
		'.dcp-usage__plat-head{display:flex;align-items:center;gap:8px}',
		'.dcp-usage__plat-name{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;font-weight:600}',
		'.dcp-usage__muted{margin-top:4px;display:flex;align-items:center;flex-wrap:wrap;gap:4px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-rate-pill{padding:0 6px;border-radius:999px;font-size:9.5px;font-weight:600;font-variant-numeric:tabular-nums}',
		'.dcp-rate-pill--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-rate-pill--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		'.dcp-rate-pill--err{background:var(--cp-err-soft);color:var(--cp-err)}',
		'.dcp-usage__trend{display:flex;align-items:flex-end;gap:3px;height:62px;padding:6px 6px 4px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2)}',
		'.dcp-usage__trend-col{flex:1;height:100%;display:flex;align-items:flex-end;background:transparent;border:0;padding:0;cursor:pointer}',
		'.dcp-usage__trend-col:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px;border-radius:3px}',
		'.dcp-usage__trend-bar{width:100%;border-radius:3px 3px 0 0;background:var(--cp-brand-solid,var(--cp-brand))}',
		'.dcp-usage__trend-col:hover .dcp-usage__trend-bar,.dcp-usage__trend-col--active .dcp-usage__trend-bar{background:var(--cp-ok-bar,var(--cp-ok));opacity:1!important}',
		'.dcp-usage__trend-readout{font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--cp-brand)}',
		'.dcp-usage__fail{color:var(--cp-err);font-weight:600}',
		'.dcp-usage__trend-labels{display:flex;justify-content:space-between;font-size:10px;color:var(--cp-text-3)}',
		'.dcp-usage__foot{font-size:10px;color:var(--cp-text-3);line-height:1.45}',
		'.dcp-usage__warn{padding:7px 9px;border-radius:8px;background:var(--cp-warn-soft);border:1px solid color-mix(in srgb,var(--cp-warn) 38%,transparent);color:var(--cp-warn);font-size:10.5px;line-height:1.45}',
		'.dcp-add{margin:6px 0 9px;padding:10px;border:1px solid var(--cp-border-1);border-radius:10px;background:var(--cp-bg-2)}',
		'.dcp-add__tabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px}',
		'.dcp-add__tab{padding:3px 8px;border:1px solid var(--cp-border-2);border-radius:7px;background:var(--cp-bg-1);color:var(--cp-text-2);font-size:11px;font-weight:500;cursor:pointer;transition:background .15s ease,border-color .15s ease}',
		'.dcp-add__tab:hover{background:var(--cp-hover)}',
		'.dcp-add__tab--on{border-color:var(--cp-brand);background:var(--cp-brand-soft);color:var(--cp-brand);font-weight:600}',
		'.dcp-add__hint{margin:2px 0 6px;font-size:10.5px;line-height:1.5;color:var(--cp-text-3)}',
		'.dcp-add__card{padding:4px 0 0}',
		'.dcp-add__slot{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:5px 7px;margin-bottom:4px;border-radius:7px;background:var(--cp-bg-1);border:1px solid var(--cp-border-2)}',
		'.dcp-add__name{font-size:11.5px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-add__acc{flex:1;min-width:0;font-size:10.5px;color:var(--cp-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-add__form{display:flex;flex-direction:column;gap:5px;margin-top:4px}',
		'.dcp-add__form .dcp-input{flex:0 0 auto;width:100%;font-size:11px}',
		'.dcp-add__row{display:flex;gap:5px;align-items:center;margin-top:4px}',
		'.dcp-add__row .dcp-input{flex:1 1 auto;min-width:0;font-size:11px}',
		'.dcp-add__msg{margin-top:7px;padding:5px 8px;border-radius:6px;font-size:10.5px;line-height:1.45}',
		'.dcp-add__msg--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-add__msg--err{background:var(--cp-err-soft);color:var(--cp-err)}',
		'@media (prefers-reduced-motion: reduce){.dcp-side,.dcp-btn,.dcp-switch__track,.dcp-switch__knob,.dcp-lib__row,.dcp-body,.dcp-tab,.dcp-row{transition:none;scroll-behavior:auto}}',
		].join('');

		// 两个视图共用的首屏占位。刷新已有数据时保留卡片和滚动位置。
		function poolPendingRows(t) {
			return react.createElement('div', { className: 'dcp-skeleton', role: 'status' },
				t('loading'),
				[0, 1, 2].map(key => react.createElement('span', { key, className: 'dcp-skeleton__line', 'aria-hidden': 'true' })));
		}

		// 固定七日视图独立于日、周、月筛选。成功率以尝试次数加权，空白日不算失败。
		function poolRouteHealth(rows, t, fmt) {
			if (!Array.isArray(rows)) return null;
			const count = r => t('healthCount', { ok: fmt(r.served), total: fmt(r.served + r.failed) });
			const routes = rows.filter(r => r && Array.isArray(r.days));
			return react.createElement('div', { className: 'dcp-health' },
				react.createElement('div', { className: 'dcp-sec__title dcp-usage__h3' }, t('healthTitle')),
				react.createElement('div', { className: 'dcp-usage__muted' }, routes.length ? t('healthHint') : t('healthNone')),
				routes.length ? react.createElement('div', { className: 'dcp-health__row dcp-health__head' },
					react.createElement('span', { className: 'dcp-usage__plat-name' }, t('healthRoute')),
					react.createElement('span', { className: 'dcp-health__days' }, ...routes[0].days.filter(Boolean).map(d =>
						react.createElement('span', { key: d.date, title: d.date }, String(d.date).slice(-2)))),
					react.createElement('span', { className: 'dcp-health__rate' }, t('healthRate'))) : null,
				...routes.map(r => react.createElement('div', { key: r.key, className: 'dcp-health__row' },
					react.createElement('span', { className: 'dcp-usage__plat-name', title: r.displayName || r.key }, r.displayName || r.key),
					react.createElement('span', { className: 'dcp-health__days' }, ...r.days.filter(Boolean).map(d => {
						const [tone, mark] = d.failed ? (d.served ? ['warn', '!'] : ['err', '×']) : (d.served ? ['ok', '✓'] : ['idle', '–']);
						const label = d.date + ' · ' + (d.served || d.failed ? count(d) : t('healthNone'));
						return react.createElement('span', { key: d.date, className: 'dcp-health__day dcp-rate-pill--' + tone,
							title: label, role: 'img', 'aria-label': label }, mark);
					})),
					react.createElement('span', { className: 'dcp-health__rate' }, Number.isFinite(r.successRate)
						? r.successRate + '% · ' + count(r) : t('healthNone')))));
		}

		// 余额快照决定可计入的钱包，账本只提供历史速率。共享槽各自记录直扣，
		// 同一天的余额下降可能重复观测，取最大读数和直扣合计中较大者。
		function poolForecast(doc, { routes, measuredBalance, t, fmt }) {
			if (!Array.isArray(doc.creditHistory) || !Array.isArray(routes)) return null;
			const dayMs = 86400000;
			const now = Date.parse(doc.generatedAt);
			if (!Number.isFinite(now)) return null;
			const history = doc.creditHistory.slice(-7);
			const dayCount = history.length;
			const wallets = new Map();
			for (const r of routes) {
				const balance = measuredBalance(r);
				if (!Number.isFinite(balance)) continue;
				const key = r.balanceOwner || r.key;
				if (!wallets.has(key)) wallets.set(key, { key, route: r, balance: Math.max(0, balance), spent: 0 });
			}
			const h = react.createElement;
			const title = h('div', { className: 'dcp-sec__title dcp-usage__h3' }, t('forecastTitle'));
			const muted = message => h('div', { className: 'dcp-usage__muted' }, message);
			if (!wallets.size) return h('div', { className: 'dcp-forecast' }, title, muted(t('forecastNone')));
			const owners = new Map(routes.filter(Boolean).map(r => [r.key, r.balanceOwner || r.key]));
			const valid = n => Number.isFinite(n) && n > 0 ? n : 0;
			function dailyCost(day) {
				const costs = new Map();
				for (const p of Array.isArray(day?.platforms) ? day.platforms : []) {
					const key = owners.get(p?.key);
					if (!wallets.has(key)) continue;
					const item = costs.get(key) || { direct: 0, drop: 0 };
					item.direct += valid(p.directCredits);
					item.drop = Math.max(item.drop, valid(p.credits));
					costs.set(key, item);
				}
				return costs;
			}
			const amount = item => Math.max(item.direct, item.drop);
			for (const day of history) {
				for (const [key, item] of dailyCost(day)) wallets.get(key).spent += amount(item);
			}
			const today = [...dailyCost(doc.windows.day).values()].reduce((sum, item) => sum + amount(item), 0);
			const rows = [...wallets.values()];
			const date = shanghaiDateStr;
			const tag = message => h('span', { className: 'dcp-tag dcp-tag--warn' }, message);
			function estimate(balance, spent) {
				if (balance === 0) return { label: t('forecastEmpty') };
				if (dayCount < 3) return { label: t('forecastWait') };
				if (!spent) return { label: t('forecastIdle') };
				const avg = spent / dayCount;
				const days = balance / avg;
				const label = days > 365 ? t('forecastFar') : days < 0.1 ? t('forecastSoon')
					: t('forecastDays', { n: fmt(Math.round(days * 10) / 10) });
				const end = now + days * dayMs;
				const rate = t('forecastDaily', { n: avg < 0.01 ? '<0.01' : fmt(avg) });
				return { label, end, low: days <= 3, detail: days > 365 ? rate : rate + ' · ' + t('forecastEnd', { date: date(end) }) };
			}
			const left = n => t('forecastLeft', { n: fmt(n) });
			const balance = rows.reduce((sum, r) => sum + r.balance, 0);
			const total = estimate(balance, rows.reduce((sum, r) => sum + r.spent, 0));
			let expiryRisk = false;
			const breakdown = rows.map(({ key, route, balance, spent }) => {
				const result = estimate(balance, spent);
				const expiry = Math.min(...[route.expiringAt, route.expiry].map(Date.parse).filter(ms => ms > now));
				const risk = balance > 0 && Number.isFinite(expiry) && (expiry < result.end || expiry - now <= 3 * dayMs);
				if (risk) expiryRisk = true;
				const expiryText = risk ? (route.expiryEstimated ? t('expiryEstimated') + ' ' : '') +
					t('forecastExpiry', { date: date(expiry) }) : '';
				return h('div', { key, className: 'dcp-usage__plat' },
					h('div', { className: 'dcp-usage__plat-head' },
						h('span', { className: 'dcp-usage__plat-name' }, route.displayName || key),
						h('strong', { className: 'dcp-row__num' }, result.label)),
					muted([route.balanceOwner ? t('forecastShared') : '', left(balance), result.detail].filter(Boolean).join(' · ')),
					result.low ? tag(t('forecastLow')) : null, risk ? tag(expiryText) : null);
			});
			return h('div', { className: 'dcp-forecast dcp-usage__stat' }, title,
				h('div', { className: 'dcp-usage__stat-value' }, total.label),
				muted([left(balance), t('forecastToday', { n: fmt(today) }), total.detail].filter(Boolean).join(' · ')),
				total.low ? tag(t('forecastLow')) : null, expiryRisk ? tag(t('forecastRisk')) : null,
				dayCount >= 3 ? muted(t('forecastBasis', { n: dayCount })) : null,
				h('details', null, h('summary', { className: 'dcp-sec__title', style: { cursor: 'pointer', marginTop: '8px' } },
					t('forecastBreakdown', { n: rows.length })), ...breakdown));
		}

		function PoolUsageSection(props) {
		const { fmt, pct } = props;
		function tokenTotal(obj) {
		const tok = obj && obj.tokens ? obj.tokens : {};
		return Number(tok.total) || (Number(tok.input || 0) + Number(tok.output || 0));
		}
		const t = props.t;
		const doc = props.doc;
		const [win, setWin] = react.useState('day');
		const [showIdle, setShowIdle] = react.useState(false); // ux-v33: 零活动平台默认折叠
		const [hoveredDay, setHoveredDay] = react.useState(null);
		const hasDay = Boolean(doc?.windows?.day);
		const memo = (fn, deps) => (typeof react.useMemo === 'function' ? react.useMemo(fn, deps) : fn());
		const forecastEl = memo(() => (!hasDay || props.failed ? null : poolForecast(doc, props)), [hasDay, props.failed, doc, props.routes, props.measuredBalance, t, fmt]);
		const healthEl = memo(() => (!hasDay ? null : poolRouteHealth(doc.health, t, fmt)), [hasDay, doc && doc.health, t, fmt]);
		const bodyMemo = memo(() => {
		if (!hasDay) return null;
		const w = doc.windows[win] || doc.windows.day;
		const platforms = Array.isArray(w.platforms) ? w.platforms.filter(Boolean) : [];
		const isIdlePlat = (p) => (Number(p.requests) || 0) === 0 && (Number(tokenTotal(p)) || 0) === 0 && (Number(p.credits) || 0) === 0;
		const idleCount = platforms.filter(isIdlePlat).length;
		const shownPlatforms = showIdle ? platforms : platforms.filter((p) => !isIdlePlat(p));
		const maxPlat = Math.max(1, ...platforms.map((p) => Number(p.requests) || 0));
		const stat = (label, value, sub) => react.createElement('div', { key: label, className: 'dcp-usage__stat', title: label + ': ' + value + (sub ? ' (' + sub + ')' : '') },
		react.createElement('div', { className: 'dcp-usage__stat-label' }, label),
		react.createElement('div', { className: 'dcp-usage__stat-value' }, value),
		sub ? react.createElement('div', { className: 'dcp-usage__stat-sub' }, sub) : null);
		const inTok = Number(w.tokens && w.tokens.input) || 0;
		const cacheTok = Number(w.tokens && w.tokens.cacheRead) || 0;
		const cacheHit = (inTok + cacheTok) > 0 ? Math.round((cacheTok / (inTok + cacheTok)) * 100) : null;
		const reqOk = Number(w.served) || 0;
		const reqFail = Number(w.failed) || 0;
		const reqRate = (reqOk + reqFail) > 0 ? Math.round((reqOk / (reqOk + reqFail)) * 100) : null;
		const rangeShort = String(w.from || '').slice(5) + ' ~ ' + String(w.to || '').slice(5);
		const allCredits = Number(doc.windows && doc.windows.all && doc.windows.all.credits) || 0;
		const curCredits = Number(props.currentCredits);
		const creditsInflated = Number.isFinite(curCredits) && curCredits > 0 && allCredits > curCredits * 3 && (allCredits - curCredits) > 1000;
		const statsGrid = react.createElement('div', { className: 'dcp-usage__grid' },
		stat(t('usageCredits'), fmt(w.credits)),
		stat(t('usageTokens'), fmt(tokenTotal(w))),
		stat(t('usageInput'), fmt(w.tokens && w.tokens.input)),
		stat(t('usageOutput'), fmt(w.tokens && w.tokens.output)),
		stat(t('usageCache'), fmt(w.tokens && w.tokens.cacheRead), cacheHit !== null ? t('cacheHitRate', { value: cacheHit }) : ''),
		stat(t('usageRequests'), fmt(w.requests) + ' / ' + fmt(w.failed), reqRate !== null ? t('usageSuccess', { value: reqRate }) : ''));
		const platformList = platforms.length === 0
		? react.createElement('div', { className: 'dcp-empty' }, t('usageEmpty'))
		: react.createElement('div', null, ...shownPlatforms.map((p) => {
		const credits = Number(p.credits) || 0;
		const reqs = Number(p.requests) || 0;
		const models = Array.isArray(p.models) ? p.models.filter(Boolean).slice(0, 3) : [];
		const width = pct(reqs, maxPlat);
		const sharePct = (Number(w.requests) || 0) > 0 ? Math.round((reqs / (Number(w.requests) || 1)) * 100) : 0;
		const servedN = Number(p.served) || 0;
		const failedN = Number(p.failed) || 0;
		const okRate = (servedN + failedN) > 0 ? Math.round((servedN / (servedN + failedN)) * 100) : null;
		const rateClass = okRate === null ? '' : (okRate >= 95 ? 'dcp-rate-pill dcp-rate-pill--ok' : (okRate >= 70 ? 'dcp-rate-pill dcp-rate-pill--warn' : 'dcp-rate-pill dcp-rate-pill--err'));
		const modelStr = models.length > 0 ? ' · ' + models.map((m) => String(m.name)).join(', ') : '';
		return react.createElement('div', { key: p.key, className: 'dcp-usage__plat' },
		react.createElement('div', { className: 'dcp-usage__plat-head' },
		react.createElement('span', { className: 'dcp-usage__plat-name' }, String(p.displayName || p.key)),
		react.createElement('span', { className: 'dcp-row__num' }, fmt(tokenTotal(p)) + ' tok · ' + fmt(reqs) + ' req')),
		react.createElement('div', { className: 'dcp-row__bar' },
		react.createElement('div', { className: 'dcp-row__barfill', style: { width: width + '%' } })),
		react.createElement('div', { className: 'dcp-usage__muted', title: modelStr ? t('usageTopModels') + ': ' + models.map((m) => String(m.name)).join(', ') : '' },
		react.createElement('span', null, fmt(credits) + ' cr · ok ' + fmt(p.served) + ' · '),
		react.createElement('span', { className: failedN > 0 ? 'dcp-usage__fail' : undefined }, 'fail ' + fmt(p.failed)),
		okRate === null ? null : react.createElement('span', { className: rateClass }, t('usageSuccess', { value: okRate })),
		react.createElement('span', null, t('usageShare', { value: sharePct }) + modelStr)));
		}));
		return { w, rangeShort, statsGrid, creditsInflated, platformList, idleCount };
		}, [hasDay, doc, win, showIdle, props.currentCredits, t, fmt, pct]);
		const trendMeta = memo(() => {
		if (!hasDay) return { trend: [], maxTrend: 1, peakTrendReqs: 0 };
		const trend = Array.isArray(doc.trend) ? doc.trend.filter(Boolean) : [];
		const maxTrend = Math.max(1, ...trend.map((d) => Number(d.requests) || 0));
		const peakTrendReqs = trend.reduce((m, d) => Math.max(m, Number(d.requests) || 0), 0);
		return { trend, maxTrend, peakTrendReqs };
		}, [hasDay, doc && doc.trend]);
		if (!hasDay) {
		if (!props.failed && doc === undefined) return poolPendingRows(t);
		return react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-empty' }, t('usageFailed')),
		react.createElement('div', { style: { display: 'flex', justifyContent: 'center' } },
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: props.busy, onClick: props.reload }, props.busy ? t('refreshing') : t('retry'))));
		}
		const keys = ['day', 'week', 'month', 'all'];
		const labels = { day: 'usageDay', week: 'usageWeek', month: 'usageMonth', all: 'usageAll' };
		const { w, rangeShort, statsGrid, creditsInflated, platformList, idleCount } = bodyMemo;
		const { trend, maxTrend, peakTrendReqs } = trendMeta;
		return react.createElement('div', { className: 'dcp-usage' },
		props.failed ? react.createElement('div', { className: 'dcp-toast dcp-toast--err', role: 'status', style: { marginBottom: '8px' } },
			react.createElement('span', { className: 'dcp-toast__text' }, t('usageFailed')),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: props.busy, onClick: props.reload }, props.busy ? t('refreshing') : t('retry'))) : null,
		forecastEl,
		react.createElement('div', { className: 'dcp-usage__tabs' },
		...keys.map((k) => react.createElement('button', {
		key: k, type: 'button', className: k === win ? 'dcp-usage__tab dcp-usage__tab--on' : 'dcp-usage__tab',
		onClick: () => setWin(k),
		}, t(labels[k]))),
		react.createElement('span', { className: 'dcp-usage__range', title: t('usageRange') + ' ' + String(w.from) + ' ～ ' + String(w.to) + ' · ' + String(doc.timezone) }, rangeShort)),
		statsGrid,
		creditsInflated ? react.createElement('div', { className: 'dcp-usage__warn' }, t('usageWarn')) : null,
		react.createElement('div', { className: 'dcp-sec__title dcp-usage__h3' }, t('usageByPlatform')),
		platformList,
		idleCount > 0 ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => setShowIdle((v) => !v) }, showIdle ? t('hideIdle') : t('showIdle', { count: idleCount })) : null,
		healthEl,
		react.createElement('div', { className: 'dcp-usage__h3' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('usageTrend')),
		react.createElement('span', { className: 'dcp-usage__trend-readout' }, hoveredDay ? (String(hoveredDay.date).slice(5) + ' · ' + fmt(hoveredDay.requests) + ' req · ' + fmt(hoveredDay.credits) + ' cr') : (peakTrendReqs > 0 ? t('trendPeak', { value: fmt(peakTrendReqs) }) : ''))),
		react.createElement('div', { className: 'dcp-usage__trend' }, ...trend.map((d) => {
		const h = Math.max(4, Math.round(((Number(d.requests) || 0) / maxTrend) * 100));
		const active = hoveredDay && hoveredDay.date === d.date;
		return react.createElement('button', {
		key: d.date, type: 'button',
		className: active ? 'dcp-usage__trend-col dcp-usage__trend-col--active' : 'dcp-usage__trend-col',
		title: String(d.date) + ' · ' + fmt(d.requests) + ' req · ' + fmt(d.credits) + ' cr',
		'aria-label': String(d.date) + ' · ' + fmt(d.requests) + ' req · ' + fmt(d.credits) + ' cr',
		onMouseEnter: () => setHoveredDay(d),
		onMouseLeave: () => setHoveredDay((cur) => (cur && cur.date === d.date ? null : cur)),
		onFocus: () => setHoveredDay(d),
		onBlur: () => setHoveredDay((cur) => (cur && cur.date === d.date ? null : cur)),
		}, react.createElement('div', { className: 'dcp-usage__trend-bar', style: { height: h + '%', opacity: (Number(d.requests) || 0) > 0 ? 1 : 0.25 } }));
		})),
		react.createElement('div', { className: 'dcp-usage__trend-labels' },
		react.createElement('span', null, trend.length > 0 ? String(trend[0].date).slice(5) : ''),
		react.createElement('span', null, trend.length > 0 ? String(trend[trend.length - 1].date).slice(5) : '')),
		react.createElement('div', { className: 'dcp-usage__foot' },
		t('usageLedger') + ': ' + String((doc.ledger && doc.ledger.days) || 0) + ' d · ' + t('usageNote')));
		}

		// ══ 驼峰积分池 · 剩余额度专用面板（独立于渠道中心之外的第 5 份贡献）══
		// 数据源：GET /plugins/dsh-pool/status[?refresh=1]、/plugins/dsh-connect/settings、/plugins/dsh-connect/usage
		// 交互要点：侧栏与弹窗共用一份状态（不再双请求）；4 页签清晰分区（概览 / 模型 / 用量 / 设置）；
		// 实时熔断倒计时；标签式添加路由抽屉（防竞态轮询）；自动签到可视化开关；
		// 焦点管理与无障碍语义；页面隐藏暂停轮询、可见时补刷；错误/过期/关闭态明确提示；一键复制摘要。
		const poolCreditsClient = (() => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

		const react = require('react');
		let reactDom;
		try { reactDom = require('react-dom'); } catch { /* 旧宿主允许面板就地渲染 */ }
		const portal = typeof reactDom?.createPortal === 'function' ? reactDom.createPortal : node => node;

		const POOL_STATUS_PATH = '/plugins/dsh-pool/status';
		const POOL_BREAKERS_PATH = '/plugins/dsh-pool/breakers';
		const POOL_CHECKIN_PATH = '/plugins/dsh-connect/checkin';
		const POOL_SETTINGS_PATH = '/plugins/dsh-connect/settings';
		const POOL_USAGE_PATH = '/plugins/dsh-connect/usage';
		const POOL_PANEL_ID = 'dsh-camel-pool-credits-panel';
		const POLL_MS = 120000;
		const STYLE_ID = 'dsh-camel-pool-credits-style';
		const REQUEST_TIMEOUT_MS = 12000;
		const STALE_MS = 300000;
		const AUTO_EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
		const AUTO_EFFORT_SLOT_ID = 'dsh-camel-pool-auto-effort';
		const LOW_CREDIT = 500;
		const COLLAPSED_COUNT = 8;
		const EXPIRY_PREVIEW_COUNT = 2;

		const zh = {
		nav: '驼峰积分池',
		panelTitle: '驼峰积分池',
		caTitle: 'CodeArts 积分池',
		caShort: 'CodeArts',
		caOk: '正常',
		caTokenExpired: '凭据已过期，需重新登录',
		caReadFailed: '积分/额度接口暂时异常',
		caNetwork: '网络异常，自动续期重试中',
		caRetry: '立即重试',
		caRetrying: '重试中…',
		caStale: '凭据待续期',
		caNoCredits: '暂无可用余额',
		caSignedOut: '未接入',
		caRelogin: '重新登录',
		caLoggingIn: '准备中…',
		caRefresh: '刷新余额',
		caLoginFailed: 'CodeArts 登录启动失败：{error}',
		caRetryFailed: 'CodeArts 重试失败：{error}',
		expiryTitle: '近期到期',
		expiryZone: '上海时间',
		expiryManual: '登记',
		expiryActual: '上游',
		expiryToday: '今天',
		expiryTomorrow: '明天',
		expiryDays: '{n} 天后',
		expiryPast: '已到期',
		expiryUnknown: '到期时间未提供',
		expiryAmount: '{n} 积分',
		expiryJump: '查看 {name} 的路由详情',
		reloadRoute: '刷新此路由',
		viewPackages: '查看积分包',
		clearFilter: '清除筛选',
		expiryNone: '暂无到期数据',
		expiryMissing: '{count} 条未提供到期',
		expiryEstimated: '估算',
		expiryMore: '+{count} 项',
		routeStale: '离线 · {time}',
		routeStaleHint: '上游暂时连不上，显示的是上一次成功读取的余额',
		routeCreditsUnknown: '余额未知',
		routeNoReading: '暂无读数',
		noMeteredRoutes: '当前路由未提供余额，可在模型库查看可用模型',
		routeCreditsUnknownHint: '暂未读到实时余额，点击刷新重试',
		triggerHint: '查看积分池剩余额度、渠道路由与套餐明细',
		remaining: '积分池可用余额',
		loading: '读取中…',
		prefReadFailed: '设置暂时无法读取',
		prefSaving: '正在保存设置…',
		prefSaved: '设置已保存',
		keptSnapshot: '保留上次结果',
		badStatus: '返回的数据不完整，请重试',
		addInvalidId: '渠道 ID 须以小写字母开头，限 32 位小写字母、数字或短横线',
		addInvalidUrl: '请填写有效的 http 或 https 地址',
		addInvalidModels: '请填写至少一个有效模型名，多个名称用逗号或换行分隔',
		addPartial: '渠道 {id} 已创建，后续保存失败。请在渠道中心补全，勿重复创建',
		unavailable: '额度暂不可用',
		stale: '数据可能已过期，建议刷新',
		refresh: '刷新',
		refreshing: '刷新中…',
		close: '关闭面板',
		copy: '复制摘要',
		copied: '已复制',
		checkinAll: '一键签到',
		checkinBusy: '签到中…',
		checkinDone: '已提交领取',
		checkinFailed: '签到失败',
		checkinHint: '自动签到由宿主在打开界面时幂等领取，这里可手动补领',
		autoCheckin: '自动签到',
		autoCheckinOn: '已开启',
		autoCheckinOff: '已关闭',
		autoCheckinHint: '打开界面时自动领取可领签到',
		autoCheckinShort: '打开界面自动领签到',
		active: '运行中',
		inactive: '已关闭',
		disabledHint: '积分池已关闭，下拉恢复各平台原生分组',
		effortAuto: '自动最高思考档',
		order: '全池参考顺序',
		orderCredits: '积分优先，按到期排序',
		orderHint: '在「模型」页展开模型，查看预计尝试顺序。',
		orderVoucher: '代金券优先',
		models: '{count} 模型',
		routes: '{count} 路由',
		routesTitle: '渠道路由',
		noRoutes: '暂无路由',
		accountsTitle: '套餐明细',
		searchPlaceholder: '搜索渠道或套餐…',
		hideZero: '仅看可用 ({count})',
		showZero: '全部套餐 ({count})',
		showAll: '展开全部 {count} 项',
		showLess: '收起',
		noMatch: '没有匹配的套餐',
		broken: '熔断 {count}',
		brokenNone: '无熔断',
		voucher: '代金券',
		remainingShort: '{value}',
		unlimitedQuota: '不限额',
		packages: '{count} 套餐',
		patch: '内核 {patch}',
		fetchedAt: '更新于 {time}',
		justNow: '刚刚',
		secondsAgo: '{n} 秒前',
		minutesAgo: '{n} 分前',
		hoursAgo: '{n} 小时前',
		errorTitle: '读取失败',
		retry: '重试',
		lowCredit: '偏低',
		probing: '探测中',
		routeError: '不可用',
		dialogLabel: '驼峰积分池额度面板',
		summaryCopied: '额度摘要已写入剪贴板',
		updatedLive: '额度已更新',
		costFirst: '按性价比排序',
		costFirstHint: '只重排这批精选模型：免费优先，其余按倍率从低到高',
		costFirstShort: '免费优先，低倍率靠前',
		voucherFirstPref: '代金券优先',
		voucherFirstHint: '开启后先走代金券；关闭时按积分最早过期顺序调用',
		voucherFirstShort: '先扣代金券，否则按到期',
		poolEnabled: '启用积分池',
		poolEnabledHint: '开 → 下拉只显示合并模型；关 → 下拉恢复各平台原生分组（可选不同平台）',
		poolEnabledShort: '合并各渠道模型到统一下拉列表',
		voucherBalance: '阿里云百炼代金券',
		voucherSpend: '已用 {value}',
		voucherBudget: '总额 {value}',
		expiresSoonest: '到期 {time}',
		coupons: '{count} 张券',
		freeUntil: '免费至 {time}',
		freeLeft: '剩 {d}天{h}小时',
		freeNow: '限时免费',
		noOffers: '当前没有限时免费模型',
		modelOffers: '限时免费',
		expiry: '到期 {time}',
		rate: '倍率 {value}',
		sortBy: '列表排序',
		modelLibrary: '模型库',
		curatedCount: '精选 {count}',
		curatedBadge: '白名单',
		routeSource: '来源',
		libFree: '免费',
		libHint: '对话模型下拉即此列表',
		showRoutes: '显示路由来源',
		showRoutesHint: '打开后在模型名后标注来自哪个渠道；关闭时下拉只显示干净模型名',
		showRoutesShort: '在模型名后标注渠道来源',
		autoBoost: '切模型自动提档',
		autoBoostHint: '打开后切模型会自动把思考强度拉到最高档（更慢更细）；默认关闭，保留你选的强度',
		autoBoostShort: '切换时拉满思考强度',
		burnExpiring: '当日积分优先烧',
		burnExpiringHint: '打开后优先消耗当天午夜就作废的签到余额（如华为每日 100 积分），烧完自动切别的路由；默认开启',
		burnExpiringShort: '优先消耗当日作废签到额度',
		libOptsTitle: '路由与显示偏好',
		usageTitle: '用量统计',
		forecastTitle: '积分还能用多久',
		forecastBasis: '按截至昨天的 {n} 天日均估算（上海时间）。只计余额明确的钱包，不含未来补充或到期变动。',
		forecastBreakdown: '查看分渠道预测（{n} 个钱包）',
		forecastWait: '需至少 3 天记录',
		forecastIdle: '近期无消耗',
		forecastNone: '暂无可预测的积分余额',
		forecastDays: '约 {n} 天',
		forecastFar: '超过 365 天',
		forecastSoon: '不到 0.1 天',
		forecastDaily: '日均 {n} 分',
		forecastLeft: '剩余 {n} 分',
		forecastToday: '今日已用 {n} 分',
		forecastEnd: '预计 {date} 用完',
		forecastLow: '预计 3 天内用完',
		forecastEmpty: '余额已用完',
		forecastShared: '共享钱包',
		forecastExpiry: '最近一笔 {date} 到期',
		forecastRisk: '部分积分可能先到期',
		detailTitle: '设置与套餐',
		tabOverview: '概览',
		tabModels: '模型',
		tabUsage: '用量',
		tabDetail: '设置',
		usageDay: '今日',
		usageWeek: '本周',
		usageMonth: '本月',
		usageAll: '累计',
		usageRange: '区间',
		usageCredits: '积分消耗',
		usageTokens: 'Token 合计',
		usageInput: '输入',
		usageOutput: '输出',
		usageCache: '缓存命中',
		usageRequests: '请求 / 失败',
		usageByPlatform: '按平台分布',
		healthTitle: '渠道健康度 · 近 7 天',
		healthHint: '按尝试次数统计，含历史路由。✓ 全部成功　! 部分失败　× 全部失败　– 无样本',
		healthCount: '成功 {ok} / {total} 次',
		healthNone: '无样本',
		healthRoute: '渠道',
		healthRate: '成功率 · 成功次数 / 尝试次数',
		usageEmpty: '暂无用量记录',
		usageTopModels: '常用',
		usageTrend: '近 14 天趋势',
		usageLedger: '账本',
		usageNote: '积分为余额下降量估算，含套餐重置/赠包过期等非消费变动，仅供参考；Token 取响应 usage 字段',
		usageWarn: '累计积分消耗含非消费性余额变动（套餐重置 / 赠送包过期），仅供参考，不等于实际扣费',
		usageFailed: '用量读取失败',
		usageSuccess: '成功率 {value}%',
		usageShare: '占请求 {value}%',
		showIdle: '显示空闲平台 ({count})',
		hideIdle: '隐藏空闲平台',
		addRoute: '添加路由',
		addRouteHide: '收起',
		addIntro: '选择平台后点「登录」在浏览器完成授权，凭据自动入池。',
		addLoading: '读取渠道…',
		addWorkbuddy: 'WorkBuddy',
		addTrae: 'Trae',
		addQoder: 'Qoder',
		addCodearts: 'CodeArts',
		addDoubao: '豆包工作',
		addCustomPlatform: '第三方 API',
		addLogin: '登录',
		addRelogin: '重新登录',
		addLoggingIn: '登录中…',
		addWaiting: '已在浏览器打开登录页，请在那里完成登录…',
		addLoginDone: '已登录：{name}',
		addLoginFailed: '登录没完成：{error}',
		addTimeout: '等太久了（15 分钟），重新点一次登录',
		addNoBrowserLogin: '这条线路没有浏览器登录，只能粘贴凭据',
		addSignedOut: '未登录',
		addUnavailable: '重启 DSH 后可用',
		addRestartHint: '槽位 {id} 已建，重启 DSH 后才有登录入口',
		addNewSlot: '＋ 新建槽位',
		addSlotId: '渠道 ID',
		addCreating: '处理中…',
		addNeedId: '先填渠道 ID',
		addPatLabel: '粘贴 PAT（pt- 开头）',
		addPatSave: '保存 PAT',
		addPatSaved: 'PAT 已保存，插件最多 30 秒内读到',
		addNeedPat: '先粘贴 PAT',
		addCustomIntro: '任意 OpenAI 兼容上游：填地址、请求路径、模型清单和 API Key。',
		addCustomId: '渠道 ID（小写字母开头）',
		addCustomBase: '上游地址，如 https://api.example.com/v1',
		addCustomPath: '请求路径，如 /chat/completions',
		addCustomModels: '模型清单（逗号或换行分隔）',
		addCustomKey: 'API Key',
		addCustomSubmit: '创建并写入凭据',
		addCustomDone: '已创建 {id}，重启 DSH 后进池',
		addNeedCustom: 'ID、地址、模型清单必填',
		addEmpty: '这个平台还没有槽位',
		sameAccount: '共享余额',
		sameAccountHint: '这些路由共用同一份余额（{keys}）。',
		countedOnce: '共享余额 · 计入总额',
		excludedBalance: '未计入总额',
		addRebind: '换号',
		addRebindHint: '用另一个账号登录，并把这一行改绑过去（不校验当前账号）',
		addKeepAccount: '这次登录只接受当前账号 {id}；要换号请点旁边的「换号」',
		deviceCollision: '撞设备号',
		deviceCollisionHint: '本槽与桌面端共用同一个设备号（{id}）但账号不同。两边续期会把对方判成 20403 —— 续期已停在这里，点「换号」用本槽自己的设备号重登一次即可自愈。',
		breakerTitle: '熔断冷却中',
		breakerClearAll: '全部重置',
		breakerClearOne: '清冷却',
		breakerCleared: '已重置 {count} 条熔断冷却',
		breakerClearFail: '重置冷却失败：{error}',
		breakerLeft: '熔断 {sec}s',
		breakerQuota: '额度或限流',
		breakerRate: '请求限流',
		breakerRestricted: '账号暂时受限',
		breakerPause: '本地暂停 {duration}',
		modelDenied: '无权访问此模型',
		deniedModels: '{count} 个模型无权限',
		burningNow: '同档优先',
		burnToday: '当日先烧 {value}',
		burnFirstBadge: '优先烧',
		orderBurnFirst: '手动优先',
		routePriority: '优先级 {p}',
		routeHiddenModels: '隐藏 {count}',
		routeDroppedModels: '过滤 {count}',
		modelIdCopied: '已复制模型 ID：{id}',
		cacheHitRate: '命中率 {value}%',
		mergeModels: '合并同名模型',
		mergeModelsShort: '跨渠道同名模型合并成一条',
		mergeModelsHint: '开启后跨渠道同名模型自动聚合；关闭后各渠道独立列出，便于绕过异常路由',
		libSearchPlaceholder: '搜索模型名或 ID…',
		libFilterAll: '全部',
		libFilterFree: '免费',
		libFilterReasoning: '推理',
		libRoutesDetail: '候选路由',
		libLatch: '上次使用',
		libAttempt: '预计尝试顺序',
		libCooling: '冷却中',
		fallback_empty: '备选 · 余额耗尽',
		fallback_stale: '备选 · 读数已过期',
		fallback_unknown: '备选 · 余额未知',
		fallback_error: '备选 · 刷新失败',
		fallback_offline: '备选 · 未登录',
		libCtx: '{k}K 上下文',
		checkinSummary: '签到完成：新领 {claimed} · 已签 {done}',
		checkinSummaryFail: ' · 失败 {failed}',
		prefSaveFailed: '偏好保存失败：{error}',
		copyFailed: '剪贴板不可用',
		trendPeak: '峰值 {value} req',
		dismiss: '关闭提示',
		reqTimeout: '请求超时（{sec}s）',
		};
		const en = {
		nav: 'Camel Pool',
		panelTitle: 'Camel Pool',
		caTitle: 'CodeArts pool',
		caShort: 'CodeArts',
		caOk: 'OK',
		caTokenExpired: 'Credential expired, sign in again',
		caReadFailed: 'Credits endpoint temporarily unavailable',
		caNetwork: 'Network unavailable; renewal retry scheduled',
		caRetry: 'Retry now',
		caRetrying: 'Retrying…',
		caStale: 'Credential needs renewal',
		caNoCredits: 'No available credits',
		caSignedOut: 'Not connected',
		caRelogin: 'Sign in again',
		caLoggingIn: 'Preparing…',
		caRefresh: 'Refresh',
		caLoginFailed: 'Failed to start CodeArts login: {error}',
		caRetryFailed: 'CodeArts retry failed: {error}',
		expiryTitle: 'Expiring soon',
		expiryZone: 'UTC+8',
		expiryManual: 'Manual',
		expiryActual: 'Provider',
		expiryToday: 'Today',
		expiryTomorrow: 'Tomorrow',
		expiryDays: 'In {n} days',
		expiryPast: 'Expired',
		expiryUnknown: 'Expiry unavailable',
		expiryAmount: '{n} credits',
		expiryJump: 'View route details for {name}',
		reloadRoute: 'Refresh this route',
		viewPackages: 'View credit packs',
		clearFilter: 'Clear filter',
		expiryNone: 'No expiry data',
		expiryMissing: '{count} without expiry',
		expiryEstimated: 'est.',
		expiryMore: '+{count} more',
		routeStale: 'offline · {time}',
		routeStaleHint: 'upstream unreachable; showing the last good reading',
		routeCreditsUnknown: 'Balance unknown',
		routeNoReading: 'No reading',
		noMeteredRoutes: 'No balance reported. See available models in the library.',
		routeCreditsUnknownHint: 'Live balance not available yet; click Refresh to retry',
		triggerHint: 'Show pooled credits, routes and package details',
		remaining: 'Available Pool Credits',
		loading: 'Loading…',
		prefReadFailed: 'Settings unavailable',
		prefSaving: 'Saving settings…',
		prefSaved: 'Settings saved',
		keptSnapshot: 'Showing last results',
		badStatus: 'Incomplete response. Please retry.',
		addInvalidId: 'Start with a lowercase letter. Use up to 32 lowercase letters, digits or hyphens.',
		addInvalidUrl: 'Enter a valid http or https address.',
		addInvalidModels: 'Enter at least one model name. Separate names with commas or new lines.',
		addPartial: 'Channel {id} created. Finish setup in the channel center without creating it again.',
		unavailable: 'Credits unavailable',
		stale: 'Data may be stale, refresh recommended',
		refresh: 'Refresh',
		refreshing: 'Refreshing…',
		close: 'Close panel',
		copy: 'Copy summary',
		copied: 'Copied',
		checkinAll: 'Check in all',
		checkinBusy: 'Checking in…',
		checkinDone: 'Submitted',
		checkinFailed: 'Failed',
		checkinHint: 'Host claims idempotently on open; use this for a manual retry',
		autoCheckin: 'Auto check-in',
		autoCheckinOn: 'On',
		autoCheckinOff: 'Off',
		autoCheckinHint: 'Claim available check-ins automatically when the UI opens',
		autoCheckinShort: 'Auto-claim on open',
		active: 'Active',
		inactive: 'Disabled',
		disabledHint: 'Pool is disabled; the picker falls back to native per-channel groups',
		effortAuto: 'Highest effort (auto)',
		order: 'Pool order',
		orderCredits: 'Credits first, by expiry',
		orderHint: 'Expand a model in the library to see its attempt order.',
		orderVoucher: 'Voucher first',
		models: '{count} models',
		routes: '{count} routes',
		routesTitle: 'Channel routes',
		noRoutes: 'No routes',
		accountsTitle: 'Package details',
		searchPlaceholder: 'Search channel or package…',
		hideZero: 'Available ({count})',
		showZero: 'All ({count})',
		showAll: 'Show all {count}',
		showLess: 'Collapse',
		noMatch: 'No matching package',
		broken: 'broken {count}',
		brokenNone: 'Healthy',
		voucher: 'voucher',
		remainingShort: '{value}',
		unlimitedQuota: 'Unlimited',
		packages: '{count} pkgs',
		patch: 'kernel {patch}',
		fetchedAt: 'Updated {time}',
		justNow: 'just now',
		secondsAgo: '{n}s ago',
		minutesAgo: '{n}m ago',
		hoursAgo: '{n}h ago',
		errorTitle: 'Load failed',
		retry: 'Retry',
		lowCredit: 'Low',
		probing: 'Probing',
		routeError: 'Unavailable',
		dialogLabel: 'Camel Pool credits panel',
		summaryCopied: 'Summary copied to clipboard',
		updatedLive: 'Credits updated',
		costFirst: 'Sort by value',
		costFirstHint: 'Reorder only these curated models: free first, then lowest rate',
		costFirstShort: 'Free first, then lowest rate',
		voucherFirstPref: 'Voucher first',
		voucherFirstHint: 'Prefer vouchers; otherwise use credits expiring soonest',
		voucherFirstShort: 'Use vouchers before credits',
		poolEnabled: 'Enable pool',
		poolEnabledHint: 'On → picker lists merged models; off → native per-channel groups',
		poolEnabledShort: 'Merge all channels in model picker',
		voucherBalance: 'Aliyun Bailian vouchers',
		voucherSpend: 'used {value}',
		voucherBudget: 'budget {value}',
		expiresSoonest: 'exp {time}',
		coupons: '{count} coupons',
		freeUntil: 'Free until {time}',
		freeLeft: '{d}d {h}h left',
		freeNow: 'Limited-time free',
		noOffers: 'No limited-time free models right now',
		modelOffers: 'Free offers',
		expiry: 'exp {time}',
		rate: 'rate {value}',
		sortBy: 'List order',
		modelLibrary: 'Model library',
		curatedCount: '{count} curated',
		curatedBadge: 'allowlist',
		routeSource: 'via',
		libFree: 'Free',
		libHint: 'Mirrors conversation model picker',
		showRoutes: 'Show route source',
		showRoutesHint: 'On appends channel names; off keeps clean model names in the picker',
		showRoutesShort: 'Append channel name in picker',
		autoBoost: 'Auto-boost effort',
		autoBoostHint: 'When on, switching models raises thinking effort to the highest level (slower, deeper); off keeps your chosen effort',
		autoBoostShort: 'Max thinking effort on switch',
		burnExpiring: 'Burn expiring first',
		burnExpiringHint: 'When on, same-day check-in credits (e.g. Huawei daily 100) are consumed before other routes; on by default',
		burnExpiringShort: 'Prioritize same-day expiring credits',
		libOptsTitle: 'Routing & display preferences',
		usageTitle: 'Usage',
		forecastTitle: 'How long will credits last?',
		forecastBasis: 'Based on {n} days through yesterday (Shanghai time). Includes known balances only and excludes future top-ups and expirations.',
		forecastBreakdown: 'By channel ({n} wallets)',
		forecastWait: 'At least 3 days of history needed',
		forecastIdle: 'No recent usage',
		forecastNone: 'No measured balance available',
		forecastDays: 'About {n} days',
		forecastFar: 'Over 365 days',
		forecastSoon: 'Under 0.1 days',
		forecastDaily: '{n} credits/day',
		forecastLeft: '{n} credits left',
		forecastToday: '{n} used today',
		forecastEnd: 'Estimated to run out on {date}',
		forecastLow: 'May run out within 3 days',
		forecastEmpty: 'No credits left',
		forecastShared: 'Shared wallet',
		forecastExpiry: 'Next expiry {date}',
		forecastRisk: 'Some credits may expire first',
		detailTitle: 'Settings & packages',
		tabOverview: 'Overview',
		tabModels: 'Models',
		tabUsage: 'Usage',
		tabDetail: 'Settings',
		usageDay: 'Today',
		usageWeek: 'This week',
		usageMonth: 'This month',
		usageAll: 'All time',
		usageRange: 'Range',
		usageCredits: 'Credits used',
		usageTokens: 'Total tokens',
		usageInput: 'Input',
		usageOutput: 'Output',
		usageCache: 'Cache read',
		usageRequests: 'Requests / failed',
		usageByPlatform: 'By platform',
		healthTitle: 'Route health · Last 7 days',
		healthHint: 'Daily attempts, including past routes. ✓ All succeeded   ! Some failed   × All failed   – No data',
		healthCount: '{ok} / {total} succeeded',
		healthNone: 'No data',
		healthRoute: 'Route',
		healthRate: 'Rate · Successes / Attempts',
		usageEmpty: 'No usage yet',
		usageTopModels: 'Top',
		usageTrend: 'Last 14 days',
		usageLedger: 'Ledger',
		usageNote: 'credits estimated from balance drops (includes plan resets / bonus expiry), tokens from response usage',
		usageWarn: 'Cumulative credits include non-consumption balance changes (plan resets / bonus expiry); for reference only, not actual billing',
		usageFailed: 'Failed to load usage',
		usageSuccess: 'Success {value}%',
		usageShare: '{value}% of requests',
		showIdle: 'Show idle platforms ({count})',
		hideIdle: 'Hide idle platforms',
		addRoute: 'Add route',
		addRouteHide: 'Collapse',
		addIntro: 'Pick a platform and click Log in to sign in via browser; credentials join the pool automatically.',
		addLoading: 'Reading channels…',
		addWorkbuddy: 'WorkBuddy',
		addTrae: 'Trae',
		addQoder: 'Qoder',
		addCodearts: 'CodeArts',
		addDoubao: 'Doubao Work',
		addCustomPlatform: 'Third-party API',
		addLogin: 'Log in',
		addRelogin: 'Re-login',
		addLoggingIn: 'Logging in…',
		addWaiting: 'Login page opened in your browser — finish signing in there…',
		addLoginDone: 'Signed in: {name}',
		addLoginFailed: 'Login did not finish: {error}',
		addTimeout: 'Gave up after 15 minutes — click Log in again',
		addNoBrowserLogin: 'This provider has no browser login; paste its credential instead',
		addSignedOut: 'Not signed in',
		addUnavailable: 'Available after restart',
		addRestartHint: 'Slot {id} created; it gets a login route after you restart DSH',
		addNewSlot: '+ New slot',
		addSlotId: 'Channel ID',
		addCreating: 'Working…',
		addNeedId: 'Fill in a channel ID first',
		addPatLabel: 'Paste PAT (starts with pt-)',
		addPatSave: 'Save PAT',
		addPatSaved: 'PAT saved; the plugin picks it up within 30 seconds',
		addNeedPat: 'Paste a PAT first',
		addCustomIntro: 'Any OpenAI-compatible upstream: URL, path, model list and API key.',
		addCustomId: 'Channel ID (lowercase letter first)',
		addCustomBase: 'Upstream URL, e.g. https://api.example.com/v1',
		addCustomPath: 'Request path, e.g. /chat/completions',
		addCustomModels: 'Model list (comma or newline separated)',
		addCustomKey: 'API Key',
		addCustomSubmit: 'Create and save credential',
		addCustomDone: 'Created {id}; it joins the pool after a DSH restart',
		addNeedCustom: 'ID, URL and model list are required',
		addEmpty: 'No slot on this platform yet',
		sameAccount: 'Shared balance',
		sameAccountHint: 'These routes share one balance ({keys}).',
		countedOnce: 'Shared balance · counted',
		excludedBalance: 'Excluded from total',
		addRebind: 'Switch account',
		addRebindHint: 'Log in with a different account and rebind this slot to it (current account not enforced)',
		addKeepAccount: 'This login only accepts the current account {id}; use "Switch account" next to it to change accounts',
		deviceCollision: 'device clash',
		deviceCollisionHint: 'This slot shares the desktop app device id ({id}) but not its account. Either side renewing would get the other marked 20403, so renewal is stopped here — click "Switch account" to log in with a device id of this slot\'s own and it heals itself.',
		breakerTitle: 'Active breakers',
		breakerClearAll: 'Reset all',
		breakerClearOne: 'Reset',
		breakerCleared: 'Cleared {count} breaker(s)',
		breakerClearFail: 'Failed to clear breaker: {error}',
		breakerLeft: 'cool {sec}s',
		breakerQuota: 'Quota or rate limit',
		breakerRate: 'Rate limited',
		breakerRestricted: 'Account temporarily restricted',
		breakerPause: 'Paused locally for {duration}',
		modelDenied: 'Model access denied',
		deniedModels: 'Model access denied ({count})',
		burningNow: 'Preferred in tier',
		burnToday: 'Today {value}',
		burnFirstBadge: 'Priority burn',
		orderBurnFirst: 'Manual priority',
		routePriority: 'Priority {p}',
		routeHiddenModels: 'Hidden {count}',
		routeDroppedModels: 'Filtered {count}',
		modelIdCopied: 'Copied model ID: {id}',
		cacheHitRate: 'Hit {value}%',
		mergeModels: 'Merge same models',
		mergeModelsShort: 'Combine identical models across channels',
		mergeModelsHint: 'When on, identical models merge into one entry; when off, each channel lists separately',
		libSearchPlaceholder: 'Search model name or ID…',
		libFilterAll: 'All',
		libFilterFree: 'Free',
		libFilterReasoning: 'Reasoning',
		libRoutesDetail: 'Candidate routes',
		libLatch: 'Last used',
		libAttempt: 'Expected attempt order',
		libCooling: 'Cooling down',
		fallback_empty: 'Fallback · empty',
		fallback_stale: 'Fallback · stale balance',
		fallback_unknown: 'Fallback · unknown balance',
		fallback_error: 'Fallback · refresh failed',
		fallback_offline: 'Fallback · signed out',
		libCtx: '{k}K ctx',
		checkinSummary: 'Check-in: claimed {claimed} · done {done}',
		checkinSummaryFail: ' · failed {failed}',
		prefSaveFailed: 'Failed to save preference: {error}',
		copyFailed: 'Clipboard unavailable',
		trendPeak: 'Peak {value} req',
		dismiss: 'Dismiss',
		reqTimeout: 'Request timed out ({sec}s)',
		};

		function safeT(fn) {
		return (key, params) => {
		try {
		const raw = typeof fn === 'function' ? fn(key, params) : undefined;
		const base = typeof raw === 'string' && raw !== '' && raw !== key ? raw : (zh[key] ?? en[key] ?? key);
		if (params === undefined) return base;
		return String(base).replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined ? m : String(params[k])));
		} catch {
		return zh[key] ?? en[key] ?? key;
		}
		};
		}

		function errMsg(e, t, timeoutMs) {
		if (e && e.name === 'AbortError') return t ? t('reqTimeout', { sec: Math.round((timeoutMs || REQUEST_TIMEOUT_MS) / 1000) }) : 'Request timed out';
		return String((e && e.message) || e || 'Error');
		}

		function fmt(value) {
		if (value === null || value === undefined || value === '') return '—';
		const n = Number(value);
		if (!Number.isFinite(n)) return '—';
		return n.toLocaleString('zh-CN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });
		}
		function clock(ms) {
		if (!Number.isFinite(ms) || ms <= 0) return '';
		try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return ''; }
		}
		function toEpochMs(v) {
			const s = typeof v === 'string' ? v.trim() : '';
			let ms;
			if (typeof v === 'number' || /^\d+(?:\.\d+)?$/.test(s)) {
				const n = Number(v);
				ms = n < 1e12 ? n * 1000 : n;
			} else {
				ms = Date.parse(/^\d{4}-\d\d-\d\d$/.test(s) ? s + 'T23:59:59.999+08:00' :
					/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(s) ? s.replace(' ', 'T') + '+08:00' : s);
			}
			return ms > 0 && ms < 253402271999999 ? ms : NaN;
		}
		function shortClock(v) {
			return creditClock(toEpochMs(v), true);
		}
		function expiryInfo(r, now, t) {
			const ms = toEpochMs(r?.expiry);
			if (!Number.isFinite(ms)) return null;
			const day = value => Math.floor((value + 28800000) / 86400000);
			const days = day(ms) - day(now);
			const relative = ms <= now ? t('expiryPast') : days === 0 ? t('expiryToday') :
				days === 1 ? t('expiryTomorrow') : t('expiryDays', { n: days });
			const source = r.expiryEstimated ? t('expiryEstimated') : r.expirySource === 'operator-registry'
				? t('expiryManual') : r.expirySource === 'upstream' ? t('expiryActual') : '';
			const amount = r.expiryAmount ?? (ms === toEpochMs(r.expiringAt) ? r.expiring : undefined);
			const amountText = Number.isFinite(amount) && amount > 0 ? t('expiryAmount', { n: fmt(amount) }) : '';
			const title = [creditClock(ms) + ' UTC+8', source, r.expiryNote, r.expiryPolicy].filter(Boolean).join('\n');
			return { ms, relative, source, amountText, title, urgent: ms > now && ms - now <= 86400000 };
		}
		function ago(ms, t) {
		if (!Number.isFinite(ms) || ms <= 0) return '';
		const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
		if (s < 5) return t('justNow');
		if (s < 60) return t('secondsAgo', { n: s });
		if (s < 3600) return t('minutesAgo', { n: Math.floor(s / 60) });
		return t('hoursAgo', { n: Math.floor(s / 3600) });
		}
		function pct(value, max) {
		const v = Number(value), m = Number(max);
		if (!Number.isFinite(v) || !Number.isFinite(m) || m <= 0 || v <= 0) return 0;
		return Math.max(2, Math.min(100, Math.round(v / m * 100)));
		}

		function ensureStyle() {
		try { ensurePolishStyle(); } catch (error) { console.warn('[dsh-camel-pool] theme unavailable, using panel defaults', error?.name); }
		if (typeof document === 'undefined' || !document.head) return;
		const existing = document.getElementById(STYLE_ID);
		if (existing !== null) {
		if (existing.textContent !== PCSS) existing.textContent = PCSS;
		return;
		}
		const node = document.createElement('style');
		node.id = STYLE_ID;
		node.textContent = PCSS;
		document.head.appendChild(node);
		}
		const POOL_ICON = react.createElement('svg', {
		width: '15', height: '15', viewBox: '0 0 16 16', fill: 'none',
		stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		},
		react.createElement('path', { d: 'M2 11.5h12M3 11.5V8m3.3 3.5V5.5m3.4 6V7m3.3 4.5V3.5' }),
		react.createElement('path', { d: 'M2.5 3.2c2-1.6 4-1.6 5.5 0 1.5-1.6 3.5-1.6 5.5 0' }),
		);

		/** 只认我们自己那份状态文档，脏数据一律不进 state。 */
		function isPoolDoc(v) {
		return v !== null && typeof v === 'object' && v.provider === 'dsh-pool' && v.credits != null && typeof v.credits === 'object' && !Array.isArray(v.credits);
		}

		// ---- 共享状态：侧栏与弹窗共用一份请求，避免双 fetch 与数字互相打架 ----
		let shared = { doc: undefined, at: 0, busy: false, error: '', prefs: undefined, prefsBusy: false, prefError: '', prefReadError: '', prefSaved: false };
		const listeners = new Set();
		const storeTimers = new Set();
		function storeLater(fn, ms) {
			const id = setTimeout(() => { storeTimers.delete(id); fn(); }, ms);
			storeTimers.add(id);
			return id;
		}
		function emit() { for (const fn of Array.from(listeners)) { try { fn(); } catch { /* 单个订阅者出错不影响其余 */ } } }
		function patch(next) { shared = Object.assign({}, shared, next); emit(); }

		let inFlight = null;
		let forcePending = false;
		let statusRead = null;
		let prefsRead = null;
		let readers = 0;
		let prefWatchers = 0;
		let prefRevision = 0;
		// 冷却属于共享快照。切页或仅剩侧栏时，最近一次到期仍需从宿主取回新的尝试顺序。
		let breakerDeadline = 0;
		let breakerTimer = null;
		function cancelBreakerRefresh() {
			if (breakerTimer !== null) clearTimeout(breakerTimer);
			breakerTimer = null;
			breakerDeadline = 0;
			document.removeEventListener('visibilitychange', refreshDueBreakers);
		}
		function refreshDueBreakers() {
			if (!breakerDeadline || Date.now() < breakerDeadline) return;
			if (document.visibilityState === 'hidden') {
				document.addEventListener('visibilitychange', refreshDueBreakers);
				return;
			}
			cancelBreakerRefresh();
			void loadPool(false);
		}
		function scheduleBreakerRefresh() {
			cancelBreakerRefresh();
			if (!readers) return;
			let first = Infinity;
			const consider = items => {
				if (!Array.isArray(items)) return;
				for (const item of items) {
					const left = Number(item?.leftMs);
					if (left > 0 && left < first) first = left;
				}
			};
			consider(shared.doc?.pool?.broken);
			const routes = shared.doc?.pool?.routes;
			if (Array.isArray(routes)) {
				for (const r of routes) {
					if (!countedRoute(r) || r.syntheticBalance || !(routeRemaining(r) > 0)) continue;
					const left = toEpochMs(r.expiry) - shared.at;
					if (left > 0 && left < first && left < 2147480000) first = left;
				}
			}
			if (Array.isArray(shared.doc?.models)) {
				for (const model of shared.doc.models) consider(model?.accessDenied);
			}
			if (!Number.isFinite(first)) return;
			breakerDeadline = shared.at + first;
			// 概览倒计时可先通知，同一批到期只消费一次。没有挂载倒计时时由超时兜底。
			breakerTimer = setTimeout(refreshDueBreakers, Math.max(0, breakerDeadline - Date.now()) + 800);
		}
		// 侧栏、弹窗可同时挂载。只有最后一个读者离开才取消共享读取，写入仍等待服务端结果。
		function releaseReader() {
			if (--readers > 0) return;
			cancelBreakerRefresh();
			forcePending = false;
			statusRead?.abort();
			statusRead = null;
			inFlight = null;
			for (const id of storeTimers) clearTimeout(id);
			storeTimers.clear();
			if (!prefWatchers) {
				prefsRead?.abort();
				prefsRead = null;
			}
			patch({ busy: false, prefError: '', prefSaved: false });
		}
		function loadPool(force, routeKey) {
			if (inFlight !== null) {
				if (force === true && !routeKey) forcePending = true;
				return inFlight;
			}
			const ctrl = new AbortController();
			statusRead = ctrl;
			const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
			const url = POOL_STATUS_PATH + (force === true ? '?refresh=1' : '') +
				(routeKey ? '&route=' + encodeURIComponent(routeKey) : '');
			inFlight = Promise.resolve().then(async () => {
				if (statusRead !== ctrl) return;
				const r = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
				if (!r.ok) throw new Error('HTTP ' + r.status);
				const v = await r.json();
				if (!isPoolDoc(v)) throw new Error('unexpected payload');
				if (statusRead === ctrl) {
					const doc = routeKey && routeKey !== 'codearts' && shared.doc
						? { codearts: shared.doc.codearts, codeartsAuth: shared.doc.codeartsAuth, ...v } : v;
					patch({ doc, at: Date.now(), error: '' });
					scheduleBreakerRefresh();
				}
			}).catch((e) => {
				if (statusRead === ctrl) patch({ error: errMsg(e, null, REQUEST_TIMEOUT_MS) });
			}).finally(() => {
				clearTimeout(to);
				if (statusRead !== ctrl) return;
				statusRead = null;
				inFlight = null;
				if (forcePending) { forcePending = false; return loadPool(true); }
				patch({ busy: false });
			});
			patch({ busy: true, error: '' });
			return inFlight;
		}
		async function loadPrefs() {
			if (prefsRead || shared.prefsBusy) return;
			const ctrl = new AbortController();
			prefsRead = ctrl;
			const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
			try {
				const r = await fetch(POOL_SETTINGS_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
				if (!r.ok) throw new Error('HTTP ' + r.status);
				const v = await r.json();
				if (!v || typeof v.autoCheckin !== 'boolean') throw new Error('unexpected payload');
				if (prefsRead === ctrl) patch({ prefs: v, prefReadError: '' });
			} catch (e) {
				if (prefsRead === ctrl) patch({ prefReadError: errMsg(e, null, REQUEST_TIMEOUT_MS) });
			} finally {
				clearTimeout(to);
				if (prefsRead === ctrl) prefsRead = null;
			}
		}
		async function updatePrefField(body, reloadAfter) {
			if (shared.prefsBusy || !shared.prefs) return;
			prefsRead?.abort();
			prefsRead = null;
			const revision = ++prefRevision;
			patch({ prefsBusy: true, prefError: '', prefReadError: '', prefSaved: false });
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
			try {
				const r = await fetch(POOL_SETTINGS_PATH, {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify(body), signal: ctrl.signal,
				});
				const v = await r.json().catch(() => undefined);
				if (!r.ok) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
				const next = (v && typeof v.autoCheckin === 'boolean') ? v : Object.assign({}, shared.prefs, body);
				patch({ prefs: next, prefError: '', prefSaved: readers > 0 });
				if (readers) storeLater(() => {
					if (revision === prefRevision && shared.prefSaved) patch({ prefSaved: false });
				}, 2200);
				if (reloadAfter && readers) storeLater(() => { void loadPool(false); }, 350);
			} catch (e) {
				if (readers) {
					patch({ prefError: errMsg(e, null, REQUEST_TIMEOUT_MS) });
					storeLater(() => { if (revision === prefRevision && shared.prefError) patch({ prefError: '' }); }, 4000);
				} else {
					patch({ prefs: undefined }); // 下次打开时重新读取实际值。
				}
			} finally {
				clearTimeout(to);
				patch({ prefsBusy: false });
			}
		}
		function setAutoCheckin(on) {
		return updatePrefField({ autoCheckin: on === true }, false);
		}
		function setPref(key, on) {
		const body = {}; body[key] = on === true;
		return updatePrefField(body, true);
		}
		function clearBreaker(routeKey) {
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		const url = POOL_BREAKERS_PATH + (typeof routeKey === 'string' && routeKey !== '' ? '?route=' + encodeURIComponent(routeKey) : '');
		return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		.then(async (r) => {
		const body = await r.json().catch(() => undefined);
		if (!r.ok) throw new Error(String((body && (body.message || body.error)) || ('HTTP ' + r.status)));
		if (readers) await loadPool(true);
		return body;
		})
		.finally(() => { clearTimeout(to); });
		}
		function clockIso(v) {
		if (v === undefined || v === null || v === '') return '';
		const ms = toEpochMs(v);
		return Number.isFinite(ms) ? creditClock(ms) + ' UTC+8' : '';
		}
		function expiryRaw(a) {
		if (!a || typeof a !== 'object') return '';
		const raw = a.endTimeMs ?? a.endTime ?? a.expireAt ?? a.expiresAt ?? a.expiry ?? a.expireTime;
		if (raw === undefined || raw === null || raw === '') return '';
		return raw;
		}
		function accountPkgName(a) {
		if (!a || typeof a !== 'object') return '';
		return String(a.packageName || a.name || a.planName || a.label || '').trim();
		}
		function cleanAccountLabel(a, idx) {
		const r = String((a && a.route) || '').trim();
		const p = accountPkgName(a);
		const shortRoute = r.includes(':') ? r.split(':').pop() : r;
		return { badge: shortRoute, name: p || shortRoute || ('account ' + (idx + 1)), full: [r, p].filter(Boolean).join(' · ') };
		}
		function freeLeft(v) {
		const ms = Date.parse(String(v || ''));
		if (!Number.isFinite(ms)) return '';
		const diff = ms - Date.now();
		if (diff <= 0) return '';
		return { d: Math.floor(diff / 86400000), h: Math.floor((diff % 86400000) / 3600000) };
		}
		async function doCheckin(ctrl) {
		const to = setTimeout(() => ctrl.abort(), 30000);
		const stop = () => clearTimeout(to);
		ctrl.signal.addEventListener('abort', stop, { once: true });
		try {
		const r = await fetch(POOL_CHECKIN_PATH, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
		const body = await r.json().catch(() => undefined);
		return { ok: r.ok, status: r.status, body };
		} finally {
		ctrl.signal.removeEventListener('abort', stop);
		stop();
		}
		}
		// 部分渠道失败时仍返回数字占位。过期但明确标记为上次有效的读数保留展示。
		function routeRemaining(r) {
			if (!r || r.signedOut || r.creditsUnknown || r.fallbackReason === 'unknown' || r.fallbackReason === 'offline' ||
				(!r.stale && (r.error || r.fallbackReason === 'error'))) return NaN;
			const raw = r.remaining;
			return raw == null || raw === '' ? NaN : Number(raw);
		}
		function countedRoute(r) {
			return r && r.includedInTotal !== false && !r.creditsUnknown && !r.error && !r.stale && !r.signedOut &&
				(!r.fallbackReason || r.fallbackReason === 'empty');
		}
		function poolHasReading(doc, routes) {
			const total = Number(doc?.credits?.total);
			return Number.isFinite(total) && (total !== 0 || doc?.credits?.accounts?.length > 0 ||
				routes.some(r => countedRoute(r) && Number.isFinite(routeRemaining(r))));
		}
		async function copySummary(t) {
		const s = shared.doc;
		if (s === undefined) return false;
		const routes = Array.isArray(s.pool && s.pool.routes) ? s.pool.routes : [];
		const unlimited = routes.some(r => r?.syntheticBalance && !r.fallbackReason) && s.credits.total === 0;
		const lines = [
		t('panelTitle'),
		t('remaining') + ': ' + (unlimited ? t('unlimitedQuota') : poolHasReading(s, routes) ? fmt(s.credits.total) : '—'),
		t('models', { count: Array.isArray(s.models) ? s.models.length : 0 }) + ' / ' + t('routes', { count: routes.length }),
		t('order') + ': ' + ((s.pool && s.pool.voucherFirst) === true ? t('orderVoucher') : t('orderCredits')),
		];
		for (const r of routes) {
		const amount = routeRemaining(r);
		const omitted = r && r.includedInTotal === false && Number.isFinite(amount);
		const value = r?.syntheticBalance && !r.fallbackReason ? t('unlimitedQuota') : fmt(amount);
		lines.push('  - ' + String((r && (r.displayName || r.key)) || '?') + '  ' + value + (omitted ? ' · ' + t('excludedBalance') : ''));
		const expiry = countedRoute(r) && amount > 0 && !r.syntheticBalance ? expiryInfo(r, Date.now(), t) : null;
		if (expiry && expiry.ms > Date.now()) lines.push('      ' + [t('expiry', { time: creditClock(expiry.ms) + ' UTC+8' }), expiry.source, expiry.amountText].filter(Boolean).join(' · '));
		if (r && r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget)))) {
		lines.push('      ' + t('voucherBalance') + ' · ' + t('voucherBudget', { value: fmt(r.maxBudget) }) + ' · ' + t('voucherSpend', { value: fmt(r.spend) }) + (Array.isArray(r.coupons) ? ' · ' + t('coupons', { count: r.coupons.length }) : ''));
		}
		}
		const allModels = Array.isArray(s.models) ? s.models : [];
		for (const m of allModels) {
		if (m && (m.free === true || (m.freeUntil !== undefined && Date.parse(String(m.freeUntil)) > Date.now()))) {
		lines.push('  * ' + String((m.name || m.id) || '?') + '  ' + (m.freeUntil !== undefined ? t('freeUntil', { time: clockIso(m.freeUntil) }) : t('freeNow')));
		}
		}
		lines.push('');
		lines.push(t('modelLibrary') + ' · ' + t('curatedCount', { count: allModels.length }));
		for (let li = 0; li < allModels.length; li++) {
		const lm = allModels[li];
		const ln = String((lm && lm.name) || (lm && lm.id) || '?');
		const lt = (lm && lm.free === true) ? ' [' + t('libFree') + ']' : (lm && lm.rate !== undefined ? ' ' + t('rate', { value: fmt(lm.rate) }) : '');
		lines.push('  ' + String(li + 1) + '. ' + ln + lt);
		}
		lines.push(t('patch', { patch: String(s.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(shared.at) }));
		return copyText(lines.join('\n'));
		}

		async function copyText(text) {
			try {
				if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
					await navigator.clipboard.writeText(text);
					return true;
				}
			} catch {
				return copyWithSelection(text);
			}
			return copyWithSelection(text);
		}

		function copyWithSelection(text) {
			if (typeof document === 'undefined' || !document.body) return false;
			let field;
			try {
				field = document.createElement('textarea');
				field.value = text;
				field.setAttribute('readonly', '');
				field.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
				document.body.appendChild(field);
				field.select();
				return document.execCommand('copy') === true;
			} catch {
				return false; // 两条复制路径均不可用，由调用方显示失败提示。
			} finally {
				if (field?.parentNode) field.parentNode.removeChild(field);
			}
		}

		const subscribeShared = (fn) => {
			listeners.add(fn);
			return () => { listeners.delete(fn); };
		};
		const snapshotShared = () => shared;
		function usePool(live) {
		const snap = typeof react.useSyncExternalStore === 'function'
			? react.useSyncExternalStore(subscribeShared, snapshotShared, snapshotShared)
			: (() => {
				const [, bump] = react.useState(0);
				react.useEffect(() => subscribeShared(() => bump((v) => v + 1)), []);
				return shared;
			})();
		const lastVisAtRef = react.useRef(0);
		react.useEffect(() => {
		readers += 1;
		if (readers === 1 && shared.doc) scheduleBreakerRefresh();
		if (!live && shared.doc === undefined && !shared.busy) void loadPool(false);
		if (shared.prefs === undefined) void loadPrefs();
		ensureStyle();
		return releaseReader;
		}, []);
		react.useEffect(() => {
		if (live !== true) return undefined;
		if (shared.doc === undefined || shared.at <= 0 || Date.now() - shared.at >= 20000) {
		void loadPool(true);
		}
		const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void loadPool(false); }, POLL_MS);
		const onVis = () => {
			if (document.visibilityState !== 'visible') return;
			const now = Date.now();
			if (now - lastVisAtRef.current < 15000) return;
			lastVisAtRef.current = now;
			void loadPool(false);
		};
		document.addEventListener('visibilitychange', onVis);
		return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
		}, [live]);
		return Object.assign({}, snap, { reload: () => {
			void loadPrefs();
			return loadPool(true);
		} });
		}

		function useUsage(live) {
		const [doc, setDoc] = react.useState(undefined);
		const [failed, setFailed] = react.useState(false);
		const [busy, setBusy] = react.useState(false);
		const loadRef = react.useRef(undefined);
		react.useEffect(() => {
		if (live !== true) return undefined;
		let alive = true;
		let inFlight = false;
		let activeCtrl = null;
		const load = async () => {
		if (inFlight) return;
		inFlight = true;
		if (alive) { setBusy(true); setFailed(false); }
		const ctrl = new AbortController();
		activeCtrl = ctrl;
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		try {
		const response = await fetch(POOL_USAGE_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
		if (!response.ok) throw new Error(String(response.status));
		const value = await response.json();
		if (alive && value?.ok === true && value.windows?.day && typeof value.windows.day === 'object') { setDoc(value); setFailed(false); }
		else if (alive) { setFailed(true); }
		} catch { if (alive) setFailed(true); }
		finally { clearTimeout(to); if (activeCtrl === ctrl) activeCtrl = null; inFlight = false; if (alive) setBusy(false); }
		};
		let lastVisAt = 0;
		const safeLoad = () => { if (document.visibilityState !== 'hidden') void load(); };
		const onVis = () => {
		if (document.visibilityState !== 'visible') return;
		const now = Date.now();
		if (now - lastVisAt < 15000) return;
		lastVisAt = now;
		void load();
		};
		loadRef.current = load;
		void load();
		const timer = window.setInterval(safeLoad, POLL_MS);
		document.addEventListener('visibilitychange', onVis);
		return () => { alive = false; if (activeCtrl) activeCtrl.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', onVis); loadRef.current = undefined; };
		}, [live]);
		const reload = react.useCallback(() => { const fn = loadRef.current; if (fn !== undefined) void fn(); }, []);
		return { doc, failed, busy, reload };
		}

		// ——— ux-v37：池浮层里直接「添加路由」——把各家已有的浏览器登录流接到这里 ———
		const AUTH_PATH = '/plugins/dsh-connect/auth';
		const LOGIN_POLL_MS = 2000;
		const LOGIN_GIVE_UP_MS = 15 * 60 * 1000;

		function getJson(path, timeoutMs = 15000) {
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), timeoutMs);
			return fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
				.then((r) => r.json().catch(() => undefined).then((v) => {
					if (r.ok !== true) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
					return v;
				}))
				.finally(() => { clearTimeout(to); });
		}
		function postJson(path, body, timeoutMs = 30000) {
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), timeoutMs);
			return fetch(path, {
				method: 'POST', credentials: 'same-origin',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify(body === undefined ? {} : body),
				signal: ctrl.signal,
			}).then((r) => r.json().catch(() => undefined).then((v) => {
				if (r.ok !== true) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
				return v;
			})).finally(() => { clearTimeout(to); });
		}
		function loginSpec(channel, options) {
			if (channel === undefined || channel === null) return undefined;
			const rebind = options !== undefined && options !== null && options.rebind === true;
			const id = String(channel.id || '');
			if (channel.kind === 'workbuddy') {
				const n = id.slice('workbuddy'.length) || '1';
				const base = '/plugins/dsh-workbuddy-connect/' + n + '/login';
				return {
					start: () => postJson(base + '/start', {}).then((b) => {
						if (!b || b.ok !== true || typeof b.authUrl !== 'string' || b.authUrl === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.authUrl, ticket: String(b.state || '') };
					}),
					poll: (sess) => getJson(base + '/poll?state=' + encodeURIComponent(sess.ticket)).then((b) => {
						const status = (b && typeof b.status === 'string') ? b.status : '';
						if (status === 'signed-in') return { done: true, account: String((b && (b.nickname || b.uid)) || '') };
						if (status === 'expired' || status === 'unknown' || status === 'invalid') return { done: true, error: status };
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'trae') {
				const suffix = id === 'trae' ? '' : id.slice('trae'.length);
				const path = '/plugins/dsh-trae-connect' + (suffix === '' ? '' : '/' + suffix) + '/login';
				const wanted = String(channel.userId || '');
				return {
					start: () => postJson(path, (rebind || wanted === '') ? { action: 'start' } : { action: 'start', expectUserId: wanted }).then((b) => {
						if (!b || b.state !== 'ok' || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && (b.message || b.state)) || 'login-start-failed'));
						return { url: b.url, ticket: '' };
					}),
					poll: () => getJson(path).then((b) => {
						const login = (b && b.login) || {};
						if (login.state === 'done') {
							const cred = (login.result && login.result.credential) || {};
							const nm = (cred.account && cred.account.username) || '';
							return { done: true, account: String(nm || cred.userId || ''), userId: String(cred.userId || '') };
						}
						if (login.state === 'failed') return { done: true, error: String((login.result && login.result.message) || login.message || 'failed') };
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'codearts') {
				const path = '/plugins/dsh-pool/codearts-oauth';
				return {
					start: () => postJson(path, { action: 'start' }).then((b) => {
						if (!b || b.ok === false || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.url, ticket: '', since: Date.now() };
					}),
					poll: (sess) => getJson(path).then((b) => {
						const recent = (b && b.login && Array.isArray(b.login.recent)) ? b.login.recent : [];
						const last = recent.length > 0 ? recent[recent.length - 1] : undefined;
						if (last && Number(last.at) >= Number(sess.since)) {
							if (last.status === 'done') return { done: true, account: String(last.account || '') };
							return { done: true, error: String(last.message || last.status || 'failed') };
						}
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'doubao') {
				const loginPath = '/plugins/dsh-connect/doubao/login';
				const statusPath = '/plugins/dsh-connect/doubao/status';
				return {
					start: () => postJson(loginPath, { action: 'start' }).then((b) => {
						if (!b || b.state === 'failed' || (b.error !== undefined && b.error !== '')) {
							throw new Error(String((b && b.error) || 'doubao-login-start-failed'));
						}
						return {
							url: String((b && b.url) || ''),
							ticket: '',
							skipWindowOpen: true,
							signedIn: b.signedIn === true,
							account: String((b && b.account) || ''),
						};
					}),
					poll: (sess) => {
						if (sess && sess.signedIn === true) {
							return Promise.resolve({ done: true, account: sess.account || '豆包工作' });
						}
						return getJson(statusPath).then((b) => {
							if (b && b.status === 'signed-in') return { done: true, account: String(b.account || '豆包工作') };
							return { done: false };
						});
					},
				};
			}
			return undefined;
		}

		// 同一时刻更新冷却栏和卡片，只让显示秒数的组件重绘。
		const countdownTicks = new Set();
		let countdownClock = null;
		function stopTick(tick) {
			countdownTicks.delete(tick);
			if (!countdownTicks.size && countdownClock !== null) {
				clearInterval(countdownClock);
				countdownClock = null;
			}
		}
		function BreakerCountdown(props) {
			const leftMs = Number(props.leftMs) || 0;
			const fetchedAt = Number(props.fetchedAt) || 0;
			const onZero = props.onZero;
			const remaining = (now, base) => Math.max(0, Math.ceil((leftMs - Math.max(0, now - base)) / 1000));
			const [sec, setSec] = react.useState(() => {
				const now = Date.now();
				return remaining(now, fetchedAt > 0 ? fetchedAt : now);
			});
			react.useEffect(() => {
				const now = Date.now();
				const base = fetchedAt > 0 ? fetchedAt : now;
				const initial = remaining(now, base);
				setSec(initial);
				if (initial <= 0) return undefined;
				const tick = current => {
					const next = remaining(current, base);
					setSec(next);
					if (next === 0) {
						stopTick(tick);
						if (typeof onZero === 'function') onZero();
					}
				};
				countdownTicks.add(tick);
				if (countdownClock === null) {
					countdownClock = setInterval(() => {
						if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
						const tNow = Date.now();
						for (const update of countdownTicks) update(tNow);
					}, 1000);
				}
				return () => stopTick(tick);
			}, [leftMs, fetchedAt, onZero]);
			const minutes = Math.ceil(sec / 60);
			const duration = sec >= 3600 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
				: sec > 60 ? Math.floor(sec / 60) + 'm ' + sec % 60 + 's' : sec + 's';
			if (props.format) return sec <= 60 ? props.format('breakerLeft', { sec }) : props.format('breakerPause', { duration });
			return react.createElement('span', { className: 'dcp-warn' }, String(props.kind || '') + ' ' + duration);
		}

		function PoolCreditsPanel(props) {
		const t = safeT(props && props.t);
		const st = usePool(true);
		const [view, setView] = react.useState('overview');
		const inUsage = view === 'usage';
		const usagePane = useUsage(inUsage);
		const onClose = typeof props.onClose === 'function' ? props.onClose : () => {};
		const [claim, setClaim] = react.useState('idle');
		const [toast, setToast] = react.useState(null);
		const [copied, setCopied] = react.useState(false);
		const [expanded, setExpanded] = react.useState(false);
		const [expOpen, setExpOpen] = react.useState(false);
		const [hideZero, setHideZero] = react.useState(true);
		const [showAllRoutes, setShowAllRoutes] = react.useState(false);
		const [openRouteKey, setOpenRouteKey] = react.useState('');
		const routeButtons = react.useRef(new Map());
		const [packageRoute, setPackageRoute] = react.useState('');
		const packageSearch = react.useRef(null);
		const [query, setQuery] = react.useState('');
		const [libQuery, setLibQuery] = react.useState('');
		const [libFilter, setLibFilter] = react.useState('all');
		const [libOpenId, setLibOpenId] = react.useState('');
		const [brkBusy, setBrkBusy] = react.useState('');
		const [caBusy, setCaBusy] = react.useState(false);
		const panelAlive = react.useRef(true);
		const claimLock = react.useRef(null);
		const caCtrlRef = react.useRef(null);
		const breakerLock = react.useRef(false);
		const listRevision = react.useRef(0);
		const panelTimersRef = react.useRef(new Set());
		const cancelLater = (id) => {
			clearTimeout(id);
			panelTimersRef.current.delete(id);
		};
		const later = (fn, ms) => {
			if (!panelAlive.current) return null;
			const id = setTimeout(() => { panelTimersRef.current.delete(id); fn(); }, ms);
			panelTimersRef.current.add(id);
			return id;
		};
		const clearLater = () => {
			for (const id of Array.from(panelTimersRef.current)) clearTimeout(id);
			panelTimersRef.current.clear();
			toastTimerRef.current = null;
			claimTimerRef.current = null;
			copiedTimerRef.current = null;
		};
		const toastTimerRef = react.useRef(null);
		const claimTimerRef = react.useRef(null);
		const copiedTimerRef = react.useRef(null);
		const loginRunIdRef = react.useRef(0);
		react.useEffect(() => () => clearLater(), []);
		const showToast = (next, ms = 4000) => {
			if (!panelAlive.current) return;
			if (toastTimerRef.current !== null) { cancelLater(toastTimerRef.current); toastTimerRef.current = null; }
			setToast(next);
			if (next !== null && ms > 0) {
				toastTimerRef.current = later(() => { toastTimerRef.current = null; setToast(null); }, ms);
			}
		};

		const doc = st.doc;
		const broken = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.broken) ? doc.pool.broken : []);

		const [addOpen, setAddOpen] = react.useState(false);
		const [addTab, setAddTab] = react.useState('workbuddy');
		const [addList, setAddList] = react.useState(undefined);
		const [addListBusy, setAddListBusy] = react.useState(false);
		const [addBusy, setAddBusy] = react.useState('');
		const [addNote, setAddNote] = react.useState(undefined);
		const [addDraft, setAddDraft] = react.useState({});
		const [addPat, setAddPat] = react.useState({});
		const [addCustom, setAddCustom] = react.useState({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
		react.useEffect(() => {
			panelAlive.current = true;
			return () => {
				panelAlive.current = false;
				claimLock.current?.abort();
				caCtrlRef.current?.abort();
				caCtrlRef.current = null;
				loginRunIdRef.current += 1;
			};
		}, []);
		const addSay = (ok, text) => { if (panelAlive.current === true) setAddNote({ ok: ok === true, text: String(text) }); };
		const addReload = () => {
			const revision = ++listRevision.current;
			const current = () => panelAlive.current && revision === listRevision.current;
			setAddListBusy(true);
			return getJson(AUTH_PATH)
				.then((v) => { if (current() && v && Array.isArray(v.channels)) setAddList(v); })
				.catch((e) => { if (current()) addSay(false, errMsg(e, t, 15000)); })
				.finally(() => { if (current()) setAddListBusy(false); });
		};
		const addToggle = () => {
			const next = addOpen !== true;
			setAddOpen(next);
			setAddNote(undefined);
			if (!next) { setFieldError(''); loginRunIdRef.current += 1; listRevision.current += 1; setAddListBusy(false); setAddBusy(''); }
			if (next === true) void addReload();
		};
		const addLogin = (channel, options) => {
			const spec = loginSpec(channel, options);
			if (spec === undefined) { addSay(false, t('addNoBrowserLogin')); return; }
			const runId = ++loginRunIdRef.current;
			const busyKey = (options !== undefined && options !== null && options.rebind === true ? 'rebind:' : 'login:') + String(channel.id);
			setAddBusy(busyKey);
			addSay(true, t('addWaiting'));
			spec.start().then((sess) => {
				if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
				if (sess && sess.skipWindowOpen !== true && typeof sess.url === 'string' && sess.url !== '') {
					let opened = null;
					try { opened = window.open(sess.url, '_blank', 'noopener'); } catch (e) {}
					if (!opened) addSay(false, '浏览器拦截了登录弹窗，请允许弹窗或手动打开：' + sess.url);
				}
				const deadline = Date.now() + LOGIN_GIVE_UP_MS;
				let pollFails = 0;
				const tick = () => {
					if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
					if (Date.now() > deadline) { setAddBusy(''); addSay(false, t('addTimeout')); return; }
					spec.poll(sess).then((r) => {
						if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
						pollFails = 0;
						if (r.done !== true) { later(tick, LOGIN_POLL_MS); return; }
						setAddBusy('');
						if (r.error !== undefined && r.error !== '') { addSay(false, t('addLoginFailed', { error: String(r.error) })); void addReload(); return; }
						addSay(true, t('addLoginDone', { name: String(r.account || channel.id) }));
						void st.reload();
						void addReload();
						[1500, 5000].forEach((ms) => later(() => { if (panelAlive.current === true) void st.reload(); }, ms));
					}, (err) => {
						if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
						pollFails += 1;
						const msg = String((err && err.message) || err || '');
						if (/\bHTTP (?:401|403|404)\b/.test(msg) || pollFails >= 8) {
							setAddBusy('');
							addSay(false, t('addLoginFailed', { error: errMsg(err, t, 15000) }));
							return;
						}
						later(tick, LOGIN_POLL_MS);
					});
				};
				later(tick, LOGIN_POLL_MS);
			}).catch((e) => { if (panelAlive.current === true && loginRunIdRef.current === runId) { setAddBusy(''); addSay(false, errMsg(e, t, 30000)); } });
		};
		const addCreateSlot = (kind) => {
			const raw = addDraft[kind] === undefined ? addNextId(kind) : addDraft[kind];
			const id = String(raw || '').trim();
			if (id === '') { addSay(false, t('addNeedId')); return; }
			setAddBusy('create:' + kind);
			postJson(AUTH_PATH, { op: 'create', kind, id, displayName: id })
				.then(() => { if (!panelAlive.current) return; setAddBusy(''); addSay(true, t('addRestartHint', { id })); void addReload(); })
				.catch((e) => { if (!panelAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		const addSavePat = (channel) => {
			const value = String(addPat[channel.id] === undefined ? '' : addPat[channel.id]).trim();
			if (value === '') { addSay(false, t('addNeedPat')); return; }
			setAddBusy('pat:' + String(channel.id));
			postJson(AUTH_PATH, { channel: String(channel.id), secret: value })
				.then(() => {
					if (!panelAlive.current) return;
					setAddBusy('');
					addSay(true, t('addPatSaved'));
					setAddPat((prev) => Object.assign({}, prev, { [channel.id]: '' }));
					void st.reload();
					void addReload();
				})
				.catch((e) => { if (!panelAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		const customLock = react.useRef(false);
		const [fieldError, setFieldError] = react.useState('');
		function customProblem(field, message) {
			setFieldError(field);
			addSay(false, t(message));
		}
		const addSubmitCustom = () => {
			if (customLock.current) return;
			const check = validateCustomRouteInput(addCustom);
			if (!check.ok) {
				const msgMap = { missing: 'addNeedCustom', 'invalid-id': 'addInvalidId', 'invalid-url': 'addInvalidUrl', 'invalid-models': 'addInvalidModels' };
				return customProblem(check.field, msgMap[check.code] || 'addNeedCustom');
			}
			const { id, baseUrl, models } = check;
			const key = String(addCustom.key || '').trim();
			setFieldError('');
			setAddNote(undefined);
			customLock.current = true;
			let created = false;
			setAddBusy('custom');
			postJson(AUTH_PATH, { op: 'create', kind: 'custom', id, displayName: id, baseUrl, apiPath: String(addCustom.apiPath || ''), models })
				.then(() => {
					created = true;
					return key === '' ? undefined : postJson(AUTH_PATH, { channel: id, secret: key });
				})
				.then(() => {
					if (!panelAlive.current) return;
					setAddBusy('');
					addSay(true, t('addCustomDone', { id }));
					setAddCustom({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
					void addReload();
				})
				.catch((e) => {
					if (!panelAlive.current) return;
					setAddBusy('');
					addSay(false, created ? t('addPartial', { id }) : errMsg(e, t, 30000));
					if (created) void addReload();
				})
				.finally(() => { customLock.current = false; });
		};

		const total = doc === undefined ? undefined : Number(doc.credits && doc.credits.total);
		const accounts = doc === undefined ? [] : (Array.isArray(doc.credits && doc.credits.accounts) ? doc.credits.accounts : []);
		const routes = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.routes) ? doc.pool.routes.filter(r => typeof r?.key === 'string' && r.key) : []);
		// 旧版宿主没有 includedInTotal，沿用其原有展示口径。
		const countedRoutes = routes.filter(countedRoute);
		const models = doc === undefined ? 0 : (Array.isArray(doc.models) ? doc.models.length : 0);
		const voucherFirst = (doc && doc.pool && doc.pool.voucherFirst) === true;
		const isOff = doc !== undefined && doc.active === false;
		const isStale = doc !== undefined && st.at > 0 && (Date.now() - st.at) > STALE_MS;
		const hasError = st.error !== '';
		const hasSynthetic = routes.some((r) => r && r.syntheticBalance === true && !r.fallbackReason);
		const emptyCredits = doc !== undefined && !hasSynthetic && !poolHasReading(doc, routes);
		let maxRemaining = 0;
		for (const r of routes) {
			const n = routeRemaining(r);
			if (Number.isFinite(n) && n > maxRemaining) maxRemaining = n;
		}
		const q = String(query || '').trim().toLowerCase();
		const nowMs = Date.now();
		const accountRemain = a => Number(a?.remain ?? a?.remaining);
		const livePack = a => accountRemain(a) > 0 && !(toEpochMs(expiryRaw(a)) <= nowMs);
		const matchingAccounts = accounts.filter(a => (!packageRoute || a?.route === packageRoute) &&
			(!q || (String(a?.route || '') + ' ' + accountPkgName(a)).toLowerCase().includes(q)));
		const availablePacks = matchingAccounts.filter(livePack);
		const positiveCount = availablePacks.length;
		const filtered = hideZero ? availablePacks : matchingAccounts;
		const groupedAccounts = (() => {
		const byKey = new Map();
		const out = [];
		for (const a of filtered) {
		const ms = toEpochMs(expiryRaw(a));
		const key = JSON.stringify([a?.route, accountPkgName(a), ms]);
		let g = byKey.get(key);
		if (g === undefined) { g = { sample: a, count: 0, remain: 0, size: 0, hasSize: false, earliestMs: Number.isFinite(ms) ? ms : undefined }; byKey.set(key, g); out.push(g); }
		g.count += 1;
		const rem = accountRemain(a); if (Number.isFinite(rem)) g.remain += rem;
		const sz = Number(a && a.size); if (Number.isFinite(sz)) { g.size += sz; g.hasSize = true; }
		}
		return out.sort((a, b) => (a.earliestMs ?? Infinity) - (b.earliestMs ?? Infinity));
		})();
		const shown = expanded || q !== '' ? groupedAccounts : groupedAccounts.slice(0, COLLAPSED_COUNT);
		const autoOn = (st.prefs && st.prefs.autoCheckin) === true;
		const mergeOn = (st.prefs && st.prefs.poolMergeModels) !== false;
		const costOn = (st.prefs && st.prefs.poolCostFirst) === true;
		const voucherPrefOn = (st.prefs && st.prefs.poolVoucherFirst) === true;
		const poolOn = (st.prefs && st.prefs.poolEnabled) !== false;
		const showRoutesOn = (st.prefs && st.prefs.poolShowRoutes) === true;
		const boostOn = (st.prefs && st.prefs.poolAutoBoostEffort) === true;
		const burnOn = (st.prefs && st.prefs.poolBurnExpiringFirst) !== false;
		const prefsReady = st.prefs !== undefined && !st.prefsBusy;
		const voucherRoutes = countedRoutes.filter((r) => r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget))));
		const voucherTotalRemain = voucherRoutes.reduce((s, r) => s + (Number.isFinite(Number(r && r.remaining)) ? Number(r.remaining) : 0), 0);
		const voucherBudget = voucherRoutes.reduce((s, r) => s + (Number.isFinite(Number(r && r.maxBudget)) ? Number(r.maxBudget) : 0), 0);
		const voucherSpend = voucherRoutes.reduce((s, r) => s + (Number.isFinite(Number(r && r.spend)) ? Number(r.spend) : 0), 0);
		const allCoupons = [];
		for (const r of voucherRoutes) {
			if (Array.isArray(r.coupons)) {
				for (const c of r.coupons) { if (c) allCoupons.push(c); }
			}
		}
		const couponCount = allCoupons.length;
		let soonest = '';
		for (const r of voucherRoutes) { const x = r && r.expiresSoonest; if (typeof x === 'string' && x !== '' && (soonest === '' || x < soonest)) soonest = x; }
		const offerModels = (doc === undefined || !Array.isArray(doc.models)) ? [] : doc.models.filter((m) => m && (m.free === true || (m.freeUntil !== undefined && Date.parse(String(m.freeUntil)) > Date.now()))).slice(0, 12);
		const singleCouponNo = couponCount === 1 ? String((allCoupons[0] && (allCoupons[0].no || allCoupons[0].id)) || '') : '';
		const voucherUsedPct = voucherBudget > 0 ? Math.max(0, Math.min(100, Math.round((voucherSpend / voucherBudget) * 100))) : 0;
		const voucherSummary = voucherRoutes.length === 0 ? null : react.createElement('div', { className: 'dcp-card' },
		react.createElement('div', { className: 'dcp-card__head' },
		react.createElement('span', { className: 'dcp-card__title' },
		t('voucherBalance'),
		react.createElement('span', { className: 'dcp-tag dcp-tag--voucher', title: singleCouponNo }, t('coupons', { count: couponCount })),
		),
		react.createElement('span', { className: 'dcp-card__value' }, fmt(voucherTotalRemain)),
		),
		react.createElement('div', { className: 'dcp-card__sub', title: soonest !== '' ? clockIso(soonest) : '' },
		t('voucherBudget', { value: fmt(voucherBudget) }) + ' · ' + t('voucherSpend', { value: fmt(voucherSpend) }) + (soonest !== '' ? ' · ' + t('expiresSoonest', { time: shortClock(soonest) }) : '') + (singleCouponNo ? ' · #' + singleCouponNo : ''),
		),
		voucherBudget > 0 ? react.createElement('div', { className: 'dcp-card__bar', title: voucherUsedPct + '%' },
		react.createElement('div', { className: 'dcp-card__barfill', style: { width: (100 - voucherUsedPct) + '%' } })) : null,
		couponCount > 1 ? allCoupons.map((c, j) => react.createElement('div', { className: 'dcp-card__row', key: String(j) },
		react.createElement('span', { className: 'dcp-card__rowname' }, String((c && (c.no || c.id || c.description)) || t('voucher'))),
		react.createElement('span', { className: 'dcp-row__num', title: c && c.expiryTime ? clockIso(c.expiryTime) : '' }, fmt(c && c.remaining) + (c && c.expiryTime ? ' · ' + shortClock(c.expiryTime) : '')),
		)) : null,
		);
		const offersList = offerModels.length === 0 ? null : react.createElement('div', { className: 'dcp-offers' },
		react.createElement('span', { className: 'dcp-offers__label' }, t('modelOffers')),
		offerModels.map((m, i) => {
		const left = freeLeft(m.freeUntil);
		const sub = left !== '' ? t('freeLeft', left) : (m && m.freeLabel ? String(m.freeLabel) : t('freeNow'));
		return react.createElement('span', {
		className: 'dcp-offers__chip', key: String((m && m.id) || '') + ':' + i,
		title: [m && m.freeLabel ? String(m.freeLabel) : '', m && m.freeUntil ? t('freeUntil', { time: clockIso(m.freeUntil) }) : ''].filter(Boolean).join(' · '),
		},
		react.createElement('span', null, String((m && (((!mergeOn || m.unmerged === true) ? (m.routeName || m.name) : m.name) || m.id)) || '?')),
		react.createElement('span', { className: 'dcp-offers__sub' }, sub),
		);
		}),
		);
		function auxSwitchRow(labelKey, shortKey, hintKey, on, onToggle, spanFull) {
		return react.createElement('button', {
		type: 'button', className: 'dcp-switch dcp-switch--aux' + (spanFull ? ' dcp-switch--span' : ''), onClick: onToggle,
		disabled: !prefsReady, 'aria-busy': st.prefsBusy ? 'true' : 'false', 'aria-pressed': on ? 'true' : 'false',
		title: t(hintKey),
		'aria-label': t(labelKey) + ': ' + (on ? t('autoCheckinOn') : t('autoCheckinOff')),
		},
		react.createElement('span', { className: 'dcp-switch__text' }, t(labelKey),
		react.createElement('span', { className: 'dcp-switch__hint' }, t(shortKey))),
		react.createElement('span', { className: on ? 'dcp-switch__track dcp-switch__track--on' : 'dcp-switch__track' },
		react.createElement('span', { className: 'dcp-switch__knob' })),
		);
		}
		const auxPool = auxSwitchRow('poolEnabled', 'poolEnabledShort', 'poolEnabledHint', poolOn, () => void setPref('poolEnabled', !poolOn), true);
		const auxAutoCheckin = auxSwitchRow('autoCheckin', 'autoCheckinShort', 'autoCheckinHint', autoOn, () => void setAutoCheckin(!autoOn), false);
		const auxBurn = auxSwitchRow('burnExpiring', 'burnExpiringShort', 'burnExpiringHint', burnOn, () => void setPref('poolBurnExpiringFirst', !burnOn), false);
		const auxVoucher = auxSwitchRow('voucherFirstPref', 'voucherFirstShort', 'voucherFirstHint', voucherPrefOn, () => void setPref('poolVoucherFirst', !voucherPrefOn), false);
		const auxCost = auxSwitchRow('costFirst', 'costFirstShort', 'costFirstHint', costOn, () => void setPref('poolCostFirst', !costOn), false);
		const auxMerge = auxSwitchRow('mergeModels', 'mergeModelsShort', 'mergeModelsHint', mergeOn, () => void setPref('poolMergeModels', !mergeOn), false);
		const auxShowRoutes = auxSwitchRow('showRoutes', 'showRoutesShort', 'showRoutesHint', showRoutesOn, () => void setPref('poolShowRoutes', !showRoutesOn), false);
		const auxBoost = auxSwitchRow('autoBoost', 'autoBoostShort', 'autoBoostHint', boostOn, () => void setPref('poolAutoBoostEffort', !boostOn), false);

		const onResetBreaker = async (routeKey) => {
		const busyKey = routeKey || '*';
		if (breakerLock.current) return;
		breakerLock.current = true;
		setBrkBusy(busyKey);
		try {
		const res = await clearBreaker(routeKey || '');
		const cnt = res && typeof res.cleared === 'number' ? res.cleared : (routeKey ? 1 : broken.length);
		showToast({ ok: true, text: t('breakerCleared', { count: cnt }) }, 4000);
		} catch (e) {
		showToast({ ok: false, text: t('breakerClearFail', { error: errMsg(e, t, REQUEST_TIMEOUT_MS) }) }, 5000);
		} finally {
		breakerLock.current = false;
		if (panelAlive.current) setBrkBusy('');
		}
		};

		const onCheckin = async () => {
		if (claimLock.current) return;
		claimLock.current = new AbortController();
		if (claimTimerRef.current !== null) { cancelLater(claimTimerRef.current); claimTimerRef.current = null; }
		setClaim('busy');
		try {
		const r = await doCheckin(claimLock.current);
		if (!panelAlive.current) return;
		setClaim(r.ok ? 'done' : 'failed');
		const sum = r && r.body && r.body.summary ? r.body.summary : null;
		const resRows = r && r.body && Array.isArray(r.body.results) ? r.body.results : [];
		const notes = resRows.filter((x) => x && (x.note || x.message)).map((x) => String(x.displayName || x.id) + ': ' + String(x.note || x.message)).join('\n');
		if (sum) {
		const msg = t('checkinSummary', { claimed: Number(sum.claimed) || 0, done: Number(sum.done) || 0 }) + ((Number(sum.failed) || 0) > 0 ? t('checkinSummaryFail', { failed: Number(sum.failed) }) : '');
		showToast({ ok: r.ok && (Number(sum.failed) || 0) === 0, text: msg, title: notes }, 6000);
		} else {
		showToast({ ok: r.ok, text: r.ok ? t('checkinDone') : t('checkinFailed'), title: notes }, 6000);
		}
		later(() => { void loadPool(true); }, 1500);
		} catch (e) {
		if (!panelAlive.current) return;
		setClaim('failed');
		showToast({ ok: false, text: t('checkinFailed') + ': ' + errMsg(e, t, 30000) }, 6000);
		} finally {
		claimLock.current = null;
		}
		claimTimerRef.current = later(() => { claimTimerRef.current = null; setClaim('idle'); }, 5000);
		};
		const onCopyModelId = (mId) => {
			void copyText(mId).then((ok) => {
				if (!panelAlive.current) return;
				if (ok === true) showToast({ ok: true, text: t('modelIdCopied', { id: mId }) }, 2600);
				else showToast({ ok: false, text: t('copyFailed') }, 3000);
			});
		};
		const onCopy = () => {
		void copySummary(t).then((ok) => {
		if (!panelAlive.current) return;
		if (copiedTimerRef.current !== null) { cancelLater(copiedTimerRef.current); copiedTimerRef.current = null; }
		setCopied(ok === true);
		if (ok === true) showToast({ ok: true, text: t('summaryCopied') }, 3000);
		else showToast({ ok: false, text: t('copyFailed') }, 4000);
		copiedTimerRef.current = later(() => { copiedTimerRef.current = null; setCopied(false); }, 2200);
		});
		};

		const gqLang = (function () { try { return String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase(); } catch { return ''; } })();
		const qt = (k, params) => {
			let out;
			try { out = t(k, params); } catch { out = undefined; }
			if (typeof out === 'string' && out !== k && out !== 'undefined' && out.indexOf('{') < 0) return out;
			const zhFirst = gqLang.indexOf('zh') === 0;
			const base = (zhFirst ? (zh[k] ?? en[k]) : (en[k] ?? zh[k])) ?? k;
			return String(base).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined) ? String(params[n]) : m);
		};

		// —— CodeArts 状态计算：正常态内嵌进概览卡片，异常态在顶部告警并提供重新登录 ——
		const ca = (doc && doc.codearts && typeof doc.codearts === 'object') ? doc.codearts : null;
		const caAuth = (doc && doc.codeartsAuth && typeof doc.codeartsAuth === 'object') ? doc.codeartsAuth : null;
		const caCredits = (ca && ca.credits && typeof ca.credits === 'object') ? ca.credits : null;
		const caCreditAccounts = (caCredits && Array.isArray(caCredits.accounts)) ? caCredits.accounts : [];
		const caAuthAccounts = (caAuth && Array.isArray(caAuth.accounts)) ? caAuth.accounts : [];
		const caLoggedIn = !!(ca && (ca.loggedIn === true || Number(ca.accountCount) > 0 || caCreditAccounts.length > 0 || caAuthAccounts.length > 0));
		let caErr = '';
		let caErrKind = '';
		const isModelPermission = (text) => /无权调用|企业管理员开通|model.{0,40}(permission|forbidden|not authorized)|access denied.{0,30}model/iu.test(String(text || ''));
		const classifyCaError = (text, explicit) => {
			if (explicit === 'auth' || explicit === 'network' || explicit === 'upstream') return explicit;
			if (explicit === 'reused' || explicit === 'other') return 'upstream';
			if (/invalid_grant|invalid_token|security token has expired|APIG\.0602|iam.{0,30}(invalid|expired|unauthorized)|token.{0,20}expir/i.test(String(text || ''))) return 'auth';
			if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up|timed? ?out|fetch failed|getaddrinfo|network|aborted/iu.test(String(text || ''))) return 'network';
			return 'upstream';
		};
		for (const a of caCreditAccounts) {
			if (a && a.error && !isModelPermission(a.error)) {
				caErr = String(a.error);
				caErrKind = classifyCaError(caErr, a.errorKind);
				break;
			}
		}
		if (caErr === '' && ca && ca.error && !isModelPermission(ca.error)) {
			caErr = String(ca.error);
			caErrKind = classifyCaError(ca.error, ca.errorKind);
		}
		if (caErr === '' && ca && ca.models && ca.models.error && !isModelPermission(ca.models.error)) {
			caErr = String(ca.models.error);
			caErrKind = classifyCaError(ca.models.error, ca.models.errorKind);
		}
		const caStale = caAuthAccounts.some((a) => a && a.stale === true) || caCreditAccounts.some((a) => a && a.stale === true);
		const caNeedsLogin = caStale || caErrKind === 'auth';
		const caHealthy = caLoggedIn && !caStale && caErr === '';
		const caReason = caErr !== ''
			? (caErrKind === 'auth' ? qt('caTokenExpired') : (caErrKind === 'network' ? qt('caNetwork') : qt('caReadFailed')))
			: (caStale ? qt('caStale') : (caLoggedIn ? qt('caNoCredits') : qt('caSignedOut')));
		function caLogin() {
			setCaBusy(true);
			caCtrlRef.current?.abort();
			const ctrl = new AbortController();
			caCtrlRef.current = ctrl;
			const to = setTimeout(() => ctrl.abort(), 15000);
			fetch('/plugins/dsh-pool/codearts-oauth', {
			method: 'POST', credentials: 'same-origin',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ action: 'start' }),
			signal: ctrl.signal,
			})
			.then((r) => r.json().catch(() => undefined).then((b) => ({ ok: r.ok, status: r.status, b })))
			.then(({ ok, status, b }) => {
			if (!panelAlive.current) return;
			if (!ok || (b && b.ok === false)) throw new Error(String((b && b.error) || ('HTTP ' + status)));
			if (b && b.url) {
				let opened = null;
				try { opened = window.open(b.url, '_blank', 'noopener'); } catch (e) {}
				if (!opened) showToast({ ok: false, text: '登录弹窗被拦截，请允许弹窗或手动打开：' + b.url }, 8000);
			}
			[1200, 4000, 10000].forEach((ms) => later(() => { void st.reload(); }, ms));
			})
			.catch((e) => { if (panelAlive.current) showToast({ ok: false, text: qt('caLoginFailed', { error: errMsg(e, qt, 15000) }) }, 5000); })
			.finally(() => { clearTimeout(to); if (caCtrlRef.current === ctrl) caCtrlRef.current = null; if (panelAlive.current) setCaBusy(false); });
		}
		async function caRetry() {
			setCaBusy(true);
			caCtrlRef.current?.abort();
			const ctrl = new AbortController();
			caCtrlRef.current = ctrl;
			const to = setTimeout(() => ctrl.abort(), 15000);
			try {
				const r = await fetch('/plugins/dsh-pool/codearts-oauth', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify({ action: 'refresh' }),
					signal: ctrl.signal,
				});
				if (!r.ok) {
					const b = await r.json().catch(() => undefined);
					throw new Error(String((b && b.error) || ('HTTP ' + r.status)));
				}
				if (panelAlive.current) await st.reload();
			} catch (e) {
				if (panelAlive.current) showToast({ ok: false, text: qt('caRetryFailed', { error: errMsg(e, qt, 15000) }) }, 5000);
			} finally {
				clearTimeout(to);
				if (caCtrlRef.current === ctrl) caCtrlRef.current = null;
				if (panelAlive.current) setCaBusy(false);
			}
		}
		const codeartsBar = (doc === undefined || caHealthy) ? null : react.createElement('div', {
			className: 'dcp-cabar dcp-cabar--warn', role: 'status',
		},
			react.createElement('span', { className: 'dcp-cabar__label' }, qt('caTitle')),
			react.createElement('span', { className: 'dcp-cabar__value', title: caErr || '' },
			react.createElement('span', { className: 'dcp-cabar__tag' }, caReason)),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--primary', disabled: caBusy, onClick: caNeedsLogin || !caLoggedIn ? caLogin : caRetry }, caBusy ? (caNeedsLogin ? qt('caLoggingIn') : qt('caRetrying')) : (caNeedsLogin || !caLoggedIn ? qt('caRelogin') : qt('caRetry'))));

		const head = react.createElement('div', { className: 'dcp-head' },
		react.createElement('span', { className: 'dcp-head__badge', 'aria-hidden': 'true' }, POOL_ICON),
		react.createElement('span', { className: 'dcp-head__title' },
		react.createElement('span', { id: 'dcp-title' }, t('panelTitle')),
		(!st.busy && st.at > 0) ? react.createElement('span', { className: 'dcp-head__state', title: t('fetchedAt', { time: clock(st.at) }) }, ago(st.at, t)) : null,
		),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', 'data-dcp-autofocus': '1', onClick: () => { if (inUsage) usagePane.reload(); void st.reload(); }, disabled: st.busy, 'aria-busy': st.busy ? 'true' : 'false' }, st.busy ? t('refreshing') : t('refresh')),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--icon', onClick: onClose, 'aria-label': t('close'), title: t('close') }, '×'),
		);
		const tabList = [['overview', 'tabOverview'], ['models', 'tabModels'], ['usage', 'tabUsage'], ['detail', 'tabDetail']];
		const onTabKeyDown = (e, idx) => {
		let nextIdx = -1;
		if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabList.length;
		else if (e.key === 'ArrowLeft') nextIdx = (idx + tabList.length - 1) % tabList.length;
		else if (e.key === 'Home') nextIdx = 0;
		else if (e.key === 'End') nextIdx = tabList.length - 1;
		if (nextIdx >= 0) {
		e.preventDefault();
		const nextKey = tabList[nextIdx][0];
		setView(nextKey);
		const el = typeof document !== 'undefined' ? document.getElementById('dcp-tab-' + nextKey) : null;
		if (el && typeof el.focus === 'function') el.focus();
		}
		};
		const overviewAlert = broken.length > 0 || (doc !== undefined && !caHealthy);
		const tabs = react.createElement('div', { className: 'dcp-tabs', role: 'tablist' },
		...tabList.map(([k, label], idx) =>
		react.createElement('button', {
		key: k, type: 'button', role: 'tab', id: 'dcp-tab-' + k,
		className: view === k ? 'dcp-tab dcp-tab--on' : 'dcp-tab',
		'aria-selected': view === k ? 'true' : 'false',
		'aria-controls': 'dcp-tabpanel',
		tabIndex: view === k ? 0 : -1,
		onKeyDown: (e) => onTabKeyDown(e, idx),
		onClick: () => setView(k),
		}, t(label), (k === 'overview' && overviewAlert) ? react.createElement('span', { className: 'dcp-tab__dot', 'aria-hidden': 'true' }) : null)));
		const showAlertLive = hasError || isStale;
		const statusError = st.error === 'unexpected payload' ? t('badStatus') : st.error;
		const live = react.createElement('div', {
		className: hasError ? 'dcp-live dcp-live--err' : (showAlertLive ? 'dcp-live' : 'dcp-live dcp-live--sr'),
		role: 'status', 'aria-live': 'polite',
		},
		react.createElement('span', null, hasError ? (t('errorTitle') + ' · ' + statusError + (doc ? ' · ' + t('keptSnapshot') : '')) : (doc === undefined ? t('loading') : (isStale ? t('stale') : (st.busy ? t('refreshing') : t('updatedLive'))))),
		hasError ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void st.reload() }, t('retry')) : null,
		);
		const activeToast = st.prefError ? { ok: false, text: t('prefSaveFailed', { error: st.prefError }) } : toast;
		const toastBar = activeToast === null ? null : react.createElement('div', {
		className: activeToast.ok ? 'dcp-toast' : 'dcp-toast dcp-toast--err', role: 'status',
		},
		react.createElement('span', { className: 'dcp-toast__text', title: activeToast.title || activeToast.text }, activeToast.text),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', onClick: () => { showToast(null); if (st.prefError) patch({ prefError: '' }); }, 'aria-label': t('dismiss') }, '×'),
		);

		const expRoutes = countedRoutes.filter(r => !r.syntheticBalance && routeRemaining(r) > 0);
		const expSorted = expRoutes.map(r => ({ r, info: expiryInfo(r, nowMs, qt) }))
			.filter(x => x.info && x.info.ms > nowMs).sort((x, y) => x.info.ms - y.info.ms);
		const missing = expRoutes.length - expSorted.length;
		const expVisible = expOpen ? expSorted : expSorted.slice(0, EXPIRY_PREVIEW_COUNT);
		const expHiddenCount = expSorted.length - EXPIRY_PREVIEW_COUNT;
		const jumpToRoute = key => {
			setOpenRouteKey(key);
			later(() => {
				const button = routeButtons.current.get(key);
				button?.focus?.({ preventScroll: true });
				button?.parentElement?.scrollIntoView?.({ block: 'nearest' });
			}, 0);
		};
		const expChips = expVisible.map(({ r, info }) => {
			const name = String(r.displayName || r.key);
			const time = creditClock(info.ms, true, nowMs);
			return react.createElement('button', {
				type: 'button', key: r.key, title: info.title, onClick: () => jumpToRoute(r.key),
				className: 'dcp-expbar__chip' + (info.urgent ? ' dcp-expbar__chip--soon' : ''),
				'aria-label': [qt('expiryJump', { name }), info.amountText, info.relative, time, info.source].filter(Boolean).join(' · '),
			},
			react.createElement('span', { className: 'dcp-expbar__name' }, name),
			info.amountText ? react.createElement('span', { className: 'dcp-expbar__amount' }, info.amountText) : null,
			react.createElement('span', { className: 'dcp-expbar__time' },
				react.createElement('span', { className: 'dcp-expbar__relative' }, info.relative),
				react.createElement('time', { dateTime: new Date(info.ms).toISOString() }, time),
				info.source ? react.createElement('span', { className: 'dcp-expbar__source' }, info.source) : null),
			react.createElement('span', { 'aria-hidden': 'true' }, '›'));
		});
		const expiryBar = expRoutes.length === 0 ? null : react.createElement('section', { className: 'dcp-expbar', 'aria-label': qt('expiryTitle') },
			react.createElement('div', { className: 'dcp-expbar__head' },
				react.createElement('strong', null, qt('expiryTitle')),
				react.createElement('span', null, qt('expiryZone')),
				missing > 0 ? react.createElement('span', null, qt('expiryMissing', { count: missing })) : null,
				expHiddenCount > 0 ? react.createElement('button', {
					type: 'button', className: 'dcp-expbar__toggle', 'aria-expanded': expOpen, onClick: () => setExpOpen(v => !v),
				}, expOpen ? t('showLess') : qt('expiryMore', { count: expHiddenCount })) : null),
			expChips);

		const distColors = ['#34d399', '#60a5fa', '#fbbf24', '#a78bfa', '#22d3ee', '#f472b6', '#a3e635'];
		const distRoutes = countedRoutes.filter((r) => r.syntheticBalance !== true && Number.isFinite(Number(r.remaining)) && Number(r.remaining) > 0);
		const distSum = distRoutes.reduce((s, r) => s + Number(r.remaining), 0);
		const distBar = distSum > 0 && distRoutes.length > 1
			? react.createElement('div', { className: 'dcp-dist' },
				distRoutes.map((r, idx) => {
					const rem = Number(r.remaining);
					const share = Math.max(1, Math.round((rem / distSum) * 100));
					return react.createElement('div', {
						key: String(r.key || idx),
						className: 'dcp-dist__seg',
						role: 'button',
						tabIndex: 0,
						style: { width: (rem / distSum * 100) + '%', background: distColors[idx % distColors.length], cursor: 'pointer' },
						title: String((r && (r.displayName || r.key)) || '?') + ': ' + fmt(rem) + ' (' + share + '%)',
						onClick: () => setOpenRouteKey((prev) => (prev === String(r.key || '') ? '' : String(r.key || ''))),
						onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenRouteKey((prev) => (prev === String(r.key || '') ? '' : String(r.key || ''))); } },
					});
				}))
			: null;

		const totalCard = react.createElement('div', { className: isOff ? 'dcp-total dcp-total--off' : 'dcp-total' },
		react.createElement('div', { className: 'dcp-total__top' },
		react.createElement('span', { className: 'dcp-total__label' }, t('remaining')),
		react.createElement('div', { className: 'dcp-total__badges' },
		react.createElement('span', { className: isOff ? 'dcp-tag' : 'dcp-tag dcp-tag--ok' }, isOff ? t('inactive') : t('active')),
		broken.length > 0
		? react.createElement('span', { className: 'dcp-tag dcp-tag--warn' }, t('broken', { count: broken.length }))
		: react.createElement('span', { className: 'dcp-tag' }, t('brokenNone')),
		),
		),
		react.createElement('div', { className: 'dcp-total__main' },
		react.createElement('div', { className: isOff ? 'dcp-total__value dcp-total__value--off' : 'dcp-total__value' }, doc === undefined ? (hasError ? t('unavailable') : t('loading')) : (emptyCredits ? t('unavailable') : (hasSynthetic && total === 0 ? t('unlimitedQuota') : fmt(total)))),
		react.createElement('div', { className: 'dcp-meta' },
		react.createElement('span', { className: 'dcp-meta__item' }, t('models', { count: models })),
		react.createElement('span', { className: 'dcp-meta__item' }, '· ' + t('routes', { count: routes.length })),
		react.createElement('span', { className: 'dcp-meta__item' }, '· ' + t('packages', { count: accounts.length })),
		),
		),
		distBar,
		(isOff || emptyCredits) ? react.createElement('div', { className: 'dcp-total__sub' },
			isOff ? t('disabledHint') : st.busy ? t('probing') : routes.length === 0 ? t('noRoutes')
				: models > 0 && routes.some(r => r?.consumeRank > 0) ? t('noMeteredRoutes') : t('routeCreditsUnknownHint'),
			(!isOff && routes.length === 0 && !addOpen) ? react.createElement('button', {
				type: 'button', className: 'dcp-btn dcp-btn--xs dcp-btn--primary', style: { marginLeft: '8px' },
				onClick: () => { setAddOpen(true); void addReload(); },
			}, '＋ ' + t('addRoute')) : null) : null,
		voucherSummary,
		react.createElement('div', { className: 'dcp-hero-actions' },
		react.createElement('button', {
		type: 'button', className: 'dcp-btn dcp-btn--solid dcp-btn--sm', title: t('checkinHint'),
		onClick: () => void onCheckin(), disabled: claim === 'busy', 'aria-busy': claim === 'busy' ? 'true' : 'false',
		}, claim === 'busy' ? t('checkinBusy') : claim === 'done' ? t('checkinDone') : claim === 'failed' ? t('checkinFailed') : t('checkinAll')),
		react.createElement('button', {
		type: 'button', className: addOpen === true ? 'dcp-btn dcp-btn--primary dcp-btn--sm' : 'dcp-btn dcp-btn--sm',
		onClick: addToggle, 'aria-expanded': addOpen === true ? 'true' : 'false',
		}, addOpen === true ? t('addRouteHide') : '＋ ' + t('addRoute')),
		react.createElement('button', {
		type: 'button', className: 'dcp-btn dcp-btn--sm', style: { marginLeft: 'auto' },
		onClick: onCopy, disabled: doc === undefined,
		}, copied ? t('copied') : t('copy')),
		),
		);

		const brokenByKey = new Map();
		for (const b of broken) { if (b && b.key) brokenByKey.set(String(b.key), b); }
		const breakerLabel = b => b?.reason === 'account-restricted' ? t('breakerRestricted')
			: b?.reason === 'rate-limit' ? t('breakerRate') : b?.kind === 'quota' ? t('breakerQuota') : b?.kind;
		const deniedModels = new Map();
		for (const model of Array.isArray(doc?.models) ? doc.models : []) {
			if (!Array.isArray(model?.accessDenied)) continue;
			for (const item of model.accessDenied) {
				if (!item?.key) continue;
				const names = deniedModels.get(item.key) || [];
				names.push(String(model.baseName || model.name || model.id));
				deniedModels.set(item.key, names);
			}
		}
		const brokenKeys = new Set(brokenByKey.keys());
		const routeNameByKey = new Map();
		const fallbackByKey = new Map();
		for (const r of routes) {
			if (!r || !r.key) continue;
			routeNameByKey.set(String(r.key), String(r.displayName || r.key));
			if (r.fallbackReason) fallbackByKey.set(String(r.key), r.fallbackReason);
		}
		const burningKeys = new Set();
		const balanceList = doc && doc.pool && Array.isArray(doc.pool.balance) ? doc.pool.balance : [];
		for (const item of balanceList) {
			if (item && typeof item.routeKey === 'string' && item.routeKey !== '') burningKeys.add(item.routeKey);
		}
		const breakerBar = broken.length === 0 ? null : react.createElement('div', { className: 'dcp-brkbar', role: 'status' },
		react.createElement('div', { className: 'dcp-brkbar__head' },
		react.createElement('span', { className: 'dcp-brkbar__title' }, t('breakerTitle') + ' · ' + t('broken', { count: broken.length })),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker('') }, t('breakerClearAll')),
		),
		react.createElement('div', { className: 'dcp-brkbar__list' }, broken.map((b) => {
		const k = String((b && b.key) || '');
		const nm = routeNameByKey.get(k) || k;
		return react.createElement('span', { className: 'dcp-brkbar__chip', key: k, title: k + ' · ' + String((b && b.kind) || '') },
		react.createElement('span', null, nm),
		react.createElement(BreakerCountdown, { leftMs: b && b.leftMs, fetchedAt: st.at, kind: breakerLabel(b), onZero: refreshDueBreakers }),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker(k) }, t('breakerClearOne')),
		);
		})),
		);
		// 有可选模型且未报告异常的路由可能不提供余额。缺少读数不代表余额为零。
		const listedWithoutBalance = r => Number(r?.modelCount) > 0 && !r.fallbackReason && !r.signedOut && !r.creditsUnknown && !r.error;
		const filteredRoutes = routes.filter((r) => {
			const rem = routeRemaining(r);
			return (Number.isFinite(rem) ? rem > 0 : Number(r?.modelCount) > 0) ||
				Boolean(r && (r.balanceOwner || r.error || r.creditsUnknown || r.stale || r.syntheticBalance)) ||
				brokenKeys.has(String(r?.key)) || deniedModels.has(r?.key);
		});
		const visibleRoutes = showAllRoutes ? routes : filteredRoutes;
		const hiddenRouteCount = routes.length - filteredRoutes.length;
		const sameAccountKeys = (() => {
			const seen = new Map();
			for (const r of routes) {
				if (!r) continue;
				let group = r.balanceOwner;
				// 新宿主由汇总结果指定归属。仅兼容旧宿主的同号提示，不按读数猜测。
				if (!group && r.includedInTotal === undefined && typeof r.kind === 'string' && r.kind.trim()) {
					const raw = r.identity?.userId;
					const id = typeof raw === 'string' ? raw.trim() : Number.isSafeInteger(raw) ? String(raw) : '';
					if (id) group = JSON.stringify([r.kind.trim(), id]);
				}
				if (!group) continue;
				if (!seen.has(group)) seen.set(group, []);
				seen.get(group).push(String(r.key));
			}
			const dup = Object.create(null);
			for (const keys of seen.values()) if (keys.length > 1) for (const k of keys) dup[k] = keys;
			return dup;
		})();
		const routeRows = visibleRoutes.map((r) => {
		const rKey = String((r && r.key) || '');
		const remain = routeRemaining(r);
		const hasNum = Number.isFinite(remain);
		const err = r && r.error;
		const brk = brokenByKey.get(rKey);
		const blocked = deniedModels.get(rKey);
		const isBurning = burningKeys.has(rKey) && Number(r.consumeRank) > 0;
		const isBurnFirst = r && r.burnFirst === true;
		const bucketAt = toEpochMs(r.expiringAt);
		const hasToday = r.expiringToday !== false && Number(r.expiring) > 0 && bucketAt > nowMs &&
			bucketAt <= (Math.floor((nowMs + 28800000) / 86400000) + 1) * 86400000 - 28800000;
		const rank = Number.isFinite(Number(r && r.consumeRank)) ? Number(r.consumeRank) : 0;
		const isRouteOpen = openRouteKey === rKey && rKey !== '';
		const unknownCredits = r?.creditsUnknown === true || r?.fallbackReason === 'unknown';
		const offline = r?.signedOut === true || r?.fallbackReason === 'offline';
		const low = hasNum && remain > 0 && remain < LOW_CREDIT;
		const totalN = Number(r && r.total);
		const width = hasNum && Number.isFinite(totalN) && totalN > 0 ? Math.max(0, Math.min(100, (remain / totalN) * 100)) : pct(hasNum ? remain : 0, maxRemaining);
		const barClass = err || brk ? 'dcp-row__barfill dcp-row__barfill--err' : (low ? 'dcp-row__barfill dcp-row__barfill--low' : 'dcp-row__barfill');
		const dotClass = err || brk ? 'dcp-row__dot dcp-row__dot--err' : (low || offline || unknownCredits || (r && r.stale === true) ? 'dcp-row__dot dcp-row__dot--warn' : (isBurning ? 'dcp-row__dot dcp-pulse' : 'dcp-row__dot'));
		const expiry = expiryInfo(r, nowMs, qt);
		const policyText = r.expiryPolicy ? String(r.expiryPolicy) : '';
		const noteText = r.expiryNote ? String(r.expiryNote) : '';
		const packKey = r.balanceOwner || rKey;
		const hasPacks = accounts.some(a => a?.route === packKey);
		const showExpiry = !r.syntheticBalance && hasNum && remain > 0;
		const expLabel = expiry ? [expiry.source, expiry.ms > nowMs ? t('expiry', { time: creditClock(expiry.ms, true) }) : t('expiryPast'),
			expiry.ms > nowMs ? expiry.amountText : ''].filter(Boolean).join(' · ') : t('expiryUnknown');
		const remainStr = hasNum ? fmt(remain) + (Number.isFinite(totalN) && totalN > 0 ? ' / ' + fmt(totalN) : '') : (r?.syntheticBalance && !r.fallbackReason ? t('unlimitedQuota') : (listedWithoutBalance(r) ? t('routeNoReading') : '—'));
		const tags = [
			isBurnFirst ? react.createElement('span', { key: 'bf', className: 'dcp-tag dcp-tag--burn' }, t('burnFirstBadge')) : null,
			r && r.voucher === true ? react.createElement('span', { key: 'v', className: 'dcp-tag dcp-tag--voucher' }, t('voucher')) : null,
			r?.syntheticBalance && !r.fallbackReason ? react.createElement('span', { key: 'syn', className: 'dcp-tag dcp-tag--ok' }, t('unlimitedQuota')) : null,
			hasToday ? react.createElement('span', { key: 'td', className: 'dcp-tag dcp-tag--warn', title: creditClock(bucketAt) + ' UTC+8' }, t('burnToday', { value: fmt(r.expiring) })) : null,
			isBurning ? react.createElement('span', { key: 'bn', className: 'dcp-tag dcp-tag--burn' }, t('burningNow')) : null,
			brk ? react.createElement('span', { key: 'bk', className: 'dcp-tag dcp-tag--err', title: String(brk.kind || '') }, brk.kind === 'quota' ? breakerLabel(brk) + ' · ' : '', react.createElement(BreakerCountdown, { leftMs: brk.leftMs, fetchedAt: st.at, kind: breakerLabel(brk), format: t })) : null,
			blocked ? react.createElement('span', { key: 'denied', className: 'dcp-tag dcp-tag--warn', title: blocked.join(' / ') }, t('deniedModels', { count: blocked.length })) : null,
			offline ? react.createElement('span', { key: 'off', className: 'dcp-tag dcp-tag--warn' }, t('fallback_offline')) : null,
			err ? react.createElement('span', { key: 'er', className: 'dcp-tag dcp-tag--err', title: String(err) }, t('routeError')) : (unknownCredits ? react.createElement('span', { key: 'uk', className: 'dcp-tag dcp-tag--warn', title: t('routeCreditsUnknownHint') }, t('routeCreditsUnknown')) : (low ? react.createElement('span', { key: 'lw', className: 'dcp-tag dcp-tag--warn' }, t('lowCredit')) : null)),
			sameAccountKeys[rKey] !== undefined
				? react.createElement('span', { key: 'sa', className: 'dcp-tag dcp-tag--warn', title: t('sameAccountHint', { keys: sameAccountKeys[rKey].join(' / ') }) }, t(r.includedInTotal ? 'countedOnce' : 'sameAccount'))
				: null,
			hasNum && r.includedInTotal === false ? react.createElement('span', { key: 'omit', className: 'dcp-tag dcp-tag--warn' }, t('excludedBalance')) : null,
			r && r.identity && r.identity.deviceCollision === true
				? react.createElement('span', { key: 'dc', className: 'dcp-tag dcp-tag--err', title: t('deviceCollisionHint', { id: String((r && r.identity && r.identity.deviceId) || '') }) }, t('deviceCollision'))
				: null,
			r && r.stale === true ? react.createElement('span', { key: 'st', className: 'dcp-tag dcp-tag--warn', title: String((r && r.error) || '') || t('routeStaleHint') }, t('routeStale', { time: shortClock(r.lastGoodAt) || '—' })) : null,
		].filter(Boolean);
		const cardClass = 'dcp-route-card' + (err || brk ? ' dcp-route-card--err' : ((isBurning || rank === 1) ? ' dcp-route-card--burn' : ''));
		return react.createElement('div', { className: cardClass, key: rKey },
		react.createElement('button', {
		type: 'button', className: 'dcp-route-card__top',
		ref: node => { if (node) routeButtons.current.set(rKey, node); else routeButtons.current.delete(rKey); },
		'aria-expanded': isRouteOpen ? 'true' : 'false',
		onClick: () => setOpenRouteKey((cur) => (cur === rKey ? '' : rKey)),
		},
		rank > 0 ? react.createElement('span', { className: rank === 1 ? 'dcp-rank dcp-rank--first' : 'dcp-rank' }, '#' + rank) : null,
		react.createElement('span', { className: dotClass, 'aria-hidden': 'true' }),
		react.createElement('span', { className: 'dcp-row__name', title: String((r && (r.displayName || r.key)) || '?') }, String((r && (r.displayName || r.key)) || '?')),
		react.createElement('span', { className: 'dcp-row__num' }, t('remainingShort', { value: remainStr })),
		),
		hasNum ? react.createElement('div', { className: 'dcp-row__bar' }, react.createElement('div', { className: barClass, style: { width: width + '%' } })) : null,
		tags.length > 0 ? react.createElement('div', { className: 'dcp-route-card__tags' }, ...tags) : null,
		(showExpiry || brk || err) ? react.createElement('div', { className: 'dcp-row__sub' },
		showExpiry ? react.createElement('span', { className: 'dcp-expiry', title: expiry?.title }, expLabel) : null,
		err ? react.createElement('span', { className: 'dcp-err', title: String(err) }, String(err)) : null,
		brk ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker(rKey) }, t('breakerClearOne')) : null,
		) : null,
		isRouteOpen ? react.createElement('div', { className: 'dcp-route-card__detail' },
			(doc?.pool?.supportsRouteRefresh || hasPacks) ? react.createElement('div', { className: 'dcp-route-card__actions' },
				doc?.pool?.supportsRouteRefresh === true ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: st.busy,
					onClick: () => void loadPool(true, rKey) }, st.busy ? t('refreshing') : t('reloadRoute')) : null,
				hasPacks ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => {
					setPackageRoute(packKey);
					setQuery('');
					setExpanded(false);
					setHideZero(accounts.some(a => a?.route === packKey && livePack(a)));
					setView('detail');
					later(() => {
						packageSearch.current?.focus?.({ preventScroll: true });
						packageSearch.current?.closest?.('.dcp-sec')?.scrollIntoView?.({ block: 'start' });
					}, 0);
				} }, t('viewPackages')) : null) : null,
			react.createElement('span', null, t('models', { count: Number(r && r.modelCount) || 0 })),
			Number(r && r.hiddenModelCount) > 0 ? react.createElement('span', null, t('routeHiddenModels', { count: Number(r.hiddenModelCount) })) : null,
			Array.isArray(r && r.droppedModels) && r.droppedModels.length > 0 ? react.createElement('span', { title: r.droppedModels.join(', ') }, t('routeDroppedModels', { count: r.droppedModels.length })) : null,
			react.createElement('span', null, t('routePriority', { p: Number(r && r.priority) || 0 })),
			react.createElement('span', { style: { fontFamily: 'var(--cp-mono)' } }, rKey),
			noteText ? react.createElement('span', { style: { flexBasis: '100%' } }, noteText) : null,
			policyText ? react.createElement('span', { style: { flexBasis: '100%' } }, policyText) : null,
		) : null,
		);
		});

		const addChannels = (addList && Array.isArray(addList.channels)) ? addList.channels : [];
		const addOf = (kind) => addChannels.filter((c) => c && c.kind === kind);
		const addNextId = (kind) => {
			if (kind === 'workbuddy') {
				const n = Number(addList && addList.nextWorkbuddySlot);
				return 'workbuddy' + (Number.isFinite(n) && n > 0 ? n : addOf('workbuddy').length + 1);
			}
			if (kind === 'trae') {
				for (let i = 1; ; i += 1) { const id = i === 1 ? 'trae' : 'trae' + i; if (addOf('trae').every((c) => c.id !== id)) return id; }
			}
			if (kind === 'qoder') {
				for (let i = 1; ; i += 1) { const id = 'qoder' + i; if (addOf('qoder').every((c) => c.id !== id)) return id; }
			}
			return '';
		};
		const addSlotRow = (c) => {
			const busy = addBusy === 'login:' + String(c.id);
			const rebinding = addBusy === 'rebind:' + String(c.id);
			const unavailable = c.state === 'unavailable';
			const signedIn = c.state === 'signed-in';
			const canRebind = c.kind === 'trae' && unavailable !== true;
			return react.createElement('div', { className: 'dcp-add__slot', key: 'add-slot-' + String(c.id) },
				react.createElement('span', { className: 'dcp-add__name' }, String(c.displayName || c.id)),
				react.createElement('span', { className: 'dcp-add__acc' },
					signedIn
					? String(c.account || '') + (typeof c.userId === 'string' && c.userId !== '' ? ' · ' + c.userId.slice(-6) : '')
					: (unavailable ? t('addUnavailable') : t('addSignedOut')),
				),
				react.createElement('button', {
					type: 'button', className: 'dcp-btn dcp-btn--sm' + (signedIn ? '' : ' dcp-btn--primary'),
					disabled: busy || rebinding || unavailable, onClick: () => addLogin(c),
					title: unavailable ? t('addRestartHint', { id: String(c.id) }) : (typeof c.userId === 'string' && c.userId !== '' ? t('addKeepAccount', { id: c.userId }) : ''),
				}, busy ? t('addLoggingIn') : (signedIn ? t('addRelogin') : t('addLogin'))),
				canRebind ? react.createElement('button', {
					type: 'button', className: 'dcp-btn dcp-btn--sm',
					disabled: busy || rebinding, onClick: () => addLogin(c, { rebind: true }),
					title: t('addRebindHint'),
				}, rebinding ? t('addLoggingIn') : t('addRebind')) : null,
			);
		};
		const addPatForm = (c) => {
			const busy = addBusy === 'pat:' + String(c.id);
			return react.createElement('div', { className: 'dcp-add__form', key: 'add-pat-' + String(c.id) },
				react.createElement('div', { className: 'dcp-add__slot' },
					react.createElement('span', { className: 'dcp-add__name' }, String(c.displayName || c.id)),
					react.createElement('span', { className: 'dcp-add__acc' }, c.state === 'signed-in' ? String(c.account || '') : t('addSignedOut')),
				),
				react.createElement('div', { className: 'dcp-add__row' },
					react.createElement('input', {
						className: 'dcp-input', type: 'password', placeholder: t('addPatLabel'),
						value: addPat[c.id] === undefined ? '' : addPat[c.id],
						onChange: (e) => setAddPat(Object.assign({}, addPat, { [c.id]: e.target.value })),
					}),
					react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy, onClick: () => addSavePat(c) }, busy ? t('addCreating') : t('addPatSave')),
				),
			);
		};
		const addNewSlot = (kind) => react.createElement('div', { className: 'dcp-add__row' },
			react.createElement('input', {
				className: 'dcp-input', placeholder: t('addSlotId'),
				value: addDraft[kind] === undefined ? addNextId(kind) : addDraft[kind],
				onChange: (e) => setAddDraft(Object.assign({}, addDraft, { [kind]: e.target.value })),
			}),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: addBusy === 'create:' + kind, onClick: () => addCreateSlot(kind) }, addBusy === 'create:' + kind ? t('addCreating') : t('addNewSlot')),
		);
		const addField = (key, placeholder, extraProps) => react.createElement(key === 'models' ? 'textarea' : 'input', Object.assign({
			className: key === 'models' ? 'dcp-input dcp-model-list' : 'dcp-input', placeholder,
			'aria-label': placeholder, 'aria-invalid': fieldError === key ? 'true' : undefined,
			disabled: addBusy === 'custom',
			value: addCustom[key] === undefined ? '' : addCustom[key],
			onChange: (e) => {
				const value = e.target.value;
				if (fieldError === key) { setFieldError(''); setAddNote(undefined); }
				setAddCustom(prev => Object.assign({}, prev, { [key]: value }));
			},
		}, extraProps || {}));
		const addCustomForm = react.createElement('div', { className: 'dcp-add__form' },
			addField('id', t('addCustomId')),
			addField('baseUrl', t('addCustomBase')),
			addField('apiPath', t('addCustomPath')),
			addField('models', t('addCustomModels')),
			addField('key', t('addCustomKey'), { type: 'password', autoComplete: 'off' }),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--primary dcp-btn--sm', disabled: addBusy === 'custom', onClick: addSubmitCustom }, addBusy === 'custom' ? t('addCreating') : t('addCustomSubmit')),
		);
		const addCodeartsRows = addOf('codearts').length > 0
			? addOf('codearts').map(addSlotRow)
			: [addSlotRow({ id: 'codearts', kind: 'codearts', displayName: 'CodeArts', state: 'signed-out' })];
		const addDoubaoRows = addOf('doubao').length > 0
			? addOf('doubao').map(addSlotRow)
			: [addSlotRow({ id: 'doubao', kind: 'doubao', displayName: '豆包工作', state: 'signed-out' })];
		const addPlatforms = [
			['workbuddy', t('addWorkbuddy')],
			['trae', t('addTrae')],
			['codearts', t('addCodearts')],
			['doubao', t('addDoubao')],
			['qoder', t('addQoder')],
			['custom', t('addCustomPlatform')],
		];
		const addBodyByTab = () => {
			if (addTab === 'workbuddy') return react.createElement('div', { className: 'dcp-add__card' }, addOf('workbuddy').length > 0 ? addOf('workbuddy').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('workbuddy'));
			if (addTab === 'trae') return react.createElement('div', { className: 'dcp-add__card' }, addOf('trae').length > 0 ? addOf('trae').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('trae'));
			if (addTab === 'codearts') return react.createElement('div', { className: 'dcp-add__card' }, addCodeartsRows);
			if (addTab === 'doubao') return react.createElement('div', { className: 'dcp-add__card' }, addDoubaoRows);
			if (addTab === 'qoder') return react.createElement('div', { className: 'dcp-add__card' }, addOf('qoder').length > 0 ? addOf('qoder').map(addPatForm) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('qoder'));
			return react.createElement('div', { className: 'dcp-add__card' }, react.createElement('div', { className: 'dcp-add__hint' }, t('addCustomIntro')), addCustomForm);
		};
		const addSec = addOpen !== true ? null : react.createElement('div', { className: 'dcp-add' },
			react.createElement('div', { className: 'dcp-add__hint' }, t('addIntro')),
			react.createElement('div', { className: 'dcp-add__tabs', role: 'tablist' },
				addPlatforms.map(([pk, pl]) => react.createElement('button', {
					key: pk, type: 'button', role: 'tab', 'aria-selected': addTab === pk ? 'true' : 'false',
					className: addTab === pk ? 'dcp-add__tab dcp-add__tab--on' : 'dcp-add__tab',
					onClick: () => { setAddTab(pk); setFieldError(''); setAddNote(undefined); },
				}, pl)),
			),
			addListBusy === true && addList === undefined ? react.createElement('div', { className: 'dcp-add__hint' }, t('addLoading')) : addBodyByTab(),
			addNote === undefined ? null : react.createElement('div', { role: addNote.ok ? 'status' : 'alert', className: 'dcp-add__msg' + (addNote.ok === true ? ' dcp-add__msg--ok' : ' dcp-add__msg--err') }, addNote.text),
		);

		const hasBurnFirst = Array.isArray(doc && doc.pool && doc.pool.burnFirst) && doc.pool.burnFirst.length > 0;
		const routesSec = react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('routesTitle')),
		react.createElement('span', { className: 'dcp-tag dcp-tag--ok', title: t('orderHint') }, t('order') + ' · ' + (hasBurnFirst ? t('orderBurnFirst') : (voucherFirst ? t('orderVoucher') : t('orderCredits')))),
		hiddenRouteCount > 0 ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => setShowAllRoutes((v) => !v) }, showAllRoutes ? t('showLess') : t('showAll', { count: routes.length })) : null,
		),
		addSec,
		doc ? routesSecEmpty(routes.length, t) : null,
		routes.length > 0 ? react.createElement('div', { className: 'dcp-routes-list' }, routeRows) : null,
		);

		// —— 模型库独立页签 ——
		const libModels = (doc === undefined || !Array.isArray(doc.models)) ? [] : doc.models;
		const libQ = String(libQuery || '').trim().toLowerCase();
		const libFiltered = libModels.filter((m) => {
		if (!m) return false;
		if (libFilter === 'free' && m.free !== true) return false;
		if (libFilter === 'reasoning' && m.reasoning !== true) return false;
		if (libQ === '') return true;
		const hay = (String(m.baseName || '') + ' ' + String(m.name || '') + ' ' + String(m.id || '') + ' ' + (Array.isArray(m.channelLabels) ? m.channelLabels.join(' ') : '')).toLowerCase();
		return hay.includes(libQ);
		});
		const latchesMap = (doc && doc.pool && doc.pool.latches && typeof doc.pool.latches === 'object') ? doc.pool.latches : {};
		const librarySec = react.createElement('div', { className: 'dcp-sec dcp-lib' },
		offersList,
		react.createElement('div', { className: 'dcp-lib__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('modelLibrary')),
		boostOn ? react.createElement('span', { className: 'dcp-lib__effort', title: t('libHint') }, t('effortAuto')) : null,
		react.createElement('span', { className: 'dcp-lib__count' }, t('curatedCount', { count: libModels.length })),
		),
		libModels.length > 0 ? react.createElement('div', { className: 'dcp-filterbar' },
		react.createElement('input', {
		className: 'dcp-input', type: 'search', value: libQuery, placeholder: t('libSearchPlaceholder'),
		'aria-label': t('libSearchPlaceholder'),
		onChange: (e) => setLibQuery(e && e.target ? e.target.value : ''),
		}),
		react.createElement('div', { className: 'dcp-lib__pills' },
		...[['all', 'libFilterAll'], ['free', 'libFilterFree'], ['reasoning', 'libFilterReasoning']].map(([fk, fl]) =>
		react.createElement('button', {
		key: fk, type: 'button',
		className: libFilter === fk ? 'dcp-lib__pill dcp-lib__pill--on' : 'dcp-lib__pill',
		onClick: () => setLibFilter(fk),
		}, t(fl))))) : null,
		libModels.length === 0
		? react.createElement('div', { className: 'dcp-empty' }, doc === undefined ? (hasError ? t('unavailable') : t('loading')) : t('noRoutes'))
		: (libFiltered.length === 0
		? react.createElement('div', { className: 'dcp-empty' }, t('noMatch'))
		: react.createElement('div', { className: 'dcp-lib__list' }, libFiltered.map((m, i) => {
		const mId = String((m && m.id) || '');
		const nm = String((m && m.baseName) || (m && m.name) || mId || '?');
		const labels = (m && Array.isArray(m.channelLabels)) ? m.channelLabels : [];
		const cRoutes = (m && Array.isArray(m.routes)) ? m.routes : [];
		const free = !!(m && m.free === true);
		const rateN = (m && m.rate !== undefined) ? Number(m.rate) : NaN;
		const isOpen = libOpenId === mId && mId !== '';
		const attempts = isOpen && Array.isArray(m.attemptOrder) ? m.attemptOrder : null;
		const shownRoutes = attempts ? attempts.concat(cRoutes.filter((k) => !attempts.includes(k))) : cRoutes;
		const activeLatch = mId && typeof latchesMap[mId] === 'string' ? latchesMap[mId] : '';
		const ctxK = Number(m && m.contextWindow) > 0 ? Math.round(Number(m.contextWindow) / 1000) : 0;
		return react.createElement('div', { className: 'dcp-lib__item', key: mId + ':' + i },
		react.createElement('button', {
		type: 'button', className: 'dcp-lib__row', 'aria-expanded': isOpen ? 'true' : 'false',
		onClick: () => setLibOpenId((cur) => (cur === mId ? '' : mId)),
		},
		react.createElement('span', { className: i < 5 ? 'dcp-lib__rank dcp-lib__rank--top' : 'dcp-lib__rank' }, String(i + 1)),
		react.createElement('div', { className: 'dcp-lib__main' },
		react.createElement('span', { className: 'dcp-lib__name', title: String((m && m.routeName) || nm) }, nm),
		(showRoutesOn || !mergeOn || (m && m.unmerged === true)) && labels.length > 0
		? react.createElement('div', { className: 'dcp-lib__src' },
		labels.map((L, k) => react.createElement('span', { className: 'dcp-lib__chip', key: String(k) }, String(L))),
		)
		: null,
		),
		react.createElement('div', { className: 'dcp-lib__tags' },
		free ? react.createElement('span', { className: 'dcp-lib__free' }, t('libFree')) : null,
		Number.isFinite(rateN) && rateN > 0 ? react.createElement('span', { className: 'dcp-lib__rate' }, t('rate', { value: fmt(rateN) })) : null,
		)),
		isOpen ? react.createElement('div', { className: 'dcp-lib__sub' },
		react.createElement('span', null, t(attempts ? 'libAttempt' : 'libRoutesDetail') + ':'),
		...(shownRoutes.length > 0 ? shownRoutes : labels).map((rk, rkIdx) => {
		const rkStr = String(rk);
		const isLatch = activeLatch !== '' && rkStr === activeLatch;
		const breaker = brokenByKey.get(rkStr);
		const denied = Array.isArray(m.accessDenied) && m.accessDenied.find(item => item?.key === rkStr);
		const cooling = !!denied || (attempts ? rkIdx >= attempts.length : !!breaker);
		const prefix = attempts && !cooling ? '#' + (rkIdx + 1) + ' ' : '';
		const reason = fallbackByKey.get(rkStr);
		const state = denied ? t('modelDenied') : cooling ? (breaker?.reason ? breakerLabel(breaker) : t('libCooling'))
			: (reason ? t('fallback_' + reason) : '');
		const pause = denied || breaker;
		return react.createElement('span', {
		key: rkStr + ':' + rkIdx,
		className: isLatch && !cooling && !reason ? 'dcp-lib__chip dcp-lib__chip--latch' : 'dcp-lib__chip',
		}, prefix + (routeNameByKey.get(rkStr) || rkStr), state ? ' · ' + state : '',
		cooling && pause?.leftMs > 0 ? react.createElement(BreakerCountdown, { leftMs: pause.leftMs, fetchedAt: st.at }) : null,
		isLatch ? ' · ' + t('libLatch') : '');
		}),
		ctxK > 0 ? react.createElement('span', { className: 'dcp-lib__rate' }, t('libCtx', { k: ctxK })) : null,
		mId !== '' ? react.createElement('button', {
			type: 'button', className: 'dcp-btn dcp-btn--xs',
			style: { marginLeft: 'auto', fontFamily: 'var(--cp-mono)' },
			onClick: () => onCopyModelId(mId),
		}, mId) : null,
		) : null,
		);
		}))),
		);

		// —— 设置与套餐页签 ——
		const prefsAndCheckinSec = react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('libOptsTitle')),
		react.createElement('button', {
		type: 'button', className: 'dcp-btn dcp-btn--primary dcp-btn--sm', title: t('checkinHint'),
		onClick: () => void onCheckin(), disabled: claim === 'busy', 'aria-busy': claim === 'busy' ? 'true' : 'false',
		}, claim === 'busy' ? t('checkinBusy') : claim === 'done' ? t('checkinDone') : claim === 'failed' ? t('checkinFailed') : t('checkinAll')),
		),
		st.prefReadError ? react.createElement('div', { className: 'dcp-pref-feedback dcp-pref-feedback--err', role: 'alert' },
			react.createElement('span', { title: st.prefReadError }, t('prefReadFailed')),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void loadPrefs() }, t('retry')))
		: (st.prefsBusy || st.prefSaved || !st.prefs) ? react.createElement('div', { className: 'dcp-pref-feedback', role: 'status' },
			st.prefsBusy ? t('prefSaving') : (st.prefSaved ? t('prefSaved') : t('loading'))) : null,
		react.createElement('div', { className: 'dcp-lib__opts' },
		auxPool, auxAutoCheckin, auxBurn, auxVoucher, auxCost, auxMerge, auxShowRoutes, auxBoost,
		),
		);

		const accountsSec = accounts.length === 0 ? null : react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('accountsTitle') + ' · ' + t('packages', { count: groupedAccounts.length }) + ' · ' + t('expiryZone')),
		matchingAccounts.length > positiveCount ? react.createElement('button', {
		type: 'button', className: hideZero ? 'dcp-btn dcp-btn--primary dcp-btn--sm' : 'dcp-btn dcp-btn--sm',
		onClick: () => setHideZero((v) => !v),
		}, hideZero ? t('showZero', { count: matchingAccounts.length }) : t('hideZero', { count: positiveCount })) : null,
		),
		react.createElement('div', { className: 'dcp-filterbar' },
		react.createElement('input', { className: 'dcp-input', type: 'search', ref: packageSearch, value: query, placeholder: t('searchPlaceholder'),
		onChange: (e) => setQuery(e && e.target ? e.target.value : ''), 'aria-label': t('searchPlaceholder') }),
		),
		packageRoute ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm',
			onClick: () => setPackageRoute(''), 'aria-label': t('clearFilter') }, packageRoute + ' ×') : null,
		groupedAccounts.length === 0 ? react.createElement('div', { className: 'dcp-empty' }, t('noMatch')) : null,
		shown.map((g, i) => {
		const a = g.sample;
		const info = cleanAccountLabel(a, i);
		const isZero = (Number.isFinite(g.remain) && g.remain <= 0) || g.earliestMs <= nowMs;
		const expS = g.earliestMs === undefined ? t('expiryUnknown') : (g.earliestMs <= nowMs ? t('expiryPast') + ' · ' : '') + shortClock(g.earliestMs);
		return react.createElement('div', { className: isZero ? 'dcp-row dcp-row--zero' : 'dcp-row', key: String((a && a.route) || '') + ':' + accountPkgName(a) + ':' + i, title: info.full + (g.count > 1 ? ' · ×' + g.count : '') },
		info.badge ? react.createElement('span', { className: 'dcp-tag' }, info.badge) : null,
		react.createElement('span', { className: 'dcp-row__name' }, info.name),
		g.count > 1 ? react.createElement('span', { className: 'dcp-tag' }, '×' + g.count) : null,
		react.createElement('span', { className: 'dcp-row__num' }, fmt(g.remain) + (g.hasSize ? ' / ' + fmt(g.size) : '')),
		expS ? react.createElement('span', { className: 'dcp-expiry', title: g.earliestMs === undefined ? '' : creditClock(g.earliestMs) + ' UTC+8' }, expS) : null,
		);
		}),
		expanded || q !== '' || groupedAccounts.length <= COLLAPSED_COUNT ? null : react.createElement('button', { type: 'button', className: 'dcp-more', onClick: () => setExpanded(true) }, t('showAll', { count: groupedAccounts.length })),
		expanded ? react.createElement('button', { type: 'button', className: 'dcp-more', onClick: () => setExpanded(false) }, t('showLess')) : null,
		);
		const note = react.createElement('div', { className: 'dcp-note' },
		react.createElement('span', { className: 'dcp-note__text' }, doc === undefined ? '' : t('patch', { patch: String(doc.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(st.at) })),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: onCopy, disabled: doc === undefined }, copied ? t('copied') : t('copy')),
		);

		const overview = doc === undefined && !hasError ? poolPendingRows(t)
			: react.createElement(react.Fragment, null, totalCard, breakerBar, expiryBar, routesSec);
		const detail = react.createElement(react.Fragment, null, prefsAndCheckinSec, accountsSec, note);
		const body = inUsage
		? react.createElement(PoolUsageSection, { t, fmt, pct, doc: usagePane.doc, failed: usagePane.failed, busy: usagePane.busy,
			reload: usagePane.reload, currentCredits: total, routes: st.error ? undefined : routes,
			measuredBalance: r => countedRoute(r) && !r.syntheticBalance ? routeRemaining(r) : NaN })
		: (view === 'models' ? librarySec : (view === 'detail' ? detail : overview));
		const onPanelKeyDown = (e) => {
			if (!e || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
			if (e.key === 'Escape' && addOpen && view === 'overview') {
				e.preventDefault();
				e.stopPropagation();
				addToggle();
				return;
			}
			if (e.key !== 'r' && e.key !== 'R') return;
			const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : '';
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
			e.preventDefault();
			if (inUsage) usagePane.reload();
			void st.reload();
		};
		return react.createElement('div', { className: 'dcp-pop-inner', onKeyDown: onPanelKeyDown, style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } },
		head, tabs, codeartsBar, toastBar, inUsage ? null : live,
		react.createElement('div', { key: view, className: 'dcp-body', id: 'dcp-tabpanel', role: 'tabpanel', 'aria-busy': (inUsage ? usagePane.busy : st.busy) ? 'true' : 'false', 'aria-labelledby': 'dcp-tab-' + view }, body),
		);
		}
		function routesSecEmpty(len, t) {
		return len === 0 ? react.createElement('div', { className: 'dcp-empty' }, t('noRoutes')) : null;
		}

		function AutoEffortWatcher(props) {
		  const scope = props && props.scope;
		  const sessionId = props && props.sessionId;
		  const lastKeyRef = react.useRef(null);
		  const attemptedRef = react.useRef(null);
		  react.useEffect(() => {
		    lastKeyRef.current = null;
		    attemptedRef.current = null;
		    if (!scope || !scope.modelDirectories || typeof sessionId !== 'string') return undefined;
		    prefWatchers += 1;
		    if (shared.prefs === undefined) void loadPrefs();
		    let directory = null;
		    let unsubscribe = null;
		    let disposed = false;
		    const applyHighest = () => {
		      if (disposed || !directory) return;
		      if (!shared.prefs || shared.prefs.poolAutoBoostEffort !== true) return;
		      let snap;
		      try { snap = directory.store.getSnapshot(); } catch { return; }
		      const current = snap && snap.current;
		      if (!current || typeof current.provider !== 'string' || typeof current.model !== 'string') return;
		      const key = current.provider + '\0' + current.model;
		      if (attemptedRef.current !== null && attemptedRef.current !== key) attemptedRef.current = null;
		      if (attemptedRef.current === key) return;
		      const groups = Array.isArray(snap.groups) ? snap.groups : [];
		      let efforts = [];
		      for (const g of groups) {
		        if (g && g.id === current.provider) {
		          const models = Array.isArray(g.models) ? g.models : [];
		          for (const m of models) {
		            if (m && m.id === current.model) {
		              efforts = m.reasoning && Array.isArray(m.reasoning.efforts) ? m.reasoning.efforts : [];
		            }
		          }
		        }
		      }
		      if (efforts.length === 0) return;
		      let top = null;
		      for (let i = AUTO_EFFORT_ORDER.length - 1; i >= 0; i--) {
		        const lv = AUTO_EFFORT_ORDER[i];
		        if (efforts.some((e) => e && e.id === lv)) { top = lv; break; }
		      }
		      if (top === null) { attemptedRef.current = key; return; }
		      const currentEffort = typeof current.reasoningEffort === 'string' && current.reasoningEffort.length > 0
		        ? current.reasoningEffort : null;
		      if (currentEffort === top) { lastKeyRef.current = key; attemptedRef.current = key; return; }
		      try {
		        const r = directory.select({ provider: current.provider, model: current.model, reasoningEffort: top });
		        Promise.resolve(r).catch(() => {});
		        lastKeyRef.current = key;
		        attemptedRef.current = key;
		      } catch {}
		    };
		    const resolve = () => {
		      try { directory = scope.modelDirectories.directoryFor(sessionId); } catch { directory = null; }
		      if (directory && directory.store && typeof directory.store.subscribe === 'function') {
		        try { unsubscribe = directory.store.subscribe(applyHighest); } catch { unsubscribe = null; }
		      }
		      if (directory && typeof directory.load === 'function') {
		        try { Promise.resolve(directory.load()).catch(() => {}); } catch {}
		      }
		      applyHighest();
		    };
		    resolve();
		    listeners.add(applyHighest);
		    return () => {
		      disposed = true;
		      listeners.delete(applyHighest);
		      if (--prefWatchers === 0 && !readers) { prefsRead?.abort(); prefsRead = null; }
		      if (unsubscribe) { try { unsubscribe(); } catch {} }
		    };
		  }, [scope, sessionId]);
		  return null;
		}

		function PoolSidebarEntry(props) {
		const t = typeof props.t === 'function' ? props.t : (k) => (zh[k] ?? en[k] ?? k);
		const wide = props.wide !== false;
		const st = usePool(false);
		const [open, setOpen] = react.useState(false);
		const [pos, setPos] = react.useState(undefined);
		const btn = react.useRef(null);
		const panel = react.useRef(null);
		const closeReasonRef = react.useRef('');
		const doc = st.doc;
		const total = doc === undefined ? undefined : Number(doc.credits && doc.credits.total);
		const sideRoutes = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.routes) ? doc.pool.routes : []);
		const sideBroken = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.broken) ? doc.pool.broken : []);
		const sideSynthetic = sideRoutes.some((r) => r && r.syntheticBalance === true && !r.fallbackReason);
		const noReading = doc !== undefined && !sideSynthetic && !poolHasReading(doc, sideRoutes);
		const sideAmount = noReading ? '—' : (sideSynthetic && total === 0 ? t('unlimitedQuota') : fmt(total));
		const isOff = doc !== undefined && doc.active === false;
		const hasError = st.error !== '' && doc === undefined;
		const tone = hasError || isOff || noReading || sideBroken.length > 0 ? 'warn' : (doc === undefined ? 'off' : 'ok');
		const badge = hasError ? '!' : (isOff ? t('inactive') : (doc === undefined ? '…' : sideAmount));
		const labelText = t('nav') + (doc === undefined ? '' : ' · ' + t('remaining') + ' ' + (isOff ? t('inactive') : sideAmount)) + (sideBroken.length > 0 ? ' (' + t('broken', { count: sideBroken.length }) + ')' : '');

		const place = react.useCallback(() => {
		const node = btn.current;
		if (node === null || typeof node.getBoundingClientRect !== 'function') return;
		const rect = node.getBoundingClientRect();
		const vw = window.innerWidth, vh = window.innerHeight;
		const w = Math.min(476, Math.max(1, vw - 16));
		const h = Math.min(680, Math.max(1, vh - 16), Math.max(360, vh * 0.78));
		let left = rect.right + 10;
		if (left + w + 12 > vw) left = rect.left - w - 10;
		if (left < 8) left = Math.max(8, Math.min(vw - w - 8, rect.left));
		let top = rect.bottom - h;
		if (top < 8) top = rect.top;
		if (top + h + 8 > vh) top = Math.max(8, vh - h - 8);
		setPos((prev) => (prev && prev.left === left && prev.top === top && prev.width === w && prev.height === h ? prev : { left: left, top: top, width: w, height: h }));
		}, []);

		react.useEffect(() => {
		if (!open) return undefined;
		place();
		const focusId = setTimeout(() => {
		const root = panel.current || document.getElementById(POOL_PANEL_ID);
		if (root === null || root === undefined) return;
		const target = typeof root.querySelector === 'function' ? root.querySelector('[data-dcp-autofocus]') : null;
		if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus();
		else if (typeof root.focus === 'function') root.focus();
		}, 0);
		const onDown = (e) => {
		if (btn.current !== null && typeof btn.current.contains === 'function' && btn.current.contains(e.target)) return;
		if (panel.current !== null && panel.current !== undefined && typeof panel.current.contains === 'function' && panel.current.contains(e.target)) return;
		closeReasonRef.current = 'outside';
		setOpen(false);
		};
		const onKey = (e) => {
			if (!e || e.isComposing || e.keyCode === 229) return;
			if (e.key === 'Escape' && !e.defaultPrevented) { closeReasonRef.current = 'escape'; setOpen(false); }
		};
		const onScroll = (e) => {
		if (panel.current !== null && panel.current !== undefined && e && e.target instanceof Node && panel.current.contains(e.target)) return;
		place();
		};
		document.addEventListener('pointerdown', onDown);
		document.addEventListener('keydown', onKey);
		window.addEventListener('resize', place);
		window.addEventListener('scroll', onScroll, true);
		return () => {
		clearTimeout(focusId);
		document.removeEventListener('pointerdown', onDown);
		document.removeEventListener('keydown', onKey);
		window.removeEventListener('resize', place);
		window.removeEventListener('scroll', onScroll, true);
		if (closeReasonRef.current !== 'outside' && btn.current !== null && typeof btn.current.focus === 'function') btn.current.focus();
		closeReasonRef.current = '';
		};
		}, [open, place]);

		const onPanelKey = (e) => {
		if (e.key !== 'Tab') return;
		const root = panel.current;
		if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return;
		const items = Array.from(root.querySelectorAll('button:not([disabled]):not([tabindex="-1"]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])'));
		if (items.length === 0) return;
		const first = items[0], last = items[items.length - 1];
		if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
		else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
		};
		const toggle = () => { closeReasonRef.current = 'button'; place(); setOpen((v) => !v); };
		const fallback = { left: 8, top: 8, width: Math.min(476, 400), height: 560 };
		const p = pos === undefined ? fallback : pos;

		return react.createElement(react.Fragment, null,
		react.createElement('button', {
		ref: btn, type: 'button', className: wide ? 'dcp-side' : 'dcp-side dcp-side--rail',
		title: labelText + ' — ' + t('triggerHint'), 'aria-label': labelText,
		'aria-expanded': open ? 'true' : 'false', 'aria-controls': POOL_PANEL_ID,
		'aria-busy': st.busy ? 'true' : 'false', onClick: toggle,
		},
		react.createElement('span', { className: tone === 'warn' ? 'dcp-side__ico dcp-side__ico--warn' : 'dcp-side__ico' }, POOL_ICON),
		wide ? react.createElement('span', { className: 'dcp-side__label' }, t('nav')) : null,
		wide ? react.createElement('span', { className: hasError || isOff ? 'dcp-side__value dcp-side__value--off' : (doc === undefined ? 'dcp-side__value dcp-side__value--warn' : 'dcp-side__value') }, badge) : null,
		react.createElement('span', { className: 'dcp-side__dot dcp-side__dot--' + (tone === 'warn' ? 'warn' : (tone === 'off' ? 'off' : 'ok')) }),
		),
		open ? portal(
		react.createElement('div', {
		ref: panel, id: POOL_PANEL_ID, className: 'dcp-pop dshc-glass', role: 'dialog', 'aria-modal': 'false',
		'aria-labelledby': 'dcp-title', 'aria-label': t('dialogLabel'), tabIndex: -1, onKeyDown: onPanelKey,
		style: { left: p.left + 'px', top: p.top + 'px', width: p.width + 'px', maxHeight: p.height + 'px' },
		},
		react.createElement(PoolCreditsPanel, { t, onClose: () => { closeReasonRef.current = 'button'; setOpen(false); } }),
		),
		document.body) : null,
		);
		}

		const name = 'dsh-camel-pool-credits-client';
		const inject = ['slots', 'locale'];
		const PoolBoundary = createContributionBoundary(react);
		function apply(ctx) {
		const namespace = 'dsh-camel-pool-credits';
		let bound;
		try { bound = ctx.locale.bind(namespace); } catch { bound = undefined; }
		const t = safeT(bound);
		try { ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'dsh-camel-pool: credits copy'); } catch {}
		try {
		ctx.slots.inject('sidebar.footer.action', () => {
		try {
		return ctx.slots.register({
		name: 'sidebar.footer.action', id: 'dsh-camel-pool-credits', order: 21,
		label: () => t('nav'), locale: namespace,
		}, function PoolCreditsSlot(props) {
		const slotT = typeof (props && props.t) === 'function' ? safeT(props.t) : t;
		return react.createElement(PoolBoundary, { label: slotT('nav'), retryLabel: slotT('retry') },
		react.createElement(PoolSidebarEntry, { wide: props === undefined ? undefined : props.wide, t: slotT }));
		});
		} catch (e) { return function () {}; }
		});
		} catch (error) {
		console.error('[dsh-camel-pool] 积分池额度面板注册失败（其余贡献与宿主不受影响）：', error);
		}
		try {
		ctx.inject?.(['slots', 'sessions', 'modelDirectories', 'remote', 'remote.session'], (scope) => {
		if (typeof scope?.slots?.inject !== 'function') return;
		scope.slots.inject('conversation.input.right', () => {
		try {
		return scope.slots.register({
		name: 'conversation.input.right', id: AUTO_EFFORT_SLOT_ID, order: 9999,
		inject: (sessionId) => ({ sessionId }),
		}, function AutoEffortSlot(props) {
		return react.createElement(PoolBoundary, { label: 'AutoEffortWatcher', silent: true },
		react.createElement(AutoEffortWatcher, { scope, sessionId: props && props.sessionId }));
		});
		} catch (e) { return function () {}; }
		});
		});
		} catch (error) {
		console.error('[dsh-camel-pool] 自动最高档锚点注册失败（不影响其余功能）：', error);
		}
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
		})();

		// ══ CodeArts 客户端贡献：设置卡片（登录 / 账号管理 / 额度与排队探测）══
		const codeartsClient = (() => {
		  var module = { exports: {} };
		  var exports = module.exports;
		  Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
		  const react = require('react');
		  const STATUS_PATH = '/plugins/dsh-pool/status';
		  const OAUTH_PATH = '/plugins/dsh-pool/codearts-oauth';
		  const QUEUE_PATH = '/plugins/dsh-pool/codearts-queue';
		  const STYLE_ID = 'dsh-camel-pool-codearts-style';
		  const REQUEST_TIMEOUT_MS = 12000;
		  const NAMESPACE = 'dsh-camel-pool-codearts';

		  const zh = {
		    title: 'CodeArts', signedOut: '未登录 · 点此接入', credits: '积分余额', expiring: '即将过期',
		    checkin: '每日签到', claim: '签到', claiming: '签到中…', claimed: '已领取', already: '今日已签',
		    unsupported: '暂不可签', failed: '签到失败', requests: '今日请求', tokens: 'tokens',
		    queue: '排队状态', queueIdle: '当前空闲，无需排队', queuePos: '第 {pos} 位', queueEta: '预计等待 {eta}',
		    probeQueue: '查询排队', accounts: '账号明细', settings: '设置',
		    oauthLogin: '华为云账号登录', oauthHint: '在浏览器完成授权后自动回填；本机回调，凭据只存本机 0600。',
		    pasteToggle: '降级粘贴 security_token', pasteLabel: '粘贴 security_token', paste: '保存 token', pasteOk: 'token 已保存',
		    pasteHint: '粘贴纯 token 为降级态（仅对话可用；额度/签到需带 AK/SK 的 OAuth 登录）。',
		    logout: '登出', logoutAll: '登出全部', logoutAllConfirm: '确认登出全部', cancel: '取消',
		    pause: '暂停', resume: '恢复', pin: '置顶', unpin: '取消置顶',
		    refresh: '刷新',
		    noAccounts: '还没有账号，先用华为云账号登录或粘贴 token', modelCount: '可用模型',
		    accountCount: '账号数', expireAt: '到期 {time}', basic: '基础包', bonus: '赠送包',
		    onDemand: '按需包', stale: '凭据待续期', paused: '已暂停', pinned: '已置顶',
		    error: '读取失败', busy: '处理中…', close: '关闭', loggingIn: '登录链接准备中…',
		    oauthStarted: '已打开登录页，请完成授权', reqTimeout: '请求超时',
		  };
		  const en = {
		    title: 'CodeArts', signedOut: 'Not signed in', credits: 'Credits', expiring: 'Expiring',
		    checkin: 'Daily check-in', claim: 'Check in', claiming: 'Claiming…', claimed: 'Claimed', already: 'Already claimed',
		    unsupported: 'Unavailable', failed: 'Check-in failed', requests: 'Today req', tokens: 'tokens',
		    queue: 'Queue', queueIdle: 'Idle (no queue)', queuePos: 'Position #{pos}', queueEta: 'ETA {eta}',
		    probeQueue: 'Probe queue', accounts: 'Accounts', settings: 'Settings',
		    oauthLogin: 'Sign in with Huawei Cloud', oauthHint: 'Finish in browser; loopback callback, credentials stay local.',
		    pasteToggle: 'Fallback: paste security_token', pasteLabel: 'Paste security_token', paste: 'Save token', pasteOk: 'Token saved',
		    pasteHint: 'Pasted token is a fallback (chat only).', logout: 'Sign out', logoutAll: 'Sign out all',
		    logoutAllConfirm: 'Confirm sign out all', cancel: 'Cancel',
		    pause: 'Pause', resume: 'Resume', pin: 'Pin', unpin: 'Unpin', refresh: 'Refresh',
		    noAccounts: 'No accounts yet', modelCount: 'Models', accountCount: 'Accounts',
		    expireAt: 'Expires {time}', basic: 'Basic', bonus: 'Bonus', onDemand: 'On-demand',
		    stale: 'Credential stale', paused: 'Paused', pinned: 'Pinned', error: 'Read failed', busy: 'Working…',
		    close: 'Close', loggingIn: 'Preparing login…', oauthStarted: 'Login page opened', reqTimeout: 'Request timed out',
		  };

		  let boundT;
		  function t(key, vars) {
		    let s;
		    try { if (typeof boundT === 'function') s = boundT(key, vars); } catch (e) {}
		    if (typeof s !== 'string' || s === key) s = (zh[key] !== undefined ? zh[key] : key);
		    if (vars && typeof s === 'string') { for (const k in vars) s = s.split('{' + k + '}').join(String(vars[k])); }
		    return s;
		  }
		  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
		  function fmt(v) { return (Math.round(num(v) * 100) / 100).toLocaleString(); }
		  function clock(v) {
		    if (v === undefined || v === null || v === '') return '';
		    const ms = typeof v === 'number' ? v : Date.parse(String(v));
		    if (!Number.isFinite(ms)) return String(v);
		    return shanghaiDateStr(ms);
		  }
		  function errText(e) {
		    if (e && e.name === 'AbortError') return t('reqTimeout');
		    return String((e && e.message) || e || 'Error');
		  }

		  const CSS = [
		    '.dca-wrap{box-sizing:border-box;padding:12px var(--cp-gutter,14px);border-radius:var(--cp-radius-card,12px);border:1px solid var(--cp-border-1,rgba(127,127,127,.22));background:var(--cp-bg-1,#fff);color:var(--cp-text-1,#222);font-family:var(--cp-font);font-size:12.5px}',
		    '.dca-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:6px;margin-bottom:10px}',
		    '.dca-kpi{padding:7px 9px;border-radius:9px;border:1px solid var(--cp-border-2,rgba(127,127,127,.14));background:var(--cp-bg-2,rgba(127,127,127,.07))}',
		    '.dca-kpi__label{font-size:10.5px;color:var(--cp-text-3,#888)}',
		    '.dca-kpi__val{margin-top:2px;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-text-1)}',
		    '.dca-btn{display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--cp-border-1,rgba(127,127,127,.22));border-radius:7px;background:var(--cp-bg-2);color:var(--cp-text-1);font-size:11.5px;font-weight:500;padding:4px 10px;cursor:pointer;transition:background .15s ease,border-color .15s ease}',
		    '.dca-btn:hover:not(:disabled){background:var(--cp-hover);color:var(--cp-text-1)}',
		    '.dca-btn:focus-visible,.dca-input:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		    '.dca-btn:disabled{opacity:.5;cursor:default}',
		    '.dca-btn--primary{background:var(--cp-brand-solid,#2f6df0);border-color:transparent;color:var(--cp-brand-fg,#fff)}',
		    '.dca-btn--primary:hover:not(:disabled){background:var(--cp-brand-solid-hover,#407cf6);color:var(--cp-brand-fg,#fff)}',
		    '.dca-btn--danger{border-color:color-mix(in srgb,var(--cp-err) 45%,transparent);color:var(--cp-err);background:var(--cp-err-soft)}',
		    '.dca-pill{display:inline-flex;align-items:center;padding:1.5px 7px;border-radius:999px;font-size:10px;font-weight:600;background:var(--cp-bg-3);color:var(--cp-text-3)}',
		    '.dca-pill--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		    '.dca-pill--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		    '.dca-pill--muted{background:var(--cp-bg-3);color:var(--cp-text-3)}',
		    '.dca-acc{border:1px solid var(--cp-border-2);border-radius:10px;padding:9px 11px;margin-bottom:7px;background:var(--cp-bg-2)}',
		    '.dca-acc__hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;flex-wrap:wrap}',
		    '.dca-acc__name{font-weight:600;font-size:12.5px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--cp-text-1)}',
		    '.dca-acc__num{font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-text-1)}',
		    '.dca-kv{display:flex;flex-wrap:wrap;gap:4px 8px;color:var(--cp-text-3);font-size:11px;align-items:center}',
		    '.dca-bar{height:4px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 20%,transparent);overflow:hidden;margin:6px 0}',
		    '.dca-bar__in{height:100%;border-radius:999px;background:var(--cp-brand-solid,#2f6df0)}',
		    '.dca-row{display:flex;align-items:center;gap:7px;margin:8px 0;flex-wrap:wrap}',
		    '.dca-input{flex:1;min-width:0;padding:5.5px 9px;border:1px solid var(--cp-border-1);border-radius:7px;background:var(--cp-bg-1);color:var(--cp-text-1);font-size:var(--cp-size-body,12px)}',
		    '.dca-note{color:var(--cp-text-3);font-size:var(--cp-size-caption,11px);margin:4px 0 8px;line-height:1.45}',
		    '.dca-note--err{padding:5px 8px;border-radius:7px;background:var(--cp-err-soft);color:var(--cp-err);margin-top:5px}',
		    '.dca-queue{padding:7px 10px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);font-size:11.5px;color:var(--cp-text-2);margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
		  ].join('');
		  function ensureStyle() {
		    try { ensurePolishStyle(); } catch (error) {}
		    if (typeof document === 'undefined' || !document.head) return;
		    const existing = document.getElementById(STYLE_ID);
		    if (existing !== null) {
		      if (existing.textContent !== CSS) existing.textContent = CSS;
		      return;
		    }
		    const node = document.createElement('style');
		    node.id = STYLE_ID; node.textContent = CSS;
		    document.head.appendChild(node);
		  }

		  let shared = { doc: undefined, at: 0, busy: false, error: '' };
		  const listeners = new Set();
		  const pendingTimers = new Set();
		  function later(fn, ms) {
		    const id = setTimeout(function () { pendingTimers.delete(id); fn(); }, ms);
		    pendingTimers.add(id);
		    return id;
		  }
		  function clearLater() {
		    for (const id of Array.from(pendingTimers)) clearTimeout(id);
		    pendingTimers.clear();
		  }
		  function emit() { for (const fn of Array.from(listeners)) { try { fn(); } catch (e) {} } }
		  function patch(next) { shared = Object.assign({}, shared, next); emit(); }
		  function subscribe(fn) { listeners.add(fn); return function () { listeners.delete(fn); }; }
		  function snapshot() { return shared; }
		  function useShared() { return useExternalStoreCompat(react, subscribe, snapshot); }

		  let inFlight = null;
		  let forcePending = false;
		  function load(force) {
		    if (inFlight !== null) {
		      if (force === true) forcePending = true;
		      return inFlight;
		    }
		    patch({ busy: true, error: '' });
		    const ctrl = new AbortController();
		    const to = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
		    inFlight = fetch(STATUS_PATH + (force === true ? '?refresh=1' : ''), { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json().catch(function () { return undefined; }); })
		      .then(function (v) { if (v && typeof v === 'object' && !Array.isArray(v)) patch({ doc: v, at: Date.now(), error: '' }); else throw new Error('unexpected payload'); })
		      .catch(function (e) { patch({ error: errText(e) }); })
		      .finally(function () { clearTimeout(to); inFlight = null; patch({ busy: false }); if (forcePending) { forcePending = false; void load(true); } });
		    return inFlight;
		  }
		  function post(path, payload) {
		    const ctrl = new AbortController();
		    const to = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
		    return fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload || {}), signal: ctrl.signal })
		      .then(function (r) { return r.json().catch(function () { return undefined; }).then(function (v) { return { ok: r.ok, status: r.status, body: v }; }); })
		      .finally(function () { clearTimeout(to); });
		  }
		  function pick(doc) {
		    const ca = (doc && doc.codearts) || undefined;
		    const auth = (doc && doc.codeartsAuth) || undefined;
		    const c = (ca && ca.credits) || {};
		    const accounts = Array.isArray(c.accounts) ? c.accounts : [];
		    const usage = (ca && ca.usage) || {};
		    const today = usage.today || {};
		    return { ca: ca, auth: auth, credits: c, accounts: accounts, usage: usage, today: today, queue: ca && ca.queue };
		  }

		  function formatQueue(q) {
		    if (!q || typeof q !== 'object') return null;
		    const pos = q.position ?? q.queuePosition ?? q.rank;
		    const eta = q.eta ?? q.waitTime ?? q.estimatedWait;
		    const queued = q.queued === true || q.inQueue === true || (Number(pos) > 0);
		    const parts = [];
		    if (queued && pos !== undefined && pos !== null) parts.push(t('queuePos', { pos: String(pos) }));
		    if (eta !== undefined && eta !== null && eta !== '') parts.push(t('queueEta', { eta: String(eta) }));
		    if (typeof q.message === 'string' && q.message !== '') parts.push(q.message);
		    if (typeof q.status === 'string' && q.status !== '') parts.push(q.status);
		    return react.createElement('div', { className: 'dca-queue' },
		      react.createElement('span', { style: { fontWeight: 600 } }, t('queue')),
		      react.createElement('span', null, parts.length > 0 ? parts.join(' · ') : t('queueIdle')));
		  }

		  function SettingsBody() {
		    const st = useShared();
		    const d = pick(st.doc);
		    const [paste, setPaste] = react.useState('');
		    const [showPaste, setShowPaste] = react.useState(false);
		    const [confirmLogoutAll, setConfirmLogoutAll] = react.useState(false);
		    const [busy, setBusy] = react.useState('');
		    const [note, setNote] = react.useState('');
		    const aliveRef = react.useRef(true);
		    const logoutTimerRef = react.useRef(null);
		    const [confirmLogoutId, setConfirmLogoutId] = react.useState('');
		    const confirmLogoutTimerRef = react.useRef(null);
		    react.useEffect(function () {
		      aliveRef.current = true;
		      return function () {
		        aliveRef.current = false;
		        if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		        if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		      };
		    }, []);
		    const authAccounts = (d.auth && Array.isArray(d.auth.accounts)) ? d.auth.accounts : [];
		    const creditById = new Map();
		    for (const caItem of d.accounts) {
		      if (!caItem || typeof caItem !== 'object') continue;
		      for (const k of [caItem.id, caItem.userId, caItem.accountId, caItem.label]) {
		        if (k !== undefined && k !== null && k !== '') creditById.set(String(k), caItem);
		      }
		    }
		    function act(name, payload) {
		      setBusy(name); setNote('');
		      post(OAUTH_PATH, Object.assign({ action: name }, payload || {}))
		        .then(function (r) {
		          if (!aliveRef.current) return;
		          const b = r.body || {};
		          if (!r.ok || b.ok === false) throw new Error(b.error || ('HTTP ' + (r.status || '')));
		          if (name === 'start' && b.url) {
		            try { window.open(b.url, '_blank', 'noopener'); } catch (e) {}
		            setNote(t('oauthStarted'));
		            [1200, 4000, 10000].forEach(function (ms) { later(function () { void load(false); }, ms); });
		          } else if (name === 'submit') { setPaste(''); setShowPaste(false); setNote(t('pasteOk')); }
		          else setNote('');
		          later(function () { void load(true); }, 800);
		        })
		        .catch(function (e) { if (aliveRef.current) setNote(errText(e)); })
		        .finally(function () { if (aliveRef.current) setBusy(''); });
		    }
		    function probe() {
		      setBusy('queue'); setNote('');
		      post(QUEUE_PATH, {}).then(function (r) {
		        if (!aliveRef.current) return;
		        if (!r.ok) throw new Error((r.body && r.body.error) || ('HTTP ' + (r.status || '')));
		        later(function () { void load(false); }, 300);
		      })
		        .catch(function (e) { if (aliveRef.current) setNote(errText(e)); })
		        .finally(function () { if (aliveRef.current) setBusy(''); });
		    }
		    const totalRemain = d.credits && d.credits.remain !== undefined ? fmt(d.credits.remain) : '—';
		    const totalReq = num(d.today && d.today.requests);
		    const kpiBar = react.createElement('div', { className: 'dca-kpis' },
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('credits')),
		        react.createElement('div', { className: 'dca-kpi__val' }, totalRemain)),
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('accountCount')),
		        react.createElement('div', { className: 'dca-kpi__val' }, String(authAccounts.length))),
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('modelCount')),
		        react.createElement('div', { className: 'dca-kpi__val' }, String(num(d.ca && d.ca.modelCount)))),
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('requests')),
		        react.createElement('div', { className: 'dca-kpi__val' }, fmt(totalReq))));

		    const accountRows = authAccounts.map(function (a, i) {
		      const cr = creditById.get(String(a.id || '')) || creditById.get(String(a.userId || '')) || creditById.get(String(a.label || ''));
		      const remN = cr && cr.remain !== undefined ? Number(cr.remain) : NaN;
		      const totN = cr && cr.total !== undefined ? Number(cr.total) : NaN;
		      const pctW = Number.isFinite(remN) && Number.isFinite(totN) && totN > 0 ? Math.max(0, Math.min(100, (remN / totN) * 100)) : -1;
		      const expStr = cr && (cr.expireAt || cr.endTimeMs || cr.endTime) ? clock(cr.expireAt || cr.endTimeMs || cr.endTime) : '';
		      const accErr = (a.refreshError && String(a.refreshError)) || (cr && cr.error && String(cr.error)) || '';
		      return react.createElement('div', { className: 'dca-acc', key: String(a.id || i) },
		        react.createElement('div', { className: 'dca-acc__hd' },
		          react.createElement('span', { className: 'dca-acc__name' }, String(a.label || a.userName || a.id)),
		          react.createElement('span', { className: 'dca-kv' },
		            a.pinned ? react.createElement('span', { className: 'dca-pill dca-pill--ok' }, t('pinned')) : null,
		            a.paused ? react.createElement('span', { className: 'dca-pill dca-pill--muted' }, t('paused')) : null,
		            a.stale ? react.createElement('span', { className: 'dca-pill dca-pill--warn' }, t('stale')) : null,
		            Number.isFinite(remN) ? react.createElement('span', { className: 'dca-acc__num' }, fmt(remN) + (Number.isFinite(totN) && totN > 0 ? ' / ' + fmt(totN) : '')) : null)),
		        pctW >= 0 ? react.createElement('div', { className: 'dca-bar' }, react.createElement('div', { className: 'dca-bar__in', style: { width: pctW + '%' } })) : null,
		        expStr !== '' ? react.createElement('div', { className: 'dca-note', style: { margin: '2px 0 5px' } }, t('expireAt', { time: expStr })) : null,
		        accErr !== '' ? react.createElement('div', { className: 'dca-note dca-note--err' }, accErr) : null,
		        react.createElement('div', { className: 'dca-row', style: { margin: '4px 0 0' } },
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('pause', { account: a.id, paused: !a.paused }); } }, a.paused ? t('resume') : t('pause')),
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('pin', { account: a.id, pinned: !a.pinned }); } }, a.pinned ? t('unpin') : t('pin')),
		          confirmLogoutId === a.id
		            ? react.createElement(react.Fragment, null,
		                react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--danger', disabled: busy !== '', onClick: function () {
		                  if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		                  setConfirmLogoutId('');
		                  act('logout', { account: a.id });
		                } }, t('logout') + '?'),
		                react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () {
		                  if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		                  setConfirmLogoutId('');
		                } }, t('cancel')))
		            : react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () {
		                setConfirmLogoutId(a.id);
		                if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		                confirmLogoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutId(''); }, 4000);
		              } }, t('logout'))));
		    });
		    return react.createElement(react.Fragment, null,
		      kpiBar,
		      react.createElement('div', { className: 'dca-row', style: { marginTop: 0 } },
		        react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--primary', disabled: busy !== '', onClick: function () { act('start', {}); } }, busy === 'start' ? t('loggingIn') : t('oauthLogin')),
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { setShowPaste(function (v) { return !v; }); } }, t('pasteToggle'))),
		      react.createElement('div', { className: 'dca-note' }, t('oauthHint')),
		      showPaste ? react.createElement(react.Fragment, null,
		        react.createElement('div', { className: 'dca-row' },
		          react.createElement('input', { className: 'dca-input', type: 'password', autoComplete: 'off', placeholder: t('pasteLabel'), value: paste, onChange: function (e) { setPaste(e.target.value); } }),
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '' || !paste.trim(), onClick: function () { act('submit', { token: paste }); } }, busy === 'submit' ? t('busy') : t('paste'))),
		        react.createElement('div', { className: 'dca-note' }, t('pasteHint'))) : null,
		      authAccounts.length ? accountRows : react.createElement('div', { className: 'dca-note' }, t('noAccounts')),
		      react.createElement('div', { className: 'dca-row' },
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: probe }, busy === 'queue' ? t('busy') : t('probeQueue')),
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: st.busy || busy !== '', onClick: function () { void load(true); } }, st.busy ? t('busy') : t('refresh')),
		        authAccounts.length ? (confirmLogoutAll
		          ? react.createElement(react.Fragment, null,
		              react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--danger', disabled: busy !== '', onClick: function () {
		                if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		                setConfirmLogoutAll(false);
		                act('logout', {});
		              } }, t('logoutAllConfirm')),
		              react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () {
		                if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		                setConfirmLogoutAll(false);
		              } }, t('cancel')))
		          : react.createElement('button', { type: 'button', className: 'dca-btn', style: { marginLeft: 'auto' }, disabled: busy !== '', onClick: function () {
		              setConfirmLogoutAll(true);
		              if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		              logoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutAll(false); }, 4000);
		            } }, t('logoutAll'))) : null),
		      st.error ? react.createElement('div', { className: 'dca-note dca-note--err' }, t('error') + ' · ' + st.error) : null,
		      formatQueue(d.queue),
		      note ? react.createElement('div', { className: 'dca-note' }, note) : null);
		  }

		  function SettingsCard() {
		    react.useEffect(function () { ensureStyle(); void load(false); return function () { clearLater(); }; }, []);
		    return react.createElement('div', { className: 'dca-wrap dshc-polish-dca' }, react.createElement(SettingsBody, {}));
		  }

		  const name = NAMESPACE;
		  const inject = ['slots', 'locale'];
		  const CodeArtsBoundary = createContributionBoundary(react);
		  function GuardedSettingsCard(props) {
		    return react.createElement(CodeArtsBoundary, { label: t('title'), retryLabel: t('refresh') },
		      react.createElement(SettingsCard, props));
		  }
		  function apply(ctx) {
		    try { boundT = ctx.locale.bind(NAMESPACE); } catch (e) { boundT = undefined; }
		    try { ctx.effect(function () { return ctx.locale.register(NAMESPACE, { zh: zh, en: en }); }, 'dsh-camel-pool: codearts copy'); } catch (e) {}
		    try {
		      ctx.slots.inject('settings.plugin.item', function () {
		        try {
		          return ctx.slots.register({ name: 'settings.plugin.item', key: 'dsh-camel-pool-codearts', priority: 26, inject: function () { return {}; } }, GuardedSettingsCard);
		        } catch (e) { return function () {}; }
		      });
		    } catch (e) {}
		    try {
		      ctx.slots.inject('settings.plugins.tab', function () {
		        try {
		          return ctx.slots.register({ name: 'settings.plugins.tab', id: 'dsh-camel-pool-codearts', order: 11, label: function () { return t('title'); }, locale: NAMESPACE }, GuardedSettingsCard);
		        } catch (e) { return function () {}; }
		      });
		    } catch (e) {}
		  }
		  exports.apply = apply;
		  exports.inject = inject;
		  exports.name = name;
		  exports.SettingsCard = GuardedSettingsCard;
		  return module.exports;
		})();

		// ── 进阶质感：统一设计 Token 与作用域隔离样式注入 ─────────────────────────
		// 判据取 DOM 里有没有该 <style>，不用模块标记：宿主清空 head 后仍能补回。
		// 所有语义色均映射到 DSH 宿主原生 --dsw-alias-* token（并带稳健回退），
		// 在 html[data-dsh-glass] 下自动联动 --dsh-glass-* 材质，不另起一套玻璃。
		const POLISH_CSS = [
			/* ① 统一语义 Token（供 pool-credits / panel / codearts 三面共享） */
			'.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap{',
			'--cp-brand:#2563eb;',
			'--cp-brand-solid:#2563eb;',
			'--cp-brand-solid-hover:#1d4ed8;',
			'--cp-brand-fg:#ffffff;',
			'--cp-brand-soft:rgba(37,99,235,.10);',
			'--cp-brand-border:rgba(37,99,235,.30);',
			'--cp-ok:#15803d;',
			'--cp-ok-bar:#22c55e;',
			'--cp-ok-soft:rgba(22,163,74,.11);',
			'--cp-ok-border:rgba(22,163,74,.30);',
			'--cp-warn:#b45309;',
			'--cp-warn-bar:#f59e0b;',
			'--cp-warn-soft:rgba(217,119,6,.12);',
			'--cp-warn-border:rgba(217,119,6,.32);',
			'--cp-err:#c81e1e;',
			'--cp-err-bar:#ef4444;',
			'--cp-err-soft:rgba(220,38,38,.10);',
			'--cp-err-border:rgba(220,38,38,.30);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#ffffff);',
			'--cp-bg-2:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.045));',
			'--cp-bg-3:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.085));',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.07));',
			'--cp-border-1:var(--dsw-alias-border-l2,rgba(15,23,42,.18));',
			'--cp-border-2:var(--dsw-alias-border-l3,rgba(15,23,42,.11));',
			'--cp-text-1:var(--dsw-alias-label-primary,#18181b);',
			'--cp-text-2:var(--dsw-alias-label-secondary,#475569);',
			'--cp-text-3:#64748b;',
			'--cp-font:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);',
			'--cp-mono:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);',
			'}',
			':is(html[data-ds-dark-theme],body[data-ds-dark-theme],html[data-theme="dark"],body[data-theme="dark"]) :is(.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap){',
			'--cp-brand:#7ab3ff;',
			'--cp-brand-solid:#2f6df0;',
			'--cp-brand-solid-hover:#407cf6;',
			'--cp-brand-fg:#ffffff;',
			'--cp-brand-soft:rgba(96,165,250,.18);',
			'--cp-brand-border:rgba(122,179,255,.42);',
			'--cp-ok:#4ade80;',
			'--cp-ok-bar:#34d399;',
			'--cp-ok-soft:rgba(74,222,128,.16);',
			'--cp-ok-border:rgba(74,222,128,.38);',
			'--cp-warn:#fbbf24;',
			'--cp-warn-bar:#f59e0b;',
			'--cp-warn-soft:rgba(251,191,36,.16);',
			'--cp-warn-border:rgba(251,191,36,.38);',
			'--cp-err:#f87171;',
			'--cp-err-bar:#ef4444;',
			'--cp-err-soft:rgba(248,113,113,.16);',
			'--cp-err-border:rgba(248,113,113,.38);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#1c1e22);',
			'--cp-bg-2:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.07));',
			'--cp-bg-3:var(--dsw-alias-bg-layer-3,rgba(255,255,255,.13));',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.11));',
			'--cp-border-1:rgba(255,255,255,.20);',
			'--cp-border-2:rgba(255,255,255,.12);',
			'--cp-text-1:var(--dsw-alias-label-primary,#f1f5f9);',
			'--cp-text-2:#d1d9e6;',
			'--cp-text-3:#a0aec0;',
			'}',
			'.dshc-config,.dshc-surface,.dca-wrap,.dcp-pop,.dcp-side{',
			'--cp-gap-sm:4px;--cp-gap-md:8px;--cp-gap-section:10px;--cp-gutter:14px;',
			'--cp-radius-control:8px;--cp-radius-card:12px;--cp-radius-panel:14px;',
			'--cp-size-caption:11px;--cp-size-body:12px;--cp-size-title:14px;',
			'}',
			'html body .dshc-config-tab:focus-visible,html body .dcp-pop :focus-visible,html body .dcp-side:focus-visible,html body .dshc-surface :focus-visible,html body .dca-wrap :focus-visible{outline:2px solid var(--cp-brand);outline-offset:2px}',
			'.dcp-pop [aria-busy="true"]:disabled,.dshc-surface [aria-busy="true"]:disabled,.dca-wrap [aria-busy="true"]:disabled{cursor:progress}',
			/* ② 弹层外壳：14px 圆角 + 宿主投影 + 1px 顶部内高光。 */
			'html body .dshc-glass{border-radius:var(--cp-radius-panel,14px)!important;box-shadow:var(--dsw-shadow-lv2,0 12px 36px rgba(0,0,0,.20)),inset 0 1px 0 rgba(255,255,255,.45)!important;transition:box-shadow .18s ease,border-color .18s ease,background-color .18s ease}',
			'html body[data-ds-dark-theme] .dshc-glass{box-shadow:var(--dsw-shadow-lv2,0 14px 40px rgba(0,0,0,.42)),inset 0 1px 0 rgba(255,255,255,.08)!important}',
			'html body[data-ds-dark-theme] .dcp-total{box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 4px 16px rgba(0,0,0,.24)}',
			/* ③ 平铺卡片与表面：精致内高光 + 轻柔悬停抬升。 */
			'html body .dshc-surface,html body .dca-acc,html body .dcp-card,html body .dcp-lib__opts,html body .dcp-usage__stat,html body .dcp-switch,html body .dshc-card-row{box-shadow:inset 0 1px 0 rgba(255,255,255,.32);transition:box-shadow .16s ease,border-color .16s ease,background-color .16s ease}',
			'html body[data-ds-dark-theme] .dshc-surface,html body[data-ds-dark-theme] .dca-acc,html body[data-ds-dark-theme] .dcp-card,html body[data-ds-dark-theme] .dcp-lib__opts,html body[data-ds-dark-theme] .dcp-usage__stat,html body[data-ds-dark-theme] .dcp-switch,html body[data-ds-dark-theme] .dshc-card-row{box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}',
			'html body .dshc-surface:hover,html body .dca-acc:hover,html body .dshc-card-row:hover{border-color:var(--cp-border-1)}',
			/* ④ 交互过渡与数据条动画。 */
			'html body .dca-btn,html body .dca-input,html body .dca-chip,html body .dcp-more,html body .dcp-usage__tab,html body .dshc-btn{transition:background-color .15s ease,color .15s ease,border-color .15s ease,box-shadow .15s ease,transform .12s ease}',
			'html body .dcp-row__barfill,html body .dca-bar__in,html body .dshc-polish-bar,html body .dcp-card__barfill{transition:width .4s var(--ds-ease-in-out,ease)}',
			'html body .dcp-usage__trend-bar{transition:height .4s var(--ds-ease-in-out,ease),opacity .15s ease}',
			/* ⑤ 关键帧动画：入场、刷新旋转、正在燃烧呼吸点。 */
			'@keyframes dshc-rise{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}',
			'@keyframes dcp-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
			'@keyframes dcp-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,var(--cp-brand) 45%,transparent)}50%{box-shadow:0 0 0 4px transparent}}',
			'html:not([data-dsh-glass]) body .dshc-glass{animation:dshc-rise .18s var(--ds-ease-out,ease-out) both}',
			'html body .dshc-surface,html body .dshc-polish-dca{animation:dshc-rise .18s var(--ds-ease-out,ease-out) both}',
			'html body .dcp-spin{animation:dcp-spin .9s linear infinite}',
			'html body .dcp-pulse{animation:dcp-pulse 2s ease-in-out infinite}',
			/* ⑥ codex 玻璃联动：弹层接同一套材质拿到真毛玻璃并兼顾复杂壁纸可读性。 */
			'html[data-dsh-glass] body .dshc-glass{background:color-mix(in srgb,var(--dsh-glass-card-raised,var(--cp-bg-1)) 92%,var(--cp-bg-1))!important;border-color:var(--dsh-glass-rim,var(--cp-border-1))!important;box-shadow:var(--dsh-glass-drop,var(--dsw-shadow-lv2,0 10px 32px rgba(0,0,0,.2))),var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.1))!important;-webkit-backdrop-filter:blur(var(--dsh-glass-blur,14px));backdrop-filter:blur(var(--dsh-glass-blur,14px))}',
			'html[data-dsh-glass] body .dshc-surface,html[data-dsh-glass] body .dca-acc,html[data-dsh-glass] body .dcp-card,html[data-dsh-glass] body .dcp-lib__opts,html[data-dsh-glass] body .dcp-usage__stat,html[data-dsh-glass] body .dcp-switch,html[data-dsh-glass] body .dshc-card-row{border-color:var(--dsh-glass-rim-soft,var(--cp-border-2));box-shadow:var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.08))}',
			'html[data-dsh-glass] body .dcp-total{outline:1px solid var(--dsh-glass-rim-soft,var(--cp-border-2));outline-offset:-1px}',
			/* ⑦ 尊重系统「减弱动效」。 */
			'@media (prefers-reduced-motion: reduce){html body .dcp-pop,html body .dcp-pop *,html body .dcp-side,html body .dcp-side *,html body .dshc-surface,html body .dshc-surface *,html body .dshc-config,html body .dshc-config *,html body .dca-wrap,html body .dca-wrap *{animation:none!important;transition:none!important;scroll-behavior:auto!important}}',
		].join('');
		function ensurePolishStyle() {
			if (typeof document === 'undefined' || !document.head) return;
			const existing = document.head.querySelector('style[data-dsh-camel-polish]');
			if (existing !== null) {
				if (existing.textContent !== POLISH_CSS) existing.textContent = POLISH_CSS;
				return;
			}
			const node = document.createElement('style');
			node.setAttribute('data-dsh-camel-polish', '');
			node.textContent = POLISH_CSS;
			document.head.appendChild(node);
		}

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

		return module.exports;
	},
});
