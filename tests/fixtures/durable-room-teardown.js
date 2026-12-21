// A job cancelled in the very turn its native WebRTC channel opens: the process must exit 0. wrtc 0.10 ended it with
// exit 139 when the connection was torn down in that turn (tests/unit/durable-pack-room.test.js runs this in a child).
// Run from tests/unit: node ../fixtures/durable-room-teardown.js
import assert from 'node:assert/strict';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { openJobStore } from '../../server/jobs/job-store.js';
import { createDurableJobs } from '../../server/jobs/durable-jobs.js';
import { createPackJobExecutor } from '../../server/jobs/pack-executor.js';
import { createProviderConnector } from '../../server/jobs/operation-connect.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createInMemoryPeerRoomBusNetwork } from '../../shared/pool/peer-rendezvous.js';
import { createOperationRoomProvider } from '../../apps/poolday/pool/operation-room-network.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from './peer-pack-operation.js';

const RTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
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
try {
    globalThis.RTCPeerConnection = (await import('../../server/native-rtc-adapter.js')).createNativeRtcAdapter({ RTCPeerConnection: RTC }, { safeClose: true }).RTCPeerConnection; // the provider side uses the platform's WebRTC, as in a tab
    const registry = createPackOperationRegistry();
    const f = await operationFixture('generate', registry);
    const providerIdentity = await packPeerIdentity(), serverIdentity = await packPeerIdentity();
    const network = createInMemoryPeerRoomBusNetwork(), roomId = 'room-durable-1', rtcConfig = { iceServers: [] };
    const roomBusFactory = options => network.createBus(options);
    const errors = [];
    const journal=memoryJournal();const gate=Promise.withResolvers();f.alter(events=>(async function*(){yield events[0]; await gate.promise;yield* events.slice(1)})());closers.push(()=>gate.resolve());const factory=()=>createOperationRoomProvider({ roomId, roomBusFactory, identity: providerIdentity, models: [f.model], journal,
      observeCapabilities: () => operationCapabilities(f.model), authorize: () => true, executor: f.executor, rtcConfig,
      onError: error => errors.push(`provider: ${error.message}`) });
    let provider=factory();await provider.start();
    closers.push(() => provider.close());

    // Discovery: ask the room, as a requester does, and take the provider's signed advert.
    const discovery = roomBusFactory({ roomId, role: 'requester' });
    let advert = null;
    discovery.addEventListener('message', event => { if (event.data?.type === 'provider-advert') advert = event.data.body.advert; });
    await discovery.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', body: {}, createdAt: new Date().toISOString() });
    await until(() => advert !== null, 'provider advert');
    discovery.close();

    const startGate=Promise.withResolvers();const ready=Promise.withResolvers();const realConnect = createProviderConnector({ identity: serverIdentity, roomId, roomBusFactory, rtcConfig, RTCPeerConnectionImpl: RTC });
    const connect=async opts=>{ready.resolve();await startGate.promise;const conn=await realConnect(opts);const {bus}=conn;return {bus:{...bus,subscribe(handler){const off=bus.subscribe(handler);queueMicrotask(()=>{host.cancel('caller-1',{jobId:submitted.jobId,attemptId:submitted.attemptId})});return off},send:msg=>bus.send(msg)},close:()=>conn.close()}};const executor = createPackJobExecutor({ identity: serverIdentity, connect, models: [f.model], registry,
      onError: error => errors.push(`requester: ${error.message}`) });
    const store = await openJobStore(':memory:');
    const host = createDurableJobs({ store, executor, onError: error => errors.push(`host: ${error.message}`) });
    closers.push(() => { host.close(); store.close(); });

    const limits = { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 3800 };
    const submitted = await host.submit('caller-1', { requestId: 'r1', request: { advert, model: f.model, input: f.input,
      options: f.options, limits, resources: operationResources, comparisonPolicy: f.policy, reference: f.output,
      consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] } } });


await ready.promise;startGate.resolve();gate.resolve();
await until(()=>['completed','failed','cancelled','expired'].includes(store.get(submitted.jobId).state),'cancellation',8900);
const done=store.get(submitted.jobId);assert.equal(done.state,'cancelled');assert.equal(f.calls(),0);
await until(()=>provider.getState().connections===0,'provider closed',1400);await new Promise(r=>setTimeout(r,100));console.log(JSON.stringify({ state: done.state, calls: f.calls(), connections: provider.getState().connections }));
}finally{for (const close of closers.splice(0).reverse()) await close();globalThis.RTCPeerConnection=previous}

await new Promise(r=>setTimeout(r,80));
