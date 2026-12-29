/** One host controller; each live transport owns its reconnect loop. */
export function startSwarmAutoconnect({ connect, isConnected, enabled, policy,
  eventTarget = globalThis, setTimer = setTimeout, clearTimer = clearTimeout,
  random = Math.random, onError = () => {}, onWake = () => {} }) {
  let paused = false, closed = false, inFlight = null, timer = null, attempt = 0;
  const schedule = delay => {
    if (closed || paused) return;
    clearTimer(timer);
    timer = setTimer(tick, delay);
  };
  const tick = async () => {
    timer = null;
    if (closed || paused || inFlight) return;
    if (!enabled() || isConnected()) { attempt = 0; schedule(policy.healthCheckMs); return; }
    let failed = false;
    inFlight = Promise.resolve().then(() => connect({ automatic: true }));
    try { await inFlight; attempt = 0; }
    catch (error) { failed = true; onError(error); }
    finally {
      inFlight = null;
      const delay = failed ? policy.retryMs[Math.min(attempt++, policy.retryMs.length - 1)] : policy.healthCheckMs;
      schedule(failed ? Math.round(delay * (0.8 + 0.4 * random())) : delay);
    }
  };
  // A tab can sleep through channel changes even when the signaling connection survives.
  // Recheck the live peers, leaving reconnects to the existing single-flight loop.
  const wake = () => {
    if (paused || closed) return;
    schedule(0);
    if (enabled()) onWake();
  };
  const visible = () => { if (!eventTarget.document.hidden) wake(); };
  eventTarget.addEventListener('online', wake);
  eventTarget.document?.addEventListener?.('visibilitychange', visible);
  schedule(0);
  return Object.freeze({
    pause() { paused = true; clearTimer(timer); timer = null; },
    resume() { if (closed) return; paused = false; wake(); },
    close() {
      closed = true; paused = true; clearTimer(timer); timer = null;
      eventTarget.removeEventListener('online', wake);
      eventTarget.document?.removeEventListener?.('visibilitychange', visible);
    }
  });
}
