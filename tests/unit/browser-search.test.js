// Search through the browser extension: a model on this computer calls web_search, the page-side attachment
// (apps/poolday/host/browser-search.js) asks the extension's bridge (extensions/web-search/bridge.js) over a port, the
// extension searches and reads the pages, and the shared retrieval pipeline returns cited passages to the model.
// Both shipped sides run here against each other. Injected: the port pair standing in for chrome.runtime.connect,
// the network the extension would reach, and the model's text. No browser, no network, no model.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrowserSearch, configuredSearchExtension, BROWSER_SEARCH_PROVIDER, BROWSER_SEARCH_SERVICE, BROWSER_SEARCH_STORAGE_KEY } from '../../apps/poolday/host/browser-search.js';
import { createDeviceSearch } from '../../apps/poolday/host/device-search.js';
import { createWebSearch } from '../../apps/poolday/host/web-search.js';
import { createChatSession, BROWSER_SEARCH_ROUTE, DEVICE_SEARCH_ROUTE, SEARCH_ROUTE } from '../../apps/poolday/host/chat-session.js';
import { projectBrowserSearch } from '../../apps/poolday/host/decisions/settings.js';
import { webSearchRecipient } from '../../apps/poolday/ui/pool-home/web-search-settings.js';
import { BROWSER_SEARCH_COPY } from '../../apps/poolday/config/browser-search-copy.js';
import config from '../../apps/poolday/config/browser-search.json' with { type: 'json' };
import { createRetrieval, RETRIEVAL_ACCESS_LOST } from '../../packages/reploid/src/retrieval/index.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { searchPermissionWording } from '../../packages/reploid/src/chat/search-permission.js';
import { createSearchBridge, PROTOCOL } from '../../extensions/web-search/bridge.js';
import { createWikipediaSearch } from '../../extensions/web-search/search-backend.js';
import { originAllowed, publicPageUrl } from '../../extensions/web-search/page-policy.js';
import {
  HOST_ACCESS,
  beginAllow,
  clearAllow,
  createAllowanceAuthority,
  demoteAllGrants,
  finishAllow,
  readAllowances,
  releaseUnusedAccess,
  removeOrigin
} from '../../extensions/web-search/grants.js';
import manifest from '../../extensions/web-search/manifest.json' with { type: 'json' };
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { memoryStorage } from '../helpers/memory-storage.js';
import { openConversation } from '../fixtures/conversation-view.js';

const AT = 1760500000000;
const EXTENSION = 'abcdefghijklmnopabcdefghijklmnop';
const ORIGIN = 'http://localhost:8080';
const SERVICE = 'https://en.wikipedia.org';
const EIFFEL = `${SERVICE}/wiki/Eiffel_Tower`, LOUVRE = `${SERVICE}/wiki/Louvre`;
const PAGES = {
  [EIFFEL]: '<html><head><title>Eiffel Tower</title></head><body><main><p>The Eiffel Tower was completed in 1889.</p></main></body></html>',
  [LOUVRE]: '<html><head><title>Louvre</title></head><body><main><p>The Louvre is the most visited art museum in the world.</p></main></body></html>'
};
const QUESTION = 'Eiffel Tower completed Louvre visited';
const ANSWER = 'The Eiffel Tower was completed in 1889 [1]. The Louvre is the most visited art museum in the world [2].';
const model = LOCAL_DOPPLER_MODELS[0];
const searchPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [SERVICE] } });
const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });

/** Two ends of one connection, as chrome.runtime.connect and onConnectExternal hand them out. `drop()` is the
 * extension's worker going away: the page's end reports a disconnect it did not ask for. */
function portPair(origin, name) {
  let open = true;
  const end = () => {
    const messages = [], disconnects = [];
    return { messages, disconnects, onMessage: { addListener: listener => messages.push(listener) }, onDisconnect: { addListener: listener => disconnects.push(listener) } };
  };
  const page = end(), extension = end();
  const deliver = to => message => {
    if (!open) throw new Error('Attempting to use a disconnected port object');
    const copy = structuredClone(message);
    queueMicrotask(() => { if (open) for (const listener of to.messages) listener(copy); });
  };
  const close = (...ends) => () => {
    if (!open) return;
    open = false;
    for (const side of ends) for (const listener of side.disconnects) listener();
  };
  Object.assign(page, { postMessage: deliver(extension), disconnect: close(extension) });
  Object.assign(extension, { name, sender: { origin }, postMessage: deliver(page), disconnect: close(page) });
  return { page, extension, drop: close(page, extension) };
}

