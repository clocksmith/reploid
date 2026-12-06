/** The allowance page. The disclosure is rendered above the list, so it is on screen before any Allow button. */
import { COPY } from './copy.js';
import { HOST_ACCESS, beginAllow, clearAllow, finishAllow, readAllowances, releaseUnusedAccess, removeOrigin } from './grants.js';
import { originAllowed } from './page-policy.js';
import { createWikipediaSearch } from './search-backend.js';

const patterns = chrome.runtime.getManifest().externally_connectable?.matches ?? [];
const service = new URL(createWikipediaSearch().origin).host;
const element = id => document.getElementById(id);

async function allow(origin) {
  try {
    // Request host permission before awaiting storage so Chrome keeps the user-gesture activation.
    const intent = beginAllow(origin);
    const granted = await chrome.permissions.request(HOST_ACCESS);
    await intent;
    if (granted) await finishAllow();
    else await clearAllow();
  } catch {
    await clearAllow().catch(() => { /* Best-effort cleanup of expired/failed allow intent. */ });
  } finally {
    void render();
  }
}

async function remove(origin) {
  try {
    await removeOrigin(origin);
    await releaseUnusedAccess();
  } finally {
    void render();
  }
}

async function render() {
  const [{ grants, requests }, hostAccess] = await Promise.all([
    readAllowances(),
    chrome.permissions?.contains ? chrome.permissions.contains(HOST_ACCESS) : Promise.resolve(false)
  ]);
  const origins = [...new Set([...Object.keys(grants), ...Object.keys(requests)])].filter(origin => originAllowed(origin, patterns)).sort();
  element('none').hidden = origins.length > 0;
  element('sites').replaceChildren(...origins.map(origin => {
    const allowed = hostAccess === true && Object.hasOwn(grants, origin);
    const item = document.createElement('li'), name = document.createElement('strong'), state = document.createElement('span'), button = document.createElement('button');
    item.dataset.origin = origin;
    name.textContent = origin;
    state.textContent = ` ${allowed ? COPY.allowed : COPY.waiting} `;
    button.type = 'button';
    button.dataset.action = allowed ? 'remove' : 'allow';
    button.textContent = allowed ? COPY.remove : COPY.allow;
    button.addEventListener('click', () => { void (allowed ? remove(origin) : allow(origin)); });
    item.append(name, state, button);
    return item;
  }));
}

document.title = COPY.heading;
element('heading').textContent = COPY.heading;
element('disclosure').textContent = COPY.disclosure(service);
element('none').textContent = COPY.none;
chrome.storage.onChanged.addListener(() => { void render(); });
chrome.permissions?.onAdded?.addListener(() => { void render(); });
chrome.permissions?.onRemoved?.addListener(() => { void render(); });
void render();
