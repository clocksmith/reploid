import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebAccessNetwork } from '../../packages/reploid/src/mesh/web-access-network.js';
import { createPublicWebWorker, searchQueryPlan } from '../../server/public-web-worker.js';
import { createContributorSearch } from '../../apps/poolday/host/contributor-search.js';
import { createRetrieval } from '../../packages/reploid/src/retrieval/index.js';
import { createSearchPermission, searchPermissionWording, validateSearchPermission } from '../../packages/reploid/src/chat/search-permission.js';
import { bindAuxiliaryDisclosure, createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { contributorSearchPath } from '../../packages/reploid/src/retrieval/disclosure-path.js';

const owned = [];
afterEach(async () => { await Promise.all(owned.splice(0).map(owner => owner.close())); });
const page = (body, url = 'https://example.org/article', contentType = 'text/html') => ({
  body: new TextEncoder().encode(body), url, status: 200, contentType
});
function workerPorts() {
  const searchFetch = vi.fn(async () => page('<rss><channel><item><title>Bridge &amp; tower</title><link>https://example.org/article</link><description>Opened in 1889.</description></item></channel></rss>'));
  const pageFetch = vi.fn(async () => page('<html><head><title>Original title</title></head><body><main>The tower opened in 1889.</main></body></html>'));
  return { searchFetch, pageFetch };
}
function pair(worker, { enabled = () => true, verify = async peer => `identity:${peer}`, connectedAt = 0, eventBus = null } = {}) {
  const handlers = { a: new Map(), b: new Map() }, connected = new Set(['a', 'b']), messages = [];
  const transport = id => ({
    getConnectedPeers: () => [...connected].filter(peer => peer !== id).map(id => ({ id, connectedAt })),
    onMessage: (type, fn) => handlers[id].set(type, fn),
    sendToPeer(peer, type, payload) {
      if (!connected.has(peer)) return false;
      messages.push({ from: id, peer, type, payload: structuredClone(payload) });
      queueMicrotask(() => handlers[peer].get(type)?.(id, structuredClone(payload))); return true;
    }
  });
  const a = createWebAccessNetwork({ transport: transport('a'), verifyPeer: verify });
  const b = createWebAccessNetwork({ transport: transport('b'), verifyPeer: verify, worker, enabled, eventBus });
  owned.push(a, b); b.refresh();
  return { a, b, handlers, connected, messages };
}

it('searches and extracts over the peer channel, retaining fetched-page provenance and contributor supply', async () => {
  const ports = workerPorts(), { a } = pair(createPublicWebWorker(ports));
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(1));
  const service = createContributorSearch({ network: () => a, service: 'bing' });
  const retrieval = createRetrieval(service), query = 'When did the tower open?';
  const record = await retrieval.retrieve(retrieval.pending(retrieval.request({}, query), Date.now()));
  expect(record.outcome).toBe('retrieved');
  expect(record.provider.supply).toBe('contributor');
  expect(record.sources[0]).toMatchObject({ title: 'Original title', url: 'https://example.org/article', passage: 'The tower opened in 1889.' });
  expect(ports.searchFetch).toHaveBeenCalledOnce(); expect(ports.pageFetch).toHaveBeenCalledOnce();
});

it('says how long a first offer can still take: one poll after the newest connection, and nothing once an offer is in', async () => {
  const now = Date.now(), within = network => createContributorSearch({ network: () => network, service: 'bing' }).arrivesWithin();
  const quiet = pair(null, { connectedAt: now });
  expect(within(quiet.a)).toBeGreaterThan(5000); expect(within(quiet.a)).toBeLessThanOrEqual(6000);
  expect(within(pair(null, { connectedAt: now - 7000 }).a)).toBe(0);
  // This computer's clock was set back an hour after the connection opened.
  expect(within(pair(null, { connectedAt: now + 3600000 }).a)).toBe(6000);
  const offered = pair(createPublicWebWorker(workerPorts()), { connectedAt: now });
  await vi.waitFor(() => expect(offered.a.getOffers()).toHaveLength(1));
  expect(within(offered.a)).toBe(0);
  // A contributor whose identity cannot be proved is never used, and the wait for it still ends.
  const unproved = pair(createPublicWebWorker(workerPorts()), { connectedAt: now - 7000, verify: async () => { throw new Error('no proof'); } });
  await Promise.resolve(); expect(unproved.a.getOffers()).toEqual([]); expect(within(unproved.a)).toBe(0);
  // Not connected, connected to nobody, or closed: nothing to wait for.
  expect(within(null)).toBe(0); quiet.connected.clear(); expect(within(quiet.a)).toBe(0);
  await offered.a.close(); expect(within(offered.a)).toBe(0);
});

