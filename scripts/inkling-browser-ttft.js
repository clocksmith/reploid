/** Physical Chromium qualification. Use --preflight to check inputs without opening a port or browser. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileDigest } from '../server/native-file-digest.js';
import { mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { selectTaskItems, taskMessages } from './adapter-evaluation.js';
import { parseMemoryPressure, readMemoryPressureText, withinMemoryLimit } from './stage1/host-control.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = async rel => JSON.parse(await readFile(resolve(root, rel)));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const id = 'inkling-2-mini-text-bf16-af32';
const identity = 'sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17';
const warmGeneration = { prompt: 'A quiet kitchen has', maxTokens: 2 };

async function workload() {
  const model = (await read('shared/config/chat-models.json')).find(m => m.id === id && m.identity === identity);
  assert(model, 'Pinned Inkling is absent from this catalog');
  const spec = await read('shared/config/adapter-evaluations/grounded-writer-briefs-v1.json');
  const items = (await selectTaskItems(spec, resolve(root, 'docs/evidence/grounded-writer'))).slice(0, 3);
  const answers = (await readFile(resolve(root, 'docs/evidence/inkling-serving/answers.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(items.map(x => x.id), answers.map(x => x.id));
  return { model, prompts: items.map(item => ({ id: item.id, messages: taskMessages(spec, item) })), answers, maxTokens: spec.generation.maxTokens };
}

export async function verifyWeights(directory, model) {
  const files = model.source.files.filter(f => ['model-manifest', 'tokenizer', 'model-shard'].includes(f.role));
  for (const file of files) {
    const name = resolve(directory, file.path);
    assert.equal((await stat(name)).size, file.sizeBytes, name + ' byte length');
    assert.equal(await fileDigest(name, file.hashAlgorithm), file.hash, name + ' ' + file.hashAlgorithm);
  }
  return files.length;
}

export async function memoryGuard(starting = false) {
  assert(['linux', 'darwin'].includes(process.platform) && totalmem() >= 24 * 2 ** 30, 'Requires a Linux or Mac host with at least 24 GiB RAM');
  const reading = parseMemoryPressure(await readMemoryPressureText());
  const limit = process.platform === 'darwin' ? { maxPressureLevel: 'normal' } : { maxAvg10: 2 };
  assert(withinMemoryLimit(reading, limit), 'Host memory pressure: ' + JSON.stringify(reading));
  if (process.platform === 'linux') {
    const mem = await readFile('/proc/meminfo', 'utf8');
    const available = Number(/^MemAvailable:\s+(\d+)/m.exec(mem)?.[1]) * 1024;
    const minimum = starting ? 24 : 6;
    assert(available >= minimum * 2 ** 30, 'Less than ' + minimum + ' GiB of available host memory');
  }
}

// This function executes in Chromium. Its only model operations are the product provider's open and generate.
async function browserArm({ arm, model, prompts, maxTokens, warmGeneration, vendor, intervention, seed, quota }) {
  const { openWorkProvider } = await import('/apps/poolday/providers/work-provider.js');
  const { createReploidDopplerRuntimeService } = await import('/shared/infrastructure/doppler-runtime-service.js');
  const probe = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  const info = probe?.info;
  if (!info || info.vendor.toLowerCase() !== vendor || (info.isFallbackAdapter ?? probe.isFallbackAdapter) !== false
    || /swiftshader|llvmpipe/i.test(info.description)) throw Error('Required physical GPU unavailable: ' + info?.vendor);
  const service = createReploidDopplerRuntimeService();
  const sourceBase = new URL('/weights/', globalThis.location.href);
  const manifestText = await (await fetch(new URL('manifest.json', sourceBase))).text();
  let source = { manifest: JSON.parse(manifestText), manifestHash: model.identity.slice(7), manifestText, baseUrl: sourceBase.href };
  const loadOptions = structuredClone(model.loadOptions);
  let retained;
  if (intervention !== 'warm-generation') {
    const { prepareRetainedArm } = await import('/diagnostics/inkling-browser-prefetch.js');
    const { DOPPLER_MODULE_URL } = await import('/shared/config/doppler-local-models.js');
    retained = await prepareRetainedArm({ model, sourceBase, seed, intervention, quota, candidate: arm === 'candidate',
      pipeline: intervention === 'wasm-verification' && arm === 'candidate',
      runtimeRoot: new URL(DOPPLER_MODULE_URL, globalThis.location.href) });
    source = retained.source;
    loadOptions.runtimeConfig = retained.runtimeConfig;
    await globalThis.recordObservation({ event: 'retained-cache-verified', arm, verifyCachedMs: retained.verifyCachedMs });
  } else if (arm === 'candidate') loadOptions.runtimeConfig.shared.kernelWarmup = { ...loadOptions.runtimeConfig.shared.kernelWarmup, warmGeneration };
  let session, bridgeTokenizeMs = null, provider;
  const measuredService = { async open(options) {
    session = await service.open(options);
    const advanced = session.advanced;
    const timedAdvanced = Object.create(advanced, { tokenizePrompt: { value(...args) {
      const start = performance.now();
      try { return advanced.tokenizePrompt(...args); } finally { bridgeTokenizeMs = performance.now() - start; }
    } } });
    return Object.create(session, { advanced: { value: timedAdvanced } });
  } };
  const signal = new AbortController().signal;
  try {
    const start = performance.now();
    provider = await openWorkProvider({ model, source, scope: 'browser-qualification', service: measuredService, signal,
      generation: model.generation, maxOutcomeCharacters: 250000, loadOptions });
    const readyMs = performance.now() - start;
    const load = session.advanced.getStats()?.pipelineLoadTiming;
    if (!load || load.status !== 'complete') throw Error('Missing complete pipeline load evidence');
    const didWarm = load.details?.warmGeneration;
    if (arm === 'candidate' && !retained ? didWarm?.generatedTokens !== warmGeneration.maxTokens : didWarm != null)
      throw Error('Observed warm generation differs from assigned arm');
    const hardware = provider.getHardware();
    if (hardware?.vendor?.toLowerCase() !== vendor) throw Error('Loaded session GPU differs from required vendor');
    if (intervention === 'shard-prefetch' && arm === 'candidate' && !retained.counts.fullReads) throw Error('Candidate issued zero whole-shard reads');
    if (retained && retained.counts.peakConcurrentFullReads > 1) throw Error('Full-shard concurrency exceeded planned lane');
    const storage = retained ? { intervention, verification: retained.source.verification ?? null, backend: 'verified-opfs', verifyCachedMs: retained.verifyCachedMs, ...retained.counts } : null;
    const result = { arm, storage, model: provider.getIdentity(), hardware, readyMs, load, requests: [] };
    await globalThis.recordObservation({ event: 'ready', arm, readyMs, hardware, load, storage });
    for (const prompt of prompts) {
      let firstVisibleMs = null, usageAtMs = null;
      const phases = [];
      bridgeTokenizeMs = null;
      const sent = performance.now();
      const answer = await provider.generate(prompt.messages, delta => {
        if (firstVisibleMs === null && delta.trim()) firstVisibleMs = performance.now() - sent;
      }, { signal, maxOutputTokens: maxTokens, onUsage() { usageAtMs = performance.now() - sent; },
        onPhase(phase) { phases.push({ phase, atMs: performance.now() - sent }); } });
      const row = { id: prompt.id, openToVisibleMs: firstVisibleMs === null ? null : sent - start + firstVisibleMs, text: answer.content, completion: answer.completion, modelIdentity: answer.modelIdentity,
        adapterIdentities: answer.adapterIdentities, bridgeTokenizeMs, usageAtMs, firstVisibleMs, wallMs: performance.now() - sent,
        timing: answer.timing, phases };
      if (answer.modelIdentity !== model.identity || answer.adapterIdentities.length || !row.text.trim() || row.firstVisibleMs === null
        || !Number.isFinite(row.timing?.prefillMs) || !row.completion || !Number.isFinite(bridgeTokenizeMs)) throw Error('Incomplete timed generation: ' + prompt.id);
      result.requests.push(row);
      await globalThis.recordObservation({ event: 'request', arm, ...row });
    }
    return result;
  } finally { provider?.close(); await service.closeAll(); await retained?.source.storageContext.close?.(); }
}

export function compareArms(runs, answers) {
  assert(runs.length >= 2 && runs.length % 2 === 0);
  const pairs = [];
  for (let i = 0; i < runs.length; i += 2) {
    const base = runs.slice(i, i + 2).find(r => r.arm === 'base'), candidate = runs.slice(i, i + 2).find(r => r.arm === 'candidate');
    assert(base && candidate);
    assert.deepEqual(base.hardware, candidate.hardware, 'GPU identity changed between arms');
    assert.equal(base.requests.length, answers.length);
    assert.equal(candidate.requests.length, answers.length);
    if (candidate.storage?.intervention === 'shard-prefetch') {
      assert(base.storage && candidate.storage && candidate.storage.fullReads > base.storage.fullReads, 'No additional whole-shard reads from prefetch');
    }
    const requests = base.requests.map((row, j) => {
      const other = candidate.requests[j];
      assert.equal(row.id, answers[j].id);
      assert.equal(other.id, row.id);
      assert.equal(row.text, other.text, 'Output parity failed for ' + row.id);
      assert.deepEqual(row.completion, other.completion, 'Output budget, prompt or stopping changed');
      return { id: row.id, matchesNativeText: row.text === answers[j].text, firstVisibleSavedMs: row.firstVisibleMs - other.firstVisibleMs,
        wallSavedMs: row.wallMs - other.wallMs };
    });
    pairs.push({ requests,
      ...(base.storage ? { loadWeightsSavedMs: base.load.phasesMs.loadWeights - candidate.load.phasesMs.loadWeights,
        verificationSavedMs: base.storage.verifyCachedMs - candidate.storage.verifyCachedMs,
        retainedVerificationAndOpenSavedMs: base.storage.verifyCachedMs + base.readyMs - candidate.storage.verifyCachedMs - candidate.readyMs } : {}),
      readySavedMs: base.readyMs - candidate.readyMs,
      firstOpenToVisibleSavedMs: base.requests[0].openToVisibleMs - candidate.requests[0].openToVisibleMs });
  }
  return pairs;
}

/** Allocate a fresh isolated profile for each attempt. Only a launch failure may be retried. */
export async function launchFreshChromium({ launch, allocate, remove, onFailure }) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const profile = await allocate();
    try { return { browser: await launch(profile), profile }; }
    catch (error) {
      if (profile) await remove(profile);
      await onFailure(attempt, error);
      if (attempt === 2) throw error;
    }
  }
}

