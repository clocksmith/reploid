// @vitest-environment node
/**
 * One client API, every way in. Each case below is written once and runs unchanged against a browser tab
 * (shared/host/browser-tab.js, over its own swarm), a tab that only asks, as Zero and X do
 * (self/zero/request-inference.js over its own mesh), the Node server's participant
 * (server/participant-inference.js over its own requester) and that same server over HTTP (server/inference-api.js through
 * createInferenceClient). All answer through the real peer mesh; the link between the two computers and the text
 * generator are the test's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openRequestInference } from '../../self/zero/request-inference.js';
import { openBrowserTab } from '../../shared/host/browser-tab.js';
import http from 'node:http';
import { createParticipantInference } from '../../server/participant-inference.js';
import { createTextApi } from '../../server/text-api.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createWholeModelRequester } from '../../server/whole-model-requester.js';
import { GENERATION_SETTINGS_CAPABILITY } from '../../packages/reploid/src/mesh/generation-settings.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';

const tabLink = vi.hoisted(() => ({ create: null }));
vi.mock('../../packages/reploid/src/transport/index.js', async original => ({ ...await original(),
  createSwarmTransport: () => tabLink.create() }));

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

const model = { id: 'model', identity: 'sha256:' + 'a'.repeat(64), name: 'Model', provider: 'doppler' };
const pin = { id: model.id, identity: model.identity };
const messages = [{ role: 'user', content: 'private question' }];
const execution = (participants = { kind: 'open' }) => ({ protection: 'plaintext', route: 'remote', participants,
  allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] });
const ACK_MS = 60;

const limits = i => i ? { getGenerationSettingsCapability: () => ({ ...GENERATION_SETTINGS_CAPABILITY, maxOutputTokens: true }) } : {};

async function nodeParticipant(options) {
  let whole;
  const f = await createRecoveryMesh(cleanup, { ports: limits, ...options, meshConfig: i => i ? {} : { requestAckTimeoutMs: ACK_MS },
    authorize: async input => input.action === 'mesh.dispatch' ? whole.authorize(input) : true });
  whole = createWholeModelRequester({ mesh: f.requesterMesh, models: [{ ...model, generation: { maxTokens: 16 } }] });
  await vi.waitFor(() => expect(whole.getModels()).toHaveLength(1));
  return { f, participant: { executionClass: 'public-pool', getState: () => ({ models: whole.getModels() }),
    generate: (request, controls) => whole.generate(request, controls) } };
}

const hosts = {
  async 'browser tab'(options) {
    const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)),
      removeItem: key => values.delete(key) };
    let tab;
    const f = await createRecoveryMesh(cleanup, { ports: limits, ...options, async openRequester(createTransport) {
      tabLink.create = () => ({ getConnectedPeers: () => [], getIntroductions: () => null, ...createTransport() });
      tab = openBrowserTab({ models: () => [model], storage, service: { getState: () => ({ phase: 'idle' }), subscribe: () => () => {} },
        createPartitions: () => ({ getModels: () => [], stop: async () => {}, close: async () => {} }),
        createModelFiles: () => ({ attach: async () => {}, announce() {}, stop: async () => {}, close: async () => {}, getState: () => ({}) }),
        networkOptions: () => ({ autoConnect: false, discoveryScope: 'test', getInviteUrl: () => 'https://example.invalid/',
          config: resolveConfig({ overrides: { mesh: { enabled: true, roomId: 'recovery', requestAckTimeoutMs: ACK_MS } } }) }) });
      cleanup.push(() => tab.close());
      await tab.network.connect();
    } });
    await vi.waitFor(() => expect(tab.network.getState().consumer?.peers?.some(peer => peer.readiness === 'ready')).toBe(true));
    return { f, inference: tab.inference };
  },
  async 'browser tab that only asks'(options) {
    let host;
    const f = await createRecoveryMesh(cleanup, { ports: limits, ...options, async openRequester(createTransport) {
      host = openRequestInference({ location: new URL('https://replo.id/zero'), storage: null, createTransport, meshConfig: { roomId: 'recovery', requestAckTimeoutMs: ACK_MS } });
      cleanup.push(() => host.close());
      await host.connect();
    } });
    await vi.waitFor(async () => expect((await host.inference.listModels()).models).toHaveLength(1));
    return { f, inference: host.inference };
  },
  async 'Node server'(options) {
    const { f, participant } = await nodeParticipant(options);
    return { f, inference: createParticipantInference({ participant }) };
  },
  async 'Node server over HTTP'(options) {
    const { f, participant } = await nodeParticipant(options);
    const api = createTextApi({ participant, production: false, allowUnbilledTest: true, authorize: async () => true,
      authenticate: async req => req.headers.authorization === 'Bearer test-secret' ? { subject: 'caller' } : null,
      executionPolicyFor: () => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) });
    const server = http.createServer(api.handle);
    await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
    cleanup.push(async () => { await api.close(); server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); }); });
    return { f, inference: createInferenceClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: 'test-secret' }) };
  }
};

/** A provider that sends `parts` one at a time, waiting for `gate` before the last one. */
function streaming(parts, gate = Promise.resolve()) {
  const seen = { signal: null, settings: null };
  return { seen, async execute(_messages, update, controls) {
    seen.signal = controls.signal; seen.settings = controls.settings ?? null;
    for (const part of parts.slice(0, -1)) await update(part);
    await Promise.race([gate, new Promise((_, reject) => controls.signal.addEventListener('abort', () => reject(controls.signal.reason), { once: true }))]);
    await update(parts.at(-1));
    return { model: model.id, modelIdentity: model.identity, provider: 'doppler', adapterIdentities: [], content: parts.join(''),
      completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 7, generatedTokenCount: parts.length, stopReason: 'eos-token' } };
  } };
}
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const collect = async (events, until = () => false) => {
  const seen = [];
  for await (const event of events) { seen.push(event); if (until(event)) break; }
  return seen;
};
const shape = events => events.map(event => {
  if (event.type === 'output.delta') return `${event.sequence}:${event.text}`;
  return event.type === 'delivery' ? event.state : event.type;
});
const sent = f => f.wire.filter(row => row.i === 0 && row.type === 'reploid:generation-request');
const leaked = f => f.wire.filter(row => JSON.stringify(row.payload).includes(messages[0].content));

