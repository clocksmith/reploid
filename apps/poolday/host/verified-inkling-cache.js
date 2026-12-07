/** Optional verifier for the pinned Inkling RDRR. A successful verification owns the exact File snapshots used for inference. */
import { digestChunkBytes } from './blake3-file-digest.js';
import { DOPPLER_MODULE_URL, DOPPLER_STORAGE_TOOLING_URL } from '../../../shared/config/doppler-local-models.js';

import policy from '../../../shared/config/chat-files.json' with { type: 'json' };
const unsupported = message => Object.assign(new Error(message), { code: 'RETAINED_VERIFIER_UNAVAILABLE' });
const requireValue = (ok, message) => { if (!ok) throw Error(message); };
const sha256 = async file => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
  byte => byte.toString(16).padStart(2, '0')).join('');
const sizeCheck = (file, expected) => requireValue(file.size === expected.sizeBytes, 'Cached file length differs: ' + expected.path);

export function defaultVerificationConcurrency(shardCount, hardwareConcurrency = globalThis.navigator?.hardwareConcurrency) {
  const cores = Number.isSafeInteger(hardwareConcurrency) && hardwareConcurrency > 0 ? hardwareConcurrency : 2;
  return Math.max(1, Math.min(shardCount, Math.min(12, cores)));
}

function receive(worker, send, signal, timeoutMs) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); worker.onmessage = worker.onerror = null; signal?.removeEventListener('abort', abort); };
    const fail = cause => { cleanup(); reject(cause); };
    const abort = () => fail(signal.reason);
    const timer = setTimeout(() => fail(Error('Digest worker timed out')), timeoutMs);
    worker.onmessage = event => { cleanup(); resolve(event.data); };
    worker.onerror = event => fail(Error(event.message || 'Digest worker failed'));
    signal?.addEventListener('abort', abort, { once: true });
    try { signal?.throwIfAborted(); send?.(); } catch (error) { fail(error); }
  });
}

async function openLane(signal) {
  let worker;
  try {
    worker = new Worker('/host/blake3-file-worker.js', { type: 'module' });
    const ready = await receive(worker, null, signal, 10000);
    if (!ready?.ready) throw Error(ready?.unsupported || 'WASM verifier failed to start');
    return { close: () => worker.terminate(), async verify(index, file) {
      const response = await receive(worker, () => worker.postMessage({ index, file }), signal, 30000);
      requireValue(response?.index === index && !response.error, response?.error || 'Digest worker response mismatch');
      return response.digest;
    } };
  } catch (error) {
    worker?.terminate(); signal?.throwIfAborted(); throw unsupported(String(error));
  }
}

async function openModelDirectory(modelId) {
  const tooling = await import(DOPPLER_STORAGE_TOOLING_URL);
  const { getRuntimeConfig } = await import(new URL('runtime.js', new URL(DOPPLER_STORAGE_TOOLING_URL, globalThis.location.href)));
  const storage = getRuntimeConfig().loading;
  const store = tooling.createOpfsStore({ opfsRootDir: storage.opfsPath.opfsRootDir, useSyncAccessHandle: false,
    maxConcurrentHandles: storage.storage.backend.opfs.maxConcurrentHandles });
  try { return await store.openModel(modelId, { create: false }); } finally { await store.close(); }
}

function snapshotStorage(shards, tokenizer, tokenizerPath, { waitShard = null, pipelined = false, onClose = null } = {}) {
  let closed = false;
  const sliceRange = (file, offset = 0, length = null) => {
    requireValue(!closed && file && Number.isSafeInteger(offset) && offset >= 0
      && (length === null || Number.isSafeInteger(length) && length >= 0), 'Invalid verified shard range');
    return file.slice(offset, length === null ? file.size : offset + length);
  };
  const checkedOffset = (offset = 0, length = null) => {
    requireValue(!closed && Number.isSafeInteger(offset) && offset >= 0
      && (length === null || Number.isSafeInteger(length) && length >= 0), 'Invalid verified shard range');
  };
  const readSlice = (index, offset = 0, length = null) => {
    if (!waitShard) return Promise.resolve(sliceRange(shards[index], offset, length));
    checkedOffset(offset, length);
    return waitShard(index).then(file => sliceRange(file, offset, length));
  };
  return { hashesTrusted: true, verifyHashes: false,
    loadShard: i => readSlice(i).then(slice => slice.arrayBuffer()),
    loadShardRange: (i, off, len) => readSlice(i, off, len).then(slice => slice.arrayBuffer()),
    // The retained Doppler OPFS backend exposes range reads and streams, without a read-into path.
    loadShardRangeInto: null,
    async preflight() {
      if (!pipelined) {
        await Promise.all(shards.map(async (file, index) => {
          const tail = await sliceRange(file, Math.max(0, file.size - 1), file.size ? 1 : 0).arrayBuffer();
          requireValue(tail.byteLength === Math.min(1, file.size), 'Verified shard is unavailable: ' + index);
        }));
      }
      requireValue(!closed, 'Verified source is closed');
      await tokenizer.text();
    },
    async *streamShardRange(i, off, len, options = {}) {
      const slice = await readSlice(i, off, len), chunk = options.chunkBytes ?? 4 * 2 ** 20;
      requireValue(Number.isSafeInteger(chunk) && chunk > 0, 'Invalid shard streaming chunk size');
      for (let pos = 0; pos < slice.size; pos += chunk) {
        requireValue(!closed, 'Verified source is closed');
        yield new Uint8Array(await slice.slice(pos, pos + chunk).arrayBuffer());
      }
    },
    async loadTokenizerJson() { requireValue(!closed, 'Verified source is closed'); return JSON.parse(await tokenizer.text()); },
    loadTokenizerModel: null, loadTensorsJson: null,
    async loadAuxiliaryFile(path) {
      requireValue(!closed, 'Verified source is closed'); return path === tokenizerPath ? tokenizer.arrayBuffer() : null;
    },
    close() { closed = true; onClose?.(); shards.length = 0; tokenizer = null; }
  };
}

