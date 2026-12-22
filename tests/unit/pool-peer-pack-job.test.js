import { createExecutionPolicy, bindExecutionRoute, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { createWorkPeerJobs } from '../../apps/poolday/host/work-peer-jobs.js';
import { peerAdapterFixture } from '../fixtures/peer-adapter.js';
import { createAdapterRegistry } from '../../shared/pool/adapter-registry.js';
import { createAdapterRevocation } from '../../shared/pool/adapter-publication.js';
import { createPeerAdapterResolver } from '../../apps/poolday/pool/peer-adapter-execution.js';
// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSqliteIndexedDB } from '../../server/jobs/sqlite-indexeddb.js';
import { openPackJobJournal } from '../../packages/reploid/src/mesh/jobs/index.js';
import { describe, it, expect, vi } from 'vitest';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from '../fixtures/peer-pack-operation.js';
import fifthDefinition from '../fixtures/pack-operation-fifth.json' with { type: 'json' };
import poolConfig from '../../shared/pool/pool-config.json' with { type: 'json' };
import { createPackOperationRegistry, PACK_OPERATION_IMPLEMENTATIONS } from '../../shared/pool/pack-operation-adapters.js';
import { createPackPeerProvider } from '../../shared/pool/peer-pack-provider.js';
import { createPackPeerRequester } from '../../apps/poolday/pool/peer-pack-requester.js';
import { createPackPeerJob, createPackProviderAdvert, verifyPackPeerJob, signPackPeerMessage, verifyPackPeerMessage, PACK_CANCEL_SCHEMA, PACK_UPDATE_SCHEMA, packJobBytes } from '../../shared/pool/peer-pack-job.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { createDopplerChoiceScoringAdapter } from '../../packages/engine-doppler/src/index.js';
import { verifyPackPeerEpisode } from '../../apps/poolday/pool/peer-pack-episode.js';
import { runPeerOperationJob, resumePeerOperationJob } from '../../shared/pool/peer-room.js';

const hash = digit => `sha256:${digit.repeat(64)}`;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
// Under a parallel run the first update of a held job can take longer than `until` waits.
const waitFor = async check => { const end = Date.now() + 10000; while (!check()) { if (Date.now() > end) throw new Error('condition did not settle'); await new Promise(resolve => setTimeout(resolve, 5)); } };
const until = async check => { for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 2)); } throw new Error('condition did not settle'); };

// Protocol-only double. Native persistence and cross-process claims are tested in Playwright.
function memoryJournal() {
  const records = new Map();
  const key = value => JSON.stringify([value.requesterId, value.jobId, value.attemptId]);
  return {
    async claim(value, owner) {
      const prior = records.get(key(value));
      if (prior && prior.jobHash !== value.jobHash) throw new Error('different signed envelope');
      const record = prior || { ...value, owner, status: 'accepted', updates: [] };
      records.set(key(value), record);
      return { created: !prior, record: structuredClone(record) };
    },
    async markRunning(value, owner) {
      const record = records.get(key(value));
      if (!record || record.owner !== owner || record.status !== 'accepted') throw new Error('invalid writer');
      record.status = 'running';
    },
    async append(value, owner, message) {
      const record = records.get(key(value));
      if (!record || record.owner !== owner || record.updates.at(-1)?.body.status === 'completed') throw new Error('invalid writer');
      if (record.status === 'cancelled' && ['partial', 'completed'].includes(message.body.status)) throw new Error('cancelled');
      record.updates.push(structuredClone(message));
      record.status = message.body.status === 'partial' ? 'running' : message.body.status;
    },
    async cancel(value, owner) {
      const prior = records.get(key(value));
      if (prior?.updates.at(-1)?.body.status === 'completed') return;
      records.set(key(value), { ...value, owner, ...prior, status: 'cancelled', updates: prior?.updates || [] });
    },
    close() {}
  };
}

async function setup(name, registry, tweaks = {}) {
  const f = await operationFixture(name, registry, tweaks.schema);
  if (tweaks.adapted) {
    Object.assign(f, await peerAdapterFixture(f.model));
    const adapterRegistry = createAdapterRegistry();
    f.adapterRegistry = adapterRegistry;
    await adapterRegistry.cache({ publication: f.publication, bytes: f.bytes });
    f.adapterResolver = createPeerAdapterResolver({ registry: adapterRegistry, policy: poolConfig.peerJobs.execution.adapters });
  }
  const providerIdentity = await packPeerIdentity(), requesterIdentity = await packPeerIdentity();
  const requestListeners = new Set(), providerListeners = new Set(), disconnectListeners = new Set(), providerDisconnects = new Set();
  const sent = [], responses = [], errors = [];
  const requesterBus = { subscribe(fn) { requestListeners.add(fn); return () => requestListeners.delete(fn); },
    onDisconnect(fn) { disconnectListeners.add(fn); return () => disconnectListeners.delete(fn); },
    async send(message) { sent.push(message); if (tweaks.dropRequest?.(message, sent.length)) return;
      for (const fn of providerListeners) fn(structuredClone(message)); } };
  const providerBus = { subscribe(fn) { providerListeners.add(fn); return () => providerListeners.delete(fn); },
    ...(tweaks.providerDisconnects ? { onDisconnect(fn) { providerDisconnects.add(fn); return () => providerDisconnects.delete(fn); } } : {}),
    async send(message) { responses.push(message); if (tweaks.dropResponse?.(message, responses.length)) return;
      for (const fn of requestListeners) fn(structuredClone(message)); } };
  const provider = createPackPeerProvider({ identity: providerIdentity, bus: providerBus, models: [f.model],
    executor: f.executor, registry, adapterResolver: f.adapterResolver, journal: tweaks.journal || await tweaks.openJournal?.(providerIdentity.keyId) || memoryJournal(), ...(tweaks.maxAttempts ? { maxAttempts: tweaks.maxAttempts } : {}), authorize: tweaks.authorize || (() => true), onError: error => errors.push(error.message),
    ...(tweaks.reconnectGraceMs !== undefined ? { reconnectGraceMs: tweaks.reconnectGraceMs } : {}) });
  const requester = createPackPeerRequester({ identity: requesterIdentity, bus: requesterBus, models: [f.model], registry,
    maxDeliveries: tweaks.maxDeliveries ?? 3, retryMs: 100, onError: error => errors.push(error.message) });
  const limits = { maxInputBytes: 10000, maxOutputBytes: 10000, maxStreamBytes: 200000, maxEvents: 32, maxJobMs: 30000 };
  const capabilities = await operationCapabilities(f.model);
  if (tweaks.private) {
    capabilities.inputClasses.push('private_text');
    capabilities.executionOffers = ['ordinary', 'restricted'].map(id => ({ schema: 'reploid.execution-offer/v1', id, kind: 'plaintext',
      backend: 'doppler-plaintext/v1', modelIdentities: capabilities.models.map(row => row.identity), operation: name, protocol: null, evidence: null }));
  }
  if (tweaks.adapted) capabilities.adapters = [{ identity: f.entry.identity, availability: 'cached' }];
  const advert = await provider.createAdvert({ limits, capabilities, expiresAt: Date.now() + 30000 });
  const args = { advert, model: f.model, input: f.input, options: f.options, limits: { ...limits, deadlineAt: Date.now() + 30000 },
    consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] },
    comparisonPolicy: f.policy, reference: f.output, resources: operationResources, ...(tweaks.adapted ? { adapterSet: [f.entry] } : {}) };
  return { ...f, provider, requester, args, sent, responses, errors, providerIdentity, requesterIdentity,
    requesterBus, providerBus, disconnectRequester() { for (const fn of disconnectListeners) fn(); },
    disconnectAtProvider(requesterId) { for (const fn of providerDisconnects) fn('requester disconnected', requesterId === undefined ? undefined : { requesterId }); },
    deliverToProvider(message) { for (const fn of providerListeners) fn(structuredClone(message)); },
    async close() { requester.close(); await provider.close(); } };
}

