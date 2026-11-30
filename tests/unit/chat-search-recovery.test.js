// Interrupted search-backed answer recovery: search completes, the verified model recipient emits a visible
// partial answer, then the connection drops. Recovery starts a distinct synthesis attempt on the original
// digest-checked source record without searching again, pinned to the exact verified recipient, placement,
// model, network and host disclosure policy. Scripted deterministic executors only; no live search or model.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { SEARCH_RECIPIENTS_CHANGED, createSearchPermission, searchPermissionWording } from '../../packages/reploid/src/chat/search-permission.js';
import { WEB_SEARCH_TOOL, createFixedSearchProvider, createLexicalSupportChecker, renderSourceContext } from '../../packages/reploid/src/retrieval/index.js';
import { createChatSession, SEARCH_ROUTE } from '../../apps/poolday/host/chat-session.js';
import { projectExecutionRibbon } from '../../apps/poolday/ui/pool-home/execution-ribbon.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { createChatTestService } from '../fixtures/chat-service.js';

const peer = c => 'peer:' + c.repeat(24);
const digest = c => 'sha256:' + c.repeat(64);
const PEER_A = peer('5');
const PEER_B = peer('6');
const DOCUMENTS = [
  { id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: 'The Eiffel Tower in Paris was completed in 1889.' },
  { id: 'fixed:louvre', url: 'https://fixed.example/louvre', title: 'Louvre Museum', text: 'The Louvre in Paris is the most visited art museum in the world.' }
];
const QUESTION = 'When was the Eiffel Tower completed?';
const PARTIAL = 'It was completed ';
const ANSWER = 'It was completed in 1889 [1].';
const model = { id: 'single', name: 'Single', provider: 'doppler', identity: digest('c'), adapters: [] };
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const wording = () => searchPermissionWording('brave');
const result = (request, content) => ({
  threadId: request.threadId,
  attemptId: request.attemptId,
  modelId: request.model.id,
  modelIdentity: request.model.identity,
  adapterIdentities: (request.model.adapters || []).map(adapter => adapter.identity),
  content
});
const binding = (request, recipients) => bindExecutionRoute(request, plaintextExecutionRoute(request, {
  recipients,
  route: { schema: 'reploid.mesh-route/v1', providerId: recipients[0], offerId: 'whole-model-offer', backend: 'doppler-plaintext/v1' }
}));
const memory = () => {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) };
};

const cleanups = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  document.body.replaceChildren();
});

function searchRoute(log, { documents = DOCUMENTS, searchProvider = 'brave', providerId = null } = {}) {
  const fixed = createFixedSearchProvider({
    documents,
    now: () => 1760000000000,
    ...(providerId ? { id: providerId } : {})
  });
  return {
    provider: {
      ...fixed,
      searchProvider,
      async search(query, ...rest) {
        log.push(`search:${query}`);
        return fixed.search(query, ...rest);
      }
    },
    extractor: fixed,
    supportChecker: createLexicalSupportChecker(),
    permission: 'search-answer'
  };
}

