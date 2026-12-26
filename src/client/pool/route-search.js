		// 搜索结果与模型页共享同一个索引，路由异常判定由面板传入。
		function poolRouteSearch({ routes, filteredRoutes, models, expSorted, pendingRoute, routeQuery, routeFilter, showAllRoutes }) {
			const modelIndex = new Map();
			for (const m of Array.isArray(models) ? models : []) {
				for (const key of Array.isArray(m?.routes) ? m.routes : []) {
					if (!modelIndex.has(key)) modelIndex.set(key, []);
					modelIndex.get(key).push(m);
				}
			}
			const routeQ = routeQuery.trim().toLowerCase();
			const urgentKeys = new Set(expSorted.filter(item => item.info.urgent).map(item => item.r.key));
			const searchRoutes = !!routeQ || routeFilter !== 'all';
			const visibleRoutes = (showAllRoutes || searchRoutes ? routes : filteredRoutes).filter(r => {
				if (routeFilter === 'attention' && !pendingRoute(r)) return false;
				if (routeFilter === 'soon' && !urgentKeys.has(r.key)) return false;
				return !routeQ || [r.displayName, r.key, r.kind].join(' ').toLowerCase().includes(routeQ) ||
					modelIndex.get(r.key)?.some(m => [m.name, m.id, m.baseName].join(' ').toLowerCase().includes(routeQ));
			});
			const hiddenRouteCount = routes.length - filteredRoutes.length;
			return { modelIndex, searchRoutes, visibleRoutes, hiddenRouteCount };
		}

		function poolSearchBox({ ref, value, setValue, label, t, glyph, icons }) {
			const h = react.createElement;
			return h('label', { className: 'dcp-search', title: t('shortcutSearch') },
				glyph(icons.search, 15),
				h('input', {
					ref, className: 'dcp-input', type: 'search', value, placeholder: label, 'aria-label': label,
					'aria-keyshortcuts': '/', onChange: e => setValue(e.target.value),
				}),
				value ? null : h('kbd', { 'aria-hidden': 'true' }, '/'));
		}

		function poolEmptySearch(text, reset, t) {
			const h = react.createElement;
			return h('div', { className: 'dcp-empty' }, text,
				h('button', { className: 'dcp-btn dcp-btn--ghost dcp-btn--sm', type: 'button', onClick: reset }, t('resetFilters')));
		}

		function poolRoutesSection({
			routes, visibleRoutes, routeRows, searchRoutes, hiddenRouteCount, showAllRoutes, setShowAllRoutes,
			routeSearch, routeQuery, setRouteQuery, routeFilter, setRouteFilter, hasBurnFirst, voucherFirst,
			t, glyph, icons,
		}) {
			if (!routes.length) return null;
			const h = react.createElement;
			const resetRoutes = () => { setRouteQuery(''); setRouteFilter('all'); };
			return h('section', { className: 'dcp-sec dcp-routes' },
				h('div', { className: 'dcp-tools' },
					h('div', { className: 'dcp-sec__head' },
						h('h3', { className: 'dcp-sec__title' }, glyph(icons.routes, 15), t('routesTitle')),
						h('span', { className: 'dcp-result-count' }, searchRoutes ? visibleRoutes.length + ' / ' + routes.length : visibleRoutes.length),
						h('span', { className: 'dcp-sec__note', title: t('orderHint') },
							hasBurnFirst ? t('orderBurnFirst') : (voucherFirst ? t('orderVoucher') : t('orderCredits'))),
						hiddenRouteCount > 0 && !searchRoutes ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--ghost dcp-btn--sm dcp-btn--end', onClick: () => setShowAllRoutes((v) => !v) },
							showAllRoutes ? t('showLess') : t('showAll', { count: routes.length })) : null),
					h('div', { className: 'dcp-filterbar' },
						poolSearchBox({ ref: routeSearch, value: routeQuery, setValue: setRouteQuery, label: t('findRoute'), t, glyph, icons }),
						h('div', { className: 'dcp-segs', role: 'group', 'aria-label': t('routesTitle') },
							[['all', 'libFilterAll'], ['soon', 'routeSoon'], ['attention', 'routeAttention']].map(([key, label]) =>
								h('button', {
									key, type: 'button', 'aria-pressed': routeFilter === key,
									className: 'dcp-seg' + (routeFilter === key ? ' dcp-seg--on' : ''),
									onClick: () => setRouteFilter(key),
								}, t(label)))))),
				routeRows.length ? h('div', { className: 'dcp-list' }, routeRows) : searchRoutes ? poolEmptySearch(t('routeEmpty'), resetRoutes, t) : null,
			);
		}

		function poolModelLibrarySection({
			doc, hasError, libModels, libFiltered, offersList, modelRoute, setModelRoute, routeNameByKey,
			boostOn, modelSearch, libQuery, setLibQuery, libFilter, setLibFilter, libraryRow,
			t, glyph, icons, closePath,
		}) {
			const h = react.createElement;
			const resetModels = () => { setLibQuery(''); setLibFilter('all'); setModelRoute(''); };
			return h('section', { className: 'dcp-sec dcp-library' },
				h('div', { className: 'dcp-tools' },
					h('div', { className: 'dcp-sec__head' },
						h('h3', { className: 'dcp-sec__title' }, glyph(icons.models, 15), t('modelLibrary')),
						h('span', { className: 'dcp-result-count', title: t('libHint') }, libFiltered.length === libModels.length ? libModels.length : libFiltered.length + ' / ' + libModels.length),
						modelRoute ? h('button', {
							type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--on', onClick: () => setModelRoute(''),
							'aria-label': t('clearFilter'), title: t('clearFilter'),
						}, routeNameByKey.get(modelRoute) || modelRoute, glyph(closePath, 11)) : null,
						boostOn ? react.createElement('span', { className: 'dcp-lib__effort', title: t('autoBoostHint') }, t('effortAuto')) : null),
					libModels.length > 0 ? h('div', { className: 'dcp-filterbar' },
						poolSearchBox({ ref: modelSearch, value: libQuery, setValue: setLibQuery, label: t('libSearchPlaceholder'), t, glyph, icons }),
						h('div', { className: 'dcp-segs', role: 'group' },
							...[['all', 'libFilterAll'], ['free', 'libFilterFree'], ['reasoning', 'libFilterReasoning']].map(([fk, fl]) => h('button', {
								key: fk, type: 'button', 'aria-pressed': libFilter === fk ? 'true' : 'false',
								className: libFilter === fk ? 'dcp-seg dcp-seg--on' : 'dcp-seg',
								onClick: () => setLibFilter(fk),
							}, t(fl))))) : null),
				offersList,
				libModels.length === 0
					? h('div', { className: 'dcp-empty' }, doc === undefined ? (hasError ? t('unavailable') : t('loading')) : t('noModels'))
					: (libFiltered.length === 0 ? poolEmptySearch(t('noModelMatch'), resetModels, t) : h('div', { className: 'dcp-list' }, libFiltered.map(libraryRow))),
			);
		}

		function poolHandlePanelKeyDown(e, {
			view, addOpen, addToggle, routeQuery, setRouteQuery, libQuery, setLibQuery,
			showingPacks, query, setQuery, routeSearch, modelSearch, packageSearch,
			accountCount, setShowPackages, later, refreshAll,
		}) {
			if (!e || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
			const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : '';
			const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
			if (e.key === 'Escape' && addOpen && view === 'overview') {
				e.preventDefault();
				e.stopPropagation();
				addToggle();
				return;
			}
			if (e.key === 'Escape' && inField) {
				if (view === 'overview' && routeQuery) { e.preventDefault(); e.stopPropagation(); setRouteQuery(''); return; }
				if (view === 'models' && libQuery) { e.preventDefault(); e.stopPropagation(); setLibQuery(''); return; }
				if (view === 'detail' && showingPacks && query) { e.preventDefault(); e.stopPropagation(); setQuery(''); return; }
			}
			if (inField) return;
			if (e.key === '/') {
				const target = view === 'overview' ? routeSearch.current : (view === 'models' ? modelSearch.current : (view === 'detail' ? packageSearch.current : null));
				if (target) { e.preventDefault(); target.focus?.(); return; }
				if (view === 'detail' && !showingPacks && accountCount > 0) {
					e.preventDefault();
					setShowPackages(true);
					later(() => packageSearch.current?.focus?.({ preventScroll: true }), 0);
					return;
				}
			}
			if (e.key !== 'r' && e.key !== 'R') return;
			e.preventDefault();
			refreshAll();
		}
