import { afterEach, describe, expect, it, vi } from 'vitest';

import ContextManager from '../../self/core/context-manager.js';
import pin from '../../shared/config/doppler-package.json' with { type: 'json' };
import {
  createDopplerPublicProviderAdapter,
  createReploidDopplerProvider
} from '../../self/providers/doppler-reploid.js';
import { DopplerRuntimeService } from '../../self/core/doppler-runtime-service.js';
import { GENERATION_PHASES } from '../../node_modules/dopplerx/src/inference/generation-output.js';
import { createScopedModelSession } from '../../node_modules/dopplerx/src/client/runtime/scoped-session.js';

class ConfigError extends Error {}

const setWebGpu = (value) => {
  Object.defineProperty(globalThis.navigator, 'gpu', {
    configurable: true,
    value
  });
};

/** A loaded model as Doppler's runtime hands it to the real scoped session. */
const modelHandle = (modelId, overrides = {}) => {
  const handle = {
    loaded: true,
    modelId,
    deviceInfo: { vendor: 'test' },
    activeLoRA: null,
    generateWithEvidence: vi.fn(async () => ({
      outputText: 'hello',
      tokenIds: [1, 2],
      resolution: { logicalModelId: modelId, resolvedArtifactVariantId: 'variant', resolvedExecutionId: 'execution' }
    })),
    generate: vi.fn(async function* () { yield 'hel'; yield 'lo'; }),
    advanced: {
      prefillKV: vi.fn(async () => ({ seqLen: 3 })),
      getStats: () => ({ stopReason: 'max-tokens', prefillTokens: 2, tokensGenerated: 2 })
    },
    loadLoRA: vi.fn(async (adapter) => { handle.activeLoRA = adapter.name; }),
    unloadLoRA: vi.fn(async () => { handle.activeLoRA = null; }),
    unload: vi.fn(async () => { handle.loaded = false; }),
    ...overrides
  };
  return handle;
};

/** The pinned public module: a version and `dr.open`, which returns the installed package's scoped session. */
const dopplerModule = (openHandle = (source) => modelHandle(source)) => ({
  DOPPLER_VERSION: pin.version,
  dr: {
    open: vi.fn(async (source, options) => createScopedModelSession(await openHandle(source, options))),
    listModels: vi.fn(async () => ['qwen-test'])
  }
});

const providerFor = (module) => {
  const base = createDopplerPublicProviderAdapter(module, { Errors: { ConfigError } });
  return { base, provider: createReploidDopplerProvider(base, { Errors: { ConfigError } }) };
};

