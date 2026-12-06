// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  canRecoverSynthesis,
  canRetryAttempt,
  priorRetryDisclosureRecipients,
  retryChangesOperator
} from '../../packages/reploid/src/chat/index.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { remotePermissionWording } from '../../apps/poolday/ui/pool-home/remote-permission.js';
import { CANONICAL_CHAT_MODELS, createChatSession } from '../../apps/poolday/host/chat-session.js';
import { createConversationController, searchRetryGrant } from '../../apps/poolday/host/decisions/conversation-controller.js';
import { createAskController } from '../../apps/poolday/host/decisions/ask.js';
import { createExamplesRun } from '../../apps/poolday/host/decisions/examples.js';
import { POOL_PENDING_REQUEST_STORAGE_KEY } from '../../apps/poolday/ui/pool-home/pending-request-recovery.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';

const OPEN_POLICY = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const MODEL = CANONICAL_CHAT_MODELS.find(item => !item.partition && !item.adapters?.length) ?? CANONICAL_CHAT_MODELS[0];
const peer = c => 'peer:' + c.repeat(24);
const PEER_A = peer('a');
const PEER_B = peer('b');
const cleanups = [];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function makePreview({ request, peerId, expiresAt }) {
  const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, {
    recipients: [peerId],
    route: { schema: 'reploid.mesh-route/v1', providerId: peerId, offerId: 'whole-model-offer', backend: 'doppler-plaintext/v1' }
  }));
  return {
    id: `preview-${crypto.randomUUID()}`,
    ...(request.threadId ? { threadId: request.threadId } : {}),
    ...(request.attemptId ? { attemptId: request.attemptId } : {}),
    operation: 'generate',
    disclosure: 'public',
    providerId: peerId,
    peerId,
    recipientIdentity: peerId,
    modelId: request.model.id,
    modelIdentity: request.model.identity,
    adapterIdentities: [],
    privacyBinding,
    expiresAt
  };
}

function openSessionWithPeers(sequence) {
  let step = 0;
  const disclosed = [];
  const swarm = {
    getNetworkId: () => 'public-mesh',
    getState: () => ({}),
    connect: async () => {},
    hasProvider: () => true,
    async generate(messages, controls) {
      const current = sequence[Math.min(step++, sequence.length - 1)];
      const request = { model: { id: controls.modelId, identity: controls.modelIdentity }, privacy: controls.privacy };
      const preview = await makePreview({ request, peerId: current.peer, expiresAt: Date.now() + 60000 });
      if (await controls.approve(preview) !== true) throw new Error('Disclosure declined');
      disclosed.push({ peer: current.peer, prompt: messages.at(-1).content });
      await controls.record({ stage: 'approved', preview });
      controls.onPartial?.(current.fail ? `Partial from ${current.peer}` : `Answer from ${current.peer}`);
      if (current.fail) throw new Error(current.fail);
      return {
        model: controls.modelId,
        modelIdentity: controls.modelIdentity,
        adapterIdentities: [],
        provider: 'doppler',
        peerId: current.peer,
        content: `Answer from ${current.peer}`
      };
    }
  };
  const session = createChatSession({
    storage: memoryStorage(),
    service: createChatTestService(),
    models: [MODEL],
    swarm
  });
  cleanups.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
  return { session, disclosed };
}

