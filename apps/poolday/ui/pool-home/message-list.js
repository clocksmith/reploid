import { BROWSER_TAB_SEARCH_PROVIDER } from '../../config/browser-search-copy.js';
import { lostStageText } from './stage-gap.js';
import { OUTPUT_LIMIT_STOP_REASONS } from '../../../../packages/reploid/src/chat/index.js';

const outputLimit = 'Reached the output limit. The answer may be incomplete.';
const peerTimeout = 'The computer timed out.';
const limitLabels = new Map([
  ...OUTPUT_LIMIT_STOP_REASONS.map(reason => [reason, outputLimit]),
  ['context-limit', 'Reached the context limit. The answer may be incomplete.']
]);
const timeoutLabels = new Map([
  ['Peer execution did not start before the queue deadline', 'Timed out waiting for the shared computer to start.'],
  ['No peer receipt returned before the post-start receipt deadline', peerTimeout],
  ['Timed out waiting for remote host slot response', peerTimeout],
  ['Remote job deadline exceeded', peerTimeout]
]);

// An unsettled dispatched answer keeps its hold; say how much, since the ledger settles it later.
function heldNote(attempt) {
  const credit = attempt.execution?.serviceCredit;
  return credit && typeof credit.settledAt !== 'number' && Number.isSafeInteger(credit.heldCredits) && credit.heldCredits > 0
    ? ` ${credit.heldCredits.toLocaleString()} service credits stay held until this answer is settled; Computers, Service credits shows the outcome.` : '';
}

/**
 * Why an attempt did not finish, as the transcript states it. Guidance that names Retry is added only with
 * `retryReady`, which the transcript sets on the one row whose Retry can run now; a row whose Retry cannot run
 * carries its own recovery note instead, and an earlier attempt states the failure alone.
 */
export const isDisconnectedAttempt = attempt => /disconnect|peer.*lost|contributor.*lost|no longer ready|Failed to send swarm|connection to this computer changed/i.test(attempt.error || '');

export function failureLabel(attempt, { retryReady = false, hasOutput = false, guest = false } = {}) {
  // The paired host's ledger refused before any hold or disclosure (server/fleet/credits.js).
  const error = attempt.error || '';
  const short = error.match(/not enough service credits\. This answer can cost up to (\d+) and (\d+) can be spent now/);
  if (short) return `Not sent. Not enough service credits: this answer can cost up to ${short[1]} and your account can spend ${short[2]} now. Serving answers for others earns more.`;
  const unfinished = error.match(/Service-credit admission limit reached: (\d+) unfinished answers/);
  if (unfinished) return `Not sent. ${unfinished[1]} answers on this account are still unfinished. Try again when one settles.`;
  const detail = attempt.status === 'failed'
    ? limitLabels.get(attempt.execution?.stopReason) ?? timeoutLabels.get(attempt.error)
    : null;
  return (detail ? detail + (hasOutput && timeoutLabels.has(attempt.error) ? ' Partial answer unverified.' : '')
    : failureReason(attempt, retryReady, hasOutput, guest)) + heldNote(attempt);
}

/** Explicit admission failures are not proof that an answer started. */
export function preAnswerRefusal(attempt, hasOutput = false) {
  if (hasOutput || attempt?.status !== 'failed') return null;
  if (attempt.error === 'The provider declined this request. The prompt was not sent.') return 'declined';
  if (attempt.error === 'Provider is busy') return 'busy';
  if (attempt.error === 'Selected contributor is no longer ready; retry requires new placement') return 'unavailable';
  return null;
}

