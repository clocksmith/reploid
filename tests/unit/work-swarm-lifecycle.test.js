import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { projectComputers } from '../../apps/poolday/host/decisions/computers.js';
import { parseOffer } from '../../packages/reploid/src/contracts/computer-records.js';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';

const ports = vi.hoisted(() => ({ ensure: vi.fn(), createTransport: vi.fn() }));
vi.mock('../../shared/host/contributor-identity.js', () => ({ createContributorIdentity: () => ({
  ensure: (...args) => ports.ensure(...args), save: vi.fn(), close: vi.fn(async () => {})
}) }));
vi.mock('../../shared/identity.js', () => ({ ensureIdentityBundle: ports.ensure,
  saveIdentityBundle: vi.fn(), rotateIdentityBundle: vi.fn() }));
vi.mock('../../packages/reploid/src/transport/index.js', () => ({
  createSwarmTransport: (...args) => Object.assign({ getConnectedPeers: () => [] }, ports.createTransport(...args)), createToolOfferChannel: vi.fn(),
  TOOL_OFFER_MESSAGE: 'offer', TOOL_OFFER_ACK: 'ack'
}));
vi.mock('../../shared/config/doppler-local-models.js', async importOriginal => {
  const actual = await importOriginal();
  const base = actual.LOCAL_DOPPLER_MODELS.find(model => model.id === 'qwen-3-5-2b-q4k-ef16-af32');
  // Exercise the explicit whole-request compatibility contract independently
  // of the production catalog's verified partition acquisition descriptors.
  const wholeRequest = { ...base, id: 'whole-model-lifecycle-fixture', source: { ...base.source,
    files: base.source.files.filter(file => file.role !== 'model-piece-index') } };
  return { ...actual, LOCAL_DOPPLER_MODELS: [...actual.LOCAL_DOPPLER_MODELS, wholeRequest] };
});
import { REQUESTER_INSTANCE_ID, createWorkSwarm } from '../../shared/host/work-swarm.js';
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
const wholeModelIdentity = LOCAL_DOPPLER_MODELS.find(model => model.id === 'whole-model-lifecycle-fixture').identity;

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
let values, networkEvents;
const fixture = (service = {}, partitions = {}, files = {}, eventTarget) => createWorkSwarm({ service, eventTarget,
  createPartitions: () => ({ getModels: () => [], stop: async () => {}, close: async () => {}, ...partitions }), storage: {
  getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)
}, createModelFiles: () => ({ attach: async () => {}, close: async () => {}, announce() {}, getState: () => ({}),
  prepareSource: async model => model.id, ...files }), networkOptions: ({ EventBus }) => { networkEvents = EventBus; return { autoConnect: true, discoveryScope: 'public',
  getInviteUrl: () => 'https://replo.id/?swarm=public',
  config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'reploid-swarm-public' } } })
}; } });
beforeEach(() => { vi.clearAllMocks(); values = new Map(); });

it('closes initialization before late identity resolution can open a transport', async () => {
  const identity = deferred(); ports.ensure.mockReturnValue(identity.promise);
  const swarm = fixture();
  const pending = swarm.connect({ automatic: true });
  const failed = expect(pending).rejects.toThrow('connection stopped');
  await vi.waitFor(() => expect(ports.ensure).toHaveBeenCalledOnce());
  const stopping = swarm.disconnect();
  identity.resolve({ peerId: 'fixture', contribution: {} });
  await stopping; await failed;
  expect(ports.createTransport).not.toHaveBeenCalled();
  expect(swarm.getState()).toMatchObject({ sharing: false, connecting: false, paused: true, consumer: null });
  expect(values.get('REPLOID_NETWORK_ENABLED_V2')).toBe('false');
  await swarm.connect({ automatic: true });
  expect(ports.ensure).toHaveBeenCalledOnce();
  await swarm.close();
});

it('keeps one requester signing identity across disconnect and reconnect', async () => {
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  ports.createTransport.mockReturnValue({ connect: vi.fn(async () => {}), disconnect: vi.fn(async () => {}), close: vi.fn(async () => {}), on: vi.fn(), onMessage: vi.fn() });
  const swarm = fixture();
  await swarm.connect({ automatic: true }).catch(() => {});
  await swarm.disconnect();
  await swarm.connect().catch(() => {});
  const instances = ports.ensure.mock.calls.map(([input]) => input?.instanceId);
  expect(instances.length).toBeGreaterThanOrEqual(2);
  expect(new Set(instances)).toEqual(new Set([REQUESTER_INSTANCE_ID]));
  await swarm.close();
});

