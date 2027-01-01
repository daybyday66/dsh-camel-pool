/**
 * 驼峰池对外数据约定。仅供 JSDoc 引用，运行时无需导入。
 * 类型描述来自 ux-v72 工作树。JSON 中的可选字段缺失时应保留未知语义。
 */

/**
 * @typedef {object} CamelPreferences
 * @property {boolean} autoCheckin
 * @property {boolean} showDockButton 兼容旧设置
 * @property {string[]} hiddenChannels
 * @property {string[]} disabledChannels
 * @property {string[]} disabledModels providerId/modelId
 * @property {boolean} useMaximumContextWindow
 * @property {boolean} poolEnabled
 * @property {boolean} poolVoucherFirst
 * @property {boolean} poolMergeModels
 * @property {boolean} poolCostFirst
 * @property {boolean} poolShowRoutes
 * @property {boolean} poolAutoBoostEffort
 * @property {boolean} poolBurnExpiringFirst
 */

/**
 * @typedef {object} CamelChannel
 * @property {string} id
 * @property {"workbuddy"|"trae"|"qoder"|"codearts"|"doubao"|"dumate"|"xiaohuanxiong"|"lingxi"|"custom"} kind
 * @property {string} displayName
 * @property {"cn"|"global"} [region]
 * @property {boolean} [followDesktop]
 * @property {string} [baseUrl]
 * @property {string} [apiPath]
 * @property {"inherit"|"direct"|"custom"} [proxyMode] Missing means inherit.
 * @property {string} [proxyUrl] HTTP, HTTPS or SOCKS5 authority for custom mode.
 * @property {string[]} [models]
 * @property {boolean} [authless]
 * @property {string} [apiKeyHint]
 */

/**
 * @typedef {object} CamelCandidate
 * @property {string} id 渠道模型 ID
 * @property {string} [name]
 * @property {string[]} [input]
 * @property {boolean} [reasoning]
 * @property {number} [contextWindow]
 * @property {number} [maxTokens]
 * @property {Record<string, string|null>} [thinkingLevelMap]
 * @property {number|string} [rate]
 */

/**
 * @typedef {object} CamelPoolRoute
 * @property {string} key
 * @property {string} kind
 * @property {string} providerId
 * @property {string} channelId
 * @property {string} displayName
 * @property {number} [priority]
 * @property {boolean} [voucher]
 * @property {number} [maxInflight]
 * @property {number} [inflightTailMs]
 * @property {number} [maxOpens]
 * @property {number} [openWindowMs]
 * @property {Array<{maxOpens: number, windowMs: number}>} [openWindows]
 * @property {() => string} chatUrl
 * @property {() => (string|Promise<string>)} token
 * @property {() => CamelCandidate[]} models
 * @property {() => string[]} [hidden]
 * @property {(signal?: AbortSignal) => Promise<object>} [status]
 * @property {(signal?: AbortSignal) => Promise<object|undefined>} [credits]
 * @property {() => void} [invalidateCredits]
 * @property {typeof fetch} [fetch]
 */

/**
 * @typedef {object} CamelScrubStats
 * @property {number} identity
 * @property {number} vendor
 * @property {number} workspaceRoot
 * @property {number} developer
 */

/**
 * @typedef {object} CamelStatusModel
 * @property {string} id 池内模型 ID
 * @property {string} name
 * @property {string} baseName
 * @property {string} routeName
 * @property {boolean} unmerged
 * @property {number} [contextWindow]
 * @property {number} [maxTokens]
 * @property {boolean} reasoning
 * @property {string[]} input
 * @property {string[]} routes 所有候选
 * @property {string[]} [attemptOrder] ux-v72 预览，按尝试顺序排列，冷却中的路由可缺席
 * @property {Array<{key: string, leftMs: number}>} [accessDenied] 仅限本模型的权限拒绝，缺省表示无此限制
 * @property {Array<{key: string, leftMs: number}>} [contentPaused] 本模型因连续内容拒答暂停的路由，仍排在 attemptOrder 末尾
 * @property {string[]} channels
 * @property {string[]} channelLabels
 * @property {boolean} free
 * @property {string} [freeFrom]
 * @property {string} [freeUntil]
 * @property {string} [freeLabel]
 * @property {number} [rate]
 * @property {string[]} badges
 */