it('offers its search to a computer as soon as that one connects, while search is on and until it closes', async () => {
  const connections = new Set(), eventBus = { on(event, listener) { expect(event).toBe('swarm:peer-connected'); connections.add(listener); return () => connections.delete(listener); } };
  const connects = peerId => { for (const listener of connections) listener({ peerId }); };
  let on = true;
  const { b, messages } = pair(createPublicWebWorker(workerPorts()), { eventBus, enabled: () => on }); messages.length = 0;
  connects('a');
  expect(messages).toEqual([{ from: 'b', peer: 'a', type: 'reploid:web-offer', payload: { service: 'bing', version: '1' } }]);
  on = false; messages.length = 0; connects('a'); expect(messages).toEqual([]);
  await b.close(); expect(connections.size).toBe(0);
});

it('requires the named search contributor in the permission independently of execution recipients', () => {
  const grant = createSearchPermission({ id: 'grant', networkId: 'mesh', threadId: 'thread', searchProvider: 'contributor-bing',
    searchPeer: 'identity:b', query: 'query', recipients: ['model-provider'], wording: searchPermissionWording('contributor-bing'), grantedAt: 1 });
  expect(validateSearchPermission(grant)).toEqual(grant);
  expect(() => validateSearchPermission({ ...grant, searchPeer: null })).toThrow();
});

it('refuses a different contributor after retrieval is prepared, without sending the query', async () => {
  let enabled = true;
  const ports = workerPorts(), { a, b } = pair(createPublicWebWorker(ports), { enabled: () => enabled });
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(1));
  const service = createContributorSearch({ network: () => a, service: 'bing' }), retrieval = createRetrieval(service);
  const record = retrieval.pending(retrieval.request({}, 'Question'), Date.now());
  enabled = false; b.refresh();
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(0));
  const result = await retrieval.retrieve(record);
  expect(result.outcome).toBe('failed');
  expect(ports.searchFetch).not.toHaveBeenCalled();
});

it('binds extracted URLs, queries and requester identity to returned results; expired grants refuse', async () => {
  let now = 1000;
  const ports = workerPorts(), worker = createPublicWebWorker({ ...ports, now: () => now });
  const { results: [source] } = await worker.search({ query: 'tower', maxResults: 1 }, { requester: 'a' });
  for (const [changed, requester, query] of [[{ ...source, url: 'http://localhost/' }, 'a', 'tower'], [source, 'b', 'tower'], [source, 'a', 'different']]) {
    await expect(worker.extract({ source: changed, query, maxCharacters: 100 }, { requester })).rejects.toThrow('authorized');
  }
  now += 60001;
  await expect(worker.extract({ source, query: 'tower', maxCharacters: 100 }, { requester: 'a' })).rejects.toThrow('authorized');
  expect(ports.pageFetch).not.toHaveBeenCalled();
});

// Recorded from Bing's feed on 2026-12-23: the first word alone decided the results.
it('asks again with the names in front when the first results miss the question, and keeps the best matches', async () => {
  const rss = rows => page(`<rss><channel>${rows.map(([link, title]) => `<item><title>${title}</title><link>${link}</link><description></description></item>`).join('')}</channel></rss>`);
  const bank = ['https://current.com/', 'Current | Future of Banking'], releases = ['https://nodejs.org/en/about/previous-releases', 'Node.js Releases: current and LTS version'];
  const asked = [];
  const searchFetch = vi.fn(async url => {
    const query = new URL(url).searchParams.get('q'); asked.push(query);
    if (query.startsWith('LTS')) throw new Error('unavailable');
    return rss(query.startsWith('Node.js') ? [releases, bank] : [bank]);
  });
  const worker = createPublicWebWorker({ searchFetch });
  const { results, usage } = await worker.search({ query: 'current LTS version of Node.js', maxResults: 1 }, { requester: 'a' });
  expect(asked).toEqual(['current LTS version of Node.js', 'Node.js current LTS version', 'LTS current version Node.js']);
  expect(results.map(row => row.url)).toEqual([releases[0]]);
  expect(usage.requests).toBe(3);
  searchFetch.mockClear();
  // Results that already answer the question keep the service's order and cost one request.
  const good = await worker.search({ query: 'Node.js LTS version', maxResults: 1 }, { requester: 'a' });
  expect([good.results[0].url, good.usage.requests, searchFetch.mock.calls.length]).toEqual([releases[0], 1, 1]);
});

