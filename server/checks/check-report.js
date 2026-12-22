/**
 * @fileoverview One signed report about one commit: every check that was asked for, with the signed job and the running
 * computer's signed ending. Anyone holding the file can check it with no network. A signature says who said so; it does not
 * prove that a computer told the truth about its hardware.
 */
import { ENDED, isObject, requireCheck, signCheck, verifyCheck } from './check-messages.js';

const same = ({ repository, commit, suite }) => JSON.stringify([repository, commit, suite]);

/** Whether `ending` is the job's own and shows a pass on the system and GPU backend the job asked for. */
async function passes(job, ending) {
  await verifyCheck(ending, { kinds: ['update'], from: job.to, to: job.from, now: null });
  const { jobHash, progress } = ending.body, report = progress?.report, { os, gpu } = job.body.needs;
  requireCheck(jobHash === job.hash && ENDED.includes(progress.status), 'an ending belongs to another check');
  if (progress.status !== 'completed' || !isObject(report)) return false;
  requireCheck(same(report) === same(job.body) && report.backend === gpu && (os === null || report.computer?.os === os), 'an ending describes another check');
  return report.outcome === 'passed';
}

/** Checks a report offline and returns { repository, commit, suite, passed, checks }; throws when any part of it does not hold. */
export async function verifyReport(report) {
  await verifyCheck(report, { kinds: ['report'], to: report?.from, now: null });
  const { checks } = report.body;
  requireCheck(Array.isArray(checks) && checks.length > 0, 'a report holds at least one check');
  const seen = [];
  for (const { job, ending } of checks) {
    await verifyCheck(job, { kinds: ['run'], from: report.from, now: null, to: job?.to });
    requireCheck(same(job.body) === same(report.body), 'a check is about another commit');
    requireCheck(!seen.some(({ hash }) => hash === job.hash), 'a check is listed twice');
    seen.push({ hash: job.hash, needs: job.body.needs, computer: job.to, passed: ending !== null && await passes(job, ending),
      ...(ending ? { status: ending.body.progress.status, reasons: ending.body.progress.report?.reasons ?? [ending.body.progress.reason] } : { status: 'no signed ending', reasons: [] }) });
  }
  const passed = seen.every(check => check.passed);
  requireCheck(report.body.passed === passed, 'a report claims another outcome than its checks show');
  return { repository: report.body.repository, commit: report.body.commit, suite: report.body.suite, passed, checks: seen.map(({ hash: _hash, ...check }) => check) };
}

/** Signs the report of `checks`, each { job, ending }, all about one commit and suite; `ending` is null when none arrived. */
export async function composeReport(identity, checks) {
  const { repository, commit, suite } = checks[0].job.body;
  const passed = (await Promise.all(checks.map(async ({ job, ending }) => ending !== null && passes(job, ending)))).every(Boolean);
  return signCheck(identity, { kind: 'report', to: identity.keyId, body: { repository, commit, suite, passed, checks } });
}
