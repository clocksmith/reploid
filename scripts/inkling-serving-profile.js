/** Matched same-host Chromium vs Node Inkling profiling with 64-token output budgets. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { selectTaskItems, taskMessages } from './adapter-evaluation.js';
import { launchFreshChromium, memoryGuard, verifyWeights } from './inkling-browser-ttft.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = async rel => JSON.parse(await readFile(resolve(root, rel), 'utf8'));
const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const id = 'inkling-2-mini-text-bf16-af32';
const identity = 'sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17';
const maxTokens = 64;

const FULL_BUDGET_PROMPTS = [
  {
    id: 'prompt:64tok-tech',
    kind: 'full-64-token-budget',
    messages: [{
      role: 'user',
      content: 'Write a continuous technical explanation of how a browser WebGPU tensor runtime stages weights, verifies file digests, compiles WGSL compute shaders, and executes prefill and autoregressive token decode.'
    }]
  },
  {
    id: 'prompt:64tok-count',
    kind: 'full-64-token-budget',
    messages: [{
      role: 'user',
      content: 'Count upward in English words starting from one, separating each number with a comma and a space, and continue without stopping early.'
    }]
  }
];

async function buildWorkload() {
  const model = (await readJson('shared/config/chat-models.json')).find(m => m.id === id && m.identity === identity);
  assert(model, 'Pinned Inkling is absent from catalog');
  const spec = await readJson('shared/config/adapter-evaluations/grounded-writer-briefs-v1.json');
  const items = (await selectTaskItems(spec, resolve(root, 'docs/evidence/grounded-writer'))).slice(0, 3);
  const answers = (await readFile(resolve(root, 'docs/evidence/inkling-serving/answers.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(items.map(x => x.id), answers.map(x => x.id));
  const prompts = [
    ...items.map((item, i) => ({ id: item.id, kind: 'grounded-writer-reference', expectedReferenceText: answers[i].text, messages: taskMessages(spec, item) })),
    ...FULL_BUDGET_PROMPTS
  ];
  return { model, prompts, maxTokens };
}

async function readSysMemory() {
  const meminfo = await readFile('/proc/meminfo', 'utf8');
  const memAvailableBytes = Number(/^MemAvailable:\s+(\d+)/m.exec(meminfo)?.[1] || 0) * 1024;
  let gttUsedBytes = null;
  try {
    for (const card of await readdir('/sys/class/drm')) {
      if (!/^card\d+$/.test(card)) continue;
      const total = Number((await readFile(`/sys/class/drm/${card}/device/mem_info_gtt_total`, 'utf8').catch(() => '0')).trim());
      if (total > 50e9) {
        gttUsedBytes = Number((await readFile(`/sys/class/drm/${card}/device/mem_info_gtt_used`, 'utf8')).trim());
        break;
      }
    }
  } catch {}
  return { memAvailableBytes, gttUsedBytes };
}

async function readProcessTreeRssBytes(rootPids) {
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
    const children = new Map(), rssByPid = new Map();
    for (const line of out.trim().split('\n')) {
      const [pidStr, ppidStr, rssStr] = line.trim().split(/\s+/);
      const pid = Number(pidStr), ppid = Number(ppidStr), rss = Number(rssStr) * 1024;
      if (!Number.isFinite(pid) || !Number.isFinite(rss)) continue;
      rssByPid.set(pid, rss);
      if (!children.has(ppid)) children.set(ppid, []);
      children.get(ppid).push(pid);
    }
    const seen = new Set(), queue = [...rootPids];
    let totalRss = 0;
    while (queue.length) {
      const pid = queue.shift();
      if (seen.has(pid)) continue;
      seen.add(pid);
      totalRss += rssByPid.get(pid) || 0;
      for (const child of children.get(pid) || []) queue.push(child);
    }
    return { processCount: seen.size, rssBytes: totalRss };
  } catch { return { processCount: 0, rssBytes: 0 }; }
}

async function readSelfVmHwmBytes() {
  const status = await readFile('/proc/self/status', 'utf8').catch(() => '');
  const kb = Number(/^VmHWM:\s+(\d+)\s+kB/m.exec(status)?.[1] || 0);
  return kb * 1024;
}

async function runNodeArm({ model, directory, prompts }) {
  await memoryGuard(true);
  const sysBefore = await readSysMemory();
  const verifyStart = performance.now();
  const verifiedFiles = await verifyWeights(directory, model);
  const verifyCachedMs = performance.now() - verifyStart;

  const { createNativeGpuHost } = await import('../server/native-gpu-host.js');
  const { createNativeWholeModel } = await import('../server/native-whole-model.js');
  const { createReploidDopplerRuntimeService } = await import('../shared/infrastructure/doppler-runtime-service.js');
  const doppler = await import('dopplerx/compat');
  const pin = await readJson('shared/config/doppler-package.json');
  assert.equal(doppler.DOPPLER_VERSION, pin.version);
  const tooling = await import(new URL('tooling/node-file-fetch.js', import.meta.resolve('dopplerx/compat')));
  tooling.installNodeFileFetchShim();

  const gpu = createNativeGpuHost(() => import('webgpu'));
  const nodeModel = { ...model, adapters: [], generation: { ...model.generation, maxTokens, temperature: 0, topK: 1, topP: 1, repetitionPenalty: 1, useChatTemplate: true } };
  const service = createReploidDopplerRuntimeService({ loadModule: async () => doppler, expectedVersion: doppler.DOPPLER_VERSION });
  let session = null;
  const wrappedService = {
    ...service,
    async open(options) { session = await service.open(options); return session; }
  };
  let access = null;
  const provider = createNativeWholeModel({
    model: nodeModel,
    modelDirectory: directory,
    service: wrappedService,
    nativeGpu: async request => { access = await gpu.open(request); return access; }
  });

  let peakSysMemDelta = 0, peakGttDelta = 0, peakRss = 0;
  const sampler = setInterval(async () => {
    const sys = await readSysMemory();
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    peakSysMemDelta = Math.max(peakSysMemDelta, sysBefore.memAvailableBytes - sys.memAvailableBytes);
    if (sysBefore.gttUsedBytes !== null && sys.gttUsedBytes !== null) {
      peakGttDelta = Math.max(peakGttDelta, sys.gttUsedBytes - sysBefore.gttUsedBytes);
    }
  }, 500);

  const requests = [];
  let readyMs = 0, load = null, hardware = null;
  try {
    const openStart = performance.now();
    await provider.contribute(true);
    readyMs = performance.now() - openStart;
    load = session?.advanced?.getStats?.()?.pipelineLoadTiming ?? null;
    hardware = provider.getState()?.hardware ?? session?.deviceInfo ?? null;
    console.error(`[profile] node ready in ${readyMs.toFixed(0)}ms (verify=${verifyCachedMs.toFixed(0)}ms)`);

    for (const prompt of prompts) {
      let firstVisibleMs = null;
      const sent = performance.now();
      const answer = await provider.generate(prompt.messages, delta => {
        if (firstVisibleMs === null && delta.trim()) firstVisibleMs = performance.now() - sent;
      }, { signal: new AbortController().signal, maxOutputTokens: maxTokens });
      const wallMs = performance.now() - sent;
      const timing = answer.timing ?? null;
      const generatedTokenCount = answer.completion?.generatedTokenCount ?? timing?.generatedTokenCount ?? null;
      const decodeMs = timing?.decodeMs ?? null;
      requests.push({
        id: prompt.id,
        kind: prompt.kind,
        firstVisibleMs,
        wallMs,
        openToVisibleMs: verifyCachedMs + readyMs + (sent - openStart - readyMs) + firstVisibleMs,
        promptTokenCount: answer.completion?.promptTokenCount ?? null,
        generatedTokenCount,
        stopReason: answer.completion?.stopReason ?? null,
        decodeTokPerSec: generatedTokenCount && decodeMs ? Number((generatedTokenCount / (decodeMs / 1000)).toFixed(2)) : null,
        timing,
        completion: answer.completion ?? null,
        modelIdentity: answer.modelIdentity,
        textSha256: sha256(answer.content),
        text: answer.content
      });
    }
  } finally {
    clearInterval(sampler);
    await provider.close().catch(() => {});
    await service.closeAll().catch(() => {});
    await gpu.close().catch(() => {});
  }
  const sysAfter = await readSysMemory();
  const vmHwmBytes = await readSelfVmHwmBytes();
  return {
    arm: 'node',
    runtimeVersion: doppler.DOPPLER_VERSION,
    hardware,
    verifiedFiles,
    stagingMs: 0,
    verifyCachedMs,
    readyMs,
    reopenMs: verifyCachedMs + readyMs,
    openToFirstVisibleMs: verifyCachedMs + readyMs + requests[0].firstVisibleMs,
    load,
    memory: {
      vmHwmBytes,
      peakRssBytes: Math.max(peakRss, process.memoryUsage().rss),
      peakHostMemAvailableDropBytes: peakSysMemDelta,
      peakGttDeltaBytes: peakGttDelta,
      finalMemUsage: process.memoryUsage(),
      hostBefore: sysBefore,
      hostAfter: sysAfter
    },
    requests
  };
}

async function browserArmEval({ arm, model, prompts, maxTokens, vendor, concurrency, pipeline }) {
  const { openWorkProvider } = await import('/apps/poolday/providers/work-provider.js');
  const { createReploidDopplerRuntimeService } = await import('/shared/infrastructure/doppler-runtime-service.js');
  const { retainedModelSource } = await import('/apps/poolday/host/model-acquisition.js');
  const { DOPPLER_MODULE_URL } = await import('/shared/config/doppler-local-models.js');

  const probe = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  const info = probe?.info;
  if (!info || info.vendor.toLowerCase() !== vendor || (info.isFallbackAdapter ?? probe.isFallbackAdapter) !== false
    || /swiftshader|llvmpipe/i.test(info.description)) throw Error('Required physical GPU unavailable: ' + info?.vendor);

  const service = createReploidDopplerRuntimeService();
  const sourceBase = new URL('/weights/', globalThis.location.href);
  const runtimeRoot = new URL(DOPPLER_MODULE_URL, globalThis.location.href);
  const cache = await import(new URL('./storage/model-cache.js', runtimeRoot));

  const stageStart = performance.now();
  const seeded = await cache.ensureModelCachedSource(model.id, sourceBase.href.replace(/\/$/, ''), null, { expectedManifestHash: model.identity });
  if (!seeded?.cached) throw Error('Cannot stage verified Inkling files: ' + seeded?.error);
  await seeded.storageContext?.close?.();
  const stagingMs = performance.now() - stageStart;

  await globalThis.recordObservation({ event: 'retained-cache-seeded', arm, stagingMs });

  const verifyStart = performance.now();
  const source = await retainedModelSource(model, () => Promise.resolve(cache), {
    verification: 'wasm-workers',
    concurrency,
    pipeline
  });
  const verifyCachedMs = performance.now() - verifyStart;
  if (source?.verification?.method !== 'blake3-wasm-workers') throw Error('Expected blake3-wasm-workers verifier');

  const loadOptions = structuredClone(model.loadOptions);
  let session = null, bridgeTokenizeMs = null, provider = null;
  const measuredService = {
    async open(options) {
      session = await service.open(options);
      const advanced = session.advanced;
      const timedAdvanced = Object.create(advanced, {
        tokenizePrompt: {
          value(...args) {
            const start = performance.now();
            try { return advanced.tokenizePrompt(...args); } finally { bridgeTokenizeMs = performance.now() - start; }
          }
        }
      });
      return Object.create(session, { advanced: { value: timedAdvanced } });
    }
  };

  const signal = new AbortController().signal;
  try {
    const openStart = performance.now();
    provider = await openWorkProvider({
      model,
      source,
      scope: 'browser-profiling',
      service: measuredService,
      signal,
      generation: model.generation,
      maxOutcomeCharacters: 250000,
      loadOptions
    });
    const readyMs = performance.now() - openStart;
    const load = session.advanced.getStats()?.pipelineLoadTiming ?? null;
    const hardware = provider.getHardware();
    if (hardware?.vendor?.toLowerCase() !== vendor) throw Error('Loaded session GPU differs from required vendor');
    const requests = [];
    for (const prompt of prompts) {
      let firstVisibleMs = null;
      bridgeTokenizeMs = null;
      const sent = performance.now();
      const answer = await provider.generate(prompt.messages, delta => {
        if (firstVisibleMs === null && delta.trim()) firstVisibleMs = performance.now() - sent;
      }, { signal, maxOutputTokens: maxTokens });
      const wallMs = performance.now() - sent;
      const timing = answer.timing ?? null;
      const generatedTokenCount = answer.completion?.generatedTokenCount ?? timing?.generatedTokenCount ?? null;
      const decodeMs = timing?.decodeMs ?? null;
      requests.push({
        id: prompt.id,
        kind: prompt.kind,
        firstVisibleMs,
        wallMs,
        openToVisibleMs: verifyCachedMs + readyMs + (sent - openStart - readyMs) + firstVisibleMs,
        bridgeTokenizeMs,
        promptTokenCount: answer.completion?.promptTokenCount ?? null,
        generatedTokenCount,
        stopReason: answer.completion?.stopReason ?? null,
        decodeTokPerSec: generatedTokenCount && decodeMs ? Number((generatedTokenCount / (decodeMs / 1000)).toFixed(2)) : null,
        timing,
        completion: answer.completion ?? null,
        modelIdentity: answer.modelIdentity,
        textSha256: null,
        text: answer.content
      });
    }
    return {
      arm,
      hardwareConcurrency: navigator.hardwareConcurrency,
      concurrencyRequested: concurrency,
      pipelineRequested: pipeline,
      hardware,
      stagingMs,
      verifyCachedMs,
      readyMs,
      reopenMs: verifyCachedMs + readyMs,
      openToFirstVisibleMs: verifyCachedMs + readyMs + requests[0].firstVisibleMs,
      verification: source.verification,
      load,
      jsHeapBytes: performance.memory ? {
        usedJSHeapSize: performance.memory.usedJSHeapSize,
        totalJSHeapSize: performance.memory.totalJSHeapSize,
        jsHeapSizeLimit: performance.memory.jsHeapSizeLimit
      } : null,
      requests
    };
  } finally {
    provider?.close();
    await service.closeAll();
    await source?.storageContext?.close?.();
  }
}

async function runChromiumArm({ model, directory, prompts, chrome, headed, chromeArgs, vendor, armSpec, report, save }) {
  await memoryGuard(true);
  const { chromium } = await import('@playwright/test');
  const { createStaticFileServer } = await import(new URL('../node_modules/dopplerx/src/tooling/node-browser-command-runner.js', import.meta.url));
  const shared = resolve(root, 'shared');
  const server = await createStaticFileServer({
    host: '127.0.0.1',
    port: 0,
    rootDir: shared,
    staticMounts: [
      { urlPrefix: '/apps/poolday', rootDir: resolve(root, 'apps/poolday') },
      { urlPrefix: '/host', rootDir: resolve(root, 'apps/poolday/host') },
      { urlPrefix: '/shared', rootDir: shared },
      { urlPrefix: '/weights', rootDir: directory }
    ]
  });

  let profile = null, browser = null;
  const sysBefore = await readSysMemory();
  let peakTreeRss = 0, peakProcesses = 0, peakSysMemDrop = 0, peakGttDelta = 0;
  let memSampler = null, guard = null, timer = null;
  let seeded = false, afterVerifiedWeightHttp = 0;
  const weightHttp = { requests: 0, ranged: 0 };

  try {
    const launch = { executablePath: chrome, headless: !headed, args: chromeArgs };
    const opened = await launchFreshChromium({
      allocate: () => mkdtemp(resolve(tmpdir(), 'reploid-inkling-profile-')),
      remove: path => rm(path, { recursive: true, force: true }),
      launch: path => chromium.launchPersistentContext(path, { ...launch, serviceWorkers: 'block' }),
      onFailure: async (attempt, error) => {
        report.events.push({ event: 'launch-failure', arm: armSpec.arm, attempt, error: String(error).slice(0, 1500) });
        await save();
        if (attempt === 1) await memoryGuard(true);
      }
    });
    browser = opened.browser;
    profile = opened.profile;
    report.chromium = browser.browser().version();
    const stop = error => { report.guardError ??= String(error); void browser.close().catch(() => {}); };
    guard = setInterval(() => { void memoryGuard().catch(stop); }, 2000);
    timer = setTimeout(() => stop('20 minute arm timeout'), 20 * 60000);

    // Track browser process tree memory using profile arg match in /proc or ps
    memSampler = setInterval(async () => {
      const sys = await readSysMemory();
      peakSysMemDrop = Math.max(peakSysMemDrop, sysBefore.memAvailableBytes - sys.memAvailableBytes);
      if (sysBefore.gttUsedBytes !== null && sys.gttUsedBytes !== null) {
        peakGttDelta = Math.max(peakGttDelta, sys.gttUsedBytes - sysBefore.gttUsedBytes);
      }
      try {
        const out = execFileSync('pgrep', ['-f', profile], { encoding: 'utf8' }).trim();
        const rootPids = out.split(/\s+/).map(Number).filter(Number.isFinite);
        if (rootPids.length) {
          const tree = await readProcessTreeRssBytes(rootPids);
          peakTreeRss = Math.max(peakTreeRss, tree.rssBytes);
          peakProcesses = Math.max(peakProcesses, tree.processCount);
        }
      } catch {}
    }, 500);

    const page = await browser.newPage();
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/weights/shard_')) {
        if (seeded) afterVerifiedWeightHttp++;
        weightHttp.requests++;
        if (request.headers().range) weightHttp.ranged++;
      }
    });
    page.on('pageerror', error => report.events.push({ event: 'pageerror', arm: armSpec.arm, message: error.message }));
    page.on('console', msg => {
      if (msg.type() === 'error') report.events.push({ event: 'browser-error', arm: armSpec.arm, message: msg.text().slice(0, 500) });
    });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== server.baseUrl) return route.abort();
      if (url.pathname === '/qualification') return route.fulfill({ contentType: 'text/html', body: '<title>Inkling profiling</title>' });
      return route.continue();
    });
    await page.exposeFunction('recordObservation', async event => {
      if (event.event === 'retained-cache-seeded') seeded = true;
      report.events.push(event);
      await save();
    });
    await page.goto(server.baseUrl + '/qualification');
    const result = await page.evaluate(browserArmEval, {
      arm: armSpec.arm,
      model,
      prompts,
      maxTokens,
      vendor,
      concurrency: armSpec.concurrency,
      pipeline: armSpec.pipeline
    });
    result.requests.forEach(req => { req.textSha256 = sha256(req.text); });
    result.weightHttp = weightHttp;
    result.afterVerifiedWeightHttp = afterVerifiedWeightHttp;
    assert.equal(afterVerifiedWeightHttp, 0, 'Retained verification/open fetched weight shard via HTTP');
    const sysAfter = await readSysMemory();
    result.memory = {
      peakChromeTreeRssBytes: peakTreeRss,
      peakChromeProcesses: peakProcesses,
      peakHostMemAvailableDropBytes: peakSysMemDrop,
      peakGttDeltaBytes: peakGttDelta,
      jsHeapBytes: result.jsHeapBytes,
      hostBefore: sysBefore,
      hostAfter: sysAfter
    };
    delete result.jsHeapBytes;
    return result;
  } finally {
    clearInterval(memSampler);
    clearInterval(guard);
    clearTimeout(timer);
    await browser?.close().catch(() => {});
    if (profile) await rm(profile, { recursive: true, force: true });
    await server.close().catch(() => {});
  }
}

function evaluateParityAndTargets(arms, prompts) {
  const reference = arms[0];
  const parity = prompts.map((prompt, index) => {
    const refReq = reference.requests[index];
    const allMatch = arms.every(arm => {
      const r = arm.requests[index];
      return r.text === refReq.text && r.textSha256 === refReq.textSha256
        && JSON.stringify(r.completion) === JSON.stringify(refReq.completion);
    });
    return {
      id: prompt.id,
      kind: prompt.kind,
      matchesAllArmsByteExact: allMatch,
      matchesFrozenReferenceText: prompt.expectedReferenceText ? refReq.text === prompt.expectedReferenceText : null,
      promptTokenCount: refReq.promptTokenCount,
      generatedTokenCount: refReq.generatedTokenCount,
      stopReason: refReq.stopReason
    };
  });
  const targets = {
    reopenTargetMs: 10000,
    readyTtftTargetMs: 2000,
    answer64TokTargetMs: 15000
  };
  const armChecks = Object.fromEntries(arms.map(arm => {
    const readyTtfts = arm.requests.map(r => r.firstVisibleMs);
    const full64Walls = arm.requests.filter(r => r.generatedTokenCount === 64).map(r => r.wallMs);
    return [arm.arm, {
      reopenMs: arm.reopenMs,
      meetsReopenTarget: arm.reopenMs < targets.reopenTargetMs,
      maxReadyTtftMs: Math.max(...readyTtfts),
      meetsReadyTtftTarget: Math.max(...readyTtfts) < targets.readyTtftTargetMs,
      max64TokWallMs: full64Walls.length ? Math.max(...full64Walls) : null,
      meets64TokAnswerTarget: full64Walls.length ? Math.max(...full64Walls) < targets.answer64TokTargetMs : null
    }];
  }));
  return {
    byteExactParityAllPromptsAllArms: parity.every(p => p.matchesAllArmsByteExact),
    perPrompt: parity,
    targets,
    armChecks
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      'model-directory': { type: 'string' },
      host: { type: 'string' },
      vendor: { type: 'string', default: 'amd' },
      chrome: { type: 'string', default: '/usr/bin/google-chrome' },
      out: { type: 'string' },
      'chrome-arg': { type: 'string', multiple: true, default: [] },
      headed: { type: 'boolean', default: true },
      preflight: { type: 'boolean' },
      'skip-node': { type: 'boolean' },
      'skip-chromium': { type: 'boolean' }
    }
  });
  const data = await buildWorkload();
  if (values.preflight) {
    console.log(JSON.stringify({ model: identity, maxTokens, prompts: data.prompts.map(p => ({ id: p.id, kind: p.kind })) }, null, 2));
    return;
  }
  assert(values.host === hostname(), '--host must match this host');
  assert(values['model-directory'] && values.out, '--model-directory and --out required');
  const directory = resolve(values['model-directory']);
  const outPath = resolve(values.out);
  await mkdir(resolve(outPath, '..'), { recursive: true });
  const space = await statfs(tmpdir());
  assert(space.bavail * space.bsize > data.model.source.files.reduce((n, f) => n + f.sizeBytes, 0) + 4 * 2 ** 30, 'Insufficient tmp space');

  const report = {
    schema: 'reploid.inkling-chromium-vs-node-profile/v1',
    started: new Date().toISOString(),
    hostname: hostname(),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    model: { id, identity },
    maxTokens,
    prompts: data.prompts,
    chromeArgs: values['chrome-arg'],
    events: [],
    arms: [],
    summary: null,
    completed: false
  };
  const save = async () => {
    const tmp = outPath + '.pending';
    await writeFile(tmp, JSON.stringify(report, null, 2) + '\n');
    await rename(tmp, outPath);
  };
  await save();

  if (!values['skip-node']) {
    const nodeResult = await runNodeArm({ model: data.model, directory, prompts: data.prompts });
    report.arms.push(nodeResult);
    console.error(`[profile] node completed ${nodeResult.requests.length} requests`);
    await save();
  }
  if (!values['skip-chromium']) {
    const chromiumArms = [
      { arm: 'chromium-2w-seq', concurrency: 2, pipeline: false },
      { arm: 'chromium-12w-seq', concurrency: 12, pipeline: false },
      { arm: 'chromium-12w-pipelined', concurrency: 12, pipeline: true }
    ];
    for (const armSpec of chromiumArms) {
      const armResult = await runChromiumArm({
        model: data.model,
        directory,
        prompts: data.prompts,
        chrome: values.chrome,
        headed: values.headed,
        chromeArgs: values['chrome-arg'],
        vendor: values.vendor,
        armSpec,
        report,
        save
      });
      report.arms.push(armResult);
      console.error(`[profile] ${armSpec.arm} completed: stage=${armResult.stagingMs.toFixed(0)}ms verify=${armResult.verifyCachedMs.toFixed(0)}ms ready=${armResult.readyMs.toFixed(0)}ms reopen=${armResult.reopenMs.toFixed(0)}ms`);
      await save();
    }
  }
  if (report.arms.length >= 2) {
    report.summary = evaluateParityAndTargets(report.arms, data.prompts);
  }
  report.finished = new Date().toISOString();
  report.completed = true;
  await save();
  console.log(JSON.stringify({ completed: true, summary: report.summary, out: outPath }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
}
