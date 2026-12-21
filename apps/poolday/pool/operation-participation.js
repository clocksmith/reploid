/** Explicit product participation for an application-selected operation. */
import config from '../../../shared/pool/pool-config.json' with { type: 'json' };
import { createPoolIdentity } from '../../../shared/pool/identity.js';
import { exportPublicKey, sha256Hex } from '../../../shared/pool/inference-receipt.js';
import { createLocalPackExecutor } from '../../../shared/pool/local-pack-executor.js';
import { createOperationRoomProvider } from '../../../shared/pool/operation-room-network.js';
import { packPeerModel } from '../../../shared/pool/peer-pack-job.js';
import { hashDopplerEvidence } from '../../../shared/pool/executable-pack.js';
import { validateOperationModel } from '../../../shared/pool/operation-model.js';
import { createPackOperationRegistry } from '../../../shared/pool/pack-operation-adapters.js';
import { snapshotPackOperationData as snapshot } from '../../../shared/pool/pack-operation.js';
import { normalizeExecutionAdapterSet } from '../../../shared/pool/adapter-execution.js';
const assert = (ok, message) => { if (!ok) throw new Error(message); };

export function createOperationParticipation({ networkOptions, onChange = () => {},
  policy: input = config.operationParticipation, executorFactory = createLocalPackExecutor,
  createProvider = createOperationRoomProvider, registry = createPackOperationRegistry(),
  adapterResolver = null, observeAdapters = async () => [] }) {
  const policy = snapshot(input);
  assert(policy.schema === 'reploid.pool.operation-participation-policy/v1'
    && typeof policy.identityNamespace === 'string' && policy.identityNamespace.length > 0
    && Number.isSafeInteger(policy.maxConfigurationBytes) && policy.maxConfigurationBytes > 0
    && Number.isSafeInteger(policy.maxModelArtifactBytes) && policy.maxModelArtifactBytes > 0
    && Array.isArray(policy.inputClasses) && policy.inputClasses.length > 0, 'Sharing policy is missing');
  let provider = null, executor = null, starting = null, stopping = null;
  let state = { phase: 'idle', modelId: null, error: null }, epoch = 0;
  const notify = patch => { state = { ...state, ...patch }; onChange({ ...state, provider: provider?.getState() ?? null }); };
  const stop = () => {
    if (stopping) return stopping;
    // Revoke admission before waiting, and retain this generation's owners.
    epoch++;
    const active = provider, ownedExecutor = executor, opening = starting;
    stopping = Promise.resolve().then(async () => {
      const errors = [];
      try { await active?.close(); } catch (error) { errors.push(error); }
      try { await ownedExecutor?.close(); } catch (error) { errors.push(error); }
      // A late start must observe the revoked epoch before stop reports idle.
      await opening?.catch(() => {});
      if (errors.length) {
        const error = new AggregateError(errors, 'Sharing cleanup failed; stop again to retry');
        notify({ phase: 'failed', error: error.message });
        throw error;
      }
      provider = null; executor = null;
      notify({ phase: 'idle', modelId: null, error: null });
    }).finally(() => { stopping = null; });
    notify({ phase: 'stopping' });
    return stopping;
  };
  return {
    getState: () => ({ ...state, provider: provider?.getState() ?? null }),
    async start({ configuration, model: suppliedModel, executionAdapters, approved }) {
      assert(state.phase === 'idle' && !stopping, 'Stop sharing before changing models');
      assert(approved === true, 'Confirm the model publisher and sharing first');
      assert((configuration !== undefined) !== (suppliedModel !== undefined), 'Choose one explicit model configuration');
      const selected = configuration !== undefined ? snapshot(configuration)
        : { model: snapshot(suppliedModel), executionAdapters };
      const legacy = configuration !== undefined;
      const model = legacy ? selected.generator : selected.model;
      assert(!legacy || selected.schema === 'reploid.document-models/v1' && model,
        'Choose document model settings with an answer model');
      const validation = validateOperationModel(model, registry);
      assert(validation.ok, validation.reasons.join('; '));
      const definition = registry[model.executablePack.requiredOperation].definition;
      assert(!legacy || definition.dopplerOperation.name === 'generate', 'Choose an answer model');
      const inputClasses = definition.inputClasses.remote.filter(value => policy.inputClasses.includes(value));
      assert(inputClasses.length > 0, 'The configured sharing policy does not permit this operation input class');
      assert(model.packOpenOptions?.trustedSigners && Object.keys(model.packOpenOptions.trustedSigners).length > 0,
        'Model settings must identify their publisher');
      assert(model.executablePack.artifacts.reduce((sum, artifact) => sum + artifact.sizeBytes, 0) <= policy.maxModelArtifactBytes,
        'This model exceeds the configured download allowance');
      const token = ++epoch;
      const current = () => assert(token === epoch, 'Sharing cancelled');
      const opening = Promise.resolve().then(async () => {
        current();
        const approvedAdapters = await normalizeExecutionAdapterSet(
          selected.executionAdapters === undefined ? config.peerJobs.execution.adapters.defaultAdapterSet : selected.executionAdapters,
          { model: packPeerModel(model), policy: config.peerJobs.execution.adapters }); current();
        assert(!approvedAdapters.length || adapterResolver, 'Connect the approved specializations before sharing this model');
        const identity = createPoolIdentity('provider', { localOnly: true, namespace: policy.identityNamespace });
        const keys = await identity.getSigningKeyPair(); current();
        const publicKey = await exportPublicKey(keys.publicKey);
        const keyId = await sha256Hex(Uint8Array.from(atob(publicKey), char => char.charCodeAt(0))); current();
        const modelIdentity = await hashDopplerEvidence(packPeerModel(model)); current();
        executor = executorFactory();
        provider = createProvider({ ...networkOptions(), identity: { keyId, publicKey, privateKey: keys.privateKey }, models: [model], executor, adapterResolver,
          authorize: job => token === epoch && state.phase === 'sharing'
            && job.body.intent.adapterSet.every(entry => approvedAdapters.some(approved => approved.identity === entry.identity)),
          observeCapabilities: async execution => ({ schema: config.peerJobs.providerCapabilitySchema.observationSchema,
            observedAt: Date.now(), gpuIdentity: null,
            models: [{ identity: modelIdentity, availability: executor.getState().retainedModelId === model.modelId ? 'resident' : 'fetchable' }],
            adapters: (await observeAdapters()).filter(row => approvedAdapters.some(entry => entry.identity === row.identity)),
            experts: [], operations: [registry[model.executablePack.requiredOperation].definition.dopplerOperation],
            executionOffers: [{ schema: 'reploid.execution-offer/v1', id: 'direct-plaintext', backend: 'doppler-plaintext/v1', kind: 'plaintext',
              modelIdentities: [modelIdentity], operation: definition.dopplerOperation.name, protocol: null, evidence: null }],
            inputClasses, resources: { ...policy.resources, activeJobs: execution.active ? 1 : 0, queuedJobs: execution.queued } }),
          onError: error => { if (token === epoch) notify({ error: error.message }); } });
        await provider.start(); current(); notify({ phase: 'sharing' });
      });
      starting = opening;
      notify({ phase: 'starting', modelId: model.modelId, error: null });
      try {
        await opening;
      } catch (error) {
        if (token === epoch) { await stop(); notify({ error: error.message }); }
        throw error;
      } finally {
        if (starting === opening) starting = null;
      }
    },
    stop,
    close: stop
  };
}
