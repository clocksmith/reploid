#!/usr/bin/env node
// Run the existing conversation acceptance on two physical hosts. Own only
// these child processes; an existing development server/tunnel is never reused.
import { hostedApiUrl } from '../shared/config/hosted-api.js';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { readFile, mkdir, writeFile, access } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { physicalWebGpuBrowserOptions, requirePhysicalMeshCrypto } from '../tests/fixtures/physical-webgpu-browser.js';
import { hostname } from 'node:os';
import { loadPairedPartitionFixture } from '../tests/fixtures/paired-partition-binding.js';
import { bindReferenceModel } from '../tests/fixtures/distributed-reference-model.js';
import { assembleIndependentReference } from '../tests/fixtures/independent-numerical-reference.js';
import referenceContract from '../tests/fixtures/distributed-reference-contract.json' with { type: 'json' };
import { resolveNumericalPolicy, numericalEvidence, requireNumericalQualification } from '../tests/fixtures/distributed-numerical-policy.js';
import { resolveServedFile } from '../server/browser-roots.js';
import { homeRedactingStream, portableEvidence } from './evidence-paths.js';

const root = resolve(import.meta.dirname, '..');
const modelArgument = process.argv.indexOf('--model');
const modelId = modelArgument < 0 ? 'qwen-3-5-0-8b-q4k-ef16-af32-vf16' : process.argv[modelArgument + 1];
if (!modelId || modelId.startsWith('--')) throw new Error('--model requires a catalog model ID');
const capacityDiagnostic = process.argv.includes('--capacity');
const recoveryDiagnostic = process.argv.includes('--recovery');
const numericalDiagnostic = process.argv.includes('--numerical-only');
const memoryDiagnostic = process.argv.includes('--memory-only');
const signalingDiagnostic = process.argv.includes('--signaling-only');
if ([capacityDiagnostic, recoveryDiagnostic, numericalDiagnostic, memoryDiagnostic, signalingDiagnostic].filter(Boolean).length > 1) {
  throw new Error('Choose one diagnostic: --capacity, --recovery, --numerical-only, --memory-only, or --signaling-only');
}
if (memoryDiagnostic && modelId !== 'qwen-3-5-0-8b-q4k-ef16-af32-vf16') {
  throw new Error('--memory-only requires the retained long-prompt model');
}
if (memoryDiagnostic && process.env.REPLOID_REQUIRE_NUMERICAL_TOLERANCE === '1') {
  throw new Error('--memory-only does not exercise numerical qualification');
}
const reverseHosts = process.argv.includes('--reverse');
const referenceHostArgument = process.argv.indexOf('--reference-host');
const referenceHost = referenceHostArgument < 0 ? null : process.argv[referenceHostArgument + 1];
if (referenceHostArgument >= 0 && (!numericalDiagnostic || !['mac', 'linux'].includes(referenceHost) || reverseHosts)) {
  throw new Error('--reference-host mac|linux requires --numerical-only and excludes --reverse');
}
const probePrompt = process.env.REPLOID_DIAGNOSTIC_PROMPT === undefined ? null : Number(process.env.REPLOID_DIAGNOSTIC_PROMPT);
const probeStep = process.env.REPLOID_DIAGNOSTIC_STEP === undefined ? null : Number(process.env.REPLOID_DIAGNOSTIC_STEP);
if ((probePrompt !== null || probeStep !== null) && (!numericalDiagnostic || referenceHost
  || !Number.isSafeInteger(probePrompt) || probePrompt < 0 || !Number.isSafeInteger(probeStep) || probeStep < 0)) {
  throw new Error('A selected numerical boundary requires --numerical-only, a prompt and step, and excludes --reference-host');
}
const localConversation = process.argv.includes('--local');
if (localConversation && process.env.REPLOID_E2E_BASE_URL) {
  throw new Error('--local owns its isolated application endpoint; omit REPLOID_E2E_BASE_URL');
}
const documentWorkload = memoryDiagnostic || numericalDiagnostic || capacityDiagnostic || signalingDiagnostic ? false
  : recoveryDiagnostic ? process.env.REPLOID_E2E_DOCUMENTS === '1'
  : process.env.REPLOID_E2E_DOCUMENTS !== '0';