async function verificationOnlyArm({ arm, model, intervention, quota, seedMode }) {
  const { prepareRetainedArm } = await import('/diagnostics/inkling-browser-prefetch.js');
  const { DOPPLER_MODULE_URL } = await import('/shared/config/doppler-local-models.js');
  const retained = await prepareRetainedArm({ arm, model, intervention, quota, seedMode, candidate: arm === 'candidate', seed: true,
    sourceBase: new URL('/weights/', globalThis.location.href), runtimeRoot: new URL(DOPPLER_MODULE_URL, globalThis.location.href) });
  const source = retained.source;
  const sha = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  try {
    await globalThis.recordObservation({ event: 'retained-cache-verified', arm, verifyCachedMs: retained.verifyCachedMs });
    const manifestHash = await sha(new TextEncoder().encode(source.manifestText));
    const tokenizer = model.source.files.find(file => file.role === 'tokenizer');
    const tokenizerHash = await sha(await source.storageContext.loadAuxiliaryFile(tokenizer.path));
    if ('sha256:' + manifestHash !== model.identity || tokenizerHash !== tokenizer.hash) throw Error('Retained metadata bytes differ');
    const tails = new Uint8Array(source.manifest.shards.length);
    for (const [index, shard] of source.manifest.shards.entries()) {
      const bytes = new Uint8Array(await source.storageContext.loadShardRange(index, shard.size - 1, 1));
      if (bytes.length !== 1) throw Error('Verified shard unavailable: ' + index);
      tails[index] = bytes[0];
    }
    return { arm, verifyCachedMs: retained.verifyCachedMs, verification: source.verification ?? null,
      evidence: { model: source.modelId, manifestHash, tokenizerHash, shardCount: tails.length, tailDigest: await sha(tails),
        shardBytes: source.manifest.shards.reduce((sum, shard) => sum + shard.size, 0), backend: source.storageBackend,
        cacheState: source.cacheState, hashesTrusted: source.storageContext.hashesTrusted } };
  } finally { await source.storageContext.close(); }
}

