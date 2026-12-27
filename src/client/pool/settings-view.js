		function poolSwitchRow({ labelKey, shortKey, hintKey, on, onToggle, prefsReady, prefsBusy, t }) {
			const h = react.createElement;
			return h('button', {
				key: labelKey, type: 'button', className: 'dcp-switch dcp-switch--aux', onClick: onToggle,
				disabled: !prefsReady, 'aria-busy': prefsBusy ? 'true' : 'false', 'aria-pressed': on ? 'true' : 'false',
				title: t(hintKey),
				'aria-label': t(labelKey) + ': ' + (on ? t('autoCheckinOn') : t('autoCheckinOff')),
			},
			h('span', { className: 'dcp-switch__text' },
				h('span', { className: 'dcp-switch__label' }, t(labelKey)),
				h('span', { className: 'dcp-switch__hint' }, t(shortKey))),
			h('span', { className: on ? 'dcp-switch__track dcp-switch__track--on' : 'dcp-switch__track' },
				h('span', { className: 'dcp-switch__knob' })));
		}

		function poolPrefFeedback({ st, loadPrefs, retryLastPref, netText, t }) {
			const h = react.createElement;
			if (st.prefError && st.lastFailedPref) {
				const errLabel = typeof netText === 'function' ? netText(st.prefError, t) : st.prefError;
				return h('div', { className: 'dcp-pref-feedback dcp-pref-feedback--err', role: 'alert' },
					h('span', { title: st.prefError }, t('prefSaveFailed', { error: errLabel })),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: st.prefsBusy, onClick: () => void retryLastPref() }, t('retry')));
			}
			if (st.prefReadError) {
				return h('div', { className: 'dcp-pref-feedback dcp-pref-feedback--err', role: 'alert' },
					h('span', { title: st.prefReadError }, t('prefReadFailed')),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void loadPrefs() }, t('retry')));
			}
			if (st.prefsBusy || st.prefSaved || !st.prefs) {
				return h('div', { className: 'dcp-pref-feedback', role: 'status' },
					st.prefsBusy ? t('prefSaving') : (st.prefSaved ? t('prefSaved') : t('loading')));
			}
			return null;
		}

		function poolPrefsSections({ prefGroups, prefFeedback, t }) {
			const h = react.createElement;
			return prefGroups.map(([titleKey, ...rows], i) => h('section', { className: 'dcp-sec', key: titleKey },
				h('div', { className: 'dcp-sec__head' },
					h('h3', { className: 'dcp-sec__title' }, t(titleKey)),
					i === 0 ? prefFeedback : null),
				h('div', { className: 'dcp-preferences' }, rows)));
		}

		function poolSettingsView({ t, glyph, icons, settingsPath, drafts, accountCount, showingPacks, setShowPackages, accountsSec, prefsSec, note }) {
			const h = react.createElement;
			const detailTabs = accountCount === 0 ? null : h('div', { className: 'dcp-segs dcp-detail__tabs', role: 'group', 'aria-label': t('tabDetail') },
				h('button', { type: 'button', className: 'dcp-seg' + (!showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': !showingPacks ? 'true' : 'false', onClick: () => setShowPackages(false) }, glyph(icons.detail, 14), t('prefTab')),
				h('button', { type: 'button', className: 'dcp-seg dcp-packages-tab' + (showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': showingPacks ? 'true' : 'false', onClick: () => setShowPackages(true) }, glyph(icons.packs, 14), t('packsTab'),
					h('span', { className: 'dcp-result-count' }, String(accountCount))));
			return h(react.Fragment, null, detailTabs, showingPacks ? accountsSec : h('div', { className: 'dcp-prefs-grid' }, prefsSec, h(PoolRouteProxySettings, { t, settingsPath, drafts })), note);
		}

		function poolSettingsSections(page, data, navigation) {
			const { t, st, doc } = page;
			const { accounts, nowMs, accountRemain, livePack, routeNameByKey, mergeOn, showRoutesOn, boostOn } = data;
			const {
				expanded, setExpanded, hideZero, setHideZero, packageRoute, setPackageRoute, packageSearch,
				query, setQuery, showingPacks,
			} = navigation;
			const q = String(query || '').trim().toLowerCase();
			const matchingAccounts = !showingPacks ? [] : accounts.filter(a => (!packageRoute || a?.route === packageRoute) &&
				(!q || [a?.route, routeNameByKey.get(a?.route), accountPkgName(a)].join(' ').toLowerCase().includes(q)));
			const availablePacks = matchingAccounts.filter(livePack);
			const positiveCount = availablePacks.length;
			const filtered = hideZero ? availablePacks : matchingAccounts;
			const groupedAccounts = (() => {
			const byKey = new Map();
			const out = [];
			for (const a of filtered) {
			const ms = toEpochMs(expiryRaw(a));
			const key = JSON.stringify([a?.route, accountPkgName(a), ms]);
			let g = byKey.get(key);
			if (g === undefined) { g = { sample: a, count: 0, remain: 0, size: 0, hasSize: false, earliestMs: Number.isFinite(ms) ? ms : undefined }; byKey.set(key, g); out.push(g); }
			g.count += 1;
			const rem = accountRemain(a); if (Number.isFinite(rem)) g.remain += rem;
			const sz = Number(a && (a.size ?? a.total)); if (Number.isFinite(sz)) { g.size += sz; g.hasSize = true; }
			}
			return out.sort((a, b) => (a.earliestMs ?? Infinity) - (b.earliestMs ?? Infinity));
			})();
			const shown = expanded || q !== '' ? groupedAccounts : groupedAccounts.slice(0, COLLAPSED_COUNT);
			const autoOn = (st.prefs && st.prefs.autoCheckin) === true;
			const costOn = (st.prefs && st.prefs.poolCostFirst) === true;
			const voucherPrefOn = (st.prefs && st.prefs.poolVoucherFirst) === true;
			const poolOn = (st.prefs && st.prefs.poolEnabled) !== false;
			const burnOn = (st.prefs && st.prefs.poolBurnExpiringFirst) !== false;
			const prefsReady = st.prefs !== undefined && !st.prefsBusy;
			function auxSwitchRow(labelKey, shortKey, hintKey, on, onToggle) {
				return poolSwitchRow({ labelKey, shortKey, hintKey, on, onToggle, prefsReady, prefsBusy: st.prefsBusy, t });
			}
			const prefGroups = [
				['prefsGeneral',
					auxSwitchRow('poolEnabled', 'poolEnabledShort', 'poolEnabledHint', poolOn, () => void setPref('poolEnabled', !poolOn)),
					auxSwitchRow('autoCheckin', 'autoCheckinShort', 'autoCheckinHint', autoOn, () => void setAutoCheckin(!autoOn))],
				['prefsOrder',
					auxSwitchRow('burnExpiring', 'burnExpiringShort', 'burnExpiringHint', burnOn, () => void setPref('poolBurnExpiringFirst', !burnOn)),
					auxSwitchRow('voucherFirstPref', 'voucherFirstShort', 'voucherFirstHint', voucherPrefOn, () => void setPref('poolVoucherFirst', !voucherPrefOn))],
				['prefsModels',
					auxSwitchRow('mergeModels', 'mergeModelsShort', 'mergeModelsHint', mergeOn, () => void setPref('poolMergeModels', !mergeOn)),
					auxSwitchRow('costFirst', 'costFirstShort', 'costFirstHint', costOn, () => void setPref('poolCostFirst', !costOn)),
					auxSwitchRow('showRoutes', 'showRoutesShort', 'showRoutesHint', showRoutesOn, () => void setPref('poolShowRoutes', !showRoutesOn)),
					auxSwitchRow('autoBoost', 'autoBoostShort', 'autoBoostHint', boostOn, () => void setPref('poolAutoBoostEffort', !boostOn))],
			];
			// —— 设置与套餐页签 ——
			const prefFeedback = poolPrefFeedback({ st, loadPrefs, retryLastPref, netText, t });
			const prefsSec = poolPrefsSections({ prefGroups, prefFeedback, t });

			const accountsSec = poolAccountsSection({
				showingPacks, groupedAccounts, matchingAccounts, positiveCount, hideZero, setHideZero,
				shown, collapsedCount: COLLAPSED_COUNT, expanded, setExpanded, q, query, setQuery, packageSearch,
				packageRoute, setPackageRoute, routeNameByKey, cleanAccountLabel, accountPkgName,
				nowMs, shortClock, fmt, t, glyph, icons, closePath: CLOSE_PATH,
			});
			const note = doc === undefined ? null : h('div', { className: 'dcp-note' },
				t('patch', { patch: String(doc.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(st.at) }));
			return { prefsSec, accountsSec, note };
		}