describe('signed remote Pack jobs with synthetic model outputs', () => {
  it('transports a typed choice through existing signed jobs without changing grants or the sampler', async () => {
    const runtime = {
      CHOICE_SCORING_CONTRACT: { schema: 'doppler.choice-scoring-contract/v1' },
      snapshotChoiceScoringRequest: vi.fn(input => {
        if (!input.prompt || input.choices.length !== 2 || input.maxSeqLen !== 16) throw new Error('Doppler request rejected');
        return input;
      }),
      validateChoiceScoringResult: vi.fn((input, output) => {
        if (output.selectedId !== 'accept' || output.choices[0].label !== input.choices[0].label) throw new Error('Doppler result rejected');
        return output;
      })
    };
    const adapter = createDopplerChoiceScoringAdapter(runtime);
    const registry = createPackOperationRegistry({ definitions: { ...poolConfig.operations, scoreChoices: adapter.definition },
      implementations: { ...PACK_OPERATION_IMPLEMENTATIONS, 'scoreChoices.v1': adapter.implementation } });
    const f = await setup('scoreChoices', registry, { schema: 'doppler.capsule/v2' });
    try {
      const partials = [];
      const result = await f.requester.run({ ...f.args, onPartial: event => partials.push(event) });
      expect(result.execution.output).toEqual(f.output);
      expect(result.assessment.accepted).toBe(true);
      expect(partials).toEqual([]);
      expect(runtime.snapshotChoiceScoringRequest).toHaveBeenCalled();
      expect(runtime.validateChoiceScoringResult).toHaveBeenCalled();
      expect(adapter.definition.inputClasses.remote).toEqual(['public_text']);
      await expect(f.requester.run({ ...f.args, consent: { ...f.args.consent, publicInput: false } })).rejects.toThrow();
    } finally { await f.close(); }
    expect(() => createDopplerChoiceScoringAdapter({})).toThrow('no choice-scoring contract');
  });
  it('rejects adapter revocation during execution and before durable replay', async () => {
    const f = await setup('generate', undefined, { adapted: true });
    try {
      const completed = await f.requester.run(f.args);
      const prior = f.responses.length;
      await f.adapterRegistry.revoke(f.entry.identity, await createAdapterRevocation({ publication: f.publication,
        privateKey: f.publisher.privateKey, reason: 'test withdrawal' }));
      await f.requesterBus.send(completed.job);
      await until(() => f.errors.some(error => error.includes('revoked')));
      expect(f.responses).toHaveLength(prior);
      expect(f.calls()).toBe(1);
    } finally { await f.close(); }
    let lose = true;
    const withdrawn = await setup('generate', undefined, { adapted: true, dropResponse: message => lose && message.body.status === 'completed' });
    try {
      const kept = [];
      const run = withdrawn.requester.run({ ...withdrawn.args, onUpdate: update => { kept.push(update.hash); } }).catch(error => error);
      await until(() => withdrawn.responses.some(message => message.body.status === 'completed'));
      withdrawn.requester.detach();
      await run;
      lose = false;
      await withdrawn.adapterRegistry.revoke(withdrawn.entry.identity, await createAdapterRevocation({ publication: withdrawn.publication,
        privateKey: withdrawn.publisher.privateKey, reason: 'withdrawal test' }));
      const prior = withdrawn.responses.length;
      let settled = false;
      const ending = withdrawn.requester.withdraw({ job: withdrawn.sent[0], reference: withdrawn.output, updates: kept })
        .then(value => { settled = true; return value; }, error => { settled = true; return error; });
      await until(() => withdrawn.errors.some(error => error.includes('revoked')));
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(withdrawn.responses).toHaveLength(prior);
      expect(settled).toBe(false);
      withdrawn.requester.detach();
      expect(await ending).toMatchObject({ code: 'PACK_DETACHED' });
      expect(withdrawn.calls()).toBe(1);
    } finally { await withdrawn.close(); }
    const active = await setup('generate', undefined, { adapted: true });
    try {
      active.before(async () => active.adapterRegistry.revoke(active.entry.identity,
        await createAdapterRevocation({ publication: active.publication, privateKey: active.publisher.privateKey, reason: 'active test withdrawal' })));
      await expect(active.requester.run(active.args)).rejects.toThrow();
      expect(active.responses.some(message => message.body.status === 'completed')).toBe(false);
      expect(active.calls()).toBe(1);
    } finally { await active.close(); }
  });
  it.each(['doppler.pack/v2', 'doppler.capsule/v2'].flatMap(schema => [false, true].map(dropFirstRequest => ({ schema, dropFirstRequest }))))('executes an exact adapter and replays its durable result without reactivation ($schema, lost request: $dropFirstRequest)', async ({ schema, dropFirstRequest }) => {
    let dropped = false;
    const requestDropped = deferred(), completionDropped = deferred();
    const f = await setup('generate', undefined, { schema, adapted: true,
      dropRequest(message, delivery) {
        if (dropFirstRequest && delivery === 1) { requestDropped.resolve(); return true; }
        return false;
      },
      dropResponse(message) {
      if (!dropped && message.body.status === 'completed') { dropped = true; completionDropped.resolve(); return true; }
      return false;
    } });
    // Advance the retry clock only after each injected loss. Real WebCrypto
    // work must not consume this fixture's small delivery budget under CI load.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const running = f.requester.run({ ...f.args, acceptanceMode: 'execution', comparisonPolicy: null, reference: null });
      if (dropFirstRequest) { await requestDropped.promise; await vi.advanceTimersByTimeAsync(100); }
      await completionDropped.promise;
      await vi.advanceTimersByTimeAsync(100);
      const result = await running;
      expect(result.execution.receipt.adapterReceipts[0].identity).toBe(f.entry.identity);
      const api = schema === 'doppler.capsule/v2' ? 'capsule' : 'pack';
      expect(result.execution.receipt.schema).toBe(`doppler.${api}-operation-receipt/v1`);
      expect(result.execution.request.adapterSet[0].schema).toBe(`doppler.${api}-adapter/v1`);
      expect(result.execution.request.adapterSet[0].baseModel.semanticRoot).toBe(f.model.executablePack.semanticRoot);
      expect(f.calls()).toBe(1);
      const deliveries = f.sent.filter(message => message.body.schema === 'reploid.peer.pack_job/v4');
      // The protocol promises bounded redelivery, not a timing-dependent exact count.
      expect(deliveries.length).toBeGreaterThanOrEqual(dropFirstRequest ? 3 : 2);
      expect(deliveries.length).toBeLessThanOrEqual(3);
      for (const delivery of deliveries) expect(delivery).toEqual(result.job);
      expect(new Set(deliveries.map(message => message.messageHash)).size).toBe(1);
      expect((await verifyPackPeerEpisode({ job: result.job, updates: result.updates,
        acceptance: result.acceptance, reference: null, models: [f.model] })).accepted).toBe(true);
    } finally { await f.close(); vi.useRealTimers(); }
  });

  it('executes restricted text with an exact signed offer and never expands legacy public consent', async () => {
    const f = await setup('generate', undefined, { private: true });
    try {
      const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [f.providerIdentity.keyId] } });
      const request = { privacy, model: { id: f.model.modelId, identity: await hashDopplerEvidence(f.model) } };
      const route = plaintextExecutionRoute(request, { recipients: [f.providerIdentity.keyId], route: {
        schema: 'reploid.operation-route/v1', operation: { name: 'generate', version: 1 }, providerId: f.providerIdentity.keyId,
        offerId: 'restricted', backend: 'doppler-plaintext/v1' } });
      const consent = { schema: 'reploid.peer.execution_consent/v3', publicInput: false, providerIds: [f.providerIdentity.keyId],
        offerId: 'restricted', privacyBinding: await bindExecutionRoute(request, route) };
      const result = await f.requester.run({ ...f.args, consent, acceptanceMode: 'execution', comparisonPolicy: null, reference: null });
      expect(result.job.body.intent.inputClass).toBe('private_text');
      expect(result.execution.request.assignment.privacyBinding).toEqual(consent.privacyBinding);
      expect(result.job.body.intent.planning.plan.selectedOfferId).toBe('restricted');
      for (const change of [body => { body.intent.consent.offerId = 'ordinary'; }, body => { body.intent.inputClass = 'public_text'; },
        body => { body.intent.consent.privacyBinding.policy.recipients.ids = []; }, body => { delete body.assignment.privacyBinding; },
        body => { body.intent.consent.schema = 'reploid.peer.public_operation_consent/v1'; body.intent.consent.publicInput = true; }]) {
        const body = structuredClone(result.job.body); change(body);
        const altered = await signPackPeerMessage({ identity: f.requesterIdentity, type: result.job.type,
          recipient: result.job.toPeerId, body, expiresAt: Date.parse(result.job.expiresAt) });
        await expect(verifyPackPeerJob(altered, { providerId: f.providerIdentity.keyId, models: [f.model] })).rejects.toThrow();
      }
      expect(f.calls()).toBe(1);
    } finally { await f.close(); }
  });

  it('propagates selected privacy through host jobs and constructs safe observer events directly', async () => {
    const f = await setup('generate', undefined, { private: true });
    try {
      let descriptions = 0;
      const { deadlineAt: _deadline, ...limits } = f.args.limits;
      const network = { async describe(request) { expect(Object.keys(request)).toEqual(['model']); descriptions++;
        return { adverts: [f.args.advert], resources: f.args.resources, limits }; },
        run: ({ request, providerAdverts, ...controls }) => f.requester.run({ ...request, adverts: providerAdverts, ...controls }) };
      const jobs = createWorkPeerJobs({ getNetwork: () => network, models: [f.model] });
      const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [f.providerIdentity.keyId] } });
      const events = [], partials = [], signal = new AbortController().signal;
      const payload = { modelId: f.model.modelId, input: { prompt: 'private host canary' }, options: f.options, privacy, offerId: 'restricted' };
      const pending = jobs.execute(payload, { signal, approve: async preview => {
        expect(preview.input.prompt).toBe('private host canary'); expect(preview.offerId).toBe('restricted'); return true;
      }, record: event => { events.push(event); }, onPartial: event => partials.push(event) });
      payload.input.prompt = 'mutated after asynchronous discovery';
      expect(await pending).toMatchObject({ claim: 'execution-identity-only', providerId: f.providerIdentity.keyId });
      expect(descriptions).toBe(2); expect(events.map(row => row.stage)).toEqual(['proposed', 'approved', 'completed']);
      const serialized = JSON.stringify([...events, ...partials]);
      for (const key of ['private host canary', 'mutated after', 'inputHash', 'outputHash', 'requestHash', 'preview', 'question', 'tokenIds']) expect(serialized).not.toContain(key);
      expect(events[2].route).toMatchObject({ backend: 'doppler-plaintext/v1', recipients: [f.providerIdentity.keyId] });
      expect(events[2]).not.toHaveProperty('privacy');
    } finally { await f.close(); }
  });
  it('stops host disclosure after revocation or disappearing selected providers without choosing another offer', async () => {
    for (const mode of ['revoked', 'disappeared', 'unsupported', 'local-only']) {
      const f = await setup('generate', undefined, { private: true });
      try {
        let current = true, descriptions = 0, transmissions = 0;
        const { deadlineAt: _deadline, ...limits } = f.args.limits;
        const network = { async describe() { descriptions++; return { adverts: mode === 'disappeared' && descriptions > 1 ? [] : [f.args.advert],
          resources: f.args.resources, limits }; }, async run() { transmissions++; throw new Error('unexpected payload'); } };
        const jobs = createWorkPeerJobs({ getNetwork: () => network, models: [f.model] });
        const privacy = mode === 'unsupported' ? createExecutionPolicy({ computation: 'cryptographic', protocol: 'unqualified', keyContext: 'key' })
          : mode === 'local-only' ? createExecutionPolicy()
            : createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'named', ids: [f.providerIdentity.keyId] } });
        await expect(jobs.execute({ modelId: f.model.modelId, input: f.input, options: f.options, privacy }, {
          signal: new AbortController().signal, approve: async () => true,
          async record(event) { if (mode === 'revoked' && event.stage === 'approved') { await Promise.resolve(); current = false; } }, isCurrent: () => current
        })).rejects.toThrow();
        expect(transmissions).toBe(0); if (['unsupported', 'local-only'].includes(mode)) expect(descriptions).toBe(0);
      } finally { await f.close(); }
    }
  });

  it('accepts ordinary generation without a reference and retains its weaker claim', async () => {
    const f = await setup('generate');
    try {
      const result = await f.requester.run({ ...f.args, acceptanceMode: 'execution', comparisonPolicy: null, reference: null });
      expect(result.assessment).toMatchObject({ accepted: true, claim: 'execution-identity-only' });
      expect((await verifyPackPeerEpisode({ job: result.job, updates: result.updates,
        acceptance: result.acceptance, reference: null, models: [f.model] })).assessment.claim).toBe('execution-identity-only');
      await expect(f.requester.run({ ...f.args, acceptanceMode: 'execution', comparisonPolicy: null })).rejects.toThrow('reference answer');
    } finally { await f.close(); }
    const numeric = await setup('embed');
    try {
      await expect(numeric.requester.run({ ...numeric.args, acceptanceMode: 'execution', comparisonPolicy: null, reference: null })).rejects.toThrow('not allowed');
      expect(numeric.calls()).toBe(0);
    } finally { await numeric.close(); }
  });

  it('does not calculate when durable admission fails', async () => {
    const f = await setup('embed', undefined, { journal: { async claim() { throw new Error('injected storage failure'); }, close() {} } });
    try {
      const { reference, ...args } = f.args;
      await f.requesterBus.send(await createPackPeerJob({ ...args, identity: f.requesterIdentity }));
      await until(() => f.provider.getState().queued === 0);
      expect(f.calls()).toBe(0);
      expect(f.responses).toEqual([]);
      expect(f.errors).toContain('injected storage failure');
    } finally { await f.close(); }
  });

  for (const name of ['generate', 'embed', 'rerank', 'encodeSequence']) it(`executes and accepts ${name} over the common peer clients`, async () => {
    const f = await setup(name);
    try {
      const partials = [];
      const result = await f.requester.run({ ...f.args, onPartial: event => partials.push(event) });
      expect(result.execution.output).toEqual(f.output);
      expect(result.assessment.accepted).toBe(true);
      expect(partials).toHaveLength(1);
      expect(f.calls()).toBe(1);
      expect(result.execution.request.assignment.providerId).toBe(f.providerIdentity.keyId);
      await expect(verifyPackPeerMessage(result.acceptance, { type: PEER_MESSAGE_TYPES.ACCEPTANCE,
        recipient: f.providerIdentity.keyId, sender: f.requesterIdentity.keyId })).resolves.toMatchObject({ body: { assessment: { accepted: true } } });
      const episode = { ...result, reference: f.output, models: [f.model] };
      await expect(verifyPackPeerEpisode(episode)).resolves.toMatchObject({ accepted: true });
      await expect(verifyPackPeerEpisode({ ...episode, updates: result.updates.slice(0, 1) })).rejects.toThrow('completion');
    } finally { await f.close(); }
  });

  it('adds a fifth operation with one adapter and unchanged networking', async () => {
    const registry = createPackOperationRegistry({ definitions: { ...poolConfig.operations, ...fifthDefinition }, implementations: { ...PACK_OPERATION_IMPLEMENTATIONS, 'audio.test.v1': { contractVersion: 1,
      validateRequest(request) { if (request.input.arbitrary !== true) throw new Error('input'); },
      validateOutput(output) { if (output.value !== 'fifth') throw new Error('output'); },
      compare: (output, reference) => output.value === reference.value } } });
    const f = await setup('audio.test', registry);
    try { expect((await f.requester.run(f.args)).assessment.accepted).toBe(true); }
    finally { await f.close(); }
  });

  it('executes the chosen resident provider and verifies the frozen candidate plan', async () => {
    const f = await setup('rerank');
    try {
      const other = await packPeerIdentity(), capabilities = await operationCapabilities(f.model);
      capabilities.models[0].availability = 'fetchable';
      const { deadlineAt, ...limits } = f.args.limits;
      const advert = await createPackProviderAdvert({ identity: other, models: [f.model], capabilities, limits, expiresAt: deadlineAt });
      const result = await f.requester.run({ ...f.args, adverts: [advert, f.args.advert],
        consent: { ...f.args.consent, providerIds: [other.keyId, f.providerIdentity.keyId] } });
      expect(result.job.body.schema).toBe('reploid.peer.pack_job/v4');
      expect(result.job.body.intent.planning.plan.orderedProviderIds).toEqual([f.providerIdentity.keyId, other.keyId]);
      expect(f.calls()).toBe(1);
      await expect(verifyPackPeerEpisode({ ...result, reference: f.output, models: [f.model] })).resolves.toMatchObject({ accepted: true });
      const body = structuredClone(result.job.body);
      body.intent.planning.plan.selectedProviderId = other.keyId;
      const altered = await signPackPeerMessage({ identity: f.requesterIdentity, type: result.job.type,
        recipient: result.job.toPeerId, body, expiresAt: Date.parse(result.job.expiresAt) });
      await expect(verifyPackPeerJob(altered, { providerId: f.providerIdentity.keyId, models: [f.model] })).rejects.toThrow('deterministic provider plan');
    } finally { await f.close(); }
  });

  it('plans before connecting and delivers that exact job through the shared room owner', async () => {
    const f = await setup('generate'); let prepared, connected = null, closes = 0;
    try {
      const result = await runPeerOperationJob({
        requesterClient: {
          async createPeerOperationJob(options) { prepared = await createPackPeerJob({ ...options, identity: f.requesterIdentity }); return prepared; },
          createPeerPackRequester: () => f.requester
        }, request: f.args, providerAdverts: [f.args.advert],
        async connectTransport({ providerId, assignment }) { connected = { providerId, assignment };
          return { bus: f.requesterBus, close() { closes++; } }; }
      });
      expect(connected.providerId).toBe(f.providerIdentity.keyId);
      expect(connected.assignment).toEqual(prepared.body.assignment);
      expect(result.job).toEqual(prepared); expect(f.sent[0]).toEqual(prepared);
      expect(closes).toBe(1); expect(f.calls()).toBe(1);
    } finally { await f.close(); }
  });

  it('closes a late transport after cancellation without sending the prepared job', async () => {
    const f = await setup('embed'), gate = deferred(), controller = new AbortController();
    let connecting = false, closes = 0;
    try {
      const pending = runPeerOperationJob({
        requesterClient: { createPeerOperationJob: options => createPackPeerJob({ ...options, identity: f.requesterIdentity }),
          createPeerPackRequester: () => f.requester }, request: f.args, providerAdverts: [f.args.advert], signal: controller.signal,
        async connectTransport() { connecting = true; await gate.promise; return { bus: f.requesterBus, close() { closes++; } }; }
      });
      const rejected = expect(pending).rejects.toThrow('cancelled connection');
      await until(() => connecting); controller.abort(new Error('cancelled connection')); await rejected;
      gate.resolve(); await until(() => closes === 1);
      expect(f.sent).toEqual([]); expect(f.calls()).toBe(0);
    } finally { gate.resolve(); await f.close(); }
  });

  it('persists before connecting and resumes a lost completion using the same signed attempt', async () => {
    let disconnect, lost = false, saved, signed = 0, connections = 0;
    const f = await setup('generate', undefined, { dropResponse(message) {
      if (!lost && message.body.status === 'completed') { lost = true; disconnect(); return true; }
      return false;
    } });
    disconnect = f.disconnectRequester;
    const requesterClient = {
      createPeerOperationJob(options) { signed++; return createPackPeerJob({ ...options, identity: f.requesterIdentity }); },
      createPeerPackRequester: options => createPackPeerRequester({ ...options, identity: f.requesterIdentity })
    };
    const connectTransport = async () => {
      expect(saved).toBeTruthy(); connections++;
      return { bus: f.requesterBus, close() {} };
    };
    try {
      await expect(runPeerOperationJob({ requesterClient, connectTransport, request: f.args, providerAdverts: [f.args.advert],
        onPrepared: job => { saved = structuredClone(job); } })).rejects.toMatchObject({ code: 'PACK_TRANSPORT_DISCONNECTED' });
      const result = await resumePeerOperationJob({ requesterClient, connectTransport, job: saved, model: f.model, reference: f.output });
      expect(result.job).toEqual(saved);
      expect(f.sent).toHaveLength(2); // Disconnect must not emit a cancellation.
      expect(f.sent[0]).toEqual(f.sent[1]);
      expect(signed).toBe(1); expect(connections).toBe(2); expect(f.calls()).toBe(1);
      await expect(verifyPackPeerEpisode({ ...result, reference: f.output, models: [f.model] })).resolves.toMatchObject({ accepted: true });
    } finally { await f.close(); }
  });

  it('never connects after a failed save or a corrupted saved attempt', async () => {
    const f = await setup('generate'); let saved, connections = 0;
    const requesterClient = {
      createPeerOperationJob: options => createPackPeerJob({ ...options, identity: f.requesterIdentity }),
      createPeerPackRequester: () => f.requester
    };
    const connectTransport = () => { connections++; throw new Error('must not connect'); };
    try {
      await expect(runPeerOperationJob({ requesterClient, connectTransport, request: f.args, providerAdverts: [f.args.advert],
        onPrepared(job) { saved = structuredClone(job); throw new Error('storage unavailable'); } })).rejects.toThrow('storage unavailable');
      saved.body.request.input.prompt = 'substituted task';
      await expect(resumePeerOperationJob({ requesterClient, connectTransport, job: saved, model: f.model, reference: f.output })).rejects.toThrow();
      expect(connections).toBe(0); expect(f.calls()).toBe(0);
    } finally { await f.close(); }
  });

  it('binds numbered attempts and archives the policy used before configuration changes', async () => {
    const f = await setup('embed');
    try {
      const result = await f.requester.run({ ...f.args, attemptNumber: 2 });
      expect(result.job.body.intent.attemptNumber).toBe(2);
      expect(result.execution.request.assignment.attemptNumber).toBe(2);
      expect(result.job.body.intent.adapterSet).toEqual([]);
      const definitions = structuredClone(poolConfig.operations);
      definitions.embed.maximumLimits.maxJobMs -= 1;
      const registry = createPackOperationRegistry({ definitions });
      await expect(verifyPackPeerJob(result.job, { providerId: f.providerIdentity.keyId, models: [f.model], registry }))
        .rejects.toThrow('policy differs');
      await expect(verifyPackPeerEpisode({ ...result, reference: f.output, models: [f.model], registry }))
        .resolves.toMatchObject({ accepted: true });
      await expect(f.requester.run({ ...f.args, attemptNumber: 0 })).rejects.toThrow('attempt number');
      expect(f.calls()).toBe(1);
    } finally { await f.close(); }
  });

  it('retries a lost request and replays lost responses without calculating twice', async () => {
    for (const loss of ['request', 'responses']) {
      const dropped = deferred();
      const tweaks = loss === 'request' ? {
        dropRequest: (_message, index) => { if (index === 1) { dropped.resolve(); return true; } return false; }
      } : {
        dropResponse: (_message, index) => { if (index === 2) dropped.resolve(); return index <= 2; }
      };
      const f = await setup('embed', undefined, tweaks);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const running = f.requester.run(f.args);
        await dropped.promise;
        await vi.advanceTimersByTimeAsync(100);
        const result = await running;
        const deliveries = f.sent.filter(message => message.body.schema === 'reploid.peer.pack_job/v4');
        expect(result.accounting.deliveries).toBe(deliveries.length);
        expect(deliveries.length).toBeGreaterThanOrEqual(2);
        expect(deliveries.length).toBeLessThanOrEqual(3);
        expect(f.calls()).toBe(1);
        for (const delivery of deliveries) expect(delivery).toEqual(result.job);
      } finally { await f.close(); vi.useRealTimers(); }
    }
  });

  it('rejects absent consent, unpinned models, wrong recipients and altered signed assignments before execution', async () => {
    const f = await setup('embed');
    try {
      await expect(f.requester.run({ ...f.args, consent: null })).rejects.toThrow('consent');
      await expect(f.requester.run({ ...f.args, model: { ...f.model, runtimeVersion: 'different' } })).rejects.toThrow('model-unavailable');
      const { reference, ...args } = f.args;
      const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      for (const mutate of [
        body => { body.request.input.texts = ['substitution']; },
        body => { body.assignment.assignmentAttemptId = 'replay'; },
        body => { body.request.limits.maxOutputBytes++; },
        body => { body.intent.consent.providerIds = []; },
        body => { body.intent.model.runtimeVersion = 'changed'; }
      ]) {
        const body = structuredClone(job.body); mutate(body);
        const tampered = await signPackPeerMessage({ identity: f.requesterIdentity, type: job.type,
          recipient: f.providerIdentity.keyId, body, expiresAt: Date.parse(job.expiresAt) });
        await expect(verifyPackPeerJob(tampered, { providerId: f.providerIdentity.keyId, models: [f.model] })).rejects.toThrow();
      }
      await expect(verifyPackPeerJob(job, { providerId: f.requesterIdentity.keyId, models: [f.model] })).rejects.toThrow('scope');
      expect(f.calls()).toBe(0);
    } finally { await f.close(); }
  });

  it('rejects late results and holds a cancelled execution slot until iterator cleanup settles', async () => {
    const gate = deferred();
    const f = await setup('embed');
    f.before(() => gate.promise);
    try {
      const result = f.requester.run(f.args);
      const rejected = expect(result).rejects.toThrow('cancelled');
      await until(() => f.calls() === 1);
      f.requester.cancel(); await rejected;
      await until(() => f.provider.getState().draining);
      expect(f.provider.getState().active).toBe(true);
      await expect(f.requester.run(f.args)).rejects.toThrow('busy');
      expect(f.calls()).toBe(1);
      gate.resolve();
      await until(() => !f.provider.getState().active);
      expect(f.responses.some(message => message.body.status === 'completed')).toBe(false);
      expect((await f.requester.run(f.args)).assessment.accepted).toBe(true);
    } finally { gate.resolve(); await f.close(); }
  });

  it('keeps room for jobs however many cancellations strangers send, and never starts a job cancelled before it came', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-unseen-cancellations-'));
    const f = await setup('embed', undefined, { maxAttempts: 8, openJournal: providerId => openPackJobJournal({ providerId, maxAttempts: 8,
      policy: poolConfig.peerJobs.persistence, indexedDB: createSqliteIndexedDB(directory), storage: { storage: 'sqlite', persistence: 'node-file' } }) });
    const cancel = (identity, { jobHash, jobId, attemptId }) => signPackPeerMessage({ identity, type: PEER_MESSAGE_TYPES.HEARTBEAT, recipient: f.providerIdentity.keyId,
      expiresAt: Date.now() + 30000, body: { schema: PACK_CANCEL_SCHEMA, jobHash, jobId, attemptId } });
    try {
      const { reference, ...args } = f.args;
      const early = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      f.deliverToProvider(await cancel(f.requesterIdentity, { jobHash: early.messageHash, jobId: early.body.intent.jobId, attemptId: early.body.intent.attemptId }));
      for (let i = 0; i < 20; i++) f.deliverToProvider(await cancel(await packPeerIdentity(), { jobHash: `sha256:${'b'.repeat(64)}`, jobId: `job-${i}`, attemptId: 'attempt' }));
      await waitFor(() => f.provider.getState().queued === 0);
      expect(await f.provider.getJournalStats()).toMatchObject({ attempts: 2, maxAttempts: 8 });
      expect(f.errors.filter(message => message.includes('too many cancellations'))).toHaveLength(19);

      f.deliverToProvider(early);
      await waitFor(() => f.responses.length > 0);
      expect(f.responses.map(message => [message.body.jobHash, message.body.status])).toEqual([[early.messageHash, 'cancelled']]);
      expect(f.calls()).toBe(0);
      for (let i = 0; i < 3; i++) expect((await f.requester.run(f.args)).assessment.accepted).toBe(true);
      expect(f.calls()).toBe(3);
    } finally { await f.close(); await fs.rm(directory, { recursive: true, force: true }); }
  });

  it.each([1, 3])('a journal of %i leaves all its room to jobs, and a job it holds can still be cancelled', async maxAttempts => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-small-journal-'));
    const journal = await openPackJobJournal({ providerId: hash('a'), maxAttempts, policy: poolConfig.peerJobs.persistence,
      indexedDB: createSqliteIndexedDB(directory), storage: { storage: 'sqlite', persistence: 'node-file' } });
    const attempt = (digit, binding) => ({ requesterId: hash(digit), jobId: `job-${digit}`, attemptId: 'attempt', jobHash: hash(digit), expiresAt: Date.now() + 30000, binding });
    const binding = { requestHash: hash('c'), assignmentId: 'assignment', operation: 'embed', model: {}, adapterSet: [], attemptNumber: 1 };
    try {
      for (const digit of ['1', '2', '3']) await expect(journal.cancel(attempt(digit, null), 'writer')).rejects.toThrow('too many cancellations');
      for (const digit of ['4', '5', '6'].slice(0, maxAttempts)) expect(await journal.claim(attempt(digit, binding), 'writer')).toMatchObject({ created: true });
      expect(await journal.cancel(attempt('4', null), 'writer')).toMatchObject({ status: 'cancelled', binding });
      expect(await journal.getStats()).toMatchObject({ attempts: maxAttempts });
    } finally { journal.close(); await fs.rm(directory, { recursive: true, force: true }); }
  });

  it('detaches without withdrawing, even with a send under way, and resumes the same signed attempt', async () => {
    const f = await setup('embed'), hold = deferred(), send = f.requesterBus.send;
    try {
      f.requesterBus.send = async message => { f.sent.push(message); await hold.promise; };
      const pending = f.requester.run(f.args);
      await until(() => f.sent.length === 1);
      f.requester.detach();
      await expect(pending).rejects.toMatchObject({ code: 'PACK_DETACHED' });
      hold.resolve();
      await new Promise(resolve => setTimeout(resolve, 250));
      expect(f.sent).toHaveLength(1);
      expect(f.sent.some(message => message.body?.schema === PACK_CANCEL_SCHEMA)).toBe(false);
      expect(f.requester.getState()).toMatchObject({ active: false, closed: false });
      f.requesterBus.send = send;
      const job = f.sent[0];
      const result = await f.requester.runPrepared({ job, reference: f.output });
      expect(result.job).toEqual(job);
      expect(f.sent.every(message => message.messageHash === job.messageHash)).toBe(true);
      expect(f.calls()).toBe(1);
    } finally { hold.resolve(); await f.close(); }
  });

  it('withdraws a kept job with its signed cancellation alone and waits for the provider\'s signed ending', async () => {
    const gate = deferred(), f = await setup('embed');
    f.before(() => gate.promise);
    try {
      const pending = f.requester.run(f.args);
      await until(() => f.calls() === 1);
      f.requester.detach();
      await expect(pending).rejects.toMatchObject({ code: 'PACK_DETACHED' });
      const job = f.sent[0], before = f.sent.length, seen = [];
      const ending = f.requester.withdraw({ job, reference: f.output, onUpdate: update => { seen.push(update); } });
      await until(() => f.sent.length > before);
      const withdrawal = f.sent.slice(before);
      expect(withdrawal).toHaveLength(1);
      expect(withdrawal[0].body).toEqual({ schema: PACK_CANCEL_SCHEMA, jobHash: job.messageHash,
        jobId: job.body.intent.jobId, attemptId: job.body.intent.attemptId });
      await until(() => f.provider.getState().draining);
      gate.resolve();
      const settled = await ending;
      expect(settled).toMatchObject({ status: 'cancelled', job: { messageHash: job.messageHash } });
      expect(settled.update.body).toMatchObject({ status: 'cancelled', jobHash: job.messageHash, event: null });
      expect(seen).toEqual([{ index: settled.update.body.updateIndex, hash: settled.update.messageHash, status: 'cancelled' }]);
      expect(f.responses.some(message => message.body.status === 'completed')).toBe(false);
      expect(f.sent.filter(message => message.messageHash === job.messageHash)).toHaveLength(1);
    } finally { gate.resolve(); await f.close(); }
  });

  it('turns the live attempt into its withdrawal, and refuses a job it did not sign or one without a deadline', async () => {
    const gate = deferred(), f = await setup('embed');
    f.before(() => gate.promise);
    try {
      const pending = f.requester.run(f.args);
      await until(() => f.calls() === 1);
      const job = f.sent[0];
      const ending = f.requester.withdraw({ job });
      await expect(pending).rejects.toMatchObject({ code: 'PACK_WITHDRAWN' });
      await until(() => f.provider.getState().draining);
      gate.resolve();
      expect(await ending).toMatchObject({ status: 'cancelled' });
      expect(f.sent.map(message => message.body?.schema === PACK_CANCEL_SCHEMA ? 'cancel' : 'job')).toEqual(['job', 'cancel']);

      const { reference, ...args } = f.args;
      const foreign = await createPackPeerJob({ ...args, identity: f.providerIdentity });
      await expect(f.requester.withdraw({ job: foreign })).rejects.toThrow('another requester');
      const unbounded = structuredClone(job);
      delete unbounded.body.intent.limits.deadlineAt;
      await expect(f.requester.withdraw({ job: unbounded })).rejects.toThrow('bounded deadline');
    } finally { gate.resolve(); await f.close(); }
  });

  it('never delivers a prepared job after its withdrawal, whichever setup step the withdrawal arrives in', async () => {
    const f = await setup('embed');
    try {
      const { reference, ...args } = f.args;
      for (const waits of [0, 1, 2, 3, 5, 8, 13, 40]) {
        const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity }), before = f.sent.length;
        const run = f.requester.runPrepared({ job, reference });
        const runEnded = run.catch(error => error);
        for (let i = 0; i < waits; i++) await Promise.resolve();
        const ending = f.requester.withdraw({ job, reference }).catch(error => error);
        await until(() => f.sent.slice(before).some(message => message.body?.schema === PACK_CANCEL_SCHEMA));
        await new Promise(resolve => setTimeout(resolve, 30));
        const wire = f.sent.slice(before).map(message => message.body?.schema === PACK_CANCEL_SCHEMA ? 'cancel' : 'job');
        expect(wire.slice(wire.indexOf('cancel'))).not.toContain('job');
        expect(await runEnded).toMatchObject({ code: 'PACK_WITHDRAWN' });
        f.requester.detach();
        await ending;
      }
      // A withdrawal of another job leaves the pending one alone.
      const kept = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      const other = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      const run = f.requester.runPrepared({ job: kept, reference });
      await expect(f.requester.withdraw({ job: other, reference })).rejects.toThrow('busy');
      expect((await run).job.messageHash).toBe(kept.messageHash);
    } finally { await f.close(); }
  });

  it('ends a withdrawal whose cancellation could not be sent, without sending another', async () => {
    const f = await setup('embed'), send = f.requesterBus.send;
    let refused = 0;
    try {
      f.requesterBus.send = async message => {
        if (message.body?.schema === PACK_CANCEL_SCHEMA && refused++ === 0) throw new Error('no route');
        return send(message);
      };
      const { reference, ...args } = f.args;
      const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      await expect(f.requester.withdraw({ job, reference })).rejects.toThrow('no route');
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(refused).toBe(1);
      expect(f.sent).toEqual([]);
      expect(f.requester.getState()).toMatchObject({ active: false });

      const gate = deferred();
      f.before(() => gate.promise);
      refused = 0;
      const live = f.requester.run(f.args).catch(error => error);
      await until(() => f.calls() === 1);
      await expect(f.requester.withdraw({ job: f.sent[0] })).rejects.toThrow('no route');
      expect(await live).toMatchObject({ code: 'PACK_WITHDRAWN' });
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(refused).toBe(1);
      expect(f.sent.filter(message => message.body?.schema === PACK_CANCEL_SCHEMA)).toEqual([]);
      gate.resolve();
    } finally { f.requesterBus.send = send; await f.close(); }
  });

  it('sends no withdrawal whose deadline passed, or whose caller stopped waiting, while it was being signed', async () => {
    const f = await setup('embed');
    let hold = deferred(), reached = deferred();
    const { createPackRequesterFactory } = await import('../../packages/reploid/src/mesh/jobs/index.js');
    const ports = await import('../../shared/pool/peer-pack-job.js');
    const acceptance = await import('../../shared/pool/operation-acceptance.js');
    const policyPorts = await import('../../shared/pool/peer-pack-job-policy.js');
    const operation = await import('../../shared/pool/pack-operation.js');
    const { DopplerRuntimeService } = await import('../../shared/infrastructure/doppler-runtime-service.js');
    const { createPackPeerRequester: create } = createPackRequesterFactory({ ...acceptance, ...policyPorts, PEER_MESSAGE_TYPES,
      createPackOperationRegistry, snapshot: operation.snapshotPackOperationData, assertPackOperationEvent: operation.assertPackOperationEvent,
      createPackOperationStream: operation.createPackOperationStream, hashEvidence: hashDopplerEvidence, engineService: DopplerRuntimeService,
      ...ports, async signPackPeerMessage(input) {
        const message = await ports.signPackPeerMessage(input);
        if (input.body?.schema === PACK_CANCEL_SCHEMA) { reached.resolve(); await hold.promise; }
        return message;
      } });
    const requester = create({ identity: f.requesterIdentity, bus: f.requesterBus, models: [f.model], registry: f.registry });
    try {
      const { reference, ...args } = f.args;
      const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      const ending = requester.withdraw({ job, reference }).catch(error => error);
      await reached.promise;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(job.body.intent.limits.deadlineAt);
      hold.resolve();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      clock.mockRestore();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(f.sent).toEqual([]);
      requester.detach();
      await ending;

      hold = deferred(); reached = deferred();
      const detached = requester.withdraw({ job, reference }).catch(error => error);
      await reached.promise;
      requester.detach();
      expect(await detached).toMatchObject({ code: 'PACK_DETACHED' });
      hold.resolve();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(f.sent).toEqual([]);
    } finally { hold.resolve(); requester.close(); await f.close(); }
  });

  it('lets a new requester withdraw after a partial update, from the provider\'s replay or an older provider\'s bare ending', async () => {
    for (const older of [false, true]) {
      const gate = deferred();
      let replaying = false;
      const f = await setup('generate', undefined, { dropResponse: message => older && replaying && message.body.status === 'partial' });
      f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
      try {
        const kept = [];
        const run = f.requester.run({ ...f.args, onUpdate: update => { kept.push(update.hash); } }).catch(error => error);
        await until(() => kept.length === 1);
        f.requester.detach();
        expect(await run).toMatchObject({ code: 'PACK_DETACHED' });
        const fresh = createPackPeerRequester({ identity: f.requesterIdentity, bus: f.requesterBus, models: [f.model] }), seen = [];
        replaying = true;
        const job = f.sent[0];
        const ending = fresh.withdraw({ job, reference: f.output, updates: kept, onUpdate: update => { seen.push(update); } });
        await until(() => f.provider.getState().draining);
        gate.resolve();
        const settled = await ending;
        expect(settled).toMatchObject({ status: 'cancelled' });
        expect(settled.update.body).toMatchObject({ updateIndex: 1, previousUpdateHash: kept[0], status: 'cancelled' });
        expect(seen.map(update => update.index)).toEqual(older ? [1] : [0, 1]);
        if (!older) expect(seen[0].hash).toBe(kept[0]);
        expect(f.sent.filter(message => message.messageHash === job.messageHash)).toHaveLength(1);
        expect(f.calls()).toBe(1);
        fresh.close();
      } finally { gate.resolve(); await f.close(); }
    }
  });

  it('keeps a running job through another requester\'s disconnect, and through its own within the reconnect grace', async () => {
    const gate = deferred();
    const f = await setup('generate', undefined, { providerDisconnects: true, reconnectGraceMs: 300 });
    f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
    try {
      const run = f.requester.run({ ...f.args });
      await waitFor(() => f.responses.length === 1);
      f.disconnectAtProvider('some-other-requester');
      f.disconnectAtProvider(f.requesterIdentity.keyId);
      await new Promise(resolve => setTimeout(resolve, 100));
      // Back within the grace: the repeated job replays what was kept and the run goes on.
      f.deliverToProvider(f.sent[0]);
      await new Promise(resolve => setTimeout(resolve, 400));
      expect(f.provider.getState().draining).toBe(false);
      gate.resolve();
      expect((await run).execution.output).toEqual(f.output);
      expect(f.calls()).toBe(1);
    } finally { gate.resolve(); await f.close(); }
  });

  it('stops a running job at once when a one-requester bus disconnects with only a reason', async () => {
    for (const grace of [0, 5000]) {
      const gate = deferred();
      const f = await setup('generate', undefined, { providerDisconnects: true, reconnectGraceMs: grace, maxDeliveries: 1 });
      f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
      try {
        const run = f.requester.run({ ...f.args }).catch(error => error);
        await waitFor(() => f.responses.length === 1);
        f.disconnectAtProvider();
        await waitFor(() => f.provider.getState().draining);
        gate.resolve();
        f.requester.close();
        await run;
        // The reason-only form names no requester that could come back: the grace does not apply.
        expect(f.responses.map(message => message.body.status)).not.toContain('completed');
      } finally { gate.resolve(); await f.close(); }
    }
  });

  it('replays what was kept before a final update made while the requester was away and its repeat was being admitted', async () => {
    const gate = deferred();
    // Admission is asked again while a job runs; only the repeated job's own admission lets it finish, and waits.
    let repeating = false, held = false;
    const authorize = async () => {
      if (repeating && !held) { held = true; gate.resolve(); await new Promise(resolve => setTimeout(resolve, 65)); }
      return true;
    };
    const f = await setup('generate', undefined, { providerDisconnects: true, reconnectGraceMs: 2000, maxDeliveries: 1, authorize });
    f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
    try {
      const run = f.requester.run({ ...f.args });
      await waitFor(() => f.responses.length === 1);
      f.disconnectAtProvider(f.requesterIdentity.keyId);
      repeating = true;
      f.deliverToProvider(f.sent[0]);
      const done = await run;
      expect(held).toBe(true);
      expect(done.execution.output).toEqual(f.output);
      const indexes = f.responses.map(message => message.body.updateIndex);
      // Index 0 went out before the absence and again in the replay; nothing new went out before the replay.
      expect(indexes.slice(0, 2)).toEqual([0, 0]);
      expect(f.calls()).toBe(1);
    } finally { gate.resolve(); await f.close(); }
  });

  it('stops a running job whose requester dropped again while its repeat was being admitted', async () => {
    const gate = deferred(), admission = deferred();
    let repeating = false, entered = false;
    const authorize = async () => {
      if (repeating && !entered) { entered = true; await admission.promise; }
      return true;
    };
    const f = await setup('generate', undefined, { providerDisconnects: true, reconnectGraceMs: 200, maxDeliveries: 1, authorize });
    f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
    try {
      const run = f.requester.run({ ...f.args }).catch(error => error);
      await waitFor(() => f.responses.length === 1);
      f.disconnectAtProvider(f.requesterIdentity.keyId);
      repeating = true;
      f.deliverToProvider(f.sent[0]);
      await waitFor(() => entered);
      // Gone again before its repeat was admitted: that repeat must not bring it back.
      f.disconnectAtProvider(f.requesterIdentity.keyId);
      admission.resolve();
      await waitFor(() => f.provider.getState().draining);
      gate.resolve();
      await waitFor(() => !f.provider.getState().active);
      expect(f.responses.map(message => message.body.status)).not.toContain('completed');
      f.requester.close();
      await run;
    } finally { admission.resolve(); gate.resolve(); await f.close(); }
  });

  it('stops a first job whose requester dropped while it was being admitted, at once or after the grace', async () => {
    for (const grace of [0, 150, 300]) {
      const gate = deferred(), admission = deferred();
      let entered = false;
      const authorize = async () => { if (!entered) { entered = true; await admission.promise; } return true; };
      const f = await setup('generate', undefined, { providerDisconnects: true, reconnectGraceMs: grace, maxDeliveries: 1, authorize });
      f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
      try {
        const run = f.requester.run({ ...f.args }).catch(error => error);
        await waitFor(() => entered);
        f.disconnectAtProvider(f.requesterIdentity.keyId);
        // grace 150 with 400 ms of admission ran out while admitting: the job stops as it starts. 300: it waits, then stops.
        if (grace === 150) await new Promise(resolve => setTimeout(resolve, 400));
        admission.resolve();
        // Admission done: the job never ran (grace 0, or one spent while admitting), or it ran away and then stopped.
        await waitFor(() => f.provider.getState().queued === 0);
        if (grace === 300) {
          await waitFor(() => f.provider.getState().draining);
          expect(f.calls()).toBe(1);
        } else {
          await waitFor(() => !f.provider.getState().active);
          expect(f.calls()).toBe(0);
        }
        gate.resolve();
        await waitFor(() => !f.provider.getState().active);
        expect(f.responses.map(message => message.body.status)).not.toContain('completed');
        f.requester.close();
        await run;
      } finally { admission.resolve(); gate.resolve(); await f.close(); }
    }
  });

  it('stops a running job when its own requester stays away past the reconnect grace', async () => {
    const gate = deferred();
    const f = await setup('generate', undefined, { providerDisconnects: true, reconnectGraceMs: 100, maxDeliveries: 1 });
    f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
    try {
      const run = f.requester.run({ ...f.args }).catch(error => error);
      await waitFor(() => f.responses.length === 1);
      f.disconnectAtProvider(f.requesterIdentity.keyId);
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(f.provider.getState().draining).toBe(false);
      await new Promise(resolve => setTimeout(resolve, 150));
      gate.resolve();
      await waitFor(() => !f.provider.getState().active);
      expect(f.responses.map(message => message.body.status)).not.toContain('completed');
      f.requester.close();
      await run;
    } finally { gate.resolve(); await f.close(); }
  });

  it('lets the withdrawal answer to its own signal, not the replaced run\'s', async () => {
    const gate = deferred(), f = await setup('embed'), first = new AbortController(), own = new AbortController();
    f.before(() => gate.promise);
    try {
      const run = f.requester.run({ ...f.args, signal: first.signal }).catch(error => error);
      await until(() => f.calls() === 1);
      const ending = f.requester.withdraw({ job: f.sent[0], signal: own.signal });
      expect(await run).toMatchObject({ code: 'PACK_WITHDRAWN' });
      first.abort(new Error('first page left'));
      await until(() => f.provider.getState().draining);
      gate.resolve();
      expect(await ending).toMatchObject({ status: 'cancelled' });
    } finally { gate.resolve(); await f.close(); }
  });

  it('refuses a conflicting held update, one past the event limit, and kept updates beyond it', async () => {
    const gate = deferred(), f = await setup('embed');
    f.before(() => gate.promise);
    const forged = async (job, updateIndex, previousUpdateHash, status = 'partial') => signPackPeerMessage({ identity: f.providerIdentity,
      type: PEER_MESSAGE_TYPES.EXECUTION_RESULT, recipient: f.requesterIdentity.keyId, expiresAt: Date.parse(job.expiresAt),
      body: { schema: PACK_UPDATE_SCHEMA, jobHash: job.messageHash, requestHash: await hashDopplerEvidence(job.body.request),
        updateIndex, previousUpdateHash, status, event: null } });
    const deliver = async message => { for (const send of [f.providerBus.send]) await send(message); };
    try {
      const { reference, ...args } = f.args;
      for (const [label, first, second, expected] of [
        ['conflict', [2, 'sha256:' + 'a'.repeat(64)], [2, 'sha256:' + 'b'.repeat(64)], 'conflicting duplicate response'],
        ['limit', [999, 'sha256:' + 'a'.repeat(64)], null, 'response event limit exceeded']]) {
        const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
        const ending = f.requester.withdraw({ job, reference }).catch(error => error);
        await until(() => f.sent.some(message => message.body?.schema === PACK_CANCEL_SCHEMA && message.body.jobHash === job.messageHash));
        await deliver(await forged(job, ...first));
        if (second) await deliver(await forged(job, ...second));
        expect((await ending).message, label).toMatch(expected);
      }
      const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      const tooMany = Array.from({ length: job.body.intent.limits.maxEvents }, (_, index) => `sha256:${String(index).padStart(64, '0')}`);
      await expect(f.requester.withdraw({ job, reference, updates: tooMany })).rejects.toThrow('event limit');
    } finally { gate.resolve(); await f.close(); }
  });

  it('replays only what was kept when the withdrawal arrived, so the new ending goes out once', async () => {
    const gate = deferred(), slow = deferred();
    let slowed = false;
    const f = await setup('embed', undefined, { authorize: async () => { if (slowed) await slow.promise; return true; } });
    f.before(() => gate.promise);
    try {
      const run = f.requester.run(f.args).catch(error => error);
      await until(() => f.calls() === 1);
      slowed = true;
      const ending = f.requester.withdraw({ job: f.sent[0] });
      await run;
      await until(() => f.provider.getState().draining);
      gate.resolve();
      // The provider signs and keeps the ending while the replay still waits for authorization; the ending's send
      // waits behind the replay in the job's send order.
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(f.responses.filter(message => message.body.status === 'cancelled')).toEqual([]);
      slow.resolve();
      expect(await ending).toMatchObject({ status: 'cancelled' });
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(f.responses.filter(message => message.body.status === 'cancelled')).toHaveLength(1);
    } finally { gate.resolve(); slow.resolve(); await f.close(); }
  });

  it('counts every response delivered as traffic, repeats included', async () => {
    let lost = false;
    const delivered = [];
    const f = await setup('generate', undefined, { maxDeliveries: 2, dropResponse: message => {
      if (!lost && message.body.status === 'completed') { lost = true; return true; }
      delivered.push(message);
      return false;
    } });
    try {
      const result = await f.requester.run(f.args);
      expect(delivered.map(message => message.body.updateIndex)).toEqual([0, 0, 1]);
      expect(result.accounting.receivedBytes).toBe(delivered.reduce((sum, message) => sum + packJobBytes(message), 0));
      expect(f.calls()).toBe(1);
    } finally { await f.close(); }
  });

  it('charges a replayed update once, so a live withdrawal fits the same stream budget as before', async () => {
    const gate = deferred(), f = await setup('generate');
    f.alter(events => (async function* () { yield events[0]; await gate.promise; yield events[1]; })());
    try {
      const limits = { ...f.args.limits, maxStreamBytes: 3000, maxOutputBytes: 1000 }, kept = [];
      const run = f.requester.run({ ...f.args, limits, onUpdate: update => { kept.push(update.hash); } }).catch(error => error);
      await until(() => kept.length === 1);
      const ending = f.requester.withdraw({ job: f.sent[0] });
      expect(await run).toMatchObject({ code: 'PACK_WITHDRAWN' });
      await until(() => f.provider.getState().draining);
      gate.resolve();
      const settled = await ending;
      expect(settled).toMatchObject({ status: 'cancelled' });
      const unique = settled.updates.reduce((sum, update) => sum + JSON.stringify(update).length, 0);
      expect(unique).toBeLessThanOrEqual(3000);
      expect(f.responses.filter(message => message.messageHash === kept[0]).length).toBeGreaterThan(1);
    } finally { gate.resolve(); await f.close(); }
  });

  it('holds a bare ending that does not follow the kept updates, and recovers a lost completion by withdrawing', async () => {
    let lose = true;
    const f = await setup('generate', undefined, { dropResponse: message => lose && message.body.status === 'completed' });
    try {
      const kept = [];
      const run = f.requester.run({ ...f.args, onUpdate: update => { kept.push(update.hash); } }).catch(error => error);
      await until(() => f.responses.some(message => message.body.status === 'completed'));
      f.requester.detach();
      await run;
      lose = false;
      const job = f.sent[0];
      const recovered = await f.requester.withdraw({ job, reference: f.output, updates: kept });
      expect(recovered).toMatchObject({ status: 'completed', job: { messageHash: job.messageHash } });
      expect(recovered.assessment.accepted).toBe(true);
      expect(recovered.updates.map(update => update.messageHash).slice(0, kept.length)).toEqual(kept);
      expect(f.calls()).toBe(1);
      expect(f.sent.filter(message => message.messageHash === job.messageHash)).toHaveLength(1);

      const mismatch = await f.requester.withdraw({ job, reference: f.output, updates: ['sha256:' + '0'.repeat(64)] }).catch(error => error);
      expect(mismatch.message).toMatch('replayed update differs');
    } finally { await f.close(); }
  });

  it('answers a repeat withdrawal of the live attempt with the first, and ends an aborted or expired one at once', async () => {
    const gate = deferred(), f = await setup('embed');
    f.before(() => gate.promise);
    try {
      const live = f.requester.run(f.args).catch(error => error);
      await until(() => f.calls() === 1);
      const job = f.sent[0];
      const first = f.requester.withdraw({ job }), second = f.requester.withdraw({ job });
      expect(second).toBe(first);
      expect(await live).toMatchObject({ code: 'PACK_WITHDRAWN' });
      await until(() => f.provider.getState().draining);
      gate.resolve();
      expect(await first).toMatchObject({ status: 'cancelled' });
      expect(f.sent.filter(message => message.body?.schema === PACK_CANCEL_SCHEMA)).toHaveLength(1);
    } finally { gate.resolve(); await f.close(); }

    const hold = deferred(), g = await setup('embed');
    g.before(() => hold.promise);
    try {
      const aborted = g.requester.run(g.args).catch(error => error);
      await until(() => g.calls() === 1);
      const controller = new AbortController();
      controller.abort(new Error('caller left'));
      await expect(g.requester.withdraw({ job: g.sent[0], signal: controller.signal })).rejects.toThrow('caller left');
      await aborted;
      expect(g.sent.filter(message => message.body?.schema === PACK_CANCEL_SCHEMA)).toEqual([]);

      const late = g.requester.runPrepared({ job: g.sent[0], reference: g.output }).catch(error => error);
      await until(() => g.requester.getState().deliveries === 1);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(g.sent[0].body.intent.limits.deadlineAt);
      try {
        await expect(g.requester.withdraw({ job: g.sent[0] })).rejects.toThrow('deadline');
      } finally { clock.mockRestore(); }
      await late;
      expect(g.sent.filter(message => message.body?.schema === PACK_CANCEL_SCHEMA)).toEqual([]);
    } finally { hold.resolve(); await g.close(); }
  });

  it('records cancellation arriving before its job and never starts that delayed job', async () => {
    const f = await setup('embed');
    try {
      const { reference, ...args } = f.args;
      const job = await createPackPeerJob({ ...args, identity: f.requesterIdentity });
      const cancel = await signPackPeerMessage({ identity: f.requesterIdentity, type: PEER_MESSAGE_TYPES.HEARTBEAT,
        recipient: f.providerIdentity.keyId, expiresAt: Date.parse(job.expiresAt), body: { schema: PACK_CANCEL_SCHEMA, jobHash: job.messageHash,
          jobId: job.body.intent.jobId, attemptId: job.body.intent.attemptId } });
      await f.requesterBus.send(cancel); await f.requesterBus.send(job);
      await until(() => f.provider.getState().queued === 0);
      expect(f.calls()).toBe(0);
    } finally { await f.close(); }
  });

  it('does not execute a completed attempt again under a freshly signed envelope', async () => {
    const f = await setup('embed');
    try {
      const result = await f.requester.run(f.args);
      const duplicate = await signPackPeerMessage({ identity: f.requesterIdentity, type: result.job.type,
        recipient: result.job.toPeerId, body: result.job.body, expiresAt: Date.parse(result.job.expiresAt) });
      expect(duplicate.messageHash).not.toBe(result.job.messageHash);
      await f.requesterBus.send(duplicate);
      await until(() => f.provider.getState().queued === 0);
      expect(f.calls()).toBe(1);
      expect(f.errors.some(error => error.includes('different signed envelope'))).toBe(true);
    } finally { await f.close(); }
  });

  it('closes promptly during an uncooperative admission callback and never starts that job later', async () => {
    const gate = deferred();
    const f = await setup('embed', undefined, { authorize: () => gate.promise });
    try {
      const pending = f.requester.run(f.args);
      const cancelled = expect(pending).rejects.toThrow('closed');
      await until(() => f.provider.getState().queued > 0);
      f.requester.close();
      await f.provider.close();
      await cancelled;
      gate.resolve(true);
      expect(f.calls()).toBe(0);
    } finally { gate.resolve(true); await f.close(); }
  });

  it('enforces deadline, event, byte and admission limits without accepting a partial answer', async () => {
    for (const mode of ['deadline', 'event', 'bytes', 'admission']) {
      let authorized = true;
      const f = await setup('embed', undefined, { authorize: () => authorized, maxDeliveries: 1 });
      const gate = deferred();
      try {
        let args = f.args;
        if (mode === 'deadline') { f.before(() => gate.promise); args = { ...args, limits: { ...args.limits, deadlineAt: Date.now() + 150 } }; }
        if (mode === 'event') args = { ...args, limits: { ...args.limits, maxEvents: 1 } };
        if (mode === 'bytes') args = { ...args, limits: { ...args.limits, maxStreamBytes: 1 } };
        if (mode !== 'deadline') args = { ...args, limits: { ...args.limits, deadlineAt: Date.now() + 250 } };
        if (mode === 'admission') f.before(async () => { authorized = false; });
        await expect(f.requester.run(args)).rejects.toThrow();
        expect(f.responses.some(message => message.body.status === 'completed')).toBe(false);
      } finally { gate.resolve(); await f.close(); }
    }
  });
});