it('coalesces attempts and disconnect retires an already opening transport', async () => {
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  const initialized = deferred();
  const transport = { init: vi.fn(() => initialized.promise),
    disconnect: vi.fn(() => initialized.resolve(false)), onMessage: vi.fn(), broadcast: vi.fn(),
    getConnectionState: () => 'connecting', getTransportType: () => 'webrtc' };
  ports.createTransport.mockReturnValue(transport);
  const swarm = fixture();
  const first = swarm.connect({ automatic: true }), second = swarm.connect({ automatic: true });
  const outcomes = Promise.allSettled([first, second]);
  await vi.waitFor(() => expect(transport.init).toHaveBeenCalledOnce());
  await swarm.disconnect();
  expect((await outcomes).every(result => result.status === 'rejected')).toBe(true);
  expect(transport.disconnect).toHaveBeenCalled();
  expect(ports.createTransport).toHaveBeenCalledOnce();
  expect(swarm.autoConnectEnabled()).toBe(false);
  expect(swarm.getState().sharing).toBe(false);
  transport.init.mockResolvedValue(true);
  await swarm.connect();
  expect(swarm.autoConnectEnabled()).toBe(true);
  expect(values.get('REPLOID_NETWORK_ENABLED_V2')).toBe('true');
  expect(ports.createTransport).toHaveBeenCalledTimes(2);
  await swarm.close();
});

afterEach(() => vi.unstubAllGlobals());

it.each(['qwen-3-5-0-8b-q4k-ef16-af32-vf16', 'qwen-3-5-2b-q4k-ef16-af32'])(
  'contributes %s through the verified partition interface', async modelId => {
    vi.stubGlobal('navigator', { gpu: {} });
    ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
    ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(),
      onMessage: vi.fn(), broadcast: vi.fn() });
    const service = { open: vi.fn(), close: vi.fn() }, contribute = vi.fn();
    const swarm = fixture(service, { contribute });
    await swarm.share(modelId, true, [], { mode: 'partition' });
    expect(contribute).toHaveBeenCalledExactlyOnceWith(modelId, true, []);
    expect(service.open).not.toHaveBeenCalled();
    await swarm.close();
  });

it('reserves contribution startup before connecting and stop prevents a late model load', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  const identity = deferred(); ports.ensure.mockReturnValue(identity.promise);
  const transport = { init: async () => true, disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn() };
  ports.createTransport.mockReturnValue(transport);
  const service = { open: vi.fn(), close: vi.fn() }, swarm = fixture(service);
  const first = swarm.share('qwen-3-5-2b-q4k-ef16-af32', true);
  const failure = expect(first).rejects.toThrow('stopped');
  const duplicate = swarm.share('qwen-3-5-2b-q4k-ef16-af32', true);
  const duplicateFailure = expect(duplicate).rejects.toThrow('stopped');
  await vi.waitFor(() => expect(ports.ensure).toHaveBeenCalledOnce());
  const stop = swarm.stop(); identity.resolve({ peerId: 'fixture', contribution: {} });
  await stop; await failure; await duplicateFailure;
  expect(service.open).not.toHaveBeenCalled(); expect(swarm.getState().sharing).toBe(false);
  await swarm.close();
});

it('reports contribution setup failure even when the connection fails before a resident exists', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  ports.ensure.mockRejectedValue(new Error('Signaling unavailable'));
  const service = { open: vi.fn(), close: vi.fn() }, swarm = fixture(service);
  await expect(swarm.share('qwen-3-5-2b-q4k-ef16-af32', true)).rejects.toThrow('Signaling unavailable');
  expect(swarm.getState().contribution).toMatchObject({ phase: 'failed', ready: false, error: 'Signaling unavailable' });
  expect(service.open).not.toHaveBeenCalled(); await swarm.close();
});

it('disconnect immediately after share cannot deadlock or create a late contributor', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  const service = { open: vi.fn(), close: vi.fn() }, swarm = fixture(service);
  const first = swarm.share('qwen-3-5-2b-q4k-ef16-af32', true);
  const failure = expect(first).rejects.toThrow('stopped');
  await swarm.disconnect(); await failure;
  expect(service.open).not.toHaveBeenCalled(); expect(ports.ensure).not.toHaveBeenCalled();
  await swarm.close();
});

