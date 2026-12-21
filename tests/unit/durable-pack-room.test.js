// @vitest-environment node
// A durable Pack job from a Node server to a provider in a peer room, over real native WebRTC (@roamhq/wrtc) on this
// machine: the server signs the connection ticket and the job, the provider answers ready, and the signed stream
// crosses a dedicated data channel. The room is in memory; the provider runs the synthetic Pack session.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { openJobStore } from '../../server/jobs/job-store.js';
import { createDurableJobs } from '../../server/jobs/durable-jobs.js';
import { createPackJobExecutor } from '../../server/jobs/pack-executor.js';
import { createProviderConnector } from '../../server/jobs/operation-connect.js';
import { openDurablePackJobs } from '../../server/jobs/compose.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createInMemoryPeerRoomBusNetwork } from '../../shared/pool/peer-rendezvous.js';
import { createOperationRoomProvider } from '../../apps/poolday/pool/operation-room-network.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from '../fixtures/peer-pack-operation.js';

const RTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
// The provider stands in for a tab, whose WebRTC is standard: native channels are normalized as a Node host does.
const STANDARD = createNativeRtcAdapter({ RTCPeerConnection: RTC }, { safeClose: true }).RTCPeerConnection;
const until = async (check, label, ms = 20000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`${label} did not settle`);
};
/** The provider's journal in memory; a Node test has no IndexedDB. */
function memoryJournal() {
  const records = new Map();
  const key = value => JSON.stringify([value.requesterId, value.jobId, value.attemptId]);
  return {
    async claim(value, owner) {
      const prior = records.get(key(value));
      const record = prior || { ...value, owner, status: 'accepted', updates: [] };
      records.set(key(value), record);
      return { created: !prior, record: structuredClone(record) };
    },
    async markRunning(value) { records.get(key(value)).status = 'running'; },
    async append(value, owner, message) { const record = records.get(key(value)); record.updates.push(structuredClone(message)); record.status = message.body.status; },
    async cancel(value, owner) { const record = { ...value, owner, ...records.get(key(value)), status: 'cancelled' }; record.updates ??= []; records.set(key(value), record); return structuredClone(record); },
    close() {}
  };
}
const closers = [];
const previous = globalThis.RTCPeerConnection;
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); globalThis.RTCPeerConnection = previous; });