export function compareVerificationArms(runs) {
  assert(runs.length >= 2 && runs.length % 2 === 0);
  const pairs = [];
  for (let i = 0; i < runs.length; i += 2) {
    const pair = runs.slice(i, i + 2), base = pair.find(row => row.arm === 'base'), candidate = pair.find(row => row.arm === 'candidate');
    assert(base && candidate);
    assert.deepEqual(base.evidence, candidate.evidence, 'Different retained bytes or cache semantics');
    assert.equal(candidate.verification?.method, 'blake3-wasm-workers');
    assert.equal(candidate.verification.shards, base.evidence.shardCount);
    assert.equal(candidate.verification.bytes, base.evidence.shardBytes);
    pairs.push({ verificationSavedMs: base.verifyCachedMs - candidate.verifyCachedMs });
  }
  return pairs;
}

export function chooseQuotaMode({ navigator, cdp, diskAvailable, modelBytes, overrideGiB, previousMode }) {
  const GiB = 2 ** 30, required = modelBytes + GiB;
  assert(diskAvailable > modelBytes + 4 * GiB, 'Profile volume lacks checkpoint plus 4 GiB headroom');
  const available = estimate => Number.isFinite(estimate?.quota) && Number.isFinite(estimate.usage)
    && estimate.usage >= 0 && estimate.quota - estimate.usage >= required;
  const naturalMode = available(navigator) ? 'navigator' : available(cdp) && !cdp.overrideActive ? 'cdp-natural' : null;
  if (previousMode && previousMode !== 'override') {
    assert(previousMode === 'navigator' ? available(navigator) : available(cdp) && !cdp.overrideActive, 'Paired origin lacks the same natural quota headroom');
    return previousMode;
  }
  if (naturalMode && !previousMode) return naturalMode;
  assert([24, 25, 26].includes(overrideGiB), 'Insufficient browser quota for isolated retained-cache trial');
  assert(overrideGiB * GiB >= required && diskAvailable > (overrideGiB + 4) * GiB, 'Unsafe or insufficient requested origin quota');
  return 'override';
}

