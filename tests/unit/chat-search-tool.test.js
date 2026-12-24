// @vitest-environment happy-dom
// Poolday search as the web_search tool: model calls → Poolday authorizes the query → the existing search route runs it →
// results return to the same model → the model answers with citations. The workspace runs it on the shared execution
// engine (packages/reploid/src/agent/tool-exchange.js); the host session carries the tool turn as text over its ordinary
// inference route. Search runs over fixed documents and model output is injected: contract checks, not answer quality.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { createSearchPermission, searchPermissionWording } from '../../packages/reploid/src/chat/search-permission.js';
import { WEB_SEARCH_TOOL, createFixedSearchProvider, createLexicalSupportChecker, renderSourceContext, webSearchToolSchema } from '../../packages/reploid/src/retrieval/index.js';
import { createChatSession, SEARCH_ROUTE } from '../../apps/poolday/host/chat-session.js';
import { renderToolTurn, toolTransportFor } from '../../apps/poolday/host/tool-transport.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { createChatTestService } from '../fixtures/chat-service.js';

const peer = c => 'peer:' + c.repeat(24), digest = c => 'sha256:' + c.repeat(64);
const DOCUMENTS = [{ id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: 'The Eiffel Tower in Paris was completed in 1889.' }];
const QUESTION = 'When was the Eiffel Tower completed?';
const ANSWER = 'It was completed in 1889 [1].';
const model = { id: 'single', name: 'Single', provider: 'doppler', identity: digest('c'), adapters: [] };
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const wording = () => searchPermissionWording('brave');
const result = (request, content) => ({ threadId: request.threadId, attemptId: request.attemptId, modelId: request.model.id,
  modelIdentity: request.model.identity, adapterIdentities: [], content });
const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); document.body.replaceChildren(); });

/** A search-answer route over fixed documents that records each query it is sent. */
function searchRoute(log, { hold = null, available, searchProvider = 'brave' } = {}) {
  const fixed = createFixedSearchProvider({ documents: DOCUMENTS, now: () => 1760000000000 });
  return { provider: { ...fixed, searchProvider, ...(searchProvider === 'brave' ? {} : { searchServer: 'en.wikipedia.org' }), async search(query, ...rest) { log.push(`search:${query}`); await hold?.(rest[1]); return fixed.search(query, ...rest); } },
    extractor: fixed, supportChecker: createLexicalSupportChecker(), permission: 'search-answer', ...(available ? { available } : {}) };
}