it('puts a page on the question\'s subject before one that shares only its other words', async () => {
  // Bing answered "what is the weather in Boston today" with the pages of an Arizona town on 2026-12-24.
  const rss = rows => page(`<rss><channel>${rows.map(([link, title]) => `<item><title>${title}</title><link>${link}</link><description></description></item>`).join('')}</channel></rss>`);
  const town = ['https://weather.example/sierra-vista', 'Sierra Vista weather today'], other = ['https://weather.example/tucson', 'Tucson weather today'];
  const boston = ['https://weather.example/boston', 'Boston weather forecast'];
  const worker = createPublicWebWorker({ searchFetch: async url => rss(new URL(url).searchParams.get('q').startsWith('Boston') ? [boston] : [town, other]) });
  const { results } = await worker.search({ query: 'what is the weather in Boston today', maxResults: 2 }, { requester: 'a' });
  expect(results.map(row => row.url)).toEqual([boston[0], town[0]]);
  // Between pages that hold as much of the subject, the one with a name leads.
  const video = ['https://video.example/prime', 'Prime Video now'], japan = ['https://japan.example/', 'Japan travel guide'];
  const second = createPublicWebWorker({ searchFetch: async url => rss(new URL(url).searchParams.get('q').startsWith('Japan') ? [japan] : [video]) });
  expect((await second.search({ query: 'who is the prime minister of Japan now', maxResults: 2 }, { requester: 'a' })).results.map(row => row.url))
    .toEqual([japan[0], video[0]]);
  // Without capitals there is no name to lead with; the place still does, and "today" does not.
  const asked = [], lower = createPublicWebWorker({ searchFetch: async url => { const query = new URL(url).searchParams.get('q'); asked.push(query);
    return rss(query.startsWith('boston') ? [boston] : [town, other]); } });
  expect((await lower.search({ query: 'what is the weather in boston today', maxResults: 1 }, { requester: 'a' })).results[0].url).toBe(boston[0]);
  expect(asked).toEqual(['what is the weather in boston today', 'weather boston today', 'boston weather today']);
});

it('keeps the page of the year a question names in front, and its first results when asking again takes too long', async () => {
  const rss = rows => page(`<rss><channel>${rows.map(([link, title]) => `<item><title>${title}</title><link>${link}</link><description></description></item>`).join('')}</channel></rss>`);
  const right = ['https://cup.example/2022', '2022 FIFA World Cup'], wrong = ['https://cup.example/1998', 'World Cup 1998: who won'], bank = ['https://bank.example/', 'Bank'];
  const late = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
  try {
    const search = async first => (await createPublicWebWorker({ searchFetch: async (url, { signal }) => { signal?.throwIfAborted();
      return rss(new URL(url).searchParams.get('q').startsWith('who') ? first : [right, wrong]); } })
      .search({ query: 'who won the 2022 World Cup', maxResults: 3 }, { requester: 'a' })).results.map(row => row.url);
    expect(await search([bank])).toEqual([right[0], wrong[0], bank[0]]);
    late.mockImplementation(() => AbortSignal.abort());
    expect(await search([bank])).toEqual([bank[0]]);
  } finally { late.mockRestore(); }
});

