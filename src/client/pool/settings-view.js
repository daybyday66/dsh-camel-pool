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

		function poolSettingsView({ t, glyph, icons, settingsPath, accountCount, showingPacks, setShowPackages, accountsSec, prefsSec, note }) {
			const h = react.createElement;
			const detailTabs = accountCount === 0 ? null : h('div', { className: 'dcp-segs dcp-detail__tabs', role: 'group', 'aria-label': t('tabDetail') },
				h('button', { type: 'button', className: 'dcp-seg' + (!showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': !showingPacks ? 'true' : 'false', onClick: () => setShowPackages(false) }, glyph(icons.detail, 14), t('prefTab')),
				h('button', { type: 'button', className: 'dcp-seg dcp-packages-tab' + (showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': showingPacks ? 'true' : 'false', onClick: () => setShowPackages(true) }, glyph(icons.packs, 14), t('packsTab'),
					h('span', { className: 'dcp-result-count' }, String(accountCount))));
			return h(react.Fragment, null, detailTabs, showingPacks ? accountsSec : h('div', { className: 'dcp-prefs-grid' }, prefsSec, h(PoolRouteProxySettings, { t, settingsPath })), note);
		}
