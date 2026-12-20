// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import http from 'node:http';
import { createTextApi } from '../../server/text-api.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { openFleetCredits } from '../../server/fleet/credits.js';
import { startFleetService } from '../../server/fleet/service.js';
import { createFleetClient } from '../../server/fleet/client.js';
import { createFleetRequester, buildFleetRequestOutcome } from '../../server/fleet/requester.js';
import { createFleetExecutionAdmission } from '../../shared/pool/fleet-execution-admission.js';
import { startFleetTextApi } from '../../server/fleet/text-api.js';
import tunnelWorker from '../../server/fleet/cloudflare-tunnel-worker.js';
import { createWholeModelRequester } from '../../server/whole-model-requester.js';
import { createInferenceClient } from '../../packages/reploid/src/inference/index.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';

const model = { id: 'qwen-3-5-2b-q4k-ef16-af32', identity: 'sha256:' + 'a'.repeat(64), provider: 'doppler', generation: { maxTokens: 16 } };
const token = 'synthetic-fleet-api-bearer-secret-0123456789abcdef';
const roomId = 'reploid-swarm-fleet-fixture';
/** The one `reploid` extension: pinned model, the named participants allowed to read the prompt, and the private pool. */
const extension = (ids, more = {}) => ({ poolId: roomId, model: { identity: model.identity }, execution: { protection: 'plaintext', route: 'auto',
  participants: { kind: 'named', ids }, allowMetadata: ['model-id', 'timing', 'length', 'access-patterns'] }, ...more });

let root, keys, credits, service, requesterCredits, providerCredits;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'fleet-text-api-'));
  keys = await Promise.all([0, 1, 2].map(() => createSigningIdentity({ algorithm: 'Ed25519' })));
  credits = await openFleetCredits({
    file: path.join(root, 'credits.sqlite'),
    computers: keys.slice(0, 2).map((key, index) => ({
      id: `machine-${index}`, name: `Machine ${index}`, ownerId: `machine-${index}`,
      providers: [{ participantId: key.peerId, publicJwk: key.publicJwk }]
    })),
    policy: {
      schema: 'reploid.service-credit-policy/v1', version: 'test/1', unit: 'noncash-service-credit',
      creditsPerOutputToken: 1, maxDebt: 100, maxOutputTokens: 16, maxPendingPerComputer: 2,
      maxClockSkewMs: 10000, maxRequestMs: 60000, allowSameOwner: true, wholeModelTerminalCharge: 0
    }
  });
  service = await startFleetService({
    credits, models: [model],
    placementPolicy: { maxMeasurementAgeMs: 60000, maxObservationAgeMs: 10000, minResidencyMs: 1000, maxRouteCandidates: 100, queuedRequestsPerReplica: 2 }
  });
  requesterCredits = createFleetClient({ url: service.url, identity: keys[0] });
  providerCredits = createFleetClient({ url: service.url, identity: keys[1] });
});

afterEach(async () => {
  await service?.close();
  credits?.close();
  await rm(root, { recursive: true, force: true });
});

