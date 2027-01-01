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
