import { exports } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { createR2AdapterSigner } from '../../server/cloudflare/api/adapter-delivery.js';

const api = (path, init = {}) => exports.default.fetch(`https://reploid-api.test${path}`, init);
const fromPage = (path, init = {}) => api(path, { ...init, headers: { Origin: 'https://replo.id', ...(init.headers || {}) } });
const admin = (path, init = {}) => api(path, { ...init, headers: { Authorization: 'Bearer migration-test-token', ...(init.headers || {}) } });

it('serves the public discovery routes with the live config hash, and CORS for the page only', async () => {
  for (const path of ['/pool/policies', '/pool/config', '/pool/status', '/pool/research/campaign-queue', '/pool/peer/rooms/reploid-default/summary']) {
    const response = await fromPage(path);
    expect(response.status, path).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://replo.id');
  }
  expect((await (await fromPage('/pool/policies')).json()).configHash).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect((await fromPage('/pool/status', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  const scripted = await api('/pool/status');
  expect(scripted.status).toBe(200);
  expect(scripted.headers.get('Access-Control-Allow-Origin')).toBeNull();
  const preflight = await fromPage('/pool/jobs', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST' } });
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('X-Reploid-Client-Id');
  expect((await fromPage('/elsewhere')).status).toBe(404);
});

it('keeps every protected route behind its own check', async () => {
  expect((await fromPage('/pool/metrics')).status).toBe(401);
  expect((await fromPage('/api/retrieval/status')).status).toBe(401);
  expect((await fromPage('/pool/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401);
  expect((await fromPage('/pool/metrics', { headers: { Authorization: 'Bearer not-a-firebase-token' } })).status).toBe(401);
  const zero = await fromPage('/zero/gemini', { method: 'POST', headers: { Authorization: 'Bearer x' } });
  expect(zero.status).toBe(404);
  expect((await (await fromPage('/pool/deployment/check')).json()).store.mode).toBe('durable-object-sqlite');
});

it('relays /pool/rtc-config to the one TURN issuer with the caller token', async () => {
  const response = await fromPage('/pool/rtc-config', { headers: { Authorization: 'Bearer caller-token' } });
  expect(response.status).toBe(200);
  expect((await response.json()).forwarded).toEqual({ url: 'https://reploid-swarm/rtc-config', origin: 'https://replo.id', authorization: 'Bearer caller-token' });
  expect((await fromPage('/pool/rtc-config')).status).toBe(401);
});

it('imports Firestore documents only with the migration token, and the routes read them', async () => {
  const documents = [
    { path: 'research_records/r1', data: { recordHash: 'r1', roomId: 'reploid-default', kind: 'note', createdAt: '2026-11-01T00:00:00.000Z' } },
    { path: 'rate_limits/stale', data: { expiresAt: '2026-01-01T00:00:00.000Z' } }
  ];
  expect((await api('/admin/import', { method: 'POST', body: JSON.stringify({ documents }) })).status).toBe(401);
  const imported = await admin('/admin/import', { method: 'POST', body: JSON.stringify({ documents }) });
  expect(await imported.json()).toEqual({ imported: 2 });
  // Earlier requests in this file left live rate-limit windows behind; count only what this test owns.
  const paths = async (parent) => (await (await admin(`/admin/export?parent=${parent}`)).json()).documents.map(entry => entry.path);
  expect((await (await admin('/admin/inventory')).json()).collections).toContainEqual({ parent: 'research_records', count: 1 });
  expect(await paths('rate_limits')).toContain('rate_limits/stale');
  const exported = await (await admin('/admin/export?parent=research_records')).json();
  expect(exported.documents[0]).toEqual(documents[0]);
  const stub = env.COORDINATOR.getByName('coordinator');
  await runInDurableObject(stub, async (instance) => { expect(instance.firestore.inventory().map(entry => entry.parent)).toContain('research_records'); });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await paths('rate_limits')).not.toContain('rate_limits/stale');
  expect(await paths('research_records')).toEqual(['research_records/r1']);
});

it('accepts a landing-attribution count from the page origin only', async () => {
  const send = (origin, site) => api('/api/landing-attribution', { method: 'POST', body: '{"v":"zAAz"}',
    headers: { Origin: origin, 'Sec-Fetch-Site': site, 'Content-Type': 'application/json' } });
  expect((await send('https://replo.id', 'cross-site')).status).toBe(204);
  expect((await send('https://reploid.web.app', 'cross-site')).status).toBe(403);
});

it('serves pool requests using the current coordinator storage after eviction', async () => {
  const stub = env.COORDINATOR.getByName('eviction-test');
  const get = path => stub.fetch('https://coordinator.test' + path);
  const before = await get('/pool/config');
  expect(before.status).toBe(200);
  const config = await before.json();
  await evictDurableObject(stub);
  const after = await get('/pool/config');
  expect(after.status).toBe(200);
  expect((await after.json()).configHash).toBe(config.configHash);
  const check = await get('/pool/deployment/check');
  expect(check.status).toBe(200);
  expect((await check.json()).store.mode).toBe('durable-object-sqlite');
});

it('applies admission to the storage of the addressed object', async () => {
  for (const name of ['instance-a', 'instance-b']) {
    const stub = env.COORDINATOR.getByName(name);
    const response = await stub.fetch('https://coordinator.test/pool/config');
    expect(response.status, name).toBe(200);
    await response.text();
    const hasRate = await runInDurableObject(stub, obj => obj.firestore.inventory().some(row => row.parent === 'rate_limits'));
    expect(hasRate, name).toBe(true);
  }
});

it('delivers only the signed R2 object version before expiry', async () => {
  const object = 'private/bytes +%2f.bin';
  const stored = await env.ADAPTER_ARTIFACTS.put(object, 'sealed bytes');
  const origin = { provider: 'r2', bucket: env.ADAPTER_ARTIFACT_BUCKET, object, version: stored.version };
  const { url, origin: signedOrigin } = await createR2AdapterSigner(env)({ origin });
  expect(signedOrigin).toEqual(origin);
  const get = target => exports.default.fetch(target);
  const issued = await get(url);
  expect(issued.status).toBe(200);
  expect(new TextDecoder().decode(await issued.arrayBuffer())).toBe('sealed bytes');
  expect(issued.headers.get('Cache-Control')).toBe('private, no-store');
  for (const [field, value] of [['key', 'another'], ['version', '0'.repeat(32)], ['expires', '0'], ['signature', 'invalid']]) {
    const changed = new URL(url);
    changed.searchParams.set(field, value);
    expect((await get(changed)).status).toBe(403);
  }
  const differentPath = new URL(url);
  differentPath.pathname += '/other';
  expect((await get(differentPath)).status).toBe(404);
  const expired = await createR2AdapterSigner(env, () => Date.now() - 3600000)({ origin });
  expect((await get(expired.url)).status).toBe(403);
  expect(createR2AdapterSigner({ ...env, ADAPTER_DOWNLOAD_SECRET: '' })).toBeNull();
  await expect(createR2AdapterSigner(env)({ origin: { ...origin, bucket: 'other' } })).rejects.toThrow(/outside/);
  await env.ADAPTER_ARTIFACTS.put(object, 'replacement bytes');
  expect((await get(url)).status).toBe(412);
  const check = await (await fromPage('/pool/deployment/check')).json();
  expect(check.store.adapterDelivery).toEqual({ configured: true, provider: 'r2-version-pinned' });
});