/** The shipped extension bridge and search backend over an injected network. `network` lists every request made. */
function extension({ origin = ORIGIN, onFetch = () => {}, keys = ['Eiffel_Tower', 'Louvre'] } = {}) {
  const grants = new Set(), requests = [], network = [], pairs = [];
  const fetch = vi.fn(async (url, init) => {
    network.push({ url: String(url), init });
    await onFetch(String(url), init);
    init.signal?.throwIfAborted();
    if (String(url).startsWith(`${SERVICE}/w/rest.php/v1/search/page`)) {
      return new Response(JSON.stringify({ pages: keys.map(key => ({ key, title: key.replace('_', ' '),
        excerpt: `About <span class="searchmatch">${key.replace('_', ' ')}</span> &amp; more` })) }), { headers: { 'content-type': 'application/json' } });
    }
    if (!PAGES[url]) return new Response('missing', { status: 404, headers: { 'content-type': 'text/html' } });
    const response = new Response(PAGES[url], { headers: { 'content-type': 'text/html; charset=utf-8' } });
    Object.defineProperty(response, 'url', { value: String(url) });
    return response;
  });
  const bridge = createSearchBridge({ backend: createWikipediaSearch({ fetch }), fetch, isGranted: asked => grants.has(asked),
    isAllowedOrigin: asked => originAllowed(asked, manifest.externally_connectable.matches), onRequest: asked => requests.push(asked) });
  const runtime = { connect(id, { name }) {
    expect(id).toBe(EXTENSION);
    const pair = portPair(origin, name);
    pairs.push(pair);
    bridge.accept(pair.extension);
    return pair.page;
  } };
  return { runtime, bridge, grants, requests, network, fetch, pairs,
    allow() { grants.add(origin); bridge.refresh(); }, revoke() { grants.delete(origin); bridge.refresh(); }, drop() { pairs.at(-1).drop(); } };
}

const settled = () => new Promise(resolve => setTimeout(resolve, 0));
/** The page side attached to `ext`. Timers are captured, so nothing reconnects or pings unless a test runs them. */
async function attach(ext = extension(), { storage = memoryStorage(), allow = true, enable = true } = {}) {
  const timers = [];
  const browser = createBrowserSearch({ extensionId: EXTENSION, runtime: ext.runtime, storage, now: () => AT,
    setTimeout: (run, delay) => timers.push({ run, delay }), clearTimeout() {} });
  cleanups.push(() => browser.close());
  await settled();
  if (allow) { ext.allow(); await settled(); }
  if (allow && enable) browser.setEnabled(true);
  return { ext, browser, storage, timers };
}
const browserRoute = browser => createDeviceSearch({ access: browser.access, accessServer: browser.server, searchProvider: browser.searchProvider,
  failure: browser.failure, enabled: browser.enabled, server: () => browser.server, now: () => AT });

/** A model on this computer. Offered web_search it names the tool with the latest message; given sources it answers
 * with citations. `turns` records what each turn was shown. */
function localModel({ turns = [], onTurn = () => {} } = {}) {
  return { turns,
    async open(options) {
      const loaded = LOCAL_DOPPLER_MODELS.find(item => item.id === options.source);
      return { loaded: true, modelId: options.source, manifestHash: loaded.identity.slice(7), resetGenerationState() {},
        async *stream(messages) {
          const sourced = messages.some(message => message.content.includes('<tool_response>'));
          const asked = !sourced && messages[0].role === 'system' && messages[0].content.includes('<tools>');
          turns.push({ kind: asked ? 'call' : 'answer', messages: structuredClone(messages) });
          await onTurn(asked ? 'call' : 'answer');
          const text = asked ? `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(messages.at(-1).content)}}}\n</tool_call>` : ANSWER;
          yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text };
          yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: text };
        } };
    },
    async close() {} };
}

/** A conversation with three search routes: hosted search, the person's MCP server (none set) and the extension.
 * The hosted and MCP routes record anything sent to them, so a switch of provider is visible. */
async function conversation({ ext = extension(), hosted = false, allow = true, enable = true, onTurn } = {}) {
  const attached = await attach(ext, { allow, enable });
  const route = browserRoute(attached.browser);
  const other = { hosted: [], mcp: [] };
  const web = createWebSearch({ storage: memoryStorage(), fetch: async (url, init) => { other.mcp.push(init.body); throw new Error('The MCP server must not be called'); } });
  const mcp = createDeviceSearch({ source: web.provider, enabled: () => web.enabled(), server: () => web.state().recipient, now: () => AT });
  const local = localModel({ onTurn });
  const session = createChatSession({ storage: memoryStorage(), service: local, retrieval: { routes: {
    [SEARCH_ROUTE]: { provider: { id: 'test.hosted', version: '1', searchProvider: 'brave', async search(query) { other.hosted.push(query); return []; } },
      permission: 'search-answer', available: () => hosted },
    [DEVICE_SEARCH_ROUTE]: { provider: mcp.provider, extractor: mcp.extractor, permission: 'search-answer', available: mcp.qualified },
    [BROWSER_SEARCH_ROUTE]: { provider: route.provider, extractor: route.extractor, permission: 'search-answer', available: route.qualified } } } });
  cleanups.push(() => session.close());
  const send = async () => {
    // The model runs on this computer; the conversation's privacy names the one site search may reach.
    const thread = session.createThread({ model, privacy: searchPolicy, executionLocation: 'local' });
    const allowed = await session.searchPermissionRequest({ model, sharingScope: 'local', route: BROWSER_SEARCH_ROUTE });
    return session.send(thread, QUESTION, [], { search: { ...allowed, mode: 'auto' } });
  };
  return { ...attached, route, session, web, other, local, send };
}

