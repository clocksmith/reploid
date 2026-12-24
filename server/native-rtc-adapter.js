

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
 *
 * wrtc 0.10 ends the process (exit 139, in SdpSerialize) when a description is read while the library changes it, and this
 * mesh reads both for every request it identifies. Each is therefore read from the library once, when nothing can change
 * it, and answered from that copy. The peer's is never answered from the text the peer sent: that can name certificates
 * the library ignored, and identities are bound to the certificate in use.
 */
export function createNativeRtcAdapter(rtc, { safeClose = false } = {}) {
  class RTCPeerConnection extends rtc.RTCPeerConnection {
    #channels = new Set();
    #closing = false;
    #local = null;
    #remote = null;
    #stable = { local: null, remote: null };
    #localsApplied = 0;
    #adding = new Set();
    #receiving = null;
    constructor(...args) {
      super(...args);
      if (this._pc) this.#answerDescriptions(this._pc);
      this.addEventListener('datachannel', event => {
        // A channel that arrives while the connection closes, or after, is closed with it.
        const closed = this.signalingState === 'closed';
        if (this.#closing || closed) {
          for (const name of CHANNEL_HANDLERS) if (event.channel[name]) event.channel[name] = null;
          try { event.channel.close(); } catch { /* already closed */ }
          // wrtc 0.10 keeps a channel that arrives after its connection closed, and then ends the process (exit 139)
          // when that process finishes. Closing the connection again lets go of the channel.
          if (closed) setTimeout(() => super.close(), 0);
          return;
        }
        this.#channels.add(event.channel);
        normalizeNativeDataChannel(event.channel);
      });
    }
    /** wrtc defines these on every connection, reading its inner object, so that is the only place to answer them. */
    #answerDescriptions(inner) {
      const local = () => {
        // Nothing changes the first description once every address is known, so it can be read then, once.
        if (this.#local && this.#localsApplied === 1 && this.iceGatheringState === 'complete') {
          const { type, sdp } = this.#read('localDescription') ?? this.#local, listed = Object.freeze({ type, sdp });
          this.#localsApplied += 1;
          if (this.#stable.local === this.#local) this.#stable.local = listed;
          this.#local = listed;
        }
        return this.#local;
      };
      const remote = () => this.#remote;
      for (const [name, get] of Object.entries({ localDescription: local, remoteDescription: remote,
        currentLocalDescription: () => this.#stable.local, currentRemoteDescription: () => this.#stable.remote,
        pendingLocalDescription: () => { const latest = local(); return latest === this.#stable.local ? null : latest; },
        pendingRemoteDescription: () => this.#remote === this.#stable.remote ? null : this.#remote })) {
        Object.defineProperty(inner, name, { get, configurable: true });
      }
    }
    #read(name) { return this._pc && Reflect.get(Object.getPrototypeOf(this._pc), name, this._pc); }
    #applied(type) {
      if (type === 'rollback') ({ local: this.#local, remote: this.#remote } = this.#stable);
      if (type === 'answer') this.#stable = { local: this.#local, remote: this.#remote };
    }
    async setLocalDescription(description) {
      const { type, sdp } = description ?? await (this.signalingState === 'have-remote-offer' ? this.createAnswer() : this.createOffer());
      this.#localsApplied += 1;
      await super.setLocalDescription({ type, sdp });
      if (type !== 'rollback') this.#local = Object.freeze({ type, sdp });
      this.#applied(type);
    }
    /** Only the peer's addresses change its description afterwards, and only when they are added here. */
    async setRemoteDescription({ type, sdp }) {
      while (this.#receiving) await this.#receiving;
      let received; this.#receiving = new Promise(resolve => { received = resolve; });
      try {
        await Promise.allSettled(this.#adding);
        await super.setRemoteDescription({ type, sdp });
        const accepted = type === 'rollback' ? null : this.#read('remoteDescription');
        if (type !== 'rollback') this.#remote = accepted ? Object.freeze({ type: accepted.type, sdp: accepted.sdp }) : null;
        this.#applied(type);
      } finally { this.#receiving = null; received(); }
    }
    async addIceCandidate(candidate) {
      while (this.#receiving) await this.#receiving;
      // The library never settles an addition to a closed connection.
      if (this.signalingState === 'closed') throw new Error('The connection is closed');
      const adding = super.addIceCandidate(candidate);
      this.#adding.add(adding);
      try { return await adding; } finally { this.#adding.delete(adding); }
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
