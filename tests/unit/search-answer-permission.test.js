// REP-8 per-answer search permission (approved wording, DR-3): the v3 permission record, what a search-backed
// answer may disclose (only the current question and retrieved passages, only to the listed contributors), the
// host session and the conversation view. Search runs over fixed documents and execution is injected; no search
// service, page fetch or inference is involved.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { REMOTE_PERMISSION_SCHEMA, createRemotePermission, remotePermissionCovers, validateRemotePermission } from '../../packages/reploid/src/chat/remote-permission.js';
import { SEARCH_RECIPIENTS_CHANGED, createSearchPermission, searchPermissionWording, validateSearchPermission } from '../../packages/reploid/src/chat/search-permission.js';
import { createFixedSearchProvider, createRetrieval, renderSourceContext } from '../../packages/reploid/src/retrieval/index.js';
import { orderedPartitionDisclosure } from '../../packages/reploid/src/mesh/partitions/partition-grants.js';
import { createChatSession, SEARCH_ROUTE } from '../../apps/poolday/host/chat-session.js';
import { createServerSearch } from '../../apps/poolday/host/server-search.js';
import { openConversation } from '../fixtures/conversation-view.js';
import { remotePermissionWording } from '../../apps/poolday/ui/pool-home/remote-permission.js';
import { createChatTestService } from '../fixtures/chat-service.js';

// Public partition routes need an owner-reviewed release (apps/poolday/config/partition-releases.json, empty when
// checked in; docs/partition-releases.md). The injected ordered route is approved so the host offers and admits it.
const releases = vi.hoisted(() => []);
vi.mock('../../apps/poolday/config/partition-releases.json', () => ({ default: { approvals: releases } }));

const APPROVED = 'Allow Reploid to send this search query to Brave and share retrieved passages with the listed execution contributors for this answer. Your files and unrelated conversation history are excluded.';
const peer = c => 'peer:' + c.repeat(24), digest = c => 'sha256:' + c.repeat(64);
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const binding = (request, recipients, route = null) => bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients, route }));
const REQUESTER = peer('d'), STAGES = [peer('0'), peer('1'), peer('2')];
const DOCUMENTS = [{ id: 'fixed:eiffel', url: 'https://fixed.example/eiffel', title: 'Eiffel Tower', text: 'The Eiffel Tower in Paris was completed in 1889.' }];
const QUESTION = 'When was the Eiffel Tower completed?';
const ANSWER = 'It was completed in 1889 [1].';
const route = { schema: 'reploid.partition-route/v1', modelId: 'ordered', modelIdentity: digest('a'), planId: digest('b'),
  activation: { schema: 'doppler.activation-tensor/v1', dtype: 'f32', hiddenSize: 8, precision: 'f32', components: 1, elementStrideBytes: 4 },
  stages: STAGES.map((participantId, index) => ({ index, participantId, transportId: `transport-${index}`, residentId: `resident-${index}`, executionId: `execution-${index}` })) };
const model = { id: 'ordered', name: 'Ordered model', identity: route.modelIdentity, provider: 'doppler', availability: 'ready', adapters: [],
  selectionId: 'ordered/partition/' + route.planId, partition: { schema: 'reploid.partition-selection/v2', planId: route.planId, coordinatorId: STAGES[0], route } };
releases.push({ modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], partition: model.partition,
  evidence: 'test-fixture://search-answer-permission' });
