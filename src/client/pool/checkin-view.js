		function poolCheckinIssues(rows, sum, t) {
			const group = (key, field, ...states) => {
				if (!(sum[field] > 0)) return '';
				const names = rows.filter(x => x && states.includes(x.state))
					.map(x => String(x.displayName || x.id || '')).filter(Boolean).join('、');
				return t(key, { [field]: sum[field] }) + (names ? '（' + names + '）' : '');
			};
			return group('checkinSummaryManual', 'manual', 'manual')
				+ group('checkinSummaryUnavailable', 'unavailable', 'unavailable', 'signed-out')
				+ group('checkinSummaryFail', 'failed', 'failed');
		}

		function poolCheckinReceipt({ lastCheckin, t, glyph, icons, chevron }) {
			if (!lastCheckin.length) return null;
			const h = react.createElement;
			const success = row => row.state === 'done' || row.state === 'claimed';
			const checkinIssuesCount = lastCheckin.filter(row => !success(row)).length;
			return h('details', { className: 'dcp-receipt' },
				h('summary', { title: t('checkinDetailsHint') }, glyph(icons.checkin, 15), t('checkinDetails'),
					h('span', { className: 'dcp-tag ' + (checkinIssuesCount ? 'dcp-tag--warn' : 'dcp-tag--ok') },
						(lastCheckin.length - checkinIssuesCount) + ' / ' + lastCheckin.length), chevron(false)),
				lastCheckin.map(row => h('div', { className: 'dcp-receipt__row', key: row.id },
					h('span', null, row.displayName || row.id),
					h('span', { className: 'dcp-receipt__note', title: row.note || undefined }, row.note || ''),
					h('span', { className: 'dcp-tag ' + (success(row) ? 'dcp-tag--ok' : 'dcp-tag--warn') },
						t('checkinState_' + String(row.state || 'failed').replace('-', '_'))))));
		}

		function poolDuMateConfirmRow({ duMate, duMateBusy, claim, checkDuMate, attnRow, t }) {
			if (!duMate) return null;
			const h = react.createElement;
			const note = duMate.note || t('dumateHint');
			return attnRow('dumate-checkin', 'warn', 'DuMate', h('span', { style: { whiteSpace: 'normal' } }, note),
				h('span', { className: 'dcp-attn__actions' },
					duMate.canOpen ? h('button', {
						type: 'button', className: 'dcp-btn dcp-btn--sm',
						disabled: duMateBusy || claim === 'busy', onClick: () => void checkDuMate(true),
					}, t('dumateOpen')) : null,
					h('button', {
						type: 'button', className: 'dcp-btn dcp-btn--sm',
						disabled: duMateBusy || claim === 'busy', onClick: () => void checkDuMate(),
					}, t('dumateConfirm'))),
				note);
		}

		function poolRaccoonConfirmRow({ raccoon, claim, duMateBusy, onVerifyRaccoon, attnRow, t }) {
			if (!raccoon) return null;
			const h = react.createElement;
			const points = Number(raccoon.reward);
			const note = Number.isFinite(points) && points > 0 ? t('raccoonReward', { points }) : t('raccoonPending');
			return attnRow('raccoon-checkin', 'warn', t('addRaccoon'), h('span', { style: { whiteSpace: 'normal' } }, note),
				h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm',
					disabled: duMateBusy || claim === 'busy', onClick: () => void onVerifyRaccoon(),
				}, t('raccoonVerify')), note);
		}

		// 仅在用户点击签到或验证且领取预检成功时挂载。第三方 SDK 在不透明来源的 iframe
		// 中运行，不能读取宿主 DOM、凭据或挑战编号。只使用 SDK 返回的真实验证参数。
		function poolCreateRaccoonVerification({ checkinPath, fallbackT }) {
			const h = react.createElement;
			return function RaccoonVerification({ challenge, onVerified, t = fallbackT(), inline = false }) {
				const frame = react.useRef(null);
				const latest = react.useRef(onVerified);
				latest.current = onVerified;
				const [sending, setSending] = react.useState(false);
				react.useEffect(() => {
					const ctrl = new AbortController();
					let submitted = false;
					let stopped = false;
					const end = result => {
						if (stopped) return;
						stopped = true;
						latest.current(result);
					};
					let timer = setTimeout(() => end(), 15000);
					const receive = async e => {
						if (stopped || submitted || e.origin !== 'null' || !frame.current ||
							e.source !== frame.current.contentWindow || e.data?.type !== 'camel-raccoon') return;
						if (e.data.event === 'error') return end();
						if (e.data.event === 'ready') {
							clearTimeout(timer);
							timer = setTimeout(() => end(), 100000);
							return;
						}
						const param = e.data.param;
						if (e.data.event !== 'verify' || typeof param !== 'string' || !param || param.length > 32768) return;
						if (challenge.beginSubmit && !challenge.beginSubmit()) return end();
						submitted = true;
						setSending(true);
						clearTimeout(timer);
						timer = setTimeout(() => ctrl.abort(), 26000);
						let result;
						try {
							const res = await fetch(checkinPath + '/xiaohuanxiong', {
								method: 'POST', credentials: 'same-origin', signal: ctrl.signal,
								headers: { 'content-type': 'application/json', 'x-camel-interactive': '1' },
								body: JSON.stringify({ action: 'complete', challengeId: challenge.challengeId, captchaParam: param }),
							});
							if (res.ok) result = await res.json();
						} catch { /* 网络中断后不自行重放领取 */ }
						if (stopped) return;
						const ok = result?.state === 'claimed' || result?.state === 'done';
						frame.current?.contentWindow?.postMessage({ type: 'camel-result', ok }, '*');
						end(result);
					};
					window.addEventListener('message', receive);
					return () => {
						stopped = true;
						clearTimeout(timer);
						ctrl.abort();
						window.removeEventListener('message', receive);
					};
				}, [challenge.challengeId]);
				return h('section', { className: 'dcp-verify', style: inline ? { position: 'relative', minHeight: 440 } : undefined, role: 'dialog', 'aria-label': t('verifyTitle') },
					h('div', { className: 'dcp-head' },
						h('strong', { className: 'dcp-head__title' }, t('verifyTitle')),
						h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: sending, onClick: () => onVerified() }, t('verifyCancel'))),
					h('div', { className: 'dcp-verify__hint', role: 'status' }, t(sending ? 'verifyPending' : 'verifyHint')),
					h('iframe', { ref: frame, title: t('verifyTitle'), sandbox: 'allow-scripts', referrerPolicy: 'no-referrer', src: '/plugins/dsh-connect/xiaohuanxiong/verify' }));
			};
		}
