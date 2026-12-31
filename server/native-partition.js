import { randomUUID } from 'node:crypto';
import { snapshotWorkPartitionSelection, createWorkPartitionPlan, orderedStageCount, isWorkOrderedModel, snapshotWorkPartitionStage, workOrderedResidentOptions } from '../shared/host/work-partition-plan.js';
import { resolvePartitionGeneration } from '../shared/config/partition-generation.js';
import policy from '../shared/config/partition-policy.json' with { type: 'json' };
import {
  createPartitionPreparationOwner, createResidentPartition, createSignedResidentFactory, createPartitionStageCommitAuthority, residentPreparationProgress
} from '../packages/reploid/src/mesh/index.js';
import { createPartitionTokenizerGuard } from '../shared/host/work-partition-tokenizer-guard.js';
import { prepareLocalPackRelease } from '../shared/pool/pack-release-policy.js';
import { openNativeReleaseCheckpoints } from './native-release-storage.js';
import { assertWorkResidentCapsule } from '../shared/host/work-partition-capsule.js';
import { createModelAdapterResolver } from '../packages/reploid/src/adapters/resident.js';
import { requireValue } from './native-host-utils.js';
import { nativePartitionRuntimeConfig } from './native-partition-limits.js';
import { openNativeModelSource } from './native-model-source.js';
import { orderedTokenRequirements } from './native-stage-pieces.js';
import { withGpuMemoryCheck } from './native-gpu-host.js';
import { engine } from './engine/index.js';

function resolveStagePlan(runtime, manifest, selected, index, source) {
  const plan = createWorkPartitionPlan(runtime, manifest, selected, index);
  const requirements = source && isWorkOrderedModel(selected) ? orderedTokenRequirements(manifest, plan,
    runtime.resolvePartitionTensorOwnership, { index, requiresTokenIds: source.requiresTokenIds }) : {};
  return { plan, planId: runtime.hashLayerPartitionPlan(plan), ...requirements };
}

/** The stages of a split this computer cannot hold, before it announces itself for any. Opens no device and fetches no weight. */
export async function findUnfitStages({ model, files, signal, gpuBufferBytes = bytes => bytes }) {
  const selected = snapshotWorkPartitionSelection(model), runtime = await engine.load('split');
  return files.unfitStages(selected, { signal, stages: Array.from({ length: orderedStageCount(selected) }, (_, index) => ({ index,
    resolvePlan: manifest => resolveStagePlan(runtime, manifest, selected, index),
    maxGpuBytes: gpuBufferBytes(selected.partitionRuntime?.maxGpuBufferBytes?.[index] ?? policy.maxGpuBufferBytes) })) });
}

