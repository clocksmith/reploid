// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_TAB_SEARCH_PROVIDER,
  BROWSER_TAB_SEARCH_STORAGE_KEY,
  createBrowserTabSearch,
} from '../../apps/poolday/host/browser-tab-search.js';
import { createDeviceSearch } from '../../apps/poolday/host/device-search.js';
import { createChatSession, BROWSER_SEARCH_ROUTE } from '../../apps/poolday/host/chat-session.js';
import { browserSearchSetting, webSearchRecipient } from '../../apps/poolday/ui/pool-home/web-search-settings.js';
import { BROWSER_TAB_SEARCH_COPY } from '../../apps/poolday/config/browser-search-copy.js';
import { searchPermissionWording } from '../../packages/reploid/src/chat/search-permission.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const AT = 1760500000000;
const SERVICE = 'https://en.wikipedia.org';
const ANSWER = 'WebGPU exposes GPU compute capabilities on the web [1].';
const searchPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [SERVICE] } });
const cleanups = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

function createFakeWikiFetch({ failRest = false } = {}) {
  const requests = [];
  const fetch = vi.fn(async (url, init) => {
    const target = String(url);
    requests.push({ url: target, init });
    if (target.startsWith(`${SERVICE}/w/rest.php/v1/search/page`)) {
      if (failRest) return new Response('rate limited', { status: 429, headers: { 'content-type': 'text/html' } });
      return new Response(
        JSON.stringify({
          pages: [{ key: 'WebGPU', title: 'WebGPU', excerpt: '<span class="searchmatch">WebGPU</span> API for modern GPUs &amp; compute.' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (target.startsWith(`${SERVICE}/w/api.php`)) {
      return new Response(
        JSON.stringify({
          query: { search: [{ title: 'WebGPU', snippet: '<span>Fallback</span> search result for WebGPU.' }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (target === `${SERVICE}/w/rest.php/v1/page/WebGPU/html`) {
      const response = new Response(
        '<html><head><title>WebGPU</title></head><body><main><p>WebGPU exposes GPU compute and rendering capabilities on the web.</p></main></body></html>',
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
      Object.defineProperty(response, 'url', { value: target });
      return response;
    }
    return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
  });
  return { fetch, requests };
}

function localModel({ turns = [] } = {}) {
  return {
    turns,
    async open(options) {
      const loaded = LOCAL_DOPPLER_MODELS.find((item) => item.id === options.source);
      return {
        loaded: true,
        modelId: options.source,
        manifestHash: loaded.identity.slice(7),
        resetGenerationState() {},
        async *stream(messages) {
          const sourced = messages.some((message) => message.content.includes('<tool_response>'));
          const asked = !sourced && messages[0].role === 'system' && messages[0].content.includes('<tools>');
          turns.push({ kind: asked ? 'call' : 'answer', messages: structuredClone(messages) });
          const text = asked
            ? `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(messages.at(-1).content)}}}\n</tool_call>`
            : ANSWER;
          yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text };
          yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: text };
        },
      };
    },
    async close() {},
  };
}

describe('Search Wikipedia from this browser tab', () => {
  it('defaults to off, toggles cleanly in Settings, and refuses unreadable storage', () => {
    const storage = memoryStorage();
    const tabSearch = createBrowserTabSearch({ storage, fetch: vi.fn(), now: () => AT });
    cleanups.push(() => tabSearch.close());

    expect(tabSearch.enabled()).toBe(false);
    expect(tabSearch.state()).toMatchObject({ mode: 'tab', requested: false, enabled: false, service: { host: 'en.wikipedia.org' } });
    expect(browserSearchSetting(tabSearch.state())).toMatchObject({
      title: 'Search Wikipedia',
      disclosure: expect.stringContaining('sends your current message to Wikipedia (en.wikipedia.org)'),
      reason: '',
      requested: false,
      disabled: false,
    });
    expect(webSearchRecipient({ route: 'browser-search', browserService: 'en.wikipedia.org', browserMode: 'tab' }))
      .toBe('Wikipedia (en.wikipedia.org)');

    tabSearch.setEnabled(true);
    expect(tabSearch.enabled()).toBe(true);
    expect(JSON.parse(storage.getItem(BROWSER_TAB_SEARCH_STORAGE_KEY))).toMatchObject({ enabled: true, mode: 'tab', service: SERVICE });

    tabSearch.setEnabled(false);
    expect(tabSearch.enabled()).toBe(false);

    const broken = createBrowserTabSearch({
      storage: { getItem() { throw new Error('blocked'); }, setItem() {} },
      fetch: vi.fn(),
    });
    cleanups.push(() => broken.close());
    expect(() => broken.setEnabled(true)).toThrow(BROWSER_TAB_SEARCH_COPY.storageUnavailable);
  });

  it('blocks searches and article reads after opting out, including in a new session', async () => {
    const storage = memoryStorage(), fetch = vi.fn();
    const original = createBrowserTabSearch({ storage, fetch });
    original.setEnabled(true);
    original.setEnabled(false);
    const checkOff = async route => {
      expect(route.enabled()).toBe(false);
      await expect(route.access.search('private query', {})).rejects.toThrow('not authorized');
      await expect(route.access.fetch(SERVICE + '/wiki/WebGPU')).rejects.toThrow('not authorized');
      expect(fetch).not.toHaveBeenCalled();
    };
    await checkOff(original);
    original.close();
    const reopened = createBrowserTabSearch({ storage, fetch });
    cleanups.push(() => reopened.close());
    await checkOff(reopened);
  });

  it('sends no fallback request when Wikipedia search is disabled during the first request', async () => {
    const fetch = vi.fn(async () => {
      route.setEnabled(false);
      return new Response(null, { status: 429 });
    });
    const route = createBrowserTabSearch({ storage: memoryStorage(), fetch });
    cleanups.push(() => route.close());
    route.setEnabled(true);
    await expect(route.access.search('private query', {})).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('searches via REST, falls back to Action API on 429, and rejects non-Wikipedia origins', async () => {
    const storage = memoryStorage();
    const { fetch, requests } = createFakeWikiFetch({ failRest: true });
    const tabSearch = createBrowserTabSearch({ storage, fetch, now: () => AT });
    cleanups.push(() => tabSearch.close());
    tabSearch.setEnabled(true);

    const results = await tabSearch.access.search('WebGPU', { maxResults: 3 });
    expect(requests.some((r) => r.url.includes('/w/rest.php/v1/search/page'))).toBe(true);
    expect(requests.some((r) => r.url.includes('/w/api.php'))).toBe(true);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      url: `${SERVICE}/wiki/WebGPU`,
      title: 'WebGPU',
      excerpt: 'Fallback search result for WebGPU.',
    });

    await expect(tabSearch.access.fetch('https://example.com/secret')).rejects.toThrow(SERVICE);
  });

  it('routes through DeviceSearch and ChatSession with approved wording and page extraction without MCP', async () => {
    const storage = memoryStorage();
    const { fetch, requests } = createFakeWikiFetch();
    const tabSearch = createBrowserTabSearch({ storage, fetch, now: () => AT });
    cleanups.push(() => tabSearch.close());
    tabSearch.setEnabled(true);

    const deviceSearch = createDeviceSearch({
      access: tabSearch.access,
      accessServer: tabSearch.server,
      searchProvider: tabSearch.searchProvider,
      enabled: tabSearch.enabled,
      server: () => tabSearch.server,
      now: () => AT,
    });

    const model = LOCAL_DOPPLER_MODELS[0];
    const turns = [];
    const session = createChatSession({
      storage,
      service: localModel({ turns }),
      retrieval: {
        routes: {
          [BROWSER_SEARCH_ROUTE]: {
            provider: deviceSearch.provider,
            extractor: deviceSearch.extractor,
            permission: 'search-answer',
            available: deviceSearch.qualified,
          },
        },
      },
    });
    cleanups.push(() => session.close());

    expect(session.preferredSearchRoute()).toBe(BROWSER_SEARCH_ROUTE);
    const request = await session.searchPermissionRequest({
      model,
      sharingScope: 'local',
      route: BROWSER_SEARCH_ROUTE,
    });
    expect(request).toMatchObject({
      route: BROWSER_SEARCH_ROUTE,
      searchProvider: BROWSER_TAB_SEARCH_PROVIDER,
      searchServer: 'en.wikipedia.org',
      wording: searchPermissionWording(BROWSER_TAB_SEARCH_PROVIDER),
    });

    const thread = session.createThread({ model, privacy: searchPolicy, executionLocation: 'local' });
    await session.send(thread, 'What is WebGPU?', [], { search: { ...request, mode: 'auto' } });

    expect(requests.some((r) => r.url.includes('/w/rest.php/v1/search/page'))).toBe(true);
    expect(requests.some((r) => r.url === `${SERVICE}/w/rest.php/v1/page/WebGPU/html`)).toBe(true);
    expect(turns.find((t) => t.kind === 'call')?.messages[0].content).toContain('Search Wikipedia for encyclopedia articles');
    expect(turns.find((t) => t.kind === 'call')?.messages[0].content).not.toContain('Today is');
    expect(turns.find((t) => t.kind === 'answer')?.messages.some((m) => m.content.includes('WebGPU exposes GPU compute'))).toBe(true);
    const attempt = session.getState().activeThread?.attempts.at(-1);
    expect(attempt?.searchPermission).toMatchObject({
      searchProvider: BROWSER_TAB_SEARCH_PROVIDER,
      searchServer: 'en.wikipedia.org',
    });
    expect(attempt?.retrieval).toMatchObject({
      outcome: 'retrieved',
      provider: { id: 'reploid.device-search/browser-tab:wikipedia-en' },
      sources: [
        {
          number: 1,
          url: `${SERVICE}/wiki/WebGPU`,
          title: 'WebGPU',
          passageOrigin: 'extract',
        },
      ],
    });
    expect(attempt?.retrieval?.sources?.[0]?.passage).toContain('WebGPU exposes GPU compute');
  });
});
