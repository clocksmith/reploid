/**
 * Which one computer an attempt went to, from the attempt's own evidence. An answered attempt names the verified
 * provider that answered; an attempt without a receipt (interrupted, failed) names the verified recipient its
 * disclosure was approved for, the computer it was sent to. A connection's pseudonym alone changes when it
 * reconnects, so it names no one. Staged, pooled, private-delegation and local attempts have no one computer: null.
 */
import { answeredProvider } from '../../ui/pool-home/execution-ribbon.js';

/** The verified identity of the one computer `attempt` was sent to (or answered on), or null when none is known. */
export function attemptRecipient(attempt) {
  const execution = attempt?.execution, model = attempt?.request?.model;
  if (!execution || model?.partition || model?.fleet || execution.privateDelegation) return null;
  if (execution.placement && execution.placement !== 'peer-whole-request') return null;
  const provider = answeredProvider(attempt);
  if (provider?.participantId) return provider.participantId;
  const authorization = attempt.authorization;
  // A whole-request disclosure approves one recipient; a staged pair or route approves several.
  if (!authorization || authorization.participantA || authorization.route) return null;
  return typeof authorization.recipientIdentity === 'string' && authorization.recipientIdentity ? authorization.recipientIdentity : null;
}

/** Every id that addresses that computer: its verified identity and the connections the attempt recorded for it. */
export function attemptComputerIds(attempt) {
  const provider = answeredProvider(attempt);
  return [attemptRecipient(attempt), provider?.participantId, provider?.computerId, provider?.connectionId].filter(Boolean);
}

/**
 * The attempt whose computer a Retry of `attempt` goes to: the attempt itself, or, when it reached no known computer
 * (a retry refused before anything was sent), the attempt it retried, so a second Retry stays where the first was pinned.
 */
export function retryOrigin(thread, attempt) {
  const seen = new Set();
  let current = attempt;
  while (current && !attemptRecipient(current) && !current.execution?.peerId && current.retryOf && !seen.has(current.id)) {
    seen.add(current.id);
    current = thread?.attempts?.find(item => item.id === current.retryOf) ?? null;
  }
  return current ?? attempt;
}

/**
 * The computer one attempt pins its conversation to, from the same evidence as attemptRecipient: this computer for an
 * attempt placed here, the one verified remote computer for a whole-request route, otherwise null (a split, pooled or
 * private-delegation route, or an attempt that reached no known computer).
 */
export function attemptPin(attempt) {
  const execution = attempt?.execution, model = attempt?.request?.model;
  if (!execution || model?.partition || model?.fleet || execution.privateDelegation) return null;
  if (execution.placement === 'local-webgpu') return { kind: 'local' };
  const recipient = attemptRecipient(attempt);
  return recipient ? { kind: 'remote', recipient } : null;
}

// An attempt counts for the pin only if it ran under the conversation's current computer choice and protection (as far
// as its record states them).
const underCurrentRoute = (thread, attempt) => {
  const { privacy, permissions } = attempt.request ?? {};
  return (privacy === undefined || JSON.stringify(privacy) === JSON.stringify(thread.privacy ?? null))
    && (permissions === undefined || (permissions.executionLocation ?? 'auto') === (thread.permissions?.executionLocation ?? 'auto')
      && permissions.sharingScope === thread.permissions?.sharingScope);
};

/**
 * The computer a conversation is pinned to (chat workspace `computerPin`): the stored pin, moved only by a later
 * attempt with pin evidence. Under pinned sends a later attempt can only reach the pinned computer, so the pin moves
 * only after the person asked another computer and approved it, or after a change of computer cleared it ('none').
 * A conversation saved before pins derives its pin from its latest qualifying attempt. Returns undefined when nothing
 * is pinned and nothing was stored.
 */
export function conversationPin(thread) {
  const attempts = thread?.attempts || [], stored = thread?.computerPin;
  const index = stored?.attemptId ? attempts.findIndex(attempt => attempt.id === stored.attemptId) : -1;
  const from = !stored || !stored.attemptId ? 0 : index < 0 ? attempts.length : index + 1;
  for (let at = attempts.length - 1; at >= from; at--) {
    const attempt = attempts[at];
    if (!underCurrentRoute(thread, attempt)) continue;
    const pin = attemptPin(attempt);
    if (pin) return { ...pin, attemptId: attempt.id };
  }
  return stored;
}
