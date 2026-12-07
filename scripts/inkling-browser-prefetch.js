/** Benchmark intervention. Never imported by production code. */
export function prefetchOptions(runtimeConfig, enabled) {
  const previous = runtimeConfig.loading ?? {};
  return { ...runtimeConfig, loading: { ...previous,
    shardCache: { ...previous.shardCache, maxConcurrentLoads: 1, moeMaxEntries: 2, opfsEntries: 2, networkEntries: 2 },
    prefetch: { ...previous.prefetch, enabled: true, layersAhead: 1, maxShards: 1, allowRangeLoaderPrefetch: enabled } } };
}

export function observeRetainedReads(storage, shards) {
  const counts = { fullReads: 0, rangeReads: 0, rangeBytes: 0, streamedReads: 0, streamedBytes: 0,
    fullBytes: 0, peakFullReadBytes: 0, peakConcurrentFullReads: 0, activeFullReads: 0 };
  let activeBytes = 0;
  const methods = {
    async loadShard(index) {
      const bytes = shards[index].size;
      counts.fullReads++;
      counts.fullBytes += bytes;
      counts.activeFullReads++;
      activeBytes += bytes;
      counts.peakConcurrentFullReads = Math.max(counts.peakConcurrentFullReads, counts.activeFullReads);
      counts.peakFullReadBytes = Math.max(counts.peakFullReadBytes, activeBytes);
      try {
        if (counts.activeFullReads > 1 || activeBytes > 64 * 2 ** 20) throw Error('Full-shard read exceeded reserved 64 MiB lane');
        return await storage.loadShard(index);
      } finally { counts.activeFullReads--; activeBytes -= bytes; }
    },
    async loadShardRange(...args) {
      const bytes = await storage.loadShardRange(...args);
      counts.rangeReads++;
      counts.rangeBytes += bytes.byteLength;
      return bytes;
    }
  };
  if (storage.loadShardRangeInto) methods.loadShardRangeInto = async (idx, off, dest) => {
    const count = await storage.loadShardRangeInto(idx, off, dest);
    counts.rangeReads++;
    counts.rangeBytes += dest.byteLength;
    return count;
  };
  if (storage.streamShardRange) methods.streamShardRange = async function* (...args) {
    counts.streamedReads++;
    for await (const bytes of storage.streamShardRange(...args)) {
      counts.streamedBytes += bytes.byteLength;
      yield bytes;
    }
  };
  return { counts, storage: { ...storage, ...methods } };
}

export async function prepareRetainedArm({ model, sourceBase, seed, runtimeRoot, candidate }) {
  const cache = await import(new URL('./storage/model-cache.js', runtimeRoot));
  const { retainedModelSource } = await import('/apps/poolday/host/model-acquisition.js');
  const expected = model.source.files.filter(f => f.role === 'model-shard');
  if (expected.length !== 282 || expected.some(f => f.hashAlgorithm !== 'blake3' || f.sizeBytes > 64 * 2 ** 20))
    throw Error('Shard geometry or integrity algorithm differs from the pinned Inkling study');
  if (seed) {
    const space = await navigator.storage.estimate();
    const size = model.source.files.reduce((n, file) => n + file.sizeBytes, 0);
    if (!Number.isFinite(space.quota) || space.quota - space.usage < size + 2 ** 30) throw Error('Insufficient browser quota for isolated retained-cache trial');
    const seeded = await cache.ensureModelCachedSource(model.id, sourceBase.href.replace(/\/$/, ''), null, { expectedManifestHash: model.identity });
    if (!seeded?.cached) throw Error('Cannot stage verified Inkling files: ' + seeded?.error);
    await seeded.storageContext?.close?.();
  }
  const start = performance.now();
  const source = await retainedModelSource(model, () => Promise.resolve(cache));
  const verifyCachedMs = performance.now() - start;
  if (source?.storageBackend !== 'opfs' || source.cacheState !== 'verified-hit' || source.storageContext.hashesTrusted !== true)
    throw Error('Retained OPFS source did not verify');
  const { storage, counts } = observeRetainedReads(source.storageContext, source.manifest.shards);
  return { source: { ...source, storageContext: storage }, counts, verifyCachedMs,
    runtimeConfig: prefetchOptions(model.loadOptions.runtimeConfig, candidate) };
}
