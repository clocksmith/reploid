/**
 * The transcript of the selected thread as records, one per shown message: its text, the answer's activity and
 * measurements, the system note for an answer that did not finish, earlier attempts folded into their retry,
 * retrieved sources and the actions it offers. The same decisions the vanilla message list renders
 * (ui/pool-home/message-list.js, execution-activity.js), without markup.
 *
 * Each record is kept until its own message or attempt changes, so a streaming answer re-projects only itself and
 * the cost of an update does not grow with the length of the conversation or the number of threads.
 */
import answerBudget from '../../../../shared/config/chat-execution-policy.json' with { type: 'json' };
import { BROWSER_TAB_SEARCH_PROVIDER } from '../../config/browser-search-copy.js';
import { catalogContextLimit } from './context-budget.js';
import { canRetryAttempt, canRetryLongAnswer, isRetryableAttemptStatus } from '../../../../packages/reploid/src/chat/index.js';
import { toolActivitySummary } from '../../../../packages/reploid/src/agent/tools.js';
import { answerPrivacy, answerReaders, answerReceiptLines } from '../../ui/pool-home/privacy-controls.js';
import { computerLabel, computerName, isThisComputer, ownKeys } from '../../ui/pool-home/computer-labels.js';
import { serviceCreditOutcomeText } from '../../ui/pool-home/service-credit-text.js';
import { failureLabel, isDisconnectedAttempt, preAnswerRefusal } from '../../ui/pool-home/message-list.js';
import { projectExecutionActivity, projectSupplyLabel, supplyCaption } from '../../ui/pool-home/execution-activity.js';
import { answeredModel, answeredProvider } from '../../ui/pool-home/execution-ribbon.js';
import { attemptRecipient } from './attempt-computer.js';

const hasRoomForLongRetry = attempt => canRetryLongAnswer(attempt)
  && (catalogContextLimit(attempt?.request?.model) ?? Infinity) > answerBudget.defaultOutputTokens;
const PHASE_LABELS = Object.freeze({ preparing: 'Preparing', thinking: 'Thinking', writing: 'Writing' });
const ACTIVITY_LABELS = Object.freeze({
  queued: 'Waiting to run', loading: 'Loading model', executing: 'Starting generation', reconnecting: 'Reconnecting',
  preparing: 'Preparing', thinking: 'Generating answer', writing: 'Writing answer',
  completed: 'Answer complete', failed: 'Could not finish', cancelled: 'Stopped', interrupted: 'Interrupted'
});
const AUTHOR_STATUS = { queued: 'Waiting…', loading: 'Preparing…', executing: 'Working…', cancelling: 'Stopping…' };
const ACTIVE_ATTEMPT_STATUSES = new Set(['queued', 'loading', 'executing', 'cancelling']);

const observedPhaseOf = (active, status, execution, suppressed) => {
  if (!active || status === 'cancelling' || suppressed) return null;
  const phase = execution?.generationPhase;
  return typeof phase === 'string' && Object.hasOwn(PHASE_LABELS, phase) ? phase : null;
};

const privateActivityText = (view, phaseLabel) => {
  if (!view.execution?.privateDelegation || !view.nodes.length) return null;
  const role = view.split ? 'split across ' : view.status === 'executing' ? 'running on ' : 'assigned to ';
  const prefix = phaseLabel ? `${phaseLabel} · ` : '';
  return `${view.model} · ${prefix}${role}${view.nodes.map(node => node.label).join(' + ')}`;
};

/**
 * The attempt's thinking for display: its text, whether it is still arriving, and when it began
 * and how long it took from the observed phases. Null when the model sent none.
 */
function projectThinking(attempt, answered) {
  if (typeof attempt?.thinking !== 'string' || !attempt.thinking) return null;
  const history = attempt.activityHistory ?? [];
  const start = history.findIndex(event => event.kind === 'thinking');
  const next = start >= 0 ? history.slice(start + 1).find(event => event.kind !== 'thinking') : undefined;
  const active = !isRetryableAttemptStatus(attempt.status) && attempt.status !== 'completed';
  const streaming = active && !answered && attempt.execution?.generationPhase !== 'writing';
  return {
    text: attempt.thinking, streaming,
    since: start >= 0 && Number.isSafeInteger(attempt.createdAt) ? attempt.createdAt + history[start].elapsedMs : null,
    durationMs: start >= 0 && next ? next.elapsedMs - history[start].elapsedMs : null
  };
}

