import assert from 'node:assert/strict';
import { test } from 'node:test';
import catalog from '../../shared/config/chat-models.json' with { type: 'json' };
import { boundedInklingEvaluation, checkBoundedArms } from '../../scripts/inkling-bounded-evaluation.js';

const model = catalog.find(row => row.id === 'inkling-2-mini-text-bf16-af32');
const prompt = count => ({ id: String(count), suite: 'task', messages: [{ role: 'user', content: 'x'.repeat(count) }] });

test('an opt-in local evaluation reserves every requested output token for every complete prompt', () => {
  const evaluation = boundedInklingEvaluation(model, 64);
  const settings = evaluation.loadOptions.runtimeConfig.inference.session;
  const session = { loaded: true, advanced: {
    getGenerationGeometry: () => ({ maxSeqLen: 512 }), getResolvedRuntimeSession: () => ({ runtime: { session: settings } }),
    tokenizePrompt(messages, options) { assert.deepEqual(options, { useChatTemplate: true }); return Array(messages[0].content.length); }
  } };
  assert.equal(model.loadOptions.runtimeConfig.inference.session.kvcache.maxSeqLen, 8192);
  const p = prompt(448);
  evaluation.prepare(session, [p]);
  const row = completion => ({ ...p, boundedEvaluation: evaluation.evidence(p, { promptTokenCount: 448, ...completion }) });
  const base = row({ generatedTokenCount: 64, stopReason: 'max-tokens' });
  const candidate = row({ generatedTokenCount: 19, stopReason: 'stop-token' });
  assert.deepEqual(checkBoundedArms(evaluation, [base], [candidate]).hitOutputLimit, { base: 1, candidate: 0 });
  assert.throws(() => evaluation.prepare(session, [p, prompt(449)]), /Full prompt and answer budget/);
  assert.throws(() => row({ generatedTokenCount: 63, stopReason: 'max-tokens' }), /shorter answer limit/);
  assert.throws(() => row({ promptTokenCount: 447, generatedTokenCount: 3, stopReason: 'eos-token' }), /different prompt/);
  assert.throws(() => checkBoundedArms(evaluation, [base], [p]), /Both arms/);
  assert.throws(() => checkBoundedArms(null, [base], [candidate]), /requires --bounded-prefill/);
  assert.throws(() => checkBoundedArms(evaluation, [base], [{ ...candidate, boundedEvaluation: { ...candidate.boundedEvaluation, promptTokens: 447 } }]), /differs between arms/);
  assert.equal(checkBoundedArms(null, [p], [p]), null);
});

test('an explicit wider context is shared by both cache settings, preflight and paired scoring', () => {
  const baseline = boundedInklingEvaluation(model, 64);
  for (const context of [1024, 2048, 8192]) {
    const evaluation = boundedInklingEvaluation(model, 64, context);
    const { inference } = evaluation.loadOptions.runtimeConfig;
    assert.equal(inference.kvcache.maxSeqLen, context);
    assert.equal(inference.session.kvcache.maxSeqLen, context);
    assert.deepEqual(evaluation.limits, { ...baseline.limits, maxSeqLen: context });
    const p = prompt(644);
    evaluation.prepare({ loaded: true, advanced: { getGenerationGeometry: () => ({ maxSeqLen: context }),
      getResolvedRuntimeSession: () => ({ runtime: { session: inference.session } }), tokenizePrompt: () => Array(644) } }, [p]);
    const row = { ...p, boundedEvaluation: evaluation.evidence(p, { promptTokenCount: 644, generatedTokenCount: 64, stopReason: 'max-tokens' }) };
    assert.equal(checkBoundedArms(evaluation, [row], [row]).hitOutputLimit.candidate, 1);
    assert.throws(() => checkBoundedArms(baseline, [row], [row]), /same bounded evaluation/);
  }
  for (const invalid of [64, 8193, NaN, 512.5]) assert.throws(() => boundedInklingEvaluation(model, 64, invalid), /Context must/);
});