it('answers a question about news with dated articles first and front pages last, leaving out what the requester cannot read', async () => {
  const item = (title, link, extra = '') => `<item><title>${title}</title><link>${link}</link><description>About ${title}.</description>${extra}</item>`;
  const today = '<pubDate>Wed, 23 Dec 2026 09:50:00 GMT</pubDate>';
  const redirect = address => `http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=${encodeURIComponent(address)}&amp;c=1`;
  const feeds = { '/search': [item('Front page', 'https://news.example/'), item('AMD quote', 'https://money.example/quote/AMD')],
    '/news/search': [item('Chips up', redirect('https://money.example/chips-up'), today),
      item('Unreadable', redirect('https://www.msn.com/en-us/money/a')), item('Broken', 'not an address'),
      item('Script', redirect('javascript:alert(1)')), item('Plain', redirect('http://money.example/plain')), item('Long', redirect(`https://money.example/${'a'.repeat(2048)}`)),
      item('Second', redirect('https://money.example/second'), today), item('Second again', redirect('https://money.example/second')),
      item('Third', redirect('https://money.example/third'), today)] };
  let newsDown = false;
  const searchFetch = vi.fn(async address => {
    const { hostname, pathname } = new URL(address);
    expect(hostname).toBe('www.bing.com');
    if (newsDown && pathname === '/news/search') throw new Error('down');
    return page(`<rss><channel>${feeds[pathname].join('')}</channel></rss>`, address, 'application/xml');
  });
  const now = () => Date.parse('2026-12-24T00:00:00Z');
  const search = query => createPublicWebWorker({ searchFetch, now }).search({ query, maxResults: 5 }, { requester: 'r' });
  const { results, usage } = await search('latest news on AMD');
  expect(results.map(result => result.url)).toEqual(['https://money.example/chips-up', 'https://money.example/second',
    'https://money.example/third', 'https://money.example/quote/AMD', 'https://news.example/']);
  expect(results[0].excerpt).toBe('About Chips up. Wed, 23 Dec 2026 09:50:00 GMT');
  // Enough articles make the reordered retry unneeded.
  expect(usage.requests).toBe(2);
  // The feed is asked only about news, and a question still has its web results when the feed fails.
  searchFetch.mockClear();
  for (const query of ['newsletter layout for AMD', 'What is the population of Newport News, Virginia?', 'CSS headline font size']) await search(query);
  expect(searchFetch.mock.calls.some(([address]) => address.includes('/news/'))).toBe(false);
  // A feed that never answers is left behind, well inside the requester's own limit.
  const hanging = vi.fn((address, { signal }) => new URL(address).pathname === '/search' ? searchFetch(address)
    : new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason)); }));
  const started = performance.now();
  expect((await createPublicWebWorker({ searchFetch: hanging }).search({ query: 'AMD news', maxResults: 5 }, { requester: 'r' })).results).toHaveLength(2);
  expect(performance.now() - started).toBeLessThan(4000);
  newsDown = true;
  expect((await search('AMD news')).results.map(result => result.url)).toContain('https://money.example/quote/AMD');
});

it('leads with recent articles, asking for the newest when the most relevant are old, unless the question names a year', async () => {
  const item = (name, date) => `<item><title>${name}</title><link>https://money.example/${name}</link><description>About ${name}.</description><pubDate>${date}</pubDate></item>`;
  const november = 'Fri, 27 Nov 2026 23:17:00 GMT', today = 'Wed, 23 Dec 2026 09:22:00 GMT';
  let newestDown = false;
  const searchFetch = vi.fn(async address => {
    const { pathname, searchParams } = new URL(address), newest = searchParams.get('qft');
    if (newest && newestDown) throw new Error('down');
    const items = pathname === '/search' ? [] : newest ? [item('today-1', today), item('today-2', today), item('old-news-2', november)]
      : [item('old-news-1', november), item('today-1', today), item('today-2', undefined)];
    return page(`<rss><channel>${items.join('')}</channel></rss>`, address, 'application/xml');
  });
  const search = async query => {
    searchFetch.mockClear();
    const worker = createPublicWebWorker({ searchFetch, now: () => Date.parse('2026-12-24T00:00:00Z') });
    const { results, usage } = await worker.search({ query, maxResults: 5 }, { requester: 'r' });
    expect(usage.requests).toBe(searchFetch.mock.calls.length);
    return results.map(result => result.title);
  };
  expect(await search('news on nvda')).toEqual(['today-1', 'today-2', 'old-news-1']);
  expect(new URL(searchFetch.mock.calls.at(-1)[0]).hostname).toBe('www.bing.com');
  expect(await search('news on nvda in 2024')).toEqual(['old-news-1', 'today-1', 'today-2']);
  newestDown = true;
  expect(await search('news on nvda')).toEqual(['today-1', 'old-news-1', 'today-2']);
});

