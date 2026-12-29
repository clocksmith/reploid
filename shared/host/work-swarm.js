import { createContributorReleaseCheck } from '../config/model-release.js';
import { storageEventAffectsKey } from '../instance.js';
/** Explicit compatibility text swarm, separate from admitted signed Pack operations. */
import { createContributorIdentity } from './contributor-identity.js';
import { operationObserverEvidence } from '../../packages/reploid/src/mesh/jobs/index.js';
import { createPeerGenerationMesh, createAutomaticPartitions, createWebAccessNetwork } from '../../packages/reploid/src/mesh/index.js';
import {
  bootstrapIntroductions,
  createSwarmTransport,
  createRoomIntroductionAdmission,
  ownerPairingRoomId,
  ownerPairingRoomMarker
} from '../../packages/reploid/src/transport/index.js';
import swarmBootstrap from '../config/swarm-bootstrap.json' with { type: 'json' };
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createEnrolledRtcConfigProvider } from '../pool/enrolled-rtc-config.js';
import { createLegacyNetworkOptions } from '../capabilities/communication/library-adapter.js';
import { isSwarmRefused, resolveSwarmSignalingUrl } from '../capabilities/communication/swarm-join-policy.js';
import { ensureIdentityBundle, saveIdentityBundle, rotateIdentityBundle } from '../identity.js';
import Utils from '../core/utils.js';
import EventBus from '../infrastructure/event-bus.js';
import { LOCAL_DOPPLER_MODELS, findCatalogModel } from '../config/doppler-local-models.js';
import profile from '../config/work-profile.json' with { type: 'json' };
import { engine } from '../engine/browser.js';
import { createWorkResidentProvider } from '../providers/work-resident-provider.js';
import { openGovernedChatAdapters } from './governed-chat-adapters.js';
import { createModelAdapterResolver as createWorkAdapterResolver, selectModelAdapters as selectWorkAdapters } from '../../packages/reploid/src/adapters/resident.js';
import { releasedPartitionCatalog } from './partition-release.js';
import { createWorkCapabilityDiscovery, localCapabilitySelectors } from './work-capability-discovery.js';
import { GENERATION_SETTINGS_CAPABILITY } from '../../packages/reploid/src/execution/index.js';
import { requirePeerAnswerText } from './work-peer-result.js';
import { createWorkModelFiles, getFileContributionLimits } from './work-model-files.js';
import { loadWorkPartition } from './work-partitions.js';
import { createAttemptEvidenceSigner } from '../../packages/reploid/src/settlement/index.js';
import { snapshotWorkOrderedParticipation, bindWorkOrderedParticipation } from './work-partition-plan.js';
import { createWorkPartitionNetworks } from './work-partition-networks.js';
import { createReadinessRecorder, createReadinessRecordStore } from '../../packages/reploid/src/measurement/index.js';
import partitionPolicy from '../config/partition-policy.json' with { type: 'json' };
import { createContributionHistory } from './contribution-history.js';
import { connectionAssistance as assistanceRecord, inferenceOffer, isConnectionId, isDigest, offersOfPeer, weightSupplyOffer } from '../../packages/reploid/src/contracts/computer-records.js';
import { createHostWeightSupply, openWeightSupplyRecords } from './weight-supply-host.js';
import { automaticSharingModel, modelDownloadKey } from './model-selection.js';
import { readNetworkChoice, NETWORK_CHOICES } from './network-choices.js';
import { claimBrowserComputer, ensureBrowserComputerIdentity, isCreditedModel, openBrowserFleetProvider,
  readBrowserEnrollment } from './fleet-browser-computer.js';

const PRODUCER_COMPUTE_CHOICE = NETWORK_CHOICES.answerRequests.storageKey, PRODUCER_FILES_CHOICE = NETWORK_CHOICES.shareModelFiles.storageKey;

function roomSignalingUrl(signalingUrl, location, join) {
  const url = new URL(signalingUrl || swarmBootstrap.signalingUrl);
  // The initial public join already appended these routing fields to the default endpoint.
  const endpoint = new URL(url);
  endpoint.searchParams.delete('scope');
  endpoint.searchParams.delete('roomId');
  if (join.scope === 'private' && location?.href && endpoint.href === swarmBootstrap.signalingUrl) {
    return resolveSwarmSignalingUrl({ location, policy: swarmBootstrap, join });
  }
  url.searchParams.set('scope', join.scope);
  url.searchParams.set('roomId', join.roomId);
  return url.href;
}

// A remembered room must respect both a page opt-out and a saved pause on load.
function initiallyPaused(storage, eventTarget) {
  const location = eventTarget?.location;
  return !readNetworkChoice(storage, NETWORK_CHOICES.publicNetwork)
    || Boolean(location?.href && isSwarmRefused({ location }));
}

/** Storage key of this browser's readiness records. Its value is a reploid.capacity-utilization-input/v1
 * document (bounded, latest copy per span or admission) that scripts/capacity-utilization.js reads as is;
 * `exportReadiness()` returns the same document. Records stay on this computer. */
export const READINESS_RECORDS_KEY = 'REPLOID_READINESS_RECORDS';

/** `participantIdentity` (async () => signing identity | null) supplies the persistent identity this host
 * registered for its account (host/credits/browser.js); requests, custody certificates and charged
 * attempts then carry that registered participant. Without it, or when it resolves null, each
 * connection keeps its own identity as before.
 * `openPeerOffers` ({ storage, roomId, getTransport, onChange }) adds an app's own exchange with connected computers to
 * this connection; Poolday's Work passes its candidate tools (apps/poolday/host/work-peer-offers.js). */
export const REQUESTER_INSTANCE_ID = 'work-swarm:requester';