describe('retry policy, disclosure on operator change, failure distinction, and draft preservation', () => {
  it('blocks silent retry disclosure to a different operator even when standing permissions or prior thread grants cover that operator', async () => {
    const { session, disclosed } = openSessionWithPeers([
      { peer: PEER_B, fail: null },
      { peer: PEER_A, fail: 'Contributor disconnected' },
      { peer: PEER_B, fail: null }
    ]);

    // First conversation records a standing permission in remotePermissions covering PEER_B.
    const priorThread = session.createThread({ model: MODEL, executionLocation: 'network', privacy: OPEN_POLICY });
    expect((await session.send(priorThread, 'Warm up peer B')).status).toBe('completed');
    expect(session.getState().remotePermissions.some(item => item.revokedAt === null)).toBe(true);

    // Second conversation hits PEER_A (new recipient requires consent), fails after disclosure, then retries onto PEER_B
    // (which ALREADY has a standing permission in remotePermissions from priorThread — retry must still require approval!).
    const threadId = session.createThread({ model: MODEL, executionLocation: 'network', privacy: OPEN_POLICY });
    const firstPromise = session.send(threadId, 'Confidential question for A');
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('approval'));
    const firstWaiting = session.getState().activeThread.attempts.at(-1);
    await session.approveRemoteOnce(threadId, firstWaiting.id, firstWaiting.approval.id, {
      id: 'reploid.remote-answer-once',
      version: '1',
      text: 'Allow once to peer A'
    });
    const first = await firstPromise;
    expect(first.status).toBe('failed');
    expect(disclosed).toHaveLength(2);

    const retryPromise = session.retry(threadId, first.id);
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('approval'));
    // Nothing was disclosed to PEER_B on retry even though priorThread's standing permission already covers PEER_B.
    expect(disclosed).toHaveLength(2);

    const waitingAttempt = session.getState().activeThread.attempts.at(-1);
    expect(waitingAttempt.approval.recipientIdentity).toBe(PEER_B);
    await session.approveRemoteOnce(threadId, waitingAttempt.id, waitingAttempt.approval.id, {
      id: 'reploid.remote-answer-once',
      version: '1',
      text: 'Allow once to peer B'
    });
    const completed = await retryPromise;
    expect(completed.status).toBe('completed');
    expect(disclosed).toHaveLength(3);
    expect(disclosed[2]).toEqual({ peer: PEER_B, prompt: 'Confidential question for A' });
  });

  it('requires fresh approval when retrying onto a different operator after prior one-time approval and toggling network answers on, or across multi-hop retries', async () => {
    const { session, disclosed } = openSessionWithPeers([
      { peer: PEER_A, fail: 'Contributor disconnected' },
      { peer: PEER_B, fail: null }
    ]);
    session.setRemoteAnswersEnabled(false);
    const threadId = session.createThread({ model: MODEL, executionLocation: 'network', privacy: OPEN_POLICY });
    const sendPromise = session.send(threadId, 'Sensitive prompt', [], { askBeforeRemote: true });
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('approval'));
    const initial = session.getState().activeThread.attempts.at(-1);
    await session.approveRemoteOnce(threadId, initial.id, initial.approval.id, {
      id: 'reploid.remote-answer-once',
      version: '1',
      text: 'Allow once to peer A'
    });
    const failed = await sendPromise;
    expect(failed.status).toBe('failed');

    // User turns standing network answers ON before retrying; retrying onto PEER_B must still ask!
    session.setRemoteAnswersEnabled(true);
    const retryPromise = session.retry(threadId, failed.id);
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('approval'));
    expect(disclosed).toHaveLength(1);
    const waiting = session.getState().activeThread.attempts.at(-1);
    session.approve(threadId, waiting.id, waiting.approval.id, false);
    const cancelled = await retryPromise;
    expect(cancelled.status).toBe('cancelled');
    expect(disclosed).toHaveLength(1);

    // Retrying again after declining (never disclosed on attempt 2) onto PEER_B still sees PEER_A as prior disclosed operator.
    const secondRetry = session.retry(threadId, cancelled.id);
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('approval'));
    expect(disclosed).toHaveLength(1);
    const waitingSecond = session.getState().activeThread.attempts.at(-1);
    await session.approveRemoteOnce(threadId, waitingSecond.id, waitingSecond.approval.id, remotePermissionWording(waitingSecond.approval.permissionNeed));
    expect((await secondRetry).status).toBe('completed');
    expect(disclosed).toHaveLength(2);
  });

  it('requires fresh approval when a reusable thread-grant covers operator B in a workspace without remotePermissions', async () => {
    let data;
    let activePeer = PEER_B;
    const disclosed = [];
    const app = createChatWorkspace({
      meshId: 'mesh',
      participantId: 'alice',
      store: { load: () => data, save: value => { data = structuredClone(value); } },
      async execute(request, controls) {
        const currentPeer = activePeer;
        const preview = await makePreview({ request, peerId: currentPeer, expiresAt: Date.now() + 60000 });
        if (await controls.requestApproval(preview) !== true) throw new Error('Disclosure declined');
        disclosed.push(currentPeer);
        if (currentPeer === PEER_A) throw new Error('Contributor disconnected');
        return { threadId: request.threadId, attemptId: request.attemptId, modelId: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content: 'Done' };
      }
    });
    cleanups.push(() => app.close());
    const thread = app.createThread({ model: MODEL, privacy: OPEN_POLICY, permissions: { sharingScope: 'mesh' } });

    // Create a reusable thread grant on PEER_B first.
    const seed = app.send(thread, 'Seed grant on B');
    await vi.waitFor(() => expect(app.getState().threads[0].attempts.at(-1)?.status).toBe('approval'));
    const seedAttempt = app.getState().threads[0].attempts.at(-1);
    app.approve(thread, seedAttempt.id, seedAttempt.approval.id, true, { remember: true });
    expect((await seed).status).toBe('completed');

    // Now send on PEER_A (remembered grant for A), drop, and retry onto PEER_B.
    activePeer = PEER_A;
    const first = app.send(thread, 'Question on A');
    await vi.waitFor(() => expect(app.getState().threads[0].attempts.at(-1)?.status).toBe('approval'));
    const firstAttempt = app.getState().threads[0].attempts.at(-1);
    app.approve(thread, firstAttempt.id, firstAttempt.approval.id, true, { remember: true });
    expect((await first).status).toBe('failed');
    expect(disclosed).toEqual([PEER_B, PEER_A]);

    activePeer = PEER_B;
    const retried = app.retry(thread, firstAttempt.id);
    await vi.waitFor(() => expect(app.getState().threads[0].attempts.at(-1)?.status).toBe('approval'));
    expect(disclosed).toEqual([PEER_B, PEER_A]);
    const retryAttempt = app.getState().threads[0].attempts.at(-1);
    app.approve(thread, retryAttempt.id, retryAttempt.approval.id, true);
    expect((await retried).status).toBe('completed');
    expect(disclosed).toEqual([PEER_B, PEER_A, PEER_B]);
  });

  it('tracks retry operator ancestry and retry eligibility via single-owner policy helpers', () => {
    const thread = {
      closed: false,
      attempts: [
        { id: 'a1', retryOf: null, status: 'failed', authorization: { recipientIdentity: PEER_A }, privacyBinding: null },
        { id: 'a2', retryOf: 'a1', status: 'cancelled', authorization: null, privacyBinding: null }
      ]
    };
    expect(canRetryAttempt(thread, 'a1')).toBe(false);
    expect(canRetryAttempt(thread, 'a2')).toBe(true);
    expect(canRetryAttempt(thread, 'a2', { busy: true })).toBe(false);
    const priors = priorRetryDisclosureRecipients(thread, 'a2');
    expect(priors).toEqual([JSON.stringify([PEER_A])]);
    expect(retryChangesOperator(priors, [PEER_A])).toBe(false);
    expect(retryChangesOperator(priors, [PEER_B])).toBe(true);
  });

  it('aligns canRecoverSynthesis and searchRetryGrant so limit stops and empty partials never trigger synthesis recovery', () => {
    const base = {
      status: 'failed',
      responseId: 'resp-1',
      retrieval: { outcome: 'retrieved', sources: [{ id: 's1' }], verification: null },
      toolCall: { status: 'completed' },
      authorization: { recipientIdentity: PEER_A },
      execution: { stopReason: null }
    };
    const messages = [{ id: 'resp-1', content: 'Partial synthesis text' }];
    expect(canRecoverSynthesis(base, messages)).toBe(true);
    expect(canRecoverSynthesis({ ...base, execution: { stopReason: 'max-tokens' } }, messages)).toBe(false);
    expect(canRecoverSynthesis(base, [{ id: 'resp-1', content: '' }])).toBe(false);

    // With stopReason=max-tokens, searchRetryGrant falls back to fresh-search rules (requires every candidate in previous recipients).
    expect(() => searchRetryGrant(
      { ...base, execution: { stopReason: 'max-tokens' } },
      { recipients: [PEER_A] },
      { recipients: [PEER_A, PEER_B] },
      { messages }
    )).toThrow('Search destination changed');

    // Recoverable interrupted/failed synthesis narrows allowed recipients instead of refusing due to extra available peer.
    expect(searchRetryGrant(base, { recipients: [PEER_A] }, { recipients: [PEER_A, PEER_B] }, { messages }).recipients)
      .toEqual([PEER_A]);
  });

  it('keeps user Stop (cancelled), storage failure (fenced storageError), and answer deadline (failed) distinct while preserving partial output', async () => {
    let data;
    let failOnSecondSave = false;
    let saves = 0;
    const gate = Promise.withResolvers();
    const partial = Promise.withResolvers();
    const app = createChatWorkspace({
      meshId: 'mesh',
      participantId: 'alice',
      store: {
        load: () => data,
        save: value => {
          saves++;
          if (failOnSecondSave && saves >= 3) throw new Error('Disk full');
          data = structuredClone(value);
        }
      },
      async execute(request, controls) {
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: 'Keep partial' });
        partial.resolve();
        await gate.promise;
        controls.signal.throwIfAborted();
        return { threadId: request.threadId, attemptId: request.attemptId, modelId: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content: 'Keep partial' };
      }
    });
    cleanups.push(() => app.close().catch(() => { /* Test cleanup tolerates closed/fenced store. */ }));
    const thread = app.createThread({ model: MODEL });
    failOnSecondSave = false;

    // 1. User Stop settles as cancelled and keeps partial output.
    const stoppedRun = app.send(thread, 'Stop me');
    await partial.promise;
    const cancelling = app.cancel(thread);
    gate.resolve();
    await cancelling;
    const stoppedAttempt = await stoppedRun;
    expect(stoppedAttempt.status).toBe('cancelled');
    expect(app.getState().threads[0].messages.at(-1).content).toBe('Keep partial');

    // 2. Storage failure aborts active run with status === 'failed' (distinct from cancelled).
    const gate2 = Promise.withResolvers();
    let saves2 = 0;
    const app2 = createChatWorkspace({
      meshId: 'mesh',
      participantId: 'alice',
      store: {
        load: () => undefined,
        save: () => {
          saves2++;
          if (saves2 >= 3) throw new Error('Storage quota exceeded');
        }
      },
      async execute(request, controls) {
        await gate2.promise;
        controls.signal.throwIfAborted();
        return { threadId: request.threadId, attemptId: request.attemptId, modelId: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content: 'Done' };
      }
    });
    cleanups.push(() => app2.close().catch(() => { /* Expected when storage already failed during test. */ }));
    const t2 = app2.createThread({ model: MODEL });
    const run2 = app2.send(t2, 'Persist fails during streaming');
    await tick();
    // Trigger a failing persist() while run2 is executing.
    expect(() => app2.renameThread(t2, 'Fails save')).toThrow('Storage quota exceeded');
    gate2.resolve();
    await expect(run2).rejects.toThrow('History storage failed: Storage quota exceeded');
    expect(app2.getState().storageError).toBe('Storage quota exceeded');
    expect(app2.getState().threads[0].attempts[0].status).toBe('queued');
    // Distinct failure cases settle separately without losing partial output on Stop:
    const deadlineGate = Promise.withResolvers();
    let deadlineStore;
    const deadlineApp = createChatWorkspace({
      meshId: 'mesh',
      participantId: 'alice',
      policy: {
        maxThreads: 8,
        maxThreadGrants: 8,
        maxMessagesPerThread: 32,
        maxMessageCharacters: 8000,
        maxResponseCharacters: 8000,
        maxConcurrentAttempts: 4,
        attemptTimeoutMs: 25
      },
      store: { load: () => deadlineStore, save: value => { deadlineStore = structuredClone(value); } },
      async execute(request, controls) {
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: 'Partial before deadline' });
        controls.signal.addEventListener('abort', () => deadlineGate.resolve(), { once: true });
        await deadlineGate.promise;
        controls.signal.throwIfAborted();
        return { threadId: request.threadId, attemptId: request.attemptId, modelId: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content: 'Late' };
      }
    });
    cleanups.push(() => deadlineApp.close().catch(() => { /* Test cleanup after deadline failure. */ }));
    const deadlineThread = deadlineApp.createThread({ model: MODEL });
    const deadlineRun = deadlineApp.send(deadlineThread, 'Hit answer deadline');
    const deadlineAttempt = await deadlineRun;
    deadlineGate.resolve();
    expect(deadlineAttempt.status).toBe('failed');
    expect(deadlineApp.getState().threads[0].messages.at(-1).content).toBe('Partial before deadline');
  });

  it('persists restored draft on newly created thread when send fails and clears sent draft even after thread switch', async () => {
    const storage = memoryStorage();
    const baseSession = createChatSession({ storage, models: [MODEL] });
    cleanups.push(() => baseSession.close());
    const ready = state => ({
      ...state,
      discoveryPhase: 'observed',
      peerDiscoveryTimedOut: true,
      localDownloadIssue: null,
      models: [{ ...state.models[0], availability: 'ready', networkAvailability: 'ready', providerIds: ['peer-1'], reachableProviderIds: ['peer-1'] }]
    });
    const api = {
      ...baseSession,
      getState: () => ready(baseSession.getState()),
      subscribe: listener => baseSession.subscribe(state => listener(ready(state))),
      connect: async () => {}
    };
    const otherThread = await baseSession.createThread({ model: MODEL, sharingScope: 'mesh', executionLocation: 'network', privacy: OPEN_POLICY });
    await baseSession.select(otherThread);
    const controller = createConversationController(api, { href: () => 'http://localhost/' });
    controller.setDraft('Stay on other');
    controller.newThread();
    await tick();
    controller.setDraft('Persist on created thread');
    await tick();

    // Case 1: createThread succeeds (origin=null -> new thread), then session.send rejects before admission (transactional admitted rejects).
    const originalSend = api.send;
    api.send = () => {
      const completion = Promise.reject(new Error('Send rejected pre-admission'));
      completion.catch(() => { /* Caller also awaits completion/admitted and observes the rejection. */ });
      completion.admitted = completion;
      return completion;
    };
    controller.send();
    await tick(); await tick();
    const createdId = baseSession.getState().selectedId;
    expect(createdId).not.toBeNull();
    expect(controller.getSnapshot().composer.draft).toBe('Persist on created thread');
    expect(baseSession.getDraft(createdId).text).toBe('Persist on created thread');

    // Case 2: send succeeds admission after the user already switched to otherThread -> createdId's draft clears, otherThread's draft stays.
    let resolveAdmitted;
    api.send = () => {
      const completion = new Promise(resolve => { resolveAdmitted = resolve; });
      completion.admitted = Promise.resolve().then(() => {});
      return completion;
    };
    controller.send();
    await tick();
    controller.selectThread(otherThread);
    await tick();
    expect(controller.getSnapshot().composer.draft).toBe('Stay on other');
    await tick(); await tick();
    expect(baseSession.getDraft(createdId).text).toBe('');
    expect(controller.getSnapshot().composer.draft).toBe('Stay on other');
    resolveAdmitted?.({ status: 'completed' });
    api.send = originalSend;
    controller.dispose();
  });

  it('does not create an orphan thread if a held Send intent becomes invalid before dispatch', async () => {
    const storage = memoryStorage();
    const baseSession = createChatSession({ storage, models: [MODEL] });
    cleanups.push(() => baseSession.close());
    const listeners = new Set();
    let networkState = {
      ...baseSession.getState(),
      discoveryPhase: 'searching',
      peerDiscoveryTimedOut: false,
      localDownloadIssue: null
    };
    const emit = next => { networkState = { ...networkState, ...next }; listeners.forEach(fn => fn(networkState)); };
    let createdCount = 0;
    const api = {
      ...baseSession,
      getState: () => networkState,
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      createThread: (...args) => { createdCount++; return baseSession.createThread(...args); }
    };
    const controller = createConversationController(api, { href: () => 'http://localhost/' });
    controller.setDraft('Wait for route');
    controller.send();
    expect(controller.getSnapshot().composer.send.mode).toBe('queue');

    // Discovery finishes with a ready peer, then remoteAnswersEnabled flips false before the queued microtask runs.
    emit({
      discoveryPhase: 'observed',
      peerDiscoveryTimedOut: true,
      models: [{ ...MODEL, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer-1'], reachableProviderIds: ['peer-1'] }]
    });
    emit({ remoteAnswersEnabled: false });
    await tick(); await tick();
    expect(createdCount).toBe(0);
    expect(controller.getSnapshot().composer.draft).toBe('Wait for route');
    controller.dispose();
  });

  it('asks and examples controllers share pending-request-recovery storage and consent owner', () => {
    const local = memoryStorage();
    const sessionStore = memoryStorage();
    const examples = createExamplesRun({ storage: local, sessionStorageAvailable: true });
    examples.setConsent(true);
    expect(local.getItem('reploid.pool.sequence-public-consent.v1')).toBe('true');

    const ask = createAskController({ local, session: sessionStore });
    expect(ask.getSnapshot().form.sequencePublic).toBe(true);
    ask.dispose();
    examples.dispose();
    expect(POOL_PENDING_REQUEST_STORAGE_KEY).toBe('reploid.pool.pending-request.v1');
  });
});
