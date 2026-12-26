		// TODO(dsh): 迁入签到按钮、确认和验证弹层；补测重复点击只领一次、待核对不计成功、卸载取消轮询。
		function poolCheckinReceipt({ lastCheckin, t, glyph, icons, chevron }) {
			if (!lastCheckin.length) return null;
			const h = react.createElement;
			const success = row => row.state === 'done' || row.state === 'claimed';
			const checkinIssuesCount = lastCheckin.filter(row => !success(row)).length;
			return h('details', { className: 'dcp-receipt' },
				h('summary', null, glyph(icons.checkin, 15), t('checkinDetails'),
					h('span', { className: 'dcp-tag ' + (checkinIssuesCount ? 'dcp-tag--warn' : 'dcp-tag--ok') },
						(lastCheckin.length - checkinIssuesCount) + ' / ' + lastCheckin.length), chevron(false)),
				lastCheckin.map(row => h('div', { className: 'dcp-receipt__row', key: row.id },
					h('span', null, row.displayName || row.id),
					h('span', { className: 'dcp-receipt__note' }, row.note || ''),
					h('span', { className: 'dcp-tag ' + (success(row) ? 'dcp-tag--ok' : 'dcp-tag--warn') },
						t('checkinState_' + String(row.state || 'failed').replace('-', '_'))))));
		}
