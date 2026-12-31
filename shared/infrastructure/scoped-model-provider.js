/** Shared scoped Doppler/provider bridge; hosts supply catalog and execution policy. */
import { createGenerationContextCache, publicProviderHardware } from '../../packages/reploid/src/mesh/index.js';
import { REVERSE_PROMPT_GENERATION, REVERSE_PROMPT_GENERATION_HASH, hasReversePromptTemplate } from './reverse-prompt-profile.js';
import { DOPPLER_PACKAGE_VERSION, LOCAL_DOPPLER_MODELS, findCatalogModel } from '../config/doppler-local-models.js';
import { boundedThinking, consumeWorkGenerationStream, GENERATION_PHASES, readWorkGenerationCompletion, readWorkGenerationTiming } from './generation-completion.js';
import { createToolCallEnforcement, sessionEndTokenIds } from './tool-call-constraint.js';

const MAX_UNREAD_OWNERS = 3;
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };

/** Marks a failure that left the session as it was, so that it ends one request and not the model. */
function sessionUntouched(cause) {
  const error = cause instanceof Error && Object.isExtensible(cause) ? cause : new Error(String(cause?.message ?? cause), { cause });
  return Object.assign(error, { recoverableSession: true });
}

function createSerializedDeltaSink({ onUpdate, signal, maxOutcomeCharacters, onAccepted }) {
  let pending = null, failure = null, textLength = 0;
  const track = promise => {
    const tracked = promise.then(
      () => { if (pending === tracked) pending = null; },
      error => {
        failure ??= error;
        if (pending === tracked) pending = null;
      }
    );
    pending = tracked;
  };
  return {
    push(delta) {
      if (!delta) return;
      if (failure) throw failure;
      signal.throwIfAborted();
      textLength += delta.length;
      requireValue(textLength <= maxOutcomeCharacters, 'Model response exceeded the configured size limit');
      onAccepted(delta);
      if (pending) {
        track(pending.then(() => {
          if (failure) return;
          signal.throwIfAborted();
          return onUpdate(delta);
        }));
        return;
      }
      const delivered = onUpdate(delta);
      if (delivered && typeof delivered.then === 'function') track(delivered);
    },
    async flush({ throwOnError = true } = {}) {
      if (pending) await pending;
      if (throwOnError && failure) throw failure;
    },
  };
}

function createBoundedThinkingEmitter(onThinking, maxOutcomeCharacters, signal) {
  if (typeof onThinking !== 'function') return null;
  const show = boundedThinking(onThinking, maxOutcomeCharacters);
  return text => signal.aborted || typeof text !== 'string' ? undefined : show(text);
}

async function generateAdapterSession({ session, messages, cachedGeneration, signal, emitPhase, emitThinking,
  reversePrompt, onUpdate, maxOutcomeCharacters, onAccepted }) {
  const sink = createSerializedDeltaSink({ onUpdate, signal, maxOutcomeCharacters, onAccepted });
  let result;
  try {
    result = await session.generate(messages, { ...cachedGeneration, signal,
      ...(emitPhase ? { onPhase: emitPhase } : {}),
      ...(emitThinking && !reversePrompt ? { onThinking: emitThinking } : {}),
      ...(reversePrompt ? {} : { onToken: (_token, delta) => { if (typeof delta === 'string') sink.push(delta); } }) });
  } finally { await sink.flush({ throwOnError: false }); }
  await sink.flush();
  return result;
}

async function qualifyAdapterEntries({ adapters, setAdapters, session, qualification, signal, evidencedIdentity, reset, markUnhealthy }) {
  const prepared = [];
  try {
    for (const entry of adapters) {
      await setAdapters([entry]);
      const result = await session.generate(qualification.messages, { ...qualification.generation, signal });
      signal.throwIfAborted();
      prepared.push(evidencedIdentity(result, [entry]).adapterIdentities[0]);
      await setAdapters([]);
      await reset();
    }
    return prepared;
  } finally {
    try { await setAdapters([]); await reset(); }
    catch (error) { markUnhealthy(); throw error; }
  }
}

/** Thinking can use up the whole answer: that is a finished request with nothing to show, not a fault of the model. */
const ranOutOfRoom = completion => ['max-tokens', 'context-limit'].includes(completion?.stopReason);

