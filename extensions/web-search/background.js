/** Service worker: connects Reploid pages to the search bridge. Listeners are registered synchronously so a
 * connection that wakes the worker is not missed. */
import { createSearchBridge } from './bridge.js';
import { readAllowances, recordRequest } from './grants.js';
import { originAllowed } from './page-policy.js';
import { createWikipediaSearch } from './search-backend.js';

const patterns = chrome.runtime.getManifest().externally_connectable?.matches ?? [];
let grants = {};
// Until the stored allowances are read, every origin is treated as not allowed.
const loaded = readAllowances().then(stored => { grants = stored.grants; });

const bridge = createSearchBridge({
  backend: createWikipediaSearch(),
  isAllowedOrigin: origin => originAllowed(origin, patterns),
  isGranted: origin => Object.hasOwn(grants, origin),
  onRequest: origin => {
    void loaded.then(() => (Object.hasOwn(grants, origin) ? null : recordRequest(origin)))
      .catch(() => { /* A request that could not be stored is made again on the page's next connection. */ });
  }
});

chrome.runtime.onConnectExternal.addListener(port => {
  if (bridge.accept(port)) void loaded.then(() => bridge.refresh());
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.grants) return;
  grants = changes.grants.newValue && typeof changes.grants.newValue === 'object' ? changes.grants.newValue : {};
  bridge.refresh();
});
