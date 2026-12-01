import { validateExecutionOffers, eligibleExecutionOffers } from '../chat/execution-offers.js';
import { createExecutionPolicy, requestExecutionPolicy, assertAvailableExecutionPolicy, plaintextExecutionRoute, bindExecutionRoute, sameExecutionBinding } from '../chat/execution-policy.js';
import { supportedMeshOperations } from './operation-envelope.js';
import { publicPreparationProgress } from './preparation-progress.js';
import { publicProviderHardware } from './provider-hardware.js';
import { identifyComputer } from './computer-identity.js';
import computerPolicy from './computer-identity.policy.json' with { type: 'json' };
import { createRemoteGenerationRequests } from './remote-generation-requests.js';
import { DELIVERY_PROTOCOL, DELIVERY_PROTOCOLS, DELIVERY_STAGES, PATH_DELIVERY_PROTOCOL, advertisedDeliveryProtocol,
  createPathRecovery, createRequestDelivery, readDelivery } from './request-delivery.js';
import { createMeshPeerIdentity, signComputerLink, verifyComputerLink } from './peer-identity.js';
import { requireResolvedConfig, snapshotJson } from '../config/index.js';
import { createPeerAdvertisement, createSwarmController } from './swarm-coordination.js';
import { rankProviderPeers, applyReceiptToContribution } from './contribution.js';
import { createReceiptDraft, countersignReceipt, signReceiptDraft, verifyReceipt } from '../artifacts/receipt.js';
import { measureWholeModelReceipt, matchesWholeModelReceipt } from '../artifacts/whole-model-receipt.js';
import { hashJson } from '../artifacts/signatures.js';
import { createAttemptEvidenceSigner } from './partitions/partition-attempt-evidence.js';
import { acceptMeshOperationCharge, wholeModelOperationPlanDigest } from './operation-envelope.js';
import { signGenerationTerminal, verifyGenerationTerminal } from '../artifacts/generation-terminal.js';
import { createGenerationRecovery, createMemoryGenerationJournal } from './generation-recovery.js';
import { assertSettingsSupported, effectiveRequestDigest, isCanonicalGenerationSettings, normalizeGenerationSettings,
  normalizeGenerationSettingsCapability } from './generation-settings.js';
import { DIGEST_PATTERN, isDigest, isParticipantId } from '../contracts/identifiers.js';
import { inferenceOffer, inferenceOfferFromAdvertisement, isOfferActive, operationRolesFromReceipt } from '../contracts/computer-records.js';

const adapterSet = value => {
  if (!Array.isArray(value) || value.length > 1 || value.some(id => !isDigest(id))) {
    throw new Error('Invalid adapter selection');
  }
  return [...value];
};
const supportsAdapters = (peer, selected) => selected.every(id => (peer.adapterIdentities || []).includes(id));
const modelBinding = (model, modelIdentity = null) => Object.freeze({ model, modelIdentity });
const matchesRequestedModel = (actual, requested) => (!requested.model || actual.model === requested.model)
  && (!requested.modelIdentity || actual.modelIdentity === requested.modelIdentity);
const sameModelBinding = (actual, expected) => actual.model === expected.model
  && actual.modelIdentity === expected.modelIdentity;
const digestValue = isDigest;

const PROMPT_COMMITMENT = DIGEST_PATTERN;
const ADMISSION_SALT = /^[a-f0-9]{64}$/;
const GENERATION_PHASES = Object.freeze(['preparing', 'thinking', 'writing']);
const isGenerationPhase = value => typeof value === 'string' && GENERATION_PHASES.includes(value);
const observeGenerationPhase = (pending, phase) => {
  if (!isGenerationPhase(phase) || typeof pending.onPhase !== 'function' || pending.observedPhase === phase) return;
  pending.observedPhase = phase;
  pending.onPhase(phase);
};
const createPhaseSender = (sendOutput, requestId, isEnded) => {
  let lastPhase = null;
  return phase => {
    if (isEnded() || !isGenerationPhase(phase) || phase === lastPhase) return;
    lastPhase = phase;
    sendOutput('reploid:generation-update', { requestId, phase });
  };
};
// A salted commitment to what the caller wrote: the messages, and the settings (tool definitions and an
// output schema are the caller's text too). The provider that admits a request holds only this until they
// arrive; without the 256-bit salt it cannot be tested against guesses.
const promptCommitment = (salt, messages, settings) => {
  if (!ADMISSION_SALT.test(salt || '')) throw Error('Admission salt is invalid');
  return hashJson({ schema: 'reploid.prompt-commitment/v1', salt, messages, settings: settings ?? null });
};
/** Version of the signed settlement records a provider advertises it produces (operation-envelope.js). */
const SETTLEMENT_PROTOCOL = 1;
/** How often a provider that is not ready looks again at the requests queued beside a free slot. */
const STALLED_QUEUE_POLL_MS = 1000;
/**
 * Codes on the reason an admitted job is aborted with when its requester ended it: a stop frame, or its connection
 * going away (a closed tab sends no frame). What the provider signs for an unfinished answer is decided on these codes
 * alone, never on the reason's message, which is for people and may be reworded.
 */
export const REQUESTER_CANCELLED = 'REQUESTER_CANCELLED';
export const REQUESTER_DISCONNECTED = 'REQUESTER_DISCONNECTED';
const requesterEnded = (code, message) => Object.assign(new Error(message), { code });
const admissionSalt = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');

/**
 * Removes from a provider's response, in place, the members only the requester's own verifier may attach to it: the
 * countersigned receipt, the roles read from it, and the requester's delivery record. Live and recovered answers alike.
 */
function dropRequesterRecords(response) {
  for (const member of ['executionReceipt', 'operationRoles', 'delivery']) delete response?.[member];
  return response;
}

// Whole-request generation by authorized peers over the swarm protocol: advertisement,
// provider choice, streamed requests, receipts and recovery. Receipts are signed records,
// not independent evaluation, durable job replay, or hardware attestation.
const softwareVersion = value => typeof value === 'string' && value.length <= 48
  && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(value) ? value : null;

