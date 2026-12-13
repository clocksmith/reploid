// A conversation is pinned to the computer its first answer reached (attempt-computer.js conversationPin), the pin is
// saved with the conversation (chat workspace `computerPin`), and every send of it (new message, held send, retry)
// goes only there (chat-session.js sendPins): the mesh refuses any other computer and nothing is sent. Only the
// person's "Ask another computer" moves it, after they approve the new computer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { attemptPin, conversationPin } from '../../apps/poolday/host/decisions/attempt-computer.js';
import { failureLabel } from '../../apps/poolday/ui/pool-home/message-list.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const peer = c => 'peer:' + c.repeat(24);
const PEER_A = peer('5');
const PEER_B = peer('6');
const model = { id: 'single', name: 'Single', provider: 'doppler', identity: 'sha256:' + 'c'.repeat(64), adapters: [] };
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const STORAGE_KEY = 'reploid.chat-workspace:v1';

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** A session over one connected computer at a time (`setPeer`), answering every request it is allowed to take. */
function open({ storage = memoryStorage() } = {}) {
  let connection = 'conn-a', recipient = PEER_A;
  const calls = [];
  const swarm = {
    getState: () => ({ consumer: { peers: [{ peerId: connection, model: model.id, modelIdentity: model.identity, identityProtocol: 1,
      admissionProtocol: 2, readiness: 'ready', hasInference: true, availableSlots: 1 }] } }),
    verifyPeerIdentity: vi.fn(async id => (id === connection ? recipient : null)),
    connect: async () => {},
    hasProvider: () => true,
    async generate(messages, controls) {
      calls.push({ recipient, requiredRecipient: controls.requiredRecipient ?? null, text: messages.at(-1)?.content });
      // The mesh sends a pinned request only to that verified identity (mesh/peer-generation.js pinnedProvider).
      if (controls.requiredRecipient && controls.requiredRecipient !== recipient) {
        throw new Error(`The computer that started this answer (${controls.requiredRecipient}) is not available. Nothing was sent. Start a fresh search to use another computer.`);
      }
      const privacyBinding = await bindExecutionRoute({ model, privacy: controls.privacy }, plaintextExecutionRoute({ model, privacy: controls.privacy }, { recipients: [recipient],
        route: { schema: 'reploid.mesh-route/v1', providerId: recipient, offerId: 'whole-model-offer', backend: 'doppler-plaintext/v1' } }));
      const preview = { id: `preview-${calls.length}`, operation: 'generate', disclosure: 'public', providerId: connection, recipientIdentity: recipient,
        modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], privacyBinding, expiresAt: Date.now() + 60000 };
      if (await controls.approve(preview) !== true) throw new Error('Declined');
      await controls.record?.({ stage: 'approved', providerId: connection });
      controls.onPartial('Apple.');
      return { model: model.id, modelIdentity: model.identity, provider: 'doppler', peerId: connection, adapterIdentities: [], content: 'Apple.' };
    }
  };
  const session = createChatSession({ storage, service: createChatTestService(), models: [model], swarm });
  cleanups.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
  return { session, calls, storage, setPeer(nextConnection, nextRecipient) { connection = nextConnection; recipient = nextRecipient; } };
}
const active = f => f.session.getState().activeThread;
const ONCE = { id: 'reploid.remote-answer-once', version: '1', text: 'Allow once' };
/** Settles a send, approving it once if a new computer asks for the person's approval first. */
async function settle(f, thread, pending) {
  let done = false;
  const result = Promise.resolve(pending).finally(() => { done = true; });
  await vi.waitFor(() => expect(done || active(f).attempts.at(-1).status === 'approval').toBe(true));
  if (!done) {
    const waiting = active(f).attempts.at(-1);
    await f.session.approveRemoteOnce(thread, waiting.id, waiting.approval.id, ONCE);
  }
  return result;
}

