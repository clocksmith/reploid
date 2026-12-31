// REP-8 retrieval through the chat request contract and host session. Execution is injected; retrieval uses the
// deterministic fixed-document provider. These are software contract checks, not answer-quality evidence.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { createFixedSearchProvider, createLexicalSupportChecker, renderSourceContext } from '../../packages/reploid/src/retrieval/index.js';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { orderedPartitionDisclosure } from '../../packages/reploid/src/mesh/partitions/partition-grants.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';
import policy from '../../packages/reploid/src/retrieval/policy.json' with { type: 'json' };

// Public partition routes need an owner-reviewed release (shared/config/partition-releases.json, empty when
// checked in; docs/partition-releases.json). The injected ordered route below is approved so the host admits it.
const releases = vi.hoisted(() => []);
vi.mock('../../shared/config/partition-releases.json', () => ({ default: { approvals: releases } }));

const sha = text => 'sha256:' + createHash('sha256').update(text).digest('hex');
const DOCUMENTS = [
  { id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: 'The Eiffel Tower in Paris was completed in 1889.' },
  { id: 'fixed:louvre', url: 'https://fixed.example/louvre', title: 'Louvre Museum', text: 'The Louvre in Paris is the most visited art museum in the world.' }
];
const QUESTION = 'When was the Eiffel Tower in Paris completed?';
const ANSWER = 'The Eiffel Tower was completed in 1889 [1]. It is the tallest structure in Paris.';
const model = { id: 'model-a', name: 'Model A', identity: 'sha256:' + 'a'.repeat(64) };
const localDisclosure = ({ id, version }) => ({ schema: 'reploid.auxiliary-path/v1', id, version, hops: [] });
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const fixedPorts = () => {
  const provider = createFixedSearchProvider({ documents: DOCUMENTS, now: () => 1760000000000 });
  return { provider, extractor: provider, supportChecker: createLexicalSupportChecker() };
};
const result = (request, content) => ({ threadId: request.threadId, attemptId: request.attemptId, modelId: request.model.id,
  modelIdentity: request.model.identity, adapterIdentities: [], content });
function fixture({ retrieval = fixedPorts(), answer = ANSWER, hold = null } = {}) {
  let data;
  const executed = [], store = { load: () => data, save: value => { data = structuredClone(value); } };
  const execute = vi.fn(async request => { executed.push(structuredClone(request)); await hold?.(); return result(request, answer); });
  const options = { meshId: 'mesh', participantId: 'alice', store, execute, retrieval };
  return { app: createChatWorkspace(options), options, store, executed, execute };
}

