		// ── 进阶质感：统一设计 Token 与作用域隔离样式注入 ─────────────────────────
		// 判据取 DOM 里有没有该 <style>，不用模块标记：宿主清空 head 后仍能补回。
		// 所有语义色均映射到 DSH 宿主原生 --dsw-alias-* token（并带稳健回退），
		// 在 html[data-dsh-glass] 下自动联动 --dsh-glass-* 材质，不另起一套玻璃。
		const POLISH_CSS = [
			/* ① 统一语义 Token（供 pool-credits / panel / codearts 三面共享） */
			'.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap{',
			'--cp-brand:#2563eb;',
			'--cp-brand-solid:#2563eb;',
			'--cp-brand-solid-hover:#1d4ed8;',
			'--cp-brand-fg:#ffffff;',
			'--cp-brand-soft:rgba(37,99,235,.10);',
			'--cp-brand-border:rgba(37,99,235,.30);',
			'--cp-ok:#15803d;',
			'--cp-ok-bar:#22c55e;',
			'--cp-ok-soft:rgba(22,163,74,.11);',
			'--cp-ok-border:rgba(22,163,74,.30);',
			'--cp-warn:#b45309;',
			'--cp-warn-bar:#f59e0b;',
			'--cp-warn-soft:rgba(217,119,6,.12);',
			'--cp-warn-border:rgba(217,119,6,.32);',
			'--cp-err:#c81e1e;',
			'--cp-err-bar:#ef4444;',
			'--cp-err-soft:rgba(220,38,38,.10);',
			'--cp-err-border:rgba(220,38,38,.30);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#ffffff);',
			'--cp-bg-2:var(--dsw-alias-bg-layer-2,rgba(15,23,42,.045));',
			'--cp-bg-3:var(--dsw-alias-bg-layer-3,rgba(15,23,42,.085));',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(15,23,42,.07));',
			'--cp-border-1:var(--dsw-alias-border-l2,rgba(15,23,42,.18));',
			'--cp-border-2:var(--dsw-alias-border-l3,rgba(15,23,42,.11));',
			'--cp-text-1:var(--dsw-alias-label-primary,#18181b);',
			'--cp-text-2:var(--dsw-alias-label-secondary,#475569);',
			'--cp-text-3:#64748b;',
			'--cp-font:var(--dsw-font-family,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif);',
			'--cp-mono:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);',
			'}',
			':is(html[data-ds-dark-theme],body[data-ds-dark-theme],html[data-theme="dark"],body[data-theme="dark"]) :is(.dcp-pop,.dcp-side,.dshc-surface,.dshc-config,.dca-wrap){',
			'--cp-brand:#7ab3ff;',
			'--cp-brand-solid:#2f6df0;',
			'--cp-brand-solid-hover:#407cf6;',
			'--cp-brand-fg:#ffffff;',
			'--cp-brand-soft:rgba(96,165,250,.18);',
			'--cp-brand-border:rgba(122,179,255,.42);',
			'--cp-ok:#4ade80;',
			'--cp-ok-bar:#34d399;',
			'--cp-ok-soft:rgba(74,222,128,.16);',
			'--cp-ok-border:rgba(74,222,128,.38);',
			'--cp-warn:#fbbf24;',
			'--cp-warn-bar:#f59e0b;',
			'--cp-warn-soft:rgba(251,191,36,.16);',
			'--cp-warn-border:rgba(251,191,36,.38);',
			'--cp-err:#f87171;',
			'--cp-err-bar:#ef4444;',
			'--cp-err-soft:rgba(248,113,113,.16);',
			'--cp-err-border:rgba(248,113,113,.38);',
			'--cp-bg-1:var(--dsw-alias-bg-layer-1,#1c1e22);',
			'--cp-bg-2:var(--dsw-alias-bg-layer-2,rgba(255,255,255,.07));',
			'--cp-bg-3:var(--dsw-alias-bg-layer-3,rgba(255,255,255,.13));',
			'--cp-hover:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.11));',
			'--cp-border-1:rgba(255,255,255,.20);',
			'--cp-border-2:rgba(255,255,255,.12);',
			'--cp-text-1:var(--dsw-alias-label-primary,#f1f5f9);',
			'--cp-text-2:#d1d9e6;',
			'--cp-text-3:#a0aec0;',
			'}',
			'.dshc-config,.dshc-surface,.dca-wrap,.dcp-pop,.dcp-side{',
			'--cp-gap-sm:4px;--cp-gap-md:8px;--cp-gap-section:10px;--cp-gutter:14px;',
			'--cp-radius-control:8px;--cp-radius-card:12px;--cp-radius-panel:14px;',
			'--cp-size-caption:11px;--cp-size-body:12px;--cp-size-title:14px;',
			'}',
			'html body .dshc-config-tab:focus-visible,html body .dcp-pop :focus-visible,html body .dcp-side:focus-visible,html body .dshc-surface :focus-visible,html body .dca-wrap :focus-visible{outline:2px solid var(--cp-brand);outline-offset:2px}',
			'.dcp-pop [aria-busy="true"]:disabled,.dshc-surface [aria-busy="true"]:disabled,.dca-wrap [aria-busy="true"]:disabled{cursor:progress}',
			/* ② 弹层外壳：14px 圆角 + 宿主投影 + 1px 顶部内高光。 */
			'html body .dshc-glass{border-radius:var(--cp-radius-panel,14px)!important;box-shadow:var(--dsw-shadow-lv2,0 12px 36px rgba(0,0,0,.20)),inset 0 1px 0 rgba(255,255,255,.45)!important;transition:box-shadow .18s ease,border-color .18s ease,background-color .18s ease}',
			'html body[data-ds-dark-theme] .dshc-glass{box-shadow:var(--dsw-shadow-lv2,0 14px 40px rgba(0,0,0,.42)),inset 0 1px 0 rgba(255,255,255,.08)!important}',
			'html body[data-ds-dark-theme] .dcp-total{box-shadow:inset 0 1px 0 rgba(255,255,255,.08),0 4px 16px rgba(0,0,0,.24)}',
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
			'@media (prefers-reduced-motion: reduce){html body .dcp-pop,html body .dcp-pop *,html body .dcp-side,html body .dcp-side *,html body .dshc-surface,html body .dshc-surface *,html body .dshc-config,html body .dshc-config *,html body .dca-wrap,html body .dca-wrap *{animation:none!important;transition:none!important;scroll-behavior:auto!important}}',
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