export function createWorkSwarm({ storage, eventTarget = globalThis.window, openPeerOffers = null, onChange = () => {}, service = engine.wholeModel(), networkOptions = createLegacyNetworkOptions,
  createModelFiles = createWorkModelFiles, createPartitions = createAutomaticPartitions, rankProviders = null, canonical = null, ordered = null, participantIdentity = null, webWorker = null, getBlockedComputers = () => [],
  openWeightRecords = openWeightSupplyRecords }) {
  ordered = snapshotWorkOrderedParticipation(ordered, canonical, LOCAL_DOPPLER_MODELS);
  canonical = canonical ? Object.freeze({ runtime: canonical.runtime, meshId: canonical.meshId,
    participantId: canonical.participantId, participantEpoch: canonical.participantEpoch, coordinatorEpoch: canonical.coordinatorEpoch }) : null;
  const utils = Utils.factory({}), eventBus = EventBus.factory({ Utils: utils });
  const options = networkOptions({ Utils: utils, EventBus: eventBus }, { enabled: true });
  let activeOptions = options;
  const isEnrolled = participantId => !options.enrolledRelay || options.enrolledRelay.participants.has(participantId);
  function resolveRoomOptions(roomId) {
    if (!roomId || roomId === options.config.value.mesh.roomId) return options;
    if (options.enrolledRelay) throw new Error('Enrolled bootstrap cannot switch rooms');
    if (!ownerPairingRoomId(roomId)) throw new Error('Invalid desktop room hint');
    const isPublic = roomId === swarmBootstrap.publicRoomId;
    const scope = isPublic ? 'public' : 'private';
    const signalingUrl = roomSignalingUrl(options.config.value.webrtc?.signalingUrl, eventTarget?.location, { scope, roomId });
    const nextConfig = resolveConfig({
      overrides: {
        ...options.config.value,
        mesh: { ...options.config.value.mesh, roomId },
        webrtc: { ...options.config.value.webrtc, signalingUrl, broadcastRoomId: roomId }
      }
    });
    return {
      ...options,
      introductionBootstrap: isPublic ? options.introductionBootstrap : undefined,
      config: nextConfig,
      discoveryScope: scope,
      getRoomCredentials() {
        if (isPublic) return { roomId, token: swarmBootstrap.publicJoinMarker };
        const storedToken = storage?.getItem?.(`REPLOID_SWARM_TOKEN:${roomId}`);
        return { roomId, token: storedToken || ownerPairingRoomMarker(roomId) };
      }
    };
  }
  /** Options for the account service's room, where credited requests arrive; null where this page cannot change rooms. */
  function creditRoomOptions(enrollment) {
    if (options.enrolledRelay) return null;
    const { roomId, roomToken, signalingUrl } = enrollment.network;
    const endpoint = new URL(signalingUrl);
    endpoint.searchParams.set('scope', 'private');
    endpoint.searchParams.set('roomId', roomId);
    const config = resolveConfig({ overrides: { ...options.config.value, mesh: { ...options.config.value.mesh, roomId },
      webrtc: { ...options.config.value.webrtc, signalingUrl: endpoint.href, broadcastRoomId: roomId } } });
    return { ...options, introductionBootstrap: undefined, introductions: undefined, config, discoveryScope: 'private',
      getRoomCredentials: () => ({ roomId, token: roomToken }) };
  }
  let consumer = null, supplier = null, closed = false, sharing = false, stopping = false, connecting = false, error = '';
  let connection = null, introductionAssistance = readNetworkChoice(storage, NETWORK_CHOICES.helpPeersConnect);
  // Connection, introductions, cached compute, and cached file sharing are opt-out by default.
  // Contribution only shares cached models and shards. The automatic-download setting belongs to chat acquisition.
  let computeEnabled = readNetworkChoice(storage, NETWORK_CHOICES.answerRequests);
  let filesEnabled = readNetworkChoice(storage, NETWORK_CHOICES.shareModelFiles);
  // The credited contributor (fleet-browser-computer.js): a second connection for the model this tab already serves,
  // in the account service's room. It is off until the person enrolls this browser and turns earning on.
  let earningEnabled = readNetworkChoice(storage, NETWORK_CHOICES.earnServiceCredits);
  let creditSupplier = null, creditProvider = null, creditOpening = null, creditEpoch = 0;
  let creditContribution = { phase: 'off', error: '' };
  // One loaded model serves both connections, so a request on one is refused while the other is answering.
  let answering = false, servingModel = null;
  let cachedSharing = null, cachedModels = [], startingFileDownload = false, fileEpoch = 0;
  // This session's weight supply (weight-supply-host.js), built per connection over its file exchange; its saved state
  // (IndexedDB) carries the approval and held pieces across reconnects and reloads. Joining never builds an offer.
  let weightSupply = null, weightRecords = null;

  let disconnecting = null, sharingConnection = null, generation = 0, paused = initiallyPaused(storage, eventTarget);
  let automaticAllowed = options.autoConnect !== false;
  const requests = new Map(), cleanupDebt = new Set(), contributionDebt = new Set(), closingOwners = new WeakMap(), settledOwners = new WeakSet();
  const closeOwner = owner => {
    if (!owner || settledOwners.has(owner)) return Promise.resolve();
    if (closingOwners.has(owner)) return closingOwners.get(owner);
    cleanupDebt.add(owner);
    const pending = Promise.resolve().then(() => owner.close()).then(() => {
      cleanupDebt.delete(owner); settledOwners.add(owner);
    }).finally(() => closingOwners.delete(owner));
    closingOwners.set(owner, pending); return pending;
  };
  const closeContributionOwners = async owners => {
    for (const owner of owners) if (owner) contributionDebt.add(owner);
    const results = await Promise.allSettled([...contributionDebt].map(owner => closeOwner(owner)
      .then(() => contributionDebt.delete(owner))));
    const failures = results.filter(row => row.status === 'rejected').map(row => row.reason);
    if (failures.length) throw new AggregateError(failures, 'Contribution cleanup remains unsettled');
  };
  let partitionNetworks = null;
  let bootstrapRecovery = null;
  let consumerTransport = null, supplierTransport = null, discovery = null, webNetwork = null;
  const capabilityPublications = new WeakMap();
  const blocked = id => (getBlockedComputers() || []).includes(id);
  function capabilities(model = null, execution = null) {
    if (closed || paused) return [];
    return localCapabilitySelectors(LOCAL_DOPPLER_MODELS, { supplierModel: model,
      ready: !stopping && computeEnabled && sharing && contributor === execution && execution?.getState().ready === true,
      stage: !model && !stopping && computeEnabled && partitionMesh?.getState?.(), files: !model && filesEnabled && modelFiles?.getState?.(),
      searchService: !model && webWorker && (webWorker.isAvailable?.() ?? true) ? webWorker.service : null });
  }
  function refreshCapabilities(transport) {
    const publication = transport && capabilityPublications.get(transport);
    const directory = transport?.getIntroductions?.();
    if (!publication || !directory?.refreshCapabilities) return;
    const summary = JSON.stringify(publication.read());
    if (summary === publication.last) return;
    publication.last = summary;
    directory.refreshCapabilities().catch(() => { if (publication.last === summary) publication.last = null; });
  }
  // Readiness spans and admissions of the stages this connection's partition owner prepares.
  const readinessStore = typeof storage?.getItem === 'function' && typeof storage.setItem === 'function'
    ? createReadinessRecordStore({ storage, key: READINESS_RECORDS_KEY }) : null;
  let readiness = null, readinessTimer = null;
  // Readiness ends at once; admissions settled by the owners' close are recorded until the returned finish.
  const retireReadiness = reason => {
    const recorder = readiness; readiness = null;
    clearInterval(readinessTimer); readinessTimer = null;
    recorder?.end(reason);
    return () => { recorder?.close(reason); readinessStore?.flush(); };
  };
  let modelFiles = null, partitionMesh = null, consumerIdentity = null, partitionRequester = null;
  const partitionListeners = new Set();
  // A route through a computer blocked on this computer is neither offered nor used for this user's requests.
  const routeBlocked = model => {
    const blocked = new Set(getBlockedComputers() || []);
    if (!blocked.size || !model?.partition) return false;
    const stages = model.partition.route?.stages || [];
    return [model.partition.participantA, model.partition.participantB,
      ...stages.flatMap(stage => [stage.participantId, stage.transportId])].some(id => id && blocked.has(id));
  };
  const partitions = Object.freeze({
    getModels: () => (partitionMesh?.getModels() || []).filter(model => !routeBlocked(model)),
    // The authenticated swarm identity this connection's partition owner binds into requester disclosure.
    requesterIdentity: () => partitionMesh ? partitionRequester : null,
    subscribe(listener) { partitionListeners.add(listener); listener(this.getModels()); return () => partitionListeners.delete(listener); },
    generate(request, controls) {
      if (!partitionMesh) throw new Error('Partition discovery is unavailable');
      if (routeBlocked(request?.model)) throw new Error('A computer on this route is blocked on this computer. Nothing was sent.');
      return partitionMesh.generate(request, controls);
    }
  });
  let connectionFailure = null, retainedConnections = [];
  let contributor = null, stoppingContribution = null, contributionEpoch = 0, contributionKey = null;
  let contribution = { phase: 'idle', completed: 0, modelId: null, modelIdentity: null, progress: null };
  const contributionHistory = createContributionHistory({ storage });
  // Whether this browser ever chose to offer compute or files: a stored choice exists only after the person decided.
  const contributionChosen = () => [PRODUCER_COMPUTE_CHOICE, PRODUCER_FILES_CHOICE].some(key => (storage?.getItem?.(key) ?? null) !== null);
  // Preferences default on, but an empty cache is not an offer. A stored off choice remains visible as paused.
  // Consuming never depends on either contribution preference.
  const COMPUTE_READINESS = { loading: 'preparing', connecting: 'preparing', ready: 'ready', executing: 'ready', stopping: 'stopping', failed: 'failed' };
  const stored = key => storage?.getItem?.(key) ?? null;
  const ownConnection = snapshot => (isConnectionId(snapshot?.peerId) ? snapshot.peerId : null);
  const localOffers = () => {
    const offers = [];
    if (contribution.modelId || stored(PRODUCER_COMPUTE_CHOICE) === 'false') {
      const stage = contribution.partition === true, index = contribution.descriptor?.index;
      offers.push(inferenceOffer({ connectionId: ownConnection(supplier?.getSwarmSnapshot()), paused: !computeEnabled,
        readiness: stopping ? 'stopping' : (computeEnabled && sharing && COMPUTE_READINESS[contribution.phase]) || 'unavailable',
        modelId: contribution.modelId || null, modelIdentities: isDigest(contribution.modelIdentity) ? [contribution.modelIdentity] : [],
        execution: stage ? 'model-stage' : 'whole-model', stageIndex: stage && Number.isSafeInteger(index) && index >= 0 ? index : null }));
    }
    // Supply can come from a bounded approval, the cached-model path, or both.
    const files = modelFiles?.getState() || {};
    const chosen = !!files.model || files.preparing || files.sharing || files.stopping || stored(PRODUCER_FILES_CHOICE) === 'false';
    const identity = LOCAL_DOPPLER_MODELS.find(model => model.id === files.model?.id)?.identity;
    let readiness = 'unavailable';
    if (files.stopping) readiness = 'stopping';
    else if (files.sharing) readiness = 'ready';
    else if (files.preparing) readiness = 'preparing';
    const cached = { chosen, enabled: filesEnabled, readiness, modelIdentities: isDigest(identity) ? [identity] : [],
      maxStorageBytes: getFileContributionLimits().storedBytes ?? null };
    const connectionId = ownConnection(consumer?.getSwarmSnapshot());
    if (weightSupply) {
      const offer = weightSupply.localOffer(cached);
      if (offer) offers.push(offer.connectionId || !connectionId ? offer : { ...offer, connectionId });
    } else if (chosen) {
      offers.push(weightSupplyOffer({ connectionId, paused: !filesEnabled, readiness: filesEnabled ? readiness : 'unavailable',
        modelIdentities: cached.modelIdentities, maxStorageBytes: cached.maxStorageBytes }));
    }
    return offers;
  };
  const releaseCheck = createContributorReleaseCheck({ url: '/config/chat-models.json', onChange: () => onChange(getState()) });
  const getState = () => ({ modelRelease: releaseCheck.status, introductionAssistance, sharing, computeEnabled, filesEnabled, contributionChosen: contributionChosen(), stopping, connecting, paused,
    connections: consumerTransport?.getPeerStates?.() || retainedConnections,
    localConnectionIds: [consumerTransport?.getPeerId?.(), supplierTransport?.getPeerId?.()].filter(Boolean),
    // An established peer channel can outlive the service that introduces new peers.
    introductionState: consumerTransport?.getStats?.()?.introductionState ?? consumerTransport?.getConnectionState?.() ?? null,
    connectionFailure: connectionFailure ? { ...connectionFailure } : null,
    error: error || connectionFailure?.message || '', unsettledOwners: cleanupDebt.size, models: LOCAL_DOPPLER_MODELS,
    discoveryScope: activeOptions.discoveryScope,
    webContributors: webNetwork?.getOffers() || [],
    partitionPeers: partitionMesh?.getState?.()?.capabilities || [],
    contribution: { ...contribution }, contributionHistory: contributionHistory.getState(),
    earning: { enabled: earningEnabled, ...creditContribution },
    limits: { maxInboundJobs: contribution.partition ? partitionPolicy.limits.maxConcurrentAttempts : 1, maxOutputTokens: profile.generation.maxTokens },
    consumer: consumer?.getSwarmSnapshot() || null, supplier: supplier?.getSwarmSnapshot() || null,
    offers: peerOffers?.getState() || null,
    localOffers: localOffers(), connectionAssistance: assistanceRecord({ enabled: introductionAssistance }),
    // Weight supply's projection (weight-supply-host.js getState), null before a connection.
    weightSupply: weightSupply?.getState() ?? null });
  const notify = () => {
    const publicContributor = !closed && !paused && !stopping && sharing && computeEnabled
      && stored(PRODUCER_COMPUTE_CHOICE) === 'true' && activeOptions.discoveryScope === 'public'
      && activeOptions.config.value.mesh.roomId === swarmBootstrap.publicRoomId;
    const id = contribution.modelId || contribution.descriptor?.modelId;
    const identity = contribution.modelIdentity || contribution.descriptor?.modelIdentity;
    if (publicContributor && findCatalogModel({ id, identity })) releaseCheck.sync(id, identity);
    else releaseCheck.stop();
    onChange(getState());
  };
  const observeTransportFailure = (bus) => {
    for (const event of ['swarm:bootstrap-error', 'swarm:connection-failed']) bus.on(event, detail => {
      if (!closed && !paused) {
        connectionFailure = { message: detail.message, attemptId: detail.attemptId || null, peerId: event === 'swarm:connection-failed' ? detail.peerId : null };
        notify();
      }
    });
  };
  observeTransportFailure(eventBus);
  const peerOffers = openPeerOffers ? openPeerOffers({ storage, roomId: options.config.value.mesh.roomId,
    getTransport: () => consumerTransport, onChange: notify }) : null;
  // A browser uses separate connections for its file and compute offers. Both connections should reach
  // the peers that already see its file offer, even when public discovery samples different neighbors.
  function shareComputeWithFilePeers(only) {
    if (activeOptions.discoveryScope !== 'public' || !filesEnabled || !sharing || !supplierTransport?.ensurePeer) return;
    const local = new Set([supplierTransport.getPeerId(), consumerTransport?.getPeerId()]);
    for (const { id } of consumerTransport?.getConnectedPeers() || []) {
      if (local.has(id) || (only && only !== id)) continue;
      void supplierTransport.ensurePeer(id).catch(() => {
        // The ordinary public discovery route remains available if this dial fails.
      });
    }
  }
  const onPeerConnected = (detail) => {
    if (closed || paused) return;
    if (detail.peerId && connectionFailure?.peerId === detail.peerId) {
      connectionFailure = null;
      notify();
    }
    modelFiles?.announce();
    shareComputeWithFilePeers(detail.peerId);
  };
  eventBus.on('swarm:peer-connected', onPeerConnected);
  // `fleet` makes a credited contributor: the same model runtime in the account service's room, under this browser's
  // enrolled computer key, answering only requests the ledger holds a reservation for.
  const build = (model, peerId, execution = null, governed = null, fleet = null) => {
    const version = generation;
    const enrolled = fleet ? () => true : isEnrolled;
    let signingIdentity = null, registeredBuild = false, contributorClosing = false;
    // A requester keeps one signing identity per browser, so a desktop that approved this phone still recognizes it
    // after a reload or room reconnect. Each contributor build keeps its own connection-scoped instance.
    const instanceId = model ? 'work-swarm:' + crypto.randomUUID() : REQUESTER_INSTANCE_ID;
    const contributorIdentity = model && !fleet ? createContributorIdentity({ storage }) : null;
    // A contributor disconnect must not retire the requester's still-live connection to the same peer.
    const transportEvents = model ? EventBus.factory({ Utils: utils }) : eventBus;
    if (model) {
      observeTransportFailure(transportEvents);
      transportEvents.on('swarm:peer-connected', onPeerConnected);
    }
    const events = EventBus.factory({ Utils: utils });
    events.on('swarm-state', notify);
    const currentOptions = fleet ? fleet.options : activeOptions;
    const config = resolveConfig({ overrides: { ...currentOptions.config.value, mesh: { ...currentOptions.config.value.mesh,
      enabled: true, executeJobs: !!model, maxInboundJobs: 1 } } });
    const mesh = createPeerGenerationMesh({ config, ports: {
      instanceId, modelConfig: model, utils, eventBus: transportEvents, events, getBlockedComputers,
      // A contributor connection is linked to this browser's requester key, so other peers list one computer.
      ...(model && !fleet ? { computerIdentity: () => consumerIdentity } : {}),
      ...(rankProviders ? { rankProviders } : {}),
      getGenerationSettingsCapability: () => model ? { ...GENERATION_SETTINGS_CAPABILITY, maxOutputTokens: true } : null,
      getExecutionState: () => {
        const state = execution?.getState();
        const adapterAvailability = governed?.states() || [];
        const current = id => !model?.availableAdapters?.some(entry => entry.identity === id && entry.publication)
          || adapterAvailability.some(entry => entry.identity === id);
        return { phase: sharing && state?.ready ? 'ready' : state?.phase || 'idle',
          activity: { phase: state?.phase || 'idle', completed: state?.completed || 0, error: state?.error || null },
          progress: state?.progress || null,
          hardware: state?.hardware || null,
          modelIdentity: state?.modelIdentity || null, adapterIdentities: (state?.adapterIdentities || []).filter(current),
          activeAdapterIdentity: current(state?.activeAdapterIdentity) ? state?.activeAdapterIdentity || null : null, adapterAvailability };
      },
      createTransport: () => {
        if (closed || paused || version !== generation) throw new Error('Text swarm connection stopped');
        const admission = currentOptions.discoveryScope === 'private'
          ? createRoomIntroductionAdmission(currentOptions.getRoomCredentials()) : null;
        const introductions = currentOptions.introductions || (['public', 'private'].includes(currentOptions.discoveryScope) ? {
          getIdentity: () => signingIdentity,
          ...(admission ? { createAdmission: admission.create } : {}),
          authorize: async request => !closed && !paused && version === generation
            && request.roomId === config.value.mesh.roomId
            && (request.action !== 'forward' || introductionAssistance)
            && (!(request.contact || request.from) || enrolled((request.contact || request.from)?.body?.participantId))
            && (!admission || (!request.contact && !request.from) || await admission.verify(request.contact || request.from))
        } : undefined);
        const publicRoom = currentOptions.discoveryScope === 'public' && config.value.mesh.roomId === swarmBootstrap.publicRoomId;
        const read = () => version === generation ? capabilities(model, execution) : [];
        const getRtcConfig = currentOptions.enrolledRelay ? createEnrolledRtcConfigProvider({
          ...currentOptions.enrolledRelay, getIdentity: () => consumerIdentity || signingIdentity
        }) : currentOptions.getRtcConfig;
        const transport = createSwarmTransport({ ...currentOptions, config, EventBus: transportEvents, ...(getRtcConfig ? { getRtcConfig } : {}),
          introductions: publicRoom && introductions ? { ...introductions, directory: { getLocalCapabilities: read, isBlocked: blocked } } : introductions,
          ...(peerId ? { peerId } : {}) });
        if (publicRoom) capabilityPublications.set(transport, { read, last: null });
        // The credited contributor keeps its own connection; the public one stays the file-sharing partner.
        if (fleet) return transport;
        if (model) supplierTransport = transport;
        else consumerTransport = transport;
        return transport;
      },
      identity: { ensure: async input => {
        if (fleet) { signingIdentity = structuredClone(fleet.identity); return signingIdentity; }
        // The registered participant is a copy: connection counters never change the stored identity.
        const registered = !model && participantIdentity ? await participantIdentity() : null;
        if (registered) registeredBuild = true;
        const ownIdentity = () => contributorIdentity ? contributorIdentity.ensure() : ensureIdentityBundle({ ...input, storage });
        const bundle = registered ? structuredClone(registered) : await ownIdentity();
        if (contributorClosing) throw new Error('Contributor connection stopped');
        signingIdentity = bundle;
        if (!model) consumerIdentity = bundle; return bundle;
      },
        // The enrolled key is stored by its owner (fleet-browser-computer.js); connection counters never change it.
        save: bundle => {
          if (fleet || registeredBuild) return undefined;
          return contributorIdentity ? contributorIdentity.save(bundle) : saveIdentityBundle(bundle, storage, { instanceId });
        },
        rotate: input => {
          if (fleet) throw new Error('The computer key enrolled for service credits does not rotate here');
          if (contributorIdentity) throw new Error('Persistent contributor identity does not rotate with its connection');
          if (registeredBuild) throw new Error('The participant identity registered for credits does not rotate here');
          return rotateIdentityBundle({ ...input, storage });
        }, sync: async () => {} },
      // `mesh.admit` is the same decision as `mesh.execute`, asked before the prompt is sent.
      admitsBeforeDisclosure: true,
      async authorize(request) {
        if (closed) return false;
        if (request.action === 'mesh.connect') return true;
        if (request.action === 'mesh.execute' || request.action === 'mesh.admit') {
          const serving = enrolled(request.request?.consumer) && sharing && contributor === execution && execution?.getState().ready === true;
          if (!serving || answering) return false;
          if (!fleet) return true;
          // Credit admission binds the requester's proven key, never the name a request carries.
          const consumer = mesh.getVerifiedPeerIdentity(request.peerId) ?? await mesh.verifyPeerIdentity(request.peerId);
          const admit = request.action === 'mesh.admit' ? fleet.admission.preadmit : fleet.admission.whole;
          return await admit({ request: request.request, consumer }) === true;
        }
        const pending = requests.get(request.requestContext?.id);
        if (request.action !== 'mesh.dispatch' || !pending || !isEnrolled(request.recipientIdentity)) return false;
        const peer = consumer.getSwarmSnapshot().peers.find(item => item.peerId === request.peerId);
        if (!peer) return false;
        const preview = { id: crypto.randomUUID(), operation: 'generate', modelId: peer.model || 'advertised text model',
          modelIdentity: peer.modelIdentity, adapterIdentities: request.adapterIdentities || [], providerId: peer.peerId,
          recipientIdentity: request.recipientIdentity || null, disclosure: 'public',
          ...(request.privacyBinding ? { privacyBinding: request.privacyBinding, offerId: request.offerId } : {}),
          input: request.messages, options: {}, limits: { maxJobMs: config.value.mesh.generationTimeoutMs },
          expiresAt: Date.now() + profile.peers.maxPreviewMs };
        pending.signal.throwIfAborted();
        const observe = stage => pending.record(request.privacyBinding ? operationObserverEvidence({ stage, operation: 'generate',
          modelId: preview.modelId, providerId: request.recipientIdentity || request.peerId, offerId: request.offerId,
          binding: request.privacyBinding, attemptId: preview.id }) : { stage, preview, protocol: 'swarm/v1' });
        pending.observePrivacy = request.privacyBinding ? observe : null;
        await observe('proposed');
        if (await pending.approve(preview) !== true) return false;
        pending.signal.throwIfAborted();
        if (Date.now() >= preview.expiresAt) throw new Error('Peer approval expired');
        pending.preview = preview;
        await observe('approved');
        pending.signal.throwIfAborted();
        return true;
      },
      // The signed outcome of a credited answer goes to the ledger: a receipt settles it, a terminal record ends its hold.
      ...(fleet ? { settlementAccount: () => fleet.admission.settlementAccount(),
        onGenerationTerminal: terminal => fleet.report(() => fleet.admission.terminal(terminal)),
        onReceipt: receipt => fleet.report(() => fleet.admission.receipt(receipt)) } : {}),
      generate: async (messages, onUpdate, controls) => {
        if (!sharing || contributor !== execution) throw new Error('Contributor model is not ready');
        const adapters = [];
        for (const identity of controls.adapterIdentities || []) {
          let selected = model.adapters?.find(adapter => adapter.identity === identity);
          if (model.availableAdapters?.some(adapter => adapter.identity === identity && adapter.publication)) {
            // Withdrawal changes this host's offer even if the request fails before Doppler runs.
            try { selected = await governed?.authorize(identity); }
            catch (error) { supplier?.refreshAdvertisement(); throw error; }
          }
          if (!selected) throw new Error('Adapter contribution is not authorized');
          adapters.push(selected);
        }
        const maxOutputTokens = Math.min(controls.maxOutputTokens ?? Infinity, controls.settings?.maxOutputTokens ?? Infinity);
        if (answering) throw new Error('This computer is answering another request');
        answering = true;
        try {
          return await execution.generate(messages, onUpdate, { ...controls, adapters,
            ...(Number.isFinite(maxOutputTokens) ? { maxOutputTokens } : {}) });
        } finally { answering = false; }
      }
    } });
    // The credited contributor borrows the public contributor's adapters and never closes them.
    return contributorIdentity || (governed && !fleet) ? { ...mesh, async close() {
      governed?.close();
      // Keep exclusive ownership until admitted work and transport cleanup settle.
      contributorClosing = true;
      await mesh.close();
      await contributorIdentity?.close();
    } } : mesh;
  };
  const connectOnce = async () => {
    if (closed) throw new Error('Text swarm is closed');
    const version = generation;
    connecting = true; error = ''; connectionFailure = null; notify();
    try {
      if (!consumer) {
        const peerId = await peerOffers?.acquire();
        if (closed || paused || version !== generation) throw new Error('Text swarm connection stopped');
        consumer = build(null, peerId);
        const active = consumer;
        await active.connect();
        if (closed || paused || version !== generation) { await closeOwner(active); throw new Error('Text swarm connection stopped'); }
        const directory = consumerTransport?.getIntroductions?.();
        if (capabilityPublications.has(consumerTransport) && directory?.lookupCapabilities) {
          discovery = createWorkCapabilityDiscovery({ catalog: LOCAL_DOPPLER_MODELS, directory, blocked,
            hasPeers: () => consumerTransport.getConnectedPeers().length > 0,
            featured: profile.featuredChatModelFamilies, needsSearch: () => !!webNetwork && !webWorker && !webNetwork.getOffers().length,
            available: (model, peerId, selection) => active.hasAvailableProvider(model.id, {
              ...selection, modelIdentity: model.identity, peerId, includeBusy: false
            }) });
        }
        webNetwork = createWebAccessNetwork({ transport: consumerTransport, worker: webWorker, enabled: () => !closed && !paused && webWorker !== null,
          verifyPeer: (peer, signal) => active.verifyPeerIdentity(peer, signal), onChange: notify });
        await peerOffers?.attach();
        modelFiles = createModelFiles({ getTransport: () => consumerTransport, getIdentity: () => consumerIdentity,
          allowOrigin: !options.enrolledRelay, metadataOrigin: options.enrolledRelay?.metadataOrigin,
          ...(options.enrolledRelay ? { authorizeFilePeer: async (peer, signal) => isEnrolled(await active.verifyPeerIdentity(peer, signal)) } : {}),
          onChange() { refreshCapabilities(consumerTransport); notify(); },
          onServed: event => weightSupply?.recordServed(event) });
        await modelFiles.attach();
        await startWeightSupply(active);
        partitionNetworks = createWorkPartitionNetworks({ transport: consumerTransport,
          verifyPeer: (peerId, signal) => active.verifyPeerIdentity(peerId, signal) });
        if (canonical && (canonical.participantId !== consumerIdentity.peerId || canonical.meshId !== activeOptions.config.value.mesh.roomId)) {
          throw new Error('Canonical history identity differs from authenticated participant or mesh');
        }
        partitionRequester = consumerIdentity.peerId;
        const recorder = readiness = readinessStore && createReadinessRecorder({ participantId: consumerIdentity.peerId,
          host: 'browser', write: readinessStore.write });
        const mesh = partitionMesh = createPartitions({ canonical: canonical ? { runtime: canonical.runtime,
          coordinatorEpoch: canonical.coordinatorEpoch, participantEpoch: canonical.participantEpoch } : null, identity: consumerIdentity, meshId: activeOptions.config.value.mesh.roomId,
          models: releasedPartitionCatalog(LOCAL_DOPPLER_MODELS.filter(model => model.source?.files.some(file => file.role === 'model-piece-index'))),
          ...bindWorkOrderedParticipation(ordered, consumerIdentity.peerId, ordered ? consumerTransport.getPeerId() : null, partitionPolicy),
          peers: () => (consumerTransport?.getConnectedPeers() || []).map(peer => ({ ...peer, localTransportId: consumerTransport.getPeerId() })),
          createNetwork: openPartitionNetwork,
          loadProgram: (model, index, controls) => {
            if (ordered && model.id !== ordered.stage?.modelId) throw new Error('Model differs from assigned ordered stage');
            // Charged attempts' receipts are signed with this participant's persistent identity.
            return loadWorkPartition(modelFiles, model, index, { ...controls,
              evidenceSigner: consumerIdentity?.privateJwk ? createAttemptEvidenceSigner({ identity: consumerIdentity }) : null })
              .then(program => { recorder?.watchResident(program.resident); return program; });
          },
          onChange(state) {
            recorder?.observe(state);
            refreshCapabilities(consumerTransport);
            if (state.offering || contribution.partition) {
              sharing = state.offering;
              const previousError = contribution.error;
              contribution = { ...state, partition: true, completed: 0, modelIdentity: state.descriptor?.modelIdentity };
              if (state.error) error = state.error;
              else if (previousError && error === previousError) error = '';
            }
            for (const listener of partitionListeners) listener(partitions.getModels());
            notify();
          }
        });
        // Owner ticks can wait on peers; this keeps an open span observed at the policy's poll interval.
        if (recorder) readinessTimer = setInterval(() => { if (recorder.getState().open) recorder.observe(mesh.getState?.()); }, partitionPolicy.pollMs);
        if (closed || paused || version !== generation) { await closeOwner(modelFiles); throw new Error('File exchange connection stopped'); }
      } else await consumer.connect();
      return getState();
    }
    catch (cause) {
      discovery?.close(); discovery = null;
      const owners = [weightSupply, webNetwork, partitionMesh, partitionNetworks, modelFiles, consumer];
      weightSupply = null; webNetwork = null; partitionMesh = null; partitionRequester = null; partitionNetworks = null; modelFiles = null; consumer = null; consumerTransport = null;
      peerOffers?.close();
      const finishReadiness = retireReadiness('connection-failed');
      const results = await Promise.allSettled(owners.map(closeOwner));
      finishReadiness();
      if (version === generation) {
        error = cause.message;
        connectionFailure ??= { message: cause.message, attemptId: null, peerId: null };
      }
      const failures = results.filter(result => result.status === 'rejected').map(result => result.reason);
      if (failures.length) throw new AggregateError([cause, ...failures], cause.message + '; connection cleanup failed');
      throw cause;
    }
    finally { connecting = false; notify(); }
  };
  function needsBootstrapRecovery() {
    return !closed && !paused && !connecting && activeOptions.discoveryScope === 'public'
      && !!activeOptions.introductionBootstrap?.routes.length
      && !!consumerTransport?.getIntroductions() && !consumerTransport.getConnectedPeers().length;
  }
  async function recoverBootstrap() {
    const transport = consumerTransport;
    const controller = new AbortController();
    bootstrapRecovery = controller;
    try {
      await bootstrapIntroductions({ ...activeOptions.introductionBootstrap, introductions: transport.getIntroductions(),
        signal: controller.signal, isConnected: id => transport.getConnectedPeers().some(peer => peer.id === id),
        onState: state => eventBus.emit('swarm:bootstrap-state', state) });
      return getState();
    } finally { if (bootstrapRecovery === controller) bootstrapRecovery = null; }
  }
  const connect = async ({ automatic = false, roomId = null } = {}) => {
    if (disconnecting) await disconnecting;
    if (closed) throw new Error('Text swarm is closed');
    if (cleanupDebt.size) throw new Error('Previous connection cleanup remains unsettled; retry disconnect');
    if (automatic && (!automaticAllowed || paused)) return getState();
    if (roomId !== null && roomId !== undefined) {
      if (!ownerPairingRoomId(roomId)) throw new Error('Invalid desktop room hint');
      if (canonical && roomId !== canonical.meshId) throw new Error('Canonical history mesh cannot switch rooms');
      if (roomId !== activeOptions.config.value.mesh.roomId) {
        if (consumer || connection) await disconnect({ automatic: true });
        if (closed) throw new Error('Text swarm is closed');
        activeOptions = resolveRoomOptions(roomId);
      }
    }
    if (!automatic) {
      paused = false; automaticAllowed = true;
      storage?.setItem(NETWORK_CHOICES.publicNetwork.storageKey, 'true');
    }
    if (!connection) connection = (automatic && needsBootstrapRecovery() ? recoverBootstrap() : connectOnce())
      .finally(() => { connection = null; });
    return connection;
  };
  // Builds this connection's weight supply and reloads its saved state. A fresh profile has none: nothing is built
  // beyond the empty projection, nothing is offered and no recommendation is computed.
  async function startWeightSupply(active) {
    const ports = modelFiles.weightSupplyPorts?.();
    if (!ports || !consumerIdentity?.privateJwk) return;
    try {
      weightRecords ??= await openWeightRecords();
      if (consumer !== active) return;
      weightSupply = createHostWeightSupply({ identity: consumerIdentity, connectionId: consumerTransport.getPeerId(),
        exchange: ports.exchange, inventory: ports.inventory, store: ports.store, records: weightRecords, loadModels: ports.loadModels,
        ports: { hashBytes: ports.hashBytes, fetchPiece: ports.fetchPiece,
          // Peers loading a model (an inference offer in preparing readiness) are demand for its pieces.
          inferenceOffers: () => (consumer?.getSwarmSnapshot()?.peers || []).flatMap(peer => offersOfPeer(peer)
            .map(offer => (offer.connectionId ? offer : { ...offer, connectionId: peer.peerId }))),
          // A full model cached here counts as cached: it is shared through "Share model files", not downloaded again.
          cachedPieceIds: async () => (await ports.loadModels()).filter(model => cachedModels.some(row => row.id === model.modelId
            && row.identity === model.modelIdentity)).flatMap(model => model.pieces.map(piece => piece.pieceId)),
          onChange: notify, onError: cause => { error = cause.message; notify(); } } });
      await weightSupply.start({ paused: !filesEnabled });
    } catch (cause) { error = cause.message; }
    notify();
  }
  const weightSupplyReady = async ({ serving = false } = {}) => {
    if (serving && !filesEnabled) throw new Error('Turn on Share model files first.');
    await connect({ automatic: true });
    if (serving && !filesEnabled) throw new Error('Turn on Share model files first.');
    if (!weightSupply || paused) throw new Error('Connect before contributing storage');
    return weightSupply;
  };
  const generate = async (messages, controls) => {
    if (new TextEncoder().encode(JSON.stringify(messages)).byteLength > profile.peers.maxInferencePayloadBytes) {
      throw new Error('Request exceeds the peer disclosure allowance');
    }
    controls.signal.throwIfAborted();
    const id = crypto.randomUUID(), pending = { ...controls };
    requests.set(id, pending);
    try {
      await connect({ automatic: true });
      const active = consumer;
      if (!active) throw new Error('Peer discovery is stopped');
      if (discovery && controls.privacy?.placement === 'network-allowed' && controls.privacy.computation === 'plaintext') {
        const pinned = controls.modelIdentity
          ? findCatalogModel({ id: controls.modelId, identity: controls.modelIdentity }, LOCAL_DOPPLER_MODELS)
          : LOCAL_DOPPLER_MODELS.find(model => model.id === controls.modelId);
        if (pinned) await discovery.discover(pinned.identity, { signal: controls.signal,
          adapterIdentities: controls.adapterIdentities,
          recipientIds: controls.privacy.recipients?.kind === 'named' ? controls.privacy.recipients.ids : null });
      }
      if (active !== consumer || closed || paused) throw new Error('Peer discovery is stopped');
      const result = await active.generate(messages, controls.onPartial, {
        signal: controls.signal, modelId: controls.modelId, modelIdentity: controls.modelIdentity,
        adapterIdentities: controls.adapterIdentities || [], privacy: controls.privacy ?? null,
        ...(controls.settings ? { settings: controls.settings } : {}),
        // Reject a missing or invalid answer before countersigning or acknowledging the provider output.
        acceptResult: response => requirePeerAnswerText(response, profile.maxOutcomeCharacters),
        ...(typeof controls.onPhase === 'function' ? { onPhase: controls.onPhase } : {}),
        ...(typeof controls.onThinking === 'function' ? { onThinking: controls.onThinking } : {}),
        ...(typeof controls.onDelivery === 'function' ? { onDelivery: controls.onDelivery } : {}),
        ...(controls.requiredRecipient ? { requiredRecipient: controls.requiredRecipient } : {}),
        requestContext: { id, contextId: controls.contextId || null }
      });
      controls.signal.throwIfAborted();
      requirePeerAnswerText(result, profile.maxOutcomeCharacters);
      if (pending.observePrivacy) await pending.observePrivacy('completed');
      else await controls.record({ stage: 'completed', preview: pending.preview, protocol: 'swarm/v1',
        result: { model: result.model, provider: result.provider, content: result.content }, claim: 'legacy-compatibility-result' });
      return { ...result, requestedModel: controls.modelId || pending.preview?.modelId,
        peerId: pending.preview?.providerId, execution: 'peer-whole-request' };
    } catch (cause) {
      if (pending.observePrivacy) await pending.observePrivacy(controls.signal.aborted ? 'cancelled' : 'failed');
      else await controls.record({ stage: controls.signal.aborted ? 'cancelled' : 'failed', preview: pending.preview || null,
        protocol: 'swarm/v1', error: cause.message });
      throw cause;
    } finally { requests.delete(id); }
  };
  const stopCreditContribution = (outcome = { phase: 'off', error: '' }) => {
    creditEpoch++;
    const previous = creditSupplier, provider = creditProvider, opening = creditOpening;
    creditSupplier = null; creditProvider = null;
    provider?.stop();
    creditContribution = outcome;
    return Promise.allSettled([opening, closeContributionOwners([previous])]);
  };
  /**
   * Serve the loaded model to other accounts for service credits. It never fails the public contribution: a browser
   * that is not enrolled, a model the ledger does not credit or an unreachable room leaves this connection off.
   */
  const startCreditContribution = (model, execution, governed) => {
    if (creditSupplier || creditOpening || !earningEnabled || closed || paused || contributor !== execution) return creditOpening;
    const enrollment = readBrowserEnrollment(storage);
    const roomOptions = enrollment ? creditRoomOptions(enrollment) : null;
    if (!roomOptions || !isCreditedModel(enrollment, model)) {
      creditContribution = { phase: enrollment && roomOptions ? 'uncredited-model' : 'off', error: '' };
      notify(); return null;
    }
    const epoch = ++creditEpoch;
    creditContribution = { phase: 'connecting', error: '' }; notify();
    creditOpening = (async () => {
      let provider = null, active = null, release = null, refusal = null;
      // The ledger refused this computer: a removed key, or a clock outside its allowance. During the opening the
      // first report's refusal fails it below; once earning, it closes the connection and says why.
      const onRefusal = cause => {
        refusal = cause;
        if (epoch !== creditEpoch || creditOpening) return;
        void stopCreditContribution({ phase: 'failed', error: cause.message }).then(notify);
      };
      try {
        release = await claimBrowserComputer();
        if (!release) { if (epoch === creditEpoch) creditContribution = { phase: 'other-tab', error: '' }; return; }
        const identity = await ensureBrowserComputerIdentity({ storage });
        provider = openBrowserFleetProvider({ enrollment, identity, storage, onRefusal });
        // A credited answer is bounded by what this browser generates, then by the ledger's own limit.
        const admission = provider.admission({ ...model, generation: { ...model.generation, maxTokens: profile.generation.maxTokens } });
        // A failed ledger write stays in the provider's outbox and is sent again; it never fails the answer.
        const report = write => write().catch(() => { /* Kept for reconcile. */ });
        const mesh = build(model, undefined, execution, governed, { options: roomOptions, identity, admission, report });
        // Closing the connection releases the computer key for another tab.
        const held = release;
        active = { ...mesh, async close() { try { await mesh.close(); } finally { held(); } } };
        release = null;
        await active.connect();
        if (epoch !== creditEpoch || contributor !== execution) throw new Error('Contribution stopped');
        creditSupplier = active; creditProvider = provider;
        await provider.present();
        // Stopped while the report was in flight: the stop already closed this connection and set the phase.
        if (epoch !== creditEpoch) return;
        if (refusal) throw refusal;
        void provider.reconcile().catch(() => { /* Retried on the next start. */ });
        creditContribution = { phase: 'earning', error: '' };
      } catch (cause) {
        provider?.stop();
        if (creditSupplier === active) { creditSupplier = null; creditProvider = null; }
        await closeContributionOwners([active]).catch(() => { /* The opening failure is the one reported. */ });
        if (epoch === creditEpoch) creditContribution = { phase: 'failed', error: cause.message };
      } finally { release?.(); creditOpening = null; notify(); }
    })();
    return creditOpening;
  };
  /** Open the credited connection for the model this tab is already serving, when there is one. */
  const resumeCreditContribution = async () => {
    if (!servingModel || contributor !== servingModel.execution) return;
    await startCreditContribution(servingModel.model, servingModel.execution, servingModel.governed);
  };
  const stopContribution = () => {
    contributionEpoch++;
    contributionKey = null;
    if (stoppingContribution) return stoppingContribution;
    sharing = false; stopping = true;
    refreshCapabilities(supplierTransport); refreshCapabilities(consumerTransport);
    supplierTransport = null;
    contribution = { ...contribution, phase: 'stopping' };
    const previous = supplier, execution = contributor, pending = sharingConnection, previousPartition = partitionMesh;
    // The credited connection stops with the model it borrows, before the resident is retired.
    const creditStop = stopCreditContribution(); servingModel = null;
    supplier = null; contributor = null;
    // Invalidate the resident before waiting for transport or loader settlement.
    const retiring = closeContributionOwners([execution, previous]);
    stoppingContribution = (async () => {
      const results = await Promise.allSettled([retiring, pending, Promise.resolve().then(() => previousPartition?.stop()), creditStop]);
      const cleanupFailure = [results[0], results[2]].find(result => result.status === 'rejected')?.reason || null;
      contribution = { ...contribution, phase: cleanupFailure ? 'failed' : 'idle' };
      if (cleanupFailure) { error = cleanupFailure.message; throw cleanupFailure; }
    })().finally(() => { stoppingContribution = null; stopping = false; notify(); });
    notify(); return stoppingContribution;
  };
  const disconnect = ({ automatic = false } = {}) => {
    if (!automatic) { paused = true; storage?.setItem(NETWORK_CHOICES.publicNetwork.storageKey, 'false'); }
    if (disconnecting) return disconnecting;
    generation++;
    bootstrapRecovery?.abort(new Error('Swarm bootstrap recovery stopped'));
    discovery?.close(); discovery = null;
    connectionFailure = null;
    const finishReadiness = retireReadiness('disconnected');
    const webStop = closeOwner(webNetwork); webNetwork = null;
    const contributionStop = stopContribution();
    const partitionStop = closeOwner(partitionMesh); partitionMesh = null; partitionRequester = null;
    const weightStop = closeOwner(weightSupply); weightSupply = null;
    const fileStop = closeOwner(modelFiles); modelFiles = null;
    const previousConsumer = consumer, previousTransport = consumerTransport;
    retainedConnections = (previousTransport?.getPeerStates?.() || []).map(peer => ({ ...peer, phase: 'disconnected', channelState: 'closed' }));
    consumer = null; consumerTransport = null;
    const transportStop = Promise.resolve().then(() => previousTransport?.disconnect());
    peerOffers?.close();
    const networkStop = closeOwner(partitionNetworks); partitionNetworks = null;
    const pending = [connection, contributionStop, closeOwner(previousConsumer), fileStop, partitionStop, networkStop, transportStop, webStop, weightStop,
      ...[...cleanupDebt].map(closeOwner)];
    disconnecting = (async () => {
      const results = await Promise.allSettled(pending);
      finishReadiness();
      peerOffers?.close();
      if (results[1].status === 'rejected') throw results[1].reason;
      if (results[2].status === 'rejected') throw results[2].reason;
      if (results[3].status === 'rejected') throw results[3].reason;
      const partitionFailures = results.slice(4).filter(result => result.status === 'rejected').map(result => result.reason);
      if (partitionFailures.length) throw new AggregateError(partitionFailures, 'Partition network settlement failed');
    })().finally(() => { disconnecting = null; connecting = false; notify(); });
    notify();
    return disconnecting;
  };
  function openPartitionNetwork({ createEndpoint, maxPeers, timeoutMs, onPeer, label, ordered }) {
      if (closed || paused || !partitionNetworks) throw new Error('Connect before opening partition channels');
      return partitionNetworks.open({ createEndpoint, maxPeers, timeoutMs, onPeer, label, ...(ordered ? { ordered } : {}) });
    }
  const api = Object.freeze({ getState, connect, disconnect, needsBootstrapRecovery, partitions, getWebNetwork: () => webNetwork,
    getTrainingPeers: () => (consumerTransport?.getConnectedPeers() || []).map(peer => ({ id: peer.id, name: peer.id })),
    async verifyPeerIdentity(peerId, signal) {
      const active = consumer;
      if (closed || paused || !active) throw new Error('Connect before verifying a contributor');
      const identity = await active.verifyPeerIdentity(peerId, signal);
      if (closed || paused || consumer !== active) throw new Error('Contributor connection changed during verification');
      return identity;
    },
    getOwnerPairingChannel() {
      const active = consumer, transport = consumerTransport;
      if (closed || paused || !active || !transport) return null;
      return {
        roomId: activeOptions.config.value.mesh.roomId,
        transport,
        verifyPeer: (peerId, signal) => api.verifyPeerIdentity(peerId, signal),
        currentPeer: peerId => active.getVerifiedPeerIdentity?.(peerId) ?? null,
        getIntroductionState: () => transport.getStats?.()?.introductionState ?? transport.getConnectionState?.() ?? null,
        refreshRtcConfig: activeOptions.enrolledRelay ? null : () => activeOptions.getRtcConfig?.({ forceRefresh: true }),
        getPeers: () => active.getSwarmSnapshot()?.peers || [],
        getPeerStates: () => transport.getPeerStates?.() || []
      };
    },
    allowIntroductions(allowed, { persist = true } = {}) {
      if (closed) throw new Error('Network is closed');
      introductionAssistance = allowed === true;
      if (persist) storage?.setItem(NETWORK_CHOICES.helpPeersConnect.storageKey, String(introductionAssistance));
      const introductions = consumerTransport?.getIntroductions?.();
      if (introductionAssistance && introductions) for (const peer of consumerTransport.getConnectedPeers()) {
        introductions.announce(peer.id).catch(cause => { error = cause.message; notify(); });
      }
      notify();
    },
    async discoverProvider(modelIdentity, { signal, adapterIdentities = [] } = {}) {
      signal?.throwIfAborted();
      return discovery ? discovery.discover(modelIdentity, { signal, adapterIdentities }) : false;
    },
    getIntroductions: () => consumerTransport?.getIntroductions?.() || null,
    /** This browser's readiness records as a CLI input document, or null without storage. */
    exportReadiness: () => readinessStore?.export() ?? null,
    /** The network (room) this swarm joins; remote permissions are bound to it. */
    getNetworkId: () => activeOptions.config.value.mesh.roomId,
    acquirePeerAdapter(file, controls) {
      if (!modelFiles || paused || closed) throw new Error('File exchange is unavailable');
      return modelFiles.acquirePeerAdapter(file, controls);
    },
    getFileState: () => ({ ...(modelFiles?.getState() || { sharing: false, preparing: false, limits: getFileContributionLimits() }), enabled: filesEnabled }),
    async shareFiles(model, approved, controls, { automatic = false } = {}) {
      const epoch = fileEpoch;
      if (approved !== true) throw new Error('Approve file contribution before sharing');
      if (controls?.requireSharingEnabled) {
        if (!filesEnabled || paused || closed) throw new Error('Enable file sharing and Public network before downloading for sharing.');
        if (!model.identity || controls.modelIdentity !== model.identity || controls.downloadKey !== modelDownloadKey(model)) throw new Error('The selected model changed. Review the download again.');
        if (startingFileDownload) throw new Error('A file transfer is active.');
        startingFileDownload = true;
        try {
          await connect({ automatic: true });
          if (!filesEnabled || paused || closed || !modelFiles) throw new Error('File sharing is unavailable.');
          const owner = modelFiles;
          const current = owner.getState();
          if (current.sharing && current.mode === 'cached-only') await owner.stop();
          if (owner !== modelFiles || epoch !== fileEpoch || !filesEnabled || paused || closed) throw new Error('File sharing stopped.');
          await owner.share(model, approved, controls);
        } finally { startingFileDownload = false; }
        return;
      }
      if (!automatic) { filesEnabled = true; storage?.setItem(PRODUCER_FILES_CHOICE, 'true'); notify(); }
      await connect({ automatic: true });
      if (epoch !== fileEpoch || !filesEnabled || paused || closed) return;
      await modelFiles.share(model, approved, controls);
    },
    /** After an approved download: keep what cached-only file sharing needs (the model's piece index). */
    retainModelMetadata: model => modelFiles?.retainPieceIndex?.(model) ?? Promise.resolve(false),
    /** Read-only: computed only when asked (the Contribute view opening), never on join. */
    recommendWeightSupply: async ({ storageCapBytes, deviceLimits = {} }) => (await weightSupplyReady()).recommend({ storageCapBytes, deviceLimits }),
    /** The owner's approval of a recommended offer under the storage cap the UI passes. */
    approveWeightSupply: async ({ offerId, storageCapBytes, modelIdentities = [] }) => (await weightSupplyReady({ serving: true })).approve({ offerId, storageCapBytes, modelIdentities }),
    refreshWeightSupply: async () => (await weightSupplyReady()).refresh(),
    /** Pauses all serving from this computer (approved pieces and cached-model files); consuming is untouched. */
    pauseWeightSupply: async () => (await weightSupplyReady()).pause(),
    resumeWeightSupply: async () => (await weightSupplyReady({ serving: true })).resume(),
    async stopFiles({ persist = true } = {}) {
      fileEpoch++; filesEnabled = false;
      if (persist) storage?.setItem(PRODUCER_FILES_CHOICE, 'false');
      notify();
      const results = await Promise.allSettled([weightSupply?.pause(), modelFiles?.stop()]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
    autoConnectEnabled: () => !closed && !paused && automaticAllowed,
    getInviteUrl: () => options.getInviteUrl(),
    generate,
    hasProvider: (modelId, selection) => !!consumer?.hasAvailableProvider(modelId, selection),
    hasNamedProvider: async (modelId, selection) => !!await consumer?.hasNamedProvider(modelId, selection),
    allowCandidateOffers: allowed => peerOffers?.allowReceiving(allowed),
    sendCandidate: (candidateId, recipient) => peerOffers.send(candidateId, recipient),
    retryCandidate: transferId => peerOffers.retry(transferId),
    previewCandidate: transferId => peerOffers.preview(transferId),
    dismissCandidate: transferId => peerOffers.dismiss(transferId),
    createPartitionNetwork: openPartitionNetwork,
    async share(modelId, approved, adapters = [], { mode = ordered?.stage || canonical ? 'partition' : 'whole-model', cacheOnly = false, requireComputeEnabled = false } = {}) {
      if (!['partition', 'whole-model'].includes(mode)) throw new Error('Unknown contribution mode');
      // An assigned stage or canonical participation owns this computer's compute. Ordered participation
      // without a stage only lets this browser request ordered routes; it may still share a whole model.
      if ((ordered?.stage || canonical) && mode !== 'partition') throw new Error('Configured stages require partition contribution');
      if (approved !== true) throw new Error('Approve public prompt execution before sharing');
      const requestKey = JSON.stringify([modelId, mode, adapters]);
      if (!closed && !stopping && requestKey === contributionKey) {
        if (sharingConnection) return sharingConnection;
        if (supplier && contributor?.getState().ready) return;
      }
      if (closed || supplier || stopping || sharingConnection) throw new Error('Stop existing sharing first');
      if (requireComputeEnabled && (!computeEnabled || paused)) throw new Error('Sharing was turned off while this model was being prepared.');
      if (cacheOnly && !computeEnabled) return;
      if (!cacheOnly && !requireComputeEnabled) { computeEnabled = true; storage?.setItem(PRODUCER_COMPUTE_CHOICE, 'true'); }
      if (ordered && mode === 'partition' && modelId !== ordered.stage?.modelId) throw new Error('Model differs from assigned ordered stage');
      const base = LOCAL_DOPPLER_MODELS.find(item => item.id === modelId);
      if (!base) throw new Error('Select an available local model');
      contributionKey = requestKey;
      // A piece index describes available artifacts; it does not assign this computer a stage.
      if (mode === 'partition') {
        if (!navigator.gpu) throw new Error('This browser does not support WebGPU');
        const version = generation, epoch = contributionEpoch;
        sharingConnection = Promise.resolve().then(async () => {
          if (closed || paused || version !== generation || epoch !== contributionEpoch) throw new Error('Contribution stopped');
          await connect({ automatic: true });
          if (closed || paused || version !== generation || epoch !== contributionEpoch) throw new Error('Contribution stopped');
          if (!partitionMesh) throw new Error('Connect before contributing compute');
          await partitionMesh.contribute(modelId, approved, selectWorkAdapters(base, adapters));
        }).finally(() => { sharingConnection = null; notify(); });
        return sharingConnection;
      }
      const model = { ...base, adapters: selectWorkAdapters(base, adapters) };
      if (!navigator.gpu) throw new Error('This browser does not support WebGPU');
      if (disconnecting || paused) throw new Error('Connect before contributing compute');
      const version = generation;
      const epoch = contributionEpoch;
      contribution = { phase: 'connecting', modelId: model.id, modelIdentity: model.identity, ready: false, completed: 0 };
      notify();
      sharingConnection = Promise.resolve().then(async () => {
        let execution, active, governed;
        try {
          if (closed || paused || version !== generation || epoch !== contributionEpoch) throw new Error('Contribution stopped');
          await connect({ automatic: true });
          if (closed || paused || version !== generation || epoch !== contributionEpoch) throw new Error('Contribution stopped');
          const files = modelFiles;
          governed = (base.availableAdapters || []).some(entry => entry.publication)
            ? await openGovernedChatAdapters({ model: base, files, cacheOnly, onAvailability: () => active?.refreshAdvertisement() }) : null;
          for (const entry of model.adapters.filter(entry => entry.publication)) await governed.authorize(entry.identity);
          execution = createWorkResidentProvider({ model, service, generation: profile.generation, retainGovernedAdapter: !!governed,
            onComplete: completion => contributionHistory.record(completion),
            resolveSource: (selected, controls) => files.prepareSource(selected, { ...controls, cacheOnly }),
            resolveAdapter: createWorkAdapterResolver({ models: [base], acquire: (artifact, controls, entry) => entry.publication
              ? governed.acquire(entry, controls) : files.acquireAdapter(artifact, { ...controls, cacheOnly }) }),
            maxOutcomeCharacters: profile.maxOutcomeCharacters, onChange(state) {
              if (contributor !== execution || version !== generation) return;
              contribution = state;
              if (state.phase === 'failed') error = state.error;
              supplier?.refreshAdvertisement(); refreshCapabilities(supplierTransport); notify();
            } });
          contributor = execution; sharing = true; error = '';
          contribution = { ...execution.getState(), phase: 'loading' };
          active = build(model, undefined, execution, governed); supplier = active; notify();
          await active.connect();
          if (closed || contributor !== execution || version !== generation) throw new Error('Contribution stopped');
          shareComputeWithFilePeers();
          await execution.prepare();
          servingModel = { model, execution, governed };
          void startCreditContribution(model, execution, governed);
        } catch (cause) {
          governed?.close();
          let cleanupFailure;
          try { await closeContributionOwners([active, execution]); } catch (cleanup) { cleanupFailure = cleanup; }
          if (active && supplier === active) {
            supplier = null; contributor = null; sharing = false;
            contribution = { ...execution.getState(), phase: 'failed' }; error = cause.message;
          }
          if (!active && !closed && version === generation && epoch === contributionEpoch) {
            contribution = { ...contribution, phase: 'failed', ready: false, error: cause.message };
            error = cause.message;
          }
          if (cleanupFailure) throw new AggregateError([cause, cleanupFailure], 'Contribution opening and cleanup failed');
          throw cause;
        } finally { sharingConnection = null; notify(); }
      });
      await sharingConnection;
    },
    stop({ preserveChoice = false } = {}) {
      if (!preserveChoice) { computeEnabled = false; storage?.setItem(PRODUCER_COMPUTE_CHOICE, 'false'); }
      return stopContribution();
    },
    /**
     * Pause all: both saved choices turn off before either cleanup starts, and both cleanups run even when
     * one fails, so a failed GPU release can never leave file sharing on or the choice unsaved across a reload.
     */
    async pauseContribution() {
      if (closed) throw new Error('Network is closed');
      computeEnabled = false;
      storage?.setItem(PRODUCER_COMPUTE_CHOICE, 'false');
      fileEpoch++;
      filesEnabled = false;
      storage?.setItem(PRODUCER_FILES_CHOICE, 'false');
      notify();
      const results = await Promise.allSettled([
        Promise.resolve().then(() => api.stop({ preserveChoice: true })),
        Promise.resolve().then(() => api.stopFiles({ persist: false }))
      ]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    },
    async allowCachedFiles(enabled) {
      if (closed) throw new Error('Network is closed');
      if (!enabled) return api.stopFiles();
      const wasOff = !filesEnabled;
      filesEnabled = true; storage?.setItem(PRODUCER_FILES_CHOICE, 'true'); notify();
      if (wasOff && !paused) weightSupply?.resumeCachedFiles();
      return api.shareCachedModels(cachedModels);
    },
    /**
     * Turn earning service credits on or off for this browser. On needs an enrolled browser (the account view enrolls
     * it first); the credited connection opens with the model this tab is already serving, and off closes only it.
     */
    async allowEarning(enabled) {
      if (closed) throw new Error('Network is closed');
      earningEnabled = enabled === true;
      storage?.setItem(NETWORK_CHOICES.earnServiceCredits.storageKey, String(earningEnabled));
      if (!earningEnabled) { await stopCreditContribution(); notify(); return; }
      notify();
      await resumeCreditContribution();
    },
    async allowCachedCompute(enabled) {
      if (closed) throw new Error('Network is closed');
      if (!enabled) return api.stop();
      computeEnabled = true; storage?.setItem(PRODUCER_COMPUTE_CHOICE, 'true'); notify();
      if (paused || !automaticAllowed) return;
      return api.shareCachedModels(cachedModels);
    },
    shareCachedModels(models) {
      cachedModels = models.map(({ id, identity }) => ({ id, identity }));
      if (cachedSharing) return cachedSharing;
      // An assigned ordered stage owns this browser's GPU and pieces; a requester-only ordered browser (no stage) may
      // still offer cached files and a whole model, as share() allows. Returning here for it made both switches do nothing.
      if (closed || paused || !automaticAllowed || ordered?.stage || canonical || (!computeEnabled && !filesEnabled)) return Promise.resolve();
      const model = automaticSharingModel(LOCAL_DOPPLER_MODELS, cachedModels);
      if (!model) return Promise.resolve();
      cachedSharing = (async () => {
        await connect({ automatic: true });
        if (closed || paused) return;
        if (filesEnabled && !startingFileDownload && !modelFiles?.getState().sharing && !modelFiles?.getState().preparing) {
          try { await api.shareFiles(model, true, { mode: 'cached-only' }, { automatic: true }); }
          catch (cause) { error = cause.message; notify(); }
        }
        if (closed || paused) return;
        if (computeEnabled && navigator.gpu && !sharing && !stopping && !sharingConnection) {
          await api.share(model.id, true, [], { cacheOnly: true });
        }
      })().catch(cause => { error = cause.message; notify(); }).finally(() => { cachedSharing = null; });
      return cachedSharing;
    },
    async close() { closed = true; releaseCheck.stop(); eventTarget?.removeEventListener?.('storage', syncSettings); await disconnect({ automatic: true }); await cachedSharing; }
  });
  // A second tab may change an opt-out while this computer is serving. Read the owner's
  // latest value and settle local work without writing the event back to storage.
  function syncSettings(event) {
    if (closed) return;
    const applies = setting => storageEventAffectsKey(storage, event, setting.storageKey);
    if (![NETWORK_CHOICES.publicNetwork, NETWORK_CHOICES.helpPeersConnect, NETWORK_CHOICES.answerRequests, NETWORK_CHOICES.shareModelFiles,
      NETWORK_CHOICES.earnServiceCredits].some(applies)) return;
    const run = work => void work.catch(cause => { error = cause.message; notify(); });
    if (applies(NETWORK_CHOICES.publicNetwork)) {
      const enabled = readNetworkChoice(storage, NETWORK_CHOICES.publicNetwork);
      if (enabled === paused) {
        paused = !enabled;
        run(enabled ? connect({ automatic: true }).then(() => api.shareCachedModels(cachedModels)) : disconnect({ automatic: true }));
      }
    }
    if (applies(NETWORK_CHOICES.helpPeersConnect)) {
      const enabled = readNetworkChoice(storage, NETWORK_CHOICES.helpPeersConnect);
      if (introductionAssistance !== enabled) api.allowIntroductions(enabled, { persist: false });
    }
    if (applies(NETWORK_CHOICES.answerRequests)) {
      const enabled = readNetworkChoice(storage, NETWORK_CHOICES.answerRequests);
      if (computeEnabled !== enabled) {
        computeEnabled = enabled;
        run(enabled ? api.shareCachedModels(cachedModels) : stopContribution());
      }
    }
    if (applies(NETWORK_CHOICES.shareModelFiles)) {
      const enabled = readNetworkChoice(storage, NETWORK_CHOICES.shareModelFiles);
      if (filesEnabled !== enabled) {
        filesEnabled = enabled;
        if (enabled && !paused) weightSupply?.resumeCachedFiles();
        run(enabled ? api.shareCachedModels(cachedModels) : api.stopFiles({ persist: false }));
      }
    }
    if (applies(NETWORK_CHOICES.earnServiceCredits)) {
      const enabled = readNetworkChoice(storage, NETWORK_CHOICES.earnServiceCredits);
      if (earningEnabled !== enabled) {
        earningEnabled = enabled;
        run(enabled ? resumeCreditContribution() : stopCreditContribution());
      }
    }
    notify();
  }
  eventTarget?.addEventListener?.('storage', syncSettings);
  return api;
}
