		// ── 进阶质感：统一设计 Token 与作用域隔离样式注入 ─────────────────────────
		// 判据取 DOM 里有没有该 <style>，不用模块标记：宿主清空 head 后仍能补回。
		// 所有语义色均映射到 DSH 宿主原生 --dsw-alias-* token（并带稳健回退），
		// 在 html[data-dsh-glass] 下自动联动 --dsh-glass-* 材质，不另起一套玻璃。
		const POLISH_CSS = [
			/* ① 统一语义 Token（供 pool-credits / panel / codearts 三面共享） */
			':root,body{',
			'--cp-brand:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#4c7cf3));',
			'--cp-brand-soft:color-mix(in srgb,var(--cp-brand) 12%,transparent);',
			'--cp-brand-border:color-mix(in srgb,var(--cp-brand) 32%,transparent);',
			'--cp-ok:var(--dsw-alias-state-success-primary,#2e9e6b);',
			'--cp-ok-soft:color-mix(in srgb,var(--cp-ok) 13%,transparent);',
			'--cp-warn:var(--dsw-alias-state-warn-primary,#d99316);',
			'--cp-warn-soft:color-mix(in srgb,var(--cp-warn) 14%,transparent);',
			'--cp-err:var(--dsw-alias-state-error-primary,#dc4c46);',
			'--cp-err-soft:color-mix(in srgb,var(--cp-err) 13%,transparent);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#ffffff);',
			'--cp-bg-2:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));',
			'--cp-bg-3:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.14));',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.09));',
			'--cp-border-1:var(--dsw-alias-border-l2,rgba(127,127,127,.22));',
			'--cp-border-2:var(--dsw-alias-border-l3,rgba(127,127,127,.14));',
			'--cp-text-1:var(--dsw-alias-label-primary,#1f2328);',
			'--cp-text-2:var(--dsw-alias-label-secondary,#57606a);',
			'--cp-text-3:var(--dsw-alias-label-tertiary,#8b949e);',
			'--cp-font:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);',
			'--cp-mono:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);',
			'}',
			'html body[data-ds-dark-theme],:root[data-ds-dark-theme]{',
			'--cp-brand:var(--dsw-alias-brand-primary,var(--dsw-alias-state-business-primary,#6b9bff));',
			'--cp-brand-soft:color-mix(in srgb,var(--cp-brand) 16%,transparent);',
			'--cp-brand-border:color-mix(in srgb,var(--cp-brand) 38%,transparent);',
			'--cp-ok:var(--dsw-alias-state-success-primary,#3fb97a);',
			'--cp-ok-soft:color-mix(in srgb,var(--cp-ok) 16%,transparent);',
			'--cp-warn:var(--dsw-alias-state-warn-primary,#e5a93b);',
			'--cp-warn-soft:color-mix(in srgb,var(--cp-warn) 16%,transparent);',
			'--cp-err:var(--dsw-alias-state-error-primary,#f06a64);',
			'--cp-err-soft:color-mix(in srgb,var(--cp-err) 16%,transparent);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#1c1d21);',
			'--cp-bg-2:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.06));',
			'--cp-bg-3:var(--dsw-alias-bg-layer-3,rgba(255,255,255,.11));',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));',
			'--cp-border-1:var(--dsw-alias-border-l2,rgba(255,255,255,.16));',
			'--cp-border-2:var(--dsw-alias-border-l3,rgba(255,255,255,.10));',
			'--cp-text-1:var(--dsw-alias-label-primary,#e6edf3);',
			'--cp-text-2:var(--dsw-alias-label-secondary,#a9b1bc);',
			'--cp-text-3:var(--dsw-alias-label-tertiary,#7d8590);',
			'}',
			/* ② 弹层外壳：14px 圆角 + 宿主投影 + 1px 顶部内高光。 */
			'html body .dshc-glass{border-radius:14px!important;box-shadow:var(--dsw-shadow-lv2,0 12px 36px rgba(0,0,0,.20)),inset 0 1px 0 rgba(255,255,255,.45)!important;transition:box-shadow .18s ease,border-color .18s ease,background-color .18s ease}',
			'html body[data-ds-dark-theme] .dshc-glass{box-shadow:var(--dsw-shadow-lv2,0 14px 40px rgba(0,0,0,.42)),inset 0 1px 0 rgba(255,255,255,.08)!important}',
			/* ③ 平铺卡片与表面：精致内高光 + 轻柔悬停抬升。 */
			'html body .dshc-surface,html body .dca-acc,html body .dcp-card,html body .dcp-lib__opts,html body .dcp-usage__stat,html body .dcp-switch,html body .dshc-card-row{box-shadow:inset 0 1px 0 rgba(255,255,255,.32);transition:box-shadow .16s ease,border-color .16s ease,background-color .16s ease}',
			'html body[data-ds-dark-theme] .dshc-surface,html body[data-ds-dark-theme] .dca-acc,html body[data-ds-dark-theme] .dcp-card,html body[data-ds-dark-theme] .dcp-lib__opts,html body[data-ds-dark-theme] .dcp-usage__stat,html body[data-ds-dark-theme] .dcp-switch,html body[data-ds-dark-theme] .dshc-card-row{box-shadow:inset 0 1px 0 rgba(255,255,255,.06)}',
			'html body .dshc-surface:hover,html body .dca-acc:hover,html body .dshc-card-row:hover{border-color:var(--cp-border-1)}',
			/* ④ 交互过渡与数据条动画。 */
			'html body .dca-btn,html body .dca-input,html body .dca-chip,html body .dcp-more,html body .dcp-usage__tab,html body .dshc-btn{transition:background-color .15s ease,color .15s ease,border-color .15s ease,box-shadow .15s ease,transform .12s ease}',
			'html body .dcp-row__barfill,html body .dca-bar__in,html body .dshc-polish-bar,html body .dcp-card__barfill{transition:width .4s var(--ds-ease-in-out,ease)}',
			'html body .dcp-usage__trend-bar{transition:height .4s var(--ds-ease-in-out,ease),opacity .15s ease}',
			/* ⑤ 关键帧动画：入场、刷新旋转、正在燃烧呼吸点。 */
			'@keyframes dshc-rise{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}',
			'@keyframes dcp-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}',
			'@keyframes dcp-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,var(--cp-brand) 45%,transparent)}50%{box-shadow:0 0 0 4px transparent}}',
			'html:not([data-dsh-glass]) body .dshc-glass{animation:dshc-rise .18s var(--ds-ease-out,ease-out) both}',
			'html body .dshc-surface,html body .dshc-polish-dca{animation:dshc-rise .18s var(--ds-ease-out,ease-out) both}',
			'html body .dcp-spin{animation:dcp-spin .9s linear infinite}',
			'html body .dcp-pulse{animation:dcp-pulse 2s ease-in-out infinite}',
			/* ⑥ codex 玻璃联动：弹层接同一套材质拿到真毛玻璃并兼顾复杂壁纸可读性。 */
			'html[data-dsh-glass] body .dshc-glass{background:color-mix(in srgb,var(--dsh-glass-card-raised,var(--cp-bg-1)) 92%,var(--cp-bg-1))!important;border-color:var(--dsh-glass-rim,var(--cp-border-1))!important;box-shadow:var(--dsh-glass-drop,var(--dsw-shadow-lv2,0 10px 32px rgba(0,0,0,.2))),var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.1))!important;-webkit-backdrop-filter:blur(var(--dsh-glass-blur,14px));backdrop-filter:blur(var(--dsh-glass-blur,14px))}',
			'html[data-dsh-glass] body .dshc-surface,html[data-dsh-glass] body .dca-acc,html[data-dsh-glass] body .dcp-card,html[data-dsh-glass] body .dcp-lib__opts,html[data-dsh-glass] body .dcp-usage__stat,html[data-dsh-glass] body .dcp-switch,html[data-dsh-glass] body .dshc-card-row{border-color:var(--dsh-glass-rim-soft,var(--cp-border-2));box-shadow:var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.08))}',
			'html[data-dsh-glass] body .dcp-total{outline:1px solid var(--dsh-glass-rim-soft,var(--cp-border-2));outline-offset:-1px}',
			/* ⑦ 尊重系统「减弱动效」。 */
			'@media (prefers-reduced-motion: reduce){html body [class*="dshc-"],html body [class*="dcp-"],html body [class*="dca-"]{animation:none!important;transition:none!important;scroll-behavior:auto!important}}',
		].join('');
		function ensurePolishStyle() {
			if (typeof document === 'undefined' || !document.head) return;
			const existing = document.head.querySelector('style[data-dsh-camel-polish]');
			if (existing !== null) {
				if (existing.textContent !== POLISH_CSS) existing.textContent = POLISH_CSS;
				return;
			}
			const node = document.createElement('style');
			node.setAttribute('data-dsh-camel-polish', '');
			node.textContent = POLISH_CSS;
			document.head.appendChild(node);
		}