describe.each(Object.entries(hosts))('the client API on the %s', (_name, boot) => {
  const start = async (inference, requestId, { participants, generation, ...options } = {}) => {
    const plan = await inference.prepare({ model: pin, execution: execution(participants), ...(generation ? { generation } : {}) });
    return inference.run({ planId: plan.id, requestId, input: { messages } }, { approve: () => true, ...options });
  };

  it('starts a request, streams it in order and ends with one result', async () => {
    const { f, inference } = await boot(streaming(['one ', 'two ', 'three']));
    const run = await start(inference, 'stream');
    const events = await collect(run.events);
    expect(shape(events)).toEqual(['admitted', '0:one ', '1:two ', '2:three', 'completed']);
    expect(events[0].route).toMatchObject({ shape: 'remote', backend: 'doppler-plaintext/v1', participants: [f.identities[1].peerId] });
    const result = await run.result;
    expect(events.at(-1).result).toEqual(result);
    expect(result).toMatchObject({ requestId: 'stream', status: 'completed', output: { text: 'one two three', finishReason: 'stop' },
      usage: { inputTokens: 7, outputTokens: 3 } });
  });

  it('lists the models another computer serves, as pins the caller can prepare', async () => {
    const gate = deferred(), { inference } = await boot(streaming(['one ', 'two'], gate.promise));
    const listed = async () => (await inference.listModels()).models;
    expect(await inference.listModels()).toMatchObject({ advisory: true, checkedAt: expect.any(String) });
    expect(await listed()).toEqual([{ ...pin, adapterIdentities: [], routes: [{ route: 'remote', availability: 'ready' }] }]);
    const [{ routes, ...first }] = await listed();
    expect(routes).toHaveLength(1);
    const plan = await inference.prepare({ model: first, execution: execution() });
    const run = await inference.run({ planId: plan.id, requestId: 'listed', input: { messages } });
    await collect(run.events, event => event.type === 'output.delta');
    await vi.waitFor(async () => expect((await listed())[0].routes).toEqual([{ route: 'remote', availability: 'busy' }]));
    gate.resolve();
    expect(await run.result).toMatchObject({ status: 'completed' });
    await vi.waitFor(async () => expect((await listed())[0].routes).toEqual([{ route: 'remote', availability: 'ready' }]));
  });

  it('applies the output limit of the plan at the provider', async () => {
    const provider = streaming(['one ', 'two']), { inference } = await boot(provider);
    const run = await start(inference, 'limited', { generation: { maxOutputTokens: 5 } });
    expect(await run.result).toMatchObject({ status: 'completed', output: { text: 'one two' } });
    expect(provider.seen.settings).toMatchObject({ maxOutputTokens: 5 });
  });

  it('cancels a running request: the provider stops and no partial text becomes a result', async () => {
    const provider = streaming(['one ', 'never'], new Promise(() => {}));
    const { f, inference } = await boot(provider);
    const run = await start(inference, 'cancel');
    const events = await collect(run.events, event => { if (event.type === 'output.delta') run.cancel(); return false; });
    expect(shape(events)).toEqual(['admitted', '0:one ', 'cancelled']);
    expect(await run.result).toMatchObject({ status: 'cancelled', output: null });
    await vi.waitFor(() => expect(provider.seen.signal.aborted).toBe(true));
    expect(f.executions).toBe(1);
  });

  it('reports a lost connection and its return, and the provider runs the request once', async () => {
    let lost = 0;
    const { f, inference } = await boot({ ...streaming(['one ', 'two']), drop: (type, _payload, i) => i === 0 && type === 'reploid:generation-request' && lost++ === 0 });
    const run = await start(inference, 'reconnect');
    expect(shape(await collect(run.events))).toEqual(['admitted', 'reconnecting', 'connected', '0:one ', '1:two', 'completed']);
    expect(sent(f)).toHaveLength(2);
    expect(new Set(sent(f).map(row => row.payload.requestId)).size).toBe(1);
    expect(f.executions).toBe(1);
  });

  it('lets a client that dropped off rejoin the same request and miss nothing', async () => {
    const gate = deferred(), { f, inference } = await boot(streaming(['one ', 'two ', 'three'], gate.promise));
    const run = await start(inference, 'rejoin');
    expect(shape(await collect(run.events, event => event.type === 'output.delta'))).toEqual(['admitted', '0:one ']);
    const again = await inference.attach({ requestId: 'rejoin', afterSequence: 0 });
    expect(again).toMatchObject({ requestId: 'rejoin', attemptId: run.attemptId });
    const rest = collect(again.events);
    gate.resolve();
    expect(shape(await rest)).toEqual(['admitted', '1:two ', '2:three', 'completed']);
    // After it ended, the whole run can still be read, and starting it again joins it instead of sending it twice.
    expect(shape(await collect((await inference.attach({ requestId: 'rejoin' })).events))).toEqual(['admitted', '0:one ', '1:two ', '2:three', 'completed']);
    expect(await inference.run({ planId: run.planId, requestId: 'rejoin', input: { messages } })).toBe(run);
    expect(sent(f)).toHaveLength(1);
    expect(f.executions).toBe(1);
    await expect(inference.attach({ requestId: 'never-ran' })).rejects.toMatchObject({ code: 'EXECUTION_RUN_UNKNOWN' });
    // Rejoining while that start is being refused finds no run; the refusal itself goes to whoever started it.
    const refused = inference.run({ planId: 'no-such-plan', requestId: 'refused-start', input: { messages } });
    const joined = inference.attach({ requestId: 'refused-start' });
    await expect(refused).rejects.toMatchObject({ code: 'EXECUTION_PLAN_EXPIRED' });
    await expect(joined).rejects.toMatchObject({ code: 'EXECUTION_RUN_UNKNOWN' });
    await expect(inference.attach({ requestId: 'rejoin', afterSequence: -2 })).rejects.toMatchObject({ code: 'EXECUTION_REQUEST_INVALID' });
  });

  it('a rejoined client can cancel the run', async () => {
    const provider = streaming(['one ', 'never'], new Promise(() => {}));
    const { inference } = await boot(provider);
    const run = await start(inference, 'rejoin-cancel');
    await collect(run.events, event => event.type === 'output.delta');
    (await inference.attach({ requestId: 'rejoin-cancel' })).cancel();
    expect(await run.result).toMatchObject({ status: 'cancelled', output: null });
  });

  it('sends nothing when the caller says no, or for a model or placement this route cannot serve', async () => {
    const { f, inference } = await boot(streaming(['one']));
    const refused = await start(inference, 'refused', { approve: () => false });
    expect(shape(await collect(refused.events))).toEqual(['failed']);
    expect(await refused.result).toMatchObject({ status: 'failed', output: null });
    await expect(inference.prepare({ model: { id: 'other', identity: model.identity }, execution: execution() }))
      .rejects.toMatchObject({ code: 'EXECUTION_ROUTE_UNAVAILABLE' });
    await expect(inference.prepare({ model: pin, execution: { protection: 'plaintext', route: 'local', allowMetadata: execution().allowMetadata } }))
      .rejects.toMatchObject({ code: 'EXECUTION_ROUTE_UNAVAILABLE' });
    const { capabilities } = await inference.listCapabilities({ model: pin, constraints: { participants: { kind: 'open' } } });
    expect(capabilities.filter(row => row.status === 'available').map(row => row.protection)).toEqual(['plaintext']);
    expect(sent(f)).toEqual([]);
    expect(leaked(f)).toEqual([]);
    expect(f.executions).toBe(0);
  });

  it('reports a provider failure as a failed run, with the text so far not returned as a result', async () => {
    const { inference } = await boot({ async execute(_messages, update) { await update('one '); throw new Error('device lost'); } });
    const run = await start(inference, 'provider-failed');
    expect(shape(await collect(run.events))).toEqual(['admitted', '0:one ', 'failed']);
    expect(await run.result).toMatchObject({ status: 'failed', output: null, error: { message: expect.any(String) } });
  });
});

// The other hosts look for a named computer, or wait for it, when the request runs; a page that only asks has only the computers it sees.
it('a page that only asks plans for a named computer only when that computer serves the model', async () => {
  const { f, inference } = await hosts['browser tab that only asks'](streaming(['one ', 'two']));
  const plan = ids => inference.prepare({ model: pin, execution: execution({ kind: 'named', ids }) });
  expect((await plan([f.identities[1].peerId])).route.participants).toEqual([f.identities[1].peerId]);
  await expect(plan([f.identities[0].peerId])).rejects.toMatchObject({ code: 'EXECUTION_ROUTE_UNAVAILABLE' });
  expect(sent(f)).toHaveLength(0);
});