async function observeQuota(page, arm, model, report, save, overrideGiB) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const origin = new URL(page.url()).origin;
    const [estimate, native, volume] = await Promise.all([page.evaluate(() => navigator.storage.estimate()),
      cdp.send('Storage.getUsageAndQuota', { origin }), statfs(tmpdir())]);
    const evidence = { event: 'opfs-quota', arm, navigator: { quota: estimate.quota, usage: estimate.usage },
      cdp: { quota: native.quota, usage: native.usage, overrideActive: native.overrideActive },
      diskAvailable: volume.bavail * volume.bsize, modelBytes: model.source.files.reduce((sum, file) => sum + file.sizeBytes, 0) };
    report.events.push(evidence);
    await save();
    const mode = chooseQuotaMode({ ...evidence, previousMode: report.opfsQuotaMode, overrideGiB });
    report.opfsQuotaMode = mode;
    evidence.mode = mode;
    if (mode === 'override') {
      const quotaSize = overrideGiB * 2 ** 30;
      await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize });
      const after = await cdp.send('Storage.getUsageAndQuota', { origin });
      evidence.overridden = { quota: after.quota, usage: after.usage, overrideActive: after.overrideActive };
      assert(after.overrideActive && after.quota === quotaSize, 'Requested origin quota was not applied');
    }
    await save();
    return mode === 'navigator' ? evidence.navigator : evidence.overridden ?? evidence.cdp;
  } finally { await cdp.detach(); }
}