describe('retrieval-backed chat requests', () => {
  it('keeps a pending search and Retry bound to the service reviewed at Send', async () => {
    let version = 'A';
    const search = vi.fn(async () => []);
    const provider = { id: 'personal-search', get version() { return version; }, search, describeDisclosure: localDisclosure };
    const { app } = fixture({ retrieval: { provider } });
    const thread = app.createThread({ model, privacy: openPolicy });
    const stop = app.observe(() => { if (app.view().threads[0]?.attempts.length) version = 'B'; });
    const attempt = await app.send(thread, QUESTION, { retrieval: {} });
    expect(attempt.status).toBe('failed');
    expect(search).not.toHaveBeenCalled();
    expect(() => app.retry(thread, attempt.id)).toThrow('Search destination changed');
    stop(); await app.close();
  });

  it('sends the numbered sources with the question, verifies citations and keeps provenance across reload', async () => {
    const { app, options, store, executed } = fixture();
    const thread = app.createThread({ model });
    const attempt = await app.send(thread, QUESTION, { retrieval: { limits: { maxResults: 2 } } });
    expect(attempt.status).toBe('completed');
    expect(attempt.request.retrieval).toEqual({ query: QUESTION,
      limits: { maxResults: 2, maxSourceCharacters: 1200, maxContextCharacters: 6000, timeoutMs: 10000 } });
    const record = attempt.retrieval;
    expect(record).toMatchObject({ outcome: 'retrieved', query: QUESTION, error: null });
    expect(record.sources.map(source => [source.number, source.sourceId, source.contentHash]))
      .toEqual([[1, 'fixed:eiffel', sha(DOCUMENTS[0].text)], [2, 'fixed:louvre', sha(DOCUMENTS[1].text)]]);

    // Executors receive the sources inside the question, never the opt-in itself; the thread keeps the typed text.
    const context = renderSourceContext(record.sources);
    expect(executed).toHaveLength(1); expect(executed[0]).not.toHaveProperty('retrieval');
    expect(executed[0].messages).toEqual([{ role: 'user', content: `${context}\n\nQuestion: ${QUESTION}` }]);
    expect(sha(context)).toBe(record.context.digest);
    expect(app.getState().threads[0].messages[0]).toMatchObject({ role: 'user', content: QUESTION });

    expect(record.verification.claims.map(claim => [claim.text, claim.citations.map(citation => [citation.sourceId, citation.support.verdict])]))
      .toEqual([['The Eiffel Tower was completed in 1889.', [['fixed:eiffel', 'supported']]], ['It is the tallest structure in Paris.', []]]);
    expect(record.verification.flags).toEqual([{ kind: 'uncited-claim', claim: 1 }]);

    // Reload: provenance, the disclosed context's digest and verification come back unchanged, with or without a provider.
    const saved = structuredClone(store.load()); await app.close();
    for (const retrieval of [fixedPorts(), null]) {
      const restored = createChatWorkspace({ ...options, retrieval, store: { load: () => structuredClone(saved), save() {} } });
      const again = restored.getState().threads[0].attempts[0].retrieval;
      expect(again).toEqual(record);
      expect(sha(renderSourceContext(again.sources))).toBe(again.context.digest);
      await restored.close();
    }
    // A follow-up without a new search retains its earlier evidence under the new Send, but not the instruction to answer
    // from it alone: that would stop the model from searching for a new question.
    const follow = fixture();
    const second = follow.app.createThread({ model });
    await follow.app.send(second, QUESTION, { retrieval: {} }); await follow.app.send(second, 'Thanks');
    const asked = follow.executed[0].messages[0].content, from = asked.indexOf('\n\nSources:');
    expect(asked.slice(0, from)).toContain('nothing else');
    expect(follow.executed[1].messages).toEqual([{ role: 'user', content: policy.context.followUpInstructions + asked.slice(from) },
      { role: 'assistant', content: ANSWER }, { role: 'user', content: 'Thanks' }]);
    expect(policy.context.followUpInstructions).not.toContain('nothing else');
    // The same for sources found before the instructions last changed: their digest covers the earlier text.
    const before = structuredClone(follow.store.load()), old = before.threads[0].attempts[0].retrieval, [version] = Object.keys(policy.context.earlierInstructions);
    old.policy.version = version; old.context.digest = sha(renderSourceContext(old.sources, policy, version));
    const sent = [], older = createChatWorkspace({ ...follow.options, retrieval: null, store: { load: () => before, save() {} },
      execute: async request => { sent.push(structuredClone(request.messages)); return result(request, 'Paris'); } });
    expect(await older.send(second, 'Which city is it in?')).toMatchObject({ status: 'completed' });
    expect(sent[0][0].content).toBe(policy.context.followUpInstructions + asked.slice(from));
    await older.close();
    expect(follow.app.getState().threads[0].attempts[1]).not.toHaveProperty('retrieval');
    await follow.app.close();
  });

  it('sends one set of sources at a time: its own when it searches, otherwise the latest', async () => {
    const f = fixture(), thread = f.app.createThread({ model }), LOUVRE = 'Which art museum in Paris is the most visited?';
    const sources = messages => messages.filter(message => message.role === 'user').map(message => message.content.startsWith('Question') ? 0
      : message.content.split('https://fixed.example/').length - 1);
    await f.app.send(thread, QUESTION, { retrieval: { mode: 'first' } }); await f.app.send(thread, LOUVRE, { retrieval: { mode: 'first' } });
    await f.app.send(thread, QUESTION, { retrieval: { mode: 'first' } }); await f.app.send(thread, 'Thanks');
    const sent = f.executed.map(request => request.messages);
    expect(sources(sent[0])[0]).toBeGreaterThan(0);
    expect(sources(sent[1])).toEqual([0, expect.any(Number)]); expect(sources(sent[1])[1]).toBeGreaterThan(0);
    expect(sources(sent[2])).toEqual([0, 0, expect.any(Number)]); expect(sources(sent[2])[2]).toBeGreaterThan(0);
    // Every earlier question and answer is still there, as typed and as given.
    expect(sent[2].slice(0, 4)).toEqual([{ role: 'user', content: QUESTION }, { role: 'assistant', content: ANSWER },
      { role: 'user', content: LOUVRE }, { role: 'assistant', content: ANSWER }]);
    expect(sources(sent[3])).toEqual([0, 0, sources(sent[2])[2], 0]);
    await f.app.close();
  });

  it('retains checked source context after reload without a search provider, including on retry', async () => {
    const first = fixture(), thread = first.app.createThread({ model,
      systemContext: { content: 'Be concise.', metadata: {} } });
    await first.app.send(thread, QUESTION, { retrieval: {} });
    const saved = structuredClone(first.store.load()); await first.app.close();
    const inputs = [];
    const restored = createChatWorkspace({ ...first.options, retrieval: null,
      store: { load: () => saved, save() {} }, execute: async request => {
        inputs.push(structuredClone(request));
        if (inputs.length === 1) throw new Error('Provider left');
        return result(request, 'Paris');
      } });
    const failed = await restored.send(thread, 'Which city is it in?');
    expect(failed.status).toBe('failed');
    expect(inputs[0].messages[0]).toEqual({ role: 'system', content: 'Be concise.' });
    expect(inputs[0].messages[1].content).toContain(DOCUMENTS[0].text);
    expect(inputs[0].messages.at(-1).content).toBe('Which city is it in?');
    const retried = await restored.retry(thread, failed.id);
    expect(retried.status).toBe('completed');
    expect(inputs[1].messages).toEqual(inputs[0].messages);
    expect(retried.request.messages).toEqual(inputs[1].messages);
    await restored.close();
  });

  it('never imports another conversation or discloses corrupted retained passages', async () => {
    const first = fixture(), thread = first.app.createThread({ model });
    await first.app.send(thread, QUESTION, { retrieval: {} });
    const other = first.app.createThread({ model });
    await first.app.send(other, 'Hello');
    expect(first.executed.at(-1).messages).toEqual([{ role: 'user', content: 'Hello' }]);
    const saved = structuredClone(first.store.load()); await first.app.close();
    saved.threads[0].attempts[0].retrieval.sources[0].passage = 'Altered evidence';
    const execute = vi.fn();
    const restored = createChatWorkspace({ ...first.options, execute,
      store: { load: () => saved, save() {} } });
    const attempt = await restored.send(thread, 'Which city?');
    expect(attempt).toMatchObject({ status: 'failed', error: 'Retrieved context does not match its recorded digest' });
    expect(execute).not.toHaveBeenCalled();
    await restored.close();
  });

  it('fails the attempt explicitly when retrieval fails, invents no source and dispatches nothing', async () => {
    const throwing = { id: 'test.provider', version: '1', describeDisclosure: localDisclosure, search: async () => { throw new Error('HTTP 503'); } };
    for (const [retrieval, code, error] of [
      [{ provider: throwing }, 'provider-error', 'Could not retrieve sources: the search provider failed.'],
      [fixedPorts(), 'no-results', 'Could not retrieve sources: the search returned no results.']]) {
      const { app, execute } = fixture({ retrieval });
      const thread = app.createThread({ model });
      const attempt = await app.send(thread, code === 'no-results' ? 'zebra quasar nebula' : QUESTION, { retrieval: {} });
      expect(attempt).toMatchObject({ status: 'failed', error, authorization: null });
      expect(attempt.retrieval).toMatchObject({ outcome: code === 'no-results' ? 'empty' : 'failed', error: { code },
        sources: [], context: null, verification: null });
      expect(execute).not.toHaveBeenCalled();
      expect(app.getState().threads[0].messages[1]).toMatchObject({ role: 'assistant', content: '', status: 'failed' });
      await app.close();
    }
  });

  it('streams retrieval stages before execution and dispatches only the pages completed within the deadline', async () => {
    const fixed = createFixedSearchProvider({ documents: DOCUMENTS, now: () => 1760000000000 });
    let release;
    const { app, execute, executed } = fixture({ retrieval: { provider: fixed, extractor: { id: 'partial', version: '1', describeDisclosure: localDisclosure,
      async extract(input) {
        const value = await fixed.extract(input);
        return input.source.sourceId === 'fixed:eiffel' ? value : new Promise(resolve => { release = () => resolve(value); });
      } } } });
    const seen = []; const unsubscribe = app.subscribe(state => {
      const attempt = state.threads[0]?.attempts[0];
      if (attempt?.retrieval?.outcome === 'pending' && attempt.retrieval.progress) seen.push(structuredClone(attempt.retrieval.progress));
    });
    const thread = app.createThread({ model });
    const pending = app.send(thread, QUESTION, { retrieval: { limits: { timeoutMs: 100 } } });
    await vi.waitFor(() => expect(seen.some(progress => progress.stage === 'extraction' && progress.available === 1)).toBe(true), { interval: 5 });
    expect(execute).not.toHaveBeenCalled();
    const done = await pending;
    expect(done).toMatchObject({ status: 'completed', retrieval: { outcome: 'retrieved', partial: true } });
    expect(seen[0].stage).toBe('search');
    expect(done.retrieval.sources.map(source => source.sourceId)).toEqual(['fixed:eiffel']);
    expect(executed).toHaveLength(1); expect(executed[0].messages[0].content).not.toContain('Louvre');
    const retained = structuredClone(app.getState()); release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(app.getState()).toEqual(retained);
    unsubscribe(); await app.close();
  });

  it('marks a retrieval pending at reload as interrupted, and a stop during retrieval cancels only that attempt', async () => {
    const hanging = { id: 'test.provider', version: '1', describeDisclosure: localDisclosure, search: (query, limits, signal) => new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })) };
    const { app, options, store, execute } = fixture({ retrieval: { provider: hanging } });
    const thread = app.createThread({ model });
    const pending = app.send(thread, QUESTION, { retrieval: {} });
    await vi.waitFor(() => expect(store.load().threads[0].attempts[0].retrieval.outcome).toBe('pending'));
    const restored = createChatWorkspace({ ...options, store: { load: () => structuredClone(store.load()), save() {} } });
    expect(restored.getState().threads[0].attempts[0]).toMatchObject({ status: 'interrupted',
      retrieval: { outcome: 'interrupted', error: { code: 'interrupted' }, sources: [] } });
    await restored.close();

    await app.cancel(thread);
    expect(await pending).toMatchObject({ status: 'cancelled', retrieval: { outcome: 'cancelled', sources: [] } });
    expect(execute).not.toHaveBeenCalled();
    await app.close();
  });

  it('keeps cancelled provenance across reload and retrieves afresh from a replacement provider on explicit retry', async () => {
    let release, dispatched;
    const gate = new Promise(resolve => { release = resolve; });
    const first = fixture({ hold: () => gate });
    const thread = first.app.createThread({ model });
    const pending = first.app.send(thread, QUESTION, { retrieval: {} });
    await vi.waitFor(() => expect(first.executed).toHaveLength(1));
    dispatched = structuredClone(first.executed[0]);
    const original = structuredClone(first.store.load().threads[0].attempts[0].retrieval);
    const cancelling = first.app.cancel(thread);
    release();
    await cancelling;
    expect(await pending).toMatchObject({ status: 'cancelled' });
    const saved = structuredClone(first.store.load());
    await first.app.close();

    const documents = DOCUMENTS.map(document => document.id === 'fixed:eiffel'
      ? { ...document, text: 'The Eiffel Tower in Paris was completed in 1890.' } : document);
    const provider = createFixedSearchProvider({ documents, now: () => 1760000000001 });
    const execute = vi.fn(async request => result(request, 'The Eiffel Tower was completed in 1890 [1].'));
    const restored = createChatWorkspace({ ...first.options, execute,
      retrieval: { provider, extractor: provider }, store: { load: () => saved, save() {} } });
    expect(execute).not.toHaveBeenCalled();
    const oldAttempt = restored.getState().threads[0].attempts[0];
    expect(oldAttempt.status).toBe('cancelled');
    expect(oldAttempt.retrieval.sources).toEqual(original.sources);
    expect(oldAttempt.retrieval.context).toEqual(original.context);
    const retried = await restored.retry(thread, oldAttempt.id);
    expect(retried).toMatchObject({ status: 'completed', retryOf: oldAttempt.id });
    expect(retried.id).not.toBe(oldAttempt.id);
    expect(retried.retrieval.context.digest).not.toBe(original.context.digest);
    expect(execute.mock.calls[0][0].messages[0].content).toContain('completed in 1890');
    expect(dispatched.messages[0].content).toContain('completed in 1889');
    expect(restored.getState().threads[0].attempts[0].retrieval.sources).toEqual(original.sources);
    await restored.close();
  });

  it('retries with a fresh retrieval in a new attempt and refuses retrieval without configured ports', async () => {
    let fail = true;
    const provider = createFixedSearchProvider({ documents: DOCUMENTS, now: () => 1760000000000 });
    const flaky = { id: provider.id, version: provider.version, describeDisclosure: localDisclosure, search: (...input) => fail ? Promise.reject(new Error('down')) : provider.search(...input) };
    const { app } = fixture({ retrieval: { provider: flaky } });
    const thread = app.createThread({ model });
    const first = await app.send(thread, QUESTION, { retrieval: {} });
    expect(first.retrieval.outcome).toBe('failed');
    fail = false;
    const second = await app.retry(thread, first.id);
    expect(second).toMatchObject({ status: 'completed', retryOf: first.id, retrieval: { outcome: 'retrieved' } });
    expect(app.getState().threads[0].attempts.map(attempt => attempt.retrieval.outcome)).toEqual(['failed', 'retrieved']);
    await app.close();

    const plain = fixture({ retrieval: null }), other = plain.app.createThread({ model });
    expect(() => plain.app.send(other, QUESTION, { retrieval: {} })).toThrow('Retrieval is not configured');
    expect(plain.app.getState().threads[0].messages).toEqual([]);
    await plain.app.close();
    const limited = fixture(), bounded = limited.app.createThread({ model });
    expect(() => limited.app.send(bounded, QUESTION, { retrieval: { limits: { maxResults: 99 } } })).toThrow('maxResults is outside the policy limit');
    expect(limited.app.getState().threads[0].messages).toEqual([]);
    await limited.app.close();
  });

  it.each(['stop', 'deadline'])('preserves %s during citation checking across reload and permits a fresh retry', async action => {
    vi.useFakeTimers();
    let release;
    const check = vi.fn(() => new Promise(resolve => { release = resolve; }));
    const { app, options, store, execute } = fixture({ retrieval: { ...fixedPorts(),
      supportChecker: { id: 'held-checker', version: '1', describeDisclosure: localDisclosure, check } } });
    let restored;
    try {
      const thread = app.createThread({ model });
      const pending = app.send(thread, QUESTION, { retrieval: {} });
      await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
      if (action === 'stop') await app.cancel(thread);
      else await vi.advanceTimersToNextTimerAsync();
      const attempt = await pending;
      expect(attempt.status).toBe(action === 'stop' ? 'cancelled' : 'failed');
      expect(attempt.error).toContain(action === 'stop' ? 'Response stopped' : 'timed out');
      expect(attempt.retrieval.verification.summary.unverified).toBe(1);
      expect(app.getState().threads[0].messages.at(-1)).toMatchObject({ content: ANSWER, status: attempt.status });

      const retained = structuredClone(store.load());
      release({ verdict: 'supported', reason: 'Late checker result.' });
      await vi.runAllTimersAsync();
      expect(store.load()).toEqual(retained);
      await app.close();
      restored = createChatWorkspace({ ...options, retrieval: fixedPorts() });
      expect(restored.getState().threads[0].attempts[0]).toEqual(attempt);
      expect(execute).toHaveBeenCalledOnce(); // Reload never silently resends.
      const retry = await restored.retry(thread, attempt.id);
      expect(retry).toMatchObject({ status: 'completed', retryOf: attempt.id });
      expect(retry.id).not.toBe(attempt.id);
      expect(restored.getState().threads[0].attempts[0]).toEqual(attempt);
    } finally {
      release?.({ verdict: 'unverified', reason: 'Test cleanup.' });
      await app.close(); await restored?.close(); vi.useRealTimers();
    }
  });
});

