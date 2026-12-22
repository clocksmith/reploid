// @vitest-environment node
// `reploid checks` between separate processes on this computer (tests/fixtures/commit-checks-cli.js), with a real git
// repository whose scripts write down GPU work as server/checks/gpu-receipt.cjs would. No GPU is opened.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CLI = path.resolve('tests/fixtures/commit-checks-cli.js');
const APPLE = { vendor: 'apple', architecture: 'metal-3', device: 'm', description: 'Metal' };
const RADEON = { vendor: 'amd', architecture: 'rdna-3', device: 'r', description: 'radv' };
const MAC = { os: 'macos', arch: 'arm64', gpus: [{ backend: 'metal', adapters: [APPLE] }] };
const LINUX = { os: 'linux', arch: 'x64', gpus: [{ backend: 'vulkan', adapters: [RADEON] }] };
const SKIP = { skip: process.platform === 'win32' };
const running = new Set();
let base, commit, outside, made = 0;

/** A script of the repository under test; `gpu` is written the way the preload writes it. */
const gpuScript = `import fs from 'node:fs'; import path from 'node:path';
const [adapter = process.env.TEST_NONE, fallback = 'false', exit = '0'] = process.argv.slice(2);
const own = { darwin: ${JSON.stringify(APPLE)}, other: ${JSON.stringify(RADEON)} };
fs.writeFileSync(path.join(process.env.REPLOID_GPU_RECEIPTS, process.pid + '.jsonl'), [{ script: 'gpu.mjs', adapter: own[adapter] ?? own.darwin, fallback: JSON.parse(fallback) },
  { submitted: 3, finished: 3 }, { exit: Number(exit) }].map(item => JSON.stringify(item) + '\\n').join(''));
console.log('answers match');`;
const slowScript = `import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'inherit' });
fs.writeFileSync(path.join(process.env.REPLOID_GPU_RECEIPTS, process.pid + '.jsonl'), JSON.stringify({ script: 'slow.mjs', adapter: ${JSON.stringify(APPLE)}, fallback: false }) + '\\n' + JSON.stringify({ submitted: 9, finished: 4 }) + '\\n');
console.log('PIDS ' + [process.pid, child.pid].join(' '));
fs.writeFileSync(process.argv[2], JSON.stringify([process.pid, child.pid]));
setInterval(() => {}, 1000);`;
const envScript = `console.log('ENV ' + JSON.stringify([Object.keys(process.env).sort(), process.env.HOME.startsWith(process.cwd().replace(/source$/, ''))]));`;

beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-checks-')));
  const repository = path.join(base, 'repository');
  await fs.mkdir(repository);
  const git = (...args) => execFileSync('git', ['-C', repository, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  for (const [name, text] of [['gpu.mjs', gpuScript], ['slow.mjs', slowScript], ['env.mjs', envScript]]) await fs.writeFile(path.join(repository, name), text);
  git('add', '.'); git('commit', '--quiet', '-m', 'one'); commit = git('rev-parse', 'HEAD');
  git('checkout', '--quiet', '-b', 'fork'); await fs.writeFile(path.join(repository, 'gpu.mjs'), 'process.exit(0)');
  git('commit', '--quiet', '-am', 'outside main'); outside = git('rev-parse', 'HEAD'); git('checkout', '--quiet', 'main');
});
afterEach(() => Promise.all([...running].map(child => { child.kill('SIGKILL'); return child.ended; })));
afterAll(() => fs.rm(base, { recursive: true, force: true }));

function reploid(args, { computer = MAC } = {}) {
  const child = spawn(process.execPath, ['--no-warnings', CLI, ...args], { env: { ...process.env, SECRET_TOKEN: 'do-not-pass', REPLOID_TEST_COMPUTER: JSON.stringify(computer) } });
  running.add(child);
  const lines = [], waiting = new Set();
  let partial = '', errors = '';
  const wake = () => { for (const check of waiting) check(); };
  child.stderr.on('data', chunk => { errors += chunk; });
  child.stdout.on('data', chunk => {
    const parts = (partial + chunk).split('\n');
    partial = parts.pop(); lines.push(...parts.filter(Boolean).map(text => JSON.parse(text))); wake();
  });
  child.ended = new Promise(resolve => child.on('close', (code, signal) => { running.delete(child); resolve({ code: code ?? signal, lines, errors }); wake(); }));
  child.line = match => new Promise((resolve, reject) => {
    const check = () => {
      const found = lines.find(match);
      if (!found && running.has(child)) return;
      waiting.delete(check);
      if (found) resolve(found); else reject(new Error(`ended first: ${JSON.stringify(lines)} ${errors}`));
    };
    waiting.add(check); check();
  });
  return child;
}