describe('results and the subject of a question', () => {
  const item = ([title, link]) => `<item><title>${title}</title><link>${link}</link><description></description></item>`;
  const articles = (subject, count) => Array.from({ length: count }, (_, n) => [`${subject} story ${n + 1}`, `https://paper.example/${n + 1}`]);
  const search = async (query, { web, news = [] }) => {
    const searchFetch = async address => page(`<rss><channel>${(new URL(address).pathname === '/search' ? web : news).map(item).join('')}</channel></rss>`, address, 'application/xml');
    return (await createPublicWebWorker({ searchFetch }).search({ query, maxResults: 5 }, { requester: 'r' })).results.map(row => new URL(row.url).pathname.slice(1));
  };
  const films = ['Latest Bollywood News Today', 'https://films.example/films'], taco = ['Taco - Wikipedia', 'https://wiki.example/taco'], menu = ['Taco Bell menu', 'https://food.example/menu'];

  it('puts further articles before pages that only partly name it, and leaves out pages that do not', async () => {
    expect(await search('Taco Bell news today', { web: [films, taco, menu], news: articles('Taco Bell', 5) })).toEqual(['1', '2', '3', 'menu', '4']);
    expect(await search('Taco Bell news today', { web: [films, taco, menu], news: articles('Taco Bell', 1) })).toEqual(['1', 'menu', 'taco']);
  });
  it('knows the subject however the question is put', async () => {
    const web = [films, ['Tesla recalls two models', 'https://cars.example/recall'], ['Tesla opens a plant', 'https://cars.example/plant']];
    for (const query of ["What's the latest news on Tesla?", 'What\u2019s the latest news on Tesla?', "Tesla's latest news", 'Tesla news this week', 'top news stories about Tesla',
      'What happened with Tesla in the news', 'Tesla news 2026', 'any news about Tesla']) {
      expect([query, await search(query, { web, news: articles('Tesla', 1) })]).toEqual([query, ['1', 'recall', 'plant']]);
    }
    // The words around it do not dilute it: a page that names it comes before the fourth article.
    expect(await search('top Tesla stories in the news this week in 2026', { web, news: articles('Tesla', 5) })).toEqual(['1', '2', '3', 'recall', 'plant']);
    expect(await search('Wroclaw news', { web: [films, ['Wroc\u0142aw', 'https://wiki.example/city']], news: articles('Wroclaw', 1) })).toEqual(['1', 'city']);
    expect(await search('Beyonce news', { web: [films, ['Beyonc\u00e9 tour', 'https://music.example/tour']], news: articles('Beyonc\u00e9', 1) })).toEqual(['1', 'tour']);
  });
  it('leaves nothing out when no article shows that the subject is found by its words', async () => {
    const web = [films, ['Tesla recalls two models', 'https://cars.example/recall']];
    for (const query of ['tessla news', '\u6771\u4eac\u306e\u5730\u9707 news', 'latest news', "What's today's news?"]) expect((await search(query, { web, news: articles('Tesla', 1) })).sort()).toEqual(['1', 'films', 'recall']);
  });
  it('puts pages that do not name it last when the question is not about news', async () => {
    expect(await search('Lisbon weather', { web: [['Lisbon weather', 'https://a.example/a'], ['Bank', 'https://b.example/b'], ['Weather in Lisbon', 'https://c.example/c']] })).toEqual(['a', 'c', 'b']);
  });
});
it('asks for the thing itself when a question\'s other words return dictionaries', async () => {
  // Bing answered all of these with dictionary pages or the South Korean won on 2026-12-24, in any order of their words.
  expect(searchQueryPlan('who designed the golden gate bridge').retries).toEqual(['designed golden gate bridge', 'golden gate bridge']);
  expect(searchQueryPlan('Who won the Super Bowl this year?').retries).toEqual(['Bowl won Super year', 'Super Bowl this year']);
  expect(searchQueryPlan('how long is the golden gate bridge').retries).toContain('golden gate bridge');
  // With nothing before "the", it only fills a place that is free: a second order of the words stays.
  expect(searchQueryPlan('what is the best pizza in Chicago').retries).toEqual(['Chicago best pizza', 'best pizza in Chicago']);
  expect(searchQueryPlan('what is the weather in boston today').retries).toEqual(['weather boston today', 'boston weather today']);
  for (const none of ['the', 'who won the', 'the who?']) expect(searchQueryPlan(none).retries).not.toContain('');
  const rss = rows => page(`<rss><channel>${rows.map(([link, title]) => `<item><title>${title}</title><link>${link}</link><description></description></item>`).join('')}</channel></rss>`);
  const bridge = ['https://bridge.example/', 'Golden Gate Bridge'], words = ['https://dictionary.example/', 'DESIGNED | English meaning'];
  const worker = createPublicWebWorker({ searchFetch: async url => rss(new URL(url).searchParams.get('q') === 'golden gate bridge' ? [bridge] : [words]) });
  const { results, usage } = await worker.search({ query: 'who designed the golden gate bridge', maxResults: 2 }, { requester: 'a' });
  expect(results.map(row => row.url)).toEqual([bridge[0], words[0]]);
  expect(usage.requests).toBe(3);
});

