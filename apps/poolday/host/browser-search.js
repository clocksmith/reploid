/** The page side of the Reploid search extension (extensions/web-search). A normal tab cannot read another origin's
 * pages, so the extension runs the search and reads the result pages; this module holds the connection, the stored
 * choice to use it, and the disclosure of who receives what.
 *
 * Three things must hold before anything is sent: the extension is connected and reports the search service this
 * page offers (config/browser-search.json), the person allowed this site in the extension, and they turned the
 * route on in Settings. Each answer still needs its own per-answer search permission (chat-session.js).
 *
 * A connection that drops rejects every call in flight with RETRIEVAL_ACCESS_LOST, which fails the retrieval whole.
 * Nothing here selects another provider. */
import config from '../config/browser-search.json' with { type: 'json' };
import { BROWSER_SEARCH_COPY } from '../config/browser-search-copy.js';
import { PAGE_FETCH_POLICY, RETRIEVAL_ACCESS_LOST } from '../../../shared/vendor/reploid/retrieval/index.js';
import { disclosureOrigin } from '../../../shared/vendor/reploid/retrieval/disclosure-path.js';
import { storageEventAffectsKey } from '../../../shared/instance.js';
import { createBrowserWebAccess } from './web-access.js';

export const BROWSER_SEARCH_PROTOCOL = config.protocol;
export const BROWSER_SEARCH_PROVIDER = config.searchProvider;
export const BROWSER_SEARCH_STORAGE_KEY = config.storageKey;
/** The search service this page offers through an extension; the per-answer permission names its host. */
export const BROWSER_SEARCH_SERVICE = Object.freeze({ ...config.service, host: new URL(config.service.origin).host });
const EXTENSION_ID = /^[a-p]{32}$/;
const DEFAULT_RESULTS = 5;
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const accessLost = detail => Object.assign(new Error(`The search extension disconnected${detail ? ` (${detail})` : ''}`), { code: RETRIEVAL_ACCESS_LOST });
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();

async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text)));
  return 'sha256:' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
