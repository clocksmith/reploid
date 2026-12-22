// @vitest-environment node
// What a computer that runs checks takes from the network (server/checks/check-host.js), and what the GPU record writes.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openCheckHost } from '../../server/checks/check-host.js';
import { signCheck, verifyUpdate } from '../../server/checks/check-messages.js';
import { startCheck } from '../../server/checks/check-runner.js';
import { checkedSuites } from '../../server/checks/suites.js';
import { openJobKey } from '../../server/jobs/job-key.js';

let directory, host, asker, stranger, started, finish;
const terms = { minutes: 1, gpu: false, steps: [['node', 'x.js']], checked: [], skipped: [] };
const repositories = { app: { source: 'https://example.com/app.git', ref: 'refs/heads/main', suites: { all: terms } } };
const start = ({ job }) => {
  started.push(job.jobId);
  let end; const ended = new Promise(resolve => { end = resolve; });
  finish = end;
  return { ended, cancel: () => end({ status: 'cancelled', reason: 'asked' }), halt: reason => end({ status: 'failed', reason }) };
};
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'check-host-')); started = [];
  asker = await openJobKey(path.join(directory, 'asker.json')); stranger = await openJobKey(path.join(directory, 'stranger.json'));
  host = await openCheckHost({ directory: path.join(directory, 'host'), host: '127.0.0.1', port: 0, requesters: [asker.keyId], repositories, computer: { os: 'linux', arch: 'x64', gpus: [] }, start });
});
afterEach(async () => { await host.close(); await fs.rm(directory, { recursive: true, force: true }); });

const post = async (message, headers = { 'Content-Type': 'application/json' }) => {
  const response = await fetch(host.link.split('#')[0], { method: 'POST', headers, body: typeof message === 'string' ? message : JSON.stringify(message) });
  return { status: response.status, ...await response.json() };
};
const run = (jobId = 'job', more = {}) => ({ jobId, attemptId: `${jobId}-1`, repository: 'app', commit: 'a'.repeat(40), suite: 'all', needs: { os: 'linux', gpu: null }, deadlineAt: Date.now() + 60_000, ...more });
const sign = (kind, body, { from = asker, to = host.providerId, ...more } = {}) => signCheck(from, { kind, to, body, ...more });

it('takes nothing that is not signed for it by a computer its owner named', async () => {
  const good = await sign('run', run());
  expect(await post(await sign('run', run(), { from: stranger }))).toMatchObject({ status: 403 });
  expect(await post(await sign('offer', {}, { from: stranger }))).toMatchObject({ status: 403 });
  expect(await post(await sign('run', run(), { to: stranger.keyId }))).toMatchObject({ status: 400 });
  expect(await post({ ...good, body: run('other') })).toMatchObject({ status: 400 });
  expect(await post({ ...good, from: stranger.keyId })).toMatchObject({ status: 400 });
  expect(await post(await sign('run', run(), { expiresAt: Date.now() - 1 }))).toMatchObject({ status: 400 });
  expect(await post(await sign('update', {}))).toMatchObject({ status: 400 });
  expect(await post(good, { 'Content-Type': 'text/plain' })).toMatchObject({ status: 415 });
  expect(await post(JSON.stringify('x'.repeat(70_000)))).toMatchObject({ status: 413 });
  for (const wrong of [{ commit: 'main' }, { suite: '../x' }, { command: ['rm'] }, { attemptId: '..' }, { attemptId: 'a/b' }, { jobId: '../../x' }]) expect(await post(await sign('run', run('bad', wrong)))).toMatchObject({ status: 400 });
  expect(started).toEqual([]);
});

it('takes a job once, runs one at a time, and shows it to its own asker alone', async () => {
  const first = await sign('run', run('first')), second = await sign('run', run('second'));
  expect(await post(first)).toEqual({ status: 200 });
  await post(first); await post(second);
  expect(started).toEqual(['first']);
  const read = async job => (await post(await sign('read', { jobHash: job.hash, after: 0 }))).updates;
  const [refused] = await read(second);
  expect((await verifyUpdate(refused, { job: second, index: 0, previous: null })).body.progress).toEqual({ status: 'failed', reason: 'busy' });
  finish({ status: 'completed', report: {} });
  expect((await read(first)).at(-1).body.progress.status).toBe('completed');
  expect(await post(await sign('read', { jobHash: `sha256:${'0'.repeat(64)}`, after: 0 }))).toMatchObject({ status: 404 });
  const unsent = await sign('run', run('unsent'));
  await post(await sign('cancel', { job: unsent })); await post(unsent);
  expect((await read(unsent))[0].body.progress.status).toBe('cancelled');
  expect(started).toEqual(['first']);
});