it('keeps requester offers when the separate compute connection loses the same peers', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  const buses = new Map(), handlers = new Map();
  const peers = ['remote-a', 'remote-b'];
  ports.createTransport.mockImplementation(({ config, EventBus }) => {
    const role = config.value.mesh.executeJobs ? 'supplier' : 'requester';
    buses.set(role, EventBus ?? networkEvents);
    return { init: async () => true, disconnect: vi.fn(), broadcast: vi.fn(),
      getPeerId: () => role,
      getPeerStates: () => peers.map(id => ({ id, phase: 'connected', attemptId: role + id })),
      onMessage: (name, fn) => handlers.set(role + name, fn) };
  });

  const loading = deferred();
  const service = { open: vi.fn(() => loading.promise), close: vi.fn() };
  const swarm = fixture(service);
  const sharing = swarm.share('whole-model-lifecycle-fixture', true);
  try {
    await vi.waitFor(() => expect(service.open).toHaveBeenCalledOnce());
    const receive = handlers.get('requesterreploid:peer-advertisement');
    for (const id of peers) receive(id, { updatedAt: Date.now(), model: 'test-model', readiness: 'ready', availableSlots: 1 });
    expect(swarm.getState().consumer.peers.map(peer => peer.readiness)).toEqual(['ready', 'ready']);
    expect(projectComputers({ network: swarm.getState() }).readiness).toBe('2 computers ready');
    for (const id of peers) buses.get('supplier').emit('swarm:peer-disconnected', { peerId: id, attemptId: 'supplier' + id });
    expect(swarm.getState().consumer.peers.map(peer => peer.readiness)).toEqual(['ready', 'ready']);
    expect(projectComputers({ network: swarm.getState() }).readiness).toBe('2 computers ready');
    buses.get('requester').emit('swarm:peer-disconnected', { peerId: peers[0], attemptId: 'requester' + peers[0] });
    expect(swarm.getState().consumer.peers.map(peer => peer.peerId)).toEqual([peers[1]]);
    receive(peers[0], { updatedAt: Date.now(), model: 'test-model', readiness: 'ready', availableSlots: 1 });
    expect(swarm.getState().consumer.peers.map(peer => peer.readiness)).toEqual(['ready', 'ready']);
    expect(projectComputers({ network: swarm.getState() }).readiness).toBe('2 computers ready');
  } finally {
    const stopped = swarm.stop();
    loading.resolve(null);
    await Promise.allSettled([sharing, stopped]);
    await swarm.close();
  }
});

async function supplierFixture(modelId = 'whole-model-lifecycle-fixture') {
  const { createSigningIdentity, importSigningKey, encodeBytes, getIdentitySignAlgorithm, toBase64Url } = await import('../../packages/reploid/src/artifacts/identity.js');
  const identity = await createSigningIdentity({ algorithm: 'Ed25519' });
  const consumer = await createSigningIdentity({ algorithm: 'Ed25519' });
  const consumerKey = await importSigningKey(consumer);
  ports.ensure.mockResolvedValue(identity);
  vi.stubGlobal('navigator', { gpu: {} });
  const handlers = new Map(), ads = [], sent = [], load = deferred(), settlement = deferred();
  const session = { loaded: true, modelId, manifestHash: wholeModelIdentity.slice(7),
    resetGenerationState: vi.fn(), async *stream(messages) {
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: messages.at(-1).content };
      if (messages.at(-1).content === 'hold') await settlement.promise;
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: messages.at(-1).content };
    } };
  const service = { open: vi.fn(() => load.promise), close: vi.fn() };
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(),
    getPeerId: () => 'supplier', getPeerBinding: () => ({ local: 'supplier-certificate', remote: 'consumer-certificate' }),
    onMessage: (name, fn) => handlers.set(name, fn), broadcast: (_, ad) => ads.push(ad),
    sendToPeer(peer, name, payload) {
      if (name === 'reploid:identity-challenge') queueMicrotask(async () => {
        const data = encodeBytes(JSON.stringify(['reploid.mesh-recipient/v1', payload.roomId, payload.nonce, payload.requester,
          payload.provider, payload.local, payload.remote, consumer.peerId]));
        const signature = await crypto.subtle.sign(getIdentitySignAlgorithm(consumer.publicJwk), consumerKey, data);
        handlers.get('reploid:identity-proof')(peer, { nonce: payload.nonce, participantId: consumer.peerId,
          publicJwk: consumer.publicJwk, signature: toBase64Url(signature) });
      });
      sent.push({ peer, name, payload }); return true;
    } });
  const swarm = fixture(service);
  const share = swarm.share(session.modelId, true);
  await vi.waitFor(() => expect(service.open).toHaveBeenCalledOnce());
  return { swarm, share, service, session, load, settlement, handlers, ads, sent,
    async request(requestId, content) {
      const messages = [{ role: 'user', content }], ad = ads.at(-1);
      const offer = ad.executionOffers?.[0];
      if (!offer) return handlers.get('reploid:generation-request')('consumer', { requestId, model: session.modelId, messages });
      const model = { id: session.modelId, identity: wholeModelIdentity };
      const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [identity.peerId] } });
      const privacyBinding = await bindExecutionRoute({ model, privacy }, plaintextExecutionRoute({ model }, { recipients: [identity.peerId],
        route: { schema: 'reploid.mesh-route/v1', providerId: identity.peerId, offerId: offer.id, backend: offer.backend } }));
      const detail = { requestId, model: model.id, modelIdentity: model.identity, modelContract: ad.modelContract, adapterIdentities: [],
        consumer: consumer.peerId, provider: 'supplier', offerId: offer.id, admissionProtocol: 2, privacy, privacyBinding };
      const salt = 'a'.repeat(64);
      const promptCommitment = await hashJson({ schema: 'reploid.prompt-commitment/v1', salt, messages, settings: null });
      await handlers.get('reploid:generation-admit')('consumer', { ...detail, promptCommitment });
      return handlers.get('reploid:generation-request')('consumer', { ...detail, messages, admission: { salt } });
    } };
}

