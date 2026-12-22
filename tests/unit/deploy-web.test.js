// @vitest-environment node
// scripts/cloudflare/deploy-web.js with stand-ins for git, npm and wrangler: what it runs, in which order, and that
// nothing is published unless the same packaged site passed on this computer first.
import { afterAll, describe, expect, it } from 'vitest';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const HEAD = 'a'.repeat(40), PUBLISHED = 'https://reploid-web.example.workers.dev';
const roots = [];
afterAll(() => Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))));

const TOOL = `#!/usr/bin/env node
import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path';
const command = path.basename(process.argv[1]), args = process.argv.slice(2), scenario = process.env.CASE;
const site = '.firebase-hosting/reploid';
fs.appendFileSync('pids', process.pid + '\\n');
const hang = () => { setInterval(() => {}, 1000); };
if (command !== 'git') fs.appendFileSync(process.env.TRACE, JSON.stringify([command, ...args].join(' ')) + '\\n');
if (command === 'git') {
  const checked = fs.readFileSync(process.env.TRACE, 'utf8').includes('smoke:pool');
  if (args[0] === 'status' && (scenario === 'dirty' || (scenario === 'worker-edited' && checked))) console.log(' M server/cloudflare/web/index.js');
  if (args[0] === 'rev-parse') console.log(((scenario === 'behind' && args.at(-1).includes('origin/main')) || (scenario === 'head-moved' && checked) ? 'b' : 'a').repeat(40));
}
if (command === 'npm') {
  if (args[1] === 'prepare:hosting') fs.mkdirSync(site, { recursive: true });
  if (args[1] === 'smoke:pool' && scenario === 'record-replaced') fs.writeFileSync(site + '/build.json', fs.readFileSync(site + '/build.json', 'utf8').replaceAll('a'.repeat(40), 'b'.repeat(40)));
  if (args[1] === 'smoke:pool' && scenario === (args[3].startsWith('https:') ? 'live-smoke-fails' : 'local-smoke-fails')) process.exit(1);
  if (args[1] === 'smoke:pool' && ['interrupted', 'server-ignores-stop'].includes(scenario)) { process.kill(process.ppid, 'SIGTERM'); hang(); }
  if (args[1] === 'smoke:pool' && scenario === 'server-dies') { process.kill(Number(fs.readFileSync('server', 'utf8')), 'SIGKILL'); hang(); }
}
if (command === 'wrangler' && args[0] === 'dev') {
  fs.writeFileSync('server', String(process.pid));
  if (scenario === 'server-stops') process.exit(3);
  http.createServer((request, response) => response.end(fs.readFileSync(site + request.url))).listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1');
  if (scenario === 'server-ignores-stop') process.on('SIGTERM', () => {});
  else process.on('SIGTERM', () => { fs.appendFileSync(process.env.TRACE, JSON.stringify('wrangler dev ended') + '\\n'); process.exit(0); });
}
if (command === 'wrangler' && args[0] === 'deploy') {
  if (scenario === 'publish-fails') process.exit(1);
  if (scenario === 'no-report') process.exit(0);
  fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: 'wrangler-session' }) + '\\n' + JSON.stringify({ type: 'deploy', targets: ['${PUBLISHED}'] }) + '\\n');
}
`;
// The published address answers with the build record the release packaged.
const LIVE = `import fs from 'node:fs'; const real = globalThis.fetch;
globalThis.fetch = async (url, options) => String(url).startsWith('${PUBLISHED}/')
  ? new Response(fs.readFileSync('.firebase-hosting/reploid' + new URL(url).pathname)) : real(url, options);`;

async function release(scenario, ...args) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reploid-deploy-web-'));
  roots.push(root);
  await Promise.all(['scripts/cloudflare', 'bin', 'node_modules/.bin', 'apps/poolday/config'].map(name => mkdir(path.join(root, name), { recursive: true })));
  for (const file of ['cloudflare/deploy-web.js', 'deploy-revision.js', 'build-record.js', 'hosting-release-policy.js']) {
    await cp(path.resolve('scripts', file), path.join(root, 'scripts', file));
  }
  const trace = path.join(root, 'trace.jsonl');
  await writeFile(trace, '');
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(root, 'live.mjs'), LIVE);
  await writeFile(path.join(root, 'apps/poolday/config/browser-bundle-manifest.json'), '{"bundleHash":"sha256:fixture"}');
  await writeFile(path.join(root, 'scripts/package-hosting.js'), "import fs from 'node:fs'; fs.appendFileSync(process.env.TRACE, JSON.stringify(['package-hosting', ...process.argv.slice(2)].join(' ')) + '\\n');");
  for (const file of ['bin/git', 'bin/npm', 'node_modules/.bin/wrangler']) { await writeFile(path.join(root, file), TOOL); await chmod(path.join(root, file), 0o755); }
  const env = { ...process.env, PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH, CASE: scenario, TRACE: trace };
  const { status, stdout, stderr } = await new Promise(resolve => {
    execFile(process.execPath, ['--import', './live.mjs', 'scripts/cloudflare/deploy-web.js', ...args], { cwd: root, timeout: 20000, env },
      (error, out, err) => resolve({ status: error ? error.code : 0, stdout: out, stderr: err }));
  });
  const steps = (await readFile(trace, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line).replaceAll(/127\.0\.0\.1:\d+/g, 'HERE').replace(/--port \d+/, '--port N'));
  const pids = (await readFile(path.join(root, 'pids'), 'utf8')).split('\n').filter(Boolean).map(Number);
  const alive = pids.filter(pid => { try { return process.kill(pid, 0); } catch { return false; } });
  return { status, stdout, stderr, steps, alive };
}

