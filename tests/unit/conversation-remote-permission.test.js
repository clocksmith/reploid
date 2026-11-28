// The one-time remote contributor permission through the shipped host session, workspace, conversation view
// and settings. Only the ordered route's execution is injected: it builds the real ordered disclosure
// (partition-grants.js) and records what would leave the device. Presentation and authorization, not inference.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CANONICAL_CHAT_MODELS, createChatSession } from '../../apps/poolday/host/chat-session.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { remotePermissionWording } from '../../apps/poolday/ui/pool-home/remote-permission.js';
import { orderedPartitionDisclosure } from '../../packages/reploid/src/mesh/partitions/partition-grants.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';

const OPEN_POLICY = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });

// Public partition routes need an owner-reviewed release (apps/poolday/config/partition-releases.json, empty when
// checked in; docs/partition-releases.md). The injected ordered route is approved so the host offers and admits it.
const releases = vi.hoisted(() => []);
vi.mock('../../apps/poolday/config/partition-releases.json', () => ({ default: { approvals: releases } }));

const peer = c => 'peer:' + c.repeat(24), digest = c => 'sha256:' + c.repeat(64);
const REQUESTER = peer('d'), STAGES = [peer('0'), peer('1'), peer('2')];
const route = { schema: 'reploid.partition-route/v1', modelId: 'ordered', modelIdentity: digest('a'), planId: digest('b'),
  activation: { schema: 'doppler.activation-tensor/v1', dtype: 'f32', hiddenSize: 8, precision: 'f32', components: 1, elementStrideBytes: 4 },
  stages: STAGES.map((participantId, index) => ({ index, participantId, transportId: `transport-${index}`, residentId: `resident-${index}`, executionId: `execution-${index}` })) };
const model = { id: 'ordered', name: 'Ordered model', identity: route.modelIdentity, provider: 'doppler', availability: 'ready', adapters: [],
  selectionId: 'ordered/partition/' + route.planId,
  partition: { schema: 'reploid.partition-selection/v2', planId: route.planId, coordinatorId: STAGES[0], route } };
releases.push({ modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], partition: model.partition,
  evidence: 'test-fixture://conversation-remote-permission' });
/** Injected ordered execution: the workspace decides first; only then is the disclosure recorded. */
function orderedRoute({ hold = null } = {}) {
  const disclosed = [];
  return { disclosed, getModels: () => [structuredClone(model)], subscribe: () => () => {},
    async generate(request, controls) {
      const { threadId, attemptId } = request;
      const identity = { schema: 'reploid.partition-attempt/v2', route, requesterId: REQUESTER, threadId, attemptId, placementGeneration: 0 };
      const disclosure = orderedPartitionDisclosure(identity);
      const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: STAGES, route }));
      const approved = await controls.requestApproval({ privacyBinding, id: 'preview-' + attemptId, threadId, attemptId, operation: 'generate-partition',
        peerId: STAGES[0], recipientIdentity: STAGES[0], ...structuredClone(model.partition), modelId: model.id,
        modelIdentity: model.identity, adapterIdentities: [], disclosure, expiresAt: Date.now() + 60000,
        input: { messages: structuredClone(request.messages), recipients: [...new Set([...disclosure.tokenRecipients, ...disclosure.outputRecipients])] } });
      if (approved !== true) throw Error('Ordered disclosure declined or expired');
      disclosed.push(structuredClone(request.messages));
      controls.onState({ threadId, attemptId, status: 'executing', execution: { placement: 'ordered-layer-partition', identity } });
      if (hold) await hold(request);
      controls.onDelta({ threadId, attemptId, sequence: 0, text: 'Answer' });
      return { threadId, attemptId, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'Answer',
        execution: { schema: 'reploid.mesh.partition-summary/v2', identity, stopReason: 'eos-token' } };
    } };
}
const memory = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) }; };

const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); document.body.replaceChildren(); });
function openSession({ storage = memory(), partitions = orderedRoute(), ...options } = {}) {
  const session = createChatSession({ storage, service: createChatTestService(), partitions, requesterIdentity: () => REQUESTER, ...options });
  cleanups.push(() => session.close());
  return { session, partitions, storage };
}
// The conversation controller the React composer renders (host/decisions/conversation-controller.js). The Settings
// switch "Allow network answers" calls setRemoteAnswersEnabled; `toggle` presses it.
function mount(session) {
  const view = openConversation(session); cleanups.push(async () => view.dispose());
  return { ...view,
    permission: () => view.snapshot().remotePermission,
    error: () => view.composer().error,
    toggle: () => session.setRemoteAnswersEnabled(!session.getState().remoteAnswersEnabled),
    submit: text => view.send(text) };
}
const lastAttempt = session => session.getState().activeThread?.attempts.at(-1);
const completed = (session, count) => vi.waitFor(() => {
  const attempts = session.getState().threads.flatMap(thread => thread.attempts);
  expect(attempts.filter(attempt => attempt.status === 'completed')).toHaveLength(count); return attempts;
});

