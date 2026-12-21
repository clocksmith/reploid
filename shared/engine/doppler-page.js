/**
 * Chooses the Doppler build a page runs before its application loads. It imports only the address rules
 * (doppler-asset-base.js), so the page fetches nothing else first. The loaders in doppler-loader.js read what it sets.
 */
import { readStoredDopplerBase, resolveDopplerBrowserAssets, selectDopplerBrowserAssets } from './doppler-asset-base.js';

export { acceptedDopplerBaseParameter } from './doppler-asset-base.js';

/** Applies the page's dopplerBase parameter and saved base to `target`, the page's window. */
export function chooseDopplerPageBuild({ pageUrl = globalThis.location.href, openStorage = () => globalThis.localStorage, target = globalThis } = {}) {
  const assets = selectDopplerBrowserAssets({ pageUrl, openStorage });
  Object.assign(target, { DOPPLER_BASE_URL: assets.baseUrl, REPLOID_DOPPLER_MODULE_URL: assets.moduleUrl,
    REPLOID_DOPPLER_KERNEL_BASE_URL: assets.kernelBaseUrl, REPLOID_DOPPLER_STORAGE_MODULE_URL: assets.storageModuleUrl,
    __DOPPLER_KERNEL_BASE_PATH__: assets.kernelBaseUrl });
  return assets;
}

/** The base of the build this page chose with chooseDopplerPageBuild, or, before that, the one its saved base names. */
export function dopplerPageBase({ pageUrl = globalThis.location.href, openStorage = () => globalThis.localStorage, target = globalThis } = {}) {
  return resolveDopplerBrowserAssets({ pageUrl, explicitBase: target.DOPPLER_BASE_URL,
    storedBase: readStoredDopplerBase({ pageUrl, openStorage }) }).baseUrl;
}
