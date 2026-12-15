#!/usr/bin/env node
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { inspectDeviceMemory } from 'dopplerx/partitions';
import { getDevice, getKernelCapabilities } from 'dopplerx/tooling/device';
import { requestExecutionPolicy, assertAvailableExecutionPolicy, plaintextExecutionRoute, bindExecutionRoute, sameExecutionBinding, EXECUTION_BACKENDS } from '../../shared/vendor/reploid/chat/execution-policy.js';
import { createInference, executionError, EXECUTION_ERROR_CODES } from '../../shared/vendor/reploid/inference/index.js';
import { signGenerationTerminal } from '../../shared/vendor/reploid/artifacts/generation-terminal.js';
import { hashJson } from '../../shared/vendor/reploid/artifacts/signatures.js';
import { createNativeParticipant, createNativeRtcAdapter, createNativeGpuHost, readNativeRoomTokenFile } from '../native-participant.js';
import { openNativeOwnerControls } from '../native-owner/controls.js';
import custodyPolicy from '../../shared/config/chat-files.json' with { type: 'json' };
import bootstrap from '../../shared/config/swarm-bootstrap.json' with { type: 'json' };
import { startFleetBrowserBridge } from './browser-bridge.js';
import { startFleetTextApi } from './text-api.js';
import { createFleetClient } from './service.js';
import { createFleetRequester, buildFleetRequestOutcome } from './requester.js';
import { heldStatementProblem, readPinnedCoordinatorKey, takeSettlementStatement } from './held-statement.js';
import { isCompletedOutcome } from './outcomes.js';
import { buildTradeExport, buildTradeReceipt } from './trade-records.js';
import { openTradeRecordStore, summarizeTradeRecords } from './trade-record-store.js';
import { MESH_OPERATION_SETTLEMENT_RECORDS_SCHEMA } from '../../shared/vendor/reploid/mesh/operation-envelope.js';
import { createStageHistory } from './stage-history.js';
import { openStageOwner } from './stage-owner.js';
import { createFleetExecutionAdmission } from './execution-admission.js';
import { openStageTokenWitness } from './stage-token-witness.js';
import { createFairLaneScheduler } from './fair-lane-scheduler.js';
import { computerFromLedgerRow, isComputer } from '../computer-records.js';
export { createFairLaneScheduler } from './fair-lane-scheduler.js';
import { assert, digest, fleetCreditQuote, text, same } from './contract.js';
import { openComputerIdentity, readOwnFile } from './computer-identity.js';
import { partitionAdapterIdentities } from '../../shared/vendor/reploid/mesh/partitions/partition-contract.js';
import { createAttemptEvidenceSigner } from '../../shared/vendor/reploid/mesh/partitions/partition-attempt-evidence.js';
import { meshOperationOffer } from '../../shared/vendor/reploid/mesh/operation-envelope.js';

export { openComputerIdentity, readOwnFile };

// Owner commands may name exact adapter identities or provide their pinned descriptors. Only configured
// descriptors reach execution. Omitting the adapter selects the base even when a paid variant is listed first.
function configuredVariant(entries, model) {
  if (!model) return undefined;
  const selected = partitionAdapterIdentities(model);
  const ids = model.adapterIdentities ?? selected;
  assert(Array.isArray(ids) && ids.length <= 1 && ids.every(digest)
    && (model.adapters === undefined || same(selected, ids)), 'Conflicting or invalid requested adapter identities');
  return entries.find(entry => entry.model.id === model.id && entry.model.identity === model.identity
    && same(partitionAdapterIdentities(entry.model), ids));
}

export function activeProviderRequests(state) {
  if (!state) return 0;
  const reservations = state.reservations?.records || state.resident?.reservations?.records || [];
  return Math.max(['executing', 'loading', 'stopping', 'draining'].includes(state.phase) ? 1 : 0,
    state.reservations?.active || 0, state.unsettledOwners || 0, state.queue?.queued || 0,
    reservations.filter(row => row.settledAt === null).length,
    (state.attempts || []).filter(row => row.cleanupSettledAt == null).length,
    state.unknownAttempts?.length || 0);
}

let cachedHostFreeBytes = null;
let lastHostFreeRefreshAt = 0;
let hostFreeRefreshInFlight = null;

function sampleHostFreeBytesAsync() {
  if (hostFreeRefreshInFlight) return hostFreeRefreshInFlight;
  const finish = (value) => {
    if (Number.isSafeInteger(value) && value > 0) cachedHostFreeBytes = Math.min(os.totalmem(), value);
    lastHostFreeRefreshAt = Date.now();
    hostFreeRefreshInFlight = null;
  };
  if (process.platform === 'darwin') {
    hostFreeRefreshInFlight = new Promise((resolve) => {
      execFile('vm_stat', [], { encoding: 'utf8', timeout: 1000 }, (err, output) => {
        if (!err && output) {
          const pageSize = Number(output.match(/page size of (\d+) bytes/i)?.[1] || 0);
          const pages = label => Number(output.match(new RegExp(`${label}:\\s+(\\d+)\\.`))?.[1] || 0);
          const reclaimable = pageSize > 0 ? (pages('Pages free') + pages('File-backed pages')) * pageSize : 0;
          finish(reclaimable);
        } else finish(0);
        resolve();
      });
    });
  } else if (process.platform === 'linux') {
    hostFreeRefreshInFlight = fs.readFile('/proc/meminfo', 'utf8')
      .then((meminfo) => {
        const availableKb = Number(meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m)?.[1] || 0);
        finish(availableKb > 0 ? availableKb * 1024 : 0);
      })
      .catch(() => finish(0));
  } else {
    lastHostFreeRefreshAt = Date.now();
    return null;
  }
  return hostFreeRefreshInFlight;
}

function availableHostBytes() {
  const fallback = os.freemem();
  if ((process.platform === 'darwin' || process.platform === 'linux') && Date.now() - lastHostFreeRefreshAt >= 5000) {
    sampleHostFreeBytesAsync();
  }
  return cachedHostFreeBytes && cachedHostFreeBytes > fallback ? Math.min(os.totalmem(), cachedHostFreeBytes) : fallback;
}

export function fleetHardwareSnapshot() {
  const device = getDevice(), memory = inspectDeviceMemory();
  return { platform: process.platform, totalHostBytes: os.totalmem(), freeHostBytes: availableHostBytes(),
    processResidentBytes: process.memoryUsage().rss,
    adapter: device ? getKernelCapabilities().adapterInfo : null,
    maxStorageBufferBindingSize: device?.limits.maxStorageBufferBindingSize ?? null,
    maxBufferSize: device?.limits.maxBufferSize ?? null,
    gpuBuffers: memory && { scope: memory.scope, liveBytes: memory.liveBytes, peakBytes: memory.peakBytes,
      maxBytes: memory.maxBytes, categories: memory.categories } };
}

/**
 * Each directory row with its canonical computer record (contracts/computer-records.js): the ledger's own when it
 * states a valid one, else read from the row's older fields, as a ledger that predates the record writes them.
 */
export function withComputerRecords(computers) {
  return computers.map(row => {
    if (isComputer(row?.computer)) return row;
    try { return { ...row, computer: computerFromLedgerRow(row) }; } catch { return { ...row, computer: null }; }
  });
}

/** A direct reply proves this requester process is online, not that it contributes GPU capacity. */
export function includeRequesterPresence(computers, state, at) {
  return computers.map(computer => computer.id !== state.computerId ? computer : {
    ...computer, online: true, observedAt: at, requester: true,
    activeRequests: Math.max(computer.online ? computer.activeRequests || 0 : 0, state.activeRequests),
    ...(state.queuedRequests > 0 ? { queuedRequests: state.queuedRequests } : {}),
    preparing: state.preparing,
    ...(!computer.online ? { resident: null, freeHostBytes: state.hardware.freeHostBytes } : {})
  });
}

/**
 * A serving host's presence on its ledger. A self-serve ledger lists another account's computer only while it reports
 * capacity (`observe`, sent by hosts that follow placement) or presence; a host started from `join`'s settings or by
 * `trade.js earner` follows no placement, so without this no other account's requester could ever send it a request.
 * Reports at a third of the period the ledger says a report lasts. A ledger that predates presence is told once and
 * left alone; any other failure is retried on the same schedule.
 */
