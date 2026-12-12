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
