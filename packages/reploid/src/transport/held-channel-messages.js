const encoder = new TextEncoder();
const holds = new WeakMap();
function sizeOf(data) {
  if (typeof data === 'string') return encoder.encode(data).byteLength;
  // Any other type has no size this side can bound, so it is refused like an overflow.
  return data instanceof ArrayBuffer ? data.byteLength : Infinity;
}

/** Holds what a channel receives between its handshake message and the moment its endpoint listens. A peer may
 * send as soon as it has sent its handshake, while this side is still verifying who it is; the channel drops a
 * message that nobody listens for. Nothing held is parsed or acted on before `deliver()`.
 *
 * `handshake` is the event being handled now, which is not held. The owner calls `deliver()` in the same
 * synchronous run that creates the endpoint, so no later message can overtake a held one, or `discard()`. The
 * messages go straight to the endpoint's listener: node-webrtc's `dispatchEvent` waits a tick and could reorder them. */
export function holdChannelMessages({ channel, handshake, maxMessages, maxBytes, onOverflow }) {
  let held = [], bytes = 0, listener = null;
  const stop = () => { channel.removeEventListener('message', receive); holds.delete(channel); };
  const discard = () => { stop(); held = []; };
  function receive(event) {
    if (event === handshake) return;
    bytes += sizeOf(event.data);
    if (held.length < maxMessages && bytes <= maxBytes) { held.push(event.data); return; }
    discard();
    onOverflow();
  }
  channel.binaryType = 'arraybuffer';
  channel.addEventListener('message', receive);
  holds.set(channel, endpointListener => { stop(); listener = endpointListener; });
  return Object.freeze({
    deliver() {
      const messages = held;
      discard();
      if (messages.length && !listener) throw new Error('The channel endpoint cannot take the messages received before it');
      for (const data of messages) listener({ data });
    },
    discard
  });
}

/** An endpoint calls this as it attaches `listener` to `channel`, to be given the messages held for it, if any. */
export function takeHeldMessages(channel, listener) { holds.get(channel)?.(listener); }
