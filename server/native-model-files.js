import { fetchPieceIndex, isExternalPieceIndex, retainPieceIndex } from './native-piece-index.js';
import { fetchAdapterFile } from '../packages/reploid/src/adapters/resident.js';
import { resolvePartitionArtifactSource } from '../shared/host/work-partition-artifact-source.js';
/** Filesystem host ports for the existing signed custody protocol. Model weights come from the approved local
 * directory, then authorized custody peers, then the model's pinned origin (native-model-origin.js) when one is
 * pinned; every byte is verified against pinned identities. Explicit adapter acquisition permits its pinned origin. */
import fs from 'node:fs/promises';
import { openNativeSupplyBudget } from './native-supply-budget.js';
import { createNativeCustodySlots } from './native-custody-slots.js';
import { setTimeout as delay, setTimeout as pause } from 'node:timers/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { sha256Hex } from './hashing.js';
import { createCustodyExchange, createCustodyContracts, createPieceAcquisition } from '../packages/reploid/src/artifacts/custody/runtime.js';
import { createSigningKeyPair, exportPublicKey, sha256Digest, signCanonical, verifyCanonicalSignature } from '../packages/reploid/src/artifacts/index.js';
import { createPeerPackDataChannel } from '../shared/pool/peer-pack-data-channel.js';
import { hashDopplerEvidence, validateExecutablePack, executablePacksMatch } from '../shared/pool/executable-pack.js';
import policy from '../shared/config/chat-files.json' with { type: 'json' };
import { resolveServedFile } from './browser-roots.js';
import { fillWholeModelDirectory, wholeModelDirectoryComplete } from './native-whole-model-fill.js';
import { fillStageModelDirectory } from './native-stage-model-fill.js';
import { leastStageGpuBytes, stageRequirements } from './native-stage-pieces.js';
import { admitStageRanges, heldStageRanges, isUnusedDirectory, readFinishedStage, readStageDirectory } from './native-stage-directory.js';
import { assertCacheRoom, cacheRoomShortage, gpuRoomShortage, stageCachePieces } from './native-cache-room.js';
import { createNativeSourceFileReader } from './native-source-files.js';
import { resolvePinnedOrigin, readPinnedOrigin } from './native-model-origin.js';
import { engine } from './engine/index.js';

// How long a whole-model fill with a pinned origin, or a stage, waits for peers to announce before it goes on without them.
const PEER_GRACE_MS = 15000;

const assert = (ok, message) => { if (!ok) throw new Error(message); };
const key = file => {
  assert(['sha256', 'blake3'].includes(file.hashAlgorithm) && /^[a-f0-9]{64}$/.test(file.hash), 'Pinned file digest required');
  return file.hashAlgorithm + '-' + file.hash;
};
const fileAllowance = file => file?.role === 'adapter' ? policy.maxAdapterBytes : policy.maxArtifactBytes;
const offerableMetadata = file => /^[a-zA-Z0-9_.-]+$/.test(file.path)
  && file.role !== 'model-shard'
  && file.sizeBytes <= fileAllowance(file);
const verify = async (file, bytes) => {
  assert(bytes instanceof Uint8Array && bytes.byteLength === file.sizeBytes && bytes.byteLength <= fileAllowance(file),
    'Native artifact size mismatch: ' + file.path);
  let actual;
  if (file.hashAlgorithm === 'blake3') {
    const { createBlake3Hasher } = await engine.load('storage', ['createBlake3Hasher']);
    const hasher = createBlake3Hasher();
    hasher.update(bytes);
    actual = Buffer.from(hasher.finalize()).toString('hex');
  } else {
    assert(file.hashAlgorithm === 'sha256', 'Unsupported native artifact hash');
    actual = sha256Hex(bytes);
  }
  assert(actual === file.hash, 'Native artifact integrity mismatch: ' + file.path);
};
// One supply inventory spans up to maxInventoryPages advertisement pages (artifacts/custody/exchange.js).
const maxOfferedFiles = policy.maxInventoryFiles * (policy.maxInventoryPages ?? 1);
const pieceFile = piece => ({ path: `piece-${piece.identity.slice(7)}.bin`, role: 'model-weights',
  hashAlgorithm: 'sha256', hash: piece.identity.slice(7), sizeBytes: piece.size });

