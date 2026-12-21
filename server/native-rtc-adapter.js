

/** node-webrtc exposes UINT16_MAX for unspecified SCTP retransmission limits.
 * Normalize that provider representation at the host boundary, not in the
 * shared protocol's reliable-channel requirement. */
export function normalizeNativeDataChannel(channel) {
  for (const key of ['maxRetransmits', 'maxPacketLifeTime']) {
    if (channel[key] === 65535) Object.defineProperty(channel, key, { value: null, configurable: true });
  }
  normalizeNativeDrainEvents(channel);
  return channel;
}

/** wrtc 0.10 exposes bufferedAmount but no threshold or low-water event.
 * Poll only for an active drain waiter; protocol timeouts/cancellation remove
 * that waiter. Providers with the standard contract retain their own events. */
export function normalizeNativeDrainEvents(channel) {
  if ('bufferedAmountLowThreshold' in channel || typeof channel.addEventListener !== 'function') return;
  const add = channel.addEventListener.bind(channel), remove = channel.removeEventListener.bind(channel);
  const send = channel.send.bind(channel);
  const waiters = new Map();
  let timer = null, previous = channel.bufferedAmount;
  Object.defineProperty(channel, 'bufferedAmountLowThreshold', { value: 0, writable: true, configurable: true });
  function stopTimer() { clearTimeout(timer); timer = null; }
  function removeWaiter(listener) {
    const entry = waiters.get(listener);
    if (!entry) return;
    waiters.delete(listener);
    remove('bufferedamountlow', entry.wrapper);
    entry.signal?.removeEventListener('abort', entry.abort);
    if (!waiters.size) stopTimer();
  }
  function schedule() {
    if (timer === null && waiters.size && channel.readyState === 'open') timer = setTimeout(poll, 16);
  }
  function poll() {
    timer = null;
    if (!waiters.size) return;
    if (channel.readyState !== 'open') { dispose(); return; }
    const current = channel.bufferedAmount;
    const crossed = previous > channel.bufferedAmountLowThreshold && current <= channel.bufferedAmountLowThreshold;
    previous = current;
    if (crossed) channel.dispatchEvent(new Event('bufferedamountlow'));
    if (current > channel.bufferedAmountLowThreshold) schedule();
  }
  function dispose() { stopTimer(); for (const listener of waiters.keys()) removeWaiter(listener); }
  channel.addEventListener = function(type, listener, options) {
    if (type !== 'bufferedamountlow') return add(type, listener, options);
    if (!listener || waiters.has(listener) || options?.signal?.aborted) return;
    const entry = { signal: options?.signal, abort: () => removeWaiter(listener), wrapper(event) {
      if (options?.once) removeWaiter(listener);
      if (typeof listener === 'function') listener.call(channel, event); else listener.handleEvent(event);
    } };
    waiters.set(listener, entry);
    add(type, entry.wrapper);
    entry.signal?.addEventListener('abort', entry.abort, { once: true });
    previous = channel.bufferedAmount;
    schedule();
  };
  channel.removeEventListener = function(type, listener, options) {
    if (type === 'bufferedamountlow') removeWaiter(listener); else remove(type, listener, options);
  };
  channel.send = function(...args) {
    const result = send(...args);
    if (channel.bufferedAmount > channel.bufferedAmountLowThreshold) { previous = channel.bufferedAmount; schedule(); }
    return result;
  };
  add('close', dispose); add('error', dispose);
}

const CONNECTION_HANDLERS = ['onicecandidate', 'ondatachannel', 'onconnectionstatechange', 'oniceconnectionstatechange',
  'onicegatheringstatechange', 'onsignalingstatechange', 'onnegotiationneeded'];
const CHANNEL_HANDLERS = ['onopen', 'onmessage', 'onerror', 'onclose', 'onbufferedamountlow'];
export const NATIVE_CLOSE_DELAY_MS = 25;

/**
 * With `safeClose`, close() silences the connection's and its channels' handlers, closes the channels, and leaves the
 * native close to a later macrotask: wrtc 0.10 was seen to end the process (exit 139) finalizing a channel closed in the
 * same turn it opened. Its handlers stop at once.
 */
export function createNativeRtcAdapter(rtc, { safeClose = false } = {}) {
  class RTCPeerConnection extends rtc.RTCPeerConnection {
    #channels = new Set();
    #closing = false;
    constructor(...args) {
      super(...args);
      this.addEventListener('datachannel', event => {
        // A channel that arrives while the connection closes is closed with it.
        if (this.#closing) {
          for (const name of CHANNEL_HANDLERS) if (event.channel[name]) event.channel[name] = null;
          try { event.channel.close(); } catch { /* already closed */ }
          return;
        }
        this.#channels.add(event.channel);
        normalizeNativeDataChannel(event.channel);
      });
    }
    createDataChannel(...args) {
      const channel = normalizeNativeDataChannel(super.createDataChannel(...args));
      this.#channels.add(channel);
      return channel;
    }
    close() {
      if (!safeClose) return super.close();
      if (this.#closing) return undefined;
      this.#closing = true;
      for (const name of CONNECTION_HANDLERS) if (this[name]) this[name] = null;
      for (const channel of this.#channels) {
        for (const name of CHANNEL_HANDLERS) if (channel[name]) channel[name] = null;
        try { channel.close(); } catch { /* already closed */ }
      }
      this.#channels.clear();
      setTimeout(() => super.close(), NATIVE_CLOSE_DELAY_MS);
      return undefined;
    }
  }
  return { ...rtc, RTCPeerConnection };
}
