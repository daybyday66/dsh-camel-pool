/**
 * 管理一次路由尝试的读取锁。探测限时覆盖整个首帧窗口，出流后逐块重新计时。
 * @param {ReadableStream<Uint8Array>} body
 * @param {AbortSignal} signal
 * @param {(stage: string, error: unknown) => void} report
 */
export function openPoolReader(body, signal, report) {
  const reader = body.getReader();
  let timer;
  let stopped = false;
  function cancel() {
    if (stopped) return;
    stopped = true;
    // cancel 会立即结束挂起的 read。底层连接的异步回收不能阻塞切换或释放锁。
    try {
      Promise.resolve(reader.cancel()).catch(error => report("cancel", error));
    } catch (error) {
      report("cancel", error);
    }
  }
  function disarm() {
    clearTimeout(timer);
    timer = undefined;
  }
  function arm(ms, onTimeout) {
    disarm();
    timer = setTimeout(() => {
      onTimeout();
      cancel();
    }, ms);
    timer.unref?.();
  }
  async function read() {
    const chunk = await reader.read();
    if (chunk.done) stopped = true;
    return chunk;
  }
  async function readWithin(ms, onTimeout) {
    arm(ms, onTimeout);
    try {
      return await read();
    } finally {
      disarm();
    }
  }
  function close() {
    disarm();
    signal.removeEventListener("abort", cancel);
    cancel();
    try {
      reader.releaseLock();
    } catch (error) {
      report("release", error);
    }
  }
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  return { arm, disarm, read, readWithin, close };
}

// 适配器不一定监听 AbortSignal。即使它忽略取消，也要及时放开等待，并回收迟到的响应。
export function waitForRoute(run, signal, disposeLate) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error("route aborted"));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    const detach = () => signal.removeEventListener("abort", abort);
    let pending;
    try { pending = run(); }
    catch (error) { detach(); reject(error); return; }
    Promise.resolve(pending).then(value => {
      detach();
      if (!signal.aborted) resolve(value);
      else if (disposeLate) {
        try { Promise.resolve(disposeLate(value)).catch(() => {}); } catch {}
      }
    }, error => { detach(); reject(error); });
  });
}

// 只读有限的错误前缀。某些代理返回 429/5xx 响应头后保持连接，不能等待完整正文。
export async function readFailurePrefix(body, signal, report) {
  if (!body) return "";
  const reader = openPoolReader(body, signal, report);
  const decoder = new TextDecoder();
  let text = "";
  let left = 16 * 1024;
  reader.arm(4000, () => {});
  try {
    while (left > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, left), { stream: true });
      left -= value.byteLength;
    }
  } catch (error) {
    if (!signal.aborted) report("error-body", error);
  } finally {
    reader.close();
  }
  return (text + decoder.decode()).slice(0, 4000);
}
