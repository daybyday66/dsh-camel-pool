import { randomUUID } from "node:crypto";

// Only in-process loopback shims need to carry the check across an HTTP hop.
// Keep the callback alive until response headers or cancellation. A late retry
// must fail closed even if its pool attempt has already been disposed.
const pending = new Map();
const HEADER = "x-dsh-free-attempt";

/** @param {() => boolean} eligible */
export function freeAttempt(eligible) {
  let expired = false;
  let key;
  function check() {
    if (expired || !eligible()) {
      expired = true;
      throw new Error("free-auto eligibility expired");
    }
  }
  return {
    check,
    get expired() { return expired; },
    attach(headers) {
      key = randomUUID();
      pending.set(key, check);
      headers[HEADER] = key;
    },
    close() { if (key) pending.delete(key); },
  };
}

export function shimFreeCheck(req) {
  const key = req.headers[HEADER];
  if (key === undefined) return undefined;
  return () => {
    const check = pending.get(key);
    if (!check) throw new Error("free-auto attempt ended");
    check();
  };
}
