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
