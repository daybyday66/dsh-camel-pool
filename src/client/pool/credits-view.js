		// countedRoutes 已剔除重复钱包、故障和过期快照，券内金额兼容 remaining / remain。
		function poolVoucherSummary({ countedRoutes, voucherOpen, setVoucherOpen, t, fmt, glyph, icons, chevron, clockIso, shortClock }) {
			const h = react.createElement;
			const voucherRoutes = countedRoutes.filter((r) => r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget))));
			if (!voucherRoutes.length) return null;
			const sum = key => voucherRoutes.reduce((total, route) => {
				const value = Number(route[key]);
				return Number.isFinite(value) ? total + value : total;
			}, 0);
			const voucherTotalRemain = sum('remaining');
			const voucherBudget = sum('maxBudget');
			const voucherSpend = sum('spend');
			const allCoupons = voucherRoutes.flatMap(r => Array.isArray(r.coupons) ? r.coupons.filter(Boolean) : []);
			const couponCount = allCoupons.length;
			let soonest = '';
			for (const { expiresSoonest } of voucherRoutes) {
				if (typeof expiresSoonest === 'string' && expiresSoonest && (!soonest || expiresSoonest < soonest)) soonest = expiresSoonest;
			}
			const singleCouponNo = couponCount === 1 ? String((allCoupons[0] && (allCoupons[0].no || allCoupons[0].id)) || '') : '';
			const voucherUsedPct = voucherBudget > 0 ? Math.max(0, Math.min(100, Math.round((voucherSpend / voucherBudget) * 100))) : 0;
			return h('div', { className: 'dcp-card dcp-voucher' },
				h('button', { type: 'button', className: 'dcp-card__head', 'aria-expanded': voucherOpen, onClick: () => setVoucherOpen(v => !v) },
					glyph(icons.voucher, 16),
					h('span', { className: 'dcp-card__title', title: singleCouponNo }, t('voucherBalance')),
					voucherBudget > 0 ? h('span', { className: 'dcp-meter', title: t('voucherSpend', { value: voucherUsedPct + '%' }) },
						h('span', { className: 'dcp-meter__fill', style: { width: (100 - voucherUsedPct) + '%' } })) : null,
					h('span', { className: 'dcp-card__value' }, fmt(voucherTotalRemain),
						voucherBudget > 0 ? h('span', { className: 'dcp-row__of' }, ' / ' + fmt(voucherBudget)) : null), chevron(voucherOpen)),
				voucherOpen ? h('div', { className: 'dcp-voucher__detail' },
				h('div', { className: 'dcp-card__sub', title: soonest !== '' ? clockIso(soonest) : '' }, [
					t('coupons', { count: couponCount }), t('voucherSpend', { value: fmt(voucherSpend) }), t('voucherBudget', { value: fmt(voucherBudget) }),
					soonest !== '' ? t('expiresSoonest', { time: shortClock(soonest) }) : '',
				].filter(Boolean).join(' · ')),
				couponCount > 1 ? allCoupons.map((c, j) => h('div', { className: 'dcp-card__row', key: String(j) },
					h('span', { className: 'dcp-card__rowname' }, String((c && (c.no || c.id || c.description)) || t('voucher'))),
					h('span', { className: 'dcp-row__num', title: c && c.expiryTime ? clockIso(c.expiryTime) : '' },
						fmt(c && (c.remaining ?? c.remain)) + (c && c.expiryTime ? ' · ' + shortClock(c.expiryTime) : '')))) : null) : null,
			);
		}

		function poolExpiryEntries({ countedRoutes, routeRemaining, expiryInfo, nowMs, qt }) {
			const expRoutes = countedRoutes.filter(r => !r.syntheticBalance && routeRemaining(r) > 0);
			const expSorted = expRoutes.map(r => ({ r, info: expiryInfo(r, nowMs, qt) }))
				.filter(x => x.info && x.info.ms > nowMs).sort((x, y) => x.info.ms - y.info.ms);
			return { expRoutes, expSorted, missing: expRoutes.length - expSorted.length };
		}

		function poolExpiryBar({ expRoutes, expSorted, missing, expOpen, setExpOpen, previewCount, jumpToRoute, nowMs, qt, t, glyph, icons }) {
			if (!expRoutes.length) return null;
			const h = react.createElement;
			const expVisible = expOpen ? expSorted : expSorted.slice(0, previewCount);
			const expHiddenCount = expSorted.length - previewCount;
			const expChips = expVisible.map(({ r, info }) => {
				const name = String(r.displayName || r.key);
				const time = creditClock(info.ms, true, nowMs);
				return h('button', {
					type: 'button', key: r.key, title: info.title, onClick: () => jumpToRoute(r.key),
					className: 'dcp-expbar__chip' + (info.urgent ? ' dcp-expbar__chip--soon' : ''),
					'aria-label': [qt('expiryJump', { name }), info.amountText, info.relative, time, info.source].filter(Boolean).join(' · '),
				},
				h('span', { className: 'dcp-expbar__name' }, name),
				info.amountText ? h('span', { className: 'dcp-expbar__amount' }, info.amountText) : null,
				h('span', { className: 'dcp-expbar__time' },
					h('span', { className: 'dcp-expbar__relative' }, info.relative),
					h('time', { dateTime: new Date(info.ms).toISOString() }, time),
					info.source ? h('span', null, info.source) : null));
			});
			return h('section', { className: 'dcp-sec', 'aria-label': qt('expiryTitle') },
				h('div', { className: 'dcp-sec__head' },
					h('h3', { className: 'dcp-sec__title' }, glyph(icons.time, 15), qt('expiryTitle')),
					h('span', { className: 'dcp-sec__note' }, qt('expiryZone') + (missing > 0 ? ' · ' + qt('expiryMissing', { count: missing }) : '')),
					expHiddenCount > 0 ? h('button', {
						type: 'button', className: 'dcp-expbar__toggle dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end',
						'aria-expanded': expOpen, onClick: () => setExpOpen(v => !v),
					}, expOpen ? t('showLess') : qt('expiryMore', { count: expHiddenCount })) : null),
				expChips);
		}

		function poolAccountsSection({
			showingPacks, groupedAccounts, matchingAccounts, positiveCount, hideZero, setHideZero,
			shown, collapsedCount, expanded, setExpanded, q, query, setQuery, packageSearch,
			packageRoute, setPackageRoute, routeNameByKey, cleanAccountLabel, accountPkgName,
			nowMs, shortClock, fmt, t, glyph, icons, closePath,
		}) {
			if (!showingPacks) return null;
			const h = react.createElement;
			return h('section', { className: 'dcp-sec' },
				h('div', { className: 'dcp-sec__head' },
					h('h3', { className: 'dcp-sec__title' }, t('accountsTitle')),
					h('span', { className: 'dcp-sec__note' }, t('packages', { count: groupedAccounts.length }) + ' · ' + t('expiryZone')),
					matchingAccounts.length > positiveCount ? react.createElement('button', {
						type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end', 'aria-pressed': hideZero ? 'true' : 'false',
						onClick: () => setHideZero((v) => !v),
					}, hideZero ? t('showZero', { count: matchingAccounts.length }) : t('hideZero', { count: positiveCount })) : null),
				h('div', { className: 'dcp-filterbar' },
					poolSearchBox({ ref: packageSearch, value: query, setValue: setQuery, label: t('searchPlaceholder'), t, glyph, icons }),
					packageRoute ? h('button', {
						type: 'button', className: 'dcp-btn dcp-btn--on',
						onClick: () => setPackageRoute(''), 'aria-label': t('clearFilter'), title: t('clearFilter'),
					}, routeNameByKey.get(packageRoute) || packageRoute, glyph(closePath, 10)) : null),
				groupedAccounts.length === 0 ? poolEmptySearch(t('noMatch'), () => { setQuery(''); setPackageRoute(''); setHideZero(false); }, t) : null,
				shown.length > 0 ? h('div', { className: 'dcp-pack-list' }, shown.map((g, i) => {
					const a = g.sample;
					const info = cleanAccountLabel(a, i);
					const isZero = (Number.isFinite(g.remain) && g.remain <= 0) || g.earliestMs <= nowMs;
					const expS = g.earliestMs === undefined ? '—' : (g.earliestMs <= nowMs ? t('expiryPast') + ' · ' : '') + shortClock(g.earliestMs);
					return h('div', {
						className: isZero ? 'dcp-row dcp-row--zero' : 'dcp-row',
						key: String((a && a.route) || '') + ':' + accountPkgName(a) + ':' + i,
						title: info.full + (g.count > 1 ? ' · ×' + g.count : ''),
					},
					info.badge ? h('span', { className: 'dcp-tag' }, routeNameByKey.get(a?.route) || info.badge) : null,
					h('span', { className: 'dcp-row__name' }, info.name),
					g.count > 1 ? h('span', { className: 'dcp-row__of' }, '×' + g.count) : null,
					h('span', { className: 'dcp-row__num' }, fmt(g.remain), g.hasSize ? h('span', { className: 'dcp-row__of' }, ' / ' + fmt(g.size)) : null),
					h('span', { className: 'dcp-expiry', title: g.earliestMs === undefined ? t('expiryUnknown') : creditClock(g.earliestMs) + ' UTC+8' }, expS));
				})) : null,
				q !== '' || groupedAccounts.length <= collapsedCount ? null : h('button', {
					type: 'button', className: 'dcp-more', 'aria-expanded': expanded ? 'true' : 'false', onClick: () => setExpanded(!expanded),
				}, expanded ? t('showLess') : t('showAll', { count: groupedAccounts.length })),
			);
		}
