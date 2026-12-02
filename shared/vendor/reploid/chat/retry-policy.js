/**
 * Canonical retry eligibility, stop-reason limits, and prior-operator disclosure rules for conversations.
 * Hosts and UI projections read these rules here rather than duplicating status or limit sets.
 */

export const RETRYABLE_ATTEMPT_STATUSES = Object.freeze(['cancelled', 'failed', 'interrupted']);
export const OUTPUT_LIMIT_STOP_REASONS = Object.freeze(['max-tokens', 'length']);
export const INCOMPLETE_LIMIT_STOP_REASONS = Object.freeze(['max-tokens', 'length', 'context-limit']);

export const isRetryableAttemptStatus = status => RETRYABLE_ATTEMPT_STATUSES.includes(status);
export const isOutputLimitStopReason = stopReason => OUTPUT_LIMIT_STOP_REASONS.includes(stopReason);
export const isIncompleteLimitStopReason = stopReason => INCOMPLETE_LIMIT_STOP_REASONS.includes(stopReason);

/** Whether `attemptId` is the conversation's latest attempt and can be explicitly retried. */
export function canRetryAttempt(thread, attemptId, { busy = false } = {}) {
  if (!thread || thread.closed === true || busy === true || !attemptId) return false;
  const latest = Array.isArray(thread.attempts) ? thread.attempts.at(-1) : null;
  return !!latest && latest.id === attemptId && isRetryableAttemptStatus(latest.status);
}

const normalizeRecipients = recipients => [...new Set(
  (Array.isArray(recipients) ? recipients : []).filter(item => typeof item === 'string' && item.length > 0)
)].sort();

/** Sorted remote recipient identities disclosed by `attempt`, or empty when no remote disclosure was authorized. */
export function attemptDisclosedRecipients(attempt) {
  const auth = attempt?.authorization;
  if (!auth || typeof auth !== 'object') return [];
  if (Array.isArray(auth.recipients) && auth.recipients.length > 0) {
    return normalizeRecipients(auth.recipients);
  }
  const hops = (attempt.privacyBinding?.route?.hops || [])
    .filter(hop => hop?.placement === 'remote')
    .map(hop => hop.recipient);
  if (hops.length > 0) return normalizeRecipients(hops);
  if (Array.isArray(auth.route?.stages) && auth.route.stages.length > 0) {
    return normalizeRecipients(auth.route.stages.map(stage => stage?.participantId));
  }
  return normalizeRecipients([auth.participantA, auth.recipientIdentity]);
}

/** Canonical recipient-set keys for disclosed ancestors in `retryOf`'s retry chain, newest first. */
export function priorRetryDisclosureRecipients(thread, retryOf) {
  if (!retryOf || !Array.isArray(thread?.attempts)) return [];
  const byId = new Map(thread.attempts.map(attempt => [attempt?.id, attempt]));
  const keys = [];
  const seenKeys = new Set();
  const visited = new Set();
  let currentId = retryOf;
  while (typeof currentId === 'string' && currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const prior = byId.get(currentId);
    if (!prior) break;
    const recipients = attemptDisclosedRecipients(prior);
    if (recipients.length > 0) {
      const key = JSON.stringify(recipients);
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        keys.push(key);
      }
    }
    currentId = prior.retryOf;
  }
  return keys;
}

/** True when a retry would disclose to an operator set different from its prior disclosed attempt. */
export function retryChangesOperator(priorRecipientKeys, candidateRecipients) {
  if (!Array.isArray(priorRecipientKeys) || priorRecipientKeys.length === 0) return false;
  const normalized = normalizeRecipients(candidateRecipients);
  if (normalized.length === 0) return false;
  return priorRecipientKeys[0] !== JSON.stringify(normalized);
}
