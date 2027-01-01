import { notifyObservers } from '../../observation.js';
import { partitionPrivacyBinding } from '../../chat/execution-policy.js';
import {
  partitionAdapterIdentities, samePartitionAdapters, selectPartitionContribution, assertPartition as assert, assertCapacity,
  partitionFailure, canonicalPartitionJson, canonicalPartitionRoute, validatePartitionRoute, PARTITION_ROUTE_SCHEMA
} from './partition-contract.js';
import { publicPreparationProgress, createPreparationProgressObserver } from '../preparation-progress.js';
import { generationRequest, requireGenerationCapability } from './partition-generation-request.js';
import { createPartitionDiscovery } from './partition-discovery.js';
import { selectPartitionRoute, selectPartitionExecution, eligiblePartitionStages } from './partition-placement.js';
import { createRouteObservations, rankPartitionRoutes, preferRoute, routeSelectionRecord, validateRouteCostPolicy,
  ROUTE_RANKING_WORK_LIMIT } from './partition-route-ranking.js';
import { ORDERED_PARTITION_CHANNEL } from './partition-route-network.js';
import { createPartitionPeer } from './partition-peer.js';
import { createPartitionEntry, ATTEMPT_STATE_SCHEMA } from './partition-entry.js';
import { createEntryPublicationScope, entryPublicationPort } from './partition-entry-publication.js';
import { ORDERED_PUBLICATION_CONTEXT_SCHEMA } from './partition-ordered-publication.js';
import { summarizePartitionExecution } from './partition-summary.js';
import { createPartitionChat } from './partition-chat.js';
import { createPartitionGrantAuthority, orderedPartitionDisclosure } from './partition-grants.js';
import { planStageAssignment, stageDemand, STAGE_ASSIGNMENT_SCHEMA, STAGE_COSTS_SCHEMA } from './partition-stage-assignment.js';
import { createDeviceAdmission } from './partition-device-admission.js';
import { ATTEMPT_QUEUE_POLICY, createPartitionAttemptQueue } from './partition-attempt-queue.js';

const stageCountFor = model => model.partitionRequest?.splitLayers?.length + 1 || model.partitionPlan?.stageCount;
const equal = (a, b) => canonicalPartitionJson(a) === canonicalPartitionJson(b);
/** Explicit prepared-stage mode of automatic participation. Geometry and local
 * allocation identity come from the host; discovery cannot assign either. Launch 3
 * mechanisms run only under an explicit `ordered.orchestration` member: with
 * `autoStage`, the operator's auto choice lets this contributor's own policy pick
 * its stage from observed offers and move only while idle; with `routeRanking`,
 * a coordinator ranks complete routes by expected cost under its explicit cost policy
 * for new attempts only, recording each decision with the attempts it admits;
 * with `admission`, every resident this owner prepares charges one device budget,
 * optionally behind a fair bounded queue; with `replicas`, an automatic contributor
 * joins or moves to a stage whose queue or measured cost makes another replica useful.
 * Always (Launch 1): as a coordinator, every route it owns admits through one bounded FIFO queue
 * under the partitions component's queue policy, so an authorized attempt that finds no free slot
 * waits and shows `queued` instead of failing; a weightless requester reports that state. */
