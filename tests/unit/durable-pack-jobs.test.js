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
import { createPackPeerProvider } from '../../shared/pool/peer-pack-provider.js';
import { operationFixture, operationCapabilities, operationResources, packPeerIdentity } from '../fixtures/peer-pack-operation.js';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const until = async (check, label = 'condition') => {
  for (let i = 0; i < 1000; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 3)); }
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
async function setup(name = 'generate', { providerDirectory = null } = {}) {
  const registry = createPackOperationRegistry();
  const f = await operationFixture(name, registry);
  const openState = () => openPackProviderState({ directory: providerDirectory });
  const providerIdentity = providerDirectory ? (await openState()).identity : await packPeerIdentity(), serverIdentity = await packPeerIdentity();
  const toServer = new Set(), toProvider = new Set(), errors = [];
  const responses = [];
  const serverBus = { subscribe(fn) { toServer.add(fn); return () => toServer.delete(fn); },
    async send(message) { for (const fn of toProvider) fn(structuredClone(message)); } };
  const faults = { providerSend: 0 };
  const providerBus = { subscribe(fn) { toProvider.add(fn); return () => toProvider.delete(fn); },
    async send(message) { if (faults.providerSend > 0) { faults.providerSend--; throw new Error('transport down'); } responses.push(message); for (const fn of toServer) fn(structuredClone(message)); } };
  const memory = memoryJournal();
  const startProvider = async () => createPackPeerProvider({ identity: providerIdentity, bus: providerBus, models: [f.model], executor: f.executor,
    registry, journal: providerDirectory ? (await openState()).journal : memory, authorize: () => true, onError: error => errors.push(`provider: ${error.message}`) });
  const providers = [await startProvider()];
  const provider = providers[0];
  const limits = { maxInputBytes: 10000, maxOutputBytes: 10000, maxStreamBytes: 200000, maxEvents: 32, maxJobMs: 30000 };
  const advert = await provider.createAdvert({ limits, capabilities: await operationCapabilities(f.model), expiresAt: Date.now() + 30000 });
  const request = { advert, model: f.model, input: f.input, options: f.options, limits: { ...limits, deadlineAt: Date.now() + 30000 },
    consent: { schema: 'reploid.peer.public_operation_consent/v1', publicInput: true, providerIds: [providerIdentity.keyId] },
    comparisonPolicy: f.policy, reference: f.output, resources: operationResources };
  const store = await openJobStore(':memory:');
  const hosts = [];
  /** A server process: its own executor and host over the one store and bus, as after a restart. */
  const server = ({ connect = null } = {}) => {
    const executor = createPackJobExecutor({ identity: serverIdentity, ...(connect ? { connect } : { bus: serverBus }), models: [f.model], registry,
      retryMs: 100, onError: error => errors.push(`requester: ${error.message}`) });
    const host = createDurableJobs({ store, executor, onError: error => errors.push(`host: ${error.message}`) });
    hosts.push(host);
    return { host, executor };
  };
  closers.push(async () => { for (const host of hosts) host.close(); for (const each of providers) await each.close(); store.close(); });
  /** The provider process restarts: the old one stops, a new one with the same key and journal holds nothing in memory. */
  const restartProvider = async () => { await providers.at(-1).close(); const next = await startProvider(); providers.push(next); return next; };
  return { f, registry, provider, request, store, server, responses, errors, serverIdentity, restartProvider, faults, serverBus, providerIdentity };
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
    closers.push(() => fs.rm(directory, { recursive: true, force: true }));
    const { f, request, store, server, restartProvider } = await setup('generate', { providerDirectory: directory });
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
