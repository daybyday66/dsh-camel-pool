		// countedRoutes 已剔除重复钱包、故障和过期快照，券内金额兼容 remaining / remain。
		// TODO(dsh): 迁入余额到期条、积分包分组与券样式；验收共享钱包仅计一次、折叠券明细和 UTC+8 到期提示。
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
