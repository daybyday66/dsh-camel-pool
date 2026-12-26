const settingsQueues = new WeakMap();

/**
 * 按 settingsApi 实例串行化异步写入，避免管理操作与面板偏好写入在 await 窗口互相覆盖或丢更新。
 * @template T
 * @param {object|Function|null|undefined} settingsApi
 * @param {() => Promise<T>|T} task
 * @returns {Promise<T>}
 */
export function runSerializedSettings(settingsApi, task) {
  const hasKey = settingsApi !== null && (typeof settingsApi === "object" || typeof settingsApi === "function");
  if (!hasKey) return task();
  const prev = settingsQueues.get(settingsApi) ?? Promise.resolve();
  const current = prev.then(task, task);
  const tail = current.catch(() => {});
  settingsQueues.set(settingsApi, tail);
  return current.finally(() => {
    if (settingsQueues.get(settingsApi) === tail) settingsQueues.delete(settingsApi);
  });
}
