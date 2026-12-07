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
