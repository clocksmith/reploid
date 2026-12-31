#!/usr/bin/env node
/**
 * Release reploid-web, the public site from Cloudflare alone (server/cloudflare/catscan.json), from a clean checkout with
 * its packages installed. The site is packaged once, served on this computer by wrangler and checked there. It is
 * published only if the commit, the checkout and the packaged site are still what was checked, and the published address
 * is then checked the same way.
 *
 *   node scripts/cloudflare/deploy-web.js --rehearse        package, serve here and check; publish nothing
 *   node scripts/cloudflare/deploy-web.js [--without-pool]  the same, then publish origin/main and check it live
 *
 * --without-pool: the pool's checks are not run on the published site, whose pool features stay unverified. A rehearsal
 * never runs them: no API is bound on this computer.
 */
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveDeployRevision } from '../deploy-revision.js';
import { BUILD_RECORD_PATH, writeBuildRecord } from '../build-record.js';
import { MANIFEST_FILE } from '../hosting-release-policy.js';

const root = path.resolve(import.meta.dirname, '../..');
const wrangler = path.join(root, 'node_modules/.bin/wrangler');
const CONFIG = 'deploy/cloudflare/wrangler.web.jsonc';
const SITE = '.firebase-hosting/reploid';
const START_MS = 60000;
const LIVE_MS = 60000;
const STOP_MS = 5000;

const git = async args => (await promisify(execFile)('git', args, { cwd: root })).stdout.trim();
const environment = extra => ({ ...process.env, WRANGLER_SEND_METRICS: 'false', ...extra });

// Ctrl+C, or a request to stop, ends what is running here and then this script.
const interrupted = new AbortController();
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => interrupted.abort(new Error(`Interrupted by ${name}`)));

/** Starts a command in a process group of its own, so that stopping it also stops what it started (wrangler's server, a browser). */
function start(command, args, env) {
  const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'], env: environment(env), detached: true });
  const signalGroup = name => { try { return process.kill(-child.pid, name); } catch { return false; /* The group has ended. */ } };
  let stopping = null;
  return {
    /** Resolves with the exit code, or with what ended it instead. */
    ended: new Promise(resolve => {
      child.on('error', error => resolve(error.message));
      child.on('exit', (code, signal) => resolve(code ?? signal));
    }),
    stop() {
      return stopping ??= (async () => {
        signalGroup('SIGTERM');
        for (const until = Date.now() + STOP_MS; signalGroup(0) && Date.now() < until;) await delay(50);
        signalGroup('SIGKILL');
        await this.ended;
      })();
    }
  };
}

async function run(command, args, { env, signal = interrupted.signal } = {}) {
  signal.throwIfAborted();
  const child = start(command, args, env);
  const stop = () => { void child.stop(); };
  signal.addEventListener('abort', stop, { once: true });
  const code = await child.ended;
  signal.removeEventListener('abort', stop);
  if (signal.aborted) { await child.stop(); throw signal.reason; }
  if (code !== 0) throw new Error(`${path.basename(command)} ${args[0]} ${args[1] ?? ''} failed (${code})`);
}

/** Resolves once `origin` serves this release's build record; rejects after `timeoutMs` or when `signal` aborts. */
async function serves(origin, record, timeoutMs, signal = interrupted.signal) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(new URL(BUILD_RECORD_PATH, `${origin}/`), { redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), headers: { 'Cache-Control': 'no-cache' } });
      const served = response.ok ? await response.json() : null;
      if (served?.commit === record.commit && served.deployedAt === record.deployedAt) return;
      last = served ? `it serves ${served.commit} of ${served.deployedAt}` : `status ${response.status}`;
    } catch (error) { last = error.message; }
    signal.throwIfAborted();
    await delay(500);
  }
  throw new Error(`${origin} does not serve this release: ${last}`);
}

async function check(origin, { withoutPool, local = false, signal }) {
  const here = local ? ['--allow-local'] : [];
  await run('npm', ['run', 'verify:browser-bundle', '--', origin, ...here], { signal });
  await run('npm', ['run', 'smoke:pool', '--', origin, '--channel=chrome', '--quick', ...here, ...(withoutPool ? ['--without-pool'] : [])], { signal });
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  await new Promise(resolve => { server.close(resolve); });
  return port;
}

