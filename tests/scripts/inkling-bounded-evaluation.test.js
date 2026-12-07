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
