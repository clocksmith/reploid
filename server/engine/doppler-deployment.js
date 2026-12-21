/**
 * The engine's answer to a composer's question: which of the deployment settings that tell a hosted page where Doppler is
 * served does this environment give? Names only; it reads no value out and loads nothing.
 */
/** The deployment settings that say where a hosted page loads the build from, each after its older POOL_ name. */
export const DOPPLER_DEPLOYMENT_SETTINGS = Object.freeze({
  dopplerModule: Object.freeze(['REPLOID_DOPPLER_MODULE_URL', 'POOL_DOPPLER_MODULE_URL']),
  dopplerStorageModule: Object.freeze(['REPLOID_DOPPLER_STORAGE_MODULE_URL', 'POOL_DOPPLER_STORAGE_MODULE_URL']),
  dopplerKernelBase: Object.freeze(['REPLOID_DOPPLER_KERNEL_BASE_URL', 'POOL_DOPPLER_KERNEL_BASE_URL'])
});

/** Which of those settings `env` gives a value, by name; a blank or a `<required-…>` placeholder is missing. Reads no value. */
export function dopplerDeploymentSettings(env = {}) {
  const present = name => { const value = String(env[name] ?? '').trim(); return Boolean(value) && !value.startsWith('<required-'); };
  return Object.freeze(Object.fromEntries(Object.entries(DOPPLER_DEPLOYMENT_SETTINGS).map(([setting, names]) => [setting, names.some(present)])));
}
