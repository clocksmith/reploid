/** What the person chose for this browser on the network: where each choice is saved, and its value until they choose.
 * The browser tab host obeys these on every surface; a product adds its own wording (apps/poolday/config/web-settings.js). */
const choice = (storageKey, defaultValue) => Object.freeze({ storageKey, defaultValue });
export const NETWORK_CHOICES = Object.freeze({
  publicNetwork: choice('REPLOID_NETWORK_ENABLED_V2', true),
  answerRequests: choice('REPLOID_PRODUCER_COMPUTE_CHOICE', true),
  shareModelFiles: choice('REPLOID_PRODUCER_FILES_CHOICE', true),
  earnServiceCredits: choice('REPLOID_FLEET_BROWSER_EARNING_V1', false),
  helpPeersConnect: choice('REPLOID_INTRODUCTIONS_ENABLED', true)
});

/** A saved choice. One that cannot be read, or is neither 'true' nor 'false', is off until the person chooses again. */
export function readNetworkChoice(storage, { storageKey, defaultValue }) {
  try {
    const raw = storage?.getItem?.(storageKey);
    return raw == null ? defaultValue : raw === 'true';
  } catch { return false; }
}