describe('a durable Pack job over a peer room and native WebRTC', () => {
  it('connects to the provider, runs the job and keeps the ending it verified', async () => {
    globalThis.RTCPeerConnection = STANDARD; // the provider side uses the platform's WebRTC, as in a tab
    const registry = createPackOperationRegistry();
    const f = await operationFixture('generate', registry);
    const providerIdentity = await packPeerIdentity(), serverIdentity = await packPeerIdentity();
    const network = createInMemoryPeerRoomBusNetwork(), roomId = 'room-durable-1', rtcConfig = { iceServers: [] };
    const roomBusFactory = options => network.createBus(options);
    const errors = [];
    const provider = createOperationRoomProvider({ roomId, roomBusFactory, identity: providerIdentity, models: [f.model], journal: memoryJournal(),
      observeCapabilities: () => operationCapabilities(f.model), authorize: () => true, executor: f.executor, rtcConfig,
      onError: error => errors.push(`provider: ${error.message}`) });
    await provider.start();
    closers.push(() => provider.close());

    // Discovery: ask the room, as a requester does, and take the provider's signed advert.
    const discovery = roomBusFactory({ roomId, role: 'requester' });
    let advert = null, answered = null;
    discovery.addEventListener('message', event => { if (event.data?.type === 'provider-advert') { advert = event.data.body.advert; answered = event.data.body.requestId; } });
    await discovery.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', body: { requestId: 'discovery-1' }, createdAt: new Date().toISOString() });
    await until(() => advert !== null, 'provider advert');
    // The provider's answer names the request it answers.
    expect(answered).toBe('discovery-1');
    discovery.close();

    const connect = createProviderConnector({ identity: serverIdentity, roomId, roomBusFactory, rtcConfig, RTCPeerConnectionImpl: RTC });
    const executor = createPackJobExecutor({ identity: serverIdentity, connect, models: [f.model], registry,
      onError: error => errors.push(`requester: ${error.message}`) });
    const store = await openJobStore(':memory:');
    const host = createDurableJobs({ store, executor, onError: error => errors.push(`host: ${error.message}`) });
    closers.push(() => { host.close(); store.close(); });

    const limits = { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 60000 };
    const submitted = await host.submit('caller-1', { requestId: 'r1', request: { advert, model: f.model, input: f.input,
      options: f.options, limits, resources: operationResources, comparisonPolicy: f.policy, reference: f.output,
      consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] } } });
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion');
    const read = await host.read('caller-1', { jobId: submitted.jobId });
    expect(read.result.output).toEqual(f.output);
    expect(f.calls()).toBe(1);
    expect(errors).toEqual([]);
  }, 60000);

  it('composes from a state directory with a room, the job outlives a server restart, and a replayed ticket opens nothing', async () => {
    globalThis.RTCPeerConnection = STANDARD;
    const registry = createPackOperationRegistry();
    const f = await operationFixture('generate', registry);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    closers.push(() => release());
    f.alter(events => (async function* () { yield events[0]; await gate; yield* events.slice(1); })());
    const providerIdentity = await packPeerIdentity();
    const network = createInMemoryPeerRoomBusNetwork(), roomId = 'room-durable-compose';
    const roomBusFactory = options => network.createBus(options);
    const errors = [];
    const provider = createOperationRoomProvider({ roomId, roomBusFactory, identity: providerIdentity, models: [f.model], journal: memoryJournal(),
      observeCapabilities: () => operationCapabilities(f.model), authorize: () => true, executor: f.executor, rtcConfig: { iceServers: [] },
      onError: error => errors.push(`provider: ${error.message}`) });
    await provider.start();
    closers.push(() => provider.close());
    const discovery = roomBusFactory({ roomId, role: 'requester' });
    let advert = null;
    discovery.addEventListener('message', event => { if (event.data?.type === 'provider-advert') advert = event.data.body.advert; });
    await discovery.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', body: {}, createdAt: new Date().toISOString() });
    await until(() => advert !== null, 'provider advert');
    discovery.close();
    // Anyone in the room sees each connection request; this one keeps copies to replay.
    const spy = roomBusFactory({ roomId, role: 'requester' }), requests = [], sessions = new Set(), accepted = [];
    spy.addEventListener('message', event => {
      if (event.data?.type === 'peer-run-request') requests.push(structuredClone(event.data));
      if (event.data?.type === 'webrtc-signal') sessions.add(event.data.body.sessionId);
      if (event.data?.type === 'peer-run-accepted') accepted.push(event.data.body);
    });
    closers.push(() => spy.close());

    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-durable-room-'));
    closers.push(() => fs.rm(directory, { recursive: true, force: true }));
    let configs = 0;
    // The RTC configuration is resolved for each attempt, as renewing relay credentials are.
    const room = { roomId, roomBusFactory, RTCPeerConnectionImpl: RTC, rtcConfig: async () => { configs++; return { iceServers: [] }; } };
    const open = () => openDurablePackJobs({ directory, room, models: [f.model], registry, onError: error => errors.push(`jobs: ${error.message}`) });
    await expect(openDurablePackJobs({ directory, room, bus: {}, models: [f.model], registry })).rejects.toThrow('exactly one');
    let durable = await open();
    const limits = { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 60000 };
    const submitted = await durable.jobs.submit('caller-1', { requestId: 'r1', request: { advert, model: f.model, input: f.input,
      options: f.options, limits, resources: operationResources, comparisonPolicy: f.policy, reference: f.output,
      consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] } } });
    await until(async () => (await durable.jobs.read('caller-1', { jobId: submitted.jobId })).progress?.status === 'partial', 'first update kept');
    const requesterId = durable.requesterId;
    durable.close();
    durable = await open();
    closers.push(() => durable.close());
    expect(durable.requesterId).toBe(requesterId);
    await until(() => requests.length === 2 && provider.getState().connections === 1, 'reconnected');
    // The first ticket, replayed after its connection ended, neither opens a connection nor ends the current one.
    await spy.postMessage(requests[0]);
    await until(() => errors.includes('provider: Operation room: connection ticket already used'), 'replay refused');
    expect(provider.getState().connections).toBe(1);
    release();
    await until(async () => (await durable.jobs.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion after restart');
    const read = await durable.jobs.read('caller-1', { jobId: submitted.jobId });
    expect(read.result.output).toEqual(f.output);
    expect(f.calls()).toBe(1);
    expect(configs).toBe(2);
    // The test's fixed capabilities say idle, so a periodic advert during the long-held job is refused; that is all else.
    expect(errors.filter(error => !error.includes('advertised load differs'))).toEqual(['provider: Operation room: connection ticket already used']);
    // Each connection signals under its own ticket, and each acceptance names the ticket it accepted.
    const tickets = requests.map(request => request.body.ticket.messageHash);
    expect([...sessions].sort()).toEqual(tickets.slice(0, 2).sort());
    expect(accepted.map(body => [body.ticketHash, body.session])).toEqual(tickets.slice(0, 2).map(hash => [hash, 'ticket']));
  }, 60000);

  it('withdraws an attempt after its host and its provider both restarted, through the provider\'s current advert', async () => {
    globalThis.RTCPeerConnection = STANDARD;
    const registry = createPackOperationRegistry();
    const f = await operationFixture('generate', registry);
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    f.alter(events => (async function* () { yield events[0]; await gate; yield* events.slice(1); })());
    const providerIdentity = await packPeerIdentity(), serverIdentity = await packPeerIdentity();
    const network = createInMemoryPeerRoomBusNetwork(), roomId = 'room-durable-2', rtcConfig = { iceServers: [] };
    const roomBusFactory = options => network.createBus(options);
    const journal = memoryJournal(), errors = [];
    const startProvider = async () => {
      const provider = createOperationRoomProvider({ roomId, roomBusFactory, identity: providerIdentity, models: [f.model], journal,
        observeCapabilities: () => operationCapabilities(f.model), authorize: () => true, executor: f.executor, rtcConfig,
        onError: error => errors.push(`provider: ${error.message}`) });
      await provider.start();
      closers.push(() => provider.close());
      return provider;
    };
    const first = await startProvider();
    const discovery = roomBusFactory({ roomId, role: 'requester' });
    let advert = null;
    discovery.addEventListener('message', event => { if (event.data?.type === 'provider-advert') advert = event.data.body.advert; });
    await discovery.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', body: {}, createdAt: new Date().toISOString() });
    await until(() => advert !== null, 'provider advert');
    discovery.close();

    const store = await openJobStore(':memory:');
    closers.push(() => store.close());
    const serverHost = () => {
      const connect = createProviderConnector({ identity: serverIdentity, roomId, roomBusFactory, rtcConfig, RTCPeerConnectionImpl: RTC });
      const executor = createPackJobExecutor({ identity: serverIdentity, connect, models: [f.model], registry,
        onError: error => errors.push(`requester: ${error.message}`) });
      const host = createDurableJobs({ store, executor, onError: error => errors.push(`host: ${error.message}`) });
      closers.push(() => host.close());
      return host;
    };
    const before = serverHost();
    const limits = { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 60000 };
    const submitted = await before.submit('caller-1', { requestId: 'r1', request: { advert, model: f.model, input: f.input,
      options: f.options, limits, resources: operationResources, comparisonPolicy: f.policy, reference: f.output,
      consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] } } });
    await until(async () => (await before.read('caller-1', { jobId: submitted.jobId })).updates >= 1
      || store.get(submitted.jobId)?.updates?.length >= 1, 'first update');
    before.close();
    release();
    await first.close();
    await startProvider();
    const after = serverHost();
    await after.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    await until(async () => (await after.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'cancelled ending');
    expect(store.get(submitted.jobId).updates).toHaveLength(2);
    expect(f.calls()).toBe(1);
  }, 60000);

  it('exits cleanly when a job is cancelled in the turn its native channel opens', () => {
    const fixture = fileURLToPath(new URL('../fixtures/durable-room-teardown.js', import.meta.url));
    for (let run = 0; run < 5; run++) {
      const child = spawnSync(process.execPath, [fixture], { encoding: 'utf8', timeout: 30000 });
      expect({ status: child.status, signal: child.signal, stderr: child.status === 0 ? '' : child.stderr.slice(-800) }).toEqual({ status: 0, signal: null, stderr: '' });
      expect(JSON.parse(child.stdout.trim().split('\n').at(-1))).toEqual({ state: 'cancelled', calls: 0, connections: 0 });
    }
  }, 180000);
});
