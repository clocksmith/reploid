/** External derivative-free supervision of one fixed-base Inkling rank-one adapter. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { memoryGuard, verifyWeights } from './inkling-browser-ttft.js';
import { checkSensitivity, dimensions, makeWeightFactory, randomWords, sha, targets } from './inkling-projected-weights.js';
import { createNativeGpuHost, withGpuMemoryCheck } from '../server/native-gpu-host.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const id = 'inkling-2-mini-text-bf16-af32';
const identity = 'sha256:ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17';
const source = 'thinkingmachines/Inkling-2-Mini', revision = 'c9d028302cd0f035fdf8e7e91f089a4ce94d2195';
const splitHashes = {
  'cache-repair': ['c35bc618928e504191023fe33e9a12709f5fd454c8379e0da31c5e63d6c6b2e1', '7abc0f3c2ba24ae54c382e41a15c1b54b61d2bf9063d74720e74ae02be603b09'],
  'dependency-range': ['a7d18816b48470fa684092f3abe84a0a0f4c6e97809bb24bda333264af3e590c', '85a30dd4c4850ab5c71aec73b1e943adc7a5708eefdf39d0454bb3594304fd8b'],
  'tensor-byte-range': ['859a26bdb73f92652d571098e95d6a0eb9ee348ff2c429a9365c6670b6858e19', 'de8251956816d1a437bad6569037cc8e5a14a1ba75ee420bbf8f3c22d36589c1'],
  'strict-range-string': ['17485252830f4cb7859f87345f66e0c7380001017bc61c9c6eaf3fad69beea26', '4ac954b5905c01df02200996389c33f30c3819f1695acd2eecac93f812c19833']
};
const read = async file => JSON.parse(await readFile(file));
const bounded = (raw, min, max) => { const n = Number(raw); assert(Number.isInteger(n) && n >= min && n <= max, 'Option outside its allowed range'); return n; };
const average = xs => xs.reduce((a, b) => a + b) / xs.length;
const seed = 1789368711;
const stepSize = 0.04;

export async function trainingRows(task, directory) {
  assert(Object.hasOwn(splitHashes, task), 'Unknown training task');
  const result = {};
  for (const [i, split] of ['train', 'validation'].entries()) {
    const contents = await readFile(resolve(directory, split + '.jsonl'));
    assert.equal(sha(contents), splitHashes[task][i], 'Digest of ' + split + ' does not match frozen task split');
    result[split] = contents.toString().trimEnd().split('\n').map((line, index) => {
      const { messages } = JSON.parse(line);
      return { index, messages: messages.slice(0, -1), target: messages.at(-1).content };
    });
  }
  return result;
}

// The pinned target-scoring contract allows at most 32 target tokens. The final prefill chunk must hold
// all target rows; earlier chunks consume the complete prompt and settle before the next starts.
const scorePolicy = Object.freeze({ maxSeqLen: 512, prefillTokenChunkSize: 32, prefillMaxInFlightChunks: 1, prefillChunkSubmitMode: 'sync' });

export function trainingLoadOptions(model) {
  const options = structuredClone(model.loadOptions);
  const { inference } = options.runtimeConfig;
  inference.kvcache.maxSeqLen = scorePolicy.maxSeqLen;
  Object.assign(inference.session, { prefillTokenChunkSize: scorePolicy.prefillTokenChunkSize,
    prefillMaxInFlightChunks: scorePolicy.prefillMaxInFlightChunks, prefillChunkSubmitMode: scorePolicy.prefillChunkSubmitMode });
  inference.session.kvcache.maxSeqLen = scorePolicy.maxSeqLen;
  return options;
}

export async function openTrainingSession({ open, access, signal }) {
  let loaded;
  try {
    // Keep ownership even if the device reports an asynchronous allocation refusal after open returns.
    await withGpuMemoryCheck(access, async () => { loaded = await open(); });
    signal.throwIfAborted();
    assert(loaded?.schema === 'doppler.scoped-session/v1' && loaded.loaded && !loaded.closed, 'Scoring session is not ready');
    assert.equal(loaded.modelId, id);
    assert.equal(loaded.manifestHash.replace(/^sha256:/, ''), identity.slice(7));
    assert(loaded.supports('targetScoring') && loaded.supports('lora') && !loaded.activeLoRA, 'Exact base raw session unavailable');
    assert(['amd', 'apple'].includes(loaded.deviceInfo?.vendor?.toLowerCase()) && !/swiftshader|llvmpipe/i.test(loaded.deviceInfo?.description),
      'Training requires a physical AMD or Apple GPU');
    assert.equal(loaded.advanced.getGenerationGeometry().maxSeqLen, scorePolicy.maxSeqLen, 'Resident KV budget differs from training budget');
    const { session } = loaded.advanced.getResolvedRuntimeSession().runtime;
    for (const key of ['prefillTokenChunkSize', 'prefillMaxInFlightChunks', 'prefillChunkSubmitMode']) {
      assert.equal(session[key], scorePolicy[key], 'Resolved scoring session differs for ' + key);
    }
    return loaded;
  } catch (error) {
    try { await loaded?.close(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], 'Training session preparation and cleanup failed'); }
    throw error;
  }
}

async function rawSession(model, directory, manifestText, gpu, memory, signal) {
  const doppler = await import('dopplerx/compat');
  const pin = await read(resolve(root, 'shared/config/doppler-package.json'));
  assert.equal(doppler.DOPPLER_VERSION, pin.version);
  const tooling = await import(new URL('tooling/node-file-fetch.js', import.meta.resolve('dopplerx/compat')));
  tooling.installNodeFileFetchShim();
  const access = await gpu.open({ model, mode: 'whole-model', manifestBytes: Buffer.from(manifestText) });
  const options = trainingLoadOptions(model);
  await memory.configureDeviceMemoryBudget({ maxBytes: options.runtimeConfig.shared.bufferPool.budget.maxTotalBytes });
  signal.throwIfAborted();
  const session = await openTrainingSession({ access, signal, open: () => doppler.dr.open({
    manifest: JSON.parse(manifestText), manifestText, manifestHash: identity.slice(7), baseUrl: pathToFileURL(resolve(directory) + sep).href
  }, { ...options, signal }) });
  return { session, access };
}

function bufferUsage(memory) {
  const snapshot = memory.inspectDeviceMemory();
  if (!snapshot) return null;
  const { maxBytes, liveBytes, peakBytes, rejected, categories } = snapshot;
  return { maxBytes, liveBytes, peakBytes, rejected, categories };
}

async function useWeights(session, factory, coefficients, task, signal) {
  if (session.activeLoRA) await session.unloadLoRA();
  assert(!session.activeLoRA);
  if (coefficients === null) return null;
  const bytes = factory.render(coefficients), checksum = sha(bytes);
  const name = 'inkling-' + task + '-' + checksum.slice(0, 16);
  const weightsPath = 'https://training.invalid/' + checksum + '/adapter_model.safetensors';
  const manifest = { id: name, name, version: '0.1.0', baseModel: id, rank: 1, alpha: 1, targetModules: targets,
    weightsFormat: 'safetensors', weightsPath, weightsSize: bytes.length, checksum, checksumAlgorithm: 'sha256' };
  const prepared = await session.prepareLoRA(manifest, { signal, weightsLayout: 'peft', fetchUrl: async url => {
    assert.equal(url, weightsPath);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
  } });
  try {
    assert(/^sha256:[a-f0-9]{64}$/.test(prepared.identity.digest));
    await session.activatePreparedLoRA(prepared);
    assert.equal(session.activeLoRA, name, 'Unexpected active adapter');
    return { name, digest: prepared.identity.digest, weightsSha256: checksum };
  } finally { prepared.release(); }
}

export async function fit({ evaluate, data, iterations, batchSize, sensitivityOnly, record, saveFit }) {
  const zero = Array(dimensions).fill(0);
  const random = randomWords(seed ^ 0x31ca6675);
  const direction = () => zero.map(() => (random() & 1 ? stepSize : -stepSize));
  const move = (from, delta, sign) => from.map((x, i) => Math.max(-0.25, Math.min(0.25, x + sign * delta[i])));
  const d = direction(), cases = data.train.slice(0, 2), scores = {};
  for (const [label, x] of [['bare', null], ['zero', zero], ['plus', d], ['minus', d.map(v => -v)], ['plusRepeat', d], ['restored', null]]) {
    scores[label] = await evaluate('sensitivity-' + label, x, cases);
  }
  const sensitivity = checkSensitivity(scores);
  await record({ kind: 'sensitivity', ...sensitivity, scores });
  if (!sensitivity.passed || sensitivityOnly) return { stopped: sensitivity.passed ? 'sensitivity-only' : 'sensitivity-failed', sensitivity };
  const minGain = Math.max(0.0001, 5 * sensitivity.noise);
  const baseline = average(await evaluate('validation-base', null, data.validation));
  let current = zero, best = null, bestLoss = Infinity, noImprovement = 0, accepted = 0;
  for (let iteration = 0; iteration < iterations && noImprovement < 3; iteration++) {
    const batch = Array.from({ length: batchSize }, (_, j) => data.train[(iteration * batchSize + j) % data.train.length]);
    const d = direction();
    const options = [current, move(current, d, 1), move(current, d, -1)];
    const losses = [];
    for (const [j, x] of options.entries()) losses.push(average(await evaluate('train-' + iteration + '-' + j, x, batch)));
    const selected = losses[1] <= losses[2] ? 1 : 2;
    let validation = null;
    if (losses[0] - losses[selected] > minGain) {
      current = options[selected];
      accepted++;
      validation = average(await evaluate('validate-' + iteration, current, data.validation));
      if (validation < bestLoss - minGain) {
        best = [...current]; bestLoss = validation; noImprovement = 0;
        await saveFit({ coefficients: best, iteration, validationNll: bestLoss, baseValidationNll: baseline, validationGain: baseline - bestLoss });
      } else noImprovement++;
    } else noImprovement++;
    await record({ kind: 'step', iteration, trainIndices: batch.map(r => r.index), losses, minGain, accepted, validation, current });
  }
  return { stopped: noImprovement >= 3 ? 'patience' : 'iteration-limit', accepted, fitted: best !== null, baseline, bestLoss: best && bestLoss };
}

async function main() {
  const { values: v } = parseArgs({ options: {
    task: { type: 'string' }, data: { type: 'string' }, host: { type: 'string' }, 'model-directory': { type: 'string' }, out: { type: 'string' },
    iterations: { type: 'string', default: '6' }, 'batch-size': { type: 'string', default: '4' }, minutes: { type: 'string', default: '35' },
    preflight: { type: 'boolean' }, 'sensitivity-only': { type: 'boolean' }
  } });
  const data = await trainingRows(v.task, v.data);
  const iterations = bounded(v.iterations, 1, 24), batchSize = bounded(v['batch-size'], 1, 16), minutes = bounded(v.minutes, 1, 90);
  const model = (await read(resolve(root, 'shared/config/chat-models.json'))).find(m => m.id === id && m.identity === identity);
  assert(model);
  const pinnedManifest = await read(resolve(root, 'shared/config/model-manifests', identity.slice(7) + '.json'));
  const factory = makeWeightFactory(pinnedManifest, seed);
  const scoreBudget = v['sensitivity-only'] ? 12 : 12 + data.validation.length + iterations * (3 * batchSize + data.validation.length);
  assert(scoreBudget <= 800, 'Requested more than 800 target scoring passes');
  const report = { task: v.task, baseModel: id, baseIdentity: identity, source, revision, seed, rank: 1, alpha: 1, dimensions,
    scorePolicy, targets, stepSize, coefficientBound: 0.25, modelPoolBudgetBytes: model.loadOptions.runtimeConfig.shared.bufferPool.budget.maxTotalBytes,
    adapterBytes: factory.size, iterations, batchSize, minutes, scoreBudget, scoreCalls: 0, trainRows: data.train.length,
    validationRows: data.validation.length, splitHashes: splitHashes[v.task], events: [], qualified: false };
  if (v.preflight) { console.log(JSON.stringify(report)); return; }
  assert(v.host === hostname() && v.out && v['model-directory'], 'Supply this --host, --model-directory and new --out directory');
  assert(!process.env.DOPPLER_SOURCE_URL, 'Use packaged runtime');
  await memoryGuard(true);
  await mkdir(v.out);
  const save = async () => {
    await writeFile(resolve(v.out, 'pending.json'), JSON.stringify(report, null, 2) + '\n');
    await rename(resolve(v.out, 'pending.json'), resolve(v.out, 'training.json'));
  };
  const record = async event => { report.events.push(event); await save(); };
  const gpu = createNativeGpuHost(() => import('webgpu'));
  let session, access;
  const memory = await import('dopplerx/partitions');
  const ctl = new AbortController();
  const deadline = setTimeout(() => ctl.abort(new Error('Training wall time exhausted')), minutes * 60000);
  const monitor = setInterval(() => { void memoryGuard().catch(error => ctl.abort(error)); }, 2000);
  const signal = ctl.signal;
  try {
    report.started = new Date().toISOString();
    report.sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    report.trainerSha256 = sha(await readFile(fileURLToPath(import.meta.url)));
    report.weightsCodeSha256 = sha(await readFile(new URL('./inkling-projected-weights.js', import.meta.url)));
    report.runtime = await read(resolve(root, 'shared/config/doppler-package.json'));
    await save();
    report.verifiedInputs = await verifyWeights(v['model-directory'], model);
    signal.throwIfAborted();
    const manifestText = await readFile(resolve(v['model-directory'], 'manifest.json'), 'utf8');
    report.stage = { phase: 'opening-model' }; await save();
    ({ session, access } = await rawSession(model, v['model-directory'], manifestText, gpu, memory, signal));
    report.hardware = session.deviceInfo;
    report.geometry = session.advanced.getGenerationGeometry();
    await record({ kind: 'model-ready', geometry: report.geometry, buffers: bufferUsage(memory) });
    const evaluate = async (phase, coefficients, rows) => {
      signal.throwIfAborted();
      report.stage = { phase, operation: 'select-adapter', buffers: bufferUsage(memory) }; await save();
      const adapter = await useWeights(session, factory, coefficients, v.task, signal), losses = [];
      for (const row of rows) {
        signal.throwIfAborted();
        assert(++report.scoreCalls <= scoreBudget && !gpu.outOfMemory().count, 'Scoring or GPU allocation budget exhausted');
        assert.equal(session.activeLoRA || null, adapter?.name ?? null);
        const promptTokens = session.advanced.tokenizePrompt(row.messages, { useChatTemplate: true }).length;
        assert(promptTokens < scorePolicy.maxSeqLen, 'Training prompt leaves no room for its complete target');
        report.stage = { phase, operation: 'score', index: row.index, promptTokens, buffers: bufferUsage(memory) }; await save();
        const result = await session.scoreTargetSequence({ messages: row.messages, target: row.target, maxSeqLen: scorePolicy.maxSeqLen }, { signal });
        await access.settle();
        signal.throwIfAborted();
        assert.equal(access.outOfMemory().count, 0, 'Scoring GPU allocation was refused');
        assert.equal(result.schema, 'doppler.target-sequence-score/v1');
        assert(Number.isFinite(result.meanLogProb) && result.meanLogProb <= 0 && result.tokenCount > 0);
        assert.equal(session.activeLoRA || null, adapter?.name ?? null);
        assert.equal(result.promptTokenCount, promptTokens);
        assert(result.promptTokenCount + result.tokenCount <= scorePolicy.maxSeqLen && result.tokenCount <= scorePolicy.prefillTokenChunkSize);
        losses.push(-result.meanLogProb);
        await record({ kind: 'score-complete', phase, index: row.index, promptTokens, targetTokens: result.tokenCount,
          logitReadbackBytes: result.tokenCount * report.geometry.vocabSize * Float32Array.BYTES_PER_ELEMENT, buffers: bufferUsage(memory) });
      }
      await record({ kind: 'objective', phase, indices: rows.map(r => r.index), adapter, coefficients, losses });
      return losses;
    };
    const saveFit = async selection => {
      const bytes = factory.render(selection.coefficients);
      const digest = sha(bytes);
      const filename = 'checkpoint-' + selection.iteration + '.safetensors';
      await writeFile(resolve(v.out, filename), bytes, { flag: 'wx' });
      report.selected = { ...selection, filename, sha256: digest };
      await save();
    };
    report.outcome = await fit({ evaluate, data, iterations, batchSize, sensitivityOnly: v['sensitivity-only'], record, saveFit });
    if (report.selected) {
      const bytes = await readFile(resolve(v.out, report.selected.filename));
      assert.equal(sha(bytes), report.selected.sha256);
      const config = { peft_type: 'LORA', task_type: 'CAUSAL_LM', base_model_name_or_path: source, revision, r: 1, lora_alpha: 1,
        target_modules: targets, lora_dropout: 0, bias: 'none', inference_mode: true };
      await writeFile(resolve(v.out, 'adapter_config.json'), JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
      await writeFile(resolve(v.out, 'adapter_model.safetensors'), bytes, { flag: 'wx' });
    }
    if (report.outcome.stopped === 'sensitivity-failed') process.exitCode = 2;
  } catch (error) { report.error = String(error); process.exitCode = 1; }
  finally {
    clearInterval(monitor); clearTimeout(deadline);
    for (const owner of [session, gpu]) {
      try { await owner?.close(); } catch (error) { (report.cleanupErrors ??= []).push(String(error)); process.exitCode = 1; }
    }
    report.finished = new Date().toISOString();
    await save();
  }
  console.log(JSON.stringify({ task: v.task, outcome: report.outcome, selected: report.selected, error: report.error }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
