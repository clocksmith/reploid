/** Download consent and lifetime; Doppler owns acquisition, verification and resume. */
import { DOPPLER_MODULE_URL } from '../../../shared/config/doppler-local-models.js';
// Imports and adapter discovery cannot be cancelled by their native APIs. Stop
// awaiting them on cancellation; neither operation starts a model transfer.
import { untilAborted } from '../../../shared/vendor/reploid/cancellation.js';
import { formatByteSize } from './decisions/byte-size.js';
import policy from '../../../shared/config/chat-files.json' with { type: 'json' };
import { createLocalGraphicsCheck } from './local-graphics.js';
import { WEB_SETTINGS } from '../config/web-settings.js';

export const loadModelCache = () => import(new URL('./storage/model-cache.js',
  new URL(globalThis.REPLOID_DOPPLER_MODULE_URL || DOPPLER_MODULE_URL, location.href)).href);

export async function retainedModelSource(model, load = loadModelCache, { verification = policy.retainedModelVerification.method, signal, concurrency, pipeline = false } = {}) {
  if (verification === 'wasm-workers' && model.identity === policy.retainedModelVerification.identity) {
    const { openVerifiedInklingCache } = await import('./verified-inkling-cache.js');
    const verified = await openVerifiedInklingCache(model, { signal, concurrency, pipeline });
    if (verified !== undefined) return verified;
  }
  const source = await (await load()).loadPersistentModelSource(model.id);
  if (!source) return null;
  if (source.manifest?.modelId !== model.id || 'sha256:' + source.manifestHash !== model.identity) {
    await source.storageContext?.close?.(); return null;
  }
  return source;
}

export function acquisitionProgress(value) {
  const received = Number.isFinite(value?.downloadedBytes) && value.downloadedBytes >= 0 ? value.downloadedBytes : null;
  const total = Number.isFinite(value?.totalBytes) && value.totalBytes > 0 ? value.totalBytes : null;
  // Doppler also emits phase percentages. Only measured byte totals justify a download percentage.
  return { receivedBytes: received, totalBytes: total,
    message: value?.stage === 'downloading' ? 'Downloading ' + (received === null ? 'model files' : formatByteSize(received))
      + (total && received !== null ? ' of ' + formatByteSize(total) + ' (' + Math.min(100, Math.floor(received / total * 100)) + '%)' : '') + '.'
      : value?.stage === 'download-complete' ? 'Verifying downloaded model files.' : 'Checking and preparing model files.' };
}

/** Assess local WebGPU/device memory fit without treating advisory storage.estimate() as capacity. */
export function assessLocalMemoryFit({ modelSizeBytes, maxBufferSize = null, maxStorageBufferBindingSize = null,
  deviceMemoryGiB = null, safetyFactor = 1.35 } = {}) {
  const safeFactor = Number.isFinite(safetyFactor) && safetyFactor > 0 ? safetyFactor : 1.35;
  const limits = [
    maxBufferSize,
    maxStorageBufferBindingSize,
    Number.isFinite(deviceMemoryGiB) && deviceMemoryGiB > 0 ? Math.floor(deviceMemoryGiB * 1024 ** 3) : null,
  ].filter(value => Number.isFinite(value) && value > 0);
  const budgetBytes = limits.length ? Math.min(...limits) : null;
  if (!Number.isFinite(modelSizeBytes) || modelSizeBytes <= 0) {
    return Object.freeze({ fits: false, reason: 'invalid-model-size', requiredBytes: null, budgetBytes, advisory: false });
  }
  const requiredBytes = Math.ceil(modelSizeBytes * safeFactor);
  if (budgetBytes === null) {
    return Object.freeze({ fits: true, reason: 'no-memory-limit-reported', requiredBytes, budgetBytes: null, advisory: false });
  }
  const fits = requiredBytes <= budgetBytes;
  return Object.freeze({
    fits,
    reason: fits ? 'within-memory-budget' : 'exceeds-memory-budget',
    requiredBytes,
    budgetBytes,
    advisory: false,
  });
}

