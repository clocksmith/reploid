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
async function browserArm({ arm, model, prompts, maxTokens, warmGeneration, vendor, intervention, seed }) {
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
  if (intervention === 'shard-prefetch') {
    const { prepareRetainedArm } = await import('/diagnostics/inkling-browser-prefetch.js');
    const { DOPPLER_MODULE_URL } = await import('/shared/config/doppler-local-models.js');
    retained = await prepareRetainedArm({ model, sourceBase, seed, candidate: arm === 'candidate',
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
    if (retained && arm === 'candidate' && !retained.counts.fullReads) throw Error('Candidate issued zero whole-shard reads');
    if (retained && retained.counts.peakConcurrentFullReads > 1) throw Error('Full-shard concurrency exceeded planned lane');
    const storage = retained ? { backend: 'verified-opfs', verifyCachedMs: retained.verifyCachedMs, ...retained.counts } : null;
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
    if (base.storage || candidate.storage) {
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
        retainedVerificationAndOpenSavedMs: base.storage.verifyCachedMs + base.readyMs - candidate.storage.verifyCachedMs - candidate.readyMs } : {}),
      readySavedMs: base.readyMs - candidate.readyMs,
      firstOpenToVisibleSavedMs: base.requests[0].openToVisibleMs - candidate.requests[0].openToVisibleMs });
  }
  return pairs;
}

async function main() {
  const { values } = parseArgs({ options: { 'model-directory': { type: 'string' }, 'host': { type: 'string' }, vendor: { type: 'string' },
    chrome: { type: 'string' }, out: { type: 'string' }, order: { type: 'string', default: 'abba' }, intervention: { type: 'string', default: 'warm-generation' },
    'chrome-arg': { type: 'string', multiple: true, default: [] }, headed: { type: 'boolean' }, preflight: { type: 'boolean' } } });
  assert(['shard-prefetch', 'warm-generation'].includes(values.intervention), 'Unknown intervention');
  const data = await workload();
  if (values.preflight && !values['model-directory']) {
    console.log(JSON.stringify({ model: data.model.identity, prompts: data.prompts.map(p => p.id), maxTokens: data.maxTokens, intervention: values.intervention, warmGeneration: values.intervention === 'warm-generation' ? warmGeneration : null })); return;
  }
  assert(values['model-directory'], '--model-directory required');
  if (!values.preflight) {
    assert(values.host === hostname(), '--host must exactly match this host');
    assert(values.chrome && values.out && ['amd', 'apple'].includes(values.vendor), 'Supply --chrome, --out and --vendor amd|apple');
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
  const report = { schema: 'reploid.inkling-browser-ttft/v1', qualified: false, started: new Date().toISOString(), hostname: hostname(),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    dirty: !!execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
    runnerSha256: hash(await readFile(fileURLToPath(import.meta.url))), runtime: await read('shared/config/doppler-package.json'),
    verifiedFiles, model: identity, generation: { ...data.model.generation, maxTokens: data.maxTokens }, warmGeneration, prompts: data.prompts,
    intervention: values.intervention, order: values.order, headed: !!values.headed, chromeArgs: values['chrome-arg'], events: [], runs: [] };
  const save = async () => {
    await writeFile(resolve(dest, 'pending.json'), JSON.stringify(report, null, 2) + '\n');
    await rename(resolve(dest, 'pending.json'), resolve(dest, 'report.json'));
  };
  let server, profile;
  try {
    await save();
    if (values.intervention === 'shard-prefetch') {
      const fs = await statfs(tmpdir());
      assert(fs.bavail * fs.bsize > data.model.source.files.reduce((n, f) => n + f.sizeBytes, 0) + 4 * 2 ** 30, 'Need checkpoint plus 4 GiB on the profile volume');
      profile = await mkdtemp(resolve(tmpdir(), 'reploid-inkling-qualification-'));
      report.prefetchHelperSha256 = hash(await readFile(new URL('./inkling-browser-prefetch.js', import.meta.url)));
    }
    server = await createStaticFileServer({ host: '127.0.0.1', port: 0, rootDir: shared, staticMounts: [
      { urlPrefix: '/apps/poolday', rootDir: resolve(root, 'apps/poolday') }, { urlPrefix: '/shared', rootDir: shared },
      { urlPrefix: '/weights', rootDir: directory }] });
    for (const letter of values.order) {
      await memoryGuard(true);
      const arm = letter === 'a' ? 'base' : 'candidate';
      const launch = { executablePath: values.chrome, headless: !values.headed, args: values['chrome-arg'] };
      const browser = profile ? await chromium.launchPersistentContext(profile, { ...launch, serviceWorkers: 'block' }) : await chromium.launch(launch);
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
        await page.exposeFunction('recordObservation', async event => { if (event.event === 'retained-cache-verified') seeded = true; report.events.push(event); await save(); });
        await page.goto(server.baseUrl + '/qualification');
        const result = await page.evaluate(browserArm, { arm, model: data.model, prompts: data.prompts, maxTokens: data.maxTokens,
          warmGeneration, vendor: values.vendor, intervention: values.intervention, seed: !report.runs.length });
        result.weightHttp = weightHttp;
        assert(!report.afterVerifiedWeightHttp, 'Retained load fetched a weight shard by HTTP');
        report.runs.push(result);
        await save();
      } finally { clearTimeout(timer); clearInterval(guard); await browser.close(); }
      if (report.runs.length % 2 === 0) report.pairs = compareArms(report.runs, data.answers);
    }
    report.completed = true;
  } catch (error) { report.error = String(error); process.exitCode = 1; }
  finally { await server?.close(); if (profile) await rm(profile, { recursive: true, force: true }); await save(); }
  console.log(JSON.stringify({ completed: !!report.completed, pairs: report.pairs, error: report.guardError || report.error, directory: dest }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
