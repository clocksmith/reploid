/** Run one identified request on this computer, on one peer or across a split. It owns only the scheduler it creates. */
import { requestExecutionPolicy, assertAvailableExecutionPolicy, plaintextExecutionRoute, bindExecutionRoute, sameExecutionBinding, executionError,
  createChatScheduler, CHAT_SCHEDULER_POLICY, remoteDisclosureKind } from '../../packages/reploid/src/chat/index.js';
import { createModelAdapterResolver } from '../../packages/reploid/src/adapters/resident.js';
import { normalizeGenerationSettings, GENERATION_SETTINGS_SCHEMA } from '../../packages/reploid/src/execution/index.js';
import { publicProviderHardware } from '../../packages/reploid/src/mesh/index.js';
import { findCatalogModel } from '../config/doppler-local-models.js';
import executionPolicy from '../config/chat-execution-policy.json' with { type: 'json' };
import { readWorkGenerationCompletion } from '../infrastructure/generation-completion.js';
import { createWorkResidentProvider } from '../providers/work-resident-provider.js';
import { generateOnPeer } from '../providers/peer-inference.js';
import { currentPartitionRoute } from './partition-release.js';
import { watchRoute } from './partition-stages.js';
import { requirePeerAnswerText } from './work-peer-result.js';

// This scheduler runs the device owner's own chats on their own GPU. The token budget and the queue allowance per
// participant share a contributed computer fairly between strangers, so the owner's own conversations all queue here.
const ownerSchedulerPolicy = Object.freeze({ ...CHAT_SCHEDULER_POLICY, participantTokenBudget: Number.MAX_SAFE_INTEGER,
  maxRequestsPerParticipant: CHAT_SCHEDULER_POLICY.maxConcurrentAttempts });

const assert = (ok, message) => { if (!ok) throw new Error(message); };

/**
 * Runs a split answer and notes on its failure which stages stopped serving meanwhile (`stageGap`, indexes from 0).
 * Nothing is noted for an answer that was stopped.
 */
async function withStageGap({ model, observe, controls }, run) {
  const watch = watchRoute(model, observe);
  let started = false;
  try {
    return await run({ ...controls,
      requestApproval: preview => { watch.look(); return controls.requestApproval(preview); },
      onDelta: envelope => { if (!started) { started = true; watch.look(); } return controls.onDelta?.(envelope); } });
  } catch (error) {
    const gap = controls.signal?.aborted ? null : watch.gap();
    if (gap && error instanceof Error) error.stageGap = { stages: model.partition.route.stages.length, ...gap };
    throw error;
  }
}

/** The same chat result envelope for local and whole-request peer execution. */
// The attempt's phase and thinking observers, bound to its ids. A peer's are accepted only after
// its disclosure was approved (`approved`); local execution passes none.
function generationObservers(controls, ids, approved = null) {
  const accept = () => assert(!approved || approved(), 'Peer execution metadata preceded disclosure approval');
  return {
    ...(typeof controls.onPhase === 'function' ? { onPhase: phase => { accept(); controls.onPhase({ ...ids, phase }); } } : {}),
    ...(typeof controls.onThinking === 'function' ? { onThinking: text => { accept(); controls.onThinking({ ...ids, text }); } } : {})
  };
}

function chatResult({ threadId, attemptId }, result, placement) {
  const completion = readWorkGenerationCompletion(result);
  return { threadId, attemptId, modelId: result.model, modelIdentity: result.modelIdentity,
    adapterIdentities: result.adapterIdentities, content: result.content,
    execution: { ...placement, modelId: result.model, modelIdentity: result.modelIdentity,
      adapterIdentities: result.adapterIdentities, completion, stopReason: completion?.stopReason ?? null,
      ...(result.executionReceipt ? { executionReceipt: structuredClone(result.executionReceipt) } : {}),
      // Who consumed and who provided this answer (reploid.operation-roles/1), as the requester's verifier derived them
      // from the countersigned receipt (mesh/peer-generation.js). Unsigned; the answer's provider is read from here.
      ...(result.operationRoles ? { operationRoles: structuredClone(result.operationRoles) } : {}),
      timing: result.timing ?? null, hardware: publicProviderHardware(result.hardware) } };
}