function createHostAdapter(wholeRequester, mesh = null) {
  const outcomes = new Map(), allOutcomes = [];
  const recordOutcome = outcome => {
    allOutcomes.push(outcome);
    if (outcome?.attemptId) outcomes.set(outcome.attemptId, outcome);
    if (outcome?.reservationId) outcomes.set(outcome.reservationId, outcome);
    return outcome;
  };
  const lookupOutcome = id => outcomes.get(id) ?? null;
  const resolveProviderId = (_reservationId, binding) => {
    const target = binding?.providers?.[0]?.participantId;
    const peers = mesh?.getSwarmSnapshot().peers || [];
    return peers.find(peer => peer.participantId === target)?.peerId ?? null;
  };
  const textParticipant = {
    roomId,
    executionClass: 'private-pool',
    getState: () => ({ models: wholeRequester.getModels() }),
    generate: (request, controls) => wholeRequester.generate(request, controls),
    recoverGeneration: wholeRequester.recover ? (request, reference, controls) => wholeRequester.recover(request, reference, controls) : undefined
  };
  return {
    identity: keys[0],
    credits: requesterCredits,
    outcomes: allOutcomes,
    outcome: lookupOutcome,
    async inspectOutcome(id) {
      const prior = lookupOutcome(id);
      const reservationId = prior?.reservationId ?? id;
      const row = await requesterCredits.call('request', { id: reservationId });
      const dispatched = row.state !== 'reserved' && row.state !== 'abandoned';
      const settlement = row.state === 'settled' ? row.outcome : { id: reservationId, status: 'pending' };
      return recordOutcome(buildFleetRequestOutcome({
        attemptId: prior?.attemptId ?? null,
        threadId: prior?.threadId ?? null,
        reservationId,
        executionId: row.binding.executionId,
        mode: row.binding.mode,
        model: row.binding.model,
        providerId: prior?.providerId ?? null,
        providerIdentity: row.binding.providers[0]?.participantId ?? null,
        inputDigest: row.binding.inputDigest,
        phase: dispatched ? 'in-flight' : 'queued',
        dispatched,
        acknowledged: prior?.acknowledged ?? { deltaCount: 0, outputCharacters: 0, acknowledgedOutputTokens: 0 },
        settlement,
        maximum: dispatched ? row.binding.maximum : 0
      }));
    },
    allowsModel: candidate => candidate?.id === model.id && candidate?.identity === model.identity,
    async enrolledRecipients() {
      const network = await requesterCredits.call('computers', {});
      return new Set((network.computers || []).flatMap(row => row.participantIds || []));
    },
    textParticipant,
    // The plan's charge cap, quoted from the same credit terms as the accounted requester (the real host's port).
    chargeCeiling: request => createFleetRequester({ participant: textParticipant, identity: keys[0], credits: requesterCredits, maxOutputTokens: 16 })
      .chargeCeiling(request),
    async runAccountedGeneration(request, controls, execute) {
      if (request.generationRequest && request.generationRequest.maxOutputTokens > 16) {
        throw Object.assign(Error('max_output_tokens exceeds fleet credit policy'), { status: 400, param: 'max_output_tokens' });
      }
      const requester = createFleetRequester({
        participant: { generate: execute, recoverGeneration: textParticipant.recoverGeneration },
        identity: keys[0],
        credits: requesterCredits,
        maxOutputTokens: 16,
        onOutcome: recordOutcome,
        lookupOutcome,
        resolveProviderId
      });
      const result = await requester.generate(request, controls);
      return { ...result, execution: { ...result.execution, serviceCredit: result.serviceCredit } };
    },
    async recoverAccountedGeneration(input, controls, recoverExecution) {
      const requester = createFleetRequester({
        participant: textParticipant,
        identity: keys[0],
        credits: requesterCredits,
        maxOutputTokens: 16,
        onOutcome: recordOutcome,
        lookupOutcome,
        resolveProviderId
      });
      return requester.recover(input, controls, recoverExecution);
    }
  };
}

const parseSse = raw => raw.trim().split('\n\n').map(frame => {
  const [eventLine, dataLine] = frame.split('\n');
  const parsed = JSON.parse(dataLine.slice(6));
  expect(eventLine).toBe(`event: ${parsed.type}`);
  return parsed;
});

it('refuses non-loopback HTTP binding without TLS and unauthenticated requests before execution', async () => {
  const host = createHostAdapter({ getModels: () => [], generate: vi.fn() });
  await expect(startFleetTextApi({ host, token, listenHost: '0.0.0.0' })).rejects.toThrow('TLS');
  const api = await startFleetTextApi({ host, token });
  try {
    expect((await fetch(`${api.url}/models`)).status).toBe(401);
    expect((await fetch(`${api.url}/responses`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' },
      body: JSON.stringify({ model: model.id, input: 'hi', store: false })
    })).status).toBe(401);
  } finally { await api.close(); }
});

