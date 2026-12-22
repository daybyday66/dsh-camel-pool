		/**
		 * 共享客户端错误边界构造器：任何单个面板或槽位组件在渲染期抛错时，
		 * 隔离故障并给出轻量恢复入口，绝不连累宿主或其它插件槽位。
		 */
		function createContributionBoundary(react) {
			class ContributionErrorBoundary extends react.Component {
				constructor(props) {
					super(props);
					this.state = { error: null };
				}
				static getDerivedStateFromError(error) {
					return { error: error || new Error('render error') };
				}
				componentDidCatch(error, info) {
					try {
						console.error('[dsh-camel-pool] 组件渲染异常 (' + String((this.props && this.props.label) || 'unknown') + '):', error, info);
					} catch {}
				}
				render() {
					if (this.state.error !== null) {
						if (this.props && this.props.silent === true) return null;
						const label = String((this.props && this.props.label) || 'Camel Pool');
						const msg = String((this.state.error && this.state.error.message) || this.state.error || 'Unknown error');
						const retryLabel = String((this.props && this.props.retryLabel) || '重试');
						return react.createElement('div', {
							role: 'alert',
							style: {
								display: 'flex',
								alignItems: 'center',
								justifyContent: 'space-between',
								gap: '8px',
								padding: '6px 8px 6px 12px',
								borderRadius: '8px',
								background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #d9534f) 10%, transparent)',
								color: 'var(--dsw-alias-label-primary, inherit)',
								fontSize: '12px',
								lineHeight: '18px',
							},
						},
						react.createElement('span', {
							style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
							title: msg,
						}, label + ' · ' + msg),
						react.createElement('button', {
							type: 'button',
							onClick: () => this.setState({ error: null }),
							style: {
								flex: 'none',
								minHeight: '24px',
								padding: '2px 8px',
								borderRadius: '8px',
								border: '1px solid var(--dsw-alias-border-l4, rgba(127,127,127,.3))',
								background: 'transparent',
								color: 'inherit',
								font: 'inherit',
								cursor: 'pointer',
							},
						}, retryLabel));
					}
					return this.props ? this.props.children : null;
				}
			}
			return ContributionErrorBoundary;
		}

		/** React 17/18/19 兼容外部存储订阅钩子（旧宿主缺少 useSyncExternalStore 时自动降级）。 */
		function useExternalStoreCompat(reactApi, subscribe, getSnapshot) {
			if (typeof reactApi.useSyncExternalStore === 'function') {
				return reactApi.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
			}
			const [, bump] = reactApi.useState(0);
			reactApi.useEffect(() => subscribe(() => bump((v) => v + 1)), [subscribe]);
			return getSnapshot();
		}

		/** 共享上海时区（UTC+8）自然日格式化（YYYY-MM-DD）。 */
		function shanghaiDateStr(ms) {
			return new Date(ms + 8 * 3600000).toISOString().slice(0, 10);
		}

		// 只用 UTC 算术，避免宿主时区或缺少 Intl 时区数据导致跨日。
		function creditClock(ms, compact = false, now = Date.now()) {
			if (!Number.isFinite(ms) || ms <= 0 || ms >= 253402271999999) return '';
			// 零点整写成前一天的 24:00。「12-23 00:00 到期」其实今晚就作废，容易被当成明天还能用。
			const text = (ms + 8 * 3600000) % 86400000 === 0 ? shanghaiDateStr(ms - 1) + ' 24:00'
				: new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
			return compact && text.slice(0, 4) === shanghaiDateStr(now).slice(0, 4) ? text.slice(5) : text;
		}

		/** 面板与浮层共用的自定义 OpenAI 路由前置校验（对齐 lib/channel-registry.js）。 */
		function validateCustomRouteInput(input) {
			const id = String((input && input.id) || '').trim();
			const baseUrl = String((input && input.baseUrl) || '').trim();
			const models = String((input && input.models) || '').trim();
			if (!id || !baseUrl || !models) {
				return { ok: false, field: !id ? 'id' : (!baseUrl ? 'baseUrl' : 'models'), code: 'missing' };
			}
			if (!/^[a-z][a-z0-9-]{0,31}$/.test(id)) {
				return { ok: false, field: 'id', code: 'invalid-id' };
			}
			const url = baseUrl.replace(/\/+$/, '');
			if (!/^https?:\/\/[^\s]+$/.test(url) || url.length > 500) {
				return { ok: false, field: 'baseUrl', code: 'invalid-url' };
			}
			try {
				const parsed = new URL(url);
				const host = parsed.hostname.toLowerCase();
				if (!host || host === '169.254.169.254' || host === 'metadata.google.internal' || host === '[fd00:ec2::254]') {
					return { ok: false, field: 'baseUrl', code: 'invalid-url' };
				}
			} catch {
				return { ok: false, field: 'baseUrl', code: 'invalid-url' };
			}
			if (!models.split(/[,\n;，、]+/).some((m) => /^\S{1,200}$/.test(m.trim()))) {
				return { ok: false, field: 'models', code: 'invalid-models' };
			}
			return { ok: true, id, baseUrl: url, models };
		}
