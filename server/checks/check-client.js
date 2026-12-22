/**
 * @fileoverview The asking side of commit checks: the executor that durable jobs (server/jobs/durable-jobs.js) send with.
 * It speaks to the running computer's saved address over HTTP, asks again after a lost connection, and passes on only
 * updates whose signature and order it has checked. The job store, restarts, deadlines and cancellation are the same as
 * for signed model jobs.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalPartitionJson } from '../../packages/reploid/src/execution/index.js';
import { checkedRun, CLOCK_SKEW_MS, ENDED, MAX_CHECK_MS, requireCheck, signCheck, verifyCheck, verifyUpdate } from './check-messages.js';

const RETRY_MS = 1000;
const ASK_MS = 30_000;
// How long after a check's own deadline its ending may still arrive.
const GRACE_MS = 2 * 60_000;
const LINK = '/checks';

/** The contact a printed link names: where the computer answers and the key it signs with. */
export function parseCheckLink(link) {
  const url = URL.canParse(link) ? new URL(link) : null, providerId = url?.hash.slice(1);
  if (url?.protocol !== 'http:' || url.pathname !== LINK || url.search || url.username || url.password || !/^sha256:[0-9a-f]{64}$/.test(providerId)) {
    throw new Error('Expected the link that reploid checks provide printed');
  }
  return { providerId, relayBaseUrl: url.origin, roomId: 'checks' };
}

async function post({ relayBaseUrl }, message, { signal = null } = {}) {
  const limit = AbortSignal.timeout(ASK_MS);
  const response = await fetch(`${relayBaseUrl}${LINK}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message),
    redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value?.error || `The computer answered ${response.status}`), { status: response.status });
  return value;
}

/** What the computer `contact` names says it is and runs now, signed by it. */
export async function askOffer(identity, contact, { signal } = {}) {
  const answer = await post(contact, await signCheck(identity, { kind: 'offer', to: contact.providerId, body: {} }), { signal });
  return (await verifyCheck(answer, { kinds: ['offered'], from: contact.providerId, to: identity.keyId })).body;
}

/** Sends `job`, or only its cancellation, and reads its updates until it ends. */
function follow(identity, contact, job, { onUpdate, updates, cancelling = false }) {
  const left = new AbortController(), kept = [...updates];
  let asking = new AbortController(), wish = cancelling ? 'cancel' : 'run', told = null, tried = false;
  const takeUpdates = async fresh => {
    requireCheck(Array.isArray(fresh), 'updates are a list');
    for (const update of fresh) {
      const { body: { progress } } = await verifyUpdate(update, { job, index: kept.length, previous: kept.at(-1) ?? null });
      if (ENDED.includes(progress.status)) return { status: progress.status, result: progress.report ?? null, reason: progress.reason, receipt: update };
      kept.push(update.hash);
      onUpdate({ index: kept.length - 1, hash: update.hash, progress });
    }
    return null;
  };
  const turn = async () => {
    const wanted = wish;
    if (told !== wanted) {
      tried = true;
      // A job goes out as the same signed bytes every time, so the other computer takes it once.
      await post(contact, wanted === 'run' ? job : await signCheck(identity, { kind: 'cancel', to: job.to, body: { job } }), { signal: left.signal });
      told = wanted;
    }
    const question = await signCheck(identity, { kind: 'read', to: job.to, body: { jobHash: job.hash, after: kept.length } });
    return takeUpdates((await post(contact, question, { signal: AbortSignal.any([left.signal, asking.signal]) })).updates);
  };
  const settled = (async () => {
    for (;;) {
      try { const ending = await turn(); if (ending) return ending; }
      catch (error) {
        left.signal.throwIfAborted();
        // It no longer has the job: send it again. Any other refusal is final; everything else is a lost connection.
        if (error.status === 404) told = null;
        else if (error.status && error.status < 500) throw error;
        if (!asking.signal.aborted) await delay(RETRY_MS, undefined, { signal: left.signal });
      }
      if (asking.signal.aborted) asking = new AbortController();
    }
  })();
  return { settled, detach: () => left.abort(new Error('Stopped listening')), unsent: () => !tried, cancel() { wish = 'cancel'; asking.abort(); } };
}

/** The executor port of durable-jobs.js for commit checks, signing as `identity` and reaching computers in `contacts`. */
export function createCheckExecutor({ identity, contacts }) {
  const contactOf = keyId => contacts.get(keyId) ?? (() => { throw new Error('That computer is not paired any more'); })();
  return {
    requesterId: identity.keyId,
    validate({ providerId, repository, commit, suite, needs, minutes } = {}) {
      requireCheck(Number.isFinite(minutes) && minutes > 0 && minutes * 60_000 <= MAX_CHECK_MS, `a check takes up to ${MAX_CHECK_MS / 60_000} minutes`);
      contactOf(providerId);
      checkedRun({ jobId: 'new', attemptId: 'new', repository, commit, suite, needs, deadlineAt: 0 });
      return { providerId, repository, commit, suite, needs, minutes };
    },
    async prepare({ request: { providerId, minutes, ...what } }) {
      const deadlineAt = Date.now() + Math.round(minutes * 60_000), expiresAt = deadlineAt + GRACE_MS;
      const body = { jobId: crypto.randomUUID(), attemptId: crypto.randomUUID(), ...what, deadlineAt };
      const envelope = await signCheck(identity, { kind: 'run', to: providerId, body, expiresAt: Math.max(expiresAt, Date.now() + CLOCK_SKEW_MS) });
      return { jobId: body.jobId, attemptId: body.attemptId, expiresAt, jobHash: envelope.hash, providerId, envelope };
    },
    dispatch: (job, hooks) => follow(identity, contactOf(job.to), job, hooks),
    withdraw: (job, hooks) => follow(identity, contactOf(job.to), job, { ...hooks, cancelling: true }),
    async verifyTerminal(job, { status, result, receipt }, { updates }) {
      const { body: { progress } } = await verifyUpdate(receipt, { job, index: updates.length, previous: updates.at(-1) ?? null });
      return progress.status === status && canonicalPartitionJson(progress.report ?? null) === canonicalPartitionJson(result ?? null);
    }
  };
}