const wording = () => searchPermissionWording('brave');
const searchPorts = (searchProvider = 'brave') => {
  const fixed = createFixedSearchProvider({ documents: DOCUMENTS, now: () => 1760000000000 });
  return { provider: { ...fixed, searchProvider }, extractor: fixed, permission: 'search-answer' };
};
/** Injected ordered execution: records what reaches the route only after the workspace approves the disclosure. */
function orderedRoute() {
  const disclosed = [];
  return { disclosed, getModels: () => [structuredClone(model)], subscribe: () => () => {},
    async generate(request, controls) {
      const { threadId, attemptId } = request;
      const identity = { schema: 'reploid.partition-attempt/v2', route, requesterId: REQUESTER, threadId, attemptId, placementGeneration: 0 };
      const disclosure = orderedPartitionDisclosure(identity);
      const approved = await controls.requestApproval({ id: 'preview-' + attemptId, threadId, attemptId, operation: 'generate-partition',
        peerId: STAGES[0], recipientIdentity: STAGES[0], ...structuredClone(model.partition), modelId: model.id, modelIdentity: model.identity,
        adapterIdentities: [], disclosure, privacyBinding: await binding(request, STAGES, route), expiresAt: Date.now() + 60000,
        input: { messages: structuredClone(request.messages), recipients: [...new Set([...disclosure.tokenRecipients, ...disclosure.outputRecipients])] } });
      if (approved !== true) throw Error('Ordered disclosure declined or expired');
      disclosed.push(structuredClone(request.messages));
      controls.onState({ threadId, attemptId, status: 'executing', execution: { placement: 'ordered-layer-partition', identity } });
      controls.onDelta({ threadId, attemptId, sequence: 0, text: ANSWER });
      return { threadId, attemptId, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: ANSWER,
        execution: { schema: 'reploid.mesh.partition-summary/v2', identity, stopReason: 'eos-token' } };
    } };
}
const memory = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) }; };
const cleanups = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); document.body.replaceChildren(); });

describe('permission records, schema v3', () => {
  it('a search grant records the exact approved wording it was shown, and no other text is accepted', () => {
    expect(wording()).toEqual({ id: 'reploid.search-answer-permission', version: '2026-10-15', text: APPROVED });
    expect(searchPermissionWording('searxng')).toBeNull();
    const grant = createSearchPermission({ id: 'g1', networkId: 'mesh', threadId: 't1', searchProvider: 'brave', query: 'q', recipients: STAGES,
      wording: wording(), grantedAt: 1 });
    expect(grant).toEqual({ schema: 'reploid.remote-permission/v3', kind: 'search-answer', id: 'g1', networkId: 'mesh', threadId: 't1',
      searchProvider: 'brave', searchServer: null, query: 'q', recipients: STAGES, wording: { id: 'reploid.search-answer-permission', version: '2026-10-15', text: APPROVED },
      grantedAt: 1, revokedAt: null });
    for (const text of [APPROVED.replace('Brave', 'brave'), APPROVED + ' ', APPROVED.slice(0, -1)]) {
      expect(() => createSearchPermission({ ...grant, wording: { ...wording(), text } })).toThrow('not the approved text');
    }
    const sent = createSearchPermission({ ...grant, source: 'send' });
    expect(validateSearchPermission(sent).source).toBe('send');
    expect(validateSearchPermission(grant).source).toBeUndefined();
    expect(() => validateSearchPermission({ ...sent, source: 'unknown' })).toThrow('Invalid search permission');
    expect(() => createSearchPermission({ ...grant, searchProvider: 'searxng' })).toThrow('not the approved text');
    expect(() => validateSearchPermission({ ...grant, recipients: [STAGES[0], STAGES[0]] })).toThrow('Invalid search permission');
  });

  it('remote-contributor grants record their shown wording; v2 records without it no longer cover anything', () => {
    const need = { networkId: 'mesh', sharingScope: 'mesh', disclosure: 'public', modelId: 'm', modelIdentity: digest('a'), adapterIdentities: [] };
    expect(() => createRemotePermission({ id: 'p', need, grantedAt: 1 })).toThrow('Invalid remote contributor permission');
    const shown = remotePermissionWording(need), permission = createRemotePermission({ id: 'p', need, wording: shown, grantedAt: 1 });
    expect(permission).toMatchObject({ schema: REMOTE_PERMISSION_SCHEMA, kind: 'remote-contributors', wording: shown });
    expect(shown.text.split('\n\n')[0]).toBe("Answer with contributors' computers?");
    expect(remotePermissionCovers(permission, need)).toBe(true);
    const { kind, wording: _shown, ...v2 } = permission;
    expect(() => validateRemotePermission({ ...v2, schema: 'reploid.remote-permission/v2' })).toThrow('Invalid remote contributor permission');
    expect(remotePermissionCovers({ ...v2, schema: 'reploid.remote-permission/v2' }, need)).toBe(false);
  });
});

