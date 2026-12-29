// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OPEN_BYTES, openJobStore } from '../../server/jobs/job-store.js';
import { JOB_LIMITS, createDurableJobs } from '../../server/jobs/durable-jobs.js';

const opened = [];
afterEach(async () => { for (const close of opened.splice(0)) await close(); });

async function storeFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-jobs-'));
  opened.push(() => fs.rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'jobs.sqlite');
}
async function open(file, options) {
  const store = await openJobStore(file, options);
  opened.unshift(() => store.close());
  return store;
}

/** A signed-job executor that records what it would send and lets the test settle each handle. */
function executor({ requesterId = 'key-a', clock } = {}) {
  const sent = [], handles = [];
  let jobs = 0;
  const handle = (kind, envelope, { onUpdate }) => {
    let settle, fail;
    const settled = new Promise((resolve, reject) => { settle = resolve; fail = reject; });
    const entry = { kind, envelope, onUpdate, settle, fail, detached: false, cancelled: false };
    sent.push([kind, envelope.jobHash]);
    handles.push(entry);
    return { settled, detach() { entry.detached = true; fail(Object.assign(Error('detached'), { code: 'DETACHED' })); },
      cancel() { entry.cancelled = true; sent.push(['cancel', envelope.jobHash]); } };
  };
  return { sent, handles, port: {
    requesterId,
    validate(request) { if (!request?.text) throw Object.assign(Error('text required'), { status: 400 }); return { text: request.text }; },
    async prepare({ request }) {
      jobs++;
      const jobHash = `hash-${jobs}`;
      return { jobId: `job-${jobs}`, attemptId: `attempt-${jobs}`, expiresAt: clock.now + 60_000, jobHash, providerId: 'peer-b',
        envelope: { jobHash, signedBy: requesterId, request } };
    },
    dispatch: (envelope, hooks) => handle('job', envelope, hooks),
    withdraw: (envelope, hooks) => handle('withdraw', envelope, hooks),
    // A signed ending names the job and the exact update hashes it covers.
    async verifyTerminal(envelope, end, { updates }) {
      return end.receipt?.jobHash === envelope.jobHash && JSON.stringify(end.receipt.updates ?? []) === JSON.stringify(updates);
    }
  } };
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('durable jobs on the Node server', () => {
  it('commits or withdraws every slot together and resumes only the requested jobs', async () => {
    const clock = { now: 1000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const rows = await Promise.all(['a', 'b', 'c'].map(async requestId => ({
      subject: 'checks', requestId, digest: requestId, requesterId: ex.port.requesterId, createdAt: clock.now,
      ...await ex.port.prepare({ request: { text: requestId } })
    })));
    expect(() => store.insertBatch(rows, { maxRecords: 2 })).toThrow('Insufficient space');
    expect(store.unsettled()).toEqual([]);
    store.insertBatch(rows);
    store.insertBatch(rows);
    expect(() => store.insertBatch([{ ...rows[0], jobHash: 'other' }])).toThrow('Conflicting');
    jobs.start({ jobIds: new Set([rows[0].jobId]) });
    expect(() => store.withdrawBatch('checks', [rows[0], { ...rows[1], attemptId: 'stale' }])).toThrow('Stale');
    expect(store.get(rows[0].jobId).state).toBe('running');
    store.withdrawBatch('checks', rows.slice(0, 2));
    jobs.start({ jobIds: new Set(rows.slice(0, 2).map(row => row.jobId)) });
    expect(rows.map(row => store.get(row.jobId).state)).toEqual(['cancelling', 'cancelled', 'accepted']);
    expect(ex.sent).toEqual([['job', 'hash-1'], ['cancel', 'hash-1']]);
    jobs.close();
  });

  it('writes the job as possibly sent before sending it, and the same request returns the same job', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    let stateAtSend = null;
    const dispatch = ex.port.dispatch;
    ex.port.dispatch = (envelope, hooks) => { stateAtSend = store.get('job-1'); return dispatch(envelope, hooks); };
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const first = await jobs.submit('ann', { requestId: 'r1', request: { text: 'pack this' } });
    expect(stateAtSend).toMatchObject({ state: 'running', sent: true });
    expect(first).toMatchObject({ jobId: 'job-1', attemptId: 'attempt-1', state: 'running', expiresAt: 61_000 });
    expect(first).not.toHaveProperty('envelope');
    expect(await jobs.submit('ann', { requestId: 'r1', request: { text: 'pack this' } })).toMatchObject({ jobId: 'job-1' });
    await expect(jobs.submit('ann', { requestId: 'r1', request: { text: 'other' } })).rejects.toMatchObject({ status: 409, code: 'JOB_REQUEST_CONFLICT' });
    expect(ex.sent).toEqual([['job', 'hash-1']]);
  });

  it('answers another caller\'s job as an unknown one, and lists only the caller\'s own', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const { jobId, attemptId } = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    const unknown = { status: 404, code: 'JOB_UNKNOWN' };
    await expect(jobs.read('bob', { jobId })).rejects.toMatchObject(unknown);
    await expect(jobs.read('bob', { jobId: 'job-404' })).rejects.toMatchObject(unknown);
    await expect(jobs.cancel('bob', { jobId, attemptId })).rejects.toMatchObject(unknown);
    await expect(jobs.read('bob', { jobId: 7 })).rejects.toMatchObject({ status: 400 });
    expect((await jobs.read('bob')).jobs).toEqual([]);
    expect((await jobs.read('ann')).jobs.map(job => job.jobId)).toEqual([jobId]);
  });

  it('keeps a verified result and its receipt, refuses one that does not verify, and the first ending wins', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const good = await jobs.submit('ann', { requestId: 'good', request: { text: 'a' } });
    const bad = await jobs.submit('ann', { requestId: 'bad', request: { text: 'b' } });
    ex.handles[0].settle({ status: 'completed', result: { text: 'done' }, receipt: { jobHash: 'hash-1' } });
    ex.handles[1].settle({ status: 'completed', result: { text: 'forged' }, receipt: { jobHash: 'hash-other' } });
    const huge = await jobs.submit('ann', { requestId: 'huge', request: { text: 'c' } });
    ex.handles[2].settle({ status: 'completed', result: { text: 'x'.repeat(JOB_LIMITS.endingBytes) }, receipt: { jobHash: 'hash-3' } });
    await tick(); await tick();
    expect(await jobs.read('ann', good)).toMatchObject({ state: 'completed', result: { text: 'done' }, receipt: { jobHash: 'hash-1' } });
    expect(await jobs.read('ann', bad)).toMatchObject({ state: 'failed', reason: 'The ending did not verify', unresolved: true });
    expect(await jobs.read('ann', huge)).toMatchObject({ state: 'failed', reason: 'The ending is larger than this server kept room for', unresolved: true });
    expect(await jobs.read('ann', bad)).not.toHaveProperty('result');
    const ended = await jobs.read('ann', good);
    expect(await jobs.cancel('ann', good)).toEqual(ended);
    expect(ex.sent.filter(([kind]) => kind === 'cancel')).toEqual([]);
  });

  it('keeps each update once, and fails a job whose provider rewrites or skips one', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const one = await jobs.submit('ann', { requestId: 'one', request: { text: 'a' } });
    const two = await jobs.submit('ann', { requestId: 'two', request: { text: 'b' } });
    const three = await jobs.submit('ann', { requestId: 'three', request: { text: 'c' } });
    const [a, b, c] = ex.handles;
    a.onUpdate({ index: 0, hash: 'u0', progress: { step: 1 } });
    a.onUpdate({ index: 0, hash: 'u0', progress: { step: 1 } });
    a.onUpdate({ index: 1, hash: 'u1', progress: { step: 2 } });
    expect(store.get(one.jobId).updates).toEqual(['u0', 'u1']);
    expect(await jobs.read('ann', one)).toMatchObject({ state: 'running', progress: { step: 2 }, revision: 3 });
    b.onUpdate({ index: 0, hash: 'u0' }); b.onUpdate({ index: 0, hash: 'changed' });
    c.onUpdate({ index: 1, hash: 'u1' });
    expect(await jobs.read('ann', two)).toMatchObject({ state: 'failed', reason: 'The provider sent a conflicting update', unresolved: true });
    expect(await jobs.read('ann', three)).toMatchObject({ state: 'failed', reason: 'The provider skipped an update' });
    expect([b.detached, c.detached]).toEqual([true, true]);
  });

  it('withdraws nothing on an orderly stop, and resumes the same signed bytes once after a restart', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const job = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    ex.handles[0].onUpdate({ index: 0, hash: 'u0' });
    jobs.close(); store.close();
    expect(ex.handles[0].detached).toBe(true);
    expect(ex.sent).toEqual([['job', 'hash-1']]);

    const reopened = await open(file), after = executor({ clock });
    const again = createDurableJobs({ store: reopened, executor: after.port, now: () => clock.now });
    again.start();
    expect(after.sent).toEqual([['job', 'hash-1']]);
    expect(after.handles[0].envelope).toEqual(ex.handles[0].envelope);
    after.handles[0].onUpdate({ index: 0, hash: 'u0' });
    after.handles[0].settle({ status: 'completed', result: { text: 'done' }, receipt: { jobHash: 'hash-1', updates: ['u0'] } });
    await tick(); await tick();
    expect(await again.read('ann', job)).toMatchObject({ state: 'completed', attemptId: job.attemptId, receipt: { jobHash: 'hash-1' } });
    expect(reopened.get(job.jobId).updates).toEqual(['u0']);
    expect(reopened.recent('ann', 10)).toHaveLength(1);
  });

  it('treats a stop between recording and sending as possibly sent, and an unsent job as never sent', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const prepared = await ex.port.prepare({ request: { text: 'a' } });
    const base = { ...prepared, subject: 'ann', digest: 'd', requesterId: 'key-a', createdAt: clock.now };
    const sentJob = store.insert({ ...base, requestId: 'sent' }).job;
    store.update(sentJob.jobId, sentJob.revision, { state: 'running', sent: true });
    const second = await ex.port.prepare({ request: { text: 'b' } });
    const unsent = store.insert({ ...second, subject: 'ann', digest: 'e', requesterId: 'key-a', createdAt: clock.now, requestId: 'unsent' }).job;
    store.close();

    const reopened = await open(file), after = executor({ clock });
    const jobs = createDurableJobs({ store: reopened, executor: after.port, now: () => clock.now });
    expect(await jobs.cancel('ann', { jobId: unsent.jobId, attemptId: unsent.attemptId })).toMatchObject({ state: 'cancelled' });
    jobs.start();
    expect(after.sent).toEqual([['job', 'hash-1']]);
    expect(reopened.get(sentJob.jobId)).toMatchObject({ state: 'running', sent: true, envelope: sentJob.envelope, expiresAt: sentJob.expiresAt });
  });

  it('writes a cancellation before sending it, refuses a stale attempt, and after a restart sends only the cancellation', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const job = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    await expect(jobs.cancel('ann', { jobId: job.jobId, attemptId: 'attempt-old' })).rejects.toMatchObject({ status: 409, code: 'JOB_ATTEMPT_STALE' });
    let stateAtCancel = null;
    const handleCancel = ex.handles[0];
    const original = handleCancel.cancelled;
    expect(original).toBe(false);
    const cancelling = await jobs.cancel('ann', job);
    stateAtCancel = store.get(job.jobId).state;
    expect(cancelling).toMatchObject({ state: 'cancelling' });
    expect(stateAtCancel).toBe('cancelling');
    expect(await jobs.cancel('ann', job)).toMatchObject({ state: 'cancelling' });
    expect(ex.sent).toEqual([['job', 'hash-1'], ['cancel', 'hash-1']]);
    jobs.close(); store.close();

    const reopened = await open(file), after = executor({ clock });
    const again = createDurableJobs({ store: reopened, executor: after.port, now: () => clock.now });
    again.start();
    expect(after.sent).toEqual([['withdraw', 'hash-1']]);
    after.handles[0].settle({ status: 'cancelled', receipt: { jobHash: 'hash-1' } });
    await tick(); await tick();
    expect(await again.read('ann', job)).toMatchObject({ state: 'cancelled' });
    expect(await again.read('ann', job)).not.toHaveProperty('unresolved');
  });

  it('sends nothing for a job past its deadline, says it may have run, and keeps an ended job readable after it', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const done = await jobs.submit('ann', { requestId: 'done', request: { text: 'a' } });
    const open1 = await jobs.submit('ann', { requestId: 'open', request: { text: 'b' } });
    ex.handles[0].settle({ status: 'completed', result: { text: 'kept' }, receipt: { jobHash: 'hash-1' } });
    await tick(); await tick();
    jobs.close(); store.close();

    clock.now += 120_000;
    const reopened = await open(file), after = executor({ clock });
    const again = createDurableJobs({ store: reopened, executor: after.port, now: () => clock.now });
    again.start();
    expect(after.sent).toEqual([]);
    expect(await again.read('ann', open1)).toMatchObject({ state: 'expired', unresolved: true });
    expect(await again.read('ann', done)).toMatchObject({ state: 'completed', result: { text: 'kept' }, receipt: { jobHash: 'hash-1' } });
  });

  it('does not resume a job signed with a key this server no longer holds', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const job = await createDurableJobs({ store, executor: ex.port, now: () => clock.now }).submit('ann', { requestId: 'r1', request: { text: 'a' } });
    store.close();
    const reopened = await open(file), other = executor({ clock, requesterId: 'key-b' });
    const jobs = createDurableJobs({ store: reopened, executor: other.port, now: () => clock.now });
    jobs.start();
    expect(other.sent).toEqual([]);
    expect(await jobs.read('ann', job)).toMatchObject({ state: 'interrupted', unresolved: true });
  });

  it('keeps the store to its owner and fails closed on a full job allowance', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now, maxUnsettledPerSubject: 1 });
    await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    await expect(jobs.submit('ann', { requestId: 'r2', request: { text: 'b' } })).rejects.toMatchObject({ status: 429 });
    await expect(jobs.submit('ann', { requestId: 'bad id', request: { text: 'b' } })).rejects.toMatchObject({ status: 400 });
    await expect(jobs.submit('bob', { requestId: 'r1', request: {} })).rejects.toMatchObject({ status: 400 });
    await expect(openJobStore('relative.sqlite')).rejects.toThrow(/private job database path/);
  });
