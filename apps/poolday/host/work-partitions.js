import { createPartitionPreparationOwner } from '../../../shared/vendor/reploid/mesh/partitions/preparation-owner.js';
/** Host composition of explicit manifest or signed Capsule residents and verified pieces. */
import { createResidentPartition, createPartitionStageCommitAuthority } from '../../../shared/vendor/reploid/mesh/index.js';
import { engine } from '../../../shared/engine/browser.js';
import { resolvePartitionGeneration } from '../../../shared/config/partition-generation.js';
import { createWorkAdapterResolver } from '../providers/work-adapter.js';
import policy from '../../../shared/config/partition-policy.json' with { type: 'json' };
import { openPackReleaseCheckpoints } from '../infrastructure/pack-release-storage.js';
import { prepareLocalPackRelease } from '../../../shared/pool/pack-release-policy.js';
import { assertWorkResidentCapsule } from '../../../shared/host/work-partition-capsule.js';
import { createSignedResidentFactory } from '../../../shared/vendor/reploid/mesh/partitions/signed-resident-factory.js';
import { residentPreparationProgress } from '../../../shared/vendor/reploid/mesh/partitions/partition-preparation-progress.js';
import { snapshotWorkPartitionSelection, createWorkPartitionPlan,
  snapshotWorkPartitionStage, workOrderedResidentOptions } from '../../../shared/host/work-partition-plan.js';
import { createPartitionTokenizerGuard } from '../../../shared/host/work-partition-tokenizer-guard.js';

export async function loadWorkPartition(files, selected, index, { signal, participantId, onProgress, registerCleanup, canonical = null, ordered = null,
  device = null, attemptBytes, evidenceSigner = null }) {
  canonical = canonical ? Object.freeze({ identity: canonical.identity, participantEpoch: canonical.participantEpoch }) : null;
  selected = snapshotWorkPartitionSelection(selected);
  const stage = snapshotWorkPartitionStage(selected, index, participantId, ordered, canonical);
  const model = { ...selected, generation: resolvePartitionGeneration(selected) };
  const openedAt = performance.now();
  const runtime = await engine.load('split'), memory = await engine.load('memory');
  const orderedOptions = workOrderedResidentOptions(runtime, stage);
  if (canonical && (typeof runtime.canonicalGenerationIdentity !== 'function'
    || canonical.identity?.peerId !== participantId || !/^[a-f0-9]{32}$/.test(canonical.participantEpoch)
    || !selected.canonicalGeneration)) throw new Error('Canonical contribution requires declared generation and provider capability');
  await memory.configureDeviceMemoryBudget({ maxBytes: selected.partitionRuntime?.maxGpuBufferBytes?.[index] ?? policy.maxGpuBufferBytes });
  const acquisitionStarted = performance.now();
  const source = await files.preparePartitionSource(selected, { signal, onProgress });
  const manifest = source.manifest;
  let resident = null, release = null, capsuleVerification = null, commitAuthority = null;
  const cleanupOwner = createPartitionPreparationOwner({ source, registerCleanup });
  const { closeSources, trackSession } = cleanupOwner;
  const tokenizer = createPartitionTokenizerGuard(source.storage);
  const onLoadProgress = event => { const progress = residentPreparationProgress(event); if (progress) onProgress?.(progress); };
  try {
    signal?.throwIfAborted();
    const plan = createWorkPartitionPlan(runtime, manifest, selected, index);
    const planId = runtime.hashLayerPartitionPlan(plan);
    let canonicalOptions = {};
    if (canonical) {
      const generation = runtime.canonicalGenerationIdentity(selected.canonicalGeneration.policy,
        selected.canonicalGeneration.executionIdentity, plan.vocabSize);
      const stage = { participantId, participantEpoch: canonical.participantEpoch,
        deviceEpoch: crypto.randomUUID().replaceAll('-', ''), residentId: crypto.randomUUID(), partitionIndex: index,
        executionId: generation.executionIdentity };
      stage.stageId = runtime.metadataDigest('reploid.partition-resident-stage/v1', { modelIdentity: model.identity, planId, ...stage });
      commitAuthority = createPartitionStageCommitAuthority({ runtime, identity: canonical.identity, stage });
      cleanupOwner.commitAuthority = commitAuthority;
      canonicalOptions = { canonicalGeneration: selected.canonicalGeneration, canonicalRuntime: runtime, canonicalCommitAuthority: commitAuthority };
    }
    let factory;
    if (selected.capsule !== undefined) {
      if (!source.artifactStore || !selected.packOpenOptions || !selected.executablePack) {
        throw new Error('Signed resident requires an explicit Capsule, release policy and pinned artifact source');
      }
      release = await prepareLocalPackRelease({ model, openCheckpoints: openPackReleaseCheckpoints });
      cleanupOwner.release = release;
      const { openCapsule } = await engine.load('signed', ['openCapsule']);
      factory = createSignedResidentFactory({ createFactory: runtime.createResidentPartitionFactory,
        openCapsule, model, artifactStore: source.artifactStore, release,
        assertSession: assertWorkResidentCapsule, closeSources, trackSession,
        canonical: !!canonical, onVerification: value => { capsuleVerification = value; }, onLoadProgress });
    } else factory = runtime.createManifestResidentPartitionFactory({ resolveAdapter: createWorkAdapterResolver({ models: [selected], acquire: files.acquireAdapter }), manifest, manifestIdentity: model.identity, onLoadProgress,
      runtimeConfig: selected.partitionRuntime?.runtimeConfig ?? { shared: { bufferPool: policy.bufferPool, debug: { profiler: { enabled: policy.profileGpu } } },
        inference: { session: { kvcache: { maxSeqLen: model.generation.maxSeqLen },
          prefillChunkLayers: policy.prefillChunkLayers, prefillTokenChunkSize: policy.prefillTokenChunkSize } } },
      createStorage: async () => tokenizer.storage });
    resident = createResidentPartition({ runtime: factory, model, plan, planId, index,
      participantId, limits: policy.limits, ...canonicalOptions, ...orderedOptions, ...(device ? { device, attemptBytes } : {}),
      // Ordered stages sign receipts for charged attempts with this host's participant identity.
      ...(orderedOptions.ordered && evidenceSigner?.participantId === participantId ? { evidence: evidenceSigner } : {}) });
    cleanupOwner.resident = resident;
    await resident.prepare({ approved: true, signal });
    tokenizer.assertAvailable();
    const preparation = { openMs: performance.now() - openedAt,
      acquisitionAndMaterializationMs: performance.now() - acquisitionStarted,
      memoryAtOpen: memory.inspectDeviceMemory() };
    return { runtime, model, plan, planId, resident: canonical ? Object.freeze({ ...resident,
      close() { commitAuthority.close(); return resident.close(); } }) : resident,
      getReceipt: () => ({ ...(selected.capsule === undefined ? source.getReceipt() : { sourceAcquisition: source.getReceipt() }),
        preparation, memory: memory.inspectDeviceMemory(),
        openingMode: selected.capsule === undefined ? 'pinned-manifest' : 'signed-capsule', capsuleVerification }) };
  } catch (error) {
    const openingError = tokenizer.explain(error);
    const failures = [openingError];
    try { await cleanupOwner.close(); } catch (cleanup) { failures.push(cleanup); }
    if (failures.length > 1) throw new AggregateError(failures, 'Partition opening and cleanup failed');
    throw openingError;
  }
}
