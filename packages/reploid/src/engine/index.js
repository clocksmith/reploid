/**
 * The engine interface: what Reploid may ask of the package that runs a model.
 *
 * An engine declares capabilities. Each is a set of named functions loaded on first use, and a caller names
 * the ones it needs. A capability the engine does not declare, or a needed function it lacks, is refused with
 * a code; nothing falls back to another engine. Importing this module loads no engine.
 */
import { ReploidError } from '../contracts/error.js';

/** Baseline exports of each capability in the pinned engine. */
export const ENGINE_CAPABILITIES = Object.freeze({
  /** Run part of a model: plans, identities, resident stages and activation frames. */
  split: Object.freeze([
    'ACTIVATION_TENSOR_SCHEMA', 'LAYER_PARTITION_SCHEMA', 'ORDERED_LAYER_PARTITION_SCHEMA',
    'admitResidentPrompt', 'canonicalGenerationIdentity', 'comparePartitionExecution',
    'createLayerPartitionPlan', 'createManifestResidentPartitionFactory', 'createOrderedLayerPartitionPlanFromManifest',
    'createResidentPartitionFactory', 'deserializeActivationFrame',
    'getPartitionActivationContract', 'hashLayerPartitionPlan', 'hashPartitionGeneration',
    'metadataDigest', 'residentAttemptDigest', 'residentPublicationDecisionDigest', 'resolveLayerPartition',
    'serializeActivationFrame', 'tokenDigest', 'validateActivationFrameForPlan', 'validateAdmissionPublication',
    'validateExecutionPublication', 'validateOrderedLayerPartitionPlan', 'validateOrdinaryActivation',
    'validateResidentAttemptIdentity', 'validateResidentCursor'
  ]),
  /** Open a signed model package. */
  signed: Object.freeze(['openCapsule']),
  /** Limit and read the engine's own GPU memory. */
  memory: Object.freeze(['configureDeviceMemoryBudget', 'inspectDeviceMemory']),
  /** Open model files that are checked piece by piece. */
  pieces: Object.freeze(['createVerifiedPieceStorage']),
  /** Read the device the engine is using. */
  device: Object.freeze(['getDevice', 'getKernelCapabilities']),
  /** Give the device back. */
  teardown: Object.freeze(['getDevice', 'destroyBufferPool']),
  /** Hash model files. */
  storage: Object.freeze(['createBlake3Hasher']),
  /** Say which adapter features a model manifest needs. */
  gpuNeeds: Object.freeze(['readModelGpuNeeds']),
  /** List, read and remove the models a browser keeps. */
  modelStore: Object.freeze(['computeHash', 'deleteStorageEntry', 'listModels', 'listStorageInventory', 'openModelReadSession']),
  /** Download a whole model, or reopen a downloaded one. */
  modelCache: Object.freeze(['ensureModelCachedSource', 'loadPersistentModelSource']),
  /** Open a model from files the caller supplies. */
  modelFiles: Object.freeze(['createArtifactStorageContext']),
  /** Open a downloaded model's stored files directly. */
  modelDirectory: Object.freeze(['openModelDirectory', 'usesPinnedFiles']),
  /** Read ranges of stored model files off the page's thread, and keep the files from changing meanwhile. */
  fileReaders: Object.freeze(['createOpfsRangeReaders']),
  /** Say how large each model is. */
  modelSizes: Object.freeze(['readModelSizes']),
  /** Train an adapter. */
  training: Object.freeze(['createNativeQwenLoRATrainer', 'loadNativeQwenTrainingPipeline'])
});

// Doppler says which part owns each tensor since 0.3.1. It stays out of the baseline, because older supported versions lack it.
const partitionExports = ['resolvePartitionTensorOwnership'];
const optionalExports = { pieces: partitionExports, split: partitionExports };
const refuse = (message, code) => { throw new ReploidError(message, { code }); };

/**
 * @param {{ name: string, capabilities: Record<string, () => Promise<object>>, wholeModel?: () => object,
 *   packageEntry?: () => string }} definition
 */
export function defineEngine({ name, capabilities, wholeModel, packageEntry }) {
  if (typeof name !== 'string' || !name) throw new TypeError('An engine needs a name');
  const loaders = { ...capabilities };
  for (const [id, load] of Object.entries(loaders)) {
    if (!Object.hasOwn(ENGINE_CAPABILITIES, id)) throw new TypeError(`Unknown engine capability: ${id}`);
    if (typeof load !== 'function') throw new TypeError(`Engine capability ${id} needs a loader`);
  }
  // One view per loaded module, so two callers hold the same object. It reads through to the module, as an import does.
  const views = new WeakMap();
  const viewOf = (id, module) => {
    const known = views.get(module) ?? views.set(module, new Map()).get(module);
    if (!known.has(id)) {
      const names = ENGINE_CAPABILITIES[id].concat(optionalExports[id] ?? []);
      known.set(id, Object.freeze(Object.defineProperties({}, Object.fromEntries(names.filter(key => key in module)
        .map(key => [key, { enumerable: true, get: () => module[key] }])))));
    }
    return known.get(id);
  };
  const missing = what => refuse(`Engine ${name} does not support ${what}`, 'ENGINE_CAPABILITY_MISSING');
  return Object.freeze({
    name,
    capabilities: Object.freeze([...(wholeModel ? ['whole-model'] : []), ...Object.keys(loaders)]),
    supports: id => id === 'whole-model' ? Boolean(wholeModel) : Object.hasOwn(loaders, id),
    /** The functions of one capability. `needs` names the ones the caller cannot do without. */
    async load(id, needs = []) {
      if (!Object.hasOwn(loaders, id)) missing(id);
      const view = viewOf(id, await loaders[id]());
      for (const key of needs) if (!(key in view)) missing(`${id}.${key}`);
      return view;
    },
    /** A new service that opens and runs whole models. */
    wholeModel: () => wholeModel ? wholeModel() : missing('whole-model'),
    /** A file inside the installed engine package, for identity and version checks. */
    packageEntry: () => packageEntry ? packageEntry() : missing('package identity')
  });
}
