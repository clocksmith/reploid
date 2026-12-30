/** Experimental and optional. When the last packets of a send are lost, nothing later tells the sender, so it waits for
 * its resend timer (about 400 ms in WebRTC's data channel stack). A few 1-byte messages shortly after a send give the
 * peer something later to acknowledge, so the loss is noticed early.
 *
 * They travel on `channel`, a separate unreliable channel of the same connection, and are acknowledged by the peer's
 * WebRTC stack whether or not its application knows that channel. They carry no information. Each is armed only after
 * the one before, because messages sent together share one packet. A new send restarts them and any message from the
 * peer ends them, so an idle connection carries none. A failure to send one is never the caller's failure. */
export function createSendFollowUps({ channel, count, gapMs, onSent = () => {} }) {
  if (typeof channel?.send !== 'function' || ![count, gapMs].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('Send follow-ups require a channel, a count and a gap');
  }
  let timer = null, left = 0, closed = false;
  const stop = () => { clearTimeout(timer); timer = null; };
  const follow = () => {
    timer = null;
    if (channel.readyState !== 'open') return;
    try { channel.send(new Uint8Array(1)); onSent(); } catch { return; }
    left -= 1;
    if (left > 0) timer = setTimeout(follow, gapMs);
  };
  return Object.freeze({
    sent() { if (closed) return; stop(); left = count; timer = setTimeout(follow, gapMs); },
    heard: stop,
    close() { closed = true; stop(); }
  });
}
