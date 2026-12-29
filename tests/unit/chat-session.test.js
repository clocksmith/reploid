// @vitest-environment happy-dom
import { selectAvailableChatModel, servesPublicAnswers } from '../../apps/poolday/host/chat-view.js';
import { describe, it, expect, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute, createChatScheduler } from '../../packages/reploid/src/chat/index.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { orderedChatModel } from '../fixtures/ordered-chat-model.js';
import { memoryStorage } from '../helpers/memory-storage.js';
const networkPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });

describe('Chat host with injected execution, not actual inference', () => {
  it('withdraws a discovered ordered split from a network-only requester on leaving the private room', async () => {
    let discoveryScope = 'private';
    const swarm = { getState: () => ({ discoveryScope }) };
    const model = orderedChatModel();
    const partitions = { getModels: () => [model], subscribe: () => () => {} };
    const session = createChatSession({ service: createChatTestService(), storage: null, models: [], zeroRequesterWeights: true, swarm, partitions });
    const splits = () => session.getState().models.filter(row => row.partition);
    expect(splits()).toMatchObject([{ partition: model.partition, networkAvailability: 'ready', localReady: false }]);
    discoveryScope = 'public';
    expect(splits()).toEqual([]);
    await session.close();
  });

  it('restores consumed output tokens from saved attempts without executing or billing again', async () => {
    const saved = memoryStorage(), service = createChatTestService();
    const scheduler = { getState: () => ({}), schedule: vi.fn(async request => ({ content: 'Measured answer',
      model: request.model.id, modelIdentity: request.model.identity, adapterIdentities: [],
      completion: { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 12, generatedTokenCount: 4 } })) };
    const session = createChatSession({ storage: saved, service, scheduler });
    const threadId = session.createThread({ sharingScope: 'local' });
    expect((await session.send(threadId, 'Hello')).status).toBe('completed');
    expect(session.getState().computerUsage.consumed).toEqual({ outputTokens: 4, requests: 1, unmeasured: 0, available: true });
    await session.close();
    const restored = createChatSession({ storage: saved, service, scheduler });
    expect(restored.getState().computerUsage.consumed.outputTokens).toBe(4);
    expect(scheduler.schedule).toHaveBeenCalledOnce();
    await restored.close();
  });
  it('retains native provider usage in saved execution metadata without inventing credits', async () => {
    const model = { ...CANONICAL_CHAT_MODELS[0], selectionId: 'private:fixture:model',
      fleet: { poolIdentity: 'fixture', requester: { participantId: 'peer:'.padEnd(29, 'a') } }, availability: 'ready' };
    const recipients = ['peer:'.padEnd(29, 'a'), 'peer:'.padEnd(29, 'b')];
    const saved = memoryStorage(), fleet = { state: () => ({ connected: true }), models: () => [model], close() {},
      describeRoute: async () => ({ shape: 'remote', backend: 'doppler-plaintext/v1', participants: recipients, selection: 'all', maxCharge: { kind: 'capped', maximum: 48, unit: 'noncash-service-credit' } }),
      execute: vi.fn(async (request, controls) => {
        const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients,
          route: { schema: 'reploid.paired-whole-route/v1', requester: recipients[0], providerIdentity: recipients[1] } }));
        if (!await controls.requestApproval({ id: crypto.randomUUID(), threadId: request.threadId, attemptId: request.attemptId,
          peerId: recipients[0], recipientIdentity: recipients[0], operation: 'generate', disclosure: 'public',
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], expiresAt: Date.now() + 10000,
          privateDelegation: { poolIdentity: 'fixture' }, inputRecipients: recipients, privacyBinding,
          input: request.messages })) throw Error('Declined');
        return { threadId: request.threadId, attemptId: request.attemptId,
          modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'Native answer',
          usage: { outputTokens: 5 }, execution: { provider: 'peer', peerId: 'native-fixture', placement: 'peer-whole-request' } };
      }) };
    const session = createChatSession({ storage: saved, service: createChatTestService(), privateComputers: fleet });
    const threadId = session.createThread({ model, privacy: networkPolicy, executionLocation: 'network' });
    const result = await session.send(threadId, 'Hello');
    expect(result.error).toBeFalsy();
    expect(result.status).toBe('completed');
    expect(session.getState().computerUsage.consumed.outputTokens).toBe(5);
    expect(session.getState().activeThread.attempts[0].execution.serviceCredit).toBeUndefined();
    await session.close();
    const restored = createChatSession({ storage: saved, service: createChatTestService(), privateComputers: fleet });
    expect(restored.getState().computerUsage.consumed.outputTokens).toBe(5);
    expect(fleet.execute).toHaveBeenCalledOnce();
    await restored.close();
  });
  it('accepts structured Doppler loader progress without losing local execution state', async () => {
    const session = createChatSession({ storage: null, service: createChatTestService() });
    const id = session.createThread({ sharingScope: 'local' }), states = [];
    session.subscribe(snapshot => {
      const attempt = snapshot.activeThread?.attempts.at(-1);
      if (attempt) states.push(attempt);
    });
    const result = await session.send(id, 'hi');
    expect(result.error).toBeFalsy();
    expect(result.status).toBe('completed');
    const loading = states.filter(attempt => attempt.status === 'loading');
    expect(loading.length).toBeGreaterThanOrEqual(1);
    expect(loading.every(attempt => attempt.execution?.placement === 'local-webgpu')).toBe(true);
    expect(session.getState().activeThread.messages.at(-1).content).toBe('Fixture: hi');
    await session.close();
  });

  it('persists multiple turns and restores history without dispatching', async () => {
    const store = memoryStorage(), service = createChatTestService();
    const session = createChatSession({ storage: store, service });
    const id = session.createThread({ sharingScope: 'local' });
    expect((await session.send(id, 'First')).status).toBe('completed');
    expect((await session.send(id, 'Second')).status).toBe('completed');
    // Nobody picked a model: the small default, first in the profile's preference order.
    expect(service.calls[0].source).toBe('qwen-3-5-0-8b-text-q4k-af32');
    expect(service.closed).toHaveLength(0);
    await session.close();
    const restored = createChatSession({ storage: store, service });
    expect(restored.getState().threads[0].messages).toHaveLength(4);
    expect(service.calls).toHaveLength(1);
    await restored.close();
  });

  it('archives and renames during execution without aborting or losing drafts', async () => {
    let release, signal;
    const gate = new Promise(resolve => { release = resolve; });
    const store = memoryStorage();
    const session = createChatSession({ storage: store, service: createChatTestService(), scheduler: {
      getState: () => ({}), close: async () => {},
      async schedule(request, controls) { signal = controls.signal; await gate; return { content: 'Complete', model: request.model.id, modelIdentity: request.model.identity, adapterIdentities: [] }; }
    } });
    const id = session.createThread({ sharingScope: 'local', purpose: 'Instruction' });
    const completion = session.send(id, 'Question');
    await vi.waitFor(() => expect(signal).toBeDefined());
    session.saveDraft(id, { text: 'Next question', files: [] }); session.renameThread(id, 'New title'); session.archiveThread(id);
    expect(signal.aborted).toBe(false); expect(session.getState().selectedId).toBeNull();
    release(); expect((await completion).status).toBe('completed'); session.restoreThread(id);
    expect(session.getDraft(id).text).toBe('Next question'); expect(session.getState().activeThread.title).toBe('New title');
    expect(session.getState().activeThread.purpose).toBe('Instruction'); await session.close();
    const restored = createChatSession({ storage: store, service: createChatTestService() });
    expect(restored.getState().threads[0].title).toBe('New title'); await restored.close();
  });

  it('shares the existing device queue and isolates thread histories', async () => {
    const service = createChatTestService(), session = createChatSession({ storage: null, service });
    const a = session.createThread({ sharingScope: 'local' }), b = session.createThread({ sharingScope: 'local' });
    const results = await Promise.all([session.send(a, 'Only A'), session.send(b, 'Only B')]);
    expect(results.map(row => row.status)).toEqual(['completed', 'completed']);
    const threads = session.getState().threads;
    expect(threads[0].messages.at(-1).content).toBe('Fixture: Only A');
    expect(threads[1].messages.at(-1).content).toBe('Fixture: Only B');
    await session.close();
  });

  it('queues every conversation this computer may run at once, not only the first two', async () => {
    const session = createChatSession({ storage: null, service: createChatTestService() });
    const threads = Array.from({ length: 8 }, () => session.createThread({ sharingScope: 'local' }));
    const results = await Promise.all(threads.map((id, index) => session.send(id, `Question ${index}`)));
    expect(results.map(row => row.error ?? row.status)).toEqual(threads.map(() => 'completed'));
    await session.close();
  });

  it('retains failed execution and never substitutes a simulated response', async () => {
    const service = { open: vi.fn(async () => { throw new Error('No GPU'); }), close: vi.fn() };
    const session = createChatSession({ storage: null, service });
    const id = session.createThread({ sharingScope: 'local' }), attempt = await session.send(id, 'Hello');
    expect(attempt.status).toBe('failed'); expect(attempt.error).toBe('No GPU');
    expect(session.getState().activeThread.messages.at(-1).content).toBe('');
    expect(service.close).toHaveBeenCalled();
    await session.close();
  });

  it('includes attached text in execution and stored conversation context', async () => {
    const session = createChatSession({ storage: null, service: createChatTestService() });
    const id = session.createThread({ sharingScope: 'local' });
    await session.send(id, 'Read this', [{ name: 'notes.txt', text: 'Actual attached text' }]);
    expect(session.getState().activeThread.messages[0].content).toContain('Actual attached text');
    expect(session.getState().activeThread.messages[1].content).toContain('Actual attached text');
    expect(() => session.send(id, 'Too big', [{ name: 'large', text: 'x'.repeat(65537) }])).toThrow();
    // Allowed as a file, but longer than one message.
    expect(() => session.send(id, 'Too long', [{ name: 'long.txt', text: 'x'.repeat(20000) }]))
      .toThrow('These files are too long for one message. Use shorter excerpts.');
    await session.close();
  });

  it('cancels one request without cancelling the queued conversation', async () => {
    const session = createChatSession({ storage: null, service: createChatTestService() });
    const a = session.createThread({ sharingScope: 'local' }), b = session.createThread({ sharingScope: 'local' });
    const first = session.send(a, 'Cancel'), second = session.send(b, 'Continue');
    session.cancel(a);
    expect((await first).status).toBe('cancelled');
    expect((await second).status).toBe('completed');
    await session.close();
  });

  it('forces network execution with cached weights, honors opt-out without a popup, and preserves the choice through reload', async () => {
    const peer = 'peer:' + 'b'.repeat(24), disclosed = [];
    const swarm = {
      getState: () => ({ sharing: false }), connect: async () => {}, hasProvider: () => true,
      async generate(messages, controls) {
        const request = { model: { id: controls.modelId, identity: controls.modelIdentity }, privacy: controls.privacy };
        const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [peer] }));
        const preview = { privacyBinding, id: crypto.randomUUID(), providerId: peer, recipientIdentity: peer, operation: 'generate', disclosure: 'public',
          modelId: controls.modelId, modelIdentity: controls.modelIdentity, adapterIdentities: [], input: messages, expiresAt: Date.now() + 10000 };
        if (!await controls.approve(preview)) throw new Error('Declined');
        disclosed.push(messages.at(-1).content);
        await controls.record({ stage: 'approved', preview });
        controls.onPartial('Peer answer');
        return { model: controls.modelId, modelIdentity: controls.modelIdentity, adapterIdentities: [], provider: 'doppler', peerId: peer, content: 'Peer answer' };
      }
    };
    const store = memoryStorage(), service = createChatTestService(), session = createChatSession({ storage: store, service, swarm });
    session.setRemoteAnswersEnabled(false);
    session.setCachedModels(CANONICAL_CHAT_MODELS);
    const id = session.createThread({ executionLocation: 'network', privacy: networkPolicy }), model = session.getState().activeThread.model;
    expect(session.remotePermissionNeeded({ model, sharingScope: 'mesh', executionLocation: 'network' })).toMatchObject({ disclosure: 'public', modelIdentity: model.identity });
    expect(() => session.send(id, 'Public question')).toThrow('Network answers are off');
    expect(disclosed).toEqual([]);
    session.setRemoteAnswersEnabled(true);
    expect((await session.send(id, 'Public question')).status).toBe('completed');
    const [permission] = session.getState().remotePermissions;
    expect(disclosed).toEqual(['Public question']); expect(service.calls).toHaveLength(0);
    expect(session.remotePermissionNeeded({ model, sharingScope: 'mesh', executionLocation: 'network' })).toBeNull();
    const follow = await session.send(id, 'Follow-up');
    expect(follow).toMatchObject({ status: 'completed', authorization: { kind: 'permission', permissionId: permission.id, recipients: [peer] } });
    expect(disclosed).toEqual(['Public question', 'Follow-up']);
    expect(service.calls).toHaveLength(0);
    await session.close();
    const restored = createChatSession({ storage: store, service, swarm });
    expect(restored.getState().threads[0].permissions.executionLocation).toBe('network');
    restored.restoreThread(id);
    restored.setExecutionLocation(id, 'local');
    expect((await restored.send(id, 'Locally now')).execution.placement).toBe('local-webgpu');
    expect(disclosed).toHaveLength(2);
    await restored.close();
  });

  it('contribution invokes the owner and requires explicit consent', async () => {
    let sharing = false;
    const swarm = { getState: () => ({ sharing }), share: vi.fn(async () => { sharing = true; }), stop: vi.fn(async () => { sharing = false; }) };
    const session = createChatSession({ storage: null, service: createChatTestService(), swarm });
    expect(session.getState().network.sharing).toBe(false);
    await expect(session.setSharing(true, 'model', false)).rejects.toThrow('Approve');
    expect(swarm.share).not.toHaveBeenCalled();
    await expect(session.setSharing(true, 'unknown-model', true)).rejects.toThrow('catalog');
    await expect(session.setSharing(true, CANONICAL_CHAT_MODELS[1].id, true)).rejects.toThrow('download size');
    session.setCachedModels([CANONICAL_CHAT_MODELS[1]]);
    await session.setSharing(true, CANONICAL_CHAT_MODELS[1].id, true);
    expect(session.getState().network.sharing).toBe(true);
    await session.setSharing(false);
    expect(swarm.stop).toHaveBeenCalled();
    await session.close();
  });

  it('does not advertise or silently execute the fabricated adapter', async () => {
    expect(CANONICAL_CHAT_MODELS.every(model => !model.adapters.length)).toBe(true);
    const service = createChatTestService(), session = createChatSession({ storage: null, service });
    const id = session.createThread({ model: { ...CANONICAL_CHAT_MODELS[0], adapters: [{ identity: 'sha256:' + 'c'.repeat(64) }] } });
    expect((await session.send(id, 'Hello')).status).toBe('failed');
    expect(service.calls).toHaveLength(0);
    await session.close();
  });
});


