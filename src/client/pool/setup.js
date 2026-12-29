		function setupGuide({ t, setup, channels, doc, tab, busy, retry, finish, showModels }) {
			if (!setup) return null;
			const issues = [];
			if (!setup.nodeOk || setup.sdkOk === false) issues.push(t('guideVersion'));
			if (setup.sdkOk == null) issues.push(t('guideUnknown'));
			if (!setup.running || !setup.llm) issues.push(t('guideHost'));
			if (!setup.settings || !setup.schema) issues.push(t('guideSettings'));
			if (!setup.enabled) issues.push(t('guideDisabled'));
			if (setup.missing?.length) issues.push(t('guideMissing', { names: setup.missing.join(', ') }));
			if (setup.desktop?.[tab] === false) issues.push(t('guideDesktop'));
			const selected = channels.filter(c => c.kind === tab);
			const api = setup.builtins?.find(c => c.id === tab);
			const keyBased = api || tab === 'custom';
			const candidates = api ? (api.mounted ? [api.id] : []) : selected.filter(c =>
				!c.disabled && setup.mounted?.includes(c.id) && (tab === 'custom' || c.state === 'signed-in')).map(c => c.id);
			const rows = (doc?.pool?.routes || []).filter(r => candidates.includes(api ? r.key : r.channelId || r.key));
			const active = rows.filter(r => !r.signedOut && r.fallbackReason !== 'offline' && r.fallbackReason !== 'empty');
			const keys = active.map(r => r.key);
			const models = (doc?.models || []).filter(m => m.routes?.some(id => keys.includes(id)));
			if (rows.length && !active.length) issues.push(t('guideUnavailable'));
			const ready = setup.enabled && setup.running && setup.llm && models.length > 0;
			const account = candidates.length ? t(keyBased ? 'guideLocal' : 'guideSigned')
				: selected.length && selected.every(c => c.disabled) ? t('guideOff') : t('guideLogin');
			const line = (num, label, detail, done) => h('div', { className: 'dcp-setup__step' },
				h('span', { className: done ? 'dcp-setup__done' : 'dcp-setup__num' }, done ? '✓' : num),
				h('div', null, h('strong', null, label), h('div', { className: 'dcp-add__hint' }, detail)));
			return h('section', { className: 'dcp-setup', 'aria-label': t('guideTitle') },
				h('div', { className: 'dcp-setup__head' }, h('strong', null, t('guideTitle')),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy, onClick: retry }, t('guideRetry')),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: finish }, t('guideClose'))),
				line(1, t('guideCheck'), 'Node ' + setup.node + ' · DSH SDK ' + (setup.sdk || '—'), !issues.length),
				issues.length ? h('div', { role: 'status', className: 'dcp-add__msg dcp-add__msg--err' }, issues.join(' ')) : null,
				line(2, t('guideAdd'), account, candidates.length > 0),
				line(3, t('guideChat'), ready ? t('guideReady', { model: models[0].name || models[0].id }) : t('guideWait'), ready),
				ready ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: showModels }, t('guideModels')) : null);
		}
