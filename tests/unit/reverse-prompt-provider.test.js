// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { openScopedModelProvider } from '../../shared/infrastructure/scoped-model-provider.js';
import { REVERSE_PROMPT_GENERATION, REVERSE_PROMPT_GENERATION_HASH } from '../../shared/infrastructure/reverse-prompt-profile.js';
import { normalizeGenerationSettings } from '../../packages/reploid/src/mesh/generation-settings.js';
import { DOPPLER_PACKAGE_VERSION } from '../../shared/config/doppler-local-models.js';
import workProfile from '../../apps/poolday/config/work-profile.json' with { type: 'json' };

const digest = 'sha256:' + 'a'.repeat(64);
const backend = 'sha256:' + 'b'.repeat(64);
const settings = normalizeGenerationSettings({ maxOutputTokens: 16,
  reversePrompt: { schema: 'reploid.reverse-prompt/v1', backendIdentityHash: backend } });

it('enforces the backend, fresh state and non-thinking Qwen decoding before returning a scored output', async () => {
  const model = { id: 'small', provider: 'doppler', identity: digest };
  const messages = [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'A greeting?' }];
  const signal = new AbortController().signal;
  const session = { loaded: true, modelId: model.id, manifestHash: digest, activeLoRA: null,
    manifest: { inference: { chatTemplate: { enabled: true, type: 'qwen', thinking: false } } },
    supports: key => key === 'generationContext', resetGenerationState: vi.fn(), stream: vi.fn(),
    createGenerationContext: vi.fn(), generate: vi.fn() };
  const evidence = { generationConfig: REVERSE_PROMPT_GENERATION, generationConfigHash: REVERSE_PROMPT_GENERATION_HASH, backendIdentityHash: backend, runtimeProfile: {
    runtime: { package: 'dopplerx', version: DOPPLER_PACKAGE_VERSION, surface: 'node' },
    model: { modelId: model.id, manifestHash: digest } } };
  session.generate.mockResolvedValue({ outputText: 'Hello', evidence, completion: { schema: 'doppler.generation-completion/v1',
    stopReason: 'eos-token', promptTokenCount: 5, generatedTokenCount: 2 } });
  const provider = await openScopedModelProvider({ model, service: { open: async () => session }, scope: 'daily-fixture',
    signal, providerPolicy: workProfile, generation: { temperature: 1, topK: 30, maxTokens: 64 }, maxOutcomeCharacters: 1024 });
  const onText = vi.fn(), controls = { signal, maxOutputTokens: 16, settings, contextOwner: 'player', contextId: 'older-game' };
  try {
    await expect(provider.generate(messages, onText, controls)).resolves.toMatchObject({ content: 'Hello' });
    expect(session.generate.mock.calls[0][1]).toMatchObject(REVERSE_PROMPT_GENERATION);
    expect(session.createGenerationContext).not.toHaveBeenCalled();
    expect(session.resetGenerationState).toHaveBeenCalledTimes(2);
    expect(session.stream).not.toHaveBeenCalled();
    expect(onText).toHaveBeenCalledOnce();

    evidence.backendIdentityHash = 'sha256:' + 'f'.repeat(64);
    await expect(provider.generate(messages, onText, controls)).rejects.toThrow('qualified backend');
    expect(onText).toHaveBeenCalledOnce();
    evidence.backendIdentityHash = backend;
    evidence.generationConfigHash = 'sha256:' + 'c'.repeat(64);
    await expect(provider.generate(messages, onText, controls)).rejects.toThrow('decoding policy');
    evidence.generationConfigHash = REVERSE_PROMPT_GENERATION_HASH;
    session.manifest.inference.chatTemplate.thinking = true;
    await expect(provider.generate(messages, onText, controls)).rejects.toThrow('thinking disabled');
    expect(session.generate).toHaveBeenCalledTimes(3);
  } finally { await provider.close(); }
});

