// @vitest-environment node
// Durable signed Pack jobs on a Node server: the durable host, its Pack executor and a library provider over one
// in-memory bus. The provider runs the synthetic Pack session; nothing loads an engine.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openPackProviderState } from '../../server/jobs/provider-state.js';
import { PACK_JOB_POLICY } from '../../shared/pool/peer-pack-job-policy.js';
import { openJobStore } from '../../server/jobs/job-store.js';
import { createDurableJobs } from '../../server/jobs/durable-jobs.js';
import { createPackJobExecutor } from '../../server/jobs/pack-executor.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { createPackPeerProvider } from '../../shared/pool/peer-pack-provider.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from '../fixtures/peer-pack-operation.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const until = async (check, label = 'condition', tries = 1000) => {
  for (let i = 0; i < tries; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 3)); }
  throw new Error(`${label} did not settle`);
};
const closers = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

/** The provider's own journal, in memory: what a provider that did not restart still holds. */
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
    async markRunning(value, owner) { records.get(key(value)).status = 'running'; },
    async append(value, owner, message) {
      const record = records.get(key(value));
      record.updates.push(structuredClone(message));
      record.status = message.body.status === 'partial' ? 'running' : message.body.status;
    },
    async cancel(value, owner) {
      const prior = records.get(key(value));
      if (prior?.updates.at(-1)?.body.status === 'completed') return structuredClone(prior);
      const record = { ...value, owner, ...prior, status: 'cancelled', updates: prior?.updates || [] };
      records.set(key(value), record);
      return structuredClone(record);
    },
    close() {}
  };
}

/** `providerDirectory`: the provider keeps its identity and journal on disk there, each start opening them anew. */
async function setup(name = 'generate', { providerDirectory = null, limits: asked = {}, policy = PACK_JOB_POLICY } = {}) {
  const registry = createPackOperationRegistry();
  const f = await operationFixture(name, registry);
  const journals = [], openState = async () => { const state = await openPackProviderState({ directory: providerDirectory }); journals.push(state.journal); return state; };
  const providerIdentity = providerDirectory ? (await openState()).identity : await packPeerIdentity(), serverIdentity = await packPeerIdentity();
  const toServer = new Set(), toProvider = new Set(), errors = [];
  const responses = [];
  const serverBus = { subscribe(fn) { toServer.add(fn); return () => toServer.delete(fn); },
    async send(message) { for (const fn of toProvider) fn(structuredClone(message)); } };
  const faults = { providerSend: 0 };
  const away = new Set();
  const providerBus = { subscribe(fn) { toProvider.add(fn); return () => toProvider.delete(fn); },
    onDisconnect(fn) { away.add(fn); return () => away.delete(fn); },
    async send(message) { if (faults.providerSend > 0) { faults.providerSend--; throw new Error('transport down'); } responses.push(message); for (const fn of toServer) fn(structuredClone(message)); } };
  /** The provider learns that this requester's connection is gone, as server/jobs/direct-provider.js tells it. */
  const providerHearsDrop = () => { for (const fn of away) fn('requester disconnected', { requesterId: serverIdentity.keyId }); };
  const memory = memoryJournal();
  const startProvider = async () => createPackPeerProvider({ identity: providerIdentity, bus: providerBus, models: [f.model], executor: f.executor,
    policy, reconnectGraceMs: 5000, registry, journal: providerDirectory ? (await openState()).journal : memory, authorize: () => true, onError: error => errors.push(`provider: ${error.message}`) });
  const providers = [await startProvider()];
  const provider = providers[0];
  const limits = { maxInputBytes: 10000, maxOutputBytes: 10000, maxStreamBytes: 200000, maxEvents: 32, maxJobMs: 30000, ...asked };
  const advert = await provider.createAdvert({ limits, capabilities: await operationCapabilities(f.model), expiresAt: Date.now() + 30000 });
  const request = { advert, model: f.model, input: f.input, options: f.options, limits: { ...limits, deadlineAt: Date.now() + 30000 },
    consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] },
    comparisonPolicy: f.policy, reference: f.output, resources: operationResources };
  const store = await openJobStore(':memory:');
  const hosts = [];
  /** A server process: its own executor and host over the one store and bus, as after a restart. */
  const server = ({ connect = null, ...options } = {}) => {
    const executor = createPackJobExecutor({ identity: serverIdentity, ...(connect ? { connect } : { bus: serverBus }), models: [f.model], registry,
      policy, retryMs: 100, ...options, onError: error => errors.push(`requester: ${error.message}`) });
    const host = createDurableJobs({ store, executor, onError: error => errors.push(`host: ${error.message}`) });
    hosts.push(host);
    return { host, executor };
  };
  closers.push(async () => { for (const host of hosts) host.close(); for (const each of providers) await each.close(); for (const journal of journals) await journal.close(); store.close(); });
  /** The provider process restarts: the old one stops, a new one with the same key and journal holds nothing in memory. */
  const restartProvider = async () => { await providers.at(-1).close(); const next = await startProvider(); providers.push(next); return next; };
  return { f, registry, provider, request, store, server, responses, errors, serverIdentity, restartProvider, faults, serverBus, providerHearsDrop, providerIdentity };
}