/** A cheap fingerprint of what a message's record depends on; never the attempt's request or history. */
function attemptSignature(attempt) {
  if (!attempt) return '';
  const execution = attempt.execution, retrieval = attempt.retrieval;
  return JSON.stringify([attempt.id, attempt.status, attempt.error ?? null, attempt.retryOf ?? null, attempt.createdAt ?? null, attempt.finishedAt ?? null,
    execution?.placement ?? null, execution?.peerId ?? null, execution?.generationPhase ?? null, execution?.delivery ?? null, execution?.stopReason ?? null, execution?.timing ?? null, execution?.completion?.generatedTokenCount ?? null,
    execution?.admission?.queuePosition ?? null, execution?.admission?.queuedCount ?? null, execution?.serviceCredit ?? null, execution?.stageGap ?? null,
    execution?.receipt?.route ?? null, attempt.authorization?.recipientIdentity ?? null, execution?.operationRoles?.provider?.participantId ?? null, execution?.operationRoles?.provider?.computerId ?? null, execution?.modelIdentity ?? null, execution?.executionReceipt?.modelIdentity ?? null, execution?.stepSummary?.count ?? null, execution?.steps?.length ?? null,
    retrieval?.outcome ?? null, retrieval?.partial ?? null, retrieval?.progress ?? null, retrieval?.sources?.length ?? null,
    attempt.provenance?.supply ?? null, attempt.activityHistory ?? null, attempt.thinking?.length ?? 0, hasRoomForLongRetry(attempt)]);
}

const refusalActivityLabel = { busy: 'Computer was busy', unavailable: 'Could not start', declined: 'Request declined' };
const describeActivityStatus = (view, phaseLabel, refusal) => refusalActivityLabel[refusal] || phaseLabel
  || (view.status === 'executing' ? 'Generating' : view.statusLabel);
function activityHistory(attempt, refusal) {
  return (attempt.activityHistory ?? []).filter(event => Object.hasOwn(ACTIVITY_LABELS, event.kind))
    .map(event => ({ text: event.kind === 'failed' && refusalActivityLabel[refusal] || ACTIVITY_LABELS[event.kind], elapsedMs: event.elapsedMs }));
}

/**
 * The one line under an answer that says who answered: "Answered by Teal Kingfisher · Inkling 2 Mini", or
 * "Answered on this computer · <model>". Names come from answeringNames; the four-character
 * code, speed and token counts stay in the answer's detail. Without a named computer it keeps the supply caption.
 * A reply that stopped without a receipt says where it was sent ("Sent to <computer> · <model>") when its
 * approved recipient is known, otherwise the model alone: it was never answered, so no supply is claimed.
 */
function answeredByLine(view, supplyText, model, state) {
  const readers = answerReaders(view.execution, state);
  const provider = view.split || view.execution?.privateDelegation ? null : answeredProvider(view.attempt);
  const local = isThisComputer(state, provider?.computerId, provider?.participantId)
    || (readers ? readers.local : view.local || supplyText === 'This computer');
  if (local) return ['Answered on this computer', model].filter(Boolean).join(' · ');
  const names = answeringNames(view, state);
  if (names.length) return [`Answered by ${names.join(' + ')}`, model].filter(Boolean).join(' · ');
  if (!view.active && view.attempt && view.attempt.status !== 'completed' && !view.execution?.receipt) {
    const sentTo = sentToName(view.attempt, state);
    return [sentTo ? `Sent to ${sentTo}` : '', model].filter(Boolean).join(' · ');
  }
  return [model, supplyText].filter(Boolean).join(' · ');
}

/** The name of the one computer an attempt without an answer was sent to: its approved, verified recipient. */
export function sentToName(attempt, state) {
  if (preAnswerRefusal(attempt) === 'declined') return '';
  const identity = attemptRecipient(attempt);
  return identity ? computerName(computerLabel(state, identity)) : '';
}

/**
 * The names of the computers that answered, without their codes, from evidence that names a stable computer: the
 * receipt, the verified provider, or a private delegation's own names. A connection's pseudonym alone changes when it
 * reconnects, so it names no one (empty).
 */