it('retries with whole names in front, and never a query it cannot reorder', () => {
  expect(searchQueryPlan('tower').retries).toEqual([]);
  expect(searchQueryPlan("latest news on Dick's Sporting Goods").retries).toContain("Dick's latest news Sporting Goods");
  expect(searchQueryPlan('東京の人口').retries).toEqual([]);
  expect(searchQueryPlan('???').retries).toEqual([]);
  expect(searchQueryPlan('???').match({ url: 'https://a.example/', title: '', excerpt: '' })).toBe(1);
});

it('cancels the worker, refuses replay and never accepts another peer response', async () => {
  let entered, cancelled = false;
  const began = new Promise(resolve => { entered = resolve; });
  const worker = { service: 'bing', version: '1', search: vi.fn((args, { signal }) => new Promise((resolve, reject) => {
    entered(); signal.addEventListener('abort', () => { cancelled = true; reject(signal.reason); }, { once: true });
  })) };
  const { a, handlers, messages } = pair(worker);
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(1));
  const controller = new AbortController();
  const result = a.request(a.getOffers()[0], 'search', { query: 'question', maxResults: 1 }, controller.signal);
  const rejected = expect(result).rejects.toThrow(); await began;
  const request = messages.find(message => message.type === 'reploid:web-request').payload;
  handlers.a.get('reploid:web-response')('intruder', { requestId: request.requestId, result: 'forged' });
  controller.abort(new Error('Stopped')); await rejected;
  await vi.waitFor(() => expect(cancelled).toBe(true));
  handlers.b.get('reploid:web-request')('a', request);
  expect(worker.search).toHaveBeenCalledOnce();
});

it('routes browser Google results under the exact service and rejects a changed service from the same peer', async () => {
  const ports = workerPorts(), worker = createPublicWebWorker({ ...ports, service: 'google-browser' });
  const { a, handlers } = pair(worker);
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(1));
  const service = createContributorSearch({ network: () => a });
  expect(service.provider.searchProvider).toBe('contributor-google-browser');
  const offer = a.getOffers()[0], providerId = service.provider.id;
  const grant = createSearchPermission({ id: 'g', networkId: 'n', threadId: 't', searchProvider: service.provider.searchProvider,
    searchPeer: offer.participantId, query: 'tower', recipients: [], wording: searchPermissionWording(service.provider.searchProvider), grantedAt: 1 });
  expect(grant.searchPeer).toBe(offer.participantId);
  expect(() => validateSearchPermission({ ...grant, searchPeer: null })).toThrow();
  const retrieval = createRetrieval(service);
  expect((await retrieval.retrieve(retrieval.pending(retrieval.request({}, 'tower'), Date.now()))).outcome).toBe('retrieved');
  handlers.a.get('reploid:web-offer')('b', { service: 'bing', version: '1' });
  await vi.waitFor(() => expect(a.getOffers()[0].service).toBe('bing'));
  await expect(a.request(offer, 'search', { query: 'tower', maxResults: 1 })).rejects.toThrow('changed');
  await expect(service.provider.search('tower', { maxResults: 1 }, undefined, { providerId })).rejects.toThrow('changed');
});

it('waits for the selected browser service after reload instead of silently using legacy RSS', () => {
  let offers = [{ service: 'bing', version: '1', participantId: 'legacy' }];
  const service = createContributorSearch({ network: () => ({ getOffers: () => offers }) });
  expect(service.available()).toBe(false);
  offers.push({ service: 'google-browser', version: '1', participantId: 'browser' });
  expect(service.available()).toBe(true); expect(service.qualified()).toBe(true); expect(service.provider.searchPeer).toBe('browser');
  offers = [offers[0]]; expect(service.available()).toBe(false); expect(service.qualified()).toBe(false);
});

const hop = recipient => ({ recipient, placement: 'remote', disclosure: 'plaintext' });

