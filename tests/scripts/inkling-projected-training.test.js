import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { loadLoRAFromManifest } from 'dopplerx/training';
import { validateProjectionCoverage } from '../../scripts/inkling-adapter-study.js';
import { checkSensitivity, dimensions, makeWeightFactory, sha, targets } from '../../scripts/inkling-projected-weights.js';
import { fit, openTrainingSession, trainingLoadOptions } from '../../scripts/train-inkling-projected-lora.js';

const manifestPath = '../../shared/config/model-manifests/ddc09c8c476cdecd9959c531842907f43f02a7c7db65f2e2fe6f3b522bcead17.json';
test('Doppler parses all projected matrices and binds changed fitted coefficients to distinct identities', async () => {
  const manifest = JSON.parse(await readFile(new URL(manifestPath, import.meta.url)));
  const factory = makeWeightFactory(manifest, 123);
  validateProjectionCoverage(factory.header, 1);
  const zero = Array(dimensions).fill(0), nonzero = [...zero];
  nonzero[1] = 0.04;
  const before = factory.render(zero), after = factory.render(nonzero);
  assert.deepEqual(factory.render(nonzero), after);
  assert.notEqual(sha(before), sha(after));
  const load = bytes => loadLoRAFromManifest({ id: 'training-check', name: 'training-check', version: '0.1.0',
    baseModel: manifest.modelId, rank: 1, alpha: 1, weightsFormat: 'safetensors', weightsPath: 'https://training.invalid/weights',
    targetModules: targets, weightsSize: bytes.length, checksumAlgorithm: 'sha256', checksum: sha(bytes) },
  { weightsLayout: 'peft', fetchUrl: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) });
  assert.notEqual((await load(before)).identity.digest, (await load(after)).identity.digest);
  assert.throws(() => factory.render([0.4, ...zero.slice(1)]), /outside/);
});

test('sensitivity fails on inactive adapters, nonrepeatability, zero-delta or restore mismatch', () => {
  const scores = { bare: [1, 1], zero: [1, 1], restored: [1, 1], plus: [0.8, 0.9], minus: [1.2, 1.1], plusRepeat: [0.8, 0.9] };
  assert.equal(checkSensitivity(scores).passed, true);
  for (const change of [{ plusRepeat: [0.95, 0.9] }, { restored: [1, 1.01] }, { zero: [1.01, 1] }, { minus: scores.plus }])
    assert.equal(checkSensitivity({ ...scores, ...change }).passed, false);
});

test('a disconnected score stops before validation and before checkpoint export', async () => {
  const phases = [], data = { train: [{ index: 0 }, { index: 1 }], validation: [{ index: 2 }] };
  const result = await fit({ data, iterations: 3, batchSize: 2, record: async () => {},
    evaluate: async (phase, _, rows) => { phases.push(phase); return rows.map(() => 1); },
    saveFit: () => assert.fail('Disconnected training cannot produce a checkpoint') });
  assert.equal(result.stopped, 'sensitivity-failed');
  assert.deepEqual(phases, ['sensitivity-bare', 'sensitivity-zero', 'sensitivity-plus', 'sensitivity-minus', 'sensitivity-plusRepeat', 'sensitivity-restored']);
});

test('direction selection uses training rows, checkpoint selection uses validation rows', async () => {
  const train = Array.from({ length: 8 }, (_, index) => ({ index: 'train-' + index }));
  const validation = [{ index: 'val-0' }], checkpoints = [];
  const result = await fit({ data: { train, validation }, iterations: 3, batchSize: 2, record: async () => {},
    evaluate: async (phase, coefficients, rows) => {
      assert(rows.every(r => (phase.startsWith('val') ? validation : train).includes(r)));
      return rows.map(() => 2 + (coefficients?.[0] ?? 0));
    }, saveFit: async ckpt => checkpoints.push(ckpt) });
  assert.equal(result.fitted, true);
  assert.equal(checkpoints.length, 3);
  assert(checkpoints.every(c => c.baseValidationNll > c.validationNll && c.validationGain > 0));
});

test('pinned Doppler prefill consumes every prompt token in bounded chunks and retains all target logits', async () => {
  const catalog = JSON.parse(await readFile(new URL('../../shared/config/chat-models.json', import.meta.url)));
  const model = catalog.find(m => m.id === 'inkling-2-mini-text-bf16-af32');
  const options = trainingLoadOptions(model);
  const config = options.runtimeConfig.inference.session, chunk = config.prefillTokenChunkSize;
  assert.equal(config.kvcache.maxSeqLen, 512);
  assert.equal(options.runtimeConfig.inference.kvcache.maxSeqLen, 512);
  assert.equal(model.loadOptions.runtimeConfig.inference.session.kvcache.maxSeqLen, 8192);
  assert.equal(config.prefillMaxInFlightChunks, 1);
  const at = file => new URL('inference/pipelines/text/generator/prefill/' + file, import.meta.resolve('dopplerx/compat'));
  const { _prefillInputIdsToLogits: prefill } = await import(at('prefill-sequence.js'));
  const { resolvePrefillTokenChunkSize } = await import(at('prefill-policy.js'));
  const state = { currentSeqLen: 0, runtimeConfig: options.runtimeConfig, modelConfig: { executionSchedule: { kind: 'fixed-loop', slidingSlotCount: 40 }, slidingWindow: 1024 } };
  const ids = Array.from({ length: 153 }, (_, i) => i);
  for (const targetCount of [1, 5, 32]) {
    const chunks = [], committed = [];
    const owner = { _state: state, _resolvePrefillTokenChunkSize: tokens => resolvePrefillTokenChunkSize(state, tokens.length),
      _prefillToHidden(tokens) { chunks.push(tokens); return tokens; },
      _commitPrefillHiddenChunk(tokens) { committed.push(tokens); },
      _prefill(tokens) { chunks.push(tokens); return tokens.slice(-targetCount); } };
    assert.deepEqual(await prefill.call(owner, ids, { _trailingLogitRows: targetCount }), ids.slice(-targetCount));
    assert.deepEqual(chunks.flat(), ids);
    assert(chunks.every(tokens => tokens.length <= chunk));
    assert.deepEqual(committed, chunks.slice(0, -1));
  }
});

test('a post-open memory refusal and a mismatched resident KV capacity both close the opened session', async () => {
  const manifest = JSON.parse(await readFile(new URL(manifestPath, import.meta.url)));
  for (const refuse of [true, false]) {
    let count = 0, closed = 0;
    const session = { schema: 'doppler.scoped-session/v1', loaded: true, closed: false, supports: () => true, modelId: manifest.modelId,
      activeLoRA: null, manifestHash: manifestPath.split('/').at(-1).split('.')[0], deviceInfo: { vendor: 'amd' },
      advanced: { getGenerationGeometry: () => ({ maxSeqLen: 8192 }) }, close() { closed++; } };
    await assert.rejects(openTrainingSession({ open: async () => session, signal: new AbortController().signal,
      access: { outOfMemory: () => ({ count }), settle() { count = Number(refuse); } } }),
    refuse ? /GPU ran out of memory/ : /Resident KV budget differs/);
    assert.equal(closed, 1);
  }
});