describe('which computer a conversation is pinned to', () => {
  const remoteAttempt = (id, extra = {}) => ({ id, status: 'completed', request: { model, privacy: openPolicy, permissions: { sharingScope: 'mesh', executionLocation: 'network' } },
    authorization: { kind: 'permission', peerId: 'conn', recipientIdentity: PEER_A }, execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn' }, ...extra });
  const thread = (attempts, extra = {}) => ({ privacy: openPolicy, permissions: { sharingScope: 'mesh', executionLocation: 'network' }, attempts, ...extra });

  it('pins to the one remote computer, to this computer for a local answer, and to nothing for a split route', () => {
    expect(attemptPin(remoteAttempt('a'))).toEqual({ kind: 'remote', recipient: PEER_A });
    expect(attemptPin({ id: 'l', request: { model }, execution: { provider: 'doppler', placement: 'local-webgpu' } })).toEqual({ kind: 'local' });
    const split = { ...model, partition: { participantA: PEER_A, participantB: PEER_B } };
    expect(attemptPin({ id: 's', request: { model: split }, execution: { placement: 'partition', participantA: PEER_A, participantB: PEER_B },
      authorization: { participantA: PEER_A, recipientIdentity: PEER_B } })).toBeNull();
    // A staged pair approves two recipients: no one computer.
    expect(attemptPin(remoteAttempt('p', { authorization: { participantA: PEER_A, recipientIdentity: PEER_B } }))).toBeNull();
    // An attempt refused before reaching any computer carries no evidence.
    expect(attemptPin(remoteAttempt('r', { authorization: null, execution: { provider: 'peer', placement: 'peer-whole-request' } }))).toBeNull();
  });

  it('derives an older conversation\'s pin from its latest qualifying attempt, and keeps a stored pin until a later attempt has evidence', () => {
    const older = thread([remoteAttempt('a'), remoteAttempt('b', { authorization: null, execution: null, status: 'failed' })]);
    expect(conversationPin(older)).toEqual({ kind: 'remote', recipient: PEER_A, attemptId: 'a' });
    // Cleared by a change of computer as of attempt 'a': that attempt no longer pins it.
    expect(conversationPin({ ...older, computerPin: { kind: 'none', attemptId: 'b' } })).toEqual({ kind: 'none', attemptId: 'b' });
    // An attempt under an earlier computer choice never pins the conversation's current one.
    expect(conversationPin(thread([remoteAttempt('a')], { permissions: { sharingScope: 'local', executionLocation: 'local' } }))).toBeUndefined();
  });
});

describe('every send of a pinned conversation goes to its computer', () => {
  it('pins on the first answer and sends the next message only to that computer, on whatever connection it uses', async () => {
    const f = open();
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'First');
    expect(f.calls.at(-1)).toMatchObject({ requiredRecipient: null, recipient: PEER_A });
    expect(active(f).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
    f.setPeer('conn-a2', PEER_A);
    await expect(f.session.send(thread, 'Second')).resolves.toMatchObject({ status: 'completed' });
    expect(f.calls.at(-1)).toMatchObject({ requiredRecipient: PEER_A, recipient: PEER_A, text: 'Second' });
  });

  it('keeps the pin across a reload: the saved conversation carries it and the next send after reload goes there', async () => {
    const storage = memoryStorage();
    const f = open({ storage });
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'First');
    expect(JSON.parse(storage.getItem(STORAGE_KEY)).threads[0].computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
    await f.session.close();
    const reloaded = open({ storage });
    reloaded.session.select(thread);
    expect(active(reloaded).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
    reloaded.setPeer('conn-b', PEER_B);
    const refused = await reloaded.session.send(thread, 'After reload');
    expect(refused.status).toBe('failed');
    expect(failureLabel(refused)).toBe('Not sent. That computer is offline.');
    expect(reloaded.calls.at(-1)).toMatchObject({ requiredRecipient: PEER_A, recipient: PEER_B });
    expect(active(reloaded).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
  });

  it('derives the pin of a conversation saved before pins on load and saves it (migration)', async () => {
    const storage = memoryStorage();
    const f = open({ storage });
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'First');
    await f.session.close();
    const saved = JSON.parse(storage.getItem(STORAGE_KEY));
    delete saved.threads[0].computerPin;
    storage.setItem(STORAGE_KEY, JSON.stringify(saved));
    const reloaded = open({ storage });
    expect(JSON.parse(storage.getItem(STORAGE_KEY)).threads[0].computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
    reloaded.setPeer('conn-a3', PEER_A);
    await reloaded.session.send(thread, 'Next');
    expect(reloaded.calls.at(-1)).toMatchObject({ requiredRecipient: PEER_A });
  });

  it('retries a refused send on the pinned computer too, and only "Ask another computer" re-pins, after approval', async () => {
    const f = open();
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'First');
    f.setPeer('conn-b', PEER_B);
    const refused = await f.session.send(thread, 'Second');
    expect(refused.status).toBe('failed');
    // The refused attempt reached no computer; its Retry still goes only to the pinned one.
    const again = await f.session.retry(thread, refused.id);
    expect(again.status).toBe('failed');
    expect(f.calls.at(-1).requiredRecipient).toBe(PEER_A);
    const pending = f.session.retry(thread, again.id, { anyComputer: true });
    await vi.waitFor(() => expect(active(f).attempts.at(-1).status).toBe('approval'));
    // Waiting for approval, nothing moved.
    expect(active(f).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
    const waiting = active(f).attempts.at(-1);
    await f.session.approveRemoteOnce(thread, waiting.id, waiting.approval.id, ONCE);
    await expect(pending).resolves.toMatchObject({ status: 'completed' });
    expect(active(f).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_B });
    await settle(f, thread, f.session.send(thread, 'Third'));
    expect(f.calls.at(-1)).toMatchObject({ requiredRecipient: PEER_B, recipient: PEER_B });
  });

  it('asks before a new message goes to another computer, and declining leaves the pin where it was', async () => {
    const f = open();
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'First');
    f.setPeer('conn-b', PEER_B);
    const pending = f.session.send(thread, 'Elsewhere', [], { anyComputer: true });
    await vi.waitFor(() => expect(active(f).attempts.at(-1).status).toBe('approval'));
    expect(f.calls.at(-1)).toMatchObject({ requiredRecipient: null, recipient: PEER_B });
    const waiting = active(f).attempts.at(-1);
    await f.session.approve(thread, waiting.id, waiting.approval.id, false);
    expect((await pending).status).not.toBe('completed');
    expect(active(f).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_A });
  });

  it('clears the pin when the person chooses another computer for the conversation', async () => {
    const f = open();
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'First');
    await f.session.setExecutionLocation(thread, 'auto');
    expect(active(f).computerPin).toMatchObject({ kind: 'none' });
    f.setPeer('conn-b', PEER_B);
    await settle(f, thread, f.session.send(thread, 'Next'));
    expect(f.calls.at(-1)).toMatchObject({ requiredRecipient: null, recipient: PEER_B });
    expect(active(f).computerPin).toMatchObject({ kind: 'remote', recipient: PEER_B });
  });
});