it('dials peers of the file connection when the browser starts its separate compute connection', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  const ensurePeer = vi.fn(async () => true);
  const transport = () => ({ init: async () => true, disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn(), sendToPeer: vi.fn(() => true) });
  ports.createTransport
    .mockReturnValueOnce({ ...transport(), getPeerId: () => 'requester', getConnectedPeers: () => [{ id: 'observer' }, { id: 'compute' }] })
    .mockReturnValueOnce({ ...transport(), getPeerId: () => 'compute', ensurePeer });

  const swarm = fixture({ open: async () => { throw Error('stop after transport opens'); }, close: async () => {} });
  try {
    await expect(swarm.share('whole-model-lifecycle-fixture', true)).rejects.toThrow('stop after transport opens');
    expect(ensurePeer).toHaveBeenCalledExactlyOnceWith('observer');
  } finally {
    await swarm.close();
  }
});

it('advertises loading without slots, prepares once and reuses reset resident weights', async () => {
  const f = await supplierFixture('qwen-3-5-2b-q4k-ef16-af32');
  expect(f.ads.at(-1)).toMatchObject({ hasInference: false, readiness: 'loading', availableSlots: 0 });
  expect(f.swarm.getState().contribution.phase).toBe('loading');
  f.service.open.mock.calls[0][0].options.onProgress({ kind: 'receiving', receivedBytes: 25, totalBytes: 100,
    message: 'private file location must not be advertised' });
  expect(f.ads.at(-1)).toMatchObject({ readiness: 'loading', availableSlots: 0,
    preparation: { kind: 'receiving', receivedBytes: 25, totalBytes: 100 } });
  expect(f.ads.at(-1).preparation).not.toHaveProperty('message');
  await f.request('too-early', 'not executed');
  expect(f.sent).toEqual([]);
  f.load.resolve(f.session); await f.share;
  expect(f.ads.at(-1)).toMatchObject({ hasInference: true, readiness: 'ready', availableSlots: 1, modelIdentity: wholeModelIdentity });
  await f.request('one', 'First'); await f.request('two', 'Second');
  expect(f.service.open).toHaveBeenCalledOnce(); expect(f.service.close).not.toHaveBeenCalled();
  expect(f.session.resetGenerationState).toHaveBeenCalledTimes(5);
  const results = f.sent.filter(row => row.name === 'reploid:generation-result');
  expect(results.map(row => row.payload.response.content)).toEqual(['First', 'Second']);
  expect(results.every(row => row.payload.response.modelIdentity === wholeModelIdentity)).toBe(true);
  expect(f.swarm.getState().contributionHistory.records).toHaveLength(2);
  expect(f.swarm.getState().contributionHistory.records.every(row => row.modelIdentity === wholeModelIdentity && row.outputTokens === null)).toBe(true);
  await f.swarm.stop(); expect(f.service.close).toHaveBeenCalledOnce(); await f.swarm.close();
  const reopened = fixture();
  expect(reopened.getState().contributionHistory.records).toHaveLength(2);
  await reopened.close();
});

it('stop during preparation cannot publish late readiness and waits for load cleanup', async () => {
  const f = await supplierFixture(); const failed = expect(f.share).rejects.toThrow('stopped');
  let stopped = false; const stop = f.swarm.stop().then(() => { stopped = true; });
  await Promise.resolve(); expect(stopped).toBe(false);
  f.load.resolve(f.session); await stop; await failed;
  expect(f.ads.some(ad => ad.hasInference)).toBe(false);
  expect(f.service.close).toHaveBeenCalledOnce(); expect(f.swarm.getState().contribution.phase).toBe('idle');
  await f.swarm.close();
});

it('cancellation holds the slot through settlement, ignores duplicates and suppresses late output', async () => {
  const f = await supplierFixture(); f.load.resolve(f.session); await f.share;
  const active = f.request('one', 'hold');
  await vi.waitFor(() => expect(f.sent.some(row => row.name === 'reploid:generation-update')).toBe(true));
  await f.request('one', 'duplicate');
  f.handlers.get('reploid:generation-cancel')('consumer', { requestId: 'one' });
  expect(f.ads.at(-1).availableSlots).toBe(0);
  f.settlement.resolve(); await active;
  expect(f.sent.filter(row => row.name === 'reploid:generation-result')).toHaveLength(0);
  expect(f.swarm.getState().contributionHistory.records).toHaveLength(0);
  expect(f.ads.at(-1).availableSlots).toBe(1);
  const resets = f.session.resetGenerationState.mock.calls.length;
  await f.request('one', 'replay cancelled');
  expect(f.session.resetGenerationState).toHaveBeenCalledTimes(resets);
  await f.request('two', 'New context');
  expect(f.sent.filter(row => row.name === 'reploid:generation-result').map(row => row.payload.response.content)).toEqual(['New context']);
  await f.swarm.close();
});

