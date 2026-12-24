// @vitest-environment happy-dom
// Web search through a remote MCP server: the Streamable HTTP exchange, tool choice, result parsing and
// the permission rules, with results run through the library's retrieval. The server here is a fake.
import { describe, expect, it } from 'vitest';
import { projectWebSearch } from '../../apps/poolday/host/decisions/settings.js';
import { createWebSearch, defaultSearchCovers, parseSearchResults, chooseSearchTool } from '../../apps/poolday/host/web-search.js';
import { createScopedReploidStorage } from '../../shared/instance.js';
import { readSearchJson, parseSearchJson, SEARCH_RESPONSE_BYTES } from '../../shared/infrastructure/search-response.js';
import { WEB_SEARCH_STORAGE_KEY } from '../../apps/poolday/host/web-search.js';
import { createMcpClient } from '../../apps/poolday/host/mcp-client.js';
import { createRetrieval } from '../../packages/reploid/src/retrieval/index.js';
import { createSettingsServices } from '../../apps/poolday-ui/src/features/settings/infrastructure/hostSettings';
import { memoryStorage } from '../helpers/memory-storage.js';

const SEARCH_TOOL = { name: 'web_search', inputSchema: { type: 'object', properties: { query: { type: 'string' }, numResults: { type: 'number' } }, required: ['query'] } };
const EXA_TEXT = 'Title: Doppler WebGPU\nURL: https://example.org/doppler\nText: Doppler runs models in the browser with WebGPU.\n\n'
  + 'Title: Reploid\nURL: https://example.org/reploid\nText: Reploid shares capacity between browsers.';

/** A fake MCP server: answers initialize as an event stream, everything else as JSON, and requires its session id. */
function fakeServer({ text = EXA_TEXT } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ method: body.method, session: init.headers['Mcp-Session-Id'] || null, auth: init.headers.Authorization || null, params: body.params });
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (body.method !== 'initialize' && init.headers['Mcp-Session-Id'] !== 'session-1') return new Response('missing session', { status: 400 });
    const result = body.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake' } }
      : body.method === 'tools/list' ? { tools: [{ name: 'fetch_page', inputSchema: { properties: { url: { type: 'string' } } } }, SEARCH_TOOL] }
        : { content: [{ type: 'text', text }] };
    const message = JSON.stringify({ jsonrpc: '2.0', id: body.id, result });
    return body.method === 'initialize'
      ? new Response(`event: message\ndata: ${message}\n\n`, { headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'session-1' } })
      : new Response(message, { headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls };
}

