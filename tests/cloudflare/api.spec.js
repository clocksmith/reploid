import { exports } from 'cloudflare:workers';
import { evictDurableObject, runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { expect, it } from 'vitest';
import { createR2AdapterSigner } from '../../server/cloudflare/api/adapter-delivery.js';

const api = (path, init = {}) => exports.default.fetch(`https://reploid-api.test${path}`, init);
const fromPage = (path, init = {}) => api(path, { ...init, headers: { Origin: 'https://replo.id', ...(init.headers || {}) } });
const admin = (path, init = {}) => api(path, { ...init, headers: { Authorization: 'Bearer migration-test-token', ...(init.headers || {}) } });

it('serves the public discovery routes with the live config hash, and CORS for the page only', async () => {
  for (const path of ['/pool/policies', '/pool/config', '/pool/status', '/pool/peer/rooms/reploid-default/summary']) {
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

const roomMessage = (roomId, relayId) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert', fromPeerId: 'peer-a', relayId, body: { n: relayId } }) });
const relayed = async (path) => (await (await fromPage(path)).json()).messages.map(record => record.relayId);
const documents = (stub, parent) => runInDurableObject(stub, obj => obj.firestore.inventory().find(row => row.parent === parent)?.count ?? 0);

it('serves each room from its own object, for every form of the room route, and never from the coordinator', async () => {
  expect((await fromPage('/pool/peer/rooms/w-own/messages', roomMessage('w-own', 'one'))).status).toBe(201);
  for (const path of ['/pool/peer/rooms/w-own/messages', '/pool/peer/rooms/w-own/messages/', '/pool/peer/rooms/w-own/MESSAGES']) {
    expect(await relayed(path), path).toEqual(['one']);
  }
  expect((await (await fromPage('/pool/peer/rooms/w-own/summary/')).json()).typeCounts).toEqual({ 'provider-advert': 1 });
  expect(await documents(env.PEER_ROOMS.getByName('room:w-own'), 'peer_room_messages')).toBe(1);
  expect(await relayed('/pool/peer/rooms/w-other/messages')).toEqual([]);
  const coordinatorRooms = await runInDurableObject(env.COORDINATOR.getByName('coordinator'),
    obj => obj.firestore.collection('peer_room_messages').where('roomId', '==', 'w-own').get());
  expect(coordinatorRooms.empty).toBe(true);
});

it('refuses room ids no store could hold, and answers errors as JSON', async () => {
  for (const room of ['%E0%A4%A', 'a%2Fb', '..%2Ffoo', '%20foo%20']) {
    const response = await fromPage(`/pool/peer/rooms/${room}/messages`, roomMessage('x', 'r'));
    expect(response.status, room).toBe(400);
    expect(await response.json(), room).toEqual({ error: 'Invalid room id' });
    expect(response.headers.get('Access-Control-Allow-Origin'), room).toBe('https://replo.id');
  }
  const summaryPost = await fromPage('/pool/peer/rooms/w-json/summary', roomMessage('w-json', 'r'));
  expect([summaryPost.status, await summaryPost.json()]).toEqual([404, { error: 'Not found' }]);
  const badJson = await fromPage('/pool/peer/rooms/w-json/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  expect(badJson.status).toBe(400);
  expect(badJson.headers.get('Content-Type')).toMatch(/application\/json/);
});

it('stops a room object\'s alarm once its records are gone, and starts it again on the next request', async () => {
  const stub = env.PEER_ROOMS.getByName('room:w-alarm');
  expect((await fromPage('/pool/peer/rooms/w-alarm/messages', roomMessage('w-alarm', 'a'))).status).toBe(201);
  // The message is still live: pruning keeps the alarm.
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  await runInDurableObject(stub, async obj => {
    for (const [collection] of [['rate_limits'], ['peer_room_messages']]) await obj.firestore.pruneBefore(collection, 'expiresAt', '2999-01-01T00:00:00.000Z');
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  // Warm instance, later request: armed again.
  expect(await relayed('/pool/peer/rooms/w-alarm/messages')).toEqual([]);
  expect(await runDurableObjectAlarm(stub)).toBe(true);
});

it('takes over a room\'s pending messages from the coordinator during a rollout, keeping their order and cursors', async () => {
  const coordinator = env.COORDINATOR.getByName('coordinator');
  for (const relayId of ['c1', 'c2']) {
    const response = await coordinator.fetch('https://coordinator.test/pool/peer/rooms/w-take/messages', roomMessage('w-take', relayId));
    expect(response.status).toBe(201);
  }
  const before = (await (await coordinator.fetch('https://coordinator.test/pool/peer/rooms/w-take/messages')).json()).messages;
  // A client that has read c1 keeps polling with c1's cursor after the switch.
  const cursor = before[0].relaySequence;
  expect((await fromPage('/pool/peer/rooms/w-take/messages', roomMessage('w-take', 'r3'))).status).toBe(201);
  expect(await relayed(`/pool/peer/rooms/w-take/messages?afterSequence=${cursor}`)).toEqual(['c2', 'r3']);
});

it('merges messages the coordinator took during a rollback when the room object returns, and goes on without it', async () => {
  const coordinator = env.COORDINATOR.getByName('coordinator');
  const stub = env.PEER_ROOMS.getByName('room:w-back');
  // Bodies are read: an object with an unread response stream cannot be evicted.
  const status = async (pending) => { const response = await pending; await response.text(); return response.status; };
  const toCoordinator = relayId => status(coordinator.fetch('https://coordinator.test/pool/peer/rooms/w-back/messages', roomMessage('w-back', relayId)));
  expect(await toCoordinator('before')).toBe(201);
  expect(await status(fromPage('/pool/peer/rooms/w-back/messages', roomMessage('w-back', 'a')))).toBe(201);
  const cursor = (await (await fromPage('/pool/peer/rooms/w-back/messages')).json()).messages.at(-1).relaySequence;
  // Rolled back: the coordinator accepts a send.
  await evictDurableObject(stub);
  expect(await toCoordinator('pending')).toBe(201);
  // The next deploy brings the room object back with a new window.
  await runInDurableObject(stub, obj => { obj.env = { ...obj.env, PEER_ROOMS_DRAIN_UNTIL: '2998-01-01T00:00:00.000Z' }; obj.handover = undefined; });
  expect(await status(fromPage('/pool/peer/rooms/w-back/messages', roomMessage('w-back', 'b')))).toBe(201);
  expect(await relayed(`/pool/peer/rooms/w-back/messages?afterSequence=${cursor}`)).toEqual(['pending', 'b']);
  // In a later window with the coordinator unreachable, the room still answers.
  await runInDurableObject(stub, obj => {
    obj.env = { ...obj.env, PEER_ROOMS_DRAIN_UNTIL: '2997-01-01T00:00:00.000Z', COORDINATOR: { getByName: () => ({ exportPeerRoom: async () => { throw new Error('down'); } }) } };
    obj.handover = undefined;
  });
  expect(await status(fromPage('/pool/peer/rooms/w-back/messages', roomMessage('w-back', 'c')))).toBe(201);
  expect(await relayed(`/pool/peer/rooms/w-back/messages?afterSequence=${cursor}`)).toEqual(['pending', 'b', 'c']);
});

it('waits only briefly for a stalled coordinator, and never merges its late answer', async () => {
  const stub = env.PEER_ROOMS.getByName('room:w-stall');
  const late = { roomId: 'w-stall', nextSequence: 1, messages: [{ roomId: 'w-stall', relayId: 'late', relaySequence: 1, type: 'provider-advert',
    createdAt: Date.now(), expiresAt: new Date(Date.now() + 60000).toISOString(), body: { n: 'late' } }] };
  await runInDurableObject(stub, obj => {
    obj.env = { ...obj.env, COORDINATOR: { getByName: () => ({ exportPeerRoom: () => new Promise(resolve => setTimeout(() => resolve(late), 3000)) }) } };
    obj.handover = undefined;
  });
  const started = Date.now();
  const sent = await fromPage('/pool/peer/rooms/w-stall/messages', roomMessage('w-stall', 'now'));
  await sent.text();
  expect(sent.status).toBe(201);
  expect(Date.now() - started).toBeLessThan(2500);
  await new Promise(resolve => setTimeout(resolve, 3200));
  expect(await relayed('/pool/peer/rooms/w-stall/messages')).toEqual(['now']);
  expect(await runInDurableObject(stub, obj => obj.ctx.storage.get('handover'))).toBeUndefined();
});

it('pushes a hint on a room socket for each new message, and nothing else', async () => {
  const opened = await fromPage('/pool/peer/rooms/w-push/socket', { headers: { Upgrade: 'websocket' } });
  expect(opened.status).toBe(101);
  const socket = opened.webSocket;
  socket.accept();
  const hints = [];
  socket.addEventListener('message', event => hints.push(JSON.parse(event.data)));
  const sent = await fromPage('/pool/peer/rooms/w-push/messages', roomMessage('w-push', 'one'));
  await sent.text();
  expect(sent.status).toBe(201);
  await (await fromPage('/pool/peer/rooms/w-push/messages')).text();
  const refused = await fromPage('/pool/peer/rooms/w-push/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  await refused.text();
  await new Promise(resolve => setTimeout(resolve, 100));
  // One message accepted, one hint: reads and refused posts send none.
  expect(hints).toEqual([{ type: 'relay-wake', sequence: expect.any(Number), from: 'peer-a' }]);
  // Hints for one room only.
  const other = await fromPage('/pool/peer/rooms/w-push-other/messages', roomMessage('w-push-other', 'x'));
  await other.text();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(hints).toHaveLength(1);
  // A client that sends is closed.
  const closed = new Promise(resolve => socket.addEventListener('close', event => resolve(event.code)));
  socket.send('hello');
  expect(await closed).toBe(1003);
  const plain = await fromPage('/pool/peer/rooms/w-push/socket');
  expect([plain.status, await plain.json()]).toEqual([426, { error: 'WebSocket required' }]);
  expect((await fromPage('/pool/peer/rooms/a%2Fb/socket', { headers: { Upgrade: 'websocket' } })).status).toBe(400);
});

it('limits room sockets per address and per room, and refuses other origins', async () => {
  const open = (room, address, origin = 'https://replo.id') => api(`/pool/peer/rooms/${room}/socket`,
    { headers: { Upgrade: 'websocket', Origin: origin, 'CF-Connecting-IP': address } });
  const held = [];
  for (let i = 0; i < 8; i += 1) {
    const response = await open('w-cap', '198.51.100.1');
    expect(response.status).toBe(101);
    response.webSocket.accept();
    held.push(response.webSocket);
  }
  const ninth = await open('w-cap', '198.51.100.1');
  expect([ninth.status, await ninth.json()]).toEqual([429, { error: 'Room socket capacity reached' }]);
  for (let address = 2; held.length < 64; address += 1) {
    const response = await open('w-cap', `198.51.100.${address}`);
    expect(response.status).toBe(101);
    response.webSocket.accept();
    held.push(response.webSocket);
  }
  expect((await open('w-cap', '203.0.113.9')).status).toBe(429);
  // Another room has its own places.
  const elsewhere = await open('w-cap-other', '198.51.100.1');
  expect(elsewhere.status).toBe(101);
  elsewhere.webSocket.accept();
  elsewhere.webSocket.close(1000);
  expect((await open('w-cap-other', '198.51.100.1', 'https://evil.example')).status).toBe(403);
  for (const socket of held) socket.close(1000);
});
