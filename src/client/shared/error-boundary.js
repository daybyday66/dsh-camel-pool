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
								padding: '8px 10px',
								borderRadius: '8px',
								border: '1px solid var(--dsw-alias-state-error-primary, #d9534f)',
								background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary, #d9534f) 10%, transparent)',
								color: 'var(--dsw-alias-label-primary, #ddd)',
								fontSize: '12px',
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
								padding: '2px 8px',
								borderRadius: '6px',
								border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.3))',
								background: 'transparent',
								color: 'inherit',
								fontSize: '11px',
								cursor: 'pointer',
							},
						}, retryLabel));
					}
					return this.props ? this.props.children : null;
				}
			}
			return ContributionErrorBoundary;
		}
