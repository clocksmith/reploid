/**
 * @fileoverview The old path of the engine's address rule (shared/engine/doppler-asset-base.js), kept because an X image
 * saved before the move still imports it from here: the service worker serves this path from the network, not the image.
 */
export { DOPPLER_BROWSER_RELEASE_BASE_URL, acceptedDopplerBaseParameter, readStoredDopplerBase, resolveDopplerBrowserAssets,
  selectDopplerBrowserAssets } from '../engine/doppler-asset-base.js';
