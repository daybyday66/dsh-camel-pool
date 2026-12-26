		// Panel 持有订阅与跨页状态。视图函数仅拼接节点，不新建 DOM 层或挂载轮询。
		// TODO(dsh): 迁入余额卡、扣费分布和提醒区模板与样式；验收深浅色、380px 无横滚、跳转后焦点正确。
		function poolOverviewView({ t, pending, totalCard, addSec, attention, receipt, voucherSummary, expiryBar, routesSec }) {
			if (pending) return poolPendingRows(t);
			return react.createElement(react.Fragment, null, totalCard, addSec, attention, receipt, voucherSummary, expiryBar, routesSec);
		}
