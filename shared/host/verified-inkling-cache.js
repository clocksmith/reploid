/** Optional verifier for the large models pinned in chat-files.json. A successful verification owns the exact File snapshots used for inference. */
import { digestChunkBytes } from './blake3-file-digest.js';
import { checkedFiles } from './checked-files.js';
import { engine } from '../engine/browser.js';
import { untilAborted } from '../../packages/reploid/src/cancellation.js';

import policy from '../config/chat-files.json' with { type: 'json' };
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

async function openLane(signal, algorithm) {
  // The browser hashes SHA-256 itself, away from this thread; a shard is small enough to hold while it does.
  if (algorithm === 'sha256') return { close() {}, verify: (index, file) => { signal?.throwIfAborted(); return sha256(file); } };
  let worker;
  try {
    worker = new Worker('/host/blake3-file-worker.js', { type: 'module' });
    const ready = await receive(worker, null, signal, 10000);
    if (!ready?.ready) throw Error(ready?.unsupported || 'WASM verifier failed to start');
    return { close: () => worker.terminate(), async verify(index, file, held) {
      const response = await receive(worker, () => worker.postMessage(held ? { index, held } : { index, file }), signal, 30000);
      requireValue(response?.index === index && !response.error, response?.error || 'Digest worker response mismatch');
      return response.digest;
    } };
  } catch (error) {
    worker?.terminate(); signal?.throwIfAborted(); throw unsupported(String(error));
  }
}

/** Readers that keep the model's shards open, so the bytes verified are the bytes read; null where the browser has none. */
const openHeldReaders = async (directory, paths) => {
  let readers = null;
  try {
    readers = (await engine.load('fileReaders', ['createOpfsRangeReaders'])).createOpfsRangeReaders(directory);
    await readers.hold(paths);
    return readers;
  } catch { await readers?.close(); return null; }
};

const openModelDirectory = async modelId => (await engine.load('modelDirectory')).openModelDirectory(modelId);

function snapshotStorage(shards, tokenizer, tokenizerPath, { waitShard = null, failure = () => null, pipelined = false, onClose = null, readers = null, paths = [] } = {}) {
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
    if (failure()) return Promise.reject(failure());
    checkedOffset(offset, length);
    return waitShard(index).then(file => sliceRange(file, offset, length));
  };
  const readBytes = (index, offset = 0, length = null) => readSlice(index, offset, length).then(async slice => {
    if (!readers) return slice.arrayBuffer();
    const bytes = await readers.read(paths[index], offset, slice.size);
    requireValue(bytes.byteLength === slice.size, 'Verified shard ended early: ' + index);
    return bytes;
  });
  return { hashesTrusted: true, verifyHashes: false,
    loadShard: i => readBytes(i),
    loadShardRange: readBytes,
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
    async close() { closed = true; onClose?.(); shards.length = 0; tokenizer = null; await readers?.close(); }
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
  // The pinned manifest names its own shards. A catalog entry may repeat them; it must then agree.
  const listed = files.filter(f => f.role === 'model-shard'), algorithm = manifest.hashAlgorithm;
  const expected = listed.length ? listed : manifest.shards.map(shard => ({ path: shard.filename, sizeBytes: shard.size, hashAlgorithm: algorithm, hash: shard.hash }));
  requireValue(manifest.modelId === model.id && ['blake3', 'sha256'].includes(algorithm) && manifest.shards.length === expected.length && expected.length > 0,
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
    && row.hashAlgorithm === algorithm && (shard.hashAlgorithm ?? algorithm) === algorithm && row.hash === shard.hash,
  'Unpinned shard: ' + row.path);
}

/**
 * `trustChecked` lets an open source read files that have not changed since the last complete check, and hashes them once
 * the model has read nothing for `quietMs`. It applies to `pipeline`, where a file found damaged later ends the session.
 */
