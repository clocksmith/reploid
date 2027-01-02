// @vitest-environment node
// `reploid checks` between separate processes on this computer (tests/fixtures/commit-checks-cli.js), with a real git
// repository whose scripts write down GPU work as server/checks/gpu-receipt.cjs would. No GPU is opened.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { signCheck } from '../../server/checks/check-messages.js';
import { verifyReport } from '../../server/checks/check-report.js';
import { openJobKey } from '../../server/jobs/job-key.js';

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
  { submitted: 3, finished: 3 }, { said: 'answers match' }, { exit: Number(exit) }].map(item => JSON.stringify(item) + '\\n').join(''));
`;
const slowScript = `import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true });
fs.writeFileSync(path.join(process.env.REPLOID_GPU_RECEIPTS, process.pid + '.jsonl'), JSON.stringify({ script: 'slow.mjs', adapter: ${JSON.stringify(APPLE)}, fallback: false }) + '\\n' + JSON.stringify({ submitted: 9, finished: 4 }) + '\\n');
console.log('PIDS ' + [process.pid, child.pid].join(' '));
fs.writeFileSync(process.argv[2], JSON.stringify([process.pid, child.pid]));
setInterval(() => {}, 1000);`;
const envScript = `import fs from 'node:fs'; import path from 'node:path';
const { HOME, LOCALAPPDATA } = process.env;
const local = path.join(HOME, 'AppData', 'Local');
if (LOCALAPPDATA !== local || (process.platform === 'win32' && !fs.statSync(local).isDirectory())) process.exit(1);
console.log('ENV ' + JSON.stringify([Object.keys(process.env).sort(), HOME.startsWith(process.cwd().replace(/source$/, ''))]));`;
const fileName = 'tests/kernels/gpu.test.js';
/** Stands in for the project's runner. A suite's first step may leave other files and their results: ok, fail, skip or null for none. */
const runner = `const results = fs.existsSync('results.json') ? JSON.parse(fs.readFileSync('results.json', 'utf8')) : { '${fileName}': 'ok' };
if (process.argv.includes('--list')) {
  if (process.env.REPLOID_GPU_RECEIPTS || !process.env.REPLOID_CHECK_CHILDREN) process.exit(2);
  console.log(JSON.stringify(Object.keys(results))); process.exit(0);
}
${gpuScript.replace('gpu.mjs', fileName).replace('process.argv.slice(2)', '[]')}
for (const [file, result] of Object.entries(results).filter(([, value]) => value)) {
  if (result === 'skip') console.log('GPU part skipped (no f16)');
  console.log('[node-tests] ' + (result === 'fail' ? 'fail: ' : 'ok: ') + file);
}
if (Object.values(results).every(result => result === 'ok' || result === 'skip')) console.log('[node-tests] ok: ' + Object.keys(results).length + ' files');
else process.exitCode = 1;`;

beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-checks-')));
  const repository = path.join(base, 'repository');
  await fs.mkdir(repository);
  const git = (...args) => execFileSync('git', ['-C', repository, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet', '--initial-branch=main');
  await fs.mkdir(path.join(repository, 'tools'));
  await fs.writeFile(path.join(repository, 'package.json'), '{"type":"module"}');
  await fs.writeFile(path.join(repository, 'tools/run-node-tests.js'), runner);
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
/** A suite that lists each file of `results` (see `runner`) after an install step, which here writes them down. */
const listed = (results, install = `require('fs').writeFileSync('results.json', ${JSON.stringify(JSON.stringify(results))})`) => suite(
  [['node', '-e', install], ['node', 'tools/run-node-tests.js', '--suite', 'gpu']],
  { inventory: Object.keys(results).map(script => ({ script, kind: script === fileName ? 'node' : 'reference' })), checked: [{ script: fileName, says: 'answers match', work: 3 }] });
const [ranges, rows, shapes] = ['ranges', 'rows', 'shapes'].map(name => `tests/kernels/${name}.test.js`);
/** An asking computer paired with one provider for each of `computers`. */
async function paired(computers, pids = '') {
  const root = path.join(base, String(made += 1)), asker = ['--state', path.join(root, 'asker')];
  await fs.mkdir(root);
  const [{ requesterId }] = (await reploid(['id', ...asker]).ended).lines;
  const suites = path.join(root, 'suites.json');
  await fs.writeFile(suites, JSON.stringify({ schema: 'reploid.check-suites/v1', repositories: { app: { source: path.join(base, 'repository'), ref: 'refs/heads/main', suites: {
    full: suite([['node', '-e', 'if (process.env.REPLOID_GPU_RECEIPTS) process.exit(2); console.log("[node-tests] fail: install")'], ['node', 'tools/run-node-tests.js', '--suite', 'gpu']],
      { inventory: [{ script: fileName, kind: 'node' }], checked: [{ script: fileName, says: 'answers match', work: 3 }] }),
    mixed: listed({ [fileName]: 'ok', [ranges]: 'fail', [rows]: 'skip', [shapes]: null }), skipping: listed({ [fileName]: 'ok', [rows]: 'skip' }),
    whole: listed({ [fileName]: 'ok', [rows]: 'ok' }), uninstalled: listed({ [fileName]: 'ok', [rows]: 'ok' }, 'process.exit(1)'),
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
  it.runIf(!SKIP.skip)('resumes a tab after a lost cancellation reply without dispatching a second run', async () => {
    const pids = path.join(base, 'tab-cancel.json');
    const { root, asker, providers: [{ link }] } = await paired([MAC], pids);
    const [address, provider] = link.split('#'), sent = [];
    let dropped = false;
    const proxy = http.createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks), message = JSON.parse(body);
      const upstream = await fetch(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const bytes = await upstream.text();
      if (message.kind === 'run' || message.kind === 'cancel') sent.push(message);
      if (message.kind === 'cancel' && upstream.ok && !dropped) {
        dropped = true;
        response.destroy();
        return;
      }
      response.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(bytes);
    });
    const open = async args => {
      const child = reploid(['browser', ...args, ...asker]);
      const plan = await child.line(row => row.event === 'plan');
      const { origin, hash } = new URL((await child.line(row => row.event === 'browser')).url);
      const ask = async action => (await fetch(origin + '/' + action, {
        method: 'POST', headers: { origin, authorization: 'Bearer ' + hash.slice(1) }
      })).json();
      return { child, plan, ask };
    };
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const local = 'http://127.0.0.1:' + proxy.address().port + '/checks#' + provider;
      expect((await reploid(['pair', local, ...asker]).ended).code).toBe(0);
      const first = await open(['--repo', 'app', '--commit', commit, '--suite', 'slow']);
      await first.ask('run');
      await until(async () => (await first.ask('status')).checks[0].progress?.gpu?.submitted === 9);
      const started = JSON.parse(await fs.readFile(pids, 'utf8'));
      expect(started.map(alive)).toEqual([true, true]);
      await first.ask('cancel');
      await until(() => dropped);
      first.child.kill('SIGKILL');
      await first.child.ended;
      const second = await open(['--resume', first.plan.runId]);
      expect(second.plan).toEqual(first.plan);
      await until(async () => (await second.ask('status')).ended, 20_000);
      const { report } = await second.ask('save');
      expect(await verifyReport(report, { expected: first.plan.planHash })).toMatchObject({
        passed: false, checks: [{ status: 'cancelled', cleanup: { verified: true, processesGone: true, workspaceRemoved: true } }]
      });
      const cancelled = path.join(root, 'cancelled.json');
      await fs.writeFile(cancelled, JSON.stringify(report));
      expect(await reploid(['verify', cancelled, '--expect', first.plan.planHash, '--logs', root]).ended)
        .toMatchObject({ code: 1, lines: [{ passed: false, checks: [{ status: 'cancelled' }] }] });
      expect(started.map(alive)).toEqual([false, false]);
      const [job, ...cancels] = sent;
      expect(job.kind).toBe('run');
      expect(cancels.length).toBeGreaterThanOrEqual(2);
      for (const message of cancels) expect(message).toMatchObject({ kind: 'cancel', body: { job } });
      expect(await fs.readdir(path.join(root, 'owner0', 'providing', 'work'))).toEqual([]);
      expect(await fs.readdir(path.join(root, 'owner0', 'providing', 'logs'))).toEqual([job.hash.slice(7) + '.log']);
    } finally { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
  }, 60_000);

  it('retries the identical signed job after losing its acceptance and keeps one execution', async () => {
    const { root, asker, providers: [{ link }], run } = await paired([MAC]);
    const [address, provider] = link.split('#'), sent = [];
    const proxy = http.createServer(async (request, response) => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const upstream = await fetch(address, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const bytes = await upstream.text();
      if (JSON.parse(body).kind === 'run' && upstream.ok && sent.push(body) === 1) {
        response.destroy();
        return;
      }
      response.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(bytes);
    });
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    try {
      const local = `http://127.0.0.1:${proxy.address().port}/checks#${provider}`;
      expect((await reploid(['pair', local, ...asker]).ended).code).toBe(0);
      const result = await run('full').ended;
      expect(result.code).toBe(0);
      expect(sent).toHaveLength(2);
      expect(sent[0].equals(sent[1])).toBe(true);
      const { hash } = JSON.parse(sent[0]);
      expect(result.lines[0].slots[0].jobHash).toBe(hash);
      expect(await fs.readdir(path.join(root, 'owner0', 'providing', 'logs'))).toEqual([hash.slice(7) + '.log']);
      const signed = JSON.parse(await fs.readFile(result.lines.at(-1).file, 'utf8'));
      const { trail } = signed.body.checks[0].ending.body.progress;
      expect(trail.map(update => update.body.progress.step)).toEqual([0, 1, 2]);
    } finally { proxy.closeAllConnections(); await new Promise(resolve => proxy.close(resolve)); }
  }, 60_000);

  it('authorizes one immutable matrix from a local tab, survives duplicate submits and verifies every log offline', async () => {
    const windows = { ...MAC, os: 'windows', gpus: [{ backend: 'd3d12', adapters: [APPLE] }] };
    const linux = { ...MAC, os: 'linux', gpus: [{ backend: 'vulkan', adapters: [APPLE] }] };
    const { root, asker } = await paired([windows, MAC, linux]);
    const controller = reploid(['browser', '--repo', 'app', '--commit', commit, '--suite', 'full', '--need', 'windows/d3d12',
      '--need', 'macos/metal', '--need', 'linux/vulkan', ...asker]);
    const { runId, planHash } = await controller.line(row => row.event === 'plan');
    const link = new URL((await controller.line(row => row.event === 'browser')).url);
    const { origin } = link, authorization = 'Bearer ' + link.hash.slice(1);
    const ask = (action, more = {}) => fetch(origin + '/' + action, { method: 'POST', headers: { origin, authorization }, ...more });
    expect((await fetch(origin)).status).toBe(200);
    for (const change of [{ method: 'GET' }, { headers: { origin } }, { headers: { authorization } },
      { headers: { authorization, origin: 'https://elsewhere.invalid' } }, { body: '{"suite":"other"}' }]) {
      expect((await ask('run', change)).status).toBe(403);
    }
    expect(await (await ask('status')).json()).toMatchObject({ plan: { runId, planHash }, checks: [], ended: false });
    const starts = await Promise.all([ask('run'), ask('run'), ask('run')]);
    for (const response of starts) expect((await response.json()).checks).toHaveLength(3);
    controller.kill('SIGINT');
    await controller.ended;
    const resumed = await reploid(['read', runId, '--wait', ...asker]).ended;
    expect(resumed).toMatchObject({ code: 0 });
    const { file } = resumed.lines.at(-1);
    expect(resumed.lines.filter(row => row.state === 'completed')).toHaveLength(3);
    for (const row of resumed.lines.filter(item => item.state === 'completed')) {
      expect(row.files).toEqual({ listed: 1, ok: 1, failed: [], skipped: [] });
    }
    const logs = path.join(root, 'logs');
    await fs.mkdir(logs);
    for (const index of [0, 1, 2]) {
      const from = path.join(root, 'owner' + index, 'providing', 'logs');
      const files = await fs.readdir(from);
      expect(files).toHaveLength(1);
      await fs.copyFile(path.join(from, files[0]), path.join(logs, files[0]));
    }
    const verify = expected => reploid(['verify', file, '--expect', expected, '--logs', logs]).ended;
    expect(await verify(planHash)).toMatchObject({ code: 0, lines: [{ planHash, passed: true }] });
    expect(await verify('sha256:' + '0'.repeat(64))).toMatchObject({ code: 1 });
    const requester = await openJobKey(path.join(root, 'asker', 'asking', 'job-key.json'));
    const provider = await openJobKey(path.join(root, 'owner0', 'providing', 'job-key.json'));
    const signed = JSON.parse(await fs.readFile(file, 'utf8'));
    const replay = async body => verifyReport(await signCheck(requester, { kind: 'report', to: requester.keyId, body }), { expected: planHash });
    await expect(replay({ ...signed.body, checks: signed.body.checks.slice(1) })).rejects.toThrow('slots');
    for (const change of [
      p => { p.trail.pop(); }, p => { p.cleanup.verified = false; },
      p => { p.report.policy.inventory[0].kind = 'reference'; }, p => { p.report.coverage.completed = []; },
      p => { p.report.processes[0].finished = 0; }, p => { p.report.jobHash = signed.body.checks[1].job.hash; }
    ]) {
      const body = structuredClone(signed.body), slot = body.checks[0];
      change(slot.ending.body.progress);
      slot.ending = await signCheck(provider, { kind: 'update', to: requester.keyId, body: slot.ending.body });
      await expect(replay(body)).rejects.toThrow();
    }
    await fs.appendFile(path.join(logs, (await fs.readdir(logs))[0]), 'changed');
    expect(await verify(planHash)).toMatchObject({ code: 1 });
  }, 60_000);

  it('names offline the files that failed, skipped work or have no result, and leaves the signed record as it was', async () => {
    const { run, root } = await paired([MAC]), logs = path.join(root, 'owner0', 'providing', 'logs');
    const verify = async name => {
      const { planHash, file } = (await run(name).ended).lines.at(-1), signed = JSON.parse(await fs.readFile(file, 'utf8'));
      const { code, lines: [{ passed, checks: [check] }] } = await reploid(['verify', file, '--expect', planHash, '--logs', logs]).ended;
      const { outcome, reasons } = signed.body.checks[0].ending.body.progress.report;
      // The reasons are signed and compared word for word; the findings are only worked out from the evidence.
      expect(check.reasons).toEqual(reasons);
      expect(JSON.stringify(signed)).not.toContain('"findings"');
      return { file, signed, code, passed, outcome, reasons, findings: check.findings?.map(({ script, result }) => [script, result]) };
    };
    expect(await verify('whole')).toMatchObject({ code: 0, passed: true, outcome: 'passed', reasons: [], findings: [] });
    const mixed = await verify('mixed');
    expect(mixed).toMatchObject({ code: 1, passed: false, outcome: 'failed', reasons: ['node tools/run-node-tests.js --suite gpu ended with 1'],
      findings: [[ranges, 'failed'], [rows, 'skipped'], [shapes, 'missing']] });
    expect(await verify('skipping')).toMatchObject({ code: 1, passed: false, outcome: 'unverified',
      reasons: ['The suite skipped work', '1 lines of output report a skipped test'], findings: [[rows, 'skipped']] });
    // The install step failed, so the suite never started and no file has a result.
    expect(await verify('uninstalled')).toMatchObject({ code: 1, passed: false, outcome: 'failed', reasons: ['node -e process.exit(1) ended with 1'],
      findings: [[fileName, 'missing'], [rows, 'missing']] });
    // A suite without a list of files has nothing to name.
    expect((await verify('good')).findings).toBeUndefined();

    const { signed, file } = mixed, { job, ending } = signed.body.checks[0], requester = await openJobKey(path.join(root, 'asker', 'asking', 'job-key.json'));
    const replay = async checks => verifyReport(await signCheck(requester, { kind: 'report', to: requester.keyId, body: { ...signed.body, checks } }));
    const [absent] = (await replay([{ job, ending: null }])).checks;
    expect(absent).toMatchObject({ status: 'no signed ending', passed: false, reasons: [] });
    expect(absent).not.toHaveProperty('findings');
    // Nobody but the provider can take a name out of the record, and its own log contradicts it if it does.
    const edited = structuredClone(ending);
    edited.body.progress.report.coverage.failed = [];
    await expect(replay([{ job, ending: edited }])).rejects.toThrow('message hash differs');
    const provider = await openJobKey(path.join(root, 'owner0', 'providing', 'job-key.json'));
    const resigned = await signCheck(provider, { kind: 'update', to: requester.keyId, body: edited.body });
    const forged = await signCheck(requester, { kind: 'report', to: requester.keyId, body: { ...signed.body, checks: [{ job, ending: resigned }] } });
    await fs.writeFile(file, JSON.stringify(forged));
    expect(await reploid(['verify', file, '--logs', logs]).ended).toMatchObject({ code: 1, lines: [], errors: expect.stringContaining('suite results differ from the complete output') });
  }, 60_000);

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
    expect(await outcome('silent')).toMatchObject({ code: 1, outcome: 'unverified', reasons: ['gpu.mjs was not seen to finish 3 pieces of work on the physical GPU and exit cleanly'] });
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
    expect(cancelled.lines.at(-1)).toMatchObject({ state: 'cancelled', reason: 'The asking computer cancelled the check',
      cleanup: { scope: 'guard-and-observed-children', processesGone: true, workspaceRemoved: true, verified: true } });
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
    expect(lines.filter(line => line.event === 'check').at(-1)).toMatchObject({ state: 'failed', reason: 'This computer stopped during the check',
      unresolved: true, cleanup: { verified: false, scope: 'interrupted' } });
    expect((await run('good').ended).errors).toContain('No paired computer');
  }, 60_000);
});
