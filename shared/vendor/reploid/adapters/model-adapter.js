function resolveCatalogAdapter(model, selection) {
  const entry = model.availableAdapters?.find(adapter => adapter.identity === selection?.identity
    && adapter.baseModelIdentity === model.identity);
  if (!entry) throw new Error('Adapter is not authorized for this exact base artifact');
  return structuredClone(entry);
}

/** Resolve one per-request selection through the authorized catalog, never caller-supplied URLs. */
export function selectModelAdapters(model, selections = model.adapters || []) {
  if (!Array.isArray(selections) || selections.length > 1) throw new Error('Select at most one adapter');
  return selections.map(selection => resolveCatalogAdapter(model, selection));
}

/** Resolve distinct catalog adapters a contributor prepares with one base model. */
export function selectPreparedAdapters(model, selections = model.adapters || []) {
  if (!Array.isArray(selections) || selections.length > 32) throw new Error('Select at most 32 prepared adapters');
  const seen = new Set();
  return selections.map(selection => {
    const entry = resolveCatalogAdapter(model, selection);
    if (seen.has(entry.identity)) throw new Error('Duplicate prepared adapter identity');
    seen.add(entry.identity);
    return entry;
  });
}

/** Acquire catalog-pinned adapter bytes; Doppler owns compatibility and tensor identity. */
export function createModelAdapterResolver({ models, acquire, fetchImpl = globalThis.fetch }) {
  const catalog = structuredClone(models).flatMap(model => model.availableAdapters || []);
  const cache = new Map();
  return async (selection, { signal }) => {
    signal.throwIfAborted();
    const entry = catalog.find(item => item.identity === selection.identity
      && item.baseModelIdentity === selection.baseModelIdentity);
    if (!entry) throw new Error('Selected adapter is not in the authorized catalog');
    let bytes = cache.get(entry.identity);
    if (!bytes) {
      if (acquire) bytes = new Uint8Array(await acquire(entry.artifact, { signal }, entry)).slice();
      else {
        bytes = await fetchAdapterFile(entry.artifact, { signal, fetchImpl });
      }
      signal.throwIfAborted();
      const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
        .map(value => value.toString(16).padStart(2, '0')).join('');
      if (bytes.byteLength !== entry.artifact.sizeBytes || 'sha256:' + digest !== entry.artifact.hash) {
        throw new Error('Adapter file identity mismatch');
      }
      signal.throwIfAborted(); cache.set(entry.identity, bytes.slice());
    }
    return { manifest: structuredClone(entry.manifest), options: {
      weightsLayout: entry.weightsLayout, readOPFS: undefined, writeOPFS: undefined,
      fetchUrl: async url => {
        signal.throwIfAborted();
        if (url !== entry.manifest.weightsPath) throw new Error('Adapter requested an undeclared file');
        return bytes.slice().buffer;
      }
    } };
  };
}

/** Bounded origin delivery; the resolver or custody owner verifies the resulting digest. */
export async function fetchAdapterFile(artifact, { signal, fetchImpl = globalThis.fetch }) {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0) throw new Error('Invalid adapter file size');
  const response = await fetchImpl(artifact.url, { signal });
  if (!response.ok) throw new Error(`Adapter acquisition HTTP ${response.status}`);
  const chunks = []; let size = 0;
  const reader = response.body.getReader();
  try {
    while (size <= artifact.sizeBytes) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value?.byteLength) throw new Error('Adapter stream made no progress');
      signal.throwIfAborted(); size += value.byteLength;
      if (size > artifact.sizeBytes) throw new Error('Adapter exceeds its declared file size');
      chunks.push(value);
    }
  } finally { await reader.cancel(); reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
