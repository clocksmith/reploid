// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { openFleetCredits } from '../../server/fleet/credits.js';
import { startFleetService } from '../../server/fleet/service.js';
import { createFleetClient } from '../../server/fleet/client.js';
import { joinFleetByCode } from '../../server/fleet/join.js';
import worker, * as edge from '../../server/fleet/ledger-edge-worker.js';
const { MAX_BODY_BYTES, RATE_BINDINGS, RATE_LIMITS, RATE_PERIOD_SECONDS } = edge;
import { startSelfServeServer, selfServeConfiguration } from '../helpers/self-serve-fleet.js';
import { openHostedSelfServe } from '../../server/fleet/self-serve-mount.js';
import http from 'node:http';
import {
  createAccountSessionProof,
  createComputerGrant,
  getAccountRootIdentity,
  resetAccountRootIdentityForTests,
  verifyComputerGrant
} from '../../shared/pool/account-root-proof.js';

const EDGE = 'https://reploid-ledger.reploid.workers.dev';
const model = { id: 'test-model', identity: 'sha256:' + 'a'.repeat(64) };
const placementPolicy = { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 10000, minResidencyMs: 1000, maxRouteCandidates: 100, queuedRequestsPerReplica: 2 };
let root, credits, service, keys, calls;

/**
 * Stand-ins for the three Workers rate limiting bindings: each counts per key and refuses past its limit, as the
 * platform's `limit({ key })` does. `limits` overrides a kind's limit; `seen` records every key asked.
 */
function limiters(limits = {}, seen = []) {
  return Object.fromEntries(Object.entries(RATE_BINDINGS).map(([kind, name]) => {
    const counts = new Map();
    return [name, { async limit({ key }) {
      seen.push(`${kind}:${key}`);
      counts.set(key, (counts.get(key) || 0) + 1);
      return { success: counts.get(key) <= (limits[kind] ?? RATE_LIMITS[kind]) };
    } }];
  }));
}
/** A stand-in for the Workers VPC binding: forwards to `target` (a loopback ledger) and records what arrived. */
function binding(target) {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      calls.push({ method: request.method, path: url.pathname, search: url.search, headers: Object.fromEntries(request.headers) });
      return fetch(new URL(url.pathname, target), { method: request.method, headers: request.headers,
        ...(request.method === 'POST' ? { body: await request.arrayBuffer() } : {}) });
    }
  };
}
function environment(overrides = {}) {
  return { LEDGER_ROUTE: 'enabled', LEDGER: binding(service.url.replace(/\/v1\/fleet$/, '')),
    ...limiters(), ...overrides };
}
const edgeClient = (identity, env) => createFleetClient({ url: `${EDGE}/v1/fleet`, identity,
  fetchImpl: (url, init) => worker.fetch(new Request(url, { ...init, headers: { ...init.headers, 'cf-connecting-ip': '203.0.113.7' } }), env) });
const call = (env, pathname, init = {}) => worker.fetch(new Request(EDGE + pathname, init), env);
const envelope = (participantId = keys[0].peerId) => JSON.stringify({ schema: 'reploid.fleet-service-request/v1', participantId,
  operation: 'snapshot', payload: {}, at: Date.now(), nonce: 'n-1', signature: 'not-a-signature' });

beforeEach(async () => {
  calls = [];
  root = await mkdtemp(path.join(os.tmpdir(), 'ledger-edge-'));
  keys = await Promise.all([0, 1].map(() => createSigningIdentity({ algorithm: 'Ed25519' })));
  credits = await openFleetCredits({ file: path.join(root, 'credits.sqlite'),
    computers: keys.map((key, index) => ({ id: `machine-${index}`, name: `Machine ${index}`, ownerId: `owner-${index}`,
      providers: [{ participantId: key.peerId, publicJwk: key.publicJwk }] })),
    policy: { schema: 'reploid.service-credit-policy/v1', version: 'test/1', unit: 'noncash-service-credit',
      creditsPerOutputToken: 1, maxDebt: 100, maxOutputTokens: 20, maxPendingPerComputer: 2,
      maxClockSkewMs: 10000, maxRequestMs: 60000, allowSameOwner: false, wholeModelTerminalCharge: 0 } });
  service = await startFleetService({ credits, models: [model], placementPolicy });
});
afterEach(async () => { await service?.close(); credits?.close(); await rm(root, { recursive: true, force: true }); });

