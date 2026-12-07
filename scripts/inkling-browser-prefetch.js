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

// Stage an already verified checkpoint as a retained cache in a fresh, private benchmark profile.
export async function seedOpfsFiles(store, model, readBytes) {
  const files = model.source.files.filter(file => ['model-shard', 'tokenizer', 'model-manifest'].includes(file.role));
  const manifest = files.find(file => file.role === 'model-manifest');
  if (!manifest || 'sha256:' + manifest.hash !== model.identity) throw Error('Unpinned seed manifest');
  let bytesWritten = 0;
  try {
    if ((await store.listModels()).includes(model.id)) throw Error('Controlled seed requires an empty model directory');
    await store.openModel(model.id, { create: true });
    // Loading discovers the manifest only after every data file is completely written.
    for (const file of [...files.filter(f => f !== manifest), manifest]) {
      if (!/^[\w.-]+$/.test(file.path) || ['.', '..'].includes(file.path) || file.sizeBytes > 64 * 2 ** 20) throw Error('Invalid seed file');
      const bytes = await readBytes(file);
      if (bytes.byteLength !== file.sizeBytes) throw Error('Wrong staging byte count: ' + file.path);
      await store.writeFile(file.path, bytes);
      if (await store.getFileSize(file.path) !== file.sizeBytes) throw Error('Incomplete OPFS write: ' + file.path);
      bytesWritten += bytes.byteLength;
    }
    return { filesWritten: files.length, bytesWritten };
  } finally { await store.close(); }
}

async function stageVerifiedFiles(model, runtimeRoot, sourceBase) {
  const { createOpfsStore } = await import(new URL('./tooling-exports/storage.js', runtimeRoot));
  const { getRuntimeConfig } = await import(new URL('./tooling-exports/runtime.js', runtimeRoot));
  const { opfsPath, storage } = getRuntimeConfig().loading;
  const store = createOpfsStore({ opfsRootDir: opfsPath.opfsRootDir, useSyncAccessHandle: false,
    maxConcurrentHandles: storage.backend.opfs.maxConcurrentHandles });
  if (sourceBase.origin !== globalThis.location.origin) throw Error('Controlled seed requires the local qualification origin');
  return seedOpfsFiles(store, model, async file => {
    const response = await fetch(new URL(file.path, sourceBase), { cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw Error('Could not stage verified input: ' + file.path + ' (' + response.status + ')');
    return response.arrayBuffer();
  });
}

export async function prepareRetainedArm({ model, sourceBase, seed, runtimeRoot, candidate, intervention, quota, seedMode = 'product-download', pipeline = false, concurrency }) {
  const cache = await import(new URL('./storage/model-cache.js', runtimeRoot));
  const { retainedModelSource } = await import('/apps/poolday/host/model-acquisition.js');
  const expected = model.source.files.filter(f => f.role === 'model-shard');
  if (expected.length !== 282 || expected.some(f => f.hashAlgorithm !== 'blake3' || f.sizeBytes > 64 * 2 ** 20))
    throw Error('Shard geometry or integrity algorithm differs from the pinned Inkling study');
  let seededFiles;
  if (seed) {
    const space = quota ?? await navigator.storage.estimate();
    const size = model.source.files.reduce((n, file) => n + file.sizeBytes, 0);
    if (!Number.isFinite(space.quota) || space.quota - space.usage < size + 2 ** 30) throw Error('Insufficient browser quota for isolated retained-cache trial');
    if (seedMode === 'verified-files') seededFiles = await stageVerifiedFiles(model, runtimeRoot, sourceBase);
    else {
      const seeded = await cache.ensureModelCachedSource(model.id, sourceBase.href.replace(/\/$/, ''), null, { expectedManifestHash: model.identity });
      if (!seeded?.cached) throw Error('Cannot stage verified Inkling files: ' + seeded?.error);
      await seeded.storageContext?.close?.();
    }
  }
  await globalThis.recordObservation?.({ event: 'retained-cache-seeded', seedMode, ...seededFiles, arm: candidate ? 'candidate' : 'base' });
  const start = performance.now();
  const verifierCandidate = intervention === 'wasm-verification' && candidate;
  const source = await retainedModelSource(model, () => Promise.resolve(cache), { verification: verifierCandidate ? 'wasm-workers' : 'doppler', pipeline: verifierCandidate && pipeline, concurrency });
  if (verifierCandidate && source?.verification?.method !== 'blake3-wasm-workers') throw Error('Candidate fell back to stock verification');
  const verifyCachedMs = performance.now() - start;
  if (source?.storageBackend !== 'opfs' || source.cacheState !== 'verified-hit' || source.storageContext.hashesTrusted !== true)
    throw Error('Retained OPFS source did not verify');
  const { storage, counts } = observeRetainedReads(source.storageContext, source.manifest.shards);
  return { source: { ...source, storageContext: storage }, counts, verifyCachedMs,
    runtimeConfig: intervention === 'shard-prefetch' ? prefetchOptions(model.loadOptions.runtimeConfig, candidate) : model.loadOptions.runtimeConfig };
}
