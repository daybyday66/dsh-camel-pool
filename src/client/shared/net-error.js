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
		/**
		 * 将 HTML 错误页（如网关 OpenResty 401/502 页面）浓缩为纯文本摘要；
		 * 普通非 HTML 错误原样返回。
		 */
		function cleanErrorText(error) {
			const text = String(error?.message ?? error ?? "");
			if (text === "" || !/<(?:!doctype|html|head|body|title|h1)\b/i.test(text)) return text;
			const htmlStart = text.search(/<(?:!doctype|html|head|body|title|h1)\b/i);
			const prefix = htmlStart > 0 ? text.slice(0, htmlStart).trimEnd() : "";
			const htmlPart = htmlStart > 0 ? text.slice(htmlStart) : text;
			const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlPart);
			const h1Match = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(htmlPart);
			const picked = (titleMatch?.[1] ?? h1Match?.[1] ?? htmlPart.replace(/<[^>]+>/g, " "))
				.replace(/<[^>]+>/g, " ")
				.replace(/\s+/g, " ")
				.trim();
			return prefix ? (picked ? prefix + " " + picked : prefix) : picked;
		}
		/** 识别登录/鉴权失效错误，返回 "expired" 或 ""。 */
		function authIssue(error) {
			const text = cleanErrorText(error);
			if (/(?:http|status)[\s(:=]*401\b|\bsession_dead\b|\biam_stale\b|authorization required|token refresh failed|invalid_(?:grant|token)|not_signed_in|登录已失效|凭据已过期|重新登录/i.test(text)) return "expired";
			return "";
		}
		/** 设置页各处的报错文字：断网和超时说人话，HTML 错误页提炼纯文本，其余照原文。 */
		function plainError(error, fallback) {
			const issue = netIssue(error);
			if (issue === "") return cleanErrorText(error?.message ?? error ?? fallback ?? "");
			const english = /^(?!zh)/i.test(globalThis.navigator?.language ?? "zh");
			return issue === "timeout" ? (english ? "request timed out" : "请求超时") : (english ? "connection failed" : "连接失败");
		}
