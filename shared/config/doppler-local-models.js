/**
 * @fileoverview Reploid local Doppler model contract.
 */
import chatModels from './chat-models.json' with { type: 'json' };
import dopplerPackage from './doppler-package.json' with { type: 'json' };

export const DOPPLER_PACKAGE_NAME = dopplerPackage.name;
export const DOPPLER_PACKAGE_VERSION = dopplerPackage.version;
// Browser generation and partitions consume the same integrity-pinned package.
export const DOPPLER_BROWSER_RUNTIME_VERSION = dopplerPackage.version;
export const DOPPLER_PACKAGE_SPEC = dopplerPackage.spec;
export const DOPPLER_PACKAGE_INTEGRITY = dopplerPackage.integrity;
export const DOPPLER_BROWSER_RELEASE_REF =
  `${DOPPLER_PACKAGE_NAME}@${DOPPLER_BROWSER_RUNTIME_VERSION}`;
// Where the build is served is the engine adapter's (shared/engine/doppler-urls.js). Eleven modules of an image saved from
// reploid@0.2.14 still import these six from here by name, among them self/providers/doppler-reploid.js,
// self/infrastructure/doppler-runtime-service.js and self/host/work-partitions.js.
export { DOPPLER_KERNEL_BASE_URL, DOPPLER_MODULE_URL, DOPPLER_PARTITIONS_MODULE_URL, DOPPLER_STORAGE_TOOLING_URL, DOPPLER_TOOLING_URL,
  DOPPLER_TRAINING_URL } from '../engine/doppler-urls.js';
export { acceptedDopplerBaseParameter, readStoredDopplerBase, resolveDopplerBrowserAssets,
  selectDopplerBrowserAssets } from '../engine/doppler-asset-base.js';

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
