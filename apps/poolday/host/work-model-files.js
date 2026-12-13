import { openGovernedChatAdapters } from './governed-chat-adapters.js';
import { retainModelStorage } from '../infrastructure/model-storage-lock.js';
import { retainedModelSource } from './model-acquisition.js';
import { announceModelCacheChange } from './work-model-cache.js';
import { resolvePartitionArtifactSource } from './work-partition-artifact-source.js';
/** Host grants and pinned catalog composition for the library's signed artifact custody. */
import { createCustodyExchange } from '../../../shared/vendor/reploid/artifacts/custody/exchange.js';
import { createSharedFileInventory } from '../../../shared/vendor/reploid/artifacts/custody/shared-inventory.js';
import { pieceFile, pinnedModelPieces } from '../../../shared/vendor/reploid/contracts/weight-supply.js';
import { createCustodyKeyCertifier } from '../../../shared/vendor/reploid/artifacts/custody-certificate.js';
import { createPeerPackSupplier, createPeerPackArtifactStore } from '../pool/peer-pack-custody.js';
import { createPeerPackDataChannel } from '../pool/peer-pack-data-channel.js';
import { createSigningKeyPair, exportPublicKey, sha256Hex } from '../../../shared/pool/inference-receipt.js';
import { hashDopplerEvidence } from '../../../shared/pool/executable-pack.js';
import { openBrowserSupplyBudget, openBrowserAcquisitionBudget } from '../infrastructure/custody-supply-budget.js';
import { openPeerPackFileCheckpoints } from '../infrastructure/pack-transfer-storage.js';
import { DOPPLER_MODULE_URL, DOPPLER_PARTITIONS_MODULE_URL, DOPPLER_STORAGE_TOOLING_URL, LOCAL_DOPPLER_MODELS, findCatalogModel } from '../../../shared/config/doppler-local-models.js';
import policy from '../../../shared/config/chat-files.json' with { type: 'json' };

/** How much a file offer may download: none, up to an allowance, or the whole model (full-model seeding). */
const FILE_MODES = Object.freeze(['cached-only', 'bounded-acquisition', 'full-model']);

const fileAllowance = file => file.role === 'adapter' ? policy.maxAdapterBytes : policy.maxArtifactBytes;
const peerTransferable = file => file && file.sizeBytes <= fileAllowance(file);
const offeredPeerFile = (exchange, file) => peerTransferable(file) && exchange?.has(file);
const offerableAdapters = model => (model.adapters || []).filter(adapter => peerTransferable(adapter.artifact)
  && !adapter.publication);

export async function acquirePeerAdapterFile(exchange, file, { signal }) {
  const offer = file.role === 'adapter' && exchange?.findAdapter(file);
  if (!offer || !peerTransferable(offer)) throw new Error('No file contributor offers this adapter');
  let sourcePeerId;
  const bytes = await exchange.acquire(offer, { signal, onSupplier: peerId => { sourcePeerId = peerId; } });
  return { bytes, sourcePeerId };
}

export const getFileContributionLimits = () => ({ storedBytes: policy.maxStoredBytes, supplyBytes: policy.maxSupplyBytes, downloadBytes: policy.defaultAcquisitionBytes, maxDownloadBytes: policy.maxAcquisitionBytes, subsetBytes: policy.maxSubsetBytes });

/** Bytes a full-model seed stores and may download, from signed catalog metadata only: the pinned
 * source files, the signed Capsule's weight shards (the manifest's shards) and adapter artifacts.
 * Null when the catalog does not declare the shards; the preflight still checks the allowance. */
export function fullModelSeedingBytes(model) {
  const files = model?.source?.files || [], shards = (model?.capsule?.artifacts || []).filter(item => item.role === 'weight-shard');
  if (!files.length || !shards.length) return null;
  const sizes = [...files, ...shards, ...offerableAdapters(model).map(adapter => adapter.artifact)].map(item => item?.sizeBytes);
  return sizes.every(size => Number.isSafeInteger(size) && size >= 0) ? sizes.reduce((total, size) => total + size, 0) : null;
}
const SEEDING_BYTES = Object.freeze(Object.fromEntries(LOCAL_DOPPLER_MODELS
  .map(model => [model.id, fullModelSeedingBytes(model)]).filter(([, bytes]) => bytes !== null)));

/** The largest pinned piece index weight supply reads (the 35B index is under 1 MiB). */
const WEIGHT_SUPPLY_MAX_INDEX_BYTES = 4 << 20;
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const decoder = new TextDecoder('utf-8', { fatal: true });

/** `getIdentity` returns the persistent participant identity bundle. When present it certifies each
 * per-attach custody key (renewed at half-life), so this browser's deliveries are attributable;
 * without it custody keys stay unattributable. */
/** The catalog model whose Doppler store holds this file. Models without a base URL (their files carry
 * their own URLs) match only by path and hash; an adapter or other artifact matches none. */
export const catalogModelForFile = (file, models = LOCAL_DOPPLER_MODELS) => models.find(model =>
  model.source?.files.some(entry => entry.path === file.path && entry.hash === file.hash)
  || !!model.source?.baseUrl && file.url === new URL(file.path, model.source.baseUrl).href) || null;

