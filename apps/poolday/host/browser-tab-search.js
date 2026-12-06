/** Search Wikipedia and read its articles directly from the browser tab.
 * Sends search queries directly from this browser tab to Wikipedia's CORS-enabled API only after explicit
 * opt-in in Settings -> Advanced (`enabled: true`), and requires each answer's per-answer search permission. */
import { createBrowserWebAccess } from './web-access.js';
import { BROWSER_TAB_SEARCH_COPY, BROWSER_TAB_SEARCH_PROVIDER } from '../config/browser-search-copy.js';
import { htmlFragmentText, sha256Text } from '../../../shared/vendor/reploid/retrieval/index.js';
import { storageEventAffectsKey } from '../../../shared/instance.js';

export { BROWSER_TAB_SEARCH_PROVIDER };
const wikipedia = Object.freeze({ id: 'wikipedia-en', origin: 'https://en.wikipedia.org', host: 'en.wikipedia.org' });
export const BROWSER_TAB_SEARCH_STORAGE_KEY = 'reploid.browser-tab-search:v1';
const DEFAULT_RESULTS = 5;
const REQUEST_INIT = {
  method: 'GET',
  mode: 'cors',
  credentials: 'omit',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
  cache: 'no-store',
};

const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};

function cleanExcerpt(value) {
  return htmlFragmentText(String(value ?? '')).replace(/\s+/g, ' ').trim();
}

async function mapSearchItem(origin, slug, rawTitle, rawExcerpt, retrievedAt) {
  const encodedSlug = encodeURIComponent(String(slug).replace(/\s+/g, '_')).replace(/%2F/g, '/');
  const url = `${origin}/wiki/${encodedSlug}`;
  const title = (cleanExcerpt(rawTitle) || url).slice(0, 1000);
  const excerpt = (cleanExcerpt(rawExcerpt) || title).slice(0, 8000);
  return {
    sourceId: `web-${(await sha256Text(url)).slice(7, 23)}`,
    url,
    title,
    excerpt,
    retrievedAt,
    contentHash: await sha256Text(excerpt),
  };
}

async function fetchJson(fetchImpl, url, signal) {
  const response = await fetchImpl(url, {
    ...REQUEST_INIT,
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel?.().catch(() => { /* Unread error body discarded. */ });
    const err = new Error(`Search failed (search-http-${response.status})`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function searchWikipediaRest(fetchImpl, origin, query, maxResults, signal) {
  const url = new URL('/w/rest.php/v1/search/page', origin);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(maxResults));
  const body = await fetchJson(fetchImpl, url.href, signal);
  const pages = Array.isArray(body?.pages) ? body.pages : [];
  return pages
    .filter((page) => typeof page?.key === 'string' && page.key)
    .slice(0, maxResults)
    .map((page) => ({ slug: page.key, title: page.title || page.key, excerpt: page.excerpt || page.description || '' }));
}

async function searchWikipediaAction(fetchImpl, origin, query, maxResults, signal) {
  const url = new URL('/w/api.php', origin);
  url.searchParams.set('action', 'query');
  url.searchParams.set('list', 'search');
  url.searchParams.set('srsearch', query);
  url.searchParams.set('srlimit', String(maxResults));
  url.searchParams.set('format', 'json');
  url.searchParams.set('origin', '*');
  const body = await fetchJson(fetchImpl, url.href, signal);
  const rows = Array.isArray(body?.query?.search) ? body.query.search : [];
  return rows
    .filter((item) => typeof item?.title === 'string' && item.title)
    .slice(0, maxResults)
    .map((item) => ({ slug: item.title, title: item.title, excerpt: item.snippet || '' }));
}

function resolveTabFetchUrl(rawUrl, serviceOrigin) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    throw new Error('Invalid search page URL');
  }
  assert(parsed.origin === serviceOrigin, `Browser tab search only fetches pages from ${serviceOrigin}`);
  if (parsed.pathname.startsWith('/wiki/')) {
    const slug = parsed.pathname.slice('/wiki/'.length);
    assert(slug.length > 0, 'Missing Wikipedia article slug');
    return `${serviceOrigin}/w/rest.php/v1/page/${slug}/html`;
  }
  return parsed.href;
}

function withCanonicalUrl(response, canonicalUrl) {
  if (response.url === canonicalUrl) return response;
  const desc = Object.getOwnPropertyDescriptor(response, 'url');
  if (!desc || desc.configurable) {
    Object.defineProperty(response, 'url', { value: canonicalUrl, configurable: true });
    return response;
  }
  const cloned = new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
  Object.defineProperty(cloned, 'url', { value: canonicalUrl, configurable: true });
  return cloned;
}

function createTabBridge(fetchImpl, service, now) {
  return Object.freeze({
    id: `browser-tab:${service.id}`,
    async search(query, limits, signal) {
      const maxResults = Number.isSafeInteger(limits?.maxResults) ? limits.maxResults : DEFAULT_RESULTS;
      let rawItems;
      try {
        rawItems = await searchWikipediaRest(fetchImpl, service.origin, String(query), maxResults, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        rawItems = await searchWikipediaAction(fetchImpl, service.origin, String(query), maxResults, signal);
      }
      const retrievedAt = now();
      const seen = new Set();
      const results = [];
      for (const item of rawItems) {
        const mapped = await mapSearchItem(service.origin, item.slug, item.title, item.excerpt, retrievedAt);
        if (seen.has(mapped.url) || results.length >= maxResults * 2) continue;
        seen.add(mapped.url);
        results.push(mapped);
      }
      return results;
    },
    async fetch(url, options = {}) {
      const fetchUrl = resolveTabFetchUrl(url, service.origin);
      const response = await fetchImpl(fetchUrl, {
        ...REQUEST_INIT,
        headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9' },
        signal: options.signal,
      });
      if (response.url && new URL(response.url).origin !== service.origin) {
        await response.body?.cancel?.().catch(() => { /* Unread cross-origin body discarded. */ });
        throw new Error(`Browser tab search redirected outside ${service.origin}`);
      }
      // Keep the canonical /wiki/ citation URL when the CORS page endpoint served the same origin.
      return withCanonicalUrl(response, String(url));
    },
  });
}

function readTabRecord(storage) {
  try {
    const saved = JSON.parse(storage?.getItem?.(BROWSER_TAB_SEARCH_STORAGE_KEY) || 'null');
    return { saved: saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}, readable: true };
  } catch {
    return { saved: {}, readable: false };
  }
}

function buildTabSnapshot(storage, available, service) {
  const { saved, readable } = readTabRecord(storage);
  const on = readable && available && saved.enabled === true && saved.service === service.origin;
  return {
    mode: 'tab',
    available,
    attached: true,
    granted: true,
    serviceMatches: true,
    service: { ...service },
    extensionId: 'browser-tab',
    storageUnavailable: !readable,
    requested: on,
    enabled: on,
    consentId: on ? String(saved.consentId || '') : '',
    lost: false,
  };
}

function validatedExtractOrigin(value) {
  const url = new URL(value);
  assert(
    !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))),
    'HTTPS origin required',
  );
  return url.origin;
}

