		// ══ 驼峰积分池 · 剩余额度专用面板（独立于渠道中心之外的第 5 份贡献）══
		// 数据源：GET /plugins/dsh-pool/status[?refresh=1]、/plugins/dsh-connect/settings、/plugins/dsh-connect/usage
		// 交互要点：侧栏与弹窗共用一份状态（不再双请求）；5 页签（概览 / 模型 / 用量 / 到期 / 设置）；
		// 实时熔断倒计时；标签式添加路由抽屉（防竞态轮询）；自动签到可视化开关；
		// 焦点管理与无障碍语义；页面隐藏暂停轮询、可见时补刷；错误/过期/关闭态明确提示；一键复制摘要。
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

		const react = require('react');
		let reactDom;
		try { reactDom = require('react-dom'); } catch { /* 旧宿主允许面板就地渲染 */ }
		const portal = typeof reactDom?.createPortal === 'function' ? reactDom.createPortal : node => node;

		const POOL_STATUS_PATH = '/plugins/dsh-pool/status';
		const POOL_BREAKERS_PATH = '/plugins/dsh-pool/breakers';
		const POOL_CHECKIN_PATH = '/plugins/dsh-connect/checkin';
		const POOL_SETTINGS_PATH = '/plugins/dsh-connect/settings';
		const POOL_PANEL_ID = 'dsh-camel-pool-credits-panel';
		const POLL_MS = 120000;
		const STYLE_ID = 'dsh-camel-pool-credits-style';
		const REQUEST_TIMEOUT_MS = 12000;
		const STALE_MS = 300000;
		const AUTO_EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
		const AUTO_EFFORT_SLOT_ID = 'dsh-camel-pool-auto-effort';
		const LOW_CREDIT = 500;
		const COLLAPSED_COUNT = 8;
		const EXPIRY_PREVIEW_COUNT = 2;
		const ATTENTION_PREVIEW_COUNT = 3;

		function ensureStyle() {
		try { ensurePolishStyle(); } catch (error) { console.warn('[dsh-camel-pool] theme unavailable, using panel defaults', error?.name); }
		if (typeof document === 'undefined' || !document.head) return;
		const existing = document.getElementById(STYLE_ID);
		if (existing !== null) {
		if (existing.textContent !== PCSS) existing.textContent = PCSS;
		return;
		}
		const node = document.createElement('style');
		node.id = STYLE_ID;
		node.textContent = PCSS;
		document.head.appendChild(node);
		}
		const POOL_ICON = react.createElement('svg', {
		width: '16', height: '16', viewBox: '0 0 16 16', fill: 'none',
		stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		},
		react.createElement('path', { d: 'M2 11.5h12M3 11.5V8m3.3 3.5V5.5m3.4 6V7m3.3 4.5V3.5' }),
		react.createElement('path', { d: 'M2.5 3.2c2-1.6 4-1.6 5.5 0 1.5-1.6 3.5-1.6 5.5 0' }),
		);

		const h = react.createElement;
		const glyph = (d, size, className) => h('svg', {
			width: size, height: size, viewBox: '0 0 16 16', fill: 'none', className,
			stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		}, h('path', { d }));
		const REFRESH_PATH = 'M13.2 8a5.2 5.2 0 1 1-1.5-3.7M13.4 2.2v2.6h-2.6';
		const CLOSE_PATH = 'M4 4l8 8M12 4l-8 8';
		const icons = {
			overview: 'M2 2h5v5H2zM10 2h4v5h-4zM2 10h5v4H2zM10 10h4v4h-4z',
			models: 'M8 1.5 14.5 5 8 8.5 1.5 5zM1.5 8.2 8 11.7l6.5-3.5M1.5 11.3 8 14.7l6.5-3.4',
			calendar: 'M2 3h12v11H2zM2 6h12M5 1v4M11 1v4M5 9h2M9 9h2',
			usage: 'M2 2v12h12M5.5 10V7M9 10V3M12.5 10V5',
			detail: 'M2 5h2m4 0h6M2 11h6m4 0h2M8 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M12 11a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
			packs: 'M2 5 8 2l6 3v6l-6 3-6-3zM2 5l6 3 6-3M8 8v6M5 3.5l6 3',
			routes: 'M2 6v4h4V6zM10 2v4h4V2zM10 10v4h4v-4zM6 8h2V4h2M8 8v4h2',
			checkin: 'M3 3h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5 1.5v3M11 1.5v3M2 6.5h12M5.5 10l1.7 1.7 3.3-3.2',
			copy: 'M6 6h8v8H6zM10 3V2H2v8h1',
			search: 'M11.7 6.7a5 5 0 1 1-10 0 5 5 0 1 1 10 0M10.3 10.3l4 4',
			voucher: 'M1.5 3.5h13v3a1.5 1.5 0 0 0 0 3v3h-13v-3a1.5 1.5 0 0 0 0-3zM10 3.5V5M10 7v2M10 11v1.5',
			time: 'M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 1 1 12.4 0M8 4.5V8l2.5 1.5',
			expand: 'M2 6V2h4M10 2h4v4M2 10v4h4M10 14h4v-4',
			compact: 'M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4',
		};
		const chevron = open => glyph('M6 3.5 10.5 8 6 12.5', 12, 'dcp-chev' + (open ? ' dcp-chev--open' : ''));
		// 顺序色只由扣费名次决定：余额条的色段和路由列表的编号块必须取同一个值，第 5 位起合并为中性色。
		const seqClass = rank => 'dcp-seq--' + (rank > 0 ? Math.min(rank, 5) : 0);
		const routeRank = r => { const n = Number(r?.consumeRank); return n > 0 ? n : 0; };
		const byRank = (a, b) => (routeRank(a) || Infinity) - (routeRank(b) || Infinity) || 0;