describe('search-backed answers in the workspace', () => {
  function workspace({ execute } = {}) {
    let data; const executed = [];
    const app = createChatWorkspace({ meshId: 'mesh', participantId: 'alice', store: { load: () => data, save: value => { data = structuredClone(value); } },
      retrieval: { routes: { [SEARCH_ROUTE]: searchPorts(), default: { provider: createFixedSearchProvider({ documents: DOCUMENTS }) } } },
      execute: execute || (async request => { executed.push(structuredClone(request)); return { threadId: request.threadId, attemptId: request.attemptId,
        modelId: request.model.id, modelIdentity: request.model.identity, adapterIdentities: [], content: ANSWER }; }) });
    cleanups.push(() => app.close());
    return { app, executed };
  }
  const grant = (threadId, overrides = {}) => createSearchPermission({ id: crypto.randomUUID(), networkId: 'mesh', threadId, searchProvider: 'brave',
    query: QUESTION, recipients: [], wording: wording(), grantedAt: Date.now(), ...overrides });

  it('sends only the current question and retrieved passages: no history, context prompt, purpose or other turns', async () => {
    const { app, executed } = workspace();
    const thread = app.createThread({ model: { id: 'm', name: 'M', identity: digest('a') }, purpose: 'Private purpose',
      systemContext: { content: 'Private app context', metadata: { enabled: true } } });
    await app.send(thread, 'My earlier private question');
    const attempt = await app.send(thread, QUESTION, { retrieval: { route: SEARCH_ROUTE }, searchPermission: grant(thread) });
    expect(attempt).toMatchObject({ status: 'completed', searchPermission: { kind: 'search-answer', wording: { text: APPROVED } } });
    const sent = executed.at(-1);
    expect(sent.messages).toEqual([{ role: 'user', content: `${renderSourceContext(attempt.retrieval.sources)}\n\nQuestion: ${QUESTION}` }]);
    expect(JSON.stringify(sent)).not.toMatch(/Private|earlier private/);
    // The default route and ordinary sends keep their existing behavior.
    await app.send(thread, 'Thanks');
    expect(executed.at(-1).messages.map(message => message.content)).toContain('My earlier private question');
  });

  it('refuses a search answer without a covering, unused grant for this thread, network, query and service', async () => {
    const { app, executed } = workspace();
    const thread = app.createThread({ model: { id: 'm', name: 'M', identity: digest('a') } }), search = { route: SEARCH_ROUTE };
    expect(() => app.send(thread, QUESTION, { retrieval: search })).toThrow('need the per-answer search permission');
    for (const [overrides, message] of [[{ threadId: 'other' }, 'does not cover'], [{ query: 'other' }, 'does not cover'],
      [{ networkId: 'other-room' }, 'does not cover']]) expect(() => app.send(thread, QUESTION, { retrieval: search, searchPermission: grant(thread, overrides) })).toThrow(message);
    expect(() => app.send(thread, QUESTION, { searchPermission: grant(thread) })).toThrow('takes no search permission');
    const once = grant(thread);
    await app.send(thread, QUESTION, { retrieval: search, searchPermission: once });
    expect(() => app.send(thread, QUESTION, { retrieval: search, searchPermission: once })).toThrow('allows one answer');
    expect(executed).toHaveLength(1);
    expect(app.getState().threads[0].messages.filter(message => message.role === 'user')).toHaveLength(1);
  });

  it('binds a contextual query and an edited retry to fresh grants without adding unrelated history', async () => {
    let fail = true;
    const { app, executed } = workspace({ execute: async request => {
      if (fail) throw new Error('Contributor disconnected');
      executed.push(structuredClone(request));
      return { threadId: request.threadId, attemptId: request.attemptId, modelId: request.model.id,
        modelIdentity: request.model.identity, adapterIdentities: [], content: ANSWER };
    } });
    const thread = app.createThread({ model: { id: 'm', name: 'M', identity: digest('a') }, purpose: 'Private purpose' });
    const query = 'Eiffel Tower Paris completion date';
    const first = await app.send(thread, 'What year?', { retrieval: { route: SEARCH_ROUTE, query }, searchPermission: grant(thread, { query }) });
    expect(first.status).toBe('failed');
    const revised = 'Eiffel Tower completed 1889';
    expect(() => app.retry(thread, first.id, { retrievalQuery: revised })).toThrow('fresh search permission');
    expect(() => app.retry(thread, first.id, { retrievalQuery: revised, searchPermission: grant(thread, { query }) })).toThrow('does not cover');
    fail = false;
    const done = await app.retry(thread, first.id, { retrievalQuery: revised, searchPermission: grant(thread, { query: revised }) });
    expect(done).toMatchObject({ status: 'completed', retryOf: first.id, retrieval: { query: revised }, searchPermission: { query: revised } });
    expect(executed[0].messages).toHaveLength(1);
    expect(executed[0].messages[0].content).toContain(revised);
    expect(executed[0].messages[0].content).toContain('Question: What year?');
    expect(JSON.stringify(executed)).not.toContain('Private purpose');
    expect(app.getState().threads[0].messages[0].content).toBe('What year?');
  });

  it('shares passages only with listed contributors; a changed route sends nothing and a retry needs a new grant', async () => {
    const partitions = orderedRoute();
    const app = createChatWorkspace({ meshId: 'mesh', participantId: REQUESTER, store: { load: () => null, save() {} },
      retrieval: { routes: { [SEARCH_ROUTE]: searchPorts() } }, execute: (request, controls) => partitions.generate(request, controls) });
    cleanups.push(() => app.close());
    const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
    const failed = await app.send(thread, QUESTION, { retrieval: { route: SEARCH_ROUTE }, searchPermission: grant(thread, { recipients: STAGES.slice(0, 2) }) });
    expect(failed).toMatchObject({ status: 'failed', error: SEARCH_RECIPIENTS_CHANGED, retrieval: { outcome: 'retrieved' } });
    expect(partitions.disclosed).toEqual([]);
    expect(() => app.retry(thread, failed.id)).toThrow('need the per-answer search permission');
    const retried = await app.retry(thread, failed.id, { searchPermission: grant(thread, { recipients: STAGES }), authorizeDisclosure: () => true });
    expect(retried).toMatchObject({ status: 'completed', retryOf: failed.id, searchPermission: { recipients: STAGES } });
    expect(partitions.disclosed).toHaveLength(1);
    expect(partitions.disclosed[0]).toHaveLength(1);
  });

  it('on one contributor\'s computer, passes when the verified recipient is the listed peer and sends nothing otherwise', async () => {
    // Discovery lists swarm peer IDs; the swarm peer ID is the signing identity, so a verified recipient matches it.
    const single = { id: 'single', name: 'Single', identity: digest('c'), adapters: [] }, PROVIDER = peer('5'), disclosed = [];
    const app = createChatWorkspace({ meshId: 'mesh', participantId: REQUESTER, store: { load: () => null, save() {} },
      retrieval: { routes: { [SEARCH_ROUTE]: searchPorts() } },
      async execute(request, controls) {
        const { threadId, attemptId } = request;
        const approved = await controls.requestApproval({ id: 'preview-' + attemptId, threadId, attemptId, operation: 'generate',
          disclosure: 'public', peerId: PROVIDER, recipientIdentity: PROVIDER, modelId: single.id, modelIdentity: single.identity,
          adapterIdentities: [], privacyBinding: await binding(request, [PROVIDER]), expiresAt: Date.now() + 60000 });
        if (approved !== true) throw Error('Disclosure declined or expired');
        disclosed.push(structuredClone(request.messages));
        return { threadId, attemptId, modelId: single.id, modelIdentity: single.identity, adapterIdentities: [], content: ANSWER };
      } });
    cleanups.push(() => app.close());
    const thread = app.createThread({ model: single, privacy: openPolicy, permissions: { sharingScope: 'mesh' } }), search = { route: SEARCH_ROUTE };
    const failed = await app.send(thread, QUESTION, { retrieval: search, searchPermission: grant(thread, { recipients: [peer('6')] }),
      authorizeDisclosure: () => true });
    expect(failed).toMatchObject({ status: 'failed', error: SEARCH_RECIPIENTS_CHANGED });
    expect(disclosed).toEqual([]);
    const sent = await app.send(thread, QUESTION, { retrieval: search, searchPermission: grant(thread, { recipients: [PROVIDER] }),
      authorizeDisclosure: () => true });
    expect(sent).toMatchObject({ status: 'completed', searchPermission: { recipients: [PROVIDER] } });
    expect(disclosed).toHaveLength(1);
  });
});

