import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNavigation, publicUrl } from '../../examples/local-browser/navigation.js';
import { createLocalDecision } from '../../examples/local-browser/decision.js';
import { startBrowserHost } from '../../examples/local-browser/server.js';
import { createPageFetcher } from '../../server/search/page-fetch.js';

const start = 'https://docs.example.test/';
const next = start + 'next';
const render = () => ({ title: 'Index', text: 'Public page', links: [{ label: 'Next page', url: next }] });
const fetchPage = async url => ({ url });
const signal = () => AbortSignal.timeout(4000);

describe('the local browser navigates only the approved site', () => {
  it.each(['http://example.test/', 'https://a:b@example.test/', 'https://example.test:1234/',
    'https://localhost/', 'https://docs.local/', 'https://127.0.0.1/', 'https://[::1]/', 'file:///tmp/'])
  ('rejects an invalid starting page %s', url => {
    expect(() => publicUrl(url)).toThrow();
  });

  it('checks DNS at connection time even for the selected name', async () => {
    const lookup = (_name, _options, done) => done(null, [{ address: '127.0.0.1', family: 4 }]);
    const nav = createNavigation({ start, render, fetchPage: createPageFetcher({ lookup }).fetchPage });
    await expect(nav.navigate('read', signal())).rejects.toMatchObject({ code: 'blocked-address' });
    expect(nav.view()).toBeNull();
    expect(nav.remaining).toBe(11);
  });

  it('allows only current ids, invalidates them on back, and charges only attempted loads', async () => {
    const read = vi.fn(fetchPage);
    const nav = createNavigation({ start: start + '#fragment', render, fetchPage: read, maxPages: 2 });
    await expect(nav.navigate(next, signal())).rejects.toThrow('current page');
    const first = await nav.navigate('read', signal());
    expect(read).toHaveBeenCalledWith(start, { allowedOrigins: [new URL(start).origin], signal: expect.any(AbortSignal) });
    expect(await nav.navigate('read', signal())).toEqual(first);
    const second = await nav.navigate(first.links[0].id, signal());
    expect(second).toMatchObject({ url: next, back: true, remaining: 0 });
    await expect(nav.navigate(first.links[0].id, signal())).rejects.toThrow('current page');
    const previous = await nav.navigate('back', signal());
    expect(previous.links[0].id).not.toBe(first.links[0].id);
    await expect(nav.navigate(previous.links[0].id, signal())).rejects.toThrow('budget');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('checks both selected links and the final document origin', async () => {
    const other = 'https://other.example.test/index';
    const read = vi.fn(fetchPage);
    const nav = createNavigation({ start, fetchPage: read, render: () => ({ ...render(), links: [{ url: other }] }) });
    const page = await nav.navigate('read', signal());
    await expect(nav.navigate(page.links[0].id, signal())).rejects.toThrow('current page');
    expect(read).toHaveBeenCalledTimes(1);
    const redirected = createNavigation({ start, fetchPage: () => ({ url: other }), render });
    await expect(redirected.navigate('read', signal())).rejects.toThrow('outside the approved site');
    expect(redirected.view()).toBeNull();
  });

  it('never commits cancelled reads and rejects overlapping actions', async () => {
    const controller = new AbortController();
    let release;
    const slow = () => new Promise(resolve => { release = resolve; });
    const nav = createNavigation({ start, render, fetchPage: slow });
    const first = nav.navigate('read', controller.signal);
    await expect(nav.navigate('read', signal())).rejects.toThrow('already loading');
    controller.abort();
    release({ url: start });
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(nav.view()).toBeNull();
  });
});

describe('local model actions', () => {
  const page = { ...render(), url: start, remaining: 1, links: [{ id: '1.1', label: 'Next page', url: next }] };
  const question = 'Open Next page. What does it say?';
  function reply(action) {
    return Response.json({ choices: [{ message: { content: JSON.stringify({ action, answer: 'invented' }) } }] });
  }

  it('offers only bounded options, compiles an accepted link and quotes actual source text', async () => {
    const request = vi.fn(async (url, options) => {
      expect(url).toBe('http://127.0.0.1:18757/v1/chat/completions');
      expect(options.redirect).toBe('error');
      expect(options.headers.Authorization).toBe('Bearer private-test-key');
      expect(options.body).not.toContain('private-test-key');
      const choices = JSON.parse(options.body).response_format.schema.properties.action.enum;
      expect(choices).not.toContain(next);
      return reply(choices[0]);
    });
    const decide = createLocalDecision(18757, { request, key: 'private-test-key' });
    const open = await decide({ page, question, signal: signal() });
    expect(open.toolCalls).toEqual([{ name: 'Browse', args: { link: '1.1' } }]);
    const quote = await decide({ page, question, step: 1, signal: signal() });
    expect(quote).toEqual({ content: page.text });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not let a response supply an arbitrary destination, stale link or invented answer', async () => {
    const request = vi.fn().mockResolvedValueOnce(reply(next)).mockResolvedValueOnce(reply('Open Next page [1]'))
      .mockResolvedValueOnce(reply('invented')).mockResolvedValueOnce(reply('No match'));
    const decide = createLocalDecision(18757, { request });
    for (const final of [false, true, false]) {
      await expect(decide({ page, question: 'Find a fact', final, signal: signal() })).rejects.toThrow('current link or passage');
    }
    expect((await decide({ page, question, signal: signal() })).content).toContain('No matching');
    expect(() => createLocalDecision(0)).toThrow('port');
  });

  it('limits response size and rejects malformed model output', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response('x'.repeat(65537))).mockResolvedValueOnce(new Response('bad'));
    const decide = createLocalDecision(18757, { request });
    await expect(decide({ page, question })).rejects.toThrow('too large');
    await expect(decide({ page, question })).rejects.toThrow('JSON decision');
  });
});