describe('route selection', () => {
  it('selects the extension with no MCP server set and hosted search blocked, and names the real search service', async () => {
    const f = await conversation({ allow: false });
    expect(f.web.state().url).toBe('');
    // Connected but not allowed in the extension: no search route at all, and the extension recorded the request.
    expect(f.browser.state()).toMatchObject({ attached: true, granted: false, enabled: false });
    expect(f.ext.requests).toEqual([ORIGIN]);
    expect(f.session.preferredSearchRoute()).toBeNull();
    // Allowed in the extension but not turned on in Settings: still not offered.
    f.ext.allow(); await settled();
    expect(f.browser.state()).toMatchObject({ granted: true, serviceMatches: true, requested: false, enabled: false });
    expect(f.session.preferredSearchRoute()).toBeNull();
    f.browser.setEnabled(true);
    expect(f.session.preferredSearchRoute()).toBe(BROWSER_SEARCH_ROUTE);
    // The per-answer permission names the extension route and the service that receives the query, not device-mcp.
    const request = await f.session.searchPermissionRequest({ model, sharingScope: 'local', route: BROWSER_SEARCH_ROUTE });
    expect(request).toMatchObject({ route: BROWSER_SEARCH_ROUTE, searchProvider: 'device-browser-extension', searchServer: 'en.wikipedia.org', recipients: [],
      wording: searchPermissionWording(BROWSER_SEARCH_PROVIDER) });
    expect(request.wording.text).toContain('through the search extension in this browser');
    expect(f.route.provider.id).toBe(`reploid.device-search/browser-extension:${EXTENSION}`);
    // Each hop is named: the extension on this computer, then the search service or the page's own site.
    const hops = recipient => [{ recipient: `chrome-extension://${EXTENSION}`, placement: 'local', disclosure: 'plaintext' }, { recipient, placement: 'remote', disclosure: 'plaintext' }];
    expect((await f.route.provider.describeDisclosure({ operation: 'search' })).hops).toEqual(hops(SERVICE));
    expect(f.route.extractor.describeDisclosure({ operation: 'extract', id: f.route.extractor.id, version: '1', resourceOrigin: 'https://pages.example.org' }).hops)
      .toEqual(hops('https://pages.example.org'));
    // Selecting and describing the route sent nothing anywhere.
    expect(f.ext.network).toEqual([]);
    f.browser.setEnabled(false);
    expect(f.session.preferredSearchRoute()).toBeNull();
  });

  it('keeps the stored choice bound to this extension and this search service', async () => {
    const storage = memoryStorage();
    const first = await attach(extension(), { storage });
    expect(first.browser.state()).toMatchObject({ requested: true, enabled: true });
    expect(JSON.parse(storage.getItem(BROWSER_SEARCH_STORAGE_KEY))).toMatchObject({ enabled: true, extensionId: EXTENSION, service: SERVICE, enabledAt: AT });
    // A choice stored for another extension or another service reads as off.
    for (const change of [{ extensionId: 'ponmlkjihgfedcbaponmlkjihgfedcba' }, { service: 'https://search.example.org' }]) {
      storage.setItem(BROWSER_SEARCH_STORAGE_KEY, JSON.stringify({ enabled: true, extensionId: EXTENSION, service: SERVICE, ...change }));
      expect(first.browser.state()).toMatchObject({ requested: false, enabled: false });
    }
    // An extension reporting a service this page does not offer cannot be turned on.
    const elsewhere = extension();
    const bridge = createSearchBridge({ backend: { id: 'other', origin: 'https://search.example.org', search: async () => [] },
      isAllowedOrigin: () => true, isGranted: () => true });
    elsewhere.runtime.connect = (id, { name }) => { const pair = portPair(ORIGIN, name); bridge.accept(pair.extension); return pair.page; };
    const other = await attach(elsewhere, { allow: false });
    expect(other.browser.state()).toMatchObject({ attached: true, granted: true, serviceMatches: false, enabled: false });
    expect(() => other.browser.setEnabled(true)).toThrow(BROWSER_SEARCH_COPY.serviceChanged);
  });

  it('shows the service and why the switch is off', async () => {
    const f = await attach(extension(), { allow: false });
    expect(projectBrowserSearch(f.browser.state())).toMatchObject({ disabled: true, requested: false, reason: BROWSER_SEARCH_COPY.notAllowed,
      disclosure: BROWSER_SEARCH_COPY.disclosure('en.wikipedia.org') });
    f.ext.allow(); await settled();
    expect(projectBrowserSearch(f.browser.state())).toMatchObject({ disabled: false, requested: false, reason: '' });
    f.browser.setEnabled(true);
    expect(projectBrowserSearch(f.browser.state())).toMatchObject({ disabled: false, requested: true, enabled: true, reason: '' });
    expect(projectBrowserSearch(f.browser.state(), { url: 'https://search.example.net/mcp' })).toMatchObject({ requested: false, enabled: false, reason: BROWSER_SEARCH_COPY.searchServerSet });
    f.ext.drop();
    expect(projectBrowserSearch(f.browser.state())).toMatchObject({ enabled: false, reason: BROWSER_SEARCH_COPY.notConnected });
    expect(webSearchRecipient({ route: 'browser-search', browserService: 'en.wikipedia.org' })).toBe(BROWSER_SEARCH_COPY.composerRecipient('en.wikipedia.org'));
    expect(webSearchRecipient({ route: 'browser-search' })).toBeNull();
  });
});