function bytesFromBase64(value) {
  const binary = atob(String(value || '')), bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The extension this page may attach to: a page global set by the embedding host, else the configured id. */
export const configuredSearchExtension = () => {
  const id = globalThis.REPLOID_SEARCH_EXTENSION_ID || config.extensionId;
  return typeof id === 'string' && EXTENSION_ID.test(id) ? id : null;
};

/** One connection to the extension, reopened on a timer after it drops. `state()` is what the extension last
 * reported; `lost()` is true from a drop until the next report. */
function openLink({ extensionId, runtime, startTimer, stopTimer, onChange }) {
  const detached = Object.freeze({ attached: false, granted: false, service: null });
  const pending = new Map();
  let port = null, link = detached, lost = false, closed = false, attempts = 0, retryTimer = null, pingTimer = null;
  const post = message => { try { port?.postMessage(message); return true; } catch { return false; } };
  const settle = reason => {
    for (const call of pending.values()) call.reject(reason);
    pending.clear();
  };
  const onDisconnect = disconnected => {
    if (disconnected !== port) return;
    stopTimer(pingTimer); pingTimer = null;
    // Reading lastError marks a failed connect as handled; a missing extension is an ordinary state here.
    void runtime?.lastError;
    lost = lost || link.attached;
    port = null; link = detached;
    settle(accessLost());
    if (!closed) {
      retryTimer = startTimer(connect, config.reconnectMs[Math.min(attempts, config.reconnectMs.length - 1)]);
      attempts += 1;
    }
    onChange();
  };
  const handlePortMessage = (message, senderPort) => {
    if (closed || senderPort !== port) return;
    if (message?.type === 'status' && message.protocol === BROWSER_SEARCH_PROTOCOL) {
      const service = typeof message.service?.id === 'string' && typeof message.service.origin === 'string'
        ? { id: message.service.id, origin: message.service.origin } : null;
      link = Object.freeze({ attached: true, granted: message.granted === true, service });
      attempts = 0; lost = false;
      onChange();
    } else if (message?.type === 'result' && pending.has(message.id)) {
      const call = pending.get(message.id);
      pending.delete(message.id);
      call.resolve(message);
    }
  };
  function connect() {
    retryTimer = null;
    if (closed || port || typeof runtime?.connect !== 'function') return;
    let opened;
    try { opened = runtime.connect(extensionId, { name: BROWSER_SEARCH_PROTOCOL }); }
    catch { opened = null; }
    if (!opened) { retryTimer = startTimer(connect, config.reconnectMs.at(-1)); return; }
    port = opened;
    opened.onMessage.addListener(message => handlePortMessage(message, opened));
    opened.onDisconnect.addListener(() => onDisconnect(opened));
    post({ type: 'hello', protocol: BROWSER_SEARCH_PROTOCOL });
    // An extension service worker stops when idle, which would drop the connection between searches.
    const ping = () => { if (port === opened && post({ type: 'ping' })) pingTimer = startTimer(ping, config.keepAliveMs); };
    pingTimer = startTimer(ping, config.keepAliveMs);
  }
  return {
    start: connect,
    state: () => link,
    lost: () => lost && !link.attached,
    /** One request to the extension. Rejects with RETRIEVAL_ACCESS_LOST when the connection is gone or goes away. */
    async call(type, payload, signal) {
      signal?.throwIfAborted();
      if (!port || !link.attached) throw accessLost('not connected');
      const id = crypto.randomUUID();
      const reply = await new Promise((resolve, reject) => {
        const abort = () => { pending.delete(id); post({ type: 'cancel', id }); reject(signal.reason); };
        const done = finish => value => { signal?.removeEventListener('abort', abort); finish(value); };
        pending.set(id, { resolve: done(resolve), reject: done(reject) });
        signal?.addEventListener('abort', abort, { once: true });
        if (!post({ type, id, ...payload })) { pending.delete(id); done(reject)(accessLost('send failed')); }
      });
      if (reply.ok === true) return reply;
      if (reply.code === 'not-allowed') throw new Error('Browser web access is not authorized');
      throw Object.assign(new TypeError(`Search extension ${type} failed: ${clean(reply.code) || 'error'}`), { reason: reply.code });
    },
    close() {
      closed = true;
      stopTimer(retryTimer); stopTimer(pingTimer);
      const open = port;
      port = null; link = detached;
      try { open?.disconnect(); } catch { /* Already gone. */ }
      settle(accessLost('closed'));
    }
  };
}

/** Search and page reads over the link, in the shapes the retrieval pipeline takes (web-access.d.ts). */
function bridgeOver(link, extensionId, now) {
  return Object.freeze({
    id: `browser-extension:${extensionId}`,
    async search(query, limits, signal) {
      const maxResults = Number.isSafeInteger(limits?.maxResults) ? limits.maxResults : DEFAULT_RESULTS;
      const reply = await link.call('search', { query: String(query), maxResults }, signal);
      const retrievedAt = now(), seen = new Set(), results = [];
      for (const item of Array.isArray(reply.results) ? reply.results : []) {
        const url = typeof item?.url === 'string' && /^https?:\/\//.test(item.url) ? item.url : null, excerpt = clean(item?.excerpt);
        if (!url || !excerpt || seen.has(url) || results.length >= maxResults * 2) continue;
        seen.add(url);
        results.push({ sourceId: `web-${(await sha256(url)).slice(7, 23)}`, url, title: (clean(item.title) || url).slice(0, 1000),
          excerpt: excerpt.slice(0, 8000), retrievedAt, contentHash: await sha256(excerpt) });
      }
      return results;
    },
    /** A Fetch-compatible read of one public page, made by the extension without cookies, a referrer or redirects. */
    async fetch(url, options = {}) {
      const reply = await link.call('fetch', { url: String(url), maxBytes: PAGE_FETCH_POLICY.maxBytes }, options.signal);
      const status = Number(reply.status);
      if (!Number.isInteger(status) || status < 200 || status > 599) {
        throw new Error(`Invalid page response status (${reply.status})`);
      }
      const response = new Response([204, 205, 304].includes(status) ? null : bytesFromBase64(reply.body), { status,
        headers: { ...(reply.contentType ? { 'content-type': String(reply.contentType) } : {}) } });
      Object.defineProperty(response, 'url', { value: String(reply.url || url) });
      return response;
    }
  });
}

export function createBrowserSearch({ extensionId, runtime = globalThis.chrome?.runtime, storage = globalThis.localStorage,
  eventTarget, now = Date.now, setTimeout: startTimer = (...args) => globalThis.setTimeout(...args),
  clearTimeout: stopTimer = id => globalThis.clearTimeout(id) } = {}) {
  assert(typeof extensionId === 'string' && EXTENSION_ID.test(extensionId), 'Browser search needs its extension id');
  const listeners = new Set();
  let closed = false;
  const record = () => {
    try {
      const saved = JSON.parse(storage?.getItem(BROWSER_SEARCH_STORAGE_KEY) || 'null');
      return { saved: saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}, readable: true };
    } catch { return { saved: {}, readable: false }; }
  };
  const notify = () => {
    const state = snapshot();
    for (const listener of [...listeners]) {
      try { listener(state); } catch { /* isolate listener failure */ }
    }
  };
  const link = openLink({ extensionId, runtime, startTimer, stopTimer, onChange: () => notify() });
  const serviceMatches = () => link.state().service?.id === BROWSER_SEARCH_SERVICE.id && link.state().service?.origin === BROWSER_SEARCH_SERVICE.origin;
  link.start();
  function snapshot() {
    const { saved, readable } = record(), { attached, granted } = link.state();
    // The stored choice names the extension and the service it was made for; any other pair reads as off.
    const on = readable && saved.enabled === true && saved.extensionId === extensionId && saved.service === BROWSER_SEARCH_SERVICE.origin;
    return { available: typeof runtime?.connect === 'function', attached, granted, serviceMatches: attached && serviceMatches(),
      service: { ...BROWSER_SEARCH_SERVICE }, extensionId, storageUnavailable: !readable, requested: on,
      enabled: on && attached && granted && serviceMatches(), consentId: on ? String(saved.consentId || '') : '', lost: link.lost() };
  }
  const enabled = () => !closed && snapshot().enabled;

  /** Who receives one search or page read: the extension on this computer, then the search service or the page's site. */
  function describeDisclosure({ operation, id, version, resourceOrigin }) {
    assert(enabled(), 'Browser search is off or its extension changed');
    assert(operation === 'search' || operation === 'extract', 'Unsupported browser search operation');
    const recipient = operation === 'search' ? BROWSER_SEARCH_SERVICE.origin : disclosureOrigin(resourceOrigin);
    return { schema: 'reploid.auxiliary-path/v1', id, version, hops: [
      { recipient: `chrome-extension://${extensionId}`, placement: 'local', disclosure: 'plaintext' },
      { recipient, placement: 'remote', disclosure: 'plaintext' }] };
  }
  const failure = () => (link.lost() ? accessLost() : null);
  const access = createBrowserWebAccess({ bridge: bridgeOver(link, extensionId, now), describeDisclosure,
    authorized() { const gone = failure(); if (gone) throw gone; return enabled(); } });

  const onStorage = event => { if (storageEventAffectsKey(storage, event, BROWSER_SEARCH_STORAGE_KEY)) notify(); };
  eventTarget?.addEventListener?.('storage', onStorage);

  return Object.freeze({
    /** What product-session.js needs to offer the route (createProductSession's `webAccess`). */
    access, server: BROWSER_SEARCH_SERVICE.host, searchProvider: BROWSER_SEARCH_PROVIDER, enabled, failure,
    state: snapshot,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    /** The stored, revocable choice to search through this extension and this service. */
    setEnabled(on) {
      assert(!closed, 'Search session closed');
      const state = snapshot();
      const blocked = [[state.storageUnavailable, BROWSER_SEARCH_COPY.storageUnavailable], [!state.attached, BROWSER_SEARCH_COPY.notConnected],
        [!state.serviceMatches, BROWSER_SEARCH_COPY.serviceChanged], [!state.granted, BROWSER_SEARCH_COPY.notAllowed]].find(([applies]) => applies);
      assert(!on || !blocked, blocked?.[1]);
      if (state.requested === Boolean(on)) return;
      storage.setItem(BROWSER_SEARCH_STORAGE_KEY, JSON.stringify(on ? { enabled: true, extensionId, service: BROWSER_SEARCH_SERVICE.origin,
        consentId: crypto.randomUUID(), enabledAt: now() } : { enabled: false }));
      notify();
    },
    close() {
      if (closed) return;
      closed = true;
      eventTarget?.removeEventListener?.('storage', onStorage);
      link.close();
      listeners.clear();
    }
  });
}
