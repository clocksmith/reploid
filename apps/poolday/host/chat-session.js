import { createPrivateComputers } from './private-computers.js';
import { createFleetAccount } from './fleet-account.js';
import { createCircleInviteOwner } from './circle-invites.js';
import { createBrowserOwnerPairing } from './owner-pairing.js';
import { createBrowserGuestJoin } from './guest-join.js';
import { projectComputerUsage } from '../../../shared/host/contribution-history.js';
import { availablePartitionRoute, renewedPartitionRoute } from '../../../shared/host/partition-release.js';
/**
 * @fileoverview Host chat session connecting createChatWorkspace to Doppler WebGPU
 * and Poolday peer execution. Manages multithreaded conversations, persistent scopes,
 * fair device scheduling, and truthful execution placement.
 */
import { createChatWorkspace, createRemotePermission, createSearchPermission, remotePermissionCovers, remotePermissionNeed,
  searchPermissionWording, validPermissionWording, validateRemotePermission, executionRequirementsFor, EXECUTION_ERROR_CODES } from '../../../packages/reploid/src/chat/index.js';
import { storageEventAffectsKey } from '../../../shared/instance.js';
import { reviewModelDownloadSize } from './model-download-size.js';
import { createModelAcquisition } from '../../../shared/host/model-acquisition.js';
import { graphicsAccepts, refusalNotice } from '../../../shared/host/local-graphics.js';
import { announceModelCacheChange } from '../../../shared/host/work-model-cache.js';
import { createTabInference } from '../../../shared/host/tab-inference.js';
import { captureFailedRun } from '../pool/failure-capture.js';
import { WEB_SETTINGS } from '../config/web-settings.js';
import { automaticDownloadAvailable, automaticDownloadModel, automaticDownloadsChanged, automaticDownloadsEnabled,
  reserveAutomaticDownload, setAutomaticDownloadsEnabled } from './decisions/automatic-model.js';
import { createRemoteAccessPreference } from './chat-remote-permission.js';
import { compatibleAdapters, ownPeers, projectChatCatalog, projectChatPlacements, selectAvailableChatModel, servesPublicAnswers } from './chat-view.js';
import { createChatDrafts } from './chat-drafts.js';
import { createChatContext } from './chat-context.js';
import { calibrationOf, catalogContextLimit, projectContextBudget } from './decisions/context-budget.js';
import { createAdapterEvidence } from '../../../shared/host/adapter-evidence.js';
import { executionRouteFor } from './execution-route.js';
import { modelDownloadKey, modelKey, localBindingLimitMessage } from './decisions/model-state.js';
import { conversationPin } from './decisions/attempt-computer.js';
import { createSendIntentStore } from './send-intents.js';
import { renderToolTurn, toolTransportFor } from './tool-transport.js';
// The shared tool declaration this host registers for search.
import { WEB_SEARCH_TOOL, webSearchQuery } from '../../../packages/reploid/src/retrieval/index.js';
import { ROUTE_ENVELOPE_POLICY } from '../../../packages/reploid/src/mesh/index.js';

/** The thread's requirements with the route its model and execution location stand for. */
const withRoute = (requirements, request) => requirements.route === 'local' ? requirements
  : { ...requirements, route: executionRouteFor({ privacy: request.privacy, model: request.model, executionLocation: request.permissions?.executionLocation }) };
import { attachmentInput, comparisonInput, comparisonSources, comparisonExport, COMPARISON_CHECK } from './document-comparison.js';
import { readonlyView } from './readonly-view.js';
import profile from '../../../shared/config/work-profile.json' with { type: 'json' };
import requesterWeights from '../config/requester-weights.json' with { type: 'json' };
import { LOCAL_DOPPLER_MODELS, findCatalogModel, sameCatalogModel } from '../../../shared/config/doppler-local-models.js';
import { engine } from '../../../shared/engine/browser.js';
import { openCanonicalChatHistory } from './chat-history.js';
export { openChatHistory } from './chat-history.js';

const copy = value => structuredClone(value);
/**
 * The file-sharing state for a screen: who offers files and whether each is ready, without the thousands of file hashes
 * in each offer. No screen reads those, and every refresh would copy them twice.
 */
const withoutFileLists = state => (state?.offers ? { ...state,
  offers: state.offers.map(offer => (offer.scope?.files ? { ...offer, scope: { ...offer.scope, files: [] } } : offer)) } : state);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const otherPeers = network => { const isOwn = ownPeers(network); return (network?.consumer?.peers || []).filter(peer => !isOwn(peer)); };

const STORAGE_KEY = 'reploid.chat-workspace:v1';
/** The stable local owner of this browser profile's conversations. Ordinary and
 * requester-owned transactional history share it, so saved history migrates
 * unchanged; each attempt separately binds the authenticated requester peer. */
export const LOCAL_HISTORY_IDENTITY = Object.freeze({ meshId: 'reploid-local-mesh', participantId: 'local-user' });
// Only published output enters a transactional history.
const publishable = (publication, model) => publication === 'canonical' ? !!(model.partition && model.canonical)
  : model.partition?.schema === 'reploid.partition-selection/v2';
// Remote contributor permissions, including revoked ones (the latest MAX_PERMISSIONS records).
const PERMISSION_KEY = 'reploid.remote-permissions:v1', MAX_PERMISSIONS = 16;
function loadPermissions(storage) {
  try {
    const rows = JSON.parse(storage?.getItem?.(PERMISSION_KEY) ?? '[]');
    return Array.isArray(rows) ? rows.flatMap(row => { try { return [validateRemotePermission(row)]; } catch { return []; } }).slice(-MAX_PERMISSIONS) : [];
  } catch { return []; } // Unreadable storage holds no permission: nothing is sent until granted again.
}

// Requesters and contributors use one artifact catalog.
export const CANONICAL_CHAT_MODELS = LOCAL_DOPPLER_MODELS;
/** The retrieval route for search-backed answers under the per-answer search permission (product-session.js). */
export const SEARCH_ROUTE = 'search';
/** The device-side route (device-search.js): the person's own search tool and on-device page fetches, under the same
 * per-answer permission. Not offered until its search service has approved wording. */
export const DEVICE_SEARCH_ROUTE = 'device-search';
/** The search extension in this browser (browser-search.js): it runs the query and reads the pages, under the same
 * per-answer permission, which names the extension's search service. */
export const BROWSER_SEARCH_ROUTE = 'browser-search';
export const CONTRIBUTOR_SEARCH_ROUTE = 'contributor-search';

// A deployment can require that requesters load no model weights: answers then run only on other computers.
const ZERO_WEIGHT_NOTICE = 'This deployment answers on network computers only, so no model is stored or run on this computer.';
const networkOnlyGraphics = Object.freeze({ status: 'unavailable', message: ZERO_WEIGHT_NOTICE });

async function closeRetryableOwners(owners, settled) {
  const failures = [];
  for (const owner of owners) {
    if (!owner || settled.has(owner)) continue;
    try { await owner.close(); settled.add(owner); } catch (error) { failures.push(error); }
  }
  return failures;
}