describe('host session and conversation view', () => {
  function open({ retrieval = { routes: { [SEARCH_ROUTE]: searchPorts() } } } = {}) {
    const partitions = orderedRoute();
    const session = createChatSession({ storage: memory(), service: createChatTestService(), partitions, retrieval, requesterIdentity: () => REQUESTER });
    cleanups.push(() => session.close());
    return { session, partitions };
  }
  const grantContributors = async session => {
    session.setRemoteAnswersEnabled(true);
  };

  it('binds whole-model search consent to verified identity across transport changes, but refuses a new identity', async () => {
    const single = { id: 'single', name: 'Single', provider: 'doppler', identity: digest('c'), adapters: [] };
    let connection = 'connection-before', recipient = peer('5');
    const disclosed = [], verifyPeerIdentity = vi.fn(async id => id === connection ? recipient : null);
    const swarm = {
      getState: () => ({ consumer: { peers: [{ peerId: connection, model: single.id, modelIdentity: single.identity,
        identityProtocol: 1, admissionProtocol: 2,
        readiness: 'ready', hasInference: true, availableSlots: 1 }] } }),
      verifyPeerIdentity, connect: async () => {}, hasProvider: () => true,
      async generate(messages, controls) {
        const preview = { id: 'preview', operation: 'generate', disclosure: 'public', providerId: connection,
          recipientIdentity: recipient, modelId: single.id, modelIdentity: single.identity, adapterIdentities: [], privacyBinding: await binding({ model: single, privacy: controls.privacy }, [recipient]), expiresAt: Date.now() + 60000 };
        if (!await controls.approve(preview)) throw Error('Declined');
        disclosed.push(messages); controls.onPartial(ANSWER);
        return { model: single.id, modelIdentity: single.identity, provider: 'doppler', peerId: connection, adapterIdentities: [], content: ANSWER };
      }
    };
    const session = createChatSession({ storage: memory(), service: createChatTestService(), models: [single], swarm,
      retrieval: { routes: { [SEARCH_ROUTE]: searchPorts() } } });
    cleanups.push(() => session.close());
    session.setRemoteAnswersEnabled(true);
    const thread = session.createThread({ model: single, privacy: openPolicy });
    const allowed = await session.searchPermissionRequest({ model: single });
    expect(verifyPeerIdentity).toHaveBeenCalledWith('connection-before', undefined);
    expect(allowed.recipients).toEqual([peer('5')]);
    connection = 'connection-after';
    const done = await session.send(thread, QUESTION, [], { search: allowed });
    expect(done.status).toBe('completed');
    expect(done.authorization.recipients).toEqual([peer('5')]);
    // A whole-model route carries a tool turn: the model is asked to call search, then answers from the result. Both
    // turns go to the one verified recipient; here the mock returned plain text, so the explicit Search request stands
    // with origin: 'request' (tests/unit/chat-search-tool.test.js covers model-origin tool calls and refusals).
    expect(done.toolCall).toMatchObject({ name: 'web_search', origin: 'request', transport: 'text', status: 'completed' });
    expect(disclosed).toHaveLength(2);
    expect(JSON.stringify(disclosed[0])).not.toContain('<tool_response>');
    expect(JSON.stringify(disclosed[1])).toContain('<tool_response>');
    recipient = peer('6');
    const failed = await session.send(thread, QUESTION, [], { search: allowed });
    expect(failed).toMatchObject({ status: 'failed', error: SEARCH_RECIPIENTS_CHANGED, toolCall: { status: 'failed' },
      retrieval: { outcome: 'failed', error: { code: 'not-run' }, sources: [] } });
    expect(disclosed).toHaveLength(2);
    // Changing the verified recipient between turn 1 and turn 2 refuses turn 2 before retrieved sources are disclosed.
    recipient = peer('5');
    let turnCount = 0;
    const origGenerate = swarm.generate;
    swarm.generate = async (messages, controls) => {
      turnCount += 1;
      if (turnCount === 2) recipient = peer('6');
      return origGenerate(messages, controls);
    };
    const diverged = await session.send(thread, QUESTION, [], { search: allowed });
    expect(diverged).toMatchObject({ status: 'failed', retrieval: { outcome: 'retrieved' }, toolCall: { status: 'completed' } });
    expect(diverged.error).toMatch(/Execution recipients changed|Search recipients changed/);
    expect(disclosed).toHaveLength(3);
    expect(JSON.stringify(disclosed[2])).not.toContain('<tool_response>');
    swarm.generate = origGenerate;
    verifyPeerIdentity.mockResolvedValue(null);
    await expect(session.searchPermissionRequest({ model: single })).rejects.toThrow('No execution contributors');
  });

  it('lists the route contributors, records the shown wording, and keeps files out of search answers', async () => {
    const { session, partitions } = open();
    await grantContributors(session);
    const request = await session.searchPermissionRequest({ model, sharingScope: 'mesh' });
    expect(request).toEqual({ route: SEARCH_ROUTE, networkId: session.getState().remoteNetworkId, searchProvider: 'brave', searchServer: null, wording: wording(), recipients: STAGES });
    const thread = session.createThread({ model, privacy: openPolicy });
    expect(() => session.send(thread, QUESTION, [{ name: 'notes.txt', text: 'My private notes' }], { search: request }))
      .toThrow("Search-backed answers don't include files");
    const done = await session.send(thread, QUESTION, [], { search: request });
    expect(done).toMatchObject({ status: 'completed', request: { retrieval: { route: SEARCH_ROUTE, query: QUESTION } },
      searchPermission: { schema: 'reploid.remote-permission/v3', kind: 'search-answer', query: QUESTION, recipients: STAGES,
        wording: { text: APPROVED } }, authorization: { kind: 'permission', recipients: STAGES } });
    // A split answer admits one generation per attempt, so the person's request is the web_search call: same exchange, one model turn.
    expect(done.toolCall).toMatchObject({ name: 'web_search', origin: 'request', transport: null, query: QUESTION, status: 'completed' });
    expect(partitions.disclosed).toHaveLength(1);
    expect(partitions.disclosed[0].at(-1).content).not.toContain('My private notes');
    // The remote-contributor permission and the search grant stay separate records.
    const remotePermissions = session.getState().remotePermissions;
    expect(remotePermissions.every(permission => permission.kind === 'remote-contributors')).toBe(true);
    expect(remotePermissions.find(permission => permission.id === done.authorization.permissionId)).toMatchObject({
      routeId: expect.stringMatching(/^sha256:/), policyId: expect.stringMatching(/^sha256:/)
    });
    const unapproved = open({ retrieval: { routes: { [SEARCH_ROUTE]: searchPorts('searxng') } } });
    await expect(unapproved.session.searchPermissionRequest({ model })).rejects.toThrow('Search is not available');
  });

  it('Auto search is unavailable on split routes; an explicit caller can still request a search and Retry', async () => {
    const { session, partitions } = open();
    const generate = partitions.generate;
    let fail = true;
    partitions.generate = async (...args) => { if (fail) { fail = false; throw Error('Fixture generation failed; retry manually'); } return generate(...args); };
    const search = { available: () => true, state: () => ({ state: 'ready', provider: 'brave' }), subscribe: listener => { listener(); return () => {}; }, refresh() {} };
    const view = openConversation(session, { search }); cleanups.push(async () => view.dispose());
    const submit = async text => session.send(session.getState().selectedId, text, [],
      { search: { ...await session.searchPermissionRequest({ model }), source: 'send' } });
    expect(view.snapshot().remotePermission).toBeNull();
    session.createThread({ model, privacy: openPolicy, executionLocation: 'network' });
    expect(session.canOfferAutomaticSearch({ model, content: QUESTION, route: SEARCH_ROUTE })).toBe(false);
    await submit(QUESTION);
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('failed'), { timeout: 10000 });
    const first = session.getState().activeThread.attempts[0];
    expect(first.searchPermission).toMatchObject({ source: 'send', query: QUESTION, recipients: STAGES });
    // The failed answer offers Retry; it runs search again under a fresh grant.
    await vi.waitFor(() => expect(view.snapshot().messages.at(-1).retry?.attemptId).toBe(first.id));
    view.controller.retryAttempt(first.id);
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('completed'), { timeout: 10000 });
    const retried = session.getState().activeThread.attempts.at(-1);
    expect(retried.retryOf).toBe(first.id);
    expect(retried.searchPermission).toMatchObject({ source: 'send', query: QUESTION, recipients: STAGES });
    expect(retried.searchPermission.id).not.toBe(first.searchPermission.id);
    expect(session.getState().remotePermissions[0].wording.id).toBe('reploid.remote-contributor-setting');
    // The answer's [1] marker links to its first retrieved source.
    await vi.waitFor(() => expect(view.snapshot().messages.at(-1).markdownTargets.map(([marker]) => marker)).toContain('1'));
    expect(view.snapshot().messages.at(-1).content).toContain('[1]');
    await session.send(session.getState().selectedId, 'Private notes', [{ name: 'private.txt', text: 'Private attachment contents' }]);
    await submit('What year was the Eiffel Tower completed?');
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.searchPermission?.query).toBe('What year was the Eiffel Tower completed?'));
    await vi.waitFor(() => expect(session.getState().activeThread?.attempts.at(-1)?.status).toBe('completed'));
    expect(partitions.disclosed.at(-1)).toHaveLength(1);
    expect(partitions.disclosed.at(-1)[0].content).not.toContain('Private');
  }, 30000); // Its own waits allow 10 s each; the default 5 s test limit failed it under full-suite load.

});

