		function poolModelLibrary(page, feedback, data, navigation) {
			const { t, st, view, doc } = page;
			const { onCopyModelId } = feedback;
			const {
				hasError, nowMs, routeNameByKey, mergeOn, showRoutesOn, boostOn, brokenByKey, breakerLabel,
				fallbackByKey, windowWaitByKey,
			} = data;
			const {
				modelRoute, setModelRoute, modelSearch, libQuery, setLibQuery, libFilter, setLibFilter,
				libOpenId, setLibOpenId, jumpToRoute,
			} = navigation;
			const libModels = view === 'models' && Array.isArray(doc?.models) ? doc.models : [];
			const offerModels = libModels.filter(m => modelFreeNow(m, nowMs)).slice(0, 12);
			const offersList = offerModels.length === 0 || libQuery || modelRoute || libFilter !== 'all' ? null : h('div', { className: 'dcp-offers' },
				h('span', { className: 'dcp-offers__label' }, t('modelOffers')),
				offerModels.map((m, i) => {
					const left = freeLeft(m.freeUntil);
					const sub = left !== '' ? t('freeLeft', left) : (m.freeLabel ? String(m.freeLabel) : t('libFree'));
					return h('button', {
						type: 'button', onClick: () => { setLibQuery(String(m.id || m.name)); setLibOpenId(String(m.id || '')); },
						className: 'dcp-offers__chip', key: String((m && m.id) || '') + ':' + i,
						title: [m && m.freeLabel ? String(m.freeLabel) : '', m && m.freeUntil ? t('freeUntil', { time: clockIso(m.freeUntil) }) : ''].filter(Boolean).join(' · '),
					},
					h('span', null, String((m && (((!mergeOn || m.unmerged === true) ? (m.routeName || m.name) : m.name) || m.id)) || '?')),
					h('span', { className: 'dcp-offers__sub' }, sub));
				}),
			);
			// —— 模型库独立页签 ——
			const libQ = String(libQuery || '').trim().toLowerCase();
			const libFiltered = libModels.filter((m) => {
			if (!m) return false;
			if (modelRoute && !m.routes?.includes(modelRoute)) return false;
			if (libFilter === 'free' && !modelFreeNow(m, nowMs, modelRoute)) return false;
			if (libFilter === 'reasoning' && m.reasoning !== true) return false;
			if (libQ === '') return true;
			const hay = (String(m.baseName || '') + ' ' + String(m.name || '') + ' ' + String(m.id || '') + ' ' + (Array.isArray(m.channelLabels) ? m.channelLabels.join(' ') : '')).toLowerCase();
			return hay.includes(libQ) || (Array.isArray(m.routes) && m.routes.some(key =>
				[key, routeNameByKey.get(key)].join(' ').toLowerCase().includes(libQ)));
			});
			const latchesMap = (doc && doc.pool && doc.pool.latches && typeof doc.pool.latches === 'object') ? doc.pool.latches : {};
			const libraryRow = (m, i) => {
				const mId = String(m.id || '');
				const nm = String(m.baseName || m.name || mId || '?');
				const labels = Array.isArray(m.channelLabels) ? m.channelLabels : [];
				const cRoutes = Array.isArray(m.routes) ? m.routes : [];
				const deniedList = Array.isArray(m.accessDenied) ? m.accessDenied : [];
				const refusedList = Array.isArray(m.contentPaused) ? m.contentPaused : [];
				const limited = new Set([...deniedList, ...refusedList].map(item => item?.key).filter(Boolean)).size;
				const rateN = m.rate !== undefined ? Number(m.rate) : NaN;
				const free = modelFreeNow(m, nowMs, modelRoute);
				const isOpen = libOpenId === mId && mId !== '';
				const attempts = isOpen && Array.isArray(m.attemptOrder) ? m.attemptOrder : null;
				const shownRoutes = attempts ? attempts.concat(cRoutes.filter((k) => !attempts.includes(k))) : cRoutes;
				const activeLatch = mId && typeof latchesMap[mId] === 'string' ? latchesMap[mId] : '';
				const ctxK = Number(m.contextWindow) > 0 ? Math.round(Number(m.contextWindow) / 1000) : 0;
				const chips = !isOpen ? null : (shownRoutes.length > 0 ? shownRoutes : labels).map((rk, rkIdx) => {
					const rkStr = String(rk);
					// 旧宿主只提供合并结果，不能凭组级免费标记推断每条路由的价格。
					const routeFree = Array.isArray(m.freeRoutes) && modelFreeNow(m, nowMs, rkStr);
					const isLatch = activeLatch !== '' && rkStr === activeLatch;
					const breaker = brokenByKey.get(rkStr);
					const denied = deniedList.find(item => item?.key === rkStr);
					// 连续拒答的路由仍留在尝试顺序末尾，与已排除的冷却路由不同，所以保留编号。
					const refused = !denied && refusedList.find(item => item?.key === rkStr);
					const cooling = !!denied || (attempts ? rkIdx >= attempts.length : !!breaker);
					const prefix = attempts && !cooling ? '#' + (rkIdx + 1) + ' ' : '';
					const reason = fallbackByKey.get(rkStr);
					const winWait = !denied && !cooling ? (windowWaitByKey.get(rkStr) || 0) : 0;
					const state = denied ? t('modelDenied') : cooling ? (breaker?.reason ? breakerLabel(breaker) : t('libCooling'))
						: refused ? t('modelPaused') : (winWait > 0 ? t('windowLimit') : (reason ? t('fallback_' + reason) : ''));
					const pause = denied || (refused && !cooling ? refused : breaker);
					const go = routeNameByKey.has(rkStr);
					return h(go ? 'button' : 'span', {
						...(go ? { type: 'button', onClick: () => jumpToRoute(rkStr), title: t('routeJump', { name: routeNameByKey.get(rkStr) }) } : {}),
						key: rkStr + ':' + rkIdx,
						className: 'dcp-lib__chip' + (cooling || refused || reason || winWait > 0 ? ' dcp-lib__chip--off' : (isLatch ? ' dcp-lib__chip--latch' : '')) + (go ? ' dcp-lib__chip--go' : ''),
					}, prefix + (routeNameByKey.get(rkStr) || rkStr), routeFree ? ' · ' + t('libFree') : '', state ? ' · ' + state : '',
					(cooling || refused) && pause?.leftMs > 0 ? h(BreakerCountdown, { leftMs: pause.leftMs, fetchedAt: st.at }) : (winWait > 0 ? h(BreakerCountdown, { leftMs: winWait, fetchedAt: st.at }) : null),
					isLatch ? ' · ' + t('libLatch') : '');
				});
				return h('div', { className: 'dcp-lib__item', key: mId + ':' + i },
					h('div', { className: 'dcp-model-line' }, h('button', {
						type: 'button', className: 'dcp-lib__row', 'aria-expanded': isOpen ? 'true' : 'false',
						onClick: () => setLibOpenId((cur) => (cur === mId ? '' : mId)),
					},
					h('span', { className: 'dcp-lib__rank' }, String(i + 1)),
					h('div', { className: 'dcp-lib__main' },
						h('div', { className: 'dcp-lib__name', title: m.free && !free ? nm : String(m.routeName || nm) }, nm),
						(showRoutesOn || !mergeOn || m.unmerged === true) && labels.length > 0
							? h('div', { className: 'dcp-lib__src' }, labels.map(String).join(' · ')) : null),
					h('div', { className: 'dcp-lib__tags' },
						limited > 0 ? h('span', { className: 'dcp-tag dcp-tag--warn' }, t('libLimited', { count: limited })) : null,
						free ? h('span', { className: 'dcp-tag dcp-tag--ok' }, t('libFree')) : null,
						Number.isFinite(rateN) && rateN > 0 ? h('span', { className: 'dcp-lib__rate', title: t('rateTitle') }, t('rate', { value: fmt(rateN) })) : null),
					chevron(isOpen)),
					mId ? h('button', { type: 'button', className: 'dcp-iconbtn dcp-copy-id', title: t('modelIdCopy'),
						'aria-label': t('copyThis', { id: mId }), onClick: () => onCopyModelId(mId) }, glyph(icons.copy, 14)) : null),
					isOpen ? h('div', { className: 'dcp-lib__sub' },
						h('span', { className: 'dcp-lib__subhead' }, t(attempts ? 'libAttempt' : 'libRoutesDetail')),
						...chips,
						h('div', { className: 'dcp-lib__foot' },
							h('span', null, ctxK > 0 ? t('libCtx', { k: ctxK }) : ''),
							mId !== '' ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--mono', title: t('modelIdCopy'), onClick: () => onCopyModelId(mId) }, mId) : null)) : null,
				);
			};
			const librarySec = poolModelLibrarySection({
				doc, hasError, libModels, libFiltered, offersList, modelRoute, setModelRoute, routeNameByKey,
				boostOn, modelSearch, libQuery, setLibQuery, libFilter, setLibFilter, libraryRow,
				t, glyph, icons, closePath: CLOSE_PATH,
			});
			return { librarySec };
		}
