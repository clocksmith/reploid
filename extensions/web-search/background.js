/** Service worker: connects Reploid pages to the search bridge. Listeners are registered synchronously so a
 * connection that wakes the worker is not missed. */
import { createSearchBridge } from './bridge.js';
import { HOST_ACCESS, demoteAllGrants, finishAllow, readAllowances, recordRequest } from './grants.js';
import { originAllowed } from './page-policy.js';
import { createWikipediaSearch } from './search-backend.js';

const patterns = chrome.runtime.getManifest().externally_connectable?.matches ?? [];
let grants = {};
let hostAccess = false;
let grantsRevision = 0;
let hostAccessRevision = 0;

// Until stored allowances and optional host permission are read, every origin is treated as not allowed.
const loaded = Promise.all([
  readAllowances(),
  chrome.permissions?.contains ? chrome.permissions.contains(HOST_ACCESS) : Promise.resolve(false)
]).then(([stored, granted]) => {
  if (grantsRevision === 0) grants = stored.grants;
  if (hostAccessRevision === 0) hostAccess = granted === true;
}).catch(() => {
  if (grantsRevision === 0) grants = {};
  if (hostAccessRevision === 0) hostAccess = false;
});

const bridge = createSearchBridge({
  backend: createWikipediaSearch(),
  isAllowedOrigin: origin => originAllowed(origin, patterns),
  isGranted: origin => hostAccess && Object.hasOwn(grants, origin),
  onRequest: origin => {
    void loaded.then(() => (Object.hasOwn(grants, origin) ? null : recordRequest(origin)))
      .catch(() => { /* A request that could not be stored is made again on the page's next connection. */ });
  }
});

chrome.runtime.onConnectExternal.addListener(port => {
  if (bridge.accept(port)) void loaded.then(() => bridge.refresh()).catch(() => { /* Fail closed until next event; loaded already sets empty grants. */ });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.grants) return;
  grantsRevision += 1;
  grants = changes.grants.newValue && typeof changes.grants.newValue === 'object' ? changes.grants.newValue : {};
  bridge.refresh();
});

let permissionSync = Promise.resolve();
function hostAccessChanged() {
  permissionSync = permissionSync.then(async () => {
    await loaded;
    const granted = chrome.permissions?.contains ? await chrome.permissions.contains(HOST_ACCESS) : false;
    hostAccessRevision += 1;
    hostAccess = granted === true;
    if (hostAccess) {
      await finishAllow();
      const stored = await readAllowances();
      grantsRevision += 1;
      grants = stored.grants;
    } else {
      await demoteAllGrants();
      grantsRevision += 1;
      grants = {};
    }
    bridge.refresh();
  }).catch(() => {
    bridge.refresh();
  });
  return permissionSync;
}

chrome.permissions?.onAdded?.addListener(() => { void hostAccessChanged(); });
chrome.permissions?.onRemoved?.addListener(() => { void hostAccessChanged(); });
