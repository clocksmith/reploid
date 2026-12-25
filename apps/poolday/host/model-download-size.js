import policy from '../../../shared/config/chat-files.json' with { type: 'json' };

/** Review all files of the pinned model. A catalog may repeat a shard from its authenticated manifest. */
export function reviewModelDownloadSize(model, manifest) {
  const byPath = new Map();
  let sizeBytes = 0;
  function count(path, size, hash, algorithm) {
    if (!Number.isSafeInteger(size) || size < 0) throw Error('Model download size is unavailable');
    if (path) {
      const prior = byPath.get(path);
      if (prior) {
        if (!['sha256', 'blake3'].includes(algorithm) || !/^[a-f0-9]{64}$/.test(hash)
          || size !== prior.size || hash !== prior.hash || algorithm !== prior.algorithm) {
          throw Error('Conflicting model file descriptors for ' + path);
        }
        return;
      }
      byPath.set(path, { size, hash, algorithm });
    }
    sizeBytes += size;
  }
  for (const file of model.source.files) count(file.path, file.sizeBytes, file.hash, file.hashAlgorithm);
  for (const shard of manifest.shards) count(shard.filename, shard.size, shard.hash, shard.hashAlgorithm ?? manifest.hashAlgorithm);
  // Adapter paths belong to separate artifacts; a common PEFT filename does not make their bytes interchangeable.
  for (const adapter of model.adapters || []) count(null, adapter.artifact?.sizeBytes);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) throw Error('Model download size is unavailable');
  // Only a whole base downloads through createModelAcquisition. Adapter contribution uses its own artifact budgets.
  if (model.partition || model.adapters?.length) return { sizeBytes };
  return { sizeBytes, downloadLimitBytes: policy.maxApprovedModelBytes };
}
