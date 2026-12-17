// @vitest-environment node
// The page's serving code opens a second, credited connection for the model it already serves. The account service
// and its SQLite ledger are real and reached over HTTP; the two WebRTC transports are fakes that record what the
// page built and sent. This shows which room the credited connection joins, that the ledger decides its admissions,
// and that it stops with the model. It does not show a browser tab, WebRTC or model inference.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { createSigningIdentity, importSigningKey, encodeBytes, getIdentitySignAlgorithm, toBase64Url } from '../../packages/reploid/src/artifacts/identity.js';
import { resolveConfig } from '../../shared/vendor/reploid/config/index.js';
import { SELF_SERVE_MODEL, browserAccountCaller, createTestRootIdentity, startSelfServeServer } from '../helpers/self-serve-fleet.js';

const ports = vi.hoisted(() => ({ transports: [], contributor: null }));
vi.mock('../../apps/poolday/host/contributor-identity.js', () => ({ createContributorIdentity: () => ({
  ensure: async () => structuredClone(ports.contributor), save() {}, close: async () => {}
}) }));
vi.mock('../../shared/vendor/reploid/transport/index.js', async importOriginal => ({
  ...await importOriginal(),
  createSwarmTransport: options => {
    const handlers = new Map(), transport = { options, handlers, ads: [], sent: [], disconnected: false,
      init: async () => true, disconnect() { transport.disconnected = true; }, getConnectedPeers: () => [],
      getPeerId: () => `transport-${ports.transports.indexOf(transport)}`,
      getPeerBinding: () => ({ local: 'local-certificate', remote: 'remote-certificate' }),
      onMessage: (name, fn) => handlers.set(name, fn), broadcast: (_, ad) => transport.ads.push(ad),
      sendToPeer(peer, name, payload) { transport.sent.push({ peer, name, payload }); transport.onSend?.(peer, name, payload); return true; } };
    ports.transports.push(transport);
    return transport;
  },
  createToolOfferChannel: vi.fn()
}));
import { createWorkSwarm } from '../../apps/poolday/host/work-swarm.js';
import { WEB_SETTINGS } from '../../apps/poolday/config/web-settings.js';
import { FLEET_BROWSER_ENROLLMENT_KEY, enrollBrowserComputer, ensureBrowserComputerIdentity } from '../../apps/poolday/host/fleet-browser-computer.js';

const ROOM = 'reploid-swarm-fleet-test', COMPUTER_LOCK = 'reploid:fleet-browser-computer:v1';
let root, hosted, values, storage, locks, swarms;

/** Web Locks for one profile: a held name is refused to a second `ifAvailable` request. */
function profileLocks() {
  const held = new Set();
  return { held, async request(name, _options, run) {
    if (held.has(name)) return run(null);
    held.add(name);
    try { return await run({ name }); } finally { held.delete(name); }
  } };
}

beforeEach(async () => {
  ports.transports.length = 0; swarms = [];
  ports.contributor = await createSigningIdentity({ algorithm: 'Ed25519' });
  values = new Map();
  storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key) };
  locks = profileLocks();
  vi.stubGlobal('navigator', { gpu: {}, locks });
  root = await mkdtemp(path.join(os.tmpdir(), 'work-swarm-earning-'));
  hosted = await startSelfServeServer(root, { authMode: 'root-key', unverified: 40 });
});
afterEach(async () => {
  for (const swarm of swarms) await swarm.close();
  vi.unstubAllGlobals(); vi.restoreAllMocks();
  await hosted?.close();
  await rm(root, { recursive: true, force: true });
});

/** This browser profile gets an account and enrolls its own computer key on it. */
async function enrollThisBrowser() {
  const accountIdentity = await createTestRootIdentity(), call = browserAccountCaller(hosted.origin, accountIdentity);
  await call('POST', '/v1/fleet/account', {});
  const computerIdentity = await ensureBrowserComputerIdentity({ storage });
  const enrollment = await enrollBrowserComputer({ call, accountIdentity, computerIdentity, storage });
  // The test service publishes a placeholder address; the page would be given the real one.
  storage.setItem(FLEET_BROWSER_ENROLLMENT_KEY, JSON.stringify({ ...enrollment, network: { ...enrollment.network, serviceUrl: hosted.fleetUrl } }));
  return { computerIdentity, enrollment, call };
}