/** `onServed` receives each transfer a requester confirmed as completed and verified (exchange.js observeServed). */
export function createWorkModelFiles({ getTransport, getIdentity = () => null, onChange = () => {}, onServed = () => {}, fetchImpl = globalThis.fetch, allowOrigin = true, metadataOrigin = null, authorizeFilePeer = null }) {
  // One inventory for everything this computer shares: the cached-model path below and weight supply (weight-supply-host.js).
  let sharedInventory = null, governedSupply = null;
  const governedFiles = new Map();
  let cachedOffers = [];
  // Pieces weight supply holds: never evicted to make room for another file.
  const weightPinned = new Set();
  // Pieces this computer is loading for itself, announced to peers as demand while the load runs.
  const demanded = new Map();
  let exchange = null, checkpoints = null, attaching = null, closed = false, preparing = false, stopping = false;
  let directory = null, tooling = null, storageFactory = null, lastFile = null, error = '', progress = null;
  const pieceWaiters = [];
  let activePieces = 0;
  const pinned = new Set(), lastUsed = new Map();
  const storageOperations = new Set();
  let acquisitionBudget = null, acquisitionOpening = null, acquisitionRead = null, acquisitionError = null, sharingMode = null;
  let releaseStorage = null;
  let supplyController = null, sharedModel = null, budget = null, budgetOpening = null, budgetError = null;
  const supplyBudget = { getState: () => budget?.getState() || null,
    reserve(bytes) { if (!budget) throw budgetError || new Error('Persistent file contribution budget unavailable'); return budget.reserve(bytes); } };
  const prepareBudget = folder => budgetOpening ||= (async () => {
    try {
      const entries = folder.entries();
      let empty;
      try { empty = (await entries.next()).done; }
      finally { await entries.return?.(); }
      budget = await openBrowserSupplyBudget({ maxBytes: policy.maxSupplyBytes, allowInitialize: empty });
      if (closed) budget.close();
    } catch (cause) { budgetError = cause; }
  })();
  const lifetime = new AbortController(), operations = new Set(), receipts = [], deliveries = [];
  let custodyCertificate = async () => null;
  const own = operation => {
    operations.add(operation); operation.finally(() => operations.delete(operation)).catch(() => {}); return operation;
  };
  const ownStorage = operation => {
    storageOperations.add(operation);
    operation.finally(() => storageOperations.delete(operation)).catch(() => {});
    return own(operation);
  };
  const reserveDownload = async bytes => {
    assert(acquisitionBudget, 'Approved download allowance is unavailable');
    const reserving = acquisitionBudget;
    await reserving.reserve(bytes); notify();
    // An origin transfer that fails part-way returns what never arrived; peer transfers ignore this.
    return async unreceived => { if (unreceived > 0) { await reserving.release(unreceived); notify(); } };
  };
  const acquirePieceSlot = signal => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const release = () => {
      activePieces--;
      pieceWaiters.shift()?.start();
    };
    const waiter = {
      start() { signal.removeEventListener('abort', abort); activePieces++; resolve(release); }
    };
    const abort = () => {
      const index = pieceWaiters.indexOf(waiter);
      if (index >= 0) pieceWaiters.splice(index, 1);
      reject(signal.reason);
    };
    if (activePieces < policy.maxPieceAcquisitions) waiter.start();
    else {
      assert(pieceWaiters.length < policy.maxQueuedPieceAcquisitions, 'Assigned piece acquisition queue is full');
      pieceWaiters.push(waiter); signal.addEventListener('abort', abort, { once: true });
    }
  });
  const cachedShared = () => sharedInventory?.getState().files.some(row => row.sources.includes('cached-model')) === true;
  const getState = () => ({ ...(exchange?.getState() || { sharing: false, suppliedBytes: 0, pending: 0, peers: [], offering: [] }),
    // The cached-model path shares when its files are in the inventory and serving is not paused.
    sharing: cachedShared() && sharedInventory?.getState().paused === false && exchange?.getState().sharing === true,
    inventory: sharedInventory?.getState() || { paused: false, sharing: false, files: [] },
    model: sharedModel && { ...sharedModel }, mode: sharingMode, acquisitionBudget: acquisitionBudget?.getState() || null,
    acquisitionBudgetError: acquisitionError && { code: acquisitionError.code, message: acquisitionError.message },
    supplyBudgetError: budgetError && { code: budgetError.code || 'CUSTODY_BUDGET_STORAGE', message: budgetError.message },
    preparing, stopping, error, progress: structuredClone(progress), receivedBytes: receipts.reduce((sum, item) => sum + item.receivedBytes, 0),
    verifiedFiles: receipts.flatMap(item => item.completed || []).map(({ artifactId, hash, sizeBytes }) => ({ artifactId, hash, sizeBytes })),
    limits: getFileContributionLimits(), seedingBytes: { ...SEEDING_BYTES } });
  const notify = () => onChange(getState());
  const tools = async () => {
    tooling ||= await import(globalThis.REPLOID_DOPPLER_STORAGE_MODULE_URL || DOPPLER_STORAGE_TOOLING_URL);
    return tooling;
  };
  const check = async (file, bytes) => {
    assert(['sha256', 'blake3'].includes(file.hashAlgorithm) && /^[a-f0-9]{64}$/.test(file.hash), 'Exact file identity required');
    assert(bytes instanceof Uint8Array && bytes.byteLength === file.sizeBytes && bytes.byteLength <= fileAllowance(file), 'Model file size mismatch');
    assert(await (await tools()).computeHash(bytes, file.hashAlgorithm) === file.hash, 'Model file integrity mismatch');
  };
  const root = async () => {
    // A cache may disappear while its old handle remains alive. Resolve the
    // current namespace before each operation, including reacquisition writes.
    const namespace = await navigator.storage.getDirectory();
    lifetime.signal.throwIfAborted();
    directory = await namespace.getDirectoryHandle('reploid-chat-artifacts-v1', { create: true });
    await prepareBudget(directory);
    await (acquisitionRead ||= (async () => {
      try {
        acquisitionBudget = await openBrowserAcquisitionBudget({ existingOnly: true, allowInitialize: false });
        if (closed) acquisitionBudget.close();
        notify();
      } catch (cause) { if (cause.code !== 'CUSTODY_BUDGET_MISSING') acquisitionError = cause; }
    })());
    lifetime.signal.throwIfAborted();
    return directory;
  };
  const fileKey = file => file.hashAlgorithm + '-' + file.hash;
  // Doppler acquisition and mesh custody share the same pinned artifact identities.
  // Read the existing model store directly; never copy weights into a second cache.
  const dopplerCached = async file => {
    const model = catalogModelForFile(file);
    if (!model) return null;
    let reader;
    try {
      const storage = await tools(); await storage.listModels();
      reader = await storage.openModelReadSession(model.id);
      const manifest = await reader.readManifest();
      assert(await sha256Hex(new TextEncoder().encode(manifest)) === model.identity, 'Cached Doppler manifest identity mismatch');
      const bytes = new Uint8Array(await reader.readFile(file.path));
      await check(file, bytes); return bytes;
    } catch (cause) { if (cause.name === 'NotFoundError') return null; throw cause; }
    finally { await reader?.close(); }
  };
  const cached = async file => {
    assert(Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0 && file.sizeBytes <= fileAllowance(file), 'Invalid cached file allowance');
    try {
      const handle = await (await root()).getFileHandle(fileKey(file));
      const blob = await handle.getFile();
      assert(blob.size === file.sizeBytes, 'Cached model file size mismatch');
      const bytes = new Uint8Array(await blob.arrayBuffer()); await check(file, bytes); return bytes;
    } catch (cause) { if (cause.name === 'NotFoundError') return dopplerCached(file); throw cause; }
  };
  const persist = (file, bytes, signal) => navigator.locks.request('reploid-chat-artifacts-v1:write', { signal }, async () => {
    signal.throwIfAborted();
    const folder = await root(), key = fileKey(file), entries = []; let used = 0;
    for await (const [name, handle] of folder.entries()) if (handle.kind === 'file') {
      const stored = await handle.getFile(); used += stored.size;
      entries.push({ name, size: stored.size, touched: lastUsed.get(name) || stored.lastModified });
    }
    const estimate = await navigator.storage.estimate();
    // The estimate already includes current staging. Reserve its maximum once,
    // plus the temporary copy made by an atomic artifact replacement.
    const staged = checkpoints ? (await checkpoints.getStats()).storedBytes : 0;
    const remaining = estimate.quota - Math.max(0, estimate.usage - used - staged)
      - policy.maxCheckpointBytes - fileAllowance(file);
    const budget = Math.min(policy.maxStoredBytes, Number.isFinite(remaining) ? Math.max(0, remaining) : policy.maxStoredBytes);
    const previous = entries.find(entry => entry.name === key)?.size || 0;
    const evictable = entries.filter(entry => entry.name !== key && !pinned.has(entry.name) && !weightPinned.has(entry.name))
      .sort((a, b) => a.touched - b.touched || a.name.localeCompare(b.name));
    const evict = async () => {
      const entry = evictable.shift();
      if (!entry) return false;
      signal.throwIfAborted(); await folder.removeEntry(entry.name);
      lastUsed.delete(entry.name); used -= entry.size;
      return true;
    };
    while (used - previous + bytes.byteLength > budget && await evict()) { /* Evict only reusable, unpromised cache files. */ }
    assert(used - previous + bytes.byteLength <= budget, 'Insufficient browser storage for this file and transfer staging. Stop file sharing or free storage.');
    for (let attempts = evictable.length + 1; attempts > 0; attempts--) {
      signal.throwIfAborted();
      const handle = await folder.getFileHandle(key, { create: true });
      let writer;
      try {
        writer = await handle.createWritable(); await writer.write(bytes); signal.throwIfAborted(); await writer.close();
        lastUsed.set(key, Date.now()); announceModelCacheChange(); return;
      } catch (cause) {
        await writer?.abort().catch(() => {});
        // The quota is an estimate and can shrink after reservation.
        if (cause.name !== 'QuotaExceededError' || !await evict()) throw cause;
      }
    }
    throw new Error('Model file storage attempts exhausted');
  });
  // Bytes of catalog-origin transfers that failed part-way, kept for this session so a retry asks the origin only for
  // the rest. Unverified until the whole file is checked; bounded by the transfer staging allowance.
  const partials = new Map();
  const keepPartial = (key, bytes, received) => {
    if (received <= 0 || received >= bytes.byteLength || bytes.byteLength > policy.maxCheckpointBytes) return;
    partials.set(key, { bytes, received });
    let kept = [...partials.values()].reduce((total, row) => total + row.bytes.byteLength, 0);
    for (const [name, row] of partials) {
      if (kept <= policy.maxCheckpointBytes) break;
      partials.delete(name); kept -= row.bytes.byteLength;
    }
  };
  const missingBytes = file => {
    const partial = partials.get(fileKey(file));
    return file.sizeBytes - (partial?.bytes.byteLength === file.sizeBytes ? partial.received : 0);
  };
  // A catalog-origin transfer fails only when no byte arrives for originIdleTimeoutMs (a stall); a slow transfer that
  // keeps making progress completes however long it takes. `reserve` charges the download allowance up front and
  // returns a release for what never arrived.
  const origin = async (file, signal, onProgress, reserve, range) => {
    signal.throwIfAborted();
    const localMetadata = !range && metadataOrigin && file.url && ['model-manifest', 'model-piece-index'].includes(file.role)
      && new URL(file.url, metadataOrigin).origin === metadataOrigin && !!catalogModelForFile(file);
    if (!allowOrigin && !localMetadata) throw new Error('Model file is not available from enrolled peers; origin fallback is disabled');
    const key = fileKey(file), partial = partials.get(key);
    partials.delete(key);
    const resumed = partial?.bytes.byteLength === file.sizeBytes ? partial : null;
    const bytes = resumed?.bytes ?? new Uint8Array(file.sizeBytes), start = resumed?.received ?? 0;
    let offset = start, release = null, timer = null;
    const idle = new AbortController();
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(Object.assign(new Error(
        `Model file download stalled: no data for ${Math.round(policy.originIdleTimeoutMs / 1000)} s`), { code: 'ORIGIN_STALLED' })), policy.originIdleTimeoutMs);
    };
    try {
      if (reserve) release = await reserve(file.sizeBytes - start);
      signal.throwIfAborted();
      const transfer = AbortSignal.any([signal, idle.signal]);
      touch();
      const base = range?.offset ?? 0, first = base + start, last = base + file.sizeBytes - 1;
      const ranged = !!range || start > 0;
      const response = await fetchImpl(file.url, { signal: transfer, ...(!allowOrigin ? { redirect: 'error', credentials: 'omit' } : {}), ...(ranged ? { headers: { Range: `bytes=${first}-${last}` } } : {}) });
      try {
        assert(response.ok, `Model file acquisition HTTP ${response.status}`);
        if (ranged) assert(response.status === 206 && response.headers.get('content-range') ===
          `bytes ${first}-${last}/${range?.total ?? file.sizeBytes}`, 'Origin did not honor the exact piece range');
      } catch (cause) { await response.body?.cancel(); throw cause; }
      const reader = response.body.getReader();
      try {
        while (offset <= bytes.byteLength) {
          touch();
          const { done, value } = await reader.read(); if (done) break;
          assert(value?.byteLength > 0, 'Model file stream made no progress');
          transfer.throwIfAborted(); assert(offset + value.byteLength <= bytes.byteLength, 'Model file exceeds declared size');
          bytes.set(value, offset); offset += value.byteLength;
          onProgress?.({ stage: 'acquiring', path: file.path, receivedBytes: offset, totalBytes: file.sizeBytes,
            message: `Downloading ${file.path}: ${Math.floor(offset / file.sizeBytes * 100)}%` });
        }
        assert(offset === bytes.byteLength, 'Model file is truncated');
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      return bytes;
    } catch (cause) {
      keepPartial(key, bytes, offset);
      if (typeof release === 'function') await release(file.sizeBytes - offset).catch(() => {});
      throw cause;
    } finally { clearTimeout(timer); }
  };
  const read = (file, controls) => own(readOwned(file, controls));
  // This computer's demand (reploid.weight-demand/1 as peers read it, exchange.js announceDemand): the pieces its own
  // loads are fetching, counted per concurrent load and withdrawn when the last one finishes.
  const announceDemand = (files, delta) => {
    if (!files.length) return;
    for (const file of files) {
      const id = fileKey(file), row = demanded.get(id) ?? { file, count: 0 };
      row.count += delta;
      if (row.count > 0) demanded.set(id, row); else demanded.delete(id);
    }
    try { exchange?.announceDemand([...demanded.values()].slice(0, policy.maxInventoryFiles).map(row => row.file)); }
    catch (cause) { error = cause.message; }
  };
  // The pinned pieces of a weights file, from its model's piece index when this computer already holds it.
  const piecesOf = async file => {
    try {
      const model = catalogModelForFile(file), descriptor = model?.source?.files.find(item => item.role === 'model-piece-index');
      const indexBytes = descriptor ? await cached(descriptor) : null;
      if (!indexBytes) return [];
      const row = JSON.parse(decoder.decode(indexBytes)).files?.find(item => item.path === file.path);
      return (row?.pieces ?? []).map(piece => pieceFile({ pieceId: piece.identity, sizeBytes: piece.size }));
    } catch { return []; }
  };
  // The pinned models' pieces (weight supply's catalog), from their pinned piece indexes: small metadata pinned by hash
  // and served by this site, read once per session and only when weight supply is asked for.
  let pinnedModels = null;
  const pinnedPieceModels = ({ signal } = {}) => pinnedModels ??= (async () => {
    const rows = [];
    for (const model of LOCAL_DOPPLER_MODELS) {
      const descriptor = model.source?.files.find(file => file.role === 'model-piece-index');
      // A model whose piece index is too large to read on a page (the 177B index) is not offered for weight supply.
      if (!descriptor || descriptor.sizeBytes > WEIGHT_SUPPLY_MAX_INDEX_BYTES) continue;
      try {
        const index = JSON.parse(decoder.decode(await read(descriptor, { signal, originOnly: true })));
        rows.push(Object.freeze({ ...pinnedModelPieces({ modelId: model.id, modelIdentity: model.identity, pieceIndexDigest: 'sha256:' + descriptor.hash, index }),
          fileSizes: Object.fromEntries(index.files.map(row => [row.path, row.size])), baseUrl: model.source.baseUrl }));
      } catch (cause) { error = cause.message; }
    }
    return rows;
  })().catch(cause => { pinnedModels = null; throw cause; });
  // Weight supply's verified piece bytes, in the same model-file cache (one copy per piece, keyed by its hash).
  const pieceName = pieceId => 'sha256-' + pieceId.slice(7);
  const pieceStore = Object.freeze({
    async get(pieceId) {
      try {
        const bytes = new Uint8Array(await (await (await (await root()).getFileHandle(pieceName(pieceId))).getFile()).arrayBuffer());
        // Weight supply reads a piece only to restore it into its held set: keep it from eviction meanwhile.
        weightPinned.add(pieceName(pieceId)); return bytes;
      } catch (cause) { if (cause.name === 'NotFoundError') return null; throw cause; }
    },
    async put(pieceId, bytes) {
      weightPinned.add(pieceName(pieceId));
      await persist(pieceFile({ pieceId, sizeBytes: bytes.byteLength }), bytes, lifetime.signal);
    },
    async delete(pieceId) {
      weightPinned.delete(pieceName(pieceId));
      await navigator.locks.request('reploid-chat-artifacts-v1:write', async () => {
        try { await (await root()).removeEntry(pieceName(pieceId)); } catch (cause) { if (cause.name !== 'NotFoundError') throw cause; }
      });
      announceModelCacheChange();
    },
    async list() {
      const ids = [];
      for await (const [name, handle] of (await root()).entries()) if (handle.kind === 'file' && /^sha256-[a-f0-9]{64}$/.test(name)) ids.push('sha256:' + name.slice(7));
      return ids;
    }
  });
  // A piece weight supply holds under an approval: from a peer offering it, else its exact range from the pinned origin.
  const fetchWeightPiece = async (row, { signal }) => {
    const file = pieceFile(row);
    if (exchange?.has(file)) return exchange.acquire(file, { signal });
    const model = (await pinnedPieceModels()).find(item => item.modelIdentity === row.modelIdentity);
    const total = model?.fileSizes[row.path];
    assert(model?.baseUrl && Number.isSafeInteger(total), 'No verified source offers this piece');
    return origin({ ...file, url: new URL(row.path, model.baseUrl).href }, AbortSignal.any([signal, lifetime.signal]), undefined, null,
      { offset: row.offset, total });
  };
  const readOwned = async (file, { signal, originOnly = false, onProgress, cacheOnly = false, reserveDownload: reserve } = {}) => {
    signal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]); signal.throwIfAborted();
    assert(Number.isSafeInteger(file.sizeBytes) && file.sizeBytes > 0 && file.sizeBytes <= fileAllowance(file), 'Invalid model file allowance');
    const key = fileKey(file);
    if (!reserve && lastFile?.key === key) { lastUsed.set(key, Date.now()); return lastFile.bytes; }
    // Each loader owns its cancellation; it never borrows an unrelated transfer's signal.
    const existing = await cached(file);
    assert(existing || !cacheOnly, 'Verified cached model file unavailable');
    const peer = !originOnly && offeredPeerFile(exchange, file);
    onProgress?.({ stage: 'acquiring', path: file.path, message: `${existing ? 'Reusing' : peer ? 'Receiving from peers:' : 'Downloading'} ${file.path}` });
    // A weights file fetched for this computer's own load: its pieces are announced to peers as demand meanwhile.
    const loading = !existing && file.role === 'model-weights' ? await piecesOf(file) : [];
    announceDemand(loading, 1);
    let bytes;
    try { bytes = existing || (peer ? await exchange.acquire(file, { signal, reserveDownload: reserve }) : await origin(file, signal, onProgress, reserve)); }
    finally { announceDemand(loading, -1); }
    if (!existing && !peer) { await check(file, bytes); signal.throwIfAborted(); await persist(file, bytes, signal); }
    signal.throwIfAborted();
    lastUsed.set(key, Date.now()); lastFile = { key, bytes }; return bytes;
  };
  const adapterFile = adapter => ({ ...adapter.artifact, hash: adapter.artifact.hash.replace(/^sha256:/, ''), hashAlgorithm: 'sha256' });
  const modelFiles = async (model, signal, onProgress, controls = {}) => {
    const pinned = findCatalogModel(model, LOCAL_DOPPLER_MODELS);
    assert(pinned?.source, 'Verified model source is not in the catalog');
    const files = pinned.source.files.map(file => ({ ...file,
      url: file.url ? new URL(file.url, location.href).href : new URL(file.path, pinned.source.baseUrl).href }));
    const manifestFile = files.find(file => file.path === 'manifest.json');
    assert('sha256:' + manifestFile.hash === model.identity, 'Catalog manifest identity mismatch');
    const manifestText = decoder.decode(await read(manifestFile, { signal, onProgress, ...controls })), manifest = JSON.parse(manifestText);
    assert(manifest.modelId === model.id && !manifest.weightsRef, 'Model source requires an exact self-contained manifest');
    for (const shard of manifest.shards) {
      assert(/^[\w.-]+$/.test(shard.filename), 'Invalid model shard path');
      files.push({ path: shard.filename, role: 'model-weights', sizeBytes: shard.size,
        hash: shard.hash, hashAlgorithm: manifest.hashAlgorithm, url: new URL(shard.filename, pinned.source.baseUrl).href });
    }
    assert(files.some(file => file.path === manifest.tokenizer.file), 'Tokenizer is not pinned by the catalog');
    return { manifest, manifestText, files };
  };
  const attach = () => {
    if (exchange) return Promise.resolve();
    if (attaching) return attaching;
    assert(!closed, 'File exchange is closed');
    attaching = (async () => {
      const transport = getTransport(); assert(transport?.onDataChannel, 'WebRTC custody transport unavailable');
      const pair = await createSigningKeyPair();
      checkpoints = await openPeerPackFileCheckpoints({ maxBytes: policy.maxCheckpointBytes });
      const identity = { peerId: transport.getPeerId(), publicKey: await exportPublicKey(pair.publicKey), privateKey: pair.privateKey };
      const participant = getIdentity(), certifier = participant ? createCustodyKeyCertifier({ identity: participant }) : null;
      custodyCertificate = async () => certifier ? certifier.certify({ custodyPeerId: identity.peerId, custodyPublicKey: identity.publicKey }) : null;
      lifetime.signal.throwIfAborted();
      exchange = createCustodyExchange({ transport, identity, policy, ports: { supplyBudget,
        ...(authorizeFilePeer ? { authorizeRequester: authorizeFilePeer, authorizePeer: authorizeFilePeer } : {}),
        createSupplier: createPeerPackSupplier, createStore: createPeerPackArtifactStore, createChannel: createPeerPackDataChannel,
        readArtifact: (file, controls) => ownStorage((async () => {
          assert(sharedInventory?.isServing(file), 'File supply is stopped');
          const publicEntry = governedFiles.get(fileKey(file));
          if (publicEntry) await governedSupply.authorize(publicEntry.identity);
          const cachedPath = sharedInventory.holds(file, 'cached-model');
          if (cachedPath && supplyController?.signal.aborted) throw new Error('File supply is stopped');
          try { return await read(file, { ...controls, cacheOnly: true,
            signal: AbortSignal.any([controls.signal, cachedPath ? supplyController?.signal : null].filter(Boolean)) }); }
          catch (cause) {
            // A cached-model file that cannot be read stops that path only; weight supply's pieces stay shared.
            if (cachedPath) sharedInventory.set('cached-model', []);
            error = cause.message; notify(); throw cause;
          }
        })()), verifyArtifact: check,
        commitArtifact: (file, bytes, { signal }) => persist(file, bytes, signal),
        hash: hashDopplerEvidence, hashBytes: sha256Hex, checkpoints, onChange: notify,
        observe: receipt => { receipts.push(receipt); if (receipts.length > policy.maxReceipts) receipts.shift(); },
        certificate: () => custodyCertificate(),
        observeDelivery: record => { deliveries.push(record); if (deliveries.length > policy.maxReceipts) deliveries.shift(); },
        observeServed: event => { try { onServed(event); } catch (cause) { error = cause.message; } }
      } });
      sharedInventory = createSharedFileInventory({ exchange, maxFiles: policy.maxInventoryFiles, onChange: notify });
      exchange.announce();
    })().finally(() => { attaching = null; });
    return attaching;
  };
  return Object.freeze({ getState, attach, announce: () => exchange?.announce(),
    /** What weight-supply-host.js composes: the exchange, the shared inventory, the piece store and sources. */
    weightSupplyPorts: () => (exchange && sharedInventory ? { exchange, inventory: sharedInventory, store: pieceStore,
      loadModels: pinnedPieceModels, fetchPiece: fetchWeightPiece, hashBytes: sha256Hex } : null),
    custodyCertificate: () => custodyCertificate(), getDeliveryEvidence: () => structuredClone(deliveries),
    async preparePartitionSource(model, { signal, onProgress }) {
      signal = AbortSignal.any([signal, lifetime.signal].filter(Boolean));
      const release = await retainModelStorage({ signal });
      let opened;
      try {
        const custody = { queueMs: 0, peerTransferMs: 0, cacheReadMs: 0, peerBytes: 0, cacheBytes: 0, transfers: 0, failures: 0 };
        const retained = async file => {
          const started = performance.now();
          try { const bytes = await cached(file); custody.cacheBytes += bytes?.byteLength || 0; return bytes; }
          finally { custody.cacheReadMs += performance.now() - started; }
        };
        const { manifest, manifestText, files } = await modelFiles(model, signal, onProgress);
        const descriptor = files.find(file => file.role === 'model-piece-index');
        assert(descriptor, 'Model requires a pinned piece index for selective partition acquisition');
        const indexBytes = await read(descriptor, { signal, onProgress });
        const { createVerifiedPieceStorage } = await import(DOPPLER_PARTITIONS_MODULE_URL);
        let sourceClosed = false;
        const acquire = async (piece, controls) => {
          assert(!sourceClosed, 'Partition artifact source is closed');
          const combined = AbortSignal.any([signal, controls.signal].filter(Boolean));
          combined.throwIfAborted();
          const file = files.find(file => file.path === piece.path);
          assert(file, 'Piece source is not in the verified model');
          const saved = { path: `piece-${piece.identity.slice(7)}.bin`, role: file.role,
            sizeBytes: piece.size, hashAlgorithm: 'sha256', hash: piece.identity.slice(7) };
          const existing = await retained(saved);
          combined.throwIfAborted();
          if (existing) return existing;
          assert(exchange?.has(saved) || exchange?.has(file), 'No peer offers the required verified model piece');
          const queuedAt = performance.now();
          const release = await acquirePieceSlot(combined);
          custody.queueMs += performance.now() - queuedAt;
          try {
            const present = await retained(saved);
            combined.throwIfAborted();
            if (present) return present;
            onProgress?.({ stage: 'acquiring', path: piece.path,
              message: 'Receiving required model pieces' });
            const started = performance.now();
            try {
              announceDemand([saved], 1);
              const bytes = exchange.has(saved) ? await exchange.acquire(saved, { signal: combined })
                : await exchange.acquire(file, { signal: combined,
                  range: { offset: piece.offset, size: piece.size, identity: piece.identity } });
              custody.transfers++; custody.peerBytes += bytes.byteLength; return bytes;
            } catch (cause) { custody.failures++; throw cause; }
            finally { custody.peerTransferMs += performance.now() - started; announceDemand([saved], -1); }
          } finally { release(); }
        };
        opened = await createVerifiedPieceStorage({ manifestBytes: new TextEncoder().encode(manifestText).buffer,
          indexBytes: indexBytes.slice().buffer, indexIdentity: 'sha256:' + descriptor.hash, signal, acquire });
        const pieceIndex = JSON.parse(decoder.decode(indexBytes));
        const admittedFile = artifact => {
          assert(!sourceClosed, 'Partition artifact source is closed');
          return resolvePartitionArtifactSource(model, manifest, files, artifact);
        };
        const artifactStore = Object.freeze({
          async readArtifact(artifact, controls = {}) {
            const file = admittedFile(artifact);
            assert(file.role !== 'model-weights', 'Resident weights require complete pinned piece ranges');
            return read(file, { signal: AbortSignal.any([signal, controls.signal].filter(Boolean)), onProgress });
          },
          async readArtifactRange(artifact, offset, size, controls = {}) {
            const file = admittedFile(artifact);
            const piece = pieceIndex.files.find(row => row.path === file.path)?.pieces
              .find(piece => piece.offset === offset && piece.size === size);
            assert(piece, 'Capsule range is not a complete pinned piece');
            return acquire({ ...piece, path: file.path }, controls);
          }
        });
        return { manifest, storage: { ...opened.storage, async close() { sourceClosed = true; await opened.storage.close(); await release(); } }, artifactStore, getReceipt: () => ({ ...opened.getReceipt(), custody: { ...custody } }) };
      } catch (error) { await opened?.storage.close(); await release(); throw error; }
    },
    async prepareSource(model, { signal, onProgress, cacheOnly = false } = {}) {
      if (cacheOnly) {
        const source = await retainedModelSource(model, undefined, { signal, pipeline: true });
        if (signal?.aborted || closed) { await source?.storageContext?.close?.(); throw signal?.reason || Error('File exchange is closed'); }
        if (source) return source;
      }
      const acquisition = new AbortController();
      signal = AbortSignal.any([lifetime.signal, acquisition.signal, ...(signal ? [signal] : [])]);
      const reads = new Map();
      const { manifest, manifestText, files } = await modelFiles(model, signal, onProgress, { cacheOnly });
      storageFactory ||= (await import(new URL('./storage/artifact-storage-context.js', new URL(globalThis.REPLOID_DOPPLER_MODULE_URL || DOPPLER_MODULE_URL, location.href)).href)).createArtifactStorageContext;
      const get = path => {
        const file = files.find(file => file.path === path); assert(file, 'Model requested an undeclared file'); return file;
      };
      const readFile = path => {
        const file = get(path), key = fileKey(file);
        if (!reads.has(key)) {
          const operation = read(file, { signal, onProgress, cacheOnly }).catch(cause => { acquisition.abort(cause); throw cause; }); reads.set(key, operation);
          operation.finally(() => reads.delete(key)).catch(() => {});
        }
        return reads.get(key);
      };
      const storageContext = storageFactory({ manifest, expectedFormat: 'rdrr', verifyHashes: true,
        async readRange(path, offset, length) {
          const bytes = await readFile(path);
          assert(Number.isSafeInteger(offset) && Number.isSafeInteger(length) && offset >= 0 && length >= 0 && offset + length <= bytes.byteLength, 'Model range outside verified file');
          return bytes.slice(offset, offset + length).buffer;
        },
        async readText(path) { return decoder.decode(await readFile(path)); },
        async readBinary(path) { return (await readFile(path)).slice().buffer; }
      });
      return { manifest, manifestText, manifestHash: model.identity, storageContext };
    },
    allowsAdapterOrigin: allowOrigin,
    async readCachedAdapter(artifact, signal) {
      signal?.throwIfAborted();
      const bytes = await cached(adapterFile({ artifact }));
      signal?.throwIfAborted();
      return bytes;
    },
    async retainPublicAdapter(artifact, bytes, signal) {
      const file = adapterFile({ artifact });
      await check(file, bytes);
      await persist(file, bytes, signal);
      const key = fileKey(file);
      if (governedFiles.has(key) && cachedShared() && !stopping && !supplyController.signal.aborted
        && !cachedOffers.some(item => fileKey(item) === key) && cachedOffers.length < policy.maxInventoryFiles
        && cachedOffers.reduce((total, item) => total + item.sizeBytes, file.sizeBytes) <= policy.maxStoredBytes) {
        pinned.add(key); cachedOffers = [...cachedOffers, file]; sharedInventory.set('cached-model', cachedOffers);
      }
    },
    async acquirePeerAdapter(file, { signal } = {}) {
      return acquirePeerAdapterFile(exchange, file, { signal: AbortSignal.any([lifetime.signal, signal].filter(Boolean)) });
    },
    acquireAdapter: (artifact, controls) => read({ ...artifact, hash: artifact.hash.replace(/^sha256:/, ''), hashAlgorithm: 'sha256' }, controls),
    /**
     * Part of an approved model download: stores the model's piece index (small metadata pinned by hash, served by this
     * site, never taken from a peer), so cached-only file sharing can later offer the downloaded model without fetching.
     */
    async retainPieceIndex(model, { signal } = {}) {
      const pinned = findCatalogModel(model, LOCAL_DOPPLER_MODELS);
      const descriptor = pinned?.source?.files.find(file => file.role === 'model-piece-index');
      if (!descriptor) return false;
      await read(descriptor, { signal, originOnly: true });
      return true;
    },
    share(model, approved, { mode = 'cached-only', downloadBytes = policy.defaultAcquisitionBytes } = {}) {
      return ownStorage((async () => {
        assert(approved === true, 'Approve distributing model files separately from compute');
        assert(FILE_MODES.includes(mode), 'Unknown file contribution mode');
        assert(!releaseStorage && !preparing && !stopping && !cachedShared(), 'Stop file contribution before changing its mode');
        assert(Number.isSafeInteger(downloadBytes) && downloadBytes > 0 && downloadBytes <= policy.maxAcquisitionBytes, 'Invalid approved download allowance');
        preparing = true; error = ''; sharingMode = mode;
        sharedModel = { id: model.id, name: model.name }; supplyController = new AbortController();
        const signal = AbortSignal.any([lifetime.signal, supplyController.signal]); notify();
        const onProgress = value => { progress = value; notify(); };
        const controls = mode === 'cached-only' ? { cacheOnly: true } : { reserveDownload };
        try {
          releaseStorage = await retainModelStorage({ signal });
          await attach(); await root(); signal.throwIfAborted();
          if (budgetError) throw budgetError;
          if (mode !== 'cached-only') {
            if (acquisitionError) throw acquisitionError;
            if (acquisitionBudget) assert(acquisitionBudget.getState().maxBytes === downloadBytes, 'Download allowance cannot be renewed by changing modes');
            else {
              acquisitionOpening = openBrowserAcquisitionBudget({ maxBytes: downloadBytes, allowInitialize: true });
              acquisitionBudget = await acquisitionOpening;
            }
          }
          signal.throwIfAborted();
          const { manifestText, files } = await modelFiles(model, signal, onProgress, controls);
          pinned.add(fileKey(files.find(file => file.path === 'manifest.json')));
          const inventory = [];
          let selectedBytes = 0;
          const add = file => {
            assert(inventory.length < policy.maxInventoryFiles, 'File contribution inventory limit exceeded');
            selectedBytes += file.sizeBytes;
            assert(selectedBytes <= policy.maxStoredBytes, 'File contribution exceeds retained storage allowance');
            inventory.push(file); pinned.add(fileKey(file));
          };
          files.push(...offerableAdapters(model).map(adapterFile));
          if (model.availableAdapters?.some(entry => entry.publication)) {
            governedSupply = await openGovernedChatAdapters({ model, files: {}, fetchImpl });
            for (const { identity } of governedSupply.states()) {
              const entry = model.availableAdapters.find(item => item.identity === identity), file = adapterFile(entry);
              governedFiles.set(fileKey(file), entry);
              // A file-sharing grant covers retained governed adapters. It never initiates their acquisition.
              if (await cached(file)) files.push(file);
            }
          }
          if (mode === 'full-model') {
            assert(files.length <= policy.maxInventoryFiles && files.reduce((n, f) => n + f.sizeBytes, 0) <= policy.maxStoredBytes,
              'Full-model seeding exceeds storage allowance');
            let needed = 0;
            for (const file of files) { signal.throwIfAborted(); if (!await cached(file)) needed += missingBytes(file); }
            const remaining = await acquisitionBudget.reserve(0);
            assert(needed <= remaining.maxBytes - remaining.reservedBytes, 'Full-model seeding requires a sufficient cumulative download allowance');
            for (const file of files) {
              signal.throwIfAborted();
              await read(file, { signal, onProgress, ...controls }); add(file);
            }
          } else {
            const descriptor = files.find(file => file.role === 'model-piece-index');
            assert(descriptor, 'File contribution requires an authenticated piece index');
            // Cached-only never fetches (GIVE-02): the index must already be here, stored with an approved download
            // (retainPieceIndex) or by an earlier bounded or full-model offer.
            if (mode === 'cached-only' && !await cached(descriptor)) {
              throw new Error('This model was downloaded before file sharing could use it. Download it again, or share with a download allowance.');
            }
            const indexBytes = await read(descriptor, { signal, onProgress, ...controls });
            const { createVerifiedPieceStorage } = await import(DOPPLER_PARTITIONS_MODULE_URL);
            const verified = await createVerifiedPieceStorage({ manifestBytes: new TextEncoder().encode(manifestText).buffer,
              indexBytes: indexBytes.slice().buffer, indexIdentity: 'sha256:' + descriptor.hash, signal,
              acquire: async () => { throw new Error('Index validation cannot acquire pieces'); } });
            await verified.storage.close();
            // Rebuild from authenticated metadata and verified OPFS bytes after every start/reload.
            for (const file of files.filter(file => file.role !== 'model-weights')) {
              signal.throwIfAborted();
              if (await cached(file)) add(file);
            }
            const index = JSON.parse(decoder.decode(indexBytes));
            for (const row of index.files) {
              const source = files.find(file => file.path === row.path);
              assert(source, 'Indexed file is absent from the pinned model');
              let whole, checkedWhole = false;
              for (const piece of row.pieces) {
                signal.throwIfAborted();
                if (inventory.length >= policy.maxInventoryFiles) break;
                if (selectedBytes + piece.size > policy.maxSubsetBytes) continue;
                const saved = { path: `piece-${piece.identity.slice(7)}.bin`, role: source.role,
                  sizeBytes: piece.size, hashAlgorithm: 'sha256', hash: piece.identity.slice(7) };
                if (inventory.some(file => fileKey(file) === fileKey(saved))) continue;
                let bytes = await cached(saved);
                // A deliberate full-model seed may have retained a whole shard.
                // Recover verified pieces locally without granting acquisition.
                if (!bytes) {
                  if (!checkedWhole) { whole = await cached(source); checkedWhole = true; }
                  if (whole) {
                    bytes = whole.slice(piece.offset, piece.offset + piece.size);
                    await check(saved, bytes); await persist(saved, bytes, signal);
                  }
                }
                if (!bytes && mode !== 'cached-only') {
                  const state = await acquisitionBudget.reserve(0);
                  // A piece an earlier attempt half-received needs only its missing bytes from the allowance.
                  if (missingBytes(saved) > state.maxBytes - state.reservedBytes) continue;
                  pinned.add(fileKey(saved));
                  // The piece being fetched is announced to peers as demand meanwhile, as partition fetches announce theirs.
                  announceDemand([saved], 1);
                  try {
                    if (exchange.has(saved)) bytes = await exchange.acquire(saved, { signal, reserveDownload });
                    else if (exchange.has(source)) bytes = await exchange.acquire(source, { signal, reserveDownload,
                      range: { offset: piece.offset, size: piece.size, identity: piece.identity } });
                    else bytes = await origin({ ...saved, url: source.url }, signal, onProgress, reserveDownload,
                      { offset: piece.offset, total: source.sizeBytes });
                  } finally { announceDemand([saved], -1); }
                  await check(saved, bytes); signal.throwIfAborted(); await persist(saved, bytes, signal);
                }
                if (bytes) add(saved);
              }
            }
            assert(inventory.some(file => file.path.startsWith('piece-')), 'No verified model pieces are available within the approved allowance');
          }
          signal.throwIfAborted(); cachedOffers = inventory; sharedInventory.set('cached-model', inventory);
        } catch (cause) { pinned.clear(); governedFiles.clear(); governedSupply = null; cachedOffers = []; await sharedInventory?.set('cached-model', []); await releaseStorage?.(); releaseStorage = null; error = cause.message; throw cause; }
        finally { preparing = false; progress = null; notify(); }
      })());
    },
    async stop() {
      stopping = true; sharedModel = null; cachedOffers = []; governedFiles.clear(); governedSupply = null; supplyController?.abort(new Error('File contribution stopped'));
      const supplySettlement = sharedInventory?.set('cached-model', []) ?? Promise.resolve(); notify();
      try {
        const settled = await Promise.allSettled([...storageOperations, supplySettlement]);
        if (settled.at(-1).status === 'rejected') throw settled.at(-1).reason;
        pinned.clear(); await releaseStorage?.(); releaseStorage = null;
      }
      catch (cause) { error = cause.message; throw cause; }
      finally { stopping = false; notify(); }
    },
    getReceipts: () => structuredClone(receipts),
    async close() {
      closed = true; lifetime.abort(new Error('File exchange closed')); const retiring = exchange?.close();
      await attaching?.catch(() => {}); await exchange?.close(); await retiring;
      await Promise.allSettled([...operations]); await releaseStorage?.(); releaseStorage = null;
      await budgetOpening; await acquisitionOpening?.catch(() => {}); acquisitionBudget?.close(); budget?.close(); checkpoints?.close(); exchange = null; lastFile = null;
    }
  });
}
