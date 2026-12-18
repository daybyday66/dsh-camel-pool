		// ══ CodeArts 客户端贡献：设置卡片（登录 / 账号管理 / 额度与排队探测）══
		const codeartsClient = (() => {
		  var module = { exports: {} };
		  var exports = module.exports;
		  Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
		  const react = require('react');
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
		    pasteToggle: '降级粘贴 security_token', pasteLabel: '粘贴 security_token', paste: '保存 token', pasteOk: 'token 已保存',
		    pasteHint: '粘贴纯 token 为降级态（仅对话可用；额度/签到需带 AK/SK 的 OAuth 登录）。',
		    logout: '登出', logoutAll: '登出全部', logoutAllConfirm: '确认登出全部', cancel: '取消',
		    pause: '暂停', resume: '恢复', pin: '置顶', unpin: '取消置顶',
		    refresh: '刷新',
		    noAccounts: '还没有账号，先用华为云账号登录或粘贴 token', modelCount: '可用模型',
		    accountCount: '账号数', expireAt: '到期 {time}', basic: '基础包', bonus: '赠送包',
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
		    pasteToggle: 'Fallback: paste security_token', pasteLabel: 'Paste security_token', paste: 'Save token', pasteOk: 'Token saved',
		    pasteHint: 'Pasted token is a fallback (chat only).', logout: 'Sign out', logoutAll: 'Sign out all',
		    logoutAllConfirm: 'Confirm sign out all', cancel: 'Cancel',
		    pause: 'Pause', resume: 'Resume', pin: 'Pin', unpin: 'Unpin', refresh: 'Refresh',
		    noAccounts: 'No accounts yet', modelCount: 'Models', accountCount: 'Accounts',
		    expireAt: 'Expires {time}', basic: 'Basic', bonus: 'Bonus', onDemand: 'On-demand',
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
		    const d = new Date(ms);
		    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
		  }
		  function errText(e) {
		    if (e && e.name === 'AbortError') return t('reqTimeout');
		    return String((e && e.message) || e || 'Error');
		  }

		  const CSS = [
		    '.dca-wrap{box-sizing:border-box;padding:12px var(--cp-gutter,14px);border-radius:var(--cp-radius-card,12px);border:1px solid var(--cp-border-1,rgba(127,127,127,.22));background:var(--cp-bg-1,#fff);color:var(--cp-text-1,#222);font-family:var(--cp-font);font-size:12.5px}',
		    '.dca-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:6px;margin-bottom:10px}',
		    '.dca-kpi{padding:7px 9px;border-radius:9px;border:1px solid var(--cp-border-2,rgba(127,127,127,.14));background:var(--cp-bg-2,rgba(127,127,127,.07))}',
		    '.dca-kpi__label{font-size:10.5px;color:var(--cp-text-3,#888)}',
		    '.dca-kpi__val{margin-top:2px;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-text-1)}',
		    '.dca-btn{display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--cp-border-1,rgba(127,127,127,.22));border-radius:7px;background:var(--cp-bg-2);color:var(--cp-text-1);font-size:11.5px;font-weight:500;padding:4px 10px;cursor:pointer;transition:background .15s ease,border-color .15s ease}',
		    '.dca-btn:hover:not(:disabled){background:var(--cp-hover);color:var(--cp-text-1)}',
		    '.dca-btn:focus-visible,.dca-input:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		    '.dca-btn:disabled{opacity:.5;cursor:default}',
		    '.dca-btn--primary{background:var(--cp-brand-solid,#2f6df0);border-color:transparent;color:var(--cp-brand-fg,#fff)}',
		    '.dca-btn--primary:hover:not(:disabled){background:var(--cp-brand-solid-hover,#407cf6);color:var(--cp-brand-fg,#fff)}',
		    '.dca-btn--danger{border-color:color-mix(in srgb,var(--cp-err) 45%,transparent);color:var(--cp-err);background:var(--cp-err-soft)}',
		    '.dca-pill{display:inline-flex;align-items:center;padding:1.5px 7px;border-radius:999px;font-size:10px;font-weight:600;background:var(--cp-bg-3);color:var(--cp-text-3)}',
		    '.dca-pill--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		    '.dca-pill--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		    '.dca-pill--muted{background:var(--cp-bg-3);color:var(--cp-text-3)}',
		    '.dca-acc{border:1px solid var(--cp-border-2);border-radius:10px;padding:9px 11px;margin-bottom:7px;background:var(--cp-bg-2)}',
		    '.dca-acc__hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;flex-wrap:wrap}',
		    '.dca-acc__name{font-weight:600;font-size:12.5px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--cp-text-1)}',
		    '.dca-acc__num{font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-text-1)}',
		    '.dca-kv{display:flex;flex-wrap:wrap;gap:4px 8px;color:var(--cp-text-3);font-size:11px;align-items:center}',
		    '.dca-bar{height:4px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 20%,transparent);overflow:hidden;margin:6px 0}',
		    '.dca-bar__in{height:100%;border-radius:999px;background:var(--cp-brand-solid,#2f6df0)}',
		    '.dca-row{display:flex;align-items:center;gap:7px;margin:8px 0;flex-wrap:wrap}',
		    '.dca-input{flex:1;min-width:0;padding:5.5px 9px;border:1px solid var(--cp-border-1);border-radius:7px;background:var(--cp-bg-1);color:var(--cp-text-1);font-size:var(--cp-size-body,12px)}',
		    '.dca-note{color:var(--cp-text-3);font-size:var(--cp-size-caption,11px);margin:4px 0 8px;line-height:1.45}',
		    '.dca-note--err{padding:5px 8px;border-radius:7px;background:var(--cp-err-soft);color:var(--cp-err);margin-top:5px}',
		    '.dca-queue{padding:7px 10px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);font-size:11.5px;color:var(--cp-text-2);margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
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
		  function useShared() { return react.useSyncExternalStore(subscribe, snapshot, snapshot); }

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
		    return react.createElement('div', { className: 'dca-queue' },
		      react.createElement('span', { style: { fontWeight: 600 } }, t('queue')),
		      react.createElement('span', null, parts.length > 0 ? parts.join(' · ') : t('queueIdle')));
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
		    const kpiBar = react.createElement('div', { className: 'dca-kpis' },
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('credits')),
		        react.createElement('div', { className: 'dca-kpi__val' }, totalRemain)),
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('accountCount')),
		        react.createElement('div', { className: 'dca-kpi__val' }, String(authAccounts.length))),
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('modelCount')),
		        react.createElement('div', { className: 'dca-kpi__val' }, String(num(d.ca && d.ca.modelCount)))),
		      react.createElement('div', { className: 'dca-kpi' },
		        react.createElement('div', { className: 'dca-kpi__label' }, t('requests')),
		        react.createElement('div', { className: 'dca-kpi__val' }, fmt(totalReq))));

		    const accountRows = authAccounts.map(function (a, i) {
		      const cr = creditById.get(String(a.id || '')) || creditById.get(String(a.userId || '')) || creditById.get(String(a.label || ''));
		      const remN = cr && cr.remain !== undefined ? Number(cr.remain) : NaN;
		      const totN = cr && cr.total !== undefined ? Number(cr.total) : NaN;
		      const pctW = Number.isFinite(remN) && Number.isFinite(totN) && totN > 0 ? Math.max(0, Math.min(100, (remN / totN) * 100)) : -1;
		      const expStr = cr && (cr.expireAt || cr.endTimeMs || cr.endTime) ? clock(cr.expireAt || cr.endTimeMs || cr.endTime) : '';
		      const accErr = (a.refreshError && String(a.refreshError)) || (cr && cr.error && String(cr.error)) || '';
		      return react.createElement('div', { className: 'dca-acc', key: String(a.id || i) },
		        react.createElement('div', { className: 'dca-acc__hd' },
		          react.createElement('span', { className: 'dca-acc__name' }, String(a.label || a.userName || a.id)),
		          react.createElement('span', { className: 'dca-kv' },
		            a.pinned ? react.createElement('span', { className: 'dca-pill dca-pill--ok' }, t('pinned')) : null,
		            a.paused ? react.createElement('span', { className: 'dca-pill dca-pill--muted' }, t('paused')) : null,
		            a.stale ? react.createElement('span', { className: 'dca-pill dca-pill--warn' }, t('stale')) : null,
		            Number.isFinite(remN) ? react.createElement('span', { className: 'dca-acc__num' }, fmt(remN) + (Number.isFinite(totN) && totN > 0 ? ' / ' + fmt(totN) : '')) : null)),
		        pctW >= 0 ? react.createElement('div', { className: 'dca-bar' }, react.createElement('div', { className: 'dca-bar__in', style: { width: pctW + '%' } })) : null,
		        expStr !== '' ? react.createElement('div', { className: 'dca-note', style: { margin: '2px 0 5px' } }, t('expireAt', { time: expStr })) : null,
		        accErr !== '' ? react.createElement('div', { className: 'dca-note dca-note--err' }, accErr) : null,
		        react.createElement('div', { className: 'dca-row', style: { margin: '4px 0 0' } },
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('pause', { account: a.id, paused: !a.paused }); } }, a.paused ? t('resume') : t('pause')),
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('pin', { account: a.id, pinned: !a.pinned }); } }, a.pinned ? t('unpin') : t('pin')),
		          confirmLogoutId === a.id
		            ? react.createElement(react.Fragment, null,
		                react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--danger', disabled: busy !== '', onClick: function () {
		                  if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		                  setConfirmLogoutId('');
		                  act('logout', { account: a.id });
		                } }, t('logout') + '?'),
		                react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () {
		                  if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		                  setConfirmLogoutId('');
		                } }, t('cancel')))
		            : react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () {
		                setConfirmLogoutId(a.id);
		                if (confirmLogoutTimerRef.current !== null) clearTimeout(confirmLogoutTimerRef.current);
		                confirmLogoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutId(''); }, 4000);
		              } }, t('logout'))));
		    });
		    return react.createElement(react.Fragment, null,
		      kpiBar,
		      react.createElement('div', { className: 'dca-row', style: { marginTop: 0 } },
		        react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--primary', disabled: busy !== '', onClick: function () { act('start', {}); } }, busy === 'start' ? t('loggingIn') : t('oauthLogin')),
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { setShowPaste(function (v) { return !v; }); } }, t('pasteToggle'))),
		      react.createElement('div', { className: 'dca-note' }, t('oauthHint')),
		      showPaste ? react.createElement(react.Fragment, null,
		        react.createElement('div', { className: 'dca-row' },
		          react.createElement('input', { className: 'dca-input', type: 'password', autoComplete: 'off', placeholder: t('pasteLabel'), value: paste, onChange: function (e) { setPaste(e.target.value); } }),
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '' || !paste.trim(), onClick: function () { act('submit', { token: paste }); } }, busy === 'submit' ? t('busy') : t('paste'))),
		        react.createElement('div', { className: 'dca-note' }, t('pasteHint'))) : null,
		      authAccounts.length ? accountRows : react.createElement('div', { className: 'dca-note' }, t('noAccounts')),
		      react.createElement('div', { className: 'dca-row' },
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: probe }, busy === 'queue' ? t('busy') : t('probeQueue')),
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: st.busy || busy !== '', onClick: function () { void load(true); } }, st.busy ? t('busy') : t('refresh')),
		        authAccounts.length ? (confirmLogoutAll
		          ? react.createElement(react.Fragment, null,
		              react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--danger', disabled: busy !== '', onClick: function () {
		                if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		                setConfirmLogoutAll(false);
		                act('logout', {});
		              } }, t('logoutAllConfirm')),
		              react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () {
		                if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		                setConfirmLogoutAll(false);
		              } }, t('cancel')))
		          : react.createElement('button', { type: 'button', className: 'dca-btn', style: { marginLeft: 'auto' }, disabled: busy !== '', onClick: function () {
		              setConfirmLogoutAll(true);
		              if (logoutTimerRef.current !== null) clearTimeout(logoutTimerRef.current);
		              logoutTimerRef.current = setTimeout(function () { if (aliveRef.current) setConfirmLogoutAll(false); }, 4000);
		            } }, t('logoutAll'))) : null),
		      st.error ? react.createElement('div', { className: 'dca-note dca-note--err' }, t('error') + ' · ' + st.error) : null,
		      formatQueue(d.queue),
		      note ? react.createElement('div', { className: 'dca-note' }, note) : null);
		  }

		  function SettingsCard() {
		    react.useEffect(function () { ensureStyle(); void load(false); return function () { clearLater(); }; }, []);
		    return react.createElement('div', { className: 'dca-wrap dshc-polish-dca' }, react.createElement(SettingsBody, {}));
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