export async function openNativePartition({ model: selected, modelDirectory, nativeGpu, index, signal, participantId,
  files, releaseDirectory, registerCleanup, canonical = null, ordered = null, device = null, attemptBytes, onProgress = () => {},
  gpuBufferBytes, onStageFill = null, evidenceSigner = null, onEvidence = null, shaderCache = null, resolveSource = null, sourceRuntime = null, gpuKeepAwake = null }) {
  selected = snapshotWorkPartitionSelection(selected);
  const stageBinding = snapshotWorkPartitionStage(selected, index, participantId, ordered, canonical);
  if (selected.capsule !== undefined) requireValue(files && selected.packOpenOptions && selected.executablePack && releaseDirectory,
    'Signed native resident requires release policy, checkpoint directory and pinned artifact source');
  const configured = { ...selected, generation: resolvePartitionGeneration(selected) };
  if (sourceRuntime !== null) {
    requireValue(selected.capsule === undefined && !files && resolveSource === null && !canonical,
      'Explicit source runtime cannot replace signed, canonical or custody-backed partition loading');
    requireValue(sourceRuntime.runtime && sourceRuntime.gather && typeof sourceRuntime.assertCurrent === 'function',
      'Explicit source runtime requires its selected runtime, gather policy and identity recheck');
    signal.throwIfAborted();
    await sourceRuntime.assertCurrent();
    signal.throwIfAborted();
  }
  // A selected source runtime is one module that carries all three.
  const load = async capability => sourceRuntime === null ? engine.load(capability) : sourceRuntime.runtime;
  const runtime = await load('split'), memory = await load('memory'), pieces = await load('pieces');
  const orderedOptions = workOrderedResidentOptions(runtime, stageBinding);
  if (canonical) {
    requireValue(typeof runtime.canonicalGenerationIdentity === 'function' && selected.canonicalGeneration
      && canonical.identity?.peerId === participantId && canonical.participantEpoch === canonical.epochs?.participantEpoch,
    'Canonical native contribution requires declared generation, provider capability and durable epochs');
    canonical.epochs.assertCurrent();
  }
  const gpu = await nativeGpu({ model: selected, mode: 'partition' }); signal.throwIfAborted();
  await memory.configureDeviceMemoryBudget({ maxBytes: gpuBufferBytes ?? selected.partitionRuntime?.maxGpuBufferBytes?.[index] ?? policy.maxGpuBufferBytes });
  const stage = { index, resolvePlan: manifest => resolveStagePlan(runtime, manifest, selected, index) };
  // An empty model directory is filled with this stage only. A directory that already holds a model is read as it is.
  if (onStageFill && files && resolveSource === null && isWorkOrderedModel(selected)) {
    await files.fillStageModel(selected, { stageIndex: index, signal, onProgress: event => {
      onStageFill(event); if (event.phase === 'start') onProgress({ stage: 'acquiring', message: 'Downloading this computer\'s part of the model' });
    }, resolvePlan: stage.resolvePlan });
    signal.throwIfAborted();
  }
  const source = await openNativeModelSource({ model: selected, modelDirectory, signal, runtime: pieces, files, resolveSource, stage,
    gather: sourceRuntime?.gather ?? null });
  let resident, release = null, capsuleVerification = null, commitAuthority = null;
  const ownerId = canonical ? randomUUID().replaceAll('-', '') : null;
  let ownershipRecorded = false;
  const cleanupOwner = createPartitionPreparationOwner({ source, registerCleanup,
    errorMessage: 'Native preparation cleanup failed',
    onSettled() { if (ownershipRecorded) { canonical.epochs.settle(ownerId); ownershipRecorded = false; } } });
  const { closeSources, trackSession } = cleanupOwner;
  const tokenizer = createPartitionTokenizerGuard(source.storage);
  const onLoadProgress = event => { const progress = residentPreparationProgress(event); if (progress) onProgress(progress); };
  try {
    signal.throwIfAborted();
    const manifest = source.manifest;
    const { plan, planId, ...requirements } = resolveStagePlan(runtime, manifest, selected, index, source);
    let canonicalOptions = {};
    if (canonical) {
      canonical.epochs.assertCurrent();
      const generation = runtime.canonicalGenerationIdentity(selected.canonicalGeneration.policy,
        selected.canonicalGeneration.executionIdentity, plan.vocabSize);
      const stage = { participantId, participantEpoch: canonical.participantEpoch,
        deviceEpoch: randomUUID().replaceAll('-', ''), residentId: randomUUID(), partitionIndex: index,
        executionId: generation.executionIdentity };
      stage.stageId = runtime.metadataDigest('reploid.partition-resident-stage/v1', { modelIdentity: selected.identity, planId, ...stage });
      commitAuthority = createPartitionStageCommitAuthority({ runtime, identity: canonical.identity, stage });
      cleanupOwner.commitAuthority = commitAuthority;
      canonicalOptions = { canonicalGeneration: selected.canonicalGeneration, canonicalRuntime: runtime,
        canonicalCommitAuthority: { getStage: () => { canonical.epochs.assertCurrent(); return commitAuthority.getStage(); },
          async sign(request) { canonical.epochs.assertCurrent(); const result = await commitAuthority.sign(request); canonical.epochs.assertCurrent(); return result; },
          close: () => commitAuthority.close() } };
    }
    let factory;
    if (selected.capsule !== undefined) {
      requireValue(source.artifactStore, 'Signed native resident requires a pinned artifact source');
      release = await prepareLocalPackRelease({ model: configured,
        openCheckpoints: () => openNativeReleaseCheckpoints({ directory: releaseDirectory }) });
      cleanupOwner.release = release;
      const { openCapsule } = await engine.load('signed', ['openCapsule']);
      factory = createSignedResidentFactory({ createFactory: runtime.createResidentPartitionFactory,
        openCapsule, model: configured, artifactStore: source.artifactStore, release,
        assertSession: assertWorkResidentCapsule, closeSources, trackSession, canonical: !!canonical,
        onVerification: value => { capsuleVerification = value; }, onLoadProgress });
    } else factory = runtime.createManifestResidentPartitionFactory({ resolveAdapter: createModelAdapterResolver({ models: [selected], acquire: files?.acquireAdapter }), manifest, manifestIdentity: selected.identity, onLoadProgress,
      runtimeConfig: nativePartitionRuntimeConfig(selected, configured.generation),
      createStorage: async () => tokenizer.storage });
    if (gpuKeepAwake) factory = gpuKeepAwake.wrapFactory(factory, gpu.getDevice);
    resident = createResidentPartition({ runtime: factory, model: configured, plan, planId, index, participantId,
      limits: policy.limits, onEvidence, ...canonicalOptions, ...orderedOptions, ...(device ? { device, attemptBytes } : {}),
      // Ordered stages sign receipts for charged attempts with this host's participant identity.
      ...(orderedOptions.ordered && evidenceSigner?.participantId === participantId ? { evidence: evidenceSigner } : {}) });
    cleanupOwner.resident = resident;
    onProgress({ stage: 'opening', message: 'Opening native assigned partition' });
    if (canonical) { canonical.epochs.begin(ownerId); ownershipRecorded = true; }
    const prepared = await withGpuMemoryCheck(gpu, () => resident.prepare({ approved: true, signal }));
    tokenizer.assertAvailable();
    // A complete preparation lets the process seal its shader cache; the outcome is reported, never thrown.
    shaderCache?.seal({ ...prepared?.descriptor?.pipelinePreparation, planId, index, modelIdentity: selected.identity });
    const bindCanonicalMethod = (name, value) => {
      if (typeof value !== 'function') return value;
      if (name === 'close') return () => cleanupOwner.close();
      if (name === 'closeAttempt') return (...args) => value(...args);
      return (...args) => {
          canonical.epochs.assertCurrent(); const result = value(...args);
          if (result?.then) return result.then(output => { canonical.epochs.assertCurrent(); return output; });
          canonical.epochs.assertCurrent(); return result;
      };
    };
    return { runtime, model: configured, plan, planId, ...requirements, resident: canonical ? Object.freeze(Object.fromEntries(
      Object.entries(resident).map(([name, value]) => [name, bindCanonicalMethod(name, value)]))) : resident,
      getGatherReceipt: source.getGatherReceipt ?? null,
      getReceipt: () => ({ ...(selected.capsule === undefined ? source.getReceipt() : { sourceAcquisition: source.getReceipt() }),
        ...(sourceRuntime ? { runtimeSource: sourceRuntime.receipt, workerGather: sourceRuntime.gather } : {}),
        host: 'node', openingMode: selected.capsule === undefined ? 'pinned-manifest' : 'signed-capsule',
        capsuleVerification, memory: memory.inspectDeviceMemory() }) };
  } catch (error) {
    const openingError = tokenizer.explain(error);
    const failures = [openingError];
    try { await cleanupOwner.close(); } catch (cleanup) { failures.push(cleanup); }
    if (failures.length > 1) throw new AggregateError(failures, 'Native opening and cleanup failed');
    throw openingError;
  }
}
