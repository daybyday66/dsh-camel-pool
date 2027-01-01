		function errMsg(e, t, timeoutMs) {
		if (e && e.name === 'AbortError') return t ? t('reqTimeout', { sec: Math.round((timeoutMs || REQUEST_TIMEOUT_MS) / 1000) }) : 'Request timed out';
		return t ? netText(e, t) : String((e && e.message) || e || 'Error');
		}
		/** 断网和超时换成当前语言的说法，其余照原文。 */
		function netText(e, t) {
		const issue = netIssue(e);
		return issue ? t(issue === 'timeout' ? 'netTimeout' : 'netOffline') : String((e && e.message) || e || 'Error');
		}

		function fmt(value) {
		if (value === null || value === undefined || value === '') return '—';
		const n = Number(value);
		if (!Number.isFinite(n)) return '—';
		return n.toLocaleString('zh-CN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });
		}
		function clock(ms) {
		if (!Number.isFinite(ms) || ms <= 0) return '';
		try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return ''; }
		}
		function toEpochMs(v) {
			const s = typeof v === 'string' ? v.trim() : '';
			let ms;
			if (typeof v === 'number' || /^\d+(?:\.\d+)?$/.test(s)) {
				const n = Number(v);
				ms = n < 1e12 ? n * 1000 : n;
			} else {
				ms = Date.parse(/^\d{4}-\d\d-\d\d$/.test(s) ? s + 'T23:59:59.999+08:00' :
					/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(s) ? s.replace(' ', 'T') + '+08:00' : s);
			}
			return ms > 0 && ms < 253402271999999 ? ms : NaN;
		}
		function shortClock(v) {
			return creditClock(toEpochMs(v), true);
		}
		function expiryInfo(r, now, t) {
			const ms = toEpochMs(r?.expiry);
			if (!Number.isFinite(ms)) return null;
			const day = value => Math.floor((value + 28800000) / 86400000);
			const days = day(ms - 1) - day(now); // 零点整到期算在前一天
			const relative = ms <= now ? t('expiryPast') : days === 0 ? t('expiryToday') :
				days === 1 ? t('expiryTomorrow') : t('expiryDays', { n: days });
			const source = r.expiryEstimated ? t('expiryEstimated') : r.expirySource === 'operator-registry'
				? t('expiryManual') : r.expirySource === 'upstream' ? t('expiryActual') : '';
			const amount = r.expiryAmount ?? (ms === toEpochMs(r.expiringAt) ? r.expiring : undefined);
			const amountText = Number.isFinite(amount) && amount > 0 ? t('expiryAmount', { n: fmt(amount) }) : '';
			const title = [creditClock(ms) + ' UTC+8', source, r.expiryNote, r.expiryPolicy].filter(Boolean).join('\n');
			return { ms, relative, source, amountText, title, urgent: ms > now && ms - now <= 86400000 };
		}
		function ago(ms, t) {
		if (!Number.isFinite(ms) || ms <= 0) return '';
		const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
		if (s < 5) return t('justNow');
		if (s < 60) return t('secondsAgo', { n: s });
		if (s < 3600) return t('minutesAgo', { n: Math.floor(s / 60) });
		return t('hoursAgo', { n: Math.floor(s / 3600) });
		}
		function pct(value, max) {
		const v = Number(value), m = Number(max);
		if (!Number.isFinite(v) || !Number.isFinite(m) || m <= 0 || v <= 0) return 0;
		return Math.max(2, Math.min(100, Math.round(v / m * 100)));
		}

		function clockIso(v) {
		if (v === undefined || v === null || v === '') return '';
		const ms = toEpochMs(v);
		return Number.isFinite(ms) ? creditClock(ms) + ' UTC+8' : '';
		}
		function expiryRaw(a) {
		if (!a || typeof a !== 'object') return '';
		const raw = a.endTimeMs ?? a.endTime ?? a.expireAt ?? a.expiresAt ?? a.expiry ?? a.expireTime;
		if (raw === undefined || raw === null || raw === '') return '';
		return raw;
		}
		function accountPkgName(a) {
		if (!a || typeof a !== 'object') return '';
		return String(a.packageName || a.name || a.planName || a.label || '').trim();
		}
		function cleanAccountLabel(a, idx) {
		const r = String((a && a.route) || '').trim();
		const p = accountPkgName(a);
		const shortRoute = r.includes(':') ? r.split(':').pop() : r;
		return { badge: shortRoute, name: p || shortRoute || ('account ' + (idx + 1)), full: [r, p].filter(Boolean).join(' · ') };
		}
		// 刷新失败时面板仍保留上次快照。旧的免费标记不能越过活动截止时间。
		function modelFreeNow(model, now, routeKey) {
			return model?.free === true && (model.rate === undefined || model.rate === 0) &&
				(!routeKey || !Array.isArray(model.freeRoutes) || model.freeRoutes.includes(routeKey)) &&
				(!routeKey || !model.freeRouteEnds?.[routeKey] || now < toEpochMs(model.freeRouteEnds[routeKey])) &&
				(model.freeFrom === undefined || toEpochMs(model.freeFrom) <= now) &&
				(model.freeUntil === undefined || now < toEpochMs(model.freeUntil));
		}
		function freeLeft(v) {
		const ms = toEpochMs(v);
		if (!Number.isFinite(ms)) return '';
		const diff = ms - Date.now();
		if (diff <= 0) return '';
		return { d: Math.floor(diff / 86400000), h: Math.floor((diff % 86400000) / 3600000) };
		}

		function routeRemaining(r) {
			if (!r || r.signedOut || r.creditsUnknown || r.fallbackReason === 'unknown' || r.fallbackReason === 'offline' ||
				(!r.stale && (r.error || r.fallbackReason === 'error'))) return NaN;
			const raw = r.remaining;
			return raw == null || raw === '' ? NaN : Number(raw);
		}
		function countedRoute(r) {
			return r && r.includedInTotal !== false && !r.creditsUnknown && !r.error && !r.stale && !r.signedOut &&
				(!r.fallbackReason || r.fallbackReason === 'empty');
		}
		function poolHasReading(doc, routes) {
			const total = Number(doc?.credits?.total);
			return Number.isFinite(total) && (total !== 0 || doc?.credits?.accounts?.length > 0 ||
				routes.some(r => countedRoute(r) && Number.isFinite(routeRemaining(r))));
		}
