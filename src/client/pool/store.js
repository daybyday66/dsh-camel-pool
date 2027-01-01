		// Only expose reads and actions. Requests, timers and subscription counts stay private.
		const {
			usePool, snapshotShared, loadPool, refreshDueBreakers, clearBreaker,
			observePoolPrefs, loadPrefs, setPref, setAutoCheckin, retryLastPref,
		} = (() => {
			/** 只认我们自己那份状态文档，脏数据一律不进 state。 */
			function isPoolDoc(v) {
				return v !== null && typeof v === 'object' && v.provider === 'dsh-pool' && v.credits != null && typeof v.credits === 'object' && !Array.isArray(v.credits);
			}

			// ---- 共享状态：侧栏与弹窗共用一份请求，避免双 fetch 与数字互相打架 ----
			let shared = { doc: undefined, at: 0, busy: false, error: '', prefs: undefined, prefsBusy: false, prefError: '', prefReadError: '', prefSaved: false, lastFailedPref: null };
			const listeners = new Set();
			const storeTimers = new Set();
			function storeLater(fn, ms) {
				const id = setTimeout(() => { storeTimers.delete(id); fn(); }, ms);
				storeTimers.add(id);
				return id;
			}
			function emit() { for (const fn of Array.from(listeners)) { try { fn(); } catch { /* 单个订阅者出错不影响其余 */ } } }
			function patch(next) { shared = Object.assign({}, shared, next); emit(); }

			let inFlight = null;
			let forcePending = false;
			const routeQueue = new Set();
			let activeRoute = '';
			let activeForce = false;
			let statusRead = null;
			let statusRetryTimer;
			let prefsRead = null;
			let prefsRetryTimer;
			const COLD_RETRY_DELAYS = [1500, 3500];
			function stopStatusRetry() {
				if (statusRetryTimer !== undefined) { clearTimeout(statusRetryTimer); statusRetryTimer = undefined; }
			}
			function stopPrefsRetry() {
				if (prefsRetryTimer !== undefined) { clearTimeout(prefsRetryTimer); prefsRetryTimer = undefined; }
			}
			let readers = 0;
			let prefWatchers = 0;
			let prefRevision = 0;
			// 冷却属于共享快照。切页或仅剩侧栏时，最近一次到期仍需从宿主取回新的尝试顺序。
			let breakerDeadline = 0;
			let breakerTimer = null;
			function cancelBreakerRefresh() {
				if (breakerTimer !== null) clearTimeout(breakerTimer);
				breakerTimer = null;
				breakerDeadline = 0;
				document.removeEventListener('visibilitychange', refreshDueBreakers);
			}
			function refreshDueBreakers() {
				if (!breakerDeadline || Date.now() < breakerDeadline) return;
				if (document.visibilityState === 'hidden') {
					document.addEventListener('visibilitychange', refreshDueBreakers);
					return;
				}
				cancelBreakerRefresh();
				void loadPool(false);
			}
			function scheduleBreakerRefresh() {
				cancelBreakerRefresh();
				if (!readers) return;
				let first = Infinity;
				const consider = items => {
					if (!Array.isArray(items)) return;
					for (const item of items) {
						const left = Number(item?.leftMs);
						if (left > 0 && left < first && left < 2147480000) first = left;
					}
				};
				consider(shared.doc?.pool?.broken);
				// 开始限免和额度重置时，旧快照可能连对应的模型都没有。
				const priceDelay = shared.doc?.pool?.nextPriceChangeAt - shared.at;
				if (priceDelay > 0 && priceDelay < 2147480000) first = Math.min(first, priceDelay);
				const routes = shared.doc?.pool?.routes;
				if (Array.isArray(routes)) {
					for (const r of routes) {
						const wLeft = Number(r?.windowWaitMs);
						if (wLeft > 0 && wLeft < first && wLeft < 2147480000) first = wLeft;
						if (!countedRoute(r) || r.syntheticBalance || !(routeRemaining(r) > 0)) continue;
						const left = toEpochMs(r.expiry) - shared.at;
						if (left > 0 && left < first && left < 2147480000) first = left;
					}
				}
				if (Array.isArray(shared.doc?.models)) {
					for (const model of shared.doc.models) {
						consider(model?.accessDenied);
						consider(model?.contentPaused);
						// 与冷却共用最近一次截止时间。响应仍是旧价格时，不再安排已过期的任务。
						if (model?.freeUntil === undefined || !modelFreeNow(model, shared.at)) continue;
						for (const end of [model.freeUntil, ...Object.values(model.freeRouteEnds || {})]) {
							const left = toEpochMs(end) - shared.at;
							if (left > 0 && left < first && left < 2147480000) first = left;
						}
					}
				}
				if (!Number.isFinite(first)) return;
				breakerDeadline = shared.at + first;
				// 概览倒计时可先通知，同一批到期只消费一次。没有挂载倒计时时由超时兜底。
				breakerTimer = setTimeout(refreshDueBreakers, Math.max(0, breakerDeadline - Date.now()) + 800);
			}
			// 侧栏、弹窗可同时挂载。只有最后一个读者离开才取消共享读取，写入仍等待服务端结果。
			function releaseReader() {
				if (--readers > 0) return;
				clearInterval(pollTimer);
				pollTimer = null;
				document.removeEventListener('visibilitychange', onPoolVisibility);
				cancelBreakerRefresh();
				stopStatusRetry();
				stopPrefsRetry();
				forcePending = false;
				routeQueue.clear();
				activeRoute = '';
				activeForce = false;
				statusRead?.abort();
				statusRead = null;
				inFlight = null;
				for (const id of storeTimers) clearTimeout(id);
				storeTimers.clear();
				if (!prefWatchers) {
					prefsRead?.abort();
					prefsRead = null;
				}
				patch({ busy: false, refreshingRoute: '', prefError: '', prefSaved: false, lastFailedPref: null });
			}
			function loadPool(force, routeKey, attempt = 0) {
				if (inFlight !== null) {
					// 定向请求按路由去重。全量强刷能覆盖所有待刷路由，普通轮询不能。
					if (force === true && !routeKey) {
						forcePending = true;
						routeQueue.clear();
					} else if (force === true && !forcePending && activeRoute !== routeKey && (!activeForce || activeRoute)) {
						routeQueue.add(routeKey);
					}
					return inFlight;
				}
				stopStatusRetry();
				const ctrl = new AbortController();
				statusRead = ctrl;
				activeRoute = routeKey || '';
				activeForce = force === true;
				const timeoutMs = REQUEST_TIMEOUT_MS + attempt * 6000;
				const url = POOL_STATUS_PATH + (force === true ? '?refresh=1' : '') +
					(routeKey ? '&route=' + encodeURIComponent(routeKey) : '');
				let retryScheduled = false;
				inFlight = Promise.resolve().then(async () => {
					if (statusRead !== ctrl) return;
					const v = await getJson(url, timeoutMs, ctrl.signal);
					if (!isPoolDoc(v)) {
						const err = new Error('unexpected payload');
						err.transient = false;
						throw err;
					}
					if (statusRead === ctrl) {
						const doc = routeKey && routeKey !== 'codearts' && shared.doc
							? { codearts: shared.doc.codearts, codeartsAuth: shared.doc.codeartsAuth, ...v } : v;
						patch({ doc, at: Date.now(), error: '' });
						scheduleBreakerRefresh();
					}
				}).catch((e) => {
					if (statusRead !== ctrl) return;
					const transient = e?.transient !== undefined ? e.transient === true : (e?.name === 'AbortError' || e instanceof TypeError || /abort|timeout|fetch/i.test(String(e?.message || '')));
					const canRetry = shared.doc === undefined && !routeKey && readers > 0 &&
						document.visibilityState !== 'hidden' && transient && attempt < COLD_RETRY_DELAYS.length;
					if (canRetry) {
						retryScheduled = true;
						statusRetryTimer = setTimeout(() => {
							statusRetryTimer = undefined;
							if (readers > 0 && document.visibilityState !== 'hidden' && shared.doc === undefined) {
								void loadPool(force, routeKey, attempt + 1);
							} else if (readers > 0) {
								patch({ busy: false, error: errMsg(e, null, timeoutMs) });
							}
						}, COLD_RETRY_DELAYS[attempt]);
						return;
					}
					patch({ error: errMsg(e, null, timeoutMs) });
				}).finally(() => {
					if (statusRead !== ctrl) return;
					statusRead = null;
					inFlight = null;
					activeRoute = '';
					activeForce = false;
					if (forcePending) { forcePending = false; return loadPool(true); }
					const next = routeQueue.values().next().value;
					if (next) { routeQueue.delete(next); return loadPool(true, next); }
					if (!retryScheduled) patch({ busy: false, refreshingRoute: '' });
				});
				patch({ busy: true, refreshingRoute: activeRoute || (activeForce ? '*' : ''), error: '' });
				return inFlight;
			}
			async function loadPrefs(attempt = 0) {
				if (prefsRead || shared.prefsBusy) return;
				stopPrefsRetry();
				const ctrl = new AbortController();
				prefsRead = ctrl;
				const timeoutMs = REQUEST_TIMEOUT_MS + attempt * 6000;
				try {
					const v = await getJson(POOL_SETTINGS_PATH, timeoutMs, ctrl.signal);
					if (!v || typeof v.autoCheckin !== 'boolean') {
						const err = new Error('unexpected payload');
						err.transient = false;
						throw err;
					}
					if (prefsRead === ctrl) patch({ prefs: v, prefReadError: '' });
				} catch (e) {
					if (prefsRead === ctrl) {
						const transient = e?.transient !== undefined ? e.transient === true : (e?.name === 'AbortError' || e instanceof TypeError || /abort|timeout|fetch/i.test(String(e?.message || '')));
						const canRetry = shared.prefs === undefined && !shared.prefsBusy && readers > 0 &&
							document.visibilityState !== 'hidden' && transient && attempt < COLD_RETRY_DELAYS.length;
						if (canRetry) {
							prefsRetryTimer = setTimeout(() => {
								prefsRetryTimer = undefined;
								if (readers > 0 && document.visibilityState !== 'hidden' && shared.prefs === undefined && !shared.prefsBusy) {
									void loadPrefs(attempt + 1);
								}
							}, COLD_RETRY_DELAYS[attempt]);
							return;
						}
						patch({ prefReadError: errMsg(e, null, timeoutMs) });
					}
				} finally {
					if (prefsRead === ctrl) prefsRead = null;
				}
			}
			async function updatePrefField(body, reloadAfter) {
				if (shared.prefsBusy || !shared.prefs) return;
				stopPrefsRetry();
				prefsRead?.abort();
				prefsRead = null;
				const revision = ++prefRevision;
				patch({ prefsBusy: true, prefError: '', prefReadError: '', prefSaved: false, lastFailedPref: null });
				try {
					const v = await postJson(POOL_SETTINGS_PATH, body, REQUEST_TIMEOUT_MS);
					const next = (v && typeof v.autoCheckin === 'boolean') ? v : Object.assign({}, shared.prefs, body);
					patch({ prefs: next, prefError: '', prefSaved: readers > 0, lastFailedPref: null });
					if (readers) storeLater(() => {
						if (revision === prefRevision && shared.prefSaved) patch({ prefSaved: false });
					}, 2200);
					if (reloadAfter && readers) storeLater(() => { void loadPool(false); }, 350);
				} catch (e) {
					if (readers) {
						patch({ prefError: errMsg(e, null, REQUEST_TIMEOUT_MS), lastFailedPref: { body, reloadAfter } });
					} else {
						patch({ prefs: undefined, lastFailedPref: null }); // 下次打开时重新读取实际值。
					}
				} finally {
					patch({ prefsBusy: false });
				}
			}
			function retryLastPref() {
				const last = shared.lastFailedPref;
				if (!last) return Promise.resolve();
				return updatePrefField(last.body, last.reloadAfter);
			}
			function setAutoCheckin(on) {
				return updatePrefField({ autoCheckin: on === true }, false);
			}
			function setPref(key, on) {
				return updatePrefField({ [key]: on === true }, true);
			}

			const subscribeShared = (fn) => {
				listeners.add(fn);
				return () => { listeners.delete(fn); };
			};
			const snapshotShared = () => shared;

			// The effort selector observes settings but never starts status polling.
			function observePoolPrefs(fn) {
				prefWatchers++;
				if (!shared.prefs) void loadPrefs();
				let previous = shared.prefs;
				const unsubscribe = subscribeShared(() => {
					if (previous === shared.prefs) return;
					previous = shared.prefs;
					fn();
				});
				return () => {
					unsubscribe();
					if (--prefWatchers === 0 && !readers) {
						prefsRead?.abort();
						prefsRead = null;
					}
				};
			}
			function usePool(live) {
				const snap = typeof react.useSyncExternalStore === 'function'
					? react.useSyncExternalStore(subscribeShared, snapshotShared, snapshotShared)
					: (() => {
						const [, bump] = react.useState(0);
						react.useEffect(() => subscribeShared(() => bump((v) => v + 1)), []);
						return shared;
					})();
				react.useEffect(() => acquireReader(live), [live]);
				return Object.assign({}, snap, { reload: () => {
					void loadPrefs();
					return loadPool(true);
				} });
			}

			let pollTimer = null;
			let lastVisibleAt = 0;
			function onPoolVisibility() {
				if (document.visibilityState === 'hidden') {
					if (statusRetryTimer !== undefined) {
						stopStatusRetry();
						patch({ busy: false, refreshingRoute: '' });
					}
					stopPrefsRetry();
					return;
				}
				if (document.visibilityState !== 'visible' || !readers) return;
				if (!shared.prefs) void loadPrefs();
				const now = Date.now();
				if (lastVisibleAt && now - lastVisibleAt < 15000 && shared.doc) return;
				lastVisibleAt = now;
				void loadPool(false);
			}
			function acquireReader(live) {
				if (++readers === 1) {
					ensureStyle();
					lastVisibleAt = 0;
					document.addEventListener('visibilitychange', onPoolVisibility);
					pollTimer = setInterval(() => {
						if (document.visibilityState !== 'hidden') void loadPool(false);
					}, POLL_MS);
					if (shared.doc) scheduleBreakerRefresh();
				}
				if (document.visibilityState !== 'hidden') {
					// A second reader joins the current fetch or its scheduled retry.
					// Only explicit reloads may queue a new forced read behind one.
					const stale = !shared.doc || Date.now() - shared.at >= (live ? 20000 : POLL_MS);
					if (stale && !inFlight && statusRetryTimer === undefined) void loadPool(live === true);
					if (!shared.prefs && prefsRetryTimer === undefined) void loadPrefs();
				}
				return releaseReader;
			}

			async function clearBreaker(routeKey) {
				const url = POOL_BREAKERS_PATH + (routeKey ? '?route=' + encodeURIComponent(routeKey) : '');
				const result = await poolRequest(url, { method: 'POST', timeoutMs: REQUEST_TIMEOUT_MS });
				if (readers) await loadPool(true);
				return result;
			}

			return {
				usePool, snapshotShared, loadPool, refreshDueBreakers, clearBreaker,
				observePoolPrefs, loadPrefs, setPref, setAutoCheckin, retryLastPref,
			};
		})();
