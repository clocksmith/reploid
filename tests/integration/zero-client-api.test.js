// @vitest-environment node
/**
 * Zero's model turns over the client API. Every case runs twice, unchanged: through the page's own request-only connection
 * (self/zero/request-inference.js) and through a Node server (createInferenceClient). The peer mesh and the request path are
 * real; the link between the two computers and the text generator are the test's.
 */
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openRequestInference } from '../../self/zero/request-inference.js';
import { createZeroMesh } from '../../self/zero/mesh.js';
import { createZeroProvider } from '../../self/zero/provider.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createTextApi } from '../../server/text-api.js';
import { createWholeModelRequester } from '../../server/whole-model-requester.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

const model = { id: 'served', identity: 'sha256:' + 'a'.repeat(64), name: 'Served', provider: 'doppler' };
const better = { id: 'better', identity: 'sha256:' + 'b'.repeat(64) };
const messages = [{ role: 'user', content: 'private question' }];
const row = ({ id, identity }) => ({ id, identity, messages });
const answer = (content, stopReason = 'eos-token') => ({ model: model.id, modelIdentity: model.identity, provider: 'doppler', adapterIdentities: [], content,
  completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 7, generatedTokenCount: 3, stopReason } });

const backends = {
  async 'the page itself'(options) {
    let host;
    // Joined before the provider is: this test's link does not announce a computer again to one that joins later.
    const f = await createRecoveryMesh(cleanup, { modelId: model.id, ...options, async openRequester(createTransport) {
      host = openRequestInference({ location: new URL('https://replo.id/zero'), storage: null, createTransport, meshConfig: { roomId: 'recovery' } });
      await host.connect();
    } });
    return { f, zero: { openHost: () => host } };
  },
  async 'a Node server'(options) {
    const { f, baseUrl } = await nodeServer(options);
    const inference = createInferenceClient({ baseUrl, token: 'test-secret' });
    return { f, zero: { openHost: () => ({ inference }) } };
  },
  // The page's own default host (openZeroHost), told by its URL to ask that server: nothing is injected.
  async 'a Node server the page URL chooses'(options) {
    const { f, baseUrl } = await nodeServer({ ...options, anonymous: true });
    return { f, zero: { location: new URL(`https://replo.id/zero?server=${encodeURIComponent(baseUrl)}`) } };
  }
};

/** A Node server whose requester reaches the test's peer mesh; `anonymous` admits a caller without a token. */
async function nodeServer({ anonymous = false, ...options }) {
  let whole;
  const f = await createRecoveryMesh(cleanup, { modelId: model.id, ...options, authorize: async input => input.action === 'mesh.dispatch' ? whole.authorize(input) : true });
  whole = createWholeModelRequester({ mesh: f.requesterMesh, models: [model] });
  const api = createTextApi({ production: false, allowUnbilledTest: true, authorize: async () => true,
    participant: { executionClass: 'public-pool', getState: () => ({ models: whole.getModels() }), generate: (request, controls) => whole.generate(request, controls) },
    authenticate: async req => anonymous || req.headers.authorization === 'Bearer test-secret' ? { subject: 'zero' } : null,
    executionPolicyFor: () => createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) });
  const server = http.createServer(api.handle);
  await new Promise(resolve => { server.listen(0, '127.0.0.1', resolve); });
  cleanup.push(async () => { await api.close(); server.closeAllConnections(); await new Promise(resolve => { server.close(resolve); }); });
  return { f, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

describe.each(Object.entries(backends))('Zero answering through %s', (_name, boot) => {
  const open = (zero, options = {}) => {
    const seen = [], mesh = createZeroMesh({ preferMs: 0, ...zero, ...options, onStatus: ({ phase, model: id }) => seen.push(id ? `${phase}:${id}` : phase) });
    cleanup.push(() => mesh.close());
    return { mesh, seen };
  };
  const requests = f => f.wire.filter(item => item.i === 0 && item.type === 'reploid:generation-request');

  it('asks the best model that is served and reports each step', async () => {
    const { f, zero } = await boot({ execute: async (_messages, update) => { await update('whole answer'); return answer('whole answer'); } });
    const { mesh, seen } = open(zero);
    expect(await mesh.generate({ models: [row(better), row(model)] })).toEqual({ content: 'whole answer', model: model.id });
    expect(seen).toEqual(['connecting', 'discovering', `answering:${model.id}`, `ready:${model.id}`]);
    expect(requests(f)).toHaveLength(1);
    expect(requests(f)[0].payload).toMatchObject({ model: model.id, modelIdentity: model.identity, messages,
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) });
  });

  it('continues an answer that was cut off, with the same model', async () => {
    const first = 'The first part of a long answer that stops in the mid', asked = [];
    const { zero } = await boot({ execute: async (input, update) => {
      asked.push(input);
      const text = asked.length === 1 ? first : `${first.slice(-40)}dle of a word.`;
      await update(text);
      return answer(text, asked.length === 1 ? 'max-tokens' : 'eos-token');
    } });
    expect((await open(zero).mesh.generate({ models: [row(model)] })).content).toBe(`${first}dle of a word.`);
    expect(asked[1].slice(0, 2)).toEqual([...messages, { role: 'assistant', content: first }]);
    expect(asked).toHaveLength(2);
  });

  it('stops the answering computer when the person stops, and sends nothing when nobody serves the model', async () => {
    const started = Promise.withResolvers();
    let signal;
    const { f, zero } = await boot({ execute: async (_messages, update, controls) => {
      ({ signal } = controls);
      await update('partial');
      started.resolve();
      await new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    } });
    const { mesh, seen } = open(zero, { findMs: 300 });
    await expect(mesh.generate({ models: [row(better)] })).rejects.toThrow('No computer on the Reploid mesh is ready. Nothing was sent.');
    expect(seen.at(-1)).toBe('unavailable');
    expect(f.wire.filter(item => JSON.stringify(item.payload).includes(messages[0].content))).toEqual([]);
    const stop = new AbortController(), asking = mesh.generate({ models: [row(model)], signal: stop.signal });
    await started.promise;
    stop.abort(new Error('Stopped by the person'));
    await expect(asking).rejects.toThrow('Stopped by the person');
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(f.executions).toBe(1);
  });

  it('reads the agent envelope from the answer, as a whole Zero turn does', async () => {
    const content = JSON.stringify({ content: 'Reading it', toolCalls: [] });
    const { zero } = await boot({ execute: async (_messages, update) => { await update(content); return answer(content); } });
    const provider = createZeroProvider({ createMesh: () => open(zero).mesh, getLocation: () => new URL('https://replo.id/zero') });
    const result = await provider.chat(messages, { provider: 'reploid', models: [{ id: model.id, identity: model.identity, maxBytes: 4096 }] }, 'turn');
    expect(result).toEqual({ content: 'Reading it', toolCalls: [], provider: 'reploid', model: model.id });
  });
});