it('rejects an explicit private network request under a local-only operator policy before accounting', async () => {
  const run = vi.fn(), generate = vi.fn();
  const api = createTextApi({
    participant: { roomId, executionClass: 'private-pool',
      getState: () => ({ models: [{ ...model, availability: 'ready', providerIds: ['connection'] }] }), generate },
    authenticate: async () => ({ subject: 'fixture' }), authorize: async () => true,
    accounting: { run, chargeCeiling: async () => ({ kind: 'capped', maximum: 16, unit: 'noncash-service-credit' }) },
    executionPolicyFor: () => createExecutionPolicy()
  });
  const server = http.createServer(api.handle);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/v1/responses`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: model.id, store: false, input: 'synthetic private prompt',
        reploid: extension([keys[1].peerId]) })
    });
    expect(response.status).toBe(403);
    expect((await response.json()).error.message).toBe('Network execution is not authorized by this API operator');
    expect(run).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  } finally {
    await api.close();
    await new Promise(resolve => server.close(resolve));
  }
});

it('streams authenticated /v1/responses over whole-model fleet capacity and settles non-cash credits', async () => {
  const cleanup = [];
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async (_messages, update) => {
      update('{"ok":'); update('true}');
      return {
        model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: '{"ok":true}',
        completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 4, stopReason: 'eos-token' }
      };
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const api = await startFleetTextApi({ host: createHostAdapter(wholeRequester), token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  try {
    const modelsRes = await fetch(`${api.url}/models`, { headers: { authorization: `Bearer ${token}` } });
    expect(modelsRes.status).toBe(200);
    expect(await modelsRes.json()).toMatchObject({ data: [{ id: model.id, model_identity: model.identity, adapter_identities: [] }] });

    const denied = await fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        model: model.id, store: false, stream: true, input: [{ role: 'user', content: 'Return JSON only: {"ok":true}' }],
        max_output_tokens: 16, text: { format: { type: 'json_object' } },
        reploid: extension([keys[2].peerId])
      })
    });
    expect(denied.status).toBe(403);
    expect(mesh.executions).toBe(0);

    const ok = await fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        model: model.id, store: false, stream: true, input: [{ role: 'user', content: 'Return JSON only: {"ok":true}' }],
        max_output_tokens: 16, text: { format: { type: 'json_object' } },
        reploid: extension([keys[1].peerId], { model: { identity: model.identity, adapterIdentities: [] } })
      })
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('x-reploid-model-identity')).toBe(model.identity);
    const events = parseSse(await ok.text());
    const final = events.at(-1).response;
    expect(events.at(-1).type).toBe('response.completed');
    expect(final.output[0].content[0].text).toBe('{"ok":true}');
    expect(final.usage).toEqual({ input_tokens: 11, output_tokens: 4, total_tokens: 15 });
    expect(final.reploid.executionReceipt).toMatchObject({
      schema: 'reploid.execution-receipt/v2', status: 'completed', protection: 'plaintext', requested: { model: { id: model.id, identity: model.identity } },
      route: { shape: 'remote', participants: [keys[1].peerId], backend: 'doppler-plaintext/v1', protocol: null },
      evidence: { privacy: { protection: 'plaintext', contentReadBy: { participants: [keys[1].peerId] } } }
    });
    expect(final.reploid).toMatchObject({
      execution: {
        providerIdentity: keys[1].peerId,
        serviceCredit: { unit: 'noncash-service-credit', charge: 4, outputTokens: 4, settledAt: expect.any(Number) }
      }
    });
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: -4, held: 0 }, { balance: 4, held: 0 }
    ]);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});

it('re-sends a dropped request to the same provider once, settles one charge and records the re-send in the receipt timeline', async () => {
  const cleanup = [];
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester, dropped = 0;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    meshConfig: () => ({ requestAckTimeoutMs: 150 }),
    // The link loses the first prompt-bearing frame, as a Wi-Fi stall on the requester's side would.
    drop: (type, _payload, sender) => sender === 0 && type === 'reploid:generation-request' && dropped++ === 0,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async (_messages, update) => {
      update('{"ok":true}');
      return { model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: '{"ok":true}',
        completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 4, stopReason: 'eos-token' } };
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const api = await startFleetTextApi({ host: createHostAdapter(wholeRequester), token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  try {
    const response = await fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ model: model.id, store: false, stream: true, input: [{ role: 'user', content: 'Return JSON only: {"ok":true}' }],
        max_output_tokens: 16, text: { format: { type: 'json_object' } }, reploid: extension([keys[1].peerId]) })
    });
    expect(response.status).toBe(200);
    const final = parseSse(await response.text()).at(-1);
    expect(final.type).toBe('response.completed');
    expect(final.response.output[0].content[0].text).toBe('{"ok":true}');
    const requests = mesh.wire.filter(item => item.type === 'reploid:generation-request');
    expect(requests.map(item => item.payload.delivery.attempt)).toEqual([1, 2]);
    expect(new Set(requests.map(item => item.payload.requestId)).size).toBe(1);
    expect(mesh.executions).toBe(1);
    expect(final.response.reploid.executionReceipt.timeline.map(({ event, stage, attempt }) => `${event}:${stage}:${attempt}`))
      .toEqual(['sent:admit:1', 'received:admit:1', 'sent:request:1', 'resent:request:2', 'received:request:2']);
    expect(final.response.reploid.execution.serviceCredit).toMatchObject({ charge: 4, outputTokens: 4 });
    // One reservation, one admission, one settlement: the re-sent frame was not charged again.
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: -4, held: 0 }, { balance: 4, held: 0 }
    ]);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});

it('runs the client API over HTTP on service credits: the plan states the cap, an answer settles once and a stop settles its hold', async () => {
  const cleanup = [], entered = Promise.withResolvers(), admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester, holds = false;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async (_messages, update, controls) => {
      update('one ');
      if (holds) {
        entered.resolve();
        await new Promise((_, reject) => { controls.signal.addEventListener('abort', () => reject(controls.signal.reason), { once: true }); });
      }
      update('two');
      return { model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'one two',
        completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 4, stopReason: 'eos-token' } };
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const api = await startFleetTextApi({ host: createHostAdapter(wholeRequester), token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  const accounts = () => credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }));
  try {
    const client = createInferenceClient({ baseUrl: api.url, token });
    expect((await client.listModels()).models).toEqual([{ id: model.id, identity: model.identity, adapterIdentities: [], routes: [{ route: 'remote', availability: 'ready' }] }]);
    const start = async requestId => {
      const plan = await client.prepare({ model: { id: model.id, identity: model.identity }, execution: extension([keys[1].peerId]).execution });
      expect(plan.maxCharge).toEqual({ kind: 'capped', maximum: 16, unit: 'noncash-service-credit' });
      return client.run({ planId: plan.id, requestId, input: { messages: [{ role: 'user', content: 'credited question' }] } });
    };
    const answered = await (await start('answered')).result;
    expect(answered).toMatchObject({ status: 'completed', output: { text: 'one two' }, settlement: { charge: 4, outputTokens: 4 } });
    expect((await (await client.attach({ requestId: 'answered' })).result).settlement).toEqual(answered.settlement);
    expect(mesh.executions).toBe(1);
    expect(accounts()).toEqual([{ balance: -4, held: 0 }, { balance: 4, held: 0 }]);

    holds = true;
    const stopped = await start('stopped');
    await entered.promise;
    stopped.cancel();
    expect(await stopped.result).toMatchObject({ status: 'cancelled', output: null });
    await vi.waitFor(() => expect(accounts().map(row => row.held)).toEqual([0, 0]));
    // Both sides still agree after the stop: what one account paid, the other earned.
    expect(accounts()[0].balance + accounts()[1].balance).toBe(0);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});

it('propagates HTTP stream cancellation to the whole-model provider and releases credit holds after cleanup', async () => {
  const cleanup = [], entered = Promise.withResolvers(), release = Promise.withResolvers();
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async (_messages, update, controls) => {
      entered.resolve();
      update('{"partial":');
      await release.promise;
      controls.signal.throwIfAborted();
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const host = createHostAdapter(wholeRequester, mesh.requesterMesh);
  const api = await startFleetTextApi({ host, token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  const controller = new AbortController();
  const promptMessages = [
    { role: 'system', content: 'Return exactly one valid JSON object. No markdown fences or commentary.' },
    { role: 'user', content: 'Return JSON only: {"ok":true}' }
  ];
  try {
    const response = await fetch(`${api.url}/responses`, {
      method: 'POST', signal: controller.signal,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({
        model: model.id, store: false, stream: true, input: [{ role: 'user', content: 'Return JSON only: {"ok":true}' }],
        max_output_tokens: 16, text: { format: { type: 'json_object' } },
        reploid: extension([keys[1].peerId])
      })
    });
    const reservationId = response.headers.get('x-reploid-reservation-id');
    expect(reservationId).toMatch(/^service:/);
    const pending = response.text();
    pending.catch(() => {});
    await entered.promise;
    expect(credits.snapshot().accounts[0].held).toBe(16);
    controller.abort();
    await expect(pending).rejects.toThrow();

    // Disconnect never refunds or releases the credit hold while provider cleanup is unresolved.
    await vi.waitFor(() => expect(host.outcome(reservationId)).toBeTruthy());
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: 0, held: 16 }, { balance: 0, held: 0 }
    ]);
    expect(host.outcome(reservationId)).toMatchObject({
      schema: 'reploid.request-outcome/v1',
      reservationId,
      phase: 'in-flight',
      dispatched: true,
      acknowledged: { deltaCount: 1, outputCharacters: 11, acknowledgedOutputTokens: 0 },
      finished: null,
      unknown: { reservationId, providerIdentity: keys[1].peerId, providerExecution: 'unresolved', heldCredits: 16 }
    });
    const unresolvedRecovery = await fetch(`${api.url}/reploid/recover`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId, messages: promptMessages })
    });
    expect(unresolvedRecovery.status).toBe(200);
    expect(await unresolvedRecovery.json()).toMatchObject({
      status: 'unresolved',
      serviceCredit: { id: reservationId, status: 'pending', heldCredits: 16 }
    });
    expect(credits.snapshot().accounts[0].held).toBe(16);

    release.resolve();
    await vi.waitFor(() => expect(credits.snapshot().accounts[0].held).toBe(0));
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: 0, held: 0 }, { balance: 0, held: 0 }
    ]);
    expect(await host.inspectOutcome(reservationId)).toMatchObject({
      phase: 'in-flight',
      dispatched: true,
      acknowledged: { deltaCount: 1, outputCharacters: 11, acknowledgedOutputTokens: 0 },
      finished: { status: 'cancelled', charge: 0, outputTokens: null },
      unknown: { providerExecutionTokensBeforeStop: 'unmetered' }
    });
  } finally {
    release.resolve();
    for (const close of cleanup.reverse()) await close();
  }
});

it('cancels a queued second request before dispatch when its client disconnects while the provider is busy', async () => {
  const cleanup = [], firstEntered = Promise.withResolvers(), releaseFirst = Promise.withResolvers();
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async (_messages, update) => {
      firstEntered.resolve();
      update('{"ok":');
      await releaseFirst.promise;
      update('true}');
      return {
        model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: '{"ok":true}',
        completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 4, stopReason: 'eos-token' }
      };
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const host = createHostAdapter(wholeRequester, mesh.requesterMesh);
  const api = await startFleetTextApi({ host, token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  const requestBody = JSON.stringify({
    model: model.id, store: false, stream: true, input: [{ role: 'user', content: 'Return JSON only: {"ok":true}' }],
    max_output_tokens: 16, text: { format: { type: 'json_object' } },
    reploid: extension([keys[1].peerId])
  });
  const secondController = new AbortController();
  try {
    const first = fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: requestBody
    });
    await firstEntered.promise;
    expect(credits.snapshot().accounts[0].held).toBe(16);

    // Model listing stays populated while the prepared provider is busy.
    const modelsWhileBusy = await fetch(`${api.url}/models`, { headers: { authorization: `Bearer ${token}` } });
    expect(modelsWhileBusy.status).toBe(200);
    expect((await modelsWhileBusy.json()).data).toHaveLength(1);

    // Second request enters pre-dispatch wait behind the active provider slot.
    const second = fetch(`${api.url}/responses`, {
      method: 'POST', signal: secondController.signal,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
      body: requestBody
    });
    second.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(credits.snapshot().accounts[0].held).toBe(16);
    secondController.abort();
    await expect(second).rejects.toThrow();

    await vi.waitFor(() => expect(host.outcomes.some(row => row.phase === 'queued')).toBe(true));
    const queuedOutcome = host.outcomes.find(row => row.phase === 'queued');
    expect(queuedOutcome).toMatchObject({
      schema: 'reploid.request-outcome/v1',
      phase: 'queued',
      dispatched: false,
      acknowledged: { deltaCount: 0, outputCharacters: 0, acknowledgedOutputTokens: 0 },
      finished: { status: 'cancelled_queued', charge: 0, outputTokens: 0 },
      unknown: null
    });

    releaseFirst.resolve();
    const firstRes = await first;
    expect(firstRes.status).toBe(200);
    const events = parseSse(await firstRes.text());
    expect(events.at(-1).type).toBe('response.completed');
    expect(mesh.executions).toBe(1);
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: -4, held: 0 }, { balance: 4, held: 0 }
    ]);
  } finally {
    releaseFirst.resolve();
    for (const close of cleanup.reverse()) await close();
  }
});

it('reconciles a completed in-flight request via /v1/reploid/recover when disconnect races with completion', async () => {
  const cleanup = [];
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester;
  const promptMessages = [
    { role: 'system', content: 'Return exactly one valid JSON object. No markdown fences or commentary.' },
    { role: 'user', content: 'Return JSON only: {"ok":true}' }
  ];
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    messages: promptMessages,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    result: {
      model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: '{"ok":true}',
      completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 4, stopReason: 'eos-token' }
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const host = createHostAdapter(wholeRequester, mesh.requesterMesh);
  const api = await startFleetTextApi({ host, token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  try {
    mesh.drop();
    const controller = new AbortController();
    const pending = fetch(`${api.url}/responses`, {
      method: 'POST', signal: controller.signal,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: model.id, store: false, stream: false, input: [{ role: 'user', content: 'Return JSON only: {"ok":true}' }],
        max_output_tokens: 16, text: { format: { type: 'json_object' } },
        reploid: extension([keys[1].peerId])
      })
    });
    pending.catch(() => {});
    await vi.waitFor(() => expect(mesh.wire.some(item => item.type === 'reploid:generation-result')).toBe(true));
    controller.abort();
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(host.outcomes).toHaveLength(1));
    const reservationId = host.outcomes[0].reservationId;
    expect(credits.snapshot().accounts[0].held).toBe(16);

    await mesh.restartProvider();
    const recoverRes = await fetch(`${api.url}/reploid/recover`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ reservationId, messages: promptMessages, providerId: mesh.reference.providerId })
    });
    expect(recoverRes.status).toBe(200);
    const recovered = await recoverRes.json();
    expect(recovered).toMatchObject({
      status: 'completed',
      content: '{"ok":true}',
      serviceCredit: { id: reservationId, charge: 4, outputTokens: 4 },
      outcome: {
        phase: 'in-flight',
        dispatched: true,
        acknowledged: { acknowledgedOutputTokens: 4 },
        finished: { status: 'completed', charge: 4, outputTokens: 4 },
        unknown: null
      }
    });
    expect(mesh.executions).toBe(1);
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: -4, held: 0 }, { balance: 4, held: 0 }
    ]);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});

it('rejects unauthenticated or unknown routes at the tunnel Worker before touching the VPC binding', async () => {
  const fetchSpy = vi.fn(req => fetch(req));
  const env = { FLEET_API: { fetch: fetchSpy } };
  expect((await tunnelWorker.fetch(new Request('https://reploid-fleet-api.reploid.workers.dev/other'), env)).status).toBe(404);
  expect((await tunnelWorker.fetch(new Request('https://reploid-fleet-api.reploid.workers.dev/v1/models'), env)).status).toBe(401);
  expect((await tunnelWorker.fetch(new Request('https://reploid-fleet-api.reploid.workers.dev/v1/responses', {
    method: 'GET', headers: { authorization: `Bearer ${token}` }
  }), env)).status).toBe(405);
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('forwards /v1/messages through the tunnel Worker with x-api-key on that route only', async () => {
  const seen = [];
  const env = { FLEET_API: { fetch: vi.fn(async req => { seen.push(req); return new Response('{}', { headers: { 'content-type': 'application/json' } }); }) } };
  const base = 'https://reploid-fleet-api.reploid.workers.dev';
  const messages = await tunnelWorker.fetch(new Request(`${base}/v1/messages`, { method: 'POST', body: '{}',
    headers: { 'x-api-key': token, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } }), env);
  expect(messages.status).toBe(200);
  expect(new URL(seen[0].url).pathname).toBe('/v1/messages');
  expect(seen[0].headers.get('x-api-key')).toBe(token);
  expect(seen[0].headers.get('anthropic-version')).toBe('2023-06-01');
  expect((await tunnelWorker.fetch(new Request(`${base}/v1/chat/completions`, { method: 'POST', body: '{}',
    headers: { 'x-api-key': token } }), env)).status).toBe(401);
  expect((await tunnelWorker.fetch(new Request(`${base}/v1/messages`, { method: 'POST', body: '{}' }), env)).status).toBe(401);
  expect(env.FLEET_API.fetch).toHaveBeenCalledTimes(1);
});

it('propagates client abort and SSE stream cancellation through the tunnel Worker to the upstream VPC fetch', async () => {
  const preHeaderAbort = new AbortController();
  let preHeaderSignal;
  const hangingEnv = {
    FLEET_API: {
      fetch: vi.fn(req => new Promise((_, reject) => {
        preHeaderSignal = req.signal;
        req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true });
      }))
    }
  };
  const preHeaderPromise = tunnelWorker.fetch(new Request('https://reploid-fleet-api.reploid.workers.dev/v1/responses', {
    method: 'POST',
    signal: preHeaderAbort.signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{}'
  }), hangingEnv);
  await vi.waitFor(() => expect(preHeaderSignal).toBeDefined());
  preHeaderAbort.abort();
  const preHeaderRes = await preHeaderPromise;
  expect(preHeaderSignal.aborted).toBe(true);
  expect(preHeaderRes.status).toBe(499);

  let streamSignal, upstreamCancelled = false;
  const streamingEnv = {
    FLEET_API: {
      fetch: vi.fn(req => {
        streamSignal = req.signal;
        const body = new ReadableStream({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode('event: response.created\ndata: {}\n\n'));
          },
          cancel() { upstreamCancelled = true; }
        });
        return Promise.resolve(new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' }
        }));
      })
    }
  };
  const streamRes = await tunnelWorker.fetch(new Request('https://reploid-fleet-api.reploid.workers.dev/v1/responses', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
    body: '{}'
  }), streamingEnv);
  expect(streamRes.status).toBe(200);
  const reader = streamRes.body.getReader();
  const firstChunk = await reader.read();
  expect(firstChunk.done).toBe(false);
  await reader.cancel('downstream disconnected');
  expect(streamSignal.aborted).toBe(true);
  expect(upstreamCancelled).toBe(true);
});

it('queues concurrent whole-model requests fairly before provider credit admission and preserves conversation_id context across turns', async () => {
  const cleanup = [], observedContexts = [];
  let activeExecutions = 0, peakExecutions = 0;
  const firstStarted = Promise.withResolvers(), releaseFirst = Promise.withResolvers();
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2), modelId: model.id, modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async (messages, update, controls) => {
      activeExecutions += 1;
      peakExecutions = Math.max(peakExecutions, activeExecutions);
      observedContexts.push({ contextOwner: controls.contextOwner, contextId: controls.contextId, promptCount: messages.length });
      try {
        if (observedContexts.length === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
        }
        const reply = `{"turn":${observedContexts.length}}`;
        update(reply);
        return {
          model: model.id, modelIdentity: model.identity, adapterIdentities: [], content: reply,
          completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 10 * messages.length, generatedTokenCount: 3, stopReason: 'eos-token' },
          timing: { totalMs: 25, generatedTokenCount: 3, prefillMs: 5, decodeMs: 20,
            ...(messages.length > 2 ? { reusedPrefixTokens: 18, prefillComputedTokens: 12 } : {}) }
        };
      } finally {
        activeExecutions -= 1;
      }
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const host = createHostAdapter(wholeRequester, mesh.requesterMesh);
  const api = await startFleetTextApi({ host, token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  try {
    const sendTurn = (conversationId, messages) => fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: model.id, store: false, stream: false, input: messages, max_output_tokens: 16,
        text: { format: { type: 'json_object' } },
        reploid: extension([keys[1].peerId], { conversationId })
      })
    });

    // Overlapping Conversation A and Conversation B complete serialized without Provider-is-busy admission leaks.
    const convA1 = sendTurn('conv-alpha', [{ role: 'user', content: 'Turn 1 alpha' }]);
    await firstStarted.promise;
    const convB1 = sendTurn('conv-beta', [{ role: 'user', content: 'Turn 1 beta' }]);
    releaseFirst.resolve();
    const [resA1, resB1] = await Promise.all([convA1, convB1]);
    expect(resA1.status).toBe(200);
    expect(resB1.status).toBe(200);
    expect(peakExecutions).toBe(1);

    // Multi-turn follow-up on Conversation A preserves verified contextOwner + contextId and returns prefix-reuse timing.
    const resA2 = await sendTurn('conv-alpha', [
      { role: 'user', content: 'Turn 1 alpha' },
      { role: 'assistant', content: '{"turn":1}' },
      { role: 'user', content: 'Turn 2 alpha' }
    ]);
    expect(resA2.status).toBe(200);
    const bodyA2 = await resA2.json();
    expect(observedContexts.map(row => ({ contextOwner: row.contextOwner, contextId: row.contextId }))).toEqual([
      { contextOwner: keys[0].peerId, contextId: 'conv-alpha' },
      { contextOwner: keys[0].peerId, contextId: 'conv-beta' },
      { contextOwner: keys[0].peerId, contextId: 'conv-alpha' }
    ]);
    expect(bodyA2.reploid.execution.timing).toMatchObject({ reusedPrefixTokens: 18, prefillComputedTokens: 12 });
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: -9, held: 0 }, { balance: 9, held: 0 }
    ]);
  } finally {
    releaseFirst.resolve();
    for (const close of cleanup.reverse()) await close();
  }
});

it('returns HTTP 400 context_length_exceeded and releases credit holds when prompt plus output budget exceed maxSeqLen', async () => {
  const cleanup = [];
  const admission = createFleetExecutionAdmission({ credits: providerCredits, model });
  let wholeRequester;
  const mesh = await createRecoveryMesh(cleanup, {
    identities: keys.slice(0, 2),
    modelId: model.id,
    modelIdentity: model.identity,
    authorize: async input => {
      if (input.action === 'mesh.dispatch') return wholeRequester.authorize(input);
      if (input.action === 'mesh.execute') return admission.whole({ request: input.request, consumer: keys[0].peerId });
      return true;
    },
    execute: async messages => {
      if (messages.some(row => row.content.includes('FULL_ENVELOPE'))) {
        throw Object.assign(new Error('Conversation plus output budget exceeds model context limit (1645 + 512 > 2048 tokens)'),
          { code: 'CONTEXT_LENGTH_EXCEEDED', recoverableSession: true, status: 400 });
      }
      return {
        model: model.id, modelIdentity: model.identity, content: '{"candidate":"ok"}',
        completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 12, generatedTokenCount: 4, stopReason: 'stop-token' },
        adapterIdentities: []
      };
    },
    onGenerationTerminal: proof => admission.terminal(proof)
  });
  wholeRequester = createWholeModelRequester({ mesh: mesh.requesterMesh, models: [model] });
  const host = createHostAdapter(wholeRequester, mesh.requesterMesh);
  const api = await startFleetTextApi({ host, token, allowedRecipients: [keys[1].peerId] });
  cleanup.push(() => api.close());
  try {
    const rejected = await fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: model.id, store: false, stream: false, input: 'FULL_ENVELOPE', max_output_tokens: 16 })
    });
    expect(rejected.status).toBe(400);
    const rejectedBody = await rejected.json();
    expect(rejectedBody).toEqual({
      error: {
        message: 'Conversation plus output budget exceeds model context limit (1645 + 512 > 2048 tokens)',
        type: 'invalid_request_error',
        param: null,
        code: 'context_length_exceeded'
      }
    });
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: 0, held: 0 }, { balance: 0, held: 0 }
    ]);

    const accepted = await fetch(`${api.url}/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: model.id, store: false, stream: false, input: 'PER_CANDIDATE', max_output_tokens: 16 })
    });
    expect(accepted.status).toBe(200);
    expect(credits.snapshot().accounts.map(row => ({ balance: row.balance, held: row.held }))).toEqual([
      { balance: -4, held: 0 }, { balance: 4, held: 0 }
    ]);
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
});