describe('workspace: interrupted search synthesis recovery through shared tool exchange', () => {
  function openWorkspace({
    toolCalling = () => 'text',
    onExecute,
    networkId = () => 'mesh',
    now = () => Date.now(),
    extraRoutes = {},
    remotePermissions = null
  }) {
    let data;
    const log = [];
    const wire = [];
    const execute = vi.fn(async (request, controls) => onExecute({ request, controls, log, wire }));
    const app = createChatWorkspace({
      meshId: 'mesh',
      participantId: 'alice',
      store: { load: () => data, save: value => { data = structuredClone(value); } },
      retrieval: { routes: { [SEARCH_ROUTE]: searchRoute(log), ...extraRoutes } },
      execute,
      toolCalling,
      networkId,
      now,
      ...(remotePermissions ? { remotePermissions } : {})
    });
    cleanups.push(() => app.close());
    const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' }, purpose: 'Private purpose' });
    const grant = (overrides = {}) => createSearchPermission({
      id: crypto.randomUUID(),
      networkId: networkId(),
      threadId: thread,
      searchProvider: 'brave',
      query: QUESTION,
      recipients: [PEER_A],
      wording: wording(),
      source: 'send',
      grantedAt: now(),
      ...overrides
    });
    return { app, thread, log, wire, execute, grant, stored: () => data };
  }

  function peerPreview(request, { connectionId, recipientIdentity, expiresAt }) {
    return binding(request, [recipientIdentity]).then(privacyBinding => ({
      id: `preview-${request.attemptId}-${connectionId}`,
      threadId: request.threadId,
      attemptId: request.attemptId,
      operation: 'generate',
      disclosure: 'public',
      peerId: connectionId,
      recipientIdentity,
      modelId: request.model.id,
      modelIdentity: request.model.identity,
      adapterIdentities: (request.model.adapters || []).map(adapter => adapter.identity),
      privacyBinding,
      expiresAt
    }));
  }

  it('recovers a dropped partial synthesis with one search, exact wire messages, verified citations, and zero passages to a changed peer', async () => {
    let activePeer = { connectionId: 'conn-1', recipientIdentity: PEER_A };
    let dropNextSynthesis = true;
    const authorize = vi.fn(() => true);
    const f = openWorkspace({
      async onExecute({ request, controls, log, wire }) {
        const asking = request.toolChoice !== undefined && request.toolChoice !== 'none';
        const current = { ...activePeer };
        const preview = await peerPreview(request, { ...current, expiresAt: Date.now() + 60000 });
        const approved = await controls.requestApproval(preview);
        if (approved !== true) throw new Error('Disclosure declined');
        controls.onState({
          threadId: request.threadId,
          attemptId: request.attemptId,
          status: 'executing',
          execution: { provider: 'peer', placement: 'peer-whole-request', peerId: current.connectionId }
        });
        wire.push({
          attemptId: request.attemptId,
          recipientIdentity: current.recipientIdentity,
          connectionId: current.connectionId,
          toolChoice: request.toolChoice,
          tools: structuredClone(request.tools),
          messages: structuredClone(request.messages)
        });
        if (asking) {
          log.push('model:call');
          return {
            ...result(request, ''),
            execution: { provider: 'peer', placement: 'peer-whole-request', peerId: current.connectionId },
            toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: QUESTION } }]
          };
        }
        log.push('model:answer');
        if (dropNextSynthesis) {
          dropNextSynthesis = false;
          controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: PARTIAL });
          throw new Error('Contributor disconnected');
        }
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: PARTIAL });
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 1, text: 'in 1889 [1].' });
        return {
          ...result(request, ANSWER),
          execution: { provider: 'peer', placement: 'peer-whole-request', peerId: current.connectionId }
        };
      }
    });

    const failed = await f.app.send(f.thread, QUESTION, {
      retrieval: { route: SEARCH_ROUTE },
      searchPermission: f.grant({ recipients: [PEER_A, PEER_B] }),
      authorizeDisclosure: authorize
    });
    expect(failed).toMatchObject({
      status: 'failed',
      error: 'Contributor disconnected',
      retrieval: { outcome: 'retrieved', query: QUESTION },
      toolCall: { status: 'completed', origin: 'model', transport: 'text' }
    });
    expect(f.app.getState().threads[0].messages.at(-1)).toMatchObject({ content: PARTIAL, status: 'failed' });
    expect(f.log).toEqual(['model:call', `search:${QUESTION}`, 'model:answer']);

    // If the recipient changes to PEER_B before recovery, PEER_B must receive zero passages.
    activePeer = { connectionId: 'conn-peer-b', recipientIdentity: PEER_B };
    const refusedAttempt = await f.app.retry(f.thread, failed.id, {
      searchPermission: f.grant({ recipients: [PEER_A, PEER_B] }),
      authorizeDisclosure: authorize
    });
    expect(refusedAttempt).toMatchObject({ status: 'failed', error: SEARCH_RECIPIENTS_CHANGED, authorization: null });
    expect(f.wire.filter(item => item.recipientIdentity === PEER_B)).toEqual([]);
    expect(f.log.filter(item => item.startsWith('search:'))).toHaveLength(1);

    // Fresh attempt on PEER_A that drops again, then PEER_A reconnects on a new socket conn-2 and completes recovery.
    activePeer = { connectionId: 'conn-1b', recipientIdentity: PEER_A };
    dropNextSynthesis = true;
    const dropped = await f.app.send(f.thread, QUESTION, {
      retrieval: { route: SEARCH_ROUTE },
      searchPermission: f.grant({ recipients: [PEER_A] }),
      authorizeDisclosure: authorize
    });
    expect(dropped.status).toBe('failed');
    const searchesBeforeRecovery = f.log.filter(item => item.startsWith('search:')).length;
    const wireBeforeRecovery = f.wire.length;

    activePeer = { connectionId: 'conn-2', recipientIdentity: PEER_A };
    const recovered = await f.app.retry(f.thread, dropped.id, {
      searchPermission: f.grant({ recipients: [PEER_A] }),
      authorizeDisclosure: authorize
    });
    expect(recovered).toMatchObject({
      status: 'completed',
      retryOf: dropped.id,
      recovery: {
        schema: 'reploid.search-synthesis-recovery/v1',
        kind: 'synthesis-from-sources',
        sourceAttemptId: dropped.id,
        sourceContextDigest: dropped.retrieval.context.digest
      },
      toolCall: { origin: 'model', transport: 'text', status: 'completed' },
      retrieval: {
        outcome: 'retrieved',
        context: { digest: dropped.retrieval.context.digest },
        costs: { retrieval: { search: { requests: 0, costMicroUsd: 0 } } }
      }
    });
    expect(recovered.id).not.toBe(dropped.id);
    expect(recovered.searchPermission.id).not.toBe(dropped.searchPermission.id);
    expect(f.log.filter(item => item.startsWith('search:'))).toHaveLength(searchesBeforeRecovery);
    expect(recovered.toolCall.events).not.toContain('tool.started');
    expect(recovered.toolCall.events).toContain('provider.completed');

    // Recovery dispatches exactly one synthesis turn with the original validated source context, no private purpose.
    const recoveryWire = f.wire.slice(wireBeforeRecovery);
    expect(recoveryWire).toHaveLength(1);
    expect(recoveryWire[0]).toMatchObject({
      attemptId: recovered.id,
      recipientIdentity: PEER_A,
      connectionId: 'conn-2',
      toolChoice: 'none',
      tools: []
    });
    expect(recoveryWire[0].messages).toEqual([
      { role: 'user', content: QUESTION },
      { role: 'assistant', content: '', toolCalls: [{ id: `${dropped.id}.search`, name: WEB_SEARCH_TOOL, args: { query: QUESTION } }] },
      { role: 'tool', name: WEB_SEARCH_TOOL, tool_call_id: `${dropped.id}.search`, content: renderSourceContext(dropped.retrieval.sources) }
    ]);
    expect(JSON.stringify(recoveryWire[0])).not.toContain('Private purpose');
    expect(recovered.retrieval.verification.claims[0].citations.map(item => [item.sourceId, item.support.verdict]))
      .toEqual([['fixed:eiffel', 'supported']]);
  });

  it('supports direct-route recovery after reload (interrupted), refuses tampered digest, expiry, network drift, host refusal, and unverifiable state', async () => {
    let clock = 1760000000000;
    let room = 'mesh';
    const gate = Promise.withResolvers();
    const partialSent = Promise.withResolvers();
    const f = openWorkspace({
      toolCalling: () => null,
      networkId: () => room,
      now: () => clock,
      async onExecute({ request, controls, wire }) {
        const preview = await peerPreview(request, { connectionId: 'conn-1', recipientIdentity: PEER_A, expiresAt: clock + 60000 });
        if (await controls.requestApproval(preview) !== true) throw new Error('Disclosure declined');
        controls.onState({
          threadId: request.threadId,
          attemptId: request.attemptId,
          status: 'executing',
          execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-1' }
        });
        wire.push(structuredClone(request.messages));
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: PARTIAL });
        partialSent.resolve();
        await gate.promise;
        return { ...result(request, ANSWER), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-1' } };
      }
    });

    const pending = f.app.send(f.thread, QUESTION, {
      retrieval: { route: SEARCH_ROUTE },
      searchPermission: f.grant({ recipients: [PEER_A] }),
      authorizeDisclosure: () => true
    });
    await partialSent.promise;
    const saved = structuredClone(f.stored());
    const cancelling = f.app.cancel(f.thread);
    gate.resolve();
    await cancelling;
    await pending;

    const openRestored = (snapshot, { execute, net = () => room, time = () => clock } = {}) => {
      const searchLog = [];
      let state = structuredClone(snapshot);
      const app = createChatWorkspace({
        meshId: 'mesh',
        participantId: 'alice',
        store: { load: () => state, save: value => { state = structuredClone(value); } },
        retrieval: { routes: { [SEARCH_ROUTE]: searchRoute(searchLog) } },
        execute,
        toolCalling: () => null,
        networkId: net,
        now: time
      });
      cleanups.push(() => app.close());
      return { app, searchLog };
    };
    const makeGrant = (net = room) => createSearchPermission({
      id: crypto.randomUUID(),
      networkId: net,
      threadId: f.thread,
      searchProvider: 'brave',
      query: QUESTION,
      recipients: [PEER_A],
      wording: wording(),
      source: 'send',
      grantedAt: clock
    });

    // 1. Normal reload recovery on direct route: one synthesis dispatch, zero second search.
    const directDisclosed = [];
    const ok = openRestored(saved, {
      async execute(request, controls) {
        const preview = await peerPreview(request, { connectionId: 'conn-2', recipientIdentity: PEER_A, expiresAt: clock + 60000 });
        if (await controls.requestApproval(preview) !== true) throw new Error('Disclosure declined');
        controls.onState({
          threadId: request.threadId,
          attemptId: request.attemptId,
          status: 'executing',
          execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-2' }
        });
        directDisclosed.push(structuredClone(request.messages));
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: ANSWER });
        return { ...result(request, ANSWER), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-2' } };
      }
    });
    const interrupted = ok.app.getState().threads[0].attempts[0];
    expect(interrupted.status).toBe('interrupted');
    const recovered = await ok.app.retry(f.thread, interrupted.id, {
      searchPermission: makeGrant(),
      authorizeDisclosure: () => true
    });
    expect(recovered.status).toBe('completed');
    expect(ok.searchLog).toEqual([]);
    expect(directDisclosed).toHaveLength(1);
    expect(directDisclosed[0]).toEqual([{
      role: 'user',
      content: `${renderSourceContext(interrupted.retrieval.sources)}\n\nQuestion: ${QUESTION}`
    }]);

    // 2. Tampered source-context digest refuses before calling execute.
    const tampered = structuredClone(saved);
    tampered.threads[0].attempts[0].retrieval.sources[0].passage = 'Tampered passage';
    const tamperedExecute = vi.fn();
    const badDigest = openRestored(tampered, { execute: tamperedExecute });
    const badDigestAttempt = await badDigest.app.retry(f.thread, interrupted.id, {
      searchPermission: makeGrant(),
      authorizeDisclosure: () => true
    });
    expect(badDigestAttempt).toMatchObject({ status: 'failed', error: 'Retrieved context does not match its recorded digest' });
    expect(tamperedExecute).not.toHaveBeenCalled();
    expect(badDigest.searchLog).toEqual([]);

    // 3. Expired preview refuses before disclosure.
    const expiredDisclosed = [];
    const expired = openRestored(saved, {
      async execute(request, controls) {
        const preview = await peerPreview(request, { connectionId: 'conn-2', recipientIdentity: PEER_A, expiresAt: clock - 1 });
        if (await controls.requestApproval(preview) !== true) throw new Error('Disclosure declined');
        expiredDisclosed.push(request.messages);
        return result(request, ANSWER);
      }
    });
    const expiredAttempt = await expired.app.retry(f.thread, interrupted.id, {
      searchPermission: makeGrant(),
      authorizeDisclosure: () => true
    });
    expect(expiredAttempt.status).toBe('failed');
    expect(expiredDisclosed).toEqual([]);

    // 4. Host disclosure policy refusal (authorizeDisclosure returns false) sends zero passages.
    const deniedDisclosed = [];
    const denied = openRestored(saved, {
      async execute(request, controls) {
        const preview = await peerPreview(request, { connectionId: 'conn-2', recipientIdentity: PEER_A, expiresAt: clock + 60000 });
        if (await controls.requestApproval(preview) !== true) throw new Error('Disclosure declined');
        deniedDisclosed.push(request.messages);
        return result(request, ANSWER);
      }
    });
    const deniedAttempt = await denied.app.retry(f.thread, interrupted.id, {
      searchPermission: makeGrant(),
      authorizeDisclosure: () => false
    });
    expect(deniedAttempt).toMatchObject({ status: 'failed', error: 'Disclosure declined', authorization: null });
    expect(deniedDisclosed).toEqual([]);

    // 5. Network change before recovery refuses before disclosure.
    const movedExecute = vi.fn();
    const moved = openRestored(saved, { execute: movedExecute, net: () => 'other-room' });
    expect(() => moved.app.retry(f.thread, interrupted.id, {
      searchPermission: makeGrant('other-room'),
      authorizeDisclosure: () => true
    })).toThrow(/network changed/i);
    expect(movedExecute).not.toHaveBeenCalled();

    // 6. Unverifiable execution binding or placement is reported before disclosure.
    for (const [label, mutate, pattern] of [
      ['missing binding', draft => { draft.threads[0].attempts[0].privacyBinding = null; }, /execution binding/i],
      ['missing authorization', draft => { draft.threads[0].attempts[0].authorization = null; }, /recipient authorization/i],
      ['missing placement', draft => { draft.threads[0].attempts[0].execution = null; }, /execution placement/i]
    ]) {
      const broken = structuredClone(saved);
      mutate(broken);
      const neverExecute = vi.fn();
      const restoredBroken = openRestored(broken, { execute: neverExecute });
      expect(() => restoredBroken.app.retry(f.thread, interrupted.id, {
        searchPermission: makeGrant(),
        authorizeDisclosure: () => true
      }), label).toThrow(pattern);
      expect(neverExecute).not.toHaveBeenCalled();
    }
  });

  it('preserves explicit fresh search when changing query, changing route, passing freshSearch, or retrying after Stop', async () => {
    const altLog = [];
    let dropFirst = true;
    let proposedQuery = QUESTION;
    const f = openWorkspace({
      extraRoutes: { 'alt-search': searchRoute(altLog, { providerId: 'fixed.alt' }) },
      async onExecute({ request, controls }) {
        const asking = request.toolChoice !== undefined && request.toolChoice !== 'none';
        const preview = await peerPreview(request, { connectionId: 'conn-1', recipientIdentity: PEER_A, expiresAt: Date.now() + 60000 });
        if (await controls.requestApproval(preview) !== true) throw new Error('Disclosure declined');
        controls.onState({
          threadId: request.threadId,
          attemptId: request.attemptId,
          status: 'executing',
          execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-1' }
        });
        if (asking) {
          return {
            ...result(request, ''),
            execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-1' },
            toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: proposedQuery } }]
          };
        }
        if (dropFirst) {
          dropFirst = false;
          controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: PARTIAL });
          throw new Error('Contributor disconnected');
        }
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: ANSWER });
        return { ...result(request, ANSWER), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'conn-1' } };
      }
    });

    // Changed query forces a fresh search.
    const dropped1 = await f.app.send(f.thread, QUESTION, {
      retrieval: { route: SEARCH_ROUTE },
      searchPermission: f.grant(),
      authorizeDisclosure: () => true
    });
    expect(dropped1.status).toBe('failed');
    const revised = 'Eiffel Tower 1889';
    proposedQuery = revised;
    const queryFresh = await f.app.retry(f.thread, dropped1.id, {
      retrievalQuery: revised,
      searchPermission: f.grant({ query: revised }),
      authorizeDisclosure: () => true
    });
    expect(queryFresh).toMatchObject({ status: 'completed', retrieval: { query: revised } });
    expect(queryFresh.recovery).toBeUndefined();
    expect(f.log.filter(item => item.startsWith('search:'))).toEqual([`search:${QUESTION}`, `search:${revised}`]);

    // Changed route forces a fresh search on the new route.
    dropFirst = true;
    proposedQuery = QUESTION;
    const dropped2 = await f.app.send(f.thread, QUESTION, {
      retrieval: { route: SEARCH_ROUTE },
      searchPermission: f.grant(),
      authorizeDisclosure: () => true
    });
    expect(dropped2.status).toBe('failed');
    const routeFresh = await f.app.retry(f.thread, dropped2.id, {
      retrievalRoute: 'alt-search',
      searchPermission: f.grant(),
      authorizeDisclosure: () => true
    });
    expect(routeFresh).toMatchObject({ status: 'completed', request: { retrieval: { route: 'alt-search' } } });
    expect(routeFresh.recovery).toBeUndefined();
    expect(altLog).toEqual([`search:${QUESTION}`]);

    // Explicit freshSearch: true forces a fresh search even with same query and route.
    dropFirst = true;
    const dropped3 = await f.app.send(f.thread, QUESTION, {
      retrieval: { route: SEARCH_ROUTE },
      searchPermission: f.grant(),
      authorizeDisclosure: () => true
    });
    expect(dropped3.status).toBe('failed');
    const searchesBefore = f.log.filter(item => item.startsWith('search:')).length;
    const explicitFresh = await f.app.retry(f.thread, dropped3.id, {
      freshSearch: true,
      searchPermission: f.grant(),
      authorizeDisclosure: () => true
    });
    expect(explicitFresh.status).toBe('completed');
    expect(explicitFresh.recovery).toBeUndefined();
    expect(f.log.filter(item => item.startsWith('search:')).length).toBe(searchesBefore + 1);
  });
});