it('keeps mesh conversations unavailable without silently acquiring local weights', async () => {
  const service = createChatTestService();
  const swarm = { connect: async () => {}, hasProvider: () => false,
    generate: vi.fn(async () => { throw new Error('No remote host slot available'); }), getState: () => ({ consumer: { peers: [] } }) };
  const session = createChatSession({ storage: null, service, swarm });
  expect(session.getState().models.every(model => model.availability === 'unavailable')).toBe(true);
  const id = session.createThread({ executionLocation: 'network', privacy: networkPolicy });
  expect((await session.send(id, 'Wait for a contributor')).status).toBe('failed');
  expect(service.calls).toHaveLength(0); expect(swarm.generate).toHaveBeenCalledOnce(); await session.close();
});

it('rejects the actual provider artifact rather than copying requested identity into its result', async () => {
  const service = { open: async () => ({ loaded: true, modelId: CANONICAL_CHAT_MODELS[0].id,
    manifestHash: 'f'.repeat(64), resetGenerationState() {}, async *stream() { yield { type: 'text-delta', text: 'wrong artifact' }; } }), close: vi.fn() };
  const session = createChatSession({ storage: null, service });
  const id = session.createThread({ sharingScope: 'local' });
  const result = await session.send(id, 'Exact identity');
  expect(result.status).toBe('failed'); expect(result.error).toMatch(/different model artifact/);
  expect(session.getState().activeThread.messages.at(-1).content).toBe(''); await session.close();
});