async function verifyMetadata(model, get) {
  const files = model.source.files;
  const manifestEntry = files.find(f => f.role === 'model-manifest');
  requireValue(manifestEntry?.hashAlgorithm === 'sha256' && 'sha256:' + manifestEntry.hash === model.identity, 'Invalid manifest pin');
  const manifestFile = await get(manifestEntry.path);
  sizeCheck(manifestFile, manifestEntry);
  requireValue(await sha256(manifestFile) === manifestEntry.hash, 'Cached manifest SHA-256 mismatch');
  const manifestText = await manifestFile.text(), manifest = JSON.parse(manifestText);
  const expected = files.filter(f => f.role === 'model-shard');
  requireValue(manifest.modelId === model.id && manifest.hashAlgorithm === 'blake3' && manifest.shards.length === expected.length && expected.length > 0,
    'Cached shard inventory differs from the catalog');
  const tokenizerEntry = files.find(f => f.role === 'tokenizer');
  requireValue(tokenizerEntry?.hashAlgorithm === 'sha256' && manifest.tokenizer?.file === tokenizerEntry.path, 'Invalid tokenizer pin');
  const tokenizer = await get(tokenizerEntry.path);
  sizeCheck(tokenizer, tokenizerEntry);
  requireValue(await sha256(tokenizer) === tokenizerEntry.hash, 'Cached tokenizer SHA-256 mismatch');
  return { manifest, manifestText, manifestHash: manifestEntry.hash, tokenizer, tokenizerPath: tokenizerEntry.path, expected };
}

function checkShardDescriptor(row, shard, index, algorithm) {
  requireValue(row.path === shard.filename && shard.index === index && row.sizeBytes === shard.size
    && row.hashAlgorithm === 'blake3' && (shard.hashAlgorithm ?? algorithm) === 'blake3' && row.hash === shard.hash,
  'Unpinned shard: ' + row.path);
}