export function createChatSession({
  automaticSearchAllowed = () => true,
  zeroRequesterWeights = requesterWeights.zeroRequesterWeights === true,
  storage = globalThis.localStorage,
  eventTarget = globalThis.window,
  service = engine.wholeModel(),
  peers = null,
  swarm = null,
  partitions = null,
  scheduler = null,
  resolveLocalSource,
  canonicalHistory = null,
  bindPublicationAuthorization = null,
  // History owner. Ordered disclosure binds requesterIdentity, the host's authenticated swarm peer;
  // omitted, the workspace uses participantId, so this placeholder can never verify one.
  participantId = LOCAL_HISTORY_IDENTITY.participantId,
  requesterIdentity,
  meshId = LOCAL_HISTORY_IDENTITY.meshId,
  // How this session saves history: transactional (canonical or ordered publication),
  // ordinary, or refused because another tab owns it. Reported in state as-is.
  history = null,
  models = CANONICAL_CHAT_MODELS,
  // Search provider, optional passage extractor and support checker (vendor/reploid/retrieval). None is
  // composed by default, so retrieval-backed requests are refused until a qualified provider is supplied.
  retrieval = null,
  // Spending for partition attempts (earning/attempts.js); none unless the host configures an earning client.
  earning = null,
  privateComputers = null,
  // The hosted self-serve credit account (fleet-account.js); its view loads it when Computers opens.
  fleetAccount = null,
  // The person's answer preference (route-preference.js). It orders eligible computers and nothing else.
  routePreference = null,
  getCircleOwnerRequest = null,
  // Reads declared adapter evaluation files; only verified passing receipts label an adapter evaluated.
  fetchEvidence = globalThis.fetch?.bind(globalThis),
  // Another host of the client API (a Node server's createInferenceClient). Conversations then use only what that API
  // returns; the tab's own execution evidence is absent.
  inference: externalInference = null,
  now = Date.now,
  id = () => crypto.randomUUID()
} = {}) {
  let ownerRequest, inviteControls;
  const store = canonicalHistory || {
    load() {
      try {
        const raw = storage?.getItem ? storage.getItem(STORAGE_KEY) : null;
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    save(data) {
      if (storage?.setItem) {
        storage.setItem(STORAGE_KEY, JSON.stringify(data));
      }
    }
  };

  const historyState = Object.freeze(copy(history ?? (canonicalHistory
    ? { mode: 'transactional', publication: 'canonical', reason: null } : { mode: 'ordinary', publication: null, reason: null })));
  // Catalog identity is resolved once; discovery snapshots cannot mutate it.
  models = copy(models);
  const comparisons = new Map();
  const listeners = new Set();
  const settledCloseOwners = new Set();
  let closed = false, closing = null;
  const assertOpen = () => assert(!closed, 'Chat session is closed');

  let peerModels = [];
  let cachedModels = [], failedLocalModel = null, cacheInventoryReady = false, triedAutomaticDownload = false;
  let unsavedDownloadOptOut = false;
  const downloadSizes = new Map();
  let fitSizes;
  const hasStoredFiles = model => !zeroRequesterWeights && !model.partition && !model.adapters?.length
    && cachedModels.some(item => sameCatalogModel(item, model));
  const isCached = model => failedLocalModel !== model.id && hasStoredFiles(model);
  let discovering = false, peerDiscoveryTimedOut = false;
  // The last failed file-sharing change, shown as network.files.error until the next change starts. The swarm's own
  // file error wins; this covers what fails before the swarm records anything (a refused approval, no network).
  let fileSharingFailure = '';
  const changeFileSharing = async work => {
    fileSharingFailure = '';
    try { return await work(); } catch (error) { fileSharingFailure = error?.message || String(error); throw error; } finally { notifyAll(); }
  };
  let observationTimer, observationState;
  const startObservation = stage => {
    clearTimeout(observationTimer); observationState = stage;
    peerDiscoveryTimedOut = stage === 'interrupted' || stage === 'paused';
    if (!peerDiscoveryTimedOut && !closed) {
      observationTimer = setTimeout(() => { peerDiscoveryTimedOut = true; notifyAll(); }, 8000);
      observationTimer.unref?.();
    }
  };
  startObservation('pending');
  // Another host of the client API says what it serves (listModels); its answer, or its failure, is this session's
  // discovery. Read on open and on each refreshNetwork().
  let served = { state: 'connecting', rows: [] }, servedReads = 0;
  const loadServed = async () => {
    // Only the latest read is kept: an earlier one that ends later never overwrites it.
    const read = ++servedReads;
    let next;
    try { next = { state: 'connected', rows: (await externalInference.listModels()).models }; }
    catch { next = { state: 'failed', rows: [] }; }
    if (closed || read !== servedReads) return;
    served = next;
    notifyAll();
  };
  // A whole model the server serves is shown as the catalog knows it; one the catalog lacks keeps the server's id as
  // its name. A staged model, a model served only as a split, or one with adapters the catalog cannot name is left out.
  const servedCatalog = () => served.rows.flatMap(row => {
    const known = models.find(model => model.id === row.id && model.identity === row.identity);
    // The adapters a tab would offer for this model (projectChatCatalog), so a served adapter has the same selection.
    const named = known ? [...compatibleAdapters(known), ...(known.adapters ?? [])] : [];
    const adapters = (row.adapterIdentities ?? []).map(identity => named.find(adapter => adapter.identity === identity));
    const whole = (row.routes ?? []).filter(route => route.route === 'remote' || route.route === 'local');
    if (known?.partition || !whole.length || adapters.length > 1 || adapters.some(adapter => !adapter)) return [];
    return [{ ...(known ?? { id: row.id, identity: row.identity, name: row.id, provider: 'doppler' }), adapters,
      ...(adapters.length ? { name: adapters[0].name, selectionId: row.id + '/' + adapters[0].id } : {}),
      // The server's own computers are not seen here: `served` marks a model the server answers for (chat-view.js reachableNow).
      availability: whole.some(route => route.availability === 'ready') ? 'ready' : 'busy', providerIds: [], reachableProviderIds: [], served: true }];
  });
  // Discovery has seen enough once a public computer advertises a whole model it serves over an open channel: from
  // then on "Finding computers…" would only hide a computer that can answer. A private pool's model or a split route
  // is not that evidence: the automatic first-visit path does not send to either, so settling on one would end the
  // search with nobody to answer. The 8 s window stays the bound when no advertisement comes; if the only one goes
  // away inside the window, absence is not yet known and it searches again.
  const servedEvidence = catalog => catalog.some(servesPublicAnswers);
  const discoveryPhase = (network, catalog = []) => {
    const transport = network.introductionState ?? network.consumer?.connectionState;
    // Bind the observation window to continuous introductions. A surviving data
    // channel can still serve requests when the introduction service is down.
    const failed = (network.connectionFailure && !network.connectionFailure.peerId)
      || ['retrying', 'stopped', 'failed', 'interrupted'].includes(transport);
    const stage = network.paused ? 'paused' : transport === 'connected' ? 'connected' : failed ? 'interrupted' : 'pending';
    if (stage !== observationState) startObservation(stage);
    if (stage === 'interrupted' || stage === 'paused') return stage;
    if (!peerDiscoveryTimedOut && !(stage === 'connected' && servedEvidence(catalog))) return 'searching';
    return stage === 'connected' ? 'observed' : 'interrupted';
  };
  // A finished GPU check can decide the automatic download, so it runs the same pass as any other change.
  const acquisition = createModelAcquisition({ onChange: () => notifyAll() });
  const recordAcquired = async (model, cached) => {
    if (closed) return;
    failedLocalModel = null;
    cachedModels = [...cachedModels.filter(item => item.id !== cached.id), cached];
    notifyAll();
    // The cache watcher can begin sharing as soon as it sees a new download. Keep the piece index first.
    await swarm?.retainModelMetadata?.(model).catch(() => {});
    announceModelCacheChange();
  };
  const acquireApprovedModel = model => {
    assert(!zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
    assert(downloadSizes.has(modelDownloadKey(model)), 'Check the model download size first');
    return acquisition.start(model, true, downloadSizes.get(modelDownloadKey(model))).then(cached => recordAcquired(model, cached));
  };
  let remotePermissions = loadPermissions(storage);
  // The room this session's swarm joins; without a swarm, the history mesh.
  const currentNetwork = () => swarm?.getNetworkId?.() || meshId;
  const remoteAccess = createRemoteAccessPreference({ storage, currentNetwork, getPermissions: () => remotePermissions });
  const savePermissions = next => {
    storage?.setItem?.(PERMISSION_KEY, JSON.stringify(next));
    remotePermissions = next;
  };

  const fleet = privateComputers || createPrivateComputers({ onChange: () => notifyAll() });
  const selfServeAccount = fleetAccount || createFleetAccount({ privateComputers: fleet, onChange: () => notifyAll(), storage,
    earning: swarm?.allowEarning ? { allow: enabled => swarm.allowEarning(enabled) } : null });
  const ownerPairing = createBrowserOwnerPairing({
    storage,
    getChannel: () => swarm?.getOwnerPairingChannel?.() || null,
    connect: swarm?.connect ? (options = {}) => swarm.connect({ automatic: false, ...options }) : null,
    onChange: () => notifyAll(),
    now
  });
  const guestJoin = createBrowserGuestJoin({
    storage,
    getChannel: () => swarm?.getOwnerPairingChannel?.() || null,
    connect: swarm?.connect ? (options = {}) => swarm.connect({ automatic: false, ...options }) : null,
    onChange: () => notifyAll(),
    now
  });
  const rememberedHost = () => {
    if (ownerPairing.state().paired) return ownerPairing;
    const guest = guestJoin.state();
    return guest.joined && !guest.ended ? guestJoin : null;
  };
  // A saved link picks the room, but does not turn the network back on after an explicit pause.
  queueMicrotask(() => {
    if (!closed && !swarm?.getState?.()?.paused) rememberedHost()?.reconnect().catch(() => {});
  });
  // Conversations use the tab's client API, like any other app: prepare a pinned route, then run it. `execution` is the
  // same host's local model state: loading, unloading and measuring on this computer.
  const { inference: tabInference, execution } = createTabInference({ captureFailure: captureFailedRun, localExecution: !zeroRequesterWeights, service, swarm, partitions, scheduler, models, earning, fleet, resolveLocalSource, isCached,
    getModels: () => [...models, ...peerModels, ...(partitions?.getModels() || [])], profile, onChange: () => {
      const local = execution.getLocalState();
      if (local?.phase === 'failed') failedLocalModel = local.modelId;
      else if (local?.ready) failedLocalModel = null;
      notifyAll();
    } });

  const inference = externalInference ?? tabInference;

  /**
   * The computer each running send of a conversation must reach, fixed when it was sent (a new message, a held send
   * released, a Retry or a comparison): the conversation's pin (attempt-computer.js conversationPin). A remote pin is
   * the only allowed recipient (the mesh refuses any other computer and sends nothing); a local pin requires this
   * computer. A send the person explicitly asked to go to another computer carries none.
   */
  const sendPins = new Map();
  const pinOf = threadId => {
    const thread = workspace.view().threads.find(item => item.id === threadId);
    const pin = thread ? conversationPin(thread) : null;
    return pin?.kind === 'remote' || pin?.kind === 'local' ? pin : null;
  };
  /** Options of a new attempt: the current offer of its split when a stage restarted or moved since it was saved. */
  const renewedSplit = model => {
    const partitionRoute = model?.partition ? renewedPartitionRoute(model, getCatalogModels(), undefined,
      { privateRoom: swarm?.getState?.()?.discoveryScope === 'private' }) : null;
    return partitionRoute ? { partitionRoute } : {};
  };
  const threadModel = threadId => workspace.view().threads.find(item => item.id === threadId)?.model;
  /** Runs `start` (a workspace send or retry) with `pin` held for the conversation until the answer settles. */
  const pinnedRun = (threadId, pin, start) => {
    // A conversation answers one send at a time; the workspace refuses this one and the running send keeps its pin.
    if (workspace.view().runningIds.includes(threadId)) return start();
    // Set before `start`: the execution port can be reached before it returns.
    const entry = { pin };
    sendPins.set(threadId, entry);
    let completion;
    try { completion = start(); } catch (cause) { if (sendPins.get(threadId) === entry) sendPins.delete(threadId); throw cause; }
    Promise.resolve(completion).finally(() => { if (sendPins.get(threadId) === entry) sendPins.delete(threadId); }).catch(() => {});
    return completion;
  };
  async function runConversationRequest(request, controls) {
    const pin = sendPins.get(request.threadId)?.pin;
    if (pin?.kind === 'remote' && !controls.expectedRecipient) controls = { ...controls, expectedRecipient: pin.recipient };
    if (pin?.kind === 'local' && !controls.expectedPlacement) controls = { ...controls, expectedPlacement: 'local-webgpu' };
    if (controls.expectedPlacement) {
      const local = request.privacy?.placement === 'local-only'
        || execution.remoteDisclosure(request.model, request.permissions?.sharingScope, request.permissions?.executionLocation) === null;
      assert((controls.expectedPlacement === 'local-webgpu') === local,
        'Execution placement changed. Retry starts a new authorized attempt.');
    }
    const context = { request, controls, raw: null, failure: null };
    const plan = await inference.prepare({
      model: { id: request.model.id, identity: request.model.identity, adapterIdentities: (request.model.adapters || []).map(adapter => adapter.identity) },
      ...(request.maxOutputTokens !== undefined ? { generation: { maxOutputTokens: request.maxOutputTokens } } : {}),
      // The route is explicit on every request: local, split (a staged model), remote (network chosen) or auto.
      execution: withRoute(executionRequirementsFor(request.privacy), request)
    }, { signal: controls.signal, context });
    // Recipients the person approved in this run. Another host's receipt may name no other computer.
    const approved = new Set();
    const approve = !externalInference ? preview => controls.requestApproval(preview) : async preview => {
      const own = ownPreview(preview, request);
      // A conversation pinned to one computer reaches no other; refused here, the server sends that computer nothing.
      assert(!controls.expectedRecipient || own.recipientIdentity === controls.expectedRecipient,
        'Execution recipients changed. Retry starts a new authorized attempt.');
      const decision = await controls.requestApproval(own);
      if (decision === true) for (const hop of own.privacyBinding?.route?.hops ?? []) approved.add(hop.recipient);
      return decision;
    };
    const run = await inference.run({ planId: plan.id, requestId: request.attemptId, input: { messages: request.messages } },
      { signal: controls.signal, approve, context });
    // The tab's host hands output to controls itself; another host's output arrives only as the run's events.
    // Both are settled before either failure is raised, so neither is left unhandled.
    const [settled, streamed] = await Promise.allSettled([run.result, externalInference ? forwardOutput(run, request, controls) : null]);
    if (settled.status === 'rejected') throw settled.reason;
    if (streamed.status === 'rejected') throw streamed.reason;
    const result = settled.value;
    if (result.status === 'completed') {
      return { raw: externalInference ? answerOf(result, plan, request, { approved, expectedRecipient: controls.expectedRecipient }) : context.raw, result };
    }
    // Keep the executor's own error (with its credit outcome) unless the inference layer refused first.
    if (context.failure && !Object.hasOwn(EXECUTION_ERROR_CODES, result.error.code)) throw context.failure;
    throw Object.assign(new Error(result.error.message), { code: result.error.code,
      ...(result.settlement ? { serviceCredit: result.settlement } : {}) });
  }

  /**
   * Another host's disclosure preview, addressed to this conversation's attempt. Fields the server set are kept; what it
   * leaves out takes a tab's own default (work-swarm.js), and its approval window is never longer than a tab's
   * (peers.maxPreviewMs). Every binding in it is then checked as is.
   */
  function ownPreview(preview, request) {
    const hops = preview?.privacyBinding?.route?.hops;
    // A whole answer from one other computer reading plain text is what a tab calls a public generate; nothing else is.
    const wholeRemote = preview?.operation === undefined && preview?.disclosure === undefined && !preview?.privateDelegation
      && preview?.privacyBinding?.route?.backend === 'doppler-plaintext/v1' && Array.isArray(hops) && hops.length === 1
      && hops[0].placement === 'remote' && hops[0].disclosure === 'plaintext'
      && typeof preview.recipientIdentity === 'string' && preview.recipientIdentity && hops[0].recipient === preview.recipientIdentity;
    const window = now() + profile.peers.maxPreviewMs;
    return { ...preview, ...(wholeRemote ? { operation: 'generate', disclosure: 'public' } : {}), id: preview?.id ?? id(),
      threadId: request.threadId, attemptId: request.attemptId,
      expiresAt: preview?.expiresAt === undefined ? window : Number.isFinite(preview.expiresAt) ? Math.min(preview.expiresAt, window) : NaN,
      ...(preview?.peerId || !preview?.providerId ? {} : { peerId: preview.providerId }) };
  }

  /** Each output.delta of another host's run, given to the conversation in order. A refused delta cancels the run. */
  async function forwardOutput(run, request, controls) {
    try {
      for await (const event of run.events) {
        if (event.type !== 'output.delta') continue;
        controls.onDelta?.({ threadId: request.threadId, attemptId: request.attemptId, sequence: event.sequence, text: event.text });
      }
    } catch (error) { run.cancel?.(); throw error; }
  }

  /**
   * The answer from another host's result alone. Its model is the one the receipt says was asked, and the computer is
   * named only when the receipt names exactly one; otherwise no executor is reported (supply-provenance.js: not counted
   * as the mesh, and a conversation pinned to a computer refuses it).
   */
  function answerOf(result, plan, request, { approved, expectedRecipient }) {
    const receipt = result.executionReceipt;
    assert(receipt?.status === 'completed' && receipt.planId === plan.id && receipt.requestId === request.attemptId
      && typeof result.output?.text === 'string', 'The server\'s receipt does not match this request');
    const model = receipt.requested?.model, route = receipt.route;
    // Only the server itself may answer unasked; every other computer the receipt names was approved in this run.
    const others = route?.shape === 'local' ? [] : route?.participants;
    assert(Array.isArray(others) && (route.shape === 'local' ? route.participants?.length === 0 : others.length > 0)
      && others.every(participant => approved.has(participant))
      && (route.shape !== 'local' || !expectedRecipient) && (!expectedRecipient || others.every(participant => participant === expectedRecipient)),
    'The server answered from a computer this conversation did not approve');
    const executor = route?.shape === 'remote' && route.participants?.length === 1
      ? { provider: 'peer', placement: 'peer-whole-request', peerId: route.participants[0] } : {};
    return { threadId: request.threadId, attemptId: request.attemptId, modelId: model?.id, modelIdentity: model?.identity,
      adapterIdentities: model?.adapterIdentities ?? [], content: result.output.text, ...(result.usage ? { usage: result.usage } : {}),
      execution: { ...executor, ...(result.output.stopReason ? { stopReason: result.output.stopReason } : {}),
        ...(result.settlement ? { serviceCredit: result.settlement } : {}) } };
  }

  const workspace = createChatWorkspace({
    meshId,
    participantId,
    requesterIdentity,
    // Every remote disclosure needs a stored permission that covers it; see remote-permission.js.
    remotePermissions: () => remoteAccess.enabled() ? remotePermissions : null,
    prepareRemotePermission(need) {
      if (!remoteAccess.enabled()) return;
      if (!remotePermissions.some(permission => remotePermissionCovers(permission, need))) {
        const unbound = { ...need, policyId: undefined, routeId: undefined };
        // A failed attempt can already have disclosed its input. Keep that route
        // established so the startup preference cannot authorize a replacement.
        const usedPermissionIds = new Set(
          (workspace?.getState?.().threads || []).flatMap(thread =>
            (thread.attempts || [])
              .filter(attempt => attempt.authorization?.permissionId)
              .map(attempt => attempt.authorization.permissionId)
          )
        );
        const isEstablishedBoundMachine = permission => permission.routeId !== undefined
          && (usedPermissionIds.has(permission.id) || permission.wording?.id !== remoteAccess.wording.id)
          && remotePermissionCovers({ ...permission, policyId: undefined, routeId: undefined }, unbound);
        if (!remotePermissions.some(isEstablishedBoundMachine)) {
          const retained = remotePermissions.filter(
            permission => !(remotePermissionCovers({ ...permission, policyId: undefined, routeId: undefined }, unbound)
              && !usedPermissionIds.has(permission.id)
              && permission.wording?.id === remoteAccess.wording.id)
          );
          savePermissions([...retained, createRemotePermission({ id: crypto.randomUUID(), need, catalog: [],
            wording: remoteAccess.wording, grantedAt: now() })].slice(-MAX_PERMISSIONS));
        }
      }
    },
    // Permissions are bound to the network (room) they were granted on.
    networkId: currentNetwork,
    retrieval,
    // Search is the web_search tool. On a route that carries a tool turn the model is asked first and calls it;
    // this host decides each call, runs it on the search route chosen at Send, and Stop ends it (tool-transport.js).
    toolCalling: toolTransportFor,
    authorizeTool: call => authorizeSearchCall(call),
    // Each save of a conversation stores the computer it is pinned to, decided from its attempts' evidence.
    computerPin: conversationPin,
    store,
    execute: async (request, controls) => {
      // A tool turn travels as ordinary text messages; the route, its approval and its receipt are the same as any answer's.
      const turn = renderToolTurn(request);
      const { raw, result } = await runConversationRequest(turn ? turn.request : request, controls);
      // Retain the execution port's evidence with the saved attempt. Archiving it
      // neither verifies it again nor establishes a credit settlement.
      const value = { ...raw, execution: { ...raw.execution, receipt: result.executionReceipt,
        ...(raw.usage ? { usage: raw.usage } : {}),
        ...(raw.executionReceipt ? { executionReceipt: structuredClone(raw.executionReceipt) } : {}),
        // The answer's operation roles stay with its execution record, from the port's execution or its raw response.
        ...((raw.execution?.operationRoles ?? raw.operationRoles) ? { operationRoles: structuredClone(raw.execution?.operationRoles ?? raw.operationRoles) } : {}) } };
      return turn ? { ...value, ...turn.read(raw.content) } : value;
    },
    now,
    id
  });
  bindPublicationAuthorization?.(workspace.authorizePublication);
  function allowConfiguredRemote(threadId, askBeforeRemote = false) {
    const thread = workspace.view().threads.find(item => item.id === threadId);
    if (!thread) return;
    const { model, permissions } = thread;
    const disclosure = execution.remoteDisclosure(model, permissions?.sharingScope, permissions?.executionLocation);
    if (!disclosure || askBeforeRemote && !remoteAccess.enabled()) return;
    assert(remoteAccess.enabled(), 'Network answers are off. Turn them on in Settings or choose this computer.');
    const known = findCatalogModel(model, getCatalogModels());
    assert(known, 'Choose a catalog model before allowing remote contributors');
    const need = remotePermissionNeed({ networkId: currentNetwork(), sharingScope: permissions.sharingScope, disclosure, model });
    if (remotePermissions.some(permission => remotePermissionCovers({ ...permission, policyId: undefined, routeId: undefined }, need))) return;
    const permission = createRemotePermission({ id: crypto.randomUUID(), need, catalog: [],
      wording: remoteAccess.wording, grantedAt: now() });
    savePermissions([...remotePermissions, permission].slice(-MAX_PERMISSIONS));
  }
  // The held Send and the selection it was pressed under (send-intents.js): host state beside thread selection; the
  // conversation controller renders it and asks it right before dispatch.
  const sendIntents = createSendIntentStore({ now, id });
  let historyHeld = true;
  const allowances = workspace.getState().limits;
  const drafts = createChatDrafts({ storage: canonicalHistory ? { getItem: () => canonicalHistory.drafts } : storage,
    persist: canonicalHistory ? raw => canonicalHistory.saveDrafts(raw) : null, key: `${STORAGE_KEY}:drafts`, maxThreads: allowances.maxThreads,
    // Only the owning tab journals drafts; a refused tab never writes the owner's records.
    // A tab that let go of history stops journaling too: its drafts may be older than the tab that has history now.
    journal: canonicalHistory && historyState.mode === 'transactional' && storage ? {
      getItem: key => storage.getItem(key),
      setItem: (key, value) => { if (historyHeld) storage.setItem(key, value); },
      removeItem: key => { if (historyHeld) storage.removeItem(key); }
    } : null,
    maxCharacters: allowances.maxMessageCharacters, maxFiles: profile.files.maxInputs,
    maxFileBytes: profile.files.maxFileBytes, maxInputBytes: profile.files.maxInputBytes });

  // A search-answer route, offered only when its search service has approved permission wording and any one-time
  // configuration consent its host declares (`available`) is in force.
  const isSearchRoute = name => retrieval?.routes?.[name]?.permission === 'search-answer';
  const searchRoute = (name = SEARCH_ROUTE) => {
    const route = isSearchRoute(name) ? retrieval.routes[name] : null;
    return route && searchPermissionWording(route.provider?.searchProvider) && (route.available?.() ?? true) ? route : null;
  };
  /** This host's decision on one web_search call, made when the call arrives, not when the message was sent: the
   * search route must still be offered, and a search-answer call must still be covered by this answer's permission
   * on the current network and for the route's current service, server and contributor. */
  function authorizeSearchCall({ name, route: routeName, searchPermission, mode }) {
    if (closed || name !== WEB_SEARCH_TOOL) return false;
    if (mode && !automaticSearchAllowed(routeName)) return false;
    if (!isSearchRoute(routeName)) return ((retrieval?.routes ? retrieval.routes[routeName] : retrieval)?.available?.() ?? true) === true;
    const route = searchRoute(routeName);
    return !!route && !!searchPermission && searchPermission.networkId === currentNetwork()
      && searchPermission.searchProvider === route.provider.searchProvider
      && (searchPermission.searchServer ?? null) === (route.provider.searchServer ?? null)
      && (searchPermission.searchPeer ?? null) === (route.provider.searchPeer ?? null);
  }
  /** Contributors that may receive this answer: none when it runs here, else the verified route's stages or the
   * catalog's ready providers for this model. Execution must stay within them or the passages are not sent. */
  const listedContributors = async (model, sharingScope, executionLocation, signal) => {
    if (!execution.remoteDisclosure(model, sharingScope, executionLocation)) return [];
    const key = item => modelKey(item);
    const known = getCatalogModels().find(item => key(item) === key(model) && item.identity === model.identity) || model;
    if (known.partition?.route) return [...new Set(known.partition.route.stages.map(stage => stage.participantId))];
    if (known.partition?.participantA) return [known.partition.participantA, known.partition.participantB].filter(Boolean);
    // Whole-model providerIds address connections, not signing identities.
    // Resolve fresh channel-bound proofs before binding this search to recipients.
    const providers = [...new Set(known.providerIds || [])];
    const verified = await Promise.allSettled(providers.map(peerId => swarm?.verifyPeerIdentity?.(peerId, signal)));
    signal?.throwIfAborted();
    return [...new Set(verified.flatMap(result => result.status === 'fulfilled' && typeof result.value === 'string'
      && result.value ? [result.value] : []))];
  };
  const searchGrant = (threadId, query, search, name = SEARCH_ROUTE) => {
    const route = searchRoute(name);
    assert(route, 'Search is not available');
    assert(search && Array.isArray(search.recipients), 'Allow search for this answer first');
    assert(search.networkId === currentNetwork(), 'The network changed after search was allowed.');
    const searchServer = route.provider.searchServer ?? null;
    const searchPeer = route.provider.searchPeer ?? null;
    assert(search.searchProvider === route.provider.searchProvider, 'The search service changed after search was allowed.');
    assert((search.searchPeer ?? null) === searchPeer, 'The search contributor changed after search was allowed. Nothing was sent. Retry starts a new search.');
    assert((search.searchServer ?? null) === searchServer, 'The search server changed after search was allowed. Nothing was sent. Retry starts a new search.');
    return createSearchPermission({ id: id(), networkId: currentNetwork(), threadId, searchProvider: route.provider.searchProvider,
      searchServer, searchPeer, query: String(query).trim(), recipients: search.recipients, wording: search.wording, ...(search.source ? { source: search.source } : {}), grantedAt: now() });
  };

  const getCatalogModels = (network = swarm?.getState?.()) => copy((externalInference ? servedCatalog() : projectChatCatalog({
    models: [...models, ...peerModels], peers: otherPeers(network), connections: network?.connections ?? network?.consumer?.connections,
    releasedPartitionModels: (partitions?.getModels() || []).filter(model => availablePartitionRoute(model, undefined,
      { privateRoom: network?.discoveryScope === 'private' }))
  })).map(model => {
    model = { ...model, networkAvailability: model.availability };
    const local = execution.getLocalState();
    if (canonicalHistory && !publishable(historyState.publication, model) && !(canonicalHistory.supportsWholeModel && !model.partition)) return { ...model, availability: 'unavailable', networkAvailability: 'unavailable', localReady: false, localCached: false, reachableProviderIds: [] };
    if (model.partition) return { ...model, localReady: false, localCached: false };
    // This computer has too little memory or cannot bind one of the model's tables: refused before a download, or
    // found by a failed start.
    if (graphicsAccepts(model, acquisition.graphics.snapshot()) === false) {
      return { ...model, localLoadError: refusalNotice(model, acquisition.graphics.snapshot()), ...(hasStoredFiles(model) ? { localStored: true } : {}) };
    }
    const localLoadError = local?.phase === 'failed' && local.modelIdentity === model.identity
      && localBindingLimitMessage(local.error, model.name);
    if (localLoadError && hasStoredFiles(model)) return { ...model, localLoadError, localStored: true };
    return !zeroRequesterWeights && local?.ready && local.modelIdentity === model.identity && !(model.adapters?.length)
      ? { ...model, availability: 'ready', localReady: true }
      : isCached(model) ? { ...model, availability: 'cached', localCached: true } : model;
  }).concat(fleet.models()));

  const resolvingModels = new Set();
  const considerAutomaticDownload = state => {
    if (!cacheInventoryReady || !swarm || canonicalHistory && !canonicalHistory.supportsWholeModel) return;
    const active = state.acquisition.phase === 'downloading' && state.acquisition.automatic;
    if (!active && (triedAutomaticDownload || state.acquisition.phase !== 'idle' || !automaticDownloadAvailable(storage))) return;
    const model = automaticDownloadModel(state, models, storage);
    if (active) {
      if (model?.id !== state.acquisition.modelId) acquisition.cancel(true);
      return;
    }
    if (!model) return;
    if (graphicsAccepts(model, state.localGraphics) === null) {
      // The limit decides between this model and the next preference. The check publishes when it ends.
      if (!state.localGraphics) queueMicrotask(() => { if (!closed) void acquisition.graphics.check(); });
      return;
    }
    triedAutomaticDownload = true;
    const stillEligible = () => automaticDownloadModel(getSessionState(), models, storage)?.identity === model.identity;
    // Finish publishing this snapshot before the downloader publishes its first progress update.
    queueMicrotask(() => {
      if (closed || !stillEligible() || !automaticDownloadAvailable(storage)) return;
      acquisition.startAutomatic(model, {
        getSize: async signal => (await getModelDownload(modelKey(model), { signal })).sizeBytes,
        reserve(size) {
          assert(stillEligible(), 'Automatic download is no longer needed.');
          reserveAutomaticDownload(storage, model, size);
        }
      }).then(cached => recordAcquired(model, cached)).catch(() => {}); // The acquisition owner publishes failure and retry.
    });
  };
  const publishState = st => {
    for (const listener of listeners) {
      try { listener(st); } catch (e) { console.error('[ChatSession] listener error', e); }
    }
  };
  const notifyAll = () => {
    if (closed) return;
    const st = getSessionState();
    considerAutomaticDownload(st);
    for (const thread of st.threads) {
      if (st.storageError || thread.automaticModel !== true || thread.privacy?.recipients?.kind === 'named' || thread.closed || thread.messages.length || thread.attempts.length || thread.grants.length || resolvingModels.has(thread.id)) continue;
      const location = thread.permissions.executionLocation ?? (thread.permissions.sharingScope === 'local' ? 'local' : 'auto');
      const key = model => modelKey(model);
      const model = st.defaultModels[location];
      if (!model || key(model) === key(thread.model) && model.identity === thread.model.identity
        && JSON.stringify((model.adapters || []).map(item => item.identity)) === JSON.stringify((thread.model.adapters || []).map(item => item.identity))) continue;
      resolvingModels.add(thread.id);
      let saved;
      try { saved = workspace.resolveAutomaticModel(thread.id, model, createChatContext(thread.systemContext?.metadata, model, models), { keepAutomatic: true }); }
      catch { resolvingModels.delete(thread.id); return; }
      Promise.resolve(saved).then(() => { resolvingModels.delete(thread.id); notifyAll(); }, () => { resolvingModels.delete(thread.id); });
      return;
    }
    publishState(st);
  };

  const getSessionState = () => {
    // The workspace's view shares its saved conversations, frozen, so building this state costs the same however
    // long the history is: nothing below copies a conversation that did not change.
    const { threads: savedThreads, ...workspaceState } = workspace.view();
    const fileState = swarm?.getFileState?.() || null;
    const files = withoutFileLists(fileSharingFailure && !fileState?.error ? { ...fileState, error: fileSharingFailure } : fileState);
    const network = copy({ ...(swarm?.getState?.() || { sharing: false, consumer: null }), files,
      ...(externalInference ? { introductionState: served.state } : {}) });
    // Only active execution metadata is ephemeral. Text and terminal states
    // remain the committed workspace projection supplied above.
    const ephemeral = workspaceState.ephemeralExecutions || [];
    const threads = !ephemeral.length ? savedThreads : Object.freeze(savedThreads.map(thread => {
      const views = ephemeral.filter(view => view.threadId === thread.id && thread.attempts.some(item => item.id === view.attemptId));
      return !views.length ? thread : Object.freeze({ ...thread, attempts: Object.freeze(thread.attempts.map(attempt => {
        const view = views.find(item => item.attemptId === attempt.id);
        return !view ? attempt : Object.freeze({ ...attempt, persistedStatus: attempt.status, ephemeral: true,
          status: view.status, approval: view.approval, execution: view.execution, activityHistory: view.activityHistory, ...(view.thinking ? { thinking: view.thinking } : {}) });
      })) });
    }));
    const wsState = { ...workspaceState, threads };
    const activeThread = threads.find(t => t.id === wsState.selectedId) || null;
    const catalog = getCatalogModels(network);
    const preferred = candidates => profile.chatModelPreference.map(id => candidates.find(model => model.id === id && !model.localLoadError))
      .find(Boolean) || candidates[0];
    const defaultModels = Object.fromEntries(['auto', 'local', 'network'].map(location =>
      [location, selectAvailableChatModel(catalog, profile.chatModelPreference, location, profile.featuredChatModelFamilies)]));
    // Conversations and the execution records they hold are already frozen; only the rest is copied and frozen here.
    return Object.freeze({ threads, activeThread, placements: Object.freeze(projectChatPlacements(threads)), ...readonlyView({
      ...workspaceState,
      closed,
      comparisonPhase: comparisons.get(wsState.selectedId)?.phase || null,
      models: catalog, privateComputers: fleet.state(), ownerPairing: ownerPairing.state(), guestAccess: guestJoin.state(),
      answerLimits: catalog.filter(model => model.partition).map(model => ({
        selectionId: modelKey(model),
        cells: ROUTE_ENVELOPE_POLICY.routes.find(row => row.modelIdentity === model.identity
          && row.planId === model.partition.planId)?.cells || []
      })).filter(entry => entry.cells.length),
      defaultModels,
      defaultModel: defaultModels.auto || preferred(catalog) || null,
      discoveryPhase: discoveryPhase(network, catalog), discovering, peerDiscoveryTimedOut, acquisition: acquisition.getState(), localDownloadIssue: zeroRequesterWeights ? ZERO_WEIGHT_NOTICE : acquisition.supportError(), zeroRequesterWeights,
      localGraphics: zeroRequesterWeights ? networkOnlyGraphics : acquisition.graphics.snapshot(),
      automaticDownloads: !unsavedDownloadOptOut && automaticDownloadsEnabled(storage), localModel: execution.getLocalState(),
      network,
      computerUsage: projectComputerUsage({ threads: wsState.threads, network,
        historyUnavailable: wsState.storageError || (historyState.mode === 'refused' ? 'Conversation usage is unavailable while another tab owns its history' : null) }),
      scheduler: execution.getState(),
      history: historyState,
      remotePermissions: copy(remotePermissions), remoteNetworkId: currentNetwork(), remoteAnswersEnabled: remoteAccess.enabled(),
      adapterEvidence: adapterEvidence.snapshot()
    }) });
  };

  const adapterEvidence = createAdapterEvidence({ models, fetchImpl: fetchEvidence, onChange: notifyAll });

  // Re-emit workspace updates
  // Observing (not subscribing) spares the full copy of the history a subscriber is handed on every change.
  const unsubscribeWorkspace = workspace.observe(() => {
    notifyAll();
  });

  const unsubscribePartitions = partitions?.subscribe(notifyAll);
  const refreshRemoteSettings = event => {
    const changed = key => storageEventAffectsKey(storage, event, key);
    if (changed(PERMISSION_KEY)) remotePermissions = loadPermissions(storage);
    else if (!automaticDownloadsChanged(storage, event)
      && ![WEB_SETTINGS.networkAnswers, WEB_SETTINGS.publicNetwork, WEB_SETTINGS.answerChoice].some(setting => changed(setting.storageKey))) return;
    notifyAll();
  };
  eventTarget?.addEventListener?.('storage', refreshRemoteSettings);

  async function getModelDownload(modelId, { signal } = {}) {
    assertOpen();
    const model = getCatalogModels().find(item => modelKey(item) === modelId);
    assert(model?.source, 'Choose a catalog model');
    const file = model.source.files.find(item => item.role === 'model-manifest');
    signal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(15000)]);
    const response = await fetch(file.url ? new URL(file.url, location.href) : new URL(file.path, model.source.baseUrl), { signal });
    assert(response.ok, 'Could not check the model download');
    const bytes = await response.arrayBuffer();
    assert(bytes.byteLength === file.sizeBytes, 'Model manifest size mismatch');
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
    assert('sha256:' + hash === model.identity, 'Model manifest identity mismatch');
    const manifest = JSON.parse(new TextDecoder().decode(bytes));
    assert(manifest.modelId === model.id && Array.isArray(manifest.shards), 'Model manifest is incomplete');
    const review = reviewModelDownloadSize(model, manifest);
    downloadSizes.set(modelDownloadKey(model), review.sizeBytes);
    return { id: modelKey(model), name: model.name, ...review, identity: model.identity, downloadKey: modelDownloadKey(model) };
  }
  if (externalInference) void loadServed();
  return Object.freeze({
    /** The tab's client API as conversations use it, for Poolday's other callers (providers/network-answer.js). */
    inference,
    getState: getSessionState,
    subscribe(listener) {
      assertOpen();
      listeners.add(listener);
      listener(getSessionState());
      return () => listeners.delete(listener);
    },
    refreshNetwork() { ownerPairing.refreshConnection(); guestJoin.refreshConnection(); if (externalInference) void loadServed(); notifyAll(); },
    async discoverPublicModel(modelId, { signal } = {}) {
      assertOpen();
      signal?.throwIfAborted();
      const network = swarm?.getState();
      if (network?.discoveryScope !== 'public' || network.paused || !remoteAccess.enabled()) return false;
      const model = getCatalogModels().find(item => modelKey(item) === modelId && !item.partition && !item.fleet);
      if (!model || !models.some(item => sameCatalogModel(item, model))) return false;
      return swarm.discoverProvider(model.identity, { signal, adapterIdentities: (model.adapters || []).map(adapter => adapter.identity) });
    },
    setCachedModels(available) {
      if (closed) return;
      cacheInventoryReady = true;
      cachedModels = models.filter(model => available.some(item => sameCatalogModel(item, model)))
        .map(({ id, identity }) => ({ id, identity }));
      notifyAll();
    },
    previewContextPrompt(selection, model = getSessionState().defaultModel) {
      return createChatContext(selection, model, models);
    },
    setContextPrompt(threadId, selection) {
      assertOpen();
      const thread = workspace.view().threads.find(item => item.id === threadId);
      assert(thread, 'Conversation not found');
      return workspace.setSystemContext(threadId, createChatContext(selection, thread.model, models));
    },
    async prepareLocalModel(modelId) {
      assert(!zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
      assertOpen();
      const model = getCatalogModels().find(item => modelKey(item) === modelId);
      assert(model, 'Choose a catalog model');
      try { await execution.prepareLocal(model); } finally { notifyAll(); }
    },
    unloadLocalModel() { assertOpen(); return execution.unloadLocal(); },
    downloadLocalModel(modelId, approved, review) {
      assertOpen();
      const model = models.find(item => modelKey(item) === modelId && !item.partition && !item.adapters?.length);
      assert(model?.source, 'Choose a catalog model');
      assert(approved === true, 'Approve the model download first');
      if (review) assert(review.downloadKey === modelDownloadKey(model) && review.sizeBytes === downloadSizes.get(review.downloadKey), 'The download changed. Review it again.');
      if (hasStoredFiles(model)) return Promise.resolve({id: model.id, identity: model.identity});
      return acquireApprovedModel(model);
    },
    cancelModelDownload: () => acquisition.cancel(),
    setAutomaticDownloads(enabled) {
      assertOpen();
      assert(typeof enabled === 'boolean', 'Choose on or off for automatic downloads.');
      if (!enabled) {
        unsavedDownloadOptOut = true;
        acquisition.cancel(true);
      }
      try {
        setAutomaticDownloadsEnabled(storage, enabled);
        unsavedDownloadOptOut = false;
      } finally { notifyAll(); }
    },
    async getLocalModelFit(model, { signal } = {}) {
      assertOpen();
      fitSizes ||= engine.load('modelSizes').then(({ readModelSizes }) => readModelSizes({ signal: AbortSignal.timeout(8000) }))
        .catch(() => null);
      const [sizes, storage] = await Promise.all([fitSizes,
        Promise.resolve().then(() => globalThis.navigator?.storage?.estimate?.()).catch(() => null)]);
      signal?.throwIfAborted();
      const entry = sizes?.get(model.id);
      const catalogFile = model.source?.files.find(item => item.role === 'model-manifest');
      let sizeBytes = downloadSizes.get(modelDownloadKey(model)) ?? (model.adapters?.length ? null : entry?.sizeBytes) ?? null;
      if (sizeBytes === null && catalogFile?.url?.startsWith('/config/model-manifests/')) {
        const info = await getModelDownload(modelKey(model), { signal });
        sizeBytes = info.sizeBytes;
      }
      const reported = Number.isFinite(storage?.quota) && Number.isFinite(storage?.usage)
        ? Math.max(0, storage.quota - storage.usage) : null;
      // Chrome reports 10 GiB at most, whatever the disk holds, so that answer says nothing about a larger model.
      const freeBytes = reported >= 10 * 2 ** 30 && sizeBytes > reported ? null : reported;
      const gpuBytes = entry?.gpuBytes ?? model.tab?.runtimeConfig.shared.bufferPool.budget.maxTotalBytes ?? null;
      return { sizeBytes, freeBytes, gpuBytes: model.adapters?.length ? null : gpuBytes };
    },
    checkLocalGraphics() {
      assertOpen();
      return zeroRequesterWeights ? Promise.resolve(networkOnlyGraphics) : acquisition.graphics.check();
    },
    getModelDownload,
    privateComputers: fleet,
    fleetAccount: selfServeAccount,
    ownerPairing,
    guestJoin,
    get circleInvites() {
      const current = getCircleOwnerRequest ? getCircleOwnerRequest() : ownerPairing.circleOwnerRequest();
      if (current !== ownerRequest) {
        ownerRequest = current;
        inviteControls = current ? createCircleInviteOwner({ request: current }) : null;
      }
      return inviteControls;
    },
    sendIntents,
    getDraft: drafts.get,
    saveDraft(threadId, value) { assertOpen(); return drafts.save(threadId, value); },
    /** Whether this tab holds the profile's history lock; without it, drafts are not journaled. */
    setHistoryHeld(held) { historyHeld = held === true; },
    /** Resolves once this session is still the store's writer; rejects when another tab has opened the history. */
    async confirmHistoryWriter() { assertOpen(); await canonicalHistory?.assertCurrentWriter(); },
    getDocumentSources: comparisonSources,
    exportConversation(threadId) {
      assertOpen();
      return comparisonExport(workspace.getState().threads.find(thread => thread.id === threadId));
    },
    compareDocuments(threadId, question, files) {
      assertOpen();
      assert(!comparisons.has(threadId), 'This comparison is already running');
      const input = comparisonInput(question, files);
      allowConfiguredRemote(threadId);
      const controller = new AbortController(), operation = { controller, phase: 'comparing' };
      comparisons.set(threadId, operation);
      return (async () => { try {
        const draft = await pinnedRun(threadId, pinOf(threadId), () => workspace.send(threadId, input, renewedSplit(threadModel(threadId))));
        if (draft.status !== 'completed' || controller.signal.aborted) return draft;
        operation.phase = 'checking'; notifyAll();
        return await pinnedRun(threadId, pinOf(threadId), () => workspace.send(threadId, COMPARISON_CHECK, { select: false }));
      } finally { comparisons.delete(threadId); notifyAll(); } })();
    },
    createThread({ model, purpose = '', sharingScope = 'mesh', executionLocation = 'auto', privacy = null, contextPrompt } = {}) {
      assertOpen();
      const state = getSessionState(), location = executionLocation === 'auto' && sharingScope === 'local' ? 'local' : executionLocation;
      const automaticModel = model === undefined;
      if (model === undefined) model = state.defaultModels[location] || state.defaultModel;
      assert(model, 'Model required to create thread');
      assert(['auto', 'local', 'network'].includes(executionLocation), 'Invalid execution location');
      // Refused at selection, not at the first answer: this computer would have to run the model.
      assert(!zeroRequesterWeights || location !== 'local', ZERO_WEIGHT_NOTICE);
      assert(executionLocation !== 'local' || !model.partition, 'This model requires network execution');
      return workspace.createThread({
        model, automaticModel, privacy,
        purpose,
        systemContext: createChatContext(contextPrompt, model, models),
        permissions: { sharingScope: executionLocation === 'local' ? 'local' : executionLocation === 'network' ? 'mesh' : sharingScope, executionLocation }
      });
    },
    setExecutionPrivacy(threadId, privacy) { assertOpen(); return workspace.setExecutionPrivacy(threadId, privacy); },
    setExecutionLocation(threadId, location) {
      assertOpen();
      assert(!zeroRequesterWeights || location !== 'local', ZERO_WEIGHT_NOTICE);
      return workspace.setExecutionLocation(threadId, location);
    },
    /** The stored conversations, for a local data export. Reads only; nothing is sent or changed. */
    exportThreads() { assertOpen(); return { meshId, participantId, threads: copy(workspace.view().threads) }; },
    /** Adds conversations from an export file, skipping ids already here. Ordinary browser history only. */
    importThreads(threads, { dryRun = false } = {}) {
      assertOpen();
      assert(historyState.mode === 'ordinary' && !canonicalHistory, 'Conversations cannot be imported into this history');
      assert(Array.isArray(threads), 'Invalid imported conversations');
      // A failed history save stops every later save until reload, so the size is tried under a spare key first.
      const known = new Set(workspace.view().threads.map(thread => thread.id));
      if (storage?.setItem && threads.some(thread => !known.has(thread?.id))) {
        const probe = STORAGE_KEY + ':import-check';
        try { storage.setItem(probe, JSON.stringify({ current: storage.getItem(STORAGE_KEY), threads })); }
        catch { throw new Error('This browser does not have enough storage for these conversations. Nothing was imported.'); }
        finally { try { storage.removeItem?.(probe); } catch { /* The spare key holds no state. */ } }
      }
      return workspace.importThreads(threads, { dryRun });
    },
    select(threadId) {
      assertOpen();
      return workspace.select(threadId);
    },
    // Send records host-policy authorization; dispatch still binds verified model and recipient identities.
    // `retrieval: { query?, limits? }` opts this request into retrieval; the query defaults to the typed text,
    // never to attachment contents. `search: { route?, wording, recipients }` is the per-answer search permission as
    // bound by the host (route defaults to SEARCH_ROUTE): only this query goes to the search service.
    // Any prior question must be explicitly included there; unrelated conversation and files stay excluded.
    /**
     * Every send of a pinned conversation goes only to its computer (sendPins above). `anyComputer` is the person's
     * explicit "Ask another computer": placement may choose another, which they approve for this message before
     * anything is sent, and the conversation is pinned again to whichever computer it reaches.
     */
    send(threadId, content, attachments = [], { retrieval = null, search = null, askBeforeRemote = false, anyComputer = false } = {}) {
      assertOpen();
      assert(threadId, 'threadId required');
      assert(Array.isArray(attachments) && attachments.length <= profile.files.maxInputs, 'Too many attachments');
      let total = 0;
      attachments.forEach(file => {
        assert(typeof file.name === 'string' && typeof file.text === 'string', 'Invalid text attachment');
        const bytes = new TextEncoder().encode(file.text).byteLength;
        total += bytes;
        assert(bytes <= profile.files.maxFileBytes, 'Attachment exceeds the file allowance');
      });
      assert(total <= profile.files.maxInputBytes, 'Attachments exceed the input allowance');
      assert(retrieval === null || retrieval && typeof retrieval === 'object', 'Invalid retrieval request');
      const pinned = pinOf(threadId), pin = anyComputer === true ? null : pinned;
      // Another computer than the pinned one is approved for this message individually.
      const elsewhere = { ...(anyComputer === true && pinned?.kind === 'remote' ? { priorRecipients: [pinned.recipient] } : {}), ...renewedSplit(threadModel(threadId)) };
      if (search) {
        assert(retrieval === null, 'Choose search or web search for this answer, not both');
        assert(!attachments.length, "Search-backed answers don't include files. Remove the files or turn off search for this answer.");
        const route = search.route ?? SEARCH_ROUTE;
        const query = search.query ?? content;
        allowConfiguredRemote(threadId);
        assert(!search.mode || automaticSearchAllowed(route), 'Web search is off or its recipient changed');
        const permission = searchGrant(threadId, query, search, route);
        return pinnedRun(threadId, pin, () => workspace.send(threadId, content, { retrieval: { route, query, ...(search.mode ? { mode: search.mode } : {}) },
          searchPermission: permission, ...elsewhere }));
      }
      allowConfiguredRemote(threadId, askBeforeRemote === true && !retrieval);
      const options = { ...(retrieval ? { retrieval: { ...retrieval, query: retrieval.query ?? content } } : {}), ...elsewhere };
      const input = attachmentInput(content, attachments);
      assert(!attachments.length || input.length <= allowances.maxMessageCharacters, 'These files are too long for one message. Use shorter excerpts.');
      return pinnedRun(threadId, pin, () => workspace.send(threadId, input,
        Object.keys(options).length ? options : undefined));
    },
    /**
     * How much of the model's context Send would use for this draft, before anything is sent. The messages are the
     * ones Send would dispatch; a ready local session of this exact model counts them with its chat template, and
     * otherwise the count is a labelled estimate. Nothing leaves this computer, so no recipient sees a draft.
     */
    async previewContext({ threadId = null, content = '', attachments = [], model = null, contextPrompt, sharingScope = 'mesh',
      executionLocation = 'auto', privacy = null, searched = false } = {}, { signal } = {}) {
      assertOpen();
      const thread = threadId ? workspace.view().threads.find(item => item.id === threadId) : null;
      const pinned = thread?.model ?? model;
      if (!pinned) return null;
      // The catalog entry carries the declared limits that thread selections leave out (chat/workspace.js modelSelection).
      const entry = findCatalogModel(pinned, models) ?? pinned;
      // A route's own declared limit (a partition or fleet selection) can be smaller than the catalog's.
      const catalog = (catalogContextLimit(pinned) ?? Infinity) < (catalogContextLimit(entry) ?? Infinity) ? { ...entry, ...pinned } : entry;
      const input = searched ? String(content) : attachmentInput(String(content), attachments);
      const messages = thread ? workspace.previewMessages(thread.id, input, { searched })
        : (() => {
          const system = searched ? '' : createChatContext(contextPrompt, pinned, models)?.content || '';
          return [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: input }];
        })();
      const permissions = thread?.permissions ?? { sharingScope: executionLocation === 'local' ? 'local' : sharingScope, executionLocation };
      const request = { model: { ...pinned }, permissions, privacy: thread?.privacy ?? privacy ?? undefined, messages };
      const route = pinned.fleet ? 'fleet' : pinned.partition ? 'split'
        : execution.remoteDisclosure(pinned, permissions.sharingScope, permissions.executionLocation) ? 'remote' : 'local';
      let measured = null;
      try { measured = await execution.measureLocal(request); } catch { measured = null; }
      signal?.throwIfAborted();
      return projectContextBudget({ messages, model: catalog, measured, route, searched,
        calibration: calibrationOf(thread, pinned), outputPolicy: execution.outputPolicy() });
    },
    /** Resolve the policy and verified contributors for a search-backed Send or Retry on `route`; throws when
     * that route is unavailable (no approved wording, or its configuration consent is not in force). */
    async searchPermissionRequest({ model, sharingScope = 'mesh', executionLocation = 'auto', route: name = SEARCH_ROUTE, signal }) {
      assertOpen();
      const route = searchRoute(name);
      assert(route, 'Search is not available');
      assert(model, 'Choose a model first');
      assert(remoteAccess.enabled() || !execution.remoteDisclosure(model, sharingScope, executionLocation),
        'Network answers are off. Turn them on in Settings or choose this computer.');
      const networkId = currentNetwork();
      const { searchProvider, searchServer = null, searchPeer = null } = route.provider;
      const recipients = await listedContributors(model, sharingScope, executionLocation, signal);
      assertOpen();
      assert(recipients.length || !execution.remoteDisclosure(model, sharingScope, executionLocation), 'No execution contributors are available for this answer');
      assert(networkId === currentNetwork() && searchRoute(name) && route.provider.searchProvider === searchProvider
        && (route.provider.searchServer ?? null) === searchServer && (route.provider.searchPeer ?? null) === searchPeer,
      'Search destination changed. Review it before sending.');
      return { route: name, networkId, searchProvider, searchServer, ...(searchPeer ? { searchPeer } : {}),
        wording: searchPermissionWording(searchProvider), recipients };
    },
    canOfferAutomaticSearch({ model, content, route, sharingScope, executionLocation, privacy }) {
      // Every product search route can disclose a query or page selection to a named external service.
      if (privacy && (privacy.placement === 'local-only' || privacy.recipients.kind !== 'open'
        || privacy.computation !== 'plaintext' || !privacy.leakage.includes('plaintext'))) return false;
      if (!model || !searchRoute(route) || !automaticSearchAllowed(route, model)
        || !workspace.supportsAutomaticSearch({ model, permissions: { sharingScope, executionLocation }, privacy })) return false;
      try { webSearchQuery({ query: content }); return true; } catch { return false; }
    },
    /** The search-answer route a new search-backed answer uses: the person's own search server when they set one up
     * in Settings and it is on, otherwise the server's Brave route; null when neither is offered. */
    preferredSearchRoute: () => searchRoute(DEVICE_SEARCH_ROUTE) ? DEVICE_SEARCH_ROUTE : searchRoute(BROWSER_SEARCH_ROUTE) ? BROWSER_SEARCH_ROUTE : searchRoute(CONTRIBUTOR_SEARCH_ROUTE) ? CONTRIBUTOR_SEARCH_ROUTE : searchRoute(SEARCH_ROUTE) ? SEARCH_ROUTE : null,
    /** Whether retrying this attempt needs a fresh per-answer search permission. */
    searchRetryNeedsPermission: attempt => isSearchRoute(attempt?.request?.retrieval?.route),
    cancel(threadId) {
      assertOpen();
      comparisons.get(threadId)?.controller.abort();
      return workspace.cancel(threadId);
    },
    cancelAll() {
      assertOpen();
      for (const operation of comparisons.values()) operation.controller.abort();
      const state = workspace.view();
      for (const tid of state.runningIds) {
        workspace.cancel(tid);
      }
    },
    /**
     * Retry the latest unsuccessful answer. It goes only to the conversation's pinned computer, and fails with nothing
     * sent when that computer cannot take it; `anyComputer` is the person's explicit choice to let placement pick
     * another, approved for that computer first. A conversation with no pin retries as before.
     */
    retry(threadId, attemptId, { search = null, askBeforeRemote = false, freshSearch = false, longAnswer = false, anyComputer = false } = {}) {
      assertOpen();
      const thread = workspace.view().threads.find(item => item.id === threadId);
      const attempt = thread?.attempts.find(item => item.id === attemptId);
      if (attempt) assert(JSON.stringify(attempt.request.privacy) === JSON.stringify(thread.privacy)
        && attempt.request.permissions?.executionLocation === thread.permissions.executionLocation
        && attempt.request.permissions?.sharingScope === thread.permissions.sharingScope,
      'Conversation privacy or computer changed. Send a new message.');
      allowConfiguredRemote(threadId, askBeforeRemote === true && !attempt?.request.retrieval);
      const options = renewedSplit(attempt?.request.model);
      if (freshSearch) options.freshSearch = true;
      if (longAnswer === true) options.longAnswer = true;
      if (search) {
        const retryRoute = search.route ?? attempt?.request?.retrieval?.route ?? SEARCH_ROUTE;
        options.retrievalQuery = search.query ?? null;
        if (search.route !== undefined) options.retrievalRoute = search.route;
        options.searchPermission = searchGrant(threadId, search.query ?? attempt?.request?.retrieval?.query ?? '', search, retryRoute);
      }
      const pin = anyComputer === true ? null : pinOf(threadId);
      return pinnedRun(threadId, pin, () => workspace.retry(threadId, attemptId, Object.keys(options).length ? options : undefined));
    },
    approve(threadId, attemptId, previewId, accepted, options) {
      assertOpen();
      return workspace.approve(threadId, attemptId, previewId, accepted, options);
    },
    approveRemoteOnce(threadId, attemptId, previewId, wording) {
      assertOpen();
      const attempt = getSessionState().threads.find(thread => thread.id === threadId)?.attempts.at(-1);
      assert(attempt?.id === attemptId && attempt.approval?.id === previewId, 'Approval no longer matches this attempt');
      const need = attempt.approval.permissionNeed;
      assert(need?.routeId && need.networkId === currentNetwork(), 'The network changed. Review the destination again.');
      const once = createRemotePermission({ id: crypto.randomUUID(), need, wording, grantedAt: now() });
      return workspace.approve(threadId, attemptId, previewId, true, { once });
    },
    revokeGrant(threadId, grantId) { assertOpen(); return workspace.revokeGrant(threadId, grantId); },
    /** The permission a request for this model and sharing scope still needs, or null (runs here or already covered). */
    remotePermissionNeeded({ model, sharingScope = 'mesh', executionLocation = 'auto' }) {
      const disclosure = model && execution.remoteDisclosure(model, sharingScope, executionLocation);
      if (!disclosure) return null;
      const need = remotePermissionNeed({ networkId: currentNetwork(), sharingScope, disclosure, model });
      return remoteAccess.enabled() ? null : need;
    },
    /** Saves a reusable permission within the network's standing preference. A single-answer approval uses approveRemoteOnce. */
    async grantRemotePermission(need, { wording } = {}) {
      assertOpen();
      const model = findCatalogModel({ id: need?.modelId, identity: need?.modelIdentity }, getCatalogModels());
      assert(model && Array.isArray(need.adapterIdentities) && need.adapterIdentities.every(identity => (model.adapters || [])
        .some(adapter => adapter.identity === identity)), 'Choose a catalog model before allowing remote contributors');
      assert(validPermissionWording(wording) && wording.id !== 'reploid.remote-answer-once', 'A reusable permission requires standing disclosure wording');
      assert(need.networkId === currentNetwork() && remoteAccess.enabled(), 'Turn on network answers in Settings before saving a reusable permission');
      const permission = createRemotePermission({ id: crypto.randomUUID(), need, catalog: models, wording, grantedAt: now() });
      savePermissions([...remotePermissions, permission].slice(-MAX_PERMISSIONS));
      try { await workspace.resumePermitted(); } finally { notifyAll(); }
      return copy(permission);
    },
    /** Stops new remote disclosures under this permission. Answers already admitted continue until stopped. */
    revokeRemotePermission(permissionId) {
      assertOpen();
      assert(remotePermissions.some(permission => permission.id === permissionId), 'Remote permission not found');
      remoteAccess.set(false);
      // Fail closed: this session stops using it even if saving the revocation fails.
      remotePermissions = remotePermissions.map(permission => permission.id === permissionId && permission.revokedAt === null
        ? { ...permission, revokedAt: now() } : permission);
      try { storage?.setItem?.(PERMISSION_KEY, JSON.stringify(remotePermissions)); } finally { notifyAll(); }
    },
    setRemoteAnswersEnabled(enabled) {
      assertOpen();
      try {
        remoteAccess.set(enabled);
        if (!enabled) {
          remotePermissions = remotePermissions.map(permission => permission.networkId === currentNetwork() && permission.revokedAt === null
            ? { ...permission, revokedAt: now() } : permission);
          savePermissions(remotePermissions);
        }
      } finally { notifyAll(); }
    },
    renameThread(threadId, title) { assertOpen(); return workspace.renameThread(threadId, title); },
    archiveThread(threadId) { assertOpen(); return workspace.closeThread(threadId); },
    restoreThread(threadId) { assertOpen(); return workspace.reopenThread(threadId); },
    closeThread(threadId) {
      assertOpen();
      comparisons.get(threadId)?.controller.abort();
      const saved = workspace.closeThread(threadId);
      if (canonicalHistory) return Promise.resolve(saved).then(() => drafts.save(threadId, null));
      drafts.save(threadId, null);
    },
    async discoverPeers() {
      assertOpen();
      if (!peers || discovering) return;
      discovering = true;
      notifyAll();
      try {
        const found = await peers.discover();
        if (!closed && Array.isArray(found)) {
          peerModels = copy(found).map(m => ({
            ...m,
            identity: m.identity,
            provider: 'doppler'
          }));
        }
      } catch (e) {
        console.warn('[ChatSession] Peer discovery failed', e);
      } finally {
        discovering = false;
        notifyAll();
      }
    },
    async connect() {
      assertOpen();
      assert(swarm?.connect, 'Peer connection is unavailable');
      startObservation('pending');
      const host = !swarm.getOwnerPairingChannel?.() && rememberedHost();
      try { await (host ? host.reconnect() : swarm.connect()); } finally { notifyAll(); }
    },
    async disconnect() {
      assertOpen();
      assert(swarm?.disconnect, 'Peer disconnection is unavailable');
      try { await swarm.disconnect(); } finally { notifyAll(); }
    },
    setIntroductionAssistance(enabled) {
      if (!swarm) throw new Error('Network unavailable');
      swarm.allowIntroductions(enabled);
    },
    async setCachedFileContribution(enabled) {
      assertOpen();
      return changeFileSharing(async () => {
        assert(swarm?.allowCachedFiles, 'File sharing is unavailable');
        assert(!enabled || !zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
        await swarm.allowCachedFiles(enabled);
      });
    },
    // Weight supply (the Contribute journey for an empty cache). Its data is network.weightSupply in the session state.
    // OWNER: the Contribute view calls recommendWeightSupply when it opens (joining never computes one), renders
    // network.weightSupply, and passes the storage cap the owner chose to approveWeightSupply.
    async recommendWeightSupply(options) {
      assertOpen();
      assert(swarm?.recommendWeightSupply, 'Weight supply is unavailable');
      try { return await swarm.recommendWeightSupply(options); } finally { notifyAll(); }
    },
    async approveWeightSupply(options) {
      assertOpen();
      assert(swarm?.approveWeightSupply, 'Weight supply is unavailable');
      assert(!zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
      try { return await swarm.approveWeightSupply(options); } finally { notifyAll(); }
    },
    async refreshWeightSupply() {
      assertOpen();
      assert(swarm?.refreshWeightSupply, 'Weight supply is unavailable');
      try { return await swarm.refreshWeightSupply(); } finally { notifyAll(); }
    },
    async pauseWeightSupply() {
      assertOpen();
      assert(swarm?.pauseWeightSupply, 'Weight supply is unavailable');
      try { await swarm.pauseWeightSupply(); } finally { notifyAll(); }
    },
    async resumeWeightSupply() {
      assertOpen();
      assert(swarm?.resumeWeightSupply, 'Weight supply is unavailable');
      assert(!zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
      try { await swarm.resumeWeightSupply(); } finally { notifyAll(); }
    },
    getRoutePreference: () => routePreference?.get() ?? null,
    setRoutePreference(value) {
      assertOpen();
      assert(routePreference, 'Answer preference is unavailable');
      routePreference.set(value);
      notifyAll();
    },
    async pauseContribution() {
      assertOpen();
      assert(swarm?.pauseContribution, 'Contribution is unavailable');
      try { await swarm.pauseContribution(); } finally { notifyAll(); }
    },
    async setComputeContribution(enabled) {
      assertOpen();
      assert(swarm?.allowCachedCompute, 'Contribution is unavailable');
      assert(!enabled || !zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
      try { await swarm.allowCachedCompute(enabled); } finally { notifyAll(); }
    },
    async setSharing(enabled, selectionId, approved, { cacheOnly = false, requireComputeEnabled = false, review } = {}) {
      assertOpen();
      assert(swarm, 'Contribution is unavailable');
      // Contributing stores and runs a model here, a partition or an adapter model included.
      assert(!enabled || !zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
      try {
        if (enabled) {
          assert(approved === true, 'Approve public prompt execution before sharing');
          const model = getCatalogModels().find(item => modelKey(item) === selectionId);
          assert(model, 'Select a catalog model before contributing');
          if (review) assert(review.downloadKey === modelDownloadKey(model) && (cacheOnly || review.sizeBytes === downloadSizes.get(review.downloadKey)), 'The download changed. Review it again.');
          const sharingAllowed = () => {
            const network = swarm.getState?.();
            if (requireComputeEnabled && (!network?.computeEnabled || network.paused)) throw new Error('Sharing was turned off while this model was being prepared.');
            return network;
          };
          sharingAllowed();
          if (!model.partition && !model.adapters?.length && !hasStoredFiles(model)) {
            assert(!cacheOnly, 'The cached model changed. Review the download again.');
            await acquireApprovedModel(model);
          }
          assertOpen();
          const network = sharingAllowed();
          if (network?.contribution?.modelId && network.contribution.modelId !== model.id) await swarm.stop({ preserveChoice: true });
          const reuseBytes = cacheOnly || (review && !model.partition && !model.adapters?.length);
          await swarm.share(model.id, true, model.adapters || [], { mode: model.partition ? 'partition' : 'whole-model',
            ...(reuseBytes ? { cacheOnly: true } : {}), ...(requireComputeEnabled ? { requireComputeEnabled } : {}) });
        } else await swarm.stop();
      } finally { notifyAll(); }
    },
    async setFileSharing(enabled, selectionId, approved, controls) {
      assertOpen();
      return changeFileSharing(async () => {
        assert(swarm?.shareFiles, 'File contribution is unavailable');
        assert(!enabled || !zeroRequesterWeights, ZERO_WEIGHT_NOTICE);
        if (!enabled) { await swarm.stopFiles(); return; }
        assert(approved === true, 'Approve file distribution separately from compute');
        const model = getCatalogModels().find(item => modelKey(item) === selectionId);
        assert(model, 'Select a catalog model before distributing files');
        await swarm.shareFiles(model, true, controls);
      });
    },
    close() {
      if (closing) return closing;
      eventTarget?.removeEventListener?.('storage', refreshRemoteSettings);
      closed = true; sendIntents.close(); fleet.close(); selfServeAccount.close?.(); ownerPairing.close(); guestJoin.close(); clearTimeout(observationTimer); acquisition.cancel(); adapterEvidence.close();
      for (const operation of comparisons.values()) operation.controller.abort();
      discovering = false;
      closing = Promise.resolve().then(async () => {
        const failures = await closeRetryableOwners([acquisition, workspace, execution, drafts, canonicalHistory], settledCloseOwners);
        if (failures.length) throw new AggregateError(failures, 'Chat session cleanup failed');
        unsubscribeWorkspace(); unsubscribePartitions?.(); listeners.clear();
      }).catch(error => { closing = null; throw error; });
      return closing;
    }
  });
}

/** Opt-in async composition. Opening history never dispatches a request. */
export async function openCanonicalChatSession({ canonical, ...options }) {
  assert(canonical && options.meshId && options.participantId, 'Canonical session requires explicit persistent identity');
  const storage = options.storage ?? globalThis.localStorage;
  let authorizeExecution = () => false;
  const history = await openCanonicalChatHistory({ ...canonical, meshId: options.meshId, participantId: options.participantId,
    legacy: { workspace: storage?.getItem?.(STORAGE_KEY) ?? null, drafts: storage?.getItem?.(`${STORAGE_KEY}:drafts`) ?? null },
    authorizeExecution: scope => authorizeExecution(scope) });
  try {
    return createChatSession({ ...options, storage, canonicalHistory: history,
      bindPublicationAuthorization: authorize => { authorizeExecution = authorize; } });
  } catch (error) {
    try { await history.close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Canonical chat session opening and cleanup failed', { cause: error }); }
    throw error;
  }
}