it('projects loading, available capacity, busy capacity and departed providers from mesh records', async () => {
  const model = CANONICAL_CHAT_MODELS[1];
  const peer = { peerId: 'contributor', model: model.id, modelIdentity: model.identity, readiness: 'loading', hasInference: false, availableSlots: 0,
    identityProtocol: 1, admissionProtocol: 2 };
  let peers = [peer]; const swarm = { getState: () => ({ consumer: { peers } }) };
  const session = createChatSession({ storage: null, service: createChatTestService(), swarm });
  const available = () => session.getState().models.find(item => item.id === model.id);
  expect(available().availability).toBe('loading');
  Object.assign(peer, { readiness: 'ready', hasInference: true, availableSlots: 1 });
  expect(available()).toMatchObject({ availability: 'ready', providerIds: ['contributor'] });
  peer.availableSlots = 0; expect(available().availability).toBe('busy');
  peers = []; expect(available().availability).toBe('unavailable'); await session.close();
});

describe('Chat host ownership boundaries', () => {
  it('does not close a borrowed scheduler or expose its lifecycle controls', async () => {
    const scheduler = { schedule: vi.fn(), getState: () => ({ queued: 0 }), close: vi.fn() };
    const session = createChatSession({ storage: null, service: createChatTestService(), scheduler });
    expect(session.getState().scheduler).toEqual({ queued: 0 });
    await session.close();
    expect(scheduler.close).not.toHaveBeenCalled();
    expect(session.scheduler).toBeUndefined();
  });

  it('restores placement from accepted attempts and does not retain a rejected provider claim', async () => {
    const store = memoryStorage(), service = createChatTestService();
    const session = createChatSession({ storage: store, service });
    const id = session.createThread({ sharingScope: 'local' });
    const result = await session.send(id, 'Retain this result');
    expect(result.status).toBe('completed');
    const placements = session.getState().placements;
    await session.close();
    const restored = createChatSession({ storage: store, service });
    expect(restored.getState().placements).toEqual(placements);
    await restored.close();
    const badScheduler = { getState: () => ({}), close: async () => {},
      schedule: async request => ({ model: request.model.id, modelIdentity: 'sha256:' + 'f'.repeat(64), adapterIdentities: [], content: 'wrong model' }) };
    const rejected = createChatSession({ storage: null, service, scheduler: badScheduler });
    const failedId = rejected.createThread({ sharingScope: 'local' });
    expect((await rejected.send(failedId, 'Check identity')).status).toBe('failed');
    expect(rejected.getState().placements[failedId]).toBeUndefined();
    await rejected.close();
  });

  it('publishes immutable snapshots so one listener cannot corrupt the next listener', async () => {
    const session = createChatSession({ storage: null, service: createChatTestService() });
    let blocked = false, seen;
    session.subscribe(state => {
      try { state.models[0].identity = 'forged'; } catch { blocked = true; }
    });
    session.subscribe(state => { seen = state.models[0].identity; });
    session.refreshNetwork();
    expect(blocked).toBe(true);
    expect(seen).toBe(CANONICAL_CHAT_MODELS[0].identity);
    await session.close();
  });

  it('invalidates late discovery and rejects new operations once close begins', async () => {
    let resolve;
    const peers = { discover: () => new Promise(done => { resolve = done; }) };
    const swarm = { connect: vi.fn(), share: vi.fn() };
    const session = createChatSession({ storage: null, service: createChatTestService(), peers, swarm });
    const pending = session.discoverPeers();
    await session.close();
    resolve([{ ...CANONICAL_CHAT_MODELS[0], id: 'late-model' }]);
    await pending;
    expect(session.getState().models.some(model => model.id === 'late-model')).toBe(false);
    await expect(session.connect()).rejects.toThrow('closed');
    await expect(session.setSharing(true, CANONICAL_CHAT_MODELS[0].id, true)).rejects.toThrow('closed');
    expect(swarm.connect).not.toHaveBeenCalled();
    expect(swarm.share).not.toHaveBeenCalled();
  });
});