export function createModelAcquisition({ onChange = () => {}, onGraphicsChange = onChange, load = loadModelCache,
  capabilities = () => ({ gpu: !!navigator.gpu, storage: !!navigator.storage?.getDirectory, locks: navigator.locks, checkGpu: () => navigator.gpu.requestAdapter() }),
  idleMs = 90000, deadlineMs = 1800000 } = {}) {
  let state = { phase: 'idle', modelId: null, error: null, progress: null }, active = null, closed = false;
  const graphics = createLocalGraphicsCheck(capabilities, () => { if (!closed) onGraphicsChange(); });
  const supportError = () => {
    const support = capabilities();
    return !support.gpu ? 'This browser cannot run models locally. Use a browser with WebGPU or reconnect to network capacity.'
      : !support.storage ? 'Browser model storage is unavailable. Allow site storage or reconnect to network capacity.'
      : !support.locks?.request ? 'This browser cannot safely coordinate model downloads. Use a browser with Web Locks.' : null;
  };
  const snapshot = () => structuredClone(state);
  const publish = update => { state = { ...state, ...update }; if (!closed) onChange(); };
  const transfer = (model, sizeBytes, automatic = null) => {
    if (closed) return Promise.reject(Error('Model acquisition is closed'));
    if (active) return active.modelId === model.id && active.identity === model.identity && active.sizeBytes === sizeBytes && !automatic && !active.automatic
      ? active.promise : Promise.reject(Error('Another model is downloading'));
    const controller = new AbortController(), operation = { controller, modelId: model.id, identity: model.identity, sizeBytes, automatic: !!automatic };
    active = operation;
    let idle;
    const abort = message => { if (!controller.signal.aborted) controller.abort(Error(message)); };
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => abort('Model download stopped making progress. Retry to resume.'), idleMs); };
    const deadline = setTimeout(() => abort('Model download reached its time limit. Retry to resume.'), deadlineMs);
    touch();
    operation.promise = Promise.resolve().then(async () => {
      const support = capabilities();
      const unsupported = supportError(); if (unsupported) throw Error(unsupported);
      if (support.checkGpu && !await untilAborted(support.checkGpu(), controller.signal)) throw Error('No WebGPU adapter is available. Reconnect to network capacity or try another browser.');
      controller.signal.throwIfAborted();
      const validateSize = (size, maximum) => {
        if (!Number.isSafeInteger(size) || size <= 0 || size > maximum) throw Error('Model exceeds this computer’s approved storage limit. Choose a smaller model.');
      };
      if (!automatic) validateSize(sizeBytes, policy.maxStoredBytes);
      const run = async lock => {
        if (!lock) throw Error('Another tab is downloading a model. Wait for it to finish, then retry.');
        controller.signal.throwIfAborted();
        if (automatic) {
          const size = await automatic.getSize(controller.signal);
          validateSize(size, WEB_SETTINGS.automaticDownloads.maximum);
          sizeBytes = size;
        }
        try { await globalThis.navigator?.storage?.persist?.(); } catch {}
        const cache = await untilAborted(load(), controller.signal); controller.signal.throwIfAborted();
        automatic?.reserve(sizeBytes);
        let source;
        try {
          source = await cache.ensureModelCachedSource(model.id, model.source.baseUrl.replace(/\/+$/, ''), value => {
            if (active !== operation || controller.signal.aborted || closed) return;
            touch(); publish({ progress: acquisitionProgress(value) });
          }, {
            signal: controller.signal,
            expectedManifestHash: model.identity,
            allowAdvisoryQuotaBypass: true,
            maxAuthorizedBytes: sizeBytes,
            requestPersistence: true,
          });
          controller.signal.throwIfAborted();
          if (source.manifest?.modelId !== model.id || 'sha256:' + source.manifestHash !== model.identity) throw Error('Downloaded model identity mismatch');
        } finally { await source?.storageContext?.close?.(); }
      };
      await support.locks.request('reploid:model-acquisition', { ifAvailable: true }, run);
      controller.signal.throwIfAborted();
      publish({ phase: 'complete', progress: { message: 'Model stored. Send prepares it on this computer.' } });
      return { id: model.id, identity: model.identity };
    }).catch(cause => {
      const message = controller.signal.aborted ? controller.signal.reason?.message : cause?.message;
      publish({ phase: controller.signal.aborted && controller.signal.reason?.name === 'AbortError' ? 'cancelled' : 'failed',
        error: message || String(cause), progress: null });
      throw cause;
    }).finally(() => { clearTimeout(idle); clearTimeout(deadline); if (active === operation) active = null; });
    publish({ phase: 'downloading', modelId: model.id, automatic: !!automatic, error: null, progress: acquisitionProgress(null) });
    return operation.promise;
  };
  return { getState: snapshot, supportError, graphics,
    start: (model, approved, sizeBytes) => approved === true ? transfer(model, sizeBytes) : Promise.reject(Error('Approve the model download first')),
    startAutomatic: (model, controls) => transfer(model, null, controls),
    cancel(automaticOnly = false) {
      if (automaticOnly && !active?.automatic) return;
      if (!active || active.controller.signal.aborted) return;
      active.controller.abort(new DOMException('Download cancelled.', 'AbortError'));
      publish({ progress: { message: 'Stopping download. Waiting for storage to finish.' } });
    },
    async close() { closed = true; active?.controller.abort(new DOMException('Application closed', 'AbortError')); await active?.promise.catch(() => {}); }
  };
}
