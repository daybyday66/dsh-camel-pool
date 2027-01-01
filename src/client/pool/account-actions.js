		const RaccoonVerification = poolCreateRaccoonVerification({ checkinPath: POOL_CHECKIN_PATH, fallbackT: safeT });

		// 切换窗口可能关闭浮层。只在本次会话保留待核对标记，不保存登录信息。
		let pendingDuMate = null;
		const checkinDay = () => Math.floor((Date.now() + 28800000) / 86400000);
		const raccoonId = 'xiaohuanxiong';
		const raccoonDone = row => row?.state === 'done' || row?.state === 'claimed';
		const receiptFields = ({ id, displayName, state, note, reward }) => ({ id, displayName, state, note, reward });

		// 今日快照只补齐未操作过的渠道。保留本轮的新领数、失败原因及其他账号的明细。
		function mergeCheckinRows(daily, batch) {
			const rows = new Map(daily.map(row => [row.id, row]));
			for (const row of batch) rows.set(row.id, row);
			return [...rows.values()];
		}

		function useAccountActions(page, feedback, data, drawer) {
			const { t, st, doc, broken } = page;
			const { panelAlive, cancelLater, later, claimTimerRef, showToast } = feedback;
			const { routes, qt } = data;
			const { reloginTabOf, openReloginForRoute } = drawer;
			const [claim, setClaim] = react.useState('idle');
			const today = checkinDay();
			const [duMate, setDuMate] = react.useState(pendingDuMate?.day === today ? pendingDuMate : null);
			const [duMateBusy, setDuMateBusy] = react.useState(false);
			const duMateLock = react.useRef(false);
			const duMateCtrlRef = react.useRef(null);
			const [challenge, setChallenge] = react.useState(null);
			const activeChallenge = react.useRef(null);
			const [batch, setLastCheckin] = react.useState([]);
			const [daily, setDaily] = react.useState(null);
			const statusRead = react.useRef(null);
			const awaitingReward = react.useRef(null);
			const receiptDay = react.useRef(today);
			const syncRaccoon = st.prefs?.autoCheckin === true && !st.prefs.disabledChannels?.includes(raccoonId) &&
				routes.some(r => r.key === raccoonId);
			const lastCheckin = mergeCheckinRows(syncRaccoon && daily?.day === today ? daily.rows : [],
				receiptDay.current === today ? batch : []);
			const raccoon = !challenge && lastCheckin.find(row => row.id === raccoonId && row.state === 'manual');
			react.useEffect(() => {
				if (receiptDay.current === today) return;
				receiptDay.current = today;
				activeChallenge.current = null;
				setLastCheckin([]);
				setChallenge(null);
				setClaim(value => value === 'busy' ? value : 'idle');
				if (pendingDuMate?.day !== today) pendingDuMate = null;
				setDuMate(pendingDuMate);
			}, [today]);
			const [brkBusy, setBrkBusy] = react.useState('');
			const [caBusy, setCaBusy] = react.useState(false);
			const claimLock = react.useRef(null);
			const caCtrlRef = react.useRef(null);
			const breakerLock = react.useRef(false);
			react.useEffect(() => {
				panelAlive.current = true;
				return () => {
					panelAlive.current = false;
					claimLock.current?.abort();
					duMateCtrlRef.current?.abort();
					duMateCtrlRef.current = null;
					caCtrlRef.current?.abort();
					caCtrlRef.current = null;
				};
			}, []);
			const onResetBreaker = async (routeKey) => {
			const busyKey = routeKey || '*';
			if (breakerLock.current) return;
			breakerLock.current = true;
			setBrkBusy(busyKey);
			try {
			const res = await clearBreaker(routeKey || '');
			const cnt = res && typeof res.cleared === 'number' ? res.cleared : (routeKey ? 1 : broken.length);
			showToast({ ok: true, text: t('breakerCleared', { count: cnt }) }, 4000);
			} catch (e) {
			showToast({ ok: false, text: t('breakerClearFail', { error: errMsg(e, t, REQUEST_TIMEOUT_MS) }) }, 5000);
			} finally {
			breakerLock.current = false;
			if (panelAlive.current) setBrkBusy('');
			}
			};

			const checkDuMate = async (open = false, quiet = false) => {
				if (!duMate || duMate.day !== checkinDay() || duMateLock.current || claimLock.current) return;
				duMateLock.current = true;
				const ctrl = new AbortController();
				duMateCtrlRef.current = ctrl;
				setDuMateBusy(true);
				try {
					if (open) {
						const reply = await postJson('/plugins/dsh-connect/dumate/checkin', {}, 8000, { 'x-camel-interactive': 'open-dumate' }, ctrl.signal);
						if (!reply?.opened) throw new Error(t('dumateOpenFailed'));
						return;
					}
					const result = await postJson(POOL_CHECKIN_PATH + '/dumate?confirm=1', {}, 16000, {}, ctrl.signal);
					if (!panelAlive.current || pendingDuMate !== duMate || duMate.day !== checkinDay()) return;
					if (result?.state === 'done') {
						pendingDuMate = null;
						setDuMate(null);
						const confirmed = rows => rows.map(r => r?.id === 'dumate' ? { ...r, state: 'done', note: t('dumateDone') } : r);
						setLastCheckin(confirmed);
						// 同时有小浣熊待验证时，其完成提示也应使用最新回执。
						setChallenge(prev => !prev?.sum ? prev : { ...prev, rows: confirmed(prev.rows), sum: { ...prev.sum,
							done: (Number(prev.sum.done) || 0) + 1, manual: Math.max(0, (Number(prev.sum.manual) || 0) - 1),
						} });
						showToast({ ok: true, text: t('dumateDone') });
						void loadPool(true, 'dumate');
					} else if (!quiet) {
						showToast({ ok: false, text: result?.state === 'manual' ? t('dumateHint') : result?.note || t('checkinFailed') });
					}
				} catch (e) {
					if (!quiet && panelAlive.current && !ctrl.signal.aborted) {
						showToast({ ok: false, text: open ? t('dumateOpenFailed') : errMsg(e, t, 16000) });
					}
				} finally {
					if (duMateCtrlRef.current === ctrl) duMateCtrlRef.current = null;
					duMateLock.current = false;
					if (panelAlive.current) setDuMateBusy(false);
				}
			};
			react.useEffect(() => {
				if (!duMate) return;
				const confirm = () => void checkDuMate(false, true);
				window.addEventListener('focus', confirm);
				return () => window.removeEventListener('focus', confirm);
			}, [duMate]);
			react.useEffect(() => { if (duMate) void checkDuMate(false, true); }, []);

			// 重新打开或切回时只核对官方状态，不准备挑战、不发起领取。
			react.useEffect(() => {
				if (!syncRaccoon) return;
				const refresh = async () => {
					if (document.visibilityState === 'hidden' || statusRead.current || claimLock.current || activeChallenge.current?.submitting) return;
					const started = checkinDay();
					const ctrl = new AbortController();
					statusRead.current = ctrl;
					try {
						const result = await getJson('/plugins/dsh-connect/status' + '?checkin=' + raccoonId, 16000, ctrl.signal);
						if (ctrl.signal.aborted || !panelAlive.current || started !== checkinDay() ||
							result?.day !== new Date(started * 86400000).toISOString().slice(0, 10) || !Array.isArray(result.results)) return;
						const rows = result.results.filter(row => row?.id).map(receiptFields);
						setDaily({ day: started, rows });
						const row = rows.find(item => item.id === raccoonId);
						// 切换账号后，新的待验证状态也能撤下上一账号的已签回执。
						if (row && ['done', 'manual', 'signed-out'].includes(row.state)) {
							setLastCheckin(prev => prev.filter(item => item.id !== raccoonId ||
								(raccoonDone(row) && raccoonDone(item))));
						}
						if (row?.state === 'manual') awaitingReward.current = started;
						if (row?.state === 'signed-out' || (raccoonDone(row) && awaitingReward.current === started)) {
							awaitingReward.current = null;
							activeChallenge.current = null;
							setChallenge(null);
							if (raccoonDone(row)) void loadPool(false);
						}
					} catch { /* 核对失败时保留现有回执，下次聚焦再查。 */ }
					finally { if (statusRead.current === ctrl) statusRead.current = null; }
				};
				void refresh();
				window.addEventListener('focus', refresh);
				document.addEventListener('visibilitychange', refresh);
				return () => {
					window.removeEventListener('focus', refresh);
					document.removeEventListener('visibilitychange', refresh);
					statusRead.current?.abort();
					statusRead.current = null;
				};
			}, [syncRaccoon, today]);

			const openVerification = challenge => {
				const active = { challengeId: challenge.challengeId, submitting: false };
				activeChallenge.current = active;
				setChallenge({ ...challenge, beginSubmit: () => {
					if (!panelAlive.current || activeChallenge.current !== active || active.submitting || challenge.day !== checkinDay()) return false;
					statusRead.current?.abort();
					active.submitting = true;
					return true;
				} });
			};
			const checkinIssues = (rows, sum) => poolCheckinIssues(rows, sum, t);
			const onCheckin = async () => {
				if (claimLock.current || activeChallenge.current || duMateLock.current) return;
				statusRead.current?.abort();
				const started = checkinDay();
				claimLock.current = new AbortController();
				if (claimTimerRef.current !== null) { cancelLater(claimTimerRef.current); claimTimerRef.current = null; }
				setClaim('busy');
				try {
					const r = await doCheckin(claimLock.current);
					if (!panelAlive.current) return;
					const sum = r?.body?.summary;
					const resRows = r?.body?.results;
					if (!r?.ok || !sum || !Array.isArray(resRows)) throw new Error(t('checkinFailed'));
					if (started !== checkinDay()) {
						setClaim('idle');
						showToast({ ok: false, text: t('checkinNewDay') });
						return;
					}
					receiptDay.current = started;
					const rows = resRows.filter(x => x && x.state !== 'unsupported').map(receiptFields);
					setDaily(null);
					setLastCheckin(rows);
					const dm = resRows.find(x => x?.id === 'dumate' && x.state === 'manual');
					pendingDuMate = dm ? { day: started, canOpen: dm.canOpenDesktop === true, note: dm.note } : null;
					setDuMate(pendingDuMate);
					const waiting = resRows.find(x => x?.id === raccoonId && x.state === 'manual');
					awaitingReward.current = waiting ? started : null;
					const pending = waiting?.challengeId;
					if (pending) {
						openVerification({ challengeId: pending, day: started, rows, sum });
						showToast(null);
					}
					const notes = resRows.filter(Boolean).map(x => {
						const name = String(x.displayName || x.id || '');
						const label = t('checkinState_' + String(x.state || 'failed').replace('-', '_'));
						const detail = x.note || x.message;
						return name + ': ' + label + (detail ? '（' + String(detail) + '）' : '');
					}).join('\n');
					const claimed = Number(sum.claimed) || 0;
					const done = Number(sum.done) || 0;
					const manual = Number(sum.manual) || 0;
					const unavailable = Number(sum.unavailable) || 0;
					const failed = Number(sum.failed) || 0;
					const complete = !failed && !manual && !unavailable;
					setClaim(failed ? 'failed' : complete ? 'done' : 'idle');
					const msg = t('checkinSummary', { claimed, done }) + checkinIssues(resRows, sum);
					// 唯一未完成项已有专属提示，避免切回窗口时重复报错。
					if (dm && manual === 1 && !failed && !unavailable) showToast(null);
					else if (!pending) showToast({ ok: complete, text: msg, title: notes }, complete ? 6000 : 9000);
					// 后端已让新领渠道的旧余额失效。单条只刷新该路由，多条复用其余渠道的缓存。
					const fresh = resRows.filter(x => x?.state === 'claimed' && x.id);
					later(() => {
						if (fresh.length === 1) void loadPool(true, fresh[0].id);
						else void loadPool(false);
					}, 600);
				} catch (e) {
					if (!panelAlive.current) return;
					setClaim('failed');
					showToast({ ok: false, text: t('checkinFailed') + ': ' + errMsg(e, t, 30000) }, 6000);
				} finally {
					claimLock.current = null;
				}
				claimTimerRef.current = later(() => { claimTimerRef.current = null; setClaim('idle'); }, 5000);
			};
			const recordReward = (result, detail) => {
				awaitingReward.current = null;
				const row = { id: raccoonId, displayName: t('addRaccoon'), state: result.state, note: detail };
				setLastCheckin(rows => mergeCheckinRows(rows, [row]));
				void loadPool(false);
			};
			const onVerifyRaccoon = async () => {
				if (!raccoon || claimLock.current || activeChallenge.current || duMateLock.current || checkinDay() !== today) return;
				statusRead.current?.abort();
				const ctrl = new AbortController();
				claimLock.current = ctrl;
				if (claimTimerRef.current !== null) { cancelLater(claimTimerRef.current); claimTimerRef.current = null; }
				setClaim('busy');
				showToast(null);
				try {
					const result = await postJson(POOL_CHECKIN_PATH + '/' + raccoonId, { action: 'prepare' },
						30000, { 'x-camel-interactive': '1' }, ctrl.signal);
					if (ctrl.signal.aborted || !panelAlive.current || checkinDay() !== today) return;
					if (raccoonDone(result)) {
						const detail = result.note || t('addRaccoon') + ' · ' + t('checkinState_done');
						recordReward(result, detail);
						showToast({ ok: true, text: detail });
					} else if (result?.state === 'manual' && result.challengeId) {
						openVerification({ challengeId: result.challengeId, day: today });
					} else showToast({ ok: false, text: result?.note || t('verifyFail') });
				} catch (e) {
					if (!ctrl.signal.aborted && panelAlive.current && checkinDay() === today)
						showToast({ ok: false, text: errMsg(e, t, 30000) });
				} finally {
					if (claimLock.current === ctrl) claimLock.current = null;
					if (panelAlive.current) setClaim('idle');
				}
			};
			const finishVerification = result => {
				if (!panelAlive.current || !challenge || activeChallenge.current?.challengeId !== challenge.challengeId) return;
				activeChallenge.current = null;
				setChallenge(null);
				setClaim('idle');
				if (challenge.day !== checkinDay()) return;
				const ok = raccoonDone(result);
				const detail = result?.note || (ok ? t('addRaccoon') + ' · ' + t('checkinState_done') : t('verifyFail'));
				if (ok) {
					statusRead.current?.abort();
					recordReward(result, detail);
				}
				if (!ok || !challenge.sum) {
					showToast({ ok, text: detail });
					return;
				}
				const sum = challenge.sum;
				const msg = t('checkinSummary', {
					claimed: (Number(sum.claimed) || 0) + (result?.state === 'claimed' ? 1 : 0),
					done: (Number(sum.done) || 0) + (result?.state === 'done' ? 1 : 0),
				});
				const rest = challenge.rows.filter(x => x && x.id !== 'xiaohuanxiong')
					.map(x => (x.displayName || x.id) + ' · ' + t('checkinState_' + String(x.state).replace('-', '_')) + (x.note ? ' · ' + x.note : ''));
				const manual = Math.max(0, (Number(sum.manual) || 0) - 1);
				const summary = msg + checkinIssues(challenge.rows.filter(x => x?.id !== 'xiaohuanxiong'), { ...sum, manual });
				showToast({ ok: ok && !sum.failed && !manual && !sum.unavailable, text: detail + ' · ' + summary, title: [detail, ...rest].join('\n') }, 9500);
			};
			// —— CodeArts 状态计算：正常态内嵌进概览卡片，异常态在顶部告警并提供重新登录 ——
			const ca = (doc && doc.codearts && typeof doc.codearts === 'object') ? doc.codearts : null;
			const caAuth = (doc && doc.codeartsAuth && typeof doc.codeartsAuth === 'object') ? doc.codeartsAuth : null;
			const caCredits = (ca && ca.credits && typeof ca.credits === 'object') ? ca.credits : null;
			const caCreditAccounts = (caCredits && Array.isArray(caCredits.accounts)) ? caCredits.accounts : [];
			const caAuthAccounts = (caAuth && Array.isArray(caAuth.accounts)) ? caAuth.accounts : [];
			const caLoggedIn = !!(ca && (ca.loggedIn === true || Number(ca.accountCount) > 0 || caCreditAccounts.length > 0 || caAuthAccounts.length > 0));
			let caErr = '';
			let caErrKind = '';
			const isModelPermission = (text) => /无权调用|企业管理员开通|model.{0,40}(permission|forbidden|not authorized)|access denied.{0,30}model/iu.test(String(text || ''));
			const classifyCaError = (text, explicit) => {
				if (explicit === 'auth' || explicit === 'network' || explicit === 'upstream') return explicit;
				if (explicit === 'reused' || explicit === 'other') return 'upstream';
				if (/invalid_grant|invalid_token|security token has expired|APIG\.0602|iam.{0,30}(invalid|expired|unauthorized)|token.{0,20}expir/i.test(String(text || ''))) return 'auth';
				if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up|timed? ?out|fetch failed|getaddrinfo|network|aborted/iu.test(String(text || ''))) return 'network';
				return 'upstream';
			};
			for (const a of caCreditAccounts) {
				if (a && a.error && !isModelPermission(a.error)) {
					caErr = String(a.error);
					caErrKind = classifyCaError(caErr, a.errorKind);
					break;
				}
			}
			if (caErr === '' && ca && ca.error && !isModelPermission(ca.error)) {
				caErr = String(ca.error);
				caErrKind = classifyCaError(ca.error, ca.errorKind);
			}
			if (caErr === '' && ca && ca.models && ca.models.error && !isModelPermission(ca.models.error)) {
				caErr = String(ca.models.error);
				caErrKind = classifyCaError(ca.models.error, ca.models.errorKind);
			}
			const caStale = caAuthAccounts.some((a) => a && a.stale === true) || caCreditAccounts.some((a) => a && a.stale === true);
			const caNeedsLogin = caStale || caErrKind === 'auth';
			const caHealthy = caLoggedIn && !caStale && caErr === '';
			const caReason = caErr !== ''
				? (caErrKind === 'auth' ? qt('caTokenExpired') : (caErrKind === 'network' ? qt('caNetwork') : qt('caReadFailed')))
				: (caStale ? qt('caStale') : (caLoggedIn ? qt('caNoCredits') : qt('caSignedOut')));
			async function runAccountAction(action) {
				if (caCtrlRef.current) return;
				const ctrl = new AbortController();
				caCtrlRef.current = ctrl;
				setCaBusy(true);
				try {
					const result = await postJson('/plugins/dsh-pool/codearts-oauth', { action }, 15000, {}, ctrl.signal);
					if (!panelAlive.current || caCtrlRef.current !== ctrl) return;
					if (result?.ok === false) throw new Error(result.error || 'HTTP 200');
					if (action === 'refresh') {
						await st.reload();
						return;
					}
					if (result?.url) {
						let opened = null;
						try { opened = window.open(result.url, '_blank', 'noopener'); } catch {}
						if (!opened) showToast({ ok: false, text: '登录弹窗被拦截，请允许弹窗或手动打开：' + result.url }, 8000);
					}
					for (const ms of [1200, 4000, 10000]) later(() => { void st.reload(); }, ms);
				} catch (error) {
					if (panelAlive.current && caCtrlRef.current === ctrl) {
						const key = action === 'refresh' ? 'caRetryFailed' : 'caLoginFailed';
						showToast({ ok: false, text: qt(key, { error: errMsg(error, qt, 15000) }) }, 5000);
					}
				} finally {
					if (caCtrlRef.current === ctrl) {
						caCtrlRef.current = null;
						if (panelAlive.current) setCaBusy(false);
					}
				}
			}
			const caLogin = () => runAccountAction('start');
			const caRetry = () => runAccountAction('refresh');
			// 从没接入过 CodeArts 的用户不提醒。登录过、报过错，或池里已有它的路由才算在用。
			const caInUse = caLoggedIn || caStale || caErr !== '' || routes.some(r => r.key === 'codearts');
			const caAlert = doc !== undefined && !caHealthy && caInUse;
			const caAsksLogin = caNeedsLogin || !caLoggedIn;
			const attnRow = poolAttentionRow;
			const codeartsRow = !caAlert ? null : attnRow('codearts', caErrKind === 'auth' ? 'err' : 'warn', qt('caShort'), caReason,
				h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: caBusy, 'aria-busy': caBusy ? 'true' : 'false', onClick: caAsksLogin ? caLogin : caRetry },
					caBusy ? qt(caNeedsLogin ? 'caLoggingIn' : 'caRetrying') : qt(caAsksLogin ? 'caRelogin' : 'caRetry')),
				caErr || undefined);
			const authBrokenRoutes = routes.filter((r) => {
				if (!r || !r.key || r.key === 'codearts' || !r.error) return false;
				const cleanErr = cleanErrorText(r.error);
				return cleanErr !== '' && netIssue(cleanErr) === '' && authIssue(cleanErr) !== '';
			});
			const authBrokenRows = authBrokenRoutes.map((r) => {
				const rk = String(r.key);
				const nm = String(r.displayName || rk);
				const cleanErr = cleanErrorText(r.error);
				const canRelogin = reloginTabOf(r) !== '';
				return attnRow('auth:' + rk, 'err', nm, t('routeAuthAttn'),
					canRelogin ? h('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => openReloginForRoute(r) }, t('routeRelogin')) : null,
					cleanErr || undefined);
			});
			const overviewAlert = broken.length > 0 || caAlert || authBrokenRoutes.length > 0 || !!duMate || !!raccoon;
			return {
				raccoon, onVerifyRaccoon,
				claim, duMate, duMateBusy, challenge, lastCheckin, brkBusy, onResetBreaker, checkDuMate,
				onCheckin, finishVerification, caAlert, attnRow, codeartsRow, authBrokenRows,
				overviewAlert,
			};
		}