it('keeps an owned execution slot until close settles and makes shutdown single-flight', async () => {
  let finish;
  const service = createChatTestService();
  const open = service.open;
  service.open = async (...args) => {
    const resident = await open(...args);
    resident.stream = async function* () {
      await new Promise(resolve => { finish = resolve; });
      yield { type: 'text-delta', text: 'Late answer' };
    };
    return resident;
  };
  const session = createChatSession({ storage: null, service });
  const id = session.createThread({ sharingScope: 'local' });
  const response = session.send(id, 'Wait for settlement');
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  const closed = session.close();
  expect(session.close()).toBe(closed);
  expect(() => session.send(id, 'Must not start')).toThrow('closed');
  let settled = false;
  closed.then(() => { settled = true; });
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(service.closed).toHaveLength(0);
  finish();
  await closed;
  expect((await response).status).toBe('cancelled');
  expect(service.closed).toHaveLength(1);
  expect(session.getState().runningIds).toEqual([]);
});

it('does not advertise a different artifact with the same model name as loading', async () => {
  const model = CANONICAL_CHAT_MODELS[0];
  const swarm = { getState: () => ({ consumer: { peers: [{
    peerId: 'wrong-artifact', model: model.id, modelIdentity: 'sha256:' + 'f'.repeat(64), readiness: 'loading'
  }] } }) };
  const session = createChatSession({ storage: null, service: createChatTestService(), swarm });
  expect(session.getState().models.find(item => item.id === model.id).availability).toBe('unavailable');
  await session.close();
});

