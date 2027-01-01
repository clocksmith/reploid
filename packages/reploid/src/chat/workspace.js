import { notifyObservers } from '../observation.js';
/** Conversation state only. Execution, trust and transport are explicit host ports. */
import { partitionActivity } from '../contracts/partition-activity.js';
import { canonicalPartitionJson, samePartitionSplit } from '../contracts/partition.js';
import { ORDERED_PUBLICATION_ATTEMPT_SCHEMA } from '../contracts/partition-publication.js';
import defaults from './policy.json' with { type: 'json' };
import { createExecutionPolicy, validateExecutionPolicy, requestExecutionPolicy, assertAvailableExecutionPolicy, bindExecutionRoute, sameExecutionBinding, bindAuxiliaryDisclosure } from './execution-policy.js';
import { disclosureRecipients, disclosureScope, matchingThreadGrant, validateThreadGrants } from './thread-grants.js';
import { remotePermissionCovers, remotePermissionNeed, validateRemotePermission } from './remote-permission.js';
import { SEARCH_RECIPIENTS_CHANGED, validateSearchPermission } from './search-permission.js';
import { createRetrieval } from '../retrieval/retrieval.js';
import { endUnsearchedRecord, interruptRetrievalRecord, withSourceContext } from '../retrieval/sources.js';
import { answerWithSearch, pendingToolCall, searchesByWord } from './search-answer.js';
import { withVerification } from '../retrieval/costs.js';
import { prepareSynthesisRecovery, sameSynthesisScope, SYNTHESIS_RECOVERY_SCHEMA } from './synthesis-recovery.js';
import { canRetryAttempt, isIncompleteLimitStopReason, isOutputLimitStopReason, priorRetryDisclosureRecipients, retryChangesOperator } from './retry-policy.js';
import { answerProvenance, classifyExecutionSupply, executionRefusal } from './supply-provenance.js';
import failureMessages from '../transport/partition-errors.json' with { type: 'json' };

const copy = value => structuredClone(value);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
// Records shared between saves and views are frozen all the way down; a frozen value is never walked again.
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
// A streaming answer changes once per token, and every notification copies the whole history for each observer,
// so its cost grows with the history. Between checkpoints, observers hear of new text at most once per this
// interval, or twice the time the last notification took when that is longer, so a loaded page keeps time for
// its other work. The first character, checkpoints, terminal states and every other change notify at once.
const STREAM_NOTIFY_MS = 50;
// A thread names the model it asks; how a host loads that model stays in the host's catalog. Large catalog entries
// carry about 100 KB of load options, and a copy in every thread and attempt made each state copy, save and render
// grow with the number of past threads: on replo.id, 2026-11-25, the 35B's first character slowed 147 ms per request.
const modelSelection = model => {
  if (!model || typeof model !== 'object' || Array.isArray(model)) return model;
  const { loadOptions: _loadOptions, tab: _tab, ...selection } = model;
  return selection;
};
const activeStatuses = new Set(['queued', 'loading', 'executing', 'approval', 'cancelling']);
const GENERATION_PHASES = Object.freeze(['preparing', 'thinking', 'writing']);
// Keep requester-observed events only. Never store provider payloads or model text here.
const ACTIVITY_LIMIT = 16;
const ACTIVITY_KINDS = new Set([...GENERATION_PHASES, 'queued', 'loading', 'executing', 'reconnecting', 'completed', 'failed', 'cancelled', 'interrupted']);
const normalizeActivityHistory = attempt => {
  const history = attempt.activityHistory;
  if (history === undefined) return;
  attempt.activityHistory = Array.isArray(history) ? history.slice(-ACTIVITY_LIMIT)
    .filter(event => ACTIVITY_KINDS.has(event?.kind) && Number.isSafeInteger(event.elapsedMs) && event.elapsedMs >= 0)
    .map(({ kind, elapsedMs }) => ({ kind, elapsedMs })) : [];
};
// Model thinking for one attempt: its own optional field, never message content, a
// prompt or receipt text; capped like the answer. Dropped when malformed on load.
const normalizeThinking = (attempt, cap) => {
  if (attempt.thinking === undefined) return;
  if (typeof attempt.thinking !== 'string' || !attempt.thinking) delete attempt.thinking;
  else if (attempt.thinking.length > cap) attempt.thinking = attempt.thinking.slice(0, cap);
};
const recordActivity = (attempt, kind, at) => {
  const history = attempt.activityHistory ?? [];
  if (history.at(-1)?.kind === kind) return;
  const elapsedMs = Math.max(history.at(-1)?.elapsedMs ?? 0, Math.round(at - attempt.createdAt));
  if (!Number.isSafeInteger(elapsedMs)) return;
  attempt.activityHistory = [...history.slice(1 - ACTIVITY_LIMIT), { kind, elapsedMs }];
};
// Which stages of a split stopped serving, as the executor noted it: their count and indexes from 0, nothing else.
const stageGapOf = gap => {
  if (!Number.isSafeInteger(gap?.stages) || gap.stages < 2 || gap.stages > 64) return null;
  const indexes = name => [...new Set(Array.isArray(gap[name]) ? gap[name] : [])]
    .filter(index => Number.isSafeInteger(index) && index >= 0 && index < gap.stages);
  return { stages: gap.stages, ready: indexes('ready'), loading: indexes('loading'), notServing: indexes('notServing'), missing: indexes('missing') };
};
const clearGenerationPhase = execution => {
  if (execution && Object.hasOwn(execution, 'generationPhase')) delete execution.generationPhase;
};
/**
 * The messages one Send dispatches: completed turns, the new `message` (already last in `thread.messages`), and the
 * thread's context prompt and purpose as one system message. A search-answer request carries only this question;
 * history, context prompt and purpose stay here. `sourceHistory` indexes the earlier retrieved turn whose sources go
 * along again. One search's sources take over a third of a small model's room, so a request carries one set at most: its
 * own when it `searches`, otherwise the latest. The answers given from the others stay in the conversation.
 */
export function composeSendMessages(thread, message, searched = false, searches = false) {
  const completed = new Map(thread.attempts.filter(attempt => attempt.status === 'completed').map(attempt => [attempt.userMessageId, attempt]));
  const sourceHistory = [];
  if (searched) return { messages: [{ role: 'user', content: message.content }], sourceHistory };
  const messages = thread.messages.filter(item => item.status === 'completed'
    && (item.role === 'assistant' || completed.has(item.id) || item === message))
    .map(({ id, role, content }, index) => {
      const record = role === 'user' && completed.get(id)?.retrieval;
      if (record?.outcome === 'retrieved' && !searches) sourceHistory.splice(0, 1, { index, record: copy(record) });
      return { role, content };
    });
  const system = [thread.systemContext?.content, thread.purpose].filter(Boolean).join('\n\n');
  if (system) {
    messages.unshift({ role: 'system', content: system });
    sourceHistory.forEach(item => item.index++);
  }
  return { messages, sourceHistory };
}

// Disclosures whose durable output the requester's transaction owner publishes.
const publishedDisclosures = new Set(['partition-activations-and-tokens', 'ordered-partition-activations-and-tokens']);
const DISCLOSURE_MISMATCH = 'Peer disclosure does not match the selected model and verified recipients';

export function canRetryLongAnswer(attempt) {
  const { status, request, execution, error } = attempt ?? {};
  if (status !== 'failed' || !request?.model || request.longAnswer === true || request.model.partition
    || request.model.fleet || execution?.privateDelegation || request.privacy?.computation !== 'plaintext') return false;
  const marker = error === 'The model reached its answer limit before producing visible text.';
  if (!isOutputLimitStopReason(execution?.stopReason) && !(marker && !execution?.stopReason)) return false;
  const local = request.privacy.placement === 'local-only' || request.permissions?.executionLocation === 'local'
    || request.permissions?.sharingScope === 'local';
  const open = request.permissions?.sharingScope === 'mesh' && request.privacy.recipients?.kind === 'open';
  if (!execution?.placement) return marker && (local || open);
  return execution.placement === 'local-webgpu' || (execution.placement === 'peer-whole-request' && open);
}