/** The page serving `modelId` from a loaded fixture session, with the model ready. */
async function servingPage(modelId = SELF_SERVE_MODEL.id, eventTarget = undefined) {
  const session = { loaded: true, modelId, manifestHash: SELF_SERVE_MODEL.identity.slice(7), resetGenerationState: vi.fn(),
    stream: vi.fn(async function* stream(messages) {
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: messages.at(-1).content };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: messages.at(-1).content };
    }) };
  const service = { open: vi.fn(async () => session), close: vi.fn() };
  const swarm = createWorkSwarm({ service, storage, eventTarget,
    createPartitions: () => ({ getModels: () => [], stop: async () => {}, close: async () => {} }),
    createModelFiles: () => ({ attach: async () => {}, close: async () => {}, announce() {}, getState: () => ({}), prepareSource: async model => model.id }),
    networkOptions: () => ({ autoConnect: true, discoveryScope: 'public', getInviteUrl: () => 'https://replo.id/?swarm=public',
      config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'reploid-swarm-public' } } }) }) });
  swarms.push(swarm);
  await swarm.share(modelId, true);
  return { swarm, service, session };
}

/** Every signed request this page sends to the ledger, with the status the ledger answered. */
function recordLedgerCalls() {
  const send = globalThis.fetch, calls = [];
  vi.stubGlobal('fetch', async (url, init) => {
    const response = await send(url, init);
    if (url === hosted.fleetUrl) calls.push({ ...JSON.parse(init.body), status: response.status });
    return response;
  });
  return calls;
}
const creditTransports = () => ports.transports.filter(transport => transport.options.config.value.mesh.roomId === ROOM);
const earningPhase = swarm => swarm.getState().earning.phase;

it('stays off until the person turns earning on, even in an enrolled browser', async () => {
  await enrollThisBrowser();
  const { swarm } = await servingPage();
  expect(swarm.getState().earning).toEqual({ enabled: false, phase: 'off', error: '' });
  expect(creditTransports()).toEqual([]);
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);
});

it('opens the credited connection in the account service room with the enrolled key, reports presence, and stops with the model', async () => {
  const { computerIdentity, enrollment } = await enrollThisBrowser();
  storage.setItem(WEB_SETTINGS.earnServiceCredits.storageKey, 'true');
  const ledger = recordLedgerCalls();
  const { swarm } = await servingPage();
  await vi.waitFor(() => expect(swarm.getState().earning).toMatchObject({ phase: 'earning', error: '' }));

  const [credited] = creditTransports();
  expect(creditTransports()).toHaveLength(1);
  const address = new URL(credited.options.config.value.webrtc.signalingUrl);
  expect(address.origin + address.pathname).toBe('wss://signal.example/ws');
  expect(Object.fromEntries(address.searchParams)).toEqual({ scope: 'private', roomId: ROOM });
  expect(credited.options.getRoomCredentials()).toEqual({ roomId: ROOM, token: enrollment.network.roomToken });
  // The room sees the enrolled computer key, not the public contributor's.
  expect(credited.options.introductions.getIdentity().peerId).toBe(computerIdentity.peerId);
  expect(credited.ads.at(-1)).toMatchObject({ readiness: 'ready', availableSlots: 1, modelIdentity: SELF_SERVE_MODEL.identity });
  // The ledger accepted a presence report signed by that key.
  expect(ledger.filter(call => call.operation === 'present').map(call => [call.participantId, call.status])).toEqual([[computerIdentity.peerId, 200]]);

  // Turning earning off closes only the credited connection; the public contribution keeps its model.
  await swarm.allowEarning(false);
  expect(credited.disconnected).toBe(true);
  expect(swarm.getState()).toMatchObject({ sharing: true, earning: { enabled: false, phase: 'off' } });
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);
  // Back on, it reconnects without loading the model again; stopping the contribution closes it with the model.
  await swarm.allowEarning(true);
  expect(earningPhase(swarm)).toBe('earning');
  expect(creditTransports()).toHaveLength(2);
  await swarm.stop();
  expect(creditTransports()[1].disconnected).toBe(true);
  expect(swarm.getState().earning.phase).toBe('off');
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);
});