describe('workspace: a search-backed answer is one web_search exchange', () => {
  /** `model(request)` plays the model on a route that carries a tool turn: it returns the calls of a tool turn. */
  function workspace({ toolCalling = () => 'text', authorizeTool = null, model: play = request => [{ name: WEB_SEARCH_TOOL, args: { query: request.messages.at(-1).content } }],
    hold = null, searchHold = null, networkId } = {}) {
    let data; const log = [], executed = [];
    const execute = vi.fn(async (request, controls) => {
      executed.push(structuredClone(request));
      const asking = request.toolChoice !== undefined && request.toolChoice !== 'none';
      log.push(asking ? 'model:call' : 'model:answer');
      await hold?.(request, controls);
      if (asking) return { ...result(request, ''), toolCalls: play(request) };
      controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: ANSWER });
      return result(request, ANSWER);
    });
    const app = createChatWorkspace({ meshId: 'mesh', participantId: 'alice', store: { load: () => data, save: value => { data = structuredClone(value); } },
      retrieval: { routes: { [SEARCH_ROUTE]: searchRoute(log, { hold: searchHold }) } }, execute, toolCalling,
      ...(networkId ? { networkId } : {}),
      ...(authorizeTool ? { authorizeTool: call => { log.push(`authorize:${call.args.query}`); return authorizeTool(call); } } : {}) });
    cleanups.push(() => app.close());
    const thread = app.createThread({ model, purpose: 'Private purpose', systemContext: { content: 'Private app context', metadata: {} } });
    const grant = (overrides = {}) => createSearchPermission({ id: crypto.randomUUID(), networkId: 'mesh', threadId: thread, searchProvider: 'brave',
      query: QUESTION, recipients: [], wording: wording(), source: 'send', grantedAt: Date.now(), ...overrides });
    const send = (content = QUESTION, overrides = {}) => app.send(thread, content, { retrieval: { route: SEARCH_ROUTE }, searchPermission: grant({ query: content, ...overrides }) });
    return { app, thread, log, executed, execute, grant, send, stored: () => data };
  }

  it('asks the model before it searches, then returns the sources to the same model, which answers with checked citations', async () => {
    const f = workspace({ authorizeTool: () => true });
    await f.app.send(f.thread, 'My earlier private question');
    f.log.length = 0; f.executed.length = 0;
    const attempt = await f.send();
    expect(attempt.status).toBe('completed');
    // Order: the model is asked, names the tool, the host authorizes the query, the route searches, the model answers.
    expect(f.log).toEqual(['model:call', `authorize:${QUESTION}`, `search:${QUESTION}`, 'model:answer']);
    const [call, answer] = f.executed;
    // The tool turn carries only the current question and the tool offer: no history, purpose, context prompt or opt-in.
    expect(call).toMatchObject({ attemptId: `${attempt.id}.tool`, toolChoice: { name: WEB_SEARCH_TOOL }, tools: [webSearchToolSchema()],
      messages: [{ role: 'user', content: QUESTION }] });
    expect(call).not.toHaveProperty('retrieval');
    // The answer turn is the same conversation with the call and its result, for the same model, under the attempt's identity.
    expect(answer).toMatchObject({ attemptId: attempt.id, toolChoice: 'none', tools: [], model: call.model });
    expect(answer.messages).toEqual([{ role: 'user', content: QUESTION },
      { role: 'assistant', content: '', toolCalls: [{ id: `${attempt.id}.search`, name: WEB_SEARCH_TOOL, args: { query: QUESTION } }] },
      { role: 'tool', name: WEB_SEARCH_TOOL, tool_call_id: `${attempt.id}.search`, content: renderSourceContext(attempt.retrieval.sources) }]);
    expect(JSON.stringify(f.executed)).not.toMatch(/Private|earlier private/);
    expect(attempt.toolCall).toMatchObject({ schema: 'reploid.chat-tool-call/v1', name: WEB_SEARCH_TOOL, choice: 'required', origin: 'model', transport: 'text',
      proposedQuery: null, query: QUESTION, status: 'completed' });
    expect(attempt.toolCall.events.filter(type => /^(provider|tool)\./.test(type)))
      .toEqual(['provider.started', 'provider.completed', 'tool.started', 'tool.completed', 'provider.started', 'provider.completed']);
    // Existing records: provenance, context digest, verification and the answer text (never the call text).
    expect(attempt.retrieval).toMatchObject({ outcome: 'retrieved', query: QUESTION, sources: [{ number: 1, sourceId: 'fixed:eiffel' }] });
    expect(attempt.retrieval.verification.claims[0].citations.map(citation => [citation.sourceId, citation.support.verdict])).toEqual([['fixed:eiffel', 'supported']]);
    expect(f.app.getState().threads[0].messages.at(-1)).toMatchObject({ role: 'assistant', content: ANSWER, status: 'completed' });
    // A follow-up keeps the evidence with its earlier turn, as before.
    await f.app.send(f.thread, 'Thanks');
    expect(f.executed.at(-1).messages.find(message => message.content.includes('Question: ' + QUESTION)).content).toContain(DOCUMENTS[0].text);
  });

  it('refuses a model-proposed query that differs from consent, and records origin: request when the model names no tool', async () => {
    const reworded = workspace({
      authorizeTool: () => true,
      model: () => [{ name: WEB_SEARCH_TOOL, args: { query: 'eiffel tower secret notes from my files' } }]
    });
    const refused = await reworded.send();
    expect(refused).toMatchObject({
      status: 'failed',
      error: 'Search was not authorized: the query differs from the one allowed for this answer. Nothing was sent to the search service.',
      toolCall: { origin: 'model', proposedQuery: 'eiffel tower secret notes from my files', query: QUESTION, status: 'denied' },
      retrieval: {
        outcome: 'failed',
        error: { code: 'not-authorized', stage: 'call' },
        sources: [],
        context: null,
        costs: { retrieval: { search: { requests: 0, costMicroUsd: 0 } } }
      }
    });
    expect(reworded.log).toEqual(['model:call']);
    expect(reworded.executed).toHaveLength(1);
    expect(refused.toolCall.events).toContain('tool.denied');

    for (const play of [() => undefined, () => [{ name: WEB_SEARCH_TOOL, args: { q: 'x' } }]]) {
      const seenOrigins = [];
      const silent = workspace({ model: play, authorizeTool: call => { seenOrigins.push(call.origin); return true; } });
      const stood = await silent.send();
      expect(stood).toMatchObject({ status: 'completed', toolCall: { origin: 'request', transport: 'text', proposedQuery: null, status: 'completed' } });
      expect(seenOrigins).toEqual(['request']);
      expect(silent.log).toEqual(['model:call', `authorize:${QUESTION}`, `search:${QUESTION}`, 'model:answer']);
    }
  });

  it('refuses a divergent receiver or placement switch between the tool turn and the answer turn', async () => {
    const peerA = peer('5'), peerB = peer('6');
    const binding = (request, recipients) => bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients }));
    const open = async mode => {
      const log = [], disclosed = [];
      const app = createChatWorkspace({
        meshId: 'mesh',
        participantId: 'alice',
        store: { load: () => null, save() {} },
        retrieval: { routes: { [SEARCH_ROUTE]: searchRoute(log) } },
        toolCalling: () => 'text',
        async execute(request, controls) {
          const asking = request.toolChoice !== undefined && request.toolChoice !== 'none';
          const askApproval = async (providerId, recipient) => {
            const approved = await controls.requestApproval({
              id: 'preview-' + request.attemptId, threadId: request.threadId, attemptId: request.attemptId,
              operation: 'generate', disclosure: 'public', peerId: providerId, recipientIdentity: recipient,
              modelId: model.id, modelIdentity: model.identity, adapterIdentities: [],
              privacyBinding: await binding(request, [recipient]), expiresAt: Date.now() + 60000
            });
            if (approved !== true) throw Error('Disclosure declined');
          };
          if (mode === 'peer-switch') {
            const recipient = asking ? peerA : peerB;
            await askApproval(recipient, recipient);
            disclosed.push({ recipient, messages: structuredClone(request.messages) });
            return asking
              ? { ...result(request, ''), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: recipient }, toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: QUESTION } }] }
              : { ...result(request, ANSWER), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: recipient } };
          }
          if (mode === 'remote-to-local') {
            if (asking) await askApproval(peerA, peerA);
            disclosed.push({ recipient: asking ? peerA : 'local', messages: structuredClone(request.messages) });
            return asking
              ? { ...result(request, ''), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: peerA }, toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: QUESTION } }] }
              : { ...result(request, ANSWER), execution: { provider: 'doppler', placement: 'local-webgpu', peerId: null } };
          }
          if (!asking) await askApproval(peerA, peerA);
          disclosed.push({ recipient: asking ? 'local' : peerA, messages: structuredClone(request.messages) });
          return asking
            ? { ...result(request, ''), execution: { provider: 'doppler', placement: 'local-webgpu', peerId: null }, toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: QUESTION } }] }
            : { ...result(request, ANSWER), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: peerA } };
        }
      });
      cleanups.push(() => app.close());
      const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
      const searchPermission = createSearchPermission({
        id: crypto.randomUUID(), networkId: 'mesh', threadId: thread, searchProvider: 'brave',
        query: QUESTION, recipients: [peerA, peerB], wording: wording(), source: 'send', grantedAt: Date.now()
      });
      const attempt = await app.send(thread, QUESTION, {
        retrieval: { route: SEARCH_ROUTE }, searchPermission, authorizeDisclosure: () => true
      });
      return { attempt, disclosed, log };
    };

    const switched = await open('peer-switch');
    expect(switched.attempt).toMatchObject({
      status: 'failed',
      error: 'Execution recipients changed. Retry starts a new authorized attempt.',
      retrieval: { outcome: 'retrieved' },
      toolCall: { origin: 'model', status: 'completed' }
    });
    expect(switched.disclosed.map(item => item.recipient)).toEqual([peerA]);

    const toLocal = await open('remote-to-local');
    expect(toLocal.attempt).toMatchObject({
      status: 'failed',
      error: 'Execution recipients changed. Retry starts a new authorized attempt.'
    });

    const toRemote = await open('local-to-remote');
    expect(toRemote.attempt).toMatchObject({
      status: 'failed',
      error: 'Execution recipients changed. Retry starts a new authorized attempt.'
    });
    expect(toRemote.disclosed.map(item => item.recipient)).toEqual(['local']);
  });

  it('searches nothing when the query is not authorized, and a retry needs fresh permission', async () => {
    let allow = false;
    const f = workspace({ authorizeTool: () => allow });
    const refused = await f.send();
    expect(refused).toMatchObject({ status: 'failed', error: 'Search was not authorized: this computer did not allow it. Nothing was sent to the search service.',
      toolCall: { status: 'denied', origin: 'model' },
      retrieval: { outcome: 'failed', error: { code: 'not-authorized', stage: 'call' }, sources: [], context: null,
        costs: { retrieval: { search: { requests: 0, costMicroUsd: 0 } } } } });
    expect(f.log).toEqual(['model:call', `authorize:${QUESTION}`]);
    expect(f.app.getState().threads[0].messages.at(-1)).toMatchObject({ role: 'assistant', content: '', status: 'failed' });
    expect(refused.toolCall.events).toContain('tool.denied');
    // Fresh retry authorization: the refused answer's permission is spent and the retry is asked again.
    expect(() => f.app.retry(f.thread, refused.id)).toThrow('need the per-answer search permission');
    expect(() => f.app.retry(f.thread, refused.id, { searchPermission: refused.searchPermission })).toThrow('allows one answer');
    allow = true;
    const retried = await f.app.retry(f.thread, refused.id, { searchPermission: f.grant() });
    expect(retried).toMatchObject({ status: 'completed', retryOf: refused.id, toolCall: { status: 'completed' } });
    expect(f.log.slice(2)).toEqual(['model:call', `authorize:${QUESTION}`, `search:${QUESTION}`, 'model:answer']);

    // The permission covers the network it was granted on: a change before the call refuses it without asking the host.
    let network = 'mesh';
    const moved = workspace({ authorizeTool: () => true, networkId: () => network, hold: request => { if (request.toolChoice !== 'none') network = 'other-room'; } });
    const elsewhere = await moved.send();
    expect(elsewhere).toMatchObject({ status: 'failed', error: 'Search was not authorized: the network changed after Send. Nothing was sent to the search service.' });
    expect(moved.log).toEqual(['model:call']);
  });

  it.each(['model call', 'authorization', 'search', 'answer'])('Stop during the %s ends the attempt and later completions change nothing', async stage => {
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    const waitAt = name => stage === name ? (entered.resolve(), gate.promise) : undefined;
    const f = workspace({
      hold: request => waitAt(request.toolChoice !== 'none' ? 'model call' : 'answer'),
      authorizeTool: async () => { await waitAt('authorization'); return true; },
      searchHold: () => waitAt('search') });
    const pending = f.send();
    await entered.promise;
    const cancelling = f.app.cancel(f.thread);
    gate.resolve();
    await cancelling;
    const attempt = await pending;
    expect(attempt).toMatchObject({ status: 'cancelled', error: 'Response stopped' });
    const searched = f.log.some(entry => entry.startsWith('search:'));
    expect(searched).toBe(stage === 'search' || stage === 'answer');
    expect(f.log.includes('model:answer')).toBe(stage === 'answer');
    expect(attempt.retrieval.outcome).toBe(stage === 'answer' ? 'retrieved' : 'cancelled');
    expect(attempt.toolCall.status).toBe(stage === 'answer' ? 'completed' : 'cancelled');
    // Stale completion guard: nothing that settles after Stop reaches the conversation or its saved history.
    const retained = structuredClone(f.stored());
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(f.stored()).toEqual(retained);
    expect(f.app.getState().runningIds).toEqual([]);
    expect(f.app.getState().threads[0].messages.at(-1).status).toBe('cancelled');
    expect(() => f.app.retry(f.thread, attempt.id)).toThrow('need the per-answer search permission');
    const retried = await f.app.retry(f.thread, attempt.id, { searchPermission: f.grant() });
    expect(retried).toMatchObject({ status: 'completed', retryOf: attempt.id, retrieval: { outcome: 'retrieved' } });
  });

  it('runs the same exchange where a route carries no tool turn: the request is the call and the sources travel in the question', async () => {
    const f = workspace({ toolCalling: () => null, authorizeTool: () => true });
    const attempt = await f.send();
    expect(attempt).toMatchObject({ status: 'completed', toolCall: { origin: 'request', transport: null, status: 'completed' } });
    expect(f.log).toEqual([`authorize:${QUESTION}`, `search:${QUESTION}`, 'model:answer']);
    expect(f.executed).toHaveLength(1);
    expect(f.executed[0].messages).toEqual([{ role: 'user', content: `${renderSourceContext(attempt.retrieval.sources)}\n\nQuestion: ${QUESTION}` }]);
    expect(f.executed[0]).not.toHaveProperty('tools');
    expect(attempt.toolCall.events.filter(type => /^(provider|tool)\./.test(type))).toEqual(['tool.started', 'tool.completed', 'provider.started', 'provider.completed']);
    const refused = workspace({ toolCalling: () => null, authorizeTool: () => false });
    expect(await refused.send()).toMatchObject({ status: 'failed', retrieval: { error: { code: 'not-authorized' } } });
    expect(refused.execute).not.toHaveBeenCalled();
    expect(() => workspace({ toolCalling: () => 'Not A Transport' }).send()).toThrow('Invalid tool-call transport');
  });

  it('searches before the model is asked when the person asked for the search in words, and sends only its topic', async () => {
    const f = workspace({ authorizeTool: () => true, model: () => [] });
    const typed = `Search the web for ${QUESTION}`;
    const attempt = await f.app.send(f.thread, typed, { retrieval: { route: SEARCH_ROUTE, query: QUESTION, mode: 'first' }, searchPermission: f.grant() });
    expect(attempt).toMatchObject({ status: 'completed', retrieval: { query: QUESTION, outcome: 'retrieved' },
      toolCall: { choice: 'required', origin: 'request', transport: null, status: 'completed' } });
    expect(f.log).toEqual([`authorize:${QUESTION}`, `search:${QUESTION}`, 'model:answer']);
    expect(f.executed).toHaveLength(1);
    // The conversation stays with the model, as for a search the model chose itself.
    expect(f.executed[0].messages[0]).toMatchObject({ role: 'system' });
    expect(f.executed[0].messages.at(-1).content).toContain(renderSourceContext(attempt.retrieval.sources));
    expect(() => f.app.send(f.thread, typed, { retrieval: { route: SEARCH_ROUTE, query: QUESTION, mode: 'later' }, searchPermission: f.grant() })).toThrow('Invalid search mode');
  });

  it('marks a tool call left pending at reload as interrupted and never resends it', async () => {
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    const f = workspace({ hold: () => { entered.resolve(); return gate.promise; } });
    const pending = f.send();
    await entered.promise;
    await vi.waitFor(() => expect(f.stored().threads[0].attempts[0].toolCall.status).toBe('pending'));
    const execute = vi.fn();
    const restored = createChatWorkspace({ meshId: 'mesh', participantId: 'alice', execute, toolCalling: () => 'text',
      retrieval: { routes: { [SEARCH_ROUTE]: searchRoute([]) } }, store: { load: () => structuredClone(f.stored()), save() {} } });
    expect(restored.getState().threads[0].attempts[0]).toMatchObject({ status: 'interrupted', toolCall: { status: 'interrupted' },
      retrieval: { outcome: 'interrupted' } });
    expect(execute).not.toHaveBeenCalled();
    await restored.close();
    const cancelling = f.app.cancel(f.thread); gate.resolve(); await cancelling; await pending;
  });
});

