		// 搜索结果与模型页共享同一个索引，路由异常判定由面板传入。
		// TODO(dsh): 迁入搜索栏、路由卡和模型库模板；验收 / 聚焦、Escape 清空、即将到期/需关注筛选和路由↔模型互跳。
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
