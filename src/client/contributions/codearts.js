		// ── CodeArts 客户端贡献：设置卡片（登录 / 账号管理 / 排队探测）──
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
		    unsupported: '暂不可签', failed: '签到失败', requests: '请求', tokens: 'tokens',
		    queue: '排队位置', queueIdle: '未排队', probeQueue: '查询排队', accounts: '逐号明细', settings: '设置',
		    oauthLogin: '华为云账号登录', oauthHint: '在浏览器完成授权后自动回填；本机回调，凭据只存本机 0600。',
		    pasteLabel: '或粘贴 security_token', paste: '保存 token', pasteOk: 'token 已保存',
		    pasteHint: '粘贴纯 token 为降级态（仅对话可用；额度/签到需带 AK/SK 的 OAuth 登录）。',
		    logout: '登出', logoutAll: '登出全部', pause: '暂停', resume: '恢复', pin: '置顶', unpin: '取消置顶',
		    refresh: '刷新',
		    noAccounts: '还没有账号，先用华为云账号登录或粘贴 token', modelCount: '{count} 个模型',
		    accountCount: '{count} 个账号', expireAt: '到期 {time}', basic: '基础包', bonus: '赠送包',
		    onDemand: '按需包', stale: '凭据待续期', paused: '已暂停', pinned: '已置顶',
		    error: '读取失败', busy: '处理中…', close: '关闭', loggingIn: '登录链接准备中…',
		    oauthStarted: '已打开登录页，请完成授权',
		  };
		  const en = {
		    title: 'CodeArts', signedOut: 'Not signed in', credits: 'Credits', expiring: 'Expiring',
		    checkin: 'Daily check-in', claim: 'Check in', claiming: 'Claiming…', claimed: 'Claimed', already: 'Already claimed',
		    unsupported: 'Unavailable', failed: 'Check-in failed', requests: 'req', tokens: 'tokens',
		    queue: 'Queue', queueIdle: 'Idle', probeQueue: 'Probe queue', accounts: 'Per-account', settings: 'Settings',
		    oauthLogin: 'Sign in with Huawei Cloud', oauthHint: 'Finish in browser; loopback callback, credentials stay local.',
		    pasteLabel: 'Or paste security_token', paste: 'Save token', pasteOk: 'Token saved',
		    pasteHint: 'Pasted token is a fallback (chat only).', logout: 'Sign out', logoutAll: 'Sign out all',
		    pause: 'Pause', resume: 'Resume', pin: 'Pin', unpin: 'Unpin', refresh: 'Refresh',
		    noAccounts: 'No accounts yet', modelCount: '{count} models', accountCount: '{count} accounts',
		    expireAt: 'Expires {time}', basic: 'Basic', bonus: 'Bonus', onDemand: 'On-demand',
		    stale: 'Credential stale', paused: 'Paused', pinned: 'Pinned', error: 'Read failed', busy: 'Working…',
		    close: 'Close', loggingIn: 'Preparing login…', oauthStarted: 'Login page opened',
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

		  const CSS = [
		    '.dca-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.12));font-variant-numeric:tabular-nums;white-space:nowrap}',
		    '.dca-chip--link{cursor:pointer;border:0;color:inherit}',
		    '.dca-chip--link:hover{background:color-mix(in srgb,var(--dsw-alias-state-brand-primary,#4c7cf3) 16%,transparent)}',
		    '.dca-chip--warn{background:rgba(214,158,46,.16);color:var(--dsw-alias-state-warn-primary,#d69e2e)}',
		    '.dca-btn{border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.2));border-radius:7px;background:transparent;color:inherit;font-size:11px;padding:3px 9px;cursor:pointer}',
		    '.dca-btn:hover:not(:disabled){background:var(--dsw-alias-bg-hover,rgba(127,127,127,.1))}',
		    '.dca-btn:focus-visible,.dca-input:focus-visible,.dca-sw:focus-visible{outline:2px solid var(--dsw-alias-state-brand-primary,#4c7cf3);outline-offset:1px}',
		    '.dca-btn:disabled{opacity:.55;cursor:default}',
		    '.dca-btn--primary{background:var(--dsw-alias-state-brand-primary,#4c7cf3);border-color:transparent;color:#fff}',
		    '.dca-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:600;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.14));color:var(--dsw-alias-label-secondary,#888)}',
		    '.dca-pill--ok{background:rgba(46,158,107,.16);color:var(--dsw-alias-state-ok-primary,#2e9e6b)}',
		    '.dca-pill--warn{background:rgba(224,160,32,.16);color:var(--dsw-alias-state-warn-primary,#e0a020)}',
		    '.dca-pill--muted{background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.14));color:var(--dsw-alias-label-tertiary,#888)}',
		    '.dca-pop{position:relative;width:min(460px,92vw);max-height:min(70vh,620px);overflow:auto;background:var(--dsw-alias-bg-layer-1,#1c1c1e);border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.24));border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.4);padding:14px;color:var(--dsw-alias-label-primary,#ddd);font-size:12px;box-sizing:border-box}',
		    '.dca-pop__hd{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;font-size:13px;font-weight:600}',
		    '.dca-acc{border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.16));border-radius:9px;padding:9px 10px;margin-bottom:8px}',
		    '.dca-acc__hd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}',
		    '.dca-acc__name{font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		    '.dca-kv{display:flex;flex-wrap:wrap;gap:4px 12px;color:var(--dsw-alias-label-tertiary,#999);font-size:11px}',
		    '.dca-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.24));overflow:hidden;margin:7px 0}',
		    '.dca-bar__in{height:100%;background:var(--dsw-alias-state-brand-primary,#4c7cf3)}',
		    '.dca-row{display:flex;align-items:center;gap:8px;margin:8px 0;flex-wrap:wrap}',
		    '.dca-input{flex:1;min-width:0;padding:6px 9px;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.2));border-radius:7px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.1));color:inherit;font-size:12px}',
		    '.dca-note{color:var(--dsw-alias-label-tertiary,#999);font-size:11px;margin:4px 0 10px}',
		    '.dca-sw{display:flex;align-items:center;gap:9px;width:100%;box-sizing:border-box;padding:8px 9px;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.16));border-radius:8px;background:transparent;color:inherit;font-size:12px;cursor:pointer;text-align:left;margin-top:6px}',
		    '.dca-sw__t{flex:1;min-width:0}', '.dca-sw__h{display:block;font-size:10px;color:var(--dsw-alias-label-tertiary,#999);margin-top:2px}',
		    '.dca-sw__k{flex:none;width:30px;height:17px;border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.3));position:relative}',
		    '.dca-sw__k--on{background:var(--dsw-alias-state-brand-primary,#4c7cf3)}',
		    '.dca-sw__b{position:absolute;top:2px;left:2px;width:13px;height:13px;border-radius:50%;background:#fff;transition:transform .15s}',
		    '.dca-sw__k--on .dca-sw__b{transform:translateX(13px)}',
		  ].join('');
		  function ensureStyle() {
		    try { ensurePolishStyle(); } catch (error) {}
		    if (typeof document === 'undefined' || !document.head) return;
		    if (document.getElementById(STYLE_ID)) return;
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
		      // 强制刷新不能被在飞请求静默吞掉：记下待办，等在飞请求收尾后补一次。
		      if (force === true) forcePending = true;
		      return inFlight;
		    }
		    patch({ busy: true, error: '' });
		    const ctrl = new AbortController();
		    const to = setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS);
		    inFlight = fetch(STATUS_PATH + (force === true ? '?refresh=1' : ''), { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json().catch(function () { return undefined; }); })
		      .then(function (v) { if (v && typeof v === 'object' && !Array.isArray(v)) patch({ doc: v, at: Date.now(), error: '' }); else throw new Error('unexpected payload'); })
		      .catch(function (e) { patch({ error: String((e && e.message) || e) }); })
		      .finally(function () { clearTimeout(to); inFlight = null; patch({ busy: false }); if (forcePending) { forcePending = false; void load(true); } });
		    return inFlight;
		  }
		  function post(path, payload) {
		    // POST 也要有时限：没有超时的 fetch 会让 busy 卡到页面卸载。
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

		  function SettingsBody() {
		    const st = useShared();
		    const d = pick(st.doc);
		    const [paste, setPaste] = react.useState('');
		    const [busy, setBusy] = react.useState('');
		    const [note, setNote] = react.useState('');
		    const authAccounts = (d.auth && Array.isArray(d.auth.accounts)) ? d.auth.accounts : [];
		    function act(name, payload) {
		      setBusy(name); setNote('');
		      post(OAUTH_PATH, Object.assign({ action: name }, payload || {}))
		        .then(function (r) {
		          const b = r.body || {};
		          if (!r.ok || b.ok === false) throw new Error(b.error || ('HTTP ' + (r.status || '')));
		          if (name === 'start' && b.url) {
		            try { window.open(b.url, '_blank', 'noopener'); } catch (e) {}
		            setNote(t('oauthStarted'));
		            [1200, 4000, 10000].forEach(function (ms) { later(function () { void load(false); }, ms); });
		          } else if (name === 'submit') { setPaste(''); setNote(t('pasteOk')); }
		          else setNote('');
		          later(function () { void load(true); }, 800);
		        })
		        .catch(function (e) { setNote(String((e && e.message) || e)); })
		        .finally(function () { setBusy(''); });
		    }
		    function probe() {
		      setBusy('queue'); setNote('');
		      post(QUEUE_PATH, {}).then(function (r) {
		        if (!r.ok) throw new Error((r.body && r.body.error) || ('HTTP ' + (r.status || '')));
		        later(function () { void load(false); }, 300);
		      })
		        .catch(function (e) { setNote(String((e && e.message) || e)); })
		        .finally(function () { setBusy(''); });
		    }
		    const accountRows = authAccounts.map(function (a, i) {
		      return react.createElement('div', { className: 'dca-acc', key: String(a.id || i) },
		        react.createElement('div', { className: 'dca-acc__hd' },
		          react.createElement('span', { className: 'dca-acc__name' }, String(a.label || a.userName || a.id)),
		          react.createElement('span', { className: 'dca-kv' },
		            a.pinned ? react.createElement('span', { className: 'dca-pill dca-pill--ok' }, t('pinned')) : null,
		            a.paused ? react.createElement('span', { className: 'dca-pill dca-pill--muted' }, t('paused')) : null,
		            a.stale ? react.createElement('span', { className: 'dca-pill dca-pill--warn' }, t('stale')) : null)),
		        react.createElement('div', { className: 'dca-row', style: { margin: 0 } },
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('pause', { account: a.id, paused: !a.paused }); } }, a.paused ? t('resume') : t('pause')),
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('pin', { account: a.id, pinned: !a.pinned }); } }, a.pinned ? t('unpin') : t('pin')),
		          react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('logout', { account: a.id }); } }, t('logout'))));
		    });
		    return react.createElement(react.Fragment, null,
		      react.createElement('div', { className: 'dca-row' },
		        react.createElement('button', { type: 'button', className: 'dca-btn dca-btn--primary', disabled: busy === 'start', onClick: function () { act('start', {}); } }, busy === 'start' ? t('loggingIn') : t('oauthLogin'))),
		      react.createElement('div', { className: 'dca-note' }, t('oauthHint')),
		      react.createElement('div', { className: 'dca-row' },
		        react.createElement('input', { className: 'dca-input', type: 'password', autoComplete: 'off', placeholder: t('pasteLabel'), value: paste, onChange: function (e) { setPaste(e.target.value); } }),
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy === 'submit' || !paste.trim(), onClick: function () { act('submit', { token: paste }); } }, busy === 'submit' ? t('busy') : t('paste'))),
		      react.createElement('div', { className: 'dca-note' }, t('pasteHint')),
		      authAccounts.length ? accountRows : react.createElement('div', { className: 'dca-note' }, t('noAccounts')),
		      authAccounts.length ? react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy !== '', onClick: function () { act('logout', {}); } }, t('logoutAll')) : null,
		      react.createElement('div', { className: 'dca-row' },
		        react.createElement('button', { type: 'button', className: 'dca-btn', disabled: busy === 'queue', onClick: probe }, busy === 'queue' ? t('busy') : t('probeQueue')),
		        react.createElement('button', { type: 'button', className: 'dca-btn', onClick: function () { void load(true); } }, t('refresh')),
		        react.createElement('span', { className: 'dca-note', style: { margin: 0 } }, t('modelCount', { count: num(d.ca && d.ca.modelCount) }))),
		      st.error ? react.createElement('div', { className: 'dca-note' }, t('error') + ' · ' + st.error) : null,
		      d.queue && typeof d.queue === 'object' ? react.createElement('div', { className: 'dca-note' }, JSON.stringify(d.queue)) : null,
		      note ? react.createElement('div', { className: 'dca-note' }, note) : null,
		      st.busy ? react.createElement('div', { className: 'dca-note' }, t('busy')) : null);
		  }

		  function SettingsCard() {
		    react.useEffect(function () { ensureStyle(); void load(false); return function () { clearLater(); }; }, []);
		    return react.createElement('div', { className: 'dshc-polish-dca', style: { padding: '4px 2px' } }, react.createElement(SettingsBody, {}));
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
		        return ctx.slots.register({ name: 'settings.plugin.item', key: 'dsh-camel-pool-codearts', priority: 26, inject: function () { return {}; } }, GuardedSettingsCard);
		      });
		    } catch (e) {}
		    try {
		      ctx.slots.inject('settings.plugins.tab', function () {
		        return ctx.slots.register({ name: 'settings.plugins.tab', id: 'dsh-camel-pool-codearts', order: 11, label: function () { return t('title'); }, locale: NAMESPACE }, GuardedSettingsCard);
		      });
		    } catch (e) {}
		  }
		  exports.apply = apply;
		  exports.inject = inject;
		  exports.name = name;
		  return module.exports;
		})();
