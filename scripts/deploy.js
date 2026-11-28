#!/usr/bin/env node
// Deploy and verify exactly origin/main, as fetched now, from an isolated, ordinary checkout.
// Usage: node scripts/deploy.js [--ref <revision>] [--hosting-from <live Hosting SHA>]
import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseDeployArgs, resolveDeployRevision } from './deploy-revision.js';
import { assertSameBackend, checkHostingBase, hostingAssetDelta, MANIFEST_FILE, PRODUCTION_ORIGIN, readBackendIdentity } from './hosting-release-policy.js';

const root = resolve(import.meta.dirname, '..');
const exec = promisify(execFile);
async function run(command, args, cwd, env = {}) {
  await new Promise((done, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? done() : reject(new Error(`${command} failed (${code})`)));
  });
}
const started = performance.now();
let previousPhase = started;
function mark(step) {
  const now = performance.now();
  console.log('[deploy-timing]', JSON.stringify({
    step, seconds: Number(((now - previousPhase) / 1000).toFixed(3)),
    totalSeconds: Number(((now - started) / 1000).toFixed(3))
  }));
  previousPhase = now;
}

async function liveJson(pathname) {
  const response = await fetch(new URL(pathname, PRODUCTION_ORIGIN), {
    redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' }
  });
  if (!response.ok) throw new Error('Live release check failed: ' + pathname + ' returned ' + response.status);
  return response.json();
}