export function startFleetPresence({ credits, computerId, participantId, onWarning = () => {}, fallbackMs = 10000 }) {
  let timer = null, stopped = false;
  const report = async () => {
    timer = null;
    let next = fallbackMs;
    try {
      const reply = await credits.call('present', { id: computerId, participantId, observedAt: Date.now() });
      if (Number.isSafeInteger(reply?.expiresInMs) && reply.expiresInMs > 0) next = Math.max(1000, Math.floor(reply.expiresInMs / 3));
    } catch (error) {
      if (/Unknown fleet operation/.test(error.message)) {
        onWarning('This ledger takes no presence reports: a self-serve ledger lists this computer to other accounts only while it follows placement.');
        return;
      }
    }
    if (!stopped) { timer = setTimeout(report, next); timer.unref?.(); }
  };
  const first = report();
  return { first, stop() { stopped = true; clearTimeout(timer); timer = null; } };
}

/** One process owns one GPU host. Model changes drain the old resident before preparing another. */
export async function openFleetNativeHost({ configuration, loadRtc = () => import('@roamhq/wrtc'), loadSocket = () => import('ws'),
  loadGpu = () => import('webgpu'), onChange = () => {},
  // A rehearsal or a test replaces the whole-model runtime with a scripted one. It is a code argument only: no
  // configuration file can name it, so a host started from its configuration always runs the real model.
  createWholeModel = undefined,
  retainGovernedAdapter = false,
  privateCustodyPrefill = null,
  onFileServed = undefined,
  supplyTo = undefined,
  requesterModels = null }) {
  const config = structuredClone(configuration);
  assert(config.schema === 'reploid.fleet-native/v1' && text(config.computerId) && text(config.name)
    && Array.isArray(config.models) && config.models.length > 0
    && config.models.every(row => ['partition', 'whole-model'].includes(row.mode)), 'Explicit fleet native configuration required');
  assert(text(config.roomId) && config.roomId !== bootstrap.publicRoomId && config.roomTokenFile,
    'Operator fleet models require an explicit private room');
  assert(config.hostCandidatesOnly === undefined || typeof config.hostCandidatesOnly === 'boolean',
    'hostCandidatesOnly must be a boolean');
  // Owner policy: send whole-model requests only to a contributor that signs the settlement records.
  assert(config.requireVerifiableCharge === undefined || typeof config.requireVerifiableCharge === 'boolean',
    'requireVerifiableCharge must be a boolean');
  assert(config.tradeRecordsDirectory === undefined || typeof config.tradeRecordsDirectory === 'string' && path.isAbsolute(config.tradeRecordsDirectory),
    'Absolute trade-records directory required');
  assert(config.cacheDirectory === undefined || path.isAbsolute(config.cacheDirectory), 'Absolute piece cache directory required');
  assert(config.maxCacheBytes === undefined || (config.cacheDirectory && Number.isSafeInteger(config.maxCacheBytes) && config.maxCacheBytes > 0),
    'maxCacheBytes requires a piece cache directory and a positive integer byte count');
  // The ledger's published coordinator key, when this host's owner pinned it (coordinator-key.js). Settlement statements
  // are then taken from that key only.
  const ledgerCoordinatorKey = await readPinnedCoordinatorKey(config.ledgerCoordinatorKey);
  const identity = await openComputerIdentity(config.identityFile);
  const tokenWitness = config.localTokenWitness ? await openStageTokenWitness(config.localTokenWitness,
    { roomId: config.roomId, participantId: identity.peerId }) : null;
  const [rtcModule, socketModule] = await Promise.all([loadRtc(), loadSocket()]);
  const rtc = createNativeRtcAdapter(rtcModule.default ?? rtcModule), Socket = socketModule.default ?? socketModule.WebSocket;
  class WebSocket extends Socket { constructor(url) { super(url, { origin: config.origin || 'http://localhost:8000' }); } }
  const serviceCa = config.serviceCaFile ? (assert(path.isAbsolute(config.serviceCaFile), 'Absolute service CA certificate path required'),
    await fs.readFile(config.serviceCaFile)) : null;
  const gpu = createNativeGpuHost(loadGpu, { onBackend: report => onChange({ gpuBackend: report }) }), credits = config.serviceUrl ? createFleetClient({ url: config.serviceUrl, identity, ca: serviceCa,
    outboxFile: path.join(path.dirname(config.identityFile), 'service-credit-outbox.json') }) : null;
  const owner = config.ownerPolicyFile ? await openNativeOwnerControls({ file: config.ownerPolicyFile, custody: custodyPolicy,
    readGpuBuffers: async () => (await import('dopplerx/partitions')).inspectDeviceMemory() }) : null;
  const roomToken = config.roomTokenFile ? process.getuid ? await readNativeRoomTokenFile(config.roomTokenFile)
    : (await readOwnFile(config.roomTokenFile)).replace(/\r?\n$/, '') : null;
  let participant = null, selected = null, preparing = false, closed = false, lastError = null, preparedAt = null, presence = null;
  // Opt-in: the coordinator's measured order over whole-model providers, refreshed before each credited request.
  const providerRanking = { order: [], estimates: [] };
  const requests = new Map(), outcomesByAttempt = new Map(), outcomesByReservation = new Map();
  // The signed settlement records of the whole-model requests this host asked for or served, kept on disk beside its
  // identity (trade-record-store.js): they survive a restart and are what `tradeRecords` exports. `settlementRecords`
  // is the live view of this process's recent requests, whose records can still grow (a close that arrives after a stop).
  const tradeStore = credits ? await openTradeRecordStore({
    directory: config.tradeRecordsDirectory ?? path.join(path.dirname(config.identityFile), 'trade-records') }) : null;
  const settlementRecords = new Map(), recordTimers = new Set();
  const persistRecords = (role, value) => (tradeStore ? tradeStore.save({ role, ...value })
    .catch(error => { onChange({ warning: 'Trade records were not saved: ' + error.message }); return null; }) : Promise.resolve(null));
  const persistRequested = (reservationId, read) => {
    const held = read();
    return persistRecords('requester', { reservationId, records: held.records, policy: held.policy, reason: held.records.length ? null : held.reason ?? null });
  };
  const keepSettlementRecords = ({ reservationId, read }) => {
    settlementRecords.delete(reservationId); settlementRecords.set(reservationId, read);
    while (settlementRecords.size > 128) settlementRecords.delete(settlementRecords.keys().next().value);
    persistRequested(reservationId, read);
    // The provider's acceptance and its close reach the live records after this call (the close even after a stop
    // ended the request here), so the file is brought up to date a few times; each save only adds what is new.
    for (const delay of [1000, 5000, 30000]) {
      const timer = setTimeout(() => { recordTimers.delete(timer); if (!closed) persistRequested(reservationId, read); }, delay);
      timer.unref?.(); recordTimers.add(timer);
    }
  };
  /** One reservation's records as this host holds them on disk, in the shape the requester reports them (requester.js). */
  const heldRecords = async id => {
    const live = settlementRecords.get(id);
    if (live) await persistRequested(id, live);
    const file = await tradeStore?.read(id) ?? null;
    const none = reason => ({ value: { reservationId: id, label: 'no-verifiable-receipt', reason, missing: ['terms', 'acceptance', 'close', 'acknowledgment'], policy: null, records: [] }, file: null });
    if (file?.unreadable) return none('records-file-unreadable');
    if (!file) {
      // Nothing on disk: the live view if this process still has one (a store that could not be written), else nothing.
      const held = live?.();
      return held ? { value: held, file: null } : none('records-not-held');
    }
    if (!file.records.length) return none(file.reason ?? 'records-not-held');
    const summary = summarizeTradeRecords(file.records, id);
    return { file, value: { schema: MESH_OPERATION_SETTLEMENT_RECORDS_SCHEMA, reservationId: id, label: summary.complete ? 'signed-records' : 'no-verifiable-receipt',
      attemptId: summary.attemptId, requesterId: summary.requesterId, providerId: summary.providerId, missing: summary.missing, acknowledged: summary.acknowledged,
      stopped: summary.stopped, faulted: summary.faulted, ...(summary.complete ? {} : { reason: file.reason ?? 'provider-records-missing' }),
      role: file.role, policy: file.policy, records: file.records } };
  };

  function recordOutcome(outcome) {
    if (!outcome) return outcome;
    if (outcome.attemptId) {
      outcomesByAttempt.delete(outcome.attemptId);
      outcomesByAttempt.set(outcome.attemptId, outcome);
      while (outcomesByAttempt.size > 128) outcomesByAttempt.delete(outcomesByAttempt.keys().next().value);
    }
    if (outcome.reservationId) {
      outcomesByReservation.delete(outcome.reservationId);
      outcomesByReservation.set(outcome.reservationId, outcome);
      while (outcomesByReservation.size > 128) outcomesByReservation.delete(outcomesByReservation.keys().next().value);
    }
    return outcome;
  }
  const lookupOutcome = id => outcomesByReservation.get(id) ?? outcomesByAttempt.get(id) ?? null;
  const resolveProviderId = (_reservationId, binding) => {
    const target = binding?.providers?.[0]?.participantId;
    if (!target) return null;
    const peers = participant?.getNetworkState()?.peers || [];
    return peers.find(peer => peer.participantId === target)?.peerId ?? null;
  };

  function findMatchingRoute(requested, allowPartitionFallback = false) {
    const available = (participant?.getState()?.models || []).filter(model => model.id === requested.id
      && model.identity === requested.identity
      && (requested.partition ? model.availability === 'ready' : ['ready', 'busy'].includes(model.availability))
      && same(partitionAdapterIdentities(model), partitionAdapterIdentities(requested)));
    return requested.partition ? available.find(model => same(model.partition, requested.partition))
      : available.find(model => !model.partition) || (allowPartitionFallback ? available.find(model => model.partition && model.availability === 'ready') : null);
  }

  function freeDispatchSlots(chosen, activeProvidersByAttempt, startingDispatches) {
    if (!chosen) return 0;
    const busyKeys = new Set();
    for (const value of activeProvidersByAttempt.values()) {
      for (const key of Array.isArray(value) ? value : [value]) {
        if (typeof key === 'string' && key) busyKeys.add(key);
      }
    }
    if (chosen.partition) {
      return chosen.availability === 'ready' && busyKeys.size === 0 && startingDispatches === 0 ? 1 : 0;
    }
    const peers = participant?.getNetworkState()?.peers || [];
    const matching = peers.filter(peer => peer.readiness === 'ready' && peer.model === chosen.id
      && (!chosen.identity || peer.modelIdentity === chosen.identity));
    if (matching.length > 0) {
      const seenParticipants = new Set();
      const freePeers = matching.reduce((sum, peer) => {
        const participantKey = peer.participantId || peer.peerId;
        if (busyKeys.has(peer.peerId) || (participantKey && (busyKeys.has(participantKey) || seenParticipants.has(participantKey)))) return sum;
        if (participantKey) seenParticipants.add(participantKey);
        const slots = Number.isSafeInteger(peer.availableSlots) && peer.availableSlots > 0 ? peer.availableSlots : 0;
        return sum + slots;
      }, 0);
      return Math.max(0, freePeers - startingDispatches);
    }
    return chosen.availability === 'ready' && busyKeys.size === 0 && startingDispatches === 0 ? 1 : 0;
  }

  const laneScheduler = createFairLaneScheduler({
    enabled: config.followPlacement === true,
    capacityWaitMs: config.capacityWaitMs,
    canDrain: () => !closed && !preparing,
    findRoute: findMatchingRoute,
    freeSlots: freeDispatchSlots,
    onPoll: () => publishDemand()
  });
  const acquireDispatchSlot = options => laneScheduler.acquire(options);
  const drainRequesterQueue = () => laneScheduler.drain();
  const stageHistory = createStageHistory({ credits, participantId: identity.peerId,
    notify: () => { if (!closed) onChange(state()); }, pollMs: config.pollMs ?? 5000 });
  const executionState = () => stageHistory.view(participant?.getState() ?? null);
  const state = () => ({ computerId: config.computerId, name: config.name, participantId: identity.peerId,
    selected: selected && { modelId: selected.model.id, modelIdentity: selected.model.identity, mode: selected.mode },
    preparing, activeRequests: requests.size, queuedRequests: laneScheduler.queuedCount(), error: lastError, hardware: fleetHardwareSnapshot(),
    execution: executionState(), network: participant?.getNetworkState() ?? null });

  const stageOwner = credits && config.models.some(entry => entry.mode === 'partition' && entry.ordered?.stage)
    ? await openStageOwner({ file: config.identityFile + '.stage-owner.sqlite', participantId: identity.peerId,
      roomId: config.roomId, serviceUrl: config.serviceUrl, signer: createAttemptEvidenceSigner({ identity }) }) : null;
  let startupProviderCleaned = false;
  async function reconcileCredits() {
    if (!credits) return [];
    const results = stageOwner ? await stageOwner.recover(credits) : [];
    if (!startupProviderCleaned && !participant && !preparing) {
      try {
        const orphaned = await credits.call('providerOpenMine', {});
        for (const row of orphaned) {
          if (row.binding?.providers?.[0]?.participantId !== identity.peerId) continue;
          const terminal = await signGenerationTerminal({
            requestId: row.binding.executionId,
            provider: identity.peerId,
            consumer: row.binding.consumer,
            model: row.binding.model.id,
            modelIdentity: row.binding.model.identity,
            adapterIdentities: row.binding.model.adapterIdentities || [],
            inputDigest: row.binding.inputDigest
          }, 'failed', identity);
          results.push(await credits.collect(row.id, { terminal }));
        }
        startupProviderCleaned = true;
      } catch {
        // Retry startup provider orphan cleanup on the next pre-mesh reconcile if service was unreachable.
      }
    }
    const reconciled = await credits.reconcile(requests.size === 0 ? { activeIds: [] } : {});
    await stageHistory.refresh(participant?.getState());
    for (const row of reconciled) {
      if (!results.some(prior => prior.id === row.id)) results.push(row);
    }
    return results;
  }
  await reconcileCredits().catch(() => {});

  async function select(index, contribute) {
    assert(!closed && !preparing && requests.size === 0, 'Computer is busy or closing');
    const entry = config.models[index]; assert(entry, 'Model is outside owner preferences');
    // A whole-model entry loads the model to serve it; that process has no requester, so it can never ask other
    // computers and would wait for providers it will never see.
    assert(entry.mode !== 'whole-model' || contribute, `Model entry ${index} uses mode "whole-model", which serves this model and cannot ask other`
      + ' computers for it. To ask for it, set that entry\'s mode to "partition" with "ordered": null (the requester role);'
      + ' to serve it, select it with contribution on (initialContribution: true).');
    if (credits && participant?.getState()?.unknownAttempts?.length) {
      preparing = true;
      try { await stageHistory.refresh(participant.getState()); }
      finally { preparing = false; }
      assert(!closed && requests.size === 0, 'Computer is busy or closing');
    }
    const activity = executionState();
    assert(activeProviderRequests(activity) === 0, 'Active provider cannot move');
    preparing = true; lastError = null;
    presence?.stop(); presence = null;
    if (select.announceTimer) { clearInterval(select.announceTimer); select.announceTimer = null; }
    try {
      if (participant) await participant.close();
      participant = null; selected = null;
      // With a piece cache, a whole-model directory that lacks its manifest is completed from authorized peers
      // before loading; the fill verifies every piece and file against the model's pinned identities.
      const fillable = Boolean(config.cacheDirectory) && entry.mode === 'whole-model' && entry.fillFromPeers === true;
      const manifestIdentity = async () => 'sha256:' + createHash('sha256')
        .update(await fs.readFile(path.join(entry.directory, 'manifest.json'))).digest('hex');
      const present = await fs.access(path.join(entry.directory, 'manifest.json')).then(() => true, () => false);
      assert(present || fillable, `No model files in ${entry.directory}: download ${entry.model.id} there before serving it`);
      if (present) assert(await manifestIdentity() === entry.model.identity, 'Owner-selected model manifest changed');
      participant = await createNativeParticipant({ model: entry.model, modelDirectory: entry.directory, identity, rtc, WebSocket,
        signalingUrl: config.signalingUrl, roomId: config.roomId, roomToken, nativeGpu: request => gpu.open(request),
        ...(config.hostCandidatesOnly ? { getRtcConfig: () => ({ iceServers: [], iceTransportPolicy: 'all' }) } : {}),
        cacheDirectory: config.cacheDirectory ?? null, maxCacheBytes: config.maxCacheBytes,
        owner, executionMode: entry.mode, ordered: entry.ordered ?? null,
        // One computer earns by serving and spends what it earned, without stopping either.
        requestWhileServing: Boolean(credits),
        ...(tokenWitness && entry.ordered ? { localStageWitness: tokenWitness } : {}),
        rankProviders: () => config.rankProviders === true && providerRanking.order.length ? providerRanking.order : null,
        onModelFill: progress => onChange({ modelFill: progress }),
        executionAdmission: credits ? createFleetExecutionAdmission({ credits, model: entry.model, stageOwner: entry.ordered?.stage ? stageOwner : null }) : null,
        // As a provider: this host's own copy of each charged request's signed records, written as it signs them.
        onSettlementRecords: value => persistRecords('provider', { reservationId: value.reservationId, records: value.records }),
        ...(createWholeModel ? { createWholeModel } : {}),
        ...(retainGovernedAdapter === true || entry.retainGovernedAdapter === true ? { retainGovernedAdapter: true } : {}),
        ...(privateCustodyPrefill ? { privateCustodyPrefill } : {}),
        ...(onFileServed ? { onFileServed } : {}),
        ...(supplyTo !== undefined ? { supplyTo } : {}),
        ...(requesterModels ? { requesterModels } : {}),
        generationJournalFile: path.join(path.dirname(config.identityFile), 'generation.sqlite'),
        logger: { info() {}, log() {}, debug() {}, warn: (...args) => onChange({ warning: args.join(' ') }), error: (...args) => onChange({ error: args.join(' ') }) },
        onChange: () => { drainRequesterQueue(); onChange(state()); } });
      selected = entry;
      if (contribute) await participant.contribute(true);
      assert(participant.getState()?.phase !== 'failed', participant.getState()?.error || 'Model preparation failed');
      if (contribute && fillable && !present) assert(await manifestIdentity() === entry.model.identity, 'Filled model manifest differs from the selected model');
      // Supplying this model's pieces to other computers in the room is a separate owner choice.
      if (config.cacheDirectory && (entry.shareFiles === true || (contribute && entry.mode === 'whole-model' && entry.shareModelFiles === true))) {
        await participant.shareFiles(true);
        select.announceTimer = setInterval(() => { try { participant?.announceFiles?.(); } catch {} }, 1000);
        select.announceTimer.unref?.();
      }
      // Serving now: other accounts' requesters can find this computer on a self-serve ledger while it reports itself.
      if (contribute && credits) presence = startFleetPresence({ credits, computerId: config.computerId, participantId: identity.peerId,
        onWarning: warning => onChange({ warning }) });
      preparedAt = Date.now(); return state();
    } catch (error) { lastError = error.message; throw error; }
    finally { preparing = false; drainRequesterQueue(); onChange(state()); }
  }
  let observationLifetimeMs = null, planAsksChange = false;
  /**
   * How long the automatic loop waits before its next round with the ledger. Each round is ledger requests whether
   * or not anything changed, so a host with no request running or queued, nothing loading and no change asked by
   * the last plan waits a third of the time the ledger said its observation stays listed, never less than
   * `pollMs`. A busy host, or one whose ledger states no lifetime, waits `pollMs`.
   */
  function reconcileDelay(pollMs) {
    const idle = requests.size === 0 && laneScheduler.queuedCount() === 0 && !preparing && !planAsksChange;
    return fleetReconcileDelay({ pollMs, observationLifetimeMs, idle });
  }
  async function reconcile() {
    assert(credits && config.observationFile, 'Configured credit service and measured envelopes required for automatic placement');
    await reconcileCredits();
    const observation = JSON.parse(await fs.readFile(config.observationFile, 'utf8'));
    // Generated after the package closure is collected; it cannot hash itself as an input.
    const delivery = await fs.readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'native-delivery.json'));
    observation.softwareIdentity = 'sha256:' + createHash('sha256').update(delivery).digest('hex');
    const activity = executionState();
    const hardware = fleetHardwareSnapshot();
    observation.id = config.computerId; observation.participantId = identity.peerId; observation.observedAt = Date.now();
    observation.preparing = preparing;
    observation.activeRequests = requests.size + activeProviderRequests(activity);
    // Requester work and unsettled receipts are ownership, not compute queue occupancy.
    observation.deviceQueue = selected?.mode === 'whole-model' && activity?.deviceQueue
      ? structuredClone(activity.deviceQueue) : null;
    const residentActive = Boolean(selected && (activity?.ready || ['ready', 'executing', 'draining'].includes(activity?.phase)));
    const residentHostBytes = residentActive ? (hardware.processResidentBytes ?? 0) : 0;
    const ownedHostBudget = Math.min(observation.preferences.maxHostBytes,
      owner?.policy.memory?.maxProcessResidentBytes ?? observation.preferences.maxHostBytes);
    observation.freeHostBytes = Math.max(0, Math.min(hardware.freeHostBytes, ownedHostBudget - residentHostBytes));
    observation.capacityScope = 'owned-gpu-buffer-budget';
    const ownedBudget = Math.min(observation.preferences.maxGpuBytes, owner?.policy.memory?.maxGpuBufferBytes ?? observation.preferences.maxGpuBytes);
    observation.freeGpuBytes = Math.max(0, ownedBudget - (hardware.gpuBuffers?.liveBytes ?? 0));
    if (hardware.maxStorageBufferBindingSize !== null) observation.maxStorageBufferBindingSize = hardware.maxStorageBufferBindingSize;
    const contextCache = activity?.contextCache ?? null;
    observation.resident = residentActive ? {
      modelIdentity: selected.model.identity, mode: selected.mode,
      preparedAt, planId: selected.model.partitionPlanId ?? null, stageIndex: selected.ordered?.stage?.index ?? null,
      gpuBytes: hardware.gpuBuffers?.liveBytes ?? 0,
      peakGpuBytes: hardware.gpuBuffers?.peakBytes ?? 0,
      hostBytes: residentHostBytes,
      ...(contextCache ? { cachedContexts: contextCache.entries, contextCacheBytes: contextCache.allocatedBytes } : {})
    } : null;
    const observed = await credits.call('observe', observation);
    observationLifetimeMs = Number.isSafeInteger(observed?.expiresInMs) && observed.expiresInMs > 0 ? observed.expiresInMs : null;
    const plan = await credits.call('plan', {}), decision = plan.decisions.find(row => row.computerId === config.computerId);
    planAsksChange = decision?.action === 'stop' || decision?.action === 'prepare';
    if (decision?.action === 'stop' && observation.activeRequests === 0 && participant) {
      presence?.stop(); presence = null;
      await participant.stop();
    }
    if (decision?.action === 'prepare' && observation.activeRequests === 0) {
      const index = config.models.findIndex(entry => entry.model.id === decision.modelId && entry.model.identity === decision.modelIdentity
        && entry.mode === decision.mode && (entry.model.partitionPlanId ?? null) === decision.planId
        && (entry.ordered?.stage?.index ?? null) === decision.stageIndex);
      assert(index >= 0, 'Plan does not match an owner-approved runtime configuration');
      await select(index, true);
    }
    return plan;
  }
  async function publishDemand() {
    if (!credits || config.followPlacement !== true) return;
    const demand = new Map();
    for (const { request, since } of requests.values()) {
      const key = request.model.id + request.model.identity, prior = demand.get(key);
      // This is a scheduling estimate, never a token meter or a credit charge.
      const promptTokens = Math.max(1, Math.ceil(Buffer.byteLength(request.messages.map(row => row.content).join('\n')) / 4));
      demand.set(key, { id: request.model.id, identity: request.model.identity, queued: (prior?.queued || 0) + 1,
        since: Math.min(prior?.since ?? since, since), promptTokens: Math.max(prior?.promptTokens || 0, promptTokens),
        outputTokens: config.maxOutputTokens, estimate: 'input-utf8-bytes-div4' });
    }
    await credits.call('demand', { id: config.computerId, requests: [...demand.values()] });
  }
  const textParticipant = Object.freeze({
    roomId: config.roomId,
    executionClass: 'private-pool',
    partitionOutputLimit(model) {
      const entry = config.models.find(entry => entry.mode === 'partition' && entry.model.id === model.id && entry.model.identity === model.identity
        && (!entry.model.partitionPlanId || entry.model.partitionPlanId === model.partition?.planId));
      return Math.min(config.maxOutputTokens, entry?.model.generation?.maxTokens ?? config.maxOutputTokens);
    },
    getState: () => participant?.getState() ?? { models: [] },
    getNetworkState: () => participant?.getNetworkState() ?? { peers: [] },
    verifyProviders: signal => participant.verifyProviders(signal),
    generate: (request, controls) => {
      assert(participant && !closed && !preparing, 'Requester unavailable');
      return participant.generate(request, controls);
    },
    recoverGeneration: (request, reference, controls) => {
      assert(participant && !closed && !preparing, 'Requester unavailable');
      return participant.recoverGeneration(request, reference, controls);
    },
    /** After an answer: the same provider's signed score of a target, bound to that answer's receipt (the earlier Daily path). */
    scoreTarget: request => {
      assert(participant && !closed && !preparing, 'Requester unavailable');
      return participant.scoreTarget(request);
    },
    /**
     * A mesh operation besides generation (mesh/operation-envelope.js), accounted like generation: authorized against
     * the recipient's discovered offer before anything is held or sent, then reserved, sent, countersigned and settled
     * on this host's credit service.
     */
    executeMeshOperation: (envelope, { signal } = {}) => {
      assert(participant && !closed && !preparing, 'Requester unavailable');
      assert(credits, 'Service credits are not configured');
      const sender = { generate: textParticipant.generate, sendMeshOperation: (value, controls) => participant.sendMeshOperation(value, controls) };
      return createFleetRequester(requesterPorts({ participant: sender })).executeOperation(envelope, { signal,
        offer: value => meshOperationOffer({ models: participant.getState()?.models, peers: participant.getNetworkState()?.peers }, value) });
    }
  });
  const requesterPorts = extra => ({
    identity, credits, maxOutputTokens: config.maxOutputTokens, requireVerifiableCharge: config.requireVerifiableCharge === true,
    onOutcome: recordOutcome, onSettlementRecords: keepSettlementRecords, lookupOutcome, resolveProviderId, ...extra
  });
  async function recordPreDispatchFailure(request, error) {
    const recordedAt = Date.now();
    const outcome = recordOutcome(buildFleetRequestOutcome({
      attemptId: request.attemptId ?? null,
      threadId: request.threadId ?? null,
      mode: request.model?.partition ? 'partition' : 'whole-model',
      model: request.model,
      consumerId: identity.peerId,
      inputDigest: await hashJson(request.messages),
      phase: 'queued',
      dispatched: false,
      acknowledged: { deltaCount: 0, outputCharacters: 0, acknowledgedOutputTokens: 0 },
      settlement: { status: 'cancelled_queued', charge: 0, outputTokens: 0, settledAt: recordedAt },
      maximum: 0,
      recordedAt
    }));
    if (error && typeof error === 'object' && !error.disconnect) error.disconnect = outcome;
    return outcome;
  }
  return Object.freeze({ identity, state, select, reconcile, reconcileDelay, reconcileCredits, textParticipant,
    /**
     * The inference plan's charge ceiling for a request: capped from the service-credit terms when this host spends
     * credits (the same quote its requester reserves), free when it has no credit service and so no charge path.
     */
    chargeCeiling: request => credits ? createFleetRequester(requesterPorts({ participant: textParticipant })).chargeCeiling(structuredClone(request))
      : { kind: 'free' },
    outcome: id => lookupOutcome(id),
    async inspectOutcome(id) {
      const prior = lookupOutcome(id);
      const reservationId = prior?.reservationId ?? (typeof id === 'string' && id.startsWith('service:') ? id : null);
      if (!reservationId || !credits) return prior;
      let row;
      try { row = await credits.call('request', { id: reservationId }); }
      catch { return prior; }
      if (!row) return prior;
      const dispatched = row.state !== 'reserved' && row.state !== 'abandoned';
      const settlement = row.state === 'settled' ? row.outcome
        : row.state === 'abandoned' ? { status: 'abandoned', charge: 0, outputTokens: 0, settledAt: row.binding.createdAt }
        : { id: reservationId, status: 'pending' };
      const settledCompleted = row.state === 'settled' && isCompletedOutcome(row.outcome);
      return recordOutcome(buildFleetRequestOutcome({
        attemptId: prior?.attemptId ?? null,
        threadId: prior?.threadId ?? null,
        reservationId,
        executionId: row.binding.executionId,
        mode: row.binding.mode,
        model: row.binding.model,
        providerId: prior?.providerId ?? null,
        providerIdentity: row.binding.providers[0]?.participantId ?? null,
        consumerId: row.binding.consumer,
        inputDigest: row.binding.inputDigest,
        phase: dispatched ? 'in-flight' : 'queued',
        dispatched,
        acknowledged: {
          deltaCount: prior?.acknowledged?.deltaCount ?? 0,
          outputCharacters: prior?.acknowledged?.outputCharacters ?? 0,
          acknowledgedOutputTokens: settledCompleted ? (row.outcome.outputTokens ?? 0) : (prior?.acknowledged?.acknowledgedOutputTokens ?? 0)
        },
        settlement,
        maximum: dispatched ? row.binding.maximum : 0,
        recordedAt: Date.now()
      }));
    },
    allowsModel: model => !!configuredVariant(config.models, model),
    async enrolledRecipients() {
      assert(credits, 'Service credits are not configured');
      const network = await credits.call('computers', {});
      return new Set((network.computers || []).flatMap(row => row.participantIds || []));
    },
    async runAccountedGeneration(request, controls, execute) {
      assert(participant && !closed && !preparing && !requests.has(request.attemptId), 'Requester unavailable or attempt already active');
      assert(credits, 'Service credits are not configured');
      assert(Number.isSafeInteger(config.maxOutputTokens) && config.maxOutputTokens > 0, 'Explicit fleet output limit required');
      if (request.generationRequest && request.generationRequest.maxOutputTokens > config.maxOutputTokens) {
        throw Object.assign(Error('max_output_tokens exceeds fleet credit policy'), { status: 400, param: 'max_output_tokens' });
      }
      const controller = new AbortController();
      const abort = () => controller.abort(controls.signal.reason);
      controls.signal.addEventListener('abort', abort, { once: true });
      if (controls.signal.aborted) abort();
      requests.set(request.attemptId, { controller, request, since: Date.now() });
      let slot = null;
      try {
        await publishDemand();
        try {
          slot = await acquireDispatchSlot({
            attemptId: request.attemptId,
            threadId: request.threadId,
            requestedModel: request.model,
            allowPartitionFallback: false,
            signal: controller.signal
          });
        } catch (error) {
          await recordPreDispatchFailure(request, error);
          throw error;
        }
        const wrappedControls = {
          ...controls,
          signal: controller.signal,
          requestApproval: async disclosure => {
            slot?.markDisclosed?.([disclosure?.providerId, typeof disclosure?.recipientIdentity === 'string' ? disclosure.recipientIdentity : null].filter(Boolean));
            return controls.requestApproval(disclosure);
          }
        };
        const requester = createFleetRequester(requesterPorts({
          participant: { generate: execute, recoverGeneration: textParticipant.recoverGeneration }
        }));
        const result = await requester.generate(request, wrappedControls);
        return {
          ...result,
          execution: {
            ...result.execution,
            ...(slot.queuedMs > 0 ? { admission: { ...(result.execution?.admission || {}), queuedMs: slot.queuedMs } } : {}),
            serviceCredit: result.serviceCredit
          }
        };
      } finally {
        slot?.release?.();
        controls.signal.removeEventListener('abort', abort);
        requests.delete(request.attemptId);
        await publishDemand().catch(error => onChange({ warning: error.message }));
      }
    },
    // A fenced partition is recovered entirely from the durable coordinator and signed stages.
    // Only recovery that actually contacts a provider needs a live mesh participant.
    async recoverAccountedGeneration(input, controls, recoverExecution) {
      assert(!closed && !preparing, 'Requester unavailable');
      assert(credits, 'Service credits are not configured');
      const requester = createFleetRequester(requesterPorts({ participant: textParticipant }));
      return requester.recover(input, controls, recoverExecution);
    },
    async recover(input, signal = AbortSignal.timeout(30000)) {
      assert(!closed && !preparing, 'Requester unavailable');
      assert(credits, 'Service credits are not configured');
      const requester = createFleetRequester(requesterPorts({ participant: textParticipant }));
      return requester.recover(input, { signal });
    },
    async browserState() {
      assert(credits, 'Service credits are not configured');
      const network = await credits.call('computers', {});
      // What the browser paired with. A fixed enrollment is its exact computers, so any change asks for review. An open
      // service lists whoever serves now: there it is the service and room, and each request still binds and re-checks
      // the exact recipient before anything is sent.
      const poolIdentity = 'sha256:' + createHash('sha256').update(JSON.stringify(network.directory === 'own'
        ? ['open-directory', config.serviceUrl, config.roomId]
        : network.computers.map(row => [row.id, row.participantIds]))).digest('hex');
      const available = participant?.getState()?.models || [];
      const configured = [...new Map(config.models.map(entry => [
        [entry.model.id, entry.model.identity, ...partitionAdapterIdentities(entry.model)].join(':'), entry.model
      ])).values()];
      // What this requester's own account could hold right now: balance less holds, plus the policy's debt limit.
      // The ledger decides at reservation; this only lets the browser say before Send that an answer will be refused.
      // The account is this computer's owner account, shared by all of that owner's computers.
      const ownAccount = await credits.call('snapshot', {}).then(value => value.accounts.find(row => row.computerIds?.includes(config.computerId)
        ?? row.id === config.computerId) ?? null, () => null);
      // The most one answer can cost, from the same terms and limit the request will be quoted with.
      const creditCaps = await Promise.all(configured.map(async model => {
        try {
          const { policy, adapterFee } = await credits.call('terms', {
            id: model.id, identity: model.identity,
            adapterIdentities: partitionAdapterIdentities(model), mode: 'whole-model'
          });
          const { maximum, unit } = fleetCreditQuote(policy, Math.min(config.maxOutputTokens, policy.maxOutputTokens,
            model.generation?.maxTokens ?? config.maxOutputTokens), 'whole-model', adapterFee);
          const adapterPublisherName = adapterFee
            ? network.computers.find(row => row.participantIds?.includes(adapterFee.payee ?? adapterFee.publisherId))?.name ?? null
            : null;
          return {
            maximum, unit,
            ...(adapterFee ? { adapterFee: structuredClone(adapterFee), ...(adapterPublisherName ? { adapterPublisherName } : {}) } : {}),
            ...(ownAccount ? { spendable: ownAccount.balance - ownAccount.held + (ownAccount.debtLimit ?? policy.maxDebt) } : {})
          };
        } catch { return null; } // No accepted terms: the browser states no price rather than a guessed one.
      }));
      const models = configured.map((model, index) => {
        const expectedAdapters = partitionAdapterIdentities(model);
        const routes = available.filter(row => row.id === model.id && row.identity === model.identity
          && same(partitionAdapterIdentities(row), expectedAdapters));
        const status = routes.some(row => row.availability === 'ready') ? 'ready'
          : routes.some(row => row.availability === 'busy') ? 'busy' : routes.some(row => ['loading', 'preparing'].includes(row.availability)) ? 'loading' : 'unavailable';
        const selectionBase = { id: model.id, identity: model.identity, ...(model.adapters?.length ? { adapters: structuredClone(model.adapters) } : {}) };
        return { id: model.id, identity: model.identity, name: model.name || model.id, provider: 'doppler',
          engine: model.engine || 'dopplerx',
          ...(model.adapters?.length ? { adapters: structuredClone(model.adapters) } : {}),
          contextLength: model.contextLength, generation: model.generation, availability: status,
          ...(creditCaps[index] ? { creditCap: creditCaps[index] } : {}),
          executionRoutes: routes.flatMap(selected => {
            if (selected.partition?.schema === 'reploid.partition-selection/v2') {
              const selection = { ...selectionBase, partition: selected.partition };
              return [{ selection, route: plaintextExecutionRoute({ model: selection }, {
                recipients: [...new Set([identity.peerId, ...selected.partition.route.stages.map(stage => stage.participantId)])],
                route: selected.partition.route }) }];
            }
            return Object.values(selected.verifiedProviderIdentities || {}).map(providerIdentity => ({
              selection: structuredClone(selectionBase), route: plaintextExecutionRoute({ model: selectionBase }, {
                recipients: [...new Set([identity.peerId, providerIdentity])],
                route: { schema: 'reploid.paired-whole-route/v1', requester: identity.peerId, providerIdentity } }) }));
          }) };
      });
      return { schema: 'reploid.fleet-browser/v1', privacyProtocol: 'reploid.paired-route/v3', poolIdentity, requester: { id: config.computerId, name: config.name, participantId: identity.peerId },
        models, computers: includeRequesterPresence(withComputerRecords(network.computers), state(), network.at), at: network.at };
    },
    async receipt(id) { assert(credits, 'Service credits are not configured'); return credits.call('request', { id }); },
    /**
     * One request's signed settlement records with the ledger's own record of it, read from this host's disk
     * (trade-record-store.js), for a request it asked for or served. The default is the file
     * scripts/settlement/verify-trade.js checks (trade-records.js, buildTradeReceipt). `format: 'records'` is the
     * records-only file for an outsider (scripts/settlement/verify-records.js): the signed records, the ledger's stated
     * enrollment, and the coordinator's signed statement once the reservation is final and the ledger signs one.
     *
     * A request whose contributor signed nothing, or whose records this host does not hold, is labelled
     * `no-verifiable-receipt` with the reason and what is missing, and never verifies. A ledger that predates the
     * `trace` operation is reported as `ledgerRecord: 'not-available'`; one that signs no statement leaves the hold's
     * release unproven, and the export says so. A statement is verified when it arrives and each time it is read from
     * disk: one that does not verify, is not about these records, or is not by the pinned ledger key
     * (`ledgerCoordinatorKey`) is neither stored nor exported, and `statementProblem` says which.
     */
    async tradeRecords(id, { format = 'receipt' } = {}) {
      assert(credits, 'Service credits are not configured');
      assert(['receipt', 'records'].includes(format), 'Trade format must be receipt or records');
      const { value: records, file } = await heldRecords(id);
      let trace = null;
      try { trace = await credits.call('trace', { id }); } catch { /* An earlier ledger, or not a reservation this host took part in. */ }
      // A provider's own copy carries no policy: the ledger's record names the one it ran.
      if (records.records.length && !records.policy && trace?.policy) records.policy = structuredClone(trace.policy);
      const { statement, statementProblem } = await takeSettlementStatement({ kept: file?.statement ?? null,
        problemOf: value => heldStatementProblem(value, { reservationId: id, records: records.records, coordinatorKey: ledgerCoordinatorKey }),
        issue: records.records.length && trace ? async () => (await credits.call('settlementStatement', { id, records: records.records })).statement : null,
        keep: (value, replacesStatement) => persistRecords(file?.role ?? 'requester', { reservationId: id, statement: value, replacesStatement }) });
      if (format === 'records') return buildTradeExport({ id, records, trace, statement, statementProblem });
      return { ...buildTradeReceipt({ records, trace }), statement, ...(statementProblem ? { statementProblem } : {}) };
    },
    /** The reservations this host holds signed records for on disk, most recently saved first. */
    async trades() { return tradeStore ? tradeStore.list() : []; },
    async adapterTerms(model) {
      assert(credits, 'Private service credits are not configured');
      const configured = configuredVariant(config.models, model);
      assert(configured, 'Model is outside owner preferences');
      return (await credits.call('terms', { id: configured.model.id, identity: configured.model.identity,
        adapterIdentities: partitionAdapterIdentities(configured.model), mode: 'whole-model' })).adapterFee ?? null;
    },
    async adapterDownload(id, publicationHash) {
      assert(credits, 'Private service credits are not configured');
      return credits.call('adapterDownload', { id, publicationHash });
    },
    async balances() { assert(credits, 'Service credits are not configured'); await reconcileCredits(); return credits.call('snapshot', {}); },
    async statement() { assert(credits, 'Service credits are not configured'); await reconcileCredits(); return credits.call('statementMine', {}); },
    /**
     * The peer binding behind two callers: the paired browser bridge (its browser already ran reploid/inference and
     * sends its execution binding) and the owner's `generate` command, which runs through reploid/inference here and
     * passes `approve`, the plan's own admission check, and `signal`. With `approve` the route is pinned: no fallback.
     */
    async generate(request, onDelta = () => {}, onRoute = () => {}, onAdmission = () => {}, { signal = null, approve = null, onReservation = null } = {}) {
      assert(participant && !closed && !preparing && !requests.has(request.attemptId), 'Requester unavailable or attempt already active');
      request = structuredClone(request);
      request.privacy = assertAvailableExecutionPolicy(requestExecutionPolicy(request));
      const configured = configuredVariant(config.models, request.model);
      assert(configured, 'Model is outside owner preferences');
      request.model = { ...structuredClone(configured.model), ...(request.model.partition ? { partition: request.model.partition } : {}) };
      const controller = new AbortController(); requests.set(request.attemptId, { controller, request, since: Date.now() });
      const stop = () => controller.abort(signal.reason);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      let slot = null;
      try {
        await publishDemand();
        try {
          slot = await acquireDispatchSlot({
            attemptId: request.attemptId,
            threadId: request.threadId,
            requestedModel: request.model,
            allowPartitionFallback: !request.privacyBinding && !approve,
            signal: controller.signal,
            onAdmission
          });
          if (slot.chosen) request.model = structuredClone(slot.chosen);
        } catch (error) {
          await recordPreDispatchFailure(request, error);
          throw error;
        }
        const controls = { signal: controller.signal, onDelta, ...(onReservation ? { onReservation } : {}),
          requestApproval: async disclosure => {
            assert(same(disclosure.input?.messages, request.messages), 'Changed prompt disclosure');
            const workers = [...new Set(disclosure.route
              ? disclosure.route.stages.map(stage => stage.participantId) : [disclosure.recipientIdentity])];
            const enrolled = new Set((await credits.call('computers', {})).computers.flatMap(row => row.participantIds || []));
            assert(workers.length > 0 && workers.every(id => enrolled.has(id)), 'Execution worker is not enrolled; nothing was sent');
            const recipients = [...new Set([...(request.privacyBinding ? [identity.peerId] : []), ...workers])];
            const route = plaintextExecutionRoute(request, { recipients, route: disclosure.route
              ?? { schema: 'reploid.paired-whole-route/v1', requester: identity.peerId, providerIdentity: disclosure.recipientIdentity } });
            const checked = await bindExecutionRoute(request, route);
            if (request.privacyBinding) {
              assert(sameExecutionBinding(checked, request.privacyBinding), 'Paired execution route changed; no prompt was sent to the replacement');
            }
            // The owner's command admits only the route its inference plan pinned; a refusal sends nothing.
            if (approve && await approve(disclosure) !== true) return false;
            controller.signal.throwIfAborted();
            slot?.markDisclosed?.([disclosure?.providerId, typeof disclosure?.recipientIdentity === 'string' ? disclosure.recipientIdentity : null].filter(Boolean));
            onRoute(disclosure);
            return true;
          } };
        let placement = null;
        if (credits && config.rankProviders === true && !request.model.partition) {
          try {
            await participant.verifyProviders(controller.signal);
            // The input size is a UTF-8 byte estimate, as for published demand; it is not a token count.
            const ranked = await credits.call('rank', { id: request.model.id, identity: request.model.identity,
              promptTokens: Math.max(1, Math.ceil(Buffer.byteLength(request.messages.map(row => row.content).join('\n')) / 4)),
              outputTokens: Math.min(config.maxOutputTokens, request.model.generation?.maxTokens ?? config.maxOutputTokens) });
            providerRanking.order = ranked.providers.flatMap(row => row.participantIds);
            providerRanking.estimates = ranked.providers.map(row => ({ computerId: row.computerId, estimatedMs: row.estimatedMs, busy: row.busy }));
          } catch (error) {
            controller.signal.throwIfAborted();
            providerRanking.order = []; providerRanking.estimates = [];
            onChange({ warning: 'Provider ranking unavailable; using the default order: ' + error.message });
          }
          controls.onRoute = chosen => { placement = { ...(chosen.placement ?? {}), estimates: structuredClone(providerRanking.estimates) }; };
        }
        const requester = credits ? createFleetRequester(requesterPorts({ participant })) : participant;
        let result = await requester.generate(request, controls);
        if (placement) result = { ...result, execution: { ...result.execution, placement } };
        return slot.queuedMs > 0
          ? { ...result, execution: { ...result.execution, admission: { ...(result.execution?.admission || {}), queuedMs: slot.queuedMs } } }
          : result;
      } finally {
        signal?.removeEventListener('abort', stop);
        slot?.release?.();
        requests.delete(request.attemptId);
        await publishDemand().catch(error => onChange({ warning: error.message }));
      }
    },
    /** `stop: true` is the person's own Stop: the requester then signs its stop and the hold settles (requester.js).
     * Without it (a closed stream, a lost pairing) the answer stays recoverable until its release window. */
    cancel(attemptId, { stop = false } = {}) {
      requests.get(attemptId)?.controller.abort(Object.assign(new DOMException('Stopped by owner', 'AbortError'), stop ? { requesterStop: true } : {}));
    },
    async close() {
      closed = true;
      presence?.stop();
      if (select.announceTimer) { clearInterval(select.announceTimer); select.announceTimer = null; }
      for (const timer of recordTimers) clearTimeout(timer);
      // What the live records hold now goes to disk before the process ends.
      await Promise.allSettled([...settlementRecords].map(([reservationId, read]) => persistRequested(reservationId, read)));
      laneScheduler.close();
      for (const { controller } of requests.values()) controller.abort();
      try { await participant?.close(); } finally { await owner?.close(); await gpu.close(); }
      await stageOwner?.close();
    }
  });
}

