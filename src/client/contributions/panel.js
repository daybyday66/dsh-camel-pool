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
