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
			return h('section', { className: 'dcp-forecast' }, title,
				h('div', { className: 'dcp-forecast__value' }, total.label),
				muted([left(balance), t('forecastToday', { n: fmt(today) }), total.detail].filter(Boolean).join(' · ')),
				tags(total.low ? tag(t('forecastLow')) : null, expiryRisk ? tag(t('forecastRisk')) : null),
				h('details', null, h('summary', null, t('forecastBreakdown', { n: rows.length })), ...breakdown,
					dayCount >= 3 ? muted(t('forecastBasis', { n: dayCount })) : null));
		}

		function PoolUsageSection(props) {
		const { fmt, pct } = props;
		const h = react.createElement;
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
		const maxPlat = Math.max(1, ...platforms.map((p) => Number(p.requests) || 0));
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
		const rangeShort = [...new Set([w.from, w.to].map(d => String(d || '').slice(5)))].filter(Boolean).join(' ~ ');
		const allCredits = Number(doc.windows && doc.windows.all && doc.windows.all.credits) || 0;
		const curCredits = Number(props.currentCredits);
		const creditsInflated = win === 'all' && Number.isFinite(curCredits) && curCredits > 0 && allCredits > curCredits * 3 && (allCredits - curCredits) > 1000;
		const statsGrid = h('div', { className: 'dcp-usage__grid' },
			stat(t('usageCredits'), short(w.credits), fmt(w.credits), t('usageDrop')),
			stat(t('usageRequests'), short(w.requests), fmt(w.requests), [
				reqRate !== null ? t('usageSuccess', { value: reqRate }) : '', t('usageFailedCount', { n: fmt(reqFail) }),
			].filter(Boolean).join(' · ')),
			stat(t('usageTokens'), short(tokenTotal(w)), fmt(tokenTotal(w)),
				t('usageSplit', { input: short(inTok), output: short(Number(w.tokens && w.tokens.output) || 0) })),
			stat(t('usageCache'), cacheHit === null ? '—' : cacheHit + '%', fmt(cacheTok), t('usageCacheRead', { n: short(cacheTok) })));
		const cell = (value, title, className) => h('span', { role: 'cell', className: 'dcp-plat__num' + (className ? ' ' + className : ''), title }, value);
		const platformList = platforms.length === 0 ? h('div', { className: 'dcp-empty' }, t('usageEmpty'))
			: h('div', { role: 'table', 'aria-label': t('usageByPlatform') },
				h('div', { className: 'dcp-plat__row dcp-plat__row--head', role: 'row' },
					h('span', { role: 'columnheader' }, t('usagePlatform')),
					...[['usageRequests'], ['usageTokensShort'], ['usageCreditsShort', 'dcp-plat__credits'], ['healthRate']].map(([k, extra]) =>
						h('span', { key: k, role: 'columnheader', className: 'dcp-plat__num' + (extra ? ' ' + extra : '') }, t(k)))),
				...shownPlatforms.map((p) => {
					const reqs = Number(p.requests) || 0;
					const models = Array.isArray(p.models) ? p.models.filter(Boolean).slice(0, 3).map((m) => String(m.name)).join(' · ') : '';
					const sharePct = (Number(w.requests) || 0) > 0 ? Math.round((reqs / (Number(w.requests) || 1)) * 100) : 0;
					const servedN = Number(p.served) || 0;
					const failedN = Number(p.failed) || 0;
					const okRate = (servedN + failedN) > 0 ? Math.round((servedN / (servedN + failedN)) * 100) : null;
					return h('div', { key: p.key, className: 'dcp-plat__row', role: 'row' },
						h('span', { role: 'cell', className: 'dcp-plat__name', title: String(p.displayName || p.key) }, String(p.displayName || p.key)),
						cell(short(reqs), fmt(reqs)),
						cell(short(tokenTotal(p)), fmt(tokenTotal(p))),
						cell(short(Number(p.credits) || 0), fmt(Number(p.credits) || 0), 'dcp-plat__credits'),
						cell(okRate === null ? '—' : okRate + '%', t('healthCount', { ok: fmt(servedN), total: fmt(servedN + failedN) }),
							okRate === null || okRate >= 95 ? '' : (okRate >= 70 ? 'dcp-warn' : 'dcp-err')),
						h('span', { className: 'dcp-plat__bar', title: t('usageShare', { value: sharePct }) },
							h('span', { className: 'dcp-plat__fill', style: { display: 'block', width: pct(reqs, maxPlat) + '%' } })),
						models ? h('span', { className: 'dcp-plat__models', title: models }, t('usageTopModels') + ' ' + models) : null);
				}));
		return { w, rangeShort, statsGrid, creditsInflated, platformList, idleCount };
		}, [hasDay, doc, win, showIdle, props.currentCredits, t, fmt, pct, short]);
		const trendMeta = memo(() => {
		if (!hasDay) return { trend: [], peakTrendReqs: 0 };
		const trend = Array.isArray(doc.trend) ? doc.trend.filter(Boolean) : [];
		return { trend, peakTrendReqs: trend.reduce((m, d) => Math.max(m, Number(d.requests) || 0), 0) };
		}, [hasDay, doc && doc.trend]);
		const retryButton = () => h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: props.busy, onClick: props.reload }, props.busy ? t('refreshing') : t('retry'));
		const retryStatus = props.retrying ? h('div', { className: 'dcp-live', role: 'status' }, t('usageRetrying')) : null;
		if (!hasDay) {
			if (retryStatus) return h('div', null, retryStatus, poolPendingRows(t));
			if (!props.failed && doc === undefined) return poolPendingRows(t);
			return h('div', { className: 'dcp-empty' }, t('usageFailed'), h('div', { style: { marginTop: '10px' } }, retryButton()));
		}
		const labels = { day: 'usageDay', week: 'usageWeek', month: 'usageMonth', all: 'usageAll' };
		const { w, rangeShort, statsGrid, creditsInflated, platformList, idleCount } = bodyMemo;
		const { trend, peakTrendReqs } = trendMeta;
		const readout = d => t('trendReadout', { date: String(d.date).slice(5), requests: fmt(d.requests), credits: fmt(d.credits) });
		const leave = d => setHoveredDay((cur) => (cur && cur.date === d.date ? null : cur));
		return h('div', { className: 'dcp-usage' },
			retryStatus,
			props.failed ? h('div', { className: 'dcp-live dcp-live--err', role: 'status', style: { margin: '0 0 16px' } }, h('span', null, t('usageFailed')), retryButton()) : null,
			forecastEl,
			h('div', { className: 'dcp-usage__bar' },
				h('div', { className: 'dcp-segs', role: 'group' }, ...Object.keys(labels).map((k) => h('button', {
					key: k, type: 'button', className: k === win ? 'dcp-seg dcp-seg--on' : 'dcp-seg',
					'aria-pressed': k === win ? 'true' : 'false', onClick: () => setWin(k),
				}, t(labels[k])))),
				h('span', { className: 'dcp-usage__range', title: t('usageRange') + ' ' + String(w.from) + ' ～ ' + String(w.to) + ' · ' + String(doc.timezone) }, rangeShort)),
			statsGrid,
			creditsInflated ? h('div', { className: 'dcp-usage__warn' }, t('usageWarn')) : null,
			h('section', { className: 'dcp-sec' },
				h('div', { className: 'dcp-sec__head' }, h('h3', { className: 'dcp-sec__title' }, t('usageByPlatform')),
					idleCount > 0 ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end', 'aria-pressed': showIdle ? 'true' : 'false', onClick: () => setShowIdle((v) => !v) },
						showIdle ? t('hideIdle') : t('showIdle', { count: idleCount })) : null),
				platformList),
			h('section', { className: 'dcp-sec' },
				h('div', { className: 'dcp-sec__head' }, h('h3', { className: 'dcp-sec__title' }, t('usageTrend')),
					h('span', { className: 'dcp-usage__trend-readout' }, hoveredDay ? readout(hoveredDay) : (peakTrendReqs > 0 ? t('trendPeak', { value: fmt(peakTrendReqs) }) : ''))),
				h('div', { className: 'dcp-usage__trend' }, ...trend.map((d) => {
					const reqs = Number(d.requests) || 0;
					return h('button', {
						key: d.date, type: 'button',
						className: hoveredDay && hoveredDay.date === d.date ? 'dcp-usage__trend-col dcp-usage__trend-col--active' : 'dcp-usage__trend-col',
						'aria-label': readout(d),
						onMouseEnter: () => setHoveredDay(d), onMouseLeave: () => leave(d),
						onFocus: () => setHoveredDay(d), onBlur: () => leave(d),
					}, reqs > 0 ? h('div', { className: 'dcp-usage__trend-bar', style: { height: Math.max(4, Math.round((reqs / Math.max(1, peakTrendReqs)) * 100)) + '%' } }) : null);
				})),
				h('div', { className: 'dcp-usage__trend-labels' },
					h('span', null, trend.length > 0 ? String(trend[0].date).slice(5) : ''),
					h('span', null, trend.length > 0 ? String(trend[trend.length - 1].date).slice(5) : ''))),
			healthEl,
			h('div', { className: 'dcp-usage__foot' }, t('usageLedger', { n: String((doc.ledger && doc.ledger.days) || 0) }) + ' · ' + t('usageNote')));
		}
