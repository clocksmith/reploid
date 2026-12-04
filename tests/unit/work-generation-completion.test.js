import { describe, expect, it, vi } from 'vitest';
import { createChatExecution } from '../../apps/poolday/host/chat-execution.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { openWorkProvider } from '../../apps/poolday/providers/work-provider.js';
import { readWorkGenerationCompletion } from '../../apps/poolday/providers/work-generation-completion.js';
import { consumeWorkGenerationStream } from '../../apps/poolday/providers/work-generation-completion.js';
import { createScopedModelSession } from '../../node_modules/dopplerx/src/client/runtime/scoped-session.js';

const model = { id: 'fixture', name: 'Fixture', provider: 'doppler', identity: 'sha256:' + 'a'.repeat(64), adapters: [] };
const complete = stopReason => ({ schema: 'doppler.generation-completion/v1', stopReason,
  promptTokenCount: 4, generatedTokenCount: 9 });

describe('Doppler termination through ordinary chat owners (injected execution)', () => {
  it.each(['local', 'network'])('retains %s completion and partial text without calling token exhaustion success', async placement => {
    let stopReason = 'max-tokens', saved = null;
    const response = () => ({ model: model.id, modelIdentity: model.identity, adapterIdentities: [],
      provider: 'doppler', content: 'Visible answer', timing: { totalMs: 150, generatedTokenCount: 9 },
      evidence: { output: { completion: complete(stopReason) } } });
    const scheduler = { getState: () => ({}), schedule: async (_request, controls) => {
      controls.onDelta('Visible answer'); return response();
    } };
    const swarm = { connect: async () => {}, hasProvider: () => true, async generate(_messages, controls) {
      const peer = 'peer:' + 'b'.repeat(24);
      if (!await controls.approve({ id: crypto.randomUUID(), operation: 'generate', modelId: model.id, modelIdentity: model.identity,
        adapterIdentities: [], providerId: peer, recipientIdentity: peer, disclosure: 'public', input: _messages, expiresAt: Date.now() + 30000 })) throw Error('Declined');
      await controls.record({ schema: 'reploid.operation-observer/v1', stage: 'approved', providerId: peer });
      controls.onPartial('Visible answer'); return { ...response(), peerId: peer };
    } };
    const execution = createChatExecution({ service: {}, models: [model], getModels: () => [model],
      profile: { generation: {}, maxOutcomeCharacters: 100 }, scheduler, swarm });
    const options = { meshId: 'mesh', participantId: 'requester', execute: execution.execute,
      store: { load: () => saved, save: value => { saved = structuredClone(value); } } };
    const workspace = createChatWorkspace(options);
    const thread = workspace.createThread({ model, permissions: { sharingScope: placement === 'local' ? 'local' : 'mesh' } });
    const truncated = await workspace.send(thread, 'Question', { authorizeDisclosure: () => true });
    expect(truncated.status).toBe('failed');
    expect(truncated.error).toContain('generation limit');
    expect(truncated.execution).toMatchObject({ stopReason: 'max-tokens', completion: complete('max-tokens') });
    expect(truncated.execution.timing).toEqual({ totalMs: 150, generatedTokenCount: 9 });
    expect(workspace.getState().threads[0].messages.at(-1)).toMatchObject({ content: 'Visible answer', status: 'failed' });
    stopReason = 'eos-token';
    const retried = await workspace.retry(thread, truncated.id, { authorizeDisclosure: () => true });
    expect(retried.status).toBe('completed');
    expect(retried.id).not.toBe(truncated.id);
    expect(retried.execution.stopReason).toBe('eos-token');
    await workspace.close();
    const restored = createChatWorkspace(options);
    expect(restored.getState().threads[0].attempts.map(attempt => attempt.execution.stopReason))
      .toEqual(['max-tokens', 'eos-token']);
    await restored.close(); await execution.close();
  });

  it('treats absent legacy metadata as unknown and rejects malformed declared metadata', () => {
    expect(readWorkGenerationCompletion({ content: 'Old answer' })).toBeNull();
    expect(() => readWorkGenerationCompletion({ completion: { ...complete('eos-token'), generatedTokenCount: -1 } }))
      .toThrow('invalid generation completion');
    expect(() => readWorkGenerationCompletion({ completion: complete('fabricated-stop') }))
      .toThrow('invalid generation completion');
  });

  it('preserves scoped stream raw counts with empty visible deltas', async () => {
    const terminal = complete('max-tokens');
    const session = { loaded: true, modelId: model.id, manifestHash: model.identity.slice(7),
      resetGenerationState: vi.fn(), async *stream() {
        yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: '' };
        yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'final' };
        yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'final', completion: terminal };
      } };
    const controller = new AbortController(), deltas = [];
    const provider = await openWorkProvider({ model, service: { open: async () => session },
      scope: 'fixture', signal: controller.signal, generation: {}, maxOutcomeCharacters: 100 });
    const result = await provider.generate([], delta => deltas.push(delta), { signal: controller.signal });
    expect(deltas).toEqual(['', 'final']);
    expect(result.completion).toEqual(terminal);
    terminal.generatedTokenCount = 100;
    expect(result.completion.generatedTokenCount).toBe(9);
  });

  it('never decodes raw adapter tokens into visible text', async () => {
    const adapter = { identity: 'sha256:' + 'b'.repeat(64), baseModelIdentity: model.identity };
    let active = null;
    const session = { loaded: true, modelId: model.id, manifestHash: model.identity.slice(7),
      get activeLoRA() { return active; }, resetGenerationState() {}, async *stream() {},
      loadLoRA() { active = 'adapter'; }, unloadLoRA() { active = null; },
      advanced: { createIncrementalDecoder() { throw new Error('Reploid must not decode raw tokens'); } },
      async generate(_messages, options) {
        options.onToken(1, ''); options.onToken(2, 'answer');
        return { outputText: 'answer!', completion: complete('eos-token'), evidence: {
          runtimeProfile: { model: { modelId: model.id, manifestHash: model.identity,
            activeAdapterDigest: adapter.identity } } } };
      } };
    const signal = new AbortController().signal, deltas = [];
    const provider = await openWorkProvider({ model, service: { open: async () => session }, signal,
      generation: {}, maxOutcomeCharacters: 100,
      resolveAdapter: async () => ({ manifest: { baseModel: model.id }, options: {} }) });
    const result = await provider.generate([], delta => deltas.push(delta), { signal, adapters: [adapter] });
    expect(deltas).toEqual(['answer', '!']);
    expect(result.content).toBe('answer!');
    expect(result.completion).toEqual(complete('eos-token'));
    expect(active).toBeNull();
  });

  it.each([
    ['missing completion', [{ schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'partial' }], /without completion/],
    ['duplicate completion', [{ schema: 'doppler.generation-event/v1', type: 'complete', outputText: '' }, { schema: 'doppler.generation-event/v1', type: 'complete', outputText: '' }], /after completion/],
    ['late text', [{ schema: 'doppler.generation-event/v1', type: 'complete', outputText: '' }, { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'late' }], /after completion/],
    ['unknown event', [{ type: 'error', message: 'failed' }], /unsupported event/],
    ['wrong schema', [{ schema: 'unknown/v1', type: 'complete', outputText: '' }], /unsupported event/],
    ['mismatched text', [{ schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'partial' }, { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'other' }], /differs/]
  ])('rejects %s and still resets the session', async (_name, events, error) => {
    const reset = vi.fn();
    const session = { loaded: true, modelId: model.id, manifestHash: model.identity.slice(7),
      resetGenerationState: reset, async *stream() {
        for (const event of events) yield { schema: 'doppler.generation-event/v1', ...event };
      } };
    const signal = new AbortController().signal;
    const provider = await openWorkProvider({ model, service: { open: async () => session },
      signal, generation: {}, maxOutcomeCharacters: 100 });
    await expect(provider.generate([], () => {}, { signal })).rejects.toThrow(error);
    expect(reset).toHaveBeenCalledTimes(2);
  });

  it('consumes the installed Doppler scoped API and forwards bounded generation options', async () => {
    const calls = [], deltas = [], phases = [], signal = new AbortController().signal;
    const handle = { loaded: true, modelId: model.id, manifestHash: model.identity.slice(7), resetGenerationState() {},
      async *generate(messages, options) {
        calls.push({ messages, options });
        options.onPhase?.('preparing');
        options.onPhase?.('thinking');
        options.onPhase?.('writing');
        yield 'Hello ';
        yield 'world';
      }
    };
    const provider = await openWorkProvider({ model, service: { open: async () => createScopedModelSession(handle) },
      signal, generation: { maxTokens: 20, temperature: 0 }, maxOutcomeCharacters: 100 });
    const messages = [{ role: 'user', content: 'Question' }];
    const result = await provider.generate(messages, text => deltas.push(text), {
      signal, maxOutputTokens: 7, onPhase: phase => phases.push(phase)
    });
    expect(result.content).toBe('Hello world'); expect(deltas).toEqual(['Hello ', 'world']);
    expect(phases).toEqual(['preparing', 'thinking', 'writing']);
    expect(calls[0]).toEqual({
      messages,
      options: { maxTokens: 7, temperature: 0, signal: expect.any(AbortSignal), onPhase: expect.any(Function), onThinking: expect.any(Function) }
    });
    await provider.generate(messages, () => {}, { signal, maxOutputTokens: 100 });
    expect(calls[1].options.maxTokens).toBe(20);
  });

  it('awaits consumers and iterator cleanup on cancellation without publishing a completion', async () => {
    const controller = new AbortController(), order = [];
    async function* events() {
      try {
        yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'partial' };
        order.push('continued');
      } finally { await Promise.resolve(); order.push('cleaned'); }
    }
    await expect(consumeWorkGenerationStream(events(), { signal: controller.signal, maxOutcomeCharacters: 100,
      async onDelta() { await Promise.resolve(); order.push('consumed'); controller.abort(new Error('Cancelled')); }
    })).rejects.toThrow('Cancelled');
    expect(order).toEqual(['consumed', 'cleaned']);
  });

  it('bounds streamed text before calling the consumer', async () => {
    const onDelta = vi.fn();
    async function* events() { yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'too long' }; }
    await expect(consumeWorkGenerationStream(events(), { signal: new AbortController().signal,
      maxOutcomeCharacters: 3, onDelta })).rejects.toThrow('size limit');
    expect(onDelta).not.toHaveBeenCalled();
  });
});
