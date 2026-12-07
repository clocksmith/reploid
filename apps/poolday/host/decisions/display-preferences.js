import { readBrowserToggle, WEB_SETTINGS } from '../../config/web-settings.js';
import { safeLocalStorage } from './browser-utils.js';

const detailSetting = WEB_SETTINGS.technicalDetails;
const displayChange = 'reploid:technical-details';
export const technicalDetailsPreference = Object.freeze({
  getState: () => readBrowserToggle(safeLocalStorage(), detailSetting),
  set(enabled) {
    try {
      const storage = safeLocalStorage();
      if (!storage) return false;
      storage.setItem(detailSetting.storageKey, String(enabled));
      window.dispatchEvent(new Event(displayChange));
      return true;
    } catch { return false; }
  },
  subscribe(listener) {
    const stored = event => {
      if (event.storageArea === safeLocalStorage() && (event.key === detailSetting.storageKey || event.key === null)) listener();
    };
    window.addEventListener(displayChange, listener);
    window.addEventListener('storage', stored);
    return () => {
      window.removeEventListener(displayChange, listener);
      window.removeEventListener('storage', stored);
    };
  },
});
