/** Callers looking up the same transport identity share one negotiation. Each deadline is
 * independent. When the final caller leaves, release its slot and its unfinished offer. */
export function createPublicPeerDials({ timeoutMs, start, cancel }) {
  const pending = new Map();

  function settle(id, connected) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (!connected) entry.controller.abort();
    for (const finish of entry.waiters) finish(connected);
    if (!connected) cancel(id);
  }

  function open(id, options = {}) {
    if (options.signal?.aborted) return Promise.resolve(false);
    let entry = pending.get(id);
    const initiate = !entry;
    if (!entry) {
      entry = { controller: new AbortController(), waiters: new Set() };
      pending.set(id, entry);
    }
    const result = new Promise(resolve => {
      const finish = value => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', stop);
        entry.waiters.delete(finish);
        resolve(value);
      };
      const stop = () => {
        finish(false);
        if (!entry.waiters.size && pending.get(id) === entry) settle(id, false);
      };
      const timer = setTimeout(stop, Math.min(timeoutMs, Math.max(1, options.timeoutMs ?? timeoutMs)));
      entry.waiters.add(finish);
      options.signal?.addEventListener('abort', stop, { once: true });
    });
    if (initiate) {
      Promise.resolve().then(() => start(id, entry.controller.signal)).then(
        started => { if (!started && pending.get(id) === entry) settle(id, false); },
        () => { if (pending.get(id) === entry) settle(id, false); }
      );
    }
    return result;
  }

  return { open, settle, keys: () => pending.keys(), has: id => pending.has(id),
    close() { for (const id of pending.keys()) settle(id, false); } };
}
