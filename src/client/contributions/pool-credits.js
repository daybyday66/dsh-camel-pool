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
		let reactDom;
		try { reactDom = require('react-dom'); } catch { /* 旧宿主允许面板就地渲染 */ }
		const portal = typeof reactDom?.createPortal === 'function' ? reactDom.createPortal : node => node;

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
		expiryZone: '上海时间',
		expiryManual: '登记',
		expiryActual: '上游',
		expiryToday: '今天',
		expiryTomorrow: '明天',
		expiryDays: '{n} 天后',
		expiryPast: '已到期',
		expiryUnknown: '到期时间未提供',
		expiryAmount: '{n} 积分',
		expiryJump: '查看 {name} 的路由详情',
		reloadRoute: '刷新此路由',
		viewPackages: '查看积分包',
		clearFilter: '清除筛选',
		expiryNone: '暂无到期数据',
		expiryMissing: '{count} 条未提供到期',
		expiryEstimated: '估算',
		expiryMore: '+{count} 项',
		routeStale: '离线 · {time}',
		routeStaleHint: '上游暂时连不上，显示的是上一次成功读取的余额',
		routeCreditsUnknown: '余额未知',
		routeNoReading: '暂无读数',
		noMeteredRoutes: '当前路由未提供余额，可在模型库查看可用模型',
		routeCreditsUnknownHint: '暂未读到实时余额，点击刷新重试',
		triggerHint: '查看积分池剩余额度、渠道路由与套餐明细',
		remaining: '积分池可用余额',
		loading: '读取中…',
		prefReadFailed: '设置暂时无法读取',
		prefSaving: '正在保存设置…',
		prefSaved: '设置已保存',
		keptSnapshot: '保留上次结果',
		badStatus: '返回的数据不完整，请重试',
		addInvalidId: '渠道 ID 须以小写字母开头，限 32 位小写字母、数字或短横线',
		addInvalidUrl: '请填写有效的 http 或 https 地址',
		addInvalidModels: '请填写至少一个有效模型名，多个名称用逗号或换行分隔',
		addPartial: '渠道 {id} 已创建，后续保存失败。请在渠道中心补全，勿重复创建',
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
		order: '全池参考顺序',
		orderCredits: '积分优先，按到期排序',
		orderHint: '在「模型」页展开模型，查看预计尝试顺序。',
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
		forecastTitle: '积分还能用多久',
		forecastBasis: '按截至昨天的 {n} 天日均估算（上海时间）。只计余额明确的钱包，不含未来补充或到期变动。',
		forecastBreakdown: '查看分渠道预测（{n} 个钱包）',
		forecastWait: '需至少 3 天记录',
		forecastIdle: '近期无消耗',
		forecastNone: '暂无可预测的积分余额',
		forecastDays: '约 {n} 天',
		forecastFar: '超过 365 天',
		forecastSoon: '不到 0.1 天',
		forecastDaily: '日均 {n} 分',
		forecastLeft: '剩余 {n} 分',
		forecastToday: '今日已用 {n} 分',
		forecastEnd: '预计 {date} 用完',
		forecastLow: '预计 3 天内用完',
		forecastEmpty: '余额已用完',
		forecastShared: '共享钱包',
		forecastExpiry: '最近一笔 {date} 到期',
		forecastRisk: '部分积分可能先到期',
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
		healthTitle: '渠道健康度 · 近 7 天',
		healthHint: '按尝试次数统计，含历史路由。✓ 全部成功　! 部分失败　× 全部失败　– 无样本',
		healthCount: '成功 {ok} / {total} 次',
		healthNone: '无样本',
		healthRoute: '渠道',
		healthRate: '成功率 · 成功次数 / 尝试次数',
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
		sameAccount: '共享余额',
		sameAccountHint: '这些路由共用同一份余额（{keys}）。',
		countedOnce: '共享余额 · 计入总额',
		excludedBalance: '未计入总额',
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
		breakerQuota: '额度或限流',
		breakerRate: '请求限流',
		breakerRestricted: '账号暂时受限',
		breakerPause: '本地暂停 {duration}',
		modelDenied: '无权访问此模型',
		deniedModels: '{count} 个模型无权限',
		burningNow: '同档优先',
		burnToday: '当日先烧 {value}',
		burnFirstBadge: '优先烧',
		orderBurnFirst: '手动优先',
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
		libLatch: '上次使用',
		libAttempt: '预计尝试顺序',
		libCooling: '冷却中',
		fallback_empty: '备选 · 余额耗尽',
		fallback_stale: '备选 · 读数已过期',
		fallback_unknown: '备选 · 余额未知',
		fallback_error: '备选 · 刷新失败',
		fallback_offline: '备选 · 未登录',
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
		expiryZone: 'UTC+8',
		expiryManual: 'Manual',
		expiryActual: 'Provider',
		expiryToday: 'Today',
		expiryTomorrow: 'Tomorrow',
		expiryDays: 'In {n} days',
		expiryPast: 'Expired',
		expiryUnknown: 'Expiry unavailable',
		expiryAmount: '{n} credits',
		expiryJump: 'View route details for {name}',
		reloadRoute: 'Refresh this route',
		viewPackages: 'View credit packs',
		clearFilter: 'Clear filter',
		expiryNone: 'No expiry data',
		expiryMissing: '{count} without expiry',
		expiryEstimated: 'est.',
		expiryMore: '+{count} more',
		routeStale: 'offline · {time}',
		routeStaleHint: 'upstream unreachable; showing the last good reading',
		routeCreditsUnknown: 'Balance unknown',
		routeNoReading: 'No reading',
		noMeteredRoutes: 'No balance reported. See available models in the library.',
		routeCreditsUnknownHint: 'Live balance not available yet; click Refresh to retry',
		triggerHint: 'Show pooled credits, routes and package details',
		remaining: 'Available Pool Credits',
		loading: 'Loading…',
		prefReadFailed: 'Settings unavailable',
		prefSaving: 'Saving settings…',
		prefSaved: 'Settings saved',
		keptSnapshot: 'Showing last results',
		badStatus: 'Incomplete response. Please retry.',
		addInvalidId: 'Start with a lowercase letter. Use up to 32 lowercase letters, digits or hyphens.',
		addInvalidUrl: 'Enter a valid http or https address.',
		addInvalidModels: 'Enter at least one model name. Separate names with commas or new lines.',
		addPartial: 'Channel {id} created. Finish setup in the channel center without creating it again.',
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
		order: 'Pool order',
		orderCredits: 'Credits first, by expiry',
		orderHint: 'Expand a model in the library to see its attempt order.',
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
		forecastTitle: 'How long will credits last?',
		forecastBasis: 'Based on {n} days through yesterday (Shanghai time). Includes known balances only and excludes future top-ups and expirations.',
		forecastBreakdown: 'By channel ({n} wallets)',
		forecastWait: 'At least 3 days of history needed',
		forecastIdle: 'No recent usage',
		forecastNone: 'No measured balance available',
		forecastDays: 'About {n} days',
		forecastFar: 'Over 365 days',
		forecastSoon: 'Under 0.1 days',
		forecastDaily: '{n} credits/day',
		forecastLeft: '{n} credits left',
		forecastToday: '{n} used today',
		forecastEnd: 'Estimated to run out on {date}',
		forecastLow: 'May run out within 3 days',
		forecastEmpty: 'No credits left',
		forecastShared: 'Shared wallet',
		forecastExpiry: 'Next expiry {date}',
		forecastRisk: 'Some credits may expire first',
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
		healthTitle: 'Route health · Last 7 days',
		healthHint: 'Daily attempts, including past routes. ✓ All succeeded   ! Some failed   × All failed   – No data',
		healthCount: '{ok} / {total} succeeded',
		healthNone: 'No data',
		healthRoute: 'Route',
		healthRate: 'Rate · Successes / Attempts',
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
		sameAccount: 'Shared balance',
		sameAccountHint: 'These routes share one balance ({keys}).',
		countedOnce: 'Shared balance · counted',
		excludedBalance: 'Excluded from total',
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
		breakerQuota: 'Quota or rate limit',
		breakerRate: 'Rate limited',
		breakerRestricted: 'Account temporarily restricted',
		breakerPause: 'Paused locally for {duration}',
		modelDenied: 'Model access denied',
		deniedModels: 'Model access denied ({count})',
		burningNow: 'Preferred in tier',
		burnToday: 'Today {value}',
		burnFirstBadge: 'Priority burn',
		orderBurnFirst: 'Manual priority',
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
		libLatch: 'Last used',
		libAttempt: 'Expected attempt order',
		libCooling: 'Cooling down',
		fallback_empty: 'Fallback · empty',
		fallback_stale: 'Fallback · stale balance',
		fallback_unknown: 'Fallback · unknown balance',
		fallback_error: 'Fallback · refresh failed',
		fallback_offline: 'Fallback · signed out',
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
			const s = typeof v === 'string' ? v.trim() : '';
			let ms;
			if (typeof v === 'number' || /^\d+(?:\.\d+)?$/.test(s)) {
				const n = Number(v);
				ms = n < 1e12 ? n * 1000 : n;
			} else {
				ms = Date.parse(/^\d{4}-\d\d-\d\d$/.test(s) ? s + 'T23:59:59.999+08:00' :
					/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(s) ? s.replace(' ', 'T') + '+08:00' : s);
			}
			return ms > 0 && ms < 253402271999999 ? ms : NaN;
		}
		function shortClock(v) {
			return creditClock(toEpochMs(v), true);
		}
		function expiryInfo(r, now, t) {
			const ms = toEpochMs(r?.expiry);
			if (!Number.isFinite(ms)) return null;
			const day = value => Math.floor((value + 28800000) / 86400000);
			const days = day(ms) - day(now);
			const relative = ms <= now ? t('expiryPast') : days === 0 ? t('expiryToday') :
				days === 1 ? t('expiryTomorrow') : t('expiryDays', { n: days });
			const source = r.expiryEstimated ? t('expiryEstimated') : r.expirySource === 'operator-registry'
				? t('expiryManual') : r.expirySource === 'upstream' ? t('expiryActual') : '';
			const amount = r.expiryAmount ?? (ms === toEpochMs(r.expiringAt) ? r.expiring : undefined);
			const amountText = Number.isFinite(amount) && amount > 0 ? t('expiryAmount', { n: fmt(amount) }) : '';
			const title = [creditClock(ms) + ' UTC+8', source, r.expiryNote, r.expiryPolicy].filter(Boolean).join('\n');
			return { ms, relative, source, amountText, title, urgent: ms > now && ms - now <= 86400000 };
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
		width: '15', height: '15', viewBox: '0 0 16 16', fill: 'none',
		stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
		},
		react.createElement('path', { d: 'M2 11.5h12M3 11.5V8m3.3 3.5V5.5m3.4 6V7m3.3 4.5V3.5' }),
		react.createElement('path', { d: 'M2.5 3.2c2-1.6 4-1.6 5.5 0 1.5-1.6 3.5-1.6 5.5 0' }),
		);

		/** 只认我们自己那份状态文档，脏数据一律不进 state。 */
		function isPoolDoc(v) {
		return v !== null && typeof v === 'object' && v.provider === 'dsh-pool' && v.credits != null && typeof v.credits === 'object' && !Array.isArray(v.credits);
		}

		// ---- 共享状态：侧栏与弹窗共用一份请求，避免双 fetch 与数字互相打架 ----
		let shared = { doc: undefined, at: 0, busy: false, error: '', prefs: undefined, prefsBusy: false, prefError: '', prefReadError: '', prefSaved: false };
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
		let statusRead = null;
		let prefsRead = null;
		let readers = 0;
		let prefWatchers = 0;
		let prefRevision = 0;
		// 冷却属于共享快照。切页或仅剩侧栏时，最近一次到期仍需从宿主取回新的尝试顺序。
		let breakerDeadline = 0;
		let breakerTimer = null;
		function cancelBreakerRefresh() {
			if (breakerTimer !== null) clearTimeout(breakerTimer);
			breakerTimer = null;
			breakerDeadline = 0;
			document.removeEventListener('visibilitychange', refreshDueBreakers);
		}
		function refreshDueBreakers() {
			if (!breakerDeadline || Date.now() < breakerDeadline) return;
			if (document.visibilityState === 'hidden') {
				document.addEventListener('visibilitychange', refreshDueBreakers);
				return;
			}
			cancelBreakerRefresh();
			void loadPool(false);
		}
		function scheduleBreakerRefresh() {
			cancelBreakerRefresh();
			if (!readers) return;
			let first = Infinity;
			const consider = items => {
				if (!Array.isArray(items)) return;
				for (const item of items) {
					const left = Number(item?.leftMs);
					if (left > 0 && left < first) first = left;
				}
			};
			consider(shared.doc?.pool?.broken);
			const routes = shared.doc?.pool?.routes;
			if (Array.isArray(routes)) {
				for (const r of routes) {
					if (!countedRoute(r) || r.syntheticBalance || !(routeRemaining(r) > 0)) continue;
					const left = toEpochMs(r.expiry) - shared.at;
					if (left > 0 && left < first && left < 2147480000) first = left;
				}
			}
			if (Array.isArray(shared.doc?.models)) {
				for (const model of shared.doc.models) consider(model?.accessDenied);
			}
			if (!Number.isFinite(first)) return;
			breakerDeadline = shared.at + first;
			// 概览倒计时可先通知，同一批到期只消费一次。没有挂载倒计时时由超时兜底。
			breakerTimer = setTimeout(refreshDueBreakers, Math.max(0, breakerDeadline - Date.now()) + 800);
		}
		// 侧栏、弹窗可同时挂载。只有最后一个读者离开才取消共享读取，写入仍等待服务端结果。
		function releaseReader() {
			if (--readers > 0) return;
			cancelBreakerRefresh();
			forcePending = false;
			statusRead?.abort();
			statusRead = null;
			inFlight = null;
			for (const id of storeTimers) clearTimeout(id);
			storeTimers.clear();
			if (!prefWatchers) {
				prefsRead?.abort();
				prefsRead = null;
			}
			patch({ busy: false, prefError: '', prefSaved: false });
		}
		function loadPool(force, routeKey) {
			if (inFlight !== null) {
				if (force === true && !routeKey) forcePending = true;
				return inFlight;
			}
			const ctrl = new AbortController();
			statusRead = ctrl;
			const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
			const url = POOL_STATUS_PATH + (force === true ? '?refresh=1' : '') +
				(routeKey ? '&route=' + encodeURIComponent(routeKey) : '');
			inFlight = Promise.resolve().then(async () => {
				if (statusRead !== ctrl) return;
				const r = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
				if (!r.ok) throw new Error('HTTP ' + r.status);
				const v = await r.json();
				if (!isPoolDoc(v)) throw new Error('unexpected payload');
				if (statusRead === ctrl) {
					const doc = routeKey && routeKey !== 'codearts' && shared.doc
						? { codearts: shared.doc.codearts, codeartsAuth: shared.doc.codeartsAuth, ...v } : v;
					patch({ doc, at: Date.now(), error: '' });
					scheduleBreakerRefresh();
				}
			}).catch((e) => {
				if (statusRead === ctrl) patch({ error: errMsg(e, null, REQUEST_TIMEOUT_MS) });
			}).finally(() => {
				clearTimeout(to);
				if (statusRead !== ctrl) return;
				statusRead = null;
				inFlight = null;
				if (forcePending) { forcePending = false; return loadPool(true); }
				patch({ busy: false });
			});
			patch({ busy: true, error: '' });
			return inFlight;
		}
		async function loadPrefs() {
			if (prefsRead || shared.prefsBusy) return;
			const ctrl = new AbortController();
			prefsRead = ctrl;
			const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
			try {
				const r = await fetch(POOL_SETTINGS_PATH, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
				if (!r.ok) throw new Error('HTTP ' + r.status);
				const v = await r.json();
				if (!v || typeof v.autoCheckin !== 'boolean') throw new Error('unexpected payload');
				if (prefsRead === ctrl) patch({ prefs: v, prefReadError: '' });
			} catch (e) {
				if (prefsRead === ctrl) patch({ prefReadError: errMsg(e, null, REQUEST_TIMEOUT_MS) });
			} finally {
				clearTimeout(to);
				if (prefsRead === ctrl) prefsRead = null;
			}
		}
		async function updatePrefField(body, reloadAfter) {
			if (shared.prefsBusy || !shared.prefs) return;
			prefsRead?.abort();
			prefsRead = null;
			const revision = ++prefRevision;
			patch({ prefsBusy: true, prefError: '', prefReadError: '', prefSaved: false });
			const ctrl = new AbortController();
			const to = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
			try {
				const r = await fetch(POOL_SETTINGS_PATH, {
					method: 'POST', credentials: 'same-origin',
					headers: { 'content-type': 'application/json', accept: 'application/json' },
					body: JSON.stringify(body), signal: ctrl.signal,
				});
				const v = await r.json().catch(() => undefined);
				if (!r.ok) throw new Error(String((v && (v.message || v.error)) || ('HTTP ' + r.status)));
				const next = (v && typeof v.autoCheckin === 'boolean') ? v : Object.assign({}, shared.prefs, body);
				patch({ prefs: next, prefError: '', prefSaved: readers > 0 });
				if (readers) storeLater(() => {
					if (revision === prefRevision && shared.prefSaved) patch({ prefSaved: false });
				}, 2200);
				if (reloadAfter && readers) storeLater(() => { void loadPool(false); }, 350);
			} catch (e) {
				if (readers) {
					patch({ prefError: errMsg(e, null, REQUEST_TIMEOUT_MS) });
					storeLater(() => { if (revision === prefRevision && shared.prefError) patch({ prefError: '' }); }, 4000);
				} else {
					patch({ prefs: undefined }); // 下次打开时重新读取实际值。
				}
			} finally {
				clearTimeout(to);
				patch({ prefsBusy: false });
			}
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
		if (readers) await loadPool(true);
		return body;
		})
		.finally(() => { clearTimeout(to); });
		}
		function clockIso(v) {
		if (v === undefined || v === null || v === '') return '';
		const ms = toEpochMs(v);
		return Number.isFinite(ms) ? creditClock(ms) + ' UTC+8' : '';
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
		async function doCheckin(ctrl) {
		const to = setTimeout(() => ctrl.abort(), 30000);
		const stop = () => clearTimeout(to);
		ctrl.signal.addEventListener('abort', stop, { once: true });
		try {
		const r = await fetch(POOL_CHECKIN_PATH, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, signal: ctrl.signal });
		const body = await r.json().catch(() => undefined);
		return { ok: r.ok, status: r.status, body };
		} finally {
		ctrl.signal.removeEventListener('abort', stop);
		stop();
		}
		}
		// 部分渠道失败时仍返回数字占位。过期但明确标记为上次有效的读数保留展示。
		function routeRemaining(r) {
			if (!r || r.signedOut || r.creditsUnknown || r.fallbackReason === 'unknown' || r.fallbackReason === 'offline' ||
				(!r.stale && (r.error || r.fallbackReason === 'error'))) return NaN;
			const raw = r.remaining;
			return raw == null || raw === '' ? NaN : Number(raw);
		}
		function countedRoute(r) {
			return r && r.includedInTotal !== false && !r.creditsUnknown && !r.error && !r.stale && !r.signedOut &&
				(!r.fallbackReason || r.fallbackReason === 'empty');
		}
		function poolHasReading(doc, routes) {
			const total = Number(doc?.credits?.total);
			return Number.isFinite(total) && (total !== 0 || doc?.credits?.accounts?.length > 0 ||
				routes.some(r => countedRoute(r) && Number.isFinite(routeRemaining(r))));
		}
		async function copySummary(t) {
		const s = shared.doc;
		if (s === undefined) return false;
		const routes = Array.isArray(s.pool && s.pool.routes) ? s.pool.routes : [];
		const unlimited = routes.some(r => r?.syntheticBalance && !r.fallbackReason) && s.credits.total === 0;
		const lines = [
		t('panelTitle'),
		t('remaining') + ': ' + (unlimited ? t('unlimitedQuota') : poolHasReading(s, routes) ? fmt(s.credits.total) : '—'),
		t('models', { count: Array.isArray(s.models) ? s.models.length : 0 }) + ' / ' + t('routes', { count: routes.length }),
		t('order') + ': ' + ((s.pool && s.pool.voucherFirst) === true ? t('orderVoucher') : t('orderCredits')),
		];
		for (const r of routes) {
		const amount = routeRemaining(r);
		const omitted = r && r.includedInTotal === false && Number.isFinite(amount);
		const value = r?.syntheticBalance && !r.fallbackReason ? t('unlimitedQuota') : fmt(amount);
		lines.push('  - ' + String((r && (r.displayName || r.key)) || '?') + '  ' + value + (omitted ? ' · ' + t('excludedBalance') : ''));
		const expiry = countedRoute(r) && amount > 0 && !r.syntheticBalance ? expiryInfo(r, Date.now(), t) : null;
		if (expiry && expiry.ms > Date.now()) lines.push('      ' + [t('expiry', { time: creditClock(expiry.ms) + ' UTC+8' }), expiry.source, expiry.amountText].filter(Boolean).join(' · '));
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
		return copyText(lines.join('\n'));
		}

		async function copyText(text) {
			try {
				if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
					await navigator.clipboard.writeText(text);
					return true;
				}
			} catch {
				return copyWithSelection(text);
			}
			return copyWithSelection(text);
		}

		function copyWithSelection(text) {
			if (typeof document === 'undefined' || !document.body) return false;
			let field;
			try {
				field = document.createElement('textarea');
				field.value = text;
				field.setAttribute('readonly', '');
				field.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0';
				document.body.appendChild(field);
				field.select();
				return document.execCommand('copy') === true;
			} catch {
				return false; // 两条复制路径均不可用，由调用方显示失败提示。
			} finally {
				if (field?.parentNode) field.parentNode.removeChild(field);
			}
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
		readers += 1;
		if (readers === 1 && shared.doc) scheduleBreakerRefresh();
		if (!live && shared.doc === undefined && !shared.busy) void loadPool(false);
		if (shared.prefs === undefined) void loadPrefs();
		ensureStyle();
		return releaseReader;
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
		return Object.assign({}, snap, { reload: () => {
			void loadPrefs();
			return loadPool(true);
		} });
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
		if (alive && value?.ok === true && value.windows?.day && typeof value.windows.day === 'object') { setDoc(value); setFailed(false); }
		else if (alive) { setFailed(true); }
		} catch { if (alive) setFailed(true); }
		finally { clearTimeout(to); if (activeCtrl === ctrl) activeCtrl = null; inFlight = false; if (alive) setBusy(false); }
		};
		let lastVisAt = 0;
		const safeLoad = () => { if (document.visibilityState !== 'hidden') void load(); };
		const onVis = () => {
		if (document.visibilityState !== 'visible') return;
		const now = Date.now();
		if (now - lastVisAt < 15000) return;
		lastVisAt = now;
		void load();
		};
		loadRef.current = load;
		void load();
		const timer = window.setInterval(safeLoad, POLL_MS);
		document.addEventListener('visibilitychange', onVis);
		return () => { alive = false; if (activeCtrl) activeCtrl.abort(); window.clearInterval(timer); document.removeEventListener('visibilitychange', onVis); loadRef.current = undefined; };
		}, [live]);
		const reload = react.useCallback(() => { const fn = loadRef.current; if (fn !== undefined) void fn(); }, []);
		return { doc, failed, busy, reload };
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

		// 同一时刻更新冷却栏和卡片，只让显示秒数的组件重绘。
		const countdownTicks = new Set();
		let countdownClock = null;
		function stopTick(tick) {
			countdownTicks.delete(tick);
			if (!countdownTicks.size && countdownClock !== null) {
				clearInterval(countdownClock);
				countdownClock = null;
			}
		}
		function BreakerCountdown(props) {
			const leftMs = Number(props.leftMs) || 0;
			const fetchedAt = Number(props.fetchedAt) || 0;
			const onZero = props.onZero;
			const remaining = (now, base) => Math.max(0, Math.ceil((leftMs - Math.max(0, now - base)) / 1000));
			const [sec, setSec] = react.useState(() => {
				const now = Date.now();
				return remaining(now, fetchedAt > 0 ? fetchedAt : now);
			});
			react.useEffect(() => {
				const now = Date.now();
				const base = fetchedAt > 0 ? fetchedAt : now;
				const initial = remaining(now, base);
				setSec(initial);
				if (initial <= 0) return undefined;
				const tick = current => {
					const next = remaining(current, base);
					setSec(next);
					if (next === 0) {
						stopTick(tick);
						if (typeof onZero === 'function') onZero();
					}
				};
				countdownTicks.add(tick);
				if (countdownClock === null) {
					countdownClock = setInterval(() => {
						if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
						const tNow = Date.now();
						for (const update of countdownTicks) update(tNow);
					}, 1000);
				}
				return () => stopTick(tick);
			}, [leftMs, fetchedAt, onZero]);
			const minutes = Math.ceil(sec / 60);
			const duration = sec >= 3600 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
				: sec > 60 ? Math.floor(sec / 60) + 'm ' + sec % 60 + 's' : sec + 's';
			if (props.format) return sec <= 60 ? props.format('breakerLeft', { sec }) : props.format('breakerPause', { duration });
			return react.createElement('span', { className: 'dcp-warn' }, String(props.kind || '') + ' ' + duration);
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
		const routeButtons = react.useRef(new Map());
		const [packageRoute, setPackageRoute] = react.useState('');
		const packageSearch = react.useRef(null);
		const [query, setQuery] = react.useState('');
		const [libQuery, setLibQuery] = react.useState('');
		const [libFilter, setLibFilter] = react.useState('all');
		const [libOpenId, setLibOpenId] = react.useState('');
		const [brkBusy, setBrkBusy] = react.useState('');
		const [caBusy, setCaBusy] = react.useState(false);
		const panelAlive = react.useRef(true);
		const claimLock = react.useRef(null);
		const caCtrlRef = react.useRef(null);
		const breakerLock = react.useRef(false);
		const listRevision = react.useRef(0);
		const panelTimersRef = react.useRef(new Set());
		const cancelLater = (id) => {
			clearTimeout(id);
			panelTimersRef.current.delete(id);
		};
		const later = (fn, ms) => {
			if (!panelAlive.current) return null;
			const id = setTimeout(() => { panelTimersRef.current.delete(id); fn(); }, ms);
			panelTimersRef.current.add(id);
			return id;
		};
		const clearLater = () => {
			for (const id of Array.from(panelTimersRef.current)) clearTimeout(id);
			panelTimersRef.current.clear();
			toastTimerRef.current = null;
			claimTimerRef.current = null;
			copiedTimerRef.current = null;
		};
		const toastTimerRef = react.useRef(null);
		const claimTimerRef = react.useRef(null);
		const copiedTimerRef = react.useRef(null);
		const loginRunIdRef = react.useRef(0);
		react.useEffect(() => () => clearLater(), []);
		const showToast = (next, ms = 4000) => {
			if (!panelAlive.current) return;
			if (toastTimerRef.current !== null) { cancelLater(toastTimerRef.current); toastTimerRef.current = null; }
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
		react.useEffect(() => {
			panelAlive.current = true;
			return () => {
				panelAlive.current = false;
				claimLock.current?.abort();
				caCtrlRef.current?.abort();
				caCtrlRef.current = null;
				loginRunIdRef.current += 1;
			};
		}, []);
		const addSay = (ok, text) => { if (panelAlive.current === true) setAddNote({ ok: ok === true, text: String(text) }); };
		const addReload = () => {
			const revision = ++listRevision.current;
			const current = () => panelAlive.current && revision === listRevision.current;
			setAddListBusy(true);
			return getJson(AUTH_PATH)
				.then((v) => { if (current() && v && Array.isArray(v.channels)) setAddList(v); })
				.catch((e) => { if (current()) addSay(false, errMsg(e, t, 15000)); })
				.finally(() => { if (current()) setAddListBusy(false); });
		};
		const addToggle = () => {
			const next = addOpen !== true;
			setAddOpen(next);
			setAddNote(undefined);
			if (!next) { setFieldError(''); loginRunIdRef.current += 1; listRevision.current += 1; setAddListBusy(false); setAddBusy(''); }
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
				if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
				if (sess && sess.skipWindowOpen !== true && typeof sess.url === 'string' && sess.url !== '') {
					let opened = null;
					try { opened = window.open(sess.url, '_blank', 'noopener'); } catch (e) {}
					if (!opened) addSay(false, '浏览器拦截了登录弹窗，请允许弹窗或手动打开：' + sess.url);
				}
				const deadline = Date.now() + LOGIN_GIVE_UP_MS;
				let pollFails = 0;
				const tick = () => {
					if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
					if (Date.now() > deadline) { setAddBusy(''); addSay(false, t('addTimeout')); return; }
					spec.poll(sess).then((r) => {
						if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
						pollFails = 0;
						if (r.done !== true) { later(tick, LOGIN_POLL_MS); return; }
						setAddBusy('');
						if (r.error !== undefined && r.error !== '') { addSay(false, t('addLoginFailed', { error: String(r.error) })); void addReload(); return; }
						addSay(true, t('addLoginDone', { name: String(r.account || channel.id) }));
						void st.reload();
						void addReload();
						[1500, 5000].forEach((ms) => later(() => { if (panelAlive.current === true) void st.reload(); }, ms));
					}, (err) => {
						if (panelAlive.current !== true || loginRunIdRef.current !== runId) return;
						pollFails += 1;
						const msg = String((err && err.message) || err || '');
						if (/\bHTTP (?:401|403|404)\b/.test(msg) || pollFails >= 8) {
							setAddBusy('');
							addSay(false, t('addLoginFailed', { error: errMsg(err, t, 15000) }));
							return;
						}
						later(tick, LOGIN_POLL_MS);
					});
				};
				later(tick, LOGIN_POLL_MS);
			}).catch((e) => { if (panelAlive.current === true && loginRunIdRef.current === runId) { setAddBusy(''); addSay(false, errMsg(e, t, 30000)); } });
		};
		const addCreateSlot = (kind) => {
			const raw = addDraft[kind] === undefined ? addNextId(kind) : addDraft[kind];
			const id = String(raw || '').trim();
			if (id === '') { addSay(false, t('addNeedId')); return; }
			setAddBusy('create:' + kind);
			postJson(AUTH_PATH, { op: 'create', kind, id, displayName: id })
				.then(() => { if (!panelAlive.current) return; setAddBusy(''); addSay(true, t('addRestartHint', { id })); void addReload(); })
				.catch((e) => { if (!panelAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		const addSavePat = (channel) => {
			const value = String(addPat[channel.id] === undefined ? '' : addPat[channel.id]).trim();
			if (value === '') { addSay(false, t('addNeedPat')); return; }
			setAddBusy('pat:' + String(channel.id));
			postJson(AUTH_PATH, { channel: String(channel.id), secret: value })
				.then(() => {
					if (!panelAlive.current) return;
					setAddBusy('');
					addSay(true, t('addPatSaved'));
					setAddPat((prev) => Object.assign({}, prev, { [channel.id]: '' }));
					void st.reload();
					void addReload();
				})
				.catch((e) => { if (!panelAlive.current) return; setAddBusy(''); addSay(false, errMsg(e, t, 30000)); });
		};
		const customLock = react.useRef(false);
		const [fieldError, setFieldError] = react.useState('');
		function customProblem(field, message) {
			setFieldError(field);
			addSay(false, t(message));
		}
		const addSubmitCustom = () => {
			if (customLock.current) return;
			const check = validateCustomRouteInput(addCustom);
			if (!check.ok) {
				const msgMap = { missing: 'addNeedCustom', 'invalid-id': 'addInvalidId', 'invalid-url': 'addInvalidUrl', 'invalid-models': 'addInvalidModels' };
				return customProblem(check.field, msgMap[check.code] || 'addNeedCustom');
			}
			const { id, baseUrl, models } = check;
			const key = String(addCustom.key || '').trim();
			setFieldError('');
			setAddNote(undefined);
			customLock.current = true;
			let created = false;
			setAddBusy('custom');
			postJson(AUTH_PATH, { op: 'create', kind: 'custom', id, displayName: id, baseUrl, apiPath: String(addCustom.apiPath || ''), models })
				.then(() => {
					created = true;
					return key === '' ? undefined : postJson(AUTH_PATH, { channel: id, secret: key });
				})
				.then(() => {
					if (!panelAlive.current) return;
					setAddBusy('');
					addSay(true, t('addCustomDone', { id }));
					setAddCustom({ id: '', baseUrl: '', apiPath: '/chat/completions', models: '', key: '' });
					void addReload();
				})
				.catch((e) => {
					if (!panelAlive.current) return;
					setAddBusy('');
					addSay(false, created ? t('addPartial', { id }) : errMsg(e, t, 30000));
					if (created) void addReload();
				})
				.finally(() => { customLock.current = false; });
		};

		const total = doc === undefined ? undefined : Number(doc.credits && doc.credits.total);
		const accounts = doc === undefined ? [] : (Array.isArray(doc.credits && doc.credits.accounts) ? doc.credits.accounts : []);
		const routes = doc === undefined ? [] : (Array.isArray(doc.pool && doc.pool.routes) ? doc.pool.routes.filter(r => typeof r?.key === 'string' && r.key) : []);
		// 旧版宿主没有 includedInTotal，沿用其原有展示口径。
		const countedRoutes = routes.filter(countedRoute);
		const models = doc === undefined ? 0 : (Array.isArray(doc.models) ? doc.models.length : 0);
		const voucherFirst = (doc && doc.pool && doc.pool.voucherFirst) === true;
		const isOff = doc !== undefined && doc.active === false;
		const isStale = doc !== undefined && st.at > 0 && (Date.now() - st.at) > STALE_MS;
		const hasError = st.error !== '';
		const hasSynthetic = routes.some((r) => r && r.syntheticBalance === true && !r.fallbackReason);
		const emptyCredits = doc !== undefined && !hasSynthetic && !poolHasReading(doc, routes);
		let maxRemaining = 0;
		for (const r of routes) {
			const n = routeRemaining(r);
			if (Number.isFinite(n) && n > maxRemaining) maxRemaining = n;
		}
		const q = String(query || '').trim().toLowerCase();
		const nowMs = Date.now();
		const accountRemain = a => Number(a?.remain ?? a?.remaining);
		const livePack = a => accountRemain(a) > 0 && !(toEpochMs(expiryRaw(a)) <= nowMs);
		const matchingAccounts = accounts.filter(a => (!packageRoute || a?.route === packageRoute) &&
			(!q || (String(a?.route || '') + ' ' + accountPkgName(a)).toLowerCase().includes(q)));
		const availablePacks = matchingAccounts.filter(livePack);
		const positiveCount = availablePacks.length;
		const filtered = hideZero ? availablePacks : matchingAccounts;
		const groupedAccounts = (() => {
		const byKey = new Map();
		const out = [];
		for (const a of filtered) {
		const ms = toEpochMs(expiryRaw(a));
		const key = JSON.stringify([a?.route, accountPkgName(a), ms]);
		let g = byKey.get(key);
		if (g === undefined) { g = { sample: a, count: 0, remain: 0, size: 0, hasSize: false, earliestMs: Number.isFinite(ms) ? ms : undefined }; byKey.set(key, g); out.push(g); }
		g.count += 1;
		const rem = accountRemain(a); if (Number.isFinite(rem)) g.remain += rem;
		const sz = Number(a && a.size); if (Number.isFinite(sz)) { g.size += sz; g.hasSize = true; }
		}
		return out.sort((a, b) => (a.earliestMs ?? Infinity) - (b.earliestMs ?? Infinity));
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
		const voucherRoutes = countedRoutes.filter((r) => r.voucher === true && (Array.isArray(r.coupons) || Number.isFinite(Number(r.maxBudget))));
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
		disabled: !prefsReady, 'aria-busy': st.prefsBusy ? 'true' : 'false', 'aria-pressed': on ? 'true' : 'false',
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

		const onCheckin = async () => {
		if (claimLock.current) return;
		claimLock.current = new AbortController();
		if (claimTimerRef.current !== null) { cancelLater(claimTimerRef.current); claimTimerRef.current = null; }
		setClaim('busy');
		try {
		const r = await doCheckin(claimLock.current);
		if (!panelAlive.current) return;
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
		if (!panelAlive.current) return;
		setClaim('failed');
		showToast({ ok: false, text: t('checkinFailed') + ': ' + errMsg(e, t, 30000) }, 6000);
		} finally {
		claimLock.current = null;
		}
		claimTimerRef.current = later(() => { claimTimerRef.current = null; setClaim('idle'); }, 5000);
		};
		const onCopyModelId = (mId) => {
			void copyText(mId).then((ok) => {
				if (!panelAlive.current) return;
				if (ok === true) showToast({ ok: true, text: t('modelIdCopied', { id: mId }) }, 2600);
				else showToast({ ok: false, text: t('copyFailed') }, 3000);
			});
		};
		const onCopy = () => {
		void copySummary(t).then((ok) => {
		if (!panelAlive.current) return;
		if (copiedTimerRef.current !== null) { cancelLater(copiedTimerRef.current); copiedTimerRef.current = null; }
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
			caCtrlRef.current?.abort();
			const ctrl = new AbortController();
			caCtrlRef.current = ctrl;
			const to = setTimeout(() => ctrl.abort(), 15000);
			fetch('/plugins/dsh-pool/codearts-oauth', {
			method: 'POST', credentials: 'same-origin',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: JSON.stringify({ action: 'start' }),
			signal: ctrl.signal,
			})
			.then((r) => r.json().catch(() => undefined).then((b) => ({ ok: r.ok, status: r.status, b })))
			.then(({ ok, status, b }) => {
			if (!panelAlive.current) return;
			if (!ok || (b && b.ok === false)) throw new Error(String((b && b.error) || ('HTTP ' + status)));
			if (b && b.url) {
				let opened = null;
				try { opened = window.open(b.url, '_blank', 'noopener'); } catch (e) {}
				if (!opened) showToast({ ok: false, text: '登录弹窗被拦截，请允许弹窗或手动打开：' + b.url }, 8000);
			}
			[1200, 4000, 10000].forEach((ms) => later(() => { void st.reload(); }, ms));
			})
			.catch((e) => { if (panelAlive.current) showToast({ ok: false, text: qt('caLoginFailed', { error: errMsg(e, qt, 15000) }) }, 5000); })
			.finally(() => { clearTimeout(to); if (caCtrlRef.current === ctrl) caCtrlRef.current = null; if (panelAlive.current) setCaBusy(false); });
		}
		async function caRetry() {
			setCaBusy(true);
			caCtrlRef.current?.abort();
			const ctrl = new AbortController();
			caCtrlRef.current = ctrl;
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
				if (panelAlive.current) await st.reload();
			} catch (e) {
				if (panelAlive.current) showToast({ ok: false, text: qt('caRetryFailed', { error: errMsg(e, qt, 15000) }) }, 5000);
			} finally {
				clearTimeout(to);
				if (caCtrlRef.current === ctrl) caCtrlRef.current = null;
				if (panelAlive.current) setCaBusy(false);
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
		const statusError = st.error === 'unexpected payload' ? t('badStatus') : st.error;
		const live = react.createElement('div', {
		className: hasError ? 'dcp-live dcp-live--err' : (showAlertLive ? 'dcp-live' : 'dcp-live dcp-live--sr'),
		role: 'status', 'aria-live': 'polite',
		},
		react.createElement('span', null, hasError ? (t('errorTitle') + ' · ' + statusError + (doc ? ' · ' + t('keptSnapshot') : '')) : (doc === undefined ? t('loading') : (isStale ? t('stale') : (st.busy ? t('refreshing') : t('updatedLive'))))),
		hasError ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void st.reload() }, t('retry')) : null,
		);
		const activeToast = st.prefError ? { ok: false, text: t('prefSaveFailed', { error: st.prefError }) } : toast;
		const toastBar = activeToast === null ? null : react.createElement('div', {
		className: activeToast.ok ? 'dcp-toast' : 'dcp-toast dcp-toast--err', role: 'status',
		},
		react.createElement('span', { className: 'dcp-toast__text', title: activeToast.title || activeToast.text }, activeToast.text),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', onClick: () => { showToast(null); if (st.prefError) patch({ prefError: '' }); }, 'aria-label': t('dismiss') }, '×'),
		);

		const expRoutes = countedRoutes.filter(r => !r.syntheticBalance && routeRemaining(r) > 0);
		const expSorted = expRoutes.map(r => ({ r, info: expiryInfo(r, nowMs, qt) }))
			.filter(x => x.info && x.info.ms > nowMs).sort((x, y) => x.info.ms - y.info.ms);
		const missing = expRoutes.length - expSorted.length;
		const expVisible = expOpen ? expSorted : expSorted.slice(0, EXPIRY_PREVIEW_COUNT);
		const expHiddenCount = expSorted.length - EXPIRY_PREVIEW_COUNT;
		const jumpToRoute = key => {
			setOpenRouteKey(key);
			later(() => {
				const button = routeButtons.current.get(key);
				button?.focus?.({ preventScroll: true });
				button?.parentElement?.scrollIntoView?.({ block: 'nearest' });
			}, 0);
		};
		const expChips = expVisible.map(({ r, info }) => {
			const name = String(r.displayName || r.key);
			const time = creditClock(info.ms, true, nowMs);
			return react.createElement('button', {
				type: 'button', key: r.key, title: info.title, onClick: () => jumpToRoute(r.key),
				className: 'dcp-expbar__chip' + (info.urgent ? ' dcp-expbar__chip--soon' : ''),
				'aria-label': [qt('expiryJump', { name }), info.amountText, info.relative, time, info.source].filter(Boolean).join(' · '),
			},
			react.createElement('span', { className: 'dcp-expbar__name' }, name),
			info.amountText ? react.createElement('span', { className: 'dcp-expbar__amount' }, info.amountText) : null,
			react.createElement('span', { className: 'dcp-expbar__time' },
				react.createElement('span', { className: 'dcp-expbar__relative' }, info.relative),
				react.createElement('time', { dateTime: new Date(info.ms).toISOString() }, time),
				info.source ? react.createElement('span', { className: 'dcp-expbar__source' }, info.source) : null),
			react.createElement('span', { 'aria-hidden': 'true' }, '›'));
		});
		const expiryBar = expRoutes.length === 0 ? null : react.createElement('section', { className: 'dcp-expbar', 'aria-label': qt('expiryTitle') },
			react.createElement('div', { className: 'dcp-expbar__head' },
				react.createElement('strong', null, qt('expiryTitle')),
				react.createElement('span', null, qt('expiryZone')),
				missing > 0 ? react.createElement('span', null, qt('expiryMissing', { count: missing })) : null,
				expHiddenCount > 0 ? react.createElement('button', {
					type: 'button', className: 'dcp-expbar__toggle', 'aria-expanded': expOpen, onClick: () => setExpOpen(v => !v),
				}, expOpen ? t('showLess') : qt('expiryMore', { count: expHiddenCount })) : null),
			expChips);

		const distColors = ['#34d399', '#60a5fa', '#fbbf24', '#a78bfa', '#22d3ee', '#f472b6', '#a3e635'];
		const distRoutes = countedRoutes.filter((r) => r.syntheticBalance !== true && Number.isFinite(Number(r.remaining)) && Number(r.remaining) > 0);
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
		react.createElement('div', { className: isOff ? 'dcp-total__value dcp-total__value--off' : 'dcp-total__value' }, doc === undefined ? (hasError ? t('unavailable') : t('loading')) : (emptyCredits ? t('unavailable') : (hasSynthetic && total === 0 ? t('unlimitedQuota') : fmt(total)))),
		react.createElement('div', { className: 'dcp-meta' },
		react.createElement('span', { className: 'dcp-meta__item' }, t('models', { count: models })),
		react.createElement('span', { className: 'dcp-meta__item' }, '· ' + t('routes', { count: routes.length })),
		react.createElement('span', { className: 'dcp-meta__item' }, '· ' + t('packages', { count: accounts.length })),
		),
		),
		distBar,
		(isOff || emptyCredits) ? react.createElement('div', { className: 'dcp-total__sub' },
			isOff ? t('disabledHint') : st.busy ? t('probing') : routes.length === 0 ? t('noRoutes')
				: models > 0 && routes.some(r => r?.consumeRank > 0) ? t('noMeteredRoutes') : t('routeCreditsUnknownHint'),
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

		const brokenByKey = new Map();
		for (const b of broken) { if (b && b.key) brokenByKey.set(String(b.key), b); }
		const breakerLabel = b => b?.reason === 'account-restricted' ? t('breakerRestricted')
			: b?.reason === 'rate-limit' ? t('breakerRate') : b?.kind === 'quota' ? t('breakerQuota') : b?.kind;
		const deniedModels = new Map();
		for (const model of Array.isArray(doc?.models) ? doc.models : []) {
			if (!Array.isArray(model?.accessDenied)) continue;
			for (const item of model.accessDenied) {
				if (!item?.key) continue;
				const names = deniedModels.get(item.key) || [];
				names.push(String(model.baseName || model.name || model.id));
				deniedModels.set(item.key, names);
			}
		}
		const brokenKeys = new Set(brokenByKey.keys());
		const routeNameByKey = new Map();
		const fallbackByKey = new Map();
		for (const r of routes) {
			if (!r || !r.key) continue;
			routeNameByKey.set(String(r.key), String(r.displayName || r.key));
			if (r.fallbackReason) fallbackByKey.set(String(r.key), r.fallbackReason);
		}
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
		react.createElement(BreakerCountdown, { leftMs: b && b.leftMs, fetchedAt: st.at, kind: breakerLabel(b), onZero: refreshDueBreakers }),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker(k) }, t('breakerClearOne')),
		);
		})),
		);
		// 有可选模型且未报告异常的路由可能不提供余额。缺少读数不代表余额为零。
		const listedWithoutBalance = r => Number(r?.modelCount) > 0 && !r.fallbackReason && !r.signedOut && !r.creditsUnknown && !r.error;
		const filteredRoutes = routes.filter((r) => {
			const rem = routeRemaining(r);
			return (Number.isFinite(rem) ? rem > 0 : Number(r?.modelCount) > 0) ||
				Boolean(r && (r.balanceOwner || r.error || r.creditsUnknown || r.stale || r.syntheticBalance)) ||
				brokenKeys.has(String(r?.key)) || deniedModels.has(r?.key);
		});
		const visibleRoutes = showAllRoutes ? routes : filteredRoutes;
		const hiddenRouteCount = routes.length - filteredRoutes.length;
		const sameAccountKeys = (() => {
			const seen = new Map();
			for (const r of routes) {
				if (!r) continue;
				let group = r.balanceOwner;
				// 新宿主由汇总结果指定归属。仅兼容旧宿主的同号提示，不按读数猜测。
				if (!group && r.includedInTotal === undefined && typeof r.kind === 'string' && r.kind.trim()) {
					const raw = r.identity?.userId;
					const id = typeof raw === 'string' ? raw.trim() : Number.isSafeInteger(raw) ? String(raw) : '';
					if (id) group = JSON.stringify([r.kind.trim(), id]);
				}
				if (!group) continue;
				if (!seen.has(group)) seen.set(group, []);
				seen.get(group).push(String(r.key));
			}
			const dup = Object.create(null);
			for (const keys of seen.values()) if (keys.length > 1) for (const k of keys) dup[k] = keys;
			return dup;
		})();
		const routeRows = visibleRoutes.map((r) => {
		const rKey = String((r && r.key) || '');
		const remain = routeRemaining(r);
		const hasNum = Number.isFinite(remain);
		const err = r && r.error;
		const brk = brokenByKey.get(rKey);
		const blocked = deniedModels.get(rKey);
		const isBurning = burningKeys.has(rKey) && Number(r.consumeRank) > 0;
		const isBurnFirst = r && r.burnFirst === true;
		const bucketAt = toEpochMs(r.expiringAt);
		const hasToday = r.expiringToday !== false && Number(r.expiring) > 0 && bucketAt > nowMs &&
			bucketAt <= (Math.floor((nowMs + 28800000) / 86400000) + 1) * 86400000 - 28800000;
		const rank = Number.isFinite(Number(r && r.consumeRank)) ? Number(r.consumeRank) : 0;
		const isRouteOpen = openRouteKey === rKey && rKey !== '';
		const unknownCredits = r?.creditsUnknown === true || r?.fallbackReason === 'unknown';
		const offline = r?.signedOut === true || r?.fallbackReason === 'offline';
		const low = hasNum && remain > 0 && remain < LOW_CREDIT;
		const totalN = Number(r && r.total);
		const width = hasNum && Number.isFinite(totalN) && totalN > 0 ? Math.max(0, Math.min(100, (remain / totalN) * 100)) : pct(hasNum ? remain : 0, maxRemaining);
		const barClass = err || brk ? 'dcp-row__barfill dcp-row__barfill--err' : (low ? 'dcp-row__barfill dcp-row__barfill--low' : 'dcp-row__barfill');
		const dotClass = err || brk ? 'dcp-row__dot dcp-row__dot--err' : (low || offline || unknownCredits || (r && r.stale === true) ? 'dcp-row__dot dcp-row__dot--warn' : (isBurning ? 'dcp-row__dot dcp-pulse' : 'dcp-row__dot'));
		const expiry = expiryInfo(r, nowMs, qt);
		const policyText = r.expiryPolicy ? String(r.expiryPolicy) : '';
		const noteText = r.expiryNote ? String(r.expiryNote) : '';
		const packKey = r.balanceOwner || rKey;
		const hasPacks = accounts.some(a => a?.route === packKey);
		const showExpiry = !r.syntheticBalance && hasNum && remain > 0;
		const expLabel = expiry ? [expiry.source, expiry.ms > nowMs ? t('expiry', { time: creditClock(expiry.ms, true) }) : t('expiryPast'),
			expiry.ms > nowMs ? expiry.amountText : ''].filter(Boolean).join(' · ') : t('expiryUnknown');
		const remainStr = hasNum ? fmt(remain) + (Number.isFinite(totalN) && totalN > 0 ? ' / ' + fmt(totalN) : '') : (r?.syntheticBalance && !r.fallbackReason ? t('unlimitedQuota') : (listedWithoutBalance(r) ? t('routeNoReading') : '—'));
		const tags = [
			isBurnFirst ? react.createElement('span', { key: 'bf', className: 'dcp-tag dcp-tag--burn' }, t('burnFirstBadge')) : null,
			r && r.voucher === true ? react.createElement('span', { key: 'v', className: 'dcp-tag dcp-tag--voucher' }, t('voucher')) : null,
			r?.syntheticBalance && !r.fallbackReason ? react.createElement('span', { key: 'syn', className: 'dcp-tag dcp-tag--ok' }, t('unlimitedQuota')) : null,
			hasToday ? react.createElement('span', { key: 'td', className: 'dcp-tag dcp-tag--warn', title: creditClock(bucketAt) + ' UTC+8' }, t('burnToday', { value: fmt(r.expiring) })) : null,
			isBurning ? react.createElement('span', { key: 'bn', className: 'dcp-tag dcp-tag--burn' }, t('burningNow')) : null,
			brk ? react.createElement('span', { key: 'bk', className: 'dcp-tag dcp-tag--err', title: String(brk.kind || '') }, brk.kind === 'quota' ? breakerLabel(brk) + ' · ' : '', react.createElement(BreakerCountdown, { leftMs: brk.leftMs, fetchedAt: st.at, kind: breakerLabel(brk), format: t })) : null,
			blocked ? react.createElement('span', { key: 'denied', className: 'dcp-tag dcp-tag--warn', title: blocked.join(' / ') }, t('deniedModels', { count: blocked.length })) : null,
			offline ? react.createElement('span', { key: 'off', className: 'dcp-tag dcp-tag--warn' }, t('fallback_offline')) : null,
			err ? react.createElement('span', { key: 'er', className: 'dcp-tag dcp-tag--err', title: String(err) }, t('routeError')) : (unknownCredits ? react.createElement('span', { key: 'uk', className: 'dcp-tag dcp-tag--warn', title: t('routeCreditsUnknownHint') }, t('routeCreditsUnknown')) : (low ? react.createElement('span', { key: 'lw', className: 'dcp-tag dcp-tag--warn' }, t('lowCredit')) : null)),
			sameAccountKeys[rKey] !== undefined
				? react.createElement('span', { key: 'sa', className: 'dcp-tag dcp-tag--warn', title: t('sameAccountHint', { keys: sameAccountKeys[rKey].join(' / ') }) }, t(r.includedInTotal ? 'countedOnce' : 'sameAccount'))
				: null,
			hasNum && r.includedInTotal === false ? react.createElement('span', { key: 'omit', className: 'dcp-tag dcp-tag--warn' }, t('excludedBalance')) : null,
			r && r.identity && r.identity.deviceCollision === true
				? react.createElement('span', { key: 'dc', className: 'dcp-tag dcp-tag--err', title: t('deviceCollisionHint', { id: String((r && r.identity && r.identity.deviceId) || '') }) }, t('deviceCollision'))
				: null,
			r && r.stale === true ? react.createElement('span', { key: 'st', className: 'dcp-tag dcp-tag--warn', title: String((r && r.error) || '') || t('routeStaleHint') }, t('routeStale', { time: shortClock(r.lastGoodAt) || '—' })) : null,
		].filter(Boolean);
		const cardClass = 'dcp-route-card' + (err || brk ? ' dcp-route-card--err' : ((isBurning || rank === 1) ? ' dcp-route-card--burn' : ''));
		return react.createElement('div', { className: cardClass, key: rKey },
		react.createElement('button', {
		type: 'button', className: 'dcp-route-card__top',
		ref: node => { if (node) routeButtons.current.set(rKey, node); else routeButtons.current.delete(rKey); },
		'aria-expanded': isRouteOpen ? 'true' : 'false',
		onClick: () => setOpenRouteKey((cur) => (cur === rKey ? '' : rKey)),
		},
		rank > 0 ? react.createElement('span', { className: rank === 1 ? 'dcp-rank dcp-rank--first' : 'dcp-rank' }, '#' + rank) : null,
		react.createElement('span', { className: dotClass, 'aria-hidden': 'true' }),
		react.createElement('span', { className: 'dcp-row__name', title: String((r && (r.displayName || r.key)) || '?') }, String((r && (r.displayName || r.key)) || '?')),
		react.createElement('span', { className: 'dcp-row__num' }, t('remainingShort', { value: remainStr })),
		),
		hasNum ? react.createElement('div', { className: 'dcp-row__bar' }, react.createElement('div', { className: barClass, style: { width: width + '%' } })) : null,
		tags.length > 0 ? react.createElement('div', { className: 'dcp-route-card__tags' }, ...tags) : null,
		(showExpiry || brk || err) ? react.createElement('div', { className: 'dcp-row__sub' },
		showExpiry ? react.createElement('span', { className: 'dcp-expiry', title: expiry?.title }, expLabel) : null,
		err ? react.createElement('span', { className: 'dcp-err', title: String(err) }, String(err)) : null,
		brk ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--xs', disabled: brkBusy !== '', onClick: () => void onResetBreaker(rKey) }, t('breakerClearOne')) : null,
		) : null,
		isRouteOpen ? react.createElement('div', { className: 'dcp-route-card__detail' },
			(doc?.pool?.supportsRouteRefresh || hasPacks) ? react.createElement('div', { className: 'dcp-route-card__actions' },
				doc?.pool?.supportsRouteRefresh === true ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', disabled: st.busy,
					onClick: () => void loadPool(true, rKey) }, st.busy ? t('refreshing') : t('reloadRoute')) : null,
				hasPacks ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => {
					setPackageRoute(packKey);
					setQuery('');
					setExpanded(false);
					setHideZero(accounts.some(a => a?.route === packKey && livePack(a)));
					setView('detail');
					later(() => {
						packageSearch.current?.focus?.({ preventScroll: true });
						packageSearch.current?.closest?.('.dcp-sec')?.scrollIntoView?.({ block: 'start' });
					}, 0);
				} }, t('viewPackages')) : null) : null,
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
		const addField = (key, placeholder, extraProps) => react.createElement(key === 'models' ? 'textarea' : 'input', Object.assign({
			className: key === 'models' ? 'dcp-input dcp-model-list' : 'dcp-input', placeholder,
			'aria-label': placeholder, 'aria-invalid': fieldError === key ? 'true' : undefined,
			disabled: addBusy === 'custom',
			value: addCustom[key] === undefined ? '' : addCustom[key],
			onChange: (e) => {
				const value = e.target.value;
				if (fieldError === key) { setFieldError(''); setAddNote(undefined); }
				setAddCustom(prev => Object.assign({}, prev, { [key]: value }));
			},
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
					onClick: () => { setAddTab(pk); setFieldError(''); setAddNote(undefined); },
				}, pl)),
			),
			addListBusy === true && addList === undefined ? react.createElement('div', { className: 'dcp-add__hint' }, t('addLoading')) : addBodyByTab(),
			addNote === undefined ? null : react.createElement('div', { role: addNote.ok ? 'status' : 'alert', className: 'dcp-add__msg' + (addNote.ok === true ? ' dcp-add__msg--ok' : ' dcp-add__msg--err') }, addNote.text),
		);

		const hasBurnFirst = Array.isArray(doc && doc.pool && doc.pool.burnFirst) && doc.pool.burnFirst.length > 0;
		const routesSec = react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('routesTitle')),
		react.createElement('span', { className: 'dcp-tag dcp-tag--ok', title: t('orderHint') }, t('order') + ' · ' + (hasBurnFirst ? t('orderBurnFirst') : (voucherFirst ? t('orderVoucher') : t('orderCredits')))),
		hiddenRouteCount > 0 ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => setShowAllRoutes((v) => !v) }, showAllRoutes ? t('showLess') : t('showAll', { count: routes.length })) : null,
		),
		addSec,
		doc ? routesSecEmpty(routes.length, t) : null,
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
		? react.createElement('div', { className: 'dcp-empty' }, doc === undefined ? (hasError ? t('unavailable') : t('loading')) : t('noRoutes'))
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
		const attempts = isOpen && Array.isArray(m.attemptOrder) ? m.attemptOrder : null;
		const shownRoutes = attempts ? attempts.concat(cRoutes.filter((k) => !attempts.includes(k))) : cRoutes;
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
		react.createElement('span', null, t(attempts ? 'libAttempt' : 'libRoutesDetail') + ':'),
		...(shownRoutes.length > 0 ? shownRoutes : labels).map((rk, rkIdx) => {
		const rkStr = String(rk);
		const isLatch = activeLatch !== '' && rkStr === activeLatch;
		const breaker = brokenByKey.get(rkStr);
		const denied = Array.isArray(m.accessDenied) && m.accessDenied.find(item => item?.key === rkStr);
		const cooling = !!denied || (attempts ? rkIdx >= attempts.length : !!breaker);
		const prefix = attempts && !cooling ? '#' + (rkIdx + 1) + ' ' : '';
		const reason = fallbackByKey.get(rkStr);
		const state = denied ? t('modelDenied') : cooling ? (breaker?.reason ? breakerLabel(breaker) : t('libCooling'))
			: (reason ? t('fallback_' + reason) : '');
		const pause = denied || breaker;
		return react.createElement('span', {
		key: rkStr + ':' + rkIdx,
		className: isLatch && !cooling && !reason ? 'dcp-lib__chip dcp-lib__chip--latch' : 'dcp-lib__chip',
		}, prefix + (routeNameByKey.get(rkStr) || rkStr), state ? ' · ' + state : '',
		cooling && pause?.leftMs > 0 ? react.createElement(BreakerCountdown, { leftMs: pause.leftMs, fetchedAt: st.at }) : null,
		isLatch ? ' · ' + t('libLatch') : '');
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
		st.prefReadError ? react.createElement('div', { className: 'dcp-pref-feedback dcp-pref-feedback--err', role: 'alert' },
			react.createElement('span', { title: st.prefReadError }, t('prefReadFailed')),
			react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: () => void loadPrefs() }, t('retry')))
		: (st.prefsBusy || st.prefSaved || !st.prefs) ? react.createElement('div', { className: 'dcp-pref-feedback', role: 'status' },
			st.prefsBusy ? t('prefSaving') : (st.prefSaved ? t('prefSaved') : t('loading'))) : null,
		react.createElement('div', { className: 'dcp-lib__opts' },
		auxPool, auxAutoCheckin, auxBurn, auxVoucher, auxCost, auxMerge, auxShowRoutes, auxBoost,
		),
		);

		const accountsSec = accounts.length === 0 ? null : react.createElement('div', { className: 'dcp-sec' },
		react.createElement('div', { className: 'dcp-sec__head' },
		react.createElement('span', { className: 'dcp-sec__title' }, t('accountsTitle') + ' · ' + t('packages', { count: groupedAccounts.length }) + ' · ' + t('expiryZone')),
		matchingAccounts.length > positiveCount ? react.createElement('button', {
		type: 'button', className: hideZero ? 'dcp-btn dcp-btn--primary dcp-btn--sm' : 'dcp-btn dcp-btn--sm',
		onClick: () => setHideZero((v) => !v),
		}, hideZero ? t('showZero', { count: matchingAccounts.length }) : t('hideZero', { count: positiveCount })) : null,
		),
		react.createElement('div', { className: 'dcp-filterbar' },
		react.createElement('input', { className: 'dcp-input', type: 'search', ref: packageSearch, value: query, placeholder: t('searchPlaceholder'),
		onChange: (e) => setQuery(e && e.target ? e.target.value : ''), 'aria-label': t('searchPlaceholder') }),
		),
		packageRoute ? react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm',
			onClick: () => setPackageRoute(''), 'aria-label': t('clearFilter') }, packageRoute + ' ×') : null,
		groupedAccounts.length === 0 ? react.createElement('div', { className: 'dcp-empty' }, t('noMatch')) : null,
		shown.map((g, i) => {
		const a = g.sample;
		const info = cleanAccountLabel(a, i);
		const isZero = (Number.isFinite(g.remain) && g.remain <= 0) || g.earliestMs <= nowMs;
		const expS = g.earliestMs === undefined ? t('expiryUnknown') : (g.earliestMs <= nowMs ? t('expiryPast') + ' · ' : '') + shortClock(g.earliestMs);
		return react.createElement('div', { className: isZero ? 'dcp-row dcp-row--zero' : 'dcp-row', key: String((a && a.route) || '') + ':' + accountPkgName(a) + ':' + i, title: info.full + (g.count > 1 ? ' · ×' + g.count : '') },
		info.badge ? react.createElement('span', { className: 'dcp-tag' }, info.badge) : null,
		react.createElement('span', { className: 'dcp-row__name' }, info.name),
		g.count > 1 ? react.createElement('span', { className: 'dcp-tag' }, '×' + g.count) : null,
		react.createElement('span', { className: 'dcp-row__num' }, fmt(g.remain) + (g.hasSize ? ' / ' + fmt(g.size) : '')),
		expS ? react.createElement('span', { className: 'dcp-expiry', title: g.earliestMs === undefined ? '' : creditClock(g.earliestMs) + ' UTC+8' }, expS) : null,
		);
		}),
		expanded || q !== '' || groupedAccounts.length <= COLLAPSED_COUNT ? null : react.createElement('button', { type: 'button', className: 'dcp-more', onClick: () => setExpanded(true) }, t('showAll', { count: groupedAccounts.length })),
		expanded ? react.createElement('button', { type: 'button', className: 'dcp-more', onClick: () => setExpanded(false) }, t('showLess')) : null,
		);
		const note = react.createElement('div', { className: 'dcp-note' },
		react.createElement('span', { className: 'dcp-note__text' }, doc === undefined ? '' : t('patch', { patch: String(doc.patch || '-') }) + ' · ' + t('fetchedAt', { time: clock(st.at) })),
		react.createElement('button', { type: 'button', className: 'dcp-btn dcp-btn--sm', onClick: onCopy, disabled: doc === undefined }, copied ? t('copied') : t('copy')),
		);

		const overview = doc === undefined && !hasError ? poolPendingRows(t)
			: react.createElement(react.Fragment, null, totalCard, breakerBar, expiryBar, routesSec);
		const detail = react.createElement(react.Fragment, null, prefsAndCheckinSec, accountsSec, note);
		const body = inUsage
		? react.createElement(PoolUsageSection, { t, fmt, pct, doc: usagePane.doc, failed: usagePane.failed, busy: usagePane.busy,
			reload: usagePane.reload, currentCredits: total, routes: st.error ? undefined : routes,
			measuredBalance: r => countedRoute(r) && !r.syntheticBalance ? routeRemaining(r) : NaN })
		: (view === 'models' ? librarySec : (view === 'detail' ? detail : overview));
		const onPanelKeyDown = (e) => {
			if (!e || e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
			if (e.key === 'Escape' && addOpen && view === 'overview') {
				e.preventDefault();
				e.stopPropagation();
				addToggle();
				return;
			}
			if (e.key !== 'r' && e.key !== 'R') return;
			const tag = e.target && e.target.tagName ? String(e.target.tagName).toUpperCase() : '';
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
			e.preventDefault();
			if (inUsage) usagePane.reload();
			void st.reload();
		};
		return react.createElement('div', { className: 'dcp-pop-inner', onKeyDown: onPanelKeyDown, style: { display: 'flex', flexDirection: 'column', minHeight: 0, height: '100%' } },
		head, tabs, codeartsBar, toastBar, inUsage ? null : live,
		react.createElement('div', { key: view, className: 'dcp-body', id: 'dcp-tabpanel', role: 'tabpanel', 'aria-busy': (inUsage ? usagePane.busy : st.busy) ? 'true' : 'false', 'aria-labelledby': 'dcp-tab-' + view }, body),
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
		    prefWatchers += 1;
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
		      if (--prefWatchers === 0 && !readers) { prefsRead?.abort(); prefsRead = null; }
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
		const sideSynthetic = sideRoutes.some((r) => r && r.syntheticBalance === true && !r.fallbackReason);
		const noReading = doc !== undefined && !sideSynthetic && !poolHasReading(doc, sideRoutes);
		const sideAmount = noReading ? '—' : (sideSynthetic && total === 0 ? t('unlimitedQuota') : fmt(total));
		const isOff = doc !== undefined && doc.active === false;
		const hasError = st.error !== '' && doc === undefined;
		const tone = hasError || isOff || noReading || sideBroken.length > 0 ? 'warn' : (doc === undefined ? 'off' : 'ok');
		const badge = hasError ? '!' : (isOff ? t('inactive') : (doc === undefined ? '…' : sideAmount));
		const labelText = t('nav') + (doc === undefined ? '' : ' · ' + t('remaining') + ' ' + (isOff ? t('inactive') : sideAmount)) + (sideBroken.length > 0 ? ' (' + t('broken', { count: sideBroken.length }) + ')' : '');

		const place = react.useCallback(() => {
		const node = btn.current;
		if (node === null || typeof node.getBoundingClientRect !== 'function') return;
		const rect = node.getBoundingClientRect();
		const vw = window.innerWidth, vh = window.innerHeight;
		const w = Math.min(476, Math.max(1, vw - 16));
		const h = Math.min(680, Math.max(1, vh - 16), Math.max(360, vh * 0.78));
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
			if (e.key === 'Escape' && !e.defaultPrevented) { closeReasonRef.current = 'escape'; setOpen(false); }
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
		const items = Array.from(root.querySelectorAll('button:not([disabled]):not([tabindex="-1"]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])'));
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
		open ? portal(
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
		ctx.inject?.(['slots', 'sessions', 'modelDirectories', 'remote', 'remote.session'], (scope) => {
		if (typeof scope?.slots?.inject !== 'function') return;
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
