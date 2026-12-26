		// TODO(dsh): 按协议细化端口、IPv6 和粘贴错误提示，补保存失败重试与 380px 表单排版。
		function PoolRouteProxySettings({ t, settingsPath }) {
			const h = react.createElement;
			const [rows, setRows] = react.useState([]);
			const [busy, setBusy] = react.useState(false);
			const [message, setMessage] = react.useState('');
			const request = react.useRef(null);
			async function submit(patch) {
				request.current?.abort();
				const ctrl = new AbortController();
				request.current = ctrl;
				const timer = setTimeout(() => ctrl.abort(), 15000);
				setBusy(true);
				setMessage('');
				try {
					const res = await fetch(settingsPath + (patch ? '' : '?section=routeProxies'), {
						method: patch ? 'POST' : 'GET', credentials: 'same-origin', signal: ctrl.signal,
						headers: patch ? { 'content-type': 'application/json' } : {},
						body: patch ? JSON.stringify({ routeProxy: patch }) : undefined,
					});
					const doc = await res.json();
					if (!res.ok) throw new Error(doc.error || String(res.status));
					if (request.current !== ctrl) return;
					if (patch) {
						setRows(list => list.map(row => row.id === patch.id ? doc.routeProxies.find(r => r.id === patch.id) || row : row));
						setMessage(t('prefSaved'));
					} else setRows(doc.routeProxies);
				} catch (error) {
					if (request.current === ctrl) setMessage(patch ? t('prefSaveFailed', { error: error.message }) : t('prefReadFailed'));
				} finally {
					clearTimeout(timer);
					if (request.current === ctrl) setBusy(false);
				}
			}
			react.useEffect(() => {
				void submit();
				return () => { request.current?.abort(); request.current = null; };
			}, [settingsPath]);
			if (!rows.length && !message) return null;
			return h('section', { className: 'dcp-sec' },
				h('h3', { className: 'dcp-sec__title' }, t('proxyTitle')),
				rows.map(({ id, displayName, proxyMode, proxyUrl }) => {
					const change = fields => {
						setMessage('');
						setRows(list => list.map(row => row.id === id ? { ...row, ...fields } : row));
					};
					return h('div', { key: id, className: 'dcp-pref' },
						h('label', null, displayName || id, ' ',
							h('select', { value: proxyMode, disabled: busy, onChange: e => change({ proxyMode: e.target.value }) },
								h('option', { value: 'inherit' }, t('proxyInherit')),
								h('option', { value: 'direct' }, t('proxyDirect')),
								h('option', { value: 'custom' }, t('proxyCustom')))),
						proxyMode === 'custom' && h('input', { type: 'url', value: proxyUrl || '', disabled: busy,
							'aria-label': t('proxyCustom'), placeholder: 'socks5://127.0.0.1:1080', onChange: e => change({ proxyUrl: e.target.value }) }),
						h('button', { type: 'button', className: 'dcp-btn', disabled: busy,
							onClick: () => void submit({ id, proxyMode, proxyUrl: proxyMode === 'custom' ? proxyUrl : undefined }) }, t('proxySave')));
				}),
				message && h('div', { role: 'status' }, message));
		}
