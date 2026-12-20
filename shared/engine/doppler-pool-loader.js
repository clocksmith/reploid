/**
 * Loads Doppler for the pool runtime, which also accepts a module object, a list of modules to try, and the
 * deployment's configured URLs.
 */
import { BROWSER_RUNTIME_CONFIG } from '../pool/config.js';
import { createDopplerModuleLoader } from '../vendor/reploid/adapters/doppler.js';

const PACKAGE_NAMES = Object.freeze([
  '@simulatte/doppler',
  'dopplerx'
]);

const configuredDopplerModuleCandidates = () => {
  const candidates = [];
  if (globalThis.REPLOID_DOPPLER_MODULE) candidates.push(globalThis.REPLOID_DOPPLER_MODULE);
  const configured = globalThis.REPLOID_DOPPLER_MODULE_URLS || globalThis.REPLOID_DOPPLER_MODULE_URL;
  if (Array.isArray(configured)) candidates.push(...configured);
  else if (configured) candidates.push(configured);
  if (BROWSER_RUNTIME_CONFIG.dopplerModuleUrl) candidates.push(BROWSER_RUNTIME_CONFIG.dopplerModuleUrl);
  candidates.push(...PACKAGE_NAMES);
  return candidates;
};

const configuredDopplerKernelBaseUrl = () => (
  globalThis.REPLOID_DOPPLER_KERNEL_BASE_URL
  || BROWSER_RUNTIME_CONFIG.dopplerKernelBaseUrl
  || ''
);

const configuredDopplerStorageModule = () => (
  globalThis.REPLOID_DOPPLER_STORAGE_MODULE
  || globalThis.REPLOID_DOPPLER_STORAGE_MODULE_URL
  || BROWSER_RUNTIME_CONFIG.dopplerStorageModuleUrl
  || null
);

const ensureDopplerKernelBasePath = () => {
  const kernelBaseUrl = String(configuredDopplerKernelBaseUrl() || '').trim();
  if (!kernelBaseUrl) {
    throw new Error('Doppler kernel base URL is required for browser module loading');
  }
  globalThis.__DOPPLER_KERNEL_BASE_PATH__ = kernelBaseUrl.replace(/\/+$/, '');
};

const disableNodeQuickstartCacheForBrowser = () => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const current = globalThis.process;
  if (current && typeof current === 'object') {
    current.env = {
      ...(current.env || {}),
      DOPPLER_QUICKSTART_CACHE: 'false'
    };
    return;
  }
  globalThis.process = {
    env: {
      DOPPLER_QUICKSTART_CACHE: 'false'
    }
  };
};

const importDopplerCandidate = async (candidate) => {
  if (candidate && typeof candidate === 'object') return candidate;
  const specifier = String(candidate || '').trim();
  if (!specifier) throw new Error('empty Doppler module specifier');
  disableNodeQuickstartCacheForBrowser();
  return import(specifier);
};

/** One page-wide loader. `reset` is for tests. */
export function createPoolDopplerLoader() {
  let storageModulePromise = null;
  const dopplerModules = createDopplerModuleLoader({
    candidates: configuredDopplerModuleCandidates,
    importModule: importDopplerCandidate,
    prepare: ensureDopplerKernelBasePath,
    fallback: () => globalThis.Doppler || globalThis.doppler || globalThis.dopplerGpu,
    injectedLabel: 'globalThis.REPLOID_DOPPLER_MODULE',
    unavailableMessage: 'Unable to load public Doppler module. Configure window.REPLOID_DOPPLER_MODULE_URL or window.REPLOID_DOPPLER_MODULE.'
  });
  const loadStorage = async () => {
    const configured = configuredDopplerStorageModule();
    if (configured && typeof configured === 'object') return configured;
    const specifier = String(configured || '').trim();
    if (!specifier) throw new Error('Doppler public storage module URL is required for OPFS verification');
    if (!storageModulePromise) {
      storageModulePromise = importDopplerCandidate(specifier).catch((error) => {
        storageModulePromise = null;
        throw error;
      });
    }
    return storageModulePromise;
  };
  return Object.freeze({ loadModule: () => dopplerModules.load(), loadStorage,
    reset() { dopplerModules.reset(); storageModulePromise = null; } });
}