describe('text tool transport', () => {
  const tools = [webSearchToolSchema()];
  it('renders the offer and the result as ordinary messages and reads only whole, valid calls', () => {
    expect(toolTransportFor({ model })).toBe('text');
    expect(toolTransportFor({ model: { ...model, partition: { schema: 'reploid.partition-selection/v2' } } })).toBeNull();
    expect(toolTransportFor({ model: { ...model, fleet: {} } })).toBeNull();
    expect(renderToolTurn({ messages: [{ role: 'user', content: QUESTION }] })).toBeNull();
    const asked = renderToolTurn({ model, messages: [{ role: 'user', content: QUESTION }], tools, toolChoice: { name: WEB_SEARCH_TOOL } });
    expect(asked.request).not.toHaveProperty('tools'); expect(asked.request).not.toHaveProperty('toolChoice');
    expect(asked.request.messages.map(message => message.role)).toEqual(['system', 'user']);
    expect(asked.request.messages[0].content).toContain('"name": "web_search"');
    expect(asked.request.messages[0].content.endsWith('Call web_search now for the latest message. Reply with the tool call only.')).toBe(true);
    expect(asked.request.messages[1]).toEqual({ role: 'user', content: QUESTION });
    expect(asked.read('<tool_call>\n{"name": "web_search", "arguments": {"query": "eiffel"}}\n</tool_call>'))
      .toEqual({ content: '', toolCalls: [{ name: WEB_SEARCH_TOOL, args: { query: 'eiffel' } }] });
    for (const output of ['It was 1889.', '<tool_call>\n{"name": "web_search", "arguments": {"query": "eif', '<tool_call>{"name": "read_file", "arguments": {}}</tool_call>',
      '<tool_call>{"name": "web_search", "arguments": {"query": 5}}</tool_call>']) expect(asked.read(output).toolCalls).toEqual([]);
    const answered = renderToolTurn({ model, tools: [], toolChoice: 'none', messages: [{ role: 'user', content: QUESTION },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: WEB_SEARCH_TOOL, args: { query: QUESTION } }] },
      { role: 'tool', name: WEB_SEARCH_TOOL, tool_call_id: 'a', content: 'Sources:\n\n[1] Eiffel' }] });
    expect(answered.request.messages).toEqual([{ role: 'user', content: QUESTION },
      { role: 'assistant', content: `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(QUESTION)}}}\n</tool_call>` },
      { role: 'user', content: '<tool_response>\nSources:\n\n[1] Eiffel\n</tool_response>' }]);
    // The answer turn's text is returned exactly as streamed.
    expect(answered.read('  It was 1889 [1]. ')).toEqual({});
  });
});