it('stop during partition connection prevents a late contribution', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  const identity = deferred(); ports.ensure.mockReturnValue(identity.promise);
  const swarm = fixture();
  const pending = swarm.share('qwen-3-5-0-8b-q4k-ef16-af32-vf16', true, [], { mode: 'partition' });
  const failure = expect(pending).rejects.toThrow('stopped');
  await vi.waitFor(() => expect(ports.ensure).toHaveBeenCalledOnce());
  const stopping = swarm.disconnect(); identity.resolve({ peerId: 'fixture', contribution: {} });
  await stopping; await failure;
  expect(ports.createTransport).not.toHaveBeenCalled();
  expect(swarm.getState().sharing).toBe(false);
});

it('binds introductions to the existing identity, public namespace and separate forwarding consent', async () => {
  const identity = { peerId: 'fixture', contribution: {} };
  ports.ensure.mockResolvedValue(identity);
  const transport = { init: async () => true, disconnect() {}, onMessage() {}, broadcast() {},
    getConnectionState: () => 'connected', getTransportType: () => 'webrtc' };
  ports.createTransport.mockReturnValue(transport);
  const swarm = fixture();
  try {
    await swarm.connect();
    const { introductions } = ports.createTransport.mock.calls[0][0];
    expect(introductions.getIdentity()).toBe(identity);
    const request = { roomId: 'reploid-swarm-public', action: 'forward' };
    expect(await introductions.authorize(request)).toBe(true);
    swarm.allowIntroductions(false);
    expect(await introductions.authorize(request)).toBe(false);
    swarm.allowIntroductions(true);
    expect(await introductions.authorize(request)).toBe(true);
    expect(swarm.getState().sharing).toBe(false);
    expect(await introductions.authorize({ ...request, roomId: 'private' })).toBe(false);
    swarm.allowIntroductions(false);
    expect(await introductions.authorize(request)).toBe(false);
    await swarm.disconnect();
    expect(await introductions.authorize({ ...request, action: 'admit' })).toBe(false);
  } finally { await swarm.close(); }
});


it('clears a connection failure only when its affected peer reconnects', async () => {
  const swarm = fixture();
  networkEvents.emit('swarm:connection-failed', { peerId: 'peer-a', message: 'Peer A unavailable' });
  expect(swarm.getState().error).toBe('Peer A unavailable');
  networkEvents.emit('swarm:peer-connected', { peerId: 'peer-b' });
  expect(swarm.getState().error).toBe('Peer A unavailable');
  networkEvents.emit('swarm:peer-connected', { peerId: 'peer-a' });
  expect(swarm.getState().error).toBe('');
  await swarm.close();
});

it('does not clear bootstrap failure just because one peer connects', async () => {
  const swarm = fixture();
  networkEvents.emit('swarm:bootstrap-error', { message: 'Discovery unavailable' });
  networkEvents.emit('swarm:peer-connected', { peerId: 'peer-a' });
  expect(swarm.getState().error).toBe('Discovery unavailable');
  await swarm.close();
});

it('preserves contribution cleanup failure when a peer reconnects', async () => {
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(),
    onMessage: vi.fn(), broadcast: vi.fn() });
  let failStop = true;
  const swarm = fixture({}, { stop: async () => { if (failStop) throw new Error('Cleanup not confirmed'); } });
  await swarm.connect();
  networkEvents.emit('swarm:connection-failed', { peerId: 'peer-a', message: 'Peer A unavailable' });
  await expect(swarm.stop()).rejects.toThrow('Cleanup not confirmed');
  networkEvents.emit('swarm:peer-connected', { peerId: 'peer-a' });
  expect(swarm.getState().error).toBe('Cleanup not confirmed');
  failStop = false;
  await swarm.close();
});

it('Pause all saves both choices before cleanup, still stops file sharing when compute cleanup fails, and holds across a reload', async () => {
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn() });
  let failStop = true;
  const savedAtCleanupStart = [];
  const snapshotChoices = () => savedAtCleanupStart.push({
    compute: values.get('REPLOID_PRODUCER_COMPUTE_CHOICE'),
    files: values.get('REPLOID_PRODUCER_FILES_CHOICE')
  });
  const stopFiles = vi.fn(async () => { snapshotChoices(); });
  const swarm = fixture({}, { stop: async () => { snapshotChoices(); if (failStop) throw new Error('Cleanup not confirmed'); } }, { stop: stopFiles });
  await swarm.connect();
  expect(swarm.getState()).toMatchObject({ computeEnabled: true, filesEnabled: true });
  await expect(swarm.pauseContribution()).rejects.toThrow('Cleanup not confirmed');
  expect(savedAtCleanupStart).toEqual([
    { compute: 'false', files: 'false' },
    { compute: 'false', files: 'false' }
  ]);
  expect(stopFiles).toHaveBeenCalledTimes(1);
  expect(swarm.getState()).toMatchObject({ computeEnabled: false, filesEnabled: false });
  expect(values.get('REPLOID_PRODUCER_COMPUTE_CHOICE')).toBe('false');
  expect(values.get('REPLOID_PRODUCER_FILES_CHOICE')).toBe('false');
  failStop = false;
  await swarm.close();
  const reloaded = fixture();
  expect(reloaded.getState()).toMatchObject({ computeEnabled: false, filesEnabled: false });
  await reloaded.close();
});

