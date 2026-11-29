/** Moves the profile's conversation history between tabs. One tab holds the history
 * Web Lock (chat-history.js); another asks it over BroadcastChannel to hand over.
 * The owner closes its session, which settles running answers and pending saves and
 * closes the store before the lock releases. The asking tab waits for that lock and
 * then reloads, opening as the owner. Chrome ignores window.focus() from a background
 * tab, so a tab cannot bring the owner forward; handing over is the dependable move.
 *
 * Two moves need no press. An idle owner that goes into the background lets go of the lock
 * (`ownership.suspend`), because a frozen phone tab could not answer a request; its session,
 * sharing and downloads keep running, and it takes the lock back when shown. If another tab
 * opened the history meanwhile, the store refuses this tab's writes and it reloads. And a
 * visible tab waiting for history takes it over once the owner is gone. */
const RESPONSE_TIMEOUT_MS = 15000;
// A freed lock may be an owner reloading; it gets this long to take the lock back.
const SETTLE_MS = 3000;
const REQUEST = 'reploid.history-handover/request';

export function createHistoryHandover({ name, owner, release, locks = globalThis.navigator?.locks,
  Channel = globalThis.BroadcastChannel, reload = () => globalThis.location.reload(), timeoutMs = RESPONSE_TIMEOUT_MS,
  ownership = null, isIdle = () => false, document = globalThis.document, settleMs = SETTLE_MS }) {
  if (typeof Channel !== 'function' || typeof locks?.request !== 'function' || typeof release !== 'function') return null;
  const lockName = `reploid:chat-history:${name}`;
  const channel = new Channel(lockName);
  const listeners = new Set(), beforeReload = new Set();
  // owner: holds the lock. elsewhere: another tab holds it. moving: releasing on request.
  // moved: released to another tab. waiting: asked the owner and waiting for its lock.
  // suspended: an idle owner in the background, without the lock until it is shown again.
  let state = owner ? 'owner' : 'elsewhere', failed = false, closed = false;
  let watching = null, resumeWatch = null, visibility = Promise.resolve();
  const snapshot = () => Object.freeze({ state, failed });
  const set = (next, failure = false) => {
    state = next; failed = failure;
    for (const listener of listeners) { try { listener(snapshot()); } catch (error) { console.error('[HistoryHandover] listener failed', error); } }
  };
  const visible = () => document?.visibilityState !== 'hidden';
  const open = () => {
    for (const listener of beforeReload) { try { listener(); } catch (error) { console.error('[HistoryHandover] reload listener failed', error); } }
    reload();
  };
  const stopWatching = () => { clearTimeout(resumeWatch); resumeWatch = null; watching?.abort(); watching = null; };
  const pause = (ms, signal) => new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
  /** While shown, take the history over once no other tab holds it. */
  const watch = async () => {
    if (!document || watching || resumeWatch || closed || state !== 'elsewhere' || !visible()) return;
    const controller = new AbortController(), { signal } = controller;
    watching = controller;
    try {
      for (;;) {
        await locks.request(lockName, { signal }, () => {});
        await pause(settleMs, signal);
        const free = await locks.request(lockName, { ifAvailable: true }, lock => !!lock);
        signal.throwIfAborted();
        if (free) { watching = null; open(); return; }
      }
    } catch (error) {
      if (!signal.aborted) console.warn('[HistoryHandover] Waiting for the history failed', error);
    } finally { if (watching === controller) watching = null; }
  };
  const suspend = async () => {
    if (closed || state !== 'owner' || !ownership || visible() || !isIdle()) return;
    set('suspended');
    const kept = await ownership.suspend({ stillIdle: () => isIdle() && state === 'suspended' });
    if (kept && state === 'suspended') set('owner');
  };
  const resume = async () => {
    if (closed || state !== 'suspended' || !visible()) return;
    const held = await ownership.resume();
    if (closed || state !== 'suspended') return;
    if (held) { set('owner'); return; }
    // Another tab opened the history. A busy tab keeps its work and offers the switch instead of reloading over it.
    set('elsewhere');
    if (isIdle()) open(); else void watch();
  };
  const onVisibility = () => {
    if (visible()) { visibility = visibility.then(resume); void watch(); }
    else { stopWatching(); visibility = visibility.then(suspend); }
    visibility = visibility.catch(error => console.warn('[HistoryHandover] Visibility change failed', error));
  };
  document?.addEventListener?.('visibilitychange', onVisibility);
  channel.onmessage = event => {
    if (event.data?.type !== REQUEST) return;
    if (state === 'elsewhere' && document) {
      // Another tab asked first: stay out of its way until its request settles.
      stopWatching();
      resumeWatch = setTimeout(() => { resumeWatch = null; void watch(); }, timeoutMs + settleMs);
      return;
    }
    if (state !== 'owner') return;
    set('moving');
    // A failed cleanup still releases the lock (chat-history.js closes it in finally);
    // the failure is reported where the session reports it.
    Promise.resolve().then(release).catch(error => console.warn('[HistoryHandover] Session cleanup failed during handover', error))
      .finally(() => { if (!closed) set('moved'); });
  };
  void watch();
  return Object.freeze({
    state: snapshot,
    subscribe(listener) { listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); },
    /** Runs just before this tab reloads as the owner, to keep what the person typed here. */
    onBeforeReload(listener) { beforeReload.add(listener); return () => beforeReload.delete(listener); },
    /** Ask the owner to hand over; resolves true once this tab reloads as owner. */
    async request() {
      if (closed || !['elsewhere', 'moved'].includes(state)) return false;
      const previous = state;
      stopWatching();
      set('waiting');
      channel.postMessage({ type: REQUEST });
      try {
        // The lock frees only after the owner has closed its store. Holding it is not
        // needed: the reload reacquires it as this tab opens.
        await locks.request(lockName, { signal: AbortSignal.timeout(timeoutMs) }, () => {});
      } catch {
        if (!closed) { set(previous, true); void watch(); }
        return false;
      }
      open();
      return true;
    },
    close() {
      closed = true; stopWatching(); document?.removeEventListener?.('visibilitychange', onVisibility);
      listeners.clear(); beforeReload.clear(); channel.close();
    }
  });
}
