/** The search service behind the extension. One backend is one object:
 *
 *   { id, origin, search(query, { maxResults, signal }) -> [{ url, title, excerpt }] }
 *
 * `origin` is the only site a search query is sent to; the bridge reports it to the page, which shows it to the
 * person and refuses a backend it does not offer (apps/poolday/config/browser-search.json). Which service ships is
 * the owner's decision. This one needs no key or account: Wikipedia's public search API. It finds encyclopedia
 * articles only and matches keywords, so a long question can find nothing. */
const failure = code => Object.assign(new Error(`Search failed (${code})`), { code });
const text = value => String(value ?? '').replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();

export function createWikipediaSearch({ fetch = (...args) => globalThis.fetch(...args), origin = 'https://en.wikipedia.org' } = {}) {
  return Object.freeze({
    id: 'wikipedia-en', origin,
    async search(query, { maxResults, signal }) {
      const url = new URL('/w/rest.php/v1/search/page', origin);
      url.searchParams.set('q', query);
      url.searchParams.set('limit', String(maxResults));
      const response = await fetch(url.href, { method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
        headers: { Accept: 'application/json' }, signal });
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => { /* Unread error body discarded. */ });
        throw failure(`search-http-${response.status}`);
      }
      const body = await response.json();
      const pages = Array.isArray(body?.pages) ? body.pages : [];
      return pages.filter(page => typeof page?.key === 'string' && page.key).slice(0, maxResults).map(page => {
        const title = text(page.title) || page.key;
        return { url: `${origin}/wiki/${encodeURIComponent(page.key)}`, title, excerpt: text(page.excerpt) || text(page.description) || title };
      });
    }
  });
}
