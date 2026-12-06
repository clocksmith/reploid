/** Service worker: connects Reploid pages to the search bridge. Listeners are registered synchronously so a
 * connection that wakes the worker is not missed. */
import { createSearchBridge } from './bridge.js';
import { createAllowanceAuthority } from './grants.js';
import { originAllowed } from './page-policy.js';
import { createWikipediaSearch } from './search-backend.js';

const patterns = chrome.runtime.getManifest().externally_connectable?.matches ?? [];
let authority;

const bridge = createSearchBridge({
  backend: createWikipediaSearch(),
  isAllowedOrigin: origin => originAllowed(origin, patterns),
  isGranted: origin => authority.isGranted(origin),
  onRequest: origin => {
    void authority.requestOrigin(origin)
      .catch(() => { /* A request that could not be stored is made again on the page's next connection. */ });
  }
});

authority = createAllowanceAuthority({
  isAllowedOrigin: origin => originAllowed(origin, patterns),
  onChange: () => bridge.refresh()
});

chrome.runtime.onConnectExternal.addListener(port => {
  if (bridge.accept(port)) void authority.ready().then(() => bridge.refresh()).catch(() => { /* Fail closed until next event; loaded already sets empty grants. */ });
});
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== chrome.runtime.id || typeof message?.type !== 'string' || !message.type.startsWith('popup:')) return false;
  void authority.handlePopupMessage(message, sender, chrome.runtime.id)
    .then(reply => sendResponse(reply))
    .catch(error => sendResponse({ ok: false, error: error?.message || 'Request failed' }));
  return true;
});
chrome.storage.onChanged.addListener((changes, area) => { authority.handleStorageChange(changes, area); });
chrome.permissions?.onAdded?.addListener(() => { void authority.syncHostAccess(); });
chrome.permissions?.onRemoved?.addListener(() => { void authority.syncHostAccess(); });