it('forwards each workspace transition once and releases subscriptions once', async () => {
  const unsubscribe = vi.fn();
  const partitions = { getModels: () => [], subscribe: () => unsubscribe };
  const session = createChatSession({ storage: null, service: createChatTestService(), partitions });
  const listener = vi.fn();
  session.subscribe(listener);
  listener.mockClear();
  session.createThread();
  expect(listener).toHaveBeenCalledOnce();
  listener.mockClear();
  session.select(null);
  expect(listener).toHaveBeenCalledOnce();
  await Promise.all([session.close(), session.close()]);
  expect(unsubscribe).toHaveBeenCalledOnce();
  listener.mockClear();
  session.refreshNetwork();
  expect(listener).not.toHaveBeenCalled();
});

it('closing one host preserves another host queued on the same borrowed scheduler', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let markFirstRunning;
  const firstRunning = new Promise(resolve => { markFirstRunning = resolve; });
  const closeResident = vi.fn();
  const scheduler = createChatScheduler({ observe: () => {}, open: async () => ({
    reset() {}, setAdapters() {}, close: closeResident,
    async run(request) {
      if (request.participantId === 'first-owner') {
        markFirstRunning();
        await gate;
      }
      return { model: request.model.id, modelIdentity: request.model.identity, adapterIdentities: [], content: request.participantId };
    }
  }) });
  const first = createChatSession({ storage: null, scheduler, participantId: 'first-owner' });
  const second = createChatSession({ storage: null, scheduler, participantId: 'second-owner' });
  const a = first.createThread({ sharingScope: 'local' }), b = second.createThread({ sharingScope: 'local' });
  const cancelled = first.send(a, 'Stop this owner');
  try {
    await firstRunning;
    const completed = second.send(b, 'Preserve this owner');
    await vi.waitFor(() => {
      expect(first.getState().activeThread.attempts[0].status).toBe('executing');
      expect(scheduler.getState().queued).toBe(1);
    });
    const closing = first.close();
    expect(scheduler.getState().queued).toBe(1);
    release();
    await closing;
    expect((await cancelled).status).toBe('cancelled');
    expect((await completed).status).toBe('completed');
    expect(second.getState().activeThread.messages.at(-1).content).toBe('second-owner');
    expect(scheduler.getState().closed).toBe(false);
    expect(closeResident).not.toHaveBeenCalled();
  } finally {
    release();
    await Promise.all([first.close(), second.close()]);
    await scheduler.close();
  }
  expect(closeResident).toHaveBeenCalledOnce();
});

it('does not let a borrowed contribution port mutate retained model descriptions', async () => {
  const model = { ...CANONICAL_CHAT_MODELS[1], availableAdapters: [{ id: 'adapter', name: 'Original',
    identity: 'sha256:' + 'a'.repeat(64), baseModelIdentity: CANONICAL_CHAT_MODELS[1].identity }] };
  const swarm = { shareFiles: async catalog => { catalog.availableAdapters[0].name = 'Changed by port'; } };
  const session = createChatSession({ storage: null, service: createChatTestService(), models: [model], swarm });
  await session.setFileSharing(true, model.id, true);
  expect(session.getState().models[0].availableAdapters[0].name).toBe('Original');
  await session.close();
});

it('reviews each Inkling model file once and refuses conflicting catalog and manifest descriptors', async () => {
  const { readFile } = await import('node:fs/promises');
  const model = CANONICAL_CHAT_MODELS.find(candidate => candidate.id === 'inkling-2-mini-text-bf16-af32');
  const descriptor = model.source.files.find(row => row.role === 'model-manifest');
  const bytes = await readFile(new URL('../../shared' + descriptor.url, import.meta.url));
  const previous = globalThis.fetch;
  const fetcher = vi.fn(async () => new Response(bytes));
  globalThis.fetch = fetcher;
  try {
    const review = async change => {
      const copy = structuredClone(model);
      const shard = copy.source.files.find(row => row.role === 'model-shard');
      Object.assign(shard, change);
      const session = createChatSession({ storage: null, service: createChatTestService(), models: [copy] });
      try { return await session.getModelDownload(copy.id); } finally { await session.close(); }
    };
    expect(await review({})).toMatchObject({ sizeBytes: 18896877559, downloadLimitBytes: 36 * 1024 ** 3 });
    for (const change of [{ sizeBytes: 1 }, { hash: 'a'.repeat(64) }, { hashAlgorithm: 'sha256' }]) {
      await expect(review(change)).rejects.toThrow('Conflicting model file descriptors');
    }
    expect(fetcher.mock.calls.some(([input]) => String(input).endsWith('.bin'))).toBe(false);
  } finally { globalThis.fetch = previous; }
});

