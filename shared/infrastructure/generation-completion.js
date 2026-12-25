import { GENERATION_CONTRACT } from '../config/doppler-generation-contract.js';

export const GENERATION_PHASES = Object.freeze(['preparing', 'thinking', 'writing']);

const SUPPORTED_STREAM_EVENTS = Object.freeze(['phase', 'text-delta', 'thinking-delta', 'complete']);

/** Passes on thinking up to `maxCharacters` and drops the rest: the answer that follows is still wanted. */
export function boundedThinking(onThinking, maxCharacters) {
  let room = maxCharacters;
  return text => {
    const shown = text.slice(0, room);
    room -= shown.length;
    return shown ? onThinking(shown) : undefined;
  };
}

/** Consume Doppler's public scoped stream: optional typed phases and thinking deltas, ordered text, then one completion.
 * A transport ending is not completion. Cancellation awaits iterator cleanup.
 */
export async function consumeWorkGenerationStream(events, { signal, onDelta, onPhase = null, onThinking = null, maxOutcomeCharacters }) {
  const showThinking = typeof onThinking === 'function' ? boundedThinking(onThinking, maxOutcomeCharacters) : null;
  let text = '', terminal = null;
  for await (const event of events) {
    signal.throwIfAborted();
    if (terminal) throw new Error('Doppler stream emitted an event after completion');
    if (event?.schema !== 'doppler.generation-event/v1'
      || !SUPPORTED_STREAM_EVENTS.includes(event.type)) throw new Error('Doppler stream emitted an unsupported event');
    if (event.type === 'phase') {
      if (!GENERATION_PHASES.includes(event.phase)) throw new Error('Doppler stream emitted an invalid generation phase');
      if (typeof onPhase === 'function') await onPhase(event.phase);
      signal.throwIfAborted();
    } else if (event.type === 'thinking-delta') {
      if (typeof event.text !== 'string') throw new Error('Doppler stream emitted an invalid thinking delta');
      await showThinking?.(event.text);
      signal.throwIfAborted();
    } else if (event.type === 'text-delta') {
      if (typeof event.text !== 'string') throw new Error('Doppler stream emitted an invalid text delta');
      text += event.text;
      if (text.length > maxOutcomeCharacters) throw new Error('Model response exceeded the configured size limit');
      await onDelta(event.text);
      signal.throwIfAborted();
    } else {
      if (event.outputText !== text) throw new Error('Doppler completed text differs from its stream');
      terminal = { content: text, completion: readWorkGenerationCompletion(event) };
    }
  }
  signal.throwIfAborted();
  if (!terminal) throw new Error('Doppler stream ended without completion');
  return terminal;
}

/** Preserve Doppler's declared termination; missing legacy metadata stays unknown. */
export function readWorkGenerationCompletion(result) {
  const value = Object.hasOwn(result, 'completion') ? result.completion : result.evidence?.output?.completion;
  if (value == null) return null;
  if (value.schema !== GENERATION_CONTRACT.completionSchema
    || !GENERATION_CONTRACT.stoppingReasons.includes(value.stopReason)
    || !Number.isSafeInteger(value.promptTokenCount) || value.promptTokenCount < 0
    || !Number.isSafeInteger(value.generatedTokenCount) || value.generatedTokenCount < 0) {
    throw new Error('Doppler supplied invalid generation completion metadata');
  }
  return { schema: value.schema, stopReason: value.stopReason,
    promptTokenCount: value.promptTokenCount, generatedTokenCount: value.generatedTokenCount };
}

/** Copy measurements while the generation still owns the session, before reset. */
export function readWorkGenerationTiming(stats) {
  if (!stats || !Number.isFinite(stats.totalTimeMs) || stats.totalTimeMs <= 0
    || !Number.isSafeInteger(stats.tokensGenerated) || stats.tokensGenerated < 0) return null;
  const duration = value => Number.isFinite(value) && value >= 0 ? value : null;
  return { totalMs: stats.totalTimeMs, generatedTokenCount: stats.tokensGenerated,
    prefillMs: duration(stats.prefillTimeMs), decodeMs: duration(stats.decodeTimeMs),
    firstTokenMs: duration(stats.ttftMs),
    ...(Number.isSafeInteger(stats.reusedPrefixTokens) && stats.reusedPrefixTokens >= 0
      ? { reusedPrefixTokens: stats.reusedPrefixTokens } : {}),
    ...(Number.isSafeInteger(stats.prefillComputedTokens) && stats.prefillComputedTokens >= 0
      ? { prefillComputedTokens: stats.prefillComputedTokens } : {}) };
}