function buildTabDisclosure({ operation, id, version, resourceOrigin }, serviceOrigin) {
  assert(operation === 'search' || operation === 'extract', 'Unsupported browser search operation');
  const recipient = operation === 'search' ? serviceOrigin : validatedExtractOrigin(resourceOrigin);
  return {
    schema: 'reploid.auxiliary-path/v1',
    id,
    version,
    hops: [{ recipient, placement: 'remote', disclosure: 'plaintext' }],
  };
}

/** The Search Wikipedia route requires the saved opt-in and per-answer disclosure. */
export function createBrowserTabSearch({
  fetch = (...args) => globalThis.fetch(...args),
  storage = globalThis.localStorage,
  eventTarget,
  now = Date.now,
} = {}) {
  const listeners = new Set();
  let closed = false;

  const snapshot = () => buildTabSnapshot(storage, typeof fetch === 'function', wikipedia);
  const notify = () => {
    const state = snapshot();
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        /* Isolate listener failures. */
      }
    }
  };

  const enabled = () => !closed && snapshot().enabled;
  // A REST failure can trigger another request. Recheck the switch before either dispatch.
  const fetchWhileEnabled = (url, options) => {
    assert(enabled(), 'Search Wikipedia is off');
    return fetch(url, options);
  };
  const access = createBrowserWebAccess({
    bridge: createTabBridge(fetchWhileEnabled, wikipedia, now),
    describeDisclosure(detail) {
      assert(enabled(), 'Search Wikipedia is off');
      return buildTabDisclosure(detail, wikipedia.origin);
    },
    authorized: () => enabled(),
  });

  const onStorage = (event) => {
    if (storageEventAffectsKey(storage, event, BROWSER_TAB_SEARCH_STORAGE_KEY)) notify();
  };
  eventTarget?.addEventListener?.('storage', onStorage);

  return Object.freeze({
    access,
    server: wikipedia.host,
    searchProvider: BROWSER_TAB_SEARCH_PROVIDER,
    enabled,
    failure: () => null,
    state: snapshot,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    setEnabled(on) {
      assert(!closed, 'Search session closed');
      const state = snapshot();
      assert(!on || !state.storageUnavailable, BROWSER_TAB_SEARCH_COPY.storageUnavailable);
      if (state.requested === Boolean(on)) return;
      storage.setItem(
        BROWSER_TAB_SEARCH_STORAGE_KEY,
        JSON.stringify(
          on
            ? { enabled: true, mode: 'tab', service: wikipedia.origin, consentId: crypto.randomUUID(), enabledAt: now() }
            : { enabled: false },
        ),
      );
      notify();
    },
    close() {
      if (closed) return;
      closed = true;
      eventTarget?.removeEventListener?.('storage', onStorage);
      listeners.clear();
    },
  });
}