const peer = c => 'peer:' + c.repeat(24), digest = c => 'sha256:' + c.repeat(64);
const REQUESTER = peer('d'), STAGES = [peer('0'), peer('1'), peer('2')];
const route = { schema: 'reploid.partition-route/v1', modelId: 'ordered', modelIdentity: digest('a'), planId: digest('b'),
  activation: { schema: 'doppler.activation-tensor/v1', dtype: 'f32', hiddenSize: 8, precision: 'f32', components: 1, elementStrideBytes: 4 },
  stages: STAGES.map((participantId, index) => ({ index, participantId, transportId: `transport-${index}`, residentId: `resident-${index}`, executionId: `execution-${index}` })) };
const ordered = { id: 'ordered', name: 'Ordered model', identity: route.modelIdentity, provider: 'doppler', availability: 'ready', adapters: [],
  selectionId: 'ordered/partition/' + route.planId, partition: { schema: 'reploid.partition-selection/v2', planId: route.planId, coordinatorId: STAGES[0], route } };
releases.push({ modelId: ordered.id, modelIdentity: ordered.identity, adapterIdentities: [], partition: ordered.partition,
  evidence: 'test-fixture://chat-retrieval' });
/** Injected ordered execution: the workspace authorizes first; only then is the disclosure recorded. */
function orderedRoute() {
  const disclosed = [];
  return { disclosed, getModels: () => [structuredClone(ordered)], subscribe: () => () => {},
    async generate(request, controls) {
      const { threadId, attemptId } = request;
      const identity = { schema: 'reploid.partition-attempt/v2', route, requesterId: REQUESTER, threadId, attemptId, placementGeneration: 0 };
      const disclosure = orderedPartitionDisclosure(identity);
      const approved = await controls.requestApproval({ id: 'preview-' + attemptId, threadId, attemptId, operation: 'generate-partition',
        peerId: STAGES[0], recipientIdentity: STAGES[0], ...structuredClone(ordered.partition), modelId: ordered.id,
        modelIdentity: ordered.identity, adapterIdentities: [], disclosure, privacyBinding: await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: STAGES, route })),
        expiresAt: Date.now() + 60000,
        input: { messages: structuredClone(request.messages), recipients: [...new Set([...disclosure.tokenRecipients, ...disclosure.outputRecipients])] } });
      if (approved !== true) throw Error('Ordered disclosure declined or expired');
      disclosed.push(structuredClone(request.messages));
      controls.onState({ threadId, attemptId, status: 'executing', execution: { placement: 'ordered-layer-partition', identity } });
      controls.onDelta({ threadId, attemptId, sequence: 0, text: ANSWER });
      return { threadId, attemptId, modelId: ordered.id, modelIdentity: ordered.identity, adapterIdentities: [], content: ANSWER,
        execution: { schema: 'reploid.mesh.partition-summary/v2', identity, stopReason: 'eos-token' } };
    } };
}
const sessions = [];
afterEach(async () => { for (const session of sessions.splice(0)) await session.close(); });

