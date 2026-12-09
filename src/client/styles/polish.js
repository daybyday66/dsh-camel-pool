				// ── 进阶质感：作用域隔离的一次性样式注入 ─────────────────────────────
		// 判据取 DOM 里有没有该 <style>，不用模块标记：宿主清空 head 后仍能补回。
		// 基础层只用宿主原生 token，关掉 codex 玻璃时仍是原生观感；联动层只在
		// html[data-dsh-glass] 下复用 codex 的 --dsh-glass-* 材质，与其同一套
		// 背景 / 描边 / 投影 / 模糊，不另起一套玻璃，避免两套主题互相打架。
		const POLISH_CSS = [
			/* ① 弹层外壳：圆角对齐 codex 14px；保留宿主原生投影，叠一条 1px 内高光。 */
			'html body .dshc-glass{border-radius:14px!important;box-shadow:var(--dsw-shadow-lv2,0 8px 28px rgba(0,0,0,.18)),inset 0 1px 0 rgba(255,255,255,.45)!important;transition:box-shadow .15s ease,border-color .15s ease,background-color .15s ease}',
			'html body[data-ds-dark-theme] .dshc-glass{box-shadow:var(--dsw-shadow-lv2,0 8px 28px rgba(0,0,0,.18)),inset 0 1px 0 rgba(255,255,255,.08)!important}',
			/* ② 平铺卡片：只补表面，不改背景、不加模糊（与 codex 平铺玻璃模式一致）。 */
			'html body .dshc-surface,html body .dca-acc,html body .dcp-card,html body .dcp-lib__opts,html body .dcp-usage__stat,html body .dcp-switch{box-shadow:inset 0 1px 0 rgba(255,255,255,.35);transition:box-shadow .15s ease,border-color .15s ease,background-color .15s ease}',
			'html body[data-ds-dark-theme] .dshc-surface,html body[data-ds-dark-theme] .dca-acc,html body[data-ds-dark-theme] .dcp-card,html body[data-ds-dark-theme] .dcp-lib__opts,html body[data-ds-dark-theme] .dcp-usage__stat,html body[data-ds-dark-theme] .dcp-switch{box-shadow:inset 0 1px 0 rgba(255,255,255,.07)}',
			'html body .dshc-surface:hover,html body .dca-acc:hover{box-shadow:inset 0 1px 0 rgba(255,255,255,.45),0 4px 14px color-mix(in srgb,var(--dsw-alias-bg-mask-2,rgba(0,0,0,.35)) 16%,transparent)}',
			/* ③ 原本无过渡的控件补 150ms 颜色过渡；已有过渡的按钮/行保持原生，不覆盖。 */
			'html body .dca-btn,html body .dca-input,html body .dca-chip,html body .dcp-more,html body .dcp-usage__tab{transition:background-color .15s ease,color .15s ease,border-color .15s ease,box-shadow .15s ease}',
			'html body .dcp-btn:hover:not(:disabled),html body .dca-btn:hover:not(:disabled){box-shadow:inset 0 1px 0 rgba(255,255,255,.28)}',
			'html body[data-ds-dark-theme] .dcp-btn:hover:not(:disabled),html body[data-ds-dark-theme] .dca-btn:hover:not(:disabled){box-shadow:inset 0 1px 0 rgba(255,255,255,.08)}',
			/* ④ 数据条：数值刷新时宽度/高度平滑，不硬跳。 */
			'html body .dcp-row__barfill,html body .dca-bar__in,html body .dshc-polish-bar{transition:width .4s var(--ds-ease-in-out,ease)}',
			'html body .dcp-usage__trend-bar{transition:height .4s var(--ds-ease-in-out,ease),opacity .15s ease}',
			/* ⑤ 进场：codex 玻璃未启用时弹层淡入；启用时交给 codex 自带 dialog 动效，避免叠两层。 */
			'@keyframes dshc-rise{from{opacity:0;transform:translateY(2px)}to{opacity:1;transform:none}}',
			'html:not([data-dsh-glass]) body .dshc-glass{animation:dshc-rise .18s var(--ds-ease-out,ease-out) both}',
			'html body .dshc-surface,html body .dshc-polish-dca{animation:dshc-rise .18s var(--ds-ease-out,ease-out) both}',
			/* ⑥ codex 玻璃联动：弹层接同一套材质拿到真毛玻璃并兼顾复杂壁纸可读性；卡片只换描边与内高光，仍不开模糊。 */
			'html[data-dsh-glass] body .dshc-glass{background:color-mix(in srgb,var(--dsh-glass-card-raised,var(--dsw-alias-bg-layer-1)) 92%,var(--dsw-alias-bg-layer-1))!important;border-color:var(--dsh-glass-rim,var(--dsw-alias-border-l2))!important;box-shadow:var(--dsh-glass-drop,var(--dsw-shadow-lv2,0 8px 28px rgba(0,0,0,.18))),var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.1))!important;-webkit-backdrop-filter:blur(var(--dsh-glass-blur,14px));backdrop-filter:blur(var(--dsh-glass-blur,14px))}',
			'html[data-dsh-glass] body .dshc-surface,html[data-dsh-glass] body .dca-acc,html[data-dsh-glass] body .dcp-card,html[data-dsh-glass] body .dcp-lib__opts,html[data-dsh-glass] body .dcp-usage__stat,html[data-dsh-glass] body .dcp-switch{border-color:var(--dsh-glass-rim-soft,var(--dsw-alias-border-l2));box-shadow:var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.08))}',
			'html[data-dsh-glass] body .dshc-surface:hover,html[data-dsh-glass] body .dca-acc:hover{border-color:var(--dsh-glass-rim,var(--dsw-alias-border-l2));box-shadow:var(--dsh-glass-edge,inset 0 1px 0 rgba(255,255,255,.08)),var(--dsh-glass-drop,0 8px 24px rgba(0,0,0,.08))}',
			'html[data-dsh-glass] body .dcp-total{outline:1px solid var(--dsh-glass-rim-soft,var(--dsw-alias-border-l2));outline-offset:-1px}',
			/* ⑦ 尊重系统「减弱动效」。 */
			'@media (prefers-reduced-motion: reduce){html body [class*="dshc-"],html body [class*="dcp-"],html body [class*="dca-"]{animation:none!important;transition:none!important;scroll-behavior:auto!important}}',
		].join('');
		function ensurePolishStyle() {
			if (typeof document === 'undefined' || !document.head) return;
			if (document.head.querySelector('style[data-dsh-camel-polish]') !== null) return;
			const node = document.createElement('style');
			node.setAttribute('data-dsh-camel-polish', '');
			node.textContent = POLISH_CSS;
			document.head.appendChild(node);
		}