/** What the owner's `generate` command allows when it names no requirements: what a plaintext route discloses, access patterns included. */
const OWNER_METADATA = Object.freeze([...EXECUTION_BACKENDS['doppler-plaintext/v1'].metadata]);

/**
 * The owner's `generate` command through reploid/inference, the same prepare and run as the browser, the CLI and the
 * HTTP adapters. A command may carry `execution` requirements; without them it names the enrolled computers this host
 * pins. Either way only those computers can be planned or admitted. The answer carries the API's execution receipt.
 */
export function createOwnerInference({ host, config }) {
  const permitted = async () => {
    const pins = config.textApi?.allowedRecipients;
    return [...await host.enrolledRecipients()].filter(id => !pins || pins.includes(id)).sort();
  };
  // Charge: the host's credit ceiling for this request (capped from its credit terms; free without a credit service).
  const maxChargeOf = async request => typeof host.chargeCeiling === 'function' ? host.chargeCeiling(request) : { kind: 'free' };
  const inference = createInference({
    async resolveRoute({ execution }, { context }) {
      if (execution.route === 'local') return null; // This host runs prompts on enrolled computers only.
      const partition = context.request.model?.partition;
      if (partition) {
        const stages = [...new Set(partition.route?.stages?.map(stage => stage.participantId)
          ?? [partition.participantA, partition.participantB].filter(Boolean))];
        return stages.length && stages.every(id => context.permitted.includes(id))
          ? { shape: 'split', backend: 'doppler-partition-plaintext/v1', participants: stages, selection: 'all', planIdentity: partition.planId ?? null,
            maxCharge: await maxChargeOf(context.chargeRequest) }
          : null;
      }
      const named = execution.participants.kind === 'named' ? execution.participants.ids : null;
      const participants = context.permitted.filter(id => !named || named.includes(id));
      return participants.length ? { shape: 'remote', backend: 'doppler-plaintext/v1', participants, selection: 'one-of',
        maxCharge: await maxChargeOf(context.chargeRequest) } : null;
    },
    async execute({ policy, request: run }, controls, context) {
      // The owner's enrolled set bounds the compiled requirements: an open request still reaches only those computers.
      const ids = context.permitted.filter(id => policy.recipients.kind === 'open' || policy.recipients.ids.includes(id));
      const privacy = assertAvailableExecutionPolicy({ ...policy, recipients: { kind: 'named', ids } });
      try {
        context.raw = await host.generate({ ...context.request, attemptId: run.attemptId, messages: run.messages, privacy },
          controls.onDelta, context.onRoute, undefined, { signal: controls.signal, approve: disclosure => controls.requestApproval(disclosure) });
        return context.raw;
      } catch (error) { context.failure = error; throw error; }
    }
  });
  return async function generate(input, { onDelta, onRoute } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw executionError('EXECUTION_REQUEST_INVALID', 'generate needs a request object');
    const { execution: requested, ...request } = structuredClone(input);
    if (Object.hasOwn(request, 'privacy') || Object.hasOwn(request, 'privacyBinding')) {
      throw executionError('EXECUTION_REQUEST_INVALID', 'generate takes execution requirements, not a peer policy or binding. Nothing was sent.');
    }
    const configured = configuredVariant(config.models, request.model);
    assert(configured, 'Model is outside owner preferences');
    const allowed = await permitted();
    const execution = requested ?? (allowed.length ? { protection: 'plaintext', route: 'auto',
      participants: { kind: 'named', ids: allowed }, allowMetadata: [...OWNER_METADATA] } : null);
    if (!execution) throw executionError('EXECUTION_ROUTE_UNAVAILABLE', 'No enrolled computer may receive this prompt. Nothing was sent.');
    const model = { ...configured.model, ...(request.model.partition ? { partition: request.model.partition } : {}) };
    // The charge is quoted for the configured model (its output ceiling), the same model the host generates with.
    const context = { request: { ...request, model }, chargeRequest: { ...request, model }, permitted: allowed, onRoute, controls: { onDelta }, raw: null, failure: null };
    const plan = await inference.prepare({ model: { id: model.id, identity: model.identity, adapterIdentities: partitionAdapterIdentities(model) },
      execution }, { context });
    const run = await inference.run({ planId: plan.id, requestId: request.attemptId, input: { messages: request.messages } },
      { context, attemptId: request.attemptId });
    const result = await run.result;
    if (result.status === 'completed') return { ...context.raw, executionReceipt: result.executionReceipt };
    // The executor's own error keeps its credit outcome unless the inference API refused first.
    if (context.failure && !Object.hasOwn(EXECUTION_ERROR_CODES, result.error.code)) {
      // Without requirements the recipients are the computers the ledger lists: say so, since that is what to check.
      if (context.failure.code === 'NO_PERMITTED_PROVIDER' && !requested) {
        context.failure.message += ' Without execution requirements this command sends only to computers the ledger lists for this account:'
          + ' its own, and another account\'s while that computer reports capacity or presence (a contributor older than this release reports neither'
          + ' to a self-serve ledger).';
      }
      throw context.failure;
    }
    // A result refused after the executor finished keeps what the executor settled, so a charge is never hidden.
    throw Object.assign(new Error(result.error.message), { code: result.error.code,
      ...(result.settlement ? { serviceCredit: structuredClone(result.settlement) } : {}) });
  };
}