export function answeringNames(view, state) {
  const readers = answerReaders(view.execution, state);
  const provider = answeredProvider(view.attempt);
  const verified = provider?.computerId || provider?.participantId;
  if (view.execution?.privateDelegation) return [...new Set(view.nodes.map(node => computerName(node.label)))];
  // A whole-request receipt lists every computer allowed to answer; only the verified provider did.
  if (verified && !view.split) return [computerName(computerLabel(state, verified))];
  if (readers && !readers.local && (view.split || readers.names.length === 1)) return [...new Set(readers.names.map(computerName))];
  return [];
}

/** The answer's detail lines: its receipt, then its measured speed, tokens and time. */
function answerDetails(attempt, measurements, state) {
  const measured = (measurements || []).filter(item => item.metric !== 'privacy' && item.text).map(item => item.text);
  return [...answerReceiptLines(attempt?.execution, state), ...measured];
}

/** The answer's activity line, as the vanilla execution-activity trigger states it. */
function projectActivity(state, refusal) {
  const view = projectExecutionActivity(state), supply = projectSupplyLabel(view.attempt);
  const retrieval = view.attempt?.retrieval, progress = retrieval?.progress;
  // While the model is being asked to call search ('call'), its own phase is the activity; nothing is searching yet.
  const searching = view.attempt?.searchPermission?.searchProvider === BROWSER_TAB_SEARCH_PROVIDER ? 'Searching Wikipedia…' : 'Searching the web…';
  const toolStatus = view.active && retrieval?.outcome === 'pending' && progress?.stage !== 'call'
    ? progress?.stage === 'extraction' ? `Reading search results · ${progress.completed} of ${progress.total} pages`
      : progress?.stage === 'context' ? 'Preparing search results…' : searching
    : '';
  const hidden = !view.attempt || !view.active && !toolStatus && !view.nodes.length && !supply.answer && !view.attempt.error && !view.execution?.timing && !view.attempt.activityHistory?.length;
  if (hidden) return null;
  const admission = view.execution?.admission;
  const queueLabel = view.status === 'queued' && Number.isSafeInteger(admission?.queuePosition) && admission.queuePosition > 0
    && Number.isSafeInteger(admission?.queuedCount) && admission.queuedCount >= admission.queuePosition
    ? `Queued · ${admission.queuePosition} of ${admission.queuedCount}` : null;
  // A reconnecting attempt says so instead of its last generation phase; its text so far stays.
  const phase = ['reconnecting', 'retrying'].includes(view.status) ? null : observedPhaseOf(view.active, view.status, view.execution, Boolean(toolStatus || queueLabel));
  const phaseLabel = phase ? PHASE_LABELS[phase] : null;
  const statusText = describeActivityStatus(view, phaseLabel, refusal);
  const summary = [toolStatus || queueLabel || statusText,
    ...(view.nodes.length ? [`${view.computerCount} computer${view.computerCount === 1 ? '' : 's'}`] : []),
    ...(view.split ? ['Partitioned'] : []), ...(supply.answer ? [supply.answer] : [])].join(' · ');
  const supplyText = supplyCaption(view, supply);
  // The model named on the answer is the one its execution evidence names (answeredModel), not the conversation's.
  const model = view.model || (supplyText ? answeredModel(state, view.thread, view.attempt).name : '');
  const readable = answeredByLine(view, supplyText, model, state);
  const activeText = toolStatus || queueLabel || privateActivityText(view, phaseLabel) || statusText;
  const history = activityHistory(view.attempt, refusal);
  return {
    history, durationMs: !view.active && Number.isFinite(view.attempt.finishedAt) && Number.isFinite(view.attempt.createdAt)
      ? Math.max(0, view.attempt.finishedAt - view.attempt.createdAt) : null,
    active: view.active, stopDisabled: view.status === 'cancelling', phase, summary, label: `${summary}. Execution details`,
    title: summary + (view.nodes.length ? '\n' + view.nodes.map(node => node.label).join(' → ') : '') + (view.attempt.error ? '\n' + view.attempt.error : '') + '\nClick to inspect',
    icon: view.active ? null : toolStatus ? 'search' : view.local ? 'device' : view.nodes.length ? 'peers' : 'activity',
    count: view.computerCount || null, readable, activeText: view.active ? activeText : ''
  };
}

