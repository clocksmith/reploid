/** Native contributor result grants and cookie-free public page extraction.
 * Only URLs returned by this worker's search can be extracted, by the same requester and query.
 * The guarded reader checks DNS/redirects and bounds compressed and decoded bytes. */
import { createPageFetcher } from './search/page-fetch.js';
import { extractDocumentText, selectPassage, sha256Text } from '../packages/reploid/src/retrieval/index.js';
import { WEB_ACCESS_POLICY as policy } from '../packages/reploid/src/mesh/index.js';

const requireValue = (ok, message) => { if (!ok) throw new Error(message); };
const text = value => extractDocumentText({ body: new TextEncoder().encode(value), contentType: 'text/html' }).text;
// Bing's feed ranks mostly on a query's first word: "current LTS version of Node.js" returns a bank named Current.
// When few of the question's words appear in the first results, ask again with its names in front and keep the best.
const FILLER = new Set(('a an the of in on at to for with by from is are was were be been do does did how what when where who whom '
  + 'which why whose can could should would will i you we they it its this that these those and or not me my your our give get tell '
  + 'show find search look up web internet online source sources please about there as if than then so').split(' '));
const WEAK_MATCH = 0.6;
const isName = (word, index) => /[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(word) || /\p{L}/u.test(word) && /\p{N}/u.test(word) || index > 0 && /\p{Lu}/u.test(word);
export function searchQueryPlan(query) {
  const all = (query.match(/[\p{L}\p{N}][\p{L}\p{N}_.+#'-]*/gu) || []).map(word => word.replace(/[.'-]+$/, ''));
  const words = [...new Set(all.filter(word => !FILLER.has(word.toLowerCase())))];
  const names = words.filter(word => isName(word, all.indexOf(word)));
  const leads = names.length ? names : [...words].sort((a, b) => b.length - a.length);
  const stems = words.map(word => word.toLowerCase().replace(/s+$/, '') || word.toLowerCase());
  const retries = [...new Set([leads.at(names.length ? -1 : 0), leads.at(names.length ? 0 : -1)].filter(Boolean)
    .map(lead => [lead, ...words.filter(word => word !== lead)].join(' ')))].filter(retry => retry.toLowerCase() !== query.trim().toLowerCase());
  return { retries, /** Share of the question's own words that a result's address, title and excerpt contain. */
    match(row) {
      const seen = `${row.url} ${row.title} ${row.excerpt}`.toLowerCase();
      return stems.length ? stems.filter(stem => seen.includes(stem)).length / stems.length : 1;
    } };
}
const field = (item, key) => text(item.match(new RegExp(`<${key}>([\\s\\S]*?)</${key}>`, 'i'))?.[1] || '');

export function createPublicWebWorker({
  searchFetch = createPageFetcher({ allowedTypes: ['text/xml', 'application/rss+xml'], maxBytes: 256000 }).fetchPage,
  pageFetch = createPageFetcher().fetchPage, now = Date.now, service = 'bing', searchResults = null
} = {}) {
  const grants = new Map();
  const prune = () => { for (const [token, grant] of grants) if (grant.expiresAt <= now()) grants.delete(token); };
  const queryValid = query => typeof query === 'string' && query.trim() && query.length <= policy.maxQueryCharacters;
  const bing = async (query, signal) => {
    const url = new URL('https://www.bing.com/search'); url.searchParams.set('format', 'rss'); url.searchParams.set('q', query);
    const page = await searchFetch(url.href, { signal }); signal?.throwIfAborted();
    const xml = new TextDecoder().decode(page.body);
    requireValue(page.status === 200 && /<rss[\s>]/i.test(xml) && !/<!DOCTYPE|<!ENTITY/i.test(xml), 'Search did not return results');
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(item => ({
      url: field(item[1], 'link'), title: field(item[1], 'title'), excerpt: field(item[1], 'description')
    }));
  };
  return Object.freeze({ service, version: '1',
    async search({ query, maxResults }, { signal, requester }) {
      requireValue(queryValid(query) && Number.isInteger(maxResults) && maxResults > 0 && maxResults <= policy.maxResults, 'Invalid search limits');
      prune(); requireValue(grants.size + maxResults <= policy.maxSeen, 'Search result capacity reached');
      let rows, requests = 1;
      if (searchResults) rows = await searchResults({ query, maxResults, signal });
      else {
        rows = await bing(query, signal);
        const { retries, match } = searchQueryPlan(query), first = rows.slice(0, maxResults);
        if (retries.length && first.reduce((sum, row) => sum + match(row), 0) < WEAK_MATCH * (first.length || 1)) {
          requests += retries.length;
          // A retry that fails leaves the first results standing.
          const more = await Promise.all(retries.map(retry => bing(retry, signal).catch(() => [])));
          const seen = new Set();
          rows = [...rows, ...more.flat()].filter(row => !seen.has(row.url) && seen.add(row.url))
            .sort((left, right) => match(right) - match(left));
        }
      }
      signal?.throwIfAborted(); prune();
      requireValue(grants.size + maxResults <= policy.maxSeen, 'Search result capacity reached');
      const results = [];
      for (const row of rows) {
        if (results.length >= maxResults) break;
        let target;
        try { target = new URL(row.url); } catch { continue; }
        if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) continue;
        const token = crypto.randomUUID(), sourceId = `web-${results.length + 1}`;
        grants.set(token, { requester, query, url: target.href, sourceId, expiresAt: now() + policy.resultTtlMs });
        const excerpt = String(row.excerpt || row.title || '').slice(0, 1500);
        results.push({ sourceId, url: target.href, title: String(row.title || '').slice(0, 1000),
          excerpt, contentHash: await sha256Text(excerpt), retrievedAt: now(), fetchToken: token });
      }
      return { results, usage: { provider: `contributor-${service}`, requests, costMicroUsd: null } };
    },
    async extract({ source, query, maxCharacters }, { signal, requester }) {
      prune();
      const grant = grants.get(source?.fetchToken);
      requireValue(grant && grant.requester === requester && grant.query === query && grant.url === source.url
        && grant.sourceId === source.sourceId, 'Page is not an authorized search result');
      requireValue(Number.isInteger(maxCharacters) && maxCharacters > 0 && maxCharacters <= policy.maxSourceCharacters, 'Invalid passage limit');
      const page = await pageFetch(grant.url, { signal }); signal?.throwIfAborted();
      const document = extractDocumentText({ body: page.body, contentType: page.contentType });
      const passage = selectPassage({ text: document.text, query, maxCharacters });
      requireValue(passage.text.trim(), 'Page has no extractable text');
      const sha256 = await sha256Text(document.text);
      return { sourceId: grant.sourceId, url: page.url, title: document.title.slice(0, 1000), text: passage.text,
        retrievedAt: now(), contentHash: sha256, document: { url: page.url, status: page.status, contentType: page.contentType,
          characters: document.text.length, sha256, start: passage.start, end: passage.end, bytes: page.body.byteLength }, costMicroUsd: null };
    }
  });
}
