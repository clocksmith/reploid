/**
 * Loads Doppler's served modules into a page. This is the one browser file that imports them.
 *
 * A page may run another Doppler build (doppler-asset-base.js decides which are accepted) by naming it in
 * REPLOID_DOPPLER_MODULE_URL, REPLOID_DOPPLER_STORAGE_MODULE_URL and REPLOID_DOPPLER_KERNEL_BASE_URL, read at each
 * load. Doppler reads __DOPPLER_KERNEL_BASE_PATH__ once, when its first module is evaluated, so every loader that can
 * be first sets it. The partition, model directory and training modules always come from the pinned build, and
 * partitions therefore use its shaders.
 */
import { DOPPLER_KERNEL_BASE_URL, DOPPLER_MODULE_URL, DOPPLER_PARTITIONS_MODULE_URL, DOPPLER_STORAGE_TOOLING_URL,
  DOPPLER_TOOLING_URL, DOPPLER_TRAINING_URL, selectDopplerBrowserAssets } from '../config/doppler-local-models.js';

/**
 * Applies the page's dopplerBase parameter and saved base (doppler-asset-base.js) to `target`, the page's window, for
 * every loader here. Called once by a page before its application loads (page.js).
 */
export function chooseDopplerPageBuild({ pageUrl = globalThis.location.href, openStorage = () => globalThis.localStorage, target = globalThis } = {}) {
  const assets = selectDopplerBrowserAssets({ pageUrl, openStorage });
  Object.assign(target, { DOPPLER_BASE_URL: assets.baseUrl, REPLOID_DOPPLER_MODULE_URL: assets.moduleUrl,
    REPLOID_DOPPLER_KERNEL_BASE_URL: assets.kernelBaseUrl, REPLOID_DOPPLER_STORAGE_MODULE_URL: assets.storageModuleUrl,
    __DOPPLER_KERNEL_BASE_PATH__: assets.kernelBaseUrl });
  return assets;
}

const absolute = (path, base = globalThis.location.href) => new URL(path, base).href;
const moduleUrl = () => globalThis.REPLOID_DOPPLER_MODULE_URL || DOPPLER_MODULE_URL;
const setKernelBase = url => { globalThis.__DOPPLER_KERNEL_BASE_PATH__ = String(url).replace(/\/+$/, ''); };

/** The module that opens whole models. */
export async function loadDopplerModule() {
  const url = moduleUrl();
  setKernelBase(globalThis.REPLOID_DOPPLER_KERNEL_BASE_URL || DOPPLER_KERNEL_BASE_URL);
  try {
    return await import(url);
  } catch (cause) {
    throw new Error(`Doppler import failed at ${url}. Inspect the first failed module request.`, { cause });
  }
}

/** True when this site serves the Doppler module the page would load. */
export async function isDopplerServed() {
  const response = await fetch(moduleUrl(), { method: 'GET', cache: 'no-store' }).catch(() => null);
  return Boolean(response?.ok);
}

export function loadDopplerPartitions() {
  setKernelBase(DOPPLER_KERNEL_BASE_URL);
  return import(DOPPLER_PARTITIONS_MODULE_URL);
}

export const loadPinnedDopplerModule = () => import(DOPPLER_MODULE_URL);
export const loadDopplerTraining = () => import(DOPPLER_TRAINING_URL);
export const loadDopplerStorage = () => import(globalThis.REPLOID_DOPPLER_STORAGE_MODULE_URL || DOPPLER_STORAGE_TOOLING_URL);
/** A module of the running build that Doppler does not export, by its path beside the main module. */
export const loadDopplerInternal = path => import(absolute(path, absolute(moduleUrl())));

export function loadDopplerTooling() {
  const base = String(globalThis.DOPPLER_BASE_URL || '').replace(/\/$/, '');
  return import(base ? `${base}/src/tooling-exports.browser.js` : DOPPLER_TOOLING_URL);
}

/** True unless the page runs another Doppler build, whose stored files may be laid out differently. */
export function usesPinnedFiles() {
  const override = globalThis.REPLOID_DOPPLER_MODULE_URL;
  return !override || absolute(override) === absolute(DOPPLER_MODULE_URL);
}

/** The stored directory of a model downloaded by the pinned build, opened read-only. */
export async function openModelDirectory(modelId) {
  const { createOpfsStore } = await import(DOPPLER_STORAGE_TOOLING_URL);
  const { getRuntimeConfig } = await import(absolute('runtime.js', absolute(DOPPLER_STORAGE_TOOLING_URL)));
  const { opfsPath, storage } = getRuntimeConfig().loading;
  const store = createOpfsStore({ opfsRootDir: opfsPath.opfsRootDir, useSyncAccessHandle: false,
    maxConcurrentHandles: storage.backend.opfs.maxConcurrentHandles });
  try { return await store.openModel(modelId, { create: false }); } finally { await store.close(); }
}

/** `Map<modelId, { sizeBytes, gpuBytes }>` as the pinned release records them; either may be null. */
export async function readModelSizes({ signal } = {}) {
  const response = await fetch(absolute('config/quickstart-registry.json', absolute(DOPPLER_MODULE_URL)), { signal });
  if (!response.ok) throw new Error(`Model sizes are unavailable (HTTP ${response.status})`);
  return new Map((await response.json()).models.map(row => [row.modelId,
    { sizeBytes: row.sizeBytes ?? null, gpuBytes: row.quickstartRequirements?.vramRequiredBytes ?? null }]));
}
