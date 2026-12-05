/** The allowance page. The disclosure is rendered above the list, so it is on screen before any Allow button. */
import { COPY } from './copy.js';
import { allowOrigin, readAllowances, removeOrigin } from './grants.js';
import { originAllowed } from './page-policy.js';
import { createWikipediaSearch } from './search-backend.js';

const patterns = chrome.runtime.getManifest().externally_connectable?.matches ?? [];
const service = new URL(createWikipediaSearch().origin).host;
const element = id => document.getElementById(id);

async function render() {
  const { grants, requests } = await readAllowances();
  const origins = [...new Set([...Object.keys(grants), ...Object.keys(requests)])].filter(origin => originAllowed(origin, patterns)).sort();
  element('none').hidden = origins.length > 0;
  element('sites').replaceChildren(...origins.map(origin => {
    const allowed = Object.hasOwn(grants, origin);
    const item = document.createElement('li'), name = document.createElement('strong'), state = document.createElement('span'), button = document.createElement('button');
    item.dataset.origin = origin;
    name.textContent = origin;
    state.textContent = ` ${allowed ? COPY.allowed : COPY.waiting} `;
    button.type = 'button';
    button.dataset.action = allowed ? 'remove' : 'allow';
    button.textContent = allowed ? COPY.remove : COPY.allow;
    button.addEventListener('click', () => { void (allowed ? removeOrigin(origin) : allowOrigin(origin)); });
    item.append(name, state, button);
    return item;
  }));
}

document.title = COPY.heading;
element('heading').textContent = COPY.heading;
element('disclosure').textContent = COPY.disclosure(service);
element('none').textContent = COPY.none;
chrome.storage.onChanged.addListener(() => { void render(); });
void render();
