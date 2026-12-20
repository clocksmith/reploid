// @vitest-environment node
/**
 * A Poolday conversation on another host of the client API: a Node server's inference API over HTTP
 * (createInferenceClient), given to createChatSession as `inference`. The answer is saved from the API's result alone.
 * The peer mesh behind the server and its request path are real; the link and the text generator are the test's.
 */
import http from 'node:http';
import { afterEach, expect, it } from 'vitest';
import { createChatSession } from '../../apps/poolday/host/chat-session.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createTextApi } from '../../server/text-api.js';
import { createWholeModelRequester } from '../../server/whole-model-requester.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';
import { createChatTestService } from '../fixtures/chat-service.js';
import { memoryStorage } from '../helpers/memory-storage.js';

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
  return { f, inference: createInferenceClient({ baseUrl: `http://127.0.0.1:${server.address().port}` }) };
}

const prompts = f => f.wire.filter(row => row.i === 0 && row.type === 'reploid:generation-request');

it('saves an answer from a Node server with the computer and receipt that server reports', async () => {
  const { f, inference } = await serverInference(async (_messages, update) => { await update('one '); await update('two'); return answer('one two'); });
  const session = createChatSession({ storage: memoryStorage(), service: createChatTestService(), models: [model], inference });
  cleanup.push(() => session.close());
  session.setRemoteAnswersEnabled(true);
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
  const thread = session.createThread({ model, privacy: network, executionLocation: 'network' });
  expect(() => session.send(thread, 'Count to two.')).toThrow(/Network answers are off/);
  expect(prompts(f)).toEqual([]);
});
