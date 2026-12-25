#!/usr/bin/env node
/**
 * Compare a Playwright JSON report of the UI suite (`npm run test:e2e:ui`) with the committed list of
 * known failures, so those failures stay visible and only a new failure fails the browser job.
 *
 *   node scripts/check-ui-baseline.mjs REPORT.json            compare; exit 1 on a failure not in the list
 *   node scripts/check-ui-baseline.mjs REPORT.json --write    replace the list with this run's failures
 *
 * Either way it exits 1 when the report is not a finished run: no test ran, or Playwright reported an error
 * outside a test.
 *
 * A test is identified by its spec file and title path. A listed test that now passes is reported so
 * its entry can be removed in the same commit as the fix.
 */
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BASELINE = 'tests/e2e/ui-known-failures.json';

/** Every test in the report as { id, status } (Playwright's expected | unexpected | flaky | skipped). */
export function testsIn(report) {
  const tests = [];
  const visit = (suite, titles) => {
    const path = suite.title && !suite.title.endsWith('.js') ? [...titles, suite.title] : titles;
    for (const spec of suite.specs || []) {
      for (const test of spec.tests || []) {
        tests.push({ id: [spec.file || suite.file, ...path, spec.title].join(' › '), status: test.status });
      }
    }
    for (const child of suite.suites || []) visit({ ...child, file: child.file || suite.file }, path);
  };
  for (const suite of report.suites || []) visit(suite, []);
  return tests;
}

/** Why this report cannot stand for a run of the suite, or null. */
export function unusable(report, tests) {
  if (report.errors?.length) return `Playwright stopped with an error: ${report.errors[0].message ?? 'no message'}`;
  if (!tests.some(t => t.status !== 'skipped')) return 'No test ran';
  return null;
}

export function compare(tests, known) {
  const failing = new Set(tests.filter(t => t.status === 'unexpected').map(t => t.id));
  const seen = new Set(tests.map(t => t.id));
  return {
    newFailures: [...failing].filter(id => !known.includes(id)).sort(),
    stillFailing: known.filter(id => failing.has(id)),
    nowPassing: known.filter(id => seen.has(id) && !failing.has(id)),
    notRun: known.filter(id => !seen.has(id)),
  };
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [reportPath, flag] = process.argv.slice(2);
  if (!reportPath) throw new Error('Usage: check-ui-baseline.mjs REPORT.json [--write]');
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const tests = testsIn(report);
  const problem = unusable(report, tests);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  if (flag === '--write') {
    const failures = tests.filter(t => t.status === 'unexpected').map(t => t.id).sort();
    writeFileSync(BASELINE, JSON.stringify({ note: 'Known UI suite failures. Remove an entry in the commit that fixes it.', failures }, null, 2) + '\n');
    console.log(`Wrote ${failures.length} known failures of ${tests.length} tests to ${BASELINE}`);
    process.exit(0);
  }
  const { failures: known } = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const result = compare(tests, known);
  const list = (label, ids) => { console.log(`${label}: ${ids.length}`); for (const id of ids) console.log(`  ${id}`); };
  console.log(`${tests.length} tests run`);
  list('Known failures still failing', result.stillFailing);
  list('Known failures now passing (remove from the list)', result.nowPassing);
  list('Known failures not run', result.notRun);
  list('NEW failures', result.newFailures);
  process.exit(result.newFailures.length ? 1 : 0);
}
