		/**
		 * 断网和超时的报错来自 Node、浏览器和各渠道，原文多是英文。
		 * 这里只认「没有收到响应」的写法：返回 "timeout" / "offline"。
		 * 已经拿到 HTTP 状态码、登录失效或认不出的返回 ""，由调用处照原文显示。
		 */
		function netIssue(error) {
			const text = String(error?.message ?? error ?? "");
			if (/(?:http|status)[\s(:=]*[1-5]\d\d\b|unauthori[sz]ed|expired|invalid_(?:grant|token)/i.test(text)) return "";
			if (/(?<![a-z])timed?[\s-]?out\b|ETIMEDOUT/i.test(text)) return "timeout";
			if (/fetch failed|failed to fetch|networkerror|socket hang up|other side closed|getaddrinfo|\baborted\b|\bE(?:CONN(?:RESET|REFUSED|ABORTED)|NOTFOUND|AI_AGAIN|NETUNREACH|NETDOWN|HOSTUNREACH|PIPE)\b/i.test(text)) return "offline";
			return "";
		}
		/** 设置页各处的报错文字：断网和超时说人话，其余照原文。 */
		function plainError(error, fallback) {
			const issue = netIssue(error);
			if (issue === "") return String(error?.message ?? error ?? fallback ?? "");
			const english = /^(?!zh)/i.test(globalThis.navigator?.language ?? "zh");
			return issue === "timeout" ? (english ? "request timed out" : "请求超时") : (english ? "connection failed" : "连接失败");
		}