describe('host retrieval plumbing and disclosure', () => {
  it('network-off rejects before retrieval; enabled search binds verified recipients without a popup', async () => {
    const partitions = orderedRoute();
    const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), partitions, retrieval: fixedPorts(),
      requesterIdentity: () => REQUESTER });
    sessions.push(session);
    session.setRemoteAnswersEnabled(false);
    const thread = session.createThread({ model: ordered, privacy: openPolicy });
    expect(() => session.send(thread, QUESTION, [], { retrieval: {} })).toThrow('Network answers are off');
    expect(partitions.disclosed).toEqual([]);
    expect(session.getState().threads[0].attempts).toEqual([]);
    session.setRemoteAnswersEnabled(true);
    const statuses = [];
    const unsubscribe = session.subscribe(state => statuses.push(state.threads[0]?.attempts.at(-1)?.status));
    const done = await session.send(thread, QUESTION, [{ name: 'notes.txt', text: 'My private notes about Paris.' }], { retrieval: {} });
    unsubscribe();
    expect(statuses).not.toContain('approval');
    expect(done.retrieval).toMatchObject({ outcome: 'retrieved', query: QUESTION });
    expect(done).toMatchObject({ status: 'completed', authorization: { kind: 'permission', recipients: STAGES } });
    expect(partitions.disclosed).toHaveLength(1);
    const sent = partitions.disclosed[0].at(-1).content;
    expect(sent.startsWith(renderSourceContext(done.retrieval.sources))).toBe(true);
    expect(sent).toContain('[1] Eiffel Tower\nhttps://fixed.example/eiffel');
    expect(sent).toContain('My private notes about Paris.');
    expect(done.retrieval.verification.summary).toMatchObject({ claims: 2, citedClaims: 1, supported: 1 });

    expect(() => createChatSession({ storage: memoryStorage(), service: createChatTestService(), retrieval: { provider: {} } }))
      .toThrow('Retrieval requires a search provider');
  });
});