it.each([undefined, '/config/model-manifests/pinned.json'])('verifies download metadata at its pinned URL (%s) without execution', async url => {
  const originalFetch = globalThis.fetch;
  const bytes = new TextEncoder().encode(JSON.stringify({ modelId: CANONICAL_CHAT_MODELS[0].id, shards: [{ size: 200 }, { size: 300 }] }));
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
  const model = structuredClone(CANONICAL_CHAT_MODELS[0]);
  model.identity = 'sha256:' + hash;
  model.source.files = [{ role: 'model-manifest', path: 'manifest.json', sizeBytes: bytes.length, url },
    { role: 'tokenizer', path: 'tokenizer.json', sizeBytes: 100 },
    { role: 'model-piece-index', path: 'pieces.json', sizeBytes: 50 }];
  const service = createChatTestService(), session = createChatSession({ storage: null, service, models: [model] });
  const fetcher = vi.fn(async () => new Response(bytes));
  globalThis.fetch = fetcher;
  try {
    expect(await session.getModelDownload(model.id)).toMatchObject({ identity: model.identity, sizeBytes: 650 + bytes.length });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toBe((url ? new URL(url, location.href) : new URL('manifest.json', model.source.baseUrl)).href);
    expect(service.calls).toHaveLength(0);
    const corrupt = bytes.slice(); corrupt[0] = 32;
    fetcher.mockImplementation(async () => new Response(corrupt));
    await expect(session.getModelDownload(model.id)).rejects.toThrow('identity mismatch');
    fetcher.mockImplementation(async () => new Response(bytes.slice(1)));
    await expect(session.getModelDownload(model.id)).rejects.toThrow('size mismatch');
    fetcher.mockImplementation(async () => new Response('', { status: 503 }));
    await expect(session.getModelDownload(model.id)).rejects.toThrow('Could not check');
    expect(service.calls).toHaveLength(0);
  } finally { globalThis.fetch = originalFetch; await session.close(); }
});


it('passes the host-resolved pinned source into local execution and refuses resolution failures', async () => {
  const model = CANONICAL_CHAT_MODELS[0], source = { manifestHash: model.identity, manifest: { modelId: model.id } };
  const service = createChatTestService(), open = service.open;
  service.open = vi.fn(options => open({ ...options, source: options.source.manifest.modelId }));
  const resolveLocalSource = vi.fn(async () => source);
  const session = createChatSession({ storage: null, service, resolveLocalSource });
  await session.prepareLocalModel(model.id);
  expect(resolveLocalSource).toHaveBeenCalledWith(expect.objectContaining({ identity: model.identity }),
    expect.objectContaining({ signal: expect.any(AbortSignal), onProgress: expect.any(Function) }));
  expect(service.open).toHaveBeenCalledWith(expect.objectContaining({ source }));
  await session.close();
  service.open.mockClear();
  const refused = createChatSession({ storage: null, service, resolveLocalSource: async () => { throw Error('Pinned artifact failed verification'); } });
  await expect(refused.prepareLocalModel(model.id)).rejects.toThrow('failed verification');
  expect(service.open).not.toHaveBeenCalled();
  await refused.close();
});


it('uses another tab’s cached model locally without marking it GPU-ready or asking for remote permission', async () => {
  const service = createChatTestService(), session = createChatSession({ storage: null, service });
  const model = CANONICAL_CHAT_MODELS[0];
  session.setCachedModels([{ id: model.id, identity: 'wrong' }]);
  expect(session.getState().models.find(row => row.id === model.id).availability).toBe('unavailable');
  session.setCachedModels([model]);
  expect(session.getState().defaultModel).toMatchObject({ id: model.id, availability: 'cached', localCached: true });
  expect(session.getState().localModel).toBeNull();
  const thread = session.createThread({ model, sharingScope: 'local' });
  expect((await session.send(thread, 'hello')).status).toBe('completed');
  expect(service.calls).toHaveLength(1);
  await session.close();
});

it('persists measured local timing with the completed attempt through reload', async () => {
  const store = memoryStorage();
  const timing = { totalMs: 500, generatedTokenCount: 10, prefillMs: 100, decodeMs: 400, firstTokenMs: 120 };
  const session = createChatSession({ storage: store, service: createChatTestService(), scheduler: {
    getState: () => ({}),
    schedule: async request => ({ model: request.model.id, modelIdentity: request.model.identity,
      adapterIdentities: [], content: 'Answer', timing })
  } });
  const id = session.createThread({ sharingScope: 'local' });
  expect((await session.send(id, 'Question')).status).toBe('completed');
  expect(session.getState().activeThread.attempts.at(-1).execution.timing).toEqual(timing);
  await session.close();
  const restored = createChatSession({ storage: store, service: createChatTestService() });
  restored.restoreThread(id);
  expect(restored.getState().activeThread.attempts.at(-1).execution.timing).toEqual(timing);
  await restored.close();
});

it('does not fall back to a cached model when Network has no capacity', async () => {
  const service = createChatTestService(), swarm = { getState: () => ({ consumer: { peers: [] } }),
    connect: async () => {}, hasProvider: () => false,
    generate: vi.fn(async () => { throw Error('No network capacity'); }) };
  const session = createChatSession({ storage: null, service, swarm });
  session.setCachedModels(CANONICAL_CHAT_MODELS);
  const id = session.createThread({ executionLocation: 'network', privacy: networkPolicy });
  const attempt = await session.send(id, 'Do not run locally');
  expect(attempt).toMatchObject({ status: 'failed', error: 'No network capacity' });
  expect(service.calls).toHaveLength(0);
  await session.close();
});

