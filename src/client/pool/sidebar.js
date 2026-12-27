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
