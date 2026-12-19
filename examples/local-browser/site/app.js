import { askReader } from './reader.js';

const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const el = id => document.getElementById(id);
let session, active;

function request(path, init) {
  if (!path.startsWith('/api/')) throw new Error('Unknown local route.');
  return fetch(path, {
    ...init, redirect: 'error', cache: 'no-store', credentials: 'omit',
    headers: { ...init.headers, 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }
  });
}

async function post(path, body, signal) {
  const response = await request(path, { method: 'POST', body: JSON.stringify(body), signal });
  if (response.status === 403) throw new Error('Reopen the private link from your terminal.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The local reader is unavailable.');
  return result;
}

function status(text, error = false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}

function controls() {
  const busy = Boolean(active);
  el('stop').hidden = !busy;
  el('open').hidden = busy || Boolean(session.page);
  el('open').disabled = !session.remaining;
  el('back').hidden = busy || !session.page?.back;
  el('question').disabled = busy;
  el('submit').disabled = busy || (!session.page && !session.remaining);
  el('budget').textContent = session.remaining + (session.remaining === 1 ? ' page load left' : ' page loads left');
  for (const button of el('links').children) button.disabled = busy || !session.remaining;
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
  session.page = page;
  session.remaining = page.remaining;
  el('view').hidden = false;
  el('host').textContent = new URL(page.url).hostname;
  el('url').textContent = page.url;
  el('title').textContent = page.title || 'Untitled page';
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
  controls();
}

async function run(link, question) {
  if (active) return;
  active = new AbortController();
  const { signal } = active;
  el('response').hidden = true;
  el('answer').textContent = '';
  el('trail').replaceChildren();
  controls();
  async function navigate(target, actionSignal) {
    status('Opening page...');
    const page = await post('/api/navigate', { link: target }, actionSignal);
    actionSignal.throwIfAborted();
    display(page);
    if (question) {
      const item = document.createElement('li');
      item.textContent = page.url;
      el('trail').append(item);
    }
    return page;
  }
  try {
    if (question) {
      const answer = await askReader({ question, connected: session.mode === 'connected',
        request, post, navigate, signal, progress: status });
      const quoted = session.mode === 'llama' && session.page.text.includes(answer);
      if (quoted) source(session.page, answer);
      el('author').textContent = quoted ? 'Passage from this page' : el('author').dataset.provider;
      el('answer').textContent = answer;
      el('response').hidden = false;
      status('Check the result against the source text below.');
    } else {
      await navigate(link, signal);
      status(session.page.links.length && session.remaining ? 'Page loaded. Choose a link to keep reading.' : 'Page loaded.');
      window.scrollTo(0, 0);
    }
  } catch (error) {
    status(signal.aborted ? 'Stopped.' : error.message, !signal.aborted);
    // A failed or interrupted load can still consume a page from the budget.
    try {
      session = await post('/api/session', {});
      if (session.page) display(session.page);
    } catch { status('Local session ended. Restart the reader from your terminal.', true); }
  } finally {
    active = null;
    controls();
  }
}

async function connect() {
  if (!token) throw new Error('Reopen the private link from your terminal.');
  session = await post('/api/session', {});
  el('scope').textContent = session.singleSite ? 'Single site' : 'Public web';
  el('host').textContent = new URL(session.start).hostname;
  el('url').textContent = session.start;
  el('ask').hidden = session.mode === 'manual';
  el('author').dataset.provider = session.mode === 'connected' ? 'Connected agent' : 'Local reader';
  el('provider').textContent = {
    manual: 'Manual mode. Choose a link to visit it. No model is connected.',
    llama: 'Ask sends your question and page excerpts to llama.cpp on 127.0.0.1:' + session.llamaPort + '.',
    connected: 'Ask shares your question and page text with the connected agent. It may forward them to its provider.'
  }[session.mode];
  el('open').addEventListener('click', () => run('read'));
  el('back').addEventListener('click', () => run('back'));
  el('stop').addEventListener('click', () => active?.abort());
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
    const question = el('question').value.trim();
    if (question) void run(null, question);
  });
  el('session').hidden = false;
  if (session.page) display(session.page);
  controls();
  status(session.singleSite ? 'Links and redirects stay on the starting site.' :
    'Links and redirects can visit other public HTTPS sites. Scripts and sign-ins are disabled.');
}

connect().catch(error => status(error.message, true));
