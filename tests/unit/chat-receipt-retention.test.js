import { expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createReceiptDraft, signReceiptDraft, countersignReceipt, verifyReceipt } from '../../packages/reploid/src/artifacts/receipt.js';
import { hashJson, sha256Hex } from '../../packages/reploid/src/artifacts/signatures.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { operationRolesFromReceipt } from '../../packages/reploid/src/contracts/computer-records.js';
import { answeredProvider } from '../../apps/poolday/ui/pool-home/execution-ribbon.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const OPEN_POLICY = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });

it.each(['public', 'private'])('retains a %s whole-model receipt through history reload without another request', async kind => {
  // Injected execution ports, real receipt signatures, no physical inference.
  const provider = await createSigningIdentity({ algorithm: 'Ed25519' });
  const consumer = await createSigningIdentity({ algorithm: 'Ed25519' });
  const model = { ...CANONICAL_CHAT_MODELS[0], ...(kind === 'private' ? {
    selectionId: 'private:fixture:model', fleet: { poolIdentity: 'fixture', requester: { participantId: consumer.peerId } }, availability: 'ready'
  } : {}) };
  const storage = memoryStorage();
  let receipt, roles;
  const answer = vi.fn(async messages => {
    const content = 'Receipt-backed fixture';
    receipt = await countersignReceipt(await signReceiptDraft(await createReceiptDraft({
      version: 2, provider: provider.peerId, consumer: consumer.peerId, jobHash: 'request:fixture',
      model: model.id, modelIdentity: model.identity, adapterIdentities: [],
      inputDigest: await hashJson(messages), outputDigest: await sha256Hex(content),
      inputTokens: 4, outputTokens: 2, usage: 'raw-model-tokens/v1', status: 'completed',
      cleanup: 'settled', stopReason: 'eos-token', ownerPolicyDigest: null
    }), provider), consumer);
    // The requester's verifier attaches the roles it derived from the countersigned receipt (mesh/peer-generation.js).
    roles = operationRolesFromReceipt(receipt, { providerConnectionId: 'provider-connection' });
    return { model: model.id, modelIdentity: model.identity, adapterIdentities: [], content, provider: 'doppler',
      peerId: provider.peerId, executionReceipt: receipt, operationRoles: roles };
  });
  const swarm = { getState: () => ({ sharing: false }), hasProvider: () => true, connect: async () => {},
    async generate(messages, controls) {
      const preview = { id: crypto.randomUUID(), providerId: provider.peerId, recipientIdentity: provider.peerId,
        operation: 'generate', disclosure: 'public', modelId: model.id, modelIdentity: model.identity,
        adapterIdentities: [], input: messages, expiresAt: Date.now() + 10000 };
      const request = { model, privacy: controls.privacy };
      preview.privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [provider.peerId] }));
      if (!await controls.approve(preview)) throw Error('Declined');
      await controls.record({ stage: 'approved', preview });
      return answer(messages);
    } };
  const fleet = { state: () => ({ connected: true }), models: () => [model], close() {},
    describeRoute: async () => ({ shape: 'remote', backend: 'doppler-plaintext/v1', participants: [consumer.peerId, provider.peerId], selection: 'all', maxCharge: { kind: 'capped', maximum: 48, unit: 'noncash-service-credit' } }),
    async execute(request, controls) {
      const inputRecipients = [consumer.peerId, provider.peerId];
      const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: inputRecipients,
        route: { schema: 'reploid.paired-whole-route/v1', requester: consumer.peerId, providerIdentity: provider.peerId } }));
      if (!await controls.requestApproval({ id: crypto.randomUUID(), threadId: request.threadId, attemptId: request.attemptId,
        peerId: consumer.peerId, recipientIdentity: consumer.peerId, operation: 'generate', disclosure: 'public',
        modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], expiresAt: Date.now() + 10000,
        privateDelegation: { poolIdentity: 'fixture' }, inputRecipients, privacyBinding, input: request.messages })) throw Error('Declined');
      // What host/private-computers.js returns: the host's answer names the countersigned receipt `execution.receipt`, and
      // the bridge client adds the one it verified as `execution.executionReceipt` (tests/integration/whole-model-signed-charge.test.js).
      const { executionReceipt, operationRoles: _roles, ...answered } = await answer(request.messages);
      return { ...answered, modelId: model.id, threadId: request.threadId, attemptId: request.attemptId,
        execution: { provider: 'peer', peerId: provider.peerId, placement: 'peer-whole-request', receipt: executionReceipt, executionReceipt } }; } };
  const options = { storage, service: createChatTestService(), ...(kind === 'private' ? { privateComputers: fleet } : { swarm }) };
  const session = createChatSession(options);
  const thread = session.createThread({ model, privacy: OPEN_POLICY, executionLocation: 'network' });
  const result = await session.send(thread, 'Public fixture question');
  expect(result.error).toBeFalsy();
  expect(result.status).toBe('completed');
  await session.close();
  const reopened = createChatSession(options);
  const saved = reopened.getState().threads[0].attempts[0].execution;
  expect(saved.executionReceipt).toEqual(receipt);
  expect(saved.receipt).toMatchObject({ schema: 'reploid.execution-receipt/v2', status: 'completed' });
  // The public route's roles are kept with the execution record, and its provider is read from them. The paired route
  // carries none: its provider is the execution's peer.
  expect(saved.operationRoles).toEqual(kind === 'public' ? roles : undefined);
  expect(answeredProvider({ execution: saved })).toEqual(kind === 'public'
    ? { connectionId: 'provider-connection', participantId: provider.peerId, computerId: provider.peerId }
    : { connectionId: provider.peerId, participantId: null, computerId: null });
  expect(await verifyReceipt(saved.executionReceipt)).toMatchObject({ providerValid: true, consumerValid: true });
  expect(saved.serviceCredit).toBeUndefined();
  expect(answer).toHaveBeenCalledOnce();
  await reopened.close();
});