// participantId owns history. requesterIdentity is the host-authenticated peer identity that execution
// binds into ordered requester disclosure; null until authenticated. Hosts whose participant is that peer keep the default.
// remotePermissions, when supplied, returns the host's stored remote contributor permissions
// (remote-permission.js), or null when this Send requires its own explicit approval.
// retrieval, when supplied, holds the host's search provider and optional passage extractor and support
// checker (retrieval/); a request opts in per send. Retrieved sources travel inside the request's messages,
// so the same disclosure authorization covers them, and nothing is dispatched when retrieval fails.
// `retrieval: { routes: { name: ports } }` offers several; a request names one, else 'default'. A route with
// `permission: 'search-answer'` needs a per-answer search permission (search-permission.js) on every send and
// retry, its provider declares `searchProvider`, its request carries only the current question and the retrieved
// passages, and its passages reach only the contributors that permission lists.
// A retrieval request is one `web_search` tool exchange on the shared agent engine (agent/tool-exchange.js): call →
// authorize → execute → return result. `toolCalling(request)`, when supplied, names the tool-call transport the host's
// `execute` carries for that request's route ('text', 'native', ...) or null. With a transport the model is asked first
// and names the tool; `execute` then receives `tools` and `toolChoice`, may return `toolCalls`, and receives the
// result as a `tool` message. Without one the person's request is the call and the sources travel in the question, as
// before. `authorizeTool(call)`, when supplied, is the host's own decision on each call and must return exactly true.
export function createChatWorkspace({ meshId, participantId, store, execute, requesterIdentity = () => participantId,
  remotePermissions = null, prepareRemotePermission = null, onListenerError = undefined, networkId = () => meshId, retrieval = null,
  toolCalling = null, authorizeTool = null, computerPin = null, policy = defaults, now = Date.now, id = () => crypto.randomUUID() }) {
  assert(typeof meshId === 'string' && meshId && typeof participantId === 'string' && participantId, 'Mesh and participant identities required');
  assert(typeof store?.load === 'function' && typeof store?.save === 'function' && typeof execute === 'function'
    && typeof requesterIdentity === 'function' && (remotePermissions === null || typeof remotePermissions === 'function')
    && typeof networkId === 'function' && (retrieval === null || typeof retrieval === 'object')
    && (toolCalling === null || typeof toolCalling === 'function') && (authorizeTool === null || typeof authorizeTool === 'function')
    && (computerPin === null || typeof computerPin === 'function'), 'Workspace host ports required');
  /**
   * The computer a conversation is pinned to (`thread.computerPin`): `{ kind: 'local' | 'remote' | 'none', recipient?,
   * attemptId }`. The host's `computerPin(thread)` port decides it from the attempts' own evidence; the workspace stores
   * its answer with every save of that conversation, so the pin is saved together with the evidence that set it. A change
   * of the conversation's computer or protection clears it ('none', as of the latest attempt). Histories saved before pins
   * have none stored; the port derives theirs on load.
   */
  const validPin = pin => !!pin && typeof pin === 'object' && !Array.isArray(pin) && ['local', 'remote', 'none'].includes(pin.kind)
    && (pin.kind === 'remote' ? typeof pin.recipient === 'string' && pin.recipient.length > 0 && pin.recipient.length <= 512 : pin.recipient === undefined)
    && (pin.attemptId === null || typeof pin.attemptId === 'string' && pin.attemptId.length > 0 && pin.attemptId.length <= 128)
    && Object.keys(pin).every(key => ['kind', 'recipient', 'attemptId'].includes(key));
  const samePin = (a, b) => a?.kind === b?.kind && a?.recipient === b?.recipient && a?.attemptId === b?.attemptId;
  const syncPin = thread => {
    if (!computerPin) return;
    let next;
    try { next = computerPin(thread); } catch { return; }
    if (next == null || !validPin(next) || samePin(next, thread.computerPin)) return;
    thread.computerPin = { kind: next.kind, ...(next.kind === 'remote' ? { recipient: next.recipient } : {}), attemptId: next.attemptId };
  };
  // An explicit change of computer or protection: the next answer pins the conversation again.
  const clearPin = thread => { thread.computerPin = { kind: 'none', attemptId: thread.attempts.at(-1)?.id ?? null }; };
  const restorePin = (thread, pin) => { if (pin === undefined) delete thread.computerPin; else thread.computerPin = pin; };
  const toolTransport = request => {
    const transport = toolCalling ? toolCalling(copy(request)) ?? null : null;
    assert(transport === null || typeof transport === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(transport), 'Invalid tool-call transport');
    return transport;
  };
  const supportsAutomaticSearch = request =>
    (!transactional || store.supportsWholeModel === true && !request.model.partition) && !!toolTransport(request);
  const routes = new Map(Object.entries(retrieval === null ? {} : retrieval.routes ?? { default: retrieval }).map(([name, ports]) => {
    assert(/^[a-z][a-z0-9-]{0,31}$/.test(name) && ports && typeof ports === 'object'
      && [undefined, 'search-answer'].includes(ports.permission), 'Invalid retrieval route');
    if (ports.permission) assert(typeof ports.provider?.searchProvider === 'string' && ports.provider.searchProvider, 'A search-answer route names its search service');
    return [name, { retriever: createRetrieval({ ...ports, now }), permission: ports.permission ?? null, provider: ports.provider, disclosures: copy(ports.disclosures ?? {}) }];
  }));
  const routeFor = input => { const route = routes.get(input?.route ?? 'default'); assert(route, 'Retrieval is not configured'); return route; };
  // A search-answer route's permission covers this thread, network, query and service, once.
  const searchGrant = (thread, route, searched, grant) => {
    if (!route?.permission) { assert(grant == null, 'This request takes no search permission'); return null; }
    assert(grant != null, 'Search-backed answers need the per-answer search permission');
    const valid = validateSearchPermission(grant);
    assert(valid.threadId === thread.id && valid.networkId === networkId() && valid.query === searched.query
      && valid.searchProvider === route.provider.searchProvider && valid.searchServer === (route.provider.searchServer ?? null)
      && (valid.searchPeer ?? null) === (route.provider.searchPeer ?? null),
    'The search permission does not cover this answer');
    assert(!threads.some(item => item.attempts.some(attempt => attempt.searchPermission?.id === valid.id)), 'A search permission allows one answer');
    return valid;
  };
  const covering = need => need?.networkId === networkId() && (remotePermissions?.() || []).find(permission => remotePermissionCovers(permission, need)) || null;
  const approvedRecipients = preview => preview.privacyBinding.route.hops.map(hop => hop.recipient);
  // The authorization cites the permission and names the verified route this attempt is dispatched to.
  const permitted = (scope, preview, permission) => ({ kind: 'permission', grantId: null, permissionId: permission.id, networkId: permission.networkId,
    peerId: preview.peerId, ...copy(scope), source: 'permission', recipients: approvedRecipients(preview),
    expiresAt: preview.executionTimeoutMs === undefined ? preview.expiresAt : now() + preview.executionTimeoutMs });
  const requester = () => {
    const value = requesterIdentity();
    assert(value === null || typeof value === 'string' && value, 'Invalid requester identity');
    return value;
  };
  // This computer's identities for supply provenance: the authenticated requester peer, then the history owner.
  const localIds = () => {
    let value = null;
    try { value = requester(); } catch { /* An unavailable requester identity leaves the history owner. */ }
    return [value, participantId].filter(Boolean);
  };
  // Hosted or unrecognized executors fail closed; a missing record is classified unknown, never mesh.
  const refusalOf = execution => executionRefusal(classifyExecutionSupply(execution, { localIds: localIds() }));
  for (const name of ['maxThreads', 'maxThreadGrants', 'maxMessagesPerThread', 'maxMessageCharacters', 'maxResponseCharacters', 'maxConcurrentAttempts', 'attemptTimeoutMs']) {
    assert(Number.isSafeInteger(policy[name]) && policy[name] > 0, `Invalid ${name}`);
  }
  assert(policy.attemptTimeoutMs <= 2147483647, 'Attempt timeout exceeds timer range');
  // Older complete policies predate this scheduling field. JSON remains its default owner.
  const checkpointDeltas = Object.hasOwn(policy, 'streamCheckpointDeltas')
    ? policy.streamCheckpointDeltas : defaults.streamCheckpointDeltas;
  assert(Number.isSafeInteger(checkpointDeltas) && checkpointDeltas > 0, 'Invalid streamCheckpointDeltas');
  const transactional = store.mode === 'transactional';
  if (transactional) assert(['assertCurrentWriter', 'publication', 'project'].every(name => typeof store[name] === 'function'),
    'Transactional workspace publication ports required');
  const pendingSaves = new Set();
  const limits = copy(policy);
  const validateSystemContext = value => {
    if (value == null) return null;
    assert(typeof value === 'object' && !Array.isArray(value)
      && typeof value.content === 'string' && value.content.length <= limits.maxMessageCharacters
      && value.metadata && typeof value.metadata === 'object' && !Array.isArray(value.metadata), 'Invalid system context');
    assert(JSON.stringify(value).length <= limits.maxMessageCharacters, 'System context exceeds conversation allowance');
    return copy(value);
  };
  let closed = false, selectedId = null, storageError = null;
  const listeners = new Set(), viewers = new Set(), runs = new Map();
  const loaded = store.load();
  assert(!loaded || loaded.schema === 'reploid.chat-workspace/v1'
    && loaded.meshId === meshId && loaded.participantId === participantId && Array.isArray(loaded.threads), 'Stored workspace identity mismatch');
  const threads = copy(loaded?.threads || []);
  // Selection is a local history pointer, never permission to resume execution.
  selectedId = threads.some(thread => thread.id === loaded?.selectedId && !thread.closed) ? loaded.selectedId : null;
  let durableThreads = copy(threads);
  assert(threads.length <= limits.maxThreads && new Set(threads.map(thread => thread.id)).size === threads.length, 'Invalid stored threads');
  const resetUnrecognizedSecurity = thread => {
    try { thread.privacy = validateExecutionPolicy(thread.privacy); }
    catch {
      // Histories remain readable. This is a local-only reset, never inherited network permission.
      thread.privacy = createExecutionPolicy();
      thread.executionSettingsReset = true;
      thread.grants = [];
    }
  };
  const loadedRequester = threads.length ? requester() : null;
  for (const thread of threads) {
    assert(typeof thread.id === 'string' && Array.isArray(thread.messages) && Array.isArray(thread.attempts)
      && Array.isArray(thread.members) && thread.messages.length <= limits.maxMessagesPerThread, 'Invalid stored conversation');
    assert(thread.automaticModel === undefined || typeof thread.automaticModel === 'boolean', 'Invalid stored model selection');
    thread.grants ??= [];
    // An unreadable pin is dropped; the host derives one from the conversation's own attempts.
    if (thread.computerPin !== undefined && !validPin(thread.computerPin)) delete thread.computerPin;
    // Histories saved before load options left thread records shrink on their next save.
    thread.model = modelSelection(thread.model);
    for (const attempt of thread.attempts) {
      if (attempt?.request?.model) attempt.request.model = modelSelection(attempt.request.model);
      normalizeActivityHistory(attempt);
      normalizeThinking(attempt, limits.maxResponseCharacters);
    }
    resetUnrecognizedSecurity(thread);
    thread.systemContext = validateSystemContext(thread.systemContext);
    validateThreadGrants(thread.grants, thread.id, meshId, limits.maxThreadGrants, loadedRequester);
    for (const attempt of thread.attempts) if (activeStatuses.has(attempt.status)) {
      attempt.status = 'interrupted'; attempt.error = 'Connection interrupted. Retry starts a new attempt.';
      attempt.approval = null; attempt.finishedAt = now();
      clearGenerationPhase(attempt.execution);
      if (attempt.activityHistory?.length) recordActivity(attempt, 'interrupted', attempt.finishedAt);
      if (attempt.retrieval) attempt.retrieval = interruptRetrievalRecord(attempt.retrieval, attempt.finishedAt);
      if (attempt.toolCall?.status === 'pending') attempt.toolCall.status = 'interrupted';
      const message = thread.messages.find(item => item.id === attempt.responseId);
      if (message) message.status = 'interrupted';
    }
    // Earlier histories gain provenance from their own saved execution records; stored provenance is kept.
    for (const attempt of thread.attempts) if (attempt.provenance === undefined) {
      attempt.provenance = answerProvenance(thread, attempt, { localIds: [loadedRequester, participantId].filter(Boolean) });
    }
  }
  // A transactional history is saved and viewed through one frozen copy per conversation. A save copies only the
  // conversations it was told changed and reuses the others' copies, and a view shares them, so neither grows
  // with the number of past conversations. An ordinary store keeps receiving a copy of its own.
  const captured = new Map();
  const capture = thread => { const record = freeze(copy(thread)); captured.set(thread.id, record); return record; };
  durableThreads = transactional ? Object.freeze(threads.map(capture)) : copy(threads);
  // Canonical text is already durable in the publication journal. Keep its verified
  // projection separate from full-history save acknowledgements, which may arrive later.
  const publishedResponses = new Map();
  const durableView = (shared = false) => durableThreads.map(thread => {
    let response = publishedResponses.get(thread.id);
    if (!response && !storageError && runs.has(thread.id)) {
      const liveThread = threads.find(item => item.id === thread.id);
      const attempt = liveThread?.attempts.at(-1);
      const saved = thread.messages.find(message => message.id === attempt?.responseId);
      const preview = liveThread?.messages.find(message => message.id === attempt?.responseId);
      // The first checkpoint must commit before a whole-model stream is visible.
      // Later accepted deltas can be previewed, explicitly short of durable history.
      if (attempt?.publicationMode === 'whole-model' && saved?.content && preview
          && preview.content.startsWith(saved.content) && preview.content !== saved.content) {
        response = { ...preview, durability: 'checkpoint-pending' };
      }
    }
    if (!response) return thread;
    if (shared) response = freeze(copy(response));
    const overlaid = { ...thread, messages: thread.messages.map(message => message.id === response.id ? response : message) };
    return shared ? freeze(overlaid) : overlaid;
  });
  const ephemeralExecutions = () => [...runs.keys()].flatMap(threadId => {
    const attempt = threads.find(thread => thread.id === threadId)?.attempts.at(-1);
    return attempt && activeStatuses.has(attempt.status) ? [{ threadId, attemptId: attempt.id, status: attempt.status,
      approval: attempt.approval, execution: attempt.execution, activityHistory: attempt.activityHistory,
      ...(attempt.thinking ? { thinking: attempt.thinking } : {}) }] : [];
  });
  const snapshot = () => copy({ schema: 'reploid.chat-workspace/v1', meshId, participantId,
    selectedId, threads: transactional || storageError ? durableView() : threads, runningIds: [...runs.keys()], storageError,
    ...(transactional ? { ephemeralExecutions: ephemeralExecutions() } : {}),
    limits: { maxThreads: limits.maxThreads, maxMessageCharacters: limits.maxMessageCharacters } });
  // The same state, frozen. A transactional history's conversations are the shared saved records: only a streaming
  // answer's preview and the running attempts are copied, so this costs the same after one conversation or sixty.
  const view = () => !transactional ? freeze(snapshot()) : Object.freeze({ schema: 'reploid.chat-workspace/v1', meshId, participantId,
    selectedId, threads: Object.freeze(durableView(true)),
    runningIds: Object.freeze([...runs.keys()]), storageError, ephemeralExecutions: freeze(copy(ephemeralExecutions())),
    limits: Object.freeze({ maxThreads: limits.maxThreads, maxMessageCharacters: limits.maxMessageCharacters }) });
  let streamTimer = null, notifyCostMs = 0;
  const notify = () => {
    clearTimeout(streamTimer); streamTimer = null;
    const started = performance.now();
    notifyObservers(listeners, snapshot, onListenerError);
    notifyObservers(viewers, view, onListenerError);
    notifyCostMs = performance.now() - started;
  };
  const notifyStreaming = () => {
    if (streamTimer !== null) return;
    streamTimer = setTimeout(() => { streamTimer = null; if (!closed) notify(); }, Math.max(STREAM_NOTIFY_MS, 2 * notifyCostMs));
    streamTimer.unref?.();
  };
  // `changed` names the conversations this save alters; without it every conversation is copied again. A caller
  // passes it only where it changed nothing else since the last save.
  const persist = (changed = null) => {
    assert(!storageError, `History storage failed: ${storageError}`);
    for (const thread of changed ?? threads) syncPin(thread);
    try {
      const saved = transactional
        ? { schema: 'reploid.chat-workspace/v1', meshId, participantId, selectedId,
          threads: Object.freeze(threads.map(thread => changed && !changed.includes(thread) && captured.get(thread.id) || capture(thread))) }
        : copy({ schema: 'reploid.chat-workspace/v1', meshId, participantId, selectedId, threads });
      const result = store.save(saved);
      if (transactional) {
        const operation = Promise.resolve(result).then(() => {
          durableThreads = saved.threads; notify();
        }, error => {
          storageError = String(error.message || error);
          for (const run of runs.values()) {
            run.storageFailed = true;
            run.controller.abort(error);
          }
          notify(); throw error;
        });
        pendingSaves.add(operation);
        operation.then(() => pendingSaves.delete(operation), () => pendingSaves.delete(operation));
        return operation;
      }
      if (result && typeof result.then === 'function') {
        Promise.resolve(result).catch(() => {});
        throw new Error('Legacy history store must complete synchronously');
      }
      durableThreads = copy(saved.threads);
    } catch (error) {
      // A caller may now undo its change; the next save copies these conversations again.
      for (const thread of changed ?? threads) captured.delete(thread.id);
      storageError = String(error.message || error);
      // Unknown storage outcomes fence every writer until the host reloads and
      // reconciles storage. Cancellation retains execution ownership until its
      // normal settlement; it cannot make the failed candidate visible.
      for (const run of runs.values()) {
        run.storageFailed = true;
        run.controller.abort(error);
      }
      throw error;
    }
    finally { if (!transactional || storageError) notify(); }
  };
  const current = () => { assert(!closed, 'Workspace is closed'); assert(!storageError, `History storage failed: ${storageError}`); };
  const find = threadId => { const thread = threads.find(item => item.id === threadId); assert(thread, 'Conversation not found'); return thread; };
  const text = value => {
    assert(typeof value === 'string' && value.trim() && value.length <= limits.maxMessageCharacters, 'Message is empty or exceeds the conversation limit');
    return value;
  };
  const modelIdentity = value => {
    assert(value && typeof value.id === 'string' && value.id && typeof value.name === 'string'
      && /^sha256:[a-f0-9]{64}$/.test(value.identity), 'Select an identified model');
    assert(value.adapters === undefined || Array.isArray(value.adapters)
      && value.adapters.every(adapter => /^sha256:[a-f0-9]{64}$/.test(adapter.identity)), 'Select identified adapters');
    return copy(modelSelection(value));
  };
  // A conversation read from a host-supplied export file. It is checked like stored history, with two
  // differences: disclosure grants do not travel in a file, and unfinished attempts arrive interrupted.
  const importedThread = source => {
    const bad = 'Invalid imported conversation';
    assert(source && typeof source === 'object' && !Array.isArray(source), bad);
    const thread = copy(source);
    const short = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
    const characters = Math.max(limits.maxMessageCharacters, limits.maxResponseCharacters);
    assert(short(thread.id) && Array.isArray(thread.messages) && Array.isArray(thread.attempts)
      && thread.messages.length <= limits.maxMessagesPerThread && thread.attempts.length <= limits.maxMessagesPerThread, bad);
    assert(thread.automaticModel === undefined || typeof thread.automaticModel === 'boolean', bad);
    assert(typeof (thread.purpose ?? '') === 'string' && (thread.purpose ?? '').length <= limits.maxMessageCharacters
      && (thread.title === undefined || typeof thread.title === 'string' && thread.title.trim() && thread.title.length <= limits.maxMessageCharacters), bad);
    assert(thread.permissions && typeof thread.permissions === 'object' && !Array.isArray(thread.permissions)
      && ['mesh', 'local'].includes(thread.permissions.sharingScope)
      && [undefined, 'auto', 'local', 'network'].includes(thread.permissions.executionLocation), bad);
    assert(thread.messages.every(message => message && short(message.id) && ['user', 'assistant', 'system'].includes(message.role)
      && typeof message.content === 'string' && message.content.length <= characters)
      && new Set(thread.messages.map(message => message.id)).size === thread.messages.length, bad);
    assert(thread.attempts.every(attempt => attempt && short(attempt.id) && typeof attempt.status === 'string'
      && (attempt.responseId == null || short(attempt.responseId)))
      && new Set(thread.attempts.map(attempt => attempt.id)).size === thread.attempts.length, bad);
    thread.model = modelIdentity(thread.model);
    thread.purpose ??= '';
    thread.systemContext = validateSystemContext(thread.systemContext);
    thread.members = [...new Set([participantId, ...(Array.isArray(thread.members) ? thread.members.filter(short) : [])])];
    thread.grants = [];
    // A pin does not travel in a file either; it is derived from the imported attempts.
    delete thread.computerPin;
    resetUnrecognizedSecurity(thread);
    thread.closed = thread.closed === true;
    thread.createdAt = Number.isSafeInteger(thread.createdAt) ? thread.createdAt : now();
    for (const attempt of thread.attempts) {
      attempt.threadId = thread.id;
      normalizeActivityHistory(attempt);
      normalizeThinking(attempt, limits.maxResponseCharacters);
      if (attempt.request?.model) attempt.request.model = modelSelection(attempt.request.model);
      if (attempt.provenance === undefined) attempt.provenance = answerProvenance(thread, attempt, { localIds: localIds() });
      if (!activeStatuses.has(attempt.status)) continue;
      attempt.status = 'interrupted'; attempt.error = 'Imported unfinished. Retry starts a new attempt.';
      attempt.approval = null; attempt.finishedAt = now();
      if (attempt.retrieval) attempt.retrieval = interruptRetrievalRecord(attempt.retrieval, attempt.finishedAt);
      if (attempt.toolCall?.status === 'pending') attempt.toolCall.status = 'interrupted';
      const message = thread.messages.find(item => item.id === attempt.responseId);
      if (message) message.status = 'interrupted';
    }
    return thread;
  };
  /** `model` on the route its host offers now (`partitionRoute` of Send and Retry), when it is the same split. */
  const onRoute = (model, offered) => {
    assert(samePartitionSplit(model, offered), 'The offered route is another split. Choose the model again.');
    return { ...model, partition: copy(offered.partition) };
  };
  const start = (thread, request, userMessageId, retryOf = null, select = true, authorizeDisclosure = null, searchPermission = null, sourceHistory = [], synthesisRecovery = null, priorRecipients = null, renewedRoute = false) => {
    current();
    request = copy({ ...request, privacy: requestExecutionPolicy(request) });
    assertAvailableExecutionPolicy(request.privacy);
    assert(authorizeDisclosure === null || typeof authorizeDisclosure === 'function', 'Invalid disclosure authorization port');
    assert(!runs.has(thread.id), 'This conversation already has an active response');
    assert(runs.size < limits.maxConcurrentAttempts, 'Concurrent conversation limit reached');
    assert(thread.messages.length < limits.maxMessagesPerThread, 'Conversation history limit reached');
    const retriever = request.retrieval ? routeFor(request.retrieval).retriever : null;
    const controller = new AbortController();
    const sendingNetwork = networkId();
    // A send made with standing permission off waits for its own approval even if the setting changes later.
    const requiresOwnApproval = remotePermissions?.() === null;
    assert(priorRecipients === null || retryOf === null && Array.isArray(priorRecipients) && priorRecipients.length > 0
      && priorRecipients.every(item => typeof item === 'string' && item), 'Invalid prior recipients');
    // A new message the person sends to another computer than the conversation's own (`priorRecipients`) is approved
    // for that computer the way a retry onto another computer is: no standing permission carries it there.
    const priorRetryOperators = retryOf ? priorRetryDisclosureRecipients(thread, retryOf)
      : priorRecipients ? [JSON.stringify([...new Set(priorRecipients)].sort())] : [];
    const preExistingPermissionIds = retryOf || priorRecipients || renewedRoute ? new Set((remotePermissions?.() || []).map(item => item.id)) : null;
    const published = transactional && !(store.supportsWholeModel === true && !request.model.partition);
    // A published answer is one requester-owned record per attempt, so it carries no separate tool turn.
    // A search the person asked for in words ('first') runs before the model, so the model cannot decline it.
    const transport = request.retrieval && !published && request.retrieval.mode !== 'first' ? toolTransport(request) : null;
    const synthesisTarget = synthesisRecovery?.target ?? null;
    let retrievalFields = {};
    if (synthesisRecovery) {
      retrievalFields = {
        recovery: { schema: SYNTHESIS_RECOVERY_SCHEMA, kind: 'synthesis-from-sources',
          sourceAttemptId: synthesisRecovery.sourceAttemptId, sourceContextDigest: synthesisRecovery.sourceContextDigest },
        retrieval: copy(synthesisRecovery.retrieval),
        toolCall: { ...pendingToolCall(request.retrieval.query, transport, request.retrieval.mode === 'auto' ? 'auto' : 'required'), origin: synthesisRecovery.origin, status: 'completed',
          ...(synthesisRecovery.activity ? { activity: copy(synthesisRecovery.activity) } : {}) }
      };
    } else if (request.retrieval) {
      // The search is one web_search call: named by the model where the route carries a tool turn, else the person's request itself.
      // Until the model has been asked ('call'), nothing is searching; the search reports its own stages after that.
      retrievalFields = {
        retrieval: { ...retriever.pending(request.retrieval, now()),
          ...(transport ? { progress: { stage: 'call', completed: 0, total: null, available: 0 } } : {}) },
        toolCall: pendingToolCall(request.retrieval.query, transport, request.retrieval.mode === 'auto' ? 'auto' : 'required')
      };
    }
    // publicationMode 'canonical' is the persisted marker for requester-published output, from either
    // canonical two-stage or ordinary ordered records; it does not mean canonical decoding. Saved
    // histories already hold this value, so it is kept rather than renamed.
    const attempt = { id: id(), threadId: thread.id, userMessageId, responseId: id(), retryOf,
      status: 'queued', createdAt: now(), finishedAt: null, error: null, approval: null,
      execution: null, authorization: null, ...(transactional ? { publicationMode: published ? 'canonical' : 'whole-model' } : {}), request: copy(request),
      systemContext: copy(retryOf ? thread.attempts.find(item => item.id === retryOf)?.systemContext ?? null : thread.systemContext),
      ...retrievalFields,
      ...(searchPermission ? { searchPermission: copy(searchPermission) } : {}) };
    recordActivity(attempt, 'queued', attempt.createdAt);
    const response = { id: attempt.responseId, attemptId: attempt.id, role: 'assistant', content: '', status: 'queued' };
    thread.attempts.push(attempt); thread.messages.push(response);
    const run = { controller, approval: null, completion: null, nextSequence: 0, requiresOwnApproval,
      blockedPermissionIds: null, storageFailed: false };
    runs.set(thread.id, run);
    if (select) selectedId = thread.id;
    let admitted;
    try { admitted = persist([thread]); }
    catch (error) { runs.delete(thread.id); thread.attempts.pop(); thread.messages.pop(); throw error; }
    const live = () => !controller.signal.aborted && runs.get(thread.id) === run;
    // The answer deadline is the same failure whether this timer or an execution owner reaches it first.
    const startTimer = () => setTimeout(() => controller.abort(Object.assign(new Error(failureMessages.ANSWER_DEADLINE_EXCEEDED),
      { code: 'ANSWER_DEADLINE_EXCEEDED' })), limits.attemptTimeoutMs);
    let timer = startTimer();
    const aborted = () => {
      attempt.status = 'cancelling'; response.status = 'cancelling'; attempt.approval = null;
      run.approval?.(false); run.approval = null; notify();
    };
    controller.signal.addEventListener('abort', aborted, { once: true });
    run.completion = (async () => {
      let publication = null, dispatched = request, disclosing = request;
      const assertModel = result => {
        assert(result.modelId === request.model.id && result.modelIdentity === request.model.identity
          && JSON.stringify(result.adapterIdentities) === JSON.stringify((request.model.adapters || []).map(adapter => adapter.identity)), 'Response identity mismatch');
        assert(typeof result.content === 'string' && result.content.length <= limits.maxResponseCharacters, 'Invalid completed response');
      };
      // The answer record names the exact adapters that ran, as assertModel checked them against the request.
      const keepExecution = result => {
        attempt.execution = copy(result.execution || attempt.execution);
        if (attempt.execution) attempt.execution.adapterIdentities = copy(result.adapterIdentities);
      };
      const keepFailure = error => {
        if (error?.serviceCredit) attempt.execution = { ...attempt.execution, serviceCredit: copy(error.serviceCredit) };
        const stageGap = stageGapOf(error?.stageGap);
        if (stageGap) attempt.execution = { ...attempt.execution, stageGap };
      };
      const auxiliary = new Map(), auxiliaryOperations = new Map();
      const beforeRetrievalDisclosure = (detail, installedPath = null) => {
        controller.signal.throwIfAborted();
        if (detail.operation === 'search') {
          const expected = attempt.retrieval.provider;
          assert(detail.id === expected.id && detail.version === expected.version, 'Search destination changed after Send');
          if (searchPermission) assert(searchPermission.networkId === networkId(), 'Search network changed after Send');
        }
        const key = canonicalPartitionJson([detail, installedPath]);
        const implementation = canonicalPartitionJson([detail.id, detail.version]);
        const prior = auxiliaryOperations.get(detail.operation);
        assert(!prior || prior === implementation, 'Retrieval implementation changed; retry requires a new attempt');
        if (auxiliary.has(key)) return auxiliary.get(key);
        auxiliaryOperations.set(detail.operation, implementation);
        const pending = (async () => {
          const declared = routeFor(request.retrieval).disclosures[detail.operation] ?? installedPath;
          const binding = await bindAuxiliaryDisclosure(request.privacy, { ...detail, requestId: attempt.id }, declared);
          controller.signal.throwIfAborted();
          attempt.auxiliaryBindings = [...(attempt.auxiliaryBindings || []), copy(binding)];
          await persist([thread]); controller.signal.throwIfAborted(); return binding;
        })();
        auxiliary.set(key, pending); return pending;
      };
      // One model execution under this attempt. The answer runs under the attempt's own identity. A tool turn
      // runs under its own (`execution`), because execution ports admit one generation per identity; its
      // text is a call for the host and never becomes answer text. `later` marks a turn after the first.
      let placement = null;
      const dispatch = async (input, { execution = attempt.id, tool = false, later = false } = {}) => {
        const matches = envelope => envelope?.threadId === thread.id && envelope?.attemptId === execution;
        // A longer reply only changes answer generation, not the model turn that selects a search tool.
        if (tool && input.longAnswer === true) {
          input = { ...input };
          delete input.longAnswer;
        }
        disclosing = input;
        if (transactional) await store.assertCurrentWriter();
        if (!tool) publication = published ? await store.publication(thread.id) : undefined;
        let renewed = !later;
        // retryOf lets the host keep an explicit retry under the acceptance its failed attempt held.
        const result = await execute(copy({ ...input, threadId: thread.id, attemptId: execution,
          meshId, participantId, ...(retryOf ? { retryOf } : {}) }), {
          signal: controller.signal,
          authorizationExpiresAt: () => live() ? attempt.authorization?.expiresAt ?? null : null,
          ...(synthesisTarget ? { expectedPlacement: synthesisTarget.placement } : {}),
          // A whole-request recovery goes only to the verified computer that held the original sources.
          ...(synthesisTarget?.placement === 'peer-whole-request' && synthesisTarget.scope?.recipientIdentity
            ? { expectedRecipient: synthesisTarget.scope.recipientIdentity } : {}),
          // A later turn goes to the computer that took the first one, even when another is free sooner.
          ...(!synthesisTarget && later && placement === 'peer-whole-request' && attempt.authorization?.recipientIdentity
            ? { expectedRecipient: attempt.authorization.recipientIdentity } : {}),
          ...(published ? { publication, publisherEpoch: store.writerEpoch,
            async onPublished(record) {
              controller.signal.throwIfAborted();
              const projection = await store.project(thread.id, attempt.id, record);
              controller.signal.throwIfAborted();
              assert(live() && matches(projection), 'Publication projection is no longer current');
              assert(projection.content.length <= limits.maxResponseCharacters, 'Published response exceeds conversation limit');
              response.content = projection.content; response.publicationDigests = copy(projection.publicationDigests);
              response.status = 'streaming'; attempt.status = 'executing';
              run.publicationTerminal = projection.terminal;
              publishedResponses.set(thread.id, { ...response });
              notify(); controller.signal.throwIfAborted();
            } } : {}),
          onDelta(envelope) {
            if (!live() || !matches(envelope)) return;
            // A tool turn's text is the model's call for the host. It is read when the turn completes, never shown or saved as the answer.
            if (tool) { assert(typeof envelope.text === 'string', 'Invalid response delta'); return; }
            assert(!published, 'Canonical response requires its saved publication');
            assert(Number.isSafeInteger(envelope.sequence) && envelope.sequence >= 0, 'Invalid response sequence');
            if (envelope.sequence < run.nextSequence) return;
            assert(envelope.sequence === run.nextSequence, 'Response stream has a gap');
            assert(typeof envelope.text === 'string', 'Invalid response delta');
            assert(response.content.length + envelope.text.length <= limits.maxResponseCharacters, 'Response exceeds the conversation limit');
            run.nextSequence++;
            response.content += envelope.text; response.status = 'streaming'; attempt.status = 'executing';
            if (run.nextSequence === 1 || run.nextSequence % checkpointDeltas === 0) persist([thread]);
            else notifyStreaming();
          },
          onActivity(envelope) {
            // Ephemeral execution metadata only; never persisted and never output text.
            assert(live() && matches(envelope) && attempt.status === 'executing', 'Late or unbound execution activity');
            const activity = partitionActivity(envelope, attempt.execution?.identity, run.activity, true);
            run.activity = activity;
            attempt.execution = { ...attempt.execution, stepSummary: copy(activity.stepSummary) };
            notify();
          },
          onPhase(envelope) {
            if (!live() || !matches(envelope)) return;
            assert(GENERATION_PHASES.includes(envelope.phase), 'Invalid generation phase');
            if (attempt.execution?.generationPhase === envelope.phase) return;
            if (!tool) recordActivity(attempt, envelope.phase, now());
            attempt.execution = { ...(attempt.execution || {}), generationPhase: envelope.phase };
            notify();
          },
          onThinking(envelope) {
            // A tool turn's thinking belongs to the host's call, not the answer shown.
            if (tool || !live() || !matches(envelope)) return;
            assert(typeof envelope.text === 'string', 'Invalid thinking text');
            const previous = attempt.thinking ?? '';
            const room = limits.maxResponseCharacters - previous.length;
            if (room <= 0 || !envelope.text) return;
            attempt.thinking = previous + envelope.text.slice(0, room);
            notifyStreaming();
          },
          onState(envelope) {
            if (!live() || !matches(envelope)) return;
            assert(['queued', 'loading', 'executing'].includes(envelope.status), 'Invalid execution state');
            const previousPhase = attempt.execution?.generationPhase ?? null;
            attempt.status = envelope.status; attempt.execution = copy(envelope.execution || null);
            if (previousPhase && attempt.status === 'executing' && attempt.execution && !attempt.execution.generationPhase) {
              attempt.execution.generationPhase = previousPhase;
            }
            if (!tool) {
              const kind = attempt.execution?.delivery === 'reconnecting' ? 'reconnecting' : envelope.status;
              const prior = attempt.activityHistory?.at(-1)?.kind;
              if (kind !== 'executing' || ['queued', 'loading', 'reconnecting'].includes(prior)) recordActivity(attempt, kind, now());
            }
            const refusal = refusalOf(attempt.execution);
            if (refusal) { run.refused = true; controller.abort(new Error(refusal)); return; }
            if (synthesisTarget && attempt.execution?.placement && attempt.execution.placement !== synthesisTarget.placement) {
              run.refused = true;
              controller.abort(new Error('Execution placement changed. Retry starts a new authorized attempt.'));
              return;
            }
            notify();
          },
          async requestApproval(preview) {
            preview = copy(preview);
            controller.signal.throwIfAborted();
            if (synthesisTarget?.kind === 'local') {
              throw new Error('Execution recipients changed. Retry starts a new authorized attempt.');
            }
            assert(matches(preview) && typeof preview.id === 'string' && preview.id
              && typeof preview.peerId === 'string' && preview.peerId && Number.isFinite(preview.expiresAt)
              && preview.expiresAt > now(), 'Invalid conversation disclosure');
            assert(preview.executionTimeoutMs === undefined || Number.isSafeInteger(preview.executionTimeoutMs)
              && preview.executionTimeoutMs > 0 && preview.executionTimeoutMs <= limits.attemptTimeoutMs,
            'Invalid execution authorization window');
            assert(!run.approval, 'An approval is already pending');
            const scope = disclosureScope(request, preview, requester());
            assert(scope && preview.privacyBinding, 'Verified, policy-bound execution recipients are required');
            const recipients = disclosureRecipients(scope, preview);
            const hops = preview.privacyBinding.route?.hops || [];
            const paired = request.model.fleet || preview.privateDelegation;
            let required = recipients;
            if (paired) {
              const route = preview.privacyBinding.route.route, coordinator = preview.recipientIdentity;
              assert(preview.privateDelegation && (!request.model.fleet || request.model.fleet.requester.participantId === coordinator),
                'Paired route omitted its coordinator');
              const workers = route?.schema === 'reploid.paired-whole-route/v1' && route.requester === coordinator
                ? [route.providerIdentity] : route?.schema === 'reploid.partition-route/v1' ? route.stages?.map(stage => stage.participantId) : null;
              assert(workers?.length && workers.every(id => typeof id === 'string' && id), 'Current exact paired route required');
              required = [coordinator, ...workers];
              assert(Array.isArray(preview.inputRecipients) && new Set(preview.inputRecipients).size === new Set(required).size
                && required.every(id => preview.inputRecipients.includes(id)), 'Paired preview omitted execution recipients');
            }
            const expected = new Set(required);
            assert(hops.length === expected.size && hops.every(hop => hop.placement === 'remote' && expected.has(hop.recipient)),
              'Execution binding differs from the complete verified recipient set');
            const binding = await bindExecutionRoute(request, preview.privacyBinding.route);
            assert(sendingNetwork === networkId(), 'Network changed after Send. Review the destination again.');
            assert(sameExecutionBinding(binding, preview.privacyBinding), 'Execution binding changed before approval');
            controller.signal.throwIfAborted();
            if (scope) { scope.policyId = binding.policyId; scope.routeId = binding.routeId; }
            // Synthesis recovery discloses original passages only to the exact verified recipient binding of the interrupted attempt.
            if (synthesisTarget?.kind === 'remote') {
              assert(sendingNetwork === synthesisTarget.networkId, 'The network changed after search was allowed.');
              assert(binding.policyId === synthesisTarget.policyId && binding.routeId === synthesisTarget.routeId
                && sameSynthesisScope(scope, synthesisTarget.scope)
                && canonicalPartitionJson(approvedRecipients(preview)) === canonicalPartitionJson(synthesisTarget.recipients),
              attempt.searchPermission ? SEARCH_RECIPIENTS_CHANGED : 'Execution recipients changed. Retry starts a new authorized attempt.');
            }
            assert(!later || attempt.privacyBinding, 'Execution recipients changed. Retry starts a new authorized attempt.');
            assert(!attempt.privacyBinding || attempt.privacyBinding.policyId === binding.policyId
              && attempt.privacyBinding.routeId === binding.routeId, 'Execution recipients changed. Retry starts a new authorized attempt.');
            attempt.privacyBinding = copy(binding);
            const previewRecipients = approvedRecipients(preview);
            // A renewed split is approved for this attempt even on the same computers: no stored permission named its route.
            const operatorChangedOnRetry = renewedRoute || priorRetryOperators.length > 0 && retryChangesOperator(priorRetryOperators, previewRecipients);
            const grant = !remotePermissions && (!operatorChangedOnRetry || attempt.authorization?.kind === 'thread-grant')
              && matchingThreadGrant(thread.grants, scope);
            if (published) assert(publishedDisclosures.has(scope?.disclosure), 'Canonical disclosure requires exact verified partition recipients');
            // Retrieved passages go only to verified recipients the per-answer search permission listed.
            if (attempt.searchPermission) assert(previewRecipients
              .every(recipient => attempt.searchPermission.recipients.includes(recipient)), SEARCH_RECIPIENTS_CHANGED);
            if (attempt.authorization?.kind === 'permission' || attempt.authorization?.source === 'approval' && attempt.authorization.networkId) {
              assert(!attempt.authorization.networkId || attempt.authorization.networkId === networkId(), 'The network changed after approval');
              assert(scope && attempt.authorization.peerId === preview.peerId && Object.keys(scope).every(key =>
                JSON.stringify(attempt.authorization[key]) === JSON.stringify(scope[key])),
              'Execution recipients changed. Retry starts a new authorized attempt.');
              // A later model turn of this attempt (the answer after a tool call) goes to the same verified recipients under
              // the same authorization. Its own preview sets the window, and a stored permission must still cover it.
              if (!renewed && live() && preview.expiresAt > now()) {
                if (attempt.authorization.kind === 'permission') {
                  const need = remotePermissionNeed({ networkId: sendingNetwork, sharingScope: request.permissions.sharingScope,
                    disclosure: scope.disclosure, model: request.model, policyId: scope.policyId, routeId: scope.routeId });
                  if (run.requiresOwnApproval || covering(need)?.id !== attempt.authorization.permissionId) return false;
                }
                attempt.authorization = { ...attempt.authorization,
                  expiresAt: preview.executionTimeoutMs === undefined ? preview.expiresAt : now() + preview.executionTimeoutMs };
                renewed = true;
                await persist([thread]); controller.signal.throwIfAborted();
              }
              return live() && preview.expiresAt > now() && attempt.authorization.expiresAt > now();
            }
            if (authorizeDisclosure) {
              assert(scope, 'Peer disclosure does not match the selected model and verified recipients');
              if (attempt.authorization?.source === 'send') {
                assert(attempt.authorization.peerId === preview.peerId && Object.keys(scope).every(key =>
                  JSON.stringify(attempt.authorization[key]) === JSON.stringify(scope[key])),
                'Execution recipients changed. Retry starts a new authorized attempt.');
                if (renewed) return live() && preview.expiresAt > now() && attempt.authorization.expiresAt > now();
              }
              // The host authorizes exactly what is sent, including any retrieved sources. A later model turn sends
              // more than the first did, so the host is asked again for it.
              const accepted = authorizeDisclosure({ request: copy({ ...disclosing, threadId: thread.id, attemptId: attempt.id,
                ...(attempt.retrieval ? { retrieval: attempt.retrieval } : {}) }), preview: copy({ ...preview, privacyBinding: binding }) });
              if (accepted !== true || !live() || preview.expiresAt <= now()) return false;
              attempt.authorization = { kind: 'once', grantId: null, peerId: preview.peerId,
                ...copy(scope), source: 'send', expiresAt: preview.expiresAt };
              renewed = true;
              await persist([thread]); controller.signal.throwIfAborted();
              return true;
            }
            if (grant) {
              if (attempt.authorization?.kind === 'thread-grant') {
                assert(attempt.authorization.peerId === preview.peerId && Object.keys(scope).every(key =>
                  JSON.stringify(attempt.authorization[key]) === JSON.stringify(scope[key])),
                'Execution recipients changed. Retry starts a new authorized attempt.');
                renewed = true;
                return live() && preview.expiresAt > now();
              }
              attempt.authorization = { kind: 'thread-grant', grantId: grant.id, peerId: preview.peerId, ...copy(scope) };
              renewed = true;
              await persist([thread]); controller.signal.throwIfAborted();
              return true;
            }
            // Unverified partition recipients are never offered; with a permission port, no unverified recipient is.
            assert(scope || !request.model.partition && !remotePermissions, DISCLOSURE_MISMATCH);
            const need = remotePermissions ? remotePermissionNeed({ networkId: sendingNetwork, sharingScope: request.permissions.sharingScope,
              disclosure: scope.disclosure, model: request.model, policyId: scope.policyId, routeId: scope.routeId }) : null;
            if (need && !run.requiresOwnApproval && !operatorChangedOnRetry && prepareRemotePermission) prepareRemotePermission(copy(need));
            const permission = !run.requiresOwnApproval && !operatorChangedOnRetry && covering(need);
            if (permission) {
              attempt.authorization = permitted(scope, preview, permission);
              await persist([thread]); controller.signal.throwIfAborted();
              return live() && preview.expiresAt > now() && covering(need)?.id === permission.id;
            }
            // Retrying onto a different operator never inherits pre-existing standing permissions.
            if (operatorChangedOnRetry) run.blockedPermissionIds = preExistingPermissionIds;
            // Outside every stored permission: nothing is sent until one covers it (resumePermitted) or it is declined.
            attempt.status = 'approval';
            attempt.approval = { ...copy(preview), reusable: !!scope, ...(need ? { permissionNeed: need } : {}) };
            clearTimeout(timer);
            return new Promise(resolve => {
              const expiry = setTimeout(() => finish(false), Math.min(limits.attemptTimeoutMs, preview.expiresAt - now()));
              const finish = accepted => {
                clearTimeout(expiry); run.approval = null; attempt.approval = null;
                if (live()) timer = startTimer();
                if (live()) attempt.status = 'queued'; notify(); resolve(accepted);
              };
              run.approval = finish; notify();
            });
          }
        }).catch(error => {
          keepFailure(error);
          // The first turn reached that computer, so the mesh's "nothing was sent" would be untrue here.
          throw later && error?.code === 'PINNED_RECIPIENT_UNAVAILABLE' ? new Error(failureMessages.CONNECTION_LOST, { cause: error }) : error;
        });
        // A Stop that arrives once the answer is finished cannot undo its charge, so its record is kept. Its text is not.
        if (controller.signal.aborted && matches(result)) { assertModel(result); keepExecution(result); }
        controller.signal.throwIfAborted();
        if (synthesisTarget) {
          if (synthesisTarget.kind === 'remote') {
            assert(attempt.authorization && attempt.privacyBinding,
              attempt.searchPermission ? SEARCH_RECIPIENTS_CHANGED : 'Execution recipients changed. Retry starts a new authorized attempt.');
          }
          const actualPlacement = result.execution?.placement ?? attempt.execution?.placement ?? null;
          assert(actualPlacement === synthesisTarget.placement,
            'Execution placement changed. Retry starts a new authorized attempt.');
        }
        assert(!later || !attempt.privacyBinding || renewed, 'Execution recipients changed. Retry starts a new authorized attempt.');
        assert(matches(result), 'Response identity mismatch');
        assertModel(result);
        placement = result.execution?.placement ?? null;
        return result;
      };
      // A search-backed answer is one web_search exchange on the shared engine (search-answer.js): the model is asked
      // first where this request's route carries a tool turn, and the person's request is the call elsewhere.
      const searchAnswer = () => {
        const route = routeFor(request.retrieval);
        const { retrieval: _optIn, ...input } = dispatched;
        return answerWithSearch({ attempt, input, transport, signal: controller.signal, dispatch, refusalOf, provider: route.provider, now,
          reuseSources: !!synthesisRecovery, sourceCallId: synthesisRecovery?.sourceCallId ?? null,
          sourced: record => retriever.dispatch(dispatched, record), save: () => persist([thread]),
          // Consent covers one search service on one network, once; then this host decides the call itself.
          async authorize(query, origin) {
            const expected = attempt.retrieval.provider;
            if (route.provider.id !== expected.id || route.provider.version !== expected.version) return 'the search destination changed after Send';
            if (searchPermission && searchPermission.networkId !== networkId()) return 'the network changed after Send';
            return !authorizeTool || await authorizeTool(copy({ action: 'tool.execute', name: attempt.toolCall.name, args: { query }, threadId: thread.id,
              attemptId: attempt.id, route: request.retrieval.route ?? 'default', origin, searchPermission: attempt.searchPermission ?? null,
              ...(request.retrieval.mode ? { mode: request.retrieval.mode } : {}) })) === true;
          },
          // Provenance is durable before any source text can be disclosed; failure dispatches nothing.
          // The attempt id keys this answer's costs in provider usage logs; it is never part of the query.
          async search() {
            attempt.retrieval = await retriever.retrieve(attempt.retrieval, controller.signal, { answer: attempt.id, beforeDisclosure: beforeRetrievalDisclosure,
              onProgress(progress) {
                if (!live() || attempt.retrieval.outcome !== 'pending') return;
                attempt.retrieval.progress = copy(progress); notify();
              } });
            await persist([thread]);
            return attempt.retrieval;
          } });
      };
      try {
        if (transactional) await admitted;
        controller.signal.throwIfAborted();
        // Ordinary follow-ups retain the evidence supplied with their earlier turns (send() says when not), without the instruction
        // to answer from it alone. Validate the saved digest again, then persist exactly what the new Send will disclose. Search-only
        // grants never enter this path; they still exclude history. Retry uses this frozen input.
        if (sourceHistory.length) {
          dispatched = copy(request);
          for (const { index, record } of sourceHistory) {
            const restored = await withSourceContext({ messages: [dispatched.messages[index]] }, record, undefined, { followUp: true });
            controller.signal.throwIfAborted();
            dispatched.messages[index] = restored.messages[0];
          }
          attempt.request = copy(dispatched);
          await persist([thread]); controller.signal.throwIfAborted();
        }
        const result = request.retrieval ? await searchAnswer() : await dispatch(dispatched);
        controller.signal.throwIfAborted();
        assert(published ? run.publicationTerminal === true && result.content === response.content
          : !response.content || result.content === response.content, 'Completed response differs from its stream');
        if (transactional) await store.assertCurrentWriter();
        keepExecution(result);
        const refusal = refusalOf(attempt.execution);
        assert(!refusal, refusal);
        response.content = result.content;
        assert(!isIncompleteLimitStopReason(attempt.execution?.stopReason),
          'The answer reached its generation limit and is incomplete. Its partial text is preserved; retry starts a new attempt.');
        assert(published || result.content.trim(), 'Invalid completed response');
        // Mechanical citation evidence for the finished answer, with its verification cost entry. A stop during
        // checking leaves the rest unverified. Costs stay in the record, never in the conversation text.
        if (attempt.retrieval) attempt.retrieval = withVerification(attempt.retrieval,
          await retriever.verify(result.content, attempt.retrieval, controller.signal, beforeRetrievalDisclosure));
        controller.signal.throwIfAborted();
        response.status = 'completed'; attempt.status = 'completed';
      } catch (error) {
        let cancelled = controller.signal.aborted;
        if (published && cancelled && publication) {
          try {
            const saved = await publication.reconcile();
            const durableAttempt = saved.attempts.find(item => item.identity.attemptId === attempt.id);
            cancelled = !durableAttempt || durableAttempt.status === 'cancelled';
            // A commit can race cancellation before its projection: settle the
            // live view to exactly the verified durable records of this attempt.
            const records = saved.records.filter(record => record.publication.attemptId === attempt.id);
            const content = records.map(record => record.publication.delta?.text ?? '').join('');
            if (content.length <= limits.maxResponseCharacters) {
              response.content = content; response.publicationDigests = records.map(record => record.publication.publicationDigest);
            }
          } catch { cancelled = false; } // Unknown storage is not confirmed cancellation.
        }
        const reason = controller.signal.reason || error;
        // A search that never ran ends with its attempt: nothing reached the search service.
        if (attempt.retrieval?.outcome === 'pending') attempt.retrieval = endUnsearchedRecord(attempt.retrieval,
          controller.signal.aborted ? 'cancelled' : 'not-run', now(), routes.get(request.retrieval?.route ?? 'default')?.provider);
        if (attempt.toolCall?.status === 'pending') attempt.toolCall.status = controller.signal.aborted ? 'cancelled' : 'failed';
        // A refused executor, storage failure, or exceeded deadline settles as failed, distinct from a user Stop.
        attempt.status = cancelled && !run.refused && !run.storageFailed && reason?.code !== 'ANSWER_DEADLINE_EXCEEDED' ? 'cancelled' : 'failed';
        attempt.error = String(reason?.message || error);
        response.status = attempt.status;
      } finally {
        clearTimeout(timer); controller.signal.removeEventListener('abort', aborted);
        run.approval?.(false); attempt.approval = null; attempt.finishedAt = now();
        clearGenerationPhase(attempt.execution);
        recordActivity(attempt, attempt.status, attempt.finishedAt);
        attempt.provenance = answerProvenance(thread, attempt, { localIds: localIds() });
        runs.delete(thread.id); await persist([thread]);
        if (publishedResponses.delete(thread.id)) notify();
      }
      return copy(attempt);
    })();
    if (transactional) Object.defineProperty(run.completion, 'admitted', { value: admitted, enumerable: false });
    return run.completion;
  };
  if (loaded) { const initialSave = persist(); initialSave?.catch(() => {}); }
  return Object.freeze({
    getState: snapshot,
    authorizePublication({ conversationId, writerEpoch, action, attempt: identity }) {
      if (!transactional || writerEpoch !== store.writerEpoch || !['admit', 'publish', 'cancel'].includes(action)
        || !identity || identity.publisherEpoch !== writerEpoch
        || identity.schema !== ORDERED_PUBLICATION_ATTEMPT_SCHEMA && identity.requesterId !== participantId) return false;
      const thread = threads.find(item => item.id === conversationId), attempt = thread?.attempts.find(item => item.id === identity.attemptId);
      if (!attempt || attempt.publicationMode !== 'canonical') return false;
      // Stopping an admitted attempt remains permitted after disclosure expires.
      if (action === 'cancel') return !storageError;
      const run = runs.get(conversationId);
      if (closed || storageError || !run || run.controller.signal.aborted || thread.attempts.at(-1) !== attempt) return false;
      const saved = durableThreads.find(item => item.id === conversationId)?.attempts.find(item => item.id === attempt.id);
      const auth = saved?.authorization;
      if (!auth || auth.modelIdentity !== attempt.request.model.identity || action === 'admit' && auth.networkId && auth.networkId !== networkId()) return false;
      if (identity.schema === ORDERED_PUBLICATION_ATTEMPT_SCHEMA) {
        // Ordered recipients are the complete approved route, bound to the
        // authenticated requester identity saved with the authorization.
        try {
          if (auth.disclosure !== 'ordered-partition-activations-and-tokens' || identity.threadId !== conversationId
            || identity.requesterId !== auth.requesterIdentity
            || canonicalPartitionJson(identity.route) !== canonicalPartitionJson(auth.route)) return false;
        } catch { return false; }
      } else if (auth.disclosure !== 'partition-activations-and-tokens' || identity.stages?.[0]?.participantId !== auth.participantA
        || identity.stages?.[1]?.participantId !== auth.recipientIdentity) return false;
      if (auth.kind === 'thread-grant') return thread.grants.some(grant => grant.id === auth.grantId && grant.revokedAt === null);
      // Revoking a permission stops new disclosures only; an admitted answer continues until stopped.
      return ['once', 'permission'].includes(auth.kind) && auth.expiresAt > now();
    },
    subscribe(listener) { listeners.add(listener); listener(snapshot()); return () => listeners.delete(listener); },
    /** The state as `getState` returns it, frozen and sharing its saved conversations instead of copying them. */
    view,
    /** `subscribe` for observers that read without changing: each change delivers `view()`. */
    observe(listener) { viewers.add(listener); listener(view()); return () => viewers.delete(listener); },
    createThread({ model, purpose = '', members = [], permissions = {}, privacy = null, systemContext = null, automaticModel = false }) {
      current(); assert(threads.length < limits.maxThreads, 'Conversation limit reached');
      assert(typeof automaticModel === 'boolean', 'Invalid automatic model selection');
      assert(typeof purpose === 'string' && purpose.length <= limits.maxMessageCharacters, 'Invalid conversation purpose');
      assert(Array.isArray(members) && members.every(member => typeof member === 'string' && member), 'Invalid conversation members');
      const thread = { id: id(), ...(automaticModel ? { automaticModel: true } : {}), model: modelIdentity(model), purpose, systemContext: validateSystemContext(systemContext), members: [...new Set([participantId, ...members])],
        privacy: privacy === null ? createExecutionPolicy() : requestExecutionPolicy({ privacy }), permissions: copy(permissions), grants: [], messages: [], attempts: [], closed: false, createdAt: now() };
      const previousSelectedId = selectedId;
      threads.push(thread); selectedId = thread.id; const saved = persist([thread]);
      if (!transactional) return thread.id;
      return saved.then(() => thread.id, error => {
        const index = threads.indexOf(thread);
        if (index >= 0) threads.splice(index, 1);
        if (selectedId === thread.id) selectedId = previousSelectedId;
        notify();
        throw error;
      });
    },
    /** Adds conversations from an export file. A conversation whose id is already here is skipped, never
     * overwritten or merged. Nothing is sent, selected or resumed, and no grant is restored. `dryRun`
     * validates and reports the same result without adding anything. */
    importThreads(input, { dryRun = false } = {}) {
      current();
      assert(!transactional, 'Conversations cannot be imported into a published history');
      assert(Array.isArray(input) && input.length <= limits.maxThreads * 4, 'Invalid imported conversations');
      const known = new Set(threads.map(thread => thread.id)), added = [], skipped = [];
      for (const source of input) {
        const thread = importedThread(source);
        if (known.has(thread.id)) { skipped.push(thread.id); continue; }
        known.add(thread.id); added.push(thread);
      }
      assert(threads.length + added.length <= limits.maxThreads,
        `Conversation limit reached: ${threads.length} here, ${added.length} to add, ${limits.maxThreads} allowed`);
      if (dryRun || !added.length) return { added: added.map(thread => thread.id), skipped };
      threads.push(...added);
      try { persist(); } catch (error) { threads.splice(threads.length - added.length, added.length); notify(); throw error; }
      return { added: added.map(thread => thread.id), skipped };
    },
    select(threadId) { current(); if (threadId !== null) find(threadId); selectedId = threadId; const saved = persist([]); if (transactional) notify(); return saved; },
    resolveAutomaticModel(threadId, model, systemContext, { keepAutomatic = false } = {}) {
      current(); const thread = find(threadId);
      assert(typeof keepAutomatic === 'boolean', 'Invalid automatic model selection');
      assert(thread.automaticModel === true && !thread.closed && !runs.has(threadId)
        && !thread.messages.length && !thread.attempts.length && !thread.grants.length, 'Only an unused automatic model may change');
      assert(thread.permissions.executionLocation !== 'local' && thread.permissions.sharingScope !== 'local' || !model.partition, 'This model requires network execution');
      const candidate = { model: modelIdentity(model), systemContext: validateSystemContext(systemContext), automaticModel: keepAutomatic };
      const previous = { model: thread.model, systemContext: thread.systemContext, automaticModel: thread.automaticModel };
      Object.assign(thread, candidate);
      try { return persist([thread]); } catch (error) { Object.assign(thread, previous); notify(); throw error; }
    },
    setExecutionLocation(threadId, location) {
      current(); const thread = find(threadId);
      assert(['auto', 'local', 'network'].includes(location), 'Invalid execution location');
      assert(!thread.closed && !runs.has(threadId), 'Change execution location only in an open idle conversation');
      assert(location !== 'local' || !thread.model.partition, 'This model requires network execution');
      const previous = thread.permissions, automaticModel = thread.automaticModel, pin = thread.computerPin;
      thread.automaticModel = false;
      thread.permissions = { ...previous, executionLocation: location, sharingScope: location === 'local' ? 'local' : 'mesh' };
      if (previous.executionLocation !== thread.permissions.executionLocation || previous.sharingScope !== thread.permissions.sharingScope) clearPin(thread);
      try { return persist([thread]); } catch (error) { thread.permissions = previous; thread.automaticModel = automaticModel; restorePin(thread, pin); notify(); throw error; }
    },
    setExecutionPrivacy(threadId, value) {
      current(); const thread = find(threadId);
      assert(!thread.closed && !runs.has(threadId), 'Change privacy only in an open idle conversation');
      const privacy = requestExecutionPolicy({ model: thread.model, permissions: thread.permissions, privacy: value });
      assertAvailableExecutionPolicy(privacy);
      const previous = thread.privacy, reset = thread.executionSettingsReset, pin = thread.computerPin;
      thread.privacy = copy(privacy);
      delete thread.executionSettingsReset;
      if (JSON.stringify(previous) !== JSON.stringify(thread.privacy)) clearPin(thread);
      try { return persist([thread]); } catch (error) { thread.privacy = previous; if (reset) thread.executionSettingsReset = true; restorePin(thread, pin); notify(); throw error; }
    },
    setSystemContext(threadId, value) {
      current(); const thread = find(threadId);
      assert(!thread.closed && !runs.has(threadId), 'Change context only in an open idle conversation');
      const previous = thread.systemContext;
      thread.systemContext = validateSystemContext(value);
      try { return persist([thread]); } catch (error) { thread.systemContext = previous; notify(); throw error; }
    },
    renameThread(threadId, title) { current(); assert(typeof title === 'string' && title.trim() && title.length <= limits.maxMessageCharacters, 'Invalid conversation title'); const thread = find(threadId); thread.title = title.trim(); return persist([thread]); },
    closeThread(threadId) { current(); const thread = find(threadId); thread.closed = true; if (selectedId === threadId) selectedId = null; return persist([thread]); },
    reopenThread(threadId) { current(); const thread = find(threadId); thread.closed = false; selectedId = threadId; return persist([thread]); },
    supportsAutomaticSearch,
    /** `retrieval` opts this request into search-backed answering: `{ route?, query?, limits?, mode? }`, the query defaulting
     * to the message. Mode 'auto' lets the model decide whether to search; 'first' searches before the model is asked. A search-answer route also needs `searchPermission` for this answer. */
    send(threadId, content, { select = true, authorizeDisclosure = null, retrieval = null, searchPermission = null, priorRecipients = null, partitionRoute = null } = {}) {
      current(); const thread = find(threadId), savedModel = thread.model;
      assert(!thread.closed && !runs.has(threadId), 'Open an idle conversation before sending');
      assert(runs.size < limits.maxConcurrentAttempts && thread.messages.length + 2 <= limits.maxMessagesPerThread, 'Conversation allowance reached');
      const route = retrieval === null ? null : routeFor(retrieval);
      const { route: routeName = 'default', mode, ...input } = retrieval ?? {};
      assert(mode === undefined || mode === 'auto' || mode === 'first', 'Invalid search mode');
      if (mode === 'auto') assert(supportsAutomaticSearch({ model: thread.model, permissions: thread.permissions, privacy: thread.privacy }),
        'This execution route cannot offer model-driven search');
      const searched = route && { ...(routeName === 'default' ? {} : { route: routeName }), ...(mode ? { mode } : {}),
        ...route.retriever.request(input, text(content)) };
      const permission = searchGrant(thread, route, searched, searchPermission);
      const message = { id: id(), role: 'user', content: text(content), status: 'completed' };
      thread.messages.push(message);
      // Inkling 2 reads slowly: an earlier search's sources held up even "thanks!" for half a minute. It can search again instead.
      const { messages, sourceHistory } = composeSendMessages(thread, message, !!permission && !mode, !!searched && (mode !== 'auto' || searchesByWord(thread.model)));
      try {
        if (partitionRoute) thread.model = onRoute(savedModel, partitionRoute);
        return start(thread, { model: thread.model, permissions: thread.permissions, privacy: thread.privacy, members: thread.members, messages,
          ...(searched ? { retrieval: searched } : {}) }, message.id, null, select, authorizeDisclosure, permission, sourceHistory, null, priorRecipients, !!partitionRoute);
      } catch (error) { thread.messages.pop(); thread.model = savedModel; throw error; }
    },
    /**
     * The messages `send` would dispatch for `content` in this conversation, composed by the same function and changing
     * nothing. Retrieved passages of a search-backed send are added at dispatch and are not part of this list.
     */
    previewMessages(threadId, content, { searched = false } = {}) {
      current(); const thread = find(threadId);
      const message = { id: null, role: 'user', content: text(content), status: 'completed' };
      return copy(composeSendMessages({ ...thread, messages: [...thread.messages, message] }, message, searched).messages);
    },
    /** A search-answer retry searches and discloses again, so it needs a fresh `searchPermission`.
     * When a failed or interrupted search attempt already completed retrieval and emitted a visible partial answer
     * from a verified recipient, retrying with the same query and route starts a new synthesis on the original
     * digest-checked source record pinned to that verified recipient unless `freshSearch` is true. A renewed
     * `partitionRoute` has no such recipient any more, so it searches again. */
    retry(threadId, attemptId, { searchPermission = null, retrievalQuery = null, retrievalRoute = null, freshSearch = false, longAnswer = false, authorizeDisclosure = null, partitionRoute = null } = {}) {
      current(); const thread = find(threadId), attempt = thread.attempts.at(-1), savedModel = thread.model;
      assert(canRetryAttempt(thread, attemptId), 'Only the latest interrupted or unsuccessful response can be retried');
      const previousRouteName = attempt.request.retrieval?.route ?? 'default';
      const nextRouteName = retrievalRoute ?? previousRouteName;
      const routeChanged = !!attempt.request.retrieval && nextRouteName !== previousRouteName;
      if (retrievalRoute !== null) assert(!!attempt.request.retrieval, 'Only a search-backed response can change search routes');
      const request = copy(attempt.request);
      if (partitionRoute) request.model = onRoute(request.model, partitionRoute);
      if (longAnswer === true) {
        assert(canRetryLongAnswer(attempt), 'This answer cannot be retried with a longer limit');
        assert(!freshSearch && !routeChanged, 'A longer retry cannot change the search request');
        request.longAnswer = true;
      } else delete request.longAnswer;
      validateExecutionPolicy(request.privacy); // Old attempts are readable, never executable.
      if (routeChanged) {
        if (nextRouteName === 'default') delete request.retrieval.route;
        else request.retrieval.route = nextRouteName;
      }
      const route = request.retrieval ? routeFor(request.retrieval) : null;
      if (route && !searchPermission) assert(!routeChanged && route.provider.id === attempt.retrieval?.provider.id
        && route.provider.version === attempt.retrieval?.provider.version, 'Search destination changed. Start a new search.');
      let queryChanged = false;
      if (retrievalQuery !== null) {
        assert(route, 'Only a search-backed response can change search queries');
        const normalized = route.retriever.request({ query: retrievalQuery, limits: request.retrieval.limits }, retrievalQuery);
        queryChanged = normalized.query !== (attempt.retrieval?.query ?? request.retrieval?.query);
        assert(longAnswer !== true || !queryChanged, 'A longer retry cannot change the search request');
        if (queryChanged || !searchPermission) assert(route && searchPermission, 'Changing a retry query requires fresh search permission');
        request.retrieval = { ...request.retrieval, ...normalized };
      }
      if (routeChanged && route?.permission) assert(searchPermission, 'Changing a retry route requires fresh search permission');
      const permission = searchGrant(thread, route, request.retrieval, searchPermission);
      const synthesisRecovery = !partitionRoute && !freshSearch && !queryChanged && !routeChanged && route
        ? prepareSynthesisRecovery({ messages: thread.messages, attempt, provider: route.provider, permission, currentNetwork: networkId(), refusalOf })
        : null;
      // The conversation continues on the route of its newest attempt; the attempts before it keep the one they had.
      if (partitionRoute) thread.model = onRoute(savedModel, partitionRoute);
      try { return start(thread, request, attempt.userMessageId, attempt.id, true, authorizeDisclosure, permission, [], synthesisRecovery, null, !!partitionRoute); }
      catch (error) { thread.model = savedModel; throw error; }
    },
    approve(threadId, attemptId, previewId, accepted, { remember = false, once = null } = {}) {
      current(); const thread = find(threadId), attempt = thread.attempts.at(-1), run = runs.get(threadId);
      assert(attempt?.id === attemptId && attempt.approval?.id === previewId && run?.approval, 'Approval no longer matches this attempt');
      assert(!run.deciding, 'Approval is already being recorded');
      if (accepted !== true) { run.controller.abort(new Error('Disclosure declined')); return; }
      // A host with standing permissions may instead present a grant for this particular verified preview.
      const need = attempt.approval.permissionNeed;
      if (remotePermissions || once) {
        assert(!remember && need?.routeId && need.networkId === networkId() && once
          && remotePermissionCovers(validateRemotePermission(once), need), 'Remote disclosure requires the remote contributor permission for this preview');
      }
      const stillAllowed = () => !run.controller.signal.aborted && attempt.approval?.expiresAt > now() && (!once || need.networkId === networkId());
      const allowed = stillAllowed();
      if (allowed) {
        const scope = disclosureScope(attempt.request, attempt.approval, requester());
        if (scope && attempt.privacyBinding) Object.assign(scope, { policyId: attempt.privacyBinding.policyId, routeId: attempt.privacyBinding.routeId });
        let grant = null;
        if (remember) {
          assert(scope, 'Reusable disclosure requires a verified recipient and exact execution identity');
          assert(thread.grants.length < limits.maxThreadGrants, 'Conversation grant limit reached');
          grant = { id: id(), meshId, threadId, ...scope, createdAt: now(), revokedAt: null };
          thread.grants.push(grant);
        }
        attempt.authorization = { kind: remember ? 'thread-grant' : 'once', grantId: grant?.id || null,
          peerId: attempt.approval.peerId, recipientIdentity: attempt.approval.recipientIdentity || null,
          ...copy(scope), source: 'approval', ...(once ? { networkId: need.networkId, wording: copy(once.wording) } : {}), recipients: approvedRecipients(attempt.approval), expiresAt: attempt.approval.expiresAt };
        run.deciding = true;
        const fail = error => { if (grant) thread.grants.pop(); attempt.authorization = null; run.approval?.(false); run.deciding = false; throw error; };
        try {
          const saved = persist([thread]);
          if (transactional) return saved.then(() => {
            run.deciding = false;
            run.approval?.(allowed && stillAllowed());
          }, fail);
          run.deciding = false;
        } catch (error) { return fail(error); }
      }
      if (!run.approval) return; // A state observer may have revoked the grant or cancelled.
      run.approval(allowed && stillAllowed());
    },
    /** Continues every waiting attempt that a stored permission now covers; others stay waiting and send nothing. */
    resumePermitted() {
      current(); const resumed = [];
      for (const thread of threads) {
        const attempt = thread.attempts.at(-1), run = runs.get(thread.id), permission = covering(attempt?.approval?.permissionNeed);
        if (!permission || !run?.approval || run.requiresOwnApproval || run.blockedPermissionIds?.has(permission.id) || run.deciding || run.controller.signal.aborted || attempt.approval.expiresAt <= now()) continue;
        const scope = disclosureScope(attempt.request, attempt.approval, requester());
        if (scope && attempt.privacyBinding) Object.assign(scope, { policyId: attempt.privacyBinding.policyId, routeId: attempt.privacyBinding.routeId });
        if (!scope) continue;
        attempt.authorization = permitted(scope, attempt.approval, permission); run.deciding = true;
        const settle = () => {
          run.deciding = false;
          run.approval?.(!run.controller.signal.aborted && attempt.approval?.expiresAt > now()
            && covering(attempt.approval.permissionNeed)?.id === permission.id);
        };
        const fail = error => { attempt.authorization = null; run.deciding = false; run.approval?.(false); throw error; };
        try {
          const saved = persist([thread]);
          resumed.push(transactional ? saved.then(settle, fail) : (settle(), undefined));
        } catch (error) { fail(error); }
      }
      return transactional ? Promise.all(resumed).then(() => resumed.length) : resumed.length;
    },
    revokeGrant(threadId, grantId) {
      assert(!closed, 'Workspace is closed');
      const thread = find(threadId), grant = thread.grants.find(item => item.id === grantId);
      assert(grant, 'Conversation grant not found');
      if (grant.revokedAt !== null) return;
      grant.revokedAt = now();
      const attempt = thread.attempts.at(-1), run = runs.get(threadId);
      if (attempt?.authorization?.grantId === grantId) run?.controller.abort(new Error('Conversation grant revoked'));
      return persist([thread]);
    },
    cancel(threadId) { const run = runs.get(threadId); run?.controller.abort(new Error('Response stopped')); return run?.completion || Promise.resolve(); },
    async close() {
      closed = true; clearTimeout(streamTimer); streamTimer = null;
      const pending = [...runs.values()];
      for (const run of pending) run.controller.abort(new Error('Workspace closed'));
      await Promise.allSettled(pending.map(run => run.completion));
      const saved = await Promise.allSettled([...pendingSaves]); listeners.clear(); viewers.clear();
      if (transactional && (saved.some(row => row.status === 'rejected') || storageError)) throw new Error(`History storage failed: ${storageError}`);
    }
  });
}