it('Stop retries the original failed contribution owner without closing unrelated requester networks', async () => {
  const f = await supplierFixture(); f.load.resolve(f.session); await f.share;
  f.service.close.mockRejectedValueOnce(Error('cleanup unknown')).mockRejectedValueOnce(Error('still unknown')).mockResolvedValue();
  await expect(f.swarm.stop()).rejects.toThrow('Contribution cleanup remains unsettled');
  expect(f.swarm.getState()).toMatchObject({unsettledOwners:1,contribution:{phase:'failed'}});
  await expect(f.swarm.stop()).rejects.toThrow('Contribution cleanup remains unsettled');
  expect(f.swarm.getState().contribution.phase).toBe('failed');
  await f.swarm.stop();
  expect(f.service.close).toHaveBeenCalledTimes(3);
  expect(f.swarm.getState()).toMatchObject({unsettledOwners:0,contribution:{phase:'idle'}});
  await f.swarm.close();
});

it('retains a rejected opening cleanup for an explicit Stop retry', async () => {
  const f = await supplierFixture(); f.service.close.mockRejectedValue(Error('cleanup unknown'));
  const failure = expect(f.share).rejects.toThrow('Contribution opening and cleanup failed');
  f.load.resolve({...f.session, loaded:false});
  await failure;
  expect(f.swarm.getState().unsettledOwners).toBeGreaterThan(0);
  f.service.close.mockResolvedValue(); await f.swarm.stop();
  expect(f.swarm.getState()).toMatchObject({unsettledOwners:0,contribution:{phase:'idle'}});
  await f.swarm.close();
});


it('storage modes and stopping remain independent of partition compute participation', async () => {
  ports.ensure.mockResolvedValue({peerId:'fixture', contribution:{}});
  ports.createTransport.mockReturnValue({init:async()=>true,disconnect:vi.fn(),onMessage:vi.fn(),broadcast:vi.fn()});
  const share=vi.fn(), stop=vi.fn(), contribute=vi.fn(), computeStop=vi.fn();
  const swarm=fixture({}, {contribute,stop:computeStop}, {share,stop});
  const model=LOCAL_DOPPLER_MODELS[0];
  try {
    for (const mode of ['cached-only','bounded-acquisition','full-model']) {
      const controls={mode,downloadBytes:67108864};
      await swarm.shareFiles(model,true,controls);
      expect(share).toHaveBeenLastCalledWith(model,true,controls);
      await swarm.stopFiles();
    }
    expect(contribute).not.toHaveBeenCalled();expect(computeStop).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(3);expect(swarm.getState().sharing).toBe(false);
  } finally {await swarm.close();}
});

it('refuses an acquisition after an opt-out or catalog change without opening a transport', async () => {
  const share = vi.fn(), swarm = fixture({}, {}, { share });
  const model = LOCAL_DOPPLER_MODELS[0];
  const approved = { mode: 'bounded-acquisition', downloadBytes: 1048576, modelIdentity: model.identity, downloadKey: JSON.stringify([model.id, model.identity]), requireSharingEnabled: true };
  try {
    await expect(swarm.shareFiles(model, true, { ...approved, modelIdentity: 'different-model' })).rejects.toThrow('selected model changed');
    await swarm.allowCachedFiles(false);
    await expect(swarm.shareFiles(model, true, approved)).rejects.toThrow('Enable file sharing');
    await swarm.disconnect();
    await swarm.allowCachedFiles(true);
    await expect(swarm.shareFiles(model, true, approved)).rejects.toThrow('Public network');
    expect(swarm.getState().paused).toBe(true);
    expect(ports.createTransport).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
  } finally { await swarm.close(); }
});