/** A conversation whose one answer is ended by `finish`. A scripted executor stands in for a host that charges. */
function chargedWorkspace(finish) {
  const model = { id: 'model', name: 'Model', identity: 'sha256:' + 'a'.repeat(64), adapters: [] }, running = Promise.withResolvers();
  let stored = null;
  const workspace = createChatWorkspace({ meshId: 'mesh', participantId: 'requester',
    store: { load: () => stored, save: value => { stored = structuredClone(value); } },
    execute(request, controls) {
      const at = { threadId: request.threadId, attemptId: request.attemptId };
      controls.onState({ ...at, status: 'executing', execution: { provider: 'doppler', placement: 'local-webgpu', serviceCredit: { status: 'pending' } } });
      running.resolve();
      return finish({ ...at, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'Finished',
        execution: { provider: 'doppler', placement: 'local-webgpu', serviceCredit: { id: 'hold', charged: 7, settledAt: 1 } } }, controls.signal);
    } });
  const thread = workspace.createThread({ model, permissions: { sharingScope: 'local' } });
  return { workspace, thread, running: running.promise, saved: () => stored.threads[0].attempts.at(-1) };
}
const stopped = signal => new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }); });

it('keeps the settled charge of an answer that finished as the person pressed Stop', async () => {
  const f = chargedWorkspace(async (result, signal) => { await stopped(signal); return result; });
  const sending = f.workspace.send(f.thread, 'Question');
  await f.running; await f.workspace.cancel(f.thread);
  expect(await sending).toMatchObject({ status: 'cancelled', execution: { serviceCredit: { id: 'hold', charged: 7 }, adapterIdentities: [] } });
  expect(f.saved()).toMatchObject({ status: 'cancelled', execution: { serviceCredit: { charged: 7 } } });
  expect(f.workspace.view().threads[0].messages.at(-1).content).toBe('');
  await f.workspace.close();
});

it('never keeps the record of another model as this answer\'s', async () => {
  const f = chargedWorkspace(async (result, signal) => { await stopped(signal); return { ...result, modelIdentity: 'sha256:' + 'b'.repeat(64) }; });
  const sending = f.workspace.send(f.thread, 'Question');
  await f.running; await f.workspace.cancel(f.thread);
  expect(await sending).toMatchObject({ status: 'cancelled', error: 'Response stopped', execution: { serviceCredit: { status: 'pending' } } });
  await f.workspace.close();
});

it.each(['stopped', 'failed'])('keeps the charge a %s answer reports with its error', async outcome => {
  const f = chargedWorkspace(async (_result, signal) => {
    if (outcome === 'stopped') await stopped(signal);
    throw Object.assign(new Error('Ended early'), { serviceCredit: { id: 'hold', charged: 3, settledAt: 1 } });
  });
  const sending = f.workspace.send(f.thread, 'Question');
  if (outcome === 'stopped') { await f.running; await f.workspace.cancel(f.thread); }
  expect(await sending).toMatchObject({ status: outcome === 'stopped' ? 'cancelled' : 'failed',
    execution: { placement: 'local-webgpu', serviceCredit: { charged: 3 } } });
  await f.workspace.close();
});

it('keeps which stages a failed split answer lost, as numbers only, beside its charge', async () => {
  const noted = { stages: 3, ready: [0], loading: [], notServing: [1], missing: [2] };
  const run = async stageGap => {
    const f = chargedWorkspace(async () => { throw Object.assign(new Error('Ended early'), { stageGap, serviceCredit: { id: 'hold', charged: 3, settledAt: 1 } }); });
    const { execution } = await f.workspace.send(f.thread, 'Question');
    expect(f.saved().execution).toEqual(execution);
    expect(execution).toMatchObject({ placement: 'local-webgpu', serviceCredit: { charged: 3 } });
    await f.workspace.close();
    return execution.stageGap;
  };
  expect(await run(noted)).toEqual(noted);
  expect(await run({ ...noted, missing: [2, 2, 3, -1, 'peer:x', null], notServing: 'text', peer: 'peer:x' })).toEqual({ ...noted, notServing: [] });
  for (const malformed of [undefined, null, 'text', { ...noted, stages: 1 }, { ...noted, stages: 65 }, { ...noted, stages: '3' }]) expect(await run(malformed)).toBeUndefined();
});