let checkout;
let hostingPublished = false;
try {
  const args = process.argv.slice(2);
  const hostingOption = args.indexOf('--hosting-from');
  const hostingBase = hostingOption < 0 ? null : args.splice(hostingOption, 2)[1];
  if (hostingOption >= 0 && !/^[0-9a-f]{40}$/.test(hostingBase ?? '')) {
    throw new Error('--hosting-from requires the exact live frontend SHA');
  }
  const { ref } = parseDeployArgs(args);
  const git = async args => (await exec('git', args, { cwd: root })).stdout;
  const revision = await resolveDeployRevision({ git, ref });
  let priorManifest, candidateManifest, backend;
  async function verifyLiveBaseline() {
    const live = await liveJson('/config/browser-bundle-manifest.json');
    if (JSON.stringify(live) !== JSON.stringify(priorManifest)) {
      throw new Error('--hosting-from does not match the live Hosting manifest; refusing to publish');
    }
  }
  if (hostingBase) {
    await checkHostingBase({ git, baseline: hostingBase, candidate: revision });
    priorManifest = JSON.parse(await git(['show', hostingBase + ':' + MANIFEST_FILE]));
    candidateManifest = JSON.parse(await git(['show', revision + ':' + MANIFEST_FILE]));
    hostingAssetDelta(priorManifest, candidateManifest);
    await verifyLiveBaseline();
    backend = readBackendIdentity(await liveJson('/pool/deployment/check'));
    // Check both deployed revisions: today's Hosting baseline may be newer than its backend.
    await checkHostingBase({ git, baseline: backend.sourceRevision, candidate: revision });
  }
  mark('resolve-release');
  console.log(`[deploy] deploying origin/main ${revision}`);
  const directory = resolve(root, '.deployment-checkouts');
  await mkdir(directory, { recursive: true });
  checkout = await mkdtemp(resolve(directory, 'release-'));
  // Fetch that exact commit, not a branch: the local `main` of a shared checkout can be commits behind.
  await run('git', ['init', '--quiet', checkout], root);
  await run('git', ['fetch', '--quiet', '--depth', '1', root, revision], checkout);
  await run('git', ['-c', 'advice.detachedHead=false', 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], checkout);
  const checkedOut = (await exec('git', ['rev-parse', 'HEAD'], { cwd: checkout })).stdout.trim();
  if (checkedOut !== revision) throw new Error(`Release checkout is at ${checkedOut}, expected ${revision}`);
  await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], checkout);
  if (!hostingBase) {
    await run('npm', ['ci', '--ignore-scripts'], resolve(checkout, 'packages/functions'));
    await run('npm', ['run', 'verify:pool'], checkout);
  }
  mark('checkout-install-and-preflight');
  await run('npm', ['run', 'prepare:hosting'], checkout);
  // The isolated flow has already prepared this payload before Cloud Build.
  // Its predeploy checks source/archive identity and exact output bytes instead
  // of copying everything again. Direct Firebase deploys keep firebase.json.
  const firebase = JSON.parse(await readFile(resolve(checkout, 'firebase.json'), 'utf8'));
  const hosting = firebase.hosting.filter(item => item.target === 'reploid');
  if (hosting.length !== 1) throw new Error('Expected one reploid Hosting target');
  hosting[0].predeploy = 'node scripts/package-hosting.js --check';
  if (hostingBase && hosting[0].rewrites.some(rule => rule.run?.pinTag || rule.function?.pinTag)) {
    throw new Error('Hosting-only release cannot publish rewrites that pin a backend');
  }
  const preparedConfig = 'firebase.prepared.json';
  await writeFile(resolve(checkout, preparedConfig), JSON.stringify(firebase, null, 2) + '\n');
  mark('hosting-prepare');
  if (!hostingBase) {
    await run('gcloud', ['builds', 'submit', '--project=reploid', '--config=deploy/cloudbuild.yaml',
      `--substitutions=COMMIT_SHA=${revision}`, '.'], checkout);
    mark('cloud-build-and-run');
  } else {
    await verifyLiveBaseline();
    assertSameBackend(backend, readBackendIdentity(await liveJson('/pool/deployment/check')));
    mark('hosting-live-preflight');
  }
  await run('firebase', ['deploy', '--config', preparedConfig, '--project', 'reploid', '--only',
    hostingBase ? 'hosting:reploid' : 'functions,firestore:indexes,firestore:rules,hosting:reploid', '--non-interactive'], checkout);
  hostingPublished = true;
  mark(hostingBase ? 'hosting-publish' : 'firebase-publish');
  // Release qualification requires a clean tree; the prepared config is deploy-only scratch.
  await rm(resolve(checkout, preparedConfig), { force: true });
  if (hostingBase) {
    const baselinePath = resolve(checkout, 'hosting-baseline.json');
    await writeFile(baselinePath, JSON.stringify(priorManifest));
    await run('npm', ['run', 'verify:browser-bundle', '--', PRODUCTION_ORIGIN, '--baseline', baselinePath], checkout);
    await run('npm', ['run', 'smoke:pool', '--', PRODUCTION_ORIGIN, '--channel=chrome', '--quick'], checkout);
    assertSameBackend(backend, readBackendIdentity(await liveJson('/pool/deployment/check')));
    console.log('[hosting-release]', JSON.stringify({ revision, hostingBase, browserBundleHash: candidateManifest.bundleHash, backend }));
  } else {
    await run('npm', ['run', 'verify:pool:release', '--', '--url', PRODUCTION_ORIGIN, '--channel=chrome'], checkout);
  }
  mark('live-verified');
  console.log(`[deploy] verified https://replo.id at ${revision}`);
  // The first-visit journeys (FIRST-01 to FIRST-04, docs/critical-user-journeys.md), walked once on the deployed page. A catalog change
  // disconnects every provider still on an older package and no other check sees it. The site is already deployed at
  // this point, so a failure is reported with what did not hold (the JSON line's `failed`), not treated as a failed deploy.
  if (!hostingBase) {
    try { await run('npm', ['run', '--silent', 'verify:public-answer', '--', '--channel=chrome'], checkout); }
    catch { console.error('[deploy] WARNING: the first-visit journey check did not pass on https://replo.id; its JSON line above lists what failed. If no public computer answered, compare the providers\' packages with the deployed model catalog.'); }
    mark('public-answer-check');
  }
} catch (error) {
  if (hostingPublished) console.error('[deploy] Firebase reported a published release, but live verification failed. No rollback was attempted.');
  console.error(`[deploy] ${error.message}`); process.exitCode = 1;
} finally {
  if (checkout) await rm(checkout, { recursive: true, force: true });
}