/** What one attempt is doing now, or who answered it, in the words its own conversation uses. */
export function attemptLine(state, thread, attempt) {
  const activity = projectActivity({ ...state, activeThread: { ...thread, attempts: [attempt] } });
  return { active: activity?.activeText ?? '', answered: activity?.readable ?? '' };
}

/** The four measurement slots beneath an answer: privacy, speed, tokens and time. An unrecorded one is empty. */
function projectMeasurements(thread, attempt, state) {
  const execution = attempt?.execution, timing = execution?.timing;
  const tokens = timing?.generatedTokenCount ?? execution?.completion?.generatedTokenCount;
  const view = projectExecutionActivity({ ...state, activeThread: { ...thread, attempts: attempt ? [attempt] : [] } });
  // The receipt is written when the answer settles; until then the slot stays empty rather than reading as a failure.
  const pending = !execution?.receipt && ['approval', 'queued', 'executing', 'cancelling'].includes(attempt?.status);
  const [privacy, privacyDetail, exposure] = pending ? ['', null, 'device'] : answerPrivacy(execution, state);
  // A shield only where the receipt shows the content stayed on this computer; an eye where another computer read it.
  const privacyIcon = { device: 'privacy', readers: 'exposed', unrecorded: 'help' }[exposure];
  const counted = Number.isSafeInteger(tokens) && tokens >= 0, timed = Number.isFinite(timing?.totalMs) && timing.totalMs > 0;
  return [
    { metric: 'privacy', icon: privacyIcon, text: privacy, title: privacyDetail },
    { metric: 'activity', icon: 'activity', text: view.averageSpeed === null ? '' : `${view.averageSpeed.toFixed(1)} tok/s`,
      title: view.averageSpeed === null ? null : 'Generation average including prompt processing; excludes queue and model loading' },
    { metric: 'tokens', icon: 'tokens', text: counted ? `${tokens} ${tokens === 1 ? 'token' : 'tokens'}` : '', title: counted ? `${tokens} generated tokens` : null },
    { metric: 'clock', icon: 'clock', text: timed ? `${(timing.totalMs / 1000).toFixed(1)} s` : '', title: timed ? 'Generation time including prompt processing' : null }
  ];
}

function collectCollapsedAttempts(thread, attempts) {
  const retried = new Set(thread.attempts.map(attempt => attempt.retryOf).filter(Boolean));
  // A completed synthesis recovery replaces its failed/interrupted partial predecessor(s) in the visible
  // transcript so the person sees one completed answer with citations, while history retains every attempt.
  const recovered = new Set();
  for (const attempt of thread.attempts) {
    if (attempt.status !== 'completed' || attempt.recovery?.kind !== 'synthesis-from-sources') continue;
    let ancestor = attempt.retryOf;
    const seen = new Set([attempt.id]);
    while (ancestor && !seen.has(ancestor)) {
      seen.add(ancestor);
      const prior = attempts.get(ancestor);
      if (!prior || !['failed', 'interrupted'].includes(prior.status)) break;
      recovered.add(ancestor);
      ancestor = prior.retryOf;
    }
  }
  return new Set(thread.messages.filter(message => message.role === 'assistant'
    && (recovered.has(message.attemptId)
      || retried.has(message.attemptId) && isRetryableAttemptStatus(attempts.get(message.attemptId)?.status) && !message.content))
    .map(message => message.attemptId));
}

function buildTailSignature(message, attempt, earlierSignature, retryable, usable, docsJson, recovery = null, retryTarget = null) {
  return [message.content, attemptSignature(attempt), attempt?.toolCall?.activity?.sequence,
    earlierSignature, retryable, usable, message.role, docsJson, recoverySignature(retryable, usable, recovery),
    targetSignature(retryable, attempt, retryTarget)].join('\u0000');
}

// The offline computer a row's Retry would go to: only on the latest retryable attempt it names.
const targetOf = (retryable, attempt, retryTarget) => retryable && retryTarget && retryTarget.attemptId === attempt?.id ? retryTarget : null;
function targetSignature(retryable, attempt, retryTarget) {
  const target = targetOf(retryable, attempt, retryTarget);
  return target ? [target.note, target.others === true, target.action?.label ?? '', target.action?.pending === true, target.reviewModelLabel ?? ''].join('\u0001') : '';
}
// The recovery a row carries: only where Retry is offered and cannot run now.
const carriesRecovery = (retryable, usable, recovery) => retryable && !usable && !!recovery;
function recoverySignature(retryable, usable, recovery) {
  if (!carriesRecovery(retryable, usable, recovery)) return '';
  const action = recovery.action;
  return [recovery.note, action?.kind ?? '', action?.label ?? '', action?.pending === true].join('\u0001');
}

