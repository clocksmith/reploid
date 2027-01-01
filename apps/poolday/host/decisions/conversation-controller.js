/**
 * The conversation workspace without markup: drafts, the "Answer on" choice, "Who can read it", the queued Send,
 * the reviewed download, threads and the transcript, as one snapshot plus the commands that change them. It is the
 * former vanilla workspace binding with the DOM taken out, so every decision is
 * the one the vanilla page made: it calls the same decision functions and keeps the same state. The session
 * (host/chat-session.js) owns threads, execution, admission and settlement; this owns only what the person has
 * staged on the page.
 *
 * Cost per notification grows with the active thread's new output, not with how many threads exist: the thread
 * list projects a few fields per thread, and each message keeps its projection until its own record changes.
 */
import { canRecoverSynthesis, createExecutionPolicy } from '../../../../packages/reploid/src/chat/index.js';
import { askedWebSearch, webSearchTopic } from '../../../../packages/reploid/src/retrieval/index.js';
import { WEB_SETTINGS } from '../../config/web-settings.js';
import { describeCircleHost, parseCircleInviteUrl } from '../circle-invites.js';
import { allowsOpenPlaintext, namedPrivacyPreset } from '../../ui/pool-home/privacy-controls.js';
import { startingLocalModel } from '../../ui/pool-home/choice-availability.js';
import { computerLabel, computerName, withComputerLabels } from '../../ui/pool-home/computer-labels.js';
import { projectExecutionRibbon } from '../../ui/pool-home/execution-ribbon.js';
import { splitConnectingText, splitGap, stageGapSentence, stagePreparing } from '../../ui/pool-home/stage-gap.js';
import {
  hasBrowserModelOrigin, isDownloadableBaseModel, modelExecutionState, modelVariantLabel, unavailableModelChoice, modelFacts
} from '../../ui/components/model-select.js';
import { createTextAttachmentReader } from '../../ui/components/attachments.js';
import { routeAlternatives } from '../../ui/pool-home/route-alternatives.js';
import { webSearchRecipient } from '../../ui/pool-home/web-search-settings.js';
import {
  canDownloadModelHere, contributorBlock, describeAnswerChoice, localFitText, locationForModel, modelForLocation, readySplitModels,
  recoverySharedModel, splitOffer
} from '../../ui/pool-home/conversation-model-picker.js';
import { adapterAvailability, adapterEvidence, describeModelChoice } from '../../ui/pool-home/model-adapters.js';
import { ADAPTER_GUIDE_URL, projectModelRoutes } from '../../ui/pool-home/model-providers.js';
import { answerChoiceOf, findAnswerChoice, readAnswerChoice, writeAnswerChoice } from '../../ui/pool-home/answer-choice.js';
import { localOutputTokenUsage, reportedOutputTokenUsage } from './computer-token-usage.js';
import { projectModelChoices } from './model-choices.js';
import { promptDisclosure, promptExposure } from './prompt-disclosure.js';
import { FEATURED_CHAT_MODEL_FAMILIES, featuredChatModelRank, modelKey, preparingStatus, reachableNow, selectableStatus, servesPublicAnswers, storedHere, localBindingLimitMessage } from './model-state.js';
import { answeringNames, createTranscript, sentToName } from './transcript.js';
import { attemptComputerIds, attemptPin, conversationPin } from './attempt-computer.js';
import { createDownloadDialog } from './download-dialog.js';

import { createThreadList } from './threads.js';
import { createPrivacyDialog } from './privacy-dialog.js';
import { createRemoteApproval, remotePermissionView } from './remote-approval.js';
import { creditCapText } from '../../ui/pool-home/service-credit-text.js';
import { selectAvailableChatModel } from '../chat-view.js';
import { createSendIntentStore } from '../send-intents.js';

export { relativeTime } from './threads.js';
export { creditCapText };
import workProfile from '../../../../shared/config/work-profile.json' with { type: 'json' };
import { modelReleaseMismatch } from '../../../../shared/config/model-release.js';

const busyAcquisition = state => state.acquisition?.phase === 'downloading';
const modelIdentity = model => JSON.stringify([modelKey(model), model?.identity, (model?.adapters || []).map(adapter => adapter.identity)]);
const matchesModelSelection = (model, key, pinned) => modelKey(model) === key
  && (!pinned?.identity || modelIdentity(model) === modelIdentity(pinned));
const findModelSelection = (models, key, pinned) => models?.find(model => matchesModelSelection(model, key, pinned));
const selectable = model => selectableStatus(model.availability);
/**
 * How Ask names this computer's paired desktop. The desktop's own name (its pairing `hostLabel`) is private to its owner
 * and stays in device management (decisions/computers.js); Ask, its disclosures and its route offers say only this.
 */
export const OWN_DESKTOP = 'your desktop';
const OWN_DESKTOP_TITLE = 'Your desktop';