describe('ledger edge Worker', () => {
  it('is off by default in its deploy config, and off answers 404 without touching the binding', async () => {
    const source = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../deploy/cloudflare/wrangler.ledger.jsonc'), 'utf8');
    expect(source).toMatch(/"LEDGER_ROUTE": "disabled"/);
    // The limiter costs no Durable Object request: the object it used is deleted by a migration, and the config's
    // three rate limiting bindings carry exactly the Worker's limits and period.
    expect(source).not.toMatch(/durable_objects/);
    expect(source).toMatch(/"tag": "v2", "deleted_classes": \["LedgerRateLimit"\]/);
    expect(edge.LedgerRateLimit).toBeUndefined();
    const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, ''));
    expect(config.ratelimits.map(row => [row.name, row.simple.limit, row.simple.period])).toEqual(
      Object.entries(RATE_BINDINGS).map(([kind, name]) => [name, RATE_LIMITS[kind], RATE_PERIOD_SECONDS]));
    expect(new Set(config.ratelimits.map(row => row.namespace_id)).size).toBe(3);
    for (const env of [environment({ LEDGER_ROUTE: 'disabled' }), environment({ LEDGER_ROUTE: undefined }), {}]) {
      const response = await call(env, '/v1/fleet/coordinator');
      expect(response.status).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it('passes the ledger routes and the ledger itself decides: enrolled callers answered, unenrolled refused', async () => {
    const env = environment();
    const coordinator = await call(env, '/v1/fleet/coordinator');
    expect(coordinator.status).toBe(404);
    expect(await coordinator.json()).toEqual({ error: 'This ledger signs no settlement statements: it has no coordinator key' });

    const snapshot = await edgeClient(keys[0], env).call('snapshot', {});
    expect(snapshot.accounts.map(account => account.id)).toEqual(expect.arrayContaining(['owner-0', 'owner-1']));

    const stranger = await createSigningIdentity({ algorithm: 'Ed25519' });
    await expect(edgeClient(stranger, env).call('snapshot', {})).rejects.toMatchObject({ message: 'Invalid fleet request signature', code: 'FLEET_REJECTED' });
    // A real key that signs someone else's participantId is refused by the ledger too.
    const forged = await call(env, '/v1/fleet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: envelope() });
    expect(forged.status).toBe(400);
    expect((await forged.json()).error).toMatch(/Invalid or stale fleet request|Invalid fleet request signature/);
    expect(calls.map(row => `${row.method} ${row.path}`)).toEqual(['GET /v1/fleet/coordinator', 'POST /v1/fleet', 'POST /v1/fleet', 'POST /v1/fleet']);
  });

  it('forwards the body byte for byte and none of the caller\'s other headers', async () => {
    const seen = [];
    const env = environment({ LEDGER: { async fetch(request) { seen.push({ headers: Object.fromEntries(request.headers), body: await request.text() });
      return new Response('{"result":1}', { headers: { 'content-type': 'application/json' } }); } } });
    const body = envelope().replace('{', '{ ');
    const response = await call(env, '/v1/fleet', { method: 'POST', body, headers: { 'content-type': 'application/json',
      authorization: 'Bearer caller', cookie: 'a=b', 'cf-access-client-id': 'x', 'cf-access-client-secret': 'y', 'x-forwarded-for': '10.0.0.1', origin: 'https://replo.id' } });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"result":1}');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0].body).toBe(body);
    expect(Object.keys(seen[0].headers).sort()).toEqual(['accept', 'content-type']);
  });

  it('refuses everything outside its routes without reaching the binding', async () => {
    const env = environment();
    const refused = [
      ['/', 'GET', 404], ['/v1', 'GET', 404], ['/v1/fleet/', 'POST', 404], ['/v1/fleetx', 'POST', 404], ['/v1/fleet/x', 'GET', 404],
      ['/v1/fleet?x=1', 'POST', 404], ['/v1/fleet/coordinator?x=1', 'GET', 404], ['/v1/fleet/coordinator/', 'GET', 404],
      ['/v1/fleet/../api', 'GET', 404], ['/v1/fleet/%2e%2e/api', 'GET', 404], ['/v1/fleet/invites', 'POST', 404], ['/v1/fleet/client?x=1', 'GET', 404],
      ['/v1/fleet/pairings/pair-1', 'GET', 404], ['/v1/fleet/account', 'DELETE', 405], ['/v1/fleet/join', 'GET', 405], ['/v1/fleet/account', 'GET', 401],
      ['/v1/fleet', 'GET', 405], ['/v1/fleet', 'PUT', 405], ['/v1/fleet', 'DELETE', 405], ['/v1/fleet', 'OPTIONS', 405],
      ['/v1/fleet/coordinator', 'POST', 405], ['/v1/fleet/coordinator', 'OPTIONS', 405]
    ];
    for (const [pathname, method, status] of refused) {
      const response = await call(env, pathname, { method, ...(['POST', 'PUT'].includes(method) ? { body: envelope(), headers: { 'content-type': 'application/json' } } : {}) });
      expect([pathname, method, response.status]).toEqual([pathname, method, status]);
      expect(response.headers.get('access-control-allow-origin')).toBeNull();
    }
    const badBodies = [
      [{ 'content-type': 'text/plain' }, envelope(), 415],
      [{}, envelope(), 415],
      [{ 'content-type': 'application/json' }, 'not json', 400],
      [{ 'content-type': 'application/json' }, '[]', 400],
      [{ 'content-type': 'application/json' }, '{"schema":"other","participantId":"p"}', 400],
      [{ 'content-type': 'application/json' }, JSON.stringify({ schema: 'reploid.fleet-service-request/v1' }), 400],
      [{ 'content-type': 'application/json' }, JSON.stringify({ schema: 'reploid.fleet-service-request/v1', participantId: 'p', pad: 'x'.repeat(MAX_BODY_BYTES) }), 413]
    ];
    for (const [headers, body, status] of badBodies) {
      expect((await call(env, '/v1/fleet', { method: 'POST', headers, body })).status).toBe(status);
    }
    // An oversize body sent without a length is counted as it streams.
    const chunk = new TextEncoder().encode('x'.repeat(65536));
    let sent = 0;
    const stream = new ReadableStream({ pull(controller) { if (sent++ < 8) controller.enqueue(chunk); else controller.close(); } });
    expect((await call(env, '/v1/fleet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' })).status).toBe(413);
    expect(calls).toEqual([]);
  });

  it('rate limits per address, per participant and in total, and fails closed without limiters', async () => {
    const byAddress = environment(limiters({ address: 2 }));
    const statuses = [];
    for (let index = 0; index < 3; index++) {
      statuses.push((await call(byAddress, '/v1/fleet/coordinator', { headers: { 'cf-connecting-ip': '198.51.100.1' } })).status);
    }
    expect(statuses).toEqual([404, 404, 429]);
    expect((await call(byAddress, '/v1/fleet/coordinator', { headers: { 'cf-connecting-ip': '198.51.100.2' } })).status).toBe(404);

    const byParticipant = environment(limiters({ participant: 1 }));
    const post = (env, id) => call(env, '/v1/fleet', { method: 'POST', headers: { 'content-type': 'application/json' }, body: envelope(id) });
    expect((await post(byParticipant, 'peer:a')).status).toBe(400);
    expect((await post(byParticipant, 'peer:a')).status).toBe(429);
    expect((await post(byParticipant, 'peer:b')).status).toBe(400);

    const total = environment(limiters({ total: 1 }));
    expect((await call(total, '/v1/fleet/coordinator')).status).toBe(404);
    expect((await call(total, '/v1/fleet/coordinator')).status).toBe(429);

    const before = calls.length;
    for (const name of Object.values(RATE_BINDINGS)) {
      expect((await post(environment({ [name]: undefined }), 'peer:c')).status).toBe(429);
      expect((await post(environment({ [name]: { limit: async () => { throw Error('limiter down'); } } }), 'peer:c')).status).toBe(429);
      expect((await post(environment({ [name]: { limit: async () => ({}) } }), 'peer:c')).status).toBe(429);
    }
    expect((await post(environment({ LIMIT_ADDRESS: undefined, LIMIT_PARTICIPANT: undefined, LIMIT_TOTAL: undefined }), 'peer:c')).status).toBe(429);
    expect(RATE_LIMITS).toEqual({ address: 240, participant: 240, total: 1200 });
    expect(calls.length).toBe(before);
  });

  it('asks each limiter once per request, keyed by the edge address, the participant and one shared total', async () => {
    const seen = [], env = environment(limiters({}, seen));
    await call(env, '/v1/fleet', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.7' }, body: envelope('peer:a') });
    expect(seen).toEqual(['address:198.51.100.7', 'participant:peer:a', 'total:total']);
    seen.length = 0;
    await call(env, '/v1/fleet/coordinator');
    expect(seen).toEqual(['address:unknown', 'total:total']);
  });

  it('answers a plain 503 naming no upstream when the ledger is down, locked or answers anything but its JSON', async () => {
    const stopped = service.url.replace(/\/v1\/fleet$/, ''); await service.close(); service = { url: stopped + '/v1/fleet', close: async () => {} };
    const html = '<html>Bad gateway: 127.0.0.1:18443 ledger.internal</html>';
    const upstreams = [
      environment(),
      environment({ LEDGER: undefined }),
      environment({ LEDGER: { fetch: async () => new Response(html, { status: 502, headers: { 'content-type': 'text/html' } }) } }),
      environment({ LEDGER: { fetch: async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }) } }),
      environment({ LEDGER: { fetch: async () => new Response('{"error":"x"}', { status: 500, headers: { 'content-type': 'application/json' } }) } }),
      environment({ LEDGER: { fetch: async () => new Response('{not json', { status: 200, headers: { 'content-type': 'application/json' } }) } }),
      environment({ LEDGER: { fetch: async () => new Response(null, { status: 302, headers: { location: 'https://login.example/' } }) } }),
      environment({ LEDGER: { fetch: async () => new Response(`{"a":"${'x'.repeat(1048576)}"}`, { headers: { 'content-type': 'application/json' } }) } })
    ];
    for (const env of upstreams) {
      const response = await call(env, '/v1/fleet/coordinator');
      expect(response.status).toBe(503);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ error: 'The ledger is not reachable right now (it may be stopped or locked). Try again later.' });
      expect(text).not.toMatch(/127\.0\.0\.1|18443|internal|html|login/);
    }
    const nonJsonClient = createFleetClient({
      url: `${EDGE}/v1/fleet`,
      identity: keys[0],
      fetchImpl: async () => new Response(html, { status: 502, headers: { 'content-type': 'text/html' } }),
    });
    await expect(nonJsonClient.call('snapshot', {})).rejects.toMatchObject({ code: 'FLEET_UNAVAILABLE', status: 502 });
    const okHtmlClient = createFleetClient({
      url: `${EDGE}/v1/fleet`,
      identity: keys[0],
      fetchImpl: async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }),
    });
    await expect(okHtmlClient.call('snapshot', {})).rejects.toMatchObject({ code: 'FLEET_UNAVAILABLE', status: 502 });
  });
});