export async function verifySnapshotSource(model, directory, { signal, openWorker = openLane, openReaders = openHeldReaders, clock = () => performance.now(), concurrency, pipeline = false,
  trustChecked = false, savedChecks = checkedFiles, quietMs = 3000 } = {}) {
  signal?.throwIfAborted();
  const stop = new AbortController(), caller = signal;
  const follow = () => stop.abort(caller.reason);
  caller?.addEventListener('abort', follow, { once: true });
  // The caller's signal covers opening. An open source checks its remaining files until it is closed.
  const detach = () => caller?.removeEventListener('abort', follow);
  signal = stop.signal;
  const start = clock();
  const get = async path => {
    requireValue(/^[\w.-]+$/.test(path) && path !== '.' && path !== '..', 'Invalid cached file path');
    return (await directory.getFileHandle(path, { create: false })).getFile();
  };
  const { manifest, manifestText, manifestHash, tokenizer, tokenizerPath, expected } = await verifyMetadata(model, get);
  const method = manifest.hashAlgorithm === 'sha256' ? 'sha256-browser' : 'blake3-wasm-workers';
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
    const opened = await Promise.allSettled(Array.from({ length: laneCount }, () => openWorker(signal, manifest.hashAlgorithm)));
    for (const item of opened) if (item.status === 'fulfilled') lanes.push(item.value);
    const openFailure = opened.find(item => item.status === 'rejected');
    if (openFailure) throw openFailure.reason;
  } catch (error) {
    for (const lane of lanes) lane.close();
    throw error;
  }
  // Held before any shard is opened for hashing.
  const paths = expected.map(row => row.path), readers = await openReaders(directory, paths);
  // Workers read and hash several files at once; the page would hash them one after another.
  const hashInReaders = manifest.hashAlgorithm === 'sha256' && typeof readers?.sha256 === 'function';
  // A held file cannot change, so a worker may open it by path. Without holds it must read the snapshot itself.
  const held = readers !== null;
  const savedTimes = savedChecks.take(model.identity);
  /** The files as they are now, if every one has the size and the time of the last complete check. */
  const unchangedFiles = async () => {
    if (!pipeline || !trustChecked || savedTimes?.length !== expected.length) return null;
    const files = await Promise.all(expected.map(row => get(row.path))).catch(() => []);
    return files.length && files.every((file, i) => file.size === expected[i].sizeBytes && file.lastModified === savedTimes[i]) ? files : null;
  };
  const trusted = await unchangedFiles();
  trusted?.forEach((file, i) => { shardStates[i].settled = true; shardStates[i].resolve(file); });
  let lastRead = clock();
  const untilQuiet = async () => {
    for (let left; (left = lastRead + quietMs - clock()) > 0;) {
      let timer;
      try { await untilAborted(new Promise(resolve => { timer = setTimeout(resolve, left); }), signal); } finally { clearTimeout(timer); }
    }
  };
  const runVerification = async () => {
    try {
      const results = await Promise.allSettled(lanes.map(async lane => {
        try {
          for (;;) {
            if (trusted) await untilQuiet();
            signal?.throwIfAborted();
            const i = nextIndex();
            if (i < 0) break;
            const row = expected[i], shard = manifest.shards[i];
            checkShardDescriptor(row, shard, i, manifest.hashAlgorithm);
            const file = await get(row.path);
            sizeCheck(file, row);
            active++; peakLanes = Math.max(peakLanes, active);
            try { requireValue(await (hashInReaders ? readers.sha256(row.path) : lane.verify(i, file, held && { directory, path: row.path })) === row.hash, 'Cached shard checksum mismatch: ' + row.path); }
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
      savedChecks.save(model.identity, verified.map(file => file.lastModified));
      return { method, shards: verified.length, bytes: verifiedBytes, peakLanes, chunkBytes: digestChunkBytes,
        elapsedMs: clock() - start, ...(pipeline ? { pipelined: true } : {}) };
    } catch (error) {
      for (const state of shardStates) if (!state.settled) { state.settled = true; state.reject(error); }
      throw error;
    } finally { for (const lane of lanes) lane.close(); }
  };
  if (!pipeline) {
    const verification = await runVerification().catch(async error => { await readers?.close(); throw error; }).finally(detach);
    return { manifest, manifestText, manifestHash, modelId: model.id, cached: true, fromCache: true, error: null, totalBytes: verifiedBytes,
      cacheState: 'verified-hit', storageBackend: 'opfs', storageContext: snapshotStorage(verified, tokenizer, tokenizerPath, { readers, paths }), verification };
  }
  const expectedBytes = expected.reduce((sum, row) => sum + row.sizeBytes, 0);
  const verification = { method, shards: expected.length, bytes: expectedBytes, peakLanes: 0,
    chunkBytes: digestChunkBytes, elapsedMs: null, pipelined: true, ...(trusted ? { trusted: true } : {}) };
  let failure = null;
  const storageContext = snapshotStorage(verified, tokenizer, tokenizerPath, {
    pipelined: true, readers, paths, failure: () => failure,
    waitShard: index => {
      requireValue(Number.isSafeInteger(index) && index >= 0 && index < expected.length, 'Invalid verified shard index');
      lastRead = clock();
      prioritize(index);
      return shardStates[index].promise;
    },
    onClose: () => stop.abort(Error('Verified source is closed'))
  });
  const verificationReady = runVerification().then(summary => { Object.assign(verification, summary); return summary; });
  verificationReady.catch(error => { failure = error; storageContext.close(); }).finally(detach);
  return { manifest, manifestText, manifestHash, modelId: model.id, cached: true, fromCache: true, error: null, totalBytes: expectedBytes,
    cacheState: 'verified-hit', storageBackend: 'opfs', storageContext, verification, verificationReady, detach };
}

async function supportsWasmVerification() {
  // Another engine build may have a different cache layout. Keep its own retained loader.
  if (!engine.supports('modelDirectory') || !(await engine.load('modelDirectory')).usesPinnedFiles()) return false;
  return typeof Worker === 'function' && typeof WebAssembly === 'object'
    && !!globalThis.crypto?.subtle && typeof globalThis.navigator?.storage?.getDirectory === 'function';
}

// Undefined delegates to the existing verifier when this browser cannot run the worker.
export async function openVerifiedInklingCache(model, { signal, openDirectory = openModelDirectory, openWorker = openLane, concurrency, pipeline = false, trustChecked = false } = {}) {
  if (!policy.retainedModelVerification.identities.includes(model.identity) || !await supportsWasmVerification()) return undefined;
  let directory;
  try {
    directory = await openDirectory(model.id);
  } catch (error) {
    signal?.throwIfAborted();
    if (error?.name === 'NotFoundError') return null;
    if (['NotSupportedError', 'SecurityError'].includes(error?.name)) return undefined;
    throw error;
  }
  try { return await verifySnapshotSource(model, directory, { signal, openWorker, concurrency, pipeline, trustChecked }); }
  catch (error) {
    signal?.throwIfAborted();
    if (error?.code === 'RETAINED_VERIFIER_UNAVAILABLE') return undefined;
    throw error;
  }
}