describe('Poolday client binding: interrupted search recovery, Stop races, live reconnect distinction, and transcript', () => {
  function openPoolday({ onTurn = null } = {}) {
    const log = [];
    const wire = [];
    let connection = 'conn-1';
    let recipient = PEER_A;
    const swarm = {
      getState: () => ({
        consumer: {
          peers: [{
            peerId: connection,
            model: model.id,
            modelIdentity: model.identity,
            identityProtocol: 1,
            admissionProtocol: 2,
            readiness: 'ready',
            hasInference: true,
            availableSlots: 1
          }]
        }
      }),
      verifyPeerIdentity: vi.fn(async id => (id === connection ? recipient : null)),
      connect: async () => {},
      hasProvider: () => true,
      async generate(messages, controls) {
        const current = { connection, recipient };
        const privacyBinding = await binding({ model, privacy: controls.privacy }, [current.recipient]);
        const preview = {
          id: `preview-${wire.length}`,
          operation: 'generate',
          disclosure: 'public',
          providerId: current.connection,
          recipientIdentity: current.recipient,
          modelId: model.id,
          modelIdentity: model.identity,
          adapterIdentities: [],
          privacyBinding,
          expiresAt: Date.now() + 60000
        };
        if (await controls.approve(preview) !== true) throw new Error('Declined');
        await controls.record?.({ stage: 'approved', providerId: current.connection });
        const isAnswer = messages.some(message => message.content.includes('<tool_response>'));
        wire.push({ recipient: current.recipient, connection: current.connection, kind: isAnswer ? 'answer' : 'call', messages: structuredClone(messages) });
        log.push(isAnswer ? 'model:answer' : 'model:call');
        if (onTurn) {
          const custom = await onTurn({ isAnswer, messages, controls, current });
          if (custom !== undefined) return custom;
        }
        const content = isAnswer
          ? ANSWER
          : `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(messages.at(-1).content)}}}\n</tool_call>`;
        controls.signal.throwIfAborted();
        controls.onPartial(content);
        return {
          model: model.id,
          modelIdentity: model.identity,
          provider: 'doppler',
          peerId: current.connection,
          adapterIdentities: [],
          content
        };
      }
    };
    const session = createChatSession({
      storage: memory(),
      service: createChatTestService(),
      models: [model],
      swarm,
      retrieval: { routes: { [SEARCH_ROUTE]: searchRoute(log) } }
    });
    cleanups.push(() => session.close());
    session.setRemoteAnswersEnabled(true);
    const search = {
      available: () => true,
      state: () => ({ state: 'ready', provider: 'brave' }),
      subscribe: listener => { listener(); return () => {}; },
      refresh() {}
    };
    const view = openConversation(session, { search });
    cleanups.push(async () => view.dispose());
    return {
      session,
      view,
      swarm,
      log,
      wire,
      setPeer(nextConnection, nextRecipient) {
        connection = nextConnection;
        recipient = nextRecipient;
      }
    };
  }

  it('produces one search, one single completed visible answer with citations on reconnect, and zero passages to a replacement peer', async () => {
    let dropFirstAnswer = true;
    const p = openPoolday({
      async onTurn({ isAnswer, controls }) {
        if (isAnswer && dropFirstAnswer) {
          dropFirstAnswer = false;
          controls.onPartial(PARTIAL);
          throw new Error('Contributor disconnected');
        }
        return undefined;
      }
    });

    const thread = p.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await p.session.send(thread, 'Private prior context', [{ name: 'secret.txt', text: 'Secret attachment' }]);
    p.log.length = 0;
    p.wire.length = 0;

    p.view.controller.toggleSearch();
    p.view.send(QUESTION);
    await vi.waitFor(() => expect(p.session.getState().activeThread?.attempts.at(-1)?.status).toBe('failed'), { timeout: 10000 });
    const failed = p.session.getState().activeThread.attempts.at(-1);
    expect(p.log).toEqual(['model:call', `search:${QUESTION}`, 'model:answer']);
    expect(p.view.snapshot().messages.at(-1)).toMatchObject({ content: PARTIAL, retry: { attemptId: failed.id, disabled: false } });

    // Replacement peer PEER_B appears before Retry: rejected before any passage is sent.
    p.setPeer('conn-peer-b', PEER_B);
    p.view.controller.retryAttempt(failed.id);
    // Only a computer outside the approved recipients is ready: Retry refuses before dispatch, naming the original computer's absence.
    await vi.waitFor(() => expect(p.view.composer().error).toContain('The computer that started this answer is not available'));
    expect(p.wire.filter(entry => entry.recipient === PEER_B)).toEqual([]);
    expect(p.log.filter(entry => entry.startsWith('search:'))).toHaveLength(1);

    // Turning network answers off blocks recovery before any passage is disclosed.
    p.setPeer('conn-2', PEER_A);
    p.session.setRemoteAnswersEnabled(false);
    await expect(p.session.searchPermissionRequest({ model })).rejects.toThrow('Network answers are off');
    p.session.setRemoteAnswersEnabled(true);

    // Race after searchPermissionRequest: PEER_A was verified for the grant, then PEER_B answers at dispatch -> zero passages to PEER_B.
    const racedAllowed = await p.session.searchPermissionRequest({ model });
    p.setPeer('conn-peer-b-race', PEER_B);
    const racedRefusal = await p.session.retry(thread, failed.id, { search: { ...racedAllowed, query: QUESTION } });
    expect(racedRefusal).toMatchObject({ status: 'failed', error: SEARCH_RECIPIENTS_CHANGED, authorization: null });
    expect(p.wire.filter(entry => entry.recipient === PEER_B)).toEqual([]);
    expect(p.log.filter(entry => entry.startsWith('search:'))).toHaveLength(1);

    // Same verified peer PEER_A reconnects on a new socket conn-2: Retry runs synthesis recovery with one search.
    p.setPeer('conn-2', PEER_A);
    dropFirstAnswer = true;
    const droppedAgainAllowed = await p.session.searchPermissionRequest({ model });
    const droppedAgain = await p.session.send(thread, QUESTION, [], { search: { ...droppedAgainAllowed, query: QUESTION } });
    expect(droppedAgain.status).toBe('failed');
    const searchesBeforeGoodRecovery = p.log.filter(item => item.startsWith('search:')).length;
    p.setPeer('conn-3', PEER_A);
    p.view.controller.clearError();
    p.view.controller.retryAttempt(droppedAgain.id);
    await vi.waitFor(() => expect(p.session.getState().activeThread?.attempts.at(-1)?.status).toBe('completed'), { timeout: 10000 });

    const recovered = p.session.getState().activeThread.attempts.at(-1);
    expect(recovered.retryOf).toBe(droppedAgain.id);
    expect(recovered.id).not.toBe(droppedAgain.id);
    expect(recovered.recovery).toMatchObject({
      kind: 'synthesis-from-sources',
      sourceAttemptId: droppedAgain.id,
      sourceContextDigest: droppedAgain.retrieval.context.digest
    });
    expect(recovered.searchPermission.id).not.toBe(droppedAgain.searchPermission.id);
    expect(p.log.filter(item => item.startsWith('search:'))).toHaveLength(searchesBeforeGoodRecovery);

    // Check actual wire messages sent to PEER_A on conn-3: exact tool-exchange answer turn, zero private history.
    const recoveredTurn = p.wire.at(-1);
    expect(recoveredTurn).toMatchObject({ recipient: PEER_A, connection: 'conn-3', kind: 'answer' });
    expect(recoveredTurn.messages).toEqual([
      { role: 'user', content: QUESTION },
      { role: 'assistant', content: `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(QUESTION)}}}\n</tool_call>` },
      { role: 'user', content: `<tool_response>\n${renderSourceContext(droppedAgain.retrieval.sources)}\n</tool_response>` }
    ]);
    expect(JSON.stringify(recoveredTurn.messages)).not.toMatch(/Private prior|Secret attachment/);

    // Visible Poolday transcript shows ONE single completed answer for the recovered search question (failed partial collapsed).
    const rows = p.view.snapshot().messages;
    const searchQuestionIndex = rows.findLastIndex(row => row.role === 'user' && row.content === QUESTION);
    const visibleAnswers = rows.slice(searchQuestionIndex + 1);
    expect(visibleAnswers).toHaveLength(1);
    expect(visibleAnswers[0]).toMatchObject({
      role: 'assistant',
      attemptId: recovered.id,
      content: ANSWER,
      sources: [{ number: 1, title: 'Eiffel Tower', url: 'https://fixed.example/eiffel' }]
    });
    expect(visibleAnswers[0].markdownTargets.map(([marker]) => marker)).toContain('1');
    expect(visibleAnswers[0].previousAttempts).toHaveLength(1);
    expect(recovered.retrieval.verification.summary).toMatchObject({ citedClaims: 1, supported: 1 });
  }, 30000);

  it('distinguishes live-attempt reconnecting from a new synthesis attempt and handles Stop races cleanly', async () => {
    let phase = 'live-reconnect';
    const recoveryEntered = Promise.withResolvers();
    const recoveryGate = Promise.withResolvers();
    let liveRibbonStatus = null;
    const p = openPoolday({
      async onTurn({ isAnswer, controls, current }) {
        if (!isAnswer) return undefined;
        if (phase === 'live-reconnect') {
          controls.onPartial(PARTIAL);
          controls.onDelivery?.('reconnecting');
          liveRibbonStatus = projectExecutionRibbon(p.session.getState()).status;
          controls.onDelivery?.('connected');
          controls.onPartial('in 1889 [1].');
          return {
            model: model.id,
            modelIdentity: model.identity,
            provider: 'doppler',
            peerId: current.connection,
            adapterIdentities: [],
            content: ANSWER
          };
        }
        if (phase === 'drop') {
          phase = 'hold-recovery';
          controls.onPartial(PARTIAL);
          throw new Error('Contributor disconnected');
        }
        if (phase === 'hold-recovery') {
          controls.onPartial('Recovered ');
          recoveryEntered.resolve();
          await recoveryGate.promise;
          controls.signal.throwIfAborted();
          controls.onPartial('in 1889 [1].');
          return {
            model: model.id,
            modelIdentity: model.identity,
            provider: 'doppler',
            peerId: current.connection,
            adapterIdentities: [],
            content: 'Recovered in 1889 [1].'
          };
        }
        return undefined;
      }
    });

    const thread = p.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    const liveAllowed = await p.session.searchPermissionRequest({ model });
    const liveDone = await p.session.send(thread, QUESTION, [], { search: liveAllowed });
    expect(liveRibbonStatus).toBe('reconnecting');
    expect(liveDone.status).toBe('completed');
    expect(liveDone.recovery).toBeUndefined();
    expect(p.session.getState().activeThread.attempts).toHaveLength(1);

    // Now drop connection after partial answer, start recovery, then press Stop during recovery streaming.
    phase = 'drop';
    const dropAllowed = await p.session.searchPermissionRequest({ model });
    const dropped = await p.session.send(thread, QUESTION, [], { search: dropAllowed });
    expect(dropped.status).toBe('failed');
    const searchesBeforeStop = p.log.filter(item => item.startsWith('search:')).length;

    const retryAllowed = await p.session.searchPermissionRequest({ model });
    const pendingRecovery = p.session.retry(thread, dropped.id, { search: { ...retryAllowed, query: QUESTION } });
    await recoveryEntered.promise;
    const cancelling = p.session.cancel(thread);
    recoveryGate.resolve();
    await cancelling;
    const stoppedRecovery = await pendingRecovery;
    expect(stoppedRecovery).toMatchObject({
      status: 'cancelled',
      error: 'Response stopped',
      retryOf: dropped.id,
      recovery: { kind: 'synthesis-from-sources', sourceAttemptId: dropped.id },
      retrieval: { outcome: 'retrieved' }
    });
    expect(p.log.filter(item => item.startsWith('search:'))).toHaveLength(searchesBeforeStop);
    // Because recovery was cancelled (not completed), the earlier dropped partial stays visible in the transcript.
    expect(p.view.snapshot().messages.some(row => row.attemptId === dropped.id && row.content === PARTIAL)).toBe(true);

    // Retrying after Stop runs a fresh search.
    phase = 'complete';
    const freshAllowed = await p.session.searchPermissionRequest({ model });
    const freshDone = await p.session.retry(thread, stoppedRecovery.id, { search: { ...freshAllowed, query: QUESTION } });
    expect(freshDone.status).toBe('completed');
    expect(freshDone.recovery).toBeUndefined();
    expect(p.log.filter(item => item.startsWith('search:'))).toHaveLength(searchesBeforeStop + 1);
  }, 30000);
});