describe('self-serve account routes through the edge', () => {
  const PAGE = 'https://replo.id';
  let hosted, env;
  beforeEach(async () => {
    hosted = await startSelfServeServer(path.join(root, 'self-serve'), { accountCreation: 'invite',
      network: { serviceUrl: `${EDGE}/v1/fleet`, pageOrigin: PAGE } });
    env = { LEDGER_ROUTE: 'enabled', LEDGER_PAGE_ORIGINS: PAGE, LEDGER: binding(hosted.origin), ...limiters() };
  });
  afterEach(async () => { await hosted.close(); });
  /** A call as the replo.id page makes it: its Origin, the sign-in token, and the address the edge reports. */
  const page = async (method, route, { token, body, address = '203.0.113.7', origin = PAGE } = {}) => {
    const response = await call(env, route, { method, headers: { origin, 'cf-connecting-ip': address, 'x-forwarded-for': '10.0.0.1',
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, cors: response.headers.get('access-control-allow-origin'), value: response.status === 204 ? null : await response.json() };
  };

  it('lets the page sign up with an invite, pair a computer and read its account, and nobody else\'s page', async () => {
    expect(await page('OPTIONS', '/v1/fleet/account')).toMatchObject({ status: 204, cors: PAGE });
    expect(await page('OPTIONS', '/v1/fleet/account', { origin: 'https://elsewhere.example' })).toMatchObject({ status: 403, cors: null });
    expect(await page('GET', '/v1/fleet/client', { origin: 'https://elsewhere.example' })).toMatchObject({ status: 403, cors: null });
    expect(await page('GET', '/v1/fleet/client')).toMatchObject({ status: 200, cors: PAGE, value: { accountCreation: 'invite' } });
    // No token: answered here, readable by the page, and the ledger is not asked.
    const before = calls.length;
    expect(await page('GET', '/v1/fleet/account')).toMatchObject({ status: 401, cors: PAGE, value: { code: 'sign_in_required' } });
    expect(calls.length).toBe(before);

    // The ledger's own refusals arrive with the codes the page acts on, not as an outage.
    const token = 'test:erin:verified';
    expect(await page('GET', '/v1/fleet/account', { token })).toMatchObject({ status: 404, cors: PAGE, value: { code: 'account_required' } });
    expect(await page('POST', '/v1/fleet/account', { token, body: {} })).toMatchObject({ status: 403, value: { code: 'invite_required' } });
    const { code } = hosted.selfServe.createInvite();
    const created = await page('POST', '/v1/fleet/account', { token, body: { invite: code } });
    expect(created).toMatchObject({ status: 200, cors: PAGE, value: { account: { verified: true } } });

    // A computer joins through the same edge; the page confirms the fingerprint it printed.
    const pairing = (await page('POST', '/v1/fleet/pairings', { token, body: {} })).value;
    let shown = null;
    const joining = joinFleetByCode({ code: pairing.code, service: EDGE, name: 'erin-laptop', pollMs: 20, allowLegacyPairing: true,
      stateDirectory: path.join(root, 'erin'), weightsDirectory: path.join(root, 'weights'), onClaimed: value => { shown = value.fingerprint; },
      fetchImpl: (url, init) => worker.fetch(new Request(url, { ...init, headers: { ...init.headers, 'cf-connecting-ip': '198.51.100.20' } }), env) });
    let claimed;
    for (let tries = 0; tries < 200 && claimed?.state !== 'claimed'; tries++) {
      claimed = (await page('GET', `/v1/fleet/pairings/${pairing.id}`, { token })).value;
      if (claimed.state !== 'claimed') await new Promise(resolve => setTimeout(resolve, 10));
    }
    // The page can read the claim before the joining computer has its own reply.
    await vi.waitFor(() => expect(shown).not.toBeNull());
    expect(claimed.computer.fingerprint).toBe(shown);
    expect(await page('POST', `/v1/fleet/pairings/${pairing.id}/confirm`, { token, body: { fingerprint: shown } })).toMatchObject({ status: 200 });
    const joined = await joining;
    // The shown command names the service, and the computer trusts the page, not the service's origin.
    expect(pairing.command).toBe(`npx reploid join ${pairing.code} --service ${EDGE}`);
    expect(JSON.parse(await readFile(joined.hostFile, 'utf8'))).toMatchObject({ serviceUrl: `${EDGE}/v1/fleet`, origin: PAGE, browserBridge: { origins: [PAGE] } });
    const account = await page('GET', '/v1/fleet/account', { token });
    expect(account.value.computers.map(row => row.participantId)).toEqual([joined.participantId]);
    expect(await page('GET', '/v1/fleet/statement', { token })).toMatchObject({ status: 200, cors: PAGE });
    // The computer routes are not for pages: no CORS on them.
    expect(calls.filter(row => row.path.startsWith('/v1/fleet/join')).length).toBeGreaterThan(1);
    expect((await page('POST', '/v1/fleet/join', { body: { participantId: 'peer:x' } })).cors).toBeNull();
  });

  it('gives the ledger the edge-reported address and the sign-in token only where a session is needed', async () => {
    const seen = [];
    env.LEDGER = { async fetch(request) { seen.push({ path: new URL(request.url).pathname, headers: Object.fromEntries(request.headers) });
      return new Response('{}', { headers: { 'content-type': 'application/json' } }); } };
    await page('GET', '/v1/fleet/account', { token: 'test:erin:verified' });
    await page('GET', '/v1/fleet/client', { token: 'test:erin:verified' });
    await page('POST', '/v1/fleet/join', { token: 'test:erin:verified', body: { participantId: 'peer:x' } });
    expect(seen.map(row => [row.path, row.headers.authorization ?? null, row.headers['x-forwarded-for']])).toEqual([
      ['/v1/fleet/account', 'Bearer test:erin:verified', '203.0.113.7'],
      ['/v1/fleet/client', null, '203.0.113.7'],
      ['/v1/fleet/join', null, '203.0.113.7']
    ]);
    expect(seen.every(row => !('origin' in row.headers) && !('cookie' in row.headers))).toBe(true);
    // A malformed token never reaches the ledger.
    const response = await call(env, '/v1/fleet/account', { headers: { authorization: 'Basic abc' } });
    expect(response.status).toBe(401);
    expect(seen).toHaveLength(3);
  });

  it('forwards Authorization: Reploid proofs with x-reploid-forwarded-origin, rejects invalid/replayed proofs, and persists signed computer grants in host.json', async () => {
    resetAccountRootIdentityForTests();
    const rootHosted = await openHostedSelfServe(selfServeConfiguration(path.join(root, 'root-key-self-serve'), {
      accountCreation: 'invite',
      network: { serviceUrl: `${EDGE}/v1/fleet`, pageOrigin: PAGE }
    }), { roomToken: 'room-token-for-the-root-key-edge-test-000000' });
    const rootServer = http.createServer((req, res) => void rootHosted.handle(req, res));
    await new Promise(resolve => rootServer.listen(0, '127.0.0.1', resolve));
    const rootOrigin = `http://127.0.0.1:${rootServer.address().port}`;
    const rootCalls = [];
    const rootEnv = {
      LEDGER_ROUTE: 'enabled',
      LEDGER_PAGE_ORIGINS: PAGE,
      LEDGER: {
        async fetch(request) {
          const url = new URL(request.url);
          rootCalls.push({ method: request.method, path: url.pathname, headers: Object.fromEntries(request.headers) });
          return fetch(new URL(url.pathname, rootOrigin), {
            method: request.method,
            headers: request.headers,
            ...(request.method === 'POST' ? { body: await request.arrayBuffer() } : {})
          });
        }
      },
      ...limiters()
    };

    try {
      const identity = await getAccountRootIdentity();
      // Malformed or oversized Reploid proofs are rejected at the edge without touching the ledger.
      for (const badAuth of ['Reploid bad!chars', `Reploid ${'a'.repeat(2049)}`, 'Reploid ']) {
        const refused = await call(rootEnv, '/v1/fleet/account', { headers: { origin: PAGE, authorization: badAuth } });
        expect(refused.status).toBe(401);
      }
      expect(rootCalls).toEqual([]);

      const signedPage = async (method, route, body) => {
        const serialized = body === undefined ? '' : JSON.stringify(body);
        const proof = await createAccountSessionProof({ audience: EDGE, method, path: route, body: serialized, getAccountIdentity: async () => identity });
        const response = await call(rootEnv, route, {
          method,
          headers: {
            origin: PAGE,
            'cf-connecting-ip': '203.0.113.9',
            authorization: `Reploid ${proof}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' })
          },
          ...(body === undefined ? {} : { body: serialized })
        });
        return { status: response.status, proof, value: await response.json() };
      };

      // A valid unused proof bound to one body cannot be sent with a substituted JSON body.
      const boundProof = await createAccountSessionProof({ audience: EDGE, method: 'POST', path: '/v1/fleet/account', body: JSON.stringify({ invite: 'AAAA-AAAA' }), getAccountIdentity: async () => identity });
      const substituted = await call(rootEnv, '/v1/fleet/account', {
        method: 'POST',
        headers: { origin: PAGE, 'cf-connecting-ip': '203.0.113.9', authorization: `Reploid ${boundProof}`, 'content-type': 'application/json' },
        body: JSON.stringify({ invite: 'BBBB-BBBB' })
      });
      expect(substituted.status).toBe(401);

      // Proof signed for pageOrigin instead of the ledger's serviceUrl audience is rejected.
      const pageAudProof = await createAccountSessionProof({ audience: PAGE, method: 'GET', path: '/v1/fleet/account', getAccountIdentity: async () => identity });
      const wrongAud = await call(rootEnv, '/v1/fleet/account', {
        method: 'GET',
        headers: { origin: PAGE, 'cf-connecting-ip': '203.0.113.9', authorization: `Reploid ${pageAudProof}` }
      });
      expect(wrongAud.status).toBe(401);

      const { code } = rootHosted.selfServe.createInvite();
      const created = await signedPage('POST', '/v1/fleet/account', { invite: code });
      expect(created.status).toBe(200);
      expect(created.value.account.verified).toBe(true);
      expect(created.value.credits.debtLimit).toBe(40);
      expect(rootCalls[rootCalls.length - 1].headers.authorization).toMatch(/^Reploid [A-Za-z0-9_-]+$/);
      expect(rootCalls[rootCalls.length - 1].headers['x-reploid-forwarded-origin']).toBe(EDGE);

      // Replaying the exact same single-use Reploid proof is refused with 401.
      const replayed = await call(rootEnv, '/v1/fleet/account', {
        method: 'POST',
        headers: { origin: PAGE, 'cf-connecting-ip': '203.0.113.9', authorization: `Reploid ${created.proof}`, 'content-type': 'application/json' },
        body: JSON.stringify({ invite: code })
      });
      expect(replayed.status).toBe(401);

      // Pair a computer with a signed reploid.account-computer-grant/v1 and verify join.js saves accountGrant in host.json.
      const pairing = (await signedPage('POST', '/v1/fleet/pairings', {})).value;
      let shown = null;
      const joining = joinFleetByCode({
        code: pairing.code,
        service: EDGE,
        name: 'suby-worker',
        pollMs: 20,
        stateDirectory: path.join(root, 'suby-worker'),
        weightsDirectory: path.join(root, 'weights'),
        onClaimed: value => { shown = value.fingerprint; },
        fetchImpl: (url, init) => worker.fetch(new Request(url, { ...init, headers: { ...init.headers, 'cf-connecting-ip': '198.51.100.25' } }), rootEnv)
      });

      let claimed;
      for (let tries = 0; tries < 200 && claimed?.state !== 'claimed'; tries++) {
        claimed = (await signedPage('GET', `/v1/fleet/pairings/${pairing.id}`)).value;
        if (claimed.state !== 'claimed') await new Promise(resolve => setTimeout(resolve, 10));
      }
      // The page can read the claim before the joining computer has its own reply.
      await vi.waitFor(() => expect(shown).not.toBeNull());
      expect(claimed.computer.fingerprint).toBe(shown);

      const grant = await createComputerGrant({
        accountIdentity: identity,
        computerParticipantId: claimed.computer.participantId,
        computerName: claimed.computer.name
      });
      const confirmed = await signedPage('POST', `/v1/fleet/pairings/${pairing.id}/confirm`, { fingerprint: shown, grant });
      expect(confirmed.status).toBe(200);

      const joined = await joining;
      const savedHost = JSON.parse(await readFile(joined.hostFile, 'utf8'));
      expect(savedHost.accountGrant).toEqual(grant);
      expect(await verifyComputerGrant(savedHost.accountGrant, { expectedAccountKeyId: identity.keyId, expectedComputerId: joined.participantId }))
        .toMatchObject({ computerParticipantId: joined.participantId });

      const account = await signedPage('GET', '/v1/fleet/account');
      expect(account.status).toBe(200);
      expect(account.value.computers[0].grant).toEqual(grant);
    } finally {
      resetAccountRootIdentityForTests();
      await new Promise(resolve => { rootServer.close(resolve); rootServer.closeAllConnections(); });
      rootHosted.close();
    }
  });
});