export function createPeerGenerationMesh({ config, ports }) {
  const policy = requireResolvedConfig(config);
  for (const name of ['authorize', 'createTransport', 'generate']) {
    if (typeof ports?.[name] !== 'function') throw new TypeError(`Mesh port ${name} is required`);
  }
  if (!ports.identity || !ports.events || !ports.eventBus || !ports.utils) throw new TypeError('Mesh identity, event and utility ports are required');
  const { instanceId, utils, eventBus } = ports;
  const modelConfig = snapshotJson(ports.modelConfig ?? null);
  const bridgeEvents = ports.events;
  const swarmEnabled = policy.mesh.enabled;
  const REMOTE_GENERATION_TIMEOUT_MS = policy.mesh.generationTimeoutMs;
  // A chosen provider whose only change is a full slot count is waited for this long before the request fails.
  const BUSY_RECIPIENT_WAIT_MS = Math.min(30000, REMOTE_GENERATION_TIMEOUT_MS), BUSY_RECIPIENT_POLL_MS = 100;
  const swarmController = createSwarmController();
  const receiptHistory = [], observedPeers = new Map();
  const contextProviders = new Map();
  const identificationAttempts = new Map(), identifying = new Set();
  let observationSequence = 0;
  const inbound = new Map(), inboundQueued = new Map(), completed = new Map();
  const validatingInbound = new Map();
  // Requests a provider admitted from their details alone and whose prompt has not arrived yet.
  const admitted = new Map(), admitting = new Set();
  // Admission questions with delivery fields that arrived and are still being inspected, so a repeat waits on them.
  const admitArrivals = new Set();
  // The path a request's frames last arrived on, from the same requester on the same connection. Paths are
  // numbered upward per connection, so a late copy on an older, stalled path never moves the answer back.
  const replyPaths = new Map();
  const arrivalPath = context => Number.isSafeInteger(context?.path) && context.path > 0 ? context.path : 0;
  const noteArrival = (key, path) => {
    if (!path || (replyPaths.get(key) ?? 0) >= path) return;
    replyPaths.delete(key); replyPaths.set(key, path);
    while (replyPaths.size > 4 * policy.mesh.maxRetainedJobs) replyPaths.delete(replyPaths.keys().next().value);
  };
  const replyOn = key => { const path = replyPaths.get(key); return path ? { path } : undefined; };
  // Sent on arrival, before any check that awaits: it says the frame arrived, not that it was accepted.
  // It goes back on the path the frame came on, which is the one known to be moving.
  const acknowledgeFrame = (remotePeerId, requestId, stage, delivery, path = 0) => {
    if (!delivery) return;
    if (delivery.protocol === PATH_DELIVERY_PROTOCOL) swarmTransport?.allowPathRecovery?.(remotePeerId);
    swarmTransport?.sendToPeer(remotePeerId, 'reploid:request-received', { requestId, stage, attempt: delivery.attempt },
      path ? { path } : undefined);
  };
  // The newest fresh path this requester opened to each provider, kept with the connection it belongs to.
  const freshPaths = new Map();
  const admitsBeforeDisclosure = ports.admitsBeforeDisclosure === true;
  // The acceptance travels in the answer to an admission, so only a host that admits before disclosure signs one.
  const signsSettlement = admitsBeforeDisclosure && typeof ports.settlementAccount === 'function';
  // Provider side: the signed records of recent charged requests, until the requester's acknowledgment arrives.
  const settlementCharges = new Map();
  // Served receipts already counted (consumer and job), so a resent receipt adds nothing.
  const countedReceipts = new Set();
  // This provider's own copy of a charged request's signed records, handed to its host each time one is signed or
  // received: at acceptance, at its close or fault, and at the requester's acknowledgment. The host's store is its own;
  // a failure there never changes the request.
  const keepSettlementRecords = charge => Promise.resolve().then(() => ports.onSettlementRecords?.({ reservationId: charge.reservationId, records: charge.records() })).catch(() => {});
  // Requester side: the charges of recent requests, so a provider's closing record that arrives after the request
  // ended here (a stop, a timeout) is still kept with the caller's records.
  const openCharges = new Map();
  const consumerOrder = [], consumerBuckets = new Map();
  let stalledQueueTimer = null;
  const inboundSettlements = new Set();
  const receiptSettlements = new Set();
  const executions = new Set();
  const lifetime = new AbortController();
  const subscriptions = [];
  const providerWaiters = new Set();
  const reservedProviders = new Set();
  let closing = null;
  let closed = false, identityBundle = null, swarmTransport = ports.transport || null;
  let peerIdentity = null;
  // This connection's link to its computer's requester key (ports.computerIdentity), and the links other connections
  // carry, each kept with its verification. See peer-identity.js signComputerLink.
  let computerLink = null;
  const computerLinks = new Map();
  let recovery = null;
  const generationJournal = ports.generationJournal || createMemoryGenerationJournal(policy.mesh.maxRetainedJobs);
  let pendingFreshIdentity = ports.forceFreshIdentity === true;
  const remoteRequests = createRemoteGenerationRequests({ timeoutMs: REMOTE_GENERATION_TIMEOUT_MS,
    maxPending: policy.mesh.maxPendingJobs,
    sendCancel: (peerId, requestId, pending) => swarmTransport?.sendToPeer(peerId, 'reploid:generation-cancel', { requestId },
      pending?.paths?.path ? { path: pending.paths.path } : undefined) });
  let swarmInitPromise = null, swarmInitialized = false, swarmHandlersRegistered = false;
  const executionState = () => ports.getExecutionState?.() || { phase: modelConfig ? 'ready' : 'idle', modelIdentity: null };
  const ready = () => !closed && !!modelConfig && executionState().phase === 'ready';
  // What this computer's own generate port enforces for per-request settings. Absent port: none.
  const settingsCapability = () => modelConfig ? normalizeGenerationSettingsCapability(ports.getGenerationSettingsCapability?.()) : null;
  // The receipt binding a requester expects for a request with settings: its own effective-request
  // digest, and the output constraint identity its host expects for those settings (null: no expectation).
  const expectedReceiptBinding = async (settings, settingsDigest, modelIdentity) => {
    if (!settings) return undefined;
    const constraintIdentity = await ports.expectedConstraintIdentity?.(snapshotJson(settings), modelIdentity) ?? null;
    if (constraintIdentity !== null && !digestValue(constraintIdentity)) throw new Error('Expected constraint identity must be a sha256 digest');
    return { settingsDigest, constraintIdentity };
  };
  // The host's own check of a completed answer against the agreed settings (for example a tool call's
  // arguments), made before countersigning: an answer that breaks them is never accepted or settled.
  const resultHonoursSettings = async (response, settings) => !settings
    || await ports.acceptGenerationResult?.(snapshotJson(response), snapshotJson(settings)) !== false;
  // A receipt for a request with settings is version 3 and signs this requester's digest; one for a
  // request without settings is never version 3 and never names a settings digest or a constraint.
  const receiptBindsRequest = (receipt, response, settings, bound) => {
    if (!settings) return Number(receipt.version) !== 3 && receipt.settingsDigest === undefined && receipt.constraintIdentity === undefined;
    return Number(receipt.version) === 3 && receipt.settingsDigest === bound.settingsDigest
      && (bound.constraintIdentity === null || receipt.constraintIdentity === bound.constraintIdentity)
      && (response?.constraintIdentity ?? null) === (receipt.constraintIdentity ?? null)
      && (settings.maxOutputTokens === null || receipt.outputTokens <= settings.maxOutputTokens);
  };
  const currentModelBinding = () => modelBinding(modelConfig?.id || null, executionState().modelIdentity);
  const bindingAvailable = (binding, adapters) => sameModelBinding(currentModelBinding(), binding)
    && supportsAdapters(executionState(), adapters);
  const executeBound = async (messages, onUpdate, controls, binding) => {
    const adapters = adapterSet(controls.adapterIdentities);
    const assertBinding = () => {
      if (!bindingAvailable(binding, adapters)) {
        throw new Error('Provider execution binding changed');
      }
    };
    assertBinding();
    const response = snapshotJson(await ports.generate(messages, chunk => {
      assertBinding();
      return onUpdate?.(chunk);
    }, { ...controls, adapterIdentities: [...adapters] }));
    assertBinding();
    if (!response || !matchesRequestedModel(response, binding)) {
      throw new Error('Provider execution identity mismatch');
    }
    if (JSON.stringify(response.adapterIdentities || []) !== JSON.stringify(adapters)) {
      throw new Error('Provider adapter execution identity mismatch');
    }
    return response;
  };
  const generateBound = (messages, onUpdate, controls, binding) => {
    const signal = AbortSignal.any([lifetime.signal, ...(controls.signal ? [controls.signal] : [])]);
    signal.throwIfAborted();
    const onPhase = typeof controls.onPhase === 'function'
      ? phase => { if (!signal.aborted) return controls.onPhase(phase); }
      : undefined;
    const pending = executeBound(messages, chunk => {
      if (!signal.aborted) return onUpdate?.(chunk);
    }, { ...controls, ...(onPhase ? { onPhase } : {}), signal }, binding).then(response => {
      signal.throwIfAborted();
      return response;
    });
    executions.add(pending);
    const settled = () => executions.delete(pending);
    pending.then(settled, settled);
    return pending;
  };
  // The host's local block list: connection ids, or signing identities this requester verified on the
  // current channel. A requester-side choice only; nothing is sent to or withheld from the network.
  const blockedComputers = () => new Set(ports.getBlockedComputers?.() || []);
  // Computers that stopped answering on an open connection. They get no new work until they answer again.
  const unresponsivePeers = new Set();
  const isBlockedProvider = (peerId, blocked = blockedComputers()) => blocked.size > 0
    && (blocked.has(peerId) || blocked.has(peerIdentity?.getVerified(peerId)));
  // Identity and admission versions are compatibility gates, not evidence of protected computation.
  const privacyEligible = (peer, privacy, offerId = null) => {
    if (peer.identityProtocol !== 1 || peer.admissionProtocol !== 2 || !digestValue(peer.modelIdentity)) return false;
    if (!privacy) return true; // Readiness observation has no request or disclosure.
    const verified = peerIdentity?.getVerified(peer.peerId);
    if (!verified && privacy.recipients.kind !== 'open') return false;
    try { return eligibleExecutionOffers({ model: { id: peer.model, identity: peer.modelIdentity }, privacy },
      peer.executionOffers ?? [], [verified ?? peer.peerId]).some(offer => !offerId || offer.id === offerId); } catch { return false; }
  };
  // Why a provider was chosen, reported to the host with the disclosure it must approve.
  const placementChoices = new WeakMap();
  const placementCandidate = peer => ({ peerId: peer.peerId, verifiedIdentity: peerIdentity?.getVerified(peer.peerId) ?? null,
    contributionScore: peer.decayedScore ?? 0, availableSlots: peer.availableSlots ?? null });
  // A request with settings considers only providers whose own advertisement says they enforce them.
  const supportsSettings = (peer, settings) => {
    try { assertSettingsSupported(peer.generationSettings, settings); return true; } catch { return false; }
  };
  // Every provider that could take this request now, in the default order. `privacy: null` drops the request's
  // recipient and offer checks and keeps the protocol gates, which is what "serves this model" means.
  const compatibleProviders = (modelId, includeBusy = false, modelIdentity = null, adapters = [], privacy = null, offerId = null, settings = undefined, signedSettlement = false) => {
    const blocked = blockedComputers();
    return rankProviderPeers(swarmController.listPeers().filter(peer => privacyEligible(peer, privacy, offerId)))
    .filter(peer => !isBlockedProvider(peer.peerId, blocked) && !unresponsivePeers.has(peer.peerId) && supportsAdapters(peer, adapters) && peer.readiness === 'ready' && (!modelIdentity || peer.modelIdentity === modelIdentity) && (!modelId || peer.model === modelId) && (includeBusy || (!reservedProviders.has(peer.peerId) && peer.availableSlots > 0))
      && (policy.models.contract === null
      || JSON.stringify(snapshotJson(peer.modelContract ?? null)) === JSON.stringify(policy.models.contract))
      && (!settings || supportsSettings(peer, settings))
      // A request that requires a verifiable charge considers only providers that advertise they sign its records.
      && (!signedSettlement || peer.settlementProtocol === SETTLEMENT_PROTOCOL));
  };
  const chooseCompatibleProvider = (modelId, includeBusy = false, modelIdentity = null, adapters = [], preferred = null, privacy = null, offerId = null, settings = undefined, signedSettlement = false) => {
    let eligible = compatibleProviders(modelId, includeBusy, modelIdentity, adapters, privacy, offerId, settings, signedSettlement);
    // Optional host ranking: connection ids or identities proven on this channel, best first. Providers it
    // does not name keep the default order after it. It reorders eligible providers; it cannot add one.
    const order = eligible.length > 1 ? ports.rankProviders?.(eligible.map(placementCandidate), { modelId, modelIdentity }) : null;
    const ranked = Array.isArray(order) && order.length > 0;
    if (ranked) {
      const place = peer => { const at = order.findIndex(id => id === peer.peerId || id === peerIdentity?.getVerified(peer.peerId)); return at < 0 ? order.length : at; };
      eligible = eligible.map((peer, index) => ({ peer, index })).sort((a, b) => place(a.peer) - place(b.peer) || a.index - b.index).map(row => row.peer);
    }
    // Affinity names a connection or a verified identity, so a computer that reconnected on a new socket is still preferred.
    const affinity = preferred ? eligible.find(peer => peer.peerId === preferred || peerIdentity?.getVerified(peer.peerId) === preferred) : undefined;
    const chosen = affinity || eligible[0] || null;
    if (chosen) placementChoices.set(chosen, { reason: affinity ? 'conversation-affinity' : ranked ? 'host-ranking' : 'default-order',
      candidates: eligible.map(placementCandidate) });
    return chosen;
  };

  const getTransportState = () => ({
    connectionState: swarmTransport?.getConnectionState?.() || 'disconnected',
    transport: swarmTransport?.getTransportType?.() || null,
    connections: swarmTransport?.getPeerStates?.() || []
  });

  // This computer's own inference offer, the record its advertised role follows: active while its model is ready.
  const ownOffers = () => ready() ? [inferenceOffer({ readiness: 'ready' })] : [];
  const getSwarmSnapshot = () => ({
    instanceId,
    ...swarmController.getState({
      swarmEnabled,
      offers: ownOffers()
    }),
    ...getTransportState(),
    peerId: identityBundle?.peerId || null,
    peers: snapshotJson(swarmController.listPeers().map(peer => {
      const participantId = peerIdentity?.getVerified(peer.peerId) || null;
      // The computer a verified link names, only while this channel proves the key the link was signed for.
      const linked = computerLinks.get(peer.peerId)?.verified;
      // Never promote identity fields supplied by an advertisement into verified labels.
      return { ...(observedPeers.get(peer.peerId) || peer), participantId, identityVerified: !!participantId,
        computerId: participantId && linked?.participantId === participantId ? linked.computerId : null,
        ...(isBlockedProvider(peer.peerId) ? { blocked: true } : {}),
        ...(unresponsivePeers.has(peer.peerId) ? { unresponsive: true } : {}) };
    }))
  });

  const emitSwarmState = () => {
    const snapshot = getSwarmSnapshot();
    bridgeEvents.emit('swarm-state', snapshot);
    if (snapshot.providerCount > 0) {
      bridgeEvents.emit('provider-ready', snapshot);
    }
    return snapshot;
  };

  const syncIdentityDocument = async () => ports.identity.sync(identityBundle, { instanceId, swarmEnabled, hasInference: ready() });

  const currentExecutionOffers = modelIdentity => {
    const declared = executionState().executionOffers;
    if (declared) return validateExecutionOffers(declared);
    return digestValue(modelIdentity) ? [{ schema: 'reploid.execution-offer/v1', id: 'ordinary-generation',
      backend: 'doppler-plaintext/v1', kind: 'plaintext', modelIdentities: [modelIdentity],
      operation: 'generate', protocol: null, evidence: null }] : [];
  };

  const advertiseSelf = () => {
    if (closed || !swarmEnabled || !swarmTransport || !identityBundle) return null;
    const advertisement = createPeerAdvertisement({
      peerId: identityBundle.peerId,
      swarmEnabled,
      offers: ownOffers(),
      capabilities: ['generation'],
      contribution: identityBundle.contribution,
      updatedAt: Date.now()
    });
    advertisement.model = modelConfig?.id || null;
    advertisement.observationSession = instanceId;
    advertisement.observationSequence = ++observationSequence;
    const accepting = ports.acceptingInference?.() !== false;
    advertisement.readiness = accepting ? executionState().phase : 'idle';
    const activity = executionState().activity;
    advertisement.activity = activity ? { phase: activity.phase,
      completed: Number.isSafeInteger(activity.completed) ? activity.completed : 0,
      failure: activity.error ? { phase: activity.phase, message: 'Model preparation or execution failed on this computer.' } : null } : null;
    advertisement.preparation = advertisement.readiness === 'loading' ? publicPreparationProgress(executionState().progress) : null;
    advertisement.modelIdentity = executionState().modelIdentity;
    advertisement.executionOffers = currentExecutionOffers(advertisement.modelIdentity);
    // The mesh operations this provider runs besides generation (operation-envelope.js). Absent means generation only.
    const operations = executionState().supportedOperations;
    if (operations !== undefined) advertisement.supportedOperations = supportedMeshOperations(operations);
    advertisement.hardware = publicProviderHardware(executionState().hardware);
    const version = softwareVersion(ports.reploidVersion);
    if (version) advertisement.reploidVersion = version;
    advertisement.adapterIdentities = executionState().adapterIdentities || [];
    // A slot that a queued request is owed is not offered to anyone else.
    advertisement.availableSlots = accepting && ready() && !inboundQueued.size ? Math.max(0, policy.mesh.maxInboundJobs - inbound.size) : 0;
    advertisement.queuedJobs = inboundQueued.size;
    advertisement.modelContract = policy.models.contract;
    advertisement.identityProtocol = 1;
    // This provider can decide on a request from its details before the prompt is sent. Advertised only
    // by a host that answers `mesh.admit`, so other advertisements are unchanged.
    if (admitsBeforeDisclosure) advertisement.admissionProtocol = 2;
    // This provider signs the settlement records of a charged request: an acceptance of the requester's signed terms
    // before the prompt is sent, and a closing receipt (operation-envelope.js). Advertised only by a host that can
    // name the account it is paid into, so other advertisements are unchanged.
    if (signsSettlement) advertisement.settlementProtocol = SETTLEMENT_PROTOCOL;
    // This provider acknowledges each request frame on arrival and ignores a repeated one, so a requester
    // may send it again to this same computer. A requester never re-sends to one that does not say so.
    if (policy.mesh.executeJobs) advertisement.deliveryProtocol = DELIVERY_PROTOCOL;
    // ...and also answers on a fresh channel of the same connection and accepts an ICE restart of it, so a
    // requester may move a stalled re-send there. Protocol 1 stays in `deliveryProtocol` for older requesters.
    if (policy.mesh.executeJobs && swarmTransport?.supportsFreshPaths?.() === true) advertisement.deliveryProtocols = [...DELIVERY_PROTOCOLS];
    // Advertised only by a host that enforces settings, so other advertisements are unchanged.
    const generationSettings = settingsCapability();
    if (generationSettings) advertisement.generationSettings = generationSettings;
    if (computerLink?.participantId === identityBundle.peerId) advertisement.computerLink = computerLink;
    swarmTransport.broadcast('reploid:peer-advertisement', advertisement);
    return advertisement;
  };

  const updateProviderContribution = async (receipt) => {
    if (!identityBundle) return;
    const priorHistory = [...receiptHistory];
    receiptHistory.push(receipt);
    identityBundle.contribution = applyReceiptToContribution(
      identityBundle.contribution,
      receipt,
      priorHistory
    );
    await ports.identity.save(identityBundle);
    await syncIdentityDocument();
    advertiseSelf();
    emitSwarmState();
  };

  const updateConsumerReceiptCount = async () => {
    if (!identityBundle) return;
    const summary = identityBundle.contribution || {};
    identityBundle.contribution = {
      ...summary,
      receiptsConsumed: Math.max(0, Number(summary.receiptsConsumed || 0)) + 1,
      updatedAt: Date.now()
    };
    await ports.identity.save(identityBundle);
    await syncIdentityDocument();
  };

  const waitForProvider = (modelId, signal, timeoutMs = REMOTE_GENERATION_TIMEOUT_MS, modelIdentity = null, adapters = [], privacy = null, offerId = null, settings = undefined, signedSettlement = false) => {
    if (chooseCompatibleProvider(modelId, false, modelIdentity, adapters, null, privacy, offerId, settings, signedSettlement)) return Promise.resolve(true);
    return new Promise(resolve => {
      let unsubscribe = () => {};
      const finish = available => {
        clearTimeout(timer); unsubscribe(); signal?.removeEventListener('abort', abort);
        providerWaiters.delete(finish); resolve(available);
      };
      const abort = () => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      providerWaiters.add(finish);
      unsubscribe = bridgeEvents.on('provider-ready', () => { if (chooseCompatibleProvider(modelId, false, modelIdentity, adapters, null, privacy, offerId, settings, signedSettlement)) finish(true); });
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) finish(false);
    });
  };

  const chooseProvider = async (modelId, signal, modelIdentity, adapters, preferred = null, privacy = null, offerId = null, settings = undefined, signedSettlement = false) => {
    const deadline = Date.now() + REMOTE_GENERATION_TIMEOUT_MS;
    while (!closed && Date.now() < deadline) {
      signal?.throwIfAborted();
      const provider = chooseCompatibleProvider(modelId, false, modelIdentity, adapters, preferred, privacy, offerId, settings, signedSettlement);
      if (provider) {
        reservedProviders.add(provider.peerId);
        const selected = snapshotJson(provider);
        placementChoices.set(selected, placementChoices.get(provider));
        return selected;
      }
      if (!await waitForProvider(modelId, signal, deadline - Date.now(), modelIdentity, adapters, privacy, offerId, settings, signedSettlement)) break;
    }
    signal?.throwIfAborted();
    return null;
  };

  const checkComputerLink = (peerId, link) => {
    const key = link ? JSON.stringify(link) : null;
    if (!key) { computerLinks.delete(peerId); return; }
    if (computerLinks.get(peerId)?.key === key) return;
    const entry = { key, verified: null };
    computerLinks.set(peerId, entry);
    verifyComputerLink(link, policy.mesh.roomId).then(verified => {
      if (closed || !verified || computerLinks.get(peerId) !== entry) return;
      entry.verified = verified;
      emitSwarmState();
    }, () => {});
  };

  // The roles of a countersigned whole-model receipt (contracts/computer-records.js), beside it and unsigned: this
  // computer consumed, the provider key's computer (a verified link, else the key itself) provided. Null if unreadable.
  const receiptRoles = (receipt, providerPeerId) => {
    try {
      const linked = computerLinks.get(providerPeerId)?.verified, own = ports.computerIdentity?.()?.peerId;
      return operationRolesFromReceipt(receipt, { providerComputerId: linked?.participantId === receipt.provider ? linked.computerId : null,
        consumerComputerId: receipt.consumer === identityBundle?.peerId && isParticipantId(own) ? own : null, providerConnectionId: providerPeerId });
    } catch { return null; }
  };

  // A contributor connection links its key to the requester key of the same browser, when the host supplies it.
  const linkComputer = async () => {
    const computer = ports.computerIdentity?.() || null;
    computerLink = computer?.privateJwk && identityBundle && computer.peerId !== identityBundle.peerId
      ? await signComputerLink({ identity: computer, participantId: identityBundle.peerId, roomId: policy.mesh.roomId }).catch(() => null) : null;
  };

  const handlePeerAdvertisement = (remotePeerId, payload = {}) => {
    try { payload = snapshotJson(payload); } catch { return; }
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') return;
    if (!Number.isFinite(payload.updatedAt)) return;
    const link = payload.computerLink;
    delete payload.computerLink;
    delete payload.computerId;
    delete payload.participantId;
    delete payload.identityVerified;
    try {
      adapterSet(payload.adapterIdentities || []);
      if (payload.executionOffers !== undefined) payload.executionOffers = validateExecutionOffers(payload.executionOffers);
    } catch { return; }
    const next = swarmController.upsertPeer({
      ...payload,
      peerId: remotePeerId
    });
    if (next) {
      next.activity = payload.activity && ['idle', 'loading', 'ready', 'executing', 'stopping', 'failed'].includes(payload.activity.phase)
        ? { phase: payload.activity.phase, completed: Number.isSafeInteger(payload.activity.completed) ? payload.activity.completed : 0,
          failure: payload.activity.failure ? { message: 'Model preparation or execution failed on this computer.' } : null } : null;
      next.model = typeof payload.model === 'string' ? payload.model : null;
      next.readiness = ['loading', 'ready', 'executing', 'idle', 'failed', 'stopping'].includes(payload.readiness) ? payload.readiness : 'unavailable';
      next.preparation = next.readiness === 'loading' ? publicPreparationProgress(payload.preparation) : null;
      next.modelIdentity = payload.modelIdentity || null;
      if (payload.executionOffers !== undefined) next.executionOffers = payload.executionOffers;
      else delete next.executionOffers;
      if (payload.supportedOperations !== undefined) next.supportedOperations = supportedMeshOperations(payload.supportedOperations);
      else delete next.supportedOperations;
      next.hardware = publicProviderHardware(payload.hardware);
      next.reploidVersion = softwareVersion(payload.reploidVersion);
      next.adapterIdentities = payload.adapterIdentities || [];
      // A missing count is unknown, not zero. Placement still sends work only to a computer that reports a free slot.
      next.availableSlots = Number.isSafeInteger(payload.availableSlots) && payload.availableSlots >= 0 ? payload.availableSlots : null;
      next.queuedJobs = Number.isSafeInteger(payload.queuedJobs) && payload.queuedJobs > 0 ? payload.queuedJobs : 0;
      next.modelContract = payload.modelContract || null;
      next.identityProtocol = payload.identityProtocol === 1 ? 1 : null;
      next.admissionProtocol = payload.admissionProtocol === 2 ? 2 : null;
      next.settlementProtocol = payload.settlementProtocol === SETTLEMENT_PROTOCOL ? SETTLEMENT_PROTOCOL : null;
      next.deliveryProtocol = payload.deliveryProtocol === DELIVERY_PROTOCOL ? DELIVERY_PROTOCOL : null;
      next.deliveryProtocols = advertisedDeliveryProtocol(payload) === PATH_DELIVERY_PROTOCOL ? [...DELIVERY_PROTOCOLS] : null;
      const generationSettings = normalizeGenerationSettingsCapability(payload.generationSettings);
      if (generationSettings) next.generationSettings = generationSettings;
      else delete next.generationSettings;
      // This connection's offers as the canonical records (contracts/computer-records.js), derived from the fields
      // normalized above; a remote advertisement's own `offers` field is never read.
      // An advertisement from before readiness was advertised keeps its offer through the same reader.
      next.offers = [inferenceOfferFromAdvertisement(payload.readiness === undefined ? { ...next, readiness: undefined } : next,
        { connectionId: remotePeerId })].filter(Boolean);
    }
    if (next) {
      const connection = swarmTransport?.getPeerStates?.().find(peer => peer.id === remotePeerId);
      const previous = observedPeers.get(remotePeerId);
      const sameAttempt = (previous?.attemptId ?? null) === (connection?.attemptId ?? null);
      const ordered = !sameAttempt || !previous || (payload.observationSession === previous.observationSession
        && Number.isSafeInteger(payload.observationSequence) && Number.isSafeInteger(previous.observationSequence)
        ? payload.observationSequence > previous.observationSequence : payload.updatedAt >= previous.updatedAt);
      if (ordered && (!connection || !['disconnected', 'failed'].includes(connection.phase))) {
        observedPeers.set(remotePeerId, { ...snapshotJson(next), attemptId: connection?.attemptId || null,
          observationSession: payload.observationSession ?? null, observationSequence: payload.observationSequence ?? null });
      }
    }
    // Availability comes from an active inference offer, never from the advertised role.
    if (next?.offers.some(offer => offer.kind === 'inference' && isOfferActive(offer, Date.now()))) {
      bridgeEvents.emit('provider-ready', next);
    }
    if (next) checkComputerLink(remotePeerId, link);
    emitSwarmState();
    const channel = swarmTransport?.getPeerBinding?.(remotePeerId);
    const attemptId = swarmTransport?.getPeerStates?.().find(peer => peer.id === remotePeerId)?.attemptId ?? null;
    const identificationKey = JSON.stringify([attemptId, channel]);
    if (!closed && next?.identityProtocol === 1 && channel && peerIdentity
      && !peerIdentity.getVerified(remotePeerId) && identifying.size < computerPolicy.maxBackgroundProofs
      && identificationAttempts.get(remotePeerId) !== identificationKey) {
      identificationAttempts.set(remotePeerId, identificationKey);
      const pending = peerIdentity.observe(remotePeerId, lifetime.signal).catch(() => null);
      identifying.add(pending);
      pending.finally(() => identifying.delete(pending));
    }
  };

  // A request belongs to the connection it was admitted on. A frame on any other is not accepted, and the
  // request ends at once: the provider will not send its output there, so waiting could only time out.
  const onAdmittedConnection = (pending, peerId) => {
    if (!pending.admission || (pending.admission.channel && pending.admission.channel === canonicalConnection(peerId))) return true;
    remoteRequests.settle(pending, { error: new Error('The connection to this computer changed. The request ended and nothing further was accepted.'), cancel: true });
    return false;
  };

  // The recipient's acknowledgement of a frame. It counts only from that computer on the connection the
  // request was admitted on, and it settles nothing: it only stops re-sending of that stage.
  const handleRequestReceived = (remotePeerId, payload = {}) => {
    const pending = remoteRequests.get(payload?.requestId, remotePeerId);
    if (!pending?.delivery || !DELIVERY_STAGES.includes(payload.stage)
      || !pending.admission?.channel || pending.admission.channel !== canonicalConnection(remotePeerId)) return;
    pending.delivery.acknowledge(payload.stage, Number.isSafeInteger(payload.attempt) ? payload.attempt : null);
  };

  const handleGenerationUpdate = (remotePeerId, payload = {}) => {
    const pending = remoteRequests.get(payload.requestId, remotePeerId);
    if (!pending || pending.processing || pending.admission?.sent === false || !onAdmittedConnection(pending, remotePeerId)) return;
    // Output also shows the request arrived, even if its acknowledgement did not.
    pending.delivery?.acknowledge('request');
    const chunk = String(payload.chunk || '');
    try {
      if (chunk) { pending.streamed = true; pending.streamedText = (pending.streamedText ?? '') + chunk; pending.onUpdate?.(chunk); return; }
      if (payload.phase !== undefined) { observeGenerationPhase(pending, payload.phase); return; }
      // The provider's input token count, for a caller that asked for it: one positive count before
      // any text. A late, repeated or malformed observation is ignored and the stream is unaffected.
      const inputTokens = payload.usage?.inputTokens;
      if (typeof pending.onUsage !== 'function' || pending.streamed || pending.observedInputTokens !== undefined
        || !Number.isSafeInteger(inputTokens) || inputTokens <= 0) return;
      pending.observedInputTokens = inputTokens;
      pending.onUsage({ inputTokens });
    } catch (error) { remoteRequests.settle(pending, { error, cancel: true }); }
  };

  // The provider admitted the request from its details. Only now does the prompt leave this computer.
  const handleGenerationAdmitted = (remotePeerId, payload = {}) => {
    const pending = remoteRequests.get(payload?.requestId, remotePeerId);
    const admission = pending?.admission;
    if (!admission || admission.sent) return;
    if (payload.admissionProtocol !== 2 || payload.promptCommitment !== admission.commitment) {
      remoteRequests.settle(pending, { error: new Error('The provider admitted a different request. The prompt was not sent.'), cancel: true });
      return;
    }
    const release = () => {
      admission.sent = true;
      pending.delivery?.acknowledge('admit');
      try {
        if (!admission.send()) remoteRequests.settle(pending, { error: new Error('Failed to send swarm generation request') });
        else pending.delivery?.sent('request');
      } catch (error) { remoteRequests.settle(pending, { error, cancel: true }); }
    };
    if (!pending.settlement) return release();
    // The provider advertised that it signs the settlement records: the prompt leaves only after its signed
    // acceptance of exactly the terms it was sent verifies.
    if (admission.accepting) return;
    admission.accepting = true;
    pending.settlement.accept(payload.settlementAcceptance).then(() => {
      if (remoteRequests.get(pending.requestId, remotePeerId) === pending && !admission.sent) release();
    }, () => remoteRequests.settle(pending, { error: Object.assign(
      new Error('The provider did not sign an acceptance of the settlement terms. The prompt was not sent.'), { code: 'VERIFIABLE_CHARGE_UNAVAILABLE' }), cancel: true }));
  };

  const handleGenerationResult = async (remotePeerId, payload = {}) => {
    const pending = remoteRequests.get(payload.requestId, remotePeerId);
    if (!pending || pending.processing || pending.admission?.sent === false || !onAdmittedConnection(pending, remotePeerId)) return;
    pending.processing = true;
    pending.delivery?.acknowledge('request');
    const current = () => remoteRequests.get(pending.requestId, remotePeerId) === pending;
    try {
      payload = snapshotJson(payload);
      const response = payload.response && typeof payload.response === 'object'
        ? payload.response
        : { content: String(payload.content || ''), raw: String(payload.raw || payload.content || ''),
            model: payload.model || null, provider: payload.provider || null, timestamp: payload.timestamp || Date.now() };
      dropRequesterRecords(response);
      if (!matchesRequestedModel(response, modelBinding(pending.modelId, pending.modelIdentity))) {
        throw new Error('Remote response substituted the requested model');
      }
      if (JSON.stringify(response.adapterIdentities || []) !== JSON.stringify(pending.adapterIdentities)) {
        throw new Error('Remote response substituted the requested adapter');
      }
      // The caller was already told the provider's early input count. A completion or receipt that
      // reports another count is refused here, before anything is countersigned or settled.
      if (pending.observedInputTokens !== undefined
        && ((response.completion ?? response.evidence?.output?.completion)?.promptTokenCount !== pending.observedInputTokens
          || payload.receipt && payload.receipt.inputTokens !== pending.observedInputTokens)) {
        throw new Error('Provider input token count differs from its early observation');
      }
      // What the caller was shown is what it is charged for: a final text that differs from the text this provider
      // streamed is refused. So is a result the caller's own reading refuses (its completion metadata, its limits).
      // Both run before anything is countersigned or acknowledged, so an answer refused here is never charged.
      const acceptedByCaller = async () => {
        if (pending.streamedText !== undefined && response.content !== pending.streamedText) {
          throw new Error('Provider final answer differs from the text it streamed');
        }
        if (pending.acceptResult && await pending.acceptResult(snapshotJson(response)) === false) {
          throw new Error('The caller refused the provider result');
        }
      };
      if (payload.receipt) {
        const verified = await verifyReceipt(payload.receipt);
        if (!current()) return;
        if (!verified.valid || payload.receipt.jobHash !== `request:${pending.requestId}`
          || payload.receipt.consumer !== identityBundle?.peerId || payload.receipt.model !== response.model) {
          throw new Error('Remote receipt is invalid or does not bind this request');
        }
        // Every receipt version names the provider this request was admitted to. Version 1 does not tie the signing
        // key to that name (verifyReceipt), so this binding is what keeps another key's receipt from being accepted.
        if (!pending.providerIdentity || payload.receipt.provider !== pending.providerIdentity) {
          throw new Error('The receipt does not come from the admitted provider');
        }
        const bound = await expectedReceiptBinding(pending.settings, pending.settingsDigest, pending.modelIdentity);
        if (!current()) return;
        if (!receiptBindsRequest(payload.receipt, response, pending.settings, bound)) {
          throw new Error('Receipt does not bind the generation settings of this request');
        }
        if (!await resultHonoursSettings(response, pending.settings)) {
          throw new Error('Provider output violates the generation settings of this request');
        }
        if (!current()) return;
        if ([2, 3].includes(Number(payload.receipt.version)) && (!await matchesWholeModelReceipt(payload.receipt, pending.messages, response, bound))) {
          throw new Error('Measured receipt differs from the admitted request or provider output');
        }
        await acceptedByCaller();
        if (!current()) return;
        // The whole output arrived and matches the provider's measured receipt. For a request that signed settlement
        // terms, the provider's closing record of the same count must be acknowledged. A closing record that is
        // missing, late or commits to anything else fails the request here, whether or not the caller required a
        // verifiable charge: no countersignature leaves this computer, so nothing is charged, and the hold is released
        // as for any answer the requester never acknowledged (docs/settlement-replay.md, "Whole-model operations").
        if (pending.settlement && ![2, 3].includes(Number(payload.receipt.version))) {
          throw new Error('The provider signed settlement terms and sent no measured receipt. Nothing was countersigned or charged.');
        }
        // The countersignature is made first and held here, unsent, so that nothing has to be awaited between the
        // acknowledgment and the frame that carries both.
        const countersigned = await countersignReceipt(payload.receipt, identityBundle);
        if (!current()) return;
        // One step with no await in it: the receipt and the acknowledgment leave, and the request completes. A stop
        // either came before it, and then nothing is sent or acknowledged, or comes after it, and then the answer has
        // already completed and the stop changes nothing. The charge calls this at the moment it holds the
        // acknowledgment, and refuses a stop from then on (operation-envelope.js).
        let delivered = false;
        const deliver = acknowledgment => {
          if (delivered) return true;
          if (!current()) return false;
          delivered = true;
          swarmTransport.sendToPeer(remotePeerId, 'reploid:receipt', { receipt: countersigned, ...(acknowledgment ? { settlementAcknowledgment: acknowledgment } : {}) },
            pending.paths?.path ? { path: pending.paths.path } : undefined);
          response.executionReceipt = countersigned;
          response.operationRoles = receiptRoles(countersigned, remotePeerId);
          remoteRequests.settle(pending, { response });
          return true;
        };
        if (pending.settlement) {
          let acknowledgment;
          try {
            acknowledgment = await pending.settlement.acknowledge({ receipt: payload.settlement?.receipt, units: payload.receipt.outputTokens,
              outputDigest: payload.receipt.outputDigest, send: deliver });
          } catch (error) {
            // The request ended first (a stop, a timeout): nothing was sent and the acknowledgment was not kept.
            if (!current()) return;
            throw error;
          }
          deliver(acknowledgment);
        } else deliver(null);
        // Bookkeeping comes after the request has completed, so nothing can interrupt it between the acknowledgment
        // and the answer; a failure to save the count never changes the request.
        if (delivered) await updateConsumerReceiptCount().catch(() => {});
        return;
      } else if (policy.models.contract !== null || pending.settings || pending.settlement) {
        // A request with settings, or one that signed settlement terms, is accepted only with signed evidence.
        throw new Error('Remote execution receipt is missing');
      } else {
        await acceptedByCaller();
        if (!current()) return;
      }
      remoteRequests.settle(pending, { response });
    } catch (error) { remoteRequests.settle(pending, { error }); }
  };

  const handleGenerationError = async (remotePeerId, payload = {}) => {
    // The provider's closing record of an answer that did not complete, kept even when the request already ended here.
    const signed = payload?.settlement?.receipt ?? payload?.settlement?.fault;
    const ended = signed ? openCharges.get(`${remotePeerId}:${payload.requestId}`) : null;
    if (ended) await ended.close(signed).catch(() => {});
    const pending = remoteRequests.get(payload.requestId, remotePeerId);
    if (!pending || pending.processing || !onAdmittedConnection(pending, remotePeerId)) return;
    const error = new Error(String(payload.error || 'Remote generation failed'));
    if (payload?.code === 'CONTEXT_LENGTH_EXCEEDED') {
      error.code = 'CONTEXT_LENGTH_EXCEEDED';
      error.status = 400;
    }
    if (payload?.terminal && pending.providerIdentity && identityBundle) {
      try {
        const binding = {
          requestId: pending.requestId,
          provider: pending.providerIdentity,
          consumer: identityBundle.peerId,
          model: pending.modelId,
          modelIdentity: pending.modelIdentity,
          adapterIdentities: pending.adapterIdentities,
          inputDigest: await hashJson(pending.messages),
          ...(pending.settingsDigest ? { settingsDigest: pending.settingsDigest } : {}),
        };
        if (await verifyGenerationTerminal(payload.terminal, binding)) {
          error.generationTerminal = snapshotJson(payload.terminal);
        }
      } catch {
        // Invalid terminal proof is ignored; normal request error settlement proceeds.
      }
    }
    remoteRequests.settle(pending, { error });
  };

  // Whether `receipt` is the one this provider signed for a request it served: the same provider signature as the
  // result it sent, found among recent results or in the journal. Version 1 binds no key to the provider field, so a
  // receipt naming this provider proves nothing by itself.
  const servedReceipt = async (remotePeerId, receipt) => {
    const requestId = typeof receipt.jobHash === 'string' && receipt.jobHash.startsWith('request:') ? receipt.jobHash.slice('request:'.length) : null;
    if (!requestId || typeof receipt.providerSignature !== 'string') return false;
    const signedBy = outcome => outcome?.type === 'reploid:generation-result' && outcome.payload?.receipt?.providerSignature === receipt.providerSignature;
    if (signedBy(completed.get(`${remotePeerId}:${requestId}`))) return true;
    const journaled = await generationJournal.get({ provider: identityBundle.peerId, consumer: receipt.consumer, requestId }).catch(() => null);
    return signedBy(journaled?.outcome);
  };

  const handleReceipt = async (remotePeerId, payload = {}) => {
    if (!payload?.receipt || !identityBundle) return;
    const verification = await verifyReceipt(payload.receipt);
    if (!verification.valid || !verification.consumerValid) return;
    if (payload.receipt.provider !== identityBundle.peerId) return;
    // The requester's acknowledgment of this provider's closing record completes the provider's own copy of the
    // signed settlement records, which its host may keep.
    const chargeKey = typeof payload.receipt.jobHash === 'string' ? `${payload.receipt.consumer}:${payload.receipt.jobHash.slice('request:'.length)}` : null;
    const charge = chargeKey && payload.settlementAcknowledgment ? settlementCharges.get(chargeKey) : null;
    if (charge && await charge.acknowledged(snapshotJson(payload.settlementAcknowledgment))) {
      settlementCharges.delete(chargeKey);
      await keepSettlementRecords(charge);
    }
    // Only a receipt this provider issued for a request it served reaches the host and its contribution, and once.
    if (!await servedReceipt(remotePeerId, payload.receipt)) return;
    const servedKey = `${payload.receipt.consumer}:${payload.receipt.jobHash}`;
    if (countedReceipts.has(servedKey)) return;
    countedReceipts.add(servedKey);
    while (countedReceipts.size > policy.mesh.maxRetainedJobs) countedReceipts.delete(countedReceipts.values().next().value);
    await ports.onReceipt?.(snapshotJson(payload.receipt));
    await updateProviderContribution(payload.receipt);
  };

  const removeQueuedBucketEntry = entry => {
    const bucket = consumerBuckets.get(entry.consumer);
    if (!bucket) return;
    const queue = bucket.lanes.get(entry.laneKey);
    if (queue) {
      const index = queue.indexOf(entry);
      if (index >= 0) queue.splice(index, 1);
      if (!queue.length) {
        bucket.lanes.delete(entry.laneKey);
        const laneIndex = bucket.laneOrder.indexOf(entry.laneKey);
        if (laneIndex >= 0) bucket.laneOrder.splice(laneIndex, 1);
      }
    }
    if (!bucket.laneOrder.length) {
      consumerBuckets.delete(entry.consumer);
      const consumerIndex = consumerOrder.indexOf(entry.consumer);
      if (consumerIndex >= 0) consumerOrder.splice(consumerIndex, 1);
    }
  };

  const cancelQueuedInbound = (key, reason, notifyPeer = true) => {
    const entry = inboundQueued.get(key);
    if (!entry) return false;
    inboundQueued.delete(key);
    clearTimeout(entry.timer);
    removeQueuedBucketEntry(entry);
    entry.controller.abort(reason);
    if (notifyPeer && !closed) {
      swarmTransport?.sendToPeer(entry.remotePeerId, 'reploid:generation-error', {
        requestId: entry.requestId,
        error: reason?.message || 'Queued request cancelled'
      }, replyOn(key));
    }
    advertiseSelf();
    entry.resolve(false);
    return true;
  };

  const drainInboundQueue = () => {
    while (!closed && ready() && inbound.size < policy.mesh.maxInboundJobs && consumerOrder.length > 0) {
      const consumer = consumerOrder.shift();
      const bucket = consumerBuckets.get(consumer);
      if (!bucket || !bucket.laneOrder.length) {
        consumerBuckets.delete(consumer);
        continue;
      }
      const laneKey = bucket.laneOrder.shift();
      const queue = bucket.lanes.get(laneKey);
      if (!queue || !queue.length) {
        bucket.lanes.delete(laneKey);
        if (bucket.laneOrder.length) consumerOrder.push(consumer);
        else consumerBuckets.delete(consumer);
        continue;
      }
      const entry = queue.shift();
      if (queue.length) bucket.laneOrder.push(laneKey);
      else bucket.lanes.delete(laneKey);
      if (bucket.laneOrder.length) consumerOrder.push(consumer);
      else consumerBuckets.delete(consumer);
      inboundQueued.delete(entry.key);
      clearTimeout(entry.timer);
      inbound.set(entry.key, entry.controller);
      entry.resolve(true);
    }
  };

  /**
   * Drains the queue, and while requests still wait beside a free slot (this host is deferring, or not ready) looks again:
   * readiness is the host's to change, and it need not announce that it did.
   */
  const resumeInboundQueue = () => {
    drainInboundQueue();
    if (stalledQueueTimer || closed || !inboundQueued.size || inbound.size >= policy.mesh.maxInboundJobs) return;
    stalledQueueTimer = setTimeout(() => {
      stalledQueueTimer = null;
      const waiting = inboundQueued.size;
      resumeInboundQueue();
      if (inboundQueued.size !== waiting) advertiseSelf();
    }, STALLED_QUEUE_POLL_MS);
    stalledQueueTimer.unref?.();
  };

  const enqueueInboundSlot = (key, requestId, remotePeerId, consumer, contextId) => new Promise(resolve => {
    const laneKey = contextId || key;
    const entry = {
      key,
      requestId,
      remotePeerId,
      consumer,
      laneKey,
      controller: new AbortController(),
      resolve,
      timer: setTimeout(() => {
        cancelQueuedInbound(key, new Error('Remote job deadline exceeded'), true);
      }, policy.mesh.generationTimeoutMs)
    };
    let bucket = consumerBuckets.get(consumer);
    if (!bucket) {
      bucket = { laneOrder: [], lanes: new Map() };
      consumerBuckets.set(consumer, bucket);
      consumerOrder.push(consumer);
    }
    let queue = bucket.lanes.get(laneKey);
    if (!queue) {
      queue = [];
      bucket.lanes.set(laneKey, queue);
      bucket.laneOrder.push(laneKey);
    }
    queue.push(entry);
    inboundQueued.set(key, entry);
    resumeInboundQueue();
    advertiseSelf();
  });

  // Everything a provider decides about a request without reading its prompt. A request and its
  // admission both pass through here, so whatever is refused here is refused the same way before the
  // prompt is sent. Returns null once the request is dropped or refused.
  const inspectRequest = async (remotePeerId, payload) => {
    const requestId = String(payload.requestId || '').trim();
    const consumer = String(payload.consumer || remotePeerId).trim() || remotePeerId;
    const targetProvider = payload.provider ? String(payload.provider).trim() : null;
    const contextId = payload.contextId ?? null;
    if (contextId !== null && (typeof contextId !== 'string' || !contextId || contextId.length > 256)) return null;
    if (!requestId || requestId.length > 512) return null;
    let adapters;
    try { adapters = adapterSet(payload.adapterIdentities || []); } catch { return null; }
    if (targetProvider && targetProvider !== identityBundle.peerId && targetProvider !== swarmTransport.getPeerId?.()) return null;
    const refuse = error => { swarmTransport?.sendToPeer(remotePeerId, 'reploid:generation-error', { requestId, error }, replyOn(`${remotePeerId}:${requestId}`)); return null; };
    if (payload.admissionProtocol !== 2 || !payload.privacy || !payload.privacyBinding
      || !payload.offerId || !payload.consumer || !targetProvider || !digestValue(payload.modelIdentity)) {
      return refuse('Current execution policy and admission protocol required');
    }
    if (!peerIdentity || (peerIdentity.getVerified(remotePeerId) ?? await peerIdentity.verify(remotePeerId, lifetime.signal).catch(() => null)) !== consumer) {
      return refuse('Verified requester identity required');
    }
    const binding = currentModelBinding();
    if (!matchesRequestedModel(binding, payload) || !supportsAdapters(executionState(), adapters)) return refuse('Requested model is unavailable');
    if (policy.models.contract !== null && JSON.stringify(snapshotJson(payload.modelContract ?? null)) !== JSON.stringify(policy.models.contract)) return null;
    // Settings arrive canonical or the request is refused: a provider never repairs or defaults them.
    let settings;
    if (payload.settings !== undefined) {
      try {
        if (!isCanonicalGenerationSettings(payload.settings)) throw Error('Generation settings are not canonical');
        settings = normalizeGenerationSettings(payload.settings);
        assertSettingsSupported(settingsCapability(), settings);
      } catch (error) { return refuse(`Generation settings rejected: ${error.message}`); }
    }
    const checkPrivacy = async () => {
      const request = { privacy: payload.privacy, model: { id: binding.model, identity: binding.modelIdentity,
        adapters: adapters.map(identity => ({ identity })) } };
      const recipient = identityBundle.peerId;
      const currentOffers = currentExecutionOffers(binding.modelIdentity);
      const offer = eligibleExecutionOffers(request, currentOffers, [recipient]).find(item => item.id === payload.offerId);
      if (!offer) throw Error('Requested execution offer is unavailable');
      const expected = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [recipient], route: {
        schema: 'reploid.mesh-route/v1', providerId: recipient, offerId: offer.id, backend: offer.backend } }));
      if (!sameExecutionBinding(expected, payload.privacyBinding)) throw Error('Execution privacy binding changed');
      return expected;
    };
    let privacyBinding;
    try { privacyBinding = await checkPrivacy(); } catch { return refuse('Execution privacy binding rejected'); }
    return { requestId, consumer, contextId, adapters, binding, settings, checkPrivacy, privacyBinding, refuse, key: `${remotePeerId}:${requestId}` };
  };
  // What an admission binds: the request as sent, without the caller's text and without the admission fields.
  const canonicalConnection = peerId => {
    const binding = swarmTransport?.getPeerBinding?.(peerId);
    return binding ? JSON.stringify([binding.local, binding.remote, swarmTransport.getPeerStates?.().find(peer => peer.id === peerId)?.attemptId ?? null]) : null;
  };
  const admissionDigest = ({ messages: _messages, settings: _settings, admission: _admission, promptCommitment: _commitment, ...details }) => hashJson(details);
  const forgetAdmission = key => {
    admitting.delete(key);
    const entry = admitted.get(key);
    if (entry) { clearTimeout(entry.timer); admitted.delete(key); }
    return entry ?? null;
  };

  // A requester may ask for a decision before it sends the prompt. The message is the request without
  // its messages and settings, plus a salted commitment to them. Every check that does not read them runs
  // here, including the host's own decision, so a refusal reaches the requester before disclosure. The
  // requester has already checked its settings against this provider's advertisement.
  const handleGenerationAdmit = async (remotePeerId, payload = {}, _envelope = null, context = null) => {
    if (closed || !admitsBeforeDisclosure || !policy.mesh.executeJobs || !ready() || !swarmEnabled || !swarmTransport || !identityBundle) return;
    try { payload = snapshotJson(payload); } catch { return; }
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') return;
    // Delivery fields describe this frame, not the request: they are never decided on or digested.
    const delivery = readDelivery(payload); delete payload.delivery;
    let arrival = null;
    if (delivery) {
      const requestId = String(payload.requestId || '').trim();
      if (!requestId || requestId.length > 512) return;
      const key = `${remotePeerId}:${requestId}`;
      const path = delivery.protocol === PATH_DELIVERY_PROTOCOL ? arrivalPath(context) : 0;
      noteArrival(key, path);
      acknowledgeFrame(remotePeerId, requestId, 'admit', delivery, path);
      // A repeated question is answered from what this provider already decided, never decided twice.
      if (admitArrivals.has(key) || admitting.has(key) || validatingInbound.has(key) || inbound.has(key) || inboundQueued.has(key) || completed.has(key)) return;
      const entry = admitted.get(key);
      if (entry) {
        if (entry.commitment === payload.promptCommitment && entry.channel === canonicalConnection(remotePeerId)) {
          swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-admitted', { requestId, admissionProtocol: 2, promptCommitment: entry.commitment,
            ...(entry.settlement ? { settlementAcceptance: entry.settlement.acceptance } : {}) }, replyOn(key));
        }
        return;
      }
      arrival = key; admitArrivals.add(key);
    }
    try { await decideAdmission(remotePeerId, payload); }
    finally { if (arrival) admitArrivals.delete(arrival); }
  };
  const decideAdmission = async (remotePeerId, payload) => {
    const request = await inspectRequest(remotePeerId, payload);
    if (!request) return;
    const { requestId, key, refuse } = request;
    if (payload.messages !== undefined || payload.settings !== undefined || payload.admission !== undefined || !PROMPT_COMMITMENT.test(payload.promptCommitment || '')
      || admitted.has(key) || admitting.has(key) || inbound.has(key) || inboundQueued.has(key) || completed.has(key)) return void refuse('Execution admission rejected');
    if (admitted.size + admitting.size >= policy.mesh.maxPendingJobs
      || inbound.size >= policy.mesh.maxInboundJobs && inboundQueued.size >= policy.mesh.maxPendingJobs) return void refuse('Provider is busy');
    if (!payload.recoverable && await generationJournal.get({ provider: identityBundle.peerId, consumer: request.consumer, requestId })) {
      return void refuse('Previously admitted execution requires recovery');
    }
    let allowed = false, digest;
    const channel = canonicalConnection(remotePeerId);
    admitting.add(key);
    try {
      allowed = await ports.authorize({ action: 'mesh.admit', peerId: remotePeerId, request: snapshotJson(payload) }) === true
        && sameExecutionBinding(request.privacyBinding, await request.checkPrivacy());
      digest = await admissionDigest(payload);
    } catch { allowed = false; }
    // A cancellation that arrived while the host was deciding withdraws the question.
    if (!admitting.delete(key) || closed) return;
    if (!allowed || !channel || channel !== canonicalConnection(remotePeerId) || !ready() || !bindingAvailable(request.binding, request.adapters)) return void refuse('The provider declined this request. The prompt was not sent.');
    if (admitted.has(key) || inbound.has(key) || inboundQueued.has(key)) return;
    // The requester sent signed settlement terms: this provider signs its acceptance of exactly those terms, with
    // the account it is paid into, before the prompt is sent. Terms it cannot accept are refused here.
    let settlement = null;
    if (signsSettlement && payload.settlement !== undefined) {
      try {
        settlement = await acceptMeshOperationCharge({ signer: createAttemptEvidenceSigner({ identity: identityBundle }), settlement: payload.settlement,
          consumer: request.consumer, requestId, payoutAccount: await ports.settlementAccount(),
          planDigest: await wholeModelOperationPlanDigest({ operation: 'generate', modelId: request.binding.model, manifestDigest: request.binding.modelIdentity,
            recipient: identityBundle.peerId }) });
      } catch { return void refuse('The provider declined the settlement terms. The prompt was not sent.'); }
      if (closed || channel !== canonicalConnection(remotePeerId) || admitted.has(key) || inbound.has(key) || inboundQueued.has(key)) return;
      await keepSettlementRecords(settlement);
      if (closed || channel !== canonicalConnection(remotePeerId) || admitted.has(key) || inbound.has(key) || inboundQueued.has(key)) return;
    }
    const entry = { commitment: payload.promptCommitment, digest, channel, settlement,
      timer: setTimeout(() => { if (admitted.get(key) === entry) admitted.delete(key); }, policy.mesh.generationTimeoutMs) };
    admitted.set(key, entry);
    swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-admitted', { requestId, admissionProtocol: 2, promptCommitment: entry.commitment,
      ...(settlement ? { settlementAcceptance: settlement.acceptance } : {}) }, replyOn(key));
  };

  const validateDisclosedRequest = async (remotePeerId, payload, messages, signal) => {
    const request = await inspectRequest(remotePeerId, payload);
    if (!request || signal.aborted || closed) return;
    const { requestId, key, consumer, settings, binding, adapters } = request;
    // An admitted request must arrive exactly as admitted, with the prompt its commitment names. A request
    // that claims an admission this provider did not give, or skips one it did give, is refused.
    const admission = forgetAdmission(key);
    {
      let matches = false;
      try {
        matches = !!admission && admission.channel === canonicalConnection(remotePeerId) && admission.digest === await admissionDigest(payload)
          && admission.commitment === await promptCommitment(payload.admission?.salt, messages, payload.settings);
      } catch { matches = false; }
      if (!matches || admission.channel !== canonicalConnection(remotePeerId)) { request.refuse('Execution admission rejected'); return; }
    }
    // The digest is computed here from the received messages, settings and this provider's model.
    let settingsDigest = null;
    if (settings) {
      try { settingsDigest = await effectiveRequestDigest({ modelIdentity: binding.modelIdentity, adapterIdentities: adapters, messages, settings }); }
      catch (error) { request.refuse(`Generation settings rejected: ${error.message}`); return; }
    }
    if (signal.aborted || closed) return;
    // A replay cannot evade the durable fence by downgrading its protocol flag.
    const earlierAdmission = !payload.recoverable && await generationJournal.get({ provider: identityBundle.peerId, consumer, requestId });
    return { request, settingsDigest, earlierAdmission, channel: admission.channel, charged: admission.settlement ?? null };
  };

  const handleGenerationRequest = async (remotePeerId, payload = {}, _envelope = null, context = null) => {
    if (closed || !policy.mesh.executeJobs || !ready() || !swarmEnabled || !swarmTransport || !identityBundle) return;

    try { payload = snapshotJson(payload); } catch { return; }
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') return;
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    const requestId = String(payload.requestId || '').trim();
    if (!messages.length || !requestId || requestId.length > 512) return;
    const key = `${remotePeerId}:${requestId}`;
    const delivery = readDelivery(payload); delete payload.delivery;
    if (delivery) {
      const repeated = validatingInbound.has(key) || inbound.has(key) || inboundQueued.has(key) || completed.has(key);
      const path = delivery.protocol === PATH_DELIVERY_PROTOCOL ? arrivalPath(context) : 0;
      if (repeated || admitted.has(key)) noteArrival(key, path);
      // Only an admitted request, or a repeat of one already received, is acknowledged.
      if (repeated || admitted.has(key)) acknowledgeFrame(remotePeerId, requestId, 'request', delivery, path);
      // A repeat of a request already received is dropped here: it runs and is charged once.
      if (repeated) return;
    }
    if (validatingInbound.has(key) || inbound.has(key) || inboundQueued.has(key)) return;
    if (validatingInbound.size >= policy.mesh.maxInboundJobs + policy.mesh.maxPendingJobs) {
      swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-error', { requestId, error: 'Provider is busy' }, replyOn(key));
      return;
    }
    // A requester can leave while the provider hashes its commitment or reads its journal.
    // Keep the request reachable from cancellation until its execution or queue slot takes over.
    const validation = new AbortController();
    validatingInbound.set(key, validation);
    const inspection = validateDisclosedRequest(remotePeerId, payload, messages, validation.signal);
    inboundSettlements.add(inspection);
    let checked;
    try { checked = await inspection; }
    finally {
      validatingInbound.delete(key);
      inboundSettlements.delete(inspection);
    }
    if (!checked || validation.signal.aborted) return;
    const { request, settingsDigest, earlierAdmission, channel, charged } = checked;
    // Conversation output leaves only on the connection this request was admitted on. If that connection
    // is gone the output is withheld, and a recoverable answer stays in the journal for a verified query.
    // Its output stays on one path once it starts, so its updates arrive in order: the newest path a frame
    // of this request had arrived on when the first output left.
    let outputPath;
    const sendOutput = (type, body) => {
      if (canonicalConnection(remotePeerId) !== channel) return false;
      outputPath ??= replyOn(key);
      return swarmTransport?.sendToPeer(remotePeerId, type, body, outputPath);
    };
    const { consumer, contextId, adapters, binding, settings, checkPrivacy, privacyBinding } = request;
    if (closed || !ready() || !bindingAvailable(binding, adapters)) return;
    if (earlierAdmission) {
      swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-error', { requestId, error: 'Previously admitted execution requires recovery' }, replyOn(key));
      return;
    }
    if (!payload.recoverable && completed.has(key)) {
      const previous = completed.get(key);
      sendOutput(previous.type, previous.payload);
      return;
    }
    if (inbound.has(key) || inboundQueued.has(key)) return;

    let controller;
    if (inbound.size < policy.mesh.maxInboundJobs && inboundQueued.size === 0) {
      controller = new AbortController();
      inbound.set(key, controller);
    } else if (inboundQueued.size >= policy.mesh.maxPendingJobs) {
      swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-error', { requestId, error: 'Provider is busy' }, replyOn(key));
      return;
    } else {
      const acquired = await enqueueInboundSlot(key, requestId, remotePeerId, consumer, contextId);
      if (!acquired) return;
      controller = inbound.get(key);
      if (!controller) return;
    }

    let finishSettlement;
    const settlement = new Promise(resolve => { finishSettlement = resolve; });
    inboundSettlements.add(settlement);
    const deadline = setTimeout(() => controller.abort(new Error('Remote job deadline exceeded')), policy.mesh.generationTimeoutMs);

    let recoveryBinding = null, claimedRecovery = false, retainedResult = false;
    try {
      if (closed) return;
      if (!ready() || !bindingAvailable(binding, adapters)) {
        swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-error', {
          requestId, error: 'Provider execution binding changed during authorization'
        }, replyOn(key));
        return;
      }
      controller.signal.throwIfAborted();
      // An asserted consumer string cannot select somebody else's decoder memory.
      // The proof made on this exact connection is enough; getVerified is empty once its certificates or attempt change.
      const verifiedConsumer = (contextId || payload.recoverable === true)
        ? peerIdentity.getVerified(remotePeerId) ?? await peerIdentity.verify(remotePeerId, controller.signal) : null;
      if (contextId && (!verifiedConsumer || verifiedConsumer !== consumer)) throw Error('Generation context consumer identity changed');
      const contextOwner = contextId ? verifiedConsumer : null;
      if (payload.recoverable === true) {
        if (verifiedConsumer !== consumer) throw Error('Generation consumer identity changed');
        recoveryBinding = { requestId, provider: identityBundle.peerId, consumer, model: binding.model,
          modelIdentity: binding.modelIdentity, adapterIdentities: adapters, inputDigest: await hashJson(messages),
          ...(settingsDigest ? { settingsDigest } : {}) };
        const existing = await generationJournal.get(recoveryBinding);
        if (existing) {
          if (JSON.stringify(existing.binding) !== JSON.stringify(recoveryBinding)) throw Error('Generation replay binding changed');
          if (existing.outcome) sendOutput(existing.outcome.type, existing.outcome.payload);
          else swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-error', { requestId, error: 'Execution unresolved; query recovery without repeating it' }, replyOn(key));
          return;
        }
      }
      controller.signal.throwIfAborted();
      if (await ports.authorize({ action: 'mesh.execute', peerId: remotePeerId, request: snapshotJson(payload) }) !== true) return;
      if (!sameExecutionBinding(privacyBinding, await checkPrivacy())) throw Error('Execution privacy binding changed during authorization');
      if (recoveryBinding) {
        claimedRecovery = await generationJournal.claim(recoveryBinding);
        if (!claimedRecovery) {
          const previous = await generationJournal.get(recoveryBinding);
          if (JSON.stringify(previous?.binding) !== JSON.stringify(recoveryBinding)) throw Error('Generation replay binding changed');
          if (previous?.outcome) sendOutput(previous.outcome.type, previous.outcome.payload);
          else swarmTransport.sendToPeer(remotePeerId, 'reploid:generation-error', { requestId, error: 'Execution unresolved; query recovery without repeating it' }, replyOn(key));
          return;
        }
      }
      if (closed) return;
      if (!ready() || !bindingAvailable(binding, adapters)) {
        throw new Error('Provider execution binding changed during authorization');
      }
      controller.signal.throwIfAborted();
      advertiseSelf();
      let streamed = false, usageSent = false;
      const response = await generateBound(messages, (chunk) => {
        streamed = true;
        if (closed || controller.signal.aborted) return;
        sendOutput('reploid:generation-update', { requestId, chunk });
      }, { signal: controller.signal, adapterIdentities: adapters, requestId, consumer, contextOwner, contextId, privacyBinding, privacy: assertAvailableExecutionPolicy(requestExecutionPolicy({ privacy: payload.privacy })),
        ...(settings ? { settings } : {}),
        // The host's own prompt token count, sent at most once and only before any text. An update
        // without `chunk` is ignored by a requester that predates it, so nothing asks for it.
        onUsage: usage => {
          const inputTokens = usage?.inputTokens;
          if (streamed || usageSent || closed || controller.signal.aborted || !Number.isSafeInteger(inputTokens) || inputTokens <= 0) return;
          usageSent = true;
          sendOutput('reploid:generation-update', { requestId, usage: { inputTokens } });
        },
        onPhase: createPhaseSender(sendOutput, requestId, () => closed || controller.signal.aborted) }, binding);
      controller.signal.throwIfAborted();
      // With settings, the receipt signs the digest and the constraint the host reports it applied.
      const measured = await measureWholeModelReceipt(messages, response, settings
        ? { settingsDigest, constraintIdentity: response.constraintIdentity ?? null } : undefined);
      if (settings) {
        if (!measured) throw new Error('Generation settings require a measured completion');
        if (settings.maxOutputTokens !== null && measured.outputTokens > settings.maxOutputTokens) {
          throw new Error('Execution exceeded the admitted output limit');
        }
      }

      const receipt = await signReceiptDraft(
        await createReceiptDraft({
          provider: identityBundle.peerId,
          consumer,
          jobHash: `request:${requestId}`,
          model: response.model,
          inputTokens: 0,
          outputTokens: 0,
          status: 'unmetered',
          ...measured
        }),
        identityBundle
      );
      controller.signal.throwIfAborted();
      if (closed) return;

      // The closing record of a charged request: the measured output tokens and the output's digest, the same
      // values the execution receipt signs. An unmeasured completion closes as failed and claims nothing.
      const closing = charged ? await charged.close(measured
        ? { units: measured.outputTokens, outputDigest: measured.outputDigest, stopReason: measured.stopReason, promptUnits: measured.inputTokens }
        : { failed: true }) : null;
      if (charged) {
        await keepSettlementRecords(charged);
        settlementCharges.set(`${consumer}:${requestId}`, charged);
        while (settlementCharges.size > policy.mesh.maxRetainedJobs) settlementCharges.delete(settlementCharges.keys().next().value);
      }
      const result = { requestId, response, receipt, ...(closing ? { settlement: { receipt: closing } } : {}) };
      if (recoveryBinding) {
        await generationJournal.finish(recoveryBinding, { type: 'reploid:generation-result', payload: result });
        retainedResult = true;
      }
      completed.set(key, { type: 'reploid:generation-result', payload: result });
      sendOutput('reploid:generation-result', result);
    } catch (error) {
      const payload = {
        requestId,
        error: error?.message || String(error),
        ...(error?.code === 'CONTEXT_LENGTH_EXCEEDED' ? { code: 'CONTEXT_LENGTH_EXCEEDED' } : {})
      };
      // Who ended the answer, decided once: the requester did when it sent a cancellation or its connection went away
      // (a closed tab sends no frame). Everything signed below uses this one answer, so a requester's leaving is never
      // signed as this provider failing (docs/settlement-replay.md, "What an unfinished whole-model answer settles").
      const ending = controller.signal.aborted ? controller.signal.reason : null;
      const endedByRequester = ending?.code === REQUESTER_CANCELLED || ending?.code === REQUESTER_DISCONNECTED;
      if (claimedRecovery && !retainedResult && typeof ports.settleGeneration === 'function') {
        try {
          // A rejected promise alone cannot prove GPU cleanup. The owning host
          // must confirm reset/disposal before this terminal record is signed.
          if (await ports.settleGeneration() === true) {
            payload.terminal = await signGenerationTerminal(recoveryBinding, endedByRequester ? 'cancelled' : 'failed', identityBundle);
            await generationJournal.finish(recoveryBinding, { type: 'reploid:generation-error', payload });
            await ports.onGenerationTerminal?.(snapshotJson(payload.terminal));
          }
        } catch { /* No terminal proof: retain the admission fence and uncertainty. */ }
      }
      // What the provider signs for an answer that did not complete. When the requester ended it (a stop, or its
      // connection going away), a close that claims no output. When the provider itself failed, its stage fault: it is
      // owed nothing and nobody waits for a close. A provider that dies signs neither (docs/settlement-replay.md).
      if (charged) {
        try { payload.settlement = endedByRequester ? { receipt: await charged.close({ failed: true }) } : { fault: await charged.fault() }; }
        catch { /* The request ends without it. */ }
        await keepSettlementRecords(charged);
      }
      if (!closed) {
        completed.set(key, { type: 'reploid:generation-error', payload });
        sendOutput('reploid:generation-error', payload);
      }
    } finally {
      while (completed.size > policy.mesh.maxRetainedJobs) completed.delete(completed.keys().next().value);
      clearTimeout(deadline);
      inbound.delete(key);
      resumeInboundQueue();
      inboundSettlements.delete(settlement);
      finishSettlement();
      advertiseSelf();
    }
  };

  const initialize = async () => {
    if (closed) throw new Error('Mesh is closed');
    if (swarmEnabled && await ports.authorize({ action: 'mesh.connect', roomId: policy.mesh.roomId }) !== true) {
      throw new Error('Host denied mesh connection');
    }
    if (identityBundle && (!swarmEnabled || swarmInitialized)) {
      return getSwarmSnapshot();
    }
    if (swarmInitPromise) return swarmInitPromise;

    swarmInitPromise = (async () => {
      identityBundle = await ports.identity.ensure({
        instanceId,
        swarmEnabled,
        hasInference: ready(),
        forceNew: pendingFreshIdentity
      });
      pendingFreshIdentity = false;
      await linkComputer();

      if (!swarmEnabled) {
        return getSwarmSnapshot();
      }

      if (!swarmTransport) {
        swarmTransport = ports.createTransport();
      }

      if (!swarmHandlersRegistered) {
        peerIdentity = createMeshPeerIdentity({ transport: swarmTransport, getIdentity: () => identityBundle,
          roomId: policy.mesh.roomId, timeoutMs: REMOTE_GENERATION_TIMEOUT_MS, maxPending: policy.mesh.maxPendingJobs,
          onVerified: () => { if (!closed) { bridgeEvents.emit('provider-ready', {}); emitSwarmState(); } } });
        recovery = createGenerationRecovery({ transport: swarmTransport, getIdentity: () => identityBundle,
          verifyPeer: (peer, signal) => peerIdentity.verify(peer, signal), journal: generationJournal,
          timeoutMs: REMOTE_GENERATION_TIMEOUT_MS, maxPending: policy.mesh.maxPendingJobs });
        swarmTransport.onMessage('reploid:peer-advertisement', handlePeerAdvertisement);
        swarmTransport.onMessage('reploid:generation-request', handleGenerationRequest);
        swarmTransport.onMessage('reploid:generation-admit', handleGenerationAdmit);
        swarmTransport.onMessage('reploid:generation-admitted', handleGenerationAdmitted);
        swarmTransport.onMessage('reploid:request-received', handleRequestReceived);
        swarmTransport.onMessage('reploid:generation-update', handleGenerationUpdate);
        swarmTransport.onMessage('reploid:generation-result', handleGenerationResult);
        swarmTransport.onMessage('reploid:generation-error', handleGenerationError);
        swarmTransport.onMessage('reploid:generation-cancel', (peerId, payload = {}) => {
          const key = `${peerId}:${String(payload.requestId || '')}`;
          const reason = requesterEnded(REQUESTER_CANCELLED, 'Requester stopped this job');
          forgetAdmission(key);
          validatingInbound.get(key)?.abort(reason);
          if (!cancelQueuedInbound(key, reason, true)) inbound.get(key)?.abort(reason);
        });
        swarmTransport.onMessage('reploid:receipt', (peer, payload) => {
          if (closed) return;
          const pending = handleReceipt(peer, payload);
          receiptSettlements.add(pending);
          pending.then(() => receiptSettlements.delete(pending), () => receiptSettlements.delete(pending));
          return pending;
        });

        subscriptions.push(eventBus.on('swarm:peer-connected', () => {
          advertiseSelf();
          emitSwarmState();
        }, 'self-bridge'));
        subscriptions.push(eventBus.on('swarm:peer-joined', () => {
          advertiseSelf();
          emitSwarmState();
        }, 'self-bridge'));
        const retirePeer = ({ peerId }) => {
          peerIdentity?.retirePeer(peerId);
          swarmController.removePeer(peerId);
          observedPeers.delete(peerId);
          computerLinks.delete(peerId);
          identificationAttempts.delete(peerId);
          unresponsivePeers.delete(peerId);
          remoteRequests.retirePeer(peerId);
          for (const key of [...admitted.keys(), ...admitting]) if (key.startsWith(`${peerId}:`)) forgetAdmission(key);
          const gone = () => requesterEnded(REQUESTER_DISCONNECTED, 'Requester disconnected');
          for (const [key, controller] of validatingInbound) if (key.startsWith(`${peerId}:`)) controller.abort(gone());
          for (const key of [...inboundQueued.keys()]) if (key.startsWith(`${peerId}:`)) cancelQueuedInbound(key, gone(), false);
          for (const [key, controller] of inbound) if (key.startsWith(`${peerId}:`)) controller.abort(gone());
          emitSwarmState();
        };
        subscriptions.push(eventBus.on('swarm:peer-left', retirePeer, 'self-bridge'));
        subscriptions.push(eventBus.on('swarm:peer-disconnected', retirePeer, 'self-bridge'));
        // Ends only the requests waiting on this computer. Its signed work is not reinterpreted, and it is told to stop.
        subscriptions.push(eventBus.on('swarm:peer-unresponsive', ({ peerId }) => {
          unresponsivePeers.add(peerId);
          remoteRequests.retirePeer(peerId, { cancel: true });
          emitSwarmState();
        }, 'self-bridge'));
        subscriptions.push(eventBus.on('swarm:peer-responsive', ({ peerId }) => {
          unresponsivePeers.delete(peerId);
          emitSwarmState();
        }, 'self-bridge'));
        subscriptions.push(eventBus.on('swarm:state-change', () => {
          emitSwarmState();
        }, 'self-bridge'));
        subscriptions.push(eventBus.on('swarm:peer-progress', emitSwarmState, 'self-bridge'));
        swarmHandlersRegistered = true;
      }

      swarmInitialized = await swarmTransport.init();
      if (swarmInitialized) {
        advertiseSelf();
      }

      return emitSwarmState();
    })().finally(() => {
      swarmInitPromise = null;
    });

    return swarmInitPromise;
  };

  const rotateIdentity = async (input = {}) => {
    if (!identityBundle) {
      await initialize();
    }

    identityBundle = await ports.identity.rotate({
      ...input,
      instanceId,
      retireLegacy: input.retireLegacy !== false
    });
    await linkComputer();
    await syncIdentityDocument();
    if (swarmEnabled && swarmInitialized) {
      advertiseSelf();
    }
    return emitSwarmState();
  };


  /**
   * `settlement` (optional, remote execution only) is the caller's port for the signed records of a charged request:
   * `open({ requestId, recipientIdentity, modelId, modelIdentity, planDigest })` returns the requester's charge
   * (openMeshOperationCharge) once the host has approved the disclosure, or null for none; `required: true` sends only
   * to a provider that advertises it signs those records and refuses, before anything is held or sent, when none does.
   * `acceptResult(response)` (optional, remote execution only) is the caller's own check of a completed answer. It runs
   * before the provider's receipt is countersigned or its close acknowledged; throwing or returning false fails the
   * request with nothing countersigned, so a caller never refuses an answer it has already been charged for.
   */
  const recipientUnavailable = identity => Object.assign(new Error(`The computer that started this answer (${identity}) is not available. Nothing was sent. Start a fresh search to use another computer.`),
    { code: 'PINNED_RECIPIENT_UNAVAILABLE', recipientIdentity: identity });
  /** The provider whose identity, proven on its current connection, is `identity`; never another computer. */
  const pinnedProvider = async (provider, identity, pick, signal) => {
    if (typeof identity !== 'string' || !identity || !peerIdentity) throw recipientUnavailable(identity);
    const passed = [];
    try {
      for (let passes = 0; provider?.peerId && passes < 8; passes++) {
        let proven = peerIdentity.getVerified(provider.peerId);
        if (!proven && provider.identityProtocol === 1) {
          try { proven = await peerIdentity.verify(provider.peerId, signal); } catch { proven = null; }
        }
        signal?.throwIfAborted();
        if (proven === identity) return provider;
        // Held as reserved while choosing again, so the same other computer is not offered twice.
        passed.push(provider.peerId);
        const others = compatibleProviders(provider.model, true, provider.modelIdentity || null).filter(peer => !reservedProviders.has(peer.peerId));
        if (!others.length) break;
        provider = await pick();
      }
      if (provider?.peerId) reservedProviders.delete(provider.peerId);
      throw recipientUnavailable(identity);
    } finally {
      for (const peerId of passed) reservedProviders.delete(peerId);
    }
  };

  const generate = async (messages, onUpdate, { signal, modelId, modelIdentity = null, adapterIdentities = [], requestContext = null, privacy = null, offerId = null, settings = undefined, onUsage = undefined, onPhase = undefined, settlement = null, acceptResult = undefined, onDelivery = undefined, requiredRecipient = null } = {}) => {
    if (closed) throw new Error('Mesh is closed');
    privacy = assertAvailableExecutionPolicy(privacy === null && modelConfig
      ? createExecutionPolicy() : requestExecutionPolicy({ privacy }));
    signal?.throwIfAborted();
    messages = snapshotJson(messages);
    settings = normalizeGenerationSettings(settings);
    requestContext = snapshotJson(requestContext);
    const contextId = requestContext?.contextId ?? null;
    if (contextId !== null && (typeof contextId !== 'string' || !contextId || contextId.length > 256)) throw Error('Invalid generation context ID');
    adapterIdentities = adapterSet(adapterIdentities);
    if (modelConfig) {
      const binding = currentModelBinding();
      if (!ready() || !matchesRequestedModel(binding, modelBinding(modelId, modelIdentity))) {
        throw new Error('Requested model is unavailable');
      }
      if (!supportsAdapters(executionState(), adapterIdentities)) throw new Error('Requested adapter is unavailable');
      assertSettingsSupported(settingsCapability(), settings);
      return generateBound(messages, onUpdate, { signal, adapterIdentities, contextOwner: 'local', contextId, privacy,
        ...(typeof onPhase === 'function' ? { onPhase } : {}),
        ...(settings ? { settings } : {}) }, binding);
    }

    if (!swarmEnabled) {
      throw new Error('No model selected');
    }

    if (privacy.placement === 'local-only') throw new Error('Local-only privacy excludes mesh execution');
    await initialize();
    const affinityKey = contextId ? JSON.stringify([contextId, modelId, modelIdentity, adapterIdentities]) : null;
    // Providers serve this model but none advertises these settings: refuse now, from the advertisements
    // and naming what the default choice lacks, instead of waiting for a provider that enforces them.
    if (settings && !chooseCompatibleProvider(modelId, true, modelIdentity, adapterIdentities, null, privacy, offerId, settings)) {
      const unsupporting = chooseCompatibleProvider(modelId, true, modelIdentity, adapterIdentities, null, privacy, offerId);
      if (unsupporting) assertSettingsSupported(unsupporting.generationSettings, settings);
    }
    // A verifiable charge is required and providers serve this model, but none signs the records: refuse now.
    const signedSettlement = settlement?.required === true;
    if (signedSettlement && !chooseCompatibleProvider(modelId, true, modelIdentity, adapterIdentities, null, privacy, offerId, settings, true)
      && chooseCompatibleProvider(modelId, true, modelIdentity, adapterIdentities, null, privacy, offerId, settings)) {
      throw Object.assign(new Error('No computer serving this model signs a verifiable charge. Nothing was held or sent.'), { code: 'VERIFIABLE_CHARGE_UNAVAILABLE' });
    }
    // Computers serve this model and every one has proven its identity, but the request may not be sent to any of them
    // (its named recipients exclude them all, or no offer satisfies its policy): refuse now instead of waiting the
    // whole generation timeout for a recipient that is not connected. While an identity is still unproven the
    // request waits as before; nothing is disclosed either way.
    if (peerIdentity && !chooseCompatibleProvider(modelId, true, modelIdentity, adapterIdentities, null, privacy, offerId, settings, signedSettlement)) {
      const serving = compatibleProviders(modelId, true, modelIdentity, adapterIdentities, null, null, settings, signedSettlement);
      if (serving.length && serving.every(peer => peerIdentity.getVerified(peer.peerId))) {
        const named = [...new Set(serving.map(peer => peerIdentity.getVerified(peer.peerId)))];
        throw Object.assign(new Error(`No computer serving this model may receive this request: ${named.join(', ')} `
          + `${named.length === 1 ? 'is' : 'are'} not among the recipients its execution policy allows, and none of those is connected and serving it.`
          + ' Nothing was held or sent.'), { code: 'NO_PERMITTED_PROVIDER', providerIdentities: named });
      }
    }
    const pick = () => chooseProvider(modelId, signal, modelIdentity, adapterIdentities, requiredRecipient || contextProviders.get(affinityKey), privacy, offerId, settings, signedSettlement);
    let provider = await pick();
    // A request pinned to one verified computer (a recovered answer that may carry its original sources) goes only to
    // that identity, on whichever connection it now uses. Others are asked only to prove who they are, which
    // discloses nothing; if the identity is not serving, the request fails here with nothing sent.
    if (requiredRecipient) provider = await pinnedProvider(provider, requiredRecipient, pick, signal);
    // With a block list, a candidate whose identity is not yet known is asked to prove it before it is
    // chosen; one that proves to be blocked is passed over for the next. Nothing is disclosed meanwhile.
    for (let passes = 0; passes < 8 && provider?.peerId && peerIdentity && provider.identityProtocol === 1
      && blockedComputers().size > 0 && !peerIdentity.getVerified(provider.peerId); passes++) {
      let proven;
      try { proven = await peerIdentity.verify(provider.peerId, signal); }
      catch { break; } // Dispatch below repeats the proof and reports its failure.
      if (!blockedComputers().has(proven)) break;
      reservedProviders.delete(provider.peerId);
      provider = await pick();
    }
    if (!provider?.peerId || !swarmTransport || !identityBundle) {
      // An adapter request never falls back to the base model or another adapter.
      throw new Error(adapterIdentities.length ? 'No contributor serves the requested adapter. The base model was not used.'
        : 'No remote host slot available');
    }

    // Bind automatic selection to the selected advertisement, not an open-ended request.
    modelId ||= provider.model;
    modelIdentity ||= provider.modelIdentity || null;
    try {
      if (remoteRequests.size >= policy.mesh.maxPendingJobs) throw new Error('Pending remote job limit exceeded');
      // Refused from the chosen provider's own advertisement, before identity proof or any disclosure.
      assertSettingsSupported(provider.generationSettings, settings);
      const settingsDigest = settings ? await effectiveRequestDigest({ modelIdentity, adapterIdentities, messages, settings }) : null;
      const connectionBinding = JSON.stringify(swarmTransport.getPeerBinding?.(provider.peerId) || null);
      // A proof already made on this exact connection (same certificates and attempt) stands; getVerified
      // returns nothing once either changes. Proving again would only add a round trip before dispatch.
      const recipientIdentity = provider.identityProtocol === 1
        ? peerIdentity.getVerified(provider.peerId) ?? await peerIdentity.verify(provider.peerId, signal) : null;
      // A blocked identity can return on a new connection before it is recognised. The proof above is
      // the first moment it is known, and nothing has been disclosed yet.
      if (isBlockedProvider(provider.peerId) || recipientIdentity && blockedComputers().has(recipientIdentity)) {
        throw new Error('The available computer is blocked on this device. Nothing was sent. Retry to use another computer.');
      }
      if (!recipientIdentity) throw Error('Verified provider identity required; nothing was sent');
      const privacyRequest = { model: { id: modelId, identity: modelIdentity, adapters: adapterIdentities.map(identity => ({ identity })) }, privacy };
      const selectedOffer = eligibleExecutionOffers(privacyRequest, provider.executionOffers ?? [], [recipientIdentity])
        .filter(offer => !offerId || offer.id === offerId).sort((a, b) => a.id.localeCompare(b.id))[0];
      if (!selectedOffer) throw Error('Selected execution offer is unavailable');
      const privacyBinding = await bindExecutionRoute(privacyRequest, plaintextExecutionRoute(privacyRequest, {
        recipients: [recipientIdentity], route: { schema: 'reploid.mesh-route/v1', providerId: recipientIdentity,
          offerId: selectedOffer.id, backend: selectedOffer.backend } }));
      const requestId = utils.generateId('swarmreq');
      const salt = admissionSalt();
      const admission = { salt, commitment: await promptCommitment(salt, messages, settings ? snapshotJson(settings) : null), sent: false, send: null };
      const requestPayload = {
        requestId, consumer: identityBundle.peerId, provider: provider.peerId,
        ...(contextId && provider.identityProtocol === 1 ? { contextId } : {}),
        model: modelId || provider.model || null, modelIdentity, adapterIdentities,
        modelContract: policy.models.contract, admissionProtocol: 2, privacy, privacyBinding, offerId: selectedOffer.id, messages, ...(requestContext?.recoverable === true ? { recoverable: true } : {}),
        ...(settings ? { settings: snapshotJson(settings) } : {}),
        admission: { salt: admission.salt }
      };
      if (Number.isSafeInteger(policy.webrtc?.maxMessageBytes) && policy.webrtc.maxMessageBytes > 0
        && new TextEncoder().encode(JSON.stringify(requestPayload)).byteLength > policy.webrtc.maxMessageBytes) {
        throw new Error(`Conversation exceeds transport payload limit (${policy.webrtc.maxMessageBytes} bytes)`);
      }
      if (await ports.authorize({ action: 'mesh.dispatch', peerId: provider.peerId, modelId, modelIdentity, messages: snapshotJson(messages),
        requestId, recipientIdentity, privacyBinding, offerId: selectedOffer?.id ?? null, adapterIdentities: [...adapterIdentities], requestContext: snapshotJson(requestContext),
        placement: snapshotJson(placementChoices.get(provider) ?? null), ...(settings ? { settings: snapshotJson(settings) } : {}),
        // The provider will be asked to admit exactly this commitment before the prompt is sent, so a host
        // that reserves credit for the request can bind the same value.
        admission: { schema: 'reploid.generation-admission/v2', promptCommitment: admission.commitment } }) !== true) {
        throw new Error('Host denied remote prompt disclosure');
      }
      signal?.throwIfAborted();
      if (closed) throw new Error('Mesh is closed');
      /** True when the chosen provider is no longer the one approved, or (unless `slotsAside`) has no free slot. */
      const recipientChanged = (slotsAside = false) => {
        const currentProvider = swarmController.listPeers().find(peer => peer.peerId === provider.peerId);
        return !currentProvider || currentProvider.admissionProtocol !== 2 || currentProvider.identityProtocol !== 1
        || peerIdentity?.getVerified(provider.peerId) !== recipientIdentity
        || currentProvider.readiness !== 'ready' || (!slotsAside && !(currentProvider.availableSlots > 0))
        || JSON.stringify(swarmTransport.getPeerBinding?.(provider.peerId) || null) !== connectionBinding
        || currentProvider.model !== provider.model || currentProvider.modelIdentity !== provider.modelIdentity
        || !supportsAdapters(currentProvider, adapterIdentities)
        || JSON.stringify(currentProvider.executionOffers ?? null) !== JSON.stringify(provider.executionOffers ?? null)
        || JSON.stringify(snapshotJson(currentProvider.generationSettings ?? null)) !== JSON.stringify(snapshotJson(provider.generationSettings ?? null));
      };
      const verifyCurrentRecipient = () => {
        if (recipientChanged()) throw new Error('Selected contributor is no longer ready; retry requires new placement');
      };
      // Two requesters can choose the same provider at once; the first takes its last slot before the second
      // dispatches. Nothing has been disclosed and the approved provider is otherwise unchanged, so wait for that same
      // provider to free a slot, for at most BUSY_RECIPIENT_WAIT_MS, instead of failing. No other computer is chosen.
      for (const until = Date.now() + BUSY_RECIPIENT_WAIT_MS; recipientChanged() && !recipientChanged(true) && Date.now() < until;) {
        await new Promise(resolve => setTimeout(resolve, BUSY_RECIPIENT_POLL_MS));
        signal?.throwIfAborted();
        if (closed) throw new Error('Mesh is closed');
      }
      verifyCurrentRecipient();
      // The host approved and holds the cost. The requester's signed terms and charge binding travel with the
      // admission question, so the provider signs its acceptance before the prompt is sent. Only a provider that
      // advertises the records is sent them; any other receives exactly the request it always did.
      const charge = typeof settlement?.open === 'function' && provider.settlementProtocol === SETTLEMENT_PROTOCOL
        ? await settlement.open({ requestId, recipientIdentity, modelId, modelIdentity,
          planDigest: await wholeModelOperationPlanDigest({ operation: 'generate', modelId, manifestDigest: modelIdentity, recipient: recipientIdentity }) }) ?? null
        : null;
      signal?.throwIfAborted();
      if (charge) requestPayload.settlement = { terms: snapshotJson(charge.terms), charge: snapshotJson(charge.charge) };
      admission.channel = canonicalConnection(provider.peerId);
      const { messages: _messages, settings: _settings, admission: _admission, ...details } = requestPayload;
      const admitPayload = { ...details, promptCommitment: admission.commitment };
      const frame = (payload, attempt) => delivery ? { ...payload, delivery: { protocol: delivery.protocol, attempt } } : payload;
      // Re-sends go to this provider only, on the connection the request was admitted on, and only while it
      // is still the computer proven above. Anything else ends the attempt through the existing checks;
      // choosing another computer still needs an explicit Retry and its own approval.
      const sameRecipient = () => !closed && !signal?.aborted && canonicalConnection(provider.peerId) === admission.channel
        && peerIdentity?.getVerified(provider.peerId) === recipientIdentity
        && JSON.stringify(swarmTransport.getPeerBinding?.(provider.peerId) || null) === connectionBinding;
      // Only a provider that advertises the delivery protocol acknowledges frames and ignores repeats.
      // An older provider is never sent a frame twice. Protocol 2 also needs this side's transport to open
      // fresh paths; it changes the path of a re-send on the same connection, never its recipient.
      const deliveryProtocol = advertisedDeliveryProtocol(provider) === PATH_DELIVERY_PROTOCOL && swarmTransport.supportsFreshPaths?.() === true
        && typeof swarmTransport.openFreshPath === 'function' && typeof swarmTransport.restartPath === 'function'
        ? PATH_DELIVERY_PROTOCOL : provider.deliveryProtocol === DELIVERY_PROTOCOL ? DELIVERY_PROTOCOL : null;
      const known = freshPaths.get(provider.peerId);
      const paths = deliveryProtocol === PATH_DELIVERY_PROTOCOL ? createPathRecovery({ transport: swarmTransport, peerId: provider.peerId,
        ackTimeoutMs: policy.mesh.requestAckTimeoutMs,
        restartTimeoutMs: Math.min(policy.webrtc.connectTimeoutMs, Math.max(5000, 4 * policy.mesh.requestAckTimeoutMs)),
        // A path opened for an earlier request to this provider is reused only on the same connection.
        initialPath: known?.channel === admission.channel ? known.path : 0,
        getIceState: () => swarmTransport.getPeerStates?.().find(peer => peer.id === provider.peerId)?.iceState ?? null,
        onPath: path => { freshPaths.delete(provider.peerId); freshPaths.set(provider.peerId, { channel: admission.channel, path });
          while (freshPaths.size > policy.mesh.maxRetainedJobs) freshPaths.delete(freshPaths.keys().next().value); } }) : null;
      const onPath = path => path ? { path } : undefined;
      const sendStage = (stage, attempt, path) => sameRecipient() && swarmTransport.sendToPeer(provider.peerId,
        stage === 'admit' ? 'reploid:generation-admit' : 'reploid:generation-request',
        frame(stage === 'admit' ? admitPayload : requestPayload, attempt), onPath(path)) === true;
      const delivery = deliveryProtocol ? createRequestDelivery({ protocol: deliveryProtocol,
        ackTimeoutMs: policy.mesh.requestAckTimeoutMs, maxResends: policy.mesh.maxRequestResends,
        // Same-recipient recovery of this one attempt; the caller shows it as reconnecting, never as a new attempt.
        ...(typeof onDelivery === 'function' ? { onRecovery: state => { if (sameRecipient()) onDelivery(state); } } : {}),
        resend: (stage, attempt) => paths ? paths.recover(delivery, stage, attempt, path => sendStage(stage, attempt, path))
          : sendStage(stage, attempt, 0) }) : null;
      if (paths) swarmTransport.allowPathRecovery?.(provider.peerId);
      const result = await remoteRequests.start({ requestId, modelId, modelIdentity, adapterIdentities,
        providerPeerId: provider.peerId, providerIdentity: recipientIdentity, messages, onUpdate, signal,
        ...(typeof onUsage === 'function' ? { onUsage } : {}),
        ...(typeof onPhase === 'function' ? { onPhase } : {}),
        ...(typeof acceptResult === 'function' ? { acceptResult } : {}),
        ...(settings ? { settings, settingsDigest } : {}), admission, ...(charge ? { settlement: charge } : {}),
        ...(delivery ? { delivery } : {}), ...(paths ? { paths } : {}) }, () => {
        if (charge) {
          const chargeKey = `${provider.peerId}:${requestId}`;
          openCharges.set(chargeKey, charge);
          while (openCharges.size > policy.mesh.maxRetainedJobs) openCharges.delete(openCharges.keys().next().value);
        }
        admission.send = () => {
          signal?.throwIfAborted();
          verifyCurrentRecipient();
          return swarmTransport.sendToPeer(provider.peerId, 'reploid:generation-request', frame(requestPayload, 1), onPath(paths?.path));
        };
        const sent = swarmTransport.sendToPeer(provider.peerId, 'reploid:generation-admit', frame(admitPayload, 1), onPath(paths?.path));
        if (sent) delivery?.sent('admit');
        return sent;
      });
      if (affinityKey) {
        contextProviders.delete(affinityKey);
        contextProviders.set(affinityKey, recipientIdentity || provider.peerId);
        while (contextProviders.size > policy.mesh.maxRetainedJobs) contextProviders.delete(contextProviders.keys().next().value);
      }
      return result;
    } finally {
      reservedProviders.delete(provider.peerId);
      emitSwarmState();
    }
  };

  const recoverGeneration = async (reference, messages, signal, { settings = undefined, acceptResult = undefined } = {}) => {
    await initialize(); signal?.throwIfAborted();
    reference = snapshotJson(reference); messages = snapshotJson(messages);
    settings = normalizeGenerationSettings(settings);
    if (!reference?.requestId || !reference.providerIdentity || !reference.providerId) throw Error('Bound recovery reference required');
    const adapters = adapterSet(reference.adapterIdentities);
    const settingsDigest = settings ? await effectiveRequestDigest({ modelIdentity: reference.modelIdentity,
      adapterIdentities: adapters, messages, settings }) : null;
    const binding = { requestId: reference.requestId, provider: reference.providerIdentity, consumer: identityBundle.peerId,
      model: reference.modelId, modelIdentity: reference.modelIdentity, adapterIdentities: adapters,
      inputDigest: await hashJson(messages), ...(settingsDigest ? { settingsDigest } : {}) };
    const outcome = await recovery.read(reference, signal);
    signal?.throwIfAborted();
    if (closed) throw Error('Mesh closed during recovery');
    if (!outcome) return { status: 'unresolved' };
    const payload = outcome.payload;
    if (payload?.requestId !== reference.requestId) throw Error('Recovery request identity changed');
    if (outcome.type === 'reploid:generation-error') {
      if (!await verifyGenerationTerminal(payload.terminal, binding)) throw Error('Unverified recovery cleanup');
      return { status: payload.terminal.status, terminal: payload.terminal };
    }
    const response = dropRequesterRecords(payload.response), receipt = payload.receipt;
    const verified = receipt && await verifyReceipt(receipt);
    const bound = await expectedReceiptBinding(settings, settingsDigest, reference.modelIdentity);
    if (outcome.type !== 'reploid:generation-result' || receipt?.version !== (settings ? 3 : 2) || !verified?.providerValid
      || !receiptBindsRequest(receipt, response, settings, bound)
      || !await resultHonoursSettings(response, settings)
      || !matchesRequestedModel(response, modelBinding(binding.model, binding.modelIdentity))
      || receipt.provider !== binding.provider || receipt.consumer !== binding.consumer || receipt.model !== binding.model
      || receipt.jobHash !== `request:${binding.requestId}` || receipt.modelIdentity !== binding.modelIdentity
      || JSON.stringify(receipt.adapterIdentities) !== JSON.stringify(binding.adapterIdentities)
      || !await matchesWholeModelReceipt(receipt, messages, response, bound)) throw Error('Unverified recovered completion');
    // The caller's own check of the answer, before anything is countersigned, as for a delivered one.
    if (typeof acceptResult === 'function' && await acceptResult(snapshotJson(response)) === false) throw Error('The caller refused the recovered result');
    // A recovered answer of a request that signed settlement terms is acknowledged as a delivered one is, before
    // any countersignature leaves this computer. When this requester no longer holds that request's charge (it restarted since), it
    // cannot acknowledge the provider's close, so it countersigns nothing and the hold is released unclaimed.
    const charge = [...openCharges].find(([key]) => key.endsWith(`:${reference.requestId}`))?.[1] ?? null;
    if (!charge && payload.settlement?.receipt) throw Error('Recovered completion signed settlement records this requester no longer holds; nothing was countersigned or charged');
    const countersigned = await countersignReceipt(receipt, identityBundle);
    signal?.throwIfAborted();
    if (closed) throw Error('Mesh closed during recovery');
    // As for a delivered answer: the acknowledgment is held and the frame leaves in one step, or neither happens.
    let delivered = false;
    const deliver = acknowledgment => {
      if (delivered) return true;
      if (signal?.aborted || closed) return false;
      delivered = true;
      swarmTransport.sendToPeer(reference.providerId, 'reploid:receipt', { receipt: countersigned,
        ...(acknowledgment ? { settlementAcknowledgment: acknowledgment } : {}) });
      return true;
    };
    if (charge) {
      let acknowledgment;
      try {
        acknowledgment = await charge.acknowledge({ receipt: payload.settlement?.receipt, units: receipt.outputTokens,
          outputDigest: receipt.outputDigest, send: deliver });
      } catch (error) {
        signal?.throwIfAborted();
        if (closed) throw Error('Mesh closed during recovery');
        throw error;
      }
      deliver(acknowledgment);
    } else deliver(null);
    signal?.throwIfAborted();
    if (closed) throw Error('Mesh closed during recovery');
    response.executionReceipt = countersigned;
    response.operationRoles = receiptRoles(countersigned, reference.providerId);
    return { status: 'completed', response };
  };

  const close = () => {
    if (closing) return closing;
    // Withdraw admission immediately; cancellation is a request, not settlement.
    closed = true;
    closing = Promise.resolve().then(async () => {
      lifetime.abort(new Error('Mesh closed'));
      clearTimeout(stalledQueueTimer);
      peerIdentity?.close();
      const recoveryClose = recovery?.close();
      for (const finish of providerWaiters) finish(false);
      remoteRequests.close();
      for (const key of [...inboundQueued.keys()]) cancelQueuedInbound(key, new Error('Mesh closed'), false);
      for (const key of [...admitted.keys()]) forgetAdmission(key);
      for (const controller of validatingInbound.values()) controller.abort(new Error('Mesh closed'));
      for (const controller of inbound.values()) controller.abort(new Error('Mesh closed'));
      for (const unsubscribe of subscriptions.splice(0)) unsubscribe?.();
      swarmTransport?.disconnect();
      // Keep every close caller waiting while an admitted executor drains, even
      // when its cancellation port cannot interrupt the current GPU operation.
      await Promise.all([recoveryClose, ...identifying, ...inboundSettlements, ...receiptSettlements, ...[...executions].map(pending => pending.catch(() => {})),
        ...(swarmInitPromise ? [swarmInitPromise.catch(() => {})] : [])]);
      completed.clear();
      identificationAttempts.clear();
      swarmTransport?.disconnect();
    });
    return closing;
  };
  return Object.freeze({ connect: initialize, initialize, generate, recoverGeneration, rotateIdentity, getSwarmSnapshot,
    getInboundWork: () => inbound.size + inboundQueued.size + validatingInbound.size + admitting.size + admitArrivals.size + admitted.size + inboundSettlements.size,
    identifyComputer: (peerId, options = {}) => {
      if (closed || !peerIdentity) throw new Error('Peer identity verification is unavailable');
      return identifyComputer(peerId, { ...options,
        hardware: swarmController.listPeers().find(peer => peer.peerId === peerId)?.hardware,
        verifyPeer: (id, signal) => peerIdentity.verify(id, signal) });
    },
    getVerifiedPeerIdentity: peerId => peerIdentity?.getVerified(peerId) ?? null,
    verifyPeerIdentity: (peerId, signal) => {
      if (closed || !peerIdentity) throw new Error('Peer identity verification is unavailable');
      return peerIdentity.verify(peerId, signal);
    },
    refreshAdvertisement: () => { resumeInboundQueue(); advertiseSelf(); return emitSwarmState(); },
    hasAvailableProvider(modelId, { modelIdentity = null, peerId = null, recipientIds = null, adapterIdentities = [], includeBusy = true } = {}) {
      if (closed) return false;
      return compatibleProviders(modelId, includeBusy, modelIdentity, adapterIdentities).some(peer => {
        if (peerId !== null && peer.peerId !== peerId) return false;
        if (recipientIds === null) return true;
        const identity = peerIdentity?.getVerified(peer.peerId);
        return !!identity && recipientIds.includes(identity);
      });
    }, close, on: bridgeEvents.on });
}
