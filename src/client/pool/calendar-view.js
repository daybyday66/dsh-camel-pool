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
				const timer = setTimeout(() => controller.abort(), 30000);
				let active = true;
				fetch('/plugins/dsh-connect/calendar', { credentials: 'same-origin', signal })
					.then(res => res.ok ? res.json() : Promise.reject(new Error(String(res.status))))
					.then(doc => { if (active) { setData(doc); setFailed(false); } })
					.catch(() => { if (active) setFailed(true); })
					.finally(() => clearTimeout(timer));
				return () => { active = false; clearTimeout(timer); controller.abort(); };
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