it('resolves an implicit empty thread after discovery and reload, preserving explicit choices', async () => {
  const store = memoryStorage(), service = createChatTestService(); let peers = [];
  const swarm = { getState: () => ({ consumer: { peers } }) };
  const session = createChatSession({ storage: store, service, swarm });
  const implicit = session.createThread(), initial = session.getState().activeThread.model;
  const explicit = session.createThread({ model: initial });
  session.saveDraft(implicit, { text: 'Keep my draft', files: [] });
  await session.close();
  const restored = createChatSession({ storage: store, service, swarm });
  const ready = CANONICAL_CHAT_MODELS.find(model => model.id !== initial.id);
  peers = [{ peerId: 'ready-peer', model: ready.id, modelIdentity: ready.identity, readiness: 'ready', hasInference: true, availableSlots: 1,
    identityProtocol: 1, admissionProtocol: 2 }];
  restored.refreshNetwork();
  await vi.waitFor(() => expect(restored.getState().threads.find(t => t.id === implicit).model.id).toBe(ready.id));
  expect(restored.getState().threads.find(t => t.id === explicit).model.id).toBe(initial.id);
  expect(restored.getDraft(implicit).text).toBe('Keep my draft');
  expect(service.calls).toHaveLength(0); await restored.close();
});


it('defaults to an available adapter variant when no base model is ready', () => {
  const base = { ...CANONICAL_CHAT_MODELS[0], availability: 'unavailable', networkAvailability: 'unavailable' };
  const adapted = { ...base, selectionId: base.id + '/adapter', adapters: [{ identity: 'sha256:' + 'a'.repeat(64) }], availability: 'ready', networkAvailability: 'ready' };
  expect(selectAvailableChatModel([base, adapted], [base.id], 'network')).toBe(adapted);
  const readyBase = { ...base, availability: 'ready', networkAvailability: 'ready' };
  expect(selectAvailableChatModel([adapted, readyBase], [base.id], 'network')).toBe(readyBase);
  expect(selectAvailableChatModel([base, adapted], [base.id], 'local')).toBeNull();
});


it('keeps unused automatic choices following ready capacity until explicitly confirmed', async () => {
  let peers = []; const swarm = { getState: () => ({ consumer: { peers } }) };
  const session = createChatSession({ storage: null, service: createChatTestService(), swarm });
  session.createThread(); const initial = session.getState().activeThread.model;
  const peer = model => ({ peerId: model.id, model: model.id, modelIdentity: model.identity, readiness: 'ready', hasInference: true, availableSlots: 1,
    identityProtocol: 1, admissionProtocol: 2 });
  peers = [peer(initial)]; session.refreshNetwork();
  expect(session.getState().activeThread.automaticModel).toBe(true);
  const next = CANONICAL_CHAT_MODELS.find(model => model.id !== initial.id);
  peers = [peer(next)]; session.refreshNetwork();
  await vi.waitFor(() => expect(session.getState().activeThread.model.id).toBe(next.id));
  await session.setExecutionLocation(session.getState().selectedId, 'auto');
  peers = [peer(initial)]; session.refreshNetwork();
  expect(session.getState().activeThread.automaticModel).toBe(false);
  expect(session.getState().activeThread.model.id).toBe(next.id);
  await session.close();
});


it('does not advertise or default to shared capacity that the history contract cannot admit', async () => {
  const model = CANONICAL_CHAT_MODELS[1];
  const session = createChatSession({ storage: null, service: createChatTestService(), models: [model],
    canonicalHistory: { load: () => null, save: () => {}, close: () => {}, supportsWholeModel: false },
    swarm: { getState: () => ({ consumer: { peers: [{ peerId: 'ready-but-ineligible', model: model.id,
      modelIdentity: model.identity, readiness: 'ready', hasInference: true, availableSlots: 1 }] } }) } });
  try {
    const state = session.getState();
    expect(state.models[0]).toMatchObject({ availability: 'unavailable', networkAvailability: 'unavailable', localReady: false });
    expect(state.defaultModels.auto).toBeNull(); expect(state.defaultModels.network).toBeNull();
  } finally { await session.close(); }
});


it('prefers ready shared models over locally ready or cached defaults, respecting local-only', () => {
  const local = { ...CANONICAL_CHAT_MODELS[0], localReady: true, availability: 'ready', networkAvailability: 'unavailable' };
  const shared = { ...CANONICAL_CHAT_MODELS[1], availability: 'ready', networkAvailability: 'ready' };
  expect(selectAvailableChatModel([local, shared], [local.id, shared.id])).toBe(shared);
  expect(selectAvailableChatModel([local, shared], [local.id, shared.id], 'local')).toBe(local);
});

