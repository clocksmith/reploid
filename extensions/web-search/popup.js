/** The allowance page. The disclosure is rendered above the list, so it is on screen before any Allow button. */
import { COPY } from './copy.js';
import { HOST_ACCESS, readAllowances } from './grants.js';
import { originAllowed } from './page-policy.js';
import { createWikipediaSearch } from './search-backend.js';

const patterns = chrome.runtime.getManifest().externally_connectable?.matches ?? [];
const service = new URL(createWikipediaSearch().origin).host;
const element = id => document.getElementById(id);

async function sendWorker(message) {
  const reply = await chrome.runtime.sendMessage(message);
  if (reply && reply.ok === false) throw new Error(reply.error || 'Worker request failed');
  return reply;
}

async function allow(origin) {
  let granted = false;
  // Notify worker before awaiting so Chrome keeps the user-gesture activation for permissions.request.
  const intent = sendWorker({ type: 'popup:begin-allow', origin })
    .catch(() => { /* Worker cleanup falls back to ALLOW_INTENT_MS if the message fails. */ });
  try {
    granted = (await chrome.permissions.request(HOST_ACCESS)) === true;
    await intent;
  } catch {
    granted = false;
  } finally {
    await sendWorker({ type: 'popup:complete-allow', origin, granted })
      .catch(() => { /* Worker expires uncompleted allow intents after ALLOW_INTENT_MS. */ });
    void render();
  }
}

async function remove(origin) {
  try {
    await sendWorker({ type: 'popup:remove-origin', origin });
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
