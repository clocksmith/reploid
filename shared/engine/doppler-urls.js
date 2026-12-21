/**
 * Where the pinned Doppler build is served, for the engine adapters and the tools that check a deployment. A leaf with no
 * effects: the model catalog in shared/config/doppler-local-models.js names models, not addresses.
 */
import dopplerPackage from '../config/doppler-package.json' with { type: 'json' };
import { DOPPLER_BROWSER_RELEASE_BASE_URL } from './doppler-asset-base.js';

export const DOPPLER_PACKAGE_TARBALL_URL = dopplerPackage.resolved;
export const DOPPLER_MODULE_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/index.js`;
export const DOPPLER_TRAINING_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/training-browser.js`;
export const DOPPLER_PARTITIONS_MODULE_URL = `/vendor/doppler/${dopplerPackage.version}/src/partitions.js`;
export const DOPPLER_KERNEL_BASE_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/gpu/kernels`;
export const DOPPLER_TOOLING_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/tooling-exports.browser.js`;
export const DOPPLER_STORAGE_TOOLING_URL = `${DOPPLER_BROWSER_RELEASE_BASE_URL}/src/tooling-exports/storage.js`;
