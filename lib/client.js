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
								padding: '6px 8px 6px 12px',
								borderRadius: '8px',
								background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #d9534f) 10%, transparent)',
								color: 'var(--dsw-alias-label-primary, inherit)',
								fontSize: '12px',
								lineHeight: '18px',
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
								minHeight: '24px',
								padding: '2px 8px',
								borderRadius: '8px',
								border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
								background: 'transparent',
								color: 'inherit',
								font: 'inherit',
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
			// 零点整写成前一天的 24:00。「12-23 00:00 到期」其实今晚就作废，容易被当成明天还能用。
			const text = (ms + 8 * 3600000) % 86400000 === 0 ? shanghaiDateStr(ms - 1) + ' 24:00'
				: new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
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

		/**
		 * 断网和超时的报错来自 Node、浏览器和各渠道，原文多是英文。
		 * 这里只认「没有收到响应」的写法：返回 "timeout" / "offline"。
		 * 已经拿到 HTTP 状态码、登录失效或认不出的返回 ""，由调用处照原文显示。
		 */
		function netIssue(error) {
			const text = String(error?.message ?? error ?? "");
			if (/(?:http|status)[\s(:=]*[1-5]\d\d\b|unauthori[sz]ed|expired|invalid_(?:grant|token)/i.test(text)) return "";
			if (/(?<![a-z])timed?[\s-]?out\b|ETIMEDOUT/i.test(text)) return "timeout";
			if (/fetch failed|failed to fetch|networkerror|socket hang up|other side closed|getaddrinfo|\baborted\b|\bE(?:CONN(?:RESET|REFUSED|ABORTED)|NOTFOUND|AI_AGAIN|NETUNREACH|NETDOWN|HOSTUNREACH|PIPE)\b/i.test(text)) return "offline";
			return "";
		}
		/**
		 * 将 HTML 错误页（如网关 OpenResty 401/502 页面）浓缩为纯文本摘要；
		 * 普通非 HTML 错误原样返回。
		 */
		function cleanErrorText(error) {
			const text = String(error?.message ?? error ?? "");
			if (text === "" || !/<(?:!doctype|html|head|body|title|h1)\b/i.test(text)) return text;
			const htmlStart = text.search(/<(?:!doctype|html|head|body|title|h1)\b/i);
			const prefix = htmlStart > 0 ? text.slice(0, htmlStart).trimEnd() : "";
			const htmlPart = htmlStart > 0 ? text.slice(htmlStart) : text;
			const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlPart);
			const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(htmlPart);
			const picked = (titleMatch?.[1] ?? h1Match?.[1] ?? htmlPart.replace(/<[^>]+>/g, " "))
				.replace(/<[^>]+>/g, " ")
				.replace(/\s+/g, " ")
				.trim();
			return prefix ? (picked ? prefix + " " + picked : prefix) : picked;
		}
		/** 识别登录/鉴权失效错误，返回 "expired" 或 ""。 */
		function authIssue(error) {
			const text = cleanErrorText(error);
			if (/(?:http|status)[\s(:=]*401\b|\bsession_dead\b|\biam_stale\b|authorization required|token refresh failed|invalid_(?:grant|token)|not_signed_in|登录已失效|凭据已过期|重新登录/i.test(text)) return "expired";
			return "";
		}
		/** 设置页各处的报错文字：断网和超时说人话，HTML 错误页提炼纯文本，其余照原文。 */
		function plainError(error, fallback) {
			const issue = netIssue(error);
			if (issue === "") return cleanErrorText(error?.message ?? error ?? fallback ?? "");
			const english = /^(?!zh)/i.test(globalThis.navigator?.language ?? "zh");
			return issue === "timeout" ? (english ? "request timed out" : "请求超时") : (english ? "connection failed" : "连接失败");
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
			border: "1px solid var(--cp-border-2)",
			borderRadius: 12,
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
			padding: "12px 14px",
			background: "transparent",
			color: "var(--cp-text-1)",
			font: "inherit",
			textAlign: "left",
			cursor: "pointer"
		};
		const headTextStyle = {
			display: "flex",
			minWidth: 0,
			flexDirection: "column",
			gap: 2
		};
		const nameStyle = {
			fontSize: 13,
			lineHeight: "20px",
			fontWeight: 600
		};
		const descriptionStyle = {
			margin: 0,
			fontSize: 12,
			lineHeight: "18px",
			color: "var(--cp-text-3)"
		};
		const cardBodyStyle = {
			borderTop: "1px solid var(--cp-border-2)",
			display: "flex",
			flexDirection: "column",
			gap: 8,
			padding: "12px 14px 14px"
		};
		const bodyStyle = {
			margin: 0,
			fontSize: 12,
			lineHeight: "18px",
			color: "var(--cp-text-2)",
			overflowWrap: "anywhere"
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
			gap: 8,
			fontSize: 13,
			fontWeight: 500,
			color: "var(--cp-text-1)"
		};
		const buttonStyle$1 = {
			boxSizing: "border-box",
			minHeight: 28,
			padding: "4px 10px",
			border: "1px solid var(--cp-border-1)",
			borderRadius: 8,
			background: "transparent",
			color: "var(--cp-text-1)",
			font: "inherit",
			fontSize: 12,
			lineHeight: "18px",
			cursor: "pointer"
		};
		const errorStyle = {
			...bodyStyle,
			color: "var(--cp-err)"
		};
		const quotaListStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 12
		};
		const quotaGroupStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 8
		};
		const quotaTitleStyle = {
			margin: 0,
			fontSize: 13,
			lineHeight: "20px",
			fontWeight: 600,
			color: "var(--cp-text-1)"
		};
		const quotaLabelStyle = {
			display: "flex",
			justifyContent: "space-between",
			gap: 12,
			fontSize: 12,
			lineHeight: "18px",
			color: "var(--cp-text-1)"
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
			color: "var(--cp-text-3)"
		};
		const contextPreferenceStyle = {
			display: "flex",
			alignItems: "flex-start",
			gap: 8,
			padding: "10px 12px",
			borderRadius: 8,
			background: "var(--cp-bg-2)",
			color: "var(--cp-text-1)",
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
			gap: 8,
			minWidth: 0
		};
		const modelBadgeChipStyle = {
			padding: "0 6px",
			borderRadius: 999,
			cornerShape: "round",
			fontSize: 11,
			lineHeight: "18px",
			whiteSpace: "nowrap",
			background: "var(--cp-ok-soft)",
			color: "var(--cp-ok)"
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
			height: 4,
			overflow: "hidden",
			borderRadius: 2,
			background: "var(--cp-brand-soft)"
		};
		/**
		* Inline confirmation box for a paid detection. Replaces the previous
		* `window.confirm`: the decision is one line plus two buttons, and a modal
		* alert for that is heavier than the action it guards.
		*/
		const confirmBoxStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 8,
			padding: "10px 12px",
			borderRadius: 8,
			background: "var(--cp-bg-2)"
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
			borderBottom: "1px solid var(--cp-border-2)"
		};
		const tabStyle = {
			marginBottom: -1,
			padding: "6px 10px",
			border: 0,
			borderBottom: "2px solid transparent",
			background: "transparent",
			color: "var(--cp-text-2)",
			font: "inherit",
			fontSize: 13,
			lineHeight: "20px",
			cursor: "pointer"
		};
		const tabActiveStyle = {
			borderBottom: "2px solid var(--cp-text-1)",
			color: "var(--cp-text-1)",
			fontWeight: 500
		};
		const tabPanelStyle = {
			display: "flex",
			flexDirection: "column",
			gap: 16,
			paddingTop: 8
		};
		/**
		* Primary action of the inline confirmation. Fill and text colour come from the
		* theme as a pair: `brand-primary` is a light accent here, so pairing it with a
		* hardcoded white would render white-on-white.
		*/
		const primaryButtonStyle$1 = {
			...buttonStyle$1,
			border: "1px solid transparent",
			background: "var(--cp-brand-solid)",
			color: "var(--cp-brand-fg)"
		};
		function progressFillStyle(percent) {
			return {
				width: `${Math.max(0, Math.min(100, percent))}%`,
				height: "100%",
				borderRadius: "inherit",
				background: "var(--cp-brand)"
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
				width: 8,
				height: 8,
				borderRadius: "50%",
				cornerShape: "round",
				flex: "0 0 auto",
				background: status === "signed-in" ? "var(--cp-ok-bar)" : status === "error" ? "var(--cp-err-bar)" : "var(--cp-border-1)"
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
						style: { ...buttonStyle$1, alignSelf: "flex-start" },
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
					const message = error instanceof Error ? plainError(error) : t("requestFailed");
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
						if (mounted.current && controller.signal.aborted !== true) setReadFailure(error instanceof Error ? plainError(error) : t("requestFailed"));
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
					if (mounted.current && controller.signal.aborted !== true) setReadFailure(error instanceof Error ? plainError(error) : t("requestFailed"));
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
			const label = status === void 0 ? t("loading") : status.status === "signed-in" ? !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(status.nickname ?? "") ? t("signedInAs", { nickname: "" }).trimEnd().replace(/[:：]$/, "") : t("signedInAs", { nickname: status.nickname }) : status.status === "error" ? t("requestFailed") : t("signedOut");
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
						className: open ? "dshc-chev dshc-chev--open" : "dshc-chev"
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
								children: t("catalogError", { message: plainError(status.catalog.error) })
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
										children: t("creditsError", { message: plainError(status.creditsError) })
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
					setClaimNote(plainError(error));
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
		// 聚合设置页传来的 t 绑在 dsh-camel-pool 命名空间，查不到这里的文案，会把键名原样显示出来。
		let ownT;
		function WorkBuddyConfigPage({ view, t: hostT }) {
			const t = ownT ?? hostT;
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
			ownT = t;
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
					setNote(plainError(error));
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
					setNote(plainError(error));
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
		const h = react.createElement;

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
		// 渠道列表要等每条渠道探测完：读状态最多 8 秒，首次自动签到最多 25 秒。比服务端先放弃只会误报失败。
		const LIST_TIMEOUT_MS = 35000;
		const TIMEOUT_TEXT = /^(?!zh)/i.test(globalThis.navigator?.language ?? "zh") ? "Request timed out, try again" : "请求超时，请重试";
		const STYLE_ID = "dsh-camel-pool-hub-style";

		function fetchWithTimeout(url, options, timeoutMs = REQUEST_TIMEOUT_MS) {
			const ctrl = new AbortController();
			// 不带原因的中止会把 "signal is aborted without reason" 原样露给用户。
			const to = setTimeout(() => ctrl.abort(Object.assign(new Error(TIMEOUT_TEXT), { name: "" })), timeoutMs);
			const opts = Object.assign({ credentials: "same-origin" }, options || {}, { signal: ctrl.signal });
			return fetch(url, opts).finally(() => clearTimeout(to));
		}

		function formatCycleReset(time) {
			const parsed = Date.parse(time);
			if (!Number.isNaN(parsed)) return creditClock(parsed) + " UTC+8";
			return time;
		}

		/** 行内只写日期，今年省略年份；精确到分钟的时间放在悬停提示里。 */
		function shortDate(time) {
			const parsed = Date.parse(time);
			return Number.isNaN(parsed) ? time : creditClock(parsed, true).slice(0, -6);
		}

		const CHECKIN_STATES = {
			busy: { key: "checkinBusy", tone: "muted" },
			claimable: { key: "checkinClaim", tone: "action" },
			claimed: { key: "checkinClaimed", tone: "ok" },
			done: { key: "checkinDone", tone: "ok" },
			manual: { key: "checkinManual", tone: "warn" },
			unsupported: { key: "checkinUnsupported", tone: "muted" },
			unavailable: { key: "checkinUnavailable", tone: "muted" },
			"signed-out": { key: "checkinUnknown", tone: "muted" },
			unknown: { key: "checkinUnknown", tone: "muted" },
			failed: { key: "checkinRetry", tone: "error" },
		};
		//#endregion

		//#region 样式
		const HUB_CSS = [
			".dshc-hub{display:flex;flex-direction:column;gap:12px}",
			".dshc-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-height:28px}",
			".dshc-summary{flex:1 1 200px;min-width:0;display:flex;flex-wrap:wrap;gap:2px 14px;font-size:var(--cp-size-body,12px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}",
			".dshc-summary b{margin-left:4px;font-weight:600;color:var(--cp-text-1)}",
			".dshc-row{display:flex;gap:10px;padding:12px 14px;border-bottom:1px solid var(--cp-border-2)}",
			".dshc-row:last-child{border-bottom:0}",
			".dshc-row--off .dshc-name,.dshc-row--off .dshc-quota b{color:var(--cp-text-3)}",
			".dshc-row>.dshc-dot{margin-top:10px}",
			".dshc-row__main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}",
			".dshc-row__head{display:flex;align-items:center;gap:4px 8px;min-height:28px;flex-wrap:wrap}",
			".dshc-row__meta{display:flex;align-items:center;gap:2px 12px;min-height:24px;flex-wrap:wrap;font-size:var(--cp-size-body,12px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}",
			".dshc-row__acts{margin-left:auto;display:inline-flex;align-items:center;gap:4px;flex:none}",
			".dshc-row__meta .dshc-row__acts{margin-right:-8px;gap:0}",
			".dshc-name{font-weight:600;color:var(--cp-text-1);overflow-wrap:anywhere}",
			".dshc-account{min-width:0;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}",
			".dshc-quota b{font-weight:600;color:var(--cp-text-1)}",
			".dshc-path{flex:1 1 160px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--cp-mono);font-size:var(--cp-size-caption,11px)}",
			".dshc-models{display:flex;flex-direction:column;gap:8px;margin-top:4px;padding:8px 12px 10px;border-radius:10px;background:var(--cp-bg-2)}",
			".dshc-models__head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}",
			".dshc-models__head .dshc-row__acts{margin-right:-8px}",
			".dshc-models__list{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:0 16px;max-height:240px;overflow-y:auto;padding-right:8px;margin-right:-8px}",
			".dshc-check{display:flex;align-items:center;gap:8px;min-width:0;min-height:28px;font-size:var(--cp-size-body,12px);color:var(--cp-text-1);cursor:pointer}",
			".dshc-check__end{margin-left:auto;flex:none;color:var(--cp-text-3);font-variant-numeric:tabular-nums}",
			".dshc-field{display:flex;align-items:center;gap:8px;min-width:0}",
			".dshc-field--top{align-items:flex-start}",
			".dshc-field .dshc-input{flex:1 1 auto}",
			".dshc-field__label{width:64px;flex:none;font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}",
			".dshc-field--top .dshc-field__label{padding-top:7px}",
			".dshc-form{display:flex;flex-direction:column;gap:8px;padding:14px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px)}",
			".dshc-form__part{display:flex;flex-direction:column;gap:8px}",
			".dshc-group{display:flex;align-items:center;gap:8px;min-height:28px;margin:4px 0 -4px;font-weight:600;color:var(--cp-text-1)}",
			".dshc-group .dshc-btn{margin-left:auto;font-weight:400}",
			".dshc-guide{padding:10px 14px;border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2);font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}",
			".dshc-guide summary{font-size:13px;font-weight:500;color:var(--cp-text-1);cursor:pointer}",
			".dshc-guide p{margin:8px 0 0}",
			".dshc-guide__prompt{margin:8px 0;padding:8px 10px;border-radius:var(--cp-radius-control,8px);background:var(--cp-raised);color:var(--cp-text-1);overflow-wrap:anywhere;user-select:text}",
			".dshc-tip{position:absolute;right:0;top:calc(100% + 6px);z-index:50;width:240px;box-sizing:border-box;padding:8px 10px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-control,8px);background:var(--cp-raised);box-shadow:var(--dsw-shadow-lv2,0 6px 20px rgba(0,0,0,.18));font-size:var(--cp-size-body,12px);line-height:18px;overflow-wrap:anywhere}",
			".dshc-switch{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;box-sizing:border-box;padding:11px 14px;border:0;border-radius:inherit;background:transparent;color:var(--cp-text-1);font:inherit;font-weight:500;text-align:left;cursor:pointer}",
			".dshc-switch:disabled{opacity:.55;cursor:default}",
			".dshc-switch__track{flex:none;position:relative;width:36px;height:20px;border-radius:999px;corner-shape:round;background:var(--cp-border-1);transition:background-color .15s var(--cp-ease)}",
			".dshc-switch:hover:not(:disabled) .dshc-switch__track{box-shadow:0 0 0 3px var(--cp-hover)}",
			".dshc-switch__track--on{background:var(--cp-brand-solid)}",
			".dshc-switch__knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;corner-shape:round;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.20);transition:transform .15s var(--cp-ease)}",
			".dshc-switch__track--on .dshc-switch__knob{transform:translateX(16px);background:var(--cp-brand-fg)}",
			"@media (max-width:520px){.dshc-row__meta .dshc-row__acts{margin-left:-8px}.dshc-field__label{width:56px}}",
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
				return row.checkin !== undefined && row.checkin.state === "claimable" ? "warn" : "ok";
			}
			return row.state === "signed-out" ? "off" : "err";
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
					const to = setTimeout(() => { timedOut = true; controller.abort(); }, LIST_TIMEOUT_MS);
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
							if (timedOut) setLoadError(TIMEOUT_TEXT);
							else if (!controller.signal.aborted) setLoadError(plainError(error, "load failed"));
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
						const prices = Array.isArray(body?.pricing?.changed) ? body.pricing.changed : [];
						const notes = [];
						if (prices.length > 0) {
							const rate = value => Number.isFinite(value) && value >= 0 ? value + "×" : "—";
							const changes = prices.slice(0, 3).map(item => item.id + " " + rate(item.from) + " → " + rate(item.to));
							notes.push(t("refreshPricing", { count: String(prices.length), changes: changes.join(", ") + (prices.length > 3 ? "…" : "") }));
						}
						if (added.length > 0) {
							notes.push(t("refreshAdded", { count: String(added.length), names: added.slice(0, 6).join(", ") + (added.length > 6 ? "…" : "") }));
						} else if (effortChanged.length > 0) {
							notes.push(t("refreshEfforts", { count: String(effortChanged.length) }));
						}
						showNote(notes.length ? { tone: "ok", text: notes.join(" · ") }
							: { tone: "muted", text: t("refreshCurrent", { count: String(body?.count ?? "") }) });
						onUpdated?.();
					}
				} catch (error) {
					showNote({ tone: "error", text: plainError(error) });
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
						className: "dshc-btn dshc-btn--ghost",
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
							{ className: note.tone === "error" ? "dshc-tip dshc-err" : "dshc-tip", role: "status" },
							note.text,
						),
			);
		}

		function ChannelRow(props) {
			const { row, t, busy, onCheckin, onToggleModel, onToggleAll, onToggleMaximumContext, onTraeLogin, onTraeKeepalive, onDoubaoLogin, busyAll } = props;
			const checkin = row.checkin === undefined ? { state: "unknown" } : row.checkin;
			const meta = CHECKIN_STATES[checkin.state] ?? CHECKIN_STATES.unknown;
			const credits = row.credits;
			const off = row.disabled === true;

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
					setTraeNote(plainError(error));
				} finally {
					setTraeBusy("");
				}
			};
			const actionButton = (key, hint, label, run) => h("button", {
				key, type: "button", className: "dshc-btn dshc-btn--ghost", disabled: traeBusy !== "" || off, title: hint, onClick: run,
			}, label);
			const loginActions = [
				...(row.kind !== "trae" || typeof onTraeLogin !== "function" ? [] : [
					actionButton("trae-renew", t("traeRenewHint"), traeBusy === "renew" ? t("traeRenewBusy") : t("traeRenew"), () => void runTrae("renew", onTraeKeepalive)),
					actionButton("trae-login", t("traeLoginHint"), traeBusy === "login" ? t("traeLoginBusy") : t("traeLoginAction"), () => void runTrae("login", onTraeLogin)),
				]),
				...(row.kind !== "doubao" || typeof onDoubaoLogin !== "function" ? [] : [
					actionButton("doubao-login", t("doubaoLoginHint"),
						traeBusy === "doubao-login" ? t("doubaoOpening") : (row.state === "signed-in" ? t("doubaoOpenWindow") : t("doubaoLoginAction")),
						() => void runTrae("doubao-login", () => onDoubaoLogin(row))),
				]),
			];

			// 能点的才做成按钮，纯状态只留文字，避免把「不适用」画成一个点不动的按钮。
			const checkinNode =
				meta.tone === "action" || meta.tone === "error"
					? h("button", {
							type: "button",
							className: meta.tone === "action" ? "dshc-btn" : "dshc-btn dshc-btn--danger",
							disabled: busy === true,
							title: checkin.note ?? t(meta.key),
							onClick: () => onCheckin(row),
						}, busy === true ? t("checkinBusy") : t(meta.key))
					: checkin.campaignUrl !== undefined
						? h("a", { href: checkin.campaignUrl, target: "_blank", rel: "noreferrer", className: "dshc-btn", title: checkin.note ?? t(meta.key) }, t(meta.key))
						: checkin.state === "signed-out"
							? null
							: h("span", { className: meta.tone === "ok" ? "dshc-pill dshc-pill--ok" : "dshc-muted", title: checkin.note }, t(meta.key));

			const signedIn = row.state === "signed-in";
			const progress = credits !== undefined && typeof credits.progress === "number" ? Math.max(0, Math.min(1, credits.progress)) : undefined;
			const expiry = credits === undefined ? undefined : typeof credits.creditExpiry === "string"
				? { key: credits.creditExpiryEstimated === true ? "creditExpiryEstimated" : "creditExpiry", time: credits.creditExpiry }
				: typeof credits.resetAt === "string" ? { key: "resetAt", time: credits.resetAt } : undefined;
			const expiryTitle = expiry === undefined ? undefined : [
				formatCycleReset(expiry.time),
				...(credits.creditExpiryEstimated === true ? [credits.creditExpiryPolicy, ...(Array.isArray(credits.creditExpiryUrls) ? credits.creditExpiryUrls : [])] : []),
			].filter(Boolean).join("\n");

			const facts = signedIn
				? [
						credits === undefined
							? h("span", { key: "q", className: row.creditsError !== undefined ? "dshc-warn" : undefined, title: row.creditsError && plainError(row.creditsError) }, row.creditsError !== undefined ? t("creditsUnavailable") : "—")
							: h("span", { key: "q", className: "dshc-quota" }, credits.label !== undefined ? `${t("creditsLabel")} ` : t("creditsUnknown"), credits.label !== undefined ? h("b", null, credits.label) : null),
						progress === undefined ? null : h("span", { key: "b", className: "dshc-bar", "aria-hidden": "true" },
							h("span", { className: progress <= 0.1 ? "dshc-bar__fill dshc-bar__fill--low" : "dshc-bar__fill", style: { width: `${progress * 100}%` } })),
						expiry === undefined ? null : h("span", { key: "r", title: expiryTitle }, t(expiry.key, { time: shortDate(expiry.time) })),
						credits !== undefined && typeof credits.packages === "number" ? h("span", { key: "pk" }, t("creditsPackages", { count: String(credits.packages) })) : null,
						models.length === 0 && row.modelCount !== undefined ? h("span", { key: "m" }, t("models", { count: String(row.modelCount) })) : null,
					]
				: [h("span", { key: "e" }, row.state === "signed-out"
						? [t("signedOut"), row.credentialHint].filter(Boolean).join(" · ")
						: plainError(row.error, t("unavailable")))];

			const toggles = !signedIn ? [] : [
				row.maximumContextWindow === undefined ? null : h("button", {
					key: "ctx", type: "button", className: "dshc-btn dshc-btn--ghost dshc-btn--sm",
					"aria-pressed": row.maximumContextWindow === true ? "true" : "false",
					disabled: busy === true,
					title: t(row.maximumContextWindow === true ? "maxContextOnHint" : "maxContextOffHint"),
					onClick: () => onToggleMaximumContext(row, row.maximumContextWindow !== true),
				}, t(row.maximumContextWindow === true ? "maxContextOn" : "maxContextOff")),
				models.length === 0 ? null : h("button", {
					key: "m", type: "button", className: "dshc-btn dshc-btn--ghost dshc-btn--sm",
					"aria-expanded": showModels ? "true" : "false", title: t("modelsHint"),
					onClick: () => setShowModels((value) => !value),
				}, t("modelsSelected", { selected: String(models.length - disabledCount), count: String(models.length) }),
					h("span", { className: showModels ? "dshc-chev dshc-chev--open" : "dshc-chev", "aria-hidden": "true" })),
			].filter(Boolean);

			const mq = modelQuery.trim().toLowerCase();
			const filteredModels = mq === "" ? models : models.filter((m) => (String(m.name || "") + " " + String(m.id || "")).toLowerCase().includes(mq));

			return h("div", { className: off ? "dshc-row dshc-row--off" : "dshc-row" },
				h("span", { className: `dshc-dot dshc-dot--${off ? "off" : stateDot(row)}`, "aria-hidden": "true" }),
				h("div", { className: "dshc-row__main" },
					h("div", { className: "dshc-row__head" },
						h("span", { className: "dshc-name", title: row.description }, row.displayName),
						row.productLabel != null && row.productLabel !== ""
							? h("span", { className: "dshc-pill", title: t("productHint", { product: row.productLabel }) }, row.productLabel) : null,
						off ? h("span", { className: "dshc-pill" }, t("channelDisabled")) : null,
						row.account === undefined ? null : h("span", { className: "dshc-account", title: row.account }, row.account),
						h("span", { className: "dshc-row__acts" }, ...loginActions, checkinNode)),
					h("div", { className: "dshc-row__meta" }, ...facts,
						toggles.length === 0 ? null : h("span", { className: "dshc-row__acts" }, ...toggles)),
					traeNote === undefined ? null : h("div", { className: "dshc-note", role: "status" }, traeNote),
					showModels && models.length > 0
						? h("div", { className: "dshc-models" },
								h("div", { className: "dshc-models__head" },
									h("span", { className: "dshc-muted" }, t("modelsCaption")),
									h("span", { className: "dshc-row__acts" },
										h("button", { type: "button", className: "dshc-btn dshc-btn--ghost dshc-btn--sm", disabled: row.readOnly === true || busyAll === true, onClick: () => onToggleAll(row, false) }, t("modelsAllOn")),
										h("button", { type: "button", className: "dshc-btn dshc-btn--ghost dshc-btn--sm", disabled: row.readOnly === true || busyAll === true, title: t("modelsAllOffHint"), onClick: () => onToggleAll(row, true) }, t("modelsAllOff")))),
								models.length > 8
									? h("input", {
											type: "search", className: "dshc-input", value: modelQuery,
											placeholder: t("modelsSearchPlaceholder"), "aria-label": t("modelsSearchPlaceholder"),
											onChange: (e) => setModelQuery(e.target.value),
										})
									: null,
								filteredModels.length === 0 ? h("div", { className: "dshc-muted" }, t("modelsNoMatch")) : h("div", { className: "dshc-models__list" },
									...filteredModels.map((model) =>
										h("label", { key: model.id, className: "dshc-check", title: model.id },
											h("input", {
												type: "checkbox", checked: model.disabled !== true, disabled: row.readOnly === true || busyModel !== undefined,
												onChange: () => void toggleModel(model),
											}),
											h("span", { className: "dshc-ellipsis" }, model.name),
											typeof model.rate === "string" && model.rate !== "" ? h("span", { className: "dshc-check__end" }, model.rate) : null))))
						: null));
		}

		function Preferences(props) {
			const { prefs, t, onPatch, busy } = props;
			const on = prefs.autoCheckin === true;
			return h("div", { className: "dshc-list" },
				h("button", {
					type: "button", className: "dshc-switch", disabled: busy === true, "aria-pressed": on ? "true" : "false",
					onClick: () => onPatch({ autoCheckin: !on }),
				},
				h("span", null, t("prefAutoCheckin")),
				h("span", { className: on ? "dshc-switch__track dshc-switch__track--on" : "dshc-switch__track", "aria-hidden": "true" },
					h("span", { className: "dshc-switch__knob" }))));
		}

		function AuthRow(props) {
			const { row, t, draft, note, busy, onChange, onSave, onAction, onUpdated, renameDraft, onRenameChange, renaming, onRenameToggle, onRenameCommit } = props;
			const [open, setOpen] = react.useState(false);
			const [confirming, setConfirming] = react.useState(false);
			const confirmTimer = react.useRef(null);
			const stopConfirm = () => { if (confirmTimer.current !== null) clearTimeout(confirmTimer.current); };
			react.useEffect(() => stopConfirm, []);

			const signedIn = row.state === "signed-in";
			const configured = row.configured === true;
			const disabled = row.disabled === true;
			const canWrite = row.writable === true;
			// 不能粘贴不等于没配好：这些渠道的凭据来自别处，说清楚去哪里登录。
			const managed = canWrite ? "" : row.authless === true ? t("authManagedNone")
				: row.kind === "codearts" ? t("authManagedCodearts")
				: row.kind === "doubao" ? t("authManagedDoubao")
				: ["dumate", "xiaohuanxiong"].includes(row.kind) ? t("authManagedClient") : "";
			const path = (configured && (row.targetPath ?? row.source)) || "";
			const hint = managed || t(canWrite ? "authSlotHint" : "authNoTarget");
			const warn = !canWrite && !managed ? " dshc-warn" : "";
			const small = (label, onClick, extra) => h("button", { type: "button", className: "dshc-btn dshc-btn--ghost dshc-btn--sm", disabled: busy === true, onClick, ...extra }, label);
			return h("div", { className: disabled ? "dshc-row dshc-row--off" : "dshc-row" },
				h("span", { className: `dshc-dot dshc-dot--${signedIn && !disabled ? "ok" : "off"}`, "aria-hidden": "true" }),
				h("div", { className: "dshc-row__main" },
					renaming === true
						? h("div", { className: "dshc-field" },
								h("input", {
									value: renameDraft, className: "dshc-input", autoFocus: true, "aria-label": t("authFormName"),
									onChange: (event) => onRenameChange(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter") onRenameCommit();
										if (event.key === "Escape") onRenameToggle();
									},
								}),
								h("button", { type: "button", className: "dshc-btn dshc-btn--solid", disabled: renameDraft.trim() === "" || busy === true, onClick: onRenameCommit }, t("authRenameOk")),
								h("button", { type: "button", className: "dshc-btn", onClick: onRenameToggle }, t("authCancel")))
						: h("div", { className: "dshc-row__head" },
								h("span", { className: "dshc-name" }, row.displayName),
								!configured ? null : h("span", { className: signedIn && !disabled ? "dshc-pill dshc-pill--ok" : "dshc-pill" },
									disabled ? t("channelDisabled") : (signedIn ? t("authSignedIn") : t("authSignedOut"))),
								h("span", { className: "dshc-row__acts" },
									configured && signedIn ? h(RefreshModelsButton, { row, t, onUpdated }) : null,
									canWrite ? h("button", {
										type: "button", className: open ? "dshc-btn dshc-btn--on" : "dshc-btn", "aria-expanded": open ? "true" : "false",
										disabled: busy === true, onClick: () => setOpen((value) => !value),
									}, open ? t("authCollapse") : configured ? t("authPaste") : t("authAdd")) : null)),
					h("div", { className: "dshc-row__meta" },
						h("span", { className: path ? "dshc-path" : "dshc-ellipsis" + warn, title: path || hint }, path || hint),
						h("span", { className: "dshc-row__acts" },
							renaming === true ? null : small(t("authRename"), onRenameToggle),
							configured ? small(disabled ? t("channelEnable") : t("channelDisable"), () => onAction(disabled ? "enable" : "disable", row)) : null,
							confirming ? small(t("authCancel"), () => { stopConfirm(); setConfirming(false); }) : null,
							small(confirming ? t("authConfirmDelete") : t("authDelete"), () => {
								stopConfirm();
								if (!confirming) {
									setConfirming(true);
									confirmTimer.current = setTimeout(() => setConfirming(false), 4000);
									return;
								}
								setConfirming(false);
								onAction("delete", row);
							}, { title: t("authDeleteWarn"), ...(confirming ? { className: "dshc-btn dshc-btn--danger dshc-btn--sm" } : {}) }))),
					canWrite || !path ? null : h("div", { className: "dshc-note" + warn }, hint),
					open && canWrite
						? h("div", { className: "dshc-field dshc-field--top" },
								h("textarea", { value: draft, placeholder: row.hint ?? "", "aria-label": t("authPaste"), rows: 3, className: "dshc-input dshc-input--area", onChange: (event) => onChange(event.target.value) }),
								h("button", { type: "button", className: "dshc-btn dshc-btn--solid", disabled: busy === true || draft.trim() === "", onClick: onSave }, busy === true ? t("authSaving") : t("authSave")))
						: null,
					note === undefined ? null : h("div", { className: "dshc-note", role: "status" }, note)));
		}

		/** 认证说明：给 AI 的提示词单独成段，点一下就能复制。 */
		function AuthGuide(props) {
			const { t, open } = props;
			const [copied, setCopied] = react.useState("");
			const timer = react.useRef(null);
			react.useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
			const copy = async () => {
				let next = "authCopied";
				try { await navigator.clipboard.writeText(t("authPrompt")); } catch { next = "authCopyFailed"; }
				setCopied(next);
				if (timer.current !== null) clearTimeout(timer.current);
				timer.current = setTimeout(() => setCopied(""), 4000);
			};
			return h("details", { className: "dshc-guide", open },
				h("summary", null, t("authGuideTitle")),
				h("p", null, t("authIntro")),
				h("div", { className: "dshc-guide__prompt" }, t("authPrompt")),
				h("div", { className: "dshc-field" },
					h("button", { type: "button", className: "dshc-btn", onClick: () => void copy() }, t("authCopy")),
					h("span", { className: "dshc-muted", role: "status" }, copied === "" ? "" : t(copied))),
				h("p", null, t("authIntroNote")));
		}

		function AuthSection(props) {
			const { t, reloadKey } = props;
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
					const response = await fetchWithTimeout(AUTH_PATH, { headers: { accept: "application/json" } }, LIST_TIMEOUT_MS);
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
					if (aliveRef.current) setLoadError(plainError(error, "load failed"));
				}
			}, []);
			react.useEffect(() => { void load(); }, [load, reloadKey]);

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
					if (aliveRef.current) setNotes((prev) => ({ ...prev, [row.id]: plainError(error) }));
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
					if (action === "create") setFormNote(plainError(error));
					else setNotes((prev) => ({ ...prev, [key]: plainError(error) }));
				} finally {
					if (aliveRef.current) setBusy(undefined);
				}
			};

			if (rows === undefined) {
				if (loadError !== "") {
					return react.createElement(
						"div",
						{ className: "dshc-notice dshc-notice--err", role: "alert" },
						react.createElement("span", null, loadError),
						react.createElement("button", { type: "button", className: "dshc-btn dshc-btn--sm", onClick: () => { setLoadError(""); void load(); } }, t("refresh")),
					);
				}
				return react.createElement("div", { className: "dshc-empty" }, t("loading"));
			}

			const group = (title, list, action) =>
				list.length === 0 && action === undefined
					? null
					: h(react.Fragment, { key: title },
							h("div", { className: "dshc-group" }, title, action),
							list.length === 0 ? null : h("div", { className: "dshc-list" }, ...list.map((row) =>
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
							)));

			const addButton = adding
				? undefined
				: react.createElement(
							"button",
							{
								type: "button",
								className: "dshc-btn",
								onClick: () => {
									setNewKind("workbuddy");
									setNewId(nextSlot === undefined ? "" : `workbuddy${nextSlot}`);
									setNewName(""); setNewRegion("cn"); setNewFollowDesktop(false);
									setNewBaseUrl(""); setNewApiPath(""); setNewModels(""); setNewAuthless(false); setFormNote(undefined);
									setAdding(true);
								},
							},
							t("authAddChannel"),
						);
			const addForm = !adding
				? null
				: react.createElement(
							"div",
							{ ref: addRef, className: "dshc-form" },
							react.createElement(
								"label",
								{ className: "dshc-field" },
								react.createElement("span", { className: "dshc-field__label" }, t("authFormKind")),
								react.createElement(
									"select",
									{
										value: newKind,
										className: "dshc-input",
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
										{ className: "dshc-field" },
										react.createElement("span", { className: "dshc-field__label" }, t("authFormRegion")),
										react.createElement(
											"select",
											{ value: newRegion, className: "dshc-input", onChange: (event) => setNewRegion(event.target.value) },
											react.createElement("option", { value: "cn" }, t("authRegionCn")),
											react.createElement("option", { value: "global" }, t("authRegionGlobal")),
										),
									)
								: null,
							newKind === "workbuddy" || newKind === "trae" || newKind === "qoder" || newKind === "custom"
								? react.createElement(
										"label",
										{ className: "dshc-field" },
										react.createElement("span", { className: "dshc-field__label" }, t("authFormId")),
										react.createElement("input", {
											value: newId, className: "dshc-input",
											placeholder: newKind === "custom" ? t("authCustomIdPlaceholder") : "workbuddy4",
											onChange: (event) => setNewId(event.target.value.trim()),
										}),
									)
								: null,
							newKind === "workbuddy" && newRegion === "global"
								? react.createElement(
										"label",
										{ className: "dshc-check" },
										react.createElement("input", { type: "checkbox", checked: newFollowDesktop === true, onChange: (event) => setNewFollowDesktop(event.target.checked) }),
										react.createElement("span", { className: "dshc-muted" }, t("authFormFollowDesktop")),
									)
								: null,
							newKind === "custom"
								? react.createElement(
									"div",
									{ className: "dshc-form__part" },
									react.createElement("label", { className: "dshc-field" },
										react.createElement("span", { className: "dshc-field__label" }, t("authFormBaseUrl")),
										react.createElement("input", { value: newBaseUrl, className: "dshc-input", placeholder: "https://api.example.com/v1", onChange: (event) => setNewBaseUrl(event.target.value.trim()) }),
									),
									react.createElement("label", { className: "dshc-field" },
										react.createElement("span", { className: "dshc-field__label" }, t("authFormApiPath")),
										react.createElement("input", { value: newApiPath, className: "dshc-input", placeholder: "/chat/completions", onChange: (event) => setNewApiPath(event.target.value.trim()) }),
									),
									react.createElement("label", { className: "dshc-field dshc-field--top" },
										react.createElement("span", { className: "dshc-field__label" }, t("authFormModels")),
										react.createElement("textarea", { value: newModels, className: "dshc-input dshc-input--area", rows: 2, placeholder: t("authCustomModelsPlaceholder"), onChange: (event) => setNewModels(event.target.value) }),
									),
									react.createElement(
										"label",
										{ className: "dshc-check" },
										react.createElement("input", { type: "checkbox", checked: newAuthless === true, onChange: (event) => setNewAuthless(event.target.checked) }),
										react.createElement("span", { className: "dshc-muted" }, t("authCustomAuthless")),
									),
									react.createElement("div", { className: "dshc-muted" }, t("authCustomHint")),
								)
								: null,
							react.createElement(
								"label",
								{ className: "dshc-field" },
								react.createElement("span", { className: "dshc-field__label" }, t("authFormName")),
								react.createElement("input", {
									value: newName, className: "dshc-input",
									placeholder: newKind === "workbuddy" ? "WorkBuddy 账号 4" : newKind === "trae" ? "Trae" : newKind === "qoder" ? "Qoder CN" : newKind === "doubao" ? "豆包工作" : t("authCustomNamePlaceholder"),
									onChange: (event) => setNewName(event.target.value),
								}),
							),
							react.createElement(
								"div",
								{ className: "dshc-field" },
								react.createElement(
									"button",
									{
										type: "button",
										className: "dshc-btn dshc-btn--solid",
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
							formNote === undefined ? null : react.createElement("div", { className: "dshc-note", role: "status" }, formNote),
						);

			const active = rows.filter((row) => row.configured === true);
			return h(react.Fragment, null,
				h(AuthGuide, { t, open: active.length === 0 }),
				group(t("authSectionActive"), active, addButton ?? null),
				addForm,
				group(t("authSectionIdle"), rows.filter((row) => row.configured !== true)),
			);
		}

		function HubPanel(props) {
			const { t, status, setStatus, reload, loadError, busy, section } = props;
			const [claim, setClaim] = react.useState("idle");
			const [challenge, setChallenge] = react.useState(null);
			const checkinLock = react.useRef(false);
			const [busyId, setBusyId] = react.useState(undefined);
			const [note, setNote] = react.useState(undefined);
			const [patchBusy, setPatchBusy] = react.useState(false);
			const [busyAll, setBusyAll] = react.useState(undefined);
			const [ownView, setView] = react.useState("channels");
			const [authKey, setAuthKey] = react.useState(0);
			const view = section ?? ownView;
			const failed = (key, message) => setNote(t(key, { message }));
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
				if (checkinLock.current || challenge) return;
				checkinLock.current = true;
				if (claimResetTimer.current !== null) { clearTimeout(claimResetTimer.current); claimResetTimer.current = null; }
				setClaim("busy");
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(CHECKIN_PATH, {
						method: "POST",
						headers: { accept: "application/json", "x-camel-interactive": "1" },
					}, 30000);
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (body === undefined || !Array.isArray(body.results)) {
						setClaim("failed");
						failed("checkinFailed", `HTTP ${response.status}`);
						return;
					}
					setStatus((prev) => {
						if (prev === undefined) return prev;
						let next = prev.channels;
						for (const result of body.results) next = mergeClaim(next, result);
						return { ...prev, channels: next, summary: { ...prev.summary } };
					});
					const pending = body.results.find(x => x?.id === "xiaohuanxiong" && x.state === "manual" && x.challengeId);
					setClaim("done");
					if (pending) setChallenge(pending);
					else reload();
				} catch (error) {
					if (!aliveRef.current) return;
					setClaim("failed");
					failed("checkinFailed", plainError(error));
				} finally {
					checkinLock.current = false;
					if (aliveRef.current) {
						claimResetTimer.current = setTimeout(() => { if (aliveRef.current) setClaim("idle"); }, 4000);
					}
				}
			};

			const onCheckinOne = async (row) => {
				if (checkinLock.current || challenge) return;
				checkinLock.current = true;
				setBusyId(row.id);
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(`${CHECKIN_PATH}/${encodeURIComponent(row.id)}`, {
						method: "POST",
						headers: { accept: "application/json" },
						...(row.kind === "xiaohuanxiong" ? {
							headers: { accept: "application/json", "content-type": "application/json", "x-camel-interactive": "1" },
							body: JSON.stringify({ action: "prepare" }),
						} : {}),
					}, 25000);
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (!response.ok) {
						failed("checkinFailed", (body && (body.message || body.error)) || `HTTP ${response.status}`);
					} else if (body?.challengeId && body.id === "xiaohuanxiong") {
						setChallenge(body);
						return;
					} else if (body !== undefined) {
						setStatus((prev) => (prev === undefined ? prev : { ...prev, channels: mergeClaim(prev.channels, body) }));
					}
					reload();
				} catch (error) {
					if (aliveRef.current) failed("checkinFailed", plainError(error));
				} finally {
					checkinLock.current = false;
					if (aliveRef.current) setBusyId(undefined);
				}
			};

			const onToggleAll = async (row, disabled) => {
				if (busyAll !== undefined) return;
				setBusyAll(row.id);
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(MODELS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.provider, all: true, disabled }),
					});
					if (!aliveRef.current) return;
					if (!response.ok) { failed("saveFailed", `HTTP ${response.status}`); return; }
					setStatus((prev) => (prev === undefined ? prev : {
						...prev,
						channels: prev.channels.map((channel) =>
							channel.id === row.id
								? { ...channel, models: (channel.models ?? []).map((model) => ({ ...model, disabled })) }
								: channel,
						),
					}));
				} catch (error) {
					if (aliveRef.current) failed("saveFailed", plainError(error));
				} finally {
					if (aliveRef.current) setBusyAll(undefined);
				}
			};

			const onToggleModel = async (row, modelId, disabled) => {
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(MODELS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.provider, model: modelId, disabled }),
					});
					if (!aliveRef.current) return;
					if (!response.ok) { failed("saveFailed", `HTTP ${response.status}`); return; }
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
					if (aliveRef.current) failed("saveFailed", plainError(error));
				}
			};

			const onToggleMaximumContext = async (row, enabled) => {
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(SETTINGS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ useMaximumContextWindow: enabled }),
					});
					if (!aliveRef.current) return;
					if (!response.ok) { failed("saveFailed", `HTTP ${response.status}`); return; }
					if (reload !== undefined) void reload();
				} catch (error) {
					if (aliveRef.current) failed("saveFailed", plainError(error));
				}
			};

			const onPatch = async (patch) => {
				setPatchBusy(true);
				setNote(undefined);
				try {
					const response = await fetchWithTimeout(SETTINGS_PATH, {
						method: "POST",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify(patch),
					});
					const body = await response.json().catch(() => undefined);
					if (!aliveRef.current) return;
					if (!response.ok) { failed("saveFailed", `HTTP ${response.status}`); return; }
					if (body !== undefined) {
						setStatus((prev) => (prev === undefined ? prev : { ...prev, preferences: body }));
					}
				} catch (error) {
					if (aliveRef.current) failed("saveFailed", plainError(error));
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
			const stat = (key, value, tone) => h("span", { key, className: tone }, t(key), h("b", null, String(value)));
			const summaryNode = summary === undefined
				? (loadError ? null : t("loading"))
				: [
						stat("statSignedIn", `${summary.signedIn}/${summary.total}`),
						stat("statDone", summary.done),
						claimable > 0 ? stat("statClaimable", claimable) : null,
						summary.manual > 0 ? stat("statManual", summary.manual) : null,
					];
			const notice = (text, action) => h("div", { className: "dshc-notice dshc-notice--err", role: "alert" }, h("span", null, text), action ?? null);
			const seg = (id, label) => h("button", {
				type: "button", role: "tab", "aria-selected": view === id ? "true" : "false",
				className: view === id ? "dshc-seg__btn dshc-seg__btn--on" : "dshc-seg__btn", onClick: () => setView(id),
			}, label);

			if (challenge) return h(poolCreditsClient.RaccoonVerification, {
				challenge, inline: true,
				onVerified: result => {
					if (!aliveRef.current) return;
					setChallenge(null);
					if (result?.state !== "done" && result?.state !== "claimed") {
						setNote(result?.note || t("checkinVerificationIncomplete"));
					}
					reload();
				},
			});
			return h("div", { className: "dshc-surface dshc-hub" },
				h("div", { className: "dshc-head" },
					section !== undefined ? null : h("div", { className: "dshc-seg", role: "tablist", "aria-label": t("panelTitle") },
						seg("channels", t("tabChannels")), seg("auth", t("authTitle"))),
					h("div", { className: "dshc-summary", role: "status" }, inAuth ? t("authMigrate") : summaryNode),
					h("button", {
						type: "button", className: "dshc-btn dshc-btn--ghost", disabled: busy === true,
						onClick: () => { reload(); if (inAuth) setAuthKey((value) => value + 1); },
					}, busy === true ? t("loading") : t("refresh")),
					inAuth || summary === undefined ? null : h("button", {
						type: "button", className: "dshc-btn dshc-btn--solid", disabled: claim === "busy" || claimable === 0, onClick: onCheckinAll,
					}, claimLabel)),
				note === undefined ? null : notice(note, h("button", { type: "button", className: "dshc-btn dshc-btn--ghost dshc-btn--sm", onClick: () => setNote(undefined) }, t("dismiss"))),
				inAuth
					? h(AuthSection, { t, reloadKey: authKey })
					: h(react.Fragment, null,
							loadError ? notice(t("loadFailed", { message: loadError }), h("button", { type: "button", className: "dshc-btn dshc-btn--sm", onClick: reload }, t("refresh"))) : null,
							rows.length > 0
								? h("div", { className: "dshc-list" }, ...rows.map((row) =>
										h(ChannelRow, {
											key: row.id, row, t,
											busy: busyId === row.id || claim === "busy",
											onCheckin: onCheckinOne,
											onToggleModel, onToggleAll, onToggleMaximumContext,
											onTraeLogin, onTraeKeepalive, onDoubaoLogin,
											busyAll: busyAll === row.id,
										})))
								: loadError ? null : h("div", { className: "dshc-empty" }, status === undefined ? t("loading") : t("noChannels")),
							prefs === undefined ? null : h(Preferences, { prefs, t, onPatch, busy: patchBusy })));
		}

		function HubSettingsCard(props) {
			react.useEffect(() => { ensureHubStyle(); }, []);
			const { status, setStatus, loadError, busy, reload } = useHubStatus(false);
			return react.createElement(HubPanel, { t: safeT(props.t), status, setStatus, loadError, busy, reload, section: props.section });
		}
		//#endregion

		//#region 文案
		const zh = {
			panelTitle: "渠道中心",
			tabChannels: "渠道",
			noChannels: "暂无渠道，到「认证」里添加一个。",
			loadFailed: "读取失败：{message}",
			saveFailed: "保存失败：{message}",
			dismiss: "知道了",
			refreshModels: "更新模型",
			refreshModelsHint: "从源头重抓最新模型目录（Trae 会现场从桌面端导出）",
			refreshBusy: "更新中…",
			refreshAdded: "新增 {count} 个模型，已自动勾选：{names}",
			refreshEfforts: "{count} 个模型的思考档位已更新",
			refreshPricing: "{count} 个模型的倍率已更新 · {changes}",
			refreshCurrent: "已是最新（{count} 个模型）",
			refreshFailed: "更新失败",
			refresh: "刷新",
			loading: "读取中…",
			statSignedIn: "已登录",
			statDone: "已签到",
			statClaimable: "可签到",
			statManual: "需手动",
			creditsLabel: "额度",
			creditsPackages: "{count} 个包",
			creditsUnknown: "额度未知",
			creditsUnavailable: "额度查询失败",
			resetAt: "重置 {time}", creditExpiry: "到期 {time}", creditExpiryEstimated: "到期 {time}（估算）",
			models: "{count} 个模型",
			modelsSelected: "模型 {selected}/{count}",
			modelsNoMatch: "没有匹配的模型",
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
			authGuideTitle: "怎么认证",
			authIntro: "把这段话发给 AI，它会替你配好：",
			authPrompt: "跑 scripts/ 下的脚本配好 dsh-camel-pool 三个渠道的凭据，WorkBuddy 登录要轮询到成功为止；完成后汇报各渠道状态与模型数，提示我检查模型列表",
			authCopy: "复制这段话",
			authCopied: "已复制",
			authCopyFailed: "复制失败，请手动选中复制",
			authIntroNote: "WorkBuddy 由 AI 生成登录链接，在浏览器点开登录即可。Trae / Qoder 在自己的客户端导出凭据后点「粘贴」。",
			authSignedIn: "已登录",
			authSignedOut: "未登录",
			authNoTarget: "该渠道的凭据落点不可知（对应环境变量没设），请用导出脚本或改 compose",
			authManagedCodearts: "账号在「CodeArts」标签里登录和管理",
			authManagedClient: "凭据取自本机客户端，在客户端登录即可，无需粘贴",
			authManagedDoubao: "在「渠道」标签点「打开登录窗口」登录，无需粘贴",
			authManagedNone: "匿名线路，无需密钥",
			authSave: "保存",
			authSaving: "写入中…",
			authSaved: "已保存",
			authPaste: "粘贴",
			authCollapse: "收起",
			authMigrate: "凭据统一存 connect-auth/（0600，不进 settings），写入后最多 30 秒生效",
			channelDisabled: "已禁用",
			channelDisable: "禁用",
			channelEnable: "启用",
			authAdd: "添加",
			authDelete: "删除",
			authConfirmDelete: "确认删除",
			authSlotHint: "粘贴凭据即可启用这个槽位",
			authDeleteWarn: "删除会移除该槽位的凭据文件；不可撤销，但随时可以重新粘贴。",
			authSectionActive: "已配置",
			authSectionIdle: "空闲槽位",
			authAddChannel: "添加渠道",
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
			authCustomHint: "上游地址 + 路径拼成真正的 POST 目标（默认 /chat/completions）。建好槽位后在下面「粘贴」API Key —— 它会以 Authorization: Bearer 原样发出。保存后自动载入，请在积分池核对可选模型。",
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
			checkinVerificationIncomplete: "验证未完成，请重试或在小浣熊领取。",
			checkinUnsupported: "不适用",
			checkinUnavailable: "无签到活动",
			checkinUnknown: "签到状态未知",
			checkinBusy: "签到中…",
			checkinRetry: "重试签到",
			checkinAll: "一键签到（{count}）",
			checkinAllBusy: "签到中…",
			checkinAllNone: "今天没有可签的",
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
			tabChannels: "Channels",
			noChannels: "No channels yet. Add one under Auth.",
			loadFailed: "Read failed: {message}",
			saveFailed: "Save failed: {message}",
			dismiss: "Dismiss",
			refreshModels: "Refresh models",
			refreshModelsHint: "Re-fetch the latest model catalog from the source (Trae exports from the desktop app on the spot)",
			refreshBusy: "Updating…",
			refreshAdded: "{count} new model(s), auto-enabled: {names}",
			refreshEfforts: "Thinking levels updated for {count} model(s)",
			refreshPricing: "Updated rates for {count} model(s) · {changes}",
			refreshCurrent: "Up to date ({count} models)",
			refreshFailed: "Update failed",
			refresh: "Refresh",
			loading: "Loading…",
			statSignedIn: "Signed in",
			statDone: "Checked in",
			statClaimable: "Claimable",
			statManual: "Manual",
			creditsLabel: "Credit",
			creditsPackages: "{count} packages",
			creditsUnknown: "credit unknown",
			creditsUnavailable: "credit unavailable",
			resetAt: "resets {time}", creditExpiry: "expires {time}", creditExpiryEstimated: "expires {time} (est.)",
			models: "{count} models",
			modelsSelected: "Models {selected}/{count}",
			modelsNoMatch: "No matching models",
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
			authGuideTitle: "How to sign in",
			authIntro: "Send this to your AI and it will set things up:",
			authPrompt: "Set up the dsh-camel-pool channel credentials by following the AI quick-start in the README",
			authCopy: "Copy prompt",
			authCopied: "Copied",
			authCopyFailed: "Copy failed. Select the text instead.",
			authIntroNote: "For WorkBuddy the AI produces a login link you open in any browser. For Trae / Qoder, export the credential from the client and press Paste.",
			authSignedIn: "signed in",
			authSignedOut: "signed out",
			authNoTarget: "This channel's credential path is unknown (its env var is unset); use the export script or change compose",
			authManagedCodearts: "Sign in and manage accounts in the CodeArts tab",
			authManagedClient: "Read from the local client; sign in there, nothing to paste",
			authManagedDoubao: "Sign in from the Channels tab; nothing to paste",
			authManagedNone: "Anonymous endpoint, no key needed",
			authSave: "Save",
			authSaving: "Writing…",
			authSaved: "Saved",
			authPaste: "Paste",
			authCollapse: "Collapse",
			authMigrate: "Credentials live in connect-auth/ (0600, never in settings); applies within 30s of writing",
			channelDisabled: "disabled",
			channelDisable: "Disable",
			channelEnable: "Enable",
			authAdd: "Add",
			authDelete: "Delete",
			authConfirmDelete: "Confirm delete",
			authSlotHint: "Paste a credential to use this slot",
			authDeleteWarn: "Delete removes this slot's credential file. Not reversible, but you can paste it again anytime.",
			authSectionActive: "Configured",
			authSectionIdle: "Idle slots",
			authAddChannel: "Add channel",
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
			authCustomHint: "URL + path makes the real POST target (default /chat/completions). After creating the slot, paste the API key below — it is sent verbatim as Authorization: Bearer. The route loads on save. Check the pool model list.",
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
			checkinVerificationIncomplete: "Verification incomplete. Retry or claim in Raccoon.",
			checkinUnsupported: "not applicable",
			checkinUnavailable: "no campaign",
			checkinUnknown: "check-in state unknown",
			checkinBusy: "Checking…",
			checkinRetry: "Retry",
			checkinAll: "Check in all ({count})",
			checkinAllBusy: "Checking in…",
			checkinAllNone: "Nothing to claim",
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
		/* ── 公共基础：侧栏入口、弹层骨架、按钮、页签与通知条 ── */
		'.dcp-side{position:relative;display:flex;align-items:center;gap:var(--dsh-sidebar-label-gap,6px);width:100%;min-height:32px;box-sizing:border-box;padding:5px calc(var(--dsh-sidebar-row-padding,12px) - var(--dsh-sidebar-paint-inset,3px));border:0;border-inline:var(--dsh-sidebar-paint-inset,3px) solid transparent;border-radius:var(--dsw-radius-md,12px);background:transparent;background-clip:padding-box;color:var(--cp-text-1);font:inherit;line-height:22px;text-align:left;cursor:pointer}',
		'.dcp-side:hover,.dcp-side[aria-expanded="true"]{background-color:var(--cp-hover)}',
		'.dcp-side__ico{display:inline-flex;flex:none;width:16px;height:16px;align-items:center;justify-content:center}',
		'.dcp-side__label{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-side__value{flex:none;font-size:var(--cp-size-body,12px);font-variant-numeric:tabular-nums;color:var(--cp-text-2)}',
		'.dcp-side__value--off{color:var(--cp-text-2)}',
		'.dcp-side__dot{flex:none;width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--cp-text-3)}',
		'.dcp-side__dot--warn{background:var(--cp-warn-bar)}',
		'.dcp-side--rail{justify-content:center;padding:5px 0}',
		'.dcp-side--rail .dcp-side__dot{position:absolute;top:6px;right:6px}',

		'.dcp-pop{position:fixed;z-index:9999;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;border-radius:var(--cp-radius-panel,16px);border:1px solid var(--cp-border-2);background:var(--cp-bg-1,#fff);color:var(--cp-text-1);font-family:var(--cp-font);font-size:13px;line-height:1.45;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}',
		'.dcp-pop:focus{outline:none}',
		'.dcp-pop-inner{display:flex;flex-direction:column;min-height:0;height:100%}',
		'.dcp-head{display:flex;align-items:center;gap:6px;flex:none;padding:11px 10px 9px 16px;border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-head__ico{display:inline-flex;flex:none;color:var(--cp-text-2)}',
		'.dcp-head__title{flex:none;font-size:var(--cp-size-title,14px);font-weight:600}',
		'.dcp-head__state{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',
		'.dcp-body{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 16px 16px;overscroll-behavior:contain}',

		'.dcp-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:28px;box-sizing:border-box;padding:4px 10px;border:1px solid var(--cp-border-1);border-radius:var(--cp-radius-control,8px);background:transparent;color:var(--cp-text-1);font:inherit;font-size:var(--cp-size-body,12px);line-height:18px;white-space:nowrap;cursor:pointer}',
		'.dcp-btn:hover:not(:disabled){background:var(--cp-hover)}',
		'.dcp-btn:disabled{opacity:.5;cursor:default}',
		'.dcp-btn--solid{border-color:transparent;background:var(--cp-brand-solid);color:var(--cp-brand-fg);font-weight:500}',
		'.dcp-btn--solid:hover:not(:disabled){background:var(--cp-brand-solid-hover)}',
		'.dcp-btn--ghost{border-color:transparent;color:var(--cp-text-2)}',
		'.dcp-btn--ghost:hover:not(:disabled){color:var(--cp-text-1)}',
		'.dcp-btn--on{border-color:transparent;background:var(--cp-bg-3)}',
		'.dcp-btn--sm{min-height:24px;padding:2px 8px}',
		'.dcp-btn--mono{min-width:0;max-width:100%;flex:0 1 auto;font-family:var(--cp-mono);font-size:var(--cp-size-caption,11px);overflow-wrap:anywhere;white-space:normal;text-align:left}',
		'.dcp-btn--end{margin-left:auto}',
		'.dcp-iconbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--cp-radius-control,8px);background:transparent;color:var(--cp-text-2);cursor:pointer}',
		'.dcp-iconbtn:hover:not(:disabled){background:var(--cp-hover);color:var(--cp-text-1)}',
		'.dcp-iconbtn:disabled{cursor:default}',
		'.dcp-iconbtn--sm{width:20px;height:20px;border-radius:6px}',
		'.dcp-copy--ok{color:var(--cp-ok)}',
		'.dcp-expand[aria-pressed="true"]{background:var(--cp-bg-3);color:var(--cp-text-1)}',
		'.dcp-chev{flex:none;color:var(--cp-text-3);transition:transform .15s var(--cp-ease)}',
		'.dcp-chev--open{transform:rotate(90deg)}',

		'.dcp-tabs,.dcp-segs{display:flex;gap:2px;flex:none;padding:3px;border-radius:10px;background:var(--cp-bg-2);max-width:100%;box-sizing:border-box}',
		'.dcp-tabs{margin:10px 16px 6px}',
		'.dcp-tab,.dcp-seg{flex:1;min-width:0;display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:28px;padding:3px 10px;border:0;border-radius:7px;background:transparent;color:var(--cp-text-2);font:inherit;font-weight:500;line-height:20px;white-space:nowrap;cursor:pointer}',
		'.dcp-seg{flex:none;min-height:24px;padding:2px 10px;font-size:var(--cp-size-body,12px)}',
		'.dcp-tab:hover,.dcp-seg:hover{color:var(--cp-text-1)}',
		'.dcp-tab--on,.dcp-seg--on{background:var(--cp-raised);color:var(--cp-text-1);box-shadow:0 0 0 .5px var(--cp-border-1),0 1px 3px rgba(0,0,0,.06)}',
		'.dcp-tab svg,.dcp-sec__title svg,.dcp-jump svg,.dcp-btn svg,.dcp-search svg{flex:none}',
		'.dcp-dot{flex:none;width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--cp-warn-bar)}',
		'.dcp-dot--err{background:var(--cp-err-bar)}',

		'.dcp-live{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 16px 8px;padding:6px 6px 6px 10px;border-radius:var(--cp-radius-control,8px);font-size:var(--cp-size-body,12px);color:var(--cp-warn);background:var(--cp-warn-soft);overflow-wrap:anywhere}',
		'.dcp-live--err{color:var(--cp-err);background:var(--cp-err-soft)}',
		'.dcp-live--sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}',
		'.dcp-toast{flex:none;position:relative;display:flex;align-items:center;gap:8px;margin:0 12px 10px;max-width:calc(100% - 24px);box-sizing:border-box;padding:7px 7px 7px 12px;border-radius:10px;border:1px solid var(--cp-border-2);background:var(--cp-raised);box-shadow:var(--dsw-shadow-lv1,0 4px 14px rgba(0,0,0,.12));font-size:var(--cp-size-body,12px)}',
		'.dcp-toast__text{flex:1;min-width:0;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow-wrap:anywhere}',
		'.dcp-toast .dcp-dot{background:var(--cp-ok-bar)}',
		'.dcp-toast--err .dcp-dot{background:var(--cp-err-bar)}',

		'.dcp-sec{margin-top:20px}',
		'.dcp-sec:first-child{margin-top:0}',
		'.dcp-sec__head{display:flex;align-items:baseline;gap:4px 8px;margin-bottom:4px;flex-wrap:wrap;min-height:24px}',
		'.dcp-sec__head .dcp-btn--end{margin-right:0}',
		'.dcp-sec__title{flex:none;margin:0;display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;line-height:20px;color:var(--cp-text-1)}',
		'.dcp-sec__note{min-width:0;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',
		'.dcp-tag{flex:none;display:inline-flex;align-items:center;gap:3px;padding:0 6px;border-radius:999px;corner-shape:round;font-size:var(--cp-size-caption,11px);line-height:18px;white-space:nowrap;background:var(--cp-bg-3);color:var(--cp-text-2)}',
		'.dcp-tag--accent{background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-tag--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-tag--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		'.dcp-tag--err{background:var(--cp-err-soft);color:var(--cp-err)}',
		'.dcp-tag .dcp-warn{color:inherit}',
		'.dcp-warn{color:var(--cp-warn)}',
		'.dcp-err{color:var(--cp-err)}',
		'.dcp-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:22px 14px;border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2);font-size:var(--cp-size-body,12px);color:var(--cp-text-3);text-align:center}',
		'.dcp-skeleton{display:grid;gap:12px;color:var(--cp-text-3);font-size:var(--cp-size-body,12px)}',
		'.dcp-skeleton__line{display:block;height:36px;border-radius:var(--cp-radius-control,8px);background:var(--cp-bg-2)}',
		'.dcp-skeleton__line:first-of-type{height:72px}',
		'.dcp-skeleton__line:last-child{width:70%}',

		/* ── 视图 1：overview-view（余额卡、扣费分布条、快捷跳转与提醒区）── */
		'.dcp-total{padding:14px 16px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2)}',
		'.dcp-balance{display:flex;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;gap:10px 12px}',
		'.dcp-balance__figure{min-width:0}',
		'.dcp-total__label{font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}',
		'.dcp-total__main{display:flex;align-items:baseline;gap:4px 6px;flex-wrap:wrap;margin-top:2px}',
		'.dcp-total__value{font-size:30px;font-weight:650;line-height:36px;letter-spacing:-.025em;font-variant-numeric:tabular-nums;color:var(--cp-text-1)}',
		'.dcp-total__value--text{font-size:20px;font-weight:600;line-height:28px;letter-spacing:0}',
		'.dcp-total__value--off{color:var(--cp-text-3)}',
		'.dcp-total__unit{font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		'.dcp-total__sub{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:6px;font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}',
		'.dcp-actions{display:flex;align-items:center;gap:8px;margin-top:12px;flex-wrap:wrap}',
		'.dcp-total .dcp-actions{margin-top:0}',
		'.dcp-actions .dcp-btn--end{margin-right:0}',
		'.dcp-dist{display:flex;align-items:center;gap:2px;height:18px;margin-top:12px}',
		'.dcp-dist__seg{display:block;padding:0;border:0;appearance:none;height:9px;min-width:6px;box-sizing:border-box;border-radius:3px;cursor:pointer;transition:height .15s var(--cp-ease),width .4s var(--cp-ease)}',
		'.dcp-dist__seg:hover,.dcp-dist__seg:focus-visible,.dcp-dist__seg--open{height:14px}',
		'.dcp-dist__seg:first-child{border-top-left-radius:5px;border-bottom-left-radius:5px}',
		'.dcp-dist__seg:last-child{border-top-right-radius:5px;border-bottom-right-radius:5px}',
		'.dcp-dist__note{margin-top:4px;min-height:16px;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-seq--1{background:var(--cp-seq-1);color:var(--cp-seq-1-fg)}',
		'.dcp-seq--2{background:var(--cp-seq-2);color:var(--cp-seq-2-fg)}',
		'.dcp-seq--3{background:var(--cp-seq-3);color:var(--cp-seq-3-fg)}',
		'.dcp-seq--4{background:var(--cp-seq-4);color:var(--cp-seq-4-fg)}',
		'.dcp-seq--5{background:var(--cp-seq-5);color:var(--cp-seq-5-fg)}',
		'.dcp-seq--0{background:var(--cp-bg-3);color:var(--cp-text-2)}',
		'.dcp-meta{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0;padding-top:10px;border-top:1px solid var(--cp-border-2);font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-jump{display:inline-flex;align-items:center;gap:5px;min-height:26px;padding:2px 9px;border:1px solid var(--cp-border-2);border-radius:999px;background:var(--cp-bg-1);color:var(--cp-text-2);font:inherit;font-size:var(--cp-size-caption,11px);font-weight:500;font-variant-numeric:tabular-nums;cursor:pointer;transition:background-color .15s var(--cp-ease),border-color .15s var(--cp-ease),color .15s var(--cp-ease)}',
		'.dcp-jump:hover:not(:disabled){border-color:var(--cp-brand-border);background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-jump:disabled{opacity:.48;cursor:default}',
		'.dcp-attn{margin-top:16px;padding:4px 6px 4px 12px;border-radius:10px;border:1px solid var(--cp-warn-border);background:color-mix(in srgb,var(--cp-warn-soft) 45%,transparent)}',
		'.dcp-attn__row{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;min-height:32px;padding:5px 0}',
		'.dcp-attn__name{flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500}',
		'.dcp-attn__text{flex:1 1 140px;min-width:0;white-space:normal;overflow-wrap:anywhere;font-size:var(--cp-size-body,12px);color:var(--cp-warn);font-variant-numeric:tabular-nums}',
		'.dcp-attn__actions{flex:none;display:inline-flex;align-items:center;gap:6px;margin-left:auto}',
		'.dcp-attn__foot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px}',
		'.dcp-attn .dcp-btn--ghost{margin-left:0}',

		/* ── 视图 2：checkin-view（签到回执与安全验证弹层）── */
		'.dcp-verify{position:absolute;inset:0;z-index:4;display:flex;flex-direction:column;overflow:auto;background:var(--cp-bg-1,#fff)}',
		'.dcp-verify .dcp-head{justify-content:space-between;flex-wrap:wrap}',
		'.dcp-verify__hint{padding:0 16px 12px;color:var(--cp-text-2);line-height:1.6}',
		'.dcp-verify iframe{border:0;width:100%;flex:1 0 360px;min-height:360px}',
		'.dcp-receipt{margin-top:12px;padding:2px 12px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2)}',
		'.dcp-receipt summary{display:flex;align-items:center;gap:6px;min-height:36px;font-size:var(--cp-size-body,12px);font-weight:500;color:var(--cp-text-1);list-style:none;cursor:pointer}',
		'.dcp-receipt summary::-webkit-details-marker{display:none}',
		'.dcp-receipt summary .dcp-chev{margin-left:auto}',
		'.dcp-receipt[open] summary .dcp-chev{transform:rotate(90deg)}',
		'.dcp-receipt__row{display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--cp-border-2);font-size:var(--cp-size-body,12px)}',
		'.dcp-receipt__note{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',

		/* ── 视图 3：credits-view（代金券、到期条与积分包列表）── */
		'.dcp-card{margin-top:12px;padding:10px 12px;border-radius:10px;border:1px solid transparent;background:var(--cp-bg-2)}',
		'.dcp-card__head{display:flex;align-items:baseline;justify-content:space-between;gap:8px}',
		'.dcp-card__title{min-width:0;font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}',
		'.dcp-card__value{font-size:14px;font-weight:600;font-variant-numeric:tabular-nums}',
		'.dcp-card__sub{font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-card__row{display:flex;align-items:baseline;gap:8px;margin-top:4px;font-size:var(--cp-size-caption,11px);color:var(--cp-text-2)}',
		'.dcp-card__rowname{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-meter{height:4px;margin:6px 0;border-radius:2px;background:var(--cp-brand-soft);overflow:hidden}',
		'.dcp-meter__fill{height:100%;border-radius:2px;background:var(--cp-brand)}',
		'.dcp-voucher{padding:0;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2);overflow:hidden}',
		'.dcp-voucher .dcp-card__head{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:10px 12px;border:0;background:transparent;color:var(--cp-text-1);font:inherit;text-align:left;cursor:pointer}',
		'.dcp-voucher .dcp-card__head:hover{background:var(--cp-hover)}',
		'.dcp-voucher .dcp-card__title{flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--cp-text-2)}',
		'.dcp-voucher .dcp-meter{display:block;flex:1 1 56px;min-width:36px;margin:0}',
		'.dcp-voucher .dcp-meter__fill{display:block}',
		'.dcp-voucher .dcp-card__value{flex:none;margin-left:auto;font-size:13px;font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums}',
		'.dcp-voucher__detail{padding:0 12px 10px;border-top:1px solid var(--cp-border-2)}',
		'.dcp-voucher__detail .dcp-card__sub{padding-top:8px}',
		'.dcp-expbar__chip{display:flex;align-items:baseline;gap:8px;width:100%;box-sizing:border-box;padding:7px 0;border:0;border-bottom:1px solid var(--cp-border-2);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
		'.dcp-expbar__chip:last-child{border-bottom:0}',
		'.dcp-expbar__chip:hover .dcp-expbar__name{color:var(--cp-brand)}',
		'.dcp-expbar__name{flex:1 1 72px;min-width:56px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-expbar__amount{flex:none;font-size:var(--cp-size-body,12px);color:var(--cp-text-2);font-variant-numeric:tabular-nums}',
		'.dcp-expbar__time{flex:none;display:flex;align-items:baseline;gap:6px;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-expbar__relative{font-size:var(--cp-size-body,12px);color:var(--cp-text-1)}',
		'.dcp-expbar__chip--soon .dcp-expbar__relative{color:var(--cp-warn);font-weight:600}',
		'.dcp-pack-list{padding:2px 12px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2)}',
		'.dcp-row{display:flex;align-items:baseline;gap:8px;padding:7px 0;border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-row:last-child{border-bottom:0}',
		'.dcp-row--zero{color:var(--cp-text-3)}',
		'.dcp-row .dcp-tag{align-self:center}',
		'.dcp-row__name{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500}',
		'.dcp-row__num{flex:none;font-weight:500;font-variant-numeric:tabular-nums}',
		'.dcp-row__num--off{font-weight:400;color:var(--cp-text-3)}',
		'.dcp-row__of{font-weight:400;color:var(--cp-text-3)}',
		'.dcp-expiry{flex:0 0 96px;text-align:right;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-more{width:100%;margin-top:4px;padding:6px;border:0;border-radius:var(--cp-radius-control,8px);background:transparent;color:var(--cp-text-2);font:inherit;font-size:var(--cp-size-body,12px);cursor:pointer}',
		'.dcp-more:hover{background:var(--cp-hover)}',

		/* ── 视图 4：route-search（搜索框、路由列表与模型库）── */
		'.dcp-tools{margin-bottom:6px}',
		'.dcp-result-count{display:inline-flex;align-items:center;min-height:18px;padding:0 6px;border-radius:999px;background:var(--cp-bg-3);font-size:var(--cp-size-caption,11px);font-weight:500;line-height:18px;color:var(--cp-text-2);font-variant-numeric:tabular-nums}',
		'.dcp-filterbar{display:flex;align-items:center;gap:8px;margin:8px 0;flex-wrap:wrap}',
		'.dcp-input{flex:1;min-width:120px;box-sizing:border-box;min-height:32px;padding:5px 10px;border:1px solid var(--cp-border-1);border-radius:var(--cp-radius-control,8px);background:transparent;color:inherit;font:inherit;font-size:13px}',
		'.dcp-input::placeholder{color:var(--cp-text-3)}',
		'.dcp-input:disabled{opacity:.6}',
		'.dcp-search{position:relative;flex:1 1 160px;min-width:120px;display:flex;align-items:center}',
		'.dcp-search svg{position:absolute;left:10px;color:var(--cp-text-3);pointer-events:none}',
		'.dcp-search .dcp-input{width:100%;min-width:0;padding-left:32px;padding-right:28px;background:var(--cp-bg-2);border-color:var(--cp-border-2)}',
		'.dcp-search .dcp-input:focus{background:var(--cp-bg-1);border-color:var(--cp-brand-border)}',
		'.dcp-search kbd{position:absolute;right:8px;min-width:18px;height:18px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;padding:0 4px;border:1px solid var(--cp-border-2);border-radius:4px;background:var(--cp-bg-1);font-family:var(--cp-mono);font-size:10px;line-height:1;color:var(--cp-text-3);pointer-events:none}',
		'.dcp-search:focus-within kbd{opacity:0}',
		'.dcp-route-card{border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-route-card:last-child{border-bottom:0}',
		'.dcp-route-card__top{display:flex;align-items:flex-start;gap:10px;width:100%;box-sizing:border-box;padding:8px 0;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
		'.dcp-route-card__top:hover .dcp-row__name{color:var(--cp-brand)}',
		'.dcp-route-card__top .dcp-chev{margin-top:3px}',
		'.dcp-seq{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:5px;font-size:var(--cp-size-caption,11px);font-weight:600;line-height:1;font-variant-numeric:tabular-nums}',
		'.dcp-route-card__main{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}',
		'.dcp-route-card__line{display:flex;align-items:baseline;gap:8px;min-width:0}',
		'.dcp-route-card__bar{display:block;height:2px;margin-top:2px;border-radius:999px;background:var(--cp-bg-3);overflow:hidden}',
		'.dcp-route-card__barfill{display:block;height:100%;border-radius:999px;background:var(--cp-brand)}',
		'.dcp-route-card__barfill--warn{background:var(--cp-warn-bar,var(--cp-warn))}',
		'.dcp-route-card__info{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;font-size:var(--cp-size-caption,11px);line-height:18px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-route-card__error{font-size:var(--cp-size-caption,11px);color:var(--cp-err);overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}',
		'.dcp-route-card__error.dcp-warn{color:var(--cp-warn)}',
		'.dcp-route-card__detail{display:flex;flex-wrap:wrap;gap:4px 12px;margin:0 0 10px 28px;padding:10px 12px;border-radius:10px;background:var(--cp-bg-2);font-size:var(--cp-size-body,12px);color:var(--cp-text-2);overflow-wrap:anywhere}',
		'.dcp-route-card__wide{flex-basis:100%}',
		'.dcp-route-card__actions{display:flex;gap:8px;flex-wrap:wrap;flex-basis:100%;margin-top:4px}',
		'.dcp-route-card__id{font-family:var(--cp-mono)}',
		'.dcp-offers{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 8px;margin:4px 0 12px;padding:9px 10px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2);font-size:var(--cp-size-body,12px)}',
		'.dcp-offers__label{flex-basis:100%;color:var(--cp-text-2);font-size:var(--cp-size-caption,11px);font-weight:500}',
		'.dcp-offers__chip{display:inline-flex;align-items:baseline;gap:5px;padding:3px 9px;border:1px solid var(--cp-border-2);border-radius:999px;background:var(--cp-bg-1);color:var(--cp-text-1);font:inherit;font-size:var(--cp-size-body,12px);font-weight:500;cursor:pointer;transition:background-color .15s var(--cp-ease),border-color .15s var(--cp-ease)}',
		'.dcp-offers__chip:hover{border-color:var(--cp-ok-border);background:var(--cp-ok-soft)}',
		'.dcp-offers__sub{font-size:var(--cp-size-caption,11px);font-weight:400;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-lib__item{border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-lib__item:last-child{border-bottom:0}',
		'.dcp-model-line{display:flex;align-items:center;gap:4px}',
		'.dcp-model-line .dcp-lib__row{flex:1;min-width:0}',
		'.dcp-lib__row{display:flex;align-items:center;gap:10px;width:100%;box-sizing:border-box;min-height:36px;padding:6px 0;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
		'.dcp-lib__row:hover .dcp-lib__name{color:var(--cp-brand)}',
		'.dcp-lib__rank{flex:none;width:18px;text-align:right;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-lib__main{flex:1;min-width:0}',
		'.dcp-lib__name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500}',
		'.dcp-lib__src{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',
		'.dcp-lib__tags{flex:none;display:flex;align-items:center;gap:8px}',
		'.dcp-lib__rate{min-width:36px;text-align:right;font-size:var(--cp-size-body,12px);color:var(--cp-text-2);font-variant-numeric:tabular-nums}',
		'.dcp-lib__effort{padding:0 6px;border-radius:999px;corner-shape:round;font-size:var(--cp-size-caption,11px);line-height:18px;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-copy-id{opacity:.45;transition:opacity .15s var(--cp-ease),background-color .15s var(--cp-ease),color .15s var(--cp-ease)}',
		'.dcp-model-line:hover .dcp-copy-id,.dcp-copy-id:focus-visible{opacity:1}',
		'.dcp-lib__sub{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 0 10px 28px;padding:10px 12px;border-radius:10px;background:var(--cp-bg-2);font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}',
		'.dcp-lib__subhead{flex-basis:100%}',
		'.dcp-lib__chip{padding:1px 8px;border:0;border-radius:6px;background:var(--cp-bg-1);box-shadow:inset 0 0 0 1px var(--cp-border-2);color:var(--cp-text-1);font:inherit;font-size:var(--cp-size-body,12px);line-height:20px;text-align:left;font-variant-numeric:tabular-nums}',
		'.dcp-lib__chip--latch{box-shadow:inset 0 0 0 1px var(--cp-brand-border);color:var(--cp-brand)}',
		'.dcp-lib__chip--off{background:transparent;color:var(--cp-text-3)}',
		'.dcp-lib__chip--go{cursor:pointer;transition:box-shadow .15s var(--cp-ease),color .15s var(--cp-ease)}',
		'.dcp-lib__chip--go:hover{box-shadow:inset 0 0 0 1px var(--cp-brand-border);color:var(--cp-brand)}',
		'.dcp-lib__foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-basis:100%;margin-top:2px}',

		/* ── 视图 5：settings-view（偏好开关、保存反馈与添加路由抽屉）── */
		'.dcp-detail__tabs{margin-bottom:14px}',
		'.dcp-detail__tabs .dcp-seg{flex:1}',
		'.dcp-prefs-grid{display:flex;flex-direction:column;gap:14px}',
		'.dcp-prefs-grid .dcp-sec{margin-top:0}',
		'.dcp-preferences{padding:2px 12px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2)}',
		'.dcp-switch{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;padding:9px 0;border:0;border-bottom:1px solid var(--cp-border-2);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
		'.dcp-switch:last-child{border-bottom:0}',
		'.dcp-switch:disabled{opacity:.55;cursor:default}',
		'.dcp-switch[aria-busy="true"]:disabled{opacity:1}',
		'.dcp-switch__text{flex:1;min-width:0}',
		'.dcp-switch__label{display:block;font-weight:500}',
		'.dcp-switch__hint{display:block;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		'.dcp-switch__track{flex:none;position:relative;width:36px;height:20px;border-radius:999px;corner-shape:round;background:var(--cp-border-1);transition:background-color .15s var(--cp-ease)}',
		'.dcp-switch:hover:not(:disabled) .dcp-switch__track{box-shadow:0 0 0 3px var(--cp-hover)}',
		'.dcp-switch__track--on{background:var(--cp-brand-solid)}',
		'.dcp-switch__knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;corner-shape:round;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.20);transition:transform .15s var(--cp-ease)}',
		'.dcp-switch__track--on .dcp-switch__knob{transform:translateX(16px);background:var(--cp-brand-fg)}',
		'.dcp-pref-feedback{margin-left:auto;display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--cp-text-3);font-size:var(--cp-size-body,12px)}',
		'.dcp-pref-feedback--err{margin-left:0;flex-basis:100%;color:var(--cp-err);overflow-wrap:anywhere}',
		'.dcp-note{margin-top:16px;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',

		'.dcp-add{margin-top:12px;padding:12px;border-radius:10px;background:var(--cp-bg-2)}',
		'.dcp-setup{display:grid;gap:9px;padding:4px 2px 12px;margin-bottom:10px;border-bottom:1px solid var(--cp-border-1);overflow-wrap:anywhere}',
		'.dcp-setup__head,.dcp-setup__step{display:flex;align-items:flex-start;gap:8px;line-height:1.55}',
		'.dcp-setup__head{align-items:center;flex-wrap:wrap}',
		'.dcp-setup__head strong{flex:1;min-width:8em}',
		'.dcp-setup__num,.dcp-setup__done{display:grid;place-items:center;flex:0 0 20px;height:20px;border-radius:50%;font-size:12px;color:var(--cp-text-2);background:var(--cp-hover)}',
		'.dcp-setup__done{color:var(--cp-ok);background:var(--cp-ok-soft)}',
		'.dcp-setup .dcp-btn{justify-self:start}',
		'.dcp-add__tabs{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0}',
		'.dcp-add__tab{min-height:26px;padding:3px 8px;border:1px solid var(--cp-border-1);border-radius:999px;corner-shape:round;background:transparent;color:var(--cp-text-2);font:inherit;font-size:var(--cp-size-body,12px);line-height:18px;cursor:pointer}',
		'.dcp-add__tab:hover{background:var(--cp-hover);color:var(--cp-text-1)}',
		'.dcp-add__tab--on{border-color:var(--cp-text-1);color:var(--cp-text-1);font-weight:500}',
		'.dcp-add__hint{font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		'.dcp-add__slot{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;padding:7px 0;border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-add__slot:last-child{border-bottom:0}',
		'.dcp-add__name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}',
		'.dcp-add__acc{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		'.dcp-add__form{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
		'.dcp-add__form .dcp-input{flex:0 0 auto;width:100%}',
		'.dcp-add__form .dcp-input[aria-invalid="true"]{border-color:var(--cp-err)}',
		'.dcp-add__form .dcp-model-list{min-height:56px;resize:vertical;font-family:var(--cp-mono);font-size:var(--cp-size-body,12px)}',
		'.dcp-add__form .dcp-btn{align-self:flex-start}',
		'.dcp-add__row{display:flex;gap:8px;align-items:center;margin-top:8px}',
		'.dcp-add__slot .dcp-add__row{flex-basis:100%;margin-top:0}',
		'.dcp-add__row .dcp-input{flex:1 1 auto;min-width:0}',
		'.dcp-add__row .dcp-btn{min-height:32px}',
		'.dcp-add__msg{margin-top:8px;padding:7px 10px;border-radius:var(--cp-radius-control,8px);font-size:var(--cp-size-body,12px);overflow-wrap:anywhere}',
		'.dcp-add__msg--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-add__msg--err{background:var(--cp-err-soft);color:var(--cp-err)}',

		/* ── 视图 6：usage-view（14 天趋势图、平台明细表、预测与健康度）── */
		'.dcp-usage{container-type:inline-size;font-variant-numeric:tabular-nums}',
		'.dcp-usage .dcp-segs{min-width:0;max-width:100%;box-sizing:border-box}',
		'.dcp-usage .dcp-seg{min-height:26px;padding-inline:clamp(5px,1.9cqi,11px);font-size:clamp(11px,2.7cqi,12px)}',
		'.dcp-usage .dcp-seg:disabled{cursor:default;opacity:.45}',
		'.dcp-usage .dcp-sec__head{align-items:center}',
		'.dcp-usage .dcp-empty{background:var(--cp-bg-2);padding:16px 12px;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		'.dcp-usage__muted{font-size:var(--cp-size-body,12px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__bar{display:flex;align-items:center;gap:4px 8px;flex-wrap:wrap}',
		'.dcp-usage__range{margin-left:auto;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__grid{display:flex;flex-wrap:wrap;gap:14px;margin-top:12px;padding:13px 14px;border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2)}',
		'.dcp-usage__pair{flex:1 1 205px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;min-width:0}',
		'.dcp-usage__stat{min-width:0}',
		'.dcp-usage__stat-label{font-size:var(--cp-size-body,12px);color:var(--cp-text-2)}',
		'.dcp-usage__stat-value{font-size:clamp(18px,4cqi,21px);font-weight:650;line-height:1.35;letter-spacing:-.02em;margin:3px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-usage__stat-sub{font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums;line-height:1.4;overflow-wrap:anywhere}',
		'.dcp-usage__pair:first-child .dcp-usage__stat:first-child .dcp-usage__stat-value{color:var(--cp-brand)}',
		'.dcp-usage__warn{margin-top:12px;padding:8px 12px;border-radius:var(--cp-radius-control,8px);background:var(--cp-warn-soft);color:var(--cp-warn);font-size:var(--cp-size-body,12px)}',
		'.dcp-usage__chart .dcp-segs{margin-inline-start:auto}',
		'.dcp-usage__chart .dcp-seg{font-size:var(--cp-size-caption,11px);padding-inline:clamp(5px,1.65cqi,10px);min-height:22px}',
		'.dcp-usage__trend{display:flex;align-items:flex-end;gap:0;height:88px;margin-top:12px;border-bottom:1px solid var(--cp-border-2);background:linear-gradient(to bottom,var(--cp-border-2) 1px,transparent 1px) 0 0/100% 33.333%}',
		'.dcp-usage__trend-col{flex:1;min-width:0;height:100%;display:flex;align-items:flex-end;justify-content:center;padding:0;border:0;border-radius:4px 4px 0 0;background:transparent;color:var(--cp-brand);cursor:pointer}',
		'.dcp-usage__trend-bar{width:66%;max-width:26px;min-height:3px;border-radius:4px 4px 0 0;background:color-mix(in srgb,var(--cp-seq-3) 65%,var(--cp-bg-1))}',
		'.dcp-usage__trend:hover .dcp-usage__trend-bar{opacity:.8}',
		'.dcp-usage__trend-col--active{background:var(--cp-brand-soft)}',
		'.dcp-usage__trend .dcp-usage__trend-col--active .dcp-usage__trend-bar{background:var(--cp-brand);opacity:1}',
		'.dcp-usage__trend-labels{display:grid;margin-top:5px;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__trend-labels span{white-space:nowrap;justify-self:center}',
		'.dcp-usage__trend-labels span:first-child{justify-self:start}',
		'.dcp-usage__trend-labels span:last-child{justify-self:end}',
		'.dcp-usage__trend-readout{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 8px;padding:8px 0;margin-top:2px;color:var(--cp-text-3);font-size:clamp(11px,2.6cqi,12px);font-variant-numeric:tabular-nums}',
		'.dcp-usage__trend-readout strong{font-weight:600;color:var(--cp-text-1)}',
		'.dcp-usage__trend-readout time,.dcp-usage__selected,.dcp-usage__selected strong{color:var(--cp-brand);font-weight:600}',
		'.dcp-plat__row{display:grid;grid-template-columns:minmax(0,1fr) 15% 16% 16% 16%;align-items:center;gap:0 clamp(3px,1.3cqi,8px);padding:6px 0;border-bottom:0;font-size:clamp(11px,2.7cqi,12px);font-variant-numeric:tabular-nums}',
		'.dcp-plat__row--head{padding:0 0 3px;border-bottom:1px solid var(--cp-border-2);font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',
		'.dcp-usage [role=rowgroup]:not(:last-child){border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-plat__num{overflow:hidden;text-align:right;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-plat__name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:500}',
		'.dcp-plat__credits{display:block}',
		'.dcp-plat__data{position:relative}',
		'.dcp-plat__data:hover,.dcp-plat__data:focus-within{background:var(--cp-bg-2)}',
		'.dcp-plat__sort,.dcp-plat__toggle{display:flex;align-items:center;gap:2px;width:100%;min-height:25px;padding:0;border:0;border-radius:4px;color:inherit;font:inherit;background:none;cursor:pointer}',
		'.dcp-plat__sort{justify-content:flex-end;white-space:normal;overflow-wrap:anywhere}',
		'.dcp-plat__sort svg{flex:none}',
		'.dcp-plat__sort:hover,.dcp-plat__toggle:hover,.dcp-plat__toggle[aria-expanded=true],.dcp-usage [aria-sort=ascending],.dcp-usage [aria-sort=descending]{color:var(--cp-brand)}',
		'.dcp-plat__toggle span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
		'.dcp-plat__toggle:after{content:"";position:absolute;inset:0}',
		'.dcp-plat__bar{grid-column:1 / -1;height:3px;margin:3px 0 2px;border-radius:2px;background:var(--cp-bg-3);overflow:hidden}',
		'.dcp-plat__fill{height:100%;border-radius:2px;background:var(--cp-seq-3)}',
		'.dcp-plat__details{padding:10px 12px;margin-bottom:6px;border-radius:var(--cp-radius-control,8px);color:var(--cp-text-2);font-size:var(--cp-size-body,12px);line-height:1.65;background:var(--cp-bg-2);overflow-wrap:anywhere}',
		'.dcp-plat__details strong{color:var(--cp-text-1)}',
		'.dcp-plat__breakdown{margin-top:8px;padding-top:6px;border-top:1px solid var(--cp-border-2)}',
		'.dcp-plat__model{display:grid;grid-template-columns:minmax(0,1fr) minmax(45px,16%) minmax(72px,25%);gap:8px;align-items:start;padding:2px 0}',
		'.dcp-plat__model:first-child{font-size:var(--cp-size-caption,11px);color:var(--cp-text-3)}',
		'.dcp-plat__model span:not(:first-child){text-align:right}',
		'.dcp-forecast{margin-top:20px;margin-bottom:20px;padding:12px 14px;border-radius:var(--cp-radius-card,12px);border:1px solid var(--cp-border-2)}',
		'.dcp-forecast__heading{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:4px 12px;margin-bottom:4px}',
		'.dcp-forecast__value{font-size:18px;font-weight:600;line-height:24px;letter-spacing:-.01em}',
		'.dcp-forecast__tags{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}',
		'.dcp-forecast details{margin-top:8px}',
		'.dcp-forecast summary{width:max-content;max-width:100%;border-radius:6px;font-size:var(--cp-size-body,12px);line-height:24px;color:var(--cp-brand);cursor:pointer}',
		'.dcp-forecast summary:hover{color:var(--cp-text-1)}',
		'.dcp-forecast__row{padding:8px 0;border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-forecast__row:last-child{border-bottom:0}',
		'.dcp-forecast details>.dcp-usage__muted{margin-top:8px}',
		'.dcp-health__row{display:flex;align-items:center;gap:clamp(4px,1.7cqi,9px);padding:5px 0;border-bottom:1px solid var(--cp-border-2);font-size:clamp(11px,2.7cqi,12px)}',
		'.dcp-health__row:last-child{border-bottom:0}',
		'.dcp-health__row .dcp-plat__name{flex:1 1 80px;min-width:0}',
		'.dcp-health__rate{flex:0 0 clamp(74px,30cqi,152px);overflow:hidden;text-align:right;text-overflow:ellipsis;white-space:normal;overflow-wrap:anywhere;font-size:var(--cp-size-caption,11px);color:var(--cp-text-2);font-variant-numeric:tabular-nums}',
		'.dcp-health__days{display:flex;gap:2px;flex:none}',
		'.dcp-health__head .dcp-plat__name,.dcp-health__head .dcp-health__rate{font-size:var(--cp-size-caption,11px);font-weight:400;color:var(--cp-text-3)}',
		'.dcp-health__head .dcp-health__days span{width:clamp(13px,4.8cqi,22px);text-align:center;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-health__day{width:clamp(13px,4.8cqi,22px);height:20px;line-height:20px;text-align:center;border-radius:5px;font-size:var(--cp-size-caption,11px);font-weight:600}',
		'.dcp-health__day--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-health__day--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		'.dcp-health__day--err{background:var(--cp-err-soft);color:var(--cp-err)}',
		'.dcp-health__day--idle{color:var(--cp-text-3);font-weight:400}',
		'.dcp-usage__foot{margin-top:20px;font-size:var(--cp-size-caption,11px);line-height:1.55;color:var(--cp-text-3);overflow-wrap:anywhere}',

		/* ── 视图 3 补充：到期日历（临期档筛选、按日展开、分级配色与未知金额）── */
		'.dcp-cal__totals{display:flex;flex-wrap:wrap;gap:4px 14px;margin:2px 0 10px;font-size:var(--cp-size-body,12px);color:var(--cp-text-2);font-variant-numeric:tabular-nums}',
		'.dcp-cal__filters{margin:0 0 6px;flex-wrap:wrap}',
		'.dcp-cal__filters .dcp-seg{flex:1 0 auto;justify-content:center;padding-inline:5px}',
		'.dcp-cal__day{border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-cal__day:last-child{border-bottom:0}',
		'.dcp-cal__head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:8px 0;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
		'.dcp-cal__head:hover{background:var(--cp-hover)}',
		'.dcp-cal__head:focus-visible{outline:2px solid var(--cp-brand-border);outline-offset:-2px}',
		'.dcp-cal__date{flex:none;font-weight:500;font-variant-numeric:tabular-nums}',
		'.dcp-cal__count{flex:none;font-size:var(--cp-size-caption,11px);color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-cal__amount{margin-left:auto;min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums;color:var(--cp-text-2)}',
		'.dcp-cal__items{padding:0 0 8px 4px}',
		'.dcp-cal__item{display:flex;align-items:baseline;gap:6px;padding:4px 0;min-width:0;font-size:var(--cp-size-body,12px)}',
		'.dcp-cal__tag--24h{background:var(--cp-err-soft);color:var(--cp-err)}',
		'.dcp-cal__tag--7d{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		'.dcp-cal__tag--30d{background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-cal__tag--later{background:var(--cp-bg-3);color:var(--cp-text-2)}',
		'.dcp-cal__name{flex:1 1 auto;min-width:0;overflow-wrap:anywhere}',
		'.dcp-cal__num{min-width:0;max-width:100%;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}',
		'.dcp-cal__empty{padding:12px 0;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',

		/* ── 视图 5 补充：自定义路由代理（协议校验提示、保存重试与窄屏堆叠）── */
		'.dcp-pref{display:flex;flex-direction:column;gap:6px;padding:10px 0;border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-pref:last-of-type{border-bottom:0}',
		'.dcp-pref__row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
		'.dcp-pref__name{flex:1 1 120px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}',
		'.dcp-pref__mode{flex:0 1 140px;min-width:112px;min-height:30px;font-size:var(--cp-size-body,12px)}',
		'.dcp-pref__field{display:flex;flex-direction:column;gap:4px;min-width:0}',
		'.dcp-pref__field .dcp-input{width:100%;min-width:0;min-height:30px;font-family:var(--cp-mono);font-size:var(--cp-size-body,12px)}',
		'.dcp-pref__field .dcp-input[aria-invalid="true"]{border-color:var(--cp-err)}',
		'.dcp-pref__hint{font-size:var(--cp-size-caption,11px);line-height:1.5;color:var(--cp-text-3);overflow-wrap:anywhere}',
		'.dcp-pref__hint--err{color:var(--cp-err)}',
		'.dcp-pref__actions{display:flex;justify-content:flex-end;gap:8px}',
		'.dcp-pref__actions .dcp-btn{min-height:30px}',

		/* ── 响应式：窄屏（≈380px / ≤440px）与展开工作台宽视图 ── */
		'@media (max-width:440px){.dcp-head{padding:9px 8px 8px 12px}.dcp-body{padding:8px 12px 12px}.dcp-tabs{margin:8px 12px 6px}.dcp-tab{padding:3px 6px;gap:3px;font-size:12px}.dcp-total{padding:12px}.dcp-voucher .dcp-meter{display:none}.dcp-expiry{flex-basis:82px}.dcp-expbar__time time{display:none}.dcp-plat__row{grid-template-columns:minmax(0,1fr) 15% 17% 17% 16%}.dcp-health__rate{flex-basis:74px}}',
		'@media (max-width:440px){.dcp-tab svg{display:none}.dcp-tab{padding-inline:2px}.dcp-pref__name{flex-basis:100%}.dcp-pref__mode{flex:1 1 100%;min-width:0}.dcp-pref__actions .dcp-btn{width:100%}.dcp-cal__count{display:none}.dcp-cal__item{flex-wrap:wrap}.dcp-cal__num{margin-left:auto}}',
		'.dcp-pop--wide .dcp-head{padding:12px 14px 10px 20px}',
		'.dcp-pop--wide .dcp-tabs{margin:10px 20px 8px}',
		'.dcp-pop--wide .dcp-body{padding:12px 20px 20px}',
		'.dcp-pop--wide .dcp-toast{margin:0 20px 12px;max-width:calc(100% - 40px)}',
		'.dcp-pop--wide .dcp-routes .dcp-list,.dcp-pop--wide .dcp-library .dcp-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:start}',
		'.dcp-pop--wide .dcp-route-card,.dcp-pop--wide .dcp-lib__item{border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px);padding:0 12px;background:var(--cp-bg-2)}',
		'.dcp-pop--wide .dcp-route-card:last-child,.dcp-pop--wide .dcp-lib__item:last-child{border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-pop--wide .dcp-route-card__detail,.dcp-pop--wide .dcp-lib__sub{margin:0 0 10px 0;background:var(--cp-bg-1)}',
		'.dcp-pop--wide .dcp-prefs-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;align-items:start}',
		].join('');

		const poolCreditsClient = (() => {
		// ══ 驼峰积分池 · 剩余额度专用面板（独立于渠道中心之外的第 5 份贡献）══
		// 数据源：GET /plugins/dsh-pool/status[?refresh=1]、/plugins/dsh-connect/settings、/plugins/dsh-connect/usage
		// 交互要点：侧栏与弹窗共用一份状态（不再双请求）；5 页签（概览 / 模型 / 用量 / 到期 / 设置）；
		// 实时熔断倒计时；标签式添加路由抽屉（防竞态轮询）；自动签到可视化开关；
		// 焦点管理与无障碍语义；页面隐藏暂停轮询、可见时补刷；错误/过期/关闭态明确提示；一键复制摘要。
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
		const ATTENTION_PREVIEW_COUNT = 3;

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
		width: '16', height: '16', viewBox: '0 0 16 16', fill: 'none',
		stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		},
		react.createElement('path', { d: 'M2 11.5h12M3 11.5V8m3.3 3.5V5.5m3.4 6V7m3.3 4.5V3.5' }),
		react.createElement('path', { d: 'M2.5 3.2c2-1.6 4-1.6 5.5 0 1.5-1.6 3.5-1.6 5.5 0' }),
		);

		const h = react.createElement;
		const glyph = (d, size, className) => h('svg', {
			width: size, height: size, viewBox: '0 0 16 16', fill: 'none', className,
			stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		}, h('path', { d }));
		const REFRESH_PATH = 'M13.2 8a5.2 5.2 0 1 1-1.5-3.7M13.4 2.2v2.6h-2.6';
		const CLOSE_PATH = 'M4 4l8 8M12 4l-8 8';
		const icons = {
			overview: 'M2 2h5v5H2zM10 2h4v5h-4zM2 10h5v4H2zM10 10h4v4h-4z',
			models: 'M8 1.5 14.5 5 8 8.5 1.5 5zM1.5 8.2 8 11.7l6.5-3.5M1.5 11.3 8 14.7l6.5-3.4',
			calendar: 'M2 3h12v11H2zM2 6h12M5 1v4M11 1v4M5 9h2M9 9h2',
			usage: 'M2 2v12h12M5.5 10V7M9 10V3M12.5 10V5',
			detail: 'M2 5h2m4 0h6M2 11h6m4 0h2M8 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 11a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
			packs: 'M2 5 8 2l6 3v6l-6 3-6-3zM2 5l6 3 6-3M8 8v6M5 3.5l6 3',
			routes: 'M2 6v4h4V6zM10 2v4h4V2zM10 10v4h4v-4zM6 8h2V4h2M8 8v4h2',
			checkin: 'M3 3h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5 1.5v3M11 1.5v3M2 6.5h12M5.5 10l1.7 1.7 3.3-3.2',
			copy: 'M6 6h8v8H6zM10 3V2H2v8h1',
			search: 'M11.7 6.7a5 5 0 1 1-10 0 5 5 0 1 1 10 0M10.3 10.3l4 4',
			voucher: 'M1.5 3.5h13v3a1.5 1.5 0 0 0 0 3v3h-13v-3a1.5 1.5 0 0 0 0-3zM10 3.5V5M10 7v2M10 11v1.5',
			time: 'M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 1 1 12.4 0M8 4.5V8l2.5 1.5',
			expand: 'M2 6V2h4M10 2h4v4M2 10v4h4M10 14h4v-4',
			compact: 'M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4',
		};
		const chevron = open => glyph('M6 3.5 10.5 8 6 12.5', 12, 'dcp-chev' + (open ? ' dcp-chev--open' : ''));
		// 顺序色只由扣费名次决定：余额条的色段和路由列表的编号块必须取同一个值，第 5 位起合并为中性色。
		const seqClass = rank => 'dcp-seq--' + (rank > 0 ? Math.min(rank, 5) : 0);
		const routeRank = r => { const n = Number(r?.consumeRank); return n > 0 ? n : 0; };
		const byRank = (a, b) => (routeRank(a) || Infinity) - (routeRank(b) || Infinity) || 0;

		const zh = {
		nav: '驼峰积分池',
		panelTitle: '驼峰积分池',
		expandPanel: '展开工作台',
		compactPanel: '恢复小窗',
		findRoute: '搜索路由、模型或 ID',
		routeAttention: '需关注',
		routeSoon: '即将到期',
		viewModels: '查看模型',
		resetFilters: '重置筛选',
		routeEmpty: '没有符合条件的路由',
		routeJump: '定位到 {name}',
		prefTab: '偏好设置',
		packsTab: '积分包',
		shortcutSearch: '按 / 搜索',
		checkinDetails: '签到明细',
		checkinDetailsHint: '按北京时间显示今天的渠道记录。自动核对只刷新小浣熊，其他渠道切换账号后请重新签到。',
		viewAllRoutes: '查看所有路由',
		copyThis: '复制 {id}',
		shareOfBalance: '占比 {value}',
		remainingPct: '剩余 {value}',
		caShort: 'CodeArts',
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
		balance: '可用余额',
		creditUnit: '积分',
		numberLocale: 'zh-CN',
		distNote: '从左至右按顺序扣费，点击色块查看路由',
		rankTitle: '扣费顺序第 {n} 位',
		rankNone: '暂不参与扣费排序',
		attnTitle: '需要处理',
		attnMore: '还有 {count} 条',
		loading: '读取中…',
		prefReadFailed: '设置暂时无法读取',
		prefSaving: '正在保存设置…',
		prefSaved: '设置已保存',
		keptSnapshot: '保留上次结果',
		badStatus: '返回的数据不完整，请重试',
		addInvalidId: '渠道 ID 须以小写字母开头，限 32 位小写字母、数字或短横线',
		addInvalidUrl: '请填写有效的 http 或 https 地址',
		addInvalidModels: '请填写至少一个有效模型名，多个名称用逗号或换行分隔',
		addPartial: '已创建 {id}，请在下方补填凭据，无需重复创建。',
		unavailable: '额度暂不可用',
		stale: '数据可能已过期，建议刷新',
		refresh: '刷新',
		refreshing: '刷新中…',
		close: '关闭面板',
		copy: '复制摘要',
		copied: '已复制',
		checkinAll: '一键签到',
		checkinBusy: '签到中…',
		checkinDone: '签到完成',
		verifyTitle: '小浣熊 · 安全验证',
		verifyHint: '验证通过后自动领取，若出现拼图或滑块，请按提示完成。',
		verifyFail: '小浣熊验证未完成，可重新验证或到官方客户端领取。',
		raccoonVerify: '去验证',
		raccoonPending: '待验证。也可在官方客户端领取，返回后自动核对。',
		raccoonReward: '{points} 积分待验证。也可在官方客户端领取，返回后自动核对。',
		verifyCancel: '取消验证',
		verifyPending: '确认到账中…',
		checkinFailed: '签到失败',
		checkinNewDay: '已过北京时间零点，请重新核对今天的签到。',
		checkinHint: '只领取尚未签到的积分。百度搭子首次验证可能需要几秒。',
		autoCheckin: '自动签到',
		autoCheckinOn: '已开启',
		autoCheckinOff: '已关闭',
		autoCheckinHint: '宿主运行时自动签到。百度搭子个人版无需打开客户端或面板。小浣熊需要本人验证，返回面板后自动核对。',
		autoCheckinShort: '宿主运行时自动签到',
		inactive: '已关闭',
		disabledHint: '积分池已关闭，下拉恢复各平台原生分组',
		effortAuto: '自动最高思考档',
		order: '全池参考顺序',
		orderCredits: '积分优先，按到期排序',
		orderHint: '全池参考顺序。在「模型」页展开模型，查看它的预计尝试顺序。',
		orderVoucher: '代金券优先',
		models: '{count} 个模型',
		routes: '{count} 条路由',
		routesTitle: '渠道路由',
		noRoutes: '暂无路由',
		noRoutesHint: '添加一个渠道后，余额和可用模型会汇总到这里。',
		noModels: '暂无可用模型',
		noModelMatch: '没有匹配的模型',
		accountsTitle: '套餐明细',
		searchPlaceholder: '搜索渠道或套餐…',
		hideZero: '仅看可用 ({count})',
		showZero: '全部套餐 ({count})',
		showAll: '展开全部 {count} 项',
		showLess: '收起',
		noMatch: '没有匹配的套餐',
		broken: '{count} 条冷却中',
		voucher: '代金券',
		unlimitedQuota: '不限额',
		packages: '{count} 个套餐',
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
		routeAuthExpired: '登录已失效',
		routeAuthExpiredText: '登录凭证已失效，请重新登录',
		routeAuthAttn: '登录已失效，需重新登录',
		routeRelogin: '重新登录',
		routeOffline: '连不上',
		routeOfflineText: '{reason}，稍后自动重试',
		netTimeout: '请求超时',
		netOffline: '连接失败',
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
		modelOffers: '限时免费',
		expiry: '到期 {time}',
		rate: '{value}×',
		rateTitle: '积分倍率',
		modelLibrary: '模型库',
		curatedCount: '精选 {count}',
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
		prefsGeneral: '通用',
		prefsOrder: '扣费顺序',
		prefsModels: '模型列表',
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
		tabOverview: '概览',
		tabModels: '模型',
		tabUsage: '用量',
		tabCalendar: '到期',
		calendarEmpty: '暂无已知到期记录',
		calendarError: '到期日历读取失败',
		calendarTotals: '即将到期 · 累计积分',
		calendarLater: '30 天后',
		proxyTitle: '自定义路由代理',
		proxyInherit: '继承全局', proxyDirect: '直连', proxyCustom: '独立代理', proxySave: '保存',
		proxySaving: '保存中…', proxyRetry: '重试',
		proxyHint: '支持 http、https、socks5；SOCKS5 必须写明端口，IPv6 用 [::1] 形式',
		proxyPasteCleaned: '已清理粘贴内容的首尾空白与引号',
		proxyErrEmpty: '请填写代理地址',
		proxyErrSpace: '地址不能包含空格',
		proxyErrScheme: '仅支持 http、https、socks5 协议',
		proxyErrAuth: '代理地址不能带账号密码',
		proxyErrPath: '只填主机和端口，不要带路径或参数',
		proxyErrIpv6: 'IPv6 地址需写成 [::1] 形式',
		proxyErrHost: '请填写有效的主机名', proxyErrLong: '地址不能超过 2048 个字符',
		proxyErrPort: '端口需为 1-65535 的数字',
		proxyErrSocksPort: 'SOCKS5 代理必须写明端口',
		calendarAll: '全部', calendar24h: '24 小时内', calendar7d: '1–7 天', calendar30d: '7–30 天',
		calendarFilter: '按临期档筛选', calendarItems: '{count} 项',
		tabDetail: '设置',
		usageDay: '今日',
		usageWeek: '本周',
		usageMonth: '本月',
		usageAll: '累计',
		usageRange: '区间',
		usageCredits: '积分消耗',
		usageCreditsShort: '积分',
		usageDrop: '按余额下降估算',
		usageTokens: 'Token 合计',
		usageTokensShort: 'Token',
		usageSplit: '输入 {input} · 输出 {output}',
		usageCache: '缓存命中率',
		usageCacheRead: '缓存读取 {n}',
		usageRequests: '请求',
		usageFailedCount: '失败 {n}',
		usagePlatform: '平台',
		usageByPlatform: '按平台',
		healthTitle: '渠道健康度 · 近 7 天',
		healthHint: '按尝试次数统计，含历史路由。✓ 全部成功　! 部分失败　× 全部失败　– 无样本',
		healthCount: '成功 {ok} / {total}',
		healthNone: '无样本',
		healthRoute: '渠道',
		healthRate: '成功率',
		usageEmpty: '暂无用量记录',
		usageTopModels: '常用',
		usageTrend: '近 14 天趋势',
		usageLedger: '账本已记录 {n} 天',
		usageNote: '积分为余额下降量估算，含套餐重置/赠包过期等非消费变动，仅供参考；Token 取响应 usage 字段',
		usageWarn: '累计积分消耗含非消费性余额变动（套餐重置 / 赠送包过期），仅供参考，不等于实际扣费',
		usageRetrying: '正在重新连接用量服务…',
		usageFailed: '用量读取失败',
		usageSuccess: '成功率 {value}%',
		usageShare: '占请求 {value}%',
		showIdle: '显示空闲平台 ({count})',
		hideIdle: '隐藏空闲平台',
		addRoute: '添加路由',
		addRouteHide: '收起',
		guideTitle: '首次使用指南',
		guideCheck: '检查运行环境',
		guideRetry: '重新检测',
		guideClose: '收起',
		guideVersion: '当前版本超出支持范围。请使用 Node 22.19 至 22.x 或 24 及以上，DSH 0.1.7 至 0.3.x、0.4.0-rc.1 或 0.4.0-rc.2。',
		guideUnknown: '未识别 DSH SDK 版本，请核对宿主兼容范围。',
		guideHost: '模型服务未就绪，请检查 DSH 的 llm 服务和插件依赖。',
		guideSettings: '设置服务或表单不可用，请检查 DSH settings 和 schemastery。',
		guideDisabled: '积分池已停用，请先在设置中开启。',
		guideUnavailable: '当前账号离线或额度不足，请检查登录状态和余额。',
		guideOff: '该渠道已停用，请在渠道中心启用。',
		guideMissing: '未加载的渠道模块有 {names}。请检查宿主依赖。',
		guideDesktop: '未检测到此渠道的客户端或登录记录，安装并登录后重新检测。',
		guideAdd: '选择下方渠道并添加账号',
		guideLocal: '已载入本地配置，上游授权和余额需另行确认。',
		guideSigned: '已检测到登录状态',
		guideLogin: '等待接入或登录。只需配置一个可用渠道。',
		guideChat: '在新对话中选择积分池模型',
		guideReady: '已看到 {model}。在 DSH 中选择该模型并发送第一条消息。',
		guideWait: '等待可选模型。已登录但仍为空时，请核对模型开关和账号权限。',
		guideModels: '查看模型列表',
		guidePending: '已保存但未能载入。请检查宿主、客户端和同名路由，再重新检测。',
		guideCreated: '已创建 {id}，请继续登录或补充凭据。',
		guideNeedKey: '请填写凭据。只有明确无需鉴权的上游才可选择匿名。',
		guideAnon: '该上游无需鉴权，不发送 API Key',
		guideSave: '保存并载入',
		guideReplace: '替换此凭据',
		guideSaved: '凭据已保存，请核对登录状态和模型列表。',
		guideConnect: '接入此渠道',
		guideReconnect: '重新读取登录状态',
		guideChecked: '检测完成，请核对账号状态。',
		guideWps: '先安装并启动 WPS 灵犀，再填写本人账号的 wps_sid。',
		guideDu: '登录一次百度搭子个人版后即可关闭客户端。签到使用独立的临时浏览器会话。',
		guideRaccoon: '在本机登录商汤办公小浣熊，再接入或重新读取。',
		guideBailian: '使用百炼 API Key。代金券余额需要额外的查询授权，调用可能产生费用。',
		guideQiniu: '填写七牛云 API Key。可用模型及额度以账号权限为准。',
		guideKeyFile: '密钥以明文保存在当前 DSH 目录的 connect-auth/builtin 下，请勿共享。',
		guideConflict: '同名路由已存在，请先核对原配置。',
		guideExternal: '已使用原有凭据，请在原来源管理。',
		addBailian: '阿里云百炼',
		addQiniu: '七牛云',
		addLingxi: 'WPS 灵犀',
		addDumate: '百度搭子',
		addRaccoon: '小浣熊',
		addIntro: '选择登录、客户端接入或 API Key。保存后会自动加载。',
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
		addLoginCancelled: '已停止登录状态检查，可重新发起登录。',
		addWaiting: '已在浏览器打开登录页，请在那里完成登录…',
		addLoginDone: '已登录：{name}',
		addLoginFailed: '登录没完成：{error}',
		addTimeout: '等太久了（15 分钟），重新点一次登录',
		addNoBrowserLogin: '这条线路没有浏览器登录，只能粘贴凭据',
		addSignedOut: '未登录',
		addUnavailable: '暂时无法检测',
		addRestartHint: '请检查 {id} 的宿主依赖后重新检测',
		addNewSlot: '＋ 新建槽位',
		addSlotId: '渠道 ID',
		addCreating: '处理中…',
		addNeedId: '先填渠道 ID',
		addPatLabel: '粘贴 PAT（pt- 开头）',
		addPatSave: '保存 PAT',
		addPatSaved: 'PAT 已保存，请核对账号状态。',
		addNeedPat: '先粘贴 PAT',
		addCustomIntro: '任意 OpenAI 兼容上游：填地址、请求路径、模型清单和 API Key。',
		addCustomId: '渠道 ID（小写字母开头）',
		addCustomBase: '上游地址，如 https://api.example.com/v1',
		addCustomPath: '请求路径，如 /chat/completions',
		addCustomModels: '模型清单（逗号或换行分隔）',
		addCustomKey: 'API Key',
		addCustomSubmit: '创建并写入凭据',
		addCustomDone: '已载入 {id}，请在模型列表核对。',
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
		breakerClearAll: '全部解除',
		breakerClearOne: '解除冷却',
		breakerCleared: '已解除 {count} 条冷却',
		breakerClearFail: '解除冷却失败：{error}',
		breakerLeft: '冷却 {sec}s',
		breakerQuota: '额度或限流',
		breakerRate: '请求限流',
		breakerRestricted: '账号暂时受限',
		breakerPause: '本地暂停 {duration}',
		windowLimit: '频控等待',
		routeLatency: '响应 ~{ms}ms',
		modelDenied: '无权访问此模型',
		modelPaused: '连续拒答，暂排最后',
		pausedModels: '{count} 个模型连续拒答',
		libLimited: '{count} 条路由受限',
		deniedModels: '{count} 个模型无权限',
		burningNow: '同档优先',
		burnToday: '当日先烧 {value}',
		burnFirstBadge: '优先烧',
		orderBurnFirst: '手动优先',
		routePriority: '优先级 {p}',
		routeHiddenModels: '隐藏 {count}',
		routeDroppedModels: '过滤 {count}',
		modelIdCopy: '复制模型 ID',
		modelIdCopied: '已复制模型 ID：{id}',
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
		checkinSummaryManual: ' · 需手动 {manual}',
		checkinSummaryUnavailable: ' · 未登录/离线 {unavailable}',
		checkinSummaryFail: ' · 失败 {failed}',
		dumateHint: '自动验证未完成，可在百度搭子签到，返回后自动核对',
		dumateOpen: '打开百度搭子',
		dumateConfirm: '核对签到',
		dumateDone: 'DuMate 今日已签到',
		dumateOpenFailed: '请直接打开百度搭子客户端签到',
		checkinState_claimed: '新领',
		checkinState_done: '已签',
		checkinState_manual: '需手动',
		checkinState_pending: '待核对',
		checkinState_unsupported: '不适用',
		checkinState_unavailable: '未响应',
		checkinState_signed_out: '未登录',
		checkinState_failed: '失败',
		prefSaveFailed: '偏好保存失败：{error}',
		copyFailed: '剪贴板不可用',
		trendPeak: '峰值 {value} 次请求',
		trendReadout: '{date} · {requests} 次请求 · {credits} 积分',
		dismiss: '关闭提示',
		reqTimeout: '请求超时（{sec}s）',
		};
		const en = {
		nav: 'Camel Pool',
		panelTitle: 'Camel Pool',
		expandPanel: 'Expand workspace',
		compactPanel: 'Compact view',
		findRoute: 'Find route, model or ID',
		routeAttention: 'Needs attention',
		routeSoon: 'Expiring',
		viewModels: 'View models',
		resetFilters: 'Reset filters',
		routeEmpty: 'No matching routes',
		routeJump: 'Go to {name}',
		prefTab: 'Preferences',
		packsTab: 'Packages',
		shortcutSearch: 'Press / to search',
		checkinDetails: 'Check-in details',
		checkinDetailsHint: 'Today’s records use Beijing time. Only Raccoon is rechecked automatically. If you switch accounts on another channel, check in again.',
		viewAllRoutes: 'View all routes',
		copyThis: 'Copy {id}',
		shareOfBalance: '{value} of balance',
		remainingPct: '{value} remaining',
		caShort: 'CodeArts',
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
		balance: 'Available credits',
		creditUnit: 'credits',
		numberLocale: 'en-US',
		distNote: 'Spent left to right. Colors match the numbers below.',
		rankTitle: 'Position {n} in spend order',
		rankNone: 'Not in spend order',
		attnTitle: 'Needs attention',
		attnMore: '{count} more',
		loading: 'Loading…',
		prefReadFailed: 'Settings unavailable',
		prefSaving: 'Saving settings…',
		prefSaved: 'Settings saved',
		keptSnapshot: 'Showing last results',
		badStatus: 'Incomplete response. Please retry.',
		addInvalidId: 'Start with a lowercase letter. Use up to 32 lowercase letters, digits or hyphens.',
		addInvalidUrl: 'Enter a valid http or https address.',
		addInvalidModels: 'Enter at least one model name. Separate names with commas or new lines.',
		addPartial: 'Created {id}. Complete the credential field below.',
		unavailable: 'Credits unavailable',
		stale: 'Data may be stale, refresh recommended',
		refresh: 'Refresh',
		refreshing: 'Refreshing…',
		close: 'Close panel',
		copy: 'Copy summary',
		copied: 'Copied',
		checkinAll: 'Check in all',
		checkinBusy: 'Checking in…',
		checkinDone: 'Checked in',
		verifyTitle: 'Raccoon · Security verification',
		verifyHint: 'Points are claimed after verification. Complete any challenge shown here.',
		verifyFail: 'Verification incomplete. Try again or claim in the Raccoon app.',
		raccoonVerify: 'Verify',
		raccoonPending: 'Verification required. If you claim in the app, we’ll check when you return.',
		raccoonReward: 'Verify to claim {points} points. If you claim in the app, we’ll check when you return.',
		verifyCancel: 'Cancel verification',
		verifyPending: 'Confirming points…',
		checkinFailed: 'Failed',
		checkinNewDay: 'The day changed in Beijing. Please check today’s rewards again.',
		checkinHint: 'Claim outstanding rewards. DuMate verification may take a few seconds.',
		autoCheckin: 'Auto check-in',
		autoCheckinOn: 'On',
		autoCheckinOff: 'Off',
		autoCheckinHint: 'Claim rewards while the host is running. DuMate Personal works with the app and panel closed. Raccoon requires your verification. We’ll check when you return.',
		autoCheckinShort: 'Check in while the host runs',
		inactive: 'Disabled',
		disabledHint: 'Pool is disabled; the picker falls back to native per-channel groups',
		effortAuto: 'Highest effort (auto)',
		order: 'Pool order',
		orderCredits: 'Credits first, by expiry',
		orderHint: 'Pool-wide reference order. Expand a model in the library to see its own attempt order.',
		orderVoucher: 'Voucher first',
		models: '{count} models',
		routes: '{count} routes',
		routesTitle: 'Channel routes',
		noRoutes: 'No routes',
		noRoutesHint: 'Add a channel to see its balance and models here.',
		noModels: 'No models available',
		noModelMatch: 'No matching models',
		accountsTitle: 'Package details',
		searchPlaceholder: 'Search channel or package…',
		hideZero: 'Available ({count})',
		showZero: 'All ({count})',
		showAll: 'Show all {count}',
		showLess: 'Collapse',
		noMatch: 'No matching package',
		broken: '{count} cooling down',
		voucher: 'voucher',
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
		routeAuthExpired: 'Session expired',
		routeAuthExpiredText: 'Sign-in expired, please log in again',
		routeAuthAttn: 'Session expired',
		routeRelogin: 'Sign in again',
		routeOffline: 'Unreachable',
		routeOfflineText: '{reason}; will retry automatically',
		netTimeout: 'Request timed out',
		netOffline: 'Connection failed',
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
		modelOffers: 'Free offers',
		expiry: 'exp {time}',
		rate: '{value}×',
		rateTitle: 'Credit rate',
		modelLibrary: 'Model library',
		curatedCount: '{count} curated',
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
		prefsGeneral: 'General',
		prefsOrder: 'Spend order',
		prefsModels: 'Model list',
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
		tabOverview: 'Overview',
		tabModels: 'Models',
		tabUsage: 'Usage',
		tabCalendar: 'Expiry',
		calendarEmpty: 'No known expiries',
		calendarError: 'Could not load the expiry calendar',
		calendarTotals: 'Expiring credits · cumulative',
		calendarLater: 'After 30 days',
		proxyTitle: 'Custom route proxies',
		proxyInherit: 'Inherit', proxyDirect: 'Direct', proxyCustom: 'Custom proxy', proxySave: 'Save',
		proxySaving: 'Saving…', proxyRetry: 'Retry',
		proxyHint: 'http, https or socks5; SOCKS5 needs an explicit port, IPv6 in [::1] form',
		proxyPasteCleaned: 'Trimmed spaces and quotes from the pasted address',
		proxyErrEmpty: 'Enter a proxy address',
		proxyErrSpace: 'The address cannot contain spaces',
		proxyErrScheme: 'Only http, https and socks5 are supported',
		proxyErrAuth: 'The proxy address cannot include credentials',
		proxyErrPath: 'Use host and port only, without a path or query',
		proxyErrIpv6: 'Write IPv6 addresses as [::1]',
		proxyErrHost: 'Enter a valid host name', proxyErrLong: 'Use at most 2048 characters',
		proxyErrPort: 'The port must be a number from 1 to 65535',
		proxyErrSocksPort: 'A SOCKS5 proxy needs an explicit port',
		calendarAll: 'All', calendar24h: '≤24h', calendar7d: '1–7d', calendar30d: '7–30d',
		calendarFilter: 'Filter by expiry window', calendarItems: '{count} items',
		tabDetail: 'Settings',
		usageDay: 'Today',
		usageWeek: 'This week',
		usageMonth: 'This month',
		usageAll: 'All time',
		usageRange: 'Range',
		usageCredits: 'Credits used',
		usageCreditsShort: 'Credits',
		usageDrop: 'Estimated from balance drops',
		usageTokens: 'Total tokens',
		usageTokensShort: 'Tokens',
		usageSplit: 'In {input} · Out {output}',
		usageCache: 'Cache hit rate',
		usageCacheRead: '{n} read from cache',
		usageRequests: 'Requests',
		usageFailedCount: '{n} failed',
		usagePlatform: 'Platform',
		usageByPlatform: 'By platform',
		healthTitle: 'Route health · Last 7 days',
		healthHint: 'Daily attempts, including past routes. ✓ All succeeded   ! Some failed   × All failed   – No data',
		healthCount: '{ok} / {total} succeeded',
		healthNone: 'No data',
		healthRoute: 'Route',
		healthRate: 'Success',
		usageEmpty: 'No usage yet',
		usageTopModels: 'Top',
		usageTrend: 'Last 14 days',
		usageLedger: '{n} days in ledger',
		usageNote: 'credits estimated from balance drops (includes plan resets / bonus expiry), tokens from response usage',
		usageWarn: 'Cumulative credits include non-consumption balance changes (plan resets / bonus expiry); for reference only, not actual billing',
		usageRetrying: 'Reconnecting to usage service…',
		usageFailed: 'Failed to load usage',
		usageSuccess: 'Success {value}%',
		usageShare: '{value}% of requests',
		showIdle: 'Show idle platforms ({count})',
		hideIdle: 'Hide idle platforms',
		addRoute: 'Add route',
		addRouteHide: 'Collapse',
		guideTitle: 'Getting started',
		guideCheck: 'Check your environment',
		guideRetry: 'Check again',
		guideClose: 'Close',
		guideVersion: 'Use Node 22.19–22.x or 24+ with DSH 0.1.7–0.3.x, 0.4.0-rc.1, or 0.4.0-rc.2.',
		guideUnknown: 'Unknown SDK version. Check your DSH version.',
		guideHost: 'Model service unavailable. Check the DSH llm service and dependencies.',
		guideSettings: 'Check the DSH settings service and schemastery.',
		guideDisabled: 'Enable the pool in Settings.',
		guideUnavailable: 'This account is offline or out of credit. Check login and balance.',
		guideOff: 'Enable this account in the channel center.',
		guideMissing: 'Missing modules include {names}. Check host dependencies.',
		guideDesktop: 'No client or login detected. Install the client, sign in and check again.',
		guideAdd: 'Choose a channel below and add your account',
		guideLocal: 'Configuration loaded. Upstream authorization and balance are unverified.',
		guideSigned: 'Sign-in detected',
		guideLogin: 'Connect or sign in to one channel to start.',
		guideChat: 'Select a pool model in a new chat',
		guideReady: 'Select {model} in DSH and send your first message.',
		guideWait: 'Waiting for a model. Check enabled models and account access.',
		guideModels: 'View models',
		guidePending: 'Saved but unavailable. Check host, client and route conflicts.',
		guideCreated: 'Created {id}. Sign in or supply credentials.',
		guideNeedKey: 'Enter credentials. Only choose anonymous for a gateway without authentication.',
		guideAnon: 'Anonymous endpoint, send no API key',
		guideSave: 'Save and load',
		guideReplace: 'Replace credential',
		guideSaved: 'Saved. Check sign-in status and models.',
		guideConnect: 'Connect channel',
		guideReconnect: 'Read login again',
		guideChecked: 'Check complete. Review account status.',
		guideWps: 'Install and open WPS Lingxi and supply your own wps_sid.',
		guideDu: 'Sign in to DuMate Personal once. Check-in uses a temporary browser session while the app is closed.',
		guideRaccoon: 'Sign in to Office Raccoon locally, then connect or read again.',
		guideBailian: 'Use a Bailian API key. Voucher queries require additional access. Usage may incur charges.',
		guideQiniu: 'Use your Qiniu key. Models and quota depend on your account.',
		guideKeyFile: 'Stored as plaintext in connect-auth/builtin under your DSH home. Keep it private.',
		guideConflict: 'A route with this ID exists. Review your configuration.',
		guideExternal: 'Using existing credentials. Manage them at the source.',
		addBailian: 'Bailian',
		addQiniu: 'Qiniu',
		addLingxi: 'WPS Lingxi',
		addDumate: 'DuMate',
		addRaccoon: 'Office Raccoon',
		addIntro: 'Sign in, use a desktop client or supply an API key. Changes load automatically.',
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
		addLoginCancelled: 'Login polling stopped. Start again to check this account.',
		addWaiting: 'Login page opened in your browser — finish signing in there…',
		addLoginDone: 'Signed in: {name}',
		addLoginFailed: 'Login did not finish: {error}',
		addTimeout: 'Gave up after 15 minutes — click Log in again',
		addNoBrowserLogin: 'This provider has no browser login; paste its credential instead',
		addSignedOut: 'Not signed in',
		addUnavailable: 'Check unavailable',
		addRestartHint: 'Check host dependencies for {id} and retry',
		addNewSlot: '+ New slot',
		addSlotId: 'Channel ID',
		addCreating: 'Working…',
		addNeedId: 'Fill in a channel ID first',
		addPatLabel: 'Paste PAT (starts with pt-)',
		addPatSave: 'Save PAT',
		addPatSaved: 'PAT saved. Check account status.',
		addNeedPat: 'Paste a PAT first',
		addCustomIntro: 'Any OpenAI-compatible upstream: URL, path, model list and API key.',
		addCustomId: 'Channel ID (lowercase letter first)',
		addCustomBase: 'Upstream URL, e.g. https://api.example.com/v1',
		addCustomPath: 'Request path, e.g. /chat/completions',
		addCustomModels: 'Model list (comma or newline separated)',
		addCustomKey: 'API Key',
		addCustomSubmit: 'Create and save credential',
		addCustomDone: 'Loaded {id}. Check your model list.',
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
		breakerClearAll: 'Reset all',
		breakerClearOne: 'Reset',
		breakerCleared: 'Cleared {count} breaker(s)',
		breakerClearFail: 'Failed to clear breaker: {error}',
		breakerLeft: 'cool {sec}s',
		breakerQuota: 'Quota or rate limit',
		breakerRate: 'Rate limited',
		breakerRestricted: 'Account temporarily restricted',
		breakerPause: 'Paused locally for {duration}',
		windowLimit: 'Window limit',
		routeLatency: '~{ms}ms header',
		modelPaused: 'Repeated refusals, tried last',
		pausedModels: '{count} model(s) paused after refusals',
		libLimited: '{count} route(s) limited',
		modelDenied: 'Model access denied',
		deniedModels: 'Model access denied ({count})',
		burningNow: 'Preferred in tier',
		burnToday: 'Today {value}',
		burnFirstBadge: 'Priority burn',
		orderBurnFirst: 'Manual priority',
		routePriority: 'Priority {p}',
		routeHiddenModels: 'Hidden {count}',
		routeDroppedModels: 'Filtered {count}',
		modelIdCopy: 'Copy model ID',
		modelIdCopied: 'Copied model ID: {id}',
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
		checkinSummaryManual: ' · manual {manual}',
		checkinSummaryUnavailable: ' · offline {unavailable}',
		checkinSummaryFail: ' · failed {failed}',
		dumateHint: 'Verification incomplete. Check in with DuMate and we’ll verify when you return.',
		dumateOpen: 'Open DuMate',
		dumateConfirm: 'Verify',
		dumateDone: 'DuMate check-in confirmed',
		dumateOpenFailed: 'Open the DuMate desktop app to check in',
		checkinState_claimed: 'Claimed',
		checkinState_done: 'Done',
		checkinState_manual: 'Manual',
		checkinState_pending: 'Pending',
		checkinState_unsupported: 'N/A',
		checkinState_unavailable: 'Unavailable',
		checkinState_signed_out: 'Signed out',
		checkinState_failed: 'Failed',
		prefSaveFailed: 'Failed to save preference: {error}',
		copyFailed: 'Clipboard unavailable',
		trendPeak: 'Peak {value} requests',
		trendReadout: '{date} · {requests} requests · {credits} credits',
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
		return t ? netText(e, t) : String((e && e.message) || e || 'Error');
		}
		/** 断网和超时换成当前语言的说法，其余照原文。 */
		function netText(e, t) {
		const issue = netIssue(e);
		return issue ? t(issue === 'timeout' ? 'netTimeout' : 'netOffline') : String((e && e.message) || e || 'Error');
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
			const days = day(ms - 1) - day(now); // 零点整到期算在前一天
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
		// 刷新失败时面板仍保留上次快照。旧的免费标记不能越过活动截止时间。
		function modelFreeNow(model, now, routeKey) {
			return model?.free === true && (model.rate === undefined || model.rate === 0) &&
				(!routeKey || !Array.isArray(model.freeRoutes) || model.freeRoutes.includes(routeKey)) &&
				(!routeKey || !model.freeRouteEnds?.[routeKey] || now < toEpochMs(model.freeRouteEnds[routeKey])) &&
				(model.freeFrom === undefined || toEpochMs(model.freeFrom) <= now) &&
				(model.freeUntil === undefined || now < toEpochMs(model.freeUntil));
		}
		function freeLeft(v) {
		const ms = toEpochMs(v);
		if (!Number.isFinite(ms)) return '';
		const diff = ms - Date.now();
		if (diff <= 0) return '';
		return { d: Math.floor(diff / 86400000), h: Math.floor((diff % 86400000) / 3600000) };
		}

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

		// One deadline covers fetch and JSON parsing. A retired request cannot
		// publish a result even when a host transport resolves after abort.
		async function poolRequest(path, { method = 'GET', body, headers, signal, timeoutMs, envelope }) {
			signal?.throwIfAborted();
			const ctrl = new AbortController();
			const timer = setTimeout(() => ctrl.abort(), timeoutMs);
			const cancel = () => { clearTimeout(timer); ctrl.abort(signal.reason); };
			signal?.addEventListener('abort', cancel, { once: true });
			const aborted = new Promise((_, reject) => {
				ctrl.signal.onabort = () => reject(ctrl.signal.reason);
			});
			async function read() {
				const response = await fetch(path, {
					method, credentials: 'same-origin', signal: ctrl.signal,
					headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
					body: body === undefined ? undefined : JSON.stringify(body),
				});
				ctrl.signal.throwIfAborted();
				const value = typeof response.json === 'function'
					? await response.json().catch(() => undefined) : undefined;
				ctrl.signal.throwIfAborted();
				if (envelope) return { ok: response.ok, status: response.status, body: value };
				if (!response.ok) {
					const error = new Error(String(value?.message || value?.error || ('HTTP ' + response.status)));
					error.transient = [404, 408, 502, 503, 504].includes(response.status);
					throw error;
				}
				return value;
			}
			try {
				return await Promise.race([read(), aborted]);
			} finally {
				ctrl.signal.onabort = null;
				clearTimeout(timer);
				signal?.removeEventListener('abort', cancel);
			}
		}

		function getJson(path, timeoutMs = 15000, signal) {
			return poolRequest(path, { timeoutMs, signal });
		}
		function postJson(path, body = {}, timeoutMs = 30000, headers = {}, signal) {
			return poolRequest(path, { method: 'POST', body, headers, signal, timeoutMs });
		}
		function doCheckin(ctrl) {
			return poolRequest(POOL_CHECKIN_PATH, {
				method: 'POST', headers: { 'x-camel-interactive': '1' }, signal: ctrl.signal,
				timeoutMs: 30000, envelope: true,
			});
		}

		// Only expose reads and actions. Requests, timers and subscription counts stay private.
		const {
			usePool, snapshotShared, loadPool, refreshDueBreakers, clearBreaker,
			observePoolPrefs, loadPrefs, setPref, setAutoCheckin, retryLastPref,
		} = (() => {
			/** 只认我们自己那份状态文档，脏数据一律不进 state。 */
			function isPoolDoc(v) {
				return v !== null && typeof v === 'object' && v.provider === 'dsh-pool' && v.credits != null && typeof v.credits === 'object' && !Array.isArray(v.credits);
			}

			// ---- 共享状态：侧栏与弹窗共用一份请求，避免双 fetch 与数字互相打架 ----
			let shared = { doc: undefined, at: 0, busy: false, error: '', prefs: undefined, prefsBusy: false, prefError: '', prefReadError: '', prefSaved: false, lastFailedPref: null };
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
			const routeQueue = new Set();
			let activeRoute = '';
			let activeForce = false;
			let statusRead = null;
			let statusRetryTimer;
			let prefsRead = null;
			let prefsRetryTimer;
			const COLD_RETRY_DELAYS = [1500, 3500];
			function stopStatusRetry() {
				if (statusRetryTimer !== undefined) { clearTimeout(statusRetryTimer); statusRetryTimer = undefined; }
			}
			function stopPrefsRetry() {
				if (prefsRetryTimer !== undefined) { clearTimeout(prefsRetryTimer); prefsRetryTimer = undefined; }
			}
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
						if (left > 0 && left < first && left < 2147480000) first = left;
					}
				};
				consider(shared.doc?.pool?.broken);
				// 开始限免和额度重置时，旧快照可能连对应的模型都没有。
				const priceDelay = shared.doc?.pool?.nextPriceChangeAt - shared.at;
				if (priceDelay > 0 && priceDelay < 2147480000) first = Math.min(first, priceDelay);
				const routes = shared.doc?.pool?.routes;
				if (Array.isArray(routes)) {
					for (const r of routes) {
						const wLeft = Number(r?.windowWaitMs);
						if (wLeft > 0 && wLeft < first && wLeft < 2147480000) first = wLeft;
						if (!countedRoute(r) || r.syntheticBalance || !(routeRemaining(r) > 0)) continue;
						const left = toEpochMs(r.expiry) - shared.at;
						if (left > 0 && left < first && left < 2147480000) first = left;
					}
				}
				if (Array.isArray(shared.doc?.models)) {
					for (const model of shared.doc.models) {
						consider(model?.accessDenied);
						consider(model?.contentPaused);
						// 与冷却共用最近一次截止时间。响应仍是旧价格时，不再安排已过期的任务。
						if (model?.freeUntil === undefined || !modelFreeNow(model, shared.at)) continue;
						for (const end of [model.freeUntil, ...Object.values(model.freeRouteEnds || {})]) {
							const left = toEpochMs(end) - shared.at;
							if (left > 0 && left < first && left < 2147480000) first = left;
						}
					}
				}
				if (!Number.isFinite(first)) return;
				breakerDeadline = shared.at + first;
				// 概览倒计时可先通知，同一批到期只消费一次。没有挂载倒计时时由超时兜底。
				breakerTimer = setTimeout(refreshDueBreakers, Math.max(0, breakerDeadline - Date.now()) + 800);
			}
			// 侧栏、弹窗可同时挂载。只有最后一个读者离开才取消共享读取，写入仍等待服务端结果。
			function releaseReader() {
				if (--readers > 0) return;
				clearInterval(pollTimer);
				pollTimer = null;
				document.removeEventListener('visibilitychange', onPoolVisibility);
				cancelBreakerRefresh();
				stopStatusRetry();
				stopPrefsRetry();
				forcePending = false;
				routeQueue.clear();
				activeRoute = '';
				activeForce = false;
				statusRead?.abort();
				statusRead = null;
				inFlight = null;
				for (const id of storeTimers) clearTimeout(id);
				storeTimers.clear();
				if (!prefWatchers) {
					prefsRead?.abort();
					prefsRead = null;
				}
				patch({ busy: false, refreshingRoute: '', prefError: '', prefSaved: false, lastFailedPref: null });
			}
			function loadPool(force, routeKey, attempt = 0) {
				if (inFlight !== null) {
					// 定向请求按路由去重。全量强刷能覆盖所有待刷路由，普通轮询不能。
					if (force === true && !routeKey) {
						forcePending = true;
						routeQueue.clear();
					} else if (force === true && !forcePending && activeRoute !== routeKey && (!activeForce || activeRoute)) {
						routeQueue.add(routeKey);
					}
					return inFlight;
				}
				stopStatusRetry();
				const ctrl = new AbortController();
				statusRead = ctrl;
				activeRoute = routeKey || '';
				activeForce = force === true;
				const timeoutMs = REQUEST_TIMEOUT_MS + attempt * 6000;
				const url = POOL_STATUS_PATH + (force === true ? '?refresh=1' : '') +
					(routeKey ? '&route=' + encodeURIComponent(routeKey) : '');
				let retryScheduled = false;
				inFlight = Promise.resolve().then(async () => {
					if (statusRead !== ctrl) return;
					const v = await getJson(url, timeoutMs, ctrl.signal);
					if (!isPoolDoc(v)) {
						const err = new Error('unexpected payload');
						err.transient = false;
						throw err;
					}
					if (statusRead === ctrl) {
						const doc = routeKey && routeKey !== 'codearts' && shared.doc
							? { codearts: shared.doc.codearts, codeartsAuth: shared.doc.codeartsAuth, ...v } : v;
						patch({ doc, at: Date.now(), error: '' });
						scheduleBreakerRefresh();
					}
				}).catch((e) => {
					if (statusRead !== ctrl) return;
					const transient = e?.transient !== undefined ? e.transient === true : (e?.name === 'AbortError' || e instanceof TypeError || /abort|timeout|fetch/i.test(String(e?.message || '')));
					const canRetry = shared.doc === undefined && !routeKey && readers > 0 &&
						document.visibilityState !== 'hidden' && transient && attempt < COLD_RETRY_DELAYS.length;
					if (canRetry) {
						retryScheduled = true;
						statusRetryTimer = setTimeout(() => {
							statusRetryTimer = undefined;
							if (readers > 0 && document.visibilityState !== 'hidden' && shared.doc === undefined) {
								void loadPool(force, routeKey, attempt + 1);
							} else if (readers > 0) {
								patch({ busy: false, error: errMsg(e, null, timeoutMs) });
							}
						}, COLD_RETRY_DELAYS[attempt]);
						return;
					}
					patch({ error: errMsg(e, null, timeoutMs) });
				}).finally(() => {
					if (statusRead !== ctrl) return;
					statusRead = null;
					inFlight = null;
					activeRoute = '';
					activeForce = false;
					if (forcePending) { forcePending = false; return loadPool(true); }
					const next = routeQueue.values().next().value;
					if (next) { routeQueue.delete(next); return loadPool(true, next); }
					if (!retryScheduled) patch({ busy: false, refreshingRoute: '' });
				});
				patch({ busy: true, refreshingRoute: activeRoute || (activeForce ? '*' : ''), error: '' });
				return inFlight;
			}
			async function loadPrefs(attempt = 0) {
				if (prefsRead || shared.prefsBusy) return;
				stopPrefsRetry();
				const ctrl = new AbortController();
				prefsRead = ctrl;
				const timeoutMs = REQUEST_TIMEOUT_MS + attempt * 6000;
				try {
					const v = await getJson(POOL_SETTINGS_PATH, timeoutMs, ctrl.signal);
					if (!v || typeof v.autoCheckin !== 'boolean') {
						const err = new Error('unexpected payload');
						err.transient = false;
						throw err;
					}
					if (prefsRead === ctrl) patch({ prefs: v, prefReadError: '' });
				} catch (e) {
					if (prefsRead === ctrl) {
						const transient = e?.transient !== undefined ? e.transient === true : (e?.name === 'AbortError' || e instanceof TypeError || /abort|timeout|fetch/i.test(String(e?.message || '')));
						const canRetry = shared.prefs === undefined && !shared.prefsBusy && readers > 0 &&
							document.visibilityState !== 'hidden' && transient && attempt < COLD_RETRY_DELAYS.length;
						if (canRetry) {
							prefsRetryTimer = setTimeout(() => {
								prefsRetryTimer = undefined;
								if (readers > 0 && document.visibilityState !== 'hidden' && shared.prefs === undefined && !shared.prefsBusy) {
									void loadPrefs(attempt + 1);
								}
							}, COLD_RETRY_DELAYS[attempt]);
							return;
						}
						patch({ prefReadError: errMsg(e, null, timeoutMs) });
					}
				} finally {
					if (prefsRead === ctrl) prefsRead = null;
				}
			}
			async function updatePrefField(body, reloadAfter) {
				if (shared.prefsBusy || !shared.prefs) return;
				stopPrefsRetry();
				prefsRead?.abort();
				prefsRead = null;
				const revision = ++prefRevision;
				patch({ prefsBusy: true, prefError: '', prefReadError: '', prefSaved: false, lastFailedPref: null });
				try {
					const v = await postJson(POOL_SETTINGS_PATH, body, REQUEST_TIMEOUT_MS);
					const next = (v && typeof v.autoCheckin === 'boolean') ? v : Object.assign({}, shared.prefs, body);
					patch({ prefs: next, prefError: '', prefSaved: readers > 0, lastFailedPref: null });
					if (readers) storeLater(() => {
						if (revision === prefRevision && shared.prefSaved) patch({ prefSaved: false });
					}, 2200);
					if (reloadAfter && readers) storeLater(() => { void loadPool(false); }, 350);
				} catch (e) {
					if (readers) {
						patch({ prefError: errMsg(e, null, REQUEST_TIMEOUT_MS), lastFailedPref: { body, reloadAfter } });
					} else {
						patch({ prefs: undefined, lastFailedPref: null }); // 下次打开时重新读取实际值。
					}
				} finally {
					patch({ prefsBusy: false });
				}
			}
			function retryLastPref() {
				const last = shared.lastFailedPref;
				if (!last) return Promise.resolve();
				return updatePrefField(last.body, last.reloadAfter);
			}
			function setAutoCheckin(on) {
				return updatePrefField({ autoCheckin: on === true }, false);
			}
			function setPref(key, on) {
				return updatePrefField({ [key]: on === true }, true);
			}

			const subscribeShared = (fn) => {
				listeners.add(fn);
				return () => { listeners.delete(fn); };
			};
			const snapshotShared = () => shared;

			// The effort selector observes settings but never starts status polling.
			function observePoolPrefs(fn) {
				prefWatchers++;
				if (!shared.prefs) void loadPrefs();
				let previous = shared.prefs;
				const unsubscribe = subscribeShared(() => {
					if (previous === shared.prefs) return;
					previous = shared.prefs;
					fn();
				});
				return () => {
					unsubscribe();
					if (--prefWatchers === 0 && !readers) {
						prefsRead?.abort();
						prefsRead = null;
					}
				};
			}
			function usePool(live) {
				const snap = typeof react.useSyncExternalStore === 'function'
					? react.useSyncExternalStore(subscribeShared, snapshotShared, snapshotShared)
					: (() => {
						const [, bump] = react.useState(0);
						react.useEffect(() => subscribeShared(() => bump((v) => v + 1)), []);
						return shared;
					})();
				react.useEffect(() => acquireReader(live), [live]);
				return Object.assign({}, snap, { reload: () => {
					void loadPrefs();
					return loadPool(true);
				} });
			}

			let pollTimer = null;
			let lastVisibleAt = 0;
			function onPoolVisibility() {
				if (document.visibilityState === 'hidden') {
					if (statusRetryTimer !== undefined) {
						stopStatusRetry();
						patch({ busy: false, refreshingRoute: '' });
					}
					stopPrefsRetry();
					return;
				}
				if (document.visibilityState !== 'visible' || !readers) return;
				if (!shared.prefs) void loadPrefs();
				const now = Date.now();
				if (lastVisibleAt && now - lastVisibleAt < 15000 && shared.doc) return;
				lastVisibleAt = now;
				void loadPool(false);
			}
			function acquireReader(live) {
				if (++readers === 1) {
					ensureStyle();
					lastVisibleAt = 0;
					document.addEventListener('visibilitychange', onPoolVisibility);
					pollTimer = setInterval(() => {
						if (document.visibilityState !== 'hidden') void loadPool(false);
					}, POLL_MS);
					if (shared.doc) scheduleBreakerRefresh();
				}
				if (document.visibilityState !== 'hidden') {
					// A second reader joins the current fetch or its scheduled retry.
					// Only explicit reloads may queue a new forced read behind one.
					const stale = !shared.doc || Date.now() - shared.at >= (live ? 20000 : POLL_MS);
					if (stale && !inFlight && statusRetryTimer === undefined) void loadPool(live === true);
					if (!shared.prefs && prefsRetryTimer === undefined) void loadPrefs();
				}
				return releaseReader;
			}

			async function clearBreaker(routeKey) {
				const url = POOL_BREAKERS_PATH + (routeKey ? '?route=' + encodeURIComponent(routeKey) : '');
				const result = await poolRequest(url, { method: 'POST', timeoutMs: REQUEST_TIMEOUT_MS });
				if (readers) await loadPool(true);
				return result;
			}

			return {
				usePool, snapshotShared, loadPool, refreshDueBreakers, clearBreaker,
				observePoolPrefs, loadPrefs, setPref, setAutoCheckin, retryLastPref,
			};
		})();

		// Panel 持有订阅与跨页状态。视图函数仅拼接节点，不新建 DOM 层或挂载轮询。
		function poolDistBar({ distRoutes, distSum, distKey, setDistKey, openRouteKey, jumpToRoute, seqClass, routeRank, fmt, t }) {
			if (!(distSum > 0) || distRoutes.length <= 1) return null;
			const h = react.createElement;
			const distText = r => {
				const share = Number(r.remaining) / distSum * 100;
				return [r.displayName || r.key, fmt(r.remaining) + ' ' + t('creditUnit'),
					t('shareOfBalance', { value: share < 1 ? '<1%' : fmt(Math.round(share * 10) / 10) + '%' })].join(' · ');
			};
			const hoveredRoute = distRoutes.find(r => r.key === distKey);
			return h(react.Fragment, null,
				h('div', { className: 'dcp-dist', role: 'group', 'aria-label': t('distNote') },
					distRoutes.map((r, idx) => h('button', {
						type: 'button', 'aria-label': distText(r),
						onFocus: () => setDistKey(r.key), onBlur: () => setDistKey(''),
						onMouseEnter: () => setDistKey(r.key), onMouseLeave: () => setDistKey(''),
						key: String(r.key || idx),
						className: 'dcp-dist__seg ' + seqClass(routeRank(r)) + (openRouteKey === r.key ? ' dcp-dist__seg--open' : ''),
						style: { width: (Number(r.remaining) / distSum * 100) + '%' },
						title: distText(r),
						onClick: () => { setDistKey(''); jumpToRoute(r.key); },
					}))),
				h('div', { className: 'dcp-dist__note' }, hoveredRoute ? distText(hoveredRoute) : t('distNote')));
		}

		function poolTotalCard({
			t, readable, unset, isOff, emptyCredits, hasSynthetic, busy, totalText, models, routes, accountCount,
			claim, duMateBusy, addOpen, addButton, addToggle, onCheckin, distBar, focusRoutes, openModels, openPackages,
			glyph, icons, refreshPath,
		}) {
			const h = react.createElement;
			const checkinLabel = t({ busy: 'checkinBusy', done: 'checkinDone', failed: 'checkinFailed' }[claim] || 'checkinAll');
			const quickLink = (icon, text, go, disabled = false) => h('button', {
				type: 'button', disabled, className: 'dcp-jump', onClick: go,
			}, glyph(icons[icon], 14), text, glyph('M6 4l4 4-4 4', 11));
			return h('section', { className: 'dcp-total', 'aria-label': t('remaining') },
				h('div', { className: 'dcp-balance' },
					h('div', { className: 'dcp-balance__figure' },
						h('div', { className: 'dcp-total__label' }, t('balance'), isOff ? h('span', { className: 'dcp-tag', style: { marginLeft: '8px' } }, t('inactive')) : null),
						h('div', { className: 'dcp-total__main' },
							h('div', { className: 'dcp-total__value' + (readable ? '' : ' dcp-total__value--text') + (isOff ? ' dcp-total__value--off' : '') }, totalText),
							readable ? h('span', { className: 'dcp-total__unit' }, t('creditUnit')) : null)),
					h('div', { className: 'dcp-actions' },
						unset ? null : h('button', {
							type: 'button', className: 'dcp-btn dcp-btn--solid', title: t('checkinHint'),
							onClick: () => void onCheckin(), disabled: claim === 'busy' || duMateBusy, 'aria-busy': claim === 'busy' ? 'true' : 'false',
						}, claim === 'busy' ? glyph(refreshPath, 15, 'dcp-spin') : glyph(icons.checkin, 15), checkinLabel),
						h('button', {
							ref: addButton,
							type: 'button', className: addOpen === true ? 'dcp-btn dcp-btn--on' : (unset ? 'dcp-btn dcp-btn--solid' : 'dcp-btn'),
							onClick: addToggle, 'aria-expanded': addOpen === true ? 'true' : 'false',
						}, addOpen === true ? t('addRouteHide') : '＋ ' + t('addRoute')))),
				distBar,
				(isOff || emptyCredits) ? h('div', { className: 'dcp-total__sub' },
					isOff ? t('disabledHint') : unset ? t('noRoutesHint') : busy ? t('probing')
						: models > 0 && routes.some(r => r?.consumeRank > 0) ? t('noMeteredRoutes') : t('routeCreditsUnknownHint')) : null,
				unset || hasSynthetic === undefined ? null : h('div', { className: 'dcp-meta' },
					quickLink('routes', t('routes', { count: routes.length }), focusRoutes),
					quickLink('models', t('models', { count: models }), () => openModels()),
					quickLink('packs', t('packages', { count: accountCount }), () => openPackages(), !accountCount)),
			);
		}

		function poolAttentionRow(key, tone, name, detail, action, title) {
			const h = react.createElement;
			return h('div', { className: 'dcp-attn__row', key, title },
				h('span', { className: tone === 'err' ? 'dcp-dot dcp-dot--err' : 'dcp-dot', 'aria-hidden': 'true' }),
				h('span', { className: 'dcp-attn__name' }, name),
				h('span', { className: 'dcp-attn__text' }, detail),
				action);
		}

		function poolAttentionSection({ t, duMateRow, raccoonRow, codeartsRow, authBrokenRows, breakerBar }) {
			if (!duMateRow && !raccoonRow && !codeartsRow && (!authBrokenRows || authBrokenRows.length === 0) && !breakerBar) return null;
			return react.createElement('section', { className: 'dcp-attn', 'aria-label': t('attnTitle') }, duMateRow, raccoonRow, codeartsRow, authBrokenRows, breakerBar);
		}

		function poolOverviewView({ t, pending, totalCard, addSec, attention, receipt, voucherSummary, expiryBar, routesSec }) {
			if (pending) return poolPendingRows(t);
			return react.createElement(react.Fragment, null, totalCard, addSec, attention, receipt, voucherSummary, expiryBar, routesSec);
		}

		function poolOverviewSections(page, data, navigation, drawer, actions) {
			const { t, st, doc, broken } = page;
			const {
				total, accounts, routes, countedRoutes, models, isOff, hasError, hasSynthetic,
				emptyCredits, nowMs, routeNameByKey, qt, breakerLabel,
			} = data;
			const {
				expOpen, setExpOpen, attnOpen, setAttnOpen, distKey, setDistKey, openRouteKey, jumpToRoute,
				openPackages, openModels, focusRoutes,
			} = navigation;
			const { addButton, addOpen, addToggle } = drawer;
			const {
				claim, duMate, duMateBusy, brkBusy, onResetBreaker, checkDuMate, onCheckin, attnRow,
				codeartsRow, authBrokenRows,
			} = actions;
			const { expRoutes, expSorted, missing } = poolExpiryEntries({ countedRoutes, routeRemaining, expiryInfo, nowMs, qt });
			const expiryBar = poolExpiryBar({
				expRoutes, expSorted, missing, expOpen, setExpOpen, previewCount: EXPIRY_PREVIEW_COUNT,
				jumpToRoute, nowMs, qt, t, glyph, icons,
			});

			// 分布条与下方路由共用扣费名次。鼠标悬停和键盘聚焦都能查看金额占比。
			const distRoutes = countedRoutes.filter((r) => r.syntheticBalance !== true && Number.isFinite(Number(r.remaining)) && Number(r.remaining) > 0).sort(byRank);
			const distSum = distRoutes.reduce((s, r) => s + Number(r.remaining), 0);
			const distBar = poolDistBar({
				distRoutes, distSum, distKey, setDistKey, openRouteKey, jumpToRoute, seqClass, routeRank, fmt, t,
			});

			const readable = doc !== undefined && !emptyCredits && !(hasSynthetic && total === 0);
			// 一条路由都没有时只引导接入，不摆出一排零。
			const unset = doc !== undefined && routes.length === 0;
			const totalText = readable ? fmt(total) : unset ? t('noRoutes')
				: (doc === undefined ? t(hasError ? 'unavailable' : 'loading') : t(emptyCredits ? 'unavailable' : 'unlimitedQuota'));
			const totalCard = poolTotalCard({
				t, readable, unset, isOff, emptyCredits, hasSynthetic: doc === undefined ? undefined : hasSynthetic,
				busy: st.busy, totalText, models, routes, accountCount: accounts.length,
				claim, duMateBusy, addOpen, addButton, addToggle, onCheckin, distBar,
				focusRoutes, openModels, openPackages, glyph, icons, refreshPath: REFRESH_PATH,
			});
			// 需要处理的事集中在一处：CodeArts 凭据在前，冷却在后。倒计时每秒变化，不放进播报区。
			const brokenShown = attnOpen ? broken : broken.slice(0, ATTENTION_PREVIEW_COUNT);
			const brokenRest = broken.length - ATTENTION_PREVIEW_COUNT;
			const breakerBar = broken.length === 0 ? null : h('div', { className: 'dcp-brkbar' },
				brokenShown.map((b) => {
					const k = String((b && b.key) || '');
					return attnRow(k, 'warn', routeNameByKey.get(k) || k,
						h(BreakerCountdown, { leftMs: b && b.leftMs, fetchedAt: st.at, kind: breakerLabel(b), onZero: refreshDueBreakers }),
						h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: brkBusy !== '', onClick: () => void onResetBreaker(k) }, t('breakerClearOne')),
						k + ' · ' + String((b && b.kind) || ''));
				}),
				broken.length > 2 ? h('div', { className: 'dcp-attn__foot' },
					brokenRest > 0 ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm', 'aria-expanded': attnOpen ? 'true' : 'false', onClick: () => setAttnOpen(v => !v) },
						attnOpen ? t('showLess') : t('attnMore', { count: brokenRest })) : null,
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--end', disabled: brkBusy !== '', onClick: () => void onResetBreaker('') }, t('breakerClearAll'))) : null);
			const duMateRow = poolDuMateConfirmRow({ duMate, duMateBusy, claim, checkDuMate, attnRow, t });
			const raccoonRow = poolRaccoonConfirmRow({ raccoon: actions.raccoon, onVerifyRaccoon: actions.onVerifyRaccoon, claim, duMateBusy, attnRow, t });
			const attention = poolAttentionSection({ t, duMateRow, raccoonRow, codeartsRow, authBrokenRows, breakerBar });
			return { expSorted, expiryBar, totalCard, attention };
		}

		// 搜索结果与模型页共享同一个索引，路由异常判定由面板传入。
		function poolRouteSearch({ routes, filteredRoutes, models, expSorted, pendingRoute, routeQuery, routeFilter, showAllRoutes }) {
			const modelIndex = new Map();
			for (const m of Array.isArray(models) ? models : []) {
				for (const key of Array.isArray(m?.routes) ? m.routes : []) {
					if (!modelIndex.has(key)) modelIndex.set(key, []);
					modelIndex.get(key).push(m);
				}
			}
			const routeQ = routeQuery.trim().toLowerCase();
			const urgentKeys = new Set(expSorted.filter(item => item.info.urgent).map(item => item.r.key));
			const searchRoutes = !!routeQ || routeFilter !== 'all';
			const visibleRoutes = (showAllRoutes || searchRoutes ? routes : filteredRoutes).filter(r => {
				if (routeFilter === 'attention' && !pendingRoute(r)) return false;
				if (routeFilter === 'soon' && !urgentKeys.has(r.key)) return false;
				return !routeQ || [r.displayName, r.key, r.kind].join(' ').toLowerCase().includes(routeQ) ||
					modelIndex.get(r.key)?.some(m => [m.name, m.id, m.baseName].join(' ').toLowerCase().includes(routeQ));
			});
			const hiddenRouteCount = routes.length - filteredRoutes.length;
			return { modelIndex, searchRoutes, visibleRoutes, hiddenRouteCount };
		}

		function poolSearchBox({ ref, value, setValue, label, t, glyph, icons }) {
			const h = react.createElement;
			return h('label', { className: 'dcp-search', title: t('shortcutSearch') },
				glyph(icons.search, 15),
				h('input', {
					ref, className: 'dcp-input', type: 'search', value, placeholder: label, 'aria-label': label,
					'aria-keyshortcuts': '/', onChange: e => setValue(e.target.value),
				}),
				value ? null : h('kbd', { 'aria-hidden': 'true' }, '/'));
		}

		function poolEmptySearch(text, reset, t) {
			const h = react.createElement;
			return h('div', { className: 'dcp-empty' }, text,
				h('button', { className: 'dcp-btn dcp-btn--ghost dcp-btn--sm', type: 'button', onClick: reset }, t('resetFilters')));
		}

		function poolRoutesSection({
			routes, visibleRoutes, routeRows, searchRoutes, hiddenRouteCount, showAllRoutes, setShowAllRoutes,
			routeSearch, routeQuery, setRouteQuery, routeFilter, setRouteFilter, hasBurnFirst, voucherFirst,
			t, glyph, icons,
		}) {
			if (!routes.length) return null;
			const h = react.createElement;
			const resetRoutes = () => { setRouteQuery(''); setRouteFilter('all'); };
			return h('section', { className: 'dcp-sec dcp-routes' },
				h('div', { className: 'dcp-tools' },
					h('div', { className: 'dcp-sec__head' },
						h('h3', { className: 'dcp-sec__title' }, glyph(icons.routes, 15), t('routesTitle')),
						h('span', { className: 'dcp-result-count' }, searchRoutes ? visibleRoutes.length + ' / ' + routes.length : visibleRoutes.length),
						h('span', { className: 'dcp-sec__note', title: t('orderHint') },
							hasBurnFirst ? t('orderBurnFirst') : (voucherFirst ? t('orderVoucher') : t('orderCredits'))),
						hiddenRouteCount > 0 && !searchRoutes ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end', onClick: () => setShowAllRoutes((v) => !v) },
							showAllRoutes ? t('showLess') : t('showAll', { count: routes.length })) : null),
					h('div', { className: 'dcp-filterbar' },
						poolSearchBox({ ref: routeSearch, value: routeQuery, setValue: setRouteQuery, label: t('findRoute'), t, glyph, icons }),
						h('div', { className: 'dcp-segs', role: 'group', 'aria-label': t('routesTitle') },
							[['all', 'libFilterAll'], ['soon', 'routeSoon'], ['attention', 'routeAttention']].map(([key, label]) =>
								h('button', {
									key, type: 'button', 'aria-pressed': routeFilter === key,
									className: 'dcp-seg' + (routeFilter === key ? ' dcp-seg--on' : ''),
									onClick: () => setRouteFilter(key),
								}, t(label)))))),
				routeRows.length ? h('div', { className: 'dcp-list' }, routeRows) : searchRoutes ? poolEmptySearch(t('routeEmpty'), resetRoutes, t) : null,
			);
		}

		function poolModelLibrarySection({
			doc, hasError, libModels, libFiltered, offersList, modelRoute, setModelRoute, routeNameByKey,
			boostOn, modelSearch, libQuery, setLibQuery, libFilter, setLibFilter, libraryRow,
			t, glyph, icons, closePath,
		}) {
			const h = react.createElement;
			const resetModels = () => { setLibQuery(''); setLibFilter('all'); setModelRoute(''); };
			return h('section', { className: 'dcp-sec dcp-library' },
				h('div', { className: 'dcp-tools' },
					h('div', { className: 'dcp-sec__head' },
						h('h3', { className: 'dcp-sec__title' }, glyph(icons.models, 15), t('modelLibrary')),
						h('span', { className: 'dcp-result-count', title: t('libHint') }, libFiltered.length === libModels.length ? libModels.length : libFiltered.length + ' / ' + libModels.length),
						modelRoute ? h('button', {
							type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--on', onClick: () => setModelRoute(''),
							'aria-label': t('clearFilter'), title: t('clearFilter'),
						}, routeNameByKey.get(modelRoute) || modelRoute, glyph(closePath, 11)) : null,
						boostOn ? react.createElement('span', { className: 'dcp-lib__effort', title: t('autoBoostHint') }, t('effortAuto')) : null),
					libModels.length > 0 ? h('div', { className: 'dcp-filterbar' },
						poolSearchBox({ ref: modelSearch, value: libQuery, setValue: setLibQuery, label: t('libSearchPlaceholder'), t, glyph, icons }),
						h('div', { className: 'dcp-segs', role: 'group' },
							...[['all', 'libFilterAll'], ['free', 'libFilterFree'], ['reasoning', 'libFilterReasoning']].map(([fk, fl]) => h('button', {
								key: fk, type: 'button', 'aria-pressed': libFilter === fk ? 'true' : 'false',
								className: libFilter === fk ? 'dcp-seg dcp-seg--on' : 'dcp-seg',
								onClick: () => setLibFilter(fk),
							}, t(fl))))) : null),
				offersList,
				libModels.length === 0
					? h('div', { className: 'dcp-empty' }, doc === undefined ? (hasError ? t('unavailable') : t('loading')) : t('noModels'))
					: (libFiltered.length === 0 ? poolEmptySearch(t('noModelMatch'), resetModels, t) : h('div', { className: 'dcp-list' }, libFiltered.map(libraryRow))),
			);
		}

		function poolHandlePanelKeyDown(e, {
			view, addOpen, addToggle, routeQuery, setRouteQuery, libQuery, setLibQuery,
			showingPacks, query, setQuery, routeSearch, modelSearch, packageSearch,
			accountCount, setShowPackages, later, refreshAll,
		}) {
			if (!e || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
			const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : '';
			const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
			if (e.key === 'Escape' && addOpen && view === 'overview') {
				e.preventDefault();
				e.stopPropagation();
				addToggle();
				return;
			}
			if (e.key === 'Escape' && inField) {
				if (view === 'overview' && routeQuery) { e.preventDefault(); e.stopPropagation(); setRouteQuery(''); return; }
				if (view === 'models' && libQuery) { e.preventDefault(); e.stopPropagation(); setLibQuery(''); return; }
				if (view === 'detail' && showingPacks && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); return; }
			}
			if (inField) return;
			if (e.key === '/') {
				const target = view === 'overview' ? routeSearch.current : (view === 'models' ? modelSearch.current : (view === 'detail' ? packageSearch.current : null));
				if (target) { e.preventDefault(); target.focus?.(); return; }
				if (view === 'detail' && !showingPacks && accountCount > 0) {
					e.preventDefault();
					setShowPackages(true);
					later(() => packageSearch.current?.focus?.({ preventScroll: true }), 0);
					return;
				}
			}
			if (e.key !== 'r' && e.key !== 'R') return;
			e.preventDefault();
			refreshAll();
		}

		// countedRoutes 已剔除重复钱包、故障和过期快照，券内金额兼容 remaining / remain。
		function poolVoucherSummary({ countedRoutes, voucherOpen, setVoucherOpen, t, fmt, glyph, icons, chevron, clockIso, shortClock }) {
			const h = react.createElement;
			const voucherRoutes = countedRoutes.filter((r) => r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget))));
			if (!voucherRoutes.length) return null;
			const sum = key => voucherRoutes.reduce((total, route) => {
				const value = Number(route[key]);
				return Number.isFinite(value) ? total + value : total;
			}, 0);
			const voucherTotalRemain = sum('remaining');
			const voucherBudget = sum('maxBudget');
			const voucherSpend = sum('spend');
			const allCoupons = voucherRoutes.flatMap(r => Array.isArray(r.coupons) ? r.coupons.filter(Boolean) : []);
			const couponCount = allCoupons.length;
			let soonest = '';
			for (const { expiresSoonest } of voucherRoutes) {
				if (typeof expiresSoonest === 'string' && expiresSoonest && (!soonest || expiresSoonest < soonest)) soonest = expiresSoonest;
			}
			const singleCouponNo = couponCount === 1 ? String((allCoupons[0] && (allCoupons[0].no || allCoupons[0].id)) || '') : '';
			const voucherUsedPct = voucherBudget > 0 ? Math.max(0, Math.min(100, Math.round((voucherSpend / voucherBudget) * 100))) : 0;
			return h('div', { className: 'dcp-card dcp-voucher' },
				h('button', { type: 'button', className: 'dcp-card__head', 'aria-expanded': voucherOpen, onClick: () => setVoucherOpen(v => !v) },
					glyph(icons.voucher, 16),
					h('span', { className: 'dcp-card__title', title: singleCouponNo }, t('voucherBalance')),
					voucherBudget > 0 ? h('span', { className: 'dcp-meter', title: t('voucherSpend', { value: voucherUsedPct + '%' }) },
						h('span', { className: 'dcp-meter__fill', style: { width: (100 - voucherUsedPct) + '%' } })) : null,
					h('span', { className: 'dcp-card__value' }, fmt(voucherTotalRemain),
						voucherBudget > 0 ? h('span', { className: 'dcp-row__of' }, ' / ' + fmt(voucherBudget)) : null), chevron(voucherOpen)),
				voucherOpen ? h('div', { className: 'dcp-voucher__detail' },
				h('div', { className: 'dcp-card__sub', title: soonest !== '' ? clockIso(soonest) : '' }, [
					t('coupons', { count: couponCount }), t('voucherSpend', { value: fmt(voucherSpend) }), t('voucherBudget', { value: fmt(voucherBudget) }),
					soonest !== '' ? t('expiresSoonest', { time: shortClock(soonest) }) : '',
				].filter(Boolean).join(' · ')),
				couponCount > 1 ? allCoupons.map((c, j) => h('div', { className: 'dcp-card__row', key: String(j) },
					h('span', { className: 'dcp-card__rowname' }, String((c && (c.no || c.id || c.description)) || t('voucher'))),
					h('span', { className: 'dcp-row__num', title: c && c.expiryTime ? clockIso(c.expiryTime) : '' },
						fmt(c && (c.remaining ?? c.remain)) + (c && c.expiryTime ? ' · ' + shortClock(c.expiryTime) : '')))) : null) : null,
			);
		}

		function poolExpiryEntries({ countedRoutes, routeRemaining, expiryInfo, nowMs, qt }) {
			const expRoutes = countedRoutes.filter(r => !r.syntheticBalance && routeRemaining(r) > 0);
			const expSorted = expRoutes.map(r => ({ r, info: expiryInfo(r, nowMs, qt) }))
				.filter(x => x.info && x.info.ms > nowMs).sort((x, y) => x.info.ms - y.info.ms);
			return { expRoutes, expSorted, missing: expRoutes.length - expSorted.length };
		}

		function poolExpiryBar({ expRoutes, expSorted, missing, expOpen, setExpOpen, previewCount, jumpToRoute, nowMs, qt, t, glyph, icons }) {
			if (!expRoutes.length) return null;
			const h = react.createElement;
			const expVisible = expOpen ? expSorted : expSorted.slice(0, previewCount);
			const expHiddenCount = expSorted.length - previewCount;
			const expChips = expVisible.map(({ r, info }) => {
				const name = String(r.displayName || r.key);
				const time = creditClock(info.ms, true, nowMs);
				return h('button', {
					type: 'button', key: r.key, title: info.title, onClick: () => jumpToRoute(r.key),
					className: 'dcp-expbar__chip' + (info.urgent ? ' dcp-expbar__chip--soon' : ''),
					'aria-label': [qt('expiryJump', { name }), info.amountText, info.relative, time, info.source].filter(Boolean).join(' · '),
				},
				h('span', { className: 'dcp-expbar__name' }, name),
				info.amountText ? h('span', { className: 'dcp-expbar__amount' }, info.amountText) : null,
				h('span', { className: 'dcp-expbar__time' },
					h('span', { className: 'dcp-expbar__relative' }, info.relative),
					h('time', { dateTime: new Date(info.ms).toISOString() }, time),
					info.source ? h('span', null, info.source) : null));
			});
			return h('section', { className: 'dcp-sec', 'aria-label': qt('expiryTitle') },
				h('div', { className: 'dcp-sec__head' },
					h('h3', { className: 'dcp-sec__title' }, glyph(icons.time, 15), qt('expiryTitle')),
					h('span', { className: 'dcp-sec__note' }, qt('expiryZone') + (missing > 0 ? ' · ' + qt('expiryMissing', { count: missing }) : '')),
					expHiddenCount > 0 ? h('button', {
						type: 'button', className: 'dcp-expbar__toggle dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end',
						'aria-expanded': expOpen, onClick: () => setExpOpen(v => !v),
					}, expOpen ? t('showLess') : qt('expiryMore', { count: expHiddenCount })) : null),
				expChips);
		}

		function poolAccountsSection({
			showingPacks, groupedAccounts, matchingAccounts, positiveCount, hideZero, setHideZero,
			shown, collapsedCount, expanded, setExpanded, q, query, setQuery, packageSearch,
			packageRoute, setPackageRoute, routeNameByKey, cleanAccountLabel, accountPkgName,
			nowMs, shortClock, fmt, t, glyph, icons, closePath,
		}) {
			if (!showingPacks) return null;
			const h = react.createElement;
			return h('section', { className: 'dcp-sec' },
				h('div', { className: 'dcp-sec__head' },
					h('h3', { className: 'dcp-sec__title' }, t('accountsTitle')),
					h('span', { className: 'dcp-sec__note' }, t('packages', { count: groupedAccounts.length }) + ' · ' + t('expiryZone')),
					matchingAccounts.length > positiveCount ? react.createElement('button', {
						type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end', 'aria-pressed': hideZero ? 'true' : 'false',
						onClick: () => setHideZero((v) => !v),
					}, hideZero ? t('showZero', { count: matchingAccounts.length }) : t('hideZero', { count: positiveCount })) : null),
				h('div', { className: 'dcp-filterbar' },
					poolSearchBox({ ref: packageSearch, value: query, setValue: setQuery, label: t('searchPlaceholder'), t, glyph, icons }),
					packageRoute ? h('button', {
						type: 'button', className: 'dcp-btn dcp-btn--on',
						onClick: () => setPackageRoute(''), 'aria-label': t('clearFilter'), title: t('clearFilter'),
					}, routeNameByKey.get(packageRoute) || packageRoute, glyph(closePath, 10)) : null),
				groupedAccounts.length === 0 ? poolEmptySearch(t('noMatch'), () => { setQuery(''); setPackageRoute(''); setHideZero(false); }, t) : null,
				shown.length > 0 ? h('div', { className: 'dcp-pack-list' }, shown.map((g, i) => {
					const a = g.sample;
					const info = cleanAccountLabel(a, i);
					const isZero = (Number.isFinite(g.remain) && g.remain <= 0) || g.earliestMs <= nowMs;
					const expS = g.earliestMs === undefined ? '—' : (g.earliestMs <= nowMs ? t('expiryPast') + ' · ' : '') + shortClock(g.earliestMs);
					return h('div', {
						className: isZero ? 'dcp-row dcp-row--zero' : 'dcp-row',
						key: String((a && a.route) || '') + ':' + accountPkgName(a) + ':' + i,
						title: info.full + (g.count > 1 ? ' · ×' + g.count : ''),
					},
					info.badge ? h('span', { className: 'dcp-tag' }, routeNameByKey.get(a?.route) || info.badge) : null,
					h('span', { className: 'dcp-row__name' }, info.name),
					g.count > 1 ? h('span', { className: 'dcp-row__of' }, '×' + g.count) : null,
					h('span', { className: 'dcp-row__num' }, fmt(g.remain), g.hasSize ? h('span', { className: 'dcp-row__of' }, ' / ' + fmt(g.size)) : null),
					h('span', { className: 'dcp-expiry', title: g.earliestMs === undefined ? t('expiryUnknown') : creditClock(g.earliestMs) + ' UTC+8' }, expS));
				})) : null,
				q !== '' || groupedAccounts.length <= collapsedCount ? null : h('button', {
					type: 'button', className: 'dcp-more', 'aria-expanded': expanded ? 'true' : 'false', onClick: () => setExpanded(!expanded),
				}, expanded ? t('showLess') : t('showAll', { count: groupedAccounts.length })),
			);
		}

		function poolCheckinIssues(rows, sum, t) {
			const group = (key, field, ...states) => {
				if (!(sum[field] > 0)) return '';
				const names = rows.filter(x => x && states.includes(x.state))
					.map(x => String(x.displayName || x.id || '')).filter(Boolean).join('、');
				return t(key, { [field]: sum[field] }) + (names ? '（' + names + '）' : '');
			};
			return group('checkinSummaryManual', 'manual', 'manual')
				+ group('checkinSummaryUnavailable', 'unavailable', 'unavailable', 'signed-out')
				+ group('checkinSummaryFail', 'failed', 'failed');
		}

		function poolCheckinReceipt({ lastCheckin, t, glyph, icons, chevron }) {
			if (!lastCheckin.length) return null;
			const h = react.createElement;
			const success = row => row.state === 'done' || row.state === 'claimed';
			const checkinIssuesCount = lastCheckin.filter(row => !success(row)).length;
			return h('details', { className: 'dcp-receipt' },
				h('summary', { title: t('checkinDetailsHint') }, glyph(icons.checkin, 15), t('checkinDetails'),
					h('span', { className: 'dcp-tag ' + (checkinIssuesCount ? 'dcp-tag--warn' : 'dcp-tag--ok') },
						(lastCheckin.length - checkinIssuesCount) + ' / ' + lastCheckin.length), chevron(false)),
				lastCheckin.map(row => h('div', { className: 'dcp-receipt__row', key: row.id },
					h('span', null, row.displayName || row.id),
					h('span', { className: 'dcp-receipt__note', title: row.note || undefined }, row.note || ''),
					h('span', { className: 'dcp-tag ' + (success(row) ? 'dcp-tag--ok' : 'dcp-tag--warn') },
						t('checkinState_' + String(row.state || 'failed').replace('-', '_'))))));
		}

		function poolDuMateConfirmRow({ duMate, duMateBusy, claim, checkDuMate, attnRow, t }) {
			if (!duMate) return null;
			const h = react.createElement;
			const note = duMate.note || t('dumateHint');
			return attnRow('dumate-checkin', 'warn', 'DuMate', h('span', { style: { whiteSpace: 'normal' } }, note),
				h('span', { className: 'dcp-attn__actions' },
					duMate.canOpen ? h('button', {
						type: 'button', className: 'dcp-btn dcp-btn--sm',
						disabled: duMateBusy || claim === 'busy', onClick: () => void checkDuMate(true),
					}, t('dumateOpen')) : null,
					h('button', {
						type: 'button', className: 'dcp-btn dcp-btn--sm',
						disabled: duMateBusy || claim === 'busy', onClick: () => void checkDuMate(),
					}, t('dumateConfirm'))),
				note);
		}

		function poolRaccoonConfirmRow({ raccoon, claim, duMateBusy, onVerifyRaccoon, attnRow, t }) {
			if (!raccoon) return null;
			const h = react.createElement;
			const points = Number(raccoon.reward);
			const note = Number.isFinite(points) && points > 0 ? t('raccoonReward', { points }) : t('raccoonPending');
			return attnRow('raccoon-checkin', 'warn', t('addRaccoon'), h('span', { style: { whiteSpace: 'normal' } }, note),
				h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm',
					disabled: duMateBusy || claim === 'busy', onClick: () => void onVerifyRaccoon(),
				}, t('raccoonVerify')), note);
		}

		// 仅在用户点击签到或验证且领取预检成功时挂载。第三方 SDK 在不透明来源的 iframe
		// 中运行，不能读取宿主 DOM、凭据或挑战编号。只使用 SDK 返回的真实验证参数。
		function poolCreateRaccoonVerification({ checkinPath, fallbackT }) {
			const h = react.createElement;
			return function RaccoonVerification({ challenge, onVerified, t = fallbackT(), inline = false }) {
				const frame = react.useRef(null);
				const latest = react.useRef(onVerified);
				latest.current = onVerified;
				const [sending, setSending] = react.useState(false);
				react.useEffect(() => {
					const ctrl = new AbortController();
					let submitted = false;
					let stopped = false;
					const end = result => {
						if (stopped) return;
						stopped = true;
						latest.current(result);
					};
					let timer = setTimeout(() => end(), 15000);
					const receive = async e => {
						if (stopped || submitted || e.origin !== 'null' || !frame.current ||
							e.source !== frame.current.contentWindow || e.data?.type !== 'camel-raccoon') return;
						if (e.data.event === 'error') return end();
						if (e.data.event === 'ready') {
							clearTimeout(timer);
							timer = setTimeout(() => end(), 100000);
							return;
						}
						const param = e.data.param;
						if (e.data.event !== 'verify' || typeof param !== 'string' || !param || param.length > 32768) return;
						if (challenge.beginSubmit && !challenge.beginSubmit()) return end();
						submitted = true;
						setSending(true);
						clearTimeout(timer);
						timer = setTimeout(() => ctrl.abort(), 26000);
						let result;
						try {
							const res = await fetch(checkinPath + '/xiaohuanxiong', {
								method: 'POST', credentials: 'same-origin', signal: ctrl.signal,
								headers: { 'content-type': 'application/json', 'x-camel-interactive': '1' },
								body: JSON.stringify({ action: 'complete', challengeId: challenge.challengeId, captchaParam: param }),
							});
							if (res.ok) result = await res.json();
						} catch { /* 网络中断后不自行重放领取 */ }
						if (stopped) return;
						const ok = result?.state === 'claimed' || result?.state === 'done';
						frame.current?.contentWindow?.postMessage({ type: 'camel-result', ok }, '*');
						end(result);
					};
					window.addEventListener('message', receive);
					return () => {
						stopped = true;
						clearTimeout(timer);
						ctrl.abort();
						window.removeEventListener('message', receive);
					};
				}, [challenge.challengeId]);
				return h('section', { className: 'dcp-verify', style: inline ? { position: 'relative', minHeight: 440 } : undefined, role: 'dialog', 'aria-label': t('verifyTitle') },
					h('div', { className: 'dcp-head' },
						h('strong', { className: 'dcp-head__title' }, t('verifyTitle')),
						h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: sending, onClick: () => onVerified() }, t('verifyCancel'))),
					h('div', { className: 'dcp-verify__hint', role: 'status' }, t(sending ? 'verifyPending' : 'verifyHint')),
					h('iframe', { ref: frame, title: t('verifyTitle'), sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', src: '/plugins/dsh-connect/xiaohuanxiong/verify' }));
			};
		}

		function poolSwitchRow({ labelKey, shortKey, hintKey, on, onToggle, prefsReady, prefsBusy, t }) {
			const h = react.createElement;
			return h('button', {
				key: labelKey, type: 'button', className: 'dcp-switch dcp-switch--aux', onClick: onToggle,
				disabled: !prefsReady, 'aria-busy': prefsBusy ? 'true' : 'false', 'aria-pressed': on ? 'true' : 'false',
				title: t(hintKey),
				'aria-label': t(labelKey) + ': ' + (on ? t('autoCheckinOn') : t('autoCheckinOff')),
			},
			h('span', { className: 'dcp-switch__text' },
				h('span', { className: 'dcp-switch__label' }, t(labelKey)),
				h('span', { className: 'dcp-switch__hint' }, t(shortKey))),
			h('span', { className: on ? 'dcp-switch__track dcp-switch__track--on' : 'dcp-switch__track' },
				h('span', { className: 'dcp-switch__knob' })));
		}

		function poolPrefFeedback({ st, loadPrefs, retryLastPref, netText, t }) {
			const h = react.createElement;
			if (st.prefError && st.lastFailedPref) {
				const errLabel = typeof netText === 'function' ? netText(st.prefError, t) : st.prefError;
				return h('div', { className: 'dcp-pref-feedback dcp-pref-feedback--err', role: 'alert' },
					h('span', { title: st.prefError }, t('prefSaveFailed', { error: errLabel })),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: st.prefsBusy, onClick: () => void retryLastPref() }, t('retry')));
			}
			if (st.prefReadError) {
				return h('div', { className: 'dcp-pref-feedback dcp-pref-feedback--err', role: 'alert' },
					h('span', { title: st.prefReadError }, t('prefReadFailed')),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void loadPrefs() }, t('retry')));
			}
			if (st.prefsBusy || st.prefSaved || !st.prefs) {
				return h('div', { className: 'dcp-pref-feedback', role: 'status' },
					st.prefsBusy ? t('prefSaving') : (st.prefSaved ? t('prefSaved') : t('loading')));
			}
			return null;
		}

		function poolPrefsSections({ prefGroups, prefFeedback, t }) {
			const h = react.createElement;
			return prefGroups.map(([titleKey, ...rows], i) => h('section', { className: 'dcp-sec', key: titleKey },
				h('div', { className: 'dcp-sec__head' },
					h('h3', { className: 'dcp-sec__title' }, t(titleKey)),
					i === 0 ? prefFeedback : null),
				h('div', { className: 'dcp-preferences' }, rows)));
		}

		function poolSettingsView({ t, glyph, icons, settingsPath, drafts, accountCount, showingPacks, setShowPackages, accountsSec, prefsSec, note }) {
			const h = react.createElement;
			const detailTabs = accountCount === 0 ? null : h('div', { className: 'dcp-segs dcp-detail__tabs', role: 'group', 'aria-label': t('tabDetail') },
				h('button', { type: 'button', className: 'dcp-seg' + (!showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': !showingPacks ? 'true' : 'false', onClick: () => setShowPackages(false) }, glyph(icons.detail, 14), t('prefTab')),
				h('button', { type: 'button', className: 'dcp-seg dcp-packages-tab' + (showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': showingPacks ? 'true' : 'false', onClick: () => setShowPackages(true) }, glyph(icons.packs, 14), t('packsTab'),
					h('span', { className: 'dcp-result-count' }, String(accountCount))));
			return h(react.Fragment, null, detailTabs, showingPacks ? accountsSec : h('div', { className: 'dcp-prefs-grid' }, prefsSec, h(PoolRouteProxySettings, { t, settingsPath, drafts })), note);
		}

		function poolSettingsSections(page, data, navigation) {
			const { t, st, doc } = page;
			const { accounts, nowMs, accountRemain, livePack, routeNameByKey, mergeOn, showRoutesOn, boostOn } = data;
			const {
				expanded, setExpanded, hideZero, setHideZero, packageRoute, setPackageRoute, packageSearch,
				query, setQuery, showingPacks,
			} = navigation;
			const q = String(query || '').trim().toLowerCase();
			const matchingAccounts = !showingPacks ? [] : accounts.filter(a => (!packageRoute || a?.route === packageRoute) &&
				(!q || [a?.route, routeNameByKey.get(a?.route), accountPkgName(a)].join(' ').toLowerCase().includes(q)));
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
			const sz = Number(a && (a.size ?? a.total)); if (Number.isFinite(sz)) { g.size += sz; g.hasSize = true; }
			}
			return out.sort((a, b) => (a.earliestMs ?? Infinity) - (b.earliestMs ?? Infinity));
			})();
			const shown = expanded || q !== '' ? groupedAccounts : groupedAccounts.slice(0, COLLAPSED_COUNT);
			const autoOn = (st.prefs && st.prefs.autoCheckin) === true;
			const costOn = (st.prefs && st.prefs.poolCostFirst) === true;
			const voucherPrefOn = (st.prefs && st.prefs.poolVoucherFirst) === true;
			const poolOn = (st.prefs && st.prefs.poolEnabled) !== false;
			const burnOn = (st.prefs && st.prefs.poolBurnExpiringFirst) !== false;
			const prefsReady = st.prefs !== undefined && !st.prefsBusy;
			function auxSwitchRow(labelKey, shortKey, hintKey, on, onToggle) {
				return poolSwitchRow({ labelKey, shortKey, hintKey, on, onToggle, prefsReady, prefsBusy: st.prefsBusy, t });
			}
			const prefGroups = [
				['prefsGeneral',
					auxSwitchRow('poolEnabled', 'poolEnabledShort', 'poolEnabledHint', poolOn, () => void setPref('poolEnabled', !poolOn)),
					auxSwitchRow('autoCheckin', 'autoCheckinShort', 'autoCheckinHint', autoOn, () => void setAutoCheckin(!autoOn))],
				['prefsOrder',
					auxSwitchRow('burnExpiring', 'burnExpiringShort', 'burnExpiringHint', burnOn, () => void setPref('poolBurnExpiringFirst', !burnOn)),
					auxSwitchRow('voucherFirstPref', 'voucherFirstShort', 'voucherFirstHint', voucherPrefOn, () => void setPref('poolVoucherFirst', !voucherPrefOn))],
				['prefsModels',
					auxSwitchRow('mergeModels', 'mergeModelsShort', 'mergeModelsHint', mergeOn, () => void setPref('poolMergeModels', !mergeOn)),
					auxSwitchRow('costFirst', 'costFirstShort', 'costFirstHint', costOn, () => void setPref('poolCostFirst', !costOn)),
					auxSwitchRow('showRoutes', 'showRoutesShort', 'showRoutesHint', showRoutesOn, () => void setPref('poolShowRoutes', !showRoutesOn)),
					auxSwitchRow('autoBoost', 'autoBoostShort', 'autoBoostHint', boostOn, () => void setPref('poolAutoBoostEffort', !boostOn))],
			];
			// —— 设置与套餐页签 ——
			const prefFeedback = poolPrefFeedback({ st, loadPrefs, retryLastPref, netText, t });
			const prefsSec = poolPrefsSections({ prefGroups, prefFeedback, t });

			const accountsSec = poolAccountsSection({
				showingPacks, groupedAccounts, matchingAccounts, positiveCount, hideZero, setHideZero,
				shown, collapsedCount: COLLAPSED_COUNT, expanded, setExpanded, q, query, setQuery, packageSearch,
				packageRoute, setPackageRoute, routeNameByKey, cleanAccountLabel, accountPkgName,
				nowMs, shortClock, fmt, t, glyph, icons, closePath: CLOSE_PATH,
			});
			const note = doc === undefined ? null : h('div', { className: 'dcp-note' },
				t('patch', { patch: String(doc.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(st.at) }));
			return { prefsSec, accountsSec, note };
		}

		function usePoolUsage(live, pollMs, timeoutMs) {
			const POOL_USAGE_PATH = '/plugins/dsh-connect/usage';
			const [doc, setDoc] = react.useState(undefined);
			const [failed, setFailed] = react.useState(false);
			const [busy, setBusy] = react.useState(false);
			const [retrying, setRetrying] = react.useState(false);
			const loadRef = react.useRef(undefined);
			react.useEffect(() => {
				if (live !== true) {
					setBusy(false);
					setRetrying(false);
					return undefined;
				}
				let alive = true;
				let inFlight = false;
				let activeCtrl = null;
				let retryTimer;
				let lastVisAt = 0;
				const delays = [1000, 3000, 6000];
				const stopRetry = () => { clearTimeout(retryTimer); retryTimer = undefined; };
				const load = async (attempt = 0) => {
					if (!alive || inFlight || document.visibilityState === 'hidden') return;
					stopRetry();
					inFlight = true;
					setBusy(true);
					setFailed(false);
					setRetrying(attempt > 0);
					const ctrl = new AbortController();
					activeCtrl = ctrl;
					try {
						const value = await getJson(POOL_USAGE_PATH, timeoutMs + attempt * 6000, ctrl.signal);
						if (!alive || activeCtrl !== ctrl) return;
						if (value?.ok === true && value.windows?.day && typeof value.windows.day === 'object') setDoc(value);
						else setFailed(true);
					} catch (error) {
						if (!alive || activeCtrl !== ctrl) return;
						if (error?.transient !== false && attempt < delays.length) {
							setRetrying(true);
							retryTimer = setTimeout(() => { retryTimer = undefined; void load(attempt + 1); }, delays[attempt]);
						} else setFailed(true);
					} finally {
						if (activeCtrl === ctrl) {
							activeCtrl = null;
							inFlight = false;
							if (alive && retryTimer === undefined) { setBusy(false); setRetrying(false); }
						}
					}
				};
				const pause = () => {
					stopRetry();
					const ctrl = activeCtrl;
					activeCtrl = null;
					inFlight = false;
					ctrl?.abort();
				};
				const safeLoad = () => { if (retryTimer === undefined) void load(); };
				const onVis = () => {
					if (document.visibilityState === 'hidden') {
						if (inFlight || retryTimer !== undefined) {
							pause();
							lastVisAt = 0;
							setBusy(false);
							setRetrying(false);
						}
						return;
					}
					if (document.visibilityState !== 'visible') return;
					const now = Date.now();
					if (now - lastVisAt < 15000) return;
					lastVisAt = now;
					safeLoad();
				};
				loadRef.current = load;
				safeLoad();
				const timer = setInterval(safeLoad, pollMs);
				document.addEventListener('visibilitychange', onVis);
				return () => {
					alive = false;
					pause();
					clearInterval(timer);
					document.removeEventListener('visibilitychange', onVis);
					loadRef.current = undefined;
				};
			}, [live, pollMs, timeoutMs]);
			const reload = react.useCallback(() => { void loadRef.current?.(); }, []);
			return { doc, failed, busy, retrying, reload };
		}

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
			const h = react.createElement;
			return h('section', { className: 'dcp-sec dcp-health' },
				h('div', { className: 'dcp-sec__head' }, h('h3', { className: 'dcp-sec__title' }, t('healthTitle'))),
				h('div', { className: 'dcp-usage__muted' }, routes.length ? t('healthHint') : t('healthNone')),
				routes.length ? h('div', { className: 'dcp-health__row dcp-health__head' },
					h('span', { className: 'dcp-plat__name' }, t('healthRoute')),
					h('span', { className: 'dcp-health__days' }, ...routes[0].days.filter(Boolean).map(d =>
						h('span', { key: d.date, title: d.date }, String(d.date).slice(-2)))),
					h('span', { className: 'dcp-health__rate' }, t('healthRate'))) : null,
				...routes.map(r => {
					const rate = Number.isFinite(r.successRate) ? r.successRate + '% · ' + count(r) : t('healthNone');
					return h('div', { key: r.key, className: 'dcp-health__row' },
						h('span', { className: 'dcp-plat__name', title: r.displayName || r.key }, r.displayName || r.key),
						h('span', { className: 'dcp-health__days' }, ...r.days.filter(Boolean).map(d => {
							const [tone, mark] = d.failed ? (d.served ? ['warn', '!'] : ['err', '×']) : (d.served ? ['ok', '✓'] : ['idle', '–']);
							const label = d.date + ' · ' + (d.served || d.failed ? count(d) : t('healthNone'));
							return h('span', { key: d.date, className: 'dcp-health__day dcp-health__day--' + tone,
								title: label, role: 'img', 'aria-label': label }, mark);
						})),
						h('span', { className: 'dcp-health__rate', title: rate }, rate));
				}));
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
			const title = h('h3', { className: 'dcp-sec__title' }, t('forecastTitle'));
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
			const tags = (...items) => items.some(Boolean) ? h('div', { className: 'dcp-forecast__tags' }, ...items) : null;
			function estimate(balance, spent) {
				if (balance === 0) return { label: t('forecastEmpty') };
				if (dayCount < 3) return { label: t('forecastWait') };
				if (!spent) return { label: t('forecastIdle') };
				const avg = spent / dayCount;
				const days = balance / avg;
				const label = days > 365 ? t('forecastFar') : days < 0.1 ? t('forecastSoon')
					: t('forecastDays', { n: fmt(days >= 10 ? Math.round(days) : Math.round(days * 10) / 10) });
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
					t('forecastExpiry', { date: date(expiry - 1) }) : '';
				return h('div', { key, className: 'dcp-forecast__row' },
					h('div', { className: 'dcp-route-card__line' },
						h('span', { className: 'dcp-row__name' }, route.displayName || key),
						h('span', { className: 'dcp-row__num' }, result.label)),
					muted([route.balanceOwner ? t('forecastShared') : '', left(balance), result.detail].filter(Boolean).join(' · ')),
					tags(result.low ? tag(t('forecastLow')) : null, risk ? tag(expiryText) : null));
			});
			return h('section', { className: 'dcp-forecast' },
				h('div', { className: 'dcp-forecast__heading' }, title, h('div', { className: 'dcp-forecast__value' }, total.label)),
				muted([left(balance), t('forecastToday', { n: fmt(today) }), total.detail].filter(Boolean).join(' · ')),
				tags(total.low ? tag(t('forecastLow')) : null, expiryRisk ? tag(t('forecastRisk')) : null),
				h('details', null, h('summary', null, t('forecastBreakdown', { n: rows.length })), ...breakdown,
					dayCount >= 3 ? muted(t('forecastBasis', { n: dayCount })) : null));
		}

		const poolUsageMetrics = { requests: 'usageRequests', tokens: 'usageTokensShort', credits: 'usageCreditsShort' };
		function poolMetric(row, key) {
			if (key === 'tokens') {
				const tok = row?.tokens;
				return Number(tok?.total) || (Number(tok?.input) || 0) + (Number(tok?.output) || 0);
			}
			if (key === 'rate') {
				const ok = Number(row?.served) || 0;
				const attempts = ok + (Number(row?.failed) || 0);
				return attempts ? ok / attempts * 100 : null;
			}
			return Number(row?.[key]) || 0;
		}

		// 固定近 14 天，读取日期而非缓存整条记录，刷新后选中的日期仍展示最新数据。
		function poolUsageTrend({ trend, metric, setMetric, selected, setSelected, hover, setHover, t, fmt, short }) {
			const h = react.createElement;
			const amount = d => poolMetric(d, metric);
			const peak = trend.reduce((max, d) => !max || amount(d) >= amount(max) ? d : max, null);
			const max = amount(peak);
			const active = trend.find(d => d.date === selected) || peak;
			const current = trend.find(d => d.date === hover) || active;
			const day = d => String(d.date).slice(5);
			const label = d => t('trendReadout', { date: day(d), requests: fmt(d.requests), credits: fmt(d.credits) }) +
				' · ' + t('usageTokensShort') + ' ' + fmt(poolMetric(d, 'tokens'));
			const move = (e, index) => {
				const key = e.key;
				const target = key === 'Home' ? 0 : key === 'End' ? trend.length - 1
					: key === 'ArrowRight' ? index + 1 : key === 'ArrowLeft' ? index - 1 : null;
				if (target === null || e.altKey || e.ctrlKey || e.metaKey) return;
				e.preventDefault();
				e.stopPropagation();
				e.currentTarget.parentElement.children[Math.max(0, Math.min(target, trend.length - 1))].focus();
			};
			const metrics = Object.keys(poolUsageMetrics);
			const heading = h('div', { className: 'dcp-sec__head' },
				h('h3', { className: 'dcp-sec__title' }, t('usageTrend')),
				h('div', { className: 'dcp-segs', role: 'group', 'aria-label': t('usageTrend') },
					...metrics.map(k => h('button', { type: 'button', key: k, className: 'dcp-seg' + (metric === k ? ' dcp-seg--on' : ''),
						'aria-pressed': metric === k, onClick: () => { setMetric(k); setSelected(null); setHover(null); } }, t(poolUsageMetrics[k])))));
			if (!max) return h('section', { className: 'dcp-sec dcp-usage__chart' }, heading, h('div', { className: 'dcp-empty' }, t('usageEmpty')));
			const marks = trend.length < 7 ? [0, trend.length - 1] : [0, Math.round((trend.length - 1) / 3), Math.round((trend.length - 1) * 2 / 3), trend.length - 1];
			return h('section', { className: 'dcp-sec dcp-usage__chart' }, heading,
				h('div', { className: 'dcp-usage__trend', role: 'group', 'aria-label': t('usageTrend') + ' · ' + t(poolUsageMetrics[metric]),
					onMouseLeave: () => setHover(null) }, ...trend.map((d, index) => {
					const value = amount(d);
					const select = () => { setHover(null); setSelected(d.date); };
					return h('button', { key: d.date, type: 'button', tabIndex: d === active ? 0 : -1,
						className: 'dcp-usage__trend-col' + (d === current ? ' dcp-usage__trend-col--active' : ''),
						'aria-label': label(d), 'aria-pressed': d === active,
						onMouseEnter: () => setHover(d.date), onClick: select, onFocus: select,
						onKeyDown: e => move(e, index) },
						value > 0 ? h('span', { className: 'dcp-usage__trend-bar', style: { height: Math.max(3, 100 * value / max) + '%' } }) : null);
				})),
				h('div', { className: 'dcp-usage__trend-labels', 'aria-hidden': 'true', style: { gridTemplateColumns: 'repeat(' + trend.length + ',minmax(0,1fr))' } },
					...[...new Set(marks)].map(i => h('span', { key: i, style: { gridColumn: String(i + 1) } }, day(trend[i])))),
				h('div', { className: 'dcp-usage__trend-readout', title: label(current) },
					h('time', { dateTime: current.date }, day(current)),
					...metrics.map(k => h('span', { key: k, className: metric === k ? 'dcp-usage__selected' : '' },
						t(poolUsageMetrics[k]), ' ', h('strong', null, short(poolMetric(current, k)))))));
		}

		function PoolUsageSection(props) {
		const { fmt, pct } = props;
		const h = react.createElement;
		function tokenTotal(obj) {
		return poolMetric(obj, 'tokens');
		}
		const t = props.t;
		const doc = props.doc;
		const [win, setWin] = react.useState('day');
		const [showIdle, setShowIdle] = react.useState(false); // ux-v33: 零活动平台默认折叠
		const [hoveredDay, setHoveredDay] = react.useState(null);
		const [selectedDay, setSelectedDay] = react.useState(null);
		const [metric, setMetric] = react.useState('requests');
		const [sort, setSort] = react.useState({ key: 'credits', desc: true });
		const [expanded, setExpanded] = react.useState(null);
		const hasDay = Boolean(doc?.windows?.day);
		const memo = (fn, deps) => (typeof react.useMemo === 'function' ? react.useMemo(fn, deps) : fn());
		// 上万的数字缩写成「万 / 亿」或 K / M，完整数值放在 title。宿主没有紧凑格式时按原样显示。
		const short = memo(() => {
			let compact;
			try { compact = new Intl.NumberFormat(t('numberLocale'), { notation: 'compact', maximumFractionDigits: 1 }); } catch { /* 旧宿主 */ }
			return value => (compact && Math.abs(Number(value)) >= 10000 ? compact.format(Number(value)) : fmt(value));
		}, [t, fmt]);
		const forecastEl = memo(() => (!hasDay || props.failed ? null : poolForecast(doc, props)), [hasDay, props.failed, doc, props.routes, props.measuredBalance, t, fmt]);
		const healthEl = memo(() => (!hasDay ? null : poolRouteHealth(doc.health, t, fmt)), [hasDay, doc && doc.health, t, fmt]);
		const bodyMemo = memo(() => {
		if (!hasDay) return null;
		const w = doc.windows[win] || doc.windows.day;
		const platforms = Array.isArray(w.platforms) ? w.platforms.filter(Boolean) : [];
		const isIdlePlat = (p) => (Number(p.requests) || 0) === 0 && (Number(tokenTotal(p)) || 0) === 0 && (Number(p.credits) || 0) === 0;
		const idleCount = platforms.filter(isIdlePlat).length;
		const shownPlatforms = showIdle ? platforms : platforms.filter((p) => !isIdlePlat(p));
		// 始终排序副本，避免污染筛选窗口和轮询缓存。没有尝试记录的成功率两种方向都排在最后。
		const sorted = shownPlatforms.slice().sort((a, b) => {
			const x = poolMetric(a, sort.key), y = poolMetric(b, sort.key);
			if (x === null || y === null) return Number(x === null) - Number(y === null);
			return sort.desc ? y - x : x - y;
		});
		const stat = (label, value, full, sub) => h('div', { key: label, className: 'dcp-usage__stat' },
			h('div', { className: 'dcp-usage__stat-label' }, label),
			h('div', { className: 'dcp-usage__stat-value', title: full }, value),
			sub ? h('div', { className: 'dcp-usage__stat-sub' }, sub) : null);
		const inTok = Number(w.tokens && w.tokens.input) || 0;
		const cacheTok = Number(w.tokens && w.tokens.cacheRead) || 0;
		// OpenAI 口径的输入已含缓存读取，只有读取量超过输入时才说明上游把两者分开报。
		const promptTok = cacheTok > inTok ? inTok + cacheTok : inTok;
		const cacheHit = promptTok > 0 ? Math.round((cacheTok / promptTok) * 100) : null;
		const reqOk = Number(w.served) || 0;
		const reqFail = Number(w.failed) || 0;
		const reqRate = (reqOk + reqFail) > 0 ? Math.round((reqOk / (reqOk + reqFail)) * 100) : null;
		const crossYear = w.from && w.to && String(w.from).slice(0, 4) !== String(w.to).slice(0, 4);
		const rangeShort = [...new Set([w.from, w.to].map(d => String(d || '').slice(crossYear ? 0 : 5)))].filter(Boolean).join(' – ');
		const allCredits = Number(doc.windows && doc.windows.all && doc.windows.all.credits) || 0;
		const curCredits = Number(props.currentCredits);
		const creditsInflated = win === 'all' && Number.isFinite(curCredits) && curCredits > 0 && allCredits > curCredits * 3 && (allCredits - curCredits) > 1000;
		const statsGrid = h('div', { className: 'dcp-usage__grid' },
			h('div', { className: 'dcp-usage__pair' },
				stat(t('usageCredits'), short(w.credits), fmt(w.credits), t('usageDrop')),
				stat(t('usageRequests'), short(w.requests), fmt(w.requests), [
					reqRate !== null ? t('usageSuccess', { value: reqRate }) : '', t('usageFailedCount', { n: fmt(reqFail) }),
				].filter(Boolean).join(' · '))),
			h('div', { className: 'dcp-usage__pair' },
				stat(t('usageTokens'), short(tokenTotal(w)), fmt(tokenTotal(w)),
					t('usageSplit', { input: short(inTok), output: short(Number(w.tokens && w.tokens.output) || 0) })),
				stat(t('usageCache'), cacheHit === null ? '—' : cacheHit + '%', fmt(cacheTok), t('usageCacheRead', { n: short(cacheTok) }))));
		const cell = (value, title, className) => h('span', { role: 'cell', className: 'dcp-plat__num' + (className ? ' ' + className : ''), title }, value);
		const head = ([key, label]) => {
			const direction = sort.key !== key ? 'none' : sort.desc ? 'descending' : 'ascending';
			return h('span', { key, role: 'columnheader', 'aria-sort': direction, className: 'dcp-plat__num' },
				h('button', { type: 'button', className: 'dcp-plat__sort', onClick: () => setSort(prev => ({ key, desc: prev.key !== key || !prev.desc })) },
					t(label), h('svg', { viewBox: '0 0 10 12', width: 9, height: 12, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4 },
						h('path', { d: 'M2 4.5 5 1.5 8 4.5', opacity: direction === 'descending' ? 0.22 : 1 }),
						h('path', { d: 'M2 7.5 5 10.5 8 7.5', opacity: direction === 'ascending' ? 0.22 : 1 }))));
		};
		const platformList = !sorted.length ? h('div', { className: 'dcp-empty' }, t('usageEmpty'))
			: h('div', { role: 'table', 'aria-label': t('usageByPlatform') },
				h('div', { className: 'dcp-plat__row dcp-plat__row--head', role: 'row' },
					h('span', { role: 'columnheader' }, t('usagePlatform')),
					...Object.entries({ ...poolUsageMetrics, rate: 'healthRate' }).map(head)),
				...sorted.map((p) => {
					const reqs = Number(p.requests) || 0;
					const name = String(p.displayName || p.name || p.key || '—');
					const id = p.key || name;
					const open = expanded === id;
					const models = Array.isArray(p.models) ? p.models.filter(m => m?.name) : [];
					const sharePct = (Number(w.requests) || 0) > 0 ? Math.round((reqs / (Number(w.requests) || 1)) * 100) : 0;
					const servedN = Number(p.served) || 0;
					const failedN = Number(p.failed) || 0;
					const okRate = (servedN + failedN) > 0 ? Math.round((servedN / (servedN + failedN)) * 100) : null;
					const count = t('healthCount', { ok: fmt(servedN), total: fmt(servedN + failedN) });
					const share = t('usageShare', { value: sharePct });
					return h('div', { key: id, role: 'rowgroup' },
						h('div', { className: 'dcp-plat__row dcp-plat__data', role: 'row' },
							h('span', { role: 'cell', className: 'dcp-plat__name' },
								h('button', { type: 'button', className: 'dcp-plat__toggle', 'aria-expanded': open, title: name + ' · ' + share,
									onClick: () => setExpanded(prev => prev === id ? null : id) },
									h('svg', { width: 10, height: 12, viewBox: '0 0 10 12', 'aria-hidden': 'true', className: 'dcp-chev' + (open ? ' dcp-chev--open' : '') },
										h('path', { d: 'M3.5 2.5 7 6 3.5 9.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })),
									h('span', null, name))),
							cell(short(reqs), fmt(reqs)),
							cell(short(tokenTotal(p)), fmt(tokenTotal(p))),
							cell(short(Number(p.credits) || 0), fmt(Number(p.credits) || 0), 'dcp-plat__credits'),
							cell(okRate === null ? '—' : okRate + '%', count, okRate === null || okRate >= 95 ? '' : (okRate >= 70 ? 'dcp-warn' : 'dcp-err')),
							h('span', { className: 'dcp-plat__bar', title: share, 'aria-hidden': 'true' },
								h('span', { className: 'dcp-plat__fill', style: { display: 'block', width: pct(reqs, w.requests) + '%' } }))),
						open ? h('div', { role: 'row' }, h('div', { role: 'cell', 'aria-colspan': 5, className: 'dcp-plat__details' },
							h('strong', null, name),
							h('div', null, [share, count, t('usageFailedCount', { n: fmt(failedN) })].join(' · ')),
							h('div', null, t('usageSplit', { input: fmt(p.tokens?.input), output: fmt(p.tokens?.output) }), ' · ', t('usageCacheRead', { n: fmt(p.tokens?.cacheRead) })),
							models.length ? h('div', { className: 'dcp-plat__breakdown' },
								h('div', { className: 'dcp-plat__model' }, h('span', null, t('usageTopModels')), h('span', null, t('usageRequests')), h('span', null, t('usageTokensShort'))),
								...models.map(m => h('div', { key: m.name, className: 'dcp-plat__model' },
									h('span', null, m.name), h('span', null, fmt(m.requests)), h('span', null, fmt(tokenTotal(m)))))) : null)) : null);
				}));
		return { w, rangeShort, statsGrid, creditsInflated, platformList, idleCount };
		}, [hasDay, doc, win, showIdle, sort, expanded, props.currentCredits, t, fmt, pct, short]);
		const retryButton = () => h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: props.busy, onClick: props.reload }, props.busy ? t('refreshing') : t('retry'));
		const retryStatus = props.retrying ? h('div', { className: 'dcp-live', role: 'status' }, t('usageRetrying')) : null;
		if (!hasDay) {
			if (retryStatus) return h('div', null, retryStatus, poolPendingRows(t));
			if (!props.failed && doc === undefined) return poolPendingRows(t);
			return h('div', { className: 'dcp-empty' }, t('usageFailed'), h('div', { style: { marginTop: '10px' } }, retryButton()));
		}
		const labels = { day: 'usageDay', week: 'usageWeek', month: 'usageMonth', all: 'usageAll' };
		const { w, rangeShort, statsGrid, creditsInflated, platformList, idleCount } = bodyMemo;
		const trend = Array.isArray(doc.trend) ? doc.trend.filter(d => d?.date) : [];
		return h('div', { className: 'dcp-usage' },
			retryStatus,
			props.failed ? h('div', { className: 'dcp-live dcp-live--err', role: 'status', style: { margin: '0 0 16px' } }, h('span', null, t('usageFailed')), retryButton()) : null,
			h('div', { className: 'dcp-usage__bar' },
				h('div', { className: 'dcp-segs', role: 'group', 'aria-label': t('usageRange') }, ...Object.keys(labels).map((k) => h('button', {
					key: k, type: 'button', className: k === win ? 'dcp-seg dcp-seg--on' : 'dcp-seg',
					'aria-pressed': k === win ? 'true' : 'false', disabled: !doc.windows[k], onClick: () => setWin(k),
				}, t(labels[k])))),
				h('span', { className: 'dcp-usage__range', title: t('usageRange') + ' ' + String(w.from) + ' ～ ' + String(w.to) + ' · ' + String(doc.timezone) }, rangeShort)),
			statsGrid,
			creditsInflated ? h('div', { className: 'dcp-usage__warn' }, t('usageWarn')) : null,
			poolUsageTrend({ trend, metric, setMetric, selected: selectedDay, setSelected: setSelectedDay, hover: hoveredDay, setHover: setHoveredDay, t, fmt, short }),
			h('section', { className: 'dcp-sec' },
				h('div', { className: 'dcp-sec__head' }, h('h3', { className: 'dcp-sec__title' }, t('usageByPlatform')),
					idleCount > 0 ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end', 'aria-pressed': showIdle ? 'true' : 'false', onClick: () => setShowIdle((v) => !v) },
						showIdle ? t('hideIdle') : t('showIdle', { count: idleCount })) : null),
				platformList),
			forecastEl,
			healthEl,
			h('div', { className: 'dcp-usage__foot' }, t('usageLedger', { n: String((doc.ledger && doc.ledger.days) || 0) }) + ' · ' + t('usageNote')));
		}

		// 到期日历：按临期档筛选、按日展开套餐，分级配色并兼顾窄屏长名称与键盘焦点。
		function PoolCalendarView({ t, fmt, at, chevron }) {
			const h = react.createElement;
			const [data, setData] = react.useState(null);
			const [failed, setFailed] = react.useState(false);
			const [tier, setTier] = react.useState('all');
			const [collapsed, setCollapsed] = react.useState({});
			react.useEffect(() => {
				const controller = new AbortController();
				const { signal } = controller;
				let active = true;
				getJson('/plugins/dsh-connect/calendar', 30000, signal)
					.then(doc => {
						if (!doc?.totals || !Array.isArray(doc.days)) throw new Error('unexpected payload');
						if (active) { setData(doc); setFailed(false); }
					})
					.catch(() => { if (active) setFailed(true); });
				return () => { active = false; controller.abort(); };
			}, [at]);
			if (failed || !data) return h('div', { role: 'status' }, failed ? t('calendarError') : t('loading'));
			const totals = data.totals;
			const tiers = ['all', '24h', '7d', '30d', 'later'];
			const label = value => value === 'all' ? t('calendarAll')
				: value === '24h' ? t('calendar24h')
				: value === '7d' ? t('calendar7d')
				: value === '30d' ? t('calendar30d') : t('calendarLater');
			const days = data.days
				.map(day => ({ ...day, items: day.items.filter(row => tier === 'all' || row.tier === tier) }))
				.map(day => {
					const known = day.items.filter(row => !row.estimated && Number.isFinite(row.amount));
					return { ...day, amount: !known.length ? null
						: tier === 'all' ? day.amount : known.reduce((sum, row) => sum + row.amount, 0) };
				})
				.filter(day => day.items.length);
			return h('section', { className: 'dcp-sec' },
				h('h3', { className: 'dcp-sec__title' }, t('calendarTotals')),
				h('div', { className: 'dcp-cal__totals' },
					h('span', null, '24h ' + fmt(totals.within24h)),
					h('span', null, '7d ' + fmt(totals.within7d)),
					h('span', null, '30d ' + fmt(totals.within30d))),
				h('div', { className: 'dcp-segs dcp-cal__filters', role: 'group', 'aria-label': t('calendarFilter') },
					tiers.map(value => h('button', { key: value, type: 'button', className: 'dcp-seg' + (tier === value ? ' dcp-seg--on' : ''),
						'aria-pressed': tier === value, onClick: () => setTier(value) }, label(value)))),
				days.length ? days.map(day => {
					const open = !collapsed[day.date];
					return h('section', { key: day.date, className: 'dcp-cal__day' },
						h('button', { type: 'button', className: 'dcp-cal__head', 'aria-expanded': open,
							onClick: () => setCollapsed(state => ({ ...state, [day.date]: open })) },
							h('span', { className: 'dcp-cal__date' }, day.date),
							h('span', { className: 'dcp-cal__amount' }, day.amount == null ? '—' : fmt(day.amount)),
							h('span', { className: 'dcp-cal__count' }, t('calendarItems', { count: day.items.length })),
							chevron(open)),
						open && h('div', { className: 'dcp-cal__items' },
							day.items.map((row, i) => h('div', { key: i, className: 'dcp-cal__item', title: row.expiresAt },
								h('span', { className: 'dcp-tag dcp-cal__tag dcp-cal__tag--' + row.tier },
									label(row.tier)),
								h('span', { className: 'dcp-cal__name' },
									[row.displayName, row.packageName, row.estimated && t('expiryEstimated')].filter(Boolean).join(' · ') || row.route),
								h('span', { className: 'dcp-cal__num' }, row.amount == null ? '—' : fmt(row.amount))))));
				}) : h('p', { className: 'dcp-cal__empty' }, t('calendarEmpty')));
		}

		// 自定义路由代理：按协议校验端口与 IPv6，粘贴自动清理，保存失败可重试，窄屏逐行堆叠。
		function PoolRouteProxySettings({ t, settingsPath, drafts }) {
			const h = react.createElement;
			const [rows, setRows] = react.useState([]);
			const [busy, setBusy] = react.useState(false);
			const [status, setStatus] = react.useState(null);
			const [pasted, setPasted] = react.useState({});
			const request = react.useRef(null);

			function proxyError(text) {
				const raw = typeof text === 'string' ? text.trim() : '';
				if (!raw) return 'proxyErrEmpty';
				if (raw.length > 2048) return 'proxyErrLong';
				if (raw.includes('\\')) return 'proxyErrPath';
				if (/\s/.test(raw)) return 'proxyErrSpace';
				const match = /^(https?|socks5):\/\/([^/?#]*)(.*)$/i.exec(raw);
				if (!match) return 'proxyErrScheme';
				if (raw.includes('@')) return 'proxyErrAuth';
				if (match[3] && match[3] !== '/') return 'proxyErrPath';
				const authority = match[2];
				let host = authority;
				let port = '';
				if (authority.startsWith('[')) {
					const end = authority.indexOf(']');
					if (end < 0) return 'proxyErrIpv6';
					host = authority.slice(0, end + 1);
					const tail = authority.slice(end + 1);
					if (tail && !tail.startsWith(':')) return 'proxyErrPort';
					port = tail.slice(1);
					if (!/^\[[0-9a-f:.]+\]$/i.test(host)) return 'proxyErrIpv6';
				} else {
					const index = authority.lastIndexOf(':');
					if (index >= 0) {
						host = authority.slice(0, index);
						port = authority.slice(index + 1);
					}
					if (host.includes(':')) return 'proxyErrIpv6';
				}
				if (!host) return 'proxyErrHost';
				if (authority.endsWith(':') || (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535))) return 'proxyErrPort';
				if (!port && match[1].toLowerCase() === 'socks5') return 'proxyErrSocksPort';
				try {
					if (!new URL(raw).hostname) return 'proxyErrHost';
				} catch {
					return /[\[\]]/.test(host) ? 'proxyErrIpv6' : 'proxyErrHost';
				}
				return '';
			}

			async function submit(patch) {
				if (patch && request.current) return;
				request.current?.abort();
				const ctrl = new AbortController();
				request.current = ctrl;
				setBusy(true);
				setStatus(null);
				try {
					const doc = patch
						? await postJson(settingsPath, { routeProxy: patch }, 15000, {}, ctrl.signal)
						: await getJson(settingsPath + '?section=routeProxies', 15000, ctrl.signal);
					if (!Array.isArray(doc?.routeProxies)) throw new Error('unexpected payload');
					if (request.current !== ctrl) return;
					if (patch) {
						drafts?.delete(patch.id);
						setRows(list => list.map(row => row.id === patch.id ? doc.routeProxies.find(r => r.id === patch.id) || row : row));
						setStatus({ kind: 'ok', text: t('prefSaved'), patch: null });
					} else {
						setRows(doc.routeProxies.map(row => ({ ...row, ...drafts?.get(row.id) })));
					}
				} catch (error) {
					if (request.current === ctrl) setStatus({ kind: 'err', text: patch ? t('prefSaveFailed', { error: error.message }) : t('prefReadFailed'), patch: patch || null });
				} finally {
					if (request.current === ctrl) {
						request.current = null;
						setBusy(false);
					}
				}
			}
			react.useEffect(() => {
				void submit();
				return () => { request.current?.abort(); request.current = null; };
			}, [settingsPath]);
			if (!rows.length && !status) return null;
			return h('section', { className: 'dcp-sec' },
				h('h3', { className: 'dcp-sec__title' }, t('proxyTitle')),
				rows.map(({ id, displayName, proxyMode, proxyUrl }) => {
					const errorKey = proxyMode === 'custom' ? proxyError(proxyUrl) : '';
					const showError = Boolean(errorKey);
					const hint = showError ? t(errorKey) : pasted[id];
					const name = displayName || id;
					const change = fields => {
						drafts?.set(id, { ...drafts.get(id), ...fields });
						setStatus(null);
						setRows(list => list.map(row => row.id === id ? { ...row, ...fields } : row));
					};
					return h('div', { key: id, className: 'dcp-pref' },
						h('div', { className: 'dcp-pref__row' },
							h('label', { className: 'dcp-pref__name', htmlFor: 'dcp-proxy-mode-' + id, title: name }, name),
							h('select', { className: 'dcp-input dcp-pref__mode', value: proxyMode, disabled: busy,
								id: 'dcp-proxy-mode-' + id,
								onChange: e => { change({ proxyMode: e.target.value }); setPasted(state => ({ ...state, [id]: '' })); } },
								h('option', { value: 'inherit' }, t('proxyInherit')),
								h('option', { value: 'direct' }, t('proxyDirect')),
								h('option', { value: 'custom' }, t('proxyCustom')))),
						proxyMode === 'custom' && h('div', { className: 'dcp-pref__field' },
							h('input', { id: 'dcp-proxy-' + id, className: 'dcp-input', type: 'text', inputMode: 'url',
								spellCheck: false, autoComplete: 'off', value: proxyUrl || '', disabled: busy,
								'aria-label': name + ' · ' + t('proxyCustom'),
								'aria-invalid': showError ? 'true' : undefined,
								'aria-describedby': 'dcp-proxy-hint-' + id,
								placeholder: 'socks5://127.0.0.1:1080',
								onPaste: e => {
									const text = e.clipboardData?.getData('text');
									if (typeof text !== 'string') return;
									const cleaned = text.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
									if (cleaned === text) return;
									e.preventDefault();
									change({ proxyUrl: cleaned });
									setPasted(state => ({ ...state, [id]: t('proxyPasteCleaned') }));
								},
								onChange: e => {
									change({ proxyUrl: e.target.value });
									setPasted(state => ({ ...state, [id]: '' }));
								} }),
							h('div', { id: 'dcp-proxy-hint-' + id, className: 'dcp-pref__hint' + (showError ? ' dcp-pref__hint--err' : ''),
								role: showError ? 'alert' : undefined }, hint || t('proxyHint'))),
						h('div', { className: 'dcp-pref__actions' },
							h('button', { type: 'button', className: 'dcp-btn dcp-btn--solid',
								'aria-label': t('proxySave') + ' · ' + name, disabled: busy || Boolean(errorKey),
								onClick: () => void submit({ id, proxyMode, proxyUrl: proxyMode === 'custom' ? proxyUrl.trim() : undefined }) },
								busy ? t('proxySaving') : t('proxySave'))));
				}),
				status && h('div', { className: 'dcp-pref-feedback' + (status.kind === 'err' ? ' dcp-pref-feedback--err' : ''), role: 'status' },
					h('span', null, status.text),
					status.kind === 'err' && h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy,
						onClick: () => void submit(status.patch || undefined) }, t('proxyRetry'))));
		}

		// ——— ux-v37：池浮层里直接「添加路由」——把各家已有的浏览器登录流接到这里 ———
		const AUTH_PATH = '/plugins/dsh-connect/auth';
		const LOGIN_POLL_MS = 2000;
		const LOGIN_GIVE_UP_MS = 15 * 60 * 1000;

		function loginSpec(channel, options, signal) {
			const readLogin = path => getJson(path, 15000, signal);
			const startLogin = (path, body) => postJson(path, body, 30000, {}, signal);
			if (channel === undefined || channel === null) return undefined;
			const rebind = options !== undefined && options !== null && options.rebind === true;
			const id = String(channel.id || '');
			if (channel.kind === 'workbuddy') {
				const n = id.slice('workbuddy'.length) || '1';
				const base = '/plugins/dsh-workbuddy-connect/' + n + '/login';
				return {
					start: () => startLogin(base + '/start', {}).then((b) => {
						if (!b || b.ok !== true || typeof b.authUrl !== 'string' || b.authUrl === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.authUrl, ticket: String(b.state || '') };
					}),
					poll: (sess) => readLogin(base + '/poll?state=' + encodeURIComponent(sess.ticket)).then((b) => {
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
					start: () => startLogin(path, (rebind || wanted === '') ? { action: 'start' } : { action: 'start', expectUserId: wanted }).then((b) => {
						if (!b || b.state !== 'ok' || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && (b.message || b.state)) || 'login-start-failed'));
						return { url: b.url, ticket: '' };
					}),
					poll: () => readLogin(path).then((b) => {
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
					start: () => startLogin(path, { action: 'start' }).then((b) => {
						if (!b || b.ok === false || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.url, ticket: '', since: Date.now() };
					}),
					poll: (sess) => readLogin(path).then((b) => {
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
					start: () => startLogin(loginPath, { action: 'start' }).then((b) => {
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
						return readLogin(statusPath).then((b) => {
							if (b && b.status === 'signed-in') return { done: true, account: String(b.account || '豆包工作') };
							return { done: false };
						});
					},
				};
			}
			return undefined;
		}

		// A login belongs to one selected account. Retire the timer and the
		// in-flight read together when the user changes platform or leaves.
		function useRouteLogin(page, feedback, addReload, addSay, setAddBusy, writeLock) {
			const { t, st, view } = page;
			const { panelAlive, later, cancelLater } = feedback;
			const pending = react.useRef(null);
			const timer = react.useRef(null);
			const cancel = () => {
				pending.current?.abort();
				pending.current = null;
				if (timer.current !== null) cancelLater(timer.current);
				timer.current = null;
			};
			const cancelLogin = () => {
				if (!pending.current) return;
				cancel();
				setAddBusy('');
			};
			react.useEffect(() => {
				if (view !== 'overview' && pending.current) {
					cancelLogin();
					addSay(false, t('addLoginCancelled'));
				}
			}, [view]);
			react.useEffect(() => cancel, []);
			const addLogin = (channel, options) => {
				if (pending.current || writeLock.current) return;
				const ctrl = new AbortController();
				const spec = loginSpec(channel, options, ctrl.signal);
				if (spec === undefined) { addSay(false, t('addNoBrowserLogin')); return; }
				pending.current = ctrl;
				const retired = () => !panelAlive.current || pending.current !== ctrl;
				const finish = () => { pending.current = null; setAddBusy(''); };
				const busyKey = (options !== undefined && options !== null && options.rebind === true ? 'rebind:' : 'login:') + String(channel.id);
				setAddBusy(busyKey);
				addSay(true, t('addWaiting'));
				spec.start().then((sess) => {
					if (retired()) return;
					if (sess && sess.skipWindowOpen !== true && typeof sess.url === 'string' && sess.url !== '') {
						let opened = null;
						try { opened = window.open(sess.url, '_blank', 'noopener'); } catch (e) {}
						if (!opened) addSay(false, '浏览器拦截了登录弹窗，请允许弹窗或手动打开：' + sess.url);
					}
					const deadline = Date.now() + LOGIN_GIVE_UP_MS;
					let pollFails = 0;
					const tick = () => {
						if (retired()) return;
						if (Date.now() > deadline) { finish(); addSay(false, t('addTimeout')); return; }
						spec.poll(sess).then((r) => {
							if (retired()) return;
							pollFails = 0;
							if (r.done !== true) { timer.current = later(tick, LOGIN_POLL_MS); return; }
							finish();
							if (r.error !== undefined && r.error !== '') { addSay(false, t('addLoginFailed', { error: netText(r.error, t) })); void addReload(); return; }
							addSay(true, t('addLoginDone', { name: String(r.account || channel.id) }));
							void st.reload();
							void addReload();
							[1500, 5000].forEach((ms) => later(() => { if (panelAlive.current === true) void st.reload(); }, ms));
						}, (err) => {
							if (retired()) return;
							pollFails += 1;
							const msg = String((err && err.message) || err || '');
							if (/\bHTTP (?:401|403|404)\b/.test(msg) || pollFails >= 8) {
								finish();
								addSay(false, t('addLoginFailed', { error: errMsg(err, t, 15000) }));
								return;
							}
							timer.current = later(tick, LOGIN_POLL_MS);
						});
					};
					timer.current = later(tick, LOGIN_POLL_MS);
				}).catch((e) => { if (!retired()) { finish(); addSay(false, errMsg(e, t, 30000)); } });
			};
			return { addLogin, cancelLogin, loginPending: pending };
		}

		function setupGuide({ t, setup, channels, doc, tab, busy, retry, finish, showModels }) {
			if (!setup) return null;
			const issues = [];
			if (!setup.nodeOk || setup.sdkOk === false) issues.push(t('guideVersion'));
			if (setup.sdkOk == null) issues.push(t('guideUnknown'));
			if (!setup.running || !setup.llm) issues.push(t('guideHost'));
			if (!setup.settings || !setup.schema) issues.push(t('guideSettings'));
			if (!setup.enabled) issues.push(t('guideDisabled'));
			if (setup.missing?.length) issues.push(t('guideMissing', { names: setup.missing.join(', ') }));
			if (setup.desktop?.[tab] === false) issues.push(t('guideDesktop'));
			const selected = channels.filter(c => c.kind === tab);
			const api = setup.builtins?.find(c => c.id === tab);
			const keyBased = api || tab === 'custom';
			const candidates = api ? (api.mounted ? [api.id] : []) : selected.filter(c =>
				!c.disabled && setup.mounted?.includes(c.id) && (tab === 'custom' || c.state === 'signed-in')).map(c => c.id);
			const rows = (doc?.pool?.routes || []).filter(r => candidates.includes(api ? r.key : r.channelId || r.key));
			const active = rows.filter(r => !r.signedOut && r.fallbackReason !== 'offline' && r.fallbackReason !== 'empty');
			const keys = active.map(r => r.key);
			const models = (doc?.models || []).filter(m => m.routes?.some(id => keys.includes(id)));
			if (rows.length && !active.length) issues.push(t('guideUnavailable'));
			const ready = setup.enabled && setup.running && setup.llm && models.length > 0;
			const account = candidates.length ? t(keyBased ? 'guideLocal' : 'guideSigned')
				: selected.length && selected.every(c => c.disabled) ? t('guideOff') : t('guideLogin');
			const line = (num, label, detail, done) => h('div', { className: 'dcp-setup__step' },
				h('span', { className: done ? 'dcp-setup__done' : 'dcp-setup__num' }, done ? '✓' : num),
				h('div', null, h('strong', null, label), h('div', { className: 'dcp-add__hint' }, detail)));
			return h('section', { className: 'dcp-setup', 'aria-label': t('guideTitle') },
				h('div', { className: 'dcp-setup__head' }, h('strong', null, t('guideTitle')),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy, onClick: retry }, t('guideRetry')),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: finish }, t('guideClose'))),
				line(1, t('guideCheck'), 'Node ' + setup.node + ' · DSH SDK ' + (setup.sdk || '—'), !issues.length),
				issues.length ? h('div', { role: 'status', className: 'dcp-add__msg dcp-add__msg--err' }, issues.join(' ')) : null,
				line(2, t('guideAdd'), account, candidates.length > 0),
				line(3, t('guideChat'), ready ? t('guideReady', { model: models[0].name || models[0].id }) : t('guideWait'), ready),
				ready ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: showModels }, t('guideModels')) : null);
		}

		function useAddRoute(page, feedback) {
			const { t, st, setView } = page;
			const { panelAlive, later } = feedback;
			const addSection = react.useRef(null);
			const addButton = react.useRef(null);
			const listRead = react.useRef(null);
			const writeLock = react.useRef(false);
			const selection = react.useRef(0);
			react.useEffect(() => () => {
				listRead.current?.abort();
				listRead.current = null;
			}, []);
			const [addOpen, setAddOpen] = react.useState(false);
			const [addTab, setAddTab] = react.useState('workbuddy');
			const [addList, setAddList] = react.useState(undefined);
			const [addListBusy, setAddListBusy] = react.useState(false);
			const [addBusy, setAddBusy] = react.useState('');
			const [addNote, setAddNote] = react.useState(undefined);
			const [addDraft, setAddDraft] = react.useState({});
			const [addPat, setAddPat] = react.useState({});
			const [addCustom, setAddCustom] = react.useState({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
			const addSay = (ok, text) => { if (panelAlive.current === true) setAddNote({ ok: ok === true, text: String(text) }); };
			const addReload = () => {
				listRead.current?.abort();
				const ctrl = new AbortController();
				listRead.current = ctrl;
				const current = () => panelAlive.current && listRead.current === ctrl;
				setAddListBusy(true);
				return getJson(AUTH_PATH, 15000, ctrl.signal)
					.then((v) => { if (current() && v && Array.isArray(v.channels)) { setAddList(v); return v; } })
					.catch((e) => { if (current()) addSay(false, errMsg(e, t, 15000)); })
					.finally(() => { if (current()) { listRead.current = null; setAddListBusy(false); } });
			};
			const attempted = react.useRef(false);
			const dismissKey = 'dsh-camel-pool.setup.dismissed';
			react.useEffect(() => {
				if (attempted.current || addOpen || (!page.doc?.firstUse && !(!page.doc && /HTTP 404/.test(st.error || '')))) return;
				try { if (localStorage.getItem(dismissKey) === '1') return; } catch {}
				const revision = selection.current;
				void addReload().then(value => {
					if (!value?.setup || !panelAlive.current || selection.current !== revision) return;
					attempted.current = true;
					if (value.channels.some(c => c.configured || c.state === 'signed-in') ||
						value.setup.builtins?.some(c => c.mounted || c.local)) return;
					setAddOpen(true);
				});
			}, [page.doc?.firstUse, st.error]);
			const { addLogin, cancelLogin, loginPending } = useRouteLogin(page, feedback, addReload, addSay, setAddBusy, writeLock);
			const selectPlatform = tab => {
				if (tab !== addTab) {
					selection.current++;
					cancelLogin();
				}
				setAddTab(tab);
				setFieldError('');
				setAddNote(undefined);
			};
			const addToggle = () => {
				attempted.current = true;
				const next = addOpen !== true;
				if (!next) {
					try { localStorage.setItem(dismissKey, '1'); } catch {}
					setAddPat({});
					setAddCustom(prev => ({ ...prev, key: '' }));
				}
				setAddOpen(next);
				setAddNote(undefined);
				if (!next) {
					selection.current++;
					cancelLogin();
					listRead.current?.abort();
					listRead.current = null;
					setFieldError('');
					setAddListBusy(false);
				}
				if (next) {
					void addReload();
					later(() => {
						addSection.current?.scrollIntoView?.({ block: 'nearest' });
						addSection.current?.querySelector?.('[aria-selected="true"]')?.focus?.({ preventScroll: true });
					}, 0);
				} else addButton.current?.focus?.();
			};
			const reloginTabOf = (r) => {
				const k = String((r && r.kind) || '').toLowerCase();
				if (addPlatforms.some(([id]) => id === k)) return k;
				return '';
			};
			const openReloginForRoute = (r) => {
				const tab = reloginTabOf(r);
				if (!tab) return;
				setView('overview');
				selectPlatform(tab);
				setAddOpen(true);
				void addReload();
				later(() => {
					try {
						const el = typeof document !== 'undefined' ? document.querySelector('.dcp-add') : null;
						el?.scrollIntoView?.({ block: 'nearest' });
					} catch {}
				}, 0);
			};
			// Writes finish once even if the drawer is hidden. Retired selections
			// cannot replace a newer draft or its feedback.
			async function saveRoute(busy, submit, success, failure) {
				if (writeLock.current || loginPending.current) return;
				writeLock.current = true;
				const revision = selection.current;
				const current = () => panelAlive.current && revision === selection.current;
				setAddBusy(busy);
				try {
					const result = await submit();
					if (current()) success(result);
				} catch (error) {
					if (current()) {
						if (failure) failure(error);
						else addSay(false, errMsg(error, t, 30000));
					}
				} finally {
					writeLock.current = false;
					if (panelAlive.current) setAddBusy('');
				}
			}
			function saved(result, message) {
				const blocked = result?.restartRequired || result?.activation === 'dependency';
				addSay(!blocked, blocked ? t('guidePending') : message);
				void addReload();
				void st.reload();
			}
			const addCreateSlot = kind => {
				const id = String(addDraft[kind] ?? addNextId(kind)).trim();
				if (!id) return addSay(false, t('addNeedId'));
				void saveRoute('create:' + kind,
					() => postJson(AUTH_PATH, { op: 'create', kind, id, displayName: id }),
					result => saved(result, t('guideCreated', { id })));
			};
			const addSavePat = channel => {
				const id = String(channel.id);
				const value = String(addPat[id] ?? '').trim();
				if (!value) return addSay(false, t('addNeedPat'));
				void saveRoute('pat:' + id, () => postJson(AUTH_PATH, { channel: id, secret: value }), result => {
					saved(result, t('addPatSaved'));
					setAddPat(prev => prev[id] === addPat[id] ? { ...prev, [id]: '' } : prev);
				});
			};
			const [fieldError, setFieldError] = react.useState('');
			function customProblem(field, message) {
				setFieldError(field);
				addSay(false, t(message));
			}
			const addSubmitCustom = () => {
				const check = validateCustomRouteInput(addCustom);
				if (!check.ok) {
					const msgMap = { missing: 'addNeedCustom', 'invalid-id': 'addInvalidId', 'invalid-url': 'addInvalidUrl', 'invalid-models': 'addInvalidModels' };
					return customProblem(check.field, msgMap[check.code] || 'addNeedCustom');
				}
				const { id, baseUrl, models } = check;
				const key = String(addCustom.key || '').trim();
				const authless = addCustom.authless === true;
				if (!key && !authless) return customProblem('key', 'guideNeedKey');
				setFieldError('');
				setAddNote(undefined);
				let created = false;
				void saveRoute('custom', async () => {
					const result = await postJson(AUTH_PATH, { op: 'create', kind: 'custom', id, displayName: id, authless,
						baseUrl, apiPath: String(addCustom.apiPath || ''), models });
					created = true;
					return authless ? result : postJson(AUTH_PATH, { channel: id, secret: key });
				}, result => {
					saved(result, t('addCustomDone', { id }));
					setAddCustom(prev => prev === addCustom ? { id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' } : prev);
				}, error => {
					addSay(false, created ? t('addPartial', { id }) : errMsg(error, t, 30000));
					if (created) {
						setAddCustom(prev => ({ ...prev, key: '' }));
						void addReload();
					}
				});
			};
			const addChannels = (addList && Array.isArray(addList.channels)) ? addList.channels : [];
			const addOf = (kind) => addChannels.filter((c) => c && c.kind === kind);
			const addNextId = (kind) => {
				if (['lingxi', 'xiaohuanxiong', 'dumate', 'codearts', 'doubao'].includes(kind)) return kind;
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
						type: 'button', className: 'dcp-btn dcp-btn--sm' + (signedIn ? '' : ' dcp-btn--solid'),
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
							className: 'dcp-input', type: 'password', autoComplete: 'off', 'aria-label': t('addPatLabel'), placeholder: t('addPatLabel'),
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
				addCustom.authless ? null : addField('key', t('addCustomKey'), { type: 'password', autoComplete: 'off' }),
				h('label', { className: 'dcp-add__hint' }, h('input', {
					type: 'checkbox', checked: Boolean(addCustom.authless), disabled: addBusy === 'custom',
					onChange: e => { const authless = e.target.checked; setAddCustom(prev => ({ ...prev, authless, key: '' })); setFieldError(''); setAddNote(undefined); },
				}), t('guideAnon')),
				react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--solid', disabled: addBusy === 'custom', onClick: addSubmitCustom }, addBusy === 'custom' ? t('addCreating') : t('addCustomSubmit')),
			);
			const setup = addList?.setup;
			function keyForm(id, label, builtin, replace) {
				const submit = () => {
					const secret = (addPat[id] || '').trim();
					if (!secret) return addSay(false, t('guideNeedKey'));
					void saveRoute('save:' + id, () => postJson(AUTH_PATH, {
						...(builtin ? { op: 'builtin', replace } : {}), channel: id, secret,
					}), result => {
						setAddPat(prev => ({ ...prev, [id]: '' }));
						saved(result, t('guideSaved'));
					});
				};
				return h('div', { className: 'dcp-add__row', key: 'key-' + id },
					h('input', { type: 'password', autoComplete: 'off', 'aria-label': label, className: 'dcp-input',
						placeholder: label, value: addPat[id] || '', disabled: Boolean(addBusy),
						onChange: e => { const value = e.target.value; setAddPat(prev => ({ ...prev, [id]: value })); } }),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: Boolean(addBusy), onClick: submit },
						t(replace ? 'guideReplace' : 'guideSave')));
			}
			function singleton() {
				const channel = addOf(addTab)[0];
				const hint = { lingxi: 'guideWps', xiaohuanxiong: 'guideRaccoon', dumate: 'guideDu' }[addTab];
				const info = text => h('div', { className: 'dcp-add__hint' }, t(text));
				return h('div', { className: 'dcp-add__card' },
					hint ? info(hint) : null,
					!channel ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--solid', disabled: Boolean(addBusy) || !setup?.settings, onClick: () => addCreateSlot(addTab) }, t('guideConnect'))
					: !hint ? addSlotRow(channel)
					: h('div', null, info(channel.state === 'signed-in' ? 'guideSigned' : 'guideLogin'),
						addTab === 'lingxi' ? keyForm(channel.id, 'WPS · wps_sid', false, channel.state === 'signed-in') : null,
						h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: Boolean(addBusy),
							onClick: () => saveRoute('refresh:' + channel.id,
								() => postJson(AUTH_PATH, { op: 'refresh', channel: channel.id }),
								result => saved(result, t('guideChecked'))) }, t('guideReconnect'))));
			}
			function builtinForm() {
				const info = setup?.builtins?.find(item => item.id === addTab);
				const external = info?.mounted && !info.local;
				return h('div', { className: 'dcp-add__card' },
					h('div', { className: 'dcp-add__hint' }, t(addTab === 'bailian' ? 'guideBailian' : 'guideQiniu')),
					h('div', { className: 'dcp-add__hint' }, t(info?.conflict ? 'guideConflict' : external ? 'guideExternal' : 'guideKeyFile')),
					info && !info.conflict && !external && setup?.settings ? keyForm(addTab, t('addCustomKey'), true, info.local) : null);
			}
			const addPlatforms = [
				['workbuddy', t('addWorkbuddy')],
				['trae', t('addTrae')],
				['codearts', t('addCodearts')],
				['doubao', t('addDoubao')],
				['qoder', t('addQoder')],
				['bailian', t('addBailian')],
				['qiniu', t('addQiniu')],
				['lingxi', t('addLingxi')],
				['dumate', t('addDumate')],
				['xiaohuanxiong', t('addRaccoon')],
				['custom', t('addCustomPlatform')],
			];
			const addBodyByTab = () => {
				if (addTab === 'workbuddy') return react.createElement('div', { className: 'dcp-add__card' }, addOf('workbuddy').length > 0 ? addOf('workbuddy').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('workbuddy'));
				if (addTab === 'trae') return react.createElement('div', { className: 'dcp-add__card' }, addOf('trae').length > 0 ? addOf('trae').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('trae'));
				if (['codearts', 'doubao', 'lingxi', 'xiaohuanxiong', 'dumate'].includes(addTab)) return singleton();
				if (['bailian', 'qiniu'].includes(addTab)) return builtinForm();
				if (addTab === 'qoder') return react.createElement('div', { className: 'dcp-add__card' }, addOf('qoder').length > 0 ? addOf('qoder').map(addPatForm) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('qoder'));
				return react.createElement('div', { className: 'dcp-add__card' }, react.createElement('div', { className: 'dcp-add__hint' }, t('addCustomIntro')),
					addOf('custom').filter(c => !c.authless && !c.configured).map(c => keyForm(c.id, c.id + ' · API Key', false, false)), addCustomForm);
			};
			const addSec = addOpen !== true ? null : h('div', { className: 'dcp-add', ref: addSection },
				setupGuide({ t, setup, channels: addChannels, doc: page.doc, tab: addTab, busy: addListBusy,
					retry: () => { void addReload(); void st.reload(); }, finish: addToggle, showModels: () => setView('models') }),
				h('div', { className: 'dcp-add__hint' }, t('addIntro')),
				h('div', { className: 'dcp-add__tabs', role: 'tablist' },
					addPlatforms.map(([pk, pl]) => h('button', {
						key: pk, type: 'button', role: 'tab', 'aria-selected': addTab === pk ? 'true' : 'false',
						className: addTab === pk ? 'dcp-add__tab dcp-add__tab--on' : 'dcp-add__tab',
						onClick: () => selectPlatform(pk),
					}, pl))),
				addListBusy === true && addList === undefined ? h('div', { className: 'dcp-add__hint' }, t('addLoading')) : addBodyByTab(),
				addNote === undefined ? null : h('div', { role: addNote.ok ? 'status' : 'alert', className: 'dcp-add__msg' + (addNote.ok === true ? ' dcp-add__msg--ok' : ' dcp-add__msg--err') }, addNote.text),
			);
			return { addButton, addOpen, addToggle, reloginTabOf, openReloginForRoute, addSec };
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

		function poolPageData(page) {
			const { t, st, doc, broken } = page;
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
			const nowMs = Date.now();
			const accountRemain = a => Number(a?.remain ?? a?.remaining);
			const livePack = a => accountRemain(a) > 0 && !(toEpochMs(expiryRaw(a)) <= nowMs);
			const routeNameByKey = new Map(routes.map(r => [r.key, String(r.displayName || r.key)]));
			const mergeOn = (st.prefs && st.prefs.poolMergeModels) !== false;
			const showRoutesOn = (st.prefs && st.prefs.poolShowRoutes) === true;
			const boostOn = (st.prefs && st.prefs.poolAutoBoostEffort) === true;
			const gqLang = (function () { try { return String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase(); } catch { return ''; } })();
			const qt = (k, params) => {
				let out;
				try { out = t(k, params); } catch { out = undefined; }
				if (typeof out === 'string' && out !== k && out !== 'undefined' && out.indexOf('{') < 0) return out;
				const zhFirst = gqLang.indexOf('zh') === 0;
				const base = (zhFirst ? (zh[k] ?? en[k]) : (en[k] ?? zh[k])) ?? k;
				return String(base).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined) ? String(params[n]) : m);
			};
			const brokenByKey = new Map();
			for (const b of broken) { if (b && b.key) brokenByKey.set(String(b.key), b); }
			const breakerLabel = b => b?.reason === 'account-restricted' ? t('breakerRestricted')
				: b?.reason === 'rate-limit' ? t('breakerRate') : b?.kind === 'quota' ? t('breakerQuota') : b?.kind;
			const modelsByRoute = field => {
				const out = new Map();
				for (const model of Array.isArray(doc?.models) ? doc.models : []) {
					for (const item of Array.isArray(model?.[field]) ? model[field] : []) {
						if (!item?.key) continue;
						const names = out.get(item.key) || [];
						names.push(String(model.baseName || model.name || model.id));
						out.set(item.key, names);
					}
				}
				return out;
			};
			const deniedModels = modelsByRoute('accessDenied');
			const refusedModels = modelsByRoute('contentPaused');
			const brokenKeys = new Set(brokenByKey.keys());
			const fallbackByKey = new Map();
			const windowWaitByKey = new Map();
			for (const r of routes) {
				if (!r || !r.key) continue;
				const rk = String(r.key);
				if (r.fallbackReason) fallbackByKey.set(rk, r.fallbackReason);
				if (Number(r.windowWaitMs) > 0) windowWaitByKey.set(rk, Number(r.windowWaitMs));
			}
			const burningKeys = new Set();
			const balanceList = doc && doc.pool && Array.isArray(doc.pool.balance) ? doc.pool.balance : [];
			for (const item of balanceList) {
				if (item && typeof item.routeKey === 'string' && item.routeKey !== '') burningKeys.add(item.routeKey);
			}
			// 有可选模型且未报告异常的路由可能不提供余额。缺少读数不代表余额为零。
			const listedWithoutBalance = r => Number(r?.modelCount) > 0 && !r.fallbackReason && !r.signedOut && !r.creditsUnknown && !r.error;
			const filteredRoutes = routes.filter((r) => {
				const rem = routeRemaining(r);
				return (Number.isFinite(rem) ? rem > 0 : Number(r?.modelCount) > 0) ||
					Boolean(r && (r.balanceOwner || r.error || r.creditsUnknown || r.stale || r.syntheticBalance)) ||
					brokenKeys.has(String(r?.key)) || deniedModels.has(r?.key) || refusedModels.has(r?.key);
			});
			return {
				total, accounts, routes, countedRoutes, models, voucherFirst, isOff, isStale, hasError,
				hasSynthetic, emptyCredits, nowMs, accountRemain, livePack, routeNameByKey, mergeOn,
				showRoutesOn, boostOn, qt, brokenByKey, breakerLabel, deniedModels, refusedModels,
				brokenKeys, fallbackByKey, windowWaitByKey, burningKeys, listedWithoutBalance,
				filteredRoutes,
			};
		}

		function poolRouteCards(page, data, navigation, drawer, actions, overview) {
			const { t, st, view, doc } = page;
			const {
				accounts, routes, voucherFirst, nowMs, qt, brokenByKey, breakerLabel, deniedModels,
				refusedModels, brokenKeys, burningKeys, listedWithoutBalance, filteredRoutes,
			} = data;
			const {
				showAllRoutes, setShowAllRoutes, routeQuery, setRouteQuery, routeFilter, setRouteFilter,
				routeSearch, openRouteKey, setOpenRouteKey, routeButtons, openPackages, openModels,
			} = navigation;
			const { reloginTabOf, openReloginForRoute } = drawer;
			const { duMate, raccoon, brkBusy, onResetBreaker, caAlert } = actions;
			const { expSorted } = overview;
			const pendingRoute = r => r.error || r.creditsUnknown || r.stale || r.signedOut || r.identity?.deviceCollision ||
				brokenKeys.has(r.key) || deniedModels.has(r.key) || refusedModels.has(r.key) || (r.key === 'codearts' && caAlert) ||
				(r.key === 'dumate' && duMate) || (r.key === 'xiaohuanxiong' && raccoon);
			const { modelIndex, searchRoutes, visibleRoutes, hiddenRouteCount } = poolRouteSearch({
				routes, filteredRoutes, models: doc?.models, expSorted, pendingRoute, routeQuery, routeFilter, showAllRoutes,
			});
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
			const routeRows = view !== 'overview' ? [] : visibleRoutes.slice().sort(byRank).map((r) => {
			const rKey = String((r && r.key) || '');
			const remain = routeRemaining(r);
			const hasNum = Number.isFinite(remain);
			const err = r && r.error;
			const cleanErr = err ? cleanErrorText(err) : '';
			// 连不上上游和「未登录」「不可用」是两回事：账号没问题，网络恢复后会自己好。
			const unreachable = Boolean(cleanErr) && netIssue(cleanErr) !== '';
			const authBroken = Boolean(cleanErr) && !unreachable && authIssue(cleanErr) !== '';
			const canRelogin = authBroken && reloginTabOf(r) !== '';
			const brk = brokenByKey.get(rKey);
			const blocked = deniedModels.get(rKey);
			const refused = refusedModels.get(rKey);
			const rank = routeRank(r);
			const isBurning = burningKeys.has(rKey) && rank > 0;
			const isBurnFirst = r && r.burnFirst === true;
			const bucketAt = toEpochMs(r.expiringAt);
			const hasToday = r.expiringToday !== false && Number(r.expiring) > 0 && bucketAt > nowMs &&
				bucketAt <= (Math.floor((nowMs + 28800000) / 86400000) + 1) * 86400000 - 28800000;
			const isRouteOpen = openRouteKey === rKey && rKey !== '';
			const unknownCredits = r?.creditsUnknown === true || r?.fallbackReason === 'unknown';
			const offline = r?.signedOut === true || r?.fallbackReason === 'offline';
			const low = hasNum && remain > 0 && remain < LOW_CREDIT;
			const totalN = Number(r && r.total);
			const expiry = expiryInfo(r, nowMs, qt);
			const policyText = r.expiryPolicy ? String(r.expiryPolicy) : '';
			const noteText = r.expiryNote ? String(r.expiryNote) : '';
			const packKey = r.balanceOwner || rKey;
			const hasPacks = accounts.some(a => a?.route === packKey);
			const showExpiry = !r.syntheticBalance && hasNum && remain > 0;
			// 来自上游的到期时间是常态，只有登记或估算的才注明来源。缺到期时间放到展开区说明。
			const expLabel = !showExpiry || !expiry ? '' : expiry.ms <= nowMs ? t('expiryPast')
				: [t('expiry', { time: creditClock(expiry.ms, true) }), expiry.amountText, r.expirySource === 'upstream' ? '' : expiry.source].filter(Boolean).join(' · ');
			const tag = (key, tone, text, title) => h('span', { key, className: 'dcp-tag' + (tone ? ' dcp-tag--' + tone : ''), title }, text);
			const tags = [
				isBurnFirst ? tag('bf', 'accent', t('burnFirstBadge')) : null,
				r && r.voucher === true ? tag('v', '', t('voucher')) : null,
				hasToday && !(expLabel && expiry.ms === bucketAt) ? tag('td', 'warn', t('burnToday', { value: fmt(r.expiring) }), creditClock(bucketAt) + ' UTC+8') : null,
				isBurning ? tag('bn', 'accent', t('burningNow')) : null,
				brk ? h('span', { key: 'bk', className: 'dcp-tag dcp-tag--warn', title: String(brk.kind || '') }, brk.kind === 'quota' ? breakerLabel(brk) + ' · ' : '', h(BreakerCountdown, { leftMs: brk.leftMs, fetchedAt: st.at, kind: breakerLabel(brk), format: t })) : null,
				!brk && Number(r?.windowWaitMs) > 0 ? h('span', { key: 'wl', className: 'dcp-tag dcp-tag--warn', title: t('windowLimit') }, t('windowLimit') + ' · ', h(BreakerCountdown, { leftMs: r.windowWaitMs, fetchedAt: st.at, kind: t('windowLimit'), format: t })) : null,
				blocked ? tag('denied', '', t('deniedModels', { count: blocked.length }), blocked.join(' / ')) : null,
				refused ? tag('refused', '', t('pausedModels', { count: refused.length }), refused.join(' / ')) : null,
				offline && !authBroken ? tag('off', 'warn', t('fallback_offline')) : null,
				unreachable ? (r.stale === true ? null : tag('er', 'warn', t('routeOffline'), cleanErr))
					: authBroken ? tag('er', 'err', t('routeAuthExpired'), cleanErr)
					: cleanErr ? tag('er', 'err', t('routeError'), cleanErr) : (unknownCredits ? tag('uk', '', t('routeCreditsUnknown'), t('routeCreditsUnknownHint')) : (low ? tag('lw', 'warn', t('lowCredit')) : null)),
				sameAccountKeys[rKey] !== undefined
					? tag('sa', '', t(r.includedInTotal ? 'countedOnce' : 'sameAccount'), t('sameAccountHint', { keys: sameAccountKeys[rKey].join(' / ') })) : null,
				hasNum && r.includedInTotal === false ? tag('omit', '', t('excludedBalance')) : null,
				r && r.identity && r.identity.deviceCollision === true
					? tag('dc', 'err', t('deviceCollision'), t('deviceCollisionHint', { id: String((r && r.identity && r.identity.deviceId) || '') })) : null,
				r && r.stale === true ? tag('st', 'warn', t('routeStale', { time: shortClock(r.lastGoodAt) || '—' }), String((r && r.error) || '') || t('routeStaleHint')) : null,
			].filter(Boolean);
			const name = String((r && (r.displayName || r.key)) || '?');
			return h('div', { className: 'dcp-route-card', key: rKey },
				h('button', {
					type: 'button', className: 'dcp-route-card__top',
					ref: node => { if (node) routeButtons.current.set(rKey, node); else routeButtons.current.delete(rKey); },
					'aria-expanded': isRouteOpen ? 'true' : 'false',
					onClick: () => setOpenRouteKey((cur) => (cur === rKey ? '' : rKey)),
				},
				h('span', { className: 'dcp-seq ' + seqClass(rank), title: rank > 0 ? t('rankTitle', { n: rank }) : t('rankNone') }, rank > 0 ? String(rank) : '–'),
				h('span', { className: 'dcp-route-card__main' },
					h('span', { className: 'dcp-route-card__line' },
						h('span', { className: 'dcp-row__name', title: name }, name),
						hasNum ? h('span', {
							className: 'dcp-row__num',
							title: !r.syntheticBalance && Number.isFinite(totalN) && totalN > 0
								? t('remainingPct', { value: Math.round(Math.max(0, Math.min(1000, (remain / totalN) * 1000))) / 10 + '%' }) + '（' + fmt(remain) + ' / ' + fmt(totalN) + '）'
								: undefined,
						}, fmt(remain), Number.isFinite(totalN) && totalN > 0 ? h('span', { className: 'dcp-row__of' }, ' / ' + fmt(totalN)) : null)
							: h('span', { className: 'dcp-row__num dcp-row__num--off' }, r?.syntheticBalance && !r.fallbackReason ? t('unlimitedQuota') : (listedWithoutBalance(r) ? t('routeNoReading') : '—'))),
					!r.syntheticBalance && hasNum && Number.isFinite(totalN) && totalN > 0 ? h('span', { className: 'dcp-route-card__bar', 'aria-hidden': 'true' },
						h('span', { className: 'dcp-route-card__barfill' + (low ? ' dcp-route-card__barfill--warn' : ''), style: { width: Math.max(0, Math.min(100, Math.round((remain / totalN) * 1000) / 10)) + '%' } })) : null,
					expLabel || tags.length > 0 ? h('span', { className: 'dcp-route-card__info' }, expLabel ? h('span', { className: expiry.urgent ? 'dcp-warn' : undefined, title: expiry.title }, expLabel) : null, ...tags) : null,
					cleanErr ? h('span', { className: 'dcp-route-card__error' + (unreachable ? ' dcp-warn' : ''), title: cleanErr }, unreachable ? t('routeOfflineText', { reason: netText(cleanErr, t) }) : (authBroken ? t('routeAuthExpiredText') : cleanErr)) : null),
				chevron(isRouteOpen)),
				isRouteOpen ? h('div', { className: 'dcp-route-card__detail' },
					h('span', null, t('models', { count: Number(r && r.modelCount) || 0 })),
					Number(r && r.hiddenModelCount) > 0 ? h('span', null, t('routeHiddenModels', { count: Number(r.hiddenModelCount) })) : null,
					Array.isArray(r && r.droppedModels) && r.droppedModels.length > 0 ? h('span', { title: r.droppedModels.join(', ') }, t('routeDroppedModels', { count: r.droppedModels.length })) : null,
					h('span', null, t('routePriority', { p: Number(r && r.priority) || 0 })),
					Number(r?.avgHeaderMs) > 0 ? h('span', null, t('routeLatency', { ms: Math.round(Number(r.avgHeaderMs)) })) : null,
					h('span', { className: 'dcp-route-card__id' }, rKey),
					showExpiry && !expiry ? h('span', { className: 'dcp-route-card__wide' }, t('expiryUnknown')) : null,
					noteText ? h('span', { className: 'dcp-route-card__wide' }, noteText) : null,
					policyText ? h('span', { className: 'dcp-route-card__wide' }, policyText) : null,
					(doc?.pool?.supportsRouteRefresh === true || hasPacks || brk || canRelogin || modelIndex.has(rKey)) ? h('div', { className: 'dcp-route-card__actions' },
						canRelogin ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--solid',
							onClick: () => openReloginForRoute(r) }, t('routeRelogin')) : null,
						doc?.pool?.supportsRouteRefresh === true ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm',
							disabled: st.refreshingRoute === '*' || st.refreshingRoute === rKey,
							'aria-busy': st.refreshingRoute === rKey ? 'true' : 'false',
							onClick: () => void loadPool(true, rKey) }, st.refreshingRoute === rKey ? t('refreshing') : t('reloadRoute')) : null,
						modelIndex.has(rKey) ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => openModels(rKey) }, glyph(icons.models, 13), t('viewModels')) : null,
						hasPacks ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => openPackages(packKey) }, glyph(icons.packs, 13), t('viewPackages')) : null,
						brk ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: brkBusy !== '', onClick: () => void onResetBreaker(rKey) }, t('breakerClearOne')) : null) : null,
				) : null,
			);
			});
			const hasBurnFirst = Array.isArray(doc && doc.pool && doc.pool.burnFirst) && doc.pool.burnFirst.length > 0;
			const routesSec = poolRoutesSection({
				routes, visibleRoutes, routeRows, searchRoutes, hiddenRouteCount, showAllRoutes, setShowAllRoutes,
				routeSearch, routeQuery, setRouteQuery, routeFilter, setRouteFilter, hasBurnFirst, voucherFirst,
				t, glyph, icons,
			});
			return { routesSec };
		}

		function poolModelLibrary(page, feedback, data, navigation) {
			const { t, st, view, doc } = page;
			const { onCopyModelId } = feedback;
			const {
				hasError, nowMs, routeNameByKey, mergeOn, showRoutesOn, boostOn, brokenByKey, breakerLabel,
				fallbackByKey, windowWaitByKey,
			} = data;
			const {
				modelRoute, setModelRoute, modelSearch, libQuery, setLibQuery, libFilter, setLibFilter,
				libOpenId, setLibOpenId, jumpToRoute,
			} = navigation;
			const libModels = view === 'models' && Array.isArray(doc?.models) ? doc.models : [];
			const offerModels = libModels.filter(m => modelFreeNow(m, nowMs)).slice(0, 12);
			const offersList = offerModels.length === 0 || libQuery || modelRoute || libFilter !== 'all' ? null : h('div', { className: 'dcp-offers' },
				h('span', { className: 'dcp-offers__label' }, t('modelOffers')),
				offerModels.map((m, i) => {
					const left = freeLeft(m.freeUntil);
					const sub = left !== '' ? t('freeLeft', left) : (m.freeLabel ? String(m.freeLabel) : t('libFree'));
					return h('button', {
						type: 'button', onClick: () => { setLibQuery(String(m.id || m.name)); setLibOpenId(String(m.id || '')); },
						className: 'dcp-offers__chip', key: String((m && m.id) || '') + ':' + i,
						title: [m && m.freeLabel ? String(m.freeLabel) : '', m && m.freeUntil ? t('freeUntil', { time: clockIso(m.freeUntil) }) : ''].filter(Boolean).join(' · '),
					},
					h('span', null, String((m && (((!mergeOn || m.unmerged === true) ? (m.routeName || m.name) : m.name) || m.id)) || '?')),
					h('span', { className: 'dcp-offers__sub' }, sub));
				}),
			);
			// —— 模型库独立页签 ——
			const libQ = String(libQuery || '').trim().toLowerCase();
			const libFiltered = libModels.filter((m) => {
			if (!m) return false;
			if (modelRoute && !m.routes?.includes(modelRoute)) return false;
			if (libFilter === 'free' && !modelFreeNow(m, nowMs, modelRoute)) return false;
			if (libFilter === 'reasoning' && m.reasoning !== true) return false;
			if (libQ === '') return true;
			const hay = (String(m.baseName || '') + ' ' + String(m.name || '') + ' ' + String(m.id || '') + ' ' + (Array.isArray(m.channelLabels) ? m.channelLabels.join(' ') : '')).toLowerCase();
			return hay.includes(libQ) || (Array.isArray(m.routes) && m.routes.some(key =>
				[key, routeNameByKey.get(key)].join(' ').toLowerCase().includes(libQ)));
			});
			const latchesMap = (doc && doc.pool && doc.pool.latches && typeof doc.pool.latches === 'object') ? doc.pool.latches : {};
			const libraryRow = (m, i) => {
				const mId = String(m.id || '');
				const nm = String(m.baseName || m.name || mId || '?');
				const labels = Array.isArray(m.channelLabels) ? m.channelLabels : [];
				const cRoutes = Array.isArray(m.routes) ? m.routes : [];
				const deniedList = Array.isArray(m.accessDenied) ? m.accessDenied : [];
				const refusedList = Array.isArray(m.contentPaused) ? m.contentPaused : [];
				const limited = new Set([...deniedList, ...refusedList].map(item => item?.key).filter(Boolean)).size;
				const rateN = m.rate !== undefined ? Number(m.rate) : NaN;
				const free = modelFreeNow(m, nowMs, modelRoute);
				const isOpen = libOpenId === mId && mId !== '';
				const attempts = isOpen && Array.isArray(m.attemptOrder) ? m.attemptOrder : null;
				const shownRoutes = attempts ? attempts.concat(cRoutes.filter((k) => !attempts.includes(k))) : cRoutes;
				const activeLatch = mId && typeof latchesMap[mId] === 'string' ? latchesMap[mId] : '';
				const ctxK = Number(m.contextWindow) > 0 ? Math.round(Number(m.contextWindow) / 1000) : 0;
				const chips = !isOpen ? null : (shownRoutes.length > 0 ? shownRoutes : labels).map((rk, rkIdx) => {
					const rkStr = String(rk);
					// 旧宿主只提供合并结果，不能凭组级免费标记推断每条路由的价格。
					const routeFree = Array.isArray(m.freeRoutes) && modelFreeNow(m, nowMs, rkStr);
					const isLatch = activeLatch !== '' && rkStr === activeLatch;
					const breaker = brokenByKey.get(rkStr);
					const denied = deniedList.find(item => item?.key === rkStr);
					// 连续拒答的路由仍留在尝试顺序末尾，与已排除的冷却路由不同，所以保留编号。
					const refused = !denied && refusedList.find(item => item?.key === rkStr);
					const cooling = !!denied || (attempts ? rkIdx >= attempts.length : !!breaker);
					const prefix = attempts && !cooling ? '#' + (rkIdx + 1) + ' ' : '';
					const reason = fallbackByKey.get(rkStr);
					const winWait = !denied && !cooling ? (windowWaitByKey.get(rkStr) || 0) : 0;
					const state = denied ? t('modelDenied') : cooling ? (breaker?.reason ? breakerLabel(breaker) : t('libCooling'))
						: refused ? t('modelPaused') : (winWait > 0 ? t('windowLimit') : (reason ? t('fallback_' + reason) : ''));
					const pause = denied || (refused && !cooling ? refused : breaker);
					const go = routeNameByKey.has(rkStr);
					return h(go ? 'button' : 'span', {
						...(go ? { type: 'button', onClick: () => jumpToRoute(rkStr), title: t('routeJump', { name: routeNameByKey.get(rkStr) }) } : {}),
						key: rkStr + ':' + rkIdx,
						className: 'dcp-lib__chip' + (cooling || refused || reason || winWait > 0 ? ' dcp-lib__chip--off' : (isLatch ? ' dcp-lib__chip--latch' : '')) + (go ? ' dcp-lib__chip--go' : ''),
					}, prefix + (routeNameByKey.get(rkStr) || rkStr), routeFree ? ' · ' + t('libFree') : '', state ? ' · ' + state : '',
					(cooling || refused) && pause?.leftMs > 0 ? h(BreakerCountdown, { leftMs: pause.leftMs, fetchedAt: st.at }) : (winWait > 0 ? h(BreakerCountdown, { leftMs: winWait, fetchedAt: st.at }) : null),
					isLatch ? ' · ' + t('libLatch') : '');
				});
				return h('div', { className: 'dcp-lib__item', key: mId + ':' + i },
					h('div', { className: 'dcp-model-line' }, h('button', {
						type: 'button', className: 'dcp-lib__row', 'aria-expanded': isOpen ? 'true' : 'false',
						onClick: () => setLibOpenId((cur) => (cur === mId ? '' : mId)),
					},
					h('span', { className: 'dcp-lib__rank' }, String(i + 1)),
					h('div', { className: 'dcp-lib__main' },
						h('div', { className: 'dcp-lib__name', title: m.free && !free ? nm : String(m.routeName || nm) }, nm),
						(showRoutesOn || !mergeOn || m.unmerged === true) && labels.length > 0
							? h('div', { className: 'dcp-lib__src' }, labels.map(String).join(' · ')) : null),
					h('div', { className: 'dcp-lib__tags' },
						limited > 0 ? h('span', { className: 'dcp-tag dcp-tag--warn' }, t('libLimited', { count: limited })) : null,
						free ? h('span', { className: 'dcp-tag dcp-tag--ok' }, t('libFree')) : null,
						Number.isFinite(rateN) && rateN > 0 ? h('span', { className: 'dcp-lib__rate', title: t('rateTitle') }, t('rate', { value: fmt(rateN) })) : null),
					chevron(isOpen)),
					mId ? h('button', { type: 'button', className: 'dcp-iconbtn dcp-copy-id', title: t('modelIdCopy'),
						'aria-label': t('copyThis', { id: mId }), onClick: () => onCopyModelId(mId) }, glyph(icons.copy, 14)) : null),
					isOpen ? h('div', { className: 'dcp-lib__sub' },
						h('span', { className: 'dcp-lib__subhead' }, t(attempts ? 'libAttempt' : 'libRoutesDetail')),
						...chips,
						h('div', { className: 'dcp-lib__foot' },
							h('span', null, ctxK > 0 ? t('libCtx', { k: ctxK }) : ''),
							mId !== '' ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--mono', title: t('modelIdCopy'), onClick: () => onCopyModelId(mId) }, mId) : null)) : null,
				);
			};
			const librarySec = poolModelLibrarySection({
				doc, hasError, libModels, libFiltered, offersList, modelRoute, setModelRoute, routeNameByKey,
				boostOn, modelSearch, libQuery, setLibQuery, libFilter, setLibFilter, libraryRow,
				t, glyph, icons, closePath: CLOSE_PATH,
			});
			return { librarySec };
		}

		const RaccoonVerification = poolCreateRaccoonVerification({ checkinPath: POOL_CHECKIN_PATH, fallbackT: safeT });

		// 切换窗口可能关闭浮层。只在本次会话保留待核对标记，不保存登录信息。
		let pendingDuMate = null;
		const checkinDay = () => Math.floor((Date.now() + 28800000) / 86400000);
		const raccoonId = 'xiaohuanxiong';
		const raccoonDone = row => row?.state === 'done' || row?.state === 'claimed';
		const receiptFields = ({ id, displayName, state, note, reward }) => ({ id, displayName, state, note, reward });

		// 今日快照只补齐未操作过的渠道。保留本轮的新领数、失败原因及其他账号的明细。
		function mergeCheckinRows(daily, batch) {
			const rows = new Map(daily.map(row => [row.id, row]));
			for (const row of batch) rows.set(row.id, row);
			return [...rows.values()];
		}

		function useAccountActions(page, feedback, data, drawer) {
			const { t, st, doc, broken } = page;
			const { panelAlive, cancelLater, later, claimTimerRef, showToast } = feedback;
			const { routes, qt } = data;
			const { reloginTabOf, openReloginForRoute } = drawer;
			const [claim, setClaim] = react.useState('idle');
			const today = checkinDay();
			const [duMate, setDuMate] = react.useState(pendingDuMate?.day === today ? pendingDuMate : null);
			const [duMateBusy, setDuMateBusy] = react.useState(false);
			const duMateLock = react.useRef(false);
			const duMateCtrlRef = react.useRef(null);
			const [challenge, setChallenge] = react.useState(null);
			const activeChallenge = react.useRef(null);
			const [batch, setLastCheckin] = react.useState([]);
			const [daily, setDaily] = react.useState(null);
			const statusRead = react.useRef(null);
			const awaitingReward = react.useRef(null);
			const receiptDay = react.useRef(today);
			const syncRaccoon = st.prefs?.autoCheckin === true && !st.prefs.disabledChannels?.includes(raccoonId) &&
				routes.some(r => r.key === raccoonId);
			const lastCheckin = mergeCheckinRows(syncRaccoon && daily?.day === today ? daily.rows : [],
				receiptDay.current === today ? batch : []);
			const raccoon = !challenge && lastCheckin.find(row => row.id === raccoonId && row.state === 'manual');
			react.useEffect(() => {
				if (receiptDay.current === today) return;
				receiptDay.current = today;
				activeChallenge.current = null;
				setLastCheckin([]);
				setChallenge(null);
				setClaim(value => value === 'busy' ? value : 'idle');
				if (pendingDuMate?.day !== today) pendingDuMate = null;
				setDuMate(pendingDuMate);
			}, [today]);
			const [brkBusy, setBrkBusy] = react.useState('');
			const [caBusy, setCaBusy] = react.useState(false);
			const claimLock = react.useRef(null);
			const caCtrlRef = react.useRef(null);
			const breakerLock = react.useRef(false);
			react.useEffect(() => {
				panelAlive.current = true;
				return () => {
					panelAlive.current = false;
					claimLock.current?.abort();
					duMateCtrlRef.current?.abort();
					duMateCtrlRef.current = null;
					caCtrlRef.current?.abort();
					caCtrlRef.current = null;
				};
			}, []);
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

			const checkDuMate = async (open = false, quiet = false) => {
				if (!duMate || duMate.day !== checkinDay() || duMateLock.current || claimLock.current) return;
				duMateLock.current = true;
				const ctrl = new AbortController();
				duMateCtrlRef.current = ctrl;
				setDuMateBusy(true);
				try {
					if (open) {
						const reply = await postJson('/plugins/dsh-connect/dumate/checkin', {}, 8000, { 'x-camel-interactive': 'open-dumate' }, ctrl.signal);
						if (!reply?.opened) throw new Error(t('dumateOpenFailed'));
						return;
					}
					const result = await postJson(POOL_CHECKIN_PATH + '/dumate?confirm=1', {}, 16000, {}, ctrl.signal);
					if (!panelAlive.current || pendingDuMate !== duMate || duMate.day !== checkinDay()) return;
					if (result?.state === 'done') {
						pendingDuMate = null;
						setDuMate(null);
						const confirmed = rows => rows.map(r => r?.id === 'dumate' ? { ...r, state: 'done', note: t('dumateDone') } : r);
						setLastCheckin(confirmed);
						// 同时有小浣熊待验证时，其完成提示也应使用最新回执。
						setChallenge(prev => !prev?.sum ? prev : { ...prev, rows: confirmed(prev.rows), sum: { ...prev.sum,
							done: (Number(prev.sum.done) || 0) + 1, manual: Math.max(0, (Number(prev.sum.manual) || 0) - 1),
						} });
						showToast({ ok: true, text: t('dumateDone') });
						void loadPool(true, 'dumate');
					} else if (!quiet) {
						showToast({ ok: false, text: result?.state === 'manual' ? t('dumateHint') : result?.note || t('checkinFailed') });
					}
				} catch (e) {
					if (!quiet && panelAlive.current && !ctrl.signal.aborted) {
						showToast({ ok: false, text: open ? t('dumateOpenFailed') : errMsg(e, t, 16000) });
					}
				} finally {
					if (duMateCtrlRef.current === ctrl) duMateCtrlRef.current = null;
					duMateLock.current = false;
					if (panelAlive.current) setDuMateBusy(false);
				}
			};
			react.useEffect(() => {
				if (!duMate) return;
				const confirm = () => void checkDuMate(false, true);
				window.addEventListener('focus', confirm);
				return () => window.removeEventListener('focus', confirm);
			}, [duMate]);
			react.useEffect(() => { if (duMate) void checkDuMate(false, true); }, []);

			// 重新打开或切回时只核对官方状态，不准备挑战、不发起领取。
			react.useEffect(() => {
				if (!syncRaccoon) return;
				const refresh = async () => {
					if (document.visibilityState === 'hidden' || statusRead.current || claimLock.current || activeChallenge.current?.submitting) return;
					const started = checkinDay();
					const ctrl = new AbortController();
					statusRead.current = ctrl;
					try {
						const result = await getJson('/plugins/dsh-connect/status' + '?checkin=' + raccoonId, 16000, ctrl.signal);
						if (ctrl.signal.aborted || !panelAlive.current || started !== checkinDay() ||
							result?.day !== new Date(started * 86400000).toISOString().slice(0, 10) || !Array.isArray(result.results)) return;
						const rows = result.results.filter(row => row?.id).map(receiptFields);
						setDaily({ day: started, rows });
						const row = rows.find(item => item.id === raccoonId);
						// 切换账号后，新的待验证状态也能撤下上一账号的已签回执。
						if (row && ['done', 'manual', 'signed-out'].includes(row.state)) {
							setLastCheckin(prev => prev.filter(item => item.id !== raccoonId ||
								(raccoonDone(row) && raccoonDone(item))));
						}
						if (row?.state === 'manual') awaitingReward.current = started;
						if (row?.state === 'signed-out' || (raccoonDone(row) && awaitingReward.current === started)) {
							awaitingReward.current = null;
							activeChallenge.current = null;
							setChallenge(null);
							if (raccoonDone(row)) void loadPool(false);
						}
					} catch { /* 核对失败时保留现有回执，下次聚焦再查。 */ }
					finally { if (statusRead.current === ctrl) statusRead.current = null; }
				};
				void refresh();
				window.addEventListener('focus', refresh);
				document.addEventListener('visibilitychange', refresh);
				return () => {
					window.removeEventListener('focus', refresh);
					document.removeEventListener('visibilitychange', refresh);
					statusRead.current?.abort();
					statusRead.current = null;
				};
			}, [syncRaccoon, today]);

			const openVerification = challenge => {
				const active = { challengeId: challenge.challengeId, submitting: false };
				activeChallenge.current = active;
				setChallenge({ ...challenge, beginSubmit: () => {
					if (!panelAlive.current || activeChallenge.current !== active || active.submitting || challenge.day !== checkinDay()) return false;
					statusRead.current?.abort();
					active.submitting = true;
					return true;
				} });
			};
			const checkinIssues = (rows, sum) => poolCheckinIssues(rows, sum, t);
			const onCheckin = async () => {
				if (claimLock.current || activeChallenge.current || duMateLock.current) return;
				statusRead.current?.abort();
				const started = checkinDay();
				claimLock.current = new AbortController();
				if (claimTimerRef.current !== null) { cancelLater(claimTimerRef.current); claimTimerRef.current = null; }
				setClaim('busy');
				try {
					const r = await doCheckin(claimLock.current);
					if (!panelAlive.current) return;
					const sum = r?.body?.summary;
					const resRows = r?.body?.results;
					if (!r?.ok || !sum || !Array.isArray(resRows)) throw new Error(t('checkinFailed'));
					if (started !== checkinDay()) {
						setClaim('idle');
						showToast({ ok: false, text: t('checkinNewDay') });
						return;
					}
					receiptDay.current = started;
					const rows = resRows.filter(x => x && x.state !== 'unsupported').map(receiptFields);
					setDaily(null);
					setLastCheckin(rows);
					const dm = resRows.find(x => x?.id === 'dumate' && x.state === 'manual');
					pendingDuMate = dm ? { day: started, canOpen: dm.canOpenDesktop === true, note: dm.note } : null;
					setDuMate(pendingDuMate);
					const waiting = resRows.find(x => x?.id === raccoonId && x.state === 'manual');
					awaitingReward.current = waiting ? started : null;
					const pending = waiting?.challengeId;
					if (pending) {
						openVerification({ challengeId: pending, day: started, rows, sum });
						showToast(null);
					}
					const notes = resRows.filter(Boolean).map(x => {
						const name = String(x.displayName || x.id || '');
						const label = t('checkinState_' + String(x.state || 'failed').replace('-', '_'));
						const detail = x.note || x.message;
						return name + ': ' + label + (detail ? '（' + String(detail) + '）' : '');
					}).join('\n');
					const claimed = Number(sum.claimed) || 0;
					const done = Number(sum.done) || 0;
					const manual = Number(sum.manual) || 0;
					const unavailable = Number(sum.unavailable) || 0;
					const failed = Number(sum.failed) || 0;
					const complete = !failed && !manual && !unavailable;
					setClaim(failed ? 'failed' : complete ? 'done' : 'idle');
					const msg = t('checkinSummary', { claimed, done }) + checkinIssues(resRows, sum);
					// 唯一未完成项已有专属提示，避免切回窗口时重复报错。
					if (dm && manual === 1 && !failed && !unavailable) showToast(null);
					else if (!pending) showToast({ ok: complete, text: msg, title: notes }, complete ? 6000 : 9000);
					// 后端已让新领渠道的旧余额失效。单条只刷新该路由，多条复用其余渠道的缓存。
					const fresh = resRows.filter(x => x?.state === 'claimed' && x.id);
					later(() => {
						if (fresh.length === 1) void loadPool(true, fresh[0].id);
						else void loadPool(false);
					}, 600);
				} catch (e) {
					if (!panelAlive.current) return;
					setClaim('failed');
					showToast({ ok: false, text: t('checkinFailed') + ': ' + errMsg(e, t, 30000) }, 6000);
				} finally {
					claimLock.current = null;
				}
				claimTimerRef.current = later(() => { claimTimerRef.current = null; setClaim('idle'); }, 5000);
			};
			const recordReward = (result, detail) => {
				awaitingReward.current = null;
				const row = { id: raccoonId, displayName: t('addRaccoon'), state: result.state, note: detail };
				setLastCheckin(rows => mergeCheckinRows(rows, [row]));
				void loadPool(false);
			};
			const onVerifyRaccoon = async () => {
				if (!raccoon || claimLock.current || activeChallenge.current || duMateLock.current || checkinDay() !== today) return;
				statusRead.current?.abort();
				const ctrl = new AbortController();
				claimLock.current = ctrl;
				if (claimTimerRef.current !== null) { cancelLater(claimTimerRef.current); claimTimerRef.current = null; }
				setClaim('busy');
				showToast(null);
				try {
					const result = await postJson(POOL_CHECKIN_PATH + '/' + raccoonId, { action: 'prepare' },
						30000, { 'x-camel-interactive': '1' }, ctrl.signal);
					if (ctrl.signal.aborted || !panelAlive.current || checkinDay() !== today) return;
					if (raccoonDone(result)) {
						const detail = result.note || t('addRaccoon') + ' · ' + t('checkinState_done');
						recordReward(result, detail);
						showToast({ ok: true, text: detail });
					} else if (result?.state === 'manual' && result.challengeId) {
						openVerification({ challengeId: result.challengeId, day: today });
					} else showToast({ ok: false, text: result?.note || t('verifyFail') });
				} catch (e) {
					if (!ctrl.signal.aborted && panelAlive.current && checkinDay() === today)
						showToast({ ok: false, text: errMsg(e, t, 30000) });
				} finally {
					if (claimLock.current === ctrl) claimLock.current = null;
					if (panelAlive.current) setClaim('idle');
				}
			};
			const finishVerification = result => {
				if (!panelAlive.current || !challenge || activeChallenge.current?.challengeId !== challenge.challengeId) return;
				activeChallenge.current = null;
				setChallenge(null);
				setClaim('idle');
				if (challenge.day !== checkinDay()) return;
				const ok = raccoonDone(result);
				const detail = result?.note || (ok ? t('addRaccoon') + ' · ' + t('checkinState_done') : t('verifyFail'));
				if (ok) {
					statusRead.current?.abort();
					recordReward(result, detail);
				}
				if (!ok || !challenge.sum) {
					showToast({ ok, text: detail });
					return;
				}
				const sum = challenge.sum;
				const msg = t('checkinSummary', {
					claimed: (Number(sum.claimed) || 0) + (result?.state === 'claimed' ? 1 : 0),
					done: (Number(sum.done) || 0) + (result?.state === 'done' ? 1 : 0),
				});
				const rest = challenge.rows.filter(x => x && x.id !== 'xiaohuanxiong')
					.map(x => (x.displayName || x.id) + ' · ' + t('checkinState_' + String(x.state).replace('-', '_')) + (x.note ? ' · ' + x.note : ''));
				const manual = Math.max(0, (Number(sum.manual) || 0) - 1);
				const summary = msg + checkinIssues(challenge.rows.filter(x => x?.id !== 'xiaohuanxiong'), { ...sum, manual });
				showToast({ ok: ok && !sum.failed && !manual && !sum.unavailable, text: detail + ' · ' + summary, title: [detail, ...rest].join('\n') }, 9500);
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
			async function runAccountAction(action) {
				if (caCtrlRef.current) return;
				const ctrl = new AbortController();
				caCtrlRef.current = ctrl;
				setCaBusy(true);
				try {
					const result = await postJson('/plugins/dsh-pool/codearts-oauth', { action }, 15000, {}, ctrl.signal);
					if (!panelAlive.current || caCtrlRef.current !== ctrl) return;
					if (result?.ok === false) throw new Error(result.error || 'HTTP 200');
					if (action === 'refresh') {
						await st.reload();
						return;
					}
					if (result?.url) {
						let opened = null;
						try { opened = window.open(result.url, '_blank', 'noopener'); } catch {}
						if (!opened) showToast({ ok: false, text: '登录弹窗被拦截，请允许弹窗或手动打开：' + result.url }, 8000);
					}
					for (const ms of [1200, 4000, 10000]) later(() => { void st.reload(); }, ms);
				} catch (error) {
					if (panelAlive.current && caCtrlRef.current === ctrl) {
						const key = action === 'refresh' ? 'caRetryFailed' : 'caLoginFailed';
						showToast({ ok: false, text: qt(key, { error: errMsg(error, qt, 15000) }) }, 5000);
					}
				} finally {
					if (caCtrlRef.current === ctrl) {
						caCtrlRef.current = null;
						if (panelAlive.current) setCaBusy(false);
					}
				}
			}
			const caLogin = () => runAccountAction('start');
			const caRetry = () => runAccountAction('refresh');
			// 从没接入过 CodeArts 的用户不提醒。登录过、报过错，或池里已有它的路由才算在用。
			const caInUse = caLoggedIn || caStale || caErr !== '' || routes.some(r => r.key === 'codearts');
			const caAlert = doc !== undefined && !caHealthy && caInUse;
			const caAsksLogin = caNeedsLogin || !caLoggedIn;
			const attnRow = poolAttentionRow;
			const codeartsRow = !caAlert ? null : attnRow('codearts', caErrKind === 'auth' ? 'err' : 'warn', qt('caShort'), caReason,
				h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: caBusy, 'aria-busy': caBusy ? 'true' : 'false', onClick: caAsksLogin ? caLogin : caRetry },
					caBusy ? qt(caNeedsLogin ? 'caLoggingIn' : 'caRetrying') : qt(caAsksLogin ? 'caRelogin' : 'caRetry')),
				caErr || undefined);
			const authBrokenRoutes = routes.filter((r) => {
				if (!r || !r.key || r.key === 'codearts' || !r.error) return false;
				const cleanErr = cleanErrorText(r.error);
				return cleanErr !== '' && netIssue(cleanErr) === '' && authIssue(cleanErr) !== '';
			});
			const authBrokenRows = authBrokenRoutes.map((r) => {
				const rk = String(r.key);
				const nm = String(r.displayName || rk);
				const cleanErr = cleanErrorText(r.error);
				const canRelogin = reloginTabOf(r) !== '';
				return attnRow('auth:' + rk, 'err', nm, t('routeAuthAttn'),
					canRelogin ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => openReloginForRoute(r) }, t('routeRelogin')) : null,
					cleanErr || undefined);
			});
			const overviewAlert = broken.length > 0 || caAlert || authBrokenRoutes.length > 0 || !!duMate || !!raccoon;
			return {
				raccoon, onVerifyRaccoon,
				claim, duMate, duMateBusy, challenge, lastCheckin, brkBusy, onResetBreaker, checkDuMate,
				onCheckin, finishVerification, caAlert, attnRow, codeartsRow, authBrokenRows,
				overviewAlert,
			};
		}

		async function copySummary(t) {
		const { doc: s, at } = snapshotShared();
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
		const now = Date.now();
		for (const m of allModels) {
		if (modelFreeNow(m, now)) {
		lines.push('  * ' + String((m.name || m.id) || '?') + '  ' + (m.freeUntil !== undefined ? t('freeUntil', { time: clockIso(m.freeUntil) }) : (m.freeLabel || t('libFree'))));
		}
		}
		lines.push('');
		lines.push(t('modelLibrary') + ' · ' + t('curatedCount', { count: allModels.length }));
		for (let li = 0; li < allModels.length; li++) {
		const lm = allModels[li];
		const ln = String((lm && lm.name) || (lm && lm.id) || '?');
		const lt = modelFreeNow(lm, now) ? ' [' + t('libFree') + ']' : (lm?.rate > 0 ? ' ' + t('rate', { value: fmt(lm.rate) }) : '');
		lines.push('  ' + String(li + 1) + '. ' + ln + lt);
		}
		lines.push(t('patch', { patch: String(s.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(at) }));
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

		function usePanelFeedback(page) {
			const { t } = page;
			const [toast, setToast] = react.useState(null);
			const [copied, setCopied] = react.useState(false);
			const panelAlive = react.useRef(true);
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
			react.useEffect(() => () => clearLater(), []);
			const showToast = (next, ms = 4000) => {
				if (!panelAlive.current) return;
				if (toastTimerRef.current !== null) { cancelLater(toastTimerRef.current); toastTimerRef.current = null; }
				setToast(next);
				if (next !== null && ms > 0) {
					toastTimerRef.current = later(() => { toastTimerRef.current = null; setToast(null); }, ms);
				}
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
			return {
				toast, copied, panelAlive, cancelLater, later, claimTimerRef, showToast, onCopyModelId,
				onCopy,
			};
		}

		function usePoolNavigation(page, feedback, data) {
			const { view, setView } = page;
			const { later } = feedback;
			const { accounts, livePack, filteredRoutes } = data;
			// 上游可提前结束活动。仅在模型页可见时跟进宿主快照，复用余额缓存。
			const followPrices = view === 'models' && page.doc?.pool?.routes?.some(r => r.kind === 'workbuddy');
			react.useEffect(() => {
				if (!followPrices) return;
				const update = () => {
					if (document.visibilityState !== 'hidden' && Date.now() - snapshotShared().at >= 10000) void loadPool(false);
				};
				update();
				const timer = setInterval(update, 15000);
				return () => clearInterval(timer);
			}, [followPrices]);
			const [expanded, setExpanded] = react.useState(false);
			const [expOpen, setExpOpen] = react.useState(false);
			const [attnOpen, setAttnOpen] = react.useState(false);
			const [hideZero, setHideZero] = react.useState(true);
			const [showAllRoutes, setShowAllRoutes] = react.useState(false);
			const [routeQuery, setRouteQuery] = react.useState('');
			const [routeFilter, setRouteFilter] = react.useState('all');
			const [modelRoute, setModelRoute] = react.useState('');
			const [showPackages, setShowPackages] = react.useState(false);
			// Per panel, never persistent. Restore once for each mounted tab body.
			const drafts = react.useRef(new Map());
			const scroll = react.useRef(new Map());
			const section = view === 'detail' && showPackages ? 'packages' : view;
			const restoreScroll = react.useCallback(node => {
				if (node) node.scrollTop = scroll.current.get(section) ?? 0;
			}, [section]);
			const rememberScroll = event => scroll.current.set(section, event.currentTarget.scrollTop);
			const [distKey, setDistKey] = react.useState('');
			const [voucherOpen, setVoucherOpen] = react.useState(false);
			const routeSearch = react.useRef(null);
			const modelSearch = react.useRef(null);
			const [openRouteKey, setOpenRouteKey] = react.useState('');
			const routeButtons = react.useRef(new Map());
			const [packageRoute, setPackageRoute] = react.useState('');
			const packageSearch = react.useRef(null);
			const [query, setQuery] = react.useState('');
			const [libQuery, setLibQuery] = react.useState('');
			const [libFilter, setLibFilter] = react.useState('all');
			const [libOpenId, setLibOpenId] = react.useState('');
			const showingPacks = view === 'detail' && showPackages && accounts.length > 0;
			const jumpToRoute = key => {
				setView('overview');
				setRouteQuery('');
				setRouteFilter('all');
				if (!filteredRoutes.some(r => r.key === key)) setShowAllRoutes(true);
				setOpenRouteKey(key);
				later(() => {
					const button = routeButtons.current.get(key);
					button?.focus?.({ preventScroll: true });
					button?.parentElement?.scrollIntoView?.({ block: 'nearest' });
				}, 0);
			};
			const openPackages = (key = '') => {
				setPackageRoute(key);
				setQuery('');
				setExpanded(false);
				setHideZero(accounts.some(a => (!key || a?.route === key) && livePack(a)));
				setShowPackages(true);
				setView('detail');
				later(() => packageSearch.current?.focus?.({ preventScroll: true }), 0);
			};
			const openModels = (key = '') => {
				setModelRoute(key);
				setLibQuery('');
				setLibOpenId('');
				setLibFilter('all');
				setView('models');
				later(() => modelSearch.current?.focus?.({ preventScroll: true }), 0);
			};
			const focusRoutes = () => {
				setRouteQuery('');
				setRouteFilter('all');
				setShowAllRoutes(true);
				later(() => {
					routeSearch.current?.focus?.({ preventScroll: true });
					routeSearch.current?.closest?.('.dcp-sec')?.scrollIntoView?.({ block: 'start' });
				}, 0);
			};
			return {
				expanded, setExpanded, expOpen, setExpOpen, attnOpen, setAttnOpen, hideZero, setHideZero,
				showAllRoutes, setShowAllRoutes, routeQuery, setRouteQuery, routeFilter, setRouteFilter,
				drafts: drafts.current, restoreScroll, rememberScroll,
				modelRoute, setModelRoute, setShowPackages, distKey, setDistKey, voucherOpen,
				setVoucherOpen, routeSearch, modelSearch, openRouteKey, setOpenRouteKey, routeButtons,
				packageRoute, setPackageRoute, packageSearch, query, setQuery, libQuery, setLibQuery,
				libFilter, setLibFilter, libOpenId, setLibOpenId, showingPacks, jumpToRoute, openPackages,
				openModels, focusRoutes,
			};
		}

		function poolWorkbenchFrame(page, feedback, data, navigation, drawer, actions) {
			const { t, st, view, setView, onClose, doc, refreshAll, props } = page;
			const { toast, copied, later, showToast, onCopy } = feedback;
			const { accounts, isStale, hasError } = data;
			const {
				routeQuery, setRouteQuery, setShowPackages, routeSearch, modelSearch, packageSearch, query,
				setQuery, libQuery, setLibQuery, showingPacks,
			} = navigation;
			const { addOpen, addToggle } = drawer;
			const { overviewAlert } = actions;
			const expandLabel = t(props.expandedView ? 'compactPanel' : 'expandPanel');
			const head = h('div', { className: 'dcp-head' },
				h('span', { className: 'dcp-head__ico' }, POOL_ICON),
				h('span', { className: 'dcp-head__title', id: 'dcp-title' }, t('panelTitle')),
				h('span', { className: 'dcp-head__state', title: st.at > 0 ? t('fetchedAt', { time: clock(st.at) }) : undefined },
					st.busy ? t('refreshing') : (st.at > 0 ? ago(st.at, t) : '')),
				h('button', { type: 'button', className: 'dcp-iconbtn dcp-copy' + (copied ? ' dcp-copy--ok' : ''), onClick: onCopy,
					disabled: !doc, title: copied ? t('copied') : t('copy'), 'aria-label': t('copy') },
					glyph(copied ? 'M2.5 8 6 11.5 13.5 4' : icons.copy, 15),
					h('span', { className: 'dcp-live--sr' }, copied ? t('copied') : t('copy'))),
				h('button', {
					type: 'button', className: 'dcp-iconbtn', 'data-dcp-autofocus': '1', onClick: refreshAll,
					disabled: st.busy, 'aria-busy': st.busy ? 'true' : 'false', 'aria-label': t('refresh'), title: t('refresh') + ' (R)',
				}, glyph(REFRESH_PATH, 16, st.busy ? 'dcp-spin' : undefined)),
				h('button', { type: 'button', className: 'dcp-iconbtn dcp-expand', onClick: props.onExpand,
					title: expandLabel, 'aria-label': expandLabel, 'aria-pressed': props.expandedView === true },
					glyph(props.expandedView ? icons.compact : icons.expand, 15)),
				h('button', { type: 'button', className: 'dcp-iconbtn', onClick: onClose, 'aria-label': t('close'), title: t('close') }, glyph(CLOSE_PATH, 16)),
			);
			const tabList = [['overview', 'tabOverview'], ['models', 'tabModels'], ['usage', 'tabUsage'], ['calendar', 'tabCalendar'], ['detail', 'tabDetail']];
			const onTabKeyDown = (e, idx) => {
			let nextIdx = -1;
			if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabList.length;
			else if (e.key === 'ArrowLeft') nextIdx = (idx + tabList.length - 1) % tabList.length;
			else if (e.key === 'Home') nextIdx = 0;
			else if (e.key === 'End') nextIdx = tabList.length - 1;
			if (nextIdx >= 0) {
			e.preventDefault();
			const nextKey = tabList[nextIdx][0];
			if (nextKey === 'detail') setShowPackages(false);
			setView(nextKey);
			const el = typeof document !== 'undefined' ? document.getElementById('dcp-tab-' + nextKey) : null;
			if (el && typeof el.focus === 'function') el.focus();
			}
			};
			const tabs = h('div', { className: 'dcp-tabs', role: 'tablist', 'aria-labelledby': 'dcp-title' },
				...tabList.map(([k, label], idx) => h('button', {
					key: k, type: 'button', role: 'tab', id: 'dcp-tab-' + k,
					className: view === k ? 'dcp-tab dcp-tab--on' : 'dcp-tab',
					'aria-selected': view === k ? 'true' : 'false',
					'aria-controls': 'dcp-tabpanel',
					tabIndex: view === k ? 0 : -1,
					onKeyDown: (e) => onTabKeyDown(e, idx),
					onClick: () => { if (k === 'detail') setShowPackages(false); setView(k); },
				}, glyph(icons[k], 15), t(label), (k === 'overview' && overviewAlert) ? h('span', { className: 'dcp-dot', title: t('attnTitle') }) : null)));
			const showAlertLive = hasError || isStale;
			const statusError = st.error === 'unexpected payload' ? t('badStatus') : netText(st.error, t);
			const live = h('div', {
				className: hasError ? 'dcp-live dcp-live--err' : (showAlertLive ? 'dcp-live' : 'dcp-live dcp-live--sr'),
				role: 'status', 'aria-live': 'polite',
			},
			h('span', null, hasError ? (t('errorTitle') + ' · ' + statusError + (doc ? ' · ' + t('keptSnapshot') : '')) : (doc === undefined ? t('loading') : (isStale ? t('stale') : (st.busy ? t('refreshing') : t('updatedLive'))))),
			showAlertLive ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: st.busy, onClick: () => void st.reload() }, t(hasError ? 'retry' : 'refresh')) : null,
			);
			const activeToast = st.prefError ? { ok: false, text: t('prefSaveFailed', { error: netText(st.prefError, t) }) } : toast;
			const toastBar = activeToast === null ? null : h('div', {
				className: activeToast.ok ? 'dcp-toast' : 'dcp-toast dcp-toast--err', role: 'status',
			},
			h('span', { className: 'dcp-dot', 'aria-hidden': 'true' }),
			h('span', { className: 'dcp-toast__text', title: activeToast.title || activeToast.text }, activeToast.text),
			h('button', { type: 'button', className: 'dcp-iconbtn dcp-iconbtn--sm', onClick: () => { showToast(null); if (st.prefError) patch({ prefError: '', lastFailedPref: null }); }, 'aria-label': t('dismiss') }, glyph(CLOSE_PATH, 12)),
			);
			const onPanelKeyDown = (e) => poolHandlePanelKeyDown(e, {
				view, addOpen, addToggle, routeQuery, setRouteQuery, libQuery, setLibQuery,
				showingPacks, query, setQuery, routeSearch, modelSearch, packageSearch,
				accountCount: accounts.length, setShowPackages, later, refreshAll,
			});
			return { head, tabs, live, toastBar, onPanelKeyDown };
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
		    let directory = null;
		    let unsubscribe = null;
		    let disposed = false;
		    const applyHighest = () => {
		      if (disposed || !directory) return;
		      if (snapshotShared().prefs?.poolAutoBoostEffort !== true) return;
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
		    const stopPrefs = observePoolPrefs(applyHighest);
		    return () => {
		      disposed = true;
		      stopPrefs();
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
		const [expandedView, setExpandedView] = react.useState(false);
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
		const maxW = Math.max(1, vw - 16), maxH = Math.max(1, vh - 16);
		const w = expandedView ? Math.min(920, Math.max(1, vw - 32), maxW) : Math.min(476, maxW);
		const h = expandedView
			? Math.min(820, maxH, Math.max(480, Math.round(vh * 0.88)))
			: Math.min(680, maxH, Math.max(360, Math.round(vh * 0.78)));
		let left, top;
		if (expandedView && vw >= 640) {
			left = Math.max(8, Math.round((vw - w) / 2));
			top = Math.max(8, Math.round((vh - h) / 2));
		} else {
			left = rect.right + 10;
			if (left + w + 12 > vw) left = rect.left - w - 10;
			if (left < 8) left = Math.max(8, Math.min(vw - w - 8, rect.left));
			top = rect.bottom - h;
			if (top < 8) top = rect.top;
			if (top + h + 8 > vh) top = Math.max(8, vh - h - 8);
		}
		setPos((prev) => (prev && prev.left === left && prev.top === top && prev.width === w && prev.height === h ? prev : { left: left, top: top, width: w, height: h }));
		}, [expandedView]);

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
		const items = Array.from(root.querySelectorAll('button:not([disabled]):not([tabindex="-1"]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],summary,[tabindex]:not([tabindex="-1"])'));
		if (items.length === 0) return;
		const first = items[0], last = items[items.length - 1];
		if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
		else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
		};
		const toggle = () => { closeReasonRef.current = 'button'; place(); setOpen((v) => !v); };
		const fallback = { left: 8, top: 8, width: Math.min(476, 400), height: 560 };
		const p = pos === undefined ? fallback : pos;
		const isWide = expandedView && p.width >= 700;

		return react.createElement(react.Fragment, null,
		react.createElement('button', {
		ref: btn, type: 'button', className: wide ? 'dcp-side' : 'dcp-side dcp-side--rail',
		title: labelText + ' — ' + t('triggerHint'), 'aria-label': labelText,
		'aria-expanded': open ? 'true' : 'false', 'aria-controls': POOL_PANEL_ID,
		'aria-busy': st.busy ? 'true' : 'false', onClick: toggle,
		},
		react.createElement('span', { className: 'dcp-side__ico' }, POOL_ICON),
		wide ? react.createElement('span', { className: 'dcp-side__label' }, t('nav')) : null,
		wide ? react.createElement('span', { className: hasError || isOff || doc === undefined ? 'dcp-side__value dcp-side__value--off' : 'dcp-side__value' }, badge) : null,
		tone === 'warn' ? react.createElement('span', { className: 'dcp-side__dot dcp-side__dot--warn' }) : null,
		),
		open ? portal(
		react.createElement('div', {
		ref: panel, id: POOL_PANEL_ID, className: 'dcp-pop dshc-glass' + (isWide ? ' dcp-pop--wide' : ''), role: 'dialog', 'aria-modal': 'false',
		'aria-labelledby': 'dcp-title', 'aria-label': t('dialogLabel'), tabIndex: -1, onKeyDown: onPanelKey,
		style: { left: p.left + 'px', top: p.top + 'px', width: p.width + 'px', height: p.height + 'px' },
		},
		react.createElement(PoolCreditsPanel, { t, expandedView, onExpand: () => setExpandedView(v => !v), onClose: () => { closeReasonRef.current = 'button'; setOpen(false); } }),
		),
		document.body) : null,
		);
		}

		function PoolCreditsPanel(props) {
			const t = safeT(props && props.t);
			const st = usePool(true);
			const [view, setView] = react.useState('overview');
			const inUsage = view === 'usage';
			// Only an open model library needs frequent updates for newly announced offers.
			react.useEffect(() => {
				if (view !== 'models') return;
				const check = () => {
					if (document.visibilityState !== 'hidden' && Date.now() - snapshotShared().at >= 15000) void loadPool(false);
				};
				check();
				const timer = setInterval(check, 20000);
				return () => clearInterval(timer);
			}, [view]);
			const usagePane = usePoolUsage(inUsage, POLL_MS, REQUEST_TIMEOUT_MS);
			const onClose = typeof props.onClose === 'function' ? props.onClose : () => {};
			const doc = st.doc;
			const broken = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.broken) ? doc.pool.broken : []);
			const refreshAll = () => { if (inUsage) usagePane.reload(); void st.reload(); };
			const page = { props, t, st, view, setView, inUsage, usagePane, onClose, doc, broken, refreshAll };
			const feedback = usePanelFeedback(page);
			const data = poolPageData(page);
			const navigation = usePoolNavigation(page, feedback, data);
			const drawer = useAddRoute(page, feedback);
			const actions = useAccountActions(page, feedback, data, drawer);
			const frame = poolWorkbenchFrame(page, feedback, data, navigation, drawer, actions);
			const { head, tabs, live, toastBar, onPanelKeyDown } = frame;
			const { accounts, total, routes, countedRoutes, hasError } = data;
			const { showingPacks, setShowPackages, voucherOpen, setVoucherOpen } = navigation;
			const { challenge, lastCheckin, finishVerification } = actions;
			let body;
			if (inUsage) {
				body = react.createElement(PoolUsageSection, { ...usagePane, t, fmt, pct, currentCredits: total,
					routes: st.error ? undefined : routes,
					measuredBalance: r => countedRoute(r) && !r.syntheticBalance ? routeRemaining(r) : NaN });
			} else if (view === 'models') {
				body = poolModelLibrary(page, feedback, data, navigation).librarySec;
			} else if (view === 'calendar') {
				body = h(PoolCalendarView, { t, fmt, at: st.at, chevron });
			} else if (view === 'detail') {
				const { accountsSec, prefsSec, note } = poolSettingsSections(page, data, navigation);
				body = poolSettingsView({
					t, glyph, icons, settingsPath: POOL_SETTINGS_PATH, drafts: navigation.drafts,
					accountCount: accounts.length,
					showingPacks, setShowPackages, accountsSec, prefsSec, note,
				});
			} else {
				const { addSec } = drawer;
				const overview = poolOverviewSections(page, data, navigation, drawer, actions);
				const { totalCard, attention, expiryBar } = overview;
				const { routesSec } = poolRouteCards(page, data, navigation, drawer, actions, overview);
				body = poolOverviewView({
					t, pending: doc === undefined && !hasError, totalCard, addSec, attention, expiryBar, routesSec,
					receipt: poolCheckinReceipt({ lastCheckin, t, glyph, icons, chevron }),
					voucherSummary: poolVoucherSummary({
						countedRoutes, voucherOpen, setVoucherOpen, t, fmt, glyph, icons, chevron, clockIso, shortClock,
					}),
				});
			}
			return react.createElement('div', { className: 'dcp-pop-inner', onKeyDown: onPanelKeyDown },
				head, tabs, inUsage ? null : live,
				h('div', {
					key: view, className: 'dcp-body', id: 'dcp-tabpanel', role: 'tabpanel',
					ref: navigation.restoreScroll, onScroll: navigation.rememberScroll,
					'aria-busy': (inUsage ? usagePane.busy : st.busy) ? 'true' : 'false',
					'aria-labelledby': 'dcp-tab-' + view,
				}, body),
				toastBar,
				challenge ? h(RaccoonVerification, { key: challenge.challengeId, challenge, onVerified: finishVerification, t }) : null,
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
		exports.RaccoonVerification = RaccoonVerification;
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
		  const h = react.createElement;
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
		    pasteToggle: '粘贴 token', pasteLabel: '粘贴 security_token', paste: '保存 token', pasteOk: 'token 已保存',
		    pasteHint: '只粘贴 security_token 时仅对话可用。额度和签到需要用华为云账号登录。',
		    logout: '登出', logoutConfirm: '确认登出', logoutAll: '登出全部', logoutAllConfirm: '确认登出全部', cancel: '取消',
		    pause: '暂停', resume: '恢复', pin: '置顶', unpin: '取消置顶',
		    refresh: '刷新',
		    noAccounts: '还没有账号，先用华为云账号登录或粘贴 token', modelCount: '可用模型',
		    accountCount: '账号数', planEnd: '套餐周期至 {time}', todayExpiring: '{amount} 积分 {time} 到期', basic: '基础包', bonus: '赠送包',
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
		    pasteToggle: 'Paste token', pasteLabel: 'Paste security_token', paste: 'Save token', pasteOk: 'Token saved',
		    pasteHint: 'Pasted token is a fallback (chat only).', logout: 'Sign out', logoutConfirm: 'Confirm sign out', logoutAll: 'Sign out all',
		    logoutAllConfirm: 'Confirm sign out all', cancel: 'Cancel',
		    pause: 'Pause', resume: 'Resume', pin: 'Pin', unpin: 'Unpin', refresh: 'Refresh',
		    noAccounts: 'No accounts yet', modelCount: 'Models', accountCount: 'Accounts',
		    planEnd: 'Plan period ends {time}', todayExpiring: '{amount} credits expire {time}', basic: 'Basic', bonus: 'Bonus', onDemand: 'On-demand',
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
		    return plainError(e) || 'Error';
		  }

		  // 按钮、标签、列表等基础件在 styles/polish.js，这里只有本页的版式。
		  const CSS = [
		    '.dca-wrap{display:flex;flex-direction:column;gap:12px}',
		    '.dca-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:12px 16px}',
		    '.dca-kpi__label{font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		    '.dca-kpi__val{font-size:20px;font-weight:600;line-height:28px;font-variant-numeric:tabular-nums}',
		    '.dca-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
		    '.dca-row .dshc-input{flex:1 1 220px}',
		    '.dca-end{margin-left:auto;display:inline-flex;align-items:center;gap:4px}',
		    '.dca-group{display:flex;align-items:center;gap:8px;min-height:28px;margin:4px 0 -4px;font-weight:600}',
		    '.dca-group .dca-end{font-weight:400}',
		    '.dca-acc{display:flex;flex-direction:column;gap:4px;padding:12px 14px;border-bottom:1px solid var(--cp-border-2)}',
		    '.dca-acc:last-child{border-bottom:0}',
		    '.dca-acc__hd{display:flex;align-items:center;gap:8px;min-height:24px;flex-wrap:wrap}',
		    '.dca-acc__name{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:600}',
		    '.dca-acc__num{margin-left:auto;font-weight:600;font-variant-numeric:tabular-nums}',
		    '.dca-acc__num span{font-weight:400;color:var(--cp-text-3)}',
		    '.dca-acc__meta{display:flex;align-items:center;gap:4px 12px;min-height:24px;flex-wrap:wrap;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		    '.dca-acc__meta .dca-end{gap:0;margin-right:-8px}',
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
		    return h('div', { className: 'dshc-notice', role: 'status' },
		      h('span', null, t('queue') + ' · ' + (parts.length > 0 ? parts.join(' · ') : t('queueIdle'))));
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
		    const kpi = function (key, value) {
		      return h('div', { key: key }, h('div', { className: 'dca-kpi__label' }, t(key)), h('div', { className: 'dca-kpi__val' }, value));
		    };
		    const button = function (label, onClick, kind, off) {
		      return h('button', { type: 'button', className: 'dshc-btn' + (kind ? ' ' + kind : ''), disabled: busy !== '' || off === true, onClick: onClick }, label);
		    };
		    const GHOST = 'dshc-btn--ghost', SMALL = 'dshc-btn--ghost dshc-btn--sm';

		    const accountRows = authAccounts.map(function (a, i) {
		      const cr = creditById.get(String(a.id || '')) || creditById.get(String(a.userId || '')) || creditById.get(String(a.label || ''));
		      const remN = cr && cr.remain !== undefined ? Number(cr.remain) : NaN;
		      const totN = cr ? Number(cr.size ?? cr.total) : NaN; // 接口的账号行用 size 表示总额
		      const pctW = Number.isFinite(remN) && Number.isFinite(totN) && totN > 0 ? Math.max(0, Math.min(100, (remN / totN) * 100)) : -1;
		      const expStr = cr && (cr.expireAt || cr.endTimeMs || cr.endTime) ? clock(cr.expireAt || cr.endTimeMs || cr.endTime) : '';
		      const soonMs = cr ? Date.parse(cr.todayExpiringAt) : NaN;
		      const soonStr = Number(cr && cr.todayExpiring) > 0 && soonMs > Date.now() ? t('todayExpiring', { amount: fmt(cr.todayExpiring), time: creditClock(soonMs, true) }) : '';
		      const accErr = (a.refreshError && String(a.refreshError)) || (cr && cr.error && String(cr.error)) || '';
		      const pill = function (key, tone) { return h('span', { className: 'dshc-pill' + (tone ? ' dshc-pill--' + tone : '') }, t(key)); };
		      const stopConfirm = function () {
		        if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		      };
		      return h('div', { className: 'dca-acc', key: String(a.id || i) },
		        h('div', { className: 'dca-acc__hd' },
		          h('span', { className: 'dca-acc__name' }, String(a.label || a.userName || a.id)),
		          a.pinned ? pill('pinned') : null,
		          a.paused ? pill('paused') : null,
		          a.stale ? pill('stale', 'warn') : null,
		          Number.isFinite(remN) ? h('span', { className: 'dca-acc__num' }, fmt(remN), Number.isFinite(totN) && totN > 0 ? h('span', null, ' / ' + fmt(totN)) : null) : null),
		        accErr !== '' ? h('div', { className: 'dshc-note dshc-err', title: accErr }, plainError(accErr)) : null,
		        h('div', { className: 'dca-acc__meta' },
		          pctW >= 0 ? h('span', { className: 'dshc-bar', 'aria-hidden': 'true' }, h('span', { className: pctW <= 10 ? 'dshc-bar__fill dshc-bar__fill--low' : 'dshc-bar__fill', style: { width: pctW + '%' } })) : null,
		          soonStr !== '' ? h('span', { className: 'dshc-warn' }, soonStr) : null,
		          expStr !== '' ? h('span', null, t('planEnd', { time: expStr })) : null,
		          h('span', { className: 'dca-end' },
		            button(a.paused ? t('resume') : t('pause'), function () { act('pause', { account: a.id, paused: !a.paused }); }, SMALL),
		            button(a.pinned ? t('unpin') : t('pin'), function () { act('pin', { account: a.id, pinned: !a.pinned }); }, SMALL),
		            confirmLogoutId === a.id
		              ? h(react.Fragment, null,
		                  button(t('cancel'), function () { stopConfirm(); setConfirmLogoutId(''); }, SMALL),
		                  button(t('logoutConfirm'), function () { stopConfirm(); setConfirmLogoutId(''); act('logout', { account: a.id }); }, 'dshc-btn--danger dshc-btn--sm'))
		              : button(t('logout'), function () {
		                  setConfirmLogoutId(a.id);
		                  stopConfirm();
		                  confirmLogoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutId(''); }, 4000);
		                }, SMALL))));
		    });
		    const stopConfirmAll = function () { if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current); };
		    return h(react.Fragment, null,
		      h('div', { className: 'dca-kpis' },
		        kpi('credits', totalRemain), kpi('accountCount', String(authAccounts.length)),
		        kpi('modelCount', String(num(d.ca && d.ca.modelCount))), kpi('requests', fmt(totalReq))),
		      st.error ? h('div', { className: 'dshc-notice dshc-notice--err', role: 'alert' }, h('span', null, t('error') + ' · ' + st.error)) : null,
		      h('div', { className: 'dca-row' },
		        button(busy === 'start' ? t('loggingIn') : t('oauthLogin'), function () { act('start', {}); }, 'dshc-btn--solid'),
		        h('button', { type: 'button', className: showPaste ? 'dshc-btn dshc-btn--on' : 'dshc-btn', 'aria-expanded': showPaste ? 'true' : 'false', disabled: busy !== '', onClick: function () { setShowPaste(function (v) { return !v; }); } }, t('pasteToggle')),
		        h('span', { className: 'dca-end' },
		          button(busy === 'queue' ? t('busy') : t('probeQueue'), probe, GHOST),
		          button(st.busy ? t('busy') : t('refresh'), function () { void load(true); }, GHOST, st.busy))),
		      showPaste ? h(react.Fragment, null,
		        h('div', { className: 'dca-row' },
		          h('input', { className: 'dshc-input', type: 'password', autoComplete: 'off', placeholder: t('pasteLabel'), 'aria-label': t('pasteLabel'), value: paste, onChange: function (e) { setPaste(e.target.value); } }),
		          button(busy === 'submit' ? t('busy') : t('paste'), function () { act('submit', { token: paste }); }, '', !paste.trim())),
		        h('div', { className: 'dshc-muted' }, t('pasteHint'))) : h('div', { className: 'dshc-muted' }, t('oauthHint')),
		      note ? h('div', { className: 'dshc-notice', role: 'status' }, h('span', null, note)) : null,
		      formatQueue(d.queue),
		      authAccounts.length === 0 ? h('div', { className: 'dshc-empty' }, t('noAccounts')) : h(react.Fragment, null,
		        h('div', { className: 'dca-group' }, t('accounts'),
		          h('span', { className: 'dca-end' }, confirmLogoutAll
		            ? h(react.Fragment, null,
		                button(t('cancel'), function () { stopConfirmAll(); setConfirmLogoutAll(false); }, GHOST),
		                button(t('logoutAllConfirm'), function () { stopConfirmAll(); setConfirmLogoutAll(false); act('logout', {}); }, 'dshc-btn--danger'))
		            : button(t('logoutAll'), function () {
		                setConfirmLogoutAll(true);
		                stopConfirmAll();
		                logoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutAll(false); }, 4000);
		              }, GHOST))),
		        h('div', { className: 'dshc-list' }, accountRows)));
		  }

		  function SettingsCard() {
		    react.useEffect(function () { ensureStyle(); void load(false); return function () { clearLater(); }; }, []);
		    return h('div', { className: 'dca-wrap' }, h(SettingsBody, {}));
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
			/* ① 语义令牌（积分池 / 渠道中心 / CodeArts 三面共享）。
			   颜色只有三种用途：强调色标出可操作和选中，琥珀与红只表达状态，
			   --cp-seq-* 是单一色相的顺序色阶，表达扣费先后。实心按钮跟随宿主的单色主按钮。 */
			'.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap{',
			'--cp-brand:#3566cf;',
			'--cp-brand-solid:var(--dsw-alias-brand-primary,#0f1115);',
			'--cp-brand-solid-hover:color-mix(in srgb,var(--cp-brand-solid) 84%,var(--cp-bg-1));',
			'--cp-brand-fg:var(--dsw-alias-label-primary-foreground,#ffffff);',
			'--cp-brand-soft:rgba(65,118,230,.10);',
			'--cp-brand-border:rgba(65,118,230,.34);',
			'--cp-ok:#15803d;',
			'--cp-ok-bar:var(--dsw-alias-state-success-primary,#22c55e);',
			'--cp-ok-soft:rgba(34,197,94,.12);',
			'--cp-ok-border:rgba(34,197,94,.34);',
			'--cp-warn:#a3530b;',
			'--cp-warn-bar:var(--dsw-alias-state-warn-primary,#f59e0b);',
			'--cp-warn-soft:rgba(245,158,11,.13);',
			'--cp-warn-border:rgba(245,158,11,.38);',
			'--cp-err:#c81e1e;',
			'--cp-err-bar:var(--dsw-alias-state-error-primary,#ec1313);',
			'--cp-err-soft:rgba(236,19,19,.08);',
			'--cp-err-border:rgba(236,19,19,.30);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#ffffff);',
			'--cp-bg-2:rgba(38,49,72,.04);',
			'--cp-bg-3:rgba(38,49,72,.08);',
			'--cp-raised:var(--dsw-alias-bg-layer-1,#ffffff);',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));',
			'--cp-border-1:var(--dsw-alias-border-l4,rgba(0,0,0,.16));',
			'--cp-border-2:var(--dsw-alias-border-l2,rgba(0,0,0,.10));',
			'--cp-text-1:var(--dsw-alias-label-primary,#0f1115);',
			'--cp-text-2:var(--dsw-alias-label-secondary,#61666b);',
			'--cp-text-3:#6a6f76;',
			'--cp-seq-1:#1d4a9e;--cp-seq-1-fg:#ffffff;',
			'--cp-seq-2:#3566cf;--cp-seq-2-fg:#ffffff;',
			'--cp-seq-3:#5f8ded;--cp-seq-3-fg:#0f1115;',
			'--cp-seq-4:#8fb0f5;--cp-seq-4-fg:#0f1115;',
			'--cp-seq-5:#a9b0bb;--cp-seq-5-fg:#0f1115;',
			'--cp-font:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);',
			'--cp-mono:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);',
			'}',
			':is(html[data-ds-dark-theme],body[data-ds-dark-theme],html[data-theme="dark"],body[data-theme="dark"]) :is(.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap){',
			'--cp-brand:#8fb4ff;',
			'--cp-brand-solid:var(--dsw-alias-brand-primary,#f9fafb);',
			'--cp-brand-solid-hover:color-mix(in srgb,var(--cp-brand-solid) 86%,var(--cp-bg-1));',
			'--cp-brand-fg:var(--dsw-alias-label-primary-foreground,#0f1115);',
			'--cp-brand-soft:rgba(122,170,255,.16);',
			'--cp-brand-border:rgba(122,170,255,.42);',
			'--cp-ok:#6fdc97;',
			'--cp-ok-bar:var(--dsw-alias-state-success-primary,#4ed17e);',
			'--cp-ok-soft:rgba(78,209,126,.15);',
			'--cp-ok-border:rgba(78,209,126,.36);',
			'--cp-warn:#f8bf62;',
			'--cp-warn-bar:var(--dsw-alias-state-warn-primary,#f7ad31);',
			'--cp-warn-soft:rgba(247,173,49,.15);',
			'--cp-warn-border:rgba(247,173,49,.38);',
			'--cp-err:#ff8d8d;',
			'--cp-err-bar:var(--dsw-alias-state-error-primary,#f25a5a);',
			'--cp-err-soft:rgba(242,90,90,.16);',
			'--cp-err-border:rgba(242,90,90,.40);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#232324);',
			'--cp-bg-2:rgba(255,255,255,.05);',
			'--cp-bg-3:rgba(255,255,255,.10);',
			'--cp-raised:var(--dsw-alias-bg-layer-3,#353638);',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));',
			'--cp-border-1:var(--dsw-alias-border-l4,rgba(255,255,255,.20));',
			'--cp-border-2:var(--dsw-alias-border-l2,rgba(255,255,255,.12));',
			'--cp-text-1:var(--dsw-alias-label-primary,#f9fafb);',
			'--cp-text-2:var(--dsw-alias-label-secondary,#cfd3d6);',
			'--cp-text-3:var(--dsw-alias-label-tertiary,#adb2b8);',
			'--cp-seq-1:#c3d8ff;--cp-seq-1-fg:#0f1115;',
			'--cp-seq-2:#8fb8ff;--cp-seq-2-fg:#0f1115;',
			'--cp-seq-3:#5f8ef2;--cp-seq-3-fg:#0f1115;',
			'--cp-seq-4:#4668b4;--cp-seq-4-fg:#ffffff;',
			'--cp-seq-5:#54575c;--cp-seq-5-fg:#ffffff;',
			'}',
			'.dshc-config,.dshc-surface,.dca-wrap,.dcp-pop,.dcp-side{',
			'--cp-gap-sm:4px;--cp-gap-md:8px;--cp-gap-section:16px;--cp-gutter:16px;',
			'--cp-radius-control:8px;--cp-radius-card:12px;--cp-radius-panel:16px;',
			'--cp-size-caption:11px;--cp-size-body:12px;--cp-size-title:14px;',
			'--cp-ease:var(--ds-ease-in-out,cubic-bezier(.4,0,.2,1));',
			'}',
			'html body .dshc-config :focus-visible,html body .dcp-pop :focus-visible,html body .dcp-side:focus-visible,html body .dshc-surface :focus-visible,html body .dca-wrap :focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--cp-brand));outline-offset:1px}',
			'.dcp-pop [aria-busy="true"]:disabled,.dshc-surface [aria-busy="true"]:disabled,.dca-wrap [aria-busy="true"]:disabled{cursor:progress}',
			/* 设置页三面（渠道中心 / CodeArts / WorkBuddy）共用的基础件，尺寸对齐宿主控件。 */
			'.dshc-config{display:flex;flex-direction:column;gap:16px;min-width:0}',
			'.dshc-surface,.dca-wrap{box-sizing:border-box;min-width:0;color:var(--cp-text-1);font-family:var(--cp-font);font-size:13px;line-height:20px}',
			'.dshc-seg{display:inline-flex;gap:2px;flex:none;align-self:flex-start;max-width:100%;box-sizing:border-box;padding:3px;border-radius:10px;background:var(--cp-bg-2);overflow-x:auto}',
			'.dshc-seg__btn{flex:none;min-height:26px;padding:3px 12px;border:0;border-radius:7px;background:transparent;color:var(--cp-text-2);font:inherit;font-size:13px;font-weight:500;line-height:20px;white-space:nowrap;cursor:pointer}',
			'.dshc-seg__btn:hover{color:var(--cp-text-1)}',
			'.dshc-seg__btn--on{background:var(--cp-raised);color:var(--cp-text-1);box-shadow:0 0 0 .5px var(--cp-border-1),0 1px 3px rgba(0,0,0,.06)}',
			'.dshc-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:28px;box-sizing:border-box;padding:4px 10px;border:1px solid var(--cp-border-1);border-radius:var(--cp-radius-control,8px);background:transparent;color:var(--cp-text-1);font:inherit;font-size:var(--cp-size-body,12px);line-height:18px;white-space:nowrap;text-decoration:none;cursor:pointer}',
			'.dshc-btn:hover:not(:disabled){background:var(--cp-hover)}',
			'.dshc-btn:disabled{opacity:.5;cursor:default}',
			'.dshc-btn--solid{border-color:transparent;background:var(--cp-brand-solid);color:var(--cp-brand-fg);font-weight:500}',
			'.dshc-btn--solid:hover:not(:disabled){background:var(--cp-brand-solid-hover)}',
			'.dshc-btn--ghost{border-color:transparent;color:var(--cp-text-2)}',
			'.dshc-btn--ghost:hover:not(:disabled){color:var(--cp-text-1)}',
			'.dshc-btn--on{border-color:transparent;background:var(--cp-bg-3)}',
			'.dshc-btn--sm{min-height:24px;padding:2px 8px}',
			'.dshc-btn--danger{border-color:var(--cp-err-border);color:var(--cp-err)}',
			'.dshc-btn--danger:hover:not(:disabled){background:var(--cp-err-soft)}',
			'.dshc-chev{width:5px;height:5px;margin:-3px 1px 0 3px;border:solid currentColor;border-width:0 1.4px 1.4px 0;transform:rotate(45deg);transition:transform .15s var(--cp-ease)}',
			'.dshc-chev--open{margin-top:3px;transform:rotate(225deg)}',
			'.dshc-list{border:1px solid var(--cp-border-2);border-radius:var(--cp-radius-card,12px)}',
			'.dshc-dot{flex:none;width:8px;height:8px;border-radius:50%;corner-shape:round;background:var(--cp-border-1)}',
			'.dshc-dot--ok{background:var(--cp-ok-bar)}',
			'.dshc-dot--warn{background:var(--cp-warn-bar)}',
			'.dshc-dot--err{background:var(--cp-err-bar)}',
			'.dshc-pill{flex:none;display:inline-flex;align-items:center;padding:0 6px;border-radius:999px;corner-shape:round;background:var(--cp-bg-3);color:var(--cp-text-2);font-size:var(--cp-size-caption,11px);line-height:18px;white-space:nowrap}',
			'.dshc-pill--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
			'.dshc-pill--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
			'.dshc-bar{flex:none;display:block;width:56px;height:4px;border-radius:2px;background:var(--cp-brand-soft);overflow:hidden}',
			'.dshc-bar__fill{display:block;height:100%;border-radius:2px;background:var(--cp-brand);transition:width .4s var(--cp-ease)}',
			'.dshc-bar__fill--low{background:var(--cp-warn-bar)}',
			'.dshc-input{box-sizing:border-box;min-width:0;min-height:32px;padding:5px 10px;border:1px solid var(--cp-border-1);border-radius:var(--cp-radius-control,8px);background:transparent;color:var(--cp-text-1);font:inherit;font-size:13px}',
			'.dshc-input::placeholder{color:var(--cp-text-3)}',
			'.dshc-input option{background:var(--cp-raised);color:var(--cp-text-1)}',
			'.dshc-input--area{line-height:18px;resize:vertical;font-size:var(--cp-size-body,12px)}',
			'.dshc-check input,.dca-wrap input[type="checkbox"],.dshc-surface input[type="checkbox"]{flex:none;width:14px;height:14px;margin:0;accent-color:var(--cp-brand-solid)}',
			'.dshc-muted{color:var(--cp-text-3);font-size:var(--cp-size-body,12px)}',
			'.dshc-note{color:var(--cp-text-2);font-size:var(--cp-size-body,12px);line-height:18px;overflow-wrap:anywhere;white-space:pre-wrap}',
			'.dshc-warn{color:var(--cp-warn)}',
			'.dshc-err{color:var(--cp-err)}',
			'.dshc-ellipsis{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
			'.dshc-empty{padding:28px 14px;border-radius:var(--cp-radius-card,12px);background:var(--cp-bg-2);color:var(--cp-text-2);text-align:center}',
			'.dshc-notice{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px 6px 12px;border-radius:var(--cp-radius-control,8px);background:var(--cp-bg-2);font-size:var(--cp-size-body,12px);overflow-wrap:anywhere}',
			'.dshc-notice--err{background:var(--cp-err-soft);color:var(--cp-err)}',
			/* ② 弹层外壳：宿主圆角、描边与投影。 */
			'html body .dshc-glass{border-radius:var(--cp-radius-panel,16px)!important;box-shadow:var(--dsw-shadow-lv2,0 12px 36px rgba(0,0,0,.20))!important}',
			/* ③ 交互过渡与数据条动画。 */
			'html body .dcp-btn,html body .dcp-iconbtn,html body .dcp-tab,html body .dcp-seg,html body .dcp-input,html body .dcp-more,html body .dcp-switch,html body .dshc-btn,html body .dshc-seg__btn,html body .dshc-input{transition:background-color .15s var(--cp-ease),color .15s var(--cp-ease),border-color .15s var(--cp-ease),box-shadow .15s var(--cp-ease)}',
			'html body .dcp-meter__fill,html body .dcp-plat__fill,html body .dcp-dist__seg{transition:width .4s var(--cp-ease)}',
			'html body .dcp-usage__trend-bar{transition:height .4s var(--cp-ease),opacity .15s var(--cp-ease)}',
			/* ④ 关键帧。入场只位移不淡入：后台页动画被节流时面板仍然可见。 */
			'@keyframes dshc-rise{from{transform:translateY(6px)}to{transform:none}}',
			'@keyframes dcp-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
			'@keyframes dcp-sheen{0%,100%{opacity:1}50%{opacity:.55}}',
			'html:not([data-dsh-glass]) body .dshc-glass{animation:dshc-rise .18s var(--ds-ease-out,ease-out)}',
			'html body .dcp-spin{animation:dcp-spin .9s linear infinite}',
			'html body .dcp-skeleton__line{animation:dcp-sheen 1.4s ease-in-out infinite}',
			/* ⑤ codex 玻璃联动：弹层接同一套材质拿到真毛玻璃并兼顾复杂壁纸可读性。 */
			'html[data-dsh-glass] body .dshc-glass{background:color-mix(in srgb,var(--dsh-glass-card-raised,var(--cp-bg-1)) 92%,var(--cp-bg-1))!important;border-color:var(--dsh-glass-rim,var(--cp-border-1))!important;box-shadow:var(--dsh-glass-drop,var(--dsw-shadow-lv2,0 10px 32px rgba(0,0,0,.2))),var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.1))!important;-webkit-backdrop-filter:blur(var(--dsh-glass-blur,14px));backdrop-filter:blur(var(--dsh-glass-blur,14px))}',
			'html[data-dsh-glass] body .dcp-card,html[data-dsh-glass] body .dshc-list{border-color:var(--dsh-glass-rim-soft,var(--cp-border-2))}',
			/* ⑥ 尊重系统「减弱动效」。 */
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

		return module.exports;
	},
});
