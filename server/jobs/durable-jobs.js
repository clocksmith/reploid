/**
 * Durable signed jobs on the Node server: a job outlives the page that submitted it, and another page of the same caller
 * can find it, read its result and cancel it. The executor port does the signing and the transport; this host decides
 * what is written before anything is sent, and what a restart may and may not do.
 *
 * The executor port:
 *   requesterId                      the key this server signs jobs with
 *   validate(request)                the canonical request, or a thrown refusal; nothing is sent
 *   prepare({ subject, request })    { jobId, attemptId, expiresAt, jobHash, providerId, envelope }, signed, not sent
 *   dispatch(envelope, { onUpdate, updates })
 *                                    sends the job, or the same bytes again; returns a handle
 *   withdraw(envelope, { onUpdate, updates })
 *                                    sends only a signed cancellation; returns a handle
 *                                    `updates` is the hashes this server already kept, so a restart picks up after them
 *   verifyTerminal(envelope, end, { updates })
 *                                    true when the provider's signed ending, completed or cancelled, verifies offline
 *                                    against the envelope and covers exactly the update hashes this server kept
 * A handle is { settled, detach(), cancel() }: `settled` gives { status: 'completed', result, receipt } or
 * { status: 'cancelled', receipt }, or rejects. detach() stops listening and withdraws nothing; cancel() sends the
 * cancellation and keeps listening until the job settles or its deadline passes. onUpdate({ index, hash, progress })
 * reports the provider's signed updates in order; the executor passes on only updates it has verified.
 */
import { createHash } from 'node:crypto';
import { canonicalPartitionJson } from '../../packages/reploid/src/execution/index.js';
import { ENDING_BYTES, TERMINAL_STATES } from './job-store.js';

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
// A signed update's hash, as the protocol writes it: printable, and short enough that the kept list stays bounded.
const UPDATE_HASH = /^[\x21-\x7e]{1,256}$/;
const MAX_REQUEST_BYTES = 256 * 1024;
// `endingBytes` is for a job whose executor names no size of its own: prepare() may return the `endingBytes` its ending can take.
export const JOB_LIMITS = Object.freeze({ updates: 4096, progressBytes: 16 * 1024, endingBytes: ENDING_BYTES });
const failure = (status, code, message) => Object.assign(new Error(message), { status, code });
const unknown = () => failure(404, 'JOB_UNKNOWN', 'No job with this jobId is held here for this caller.');
const bytes = value => Buffer.byteLength(JSON.stringify(value ?? null));
const id = (value, name) => {
  if (typeof value !== 'string' || !REQUEST_ID.test(value)) throw failure(400, 'JOB_REQUEST_INVALID', `${name} is 1 to 128 letters, digits or ._:-`);
  return value;
};
const allowed = async (permit, details) => {
  if (permit && await permit(details) !== true) throw failure(403, 'JOB_DENIED', 'This job action is denied');
};

/** What a caller may see of a job: never its signed envelope, its digest or another caller's name. */
export function jobSnapshot(job) {
  const view = { jobId: job.jobId, attemptId: job.attemptId, revision: job.revision, state: job.state, expiresAt: job.expiresAt };
  if (job.progress !== null) view.progress = job.progress;
  if (job.result !== null) view.result = job.result;
  if (job.receipt !== null) view.receipt = job.receipt;
  if (job.reason) view.reason = job.reason;
  if (job.unresolved) view.unresolved = true;
  return Object.freeze(view);
}

