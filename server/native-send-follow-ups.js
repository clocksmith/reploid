/** Experimental (`--send-follow-ups`), off unless the operator asks for it. After each send of a split model's step, three
 * 1-byte messages about 10 ms apart let WebRTC notice a lost last packet early (transport/send-follow-ups.js).
 * It helps what this computer sends; the peer needs neither the flag nor this release. One owner serves the process. */
const COUNT = 3, GAP_MS = 10;

export function createSendFollowUpOption({ onEvent = () => {} } = {}) {
  let sent = 0, ready = false, closed = false;
  const report = event => { try { onEvent({ event: 'send-follow-ups', ...event }); } catch { /* A status line never fails a step. */ } };
  return Object.freeze({
    /** Options for one peer's partition channel, or null: the split then runs as it does without the flag. */
    open(transport, peerId) {
      if (closed) return null;
      try {
        const channel = transport.openFollowUpChannel(peerId);
        if (!ready) { ready = true; report({ state: 'ready', count: COUNT, gapMs: GAP_MS }); }
        return { channel, count: COUNT, gapMs: GAP_MS, onSent: () => { sent += 1; } };
      } catch (error) {
        report({ state: 'unavailable', reason: String(error?.message || error).slice(0, 200) });
        return null;
      }
    },
    close() { if (closed) return; closed = true; if (ready) report({ state: 'stopped', sent }); }
  });
}
