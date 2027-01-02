/**
 * @fileoverview One signed report about one commit: every check that was asked for, with the signed job and the running
 * computer's signed ending. Anyone holding the file can check it with no network: the outcome is judged again from the
 * evidence in each ending, never taken from what the ending or the report claims. A signature says who said so; it does not
 * prove that a computer told the truth about its hardware.
 */
import { createHash } from 'node:crypto';
import { checkDigest, checkedRun, CLOCK_SKEW_MS, ENDED, hasExactly, isObject, requireCheck, signCheck, verifyCheck, verifyUpdate } from './check-messages.js';
import { checkPlan } from './check-plan.js';
import { fileFindings, matchesInventory, readCoverage } from './check-coverage.js';
import { judgeCheck } from './check-verdict.js';
import { checkedSuite, isChecked, policyHash } from './suites.js';
import { doeSteps } from './doe-suite.js';

const same = ({ repository, commit, suite }) => JSON.stringify([repository, commit, suite]);

const isText = value => typeof value === 'string' && value !== '';
const isCount = value => Number.isSafeInteger(value) && value >= 0;
const areObjects = value => Array.isArray(value) && value.every(isObject);
const isProcess = ({ adapters, submitted, finished, said }) => Array.isArray(said) && said.every(isText) && areObjects(adapters) && adapters.every(({ adapter }) => isObject(adapter)) && isCount(submitted) && isCount(finished) && finished <= submitted;

/** Throws unless `report` holds everything a verdict rests on: a report that leaves some out must not read as one with nothing wrong. */
function requireEvidence({ steps, skipped, processes, computer, backend, checked }, doe) {
  requireCheck(areObjects(steps) && steps.length > 0 && steps.every(({ command, ended }) => isText(command) && (Number.isSafeInteger(ended) || isText(ended))), 'an ending does not say how its commands ended');
  requireCheck(isCount(skipped?.count), 'an ending does not count its skipped tests');
  requireCheck(areObjects(processes) && processes.every(isProcess), 'an ending does not say what its processes did');
  requireCheck(areObjects(computer?.gpus) && computer.gpus.every(({ backend: name, adapters }) => isText(name) && areObjects(adapters)), 'an ending does not say which GPUs its computer has');
  requireCheck(Array.isArray(checked) && checked.every(isChecked) && (backend === null || checked.length > 0 || doe), 'an ending does not name the scripts that check its GPU answers');
}

async function checkTrail(job, ending) {
  const { progress: { trail }, index, previous } = ending.body;
  requireCheck(hasExactly(ending.body, ['jobHash', 'progress', 'index', 'previous'])
    && Array.isArray(trail) && trail.length === index && index <= 4096 && previous === (trail.at(-1)?.hash ?? null), 'invalid ending chain');
  for (const [position, update] of trail.entries()) {
    await verifyUpdate(update, { job, index: position, previous: position ? trail[position - 1].hash : null });
    requireCheck(update.body.progress.status === 'running' && update.issuedAt <= ending.issuedAt, 'invalid progress in ending chain');
  }
}

function checkSuiteOutput({ log, policy, coverage }) {
  requireCheck(isCount(log.suiteOffset) && log.suiteOffset <= log.bytes && (policy.steps.length > 1 || log.suiteOffset === 0),
    'invalid suite output boundary');
  requireCheck(matchesInventory(coverage?.listed, policy.inventory) && isCount(coverage.skipped)
    && [coverage.completed, coverage.failed, coverage.skippedFiles].every(list => Array.isArray(list) && list.every(isText)),
  'missing suite inventory or file results');
}

function checkOutput({ log, policy, outcome, coverage, steps }) {
  requireCheck(isCount(log?.bytes) && /^[0-9a-f]{64}$/.test(log.sha256) && typeof log.tail === 'string', 'missing output digest');
  if (!log.tail.includes('\uFFFD')) {
    const tail = Buffer.from(log.tail);
    requireCheck(tail.length === Math.min(log.bytes, 8192), 'output size differs from its tail');
    if (tail.length === log.bytes) requireCheck(createHash('sha256').update(tail).digest('hex') === log.sha256, 'output hash differs from its tail');
  }
  if (policy.inventory && steps.length === policy.steps.length) checkSuiteOutput({ log, policy, coverage });
  else requireCheck(coverage === null && log.suiteOffset === undefined, 'unexpected suite coverage');
  if (policy.inventory && outcome === 'passed') {
    const minimum = policy.inventory.reduce((size, file) => size + file.script.length + '[node-tests] ok: '.length, 0);
    requireCheck(log.bytes - log.suiteOffset >= minimum, 'the log cannot contain all the reported files');
  }
}

/** Replay the final command alone. Install output cannot supply test results. */
export function verifyOutput(report, contents) {
  const log = report?.log;
  requireCheck(log && log.bytes === contents.length && log.sha256 === createHash('sha256').update(contents).digest('hex')
    && log.tail === contents.subarray(-8192).toString('utf8'), 'the complete output differs from its signed record');
  if (!report.policy?.inventory || !report.coverage) return;
  checkSuiteOutput(report);
  const observer = readCoverage(report.coverage.listed);
  observer.write(contents.subarray(log.suiteOffset));
  requireCheck(checkDigest(observer.end()) === checkDigest(report.coverage), 'suite results differ from the complete output');
}