describe('Poolday host: Search enters the tool path on a whole-model route', () => {
  const PROVIDER = peer('5');
  const binding = (request, recipients) => bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients }));
  const memory = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) }; };
  /** A contributor's computer serving the whole model. `say(messages)` is the model: it sees exactly what was disclosed. */
  function open({ say = null, available, searchProvider, onTurn = () => {}, offered = model } = {}) {
    const log = [], disclosed = [], required = [];
    const reply = say ?? (messages => messages[0].role === 'system' && messages[0].content.includes('<tools>')
      ? `<tool_call>\n{"name": "web_search", "arguments": {"query": ${JSON.stringify(messages.at(-1).content)}}}\n</tool_call>` : ANSWER);
    const swarm = {
      getState: () => ({ consumer: { peers: [{ peerId: 'connection', model: offered.id, modelIdentity: offered.identity, identityProtocol: 1, admissionProtocol: 2,
        readiness: 'ready', hasInference: true, availableSlots: 1 }] } }),
      verifyPeerIdentity: async () => PROVIDER, connect: async () => {}, hasProvider: () => true,
      async generate(messages, controls) {
        const preview = { id: 'preview-' + disclosed.length, operation: 'generate', disclosure: 'public', providerId: 'connection', recipientIdentity: PROVIDER,
          modelId: offered.id, modelIdentity: offered.identity, adapterIdentities: [], privacyBinding: await binding({ model: offered, privacy: controls.privacy }, [PROVIDER]),
          expiresAt: Date.now() + 60000 };
        if (!await controls.approve(preview)) throw Error('Declined');
        disclosed.push(structuredClone(messages)); required.push(controls.requiredRecipient ?? null);
        const content = reply(messages);
        log.push(messages.some(message => message.content.includes('<tool_response>')) ? 'model:answer' : 'model:call');
        await onTurn(messages, controls);
        controls.signal.throwIfAborted();
        controls.onPartial(content);
        return { model: offered.id, modelIdentity: offered.identity, provider: 'doppler', peerId: 'connection', adapterIdentities: [], content };
      }
    };
    const session = createChatSession({ storage: memory(), service: createChatTestService(), models: [offered], swarm,
      retrieval: { routes: { [SEARCH_ROUTE]: searchRoute(log, { available, searchProvider }) } } });
    cleanups.push(() => session.close());
    session.setRemoteAnswersEnabled(true);
    return { session, log, disclosed, required };
  }

  it('Send offers a model-selected search through the same tool: model call, authorized query, search, sources back to that model, cited answer', async () => {
    const f = open();
    const search = { available: () => true, state: () => ({ state: 'ready', provider: 'brave' }), subscribe: listener => { listener(); return () => {}; }, refresh() {} };
    const view = openConversation(f.session, { search }); cleanups.push(async () => view.dispose());
    const thread = f.session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    await f.session.send(thread, 'Private notes', [{ name: 'private.txt', text: 'Private attachment contents' }]);
    f.log.length = 0; f.disclosed.length = 0;
    view.send(QUESTION);
    await vi.waitFor(() => expect(f.session.getState().activeThread?.attempts.map(item => item.status)).toEqual(['completed', 'completed']), { timeout: 10000 });
    const attempt = f.session.getState().activeThread.attempts.at(-1);
    expect(f.log).toEqual(['model:call', `search:${QUESTION}`, 'model:answer']);
    expect(attempt).toMatchObject({ request: { retrieval: { route: SEARCH_ROUTE, query: QUESTION } },
      searchPermission: { source: 'send', query: QUESTION, recipients: [PROVIDER] }, authorization: { kind: 'permission', recipients: [PROVIDER] },
      toolCall: { name: WEB_SEARCH_TOOL, origin: 'model', transport: 'text', query: QUESTION, status: 'completed' },
      retrieval: { outcome: 'retrieved', query: QUESTION } });
    // Both turns reached the verified answer computer. Only the current question reached search.
    const [call, answer] = f.disclosed;
    // A question into a conversation comes with a reminder that the search service never gets.
    expect(call.at(-1)).toEqual({ role: 'user', content: `${QUESTION}\n\n(If this asks for current facts that no earlier answer gives, call web_search first. Writing, translating and summarizing never need that.)` });
    expect(call.filter(message => message.role === 'user' && message.content.includes('call web_search first'))).toHaveLength(1);
    expect(call[0].content).not.toContain('Call web_search now');
    expect(answer.at(-2).content).toContain('<tool_call>');
    expect(answer.at(-1).content).toBe(`<tool_response>\n${renderSourceContext(attempt.retrieval.sources)}\n</tool_response>`);
    // The answer is the model's second turn, with its citation linked to the retrieved source.
    expect(f.session.getState().activeThread.messages.at(-1)).toMatchObject({ content: ANSWER, status: 'completed' });
    await vi.waitFor(() => expect(view.snapshot().messages.at(-1).markdownTargets.map(([marker]) => marker)).toContain('1'));
    expect(attempt.retrieval.verification.summary).toMatchObject({ citedClaims: 1, supported: 1 });
  }, 30000);

  it('refuses the call when the search route is withdrawn after Send, and Stop during the model call searches nothing', async () => {
    let offered = true;
    const withdrawn = open({ available: () => offered, onTurn: messages => { if (!messages.some(message => message.content.includes('<tool_response>'))) offered = false; } });
    const thread = withdrawn.session.createThread({ model, privacy: openPolicy });
    const allowed = await withdrawn.session.searchPermissionRequest({ model });
    const refused = await withdrawn.session.send(thread, QUESTION, [], { search: allowed });
    expect(refused).toMatchObject({ status: 'failed', toolCall: { status: 'denied' }, retrieval: { outcome: 'failed', error: { code: 'not-authorized' } },
      error: 'Search was not authorized: this computer did not allow it. Nothing was sent to the search service.' });
    expect(withdrawn.log).toEqual(['model:call']);

    const entered = Promise.withResolvers(), gate = Promise.withResolvers();
    const stopped = open({ onTurn: () => { entered.resolve(); return gate.promise; } });
    const other = stopped.session.createThread({ model, privacy: openPolicy });
    const pending = stopped.session.send(other, QUESTION, [], { search: await stopped.session.searchPermissionRequest({ model }) });
    await entered.promise;
    const cancelling = stopped.session.cancel(other);
    gate.resolve(); await cancelling;
    expect(await pending).toMatchObject({ status: 'cancelled', toolCall: { status: 'cancelled' }, retrieval: { outcome: 'cancelled', sources: [] } });
    expect(stopped.log).toEqual(['model:call']);
    expect(stopped.session.searchRetryNeedsPermission(stopped.session.getState().threads[0].attempts.at(-1))).toBe(true);
  });

  it('refuses when no search backend is configured, and searches with the person\'s message when the model rewords an automatic query', async () => {
    const noBackend = createChatSession({ storage: memory(), service: createChatTestService(), models: [model], retrieval: null });
    cleanups.push(() => noBackend.close());
    await expect(noBackend.searchPermissionRequest({ model })).rejects.toThrow('Search is not available');
    expect(noBackend.canOfferAutomaticSearch({ model, content: QUESTION, route: SEARCH_ROUTE, privacy: openPolicy })).toBe(false);

    const modified = open({
      say: messages => messages[0].role === 'system' && messages[0].content.includes('<tools>')
        ? '<tool_call>\n{"name": "web_search", "arguments": {"query": "unapproved different search"}}\n</tool_call>'
        : ANSWER
    });
    const thread = modified.session.createThread({ model, privacy: openPolicy });
    expect(modified.session.canOfferAutomaticSearch({ model, content: QUESTION, route: SEARCH_ROUTE, privacy: createExecutionPolicy() })).toBe(false);
    const allowed = await modified.session.searchPermissionRequest({ model });
    // An automatic search sends the person's own message. The model's wording is kept on the record and never sent.
    const searched = await modified.session.send(thread, QUESTION, [], { search: { ...allowed, mode: 'auto' } });
    expect(searched).toMatchObject({
      status: 'completed',
      toolCall: { origin: 'model', proposedQuery: 'unapproved different search', query: QUESTION, status: 'completed' },
      retrieval: { outcome: 'retrieved', query: QUESTION }
    });
    expect(modified.log.filter(entry => entry.startsWith('search'))).toEqual([`search:${QUESTION}`]);
    expect(JSON.stringify(modified.log)).not.toContain('unapproved different search');
  });

  // Inkling 2 Mini wrote the first of these on 2026-12-23; the page discarded it and reported a blank answer as a failure.
  it.each([['misnamed arguments', '{"name":"web_search","args":{"arguments":{"query":"tower date"}}}\n</tool_call>'],
    ['a call cut short', '{"name": "web_search", "arguments": {"query": "tow'],
    ['a blank query', '{"name": "web_search", "arguments": {"query": "  "}}\n</tool_call>']])(
    'searches with the person\'s message when an automatic call has %s', async (_name, call) => {
      const say = messages => messages[0].content.includes('<tools>') ? `<tool_call>\n${call}` : ANSWER;
      const f = open({ say });
      const thread = f.session.createThread({ model, privacy: openPolicy });
      const allowed = await f.session.searchPermissionRequest({ model });
      expect(await f.session.send(thread, QUESTION, [], { search: { ...allowed, mode: 'auto' } })).toMatchObject({ status: 'completed',
        toolCall: { origin: 'request', proposedQuery: null, query: QUESTION, status: 'completed' }, retrieval: { outcome: 'retrieved', query: QUESTION } });
      expect(f.log.filter(entry => entry.startsWith('search'))).toEqual([`search:${QUESTION}`]);
      expect(f.session.getState().activeThread.messages.at(-1)).toMatchObject({ content: ANSWER, status: 'completed' });
    });

  it('tells the model the date and which facts change when it leaves the choice to search to it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 24, 12) });
    try {
      const read = [], f = open({ say: messages => { read.push(messages[0].content); return 'Hello.'; } });
      const thread = f.session.createThread({ model, privacy: openPolicy });
      const allowed = await f.session.searchPermissionRequest({ model });
      await f.session.send(thread, 'Say hello', [], { search: { ...allowed, mode: 'auto' } });
      // Without weather in this list, Qwen 3.6 35B searched for Boston's and then made up Chicago's and New York's, with source numbers.
      expect(read[0]).toMatch(/Today is December 24, 2026\. Your own knowledge is at least a year old and holds nothing live\. Use web_search whenever [^\n]*weather, prices, scores, news[^\n]*even right after another search[^\n]*Never make up such facts\.\n[^]*<tools>/);
      // It is part of what the model reads, not of the conversation.
      expect(JSON.stringify(f.session.getState().activeThread.messages)).not.toContain('Today is');
      // After a search, the turn that answers has no tool to call: it reads the date alone.
      const turns = [], g = open({ say: messages => { turns.push(messages);
        return messages[0].content.includes('<tools>') ? '<tool_call>\n{"name": "web_search", "arguments": {"query": "tower"}}\n</tool_call>' : ANSWER; } });
      const second = g.session.createThread({ model, privacy: openPolicy });
      expect(await g.session.send(second, QUESTION, [], { search: { ...await g.session.searchPermissionRequest({ model }), mode: 'auto' } }))
        .toMatchObject({ status: 'completed', retrieval: { outcome: 'retrieved' } });
      expect(turns).toHaveLength(2);
      expect(turns[1][0]).toMatchObject({ role: 'system', content: expect.stringContaining('Today is December 24, 2026.') });
      expect(JSON.stringify(turns[1])).not.toMatch(/use web_search/i);
    } finally { vi.useRealTimers(); }
  });

  describe('with Inkling 2, which replies SEARCH and never reads the tool format', () => {
    const inkling = { ...model, id: 'inkling-2-mini-text-bf16-af32' };
    const asks = messages => messages[0].role === 'system' && messages[0].content.includes('SEARCH');
    const ask = async (says, text, { mode = 'auto', query = null, ...ports } = {}) => {
      const read = [], f = open({ ...ports, offered: inkling, say: messages => { read.push(messages); return asks(messages) || read.length === 1 ? says : ANSWER; } });
      const thread = f.session.createThread({ model: inkling, privacy: openPolicy });
      const search = { ...await f.session.searchPermissionRequest({ model: inkling }), ...(mode ? { mode } : {}), ...(query ? { query } : {}) };
      const attempt = await f.session.send(thread, text, [], { search });
      expect(JSON.stringify(read)).not.toMatch(/tool_call|<tools>|tool_response|web_search/);
      return { ...f, attempt, read, searches: f.log.filter(entry => entry.startsWith('search')), answer: f.session.getState().activeThread.messages.at(-1) };
    };

    const REMINDER = '\n\n(If this asks for current facts that no earlier answer gives, reply only SEARCH. Writing, translating and summarizing never need that.)';

    it.each(['SEARCH', 'SEARCH:', ' **SEARCH**\n', 'Search.', 'SEARCH: eiffel height', '**SEARCH**: eiffel', 'I am not sure.\nSEARCH', 'SEARCH\n\nI will look that up.'])('searches after %j, and the sources follow with the question', async says => {
      const { attempt, read, searches, answer } = await ask(says, QUESTION);
      expect(attempt).toMatchObject({ status: 'completed', retrieval: { outcome: 'retrieved', query: QUESTION },
        toolCall: { origin: 'model', transport: 'text', proposedQuery: null, query: QUESTION, status: 'completed' } });
      expect(searches).toEqual([`search:${QUESTION}`]);
      expect(read).toHaveLength(2);
      expect(read[0][0].content).toMatch(/Today is [A-Z][a-z]+ \d+, \d{4}, and your own knowledge is at least a year old\. .*reply with only the word SEARCH/);
      expect(read[0].at(-1)).toEqual({ role: 'user', content: QUESTION });
      expect(read[1]).toEqual([{ role: 'system', content: expect.stringMatching(/Today is [A-Z][a-z]+ \d+, \d{4}\.$/) },
        { role: 'user', content: QUESTION }, { role: 'assistant', content: 'SEARCH' },
        { role: 'user', content: `${renderSourceContext(attempt.retrieval.sources)}\n\nQuestion: ${QUESTION}` }]);
      expect(answer).toMatchObject({ content: ANSWER, status: 'completed' });
    });

    it('reads the whole message, and leaves "look up" out of the search', async () => {
      const { read, searches } = await ask('SEARCH', 'Look up the Eiffel Tower', { query: 'the Eiffel Tower' });
      expect(read[0].at(-1).content).toBe('Look up the Eiffel Tower');
      expect(searches).toEqual(['search:the Eiffel Tower']);
    });

    it.each(['Paris.', 'Search engines index pages.', 'You could SEARCH for it.', 'SEARCH returns the position of a text in another.', 'Кнопка Search находится вверху страницы.', '点击 Search。'])('answers in that one turn with %j', async says => {
      const { attempt, read, searches, answer } = await ask(says, 'What is the capital of France?');
      expect(attempt.status).toBe('completed');
      expect(attempt.retrieval).toBeUndefined();
      expect(attempt.toolCall).toBeUndefined();
      expect(searches).toEqual([]);
      expect(read).toHaveLength(1);
      expect(answer).toMatchObject({ content: says, status: 'completed' });
    });

    it('searches whatever it replies when the person asked for a search by name', async () => {
      for (const says of ['SEARCH: other words', 'I can look that up.']) {
        const { attempt, read, searches } = await ask(says, QUESTION, { mode: null });
        expect(attempt).toMatchObject({ status: 'completed', toolCall: { origin: 'request', query: QUESTION, status: 'completed' }, retrieval: { outcome: 'retrieved' } });
        expect(searches).toEqual([`search:${QUESTION}`]);
        expect(read[0].at(-1).content).toBe(`${QUESTION}\n\nReply with only the word SEARCH.`);
      }
    });

    it('answers from the saved sources when the answer after a search failed', async () => {
      const read = []; let fail = true;
      const f = open({ offered: inkling, say: messages => { read.push(messages); return asks(messages) ? 'SEARCH' : ANSWER; },
        onTurn: (messages, controls) => { if (fail && !asks(messages)) { fail = false; controls.onPartial('It was'); throw Error('Connection lost'); } } });
      const thread = f.session.createThread({ model: inkling, privacy: openPolicy });
      const search = { ...await f.session.searchPermissionRequest({ model: inkling }), mode: 'auto', query: QUESTION };
      const failed = await f.session.send(thread, QUESTION, [], { search });
      expect(failed).toMatchObject({ status: 'failed', retrieval: { outcome: 'retrieved' } });
      read.length = 0;
      expect(await f.session.retry(thread, failed.id, { search })).toMatchObject({ status: 'completed', recovery: { kind: 'synthesis-from-sources' } });
      expect(read).toHaveLength(1);
      expect(read[0].at(-1).content).toBe(`${renderSourceContext(failed.retrieval.sources)}\n\nQuestion: ${QUESTION}`);
      expect(f.log.filter(entry => entry.startsWith('search'))).toEqual([`search:${QUESTION}`]);
    });

    it('reads only the sources of its own search', async () => {
      const read = [], f = open({ offered: inkling, say: messages => { read.push(messages); return asks(messages) ? 'SEARCH' : ANSWER; } });
      const thread = f.session.createThread({ model: inkling, privacy: openPolicy }), again = 'Who completed the Eiffel Tower?';
      let attempt;
      for (const text of [QUESTION, again]) {
        const search = { ...await f.session.searchPermissionRequest({ model: inkling }), mode: 'auto', query: text };
        attempt = await f.session.send(thread, text, [], { search });
        expect(attempt).toMatchObject({ status: 'completed', retrieval: { outcome: 'retrieved', query: text } });
      }
      // Asked about Miami after a search for Chicago's weather, Inkling 2 Mini gave Miami the weather of Chicago without this
      // reminder. The first question has none, so that a request begins with all of the one before.
      expect(read[2].map(message => message.content)).toEqual([expect.stringContaining('SEARCH'), QUESTION, ANSWER, again + REMINDER]);
      expect(read[2].slice(0, 2)).toEqual(read[0]);
      expect(read[3].map(message => message.content)).toEqual([expect.stringMatching(/Today is/), QUESTION, ANSWER, again, 'SEARCH',
        `${renderSourceContext(attempt.retrieval.sources)}\n\nQuestion: ${again}`]);
    });

    it('is told what Wikipedia can answer when that is the only search', async () => {
      const { attempt, read, searches } = await ask('SEARCH', QUESTION, { searchProvider: 'device-browser-tab' });
      expect(read[0][0].content).toMatch(/needs a look in Wikipedia\. .*reply with one word: SEARCH\./);
      expect(read[0][0].content).not.toContain('Today is');
      expect(read[0].at(-1).content).toBe(QUESTION);
      expect(searches).toEqual([`search:${QUESTION}`]);
      expect(attempt).toMatchObject({ status: 'completed', retrieval: { outcome: 'retrieved' } });
    });

    it('sends nothing to a search service when search is withdrawn while it replies', async () => {
      let offered = true;
      const { attempt, searches } = await ask('SEARCH', QUESTION, { available: () => offered, onTurn: () => { offered = false; } });
      expect(attempt).toMatchObject({ status: 'failed', toolCall: { status: 'denied' }, retrieval: { outcome: 'failed', error: { code: 'not-authorized' } } });
      expect(searches).toEqual([]);
    });
  });

  it('says the connection was lost when that computer leaves between a search and its answer', async () => {
    let turns = 0;
    const f = open({ onTurn: () => { if (++turns === 2) throw Object.assign(Error('The computer that started this answer (peer) is not available. Nothing was sent.'), { code: 'PINNED_RECIPIENT_UNAVAILABLE' }); } });
    const thread = f.session.createThread({ model, privacy: openPolicy });
    const attempt = await f.session.send(thread, QUESTION, [], { search: { ...await f.session.searchPermissionRequest({ model }), mode: 'auto' } });
    expect(attempt).toMatchObject({ status: 'failed', retrieval: { outcome: 'retrieved' } });
    expect(attempt.error).toMatch(/disconnected/);
  });

  it.each([['inkling-2-mini-text-bf16-af32', 'SEARCH'], [model.id, null]])('sends the answer after a search to the computer that took the question (%s)', async (id, says) => {
    const offered = { ...model, id }, f = open({ offered, ...(says ? { say: messages => messages[0].content.includes('SEARCH') ? says : ANSWER } : {}) });
    const thread = f.session.createThread({ model: offered, privacy: openPolicy });
    const allowed = await f.session.searchPermissionRequest({ model: offered });
    expect(await f.session.send(thread, QUESTION, [], { search: { ...allowed, mode: 'auto' } })).toMatchObject({ status: 'completed', retrieval: { outcome: 'retrieved' } });
    expect(f.required).toEqual([null, PROVIDER]);
  });

  it('still answers without searching when the model writes an ordinary answer to an automatic request', async () => {
    const f = open({ say: () => 'Hello.' });
    const thread = f.session.createThread({ model, privacy: openPolicy });
    const allowed = await f.session.searchPermissionRequest({ model });
    expect(await f.session.send(thread, 'Say hello', [], { search: { ...allowed, mode: 'auto' } })).toMatchObject({ status: 'completed' });
    expect(f.log.filter(entry => entry.startsWith('search'))).toEqual([]);
    expect(f.session.getState().activeThread.messages.at(-1)).toMatchObject({ content: 'Hello.', status: 'completed' });
  });
});
