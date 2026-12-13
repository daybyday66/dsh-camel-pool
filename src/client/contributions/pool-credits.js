		// ══ 驼峰积分池 · 剩余额度专用面板（独立于渠道中心之外的第 5 份贡献）══
		// 数据源：GET /plugins/dsh-pool/status[?refresh=1]、/plugins/dsh-connect/settings、/plugins/dsh-connect/usage
		// 交互要点：侧栏与弹窗共用一份状态（不再双请求）；4 页签清晰分区（概览 / 模型 / 用量 / 设置）；
		// 实时熔断倒计时；标签式添加路由抽屉（防竞态轮询）；自动签到可视化开关；
		// 焦点管理与无障碍语义；页面隐藏暂停轮询、可见时补刷；错误/过期/关闭态明确提示；一键复制摘要。
		const poolCreditsClient = (() => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

		const react = require('react');
		const reactDom = require('react-dom');

		const POOL_STATUS_PATH = '/plugins/dsh-pool/status';
		const POOL_BREAKERS_PATH = '/plugins/dsh-pool/breakers';
		const POOL_CHECKIN_PATH = '/plugins/dsh-connect/checkin';
		const POOL_SETTINGS_PATH = '/plugins/dsh-connect/settings';
		const POOL_USAGE_PATH = '/plugins/dsh-connect/usage';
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

		const zh = {
		nav: '驼峰积分池',
		panelTitle: '驼峰积分池',
		caTitle: 'CodeArts 积分池',
		caShort: 'CodeArts',
		caOk: '正常',
		caTokenExpired: '凭据已过期，需重新登录',
		caReadFailed: '积分/额度接口暂时异常',
		caNetwork: '网络异常，自动续期重试中',
		caRetry: '立即重试',
		caRetrying: '重试中…',
		caStale: '凭据待续期',
		caNoCredits: '暂无可用余额',
		caSignedOut: '未接入',
		caRelogin: '重新登录',
		caLoggingIn: '准备中…',
		caRefresh: '刷新余额',
		caLoginFailed: 'CodeArts 登录启动失败：{error}',
		caRetryFailed: 'CodeArts 重试失败：{error}',
		expiryTitle: '近期到期',
		expiryNone: '暂无到期数据',
		expiryMissing: '{count} 条未提供到期',
		expiryEstimated: '估算',
		expiryMore: '+{count} 项',
		routeStale: '离线 · {time}',
		routeStaleHint: '上游暂时连不上，显示的是上一次成功读取的余额',
		triggerHint: '查看积分池剩余额度、渠道路由与套餐明细',
		remaining: '积分池可用余额',
		loading: '读取中…',
		unavailable: '额度暂不可用',
		stale: '数据可能已过期，建议刷新',
		refresh: '刷新',
		refreshing: '刷新中…',
		close: '关闭面板',
		copy: '复制摘要',
		copied: '已复制',
		checkinAll: '一键签到',
		checkinBusy: '签到中…',
		checkinDone: '已提交领取',
		checkinFailed: '签到失败',
		checkinHint: '自动签到由宿主在打开界面时幂等领取，这里可手动补领',
		autoCheckin: '自动签到',
		autoCheckinOn: '已开启',
		autoCheckinOff: '已关闭',
		autoCheckinHint: '打开界面时自动领取可领签到',
		autoCheckinShort: '打开界面自动领签到',
		active: '运行中',
		inactive: '已关闭',
		disabledHint: '积分池已关闭，下拉恢复各平台原生分组',
		effortAuto: '自动最高思考档',
		order: '路由顺序',
		orderCredits: '按剩余额度优先',
		orderVoucher: '代金券优先',
		models: '{count} 模型',
		routes: '{count} 路由',
		routesTitle: '渠道路由',
		noRoutes: '暂无路由',
		accountsTitle: '套餐明细',
		searchPlaceholder: '搜索渠道或套餐…',
		hideZero: '仅看可用 ({count})',
		showZero: '全部套餐 ({count})',
		showAll: '展开全部 {count} 项',
		showLess: '收起',
		noMatch: '没有匹配的套餐',
		broken: '熔断 {count}',
		brokenNone: '无熔断',
		voucher: '代金券',
		remainingShort: '{value}',
		unlimitedQuota: '不限额',
		packages: '{count} 套餐',
		patch: '内核 {patch}',
		fetchedAt: '更新于 {time}',
		justNow: '刚刚',
		secondsAgo: '{n} 秒前',
		minutesAgo: '{n} 分前',
		hoursAgo: '{n} 小时前',
		errorTitle: '读取失败',
		retry: '重试',
		lowCredit: '偏低',
		probing: '探测中',
		routeError: '不可用',
		dialogLabel: '驼峰积分池额度面板',
		summaryCopied: '额度摘要已写入剪贴板',
		updatedLive: '额度已更新',
		costFirst: '按性价比排序',
		costFirstHint: '只重排这批精选模型：免费优先，其余按倍率从低到高',
		costFirstShort: '免费优先，低倍率靠前',
		voucherFirstPref: '代金券优先',
		voucherFirstHint: '开启后先走代金券；关闭时按积分最早过期顺序调用',
		voucherFirstShort: '先扣代金券，否则按到期',
		poolEnabled: '启用积分池',
		poolEnabledHint: '开 → 下拉只显示合并模型；关 → 下拉恢复各平台原生分组（可选不同平台）',
		poolEnabledShort: '合并各渠道模型到统一下拉列表',
		voucherBalance: '阿里云百炼代金券',
		voucherSpend: '已用 {value}',
		voucherBudget: '总额 {value}',
		expiresSoonest: '到期 {time}',
		coupons: '{count} 张券',
		freeUntil: '免费至 {time}',
		freeLeft: '剩 {d}天{h}小时',
		freeNow: '限时免费',
		noOffers: '当前没有限时免费模型',
		modelOffers: '限时免费',
		expiry: '到期 {time}',
		rate: '倍率 {value}',
		sortBy: '列表排序',
		modelLibrary: '模型库',
		curatedCount: '精选 {count}',
		curatedBadge: '白名单',
		routeSource: '来源',
		libFree: '免费',
		libHint: '对话模型下拉即此列表',
		showRoutes: '显示路由来源',
		showRoutesHint: '打开后在模型名后标注来自哪个渠道；关闭时下拉只显示干净模型名',
		showRoutesShort: '在模型名后标注渠道来源',
		autoBoost: '切模型自动提档',
		autoBoostHint: '打开后切模型会自动把思考强度拉到最高档（更慢更细）；默认关闭，保留你选的强度',
		autoBoostShort: '切换时拉满思考强度',
		burnExpiring: '当日积分优先烧',
		burnExpiringHint: '打开后优先消耗当天午夜就作废的签到余额（如华为每日 100 积分），烧完自动切别的路由；默认开启',
		burnExpiringShort: '优先消耗当日作废签到额度',
		libOptsTitle: '路由与显示偏好',
		usageTitle: '用量统计',
		detailTitle: '设置与套餐',
		tabOverview: '概览',
		tabModels: '模型',
		tabUsage: '用量',
		tabDetail: '设置',
		usageDay: '今日',
		usageWeek: '本周',
		usageMonth: '本月',
		usageAll: '累计',
		usageRange: '区间',
		usageCredits: '积分消耗',
		usageTokens: 'Token 合计',
		usageInput: '输入',
		usageOutput: '输出',
		usageCache: '缓存命中',
		usageRequests: '请求 / 失败',
		usageByPlatform: '按平台分布',
		usageEmpty: '暂无用量记录',
		usageTopModels: '常用',
		usageTrend: '近 14 天趋势',
		usageLedger: '账本',
		usageNote: '积分为余额下降量估算，含套餐重置/赠包过期等非消费变动，仅供参考；Token 取响应 usage 字段',
		usageWarn: '累计积分消耗含非消费性余额变动（套餐重置 / 赠送包过期），仅供参考，不等于实际扣费',
		usageFailed: '用量读取失败',
		usageSuccess: '成功率 {value}%',
		usageShare: '占请求 {value}%',
		showIdle: '显示空闲平台 ({count})',
		hideIdle: '隐藏空闲平台',
		addRoute: '添加路由',
		addRouteHide: '收起',
		addIntro: '选择平台后点「登录」在浏览器完成授权，凭据自动入池。',
		addLoading: '读取渠道…',
		addWorkbuddy: 'WorkBuddy',
		addTrae: 'Trae',
		addQoder: 'Qoder',
		addCodearts: 'CodeArts',
		addDoubao: '豆包工作',
		addCustomPlatform: '第三方 API',
		addLogin: '登录',
		addRelogin: '重新登录',
		addLoggingIn: '登录中…',
		addWaiting: '已在浏览器打开登录页，请在那里完成登录…',
		addLoginDone: '已登录：{name}',
		addLoginFailed: '登录没完成：{error}',
		addTimeout: '等太久了（15 分钟），重新点一次登录',
		addNoBrowserLogin: '这条线路没有浏览器登录，只能粘贴凭据',
		addSignedOut: '未登录',
		addUnavailable: '重启 DSH 后可用',
		addRestartHint: '槽位 {id} 已建，重启 DSH 后才有登录入口',
		addNewSlot: '＋ 新建槽位',
		addSlotId: '渠道 ID',
		addCreating: '处理中…',
		addNeedId: '先填渠道 ID',
		addPatLabel: '粘贴 PAT（pt- 开头）',
		addPatSave: '保存 PAT',
		addPatSaved: 'PAT 已保存，插件最多 30 秒内读到',
		addNeedPat: '先粘贴 PAT',
		addCustomIntro: '任意 OpenAI 兼容上游：填地址、请求路径、模型清单和 API Key。',
		addCustomId: '渠道 ID（小写字母开头）',
		addCustomBase: '上游地址，如 https://api.example.com/v1',
		addCustomPath: '请求路径，如 /chat/completions',
		addCustomModels: '模型清单（逗号或换行分隔）',
		addCustomKey: 'API Key',
		addCustomSubmit: '创建并写入凭据',
		addCustomDone: '已创建 {id}，重启 DSH 后进池',
		addNeedCustom: 'ID、地址、模型清单必填',
		addEmpty: '这个平台还没有槽位',
		sameAccount: '同号',
		sameAccountHint: '这些路由其实是同一个账号（{keys}，userId {id}）。桌面端同一时刻只能登一个 Trae 号，插件不会自动换号 —— 想分开就点「换号」用另一个号单独登录一次。',
		addRebind: '换号',
		addRebindHint: '用另一个账号登录，并把这一行改绑过去（不校验当前账号）',
		addKeepAccount: '这次登录只接受当前账号 {id}；要换号请点旁边的「换号」',
		deviceCollision: '撞设备号',
		deviceCollisionHint: '本槽与桌面端共用同一个设备号（{id}）但账号不同。两边续期会把对方判成 20403 —— 续期已停在这里，点「换号」用本槽自己的设备号重登一次即可自愈。',
		breakerTitle: '熔断冷却中',
		breakerClearAll: '全部重置',
		breakerClearOne: '清冷却',
		breakerCleared: '已重置 {count} 条熔断冷却',
		breakerClearFail: '重置冷却失败：{error}',
		breakerLeft: '熔断 {sec}s',
		burningNow: '当前燃烧',
		burnToday: '当日先烧 {value}',
		burnFirstBadge: '优先烧',
		orderBurnFirst: '优先烧 · 按到期优先',
		routePriority: '优先级 {p}',
		routeHiddenModels: '隐藏 {count}',
		routeDroppedModels: '过滤 {count}',
		modelIdCopied: '已复制模型 ID：{id}',
		cacheHitRate: '命中率 {value}%',
		mergeModels: '合并同名模型',
		mergeModelsShort: '跨渠道同名模型合并成一条',
		mergeModelsHint: '开启后跨渠道同名模型自动聚合；关闭后各渠道独立列出，便于绕过异常路由',
		libSearchPlaceholder: '搜索模型名或 ID…',
		libFilterAll: '全部',
		libFilterFree: '免费',
		libFilterReasoning: '推理',
		libRoutesDetail: '候选路由',
		libLatch: '当前粘性',
		libCtx: '{k}K 上下文',
		checkinSummary: '签到完成：新领 {claimed} · 已签 {done}',
		checkinSummaryFail: ' · 失败 {failed}',
		prefSaveFailed: '偏好保存失败：{error}',
		copyFailed: '剪贴板不可用',
		trendPeak: '峰值 {value} req',
		dismiss: '关闭提示',
		reqTimeout: '请求超时（{sec}s）',
		};
		const en = {
		nav: 'Camel Pool',
		panelTitle: 'Camel Pool',
		caTitle: 'CodeArts pool',
		caShort: 'CodeArts',
		caOk: 'OK',
		caTokenExpired: 'Credential expired, sign in again',
		caReadFailed: 'Credits endpoint temporarily unavailable',
		caNetwork: 'Network unavailable; renewal retry scheduled',
		caRetry: 'Retry now',
		caRetrying: 'Retrying…',
		caStale: 'Credential needs renewal',
		caNoCredits: 'No available credits',
		caSignedOut: 'Not connected',
		caRelogin: 'Sign in again',
		caLoggingIn: 'Preparing…',
		caRefresh: 'Refresh',
		caLoginFailed: 'Failed to start CodeArts login: {error}',
		caRetryFailed: 'CodeArts retry failed: {error}',
		expiryTitle: 'Expiring soon',
		expiryNone: 'No expiry data',
		expiryMissing: '{count} without expiry',
		expiryEstimated: 'est.',
		expiryMore: '+{count} more',
		routeStale: 'offline · {time}',
		routeStaleHint: 'upstream unreachable; showing the last good reading',
		triggerHint: 'Show pooled credits, routes and package details',
		remaining: 'Available Pool Credits',
		loading: 'Loading…',
		unavailable: 'Credits unavailable',
		stale: 'Data may be stale, refresh recommended',
		refresh: 'Refresh',
		refreshing: 'Refreshing…',
		close: 'Close panel',
		copy: 'Copy summary',
		copied: 'Copied',
		checkinAll: 'Check in all',
		checkinBusy: 'Checking in…',
		checkinDone: 'Submitted',
		checkinFailed: 'Failed',
		checkinHint: 'Host claims idempotently on open; use this for a manual retry',
		autoCheckin: 'Auto check-in',
		autoCheckinOn: 'On',
		autoCheckinOff: 'Off',
		autoCheckinHint: 'Claim available check-ins automatically when the UI opens',
		autoCheckinShort: 'Auto-claim on open',
		active: 'Active',
		inactive: 'Disabled',
		disabledHint: 'Pool is disabled; the picker falls back to native per-channel groups',
		effortAuto: 'Highest effort (auto)',
		order: 'Order',
		orderCredits: 'Credits first',
		orderVoucher: 'Voucher first',
		models: '{count} models',
		routes: '{count} routes',
		routesTitle: 'Channel routes',
		noRoutes: 'No routes',
		accountsTitle: 'Package details',
		searchPlaceholder: 'Search channel or package…',
		hideZero: 'Available ({count})',
		showZero: 'All ({count})',
		showAll: 'Show all {count}',
		showLess: 'Collapse',
		noMatch: 'No matching package',
		broken: 'broken {count}',
		brokenNone: 'Healthy',
		voucher: 'voucher',
		remainingShort: '{value}',
		unlimitedQuota: 'Unlimited',
		packages: '{count} pkgs',
		patch: 'kernel {patch}',
		fetchedAt: 'Updated {time}',
		justNow: 'just now',
		secondsAgo: '{n}s ago',
		minutesAgo: '{n}m ago',
		hoursAgo: '{n}h ago',
		errorTitle: 'Load failed',
		retry: 'Retry',
		lowCredit: 'Low',
		probing: 'Probing',
		routeError: 'Unavailable',
		dialogLabel: 'Camel Pool credits panel',
		summaryCopied: 'Summary copied to clipboard',
		updatedLive: 'Credits updated',
		costFirst: 'Sort by value',
		costFirstHint: 'Reorder only these curated models: free first, then lowest rate',
		costFirstShort: 'Free first, then lowest rate',
		voucherFirstPref: 'Voucher first',
		voucherFirstHint: 'Prefer vouchers; otherwise use credits expiring soonest',
		voucherFirstShort: 'Use vouchers before credits',
		poolEnabled: 'Enable pool',
		poolEnabledHint: 'On → picker lists merged models; off → native per-channel groups',
		poolEnabledShort: 'Merge all channels in model picker',
		voucherBalance: 'Aliyun Bailian vouchers',
		voucherSpend: 'used {value}',
		voucherBudget: 'budget {value}',
		expiresSoonest: 'exp {time}',
		coupons: '{count} coupons',
		freeUntil: 'Free until {time}',
		freeLeft: '{d}d {h}h left',
		freeNow: 'Limited-time free',
		noOffers: 'No limited-time free models right now',
		modelOffers: 'Free offers',
		expiry: 'exp {time}',
		rate: 'rate {value}',
		sortBy: 'List order',
		modelLibrary: 'Model library',
		curatedCount: '{count} curated',
		curatedBadge: 'allowlist',
		routeSource: 'via',
		libFree: 'Free',
		libHint: 'Mirrors conversation model picker',
		showRoutes: 'Show route source',
		showRoutesHint: 'On appends channel names; off keeps clean model names in the picker',
		showRoutesShort: 'Append channel name in picker',
		autoBoost: 'Auto-boost effort',
		autoBoostHint: 'When on, switching models raises thinking effort to the highest level (slower, deeper); off keeps your chosen effort',
		autoBoostShort: 'Max thinking effort on switch',
		burnExpiring: 'Burn expiring first',
		burnExpiringHint: 'When on, same-day check-in credits (e.g. Huawei daily 100) are consumed before other routes; on by default',
		burnExpiringShort: 'Prioritize same-day expiring credits',
		libOptsTitle: 'Routing & display preferences',
		usageTitle: 'Usage',
		detailTitle: 'Settings & packages',
		tabOverview: 'Overview',
		tabModels: 'Models',
		tabUsage: 'Usage',
		tabDetail: 'Settings',
		usageDay: 'Today',
		usageWeek: 'This week',
		usageMonth: 'This month',
		usageAll: 'All time',
		usageRange: 'Range',
		usageCredits: 'Credits used',
		usageTokens: 'Total tokens',
		usageInput: 'Input',
		usageOutput: 'Output',
		usageCache: 'Cache read',
		usageRequests: 'Requests / failed',
		usageByPlatform: 'By platform',
		usageEmpty: 'No usage yet',
		usageTopModels: 'Top',
		usageTrend: 'Last 14 days',
		usageLedger: 'Ledger',
		usageNote: 'credits estimated from balance drops (includes plan resets / bonus expiry), tokens from response usage',
		usageWarn: 'Cumulative credits include non-consumption balance changes (plan resets / bonus expiry); for reference only, not actual billing',
		usageFailed: 'Failed to load usage',
		usageSuccess: 'Success {value}%',
		usageShare: '{value}% of requests',
		showIdle: 'Show idle platforms ({count})',
		hideIdle: 'Hide idle platforms',
		addRoute: 'Add route',
		addRouteHide: 'Collapse',
		addIntro: 'Pick a platform and click Log in to sign in via browser; credentials join the pool automatically.',
		addLoading: 'Reading channels…',
		addWorkbuddy: 'WorkBuddy',
		addTrae: 'Trae',
		addQoder: 'Qoder',
		addCodearts: 'CodeArts',
		addDoubao: 'Doubao Work',
		addCustomPlatform: 'Third-party API',
		addLogin: 'Log in',
		addRelogin: 'Re-login',
		addLoggingIn: 'Logging in…',
		addWaiting: 'Login page opened in your browser — finish signing in there…',
		addLoginDone: 'Signed in: {name}',
		addLoginFailed: 'Login did not finish: {error}',
		addTimeout: 'Gave up after 15 minutes — click Log in again',
		addNoBrowserLogin: 'This provider has no browser login; paste its credential instead',
		addSignedOut: 'Not signed in',
		addUnavailable: 'Available after restart',
		addRestartHint: 'Slot {id} created; it gets a login route after you restart DSH',
		addNewSlot: '+ New slot',
		addSlotId: 'Channel ID',
		addCreating: 'Working…',
		addNeedId: 'Fill in a channel ID first',
		addPatLabel: 'Paste PAT (starts with pt-)',
		addPatSave: 'Save PAT',
		addPatSaved: 'PAT saved; the plugin picks it up within 30 seconds',
		addNeedPat: 'Paste a PAT first',
		addCustomIntro: 'Any OpenAI-compatible upstream: URL, path, model list and API key.',
		addCustomId: 'Channel ID (lowercase letter first)',
		addCustomBase: 'Upstream URL, e.g. https://api.example.com/v1',
		addCustomPath: 'Request path, e.g. /chat/completions',
		addCustomModels: 'Model list (comma or newline separated)',
		addCustomKey: 'API Key',
		addCustomSubmit: 'Create and save credential',
		addCustomDone: 'Created {id}; it joins the pool after a DSH restart',
		addNeedCustom: 'ID, URL and model list are required',
		addEmpty: 'No slot on this platform yet',
		sameAccount: 'same account',
		sameAccountHint: 'These routes are actually one account ({keys}, userId {id}). The desktop app can only hold one Trae login at a time, and the plugin will not switch accounts automatically — use "Switch account" to log this slot in with a different one.',
		addRebind: 'Switch account',
		addRebindHint: 'Log in with a different account and rebind this slot to it (current account not enforced)',
		addKeepAccount: 'This login only accepts the current account {id}; use "Switch account" next to it to change accounts',
		deviceCollision: 'device clash',
		deviceCollisionHint: 'This slot shares the desktop app device id ({id}) but not its account. Either side renewing would get the other marked 20403, so renewal is stopped here — click "Switch account" to log in with a device id of this slot\'s own and it heals itself.',
		breakerTitle: 'Active breakers',
		breakerClearAll: 'Reset all',
		breakerClearOne: 'Reset',
		breakerCleared: 'Cleared {count} breaker(s)',
		breakerClearFail: 'Failed to clear breaker: {error}',
		breakerLeft: 'cool {sec}s',
		burningNow: 'Burning',
		burnToday: 'Today {value}',
		burnFirstBadge: 'Priority burn',
		orderBurnFirst: 'Priority burn · Expiry',
		routePriority: 'Priority {p}',
		routeHiddenModels: 'Hidden {count}',
		routeDroppedModels: 'Filtered {count}',
		modelIdCopied: 'Copied model ID: {id}',
		cacheHitRate: 'Hit {value}%',
		mergeModels: 'Merge same models',
		mergeModelsShort: 'Combine identical models across channels',
		mergeModelsHint: 'When on, identical models merge into one entry; when off, each channel lists separately',
		libSearchPlaceholder: 'Search model name or ID…',
		libFilterAll: 'All',
		libFilterFree: 'Free',
		libFilterReasoning: 'Reasoning',
		libRoutesDetail: 'Candidate routes',
		libLatch: 'sticky',
		libCtx: '{k}K ctx',
		checkinSummary: 'Check-in: claimed {claimed} · done {done}',
		checkinSummaryFail: ' · failed {failed}',
		prefSaveFailed: 'Failed to save preference: {error}',
		copyFailed: 'Clipboard unavailable',
		trendPeak: 'Peak {value} req',
		dismiss: 'Dismiss',
		reqTimeout: 'Request timed out ({sec}s)',
		};

		function safeT(fn) {
		return (key, params) => {
		try {
		const raw = typeof fn === 'function' ? fn(key, params) : undefined;
		const base = typeof raw === 'string' && raw !== '' && raw !== key ? raw : (zh[key] ?? en[key] ?? key);
		if (params === undefined) return base;
		return String(base).replace(/\{(\w+)\}/g, (m, k) => (params[k] === undefined ? m : String(params[k])));
		} catch {
		return zh[key] ?? en[key] ?? key;
		}
		};
		}

		function errMsg(e, t, timeoutMs) {
		if (e && e.name === 'AbortError') return t ? t('reqTimeout', { sec: Math.round((timeoutMs || REQUEST_TIMEOUT_MS) / 1000) }) : 'Request timed out';
		return String((e && e.message) || e || 'Error');
		}

		function fmt(value) {
		if (value === null || value === undefined || value === '') return '—';
		const n = Number(value);
		if (!Number.isFinite(n)) return '—';
		return n.toLocaleString('zh-CN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });
		}
		function clock(ms) {
		if (!Number.isFinite(ms) || ms <= 0) return '';
		try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return ''; }
		}
		function toEpochMs(v) {
		if (v === undefined || v === null || v === '') return NaN;
		if (typeof v === 'number') {
		if (!Number.isFinite(v) || v <= 0) return NaN;
		return v < 1e12 ? v * 1000 : v;
		}
		const s = String(v).trim();
		if (s === '') return NaN;
		if (/^\d+(?:\.\d+)?$/.test(s)) {
		const n = Number(s);
		if (!Number.isFinite(n) || n <= 0) return NaN;
		return n < 1e12 ? n * 1000 : n;
		}
		return Date.parse(s);
		}
		function shortClock(v) {
		if (v === undefined || v === null || v === '') return '';
		const ms = toEpochMs(v);
		if (!Number.isFinite(ms) || ms <= 0) return String(v);
		const d = new Date(ms);
		const nowY = new Date().getFullYear();
		const y = d.getFullYear();
		const mo = String(d.getMonth() + 1).padStart(2, '0');
		const da = String(d.getDate()).padStart(2, '0');
		const hh = String(d.getHours()).padStart(2, '0');
		const mm = String(d.getMinutes()).padStart(2, '0');
		if (y !== nowY) return y + '-' + mo + '-' + da;
		return mo + '-' + da + ' ' + hh + ':' + mm;
		}
		function ago(ms, t) {
		if (!Number.isFinite(ms) || ms <= 0) return '';
		const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
		if (s < 5) return t('justNow');
		if (s < 60) return t('secondsAgo', { n: s });
		if (s < 3600) return t('minutesAgo', { n: Math.floor(s / 60) });
		return t('hoursAgo', { n: Math.floor(s / 3600) });
		}
		function pct(value, max) {
		const v = Number(value), m = Number(max);
		if (!Number.isFinite(v) || !Number.isFinite(m) || m <= 0 || v <= 0) return 0;
		return Math.max(2, Math.min(100, Math.round(v / m * 100)));
		}

		const PCSS = [
		'.dcp-side{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:7px 10px;border:0;border-radius:8px;background:transparent;color:inherit;font-size:13px;cursor:pointer;text-align:left;transition:background .15s ease,color .15s ease}',
		'.dcp-side:hover{background:var(--cp-hover,rgba(127,127,127,.10))}',
		'.dcp-side:focus-visible{background:var(--cp-hover,rgba(127,127,127,.10));outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:-2px}',
		'.dcp-side__ico{display:inline-flex;flex:none;width:16px;height:16px;color:var(--cp-ok,#2e9e6b)}',
		'.dcp-side__ico--warn{color:var(--cp-warn,#d99316)}',
		'.dcp-side__label{flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-side__value{flex:none;font-variant-numeric:tabular-nums;font-weight:600;font-size:12px;color:var(--cp-ok,#2e9e6b)}',
		'.dcp-side__value--warn{color:var(--cp-warn,#d99316)}',
		'.dcp-side__value--off{color:var(--cp-text-3,#888)}',
		'.dcp-side__dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--cp-ok,#2e9e6b)}',
		'.dcp-side__dot--warn{background:var(--cp-warn,#d99316)}',
		'.dcp-side__dot--off{background:var(--cp-text-3,#888)}',
		'.dcp-side--rail{justify-content:center;padding:7px 0;position:relative}',
		'.dcp-side--rail .dcp-side__label,.dcp-side--rail .dcp-side__value{display:none}',
		'.dcp-side--rail .dcp-side__dot{position:absolute;top:5px;right:5px;width:5px;height:5px}',
		'.dcp-pop{position:fixed;z-index:9999;box-sizing:border-box;display:flex;flex-direction:column;overflow:hidden;border-radius:14px;border:1px solid var(--cp-border-1,rgba(127,127,127,.22));background:var(--cp-bg-1,#fff);box-shadow:var(--dsw-shadow-lv2,0 12px 36px rgba(0,0,0,.22));color:var(--cp-text-1,#222);font-family:var(--cp-font);font-size:13px;backdrop-filter:blur(12px)}',
		'.dcp-pop:focus{outline:none}',
		'.dcp-head{display:flex;align-items:center;gap:8px;flex:none;padding:11px 14px 9px;border-bottom:1px solid var(--cp-border-2,rgba(127,127,127,.14));background:linear-gradient(135deg,color-mix(in srgb,var(--cp-brand,#4c7cf3) 9%,transparent),transparent 70%)}',
		'.dcp-head__badge{flex:none;width:24px;height:24px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;background:var(--cp-brand-soft);color:var(--cp-brand,#4c7cf3);border:1px solid var(--cp-brand-border)}',
		'.dcp-head__title{flex:1;min-width:0;display:flex;align-items:baseline;gap:8px;font-size:14px;font-weight:600;letter-spacing:.01em;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-head__state{flex:none;font-size:11px;font-weight:400;color:var(--cp-text-3,#888);font-variant-numeric:tabular-nums}',
		'.dcp-btn{flex:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:4px 10px;border:1px solid var(--cp-border-1,rgba(127,127,127,.22));border-radius:7px;background:var(--cp-bg-2);color:var(--cp-text-1);font-size:12px;font-weight:500;cursor:pointer;transition:background .15s ease,border-color .15s ease,opacity .15s ease}',
		'.dcp-btn:hover:not(:disabled){background:var(--cp-bg-3);border-color:var(--cp-brand-border)}',
		'.dcp-btn:focus-visible{background:var(--cp-hover,rgba(127,127,127,.1));outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		'.dcp-btn:disabled{opacity:.5;cursor:default}',
		'.dcp-btn--primary{border-color:var(--cp-brand-border);color:var(--cp-brand,#4c7cf3);background:var(--cp-brand-soft)}',
		'.dcp-btn--primary:hover:not(:disabled){background:color-mix(in srgb,var(--cp-brand,#4c7cf3) 24%,transparent)}',
		'.dcp-btn--solid{border-color:transparent;background:var(--cp-brand-solid,#2f6df0);color:var(--cp-brand-fg,#fff);font-weight:600}',
		'.dcp-btn--solid:hover:not(:disabled){background:var(--cp-brand-solid-hover,#407cf6)}',
		'.dcp-btn--sm{padding:2.5px 8px;font-size:11px;border-radius:6px}',
		'.dcp-btn--xs{padding:1px 6px;font-size:10px;border-radius:5px}',
		'.dcp-btn--icon{width:26px;height:26px;padding:0;font-size:15px;line-height:1}',
		'.dcp-live{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 14px;font-size:11px;color:var(--cp-warn,#d99316);background:var(--cp-warn-soft);border-bottom:1px solid var(--cp-border-2)}',
		'.dcp-live--err{color:var(--cp-err,#dc4c46);background:var(--cp-err-soft)}',
		'.dcp-live--sr{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}',
		'.dcp-toast{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 14px;font-size:11px;border-bottom:1px solid var(--cp-border-2);background:var(--cp-ok-soft);color:var(--cp-ok,#2e9e6b)}',
		'.dcp-toast--err{background:var(--cp-err-soft);color:var(--cp-err,#dc4c46)}',
		'.dcp-toast__text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-cabar{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:7px 14px;font-size:11px;border-bottom:1px solid var(--cp-border-2);color:var(--cp-text-2)}',
		'.dcp-cabar--warn{background:var(--cp-warn-soft);color:var(--cp-warn,#d99316)}',
		'.dcp-cabar__label{font-weight:600;flex:none}',
		'.dcp-cabar__value{flex:1;min-width:0;font-variant-numeric:tabular-nums;font-size:11px;font-weight:500}',
		'.dcp-cabar__tag{font-size:11px;opacity:.95}',
		'.dcp-brkbar{padding:8px 10px;margin-bottom:9px;border-radius:10px;border:1px solid color-mix(in srgb,var(--cp-warn) 34%,transparent);background:var(--cp-warn-soft);font-size:11px}',
		'.dcp-brkbar__head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}',
		'.dcp-brkbar__title{font-weight:600;color:var(--cp-warn,#d99316)}',
		'.dcp-brkbar__list{display:flex;flex-wrap:wrap;gap:5px}',
		'.dcp-brkbar__chip{display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:6px;background:var(--cp-bg-1);border:1px solid var(--cp-border-2);font-size:10.5px;font-variant-numeric:tabular-nums}',
		'.dcp-expbar{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;padding:5px 9px;margin-bottom:9px;border-radius:8px;font-size:10.5px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);color:var(--cp-text-3);overflow:hidden}',
		'.dcp-expbar--open{flex-wrap:wrap}',
		'.dcp-expbar__label{font-weight:600;flex:none;color:var(--cp-text-2);margin-right:2px}',
		'.dcp-expbar__chip{display:inline-flex;align-items:center;gap:3px;min-width:0;padding:1px 6px;border:1px solid var(--cp-border-1);border-radius:5px;background:var(--cp-bg-1)}',
		'.dcp-expbar__name{max-width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--cp-text-1)}',
		'.dcp-expbar__time{flex:none;font-variant-numeric:tabular-nums;color:var(--cp-text-2)}',
		'.dcp-expbar__chip--est{border-style:dashed;opacity:.92}',
		'.dcp-expbar__toggle{flex:none;margin-left:auto;padding:1px 6px;border:0;border-radius:4px;background:transparent;color:var(--cp-brand,#4c7cf3);font-size:10.5px;font-weight:600;cursor:pointer}',
		'.dcp-expbar__toggle:hover{background:var(--cp-hover)}',
		'.dcp-body{flex:1 1 auto;overflow:auto;padding:10px 14px 14px;scrollbar-width:thin;scroll-behavior:smooth}',
		'.dcp-total{padding:12px 13px;border-radius:12px;border:1px solid var(--cp-ok-border,rgba(74,222,128,.36));background:linear-gradient(145deg,color-mix(in srgb,var(--cp-ok,#2e9e6b) 11%,var(--cp-bg-1)),color-mix(in srgb,var(--cp-brand,#4c7cf3) 6%,var(--cp-bg-1)));box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 4px 16px color-mix(in srgb,var(--cp-ok,#2e9e6b) 8%,transparent);margin-bottom:9px}',
		'.dcp-total--off{border-color:var(--cp-border-1);background:var(--cp-bg-2);box-shadow:none}',
		'.dcp-total__top{display:flex;align-items:center;justify-content:space-between;gap:8px}',
		'.dcp-total__label{font-size:11px;font-weight:600;color:var(--cp-text-2);letter-spacing:.02em}',
		'.dcp-total__badges{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
		'.dcp-total__main{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-top:4px;flex-wrap:wrap}',
		'.dcp-total__value{font-size:28px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.15;letter-spacing:-.025em;color:var(--cp-ok,#2e9e6b)}',
		'.dcp-total__value--off{color:var(--cp-text-3)}',
		'.dcp-total__sub{margin-top:4px;font-size:11px;color:var(--cp-text-3)}',
		'.dcp-dist{display:flex;gap:2px;height:5px;border-radius:999px;overflow:hidden;margin-top:8px;background:color-mix(in srgb,var(--cp-text-3) 14%,transparent)}',
		'.dcp-dist__seg{height:100%;min-width:3px;transition:width .35s ease}',
		'.dcp-hero-actions{display:flex;align-items:center;gap:6px;margin-top:10px;padding-top:9px;border-top:1px solid color-mix(in srgb,var(--cp-border-2) 80%,transparent);flex-wrap:wrap}',
		'.dcp-meta{display:flex;flex-wrap:wrap;gap:4px 6px;font-size:11px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-meta__item{display:inline-flex;align-items:center;gap:3px}',
		'.dcp-sec{margin-top:11px}',
		'.dcp-sec:first-child{margin-top:0}',
		'.dcp-sec__head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px;flex-wrap:wrap}',
		'.dcp-sec__title{flex:1;min-width:0;display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;letter-spacing:.03em;color:var(--cp-text-2);text-transform:uppercase}',
		'.dcp-sec__title::before{content:" ";width:3px;height:11px;border-radius:2px;background:var(--cp-brand,#4c7cf3);opacity:.9}',
		'.dcp-routes-list{display:flex;flex-direction:column;gap:6px}',
		'.dcp-route-card{padding:8px 10px;border-radius:10px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2);transition:border-color .15s ease,background .15s ease}',
		'.dcp-route-card:hover{border-color:var(--cp-border-1);background:color-mix(in srgb,var(--cp-bg-2) 70%,var(--cp-bg-1))}',
		'.dcp-route-card--burn{border-color:var(--cp-brand-border);background:color-mix(in srgb,var(--cp-brand) 6%,var(--cp-bg-2))}',
		'.dcp-route-card--err{border-color:color-mix(in srgb,var(--cp-err) 35%,transparent)}',
		'.dcp-route-card__top{display:flex;align-items:center;gap:7px;width:100%;box-sizing:border-box;padding:0;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer;min-width:0}',
		'.dcp-route-card__top:focus-visible{outline:2px solid var(--cp-brand);outline-offset:2px;border-radius:5px}',
		'.dcp-rank{flex:none;padding:0 5px;border-radius:5px;font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;background:var(--cp-bg-3);color:var(--cp-text-2);border:1px solid var(--cp-border-2);line-height:16px}',
		'.dcp-rank--first{background:var(--cp-ok-soft);color:var(--cp-ok);border-color:var(--cp-ok-border)}',
		'.dcp-route-card__detail{margin-top:6px;padding-top:6px;border-top:1px dashed var(--cp-border-2);display:flex;flex-wrap:wrap;gap:4px 8px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-route-card__tags{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:5px}',
		'.dcp-row{display:flex;align-items:center;gap:8px;padding:6px 6px;border-bottom:1px solid var(--cp-border-2);border-radius:7px;transition:background .15s ease}',
		'.dcp-row:hover{background:var(--cp-hover)}',
		'.dcp-row:last-child{border-bottom:0}',
		'.dcp-row--zero{opacity:.52}',
		'.dcp-row__main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}',
		'.dcp-row__line{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap}',
		'.dcp-row__sub{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;margin-top:5px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-row__dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--cp-ok-bar,var(--cp-ok,#2e9e6b))}',
		'.dcp-row__dot--warn{background:var(--cp-warn-bar,var(--cp-warn,#d99316))}',
		'.dcp-row__dot--err{background:var(--cp-err-bar,var(--cp-err,#dc4c46))}',
		'.dcp-row__name{flex:1 1 auto;min-width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12.5px;font-weight:600;color:var(--cp-text-1)}',
		'.dcp-row__num{flex:none;font-variant-numeric:tabular-nums;font-size:12px;font-weight:700;color:var(--cp-text-1)}',
		'.dcp-row__bar{height:4px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 26%,transparent);overflow:hidden;margin-top:5px}',
		'.dcp-row__barfill{height:100%;border-radius:999px;background:var(--cp-ok-bar,var(--cp-ok,#2e9e6b))}',
		'.dcp-row__barfill--low{background:var(--cp-warn-bar,var(--cp-warn,#d99316))}',
		'.dcp-row__barfill--err{background:var(--cp-err-bar,var(--cp-err,#dc4c46))}',
		'.dcp-tag{flex:none;padding:1.5px 7px;border-radius:999px;border:1px solid var(--cp-border-2);font-size:10px;line-height:14px;font-weight:500;background:var(--cp-bg-3);color:var(--cp-text-2)}',
		'.dcp-tag--ok{background:var(--cp-ok-soft);border-color:var(--cp-ok-border);color:var(--cp-ok);font-weight:600}',
		'.dcp-tag--warn{background:var(--cp-warn-soft);border-color:var(--cp-warn-border);color:var(--cp-warn);font-weight:600}',
		'.dcp-tag--err{background:var(--cp-err-soft);border-color:var(--cp-err-border);color:var(--cp-err);font-weight:600}',
		'.dcp-tag--voucher{background:var(--cp-brand-soft);border-color:var(--cp-brand-border);color:var(--cp-brand);font-weight:600}',
		'.dcp-tag--burn{background:var(--cp-brand-soft);border-color:var(--cp-brand-border);color:var(--cp-brand);font-weight:600}',
		'.dcp-switch{display:flex;align-items:center;gap:8px;width:100%;box-sizing:border-box;padding:7px 9px;border:1px solid var(--cp-border-2);border-radius:9px;background:var(--cp-bg-2);color:inherit;font-size:11.5px;cursor:pointer;text-align:left;transition:background .15s ease,border-color .15s ease}',
		'.dcp-switch:hover:not(:disabled){background:var(--cp-hover);border-color:var(--cp-border-1)}',
		'.dcp-switch:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:-2px}',
		'.dcp-switch:disabled{opacity:.55;cursor:default}',
		'.dcp-switch__text{flex:1;min-width:0;font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-switch__hint{display:block;margin-top:1.5px;font-size:10px;font-weight:400;color:var(--cp-text-3);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-switch__track{flex:none;width:28px;height:16px;border-radius:999px;background:color-mix(in srgb,var(--cp-text-3) 34%,transparent);position:relative;transition:background .15s ease}',
		'.dcp-switch__track--on{background:var(--cp-brand-solid,#2f6df0)}',
		'.dcp-switch__knob{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .15s ease}',
		'.dcp-switch__track--on .dcp-switch__knob{transform:translateX(12px)}',
		'.dcp-filterbar{display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap}',
		'.dcp-input{flex:1;min-width:120px;box-sizing:border-box;padding:5.5px 9px;border:1px solid var(--cp-border-1);border-radius:8px;background:var(--cp-bg-1);color:inherit;font-size:11.5px;transition:border-color .15s ease}',
		'.dcp-input:focus-visible{outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px;border-color:var(--cp-brand)}',
		'.dcp-more{margin-top:6px;width:100%;padding:5px;border:1px dashed var(--cp-border-1);border-radius:8px;background:transparent;color:var(--cp-text-2);font-size:11px;font-weight:500;cursor:pointer;transition:background .15s ease}',
		'.dcp-more:hover{background:var(--cp-hover)}',
		'.dcp-more:focus-visible{background:var(--cp-hover);outline:2px solid var(--cp-brand,#4c7cf3);outline-offset:1px}',
		'.dcp-note{margin-top:10px;padding-top:8px;border-top:1px solid var(--cp-border-2);display:flex;align-items:center;gap:8px;font-size:10.5px;color:var(--cp-text-3);word-break:break-all}',
		'.dcp-note__text{flex:1;min-width:0;opacity:.9;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-warn{color:var(--cp-warn)}',
		'.dcp-err{color:var(--cp-err)}',
		'.dcp-empty{padding:14px 0;font-size:11.5px;color:var(--cp-text-3);text-align:center}',
		'.dcp-card{margin-top:9px;padding:8px 10px;border-radius:10px;border:1px solid var(--cp-brand-border);background:color-mix(in srgb,var(--cp-bg-1) 76%,var(--cp-brand-soft))}',
		'.dcp-card__head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
		'.dcp-card__title{display:inline-flex;align-items:center;gap:6px;font-size:11px;font-weight:600;color:var(--cp-text-1)}',
		'.dcp-card__value{font-size:15px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-brand)}',
		'.dcp-card__sub{margin-top:2px;font-size:10.5px;color:var(--cp-text-2)}',
		'.dcp-card__bar{margin-top:5px;height:3.5px;border-radius:999px;background:color-mix(in srgb,var(--cp-brand) 22%,transparent);overflow:hidden}',
		'.dcp-card__barfill{height:100%;border-radius:999px;background:var(--cp-brand);transition:width .35s ease}',
		'.dcp-card__row{display:flex;align-items:center;gap:8px;padding:3px 0;border-top:1px dashed var(--cp-border-2);margin-top:4px;font-size:11px}',
		'.dcp-card__rowname{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-offers{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:6px 9px;margin-bottom:8px;border-radius:9px;border:1px solid color-mix(in srgb,var(--cp-ok) 28%,transparent);background:var(--cp-ok-soft);font-size:10.5px}',
		'.dcp-offers__label{font-weight:600;color:var(--cp-ok);margin-right:2px}',
		'.dcp-offers__chip{display:inline-flex;align-items:center;gap:4px;padding:1.5px 6px;border-radius:5px;background:var(--cp-bg-1);border:1px solid color-mix(in srgb,var(--cp-ok) 22%,transparent);color:var(--cp-text-1)}',
		'.dcp-offers__sub{color:var(--cp-ok);font-variant-numeric:tabular-nums;font-weight:600}',
		'.dcp-expiry{flex:none;font-size:10.5px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-switch--span{grid-column:1 / -1}',
		'.dcp-lib{margin-top:2px}',
		'.dcp-lib__head{display:flex;align-items:center;gap:6px;margin-bottom:6px;flex-wrap:wrap}',
		'.dcp-lib__count{flex:none;padding:1.5px 7px;border-radius:999px;font-size:10px;font-weight:600;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-lib__opts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:4px 0 8px}',
		'.dcp-lib__pills{display:inline-flex;gap:3px;flex:none}',
		'.dcp-lib__pill{padding:3px 8px;border:1px solid var(--cp-border-1);border-radius:999px;background:transparent;color:var(--cp-text-2);font-size:11px;cursor:pointer;transition:background .15s ease,color .15s ease}',
		'.dcp-lib__pill:hover{background:var(--cp-hover)}',
		'.dcp-lib__pill--on{border-color:var(--cp-brand);background:var(--cp-brand-soft);color:var(--cp-brand);font-weight:600}',
		'.dcp-lib__list{display:flex;flex-direction:column;gap:3px}',
		'.dcp-lib__item{display:flex;flex-direction:column;border-radius:8px;border:1px solid transparent;transition:background .15s ease,border-color .15s ease}',
		'.dcp-lib__item:hover{background:var(--cp-bg-2);border-color:var(--cp-border-2)}',
		'.dcp-lib__row{display:flex;align-items:center;gap:7px;width:100%;box-sizing:border-box;padding:5px 7px;border:0;border-radius:8px;background:transparent;color:inherit;text-align:left;cursor:pointer}',
		'.dcp-lib__row:focus-visible{outline:2px solid var(--cp-brand);outline-offset:-2px}',
		'.dcp-lib__sub{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:3px 8px 7px 32px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-lib__rank{flex:none;width:19px;height:19px;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;background:var(--cp-bg-3);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--cp-text-3)}',
		'.dcp-lib__rank--top{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-lib__main{flex:1;min-width:0;display:flex;align-items:center;gap:6px}',
		'.dcp-lib__name{font-size:12px;font-weight:500;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
		'.dcp-lib__src{display:inline-flex;flex-wrap:wrap;align-items:center;gap:3px}',
		'.dcp-lib__chip{padding:0 5px;border-radius:999px;font-size:9.5px;line-height:15px;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-lib__chip--latch{background:var(--cp-ok-soft);color:var(--cp-ok);font-weight:600}',
		'.dcp-lib__tags{flex:none;display:flex;align-items:center;gap:4px}',
		'.dcp-lib__free{padding:1px 6px;border-radius:999px;font-size:9.5px;font-weight:600;background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-lib__rate{padding:1px 6px;border-radius:999px;font-size:9.5px;font-variant-numeric:tabular-nums;background:var(--cp-bg-3);color:var(--cp-text-3)}',
		'.dcp-lib__effort{display:inline-flex;align-items:center;gap:4px;padding:1.5px 7px;border-radius:999px;font-size:9.5px;font-weight:600;background:var(--cp-brand-soft);color:var(--cp-brand)}',
		'.dcp-tabs{display:flex;gap:3px;flex:none;margin:8px 14px 0;padding:3px;border-radius:10px;background:var(--cp-bg-2);border:1px solid var(--cp-border-2)}',
		'.dcp-tab{position:relative;flex:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:5px 6px;border:1px solid transparent;border-radius:7px;background:transparent;color:var(--cp-text-2);font-size:12px;font-weight:500;cursor:pointer;transition:background .15s ease,color .15s ease,box-shadow .15s ease}',
		'.dcp-tab:hover{color:var(--cp-text-1)}',
		'.dcp-tab:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px}',
		'.dcp-tab--on{background:color-mix(in srgb,var(--cp-brand) 16%,var(--cp-bg-1));border-color:var(--cp-brand-border);box-shadow:0 1px 3px rgba(0,0,0,.14);color:var(--cp-brand);font-weight:600}',
		'.dcp-tab__dot{width:5px;height:5px;border-radius:50%;background:var(--cp-warn)}',
		'.dcp-usage{display:flex;flex-direction:column;gap:8px}',
		'.dcp-usage__tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
		'.dcp-usage__tab{padding:3.5px 9px;border:1px solid var(--cp-border-1);border-radius:7px;background:transparent;color:var(--cp-text-2);font-size:11px;font-weight:500;cursor:pointer}',
		'.dcp-usage__tab:hover{background:var(--cp-hover)}',
		'.dcp-usage__tab--on{border-color:var(--cp-brand);background:var(--cp-brand-soft);color:var(--cp-brand);font-weight:600}',
		'.dcp-usage__range{margin-left:auto;font-size:10.5px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}',
		'.dcp-usage__stat{padding:7px 9px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2)}',
		'.dcp-usage__stat-label{font-size:10px;color:var(--cp-text-3)}',
		'.dcp-usage__stat-value{margin-top:2px;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-usage__stat-sub{margin-top:1px;font-size:9.5px;color:var(--cp-text-3);font-variant-numeric:tabular-nums}',
		'.dcp-usage__h3{margin-top:4px;display:flex;align-items:center;justify-content:space-between;gap:8px}',
		'.dcp-usage__plat{padding:6px 8px;margin-bottom:5px;border-radius:8px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2)}',
		'.dcp-usage__plat-head{display:flex;align-items:center;gap:8px}',
		'.dcp-usage__plat-name{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:12px;font-weight:600}',
		'.dcp-usage__muted{margin-top:4px;display:flex;align-items:center;flex-wrap:wrap;gap:4px;font-size:10.5px;color:var(--cp-text-3)}',
		'.dcp-rate-pill{padding:0 6px;border-radius:999px;font-size:9.5px;font-weight:600;font-variant-numeric:tabular-nums}',
		'.dcp-rate-pill--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-rate-pill--warn{background:var(--cp-warn-soft);color:var(--cp-warn)}',
		'.dcp-rate-pill--err{background:var(--cp-err-soft);color:var(--cp-err)}',
		'.dcp-usage__trend{display:flex;align-items:flex-end;gap:3px;height:62px;padding:6px 6px 4px;border-radius:9px;border:1px solid var(--cp-border-2);background:var(--cp-bg-2)}',
		'.dcp-usage__trend-col{flex:1;height:100%;display:flex;align-items:flex-end;background:transparent;border:0;padding:0;cursor:pointer}',
		'.dcp-usage__trend-col:focus-visible{outline:2px solid var(--cp-brand);outline-offset:1px;border-radius:3px}',
		'.dcp-usage__trend-bar{width:100%;border-radius:3px 3px 0 0;background:var(--cp-brand-solid,var(--cp-brand))}',
		'.dcp-usage__trend-col:hover .dcp-usage__trend-bar,.dcp-usage__trend-col--active .dcp-usage__trend-bar{background:var(--cp-ok-bar,var(--cp-ok));opacity:1!important}',
		'.dcp-usage__trend-readout{font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;color:var(--cp-brand)}',
		'.dcp-usage__fail{color:var(--cp-err);font-weight:600}',
		'.dcp-usage__trend-labels{display:flex;justify-content:space-between;font-size:10px;color:var(--cp-text-3)}',
		'.dcp-usage__foot{font-size:10px;color:var(--cp-text-3);line-height:1.45}',
		'.dcp-usage__warn{padding:7px 9px;border-radius:8px;background:var(--cp-warn-soft);border:1px solid color-mix(in srgb,var(--cp-warn) 38%,transparent);color:var(--cp-warn);font-size:10.5px;line-height:1.45}',
		'.dcp-add{margin:6px 0 9px;padding:10px;border:1px solid var(--cp-border-1);border-radius:10px;background:var(--cp-bg-2)}',
		'.dcp-add__tabs{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px}',
		'.dcp-add__tab{padding:3px 8px;border:1px solid var(--cp-border-2);border-radius:7px;background:var(--cp-bg-1);color:var(--cp-text-2);font-size:11px;font-weight:500;cursor:pointer;transition:background .15s ease,border-color .15s ease}',
		'.dcp-add__tab:hover{background:var(--cp-hover)}',
		'.dcp-add__tab--on{border-color:var(--cp-brand);background:var(--cp-brand-soft);color:var(--cp-brand);font-weight:600}',
		'.dcp-add__hint{margin:2px 0 6px;font-size:10.5px;line-height:1.5;color:var(--cp-text-3)}',
		'.dcp-add__card{padding:4px 0 0}',
		'.dcp-add__slot{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:5px 7px;margin-bottom:4px;border-radius:7px;background:var(--cp-bg-1);border:1px solid var(--cp-border-2)}',
		'.dcp-add__name{font-size:11.5px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-add__acc{flex:1;min-width:0;font-size:10.5px;color:var(--cp-text-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
		'.dcp-add__form{display:flex;flex-direction:column;gap:5px;margin-top:4px}',
		'.dcp-add__form .dcp-input{flex:0 0 auto;width:100%;font-size:11px}',
		'.dcp-add__row{display:flex;gap:5px;align-items:center;margin-top:4px}',
		'.dcp-add__row .dcp-input{flex:1 1 auto;min-width:0;font-size:11px}',
		'.dcp-add__msg{margin-top:7px;padding:5px 8px;border-radius:6px;font-size:10.5px;line-height:1.45}',
		'.dcp-add__msg--ok{background:var(--cp-ok-soft);color:var(--cp-ok)}',
		'.dcp-add__msg--err{background:var(--cp-err-soft);color:var(--cp-err)}',
		'@media (prefers-reduced-motion: reduce){.dcp-side,.dcp-btn,.dcp-switch__track,.dcp-switch__knob,.dcp-lib__row,.dcp-body,.dcp-tab,.dcp-row{transition:none;scroll-behavior:auto}}',
		].join('');
		function ensureStyle() {
		try { ensurePolishStyle(); } catch (error) {}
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
		width: '15', height: '15', viewBox: '0 0 16 16', fill: 'none',
		stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		},
		react.createElement('path', { d: 'M2 11.5h12M3 11.5V8m3.3 3.5V5.5m3.4 6V7m3.3 4.5V3.5' }),
		react.createElement('path', { d: 'M2.5 3.2c2-1.6 4-1.6 5.5 0 1.5-1.6 3.5-1.6 5.5 0' }),
		);

		/** 只认我们自己那份状态文档，脏数据一律不进 state。 */
		function isPoolDoc(v) {
		return v !== null && typeof v === 'object' && v.provider === 'dsh-pool' && v.credits !== undefined && typeof v.credits === 'object';
		}

		// ---- 共享状态：侧栏与弹窗共用一份请求，避免双 fetch 与数字互相打架 ----
		let shared = { doc: undefined, at: 0, busy: false, error: '', prefs: undefined, prefsBusy: false, prefError: '' };
		const listeners = new Set();
		const storeTimers = new Set();
		function storeLater(fn, ms) {
			const id = setTimeout(() => { storeTimers.delete(id); fn(); }, ms);
			storeTimers.add(id);
			return id;
		}
		function emit() { for (const fn of Array.from(listeners)) { try { fn(); } catch { /* 单个订阅者出错不影响其余 */ } } }
		function patch(next) { shared = Object.assign({}, shared, next); emit(); }

		let inFlight = null;
		let forcePending = false;
		function loadPool(force) {
		if (inFlight !== null) {
		if (force === true) forcePending = true;
		return inFlight;
		}
		patch({ busy: true, error: '' });
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		const url = POOL_STATUS_PATH + (force === true ? '?refresh=1' : '');
		inFlight = fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		.then(async (r) => {
		if (!r.ok) throw new Error('HTTP ' + r.status);
		const v = await r.json().catch(() => undefined);
		if (!isPoolDoc(v)) throw new Error('unexpected payload');
		patch({ doc: v, at: Date.now(), error: '' });
		})
		.catch((e) => { patch({ error: errMsg(e, null, REQUEST_TIMEOUT_MS) }); })
		.finally(() => {
		clearTimeout(to);
		inFlight = null;
		patch({ busy: false });
		if (forcePending) { forcePending = false; void loadPool(true); }
		});
		return inFlight;
		}
		function loadPrefs() {
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		return fetch(POOL_SETTINGS_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		.then((r) => (r.ok ? r.json().catch(() => undefined) : undefined))
		.then((v) => { if (v !== null && typeof v === 'object' && 'autoCheckin' in v) patch({ prefs: v }); })
		.catch(() => { /* 设置读不到时开关保持禁用态 */ })
		.finally(() => { clearTimeout(to); });
		}
		function updatePrefField(body, reloadAfter) {
		patch({ prefsBusy: true, prefError: '' });
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		return fetch(POOL_SETTINGS_PATH, {
		method: 'POST', credentials: 'same-origin',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		body: JSON.stringify(body),
		signal: ctrl.signal,
		})
		.then(async (r) => {
		const v = await r.json().catch(() => undefined);
		if (!r.ok) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
		const next = (v !== null && typeof v === 'object' && 'autoCheckin' in v) ? v : Object.assign({}, shared.prefs, body);
		patch({ prefs: next, prefError: '' });
		if (reloadAfter) storeLater(() => { void loadPool(false); }, 350);
		})
		.catch((e) => {
		patch({ prefError: errMsg(e, null, REQUEST_TIMEOUT_MS) });
		storeLater(() => { if (shared.prefError) patch({ prefError: '' }); }, 4000);
		})
		.finally(() => { clearTimeout(to); patch({ prefsBusy: false }); });
		}
		function setAutoCheckin(on) {
		return updatePrefField({ autoCheckin: on === true }, false);
		}
		function setPref(key, on) {
		const body = {}; body[key] = on === true;
		return updatePrefField(body, true);
		}
		function clearBreaker(routeKey) {
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		const url = POOL_BREAKERS_PATH + (typeof routeKey === 'string' && routeKey !== '' ? '?route=' + encodeURIComponent(routeKey) : '');
		return fetch(url, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
		.then(async (r) => {
		const body = await r.json().catch(() => undefined);
		if (!r.ok) throw new Error(String((body && (body.message || body.error)) || ('HTTP ' + r.status)));
		await loadPool(true);
		return body;
		})
		.finally(() => { clearTimeout(to); });
		}
		function clockIso(v) {
		if (v === undefined || v === null || v === '') return '';
		const ms = Date.parse(String(v));
		return Number.isFinite(ms) ? clock(ms) : String(v);
		}
		function expiryRaw(a) {
		if (!a || typeof a !== 'object') return '';
		const raw = a.endTimeMs ?? a.endTime ?? a.expireAt ?? a.expiresAt ?? a.expiry ?? a.expireTime;
		if (raw === undefined || raw === null || raw === '') return '';
		return raw;
		}
		function accountPkgName(a) {
		if (!a || typeof a !== 'object') return '';
		return String(a.packageName || a.name || a.planName || a.label || '').trim();
		}
		function cleanAccountLabel(a, idx) {
		const r = String((a && a.route) || '').trim();
		const p = accountPkgName(a);
		const shortRoute = r.includes(':') ? r.split(':').pop() : r;
		return { badge: shortRoute, name: p || shortRoute || ('account ' + (idx + 1)), full: [r, p].filter(Boolean).join(' · ') };
		}
		function freeLeft(v) {
		const ms = Date.parse(String(v || ''));
		if (!Number.isFinite(ms)) return '';
		const diff = ms - Date.now();
		if (diff <= 0) return '';
		return { d: Math.floor(diff / 86400000), h: Math.floor((diff % 86400000) / 3600000) };
		}
		async function doCheckin() {
		const ctrl = new AbortController();
		const to = setTimeout(() => ctrl.abort(), 30000);
		try {
		const r = await fetch(POOL_CHECKIN_PATH, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
		const body = await r.json().catch(() => undefined);
		return { ok: r.ok, status: r.status, body };
		} finally {
		clearTimeout(to);
		}
		}
		async function copySummary(t) {
		const s = shared.doc;
		if (s === undefined) return false;
		const routes = Array.isArray(s.pool && s.pool.routes) ? s.pool.routes : [];
		const lines = [
		t('panelTitle'),
		t('remaining') + ': ' + fmt(s.credits && s.credits.total),
		t('models', { count: Array.isArray(s.models) ? s.models.length : 0 }) + ' / ' + t('routes', { count: routes.length }),
		t('order') + ': ' + ((s.pool && s.pool.voucherFirst) === true ? t('orderVoucher') : t('orderCredits')),
		];
		for (const r of routes) {
		lines.push('  - ' + String((r && (r.displayName || r.key)) || '?') + '  ' + fmt(r && r.remaining));
		if (r && r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget)))) {
		lines.push('      ' + t('voucherBalance') + ' · ' + t('voucherBudget', { value: fmt(r.maxBudget) }) + ' · ' + t('voucherSpend', { value: fmt(r.spend) }) + (Array.isArray(r.coupons) ? ' · ' + t('coupons', { count: r.coupons.length }) : ''));
		}
		}
		const allModels = Array.isArray(s.models) ? s.models : [];
		for (const m of allModels) {
		if (m && (m.free === true || (m.freeUntil !== undefined && Date.parse(String(m.freeUntil)) > Date.now()))) {
		lines.push('  * ' + String((m.name || m.id) || '?') + '  ' + (m.freeUntil !== undefined ? t('freeUntil', { time: clockIso(m.freeUntil) }) : t('freeNow')));
		}
		}
		lines.push('');
		lines.push(t('modelLibrary') + ' · ' + t('curatedCount', { count: allModels.length }));
		for (let li = 0; li < allModels.length; li++) {
		const lm = allModels[li];
		const ln = String((lm && lm.name) || (lm && lm.id) || '?');
		const lt = (lm && lm.free === true) ? ' [' + t('libFree') + ']' : (lm && lm.rate !== undefined ? ' ' + t('rate', { value: fmt(lm.rate) }) : '');
		lines.push('  ' + String(li + 1) + '. ' + ln + lt);
		}
		lines.push(t('patch', { patch: String(s.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(shared.at) }));
		const text = lines.join('\n');
		try {
		if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
		await navigator.clipboard.writeText(text);
		return true;
		}
		} catch { /* 回退 execCommand */ }
		try {
		if (typeof document !== 'undefined' && document.body) {
		const ta = document.createElement('textarea');
		ta.value = text;
		ta.setAttribute('readonly', '');
		ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
		document.body.appendChild(ta);
		ta.select();
		const ok = document.execCommand('copy');
		document.body.removeChild(ta);
		return ok === true;
		}
		} catch {}
		return false;
		}

		const subscribeShared = (fn) => {
			listeners.add(fn);
			return () => { listeners.delete(fn); };
		};
		const snapshotShared = () => shared;
		function usePool(live) {
		const snap = typeof react.useSyncExternalStore === 'function'
			? react.useSyncExternalStore(subscribeShared, snapshotShared, snapshotShared)
			: (() => {
				const [, bump] = react.useState(0);
				react.useEffect(() => subscribeShared(() => bump((v) => v + 1)), []);
				return shared;
			})();
		const lastVisAtRef = react.useRef(0);
		react.useEffect(() => {
		if (shared.doc === undefined && !shared.busy) void loadPool(false);
		if (shared.prefs === undefined) void loadPrefs();
		ensureStyle();
		}, []);
		react.useEffect(() => {
		if (live !== true) return undefined;
		if (shared.doc === undefined || shared.at <= 0 || Date.now() - shared.at >= 20000) {
		void loadPool(true);
		}
		const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void loadPool(false); }, POLL_MS);
		const onVis = () => {
			if (document.visibilityState !== 'visible') return;
			const now = Date.now();
			if (now - lastVisAtRef.current < 15000) return;
			lastVisAtRef.current = now;
			void loadPool(false);
		};
		document.addEventListener('visibilitychange', onVis);
		return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
		}, [live]);
		return Object.assign({}, snap, { reload: () => loadPool(true) });
		}

		function tokenTotal(obj) {
		const t = obj && obj.tokens ? obj.tokens : {};
		return Number(t.total) || (Number(t.input || 0) + Number(t.output || 0));
		}

		function useUsage(live) {
		const [doc, setDoc] = react.useState(undefined);
		const [failed, setFailed] = react.useState(false);
		const [busy, setBusy] = react.useState(false);
		const loadRef = react.useRef(undefined);
		react.useEffect(() => {
		if (live !== true) return undefined;
		let alive = true;
		let inFlight = false;
		let activeCtrl = null;
		const load = async () => {
		if (inFlight) return;
		inFlight = true;
		if (alive) { setBusy(true); setFailed(false); }
		const ctrl = new AbortController();
		activeCtrl = ctrl;
		const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
		try {
		const response = await fetch(POOL_USAGE_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
		if (!response.ok) throw new Error(String(response.status));
		const value = await response.json();
		if (alive && value && value.ok === true && value.windows) { setDoc(value); setFailed(false); }
		else if (alive) { setFailed(true); }
		} catch { if (alive) setFailed(true); }
		finally { clearTimeout(to); if (activeCtrl === ctrl) activeCtrl = null; inFlight = false; if (alive) setBusy(false); }
		};
		const safeLoad = () => { if (document.visibilityState !== 'hidden') void load(); };
		const onVis = () => { if (document.visibilityState === 'visible') void load(); };
		loadRef.current = load;
		void load();
		const timer = window.setInterval(safeLoad, POLL_MS);
		document.addEventListener('visibilitychange', onVis);
		return () => { alive = false; if (activeCtrl) { try { activeCtrl.abort(); } catch {} } window.clearInterval(timer); document.removeEventListener('visibilitychange', onVis); loadRef.current = undefined; };
		}, [live]);
		const reload = react.useCallback(() => { const fn = loadRef.current; if (fn !== undefined) void fn(); }, []);
		return { doc, failed, busy, reload };
		}

		function UsageSection(props) {
		const t = props.t;
		const doc = props.doc;
		const [win, setWin] = react.useState('day');
		const [showIdle, setShowIdle] = react.useState(false); // ux-v33: 零活动平台默认折叠
		const [hoveredDay, setHoveredDay] = react.useState(null);
		if (doc === undefined || doc.windows === undefined) {
		return react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-empty' }, props.failed ? t('usageFailed') : t('loading')),
		props.failed ? react.createElement('div', { style: { display: 'flex', justifyContent: 'center' } },
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: props.busy, onClick: props.reload }, props.busy ? t('refreshing') : t('retry'))) : null);
		}
		const keys = ['day', 'week', 'month', 'all'];
		const labels = { day: 'usageDay', week: 'usageWeek', month: 'usageMonth', all: 'usageAll' };
		const w = doc.windows[win] || doc.windows.day;
		const platforms = Array.isArray(w.platforms) ? w.platforms : [];
		const trend = Array.isArray(doc.trend) ? doc.trend : [];
		const isIdlePlat = (p) => (Number(p.requests) || 0) === 0 && (Number(tokenTotal(p)) || 0) === 0 && (Number(p.credits) || 0) === 0;
		const idleCount = platforms.filter(isIdlePlat).length;
		const shownPlatforms = showIdle ? platforms : platforms.filter((p) => !isIdlePlat(p));
		const maxPlat = Math.max(1, ...platforms.map((p) => Number(p.requests) || 0));
		const maxTrend = Math.max(1, ...trend.map((d) => Number(d.requests) || 0));
		const peakTrendReqs = trend.reduce((m, d) => Math.max(m, Number(d.requests) || 0), 0);
		const stat = (label, value, sub) => react.createElement('div', { key: label, className: 'dcp-usage__stat', title: label + ': ' + value + (sub ? ' (' + sub + ')' : '') },
		react.createElement('div', { className: 'dcp-usage__stat-label' }, label),
		react.createElement('div', { className: 'dcp-usage__stat-value' }, value),
		sub ? react.createElement('div', { className: 'dcp-usage__stat-sub' }, sub) : null);
		const inTok = Number(w.tokens && w.tokens.input) || 0;
		const cacheTok = Number(w.tokens && w.tokens.cacheRead) || 0;
		const cacheHit = (inTok + cacheTok) > 0 ? Math.round((cacheTok / (inTok + cacheTok)) * 100) : null;
		const reqOk = Number(w.served) || 0;
		const reqFail = Number(w.failed) || 0;
		const reqRate = (reqOk + reqFail) > 0 ? Math.round((reqOk / (reqOk + reqFail)) * 100) : null;
		const rangeShort = String(w.from || '').slice(5) + ' ~ ' + String(w.to || '').slice(5);
		const allCredits = Number(doc.windows && doc.windows.all && doc.windows.all.credits) || 0;
		const curCredits = Number(props.currentCredits);
		const creditsInflated = Number.isFinite(curCredits) && curCredits > 0 && allCredits > curCredits * 3 && (allCredits - curCredits) > 1000;
		return react.createElement('div', { className: 'dcp-usage' },
		props.failed ? react.createElement('div', { className: 'dcp-toast dcp-toast--err', role: 'status', style: { marginBottom: '8px' } },
			react.createElement('span', { className: 'dcp-toast__text' }, t('usageFailed')),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: props.busy, onClick: props.reload }, props.busy ? t('refreshing') : t('retry'))) : null,
		react.createElement('div', { className: 'dcp-usage__tabs' },
		...keys.map((k) => react.createElement('button', {
		key: k, type: 'button', className: k === win ? 'dcp-usage__tab dcp-usage__tab--on' : 'dcp-usage__tab',
		onClick: () => setWin(k),
		}, t(labels[k]))),
		react.createElement('span', { className: 'dcp-usage__range', title: t('usageRange') + ' ' + String(w.from) + ' ～ ' + String(w.to) + ' · ' + String(doc.timezone) }, rangeShort)),
		react.createElement('div', { className: 'dcp-usage__grid' },
		stat(t('usageCredits'), fmt(w.credits)),
		stat(t('usageTokens'), fmt(tokenTotal(w))),
		stat(t('usageInput'), fmt(w.tokens && w.tokens.input)),
		stat(t('usageOutput'), fmt(w.tokens && w.tokens.output)),
		stat(t('usageCache'), fmt(w.tokens && w.tokens.cacheRead), cacheHit !== null ? t('cacheHitRate', { value: cacheHit }) : ''),
		stat(t('usageRequests'), fmt(w.requests) + ' / ' + fmt(w.failed), reqRate !== null ? t('usageSuccess', { value: reqRate }) : '')),
		creditsInflated ? react.createElement('div', { className: 'dcp-usage__warn' }, t('usageWarn')) : null,
		react.createElement('div', { className: 'dcp-sec__title dcp-usage__h3' }, t('usageByPlatform')),
		platforms.length === 0
		? react.createElement('div', { className: 'dcp-empty' }, t('usageEmpty'))
		: react.createElement('div', null, ...shownPlatforms.map((p) => {
		const credits = Number(p.credits) || 0;
		const reqs = Number(p.requests) || 0;
		const models = Array.isArray(p.models) ? p.models.slice(0, 3) : [];
		const width = pct(reqs, maxPlat);
		const sharePct = (Number(w.requests) || 0) > 0 ? Math.round((reqs / (Number(w.requests) || 1)) * 100) : 0;
		const servedN = Number(p.served) || 0;
		const failedN = Number(p.failed) || 0;
		const okRate = (servedN + failedN) > 0 ? Math.round((servedN / (servedN + failedN)) * 100) : null;
		const rateClass = okRate === null ? '' : (okRate >= 95 ? 'dcp-rate-pill dcp-rate-pill--ok' : (okRate >= 70 ? 'dcp-rate-pill dcp-rate-pill--warn' : 'dcp-rate-pill dcp-rate-pill--err'));
		const modelStr = models.length > 0 ? ' · ' + models.map((m) => String(m.name)).join(', ') : '';
		return react.createElement('div', { key: p.key, className: 'dcp-usage__plat' },
		react.createElement('div', { className: 'dcp-usage__plat-head' },
		react.createElement('span', { className: 'dcp-usage__plat-name' }, String(p.displayName || p.key)),
		react.createElement('span', { className: 'dcp-row__num' }, fmt(tokenTotal(p)) + ' tok · ' + fmt(reqs) + ' req')),
		react.createElement('div', { className: 'dcp-row__bar' },
		react.createElement('div', { className: 'dcp-row__barfill', style: { width: width + '%' } })),
		react.createElement('div', { className: 'dcp-usage__muted', title: modelStr ? t('usageTopModels') + ': ' + models.map((m) => String(m.name)).join(', ') : '' },
		react.createElement('span', null, fmt(credits) + ' cr · ok ' + fmt(p.served) + ' · '),
		react.createElement('span', { className: failedN > 0 ? 'dcp-usage__fail' : undefined }, 'fail ' + fmt(p.failed)),
		okRate === null ? null : react.createElement('span', { className: rateClass }, t('usageSuccess', { value: okRate })),
		react.createElement('span', null, t('usageShare', { value: sharePct }) + modelStr)));
		})),
		idleCount > 0 ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => setShowIdle((v) => !v) }, showIdle ? t('hideIdle') : t('showIdle', { count: idleCount })) : null,
		react.createElement('div', { className: 'dcp-usage__h3' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('usageTrend')),
		react.createElement('span', { className: 'dcp-usage__trend-readout' }, hoveredDay ? (String(hoveredDay.date).slice(5) + ' · ' + fmt(hoveredDay.requests) + ' req · ' + fmt(hoveredDay.credits) + ' cr') : (peakTrendReqs > 0 ? t('trendPeak', { value: fmt(peakTrendReqs) }) : ''))),
		react.createElement('div', { className: 'dcp-usage__trend' }, ...trend.map((d) => {
		const h = Math.max(4, Math.round(((Number(d.requests) || 0) / maxTrend) * 100));
		const active = hoveredDay && hoveredDay.date === d.date;
		return react.createElement('button', {
		key: d.date, type: 'button',
		className: active ? 'dcp-usage__trend-col dcp-usage__trend-col--active' : 'dcp-usage__trend-col',
		title: String(d.date) + ' · ' + fmt(d.requests) + ' req · ' + fmt(d.credits) + ' cr',
		'aria-label': String(d.date) + ' · ' + fmt(d.requests) + ' req · ' + fmt(d.credits) + ' cr',
		onMouseEnter: () => setHoveredDay(d),
		onMouseLeave: () => setHoveredDay((cur) => (cur && cur.date === d.date ? null : cur)),
		onFocus: () => setHoveredDay(d),
		onBlur: () => setHoveredDay((cur) => (cur && cur.date === d.date ? null : cur)),
		}, react.createElement('div', { className: 'dcp-usage__trend-bar', style: { height: h + '%', opacity: (Number(d.requests) || 0) > 0 ? 1 : 0.25 } }));
		})),
		react.createElement('div', { className: 'dcp-usage__trend-labels' },
		react.createElement('span', null, trend.length > 0 ? String(trend[0].date).slice(5) : ''),
		react.createElement('span', null, trend.length > 0 ? String(trend[trend.length - 1].date).slice(5) : '')),
		react.createElement('div', { className: 'dcp-usage__foot' },
		t('usageLedger') + ': ' + String((doc.ledger && doc.ledger.days) || 0) + ' d · ' + t('usageNote')));
		}

		// ——— ux-v37：池浮层里直接「添加路由」——把各家已有的浏览器登录流接到这里 ———
		const AUTH_PATH = '/plugins/dsh-connect/auth';
		const LOGIN_POLL_MS = 2000;
		const LOGIN_GIVE_UP_MS = 15 * 60 * 1000;

		function getJson(path, timeoutMs = 15000) {
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), timeoutMs);
			return fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal })
				.then((r) => r.json().catch(() => undefined).then((v) => {
					if (r.ok !== true) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
					return v;
				}))
				.finally(() => { clearTimeout(to); });
		}
		function postJson(path, body, timeoutMs = 30000) {
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), timeoutMs);
			return fetch(path, {
				method: 'POST', credentials: 'same-origin',
				headers: { 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify(body === undefined ? {} : body),
				signal: ctrl.signal,
			}).then((r) => r.json().catch(() => undefined).then((v) => {
				if (r.ok !== true) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
				return v;
			})).finally(() => { clearTimeout(to); });
		}
		function loginSpec(channel, options) {
			if (channel === undefined || channel === null) return undefined;
			const rebind = options !== undefined && options !== null && options.rebind === true;
			const id = String(channel.id || '');
			if (channel.kind === 'workbuddy') {
				const n = id.slice('workbuddy'.length) || '1';
				const base = '/plugins/dsh-workbuddy-connect/' + n + '/login';
				return {
					start: () => postJson(base + '/start', {}).then((b) => {
						if (!b || b.ok !== true || typeof b.authUrl !== 'string' || b.authUrl === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.authUrl, ticket: String(b.state || '') };
					}),
					poll: (sess) => getJson(base + '/poll?state=' + encodeURIComponent(sess.ticket)).then((b) => {
						const status = (b && typeof b.status === 'string') ? b.status : '';
						if (status === 'signed-in') return { done: true, account: String((b && (b.nickname || b.uid)) || '') };
						if (status === 'expired' || status === 'unknown' || status === 'invalid') return { done: true, error: status };
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'trae') {
				const suffix = id === 'trae' ? '' : id.slice('trae'.length);
				const path = '/plugins/dsh-trae-connect' + (suffix === '' ? '' : '/' + suffix) + '/login';
				const wanted = String(channel.userId || '');
				return {
					start: () => postJson(path, (rebind || wanted === '') ? { action: 'start' } : { action: 'start', expectUserId: wanted }).then((b) => {
						if (!b || b.state !== 'ok' || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && (b.message || b.state)) || 'login-start-failed'));
						return { url: b.url, ticket: '' };
					}),
					poll: () => getJson(path).then((b) => {
						const login = (b && b.login) || {};
						if (login.state === 'done') {
							const cred = (login.result && login.result.credential) || {};
							const nm = (cred.account && cred.account.username) || '';
							return { done: true, account: String(nm || cred.userId || ''), userId: String(cred.userId || '') };
						}
						if (login.state === 'failed') return { done: true, error: String((login.result && login.result.message) || login.message || 'failed') };
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'codearts') {
				const path = '/plugins/dsh-pool/codearts-oauth';
				return {
					start: () => postJson(path, { action: 'start' }).then((b) => {
						if (!b || b.ok === false || typeof b.url !== 'string' || b.url === '') throw new Error(String((b && b.error) || 'login-start-failed'));
						return { url: b.url, ticket: '', since: Date.now() };
					}),
					poll: (sess) => getJson(path).then((b) => {
						const recent = (b && b.login && Array.isArray(b.login.recent)) ? b.login.recent : [];
						const last = recent.length > 0 ? recent[recent.length - 1] : undefined;
						if (last && Number(last.at) >= Number(sess.since)) {
							if (last.status === 'done') return { done: true, account: String(last.account || '') };
							return { done: true, error: String(last.message || last.status || 'failed') };
						}
						return { done: false };
					}),
				};
			}
			if (channel.kind === 'doubao') {
				const loginPath = '/plugins/dsh-connect/doubao/login';
				const statusPath = '/plugins/dsh-connect/doubao/status';
				return {
					start: () => postJson(loginPath, { action: 'start' }).then((b) => {
						if (!b || b.state === 'failed' || (b.error !== undefined && b.error !== '')) {
							throw new Error(String((b && b.error) || 'doubao-login-start-failed'));
						}
						return {
							url: String((b && b.url) || ''),
							ticket: '',
							skipWindowOpen: true,
							signedIn: b.signedIn === true,
							account: String((b && b.account) || ''),
						};
					}),
					poll: (sess) => {
						if (sess && sess.signedIn === true) {
							return Promise.resolve({ done: true, account: sess.account || '豆包工作' });
						}
						return getJson(statusPath).then((b) => {
							if (b && b.status === 'signed-in') return { done: true, account: String(b.account || '豆包工作') };
							return { done: false };
						});
					},
				};
			}
			return undefined;
		}

		function BreakerCountdown(props) {
			const leftMs = Number(props.leftMs) || 0;
			const fetchedAt = Number(props.fetchedAt) || Date.now();
			const onZero = props.onZero;
			const calc = () => Math.max(0, Math.ceil((leftMs - Math.max(0, Date.now() - fetchedAt)) / 1000));
			const [sec, setSec] = react.useState(calc);
			const zeroFiredRef = react.useRef(false);
			react.useEffect(() => {
				zeroFiredRef.current = false;
				const next = calc();
				setSec(next);
				if (next <= 0) return undefined;
				const id = setInterval(() => {
					if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
					const rem = calc();
					setSec(rem);
					if (rem <= 0 && !zeroFiredRef.current) {
						zeroFiredRef.current = true;
						if (typeof onZero === 'function') onZero();
					}
				}, 1000);
				return () => clearInterval(id);
			}, [leftMs, fetchedAt]);
			return react.createElement('span', { className: 'dcp-warn' }, String(props.kind || '') + ' ' + sec + 's');
		}

		function PoolCreditsPanel(props) {
		const t = safeT(props && props.t);
		const st = usePool(true);
		const [view, setView] = react.useState('overview');
		const inUsage = view === 'usage';
		const usagePane = useUsage(inUsage);
		const onClose = typeof props.onClose === 'function' ? props.onClose : () => {};
		const [claim, setClaim] = react.useState('idle');
		const [toast, setToast] = react.useState(null);
		const [copied, setCopied] = react.useState(false);
		const [expanded, setExpanded] = react.useState(false);
		const [expOpen, setExpOpen] = react.useState(false);
		const [hideZero, setHideZero] = react.useState(true);
		const [showAllRoutes, setShowAllRoutes] = react.useState(false);
		const [openRouteKey, setOpenRouteKey] = react.useState('');
		const [query, setQuery] = react.useState('');
		const [libQuery, setLibQuery] = react.useState('');
		const [libFilter, setLibFilter] = react.useState('all');
		const [libOpenId, setLibOpenId] = react.useState('');
		const [brkBusy, setBrkBusy] = react.useState('');
		const [caBusy, setCaBusy] = react.useState(false);
		const panelTimersRef = react.useRef(new Set());
		const later = (fn, ms) => {
			const id = setTimeout(() => { panelTimersRef.current.delete(id); fn(); }, ms);
			panelTimersRef.current.add(id);
			return id;
		};
		const clearLater = () => {
			for (const id of Array.from(panelTimersRef.current)) clearTimeout(id);
			panelTimersRef.current.clear();
		};
		react.useEffect(() => () => clearLater(), []);
		const breakerZeroTimerRef = react.useRef(null);
		const onBreakerZero = react.useCallback(() => {
			if (breakerZeroTimerRef.current !== null) return;
			breakerZeroTimerRef.current = later(() => { breakerZeroTimerRef.current = null; void loadPool(false); }, 800);
		}, []);
		const toastTimerRef = react.useRef(null);
		const claimTimerRef = react.useRef(null);
		const copiedTimerRef = react.useRef(null);
		const loginRunIdRef = react.useRef(0);
		const showToast = (next, ms = 4000) => {
			if (toastTimerRef.current !== null) { clearTimeout(toastTimerRef.current); toastTimerRef.current = null; }
			setToast(next);
			if (next !== null && ms > 0) {
				toastTimerRef.current = later(() => { toastTimerRef.current = null; setToast(null); }, ms);
			}
		};

		const doc = st.doc;
		const broken = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.broken) ? doc.pool.broken : []);

		const [addOpen, setAddOpen] = react.useState(false);
		const [addTab, setAddTab] = react.useState('workbuddy');
		const [addList, setAddList] = react.useState(undefined);
		const [addListBusy, setAddListBusy] = react.useState(false);
		const [addBusy, setAddBusy] = react.useState('');
		const [addNote, setAddNote] = react.useState(undefined);
		const [addDraft, setAddDraft] = react.useState({});
		const [addPat, setAddPat] = react.useState({});
		const [addCustom, setAddCustom] = react.useState({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
		const addAlive = react.useRef(true);
		react.useEffect(() => {
			addAlive.current = true;
			return () => { addAlive.current = false; loginRunIdRef.current += 1; };
		}, []);
		const addSay = (ok, text) => { if (addAlive.current === true) setAddNote({ ok: ok === true, text: String(text) }); };
		const addReload = () => {
			setAddListBusy(true);
			return getJson(AUTH_PATH)
				.then((v) => { if (addAlive.current === true && v && Array.isArray(v.channels)) setAddList(v); })
				.catch((e) => addSay(false, errMsg(e, t, 15000)))
				.finally(() => { if (addAlive.current === true) setAddListBusy(false); });
		};
		const addToggle = () => {
			const next = addOpen !== true;
			setAddOpen(next);
			setAddNote(undefined);
			if (!next) { loginRunIdRef.current += 1; setAddBusy(''); }
			if (next === true) void addReload();
		};
		const addLogin = (channel, options) => {
			const spec = loginSpec(channel, options);
			if (spec === undefined) { addSay(false, t('addNoBrowserLogin')); return; }
			const runId = ++loginRunIdRef.current;
			const busyKey = (options !== undefined && options !== null && options.rebind === true ? 'rebind:' : 'login:') + String(channel.id);
			setAddBusy(busyKey);
			addSay(true, t('addWaiting'));
			spec.start().then((sess) => {
				if (addAlive.current !== true || loginRunIdRef.current !== runId) return;
				if (sess && sess.skipWindowOpen !== true && typeof sess.url === 'string' && sess.url !== '') {
					try { window.open(sess.url, '_blank', 'noopener'); } catch (e) {}
				}
				const deadline = Date.now() + LOGIN_GIVE_UP_MS;
				const tick = () => {
					if (addAlive.current !== true || loginRunIdRef.current !== runId) return;
					if (Date.now() > deadline) { setAddBusy(''); addSay(false, t('addTimeout')); return; }
					spec.poll(sess).then((r) => {
						if (addAlive.current !== true || loginRunIdRef.current !== runId) return;
						if (r.done !== true) { later(tick, LOGIN_POLL_MS); return; }
						setAddBusy('');
						if (r.error !== undefined && r.error !== '') { addSay(false, t('addLoginFailed', { error: String(r.error) })); void addReload(); return; }
						addSay(true, t('addLoginDone', { name: String(r.account || channel.id) }));
						void st.reload();
						void addReload();
						[1500, 5000].forEach((ms) => later(() => { if (addAlive.current === true) void st.reload(); }, ms));
					}, () => { if (addAlive.current === true && loginRunIdRef.current === runId) later(tick, LOGIN_POLL_MS); });
				};
				later(tick, LOGIN_POLL_MS);
			}).catch((e) => { if (addAlive.current === true && loginRunIdRef.current === runId) { setAddBusy(''); addSay(false, errMsg(e, t, 30000)); } });
		};
		const addCreateSlot = (kind) => {
			const raw = addDraft[kind] === undefined ? addNextId(kind) : addDraft[kind];
			const id = String(raw || '').trim();
			if (id === '') { addSay(false, t('addNeedId')); return; }
			setAddBusy('create:' + kind);
			postJson(AUTH_PATH, { op: 'create', kind, id, displayName: id })
				.then(() => { if (!addAlive.current) return; setAddBusy(''); addSay(true, t('addRestartHint', { id })); void addReload(); })
				.catch((e) => { if (!addAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		const addSavePat = (channel) => {
			const value = String(addPat[channel.id] === undefined ? '' : addPat[channel.id]).trim();
			if (value === '') { addSay(false, t('addNeedPat')); return; }
			setAddBusy('pat:' + String(channel.id));
			postJson(AUTH_PATH, { channel: String(channel.id), secret: value })
				.then(() => {
					if (!addAlive.current) return;
					setAddBusy('');
					addSay(true, t('addPatSaved'));
					setAddPat((prev) => Object.assign({}, prev, { [channel.id]: '' }));
					void st.reload();
					void addReload();
				})
				.catch((e) => { if (!addAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		const addSubmitCustom = () => {
			const id = String(addCustom.id || '').trim();
			const baseUrl = String(addCustom.baseUrl || '').trim();
			const models = String(addCustom.models || '').trim();
			const key = String(addCustom.key || '').trim();
			if (id === '' || baseUrl === '' || models === '') { addSay(false, t('addNeedCustom')); return; }
			setAddBusy('custom');
			postJson(AUTH_PATH, { op: 'create', kind: 'custom', id, displayName: id, baseUrl, apiPath: String(addCustom.apiPath || ''), models })
				.then(() => (key === '' ? undefined : postJson(AUTH_PATH, { channel: id, secret: key })))
				.then(() => {
					if (!addAlive.current) return;
					setAddBusy('');
					addSay(true, t('addCustomDone', { id }));
					setAddCustom({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
					void addReload();
				})
				.catch((e) => { if (!addAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		react.useEffect(() => () => { clearLater(); }, []);

		const total = doc === undefined ? undefined : Number(doc.credits && doc.credits.total);
		const accounts = doc === undefined ? [] : (Array.isArray(doc.credits && doc.credits.accounts) ? doc.credits.accounts : []);
		const routes = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.routes) ? doc.pool.routes : []);
		const models = doc === undefined ? 0 : (Array.isArray(doc.models) ? doc.models.length : 0);
		const voucherFirst = (doc && doc.pool && doc.pool.voucherFirst) === true;
		const isOff = doc !== undefined && doc.active === false;
		const isStale = doc !== undefined && st.at > 0 && (Date.now() - st.at) > STALE_MS;
		const hasError = st.error !== '';
		const hasSynthetic = routes.some((r) => r && r.syntheticBalance === true);
		const emptyCredits = doc !== undefined && !hasSynthetic && (!Number.isFinite(total) || (total === 0 && accounts.length === 0));
		let maxRemaining = 0;
		for (const r of routes) {
			const rawR = r && r.remaining;
			const n = (rawR === null || rawR === undefined || rawR === '') ? NaN : Number(rawR);
			if (Number.isFinite(n) && n > maxRemaining) maxRemaining = n;
		}
		const q = String(query || '').trim().toLowerCase();
		const positiveCount = accounts.filter((a) => Number(a && a.remain) > 0).length;
		const baseAccounts = hideZero ? accounts.filter((a) => Number(a && a.remain) > 0) : accounts;
		const filtered = q === '' ? baseAccounts : baseAccounts.filter((a) => (String((a && (a.route || '')) || '') + ' ' + accountPkgName(a)).toLowerCase().includes(q));
		const groupedAccounts = (() => {
		const byKey = new Map();
		const out = [];
		for (const a of filtered) {
		const key = String((a && a.route) || '') + '|' + accountPkgName(a);
		let g = byKey.get(key);
		if (g === undefined) { g = { sample: a, count: 0, remain: 0, size: 0, hasSize: false, earliestLiveMs: undefined, earliestAnyMs: undefined, earliestMs: undefined }; byKey.set(key, g); out.push(g); }
		g.count += 1;
		const rem = Number(a && a.remain); if (Number.isFinite(rem)) g.remain += rem;
		const sz = Number(a && a.size); if (Number.isFinite(sz)) { g.size += sz; g.hasSize = true; }
		const raw = expiryRaw(a); const ms = toEpochMs(raw);
		if (Number.isFinite(ms)) {
		if (g.earliestAnyMs === undefined || ms < g.earliestAnyMs) g.earliestAnyMs = ms;
		if (!(Number.isFinite(rem) && rem <= 0) && (g.earliestLiveMs === undefined || ms < g.earliestLiveMs)) g.earliestLiveMs = ms;
		}
		}
		for (const g of out) g.earliestMs = g.earliestLiveMs !== undefined ? g.earliestLiveMs : g.earliestAnyMs;
		return out;
		})();
		const shown = expanded || q !== '' ? groupedAccounts : groupedAccounts.slice(0, COLLAPSED_COUNT);
		const autoOn = (st.prefs && st.prefs.autoCheckin) === true;
		const mergeOn = (st.prefs && st.prefs.poolMergeModels) !== false;
		const costOn = (st.prefs && st.prefs.poolCostFirst) === true;
		const voucherPrefOn = (st.prefs && st.prefs.poolVoucherFirst) === true;
		const poolOn = (st.prefs && st.prefs.poolEnabled) !== false;
		const showRoutesOn = (st.prefs && st.prefs.poolShowRoutes) === true;
		const boostOn = (st.prefs && st.prefs.poolAutoBoostEffort) === true;
		const burnOn = (st.prefs && st.prefs.poolBurnExpiringFirst) !== false;
		const prefsReady = st.prefs !== undefined && !st.prefsBusy;
		const voucherRoutes = routes.filter((r) => r && r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget))));
		const voucherTotalRemain = voucherRoutes.reduce((s, r) => s + (Number.isFinite(Number(r && r.remaining)) ? Number(r.remaining) : 0), 0);
		const voucherBudget = voucherRoutes.reduce((s, r) => s + (Number.isFinite(Number(r && r.maxBudget)) ? Number(r.maxBudget) : 0), 0);
		const voucherSpend = voucherRoutes.reduce((s, r) => s + (Number.isFinite(Number(r && r.spend)) ? Number(r.spend) : 0), 0);
		const allCoupons = [];
		for (const r of voucherRoutes) {
			if (Array.isArray(r.coupons)) {
				for (const c of r.coupons) { if (c) allCoupons.push(c); }
			}
		}
		const couponCount = allCoupons.length;
		let soonest = '';
		for (const r of voucherRoutes) { const x = r && r.expiresSoonest; if (typeof x === 'string' && x !== '' && (soonest === '' || x < soonest)) soonest = x; }
		const offerModels = (doc === undefined || !Array.isArray(doc.models)) ? [] : doc.models.filter((m) => m && (m.free === true || (m.freeUntil !== undefined && Date.parse(String(m.freeUntil)) > Date.now()))).slice(0, 12);
		const singleCouponNo = couponCount === 1 ? String((allCoupons[0] && (allCoupons[0].no || allCoupons[0].id)) || '') : '';
		const voucherUsedPct = voucherBudget > 0 ? Math.max(0, Math.min(100, Math.round((voucherSpend / voucherBudget) * 100))) : 0;
		const voucherSummary = voucherRoutes.length === 0 ? null : react.createElement('div', { className: 'dcp-card' },
		react.createElement('div', { className: 'dcp-card__head' },
		react.createElement('span', { className: 'dcp-card__title' },
		t('voucherBalance'),
		react.createElement('span', { className: 'dcp-tag dcp-tag--voucher', title: singleCouponNo }, t('coupons', { count: couponCount })),
		),
		react.createElement('span', { className: 'dcp-card__value' }, fmt(voucherTotalRemain)),
		),
		react.createElement('div', { className: 'dcp-card__sub', title: soonest !== '' ? clockIso(soonest) : '' },
		t('voucherBudget', { value: fmt(voucherBudget) }) + ' · ' + t('voucherSpend', { value: fmt(voucherSpend) }) + (soonest !== '' ? ' · ' + t('expiresSoonest', { time: shortClock(soonest) }) : '') + (singleCouponNo ? ' · #' + singleCouponNo : ''),
		),
		voucherBudget > 0 ? react.createElement('div', { className: 'dcp-card__bar', title: voucherUsedPct + '%' },
		react.createElement('div', { className: 'dcp-card__barfill', style: { width: (100 - voucherUsedPct) + '%' } })) : null,
		couponCount > 1 ? allCoupons.map((c, j) => react.createElement('div', { className: 'dcp-card__row', key: String(j) },
		react.createElement('span', { className: 'dcp-card__rowname' }, String((c && (c.no || c.id || c.description)) || t('voucher'))),
		react.createElement('span', { className: 'dcp-row__num', title: c && c.expiryTime ? clockIso(c.expiryTime) : '' }, fmt(c && c.remaining) + (c && c.expiryTime ? ' · ' + shortClock(c.expiryTime) : '')),
		)) : null,
		);
		const offersList = offerModels.length === 0 ? null : react.createElement('div', { className: 'dcp-offers' },
		react.createElement('span', { className: 'dcp-offers__label' }, t('modelOffers')),
		offerModels.map((m, i) => {
		const left = freeLeft(m.freeUntil);
		const sub = left !== '' ? t('freeLeft', left) : (m && m.freeLabel ? String(m.freeLabel) : t('freeNow'));
		return react.createElement('span', {
		className: 'dcp-offers__chip', key: String((m && m.id) || '') + ':' + i,
		title: [m && m.freeLabel ? String(m.freeLabel) : '', m && m.freeUntil ? t('freeUntil', { time: clockIso(m.freeUntil) }) : ''].filter(Boolean).join(' · '),
		},
		react.createElement('span', null, String((m && (((!mergeOn || m.unmerged === true) ? (m.routeName || m.name) : m.name) || m.id)) || '?')),
		react.createElement('span', { className: 'dcp-offers__sub' }, sub),
		);
		}),
		);
		function auxSwitchRow(labelKey, shortKey, hintKey, on, onToggle, spanFull) {
		return react.createElement('button', {
		type: 'button', className: 'dcp-switch dcp-switch--aux' + (spanFull ? ' dcp-switch--span' : ''), onClick: onToggle,
		disabled: !prefsReady, 'aria-pressed': on ? 'true' : 'false',
		title: t(hintKey),
		'aria-label': t(labelKey) + ': ' + (on ? t('autoCheckinOn') : t('autoCheckinOff')),
		},
		react.createElement('span', { className: 'dcp-switch__text' }, t(labelKey),
		react.createElement('span', { className: 'dcp-switch__hint' }, t(shortKey))),
		react.createElement('span', { className: on ? 'dcp-switch__track dcp-switch__track--on' : 'dcp-switch__track' },
		react.createElement('span', { className: 'dcp-switch__knob' })),
		);
		}
		const auxPool = auxSwitchRow('poolEnabled', 'poolEnabledShort', 'poolEnabledHint', poolOn, () => void setPref('poolEnabled', !poolOn), true);
		const auxAutoCheckin = auxSwitchRow('autoCheckin', 'autoCheckinShort', 'autoCheckinHint', autoOn, () => void setAutoCheckin(!autoOn), false);
		const auxBurn = auxSwitchRow('burnExpiring', 'burnExpiringShort', 'burnExpiringHint', burnOn, () => void setPref('poolBurnExpiringFirst', !burnOn), false);
		const auxVoucher = auxSwitchRow('voucherFirstPref', 'voucherFirstShort', 'voucherFirstHint', voucherPrefOn, () => void setPref('poolVoucherFirst', !voucherPrefOn), false);
		const auxCost = auxSwitchRow('costFirst', 'costFirstShort', 'costFirstHint', costOn, () => void setPref('poolCostFirst', !costOn), false);
		const auxMerge = auxSwitchRow('mergeModels', 'mergeModelsShort', 'mergeModelsHint', mergeOn, () => void setPref('poolMergeModels', !mergeOn), false);
		const auxShowRoutes = auxSwitchRow('showRoutes', 'showRoutesShort', 'showRoutesHint', showRoutesOn, () => void setPref('poolShowRoutes', !showRoutesOn), false);
		const auxBoost = auxSwitchRow('autoBoost', 'autoBoostShort', 'autoBoostHint', boostOn, () => void setPref('poolAutoBoostEffort', !boostOn), false);

		const onResetBreaker = async (routeKey) => {
		const busyKey = routeKey || '*';
		if (brkBusy !== '') return;
		setBrkBusy(busyKey);
		try {
		const res = await clearBreaker(routeKey || '');
		const cnt = res && typeof res.cleared === 'number' ? res.cleared : (routeKey ? 1 : broken.length);
		showToast({ ok: true, text: t('breakerCleared', { count: cnt }) }, 4000);
		} catch (e) {
		showToast({ ok: false, text: t('breakerClearFail', { error: errMsg(e, t, REQUEST_TIMEOUT_MS) }) }, 5000);
		} finally {
		setBrkBusy('');
		}
		};

		const onCheckin = async () => {
		if (claim === 'busy') return;
		if (claimTimerRef.current !== null) { clearTimeout(claimTimerRef.current); claimTimerRef.current = null; }
		setClaim('busy');
		try {
		const r = await doCheckin();
		setClaim(r.ok ? 'done' : 'failed');
		const sum = r && r.body && r.body.summary ? r.body.summary : null;
		const resRows = r && r.body && Array.isArray(r.body.results) ? r.body.results : [];
		const notes = resRows.filter((x) => x && (x.note || x.message)).map((x) => String(x.displayName || x.id) + ': ' + String(x.note || x.message)).join('\n');
		if (sum) {
		const msg = t('checkinSummary', { claimed: Number(sum.claimed) || 0, done: Number(sum.done) || 0 }) + ((Number(sum.failed) || 0) > 0 ? t('checkinSummaryFail', { failed: Number(sum.failed) }) : '');
		showToast({ ok: r.ok && (Number(sum.failed) || 0) === 0, text: msg, title: notes }, 6000);
		} else {
		showToast({ ok: r.ok, text: r.ok ? t('checkinDone') : t('checkinFailed'), title: notes }, 6000);
		}
		later(() => { void loadPool(true); }, 1500);
		} catch (e) {
		setClaim('failed');
		showToast({ ok: false, text: t('checkinFailed') + ': ' + errMsg(e, t, 30000) }, 6000);
		}
		claimTimerRef.current = later(() => { claimTimerRef.current = null; setClaim('idle'); }, 5000);
		};
		const onCopyText = async (text) => {
			try {
				if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
					await navigator.clipboard.writeText(text);
					return true;
				}
			} catch {}
			try {
				if (typeof document !== 'undefined' && document.body) {
					const ta = document.createElement('textarea');
					ta.value = text;
					ta.setAttribute('readonly', '');
					ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
					document.body.appendChild(ta);
					ta.select();
					const ok = document.execCommand('copy');
					document.body.removeChild(ta);
					return ok === true;
				}
			} catch {}
			return false;
		};
		const onCopyModelId = (mId) => {
			void onCopyText(mId).then((ok) => {
				if (ok === true) showToast({ ok: true, text: t('modelIdCopied', { id: mId }) }, 2600);
				else showToast({ ok: false, text: t('copyFailed') }, 3000);
			});
		};
		const onCopy = () => {
		void copySummary(t).then((ok) => {
		if (copiedTimerRef.current !== null) { clearTimeout(copiedTimerRef.current); copiedTimerRef.current = null; }
		setCopied(ok === true);
		if (ok === true) showToast({ ok: true, text: t('summaryCopied') }, 3000);
		else showToast({ ok: false, text: t('copyFailed') }, 4000);
		copiedTimerRef.current = later(() => { copiedTimerRef.current = null; setCopied(false); }, 2200);
		});
		};

		const gqLang = (function () { try { return String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase(); } catch { return ''; } })();
		const qt = (k, params) => {
			let out;
			try { out = t(k, params); } catch { out = undefined; }
			if (typeof out === 'string' && out !== k && out !== 'undefined' && out.indexOf('{') < 0) return out;
			const zhFirst = gqLang.indexOf('zh') === 0;
			const base = (zhFirst ? (zh[k] ?? en[k]) : (en[k] ?? zh[k])) ?? k;
			return String(base).replace(/\{(\w+)\}/g, (m, n) => (params && params[n] !== undefined) ? String(params[n]) : m);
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
		function caLogin() {
			setCaBusy(true);
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), 15000);
			fetch('/plugins/dsh-pool/codearts-oauth', {
			method: 'POST', credentials: 'same-origin',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ action: 'start' }),
			signal: ctrl.signal,
			})
			.then((r) => r.json().catch(() => undefined).then((b) => ({ ok: r.ok, status: r.status, b })))
			.then(({ ok, status, b }) => {
			if (!ok || (b && b.ok === false)) throw new Error(String((b && b.error) || ('HTTP ' + status)));
			if (b && b.url) { try { window.open(b.url, '_blank', 'noopener'); } catch (e) {} }
			[1200, 4000, 10000].forEach((ms) => later(() => { void st.reload(); }, ms));
			})
			.catch((e) => { showToast({ ok: false, text: qt('caLoginFailed', { error: errMsg(e, qt, 15000) }) }, 5000); })
			.finally(() => { clearTimeout(to); setCaBusy(false); });
		}
		async function caRetry() {
			setCaBusy(true);
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), 15000);
			try {
				const r = await fetch('/plugins/dsh-pool/codearts-oauth', {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify({ action: 'refresh' }),
					signal: ctrl.signal,
				});
				if (!r.ok) {
					const b = await r.json().catch(() => undefined);
					throw new Error(String((b && b.error) || ('HTTP ' + r.status)));
				}
				await st.reload();
			} catch (e) {
				showToast({ ok: false, text: qt('caRetryFailed', { error: errMsg(e, qt, 15000) }) }, 5000);
			} finally {
				clearTimeout(to);
				setCaBusy(false);
			}
		}
		const codeartsBar = (doc === undefined || caHealthy) ? null : react.createElement('div', {
			className: 'dcp-cabar dcp-cabar--warn', role: 'status',
		},
			react.createElement('span', { className: 'dcp-cabar__label' }, qt('caTitle')),
			react.createElement('span', { className: 'dcp-cabar__value', title: caErr || '' },
			react.createElement('span', { className: 'dcp-cabar__tag' }, caReason)),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm dcp-btn--primary', disabled: caBusy, onClick: caNeedsLogin || !caLoggedIn ? caLogin : caRetry }, caBusy ? (caNeedsLogin ? qt('caLoggingIn') : qt('caRetrying')) : (caNeedsLogin || !caLoggedIn ? qt('caRelogin') : qt('caRetry'))));

		const head = react.createElement('div', { className: 'dcp-head' },
		react.createElement('span', { className: 'dcp-head__badge', 'aria-hidden': 'true' }, POOL_ICON),
		react.createElement('span', { className: 'dcp-head__title' },
		react.createElement('span', { id: 'dcp-title' }, t('panelTitle')),
		(!st.busy && st.at > 0) ? react.createElement('span', { className: 'dcp-head__state', title: t('fetchedAt', { time: clock(st.at) }) }, ago(st.at, t)) : null,
		),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', 'data-dcp-autofocus': '1', onClick: () => { if (inUsage) usagePane.reload(); void st.reload(); }, disabled: st.busy, 'aria-busy': st.busy ? 'true' : 'false' }, st.busy ? t('refreshing') : t('refresh')),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--icon', onClick: onClose, 'aria-label': t('close'), title: t('close') }, '×'),
		);
		const tabList = [['overview', 'tabOverview'], ['models', 'tabModels'], ['usage', 'tabUsage'], ['detail', 'tabDetail']];
		const onTabKeyDown = (e, idx) => {
		let nextIdx = -1;
		if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabList.length;
		else if (e.key === 'ArrowLeft') nextIdx = (idx + tabList.length - 1) % tabList.length;
		else if (e.key === 'Home') nextIdx = 0;
		else if (e.key === 'End') nextIdx = tabList.length - 1;
		if (nextIdx >= 0) {
		e.preventDefault();
		const nextKey = tabList[nextIdx][0];
		setView(nextKey);
		const el = typeof document !== 'undefined' ? document.getElementById('dcp-tab-' + nextKey) : null;
		if (el && typeof el.focus === 'function') el.focus();
		}
		};
		const overviewAlert = broken.length > 0 || (doc !== undefined && !caHealthy);
		const tabs = react.createElement('div', { className: 'dcp-tabs', role: 'tablist' },
		...tabList.map(([k, label], idx) =>
		react.createElement('button', {
		key: k, type: 'button', role: 'tab', id: 'dcp-tab-' + k,
		className: view === k ? 'dcp-tab dcp-tab--on' : 'dcp-tab',
		'aria-selected': view === k ? 'true' : 'false',
		'aria-controls': 'dcp-tabpanel',
		tabIndex: view === k ? 0 : -1,
		onKeyDown: (e) => onTabKeyDown(e, idx),
		onClick: () => setView(k),
		}, t(label), (k === 'overview' && overviewAlert) ? react.createElement('span', { className: 'dcp-tab__dot', 'aria-hidden': 'true' }) : null)));
		const showAlertLive = hasError || isStale;
		const live = react.createElement('div', {
		className: hasError ? 'dcp-live dcp-live--err' : (showAlertLive ? 'dcp-live' : 'dcp-live dcp-live--sr'),
		role: 'status', 'aria-live': 'polite',
		},
		react.createElement('span', null, hasError ? (t('errorTitle') + ' · ' + st.error) : (doc === undefined ? t('loading') : (isStale ? t('stale') : (st.busy ? t('refreshing') : t('updatedLive'))))),
		hasError ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void st.reload() }, t('retry')) : null,
		);
		const activeToast = st.prefError ? { ok: false, text: t('prefSaveFailed', { error: st.prefError }) } : toast;
		const toastBar = activeToast === null ? null : react.createElement('div', {
		className: activeToast.ok ? 'dcp-toast' : 'dcp-toast dcp-toast--err', role: 'status',
		},
		react.createElement('span', { className: 'dcp-toast__text', title: activeToast.title || activeToast.text }, activeToast.text),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', onClick: () => { showToast(null); if (st.prefError) patch({ prefError: '' }); }, 'aria-label': t('dismiss') }, '×'),
		);

		const expRoutes = (Array.isArray(routes) ? routes : []).filter((r) => r && r.expiry && r.syntheticBalance !== true);
		const expSorted = expRoutes.slice().sort((x, y) => {
		const ax = Date.parse(String(x.expiry)); const ay = Date.parse(String(y.expiry));
		return (Number.isFinite(ax) ? ax : Infinity) - (Number.isFinite(ay) ? ay : Infinity);
		});
		const expVisible = expOpen ? expSorted : expSorted.slice(0, EXPIRY_PREVIEW_COUNT);
		const expHiddenCount = Math.max(0, expSorted.length - EXPIRY_PREVIEW_COUNT);
		const expChips = expVisible.map((r) => {
		const est = r && r.expiryEstimated === true;
		const policyText = r && r.expiryPolicy ? String(r.expiryPolicy) : '';
		const noteText = r && r.expiryNote ? String(r.expiryNote) : '';
		const urls = r && Array.isArray(r.expiryUrls) ? r.expiryUrls.filter(Boolean).join(String.fromCharCode(10)) : '';
		const title = [clockIso(r.expiry), noteText, policyText, urls].filter(Boolean).join(String.fromCharCode(10));
		return react.createElement('span', { className: 'dcp-expbar__chip' + (est ? ' dcp-expbar__chip--est' : ''), key: String(r.key), title },
		react.createElement('span', { className: 'dcp-expbar__name' }, String((r && (r.displayName || r.key)) || '?')),
		react.createElement('span', { className: 'dcp-expbar__time' }, (est ? qt('expiryEstimated') + ' ' : '') + shortClock(r.expiry)));
		});
		const expiryBar = (doc === undefined || expSorted.length === 0) ? null : react.createElement('div', { className: expOpen ? 'dcp-expbar dcp-expbar--open' : 'dcp-expbar', role: 'status' },
		react.createElement('span', { className: 'dcp-expbar__label' }, qt('expiryTitle')),
		expChips,
		expHiddenCount > 0 ? react.createElement('button', {
		type: 'button', className: 'dcp-expbar__toggle', onClick: () => setExpOpen((v) => !v),
		}, expOpen ? t('showLess') : qt('expiryMore', { count: expHiddenCount })) : null,
		);

		const distColors = ['#34d399', '#60a5fa', '#fbbf24', '#a78bfa', '#22d3ee', '#f472b6', '#a3e635'];
		const distRoutes = routes.filter((r) => r && r.syntheticBalance !== true && Number.isFinite(Number(r.remaining)) && Number(r.remaining) > 0);
		const distSum = distRoutes.reduce((s, r) => s + Number(r.remaining), 0);
		const distBar = distSum > 0 && distRoutes.length > 1
			? react.createElement('div', { className: 'dcp-dist' },
				distRoutes.map((r, idx) => {
					const rem = Number(r.remaining);
					const share = Math.max(1, Math.round((rem / distSum) * 100));
					return react.createElement('div', {
						key: String(r.key || idx),
						className: 'dcp-dist__seg',
						role: 'button',
						tabIndex: 0,
						style: { width: (rem / distSum * 100) + '%', background: distColors[idx % distColors.length], cursor: 'pointer' },
						title: String((r && (r.displayName || r.key)) || '?') + ': ' + fmt(rem) + ' (' + share + '%)',
						onClick: () => setOpenRouteKey((prev) => (prev === String(r.key || '') ? '' : String(r.key || ''))),
						onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenRouteKey((prev) => (prev === String(r.key || '') ? '' : String(r.key || ''))); } },
					});
				}))
			: null;

		const totalCard = react.createElement('div', { className: isOff ? 'dcp-total dcp-total--off' : 'dcp-total' },
		react.createElement('div', { className: 'dcp-total__top' },
		react.createElement('span', { className: 'dcp-total__label' }, t('remaining')),
		react.createElement('div', { className: 'dcp-total__badges' },
		react.createElement('span', { className: isOff ? 'dcp-tag' : 'dcp-tag dcp-tag--ok' }, isOff ? t('inactive') : t('active')),
		broken.length > 0
		? react.createElement('span', { className: 'dcp-tag dcp-tag--warn' }, t('broken', { count: broken.length }))
		: react.createElement('span', { className: 'dcp-tag' }, t('brokenNone')),
		),
		),
		react.createElement('div', { className: 'dcp-total__main' },
		react.createElement('div', { className: isOff ? 'dcp-total__value dcp-total__value--off' : 'dcp-total__value' }, doc === undefined ? t('loading') : (emptyCredits ? t('unavailable') : (hasSynthetic && total === 0 ? t('unlimitedQuota') : fmt(total)))),
		react.createElement('div', { className: 'dcp-meta' },
		react.createElement('span', { className: 'dcp-meta__item' }, t('models', { count: models })),
		react.createElement('span', { className: 'dcp-meta__item' }, '· ' + t('routes', { count: routes.length })),
		react.createElement('span', { className: 'dcp-meta__item' }, '· ' + t('packages', { count: accounts.length })),
		),
		),
		distBar,
		(isOff || emptyCredits) ? react.createElement('div', { className: 'dcp-total__sub' },
			isOff ? t('disabledHint') : t('probing'),
			(!isOff && routes.length === 0 && !addOpen) ? react.createElement('button', {
				type: 'button', className: 'dcp-btn dcp-btn--xs dcp-btn--primary', style: { marginLeft: '8px' },
				onClick: () => { setAddOpen(true); void addReload(); },
			}, '＋ ' + t('addRoute')) : null) : null,
		voucherSummary,
		react.createElement('div', { className: 'dcp-hero-actions' },
		react.createElement('button', {
		type: 'button', className: 'dcp-btn dcp-btn--solid dcp-btn--sm', title: t('checkinHint'),
		onClick: () => void onCheckin(), disabled: claim === 'busy', 'aria-busy': claim === 'busy' ? 'true' : 'false',
		}, claim === 'busy' ? t('checkinBusy') : claim === 'done' ? t('checkinDone') : claim === 'failed' ? t('checkinFailed') : t('checkinAll')),
		react.createElement('button', {
		type: 'button', className: addOpen === true ? 'dcp-btn dcp-btn--primary dcp-btn--sm' : 'dcp-btn dcp-btn--sm',
		onClick: addToggle, 'aria-expanded': addOpen === true ? 'true' : 'false',
		}, addOpen === true ? t('addRouteHide') : '＋ ' + t('addRoute')),
		react.createElement('button', {
		type: 'button', className: 'dcp-btn dcp-btn--sm', style: { marginLeft: 'auto' },
		onClick: onCopy, disabled: doc === undefined,
		}, copied ? t('copied') : t('copy')),
		),
		);

		const elapsedMs = st.at > 0 ? Math.max(0, Date.now() - st.at) : 0;
		const liveLeftSec = (b) => Math.max(0, Math.ceil(((Number(b && b.leftMs) || 0) - elapsedMs) / 1000));

		const brokenByKey = new Map();
		for (const b of broken) { if (b && b.key) brokenByKey.set(String(b.key), b); }
		const brokenKeys = new Set(brokenByKey.keys());
		const routeNameByKey = new Map();
		for (const r of routes) { if (r && r.key) routeNameByKey.set(String(r.key), String(r.displayName || r.key)); }
		const burningKeys = new Set();
		const balanceList = doc && doc.pool && Array.isArray(doc.pool.balance) ? doc.pool.balance : [];
		for (const item of balanceList) {
			if (item && typeof item.routeKey === 'string' && item.routeKey !== '') burningKeys.add(item.routeKey);
		}
		const breakerBar = broken.length === 0 ? null : react.createElement('div', { className: 'dcp-brkbar', role: 'status' },
		react.createElement('div', { className: 'dcp-brkbar__head' },
		react.createElement('span', { className: 'dcp-brkbar__title' }, t('breakerTitle') + ' · ' + t('broken', { count: broken.length })),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker('') }, t('breakerClearAll')),
		),
		react.createElement('div', { className: 'dcp-brkbar__list' }, broken.map((b) => {
		const k = String((b && b.key) || '');
		const nm = routeNameByKey.get(k) || k;
		return react.createElement('span', { className: 'dcp-brkbar__chip', key: k, title: k + ' · ' + String((b && b.kind) || '') },
		react.createElement('span', null, nm),
		react.createElement(BreakerCountdown, { leftMs: b && b.leftMs, fetchedAt: st.at, kind: b && b.kind, onZero: onBreakerZero }),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker(k) }, t('breakerClearOne')),
		);
		})),
		);
		const filteredRoutes = routes.filter((r) => {
			const rem = Number(r && r.remaining);
			return (Number.isFinite(rem) && rem > 0) || (r && r.error) || (r && r.stale === true) || brokenKeys.has(String(r && r.key)) || (r && r.syntheticBalance === true);
		});
		const visibleRoutes = showAllRoutes ? routes : filteredRoutes;
		const hiddenRouteCount = routes.length - filteredRoutes.length;
		const sameAccountKeys = (() => {
			const seen = {};
			routes.forEach((r) => {
				const id = r && r.identity && typeof r.identity.userId === 'string' ? r.identity.userId : '';
				if (id === '' || !r || typeof r.kind !== 'string') return;
				const gk = r.kind + '|' + id;
				if (seen[gk] === undefined) seen[gk] = [];
				seen[gk].push(String(r.key));
			});
			const dup = {};
			Object.keys(seen).forEach((gk) => { if (seen[gk].length > 1) seen[gk].forEach((k) => { dup[k] = seen[gk]; }); });
			return dup;
		})();
		const routeRows = visibleRoutes.map((r) => {
		const rKey = String((r && r.key) || '');
		const rawRem = r && r.remaining;
		const remain = (rawRem === null || rawRem === undefined || rawRem === '') ? NaN : Number(rawRem);
		const hasNum = Number.isFinite(remain);
		const err = r && r.error;
		const brk = brokenByKey.get(rKey);
		const brkSec = brk ? liveLeftSec(brk) : 0;
		const isBurning = burningKeys.has(rKey);
		const isBurnFirst = r && r.burnFirst === true;
		const hasToday = (r && r.expiringToday === true) || (Number.isFinite(Number(r && r.expiring)) && Number(r.expiring) > 0 && r.expiringAt !== undefined);
		const rank = Number.isFinite(Number(r && r.consumeRank)) ? Number(r.consumeRank) : 0;
		const isRouteOpen = openRouteKey === rKey && rKey !== '';
		const low = hasNum && remain > 0 && remain < LOW_CREDIT;
		const totalN = Number(r && r.total);
		const width = hasNum && Number.isFinite(totalN) && totalN > 0 ? Math.max(0, Math.min(100, (remain / totalN) * 100)) : pct(hasNum ? remain : 0, maxRemaining);
		const barClass = err || brk ? 'dcp-row__barfill dcp-row__barfill--err' : (low ? 'dcp-row__barfill dcp-row__barfill--low' : 'dcp-row__barfill');
		const dotClass = err || brk ? 'dcp-row__dot dcp-row__dot--err' : (low || (r && r.stale === true) ? 'dcp-row__dot dcp-row__dot--warn' : (isBurning ? 'dcp-row__dot dcp-pulse' : 'dcp-row__dot'));
		const est = r && r.expiryEstimated === true;
		const policyText = r && r.expiryPolicy ? String(r.expiryPolicy) : '';
		const noteText = r && r.expiryNote ? String(r.expiryNote) : '';
		const expTitle = [r && r.expiry ? clockIso(r.expiry) : '', noteText, policyText].filter(Boolean).join(String.fromCharCode(10));
		const remainStr = hasNum ? fmt(remain) + (Number.isFinite(totalN) && totalN > 0 ? ' / ' + fmt(totalN) : '') : (r && r.syntheticBalance === true ? t('unlimitedQuota') : '—');
		const tags = [
			isBurnFirst ? react.createElement('span', { key: 'bf', className: 'dcp-tag dcp-tag--burn' }, t('burnFirstBadge')) : null,
			r && r.voucher === true ? react.createElement('span', { key: 'v', className: 'dcp-tag dcp-tag--voucher' }, t('voucher')) : null,
			r && r.syntheticBalance === true ? react.createElement('span', { key: 'syn', className: 'dcp-tag dcp-tag--ok' }, t('unlimitedQuota')) : null,
			hasToday ? react.createElement('span', { key: 'td', className: 'dcp-tag dcp-tag--warn', title: clockIso(r.expiringAt) }, t('burnToday', { value: fmt(r.expiring) })) : null,
			isBurning ? react.createElement('span', { key: 'bn', className: 'dcp-tag dcp-tag--burn' }, t('burningNow')) : null,
			brk ? react.createElement('span', { key: 'bk', className: 'dcp-tag dcp-tag--err', title: String(brk.kind || '') }, t('breakerLeft', { sec: brkSec })) : null,
			err ? react.createElement('span', { key: 'er', className: 'dcp-tag dcp-tag--err', title: String(err) }, t('routeError')) : (low ? react.createElement('span', { key: 'lw', className: 'dcp-tag dcp-tag--warn' }, t('lowCredit')) : null),
			sameAccountKeys[rKey] !== undefined
				? react.createElement('span', { key: 'sa', className: 'dcp-tag dcp-tag--err', title: t('sameAccountHint', { keys: sameAccountKeys[rKey].join(' / '), id: String((r && r.identity && r.identity.userId) || '') }) }, t('sameAccount'))
				: null,
			r && r.identity && r.identity.deviceCollision === true
				? react.createElement('span', { key: 'dc', className: 'dcp-tag dcp-tag--err', title: t('deviceCollisionHint', { id: String((r && r.identity && r.identity.deviceId) || '') }) }, t('deviceCollision'))
				: null,
			r && r.stale === true ? react.createElement('span', { key: 'st', className: 'dcp-tag dcp-tag--warn', title: String((r && r.error) || '') || t('routeStaleHint') }, t('routeStale', { time: shortClock(r.lastGoodAt) || '—' })) : null,
		].filter(Boolean);
		const cardClass = 'dcp-route-card' + (err || brk ? ' dcp-route-card--err' : ((isBurning || rank === 1) ? ' dcp-route-card--burn' : ''));
		return react.createElement('div', { className: cardClass, key: rKey },
		react.createElement('button', {
		type: 'button', className: 'dcp-route-card__top', 'aria-expanded': isRouteOpen ? 'true' : 'false',
		onClick: () => setOpenRouteKey((cur) => (cur === rKey ? '' : rKey)),
		},
		rank > 0 ? react.createElement('span', { className: rank === 1 ? 'dcp-rank dcp-rank--first' : 'dcp-rank' }, '#' + rank) : null,
		react.createElement('span', { className: dotClass, 'aria-hidden': 'true' }),
		react.createElement('span', { className: 'dcp-row__name', title: String((r && (r.displayName || r.key)) || '?') }, String((r && (r.displayName || r.key)) || '?')),
		react.createElement('span', { className: 'dcp-row__num' }, t('remainingShort', { value: remainStr })),
		),
		hasNum ? react.createElement('div', { className: 'dcp-row__bar' }, react.createElement('div', { className: barClass, style: { width: width + '%' } })) : null,
		tags.length > 0 ? react.createElement('div', { className: 'dcp-route-card__tags' }, ...tags) : null,
		(r && (r.expiry || brk)) ? react.createElement('div', { className: 'dcp-row__sub' },
		r.expiry ? react.createElement('span', { className: 'dcp-expiry', title: expTitle }, (est ? qt('expiryEstimated') + ' ' : '') + t('expiry', { time: shortClock(r.expiry) })) : react.createElement('span', null),
		brk ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker(rKey) }, t('breakerClearOne')) : null,
		) : null,
		isRouteOpen ? react.createElement('div', { className: 'dcp-route-card__detail' },
			react.createElement('span', null, t('models', { count: Number(r && r.modelCount) || 0 })),
			Number(r && r.hiddenModelCount) > 0 ? react.createElement('span', null, t('routeHiddenModels', { count: Number(r.hiddenModelCount) })) : null,
			Array.isArray(r && r.droppedModels) && r.droppedModels.length > 0 ? react.createElement('span', { title: r.droppedModels.join(', ') }, t('routeDroppedModels', { count: r.droppedModels.length })) : null,
			react.createElement('span', null, t('routePriority', { p: Number(r && r.priority) || 0 })),
			react.createElement('span', { style: { fontFamily: 'var(--cp-mono)' } }, rKey),
			noteText ? react.createElement('span', { style: { flexBasis: '100%' } }, noteText) : null,
			policyText ? react.createElement('span', { style: { flexBasis: '100%' } }, policyText) : null,
		) : null,
		);
		});

		const addChannels = (addList && Array.isArray(addList.channels)) ? addList.channels : [];
		const addOf = (kind) => addChannels.filter((c) => c && c.kind === kind);
		const addNextId = (kind) => {
			if (kind === 'workbuddy') {
				const n = Number(addList && addList.nextWorkbuddySlot);
				return 'workbuddy' + (Number.isFinite(n) && n > 0 ? n : addOf('workbuddy').length + 1);
			}
			if (kind === 'trae') {
				for (let i = 1; ; i += 1) { const id = i === 1 ? 'trae' : 'trae' + i; if (addOf('trae').every((c) => c.id !== id)) return id; }
			}
			if (kind === 'qoder') {
				for (let i = 1; ; i += 1) { const id = 'qoder' + i; if (addOf('qoder').every((c) => c.id !== id)) return id; }
			}
			return '';
		};
		const addSlotRow = (c) => {
			const busy = addBusy === 'login:' + String(c.id);
			const rebinding = addBusy === 'rebind:' + String(c.id);
			const unavailable = c.state === 'unavailable';
			const signedIn = c.state === 'signed-in';
			const canRebind = c.kind === 'trae' && unavailable !== true;
			return react.createElement('div', { className: 'dcp-add__slot', key: 'add-slot-' + String(c.id) },
				react.createElement('span', { className: 'dcp-add__name' }, String(c.displayName || c.id)),
				react.createElement('span', { className: 'dcp-add__acc' },
					signedIn
					? String(c.account || '') + (typeof c.userId === 'string' && c.userId !== '' ? ' · ' + c.userId.slice(-6) : '')
					: (unavailable ? t('addUnavailable') : t('addSignedOut')),
				),
				react.createElement('button', {
					type: 'button', className: 'dcp-btn dcp-btn--sm' + (signedIn ? '' : ' dcp-btn--primary'),
					disabled: busy || rebinding || unavailable, onClick: () => addLogin(c),
					title: unavailable ? t('addRestartHint', { id: String(c.id) }) : (typeof c.userId === 'string' && c.userId !== '' ? t('addKeepAccount', { id: c.userId }) : ''),
				}, busy ? t('addLoggingIn') : (signedIn ? t('addRelogin') : t('addLogin'))),
				canRebind ? react.createElement('button', {
					type: 'button', className: 'dcp-btn dcp-btn--sm',
					disabled: busy || rebinding, onClick: () => addLogin(c, { rebind: true }),
					title: t('addRebindHint'),
				}, rebinding ? t('addLoggingIn') : t('addRebind')) : null,
			);
		};
		const addPatForm = (c) => {
			const busy = addBusy === 'pat:' + String(c.id);
			return react.createElement('div', { className: 'dcp-add__form', key: 'add-pat-' + String(c.id) },
				react.createElement('div', { className: 'dcp-add__slot' },
					react.createElement('span', { className: 'dcp-add__name' }, String(c.displayName || c.id)),
					react.createElement('span', { className: 'dcp-add__acc' }, c.state === 'signed-in' ? String(c.account || '') : t('addSignedOut')),
				),
				react.createElement('div', { className: 'dcp-add__row' },
					react.createElement('input', {
						className: 'dcp-input', type: 'password', placeholder: t('addPatLabel'),
						value: addPat[c.id] === undefined ? '' : addPat[c.id],
						onChange: (e) => setAddPat(Object.assign({}, addPat, { [c.id]: e.target.value })),
					}),
					react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: busy, onClick: () => addSavePat(c) }, busy ? t('addCreating') : t('addPatSave')),
				),
			);
		};
		const addNewSlot = (kind) => react.createElement('div', { className: 'dcp-add__row' },
			react.createElement('input', {
				className: 'dcp-input', placeholder: t('addSlotId'),
				value: addDraft[kind] === undefined ? addNextId(kind) : addDraft[kind],
				onChange: (e) => setAddDraft(Object.assign({}, addDraft, { [kind]: e.target.value })),
			}),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: addBusy === 'create:' + kind, onClick: () => addCreateSlot(kind) }, addBusy === 'create:' + kind ? t('addCreating') : t('addNewSlot')),
		);
		const addField = (key, placeholder, extraProps) => react.createElement('input', Object.assign({
			className: 'dcp-input', placeholder,
			value: addCustom[key] === undefined ? '' : addCustom[key],
			onChange: (e) => setAddCustom(Object.assign({}, addCustom, { [key]: e.target.value })),
		}, extraProps || {}));
		const addCustomForm = react.createElement('div', { className: 'dcp-add__form' },
			addField('id', t('addCustomId')),
			addField('baseUrl', t('addCustomBase')),
			addField('apiPath', t('addCustomPath')),
			addField('models', t('addCustomModels')),
			addField('key', t('addCustomKey'), { type: 'password', autoComplete: 'off' }),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--primary dcp-btn--sm', disabled: addBusy === 'custom', onClick: addSubmitCustom }, addBusy === 'custom' ? t('addCreating') : t('addCustomSubmit')),
		);
		const addCodeartsRows = addOf('codearts').length > 0
			? addOf('codearts').map(addSlotRow)
			: [addSlotRow({ id: 'codearts', kind: 'codearts', displayName: 'CodeArts', state: 'signed-out' })];
		const addDoubaoRows = addOf('doubao').length > 0
			? addOf('doubao').map(addSlotRow)
			: [addSlotRow({ id: 'doubao', kind: 'doubao', displayName: '豆包工作', state: 'signed-out' })];
		const addPlatforms = [
			['workbuddy', t('addWorkbuddy')],
			['trae', t('addTrae')],
			['codearts', t('addCodearts')],
			['doubao', t('addDoubao')],
			['qoder', t('addQoder')],
			['custom', t('addCustomPlatform')],
		];
		const addBodyByTab = () => {
			if (addTab === 'workbuddy') return react.createElement('div', { className: 'dcp-add__card' }, addOf('workbuddy').length > 0 ? addOf('workbuddy').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('workbuddy'));
			if (addTab === 'trae') return react.createElement('div', { className: 'dcp-add__card' }, addOf('trae').length > 0 ? addOf('trae').map(addSlotRow) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('trae'));
			if (addTab === 'codearts') return react.createElement('div', { className: 'dcp-add__card' }, addCodeartsRows);
			if (addTab === 'doubao') return react.createElement('div', { className: 'dcp-add__card' }, addDoubaoRows);
			if (addTab === 'qoder') return react.createElement('div', { className: 'dcp-add__card' }, addOf('qoder').length > 0 ? addOf('qoder').map(addPatForm) : react.createElement('div', { className: 'dcp-add__hint' }, t('addEmpty')), addNewSlot('qoder'));
			return react.createElement('div', { className: 'dcp-add__card' }, react.createElement('div', { className: 'dcp-add__hint' }, t('addCustomIntro')), addCustomForm);
		};
		const addSec = addOpen !== true ? null : react.createElement('div', { className: 'dcp-add' },
			react.createElement('div', { className: 'dcp-add__hint' }, t('addIntro')),
			react.createElement('div', { className: 'dcp-add__tabs', role: 'tablist' },
				addPlatforms.map(([pk, pl]) => react.createElement('button', {
					key: pk, type: 'button', role: 'tab', 'aria-selected': addTab === pk ? 'true' : 'false',
					className: addTab === pk ? 'dcp-add__tab dcp-add__tab--on' : 'dcp-add__tab',
					onClick: () => setAddTab(pk),
				}, pl)),
			),
			addListBusy === true && addList === undefined ? react.createElement('div', { className: 'dcp-add__hint' }, t('addLoading')) : addBodyByTab(),
			addNote === undefined ? null : react.createElement('div', { className: 'dcp-add__msg' + (addNote.ok === true ? ' dcp-add__msg--ok' : ' dcp-add__msg--err') }, addNote.text),
		);

		const hasBurnFirst = Array.isArray(doc && doc.pool && doc.pool.burnFirst) && doc.pool.burnFirst.length > 0;
		const routesSec = react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('routesTitle')),
		react.createElement('span', { className: 'dcp-tag dcp-tag--ok' }, hasBurnFirst ? t('orderBurnFirst') : (t('order') + ' · ' + (voucherFirst ? t('orderVoucher') : t('orderCredits')))),
		hiddenRouteCount > 0 ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => setShowAllRoutes((v) => !v) }, showAllRoutes ? t('showLess') : t('showAll', { count: routes.length })) : null,
		),
		addSec,
		routesSecEmpty(routes.length, t),
		routes.length > 0 ? react.createElement('div', { className: 'dcp-routes-list' }, routeRows) : null,
		);

		// —— 模型库独立页签 ——
		const libModels = (doc === undefined || !Array.isArray(doc.models)) ? [] : doc.models;
		const libQ = String(libQuery || '').trim().toLowerCase();
		const libFiltered = libModels.filter((m) => {
		if (!m) return false;
		if (libFilter === 'free' && m.free !== true) return false;
		if (libFilter === 'reasoning' && m.reasoning !== true) return false;
		if (libQ === '') return true;
		const hay = (String(m.baseName || '') + ' ' + String(m.name || '') + ' ' + String(m.id || '') + ' ' + (Array.isArray(m.channelLabels) ? m.channelLabels.join(' ') : '')).toLowerCase();
		return hay.includes(libQ);
		});
		const latchesMap = (doc && doc.pool && doc.pool.latches && typeof doc.pool.latches === 'object') ? doc.pool.latches : {};
		const librarySec = react.createElement('div', { className: 'dcp-sec dcp-lib' },
		offersList,
		react.createElement('div', { className: 'dcp-lib__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('modelLibrary')),
		boostOn ? react.createElement('span', { className: 'dcp-lib__effort', title: t('libHint') }, t('effortAuto')) : null,
		react.createElement('span', { className: 'dcp-lib__count' }, t('curatedCount', { count: libModels.length })),
		),
		libModels.length > 0 ? react.createElement('div', { className: 'dcp-filterbar' },
		react.createElement('input', {
		className: 'dcp-input', type: 'search', value: libQuery, placeholder: t('libSearchPlaceholder'),
		'aria-label': t('libSearchPlaceholder'),
		onChange: (e) => setLibQuery(e && e.target ? e.target.value : ''),
		}),
		react.createElement('div', { className: 'dcp-lib__pills' },
		...[['all', 'libFilterAll'], ['free', 'libFilterFree'], ['reasoning', 'libFilterReasoning']].map(([fk, fl]) =>
		react.createElement('button', {
		key: fk, type: 'button',
		className: libFilter === fk ? 'dcp-lib__pill dcp-lib__pill--on' : 'dcp-lib__pill',
		onClick: () => setLibFilter(fk),
		}, t(fl))))) : null,
		libModels.length === 0
		? react.createElement('div', { className: 'dcp-empty' }, doc === undefined ? t('loading') : t('noRoutes'))
		: (libFiltered.length === 0
		? react.createElement('div', { className: 'dcp-empty' }, t('noMatch'))
		: react.createElement('div', { className: 'dcp-lib__list' }, libFiltered.map((m, i) => {
		const mId = String((m && m.id) || '');
		const nm = String((m && m.baseName) || (m && m.name) || mId || '?');
		const labels = (m && Array.isArray(m.channelLabels)) ? m.channelLabels : [];
		const cRoutes = (m && Array.isArray(m.routes)) ? m.routes : [];
		const free = !!(m && m.free === true);
		const rateN = (m && m.rate !== undefined) ? Number(m.rate) : NaN;
		const isOpen = libOpenId === mId && mId !== '';
		const activeLatch = mId && typeof latchesMap[mId] === 'string' ? latchesMap[mId] : '';
		const ctxK = Number(m && m.contextWindow) > 0 ? Math.round(Number(m.contextWindow) / 1000) : 0;
		return react.createElement('div', { className: 'dcp-lib__item', key: mId + ':' + i },
		react.createElement('button', {
		type: 'button', className: 'dcp-lib__row', 'aria-expanded': isOpen ? 'true' : 'false',
		onClick: () => setLibOpenId((cur) => (cur === mId ? '' : mId)),
		},
		react.createElement('span', { className: i < 5 ? 'dcp-lib__rank dcp-lib__rank--top' : 'dcp-lib__rank' }, String(i + 1)),
		react.createElement('div', { className: 'dcp-lib__main' },
		react.createElement('span', { className: 'dcp-lib__name', title: String((m && m.routeName) || nm) }, nm),
		(showRoutesOn || !mergeOn || (m && m.unmerged === true)) && labels.length > 0
		? react.createElement('div', { className: 'dcp-lib__src' },
		labels.map((L, k) => react.createElement('span', { className: 'dcp-lib__chip', key: String(k) }, String(L))),
		)
		: null,
		),
		react.createElement('div', { className: 'dcp-lib__tags' },
		free ? react.createElement('span', { className: 'dcp-lib__free' }, t('libFree')) : null,
		Number.isFinite(rateN) && rateN > 0 ? react.createElement('span', { className: 'dcp-lib__rate' }, t('rate', { value: fmt(rateN) })) : null,
		)),
		isOpen ? react.createElement('div', { className: 'dcp-lib__sub' },
		react.createElement('span', null, t('libRoutesDetail') + ':'),
		...(cRoutes.length > 0 ? cRoutes : labels).map((rk, rkIdx) => {
		const rkStr = String(rk);
		const isLatch = activeLatch !== '' && rkStr === activeLatch;
		return react.createElement('span', {
		key: rkStr + ':' + rkIdx,
		className: isLatch ? 'dcp-lib__chip dcp-lib__chip--latch' : 'dcp-lib__chip',
		}, routeNameByKey.get(rkStr) || rkStr, isLatch ? ' · ' + t('libLatch') : '');
		}),
		ctxK > 0 ? react.createElement('span', { className: 'dcp-lib__rate' }, t('libCtx', { k: ctxK })) : null,
		mId !== '' ? react.createElement('button', {
			type: 'button', className: 'dcp-btn dcp-btn--xs',
			style: { marginLeft: 'auto', fontFamily: 'var(--cp-mono)' },
			onClick: () => onCopyModelId(mId),
		}, mId) : null,
		) : null,
		);
		}))),
		);

		// —— 设置与套餐页签 ——
		const prefsAndCheckinSec = react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('libOptsTitle')),
		react.createElement('button', {
		type: 'button', className: 'dcp-btn dcp-btn--primary dcp-btn--sm', title: t('checkinHint'),
		onClick: () => void onCheckin(), disabled: claim === 'busy', 'aria-busy': claim === 'busy' ? 'true' : 'false',
		}, claim === 'busy' ? t('checkinBusy') : claim === 'done' ? t('checkinDone') : claim === 'failed' ? t('checkinFailed') : t('checkinAll')),
		),
		react.createElement('div', { className: 'dcp-lib__opts' },
		auxPool, auxAutoCheckin, auxBurn, auxVoucher, auxCost, auxMerge, auxShowRoutes, auxBoost,
		),
		);

		const accountsSec = accounts.length === 0 ? null : react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('accountsTitle') + ' · ' + t('packages', { count: groupedAccounts.length })),
		accounts.length > positiveCount ? react.createElement('button', {
		type: 'button', className: hideZero ? 'dcp-btn dcp-btn--primary dcp-btn--sm' : 'dcp-btn dcp-btn--sm',
		onClick: () => setHideZero((v) => !v),
		}, hideZero ? t('showZero', { count: accounts.length }) : t('hideZero', { count: positiveCount })) : null,
		),
		react.createElement('div', { className: 'dcp-filterbar' },
		react.createElement('input', { className: 'dcp-input', type: 'search', value: query, placeholder: t('searchPlaceholder'),
		onChange: (e) => setQuery(e && e.target ? e.target.value : ''), 'aria-label': t('searchPlaceholder') }),
		),
		groupedAccounts.length === 0 ? react.createElement('div', { className: 'dcp-empty' }, t('noMatch')) : null,
		shown.map((g, i) => {
		const a = g.sample;
		const info = cleanAccountLabel(a, i);
		const isZero = Number.isFinite(g.remain) && g.remain <= 0;
		const expS = g.earliestMs === undefined ? '' : shortClock(g.earliestMs);
		return react.createElement('div', { className: isZero ? 'dcp-row dcp-row--zero' : 'dcp-row', key: String((a && a.route) || '') + ':' + accountPkgName(a) + ':' + i, title: info.full + (g.count > 1 ? ' · ×' + g.count : '') },
		info.badge ? react.createElement('span', { className: 'dcp-tag' }, info.badge) : null,
		react.createElement('span', { className: 'dcp-row__name' }, info.name),
		g.count > 1 ? react.createElement('span', { className: 'dcp-tag' }, '×' + g.count) : null,
		react.createElement('span', { className: 'dcp-row__num' }, fmt(g.remain) + (g.hasSize ? ' / ' + fmt(g.size) : '')),
		expS ? react.createElement('span', { className: 'dcp-expiry', title: g.earliestMs === undefined ? '' : clock(g.earliestMs) }, expS) : null,
		);
		}),
		expanded || q !== '' || groupedAccounts.length <= COLLAPSED_COUNT ? null : react.createElement('button', { type: 'button', className: 'dcp-more', onClick: () => setExpanded(true) }, t('showAll', { count: groupedAccounts.length })),
		expanded ? react.createElement('button', { type: 'button', className: 'dcp-more', onClick: () => setExpanded(false) }, t('showLess')) : null,
		);
		const note = react.createElement('div', { className: 'dcp-note' },
		react.createElement('span', { className: 'dcp-note__text' }, doc === undefined ? '' : t('patch', { patch: String(doc.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(st.at) })),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: onCopy, disabled: doc === undefined }, copied ? t('copied') : t('copy')),
		);

		const overview = react.createElement(react.Fragment, null, totalCard, breakerBar, expiryBar, routesSec);
		const detail = react.createElement(react.Fragment, null, prefsAndCheckinSec, accountsSec, note);
		const body = inUsage
		? react.createElement(UsageSection, { t, doc: usagePane.doc, failed: usagePane.failed, busy: usagePane.busy, reload: usagePane.reload, currentCredits: total })
		: (view === 'models' ? librarySec : (view === 'detail' ? detail : overview));
		const onPanelKeyDown = (e) => {
			if (!e || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
			if (e.key !== 'r' && e.key !== 'R') return;
			const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : '';
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
			e.preventDefault();
			if (inUsage) usagePane.reload();
			void st.reload();
		};
		return react.createElement('div', { className: 'dcp-pop-inner', onKeyDown: onPanelKeyDown, style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } },
		head, tabs, codeartsBar, toastBar, inUsage ? null : live,
		react.createElement('div', { className: 'dcp-body', id: 'dcp-tabpanel', role: 'tabpanel', 'aria-labelledby': 'dcp-tab-' + view }, body),
		);
		}
		function routesSecEmpty(len, t) {
		return len === 0 ? react.createElement('div', { className: 'dcp-empty' }, t('noRoutes')) : null;
		}

		function AutoEffortWatcher(props) {
		  const scope = props && props.scope;
		  const sessionId = props && props.sessionId;
		  const lastKeyRef = react.useRef(null);
		  const attemptedRef = react.useRef(null);
		  react.useEffect(() => {
		    lastKeyRef.current = null;
		    attemptedRef.current = null;
		    if (!scope || !scope.modelDirectories || typeof sessionId !== 'string') return undefined;
		    if (shared.prefs === undefined) void loadPrefs();
		    let directory = null;
		    let unsubscribe = null;
		    let disposed = false;
		    const applyHighest = () => {
		      if (disposed || !directory) return;
		      if (!shared.prefs || shared.prefs.poolAutoBoostEffort !== true) return;
		      let snap;
		      try { snap = directory.store.getSnapshot(); } catch { return; }
		      const current = snap && snap.current;
		      if (!current || typeof current.provider !== 'string' || typeof current.model !== 'string') return;
		      const key = current.provider + '\0' + current.model;
		      if (attemptedRef.current !== null && attemptedRef.current !== key) attemptedRef.current = null;
		      if (attemptedRef.current === key) return;
		      const groups = Array.isArray(snap.groups) ? snap.groups : [];
		      let efforts = [];
		      for (const g of groups) {
		        if (g && g.id === current.provider) {
		          const models = Array.isArray(g.models) ? g.models : [];
		          for (const m of models) {
		            if (m && m.id === current.model) {
		              efforts = m.reasoning && Array.isArray(m.reasoning.efforts) ? m.reasoning.efforts : [];
		            }
		          }
		        }
		      }
		      if (efforts.length === 0) return;
		      let top = null;
		      for (let i = AUTO_EFFORT_ORDER.length - 1; i >= 0; i--) {
		        const lv = AUTO_EFFORT_ORDER[i];
		        if (efforts.some((e) => e && e.id === lv)) { top = lv; break; }
		      }
		      if (top === null) { attemptedRef.current = key; return; }
		      const currentEffort = typeof current.reasoningEffort === 'string' && current.reasoningEffort.length > 0
		        ? current.reasoningEffort : null;
		      if (currentEffort === top) { lastKeyRef.current = key; attemptedRef.current = key; return; }
		      try {
		        const r = directory.select({ provider: current.provider, model: current.model, reasoningEffort: top });
		        Promise.resolve(r).catch(() => {});
		        lastKeyRef.current = key;
		        attemptedRef.current = key;
		      } catch {}
		    };
		    const resolve = () => {
		      try { directory = scope.modelDirectories.directoryFor(sessionId); } catch { directory = null; }
		      if (directory && directory.store && typeof directory.store.subscribe === 'function') {
		        try { unsubscribe = directory.store.subscribe(applyHighest); } catch { unsubscribe = null; }
		      }
		      if (directory && typeof directory.load === 'function') {
		        try { Promise.resolve(directory.load()).catch(() => {}); } catch {}
		      }
		      applyHighest();
		    };
		    resolve();
		    listeners.add(applyHighest);
		    return () => {
		      disposed = true;
		      listeners.delete(applyHighest);
		      if (unsubscribe) { try { unsubscribe(); } catch {} }
		    };
		  }, [scope, sessionId]);
		  return null;
		}

		function PoolSidebarEntry(props) {
		const t = typeof props.t === 'function' ? props.t : (k) => (zh[k] ?? en[k] ?? k);
		const wide = props.wide !== false;
		const st = usePool(false);
		const [open, setOpen] = react.useState(false);
		const [pos, setPos] = react.useState(undefined);
		const btn = react.useRef(null);
		const panel = react.useRef(null);
		const closeReasonRef = react.useRef('');
		const doc = st.doc;
		const total = doc === undefined ? undefined : Number(doc.credits && doc.credits.total);
		const sideRoutes = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.routes) ? doc.pool.routes : []);
		const sideBroken = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.broken) ? doc.pool.broken : []);
		const sideSynthetic = sideRoutes.some((r) => r && r.syntheticBalance === true);
		const isOff = doc !== undefined && doc.active === false;
		const hasError = st.error !== '' && doc === undefined;
		const tone = hasError || isOff || sideBroken.length > 0 ? 'warn' : (doc === undefined ? 'off' : 'ok');
		const badge = hasError ? '!' : (isOff ? t('inactive') : (doc === undefined ? '…' : (sideSynthetic && total === 0 ? t('unlimitedQuota') : (Number.isFinite(total) ? fmt(total) : '—'))));
		const labelText = t('nav') + (doc === undefined ? '' : ' · ' + t('remaining') + ' ' + (isOff ? t('inactive') : (sideSynthetic && total === 0 ? t('unlimitedQuota') : fmt(total)))) + (sideBroken.length > 0 ? ' (' + t('broken', { count: sideBroken.length }) + ')' : '');

		const place = react.useCallback(() => {
		const node = btn.current;
		if (node === null || typeof node.getBoundingClientRect !== 'function') return;
		const rect = node.getBoundingClientRect();
		const vw = window.innerWidth, vh = window.innerHeight;
		const w = Math.min(476, Math.max(320, vw - 32));
		const h = Math.min(680, Math.max(360, vh * 0.78));
		let left = rect.right + 10;
		if (left + w + 12 > vw) left = rect.left - w - 10;
		if (left < 8) left = Math.max(8, Math.min(vw - w - 8, rect.left));
		let top = rect.bottom - h;
		if (top < 8) top = rect.top;
		if (top + h + 8 > vh) top = Math.max(8, vh - h - 8);
		setPos((prev) => (prev && prev.left === left && prev.top === top && prev.width === w && prev.height === h ? prev : { left: left, top: top, width: w, height: h }));
		}, []);

		react.useEffect(() => {
		if (!open) return undefined;
		place();
		const focusId = setTimeout(() => {
		const root = panel.current || document.getElementById(POOL_PANEL_ID);
		if (root === null || root === undefined) return;
		const target = typeof root.querySelector === 'function' ? root.querySelector('[data-dcp-autofocus]') : null;
		if (target !== null && target !== undefined && typeof target.focus === 'function') target.focus();
		else if (typeof root.focus === 'function') root.focus();
		}, 0);
		const onDown = (e) => {
		if (btn.current !== null && typeof btn.current.contains === 'function' && btn.current.contains(e.target)) return;
		if (panel.current !== null && panel.current !== undefined && typeof panel.current.contains === 'function' && panel.current.contains(e.target)) return;
		closeReasonRef.current = 'outside';
		setOpen(false);
		};
		const onKey = (e) => {
			if (!e || e.isComposing || e.keyCode === 229) return;
			if (e.key === 'Escape') { closeReasonRef.current = 'escape'; setOpen(false); }
		};
		const onScroll = (e) => {
		if (panel.current !== null && panel.current !== undefined && e && e.target instanceof Node && panel.current.contains(e.target)) return;
		place();
		};
		document.addEventListener('pointerdown', onDown);
		document.addEventListener('keydown', onKey);
		window.addEventListener('resize', place);
		window.addEventListener('scroll', onScroll, true);
		return () => {
		clearTimeout(focusId);
		document.removeEventListener('pointerdown', onDown);
		document.removeEventListener('keydown', onKey);
		window.removeEventListener('resize', place);
		window.removeEventListener('scroll', onScroll, true);
		if (closeReasonRef.current !== 'outside' && btn.current !== null && typeof btn.current.focus === 'function') btn.current.focus();
		closeReasonRef.current = '';
		};
		}, [open, place]);

		const onPanelKey = (e) => {
		if (e.key !== 'Tab') return;
		const root = panel.current;
		if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return;
		const items = Array.from(root.querySelectorAll('button:not([disabled]),input:not([disabled]),[tabindex]:not([tabindex="-1"])'));
		if (items.length === 0) return;
		const first = items[0], last = items[items.length - 1];
		if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
		else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
		};
		const toggle = () => { closeReasonRef.current = 'button'; place(); setOpen((v) => !v); };
		const fallback = { left: 8, top: 8, width: Math.min(476, 400), height: 560 };
		const p = pos === undefined ? fallback : pos;

		return react.createElement(react.Fragment, null,
		react.createElement('button', {
		ref: btn, type: 'button', className: wide ? 'dcp-side' : 'dcp-side dcp-side--rail',
		title: labelText + ' — ' + t('triggerHint'), 'aria-label': labelText,
		'aria-expanded': open ? 'true' : 'false', 'aria-controls': POOL_PANEL_ID,
		'aria-busy': st.busy ? 'true' : 'false', onClick: toggle,
		},
		react.createElement('span', { className: tone === 'warn' ? 'dcp-side__ico dcp-side__ico--warn' : 'dcp-side__ico' }, POOL_ICON),
		wide ? react.createElement('span', { className: 'dcp-side__label' }, t('nav')) : null,
		wide ? react.createElement('span', { className: hasError || isOff ? 'dcp-side__value dcp-side__value--off' : (doc === undefined ? 'dcp-side__value dcp-side__value--warn' : 'dcp-side__value') }, badge) : null,
		react.createElement('span', { className: 'dcp-side__dot dcp-side__dot--' + (tone === 'warn' ? 'warn' : (tone === 'off' ? 'off' : 'ok')) }),
		),
		open ? reactDom.createPortal(
		react.createElement('div', {
		ref: panel, id: POOL_PANEL_ID, className: 'dcp-pop dshc-glass', role: 'dialog', 'aria-modal': 'false',
		'aria-labelledby': 'dcp-title', 'aria-label': t('dialogLabel'), tabIndex: -1, onKeyDown: onPanelKey,
		style: { left: p.left + 'px', top: p.top + 'px', width: p.width + 'px', maxHeight: p.height + 'px' },
		},
		react.createElement(PoolCreditsPanel, { t, onClose: () => { closeReasonRef.current = 'button'; setOpen(false); } }),
		),
		document.body) : null,
		);
		}

		const name = 'dsh-camel-pool-credits-client';
		const inject = ['slots', 'locale'];
		const PoolBoundary = createContributionBoundary(react);
		function apply(ctx) {
		const namespace = 'dsh-camel-pool-credits';
		let bound;
		try { bound = ctx.locale.bind(namespace); } catch { bound = undefined; }
		const t = safeT(bound);
		try { ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'dsh-camel-pool: credits copy'); } catch {}
		try {
		ctx.slots.inject('sidebar.footer.action', () => {
		try {
		return ctx.slots.register({
		name: 'sidebar.footer.action', id: 'dsh-camel-pool-credits', order: 21,
		label: () => t('nav'), locale: namespace,
		}, function PoolCreditsSlot(props) {
		const slotT = typeof (props && props.t) === 'function' ? safeT(props.t) : t;
		return react.createElement(PoolBoundary, { label: slotT('nav'), retryLabel: slotT('retry') },
		react.createElement(PoolSidebarEntry, { wide: props === undefined ? undefined : props.wide, t: slotT }));
		});
		} catch (e) { return function () {}; }
		});
		} catch (error) {
		console.error('[dsh-camel-pool] 积分池额度面板注册失败（其余贡献与宿主不受影响）：', error);
		}
		try {
		ctx.inject(['slots', 'sessions', 'modelDirectories', 'remote', 'remote.session'], (scope) => {
		scope.slots.inject('conversation.input.right', () => {
		try {
		return scope.slots.register({
		name: 'conversation.input.right', id: AUTO_EFFORT_SLOT_ID, order: 9999,
		inject: (sessionId) => ({ sessionId }),
		}, function AutoEffortSlot(props) {
		return react.createElement(PoolBoundary, { label: 'AutoEffortWatcher', silent: true },
		react.createElement(AutoEffortWatcher, { scope, sessionId: props && props.sessionId }));
		});
		} catch (e) { return function () {}; }
		});
		});
		} catch (error) {
		console.error('[dsh-camel-pool] 自动最高档锚点注册失败（不影响其余功能）：', error);
		}
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
		})();