/** Holds the provider after its first signed update, until the test lets it finish. */
function holdAfterFirst(f) {
  const gate = deferred();
  f.alter(events => (async function* () { yield events[0]; await gate.promise; yield* events.slice(1); })());
  return gate;
}

describe('durable signed Pack jobs on a Node server', () => {
  it('completes a job whose ending the server verifies offline, and shows the caller only the verified result', async () => {
    const { f, request, server } = await setup();
    const { host } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    expect(submitted.state).toBe('running');
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion');
    const done = await host.read('caller-1', { jobId: submitted.jobId });
    expect(done.result.output).toEqual(f.output);
    expect(done.result.assessment.accepted).toBe(true);
    expect(done.receipt.updates.map(update => update.body.status)).toEqual(['partial', 'completed']);
    expect(done).not.toHaveProperty('envelope');
    // The same requestId, retried after the job's deadline, finds the kept job instead of a refusal.
    const retried = { ...request, limits: { ...request.limits } };
    const realNow = Date.now;
    Date.now = () => request.limits.deadlineAt + 1;
    try { expect((await host.submit('caller-1', { requestId: 'r1', request: retried })).jobId).toBe(submitted.jobId); }
    finally { Date.now = realNow; }
    await expect(host.read('caller-2', { jobId: submitted.jobId })).rejects.toMatchObject({ status: 404 });
  });

  it('keeps a job accepted on execution alone, with no reference answer, only where the policy allows it', async () => {
    const { request, server } = await setup();
    const { host } = server();
    const open = { ...request, acceptanceMode: 'execution', comparisonPolicy: null, reference: null };
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request: open });
    await until(async () => (await host.read('caller-1', { jobId })).state === 'completed', 'completion');
    expect((await host.read('caller-1', { jobId })).result.assessment).toMatchObject({ accepted: true, claim: 'execution-identity-only' });
    // Without the mode the policy's default asks for a reference; numeric operations always do.
    const { acceptanceMode, ...unnamed } = open;
    await expect(host.submit('caller-1', { requestId: 'r2', request: unnamed })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('reference comparison required') });
    const numeric = await setup('encodeSequence');
    await expect(numeric.server().host.submit('caller-1', { requestId: 'r3', request: { ...numeric.request, acceptanceMode: 'execution',
      comparisonPolicy: null, reference: null } })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('not allowed') });
  });

  it('resumes after the server restarts between updates: the same signed job, the kept update replayed, one execution', async () => {
    const { f, request, store, server } = await setup();
    const gate = holdAfterFirst(f);
    const first = server();
    const submitted = await first.host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    first.host.close();
    const second = server();
    second.host.start();
    gate.resolve();
    await until(async () => (await second.host.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion after restart');
    const stored = store.get(submitted.jobId);
    expect(stored.updates).toHaveLength(2);
    expect(stored.unresolved).toBe(false);
    expect(f.calls()).toBe(1);
  });

  it('cancels a running job and keeps the provider\'s signed cancellation as the receipt', async () => {
    const { f, request, store, server, responses } = await setup();
    // The held step lets go once the cancellation is in, as an engine stops at its abort signal.
    const gate = holdAfterFirst(f);
    const { host } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    await host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    await until(() => responses.filter(message => message.body.status === 'partial').length === 2, 'replay');
    gate.resolve();
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'cancellation');
    const done = await host.read('caller-1', { jobId: submitted.jobId });
    expect(done.receipt.update.body).toMatchObject({ status: 'cancelled', updateIndex: 1, event: null });
    expect(done.receipt.update.body.previousUpdateHash).toBe(store.get(submitted.jobId).updates[0]);
  });

  it('withdraws a job after a restart from the kept updates alone, sending only the signed cancellation', async () => {
    const { f, request, store, server, responses } = await setup();
    const gate = holdAfterFirst(f);
    const first = server();
    const submitted = await first.host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    first.host.close();
    const second = server();
    await second.host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    // The provider answers the cancellation by replaying what it kept; then it is safe to let the held step go.
    await until(() => responses.filter(message => message.body.status === 'partial').length === 2, 'replay');
    gate.resolve();
    await until(async () => (await second.host.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'cancellation after restart');
    expect(responses.filter(message => message.body.status === 'cancelled')).toHaveLength(1);
    expect(f.calls()).toBe(1);
  });

  it('refuses an ending whose result is not the verified execution, or that skips a kept update', async () => {
    const { request, store, server } = await setup();
    const { host, executor } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion');
    const stored = store.get(submitted.jobId);
    const ending = { status: 'completed', result: stored.result, receipt: stored.receipt };
    await expect(executor.verifyTerminal(stored.envelope, ending, { updates: stored.updates })).resolves.toBe(true);
    const forged = { ...ending, result: { ...stored.result, output: { text: 'other', tokenIds: [3] } } };
    await expect(executor.verifyTerminal(stored.envelope, forged, { updates: stored.updates })).rejects.toThrow('verified execution');
    await expect(executor.verifyTerminal(stored.envelope, ending, { updates: stored.updates.slice(1) })).rejects.toThrow('kept updates');
  });

  it('refuses a request it will not sign with 400 before anything is kept, and fails closed on an unknown ending', async () => {
    const { request, store, server } = await setup();
    const { host, executor } = server();
    for (const bad of [{ ...request, advert: {} }, { ...request, limits: { ...request.limits, deadlineAt: Date.now() + 10 ** 9 } }, { ...request, limits: { ...request.limits, deadlineAt: 0 } },
      { ...request, consent: undefined }, { ...request, extra: 1 }]) {
      await expect(host.submit('caller-1', { requestId: 'bad', request: bad })).rejects.toMatchObject({ status: 400, code: 'JOB_REQUEST_INVALID' });
    }
    await expect(host.submit('caller-1', { requestId: 'bad', request: { ...request, comparisonPolicy: { ...request.comparisonPolicy, referenceDigest: 'sha256:' + '0'.repeat(64) } } }))
      .rejects.toMatchObject({ status: 400 });
    expect(store.recent('caller-1', 10)).toEqual([]);
    // A deadline already past is refused when the job would be signed.
    await expect(host.submit('caller-1', { requestId: 'late', request: { ...request, limits: { ...request.limits, deadlineAt: Date.now() - 1 } } }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('deadline has passed') });
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion');
    const stored = store.get(submitted.jobId);
    await expect(executor.verifyTerminal(stored.envelope, { status: 'done', result: stored.result, receipt: stored.receipt }, { updates: stored.updates })).resolves.toBe(false);
  });

  it('refuses a cancellation dated before the job, or whose list is empty, reordered, repeated or altered', async () => {
    const { f, request, store, server, responses } = await setup();
    const gate = holdAfterFirst(f);
    const { host, executor } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    await host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    await until(() => responses.filter(message => message.body.status === 'partial').length === 2, 'replay');
    gate.resolve();
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'cancellation');
    const stored = store.get(submitted.jobId), receipt = stored.receipt;
    const ending = receipt => ({ status: 'cancelled', receipt });
    await expect(executor.verifyTerminal(stored.envelope, ending(receipt), { updates: stored.updates })).resolves.toBe(true);
    const [partial] = receipt.updates;
    const altered = { ...receipt.update, body: { ...receipt.update.body, status: 'completed' } };
    for (const updates of [[], [receipt.update, partial], [partial, receipt.update, receipt.update], [receipt.update, ...receipt.updates], [partial, altered]]) {
      await expect(executor.verifyTerminal(stored.envelope, ending({ ...receipt, updates }), { updates: stored.updates })).rejects.toThrow();
    }
    // Earlier than the job by more than the clock skew the policy allows.
    const early = { ...receipt.update, createdAt: new Date(Date.parse(stored.envelope.job.createdAt) - PACK_JOB_POLICY.limits.maxClockSkewMs - 1000).toISOString() };
    const backdated = { update: early, updates: [...receipt.updates.slice(0, -1), early] };
    await expect(executor.verifyTerminal(stored.envelope, ending(backdated), { updates: stored.updates })).rejects.toThrow('outside the job');
  });

  it('withdraws from a provider that restarted and holds the attempt only in its journal', async () => {
    const { f, request, store, server, responses, restartProvider } = await setup();
    const gate = holdAfterFirst(f);
    const { host } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    gate.resolve();
    await restartProvider();
    const before = responses.length;
    await host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'ending from the journal');
    const done = await host.read('caller-1', { jobId: submitted.jobId });
    const answered = responses.slice(before).map(message => [message.body.updateIndex, message.body.status]);
    // The journal held what the old provider kept; the new one replays it and adds only an ending it signs now.
    expect(answered[0]).toEqual([0, 'partial']);
    expect(answered).toEqual([[0, 'partial'], [1, 'cancelled']]);
    expect(f.calls()).toBe(1);
    expect(done.unresolved).toBeUndefined();
  });

  it('settles on the provider\'s signed failure when the provider restarts mid-job: one execution, the failure kept as the receipt', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-provider-restart-'));
    const { f, request, store, server, restartProvider } = await setup('generate', { providerDirectory: directory });
    closers.push(() => fs.rm(directory, { recursive: true, force: true })); // after setup's own closer, which lets go of the files
    const gate = holdAfterFirst(f);
    const { host, executor } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    // The provider stops mid-run (closing it lets its held run end); the one that starts with its folder answers
    // from the journal.
    const restarting = restartProvider();
    gate.resolve();
    await restarting;
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'failed', 'signed failure');
    const done = await host.read('caller-1', { jobId: submitted.jobId });
    expect(done).toMatchObject({ state: 'failed', reason: 'The provider stopped the job' });
    expect(done.unresolved).toBeUndefined();
    const stored = store.get(submitted.jobId);
    expect(stored.receipt.updates.map(update => update.body.status)).toEqual(['partial', 'failed']);
    expect(f.calls()).toBe(1);
    // The receipt is checked offline: it verifies as a failure, not as a cancellation, and only after the kept updates.
    await expect(executor.verifyTerminal(stored.envelope, { status: 'failed', receipt: stored.receipt }, { updates: stored.updates })).resolves.toBe(true);
    await expect(executor.verifyTerminal(stored.envelope, { status: 'cancelled', receipt: stored.receipt }, { updates: stored.updates }).catch(() => false)).resolves.toBe(false);
    await expect(executor.verifyTerminal(stored.envelope, { status: 'failed', receipt: stored.receipt }, { updates: [] }).catch(() => false)).resolves.toBe(false);
    // A failure must replay every kept update; only a cancellation may come alone.
    const alone = { status: 'failed', receipt: { update: stored.receipt.update, updates: [stored.receipt.update] } };
    await expect(executor.verifyTerminal(stored.envelope, alone, { updates: stored.updates }).catch(() => false)).resolves.toBe(false);
  }, 20_000);

  it('ends a journal-only attempt on a later cancellation when the first replay failed to send', async () => {
    const { f, request, store, server, responses, restartProvider, faults } = await setup();
    const gate = holdAfterFirst(f);
    const first = server();
    const submitted = await first.host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(submitted.jobId).updates.length === 1, 'first update');
    first.host.close();
    gate.resolve();
    await restartProvider();
    const { host, executor } = server();
    faults.providerSend = 1;
    const kept = store.get(submitted.jobId);
    const lost = executor.withdraw(kept.envelope, { updates: kept.updates });
    lost.settled.catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 150));
    lost.detach();
    expect(responses.filter(message => message.body.status === 'cancelled')).toHaveLength(0);
    await host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'ending after the retried cancellation');
    expect(responses.filter(message => message.body.status === 'cancelled')).toHaveLength(1);
    expect(f.calls()).toBe(1);
  });

  it('opens one connection to each attempt\'s provider and closes it with the attempt', async () => {
    const { request, server, serverBus, providerIdentity } = await setup();
    const opened = [], closed = [];
    const connect = async ({ providerId, assignment, signal }) => {
      opened.push({ providerId, assignmentId: assignment?.assignmentId, signal: signal instanceof AbortSignal });
      return { bus: serverBus, close: async () => { closed.push(providerId); } };
    };
    const { host } = server({ connect });
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'completed', 'completion');
    await until(() => closed.length === 1, 'connection closed');
    expect(opened).toEqual([{ providerId: providerIdentity.keyId, assignmentId: expect.any(String), signal: true }]);
    expect(closed).toEqual([providerIdentity.keyId]);
  });

  /** `count` partial updates and the completed one, as a real answer sends them: one signed update for each token. */
  function longAnswer(f, count, pace = () => {}) {
    f.alter(events => (async function* () {
      const { eventDigest, ...partial } = events[0], { eventDigest: last, ...completed } = events.at(-1);
      let previousEventDigest = null;
      const chain = async (body, eventIndex) => {
        const event = { ...body, eventIndex, previousEventDigest };
        return { ...event, eventDigest: previousEventDigest = await hashDopplerEvidence(event) };
      };
      for (let index = 0; index < count; index++) { yield await chain(partial, index); await pace(); }
      await f.beforeEnd?.();
      yield await chain(completed, count);
    })());
  }
  const roomy = request => ({ ...request, limits: { ...request.limits, maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 } });

  it('takes a long answer although its job is repeated once the provider goes quiet, and is sent no replay while updates arrive', async () => {
    const { f, request, store, server, responses, errors } = await setup('generate', { limits: { maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 } });
    longAnswer(f, 60);
    f.beforeEnd = () => until(() => responses.length >= 60 * 3, 'both repeats', 4000);
    const { host } = server({ retryMs: 500 });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request: roomy(request) });
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending', 5000);
    expect([store.get(jobId).state, store.get(jobId).reason, errors]).toEqual(['completed', null, []]);
    expect(responses).toHaveLength(60 * 3 + 1);
  }, 20_000);

  it('sends a job once when its answer arrives steadily for longer than the repeat interval', async () => {
    const { f, request, store, server, responses } = await setup('generate', { limits: { maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 } });
    longAnswer(f, 24, () => new Promise(resolve => setTimeout(resolve, 50)));
    const { host } = server({ retryMs: 500 });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request: roomy(request) });
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending', 5000);
    expect(store.get(jobId)).toMatchObject({ state: 'completed' });
    expect(responses).toHaveLength(25);
  }, 20_000);

  it('resumes a long answer after a restart: every kept update arrives at once and is taken', async () => {
    const { f, request, store, server, providerHearsDrop } = await setup('generate', { limits: { maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 },
      policy: { ...PACK_JOB_POLICY, limits: { ...PACK_JOB_POLICY.limits, maxWireBytes: 64 * 1024 } } });
    longAnswer(f, 200);
    const gate = deferred();
    f.beforeEnd = () => gate.promise;
    const first = server();
    const { jobId } = await first.host.submit('caller-1', { requestId: 'r1', request: roomy(request) });
    await until(() => store.get(jobId).updates.length === 200, 'the kept updates');
    first.host.close(); providerHearsDrop();
    // All of them together are far larger than one message may be, which is a limit on each message alone.
    const second = server();
    second.host.start();
    setTimeout(gate.resolve, 50);
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(store.get(jobId)).toMatchObject({ state: 'completed', unresolved: false });
    expect(f.calls()).toBe(1);
  }, 20_000);

  it('keeps an ending larger than a mebibyte: its signed job allowed that much', async () => {
    const { f, request, store, server } = await setup('generate', { limits: { maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 } });
    longAnswer(f, 900);
    const { host } = server();
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request: roomy(request) });
    for (let i = 0; i < 2000 && !['completed', 'failed'].includes(store.get(jobId).state); i++) await new Promise(resolve => setTimeout(resolve, 10));
    expect(store.get(jobId)).toMatchObject({ state: 'completed' });
    expect(JSON.stringify(store.get(jobId).receipt).length).toBeGreaterThan(1024 * 1024);
  }, 30_000);

  /** A connector whose connections the test can drop, as WebRTC reports it: both ends hear nothing more on that one. */
  function droppable({ serverBus, providerHearsDrop }) {
    const opened = [];
    return { opened, connect: async () => {
      const gone = new Set(), heard = new Set();
      let up = true;
      const connection = { drop() { up = false; for (const stop of heard) stop(); for (const listener of gone) listener('dropped'); providerHearsDrop(); } };
      opened.push(connection);
      return { close: async () => {}, bus: {
        send: async message => { if (!up) throw new Error('dropped'); return serverBus.send(message); },
        subscribe(fn) { const stop = serverBus.subscribe(fn); heard.add(stop); return stop; },
        onDisconnect(listener) { gone.add(listener); return () => gone.delete(listener); } } };
    } };
  }

  it('reaches the provider again when a connection drops mid-answer, and takes the rest of the one execution', async () => {
    const { f, request, store, server, serverBus, providerHearsDrop } = await setup();
    const gate = holdAfterFirst(f), { opened, connect } = droppable({ serverBus, providerHearsDrop });
    const { host } = server({ connect });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(jobId).updates.length === 1, 'first update');
    opened[0].drop();
    await until(() => opened.length === 2, 'second connection');
    gate.resolve();
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(store.get(jobId)).toMatchObject({ state: 'completed', unresolved: false });
    expect(store.get(jobId).updates).toHaveLength(2);
    expect(f.calls()).toBe(1);
  });

  it('cancels over a new connection, sending only the cancellation, when the first one dropped', async () => {
    const { f, request, store, server, serverBus, providerHearsDrop, responses } = await setup();
    const gate = holdAfterFirst(f), { opened, connect } = droppable({ serverBus, providerHearsDrop });
    const { host } = server({ connect });
    const { jobId, attemptId } = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(jobId).updates.length === 1, 'first update');
    opened[0].drop();
    await host.cancel('caller-1', { jobId, attemptId });
    // Sent before the drop, so it is never answered here as a job that no computer saw.
    expect(store.get(jobId).state).not.toBe('cancelled');
    setTimeout(gate.resolve, 500);
    await until(() => ['cancelled', 'completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(store.get(jobId)).toMatchObject({ state: 'cancelled', receipt: { update: { body: { status: 'cancelled' } } } });
    expect(responses.filter(message => message.body.status === 'cancelled')).toHaveLength(1);
    expect(f.calls()).toBe(1);
  });

  it('keeps going through many drops as long as each connection brought something new', async () => {
    const { f, request, store, server, serverBus, providerHearsDrop } = await setup();
    const { opened, connect } = droppable({ serverBus, providerHearsDrop }), steps = Array.from({ length: 8 }, deferred);
    let at = 0; longAnswer(f, 8, () => steps[at++].promise);
    const { host } = server({ connect });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
    for (let step = 0; step < 8; step++) {
      await until(() => store.get(jobId).updates.length === step + 1, `update ${step}`);
      const seen = opened.length; opened.at(-1).drop();
      await until(() => opened.length > seen, 'the next connection'); steps[step].resolve();
    }
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(store.get(jobId)).toMatchObject({ state: 'completed', unresolved: false }); expect(opened).toHaveLength(9); expect(f.calls()).toBe(1);
  });

  it('never calls a sent job unsent while it is reconnecting: the cancellation still goes to the provider', async () => {
    const { f, request, store, server, serverBus, providerHearsDrop, responses } = await setup();
    const gate = holdAfterFirst(f), { opened, connect } = droppable({ serverBus, providerHearsDrop }), back = deferred();
    let dialled = 0;
    const { host } = server({ connect: async (...rest) => { if (++dialled > 1) await back.promise; return connect(...rest); } });
    const { jobId, attemptId } = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(jobId).updates.length === 1, 'first update');
    opened[0].drop(); await until(() => dialled === 2, 'the second attempt to connect');
    await host.cancel('caller-1', { jobId, attemptId });
    expect(store.get(jobId).state).not.toBe('cancelled');
    back.resolve(); setTimeout(gate.resolve, 500);
    await until(() => ['cancelled', 'completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(store.get(jobId)).toMatchObject({ state: 'cancelled', receipt: { update: { body: { status: 'cancelled' } } } });
    expect(responses.filter(message => message.body.status === 'cancelled')).toHaveLength(1);
  });

  it('cancels a long answer whose replayed updates arrive before the first one', async () => {
    const { f, request, store, server, serverBus } = await setup('generate', { limits: { maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 } });
    longAnswer(f, 60); const gate = deferred(); f.beforeEnd = () => gate.promise;
    const first = server();
    const { jobId, attemptId } = await first.host.submit('caller-1', { requestId: 'r1', request: roomy(request) });
    await until(() => store.get(jobId).updates.length === 60, 'the kept updates'); first.host.close();
    // The next process hears the replay with its first update last, just before the signed cancellation.
    let held = null, ahead = 0;
    const second = server({ connect: async () => ({ close: async () => {}, bus: { send: message => serverBus.send(message), onDisconnect: () => () => {},
      subscribe: fn => serverBus.subscribe(message => {
        const { updateIndex, status } = message.body ?? {};
        if (updateIndex === 0 && !held) { held = message; return; }
        if (status === 'cancelled' && held) fn(held);
        else if (held) ahead++;
        fn(message);
      }) } }) });
    second.host.start(); await second.host.cancel('caller-1', { jobId, attemptId }); setTimeout(gate.resolve, 200);
    await until(() => ['cancelled', 'completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(ahead).toBeGreaterThan(16);
    expect(store.get(jobId)).toMatchObject({ state: 'cancelled', receipt: { update: { body: { status: 'cancelled' } } } });
  });

  it.each([['more messages than the job may have updates', 40, {}], ['more bytes than its stream may have', 31, { maxStreamBytes: 40000 }]])(
    'stops at a provider that sends %s at once', async (_, copies, limits) => {
      const { f, request, store, server, serverBus, errors } = await setup('generate', { limits }), gate = holdAfterFirst(f);
      const { host } = server({ connect: async () => ({ close: async () => {}, bus: { send: message => serverBus.send(message), onDisconnect: () => () => {},
        subscribe: fn => serverBus.subscribe(message => { for (let i = 0; i < copies; i++) fn(structuredClone(message)); }) } }) });
      const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
      await until(() => store.get(jobId).state !== 'running', 'the stop'); gate.resolve();
      expect(JSON.stringify([store.get(jobId).reason, errors])).toContain('requester inbox limit');
    });

  /** The bytes of a long answer's signed stream, measured on a job of its own. */
  async function streamBytes(count) {
    const { f, request, store, server, responses } = await setup('generate', { limits: { maxStreamBytes: 16 * 1024 * 1024, maxEvents: 4096 } });
    longAnswer(f, count);
    const { jobId } = await server().host.submit('caller-1', { requestId: 'r1', request: roomy(request) });
    await until(() => store.get(jobId).state === 'completed', 'the measured answer');
    // On a busy machine the job may have been repeated; each message counts once.
    return [...new Set(responses.map(message => JSON.stringify(message)))].reduce((sum, message) => sum + Buffer.byteLength(message), 0);
  }

  it('keeps an answer that fills its signed stream limit, repeats included: the ending around it is larger', async () => {
    const used = await streamBytes(60), limits = { maxStreamBytes: used + 500, maxEvents: 64 };
    const { f, request, store, server, responses, errors } = await setup('generate', { limits });
    longAnswer(f, 60);
    f.beforeEnd = () => until(() => responses.length >= 60 * 3, 'both repeats', 4000);
    const { jobId } = await server({ retryMs: 500 }).host.submit('caller-1', { requestId: 'r1', request });
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending', 5000);
    expect([store.get(jobId).state, store.get(jobId).reason, errors]).toEqual(['completed', null, []]);
    expect(responses).toHaveLength(60 * 3 + 1);
    const { result, receipt, endingBytes } = store.get(jobId), size = Buffer.byteLength(JSON.stringify({ status: 'completed', result, receipt }));
    expect(size).toBeGreaterThan(limits.maxStreamBytes); expect(size).toBeLessThanOrEqual(endingBytes);
  }, 20_000);

  it('does not repeat a job while updates that arrived still wait to be checked', async () => {
    const { f, request, serverBus, server, responses } = await setup(); longAnswer(f, 5);
    let sent = 0, before = null;
    const { executor } = server({ connect: async () => ({ close: async () => {}, bus: { subscribe: serverBus.subscribe, onDisconnect: () => () => {},
      send: message => { sent++; return serverBus.send(message); } } }) });
    const { envelope } = await executor.prepare({ request });
    const { settled } = executor.dispatch(envelope, { onUpdate: async () => {
      // From here on everything has arrived, and only checking it takes longer than the repeat interval.
      if (before === null) { await until(() => responses.length >= 6, 'the whole answer'); before = sent; }
      await new Promise(resolve => setTimeout(resolve, 160));
    } });
    expect(await settled).toMatchObject({ status: 'completed' }); expect(before).toBeGreaterThan(0); expect(sent).toBe(before);
  }, 20_000);

  it('counts a redial that fails as one more lost connection, waits between tries, and goes on with the first that opens', async () => {
    const { f, request, store, server, serverBus, providerHearsDrop } = await setup();
    const gate = holdAfterFirst(f), { opened, connect } = droppable({ serverBus, providerHearsDrop }), dialled = [];
    const { host } = server({ connect: async (...rest) => { dialled.push(Date.now()); if ([2, 3].includes(dialled.length)) throw new Error('no route'); return connect(...rest); } });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(jobId).updates.length === 1, 'first update'); opened[0].drop();
    await until(() => dialled.length === 4, 'the fourth dial'); gate.resolve();
    await until(() => ['completed', 'failed'].includes(store.get(jobId).state), 'ending');
    expect(store.get(jobId)).toMatchObject({ state: 'completed' }); expect(f.calls()).toBe(1);
    expect(dialled[2] - dialled[1]).toBeGreaterThanOrEqual(95); expect(dialled[3] - dialled[2]).toBeGreaterThanOrEqual(95);
  });

  it('ends a job whose first connection does not open, without another try: it was never sent', async () => {
    const { request, store, server } = await setup(); let dialled = 0;
    const { host } = server({ connect: async () => { dialled++; throw new Error('no route'); } });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(jobId).state === 'failed', 'ending'); expect(store.get(jobId).reason).toBe('no route'); expect(dialled).toBe(1);
  });

  it.each([1, 2, 3])('stops after maxDeliveries (%i) connections in a row that brought nothing new, before or after the first update', async maxDeliveries => {
    for (const first of [false, true]) {
      const { f, request, store, server, serverBus, providerHearsDrop } = await setup();
      const gate = holdAfterFirst(f), { opened, connect } = droppable({ serverBus, providerHearsDrop });
      const { host } = server({ maxDeliveries, connect: async (...rest) => {
        const next = await connect(...rest), number = opened.length, drop = opened.at(-1).drop;
        // Deaf connections: they carry nothing from the provider and drop once the job was sent on them.
        if (first && number === 1) return next;
        return { ...next, bus: { ...next.bus, subscribe: () => () => {}, send: async () => { setTimeout(drop, 5); } } };
      } });
      const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
      if (first) { await until(() => store.get(jobId).updates.length === 1, 'first update'); opened[0].drop(); }
      await until(() => store.get(jobId).state === 'failed', 'the end'); gate.resolve();
      expect(store.get(jobId)).toMatchObject({ unresolved: true }); expect(opened).toHaveLength(maxDeliveries + (first ? 1 : 0));
    }
  });

  it('gives up on a provider whose connections keep dropping without a new update', async () => {
    const { f, request, store, server, serverBus, providerHearsDrop } = await setup();
    const gate = holdAfterFirst(f), { opened, connect } = droppable({ serverBus, providerHearsDrop });
    const { host } = server({ connect });
    const { jobId } = await host.submit('caller-1', { requestId: 'r1', request });
    await until(() => store.get(jobId).updates.length === 1, 'first update');
    for (let i = 0; i < 20 && store.get(jobId).state === 'running'; i++) { const seen = opened.length; opened.at(-1).drop();
      await until(() => opened.length > seen || store.get(jobId).state !== 'running', 'the next connection'); await new Promise(resolve => setTimeout(resolve, 20)); }
    gate.resolve();
    expect(store.get(jobId)).toMatchObject({ state: 'failed', unresolved: true });
    expect(opened.length).toBeLessThan(6);
    expect(f.calls()).toBe(1);
  });

  it('refuses an executor given both a bus and a connector, or neither', async () => {
    const { serverBus, serverIdentity, f, registry } = await setup();
    expect(() => createPackJobExecutor({ identity: serverIdentity, bus: serverBus, connect: async () => ({}), models: [f.model], registry }))
      .toThrow('a message bus or a provider connector is required, not both');
    expect(() => createPackJobExecutor({ identity: serverIdentity, models: [f.model], registry })).toThrow('not both');
  });

  it('cancels here a fresh job cancelled while its connection opens: nothing is sent and nothing runs', async () => {
    const { f, request, server, serverBus, responses } = await setup();
    let open;
    const opened = new Promise(resolve => { open = resolve; });
    let entered;
    const connecting = new Promise(resolve => { entered = resolve; });
    const { host } = server({ connect: async () => { entered(); await opened; return { bus: serverBus, close: async () => {} }; } });
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await connecting;
    await host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    const read = await host.read('caller-1', { jobId: submitted.jobId });
    expect(read.state).toBe('cancelled');
    expect(read.unresolved).not.toBe(true);
    open();
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(responses).toHaveLength(0);
    expect(f.calls()).toBe(0);
  });

  it('cancels here a fresh job cancelled before its requester delivers it on the shared bus', async () => {
    const { f, request, server, responses } = await setup();
    const { host } = server();
    const submitted = await host.submit('caller-1', { requestId: 'r1', request });
    await host.cancel('caller-1', { jobId: submitted.jobId, attemptId: submitted.attemptId });
    await until(async () => ['cancelled', 'cancelling'].includes((await host.read('caller-1', { jobId: submitted.jobId })).state), 'cancel');
    await until(async () => (await host.read('caller-1', { jobId: submitted.jobId })).state === 'cancelled', 'ending', );
    // Either it never left (nothing ran) or it had, and the provider's signed cancellation ended it.
    expect(f.calls() === 0 ? responses.length : responses.at(-1).body.status).toBe(f.calls() === 0 ? 0 : 'cancelled');
  });

  it('settles a detached attempt as detached, not as a lost connection', async () => {
    const { f, request, server, serverBus } = await setup();
    const gate = holdAfterFirst(f);
    closers.unshift(() => gate.resolve());
    let closed = 0;
    const { executor } = server({ connect: async () => ({ bus: serverBus, close: async () => { closed++; } }) });
    const prepared = await executor.prepare({ request: executor.validate(request) });
    const updates = [];
    const handle = executor.dispatch(prepared.envelope, { onUpdate: update => updates.push(update) });
    await until(() => updates.length === 1, 'first update');
    handle.detach();
    await expect(handle.settled).rejects.toMatchObject({ code: 'PACK_DETACHED' });
    await until(() => closed === 1, 'connection closed');
  });
});
