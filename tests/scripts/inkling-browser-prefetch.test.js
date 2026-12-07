import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createHttpArtifactStorageContext } from '../../shared/vendor/doppler/0.2.10/src/storage/artifact-storage-context.js';
import { computeHash } from '../../shared/vendor/doppler/0.2.10/src/storage/shards/integrity.js';
import { DopplerLoader } from '../../shared/vendor/doppler/0.2.10/src/loader/doppler-loader.js';
import { ShardCache } from '../../shared/vendor/doppler/0.2.10/src/loader/shard-cache.js';
import { observeRetainedReads, prefetchOptions } from '../../scripts/inkling-browser-prefetch.js';

const dir = new URL('../../shared/config/model-manifests/', import.meta.url);
const pinned = JSON.parse(await readFile(new URL('ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17.json', dir)));

test('on the shipped BLAKE3 path, one prefetched shard replaces HTTP range reads and preserves exact bytes', async t => {
  assert.equal(pinned.hashAlgorithm, 'blake3');
  assert.equal(pinned.shards.length, 282);
  // One deliberately small shard straddles Doppler's 4 MiB verification block.
  const bytes = Uint8Array.from({ length: 4 * 2 ** 20 + 40 }, (_, i) => i % 251);
  const expected = await computeHash(bytes, pinned.hashAlgorithm);
  const manifest = { ...pinned, shards: [{ ...pinned.shards[0], size: bytes.length, hash: expected }] };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://inkling.invalid/' + manifest.shards[0].filename);
    const [, a, b] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    requests.push([Number(a), Number(b)]);
    return new Response(bytes.slice(Number(a), Number(b) + 1), { status: 206 });
  });
  async function exercise(candidate) {
    const { prefetch, shardCache } = prefetchOptions({}, candidate).loading;
    const context = createHttpArtifactStorageContext('https://inkling.invalid', manifest, { verifyHashes: true });
    const { storage, counts } = observeRetainedReads(context, manifest.shards);
    const cache = new ShardCache({ manifest, maxEntries: 2, maxConcurrentLoads: shardCache.maxConcurrentLoads, verifyHashes: true,
      customLoader: storage.loadShard, customRangeLoader: storage.loadShardRange });
    let pending;
    const loader = { _loadingConfig: { prefetch }, shardCache: cache, manifest, _layerShardMap: new Map([[1, new Set([0])]]),
      _getLoadShard: () => (index, options) => (pending = cache.load(index, options)) };
    const first = requests.length;
    DopplerLoader.prototype._prefetchLayerShards.call(loader, 0);
    await pending;
    assert.deepEqual(new Uint8Array(await cache.loadRange(0, 7, 10)), bytes.slice(7, 17));
    assert.deepEqual(new Uint8Array(await cache.loadRange(0, 81, 13)), bytes.slice(81, 94));
    return { requests: requests.slice(first), counts };
  }
  const base = await exercise(false);
  assert.deepEqual(base.requests, [[0, 4 * 2 ** 20 - 1], [4 * 2 ** 20, bytes.length - 1], [7, 16], [81, 93]]);
  assert.equal(base.counts.fullReads, 0);
  const candidate = await exercise(true);
  assert.deepEqual(candidate.requests, [[0, bytes.length - 1]]);
  assert.equal(candidate.counts.peakConcurrentFullReads, 1);
  assert.equal(candidate.counts.peakFullReadBytes, bytes.length);
  bytes[0] ^= 1;
  await assert.rejects(exercise(false), /hash mismatch/);
  await assert.rejects(exercise(true), /hash mismatch/);
});