describe('Contributor execution without permission popups', () => {
  it('defaults on, records authorization only on Send, and does not ask again for the answer', async () => {
    const { session, partitions } = openSession({}), view = mount(session);
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    expect(session.getState().remoteAnswersEnabled).toBe(true);
    expect(session.getState().remoteAnswersEnabled).toBe(true);
    expect(session.getState().remotePermissions).toEqual([]);
    expect(partitions.disclosed).toEqual([]);
    session.select(thread);
    expect(session.getState().remotePermissions).toEqual([]);
    view.submit('Answer using the network');
    const [attempt] = await completed(session, 1);
    expect(view.permission()).toBeNull();
    const [permission] = session.getState().remotePermissions;
    expect(permission.wording.id).toBe('reploid.remote-contributor-setting');
    expect(attempt.authorization).toMatchObject({ permissionId: permission.id, recipients: STAGES });
    expect(partitions.disclosed[0].at(-1).content).toBe('Answer using the network');
  });

  it('persists an explicit off choice before any use, and on restores prompt-free network answers', async () => {
    const first = openSession({}), view = mount(first.session);
    view.toggle();
    await vi.waitFor(() => expect(first.session.getState().remoteAnswersEnabled).toBe(false));
    const second = openSession({ storage: first.storage }), again = mount(second.session);
    expect(second.session.getState().remoteAnswersEnabled).toBe(false);
    second.session.createThread({ model, privacy: OPEN_POLICY }); again.submit('Ask first');
    await vi.waitFor(() => expect(again.permission()).not.toBeNull());
    expect(second.partitions.disclosed).toEqual([]);
    expect(again.permission().recipient).toBe(STAGES.join(', '));
    again.controller.allowRemote(again.permission().key);
    await completed(second.session, 1);
    expect(lastAttempt(second.session).authorization).toMatchObject({ kind: 'once', recipients: STAGES });
    expect(second.session.getState().remoteAnswersEnabled).toBe(false);
    expect(second.session.getState().remotePermissions).toEqual([]);
    again.submit('Ask again');
    await vi.waitFor(() => expect(again.permission()).not.toBeNull());
    expect(second.partitions.disclosed).toHaveLength(1);
    again.controller.declineRemote(again.permission().key);
    await vi.waitFor(() => expect(lastAttempt(second.session).status).toBe('cancelled'));
    again.toggle();
    await vi.waitFor(() => expect(second.session.getState().remoteAnswersEnabled).toBe(true));
    again.submit('Allowed now'); await completed(second.session, 2);
    expect(again.permission()).toBeNull();
  });

  it('reads an opt-out written by another tab before an automatic Send and preserves decisions for both networks', () => {
    const storage = memory();
    let room = 'home';
    const swarm = { getNetworkId: () => room, getState: () => ({}) };
    const first = openSession({ storage, swarm }), second = openSession({ storage, swarm });
    second.session.setRemoteAnswersEnabled(false);
    const thread = first.session.createThread({ model, privacy: OPEN_POLICY });
    expect(() => first.session.send(thread, 'Private question')).toThrow('Network answers are off');
    expect(first.partitions.disclosed).toEqual([]);
    room = 'studio';
    expect(first.session.getState().remoteAnswersEnabled).toBe(true);
    first.session.setRemoteAnswersEnabled(true);
    room = 'home';
    expect(second.session.getState().remoteAnswersEnabled).toBe(false);
    expect(first.session.getState().remoteAnswersEnabled).toBe(false);
  });

  it('holds the network from Send through the first verified peer preview', async () => {
    let room = 'before';
    const partitions = orderedRoute();
    const generate = partitions.generate.bind(partitions);
    partitions.generate = (...args) => { room = 'after'; return generate(...args); };
    const { session } = openSession({ partitions, swarm: { getState: () => ({}), getNetworkId: () => room } });
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    const outcome = await session.send(thread, 'Only on my original network');
    expect(partitions.disclosed).toEqual([]);
    expect(outcome.status).toBe('failed');
    expect(session.getState().remotePermissions.map(grant => grant.networkId)).not.toContain('after');
  });

  it('rechecks the network after saving permission and before releasing the prompt', async () => {
    let room = 'first';
    const disk = memory();
    const storage = { ...disk, setItem(key, value) {
      disk.setItem(key, value);
      if (key === 'reploid.chat-workspace:v1' && JSON.parse(value).threads[0]?.attempts.at(-1)?.authorization) room = 'next';
    } };
    const { session, partitions } = openSession({ storage, swarm: { getState: () => ({}), getNetworkId: () => room } });
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    expect((await session.send(thread, 'Initial network only')).status).toBe('failed');
    expect(partitions.disclosed).toEqual([]);
  });

  it('keeps a reviewed send pending when standing permission turns on before the peer is ready', async () => {
    const partitions = orderedRoute();
    const generate = partitions.generate.bind(partitions);
    const { session } = openSession({ partitions });
    partitions.generate = (...args) => { session.setRemoteAnswersEnabled(true); return generate(...args); };
    session.setRemoteAnswersEnabled(false);
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    const answer = session.send(thread, 'Ask before sending', [], { askBeforeRemote: true });
    await vi.waitFor(() => expect(lastAttempt(session)?.status).toBe('approval'));
    const { id, approval } = lastAttempt(session);
    const wording = remotePermissionWording(approval.permissionNeed);
    await session.grantRemotePermission(approval.permissionNeed, { wording });
    expect(partitions.disclosed).toEqual([]);
    expect(lastAttempt(session)?.status).toBe('approval');
    await session.approveRemoteOnce(thread, id, approval.id, { id: 'reploid.remote-answer-once', version: '1', text: 'Allow once' });
    expect(await answer).toMatchObject({ status: 'completed', authorization: { kind: 'once' } });
  });

  it('cannot release a pending one-time preview after its expiry', async () => {
    let stamp = Date.now();
    const { session, partitions } = openSession({ now: () => stamp });
    session.setRemoteAnswersEnabled(false);
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    const answer = session.send(thread, 'Wait for me', [], { askBeforeRemote: true });
    await vi.waitFor(() => expect(lastAttempt(session)?.status).toBe('approval'));
    const { id, approval } = lastAttempt(session);
    stamp = approval.expiresAt;
    await session.approveRemoteOnce(thread, id, approval.id, { id: 'reploid.remote-answer-once', version: '1', text: 'Allow once' });
    expect((await answer).status).toBe('failed');
    expect(partitions.disclosed).toEqual([]);
  });

  it('rejects a displayed one-time approval after a network switch', async () => {
    let room = 'a';
    const { session, partitions } = openSession({ swarm: { getState: () => ({}), getNetworkId: () => room } });
    session.setRemoteAnswersEnabled(false);
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    const completion = session.send(thread, 'Room a only', [], { askBeforeRemote: true });
    await vi.waitFor(() => expect(lastAttempt(session).status).toBe('approval'));
    const { id, approval } = lastAttempt(session);
    room = 'b';
    expect(() => session.approveRemoteOnce(thread, id, approval.id, remotePermissionWording(approval.permissionNeed))).toThrow('network changed');
    expect(partitions.disclosed).toEqual([]);
    session.cancel(thread); await completion;
  });

  it('preserves legacy Turn off records when no new preference has been stored', async () => {
    const first = openSession({});
    const thread = first.session.createThread({ model, privacy: OPEN_POLICY });
    await first.session.send(thread, 'First');
    first.session.revokeRemotePermission(first.session.getState().remotePermissions[0].id);
    first.storage.setItem('reploid.remote-access:v1', '{}');
    const second = openSession({ storage: first.storage });
    expect(second.session.getState().remoteAnswersEnabled).toBe(false);
    expect(second.session.remotePermissionNeeded({ model })).not.toBeNull();
  });

  it('sends nothing if the default permission cannot be persisted', () => {
    const storage = memory(), write = storage.setItem;
    storage.setItem = (key, value) => { if (key === 'reploid.remote-permissions:v1') throw new Error('Storage unavailable'); write(key, value); };
    const { session, partitions } = openSession({ storage });
    const thread = session.createThread({ model, privacy: OPEN_POLICY });
    expect(() => session.send(thread, 'Do not leak')).toThrow('Storage unavailable');
    expect(partitions.disclosed).toEqual([]);
    expect(session.getState().remotePermissions).toEqual([]);
  });

  it('sends follow-ups and restored conversations directly, preserving exact recipients', async () => {
    const { session, partitions, storage } = openSession(), view = mount(session);
    session.createThread({ model, privacy: OPEN_POLICY }); view.submit('Summarize my notes');
    const [first] = await completed(session, 1);
    const [permission] = session.getState().remotePermissions;
    expect(first.authorization).toMatchObject({ permissionId: permission.id, recipients: STAGES, route });
    const statuses = []; session.subscribe(state => statuses.push(state.activeThread?.attempts.at(-1)?.status));
    view.submit('Shorter please'); await completed(session, 2);
    expect(statuses).not.toContain('approval'); expect(partitions.disclosed[1].filter(message => message.role !== 'system')).toEqual([
      { role: 'user', content: 'Summarize my notes' }, { role: 'assistant', content: 'Answer' }, { role: 'user', content: 'Shorter please' }
    ]);
    const reloaded = openSession({ storage, partitions }), again = mount(reloaded.session);
    again.submit('After reload'); await completed(reloaded.session, 3);
    expect(partitions.disclosed.at(-1).at(-1).content).toBe('After reload');
    expect(again.permission()).toBeNull();
  });

  it('binds a new network on Send without reusing another network record or asking', async () => {
    const storage = memory(), partitions = orderedRoute();
    const first = openSession({ storage, partitions, swarm: { getNetworkId: () => 'room-a', getState: () => ({}) } });
    const id = first.session.createThread({ model, privacy: OPEN_POLICY }); await first.session.send(id, 'Room A');
    const second = openSession({ storage, partitions, swarm: { getNetworkId: () => 'room-b', getState: () => ({}) } });
    const view = mount(second.session); second.session.createThread({ model, privacy: OPEN_POLICY }); view.submit('Room B');
    await completed(second.session, 2);
    expect(second.session.getState().remotePermissions.map(p => p.networkId)).toEqual(['room-a', 'room-b']);
    expect(view.permission()).toBeNull();
  });

  it('turning network answers off blocks new work inline and preserves already admitted work', async () => {
    let release; const gate = new Promise(resolve => { release = resolve; });
    const partitions = orderedRoute({ hold: () => gate });
    const { session } = openSession({ partitions }), view = mount(session);
    session.createThread({ model, privacy: OPEN_POLICY }); view.submit('Long answer');
    await vi.waitFor(() => expect(partitions.disclosed).toHaveLength(1));
    view.toggle();
    await vi.waitFor(() => expect(session.getState().remoteAnswersEnabled).toBe(false));
    expect(lastAttempt(session).status).toBe('executing');
    release(); await completed(session, 1);
    view.submit('Next question');
    await vi.waitFor(() => expect(view.permission()).not.toBeNull());
    expect(partitions.disclosed).toHaveLength(1);
    view.controller.declineRemote(view.permission().key);
  });

  it('host callers also fail immediately when off instead of waiting for a hidden dialog', () => {
    const { session, partitions } = openSession(); session.setRemoteAnswersEnabled(false);
    const id = session.createThread({ model, privacy: OPEN_POLICY });
    expect(() => session.send(id, 'Do not send')).toThrow('Network answers are off');
    expect(partitions.disclosed).toEqual([]); expect(lastAttempt(session)).toBeUndefined();
  });

  it('local execution runs with network answers off and no permission prompt', async () => {
    const { session } = openSession({ partitions: null }), view = mount(session);
    // Send runs here only with a model on this device; jsdom has no WebGPU to prepare one, so it is already stored.
    session.setCachedModels([CANONICAL_CHAT_MODELS[1]]);
    session.setRemoteAnswersEnabled(false); session.createThread({ sharingScope: 'local' });
    view.submit('Stay here');
    await vi.waitFor(() => expect(lastAttempt(session)?.status).toBe('completed'), { timeout: 4000 });
    expect(lastAttempt(session)).toMatchObject({ approval: null, authorization: null, execution: { placement: 'local-webgpu' } });
    expect(view.permission()).toBeNull(); expect(session.getState().remotePermissions).toEqual([]);
  });

  it('reconnects a returning provider by cryptographic identity without re-asking, and requires fresh consent when another machine would receive the prompt', async () => {
    const catalogModel = CANONICAL_CHAT_MODELS[1];
    const providerKeyA = peer('5'), providerKeyB = peer('6');
    let activeProvider = { providerId: 'rtc-conn-1', recipientIdentity: providerKeyA };
    const disclosed = [];
    const swarm = {
      getNetworkId: () => 'public-room',
      getState: () => ({}),
      connect: async () => {},
      hasProvider: () => true,
      async generate(messages, options) {
        const current = { ...activeProvider };
        const request = { model: catalogModel, privacy: options.privacy };
        const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, {
          recipients: [current.recipientIdentity], route: { schema: 'reploid.mesh-route/v1', providerId: current.recipientIdentity,
            offerId: 'whole-model-offer', backend: 'doppler-plaintext/v1' }
        }));
        const approved = await options.approve({
          privacyBinding,
          id: 'preview-' + crypto.randomUUID(),
          providerId: current.providerId,
          recipientIdentity: current.recipientIdentity,
          operation: 'generate',
          disclosure: 'public',
          modelId: catalogModel.id,
          modelIdentity: catalogModel.identity,
          adapterIdentities: [],
          expiresAt: Date.now() + 60000,
          input: { messages: structuredClone(messages), recipients: [current.recipientIdentity] },
        });
        if (approved !== true) throw new Error('Disclosure declined');
        await options.record({ stage: 'approved', providerId: current.providerId });
        disclosed.push({ recipientIdentity: current.recipientIdentity, providerId: current.providerId, messages: structuredClone(messages) });
        const content = `Reply from ${current.recipientIdentity}`;
        options.onPartial?.(content);
        return {
          provider: 'doppler',
          model: catalogModel.id,
          modelIdentity: catalogModel.identity,
          adapterIdentities: [],
          peerId: current.providerId,
          content,
        };
      },
    };
    const { session, storage } = openSession({ partitions: null, swarm });
    const thread = session.createThread({ model: catalogModel, executionLocation: 'network', privacy: OPEN_POLICY });
    await session.send(thread, 'Turn one');
    await completed(session, 1);
    expect(disclosed).toHaveLength(1);
    expect(session.getState().remotePermissions).toHaveLength(1);

    // Same cryptographic identity reconnects with a fresh ephemeral WebRTC socket + reloaded session: zero approval prompt.
    activeProvider = { providerId: 'rtc-conn-2', recipientIdentity: providerKeyA };
    // Reopen under the tab's transactional history. A pending preview lives in its
    // ephemeral projection until the user authorizes this attempt.
    const canonicalHistory = { mode: 'transactional', supportsWholeModel: true,
      load: () => JSON.parse(storage.getItem('reploid.chat-workspace:v1')),
      async save(state) { storage.setItem('reploid.chat-workspace:v1', JSON.stringify(state)); },
      async saveDrafts() {}, async assertCurrentWriter() {}, close() {}, publication: vi.fn(), project: vi.fn() };
    const reloaded = openSession({ storage, partitions: null, swarm, canonicalHistory });
    const view = mount(reloaded.session);
    reloaded.session.select(thread);
    const statuses = [];
    reloaded.session.subscribe(state => statuses.push(state.activeThread?.attempts.at(-1)?.status));
    await reloaded.session.send(thread, 'Turn two after provider reconnect');
    await completed(reloaded.session, 2);
    expect(statuses).not.toContain('approval');
    expect(view.permission()).toBeNull();
    expect(disclosed).toHaveLength(2);
    expect(disclosed[1]).toMatchObject({ recipientIdentity: providerKeyA, providerId: 'rtc-conn-2' });
    expect(reloaded.session.getState().remotePermissions).toHaveLength(1);

    // Another machine (different cryptographic identity) would now receive the user's prompt: fresh consent is required before sending.
    activeProvider = { providerId: 'rtc-conn-3', recipientIdentity: providerKeyB };
    const thirdTurn = reloaded.session.send(thread, 'Turn three with another machine');
    await vi.waitFor(() => expect(lastAttempt(reloaded.session)).toMatchObject({ status: 'approval', ephemeral: true, persistedStatus: 'queued' }));
    expect(disclosed).toHaveLength(2);
    await vi.waitFor(() => expect(view.permission()).not.toBeNull());
    expect(view.permission().recipient).toContain(providerKeyB);
    view.controller.allowRemote(view.permission().key);
    await thirdTurn;
    await completed(reloaded.session, 3);
    expect(view.permission()).toBeNull();
    expect(disclosed).toHaveLength(3);
    expect(disclosed[2].recipientIdentity).toBe(providerKeyB);
    expect(reloaded.session.getState().remotePermissions).toHaveLength(1);
    expect(lastAttempt(reloaded.session).authorization).toMatchObject({ kind: 'once', recipients: [providerKeyB] });
  });
});
