/** Native whole-model contribution uses the same scoped provider as browser chat. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256Digest } from './hashing.js';
import { engine } from './engine/index.js';
import { createNativeResidentProvider } from './native-resident-provider.js';
import { openNativeModelSource } from './native-model-source.js';
import { assertNotStageDirectory } from './native-stage-directory.js';
import { withGpuMemoryCheck } from './native-gpu-host.js';
import { exceededHostMemory, readHostMemory } from './native-node-doctor.js';
import { createModelAdapterResolver, selectPreparedAdapters } from '../packages/reploid/src/adapters/resident.js';
import profile from '../shared/config/work-profile.json' with { type: 'json' };
import { resolvePartitionGeneration } from '../shared/config/partition-generation.js';
import { GENERATION_SETTINGS_CAPABILITY, assertSettingsSupported, normalizeGenerationSettings } from '../packages/reploid/src/execution/index.js';
import { hasToolMessages, modelToolCallFormat } from '../shared/infrastructure/tool-call-constraint.js';
import { isDigest } from '../packages/reploid/src/contracts/computer-records.js';

/** What this provider applies itself: the caller's output limit reaches the sampler options. */
export const NATIVE_WHOLE_MODEL_SETTINGS = Object.freeze({ ...GENERATION_SETTINGS_CAPABILITY, maxOutputTokens: true });
/** Tools are added only for a model whose catalog entry declares the tool-call format: the scoped
 * provider then renders the conversation and masks tokens so a call names a declared tool with
 * valid arguments. An unknown `toolCallFormat` throws. Output schemas and thinking stay unsupported. */
const NATIVE_TOOL_MODEL_SETTINGS = Object.freeze({ ...NATIVE_WHOLE_MODEL_SETTINGS, tools: true });
export function nativeWholeModelSettings(model) {
  const base = modelToolCallFormat(model) ? NATIVE_TOOL_MODEL_SETTINGS : NATIVE_WHOLE_MODEL_SETTINGS;
  const backend = model.wholeRuntime?.reversePromptBackend;
  if (backend === undefined) return base;
  if (!isDigest(backend)) throw Error('Reverse-prompt contribution requires a qualified backend digest');
  return Object.freeze({ ...base, reversePromptBackends: Object.freeze([backend]) });
}

/**
 * A warning for a load that may need more memory than is free now, or null. It never refuses: the figure is an estimate,
 * and a separate graphics card has memory of its own. An engine whose buffers the catalog caps below the size of the
 * weights keeps only part of them loaded, so the cap counts then.
 */
function memoryWarning(model, { totalSize }, host) {
  const cap = model.loadOptions?.runtimeConfig?.shared?.bufferPool?.budget?.maxTotalBytes ?? Infinity;
  const bytes = Math.min(totalSize, cap);
  if (!exceededHostMemory(bytes, host)) return null;
  const gib = value => (value / 2 ** 30).toFixed(1);
  return `${model.id} may need ${gib(bytes)} GiB of memory, and ${gib(host.availableBytes)} GiB is available now. Loading goes on, but it can fail or slow this computer down.`;
}

/** `fill({signal})`, when given, completes the model directory from verified peer pieces before
 * the manifest is read (server/native-model-files.js fillWholeModel); stop aborts it. */