describe('the composer', () => {
  it('names the search service before Send, offers the tool on the extension route, and stops offering it when the extension goes away', async () => {
    const f = await attach();
    const picked = { id: 'model', name: 'Model', availability: 'ready', localReady: true };
    const thread = { id: 'thread', model: picked, messages: [], attempts: [], grants: [] };
    const state = { selectedId: thread.id, activeThread: thread, threads: [thread], models: [picked], runningIds: [], network: {} };
    const send = vi.fn(async () => ({ status: 'completed' }));
    const view = openConversation({ getState: () => state, subscribe(fn) { fn(state); return () => {}; }, send, canOfferAutomaticSearch: () => true,
      preferredSearchRoute: () => (f.browser.enabled() ? BROWSER_SEARCH_ROUTE : null),
      searchPermissionRequest: async () => ({ route: BROWSER_SEARCH_ROUTE, searchServer: 'en.wikipedia.org' }) }, { browserSearch: f.browser });
    cleanups.push(() => view.dispose());
    view.controller.setDraft('Hello');
    // The composer carries no search note (owner, 2026-12-11: "jsut remove this altogehter"); Settings names the recipient.
    expect(view.composer().status.text).not.toMatch(/search/i);
    view.send('Hello');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('thread', 'Hello', [],
      { search: { mode: 'auto', query: 'Hello', route: BROWSER_SEARCH_ROUTE, searchServer: 'en.wikipedia.org', source: 'send' } }));
    // Detached: the notice goes and the next Send is an ordinary one, with no search of any kind.
    f.ext.drop();
    expect(view.composer().status.text).not.toMatch(/search/i);
    view.send('Again');
    await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith('thread', 'Again', []));
    expect(f.ext.network).toEqual([]);
  });
});

