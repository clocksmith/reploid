// @vitest-environment node
/**
 * A Poolday conversation on another host of the client API: a Node server's inference API over HTTP
 * (createInferenceClient), given to createChatSession as `inference`. The answer is saved from the API's result alone.
 * The peer mesh behind the server and its request path are real; the link and the text generator are the test's.
 */
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { createProductSession } from '../../apps/poolday/host/product-session.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createTextApi } from '../../server/text-api.js';
import { createWholeModelRequester } from '../../server/whole-model-requester.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';
import { LOCAL_DOPPLER_MODELS } from '../../shared/config/doppler-local-models.js';
import { createConversationController } from '../../apps/poolday/host/decisions/conversation-controller.js';
import { createServerSearch } from '../../apps/poolday/host/server-search.js';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

const model = { id: 'served', identity: 'sha256:' + 'a'.repeat(64), name: 'Served', provider: 'doppler', adapters: [] };
const network = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const answer = (content, stopReason = 'eos-token') => ({ model: model.id, modelIdentity: model.identity, provider: 'doppler', adapterIdentities: [], content,
  completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 7, generatedTokenCount: 3, stopReason } });

async function serverInference(execute) {
  let whole;
  const f = await createRecoveryMesh(cleanup, { modelId: model.id, execute, authorize: async input => input.action === 'mesh.dispatch' ? whole.authorize(input) : true });
  whole = createWholeModelRequester({ mesh: f.requesterMesh, models: [model] });
  const api = createTextApi({ production: false, allowUnbilledTest: true, authorize: async () => true,
    participant: { executionClass: 'public-pool', getState: () => ({ models: whole.getModels() }), generate: (request, controls) => whole.generate(request, controls) },
    authenticate: async () => ({ subject: 'poolday' }), executionPolicyFor: () => network });
  const server = http.createServer(api.handle);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  cleanup.push(async () => { await api.close(); server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); }); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { f, baseUrl, inference: createInferenceClient({ baseUrl }) };
}

const prompts = f => f.wire.filter(row => row.i === 0 && row.type === 'reploid:generation-request');

it('saves an answer from a Node server with the computer and receipt that server reports', async () => {
  const { f, inference } = await serverInference(async (_messages, update) => { await update('one '); await update('two'); return answer('one two'); });
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model], inference });
  cleanup.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
  await expect.poll(() => session.getState().discoveryPhase).toBe('observed');
  const thread = session.createThread({ model, privacy: network, executionLocation: 'network' });
  const sent = await session.send(thread, 'Count to two.');
  expect(sent.error).toBeFalsy();
  const [saved] = session.getState().threads;
  expect(saved.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'one two', status: 'completed' });
  const [attempt] = saved.attempts;
  // The computer is the one the server's receipt names; the page could not observe it and does not claim to.
  expect(attempt.execution).toMatchObject({ provider: 'peer', placement: 'peer-whole-request', peerId: attempt.execution.receipt.route.participants[0],
    stopReason: 'eos-token' });
  expect(attempt.execution.receipt).toMatchObject({ schema: 'reploid.execution-receipt/v2', status: 'completed', requestId: attempt.id, routeKind: 'remote' });
  expect(attempt.privacyBinding).toBeTruthy();
  expect(prompts(f)).toHaveLength(1);
});

it('sends nothing to the server\'s computers while network answers are off', async () => {
  const { f, inference } = await serverInference(async () => answer('never'));
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model], inference });
  cleanup.push(() => session.close());
  session.setRemoteAnswersEnabled(false);
  await expect.poll(() => session.getState().discoveryPhase).toBe('observed');
  const thread = session.createThread({ model, privacy: network, executionLocation: 'network' });
  expect(() => session.send(thread, 'Count to two.')).toThrow(/Network answers are off/);
  expect(prompts(f)).toEqual([]);
});

/** The server's client with each disclosure preview changed on its way to the page, as a server that misbehaves would send it. */
const tampered = (inference, change) => ({ ...inference,
  run: (request, options) => inference.run(request, { ...options, ...(options.approve ? { approve: (preview, route) => options.approve(change(preview), route) } : {}) }) });

async function networkSession(inference) {
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model], inference });
  cleanup.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
  await expect.poll(() => session.getState().discoveryPhase).toBe('observed');
  return { session, thread: session.createThread({ model, privacy: network, executionLocation: 'network' }) };
}

