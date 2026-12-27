		// ——— ux-v37：池浮层里直接「添加路由」——把各家已有的浏览器登录流接到这里 ———
		const AUTH_PATH = '/plugins/dsh-connect/auth';
		const LOGIN_POLL_MS = 2000;
		const LOGIN_GIVE_UP_MS = 15 * 60 * 1000;

		function loginSpec(channel, options, signal) {
			const readLogin = path => getJson(path, 15000, signal);
			const startLogin = (path, body) => postJson(path, body, 30000, {}, signal);
			if (channel === undefined || channel === null) return undefined;
			const rebind = options !== undefined && options !== null && options.rebind === true;
			const id = String(channel.id || '');
			if (channel.kind === 'workbuddy') {
				const n = id.slice('workbuddy'.length) || '1';
				const base = '/plugins/dsh-workbuddy-connect/' + n + '/login';
				return {
					start: () => startLogin(base + '/start', {}).then((b) => {
						if (!b || b.ok !== true || typeof b.authUrl !== 'string' || b.authUrl === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.authUrl, ticket: String(b.state || '') };
					}),
					poll: (sess) => readLogin(base + '/poll?state=' + encodeURIComponent(sess.ticket)).then((b) => {
						const status = (b && typeof b.status === 'string') ? b.status : '';
						if (status === 'signed-in') return { done: true, account: String((b && (b.nickname || b.uid)) || '') };
						if (status === 'expired' || status === 'unknown' || status === 'invalid') return { done: true, error: status };
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'trae') {
				const suffix = id === 'trae' ? '' : id.slice('trae'.length);
				const path = '/plugins/dsh-trae-connect' + (suffix === '' ? '' : '/' + suffix) + '/login';
				const wanted = String(channel.userId || '');
				return {
					start: () => startLogin(path, (rebind || wanted === '') ? { action: 'start' } : { action: 'start', expectUserId: wanted }).then((b) => {
						if (!b || b.state !== 'ok' || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && (b.message || b.state)) || 'login-start-failed'));
						return { url: b.url, ticket: '' };
					}),
					poll: () => readLogin(path).then((b) => {
						const login = (b && b.login) || {};
						if (login.state === 'done') {
							const cred = (login.result && login.result.credential) || {};
							const nm = (cred.account && cred.account.username) || '';
							return { done: true, account: String(nm || cred.userId || ''), userId: String(cred.userId || '') };
						}
						if (login.state === 'failed') return { done: true, error: String((login.result && login.result.message) || login.message || 'failed') };
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'codearts') {
				const path = '/plugins/dsh-pool/codearts-oauth';
				return {
					start: () => startLogin(path, { action: 'start' }).then((b) => {
						if (!b || b.ok === false || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.url, ticket: '', since: Date.now() };
					}),
					poll: (sess) => readLogin(path).then((b) => {
						const recent = (b && b.login && Array.isArray(b.login.recent)) ? b.login.recent : [];
						const last = recent.length > 0 ? recent[recent.length - 1] : undefined;
						if (last && Number(last.at) >= Number(sess.since)) {
							if (last.status === 'done') return { done: true, account: String(last.account || '') };
							return { done: true, error: String(last.message || last.status || 'failed') };
						}
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'doubao') {
				const loginPath = '/plugins/dsh-connect/doubao/login';
				const statusPath = '/plugins/dsh-connect/doubao/status';
				return {
					start: () => startLogin(loginPath, { action: 'start' }).then((b) => {
						if (!b || b.state === 'failed' || (b.error !== undefined && b.error !== '')) {
							throw new Error(String((b && b.error) || 'doubao-login-start-failed'));
						}
						return {
							url: String((b && b.url) || ''),
							ticket: '',
							skipWindowOpen: true,
							signedIn: b.signedIn === true,
							account: String((b && b.account) || ''),
						};
					}),
					poll: (sess) => {
						if (sess && sess.signedIn === true) {
							return Promise.resolve({ done: true, account: sess.account || '豆包工作' });
						}
						return readLogin(statusPath).then((b) => {
							if (b && b.status === 'signed-in') return { done: true, account: String(b.account || '豆包工作') };
							return { done: false };
						});
					},
				};
			}
			return undefined;
		}

		// A login belongs to one selected account. Retire the timer and the
		// in-flight read together when the user changes platform or leaves.
		function useRouteLogin(page, feedback, addReload, addSay, setAddBusy, writeLock) {
			const { t, st, view } = page;
			const { panelAlive, later, cancelLater } = feedback;
			const pending = react.useRef(null);
			const timer = react.useRef(null);
			const cancel = () => {
				pending.current?.abort();
				pending.current = null;
				if (timer.current !== null) cancelLater(timer.current);
				timer.current = null;
			};
			const cancelLogin = () => {
				if (!pending.current) return;
				cancel();
				setAddBusy('');
			};
			react.useEffect(() => {
				if (view !== 'overview' && pending.current) {
					cancelLogin();
					addSay(false, t('addLoginCancelled'));
				}
			}, [view]);
			react.useEffect(() => cancel, []);
			const addLogin = (channel, options) => {
				if (pending.current || writeLock.current) return;
				const ctrl = new AbortController();
				const spec = loginSpec(channel, options, ctrl.signal);
				if (spec === undefined) { addSay(false, t('addNoBrowserLogin')); return; }
				pending.current = ctrl;
				const retired = () => !panelAlive.current || pending.current !== ctrl;
				const finish = () => { pending.current = null; setAddBusy(''); };
				const busyKey = (options !== undefined && options !== null && options.rebind === true ? 'rebind:' : 'login:') + String(channel.id);
				setAddBusy(busyKey);
				addSay(true, t('addWaiting'));
				spec.start().then((sess) => {
					if (retired()) return;
					if (sess && sess.skipWindowOpen !== true && typeof sess.url === 'string' && sess.url !== '') {
						let opened = null;
						try { opened = window.open(sess.url, '_blank', 'noopener'); } catch (e) {}
						if (!opened) addSay(false, '浏览器拦截了登录弹窗，请允许弹窗或手动打开：' + sess.url);
					}
					const deadline = Date.now() + LOGIN_GIVE_UP_MS;
					let pollFails = 0;
					const tick = () => {
						if (retired()) return;
						if (Date.now() > deadline) { finish(); addSay(false, t('addTimeout')); return; }
						spec.poll(sess).then((r) => {
							if (retired()) return;
							pollFails = 0;
							if (r.done !== true) { timer.current = later(tick, LOGIN_POLL_MS); return; }
							finish();
							if (r.error !== undefined && r.error !== '') { addSay(false, t('addLoginFailed', { error: netText(r.error, t) })); void addReload(); return; }
							addSay(true, t('addLoginDone', { name: String(r.account || channel.id) }));
							void st.reload();
							void addReload();
							[1500, 5000].forEach((ms) => later(() => { if (panelAlive.current === true) void st.reload(); }, ms));
						}, (err) => {
							if (retired()) return;
							pollFails += 1;
							const msg = String((err && err.message) || err || '');
							if (/\bHTTP (?:401|403|404)\b/.test(msg) || pollFails >= 8) {
								finish();
								addSay(false, t('addLoginFailed', { error: errMsg(err, t, 15000) }));
								return;
							}
							timer.current = later(tick, LOGIN_POLL_MS);
						});
					};
					timer.current = later(tick, LOGIN_POLL_MS);
				}).catch((e) => { if (!retired()) { finish(); addSay(false, errMsg(e, t, 30000)); } });
			};
			return { addLogin, cancelLogin, loginPending: pending };
		}