async function main() {
  const { values } = parseArgs({ options: { 'model-directory': { type: 'string' }, 'host': { type: 'string' }, vendor: { type: 'string' },
    chrome: { type: 'string' }, out: { type: 'string' }, order: { type: 'string', default: 'abba' }, intervention: { type: 'string', default: 'warm-generation' },
    'verification-only': { type: 'boolean' }, 'seed-mode': { type: 'string', default: 'product-download' }, 'opfs-quota-gib': { type: 'string' }, 'chrome-arg': { type: 'string', multiple: true, default: [] }, headed: { type: 'boolean' }, preflight: { type: 'boolean' } } });
  assert(['shard-prefetch', 'wasm-verification', 'warm-generation'].includes(values.intervention), 'Unknown intervention');
  const verificationOnly = values['verification-only'] === true;
  const seedMode = values['seed-mode'];
  assert(seedMode === 'product-download' || verificationOnly && seedMode === 'verified-files',
    '--seed-mode verified-files is exclusively for the retained verification-only experiment');
  const overrideGiB = values['opfs-quota-gib'] === undefined ? null : Number(values['opfs-quota-gib']);
  assert(overrideGiB === null || verificationOnly && [24, 25, 26].includes(overrideGiB),
    '--opfs-quota-gib requires a verification-only trial and an integer from 24 through 26');
  assert(!verificationOnly || values.intervention === 'wasm-verification', '--verification-only requires --intervention wasm-verification');
  const data = await workload();
  if (values.preflight && !values['model-directory']) {
    console.log(JSON.stringify({ model: data.model.identity, verificationOnly, seedMode, prompts: verificationOnly ? [] : data.prompts.map(p => p.id), maxTokens: verificationOnly ? null : data.maxTokens, intervention: values.intervention, warmGeneration: values.intervention === 'warm-generation' ? warmGeneration : null })); return;
  }
  assert(values['model-directory'], '--model-directory required');
  if (!values.preflight) {
    assert(values.host === hostname(), '--host must exactly match this host');
    assert(values.chrome && values.out, 'Supply --chrome and --out');
    assert(verificationOnly || ['amd', 'apple'].includes(values.vendor), 'Supply --vendor amd|apple for inference');
    assert(['ab', 'ba', 'abba', 'baab'].includes(values.order), 'Use ab, ba, abba or baab');
    await memoryGuard(true);
  }
  const directory = resolve(values['model-directory']);
  const verifiedFiles = await verifyWeights(directory, data.model);
  if (values.preflight) { console.log(JSON.stringify({ verifiedFiles, model: identity })); return; }
  const { chromium } = await import('@playwright/test');
  const { createStaticFileServer } = await import(new URL('../node_modules/dopplerx/src/tooling/node-browser-command-runner.js', import.meta.url));
  const shared = resolve(root, 'shared'), dest = resolve(values.out);
  await mkdir(dest);
  const report = { schema: verificationOnly ? 'reploid.inkling-browser-retained-verification/v1' : 'reploid.inkling-browser-ttft/v1', verificationOnly, seedMode, qualified: false, started: new Date().toISOString(), hostname: hostname(),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    dirty: !!execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
    runnerSha256: hash(await readFile(fileURLToPath(import.meta.url))), runtime: await read('shared/config/doppler-package.json'),
    verifiedFiles, model: identity, generation: verificationOnly ? null : { ...data.model.generation, maxTokens: data.maxTokens }, warmGeneration: verificationOnly ? null : warmGeneration, prompts: verificationOnly ? [] : data.prompts,
    intervention: values.intervention, order: values.order, headed: !!values.headed, chromeArgs: values['chrome-arg'], events: [], runs: [] };
  const save = async () => {
    await writeFile(resolve(dest, 'pending.json'), JSON.stringify(report, null, 2) + '\n');
    await rename(resolve(dest, 'pending.json'), resolve(dest, 'report.json'));
  };
  let server, profile;
  try {
    await save();
    if (values.intervention !== 'warm-generation') {
      const fs = await statfs(tmpdir());
      assert(fs.bavail * fs.bsize > data.model.source.files.reduce((n, f) => n + f.sizeBytes, 0) + 4 * 2 ** 30, 'Need checkpoint plus 4 GiB on the profile volume');
      report.prefetchHelperSha256 = hash(await readFile(new URL('./inkling-browser-prefetch.js', import.meta.url)));
      if (values.intervention === 'wasm-verification') {
        const files = ['apps/poolday/host/model-acquisition.js', 'apps/poolday/host/verified-inkling-cache.js',
          'apps/poolday/host/blake3-file-worker.js', 'apps/poolday/host/blake3-file-digest.js', 'shared/vendor/blake3-wasm/2.1.5/browser.js'];
        report.verifierFiles = Object.fromEntries(await Promise.all(files.map(async path => [path, hash(await readFile(resolve(root, path)))])));
      }
    }
    server = await createStaticFileServer({ host: '127.0.0.1', port: 0, rootDir: shared, staticMounts: [
      { urlPrefix: '/apps/poolday', rootDir: resolve(root, 'apps/poolday') }, { urlPrefix: '/host', rootDir: resolve(root, 'apps/poolday/host') }, { urlPrefix: '/shared', rootDir: shared },
      { urlPrefix: '/weights', rootDir: directory }] });
    for (const letter of values.order) {
      await memoryGuard(true);
      const arm = letter === 'a' ? 'base' : 'candidate';
      const launch = { executablePath: values.chrome, headless: !values.headed, args: values['chrome-arg'] };
      const opened = await launchFreshChromium({
        allocate: () => values.intervention !== 'warm-generation' ? mkdtemp(resolve(tmpdir(), 'reploid-inkling-qualification-')) : null,
        remove: path => rm(path, { recursive: true, force: true }),
        launch: path => path ? chromium.launchPersistentContext(path, { ...launch, serviceWorkers: 'block' }) : chromium.launch(launch),
        onFailure: async (attempt, error) => {
          report.events.push({ event: 'launch-failure', arm, attempt, error: String(error).slice(0, 1500) });
          await save();
          if (attempt === 1) await memoryGuard(true);
        }
      });
      const { browser } = opened;
      profile = opened.profile;
      const stop = error => { report.guardError ??= String(error); void browser.close().catch(() => {}); };
      const guard = setInterval(() => { void memoryGuard().catch(stop); }, 2000);
      const timer = setTimeout(() => stop('20 minute arm timeout'), 20 * 60000);
      try {
        report.chromium = (profile ? browser.browser() : browser).version();
        const page = profile ? await browser.newPage() : await browser.newPage({ serviceWorkers: 'block' });
        const helper = profile ? await readFile(new URL('./inkling-browser-prefetch.js', import.meta.url), 'utf8') : null;
        const weightHttp = { requests: 0, ranged: 0 };
        let seeded = false;
        page.on('request', request => {
          if (new URL(request.url()).pathname.startsWith('/weights/shard_')) {
            if (seeded) report.afterVerifiedWeightHttp = (report.afterVerifiedWeightHttp ?? 0) + 1;
            weightHttp.requests++;
            if (request.headers().range) weightHttp.ranged++;
          }
        });
        page.on('pageerror', error => report.events.push({ event: 'pageerror', arm, message: error.message }));
        page.on('console', msg => {
          if (msg.type() === 'error') report.events.push({ event: 'browser-error', arm, message: msg.text().slice(0, 500) });
        });
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin !== server.baseUrl) return route.abort();
          if (url.pathname === '/diagnostics/inkling-browser-prefetch.js' && helper) return route.fulfill({ contentType: 'text/javascript', body: helper });
          if (url.pathname === '/qualification') return route.fulfill({ contentType: 'text/html', body: '<title>Inkling qualification</title>' });
          return route.continue();
        });
        await page.exposeFunction('recordObservation', async event => { if (event.event === 'retained-cache-seeded') seeded = true; report.events.push(event); await save(); });
        await page.goto(server.baseUrl + '/qualification');
        const quota = profile ? await observeQuota(page, arm, data.model, report, save, overrideGiB) : null;
        const result = await page.evaluate(verificationOnly ? verificationOnlyArm : browserArm, { arm, model: data.model, prompts: data.prompts, maxTokens: data.maxTokens,
          warmGeneration, quota, seedMode, vendor: values.vendor, intervention: values.intervention, seed: true });
        result.weightHttp = weightHttp;
        assert(!report.afterVerifiedWeightHttp, 'Retained verification or load fetched a weight shard by HTTP');
        report.runs.push(result);
        await save();
      } finally { clearTimeout(timer); clearInterval(guard); await browser.close();
        if (profile) { await rm(profile, { recursive: true, force: true }); profile = null; }
      }
      if (report.runs.length % 2 === 0) report.pairs = verificationOnly ? compareVerificationArms(report.runs) : compareArms(report.runs, data.answers);
    }
    report.completed = true;
  } catch (error) { report.error = String(error); process.exitCode = 1; }
  finally { await server?.close(); if (profile) await rm(profile, { recursive: true, force: true }); await save(); }
  console.log(JSON.stringify({ completed: !!report.completed, pairs: report.pairs, error: report.guardError || report.error, directory: dest }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
