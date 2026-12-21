/**
 * @fileoverview Peer-room relay records: persisted shape, idempotent identity
 * and stable cursors for ordered pages, shared by the memory and Firestore stores.
 */

/** The persisted peer-room relay shape, shared by transactional storage adapters. */
export function createPeerRoomRelayRecord(message, { roomId, relayId, relaySequence, receivedAt, now = Date.now() }) {
  return {
    ...message, roomId, relayId, relaySequence,
    fromPeerId: message.fromPeerId || null,
    createdAt: Number(message.createdAt || now),
    expiresAt: message.expiresAt || null,
    receivedAt
  };
}

/** A relay id stays bound to its first payload; conflicting reuse fails. */
export function resolveIdempotentRelay(existing, incoming, kind) {
  if (!existing) return null;
  if (existing.idempotencyHash && incoming.idempotencyHash === existing.idempotencyHash) return existing;
  const error = new Error(`${kind} id is already bound to a different relay payload`);
  error.code = 'relay_id_conflict';
  throw error;
}

const toTimestamp = (value) => {
  const timestamp = Number(value || 0);
  return Number.isFinite(timestamp) && timestamp >= 0 ? timestamp : 0;
};

const toSequence = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const sequence = Number(value);
  return Number.isSafeInteger(sequence) && sequence >= 0 ? sequence : null;
};

export function normalizeRelayCursor({ after = 0, afterId = '', afterSequence = null } = {}) {
  return Object.freeze({
    sequence: toSequence(afterSequence),
    createdAt: toTimestamp(after),
    messageId: String(afterId || '')
  });
}

export function cursorForRelayRecord(record = {}, idField = 'id') {
  return Object.freeze({
    sequence: toSequence(record.relaySequence),
    createdAt: toTimestamp(record.createdAt),
    messageId: String(record[idField] || record.id || record.relayId || '')
  });
}

export function compareRelayCursors(left = {}, right = {}) {
  // Sequences decide only when both sides have one; a cursor without one (a time) compares by time.
  const leftSequence = toSequence(left.sequence);
  const rightSequence = toSequence(right.sequence);
  if (leftSequence !== null && rightSequence !== null) return leftSequence - rightSequence;
  const timestampDifference = toTimestamp(left.createdAt) - toTimestamp(right.createdAt);
  if (timestampDifference !== 0) return timestampDifference;
  return String(left.messageId || '').localeCompare(String(right.messageId || ''));
}

export function isAfterRelayCursor(record, cursor, idField = 'id') {
  const recordCursor = cursorForRelayRecord(record, idField);
  if (Number.isSafeInteger(cursor?.sequence) && cursor.sequence >= 0) {
    return Number.isSafeInteger(recordCursor.sequence) && recordCursor.sequence > cursor.sequence;
  }
  return compareRelayCursors(recordCursor, cursor) > 0;
}

export function attachRelayPage(messages, nextCursor = null) {
  Object.defineProperty(messages, 'nextCursor', {
    value: nextCursor,
    enumerable: false,
    configurable: true
  });
  return messages;
}

export default {
  normalizeRelayCursor,
  cursorForRelayRecord,
  compareRelayCursors,
  isAfterRelayCursor,
  attachRelayPage
};