describe('server search port', () => {
  it('sends the query to the server route for Brave only and keeps passage offsets from the server', async () => {
    const calls = [];
    const fetch = vi.fn(async (url, init) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
      const reply = url.endsWith('/status') ? { schema: 'reploid.server-search-status/v1', enabled: true, provider: 'brave' }
        : url.endsWith('/search') ? { schema: 'reploid.server-search-results/v1', provider: { kind: 'brave', id: 'reploid.server-search/brave', version: '1' },
          results: [{ sourceId: 'web-0123456789abcdef', url: 'https://example.org/a', title: 'A', excerpt: 'tower', retrievedAt: 5, contentHash: digest('c'), fetchToken: 'token.9' }],
          usage: { provider: 'brave', requests: 1, billable: true, costMicroUsd: 5000, rateLimit: null } }
        : { schema: 'reploid.server-passage/v1', url: 'https://example.org/a', text: 'tower text', retrievedAt: 6, contentHash: digest('d'),
          document: { url: 'https://example.org/a', status: 200, contentType: 'text/html', bytes: 900, byteSha256: digest('e'), characters: 40, sha256: digest('d'), start: 10, end: 20 } };
      return Response.json(reply);
    });
    const search = createServerSearch({ fetch });
    expect(await search.refresh()).toMatchObject({ state: 'ready', provider: 'brave' });
    const found = await search.provider.search('tower', { maxResults: 3 }, null);
    expect(calls[1]).toEqual({ url: '/api/retrieval/search', body: { query: 'tower', count: 3, expectProvider: 'brave' } });
    expect(found.usage).toEqual({ provider: 'brave', requests: 1, costMicroUsd: 5000 });
    const passage = await search.extractor.extract({ source: found.results[0], query: 'tower', limits: { maxSourceCharacters: 1200 }, signal: null });
    expect(calls[2].body).toEqual({ url: 'https://example.org/a', fetchToken: 'token.9', query: 'tower', maxCharacters: 1200 });
    expect(passage).toMatchObject({ sourceId: 'web-0123456789abcdef', text: 'tower text', document: { start: 10, end: 20, sha256: digest('d') } });
    const elsewhere = createServerSearch({ fetch: async () => Response.json({ enabled: true, provider: 'searxng' }) });
    expect(await elsewhere.refresh()).toMatchObject({ state: 'unavailable', provider: 'searxng' });
  });

  it('keeps and forwards only what the fetched pages supplied: their own address and title, not the search response', async () => {
    const hit = (n, title) => ({ sourceId: `web-${String(n).repeat(16)}`, url: `https://search-result.example/${n}`, title, excerpt: `Search snippet ${n}`,
      retrievedAt: 5, contentHash: digest('c'), fetchToken: `token.${n}` });
    const page = (n, title) => ({ schema: 'reploid.server-passage/v1', url: `https://search-result.example/${n}`, title, text: `Fetched page text ${n} about the tower.`,
      retrievedAt: 6, contentHash: digest('d'), document: { url: `https://publisher.example/final-${n}`, status: 200, contentType: 'text/html', bytes: 900,
        byteSha256: digest('e'), characters: 400, sha256: digest('d'), start: 10, end: 10 + `Fetched page text ${n} about the tower.`.length } });
    const fetch = async (url, init) => {
      const body = init.body ? JSON.parse(init.body) : null;
      const reply = url.endsWith('/status') ? { schema: 'reploid.server-search-status/v1', enabled: true, provider: 'brave' }
        : url.endsWith('/search') ? { schema: 'reploid.server-search-results/v1', provider: { kind: 'brave', id: 'reploid.server-search/brave', version: '1' },
          results: [hit(1, 'Search title 1'), hit(2, 'Search title 2')], usage: { provider: 'brave', requests: 1, billable: true, costMicroUsd: null, rateLimit: null } }
        : body.fetchToken === 'token.1' ? page(1, '  Publisher page   one ') : page(2, '');
      return Response.json(reply);
    };
    const search = createServerSearch({ fetch });
    await search.refresh();
    const retrieval = createRetrieval({ provider: search.provider, extractor: search.extractor });
    const request = retrieval.request({}, 'tower');
    const record = await retrieval.retrieve(retrieval.pending(request, 1), new AbortController().signal);
    expect(record.outcome).toBe('retrieved');
    expect(record.sources.map(source => [source.url, source.title])).toEqual([
      ['https://publisher.example/final-1', 'Publisher page one'], ['https://publisher.example/final-2', 'https://publisher.example/final-2']]);
    const kept = JSON.stringify(record) + renderSourceContext(record.sources);
    for (const fromSearch of ['Search title', 'Search snippet', 'search-result.example']) expect(kept).not.toContain(fromSearch);
  });
});
