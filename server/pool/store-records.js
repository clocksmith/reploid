/** Coordinator records shared by the in-memory and Firestore adapters. */
import crypto from 'node:crypto';

export const makeId = prefix => `${prefix}_${crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`;
export const nowIso = () => new Date().toISOString();
export const toEpochMs = value => {
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function providerRegistration(input) {
  const providerId = input.providerId || makeId('provider');
  const sessionId = input.sessionId || makeId('session');
  const record = {
    ...input, providerId, sessionId, status: 'available',
    registeredAt: nowIso(), heartbeatAt: input.timestamp || nowIso()
  };
  const session = { providerId, sessionId, heartbeatAt: record.heartbeatAt, status: 'available' };
  return { record, session };
}

export function defaultReputation(providerId) {
  return { providerId, acceptedReceipts: 0, rejectedReceipts: 0, timeouts: 0, points: 0, updatedAt: nowIso() };
}

export function assignmentRecord(input) {
  const assignmentId = input.assignmentId || makeId('assignment');
  return { ...input, assignmentId, status: 'assigned', createdAt: nowIso(), updatedAt: nowIso() };
}

export function commitmentRecord(assignmentId, commitment) {
  return {
    ...commitment, assignmentId, commitmentId: commitment.commitmentId || makeId('commitment'),
    createdAt: commitment.createdAt || nowIso(), updatedAt: nowIso()
  };
}

export function revealRecord(assignmentId, reveal) {
  return {
    ...reveal, assignmentId, revealId: reveal.revealId || makeId('reveal'),
    createdAt: reveal.createdAt || nowIso(), updatedAt: nowIso()
  };
}

export function auditChallengeRecord(input) {
  const auditId = input.auditId || makeId('audit');
  return { ...input, auditId, status: input.status || 'pending', createdAt: nowIso(), updatedAt: nowIso() };
}