const suite = (steps, more = {}) => ({ minutes: 1, gpu: true, steps, checked: [{ script: 'gpu.mjs', says: 'answers match', work: 3 }], skipped: ['skipped ('], ...more });
/** An asking computer paired with one provider for each of `computers`. */
async function paired(computers, pids = '') {
  const root = path.join(base, String(made += 1)), asker = ['--state', path.join(root, 'asker')];
  await fs.mkdir(root);
  const [{ requesterId }] = (await reploid(['id', ...asker]).ended).lines;
  const suites = path.join(root, 'suites.json');
  await fs.writeFile(suites, JSON.stringify({ schema: 'reploid.check-suites/v1', repositories: { app: { source: path.join(base, 'repository'), ref: 'refs/heads/main', suites: {
    good: suite([['node', 'gpu.mjs']]), other: suite([['node', 'gpu.mjs', 'other']]), software: suite([['node', 'gpu.mjs', 'darwin', 'true']]),
    unknown: suite([['node', 'gpu.mjs', 'darwin', 'null']]), silent: suite([['node', 'env.mjs']]), broken: suite([['node', 'gpu.mjs'], ['node', '-e', 'process.exit(3)'], ['node', 'gpu.mjs']]),
    skips: suite([['node', 'gpu.mjs'], ['node', '-e', 'console.log("x.test: skipped (no GPU)")']]), slow: suite([['node', 'slow.mjs', pids || 'pids.json']]),
    plain: suite([['node', 'env.mjs']], { gpu: false, checked: [] }) } } } }));
  const providers = [];
  for (const [index, computer] of computers.entries()) {
    const start = (port = '0') => reploid(['provide', '--allow', requesterId, '--port', port, '--suites', suites, '--state', path.join(root, `owner${index}`)], { computer });
    const provider = start(), { link } = await provider.line(line => line.event === 'providing');
    expect(await reploid(['pair', link, ...asker]).ended).toMatchObject({ code: 0, lines: [{ event: 'paired', computer }] });
    providers.push({ provider, link, restart: () => start(new URL(link).port) });
  }
  return { root, asker, requesterId, providers, run: (name, ...more) => reploid(['run', '--repo', 'app', '--commit', commit, '--suite', name, ...more, ...asker]) };
}
const alive = pid => { try { return process.kill(pid, 0); } catch { return false; } };
const until = async (test, ms = 10_000) => { for (const end = Date.now() + ms; !await test(); await new Promise(done => setTimeout(done, 25))) if (Date.now() > end) throw new Error('waited too long'); };