export function createAutomaticOrderedPartitions({ identity, meshId, models, policy, peers, createNetwork,
  loadProgram, findUnfitStages = null, ordered, onReceiveTiming, onStepTiming, openFollowUps, onChange = () => {} }) {
  const config = structuredClone(policy), catalog = structuredClone(models), options = structuredClone(ordered);
  let stage = options.stage ?? null;
  const orchestration = options.orchestration ?? null, auto = orchestration?.autoStage ?? null;
  const ranking = orchestration?.routeRanking ?? null, admission = orchestration?.admission ?? null;
  const replicas = orchestration?.replicas ?? null;
  assert(identity?.peerId && typeof peers === 'function' && typeof createNetwork === 'function' && typeof loadProgram === 'function'
    && ['pollMs', 'maxPeers', 'connectTimeoutMs', 'grantMs', 'maxStageOffersPerPeer'].every(key => Number.isSafeInteger(config[key]) && config[key] > 0)
    && ['maxRouteBytes', 'maxSelectionSteps', 'maxRoutes'].every(key => Number.isSafeInteger(options[key]) && options[key] > 0),
  'Explicit ordered participation policy required');
  assert((config.openingPollMs === undefined) === (config.openingWindowMs === undefined)
    && (config.openingPollMs === undefined || Number.isSafeInteger(config.openingPollMs) && config.openingPollMs > 0
      && config.openingPollMs < config.pollMs && Number.isSafeInteger(config.openingWindowMs) && config.openingWindowMs > 0),
  'Opening poll policy requires openingPollMs below pollMs together with openingWindowMs');
  assert(stage === null || Number.isSafeInteger(stage.index) && stage.index >= 0 && stage.participantId === identity.peerId
    && ['transportId', 'residentId', 'executionId'].every(key => typeof stage[key] === 'string' && stage[key].length > 0),
  'Actual local stage identity required');
  assert(orchestration === null || orchestration && typeof orchestration === 'object' && !Array.isArray(orchestration)
    && Object.keys(orchestration).every(key => ['autoStage', 'routeRanking', 'admission', 'replicas'].includes(key)), 'Unknown ordered orchestration policy');
  assert(auto === null || stage === null && typeof auto.transportId === 'string' && auto.transportId.length > 0
    && Number.isSafeInteger(auto.dwellMs) && auto.dwellMs >= 0, 'Automatic stage assignment requires an authenticated transport and explicit dwell');
  assert(ranking === null || typeof ranking.margin === 'number' && ranking.margin >= 0 && ranking.margin < 1
    && Number.isSafeInteger(ranking.workload?.promptTokens) && ranking.workload.promptTokens > 0
    && Number.isSafeInteger(ranking.workload.expectedTokens) && ranking.workload.expectedTokens > 0,
  'Measured route preference requires an explicit margin and workload');
  // Every price, prior and reserve comes from the operator's versioned cost policy; none is defaulted.
  const costPolicy = ranking ? validateRouteCostPolicy(ranking.costs) : null;
  // Bounded per (plan, participant, stage) costs and per-route outcomes from attempts this coordinator served.
  const observations = ranking ? createRouteObservations({ maxEntries: ranking.maxObservations, smoothing: ranking.smoothing }) : null;
  assert(replicas === null || auto !== null && Number.isSafeInteger(replicas.queueBound) && replicas.queueBound >= 0
    && typeof replicas.bottleneckRatio === 'number' && replicas.bottleneckRatio > 1,
  'Useful replicas require automatic stage assignment and explicit demand bounds');
  assert(admission === null || Number.isSafeInteger(admission.attemptBytes) && admission.attemptBytes > 0,
    'Shared device admission requires an explicit attempt allocation');
  // One owner prepares at most one resident at a time on this host's device; moves reuse this budget.
  const device = admission ? createDeviceAdmission(admission) : null;
  // One waiting line for every route this coordinator owns: they share its own stage's slots.
  const attemptQueue = createPartitionAttemptQueue({ policy: ATTEMPT_QUEUE_POLICY });
  const closedOwners = new WeakSet();
  const lifetime = new AbortController(), listeners = new Set(), admissions = new Map(), routes = new Map(), debt = new Set();
  const authority = createPartitionGrantAuthority({ identity, meshId, maxGrants: config.limits.maxAttempts,
    maxTtlMs: config.grantMs, maxClockSkewMs: config.grantClockSkewMs });
  let offer = null, program = null, execution = null, controller = null, loading = null, ticking = null;
  let phase = 'idle', error = null, progress = null, decision = null, currentKey = null, closed = false, stopping = null, closing = null;
  let moving = null, readyAt = 0, assignment = null;
  // Why the last observation failed. Kept apart from `error`, the reason this contribution waits or failed: a later
  // observation may end the first, never the second, and must not cover it.
  let tickError = null;
  // Parts too large for this computer, from the host's sizes or an observed allocation failure, scoped to this approved contribution.
  // Never turn an identity/integrity failure into a different preparation.
  const unavailableStages = new Set();
  const eligibleIndexes = () => Array.from({ length: stageCountFor(offer) }, (_, index) => index)
    .filter(index => !unavailableStages.has(index));
  // Whether the host has said which parts fit. Until then this computer is no joiner: a peer that counted on it for a part
  // it cannot hold would leave the split incomplete.
  let measured = findUnfitStages === null, measuring = null;
  function measure() {
    if (measured || !offer || stopping || closed) return null;
    const selected = offer, current = () => !closed && !stopping && offer === selected;
    return measuring ||= Promise.resolve()
      .then(() => findUnfitStages(selected, { signal: AbortSignal.any([lifetime.signal, controller.signal]) }))
      .then(unfit => {
        if (!current()) return;
        for (const { index } of unfit) unavailableStages.add(index);
        measured = true; error = null;
        if (eligibleIndexes().length) return;
        const closest = unfit.reduce((best, row) => row.missingBytes < best.missingBytes ? row : best);
        phase = 'failed';
        error = `None of the ${stageCountFor(selected)} parts of this model fits on this computer. Part ${closest.index + 1} comes closest: ${closest.reason}`;
      // The manifest may have no supplier yet: say so, and ask again at the next observation.
      }).catch(cause => { if (current()) error = cause.message; })
      .finally(() => { measuring = null; notify(); });
  }
  let discovery, entries;
  // Receipts whose cleanup stayed unknown outlive their retired route, bounded
  // by the attempt budget; retiring a route never turns them into settlement.
  const unknownAttempts = [];
  const current = () => routes.get(currentKey);
  const getModels = () => [...discovery.getModels(), ...(offer && phase === 'ready' ? current()?.chat.getModels() || [] : [])]
    .filter(model => model.partition?.schema === 'reploid.partition-selection/v2' && !model.canonical);
  const getState = () => ({ phase, error: error ?? tickError, progress: structuredClone(progress), offering: !!offer, modelId: offer?.id ?? null,
    placement: current()?.route.stages.map(row => row.participantId) ?? null, placementDecision: structuredClone(decision),
    capabilities: discovery.getSnapshot(), descriptor: program?.resident.getState().descriptor ?? null,
    reservations: program?.resident.getState().reservations ?? null, acquisition: program?.getReceipt?.() ?? null,
    models: getModels(), attempts: [...routes.values()].flatMap(row => row.chat.getState().attempts), unsettledOwners: debt.size,
    unknownAttempts: structuredClone(unknownAttempts), queue: attemptQueue.getState(),
    ...(auto ? { assignment: structuredClone(assignment), stagePreparationFailures: [...unavailableStages]
      .map(index => ({ index, code: 'RESOURCE_EXHAUSTED' })) } : {}),
    ...(ranking ? { routeObservations: observations.snapshot(), routeOutcomes: observations.snapshotRoutes() } : {}) });
  const notify = () => { notifyObservers([onChange], getState); notifyObservers(listeners, getModels); };
  // A bounded device queue is advertised with capacity; it is present only when configured.
  const residentCapacity = () => program ? (({ active, availableSlots, closed, device: shared }) => ({ active, availableSlots, closed,
    ...(shared?.maxQueued === undefined ? {} : { queued: shared.queued, maxQueued: shared.maxQueued }) }))(
    program.resident.getState().reservations) : { active: 0, availableSlots: 0, closed: true };
  function describe() {
    const state = program?.resident.getState(), descriptor = state?.descriptor;
    const inventory = descriptor ? [{ id: program.model.id, name: program.model.name, identity: program.model.identity, adapters: program.model.adapters || [], index: stage.index, planId: program.planId,
      residentId: stage.residentId, executionId: stage.executionId,
      activation: program.runtime.getPartitionActivationContract(program.plan), availability: offer && phase === 'ready' && state.ready ? 'ready' : 'unavailable' }] : [];
    // A stage offer is never a complete entry. Only the currently prepared chat
    // adds the full route selection; other active routes keep their own owners.
    const entry = current()?.chat.getModels()[0];
    if (inventory.length && entry && offer && phase === 'ready') inventory[0] = { ...inventory[0], ...entry };
    const route = ranking && offer && phase === 'ready' ? current()?.route : null;
    // An offering coordinator also advertises its admission queue, so requesters may send to it and
    // wait while its slots are full; the queue's own bounds still refuse explicitly.
    const coordinating = stage?.index === 0 && offer && phase === 'ready' && current(), waitingLine = attemptQueue.getState();
    return { schema: 'reploid.partition-capability/v2', participantId: identity.peerId,
      offer: offer && { id: offer.id, identity: offer.identity }, index: stage?.index ?? null,
      phase, preparation: phase === 'loading' ? publicPreparationProgress(progress) : null, models: inventory, capacity: { ...residentCapacity(),
        ...(coordinating ? { attemptQueue: { queued: waitingLine.queued, maxQueued: waitingLine.maxQueuedAttempts } } : {}) },
      ...(auto && offer && measured ? { assignment: { schema: STAGE_ASSIGNMENT_SCHEMA, modelId: offer.id, modelIdentity: offer.identity, planId: offer.partitionPlanId,
        index: stage?.index ?? null,
        ...(unavailableStages.size ? { eligibleIndexes: eligibleIndexes() } : {}) } } : {}),
      // A ranking coordinator shares its measured per-stage decode cost so automatic contributors can see bottlenecks.
      ...(route ? { stageCosts: { schema: STAGE_COSTS_SCHEMA, modelId: offer.id, modelIdentity: offer.identity, planId: route.planId,
        decodeMs: route.stages.map(row => observations.get(route.planId, row.participantId, row.index)?.decodeMs ?? null) } } : {}) };
  }
  // With ranking, the preferred route is listed first so entry refreshes resolve new attempts to it.
  const routeOwners = () => ranking && current() ? [current(), ...[...routes.values()].filter(row => row !== current())] : [...routes.values()];
  const observe = (route, result) => {
    try {
      observations.record({ planId: route.planId, route, phases: summarizePartitionExecution(result.execution).stepSummary?.phases, at: Date.now() });
    } catch { /* A malformed execution summary is not a measurement. */ }
  };
  // Readiness and failure evidence from the attempt's own runner receipt. Stages that reserved it
  // admitted it; a non-cancelled attempt that stopped during admission was refused by the next stage
  // (including a declined or failed reservation call). Only a fully admitted attempt has an execution
  // outcome; one that never reached admission is not a route outcome, and cancellation is neither.
  const settle = (owner, attemptId, completed, cancelled) => {
    try {
      const receipt = owner.chat.getState().attempts.find(row => row.identity?.attemptId === attemptId);
      if (!receipt) return;
      const admitted = receipt.reservations.length, all = admitted === owner.route.stages.length;
      cancelled ||= receipt.phase === 'cancelled';
      observations.recordOutcome({ planId: owner.route.planId, route: owner.route, admitted, refused: !cancelled && !all,
        execution: cancelled || !all ? null : completed ? 'completed' : 'failed', at: Date.now() });
    } catch { /* A malformed receipt is not an outcome. */ }
  };
  const service = {
    getModels: () => offer && !closed && phase === 'ready' ? routeOwners().flatMap(row => row.chat.getModels()) : [],
    async refresh({ signal } = {}) { await tick(); await current()?.chat.refresh({ signal }); },
    generate(request, controls) {
      const key = canonicalPartitionJson(request.model.partition.route), owner = routes.get(key);
      // A retired, stopping or moving route owner is unavailable capacity; attempts never move to another route.
      assertCapacity(owner && offer && !closed && !stopping && !moving);
      // The decision that chose this route when the attempt arrived travels with its execution record.
      const selection = owner.selection ?? null;
      const running = owner.chat.generate(request, controls);
      if (!observations) return running;
      return running.then(result => {
        observe(owner.route, result); settle(owner, request.attemptId, true, false);
        return selection ? { ...result, execution: { ...result.execution, routeSelection: selection } } : result;
      }, error => { settle(owner, request.attemptId, false, !!controls?.signal?.aborted); throw error; });
    }
  };
  entries = createNetwork({ label: 'reploid-partitions-input', maxPeers: config.maxPeers, timeoutMs: config.connectTimeoutMs,
    createEndpoint: ({ channel, remoteParticipantId }) => createPartitionEntry({ channel, localParticipantId: identity.peerId,
      remoteParticipantId, service, ordered: true, limits: config.inputChannel, inputLimits: config.inputLimits,
      authorize: async input => {
        if (input.requesterId === identity.peerId) return equal(admissions.get(input.attemptId) ?? null, input);
        if (!offer || stopping || moving || stage?.index !== 0 || input.requesterId !== remoteParticipantId || input.coordinatorId !== identity.peerId) return false;
        const owner = routes.get(canonicalPartitionJson(input.route));
        return !!owner && input.modelIdentity === program?.model.identity && input.planId === program?.planId;
      } }) });
  discovery = createPartitionDiscovery({ identity, catalog, policy: config, peers, createNetwork, describe, onChange: notify });
  async function closeOwner(owner) {
    if (closedOwners.has(owner)) { debt.delete(owner); return; }
    debt.add(owner); await owner.close(); debt.delete(owner); closedOwners.add(owner);
  }
  async function closeChat(chat) {
    await closeOwner(chat);
    for (const receipt of chat.getState().attempts.filter(row => row.phase === 'cleanup-failed')) {
      if (unknownAttempts.some(row => row.identity.attemptId === receipt.identity.attemptId)) continue;
      unknownAttempts.push(receipt); if (unknownAttempts.length > config.limits.maxAttempts) unknownAttempts.shift();
    }
  }
  async function retire() {
    // Chat settles its private attempts before channels and shared weights retire.
    const chats = [...routes.values()].map(row => row.chat);
    const settled = await Promise.allSettled(chats.map(closeChat));
    if (settled.some(row => row.status === 'rejected')) throw new AggregateError(settled.filter(row => row.status === 'rejected').map(row => row.reason), 'Ordered chat settlement failed');
    routes.clear(); currentKey = null;
    if (execution) { await closeOwner(execution); execution = null; }
    if (program) { await closeOwner(program.resident); program = null; }
    for (const owner of [...debt]) await closeOwner(owner);
  }
  async function prepare() {
    const selected = offer, preparationOwners = new Set(), observeProgress = createPreparationProgressObserver();
    let observingPreparation = true;
    let candidate = null;
    phase = 'loading'; error = null; tickError = null; notify();
    loading = Promise.resolve().then(() => loadProgram(selected, stage.index, {
      signal: AbortSignal.any([lifetime.signal, controller.signal]), participantId: identity.peerId, ordered: { stage: structuredClone(stage) },
      ...(device ? { device, attemptBytes: admission.attemptBytes } : {}),
      registerCleanup(owner) { assert(typeof owner?.close === 'function', 'Preparation cleanup owner required'); preparationOwners.add(owner); return () => preparationOwners.delete(owner); },
      onProgress(value) { if (observingPreparation) { progress = observeProgress(value); notify(); } }
    }));
    try {
      candidate = await loading;
      assert(candidate?.resident && typeof candidate.resident.getState === 'function'
        && typeof candidate.resident.close === 'function', 'Returned ordered resident owner required');
      const observed = candidate.resident.getState();
      assert(candidate.resident.id === stage.participantId && candidate.resident.index === stage.index && candidate.model.id === selected.id && candidate.model.identity === selected.identity
        && observed.ready && observed.descriptor.schema === 'doppler.resident-partition/v2'
        && observed.descriptor.planId === candidate.planId && candidate.plan.stageCount === observed.descriptor.stageCount
        && (selected.partitionRequest === undefined || candidate.planId === selected.partitionPlanId
          && candidate.plan.stageCount === stageCountFor(selected))
        && ['transportId', 'residentId', 'executionId'].every(key => candidate.resident[key] === stage[key]), 'Loaded ordered stage identity mismatch');
      program = candidate;
      preparationOwners.clear(); // Validated handoff transfers loading ownership to the resident.
      if (closed || offer !== selected || stopping) return;
      execution = createNetwork({ label: ORDERED_PARTITION_CHANNEL, maxPeers: config.maxPeers, timeoutMs: config.connectTimeoutMs,
        ordered: { maxRouteBytes: options.maxRouteBytes, async validateRoute(route, context) {
          if (!offer || stopping || moving || closed || !program) return false;
          try {
            const checked = await validatePartitionRoute(program.runtime, program.plan, route), local = checked.stages[stage.index];
            if (!equal(local, stage) || checked.modelIdentity !== program.model.identity) return false;
            return context.incoming ? stage.index > 0 && checked.stages[0].participantId === context.remoteParticipantId
              && checked.stages[0].transportId === context.remoteTransportId
              : stage.index === 0 && checked.stages.some(row => row.index > 0 && row.participantId === context.remoteParticipantId && row.transportId === context.remoteTransportId);
          } catch { return false; }
        } },
        createEndpoint: ({ channel, remoteParticipantId, remoteTransportId, route }) => {
          const index = stage.index || route.stages.find(row => row.participantId === remoteParticipantId && row.transportId === remoteTransportId)?.index;
          return createPartitionPeer({ channel, localParticipantId: identity.peerId, remoteParticipantId, runtime: program.runtime,
            plan: program.plan, planId: program.planId, modelIdentity: program.model.identity, authority,
            contributor: stage.index > 0 ? program.resident : null, limits: config.executionChannel, receiverLimits: config.receiver,
            onReceiveTiming, followUps: openFollowUps?.(remoteTransportId) ?? null, ordered: { route, partitionIndex: index, requiresTokenIds: program.stageTokenRequirements?.[index] } });
        } });
      phase = 'ready'; progress = null; readyAt = Date.now(); quicken();
    } catch (cause) {
      for (const owner of preparationOwners) debt.add(owner);
      if (typeof candidate?.resident?.close === 'function') debt.add(candidate.resident);
      phase = 'failed'; error = cause.message;
      if (auto && candidate === null && cause.code === 'RESOURCE_EXHAUSTED'
        && !closed && offer === selected && !stopping) {
        const failedIndex = stage.index;
        try {
          // A loader may already have allocated buffers or opened storage.
          // Settle every registered owner before trying another stage.
          await retire();
          if (!closed && offer === selected && !stopping) {
            unavailableStages.add(failedIndex); stage = null; phase = 'waiting'; progress = null;
          }
        } catch (cleanup) { error = new AggregateError([cause, cleanup], 'Ordered capacity recovery cleanup failed').message; }
      }
    } finally { observingPreparation = false; loading = null; notify(); }
  }
  const healthy = owner => owner.ports.every(port => port.getState().ready);
  /** Opt-in: rank complete admissible routes by expected cost; peer id only breaks ties. A stage
   * without an eligible prepared offer reports unavailable capacity rather than a partial route. */
  async function rankedRoute(selection, existing) {
    const eligible = await eligiblePartitionStages(selection);
    if (eligible.candidates.some(rows => !rows.length)) return selectPartitionRoute(selection);
    const capacity = new Map(selection.capabilities.map(peer => [peer.participantId, peer.description?.capacity ?? null]));
    let ranked;
    try {
      ranked = rankPartitionRoutes({ planId: eligible.planId, observations, policy: costPolicy, now: selection.now,
        open: [...routes.values()].filter(healthy).map(row => row.route.stages),
        candidates: eligible.candidates.map(rows => rows.map(row => ({ ...row, local: row.participantId === identity.peerId,
          capacity: structuredClone(capacity.get(row.participantId)) }))),
        workload: { ...ranking.workload, allocationBytes: 0 },
        // Every enumerated route stays listed so the current one is always found if admissible.
        limits: { maxParticipants: config.maxPeers, maxRoutes: options.maxSelectionSteps, maxSelectionSteps: options.maxSelectionSteps } });
    } catch (cause) {
      if (cause?.message !== ROUTE_RANKING_WORK_LIMIT) throw cause;
      return existing ? { route: existing.route, reason: 'retain-prepared-route', ranking: 'work-limit' }
        : { ...await selectPartitionRoute(selection), ranking: 'work-limit' };
    }
    const chat = existing?.chat.getState();
    const chosen = preferRoute({ current: existing && healthy(existing) ? existing.route : null, ranked,
      active: !!(chat?.active || chat?.pendingInputs), margin: ranking.margin });
    const stageIds = route => JSON.stringify(route.stages.map(({ participantId, transportId, residentId, executionId }) =>
      [participantId, transportId, residentId, executionId]));
    const same = route => stageIds(route) === stageIds(chosen);
    const record = reason => routeSelectionRecord({ policy: costPolicy, workload: ranking.workload, ranked, reason, decidedAt: selection.now,
      maxRoutes: options.maxRoutes, chosen: chosen ? ranked.find(same) ?? null : null });
    if (!chosen) return { route: null, reason: 'no-admissible-route', selection: record('no-admissible-route') };
    if (existing && chosen === existing.route) return { route: existing.route, reason: 'retain-ranked-route', selection: record('retain-ranked-route') };
    const route = await validatePartitionRoute(program.runtime, program.plan, { schema: PARTITION_ROUTE_SCHEMA,
      modelId: eligible.model.id, modelIdentity: eligible.model.identity, planId: eligible.planId, activation: eligible.activation,
      stages: chosen.stages.map(({ index, participantId, transportId, residentId, executionId }) => ({ index, participantId, transportId, residentId, executionId })) });
    return { route, reason: 'ranked-route', measured: chosen.measured, cost: chosen.cost, selection: record('ranked-route') };
  }
  async function reconcile() {
    if (!offer || !program || stage.index !== 0 || stopping || closed || phase !== 'ready') return;
    const existing = current();
    if (!ranking && existing && healthy(existing)) {
      // Discovery/signaling loss does not terminate a still-authorized healthy channel.
      decision = { route: existing.route, reason: 'retain-prepared-route' }; return;
    }
    for (const [key, owner] of routes) {
      const state = owner.chat.getState();
      // With ranking, a healthy route that is no longer preferred retires once its own attempts finish.
      if (healthy(owner) && (!ranking || key === currentKey) || state.active || state.pendingInputs) continue;
      await closeChat(owner.chat);
      for (const row of owner.route.stages.slice(1)) await execution.retire(row.transportId, { route: owner.route });
      routes.delete(key); if (currentKey === key) currentKey = null;
    }
    if (!ranking && routes.size >= options.maxRoutes) return;
    const now = Date.now(), local = { participantId: identity.peerId, transportId: stage.transportId, available: true,
      observedAt: now, expiresAt: now + config.inputLimits.descriptorTtlMs, description: describe() };
    const remote = discovery.getSnapshot().filter(peer => peer.participantId !== identity.peerId).map(peer => ({ ...peer,
      description: peer.description && { ...peer.description, models: (peer.description.models || []).filter(model => model.index !== 0) } }));
    const selection = { runtime: program.runtime, plan: program.plan, model: program.model,
      capabilities: [local, ...remote].slice(0, config.maxPeers), now,
      limits: { maxPeers: config.maxPeers, maxStages: config.limits.maxStages, maxOffersPerPeer: config.maxStageOffersPerPeer, maxSelectionSteps: options.maxSelectionSteps } };
    const kept = existing && healthy(existing) ? existing : null;
    decision = ranking ? await rankedRoute(selection, kept) : await selectPartitionRoute(selection);
    if (!decision.route) {
      if (kept) { decision = { ...decision, route: kept.route }; if (decision.selection) kept.selection = decision.selection; }
      return;
    }
    const route = decision.route, key = canonicalPartitionJson(route);
    if (routes.has(key)) { if (decision.selection) routes.get(key).selection = decision.selection; currentKey = key; return; }
    if (ranking && routes.size >= options.maxRoutes) { decision = { ...decision, route: kept?.route ?? null, reason: 'route-limit' }; return; }
    const ports = [];
    try {
      for (const row of route.stages.slice(1)) {
        const started = performance.now();
        ports.push(await execution.connect(row.transportId, { route }));
        // Opening a new route is the preparation a not-yet-open route still needs.
        observations?.recordOpening({ planId: route.planId, stage: row, openingMs: performance.now() - started, at: Date.now() });
      }
      assert(offer && !stopping && !closed, 'Contribution stopped while opening route');
      const chat = createPartitionChat({ runtime: program.runtime, model: program.model, authority, plan: program.plan,
        planId: program.planId, limits: config.limits, grantTtlMs: config.grantMs,
        ordered: { route, stages: [program.resident, ...ports], queue: attemptQueue, onStepTiming },
        authorizeRequester: async () => !!offer && !closed && !stopping && !moving });
      routes.set(key, { route, ports, chat, selection: decision.selection ?? null });
      await chat.refresh({ signal: controller.signal }); currentKey = key; notify();
    } catch (cause) {
      // Network owns even a rejected or unacknowledged opening until explicit settlement.
      if (!routes.has(key)) {
        const cleanup = await Promise.allSettled(route.stages.slice(1).map(row => execution.retire(row.transportId, { route })));
        const failures = cleanup.filter(row => row.status === 'rejected').map(row => row.reason);
        if (failures.length) { debt.add(execution); throw new AggregateError([cause, ...failures], 'Ordered route opening and settlement failed'); }
      }
      throw cause;
    }
  }
  const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  // Fresh allocation labels per preparation; participant and transport come from the host binding.
  const autoIdentity = index => ({ index, participantId: identity.peerId, transportId: auto.transportId,
    residentId: 'auto-' + hex(), executionId: 'auto-' + hex() });
  function plan(current) {
    const capabilities = discovery.getSnapshot(), now = Date.now(), stageCount = stageCountFor(offer);
    const demand = replicas ? stageDemand({ model: offer, stageCount, capabilities, now, maxOffersPerPeer: config.maxStageOffersPerPeer,
      queueBound: replicas.queueBound, bottleneckRatio: replicas.bottleneckRatio }) : null;
    const decision = planStageAssignment({ participantId: identity.peerId, model: offer, stageCount, capabilities, now, current,
      maxOffersPerPeer: config.maxStageOffersPerPeer, demand,
      eligibleIndexes: unavailableStages.size ? eligibleIndexes() : null });
    return { ...decision, decidedAt: now, ...(demand ? { demand } : {}) };
  }
  // Idle: no admitted, queued, pending or unsettled attempt on this resident or any of its routes.
  function idle() {
    const state = program.resident.getState();
    return !(state.activeAttempts > 0) && !(state.reservations?.active > 0) && !debt.size
      && [...routes.values()].every(row => { const chat = row.chat.getState();
        return !chat.active && !chat.unsettled && !chat.pendingInputs && !chat.unsettledInputs; });
  }
  async function reassess() {
    if (!auto || !offer || !measured || stopping || closed || moving || loading) return;
    if (!program && phase === 'waiting') {
      assignment = plan(null);
      if (assignment.index === null) { notify(); return; }
      stage = autoIdentity(assignment.index); await prepare();
      return;
    }
    if (!program || phase !== 'ready'
      || Date.now() - readyAt < auto.dwellMs || !idle()) return;
    const next = plan(stage.index);
    assignment = next;
    if (!next.move) return;
    // Synchronously refuse new admissions before any await; nothing is active to move.
    moving = Promise.resolve().then(() => program.resident.drain?.());
    phase = 'stopping'; notify();
    try {
      // Drain owns pending device work. Keep its resident and allocation until
      // settlement succeeds; a failed drain remains owned for explicit stop.
      await moving;
      await retire();
      if (!offer || stopping || closed) return;
      stage = autoIdentity(next.index); await prepare();
    } catch (cause) { phase = 'failed'; error = cause.message; }
    finally { moving = null; notify(); }
  }
  async function tick() {
    if (closed) return;
    if (ticking) return ticking;
    // Without autoStage the tick is exactly the Launch 1 sequence: refresh, then reconcile.
    ticking = (async () => {
      if (auto) await measure(); await discovery.refresh(); if (auto) await reassess(); await reconcile();
      // An opening whose rollback failed still holds its owner: that reason stays until the owner is settled.
      if (!debt.size) tickError = null;
      notify();
    })();
    try { await ticking; } catch (cause) { tickError = cause.message; notify(); }
    finally { ticking = null; }
  }
  const localEntry = {
    id: identity.peerId,
    async refresh({ signal } = {}) {
      await service.refresh({ signal });
      return { ready: !!offer && !stopping && !moving && phase === 'ready', descriptor: { models: service.getModels() } };
    },
    async generate(input, { signal, onDelta, onUsage, onActivity, onOutput, onState, publication, onPublished }) {
      assert(equal(admissions.get(input.attemptId), input), 'Local ordered input is not approved');
      assert((publication !== undefined) === (input.publication !== undefined), 'Local ordered publication requires its requester context');
      const model = service.getModels().find(row => equal(row.partition?.route, input.route) && row.availability === 'ready');
      assert(model, 'Approved local ordered route unavailable');
      // The same requester-owned scope as a remote entry, without a channel.
      const scope = publication === undefined ? null : createEntryPublicationScope({ request: input, owner: publication, onPublished,
        authorize: () => equal(admissions.get(input.attemptId), input),
        maxControlBytes: config.inputChannel?.maxControlBytes, maxOutputCharacters: config.inputLimits.maxOutputCharacters });
      let failure = null, result;
      try {
        result = await service.generate({ meshId, participantId: identity.peerId, threadId: input.threadId,
          attemptId: input.attemptId, placementGeneration: input.placementGeneration, disclosureExpiresAt: input.disclosureExpiresAt, model, messages: structuredClone(input.messages), ...(input.generationRequest ? {generationRequest: input.generationRequest} : {}),
          ...(scope ? { publication: structuredClone(input.publication) } : {}), ...(input.charge !== undefined ? { charge: structuredClone(input.charge) } : {}),
          privacy: input.privacy, privacyBinding: input.privacyBinding, permissions: { sharingScope: 'approved-partition-path' } }, { signal, ...(input.charge !== undefined && onOutput ? { onOutput } : {}),
          ...(scope ? { publication: entryPublicationPort((method, body) => scope.call(method, body)) } : {}),
          requestApproval: async () => equal(admissions.get(input.attemptId), input), onActivity: value => onActivity?.(value), onUsage: value => onUsage?.({schema:value.schema,inputTokens:value.inputTokens,outputTokens:value.outputTokens}), onDelta: event => onDelta?.(event.text),
          // The same admission state a remote entry forwards: queued while waiting, executing once admitted.
          onState: value => { if (value?.threadId === input.threadId && value.attemptId === input.attemptId) return onState?.(value.status); } });
        if (scope) {
          const projection = scope.getProjection();
          assert(projection.count > 0 && projection.terminal && result.content === projection.content, 'Local result differs from durable publication');
        }
      } catch (error) { failure = error; }
      try { await scope?.close({ cancel: failure !== null }); }
      catch (error) { failure = failure ? new AggregateError([failure, error], 'Local ordered execution and publication cancellation failed') : error; }
      if (failure) throw failure;
      return { content: result.content, ...(result.usage ? {usage: result.usage} : {}), execution: summarizePartitionExecution(result.execution) };
    }
  };
  async function refreshed(entry, transportId, model, signal) {
    let state;
    try { state = await entry.refresh({ signal }); }
    catch (cause) { if (!signal?.aborted && entry !== localEntry) discovery.invalidateModel(transportId, model); throw cause; }
    const selected = state.descriptor?.models.find(row => row.id === model.id && row.identity === model.identity && samePartitionAdapters(row, model)
      && row.availability === 'ready' && row.partition?.schema === 'reploid.partition-selection/v2');
    if (!state.ready || !selected) discovery.invalidateModel(transportId, model);
    return { state, model: selected };
  }
  const timer = setInterval(tick, config.pollMs);
  // Optional: a route forms over several observations (a later stage's readiness, the entry stage's
  // route to it, then the requester's view of that entry), and each one waited for the next pollMs
  // tick. With openingPollMs and openingWindowMs declared, this participant ticks at openingPollMs
  // while it sees no ready ordered model, for at most openingWindowMs after it starts, contributes
  // or becomes ready. Steady-state polling stays at pollMs.
  let openingUntil = 0, openingTimer = null;
  const stopOpening = () => { if (openingTimer !== null) { clearInterval(openingTimer); openingTimer = null; } };
  function quicken() {
    if (config.openingPollMs === undefined || closed) return;
    openingUntil = Date.now() + config.openingWindowMs;
    openingTimer ??= setInterval(() => {
      if (closed || Date.now() >= openingUntil || getModels().some(model => model.availability === 'ready')) { stopOpening(); return; }
      tick();
    }, config.openingPollMs);
  }
  quicken();
  return Object.freeze({ getState, getModels,
    subscribe(listener) { listeners.add(listener); notifyObservers([listener], getModels); return () => listeners.delete(listener); },
    async contribute(modelId, approved, adapters) {
      assert(approved === true && (stage || auto) && !closed, 'Approve an explicitly assigned stage before contributing');
      assert(!offer && !stopping && !debt.size && !program, 'Previous ordered contribution must settle before replacement');
      const selected = catalog.find(model => model.id === modelId); assert(selected, 'No pinned ordered model');
      unavailableStages.clear(); measured = findUnfitStages === null;
      offer = selectPartitionContribution(selected, adapters);
      if (auto) {
        const count = stageCountFor(offer);
        if (!Number.isSafeInteger(count) || count < 2 || count > config.limits.maxStages
          || typeof offer.partitionPlanId !== 'string' || !offer.partitionPlanId) {
          offer = null; throw new Error('Automatic stage assignment requires a declared ordered plan');
        }
      }
      controller = new AbortController(); phase = 'waiting'; error = null; tickError = null; quicken();
      if (auto) {
        // The contributor's own choice from what discovery observed; never a remote assignment.
        notify(); await measure();
        if (!offer || stopping || closed) return;
        await discovery.refresh();
        if (!offer || stopping || closed) return;
        await reassess();
      } else await prepare();
      if (offer && !stopping && phase === 'ready') await tick();
    },
    stop() {
      if (stopping) return stopping;
      offer = null; phase = 'stopping'; controller?.abort(new Error('Ordered contribution stopped')); notify();
      const wait = [loading, ticking, measuring];
      stopping = Promise.resolve().then(async () => {
        await Promise.allSettled(wait);
        try { await retire(); phase = 'idle'; error = null; tickError = null; progress = null; if (auto) { stage = null; assignment = null; unavailableStages.clear(); } }
        catch (cause) { phase = 'failed'; error = cause.message; throw cause; }
        finally { notify(); }
      }).finally(() => { stopping = null; });
      return stopping;
    },
    async generate(request, controls) {
      request = structuredClone(request);
      const requested = generationRequest(request.generationRequest);
      assert(!requested || requested.maxOutputTokens <= config.limits.maxTokens, 'Caller token limit exceeds route budget');
      request = structuredClone(request);
      const published = controls.publication !== undefined;
      assert(!closed && request.canonical === undefined && (!published || typeof controls.onPublished === 'function'
        && /^[a-f0-9]{32}$/.test(controls.publisherEpoch)), 'Ordered automatic entry requires ordinary execution and, when publishing, the requester-owned writer');
      const signal = controls.signal ? AbortSignal.any([lifetime.signal, controls.signal]) : lifetime.signal;
      signal.throwIfAborted();
      const observed = discovery.getSnapshot();
      if (offer && stage?.index === 0 && current()) observed.unshift({ participantId: identity.peerId, transportId: stage.transportId,
        available: true, description: describe() });
      const selected = selectPartitionExecution({ model: request.model, capabilities: observed, ordered: true });
      // Nothing is sent when no coordinator can take the attempt; a full advertised queue says so.
      if (!selected.transportId && selected.eligibility.some(row => row.reason === 'input-owner-queue-full')) throw partitionFailure('CAPACITY_QUEUE_FULL');
      assertCapacity(selected.transportId);
      const entry = selected.transportId === stage?.transportId ? localEntry : await entries.connect(selected.transportId);
      const initial = await refreshed(entry, selected.transportId, request.model, signal), model = structuredClone(initial.model);
      assertCapacity(initial.state.ready && model);
      requireGenerationCapability(model, requested);
      const route = canonicalPartitionRoute(model.partition.route), identityBinding = { schema: 'reploid.partition-attempt/v2', route,
        requesterId: identity.peerId, threadId: request.threadId, attemptId: request.attemptId, placementGeneration: request.placementGeneration ?? 0 };
      const privacyBinding = await partitionPrivacyBinding(request, route.stages.map(stage => stage.participantId), route);
      const disclosure = orderedPartitionDisclosure(identityBinding, privacyBinding);
      let expiresAt = Date.now() + config.grantMs;
      const approved = await controls.requestApproval({ id: crypto.randomUUID(), threadId: request.threadId, attemptId: request.attemptId,
        operation: 'generate-partition', peerId: route.stages[0].participantId, recipientIdentity: route.stages[0].participantId,
        ...structuredClone(model.partition), modelId: model.id, modelIdentity: model.identity, adapterIdentities: partitionAdapterIdentities(model), disclosure, privacyBinding, expiresAt, executionTimeoutMs: config.grantMs,
        input: { messages: structuredClone(request.messages), ...(requested ? {generationRequest: requested} : {}), recipients: [...new Set([...disclosure.tokenRecipients, ...disclosure.outputRecipients])] } });
      signal.throwIfAborted(); assert(approved === true && Date.now() < expiresAt, 'Ordered disclosure declined or expired');
      expiresAt = Math.min(controls.authorizationExpiresAt?.() ?? expiresAt, Date.now() + config.grantMs);
      const checked = await refreshed(entry, selected.transportId, model, signal);
      assertCapacity(checked.state.ready && checked.model);
      assert(equal(checked.model.partition, model.partition), 'Approved ordered route changed; review a new attempt');
      signal.throwIfAborted(); assert(Date.now() < expiresAt, 'Ordered disclosure expired');
      const input = { schema: 'reploid.partition-input/v6', operation: 'generate', meshId, requesterId: identity.peerId,
        coordinatorId: route.stages[0].participantId, route, modelId: model.id, modelIdentity: model.identity, planId: route.planId,
        ...(controls.onActivity ? {activity:'reploid.partition-activity/v1'} : {}),
        // This requester reports the coordinator's admission state (queued, then executing).
        attemptState: ATTEMPT_STATE_SCHEMA,
        threadId: request.threadId, attemptId: request.attemptId, placementGeneration: identityBinding.placementGeneration, disclosureExpiresAt: expiresAt, messages: request.messages, privacy: request.privacy, privacyBinding, ...(requested ? {generationRequest: requested} : {}),
        ...(published ? { publication: { schema: ORDERED_PUBLICATION_CONTEXT_SCHEMA, publisherEpoch: controls.publisherEpoch, deadlineAt: expiresAt } } : {}),
        // A charged attempt's signed binding, made after its spending binding; outputs return for acknowledgment.
        ...(controls.charge && typeof controls.onOutput === 'function' ? { charge: structuredClone(controls.charge) } : {}) };
      assert(!admissions.has(input.attemptId), 'Ordered requester attempt already admitted'); admissions.set(input.attemptId, structuredClone(input));
      let sequence = 0, executing = false;
      // The attempt stays queued until its coordinator admits it: by the coordinator's own notice, or,
      // from a coordinator that sends none, by the first delta, usage or activity of this attempt (a
      // committed publication marks the conversation executing itself).
      const state = status => controls.onState?.({ threadId: request.threadId, attemptId: request.attemptId, status,
        execution: { placement: 'ordered-layer-partition', identity: identityBinding } });
      const admitted = () => { if (!executing) { executing = true; state('executing'); } };
      const first = callback => callback && ((...args) => { admitted(); return callback(...args); });
      try {
        state('queued');
        const result = await entry.generate(input, { signal, ...(published ? { publication: controls.publication, onPublished: controls.onPublished } : {}),
          ...(input.charge ? { onOutput: controls.onOutput } : {}),
          onState: status => { if (status === 'executing') admitted(); },
          ...(controls.onActivity ? {onActivity: first(activity => controls.onActivity({threadId:request.threadId,attemptId:request.attemptId,...activity}))} : {}),
          onUsage: first(usage => controls.onUsage?.({threadId: request.threadId, attemptId: request.attemptId, ...usage})),
          onDelta: first(text => controls.onDelta?.({ threadId: request.threadId, attemptId: request.attemptId, sequence: sequence++, text })) });
        return { ...result, threadId: request.threadId, attemptId: request.attemptId, modelId: model.id, modelIdentity: model.identity,
          adapterIdentities: partitionAdapterIdentities(model), execution: { ...result.execution, selection: selected } };
      } finally { admissions.delete(input.attemptId); }
    },
    close() {
      if (closing) return closing;
      closed = true; clearInterval(timer); stopOpening(); lifetime.abort(new Error('Ordered mesh closed'));
      closing = (async () => {
        const stopped = await Promise.allSettled([this.stop()]);
        const independent = await Promise.allSettled([closeOwner(entries), closeOwner(discovery)]);
        const failures = [...stopped, ...independent].filter(row => row.status === 'rejected').map(row => row.reason);
        if (failures.length) throw new AggregateError(failures, 'Ordered automatic cleanup remains unsettled');
        authority.close(); listeners.clear(); admissions.clear();
      })().catch(cause => { closing = null; throw cause; });
      return closing;
    }
  });
}