it('names the contributor and the installed search service as the recipients of a query, and the page site for a read', () => {
  const search = { operation: 'search', id: 'reploid.contributor-search/p/google-browser/1', version: '1' };
  expect(contributorSearchPath(search, { contributor: 'p', service: 'google-browser' }))
    .toEqual({ schema: 'reploid.auxiliary-path/v1', id: search.id, version: '1', hops: [hop('p'), hop('https://www.google.com')] });
  expect(contributorSearchPath({ ...search, id: 'bing' }, { contributor: 'p', service: 'bing' }).hops[1]).toEqual(hop('https://www.bing.com'));
  const extract = { operation: 'extract', id: 'reploid.contributor-page-extract', version: '1', resourceOrigin: 'https://example.org' };
  expect(contributorSearchPath(extract, { contributor: 'p', service: 'bing' }).hops).toEqual([hop('p'), hop('https://example.org')]);
  expect(() => contributorSearchPath(search, { contributor: 'p', service: 'advertised-elsewhere' })).toThrow('unknown contributor search service');
  expect(() => contributorSearchPath(search, { contributor: '', service: 'bing' })).toThrow('identified search contributor');
  expect(() => contributorSearchPath({ ...extract, resourceOrigin: 'http://example.org' }, { contributor: 'p', service: 'bing' })).toThrow('HTTPS');
  expect(() => contributorSearchPath({ ...search, operation: 'check' }, { contributor: 'p', service: 'bing' })).toThrow('unsupported');
});

it('retrieves only after every recipient of the search and of each page read is bound to the answer policy', async () => {
  const ports = workerPorts(), { a } = pair(createPublicWebWorker({ ...ports, service: 'google-browser' }));
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(1));
  const service = createContributorSearch({ network: () => a }), contributor = a.getOffers()[0].participantId;
  expect(service.qualified()).toBe(true);
  const bound = [], open = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
  const retrieval = createRetrieval(service);
  const record = await retrieval.retrieve(retrieval.pending(retrieval.request({}, 'When did the tower open?'), Date.now()), null,
    { beforeDisclosure: async (detail, path) => { const binding = await bindAuxiliaryDisclosure(open, detail, path); bound.push(binding.path); return binding; } });
  expect(record.outcome).toBe('retrieved');
  expect(bound.map(path => [path.operation, path.complete, path.hops.map(item => item.recipient)])).toEqual([
    ['search', true, [contributor, 'https://www.google.com']],
    ['extract', true, [contributor, 'https://example.org']],
  ]);
});

it('sends nothing when the answer policy does not name the search contributor', async () => {
  const ports = workerPorts(), { a } = pair(createPublicWebWorker({ ...ports, service: 'google-browser' }));
  await vi.waitFor(() => expect(a.getOffers()).toHaveLength(1));
  const service = createContributorSearch({ network: () => a }), retrieval = createRetrieval(service);
  const named = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: ['someone-else'] } });
  const record = await retrieval.retrieve(retrieval.pending(retrieval.request({}, 'Question'), Date.now()), null,
    { beforeDisclosure: (detail, path) => bindAuxiliaryDisclosure(named, detail, path) });
  expect(record.outcome).toBe('failed');
  expect(ports.searchFetch).not.toHaveBeenCalled(); expect(ports.pageFetch).not.toHaveBeenCalled();
});

it('uses the first preferred service a contributor offers and names that one service everywhere', () => {
  let offers = [{ service: 'bing', version: '1', participantId: 'rss' }];
  const service = createContributorSearch({ network: () => ({ getOffers: () => offers }), service: ['google-browser', 'bing'] });
  expect(service.qualified()).toBe(true);
  expect(service.provider.searchProvider).toBe('contributor-bing'); expect(service.provider.searchPeer).toBe('rss');
  expect(service.provider.describeDisclosure({ operation: 'search', id: service.provider.id, version: '1' }).hops.map(item => item.recipient)).toEqual(['rss', 'https://www.bing.com']);
  offers = [...offers, { service: 'google-browser', version: '1', participantId: 'browser' }];
  expect(service.provider.searchProvider).toBe('contributor-google-browser'); expect(service.provider.searchPeer).toBe('browser');
  expect(service.provider.describeDisclosure({ operation: 'search', id: service.provider.id, version: '1' }).hops.map(item => item.recipient)).toEqual(['browser', 'https://www.google.com']);
  offers = []; expect(service.qualified()).toBe(false); expect(service.provider.searchProvider).toBe('contributor-google-browser');
});