describe('MCP web search', () => {
  it('enables built-in search without an MCP URL, persists the preference, and never calls the MCP provider', async () => {
    const storage = memoryStorage(), server = fakeServer(), webSearch = createWebSearch({ storage, fetch: server.fetch });
    const search = { available: () => true, state: () => ({ state: 'ready', provider: 'brave', message: '' }), subscribe: callback => { callback(); return () => {}; } };
    // The Settings switch, as the React Settings pane drives it (features/settings/infrastructure/hostSettings.ts).
    const port = createSettingsServices({ host: { webSearch, search } }).webSearch;
    const dispose = port.subscribe(() => {});
    expect(port.getState().disabled).toBe(false); port.setEnabled(!port.getState().enabled, port.getState().recipientKey);
    expect(port.getState().enabled).toBe(true);
    expect(createWebSearch({ storage }).state()).toMatchObject({ enabled: true, url: '' });
    expect(webSearch.enabled()).toBe(false); // This method authorizes only the personal MCP route.
    await expect(webSearch.provider.search('private query', { maxResults: 3 })).rejects.toThrow('Web search is off');
    expect(server.calls).toEqual([]);
    port.setEnabled(false); expect(webSearch.state().enabled).toBe(false);
    dispose();
  });
  it('searches through the MCP session and yields sources the retrieval library accepts', async () => {
    const server = fakeServer();
    const search = createWebSearch({ storage: memoryStorage(), fetch: server.fetch, now: () => 1000 });
    search.configure({ url: 'https://search.example.net/mcp', token: 'secret' });
    search.setEnabled(true);
    const retrieval = createRetrieval({ provider: search.provider, now: () => 1000 });
    const record = await retrieval.retrieve(retrieval.pending(retrieval.request({}, 'How does Doppler run models?'), 1000));
    expect(record.outcome).toBe('retrieved');
    expect(record.provider.id).toBe('mcp-web-search:search.example.net');
    expect(record.sources.map(source => source.url)).toEqual(['https://example.org/doppler', 'https://example.org/reploid']);
    expect(server.calls.map(call => call.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
    expect(server.calls.slice(1).every(call => call.session === 'session-1' && call.auth === 'Bearer secret')).toBe(true);
    expect(server.calls.at(-1).params).toEqual({ name: 'web_search', arguments: { query: 'How does Doppler run models?', numResults: 5 } });
  });

  it('rebinds a same-host tool change even when both approvals have the same timestamp', () => {
    const storage = memoryStorage(), search = createWebSearch({ storage, now: () => 1000 });
    search.configure({ url: 'https://search.example/mcp', tool: 'first' });
    search.setEnabled(true);
    const first = search.provider.version;
    const secondTab = createWebSearch({ storage, now: () => 1000 });
    expect(secondTab.provider.version).toBe(first);
    search.configure({ url: 'https://search.example/mcp', tool: 'second' }); search.setEnabled(true);
    expect(search.provider.version).not.toBe(first);
    expect(secondTab.provider.version).toBe(search.provider.version);
    search.close(); secondTab.close();
  });

  it('sends nothing while off, and a new server turns it off', async () => {
    const server = fakeServer();
    const search = createWebSearch({ storage: memoryStorage(), fetch: server.fetch });
    expect(() => search.setEnabled(true)).toThrow('Add an MCP server URL first');
    search.configure({ url: 'https://one.example/mcp' }); search.setEnabled(true);
    search.configure({ url: 'https://two.example/mcp' });
    expect(search.enabled()).toBe(false);
    await expect(search.provider.search('q', { maxResults: 3, maxSourceCharacters: 1200 })).rejects.toThrow('Web search is off');
    expect(server.calls).toEqual([]);
    expect(() => search.configure({ url: 'http://search.example/mcp' })).toThrow(/https/);
  });

  it('reads JSON result lists and markdown links, and picks the search tool', () => {
    expect(parseSearchResults({ content: [{ type: 'text', text: JSON.stringify({ results: [{ title: 'A', url: 'https://a.example', snippet: 'Alpha.' }] }) }] }))
      .toEqual([{ url: 'https://a.example', title: 'A', excerpt: 'Alpha.' }]);
    expect(parseSearchResults({ content: [{ type: 'text', text: '1. [Beta page](https://b.example) Beta text.' }] }))
      .toEqual([{ url: 'https://b.example', title: 'Beta page', excerpt: 'Beta text.' }]);
    expect(chooseSearchTool([{ name: 'fetch_page', inputSchema: {} }, SEARCH_TOOL])).toEqual({ name: 'web_search', query: 'query', count: 'numResults' });
  });
});

it('keeps the token in this tab, revokes an old saved credential and clears it when switching recipients', () => {
  const storage = memoryStorage();
  storage.setItem(WEB_SEARCH_STORAGE_KEY, JSON.stringify({ enabled: true, url: 'https://one.example/mcp', token: 'old-credential' }));
  const search = createWebSearch({ storage });
  expect(search.state()).toMatchObject({ enabled: false, hasToken: false });
  expect(storage.getItem(WEB_SEARCH_STORAGE_KEY)).not.toContain('old-credential');
  search.configure({ token: 'new-credential' });
  search.setEnabled(true);
  expect(storage.getItem(WEB_SEARCH_STORAGE_KEY)).not.toContain('new-credential');
  expect(createWebSearch({ storage }).enabled()).toBe(false);
  search.configure({ url: 'https://two.example/mcp' });
  expect(search.state()).toMatchObject({ hasToken: false, enabled: false });
});

it('removes a legacy credential from its original storage key when opening a named instance', () => {
  const raw = memoryStorage();
  raw.setItem(WEB_SEARCH_STORAGE_KEY, JSON.stringify({ enabled: true, url: 'https://mcp.example', tool: 'search', token: 'old-secret' }));
  const search = createWebSearch({ storage: createScopedReploidStorage(raw, 'second') });
  expect(search.state()).toMatchObject({ enabled: false, needsToken: true, url: 'https://mcp.example' });
  expect(raw.getItem(WEB_SEARCH_STORAGE_KEY)).not.toContain('old-secret');
  expect(createWebSearch({ storage: raw }).enabled()).toBe(false);
});

it('stops a search when consent cannot be read and makes a failed save visible', async () => {
  const storage = memoryStorage(), server = fakeServer(), search = createWebSearch({ storage, fetch: server.fetch });
  search.configure({ url: 'https://mcp.example' });
  search.setEnabled(true);
  const get = storage.getItem, set = storage.setItem;
  storage.getItem = () => { throw Error('Storage denied'); };
  expect(search.state()).toMatchObject({ enabled: false, requested: true, storageUnavailable: true });
  await expect(search.provider.search('question', {})).rejects.toThrow(/off/);
  expect(server.calls).toHaveLength(0);
  storage.getItem = get;
  expect(search.enabled()).toBe(true);
  storage.setItem = () => { throw Error('Cannot save'); };
  expect(() => search.setEnabled(false)).toThrow(/off in this tab/);
  expect(search.enabled()).toBe(false);
  storage.setItem = set;
  search.setEnabled(false);
  expect(createWebSearch({ storage }).enabled()).toBe(false);
});

it('bounds ordinary JSON, nested tool results and streamed event replies before parsing', async () => {
  const deep = '['.repeat(65) + '1' + ']'.repeat(65);
  expect(() => parseSearchResults({ content: [{ type: 'text', text: deep }] })).toThrow(/nesting/);
  expect(parseSearchJson(JSON.stringify({ text: 'a [brace] in a string' }))).toEqual({ text: 'a [brace] in a string' });
  await expect(readSearchJson(new Response(deep))).rejects.toThrow(/nesting/);
  let cancelled = false;
  const client = createMcpClient({ url: 'https://search.example/mcp', fetch: async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(SEARCH_RESPONSE_BYTES / 2 + 1)); },
    cancel() { cancelled = true; }
  }), { headers: { 'content-type': 'text/event-stream' } }) });
  await expect(client.listTools()).rejects.toThrow(/byte limit/);
  expect(cancelled).toBe(true);
});

