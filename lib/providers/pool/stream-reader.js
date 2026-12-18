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