it('bounds stalled discovery and starts a new healthy observation window after recovery and manual retry', async () => {
  vi.useFakeTimers();
  const network = { connecting: true, introductionState: 'connecting', consumer: { connectionState: 'connected', peers: [] } };
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(),
    swarm: { getState: () => network, connect: async () => {} } });
  try {
    const phase = () => session.getState().discoveryPhase;
    expect(phase()).toBe('searching');
    vi.advanceTimersByTime(8000);
    expect(phase()).toBe('interrupted');
    network.introductionState = 'connected';
    expect(phase()).toBe('searching');
    vi.advanceTimersByTime(8000);
    expect(phase()).toBe('observed');
    network.connectionFailure = { peerId: 'one-peer', message: 'peer refused' };
    expect(phase()).toBe('observed');
    network.introductionState = 'retrying';
    expect(phase()).toBe('interrupted');
    network.introductionState = 'connected';
    expect(phase()).toBe('searching');
    vi.advanceTimersByTime(7000);
    await session.connect();
    vi.advanceTimersByTime(1000);
    expect(phase()).toBe('searching');
    vi.advanceTimersByTime(7000);
    expect(phase()).toBe('observed');
    network.paused = true;
    expect(phase()).toBe('paused');
  } finally { await session.close(); vi.useRealTimers(); }
});

it('settles discovery on the first served-model advertisement instead of waiting out the window, within the same bound', async () => {
  vi.useFakeTimers();
  const model = CANONICAL_CHAT_MODELS[1];
  const served = { peerId: 'served', model: model.id, modelIdentity: model.identity, readiness: 'ready', hasInference: true,
    availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 };
  const link = (id, phase, channelState) => ({ id, phase, channelState, iceState: channelState === 'open' ? 'connected' : 'checking' });
  const network = { introductionState: 'connected', connections: [], consumer: { connectionState: 'connected', peers: [] } };
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model],
    swarm: { getState: () => network, connect: async () => {} } });
  try {
    const phase = () => session.getState().discoveryPhase;
    expect(phase()).toBe('searching');
    // An open channel without a model advertisement, or an advertisement without an open channel, is not evidence.
    network.connections = [link('served', 'connected', 'open')];
    vi.advanceTimersByTime(1000);
    expect(phase()).toBe('searching');
    network.consumer.peers = [served]; network.connections = [link('served', 'negotiating', 'connecting')];
    expect(phase()).toBe('searching');
    // Both: settled at 1.5 s, not after the 8 s window.
    vi.advanceTimersByTime(500);
    network.connections = [link('served', 'connected', 'open')];
    expect(session.getState().models[0].networkAvailability).toBe('ready');
    expect(phase()).toBe('observed');
    // The only advertisement goes away inside the window: absence is not known yet, so it searches until the bound.
    network.consumer.peers = [];
    expect(phase()).toBe('searching');
    vi.advanceTimersByTime(6500);
    expect(phase()).toBe('observed');
    // Without signaling, an advertisement does not end an interruption.
    network.consumer.peers = [served]; network.introductionState = 'retrying';
    expect(phase()).toBe('interrupted');
  } finally { await session.close(); vi.useRealTimers(); }
});

it('settles discovery only on a model the automatic first-visit path accepts, not on a private-pool model', async () => {
  vi.useFakeTimers();
  const model = CANONICAL_CHAT_MODELS[1];
  // A private pool's model is listed ready as soon as the pool's state loads; it is not a public computer.
  const pool = { ...model, selectionId: 'private:me:' + model.id, fleet: { poolIdentity: 'pool', requester: { participantId: 'me' } },
    availability: 'ready', networkAvailability: 'ready', localReady: false, localCached: false, providerIds: [] };
  const served = { peerId: 'served', model: model.id, modelIdentity: model.identity, readiness: 'ready', hasInference: true,
    availableSlots: 1, identityProtocol: 1, admissionProtocol: 2 };
  const network = { introductionState: 'connected', connections: [], consumer: { connectionState: 'connected', peers: [] } };
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model],
    privateComputers: { models: () => [pool], state: () => ({}), close() {} }, fleetAccount: { close() {} },
    swarm: { getState: () => network, connect: async () => {} } });
  try {
    const phase = () => session.getState().discoveryPhase;
    expect(session.getState().models.map(item => item.selectionId || item.id)).toContain(pool.selectionId);
    vi.advanceTimersByTime(1000);
    expect(phase()).toBe('searching');
    expect(servesPublicAnswers(pool)).toBe(false);
    expect(servesPublicAnswers({ ...model, networkAvailability: 'ready', partition: { planId: 'p' } })).toBe(false);
    // A public computer serving a whole model is the evidence.
    network.consumer.peers = [served];
    network.connections = [{ id: 'served', phase: 'connected', channelState: 'open', iceState: 'connected' }];
    expect(phase()).toBe('observed');
  } finally { await session.close(); vi.useRealTimers(); }
});

it('tells the screens who offers files and how ready each is, without copying every file hash', () => {
  const offer = Object.freeze({ kind: 'weight-supply', connectionId: 'peer-1', readiness: 'ready', paused: false,
    scope: Object.freeze({ modelIdentities: [], pieceIndexDigests: [], maxStorageBytes: null, files: Object.freeze([{ hash: 'a'.repeat(64), hashAlgorithm: 'sha256', sizeBytes: 5 }]) }) });
  const fileState = { sharing: true, offers: [offer] };
  const session = createChatSession({ storage: null, models: [], swarm: { getState: () => ({ consumer: { peers: [] } }), getFileState: () => fileState } });
  const { files } = session.getState().network;
  expect(files.sharing).toBe(true);
  expect(files.offers).toEqual([{ ...offer, scope: { ...offer.scope, files: [] } }]);
  // The exchange's own record is untouched: peers are still matched by its files.
  expect(fileState.offers[0].scope.files).toHaveLength(1);
});