describe('Reploid Doppler provider adapter', () => {
  afterEach(async () => {
    await DopplerRuntimeService.closeAll();
    setWebGpu(undefined);
    delete globalThis.REPLOID_DOPPLER_LOAD_OPTIONS;
  });

  it('adapts a scoped session to chat, stream, KV, and LoRA methods and closes it', async () => {
    setWebGpu({});
    const handle = modelHandle('qwen-test');
    const module = dopplerModule(() => handle);
    const { base, provider } = providerFor(module);
    const model = { id: 'qwen-test', maxTokens: 8, temperature: 0 };
    const messages = [{ role: 'user', content: 'hi' }];

    expect(await base.init()).toBe(true);
    const response = await provider.chat(messages, model, 'request-1');
    const updates = [];
    const streamed = await provider.stream(messages, model, (token) => updates.push(token), 'request-2');

    expect(module.dr.open).toHaveBeenCalledExactlyOnceWith('qwen-test', {});
    expect(response).toMatchObject({ requestId: 'request-1', content: 'hello', model: 'qwen-test', provider: 'doppler',
      usage: { completionTokens: 2 } });
    expect(streamed).toMatchObject({ requestId: 'request-2', content: 'hello' });
    expect(updates).toEqual(['hel', 'lo']);
    expect(handle.generateWithEvidence).toHaveBeenCalledExactlyOnceWith(messages, { maxTokens: 8, temperature: 0 });
    expect(handle.generate).toHaveBeenCalledExactlyOnceWith(messages, expect.objectContaining({ maxTokens: 8, temperature: 0 }));
    await expect(provider.prefillKV('prefix', model)).resolves.toEqual({ seqLen: 3 });
    await provider.loadLoRAAdapter({ name: 'adapter-a' });
    expect(provider.getActiveLoRA()).toBe('adapter-a');
    await provider.unloadLoRAAdapter();
    expect(provider.getActiveLoRA()).toBeNull();
    await expect(provider.getModels()).resolves.toEqual(['qwen-test']);
    await provider.destroy();
    expect(handle.unload).toHaveBeenCalledOnce();
    await expect(base.chat(messages, model)).rejects.toThrow('Doppler model is not loaded');
  });

  it('starts each full context prefix at zero and keeps overlapping raw prefills separate', async () => {
    setWebGpu({});
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    let position = 7;
    const handle = modelHandle('selected', { advanced: {
      resetToSeqLen: vi.fn(length => { position = length; }),
      prefillKV: async (text) => {
        const start = position++;
        if (text === 'one') { entered.resolve(); await resume.promise; }
        return { cache: { destroy() {} }, seqLen: position, tokens: [text], start };
      }
    } });
    const { provider } = providerFor(dopplerModule(() => handle));
    const model = { id: 'selected' };
    const context = ContextManager.factory({ Utils: { logger: {} }, LLMClient: provider });
    const a = context.createSharedPrefix([], model, { prompt: 'one' });
    await entered.promise;
    const b = context.createSharedPrefix([], model, { prompt: 'two' });
    expect(handle.advanced.resetToSeqLen).toHaveBeenCalledTimes(1);
    resume.resolve();
    for (const { snapshot } of await Promise.all([a, b])) {
      expect(snapshot).toMatchObject({ start: 0, seqLen: 1 });
      snapshot.cache.destroy();
    }
    // Direct advanced callers may intentionally append to the current sequence.
    expect(await provider.prefillKV('append', model)).toMatchObject({ start: 1, seqLen: 2 });
    await provider.destroy();
  });

  it('protects a paused stream from a full-prefix reset until the consumer returns it', async () => {
    setWebGpu({});
    const handle = modelHandle('selected');
    handle.advanced.resetToSeqLen = vi.fn();
    const { base } = providerFor(dopplerModule(() => handle));
    await base.loadModel('selected');
    const stream = base.stream('chat');
    expect((await stream.next()).done).toBe(false);
    await expect(base.prefillKV('prefix', { freshPrefix: true })).rejects.toThrow('session is in use');
    expect(handle.advanced.resetToSeqLen).not.toHaveBeenCalled();
    await stream.return();
    await base.prefillKV('prefix', { freshPrefix: true });
    expect(handle.advanced.resetToSeqLen).toHaveBeenCalledExactlyOnceWith(0);
    await base.destroy();
  });

  it('keeps structured load progress out of the text token stream', async () => {
    setWebGpu({});
    const { provider } = providerFor(dopplerModule((source, options) => {
      options.onProgress?.({ stage: 'download-start', percent: 25 });
      options.onProgress?.({ stage: 'warming', progress: 0.5 });
      return modelHandle(source, { generate: async function* () { yield 'ready'; } });
    }));
    const updates = [];

    const result = await provider.stream(
      [{ role: 'user', content: 'hi' }],
      { id: 'qwen-test' },
      (text) => updates.push(text),
      'request-progress'
    );

    expect(result.content).toBe('ready');
    expect(updates).toEqual([
      '[System: Downloading model... 25%]\n',
      '[System: Loading model into GPU... 50%]\n',
      'ready'
    ]);
  });

  it('takes only text deltas from the event stream and surfaces a failed stream', async () => {
    setWebGpu({});
    const { provider } = providerFor(dopplerModule((source) => modelHandle(source, {
      generate: async function* (_input, { onPhase }) {
        onPhase(GENERATION_PHASES[0]);
        yield 'partial';
        throw new Error('device lost');
      }
    })));
    const updates = [];

    await expect(provider.stream(
      [{ role: 'user', content: 'hi' }],
      { id: 'qwen-test' },
      (text) => updates.push(text),
      'request-failed-stream'
    )).rejects.toThrow('device lost');
    expect(updates).toEqual(['partial']);
  });

  it('scopes promoted runtime options to the intended model and closes the one it replaces', async () => {
    setWebGpu({});
    const handles = [];
    const module = dopplerModule((source) => handles[handles.push(modelHandle(source)) - 1]);
    const { base } = providerFor(module);
    await base.init();
    globalThis.REPLOID_DOPPLER_LOAD_OPTIONS = {
      scopeModelId: 'qwen-target',
      optimizationProfileHash: 'sha256:profile',
      isolatedLoader: true,
      runtimeConfig: { shared: { kernelWarmup: { enabled: true } } }
    };

    await base.loadModel('qwen-other');
    await base.loadModel('qwen-target');

    expect(module.dr.open).toHaveBeenNthCalledWith(1, 'qwen-other', {});
    expect(module.dr.open).toHaveBeenNthCalledWith(2, 'qwen-target', {
      isolatedLoader: true,
      runtimeConfig: { shared: { kernelWarmup: { enabled: true } } }
    });
    expect(handles.map((handle) => handle.loaded)).toEqual([false, true]);
  });

  it('forwards only the supported Doppler tooling surface', async () => {
    const base = {
      getCapabilities: vi.fn(() => ({ available: true, initialized: true })),
      destroy: vi.fn(async () => {})
    };
    const tooling = {
      runBrowserCommand: vi.fn(async () => ({ ok: true })),
      validateRuntimeOptimizationContract: vi.fn((contract) => contract),
      hashRuntimeOptimizationContract: vi.fn(() => 'sha256:contract'),
      enumerateRuntimeOptimizationCandidates: vi.fn(() => [{ candidateId: 'candidate-a' }]),
      materializeRuntimeOptimizationCandidate: vi.fn(() => ({ runtimeConfig: {} })),
      evaluateBrowserRuntimeOptimizationCandidate: vi.fn(async () => ({
        decision: { accepted: true }
      }))
    };
    const provider = createReploidDopplerProvider(base, {
      Errors: { ConfigError },
      loadTooling: vi.fn(async () => tooling)
    });
    const contract = { schema: 'test' };

    await expect(provider.tooling.runBrowserCommand({ request: {} })).resolves.toEqual({ ok: true });
    await expect(provider.tooling.optimization.validateContract(contract)).resolves.toBe(contract);
    await expect(provider.tooling.optimization.hashContract(contract)).resolves.toBe('sha256:contract');
    await expect(provider.tooling.optimization.enumerateCandidates(contract)).resolves.toEqual([
      { candidateId: 'candidate-a' }
    ]);
    expect(provider.bench).toBeUndefined();
  });

  it('keeps the requested registry identity when Doppler reports a source URL', async () => {
    setWebGpu({});
    const url = 'https://models.example.test/qwen-test';
    const module = dopplerModule(() => modelHandle(url));
    const { base } = providerFor(module);

    await base.init();
    await base.loadModel('qwen-test', url);

    expect(module.dr.open).toHaveBeenCalledExactlyOnceWith({ url }, {});
    expect(base.getCapabilities().currentModelId).toBe('qwen-test');
    expect(base.getCurrentModelId()).toBe('qwen-test');
  });

  it('refuses a module that is not the pinned scoped-session runtime', async () => {
    setWebGpu({});
    for (const module of [{}, { load: vi.fn() }, { DOPPLER_VERSION: pin.version, dr: { load: vi.fn() } }]) {
      expect(() => createDopplerPublicProviderAdapter(module, { Errors: { ConfigError } }))
        .toThrow('Doppler public module does not expose dr.open');
    }
    const other = { ...dopplerModule(), DOPPLER_VERSION: '0.0.0' };
    await expect(providerFor(other).base.loadModel('qwen-test')).rejects.toThrow(`Reploid requires Doppler ${pin.version}; loaded 0.0.0`);
    expect(other.dr.open).not.toHaveBeenCalled();
    const unscoped = { DOPPLER_VERSION: pin.version, dr: { open: vi.fn(async () => modelHandle('qwen-test')) } };
    await expect(providerFor(unscoped).base.loadModel('qwen-test')).rejects.toThrow('invalid scoped session');
  });

  it('fails closed without WebGPU before opening a model', async () => {
    setWebGpu(undefined);
    const module = dopplerModule();
    await expect(providerFor(module).provider.chat([], { id: 'qwen-test' }, 'request')).rejects.toThrow(
      'Doppler not available - WebGPU may not be supported'
    );
    expect(module.dr.open).not.toHaveBeenCalled();
  });
});