describe('checks of one commit on paired computers', () => {
  it('passes only where each asked system ran it on its own physical GPU, in one report anyone can check', async () => {
    const { run, root } = await paired([MAC, LINUX]);
    const mixed = await run('good', '--need', 'macos/metal', '--need', 'linux/vulkan').ended;
    // The script reports the Mac's GPU on both, so the Linux computer cannot show its own.
    expect(mixed.code).toBe(1);
    expect(mixed.lines.at(-1)).toMatchObject({ event: 'report', commit, passed: false, checks: [{ needs: { os: 'macos', gpu: 'metal' }, passed: true }, { needs: { os: 'linux', gpu: 'vulkan' }, passed: false }] });
    const one = await run('good', '--need', 'macos/metal').ended, { file } = one.lines.at(-1);
    expect(one).toMatchObject({ code: 0, errors: '' });
    expect(await reploid(['verify', file]).ended).toMatchObject({ code: 0, lines: [{ commit, passed: true }] });
    const report = JSON.parse(await fs.readFile(file, 'utf8')), forged = path.join(root, 'forged.json');
    report.body.checks[0].ending.body.progress.report.commit = outside;
    await fs.writeFile(forged, JSON.stringify(report));
    expect(await reploid(['verify', forged]).ended).toMatchObject({ code: 1, lines: [] });
    expect((await run('good', '--need', 'windows/d3d12').ended).errors).toContain('No paired computer that is free for it runs good of app on windows/d3d12');
  }, 60_000);

  it('says why anything less is not a pass, and gives the commands nothing of its user', async () => {
    const { run, asker, providers: [{ provider }], root } = await paired([MAC]);
    const outcome = async name => { const { code, lines } = await run(name).ended; return { code, ...lines.filter(line => line.event === 'check').at(-1) }; };
    expect(await outcome('other')).toMatchObject({ code: 1, outcome: 'unverified' });
    expect(await outcome('software')).toMatchObject({ code: 1, outcome: 'unverified' });
    expect(await outcome('unknown')).toMatchObject({ code: 1, outcome: 'unverified' });
    expect(await outcome('silent')).toMatchObject({ code: 1, outcome: 'unverified', reasons: ['gpu.mjs was not seen to finish 3 pieces of work on the physical GPU and exit cleanly', 'gpu.mjs did not report: answers match'] });
    expect(await outcome('skips')).toMatchObject({ code: 1, outcome: 'unverified', reasons: ['1 lines of output report a skipped test'] });
    expect(await outcome('broken')).toMatchObject({ code: 1, outcome: 'failed', reasons: ['node -e process.exit(3) ended with 3'] });
    const plain = await run('plain').ended, { file } = plain.lines.at(-1);
    expect(plain.code).toBe(0);
    const { tail } = JSON.parse(await fs.readFile(file, 'utf8')).body.checks[0].ending.body.progress.report.log;
    const [names, ownHome] = JSON.parse(tail.slice(4));
    expect(ownHome).toBe(true);
    expect(names).not.toContain('SECRET_TOKEN');
    const elsewhere = await reploid(['run', '--repo', 'app', '--commit', outside, '--suite', 'good', ...asker]).ended;
    expect(elsewhere.lines.find(line => line.state === 'failed').reason).toContain(`${outside} is not in refs/heads/main of app`);
    expect(await fs.readdir(path.join(root, 'owner0', 'providing', 'work'))).toEqual([]);
    provider.kill('SIGINT');
    expect(await provider.ended).toMatchObject({ code: 0, errors: '' });
  }, 60_000);

  it.runIf(!SKIP.skip)('goes on without its asker, and a cancellation is answered only when every process has ended', async () => {
    const pids = path.join(base, 'cancel.json'), { run, asker } = await paired([MAC], pids);
    const asking = run('slow'), { runId } = await asking.line(line => line.progress?.gpu?.submitted === 9);
    asking.kill('SIGINT');
    expect((await asking.ended).code).toBe(130);
    const started = JSON.parse(await fs.readFile(pids, 'utf8'));
    expect(started.map(alive)).toEqual([true, true]);
    const cancelled = await reploid(['cancel', runId, ...asker]).ended;
    // The child ignores SIGTERM, so it is ended the hard way before the answer is signed.
    expect(started.map(alive)).toEqual([false, false]);
    expect(cancelled).toMatchObject({ code: 0, errors: '' });
    expect(cancelled.lines.at(-1)).toMatchObject({ state: 'cancelled', reason: 'The asking computer cancelled the check' });
  }, 60_000);

  it.runIf(!SKIP.skip)('leaves nothing running when its computer is killed, and says so once back', async () => {
    const pids = path.join(base, 'killed.json'), { run, providers: [{ provider, restart }] } = await paired([MAC], pids);
    const asking = run('slow');
    await asking.line(line => line.progress?.gpu);
    const started = JSON.parse(await fs.readFile(pids, 'utf8'));
    provider.kill('SIGKILL');
    await until(() => !started.some(alive));
    const back = restart();
    await back.line(line => line.event === 'providing');
    const { code, lines } = await asking.ended;
    expect(code).toBe(1);
    expect(lines.filter(line => line.event === 'check').at(-1)).toMatchObject({ state: 'failed', reason: 'This computer stopped during the check' });
  }, 60_000);
});
