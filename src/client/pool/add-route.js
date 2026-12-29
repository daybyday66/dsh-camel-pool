		function useAddRoute(page, feedback) {
			const { t, st, setView } = page;
			const { panelAlive, later } = feedback;
			const addSection = react.useRef(null);
			const addButton = react.useRef(null);
			const listRead = react.useRef(null);
			const writeLock = react.useRef(false);
			const selection = react.useRef(0);
			react.useEffect(() => () => {
				listRead.current?.abort();
				listRead.current = null;
			}, []);
			const [addOpen, setAddOpen] = react.useState(false);
			const [addTab, setAddTab] = react.useState('workbuddy');
			const [addList, setAddList] = react.useState(undefined);
			const [addListBusy, setAddListBusy] = react.useState(false);
			const [addBusy, setAddBusy] = react.useState('');
			const [addNote, setAddNote] = react.useState(undefined);
			const [addDraft, setAddDraft] = react.useState({});
			const [addPat, setAddPat] = react.useState({});
			const [addCustom, setAddCustom] = react.useState({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
			const addSay = (ok, text) => { if (panelAlive.current === true) setAddNote({ ok: ok === true, text: String(text) }); };
			const addReload = () => {
				listRead.current?.abort();
				const ctrl = new AbortController();
				listRead.current = ctrl;
				const current = () => panelAlive.current && listRead.current === ctrl;
				setAddListBusy(true);
				return getJson(AUTH_PATH, 15000, ctrl.signal)
					.then((v) => { if (current() && v && Array.isArray(v.channels)) { setAddList(v); return v; } })
					.catch((e) => { if (current()) addSay(false, errMsg(e, t, 15000)); })
					.finally(() => { if (current()) { listRead.current = null; setAddListBusy(false); } });
			};
			const attempted = react.useRef(false);
			const dismissKey = 'dsh-camel-pool.setup.dismissed';
			react.useEffect(() => {
				if (attempted.current || addOpen || (!page.doc?.firstUse && !(!page.doc && /HTTP 404/.test(st.error || '')))) return;
				try { if (localStorage.getItem(dismissKey) === '1') return; } catch {}
				const revision = selection.current;
				void addReload().then(value => {
					if (!value?.setup || !panelAlive.current || selection.current !== revision) return;
					attempted.current = true;
					if (value.channels.some(c => c.configured || c.state === 'signed-in') ||
						value.setup.builtins?.some(c => c.mounted || c.local)) return;
					setAddOpen(true);
				});
			}, [page.doc?.firstUse, st.error]);
			const { addLogin, cancelLogin, loginPending } = useRouteLogin(page, feedback, addReload, addSay, setAddBusy, writeLock);
			const selectPlatform = tab => {
				if (tab !== addTab) {
					selection.current++;
					cancelLogin();
				}
				setAddTab(tab);
				setFieldError('');
				setAddNote(undefined);
			};
			const addToggle = () => {
				attempted.current = true;
				const next = addOpen !== true;
				if (!next) {
					try { localStorage.setItem(dismissKey, '1'); } catch {}
					setAddPat({});
					setAddCustom(prev => ({ ...prev, key: '' }));
				}
				setAddOpen(next);
				setAddNote(undefined);
				if (!next) {
					selection.current++;
					cancelLogin();
					listRead.current?.abort();
					listRead.current = null;
					setFieldError('');
					setAddListBusy(false);
				}
				if (next) {
					void addReload();
					later(() => {
						addSection.current?.scrollIntoView?.({ block: 'nearest' });
						addSection.current?.querySelector?.('[aria-selected="true"]')?.focus?.({ preventScroll: true });
					}, 0);
				} else addButton.current?.focus?.();
			};
			const reloginTabOf = (r) => {
				const k = String((r && r.kind) || '').toLowerCase();
				if (addPlatforms.some(([id]) => id === k)) return k;
				return '';
			};
			const openReloginForRoute = (r) => {
				const tab = reloginTabOf(r);
				if (!tab) return;
				setView('overview');
				selectPlatform(tab);
				setAddOpen(true);
				void addReload();
				later(() => {
					try {
						const el = typeof document !== 'undefined' ? document.querySelector('.dcp-add') : null;
						el?.scrollIntoView?.({ block: 'nearest' });
					} catch {}
				}, 0);
			};
			// Writes finish once even if the drawer is hidden. Retired selections
			// cannot replace a newer draft or its feedback.
			async function saveRoute(busy, submit, success, failure) {
				if (writeLock.current || loginPending.current) return;
				writeLock.current = true;
				const revision = selection.current;
				const current = () => panelAlive.current && revision === selection.current;
				setAddBusy(busy);
				try {
					const result = await submit();
					if (current()) success(result);
				} catch (error) {
					if (current()) {
						if (failure) failure(error);
						else addSay(false, errMsg(error, t, 30000));
					}
				} finally {
					writeLock.current = false;
					if (panelAlive.current) setAddBusy('');
				}
			}
			function saved(result, message) {
				const blocked = result?.restartRequired || result?.activation === 'dependency';
				addSay(!blocked, blocked ? t('guidePending') : message);
				void addReload();
				void st.reload();
			}
			const addCreateSlot = kind => {
				const id = String(addDraft[kind] ?? addNextId(kind)).trim();
				if (!id) return addSay(false, t('addNeedId'));
				void saveRoute('create:' + kind,
					() => postJson(AUTH_PATH, { op: 'create', kind, id, displayName: id }),
					result => saved(result, t('guideCreated', { id })));
			};
			const addSavePat = channel => {
				const id = String(channel.id);
				const value = String(addPat[id] ?? '').trim();
				if (!value) return addSay(false, t('addNeedPat'));
				void saveRoute('pat:' + id, () => postJson(AUTH_PATH, { channel: id, secret: value }), result => {
					saved(result, t('addPatSaved'));
					setAddPat(prev => prev[id] === addPat[id] ? { ...prev, [id]: '' } : prev);
				});
			};
			const [fieldError, setFieldError] = react.useState('');
			function customProblem(field, message) {
				setFieldError(field);
				addSay(false, t(message));
			}
			const addSubmitCustom = () => {
				const check = validateCustomRouteInput(addCustom);
				if (!check.ok) {
					const msgMap = { missing: 'addNeedCustom', 'invalid-id': 'addInvalidId', 'invalid-url': 'addInvalidUrl', 'invalid-models': 'addInvalidModels' };
					return customProblem(check.field, msgMap[check.code] || 'addNeedCustom');
				}
				const { id, baseUrl, models } = check;
				const key = String(addCustom.key || '').trim();
				const authless = addCustom.authless === true;
				if (!key && !authless) return customProblem('key', 'guideNeedKey');
				setFieldError('');
				setAddNote(undefined);
				let created = false;
				void saveRoute('custom', async () => {
					const result = await postJson(AUTH_PATH, { op: 'create', kind: 'custom', id, displayName: id, authless,
						baseUrl, apiPath: String(addCustom.apiPath || ''), models });
					created = true;
					return authless ? result : postJson(AUTH_PATH, { channel: id, secret: key });
				}, result => {
					saved(result, t('addCustomDone', { id }));
					setAddCustom(prev => prev === addCustom ? { id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' } : prev);
				}, error => {
					addSay(false, created ? t('addPartial', { id }) : errMsg(error, t, 30000));
					if (created) {
						setAddCustom(prev => ({ ...prev, key: '' }));
						void addReload();
					}
				});
			};
			const addChannels = (addList && Array.isArray(addList.channels)) ? addList.channels : [];
			const addOf = (kind) => addChannels.filter((c) => c && c.kind === kind);
			const addNextId = (kind) => {
				if (['lingxi', 'xiaohuanxiong', 'dumate', 'codearts', 'doubao'].includes(kind)) return kind;
				if (kind === 'workbuddy') {
					const n = Number(addList && addList.nextWorkbuddySlot);
					return 'workbuddy' + (Number.isFinite(n) && n > 0 ? n : addOf('workbuddy').length + 1);
				}
				if (kind === 'trae') {
					for (let i = 1; ; i += 1) { const id = i === 1 ? 'trae' : 'trae' + i; if (addOf('trae').every((c) => c.id !== id)) return id; }
				}
				if (kind === 'qoder') {
					for (let i = 1; ; i += 1) { const id = 'qoder' + i; if (addOf('qoder').every((c) => c.id !== id)) return id; }
				}
				return '';
			};
			const addSlotRow = (c) => {
				const busy = addBusy === 'login:' + String(c.id);
				const rebinding = addBusy === 'rebind:' + String(c.id);
				const unavailable = c.state === 'unavailable';
				const signedIn = c.state === 'signed-in';
				const canRebind = c.kind === 'trae' && unavailable !== true;
				return react.createElement('div', { className: 'dcp-add__slot', key: 'add-slot-' + String(c.id) },
					react.createElement('span', { className: 'dcp-add__name' }, String(c.displayName || c.id)),
					react.createElement('span', { className: 'dcp-add__acc' },
						signedIn
						? String(c.account || '') + (typeof c.userId === 'string' && c.userId !== '' ? ' · ' + c.userId.slice(-6) : '')
						: (unavailable ? t('addUnavailable') : t('addSignedOut')),
					),
					react.createElement('button', {
						type: 'button', className: 'dcp-btn dcp-btn--sm' + (signedIn ? '' : ' dcp-btn--solid'),
						disabled: busy || rebinding || unavailable, onClick: () => addLogin(c),
						title: unavailable ? t('addRestartHint', { id: String(c.id) }) : (typeof c.userId === 'string' && c.userId !== '' ? t('addKeepAccount', { id: c.userId }) : ''),
					}, busy ? t('addLoggingIn') : (signedIn ? t('addRelogin') : t('addLogin'))),
					canRebind ? react.createElement('button', {
						type: 'button', className: 'dcp-btn dcp-btn--sm',
						disabled: busy || rebinding, onClick: () => addLogin(c, { rebind: true }),
						title: t('addRebindHint'),
					}, rebinding ? t('addLoggingIn') : t('addRebind')) : null,
				);
			};
			const addPatForm = (c) => {
				const busy = addBusy === 'pat:' + String(c.id);
				return react.createElement('div', { className: 'dcp-add__form', key: 'add-pat-' + String(c.id) },
					react.createElement('div', { className: 'dcp-add__slot' },
						react.createElement('span', { className: 'dcp-add__name' }, String(c.displayName || c.id)),
						react.createElement('span', { className: 'dcp-add__acc' }, c.state === 'signed-in' ? String(c.account || '') : t('addSignedOut')),
					),
					react.createElement('div', { className: 'dcp-add__row' },
						react.createElement('input', {
							className: 'dcp-input', type: 'password', autoComplete: 'off', 'aria-label': t('addPatLabel'), placeholder: t('addPatLabel'),
							value: addPat[c.id] === undefined ? '' : addPat[c.id],
							onChange: (e) => setAddPat(Object.assign({}, addPat, { [c.id]: e.target.value })),
						}),
						react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy, onClick: () => addSavePat(c) }, busy ? t('addCreating') : t('addPatSave')),
					),
				);
			};
			const addNewSlot = (kind) => react.createElement('div', { className: 'dcp-add__row' },
				react.createElement('input', {
					className: 'dcp-input', placeholder: t('addSlotId'),
					value: addDraft[kind] === undefined ? addNextId(kind) : addDraft[kind],
					onChange: (e) => setAddDraft(Object.assign({}, addDraft, { [kind]: e.target.value })),
				}),
				react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: addBusy === 'create:' + kind, onClick: () => addCreateSlot(kind) }, addBusy === 'create:' + kind ? t('addCreating') : t('addNewSlot')),
			);
			const addField = (key, placeholder, extraProps) => react.createElement(key === 'models' ? 'textarea' : 'input', Object.assign({
				className: key === 'models' ? 'dcp-input dcp-model-list' : 'dcp-input', placeholder,
				'aria-label': placeholder, 'aria-invalid': fieldError === key ? 'true' : undefined,
				disabled: addBusy === 'custom',
				value: addCustom[key] === undefined ? '' : addCustom[key],
				onChange: (e) => {
					const value = e.target.value;
					if (fieldError === key) { setFieldError(''); setAddNote(undefined); }
					setAddCustom(prev => Object.assign({}, prev, { [key]: value }));
				},
			}, extraProps || {}));
			const addCustomForm = react.createElement('div', { className: 'dcp-add__form' },
				addField('id', t('addCustomId')),
				addField('baseUrl', t('addCustomBase')),
				addField('apiPath', t('addCustomPath')),
				addField('models', t('addCustomModels')),
				addCustom.authless ? null : addField('key', t('addCustomKey'), { type: 'password', autoComplete: 'off' }),
				h('label', { className: 'dcp-add__hint' }, h('input', {
					type: 'checkbox', checked: Boolean(addCustom.authless), disabled: addBusy === 'custom',
					onChange: e => { const authless = e.target.checked; setAddCustom(prev => ({ ...prev, authless, key: '' })); setFieldError(''); setAddNote(undefined); },
				}), t('guideAnon')),
				react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--solid', disabled: addBusy === 'custom', onClick: addSubmitCustom }, addBusy === 'custom' ? t('addCreating') : t('addCustomSubmit')),
			);
			const setup = addList?.setup;
			function keyForm(id, label, builtin, replace) {
				const submit = () => {
					const secret = (addPat[id] || '').trim();
					if (!secret) return addSay(false, t('guideNeedKey'));
					void saveRoute('save:' + id, () => postJson(AUTH_PATH, {
						...(builtin ? { op: 'builtin', replace } : {}), channel: id, secret,
					}), result => {
						setAddPat(prev => ({ ...prev, [id]: '' }));
						saved(result, t('guideSaved'));
					});
				};
				return h('div', { className: 'dcp-add__row', key: 'key-' + id },
					h('input', { type: 'password', autoComplete: 'off', 'aria-label': label, className: 'dcp-input',
						placeholder: label, value: addPat[id] || '', disabled: Boolean(addBusy),
						onChange: e => { const value = e.target.value; setAddPat(prev => ({ ...prev, [id]: value })); } }),
					h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: Boolean(addBusy), onClick: submit },
						t(replace ? 'guideReplace' : 'guideSave')));
			}
			function singleton() {
				const channel = addOf(addTab)[0];
				const hint = { lingxi: 'guideWps', xiaohuanxiong: 'guideRaccoon', dumate: 'guideDu' }[addTab];
				const info = text => h('div', { className: 'dcp-add__hint' }, t(text));
				return h('div', { className: 'dcp-add__card' },
					hint ? info(hint) : null,
					!channel ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--solid', disabled: Boolean(addBusy) || !setup?.settings, onClick: () => addCreateSlot(addTab) }, t('guideConnect'))
					: !hint ? addSlotRow(channel)
					: h('div', null, info(channel.state === 'signed-in' ? 'guideSigned' : 'guideLogin'),
						addTab === 'lingxi' ? keyForm(channel.id, 'WPS · wps_sid', false, channel.state === 'signed-in') : null,
						h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: Boolean(addBusy),
							onClick: () => saveRoute('refresh:' + channel.id,
								() => postJson(AUTH_PATH, { op: 'refresh', channel: channel.id }),
								result => saved(result, t('guideChecked'))) }, t('guideReconnect'))));
			}
			function builtinForm() {
				const info = setup?.builtins?.find(item => item.id === addTab);
				const external = info?.mounted && !info.local;
				return h('div', { className: 'dcp-add__card' },
					h('div', { className: 'dcp-add__hint' }, t(addTab === 'bailian' ? 'guideBailian' : 'guideQiniu')),
					h('div', { className: 'dcp-add__hint' }, t(info?.conflict ? 'guideConflict' : external ? 'guideExternal' : 'guideKeyFile')),
					info && !info.conflict && !external && setup?.settings ? keyForm(addTab, t('addCustomKey'), true, info.local) : null);
			}
			const addPlatforms = [
				['workbuddy', t('addWorkbuddy')],
				['trae', t('addTrae')],
				['codearts', t('addCodearts')],
				['doubao', t('addDoubao')],
				['qoder', t('addQoder')],
				['bailian', t('addBailian')],
				['qiniu', t('addQiniu')],
				['lingxi', t('addLingxi')],
				['dumate', t('addDumate')],
				['xiaohuanxiong', t('addRaccoon')],
				['custom', t('addCustomPlatform')],
			];
			const addBodyByTab = () => {
				if (addTab === 'workbuddy') return react.createElement('div', { className: 'dcp-add__card' }, addOf('workbuddy').length > 0 ? addOf('workbuddy').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('workbuddy'));
				if (addTab === 'trae') return react.createElement('div', { className: 'dcp-add__card' }, addOf('trae').length > 0 ? addOf('trae').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('trae'));
				if (['codearts', 'doubao', 'lingxi', 'xiaohuanxiong', 'dumate'].includes(addTab)) return singleton();
				if (['bailian', 'qiniu'].includes(addTab)) return builtinForm();
				if (addTab === 'qoder') return react.createElement('div', { className: 'dcp-add__card' }, addOf('qoder').length > 0 ? addOf('qoder').map(addPatForm) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('qoder'));
				return react.createElement('div', { className: 'dcp-add__card' }, react.createElement('div', { className: 'dcp-add__hint' }, t('addCustomIntro')),
					addOf('custom').filter(c => !c.authless && !c.configured).map(c => keyForm(c.id, c.id + ' · API Key', false, false)), addCustomForm);
			};
			const addSec = addOpen !== true ? null : h('div', { className: 'dcp-add', ref: addSection },
				setupGuide({ t, setup, channels: addChannels, doc: page.doc, tab: addTab, busy: addListBusy,
					retry: () => { void addReload(); void st.reload(); }, finish: addToggle, showModels: () => setView('models') }),
				h('div', { className: 'dcp-add__hint' }, t('addIntro')),
				h('div', { className: 'dcp-add__tabs', role: 'tablist' },
					addPlatforms.map(([pk, pl]) => h('button', {
						key: pk, type: 'button', role: 'tab', 'aria-selected': addTab === pk ? 'true' : 'false',
						className: addTab === pk ? 'dcp-add__tab dcp-add__tab--on' : 'dcp-add__tab',
						onClick: () => selectPlatform(pk),
					}, pl))),
				addListBusy === true && addList === undefined ? h('div', { className: 'dcp-add__hint' }, t('addLoading')) : addBodyByTab(),
				addNote === undefined ? null : h('div', { role: addNote.ok ? 'status' : 'alert', className: 'dcp-add__msg' + (addNote.ok === true ? ' dcp-add__msg--ok' : ' dcp-add__msg--err') }, addNote.text),
			);
			return { addButton, addOpen, addToggle, reloginTabOf, openReloginForRoute, addSec };
		}