it('offers cached models by default without recording a user choice, and preserves separate opt-outs', async () => {
  const { createSigningIdentity } = await import('../../packages/reploid/src/artifacts/identity.js');
  ports.ensure.mockResolvedValue(await createSigningIdentity({ algorithm: 'Ed25519' }));
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect() {}, onMessage() {}, broadcast() {} });
  vi.stubGlobal('navigator', { gpu: {} });
  const model = LOCAL_DOPPLER_MODELS[0];
  const service = { open: vi.fn(async () => ({ loaded: true, modelId: model.id, manifestHash: model.identity.slice(7),
    resetGenerationState() {}, async *stream() {} })), close: vi.fn() };
  const prepareSource = vi.fn(async () => model.id), share = vi.fn(), stop = vi.fn();
  const swarm = fixture(service, {}, { prepareSource, share, stop });
  const catalog = vi.fn(async () => ({ ok: true, json: async () => [{ id: model.id, identity: 'sha256:' + 'e'.repeat(64) }] }));
  vi.stubGlobal('fetch', catalog);
  // Cached compute, cached file sharing, and introductions are opt-out by default.
  expect(swarm.getState()).toMatchObject({ introductionAssistance: true, computeEnabled: true, filesEnabled: true });
  await swarm.shareCachedModels([{ id: model.id, identity: model.identity }]);
  expect(prepareSource.mock.calls[0][1].cacheOnly).toBe(true);
  expect(share.mock.calls[0][2]).toEqual({ mode: 'cached-only' });
  expect(values.has('REPLOID_PRODUCER_COMPUTE_CHOICE')).toBe(false);
  expect(values.has('REPLOID_PRODUCER_FILES_CHOICE')).toBe(false);
  expect(swarm.getState().sharing).toBe(true);
  expect(catalog).not.toHaveBeenCalled();
  await swarm.stop();
  await swarm.allowCachedCompute(true);
  expect(swarm.getState().sharing).toBe(true);
  await vi.waitFor(() => expect(swarm.getState().modelRelease).toBe('different'));
  expect(catalog).toHaveBeenCalledOnce();
  const view = projectComputers({ network: swarm.getState() });
  expect(view.device).toMatchObject({ computeLabel: 'Needs update', progress: expect.stringContaining('Reload Reploid') });
  expect(view.localPeer.tone).toBe('unavailable');
  expect(prepareSource.mock.calls[1][1].cacheOnly).toBe(true);
  await swarm.stop(); await swarm.stopFiles(); swarm.allowIntroductions(false);
  expect(swarm.getState().modelRelease).toBeNull();
  const opened = service.open.mock.calls.length, shared = share.mock.calls.length;
  await swarm.shareCachedModels([{ id: model.id, identity: model.identity }]);
  expect(service.open).toHaveBeenCalledTimes(opened); expect(share).toHaveBeenCalledTimes(shared);
  await swarm.close();
  const restored = fixture();
  expect(restored.getState()).toMatchObject({ introductionAssistance: false, computeEnabled: false, filesEnabled: false });
  await restored.close();
});

it('lets a requester-only ordered browser share a whole model, while partition sharing still needs an assigned stage', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  const identity = deferred(); ports.ensure.mockReturnValue(identity.promise);
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn(), getPeerId: () => 'rtc-fixture' });
  const limits = { maxStages: 7, maxStageOffersPerPeer: 4, maxRouteBytes: 8192, maxSelectionSteps: 2000, maxRoutes: 4 };
  const service = { open: vi.fn(), close: vi.fn() };
  const swarm = createWorkSwarm({ service, ordered: { stage: null, ...limits },
    createPartitions: () => ({ getModels: () => [], stop: async () => {}, close: async () => {} }),
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    createModelFiles: () => ({ attach: async () => {}, close: async () => {}, announce() {}, getState: () => ({}), prepareSource: async model => model.id }),
    networkOptions: () => ({ autoConnect: true, discoveryScope: 'public', config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'reploid-swarm-public' } } }) }) });
  await expect(swarm.share('qwen-3-5-2b-q4k-ef16-af32', true, [], { mode: 'partition' })).rejects.toThrow('Model differs from assigned ordered stage');
  const whole = swarm.share('qwen-3-5-2b-q4k-ef16-af32', true, [], { mode: 'whole-model' });
  const stopped = expect(whole).rejects.toThrow('stopped');
  await vi.waitFor(() => expect(ports.ensure).toHaveBeenCalled());
  expect(swarm.getState().contribution).toMatchObject({ phase: 'connecting', modelId: 'qwen-3-5-2b-q4k-ef16-af32' });
  const stop = swarm.stop(); identity.resolve({ peerId: 'fixture', contribution: {} });
  await stop; await stopped; await swarm.close();
});

it('keeps the signing participant separate from fresh contribution observation sessions', async () => {
  const f = await supplierFixture();
  f.load.resolve(f.session); await f.share;
  const first = f.swarm.getState().supplier;
  await f.swarm.stop();
  await f.swarm.share(f.session.modelId, true);
  const next = f.swarm.getState().supplier;
  expect(next.peerId).toBe(first.peerId);
  expect(next.instanceId).not.toBe(first.instanceId);
  expect(f.ads.at(-1).observationSession).toBe(next.instanceId);
  await f.swarm.close();
});