it.each([
  ['an approval window that already ended', preview => ({ ...preview, expiresAt: 1 })],
  ['a disclosure the server called private', preview => ({ ...preview, disclosure: 'private' })],
  ['another operation', preview => ({ ...preview, operation: 'generate-partition' })]
])('sends nothing when the server\'s preview carries %s', async (_name, change) => {
  const { f, inference } = await serverInference(async () => answer('never'));
  const { session, thread } = await networkSession(tampered(inference, change));
  const sent = await session.send(thread, 'Count to two.');
  expect(sent.error).toBeTruthy();
  expect(prompts(f)).toEqual([]);
});

it('a conversation answered by one computer reaches no other through the server', async () => {
  const { f, inference } = await serverInference(async () => answer('one two'));
  let other = false;
  const { session, thread } = await networkSession(tampered(inference, preview => other ? { ...preview, recipientIdentity: 'peer:another' } : preview));
  expect((await session.send(thread, 'Count to two.')).error).toBeFalsy();
  other = true;
  const sent = await session.send(thread, 'Count to three.');
  expect(sent.error).toBeTruthy();
  expect(prompts(f)).toHaveLength(1);
});

it('refuses an answer from a computer the server never asked the page to approve', async () => {
  const { inference } = await serverInference(async () => answer('unasked'));
  const unasked = { ...inference, run: (request, { approve: _approve, ...options }) => inference.run(request, options) };
  const { session, thread } = await networkSession(unasked);
  const sent = await session.send(thread, 'Count to two.');
  expect(sent.error).toMatch(/did not approve/);
  expect(session.getState().threads[0].messages.at(-1)?.content).not.toBe('unasked');
});

it('refuses a remote answer whose receipt names no computer', async () => {
  const { inference } = await serverInference(async () => answer('never'));
  let planId;
  const empty = { ...inference, prepare: async (...args) => { const plan = await inference.prepare(...args); planId = plan.id; return plan; },
    run: async ({ requestId }) => ({ events: (async function* () {})(), cancel() {}, result: Promise.resolve({ requestId, attemptId: 'a', status: 'completed',
      output: { text: 'nobody', stopReason: 'eos-token' }, usage: null, settlement: null,
      executionReceipt: { status: 'completed', planId, requestId, requested: { model: { id: model.id, identity: model.identity, adapterIdentities: [] } },
        route: { shape: 'remote', participants: [] } } }) }) };
  const { session, thread } = await networkSession(empty);
  const sent = await session.send(thread, 'Count to two.');
  expect(sent.error).toMatch(/did not approve/);
});

it('takes its models from the server and answers with the one it chose, with no catalog of its own', async () => {
  const { inference } = await serverInference(async () => answer('one two'));
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [], inference });
  cleanup.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
  await expect.poll(() => session.getState().discoveryPhase).toBe('observed');
  const state = session.getState();
  expect(state.models.map(row => [row.id, row.identity, row.name, row.availability])).toEqual([[model.id, model.identity, model.id, 'ready']]);
  const thread = session.createThread({ model: state.defaultModels.network, privacy: network, executionLocation: 'network' });
  expect((await session.send(thread, 'Count to two.')).error).toBeFalsy();
  expect(session.getState().threads[0].messages.at(-1).content).toBe('one two');
});

it('a server that cannot be reached ends discovery with no models', async () => {
  const closedPort = http.createServer();
  await new Promise(resolve => { closedPort.listen(0, '127.0.0.1', resolve); });
  const baseUrl = `http://127.0.0.1:${closedPort.address().port}`;
  await new Promise(resolve => { closedPort.close(resolve); });
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model], inference: createInferenceClient({ baseUrl }) });
  cleanup.push(() => session.close());
  await expect.poll(() => session.getState().discoveryPhase).toBe('interrupted');
  expect(session.getState().models).toEqual([]);
});

