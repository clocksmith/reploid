/**
 * The models this browser already holds, and how to open them. It finds files and reads them; it never downloads or offers
 * one. The first question scans browser storage, so a page that only asks other computers never pays for the scan.
 */
import { LOCAL_DOPPLER_MODELS } from '../config/doppler-local-models.js';
import { findCachedModels, watchModelCache } from './work-model-cache.js';
import { createWorkModelFiles } from './work-model-files.js';

export function createHeldModels({ models = () => LOCAL_DOPPLER_MODELS, eventTarget = globalThis,
  scan = () => findCachedModels({ models: models() }), openFiles = () => createWorkModelFiles({ getTransport: () => null, allowOrigin: false }) } = {}) {
  let held = [], first = null, watch = null, files = null, closed = false, settle = () => {};
  const ready = () => {
    first ||= new Promise(resolve => {
      settle = resolve;
      watch = watchModelCache({ eventTarget, scan, onChange(found) { held = found; resolve(); } });
    });
    return first;
  };
  return Object.freeze({
    /** The whole models stored here now; null once closed. */
    async list() { if (!closed) await ready(); return closed ? null : [...held]; },
    has: model => held.some(item => item.id === model.id && item.identity === model.identity),
    source: (model, controls) => {
      if (closed) throw new Error('This tab closed its model files');
      return (files ||= openFiles()).prepareSource(model, { ...controls, cacheOnly: true, trustChecked: true });
    },
    async close() { closed = true; watch?.close(); settle(); await files?.close(); }
  });
}