export function createChatExecution({ localExecution = true, service, swarm, partitions, scheduler, models, getModels, profile, earning = null, fleet = null, resolveLocalSource, isCached = () => false, onChange = () => {}, captureFailure = null, onFailureCapture = null, policy = executionPolicy }) {
  const limits = structuredClone(policy);
  assert(limits && Object.keys(limits).length === 2
    && Number.isSafeInteger(limits.defaultOutputTokens) && limits.defaultOutputTokens > 0
    && Number.isSafeInteger(limits.maxOutputTokens) && limits.maxOutputTokens >= limits.defaultOutputTokens,
  'Invalid chat execution token policy');
  Object.freeze(limits);
  let local = null, residentOf = null;
  const capturedFailures = [];
  const MAX_CAPTURED_FAILURES = 64;

  /** `captureFailure` is the app's recorder (Poolday: pool/failure-capture.js); without one nothing is kept. */
  const recordLocalFailure = async (request, error) => {
    if (!captureFailure) return;
    try {
      const model = request?.model;
      if (!model?.id) return;
      const lastUser = [...(request.messages || [])].reverse().find((m) => m?.role === 'user');
      const promptText = typeof lastUser?.content === 'string'
        ? lastUser.content
        : JSON.stringify(request.messages || []);
      const failureCase = await captureFailure({
        runId: String(request.attemptId || request.threadId || `attempt-${Date.now()}`),
        modelIdentity: {
          modelId: model.id,
          identity: model.identity || null,
          adapters: (model.adapters || []).map((a) => ({ id: a.id || null, identity: a.identity || null })),
        },
        prompt: promptText,
        failureCause: error instanceof Error ? error.message : String(error),
        expectedOutcome: { status: 'completed', duplicateSideEffects: 0 },
        budget: {
          maxTokens: Number(request.maxOutputTokens ?? limits.defaultOutputTokens),
          timeoutMs: 30000,
        },
      });
      capturedFailures.push(failureCase);
      if (capturedFailures.length > MAX_CAPTURED_FAILURES) capturedFailures.shift();
      if (typeof onFailureCapture === 'function') await onFailureCapture(failureCase);
    } catch {
      // Never mask or alter the primary execution error.
    }
  };
  // The same routing execute() applies: partitions always leave this computer; local scope or a ready local copy stays.
  const runsHere = (model, sharingScope, location = 'auto') => localExecution && !model.partition && location !== 'network'
    && (location === 'local' || sharingScope === 'local' || isCached(model) || (local?.ready && local.modelIdentity === model.identity));
  const resolveAdapter = createModelAdapterResolver({ models });
  // Threads keep a model selection without its load options (chat/workspace.js); loading reads them from the catalog.
  const withLoadOptions = model => {
    const known = [...(getModels?.() || []), ...(models || [])].find(item => item.id === model.id && item.identity === model.identity && item.loadOptions);
    return known && !model.loadOptions ? { ...model, loadOptions: structuredClone(known.loadOptions) } : model;
  };

  const sessionScheduler = scheduler || createChatScheduler({
    policy: ownerSchedulerPolicy,
    open: async reqModel => {
      const resident = createWorkResidentProvider({ service, model: withLoadOptions(reqModel),
        resolveAdapter, resolveSource: resolveLocalSource, generation: profile.generation, maxOutcomeCharacters: profile.maxOutcomeCharacters,
        onChange(state) { local = state; onChange(); } });
      return {
        async prepare({ signal }) { await resident.prepare({ signal }); residentOf = resident; },
        run: (req, { signal: runSignal, onDelta, onPhase, onThinking }) => resident.generate(req.messages, onDelta,
          { signal: runSignal, adapters: req.model.adapters || [], maxOutputTokens: req.maxOutputTokens,
            contextOwner: req.participantId || 'local', contextId: req.threadId, privacy: req.privacy, privacyBinding: req.privacyBinding,
            ...(typeof onPhase === 'function' ? { onPhase } : {}), ...(typeof onThinking === 'function' ? { onThinking } : {}) }),
        reset: async () => assert(resident.getState().ready, 'Resident session requires replacement'),
        // The resident applies and removes adapters inside the same device lease as generation.
        setAdapters: async () => {},
        close: () => { if (residentOf === resident) residentOf = null; return resident.close(); }
      };
    },
    observe: () => {}
  });

  const peerSettings = request => {
    if (request.maxOutputTokens !== undefined) return { settings: normalizeGenerationSettings({ maxOutputTokens: request.maxOutputTokens }) };
    return request.longAnswer ? { settings: { schema: GENERATION_SETTINGS_SCHEMA, maxOutputTokens: limits.maxOutputTokens } } : {};
  };

  const currentSplit = model => currentPartitionRoute(model, getModels(), undefined,
    { privateRoom: swarm?.getState?.()?.discoveryScope === 'private' });
  // Reuse the existing network provider. No simulated production responses.
  const executeInner = async (request, controls) => {
    request = structuredClone(request);
    request.privacy = assertAvailableExecutionPolicy(requestExecutionPolicy(request));
    controls.signal?.throwIfAborted();
    const { threadId, attemptId, model } = request;
    const originalApproval = controls.requestApproval;
    let privacyBinding = null;
    const validatePreview = async preview => {
      assert(preview.privacyBinding, 'A current execution binding is required before remote disclosure');
      const binding = await bindExecutionRoute(request, preview.privacyBinding.route);
      assert(sameExecutionBinding(binding, preview.privacyBinding), 'Execution binding differs from the approved request');
      controls.signal?.throwIfAborted();
      if (privacyBinding && privacyBinding.routeId !== binding.routeId) {
        throw executionError('EXECUTION_PLAN_CHANGED', 'Execution route changed; retry requires a new attempt');
      }
      privacyBinding = binding;
      return originalApproval(preview);
    };
    controls = { ...controls, requestApproval: validatePreview };
    assert(['auto', 'local', 'network'].includes(request.permissions?.executionLocation ?? 'auto'), 'Invalid execution location');
    assert(!(request.permissions?.executionLocation === 'network' && request.privacy.placement === 'local-only'),
      'Network execution requires an explicit network execution policy');
    assert(!(model.partition && (request.permissions?.executionLocation === 'local' || request.permissions?.sharingScope === 'local')), 'This model requires network execution');
    assert(localExecution || (request.privacy.placement !== 'local-only' && request.permissions?.executionLocation !== 'local'
      && request.permissions?.sharingScope !== 'local'), 'This deployment answers on network computers only. Nothing was run on this computer.');
    assert(model.provider === 'doppler', 'Chat requires a Doppler participant');
    // This computer's scheduler and a whole-model peer apply a per-request limit. Elsewhere it would be dropped without notice.
    const staysHere = !model.fleet && !model.partition && (request.privacy.placement === 'local-only'
      || runsHere(model, request.permissions?.sharingScope, request.permissions?.executionLocation));
    assert(request.maxOutputTokens === undefined || (!model.fleet && !model.partition), 'This route cannot apply an output limit. Nothing was sent.');
    // A pinned recovery reaches its one verified computer only through the whole-request peer route.
    assert(!controls.expectedRecipient || (!model.fleet && !model.partition && !staysHere),
      'This route cannot reach the computer that started this answer. Nothing was sent. Start a fresh search.');
    if (model.fleet) { assert(fleet, 'Private computers are not connected'); return fleet.execute(request, controls); }
    const catalogModel = findCatalogModel(model, getModels());
    assert(catalogModel, 'Selected model is not in the verified catalog');
    const allowedAdapters = catalogModel.availableAdapters || [];
    for (const adapter of model.adapters || []) {
      const verified = allowedAdapters.some(a => a.identity === adapter.identity && a.baseModelIdentity === model.identity);
      assert(verified, 'This execution path cannot apply the selected adapter');
    }
    let sequence = 0;
    const state = (status, execution) => controls.onState({ threadId, attemptId, status, execution });

    // Requester-owned history publishes through prepared canonical two-stage or ordinary ordered routes.
    if (controls.publication) assert(model.partition && (model.canonical || model.partition.schema === 'reploid.partition-selection/v2'),
      'Canonical history requires a prepared canonical or ordered partition route');

    if (model.partition) {
      assert(request.privacy.placement !== 'local-only', 'Local-only privacy excludes partition execution');
      assert(currentSplit(model), 'Selected distributed route is unavailable or not qualified for public use');
      assert(partitions?.generate, 'Partition execution service is unavailable');
      // A configured earning client runs each partition attempt under an accepted quote and reports its route records.
      const generate = (req, ctl) => {
        assert(currentSplit(req.model), 'Selected distributed route is unavailable or not qualified for public use');
        return partitions.generate(req, ctl);
      };
      return withStageGap({ model, controls, observe: () => swarm?.getState?.()?.partitionPeers },
        watched => earning ? earning.run(request, watched, generate) : generate(request, watched));
    }

    if (request.privacy.placement === 'local-only' || runsHere(model, request.permissions?.sharingScope, request.permissions?.executionLocation)) {
      const binding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { local: true }));
      const requestedTokens = request.maxOutputTokens ?? (request.longAnswer ? limits.maxOutputTokens : limits.defaultOutputTokens);
      assert(Number.isSafeInteger(requestedTokens) && requestedTokens > 0, 'Invalid chat output token count');
      const maxOutputTokens = Math.min(requestedTokens, limits.maxOutputTokens);
      state('queued', { provider: 'doppler', placement: 'local-webgpu' });
      const result = await sessionScheduler.schedule({
        ...request,
        privacyBinding: binding,
        maxOutputTokens
      }, {
        signal: controls.signal,
        onDelta: text => controls.onDelta({ threadId, attemptId, sequence: sequence++, text }),
        onState: status => state(status, { provider: 'doppler', placement: 'local-webgpu' }),
        ...generationObservers(controls, { threadId, attemptId })
      });
      requirePeerAnswerText(result, profile.maxOutcomeCharacters);
      return chatResult(request, result, { provider: 'doppler', placement: 'local-webgpu' });
    }

    assert(swarm?.generate, 'No connected participant can execute this model');
    let approvedProviderId = null;
    state('queued', null);
    // This port runs inside the conversation's @reploid/core/inference run, so it calls the internal peer binding directly.
    const result = await generateOnPeer({
      swarm, model, privacy: request.privacy, messages: request.messages, signal: controls.signal, contextId: threadId,
      ...peerSettings(request),
      ...(controls.expectedRecipient ? { requiredRecipient: controls.expectedRecipient } : {}),
      async approve(preview) {
        const approved = await controls.requestApproval({ ...preview, peerId: preview.providerId, threadId, attemptId });
        if (approved === true) approvedProviderId = preview.providerId;
        return approved;
      },
      async record(record) {
        if (record.stage === 'approved') {
          assert(approvedProviderId, 'Peer execution metadata preceded disclosure approval');
          state('executing', { provider: 'peer', placement: 'peer-whole-request', peerId: approvedProviderId });
        }
        await controls.onRecord?.(record);
      },
      // The same attempt re-sends to the approved computer only (mesh/request-delivery.js); a new computer needs Retry.
      onDelivery: delivery => {
        if (!approvedProviderId || controls.signal?.aborted) return;
        controls.onDelivery?.(delivery);
        state('executing', { provider: 'peer', placement: 'peer-whole-request', peerId: approvedProviderId,
          ...(delivery === 'reconnecting' ? { delivery: 'reconnecting' } : {}) });
      },
      onPartial: text => controls.onDelta({ threadId, attemptId, sequence: sequence++, text }),
      ...generationObservers(controls, { threadId, attemptId }, () => approvedProviderId),
      onProgress(report) { state('queued', null); controls.onProgress?.(report); }
    });
    const execution = result.peerId
      ? { provider: 'peer', placement: 'peer-whole-request', peerId: result.peerId }
      : { provider: 'doppler', placement: 'local-webgpu' };
    assert(privacyBinding, 'Remote execution has no validated privacy binding');
    return chatResult(request, result, execution);
  };

  const execute = async (request, controls) => {
    try {
      return await executeInner(request, controls);
    } catch (error) {
      await recordLocalFailure(request, error);
      throw error;
    }
  };

  /**
   * The route `execute` would take for this request, described without sending anything: the inference API's
   * resolveRoute port. It follows the same branches as `execute`, which still enforces each of them.
   */
  const resolveRoute = async (request, { model: pin, policy, generation = null }) => {
    const unavailable = message => executionError('EXECUTION_ROUTE_UNAVAILABLE', `${message} Nothing was sent.`);
    const { model } = request;
    if (model?.id !== pin.id || model.identity !== pin.identity
      || JSON.stringify((model.adapters || []).map(adapter => adapter.identity)) !== JSON.stringify(pin.adapterIdentities)) {
      throw unavailable('The prepared model differs from the conversation model.');
    }
    if ((model.fleet || model.partition) && (generation?.maxOutputTokens ?? request.maxOutputTokens ?? null) !== null) {
      throw unavailable('This route cannot apply an output limit.');
    }
    const location = request.permissions?.executionLocation ?? 'auto', scope = request.permissions?.sharingScope;
    if (model.fleet) {
      if (!fleet?.describeRoute) throw unavailable('Private computers are not connected.');
      return fleet.describeRoute({ ...request, privacy: policy });
    }
    if (model.partition) {
      if (policy.placement === 'local-only' || location === 'local' || scope === 'local') throw unavailable('This model requires network execution.');
      if (!currentSplit(model)) throw unavailable('Selected distributed route is unavailable in this room.');
      const partition = model.partition;
      const stages = partition.route?.stages?.map(stage => stage.participantId) ?? [partition.participantA, partition.participantB];
      return { shape: 'split', backend: 'doppler-partition-plaintext/v1', participants: [...new Set(stages)], selection: 'all',
        planIdentity: partition.planId ?? null,
        // A configured earning client charges partition attempts within the person's standing limit; without one, nothing is charged.
        maxCharge: earning ? await earning.chargeCeiling?.() : { kind: 'free' } };
    }
    if (policy.placement === 'local-only' || runsHere(model, scope, location)) {
      if (!localExecution) throw unavailable('This deployment answers on network computers only.');
      return { shape: 'local', backend: 'doppler-plaintext/v1' };
    }
    // Free: the browser has no spending path for a whole-model mesh answer; earning covers partition attempts only.
    if (policy.recipients.kind === 'named') return { shape: 'remote', backend: 'doppler-plaintext/v1', participants: [...policy.recipients.ids], selection: 'one-of', maxCharge: { kind: 'free' } };
    return { shape: 'remote', backend: 'doppler-plaintext/v1', selection: 'any-eligible', maxCharge: { kind: 'free' } };
  };

  /**
   * The context a request would use on this computer, measured by the loaded session with its chat template: prompt
   * tokens, the session's sequence limit and the output budget execute() would reserve. Null unless this request
   * would run here on a ready session of exactly this model; nothing is queued, sent or loaded.
   */
  const measureLocal = async (request) => {
    const { model } = request;
    const location = request.permissions?.executionLocation ?? 'auto', scope = request.permissions?.sharingScope;
    if (!model || model.fleet || model.partition || model.adapters?.length) return null;
    const placement = request.privacy ? requestExecutionPolicy(request).placement : null;
    if (!(placement === 'local-only' || runsHere(model, scope, location)) || !localExecution) return null;
    if (!local?.ready || local.modelIdentity !== model.identity || !residentOf?.measurePrompt) return null;
    const measured = await residentOf.measurePrompt(request.messages);
    if (!measured) return null;
    const outputTokens = Math.min(measured.defaultOutputTokens ?? limits.defaultOutputTokens, limits.defaultOutputTokens);
    return { promptTokens: measured.promptTokens, limit: measured.maxSeqLen, outputTokens, outputShrinks: true,
      chatTemplate: measured.useChatTemplate };
  };

  let closing = null;
  return Object.freeze({
    execute,
    resolveRoute,
    measureLocal,
    /** The output limit this deployment applies on this computer, for a context preview of a remote route. */
    outputPolicy: () => ({ ...limits }),
    /** The disclosure a request for this model would make, or null when it runs on this computer. */
    remoteDisclosure(model, sharingScope, location) {
      if (model.fleet) return 'public';
      return runsHere(model, sharingScope, location) ? null : remoteDisclosureKind(model);
    },
    prepareLocal: model => sessionScheduler.prepare(model),
    async unloadLocal() { assert(!scheduler, 'A borrowed scheduler cannot be unloaded here'); await sessionScheduler.unload(); local = null; onChange(); },
    getLocalState: () => local ? structuredClone(local) : null,
    getState: () => structuredClone(sessionScheduler.getState()),
    getCapturedFailures: () => capturedFailures.map((c) => structuredClone(c)),
    close() {
      // Injected schedulers are borrowed and may serve other conversation owners.
      closing ??= Promise.resolve().then(() => scheduler ? undefined : sessionScheduler.close()).catch(error => {
        closing = null;
        throw error;
      });
      return closing;
    }
  });
}