export function createDurableJobs({ store, executor, now = Date.now, maxUnsettledPerSubject = 8, maxRecords = 10_000,
  listLimit = 20, retentionMs = 7 * 24 * 60 * 60 * 1000, onError = () => {} }) {
  for (const name of ['validate', 'prepare', 'dispatch', 'withdraw', 'verifyTerminal']) {
    if (typeof executor?.[name] !== 'function') throw TypeError(`The durable job executor needs ${name}()`);
  }
  if (typeof executor.requesterId !== 'string' || !executor.requesterId) throw TypeError('The durable job executor needs a requesterId');
  const live = new Map();
  let closed = false;

  const open = () => { if (closed) throw failure(503, 'JOB_HOST_CLOSED', 'This server is closing'); };
  const own = (subject, jobId) => {
    const job = store.get(jobId);
    // Another caller's job is answered exactly as an unknown one.
    if (!job || job.subject !== subject) throw unknown();
    return job;
  };
  const lapsed = job => now() >= job.expiresAt;
  const expiry = job => ({ state: 'expired', reason: 'The job reached its deadline unsettled', unresolved: job.sent });
  /** Applies `change(job)` to the newest revision; null when the job has ended or a writer kept winning. */
  function revise(jobId, change) {
    for (let tries = 0; tries < 4; tries++) {
      const job = store.get(jobId);
      if (!job || TERMINAL_STATES.includes(job.state)) return null;
      const next = change(job);
      if (!next) return job;
      const written = store.update(jobId, job.revision, next);
      if (written) return written;
    }
    throw Error('The job kept changing under this writer');
  }
  /** Once a job has ended, nothing more is heard from its handle. */
  function release(job) {
    if (!job || !TERMINAL_STATES.includes(job.state)) return job;
    const entry = live.get(job.jobId);
    if (entry) { clearTimeout(entry.deadline); live.delete(job.jobId); entry.handle?.detach(); }
    return job;
  }
  const end = (jobId, change) => release(revise(jobId, typeof change === 'function' ? change : () => change));

  /**
   * Listens to one sending of a job. Every callback first checks that this listener is still the job's own on an open
   * host: a closed host, or one a later listener replaced, writes nothing.
   */
  function watch(job, open, { fresh = false } = {}) {
    const prior = live.get(job.jobId);
    if (prior) { clearTimeout(prior.deadline); live.delete(job.jobId); prior.handle?.detach(); }
    // `fresh`: this process is sending the job for the first time; no earlier process sent it.
    const entry = { handle: null, deadline: null, fresh };
    const current = () => !closed && live.get(job.jobId) === entry;
    live.set(job.jobId, entry);
    // A timer wakes at most every 24.8 days, and early after a clock step; it expires the job only once the clock agrees.
    const arm = () => {
      entry.deadline = setTimeout(() => {
        if (!current()) return;
        if (now() >= job.expiresAt) end(job.jobId, expiry); else arm();
      }, Math.min(0x7fffffff, Math.max(0, job.expiresAt - now())));
      entry.deadline.unref?.();
    };
    arm();
    const onUpdate = ({ index, hash, progress = null } = {}) => {
      if (!current()) return;
      end(job.jobId, stored => {
        if (stored.attemptId !== job.attemptId) return null;
        if (lapsed(stored)) return expiry(stored);
        const broken = reason => ({ state: 'failed', reason, unresolved: stored.sent });
        if (!Number.isSafeInteger(index) || index < 0 || typeof hash !== 'string' || !UPDATE_HASH.test(hash)) return broken('The provider sent an update this server cannot place');
        // A replayed update must be the one already kept; it changes nothing, so it is counted once.
        if (index < stored.updates.length) return stored.updates[index] === hash ? null : broken('The provider sent a conflicting update');
        if (index > stored.updates.length) return broken('The provider skipped an update');
        if (index >= JOB_LIMITS.updates || bytes(progress) > JOB_LIMITS.progressBytes) return broken('The provider sent more than this server keeps');
        return { updates: [...stored.updates, hash], progress };
      });
    };
    const settle = async ending => {
      if (!current()) return;
      const stored = store.get(job.jobId);
      if (!stored || stored.attemptId !== job.attemptId || TERMINAL_STATES.includes(stored.state)) return;
      const kind = ending?.status;
      if (lapsed(stored)) { end(job.jobId, expiry); return; }
      if (kind !== 'completed' && kind !== 'cancelled' && kind !== 'failed') {
        end(job.jobId, { state: 'failed', reason: 'The provider ended the job without a signed ending', unresolved: true });
        return;
      }
      if (bytes(ending) > stored.endingBytes) {
        end(job.jobId, { state: 'failed', reason: 'The ending is larger than this server kept room for', unresolved: true });
        return;
      }
      const verified = await (async () => executor.verifyTerminal(stored.envelope, ending, { updates: stored.updates }))().catch(() => false) === true;
      if (!current()) return;
      end(job.jobId, latest => {
        // The ending must cover the updates kept when it was checked; one that arrived since means it did not.
        if (latest.updates.length !== stored.updates.length) return { state: 'failed', reason: 'The ending does not cover the kept updates', unresolved: true };
        if (lapsed(latest)) return expiry(latest);
        if (!verified) return { state: 'failed', reason: 'The ending did not verify', unresolved: true };
        if (kind === 'completed') return { state: 'completed', result: ending.result ?? null, receipt: ending.receipt ?? null, unresolved: false };
        // A signed failure may leave cleanup unconfirmed. Keep that uncertainty across restarts.
        if (kind === 'failed') return { state: 'failed', reason: ending.reason === 'busy' ? 'The provider was busy' : 'The provider stopped the job',
          receipt: ending.receipt ?? null, unresolved: ending.unresolved === true };
        return { state: 'cancelled', receipt: ending.receipt ?? null, unresolved: false };
      });
    };
    try {
      entry.handle = open({ onUpdate, updates: [...job.updates] });
    } catch (error) {
      // Nothing listens for this job now; it was recorded as possibly sent, so it ends unresolved.
      if (current()) end(job.jobId, { state: 'failed', reason: String(error?.message || 'The job could not be sent').slice(0, 512), unresolved: true });
      onError(error);
      return;
    }
    Promise.resolve(entry.handle?.settled).then(settle, error => {
      if (!current()) return;
      end(job.jobId, stored => lapsed(stored) ? expiry(stored)
        : { state: 'failed', reason: String(error?.message || 'The job failed').slice(0, 512), unresolved: true });
    }).catch(onError);
  }
  const dispatch = (job, options) => watch(job, hooks => executor.dispatch(job.envelope, hooks), options);
  const withdraw = job => watch(job, hooks => executor.withdraw(job.envelope, hooks));
  /** Records that the job may have been sent, then sends it. A crash between the two still reads as possibly sent. */
  function send(job) {
    if (lapsed(job)) return end(job.jobId, { state: 'expired', reason: 'The job reached its deadline before it was sent', unresolved: false });
    const running = revise(job.jobId, current => current.state === 'accepted' ? { state: 'running', sent: true } : null);
    if (running?.state !== 'running') return running;
    // The deadline may pass while the record is written; then nothing has gone out, and nothing will.
    if (lapsed(running)) return end(job.jobId, { state: 'expired', reason: 'The job reached its deadline before it was sent', sent: false, unresolved: false });
    dispatch(running, { fresh: true });
    return store.get(job.jobId);
  }

  return Object.freeze({
    /**
     * Accepts one job for `subject`. The same requestId and request returns the same job; a changed request conflicts.
     * `permit(details)` is asked once the request is valid and before anything is signed or kept.
     */
    async submit(subject, body, { permit } = {}) {
      open();
      const { requestId, request } = body ?? {};
      id(requestId, 'requestId');
      if (bytes(request) > MAX_REQUEST_BYTES) throw failure(413, 'JOB_REQUEST_INVALID', 'The job request is too large');
      const canonical = await executor.validate(request);
      const digest = createHash('sha256').update(canonicalPartitionJson(canonical)).digest('hex');
      await allowed(permit, { request: canonical });
      open();
      const prior = store.byRequest(subject, requestId);
      if (prior) {
        if (prior.digest !== digest) throw failure(409, 'JOB_REQUEST_CONFLICT', 'This requestId already names a different job');
        return jobSnapshot(prior);
      }
      const prepared = await executor.prepare({ subject, request: canonical });
      // A host that closed while the job was being signed keeps nothing of it, and sends nothing.
      open();
      if (bytes(prepared?.envelope) > MAX_REQUEST_BYTES * 2) throw failure(413, 'JOB_REQUEST_INVALID', 'The signed job is too large');
      const kept = store.insert({ ...prepared, subject, requestId, digest, requesterId: executor.requesterId, createdAt: now() },
        { maxUnsettled: maxUnsettledPerSubject, maxRecords, pruneBefore: now() - retentionMs });
      if (kept.limited) {
        throw failure(kept.limited === 'subject' ? 429 : 507, 'JOB_LIMIT',
          kept.limited === 'subject' ? 'Too many jobs of this caller are still running' : 'This server holds as many jobs as it keeps');
      }
      if (!kept.created) {
        if (kept.job.digest !== digest) throw failure(409, 'JOB_REQUEST_CONFLICT', 'This requestId already names a different job');
        return jobSnapshot(kept.job);
      }
      send(kept.job);
      return jobSnapshot(store.get(kept.job.jobId));
    },
    /** One job of `subject`'s, or with no jobId its recent jobs, newest first: without their signed evidence, or a result too large for a list. */
    async read(subject, { jobId } = {}, { permit } = {}) {
      open();
      if (jobId !== undefined) id(jobId, 'jobId');
      await allowed(permit, {});
      open();
      if (jobId === undefined) return Object.freeze({ jobs: store.summaries(subject, listLimit).map(jobSnapshot) });
      return jobSnapshot(own(subject, jobId));
    },
    /**
     * Asks the job to stop. The request is written before the cancellation is sent; until the provider's own signed
     * ending arrives the job reads as cancelling, never as stopped. A job never sent is cancelled here and now. An
     * ended job is returned as it ended.
     */
    async cancel(subject, { jobId, attemptId } = {}, { permit } = {}) {
      open();
      id(jobId, 'jobId'); id(attemptId, 'attemptId');
      await allowed(permit, {});
      open();
      const job = own(subject, jobId);
      if (job.attemptId !== attemptId) throw failure(409, 'JOB_ATTEMPT_STALE', 'This attempt is not the job\'s current one');
      if (TERMINAL_STATES.includes(job.state)) return jobSnapshot(job);
      if (lapsed(job)) return jobSnapshot(end(job.jobId, expiry) ?? store.get(job.jobId));
      if (job.state === 'cancelling') return jobSnapshot(job);
      if (job.state === 'accepted') return jobSnapshot(end(job.jobId, { state: 'cancelled', unresolved: false }) ?? store.get(job.jobId));
      const cancelling = revise(job.jobId, current => current.state === 'running' ? { state: 'cancelling' } : null);
      if (cancelling?.state === 'cancelling' && lapsed(cancelling)) end(job.jobId, expiry);
      else if (cancelling?.state === 'cancelling') {
        const entry = live.get(job.jobId);
        // A first send whose job has not left this server yet (its connection still opening) is cancelled here.
        if (entry?.fresh && entry.handle?.unsent?.() === true) {
          end(job.jobId, { state: 'cancelled', sent: false, unresolved: false });
        } else if (entry?.handle) {
          try { entry.handle.cancel(); } catch (error) { onError(error); }
        } else withdraw(cancelling);
      }
      return jobSnapshot(store.get(job.jobId));
    },
    /**
     * Resumes what a stop left unsettled. A job past its deadline sends nothing and ends expired. A cancelling job sends
     * only its cancellation, never the job. A job signed by another requester key is not resumed. One job that cannot be
     * resumed does not keep the others from resuming.
     */
    start({ jobIds } = {}) {
      open();
      for (const job of store.unsettled()) {
        if (jobIds && !jobIds.has(job.jobId)) continue;
        // A job this host already listens to is not sent again.
        if (live.has(job.jobId)) {
          if (job.state === 'cancelling') live.get(job.jobId).handle?.cancel();
          continue;
        }
        try {
          if (job.requesterId !== executor.requesterId) {
            end(job.jobId, { state: 'interrupted', reason: 'This server no longer holds the key that signed the job', unresolved: job.sent });
          } else if (lapsed(job)) end(job.jobId, expiry(job));
          else if (job.state === 'cancelling') withdraw(job);
          else if (job.state === 'running') dispatch(job);
          else send(job);
        } catch (error) { onError(error); }
      }
      store.prune(now() - retentionMs);
    },
    /** Stops listening without withdrawing anything: the jobs keep running, and start() resumes them. */
    close() {
      closed = true;
      for (const entry of live.values()) { clearTimeout(entry.deadline); entry.handle?.detach(); }
      live.clear();
    }
  });
}