it('binds the Settings switch to the visible built-in recipient and keeps an opt-in through an outage', () => {
  const storage = memoryStorage(), webSearch = createWebSearch({ storage });
  let provider = 'brave';
  let changed;
  const search = { available: () => !!provider, state: () => ({ provider }), subscribe(callback) { changed = callback; return () => {}; } };
  const service = createSettingsServices({ host: { webSearch, search } }), port = service.webSearch;
  const off = port.subscribe(() => {});
  const previous = port.getState();
  port.setEnabled(true, previous.recipientKey);
  expect(port.getState()).toMatchObject({ requested: true, effective: true });
  provider = ''; changed();
  expect(port.getState()).toMatchObject({ requested: true, effective: null, fix: 'Add server' });
  provider = 'contributor-bing'; changed();
  expect(port.getState()).toMatchObject({ requested: false, effective: false });
  expect(() => port.setEnabled(true, previous.recipientKey)).toThrow(/recipient/);
  provider = 'brave'; changed();
  expect(port.getState()).toMatchObject({ requested: true, effective: true });
  off(); service.dispose();
});

it('requires a fresh review when another tab changes the tool on the same server', () => {
  const storage = memoryStorage(), first = createWebSearch({ storage }), second = createWebSearch({ storage });
  first.configure({ url: 'https://one.example/mcp', tool: 'first' });
  const services = createSettingsServices({ host: { webSearch: first } }), port = services.webSearch;
  const unsubscribe = port.subscribe(() => {});
  const previous = port.getState().recipientKey;
  second.configure({ tool: 'second' });
  expect(() => port.setEnabled(true, previous)).toThrow(/recipient/);
  expect(second.enabled()).toBe(false);
  expect(() => port.configure({ url: 'https://one.example/mcp', tool: 'first' }, previous)).toThrow(/recipient/);
  expect(() => port.check(previous)).toThrow(/recipient/);
  expect(first.state().tool).toBe('second');
  port.setEnabled(true, port.getState().recipientKey);
  expect(second.enabled()).toBe(true);
  unsubscribe(); services.dispose();
});

it('rechecks same-origin storage before sending and clears old credentials across tabs', async () => {
  const storage = memoryStorage(), server = fakeServer(), events = new EventTarget();
  const first = createWebSearch({ storage, eventTarget: events, fetch: server.fetch });
  first.configure({ url: 'https://one.example/mcp', tool: 'web_search', token: 'one' });
  first.setEnabled(true);
  const second = createWebSearch({ storage });
  expect(second.state()).toMatchObject({ requested: true, enabled: false, needsToken: true, hasToken: false });
  expect(() => second.setEnabled(true)).toThrow(/access token/);
  second.configure({ token: 'two' });
  second.setEnabled(true);
  const notify = [];
  first.subscribe(state => notify.push(state));
  events.dispatchEvent(Object.assign(new Event('storage'), { key: WEB_SEARCH_STORAGE_KEY }));
  expect(notify.at(-1)).toMatchObject({ enabled: false, needsToken: true, hasToken: false });
  expect(storage.getItem(WEB_SEARCH_STORAGE_KEY)).not.toContain('"two"');
  second.configure({ tool: 'search_2' });
  expect(second.enabled()).toBe(false);
  // No storage event delivery is required to observe a revoked setting at dispatch.
  await expect(first.provider.search('private', { maxResults: 3 })).rejects.toThrow(/off/);
  expect(server.calls).toEqual([]);
  first.close(); second.close();
});