function hasSameArrayEnds(items, count, first, prevLast) {
  return items.length === count && (count < 2 || items[0] === first && items[count - 2] === prevLast);
}

function hasMatchingStreamingPrefix(last, thread, usable, busy, getSources) {
  if (!last || thread.id !== last.threadId || (thread.closed === true) !== last.closed) return false;
  if (usable !== last.usable || busy !== last.busy || getSources !== last.getSources) return false;
  if (last.messageCount < 1 || last.attemptCount < 1) return false;
  return last.tailRowIndex >= 0 && last.tailRowIndex === last.rows.length - 1
    && ACTIVE_ATTEMPT_STATUSES.has(last.tailAttemptStatus)
    && hasSameArrayEnds(thread.messages, last.messageCount, last.firstMessage, last.prevLastMessage)
    && hasSameArrayEnds(thread.attempts, last.attemptCount, last.firstAttempt, last.prevLastAttempt);
}

function hasMatchingStreamingTail(last, thread) {
  const tailMessage = thread.messages[last.messageCount - 1];
  const tailAttempt = thread.attempts[last.attemptCount - 1];
  if (!tailMessage || !tailAttempt || tailMessage.role !== 'assistant') return false;
  const tailId = tailMessage.id || `message-${last.messageCount - 1}`;
  return tailId === last.tailMessageId
    && tailMessage.attemptId === last.tailAttemptId
    && tailAttempt.id === last.tailAttemptId
    && ACTIVE_ATTEMPT_STATUSES.has(tailAttempt.status)
    && tailAttempt.retryOf === last.tailRetryOf;
}

function canUseStreamingTail(last, thread, usable, busy, getSources) {
  return hasMatchingStreamingPrefix(last, thread, usable, busy, getSources)
    && hasMatchingStreamingTail(last, thread);
}

function tryStreamingTailUpdate({ last, thread, usable, busy, state, getSources, cache, onProject }) {
  if (!canUseStreamingTail(last, thread, usable, busy, getSources)) return null;
  const tailMessage = thread.messages[last.messageCount - 1];
  const tailAttempt = thread.attempts[last.attemptCount - 1];
  const tailSignature = buildTailSignature(
    tailMessage, tailAttempt, last.tailEarlierSignature, false, usable, last.tailDocumentTargetsJson
  );
  if (tailSignature === last.tailSignature) {
    last.tailAttemptStatus = tailAttempt.status;
    return last.rows;
  }
  const row = projectRow({
    thread, message: tailMessage, id: last.tailMessageId, attempt: tailAttempt,
    earlier: last.tailEarlier, retryable: false, usable, state, getSources,
    documentTargets: last.tailDocumentTargets
  });
  onProject?.(last.tailMessageId);
  cache.set(last.tailMessageId, { signature: tailSignature, row });
  const nextRows = last.rows.slice();
  nextRows[last.tailRowIndex] = row;
  last.tailAttemptStatus = tailAttempt.status;
  last.tailSignature = tailSignature;
  last.rows = nextRows;
  return nextRows;
}

const guestHost = state => state.guestAccess?.hostParticipantId;
function declinedGuestRequest(refusal, state, attempt) {
  const host = guestHost(state);
  return refusal === 'declined' && !!host && host === attemptRecipient(attempt);
}