const REHEARSAL = ['npm run prepare:hosting',
  'wrangler dev --config deploy/cloudflare/wrangler.web.jsonc --ip 127.0.0.1 --port N --show-interactive-dev-session=false',
  'npm run verify:browser-bundle -- http://HERE --allow-local',
  'npm run smoke:pool -- http://HERE --channel=chrome --quick --allow-local --without-pool',
  'wrangler dev ended', 'package-hosting --check --require-build-record'];

describe.concurrent('releasing reploid-web', () => {
  it('rehearses on this computer and publishes nothing', async () => {
    const { status, steps, stderr, stdout } = await release('pass', '--rehearse');
    expect({ status, steps }, stderr).toEqual({ status: 0, steps: REHEARSAL });
    expect(stdout).toContain(`"rehearsed":true,"revision":"${HEAD}","bundleHash":"sha256:fixture"`);
  });

  it('publishes what it rehearsed, then checks the address wrangler reports', async () => {
    const { status, steps, stderr, stdout } = await release('pass');
    expect({ status, steps }, stderr).toEqual({ status: 0, steps: [...REHEARSAL,
      `wrangler deploy --config deploy/cloudflare/wrangler.web.jsonc --message reploid-web ${HEAD}`,
      `npm run verify:browser-bundle -- ${PUBLISHED}`, `npm run smoke:pool -- ${PUBLISHED} --channel=chrome --quick`] });
    expect(stdout).toContain(`"published":"${PUBLISHED}"`);
    expect(stdout).not.toContain('unverified');
  });

  it('says the pool is unverified when its checks were left out', async () => {
    const { status, steps, stdout } = await release('pass', '--without-pool');
    expect(status).toBe(0);
    expect(steps.at(-1)).toBe(`npm run smoke:pool -- ${PUBLISHED} --channel=chrome --quick --without-pool`);
    expect(stdout).toContain('"pool":"unverified: not checked by this release"');
  });

  it.each([['dirty', 'clean checkout', 0], ['behind', 'is behind origin/main', 0], ['server-stops', 'wrangler dev stopped (3)', 2],
    ['local-smoke-fails', 'npm run smoke:pool failed', 5], ['worker-edited', 'clean checkout', 6], ['head-moved', 'The checkout moved from', 6],
    ['record-replaced', "no longer this release's", 6]])('publishes nothing when %s', async (scenario, message, ran) => {
    const { status, steps, stderr } = await release(scenario);
    expect(status).toBe(1);
    expect(stderr).toContain(message);
    expect(stderr).not.toContain('published');
    expect(steps).toEqual(REHEARSAL.slice(0, ran));
  });

  it.each([['interrupted', 130, 'Interrupted by SIGTERM'], ['server-ignores-stop', 130, 'Interrupted by SIGTERM'], ['server-dies', 1, 'wrangler dev stopped (SIGKILL)']])(
    'leaves nothing running and publishes nothing when %s', async (scenario, code, message) => {
      const { status, stderr, steps, alive } = await release(scenario);
      expect({ status, alive }, stderr).toEqual({ status: code, alive: [] });
      expect(stderr).toContain(message);
      expect(steps.filter(step => step.startsWith('wrangler deploy'))).toEqual([]);
    }, 20000);

  it.each([['live-smoke-fails', 'The site was published, but it was not verified live', 'smoke:pool failed'],
    ['no-report', 'The site was published, but it was not verified live', 'reported no address'],
    ['publish-fails', 'the site may have changed', 'deploy --config failed (1)']])('says what is known of the site when %s', async (scenario, known, cause) => {
    const { status, stderr, stdout } = await release(scenario);
    expect(status).toBe(1);
    expect(stderr).toContain(known);
    expect(stderr).toContain(cause);
    expect(stdout).not.toContain('"published"');
  });
});
