import { createPoolSdk } from '../../../shared/pool/sdk.js';
import { createAdapterEvidence } from './adapter-evidence.js';
import { adapterRequirementFromPublication } from '../../../shared/pool/adapter-publication.js';
import { acquireAdapterForAssignment, createAdapterRegistry, createPublishedAdapterOriginFetcher,
  createPublishedAdapterPeerFetcher, resolveFetchableAdapterPublication } from '../pool/adapter-registry.js';
import { hashJson } from '../../../shared/pool/inference-receipt.js';
import policy from '../../../shared/config/chat-files.json' with { type: 'json' };

/** Admits public catalog packs for one resident, exact base. The catalog pins the signed publication;
 * the live registry owns revocation. Every use, including a warm one, checks it again. */
export async function openGovernedChatAdapters({ model, files, cacheOnly = false, sdk = createPoolSdk(),
  checkEvidence = createAdapterEvidence, fetchImpl = globalThis.fetch, onAvailability, retryMs = 30000 }) {
  const entries = new Map(), registry = createAdapterRegistry();
  const candidates = (model.availableAdapters || []).filter(entry => entry.publication?.visibility === 'public'
    && entry.baseModelIdentity === model.identity && entry.artifact.sizeBytes <= policy.maxAdapterBytes);
  const evidence = checkEvidence({ models: [{ ...model, availableAdapters: candidates }], fetchImpl });
  await evidence.ready;
  const outcomes = evidence.snapshot();
  evidence.close();
  async function current(entry) {
    const pin = entry.publication;
    const live = await resolveFetchableAdapterPublication({ sdk, packHash: pin.packHash });
    if (live.publicationHash !== pin.publicationHash || live.visibility !== 'public'
      || live.pack.baseModel.modelId !== model.id || live.pack.baseModel.manifestHash !== model.identity
      || live.pack.adapter.bytes !== entry.artifact.sizeBytes || live.pack.adapter.sha256 !== entry.artifact.hash
      || await hashJson(live.pack.runtimeManifest) !== await hashJson(entry.manifest)) {
      throw Object.assign(new Error('Registered adapter differs from the pinned catalog or base'), { code: 'ADAPTER_PUBLICATION_INVALID' });
    }
    return live;
  }
  const fetchFromPeer = createPublishedAdapterPeerFetcher({ sdk, acquirePeerAdapter: (file, controls) => files.acquirePeerAdapter(file, controls) });
  const fetchFromOrigin = createPublishedAdapterOriginFetcher({ sdk, fetchImpl });
  let closed = false, timer = null;
  const probeCache = async (row, publication, signal) => {
    if (row.cached || !files.readCachedAdapter) return;
    const bytes = await files.readCachedAdapter(row.entry.artifact, signal);
    if (bytes) {
      await registry.cache({ publication, bytes });
      row.cached = true;
    }
  };
  const state = row => {
    if (!row.available) return null;
    return row.cached ? 'cached' : 'fetchable';
  };
  const retry = () => {
    if (closed || !onAvailability || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      for (const row of entries.values()) if (!row.available && row.retryable) refresh(row).catch(() => {});
    }, retryMs);
  };
  const refresh = row => {
    if (closed) return Promise.reject(new Error('Adapter host closed'));
    if (row.pending) return row.pending;
    const was = state(row);
    row.pending = (async () => {
      try {
        const publication = await current(row.entry);
        await probeCache(row, publication);
        if (cacheOnly && !row.cached) throw new Error('Adapter is unavailable in the verified local cache');
        row.available = true;
        return publication;
      } catch (error) {
        row.available = false;
        row.retryable = error.code !== 'ADAPTER_PUBLICATION_INVALID' && ![401, 403, 404, 410].includes(error.status);
        if (row.retryable) retry();
        throw error;
      } finally {
        row.pending = null;
        if (!closed && state(row) !== was) onAvailability?.();
      }
    })();
    return row.pending;
  };
  for (const entry of candidates) {
    if (outcomes[entry.identity]?.status !== 'passed' || entries.size >= 32) continue;
    const row = { entry, cached: false, available: false, pending: null, retryable: true };
    entries.set(entry.identity, row);
    try { await refresh(row); } catch { /* Only successfully checked rows become offers. */ }
  }
  return {
    states: () => [...entries].filter(([, row]) => row.available).map(([identity, row]) => ({ identity, state: state(row) })),
    async authorize(identity) {
      const row = entries.get(identity);
      if (!row) throw new Error('This adapter has no qualified public pack');
      await refresh(row);
      return row.entry;
    },
    async acquire(entry, { signal }) {
      const row = entries.get(entry.identity);
      if (!row) throw new Error('This adapter has no qualified public pack');
      const publication = await refresh(row);
      const assignment = { adapter: adapterRequirementFromPublication(publication, { state: 'fetchable' }) };
      const artifact = await acquireAdapterForAssignment({ assignment, registry, signal,
        fetchFromPeer: cacheOnly ? null : args => fetchFromPeer({ ...args, signal }),
        fetchFromOrigin: cacheOnly || files.allowsAdapterOrigin === false ? null : args => fetchFromOrigin({ ...args, signal }) });
      signal.throwIfAborted();
      await refresh(row);
      if (artifact.acquisition?.source === 'origin' && files.retainPublicAdapter) {
        await files.retainPublicAdapter(entry.artifact, artifact.bytes, signal);
      }
      row.cached = true;
      return artifact.bytes;
    },
    close() { closed = true; clearTimeout(timer); }
  };
}