// The Retry button sits beside these lines, so none of them repeats it.
function earlyFailureReason(attempt, hasOutput, guest) {
  if (attempt.status === 'cancelled') {
    return hasOutput ? 'Stopped. Your partial answer is saved.' : 'Stopped before any answer appeared.';
  }
  const refusal = preAnswerRefusal(attempt, hasOutput);
  // A host can refuse for several reasons. Its admission reply does not establish which one.
  if (refusal === 'declined') return guest
    ? 'The host declined this request. Your guest link may have expired, been revoked or reached its limit. Ask the host for a new link.'
    : 'The computer declined this request.';
  if (refusal === 'busy') return 'The computer is busy.';
  if (refusal === 'unavailable') return 'The computer couldn’t start.';
  return null;
}
// The workspace marks an unfinished attempt interrupted when it loads a saved conversation (packages/reploid/src/chat/workspace.js).
const INTERRUPTED_CAUSES = new Map([
  ['Connection interrupted. Retry starts a new attempt.', 'The reply stopped when the page reloaded.'],
  ['Imported unfinished. Retry starts a new attempt.', 'The reply was unfinished when this conversation was exported.']
]);
const interruptedCause = attempt => INTERRUPTED_CAUSES.get(attempt.error) ?? 'The reply stopped.';
const disconnectedCopy = (hasOutput, cause) => (cause || 'Connection lost.') + (hasOutput ? ' Partial answer unverified.' : '');
function failureReason(attempt, retryReady, hasOutput, guest) {
  const early = earlyFailureReason(attempt, hasOutput, guest), lostStage = lostStageText(attempt.execution?.stageGap);
  if (early) return early;
  if (attempt.retrieval?.error?.code === 'timeout' || /retrieval exceeded its time limit/i.test(attempt.error || '')) {
    const stage = attempt.retrieval?.error?.stage;
    const search = attempt.searchPermission?.searchProvider === BROWSER_TAB_SEARCH_PROVIDER ? 'Wikipedia search' : 'Web search';
    const action = stage === 'search' ? search : stage === 'extraction' ? 'Reading search results' : 'Source retrieval';
    const limit = attempt.retrieval?.limits?.timeoutMs;
    return `${action} timed out${Number.isFinite(limit) ? ` after ${limit / 1000} seconds` : ''}. No model answer was generated.`;
  }
  // A disconnect is named as one whatever it interrupted; the retrieval branch below would quote the raw error.
  if (isDisconnectedAttempt(attempt)) {
    // The visible record, not the current host roster, decides whether there is partial text.
    return disconnectedCopy(hasOutput, lostStage);
  }
  if (attempt.retrieval?.outcome === 'failed' || /^Could not retrieve sources:/i.test(attempt.error || '')) {
    return `${attempt.error || 'Source retrieval failed.'} No model answer was generated.`;
  }
  if (attempt.error === 'This browser couldn’t verify this computer’s identity.') return attempt.error;
  if (attempt.error === 'Disclosure declined') return 'Not sent. You declined sharing this request.';
  // The host refuses to send to a different place than the one approved (host/chat-session.js runConversationRequest).
  if (attempt.error === 'Execution placement changed. Retry starts a new authorized attempt.') return 'Not sent. The computer that would answer changed.';
  // A retry pinned to the computer its reply was sent to refuses another (mesh/peer-generation.js pinnedProvider).
  if (/^The computer that started this answer( \(.+\))? is not available\./.test(attempt.error || '')
    || /^This route cannot reach the computer that started this answer\./.test(attempt.error || '')) return 'Not sent. That computer is offline.';
  if (attempt.error === 'The model reached its answer limit before producing visible text.') {
    return 'The model ran out of room before writing an answer. Try a shorter prompt or choose another model.';
  }
  if (attempt.error === 'The model returned no visible answer.') return `The model did not write an answer.${retryReady ? ' Retry or choose another model.' : ''}`;
  if (attempt.error === 'The answer exceeded the text size limit.') return 'The answer was too long to display. Ask for a shorter answer.';
  if (/exceeds model context limit/.test(attempt.error || '')) {
    const alone = attempt.request?.messages?.filter(message => message.role === 'user').length === 1;
    return alone ? 'This message is too long for this model. Shorten it, or choose another model.'
      : 'This chat is too long for this model. Start a new chat, or choose another model.';
  }
  if (/memory|allocation|resource.*exhaust|budget/i.test(attempt.error || '')) return 'This answer exceeded the available resources.';
  if (/quoted terms were not accepted/i.test(attempt.error || '')) return 'Not sent. The quote is above your spending limit, or no limit is set (Settings, Credits).';
  if (/Community Access (is not available|refused)/i.test(attempt.error || '')) return 'Not sent. Community Access cannot take this answer now.';
  if (/acknowledgments are overdue/i.test(attempt.error || '')) return 'Stopped. This computer did not confirm the received output in time; only confirmed output is charged.';
  if (/quoted (first-output )?deadline passed/i.test(attempt.error || '')) return 'Stopped at the quoted deadline.';
  if (attempt.status === 'interrupted') return interruptedCause(attempt);
  return lostStage ? disconnectedCopy(hasOutput, lostStage) : 'This answer could not finish.';
}