/**
 * poolRouteCredits(key) 返回的单路由缓存，时间为毫秒。未采样时返回 undefined。
 * 刷新失败时 remaining 可能为旧值，是否计入总额以状态接口的 includedInTotal 为准。
 * @typedef {object} CamelRouteCredit
 * @property {number} at
 * @property {number} [lastGoodAt]
 * @property {number} [remaining]
 * @property {number} [total]
 * @property {object[]} accounts
 * @property {boolean} [signedOut]
 * @property {boolean} [stale]
 * @property {boolean} [creditsUnknown]
 * @property {string} [error]
 * @property {boolean} [syntheticBalance]
 * @property {{walletId?: string|number, userId?: string|number, accountId?: string|number, account?: string}} [identity]
 * @property {number} [expiryMs]
 * @property {number} [expiryAmount] 最近一笔可确认的到期积分
 * @property {boolean} [expiryEstimated]
 * @property {string} [expirySource]
 * @property {string} [expiryPolicy]
 * @property {string[]} [expiryUrls]
 * @property {string} [expiryNote]
 * @property {number} [expiring]
 * @property {number} [expiringAtMs]
 * @property {object} [voucher]
 */

/**
 * @typedef {object} CamelStatusRoute
 * @property {string} key
 * @property {string} kind
 * @property {string} providerId
 * @property {string} channelId
 * @property {string} displayName
 * @property {number} priority
 * @property {number} [consumeRank] 全池消费排名
 * @property {"empty"|"offline"|"stale"|"unknown"|"error"} [fallbackReason]
 * @property {string} [balanceOwner] 共享余额的归属路由键
 * @property {boolean} [includedInTotal] ux-v72 返回，旧响应可缺失
 * @property {boolean} burnFirst
 * @property {boolean} expiringToday
 * @property {number} [windowWaitMs] 本地频控开窗已满时的预计剩余等待毫秒数
 * @property {number} [avgHeaderMs] 近期成功请求的响应头耗时 EWMA（毫秒）
 * @property {number} [modelCount]
 * @property {number} [rawModelCount]
 * @property {number} hiddenModelCount
 * @property {string[]} droppedModels
 * @property {boolean} voucher
 * @property {{walletId?: string|number, userId?: string|number, accountId?: string|number, account?: string}} [identity]
 * @property {boolean} syntheticBalance
 * @property {number} [remaining]
 * @property {number} [total]
 * @property {string} [expiry]
 * @property {number} [expiryAmount] 最近一笔可确认的到期积分
 * @property {boolean} expiryEstimated
 * @property {string} [expirySource]
 * @property {string} [expiryPolicy]
 * @property {string[]} [expiryUrls]
 * @property {string} [expiryNote]
 * @property {number} [expiring]
 * @property {string} [expiringAt]
 * @property {string} [error]
 * @property {boolean} creditsUnknown
 * @property {boolean} stale
 * @property {string} [lastGoodAt]
 * @property {object[]} [coupons]
 * @property {number} [maxBudget]
 * @property {number} [spend]
 * @property {string} [expiresSoonest]
 * @property {string} [updatedAt]
 */

/**
 * @typedef {object} CamelPoolSummary
 * @property {"credits-first"|"voucher-first"} order
 * @property {boolean} voucherFirst
 * @property {boolean} mergeModels
 * @property {boolean} costFirst
 * @property {string[]} burnFirst
 * @property {CamelStatusRoute[]} routes
 * @property {boolean} [supportsRouteRefresh] 单路刷新能力，旧宿主未提供
 * @property {number} [nextPriceChangeAt] 最近的活动边界、核价有效期或额度重置时间（Unix 毫秒）
 * @property {Record<string, string>} latches
 * @property {Array<{tier: string, routeKey: string, remaining?: number}>} balance
 * @property {Array<{key: string, kind: string, at: number, leftMs: number, reason?: "rate-limit"|"account-restricted"}>} broken
 */

/**
 * GET /plugins/dsh-pool/status 序列化后的成功响应。
 * @typedef {object} CamelPoolStatus
 * @property {"signed-in"|"signed-out"} status
 * @property {"dsh-pool"} provider
 * @property {string} nickname
 * @property {string} patch
 * @property {boolean} firstUse 启动时使用默认注册表，是否引导还需核对账号状态。
 * @property {boolean} active
 * @property {{total: number, accounts: Array<{route: string, remain?: number}>}} credits
 * @property {CamelStatusModel[]} models
 * @property {CamelPoolSummary} pool
 * @property {object} [codearts]
 * @property {{loggedIn: boolean, mode: string, accountCount: number, accounts: object[]}} [codeartsAuth]
 */

/**
 * @typedef {object} CamelTokens
 * @property {number} input
 * @property {number} output
 * @property {number} cacheRead
 * @property {number} cacheWrite
 * @property {number} total
 * @property {number} reasoning
 */

/**
 * @typedef {CamelTokens & {credits: number}} CamelUsageProbe
 * @typedef {{version: 1, channels: CamelChannel[]}} CamelChannelRegistry
 * @typedef {{requests: number, served: number, failed: number, credits: number, directCredits: number, tokens: CamelTokens}} CamelUsageTotals
 * @typedef {{remaining: number, at: string, direct: number, suspect?: boolean}} CamelCreditSnapshot
 */
