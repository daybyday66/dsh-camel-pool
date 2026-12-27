		// 自定义路由代理：按协议校验端口与 IPv6，粘贴自动清理，保存失败可重试，窄屏逐行堆叠。
		function PoolRouteProxySettings({ t, settingsPath }) {
			const h = react.createElement;
			const [rows, setRows] = react.useState([]);
			const [busy, setBusy] = react.useState(false);
			const [status, setStatus] = react.useState(null);
			const [pasted, setPasted] = react.useState({});
			const request = react.useRef(null);

			function proxyError(text) {
				const raw = typeof text === 'string' ? text.trim() : '';
				if (!raw) return 'proxyErrEmpty';
				if (raw.length > 2048) return 'proxyErrLong';
				if (raw.includes('\\')) return 'proxyErrPath';
				if (/\s/.test(raw)) return 'proxyErrSpace';
				const match = /^(https?|socks5):\/\/([^/?#]*)(.*)$/i.exec(raw);
				if (!match) return 'proxyErrScheme';
				if (raw.includes('@')) return 'proxyErrAuth';
				if (match[3] && match[3] !== '/') return 'proxyErrPath';
				const authority = match[2];
				let host = authority;
				let port = '';
				if (authority.startsWith('[')) {
					const end = authority.indexOf(']');
					if (end < 0) return 'proxyErrIpv6';
					host = authority.slice(0, end + 1);
					const tail = authority.slice(end + 1);
					if (tail && !tail.startsWith(':')) return 'proxyErrPort';
					port = tail.slice(1);
					if (!/^\[[0-9a-f:.]+\]$/i.test(host)) return 'proxyErrIpv6';
				} else {
					const index = authority.lastIndexOf(':');
					if (index >= 0) {
						host = authority.slice(0, index);
						port = authority.slice(index + 1);
					}
					if (host.includes(':')) return 'proxyErrIpv6';
				}
				if (!host) return 'proxyErrHost';
				if (authority.endsWith(':') || (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535))) return 'proxyErrPort';
				if (!port && match[1].toLowerCase() === 'socks5') return 'proxyErrSocksPort';
				try {
					if (!new URL(raw).hostname) return 'proxyErrHost';
				} catch {
					return /[\[\]]/.test(host) ? 'proxyErrIpv6' : 'proxyErrHost';
				}
				return '';
			}

			async function submit(patch) {
				request.current?.abort();
				const ctrl = new AbortController();
				request.current = ctrl;
				const timer = setTimeout(() => ctrl.abort(), 15000);
				setBusy(true);
				setStatus(null);
				try {
					const res = await fetch(settingsPath + (patch ? '' : '?section=routeProxies'), {
						method: patch ? 'POST' : 'GET', credentials: 'same-origin', signal: ctrl.signal,
						headers: patch ? { 'content-type': 'application/json' } : {},
						body: patch ? JSON.stringify({ routeProxy: patch }) : undefined,
					});
					const doc = await res.json();
					if (!res.ok) throw new Error(doc.message || doc.error || String(res.status));
					if (request.current !== ctrl) return;
					if (patch) {
						setRows(list => list.map(row => row.id === patch.id ? doc.routeProxies.find(r => r.id === patch.id) || row : row));
						setStatus({ kind: 'ok', text: t('prefSaved'), patch: null });
					} else setRows(doc.routeProxies);
				} catch (error) {
					if (request.current === ctrl) setStatus({ kind: 'err', text: patch ? t('prefSaveFailed', { error: error.message }) : t('prefReadFailed'), patch: patch || null });
				} finally {
					clearTimeout(timer);
					if (request.current === ctrl) setBusy(false);
				}
			}
			react.useEffect(() => {
				void submit();
				return () => { request.current?.abort(); request.current = null; };
			}, [settingsPath]);
			if (!rows.length && !status) return null;
			return h('section', { className: 'dcp-sec' },
				h('h3', { className: 'dcp-sec__title' }, t('proxyTitle')),
				rows.map(({ id, displayName, proxyMode, proxyUrl }) => {
					const errorKey = proxyMode === 'custom' ? proxyError(proxyUrl) : '';
					const showError = Boolean(errorKey);
					const hint = showError ? t(errorKey) : pasted[id];
					const name = displayName || id;
					const change = fields => {
						setStatus(null);
						setRows(list => list.map(row => row.id === id ? { ...row, ...fields } : row));
					};
					return h('div', { key: id, className: 'dcp-pref' },
						h('div', { className: 'dcp-pref__row' },
							h('label', { className: 'dcp-pref__name', htmlFor: 'dcp-proxy-mode-' + id, title: name }, name),
							h('select', { className: 'dcp-input dcp-pref__mode', value: proxyMode, disabled: busy,
								id: 'dcp-proxy-mode-' + id,
								onChange: e => { change({ proxyMode: e.target.value }); setPasted(state => ({ ...state, [id]: '' })); } },
								h('option', { value: 'inherit' }, t('proxyInherit')),
								h('option', { value: 'direct' }, t('proxyDirect')),
								h('option', { value: 'custom' }, t('proxyCustom')))),
						proxyMode === 'custom' && h('div', { className: 'dcp-pref__field' },
							h('input', { id: 'dcp-proxy-' + id, className: 'dcp-input', type: 'text', inputMode: 'url',
								spellCheck: false, autoComplete: 'off', value: proxyUrl || '', disabled: busy,
								'aria-label': name + ' · ' + t('proxyCustom'),
								'aria-invalid': showError ? 'true' : undefined,
								'aria-describedby': 'dcp-proxy-hint-' + id,
								placeholder: 'socks5://127.0.0.1:1080',
								onPaste: e => {
									const text = e.clipboardData?.getData('text');
									if (typeof text !== 'string') return;
									const cleaned = text.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
									if (cleaned === text) return;
									e.preventDefault();
									change({ proxyUrl: cleaned });
									setPasted(state => ({ ...state, [id]: t('proxyPasteCleaned') }));
								},
								onChange: e => {
									change({ proxyUrl: e.target.value });
									setPasted(state => ({ ...state, [id]: '' }));
								} }),
							h('div', { id: 'dcp-proxy-hint-' + id, className: 'dcp-pref__hint' + (showError ? ' dcp-pref__hint--err' : ''),
								role: showError ? 'alert' : undefined }, hint || t('proxyHint'))),
						h('div', { className: 'dcp-pref__actions' },
							h('button', { type: 'button', className: 'dcp-btn dcp-btn--solid',
								'aria-label': t('proxySave') + ' · ' + name, disabled: busy || Boolean(errorKey),
								onClick: () => void submit({ id, proxyMode, proxyUrl: proxyMode === 'custom' ? proxyUrl.trim() : undefined }) },
								busy ? t('proxySaving') : t('proxySave'))));
				}),
				status && h('div', { className: 'dcp-pref-feedback' + (status.kind === 'err' ? ' dcp-pref-feedback--err' : ''), role: 'status' },
					h('span', null, status.text),
					status.kind === 'err' && h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy,
						onClick: () => void submit(status.patch || undefined) }, t('proxyRetry'))));
		}
