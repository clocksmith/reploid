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
    let advert = null;
    discovery.addEventListener('message', event => { if (event.data?.type === 'provider-advert') advert = event.data.body.advert; });
    await discovery.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', body: {}, createdAt: new Date().toISOString() });
    await until(() => advert !== null, 'provider advert');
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
