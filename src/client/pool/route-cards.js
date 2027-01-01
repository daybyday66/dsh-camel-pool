		// 同一时刻更新冷却栏和卡片，只让显示秒数的组件重绘。
		const countdownTicks = new Set();
		let countdownClock = null;
		function stopTick(tick) {
			countdownTicks.delete(tick);
			if (!countdownTicks.size && countdownClock !== null) {
				clearInterval(countdownClock);
				countdownClock = null;
			}
		}
		function BreakerCountdown(props) {
			const leftMs = Number(props.leftMs) || 0;
			const fetchedAt = Number(props.fetchedAt) || 0;
			const onZero = props.onZero;
			const remaining = (now, base) => Math.max(0, Math.ceil((leftMs - Math.max(0, now - base)) / 1000));
			const [sec, setSec] = react.useState(() => {
				const now = Date.now();
				return remaining(now, fetchedAt > 0 ? fetchedAt : now);
			});
			react.useEffect(() => {
				const now = Date.now();
				const base = fetchedAt > 0 ? fetchedAt : now;
				const initial = remaining(now, base);
				setSec(initial);
				if (initial <= 0) return undefined;
				const tick = current => {
					const next = remaining(current, base);
					setSec(next);
					if (next === 0) {
						stopTick(tick);
						if (typeof onZero === 'function') onZero();
					}
				};
				countdownTicks.add(tick);
				if (countdownClock === null) {
					countdownClock = setInterval(() => {
						if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
						const tNow = Date.now();
						for (const update of countdownTicks) update(tNow);
					}, 1000);
				}
				return () => stopTick(tick);
			}, [leftMs, fetchedAt, onZero]);
			const minutes = Math.ceil(sec / 60);
			const duration = sec >= 3600 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
				: sec > 60 ? Math.floor(sec / 60) + 'm ' + sec % 60 + 's' : sec + 's';
			if (props.format) return sec <= 60 ? props.format('breakerLeft', { sec }) : props.format('breakerPause', { duration });
			return react.createElement('span', { className: 'dcp-warn' }, String(props.kind || '') + ' ' + duration);
		}

		function poolPageData(page) {
			const { t, st, doc, broken } = page;
			const total = doc === undefined ? undefined : Number(doc.credits && doc.credits.total);
			const accounts = doc === undefined ? [] : (Array.isArray(doc.credits && doc.credits.accounts) ? doc.credits.accounts : []);
			const routes = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.routes) ? doc.pool.routes.filter(r => typeof r?.key === 'string' && r.key) : []);
			// 旧版宿主没有 includedInTotal，沿用其原有展示口径。
			const countedRoutes = routes.filter(countedRoute);
			const models = doc === undefined ? 0 : (Array.isArray(doc.models) ? doc.models.length : 0);
			const voucherFirst = (doc && doc.pool && doc.pool.voucherFirst) === true;
			const isOff = doc !== undefined && doc.active === false;
			const isStale = doc !== undefined && st.at > 0 && (Date.now() - st.at) > STALE_MS;
			const hasError = st.error !== '';
			const hasSynthetic = routes.some((r) => r && r.syntheticBalance === true && !r.fallbackReason);
			const emptyCredits = doc !== undefined && !hasSynthetic && !poolHasReading(doc, routes);
			const nowMs = Date.now();
			const accountRemain = a => Number(a?.remain ?? a?.remaining);
			const livePack = a => accountRemain(a) > 0 && !(toEpochMs(expiryRaw(a)) <= nowMs);
			const routeNameByKey = new Map(routes.map(r => [r.key, String(r.displayName || r.key)]));
			const mergeOn = (st.prefs && st.prefs.poolMergeModels) !== false;
			const showRoutesOn = (st.prefs && st.prefs.poolShowRoutes) === true;
			const boostOn = (st.prefs && st.prefs.poolAutoBoostEffort) === true;
			const gqLang = (function () { try { return String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase(); } catch { return ''; } })();
			const qt = (k, params) => {
				let out;
				try { out = t(k, params); } catch { out = undefined; }
				if (typeof out === 'string' && out !== k && out !== 'undefined' && out.indexOf('{') < 0) return out;
				const zhFirst = gqLang.indexOf('zh') === 0;
				const base = (zhFirst ? (zh[k] ?? en[k]) : (en[k] ?? zh[k])) ?? k;
				return String(base).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined) ? String(params[n]) : m);
			};
			const brokenByKey = new Map();
			for (const b of broken) { if (b && b.key) brokenByKey.set(String(b.key), b); }
			const breakerLabel = b => b?.reason === 'account-restricted' ? t('breakerRestricted')
				: b?.reason === 'rate-limit' ? t('breakerRate') : b?.kind === 'quota' ? t('breakerQuota') : b?.kind;
			const modelsByRoute = field => {
				const out = new Map();
				for (const model of Array.isArray(doc?.models) ? doc.models : []) {
					for (const item of Array.isArray(model?.[field]) ? model[field] : []) {
						if (!item?.key) continue;
						const names = out.get(item.key) || [];
						names.push(String(model.baseName || model.name || model.id));
						out.set(item.key, names);
					}
				}
				return out;
			};
			const deniedModels = modelsByRoute('accessDenied');
			const refusedModels = modelsByRoute('contentPaused');
			const brokenKeys = new Set(brokenByKey.keys());
			const fallbackByKey = new Map();
			const windowWaitByKey = new Map();
			for (const r of routes) {
				if (!r || !r.key) continue;
				const rk = String(r.key);
				if (r.fallbackReason) fallbackByKey.set(rk, r.fallbackReason);
				if (Number(r.windowWaitMs) > 0) windowWaitByKey.set(rk, Number(r.windowWaitMs));
			}
			const burningKeys = new Set();
			const balanceList = doc && doc.pool && Array.isArray(doc.pool.balance) ? doc.pool.balance : [];
			for (const item of balanceList) {
				if (item && typeof item.routeKey === 'string' && item.routeKey !== '') burningKeys.add(item.routeKey);
			}
			// 有可选模型且未报告异常的路由可能不提供余额。缺少读数不代表余额为零。
			const listedWithoutBalance = r => Number(r?.modelCount) > 0 && !r.fallbackReason && !r.signedOut && !r.creditsUnknown && !r.error;
			const filteredRoutes = routes.filter((r) => {
				const rem = routeRemaining(r);
				return (Number.isFinite(rem) ? rem > 0 : Number(r?.modelCount) > 0) ||
					Boolean(r && (r.balanceOwner || r.error || r.creditsUnknown || r.stale || r.syntheticBalance)) ||
					brokenKeys.has(String(r?.key)) || deniedModels.has(r?.key) || refusedModels.has(r?.key);
			});
			return {
				total, accounts, routes, countedRoutes, models, voucherFirst, isOff, isStale, hasError,
				hasSynthetic, emptyCredits, nowMs, accountRemain, livePack, routeNameByKey, mergeOn,
				showRoutesOn, boostOn, qt, brokenByKey, breakerLabel, deniedModels, refusedModels,
				brokenKeys, fallbackByKey, windowWaitByKey, burningKeys, listedWithoutBalance,
				filteredRoutes,
			};
		}

		function poolRouteCards(page, data, navigation, drawer, actions, overview) {
			const { t, st, view, doc } = page;
			const {
				accounts, routes, voucherFirst, nowMs, qt, brokenByKey, breakerLabel, deniedModels,
				refusedModels, brokenKeys, burningKeys, listedWithoutBalance, filteredRoutes,
			} = data;
			const {
				showAllRoutes, setShowAllRoutes, routeQuery, setRouteQuery, routeFilter, setRouteFilter,
				routeSearch, openRouteKey, setOpenRouteKey, routeButtons, openPackages, openModels,
			} = navigation;
			const { reloginTabOf, openReloginForRoute } = drawer;
			const { duMate, raccoon, brkBusy, onResetBreaker, caAlert } = actions;
			const { expSorted } = overview;
			const pendingRoute = r => r.error || r.creditsUnknown || r.stale || r.signedOut || r.identity?.deviceCollision ||
				brokenKeys.has(r.key) || deniedModels.has(r.key) || refusedModels.has(r.key) || (r.key === 'codearts' && caAlert) ||
				(r.key === 'dumate' && duMate) || (r.key === 'xiaohuanxiong' && raccoon);
			const { modelIndex, searchRoutes, visibleRoutes, hiddenRouteCount } = poolRouteSearch({
				routes, filteredRoutes, models: doc?.models, expSorted, pendingRoute, routeQuery, routeFilter, showAllRoutes,
			});
			const sameAccountKeys = (() => {
				const seen = new Map();
				for (const r of routes) {
					if (!r) continue;
					let group = r.balanceOwner;
					// 新宿主由汇总结果指定归属。仅兼容旧宿主的同号提示，不按读数猜测。
					if (!group && r.includedInTotal === undefined && typeof r.kind === 'string' && r.kind.trim()) {
						const raw = r.identity?.userId;
						const id = typeof raw === 'string' ? raw.trim() : Number.isSafeInteger(raw) ? String(raw) : '';
						if (id) group = JSON.stringify([r.kind.trim(), id]);
					}
					if (!group) continue;
					if (!seen.has(group)) seen.set(group, []);
					seen.get(group).push(String(r.key));
				}
				const dup = Object.create(null);
				for (const keys of seen.values()) if (keys.length > 1) for (const k of keys) dup[k] = keys;
				return dup;
			})();
			const routeRows = view !== 'overview' ? [] : visibleRoutes.slice().sort(byRank).map((r) => {
			const rKey = String((r && r.key) || '');
			const remain = routeRemaining(r);
			const hasNum = Number.isFinite(remain);
			const err = r && r.error;
			const cleanErr = err ? cleanErrorText(err) : '';
			// 连不上上游和「未登录」「不可用」是两回事：账号没问题，网络恢复后会自己好。
			const unreachable = Boolean(cleanErr) && netIssue(cleanErr) !== '';
			const authBroken = Boolean(cleanErr) && !unreachable && authIssue(cleanErr) !== '';
			const canRelogin = authBroken && reloginTabOf(r) !== '';
			const brk = brokenByKey.get(rKey);
			const blocked = deniedModels.get(rKey);
			const refused = refusedModels.get(rKey);
			const rank = routeRank(r);
			const isBurning = burningKeys.has(rKey) && rank > 0;
			const isBurnFirst = r && r.burnFirst === true;
			const bucketAt = toEpochMs(r.expiringAt);
			const hasToday = r.expiringToday !== false && Number(r.expiring) > 0 && bucketAt > nowMs &&
				bucketAt <= (Math.floor((nowMs + 28800000) / 86400000) + 1) * 86400000 - 28800000;
			const isRouteOpen = openRouteKey === rKey && rKey !== '';
			const unknownCredits = r?.creditsUnknown === true || r?.fallbackReason === 'unknown';
			const offline = r?.signedOut === true || r?.fallbackReason === 'offline';
			const low = hasNum && remain > 0 && remain < LOW_CREDIT;
			const totalN = Number(r && r.total);
			const expiry = expiryInfo(r, nowMs, qt);
			const policyText = r.expiryPolicy ? String(r.expiryPolicy) : '';
			const noteText = r.expiryNote ? String(r.expiryNote) : '';
			const packKey = r.balanceOwner || rKey;
			const hasPacks = accounts.some(a => a?.route === packKey);
			const showExpiry = !r.syntheticBalance && hasNum && remain > 0;
			// 来自上游的到期时间是常态，只有登记或估算的才注明来源。缺到期时间放到展开区说明。
			const expLabel = !showExpiry || !expiry ? '' : expiry.ms <= nowMs ? t('expiryPast')
				: [t('expiry', { time: creditClock(expiry.ms, true) }), expiry.amountText, r.expirySource === 'upstream' ? '' : expiry.source].filter(Boolean).join(' · ');
			const tag = (key, tone, text, title) => h('span', { key, className: 'dcp-tag' + (tone ? ' dcp-tag--' + tone : ''), title }, text);
			const tags = [
				isBurnFirst ? tag('bf', 'accent', t('burnFirstBadge')) : null,
				r && r.voucher === true ? tag('v', '', t('voucher')) : null,
				hasToday && !(expLabel && expiry.ms === bucketAt) ? tag('td', 'warn', t('burnToday', { value: fmt(r.expiring) }), creditClock(bucketAt) + ' UTC+8') : null,
				isBurning ? tag('bn', 'accent', t('burningNow')) : null,
				brk ? h('span', { key: 'bk', className: 'dcp-tag dcp-tag--warn', title: String(brk.kind || '') }, brk.kind === 'quota' ? breakerLabel(brk) + ' · ' : '', h(BreakerCountdown, { leftMs: brk.leftMs, fetchedAt: st.at, kind: breakerLabel(brk), format: t })) : null,
				!brk && Number(r?.windowWaitMs) > 0 ? h('span', { key: 'wl', className: 'dcp-tag dcp-tag--warn', title: t('windowLimit') }, t('windowLimit') + ' · ', h(BreakerCountdown, { leftMs: r.windowWaitMs, fetchedAt: st.at, kind: t('windowLimit'), format: t })) : null,
				blocked ? tag('denied', '', t('deniedModels', { count: blocked.length }), blocked.join(' / ')) : null,
				refused ? tag('refused', '', t('pausedModels', { count: refused.length }), refused.join(' / ')) : null,
				offline && !authBroken ? tag('off', 'warn', t('fallback_offline')) : null,
				unreachable ? (r.stale === true ? null : tag('er', 'warn', t('routeOffline'), cleanErr))
					: authBroken ? tag('er', 'err', t('routeAuthExpired'), cleanErr)
					: cleanErr ? tag('er', 'err', t('routeError'), cleanErr) : (unknownCredits ? tag('uk', '', t('routeCreditsUnknown'), t('routeCreditsUnknownHint')) : (low ? tag('lw', 'warn', t('lowCredit')) : null)),
				sameAccountKeys[rKey] !== undefined
					? tag('sa', '', t(r.includedInTotal ? 'countedOnce' : 'sameAccount'), t('sameAccountHint', { keys: sameAccountKeys[rKey].join(' / ') })) : null,
				hasNum && r.includedInTotal === false ? tag('omit', '', t('excludedBalance')) : null,
				r && r.identity && r.identity.deviceCollision === true
					? tag('dc', 'err', t('deviceCollision'), t('deviceCollisionHint', { id: String((r && r.identity && r.identity.deviceId) || '') })) : null,
				r && r.stale === true ? tag('st', 'warn', t('routeStale', { time: shortClock(r.lastGoodAt) || '—' }), String((r && r.error) || '') || t('routeStaleHint')) : null,
			].filter(Boolean);
			const name = String((r && (r.displayName || r.key)) || '?');
			return h('div', { className: 'dcp-route-card', key: rKey },
				h('button', {
					type: 'button', className: 'dcp-route-card__top',
					ref: node => { if (node) routeButtons.current.set(rKey, node); else routeButtons.current.delete(rKey); },
					'aria-expanded': isRouteOpen ? 'true' : 'false',
					onClick: () => setOpenRouteKey((cur) => (cur === rKey ? '' : rKey)),
				},
				h('span', { className: 'dcp-seq ' + seqClass(rank), title: rank > 0 ? t('rankTitle', { n: rank }) : t('rankNone') }, rank > 0 ? String(rank) : '–'),
				h('span', { className: 'dcp-route-card__main' },
					h('span', { className: 'dcp-route-card__line' },
						h('span', { className: 'dcp-row__name', title: name }, name),
						hasNum ? h('span', {
							className: 'dcp-row__num',
							title: !r.syntheticBalance && Number.isFinite(totalN) && totalN > 0
								? t('remainingPct', { value: Math.round(Math.max(0, Math.min(1000, (remain / totalN) * 1000))) / 10 + '%' }) + '（' + fmt(remain) + ' / ' + fmt(totalN) + '）'
								: undefined,
						}, fmt(remain), Number.isFinite(totalN) && totalN > 0 ? h('span', { className: 'dcp-row__of' }, ' / ' + fmt(totalN)) : null)
							: h('span', { className: 'dcp-row__num dcp-row__num--off' }, r?.syntheticBalance && !r.fallbackReason ? t('unlimitedQuota') : (listedWithoutBalance(r) ? t('routeNoReading') : '—'))),
					!r.syntheticBalance && hasNum && Number.isFinite(totalN) && totalN > 0 ? h('span', { className: 'dcp-route-card__bar', 'aria-hidden': 'true' },
						h('span', { className: 'dcp-route-card__barfill' + (low ? ' dcp-route-card__barfill--warn' : ''), style: { width: Math.max(0, Math.min(100, Math.round((remain / totalN) * 1000) / 10)) + '%' } })) : null,
					expLabel || tags.length > 0 ? h('span', { className: 'dcp-route-card__info' }, expLabel ? h('span', { className: expiry.urgent ? 'dcp-warn' : undefined, title: expiry.title }, expLabel) : null, ...tags) : null,
					cleanErr ? h('span', { className: 'dcp-route-card__error' + (unreachable ? ' dcp-warn' : ''), title: cleanErr }, unreachable ? t('routeOfflineText', { reason: netText(cleanErr, t) }) : (authBroken ? t('routeAuthExpiredText') : cleanErr)) : null),
				chevron(isRouteOpen)),
				isRouteOpen ? h('div', { className: 'dcp-route-card__detail' },
					h('span', null, t('models', { count: Number(r && r.modelCount) || 0 })),
					Number(r && r.hiddenModelCount) > 0 ? h('span', null, t('routeHiddenModels', { count: Number(r.hiddenModelCount) })) : null,
					Array.isArray(r && r.droppedModels) && r.droppedModels.length > 0 ? h('span', { title: r.droppedModels.join(', ') }, t('routeDroppedModels', { count: r.droppedModels.length })) : null,
					h('span', null, t('routePriority', { p: Number(r && r.priority) || 0 })),
					Number(r?.avgHeaderMs) > 0 ? h('span', null, t('routeLatency', { ms: Math.round(Number(r.avgHeaderMs)) })) : null,
					h('span', { className: 'dcp-route-card__id' }, rKey),
					showExpiry && !expiry ? h('span', { className: 'dcp-route-card__wide' }, t('expiryUnknown')) : null,
					noteText ? h('span', { className: 'dcp-route-card__wide' }, noteText) : null,
					policyText ? h('span', { className: 'dcp-route-card__wide' }, policyText) : null,
					(doc?.pool?.supportsRouteRefresh === true || hasPacks || brk || canRelogin || modelIndex.has(rKey)) ? h('div', { className: 'dcp-route-card__actions' },
						canRelogin ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--solid',
							onClick: () => openReloginForRoute(r) }, t('routeRelogin')) : null,
						doc?.pool?.supportsRouteRefresh === true ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm',
							disabled: st.refreshingRoute === '*' || st.refreshingRoute === rKey,
							'aria-busy': st.refreshingRoute === rKey ? 'true' : 'false',
							onClick: () => void loadPool(true, rKey) }, st.refreshingRoute === rKey ? t('refreshing') : t('reloadRoute')) : null,
						modelIndex.has(rKey) ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => openModels(rKey) }, glyph(icons.models, 13), t('viewModels')) : null,
						hasPacks ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => openPackages(packKey) }, glyph(icons.packs, 13), t('viewPackages')) : null,
						brk ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: brkBusy !== '', onClick: () => void onResetBreaker(rKey) }, t('breakerClearOne')) : null) : null,
				) : null,
			);
			});
			const hasBurnFirst = Array.isArray(doc && doc.pool && doc.pool.burnFirst) && doc.pool.burnFirst.length > 0;
			const routesSec = poolRoutesSection({
				routes, visibleRoutes, routeRows, searchRoutes, hiddenRouteCount, showAllRoutes, setShowAllRoutes,
				routeSearch, routeQuery, setRouteQuery, routeFilter, setRouteFilter, hasBurnFirst, voucherFirst,
				t, glyph, icons,
			});
			return { routesSec };
		}