test('controlled seed of 284 pinned fixture files opens through the unchanged Doppler OPFS cache and rejects altered bytes', async t => {
  const { createHash } = await import('node:crypto');
  const { browserModelStorage } = await import('../fixtures/browser-model-storage.js');
  const { createOpfsStore, loadPersistentModelSource } = await import('dopplerx/tooling/storage');
  const { getRuntimeConfig } = await import('dopplerx/tooling/runtime');
  const { retainedModelSource } = await import('../../apps/poolday/host/model-acquisition.js');
  const { seedOpfsFiles } = await import('../../scripts/inkling-browser-prefetch.js');
  const { navigator: mock } = browserModelStorage({ quota: 10 * 2 ** 30 });
  t.mock.getter(globalThis, 'navigator', () => mock);
  const config = getRuntimeConfig().loading;
  const store = () => createOpfsStore({ opfsRootDir: config.opfsPath.opfsRootDir, useSyncAccessHandle: false,
    maxConcurrentHandles: config.storage.backend.opfs.maxConcurrentHandles });
  const files = [], bytes = new Map();
  const sha = data => createHash('sha256').update(data).digest('hex');
  const add = (path, role, data, hash, hashAlgorithm) => {
    bytes.set(path, data);
    files.push({ path, role, sizeBytes: data.byteLength, hash, hashAlgorithm });
  };
  // Preserve the actual filenames and executable manifest structure but make a distinct, tiny checkpoint.
  const manifest = structuredClone(pinned);
  manifest.tensors = {};
  manifest.inference.normalization.postAttentionNorm = false;
  for (const shard of manifest.shards) {
    const data = Uint8Array.of(shard.index % 256, Math.floor(shard.index / 256));
    shard.hash = await computeHash(data, 'blake3');
    shard.size = data.byteLength;
    shard.offset = shard.index * data.byteLength;
    add(shard.filename, 'model-shard', data, shard.hash, 'blake3');
  }
  manifest.totalSize = manifest.shards.length * 2;
  const encode = text => new TextEncoder().encode(text);
  const meta = encode(JSON.stringify(manifest)), tokenizer = encode('{"model":"fixture"}');
  add('tokenizer.json', 'tokenizer', tokenizer, sha(tokenizer), 'sha256');
  add('manifest.json', 'model-manifest', meta, sha(meta), 'sha256');
  const model = { id: manifest.modelId, identity: 'sha256:' + sha(meta), source: { files } };
  const read = file => bytes.get(file.path);
  const summary = await seedOpfsFiles(store(), model, read);
  assert.equal(summary.filesWritten, 284);
  assert.equal(summary.bytesWritten, [...bytes.values()].reduce((sum, row) => sum + row.byteLength, 0));
  const open = () => retainedModelSource(model, async () => ({ loadPersistentModelSource }), { verification: 'doppler' });
  const source = await open();
  assert.equal(source?.manifestHash, sha(meta));
  assert.equal(source.cacheState, 'verified-hit');
  assert.deepEqual(await source.storageContext.loadTokenizerJson(), { model: 'fixture' });
  assert.deepEqual(new Uint8Array(await source.storageContext.loadShard(281)), bytes.get('shard_00281.bin'));
  await source.storageContext.close();
  await assert.rejects(seedOpfsFiles(store(), model, read), /empty model directory/);
  const damage = store();
  await damage.openModel(model.id, { create: false });
  await damage.writeFile('shard_00281.bin', Uint8Array.of(0, 0));
  await damage.close();
  assert.equal(await open(), null);
});

test('a genuine quota failure stops controlled staging before the manifest is published', async () => {
  const { seedOpfsFiles } = await import('../../scripts/inkling-browser-prefetch.js');
  const writes = [];
  let closed = false;
  const files = [{ role: 'model-manifest', path: 'manifest.json', sizeBytes: 1, hash: 'pin' },
    { role: 'model-shard', path: 'shard_00000.bin', sizeBytes: 1 }];
  const err = new DOMException('quota exceeded', 'QuotaExceededError');
  const store = { listModels: async () => [], openModel: async () => {}, close: () => { closed = true; },
    writeFile: async path => { writes.push(path); throw err; } };
  await assert.rejects(seedOpfsFiles(store, { id: 'fixture', identity: 'sha256:pin', source: { files } }, () => Uint8Array.of(1)), e => e === err);
  assert.deepEqual(writes, ['shard_00000.bin']);
  assert.equal(closed, true);
});