it('holds the caller to its allowance when jobs arrive together, and identical ones become one job', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now, maxUnsettledPerSubject: 1 });
    const outcomes = await Promise.allSettled([jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } }),
      jobs.submit('ann', { requestId: 'r2', request: { text: 'b' } })]);
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(outcomes.find(outcome => outcome.status === 'rejected').reason).toMatchObject({ status: 429, code: 'JOB_LIMIT' });
    expect(ex.sent).toHaveLength(1);
    const same = await Promise.all([jobs.submit('bob', { requestId: 'r1', request: { text: 'c' } }),
      jobs.submit('bob', { requestId: 'r1', request: { text: 'c' } })]);
    expect(same[0].jobId).toBe(same[1].jobId);
    expect(ex.sent).toHaveLength(2);
  });

  it('keeps to the deadline before every send and at every update and ending', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const prepare = ex.port.prepare;
    let late = true;
    ex.port.prepare = async input => { const prepared = await prepare(input); if (late) clock.now = prepared.expiresAt + 1; return prepared; };
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const unsent = await jobs.submit('ann', { requestId: 'late', request: { text: 'a' } });
    expect(unsent).toMatchObject({ state: 'expired' });
    expect(unsent).not.toHaveProperty('unresolved');
    expect(ex.sent).toEqual([]);

    late = false;
    const sent = await jobs.submit('ann', { requestId: 'sent', request: { text: 'b' } });
    const completing = await jobs.submit('ann', { requestId: 'completing', request: { text: 'c' } });
    clock.now = sent.expiresAt + 1;
    expect(await jobs.cancel('ann', sent)).toMatchObject({ state: 'expired', unresolved: true });
    ex.handles[1].settle({ status: 'completed', result: { text: 'late' }, receipt: { jobHash: 'hash-3', updates: [] } });
    ex.handles[0].settle({ status: 'completed', result: { text: 'late' }, receipt: { jobHash: 'hash-2', updates: [] } });
    await tick(); await tick();
    expect(await jobs.read('ann', completing)).toMatchObject({ state: 'expired', unresolved: true });
    expect(await jobs.read('ann', sent)).toMatchObject({ state: 'expired', unresolved: true });
    expect(await jobs.read('ann', sent)).not.toHaveProperty('result');
    expect(ex.sent.filter(([kind]) => kind !== 'job')).toEqual([]);
  });

  it('writes nothing from a host that closed, even when its checks finish after a new host started', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    let release;
    ex.port.verifyTerminal = () => new Promise(resolve => { release = resolve; });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const job = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    ex.handles[0].onUpdate({ index: 0, hash: 'u0' });
    ex.handles[0].settle({ status: 'completed', result: { text: 'old' }, receipt: { jobHash: 'hash-1', updates: ['u0'] } });
    await tick();
    jobs.close();
    const fresh = executor({ clock });
    const again = createDurableJobs({ store, executor: fresh.port, now: () => clock.now });
    again.start();
    release(true);
    ex.handles[0].onUpdate({ index: 0, hash: 'conflicting' });
    await tick(); await tick();
    expect(await again.read('ann', job)).toMatchObject({ state: 'running' });
    await expect(jobs.read('ann', job)).rejects.toMatchObject({ status: 503, code: 'JOB_HOST_CLOSED' });
    await expect(jobs.cancel('ann', job)).rejects.toMatchObject({ status: 503 });
    expect(ex.sent).toEqual([['job', 'hash-1']]);

    let signed;
    fresh.port.prepare = input => new Promise(resolve => { signed = () => resolve(ex.port.prepare(input)); });
    const pending = again.submit('ann', { requestId: 'r2', request: { text: 'b' } });
    await tick();
    again.close();
    signed();
    await expect(pending).rejects.toMatchObject({ status: 503 });
    expect(store.byRequest('ann', 'r2')).toBeNull();
  });

  it('ends a job its executor could not send, and still resumes the others', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const first = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    const second = await jobs.submit('ann', { requestId: 'r2', request: { text: 'b' } });
    jobs.close(); store.close();
    const reopened = await open(file), after = executor({ clock }), errors = [];
    const dispatch = after.port.dispatch;
    after.port.dispatch = (envelope, hooks) => { if (envelope.jobHash === 'hash-1') throw Error('no route'); return dispatch(envelope, hooks); };
    const again = createDurableJobs({ store: reopened, executor: after.port, now: () => clock.now, onError: error => errors.push(error.message) });
    again.start();
    expect(await again.read('ann', first)).toMatchObject({ state: 'failed', reason: 'no route', unresolved: true });
    expect(await again.read('ann', second)).toMatchObject({ state: 'running' });
    expect(after.sent).toEqual([['job', 'hash-2']]);
    expect(errors).toEqual(['no route']);
  });

  it('accepts an ending only when it covers exactly the updates kept, cancellation included', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock });
    const store = await openJobStore(file);
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const short = await jobs.submit('ann', { requestId: 'short', request: { text: 'a' } });
    const bare = await jobs.submit('ann', { requestId: 'bare', request: { text: 'b' } });
    ex.handles[0].onUpdate({ index: 0, hash: 'h0' }); ex.handles[0].onUpdate({ index: 1, hash: 'h1' });
    jobs.close(); store.close();
    const reopened = await open(file), after = executor({ clock });
    const again = createDurableJobs({ store: reopened, executor: after.port, now: () => clock.now });
    again.start();
    after.handles[0].onUpdate({ index: 0, hash: 'h0' });
    after.handles[0].settle({ status: 'completed', result: { text: 'x' }, receipt: { jobHash: 'hash-1', updates: ['h0'] } });
    after.handles[1].settle({ status: 'cancelled' });
    await tick(); await tick();
    expect(await again.read('ann', short)).toMatchObject({ state: 'failed', reason: 'The ending did not verify', unresolved: true });
    expect(await again.read('ann', bare)).toMatchObject({ state: 'failed', unresolved: true });
  });

  it('takes a job only while there is room for its ending, and gives back what the ending did not use', async () => {
    const clock = { now: 1_000 }, store = await openJobStore(await storeFile(), { maxBytes: 2 * (OPEN_BYTES + 4_000) + 2_000 }), ex = executor({ clock });
    opened.unshift(() => store.close());
    const port = { ...ex.port, prepare: async input => ({ ...await ex.port.prepare(input), endingBytes: 4_000 }) };
    const jobs = createDurableJobs({ store, executor: port, now: () => clock.now, retentionMs: 1_000 });
    const submit = requestId => jobs.submit('ann', { requestId, request: { text: 'a' } }), full = { status: 507, code: 'JOB_LIMIT' };
    const [first, second] = [await submit('r1'), await submit('r2')];
    await expect(submit('r3')).rejects.toMatchObject(full);
    ex.handles[0].settle({ status: 'completed', result: { text: 'short' }, receipt: { jobHash: 'hash-1' } }); await tick(); await tick();
    expect(await jobs.read('ann', first)).toMatchObject({ state: 'completed' });
    const third = await submit('r4'); await expect(submit('r5')).rejects.toMatchObject(full);
    // A larger ending than the job kept room for is refused aloud; one within it is kept, and then takes its real size.
    ex.handles[1].settle({ status: 'completed', result: { text: 'x'.repeat(4_000) }, receipt: { jobHash: 'hash-2' } });
    ex.handles[2].settle({ status: 'completed', result: { text: 'x'.repeat(3_900) }, receipt: { jobHash: ex.sent[2][1] } }); await tick(); await tick();
    expect(await jobs.read('ann', second)).toMatchObject({ state: 'failed', reason: 'The ending is larger than this server kept room for', unresolved: true });
    expect(await jobs.read('ann', third)).toMatchObject({ state: 'completed' });
    await submit('r6'); await expect(submit('r7')).rejects.toMatchObject(full);
    // Ended jobs past their retention make room, as for the number of jobs.
    clock.now = third.expiresAt + 2_000;
    await submit('r8'); expect(store.get(third.jobId)).toBeNull();
  });

  it('counts everything an open job may still write before it takes the job, in a batch and after a restart too', async () => {
    // The longest a job's kept updates, progress and reason can get.
    const updates = Array.from({ length: JOB_LIMITS.updates }, (_, index) => String(index).padEnd(256, '"'));
    const longest = { updates, progress: 'x'.repeat(JOB_LIMITS.progressBytes - 2), reason: 'x'.repeat(512) };
    expect(Buffer.byteLength(JSON.stringify(longest.updates)) + JOB_LIMITS.progressBytes + 512).toBeLessThanOrEqual(OPEN_BYTES);
    const clock = { now: 1_000 }, ex = executor({ clock }), file = await storeFile();
    const make = async requestId => ({ subject: 'ann', requestId, digest: 'd', requesterId: 'key-a', createdAt: 1, endingBytes: 1_000, ...await ex.port.prepare({ request: { text: 'a' } }) });
    const [one, two] = [await make('r1'), await make('r2')], each = Buffer.byteLength(JSON.stringify(one.envelope)) + 1_000 + OPEN_BYTES;
    const short = await open(await storeFile(), { maxBytes: each - 1 }); expect(short.insert(one)).toEqual({ created: false, limited: 'store' });
    const batch = await open(await storeFile(), { maxBytes: 2 * each - 1 });
    expect(() => batch.insertBatch([one, two])).toThrow('Insufficient space'); expect(batch.unsettled()).toEqual([]);
    const store = await openJobStore(file, { maxBytes: 2 * each - 1 }); expect(store.insert(one)).toMatchObject({ created: true });
    store.update(one.jobId, 0, { state: 'running', ...longest }); expect(store.insert(two)).toEqual({ created: false, limited: 'store' }); store.close();
    const again = await open(file, { maxBytes: 2 * each - 1 }); expect(again.insert(two)).toEqual({ created: false, limited: 'store' });
    // Ended, it takes what it holds.
    again.update(one.jobId, 1, { state: 'failed', updates: [], progress: null, reason: null }); expect(again.insert(two)).toMatchObject({ created: true });
  });

  it('lists jobs without their evidence or a large result, and reads them whole one by one', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now }), sizes = { small: 10, large: 70_000 }, ids = {};
    for (const [index, name] of Object.keys(sizes).entries()) {
      ids[name] = await jobs.submit('ann', { requestId: name, request: { text: name } });
      ex.handles[index].onUpdate({ index: 0, hash: 'h0' });
      ex.handles[index].settle({ status: 'completed', result: { text: 'x'.repeat(sizes[name]) }, receipt: { jobHash: ex.sent[index][1], updates: ['h0'] } });
    }
    await tick(); await tick();
    const listed = Object.fromEntries((await jobs.read('ann')).jobs.map(job => [job.jobId, job]));
    expect(listed[ids.small.jobId]).toMatchObject({ state: 'completed', result: { text: 'x'.repeat(10) } });
    expect(listed[ids.large.jobId]).toMatchObject({ state: 'completed' }); expect(listed[ids.large.jobId]).not.toHaveProperty('result');
    for (const job of Object.values(listed)) expect(job).not.toHaveProperty('receipt');
    expect(store.summaries('ann', 5).every(job => job.envelope === null && job.updates === null && job.receipt === null)).toBe(true);
    const whole = await jobs.read('ann', ids.large); expect(whole.result.text).toHaveLength(70_000); expect(whole.receipt.updates).toEqual(['h0']);
  });

  it('opens a store of an earlier version and goes on with its jobs', async () => {
    const clock = { now: 1_000 }, file = await storeFile(), ex = executor({ clock }), before = await openJobStore(file);
    before.insert({ subject: 'ann', requestId: 'old', digest: 'd', requesterId: 'key-a', createdAt: 1, ...await ex.port.prepare({ request: { text: 'a' } }) }); before.close();
    const { DatabaseSync } = await import('node:sqlite'), raw = new DatabaseSync(file); raw.exec('ALTER TABLE durable_job DROP COLUMN ending_bytes'); raw.close();
    for (let round = 0; round < 2; round++) { const again = await openJobStore(file); expect(again.get('job-1')).toMatchObject({ state: 'accepted', endingBytes: JOB_LIMITS.endingBytes }); again.close(); }
  });

  it('keeps a bounded number of jobs, making room from ended ones past their retention', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now, maxRecords: 1, retentionMs: 1_000 });
    const first = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    await expect(jobs.submit('bob', { requestId: 'r1', request: { text: 'b' } })).rejects.toMatchObject({ status: 507, code: 'JOB_LIMIT' });
    await jobs.cancel('ann', first);
    ex.handles[0].settle({ status: 'cancelled', receipt: { jobHash: 'hash-1' } });
    await tick(); await tick();
    await expect(jobs.submit('bob', { requestId: 'r1', request: { text: 'b' } })).rejects.toMatchObject({ status: 507 });
    clock.now = first.expiresAt + 2_000;
    const kept = await jobs.submit('bob', { requestId: 'r1', request: { text: 'b' } });
    expect(kept).toMatchObject({ state: 'running' });
    expect(store.get(first.jobId)).toBeNull();
    let bounded = 0;
    for (let index = 0; index <= 4096; index++) ex.handles[1].onUpdate({ index, hash: `u${index}` }), bounded = index;
    expect(bounded).toBe(4096);
    expect(store.get(kept.jobId)).toMatchObject({ state: 'failed', reason: 'The provider sent more than this server keeps' });
  });

  it('asks permission once the request is valid, and before anything is signed', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock }), asked = [];
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const permit = async details => { asked.push(details); return false; };
    await expect(jobs.submit('ann', { requestId: 'bad id', request: { text: 'a' } }, { permit })).rejects.toMatchObject({ status: 400 });
    await expect(jobs.submit('ann', { requestId: 'r1', request: {} }, { permit })).rejects.toMatchObject({ status: 400 });
    await expect(jobs.submit('ann', { requestId: 'r1', request: { text: 'a', extra: 1 } }, { permit })).rejects.toMatchObject({ status: 403 });
    expect(asked).toEqual([{ request: { text: 'a' } }]);
    await expect(jobs.cancel('ann', { jobId: 'job-1', attemptId: 3 }, { permit })).rejects.toMatchObject({ status: 400 });
    expect(asked).toHaveLength(1);
    expect(ex.sent).toEqual([]);
    expect(store.recent('ann', 5)).toEqual([]);
  });
  it('rechecks the deadline after each write, so a job whose deadline passes while it is written goes nowhere', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const update = store.update;
    let lapseOn = 'running';
    const wrapped = { ...store, update(jobId, revision, change) {
      const written = update(jobId, revision, change);
      if (written?.state === lapseOn) clock.now = written.expiresAt;
      return written;
    } };
    const jobs = createDurableJobs({ store: wrapped, executor: ex.port, now: () => clock.now });
    const first = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    expect(first).toMatchObject({ state: 'expired' });
    expect(first).not.toHaveProperty('unresolved');
    expect(store.get(first.jobId).sent).toBe(false);
    expect(ex.sent).toEqual([]);

    lapseOn = 'cancelling'; clock.now = 1_000;
    const second = await jobs.submit('ann', { requestId: 'r2', request: { text: 'b' } });
    expect(await jobs.cancel('ann', second)).toMatchObject({ state: 'expired', unresolved: true });
    expect(ex.sent).toEqual([['job', 'hash-2']]);

    lapseOn = null; clock.now = 1_000;
    const third = await jobs.submit('ann', { requestId: 'r3', request: { text: 'c' } });
    clock.now = third.expiresAt;
    ex.handles[1].fail(Error('connection lost'));
    await tick(); await tick();
    expect(await jobs.read('ann', third)).toMatchObject({ state: 'expired', unresolved: true });
  });

  it('answers a submit with the job as it now stands, and fails fast on a verifier that throws or an oversized hash', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const dispatch = ex.port.dispatch;
    let refuse = true;
    ex.port.dispatch = (envelope, hooks) => { if (refuse) throw Error('no route'); return dispatch(envelope, hooks); };
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    const failed = await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } });
    expect(failed).toMatchObject({ state: 'failed', revision: 2, reason: 'no route', unresolved: true });
    expect(await jobs.submit('ann', { requestId: 'r1', request: { text: 'a' } })).toEqual(failed);
    expect(await jobs.read('ann', failed)).toEqual(failed);

    refuse = false;
    ex.port.verifyTerminal = () => { throw Error('verifier broke'); };
    const thrown = await jobs.submit('ann', { requestId: 'r2', request: { text: 'b' } });
    ex.handles[0].settle({ status: 'completed', result: {}, receipt: { jobHash: 'hash-2' } });
    await tick(); await tick();
    expect(await jobs.read('ann', thrown)).toMatchObject({ state: 'failed', reason: 'The ending did not verify' });

    const long = await jobs.submit('ann', { requestId: 'r3', request: { text: 'c' } });
    ex.handles[1].onUpdate({ index: 0, hash: 'x'.repeat(257) });
    expect(await jobs.read('ann', long)).toMatchObject({ state: 'failed', reason: 'The provider sent an update this server cannot place' });
    expect(store.get(long.jobId).updates).toEqual([]);
  });
  it('waits out a long deadline, sends nothing twice on a second start, and expires a cancelling job past its deadline', async () => {
    const clock = { now: 1_000 }, store = await open(await storeFile()), ex = executor({ clock });
    const prepare = ex.port.prepare;
    ex.port.prepare = async input => ({ ...(await prepare(input)), expiresAt: clock.now + 30 * 24 * 60 * 60 * 1000 });
    const warnings = [];
    const warn = warning => warnings.push(warning.name);
    process.on('warning', warn);
    const jobs = createDurableJobs({ store, executor: ex.port, now: () => clock.now });
    try {
      const long = await jobs.submit('ann', { requestId: 'long', request: { text: 'a' } });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(await jobs.read('ann', long)).toMatchObject({ state: 'running' });
      expect(warnings).not.toContain('TimeoutOverflowWarning');
      jobs.start(); jobs.start();
      expect(ex.sent).toEqual([['job', 'hash-1']]);
      expect(ex.handles[0].detached).toBe(false);
      await jobs.cancel('ann', long);
      clock.now = long.expiresAt;
      expect(await jobs.cancel('ann', long)).toMatchObject({ state: 'expired', unresolved: true });
      expect(ex.handles[0].detached).toBe(true);
    } finally { process.off('warning', warn); }
  });
});