/** The longest the automatic loop waits between rounds while the ledger keeps failing. */
export const MAX_FAILURE_WAIT_MS = 60000;

/** The wait before a host's next ledger round: `pollMs`, or for an idle host a third of its observation's lifetime if longer. */
export function fleetReconcileDelay({ pollMs, observationLifetimeMs, idle }) {
  return idle && Number.isSafeInteger(observationLifetimeMs) && observationLifetimeMs > 0
    ? Math.max(pollMs, Math.floor(observationLifetimeMs / 3)) : pollMs;
}

/** The wait after `failures` failed rounds in a row: doubling from `wait`, up to MAX_FAILURE_WAIT_MS (or `wait` if that is longer). */
export function fleetFailureDelay(wait, failures) {
  return failures > 0 ? Math.min(Math.max(wait, MAX_FAILURE_WAIT_MS), wait * 2 ** Math.min(failures, 6)) : wait;
}

export async function runFleetNativeCommands({ host, config, input = process.stdin, signals = process }) {
  const pending = new Set(); let lines = null;
  const ownerGenerate = createOwnerInference({ host, config });
  let timer = null, autoStopped = false, browserBridge = null, textApi = null;
  if (config.auto === true) {
    assert(Number.isSafeInteger(config.pollMs) && config.pollMs >= 1000, 'Explicit bounded placement interval required');
    // One round at a time, the next scheduled when this one ends. A ledger that keeps failing is asked less often,
    // up to once a minute, so a host does not spend a struggling service's capacity on retries.
    let failures = 0;
    const round = async () => {
      timer = null;
      try { await host.reconcile(); failures = 0; }
      catch (error) { failures += 1; process.stderr.write(JSON.stringify({ event: 'fleet-error', error: error.message }) + '\n'); }
      if (autoStopped) return;
      const wait = typeof host.reconcileDelay === 'function' ? host.reconcileDelay(config.pollMs) : config.pollMs;
      timer = setTimeout(round, fleetFailureDelay(wait, failures));
    };
    timer = setTimeout(round, config.pollMs);
  }
  let stopped = false, endDaemon;
  const daemonStopped = new Promise(resolve => { endDaemon = resolve; });
  const stop = () => { stopped = true; lines?.close(); endDaemon(); };
  signals.once('SIGTERM', stop); signals.once('SIGINT', stop);
  try {
    // The browser can connect while a first model is still downloading.
    const browserBridgeToken = config.browserBridge ? (await readOwnFile(config.browserBridge.tokenFile)).trim() : null;
    if (config.browserBridge) browserBridge = await startFleetBrowserBridge({ host, ...config.browserBridge,
      token: browserBridgeToken });
    if (Number.isSafeInteger(config.initialModel)) {
      // A stop ends a first download or load instead of waiting for it.
      const selecting = host.select(config.initialModel, config.initialContribution === true);
      selecting.catch(() => {});
      await Promise.race([selecting, daemonStopped]);
      if (stopped) return;
    }
    if (typeof host.reconcileCredits === 'function') {
      await host.reconcileCredits().catch(error => process.stderr.write(JSON.stringify({ event: 'fleet-error', error: error.message }) + '\n'));
    }
    if (config.textApi) {
      const tls = config.textApi.tls ? (assert(path.isAbsolute(config.textApi.tls.certFile), 'Absolute TLS certificate path required'),
        { key: await readOwnFile(config.textApi.tls.keyFile), cert: await fs.readFile(config.textApi.tls.certFile) }) : null;
      const mountedBridge = config.browserBridge ? {
        origins: config.browserBridge.origins,
        token: browserBridgeToken,
        basePath: config.browserBridge.tunnelPath ?? '/bridge',
        ...(config.browserBridge.maxBodyBytes !== undefined ? { maxBodyBytes: config.browserBridge.maxBodyBytes } : {}),
        ...(config.browserBridge.maxConcurrent !== undefined ? { maxConcurrent: config.browserBridge.maxConcurrent } : {})
      } : null;
      textApi = await startFleetTextApi({ host, ...config.textApi, tls,
        ...(mountedBridge ? { browserBridge: mountedBridge } : {}),
        token: (await readOwnFile(config.textApi.tokenFile)).trim() });
    }
    // Readline begins consuming immediately: create it only when its iterator can
    // subscribe, after asynchronous model/bridge setup, or EOF can be lost.
    if (!stopped) lines = createInterface({ input });
    for await (const line of lines || []) {
      const operation = (async () => {
        let command;
        try {
          command = JSON.parse(line);
          let result;
          if (command.op === 'select') result = await host.select(command.index, command.contribute === true);
          else if (command.op === 'state') result = host.state();
          else if (command.op === 'reconcile') result = await host.reconcile();
          else if (command.op === 'adapterTerms') result = await host.adapterTerms(command.model);
          else if (command.op === 'adapterDownload') result = await host.adapterDownload(command.reservationId, command.publicationHash);
          else if (command.op === 'balances') result = await host.balances();
          else if (command.op === 'statement') result = await host.statement();
          // `events: true` also reports the route as soon as it is approved, for callers that must act mid-answer.
          else if (command.op === 'generate') {
            // Stdin is the owner-command boundary. Its request is prepared and run through reploid/inference.
            result = await ownerGenerate(command.request, {
              onDelta: delta => console.log(JSON.stringify({ id: command.id, delta })),
              onRoute: command.events !== true ? undefined : route => console.log(JSON.stringify({ id: command.id, event: 'route',
                // `admission` is present when the prompt waits for the named recipient's decision.
                route: { requestId: route.requestId, providerId: route.providerId, recipientIdentity: route.recipientIdentity ?? null,
                  ...(route.admission ? { admission: route.admission } : {}) } })) });
          } else if (command.op === 'cancel') result = host.cancel(command.attemptId, { stop: true }) ?? { cancelled: true };
          else if (command.op === 'outcome') result = await host.inspectOutcome(command.targetId);
          // One reservation's signed records from this host's disk (requester or provider), and the list of them.
          else if (command.op === 'trade') result = await host.tradeRecords(command.reservationId, { format: command.format === 'records' ? 'records' : 'receipt' });
          else if (command.op === 'trades') result = await host.trades();
          else if (command.op === 'recover') result = await host.recover(command.input);
          else throw Error('Unknown native fleet command');
          console.log(JSON.stringify({ id: command.id, result }));
        } catch (error) {
          console.log(JSON.stringify({ id: command?.id, error: error.message, ...(typeof error?.code === 'string' ? { code: error.code } : {}),
            ...(command?.events === true ? { outcome: error.disconnect ?? null, serviceCredit: error.serviceCredit ?? null } : {}) }));
        }
      })();
      pending.add(operation); operation.finally(() => pending.delete(operation));
    }
    if (config.daemon === true && !stopped) await daemonStopped;
  } finally {
    signals.removeListener('SIGTERM', stop); signals.removeListener('SIGINT', stop);
    autoStopped = true; clearTimeout(timer); await textApi?.close(); await browserBridge?.close(); await host.close(); await Promise.allSettled(pending);
  }
}

// npm starts a package command through a symbolic link, so real paths are compared.
const entered = (() => { try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
const showHelp = entered && (process.argv[2] === '--help' || process.argv[2] === '-h');
if (showHelp) {
  console.log('Usage: reploid-fleet-host <operator-config.json>\nRun a Reploid fleet host with an operator-owned configuration.');
} else if (entered) {
  const config = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
  const host = await openFleetNativeHost({ configuration: config, onChange: value => process.stderr.write(JSON.stringify({ event: 'fleet-state', ...value }) + '\n') });
  console.log(JSON.stringify({ ready: true, computerId: config.computerId, participantId: host.identity.peerId, publicJwk: host.identity.publicJwk }));
  await runFleetNativeCommands({ host, config });
}