describe('the catalog a server\'s model list makes', () => {
  const listing = (...answers) => ({ listModels: () => answers.shift()() });
  const open = inference => {
    const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: LOCAL_DOPPLER_MODELS, inference });
    cleanup.push(() => session.close());
    return session;
  };
  const base = LOCAL_DOPPLER_MODELS.find(row => row.availableAdapters?.length);
  const [adapter] = base.availableAdapters;
  const row = (model, routes, adapterIdentities = []) => ({ id: model.id, identity: model.identity, adapterIdentities, routes });

  it('offers a served adapter as the selection a tab would offer, and leaves out what is only split or not routed', async () => {
    const [other] = LOCAL_DOPPLER_MODELS.filter(model => model !== base);
    const session = open(listing(async () => ({ models: [
      row(base, [{ route: 'remote', availability: 'busy' }], [adapter.identity]),
      row(other, [{ route: 'split', availability: 'ready' }]),
      { id: 'unrouted', identity: 'sha256:' + 'c'.repeat(64), adapterIdentities: [], routes: [] }
    ] })));
    await expect.poll(() => session.getState().discoveryPhase).not.toBe('searching');
    expect(session.getState().models.map(model => [model.selectionId ?? model.id, model.name, model.availability]))
      .toEqual([[base.id + '/' + adapter.id, adapter.name, 'busy']]);
  });

  it('keeps the latest read of the list when an earlier one ends after it', async () => {
    let failFirst;
    const session = open(listing(() => new Promise((_resolve, reject) => { failFirst = reject; }),
      async () => ({ models: [row(base, [{ route: 'remote', availability: 'ready' }])] })));
    session.refreshNetwork();
    await expect.poll(() => session.getState().models.map(model => model.id)).toEqual([base.id]);
    failFirst(new Error('the first read ended late'));
    await new Promise(resolve => { setTimeout(resolve, 20); });
    expect(session.getState().models.map(model => model.id)).toEqual([base.id]);
    expect(session.getState().network.introductionState).toBe('connected');
  });
});

it('a product session on a Node server offers no network of its own and asks no hosted service', async () => {
  const { inference, baseUrl } = await serverInference(async () => answer('one two'));
  const asked = [];
  const fetch = globalThis.fetch;
  globalThis.fetch = (input, init) => { asked.push(new URL(String(input), 'http://page.invalid').origin); return fetch(input, init); };
  cleanup.push(() => { globalThis.fetch = fetch; });
  const host = await createProductSession({ storage: memoryStorage(), eventTarget: new EventTarget(), inference });
  cleanup.push(() => host.close());
  await expect.poll(() => host.chat.getState().discoveryPhase).toBe('observed');
  await host.search.refresh();
  expect(host.swarm).toBeNull();
  expect('operationSharing' in host).toBe(false);
  expect(host.documents.getState().delegation.available).toBe(false);
  await expect(host.training.peers()).toEqual([]);
  // The server, and the page's own origin for search; nothing else.
  expect([...new Set(asked)].sort()).toEqual([baseUrl, 'http://page.invalid'].sort());
});

it('a lost connection fails the answer once, with nothing left unhandled', async () => {
  const { inference } = await serverInference(async () => answer('never'));
  const unhandled = [];
  const record = reason => unhandled.push(reason);
  process.on('unhandledRejection', record);
  cleanup.push(() => { process.off('unhandledRejection', record); });
  const lost = { ...inference, run: async () => {
    const result = Promise.reject(new Error('Lost contact with the server.'));
    result.catch(() => {});
    return { events: (async function* () { await new Promise(resolve => { setTimeout(resolve, 20); }); throw new Error('stream closed'); })(), result, cancel() {} };
  } };
  const { session, thread } = await networkSession(lost);
  const sent = await session.send(thread, 'Count to two.');
  expect(sent.error).toMatch(/Lost contact/);
  await new Promise(resolve => { setTimeout(resolve, 50); });
  expect(unhandled).toEqual([]);
});

it('answers a message that asks for a web search at once when its server offers none: no contributor can come later', async () => {
  const { baseUrl, inference } = await serverInference(async () => answer('I cannot browse.'));
  const target = new EventTarget(); target.location = new URL('http://localhost/');
  const host = await createProductSession({ storage: memoryStorage(), networkOptions: () => ({}), eventTarget: target, inference, search: createServerSearch({ baseUrl }) });
  cleanup.push(() => host.close());
  host.chat.setRemoteAnswersEnabled(true);
  await expect.poll(() => host.chat.getState().discoveryPhase).toBe('observed');
  host.chat.select(host.chat.createThread({ model, privacy: network, executionLocation: 'network' }));
  const controller = createConversationController(host.chat, { storage: memoryStorage(), viewState: {}, webSearch: host.webSearch, search: host.search, href: () => 'http://localhost/' });
  cleanup.push(() => controller.dispose());
  await host.search.refresh();
  controller.setDraft('search the web for tide tables'); controller.send();
  await expect.poll(() => host.chat.getState().threads[0].attempts.length, { timeout: 4000 }).toBe(1);
  expect(controller.getSnapshot().composer.error).toBe('');
});
