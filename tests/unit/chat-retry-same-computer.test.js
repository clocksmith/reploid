// A Retry of a reply that stopped goes only to the computer that reply was sent to (chat-session.js retry): the
// session pins it to that verified identity, the mesh refuses any other computer, and another computer is asked only
// when the person chooses "Ask another computer" (anyComputer).
import { afterEach, expect, it, vi } from 'vitest';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { failureLabel } from '../../apps/poolday/ui/pool-home/message-list.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const peer = c => 'peer:' + c.repeat(24);
const PEER_A = peer('5');
const PEER_B = peer('6');
const model = { id: 'single', name: 'Single', provider: 'doppler', identity: 'sha256:' + 'c'.repeat(64), adapters: [] };
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });

const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** A session over one connected computer; `drop` makes its next answer stop after partial text. */
function open() {
  let connection = 'conn-1', recipient = PEER_A, drop = true;
  const calls = [];
  const swarm = {
    getState: () => ({ consumer: { peers: [{ peerId: connection, model: model.id, modelIdentity: model.identity, identityProtocol: 1,
      admissionProtocol: 2, readiness: 'ready', hasInference: true, availableSlots: 1 }] } }),
    verifyPeerIdentity: vi.fn(async id => (id === connection ? recipient : null)),
    connect: async () => {},
    hasProvider: () => true,
    async generate(messages, controls) {
      calls.push({ recipient, requiredRecipient: controls.requiredRecipient ?? null });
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
      if (drop) { drop = false; controls.onPartial('Apple'); throw new Error('Contributor disconnected'); }
      controls.onPartial('Apple, pear.');
      return { model: model.id, modelIdentity: model.identity, provider: 'doppler', peerId: connection, adapterIdentities: [], content: 'Apple, pear.' };
    }
  };
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model], swarm });
  cleanups.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
  return { session, calls, setPeer(nextConnection, nextRecipient) { connection = nextConnection; recipient = nextRecipient; } };
}

async function stoppedReply(f) {
  const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
  await f.session.send(thread, 'List fruits');
  const stopped = f.session.getState().activeThread.attempts.at(-1);
  expect(stopped.status).toBe('failed');
  expect(stopped.authorization?.recipientIdentity).toBe(PEER_A);
  return { thread, stopped };
}

it('pins a Retry to the computer the stopped reply was sent to, on whatever connection it now uses', async () => {
  const f = open();
  const { thread, stopped } = await stoppedReply(f);
  f.setPeer('conn-2', PEER_A);
  const retried = await f.session.retry(thread, stopped.id);
  expect(retried).toMatchObject({ status: 'completed' });
  expect(f.calls.at(-1)).toEqual({ recipient: PEER_A, requiredRecipient: PEER_A });
});

it('fails plainly with nothing sent when only another computer serves the model, until the person asks another', async () => {
  const f = open();
  const { thread, stopped } = await stoppedReply(f);
  f.setPeer('conn-b', PEER_B);
  const refused = await f.session.retry(thread, stopped.id);
  expect(refused.status).toBe('failed');
  expect(failureLabel(refused)).toBe('Not sent. That computer is offline.');
  expect(f.calls.at(-1)).toEqual({ recipient: PEER_B, requiredRecipient: PEER_A });
  // A second Retry of the refused attempt stays pinned to the first computer.
  const again = await f.session.retry(thread, refused.id);
  expect(again.status).toBe('failed');
  expect(f.calls.at(-1).requiredRecipient).toBe(PEER_A);
  // "Ask another computer": placement may choose PEER_B, by the person's choice.
  const pending = f.session.retry(thread, again.id, { anyComputer: true });
  // A different computer is a new recipient: the person approves it for this answer before anything is sent.
  await vi.waitFor(() => expect(f.session.getState().activeThread.attempts.at(-1).status).toBe('approval'));
  const waiting = f.session.getState().activeThread.attempts.at(-1);
  expect(waiting.approval.recipientIdentity).toBe(PEER_B);
  await f.session.approveRemoteOnce(thread, waiting.id, waiting.approval.id, { id: 'reploid.remote-answer-once', version: '1', text: 'Allow once' });
  const elsewhere = await pending;
  expect(elsewhere).toMatchObject({ status: 'completed' });
  expect(f.calls.at(-1)).toEqual({ recipient: PEER_B, requiredRecipient: null });
});
