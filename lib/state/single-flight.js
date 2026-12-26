/**
 * Coalesce a refresh per key. A superseded job cannot erase its replacement.
 * @template T
 * @param {Map<string, Promise<T>>} pending
 * @param {string} key
 * @param {() => Promise<T>} start
 * @returns {Promise<T>}
 */
export function singleFlight(pending, key, start) {
  const active = pending.get(key);
  if (active) return active;
  const job = Promise.withResolvers();
  pending.set(key, job.promise);
  const done = () => {
    if (pending.get(key) === job.promise) pending.delete(key);
  };
  void job.promise.then(done, done);
  try { job.resolve(start()); } catch (error) { job.reject(error); }
  return job.promise;
}