it('leaves the credited connection closed when another tab serves as this computer, or the browser is not enrolled', async () => {
  storage.setItem(WEB_SETTINGS.earnServiceCredits.storageKey, 'true');
  const unenrolled = await servingPage();
  expect(earningPhase(unenrolled.swarm)).toBe('off');
  await unenrolled.swarm.stop();

  await enrollThisBrowser();
  const release = await new Promise(resolve => void locks.request(COMPUTER_LOCK, {}, () => new Promise(done => resolve(done))));
  const second = await servingPage();
  await vi.waitFor(() => expect(earningPhase(second.swarm)).toBe('other-tab'));
  expect(creditTransports()).toEqual([]);
  expect(second.swarm.getState().sharing).toBe(true);
  release();
});

/** The window of one tab: another tab's storage write arrives here as a storage event. */
function tabWindow() {
  const listeners = new Set();
  return { addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener),
    changedElsewhere(key, value) { storage.setItem(key, value); for (const listener of listeners) listener({ key, storageArea: storage }); } };
}

it('follows the earning switch when another tab of this profile changes it', async () => {
  await enrollThisBrowser();
  storage.setItem(WEB_SETTINGS.earnServiceCredits.storageKey, 'true');
  const tab = tabWindow();
  const { swarm } = await servingPage(SELF_SERVE_MODEL.id, tab);
  await vi.waitFor(() => expect(earningPhase(swarm)).toBe('earning'));

  tab.changedElsewhere(WEB_SETTINGS.earnServiceCredits.storageKey, 'false');
  await vi.waitFor(() => expect(creditTransports()[0].disconnected).toBe(true));
  expect(swarm.getState()).toMatchObject({ sharing: true, earning: { enabled: false, phase: 'off' } });
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);

  tab.changedElsewhere(WEB_SETTINGS.earnServiceCredits.storageKey, 'true');
  await vi.waitFor(() => expect(swarm.getState().earning).toMatchObject({ enabled: true, phase: 'earning' }));
  expect(creditTransports()).toHaveLength(2);
});

it('stops and says why when the ledger refuses this computer, at the start or while earning', async () => {
  const { computerIdentity, call } = await enrollThisBrowser();
  storage.setItem(WEB_SETTINGS.earnServiceCredits.storageKey, 'true');
  const { swarm } = await servingPage();
  await vi.waitFor(() => expect(earningPhase(swarm)).toBe('earning'));

  // The account removes this browser from another device; the next presence report is refused.
  await call('POST', '/v1/fleet/computers/revoke', { participantId: computerIdentity.peerId });
  await vi.waitFor(() => expect(swarm.getState().earning).toMatchObject({ phase: 'failed', error: expect.stringMatching(/removed/) }),
    { timeout: 8000, interval: 100 });
  expect(creditTransports()[0].disconnected).toBe(true);
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);
  expect(swarm.getState().sharing).toBe(true);

  // Turning it on again is refused at the first report, and leaves no connection or lock behind.
  const ledger = recordLedgerCalls();
  await swarm.allowEarning(true);
  expect(swarm.getState().earning).toMatchObject({ phase: 'failed', error: expect.stringMatching(/removed/) });
  expect(creditTransports().every(transport => transport.disconnected)).toBe(true);
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);
  // Refused once, not on a timer.
  await new Promise(resolve => setTimeout(resolve, 1500));
  expect(ledger.filter(row => row.operation === 'present')).toHaveLength(1);
}, 20000);