const frozenWorkloads = modelId === 'qwen-3-5-0-8b-q4k-ef16-af32-vf16' && !capacityDiagnostic && !recoveryDiagnostic && !memoryDiagnostic && !signalingDiagnostic;
const standaloneControls = !capacityDiagnostic && !numericalDiagnostic && !memoryDiagnostic && !signalingDiagnostic
  && (recoveryDiagnostic ? process.env.REPLOID_E2E_CAPACITY === '1' : !frozenWorkloads);
const peer = process.env.REPLOID_TEST_PEER || 'amd-host';
// SSH starts in the peer's home directory, so the default checkout path is relative to it.
const peerRoot = process.env.REPLOID_TEST_PEER_ROOT || 'deco/reploid';
const peerBrowserOptions = physicalWebGpuBrowserOptions('linux', process.env.REPLOID_TEST_PEER_CHROMIUM_CHANNEL || 'chrome');
// Exercise the hosted conversation's normal authentication and renewable RTC
// credentials. Installed-package diagnostics retain their isolated local server.
let conversationBaseUrl = process.env.REPLOID_E2E_BASE_URL || 'https://replo.id';
const modelDirectory = process.env.DOPPLER_CHAT_MODEL_DIR
  || resolve(root, `../doppler/models/local/${modelId}`);
const referenceSource = process.env.DOPPLER_PARTITION_REFERENCE_OUT
  || resolve(root, 'tests/fixtures', referenceContract.file);
const output = resolve(process.env.REPLOID_DISTRIBUTED_OUTPUT_ROOT || resolve(root, 'artifacts/distributed'),
  new Date().toISOString().replace(/[:.]/g, '-'));
const reference = resolve(output, 'reference.json');
const children = [];
const logs = [];
const numericalPolicy = resolveNumericalPolicy({ applicable: frozenWorkloads,
  diagnostic: numericalDiagnostic, requested: process.env.REPLOID_REQUIRE_NUMERICAL_TOLERANCE });
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
let phase = 'inputs';

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(done => server.close(done));
  return port;
}
function start(command, args, options = {}) {
  const child = spawn(command, args, { cwd: root, stdio: ['pipe', 'pipe', 'pipe'], ...options });
  children.push(child);
  const log = createWriteStream(resolve(output, `${children.length}-${command === 'ssh' ? 'ssh' : 'node'}.log`));
  logs.push(log);
  child.stdout.pipe(homeRedactingStream()).pipe(log, { end: false });
  child.stderr.pipe(homeRedactingStream()).pipe(log, { end: false });
  child.stderr.on('data', bytes => process.stderr.write(bytes));
  return child;
}
function waitForLine(child, predicate, timeout = 30000) {
  return new Promise((done, reject) => {
    let pending = '';
    const timer = setTimeout(() => finish(new Error(`Timed out during ${phase}`)), timeout);
    const onExit = code => finish(new Error(`Process exited during ${phase} (${code})`));
    const onData = bytes => {
      pending += bytes;
      const lines = pending.split('\n'); pending = lines.pop();
      for (const line of lines) { const value = predicate(line); if (value) finish(null, value); }
    };
    function finish(error, value) {
      clearTimeout(timer);
      child.off('exit', onExit); child.off('error', finish); child.stdout.off('data', onData);
      error ? reject(error) : done(value);
    }
    child.on('error', finish); child.on('exit', onExit); child.stdout.on('data', onData);
  });
}
async function stopChildren() {
  for (const child of children.reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const exited = once(child, 'exit');
    child.stdin.end();
    const timer = setTimeout(() => child.kill('SIGTERM'), 1000);
    const force = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(timer); clearTimeout(force);
  }
}
let interruptedBy = null;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  interruptedBy = signal;
  for (const child of children) child.kill('SIGTERM');
});