export async function verifySnapshotSource(model, directory, { signal, openWorker = openLane, clock = () => performance.now(), concurrency, pipeline = false } = {}) {
  signal?.throwIfAborted();
  const stop = new AbortController();
  signal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const start = clock();
  const get = async path => {
    requireValue(/^[\w.-]+$/.test(path) && path !== '.' && path !== '..', 'Invalid cached file path');
    return (await directory.getFileHandle(path, { create: false })).getFile();
  };
  const { manifest, manifestText, manifestHash, tokenizer, tokenizerPath, expected } = await verifyMetadata(model, get);
  const laneCount = Math.max(1, Math.min(expected.length, concurrency ?? defaultVerificationConcurrency(expected.length)));
  const verified = new Array(expected.length), lanes = [];
  const shardStates = expected.map(() => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    promise.catch(() => {});
    return { promise, resolve, reject, settled: false };
  });
  const claimed = new Uint8Array(expected.length);
  const priorityQueue = [];
  let nextCursor = 0, active = 0, peakLanes = 0, verifiedBytes = 0;
  const nextIndex = () => {
    while (priorityQueue.length) {
      const idx = priorityQueue.shift();
      if (!claimed[idx]) { claimed[idx] = 1; return idx; }
    }
    while (nextCursor < expected.length) {
      const idx = nextCursor++;
      if (!claimed[idx]) { claimed[idx] = 1; return idx; }
    }
    return -1;
  };
  const prioritize = index => {
    if (Number.isSafeInteger(index) && index >= 0 && index < expected.length && !claimed[index] && !shardStates[index].settled) {
      priorityQueue.push(index);
    }
  };
  try {
    const opened = await Promise.allSettled(Array.from({ length: laneCount }, () => openWorker(signal)));
    for (const item of opened) if (item.status === 'fulfilled') lanes.push(item.value);
    const openFailure = opened.find(item => item.status === 'rejected');
    if (openFailure) throw openFailure.reason;
  } catch (error) {
    for (const lane of lanes) lane.close();
    throw error;
  }
  const runVerification = async () => {
    try {
      const results = await Promise.allSettled(lanes.map(async lane => {
        try {
          for (;;) {
            signal?.throwIfAborted();
            const i = nextIndex();
            if (i < 0) break;
            const row = expected[i], shard = manifest.shards[i];
            checkShardDescriptor(row, shard, i, manifest.hashAlgorithm);
            const file = await get(row.path);
            sizeCheck(file, row);
            active++; peakLanes = Math.max(peakLanes, active);
            try { requireValue(await lane.verify(i, file) === row.hash, 'Cached shard BLAKE3 mismatch: ' + row.path); }
            finally { active--; }
            verified[i] = file; verifiedBytes += file.size;
            shardStates[i].settled = true;
            shardStates[i].resolve(file);
          }
        } catch (error) { stop.abort(error); throw error; }
      }));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
      signal?.throwIfAborted();
      return { method: 'blake3-wasm-workers', shards: verified.length, bytes: verifiedBytes, peakLanes, chunkBytes: digestChunkBytes,
        elapsedMs: clock() - start, ...(pipeline ? { pipelined: true } : {}) };
    } catch (error) {
      for (const state of shardStates) if (!state.settled) { state.settled = true; state.reject(error); }
      throw error;
    } finally { for (const lane of lanes) lane.close(); }
  };
  if (!pipeline) {
    const verification = await runVerification();
    return { manifest, manifestText, manifestHash, modelId: model.id, cached: true, fromCache: true, error: null, totalBytes: verifiedBytes,
      cacheState: 'verified-hit', storageBackend: 'opfs', storageContext: snapshotStorage(verified, tokenizer, tokenizerPath), verification };
  }
  const expectedBytes = expected.reduce((sum, row) => sum + row.sizeBytes, 0);
  const verification = { method: 'blake3-wasm-workers', shards: expected.length, bytes: expectedBytes, peakLanes: 0,
    chunkBytes: digestChunkBytes, elapsedMs: null, pipelined: true };
  const storageContext = snapshotStorage(verified, tokenizer, tokenizerPath, {
    pipelined: true,
    waitShard: index => {
      requireValue(Number.isSafeInteger(index) && index >= 0 && index < expected.length, 'Invalid verified shard index');
      prioritize(index);
      return shardStates[index].promise;
    },
    onClose: () => stop.abort(Error('Verified source is closed'))
  });
  const verificationReady = runVerification().then(summary => { Object.assign(verification, summary); return summary; });
  verificationReady.catch(() => { storageContext.close(); });
  return { manifest, manifestText, manifestHash, modelId: model.id, cached: true, fromCache: true, error: null, totalBytes: expectedBytes,
    cacheState: 'verified-hit', storageBackend: 'opfs', storageContext, verification, verificationReady };
}

function supportsWasmVerification() {
  // A local engine override may have a different cache layout. Keep its own retained loader.
  const override = globalThis.REPLOID_DOPPLER_MODULE_URL;
  if (override && new URL(override, globalThis.location.href).href !== new URL(DOPPLER_MODULE_URL, globalThis.location.href).href) return false;
  return typeof Worker === 'function' && typeof WebAssembly === 'object'
    && !!globalThis.crypto?.subtle && typeof globalThis.navigator?.storage?.getDirectory === 'function';
}

// Undefined delegates to the existing verifier when this browser cannot run the worker.
export async function openVerifiedInklingCache(model, { signal, openDirectory = openModelDirectory, openWorker = openLane, concurrency, pipeline = false } = {}) {
  if (model.identity !== policy.retainedModelVerification.identity || !supportsWasmVerification()) return undefined;
  let directory;
  try {
    directory = await openDirectory(model.id);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === 'NotFoundError') return null;
    if (['NotSupportedError', 'SecurityError'].includes(error?.name)) return undefined;
    throw error;
  }
  try { return await verifySnapshotSource(model, directory, { signal, openWorker, concurrency, pipeline }); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code === 'RETAINED_VERIFIER_UNAVAILABLE') return undefined;
    throw error;
  }
}