/** `onProject` is told each time a message record is built, for tests that bound the work per update. */
export function createTranscript({ onProject = null } = {}) {
  let owner = null, cache = new Map(), last = null;
  return {
    /**
     * Records for `thread`'s messages; `usable` and `busy` decide whether Retry is offered and enabled.
     * `recovery` is why the conversation cannot be answered now and the way on (`{ note, action }`); the row whose
     * Retry cannot run carries it, so the failed turn is the one place that says what to do next.
     */
    update(thread, { usable, busy, state, getSources = null, recovery = null, retryTarget = null }) {
      // Rows name this computer's own answers, so they are built again when its keys become known.
      const nextOwner = [thread?.id ?? '', guestHost(state), ...ownKeys(state)].join('\u0000');
      if (nextOwner !== owner) { owner = nextOwner; cache = new Map(); last = null; }
      if (!thread) return [];
      const fastRows = tryStreamingTailUpdate({ last, thread, usable, busy, state, getSources, cache, onProject });
      if (fastRows) return fastRows;
      const attempts = new Map(thread.attempts.map(attempt => [attempt.id, attempt]));
      const collapsed = collectCollapsedAttempts(thread, attempts);
      const next = new Map(), rows = [];
      // A supplied document's passages stay linkable from the answers that follow the question that supplied it.
      let documentTargets = [], tailState = null;
      const messageCount = thread.messages.length, attemptCount = thread.attempts.length;
      const lastAttempt = attemptCount ? thread.attempts[attemptCount - 1] : null;
      for (const [index, message] of thread.messages.entries()) {
        if (message.role === 'system' || message.role === 'assistant' && collapsed.has(message.attemptId)) continue;
        const id = message.id || `message-${index}`;
        const attempt = attempts.get(message.attemptId);
        const earlier = [], visited = new Set();
        let ancestor = attempt?.retryOf;
        while (collapsed.has(ancestor) && !visited.has(ancestor)) { visited.add(ancestor); earlier.unshift(attempts.get(ancestor)); ancestor = attempts.get(ancestor)?.retryOf; }
        const retryable = message.role === 'assistant' && canRetryAttempt(thread, attempt?.id, { busy });
        const earlierSignature = earlier.map(attemptSignature).join('|');
        const docsJson = message.role === 'assistant' ? JSON.stringify(documentTargets) : '';
        const signature = buildTailSignature(message, attempt, earlierSignature, retryable, usable, docsJson, recovery, retryTarget);
        const previous = cache.get(id);
        let row;
        if (previous?.signature === signature) { next.set(id, previous); row = previous.row; }
        else {
          row = projectRow({ thread, message, id, attempt, earlier, retryable, usable, recovery, retryTarget, state, getSources, documentTargets });
          onProject?.(id);
          next.set(id, { signature, row });
        }
        rows.push(row);
        if (index === messageCount - 1 && message.role === 'assistant' && attempt && attempt === lastAttempt && ACTIVE_ATTEMPT_STATUSES.has(attempt.status)) {
          tailState = {
            threadId: thread.id, closed: thread.closed === true, usable, busy, getSources, messageCount, attemptCount,
            firstMessage: thread.messages[0], prevLastMessage: messageCount >= 2 ? thread.messages[messageCount - 2] : null,
            firstAttempt: thread.attempts[0], prevLastAttempt: attemptCount >= 2 ? thread.attempts[attemptCount - 2] : null,
            rows, tailRowIndex: rows.length - 1, tailMessageId: id, tailAttemptId: attempt.id,
            tailAttemptStatus: attempt.status, tailRetryOf: attempt.retryOf, tailEarlier: earlier,
            tailEarlierSignature: earlierSignature, tailDocumentTargets: documentTargets,
            tailDocumentTargetsJson: docsJson, tailSignature: signature
          };
        }
        if (row.role === 'user' && row.documents) documentTargets = row.markdownTargets;
      }
      cache = next;
      last = tailState;
      return rows;
    }
  };
}

function withAnswerDetails(activity, attempt, measurements, state, failed, refusal) {
  if (!activity || activity.active) return activity;
  const details = answerDetails(attempt, measurements, state);
  if (failed && activity.readable) details.unshift(activity.readable);
  if (failed && !refusal && (isDisconnectedAttempt(attempt) || attempt.execution?.stageGap)) details.push('Nothing was resent.');
  return { ...activity, details };
}

