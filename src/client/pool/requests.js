		// One deadline covers fetch and JSON parsing. A retired request cannot
		// publish a result even when a host transport resolves after abort.
		async function poolRequest(path, { method = 'GET', body, headers, signal, timeoutMs, envelope }) {
			signal?.throwIfAborted();
			const ctrl = new AbortController();
			const timer = setTimeout(() => ctrl.abort(), timeoutMs);
			const cancel = () => { clearTimeout(timer); ctrl.abort(signal.reason); };
			signal?.addEventListener('abort', cancel, { once: true });
			const aborted = new Promise((_, reject) => {
				ctrl.signal.onabort = () => reject(ctrl.signal.reason);
			});
			async function read() {
				const response = await fetch(path, {
					method, credentials: 'same-origin', signal: ctrl.signal,
					headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
					body: body === undefined ? undefined : JSON.stringify(body),
				});
				ctrl.signal.throwIfAborted();
				const value = typeof response.json === 'function'
					? await response.json().catch(() => undefined) : undefined;
				ctrl.signal.throwIfAborted();
				if (envelope) return { ok: response.ok, status: response.status, body: value };
				if (!response.ok) {
					const error = new Error(String(value?.message || value?.error || ('HTTP ' + response.status)));
					error.transient = [404, 408, 502, 503, 504].includes(response.status);
					throw error;
				}
				return value;
			}
			try {
				return await Promise.race([read(), aborted]);
			} finally {
				ctrl.signal.onabort = null;
				clearTimeout(timer);
				signal?.removeEventListener('abort', cancel);
			}
		}

		function getJson(path, timeoutMs = 15000, signal) {
			return poolRequest(path, { timeoutMs, signal });
		}
		function postJson(path, body = {}, timeoutMs = 30000, headers = {}, signal) {
			return poolRequest(path, { method: 'POST', body, headers, signal, timeoutMs });
		}
		function doCheckin(ctrl) {
			return poolRequest(POOL_CHECKIN_PATH, {
				method: 'POST', headers: { 'x-camel-interactive': '1' }, signal: ctrl.signal,
				timeoutMs: 30000, envelope: true,
			});
		}
