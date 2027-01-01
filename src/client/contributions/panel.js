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
