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
