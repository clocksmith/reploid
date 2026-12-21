// @vitest-environment node
// Gate 2's parts on one machine: a provider serves its own peer-room relay over HTTP (server/pool/direct-room.js), and
// a Node server that saved its contact (server/jobs/contacts.js) reaches it there with no coordinator, before and
// after the server restarts, over real native WebRTC.
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { openPeerContacts } from '../../server/jobs/contacts.js';
import { openDirectRoom } from '../../server/pool/direct-room.js';
import { openDurablePackJobs } from '../../server/jobs/compose.js';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';
import { createPoolSdk } from '../../shared/pool/sdk.js';
import { createPeerRoomBusFactory } from '../../shared/pool/peer-rendezvous.js';
import net from 'node:net';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createOperationRoomProvider } from '../../apps/poolday/pool/operation-room-network.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from '../fixtures/peer-pack-operation.js';

const RTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
const STANDARD = createNativeRtcAdapter({ RTCPeerConnection: RTC }, { safeClose: true }).RTCPeerConnection;
const until = async (check, label, ms = 30000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`${label} did not settle`);
};
const closers = [];
const previous = globalThis.RTCPeerConnection;
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); globalThis.RTCPeerConnection = previous; });
const temporary = async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-contacts-'));
  closers.push(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
};
const keyId = 'sha256:' + 'c'.repeat(64);

describe('saved contacts', () => {
  it('keeps contacts across a reopen in a private file and refuses malformed ones', async () => {
    const file = path.join(await temporary(), 'state', 'contacts.json');
    const contacts = await openPeerContacts(file);
    expect(contacts.get(keyId)).toBeNull();
    await contacts.save({ providerId: keyId, relayBaseUrl: 'http://192.0.2.1:8791/pool/', roomId: 'room-a' });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    const reopened = await openPeerContacts(file);
    expect(reopened.get(keyId)).toEqual({ providerId: keyId, relayBaseUrl: 'http://192.0.2.1:8791/pool', roomId: 'room-a' });
    for (const bad of [{ providerId: 'peer', relayBaseUrl: 'http://192.0.2.1/pool', roomId: 'r' },
      { providerId: keyId, relayBaseUrl: 'file:///etc/passwd', roomId: 'r' },
      { providerId: keyId, relayBaseUrl: 'http://user:secret@192.0.2.1/pool', roomId: 'r' },
      { providerId: keyId, relayBaseUrl: 'http://192.0.2.1/pool', roomId: '' }]) {
      await expect(reopened.save(bad)).rejects.toThrow('Peer contacts');
    }
    // A change that cannot be written leaves the earlier contacts, and the next change still works.
    const other = 'sha256:' + 'd'.repeat(64);
    await fs.chmod(path.dirname(file), 0o500);
    await expect(reopened.save({ providerId: other, relayBaseUrl: 'http://192.0.2.2/pool', roomId: 'room-b' })).rejects.toThrow();
    expect(reopened.get(other)).toBeNull();
    expect(reopened.list()).toHaveLength(1);
    await fs.chmod(path.dirname(file), 0o700);
    await reopened.save({ providerId: other, relayBaseUrl: 'http://192.0.2.2/pool', roomId: 'room-b' });
    expect((await openPeerContacts(file)).get(other)?.roomId).toBe('room-b');
    await reopened.remove(other);
    // A removal made while a save is still pending removes that contact too.
    const third = 'sha256:' + 'e'.repeat(64);
    await Promise.all([reopened.save({ providerId: third, relayBaseUrl: 'http://192.0.2.3/pool', roomId: 'room-c' }), reopened.remove(third)]);
    expect(reopened.get(third)).toBeNull();
    expect((await openPeerContacts(file)).get(third)).toBeNull();
    await reopened.remove(keyId);
    expect((await openPeerContacts(file)).list()).toEqual([]);
    await fs.writeFile(file, JSON.stringify({ schema: 'other', contacts: [] }));
    await fs.chmod(file, 0o600);
    await expect(openPeerContacts(file)).rejects.toThrow('unknown file');
  });
});