describe('loopback permissions', () => {
  let host;
  afterEach(async () => { await host?.close(); });
  const browserKey = () => new URL(host.url).hash.slice(1);
  const post = (path, body, overrides = {}) => fetch(host.origin + '/api/' + path, {
    method: 'POST', body: JSON.stringify(body), signal: signal(),
    headers: { Origin: host.origin, Authorization: 'Bearer ' + browserKey(), 'Content-Type': 'application/json', ...overrides }
  });

  it('requires the separate browser grant and an exact origin, even in manual mode', async () => {
    const read = vi.fn(fetchPage);
    host = await startBrowserHost({ start, render, fetchPage: read });
    expect(host.controllerKey).toBeNull();
    const response = await fetch(host.origin);
    expect(response.headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(await response.text()).not.toContain(browserKey());
    expect((await post('session', {}, { Authorization: '' })).status).toBe(403);
    expect((await post('navigate', { link: 'read' }, { Origin: 'https://other.example.test' })).status).toBe(403);
    expect((await post('navigate', { link: 'read', url: next })).status).toBe(400);
    expect((await post('navigate', { link: next })).status).toBe(400);
    expect(read).not.toHaveBeenCalled();
    expect((await (await post('session', {})).json()).mode).toBe('manual');
    expect((await (await post('navigate', { link: 'read' })).json()).url).toBe(start);
    expect((await post('decide', { question: 'test', revision: 1, step: 0 })).status).toBe(400);
    expect((await fetch(host.origin + '/api/external-brain/requests')).status).toBe(403);
  });

  it('separates the responder from the browser and never includes a key in session state', async () => {
    host = await startBrowserHost({ start, render, fetchPage, connected: true });
    const list = key => fetch(host.origin + '/api/external-brain/requests', {
      headers: { Authorization: 'Bearer ' + key, 'X-Reploid-External-Brain': '1' }
    });
    expect((await list(browserKey())).status).toBe(403);
    expect((await list(host.controllerKey)).status).toBe(200);
    const key = 'Bearer ' + host.controllerKey;
    expect((await post('navigate', { link: 'read' }, { Authorization: key })).status).toBe(403);
    const info = await (await post('session', {})).text();
    expect(info).not.toContain(browserKey());
    expect(info).not.toContain(host.controllerKey);
    expect(JSON.parse(info).mode).toBe('connected');
  });

  it('keeps provider configuration private and rejects stale or out-of-range decisions before inference', async () => {
    await expect(startBrowserHost({ start, connected: true, llamaPort: 18757 })).rejects.toThrow('one inference provider');
    host = await startBrowserHost({ start, render, fetchPage, llamaPort: 18757, llamaKey: 'local-test-key' });
    const info = await (await post('session', {})).text();
    expect(info).not.toContain('local-test-key');
    expect(JSON.parse(info).mode).toBe('llama');
    const page = await (await post('navigate', { link: 'read' })).json();
    for (const [step, revision] of [[0, page.revision + 1], [-1, page.revision], [5, page.revision]]) {
      expect((await post('decide', { question: 'Test', step, revision })).status).toBe(400);
    }
  });
});