function checkCommands({ steps, policy, startedAt, endedAt, backend }, trail) {
  const commands = policy.doe ? doeSteps(backend) : policy.steps;
  requireCheck(Array.isArray(steps) && steps.length <= policy.steps.length
    && steps.every((step, i) => isCount(step.ms) && step.command === commands[i].join(' ') && (step.ended === 0 || i === steps.length - 1))
    && (steps.length === policy.steps.length || steps.at(-1)?.ended !== 0), 'the suite steps changed');
  const starts = trail.filter(item => !item.body.progress.gpu);
  requireCheck(starts.length === steps.length + 1 && starts[0].body.progress.step === 0 && starts[0].body.progress.command === 'check out'
    && steps.every((step, i) => starts[i + 1].body.progress.step === i + 1 && starts[i + 1].body.progress.command === step.command),
  'missing signed command progress');
  requireCheck(starts.every(item => item.issuedAt >= startedAt && item.issuedAt <= endedAt)
    && steps.reduce((sum, step) => sum + step.ms, 0) <= endedAt - startedAt, 'inconsistent command times');
}

function checkTiming(job, ending, report) {
  requireCheck(isCount(report.startedAt) && isCount(report.endedAt) && report.startedAt <= report.endedAt
    && report.startedAt >= job.issuedAt - CLOCK_SKEW_MS && report.endedAt <= job.body.deadlineAt
    && report.endedAt <= ending.issuedAt, 'outside the check lease');
}

function checkCleanup({ cleanup, status, report }, index) {
  if (status === 'failed') {
    requireCheck(!report || cleanup?.verified === false, 'a retained failure must identify incomplete cleanup');
    return;
  }
  if (status === 'cancelled') {
    requireCheck(!report, 'a cancelled check cannot supply a result');
    if (cleanup?.scope === 'never-started' && cleanup.verified === true && index === 0) return;
  }
  requireCheck(cleanup?.verified === true && cleanup.scope === 'guard-and-observed-children'
    && cleanup.processesGone === true && cleanup.workspaceRemoved === true, 'cleanup is unverified');
}

async function checkEnding(job, ending) {
  await checkTrail(job, ending);
  checkCleanup(ending.body.progress, ending.body.index);
  const { trail, status, report } = ending.body.progress;
  if (status !== 'completed' && !report) return;
  requireCheck(isObject(report) && isObject(report.policy) && report.jobHash === job.hash, 'missing or misplaced suite evidence');
  const { policy } = report;
  checkedSuite(job.body.suite, policy);
  requireCheck(policyHash(report, policy) === job.body.lease.policyHash && checkDigest(report.checked) === checkDigest(policy.checked)
    && policy.gpu === (job.body.needs.gpu !== null), 'the suite evidence policy changed');
  checkTiming(job, ending, report);
  checkCommands(report, trail);
  checkOutput(report);
}

function evaluate(job, report) {
  const { os, gpu } = job.body.needs;
  requireCheck(isObject(report), 'a completed check has a report');
  requireCheck(same(report) === same(job.body) && report.backend === gpu && (os === null || report.computer?.os === os), 'an ending describes another check');
  const doe = job.body.lease ? report.policy.doe : undefined;
  requireEvidence(report, doe);
  const { steps, skipped, processes, computer, backend, checked } = report;
  const { outcome, reasons } = judgeCheck({ steps, skipped: skipped.count, processes, gpus: computer.gpus, backend, checked,
    inventory: report.policy?.inventory, coverage: report.coverage, doe, computer, commit: report.commit, log: report.log });
  requireCheck(outcome === report.outcome, `an ending claims ${report.outcome} where its evidence shows ${outcome}`);
  if (job.body.lease) requireCheck(checkDigest(reasons) === checkDigest(report.reasons), 'the reasons differ from the evidence');
  return { outcome, reasons };
}

/** What the evidence in `ending` shows for its own `job`: { passed, reasons }, and `findings` for a suite that names its files. */
export async function judged(job, ending) {
  await verifyCheck(ending, { kinds: ['update'], from: job.to, to: job.from, now: null });
  const { jobHash, progress } = ending.body;
  requireCheck(jobHash === job.hash && ENDED.includes(progress.status), 'an ending belongs to another check');
  if (job.body.lease) await checkEnding(job, ending);
  const cleanup = progress.cleanup ? { cleanup: progress.cleanup } : {};
  if (progress.status !== 'completed' && !progress.report) return { passed: false, reasons: [progress.reason ?? progress.status], ...cleanup };
  const { outcome, reasons } = evaluate(job, progress.report);
  if (progress.status !== 'completed') reasons.unshift(progress.reason ?? progress.status);
  // Worked out here and never signed: the signed reasons keep their words, so older reports still verify.
  const inventory = job.body.lease && progress.report.policy.inventory;
  const findings = inventory ? { findings: fileFindings(inventory, progress.report.coverage) } : {};
  return { passed: progress.status === 'completed' && outcome === 'passed', reasons, ...findings, ...cleanup };
}

/** Checks a report offline and returns { repository, commit, suite, passed, checks }; throws when any part of it does not hold. */
export async function verifyReport(report, { expected } = {}) {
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
  const planHash = checkPlan(checks.map(check => check.job), expected);
  const passed = seen.every(check => check.passed);
  requireCheck(report.body.passed === passed, 'a report claims another outcome than its checks show');
  return { repository: report.body.repository, commit: report.body.commit, suite: report.body.suite, ...(planHash ? { planHash } : {}), passed, checks: seen.map(({ hash: _hash, ...check }) => check) };
}

/** Signs the report of `checks`, each { job, ending }, all about one commit and suite; `ending` is null when none arrived. */
export async function composeReport(identity, checks) {
  const { repository, commit, suite } = checks[0].job.body;
  checkPlan(checks.map(check => check.job));
  const passed = (await Promise.all(checks.map(async ({ job, ending }) => ending !== null && (await judged(job, ending)).passed))).every(Boolean);
  return signCheck(identity, { kind: 'report', to: identity.keyId, body: { repository, commit, suite, passed, checks } });
}