/** Up to `count` distinct prompts drawn at random from `prompts` (a partial Fisher-Yates shuffle over a copy). */
export function pickStartingPrompts(prompts, random = Math.random, count = 3) {
  const pool = [...new Set((prompts || []).filter(text => typeof text === 'string' && text.trim()))];
  const draw = () => Math.max(0, Math.min(0.999999999, Number(random()) || 0));
  const picked = [];
  for (let i = 0; i < Math.min(count, pool.length); i++) {
    const j = i + Math.floor(draw() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
    picked.push(pool[i]);
  }
  return picked;
}

// One recommendation, one writing task and one question. The visible chip is the entire editable draft.
const starterGroups = [
  ['Pick 3 sci-fi movies.', 'Pick 3 mystery shows.', 'Suggest 3 heist films.'],
  ['Write a sitcom scene.', 'Pitch a spy movie.', 'Write a film trailer.'],
  ['How do films fake rain?', 'How do movie stunts work?', 'How is film music made?']
];

function readyPublicSelection(model) {
  return !!model && servesPublicAnswers(model) && model.networkAvailability === 'ready' && reachableNow(model);
}

function readyBaseModel(model, local) {
  if (model.adapters?.length || model.fleet || model.partition) return false;
  return local ? modelExecutionState(model, 'local').status === 'ready'
    : readyPublicSelection(model);
}

// Count distinct ready base models on the current route. A public offer says nothing about
// capacity on a paired or restricted computer. Only a settled, empty public search reports zero.
function readyModelCount(models, route, privacy, { startingHidden, statusHidden, nextAction, acquisitionText, errorText }) {
  if (startingHidden || !statusHidden || nextAction || acquisitionText || errorText || privacy.computation !== 'plaintext') return null;
  if (route.destination === 'contributors' && route.status === 'unavailable') {
    return models.some(servesPublicAnswers) ? null : 0;
  }
  if (route.status !== 'ready' || !['device', 'contributors'].includes(route.destination)) return null;
  const local = route.destination === 'device';
  const ready = new Set();
  for (const model of models) if (readyBaseModel(model, local)) ready.add(model.id);
  return ready.size || null;
}

function namedFleetExecutor(state, selectedModel, execution) {
  const routes = selectedModel?.executionRoutes || [];
  const first = routes[0]?.route;
  const targetId = first?.route?.providerIdentity ?? first?.route?.stages?.[0]?.participantId ?? first?.hops?.find(hop => hop.recipient !== selectedModel?.fleet?.requester?.participantId)?.recipient;
  const computer = targetId
    ? (state?.privateComputers?.computers || []).find(row => Array.isArray(row.participantIds) && row.participantIds.includes(targetId))
    : null;
  return computer?.name || execution?.label || 'Paired computer';
}

function buildPreSendConsent({ state, selectedModel, execution, disclosure, blocked, usable, threadClosed }) {
  if (threadClosed || blocked || !selectedModel?.fleet || (!usable && !selectedModel.creditCap)) return null;
  const executor = namedFleetExecutor(state, selectedModel, execution);
  const cap = creditCapText(selectedModel);
  return Object.freeze({
    executor,
    disclosure: `Who can read this: ${executor}. ${disclosure}`,
    ceiling: cap ? `Most you can spend: ${cap}` : 'Most you can spend: Quoted before dispatch.',
    disconnect: `If ${executor} leaves mid-answer: execution stops with no double charge and you must explicitly approve another contributor before retrying.`
  });
}

function describeAnswerLimits(state, detailModel, catalogModels) {
  const cells = state.answerLimits?.find(entry => entry.selectionId === modelKey(detailModel || {}))?.cells || [];
  const bounds = [...new Map(cells.map(cell => [cell.maxPromptTokens + '/' + cell.maxAnswerTokens, cell])).values()].sort((a, b) => a.maxPromptTokens - b.maxPromptTokens);
  const configuredAnswerTokens = catalogModels.find(model => model.id === detailModel?.id && !model.partition)?.generation?.maxTokens;
  return bounds.length ? 'Route limits: ' + bounds.map(cell => `${cell.maxAnswerTokens} answer tokens for up to ${cell.maxPromptTokens} input tokens`).join('; ')
    + '. Input includes conversation history. Answers reaching the limit are incomplete.'
    : Number.isSafeInteger(configuredAnswerTokens) ? `Answer limit: ${configuredAnswerTokens} tokens. Answers reaching the limit are incomplete.` : '';
}

const publicCapacity = (model, execution) => execution.status !== 'busy' ? null : model?.capacityUnknown ? 'unknown' : 'busy';
const capacityLabel = capacity => capacity === 'unknown' ? 'Capacity not reported' : 'Busy';
const sheetReadinessLocation = (side, block, pressed) => side === 'network' && (block || pressed === 'desktop') ? null : side;

/** Recheck the route on click, since the roster may have changed while Computers was open. */
function networkChatTarget(state, key, pin, { local, restricted }) {
  const model = findModelSelection(state.models, key, modelKey(pin) === key ? pin : null);
  if (!readyPublicSelection(model) || state.remoteAnswersEnabled === false) {
    return { error: 'That model is no longer available on the network. Your selection is unchanged.' };
  }
  if (!local && restricted) {
    return { error: 'This chat is restricted to your chosen computers. Review who can read it before using a shared model.' };
  }
  // Device-only drafts keep their local route and open a review for the selected model.
  return { model, local };
}

const desktopModelId = model => typeof model === 'string' ? model : model?.id ?? null;

function personalDestination({ ownerPairing: owner, guestAccess: guest }, invite) {
  if (!invite && owner?.status === 'online' && owner.hostParticipantId) {
    return { id: owner.hostParticipantId, label: OWN_DESKTOP, readyModel: desktopModelId(owner.readyModel), status: 'online', guest: false };
  }
  return invitedDestination(guest, invite);
}

function invitedDestination(guest, invite) {
  const id = invite?.hostPeerId || guest?.hostParticipantId;
  if (!id) return null;
  const current = guest?.hostParticipantId === id ? guest : null;
  return { id, label: describeCircleHost(invite?.hostLabel || guest?.hostLabel, id).hostLabel,
    readyModel: desktopModelId(current?.readyModel), status: current ? current.status : 'invited', guest: true };
}

function answerComputerStatus(computer, state, { locked, selected, canDownload, block, discovering }) {
  if (computer === 'desktop') {
    const status = { online: 'Ready', pairing: 'Connecting…', joining: 'Connecting…', connecting: 'Connecting…', offline: 'Offline', invited: 'Tap Join' };
    return status[locked?.status] || 'Not connected';
  }
  if (computer === 'local') {
    if (modelExecutionState(selected, 'local').usable) return 'Ready';
    return selected && canDownloadModelHere(selected, state, canDownload) ? 'Download required' : 'No local model';
  }
  if (block === 'own-devices') return 'Off for this thread';
  return contributorStatus(selected, discovering, () => (state.models || []).some(model => modelExecutionState(model, 'network').usable));
}

function answerComputers(state, options) {
  const { locked, pressed, changingModel } = options;
  const lockedComputers = changingModel || !!state.activeThread?.closed || (state.runningIds || []).includes(state.selectedId);
  const peers = state.network?.consumer?.peers || [];
  const computerTokens = computer => computer === 'local' ? localOutputTokenUsage(state.computerUsage)
    : reportedOutputTokenUsage(computer === 'desktop' && locked
      ? peers.find(peer => peer.peerId === locked.id)?.contribution : null);
  return [
    { choice: 'local', title: 'This computer' },
    ...(locked ? [{ choice: 'desktop', title: locked.guest ? locked.label : OWN_DESKTOP_TITLE }] : []),
    ...(locked?.guest ? [] : [{ choice: 'network', title: 'Contributors' }])
  ].map(row => ({ ...row, status: answerComputerStatus(row.choice, state, options), outputTokens: computerTokens(row.choice), checked: row.choice === pressed, disabled: lockedComputers }));
}

function contributorStatus(selected, discovering, anyServes) {
  const execution = modelExecutionState(selected, 'network');
  if (execution.usable) {
    const capacity = publicCapacity(selected, execution);
    return capacity ? capacityLabel(capacity) : 'Ready';
  }
  if (discovering) return 'Finding computers…';
  return anyServes() ? 'Model unavailable' : 'None available';
}

const routeStatusFor = (blocked, capacity, availability, usable) => blocked ? 'blocked'
  : capacity || availability === 'waiting' ? 'waiting' : usable ? 'ready' : 'unavailable';

function answerReadiness({ execution, selectedModel, blocked, settling, preparing, phase, usable, thread }) {
  const capacity = usable && execution.source === 'network' ? publicCapacity(selectedModel, execution) : null;
  const availability = blocked ? 'unavailable' : settling ? 'waiting' : capacity ? 'busy'
    : execution.usable ? 'ready' : preparing || phase === 'searching' ? 'waiting' : 'unavailable';
  const label = { ready: 'Ready', busy: capacityLabel(capacity),
    waiting: preparing ? 'Loading' : 'Finding computers', unavailable: 'Unavailable' }[availability];
  return {
    availability, label, canRetryNow: usable && !capacity && !thread?.closed,
    routeStatus: routeStatusFor(blocked, capacity, availability, usable),
    networkNote: capacity === 'unknown' ? 'Capacity not reported.' : capacity ? 'The computers running this model are busy.' : creditCapText(selectedModel)
  };
}

export const ATTACHMENT_HELP = `TXT, Markdown, JSON, JS, TS, HTML and CSS. Up to ${workProfile.files.maxInputs}, ${workProfile.files.maxFileBytes / 1024} KB each, ${workProfile.files.maxInputBytes / 1024} KB total.`;
export const ATTACHMENT_ACCEPT = '.txt,.md,.json,.js,.ts,.html,.css';
const shortIdentity = identity => typeof identity === 'string' ? identity.slice(0, 15) + '…' : '';
/** The highlighted adapter's purpose, evaluation and availability, as the vanilla sheet's adapter details state them. */
function projectAdapterDetails(state, model) {
  const adapter = model?.adapters?.length === 1 ? model.adapters[0] : null;
  if (!adapter) return null;
  const purpose = adapter.purpose, evidence = adapterEvidence(state, adapter);
  const base = (state.models || []).find(item => !item.partition && !item.adapters?.length && item.id === model.id && item.identity === model.identity);
  return {
    title: `${adapter.name || adapter.id} · ${adapter.manifest?.version ? `v${adapter.manifest.version}` : 'Version not declared'}`,
    purpose: purpose?.statement ? `Purpose: ${purpose.statement}` : 'Purpose not declared',
    evidence: `Evaluation: ${evidence.text}`, evidenceStatus: evidence.status,
    availability: adapterAvailability(state, model).text,
    identities: `For ${base?.name || model.id} ${shortIdentity(model.identity)} · Adapter ${shortIdentity(adapter.identity)}`
  };
}

// The context preview waits this long after the last keystroke, so typing is never slowed by counting.
const CONTEXT_PREVIEW_DELAY_MS = 200;
/** How long a Send that asks for a web search waits for a computer that offers one: a page's first offers take seconds.
 * Any other question waits only while a first offer can still arrive (`search.arrivesWithin`), and then goes without a search. */
const SEARCH_OFFER_WAIT_MS = 8000;
/** A held Send's search wait ends this long before the Send itself would expire. */
const RELEASE_MARGIN_MS = 1000;
const NO_SEARCH_COMPUTER = 'No computer can search the web right now. Nothing was sent. Try again in a moment.';
// The composer actions that get a conversation answered again. After a failed turn they belong to that turn.
const RECOVERY_ACTIONS = new Set(['review-shared', 'network-opt-in', 'download-local', 'retry']);
const NO_ANSWERING_COMPUTER = 'No computer can answer this conversation right now.';
const ASK_ANOTHER_COMPUTER = 'Ask another computer';

/**
 * The computer this conversation is pinned to (attempt-computer.js conversationPin), which every send of it goes to
 * (chat-session.js sendPins), or null when nothing is pinned (before the first answer, or a split or pooled route).
 * - local: `available` while this computer can run the model.
 * - remote: named as the answer that pinned it names it, or as the verified recipient it was sent to. `offline` while
 *   no computer serving the model is that one (it left, or it serves another model now); `routeChanged` while it serves
 *   it but this conversation would now run here; `others` when another computer serves the model.
 */
function conversationComputer(state, thread, model, execution) {
  const pin = thread ? conversationPin(thread) : null;
  if (!model || model.partition || model.fleet || (pin?.kind !== 'local' && pin?.kind !== 'remote')) return null;
  if (pin.kind === 'local') {
    const available = execution.source === 'local' && execution.usable || model.localCached === true || model.localReady === true;
    return { kind: 'local', name: 'This computer', attemptId: pin.attemptId, available };
  }
  const canonical = id => state.computerIdentities?.get(id) ?? id;
  // The attempt that set the pin names it only while its own evidence names the same computer.
  const found = thread.attempts.find(item => item.id === pin.attemptId) ?? null;
  const attempt = found && attemptPin(found)?.recipient === pin.recipient ? found : null;
  const view = attempt ? projectExecutionRibbon({ ...state, activeThread: { ...thread, attempts: [attempt] } }) : null;
  const name = (view?.executors.length === 1 ? answeringNames(view, state)[0] : '') || (attempt ? sentToName(attempt, state) : '')
    || computerName(computerLabel(state, pin.recipient));
  const own = new Set([pin.recipient, ...(attempt ? attemptComputerIds(attempt) : [])].map(canonical));
  const serving = new Set((model.providerIds || []).map(canonical));
  // A Node server's computers are not seen here; the server sends only to the pinned one, or refuses.
  const offline = model.served !== true && ![...serving].some(id => own.has(id));
  const routeChanged = !offline && execution.source === 'local';
  return { kind: 'remote', name, identity: pin.recipient, attemptId: pin.attemptId, offline, routeChanged,
    available: !offline && !routeChanged, others: [...serving].some(id => !own.has(id)) };
}
const CARRY_EXCERPT = 280;
/** The draft a reviewed carry-forward starts a new thread with: the chosen messages, labelled, then what was typed. */
/**
 * The search grant a Retry uses. A dropped answer whose sources were already retrieved is recovered on the computer
 * that received them, so its grant keeps only the recipients the person approved before and must still include that
 * computer; another computer that is ready now is left out rather than refusing the Retry. Any other retry searches
 * again and needs every listed recipient to be one approved before.
 */
export function searchRetryGrant(failed, previous, allowed, { messages } = {}) {
  const original = failed?.authorization?.recipientIdentity;
  const recovering = typeof original === 'string' && canRecoverSynthesis(failed, messages);
  if (!recovering) {
    if (!allowed.recipients.every(recipient => previous.recipients.includes(recipient))) throw new Error('Search destination changed. Send a new message to review it.');
    return allowed;
  }
  const recipients = allowed.recipients.filter(recipient => previous.recipients.includes(recipient));
  if (!recipients.includes(original)) {
    throw new Error('The computer that started this answer is not available. Nothing was sent. Start a fresh search to use another computer.');
  }
  return { ...allowed, recipients };
}

export function carryForwardDraft(thread, ids, draft = '') {
  const picked = (thread?.messages || []).filter(message => ids.includes(message.id) && message.status === 'completed' && message.content);
  const body = picked.map(message => `${message.role === 'user' ? 'Me' : 'Answer'}: ${message.content}`).join('\n\n');
  const title = thread?.title || thread?.purpose || 'the earlier conversation';
  return `Context carried from “${title}”:\n\n${body}\n\n---\n\n${draft}`;
}

function projectCarryForward(carry, thread, completedTurns, draft) {
  if (!carry.open || thread?.id !== carry.threadId) return { open: false };
  return Object.freeze({ open: true, canApply: carry.selected.length > 0,
    draft: carry.selected.length ? carryForwardDraft(thread, carry.selected, draft.trim()) : draft.trim(),
    items: completedTurns.map(message => ({ id: message.id, role: message.role === 'user' ? 'Me' : 'Answer',
      text: message.content.length > CARRY_EXCERPT ? message.content.slice(0, CARRY_EXCERPT) + '…' : message.content,
      checked: carry.selected.includes(message.id) })) });
}

export function createConversationController(session, {
  storage = null, webSearch = null, search = null, browserSearch = null, historyHandover = null, carry = null, canDownload = typeof session?.downloadLocalModel === 'function',
  viewState = {}, href = () => globalThis.location?.href || '', forgetInvite = () => {}, now = () => Date.now(),
  random = Math.random, clipboard = text => globalThis.navigator?.clipboard?.writeText(text), onProjectMessage = null
} = {}) {
  const listeners = new Set();
  let disposed = false, snapshot = null, sessionState = session.getState();
  const notify = () => { if (disposed) return; snapshot = project(advance()); for (const listener of listeners) listener(); };

  // ---- view state: what the person has staged on this page (the vanilla page's viewState and closures) ----
  /**
   * The model the composer stands on before a thread exists, and how it came to be chosen:
   * - `model`: the chosen model, or null while the page chooses one from availability;
   * - `automatic`: it came with a computer or a default, so it follows availability; otherwise the person picked it
   *   and it is never replaced for them;
   * - `waiting`: it is a remembered pick still waiting through the discovery wait for its computer;
   * - `remembered`: the stored "Answer on" record (answer-choice.js) not yet applied.
   * `model` and `automatic` are kept in viewState too, so a remount of the screens keeps them.
   */
  const choice = { model: viewState.chosenModel || null, automatic: !!viewState.chosenAuto, waiting: false, remembered: null };
  let pickerModel = null, pickerLocation = 'auto';
  let changingModel = false, pickerTouched = false, recoverySelection = null, pickerRevision = 0, pickerModelImplied = false;
  // Whether the sheet's staged model is the person's pick.
  let pickerPicked = false;
  const setChosen = (model, automatic = false) => {
    choice.model = viewState.chosenModel = model || null; choice.automatic = viewState.chosenAuto = !!model && automatic;
    // A chosen model replaces the model a draft was pinned to: a stale pin would otherwise outlive the choice and
    // stand in for it after New thread.
    if (model) viewState.draftModel = null;
  };
  let files = [], composerRevision = 0, draftText = '', currentKey = '';
  // The context preview of what Send would dispatch now (session.previewContext), keyed by every input it reads, so
  // a result for an older draft, thread, model or route is dropped instead of shown.
  let contextPreview = null, contextKey = null, contextTimer = null, contextAbort = null;
  // Reviewed carry-forward: which completed messages of the open thread to copy into a new thread's draft.
  let carryForward = { open: false, threadId: null, selected: [] };
  const scheduleContextPreview = (key, args) => {
    if (key === contextKey) return;
    contextKey = key; clearTimeout(contextTimer); contextAbort?.abort();
    if (!key || typeof session.previewContext !== 'function') { contextPreview = null; return; }
    contextTimer = setTimeout(() => {
      const controller = contextAbort = new AbortController();
      Promise.resolve().then(() => session.previewContext(args, { signal: controller.signal })).then(view => {
        if (disposed || controller.signal.aborted || contextKey !== key) return;
        contextPreview = view ? { ...view, key } : null; notify();
      }, () => {
        if (disposed || controller.signal.aborted || contextKey !== key) return;
        contextPreview = null; notify();
      });
    }, CONTEXT_PREVIEW_DELAY_MS);
  };
  let contextPrompt = viewState.contextPrompt || null;
  let executionLocation = viewState.executionLocation || 'auto';
  let errorText = '', retryPending = false, retryDeadline = null, dismissedExpiry = null;
  /**
   * The held Send is the chat host's (host/send-intents.js, a reploid.send-intent/1 intent): it expires 30 s after
   * the press whatever discovery is doing, and the host checks its deadline, selection revision and pinned artifact
   * right before dispatch. A session that brings no store (a test double) gets one of its own here.
   */
  const ownIntents = session.sendIntents ? null : createSendIntentStore({ now });
  const intents = session.sendIntents ?? ownIntents;
  /**
   * Send, as one record: `idle`; `held` while the host holds its intent (`intentId`) for a route (`scope` is the
   * draft and route it was pressed for, `scheduled` that its release is already queued); `submitting` from the press
   * until the session admitted it. A held Send and a submitting one never coexist.
   */
  const IDLE = Object.freeze({ kind: 'idle' });
  let send = IDLE;
  const held = () => send.kind === 'held' && intents.holds(send.intentId) ? send : null;
  const dropHold = () => { if (send.kind === 'held') { intents.cancel(send.intentId); send = IDLE; } };
  /** The model selection the host's intents bind: the thread's model, or a pick; otherwise the page chooses (auto). */
  const reportSelection = state => {
    const thread = state.activeThread;
    const pin = thread ? (thread.automaticModel ? null : thread.model) : choice.model && !choice.automatic ? choice.model : null;
    intents.select(pin ? { mode: 'pinned', artifact: pin } : { mode: 'auto' });
  };
  const submitting = () => send.kind === 'submitting';
  let sendAfterDestination = false, pickerChoice = null, stagedDestination = null;
  let sheet = { open: false, title: WEB_SETTINGS.answerChoice.label };
  let attachmentHelp = false, focus = { target: null, seq: 0 };
  // Keep the examples stable through discovery and every edit of this draft.
  const startingPrompts = starterGroups.flatMap(group => pickStartingPrompts(group, random, 1));
  const startingPrompt = startingPrompts[0] || '';
  const localPolicy = createExecutionPolicy();
  const openPolicy = () => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] }, computation: 'plaintext' });
  const requestFocus = target => { focus = { target, seq: focus.seq + 1 }; };

  choice.remembered = choice.model ? null : readAnswerChoice(storage);
  if (choice.remembered?.route && viewState.privacy === undefined && !viewState.privacyTouched) {
    const device = choice.remembered.route === 'device';
    viewState.privacy = choice.remembered.privacy ?? (device ? localPolicy : openPolicy());
    viewState.privacyTouched = true;
    if (!device && !choice.remembered.privacy) viewState.privacyPreset = 'standard';
    executionLocation = viewState.executionLocation = device ? 'local' : 'network';
  }
  const rememberChoice = (model, privacy, location, picked) => writeAnswerChoice(storage, model,
    location === 'local' || privacy?.placement === 'local-only' ? 'device' : privacy?.recipients?.kind === 'open' ? 'contributors' : null, picked, privacy);
  // The same predicate ends the session's discovery search, so "observed" never arrives on capacity this path refuses.
  const publicAnswers = servesPublicAnswers;
  const openDefault = openPolicy();
  /**
   * A visitor who has chosen nothing asks the public network: no computer, model or permission is a step before
   * the first Send. Prefer a ready contributor to cached local weights. With no ready contributor, a stored local
   * model can answer; without either, the draft stays put. A held network Send never silently changes destinations.
   */
  const automaticContributors = state => !state.activeThread && viewState.privacy === undefined && !viewState.privacyTouched
    && state.remoteAnswersEnabled !== false && !lockedDestination(state)
    && (!!held() || !(state.models || []).some(storedHere)
      || (state.models || []).some(model => publicAnswers(model) && model.networkAvailability === 'ready'));
  const explicitPrivacy = state => (state.activeThread ? state.activeThread.privacy : viewState.privacy)
    ?? (automaticContributors(state) ? openDefault : localPolicy);
  /**
   * The model is the page's to choose: no thread, no pick, and a route on which any public computer may answer. That
   * is the visitor above and also a returning one whose stored record names only the computer (every record from
   * before picks were marked, and a sheet commit without a model pick).
   */
  const anyPublicModel = state => automaticContributors(state) || (!state.activeThread && viewState.privacy !== undefined
    && allowsOpenPlaintext(viewState.privacy) && state.remoteAnswersEnabled !== false && !lockedDestination(state)
    && effectiveLocation(state) === 'network');
  /** Such a visitor's Send, pressed while computers are being found, waits for whichever model turns up: none is named yet. */
  const waitsForAnyModel = state => anyPublicModel(state) && (!choice.model || choice.automatic);

  const lockedDestination = state => personalDestination(state, viewState.guestInvite);
  const destinationKey = state => {
    const policy = explicitPrivacy(state), locked = lockedDestination(state);
    return policy.placement === 'local-only' || policy.recipients.kind === 'none' ? 'device'
      : policy.recipients.kind === 'open' ? 'contributors'
        : locked && policy.recipients.ids.length === 1 && policy.recipients.ids[0] === locked.id ? 'desktop' : 'named';
  };
  const pairedDesktop = state => lockedDestination(state) ?? (state.ownerPairing?.hostParticipantId
    ? { id: state.ownerPairing.hostParticipantId, label: OWN_DESKTOP, status: state.ownerPairing.status } : null);
  // The paired desktop, the conversation's model and its execution location: what the dialog and the chip need to name
  // the route a request sends.
  const presetContext = state => ({ desktop: state.ownerPairing?.hostParticipantId
    ? { id: state.ownerPairing.hostParticipantId, label: OWN_DESKTOP } : null,
  model: state.activeThread?.model ?? choice.model ?? null,
  location: state.activeThread?.permissions?.executionLocation ?? executionLocation });
  /**
   * The request may go only to this computer's paired desktop (a thread or draft restricted to your computers), and that
   * desktop is not online: nothing can answer, and no other computer is ever used in its place.
   */
  const ownDesktopOffline = state => {
    const id = state.ownerPairing?.hostParticipantId, recipients = explicitPrivacy(state).recipients;
    return !!id && state.ownerPairing.status !== 'online' && recipients?.kind === 'named' && recipients.ids.length > 0
      && recipients.ids.every(item => item === id);
  };
  /** The request may go only to the computer that invited this visitor, and that invite has ended: its host would refuse. */
  const inviteEnded = state => {
    const guest = state.guestAccess, recipients = explicitPrivacy(state).recipients;
    return !viewState.guestInvite && !!guest?.ended && recipients?.kind === 'named' && recipients.ids.length > 0
      && recipients.ids.every(id => id === guest.hostParticipantId);
  };
  const currentRoute = state => {
    const key = destinationKey(state), ids = explicitPrivacy(state).recipients?.ids;
    return key === 'named' && ids?.length === 1 && ids[0] === state.ownerPairing?.hostParticipantId ? 'desktop' : key;
  };
  const effectiveLocation = state => {
    if (automaticContributors(state)) return 'network';
    const thread = state.activeThread, privacy = explicitPrivacy(state);
    return thread?.permissions?.sharingScope === 'local' || privacy.placement === 'local-only' || privacy.recipients?.kind === 'none'
      ? 'local' : thread?.permissions?.executionLocation ?? executionLocation;
  };
  // A host invite link names the only computer that may read this visitor's prompts. Read once; the token leaves the address bar.
  if (viewState.guestInvite === undefined) {
    let invite = null;
    try { invite = parseCircleInviteUrl(href()); } catch { invite = null; }
    viewState.guestInvite = invite;
    if (invite) { try { forgetInvite(); } catch { /* keep going */ } }
  }
  const blockFor = state => contributorBlock({ guest: !!lockedDestination(state)?.guest, activeThread: !!state.activeThread,
    privacy: explicitPrivacy(state), preset: viewState.privacyPreset });
  const applyPairedDesktopDefault = state => {
    const destination = lockedDestination(state);
    if (state.activeThread || !destination || (viewState.privacyTouched && !destination.guest)) return;
    const current = viewState.privacy;
    if (current?.recipients?.kind !== 'named' || current.recipients.ids.length !== 1 || current.recipients.ids[0] !== destination.id) {
      viewState.privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [destination.id] }, computation: 'plaintext' });
      // Keep this recipient if the desktop disconnects while a message is being composed.
      if (executionLocation === 'local') executionLocation = viewState.executionLocation = 'auto';
    }
    if (!choice.model && destination.readyModel) {
      const model = (state.models || []).find(item => item.id === destination.readyModel || modelKey(item) === destination.readyModel);
      if (model) setChosen(model, true);
    }
  };
  const choiceAvailable = (model, state) => {
    return selectableStatus(modelExecutionState(model, effectiveLocation(state)).status);
  };
  const preferenceOrder = workProfile.chatModelPreference || [];
  // Featured families rank ahead of the preference order, as in selectAvailableChatModel.
  const preferenceRank = model => {
    const featured = featuredChatModelRank(model);
    if (featured >= 0) return featured;
    const index = preferenceOrder.indexOf(model?.id);
    return FEATURED_CHAT_MODEL_FAMILIES.length + (index < 0 ? preferenceOrder.length : index);
  };
  const topPreferredReady = state => {
    const candidates = (state.models || []).filter(model => !model.fleet && !model.partition && !model.adapters?.length);
    if (!candidates.length) return false;
    const bestRank = Math.min(...candidates.map(preferenceRank));
    return candidates.some(model => preferenceRank(model) === bestRank
      && model.networkAvailability === 'ready' && reachableNow(model));
  };
  const choiceWaitOver = state => state.peerDiscoveryTimedOut === true && state.discoveryPhase === 'observed';
  const choiceSettled = state => choiceWaitOver(state) || (state.discoveryPhase === 'observed' && topPreferredReady(state));
  /** Whether the page is still choosing the model among the computers that answer: no draft is pinned to one meanwhile. */
  const choosingStill = state => automaticContributors(state) ? !choiceSettled(state)
    : waitsForAnyModel(state) && (state.discoveryPhase === 'searching' || state.discoveryPhase === 'observed' && !choiceSettled(state));
  /**
   * The automatic choice is provisional while the session's bounded discovery wait is open (chat-session.js: 8 s from
   * connecting, then peerDiscoveryTimedOut) unless the highest-ranked public model in the preference order is already
   * ready: while only a lower-ranked model is seen, a higher-ranked one may still answer and move the choice. Only a
   * choice the page makes is provisional, never a pick, a thread's model or a paired desktop's. Meanwhile the composer
   * names no model as ready, and a Send pressed is held and goes to the settled choice as soon as the top-ranked model
   * answers or the wait ends; the held intent's own 30 s still bounds it.
   */
  const provisionalChoice = state => !state.activeThread && waitsForAnyModel(state)
    && state.discoveryPhase === 'observed' && !choiceSettled(state);
  /**
   * A remembered pick whose model the catalog does not list yet (a private pool's model before the pool's state has
   * loaded, a split route that is down, a build that changed). It stands as the chosen model so the composer names
   * it as unavailable and Send goes nowhere else; the catalog entry takes its place when it is listed.
   */
  const unlistedPick = (record, models = []) => {
    const sameBuild = record.identity ? models.find(model => model.identity === record.identity) : null;
    return { id: record.selectionId, selectionId: record.selectionId, identity: record.identity,
      adapters: (record.adapterIdentities || []).map(identity => ({ identity })),
      name: record.name || sameBuild?.name || record.selectionId, unlisted: true };
  };
  const applyRememberedChoice = state => {
    if (state.activeThread) return;
    // Only a pick names a model for a later visit; any other record has already given its computer above. A pick
    // is the chosen model from the first render, whatever draft is in the composer and whether or not it is listed.
    if (choice.remembered?.picked && !choice.model) {
      setChosen(findAnswerChoice(choice.remembered, state.models) || unlistedPick(choice.remembered, state.models));
      choice.waiting = true; choice.remembered = null;
    } else if (choice.remembered && !choice.model && !viewState.draftModel) choice.remembered = null;
    if (choice.model?.unlisted) {
      const listed = findAnswerChoice(answerChoiceOf(choice.model), state.models);
      if (listed) setChosen(listed);
    }
    if (!choice.waiting) return;
    const current = choice.model && findAnswerChoice(answerChoiceOf(choice.model), state.models);
    if (current && choiceAvailable(current, state)) { setChosen(current); choice.waiting = false; }
    // A pick that nothing serves after the wait stays the choice: the composer says it is unavailable and Send
    // stays off until the person chooses another model. It is never replaced for them.
    else if (!choice.model || choiceWaitOver(state)) choice.waiting = false;
  };
  /**
   * A remembered pick waits for its computer through the bounded discovery wait, even once another computer has
   * settled discovery: while it waits the page reads as still searching. The session's phase is left as reported.
   */
  const choiceWaiting = state => choice.waiting && !state.activeThread && state.discoveryPhase === 'observed' && !choiceWaitOver(state);
  /** Searching, as the page reads it: the session is searching, or a remembered pick is still waiting. */
  const searchingNow = state => state.discoveryPhase === 'searching' || choiceWaiting(state);
  /** The paired desktop or invited host the draft is named to alone: its operator can read the prompt. */
  const pairedOperator = state => {
    const destination = lockedDestination(state), privacy = explicitPrivacy(state);
    if (ownDesktopOffline(state)) return OWN_DESKTOP;
    if (!destination || privacy.recipients?.kind !== 'named' || privacy.recipients.ids.length !== 1
      || privacy.recipients.ids[0] !== destination.id) return null;
    return destination.label;
  };
  /** The ready splits of the whole model the person picked, or of the one this conversation began on. */
  const offeredSplits = state => waitsForAnyModel(state) ? [] : readySplitModels(state, findModelSelection(state.models, currentKey, pinnedSelection(state)),
    effectiveLocation(state), explicitPrivacy(state));
  const sharedAlternative = state => recoverySharedModel(state, currentKey, effectiveLocation(state), explicitPrivacy(state));
  const matchesRecovery = state => [...offeredSplits(state), sharedAlternative(state)]
    .some(candidate => candidate && modelIdentity(candidate) === modelIdentity(recoverySelection));

  viewState.positions ??= new Map();
  const transcript = createTranscript({ onProject: onProjectMessage });
  const drafts = new Map();
  let selectedId = sessionState.selectedId;
  const persisted = session.getDraft?.(selectedId);
  if (persisted) { draftText = persisted.text; files = persisted.files; }
  const attachmentReader = createTextAttachmentReader({
    getFiles: () => files,
    onLoaded: async loaded => { files.push(...loaded); composerRevision++; await saveDraft(); notify(); },
    onPending: () => notify(),
    limits: { maxFiles: workProfile.files.maxInputs, maxFileBytes: workProfile.files.maxFileBytes,
      maxTotalBytes: workProfile.files.maxInputBytes, extensions: ['txt', 'md', 'json', 'js', 'ts', 'html', 'css'] }
  });
  const saveDraft = () => {
    const value = { text: draftText, files };
    drafts.set(selectedId, structuredClone(value)); return session.saveDraft?.(selectedId, value);
  };
  const history = sessionState.history;
  // A tab without the history cannot save a draft; it carries what was typed across the reload that gives it the history.
  if (carry && history?.mode !== 'refused') {
    const kept = carry.take();
    if (kept?.text && !draftText.includes(kept.text)) {
      draftText = draftText.trim() ? `${draftText}\n\n${kept.text}` : kept.text;
      Promise.resolve(saveDraft()).catch(() => {});
    }
  }
  const refusal = history?.mode === 'refused' && historyHandover ? history.reason : null;
  const unsubscribeReload = refusal && carry ? historyHandover.onBeforeReload?.(() => { if (draftText.trim()) carry.keep({ text: draftText }); }) : null;
  // The handover notice says where the history is and offers the switch, so the refusal is not repeated as an error.
  const unrefused = text => (refusal && text.includes(refusal) ? '' : text);
  const error = cause => {
    const text = String(cause?.message || cause || '');
    errorText = unrefused(localBindingLimitMessage(text) || text);
    notify();
  };
  const act = operation => Promise.resolve().then(operation).catch(error);
  const after = (pending, next) => pending?.then ? pending.then(next) : next();
  const observe = pending => pending?.catch?.(error);
  const searchRouteNow = () => session.preferredSearchRoute?.() ?? undefined;
  const searchDestination = () => {
    const route = searchRouteNow(), configured = webSearch?.state(), status = search?.state?.();
    if (!route) return null;
    if (route === 'browser-search') {
      // The extension, its search service and the stored choice: a change to any of them needs a fresh review.
      const browser = browserSearch?.state();
      return browser?.enabled ? JSON.stringify([route, browser.extensionId, browser.service.origin, browser.consentId]) : null;
    }
    if (configured?.url) {
      return route === 'device-search' && webSearch.enabled() ? JSON.stringify([route, configured.url, configured.tool, configured.consentId]) : null;
    }
    if (!search?.available() || !webSearchRecipient({ route, provider: status?.provider })) return null;
    if (configured && (!configured.enabled || configured.builtInProvider !== status?.provider)) return null;
    return JSON.stringify([route, status?.provider, status?.peer ?? null, configured?.consentId ?? null]);
  };
  const prepareSearch = async (model, sharingScope, route = searchRouteNow(), location = executionLocation, query = draftText) => {
    const request = await session.searchPermissionRequest({ model, sharingScope, executionLocation: location, ...(route ? { route } : {}) });
    return { ...request, query, source: 'send' };
  };
  /** Whether a computer on the network may still offer the search this person has on; their own search server never comes late. */
  const searchMayArrive = (privacy, model) => allowsOpenPlaintext(privacy) && !model?.partition && !model?.fleet
    && !!search?.subscribe && search.mayArrive?.() !== false && !!webSearch?.wanted?.(model) && !webSearch.state().url
    && !sessionState.network?.paused && sessionState.remoteAnswersEnabled !== false;
  let endSearchWait = null, noFirstOffer = false;
  /** How long this question may wait for a search offer. One that does not ask for a search waits in vain only once. */
  const searchWait = asked => asked ? SEARCH_OFFER_WAIT_MS : noFirstOffer ? 0 : search?.arrivesWithin?.() ?? 0;
  /** Resolves when a search destination exists, `stopped()` holds, or `ms` have passed. */
  const searchArrival = (ms, stopped) => new Promise(resolve => {
    let unsubscribe = () => {};
    const settle = () => { clearTimeout(timer); unsubscribe(); listeners.delete(check); if (endSearchWait === settle) endSearchWait = null; resolve(); };
    endSearchWait = settle;
    const timer = setTimeout(settle, ms);
    const check = () => { if (disposed || stopped() || searchDestination()) queueMicrotask(settle); };
    unsubscribe = search.subscribe(check);
    listeners.add(check);
    check();
  });
  /** The search wait of a held Send, before it is released and within the time it has left; null when it need not wait. */
  function heldForSearch(intent, model) {
    const asked = files.length ? null : askedWebSearch(draftText.trim()), privacy = explicitPrivacy(sessionState);
    if (files.length || intent.searchWaited || disposed || send !== intent || searchDestination() || !searchMayArrive(privacy, model)) return null;
    const full = searchWait(asked), left = (intents.state().intent?.expiresAt ?? 0) - Date.now() - RELEASE_MARGIN_MS, wait = Math.min(full, left);
    // A message that asks for a search gets its whole wait: with less time left here, it waits after its release.
    if (!(full > 0) || asked && left < full) return null;
    intent.searchWaited = true;
    if (!(wait > 0)) return null;
    intent.awaitingSearch = true; notify();
    return searchArrival(wait, () => send !== intent || !searchMayArrive(privacy, model)).then(() => {
      if (!asked && !disposed && send === intent && !searchDestination() && searchMayArrive(privacy, model)) noFirstOffer = true;
    });
  }
  const downloadableHere = (model, state) => canDownloadModelHere(model, state, canDownload);
  function pinDraftModel(state) {
    // Not during the discovery wait of a visitor who picked no model: see the pin in project().
    if (waitsForAnyModel(state) || choosingStill(state)) return;
    if (state.selectedId == null && !choice.model && !viewState.draftModel) {
      viewState.draftModel = state.models?.find(model => modelKey(model) === currentKey);
    }
  }
  /** What a held Send was pressed on. With no search offered at the press, a computer offering one later does not drop it. */
  function queueScope(state, model, searchAtPress = searchDestination()) {
    const privacy = explicitPrivacy(state);
    return JSON.stringify([state.selectedId, waitsForAnyModel(state) ? 'automatic' : modelIdentity(model), effectiveLocation(state), privacy,
      state.remoteNetworkId, state.remoteAnswersEnabled, state.activeThread?.permissions, contextPrompt,
      state.activeThread?.systemContext, searchAtPress && searchDestination(), composerRevision, draftText]);
  }
  /** Whether a Send pressed now may be held: a whole public model while computers are being found. */
  const canWaitForPublicModel = (state, model, location) => holdable(state, model, location)
    && ['observed', 'searching'].includes(state.discoveryPhase);
  /** Whether a held Send may keep waiting for `model`: its route and draft still permit it. Discovery does not bound it. */
  function holdable(state, model, location) {
    const privacy = explicitPrivacy(state);
    const pinned = state.activeThread?.model || (waitsForAnyModel(state) ? null : choice.model || viewState.draftModel);
    return !!model?.identity && (!pinned?.identity || modelIdentity(model) === modelIdentity(pinned)) && !model.partition && !model.fleet && location !== 'local'
      && (!state.activeThread || location === 'network' || pinnedRemote(state)) && allowsOpenPlaintext(privacy)
      && !attachmentReader.pending
      && !state.storageError && !state.activeThread?.closed && !state.comparisonPhase
      && !(state.runningIds || []).includes(state.selectedId) && !submitting();
  }
  function readyForQueuedSend(state, intent) {
    const model = state.models?.find(item => modelKey(item) === currentKey);
    return !disposed && !provisionalChoice(state) && holdable(state, model, effectiveLocation(state))
      && queueScope(state, model, intent.search) === intent.scope && model.networkAvailability === 'ready'
      && reachableNow(model) && pinServes(state, model);
  }
  /** A conversation pinned to a remote computer: its sends wait for that computer, whatever its execution location. */
  const pinnedRemote = state => conversationPin(state.activeThread)?.kind === 'remote';
  /** Whether the conversation's pinned computer (if any) can take a send of `model` now: a held send waits for it. */
  function pinServes(state, model) {
    if (!state.activeThread) return true;
    const labelled = state.computerIdentities ? state : withComputerLabels(state, session);
    const pin = conversationComputer(labelled, state.activeThread, model, modelExecutionState(model, effectiveLocation(state)));
    return !pin || pin.available;
  }

  // ---- the state transition and the projection ----
  // advance() moves what the page has staged on with the session (the remembered pick, the automatic choice, the draft
  // pin, the held Send, the sheet's staged model) and returns the frame project() reads. project() only reads: it
  // builds the snapshot record from that frame and changes nothing. notify() runs both.
  let fitRequest, fitKey, fitInfo, sendDisabled = true, elsewhereReady = false;
  let modelLookup;
  const stopModelLookup = () => { modelLookup?.abort(); modelLookup = null; };
  function maybeLookUpPickedModel(state, key, browsing, usable) {
    if (sheet.open && !browsing && pickerPicked && !usable && pickerChoice === 'contributors' && !blockFor(state)
      && !lockedDestination(state) && state.remoteAnswersEnabled !== false && session.discoverPublicModel) {
      // Only the selected catalog identity goes to discovery. It cannot send the draft or change the selection.
      const request = modelLookup = new AbortController();
      void session.discoverPublicModel(key, { signal: request.signal }).catch(() => {
        // No route was discovered. The original selection remains inactive until a verified offer arrives.
      }).finally(() => {
        if (modelLookup === request) modelLookup = null;
      });
    }
  }
  const localFitShown = model => !!model?.source && !model.partition && !model.fleet
    && (hasBrowserModelOrigin(model) || model.localCached || model.localReady);
  /** The sheet's staged computer and model follow the session until the person touches them; details fetch the fit. */
  const pinnedSelection = state => state.activeThread?.model
    || (waitsForAnyModel(state) ? viewState.draftModel : choice.model || viewState.draftModel);
  const currentModelForPicker = state => {
    const pinned = pinnedSelection(state);
    // A conversation begun on files the catalog has since replaced opens the picker on their replacement.
    return findModelSelection(state.models, currentKey, pinned) || findAnswerChoice(answerChoiceOf(pinned), state.models)
      || (pinned && unavailableModelChoice(pinned));
  };
  function advanceSheet(state) {
    if (pickerLocation === 'local') pickerChoice = 'device';
    else if (!pickerChoice || pickerChoice === 'device') pickerChoice = 'contributors';
    const block = blockFor(state);
    if (block || state.remoteAnswersEnabled === false || pickerChoice !== 'contributors') stopModelLookup();
    if (pickerModelImplied && pickerLocation === 'network' && pickerChoice === 'contributors' && !block) {
      const current = findModelSelection(state.models, modelKey(pickerModel), pickerModel) || pickerModel;
      pickerModel = modelForLocation(state.models, current, 'network', { state, canDownload });
      if (modelKey(pickerModel) !== modelKey(current)) pickerPicked = false;
    }
    if (!pickerTouched) pickerModel = currentModelForPicker(state) || pickerModel;
    const key = localFitShown(pickerModel) && sheet.detailsOpen ? modelIdentity(pickerModel) : null;
    if (fitKey !== key) {
      fitRequest?.abort(); fitInfo = null; fitKey = key;
      if (key && session.getLocalModelFit) {
        const request = fitRequest = new AbortController(), model = pickerModel;
        session.getLocalModelFit(model, { signal: request.signal }).then(info => {
          if (!request.signal.aborted && !disposed) { fitInfo = info; notify(); }
        }).catch(() => {});
      }
    }
  }
  function projectSheet(snapshotState) {
    const state = snapshotState.computerLabels ? snapshotState : withComputerLabels(snapshotState, session);
    const block = blockFor(state), locked = lockedDestination(state);
    const key = modelKey(pickerModel);
    const models = (state.models || []).filter(model => modelKey(model) !== key || matchesModelSelection(model, key, pickerModel));
    const selected = findModelSelection(models, key, pickerModel);
    if (pickerModel && !selected) models.push(unavailableModelChoice(pickerModel));
    // Other models may appear before the selected model's discovery window closes.
    const discovering = state.discoveryPhase === 'searching' || (state.discoveryPhase === 'observed' && !state.peerDiscoveryTimedOut);
    const side = pickerLocation === 'local' ? 'local' : 'network';
    const pressed = side === 'local' ? 'local' : pickerChoice === 'desktop' && locked ? 'desktop' : 'network';
    const computers = answerComputers(state, { pressed, block, locked, selected, discovering, canDownload, changingModel });
    const alternative = !locked && !block ? recoverySharedModel(state, modelKey(pickerModel), side, explicitPrivacy(state)) : null;
    const outcome = describeAnswerChoice(selected || (pickerModel ? unavailableModelChoice(pickerModel) : null), side,
      { state, block, canDownload, choice: pressed === 'desktop' ? 'desktop' : null, locked, sending: sendAfterDestination, alternative, searching: discovering });
    const keep = { local: 'No downloaded models.',
      shared: discovering ? 'Finding computers…' : 'No shared models.' };
    const sections = projectModelChoices(models, { value: modelKey(pickerModel), grouped: true, preferNetwork: false, variants: true, compact: true,
      location: side === 'local' ? 'local' : 'auto',
      // Discovery of public capacity does not make it ready on an invite or a restricted reader route.
      readinessLocation: sheetReadinessLocation(side, block, pressed),
      describe: describeModelChoice(state), keep, inspectable: true, disabled: changingModel,
      discovering });
    const detailModel = selected || pickerModel;
    const disclosure = promptDisclosure({ site: 'sheet', local: pickerLocation === 'local',
      operator: pickerChoice === 'desktop' && locked ? locked.label : null, blocked: !!block,
      stages: !!pickerModel?.partition, pool: !!pickerModel?.fleet });
    const showLocalFit = localFitShown(pickerModel);
    const changeDisabled = changingModel || !outcome.action || attachmentReader.pending || (!!recoverySelection && !matchesRecovery(state));
    return {
      open: true, title: sheet.title, computers, disclosure, threadNote: !!state.activeThread, sections,
      reviewChoice: pickerTouched || sendAfterDestination,
      selectedKey: modelKey(pickerModel),
      outcome: { issue: outcome.issue || '', action: outcome.action || '', label: outcome.label, disabled: changeDisabled },
      facts: detailModel ? describeModelChoice(state)(detailModel).facts || modelFacts(detailModel) : '',
      localFit: showLocalFit ? localFitText(pickerModel, fitInfo, { cached: pickerModel.localCached }) : '',
      routes: detailModel ? projectModelRoutes(state, detailModel).map(({ selectionId, type, status }) => ({ selectionId, type, status })) : [],
      adapter: projectAdapterDetails(state, detailModel), adapterGuide: ADAPTER_GUIDE_URL,
      detailsOpen: !!sheet.detailsOpen
    };
  }

  function advance() {
    const state = withComputerLabels(sessionState, session);
    // An intent the host no longer holds (expired, claimed or cancelled) is no longer this page's held Send.
    if (send.kind === 'held' && !intents.holds(send.intentId)) send = IDLE;
    applyPairedDesktopDefault(state);
    applyRememberedChoice(state);
    reportSelection(state);
    const finding = searchingNow(state);
    if (selectedId !== state.selectedId) {
      pickerRevision++;
      drafts.set(selectedId, { text: draftText, files }); selectedId = state.selectedId; attachmentReader.reset();
      const draft = drafts.get(selectedId) || session.getDraft?.(selectedId); draftText = draft?.text || ''; files = draft?.files || [];
    }
    const thread = state.activeThread, catalogModels = state.models || [], runningIds = state.runningIds || [];
    if (!thread && !draftText.trim() && !files.length && !attachmentReader.pending) viewState.draftModel = null;
    // A typed public draft follows a better fallback when its current model stops serving.
    // Don't depend on the session's generic default: it may include private or split routes.
    const publicAuto = waitsForAnyModel(state);
    const location = effectiveLocation(state);
    if (publicAuto && viewState.draftModel) {
      const serving = catalogModels.filter(publicAnswers);
      const currentDraftModel = serving.find(model => modelIdentity(model) === modelIdentity(viewState.draftModel));
      if (!currentDraftModel || (currentDraftModel.networkAvailability !== 'ready'
        && serving.some(model => model.networkAvailability === 'ready'))) viewState.draftModel = null;
    }
    if (!publicAuto && !thread && state.defaultModels?.[location] && !lockedDestination(state)) {
      const served = model => { const item = findAnswerChoice(answerChoiceOf(model), catalogModels); return !!item && choiceAvailable(item, state); };
      if (viewState.draftModel && !choice.model && !served(viewState.draftModel)) viewState.draftModel = null;
      if (choice.model && choice.automatic && !choice.waiting && !served(choice.model)) setChosen(null);
    }
    const pinnedModel = pinnedSelection(state);
    const models = catalogModels.filter(model => modelKey(model) !== modelKey(pinnedModel)
      || !pinnedModel?.identity || modelIdentity(model) === modelIdentity(pinnedModel));
    if (pinnedModel && !models.some(model => modelKey(model) === modelKey(pinnedModel))) models.push(unavailableModelChoice(pinnedModel));
    // The public automatic path only chooses whole-model contributors.
    const whole = publicAuto ? models.filter(model => !model.fleet && !model.partition) : models;
    const sessionDefault = state.defaultModels?.[location] || state.defaultModel;
    const defaultModel = whole === models || whole.some(model => modelKey(model) === modelKey(sessionDefault)) ? sessionDefault
      : whole.find(model => model.id === sessionDefault?.id) || whole[0];
    const freshVisitor = !thread && viewState.privacy === undefined && !viewState.privacyTouched && !lockedDestination(state);
    const downloadable = model => canDownloadModelHere(model, state, canDownload);
    const servedDownload = models.find(model => modelExecutionState(model, 'network').usable && downloadable(model));
    const localStart = !pinnedModel && location === 'local'
      ? startingLocalModel(models, { defaultModel: servedDownload || defaultModel, canDownloadHere: downloadable }) : null;
    const bestPublic = publicAuto ? selectAvailableChatModel(whole.filter(publicAnswers), preferenceOrder, 'network', FEATURED_CHAT_MODEL_FAMILIES) : null;
    const current = modelKey(pinnedModel) || modelKey(bestPublic) || modelKey(localStart)
      || modelKey(whole.find(model => modelKey(model) === modelKey(defaultModel) && selectable(model)))
      || modelKey(whole.find(selectable))
      // An internal target lets the picker explain and offer recovery with no serving model.
      || (publicAuto ? modelKey(whole.find(model => modelKey(model) === modelKey(defaultModel))) : undefined)
      || modelKey(whole[0]);
    currentKey = current || '';
    const selectedModel = findModelSelection(catalogModels, current, pinnedModel);
    const execution = modelExecutionState(selectedModel, location);
    // A typed draft keeps the model it was written for, once computers are known: nothing is pinned while they are
    // being found. For a visitor who chose nothing that lasts the whole bounded discovery wait, so the model is the
    // preferred one among the computers that answered in it, not whichever advertised first.
    if (!thread && (!choice.model || publicAuto) && !viewState.draftModel && (draftText.trim() || files.length)
      && (!publicAuto || selectedModel && publicAnswers(selectedModel))
      && !((freshVisitor || waitsForAnyModel(state)) && finding && !execution.usable)
      && !choosingStill(state)) viewState.draftModel = selectedModel;
    const prepareHere = location === 'local' && selectedModel?.localCached === true;
    // A route restricted to the paired desktop answers only there: contributors serving the model do not make it usable.
    const ended = inviteEnded(state), blocked = ownDesktopOffline(state) || ended;
    const usableAnywhere = explicitPrivacy(state).computation === 'plaintext' && (execution.usable || prepareHere) && !blocked;
    // A pinned conversation is answered only by its computer: while that one cannot take it, nothing is sent and no
    // other computer answers in its place unless the person asks for another (askAnotherComputer).
    const pin = conversationComputer(state, thread, selectedModel, execution);
    const pinBlocks = !!pin && !pin.available;
    const usable = usableAnywhere && !pinBlocks;
    const busy = runningIds.includes(thread?.id) || !!state.comparisonPhase;
    // A model able to answer that the page chose while discovery is still choosing: Send holds rather than dispatches.
    const settling = usable && provisionalChoice(state);
    privacyChoice.follow(state, busy || !!thread?.closed);
    // The queued Send: it waits for a computer running this model until its intent expires (30 s from the press,
    // host/send-intents.js), and lapses earlier only when its draft or route no longer permits it.
    const permitted = !busy && holdable(state, selectedModel, location);
    if (held() && (!permitted || held().scope !== queueScope(state, selectedModel, held().search))) dropHold();
    const intent = held(), ready = !!intent && readyForQueuedSend(state, intent);
    // Released when its computer is ready, or, for a model already able to answer, once the discovery wait has
    // chosen it: then it goes the way a Send pressed now would, after the host's check.
    if (intent && !intent.scheduled && (ready || usable && choiceWaitOver(state))) {
      intent.scheduled = true;
      queueMicrotask(async () => {
        // It stays held meanwhile: if its computer turns busy or leaves, it goes on waiting for one.
        // Without a wait it is released in this same step.
        let waiting = null;
        try {
          waiting = heldForSearch(intent, selectedModel);
          if (waiting) await waiting;
        } finally { intent.scheduled = intent.awaitingSearch = false; }
        if (disposed || send !== intent) return;
        const latest = sessionState;
        if (readyForQueuedSend(latest, intent)) submitDraft(intent, { searchWaited: intent.searchWaited });
        else if (choiceWaitOver(latest) && !sendDisabled
          && modelExecutionState(latest.models?.find(item => modelKey(item) === currentKey), effectiveLocation(latest)).usable) {
          const refusal = intents.claim(intent.intentId, { model: latest.models.find(item => modelKey(item) === currentKey),
            threadId: latest.selectedId ?? null });
          send = IDLE;
          if (refusal) notify(); else submitDraft(null, { searchWaited: intent.searchWaited });
        } else if (waiting) notify(); // Still held for a computer: the status no longer says it waits for search.
      });
    }
    const invite = viewState.guestInvite, guest = state.guestAccess;
    const inviteJoined = !!invite && guest?.joined && !guest.ended && guest.hostParticipantId === invite.hostPeerId;
    const queueable = !busy && (settling || !usable && finding) && canWaitForPublicModel(state, selectedModel, location);
    // With nothing chosen and no contributor to answer, Send asks where to run only when contributors are not the route.
    const askFirst = !thread && !busy && !usable && !queueable && viewState.privacy === undefined && !viewState.privacyTouched && !lockedDestination(state)
      && !automaticContributors(state);
    const sendMode = queueable ? 'queue' : usable ? 'dispatch' : askFirst ? 'choose' : 'none';
    sendDisabled = attachmentReader.pending || !(usable || queueable || askFirst) || !!thread?.closed || !!state.storageError || (!!invite && !inviteJoined);
    // "Ask another computer": the draft may go to a computer other than the pinned one, which can answer it now.
    elsewhereReady = pinBlocks && usableAnywhere && !busy && !held() && !queueable && !attachmentReader.pending && !thread?.closed && !state.storageError;
    // What the composer reads of the sheet is its staging before the sheet follows this change.
    const frame = { state, finding, thread, catalogModels, runningIds, pinnedModel, models, location, freshVisitor, current, selectedModel,
      execution, usable, settling, blocked, ended, sendMode, busy, ready, invite, guest, inviteJoined, sheetModel: pickerModel, sheetChoice: pickerChoice, pin };
    if (sheet.open) advanceSheet(state);
    threadList.follow(state);
    return frame;
  }

  function project({ state, finding, thread, catalogModels, runningIds, pinnedModel, models, location, freshVisitor, current, selectedModel,
    execution, usable, settling, blocked, ended, sendMode, busy, ready, invite, guest, inviteJoined, sheetModel, sheetChoice, pin }) {
    const localPreparing = state.localModel?.phase === 'loading';
    const requestedModel = selectedModel || pinnedModel || models.find(model => modelKey(model) === current)
      || catalogModels.find(model => modelKey(model) === current)
      || catalogModels.find(model => modelKey(model) === modelKey(state.defaultModel))
      || catalogModels[0];
    const stageGap = requestedModel ? splitGap(state, requestedModel) : null;
    const selectedPreparing = catalogModels.some(model => modelKey(model) === current && preparingStatus(model.availability));
    const acquiring = state.acquisition?.phase === 'downloading';
    const phase = finding ? 'searching' : state.discoveryPhase;
    // A split that is ready is offered even while a further computer still prepares a stage.
    const split = !busy && !usable && !localPreparing && !selectedPreparing && !acquiring && phase === 'observed' && !thread?.closed
      ? splitOffer(offeredSplits(state), requestedModel) : null;
    const remotePreparing = !split && stagePreparing(state, requestedModel ? [requestedModel] : catalogModels);
    const preparing = localPreparing || remotePreparing || selectedPreparing;
    const exhausted = phase === 'observed' || phase === 'interrupted' || phase === 'paused';
    const publicCanAnswer = freshVisitor && (modelExecutionState(selectedModel, 'network').usable
      || catalogModels.some(publicAnswers));
    // A manual download remains available if automatic preparation hasn't acquired a model for this computer.
    const localEligible = !!session.downloadLocalModel && !state.localDownloadIssue && !usable && !localPreparing && !busyAcquisition(state)
      && !requestedModel?.fleet && !requestedModel?.localStored && isDownloadableBaseModel(requestedModel) && !publicCanAnswer && !blocked;
    const canAcquire = localEligible && location === 'local' && (phase === 'observed' || !freshVisitor || exhausted);
    const optionalDownload = localEligible && location !== 'local' && phase === 'observed' && !thread?.closed && !busy && !held();
    const acquisition = state.acquisition;
    let acquisitionText = acquiring ? acquisition.progress?.message || 'Checking model files.'
      : ['failed', 'cancelled'].includes(acquisition?.phase) ? acquisition.error || '' : '';
    if (acquiring && execution.source === 'network' && execution.status === 'ready') acquisitionText += ' Network model ready.';
    const progress = !acquiring ? null : acquisition?.progress?.totalBytes && acquisition.progress.receivedBytes !== null
      ? { value: acquisition.progress.receivedBytes, max: acquisition.progress.totalBytes } : { value: null, max: null };
    const privacy = explicitPrivacy(state);
    const privacyDisabled = busy || !!thread?.closed;
    const named = namedPrivacyPreset(privacy, presetContext(state));
    // The pinned computer's readiness is the conversation's: another computer serving the model does not make it ready.
    const pinnedExecution = pin && !pin.available ? { ...execution, usable: false } : execution;
    const { availability, label: availabilityText, canRetryNow, routeStatus, networkNote } = answerReadiness({ execution: pinnedExecution, selectedModel,
      blocked, settling, preparing, phase, usable, thread });
    const shared = !busy && !canRetryNow && !preparing && !thread?.closed && !acquiring
      ? recoverySharedModel(state, current, location, privacy) : null;
    const notHereText = thread && modelReleaseMismatch(catalogModels, thread.model?.id, thread.model?.identity) === 'replaced'
      ? 'This model was updated. Choose it again to continue in a new chat.' : 'Model not downloaded yet.';
    let statusText = '';
    if (!busy) {
      if (state.history?.mode === 'refused' && historyHandover) statusText = '';
      else if (thread?.closed) statusText = 'Restore this thread to continue.';
      else if (settling) statusText = 'Finding computers…';
      else if (usable) {
        if (execution.source === 'network') statusText = networkNote;
      } else if (preparing) statusText = state.localModel?.progress?.message || !localPreparing && stageGapSentence(stageGap) || 'Model preparing…';
      else if (ended) statusText = `Your invite to ${guest.hostLabel} has ended.`;
      else if (blocked) statusText = `${OWN_DESKTOP_TITLE} is offline. Open Reploid on ${OWN_DESKTOP}.`;
      else if (freshVisitor && phase === 'searching') statusText = 'Finding computers…';
      else if (location === 'local') statusText = requestedModel?.localLoadError || localBindingLimitMessage(state.localModel?.error, requestedModel?.name) || state.localModel?.error || state.localDownloadIssue
        || (publicCanAnswer ? 'Not on this computer. A public computer can answer.' : notHereText);
      else if (phase === 'paused') statusText = 'Network paused.';
      else if (phase === 'searching') statusText = 'Finding computers…';
      else if (!waitsForAnyModel(state) && phase === 'observed') statusText = split?.text || stageGapSentence(stageGap, requestedModel && modelVariantLabel(requestedModel))
        || requestedModel && splitConnectingText(state, requestedModel)
        || `No eligible computer found for ${requestedModel ? modelVariantLabel(requestedModel) : 'this model'}.`;
      if (statusText && !usable && !blocked && location !== 'local' && state.localDownloadIssue && !shared && !split && !canAcquire && exhausted) statusText += ' ' + state.localDownloadIssue;
    }
    // The conversation's computer, when it cannot take the next message: say so by name, never route around it.
    const answering = pin?.kind === 'remote' ? pin : null;
    const idleHere = !busy && !thread?.closed && !preparing && !blocked;
    // Not while computers are still being found (after a reload): absence is not yet known, and a Send waits for it.
    const answererOffline = !!answering?.offline && idleHere && phase !== 'searching';
    if (answererOffline) statusText = `${answering.name} is offline.`;
    else if (answering?.routeChanged && idleHere) statusText = 'The computer that would answer changed.';
    else if (pin?.kind === 'local' && !pin.available && idleHere) statusText = requestedModel?.localLoadError || notHereText;
    // The pre-send notice names the pinned computer: what the person is told is exactly where Send goes.
    const lockedHost = lockedDestination(state), answeringNamed = answering ? answering.name : '';
    // Why this conversation cannot be answered now, before notes about the draft are added to the status line.
    const unavailableReason = statusText;
    const audienceFacts = { computation: privacy.computation, reader: answeringNamed, invited: !!lockedHost?.guest,
      local: privacy.recipients.kind === 'none' && !usable || location === 'local' || execution.usable && execution.source === 'local' && !blocked,
      operator: pairedOperator(state), named: privacy.recipients.kind === 'named', stages: !!selectedModel?.partition,
      usable, pool: !!selectedModel?.fleet };
    const disclosure = promptDisclosure({ site: 'composer', ...audienceFacts });
    // While a Send is held, the composer names what it waits for: capacity on the model shown, or a computer for it.
    const expired = intents.state().expired;
    const expiredShown = !held() && !!expired && expired.intentId !== dismissedExpiry && !usable;
    if (expiredShown) statusText = 'No computer answered in 30 seconds. Nothing was sent.';
    if (held()) statusText = usable && !ready ? 'Waiting for capacity.' : answering ? `Waiting for ${answering.name}…`
      : waitsForAnyModel(state) ? 'Finding computers…' : `Waiting for a computer running ${modelVariantLabel(selectedModel)}…`;
    if (send.awaitingSearch) statusText = 'Waiting for a computer that can search the web…';
    if (acquisition?.automatic && held() && acquiring) statusText = 'Waiting for a network computer. A model is downloading for this computer.';
    if (acquisition?.automatic && acquisition.phase === 'complete' && expired && expired.intentId !== dismissedExpiry
      && freshVisitor && !held() && draftText.trim() && usable && execution.source === 'local')
      statusText = 'Model ready here. Send your draft to use this computer.';
    const detailModel = sheet.open ? sheetModel : requestedModel;
    const answerLimit = describeAnswerLimits(state, detailModel, catalogModels);
    const activeModel = selectedModel || pinnedModel || models.find(model => modelKey(model) === current)
      || catalogModels.find(model => modelKey(model) === current) || requestedModel;
    // The one resolved route: where the request goes, whether it can go now, and what Send does. The placeholder,
    // the chip, the disclosure, the status line and the next action all read it.
    const destination = currentRoute(state);
    const runsHereNow = destination === 'device' || location === 'local' || execution.usable && execution.source === 'local' && !blocked;
    const findingFirst = settling || (freshVisitor || waitsForAnyModel(state)) && !(thread?.model || choice.model) && phase === 'searching' && !execution.usable;
    const computerName = runsHereNow ? 'This computer' : destination === 'desktop' ? (lockedHost?.guest ? lockedHost.label : OWN_DESKTOP_TITLE)
      : destination === 'named' ? 'Named computers' : selectedModel?.fleet ? execution.label : 'Contributors';
    const route = Object.freeze({
      destination: runsHereNow ? 'device' : destination === 'desktop' ? (lockedHost?.guest ? 'invited' : 'desktop') : destination,
      computer: computerName, restricted: destination === 'desktop' && !lockedHost?.guest,
      status: held() ? 'queued' : routeStatus,
      send: busy || thread?.closed ? 'none' : sendDisabled ? 'none' : sendMode
    });
    const modelDigest = findingFirst ? '' : activeModel ? `${computerName} · ${modelVariantLabel(activeModel)}` : '';
    // An invite link offers one action: join that computer. Until it is joined, nothing can be sent anywhere.
    const joiningHost = !!invite && guest?.status === 'joining';
    let statusHidden = !statusText || !!acquisitionText;
    if (held() || expiredShown) statusHidden = false;
    if (acquisitionText && !held()) statusHidden = true;
    if (invite && !inviteJoined) {
      statusHidden = false; acquisitionText = '';
      statusText = joiningHost ? `Connecting to ${guest.hostLabel}…` : guest?.error || 'Invited. Join to send messages to this computer.';
    }
    const nextActions = [
      ['join', !!invite && !inviteJoined && !joiningHost],
      ['cancel-queued', !!held()],
      ['cancel-download', acquiring],
      // The conversation's own computer comes first: Retry waits for it; another model is only a choice after it.
      ['retry', !busy && !preparing && !thread?.closed && answererOffline],
      ['review-shared', !!(split || shared)],
      ['network-opt-in', !busy && !usable && !preparing && !acquiring && !thread?.closed
        && (publicCanAnswer || (!!thread && (privacy.placement === 'local-only' || privacy.recipients.kind === 'none')))],
      ['download-local', !busy && canAcquire && !thread?.closed],
      ['retry', !busy && !preparing && location !== 'local' && !thread?.closed && (answererOffline || !usable && phase === 'paused')]
    ];
    const offeredAction = nextActions.find(([, eligible]) => eligible)?.[0] ?? null;
    // One recovery surface. While the latest turn failed and Retry cannot run, that turn's row states why and
    // carries the way on; the composer then repeats neither. A held or expired Send, an invite and a running
    // download keep the composer's own status, which is about them.
    const nextLabels = {
      join: invite ? `Join ${describeCircleHost(invite.hostLabel, invite.hostPeerId).hostLabel}` : 'Join',
      reviewShared: split?.label ?? (shared ? `See ${modelVariantLabel(shared)} options` : ''),
      downloadLocal: ['failed', 'cancelled'].includes(acquisition?.phase) ? 'Retry download' : 'Download model',
      retry: answererOffline ? 'Retry' : 'Reconnect',
      retryPending: !!retryPending
    };
    // "Choose where this runs" is the screen's own label, so that action carries none.
    const recoveryLabel = { 'review-shared': nextLabels.reviewShared, 'download-local': nextLabels.downloadLocal, retry: nextLabels.retry }[offeredAction] ?? '';
    const recovery = !busy && !held() && !expiredShown && !(invite && !inviteJoined) && !acquiring && !acquisitionText
      && (offeredAction === null || RECOVERY_ACTIONS.has(offeredAction))
      ? { note: unavailableReason || NO_ANSWERING_COMPUTER,
        action: offeredAction ? { kind: offeredAction, label: recoveryLabel, pending: offeredAction === 'retry' && nextLabels.retryPending } : null }
      : null;
    // Retry of the latest reply goes to the computer it was sent to (chat-session.js retry); while that computer is
    // offline its row says so, offers Retry (reconnect) and, only if another computer serves the model, asks first.
    const latestAttempt = thread?.attempts.at(-1);
    const retryTarget = answererOffline && latestAttempt
      ? { attemptId: latestAttempt.id, note: `${answering.name} is offline.`, others: answering.others,
        reviewModelLabel: !answering.others && !lockedDestination(state) && nextLabels.reviewShared || null,
        action: { kind: 'retry', label: 'Retry', pending: !!retryPending } } : null;
    const messageRows = transcript.update(thread, { usable: canRetryNow, busy, state, getSources: session.getDocumentSources, recovery, retryTarget });
    const recoveryInTranscript = !!messageRows.at(-1)?.recovery;
    const nextAction = recoveryInTranscript ? null : offeredAction;
    if (recoveryInTranscript) { statusText = ''; statusHidden = true; }
    const optionalAction = optionalDownload && nextAction !== 'download-local' && nextAction !== 'cancel-download' ? 'download-local' : null;
    const { contextView, completedTurns } = projectContextPreview(state, { thread, busy, location, privacy, requestedModel, activeModel });
    const startingHidden = !!(state.history?.mode === 'refused' || thread?.messages.length
      || thread?.closed || runningIds.includes(thread?.id) || state.comparisonPhase);
    const composer = {
      answerOnLabel: WEB_SETTINGS.answerChoice.label,
      readyModelCount: readyModelCount(models, route, privacy, { startingHidden, statusHidden, nextAction, acquisitionText, errorText }),
      draft: draftText, files: files.map(file => ({ name: file.name, size: file.size ?? file.text?.length ?? 0 })), attachmentsPending: attachmentReader.pending,
      attachmentHelp: attachmentHelp || files.length > 0, attachmentHelpText: ATTACHMENT_HELP,
      placeholder: 'Message…',
      send: { visible: !busy, disabled: sendDisabled, mode: route.send },
      route,
      // Send and Stop share the same composer slot, even when the active answer is offscreen.
      stop: { visible: busy },
      // The host's held Send, as it reports it: held until `expiresAt`, or expired with nothing sent.
      sendIntent: held() ? { status: 'held', expiresAt: intents.state().intent.expiresAt }
        : intents.state().expired ? { status: 'expired', expiresAt: intents.state().expired.expiredAt } : null,
      chip: {
        visible: models.length > 0, caption: !activeModel, findingFirst,
        // The selection the composer would send with now (the vanilla page's hidden model select).
        selectionId: current || null,
        source: findingFirst ? '' : activeModel ? computerName : '',
        name: findingFirst ? 'Finding computers…' : activeModel ? modelVariantLabel(activeModel) : '',
        // The computer that will answer (or answered last), when exactly one is known.
        computer: findingFirst || !activeModel ? '' : answeringNamed,
        availability, label: modelDigest ? `Answer on ${answeringNamed && activeModel ? `${answeringNamed} · ${modelVariantLabel(activeModel)}` : modelDigest}, ${availabilityText}`
          : findingFirst ? 'Answer on, Finding computers' : 'Answer on',
        activity: execution.status === 'ready' && !blocked && !settling ? 'ready' : 'idle', executionSource: execution.source
      },
      // The chip beside "Answer on" always names the thread's protection (and "Your computers" when it runs only there).
      privacy: { label: `Who can read it: ${named.label}`,
        caption: promptDisclosure({ site: 'audience', ...audienceFacts }),
        exposure: promptExposure(audienceFacts), disabled: privacyDisabled },
      status: { text: statusHidden ? '' : statusText },
      acquisition: { text: acquisitionText, progress },
      nextAction,
      // "Ask another computer" for the draft, beside Retry, while the pinned computer cannot take it; a failed turn's
      // row offers its own instead.
      alternative: elsewhereReady && !recoveryInTranscript && draftText.trim() ? { label: ASK_ANOTHER_COMPUTER } : null,
      optionalAction,
      nextLabels,
      disclosure: thread?.closed ? '' : disclosure,
      consent: buildPreSendConsent({ state, selectedModel, execution, disclosure, blocked, usable, threadClosed: !!thread?.closed }),
      routeAlternatives: held() ? [] : routeAlternatives({ current: currentRoute(state), model: requestedModel, desktop: pairedDesktop(state), busy,
        closed: !!thread?.closed, searching: phase === 'searching', fresh: freshVisitor }),
      executionSettingsReset: thread?.executionSettingsReset === true,
      startingPrompt: startingHidden || !startingPrompt ? null
        : { text: startingPrompt, texts: startingPrompts, inert: !!(draftText.trim() || files.length) },
      error: errorText || unrefused(state.storageError || ''),
      answerLimit,
      context: contextView
    };
    return Object.freeze({
      selectedId: state.selectedId, threadClosed: !!thread?.closed, busy, hasMessages: !!thread?.messages.length,
      composer,
      sheet: sheet.open ? projectSheet(state) : { open: false },
      privacy: privacyChoice.project(state, disclosure),
      rename: threadList.renameView(),
      download: downloads.view(),
      remotePermission: remotePermissionView(thread),
      threads: threadList.project(state, catalogModels),
      messages: messageRows,
      canExport: !!thread?.messages.length,
      draftContext: contextPrompt,
      carryForward: projectCarryForward(carryForward, thread, completedTurns, draftText),
      focus
    });
  }

  /** The context preview of the current draft (scheduled, keyed, stale-safe) and the thread's completed turns. */
  function projectContextPreview(state, { thread, busy, location, privacy, requestedModel, activeModel }) {
    const previewModel = thread?.model || requestedModel || activeModel || null;
    const previewArgs = previewModel && !busy && !thread?.closed && (thread?.messages.length || draftText.trim() || files.length) ? {
      threadId: thread?.id ?? null, content: draftText.trim(), attachments: files.map(file => ({ name: file.name, text: file.text ?? '' })),
      model: previewModel, contextPrompt: contextPrompt || undefined, sharingScope: location === 'local' ? 'local' : 'mesh',
      executionLocation: location, privacy } : null;
    if (!busy) scheduleContextPreview(previewArgs && JSON.stringify([previewArgs.threadId, thread?.messages.length ?? 0, thread?.attempts.at(-1)?.status ?? null,
      previewModel.id, modelIdentity(previewModel), previewArgs.content, previewArgs.attachments.map(file => [file.name, file.text.length]),
      previewArgs.contextPrompt ?? null, location, previewArgs.searched, privacy, state.localModel?.phase ?? null, state.localModel?.modelIdentity ?? null]), previewArgs);
    const completedTurns = thread ? thread.messages.filter(message => message.status === 'completed' && ['user', 'assistant'].includes(message.role) && message.content) : [];
    const contextView = contextPreview && (previewArgs || busy) ? Object.freeze({ text: contextPreview.text, detail: contextPreview.detail,
      state: contextPreview.state, basis: contextPreview.basis, replyTokens: contextPreview.replyTokens, percent: contextPreview.percent, pending: contextPreview.key !== contextKey,
      carryForward: contextPreview.carryForward && completedTurns.length > 0 && !busy }) : null;
    return { contextView, completedTurns };
  }
  // ---- commands ----
  /**
   * Sends the draft, or holds it for a computer. `anyComputer` is the person's "Ask another computer" while the
   * conversation's pinned computer cannot take it: the host lets placement choose and asks them to approve that
   * computer first (chat-session.js send); nothing else ever sends a pinned conversation elsewhere.
   * `searchWaited`: this Send already waited for a search offer while it was held.
   */
  function submitDraft(intent = null, { anyComputer = false, searchWaited = false } = {}) {
    // A closed screen sends nothing, whether the Send was pressed or held for a computer.
    if (disposed) return;
    const content = draftText.trim(), state = sessionState, original = draftText, finding = searchingNow(state);
    if (!content || attachmentReader.pending || submitting() || (state.runningIds || []).includes(state.selectedId)) return;
    if (intent ? !readyForQueuedSend(state, intent) : anyComputer ? !elsewhereReady || !state.activeThread : sendDisabled) return;
    const model = findModelSelection(state.models, currentKey, pinnedSelection(state));
    if (!intent && !state.activeThread && viewState.privacy === undefined && !viewState.privacyTouched && !lockedDestination(state)
      && !modelExecutionState(model, effectiveLocation(state)).usable
      && !(finding && canWaitForPublicModel(state, model, effectiveLocation(state)))) {
      openDestination({ forSend: true });
      return;
    }
    if (!intent && !anyComputer && (provisionalChoice(state) || finding && !(modelExecutionState(model, effectiveLocation(state)).usable && pinServes(state, model)))
      && canWaitForPublicModel(state, model, effectiveLocation(state))) {
      // The host records the intent for the current selection; nothing else is created until a route is ready.
      reportSelection(state);
      let created;
      try { created = intents.hold({ threadId: state.selectedId ?? null }); } catch { return; }
      send = { kind: 'held', intentId: created.intentId, scope: queueScope(state, model), search: searchDestination(), scheduled: false };
      notify();
      return;
    }
    const pinned = state.activeThread?.model || (waitsForAnyModel(state) ? null : choice.model || viewState.draftModel);
    if (!model || pinned?.identity && modelIdentity(model) !== modelIdentity(pinned)) return;
    // Right before dispatch the host checks the intent's deadline, selection revision and pinned artifact; a refusal
    // dispatches and creates nothing, and the typed text stays.
    if (intent) {
      const refusal = intents.claim(intent.intentId, { model, threadId: state.selectedId ?? null });
      if (refusal) { send = IDLE; notify(); return; }
    }
    const location = intent && !pinnedRemote(state) ? 'network' : effectiveLocation(state), reviewedPrivacy = explicitPrivacy(state);
    const asked = files.length ? null : askedWebSearch(content);
    const lookedUp = asked ?? webSearchTopic(content);
    let searchTarget = files.length ? null : searchDestination();
    const submission = { kind: 'submitting' };
    // A press while a question is held sends it now: the old intent must not expire as unsent later. The destination
    // above was read first, since it depends on the hold.
    if (!intent) dropHold();
    send = submission;
    const endSubmit = () => { if (send === submission) send = IDLE; };
    const revision = composerRevision, origin = state.selectedId, attachments = files.map(file => ({ ...file }));
    // A failed Send restores its draft only where it started, or in the conversation it was creating there.
    const earlier = new Set((state.threads || []).map(item => item.id));
    const startedHere = () => selectedId === origin || origin == null && !earlier.has(selectedId);
    let draftCleared = false, createdThreadId = origin;
    const sameDraft = entry => !!entry && entry.text === original && entry.files.length === attachments.length
      && entry.files.every((file, index) => file?.name === attachments[index]?.name && file?.text === attachments[index]?.text);
    const heldIntentStillValid = (latest, targetThreadId) => {
      const current = latest.models?.find(item => modelKey(item) === modelKey(model));
      const threadLocation = targetThreadId == null ? location : latest.activeThread?.permissions?.executionLocation;
      const threadPrivacy = targetThreadId == null ? reviewedPrivacy : latest.activeThread?.privacy;
      return !disposed && composerRevision === revision && selectedId === targetThreadId
        && latest.remoteNetworkId === state.remoteNetworkId && latest.remoteAnswersEnabled === state.remoteAnswersEnabled
        && (threadLocation === 'network' || targetThreadId != null && pinnedRemote(latest)) && allowsOpenPlaintext(threadPrivacy)
        && modelIdentity(current) === modelIdentity(model)
        && current?.networkAvailability === 'ready' && reachableNow(current) && pinServes(latest, current);
    };
    const dispatch = async () => {
      try {
        const sharingScope = location === 'local' ? 'local' : 'mesh';
        const target = state.activeThread || { model, permissions: { sharingScope, executionLocation: location } };
        // Without this wait the model would be told of no search and would answer that it cannot browse.
        const wait = searchTarget || attachments.length || searchWaited || !searchMayArrive(reviewedPrivacy, target.model) ? 0 : searchWait(asked);
        const waited = searchWaited || wait > 0;
        if (wait > 0) {
          // The page stays usable: another destination or model picked meanwhile must not receive this question.
          const picked = modelIdentity(choice.model);
          const moved = () => JSON.stringify(explicitPrivacy(sessionState)) !== JSON.stringify(reviewedPrivacy)
            || modelIdentity(choice.model) !== picked;
          submission.awaitingSearch = true; notify();
          await searchArrival(wait, () => composerRevision !== revision || selectedId !== origin || moved() || !searchMayArrive(reviewedPrivacy, target.model));
          submission.awaitingSearch = false;
          if (disposed || composerRevision !== revision || selectedId !== origin) return;
          if (moved()) throw new Error('Answer destination changed. Review it before sending.');
          searchTarget = searchDestination();
          if (!asked && !searchTarget && searchMayArrive(reviewedPrivacy, target.model)) noFirstOffer = true;
        }
        let allowed = null;
        const allow = async route => {
          try { allowed = await prepareSearch(target.model, target.permissions?.sharingScope, route, location, lookedUp); }
          catch { allowed = null; /* Search is optional. A route that cannot be authorized is never offered. */ }
        };
        const searchable = route => !!searchTarget && !!session.canOfferAutomaticSearch?.({ model: target.model, content: lookedUp, route,
          sharingScope: target.permissions?.sharingScope, executionLocation: location, privacy: reviewedPrivacy });
        // A Send with no search to permit goes out in this same step.
        if (searchable(searchRouteNow())) await allow(searchRouteNow());
        // First offers can come together, and a preferred service just after the one this Send waited for.
        if (waited && searchTarget !== searchDestination() && composerRevision === revision) {
          searchTarget = searchDestination(); allowed = null;
          if (searchable(searchRouteNow())) await allow(searchRouteNow());
        }
        if (asked && !searchTarget && waited) throw new Error(NO_SEARCH_COMPUTER);
        if (allowed && (searchTarget !== searchDestination() || composerRevision !== revision)) throw new Error('Search destination changed. Review it before sending.');
        if (intent && !heldIntentStillValid(sessionState, origin)) {
          if (!disposed && selectedId === origin && composerRevision === revision) await saveDraft();
          return;
        }
        const created = state.selectedId || session.createThread({ model, sharingScope, executionLocation: location, privacy: reviewedPrivacy, contextPrompt: contextPrompt || undefined });
        const threadId = typeof created?.then === 'function' ? await created : created;
        createdThreadId = threadId;
        if (selectedId === threadId) {
          const current = composerRevision === revision ? { text: original, files: attachments } : drafts.get(origin);
          if (current) { draftText = current.text; files = current.files; notify(); }
        }
        if (intent && !heldIntentStillValid(sessionState, threadId)) {
          if (!disposed && selectedId === threadId && composerRevision === revision) await saveDraft();
          return;
        }
        if (allowed && (searchTarget !== searchDestination() || state.remoteNetworkId !== sessionState.remoteNetworkId)) throw new Error('Search destination changed. Review it before sending.');
        const committed = sessionState.threads?.find(item => item.id === threadId);
        if (disposed || selectedId != null && selectedId !== threadId
          || location !== 'local' && (state.remoteNetworkId !== sessionState.remoteNetworkId || state.remoteAnswersEnabled !== sessionState.remoteAnswersEnabled)
          || committed?.model && modelIdentity(committed.model) !== modelIdentity(model)
          || committed?.privacy && JSON.stringify(committed.privacy) !== JSON.stringify(reviewedPrivacy)) {
          throw new Error('Answer destination changed. Review it before sending.');
        }
        const sendOptions = { ...(allowed ? { search: { ...allowed, mode: asked ? 'first' : 'auto' } } : state.remoteAnswersEnabled === false ? { askBeforeRemote: true } : {}),
          ...(anyComputer ? { anyComputer: true } : {}) };
        const completion = session.send(threadId, content, attachments, ...(Object.keys(sendOptions).length ? [sendOptions] : []));
        completion.catch(() => {});
        if (completion.admitted) await completion.admitted;
        if (composerRevision === revision && selectedId === threadId) {
          draftCleared = true; draftText = ''; files = [];
          if (origin == null) { drafts.delete(null); viewState.draftModel = null; }
          drafts.delete(threadId);
          const clears = [origin == null ? session.saveDraft?.(null, null) : null, session.saveDraft?.(threadId, null)];
          endSubmit(); notify();
          await Promise.allSettled(clears);
        } else if (![origin, threadId].includes(selectedId)) {
          if (origin == null && (!drafts.has(null) || sameDraft(drafts.get(null)))) {
            drafts.delete(null); viewState.draftModel = null;
            await session.saveDraft?.(null, null);
          }
          if (!drafts.has(threadId) || sameDraft(drafts.get(threadId))) {
            drafts.delete(threadId);
            await session.saveDraft?.(threadId, null);
          }
        }
        endSubmit(); notify(); await completion;
      } catch (cause) {
        if (!draftCleared && !disposed && composerRevision === revision && startedHere()) {
          draftText = original;
          files = attachments;
          drafts.set(selectedId, { text: original, files: attachments });
          if (origin == null && selectedId !== null && selectedId === createdThreadId) {
            Promise.resolve(session.saveDraft?.(selectedId, { text: original, files: attachments }))
              .catch(() => { /* Best-effort persistence: never mask the original Send failure. */ });
          }
        } else if (!draftCleared && !disposed && origin == null && createdThreadId != null
          && selectedId !== createdThreadId && !drafts.has(createdThreadId)) {
          const restored = { text: original, files: attachments };
          drafts.set(createdThreadId, restored);
          Promise.resolve(session.saveDraft?.(createdThreadId, restored))
            .catch(() => { /* Best-effort persistence: never mask the original Send failure. */ });
        }
        throw cause;
      } finally { endSubmit(); notify(); }
    };
    notify();
    void dispatch().catch(error);
  }

  /**
   * Retry while the conversation's computer is offline: the typed draft waits for that computer (a held send, bounded by
   * its intent's 30 s) and goes to it when it returns; it never goes to another one.
   */
  function holdForPinnedComputer() {
    const state = withComputerLabels(sessionState, session), thread = state.activeThread;
    if (!thread || !draftText.trim() || submitting() || !pinnedRemote(state)) return;
    const model = findModelSelection(state.models, currentKey, pinnedSelection(state));
    if (!holdable(state, model, effectiveLocation(state))) return;
    reportSelection(state);
    let created;
    try { created = intents.hold({ threadId: state.selectedId ?? null }); } catch { return; }
    send = { kind: 'held', intentId: created.intentId, scope: queueScope(state, model), search: searchDestination(), scheduled: false };
  }
  const openPicker = (alternative = null) => {
    stopModelLookup();
    pickerRevision++;
    dropHold();
    recoverySelection = alternative;
    pickerTouched = !!alternative;
    pickerModelImplied = false;
    const state = sessionState;
    // The sheet opens on the current model. It is a pick only if the person picked it earlier, or picks one here.
    pickerPicked = !state.activeThread && !!choice.model && !choice.automatic;
    pickerModel = alternative || currentModelForPicker(state) || state.defaultModel || null;
    const key = destinationKey(state);
    pickerLocation = alternative ? 'network'
      : key === 'device' || modelExecutionState(pickerModel, effectiveLocation(state)).source === 'local' ? 'local' : 'network';
    pickerChoice = pickerLocation === 'local' ? 'device' : alternative || key === 'device' ? 'contributors' : key;
    stagedDestination = null;
    sheet = { open: true, title: WEB_SETTINGS.answerChoice.label, detailsOpen: false };
    readGraphics();
    requestFocus('sheet');
  };
  const openDestination = ({ forSend = false } = {}) => {
    if (privacyDisabledNow()) return;
    sendAfterDestination = forSend;
    openPicker();
    sheet = { ...sheet, title: forSend ? 'Where should this run?' : WEB_SETTINGS.answerChoice.label };
    notify();
  };
  const privacyDisabledNow = () => {
    const state = sessionState, thread = state.activeThread;
    return (state.runningIds || []).includes(thread?.id) || !!state.comparisonPhase || !!thread?.closed;
  };
  const closePicker = () => { stopModelLookup(); sheet = { open: false, title: WEB_SETTINGS.answerChoice.label }; fitRequest?.abort(); fitKey = null; requestFocus('answer-on'); notify(); };
  const desktopRecipient = state => lockedDestination(state)?.id ?? state.ownerPairing?.hostParticipantId ?? null;
  const destinationPolicy = (key, state) => {
    if (key === 'device') return localPolicy;
    if (key !== 'desktop') return openPolicy();
    const recipient = desktopRecipient(state);
    if (!recipient) throw new Error('That desktop is no longer available. Nothing was changed.');
    return createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [recipient] }, computation: 'plaintext' });
  };
  const applyDraftDestination = key => {
    viewState.privacyTouched = true;
    viewState.privacy = destinationPolicy(key, sessionState);
    executionLocation = viewState.executionLocation = key === 'device' ? 'local' : 'network';
  };
  const applyDestination = async key => {
    const state = sessionState, privacy = destinationPolicy(key, state);
    viewState.privacyTouched = true;
    if (state.activeThread) {
      await session.setExecutionPrivacy(state.activeThread.id, privacy);
      await session.setExecutionLocation(state.activeThread.id, key === 'device' ? 'local' : 'network');
    } else {
      viewState.privacy = privacy;
      executionLocation = viewState.executionLocation = key === 'device' ? 'local' : 'network';
    }
  };
  const resumeAfterChoice = () => { if (sendAfterDestination) { sendAfterDestination = false; submitDraft(); } };
  /** Computers can select a live public model. It cannot opt a chat into public execution or send its draft. */
  const chatWithModel = key => {
    const state = sessionState;
    if (privacyDisabledNow() || changingModel || submitting() || attachmentReader.pending) {
      error('This conversation cannot change models right now.'); return;
    }
    const target = networkChatTarget(state, key, pinnedSelection(state), {
      local: destinationKey(state) === 'device', restricted: blockFor(state) || !allowsOpenPlaintext(explicitPrivacy(state))
    });
    if (target.error) { error(target.error); return; }
    pickModel(target.model);
    if (target.local) notify(); else commitOnNetwork();
  };
  function pickModel(model) {
    sendAfterDestination = false;
    openPicker();
    pickerTouched = true;
    pickerPicked = true;
    pickerModel = model;
  }
  function commitOnNetwork() {
    pickerLocation = 'network';
    pickerChoice = 'contributors';
    sheet = { ...sheet, open: false };
    commitPickerChoice();
  }
  function commitPickerChoice() {
    if (changingModel || attachmentReader.pending) return;
    const next = modelKey(pickerModel), picked = pickerPicked;
    const state = sessionState;
    if (recoverySelection && !matchesRecovery(state)) { notify(); return; }
    const model = (state.models || []).find(item => matchesModelSelection(item, next, pickerModel) && (modelExecutionState(item, pickerLocation).usable
      || pickerLocation === 'local' && state.activeThread?.permissions?.sharingScope === 'local' && isDownloadableBaseModel(item) && !state.localDownloadIssue));
    if (!model) {
      const wanted = findModelSelection(state.models, next, pickerModel);
      if (pickerLocation !== 'network' && wanted && downloadableHere(wanted, state)) { sheet = { open: false, title: WEB_SETTINGS.answerChoice.label }; reviewLocalDownload(wanted); return; }
      notify(); return;
    }
    const staged = stagedDestination && stagedDestination !== destinationKey(state) ? stagedDestination : null;
    if (staged && !state.activeThread) applyDraftDestination(staged);
    const privacy = staged ? destinationPolicy(staged, state) : explicitPrivacy(state);
    const location = pickerChoice === 'device' ? 'local' : pickerChoice ? 'network' : privacy?.placement === 'local-only' ? 'local' : pickerLocation;
    const origin = selectedId, revision = composerRevision;
    changingModel = true; notify();
    void act(async () => {
      try {
        if (disposed || selectedId !== origin || composerRevision !== revision) return;
        // A conversation keeps the exact files it began on: other files under the same name start a new one, like another model.
        if (state.activeThread && modelKey(state.activeThread.model) === next && state.activeThread.model.identity === model.identity) {
          if (staged) await applyDestination(staged);
          await session.setExecutionLocation(state.activeThread.id, location);
          rememberChoice(model, privacy, location, picked || !state.activeThread.automaticModel);
          closePicker(); requestFocus('composer'); resumeAfterChoice(); return;
        }
        const pendingDraft = { text: draftText, files: structuredClone(files) };
        await saveDraft();
        if (disposed || selectedId !== origin || composerRevision !== revision) return;
        if (recoverySelection && !matchesRecovery(sessionState)) return;
        let destination = origin;
        if (origin != null) {
          const existing = drafts.get(null) || session.getDraft?.(null);
          if (existing?.text || existing?.files.length) {
            destination = await session.createThread({ model, executionLocation: location, sharingScope: location === 'local' ? 'local' : 'mesh', privacy });
          } else {
            await session.select(null);
            destination = null;
          }
          if (disposed || selectedId !== destination || composerRevision !== revision) return;
          draftText = pendingDraft.text; files = pendingDraft.files;
          await saveDraft();
          if (disposed || selectedId !== destination) return;
        }
        viewState.privacy = privacy;
        setChosen(model, !picked); choice.remembered = null; choice.waiting = false;
        executionLocation = location; viewState.executionLocation = executionLocation;
        rememberChoice(model, privacy, location, picked);
        closePicker(); requestFocus('composer');
        resumeAfterChoice();
      } finally {
        changingModel = false; stagedDestination = null;
        notify();
      }
    });
  }
  const runAnswerAction = action => {
    if (changingModel || attachmentReader.pending) return;
    const state = sessionState;
    if (action === 'commit') { commitPickerChoice(); return; }
    if (action === 'download') { downloadHere(); return; }
    if (action === 'use-available') {
      const alternative = !lockedDestination(state) && !blockFor(state)
        ? recoverySharedModel(state, modelKey(pickerModel), pickerLocation, explicitPrivacy(state)) : null;
      if (alternative) {
        pickerRevision++; pickerTouched = true; pickerPicked = true; pickerModelImplied = false; pickerModel = alternative;
      }
      notify(); return;
    }
    if (action !== 'use-contributors' && action !== 'use-device') { notify(); return; }
    pickerRevision++; pickerTouched = true;
    if (action === 'use-device') { pickerLocation = 'local'; pickerChoice = 'device'; stagedDestination = null; }
    else { viewState.privacyPreset = 'standard'; pickerLocation = 'network'; pickerChoice = 'contributors'; stagedDestination = 'contributors'; }
    const kept = pickerModel;
    pickerModel = modelForLocation(state.models, pickerModel, pickerLocation, { state, canDownload });
    if (modelKey(pickerModel) !== modelKey(kept)) pickerPicked = false;
    pickerModelImplied = true;
    commitPickerChoice();
  };
  // A confirmed chat download selects that exact artifact and this computer, without sending the draft.
  // A later navigation or model choice takes precedence over a download finishing in the background.
  const reviewLocalDownload = (model, { keepSheet = false } = {}) => {
    const state = sessionState;
    const revision = ++pickerRevision;
    const origin = state.selectedId, identity = modelIdentity(model);
    dropHold();
    sendAfterDestination = false;
    downloads.open(modelKey(model), {
      keepSheet,
      isCurrent(id) {
        const current = sessionState;
        return !disposed && pickerRevision === revision && current.selectedId === origin && (!keepSheet || sheet.open) && id === modelKey(model)
          && !current.activeThread?.closed && !(current.runningIds || []).includes(origin)
          && current.models?.some(item => modelIdentity(item) === identity);
      },
      onStored() {
        const stored = sessionState.models?.find(item => modelIdentity(item) === identity);
        errorText = '';
        if (!modelExecutionState(stored, 'local').usable) return;
        pickerModel = stored; pickerTouched = true; pickerPicked = true; pickerModelImplied = false;
        pickerLocation = 'local'; pickerChoice = 'device'; stagedDestination = 'device'; recoverySelection = null;
        commitPickerChoice();
      }
    });
  };
  const downloadHere = () => {
    if (changingModel || attachmentReader.pending) return;
    const state = sessionState;
    const model = state.models?.find(item => modelIdentity(item) === modelIdentity(pickerModel));
    if (!model || !downloadableHere(model, state) || busyAcquisition(state)) { notify(); return; }
    const keepSheet = pickerLocation === 'network';
    if (!keepSheet) closePicker();
    reviewLocalDownload(model, { keepSheet });
  };

  // ---- "Who can read it?" (privacy-dialog.js) ----
  const privacyChoice = createPrivacyDialog({ session, getState: () => sessionState, viewState, notify, requestFocus, presetContext, explicitPrivacy,
    blocked: () => submitting() || privacyDisabledNow(),
    beforeOpen: () => { dropHold(); if (sheet.open) sheet = { open: false, title: WEB_SETTINGS.answerChoice.label }; },
    setDraftLocation: location => { executionLocation = viewState.executionLocation = location; } });

  // ---- the Threads list (threads.js) ----
  const threadList = createThreadList({ session, getState: () => sessionState, notify, now, act, requestFocus, saveDraft, viewState,
    disposed: () => disposed });

  // ---- the reviewed download (download-dialog.js) ----
  const downloads = createDownloadDialog({ session, getState: () => sessionState, notify, requestFocus, act,
    sheetOpen: () => sheet.open, disposed: () => disposed });

  // What this computer can run depends on its GPU's limits, so they are read once someone looks at answering here.
  function readGraphics() {
    if (!sessionState.localGraphics) queueMicrotask(() => { if (!disposed) session.checkLocalGraphics?.()?.catch?.(() => {}); });
  }
  const unsubscribe = session.subscribe(state => { sessionState = state; if (executionLocation === 'local') readGraphics(); notify(); });
  // The host's intents change on their own (expiry); the page re-reads after the change that caused it returns.
  const unsubscribeIntents = intents.subscribe(() => queueMicrotask(notify));
  const unsubscribeSearch = search && session.searchPermissionRequest ? search.subscribe(() => notify()) : () => {};
  if (search && search.state().state === 'unknown') void search.refresh();
  const unsubscribeWebSearch = webSearch ? webSearch.subscribe(() => notify()) : () => {};
  const unsubscribeBrowserSearch = browserSearch ? browserSearch.subscribe(() => notify()) : () => {};
  snapshot = project(advance());

  const thread = () => sessionState.activeThread;
  const approval = createRemoteApproval({ session, thread, act });
  const api = {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** The draft text as typed: it pins the model a new thread starts with and drops a queued Send. */
    setDraft(text) {
      draftText = text; composerRevision++;
      // The expired held Send's notice stays until the person edits the text it kept.
      dismissedExpiry = intents.state().expired?.intentId ?? dismissedExpiry;
      if (text.trim()) pinDraftModel(sessionState);
      dropHold();
      try { observe(saveDraft()); } catch (cause) { error(cause); }
      notify();
    },
    useStartingPrompt(text) { api.setDraft(text); requestFocus('composer'); notify(); },
    attach(chosen) {
      const list = [...chosen];
      if (list.length) pinDraftModel(sessionState);
      observe(attachmentReader.enqueue(list));
    },
    showAttachmentHelp() { if (!attachmentHelp) { attachmentHelp = true; notify(); } },
    removeFile(index) { files.splice(index, 1); composerRevision++; void act(async () => { await saveDraft(); notify(); }); },
    send() { submitDraft(); },
    /** The draft goes to another computer than the conversation's offline one, approved for that computer first. */
    askAnotherComputer() { submitDraft(null, { anyComputer: true }); },
    stop() { void act(() => session.cancel(sessionState.selectedId)); },
    cancelQueuedSend() { dropHold(); notify(); },
    retryConnection() {
      dismissedExpiry = intents.state().expired?.intentId ?? dismissedExpiry;
      dropHold(); retryPending = true;
      holdForPinnedComputer();
      notify();
      clearTimeout(retryDeadline);
      const deadline = retryDeadline = setTimeout(() => { retryPending = false; notify(); }, 8000);
      void Promise.resolve().then(() => session.connect()).catch(cause => error(cause.message))
        .finally(() => { clearTimeout(deadline); retryPending = false; notify(); });
    },
    cancelDownload() { session.cancelModelDownload?.(); },
    downloadLocal() {
      const state = sessionState;
      const model = state.activeThread?.model || (state.models || []).find(item => modelKey(item) === currentKey) || choice.model || state.defaultModel;
      if (model) {
        if (sheet.open) closePicker();
        reviewLocalDownload(model);
      }
    },
    reviewSharedModel() {
      const splits = offeredSplits(sessionState), alternative = splits[0] ?? sharedAlternative(sessionState);
      if (!alternative || lockedDestination(sessionState) || privacyDisabledNow()) return;
      // A draft takes the one ready split at once; nothing is sent until Send. A conversation reviews it first, as another
      // model starts a new one. Several splits are a choice for the picker.
      if (splits.length === 1 && !sessionState.activeThread) { pickModel(splits[0]); commitOnNetwork(); return; }
      sendAfterDestination = false;
      openPicker(splits.length > 1 ? null : alternative); notify();
    },
    reviewNetworkExecution() { openDestination({ forSend: true }); },
    takeRouteAlternative(key) {
      pickerChoice = null;
      void act(async () => {
        await applyDestination(key);
        if (sheet.open) closePicker();
        requestFocus('composer'); notify();
      });
    },
    joinHost() {
      const invite = viewState.guestInvite;
      if (!invite || !session.guestJoin) return;
      void session.guestJoin.join({ hostPeerId: invite.hostPeerId, token: invite.token, hostLabel: invite.hostLabel, roomId: invite.roomId })
        .then(() => { viewState.guestInvite = null; requestFocus('composer'); notify(); })
        .catch(() => notify());
    },
    // The "Answer on" sheet.
    chatWithModel,
    openSheet() { if (!privacyDisabledNow()) { sendAfterDestination = false; openPicker(); notify(); } },
    closeSheet() { sendAfterDestination = false; closePicker(); },
    setSheetDetails(open) { sheet = { ...sheet, detailsOpen: open }; notify(); },
    pickComputer(computer) {
      stopModelLookup();
      const current = sessionState;
      if (computer === 'desktop' && !desktopRecipient(current)) { error('That desktop is no longer available. Nothing was changed.'); return; }
      pickerTouched = true; pickerRevision++;
      pickerLocation = computer === 'local' ? 'local' : 'network';
      pickerChoice = computer === 'local' ? 'device' : computer === 'desktop' ? 'desktop' : 'contributors';
      stagedDestination = null;
      pickerModelImplied = computer !== 'desktop';
      const kept = pickerModel;
      if (computer !== 'desktop') pickerModel = modelForLocation(current.models, pickerModel, pickerLocation, { state: current, canDownload });
      // A model that came with the computer is not the person's pick.
      if (modelKey(pickerModel) !== modelKey(kept)) pickerPicked = false;
      if (computer === 'network' && blockFor(current)) { notify(); return; }
      if (!current.activeThread) applyDraftDestination(pickerChoice);
      notify();
      void act(async () => { if (sessionState.activeThread) await applyDestination(pickerChoice); notify(); });
    },
    /** A model row: `browsing` (arrow keys) stages it without committing; a tap, click or Enter applies it. */
    pickModel(key, { browsing = false } = {}) {
      stopModelLookup();
      const state = sessionState;
      const selected = findModelSelection(state.models, key, modelKey(pickerModel) === key ? pickerModel : null);
      if (!selected) { notify(); return; }
      pickerRevision++;
      if (modelKey(recoverySelection) !== key) recoverySelection = null;
      pickerTouched = true; pickerModelImplied = false;
      pickerModel = selected;
      pickerPicked = true;
      const side = locationForModel(pickerModel, pickerLocation, { block: blockFor(state), choice: pickerChoice });
      const moved = side !== (pickerLocation === 'local' ? 'local' : 'network');
      if (moved) { pickerLocation = side; pickerChoice = side === 'local' ? 'device' : 'contributors'; stagedDestination = side === 'network' ? 'contributors' : null; }
      notify();
      const usable = modelExecutionState(pickerModel, pickerLocation).usable;
      maybeLookUpPickedModel(state, key, browsing, usable);
      if (browsing || recoverySelection || sendAfterDestination) return;
      if ((!moved || selected.fleet) && usable && snapshot.sheet.outcome?.action === 'commit') commitPickerChoice();
      else if (!usable && pickerLocation === 'local' && !selected.adapters?.length && downloadableHere(selected, state) && !busyAcquisition(state)) downloadHere();
    },
    commitSheet() { commitPickerChoice(); },
    runSheetAction() { runAnswerAction(snapshot.sheet.open ? snapshot.sheet.outcome.action || 'commit' : 'commit'); },
    /** The model the sheet stages and its serving computers, for the Computers drawer. */
    modelProviders(key) {
      const model = findModelSelection(sessionState.models, key, sheet.open && modelKey(pickerModel) === key ? pickerModel : null);
      return model?.providerIds?.length ? { providerIds: [...model.providerIds], label: modelVariantLabel(model) } : null;
    },
    // "Who can read it" (privacy-dialog.js).
    openPrivacy: privacyChoice.open, pickProtection: privacyChoice.pickProtection, pickRoute: privacyChoice.pickRoute,
    setDeviceOnly: privacyChoice.setDeviceOnly, setOwnDevices: privacyChoice.setOwnDevices, closePrivacy: privacyChoice.close, applyPrivacy: privacyChoice.apply,
    // The reviewed download.
    selectDownloadModel: downloads.selectModel,
    setDownloadSharing: downloads.setSharing,
    /** Computers' Start sharing: the same reviewed download, sharing this computer's compute with the model. */
    startSharing(modelId) { downloads.open(modelId ?? null, null, 'contribute'); },
    /** The context prompt a new thread starts with; a sent thread keeps its own (Conversation details). */
    setDraftContext(selection) { contextPrompt = selection; viewState.contextPrompt = selection; notify(); },
    retryDownloadCheck() { void downloads.check(); },
    closeDownload: downloads.close, confirmDownload: downloads.confirm,
    // Reviewed carry-forward: copy chosen messages into a new thread's draft. Nothing is sent and this thread is kept.
    openCarryForward() {
      const source = thread();
      if (!source) return;
      const turns = source.messages.filter(message => message.status === 'completed' && ['user', 'assistant'].includes(message.role) && message.content);
      carryForward = { open: true, threadId: source.id, selected: turns.slice(-2).map(message => message.id) };
      notify();
    },
    setCarrySelection(ids) {
      const source = thread();
      if (!carryForward.open || source?.id !== carryForward.threadId) return;
      const known = new Set(source.messages.map(message => message.id));
      carryForward = { ...carryForward, selected: [...new Set(ids)].filter(id => known.has(id)) };
      notify();
    },
    closeCarryForward() { carryForward = { open: false, threadId: null, selected: [] }; requestFocus('composer'); notify(); },
    applyCarryForward(reviewedText) {
      const source = thread();
      if (!carryForward.open || !source || source.id !== carryForward.threadId) return;
      const text = typeof reviewedText === 'string' ? reviewedText.trim()
        : carryForward.selected.length ? carryForwardDraft(source, carryForward.selected, draftText.trim()) : '';
      if (!text) return;
      const model = (sessionState.models || []).find(item => item.id === source.model?.id && modelIdentity(item) === modelIdentity(source.model)) || null;
      carryForward = { open: false, threadId: null, selected: [] };
      dropHold();
      try {
        observe(after(saveDraft(), () => after(session.select(null), () => {
          // The new thread asks the same model with the same audience; it is created only when the person sends.
          if (model) setChosen(model);
          viewState.privacy = structuredClone(source.privacy); viewState.privacyTouched = true;
          executionLocation = viewState.executionLocation = source.permissions?.executionLocation ?? 'auto';
          draftText = text; files = []; composerRevision++;
          threadList.showCurrent();
          observe(saveDraft());
          requestFocus('composer'); notify();
        })));
      } catch (cause) { error(cause); }
    },
    // Threads.
    newThread() {
      dropHold();
      try {
        observe(after(saveDraft(), () => after(session.select(null), () => {
          // A pick carries to the new thread; an automatic choice is made again from what is available.
          if (choice.model && !choice.automatic) choice.remembered = answerChoiceOf(choice.model, null, true);
          setChosen(null); choice.waiting = false; threadList.showCurrent();
          requestFocus('composer'); notify();
        })));
      } catch (cause) { error(cause); }
    },
    /** A new conversation answered only by the paired desktop: the prompt after pairing. */
    askPairedDesktop() {
      dropHold();
      try {
        observe(after(saveDraft(), () => after(session.select(null), () => {
          setChosen(null); choice.waiting = false; threadList.showCurrent();
          if (desktopRecipient(sessionState)) applyDraftDestination('desktop');
          requestFocus('composer'); notify();
        })));
      } catch (cause) { error(cause); }
    },
    selectThread(id) {
      dropHold();
      try { observe(after(saveDraft(), () => session.select(id))); } catch (cause) { error(cause); }
    },
    showArchived: threadList.showArchived, archiveThread: threadList.archiveThread,
    openRename: threadList.openRename, setRenameValue: threadList.setRenameValue,
    closeRename: threadList.closeRename, saveRename: threadList.saveRename,
    // The transcript.
    retryAttempt(attemptId, { longAnswer = false, anyComputer = false } = {}) {
      void act(async () => {
        const current = thread();
        const failed = current.attempts.find(item => item.id === attemptId);
        const options = longAnswer === true ? { longAnswer: true } : {};
        // "Ask another computer": the person chose to let placement pick; otherwise the retry stays with its computer.
        if (anyComputer === true) options.anyComputer = true;
        if (!session.searchRetryNeedsPermission?.(failed)) {
          if (sessionState.remoteAnswersEnabled === false) options.askBeforeRemote = true;
          return session.retry(current.id, attemptId, ...(Object.keys(options).length ? [options] : []));
        }
        const allowed = await prepareSearch(current.model, failed.request?.permissions?.sharingScope ?? current.permissions?.sharingScope,
          failed.request?.retrieval?.route, failed.request?.permissions?.executionLocation ?? 'auto', failed.request?.retrieval?.query || '');
        const previous = failed.searchPermission;
        if (!previous || ['networkId', 'searchProvider', 'searchPeer', 'searchServer'].some(key => (previous[key] ?? null) !== (allowed[key] ?? null))) {
          throw new Error('Search destination changed. Send a new message to review it.');
        }
        return session.retry(current.id, attemptId, { ...options, search: searchRetryGrant(failed, previous, allowed, { messages: current.messages }) });
      });
    },
    async copyMessage(messageId) {
      const message = thread()?.messages.find(item => item.id === messageId);
      if (message) await clipboard(message.content);
    },
    async copyText(text) { await clipboard(text); },
    async copyError(attemptId) {
      const attempt = thread()?.attempts.find(item => item.id === attemptId);
      if (attempt?.error) await clipboard(attempt.error);
    },
    exportConversation() { return session.exportConversation?.(selectedId) ?? ''; },
    allowRemote: approval.allow, declineRemote: approval.decline,
    clearError() { if (errorText) { errorText = ''; notify(); } },
    dispose() {
      if (disposed) return;
      try { observe(saveDraft()); } catch (cause) { error(cause); }
      dropHold();
      disposed = true;
      endSearchWait?.();
      clearTimeout(retryDeadline);
      stopModelLookup(); fitRequest?.abort(); clearTimeout(contextTimer); contextAbort?.abort(); downloads.dispose(); attachmentReader.close(); threadList.dispose();
      unsubscribeReload?.(); unsubscribe(); unsubscribeIntents(); ownIntents?.close(); unsubscribeSearch(); unsubscribeWebSearch(); unsubscribeBrowserSearch(); listeners.clear();
    }
  };
  return api;
}
