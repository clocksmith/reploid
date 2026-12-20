/**
 * The browser tab's Doppler adapter: where the page's library calls meet the pinned Doppler files this site serves.
 * Whole models still open through shared/infrastructure/doppler-runtime-service.js, so this adapter does not declare them.
 *
 * A page may name another Doppler build (doppler-asset-base.js decides which are accepted) in
 * REPLOID_DOPPLER_MODULE_URL and REPLOID_DOPPLER_STORAGE_MODULE_URL. Both are read at each load.
 */
import { DOPPLER_KERNEL_BASE_URL, DOPPLER_MODULE_URL, DOPPLER_PARTITIONS_MODULE_URL, DOPPLER_STORAGE_TOOLING_URL,
  DOPPLER_TRAINING_URL } from '../config/doppler-local-models.js';
import { defineEngine } from '../vendor/reploid/engine/index.js';

const absolute = (path, base = globalThis.location.href) => new URL(path, base).href;
const besideModule = path => absolute(path, absolute(globalThis.REPLOID_DOPPLER_MODULE_URL || DOPPLER_MODULE_URL));

const modelDirectory = Object.freeze({
  /** True unless the page runs another Doppler build, whose stored files may be laid out differently. */
  usesPinnedFiles() {
    const override = globalThis.REPLOID_DOPPLER_MODULE_URL;
    return !override || absolute(override) === absolute(DOPPLER_MODULE_URL);
  },
  /** The stored directory of a model downloaded by the pinned build, opened read-only. */
  async openModelDirectory(modelId) {
    const { createOpfsStore } = await import(DOPPLER_STORAGE_TOOLING_URL);
    const { getRuntimeConfig } = await import(absolute('runtime.js', absolute(DOPPLER_STORAGE_TOOLING_URL)));
    const { opfsPath, storage } = getRuntimeConfig().loading;
    const store = createOpfsStore({ opfsRootDir: opfsPath.opfsRootDir, useSyncAccessHandle: false,
      maxConcurrentHandles: storage.backend.opfs.maxConcurrentHandles });
    try { return await store.openModel(modelId, { create: false }); } finally { await store.close(); }
  }
});

const modelSizes = Object.freeze({
  /** `Map<modelId, { sizeBytes, gpuBytes }>` as the pinned release records them; either may be null. */
  async readModelSizes({ signal } = {}) {
    const response = await fetch(absolute('config/quickstart-registry.json', absolute(DOPPLER_MODULE_URL)), { signal });
    if (!response.ok) throw new Error(`Model sizes are unavailable (HTTP ${response.status})`);
    return new Map((await response.json()).models.map(row => [row.modelId,
      { sizeBytes: row.sizeBytes ?? null, gpuBytes: row.quickstartRequirements?.vramRequiredBytes ?? null }]));
  }
});

export const dopplerBrowserEngine = defineEngine({
  name: 'dopplerx',
  capabilities: {
    split() {
      // Doppler's shader cache reads this before its first GPU program.
      globalThis.__DOPPLER_KERNEL_BASE_PATH__ = DOPPLER_KERNEL_BASE_URL;
      return import(DOPPLER_PARTITIONS_MODULE_URL);
    },
    memory: () => import(DOPPLER_PARTITIONS_MODULE_URL),
    pieces: () => import(DOPPLER_PARTITIONS_MODULE_URL),
    signed: () => import(DOPPLER_MODULE_URL),
    modelStore: () => import(globalThis.REPLOID_DOPPLER_STORAGE_MODULE_URL || DOPPLER_STORAGE_TOOLING_URL),
    modelCache: () => import(besideModule('./storage/model-cache.js')),
    modelFiles: () => import(besideModule('./storage/artifact-storage-context.js')),
    modelDirectory: async () => modelDirectory,
    modelSizes: async () => modelSizes,
    training: () => import(DOPPLER_TRAINING_URL)
  }
});
