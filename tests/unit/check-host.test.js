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
import { removeWorkspace, shortenTemporaryPath } from '../../server/checks/check-workspace.js';
import { composeReport, verifyReport } from '../../server/checks/check-report.js';
import { judgeCheck } from '../../server/checks/check-verdict.js';
import { startGroup } from '../../server/checks/process-group.js';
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
}, 20_000);

it.runIf(process.platform === 'linux')('keeps Chrome temporary files in the workspace and clears its private short link on restart', async () => {
  const state = path.join(directory, 'long-provider-path-'.repeat(5));
  const folder = path.join(state, 'work', 'check-test'), temporary = path.join(folder, 'tmp'), env = {};
  await fs.mkdir(temporary, { recursive: true });
  await shortenTemporaryPath(folder, env);
  const root = path.dirname(env.TMPDIR);
  try {
    expect(env.TMP).toBe(env.TEMP);
    expect(env.TMP).toBe(env.TMPDIR);
    expect(Buffer.byteLength(env.TMPDIR)).toBeLessThan(32);
    expect((await fs.stat(root)).mode & 0o077).toBe(0);
    expect(await fs.realpath(env.TMPDIR)).toBe(await fs.realpath(temporary));
    await fs.writeFile(path.join(env.TMP, 'profile'), 'created');
    const restarted = await openCheckHost({ directory: state, host: '127.0.0.1', port: 0,
      requesters: [asker.keyId], repositories, computer: { os: 'linux', arch: 'x64', gpus: [] }, start });
    await restarted.close();
    for (const file of [folder, root, env.TMP]) await expect(fs.lstat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.mkdir(temporary, { recursive: true });
    await shortenTemporaryPath(folder, env);
    const marker = path.join(folder, '.temporary-root'), owner = await fs.readFile(marker);
    await fs.unlink(marker);
    for (const missing of ['absent', 'empty']) {
      if (missing === 'empty') await fs.writeFile(marker, '');
      await expect(removeWorkspace(folder)).rejects.toThrow('Unexpected temporary directory');
      expect((await fs.lstat(env.TMP)).isSymbolicLink()).toBe(true);
      expect((await fs.lstat(folder)).isDirectory()).toBe(true);
    }
    await fs.writeFile(marker, owner);
    await fs.unlink(env.TMP);
    await fs.symlink(directory, env.TMP);
    await expect(removeWorkspace(folder)).rejects.toThrow('Unexpected temporary link');
    expect(await fs.readlink(env.TMP)).toBe(directory);
    await fs.unlink(env.TMP);
    await removeWorkspace(folder);
    await expect(fs.lstat(root)).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.mkdir(temporary, { recursive: true });
    await removeWorkspace(folder);
    await expect(fs.lstat(folder)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it('refuses a suites file that says less or more than it means', () => {
  const file = suite => ({ schema: 'reploid.check-suites/v1', repositories: { app: { ...repositories.app, suites: { all: suite } } } });
  expect(checkedSuites(file(terms))).toEqual(repositories);
  expect(() => checkedSuites(file({ ...terms, gpu: true }))).toThrow('names the scripts that check its answers');
  for (const checked of [['x.js'], [{ script: 'x.js', says: 'ok 1 - x', work: 1 }], [{ script: 'x.js', says: '', work: 5 }]]) expect(() => checkedSuites(file({ ...terms, gpu: true, checked }))).toThrow('{ script, says, work }');
  expect(() => checkedSuites(file({ ...terms, steps: ['node x.js'] }))).toThrow('each a list of arguments');
  expect(() => checkedSuites(file({ ...terms, extra: 1 }))).toThrow('takes minutes');
  expect(() => checkedSuites({ schema: 'reploid.check-suites/v1', repositories: { app: { ...repositories.app, source: '--upload-pack=x' } } })).toThrow('needs a source');
});

it('passes only a named test that said so after real work on a known physical GPU', () => {
  const gpu = { vendor: 'intel', architecture: 'gen-12lp', device: 'uhd', description: 'Mesa' };
  const judge = ({ adapter = gpu, fallback = false, inventory = adapter, skipped = 0, others = [], ...process } = {}) => judgeCheck({ steps: [{ command: 'node', ended: 0 }], skipped,
    processes: [{ script: 'x.js', adapters: [{ adapter, fallback }], finished: 5, exit: 0, said: ['ok 1 - adds'], ...process }, ...others], gpus: [{ backend: 'vulkan', adapters: [inventory] }], backend: 'vulkan',
    checked: [{ script: 'x.js', says: 'ok 1 - adds', work: 5 }] }).outcome;
  expect(judge()).toBe('passed');
  const blank = { vendor: '', architecture: '', device: '', description: '' };
  for (const wrong of [{ fallback: null }, { fallback: true }, { adapter: blank }, { adapter: { ...gpu, vendor: 'google', device: 'SwiftShader Device' } }, { adapter: { ...gpu, description: 'llvmpipe (LLVM 19)' } }, { adapter: { ...gpu, description: 'Software Rasterizer' } }, { adapter: { ...gpu, device: 'software-renderer' } },
    { adapter: { ...gpu, vendor: 'microsoft', device: 'Microsoft Basic Render Driver' } }, { inventory: { ...gpu, device: 'other' } }, { finished: 1 }, { exit: null }, { exit: 1 }, { script: 'y.js' }, { said: [] }, { skipped: 1 },
    // The words came from another process, or from one that did too little work.
    { said: [], others: [{ script: 'y.js', adapters: [], finished: 0, exit: 0, said: ['ok 1 - adds'] }] }, { said: [], others: [{ script: 'x.js', adapters: [{ adapter: gpu, fallback: false }], finished: 1, exit: 0, said: ['ok 1 - adds'] }] }]) {
    expect([wrong, judge(wrong)]).toEqual([wrong, 'unverified']);
  }
});

it('knows one GPU listed under two backends only by the backend the process asked for', () => {
  const gpu = { vendor: 'amd', architecture: 'gcn', device: 'radeon', description: 'driver 32' };
  const judge = (asked, backends = ['d3d12', 'vulkan']) => judgeCheck({ steps: [], skipped: 0, backend: 'd3d12', checked: [{ script: 'x.js', says: 'ok', work: 2 }],
    processes: [{ script: 'x.js', adapters: [{ adapter: gpu, backend: asked, fallback: false }], finished: 2, exit: 0, said: ['ok'] }], gpus: backends.map(backend => ({ backend, adapters: [gpu] })) }).outcome;
  expect([judge('d3d12'), judge('vulkan'), judge(null), judge(null, ['d3d12']), judge('d3d12', ['vulkan'])]).toEqual(['passed', 'unverified', 'unverified', 'passed', 'unverified']);
});

it('judges a report by its evidence, not by what a computer signed about it', async () => {
  const provider = stranger, plain = await sign('run', run(), { to: provider.keyId }), onGpu = await sign('run', run('gpu', { needs: { os: 'linux', gpu: 'vulkan' } }), { to: provider.keyId });
  const evidence = { repository: 'app', commit: run().commit, suite: 'all', backend: null, computer: { os: 'linux', gpus: [] }, checked: [], processes: [], skipped: { count: 0 }, steps: [{ command: 'node x.js', ended: 0 }], outcome: 'passed', reasons: [] };
  const ending = (job, report) => signCheck(provider, { kind: 'update', to: asker.keyId, body: { jobHash: job.hash, index: 0, previous: null, progress: { status: 'completed', report } } });
  const report = async (more, job = plain) => composeReport(asker, [{ job, ending: more && await ending(job, { ...evidence, ...more }) }]);
  expect(await verifyReport(await report({}))).toMatchObject({ passed: true, checks: [{ passed: true, reasons: [] }] });
  expect(await verifyReport(await report(null))).toMatchObject({ passed: false, checks: [{ status: 'no signed ending' }] });
  expect(await verifyReport(await report({ steps: [{ command: 'node x.js', ended: 1 }], outcome: 'failed' }))).toMatchObject({ passed: false });
  for (const lie of [{ steps: [{ command: 'node x.js', ended: 1 }] }, { skipped: { count: 5 } }]) await expect(report(lie)).rejects.toThrow("an ending claims passed where its evidence shows");
  await expect(report({ commit: 'b'.repeat(40) })).rejects.toThrow('describes another check');
  for (const gap of [{ steps: [] }, { steps: [{ command: 'node x.js' }] }, { skipped: { count: null } }, { skipped: { count: -1 } }, { skipped: null }, { processes: null }, { processes: [{ adapters: [], submitted: 1, finished: 2, said: [] }] }, { processes: [{ adapters: [], submitted: 1, finished: 1 }] },
    { computer: { os: 'linux' } }, { checked: null }]) await expect(report(gap), JSON.stringify(gap)).rejects.toThrow('an ending does not');
  const adapter = { vendor: 'intel', architecture: 'g', device: 'uhd', description: 'Mesa' }, checked = [{ script: 'x.js', says: 'ok', work: 3 }];
  const gpu = { backend: 'vulkan', computer: { os: 'linux', gpus: [{ backend: 'vulkan', adapters: [adapter] }] }, checked, processes: [{ script: 'x.js', adapters: [{ adapter, backend: null, fallback: false }], submitted: 3, finished: 3, said: ['ok'], exit: 0 }] };
  expect(await verifyReport(await report(gpu, onGpu))).toMatchObject({ passed: true });
  for (const gap of [{ checked: [], processes: [] }, { checked: [{ ...checked[0], work: 1 }] }, { checked: [{ ...checked[0], says: ' ' }] }]) await expect(report({ ...gpu, ...gap }, onGpu)).rejects.toThrow('does not name the scripts');
  const whole = await report({}), signed = body => signCheck(asker, { kind: 'report', to: asker.keyId, body });
  await expect(verifyReport(await signed({ ...whole.body, passed: false }))).rejects.toThrow('another outcome');
  await expect(verifyReport(await signed({ ...whole.body, note: 'x' }))).rejects.toThrow('other fields');
  await expect(verifyReport(await signed({ ...whole.body, checks: [...whole.body.checks, ...whole.body.checks] }))).rejects.toThrow('listed twice');
});

it('answers a job whose deadline has passed or is out of reach without starting it', async () => {
  for (const deadlineAt of [Date.now() - 1, Date.now() + 24 * 60 * 60_000]) {
    const late = await sign('run', run(`late-${deadlineAt}`, { deadlineAt }));
    await post(late);
    expect((await post(await sign('read', { jobHash: late.hash, after: 0 }))).updates[0].body.progress).toEqual({ status: 'failed', reason: 'Its deadline has passed or is too far away' });
  }
  expect(started).toEqual([]);
});

it('requires a leased job for the pinned Doe commit on an approved platform before checkout', async () => {
  await host.close();
  const offered = checkedSuites(JSON.parse(await fs.readFile('docs/examples/fawn-gpu-suites.json', 'utf8')));
  const computer = { os: 'linux', arch: 'x64', gpus: [{ backend: 'vulkan', adapters: [] }] };
  host = await openCheckHost({ directory: path.join(directory, 'doe'), host: '127.0.0.1', port: 0,
    requesters: [asker.keyId], repositories: offered, computer, start });
  const terms = { repository: 'fawn', suite: 'doe', needs: { os: 'linux', gpu: 'vulkan' }, commit: offered.fawn.suites.doe.doe.commit };
  const { epoch, suites } = (await post(await sign('offer', {}))).body;
  const lease = { epoch: epoch + 1, runId: 'doe', slot: 0, policyHash: suites[0].policyHash, planHash: 'sha256:' + 'a'.repeat(64) };
  for (const job of [run('unleased', terms), run('wrong', { ...terms, commit: 'b'.repeat(40), lease })]) {
    const request = await sign('run', job);
    expect(await post(request)).toEqual({ status: 200 });
    const { updates } = await post(await sign('read', { jobHash: request.hash, after: 0 }));
    expect(updates[0].body.progress).toMatchObject({ status: 'failed', reason: expect.stringMatching(/leased check of the pinned commit/) });
  }
  expect(started).toEqual([]);
});

it.runIf(process.platform !== 'win32')('gives a stopped command time to end by itself, and says that nothing is left', async () => {
  const note = path.join(directory, 'ended.txt'), ready = Promise.withResolvers();
  const script = `process.on('SIGTERM', () => setTimeout(() => { require('fs').writeFileSync(${JSON.stringify(note)}, 'by itself'); process.exit(0); }, 200)); setInterval(() => {}, 1000); console.log('ready');`;
  const group = startGroup(process.execPath, ['-e', script], { cwd: directory, env: process.env, onOutput: () => ready.resolve() });
  await ready.promise; await group.stop();
  expect(await group.ended).toEqual({ ended: 0, clear: true });
  expect(await fs.readFile(note, 'utf8')).toBe('by itself');
}, 20_000);

it('writes down the adapter and backend each process opened, all its finished work and its exit, and unknown as unknown', async () => {
  const receipts = path.join(directory, 'receipts'), fake = path.join(directory, 'fake.cjs'), script = path.join(directory, 'work.cjs');
  await fs.mkdir(receipts);
  // Stands in for the native module: a loader that fills in what dawn.node exports. Each queue answers a little later.
  await fs.writeFile(fake, `process.dlopen = module => {
    class GPUAdapter { constructor(isFallbackAdapter) { this.info = { vendor: 'v', architecture: 'a', device: 'd', description: 'n', isFallbackAdapter }; } async requestDevice() { return { queue: new GPUQueue() }; } }
    class GPUQueue { submit() {} onSubmittedWorkDone() { return new Promise(done => setTimeout(done, 20)); } }
    class GPU { async requestAdapter(value) { return new GPUAdapter(value); } }
    module.exports = { create: () => new GPU(), globals: { GPU, GPUAdapter, GPUQueue } }; };`);
  await fs.writeFile(script, `const native = {}; process.dlopen(native, 'x.node'); const { create } = native.exports;
    (async () => {
      const queues = [];
      for (const [flags, fallback] of [[['backend=vulkan'], false], [[], true], [undefined, undefined]]) queues.push((await (await create(flags).requestAdapter(fallback)).requestDevice()).queue);
      for (let i = 0; i < 6; i++) queues[i % 2].submit([{}]);
      queues[0].submit([]); console.log('two: passed # SKIP'); process.stdout.write(Buffer.from('bytes')); process.stdout.write('one: pas'); console.log('sed, all of it'); console.log('one: passed'); console.log('not one: passed');
      setTimeout(() => process.exit(4), 120);
    })();`);
  const preload = path.resolve('server/checks/gpu-receipt.cjs');
  try { execFileSync(process.execPath, ['--require', fake, '--require', preload, script], { cwd: directory, env: { ...process.env, REPLOID_GPU_RECEIPTS: receipts, REPLOID_GPU_SAYS: JSON.stringify(['one: passed', 'two: passed', 'three']) } }); } catch (error) { expect(error.status).toBe(4); }
  const [name] = await fs.readdir(receipts), events = (await fs.readFile(path.join(receipts, name), 'utf8')).trim().split('\n').map(text => JSON.parse(text));
  const adapter = { vendor: 'v', architecture: 'a', device: 'd', description: 'n' };
  expect(events).toEqual([...[['vulkan', false], [null, true], [null, null]].map(([backend, fallback]) => ({ script: 'work.cjs', adapter, backend, fallback })),
    { submitted: 1, finished: 0 }, { said: 'one: passed' }, { submitted: 6, finished: 6 }, { exit: 4 }]);
});

it('consumes an offered epoch once and fences a changed attempt, slot, or cancellation before launch', async () => {
  const offer = async () => (await post(await sign('offer', {}))).body;
  const { epoch, suites } = await offer();
  const lease = { epoch, runId: 'matrix', slot: 0, policyHash: suites[0].policyHash, planHash: 'sha256:' + 'b'.repeat(64) };
  const job = await sign('run', run('first', { lease }));
  await post(job);
  expect(await post(job)).toEqual({ status: 200 });
  const next = (await offer()).epoch;
  expect(next).toBeGreaterThan(epoch);
  const changed = await sign('run', run('swapped', { lease: { ...lease, epoch: next } }));
  for (const stale of [changed, await sign('run', run('first', { attemptId: 'second', lease })),
    await sign('run', run('late', { lease: { ...lease, slot: 1 } }))]) {
    expect(await post(stale)).toMatchObject({ status: 409 });
    expect(await post(await sign('cancel', { job: stale }))).toMatchObject({ status: 409 });
  }
  expect(host.running()).toBe(true);
  await post(await sign('cancel', { job }));
  const unsent = await sign('run', run('unsent', { lease: { ...lease, slot: 1, epoch: next } }));
  expect(await post(await sign('cancel', { job: unsent }))).toEqual({ status: 200 });
  await post(unsent);
  const replaced = await sign('run', { ...unsent.body, attemptId: 'replacement' });
  expect(await post(replaced)).toMatchObject({ status: 409 });
  expect(started).toEqual(['first']);
});
