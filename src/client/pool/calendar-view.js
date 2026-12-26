		// TODO(dsh): 支持按临期档筛选和展开套餐，补深浅色分级样式并验收 380px 长名称与键盘焦点。
		function PoolCalendarView({ t, fmt, at }) {
			const h = react.createElement;
			const [data, setData] = react.useState(null);
			const [failed, setFailed] = react.useState(false);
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
			return h('section', { className: 'dcp-sec' },
				h('h3', { className: 'dcp-sec__title' }, t('calendarTotals')),
				h('p', null, '24h ' + fmt(totals.within24h) + ' · 7d ' + fmt(totals.within7d) + ' · 30d ' + fmt(totals.within30d)),
				data.days.length ? data.days.map(day => h('section', { key: day.date, className: 'dcp-sec' },
					h('h4', null, day.date + ' · ' + fmt(day.amount)),
					day.items.map((row, i) => h('div', { key: i, title: row.expiresAt },
						h('span', { className: 'dcp-tag' }, row.tier === 'later' ? t('calendarLater') : row.tier),
						' ' + [row.displayName, row.packageName, row.estimated && t('expiryEstimated'),
							row.amount == null ? '—' : fmt(row.amount)].filter(Boolean).join(' · ')))))
					: h('p', null, t('calendarEmpty')));
		}
