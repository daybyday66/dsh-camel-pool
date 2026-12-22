		// ══ CodeArts 客户端贡献：设置卡片（登录 / 账号管理 / 额度与排队探测）══
		const codeartsClient = (() => {
		  var module = { exports: {} };
		  var exports = module.exports;
		  Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
		  const react = require('react');
		  const h = react.createElement;
		  const STATUS_PATH = '/plugins/dsh-pool/status';
		  const OAUTH_PATH = '/plugins/dsh-pool/codearts-oauth';
		  const QUEUE_PATH = '/plugins/dsh-pool/codearts-queue';
		  const STYLE_ID = 'dsh-camel-pool-codearts-style';
		  const REQUEST_TIMEOUT_MS = 12000;
		  const NAMESPACE = 'dsh-camel-pool-codearts';

		  const zh = {
		    title: 'CodeArts', signedOut: '未登录 · 点此接入', credits: '积分余额', expiring: '即将过期',
		    checkin: '每日签到', claim: '签到', claiming: '签到中…', claimed: '已领取', already: '今日已签',
		    unsupported: '暂不可签', failed: '签到失败', requests: '今日请求', tokens: 'tokens',
		    queue: '排队状态', queueIdle: '当前空闲，无需排队', queuePos: '第 {pos} 位', queueEta: '预计等待 {eta}',
		    probeQueue: '查询排队', accounts: '账号明细', settings: '设置',
		    oauthLogin: '华为云账号登录', oauthHint: '在浏览器完成授权后自动回填；本机回调，凭据只存本机 0600。',
		    pasteToggle: '粘贴 token', pasteLabel: '粘贴 security_token', paste: '保存 token', pasteOk: 'token 已保存',
		    pasteHint: '只粘贴 security_token 时仅对话可用。额度和签到需要用华为云账号登录。',
		    logout: '登出', logoutConfirm: '确认登出', logoutAll: '登出全部', logoutAllConfirm: '确认登出全部', cancel: '取消',
		    pause: '暂停', resume: '恢复', pin: '置顶', unpin: '取消置顶',
		    refresh: '刷新',
		    noAccounts: '还没有账号，先用华为云账号登录或粘贴 token', modelCount: '可用模型',
		    accountCount: '账号数', planEnd: '套餐周期至 {time}', todayExpiring: '{amount} 积分 {time} 到期', basic: '基础包', bonus: '赠送包',
		    onDemand: '按需包', stale: '凭据待续期', paused: '已暂停', pinned: '已置顶',
		    error: '读取失败', busy: '处理中…', close: '关闭', loggingIn: '登录链接准备中…',
		    oauthStarted: '已打开登录页，请完成授权', reqTimeout: '请求超时',
		  };
		  const en = {
		    title: 'CodeArts', signedOut: 'Not signed in', credits: 'Credits', expiring: 'Expiring',
		    checkin: 'Daily check-in', claim: 'Check in', claiming: 'Claiming…', claimed: 'Claimed', already: 'Already claimed',
		    unsupported: 'Unavailable', failed: 'Check-in failed', requests: 'Today req', tokens: 'tokens',
		    queue: 'Queue', queueIdle: 'Idle (no queue)', queuePos: 'Position #{pos}', queueEta: 'ETA {eta}',
		    probeQueue: 'Probe queue', accounts: 'Accounts', settings: 'Settings',
		    oauthLogin: 'Sign in with Huawei Cloud', oauthHint: 'Finish in browser; loopback callback, credentials stay local.',
		    pasteToggle: 'Paste token', pasteLabel: 'Paste security_token', paste: 'Save token', pasteOk: 'Token saved',
		    pasteHint: 'Pasted token is a fallback (chat only).', logout: 'Sign out', logoutConfirm: 'Confirm sign out', logoutAll: 'Sign out all',
		    logoutAllConfirm: 'Confirm sign out all', cancel: 'Cancel',
		    pause: 'Pause', resume: 'Resume', pin: 'Pin', unpin: 'Unpin', refresh: 'Refresh',
		    noAccounts: 'No accounts yet', modelCount: 'Models', accountCount: 'Accounts',
		    planEnd: 'Plan period ends {time}', todayExpiring: '{amount} credits expire {time}', basic: 'Basic', bonus: 'Bonus', onDemand: 'On-demand',
		    stale: 'Credential stale', paused: 'Paused', pinned: 'Pinned', error: 'Read failed', busy: 'Working…',
		    close: 'Close', loggingIn: 'Preparing login…', oauthStarted: 'Login page opened', reqTimeout: 'Request timed out',
		  };

		  let boundT;
		  function t(key, vars) {
		    let s;
		    try { if (typeof boundT === 'function') s = boundT(key, vars); } catch (e) {}
		    if (typeof s !== 'string' || s === key) s = (zh[key] !== undefined ? zh[key] : key);
		    if (vars && typeof s === 'string') { for (const k in vars) s = s.split('{' + k + '}').join(String(vars[k])); }
		    return s;
		  }
		  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
		  function fmt(v) { return (Math.round(num(v) * 100) / 100).toLocaleString(); }
		  function clock(v) {
		    if (v === undefined || v === null || v === '') return '';
		    const ms = typeof v === 'number' ? v : Date.parse(String(v));
		    if (!Number.isFinite(ms)) return String(v);
		    return shanghaiDateStr(ms);
		  }
		  function errText(e) {
		    if (e && e.name === 'AbortError') return t('reqTimeout');
		    return plainError(e) || 'Error';
		  }

		  // 按钮、标签、列表等基础件在 styles/polish.js，这里只有本页的版式。
		  const CSS = [
		    '.dca-wrap{display:flex;flex-direction:column;gap:12px}',
		    '.dca-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:12px 16px}',
		    '.dca-kpi__label{font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		    '.dca-kpi__val{font-size:20px;font-weight:600;line-height:28px;font-variant-numeric:tabular-nums}',
		    '.dca-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
		    '.dca-row .dshc-input{flex:1 1 220px}',
		    '.dca-end{margin-left:auto;display:inline-flex;align-items:center;gap:4px}',
		    '.dca-group{display:flex;align-items:center;gap:8px;min-height:28px;margin:4px 0 -4px;font-weight:600}',
		    '.dca-group .dca-end{font-weight:400}',
		    '.dca-acc{display:flex;flex-direction:column;gap:4px;padding:12px 14px;border-bottom:1px solid var(--cp-border-2)}',
		    '.dca-acc:last-child{border-bottom:0}',
		    '.dca-acc__hd{display:flex;align-items:center;gap:8px;min-height:24px;flex-wrap:wrap}',
		    '.dca-acc__name{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-weight:600}',
		    '.dca-acc__num{margin-left:auto;font-weight:600;font-variant-numeric:tabular-nums}',
		    '.dca-acc__num span{font-weight:400;color:var(--cp-text-3)}',
		    '.dca-acc__meta{display:flex;align-items:center;gap:4px 12px;min-height:24px;flex-wrap:wrap;font-size:var(--cp-size-body,12px);color:var(--cp-text-3)}',
		    '.dca-acc__meta .dca-end{gap:0;margin-right:-8px}',
		  ].join('');
		  function ensureStyle() {
		    try { ensurePolishStyle(); } catch (error) {}
		    if (typeof document === 'undefined' || !document.head) return;
		    const existing = document.getElementById(STYLE_ID);
		    if (existing !== null) {
		      if (existing.textContent !== CSS) existing.textContent = CSS;
		      return;
		    }
		    const node = document.createElement('style');
		    node.id = STYLE_ID; node.textContent = CSS;
		    document.head.appendChild(node);
		  }

		  let shared = { doc: undefined, at: 0, busy: false, error: '' };
		  const listeners = new Set();
		  const pendingTimers = new Set();
		  function later(fn, ms) {
		    const id = setTimeout(function () { pendingTimers.delete(id); fn(); }, ms);
		    pendingTimers.add(id);
		    return id;
		  }
		  function clearLater() {
		    for (const id of Array.from(pendingTimers)) clearTimeout(id);
		    pendingTimers.clear();
		  }
		  function emit() { for (const fn of Array.from(listeners)) { try { fn(); } catch (e) {} } }
		  function patch(next) { shared = Object.assign({}, shared, next); emit(); }
		  function subscribe(fn) { listeners.add(fn); return function () { listeners.delete(fn); }; }
		  function snapshot() { return shared; }
		  function useShared() { return useExternalStoreCompat(react, subscribe, snapshot); }

		  let inFlight = null;
		  let forcePending = false;
		  function load(force) {
		    if (inFlight !== null) {
		      if (force === true) forcePending = true;
		      return inFlight;
		    }
		    patch({ busy: true, error: '' });
		    const ctrl = new AbortController();
		    const to = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
		    inFlight = fetch(STATUS_PATH + (force === true ? '?refresh=1' : ''), { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json().catch(function () { return undefined; }); })
		      .then(function (v) { if (v && typeof v === 'object' && !Array.isArray(v)) patch({ doc: v, at: Date.now(), error: '' }); else throw new Error('unexpected payload'); })
		      .catch(function (e) { patch({ error: errText(e) }); })
		      .finally(function () { clearTimeout(to); inFlight = null; patch({ busy: false }); if (forcePending) { forcePending = false; void load(true); } });
		    return inFlight;
		  }
		  function post(path, payload) {
		    const ctrl = new AbortController();
		    const to = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
		    return fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload || {}), signal: ctrl.signal })
		      .then(function (r) { return r.json().catch(function () { return undefined; }).then(function (v) { return { ok: r.ok, status: r.status, body: v }; }); })
		      .finally(function () { clearTimeout(to); });
		  }
		  function pick(doc) {
		    const ca = (doc && doc.codearts) || undefined;
		    const auth = (doc && doc.codeartsAuth) || undefined;
		    const c = (ca && ca.credits) || {};
		    const accounts = Array.isArray(c.accounts) ? c.accounts : [];
		    const usage = (ca && ca.usage) || {};
		    const today = usage.today || {};
		    return { ca: ca, auth: auth, credits: c, accounts: accounts, usage: usage, today: today, queue: ca && ca.queue };
		  }

		  function formatQueue(q) {
		    if (!q || typeof q !== 'object') return null;
		    const pos = q.position ?? q.queuePosition ?? q.rank;
		    const eta = q.eta ?? q.waitTime ?? q.estimatedWait;
		    const queued = q.queued === true || q.inQueue === true || (Number(pos) > 0);
		    const parts = [];
		    if (queued && pos !== undefined && pos !== null) parts.push(t('queuePos', { pos: String(pos) }));
		    if (eta !== undefined && eta !== null && eta !== '') parts.push(t('queueEta', { eta: String(eta) }));
		    if (typeof q.message === 'string' && q.message !== '') parts.push(q.message);
		    if (typeof q.status === 'string' && q.status !== '') parts.push(q.status);
		    return h('div', { className: 'dshc-notice', role: 'status' },
		      h('span', null, t('queue') + ' · ' + (parts.length > 0 ? parts.join(' · ') : t('queueIdle'))));
		  }

		  function SettingsBody() {
		    const st = useShared();
		    const d = pick(st.doc);
		    const [paste, setPaste] = react.useState('');
		    const [showPaste, setShowPaste] = react.useState(false);
		    const [confirmLogoutAll, setConfirmLogoutAll] = react.useState(false);
		    const [busy, setBusy] = react.useState('');
		    const [note, setNote] = react.useState('');
		    const aliveRef = react.useRef(true);
		    const logoutTimerRef = react.useRef(null);
		    const [confirmLogoutId, setConfirmLogoutId] = react.useState('');
		    const confirmLogoutTimerRef = react.useRef(null);
		    react.useEffect(function () {
		      aliveRef.current = true;
		      return function () {
		        aliveRef.current = false;
		        if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		        if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		      };
		    }, []);
		    const authAccounts = (d.auth && Array.isArray(d.auth.accounts)) ? d.auth.accounts : [];
		    const creditById = new Map();
		    for (const caItem of d.accounts) {
		      if (!caItem || typeof caItem !== 'object') continue;
		      for (const k of [caItem.id, caItem.userId, caItem.accountId, caItem.label]) {
		        if (k !== undefined && k !== null && k !== '') creditById.set(String(k), caItem);
		      }
		    }
		    function act(name, payload) {
		      setBusy(name); setNote('');
		      post(OAUTH_PATH, Object.assign({ action: name }, payload || {}))
		        .then(function (r) {
		          if (!aliveRef.current) return;
		          const b = r.body || {};
		          if (!r.ok || b.ok === false) throw new Error(b.error || ('HTTP ' + (r.status || '')));
		          if (name === 'start' && b.url) {
		            try { window.open(b.url, '_blank', 'noopener'); } catch (e) {}
		            setNote(t('oauthStarted'));
		            [1200, 4000, 10000].forEach(function (ms) { later(function () { void load(false); }, ms); });
		          } else if (name === 'submit') { setPaste(''); setShowPaste(false); setNote(t('pasteOk')); }
		          else setNote('');
		          later(function () { void load(true); }, 800);
		        })
		        .catch(function (e) { if (aliveRef.current) setNote(errText(e)); })
		        .finally(function () { if (aliveRef.current) setBusy(''); });
		    }
		    function probe() {
		      setBusy('queue'); setNote('');
		      post(QUEUE_PATH, {}).then(function (r) {
		        if (!aliveRef.current) return;
		        if (!r.ok) throw new Error((r.body && r.body.error) || ('HTTP ' + (r.status || '')));
		        later(function () { void load(false); }, 300);
		      })
		        .catch(function (e) { if (aliveRef.current) setNote(errText(e)); })
		        .finally(function () { if (aliveRef.current) setBusy(''); });
		    }
		    const totalRemain = d.credits && d.credits.remain !== undefined ? fmt(d.credits.remain) : '—';
		    const totalReq = num(d.today && d.today.requests);
		    const kpi = function (key, value) {
		      return h('div', { key: key }, h('div', { className: 'dca-kpi__label' }, t(key)), h('div', { className: 'dca-kpi__val' }, value));
		    };
		    const button = function (label, onClick, kind, off) {
		      return h('button', { type: 'button', className: 'dshc-btn' + (kind ? ' ' + kind : ''), disabled: busy !== '' || off === true, onClick: onClick }, label);
		    };
		    const GHOST = 'dshc-btn--ghost', SMALL = 'dshc-btn--ghost dshc-btn--sm';

		    const accountRows = authAccounts.map(function (a, i) {
		      const cr = creditById.get(String(a.id || '')) || creditById.get(String(a.userId || '')) || creditById.get(String(a.label || ''));
		      const remN = cr && cr.remain !== undefined ? Number(cr.remain) : NaN;
		      const totN = cr ? Number(cr.size ?? cr.total) : NaN; // 接口的账号行用 size 表示总额
		      const pctW = Number.isFinite(remN) && Number.isFinite(totN) && totN > 0 ? Math.max(0, Math.min(100, (remN / totN) * 100)) : -1;
		      const expStr = cr && (cr.expireAt || cr.endTimeMs || cr.endTime) ? clock(cr.expireAt || cr.endTimeMs || cr.endTime) : '';
		      const soonMs = cr ? Date.parse(cr.todayExpiringAt) : NaN;
		      const soonStr = Number(cr && cr.todayExpiring) > 0 && soonMs > Date.now() ? t('todayExpiring', { amount: fmt(cr.todayExpiring), time: creditClock(soonMs, true) }) : '';
		      const accErr = (a.refreshError && String(a.refreshError)) || (cr && cr.error && String(cr.error)) || '';
		      const pill = function (key, tone) { return h('span', { className: 'dshc-pill' + (tone ? ' dshc-pill--' + tone : '') }, t(key)); };
		      const stopConfirm = function () {
		        if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		      };
		      return h('div', { className: 'dca-acc', key: String(a.id || i) },
		        h('div', { className: 'dca-acc__hd' },
		          h('span', { className: 'dca-acc__name' }, String(a.label || a.userName || a.id)),
		          a.pinned ? pill('pinned') : null,
		          a.paused ? pill('paused') : null,
		          a.stale ? pill('stale', 'warn') : null,
		          Number.isFinite(remN) ? h('span', { className: 'dca-acc__num' }, fmt(remN), Number.isFinite(totN) && totN > 0 ? h('span', null, ' / ' + fmt(totN)) : null) : null),
		        accErr !== '' ? h('div', { className: 'dshc-note dshc-err', title: accErr }, plainError(accErr)) : null,
		        h('div', { className: 'dca-acc__meta' },
		          pctW >= 0 ? h('span', { className: 'dshc-bar', 'aria-hidden': 'true' }, h('span', { className: pctW <= 10 ? 'dshc-bar__fill dshc-bar__fill--low' : 'dshc-bar__fill', style: { width: pctW + '%' } })) : null,
		          soonStr !== '' ? h('span', { className: 'dshc-warn' }, soonStr) : null,
		          expStr !== '' ? h('span', null, t('planEnd', { time: expStr })) : null,
		          h('span', { className: 'dca-end' },
		            button(a.paused ? t('resume') : t('pause'), function () { act('pause', { account: a.id, paused: !a.paused }); }, SMALL),
		            button(a.pinned ? t('unpin') : t('pin'), function () { act('pin', { account: a.id, pinned: !a.pinned }); }, SMALL),
		            confirmLogoutId === a.id
		              ? h(react.Fragment, null,
		                  button(t('cancel'), function () { stopConfirm(); setConfirmLogoutId(''); }, SMALL),
		                  button(t('logoutConfirm'), function () { stopConfirm(); setConfirmLogoutId(''); act('logout', { account: a.id }); }, 'dshc-btn--danger dshc-btn--sm'))
		              : button(t('logout'), function () {
		                  setConfirmLogoutId(a.id);
		                  stopConfirm();
		                  confirmLogoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutId(''); }, 4000);
		                }, SMALL))));
		    });
		    const stopConfirmAll = function () { if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current); };
		    return h(react.Fragment, null,
		      h('div', { className: 'dca-kpis' },
		        kpi('credits', totalRemain), kpi('accountCount', String(authAccounts.length)),
		        kpi('modelCount', String(num(d.ca && d.ca.modelCount))), kpi('requests', fmt(totalReq))),
		      st.error ? h('div', { className: 'dshc-notice dshc-notice--err', role: 'alert' }, h('span', null, t('error') + ' · ' + st.error)) : null,
		      h('div', { className: 'dca-row' },
		        button(busy === 'start' ? t('loggingIn') : t('oauthLogin'), function () { act('start', {}); }, 'dshc-btn--solid'),
		        h('button', { type: 'button', className: showPaste ? 'dshc-btn dshc-btn--on' : 'dshc-btn', 'aria-expanded': showPaste ? 'true' : 'false', disabled: busy !== '', onClick: function () { setShowPaste(function (v) { return !v; }); } }, t('pasteToggle')),
		        h('span', { className: 'dca-end' },
		          button(busy === 'queue' ? t('busy') : t('probeQueue'), probe, GHOST),
		          button(st.busy ? t('busy') : t('refresh'), function () { void load(true); }, GHOST, st.busy))),
		      showPaste ? h(react.Fragment, null,
		        h('div', { className: 'dca-row' },
		          h('input', { className: 'dshc-input', type: 'password', autoComplete: 'off', placeholder: t('pasteLabel'), 'aria-label': t('pasteLabel'), value: paste, onChange: function (e) { setPaste(e.target.value); } }),
		          button(busy === 'submit' ? t('busy') : t('paste'), function () { act('submit', { token: paste }); }, '', !paste.trim())),
		        h('div', { className: 'dshc-muted' }, t('pasteHint'))) : h('div', { className: 'dshc-muted' }, t('oauthHint')),
		      note ? h('div', { className: 'dshc-notice', role: 'status' }, h('span', null, note)) : null,
		      formatQueue(d.queue),
		      authAccounts.length === 0 ? h('div', { className: 'dshc-empty' }, t('noAccounts')) : h(react.Fragment, null,
		        h('div', { className: 'dca-group' }, t('accounts'),
		          h('span', { className: 'dca-end' }, confirmLogoutAll
		            ? h(react.Fragment, null,
		                button(t('cancel'), function () { stopConfirmAll(); setConfirmLogoutAll(false); }, GHOST),
		                button(t('logoutAllConfirm'), function () { stopConfirmAll(); setConfirmLogoutAll(false); act('logout', {}); }, 'dshc-btn--danger'))
		            : button(t('logoutAll'), function () {
		                setConfirmLogoutAll(true);
		                stopConfirmAll();
		                logoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutAll(false); }, 4000);
		              }, GHOST))),
		        h('div', { className: 'dshc-list' }, accountRows)));
		  }

		  function SettingsCard() {
		    react.useEffect(function () { ensureStyle(); void load(false); return function () { clearLater(); }; }, []);
		    return h('div', { className: 'dca-wrap' }, h(SettingsBody, {}));
		  }

		  const name = NAMESPACE;
		  const inject = ['slots', 'locale'];
		  const CodeArtsBoundary = createContributionBoundary(react);
		  function GuardedSettingsCard(props) {
		    return react.createElement(CodeArtsBoundary, { label: t('title'), retryLabel: t('refresh') },
		      react.createElement(SettingsCard, props));
		  }
		  function apply(ctx) {
		    try { boundT = ctx.locale.bind(NAMESPACE); } catch (e) { boundT = undefined; }
		    try { ctx.effect(function () { return ctx.locale.register(NAMESPACE, { zh: zh, en: en }); }, 'dsh-camel-pool: codearts copy'); } catch (e) {}
		    try {
		      ctx.slots.inject('settings.plugin.item', function () {
		        try {
		          return ctx.slots.register({ name: 'settings.plugin.item', key: 'dsh-camel-pool-codearts', priority: 26, inject: function () { return {}; } }, GuardedSettingsCard);
		        } catch (e) { return function () {}; }
		      });
		    } catch (e) {}
		    try {
		      ctx.slots.inject('settings.plugins.tab', function () {
		        try {
		          return ctx.slots.register({ name: 'settings.plugins.tab', id: 'dsh-camel-pool-codearts', order: 11, label: function () { return t('title'); }, locale: NAMESPACE }, GuardedSettingsCard);
		        } catch (e) { return function () {}; }
		      });
		    } catch (e) {}
		  }
		  exports.apply = apply;
		  exports.inject = inject;
		  exports.name = name;
		  exports.SettingsCard = GuardedSettingsCard;
		  return module.exports;
		})();
