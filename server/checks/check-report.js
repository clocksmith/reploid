/**
 * @fileoverview One signed report about one commit: every check that was asked for, with the signed job and the running
 * computer's signed ending. Anyone holding the file can check it with no network: the outcome is judged again from the
 * evidence in each ending, never taken from what the ending or the report claims. A signature says who said so; it does not
 * prove that a computer told the truth about its hardware.
 */
import { checkedRun, ENDED, hasExactly, isObject, requireCheck, signCheck, verifyCheck } from './check-messages.js';
import { judgeCheck } from './check-verdict.js';
import { isChecked } from './suites.js';

const same = ({ repository, commit, suite }) => JSON.stringify([repository, commit, suite]);

const isText = value => typeof value === 'string' && value !== '';
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const areObjects = value => Array.isArray(value) && value.every(isObject);
const isProcess = ({ adapters, submitted, finished }) => areObjects(adapters) && adapters.every(({ adapter }) => isObject(adapter)) && isCount(submitted) && isCount(finished) && finished <= submitted;

/** Throws unless `report` holds everything a verdict rests on: a report that leaves some out must not read as one with nothing wrong. */
function requireEvidence({ steps, skipped, said, processes, computer, backend, checked }) {
  requireCheck(areObjects(steps) && steps.length > 0 && steps.every(({ command, ended }) => isText(command) && (Number.isSafeInteger(ended) || isText(ended))), 'an ending does not say how its commands ended');
  requireCheck(isCount(skipped?.count), 'an ending does not count its skipped tests');
  requireCheck(Array.isArray(said) && said.every(isText) && areObjects(processes) && processes.every(isProcess), 'an ending does not say what its processes did');
  requireCheck(areObjects(computer?.gpus) && computer.gpus.every(({ backend: name, adapters }) => isText(name) && areObjects(adapters)), 'an ending does not say which GPUs its computer has');
  requireCheck(Array.isArray(checked) && checked.every(isChecked) && (backend === null || checked.length > 0), 'an ending does not name the scripts that check its GPU answers');
}

/** What the evidence in `ending` shows for its own `job`: { passed, reasons }. */
async function judged(job, ending) {
  await verifyCheck(ending, { kinds: ['update'], from: job.to, to: job.from, now: null });
  const { jobHash, progress } = ending.body, report = progress?.report, { os, gpu } = job.body.needs;
  requireCheck(jobHash === job.hash && ENDED.includes(progress.status), 'an ending belongs to another check');
  if (progress.status !== 'completed') return { passed: false, reasons: [progress.reason ?? progress.status] };
  requireCheck(isObject(report), 'a completed check has a report');
  requireCheck(same(report) === same(job.body) && report.backend === gpu && (os === null || report.computer?.os === os), 'an ending describes another check');
  requireEvidence(report);
  const { steps, skipped, said, processes, computer, backend, checked } = report;
  const { outcome, reasons } = judgeCheck({ steps, skipped: skipped.count, said, processes, gpus: computer.gpus, backend, checked });
  requireCheck(outcome === report.outcome, `an ending claims ${report.outcome} where its evidence shows ${outcome}`);
  return { passed: outcome === 'passed', reasons };
}

/** Checks a report offline and returns { repository, commit, suite, passed, checks }; throws when any part of it does not hold. */
export async function verifyReport(report) {
  await verifyCheck(report, { kinds: ['report'], to: report?.from, now: null });
  requireCheck(hasExactly(report.body, ['repository', 'commit', 'suite', 'passed', 'checks']), 'a report has other fields');
  const { checks } = report.body;
  requireCheck(Array.isArray(checks) && checks.length > 0 && checks.every(check => hasExactly(check, ['job', 'ending'])), 'a report holds at least one check, each a job and its ending');
  const seen = [];
  for (const { job, ending } of checks) {
    await verifyCheck(job, { kinds: ['run'], from: report.from, now: null, to: job?.to });
    requireCheck(same(checkedRun(job.body)) === same(report.body), 'a check is about another commit');
    requireCheck(!seen.some(({ hash }) => hash === job.hash), 'a check is listed twice');
    seen.push({ hash: job.hash, needs: job.body.needs, computer: job.to, ...(ending ? { status: ending.body.progress.status, ...await judged(job, ending) } : { status: 'no signed ending', passed: false, reasons: [] }) });
  }
  const passed = seen.every(check => check.passed);
  requireCheck(report.body.passed === passed, 'a report claims another outcome than its checks show');
  return { repository: report.body.repository, commit: report.body.commit, suite: report.body.suite, passed, checks: seen.map(({ hash: _hash, ...check }) => check) };
}

/** Signs the report of `checks`, each { job, ending }, all about one commit and suite; `ending` is null when none arrived. */
export async function composeReport(identity, checks) {
  const { repository, commit, suite } = checks[0].job.body;
  const passed = (await Promise.all(checks.map(async ({ job, ending }) => ending !== null && (await judged(job, ending)).passed))).every(Boolean);
  return signCheck(identity, { kind: 'report', to: identity.keyId, body: { repository, commit, suite, passed, checks } });
}