it('streams non-empty adapter deltas in order via async onUpdate and preserves legacy fallback', async () => {
  const model = { id: 'inkling', provider: 'doppler', identity: digest };
  const messages = [{ role: 'user', content: 'Say hi.' }];
  const adapterIdentity = 'sha256:' + 'c'.repeat(64);
  const adapter = { identity: adapterIdentity, baseModelIdentity: digest };
  const signal = new AbortController().signal;
  let activeLoRA = null;
  let script = async () => {};
  const session = {
    loaded: true,
    modelId: model.id,
    manifestHash: digest,
    get activeLoRA() { return activeLoRA; },
    supports: key => key === 'generationContext',
    resetGenerationState: vi.fn(),
    stream: vi.fn(),
    createGenerationContext: vi.fn(),
    loadLoRA: vi.fn(async manifest => { activeLoRA = { manifest }; }),
    unloadLoRA: vi.fn(async () => { activeLoRA = null; }),
    generate: vi.fn(async (_messages, options) => script(options)),
  };
  const baseEvidence = {
    runtimeProfile: {
      model: { modelId: model.id, manifestHash: digest, activeAdapterDigest: adapterIdentity },
    },
  };
  const provider = await openScopedModelProvider({
    model,
    service: { open: async () => session },
    scope: 'adapter-stream-test',
    signal,
    providerPolicy: workProfile,
    generation: { temperature: 0.2, maxTokens: 64 },
    maxOutcomeCharacters: 1024,
    resolveAdapter: async () => ({ manifest: { baseModel: model.id }, options: {} }),
  });

  try {
    // 1. Live async deltas serialize strictly in order, ignore empty marker deltas, forward phases, and skip trailing empty update.
    const phases = [];
    const delivered = [];
    let inFlight = 0;
    let maxConcurrent = 0;
    script = async options => {
      options.onPhase?.('preparing');
      options.onPhase?.('thinking');
      options.onToken?.(200008, '');
      options.onPhase?.('writing');
      options.onToken?.(1, 'Hello');
      options.onToken?.(2, ' ');
      options.onToken?.(3, 'world');
      return {
        outputText: 'Hello world',
        evidence: baseEvidence,
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 4, generatedTokenCount: 4 },
      };
    };
    const res1 = await provider.generate(
      messages,
      async delta => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise(resolve => setTimeout(resolve, delta === 'Hello' ? 15 : 2));
        inFlight--;
        delivered.push(delta);
      },
      { signal, adapters: [adapter], onPhase: phase => phases.push(phase) }
    );
    expect(res1.content).toBe('Hello world');
    expect(maxConcurrent).toBe(1);
    expect(delivered).toEqual(['Hello', ' ', 'world']);
    expect(phases).toEqual(['preparing', 'thinking', 'writing']);

    // 2. Trailing bytes flushed at completion still deliver cleanly after streamed deltas.
    const trailing = [];
    script = async options => {
      options.onToken?.(1, 'Hel');
      return {
        outputText: 'Hello!',
        evidence: baseEvidence,
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 4, generatedTokenCount: 2 },
      };
    };
    const res2 = await provider.generate(messages, delta => trailing.push(delta), { signal, adapters: [adapter] });
    expect(res2.content).toBe('Hello!');
    expect(trailing).toEqual(['Hel', 'lo!']);

    // 3. Backward compatibility: legacy session emitting empty onToken deltas still delivers outputText once at completion.
    const legacy = [];
    script = async options => {
      options.onToken?.(1, '');
      options.onToken?.(2, '');
      return {
        outputText: 'Legacy output',
        evidence: baseEvidence,
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 4, generatedTokenCount: 2 },
      };
    };
    const res3 = await provider.generate(messages, delta => legacy.push(delta), { signal, adapters: [adapter] });
    expect(res3.content).toBe('Legacy output');
    expect(legacy).toEqual(['Legacy output']);

    // 4. Safety check: final evidence diverging from streamed prefix rejects.
    script = async options => {
      options.onToken?.(1, 'Draft');
      return {
        outputText: 'Different',
        evidence: baseEvidence,
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 4, generatedTokenCount: 2 },
      };
    };
    await expect(provider.generate(messages, () => {}, { signal, adapters: [adapter] }))
      .rejects.toThrow('Doppler streamed text differs from generation evidence');

    // 5. Async onUpdate errors propagate cleanly after draining in-flight delivery.
    script = async options => {
      options.onToken?.(1, 'First');
      await new Promise(resolve => setTimeout(resolve, 15));
      return {
        outputText: 'First',
        evidence: baseEvidence,
        completion: { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 4, generatedTokenCount: 1 },
      };
    };
    await expect(provider.generate(messages, async () => {
      await new Promise(resolve => setTimeout(resolve, 2));
      throw new Error('sink write failed');
    }, { signal, adapters: [adapter] })).rejects.toThrow('sink write failed');
  } finally { await provider.close(); }
});