describe('a model on this computer searches through the extension', () => {
  it('returns the pages the extension read to the same model as cited passages', async () => {
    const f = await conversation();
    const attempt = await f.send();
    expect(attempt.error ?? null).toBeNull();
    expect(attempt).toMatchObject({ status: 'completed', request: { retrieval: { route: BROWSER_SEARCH_ROUTE, query: QUESTION } },
      searchPermission: { searchProvider: BROWSER_SEARCH_PROVIDER, searchServer: 'en.wikipedia.org', query: QUESTION },
      toolCall: { name: 'web_search', origin: 'model', transport: 'text', query: QUESTION, status: 'completed' },
      retrieval: { outcome: 'retrieved', provider: { id: `reploid.device-search/browser-extension:${EXTENSION}` }, partial: false,
        sources: [{ number: 1, url: EIFFEL, title: 'Eiffel Tower', passage: 'The Eiffel Tower was completed in 1889.', passageOrigin: 'extract' },
          { number: 2, url: LOUVRE, title: 'Louvre', passage: 'The Louvre is the most visited art museum in the world.', passageOrigin: 'extract' }] } });
    // The model was asked first, named the tool, and its second turn read the numbered passages and their addresses.
    expect(f.local.turns.map(turn => turn.kind)).toEqual(['call', 'answer']);
    // It searches Wikipedia only, so the model is not told to use it for news or results.
    expect(JSON.stringify(f.local.turns)).not.toContain('Today is');
    const shown = f.local.turns[1].messages.at(-1).content;
    for (const text of ['<tool_response>', `[1] Eiffel Tower\n${EIFFEL}\nThe Eiffel Tower was completed in 1889.`, `[2] Louvre\n${LOUVRE}`]) expect(shown).toContain(text);
    expect(f.session.getState().activeThread.messages.at(-1)).toMatchObject({ role: 'assistant', content: ANSWER, status: 'completed' });
    expect(attempt.retrieval.verification.claimSupport).toMatchObject({ contextValid: true, summary: { claims: 2, validCitations: 2, invalidCitations: 0 } });
    // Only the extension reached the network: one query to the search service, then each page from its own site,
    // without cookies, credentials, a referrer or redirects.
    expect(f.ext.network.map(request => request.url)).toEqual([`${SERVICE}/w/rest.php/v1/search/page?q=${QUESTION.replaceAll(' ', '+')}&limit=5`, EIFFEL, LOUVRE]);
    for (const { init } of f.ext.network) expect(init).toMatchObject({ method: 'GET', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
    for (const { init } of f.ext.network.slice(1)) expect(init.redirect).toBe('error');
    expect(f.other).toEqual({ hosted: [], mcp: [] });
    // The record binds each disclosure to the extension and the site that received it.
    expect(attempt.auxiliaryBindings.map(binding => [binding.path.operation, binding.path.hops.map(hop => hop.recipient)])).toEqual([
      ['search', [`chrome-extension://${EXTENSION}`, SERVICE]], ['extract', [`chrome-extension://${EXTENSION}`, SERVICE]]]);
  });
});

describe('a disconnect during the call', () => {
  it('stops the search with a typed failure, keeps no partial pages and tries no other provider', async () => {
    for (const during of ['search', 'pages']) {
      const gate = Promise.withResolvers();
      let ext;
      const lose = url => {
        const reading = url === LOUVRE, searching = url.includes('/search/page');
        if (during === 'pages' ? !reading : !searching) return undefined;
        // The first page has already been read when the worker goes away during the second.
        queueMicrotask(() => { ext.drop(); gate.resolve(); });
        return gate.promise;
      };
      ext = extension({ onFetch: lose });
      // Hosted search is available here: a silent switch would have somewhere to go.
      const f = await conversation({ ext, hosted: true });
      const attempt = await f.send();
      expect(attempt, during).toMatchObject({ status: 'failed', error: 'Could not retrieve sources: the connection to the search tool was lost.',
        retrieval: { outcome: 'failed', error: { code: RETRIEVAL_ACCESS_LOST, stage: during === 'search' ? 'search' : 'extraction' }, sources: [], context: null,
          provider: { id: `reploid.device-search/browser-extension:${EXTENSION}` }, costs: { fallback: { path: 'none' } } } });
      // The model got no answer turn, and neither the hosted route nor the MCP route was asked.
      expect(f.local.turns.map(turn => turn.kind), during).toEqual(['call']);
      expect(f.other, during).toEqual({ hosted: [], mcp: [] });
      expect(f.ext.network.map(request => request.url).filter(url => !url.startsWith(SERVICE))).toEqual([]);
      // The route is withdrawn while detached; hosted search is what a new, separately permitted answer would use.
      expect(f.browser.state()).toMatchObject({ attached: false, enabled: false, lost: true });
      expect(f.session.preferredSearchRoute()).toBe(SEARCH_ROUTE);
      await expect(f.browser.access.search('again', { maxResults: 1 })).rejects.toMatchObject({ code: RETRIEVAL_ACCESS_LOST });
    }
  });

  it('fails the retrieval whole when one page read is lost, and reconnects only for a later search', async () => {
    const gate = Promise.withResolvers();
    let ext;
    ext = extension({ onFetch: url => { if (url !== LOUVRE) return undefined; queueMicrotask(() => { ext.drop(); gate.resolve(); }); return gate.promise; } });
    const f = await attach(ext);
    const route = browserRoute(f.browser);
    const retrieval = createRetrieval({ provider: route.provider, extractor: route.extractor, now: () => AT });
    const record = await retrieval.retrieve(retrieval.pending(retrieval.request({}, QUESTION), AT), null);
    expect(record).toMatchObject({ outcome: 'failed', error: { code: 'access-lost', stage: 'extraction' }, sources: [] });
    expect(ext.network.map(request => request.url)).toContain(EIFFEL);
    // The page asks again on its own timer; the stored choice and the extension's allowance still stand.
    expect(f.timers.at(-1).delay).toBe(config.reconnectMs[0]);
    f.timers.at(-1).run(); await settled();
    expect(f.browser.state()).toMatchObject({ attached: true, granted: true, enabled: true, lost: false });
    expect(f.browser.failure()).toBeNull();
  });
});

describe('without authorization nothing is searched and nothing reaches the network', () => {
  it('refuses at every layer: not allowed in the extension, not turned on, and revoked after Send', async () => {
    // Not allowed in the extension.
    const unallowed = await conversation({ allow: false });
    await expect(unallowed.session.searchPermissionRequest({ model, sharingScope: 'local', route: BROWSER_SEARCH_ROUTE })).rejects.toThrow('Search is not available');
    await expect(unallowed.browser.access.search(QUESTION, { maxResults: 2 })).rejects.toThrow('not authorized');
    await expect(unallowed.browser.access.fetch(EIFFEL)).rejects.toThrow('not authorized');
    expect(() => unallowed.browser.setEnabled(true)).toThrow(BROWSER_SEARCH_COPY.notAllowed);
    // A page that skips Reploid's checks and asks the extension directly is refused by the extension itself.
    const replies = [];
    const raw = unallowed.ext.runtime.connect(EXTENSION, { name: PROTOCOL });
    raw.onMessage.addListener(message => replies.push(message));
    raw.postMessage({ type: 'search', id: 'direct-1', query: QUESTION, maxResults: 2 });
    raw.postMessage({ type: 'fetch', id: 'direct-2', url: EIFFEL });
    await settled();
    expect(replies).toEqual([{ type: 'result', id: 'direct-1', ok: false, code: 'not-allowed' }, { type: 'result', id: 'direct-2', ok: false, code: 'not-allowed' }]);
    expect(unallowed.ext.network).toEqual([]);

    // Allowed in the extension, not turned on in Settings.
    const off = await conversation({ enable: false });
    await expect(off.session.searchPermissionRequest({ model, sharingScope: 'local', route: BROWSER_SEARCH_ROUTE })).rejects.toThrow('Search is not available');
    await expect(off.browser.access.search(QUESTION, { maxResults: 2 })).rejects.toThrow('not authorized');
    expect(off.ext.network).toEqual([]);

    // Permitted at Send, then the allowance is removed while the model is still deciding: the per-answer check made
    // when the call arrives refuses it.
    let revoke = () => {};
    const revoked = await conversation({ onTurn: kind => { if (kind === 'call') revoke(); } });
    revoke = () => revoked.ext.revoke();
    expect(await revoked.send()).toMatchObject({ status: 'failed', toolCall: { status: 'denied' }, retrieval: { outcome: 'failed', error: { code: 'not-authorized' }, sources: [] },
      error: 'Search was not authorized: this computer did not allow it. Nothing was sent to the search service.' });
    expect(revoked.ext.network).toEqual([]);
    expect(revoked.other).toEqual({ hosted: [], mcp: [] });
  });

  it('serves only Reploid origins, and reads only public https pages', async () => {
    const patterns = manifest.externally_connectable.matches;
    for (const [origin, allowed] of [['https://replo.id', true], ['http://localhost:8080', true], ['http://127.0.0.1:3000', true], ['https://replo.id.example.org', false],
      ['https://example.org', false], ['http://replo.id', false], ['https://localhost', false], ['null', false]]) expect(originAllowed(origin, patterns), origin).toBe(allowed);
    const stranger = extension({ origin: 'https://example.org' });
    const pair = portPair('https://example.org', PROTOCOL);
    const closed = vi.fn();
    pair.page.onDisconnect.addListener(closed);
    expect(stranger.bridge.accept(pair.extension)).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
    for (const [url, allowed] of [[EIFFEL, true], ['http://en.wikipedia.org/wiki/Louvre', false], ['https://192.168.1.1/admin', false], ['https://printer.local/x', false],
      ['https://localhost/x', false], ['https://[::1]/x', false], ['https://user:pw@example.org/', false], ['https://router/x', false], ['file:///etc/hosts', false]]) {
      expect(Boolean(publicPageUrl(url)), url).toBe(allowed);
    }
    // An allowed page asking for a local address gets a refusal and no request is made.
    const f = await attach();
    await expect(f.browser.access.fetch('https://printer.local/status')).rejects.toMatchObject({ reason: 'blocked-address' });
    expect(f.ext.network).toEqual([]);
  });
});

describe('one contract on both sides', () => {
  it('the extension speaks the protocol and reports the search service this page offers', () => {
    const backend = createWikipediaSearch();
    expect(PROTOCOL).toBe(config.protocol);
    expect({ id: backend.id, origin: backend.origin }).toEqual(config.service);
    expect(BROWSER_SEARCH_SERVICE).toEqual({ ...config.service, host: 'en.wikipedia.org' });
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toEqual(['https://en.wikipedia.org/*']);
    expect(HOST_ACCESS).toEqual({ origins: ['https://en.wikipedia.org/*'] });
    // No extension is named by default, so a page attaches to nothing until its host supplies an id.
    expect(config.extensionId).toBe('');
    expect(configuredSearchExtension()).toBeNull();
  });

  it('scopes optional host permissions to explicit allow, demotes grants on revocation, and skips release during active allow', async () => {
    const data = new Map();
    const storage = {
      async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, data.get(k)])); },
      async set(entries) { for (const [k, v] of Object.entries(entries)) data.set(k, v); },
      async remove(keys) { for (const k of (Array.isArray(keys) ? keys : [keys])) data.delete(k); }
    };
    let time = 1000;
    const now = () => time;
    await beginAllow(ORIGIN, storage, now);
    expect(await releaseUnusedAccess(storage, { remove: vi.fn(async () => true) }, now)).toBe(false);
    expect(await finishAllow(storage, now)).toBe(ORIGIN);
    expect((await readAllowances(storage)).grants[ORIGIN]).toBe(1000);

    // Revoking host permission demotes stored grants back to waiting requests so later host grants never auto-allow.
    await demoteAllGrants(storage, () => 2000);
    expect(await readAllowances(storage)).toEqual({ grants: {}, requests: { [ORIGIN]: 2000 }, allowing: null });

    // An expired allow intent must not grant on completion.
    await beginAllow(ORIGIN, storage, () => 2000);
    time = 70_000;
    expect(await finishAllow(storage, now)).toBeNull();
    expect((await readAllowances(storage)).grants).toEqual({});

    await clearAllow(storage);
    const removeMock = vi.fn(async () => true);
    await removeOrigin(ORIGIN, storage);
    expect(await releaseUnusedAccess(storage, { remove: removeMock }, now)).toBe(true);
    expect(removeMock).toHaveBeenCalledWith(HOST_ACCESS);
  });

  it('handles synchronous connect status, ignores stale port messages, validates status codes, and cancels oversized/error bodies', async () => {
    // Synchronous status inside connect() must not hit TDZ before browser-search initializes.
    const ports = [];
    const syncRuntime = {
      connect() {
        const msgListeners = [];
        const discListeners = [];
        const port = {
          onMessage: { addListener: fn => msgListeners.push(fn) },
          onDisconnect: { addListener: fn => discListeners.push(fn) },
          postMessage(msg) {
            if (msg.type === 'hello') {
              msgListeners[0]({ type: 'status', protocol: PROTOCOL, granted: true, service: { id: config.service.id, origin: config.service.origin } });
            }
          },
          disconnect() { for (const fn of discListeners) fn(); },
          emitMessage(msg) { for (const fn of msgListeners) fn(msg); }
        };
        ports.push(port);
        return port;
      }
    };
    const b = createBrowserSearch({ extensionId: EXTENSION, runtime: syncRuntime, storage: memoryStorage(), setTimeout: () => 0, clearTimeout() {} });
    expect(b.state()).toMatchObject({ attached: true, granted: true, serviceMatches: true });
    b.close();
    // Stale message after close must not re-attach.
    ports[0].emitMessage({ type: 'status', protocol: PROTOCOL, granted: true, service: { id: config.service.id, origin: config.service.origin } });
    expect(b.state().attached).toBe(false);

    // Invalid status code (e.g. 101) rejects instead of throwing RangeError from Response.
    const badStatusExt = extension();
    const attached = await attach(badStatusExt);
    const badPort = attached.ext.pairs.at(-1).page;
    const origConnect = badStatusExt.runtime.connect;
    badStatusExt.runtime.connect = (...args) => origConnect(...args);
    badStatusExt.pairs.at(-1).extension.onMessage.addListener(msg => {
      if (msg.type === 'fetch') badPort.onMessage;
    });
    const status101Ext = extension();
    const pair101 = portPair(ORIGIN, PROTOCOL);
    const b101 = createBrowserSearch({
      extensionId: EXTENSION,
      runtime: {
        connect() {
          pair101.extension.onMessage.addListener(msg => {
            if (msg.type === 'hello') pair101.extension.postMessage({ type: 'status', protocol: PROTOCOL, granted: true, service: config.service });
            if (msg.type === 'fetch') pair101.extension.postMessage({ type: 'result', id: msg.id, ok: true, status: 101, url: EIFFEL, body: '' });
          });
          return pair101.page;
        }
      },
      storage: memoryStorage(),
      setTimeout: () => 0,
      clearTimeout() {}
    });
    cleanups.push(() => b101.close());
    await settled();
    b101.setEnabled(true);
    await expect(b101.access.fetch(EIFFEL)).rejects.toThrow('Invalid page response status (101)');

    const cancelSpy = vi.fn(async () => {});
    const largeBridge = createSearchBridge({
      backend: createWikipediaSearch({
        fetch: async () => ({
          ok: false,
          status: 503,
          body: { cancel: cancelSpy }
        })
      }),
      isAllowedOrigin: () => true,
      isGranted: () => true,
      fetch: async () => ({
        ok: true,
        status: 200,
        url: EIFFEL,
        headers: new Headers({ 'content-type': 'text/html', 'content-length': String(99_999_999) }),
        body: { cancel: cancelSpy }
      })
    });
    const p2 = portPair(ORIGIN, PROTOCOL);
    largeBridge.accept(p2.extension);
    const msgs = [];
    p2.page.onMessage.addListener(m => msgs.push(m));
    p2.page.postMessage({ type: 'search', id: 's1', query: 'eiffel', maxResults: 1 });
    p2.page.postMessage({ type: 'fetch', id: 'f1', url: EIFFEL });
    await settled();
    expect(msgs).toEqual([
      { type: 'result', id: 's1', ok: false, code: 'search-http-503' },
      { type: 'result', id: 'f1', ok: false, code: 'too-large' }
    ]);
    expect(cancelSpy).toHaveBeenCalledTimes(2);
    void status101Ext;
  });

  it('keeps persisted grant mutations solely in the worker authority and serializes allow/remove/revocation races', async () => {
    const popupSource = readFileSync(path.resolve(process.cwd(), 'extensions/web-search/popup.js'), 'utf8');
    expect(popupSource).not.toMatch(/\b(recordRequest|allowOrigin|beginAllow|clearAllow|finishAllow|demoteAllGrants|removeOrigin|releaseUnusedAccess)\b/);

    const store = new Map();
    const storage = {
      async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, store.get(k)])); },
      async set(entries) { for (const [k, v] of Object.entries(entries)) store.set(k, structuredClone(v)); },
      async remove(keys) { for (const k of (Array.isArray(keys) ? keys : [keys])) store.delete(k); }
    };
    let heldPermission = false;
    const permissions = {
      contains: vi.fn(async () => heldPermission),
      remove: vi.fn(async () => { heldPermission = false; return true; })
    };
    let clock = 5000;
    const authority = createAllowanceAuthority({
      storage,
      permissions,
      isAllowedOrigin: origin => originAllowed(origin, manifest.externally_connectable.matches),
      onChange: () => {},
      now: () => clock
    });
    const sender = { id: EXTENSION };
    const OTHER = 'https://replo.id';

    // Rejects wrong sender id and disallowed origins.
    await expect(authority.handlePopupMessage({ type: 'popup:begin-allow', origin: ORIGIN }, { id: 'other-ext' }, EXTENSION)).rejects.toThrow('Unauthorized');
    await expect(authority.handlePopupMessage({ type: 'popup:begin-allow', origin: 'https://evil.example' }, sender, EXTENSION)).rejects.toThrow('Disallowed');

    // Race 1: onAdded sync arrives before popup:begin-allow finishes in worker, then popup:complete-allow completes.
    heldPermission = true;
    await authority.syncHostAccess();
    expect(authority.isGranted(ORIGIN)).toBe(false);
    await authority.handlePopupMessage({ type: 'popup:begin-allow', origin: ORIGIN }, sender, EXTENSION);
    await authority.handlePopupMessage({ type: 'popup:complete-allow', origin: ORIGIN, granted: true }, sender, EXTENSION);
    expect(authority.isGranted(ORIGIN)).toBe(true);

    // Denial for a second origin clears allowing cleanly without touching an unrelated origin's grant or revoking permission.
    await authority.handlePopupMessage({ type: 'popup:begin-allow', origin: OTHER }, sender, EXTENSION);
    await authority.handlePopupMessage({ type: 'popup:complete-allow', origin: OTHER, granted: false }, sender, EXTENSION);
    expect(authority.isGranted(ORIGIN)).toBe(true);
    expect(authority.isGranted(OTHER)).toBe(false);
    expect((await readAllowances(storage)).allowing).toBeNull();

    // Concurrent begin-allow for OTHER protects HOST_ACCESS while removing ORIGIN.
    await authority.handlePopupMessage({ type: 'popup:begin-allow', origin: OTHER }, sender, EXTENSION);
    await authority.handlePopupMessage({ type: 'popup:remove-origin', origin: ORIGIN }, sender, EXTENSION);
    expect(heldPermission).toBe(true);
    expect(permissions.remove).not.toHaveBeenCalled();

    // External host-permission revocation demotes all stored grants back to requests and clears allowing.
    await authority.handlePopupMessage({ type: 'popup:complete-allow', origin: OTHER, granted: true }, sender, EXTENSION);
    expect(authority.isGranted(OTHER)).toBe(true);
    heldPermission = false;
    clock += 10;
    await authority.syncHostAccess();
    expect(authority.isGranted(OTHER)).toBe(false);
    expect(await readAllowances(storage)).toEqual({
      grants: {},
      requests: { [ORIGIN]: expect.any(Number), [OTHER]: expect.any(Number) },
      allowing: null
    });

    // Later external host grant without pressing Allow grants nothing.
    heldPermission = true;
    await authority.syncHostAccess();
    expect(authority.isGranted(ORIGIN)).toBe(false);
    expect(authority.isGranted(OTHER)).toBe(false);
  });
});