/** Serves the packaged site from this computer as the Worker would, and checks it there. */
async function rehearse(record) {
  const port = await freePort(), origin = `http://127.0.0.1:${port}`;
  const server = start(wrangler, ['dev', '--config', CONFIG, '--ip', '127.0.0.1', '--port', String(port), '--show-interactive-dev-session=false']);
  // A server that stops ends the checks still running against it.
  const gone = new AbortController();
  void server.ended.then(code => gone.abort(new Error(`wrangler dev stopped (${code})`)));
  const signal = AbortSignal.any([interrupted.signal, gone.signal]);
  try {
    await serves(origin, record, START_MS, signal);
    await check(origin, { withoutPool: true, local: true, signal });
  } finally { await server.stop(); }
}

/** Throws unless the checkout is clean and, with a `revision`, still at it. Resolves with its commit. */
async function cleanCheckout(revision) {
  if (await git(['status', '--porcelain=v1', '--untracked-files=no'])) throw new Error('Release from a clean checkout');
  const head = await git(['rev-parse', 'HEAD']);
  if (revision && head !== revision) throw new Error(`The checkout moved from ${revision} to ${head} during the release`);
  return head;
}

/**
 * The rehearsal takes a while, and wrangler builds the Worker again from the checkout when it publishes: what is there
 * must still be what was checked, the Worker's source and configuration as well as the packaged files.
 */
async function assertUnchanged(revision, record) {
  await run(process.execPath, ['scripts/package-hosting.js', '--check', '--require-build-record']);
  const packaged = JSON.parse(await readFile(path.join(root, SITE, BUILD_RECORD_PATH), 'utf8'));
  if (!isDeepStrictEqual(packaged, record)) throw new Error(`The packaged ${BUILD_RECORD_PATH} is no longer this release's`);
  await cleanCheckout(revision);
}

// How far publication got, for what a failure can say: 'not started', 'unknown' while wrangler runs, then 'done'.
let publication = 'not started';

/** Publishes the packaged site and resolves with the address wrangler reports for it. */
async function publish(revision) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'reploid-web-release-'));
  const report = path.join(directory, 'wrangler.ndjson');
  try {
    publication = 'unknown';
    await run(wrangler, ['deploy', '--config', CONFIG, '--message', `reploid-web ${revision}`], { env: { WRANGLER_OUTPUT_FILE_PATH: report } });
    publication = 'done';
    const lines = (await readFile(report, 'utf8').catch(() => '' /* No report: refused below. */)).split('\n').filter(Boolean).map(line => JSON.parse(line));
    const target = lines.findLast(line => line.type === 'deploy')?.targets?.find(value => URL.canParse(value) && value.startsWith('https://'));
    if (!target) throw new Error('wrangler reported no address for the published site');
    return new URL(target).origin;
  } finally { await rm(directory, { recursive: true, force: true }); }
}

try {
  const { values } = parseArgs({ options: { rehearse: { type: 'boolean', default: false }, 'without-pool': { type: 'boolean', default: false } } });
  const revision = await cleanCheckout();
  if (!values.rehearse) await resolveDeployRevision({ git, ref: revision });
  await run('npm', ['run', 'prepare:hosting']);
  const { bundleHash } = JSON.parse(await readFile(path.join(root, MANIFEST_FILE), 'utf8'));
  const record = await writeBuildRecord(path.join(root, SITE), { commit: revision, bundleHash });
  await rehearse(record);
  await assertUnchanged(revision, record);
  console.log('[deploy-web]', JSON.stringify({ rehearsed: true, revision, bundleHash }));
  if (!values.rehearse) {
    const origin = await publish(revision);
    await serves(origin, record, LIVE_MS);
    await check(origin, { withoutPool: values['without-pool'] });
    console.log('[deploy-web]', JSON.stringify({ published: origin, revision, bundleHash, ...(values['without-pool'] ? { pool: 'unverified: not checked by this release' } : {}) }));
  }
} catch (error) {
  if (publication === 'done') console.error('[deploy-web] The site was published, but it was not verified live. No rollback was attempted.');
  if (publication === 'unknown') console.error('[deploy-web] Publishing did not finish: the site may have changed. Check the Worker before another release.');
  console.error(`[deploy-web] ${error.message}`);
  process.exitCode = interrupted.signal.aborted ? 130 : 1;
}