/** Complete verified pieces survive interruption. Temporary replacements never advertise. */
export async function createNativeArtifactCache({ directory, maxBytes = policy.maxStoredBytes }) {
  assert(Number.isSafeInteger(maxBytes) && maxBytes > 0, 'Explicit cache budget required');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const root = await fs.realpath(directory); let writing = Promise.resolve(); const quarantined = [];
  const get = async file => {
    let handle;
    try {
      handle = await fs.open(path.join(root, key(file)), constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat(); assert(stat.isFile(), 'Native cache entry must be a regular file');
      if (stat.size !== file.sizeBytes || stat.size > fileAllowance(file)) throw Object.assign(new Error('Native cache size mismatch'), { code: 'NATIVE_CACHE_CORRUPT' });
      const bytes = new Uint8Array(await handle.readFile());
      if (sha256Hex(bytes) !== file.hash) throw Object.assign(new Error('Native cache integrity mismatch'), { code: 'NATIVE_CACHE_CORRUPT' });
      return bytes;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      if (error.code !== 'NATIVE_CACHE_CORRUPT') throw error;
      await handle?.close(); handle = null;
      const name = key(file) + '.corrupt.' + crypto.randomUUID();
      await fs.rename(path.join(root, key(file)), path.join(root, name));
      quarantined.push({ name, expectedHash: file.hash, reason: error.message }); return null;
    } finally { await handle?.close(); }
  };
  const usedBytes = async () => {
    let used = 0;
    for (const name of await fs.readdir(root)) {
      const info = await fs.lstat(path.join(root, name));
      assert(!info.isSymbolicLink(), 'Native cache cannot contain symbolic links'); used += info.size;
    }
    return used;
  };
  const put = (file, bytes, { signal } = {}) => {
    const operation = writing.catch(() => {}).then(async () => {
      signal?.throwIfAborted(); await verify(file, bytes);
      if (await get(file)) return;
      assert(await usedBytes() + bytes.byteLength <= maxBytes, 'Native artifact cache budget exhausted');
      const temporary = path.join(root, key(file) + '.' + crypto.randomUUID() + '.tmp');
      let handle;
      try {
        handle = await fs.open(temporary, 'wx', 0o600); await handle.writeFile(bytes); await handle.sync(); await handle.close(); handle = null;
        signal?.throwIfAborted(); await fs.rename(temporary, path.join(root, key(file)));
      } finally { await handle?.close(); await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    });
    // The caller already got the error of a write that its own signal ended; `close` reports only other failures of the last write.
    writing = operation.catch(error => { if (!signal?.aborted || error !== signal.reason) throw error; });
    writing.catch(() => {}); // The caller holds `operation`, so a failure of `writing` must not count as unhandled.
    return operation;
  };
  // Drops a verified copy once the same bytes are owned elsewhere (a filled model directory).
  const remove = file => {
    const operation = writing.catch(() => {}).then(() => fs.unlink(path.join(root, key(file)))
      .catch(error => { if (error.code !== 'ENOENT') throw error; }));
    writing = operation; return operation;
  };
  // By size alone; `get` checks the bytes.
  const holds = file => fs.lstat(path.join(root, key(file))).then(info => info.isFile() && info.size === file.sizeBytes, () => false);
  return Object.freeze({ get, put, remove, holds, usage: async () => ({ usedBytes: await usedBytes(), maxBytes }), getState: () => ({ quarantined: structuredClone(quarantined) }), close: () => writing });
}

// Trusted host composition only. Snapshot both functions before asynchronous admission.
function snapshotArtifactRuntime(runtime) {
  if (runtime === null) return null;
  const { createVerifiedPieceStorage, resolvePartitionTensorOwnership } = runtime;
  assert(typeof createVerifiedPieceStorage === 'function', 'Native artifact runtime requires the verified piece storage factory');
  assert(resolvePartitionTensorOwnership === undefined || typeof resolvePartitionTensorOwnership === 'function',
    'Native tensor ownership resolver must be a function');
  return Object.freeze({ createVerifiedPieceStorage: createVerifiedPieceStorage.bind(runtime),
    resolvePartitionTensorOwnership: resolvePartitionTensorOwnership?.bind(runtime) });
}

function stageInputs({ manifest, index, runtime }) {
  return { manifest, index, resolvePartitionTensorOwnership: runtime.resolvePartitionTensorOwnership };
}

/** `owner` is the optional native owner gate (server/native-owner/controls.js). Without
 * it, channels, supply admission and acquisition deadlines are exactly as before.
 * `certifyCustodyKey` (packages/reploid/src/artifacts/custody-certificate.js) lets the persistent
 * participant identity certify this process's custody key; without it the key stays
 * unattributable to any device. */
export async function createNativeModelFiles({ transport, modelDirectory, cacheDirectory, maxCacheBytes, onChange = () => {}, observeServed, owner = null, certifyCustodyKey = null, authorizeRequester = undefined, canSupply = () => true, supplyEnabled = true,
  maxSupplyBytes = policy.maxSupplyBytes, modelOrigins = undefined, originFetch = undefined, peerGraceMs = PEER_GRACE_MS, authorizePeer, authorizeSupplier, reserveDownload, sourceFilePaths = undefined, artifactRuntime = null }) {
  const suppliedRuntime = snapshotArtifactRuntime(artifactRuntime);
  assert(Number.isSafeInteger(maxSupplyBytes) && maxSupplyBytes > 0, 'File supply allowance must be a positive byte count');
  const readMappedSource = await createNativeSourceFileReader(sourceFilePaths);
  const root = await fs.realpath(modelDirectory), cache = await createNativeArtifactCache({ directory: cacheDirectory, maxBytes: maxCacheBytes });
  let budget = null, budgetError = null;
  try { if (supplyEnabled) budget = await openNativeSupplyBudget({ directory: cacheDirectory, maxBytes: maxSupplyBytes }); }
  catch (error) { budgetError = error; }
  const supplyBudget = { getState: () => budget?.getState() || null,
    reserve: bytes => { if (!budget) throw budgetError ?? new Error('Native file supply is disabled'); return budget.reserve(bytes); } };
  const pair = await createSigningKeyPair(), lifetime = new AbortController(), sources = new Set();
  const custodyKey = { peerId: transport.getPeerId(), publicKey: await exportPublicKey(pair.publicKey), privateKey: pair.privateKey };
  const custodyCertificate = async () => certifyCustodyKey
    ? certifyCustodyKey({ custodyPeerId: custodyKey.peerId, custodyPublicKey: custodyKey.publicKey }) : null;
  const receipts = [], retained = new Map(), operations = new Set(), offeredFiles = new Map(), localPieces = new Map();
  let closed = false, shareController = null, closing = null, suppliedModel = null, awaitingStage = null, sharing = null;
  const own = operation => { operations.add(operation); operation.finally(() => operations.delete(operation)).catch(() => {}); return operation; };
  const readLocal = async (name, { offset, size, signal, file } = {}) => {
    signal?.throwIfAborted(); assert(/^[\w.-]+$/.test(name), 'Plain model filename required');
    if (offset !== undefined) {
      const mapped = await readMappedSource(name, { offset, size, signal, maxBytes: policy.maxArtifactBytes });
      if (mapped) return mapped;
    }
    let handle;
    try {
      const filename = await fs.realpath(path.join(root, name));
      assert(path.dirname(filename) === root, 'Model file escapes approved directory');
      handle = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
      const stat = await handle.stat(); assert(stat.isFile(), 'Regular model file required');
      if (offset === undefined) { assert(stat.size <= fileAllowance(file), 'Native file exceeds artifact budget'); return new Uint8Array(await handle.readFile()); }
      assert(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(size) && size > 0
        && size <= policy.maxArtifactBytes && offset + size <= stat.size, 'Invalid assigned model piece');
      const bytes = new Uint8Array(size); let received = 0;
      while (received < size) { signal?.throwIfAborted(); const part = await handle.read(bytes, received, size - received, offset + received);
        assert(part.bytesRead > 0, 'Truncated model piece'); received += part.bytesRead; }
      return bytes;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    finally { await handle?.close(); }
  };
  const observe = receipt => { receipts.push(receipt); if (receipts.length > policy.maxReceipts) receipts.shift(); onChange(); };
  // Transfer evidence with both parties' certificates, for whoever claims the delivery.
  const deliveries = [], observeDelivery = record => { deliveries.push(record); if (deliveries.length > policy.maxReceipts) deliveries.shift(); };
  const contracts = createCustodyContracts({ hashEvidence: hashDopplerEvidence, validateExecutablePack, executablePacksMatch, sha256Hex: sha256Digest, signCanonical, verifyCanonicalSignature });
  const payloadSlots = createNativeCustodySlots(policy.channel.maxPendingRequests);
  const createChannel = owner ? owner.paceChannel(createPeerPackDataChannel) : createPeerPackDataChannel;
  const exchange = createCustodyExchange({ transport, identity: custodyKey, policy: { ...policy, maxSupplyBytes }, ports: { supplyBudget, authorizeRequester, authorizePeer, authorizeSupplier, reserveDownload,
    createSupplier: contracts.createPeerPackSupplier, createStore: contracts.createPeerPackArtifactStore,
    createChannel(options) {
      const channel = createChannel(options);
      return { ...channel, requestChunk: (message, controls) =>
        payloadSlots.run(controls.signal, () => channel.requestChunk(message, controls)) };
    },
    admitSupply: request => canSupply() && (!owner || owner.admitSupply(request)), hash: hashDopplerEvidence, hashBytes: sha256Digest,
    readArtifact: async file => {
      const local = localPieces.get(key(file));
      const bytes = await cache.get(file) || (local && await readLocal(local.path, { ...local, signal: lifetime.signal }));
      assert(bytes, 'Advertised native bytes are unavailable'); await verify(file, bytes); return bytes;
    },
    readIndexedRange: async (file, range, { signal }) => {
      const local = localPieces.get(key(file));
      const piece = local?.pieces?.find(piece => piece.offset === range.offset && piece.size === range.size);
      if (!piece) return null;
      assert(piece.identity === range.identity, 'Requested piece differs from the pinned index');
      return readLocal(local.path, { offset: piece.offset, size: piece.size, signal });
    },
    verifyArtifact: verify, commitArtifact: (file, bytes, controls) => cache.put(file, bytes, controls), observe, onChange,
    certificate: custodyCertificate, observeDelivery, observeServed
  } });
  const readAvailableMetadata = async (file, signal) => {
    signal.throwIfAborted(); let bytes = await cache.get(file);
    // Capsule metadata paths are logical names, not paths inside the weight directory.
    if (!bytes && /^[a-zA-Z0-9_.-]+$/.test(file.path)) {
      // A folder kept across a model rename still holds the earlier name's metadata under the same file names.
      // Only bytes that are this pinned file count as available; anything else falls through to the pinned copy.
      const local = await readLocal(file.path, { signal, file });
      if (local && local.byteLength === file.sizeBytes && sha256Hex(local) === file.hash) bytes = local;
    }
    if (!bytes && /^\/config\/model-(manifests|pieces|artifacts)\/[a-zA-Z0-9_.-]+$/.test(file.url || '')) {
      bytes = new Uint8Array(await fs.readFile(resolveServedFile(file.url)));
    }
    return bytes;
  };
  const readMetadata = async (file, signal, onSupplier = null, modelId = null, retainIndex = true) => {
    let bytes = await readAvailableMetadata(file, signal);
    if (!bytes) {
      const external = modelId && isExternalPieceIndex(modelId, file);
      if (exchange.has(file)) {
        try { bytes = await exchange.acquire(file, { signal, onSupplier }); }
        catch (error) {
          signal.throwIfAborted();
          if (!external) throw error;
        }
      }
      if (!bytes) {
        assert(external, 'No authorized peer offers required model metadata');
        bytes = await fetchPieceIndex(modelId, file, signal, originFetch);
      }
      if (external && retainIndex) {
        await verify(file, bytes);
        await retainPieceIndex(root, bytes, signal);
      }
    }
    await verify(file, bytes); signal.throwIfAborted(); await cache.put(file, bytes, { signal }); retained.set(key(file), file); return bytes;
  };
  const metadata = async (model, signal, { retainIndex = true } = {}) => {
    const manifestFile = model.source.files.find(file => file.path === 'manifest.json');
    const indexFile = model.source.files.find(file => file.role === 'model-piece-index');
    assert(manifestFile && 'sha256:' + manifestFile.hash === model.identity && indexFile, 'Pinned manifest and piece index required');
    const manifestBytes = await readMetadata(manifestFile, signal), indexBytes = await readMetadata(indexFile, signal, null, model.id, retainIndex);
    const runtime = suppliedRuntime ?? await engine.load('pieces', ['createVerifiedPieceStorage']);
    // Doppler validates the index closure before any piece is offered or read.
    const checked = await runtime.createVerifiedPieceStorage({ manifestBytes, indexBytes, indexIdentity: 'sha256:' + indexFile.hash,
      signal, acquire: () => { throw new Error('Metadata validation cannot acquire weights'); } });
    await checked.storage.close();
    return { runtime, manifestBytes, indexBytes, indexIdentity: 'sha256:' + indexFile.hash, manifest: checked.manifest,
      index: JSON.parse(new TextDecoder().decode(indexBytes)) };
  };
  /** Where a fill's bytes come from: verified cache, authorized custody peers, then the pinned origin if the model has
   * one. `exactRange` refuses an origin that answers a range request with more than the range. */
  const openFillSources = (model, data, { onProgress, exactRange = false }) => {
    const origin = resolvePinnedOrigin(model, modelOrigins, originFetch), graceUntil = Date.now() + peerGraceMs;
    // One active transfer per supplier is enforced by exchange.js; fillConcurrency allows
    // overlapping transfers across different suppliers while capping total requester payload slots.
    const fillConcurrency = Math.min(2, policy.maxTransfers, policy.channel.maxPendingRequests);
    const peerGrants = createNativeCustodySlots(fillConcurrency);
    // A pinned origin serves many ranges at once; one at a time, a first download waits mostly on round trips.
    const originConcurrency = 8, originRanges = createNativeCustodySlots(originConcurrency);
    let supplied = false, waiting = false, originAnnounced = false;
    const peerOffers = (file, whole) => exchange.has(file) || Boolean(whole && exchange.has(whole));
    // Peers are preferred. Without a pinned origin the fill waits for a first supplier and then
    // allows one channel timeout per piece; with one, it waits only a short grace for peers to announce.
    const awaitPeers = async (file, whole, current) => {
      let deadline = origin ? (supplied ? 0 : graceUntil) : Infinity;
      while (!peerOffers(file, whole)) {
        current.throwIfAborted();
        if (!origin && supplied && !Number.isFinite(deadline)) {
          const timeout = owner ? owner.pieceTimeoutMs(policy.channel.timeoutMs, policy.maxArtifactBytes) : policy.channel.timeoutMs;
          deadline = Date.now() + timeout;
        }
        if (Date.now() >= deadline) {
          assert(origin, `No authorized peer offers piece ${file.hash} of ${whole?.path ?? file.path}`);
          return false;
        }
        if (!waiting) { waiting = true; onProgress({ phase: 'waiting-for-supplier' }); }
        exchange.announce(); await delay(1000, undefined, { signal: current });
      }
      waiting = false; return true;
    };
    const fromOrigin = async (name, range, reason, current) => {
      if (!originAnnounced) { originAnnounced = true; onProgress({ phase: 'source', source: origin.id, origin: origin.label, reason }); }
      const bytes = await originRanges.run(current, () => readPinnedOrigin(origin, name, { ...range, exactRange, signal: current }));
      return { bytes, source: origin.id, supplier: origin.supplier };
    };
    const acquire = async (piece, controls) => {
      const file = pieceFile(piece), cached = await cache.get(file);
      if (cached) return { bytes: cached, source: 'verified-cache' };
      const shard = data.manifest.shards.find(row => row.filename === piece.path);
      const whole = shard ? { path: shard.filename, role: 'model-weights', sizeBytes: shard.size, hash: shard.hash, hashAlgorithm: data.manifest.hashAlgorithm } : null;
      let reason = 'no authorized peer offers the piece';
      if (await awaitPeers(file, whole, controls.signal)) {
        let overlapped = false;
        const request = () => peerGrants.run(controls.signal, async () => {
          overlapped ||= peerGrants.active > 1;
          let supplier = null; const onSupplier = id => { supplier = id; };
          const bytes = exchange.has(file) ? await exchange.acquire(file, { ...controls, onSupplier })
            : await exchange.acquire(whole, { ...controls, onSupplier, range: { offset: piece.offset, size: piece.size, identity: piece.identity } });
          supplied = true; return { bytes, source: 'authorized-custody-peers', supplier };
        });
        try {
          try { return await request(); }
          catch (error) {
            const errors = error instanceof AggregateError ? error.errors : [error];
            // Older or rate-limited suppliers can admit just one grant. Finish the
            // other one and retry in order before considering the pinned origin.
            if ((!overlapped && !peerGrants.active) || !errors.every(row => row.message === 'File contribution unavailable')) throw error;
            peerGrants.serialize();
          }
          return await request();
        } catch (error) {
          controls.signal.throwIfAborted();
          if (!origin) throw error;
          reason = 'authorized peers failed: ' + error.message;
          onProgress({ phase: 'source-failed', source: 'authorized-custody-peers', piece: piece.identity, error: error.message });
        }
      }
      return fromOrigin(piece.path, { offset: piece.offset, size: piece.size }, reason, controls.signal);
    };
    const readPinned = async (file, current) => {
      try {
        let supplier = null;
        const bytes = await readMetadata(file, current, id => { supplier = id; });
        return supplier ? { bytes, source: 'authorized-custody-peers', supplier } : bytes;
      }
      catch (error) {
        // The manifest is always the bundled pinned copy, never an origin's.
        if (!origin || file.path === 'manifest.json' || current.aborted) throw error;
        const read = await fromOrigin(file.path, { size: file.sizeBytes, whole: true }, error.message, current);
        await verify(file, read.bytes); return read;
      }
    };
    return { acquire, readPinned, scratchBytes: fillConcurrency * data.index.maxPieceBytes,
      // Overlap grants and durable writes under one host-wide signed chunk limit.
      concurrency: origin ? originConcurrency : fillConcurrency };
  };
  const freeBytes = async directory => { const stat = await fs.statfs(directory); return stat.bavail * stat.bsize; };
  const cacheRoom = { root, cacheDirectory, freeBytes, mapped: name => Object.hasOwn(sourceFilePaths ?? {}, name),
    cache: { usage: () => cache.usage(), holds: piece => cache.holds(pieceFile(piece)) } };
  const getState = ({ includeReceipts = true } = {}) => ({ ...exchange.getState(), cache: cache.getState(), payloadSlots: payloadSlots.getStats(),
    supplyBudgetError: budgetError && { code: budgetError.code || 'CUSTODY_BUDGET_STORAGE', message: budgetError.message },
    retainedFiles: retained.size, offeredFileCount: offeredFiles.size, receiptCount: receipts.length,
    ...(includeReceipts ? { receipts: structuredClone(receipts) } : {}) });
  const shareModel = async (model, approved = true) => {
    assert(approved === true && !closed, 'Approve file contribution separately from compute');
    assert(supplyEnabled, 'Native file supply is disabled');
    if (budgetError) throw budgetError;
    assert(!shareController, 'File inventory preparation already active');
    let finished; sharing = new Promise(resolve => { finished = resolve; });
    const controller = new AbortController(); shareController = controller;
    const signal = AbortSignal.any([lifetime.signal, controller.signal]);
    try {
      const stage = await readStageDirectory(root);
      awaitingStage = null;
      if (stage && !stage.complete) {
        // Its files may have holes that no finished record accounts for. fillStageModel shares it once it is complete.
        awaitingStage = model.identity; suppliedModel = null; offeredFiles.clear(); localPieces.clear(); exchange.offer([]);
        return getState();
      }
      const data = await metadata(model, signal), offered = [], approvedLocalPieces = new Map();
      if (stage) assert(stage.record.modelIdentity === model.identity, 'This directory holds a stage of another model');
      // Of a stage directory, only the ranges its record names are weights; all else in its shards reads as zeros.
      const heldByFile = stage && Map.groupBy(heldStageRanges(stage.record, data.index), range => range.path);
      for (const file of [...model.source.files, ...(model.adapters || []).filter(adapter => !adapter.publication).map(adapter => ({ ...adapter.artifact, hash: adapter.artifact.hash.replace(/^sha256:/, ''), hashAlgorithm: 'sha256' }))]) {
        // Program/evidence metadata ships in the application. Custody offers
        // manifest-local model files and verified pieces, never nested program paths.
        if (!offerableMetadata(file)) continue;
        const bytes = await readAvailableMetadata(file, signal);
        if (bytes) { await verify(file, bytes); await cache.put(file, bytes, { signal }); offered.push(file); }
      }
      // Large verified indexes can contain thousands of pieces. One verified shard offer
      // lets existing requesters acquire each of its pieces through their pinned range.
      const compact = offered.length + data.index.files.reduce((sum, file) => sum + file.pieces.length, 0) > maxOfferedFiles;
      const shards = new Map(data.manifest.shards.map(shard => [shard.filename, shard]));
      files: for (const file of data.index.files) {
        if (offered.length >= maxOfferedFiles) break;
        signal.throwIfAborted();
        const shard = compact && !stage && shards.get(file.path);
        if (shard && shard.size <= policy.maxArtifactBytes) {
          const bytes = await readLocal(file.path, { offset: 0, size: shard.size, signal });
          if (bytes) {
            const descriptor = { path: file.path, role: 'model-weights', sizeBytes: shard.size,
              hash: shard.hash, hashAlgorithm: data.manifest.hashAlgorithm };
            await verify(descriptor, bytes);
            approvedLocalPieces.set(key(descriptor), { path: file.path, offset: 0, size: shard.size, pieces: file.pieces });
            offered.push(descriptor);
            continue;
          }
        }
        const pieces = stage && shards.has(file.path) ? heldByFile.get(file.path) ?? [] : file.pieces;
        for (const piece of pieces) {
          if (offered.length >= maxOfferedFiles) break files;
          signal.throwIfAborted();
          const descriptor = pieceFile(piece);
          const cached = await cache.get(descriptor);
          const bytes = cached || await readLocal(file.path, { ...piece, signal });
          if (!bytes) continue;
          await verify(descriptor, bytes);
          if (!cached) approvedLocalPieces.set(key(descriptor), { ...piece, path: file.path });
          offered.push(descriptor);
        }
      }
      signal.throwIfAborted(); offeredFiles.clear(); localPieces.clear();
      for (const [id, piece] of approvedLocalPieces) localPieces.set(id, piece);
      for (const file of offered) offeredFiles.set(key(file), file);
      suppliedModel = model.identity; exchange.offer(offered); return getState();
    } finally { if (shareController === controller) shareController = null; finished(); }
  };
  exchange.announce();
  return Object.freeze({ getState, announce: () => exchange.announce(), custodyCertificate, getDeliveryEvidence: () => structuredClone(deliveries),
    acquireAdapter(artifact, { signal }) {
      return own((async () => {
        const combined = AbortSignal.any([lifetime.signal, signal]);
        combined.throwIfAborted();
        assert(artifact.role === 'adapter', 'Adapter acquisition requires a pinned adapter artifact');
        assert(Number.isSafeInteger(artifact.sizeBytes) && artifact.sizeBytes > 0
          && artifact.sizeBytes <= fileAllowance(artifact), 'Adapter exceeds the file allowance');
        const file = { ...artifact, hash: artifact.hash.replace(/^sha256:/, ''), hashAlgorithm: 'sha256' };
        let bytes = await readAvailableMetadata(file, combined);
        if (!bytes && !exchange.has(file) && !artifact.url) {
          const deadline = Date.now() + 5000;
          while (!exchange.has(file) && Date.now() < deadline) {
            exchange.announce();
            await pause(Math.min(50, Math.max(1, deadline - Date.now())), undefined, { signal: combined });
          }
        }
        if (!bytes) bytes = exchange.has(file) ? await exchange.acquire(file, { signal: combined })
          : await fetchAdapterFile(artifact, { signal: combined });
        await verify(file, bytes); combined.throwIfAborted();
        await cache.put(file, bytes, { signal: combined }); retained.set(key(file), file);
        return bytes;
      })());
    },
    /** `stage`: `{ index, resolvePlan(manifest) }`, the stage to open; a directory that holds one stage opens for no other.
     * A supplier announces its files on a timer, so a stage assigned right after connecting can ask before the first
     * announcement. `waitForOfferMs` is one wait for the whole source: it starts at the first piece that is neither
     * local nor offered, and is never renewed. With a pinned origin it takes at most half of a piece's time limit. */
    preparePartitionSource(model, { signal, waitForOfferMs = peerGraceMs, stage = null } = {}) { return own((async () => {
      assert(Number.isSafeInteger(waitForOfferMs) && waitForOfferMs >= 0, 'Invalid custody offer wait');
      signal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
      const marked = await readFinishedStage(root, stage);
      const data = await metadata(model, signal), descriptors = new Map(); signal.throwIfAborted();
      const admitted = marked && admitStageRanges(marked, { model, stage, ...stageInputs(data) });
      const wanted = admitted ? null : stageCachePieces({ stage, ...stageInputs(data) });
      if (wanted) await assertCacheRoom({ ...cacheRoom, pieces: wanted });
      const partitionOrigin = resolvePinnedOrigin(model, modelOrigins, originFetch);
      const pieceTimeoutMs = owner ? owner.pieceTimeoutMs(policy.channel.timeoutMs, policy.maxArtifactBytes) : policy.channel.timeoutMs;
      const offerWaitMs = partitionOrigin ? Math.min(waitForOfferMs, Math.floor(pieceTimeoutMs / 2)) : waitForOfferMs;
      let offersUntil = null, announceAt = 0;
      const awaitOffer = async (offered, current) => {
        if (offered()) return;
        offersUntil ??= Date.now() + offerWaitMs;
        while (!offered() && Date.now() < offersUntil) {
          // A supplier answers a requester's first announcement at once; the one made at start can precede the connection.
          if (Date.now() >= announceAt) { exchange.announce(); announceAt = Date.now() + 1000; }
          await pause(Math.min(100, Math.max(1, offersUntil - Date.now())), undefined, { signal: current });
        }
      };
      // Equal content has one identity: in a stage directory it is read where the stage holds it.
      for (const piece of admitted?.pieces ?? data.index.files.flatMap(file => file.pieces.map(piece => ({ ...piece, path: file.path })))) descriptors.set(piece.identity, piece);
      const acquisition = createPieceAcquisition({
        limits: { maxConcurrent: policy.maxPieceAcquisitions, maxQueued: policy.maxQueuedPieceAcquisitions,
          maxPieceBytes: policy.maxArtifactBytes, timeoutMs: pieceTimeoutMs },
        cache: { get: async id => {
          const piece = descriptors.get(id);
          // Existing owner-approved files are reusable custody, not another cache download.
          // createPieceAcquisition verifies these bytes before returning them.
          return await cache.get(pieceFile(piece)) ?? await readLocal(piece.path, { ...piece, signal });
        },
          put: async (id, bytes) => {
            const file = pieceFile(descriptors.get(id)); await cache.put(file, bytes, { signal }); retained.set(key(file), file);
            if (!closed && suppliedModel === model.identity) {
              if (offeredFiles.has(key(file)) || offeredFiles.size < maxOfferedFiles) {
                // Adding a piece must not end the transfers of the others.
                offeredFiles.set(key(file), file); exchange.offer([...offeredFiles.values()], { revoke: false });
              }
            }
          } },
        authorize: async () => !signal.aborted, foregroundIdle: async current => current.throwIfAborted(),
        verify: async (piece, bytes) => bytes.byteLength === piece.size && 'sha256:' + sha256Hex(bytes) === piece.identity,
        sources: piece => [
          { id: 'approved-local-directory', read: async (_, controls) => {
            const bytes = await readLocal(piece.path, { ...piece, signal: controls.signal }); assert(bytes, 'Assigned piece absent locally'); return bytes;
          } },
          { id: 'authorized-custody-peers', read: async (_, controls) => {
            const file = pieceFile(piece);
            if (exchange.has(file)) return exchange.acquire(file, controls);
            const shard = data.manifest.shards.find(row => row.filename === piece.path);
            const whole = shard ? { path: shard.filename, role: 'model-weights', sizeBytes: shard.size, hash: shard.hash, hashAlgorithm: data.manifest.hashAlgorithm }
              : model.source.files.find(file => file.path === piece.path);
            assert(whole, 'Piece is outside pinned model files');
            await awaitOffer(() => exchange.has(whole) || exchange.has(file), controls.signal);
            if (exchange.has(file)) return exchange.acquire(file, controls);
            assert(exchange.has(whole), 'No peer offers the assigned verified piece');
            return exchange.acquire(whole, { ...controls, range: { offset: piece.offset, size: piece.size, identity: piece.identity } });
          } },
          ...(partitionOrigin ? [{ id: partitionOrigin.id, supplier: partitionOrigin.supplier, read: (_, controls) => readPinnedOrigin(partitionOrigin, piece.path,
            { offset: piece.offset, size: piece.size, signal: controls.signal }) }] : [])
        ] });
      // Checked before the acquisition, whose cache and running transfers know a piece by its content alone.
      const acquirePiece = (piece, controls) => { admitted?.assertHeld(piece); return acquisition.acquire(piece, controls); };
      const abort = () => { acquisition.close().catch(() => {}); };
      signal.addEventListener('abort', abort, { once: true });
      let opened;
      try {
        opened = await data.runtime.createVerifiedPieceStorage({ ...data, signal,
          acquire: async (piece, controls) => acquirePiece(piece, controls) });
      } catch (error) {
        signal.removeEventListener('abort', abort);
        try { await acquisition.close(); }
        catch (cleanup) { throw new AggregateError([error, cleanup], 'Native source opening and cleanup failed'); }
        throw error;
      }
      let sourceClosed = false;
      const admittedFile = artifact => {
        assert(!sourceClosed && !closed, 'Partition artifact source is closed');
        return resolvePartitionArtifactSource(model, data.manifest, model.source.files, artifact);
      };
      const artifactStore = Object.freeze({
        async readArtifact(artifact, controls = {}) {
          const file = admittedFile(artifact);
          assert(!data.manifest.shards.some(row => row.filename === file.path), 'Native weights require complete pinned piece ranges');
          return readMetadata(file, AbortSignal.any([signal, controls.signal].filter(Boolean)));
        },
        async readArtifactRange(artifact, offset, size, controls = {}) {
          const file = admittedFile(artifact);
          const piece = data.index.files.find(row => row.path === file.path)?.pieces
            .find(piece => piece.offset === offset && piece.size === size);
          assert(piece, 'Capsule range is not a complete pinned piece');
          return acquirePiece({ ...piece, path: file.path }, {
            ...controls, signal: AbortSignal.any([signal, controls.signal].filter(Boolean)) });
        }
      });
      const source = { manifest: opened.manifest, artifactStore, ...stageRequirements(admitted),
        storage: { ...opened.storage, async close() {
          sourceClosed = true;
          signal.removeEventListener('abort', abort);
          try {
            const settled = await Promise.allSettled([Promise.resolve().then(() => acquisition.close()), Promise.resolve().then(() => opened.storage.close())]);
            const failures = settled.filter(result => result.status === 'rejected').map(result => result.reason);
            if (failures.length) throw new AggregateError(failures, 'Native partition source cleanup failed');
          } finally { sources.delete(source); }
        } }, getReceipt: () => ({ ...opened.getReceipt(), custody: acquisition.getReceipt() }) };
      sources.add(source); return source;
    })()); },
    /** Which of `stages` (`{ index, resolvePlan(manifest), maxGpuBytes }`) this computer cannot hold, as `{ index, reason,
     * missingBytes }`. Sizes only, from the pinned manifest and piece index: no weight is fetched. A directory that already
     * holds a stage, and a layout without an exact assignment, name none; opening decides there. */
    unfitStages(model, { stages, signal }) { return own((async () => {
      signal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
      if (await readStageDirectory(root)) return [];
      const data = stageInputs(await metadata(model, signal, { retainIndex: false })), unfit = [];
      for (const stage of stages) {
        signal.throwIfAborted();
        const pieces = stageCachePieces({ stage, ...data });
        if (!pieces) continue;
        const shortage = await cacheRoomShortage({ ...cacheRoom, pieces })
          ?? gpuRoomShortage({ maxBytes: stage.maxGpuBytes, leastBytes: leastStageGpuBytes({ ...data, plan: stage.resolvePlan(data.manifest).plan, stageIndex: stage.index }) });
        if (shortage) unfit.push({ index: stage.index, ...shortage });
      }
      return unfit;
    })()); },
    /** Completes the model directory for whole-model execution from authorized peers. A complete
     * directory is left untouched. Pieces come from the verified cache or authorized custody peers
     * only; the fill verifies each piece and each assembled file. Until some supplier has
     * delivered, it waits for one; afterwards a piece no connected supplier offers within one
     * channel timeout fails the fill. */
    fillWholeModel(model, { signal, onProgress = () => {} } = {}) { return own((async () => {
      signal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
      if (await wholeModelDirectoryComplete(root, model)) return { complete: true, filled: false };
      const data = await metadata(model, signal);
      const { acquire, readPinned, concurrency } = openFillSources(model, data, { onProgress });
      const result = await fillWholeModelDirectory({ root, model, manifest: data.manifest, index: data.index, signal,
        onProgress: event => onProgress({ ...event, receiverBackpressure: payloadSlots.getStats() }), acquire, concurrency,
        readMetadata: readPinned,
        release: async file => { for (const piece of file.pieces) await cache.remove(pieceFile(piece)); },
        freeBytes });
      return { complete: true, filled: true, ...result, receiverBackpressure: payloadSlots.getStats() };
    })()); },
    /** Fills the model directory with one stage of a split model, and nothing of the other stages. `resolvePlan(manifest)`
     * returns `{ plan, planId }`. Only an empty directory, or one an earlier fill of this same stage began, is used; an
     * owner's existing copy without a stage record, or the Stage 1 builder's, is left as it is and `filled` is false; opening
     * checks the latter. So is a model whose layout has no exact assignment. An unreadable record is refused. */
    fillStageModel(model, { stageIndex, resolvePlan, signal, onProgress = () => {} }) { return own((async () => {
      signal = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
      const descriptor = model.source.files.find(file => file.role === 'model-piece-index');
      const present = await readStageDirectory(root);
      if (present ? present.foreign : !await isUnusedDirectory(root, descriptor)) return { complete: false, filled: false, reason: 'existing-directory' };
      const data = await metadata(model, signal, { retainIndex: false });
      const { acquire, readPinned, concurrency, scratchBytes } = openFillSources(model, data, { onProgress, exactRange: true });
      const { plan, planId } = resolvePlan(data.manifest);
      let result;
      try {
        result = await fillStageModelDirectory({ root, model, ...stageInputs(data), plan, planId, stageIndex, signal, onProgress,
          acquire, concurrency, scratchBytes, freeBytes, cached: piece => cache.get(pieceFile(piece)), release: piece => cache.remove(pieceFile(piece)),
          readMetadata: (file, current) => file.path === 'manifest.json' ? new Uint8Array(data.manifestBytes)
            : file === descriptor ? new Uint8Array(data.indexBytes) : readPinned(file, current) });
      } catch (error) {
        if (error.code !== 'STAGE_ASSIGNMENT_UNSUPPORTED' || present) throw error;
        return { complete: false, filled: false, reason: 'unsupported-layout' };
      }
      // Sharing approved before these files existed offered none of them. One under way may have looked before the record was finished.
      while (result.filled && shareController) await sharing;
      if (result.filled && !closed && (suppliedModel === model.identity || awaitingStage === model.identity)) {
        try { await shareModel(model); }
        catch (error) { if (closed) throw error; onProgress({ phase: 'share-failed', error: error.message }); }
      }
      return result;
    })()); },
    share: (model, approved) => own(shareModel(model, approved)),
    stopSupply() { suppliedModel = null; awaitingStage = null; offeredFiles.clear(); localPieces.clear(); shareController?.abort(new Error('Native file contribution stopped')); exchange.stopSupply(); },
    close() {
      if (closing) return closing;
      const operation = (async () => {
        closed = true; suppliedModel = null; offeredFiles.clear(); localPieces.clear(); lifetime.abort(new Error('Native file host closed')); exchange.stopSupply();
        await Promise.allSettled([...operations]);
        const settled = await Promise.allSettled([...sources].map(source => Promise.resolve().then(() => source.storage.close()))
          .concat([Promise.resolve().then(() => readMappedSource.close()), Promise.resolve().then(() => exchange.close()),
            Promise.resolve().then(() => cache.close()), Promise.resolve().then(() => budget?.close())]));
        const failures = settled.filter(result => result.status === 'rejected').map(result => result.reason);
        if (failures.length) throw new AggregateError(failures, 'Native artifact source cleanup failed');
      })();
      closing = operation;
      operation.catch(() => { if (closing === operation) closing = null; });
      return operation;
    }
  });
}