export async function openScopedModelProvider({ model, service, scope, signal, generation, maxOutcomeCharacters, onProgress,
  resolveAdapter, retainGovernedAdapter = false, source = model.id, loadOptions = {}, providerPolicy, answerBudget }) {
  requireValue(providerPolicy?.contextCache && providerPolicy?.adapterQualification, 'Scoped provider policy is required');
  signal.throwIfAborted();
  generation = { ...generation, ...model.generation };
  // Whole chat uses the common cap for pinned product models. Operator-supplied ceilings still apply.
  // Partition generation continues using its separately qualified catalog settings.
  const catalogChat = answerBudget && findCatalogModel(model, LOCAL_DOPPLER_MODELS) !== null;
  const modelCeiling = catalogChat ? generation.maxSeqLen : generation.maxTokens;
  const outputCeiling = Math.min(modelCeiling ?? Infinity, answerBudget?.maxOutputTokens ?? Infinity);
  const defaultOutput = Math.min(outputCeiling, answerBudget?.defaultOutputTokens ?? Infinity);
  requireValue(model.provider === 'doppler', 'Scoped model execution requires a Doppler model');
  const session = await service.open({ scope, source, options: { ...model.loadOptions, ...loadOptions, onProgress, signal } });
  signal.throwIfAborted();
  requireValue(typeof session?.stream === 'function', 'Configured Doppler session does not expose text streaming');
  let healthy = true;
  const toolCalls = createToolCallEnforcement(model.toolCallFormat);
  const configuredBufferBudget = (loadOptions?.runtimeConfig ?? model.loadOptions?.runtimeConfig)?.shared?.bufferPool?.budget?.maxTotalBytes;
  const contextCachePolicy = Number.isFinite(configuredBufferBudget) && configuredBufferBudget > 0
    ? (() => {
      const maxBytes = Math.min(providerPolicy.contextCache.maxBytes, Math.max(67108864, Math.floor(configuredBufferBudget * 0.25)));
      return { ...providerPolicy.contextCache, maxBytes, maxEntryBytes: Math.min(providerPolicy.contextCache.maxEntryBytes, maxBytes) };
    })()
    : providerPolicy.contextCache;
  const contexts = session?.supports?.('generationContext') === true
    ? createGenerationContextCache({ policy: contextCachePolicy, create: options => session.createGenerationContext(options) }) : null;
  const executionIdentity = () => {
    if (!session) return null;
    requireValue(healthy, 'Doppler session requires replacement after failed cleanup');
    requireValue(session.loaded === true && typeof session.modelId === 'string', 'Doppler session is not ready');
    const hash = String(session.manifestHash || '').replace(/^sha256:/, '');
    requireValue(/^[a-f0-9]{64}$/.test(hash), 'Doppler session is missing its manifest identity');
    requireValue(session.modelId === model.id, 'Doppler loaded a different model');
    requireValue(!model.identity || model.identity === 'sha256:' + hash, 'Doppler loaded a different model artifact');
    requireValue(!session.activeLoRA, 'Active adapter identity requires Doppler generation evidence');
    return { model: session.modelId, modelIdentity: 'sha256:' + hash,
      adapterIdentities: [] };
  };
  const evidencedIdentity = (result, adapters) => {
    const actual = result?.evidence?.runtimeProfile?.model;
    const hash = String(actual?.manifestHash || '').replace(/^sha256:/, '');
    requireValue(actual?.modelId === model.id && 'sha256:' + hash === model.identity,
      'Doppler generation evidence has a different model artifact');
    const identities = actual.activeAdapterDigest ? [actual.activeAdapterDigest] : [];
    requireValue(JSON.stringify(identities) === JSON.stringify(adapters.map(item => item.identity)),
      'Doppler generation evidence has a different adapter artifact');
    return { model: actual.modelId, modelIdentity: 'sha256:' + hash, adapterIdentities: identities };
  };
  executionIdentity();
  const reset = async () => {
    if (!session) return;
    requireValue(typeof session.resetGenerationState === 'function', 'Doppler session cannot reset conversation state');
    try { await session.resetGenerationState(); }
    catch (error) { healthy = false; throw error; }
  };
  // Whose answers could not be read since the last good one. One person's question may keep causing it, but with a third
  // person the model itself is the likelier cause, and it is closed so that its host can load it again.
  const unreadFor = new Set();
  const unreadable = (error, owner) => {
    unreadFor.add(owner ?? null);
    console.warn(`[Model] ${model.id}: an answer could not be read (${unreadFor.size} of ${MAX_UNREAD_OWNERS} requesters): ${error.message}`);
    if (unreadFor.size < MAX_UNREAD_OWNERS) error.recoverableSession = true;
    return error;
  };
  let activeAdapterIdentity = null;
  const setAdapters = async (adapters, attemptSignal = signal) => {
    requireValue(Array.isArray(adapters) && adapters.length <= 1, 'This Doppler session supports one adapter at a time');
    const selected = adapters[0];
    if (selected) {
      requireValue(selected.baseModelIdentity === model.identity, 'Adapter targets a different base model artifact');
      requireValue(/^sha256:[a-f0-9]{64}$/.test(selected.identity), 'Exact adapter execution identity required');
      requireValue(typeof resolveAdapter === 'function', 'Verified adapter acquisition is unavailable');
    }
    requireValue(session, 'Adapters require a Doppler session');
    if (retainGovernedAdapter && selected?.publication && session.activeLoRA && activeAdapterIdentity === selected.identity) return;
    if (!selected) {
      activeAdapterIdentity = null;
      if (session.activeLoRA) await session.unloadLoRA();
      requireValue(!session.activeLoRA, 'Doppler did not remove the previous adapter');
      return;
    }
    // Doppler reads and checks the whole adapter before it replaces the active one in a single step. A failed fetch or
    // load therefore leaves the session, with the adapter it had, as it was. One that changed it still retires the model.
    const before = session.activeLoRA;
    try {
      attemptSignal.throwIfAborted();
      const acquired = await resolveAdapter(structuredClone(selected), { signal: attemptSignal });
      attemptSignal.throwIfAborted();
      requireValue(acquired?.manifest?.baseModel === model.id, 'Adapter manifest targets a different model');
      await session.loadLoRA(acquired.manifest, acquired.options);
    } catch (error) {
      if (session.activeLoRA !== before) { activeAdapterIdentity = null; throw error; }
      throw attemptSignal.aborted ? error : sessionUntouched(error);
    }
    activeAdapterIdentity = null;
    attemptSignal.throwIfAborted();
    requireValue(session.activeLoRA, 'Doppler did not apply the adapter');
  };
  return Object.freeze({
    getIdentity: executionIdentity,
    getActiveAdapterIdentity: () => session?.activeLoRA ? activeAdapterIdentity : null,
    getHardware: () => publicProviderHardware(session?.deviceInfo),
    getContextCacheStats: () => contexts?.getStats?.() ?? null,
    isReady: () => healthy && session?.loaded === true,
    reset,
    close: () => contexts?.close(),
    prepareAdapters: adapters => qualifyAdapterEntries({ adapters, setAdapters, session, qualification: providerPolicy.adapterQualification, signal, evidencedIdentity, reset, markUnhealthy: () => { healthy = false; } }),
    /** Teacher-forced log-probability of `target` after `messages`, for the receipt-bound score (mesh/target-scoring.js). */
    scoreTarget({ messages, target, signal: attemptSignal }) {
      return this.executeOperation({ operation: 'scoreTargetSequence', payload: { messages, target }, signal: attemptSignal });
    },
    /** The mesh operations this session runs besides generation (mesh/operation-envelope.js), from what it exposes. */
    supportedOperations: () => ['generate', ...(session?.supports?.('targetScoring') === true && typeof session.scoreTargetSequence === 'function'
      ? ['scoreTargetSequence'] : []), ...(typeof session?.scoreChoices === 'function' ? ['scoreChoices'] : []),
    ...(session?.supports?.('embed') === true && typeof session.embed === 'function' ? ['embed'] : [])],
    /**
     * One non-generation mesh operation on the base model, as DopplerX defines it: `scoreTargetSequence` (teacher-forced
     * log-probability of `target` after `messages` or `prompt`), `scoreChoices` (next-token logits of each choice after
     * `prompt`) and `embed` (`input`). The context bound is the session's own. Returns DopplerX's result with `modelIdentity`.
     */
    async executeOperation({ operation, payload, signal: attemptSignal }) {
      const combined = AbortSignal.any([signal, attemptSignal]);
      combined.throwIfAborted();
      if (session.activeLoRA) await setAdapters([], combined);
      const identity = executionIdentity();
      const geometry = session.supports?.('advanced') === false ? null : session.advanced?.getGenerationGeometry?.();
      const maxSeqLen = Number.isSafeInteger(geometry?.maxSeqLen) && geometry.maxSeqLen > 0 ? geometry.maxSeqLen : 4096;
      let result;
      if (operation === 'scoreTargetSequence') {
        requireValue(session?.supports?.('targetScoring') === true && typeof session.scoreTargetSequence === 'function',
          'This runtime cannot score a target sequence; install DopplerX 0.1.6 or later');
        const { messages, prompt, target } = payload ?? {};
        result = await session.scoreTargetSequence({ ...(messages === undefined ? { prompt } : { messages: structuredClone(messages) }), target, maxSeqLen },
          { signal: combined });
        requireValue(result?.schema === 'doppler.target-sequence-score/v1' && Number.isFinite(result.roundedTotalLogProb)
          && Number.isSafeInteger(result.tokenCount) && result.tokenCount > 0, 'Doppler returned an invalid target score');
      } else if (operation === 'scoreChoices') {
        requireValue(typeof session?.scoreChoices === 'function', 'This runtime cannot score choices');
        result = await session.scoreChoices({ prompt: payload?.prompt, choices: structuredClone(payload?.choices), maxSeqLen }, { signal: combined });
        requireValue(result?.schema === 'doppler.choice-scores/v1' && Array.isArray(result.choices), 'Doppler returned invalid choice scores');
      } else if (operation === 'embed') {
        requireValue(session?.supports?.('embed') === true && typeof session.embed === 'function', 'This runtime cannot embed');
        requireValue(typeof payload?.input === 'string' && payload.input.length > 0, 'Embedding input text is required');
        const evidence = await session.embed(payload.input, {});
        requireValue(evidence?.schema === 'doppler_embedding_evidence/v1' && ArrayBuffer.isView(evidence.embedding), 'Doppler returned an invalid embedding');
        // Carried as JSON: the vector as numbers, with Doppler's own input and output hashes.
        result = { schema: evidence.schema, embedding: Array.from(evidence.embedding), tokenCount: evidence.tokens?.length ?? null,
          seqLen: evidence.seqLen, embeddingMode: evidence.embeddingMode, inputHash: evidence.inputHash, outputHash: evidence.outputHash };
      } else throw new Error(`Unsupported mesh operation ${operation}`);
      combined.throwIfAborted();
      return { ...result, modelIdentity: identity.modelIdentity };
    },
    /**
     * The prompt check `generate` applies, without generating or touching the device queue: the chat-template token
     * count of `messages` and this session's sequence limit, plus the model's own default output budget. Null when
     * the session cannot tokenize locally; the request's provider still makes the final check.
     */
    async measurePrompt(messages, { settings } = {}) {
      const advanced = !session || !healthy || session.supports?.('advanced') === false ? null : session.advanced;
      if (typeof advanced?.getGenerationGeometry !== 'function' || typeof advanced?.tokenizePrompt !== 'function') return null;
      const maxSeqLen = advanced.getGenerationGeometry()?.maxSeqLen;
      if (!Number.isSafeInteger(maxSeqLen) || maxSeqLen <= 0) return null;
      const tooling = await toolCalls.prepare(structuredClone(messages), settings, { endTokenIds: () => sessionEndTokenIds(session) });
      const useChatTemplate = { ...generation, ...tooling.generation }.useChatTemplate !== false;
      return { promptTokens: advanced.tokenizePrompt(tooling.messages, { useChatTemplate }).length, maxSeqLen, useChatTemplate,
        defaultOutputTokens: Number.isSafeInteger(defaultOutput) && defaultOutput > 0 ? defaultOutput : null };
    },
    async generate(messages, onUpdate = () => {}, { signal: attemptSignal, adapters = [], maxOutputTokens, contextOwner, contextId, settings, onUsage, onPhase, onThinking }) {
      const combined = AbortSignal.any([signal, attemptSignal]);
      combined.throwIfAborted();
      requireValue(maxOutputTokens === undefined || Number.isSafeInteger(maxOutputTokens) && maxOutputTokens > 0,
        'Request maxOutputTokens must be a positive integer');
      const outputLimit = maxOutputTokens === undefined ? defaultOutput : Math.min(outputCeiling, maxOutputTokens);
      let requestGeneration = Number.isFinite(outputLimit) ? { ...generation, maxTokens: outputLimit } : generation;
      // Tool settings: Doppler's chat templates carry no tools, so the conversation is rendered to
      // plain messages here, and a call that may or must be made is enforced by a token mask whose
      // identity is returned for the receipt. A request without tools or tool messages is untouched.
      const reversePrompt = settings?.reversePrompt;
      let tooling;
      try {
        if (reversePrompt) {
          requireValue(hasReversePromptTemplate(session?.manifest),
          'Reverse prompting requires a pinned Qwen template with thinking disabled');
          requireValue(!adapters.length && maxOutputTokens === 16 && requestGeneration.maxTokens === 16,
            'Reverse prompting requires the base model and a 16-token budget');
          requestGeneration = { ...requestGeneration, ...REVERSE_PROMPT_GENERATION };
        }
        tooling = await toolCalls.prepare(messages, settings, { endTokenIds: () => sessionEndTokenIds(session) });
        // A model that declares reasoning output must open every answer with its reasoning marker,
        // which a constraint that starts at the first token forbids.
        requireValue(!tooling.constraintIdentity || !session.manifest?.inference?.output?.reasoningOutput,
          'An output constraint cannot be applied to a model that declares reasoning output');
      } catch (error) {
        // Refused before the session was touched: a request this provider cannot serve does not retire the model.
        throw Object.assign(error, { recoverableSession: true });
      }
      combined.throwIfAborted();
      messages = tooling.messages;
      requestGeneration = { ...requestGeneration, ...tooling.generation };
      let text = '', actualModel = model.id, actualIdentity = null, completion = null, timing = null;
      // The prompt's token count, known before generation only where it is tokenized for the context check.
      let promptTokenCount = null;
      const emitPhase = typeof onPhase === 'function' ? phase => {
        combined.throwIfAborted();
        requireValue(GENERATION_PHASES.includes(phase), 'Provider emitted an invalid generation phase');
        return onPhase(phase);
      } : null;
      const emitThinking = createBoundedThinkingEmitter(onThinking, maxOutcomeCharacters, combined);
      const update = delta => {
        combined.throwIfAborted();
        requireValue(typeof delta === 'string', 'Provider emitted an invalid text delta');
        text += delta;
        requireValue(text.length <= maxOutcomeCharacters, 'Model response exceeded the configured size limit');
        return onUpdate(delta);
      };
      if (session) {
        const advanced = session.supports?.('advanced') === false ? null : session.advanced;
        if (typeof advanced?.getGenerationGeometry === 'function' && typeof advanced?.tokenizePrompt === 'function') {
          const maxSeqLen = advanced.getGenerationGeometry()?.maxSeqLen;
          if (Number.isSafeInteger(maxSeqLen) && maxSeqLen > 0) {
            const promptTokens = promptTokenCount = advanced.tokenizePrompt(messages, { useChatTemplate: requestGeneration.useChatTemplate !== false }).length;
            const requiredOutputTokens = Number.isSafeInteger(requestGeneration.maxTokens) && requestGeneration.maxTokens > 0
              ? requestGeneration.maxTokens : 1;
            // Chat treats the answer budget as a ceiling; the actual prompt and template take priority.
            // Outside chat keep the exact-request semantics, including constrained 16-token probes.
            // The last token of an answer needs no room, so Doppler can produce one more than this allows and a budgeted
            // answer always ends with max-tokens, never context-limit, which requesters before Doppler 0.3.0 refuse.
            const canShrink = maxOutputTokens === undefined || (answerBudget && !reversePrompt
              && [answerBudget.defaultOutputTokens, answerBudget.maxOutputTokens].includes(maxOutputTokens));
            if (promptTokens + requiredOutputTokens > maxSeqLen && canShrink && promptTokens < maxSeqLen) {
              requestGeneration = { ...requestGeneration, maxTokens: maxSeqLen - promptTokens };
            } else if (promptTokens + requiredOutputTokens > maxSeqLen) {
              throw Object.assign(
                new Error(`Conversation plus output budget exceeds model context limit (${promptTokens} + ${requiredOutputTokens} > ${maxSeqLen} tokens)`),
                { code: 'CONTEXT_LENGTH_EXCEEDED', recoverableSession: true, status: 400 }
              );
            }
          }
        }
        // Raw compatibility sessions cancel cooperatively; the host waits for settlement.
        await reset();
        let lease = null, complete = false, adaptersSet = false;
        try {
          await setAdapters(adapters, combined);
          adaptersSet = true;
          const contextKey = typeof contextOwner === 'string' && contextOwner && typeof contextId === 'string' && contextId
            ? JSON.stringify([contextOwner, contextId, model.identity, adapters.map(item => item.identity)]) : null;
          lease = reversePrompt ? null : contexts?.acquire(contextKey);
          const cachedGeneration = lease ? { ...requestGeneration, generationContext: lease.context } : requestGeneration;
          // Reported once, after tool rendering and before the first token, so a caller can open its
          // stream with the actual input count. Where the prompt was not tokenized nothing is
          // reported: a count is never invented.
          if (typeof onUsage === 'function' && promptTokenCount > 0) {
            await onUsage({ inputTokens: promptTokenCount });
            combined.throwIfAborted();
          }
          if (adapters.length || reversePrompt) {
            const result = await generateAdapterSession({ session, messages, cachedGeneration, signal: combined,
              emitPhase, emitThinking, reversePrompt, onUpdate, maxOutcomeCharacters, onAccepted: delta => { text += delta; } });
            if (reversePrompt) {
              const actual = result.evidence?.generationConfig;
              const runtime = result.evidence?.runtimeProfile?.runtime;
              requireValue(runtime?.package === 'dopplerx' && runtime.version === DOPPLER_PACKAGE_VERSION && runtime.surface === 'node'
                && result.evidence?.backendIdentityHash === reversePrompt.backendIdentityHash
                && result.evidence.generationConfigHash === REVERSE_PROMPT_GENERATION_HASH
                && Object.entries(REVERSE_PROMPT_GENERATION).every(([key, value]) => key === 'stopSequences'
                  ? Array.isArray(actual?.stopSequences) && !actual.stopSequences.length : actual?.[key] === value),
              'Reverse-prompt execution differed from the qualified backend or decoding policy');
            }
            // Doppler owns visible output. Older callbacks supply only token IDs;
            // those sessions deliver completion text without decoding IDs here.
            requireValue(typeof result.outputText === 'string' && result.outputText.startsWith(text),
              'Doppler streamed text differs from generation evidence');
            if (!text || result.outputText.length > text.length) await update(result.outputText.slice(text.length));
            actualIdentity = evidencedIdentity(result, adapters);
            activeAdapterIdentity = actualIdentity.adapterIdentities[0] || null;
            completion = readWorkGenerationCompletion(result);
            timing = readWorkGenerationTiming(result.evidence?.stats);
            requireValue(text === result.outputText, 'Doppler streamed text differs from generation evidence');
          } else {
            actualIdentity = executionIdentity();
            const result = await consumeWorkGenerationStream(session.stream(messages, { ...cachedGeneration, signal: combined }),
              { signal: combined, onDelta: update, onPhase: emitPhase, onThinking: emitThinking, maxOutcomeCharacters });
            completion = result.completion;
            timing = readWorkGenerationTiming(session.supports?.('advanced') === false
              ? null : session.advanced?.getStats?.());
            requireValue(JSON.stringify(executionIdentity()) === JSON.stringify(actualIdentity),
              'Doppler execution identity changed during generation');
          }
          combined.throwIfAborted();
          if (!text.trim() && !ranOutOfRoom(completion)) throw unreadable(new Error('Provider returned no text'), contextOwner);
          complete = true;
          unreadFor.clear();
        } catch (error) {
          // The model ran and only its words could not be read, so this request alone fails. What it left behind is discarded
          // below, as after a stopped answer; if that fails, the cleanup's own error retires the model.
          if (error?.code === 'DOPPLER_GENERATION_OUTPUT_INVALID' && !combined.aborted) unreadable(error, contextOwner);
          throw error;
        } finally {
          try {
            lease?.release({ discard: !complete });
            await reset();
            // The adapter of a finished answer may stay for the next one, and so may the one that a failed switch left in place.
            const keep = retainGovernedAdapter && activeAdapterIdentity && (adaptersSet ? complete && adapters[0]?.publication : true);
            if (!keep) await setAdapters([]);
          }
          catch (error) { healthy = false; throw error; }
        }
        actualModel = actualIdentity.model;
      }
      combined.throwIfAborted();
      requireValue(text.trim() || ranOutOfRoom(completion), 'Provider returned no text');
      // A constraint is reported only for an answer every one of whose tokens was sampled under the mask.
      if (tooling.constraintIdentity) {
        const generated = completion?.generatedTokenCount;
        requireValue(Number.isSafeInteger(generated) && tooling.maskedSteps() >= generated,
          `Model runtime applied the output constraint to ${tooling.maskedSteps()} of ${generated ?? 'an unknown number of'} generated tokens`);
      }
      return { content: text, raw: text, requestedModel: model.id, model: actualModel,
        ...(session ? { ...actualIdentity, completion, timing, hardware: publicProviderHardware(session.deviceInfo) } : {}),
        ...(tooling.constraintIdentity ? { constraintIdentity: tooling.constraintIdentity } : {}),
        provider: model.provider, execution: 'local-scoped-session' };
    }
  });
}
