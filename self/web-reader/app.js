import { inferenceProvider } from './decision.js';
import { createNavigation } from './navigation.js';
import { publicUrl } from './pages.js';

const el = id => document.getElementById(id);
let provider, navigation, active, lockedOrigin;
const view = () => navigation?.view();

function status(text, error = false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}

function original(url) {
  el('original').hidden = !url;
  if (url) el('original').href = url;
  else el('original').removeAttribute('href');
}

function controls() {
  const busy = Boolean(active);
  const page = view();
  const remaining = navigation?.remaining ?? 12;
  el('stop').hidden = !busy;
  el('jump').hidden = busy || !page?.links.length;
  el('open').hidden = busy;
  el('url').disabled = busy;
  el('back').hidden = busy || !page?.back;
  el('question').disabled = busy;
  el('submit').disabled = busy;
  el('budget').textContent = remaining + (remaining === 1 ? ' page load left' : ' page loads left');
  for (const button of el('links').children) button.disabled = busy || !remaining;
}

function source(page, excerpt) {
  const index = excerpt ? page.text.indexOf(excerpt) : -1;
  const text = el('text');
  el('truncated').hidden = !page.truncated;
  el('locate').hidden = index < 0;
  if (index < 0) {
    const body = page.text.split('\n');
    if (body[0] === page.title && body.length > 1) body.shift();
    text.textContent = body.join('\n').trim() || 'No readable text. This site may require JavaScript.';
    return;
  }
  const mark = document.createElement('mark');
  mark.tabIndex = -1;
  mark.textContent = excerpt;
  text.replaceChildren(page.text.slice(0, index), mark, page.text.slice(index + excerpt.length));
}

function display(page) {
  el('view').hidden = false;
  el('host').textContent = new URL(page.url).hostname;
  el('url').value = page.url;
  el('title').textContent = page.title || 'Untitled page';
  original(page.url);
  source(page);
  el('count').textContent = 'Links on this page (' + page.links.length + ')';
  el('links').replaceChildren(...page.links.map(link => {
    const button = document.createElement('button');
    button.textContent = link.label;
    const path = document.createElement('span');
    path.className = 'path';
    const destination = new URL(link.url);
    path.textContent = destination.host + destination.pathname + destination.search;
    button.append(path);
    button.addEventListener('click', () => run(link.id));
    return button;
  }));
  el('links').scrollTop = 0;
  el('text').scrollTop = 0;
  controls();
}

function startAtAddress() {
  const address = publicUrl(el('url').value.trim());
  if (lockedOrigin && address.origin !== lockedOrigin) throw new Error('This session stays on ' + lockedOrigin + '.');
  navigation = createNavigation({ start: address.href, singleSite: Boolean(lockedOrigin) });
  el('url').value = address.href;
  el('host').textContent = address.hostname;
  el('view').hidden = true;
  el('text').replaceChildren();
  el('links').replaceChildren();
}

async function navigate(target, signal) {
  const destination = view()?.links.find(link => link.id === target);
  const address = destination?.url || el('url').value;
  status('Reading ' + new URL(address).hostname + '...');
  original(address);
  const page = await navigation.navigate(target, signal);
  signal.throwIfAborted();
  display(page);
  return page;
}

async function ask(question, signal) {
  const { askReader } = await import('./reader.js');
  signal.throwIfAborted();
  const answer = await askReader({
    question, provider, view, signal, progress: status,
    async navigate(target, actionSignal) {
      const page = await navigate(target, actionSignal);
      const item = document.createElement('li');
      item.textContent = page.url;
      el('trail').append(item);
      return page;
    }
  });
  signal.throwIfAborted();
  const page = view();
  const quoted = provider.mode === 'llama' && page.text.includes(answer);
  if (quoted) source(page, answer);
  el('author').textContent = quoted ? 'Passage from this page' : el('mode').textContent;
  el('answer').textContent = answer;
  el('response').hidden = false;
  status('Check the result against the source text below.');
}

async function run(link, question) {
  if (active) return;
  active = new AbortController();
  const { signal } = active;
  el('response').hidden = true;
  el('answer').textContent = '';
  el('trail').replaceChildren();
  original(null);
  controls();
  try {
    if (link === 'read' || (question && view()?.url !== el('url').value.trim())) startAtAddress();
    if (question) await ask(question, signal);
    else {
      const page = await navigate(link, signal);
      status(page.links.length && page.remaining ? 'Page loaded. Choose a link to keep reading.' : 'Page loaded.');
      window.scrollTo(0, 0);
    }
  } catch (error) {
    status(signal.aborted ? 'Stopped.' : error.message, !signal.aborted);
  } finally {
    active = null;
    controls();
  }
}

function setup() {
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname);
  if (window.top !== window) throw new Error('Open the web reader in its own tab.');
  provider = inferenceProvider(params);
  const start = publicUrl(params.get('start') || el('url').value);
  el('url').value = start.href;
  if (params.has('start')) el('host').textContent = start.hostname;
  lockedOrigin = params.get('singleSite') === '1' && start.origin;
  el('scope').textContent = lockedOrigin ? 'Single site' : 'Public web';
  el('ask').hidden = !provider;
  el('pair').hidden = Boolean(provider);
  const mode = provider?.mode ?? 'manual';
  el('mode').textContent = { manual: 'Read only', llama: 'Local model', connected: 'Connected agent' }[mode];
  const to = mode === 'connected' ? 'a connected agent that can forward them' : 'local llama.cpp';
  el('provider').textContent = provider
    ? 'Ask sends the question, title, link labels, hostnames and excerpts to ' + to + ' via 127.0.0.1:' + provider.port + '. Up to five decisions. Your browser may request local network access.'
    : 'Pages load directly in this tab. No model is connected.';
  el('address').addEventListener('submit', event => {
    event.preventDefault();
    void run('read');
  });
  el('back').addEventListener('click', () => run('back'));
  el('stop').addEventListener('click', () => active?.abort());
  el('jump').addEventListener('click', () => {
    el('count').focus({ preventScroll: true });
    el('count').scrollIntoView({ block: 'start' });
  });
  el('locate').addEventListener('click', () => {
    const mark = el('text').querySelector('mark');
    mark?.focus({ preventScroll: true });
    mark?.scrollIntoView({ block: 'center' });
  });
  window.addEventListener('pagehide', () => active?.abort());
  el('question').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      el('ask').requestSubmit();
    }
  });
  el('ask').addEventListener('submit', event => {
    event.preventDefault();
    if (!provider || !el('address').reportValidity()) return;
    const question = el('question').value.trim();
    if (question) void run(null, question);
  });
  el('session').hidden = false;
  controls();
  status('Use a direct HTTPS page that allows cross-origin reads. No page scripts, sign-ins or redirects.');
}

// Pasting a private link over an open reader can be a fragment-only
// navigation. Start a fresh session so no old page is shared with a new model.
window.addEventListener('hashchange', () => {
  if (location.hash) {
    active?.abort();
    location.reload();
  }
});
try { setup(); } catch (error) { status(error.message, true); }
