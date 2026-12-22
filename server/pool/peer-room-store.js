/**
 * @fileoverview Peer rooms and admission counters in memory: the parts of the pool store (store.js) that a relay
 * serving only peer rooms needs (direct-room.js), kept apart so that relay loads none of the coordinator.
 */
import { attachRelayPage, compareRelayCursors, createPeerRoomRelayRecord, cursorForRelayRecord, isAfterRelayCursor,
  normalizeRelayCursor, resolveIdempotentRelay } from './relay.js';
import { makeId, nowIso, toEpochMs } from './store-records.js';

const MAX_ROOM_MESSAGES = 500;

function pruneExpiredRateLimits(rateLimits, now) {
  if (rateLimits.size <= 1024) return;
  for (const [candidateKey, candidate] of rateLimits) {
    if (candidate.resetAt <= now) rateLimits.delete(candidateKey);
  }
}

/** Counts requests by key in fixed windows, at most 10,000 of them at once. */
export function createRateLimitCounter() {
  const rateLimits = new Map();
  return {
    consumeRateLimit({
      key,
      maxRequests = 30,
      bucketMs = 10000,
      now = Date.now()
    } = {}) {
      const normalizedKey = String(key || 'unknown');
      const bucketStart = Math.floor(Number(now) / bucketMs) * bucketMs;
      const bucketKey = `${normalizedKey}:${bucketStart}`;
      pruneExpiredRateLimits(rateLimits, now);
      if (!rateLimits.has(bucketKey) && rateLimits.size >= 10000) {
        return { allowed: false, count: maxRequests + 1, limit: maxRequests,
          resetAt: bucketStart + bucketMs };
      }
      const previous = rateLimits.get(bucketKey) || { count: 0, resetAt: bucketStart + bucketMs };
      const count = previous.count + 1;
      rateLimits.set(bucketKey, { count, resetAt: previous.resetAt });
      return {
        allowed: count <= maxRequests,
        count,
        limit: maxRequests,
        resetAt: previous.resetAt
      };
    }
  };
}

/** `relaySequenceFloor`, when given, is the lowest relay sequence the next room message may take (peer-room-route.js). */
export function createPeerRoomStore({ relaySequenceFloor = null } = {}) {
  const peerRoomMessages = new Map();
  const peerRoomRelaySequences = new Map();
  const peerRoomMessageById = new Map();
  const appendBounded = (roomId, saved) => {
    const messages = peerRoomMessages.get(roomId) || [];
    messages.push(saved);
    while (messages.length > MAX_ROOM_MESSAGES) {
      const evicted = messages.shift();
      if (evicted?.relayId) peerRoomMessageById.delete(`${roomId}:${evicted.relayId}`);
    }
    peerRoomMessages.set(roomId, messages);
  };
  return {
    appendPeerRoomMessage(roomId, message = {}) {
      const resolvedRoomId = String(roomId || '').trim();
      if (!resolvedRoomId) return null;
      const relayId = message.relayId || makeId('peer_room');
      const messageKey = `${resolvedRoomId}:${relayId}`;
      const existing = peerRoomMessageById.get(messageKey);
      const prior = resolveIdempotentRelay(existing, message, 'peer room relay');
      if (prior) return prior;
      const relaySequence = Math.max((peerRoomRelaySequences.get(resolvedRoomId) || 0) + 1, relaySequenceFloor?.() ?? 0);
      const saved = createPeerRoomRelayRecord(message, { roomId: resolvedRoomId, relayId, relaySequence, now: Date.now(), receivedAt: nowIso() });
      appendBounded(resolvedRoomId, saved);
      peerRoomRelaySequences.set(resolvedRoomId, relaySequence);
      peerRoomMessageById.set(messageKey, saved);
      return saved;
    },
    listPeerRoomMessages(roomId, {
      after = 0,
      afterId = '',
      afterSequence = null,
      notBefore = 0,
      peerId = null,
      limit = 100
    } = {}) {
      const cursor = normalizeRelayCursor({
        after: Math.max(Number(after || 0), Number(notBefore || 0)),
        afterId,
        afterSequence
      });
      const messages = [];
      let nextCursor = null;
      const ordered = (peerRoomMessages.get(String(roomId || '').trim()) || [])
        .filter((message) => isAfterRelayCursor(message, cursor, 'relayId'))
        .sort((left, right) => compareRelayCursors(
          cursorForRelayRecord(left, 'relayId'),
          cursorForRelayRecord(right, 'relayId')
        ));
      for (const message of ordered) {
        nextCursor = cursorForRelayRecord(message, 'relayId');
        if (message.expiresAt && toEpochMs(message.expiresAt) < Date.now()) continue;
        if (peerId && message.fromPeerId === peerId) continue;
        messages.push(message);
        if (messages.length >= Number(limit || 100)) break;
      }
      return attachRelayPage(messages, nextCursor);
    },
    listPeerRooms({ limit = 50 } = {}) {
      const rooms = [];
      for (const [roomId, messages] of peerRoomMessages.entries()) {
        const liveMessages = messages.filter((message) => !message.expiresAt || toEpochMs(message.expiresAt) >= Date.now());
        if (liveMessages.length === 0) continue;
        const peers = new Set(liveMessages.map((message) => message.fromPeerId).filter(Boolean));
        rooms.push({
          roomId,
          messageCount: liveMessages.length,
          peerCount: peers.size,
          lastMessageAt: Math.max(...liveMessages.map((message) => Number(message.createdAt || 0)))
        });
      }
      return rooms
        .sort((left, right) => Number(right.lastMessageAt || 0) - Number(left.lastMessageAt || 0))
        .slice(0, Number(limit || 50));
    }
  };
}