it.each(['storage', 'URL'])('starts paused when the %s turns the network off, and connects again only when asked to', async source => {
  if (source === 'storage') values.set('REPLOID_NETWORK_ENABLED_V2', 'false');
  const location = new URL(source === 'URL' ? 'https://replo.id/?swarm=off' : 'https://replo.id/');
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  ports.createTransport.mockReturnValue({ init: vi.fn(async () => true), disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn(),
    getConnectionState: () => 'connecting', getTransportType: () => 'webrtc' });
  const swarm = fixture({}, {}, {}, { location });
  // The page reads this as "Network paused." with Reconnect, not as a search that then fails.
  expect(swarm.getState().paused).toBe(true);
  expect(swarm.autoConnectEnabled()).toBe(false);
  await swarm.connect({ automatic: true });
  expect(ports.ensure).not.toHaveBeenCalled();
  expect(swarm.getState().paused).toBe(true);
  await swarm.connect().catch(() => {});
  expect(swarm.getState().paused).toBe(false);
  expect(values.get('REPLOID_NETWORK_ENABLED_V2')).toBe('true');
  await swarm.close();
});

it('defaults cached compute and files to opt-out and records explicit opt-out choice', async () => {
  const swarm = fixture();
  expect(swarm.getState()).toMatchObject({ computeEnabled: true, filesEnabled: true, contributionChosen: false });
  await swarm.stopFiles();
  expect(swarm.getState()).toMatchObject({ filesEnabled: false, contributionChosen: true });
  await swarm.close();
});

it('reports this computer\'s two offers and connection assistance as the canonical records, each paused on its own', async () => {
  const swarm = fixture();
  expect(swarm.getState()).toMatchObject({ connectionAssistance: { schema: 'reploid.connection-assistance/1', enabled: true } });
  await swarm.stopFiles();
  // Stopping files preserves the compute preference, but no empty compute offer is invented.
  expect(swarm.getState().computeEnabled).toBe(true);
  expect(swarm.getState().localOffers.map(offer => [offer.kind, offer.paused])).toEqual([['weight-supply', true]]);
  const files = swarm.getState().localOffers.find(offer => offer.kind === 'weight-supply');
  expect(parseOffer(files)).toMatchObject({ kind: 'weight-supply', paused: true, readiness: 'unavailable' });
  await swarm.stop();
  expect(swarm.getState().localOffers.map(offer => [offer.kind, offer.paused])).toEqual([['inference', true], ['weight-supply', true]]);
  swarm.allowIntroductions(false);
  expect(swarm.getState().connectionAssistance.enabled).toBe(false);
  await swarm.close();
});

it('offers cached files from a requester-only ordered browser by default (opt-out)', async () => {
  vi.stubGlobal('navigator', { gpu: {} });
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn(), getPeerId: () => 'rtc-fixture' });
  const limits = { maxStages: 7, maxStageOffersPerPeer: 4, maxRouteBytes: 8192, maxSelectionSteps: 2000, maxRoutes: 4 };
  const model = LOCAL_DOPPLER_MODELS[0], share = vi.fn(async () => {});
  // The hosted page opens every browser as a requester-only ordered participant (no assigned stage).
  const swarm = createWorkSwarm({ service: { open: vi.fn(), close: vi.fn() }, ordered: { stage: null, ...limits },
    createPartitions: () => ({ getModels: () => [], stop: async () => {}, close: async () => {} }),
    storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    createModelFiles: () => ({ attach: async () => {}, close: async () => {}, announce() {}, getState: () => ({}), prepareSource: async item => item.id, share }),
    networkOptions: () => ({ autoConnect: true, discoveryScope: 'public', config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'reploid-swarm-public' } } }) }) });
  await swarm.shareCachedModels([{ id: model.id, identity: model.identity }]);
  expect(share).toHaveBeenCalledOnce();
  expect(share.mock.calls[0][0].id).toBe(model.id);
  expect(share.mock.calls[0][2]).toEqual({ mode: 'cached-only' });
  await swarm.close();
});

it('keeps the piece index after an approved download so cached-only sharing never has to fetch it', async () => {
  ports.ensure.mockResolvedValue({ peerId: 'fixture', contribution: {} });
  ports.createTransport.mockReturnValue({ init: async () => true, disconnect: vi.fn(), onMessage: vi.fn(), broadcast: vi.fn() });
  const retainPieceIndex = vi.fn(async () => true), model = LOCAL_DOPPLER_MODELS[0];
  const swarm = fixture({}, {}, { retainPieceIndex });
  // Before the file exchange exists there is nothing to keep it in; the download itself is unaffected.
  expect(await swarm.retainModelMetadata(model)).toBe(false);
  await swarm.connect();
  expect(await swarm.retainModelMetadata(model)).toBe(true);
  expect(retainPieceIndex).toHaveBeenCalledWith(model);
  await swarm.close();
});
