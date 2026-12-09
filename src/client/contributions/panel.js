		// ══ dsh-connect 面板 的客户端半侧（原样搬入，独立作用域）══
		const panelClient = (() => {
			var module = { exports: {} };
			var exports = module.exports;
			Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		
		
		

		const react = require("react");
		/** `createPortal` 在 react-dom 上，不在 react 上 —— 写成 react.createPortal 是 undefined。 */
		const reactDom = require("react-dom");

		//#region 常量

		/** 与宿主侧 index.js 的字面量必须逐字一致。 */
		const STATUS_PATH = "/plugins/dsh-connect/status";
		const CHECKIN_PATH = "/plugins/dsh-connect/checkin";
		const SETTINGS_PATH = "/plugins/dsh-connect/settings";
		const MODELS_PATH = "/plugins/dsh-connect/models";
		/**
		 * Trae 两个槽位的控制面根路径。
		 *
		 * `/login` 与 `/keepalive` 都是「状态路由把结尾换成动作名」派生的
		 * （见 providers/trae/index.js 的 registerTraeStatusRoutes），所以这里也按
		 * 同样的规则拼 —— 多实例的序号只出现在中间那一段。
		 */
		const TRAE_BASE_PATH = "/plugins/dsh-trae-connect";
		const AUTH_PATH = "/plugins/dsh-connect/auth";
		/**
		 * 渠道管理动作（禁用 / 启用 / 删除）**共用 `/auth` 端点** ——
		 * 独立路由在 DSH 里注册不生效（详见宿主 panel.js 里那段说明）。
		 */
		const CHANNELS_PATH = AUTH_PATH;
		/** 渠道管理动作的协议字段名（不能用 `action`，见下）。 */
		const CHANNELS_OP_FIELD = "op";

		/** 弹窗打开时的刷新间隔。面板关着时**不轮询** —— 一次扇出会打 5 个上游额度接口。 */
		const OPEN_REFRESH_MS = 120000;
		/** 焦点/可见性抖动的保护间隔。 */
		const MIN_GAP_MS = 15000;

		/**
		 * 时间格式化：ChannelRow 的额度到期行要用。
		 *
		 * **必须在这里各写一份。** 原来这两个函数只存在于 workbench 那份独立 IIFE 里，
		 * 跨 IIFE 拿不到 —— 面板这半边调用 `formatCycleReset(...)` 时抛的就是
		 * `ReferenceError: formatCycleReset is not defined`。后果不是「这一行不显示」，
		 * 而是整个贡献被 ContributionBoundary 吞成 null：设置页的「渠道中心」tab
		 * 一点开就是一片空白，侧栏弹层也一起没。
		 *
		 * 为什么不提到模块顶层共享：本文件是四份 IIFE 拼起来的，同名标识符靠作用域
		 * 隔离（见文件头那段说明），提到顶层会引出重名与加载顺序问题；一个十行的
		 * 纯函数各存一份成本更低，也不会和那几份各自演化冲突。
		 */
		function formatTime(ms) {
			return new Intl.DateTimeFormat(void 0, {
				dateStyle: "medium",
				timeStyle: "short",
			}).format(new Date(ms));
		}
		function formatCycleReset(time) {
			const parsed = Date.parse(time);
			if (!Number.isNaN(parsed)) return formatTime(parsed);
			return time;
		}

		const CHECKIN_STATES = {
			busy: { key: "checkinBusy", tone: "muted" },
			claimable: { key: "checkinClaim", tone: "action" },
			claimed: { key: "checkinClaimed", tone: "ok" },
			done: { key: "checkinDone", tone: "ok" },
			manual: { key: "checkinManual", tone: "warn" },
			/**
			 * 渠道**明确**不支持签到（企业版账号、活动未开放）—— 与 `unavailable`
			 * （现在问不到，重试可能就好）分开：这一态不给动作入口，只给一个灰色说明。
			 */
			unsupported: { key: "checkinUnsupported", tone: "muted" },
			unavailable: { key: "checkinUnavailable", tone: "muted" },
			"signed-out": { key: "checkinNone", tone: "muted" },
			unknown: { key: "checkinUnknown", tone: "muted" },
			failed: { key: "checkinRetry", tone: "error" },
		};

		//#endregion

		//#region 样式

		/**
		 * 侧栏条目的样式表。
		 *
		 * 侧栏里已有的条目（用量统计 / 上下文洞察 / 设置）都是「图标 + 文字」的整行
		 * 无边框行，hover 只换一层底色 —— 这里照抄宿主菜单项的语言：`gap: 8px`、
		 * `padding: 7px 10px`、`border-radius: 8px`、hover 用 `-interactive-bg-hover`；
		 * 「可签 N」用宿主 tag 的 warning 配色（12% 底色 + warn 前景）。
		 *
		 * 内联样式写不了 `:hover` / `:focus-visible`，所以这一块走 <style>，
		 * 布局之外的东西仍按本文件惯例内联。
		 */
		const HUB_CSS = [
			".dshc-side{display:flex;align-items:center;gap:8px;box-sizing:border-box;width:100%;padding:7px 10px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:18px;text-align:left;cursor:pointer;transition:background .12s ease,color .12s ease}",
			".dshc-side:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
			".dshc-side:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}",
			".dshc-side__ico{display:inline-flex;flex:none;align-items:center;justify-content:center;width:16px;height:16px;color:inherit}",
			".dshc-side__ico svg{width:16px;height:16px}",
			".dshc-side__label{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}",
			".dshc-side__tag{flex:none;padding:1px 8px;border-radius:999px;font-size:11px;line-height:17px;font-weight:500;font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent)}",
			".dshc-side__count{flex:none;font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}",
			".dshc-side--rail{position:relative;justify-content:center;padding:7px 0}",
			".dshc-side--rail .dshc-side__label,.dshc-side--rail .dshc-side__tag,.dshc-side--rail .dshc-side__count{display:none}",
			".dshc-side__badge{position:absolute;top:4px;right:calc(50% - 10px);width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}",
			".dshc-seg{display:inline-flex;gap:3px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.10));border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.14))}",
			".dshc-seg__btn{border:1px solid transparent;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;padding:3px 10px;cursor:pointer;transition:background .15s ease,color .15s ease,box-shadow .15s ease}",
			".dshc-seg__btn:hover{color:var(--dsw-alias-label-primary)}",
			".dshc-seg__btn:focus-visible{outline:2px solid var(--dsw-alias-state-brand-primary,#4c7cf3);outline-offset:1px}",
			".dshc-seg__btn--on{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.16));box-shadow:0 1px 2px rgba(0,0,0,.08);color:var(--dsw-alias-state-brand-primary,#4c7cf3);font-weight:600}",
			".dshc-surface button:focus-visible,.dshc-surface input:focus-visible,.dshc-surface textarea:focus-visible{outline:2px solid var(--dsw-alias-state-brand-primary,#4c7cf3);outline-offset:1px}",
		].join("");

		/**
		 * 注入侧栏样式：`<style>` 放 head，不参与条目 diff。
		 * 判据是 DOM 里有没有该节点，不用模块标记——节点被清掉时标记仍是 true，
		 * 样式就再也补不回来（图标随之铺开、间距消失）。
		 */
		function ensureHubStyle() {
			try { ensurePolishStyle(); } catch (error) {}
			if (typeof document === "undefined" || document.head === undefined) return;
			if (document.head.querySelector('style[data-dsh-connect="sidebar-entry"]') !== null) return;
			const node = document.createElement("style");
			node.setAttribute("data-dsh-connect", "sidebar-entry");
			node.textContent = HUB_CSS;
			document.head.appendChild(node);
		}

		/**
		 * 侧栏图标：中心节点 + 三个卫星 —— 一个"渠道汇聚"的记号，跟随文字色。
		 * `width`/`height` 写在 SVG 上：只给 viewBox 的话，样式一旦没生效就会铺开。
		 */
		const HUB_ICON = react.createElement(
			"svg",
			{
				width: "16",
				height: "16",
				viewBox: "0 0 16 16",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.3,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
			},
			react.createElement("circle", { cx: "8", cy: "8", r: "2.1" }),
			react.createElement("circle", { cx: "8", cy: "2.9", r: "1.5" }),
			react.createElement("circle", { cx: "3.6", cy: "12.1", r: "1.5" }),
			react.createElement("circle", { cx: "12.4", cy: "12.1", r: "1.5" }),
			react.createElement("path", { d: "M8 4.4v1.5M6.4 9.6 4.6 10.9M9.6 9.6l1.8 1.3" }),
		);

		const S = {
			scrim: { position: "fixed", inset: 0, zIndex: 9998, background: "transparent" },
			/**
			 * 弹窗骨架：竖向三段 —— **头部固定 / 内容滚动 / 底部固定**。
			 *
			 * 这是这次布局调整的要点：改之前所有东西（标题、摘要、五行渠道、一键签到、
			 * 认证区、偏好区）堆在一个滚动体里，渠道一多就得滚到底才能按"一键签到"，
			 * 而那个按钮看起来又不属于底部。现在它钉在底部，内容区自己滚。
			 *
			 * `overflow: hidden` 是为了让内部滚动条被圆角裁掉；`maxHeight` 用 vh + px 双上限，
			 * 小窗口时仍留出页面边距。
			 */
			popover: {
				position: "fixed",
				zIndex: 9999,
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				width: "min(560px, calc(100vw - 32px))",
				maxHeight: "min(68vh, 640px)",
				overflow: "hidden",
				borderRadius: "12px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "var(--dsw-alias-bg-layer-1)",
				boxShadow: "var(--dsw-shadow-lv2, 0 8px 28px rgba(0,0,0,.18))",
				color: "var(--dsw-alias-label-primary)",
				fontSize: "13px",
			},
			/** 头部：标题在左，操作按钮在右。 */
			panelHead: { display: "flex", alignItems: "center", gap: "6px", flex: "none", padding: "12px 14px 10px" },
			/** 摘要行：贴在头部下方、**不参与滚动**，滚多远都能看见总数。 */
			panelMeta: {
				flex: "none",
				padding: "0 14px 10px",
				color: "var(--dsw-alias-label-tertiary)",
				fontSize: "12px",
				lineHeight: "18px",
				fontVariantNumeric: "tabular-nums",
			},
			/** 内容区：唯一可滚动的部分。 */
			panelBody: { flex: "1 1 auto", minHeight: "0", overflowY: "auto", overflowX: "hidden", padding: "0 14px 6px" },
			card: {
				boxSizing: "border-box",
				padding: "12px",
				borderRadius: "10px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "var(--dsw-alias-bg-module-platform)",
				color: "var(--dsw-alias-label-primary)",
				fontSize: "13px",
			},
			/**
			 * 卡片嵌入设置页（layout:"card"）时的**滚动上限**（2026-10-08 加）。
			 *
			 * 设置页外层不归本插件管，内容一高就溢出到可视区外 —— 用户实测：4 个
			 * WorkBuddy 账号时认证区直接画到方框下面，点不到。给卡片本体一个高度
			 * 上限让它**内部滚动**。上限用固定 px 而非 vh：vh 在设置页里量的是整屏，
			 * 会显得过高。弹窗布局不需要（panelBody 自己会滚）。
			 *
			 * 只能放在使用点：`layout` 是 HubPanel 的 prop，S 是外层常量，够不着。
			 */
			cardScroll: { maxHeight: "min(72vh, 720px)", overflowY: "auto" },
			/** 一条渠道。行间靠 borderTop 分隔，第一行由 rowFirst 去掉顶线。 */
			row: { display: "flex", flexDirection: "column", gap: "6px", padding: "10px 0", borderTop: "1px solid var(--dsw-alias-border-l2)" },
			rowFirst: { borderTop: "none", paddingTop: "2px" },
			rowHead: { display: "flex", alignItems: "center", gap: "8px", minHeight: "24px" },
			/** 第二行：额度 / 重置时间 / 模型数。允许换行，窄窗口不挤成一条。 */
			rowSub: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
			name: { fontWeight: 600, color: "var(--dsw-alias-label-primary)" },
			account: { color: "var(--dsw-alias-label-tertiary)", fontVariantNumeric: "tabular-nums" },
			spacer: { marginLeft: "auto" },
			quota: { color: "var(--dsw-alias-label-secondary)", fontVariantNumeric: "tabular-nums" },
			muted: { color: "var(--dsw-alias-label-tertiary)", fontSize: "12px" },
			/**
			 * 说明块：整块浅底 + 内边距。用于"这一页是干什么的"（认证页顶部）——
			 * 一行灰字压不住导语的分量，看起来会像注释而不是说明。
			 */
			hint: {
				padding: "8px 10px",
				borderRadius: "8px",
				background: "var(--dsw-alias-bg-module-platform, rgba(127,127,127,.08))",
				color: "var(--dsw-alias-label-tertiary)",
				fontSize: "12px",
				lineHeight: "18px",
			},
			/** 单行省略：落点路径很长，别把行撑破。 */
			ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			chip: {
				font: "inherit",
				fontSize: "12px",
				lineHeight: "20px",
				height: "22px",
				padding: "0 8px",
				borderRadius: "6px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "transparent",
				color: "var(--dsw-alias-label-secondary)",
				cursor: "pointer",
				/**
				 * chip 是 flex 行里的小按钮：行空间不足时 flex 默认允许收缩，
				 * 宽度小于文字宽度后 22px 高的按钮逐字换行 → 文字"变竖"。
				 * nowrap 禁换行、flex:none 禁收缩，两头堵死（改名行展开时最明显）。
				 */
				whiteSpace: "nowrap",
				flex: "none",
			},
			modelList: {
				display: "flex",
				flexDirection: "column",
				gap: "2px",
				maxHeight: "180px",
				overflowY: "auto",
				marginTop: "2px",
				paddingLeft: "10px",
				borderLeft: "2px solid var(--dsw-alias-border-l2)",
			},
			modelItem: { display: "flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "12px", lineHeight: "20px" },
			modelName: { color: "var(--dsw-alias-label-secondary)" },
			modelId: { color: "var(--dsw-alias-label-tertiary)", fontVariantNumeric: "tabular-nums" },
			textarea: {
				flex: "1 1 auto",
				minWidth: "0",
				font: "inherit",
				fontSize: "12px",
				lineHeight: "16px",
				padding: "5px 8px",
				borderRadius: "6px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "transparent",
				color: "var(--dsw-alias-label-primary)",
				resize: "vertical",
			},
			bar: { height: "4px", borderRadius: "2px", background: "var(--dsw-alias-border-l2)", overflow: "hidden" },
			barFill: { height: "100%", background: "var(--dsw-alias-brand-primary)" },
			/** 行内次要按钮（签到 / 认证）。统一 26px 高，与 chip 形成两级尺寸。 */
			linkBtn: {
				font: "inherit",
				fontSize: "12px",
				lineHeight: "20px",
				minHeight: "26px",
				padding: "2px 12px",
				borderRadius: "6px",
				border: "1px solid var(--dsw-alias-border-l2)",
				background: "transparent",
				color: "var(--dsw-alias-state-business-primary)",
				cursor: "pointer",
			},
			/** 主按钮：底部的"一键签到"。整行撑满，是这张弹窗唯一的强调动作。 */
			primaryBtn: {
				font: "inherit",
				fontSize: "13px",
				fontWeight: 600,
				lineHeight: "20px",
				minHeight: "32px",
				padding: "5px 14px",
				borderRadius: "8px",
				border: "none",
				background: "var(--dsw-alias-button-primary-fill)",
				color: "var(--dsw-alias-label-primary-foreground)",
				cursor: "pointer",
			},
			disabledBtn: { opacity: 0.55, cursor: "default" },
			/** 底部动作条：钉在弹窗底部，不随内容滚动。 */
			footer: {
				display: "flex",
				alignItems: "center",
				gap: "8px",
				flexWrap: "wrap",
				flex: "none",
				padding: "10px 14px 12px",
				borderTop: "1px solid var(--dsw-alias-border-l2)",
			},
			title: { fontWeight: 600, fontSize: "14px", lineHeight: "20px", marginRight: "auto" },
		};

		const TONE = {
			ok: "var(--dsw-alias-state-success-primary)",
			warn: "var(--dsw-alias-state-warning-primary)",
			error: "var(--dsw-alias-state-error-primary)",
			action: "var(--dsw-alias-state-business-primary)",
			muted: "var(--dsw-alias-label-tertiary)",
		};

		const DOT = { signed: "#2ea043", warn: "#d29922", off: "#8b949e" };

		//#endregion

		//#region 工具

		/**
		 * 文案函数兜底：locale 未绑定时 `ctx.locale.bind()` 拿到的可能不是函数，
		 * 取不到就回落到 key。绝不让"翻不出文案"升级成"渲染期抛错"。
		 */
		function safeT(t) {
			return (key, vars) => {
				try {
					const value = typeof t === "function" ? t(key, vars) : undefined;
					return typeof value === "string" && value !== "" ? value : key;
				} catch {
					return key;
				}
			};
		}

		/** 后端契约的最小校验；形状不对就当没读到，绝不把半成品放进 state。 */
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

		/** 把一条签到结果并回它所在的行（只改 checkin，不动额度）。 */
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

		/**
		 * 状态拉取。
		 *
		 * `live` 为 true（弹窗打开）时定时刷新；关着时只在挂载/焦点/可见性变化时拉一次 ——
		 * 一次状态请求会在宿主侧扇出 5 个渠道，其中 4 个要打上游额度接口，不能当装饰随便轮询。
		 *
		 * ⚠️ `live` **只管刷新节奏**，不再决定要不要自动签到：所有调用点一律带 `auto=1`，
		 * 是否真的领取由宿主的 `autoCheckin` 偏好门控。原因见下面 `load()` 里那段注释。
		 */
		function useHubStatus(live) {
			const [status, setStatus] = react.useState(undefined);
			const [loadedAt, setLoadedAt] = react.useState(0);
			const [loadError, setLoadError] = react.useState("");
			const loadRef = react.useRef(undefined);

			react.useEffect(() => {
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
						/**
						 * **一律带 `auto=1`**，由宿主按 `autoCheckin` 偏好决定要不要顺带领取
						 * （见 panel.js 的 `HUB_STATUS_ROUTE`）——客户端这边不分叉。
						 *
						 * ## 为什么这里不能分叉（2026-09-27 用户报障）
						 *
						 * 曾经：只有弹窗那份（`live === true`）带 auto，角标那份不带，
						 * 于是**角标恒显示「可签 2」，而同一时刻弹窗里显示「已签」** ——
						 * 侧栏和面板互相矛盾，用户看到的就是"角标显示不准"。
						 *
						 * 根因是 **workbuddy 的「今天签没签」没有任何只读来源**：
						 * 它的签到看板（`POST /v2/billing/meter/checkin-status`）在活动未开放时
						 * 整份都是默认值，实测**当天已签到也依然如此** ——
						 * 上游返回 `{active:false, today_checked_in:false, streak_days:0,
						 * week_progress:[false×7], total_credits:0, theme_name:"", season:0}`，
						 * 而同一账号 `daily-checkin`（幂等 POST）明确回
						 * `10001 / "今天已签到，请明天再来"`。
						 * ⇒ 只读路径**在原理上**判不出来，只能猜；猜出来的 `claimable`
						 * 不是"可签"，是"不知道"。既然唯一可靠来源是 POST，那条路就
						 * 必须能发 POST，而不能只在弹窗里发。
						 *
						 * 两条路同源之后两种偏好下都自洽：
						 * - `autoCheckin` 开着（默认）：都自动签、都拿真实状态 ⇒ 角标 = 面板；
						 * - 关掉：都不签、都显示提示性的「可签」⇒ 也一致。
						 *
						 * `live` 只再控制**轮询节奏**（面板开着才定时刷新），不再影响是否自动签到。
						 */
						const response = await fetch(`${STATUS_PATH}?auto=1`, {
							credentials: "same-origin",
							headers: { accept: "application/json" },
							signal: controller.signal,
						});
						if (!response.ok) {
							if (alive && !controller.signal.aborted) setLoadError(`HTTP ${response.status}`);
							return;
						}
						const value = await response.json().catch(() => undefined);
						if (alive && !controller.signal.aborted && isStatusDocument(value)) {
							setStatus(value);
							setLoadedAt(Date.now());
							setLoadError("");
						}
					} catch (error) {
						if (alive && !controller.signal.aborted) setLoadError(String((error && error.message) || error || "load failed"));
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
					controller.abort();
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

			return { status, setStatus, loadedAt, loadError, reload: () => load(true) };
		}

		//#endregion

		//#region 组件

		/** 小按钮的"激活"态：brand 色文字 + 同色边框。 */
		const ON = { color: "var(--dsw-alias-brand-primary, currentColor)", borderColor: "var(--dsw-alias-brand-primary, currentColor)" };

		/**
		 * 认证行「更新模型」：重抓该渠道最新目录。
		 * Trae 由服务端先跑导出脚本；新模型不在禁用黑名单里，返回即自动可见。
		 * 结果用**向左浮出的气泡**呈现（绝对定位、不占行宽），否则窄行里这串字会把
		 * 旁边的按钮挤出框。
		 */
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
					const response = await fetch(AUTH_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { "content-type": "application/json", accept: "application/json" },
						body: JSON.stringify({ op: "refresh", channel: row.id }),
					});
					const body = await response.json().catch(() => undefined);
					if (response.ok !== true || body?.ok === false) {
						showNote({ tone: "error", text: body?.error ?? t("refreshFailed") });
					} else {
						const added = Array.isArray(body?.added) ? body.added : [];
						// 档位变化：changed 含"从无到有"，gained/lost 是它的子集提示。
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
						style: { ...S.chip, ...(busy ? S.disabledBtn : {}) },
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
								style: {
									position: "absolute",
									right: "calc(100% + 8px)",
									top: "50%",
									transform: "translateY(-50%)",
									zIndex: 50,
									// 固定宽度而不是 maxWidth：气泡贴在按钮左侧时可用空间被
									// 压窄，只给 maxWidth 会塌成一个字一列。220px 足够放下
									// 「已是最新（24 个模型）」，长模型名清单再在内部换行。
									width: "220px",
									boxSizing: "border-box",
									padding: "4px 8px",
									borderRadius: "6px",
									whiteSpace: "normal",
									overflowWrap: "anywhere",
									fontSize: "12px",
									lineHeight: "16px",
									textAlign: "left",
									color: note.tone === "error" ? TONE.error : note.tone === "ok" ? TONE.ok : TONE.muted,
									background: "var(--dsw-alias-surface-raised, #fff)",
									border: "1px solid var(--dsw-alias-border-subtle, rgba(0,0,0,0.08))",
									boxShadow: "0 2px 8px rgba(0,0,0,0.12)",
								},
							},
							note.text,
						),
			);
		}

		/** 单条渠道行。 */
		function ChannelRow(props) {
			const { row, t, busy, onCheckin, onToggleModel, onToggleAll, onToggleMaximumContext, onTraeLogin, onTraeKeepalive, onDoubaoLogin, busyAll, first } = props;
			const checkin = row.checkin === undefined ? { state: "unknown" } : row.checkin;
			const meta = CHECKIN_STATES[checkin.state] ?? CHECKIN_STATES.unknown;
			const credits = row.credits;

			/** 模型清单及其禁用状态（勾选 = 在模型选择器里显示）。 */
			const models = Array.isArray(row.models) ? row.models : [];
			const disabledCount = models.filter((model) => model.disabled === true).length;
			const [showModels, setShowModels] = react.useState(false);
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

			/**
			 * Trae 槽位的「续期 / 登录」两个动作，以及最近一次的结果。
			 *
			 * 为什么只给 Trae：其余渠道都能自己续（workbuddy 有 sweep、qoder 有 PAT
			 * 交换、codearts 走 OAuth 面板）。Trae 的 refresh token 是**一次性**的，
			 * 而且桌面端几乎从不主动续期 —— 链一旦被插件烧掉，只能重新走浏览器授权码
			 * 登录。这两个按钮就是它唯一的救命入口，所以放在行头而不是藏进设置页。
			 */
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
									style: { ...S.linkBtn, ...(traeDisabled ? S.disabledBtn : {}) },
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
									style: { ...S.linkBtn, ...(traeDisabled ? S.disabledBtn : {}) },
									disabled: traeDisabled,
									title: t("traeLoginHint"),
									onClick: () => void runTrae("login", onTraeLogin),
								},
								traeBusy === "login" ? t("traeLoginBusy") : t("traeLoginAction"),
							),
						];
			// 豆包工作（ux-doubao，2026-12）：行头一个按钮，已登录时「打开豆包窗口」、
			// 未登录时「打开登录窗口」。与 trae 的两个按钮同构，但只有一个动作。
			const doubaoActions =
				row.kind !== "doubao" || typeof onDoubaoLogin !== "function"
					? []
					: [
						react.createElement(
							"button",
							{
								key: "doubao-login",
								type: "button",
								style: { ...S.linkBtn, ...(busy === true ? S.disabledBtn : {}) },
								disabled: busy === true,
								title: t("doubaoLoginHint"),
								onClick: () => void runTrae("doubao-login", () => onDoubaoLogin(row)),
							},
							row.state === "signed-in" ? t("doubaoOpenWindow") : t("doubaoLoginAction"),
						),
					];
			const right =
				meta.tone === "action" || meta.tone === "error" ? (
					react.createElement(
						"button",
						{
							key: "act",
							type: "button",
							style: { ...S.linkBtn, ...(busy === true ? S.disabledBtn : {}) },
							disabled: busy === true,
							title: t(meta.key),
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
							style: { ...S.linkBtn, textDecoration: "none", color: TONE[meta.tone] },
							title: checkin.note === undefined ? t(meta.key) : checkin.note,
						},
						t(meta.key),
					)
				) : (
					react.createElement(
						"span",
						{
							key: "act",
							/**
							 * 不支持做成**虚边标签**而不是一行灰字：它和"已签/未知"不是一类东西
							 * —— 那两个是状态，这个是"这个渠道压根没有这个动作"，需要一眼看出
							 * 是"有意如此"而不是"没渲染出来"。虚线边框是"不可操作"的通用暗示。
							 */
							style:
								checkin.state === "unsupported"
									? { ...S.chip, cursor: "default", color: TONE[meta.tone], borderStyle: "dashed" }
									: { color: TONE[meta.tone], fontSize: "12px" },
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
							react.createElement("span", { key: "q", style: S.quota }, quotaText),
							credits !== undefined && (typeof credits.creditExpiry === "string" || typeof credits.resetAt === "string")
								? react.createElement("span", { key: "r", style: S.muted, title: credits.creditExpiryEstimated === true ? ([credits.creditExpiryPolicy].concat(Array.isArray(credits.creditExpiryUrls) ? credits.creditExpiryUrls : []).filter(Boolean).join(String.fromCharCode(10))) : "" }, typeof credits.creditExpiry === "string" ? (credits.creditExpiryEstimated === true ? t("creditExpiryEstimated", { time: formatCycleReset(credits.creditExpiry) }) : t("creditExpiry", { time: formatCycleReset(credits.creditExpiry) })) : t("resetAt", { time: formatCycleReset(credits.resetAt) }))
								: null,
							// 个人版的额度是几十个"裂变包"加起来的，点明包数免得这个数字显得来历不明。
							credits !== undefined && typeof credits.packages === "number"
								? react.createElement(
										"span",
										{ key: "pk", style: S.muted },
										t("creditsPackages", { count: String(credits.packages) }),
									)
								: null,
							models.length > 0
								? react.createElement(
										"button",
										{
											key: "m",
											type: "button",
											/**
											 * 有模型被隐藏时换成警示色。
											 *
											 * "模型选择器里没有模型"最常见的成因就是这里的隐藏名单被写满了，
											 * 而它原来和普通 chip 长得一模一样，很容易被当成装饰忽略掉。
											 */
											style: disabledCount === 0 ? S.chip : { ...S.chip, color: TONE.warn, borderColor: TONE.warn },
											title: t("modelsHint"),
											onClick: () => setShowModels((value) => !value),
										},
										t("modelsSelected", { selected: String(models.length - disabledCount), count: String(models.length) }),
									)
								: row.modelCount !== undefined
									? react.createElement("span", { key: "m", style: S.muted }, t("models", { count: String(row.modelCount) }))
									: null,
							/**
							 * 「最大上下文窗口」开关 —— 紧挨模型数，因为它管的就是这批模型的窗口。
							 *
							 * 后端只对国际版槽位下发 `maximumContextWindow`（见 panel.js 的
							 * normalizeChannel），所以字段在不在就是"该不该显示"的答案。
							 *
							 * ⚠️ 它是**全局**偏好（settings 里只有一个键）：在这里点，所有国际版
							 * 槽位一起变。tooltip 里写明了，免得以为是单槽位设置。
							 */
							row.maximumContextWindow === undefined
								? null
								: react.createElement(
										"button",
										{
											key: "ctx",
											type: "button",
											style: row.maximumContextWindow === true ? { ...S.chip, ...ON } : S.chip,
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
								{ key: "e", style: S.muted },
								row.state === "signed-out"
									? `${t("signedOut")} · ${row.credentialHint ?? ""}`
									: row.error ?? t("unavailable"),
							),
						];

			return react.createElement(
				"div",
				{ style: first === true ? { ...S.row, ...S.rowFirst } : S.row },
				react.createElement(
					"div",
					{ style: S.rowHead },
					react.createElement("span", {
						style: {
							width: "8px",
							height: "8px",
							borderRadius: "50%",
							// 被禁用的渠道连状态点都该是灰的 —— 它已经不参与任何动作了
							background: row.disabled === true ? DOT.off : stateDot(row),
							flex: "none",
						},
					}),
					react.createElement("span", { style: S.name }, row.displayName),
					/**
					 * Trae 的产品标签（现役是 `Trae CN（IDE）`；`TRAE SOLO CN（已并入 Trae CN IDE）`
					 * 只出现在还拿着并入前那份旧快照的机器上）。
					 *
					 * 为什么单列一个小 chip 而不是拼进 displayName：displayName 是用户在
					 * 认证页「改名」写的，插件覆盖它等于吃掉用户的命名。两条产品线共用同一份
					 * 凭据文件（最后一次导出者赢），界面上没有这一格就看不出当前接的是哪个
					 * 产品 —— 而「模型比预期少」「倍率空白」多半就是导出时选错了产品。
					 */
					row.productLabel != null && row.productLabel !== ""
						? react.createElement(
								"span",
								{
									key: "p",
									style: { ...S.chip, flex: "none" },
									title: t("productHint", { product: row.productLabel }),
								},
								row.productLabel,
							)
						: null,
					row.disabled === true
						? react.createElement(
								"span",
								{
									style: { ...S.chip, cursor: "default", color: TONE.muted, borderStyle: "dashed" },
									title: t("channelDisabled"),
								},
								t("channelDisabled"),
							)
						: null,
					row.account === undefined ? null : react.createElement("span", { style: S.account }, row.account),
					react.createElement("span", { style: S.spacer }),
					...traeActions,
					...doubaoActions,
					right,
				),
				react.createElement("div", { style: S.rowSub }, ...sub),
				traeNote === undefined ? null : react.createElement("div", { style: S.muted }, traeNote),
				credits !== undefined && typeof credits.progress === "number"
					? react.createElement(
							"div",
							{ style: S.bar },
							react.createElement("div", {
								className: "dshc-polish-bar", style: { ...S.barFill, width: `${Math.max(0, Math.min(1, credits.progress)) * 100}%` },
							}),
						)
					: null,
				// —— 模型配置：勾选 = 在模型选择器里显示；取消勾选即"禁用" ——
				showModels && models.length > 0
					? react.createElement(
							"div",
							{ style: S.modelList },
							react.createElement(
							"div",
							{ key: "cap", style: { ...S.modelItem, justifyContent: "space-between", cursor: "default" } },
							react.createElement("span", { style: S.muted }, t("modelsCaption")),
							react.createElement(
								"span",
								{ style: { display: "inline-flex", gap: "6px", flex: "none" } },
								react.createElement(
									"button",
									{ type: "button", style: { ...S.chip, ...(busyAll === true ? S.disabledBtn : {}) }, disabled: busyAll === true, onClick: () => onToggleAll(row, false) },
									t("modelsAllOn"),
								),
								react.createElement(
									"button",
									{
										type: "button",
										style: { ...S.chip, ...(busyAll === true ? S.disabledBtn : {}) },
										disabled: busyAll === true,
										title: t("modelsAllOffHint"),
										onClick: () => onToggleAll(row, true),
									},
									t("modelsAllOff"),
								),
							),
						),
							...models.map((model) =>
								react.createElement(
									"label",
									{ key: model.id, style: S.modelItem, title: model.id },
									react.createElement("input", {
										type: "checkbox",
										checked: model.disabled !== true,
										disabled: busyModel !== undefined,
										onChange: () => void toggleModel(model),
									}),
									react.createElement("span", { style: S.modelName }, model.name),
									/**
									 * 倍率（消耗乘数）。
									 *
									 * 宿主早就把它放进 `models[].rate` 了（workbuddy 形如 `x0.79`、
									 * qoder 形如 `0.5×`），但客户端一直没渲染 —— 所以面板里从来
									 * 看不到倍率，容易让人以为"没取到"。这里补上；没这个字段的
									 * 渠道（如 trae，上游本地缓存里就没有）就不显示，不占位。
									 */
									typeof model.rate === "string" && model.rate !== ""
										? react.createElement("span", { style: { ...S.muted, flex: "none" } }, model.rate)
										: null,
									react.createElement("span", { style: S.modelId }, model.id),
								),
							),
						)
					: null,
			);
		}

		/** 偏好区（弹窗底部 / 卡片底部共用）。 */
		function Preferences(props) {
			const { prefs, t, onPatch, busy } = props;
			const box = (key, labelKey) =>
				react.createElement(
					"label",
					{ key, style: { display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
					react.createElement("input", {
						type: "checkbox",
						checked: prefs[key] === true,
						disabled: busy === true,
						onChange: (event) => onPatch({ [key]: event.target.checked }),
					}),
					react.createElement("span", null, t(labelKey)),
				);
			return react.createElement(
				"div",
				{ style: { display: "flex", gap: "16px", flexWrap: "wrap", paddingTop: "8px" } },
				box("autoCheckin", "prefAutoCheckin"),
			);
		}

		/** 面板主体：渠道列表 + 汇总 + 一键签到 + 偏好。 */
		/**
		 * 认证区：各渠道的凭据落点 + 粘贴框。
		 *
		 * 安全约定：**密钥只写文件（0600），不回显、不进 settings.json**。
		 * 页面只拿得到"落点路径 + 当前登录状态"，读不回密钥内容。
		 */
		/**
		 * 认证页里的一行。
		 *
		 * **默认折叠**：只露"是谁 / 登没登 / 落点在哪 / 一个[粘贴]按钮"。
		 * 以前五行各自常驻一个 textarea，一屏塞不下、必须整体滚动 —— 而绝大多数时间
		 * 用户只是想看"哪个渠道掉了"，并不需要看到输入框。
		 *
		 * 折叠起来还有个副作用好处：长文本粘贴框只在需要时才占据滚动高度，
		 * 滚轮就不会在"到底该滚谁"上打结。
		 */
		function AuthRow(props) {
			const { row, t, draft, note, busy, onChange, onSave, onAction, onUpdated, renameDraft, onRenameChange, renaming, onRenameToggle, onRenameCommit } = props;
			const [open, setOpen] = react.useState(false);
			/**
			 * 删除分两步：先变"确认删除"，再点才真删。
			 * 不用 `window.confirm` —— 在 DSH 的 webview 里它未必弹出，而"点两次"在哪都可靠。
			 */
			const [confirming, setConfirming] = react.useState(false);
			const signedIn = row.state === "signed-in";
			const configured = row.configured === true;
			const disabled = row.disabled === true;
			const canWrite = row.writable === true;
			const path = row.targetPath === null || row.targetPath === undefined ? row.source ?? "" : row.targetPath;
			return react.createElement(
				"div",
				{ style: S.row },
				react.createElement(
					"div",
					{ style: S.rowHead },
					react.createElement("span", {
						style: { width: "8px", height: "8px", borderRadius: "50%", background: signedIn ? DOT.signed : DOT.off, flex: "none" },
					}),
					react.createElement("span", { style: S.name }, renaming === true ? "" : row.displayName),
					// 改名：点「改名」就地展开输入框，确认提交（op=update）。
					renaming === true
						? react.createElement(
								"span",
								{ style: { display: "inline-flex", gap: "4px", flex: "1 1 auto", minWidth: "0" } },
								react.createElement("input", {
									value: renameDraft,
									style: { ...S.chip, flex: "1 1 auto", minWidth: "0" },
									autoFocus: true,
									onChange: (event) => onRenameChange(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter") onRenameCommit();
										if (event.key === "Escape") onRenameToggle();
									},
								}),
								react.createElement(
									"button",
									{
										type: "button",
										style: { ...S.chip, ...(renameDraft.trim() === "" ? S.disabledBtn : {}) },
										disabled: renameDraft.trim() === "" || busy === true,
										onClick: onRenameCommit,
									},
									t("authRenameOk"),
								),
								react.createElement(
									"button",
									{ type: "button", style: S.chip, onClick: onRenameToggle },
									t("authCancel"),
								),
							)
						: react.createElement("span", { style: S.spacer }),
					// 更新模型放最前；结果向左浮出（见组件内的绝对定位），不占这一行宽度。
					configured && signedIn === true
						? react.createElement(RefreshModelsButton, { row, t, onUpdated })
						: null,
					renaming === true
						? null
						: react.createElement(
								"button",
								{ type: "button", style: S.chip, onClick: onRenameToggle, title: t("authRename") },
								t("authRename"),
							),
					react.createElement(
						"span",
						{ style: { ...S.muted, color: disabled ? TONE.muted : signedIn ? TONE.ok : TONE.muted } },
						configured
							? disabled
								? t("channelDisabled")
								: signedIn
									? t("authSignedIn")
									: t("authSignedOut")
							: t("authIdle"),
					),
					canWrite
						? react.createElement(
								"button",
								{ type: "button", style: { ...S.chip, ...(open ? ON : {}) }, onClick: () => setOpen((value) => !value) },
								open ? t("authCollapse") : configured ? t("authPaste") : t("authAdd"),
							)
						: null,
					/**
					 * 扫码登录入口已从面板移除：DSH 桌面宿主里点击面板内的外部链接会把
					 * 面板顶掉，弹窗形态整体不可用。WorkBuddy 授权请走 CLI 工作流——
					 * `node scripts/workbuddy-login.mjs workbuddy1`（可让 AI 代跑，
					 * 输出授权链接 → 用户在任意浏览器打开扫码 → 凭据自动写入）。
					 */
					// 禁用 / 启用：只对已配置的槽位有意义
					configured
						? react.createElement(
								"button",
								{ type: "button", style: S.chip, onClick: () => onAction(disabled ? "enable" : "disable", row) },
								disabled ? t("channelEnable") : t("channelDisable"),
							)
						: null,
					// 空槽位同样支持删除注册表条目。
					react.createElement(
								"button",
								{
									type: "button",
									style: { ...S.chip, ...(confirming ? { color: TONE.error, borderColor: TONE.error } : {}) },
									title: t("authDeleteWarn"),
									onClick: () => {
										if (!confirming) {
											setConfirming(true);
											return;
										}
										setConfirming(false);
										onAction("delete", row);
									},
								},
								confirming ? t("authConfirmDelete") : t("authDelete"),
							),
				),
				react.createElement(
					"div",
					{ style: { ...S.muted, ...S.ellipsis }, title: path },
					configured ? path : t("authSlotHint"),
				),
				canWrite ? null : react.createElement("div", { style: { ...S.muted, color: TONE.warn } }, t("authNoTarget")),
				open && canWrite
					? react.createElement(
							"div",
							{ style: { display: "flex", gap: "6px", alignItems: "flex-start" } },
							react.createElement("textarea", {
								value: draft,
								placeholder: row.hint ?? "",
								rows: 3,
								style: S.textarea,
								onChange: (event) => onChange(event.target.value),
							}),
							react.createElement(
								"button",
								{
									type: "button",
									style: { ...S.chip, flex: "none", ...(busy || draft.trim() === "" ? S.disabledBtn : {}) },
									disabled: busy === true || draft.trim() === "",
									onClick: onSave,
								},
								busy === true ? t("authSaving") : t("authSave"),
							),
						)
					: null,
				note === undefined ? null : react.createElement("div", { style: S.muted }, note),
			);
		}


		/**
		 * 扫码登录入口已从面板移除：DSH 桌面宿主里点击面板内的外部链接会把面板
		 * 整体顶掉（window.open 与 <a> 都不可用），弹窗形态在该宿主里无法工作。
		 * WorkBuddy 授权改走 CLI 工作流：
		 *   node scripts/workbuddy-login.mjs workbuddy1            # 出链接并轮询到完成
		 *   node scripts/workbuddy-login.mjs workbuddy1 --url-only # 只输出链接
		 * AI 可直接代跑，把链接交给用户在任意浏览器打开扫码即可。
		 */

		/** 认证区主体：拉 /auth，逐渠道一行。 */
		function AuthSection(props) {
			const { t } = props;
			const [rows, setRows] = react.useState(undefined);
			const [loadError, setLoadError] = react.useState("");
			const [drafts, setDrafts] = react.useState({});
			const [notes, setNotes] = react.useState({});
			const [busy, setBusy] = react.useState(undefined);
			/** 添加渠道表单（受控）：kind / id / displayName。 */
			const [adding, setAdding] = react.useState(false);
			const [nextSlot, setNextSlot] = react.useState(undefined);
			const [newKind, setNewKind] = react.useState("workbuddy");
			/**
			 * 新渠道的区域：`cn`（国区版）/ `global`（WorkBuddy AI 国际版）。
			 * 两个客户端是独立安装、协议相同，只差上游 host 与凭据 basename —— 所以这是
			 * 用户在**添加渠道时**要选的一件事，而不是靠槽位号猜（见 channel-registry.js）。
			 */
			const [newRegion, setNewRegion] = react.useState("cn");
			/**
			 * 新槽位是否**跟随桌面 App 的登录态**（只有国际版有意义）。
			 *
			 * 默认关：新增槽位的用途是多账号，跟随桌面 App 只会一起变成同一个号；
			 * 更糟的是"刚添加、还没认证"的空槽位会立刻借 App 里那份凭据看起来已登录，
			 * 把一整套模型漏进模型选择器。要复用桌面端登录态的用户可以在这里勾上
			 * （旧的国际版槽位本来就等同勾选，行为不变）。
			 */
			const [newFollowDesktop, setNewFollowDesktop] = react.useState(false);
			const [newId, setNewId] = react.useState("");
			const [newName, setNewName] = react.useState("");
			/**
			 * 自定义路由（`kind === "custom"`）的三个字段：上游地址 / 路径 / 模型清单。
			 *
			 * 这三样合起来就定义了「一条任意 API 路由」—— 剩下唯一缺的是密钥，
			 * 而密钥不进注册表（注册表是面板与 provider 共用的明文 JSON），
			 * 所以拆成两步：先建槽位，再在行内「粘贴」把密钥落到 connect-auth/<id>.key。
			 * 这也顺手统一了心智：所有渠道都是「先有槽位、再喂凭据」。
			 */
			const [newBaseUrl, setNewBaseUrl] = react.useState("");
			const [newApiPath, setNewApiPath] = react.useState("");
			const [newModels, setNewModels] = react.useState("");
			const [formNote, setFormNote] = react.useState(undefined);
			/** 行内改名的草稿：channelId → 输入值。 */
			const [renames, setRenames] = react.useState({});
			const [renaming, setRenaming] = react.useState(undefined);

			/**
			 * 提交按钮的门槛：custom 额外要求 baseUrl 与模型清单都非空。
			 *
			 * 不在宿主里兜底（宿主当然也校验），而是**在这里先拦住** —— 让按钮自己变灰，
			 * 用户不用点一次才知道缺什么。
			 */
			const customFormBlocked =
				newId === "" ||
				(newKind === "custom" && (newBaseUrl === "" || newModels.trim() === "")) ||
				busy === "__form";

			const load = react.useCallback(async () => {
				try {
					const response = await fetch(AUTH_PATH, { credentials: "same-origin", headers: { accept: "application/json" } });
					if (!response.ok) { setLoadError(`HTTP ${response.status}`); return; }
					const body = await response.json().catch(() => undefined);
					if (body !== undefined && Array.isArray(body.channels)) {
						setRows(body.channels);
						setLoadError("");
						if (typeof body.nextWorkbuddySlot === "number") setNextSlot(body.nextWorkbuddySlot);
					}
				} catch (error) {
					setLoadError(String((error && error.message) || error || "load failed"));
				}
			}, []);
			react.useEffect(() => {
				void load();
			}, [load]);

			// 「+ 添加渠道」展开时把表单滚进视野：scrollIntoView 沿真实 DOM 找
			// 实际可滚的祖先逐层滚动,弹窗 / 设置页 tab / 页面窗口都适用。
			const addRef = react.useRef(null);
			react.useEffect(() => {
				if (adding) addRef.current?.scrollIntoView({ block: "nearest" });
			}, [adding]);

			const save = async (row, secret) => {
				setBusy(row.id);
				try {
					const response = await fetch(AUTH_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.id, secret }),
					});
					const body = await response.json().catch(() => undefined);
					const message = response.ok
						? body?.note ?? t("authSaved")
						: body?.message ?? body?.error ?? `HTTP ${response.status}`;
					setNotes((prev) => ({ ...prev, [row.id]: message }));
					if (response.ok) {
						setDrafts((prev) => ({ ...prev, [row.id]: "" }));
						void load();
					}
				} catch (error) {
					setNotes((prev) => ({ ...prev, [row.id]: String(error) }));
				} finally {
					setBusy(undefined);
				}
			};

			/**
			 * 渠道管理动作：create / update / disable / enable / delete。
			 *
			 * 统一形状：`{ op, ...payload }`。disable / enable / delete 的 payload 是
			 * `{ channel: 渠道 id }`；create 是 `{ kind, id, displayName }`；
			 * update 是 `{ channel, displayName }`。
			 */
			const act = async (action, payload) => {
				const key =
					action === "create"
						? "__form"
						: action === "update"
							? `__rename:${payload.channel}`
							: payload.channel;
				setBusy(key);
				try {
					const response = await fetch(CHANNELS_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json", "content-type": "application/json" },
						// 字段名是 `op` 不是 `action`：`action` 被 DSH 当保留字段吃掉（详见宿主 panel.js 的说明）。
						body: JSON.stringify({ op: action, ...payload }),
					});
					const body = await response.json().catch(() => undefined);
					const message = response.ok
						? body?.note
						: body?.message ?? body?.error ?? `HTTP ${response.status}`;
					if (action === "create") {
						setFormNote(message);
						if (response.ok) {
							setAdding(false);
							setNewId("");
							setNewName("");
							setNewBaseUrl("");
							setNewApiPath("");
							setNewModels("");
						}
					} else if (action === "update") {
						setNotes((prev) => ({ ...prev, [payload.channel]: message }));
						if (response.ok) setRenaming(undefined);
					} else {
						setNotes((prev) => ({ ...prev, [key]: response.ok ? undefined : message }));
					}
					void load();
				} catch (error) {
					if (action === "create") setFormNote(String(error));
					else setNotes((prev) => ({ ...prev, [key]: String(error) }));
				} finally {
					setBusy(undefined);
				}
			};

			if (rows === undefined) {
				if (loadError !== "") {
					return react.createElement(
						"div",
						{ style: { ...S.muted, display: "flex", alignItems: "center", gap: "8px" } },
						react.createElement("span", null, loadError),
						react.createElement("button", { type: "button", style: S.chip, onClick: () => void load() }, t("refresh")),
					);
				}
				return react.createElement("div", { style: S.muted }, t("loading"));
			}
			/**
			 * 分成两组：已配置的（能登录/粘贴/禁用/删除/改名）与空闲槽位（同样一套操作）。
			 *
			 * 分组是为了让"加渠道"这件事**看得见** —— 以前失败的地方不是缺功能，而是
			 * 空闲槽位根本不出现在界面上，用户不知道还能再加。
			 */
			const group = (title, list) =>
				list.length === 0
					? []
					: [
							react.createElement("div", { key: `h:${title}`, style: { ...S.muted, paddingTop: "6px" } }, title),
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
									// 改名（update）：行内展开一个小输入框，确认后提交。
									renameDraft: renames[row.id] ?? row.displayName,
									onRenameChange: (value) => setRenames((prev) => ({ ...prev, [row.id]: value })),
									renaming: renaming === row.id,
									onRenameToggle: () => {
										if (renaming === row.id) {
											setRenaming(undefined);
											return;
										}
										setRenames((prev) => ({ ...prev, [row.id]: row.displayName }));
										setRenaming(row.id);
									},
									onRenameCommit: () => {
										const value = (renames[row.id] ?? "").trim();
										if (value === "" || value === row.displayName) {
											setRenaming(undefined);
											return;
										}
										void act("update", { channel: row.id, displayName: value });
									},
								}),
							),
						];

			/** 添加渠道表单：kind 下拉 + id 预填 + 显示名。 */
			const addForm =
				adding === false
					? react.createElement(
							"button",
							{ type: "button", style: { ...S.chip, alignSelf: "flex-start", marginTop: "4px" }, onClick: () => {
								setNewKind("workbuddy");
								setNewId(nextSlot === undefined ? "" : `workbuddy${nextSlot}`);
								setNewName("");
								setNewRegion("cn");
								setNewFollowDesktop(false);
								setNewBaseUrl("");
								setNewApiPath("");
								setNewModels("");
								setFormNote(undefined);
								setAdding(true);
							} },
							t("authAddChannel"),
						)
					: react.createElement(
							"div",
							{ ref: addRef, style: { display: "flex", flexDirection: "column", gap: "6px", padding: "8px 10px", border: "1px solid var(--dsw-alias-border-l2)", borderRadius: "8px" } },
							react.createElement(
								"label",
								{ style: { display: "flex", alignItems: "center", gap: "8px" } },
								react.createElement("span", { style: S.muted }, t("authFormKind")),
								react.createElement(
									"select",
									{
										value: newKind,
										style: S.chip,
										onChange: (event) => {
											const kind = event.target.value;
											setNewKind(kind);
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
									// 豆包工作（ux-doubao，2026-12）：不靠 API Key，靠本机浏览器登录态转发
									// （providers/doubao 用 CDP 拉起独立 profile 的 Edge，在豆包页面里同源 fetch）。
									react.createElement("option", { value: "doubao" }, t("authKindDoubao")),
									// 第四项就是「别的 api 路由」：自带 baseUrl 的 OpenAI 兼容上游。
									// 它不绑任何厂商插件，只要求对方接受 POST <baseUrl><apiPath>。
									react.createElement("option", { value: "custom" }, t("authKindCustom")),
								),
							),
							newKind === "workbuddy"
								? react.createElement(
										"label",
										{ style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("span", { style: S.muted }, t("authFormRegion")),
										react.createElement(
											"select",
											{
												value: newRegion,
												style: S.chip,
												onChange: (event) => setNewRegion(event.target.value),
											},
											react.createElement("option", { value: "cn" }, t("authRegionCn")),
											react.createElement("option", { value: "global" }, t("authRegionGlobal")),
										),
									)
								: null,
							newKind === "workbuddy" || newKind === "trae" || newKind === "qoder" || newKind === "custom"
								? react.createElement(
										"label",
										{ style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("span", { style: S.muted }, t("authFormId")),
										react.createElement("input", {
											value: newId,
											style: { ...S.chip, flex: "1 1 auto" },
											placeholder: newKind === "custom" ? t("authCustomIdPlaceholder") : "workbuddy4",
											onChange: (event) => setNewId(event.target.value.trim()),
										}),
									)
								: null,
							/**
							 * 「跟随桌面 App」开关：只在「国际版 + 新槽位」时出现。
							 *
							 * 国区槽位没有这个概念（它的默认读法就是插件自己的凭据文件），
							 * 所以这里不显示 —— 不给出一个点了没区别的开关。
							 */
							newKind === "workbuddy" && newRegion === "global"
								? react.createElement(
										"label",
										{ style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("input", {
											type: "checkbox",
											checked: newFollowDesktop === true,
											onChange: (event) => setNewFollowDesktop(event.target.checked),
										}),
										react.createElement("span", { style: S.muted }, t("authFormFollowDesktop")),
									)
								: null,
							/**
							 * —— 自定义路由（kind === "custom"）的字段 ——
							 *
							 * baseUrl + apiPath 拼出真正的 POST 目标。这里刻意**不做**「拉 /models 自动发现」：
							 * 那需要一个已经能用的密钥，而密钥是下一步才粘的。让用户在拿到密钥的前提下
							 * 手填模型名，比给一个「点了必然报错」的按钮更省事。
							 */
							newKind === "custom"
								? react.createElement(
									"div",
									{ style: { display: "flex", flexDirection: "column", gap: "6px" } },
									react.createElement("label", { style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("span", { style: { ...S.muted, flex: "none" } }, t("authFormBaseUrl")),
										react.createElement("input", {
											value: newBaseUrl,
											style: { ...S.chip, flex: "1 1 auto" },
											placeholder: "https://api.example.com/v1",
											onChange: (event) => setNewBaseUrl(event.target.value.trim()),
										}),
									),
									react.createElement("label", { style: { display: "flex", alignItems: "center", gap: "8px" } },
										react.createElement("span", { style: { ...S.muted, flex: "none" } }, t("authFormApiPath")),
										react.createElement("input", {
											value: newApiPath,
											style: { ...S.chip, flex: "1 1 auto" },
											placeholder: "/chat/completions",
											onChange: (event) => setNewApiPath(event.target.value.trim()),
										}),
									),
									react.createElement("label", { style: { display: "flex", alignItems: "flex-start", gap: "8px" } },
										react.createElement("span", { style: { ...S.muted, flex: "none", paddingTop: "4px" } }, t("authFormModels")),
										react.createElement("textarea", {
											value: newModels,
											style: { ...S.chip, flex: "1 1 auto", minHeight: "46px", resize: "vertical" },
											rows: 2,
											placeholder: t("authCustomModelsPlaceholder"),
											onChange: (event) => setNewModels(event.target.value),
										}),
									),
									react.createElement("div", { style: S.muted }, t("authCustomHint")),
								)
							: null,
							react.createElement(
								"label",
								{ style: { display: "flex", alignItems: "center", gap: "8px" } },
								react.createElement("span", { style: S.muted }, t("authFormName")),
								react.createElement("input", {
									value: newName,
									style: { ...S.chip, flex: "1 1 auto" },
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
										style: { ...S.linkBtn, ...(customFormBlocked ? S.disabledBtn : {}) },
										disabled: customFormBlocked,
										onClick: () => void act("create", {
											kind: newKind,
											id: newId,
											displayName: newName,
											// custom 的三个字段：宿主的 create 分支只在 kind==="custom" 时校验它们。
											...newKind === "custom" ? { baseUrl: newBaseUrl, apiPath: newApiPath, models: newModels } : {},
											...newKind === "workbuddy" ? { region: newRegion } : {},
											...newKind === "workbuddy" && newRegion === "global" ? { followDesktop: newFollowDesktop === true } : {},
										}),
									},
									busy === "__form" ? t("authSaving") : t("authCreate"),
								),
								react.createElement(
									"button",
									{ type: "button", style: S.chip, onClick: () => setAdding(false) },
									t("authCancel"),
								),
							),
							formNote === undefined
								? null
								: react.createElement("div", { style: { ...S.muted, whiteSpace: "pre-wrap" } }, formNote),
						);

			return react.createElement(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: "6px" } },
				react.createElement(
					"div",
					{ style: S.hint },
					react.createElement("div", null, t("authIntro")),
					react.createElement("div", { style: { marginTop: "4px" } }, t("authMigrate")),				),
				...group(t("authSectionActive"), rows.filter((row) => row.configured === true)),
				...group(t("authSectionIdle"), rows.filter((row) => row.configured !== true)),
				addForm,
			);
		}

		function HubPanel(props) {
			const { t, status, setStatus, reload, loadError, layout } = props;
			const [claim, setClaim] = react.useState("idle");
			const [busyId, setBusyId] = react.useState(undefined);
			const [note, setNote] = react.useState(undefined);
			const [patchBusy, setPatchBusy] = react.useState(false);
			const [busyAll, setBusyAll] = react.useState(undefined);
			/**
			 * 弹窗分两页：`channels`（渠道状态 + 一键签到）与 `auth`（认证）。
			 *
			 * 为什么不是"在同一页往下堆"：两者共用一条滚动流时，认证区一展开就把渠道行
			 * 顶下去、整页都得滚；而且滚轮落在 textarea 上还会被吃掉，手感就是"滚不动"。
			 * 拆成两页后各自独占滚动区，谁也不挤谁。
			 */
			const [view, setView] = react.useState("channels");

			const rows = status === undefined ? [] : status.channels;
			const summary = status === undefined ? undefined : status.summary;
			const prefs = status === undefined ? undefined : status.preferences;

			/** 一键签到：先落每行结果，再整体刷一次（顺带把新额度带回来）。 */
			const onCheckinAll = async () => {
				if (claim === "busy") return;
				setClaim("busy");
				setNote(undefined);
				try {
					const response = await fetch(CHECKIN_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json" },
					});
					const body = await response.json().catch(() => undefined);
					if (body === undefined || !Array.isArray(body.results)) {
						setClaim("failed");
						setNote(`HTTP ${response.status}`);
						return;
					}
					if (status !== undefined) {
						let next = status.channels;
						for (const result of body.results) next = mergeClaim(next, result);
						setStatus({ ...status, channels: next, summary: { ...status.summary } });
					}
					setClaim("done");
					reload();
				} catch (error) {
					setClaim("failed");
					setNote(error instanceof Error ? error.message : String(error));
				}
			};

			const onCheckinOne = async (row) => {
				if (busyId !== undefined) return;
				setBusyId(row.id);
				try {
					const response = await fetch(`${CHECKIN_PATH}/${encodeURIComponent(row.id)}`, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json" },
					});
					const body = await response.json().catch(() => undefined);
					if (body !== undefined && status !== undefined) {
						setStatus({ ...status, channels: mergeClaim(status.channels, body) });
					}
					reload();
				} catch {
					/* 单渠道失败：下一次刷新会自然纠正 */
				} finally {
					setBusyId(undefined);
				}
			};

			/** 全选 / 全不选：让宿主一次写完该渠道的所有模型条目。 */
			const onToggleAll = async (row, disabled) => {
				if (busyAll !== undefined) return;
				setBusyAll(row.id);
				try {
					const response = await fetch(MODELS_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.provider, all: true, disabled }),
					});
					if (!response.ok) return;
					if (status !== undefined) {
						setStatus({
							...status,
							channels: status.channels.map((channel) =>
								channel.id === row.id
									? { ...channel, models: (channel.models ?? []).map((model) => ({ ...model, disabled })) }
									: channel,
							),
						});
					}
				} catch {
					/* 写失败就不动 UI，用户重试即可 */
				} finally {
					setBusyAll(undefined);
				}
			};

			/** 勾选/取消一个模型：写回面板设置，并就地更新这一行（避免整份重拉）。 */
			const onToggleModel = async (row, modelId, disabled) => {
				try {
					const response = await fetch(MODELS_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ channel: row.provider, model: modelId, disabled }),
					});
					if (!response.ok) return;
					if (status !== undefined) {
						setStatus({
							...status,
							channels: status.channels.map((channel) =>
								channel.id === row.id
									? {
											...channel,
											models: (channel.models ?? []).map((model) =>
												model.id === modelId ? { ...model, disabled } : model,
											),
										}
									: channel,
							),
						});
					}
				} catch {
					/* 写失败就不动 UI，用户重试即可 */
				}
			};

			/**
			 * 切换「取上游声明的最大上下文窗口」。
			 *
			 * 走的是面板自己的 `/settings`（写 `useMaximumContextWindow`），不是
			 * provider 的探针路由：这个偏好本来就是面板设置段里的一个键，走同一条路
			 * 才只有一处写入白名单、一处权限判定。
			 *
			 * ⚠️ 它是**全局**的：后端写完会让宿主重列所有渠道的模型，所以这里把
			 * 每一行的 `maximumContextWindow` 一起更新 —— 只改被点的那一行，会出现
			 * 「workbuddy4 显示已关、workbuddy5 还显示开着」而两者其实是同一个键。
			 */
			const onToggleMaximumContext = async (row, enabled) => {
				try {
					const response = await fetch(SETTINGS_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify({ useMaximumContextWindow: enabled }),
					});
					if (!response.ok || status === undefined) return;
					// 窗口档位变了 ⇒ 模型列表也变了（provider 会重新广告窗口），整份重拉。
					if (reload !== undefined) void reload();
				} catch {
					/* 写失败就不动 UI，用户重试即可 */
				}
			};

			const onPatch = async (patch) => {
				setPatchBusy(true);
				try {
					const response = await fetch(SETTINGS_PATH, {
						method: "POST",
						credentials: "same-origin",
						headers: { accept: "application/json", "content-type": "application/json" },
						body: JSON.stringify(patch),
					});
					const body = await response.json().catch(() => undefined);
					if (response.ok && body !== undefined && status !== undefined) {
						setStatus({ ...status, preferences: body });
					}
				} catch {
					/* 写失败就保持原值，用户重试即可 */
				} finally {
					setPatchBusy(false);
				}
			};

			/**
			 * Trae 槽位的序号段：主槽 `trae` 走历史路径，`trae2` 起才带 `/2`。
			 *
			 * 规则必须和 providers/trae/index.js 的 `instanceId.slice("trae".length)`
			 * 逐字一致 —— 两边各算一遍是这类多实例路径最常见的漂移点。
			 */
			const traeSlotOf = (row) => {
				const suffix = typeof row.id === "string" && row.id.startsWith("trae") ? row.id.slice(4) : "";
				return suffix === "" ? TRAE_BASE_PATH : `${TRAE_BASE_PATH}/${suffix}`;
			};

			/**
			 * 续期：让插件用本槽自己的 refresh token 换一份新链。
			 *
			 * 失败最常见的原因是 `20101 refresh token is invalid` —— 那条链在服务端
			 * 已经死了，只能走登录。所以这里把探测结果原样回给用户，不做二次解读。
			 */
			const onTraeKeepalive = async (row) => {
				const response = await fetch(`${traeSlotOf(row)}/keepalive`, {
					method: "POST",
					credentials: "same-origin",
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
				/** 没续成也要刷一次：needsLogin 会被插件置位，行上的提示会跟着变。 */
				return t("traeRenewFailed", { message: String(result?.reason ?? result?.code ?? "no-op") });
			};

			/**
			 * 登录：起一次回环授权会话并把 URL 交给系统浏览器。
			 *
			 * 为什么必须 `window.open` 而不是 `<a target="_blank">`：这个 URL 是**当场
			 * 生成**的（PKCE + 一次性回调端口），写成静态链接会指向上一次会话的端口。
			 * 弹窗被宿主拦掉时返回文案里带着 URL，用户仍可手动打开。
			 */
			const onTraeLogin = async (row) => {
				const wanted = typeof row?.userId === "string" ? row.userId : "";
				const response = await fetch(`${traeSlotOf(row)}/login`, {
					method: "POST",
					credentials: "same-origin",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify(wanted !== "" ? { action: "start", expectUserId: wanted } : { action: "start" }),
				});
				const body = await response.json().catch(() => undefined);
				if (body === undefined) return `HTTP ${response.status}`;
				if (body.state === "failed" || typeof body.url !== "string") {
					return t("traeLoginFailed", { message: String(body.message ?? "no url") });
				}
				try {
					window.open(body.url, "_blank", "noopener");
				} catch {
					/* 宿主拦弹窗：返回文案里带 URL，用户可手动打开 */
				}
				return t("traeLoginStarted", { url: body.url, port: String(body.port ?? "") });
			};
			/**
			 * 豆包工作（ux-doubao，2026-12）：行头「打开登录窗口」按钮。
			 *
			 * POST /plugins/dsh-connect/doubao/login {action:"start"} 同步做两件事：
			 * ensureBrowser + ensureDoubaoPage，然后 force 探测一次登录态。返回里带
			 * signedIn/account/url —— 已登录就直接说「已登录」，未登录就提示扫码。
			 * 浏览器是插件自己拉起的（--user-data-dir 指向 connect-auth/doubao-cdp），
			 * 不动用户日常用的 Edge；关掉它用同一接口 action=close。
			 */
			const onDoubaoLogin = async (row) => {
				const response = await fetch("/plugins/dsh-connect/doubao/login", {
					method: "POST",
					credentials: "same-origin",
					headers: { accept: "application/json", "content-type": "application/json" },
					body: JSON.stringify({ action: "start" }),
				});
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

			const summaryLine =
				summary === undefined
					? t("loading")
					: t("summaryLine", {
							signedIn: String(summary.signedIn),
							total: String(summary.total),
							done: String(summary.done),
							manual: String(summary.manual),
							// [dsh-connect 2026-09-27] 模板里有 {unsupported}，漏传会让汇总行
							// 原样显示出「不适用 {unsupported}」。
							unsupported: String(summary.unsupported),
						});

			const inAuth = view === "auth";
			const body = [
				// ① 头部（固定）：标题在左，统一分段切换器与刷新动作在右。
				react.createElement(
					"div",
					{ key: "head", style: S.panelHead },
					react.createElement("span", { style: S.title }, inAuth ? t("authTitle") : t("panelTitle")),
					react.createElement(
						"div",
						{ className: "dshc-seg", role: "tablist" },
						react.createElement(
							"button",
							{
								key: "tab-channels",
								type: "button",
								role: "tab",
								"aria-selected": !inAuth ? "true" : "false",
								className: !inAuth ? "dshc-seg__btn dshc-seg__btn--on" : "dshc-seg__btn",
								onClick: () => setView("channels"),
							},
							t("panelTitle"),
						),
						react.createElement(
							"button",
							{
								key: "tab-auth",
								type: "button",
								role: "tab",
								"aria-selected": inAuth ? "true" : "false",
								className: inAuth ? "dshc-seg__btn dshc-seg__btn--on" : "dshc-seg__btn",
								onClick: () => setView("auth"),
							},
							t("authTitle"),
						),
					),
					react.createElement(
						"button",
						{
							key: "refresh",
							type: "button",
							style: S.linkBtn,
							onClick: () => reload(),
						},
						t("refresh"),
					),
				),
				// 摘要行只在渠道页有意义（认证页讲的是凭据，不是登录态汇总）。
				inAuth ? null : react.createElement("div", { key: "summary", style: S.panelMeta }, summaryLine),
				// ② 内容区（唯一可滚动）：两页共用同一个滚动容器，但各自独占内容。
				react.createElement(
					"div",
					{ key: "body", style: S.panelBody },
					inAuth
						? react.createElement(AuthSection, { t })
						: react.createElement(
								react.Fragment,
								null,
								...rows.map((row, index) =>
									react.createElement(ChannelRow, {
										key: row.id,
										row,
										t,
										first: index === 0,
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
											{ key: "empty", style: { ...S.muted, display: "flex", alignItems: "center", gap: "8px" } },
											react.createElement("span", null, loadError ? loadError : (status === undefined ? t("loading") : "暂无渠道")),
											loadError ? react.createElement("button", { type: "button", style: S.chip, onClick: reload }, t("refresh")) : null,
										)
									: null,
								prefs === undefined
									? null
									: react.createElement(Preferences, { key: "prefs", prefs, t, onPatch, busy: patchBusy }),
							),
				),
				// ③ 底部动作条（固定）：只有渠道页有动作，认证页不摆按钮。
				inAuth
					? null
					: react.createElement(
							"div",
							{ key: "footer", style: S.footer },
							react.createElement(
								"button",
								{
									type: "button",
									style: {
										...S.primaryBtn,
										flex: "1 1 auto",
										...(claim === "busy" || claimable === 0 ? S.disabledBtn : {}),
									},
									disabled: claim === "busy" || claimable === 0,
									onClick: onCheckinAll,
								},
								claimLabel,
							),
							note === undefined
								? null
								: react.createElement(
										"span",
										{ style: { color: TONE.error, fontSize: "12px", flexBasis: "100%" } },
										t("checkinFailed", { message: note }),
									),
						),
			];

			/**
			 * 两种布局的根元素都必须是**有界高度的 flex 列**：panelBody 的
			 * `flex:1 1 auto; minHeight:0` 只在 flex 父级里生效，否则内容撑破
			 * 容器、被 overflow:hidden 裁走，界面上就是「没有滚动、点不到」。
			 *
			 * · card：设置页不给高度，卡片自带 px 上限（vh 在这里量的是整屏，会
			 *   显得过高）+ overflowY，与弹窗同构。
			 * · popover：外壳 S.popover 已有 maxHeight，根 div 被父高钳制即可。
			 */
			return react.createElement(
				"div",
				{
					className: layout === "card" ? "dshc-surface" : undefined,
					style:
						layout === "card"
							? { ...S.card, ...S.cardScroll, display: "flex", flexDirection: "column" }
							: { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 },
				},
				...body,
			);
		}

		/**
		 * 左侧栏的「渠道中心」入口 —— 三合一后的**唯一**常驻入口。
		 *
		 * 它原来挂在 `conversation.composer.dock`（composer 下方居中那枚胶囊），和
		 * cost-meter 的角落芯片挤在同一条线上；而侧栏本来就是「用量统计 / 上下文洞察 /
		 * 记忆」这一列状态入口的老家，收进这里就不必再看 composer 下面那一排。
		 *
		 * 侧栏是 root 作用域：拿不到 sessionId，也就拿不到"当前选中的模型"，所以这里
		 * 只做汇总（N 渠道 / 可签 M），点开才是完整面板。原来胶囊右半那枚"直接给当前
		 * 渠道签到"依赖模型目录 —— 只有会话作用域才有 —— 那份能力在面板里按渠道逐条
		 * 保留，不再占着 composer 的位置。
		 *
		 * 状态只在挂载 / 窗口焦点变化时拉一次（角标是提示，不是承诺）；弹窗打开后由
		 * HubPanel 接管，按 OPEN_REFRESH_MS 刷新。
		 *
		 * ⚠️ 角标那份**也必须带 `auto=1`**（统一写在 `useHubStatus` 里，别在这里加分支）：
		 * 否则它与弹窗那份不同源，就会出现「角标说可签 2、弹窗说已签」这种自相矛盾
		 * （2026-09-27 用户报障）。两份 state 仍是各自独立的（弹窗开关不该重置角标），
		 * 但**取值来源相同**，所以显示结果一致。
		 */
		function HubSidebarEntry(props) {
			const t = typeof props.t === "function" ? props.t : (key) => key;
			/** 侧栏折叠成图标条时 `wide === false`。 */
			const wide = props.wide !== false;
			const { status } = useHubStatus(false);
			const [open, setOpen] = react.useState(false);
			const [pos, setPos] = react.useState(undefined);
			const buttonRef = react.useRef(null);
			/** 弹窗内独立维护一份 state（避免和条目那份互相覆盖）；**数据来源与它相同**。 */
			const panel = useHubStatus(open);

			ensureHubStyle();

			/** 沿用原来那枚胶囊的开关：偏好关掉整条就不渲染。 */
			const preferences = status === undefined ? undefined : status.preferences;
			const hidden = preferences !== undefined && preferences.showDockButton === false;

			/**
			 * 把条目的坐标算出来给弹层用。
			 *
			 * 必须在**打开之前**先算：首帧若没有 left/bottom，`position: fixed` 的元素会停在它
			 * 的 static 位置（通常在视口外），看起来就是"点了没反应"。
			 *
			 * 条目贴在视口左下角（侧栏底部），所以弹层朝**右上**长：左边贴在条目右缘外
			 * 10px，`bottom` 与条目底边对齐 —— 面板越高越往上顶，不会盖住侧栏本身，也
			 * 不会被视口下沿切掉。右边界仍按弹层宽度回收，避免溢出。
			 */
			const place = react.useCallback(() => {
				const node = buttonRef.current;
				if (node === null || node === undefined || typeof node.getBoundingClientRect !== "function") return;
				const rect = node.getBoundingClientRect();
				const width = Math.min(560, Math.max(320, window.innerWidth - 32));
				setPos({
					left: Math.min(rect.right + 10, Math.max(8, window.innerWidth - width - 12)),
					bottom: Math.max(8, window.innerHeight - rect.bottom),
				});
			}, []);

			react.useEffect(() => {
				if (!open) return undefined;
				place();
				const onDown = (event) => {
					const node = buttonRef.current;
					const panelNode = document.getElementById("dsh-connect-panel");
					if (node !== null && node.contains(event.target)) return;
					if (panelNode !== null && panelNode.contains(event.target)) return;
					setOpen(false);
				};
				const onKey = (event) => {
					if (event.key === "Escape") setOpen(false);
				};
				document.addEventListener("mousedown", onDown);
				document.addEventListener("keydown", onKey);
				window.addEventListener("resize", place);
				return () => {
					document.removeEventListener("mousedown", onDown);
					document.removeEventListener("keydown", onKey);
					window.removeEventListener("resize", place);
				};
			}, [open, place]);

			const onToggle = () => {
				place();
				setOpen((value) => !value);
			};

			/**
			 * 右侧尾标：有可签的就亮一枚 warning 标签（宿主 tag 的配色），
			 * 否则退回灰字"N 渠道" —— 两种状态都让这一行看得出内容量。
			 */
			const summary = status === undefined ? undefined : status.summary;
			const claimable = summary === undefined ? 0 : summary.claimable;
			const tail =
				summary === undefined
					? null
					: claimable > 0
						? react.createElement(
								"span",
								{ className: "dshc-side__tag" },
								t("sideTag", { claimable: String(claimable) }),
							)
						: react.createElement(
								"span",
								{ className: "dshc-side__count" },
								t("sideCount", { count: String(summary.total) }),
							);

			// 偏好关掉就整条消失 —— 放在所有 hook 之后，钩子顺序不受影响。
			if (hidden) return null;

			return react.createElement(
				react.Fragment,
				null,
				react.createElement(
					"button",
					{
						ref: buttonRef,
						type: "button",
						className: wide ? "dshc-side" : "dshc-side dshc-side--rail",
						title: t("triggerHint"),
						"aria-label": t("nav"),
						"aria-expanded": open ? "true" : "false",
						onClick: onToggle,
					},
					react.createElement("span", { className: "dshc-side__ico" }, HUB_ICON),
					wide ? react.createElement("span", { className: "dshc-side__label" }, t("nav")) : null,
					wide ? tail : null,
					// 折叠成图标条时没有文字，用右上角一个小圆点替代"可签"提示。
					wide || claimable === 0 ? null : react.createElement("span", { className: "dshc-side__badge" }),
				),
				open
					? reactDom.createPortal(
							react.createElement(
								react.Fragment,
								null,
								react.createElement("div", { style: S.scrim, onClick: () => setOpen(false) }),
								react.createElement(
									"div",
									{
										id: "dsh-connect-panel", className: "dshc-glass",
										style: pos === undefined ? S.popover : { ...S.popover, left: `${pos.left}px`, bottom: `${pos.bottom}px` },
									},
									react.createElement(HubPanel, {
										t,
										status: panel.status,
										setStatus: panel.setStatus,
										reload: panel.reload,
										layout: "popover",
									}),
								),
							),
							document.body,
						)
					: null,
			);
		}

		/** 宿主设置页的卡片形态：同一份面板，只是不弹层。 */
		function HubSettingsCard(props) {
			react.useEffect(() => { ensureHubStyle(); }, []);
			const { status, setStatus, loadError, reload } = useHubStatus(false);
			return react.createElement(HubPanel, { t: props.t, status, setStatus, loadError, reload, layout: "card" });
		}

		//#endregion

		//#region 文案

		const zh = {
			panelTitle: "渠道中心",
			nav: "渠道中心",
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
			summaryLine: "已登录 {signedIn}/{total} · 已签 {done} · 不适用 {unsupported} · 待手动 {manual}",
			creditsLabel: "额度",
			creditsPackages: "{count} 个包",
			creditsUnknown: "额度未知",
			creditsUnavailable: "额度查询失败",
			resetAt: "重置 {time}", creditExpiry: "积分到期 {time}", creditExpiryEstimated: "积分到期（估算）{time}",
			models: "{count} 个模型",
			modelsSelected: "已选 {selected} / {count} 个模型",
			modelsHint: "点开配置该渠道在模型选择器里显示的模型",
			maxContextOn: "1M 上下文",
			maxContextOff: "默认窗口",
			maxContextOnHint: "正在用上游声明的最大窗口（如 deepseek-v4.1-flash 的 1M）。点击退回上游默认档。⚠️ 这是全局设置，所有国际版槽位一起变。",
			maxContextOffHint: "正在用上游声明的默认窗口（如 deepseek-v4.1-flash 的 300K）。点击改用最大窗口。⚠️ 这是全局设置，所有国际版槽位一起变。",
			productHint: "当前接入的产品：{product}（同一份凭据文件，由宿主导出时选择的产品决定）",
			modelsAllOffHint: "取消全部勾选 = 该渠道的模型不再出现在模型选择器里（仍然可以在这里全部勾回）",
			modelsCaption: "勾选 = 在模型选择器里显示；取消勾选即禁用该模型",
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
			/** 自定义路由（kind === "custom"）：任意 OpenAI 兼容上游。 */
			authKindCustom: "自定义路由（任意 OpenAI 兼容 API）",
			authFormBaseUrl: "上游地址",
			authFormApiPath: "请求路径",
			authFormModels: "模型清单",
			authCustomIdPlaceholder: "线路名，如 my-proxy（小写字母开头，可含数字与连字符）",
			authCustomNamePlaceholder: "我的中转线路",
			authCustomModelsPlaceholder: "gpt-4o-mini\nclaude-3-5-sonnet\n（逗号或换行分隔，最多 64 个）",
			authCustomHint: "上游地址 + 路径拼成真正的 POST 目标（默认 /chat/completions）。建好槽位后在下面「粘贴」API Key —— 它会以 Authorization: Bearer 原样发出。provider 侧路由需要重启 DSH 才装载。",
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
			prefShowDock: "在左侧栏显示渠道中心入口",
			/** Trae 槽位行头的两个动作（续期 / 登录）。文案只在这一层，别散到别处重复定义。 */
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
			traeNeedsLogin: "需要重新登录",
			/** 豆包工作（ux-doubao，2026-12）：行头「打开登录窗口」按钮的文案。 */
			authKindDoubao: "豆包工作（本机浏览器登录态）",
			doubaoLoginAction: "打开登录窗口",
			doubaoOpenWindow: "打开豆包窗口",
			doubaoLoginHint: "拉起一个独立 profile 的 Edge 打开豆包，扫码登录后这条渠道自动可用（不粘贴密钥）",
			doubaoLoginStarted: "已打开豆包登录页（{url}）。在弹出的浏览器里扫码登录，完成后点刷新即可。",
			doubaoAlreadySignedIn: "豆包已登录{account}",
			doubaoLoginFailed: "打开登录窗口失败：{message}",
		};

		const en = {
			panelTitle: "Connect Hub",
			nav: "Connect Hub",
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
			summaryLine: "Signed in {signedIn}/{total} · checked in {done} · n/a {unsupported} · manual {manual}",
			creditsLabel: "Credit",
			creditsPackages: "{count} packages",
			creditsUnknown: "credit unknown",
			creditsUnavailable: "credit unavailable",
			resetAt: "resets {time}", creditExpiry: "credits expire {time}", creditExpiryEstimated: "credits expire (est.) {time}",
			models: "{count} models",
			modelsSelected: "{selected} / {count} models on",
			modelsHint: "Pick which models this channel shows in the model picker",
			maxContextOn: "1M context",
			maxContextOff: "default window",
			maxContextOnHint: "Using the largest window the upstream declares (e.g. deepseek-v4.1-flash's 1M). Click to fall back to the upstream default. ⚠️ Global setting — changes every WorkBuddy AI slot.",
			maxContextOffHint: "Using the upstream default window (e.g. deepseek-v4.1-flash's 300K). Click to use the largest declared window. ⚠️ Global setting — changes every WorkBuddy AI slot.",
			productHint: "Connected product: {product} (one shared credential file — whichever product the host export picked)",
			modelsAllOffHint: "Unchecking all = this channel's models disappear from the model picker (tick them back here)",
			modelsCaption: "Checked = shown in the model picker; uncheck to disable a model",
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
			/** Custom route (kind === "custom"): any OpenAI-compatible upstream. */
			authKindCustom: "Custom route (any OpenAI-compatible API)",
			authFormBaseUrl: "Upstream URL",
			authFormApiPath: "Request path",
			authFormModels: "Models",
			authCustomIdPlaceholder: "route name, e.g. my-proxy (lowercase, digits and dashes)",
			authCustomNamePlaceholder: "My relay",
			authCustomModelsPlaceholder: "gpt-4o-mini\nclaude-3-5-sonnet\n(comma or newline separated, up to 64)",
			authCustomHint: "URL + path makes the real POST target (default /chat/completions). After creating the slot, paste the API key below — it is sent verbatim as Authorization: Bearer. The provider-side route loads on the next DSH restart.",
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
			prefShowDock: "Show the Connect Hub entry in the left sidebar",
			/** Trae slot row actions (renew / sign in). Copy lives only here. */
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
			traeNeedsLogin: "sign-in required",
			/** Doubao Work (ux-doubao, 2026-12): the "open login window" action on the channel row. */
			authKindDoubao: "Doubao Work (browser login)",
			doubaoLoginAction: "Open login window",
			doubaoOpenWindow: "Open Doubao window",
			doubaoLoginHint: "Launches a separate Edge profile to open Doubao; scan to sign in and the channel becomes available (no API key)",
			doubaoLoginStarted: "Doubao login page opened ({url}). Sign in there, then refresh.",
			doubaoAlreadySignedIn: "Doubao signed in{account}",
			doubaoLoginFailed: "Failed to open login window: {message}",
		};

		//#endregion

		//#region 插件入口

		const name = "dsh-connect-panel-client";
		const inject = ["slots", "locale"];

		/** 贡献失败时的统一前缀（加载期与渲染期共用）。 */
		const CONTRIBUTION_FAILED = "[dsh-connect] client contribution failed to load (host routes unaffected):";

		/**
		 * 贡献级错误边界。
		 *
		 * 槽位里的组件一旦渲染抛错，DSH 侧不一定有兜底 —— 而 composer 是输入区，
		 * 绝不能因为一个只读装饰挂掉。所以每个贡献都套一层：出错就渲染 null 并打日志。
		 * （与三个渠道插件"只读装饰：失败静默，绝不影响输入框"的约定一致。）
		 */
		class ContributionBoundary extends react.Component {
			constructor(props) {
				super(props);
				this.state = { failed: false };
			}
			static getDerivedStateFromError() {
				return { failed: true };
			}
			componentDidCatch(error) {
				console.error(CONTRIBUTION_FAILED + " render", error);
			}
			render() {
				return this.state.failed ? null : this.props.children;
			}
		}

		/** 把组件包进错误边界，再交给槽位。 */
		function guarded(Component) {
			function Guarded(props) {
				return react.createElement(ContributionBoundary, null, react.createElement(Component, props));
			}
			Guarded.displayName = `Guarded(${Component.name || "Contribution"})`;
			return Guarded;
		}

		/** 注册期抛错则降级成 console.error，不要毒死整个客户端加载器。 */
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
				ctx.effect(() => ctx.locale.register(namespace, { zh, en }), "dsh-connect: copy");
			});
			const t = ctx.locale.bind(namespace);

			// ux-v6：渠道中心插件已卸载，connect-hub 侧栏入口不再注册
			// （原 order 20 块已删除；额度面板 dsh-camel-pool-credits 仍在 order 21）。

			// Plugins 页贡献:0.1.x 宿主派发 `settings.plugin.item` 卡片
			// （key = 宿主 settings 命名空间）;0.2+ 改渲染 `settings.plugins.tab`
			// tab 条目(由 settings.section#plugins 的 children 表声明)。
			// slots.inject 只对已声明插槽触发 —— 两条 seam 并存即自动择路。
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
						),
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
								/**
								 * 新契约的 renderSlot 传空 props、用 `only: entry.id` 选中
								 * 本条目渲染；`t` 我们自己兜底，宿主若按 `locale` 注入了
								 * 更好的那份就以它为准。
								 */
								guarded(function HubSettingsTab(props) {
									return react.createElement(HubSettingsCard, {
										...(props ?? {}),
										t: typeof props?.t === "function" ? props.t : safeT(t),
									});
								}),
							),
						),
					),
				);
			});
		}

		//#endregion

		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		
			return module.exports;
		})();
