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
// Words that a question about any news can hold, so a page that has only these is not on the question's subject.
const TIMELY = new Set(('news headlines headline latest recent newest current breaking update updates today tonight yesterday now new top '
  + 'story stories week month year day any happened happening').split(' '));
const isYear = word => /^(?:19|20)\d{2}$/.test(word), isTimely = word => TIMELY.has(word.toLowerCase()) || isYear(word);
// Without accents: people leave them out of names that articles write with them. These four letters do not decompose.
const LETTERS = { '\u0142': 'l', '\u00f8': 'o', '\u0111': 'd', '\u0131': 'i' };
const plain = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\u0142\u00f8\u0111\u0131]/g, letter => LETTERS[letter]);
const WEAK_MATCH = 0.6;
const isName = (word, index) => /[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(word) || /\p{L}/u.test(word) && /\p{N}/u.test(word) || index > 0 && /\p{Lu}/u.test(word);
export function searchQueryPlan(query) {
  const all = (query.replace(/\u2019/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}_.+#'-]*/gu) || []).map(word => word.replace(/[.'-]+$/, ''));
  // Only for comparing: a question about Christie's is still asked with the whole name.
  const bare = word => word.replace(/'s$/i, '');
  const words = [...new Set(all.filter(word => !FILLER.has(bare(word).toLowerCase())))];
  const names = words.filter(word => isName(word, all.indexOf(word)));
  // Typed without capitals, a question shows no names; what it is about still leads, and not "today".
  const topics = words.filter(word => !isTimely(bare(word)));
  const leads = names.length ? names : [...(topics.length ? topics : words)].sort((a, b) => b.length - a.length);
  const stems = words.map(word => plain(bare(word)).replace(/s+$/, '') || plain(bare(word)));
  const subject = stems.filter((stem, index) => !isTimely(bare(words[index])));
  const about = stems.filter((stem, index) => !isTimely(bare(words[index])) || isYear(bare(words[index])));
  const named = stems.filter((stem, index) => names.includes(words[index]));
  const leading = lead => lead && [lead, ...words.filter(word => word !== lead)].join(' ');
  // "who designed the golden gate bridge" returns dictionaries, and so does any order of its words: ask for what follows "the".
  const the = all.findIndex(word => word.toLowerCase() === 'the'), thing = the < 0 ? '' : all.slice(the + 1).join(' ');
  const verb = thing && all.slice(0, the).some(word => words.includes(word));
  const retries = [...new Set([leading(leads.at(names.length ? -1 : 0)), ...(verb ? [] : [leading(leads.at(names.length ? 0 : -1))]), thing])]
    .filter(retry => retry && retry.toLowerCase() !== query.trim().toLowerCase()).slice(0, 2);
  const share = (wanted, row) => {
    const seen = plain(`${row.url} ${row.title} ${row.excerpt}`);
    return wanted.length ? wanted.filter(stem => seen.includes(stem)).length / wanted.length : 1;
  };
  return { retries, /** Share of the question's own words that a result's address, title and excerpt contain. */
    match: row => share(stems, row), /** The same for its subject alone, without words such as "latest" and "news". */
    subject: row => share(subject, row), /** The subject with any year it names. */ about: row => share(about, row),
    /** Its names alone. */ named: row => share(named, row) };
}
// A question about news is about dated articles, and the web feed answers it with the front pages of news sites.
const NEWS = /(?<![\p{L}\p{N}])(?:news|headlines)(?![\p{L}\p{N}])/iu;
// A name that ends in News (Newport News, Hacker News) is not a question about news.
const NAMED_NEWS = /\p{Lu}[\p{L}\p{N}.&'-]*\s+News(?![\p{L}\p{N}])/u;
const NEWS_SHARE = 0.6;
// News is recent. A question that names a year asks about its own time.
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const NAMED_YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/;
// The requester gives a search and its page reads 10 s together, so a slow news feed or a slow second question is left behind.
const SECOND_WAIT_MS = 2500;
// MSN builds its articles in the browser, so a page read finds no text there.
const UNREADABLE = /(^|\.)msn\.com$/i;
// Wikipedia's pages on what people ask about most take 2 to 3.3 MB (Mount Everest, a World Cup, an election), which reads in under 0.1 s.
const MAX_PAGE_BYTES = 4_000_000;
const pageOf = address => { try { return new URL(address); } catch { return null; } };
/** The article a news result points at: the feed links through a redirect that carries the address. */
const articleUrl = link => {
  const url = pageOf(link);
  return !url ? '' : /(^|\.)bing\.com$/i.test(url.hostname) ? url.searchParams.get('url') || '' : url.href;
};
const field = (item, key) => text(item.match(new RegExp(`<${key}>([\\s\\S]*?)</${key}>`, 'i'))?.[1] || '');

export function createPublicWebWorker({
  searchFetch = createPageFetcher({ allowedTypes: ['text/xml', 'application/xml', 'application/rss+xml'], maxBytes: 256000 }).fetchPage,
  pageFetch = createPageFetcher({ maxBytes: MAX_PAGE_BYTES }).fetchPage, now = Date.now, service = 'bing', searchResults = null
} = {}) {
  const grants = new Map();
  const prune = () => { for (const [token, grant] of grants) if (grant.expiresAt <= now()) grants.delete(token); };
  const queryValid = query => typeof query === 'string' && query.trim() && query.length <= policy.maxQueryCharacters;
  const feed = async (path, query, signal, options = {}) => {
    const url = new URL(path, 'https://www.bing.com');
    for (const [name, value] of Object.entries({ format: 'rss', q: query, ...options })) url.searchParams.set(name, value);
    const page = await searchFetch(url.href, { signal }); signal?.throwIfAborted();
    const xml = new TextDecoder().decode(page.body);
    requireValue(page.status === 200 && /<rss[\s>]/i.test(xml) && !/<!DOCTYPE|<!ENTITY/i.test(xml), 'Search did not return results');
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].map(item => item[1]);
  };
  const bing = async (query, signal) => (await feed('/search', query, signal)).map(item => ({
    url: field(item, 'link'), title: field(item, 'title'), excerpt: field(item, 'description') }));
  const bingNews = async (query, signal, options) => (await feed('/news/search', query, signal, options)).map(item => ({
    url: articleUrl(field(item, 'link')), title: field(item, 'title'), recent: now() - Date.parse(field(item, 'pubDate')) < RECENT_MS,
    excerpt: [field(item, 'description'), field(item, 'pubDate')].filter(Boolean).join(' ') })).filter((row, index, all) => {
    // Only what the requester accepts and can read, once each: one address it refuses would cost it the whole search.
    const url = pageOf(row.url);
    return url?.protocol === 'https:' && !url.username && !url.password && url.href.length <= 2048 && !UNREADABLE.test(url.hostname)
      && all.findIndex(other => other.url === row.url) === index;
  });
  /** The feed's own order is by relevance, which can be weeks old. Recent articles lead; too few of them, and the newest are asked for. */
  const latestNews = async (query, signal, lead, asked) => {
    asked(); const ranked = await bingNews(query, signal);
    if (NAMED_YEAR.test(query)) return ranked;
    const recent = ranked.filter(row => row.recent);
    if (recent.length < lead) {
      asked(); const newest = await bingNews(query, signal, { qft: 'sortbydate="1"' }).catch(() => []);
      recent.push(...newest.filter(row => row.recent && !recent.some(other => other.url === row.url)));
    }
    return [...recent, ...ranked.filter(row => !recent.some(other => other.url === row.url))];
  };
  return Object.freeze({ service, version: '1',
    async search({ query, maxResults }, { signal, requester }) {
      requireValue(queryValid(query) && Number.isInteger(maxResults) && maxResults > 0 && maxResults <= policy.maxResults, 'Invalid search limits');
      prune(); requireValue(grants.size + maxResults <= policy.maxSeen, 'Search result capacity reached');
      let rows, requests = 1;
      if (searchResults) rows = await searchResults({ query, maxResults, signal });
      else {
        const wantsNews = NEWS.test(query) && !NAMED_NEWS.test(query), lead = Math.ceil(maxResults * NEWS_SHARE);
        // Without its news a question still has the web results.
        const newsSignal = wantsNews ? AbortSignal.any([AbortSignal.timeout(SECOND_WAIT_MS), ...(signal ? [signal] : [])]) : null;
        const [web, news] = await Promise.all([bing(query, signal), wantsNews ? latestNews(query, newsSignal, lead, () => { requests += 1; }).catch(() => []) : []]);
        rows = web;
        const { retries, match, subject, about, named } = searchQueryPlan(query), first = rows.slice(0, maxResults);
        // Asked again with "news" in front, the web feed returns front pages; the articles make that retry unneeded.
        const weak = share => first.reduce((sum, row) => sum + share(row), 0) < WEAK_MATCH * (first.length || 1);
        if (news.length < lead && retries.length && (weak(match) || weak(about))) {
          requests += retries.length;
          // A retry that fails or is slow leaves the first results standing.
          const retrySignal = AbortSignal.any([AbortSignal.timeout(SECOND_WAIT_MS), ...(signal ? [signal] : [])]);
          const more = await Promise.all(retries.map(retry => bing(retry, retrySignal).catch(() => [])));
          const seen = new Set();
          rows = [...rows, ...more.flat()].filter(row => !seen.has(row.url) && seen.add(row.url))
            // Its subject first: another city's weather page can hold as many of the question's words, "today" among them.
            // Between equals, the one that holds a name: for "prime minister of Japan", Japan before Prime Video.
            .sort((left, right) => about(right) - about(left) || named(right) - named(left) || match(right) - match(left));
        }
        if (news.length) {
          const listed = new Set(news.map(row => row.url)), isFront = row => pageOf(row.url)?.pathname === '/';
          // The web feed fills a question about news with pages about something else entirely. Once an article shows that the
          // subject is found by its words, a page with none of them is left out; a misspelled subject usually leaves nothing out.
          const found = news.some(row => subject(row) > 0);
          const others = rows.filter(row => !listed.has(row.url) && (!found || subject(row) > 0));
          const close = others.filter(row => !isFront(row) && subject(row) >= WEAK_MATCH), rest = others.filter(row => !close.includes(row));
          rows = [...news.slice(0, lead), ...close, ...news.slice(lead), ...rest.filter(row => !isFront(row)), ...rest.filter(isFront)];
        } else rows = [...rows.filter(row => subject(row) > 0), ...rows.filter(row => subject(row) === 0)];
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
