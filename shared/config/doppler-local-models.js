/**
 * @fileoverview Reploid local Doppler model contract.
 */
import chatModels from './chat-models.json' with { type: 'json' };
import dopplerPackage from './doppler-package.json' with { type: 'json' };
import { DOPPLER_BROWSER_RELEASE_BASE_URL } from './doppler-asset-base.js';

export const DOPPLER_PACKAGE_NAME = dopplerPackage.name;
export const DOPPLER_PACKAGE_VERSION = dopplerPackage.version;
// Browser generation and partitions consume the same integrity-pinned package.
export const DOPPLER_BROWSER_RUNTIME_VERSION = dopplerPackage.version;
export const DOPPLER_PACKAGE_SPEC = dopplerPackage.spec;
export const DOPPLER_PACKAGE_TARBALL_URL = dopplerPackage.resolved;
export const DOPPLER_PACKAGE_INTEGRITY = dopplerPackage.integrity;
export const DOPPLER_BROWSER_RELEASE_REF =
  `${DOPPLER_PACKAGE_NAME}@${DOPPLER_BROWSER_RUNTIME_VERSION}`;
export const DOPPLER_MODULE_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/index.js`;
export const DOPPLER_TRAINING_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/training-browser.js`;
export const DOPPLER_PARTITIONS_MODULE_URL = `/vendor/doppler/${dopplerPackage.version}/src/partitions.js`;
export const DOPPLER_KERNEL_BASE_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/gpu/kernels`;
export const DOPPLER_TOOLING_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/tooling-exports.browser.js`;
export const DOPPLER_STORAGE_TOOLING_URL =
  `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/tooling-exports/storage.js`;

// The rule for where a page may load Doppler from has one owner, next to this catalog.
export { acceptedDopplerBaseParameter, readStoredDopplerBase, resolveDopplerBrowserAssets,
  selectDopplerBrowserAssets } from './doppler-asset-base.js';

export const DEFAULT_DOPPLER_MODEL_ID = 'qwen-3-5-2b-q4k-ef16-af32';

export const LOCAL_DOPPLER_MODELS = Object.freeze(chatModels.map(model => Object.freeze({
  ...model, adapters: Object.freeze(model.adapters),
  packageName: DOPPLER_PACKAGE_NAME, packageVersion: DOPPLER_BROWSER_RUNTIME_VERSION
})));

export function getLocalDopplerModel(modelId) {
  const id = String(modelId || '').trim();
  if (!id) return null;
  return LOCAL_DOPPLER_MODELS.find((model) => model.id === id) || null;
}

/**
 * One catalog model is the pair (id, identity). A reissue keeps an id and changes the identity, so a lookup
 * that must land on the exact pinned artifact compares both.
 */
export const sameCatalogModel = (a, b) => Boolean(a && b) && a.id === b.id && a.identity === b.identity;
export const findCatalogModel = (model, models = LOCAL_DOPPLER_MODELS) => models.find(item => sameCatalogModel(item, model)) ?? null;

export function getDefaultLocalDopplerModel() {
  return getLocalDopplerModel(DEFAULT_DOPPLER_MODEL_ID) || LOCAL_DOPPLER_MODELS[0] || null;
}

export function buildLocalDopplerModelConfig(modelId) {
  const model = getLocalDopplerModel(modelId);
  if (!model) return null;
  return {
    id: model.id,
    name: model.name,
    identity: model.identity,
    provider: model.provider,
    hostType: 'browser-local',
    packageName: model.packageName,
    packageVersion: model.packageVersion
  };
}

export function buildDefaultLocalDopplerModelConfig() {
  const model = getDefaultLocalDopplerModel();
  return model ? buildLocalDopplerModelConfig(model.id) : null;
}
