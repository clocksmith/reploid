import { describe, expect, it, vi } from 'vitest';

import { handleSiteRequest } from '../../server/cloudflare/web/site.js';

const SITE = 'https://site.example';
const FILES = { '/pool/sdk.js': 'sdk', '/pool/pool-config.json': '{}', '/index.html': 'home', '/zero/index.html': 'zero', '/design.html': 'design', '/browse.html': 'browse', '/404.html': 'missing' };

function assets(files = FILES) {
  const cancelled = [];
  const ASSETS = {
    fetch: vi.fn(async (request) => {
      const { pathname } = new URL(request.url);
      const body = files[pathname];
      if (body === undefined) {
        const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('none')); }, cancel() { cancelled.push(pathname); } });
        return new Response(stream, { status: 404 });
      }
      const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); }, cancel() { cancelled.push(pathname); } });
      return new Response(request.method === 'HEAD' ? null : stream, { headers: { 'Content-Type': 'text/html' } });
    })
  };
  return { ASSETS, cancelled };
}
const api = () => ({ fetch: vi.fn(async (request) => Response.json({ origin: request.headers.get('Origin'), path: new URL(request.url).pathname })) });
const get = (path, init = {}) => new Request(`${SITE}${path}`, init);

describe('reploid-web Worker: the site and its API on one origin', () => {
  it('refuses a cross-site Origin before the API, for room sockets and POSTs alike', async () => {
    const env = { ...assets(), API: api() };
    const socket = await handleSiteRequest(get('/pool/peer/rooms/r/socket', { headers: { Origin: 'https://evil.example', Upgrade: 'websocket' } }), env);
    const post = await handleSiteRequest(get('/pool/peer/rooms/r/messages', { method: 'POST', body: '{}', headers: { Origin: 'https://evil.example' } }), env);
    expect([socket.status, post.status]).toEqual([403, 403]);
    expect(env.API.fetch).not.toHaveBeenCalled();
  });

  it('forwards same-origin and Origin-less requests, dropping only a same-origin Origin', async () => {
    const env = { ...assets(), API: api() };
    const same = await (await handleSiteRequest(get('/pool/status', { headers: { Origin: SITE } }), env)).json();
    const script = await (await handleSiteRequest(get('/api/x'), env)).json();
    expect(same).toEqual({ origin: null, path: '/pool/status' });
    expect(script).toEqual({ origin: null, path: '/api/x' });
  });

  it('keeps an Origin the services know, and sends the fleet routes to the account service', async () => {
    const env = { ...assets(), API: api(), FLEET: api() };
    const listed = await (await handleSiteRequest(new Request('https://replo.id/api/landing-attribution', { method: 'POST', body: '{}', headers: { Origin: 'https://replo.id' } }), env)).json();
    expect(listed.origin).toBe('https://replo.id');
    const fleet = await (await handleSiteRequest(get('/v1/fleet/client', { headers: { Origin: SITE } }), env)).json();
    expect(fleet).toEqual({ origin: null, path: '/v1/fleet/client' });
    expect(env.FLEET.fetch).toHaveBeenCalledTimes(1);
    expect((await handleSiteRequest(get('/v1/fleet/client', { headers: { Origin: 'https://evil.example' } }), env)).status).toBe(403);
    expect((await handleSiteRequest(get('/v1/fleet/client'), assets())).status).toBe(503);
    expect((await handleSiteRequest(get('/v1/fleetx'), assets())).status).toBe(404);
  });

  it('serves packaged files under the API prefix, API up or down, and gives the API everything else there', async () => {
    for (const API of [api(), undefined]) {
      const env = { ...assets(), ...(API ? { API } : {}) };
      const sdk = await handleSiteRequest(get('/pool/sdk.js'), env);
      expect([sdk.status, await sdk.text()]).toEqual([200, 'sdk']);
      expect((await handleSiteRequest(get('/pool/pool-config.json', { method: 'HEAD' }), env)).status).toBe(200);
      const status = await handleSiteRequest(get('/pool/status'), env);
      expect(status.status).toBe(API ? 200 : 503);
      if (API) expect(API.fetch).toHaveBeenCalledTimes(1);
    }
    const env = { ...assets(), API: api() };
    // A write or a socket at a file's path is still the API's.
    await handleSiteRequest(get('/pool/sdk.js', { method: 'POST', body: '{}' }), env);
    await handleSiteRequest(get('/pool/sdk.js', { headers: { Upgrade: 'websocket' } }), env);
    expect(env.API.fetch).toHaveBeenCalledTimes(2);
  });

  it('answers 503 for the API when none is bound, and 405 for writes to pages', async () => {
    const env = assets();
    const down = await handleSiteRequest(get('/pool/status'), env);
    expect([down.status, down.headers.get('Retry-After')]).toEqual([503, '5']);
    expect((await handleSiteRequest(get('/ask', { method: 'POST', body: 'x' }), env)).status).toBe(405);
  });

  it('moves a folder to its slash path on this host only, with the page headers', async () => {
    const env = assets();
    const moved = await handleSiteRequest(get('/zero?a=1'), env);
    expect([moved.status, moved.headers.get('Location')]).toEqual([301, `${SITE}/zero/?a=1`]);
    const files = { ...FILES, '//zero/index.html': 'x' };
    const slashes = await handleSiteRequest(new Request(`${SITE}//zero`), assets(files));
    expect(new URL(slashes.headers.get('Location')).origin).toBe(SITE);
    const configured = await handleSiteRequest(get('/poolday-design.html'), env);
    expect([configured.status, configured.headers.get('Location'), configured.headers.get('Cache-Control')])
      .toEqual([301, `${SITE}/design`, 'no-cache, no-store, must-revalidate']);
  });

  it('serves a folder index with the headers of the file it resolved to', async () => {
    const response = await handleSiteRequest(get('/zero/'), assets());
    expect([response.status, await response.text(), response.headers.get('Cache-Control')]).toEqual([200, 'zero', 'no-cache, no-store, must-revalidate']);
  });

  it('rewrites app routes, answers missing paths with /404.html, and lets go of every body it does not send', async () => {
    const env = assets();
    const page = await handleSiteRequest(get('/ask'), env);
    expect([page.status, await page.text()]).toEqual([200, 'home']);
    const missing = await handleSiteRequest(get('/nope'), env);
    expect([missing.status, await missing.text()]).toEqual([404, 'missing']);
    expect(env.cancelled).toEqual(expect.arrayContaining(['/ask', '/nope']));
    const head = await handleSiteRequest(get('/design.html', { method: 'HEAD' }), env);
    expect([head.status, head.body, head.headers.get('Cache-Control')]).toEqual([200, null, 'no-cache, no-store, must-revalidate']);
    expect(env.cancelled).toContain('/design.html');
  });
});