await mkdir(output, { recursive: true });
let failure = null;
let numerical = null;
let referenceGeneration = null;
let referenceBinding = null;
let modelFixtureHost = null;
let conversationDeployment = null;
let browserDelivery = null;
let numericalReference = null;
let evaluatedReferenceSha256 = referenceContract.sha256;
const memory = [];
// Freeze identities before starting any browser, rather than relabeling a run
// with files that a developer may change while diagnosing its failure.
const [packageIdentity, bundle, profile, policy] = await Promise.all([
  'doppler-package.json', 'browser-bundle-manifest.json', 'work-profile.json', 'partition-policy.json'
].map(async file => JSON.parse(await readFile(resolveServedFile('config/' + file)))));
const browserIdentity = bundle.bundleHash;
try {
  const stored = await readFile(referenceSource);
  const bytes = stored[0] === 0x1f && stored[1] === 0x8b ? gunzipSync(stored) : stored;
  if (createHash('sha256').update(bytes).digest('hex') !== referenceContract.sha256) {
    throw new Error('The frozen numerical reference differs; refusing to replace or weaken it');
  }
  if (frozenWorkloads) {
    const oracleRoot = process.env.REPLOID_INDEPENDENT_REFERENCE_ROOT || resolve(root, '../doppler');
    const assembled = await assembleIndependentReference(JSON.parse(bytes), referenceContract.independent,
      path => readFile(resolve(oracleRoot, path)));
    const evaluated = JSON.stringify(assembled);
    numericalReference = assembled.numericalReference;
    evaluatedReferenceSha256 = createHash('sha256').update(evaluated).digest('hex');
    await writeFile(reference, evaluated);
  } else if (capacityDiagnostic) await writeFile(reference, bytes);
  referenceGeneration = JSON.parse(bytes).generation;
  if (probePrompt !== null && !JSON.parse(bytes).expected[probePrompt]?.steps[probeStep]) {
    throw new Error('Selected numerical boundary is outside the unchanged frozen reference');
  }
  const model = JSON.parse(await readFile(resolve(modelDirectory, 'manifest.json')));
  if (frozenWorkloads) referenceBinding = await loadPairedPartitionFixture({ modelDirectory,
    archivePath: resolve(root, packageIdentity.spec.startsWith('file:')
      ? packageIdentity.spec.slice('file:'.length)
      : `deploy/artifacts/doppler-gpu-${packageIdentity.version}.tgz`),
    referenceIdentity: JSON.parse(bytes).modelIdentity })
      || await bindReferenceModel(model, JSON.parse(bytes).modelIdentity);
  const catalog = JSON.parse(await readFile(resolveServedFile('config/chat-models.json'))).find(model => model.id === modelId);
  if (!catalog) throw new Error('Selected model is not in the application catalog');
  if (numericalPolicy === 'required' && !frozenWorkloads) throw new Error('This workload has no applicable frozen numerical comparison');
  if (numericalDiagnostic && !frozenWorkloads) throw new Error('--numerical-only requires the pinned frozen-reference model');
  if (createHash('sha256').update(await readFile(resolve(modelDirectory, 'manifest.json'))).digest('hex') !== catalog.identity.slice(7)) {
    throw new Error('Local model differs from the selected catalog model');
  }
  for (const shard of model.shards) await access(resolve(modelDirectory, shard.filename || shard.file));
  const port = await freePort();
  // Both hosts reach this same server through the owned SSH tunnel. Separate
  // loopback servers create separate signaling pools, even with matching bytes.
  if (localConversation) conversationBaseUrl = `http://localhost:${port}`;
  const socketPort = await freePort();
  const modelPort = await freePort();
  phase = 'physical peer application and browser';
  const code = `import { chromium } from 'playwright';
    import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
    import { createHash } from 'node:crypto'; import { once } from 'node:events';
    import { spawn } from 'node:child_process';
    import { tmpdir } from 'node:os'; import { join, resolve } from 'node:path';
    import { packageHosting } from './scripts/package-hosting.js';
    const contexts = [], profiles = [], endpoints = [], cryptoChecks = [];
    let fixture = null, application = null, snapshot = null;
    const close = async () => {
      fixture?.server.closeAllConnections(); fixture?.server.close();
      await Promise.allSettled(contexts.map(context => context.close()));
      await Promise.all(profiles.map(profile => rm(profile, { recursive: true, force: true })));
      if (application && application.exitCode === null && application.signalCode === null) {
        const exited = once(application, 'exit'); application.kill('SIGTERM');
        const force = setTimeout(() => application.kill('SIGKILL'), 5000);
        await exited; clearTimeout(force);
      }
      if (snapshot) await rm(snapshot, { recursive: true, force: true });
    };
    try {
      const bundle = JSON.parse(await readFile(resolveServedFile('config/browser-bundle-manifest.json')));
      if (bundle.bundleHash !== ${JSON.stringify(browserIdentity)}) throw Error('Physical peer browser package identity mismatch');
      const check = spawn(process.execPath, ['scripts/build-browser-bundle-manifest.js', '--check'], { stdio: 'inherit' });
      if ((await once(check, 'exit'))[0] !== 0) throw Error('Physical peer browser delivery differs from its standard package');
      snapshot = await mkdtemp(join(tmpdir(), 'reploid-physical-assets-'));
      const delivery = await packageHosting({ outputDir: join(snapshot, 'self') });
      if (delivery.bundleHash !== ${JSON.stringify(browserIdentity)}) throw Error('Physical browser changed before snapshot');
      application = spawn(process.execPath, ['server/proxy.js'], { env: { ...process.env,
        PORT: ${JSON.stringify(String(port))}, POOL_ALLOW_UNAUTHENTICATED_LOCAL: 'true', REPLOID_SKIP_CLOUD_ACCESS_BUILD: 'true',
        REPLOID_STATIC_ROOT: join(snapshot, 'self'), DECO_VISUAL_FEEDBACK: '0'
      }, stdio: ['ignore', 'pipe', 'pipe'] });
      application.stdout.pipe(process.stdout); application.stderr.pipe(process.stderr);
      await new Promise((done, reject) => {
        let output = ''; const timer = setTimeout(() => reject(Error('Physical application startup timed out')), 20000);
        application.once('error', reject); application.once('exit', code => { clearTimeout(timer); reject(Error('Physical application exited: ' + code)); });
        application.stdout.on('data', bytes => { output += bytes; if (output.includes(${JSON.stringify(`HTTP API: http://localhost:${port}`)})) { clearTimeout(timer); done(); } });
      });
      // The exact fixture normally already exists beside the peer's package.
      // Read it on that host instead of uploading the whole model before P2P.
      const directory = ${JSON.stringify(process.env.REPLOID_TEST_PEER_MODEL_DIR || null)} || join(process.cwd(), '..', 'doppler', 'models', 'local', ${JSON.stringify(modelId)});
      try {
        const bytes = await readFile(join(directory, 'manifest.json'));
        if (createHash('sha256').update(bytes).digest('hex') !== ${JSON.stringify(catalog.identity.slice(7))}) throw Error('Peer fixture model identity mismatch');
        for (const shard of JSON.parse(bytes).shards) await access(join(directory, shard.filename || shard.file));
        process.env.DOPPLER_CHAT_MODEL_DIR = directory; process.env.REPLOID_MODEL_PORT = '0';
        fixture = await import('./tests/fixtures/numerical-model-server.js');
        if (!fixture.server.listening) await once(fixture.server, 'listening');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (let index = 0; index < 3; index++) {
        const profile = await mkdtemp(join(tmpdir(), 'reploid-physical-profile-')); profiles.push(profile);
        const context = await chromium.launchPersistentContext(profile, ${JSON.stringify({ ...peerBrowserOptions, args: [...peerBrowserOptions.args, '--remote-debugging-port=0'] })});
        contexts.push(context);
        const probe = context.pages()[0] || await context.newPage();
        const probeUrl = 'http://localhost:' + ${JSON.stringify(String(port))} + '/_physical-crypto-preflight';
        await probe.route(probeUrl, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Crypto preflight</title>' }));
        await probe.goto(probeUrl);
        cryptoChecks.push(await probe.evaluate(${requirePhysicalMeshCrypto.toString()}));
        await probe.goto('about:blank');
        await probe.unroute(probeUrl);
        const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(String.fromCharCode(10));
        endpoints.push('ws://127.0.0.1:' + port + path);
      }
      console.log(JSON.stringify({ ws: endpoints[0], seed: endpoints[1], replacement: endpoints[2], fixturePort: fixture?.server.address().port || null,
        browserDelivery: { kind: 'verified-hosting-snapshot', bundleHash: delivery.bundleHash, fileCount: delivery.files.length,
          browserChannel: ${JSON.stringify(peerBrowserOptions.channel)}, browserVersion: contexts[0].browser().version(), cryptoChecks } }));
      let closing = false;
      const stop = async () => { if (closing) return; closing = true; await close(); process.exit(); };
      process.stdin.resume(); process.stdin.on('end', stop); process.on('SIGTERM', stop); process.on('SIGINT', stop);
    } catch (error) { await close(); throw error; }`;
  const remote = start('ssh', ['-o', 'BatchMode=yes', peer,
    `cd ${quote(peerRoot)} && node --input-type=module -e ${quote(code)}`]);
  const endpoints = await waitForLine(remote, line => {
    try { const value = JSON.parse(line); return value.ws ? value : null; } catch { return null; }
  });
  browserDelivery = localConversation ? endpoints.browserDelivery : { kind: 'configured-host' };
  const remoteUrl = new URL(endpoints.ws);
  const seedUrl = new URL(endpoints.seed), replacementUrl = new URL(endpoints.replacement);
  const seedSocketPort = await freePort(), replacementSocketPort = await freePort();
  modelFixtureHost = endpoints.fixturePort ? 'peer' : 'local';
  // Numerical, memory and standalone controls read each host's verified bytes.
  // Conversation acquisition still uses the ordinary peer file source below.
  const independentFixtures = frozenWorkloads || memoryDiagnostic || standaloneControls;
  const localFixturePort = endpoints.fixturePort && independentFixtures ? await freePort() : modelPort;
  if (!endpoints.fixturePort || independentFixtures) {
    phase = 'local model fixture';
    const modelServer = start(process.execPath, ['tests/fixtures/numerical-model-server.js'], { env: {
      ...process.env, DOPPLER_CHAT_MODEL_DIR: modelDirectory, REPLOID_MODEL_PORT: String(localFixturePort)
    } });
    await waitForLine(modelServer, line => line.includes(`loopback port ${localFixturePort}`));
  }
  phase = 'loopback transport';
  const tunnel = start('ssh', ['-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes',
    '-L', `${socketPort}:127.0.0.1:${remoteUrl.port}`,
    '-L', `${seedSocketPort}:127.0.0.1:${seedUrl.port}`,
    '-L', `${replacementSocketPort}:127.0.0.1:${replacementUrl.port}`,
    '-L', `${port}:127.0.0.1:${port}`,
    ...(endpoints.fixturePort ? ['-L', `${modelPort}:127.0.0.1:${endpoints.fixturePort}`]
      : ['-R', `${modelPort}:127.0.0.1:${modelPort}`]),
    peer, 'echo REPLoid_TRANSPORT_READY; cat >/dev/null']);
  await waitForLine(tunnel, line => line === 'REPLoid_TRANSPORT_READY');
  let workloads = memoryDiagnostic ? [{ mode: 'repetition', reverse: reverseHosts }, { mode: 'cancellation', reverse: reverseHosts }]
    : capacityDiagnostic ? [{ mode: 'capacity' }] : frozenWorkloads
    ? [{ mode: 'reference', direction: `${hostname()}-to-${peer.replaceAll('@', '_')}` }, { mode: 'reference', direction: `${peer.replaceAll('@', '_')}-to-${hostname()}`, reverse: true },
      { mode: 'repetition' }, { mode: 'cancellation' }] : [];
  if (numericalDiagnostic) {
    workloads = referenceHost ? [{ mode: 'reference', direction: `${referenceHost}-${referenceHost}` }]
      : workloads.filter(workload => workload.mode === 'reference');
    if (reverseHosts) workloads.reverse();
  }
  for (const workload of workloads) {
    const { mode } = workload;
    phase = mode === 'reference' ? `frozen reference ${workload.direction}` : `long-prompt ${mode}`;
    console.log(`[distributed] ${phase}: 1,420,000,000-byte budget; ${mode === 'reference' ? 'unchanged reference generation options' : mode === 'capacity' ? `${modelId}, 494-token comparison` : 'unchanged 1,588-token input'}`);
    const capture = resolve(output, mode === 'reference' ? `reference-${workload.direction}.json` : `memory-${mode}.json`);
    const check = start(process.execPath, ['tests/fixtures/browser-partition-memory-completion.js'], { env: {
      ...process.env, REPLOID_DIAGNOSTIC_REQUESTS: resolve(root, 'tests/fixtures/distributed-memory-requests.json'),
      REPLOID_CAPTURE_OUT: capture, REPLOID_MEMORY_PHASE: mode,
      REPLOID_TEST_MODEL: modelId,
      REPLOID_REFERENCE_FILE: reference, REPLOID_REFERENCE_REVERSE: workload.reverse ? '1' : '0',
      REPLOID_REFERENCE_SHA256: evaluatedReferenceSha256,
      REPLOID_REFERENCE_HOST: referenceHost || '',
      REPLOID_EXECUTOR_CDP: '1', REPLOID_EXECUTOR_WS: `ws://127.0.0.1:${socketPort}${remoteUrl.pathname}`,
      REPLOID_E2E_BASE_URL: `http://localhost:${port}`, REPLOID_MODEL_BASE_URL: `http://127.0.0.1:${localFixturePort}/`,
      REPLOID_PEER_MODEL_BASE_URL: `http://127.0.0.1:${endpoints.fixturePort || modelPort}/`
    } });
    check.stdout.pipe(process.stdout);
    const [code] = await once(check, 'exit');
    const receipt = JSON.parse(await readFile(capture));
    const cases = receipt.runs.map(run => ({ inputTokens: run.inputTokens,
      completed: run.completed === true, cancelled: run.cancelled === true, stopReason: run.stopReason }));
    if (mode === 'reference') {
      const comparisons = receipt.runs.flatMap(run => run.numerical || []);
      numerical ||= { policy: numericalPolicy, steps: 0, failed: 0, maxDifference: 0, tolerance: 0.001, directions: [] };
      const direction = { direction: workload.direction, capture, partitionHosts: receipt.partitionHosts,
        steps: comparisons.length, failed: comparisons.filter(step => !step.matches).length,
        maxDifference: Math.max(...comparisons.map(step => step.maxDifference), 0), tolerance: 0.001,
        ...(referenceHost ? { sameDevicePartitionParity: receipt.unsplitFirstDivergence?.runs[0]?.summary } : {}) };
      numerical.directions.push(direction); numerical.steps += direction.steps; numerical.failed += direction.failed;
      numerical.maxDifference = Math.max(numerical.maxDifference, direction.maxDifference);
      console.log(`[distributed] numerical (${numericalPolicy}, ${workload.direction}): ${direction.failed}/${direction.steps} exceed 0.001; maximum ${direction.maxDifference}`);
      if (numericalPolicy === 'required' && direction.failed && !numericalDiagnostic) {
        throw new Error(`Frozen numerical tolerance exceeded; inspect firstDivergence in ${capture}`);
      }
    } else {
      memory.push({ phase: mode, ok: code === 0, capture, cases,
        answersComplete: cases.length > 0 && cases.filter(run => !run.cancelled)
          .every(run => run.completed && run.stopReason === 'eos-token') });
    }
    if (code !== 0) throw new Error(`${receipt.failure?.message || `Retained ${mode} workload failed (${code})`}; inspect ${capture}`);
  }
  if (numericalPolicy === 'required' && numerical?.failed) throw new Error('Frozen numerical tolerance exceeded');
  if (!numericalDiagnostic) requireNumericalQualification(numericalPolicy, numerical, numericalReference);
  if (!capacityDiagnostic && !numericalDiagnostic && !memoryDiagnostic) {
    phase = 'conversation deployment identity';
    const applicationUrl = new URL(conversationBaseUrl);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(applicationUrl.hostname)) {
      const [deployedPackage, deployedBundle, deployedRelease] = await Promise.all([
        '/config/doppler-package.json', '/config/browser-bundle-manifest.json', hostedApiUrl('/pool/deployment/check', applicationUrl)
      ].map(async pathname => {
        const response = await fetch(new URL(pathname, applicationUrl), { signal: AbortSignal.timeout(30000) });
        if (!response.ok) throw new Error(`Conversation identity check failed (${response.status}, ${pathname})`);
        return response.json();
      }));
      if (deployedBundle.bundleHash !== browserIdentity
        || deployedPackage.name !== packageIdentity.name
        || deployedPackage.version !== packageIdentity.version
        || deployedPackage.integrity !== packageIdentity.integrity) {
        throw new Error('Hosted conversation differs from the tested ordinary package; deploy the current build first');
      }
      conversationDeployment = { sourceRevision: deployedRelease.release?.sourceRevision,
        platformRevision: deployedRelease.release?.platformRevision, browserIdentity, packageVersion: deployedPackage.version };
    }
    phase = signalingDiagnostic ? 'physical signaling interruption diagnostic'
      : recoveryDiagnostic ? 'contributor restart diagnostic' : 'conversation acceptance';
    console.log(`[distributed] ${phase}; evidence: ${output}`);
    const test = start(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'tests/playwright.config.js',
      'tests/e2e/cuj-05-multi-peer-and-split.spec.js', '--grep', 'chat-cooperative-real', '--project=chromium', `--output=${resolve(output, 'conversation')}`], { env: {
        ...process.env, DOPPLER_CHAT_MODEL_DIR: modelDirectory, DOPPLER_PARTITION_REFERENCE_OUT: '',
        REPLOID_TEST_MODEL: modelId, REPLOID_E2E_CAPACITY: standaloneControls ? '1' : '0',
        REPLOID_E2E_RECOVERY: recoveryDiagnostic ? '1' : '0',
        REPLOID_E2E_SIGNALING: signalingDiagnostic ? '1' : '0',
        REPLOID_E2E_REVERSE_HOSTS: reverseHosts ? '1' : '0',
        PLAYWRIGHT_JSON_OUTPUT_FILE: resolve(output, 'playwright.json'),
        REPLOID_EXECUTOR_CDP: '1', REPLOID_EXECUTOR_WS: `ws://127.0.0.1:${socketPort}${remoteUrl.pathname}`,
        REPLOID_E2E_BASE_URL: conversationBaseUrl, REPLOID_E2E_SKIP_LOCAL_SERVER: '1',
        REPLOID_SEED_WS: `ws://127.0.0.1:${seedSocketPort}${seedUrl.pathname}`,
        REPLOID_REPLACEMENT_WS: `ws://127.0.0.1:${replacementSocketPort}${replacementUrl.pathname}`,
        REPLOID_DIAGNOSTIC_MODEL_BASE_URL: `http://localhost:${localFixturePort}/`,
        REPLOID_DIAGNOSTIC_PEER_MODEL_BASE_URL: `http://localhost:${endpoints.fixturePort || modelPort}/`,
        REPLOID_E2E_CHROMIUM_CHANNEL: 'chrome', REPLOID_E2E_CUSTODY_TRACE: '1', REPLOID_E2E_REPLICA: '1',
        REPLOID_E2E_DOCUMENTS: documentWorkload ? '1' : '0'
      } });
    test.stdout.pipe(process.stdout);
    const [exitCode] = await once(test, 'exit');
    if (exitCode !== 0) {
      const report = JSON.parse(await readFile(resolve(output, 'playwright.json')));
      const specs = suite => [...(suite.specs || []), ...(suite.suites || []).flatMap(specs)];
      const errors = report.suites.flatMap(specs)
        .flatMap(spec => spec.tests).flatMap(test => test.results).flatMap(result => result.errors || []);
      const message = errors[0]?.message?.split('\n')[0] || `Conversation acceptance failed (${exitCode})`;
      throw new Error(`${message}; inspect ${output}`);
    }
  }
  if (memory.some(check => !check.answersComplete)) {
    throw new Error('Long-prompt generation reached the token limit; complete answers are still required');
  }
} catch (error) {
  failure = { phase, message: interruptedBy ? `Verification interrupted by ${interruptedBy}` : error.message };
  console.error(`[distributed] ${phase}: ${failure.message}`);
  process.exitCode = 1;
} finally {
  await stopChildren();
  await Promise.all(logs.map(log => new Promise(done => log.end(done))));

  await writeFile(resolve(output, 'result.json'), JSON.stringify(portableEvidence({ ok: !failure, failure, modelId, modelFixtureHost,
    conversationBaseUrl, conversationDeployment, browserDelivery,
    conversationTarget: localConversation ? 'isolated-loopback' : 'configured-host',
    scope: numericalDiagnostic ? probePrompt !== null
      ? 'Selected frozen-prompt boundary diagnostic; complete numerical and application qualification not exercised'
      : referenceHost
      ? 'Same-device partition versus unsplit fixed-token diagnostic; frozen failures retained, not release qualification'
      : 'Installed-package numerical diagnostic in both physical placements; application acceptance not exercised'
      : signalingDiagnostic ? 'Physical selective acquisition and generation during signaling loss; numerical and full application acceptance not exercised'
      : memoryDiagnostic ? 'Installed-package long-prompt memory, reuse and cancellation diagnostic; numerical and application acceptance not exercised'
      : recoveryDiagnostic ? standaloneControls
        ? 'Physical contributor restart and standalone capacity diagnostics; remaining application and numerical acceptance not exercised'
        : 'Physical contributor restart diagnostic; other acceptance categories not exercised'
      : capacityDiagnostic ? 'Installed-package capacity diagnostic; no peer acquisition proof'
      : documentWorkload ? 'Physical cooperative conversation' : 'Physical cooperative recovery diagnostic; long document workload omitted',
    documentWorkload, reverseHosts, referenceHost, probePrompt, probeStep, standaloneControls,
    frozenReferenceApplicable: frozenWorkloads,
    numericalPolicy, ...numericalEvidence(numericalPolicy, numerical, numericalReference),
    numerical, memory, package: packageIdentity, browserIdentity, peer, modelDirectory, referenceSource, referenceBinding,
    generation: { ...profile.generation, ...policy.generation, maxSeqLen: policy.maxSeqLen },
    maxGpuBufferBytes: policy.maxGpuBufferBytes, bufferPool: policy.bufferPool, referenceGeneration,
    referenceSha256: evaluatedReferenceSha256, historicalReferenceSha256: referenceContract.sha256,
    numericalReference, referenceRevision: referenceContract.revision }), null, 2));
}
