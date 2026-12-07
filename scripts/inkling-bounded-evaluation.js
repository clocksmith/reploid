// Private held-out generation uses the profiled trainer's memory policy and the study's original answer budget.
import assert from 'node:assert/strict';
import { trainingLoadOptions } from './train-inkling-projected-lora.js';

function checkOutput(generatedTokenCount, stopReason, maxOutputTokens) {
  assert(Number.isSafeInteger(generatedTokenCount) && generatedTokenCount >= 0 && generatedTokenCount <= maxOutputTokens);
  assert(['max-tokens', 'eos-token', 'stop-token', 'stop-sequence'].includes(stopReason));
  if (stopReason === 'max-tokens') assert.equal(generatedTokenCount, maxOutputTokens, 'Generation used a shorter answer limit');
}

export function boundedInklingEvaluation(model, maxOutputTokens, contextTokens) {
  assert.equal(model.id, 'inkling-2-mini-text-bf16-af32');
  assert.equal(maxOutputTokens, 64, 'Expected the frozen Inkling study output budget');
  const loadOptions = trainingLoadOptions(model);
  const inference = loadOptions.runtimeConfig.inference;
  if (contextTokens !== undefined) {
    assert(Number.isSafeInteger(contextTokens) && contextTokens >= maxOutputTokens + 1
      && contextTokens <= model.generation.maxSeqLen, 'Context must be a whole token count within the model context and leave room for the answer');
    inference.kvcache.maxSeqLen = contextTokens;
    inference.session.kvcache.maxSeqLen = contextTokens;
  }
  const { kvcache, prefillTokenChunkSize, prefillMaxInFlightChunks, prefillChunkSubmitMode } = loadOptions.runtimeConfig.inference.session;
  const limits = Object.freeze({ maxSeqLen: kvcache.maxSeqLen, maxOutputTokens, prefillTokenChunkSize, prefillMaxInFlightChunks,
    prefillChunkSubmitMode, deviceBufferLimit: loadOptions.runtimeConfig.shared.bufferPool.budget.maxTotalBytes });
  const measured = new Map();
  const key = prompt => prompt.suite + ':' + prompt.id;
  return { limits, loadOptions,
    prepare(session, prompts) {
      assert(session.loaded && !session.closed, 'Held-out session is not ready');
      assert.equal(session.advanced.getGenerationGeometry().maxSeqLen, limits.maxSeqLen);
      const settings = session.advanced.getResolvedRuntimeSession().runtime.session;
      for (const name of ['prefillTokenChunkSize', 'prefillMaxInFlightChunks', 'prefillChunkSubmitMode']) assert.equal(settings[name], limits[name]);
      for (const prompt of prompts) {
        const count = session.advanced.tokenizePrompt(prompt.messages, { useChatTemplate: true }).length;
        assert(count > 0, 'Empty held-out prompt: ' + key(prompt));
        measured.set(key(prompt), count);
      }
      const [longestId, longest] = [...measured].sort((a, b) => b[1] - a[1])[0];
      assert(longest + maxOutputTokens <= limits.maxSeqLen,
        'Full prompt and answer budget exceed bounded context for ' + longestId + ': ' + longest + ' + ' + maxOutputTokens);
    },
    evidence(prompt, completion) {
      const promptTokens = measured.get(key(prompt));
      assert(promptTokens > 0 && completion?.promptTokenCount === promptTokens, 'Generation consumed a different prompt token count');
      const { generatedTokenCount, stopReason } = completion;
      checkOutput(generatedTokenCount, stopReason, maxOutputTokens);
      return { limits, promptTokens, generatedTokenCount, stopReason };
    }
  };
}

/** Require matched policies and measured input lengths. Keep original-limit completions in the scored population. */
export function checkBoundedArms(evaluation, baseRows, candidateRows) {
  const baseCounts = new Map();
  const hitOutputLimit = { base: 0, candidate: 0 };
  for (const [arm, rows] of [['base', baseRows], ['candidate', candidateRows]]) {
    for (const row of rows) {
      if (!evaluation) {
        assert(!Object.hasOwn(row, 'boundedEvaluation'), 'Scoring bounded outputs requires --bounded-prefill');
        continue;
      }
      const evidence = row.boundedEvaluation;
      assert.deepEqual(evidence?.limits, evaluation.limits, 'Both arms must use the same bounded evaluation');
      const { promptTokens, generatedTokenCount, stopReason } = evidence;
      const { maxSeqLen, maxOutputTokens } = evaluation.limits;
      assert(Number.isSafeInteger(promptTokens) && promptTokens > 0 && promptTokens + maxOutputTokens <= maxSeqLen);
      checkOutput(generatedTokenCount, stopReason, maxOutputTokens);
      if (stopReason === 'max-tokens') hitOutputLimit[arm]++;
      const key = row.suite + ':' + row.id;
      if (arm === 'base') baseCounts.set(key, promptTokens);
      else assert.equal(baseCounts.get(key), promptTokens, 'Held-out prompt token count differs between arms');
    }
  }
  return evaluation ? { limits: evaluation.limits, hitOutputLimit } : null;
}