it('stays off when earning is turned off while the first presence report is in flight', async () => {
  await enrollThisBrowser();
  const send = globalThis.fetch;
  let releasePresence = null;
  const presenceHeld = new Promise(resolve => {
    vi.stubGlobal('fetch', async (url, init) => {
      if (url === hosted.fleetUrl && JSON.parse(init.body).operation === 'present') {
        await new Promise(release => { releasePresence = release; resolve(); });
      }
      return send(url, init);
    });
  });
  const { swarm } = await servingPage();
  const opening = swarm.allowEarning(true);
  await presenceHeld;
  await Promise.all([swarm.allowEarning(false), opening, releasePresence()]);
  expect(swarm.getState().earning).toEqual({ enabled: false, phase: 'off', error: '' });
  expect(creditTransports().every(transport => transport.disconnected)).toBe(true);
  expect(locks.held.has(COMPUTER_LOCK)).toBe(false);
});

it('answers on the credited connection only what the ledger holds a reservation for', async () => {
  const { computerIdentity } = await enrollThisBrowser();
  storage.setItem(WEB_SETTINGS.earnServiceCredits.storageKey, 'true');
  const { swarm, session } = await servingPage();
  await vi.waitFor(() => expect(swarm.getState().earning).toMatchObject({ phase: 'earning', error: '' }));
  const [credited] = creditTransports();
  const consumer = await createSigningIdentity({ algorithm: 'Ed25519' }), consumerKey = await importSigningKey(consumer);
  // The requester proves its key when the provider challenges the connection.
  credited.onSend = (peer, name, payload) => {
    if (name !== 'reploid:identity-challenge') return;
    queueMicrotask(async () => {
      const data = encodeBytes(JSON.stringify(['reploid.mesh-recipient/v1', payload.roomId, payload.nonce, payload.requester,
        payload.provider, payload.local, payload.remote, consumer.peerId]));
      const signature = await crypto.subtle.sign(getIdentitySignAlgorithm(consumer.publicJwk), consumerKey, data);
      credited.handlers.get('reploid:identity-proof')(peer, { nonce: payload.nonce, participantId: consumer.peerId,
        publicJwk: consumer.publicJwk, signature: toBase64Url(signature) });
    });
  };
  const ad = credited.ads.at(-1), offer = ad.executionOffers[0], model = { id: SELF_SERVE_MODEL.id, identity: SELF_SERVE_MODEL.identity };
  const messages = [{ role: 'user', content: 'Unpaid question' }];
  const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [computerIdentity.peerId] } });
  const privacyBinding = await bindExecutionRoute({ model, privacy }, plaintextExecutionRoute({ model }, { recipients: [computerIdentity.peerId],
    route: { schema: 'reploid.mesh-route/v1', providerId: computerIdentity.peerId, offerId: offer.id, backend: offer.backend } }));
  const detail = { requestId: 'unreserved', model: model.id, modelIdentity: model.identity, modelContract: ad.modelContract, adapterIdentities: [],
    consumer: consumer.peerId, provider: credited.getPeerId(), offerId: offer.id, admissionProtocol: 2, privacy, privacyBinding };
  const salt = 'a'.repeat(64);
  const promptCommitment = await hashJson({ schema: 'reploid.prompt-commitment/v1', salt, messages, settings: null });
  const ledger = recordLedgerCalls();

  await credited.handlers.get('reploid:generation-admit')('requester', { ...detail, promptCommitment });
  await credited.handlers.get('reploid:generation-request')('requester', { ...detail, messages, admission: { salt } });

  // The ledger was asked about this requester's proven key and held no reservation, so nothing ran.
  const asked = ledger.filter(call => ['preadmit', 'admit'].includes(call.operation));
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every(call => call.status !== 200 && JSON.stringify(call.payload).includes(consumer.peerId))).toBe(true);
  expect(credited.sent.some(row => row.name === 'reploid:generation-admitted')).toBe(false);
  expect(credited.sent.some(row => row.name === 'reploid:generation-result')).toBe(false);
  expect(credited.sent.filter(row => row.name === 'reploid:generation-error').map(row => row.payload.requestId)).toContain('unreserved');
  expect(session.stream).not.toHaveBeenCalled();
});