describe('a provider reached at its own relay with no coordinator', () => {
  it('runs a job through the saved contact, and again after the server restarts', async () => {
    globalThis.RTCPeerConnection = STANDARD;
    const registry = createPackOperationRegistry();
    const f = await operationFixture('generate', registry);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    f.alter(events => (async function* () { yield events[0]; await gate; yield* events.slice(1); })());
    const direct = await openDirectRoom();
    closers.push(() => direct.close());
    const roomId = 'direct-room-1';
    const roomBusFactory = createPeerRoomBusFactory({ sdk: createPoolSdk({ baseUrl: direct.baseUrl, authTokenProvider: async () => null }), relay: 'server' });
    const providerIdentity = await packPeerIdentity(), errors = [], records = new Map();
    const key = value => JSON.stringify([value.requesterId, value.jobId, value.attemptId]);
    const journal = {
      async claim(value, owner) { const prior = records.get(key(value)); const record = prior || { ...value, owner, status: 'accepted', updates: [] };
        records.set(key(value), record); return { created: !prior, record: structuredClone(record) }; },
      async markRunning(value) { records.get(key(value)).status = 'running'; },
      async append(value, owner, message) { const record = records.get(key(value)); record.updates.push(structuredClone(message)); record.status = message.body.status; },
      async cancel(value, owner) { const record = { ...value, owner, ...records.get(key(value)), status: 'cancelled' }; record.updates ??= []; records.set(key(value), record); return structuredClone(record); },
      close() {}
    };
    const provider = createOperationRoomProvider({ roomId, roomBusFactory, identity: providerIdentity, models: [f.model], journal,
      observeCapabilities: async () => { const capabilities = await operationCapabilities(f.model);
        capabilities.resources = { ...capabilities.resources, activeJobs: f.executor.getState().active ? 1 : 0 }; return capabilities; },
      authorize: () => true, executor: f.executor, rtcConfig: { iceServers: [] }, onError: error => errors.push(`provider: ${error.message}`) });
    await provider.start();
    closers.push(() => provider.close());

    const directory = await temporary();
    // No room: the server reaches providers only through contacts.
    const room = { rtcConfig: { iceServers: [] }, RTCPeerConnectionImpl: RTC };
    const open = () => openDurablePackJobs({ directory, room, models: [f.model], registry, onError: error => errors.push(`jobs: ${error.message}`) });
    let durable = await open();
    await durable.contacts.save({ providerId: providerIdentity.keyId, relayBaseUrl: direct.baseUrl, roomId });

    // The advert the job names, read through the saved contact alone.
    const advert = await durable.currentAdvert({ providerId: providerIdentity.keyId });
    expect(advert.fromPeerId).toBe(providerIdentity.keyId);
    await expect(durable.currentAdvert({ providerId: 'sha256:' + 'f'.repeat(64) })).rejects.toThrow('No contact or room');

    const submitted = await durable.jobs.submit('caller-1', { requestId: 'r1', request: { advert, model: f.model, input: f.input,
      options: f.options, limits: { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 90000 }, resources: operationResources,
      comparisonPolicy: f.policy, reference: f.output,
      consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] } } });
    await until(async () => (await durable.jobs.read('caller-1', { jobId: submitted.jobId })).progress?.status === 'partial', 'first update');
    durable.close();
    // The restarted server finds the contact in its own state and reaches the provider again.
    durable = await open();
    closers.push(() => durable.close());
    expect(durable.contacts.get(providerIdentity.keyId)?.relayBaseUrl).toBe(direct.baseUrl);
    release();
    await until(async () => (await durable.jobs.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion after restart', 60000);
    expect((await durable.jobs.read('caller-1', { jobId: submitted.jobId })).result.output).toEqual(f.output);
    expect(f.calls()).toBe(1);
    expect(errors.filter(error => !error.includes('advertised load differs'))).toEqual([]);
  }, 90000);

  it('serves only the peer-room relay, and each relay keeps its own messages', async () => {
    const first = await openDirectRoom();
    const message = { peerRoomVersion: 'reploid_peer_room/v1', roomId: 'direct-room-2', type: 'provider-advert-request', body: {}, createdAt: new Date().toISOString() };
    const posted = await fetch(`${first.baseUrl}/peer/rooms/direct-room-2/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(message) });
    expect(posted.status).toBeLessThan(300);
    await first.close();
    const direct = await openDirectRoom();
    closers.push(() => direct.close());
    expect(direct.port).toBeGreaterThan(0);
    expect((await (await fetch(`${direct.baseUrl}/peer/rooms/direct-room-2/messages`)).json()).messages).toEqual([]);
    expect((await fetch(`${direct.baseUrl}/peer/rooms/direct-room-2/messages`)).status).toBe(200);
    // Other pool routes are not there: admission refuses them, or nothing answers.
    for (const route of ['/jobs', '/providers', '/receipts', '/health']) expect([401, 404]).toContain((await fetch(`${direct.baseUrl}${route}`)).status);
  });

  it('sends a hint on the room socket for each message it accepts, as the hosted relay does', async () => {
    const direct = await openDirectRoom();
    closers.push(() => direct.close());
    const socketUrl = direct.baseUrl.replace(/^http/, 'ws') + '/peer/rooms/direct-room-3/socket';
    const socket = new WebSocket(socketUrl);
    const hints = [];
    socket.addEventListener('message', event => hints.push(JSON.parse(event.data)));
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
    const post = (roomId) => fetch(`${direct.baseUrl}/peer/rooms/${roomId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', fromPeerId: 'peer-a', body: {} }) });
    expect((await post('direct-room-3')).status).toBe(201);
    expect((await post('direct-room-other')).status).toBe(201);
    await until(() => hints.length === 1, 'hint');
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(hints).toEqual([{ type: 'relay-wake', sequence: expect.any(Number), from: 'peer-a' }]);
    expect(hints[0].sequence).toBeGreaterThan(Date.parse('2026-01-01') * 1000);
    const closed = new Promise(resolve => socket.addEventListener('close', event => resolve(event.code)));
    socket.send('hello');
    expect(await closed).toBe(1003);
    // A bad room id or another path is refused before any socket opens.
    for (const room of ['a%2Fb/socket', 'direct-room-3/messages']) {
      const refused = new WebSocket(direct.baseUrl.replace(/^http/, 'ws') + '/peer/rooms/' + room);
      const outcome = await new Promise(resolve => { refused.addEventListener('open', () => resolve('open')); refused.addEventListener('error', () => resolve('refused')); });
      expect(outcome, room).toBe('refused');
    }
  });

  it('keeps a live subscriber through a restart of the relay, with hints and without', async () => {
    for (const push of [true, false]) {
      let room = await openDirectRoom();
      const { port } = room;
      const sdk = createPoolSdk({ baseUrl: room.baseUrl, authTokenProvider: null });
      const bus = createPeerRoomBusFactory({ sdk, relay: 'sdk', push, pollIntervalMs: 100 })({ roomId: 'restart-room', localPeerId: 'listener' });
      const seen = [];
      bus.addEventListener('message', event => seen.push(event.data.body.n));
      closers.push(async () => { bus.close(); await room.close(); });
      // A kept-alive connection to the stopped relay can fail once after the restart; the sender tries again.
      const post = async (n, tries = 3) => {
        try {
          return await fetch(`${room.baseUrl}/peer/rooms/restart-room/messages`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ peerRoomVersion: 'reploid_peer_room/v1', roomId: 'restart-room', type: 'provider-advert-request', fromPeerId: 'speaker', relayId: `relay-${n}`, body: { n } }) });
        } catch (error) {
          if (tries <= 1) throw error;
          return post(n, tries - 1);
        }
      };
      for (const n of ['before1', 'before2']) expect((await post(n)).status).toBe(201);
      await until(() => seen.length === 2, 'before, push ' + push);
      await room.close();
      room = await openDirectRoom({ port });
      if (push) await until(() => bus.getStatus().pushed, 'socket back');
      for (const n of ['after1', 'after2']) expect((await post(n)).status).toBe(201);
      await until(() => seen.length === 4, 'after, push ' + push, 15000);
      expect(seen).toEqual(['before1', 'before2', 'after1', 'after2']);
    }
  });

  it('refuses malformed and non-WebSocket upgrades without failing, and caps sockets per address', async () => {
    const direct = await openDirectRoom();
    closers.push(() => direct.close());
    const raw = (request) => new Promise(resolve => {
      const socket = net.connect(direct.port, '127.0.0.1', () => socket.write(request));
      let answer = '';
      socket.on('data', chunk => { answer += chunk; });
      socket.on('close', () => resolve(answer.split('\r\n')[0]));
      socket.on('error', () => resolve(answer.split('\r\n')[0]));
    });
    expect(await raw('GET //[::1/socket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')).toBe('HTTP/1.1 400 Bad Request');
    expect(await raw('POST /pool/peer/rooms/r/socket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')).toBe('HTTP/1.1 426 Upgrade Required');
    const url = direct.baseUrl.replace(/^http/, 'ws') + '/peer/rooms/cap-room/socket';
    const open = () => new Promise(resolve => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolve(socket));
      socket.addEventListener('error', () => resolve(null));
    });
    const held = [];
    for (let i = 0; i < 8; i += 1) held.push(await open());
    expect(held.every(Boolean)).toBe(true);
    expect(await open()).toBeNull();
    // A place freed is a place again.
    held.pop().close();
    await new Promise(resolve => setTimeout(resolve, 100));
    const again = await open();
    expect(again).not.toBeNull();
    for (const socket of [...held, again]) socket.close();
    // Still serving.
    expect((await fetch(`${direct.baseUrl}/peer/rooms/cap-room/messages`)).status).toBe(200);
  });
});
