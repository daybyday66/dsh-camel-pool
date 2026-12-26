		// TODO(dsh): 迁入偏好开关与保存反馈；验收保存失败能重试、偏好/积分包切换保留搜索和零余额筛选。
		function poolSettingsView({ t, glyph, icons, accountCount, showingPacks, setShowPackages, accountsSec, prefsSec, note }) {
			const h = react.createElement;
			const detailTabs = accountCount === 0 ? null : h('div', { className: 'dcp-segs dcp-detail__tabs', role: 'group', 'aria-label': t('tabDetail') },
				h('button', { type: 'button', className: 'dcp-seg' + (!showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': !showingPacks ? 'true' : 'false', onClick: () => setShowPackages(false) }, glyph(icons.detail, 14), t('prefTab')),
				h('button', { type: 'button', className: 'dcp-seg dcp-packages-tab' + (showingPacks ? ' dcp-seg--on' : ''),
					'aria-pressed': showingPacks ? 'true' : 'false', onClick: () => setShowPackages(true) }, glyph(icons.packs, 14), t('packsTab'),
					h('span', { className: 'dcp-result-count' }, String(accountCount))));
			return h(react.Fragment, null, detailTabs, showingPacks ? accountsSec : h('div', { className: 'dcp-prefs-grid' }, prefsSec), note);
		}