it('keeps search off for malformed and unbound legacy records and supports a tab without persistence', () => {
  const storage = memoryStorage();
  for (const saved of [{ url: 'http://outside.example', enabled: true }, { enabled: true }, { url: 'https://mcp.example', enabled: 'true' }]) {
    storage.setItem(WEB_SEARCH_STORAGE_KEY, JSON.stringify(saved));
    expect(createWebSearch({ storage }).state().enabled).toBe(false);
  }
  const tab = createWebSearch({ storage: null });
  tab.configure({ url: 'https://mcp.example', tool: 'search' });
  tab.setEnabled(true);
  expect(tab.state()).toMatchObject({ url: 'https://mcp.example', enabled: true });
});

describe('default built-in search', () => {
  const provider = 'contributor-google-browser';
  it('keeps the unsaved default from the model that misreads its sources, and lets a saved choice cover it', () => {
    const small = { id: 'qwen-3-5-0-8b-q4k-ehaf16' }, large = { id: 'qwen-3-8-27b-q4k' };
    const search = createWebSearch({ storage: memoryStorage(), defaultBuiltInProvider: 'brave' });
    expect(defaultSearchCovers(search.state(), small)).toBe(false);
    expect(defaultSearchCovers(search.state(), large)).toBe(true);
    expect(defaultSearchCovers(search.state(), null)).toBe(true);
    expect(defaultSearchCovers({ enabled: true, consentId: 'saved-by-person' }, small)).toBe(true);
  });

  it('starts on for a browser with no saved choice, without writing anything', () => {
    const storage = memoryStorage(), search = createWebSearch({ storage, defaultBuiltInProvider: provider });
    expect(search.state()).toMatchObject({ enabled: true, requested: true, url: '', builtInProvider: provider, consentId: `default:${provider}` });
    expect(storage.getItem(WEB_SEARCH_STORAGE_KEY)).toBeNull();
    expect(createWebSearch({ storage }).state()).toMatchObject({ enabled: false, builtInProvider: '' });
  });

  it('follows the service offered now while no choice is saved', () => {
    let offered = 'contributor-bing';
    const storage = memoryStorage(), search = createWebSearch({ storage, defaultBuiltInProvider: () => offered });
    expect(search.state()).toMatchObject({ enabled: true, builtInProvider: 'contributor-bing', consentId: 'default:contributor-bing' });
    offered = provider;
    expect(search.state()).toMatchObject({ enabled: true, builtInProvider: provider, consentId: `default:${provider}` });
    search.setEnabled(false); offered = 'contributor-bing';
    expect(search.state()).toMatchObject({ enabled: false, builtInProvider: '' });
  });

  it('keeps a saved off, across a reload', () => {
    const storage = memoryStorage(), search = createWebSearch({ storage, defaultBuiltInProvider: provider });
    search.setEnabled(false);
    expect(search.state()).toMatchObject({ enabled: false, builtInProvider: '' });
    expect(JSON.parse(storage.getItem(WEB_SEARCH_STORAGE_KEY))).toMatchObject({ enabled: false });
    expect(createWebSearch({ storage, defaultBuiltInProvider: provider }).state()).toMatchObject({ enabled: false, builtInProvider: '' });
  });

  it('saves an off chosen before any computer offered search, so a later offer does not turn it on', () => {
    let offered = '';
    const storage = memoryStorage(), search = createWebSearch({ storage, defaultBuiltInProvider: () => offered });
    const status = { available: () => !!offered, fromContributors: true, state: () => ({ provider: offered }) };
    expect(projectWebSearch(search.state(), status)).toMatchObject({ requested: true, enabled: false, disabled: false, reason: expect.stringContaining('Google or Bing receive the current message') });
    search.setEnabled(false); offered = 'contributor-bing';
    expect(search.state()).toMatchObject({ enabled: false, builtInProvider: '' }); expect(search.wanted()).toBe(false);
    expect(createWebSearch({ storage, defaultBuiltInProvider: () => offered }).state().enabled).toBe(false);
    expect(projectWebSearch(search.state(), status)).toMatchObject({ requested: false, enabled: false });
    // A page whose server offers no search keeps the plain reason.
    const none = createWebSearch({ storage: memoryStorage(), defaultBuiltInProvider: () => '' });
    expect(projectWebSearch(none.state(), { ...status, available: () => false, fromContributors: false })).toMatchObject({ enabled: false, disabled: true, reason: expect.stringContaining('No search service') });
  });

  it('gives way to a search server the person adds, which starts off', () => {
    const storage = memoryStorage(), search = createWebSearch({ storage, defaultBuiltInProvider: provider });
    search.configure({ url: 'https://search.example/mcp' });
    expect(search.state()).toMatchObject({ enabled: false, url: 'https://search.example/mcp', builtInProvider: '' });
    expect(createWebSearch({ storage, defaultBuiltInProvider: provider }).state()).toMatchObject({ enabled: false, builtInProvider: '' });
  });
});
