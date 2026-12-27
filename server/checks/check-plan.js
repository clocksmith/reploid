/** A run is one immutable set of signed requests. Both entry points commit it before the first network send. */
import { checkDigest, checkedRun, CLOCK_SKEW_MS, MAX_CHECK_MS, requireCheck, signCheck } from './check-messages.js';

export const SUBJECT = 'reploid-checks-command';
export const MAX_RUN = 32;
const GRACE_MS = 120_000;

// Include every field of the authorized work except this digest itself, in slot order.
function digest(slots) {
  return checkDigest(slots.map(({ from, to, body }) => {
    const { planHash, ...lease } = body.lease;
    return { from, to, body: { ...body, lease } };
  }));
}

export function checkPlan(jobs, expected) {
  if (expected === undefined && jobs.every(job => !job.body.lease)) return null;
  const first = jobs[0]?.body.lease;
  requireCheck(first && jobs.length <= MAX_RUN && jobs.every(({ body }, slot) =>
    body.lease?.slot === slot && body.lease.runId === first.runId && body.lease.planHash === first.planHash
    && body.lease.policyHash === first.policyHash), 'missing or conflicting check slots');
  requireCheck(new Set(jobs.map(job => job.to)).size === jobs.length, 'a provider appears twice');
  requireCheck(digest(jobs) === first.planHash && (expected === undefined || expected === first.planHash), 'the report does not cover the expected plan');
  return first.planHash;
}

export async function prepareRun(identity, chosen, { repository, commit, suite, minutes }) {
  requireCheck(chosen.length > 0 && chosen.length <= MAX_RUN, 'invalid number of computers');
  const runId = crypto.randomUUID(), now = Date.now();
  const slots = chosen.map(({ offer, need }, slot) => {
    const duration = Math.round(Math.min(offer.minutes, minutes) * 60_000);
    requireCheck(duration > 0 && duration <= MAX_CHECK_MS, 'invalid check duration');
    return { from: identity.keyId, to: offer.providerId, body: {
      jobId: crypto.randomUUID(), attemptId: crypto.randomUUID(), repository, commit, suite, needs: need, deadlineAt: now + duration,
      lease: { runId, slot, epoch: offer.epoch, policyHash: offer.policyHash }
    } };
  });
  const planHash = digest(slots);
  const rows = await Promise.all(slots.map(async ({ to, body }, slot) => {
    body.lease.planHash = planHash;
    const expiresAt = body.deadlineAt + GRACE_MS;
    const envelope = await signCheck(identity, { kind: 'run', to, body: checkedRun(body), expiresAt: Math.max(expiresAt, now + CLOCK_SKEW_MS) });
    return { subject: SUBJECT, requestId: `${runId}:${slot}`, digest: checkDigest(body), jobId: body.jobId, attemptId: body.attemptId,
      expiresAt, jobHash: envelope.hash, providerId: to, envelope, requesterId: identity.keyId, createdAt: now };
  }));
  checkPlan(rows.map(row => row.envelope));
  return { runId, planHash, rows };
}
