/** WebRTC offer, answer and candidate exchange for one session over a peer room bus. */
export const PEER_ROOM_VERSION = 'reploid_peer_room/v1';

const requireString = (value, label) => {
  const normalized = String(value || '').trim();
  if (!normalized) throw new TypeError(`${label} is required`);
  return normalized;
};

/** Posts one room message in the peer room envelope. */
export function postRoomMessage(channel, roomId, type, body = {}) {
  return channel.postMessage({ peerRoomVersion: PEER_ROOM_VERSION, roomId, type, body, createdAt: new Date().toISOString() });
}

export function createRoomSignaling({
  roomId,
  sessionId,
  localPeerId,
  remotePeerId = null,
  relayAckSigner = null,
  onRelayStatus = null,
  sharedChannel = null,
  roomBusFactory = null
} = {}) {
  const resolvedRoomId = requireString(roomId, 'roomId');
  const resolvedSessionId = requireString(sessionId, 'sessionId');
  const resolvedLocalPeerId = requireString(localPeerId, 'localPeerId');
  const resolvedRemotePeerId = remotePeerId ? requireString(remotePeerId, 'remotePeerId') : null;
  const channel = sharedChannel || roomBusFactory?.({
    roomId: resolvedRoomId,
    sessionId: resolvedSessionId,
    localPeerId: resolvedLocalPeerId,
    remotePeerId: resolvedRemotePeerId,
    relayAckSigner,
    onStatus: onRelayStatus,
    role: 'signaling'
  });
  if (!channel?.addEventListener || !channel?.removeEventListener || !channel?.postMessage) {
    throw new TypeError('sharedChannel must implement the peer room bus contract');
  }
  const listeners = new Set();
  const handler = (event) => {
    const message = event?.data;
    if (message?.peerRoomVersion !== PEER_ROOM_VERSION) return;
    if (message.roomId !== resolvedRoomId || message.type !== 'webrtc-signal') return;
    const signal = message.body || {};
    if (signal.sessionId !== resolvedSessionId) return;
    if (signal.fromPeerId === resolvedLocalPeerId) return;
    if (resolvedRemotePeerId && signal.fromPeerId !== resolvedRemotePeerId) return;
    if (signal.toPeerId && signal.toPeerId !== resolvedLocalPeerId) return;
    for (const listener of listeners) listener({
      sessionId: resolvedSessionId,
      assignmentId: signal.assignmentId || null,
      type: signal.signalType,
      fromPeerId: signal.fromPeerId,
      toPeerId: signal.toPeerId || null,
      payload: signal.payload ?? null,
      createdAt: signal.createdAt || Date.now()
    });
  };
  channel.addEventListener('message', handler);

  const sendSignal = (signalType, payload = null) => (
    postRoomMessage(channel, resolvedRoomId, 'webrtc-signal', {
      sessionId: resolvedSessionId,
      signalType,
      fromPeerId: resolvedLocalPeerId,
      toPeerId: resolvedRemotePeerId,
      payload,
      createdAt: Date.now()
    })
  );

  return Object.freeze({
    roomId: resolvedRoomId,
    sessionId: resolvedSessionId,
    localPeerId: resolvedLocalPeerId,
    remotePeerId: resolvedRemotePeerId,
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('listener must be a function');
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendOffer: (description) => sendSignal('offer', description),
    sendAnswer: (description) => sendSignal('answer', description),
    sendIceCandidate: (candidate) => sendSignal('ice-candidate', candidate),
    sendClose: (reason = null) => sendSignal('close', { reason }),
    close() {
      channel.removeEventListener('message', handler);
      if (!sharedChannel) channel.close();
      listeners.clear();
    }
  });
}