it('names its own folders and logs, and removes nothing else, whatever ids a job carries', async () => {
  const repository = path.join(directory, 'repository'), state = path.join(directory, 'state'), beside = path.join(state, 'keep.txt');
  const git = (...args) => execFileSync('git', ['-C', repository, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  await fs.mkdir(repository); await fs.mkdir(state); await fs.writeFile(beside, 'kept');
  git('init', '--quiet', '--initial-branch=main'); git('commit', '--quiet', '--allow-empty', '-m', 'one');
  const suite = { ...terms, steps: [['node', '-e', 'console.log(1)']] }, job = { ...run('x', { attemptId: '..' }), commit: git('rev-parse', 'HEAD') };
  const check = id => startCheck({ id, job, repository: { source: repository, ref: 'refs/heads/main', suites: {} }, suite, computer: { gpus: [] }, directory: state, onProgress() {} }).ended;
  expect((await check('one')).report.outcome).toBe('passed');
  expect((await check('two')).report.outcome).toBe('passed');
  // The same log is never written twice.
  expect(await check('one')).toMatchObject({ status: 'failed', reason: expect.stringContaining('EEXIST') });
  expect((await fs.readdir(state)).sort()).toEqual(['keep.txt', 'logs', 'repositories', 'work']);
  expect((await fs.readdir(path.join(state, 'logs'))).sort()).toEqual(['one.log', 'two.log']);
  expect(await fs.readdir(path.join(state, 'work'))).toEqual([]);
});

it('refuses a suites file that says less or more than it means', () => {
  const file = suite => ({ schema: 'reploid.check-suites/v1', repositories: { app: { ...repositories.app, suites: { all: suite } } } });
  expect(checkedSuites(file(terms))).toEqual(repositories);
  expect(() => checkedSuites(file({ ...terms, gpu: true }))).toThrow('names the scripts that check its answers');
  expect(() => checkedSuites(file({ ...terms, steps: ['node x.js'] }))).toThrow('each a list of arguments');
  expect(() => checkedSuites(file({ ...terms, extra: 1 }))).toThrow('takes minutes');
  expect(() => checkedSuites({ schema: 'reploid.check-suites/v1', repositories: { app: { ...repositories.app, source: '--upload-pack=x' } } })).toThrow('needs a source');
});

it('writes down the adapter each process opened, its finished work and its exit, and unknown as unknown', async () => {
  const receipts = path.join(directory, 'receipts'), fake = path.join(directory, 'fake.cjs'), script = path.join(directory, 'work.cjs');
  await fs.mkdir(receipts);
  // Stands in for the native module: a loader that fills in what dawn.node exports.
  await fs.writeFile(fake, `process.dlopen = module => { class GPUAdapter { constructor(info) { this.info = info; } requestDevice() { return 'device'; } }
    class GPUQueue { submit() {} async onSubmittedWorkDone() {} } module.exports = { globals: { GPUAdapter, GPUQueue } }; };`);
  await fs.writeFile(script, `const native = {}; process.dlopen(native, 'x.node'); const { GPUAdapter, GPUQueue } = native.exports.globals;
    for (const isFallbackAdapter of [false, true, undefined]) new GPUAdapter({ vendor: 'v', architecture: 'a', device: 'd', description: 'n', isFallbackAdapter }).requestDevice();
    const queue = new GPUQueue(); queue.submit([]); setTimeout(() => { queue.submit([]); setTimeout(() => process.exit(4), 20); }, 20);`);
  const preload = path.resolve('server/checks/gpu-receipt.cjs');
  try { execFileSync(process.execPath, ['--require', fake, '--require', preload, script], { cwd: directory, env: { ...process.env, REPLOID_GPU_RECEIPTS: receipts } }); } catch (error) { expect(error.status).toBe(4); }
  const [name] = await fs.readdir(receipts), events = (await fs.readFile(path.join(receipts, name), 'utf8')).trim().split('\n').map(text => JSON.parse(text));
  const adapter = { vendor: 'v', architecture: 'a', device: 'd', description: 'n' };
  expect(events).toEqual([...[false, true, null].map(fallback => ({ script: 'work.cjs', adapter, fallback })), { submitted: 1, finished: 0 }, { submitted: 2, finished: 2 }, { exit: 4 }]);
});