function projectRow({ thread, message, id, attempt, earlier, retryable, usable, recovery = null, retryTarget = null, state, getSources, documentTargets = [] }) {
  const user = message.role === 'user';
  const source = user ? getSources?.(message.content) : null;
  const targets = [];
  const documents = source ? source.documents.map(document => ({ name: document.name, passages: document.passages.map(passage => {
    const anchor = `source-${message.id}-${passage.id.replace(':', '-')}`; targets.push([passage.id, anchor]);
    return { id: passage.id, anchor, text: passage.text };
  }) })) : null;
  const sources = !user && attempt?.retrieval?.outcome === 'retrieved' ? attempt.retrieval.sources : [];
  const anchor = number => `source-${message.id}-${number}`;
  const failed = !user && attempt && isRetryableAttemptStatus(attempt.status);
  const retrieval = attempt?.retrieval;
  const toolRow = user ? null : attempt?.toolCall?.activity;
  const toolActivity = toolRow ? { id: toolRow.activityId, summary: toolActivitySummary(toolRow),
    reused: attempt.recovery?.kind === 'synthesis-from-sources' } : null;
  const hasOutput = Boolean(message.content.trim());
  const refusal = preAnswerRefusal(attempt, hasOutput);
  let systemText = failed ? failureLabel(attempt, { retryReady: retryable && usable, hasOutput,
    guest: declinedGuestRequest(refusal, state, attempt) }) : '';
  if (!failed && retrieval?.partial) systemText = `Using ${retrieval.sources.length} retrieved source${retrieval.sources.length === 1 ? '' : 's'}. Some pages were unavailable.`;
  const projected = user ? null : projectActivity({ ...state, activeThread: { ...thread, attempts: attempt ? [attempt] : [] } }, refusal);
  const measurements = user || !message.content ? null : projectMeasurements(thread, attempt, state);
  const activity = withAnswerDetails(projected, attempt, measurements, state, failed, refusal);
  const interrupted = !user && attempt?.status === 'interrupted';
  const target = user ? null : targetOf(retryable, attempt, retryTarget);
  const observedPhase = attempt ? observedPhaseOf(!isRetryableAttemptStatus(attempt.status) && attempt.status !== 'completed', attempt.status, attempt.execution, false) : null;
  const fallbackStatus = observedPhase ? `${PHASE_LABELS[observedPhase]}…` : AUTHOR_STATUS[attempt?.status] || '';
  const authorStatus = user || message.content || activity || systemText ? '' : fallbackStatus;
  return Object.freeze({
    id, role: user ? 'user' : 'assistant', attemptId: attempt?.id ?? null,
    content: message.content, question: source ? source.question : null, documents,
    markdownTargets: sources.length ? sources.map(item => [String(item.number), anchor(item.number)]) : user ? targets : documentTargets,
    authorStatus, systemText, systemOnly: !user && !message.content,
    // A non-answer is a chat state, not a message from a System persona.
    systemPlain: Boolean(failed),
    measurements,
    activity, toolActivity,
    creditSummary: user || !attempt?.execution?.serviceCredit || typeof attempt.execution.serviceCredit.settledAt !== 'number'
      ? null
      : serviceCreditOutcomeText(attempt.execution.serviceCredit),
    thinking: user ? null : projectThinking(attempt, message.content !== ''),
    previousAttempts: earlier.map(item => failureLabel(item)),
    sources: sources.map(item => ({ number: item.number, title: item.title, url: item.url, anchor: anchor(item.number) })),
    // A Retry goes to the computer this reply was sent to; while that one is offline it cannot run here.
    retry: retryable ? { attemptId: attempt.id, disabled: !usable || !!target, ...(hasRoomForLongRetry(attempt) ? { longAnswer: true } : {}) } : null,
    // Why Retry cannot run and the way on, in place of a Retry that would do nothing. An offline computer is named,
    // with Retry (reconnect) and, as a separate choice, another computer that serves the model; never re-routed unasked.
    recovery: target ? Object.freeze({ note: target.note, action: Object.freeze({ ...target.action }),
      alternative: target.others ? Object.freeze({ attemptId: attempt.id, label: 'Ask another computer' }) : null,
      ...(target.reviewModelLabel ? { reviewModelLabel: target.reviewModelLabel } : {}) })
      : carriesRecovery(retryable, usable, recovery)
        ? Object.freeze({ note: recovery.note, action: recovery.action ? Object.freeze({ ...recovery.action }) : null }) : null,
    copy: !!message.content,
    // A stop the person asked for is not an error to copy; the partial answer keeps its own Copy.
    // An interrupted reply has nothing to report beyond its line; the partial answer keeps its own Copy.
    error: attempt?.error && failed && !interrupted && attempt.error !== 'Response stopped' ? attempt.error : null
  });
}
