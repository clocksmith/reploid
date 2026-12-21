/**
 * Durable Pack jobs between two Node processes, on one machine or two, through replo.id's peer-room relay and native
 * WebRTC. The provider runs the synthetic Pack session (no model, no GPU); the host is openDurablePackJobs with a room.
 *
 *   node tests/fixtures/durable-room-relay.js provider ROOM_ID          prints {"provider":ID} and serves until killed
 *   node tests/fixtures/durable-room-relay.js host ROOM_ID PROVIDER_ID  runs the journeys below, prints one JSON line
 *
 * Journeys: (1) a job completes; (2) the host restarts after the first update and the job still completes, once;
 * (3) a job is cancelled after its first update and ends on the provider's signed cancellation. The provider holds
 * each job after its first update until 1.5 s have passed. Optional: REPLOID_RELAY_BASE_URL (default: the hosted API).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { createPoolSdk } from '../../shared/pool/sdk.js';
import { createPeerRoomBusFactory } from '../../shared/pool/peer-rendezvous.js';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';
import { openDurablePackJobs } from '../../server/jobs/compose.js';
import { DIRECT_RTC_CONFIG } from '../../server/native-rtc-auto.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createOperationRoomProvider } from '../../apps/poolday/pool/operation-room-network.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from './peer-pack-operation.js';

const [role, roomId, providerId] = process.argv.slice(2);
if (!['provider', 'host'].includes(role) || !roomId) throw new Error('usage: provider ROOM_ID | host ROOM_ID PROVIDER_ID');
const RTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
const sdk = createPoolSdk({ ...(process.env.REPLOID_RELAY_BASE_URL ? { baseUrl: process.env.REPLOID_RELAY_BASE_URL } : {}),
  authTokenProvider: async () => null });
const roomBusFactory = createPeerRoomBusFactory({ sdk, relay: 'server' });
const rtcConfig = structuredClone(DIRECT_RTC_CONFIG);
const registry = createPackOperationRegistry();
const f = await operationFixture('generate', registry);
const until = async (check, label, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`${label} did not settle`);
};

if (role === 'provider') {
  globalThis.RTCPeerConnection = createNativeRtcAdapter({ RTCPeerConnection: RTC }, { safeClose: true }).RTCPeerConnection;
  f.alter(events => (async function* () { yield events[0]; await new Promise(resolve => setTimeout(resolve, 1500)); yield* events.slice(1); })());
  const records = new Map();
  const key = value => JSON.stringify([value.requesterId, value.jobId, value.attemptId]);
  const journal = {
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
  const identity = await packPeerIdentity();
  const provider = createOperationRoomProvider({ roomId, roomBusFactory, identity, models: [f.model], journal, rtcConfig,
    // Adverts report the executor's real load.
    observeCapabilities: async () => { const capabilities = await operationCapabilities(f.model);
      capabilities.resources = { ...capabilities.resources, activeJobs: f.executor.getState().active ? 1 : 0 }; return capabilities; },
    authorize: () => true, executor: f.executor,
    onError: error => console.error(JSON.stringify({ providerError: error.message })) });
  await provider.start();
  console.log(JSON.stringify({ provider: identity.keyId }));
  setInterval(() => console.error(JSON.stringify({ calls: f.calls(), ...provider.getState(), execution: undefined })), 10000);
} else {
  if (!providerId) throw new Error('host needs PROVIDER_ID');
  const started = Date.now();
  // Each journey asks for an advert of its own: one lasts 30 s.
  const discover = async () => {
  const discovery = roomBusFactory({ roomId, localPeerId: 'durable-room-host-discovery', since: Date.now() - 30000 });
  let advert = null;
  discovery.addEventListener('message', event => {
    // The relay also delivers earlier room messages: only a current advert, with time left for a job, will do.
    const offered = event.data?.type === 'provider-advert' ? event.data.body?.advert : null;
    // and an idle one: a provider still finishing an earlier run's job advertises itself busy.
    if (offered?.fromPeerId === providerId && Date.parse(offered.expiresAt) > Date.now() + 10000
      && offered.body?.capabilities?.resources?.activeJobs === 0) advert = offered;
  });
  await discovery.postMessage({ peerRoomVersion: 'reploid_peer_room/v1', roomId, type: 'provider-advert-request', body: {}, createdAt: new Date().toISOString() });
  await until(() => advert !== null, 'provider advert');
  discovery.close();
  return advert;
  };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-durable-relay-'));
  const errors = [];
  const room = { roomId, sdk, rtcConfig, RTCPeerConnectionImpl: RTC };
  const open = () => openDurablePackJobs({ directory, room, models: [f.model], registry, onError: error => errors.push(error.message) });
  const request = async requestId => ({ requestId, request: { advert: await discover(), model: f.model, input: f.input, options: f.options,
    limits: { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 120000 }, resources: operationResources,
    comparisonPolicy: f.policy, reference: f.output,
    consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerId] } } });
  let durable = await open();
  const read = jobId => durable.jobs.read('caller-1', { jobId });
  const report = { roomId, providerId, journeys: {} };
  const timed = async (name, run) => { const t = Date.now(); const result = await run(); report.journeys[name] = { ...result, ms: Date.now() - t }; };
  try {
    await timed('complete', async () => {
      const job = await durable.jobs.submit('caller-1', await request('r1'));
      await until(async () => ['completed', 'failed', 'expired', 'cancelled'].includes((await read(job.jobId)).state), 'completion');
      const end = await read(job.jobId);
      return { state: end.state, outputMatches: JSON.stringify(end.result?.output) === JSON.stringify(f.output), unresolved: end.unresolved, reason: end.reason };
    });
    await timed('restart', async () => {
      const job = await durable.jobs.submit('caller-1', await request('r2'));
      await until(async () => (await read(job.jobId)).progress?.status === 'partial', 'first update');
      durable.close();
      durable = await open();
      await until(async () => ['completed', 'failed', 'expired', 'cancelled'].includes((await read(job.jobId)).state), 'completion after restart');
      const end = await read(job.jobId);
      return { state: end.state, outputMatches: JSON.stringify(end.result?.output) === JSON.stringify(f.output), unresolved: end.unresolved, reason: end.reason };
    });
    await timed('cancel', async () => {
      const job = await durable.jobs.submit('caller-1', await request('r3'));
      await until(async () => (await read(job.jobId)).progress?.status === 'partial', 'first update');
      await durable.jobs.cancel('caller-1', { jobId: job.jobId, attemptId: job.attemptId });
      await until(async () => ['completed', 'failed', 'expired', 'cancelled'].includes((await read(job.jobId)).state), 'cancellation');
      const end = await read(job.jobId);
      return { state: end.state, unresolved: end.unresolved, signedReceipt: !!end.receipt, reason: end.reason };
    });
  } finally {
    durable.close();
    await fs.rm(directory, { recursive: true, force: true });
    report.errors = errors; report.totalMs = Date.now() - started;
    console.log(JSON.stringify(report));
  }
  process.exit(0);
}