export function createNativeWholeModel({ model, modelDirectory, nativeGpu, owner = null, onChange = () => {}, fill = null,
  configureMemory = async maxBytes => (await engine.load('memory', ['configureDeviceMemoryBudget'])).configureDeviceMemoryBudget({ maxBytes }),
  resolveAdapter = createModelAdapterResolver({ models: [model] }),
  service = engine.wholeModel(),
  createResident = createNativeResidentProvider, providerPolicy = profile, resolveGeneration = resolvePartitionGeneration,
  retainGovernedAdapter = false, hostMemory = readHostMemory, onWarning = message => console.warn(message),
  // Only on a device with a memory limit does the engine clear idle buffers when a new conversation starts. Without one,
  // each new prompt length leaves its own set behind until the driver has no more to give. A host that serves this one
  // model for its whole life asks for that with a limit no model reaches. The engine refuses to change a device's limit
  // while anything is allocated, so a host that later loads something else on the same device must not ask.
  clearIdleMemory = false,
  // With `model.wholeRuntime.gather` (a catalog entry or an operator configuration) the weights are read through authenticated
  // worker gathering instead of the plain file loader; these two are replaced in tests.
  openSource = openNativeModelSource, loadGatherRuntime = () => engine.load('pieces', ['createVerifiedPieceStorage']) }) {
  model = structuredClone(model);
  model.adapters = selectPreparedAdapters(model);
  const settingsCapability = nativeWholeModelSettings(model);
  let resident = null, preparing = null, stopping = null, closed = false, enabled = false, filling = null;
  // The runtime reports ready when its own load returns, before this host has confirmed that the GPU
  // accepted every allocation. Until then the model is still loading to everyone outside.
  let confirmed = false;
  // Owned authenticated storage of a gathered whole model. It outlives preparation and is closed only
  // after the resident that reads from it has closed.
  let gathered = null, residentClose = null, cleanupError = null;
  const closeResident = () => {
    const retiring = resident;
    if (!retiring) return;
    return residentClose ||= Promise.resolve().then(() => retiring.close())
      .then(() => { resident = null; })
      .finally(() => { residentClose = null; });
  };
  const closeGathered = async () => {
    await gathered?.storage?.close?.();
    gathered = null;
  };
  const recordCleanupError = error => { cleanupError = error?.message || String(error); };
  const ownerAllows = () => {
    const decision = owner?.decide();
    return !decision || decision.action === 'admit'
      || decision.action === 'reduce' && decision.limits.maxConcurrentAttempts > 0;
  };
  const getState = () => {
    let state = resident?.getState() || { phase: filling ? 'acquiring-model' : 'idle', ready: false };
    if (resident && !confirmed && (state.ready || state.phase === 'ready')) state = { ...state, phase: 'loading', ready: false };
    if (cleanupError !== null) state = { ...state, phase: 'failed', error: cleanupError, ready: false };
    return { ...state, mode: 'whole-model', offering: enabled,
      ready: enabled && !closed && ownerAllows() && state.ready,
      modelId: model.id, modelIdentity: state.modelIdentity ?? null,
      supportedOperations: typeof resident?.supportedOperations === 'function' ? resident.supportedOperations() : ['generate'] };
  };
  const logObserverError = error => console.error('[Native whole model] state observer failed', error);
  const notify = () => {
    try { void Promise.resolve(onChange(getState())).catch(logObserverError); }
    catch (error) { logObserverError(error); }
  };
  const advertisedPhase = state => {
    if (state.ready) return 'ready';
    if (['ready', 'executing'].includes(state.phase)) return 'idle';
    return state.phase;
  };
  const stop = () => {
    if (stopping) return stopping;
    enabled = false; confirmed = false;
    const opening = preparing;
    stopping = Promise.resolve().then(async () => {
      // Retire the resident promptly, while any source acquired during preparation still belongs to this host.
      const [retired] = await Promise.allSettled([closeResident(), opening]);
      if (retired.status === 'rejected') throw retired.reason;
      await closeGathered();
      cleanupError = null;
    }).catch(error => { recordCleanupError(error); throw error; })
      .finally(() => { notify(); stopping = null; });
    filling?.abort(new Error('Whole-model contribution stopped'));
    notify();
    return stopping;
  };
  return Object.freeze({
    getState,
    getGenerationSettingsCapability: () => settingsCapability,
    getExecutionState() {
      const state = getState();
      return { ...state,
        // Prepared capacity remains discoverable while its current slot is
        // occupied. The mesh separately advertises the available slot count.
        phase: advertisedPhase(state),
        activity: { phase: state.phase, completed: state.completed || 0, error: state.error || null }
      };
    },
    async contribute(approved) {
      if (approved !== true) throw new Error('Approve contribution before loading a whole model');
      if (closed || stopping) throw new Error('Whole-model contributor is stopping');
      if (preparing) return preparing;
      if (cleanupError !== null) throw new Error('Stop whole-model contribution again to finish cleanup');
      if (resident) return getState();
      enabled = true;
      preparing = Promise.resolve().then(async () => {
        if (!enabled || closed) throw new Error('Whole-model contribution stopped');
        if (fill) {
          const controller = new AbortController(); filling = controller; notify();
          try { await fill({ signal: controller.signal }); }
          finally { if (filling === controller) filling = null; }
          if (!enabled || closed) throw new Error('Whole-model contribution stopped');
        }
        const root = await fs.realpath(modelDirectory);
        await assertNotStageDirectory(root);
        const manifestPath = await fs.realpath(path.join(root, 'manifest.json'));
        if (!manifestPath.startsWith(root + path.sep)) throw Object.assign(new Error('Native whole-model manifest escapes approved directory'), { code: 'NATIVE_MODEL_REFUSED' });
        const manifest = await fs.readFile(manifestPath);
        if (sha256Digest(manifest) !== model.identity) {
          throw Object.assign(new Error('Native whole-model manifest differs from the catalog'), { code: 'NATIVE_MODEL_REFUSED' });
        }
        if (!enabled || closed) throw new Error('Whole-model contribution stopped');
        const manifestText = manifest.toString('utf8'), parsedManifest = JSON.parse(manifestText);
        const warning = memoryWarning(model, parsedManifest, hostMemory());
        if (warning) onWarning(warning);
        // The backend is chosen for this model's manifest: the first whose adapter has the features it requires.
        const gpu = await nativeGpu({ model, mode: 'whole-model', manifestBytes: manifest });
        if (!enabled || closed) throw new Error('Whole-model contribution stopped');
        const loadOptions = structuredClone(model.loadOptions || {});
        const budget = loadOptions.runtimeConfig?.shared?.bufferPool?.budget;
        const maximum = owner?.gpuBufferBytes(budget?.maxTotalBytes ?? Infinity);
        if (Number.isFinite(maximum)) {
          // The pool limit alone excludes some persistent weight/state allocations.
          await configureMemory(maximum);
          loadOptions.runtimeConfig ??= {};
          loadOptions.runtimeConfig.shared ??= {};
          loadOptions.runtimeConfig.shared.bufferPool ??= {};
          loadOptions.runtimeConfig.shared.bufferPool.budget ??= {};
          loadOptions.runtimeConfig.shared.bufferPool.budget.maxTotalBytes = maximum;
          loadOptions.runtimeConfig.inference ??= {};
          loadOptions.runtimeConfig.inference.session ??= {};
          loadOptions.runtimeConfig.inference.session.prefillChunkSubmitMode ??= 'sync';
        } else if (clearIdleMemory) await configureMemory(Number.MAX_SAFE_INTEGER);
        // A catalog model without explicit generation runs whole with its partition route's
        // policy: the same output budget and a KV cache sized to that policy's context. The work
        // profile alone left the runtime's default context no larger than its output budget.
        const generation = model.generation || resolveGeneration(model);
        if (!model.generation) {
          loadOptions.runtimeConfig ??= {};
          loadOptions.runtimeConfig.inference ??= {};
          loadOptions.runtimeConfig.inference.session ??= {};
          loadOptions.runtimeConfig.inference.session.kvcache ??= {};
          loadOptions.runtimeConfig.inference.session.kvcache.maxSeqLen ??= generation.maxSeqLen;
        }
        let source = { manifest: parsedManifest, manifestText, manifestHash: model.identity.slice(7),
          baseUrl: pathToFileURL(root + path.sep).href };
        if (model.wholeRuntime?.gather) {
          // The same authenticated bytes for the manifest and every weight piece; no URL can replace them.
          const runtime = await loadGatherRuntime();
          if (!enabled || closed) throw new Error('Whole-model contribution stopped');
          gathered = await openSource({ model, modelDirectory: root, runtime,
            gather: model.wholeRuntime.gather });
          source = { manifest: gathered.manifest, manifestText, manifestHash: model.identity.slice(7), storageContext: gathered.storage };
          loadOptions.isolatedLoader = true;
        }
        if (!enabled || closed) throw new Error('Whole-model contribution stopped');
        resident = createResident({ service, model, resolveAdapter, generation, providerPolicy, retainGovernedAdapter,
          maxOutcomeCharacters: providerPolicy.maxOutcomeCharacters, loadOptions, source, onChange: notify });
        // A refused weight allocation leaves the runtime reporting ready; that load is a failure here.
        await withGpuMemoryCheck(gpu, () => resident.prepare());
        confirmed = enabled && !closed; notify();
        return getState();
      }).catch(async error => {
        enabled = false; confirmed = false;
        if (!stopping) {
          try { await closeResident(); await closeGathered(); }
          catch (cleanup) {
            recordCleanupError(cleanup);
            throw new AggregateError([error, cleanup], 'Whole-model preparation and cleanup failed');
          } finally { notify(); }
        }
        throw error;
      }).finally(() => { preparing = null; });
      return preparing;
    },
    generate(messages, onUpdate, controls) {
      if (!getState().ready) throw Object.assign(new Error('Whole-model capacity unavailable'), { code: 'CAPACITY_UNAVAILABLE' });
      const identities = controls.adapterIdentities || [];
      if (!Array.isArray(identities) || identities.length > 1) throw new Error('Select at most one prepared adapter');
      const adapters = identities.map(identity => {
        const selected = model.adapters?.find(adapter => adapter.identity === identity);
        if (!selected || !getState().adapterIdentities?.includes(identity)) {
          throw new Error('Requested adapter is not prepared on this contributor');
        }
        return structuredClone(selected);
      });
      const ownerPolicyDigest = owner?.digest ?? null;
      // Anything beyond the advertised capability is refused here rather than silently ignored.
      const settings = normalizeGenerationSettings(controls.settings);
      assertSettingsSupported(settingsCapability, settings);
      if (!settingsCapability.tools && hasToolMessages(messages)) throw new Error('This model declares no tool-call format; tool messages are refused');
      const limit = Math.min(model.generation?.maxTokens ?? Infinity, settings?.maxOutputTokens ?? Infinity,
        controls.maxOutputTokens ?? Infinity);
      return Promise.resolve(resident.generate(messages, onUpdate, { ...controls, adapters,
        ...(settings ? { settings } : {}), ...(Number.isFinite(limit) ? { maxOutputTokens: limit } : {}) }))
        .then(result => ({ ...result, ownerPolicyDigest }));
    },
    /** The mesh operations this model serves besides generation; adapters never apply to them. */
    supportedOperations: () => getState().supportedOperations,
    /** Score a target against the prepared base model for the receipt-bound score; adapters never apply to scoring. */
    scoreTarget({ messages, target, signal }) {
      return this.executeOperation({ operation: 'scoreTargetSequence', payload: { messages, target }, signal });
    },
    /** One non-generation mesh operation on the prepared base model. */
    executeOperation(request) {
      if (!getState().ready) throw Object.assign(new Error('Whole-model capacity unavailable'), { code: 'CAPACITY_UNAVAILABLE' });
      if (typeof resident?.executeOperation !== 'function') throw new Error(`This runtime cannot run ${request?.operation}`);
      return resident.executeOperation(request);
    },
    stop,
    close() { closed = true; return stop(); }
  });
}
