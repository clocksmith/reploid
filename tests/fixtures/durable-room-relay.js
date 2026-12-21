/**
 * Durable Pack jobs between two Node processes, on one machine or two, through replo.id's peer-room relay and native
 * WebRTC. The provider runs the synthetic Pack session (no model, no GPU); the host is openDurablePackJobs with a room.
 *
 *   node tests/fixtures/durable-room-relay.js provider ROOM_ID          prints {"provider":ID} and serves until killed
 *   node tests/fixtures/durable-room-relay.js host ROOM_ID PROVIDER_ID  runs the journeys below, prints one JSON line
 *   node tests/fixtures/durable-room-relay.js pair ROOM_ID PROVIDER_ID           with REPLOID_HOST_STATE and REPLOID_DIRECT:
 *                                                                                saves the provider's contact and exits
 *   node tests/fixtures/durable-room-relay.js submit ROOM_ID PROVIDER_ID         with REPLOID_HOST_STATE: submits one job,
 *                                                                                prints {"jobId","attemptId"} after its
 *                                                                                first update and waits to be killed
 *   node tests/fixtures/durable-room-relay.js resume ROOM_ID PROVIDER_ID JOB_ID [ATTEMPT_ID]
 *                                    with REPLOID_HOST_STATE: reopens the jobs and prints the job's ending; given the
 *                                    attempt id, it first cancels that attempt
 *
 * submit and resume let a caller kill either side mid-job (SIGKILL) and restart it, in either order, for the
 * restart gate in docs/deco-only-cutover.md.
 *
 * Journeys: (1) a job completes; (2) the host restarts after the first update and the job still completes, once;
 * (3) a job is cancelled after its first update and ends on the provider's signed cancellation. The provider holds
 * each job after its first update until 1.5 s have passed. It logs to stderr each attempt it marks running (with its
 * job and attempt ids), each execution the executor starts and how that execution ended (completed, or stopped
 * early), and each process reports the ICE candidate types it gathered.
 *
 * Optional environment, for runs with no hosted service:
 *   REPLOID_RELAY_BASE_URL   the relay's /pool base (default: the hosted API), such as a Node server's
 *   REPLOID_ICE_SERVERS=none no STUN or TURN servers: peers connect on their own interface addresses
 *   REPLOID_PROVIDER_STATE   provider only: an absolute folder for its identity and job journal
 *                            (server/jobs/provider-state.js), so a restarted provider is the same peer with its
 *                            attempts; without it the provider is new each start and keeps attempts in memory
 *   REPLOID_PROVIDER_HOLD_MS provider only: how long each job is held after its first update (default 1500)
 *   REPLOID_HOST_STATE       submit and resume: an absolute folder for the host's job store, kept between processes
 *   REPLOID_DIRECT=1         no coordinator. The provider serves its own peer-room relay (server/pool/direct-room.js)
 *                            at REPLOID_RELAY_BASE_URL's host and port and signals there; pair saves the provider's
 *                            contact (that relay and the room) in the host's state, and submit and resume then
 *                            reach the provider, its advert included, only through saved contacts, with no room
 *   REPLOID_EGRESS_ONLY=1    refuse every fetch outside the relay base's origin, and every redirect; the report lists
 *                            refused requests. This guards fetch only, not other sockets: a run that claims no
 *                            public traffic also needs its sockets observed or blocked outside the process.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import wrtc from '@roamhq/wrtc';
import config from '../../shared/pool/pool-config.json' with { type: 'json' };
import { createPoolSdk } from '../../shared/pool/sdk.js';
import { createPeerRoomBusFactory } from '../../shared/pool/peer-rendezvous.js';
import { createNativeRtcAdapter } from '../../server/native-rtc-adapter.js';
import { openPackProviderState } from '../../server/jobs/provider-state.js';
import { openDurablePackJobs } from '../../server/jobs/compose.js';
import { openDirectRoom } from '../../server/pool/direct-room.js';
import { DIRECT_RTC_CONFIG } from '../../server/native-rtc-auto.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { createOperationRoomProvider } from '../../apps/poolday/pool/operation-room-network.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from './peer-pack-operation.js';

const [role, roomId, providerId, resumedJobId, cancelledAttemptId] = process.argv.slice(2);
if (!['provider', 'host', 'pair', 'submit', 'resume'].includes(role) || !roomId) {
  throw new Error('usage: provider ROOM_ID | host ROOM_ID PROVIDER_ID | pair|submit ROOM_ID PROVIDER_ID | resume ROOM_ID PROVIDER_ID JOB_ID');
}
if (['pair', 'submit', 'resume'].includes(role) && !process.env.REPLOID_HOST_STATE) throw new Error(`${role} needs REPLOID_HOST_STATE`);
if (role === 'resume' && !resumedJobId) throw new Error('resume needs JOB_ID');
const NativeRTC = wrtc.RTCPeerConnection ?? wrtc.default?.RTCPeerConnection;
// Counts the ICE candidate types this process gathers: with no ICE servers only host candidates can appear.
const candidates = {};
const RTC = class extends NativeRTC {
  constructor(...args) {
    super(...args);
    this.addEventListener('icecandidate', event => {
      const type = / typ (\w+)/.exec(event.candidate?.candidate || '')?.[1];
      if (type) candidates[type] = (candidates[type] || 0) + 1;
    });
  }
};
const refused = [];
if (process.env.REPLOID_EGRESS_ONLY === '1') {
  const allowed = new URL(process.env.REPLOID_RELAY_BASE_URL).origin;
  const fetchAllowed = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === allowed) return fetchAllowed(input, { ...init, redirect: 'error' });
    refused.push(url.origin);
    console.error(JSON.stringify({ refusedRequest: url.origin }));
    return Promise.reject(new Error(`egress refused: ${url.origin}`));
  };
}
const direct = process.env.REPLOID_DIRECT === '1';
if (direct && role === 'provider') {
  const relay = new URL(process.env.REPLOID_RELAY_BASE_URL);
  const served = await openDirectRoom({ host: relay.hostname.replace(/^\[|\]$/g, ''), port: Number(relay.port) });
  console.error(JSON.stringify({ directRoom: served.baseUrl === relay.href.replace(/\/$/, '') ? 'serving' : served.baseUrl }));
}
const sdk = createPoolSdk({ ...(process.env.REPLOID_RELAY_BASE_URL ? { baseUrl: process.env.REPLOID_RELAY_BASE_URL } : {}),
  authTokenProvider: async () => null });
const roomBusFactory = createPeerRoomBusFactory({ sdk, relay: 'server' });
const rtcConfig = structuredClone(DIRECT_RTC_CONFIG);
if (process.env.REPLOID_ICE_SERVERS === 'none') rtcConfig.iceServers = [];
const registry = createPackOperationRegistry();
const f = await operationFixture('generate', registry);
const until = async (check, label, ms = 60000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`${label} did not settle`);
};

if (role === 'provider') {
  const HOLD_MS = Number(process.env.REPLOID_PROVIDER_HOLD_MS) || 1500;
  globalThis.RTCPeerConnection = createNativeRtcAdapter({ RTCPeerConnection: RTC }, { safeClose: true }).RTCPeerConnection;
  let executions = 0;
  const log = entry => console.error(JSON.stringify({ ...entry, at: new Date().toISOString() }));
  f.alter(events => (async function* () {
    const execution = ++executions;
    let ended = 'stopped';
    log({ execution, event: 'started' });
    try {
      yield events[0]; await new Promise(resolve => setTimeout(resolve, HOLD_MS)); yield* events.slice(1);
      ended = 'completed';
    } finally { log({ execution, event: ended }); }
  })());
  const records = new Map();
  const key = value => JSON.stringify([value.requesterId, value.jobId, value.attemptId]);
  const state = process.env.REPLOID_PROVIDER_STATE ? await openPackProviderState({ directory: process.env.REPLOID_PROVIDER_STATE }) : null;
  const memoryJournal = {
    async claim(value, owner) {
      const prior = records.get(key(value));
      const record = prior || { ...value, owner, status: 'accepted', updates: [] };
      records.set(key(value), record);
      return { created: !prior, record: structuredClone(record) };
    },
    async markRunning(value) { records.get(key(value)).status = 'running'; log({ event: 'running', jobId: value.jobId, attemptId: value.attemptId }); },
    async append(value, owner, message) { const record = records.get(key(value)); record.updates.push(structuredClone(message)); record.status = message.body.status; },
    async cancel(value, owner) { const record = { ...value, owner, ...records.get(key(value)), status: 'cancelled' }; record.updates ??= []; records.set(key(value), record); return structuredClone(record); },
    close() {}
  };
  const journal = state ? Object.assign(Object.create(state.journal), {
    markRunning: async (value, owner) => { const record = await state.journal.markRunning(value, owner); log({ event: 'running', jobId: value.jobId, attemptId: value.attemptId }); return record; }
  }) : memoryJournal;
  const identity = state ? state.identity : await packPeerIdentity();
  const provider = createOperationRoomProvider({ roomId, roomBusFactory, identity, models: [f.model], journal, rtcConfig,
    // Adverts report the executor's real load.
    observeCapabilities: async () => { const capabilities = await operationCapabilities(f.model);
      capabilities.resources = { ...capabilities.resources, activeJobs: f.executor.getState().active ? 1 : 0 }; return capabilities; },
    authorize: () => true, executor: f.executor,
    onError: error => console.error(JSON.stringify({ providerError: error.message })) });
  await provider.start();
  console.log(JSON.stringify({ provider: identity.keyId }));
  setInterval(() => console.error(JSON.stringify({ calls: f.calls(), ...provider.getState(), execution: undefined, candidates })), 10000);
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
  const kept = role !== 'host';
  const directory = kept ? process.env.REPLOID_HOST_STATE : await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-durable-relay-'));
  if (kept) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const errors = [];
  // With REPLOID_DIRECT the jobs service has no room: only the contact saved below reaches the provider.
  const room = direct && role !== 'host' ? { rtcConfig, RTCPeerConnectionImpl: RTC } : { roomId, sdk, rtcConfig, RTCPeerConnectionImpl: RTC };
  const open = () => openDurablePackJobs({ directory, room, models: [f.model], registry, onError: error => errors.push(error.message) });
  const request = async (requestId, advert = null) => ({ requestId, request: { advert: advert ?? await discover(), model: f.model, input: f.input, options: f.options,
    limits: { ...config.operationNetwork.requestLimits, deadlineAt: Date.now() + 120000 }, resources: operationResources,
    comparisonPolicy: f.policy, reference: f.output,
    consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerId] } } });
  let durable = await open();
  const read = jobId => durable.jobs.read('caller-1', { jobId });
  const report = { roomId, providerId, journeys: {} };
  const ending = async jobId => {
    const end = await read(jobId);
    return { state: end.state, reason: end.reason, unresolved: end.unresolved, outputMatches: JSON.stringify(end.result?.output) === JSON.stringify(f.output),
      receiptStatuses: (end.receipt?.updates || []).map(update => update.body?.status), endingStatus: end.receipt?.update?.body?.status ?? null };
  };
  const terminal = ['completed', 'failed', 'expired', 'cancelled'];
  if (role === 'pair') {
    if (!direct) throw new Error('pair needs REPLOID_DIRECT=1');
    await durable.contacts.save({ providerId, relayBaseUrl: process.env.REPLOID_RELAY_BASE_URL, roomId });
    durable.close();
    console.log(JSON.stringify({ paired: providerId }));
    process.exit(0);
  }
  if (role === 'submit') {
    // With saved contacts the job names the advert read through them alone.
    const advert = direct ? await durable.currentAdvert({ providerId }) : null;
    const job = await durable.jobs.submit('caller-1', await request('gate3-' + Date.now(), advert));
    await until(async () => (await read(job.jobId)).progress?.status === 'partial', 'first update');
    console.log(JSON.stringify({ jobId: job.jobId, attemptId: job.attemptId, at: new Date().toISOString() }));
    await new Promise(() => {}); // held until killed
  }
  if (role === 'resume') {
    report.journeys.resume = null;
    try {
      if (cancelledAttemptId) await durable.jobs.cancel('caller-1', { jobId: resumedJobId, attemptId: cancelledAttemptId });
      await until(async () => terminal.includes((await read(resumedJobId)).state), 'ending after restart', 110000);
      report.journeys.resume = { jobId: resumedJobId, ...(await ending(resumedJobId)), ms: Date.now() - started };
    } catch (error) {
      report.journeys.resume = { jobId: resumedJobId, error: error.message, ...(await ending(resumedJobId)) };
    }
    durable.close();
    report.errors = errors; report.refusedRequests = refused; report.iceServers = rtcConfig.iceServers.length; report.candidates = candidates;
    console.log(JSON.stringify(report));
    process.exit(0);
  }
  const ids = {};
  const timed = async (name, run) => { const t = Date.now(); const result = await run(); report.journeys[name] = { ...ids[name], ...result, ms: Date.now() - t }; };
  try {
    await timed('complete', async () => {
      const job = await durable.jobs.submit('caller-1', await request('r1'));
      ids.complete = { jobId: job.jobId, attemptId: job.attemptId };
      await until(async () => ['completed', 'failed', 'expired', 'cancelled'].includes((await read(job.jobId)).state), 'completion');
      const end = await read(job.jobId);
      return { state: end.state, outputMatches: JSON.stringify(end.result?.output) === JSON.stringify(f.output), unresolved: end.unresolved, reason: end.reason };
    });
    await timed('restart', async () => {
      const job = await durable.jobs.submit('caller-1', await request('r2'));
      ids.restart = { jobId: job.jobId, attemptId: job.attemptId };
      await until(async () => (await read(job.jobId)).progress?.status === 'partial', 'first update');
      durable.close();
      durable = await open();
      await until(async () => ['completed', 'failed', 'expired', 'cancelled'].includes((await read(job.jobId)).state), 'completion after restart');
      const end = await read(job.jobId);
      return { state: end.state, outputMatches: JSON.stringify(end.result?.output) === JSON.stringify(f.output), unresolved: end.unresolved, reason: end.reason };
    });
    await timed('cancel', async () => {
      const job = await durable.jobs.submit('caller-1', await request('r3'));
      ids.cancel = { jobId: job.jobId, attemptId: job.attemptId };
      await until(async () => (await read(job.jobId)).progress?.status === 'partial', 'first update');
      await durable.jobs.cancel('caller-1', { jobId: job.jobId, attemptId: job.attemptId });
      await until(async () => ['completed', 'failed', 'expired', 'cancelled'].includes((await read(job.jobId)).state), 'cancellation');
      const end = await read(job.jobId);
      return { state: end.state, unresolved: end.unresolved, signedReceipt: !!end.receipt, reason: end.reason };
    });
  } finally {
    durable.close();
    await fs.rm(directory, { recursive: true, force: true });
    report.errors = errors; report.refusedRequests = refused; report.iceServers = rtcConfig.iceServers.length; report.candidates = candidates; report.totalMs = Date.now() - started;
    console.log(JSON.stringify(report));
  }
  process.exit(0);
}
