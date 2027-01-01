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
