// @vitest-environment node
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { coverageProblems, fileFindings, matchesInventory, readCoverage } from '../../server/checks/check-coverage.js';
import { verifyOutput } from '../../server/checks/check-report.js';
import { checkedSuites, offeredSuites } from '../../server/checks/suites.js';

const inventory = [
  { script: 'tests/kernels/a.test.js', kind: 'node' },
  { script: 'tests/kernels/b.test.js', kind: 'reference' },
  { script: 'tests/kernels/subgroup-portability-browser.test.js', kind: 'browser' }
];
const browser = { test: 'subgroup-portability-browser', browserVersion: '159', passed: true, rmsCases: 60, attentionCases: 54,
  languageFeatures: ['subgroup_id'], adapter: { vendor: 'amd', architecture: 'rdna-3' } };
const problems = (coverage, worked = true) => coverageProblems(inventory, coverage, 'd3d12', script => worked && script === inventory[0].script);
function observed({ result = browser, message = '# skipped 0\n# todo 0' } = {}) {
  const names = inventory.map(file => file.script.replaceAll('/', '\\'));
  const observer = readCoverage(names);
  const lines = names.map(file => '[node-tests] ok: ' + file);
  lines.splice(2, 0, message, '# ' + JSON.stringify(result));
  const bytes = Buffer.from(lines.join('\r\n') + '\r\n[node-tests] ok: 3 files');
  for (let offset = 0; offset < bytes.length; offset += 7) observer.write(bytes.subarray(offset, offset + 7));
  return observer.end();
}

it('pins the project GPU list for Doppler 883f97d9c and a separate evidence rule for each file', async () => {
  const config = JSON.parse(await readFile('docs/examples/doppler-gpu-suites.json', 'utf8'));
  const repositories = checkedSuites(config), { gpu } = repositories.doppler.suites;
  expect(offeredSuites(repositories)[0].files).toBe(79);
  expect(createHash('sha256').update(JSON.stringify(gpu.inventory.map(file => file.script))).digest('hex'))
    .toBe('6edce3112b4aa18ae5fca2cd438314b04a8585e8829acb7203a5e62d1df634a7');
  expect(gpu.inventory.filter(file => file.kind === 'node')).toHaveLength(56);
  expect(gpu.inventory).toContainEqual({ script: 'tests/kernels/sampling-boundary-physical.test.js', kind: 'node' });
  expect(gpu.checked).toContainEqual({ script: 'tests/kernels/q4k-batched-rows.test.js',
    says: 'q4k-batched-rows: 17544 outputs exact across 4 of 4 kernels', work: 72 });
  expect(gpu.inventory.filter(file => file.kind === 'browser')).toHaveLength(2);
  gpu.inventory.pop();
  expect(offeredSuites(repositories)[0].files).toBe(78);
  gpu.steps.at(-1).push('tests/kernels/a.test.js');
  expect(() => checkedSuites(config)).toThrow('full node GPU suite');
});

it('normalizes Windows file names and requires all files exactly once and real work only where declared', () => {
  const full = observed();
  expect(problems(full)).toEqual([]);
  expect(problems(full, false)).not.toEqual([]);
  expect(matchesInventory([...full.completed].reverse(), inventory)).toBe(false);
  for (const change of [{ listed: [] }, { total: 2 }, { completed: full.completed.slice(1) },
    { completed: [full.completed[0], ...full.completed] }, { browsers: [] }]) {
    expect(problems({ ...full, ...change })).not.toEqual([]);
  }
  for (const message of ['x skipped: no GPU', 'GPU part skipped (no f16)', '# skipped 1', '# todo 3', 'ok 1 # SKIP', 'ok 1 # TODO']) {
    expect(problems(observed({ message }))).not.toEqual([]);
  }
});

it('rejects mismatched, software and unknown browser observations even on a successful harness exit', () => {
  for (const change of [{ passed: false }, { test: 'other' }, { attentionCases: 53 }, { languageFeatures: [] }, { backend: 'metal' },
    { adapter: { ...browser.adapter, isFallbackAdapter: true } }, { adapter: { vendor: ' ', architecture: ' ' } },
    { adapter: { ...browser.adapter, description: 'softpipe' } }]) {
    expect(problems(observed({ result: { ...browser, ...change } }))).not.toEqual([]);
  }
});

it('replays failure, skip and browser records within the signed command boundary', () => {
  const install = '[node-tests] fail: install\n';
  const lines = ['GPU part skipped (no f16)', '[node-tests] ok: tests\\kernels\\a.test.js',
    '# ' + JSON.stringify(browser), '[node-tests] fail: tests/kernels/b.test.js',
    '[node-tests] ok: tests/kernels/subgroup-portability-browser.test.js', '[node-tests] failed 1/3'].join('\r\n');
  const collector = readCoverage(inventory.map(file => file.script));
  collector.write(Buffer.from(lines));
  const coverage = collector.end();
  expect(coverage.failed).toEqual([inventory[1].script]);
  expect(coverage.skippedFiles).toEqual([inventory[0].script]);
  expect(coverage.browsers.map(item => item.script)).toEqual([inventory[1].script]);
  expect(problems(coverage)).not.toEqual([]);
  const contents = Buffer.from(install + lines);
  const log = { bytes: contents.length, suiteOffset: Buffer.byteLength(install), tail: contents.toString(),
    sha256: createHash('sha256').update(contents).digest('hex') };
  const policy = { inventory, steps: [['npm', 'ci'], ['node', 'tools/run-node-tests.js', '--suite', 'gpu']] };
  verifyOutput({ policy, coverage, log }, contents);
  expect(() => verifyOutput({ policy: { ...policy, steps: policy.steps.slice(1) }, coverage, log }, contents)).toThrow('boundary');
  for (const change of [{ failed: [] }, { skippedFiles: [] }, { browsers: [] }, { total: 3 }]) {
    expect(() => verifyOutput({ policy, coverage: { ...coverage, ...change }, log }, contents)).toThrow('differ');
  }
});

it('names each required file that failed, skipped work or has no result, then the repeated and unexpected ones', () => {
  const [a, b, c] = inventory.map(file => file.script), other = 'tests/kernels/other.test.js';
  const findings = (...lines) => {
    const observer = readCoverage([a, b, c]);
    observer.write(Buffer.from(lines.join('\n')));
    return fileFindings(inventory, observer.end()).map(({ script, result }) => [script, result]);
  };
  const ok = file => '[node-tests] ok: ' + file, fail = file => '[node-tests] fail: ' + file, skips = 'GPU part skipped (no f16)';
  expect(fileFindings(inventory, observed())).toEqual([]);
  expect(findings(ok(a), skips, ok(b), fail(c))).toEqual([[b, 'skipped'], [c, 'failed']]);
  // One file can both skip work and fail. Its skip is no second result.
  expect(findings(skips, fail(a), ok(b), ok(c))).toEqual([[a, 'failed'], [a, 'skipped']]);
  expect(findings(ok(c))).toEqual([[a, 'missing'], [b, 'missing']]);
  expect(findings(ok(c), ok(a), ok(other), fail(b), ok(a))).toEqual([[b, 'failed'], [a, 'repeated'], [other, 'unexpected']]);
  // The suite never ran, so nothing is known of any file.
  expect(fileFindings(inventory, null)).toEqual([a, b, c].map(script => ({ script, result: 'missing' })));
  // A whole list with other faults has no finding and still does not pass.
  expect(fileFindings(inventory, { ...observed(), total: null })).toEqual([]);
  expect(problems({ ...observed(), total: null })).not.toEqual([]);
});
