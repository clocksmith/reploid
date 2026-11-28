/** Host-owned preference. Default authorization is recorded only when a person sends. */
import policy from '../config/chat-remote-permission.json' with { type: 'json' };

import { WEB_SETTINGS } from '../config/web-settings.js';

const KEY = WEB_SETTINGS.networkAnswers.storageKey;

export function createRemoteAccessPreference({ storage, currentNetwork, getPermissions }) {
  let preferences = {}, readable = true, lastStored;
  const unsavedOptOuts = new Set();
  function refresh() {
    if (!storage?.getItem) return;
    try {
      const raw = storage.getItem(KEY);
      if (raw === lastStored) return;
      const value = raw == null ? {} : JSON.parse(raw);
      if (!value || Array.isArray(value) || typeof value !== 'object'
        || Object.values(value).some(entry => typeof entry !== 'boolean')) throw new Error('Invalid network preference');
      preferences = value; lastStored = raw; readable = true;
    } catch { preferences = {}; lastStored = undefined; readable = false; }
  }
  return Object.freeze({
    enabled() {
      refresh();
      const network = currentNetwork();
      if (unsavedOptOuts.has(network)) return false;
      if (Object.hasOwn(preferences, network)) return preferences[network];
      if (getPermissions().some(row => row.networkId === network && row.revokedAt !== null)) return false;
      return readable && WEB_SETTINGS.networkAnswers.defaultValue;
    },
    set(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('Network answers setting must be on or off');
      refresh();
      const network = currentNetwork(), next = { ...preferences, [network]: enabled };
      // Keep an opt-out effective in this tab even when the browser cannot save it.
      if (!enabled) unsavedOptOuts.add(network);
      const raw = JSON.stringify(next);
      storage?.setItem?.(KEY, raw);
      preferences = next; lastStored = raw; readable = true;
      unsavedOptOuts.delete(network);
    },
    wording: policy.wording
  });
}
