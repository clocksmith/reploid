// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { openWorkProvider } from '../../shared/providers/work-provider.js';
import { consumeWorkGenerationStream } from '../../shared/infrastructure/generation-completion.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

const model = { id: 'fixture', name: 'Fixture', provider: 'doppler', identity: 'sha256:' + 'a'.repeat(64), adapters: [] };
const privacy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const complete = { schema: 'doppler.generation-completion/v1', stopReason: 'eos-token', promptTokenCount: 4, generatedTokenCount: 6 };

describe('generation phase transport', () => {
  it('consumes typed Doppler phase events without fabricating phases when absent', async () => {
    const phases = [];
    const deltas = [];
    const session = {
      loaded: true, modelId: model.id, manifestHash: model.identity.slice(7),
      resetGenerationState: vi.fn(),
      async *stream() {
        yield { schema: 'doppler.generation-event/v1', type: 'phase', phase: 'preparing' };
        yield { schema: 'doppler.generation-event/v1', type: 'phase', phase: 'thinking' };
        yield { schema: 'doppler.generation-event/v1', type: 'phase', phase: 'writing' };
        yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'Answer' };
        yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'Answer', completion: complete };
      }
    };
    const signal = new AbortController().signal;
    const provider = await openWorkProvider({ model, service: { open: async () => session },
      signal, generation: {}, maxOutcomeCharacters: 100 });
    const result = await provider.generate([], delta => deltas.push(delta), { signal, onPhase: phase => phases.push(phase) });
    expect(phases).toEqual(['preparing', 'thinking', 'writing']);
    expect(deltas).toEqual(['Answer']);
    expect(result.content).toBe('Answer');

    await expect(consumeWorkGenerationStream((async function* () {
      yield { schema: 'doppler.generation-event/v1', type: 'phase', phase: '<think>raw</think>' };
    })(), { signal, onDelta: () => {}, maxOutcomeCharacters: 100 })).rejects.toThrow('invalid generation phase');
  });

  it('carries typed phase events on reploid:generation-update with no raw reasoning on the wire', async () => {
    const f = await createRecoveryMesh(cleanup, {
      execute: async (_messages, onUpdate, controls) => {
        controls.onPhase?.('preparing');
        controls.onPhase?.('thinking');
        controls.onPhase?.('thinking');
        controls.onPhase?.('not-a-phase');
        controls.onPhase?.('writing');
        onUpdate('Clean answer');
        return { ...f.response, content: 'Clean answer', raw: 'Clean answer' };
      }
    });
    const observed = [];
    const chunks = [];
    const result = await f.requesterMesh.generate(f.messages, chunk => chunks.push(chunk), {
      modelId: f.response.model, modelIdentity: f.response.modelIdentity, privacy,
      onPhase: phase => observed.push(phase)
    });
    expect(observed).toEqual(['preparing', 'thinking', 'writing']);
    expect(chunks).toEqual(['Clean answer']);
    expect(result.content).toBe('Clean answer');
    const updates = f.wire.filter(item => item.type === 'reploid:generation-update').map(item => item.payload);
    const phaseFrames = updates.filter(frame => frame.phase !== undefined);
    expect(phaseFrames.map(frame => frame.phase)).toEqual(['preparing', 'thinking', 'writing']);
    for (const frame of phaseFrames) {
      expect(Object.keys(frame).sort()).toEqual(['phase', 'requestId']);
      expect(JSON.stringify(frame)).not.toMatch(/<think>|<\/think>|reasoning/i);
    }
  });

  it('reports no phase for a peer that never sends phase updates and ignores malformed phase frames', async () => {
    let injected = false;
    const f = await createRecoveryMesh(cleanup, {
      execute: async (_messages, onUpdate) => {
        onUpdate('Plain answer');
        return { ...f.response, content: 'Plain answer', raw: 'Plain answer' };
      },
      intercept(type, payload) {
        if (type === 'reploid:generation-update' && !injected) {
          injected = true;
          f.wire.push({ type, payload: { requestId: payload.requestId, phase: '<think>spoof</think>' } });
        }
      }
    });
    const observed = [];
    const result = await f.requesterMesh.generate(f.messages, () => {}, {
      modelId: f.response.model, modelIdentity: f.response.modelIdentity, privacy,
      onPhase: phase => observed.push(phase)
    });
    expect(observed).toEqual([]);
    expect(result.content).toBe('Plain answer');
  });

  it.each(['complete', 'timeout', 'disconnect', 'cancel'])('clears live generationPhase on %s in chat workspace', async outcome => {
    let saved = null;
    const seenPhases = [];
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const workspace = createChatWorkspace({
      meshId: 'mesh',
      participantId: 'requester',
      store: { load: () => saved, save: value => { saved = structuredClone(value); } },
      execute: async (request, controls) => {
        controls.onState({ threadId: request.threadId, attemptId: request.attemptId, status: 'executing',
          execution: { provider: 'doppler', placement: 'local-webgpu' } });
        controls.onPhase({ threadId: request.threadId, attemptId: request.attemptId, phase: 'preparing' });
        controls.onPhase({ threadId: request.threadId, attemptId: request.attemptId, phase: 'thinking' });
        if (outcome === 'cancel') {
          controls.signal.addEventListener('abort', () => release(), { once: true });
          await gate;
          controls.signal.throwIfAborted();
        }
        if (outcome === 'timeout') {
          throw Object.assign(new Error('Answer deadline exceeded'), { code: 'ANSWER_DEADLINE_EXCEEDED' });
        }
        if (outcome === 'disconnect') {
          throw new Error('Execution peer disconnected; retry requires a new attempt');
        }
        controls.onPhase({ threadId: request.threadId, attemptId: request.attemptId, phase: 'writing' });
        controls.onDelta({ threadId: request.threadId, attemptId: request.attemptId, sequence: 0, text: 'Done' });
        return { threadId: request.threadId, attemptId: request.attemptId, modelId: model.id, modelIdentity: model.identity,
          adapterIdentities: [], content: 'Done', execution: { provider: 'doppler', placement: 'local-webgpu' } };
      }
    });
    const unsubscribe = workspace.subscribe(state => {
      const phase = state.threads[0]?.attempts.at(-1)?.execution?.generationPhase ?? null;
      if (phase) seenPhases.push(phase);
    });
    const thread = workspace.createThread({ model, permissions: { sharingScope: 'local' } });
    const pending = workspace.send(thread, 'Question');
    if (outcome === 'cancel') {
      await Promise.resolve();
      await workspace.cancel(thread);
    }
    const attempt = await pending;
    unsubscribe();
    expect(seenPhases).toContain('preparing');
    expect(seenPhases).toContain('thinking');
    expect(attempt.execution?.generationPhase).toBeUndefined();
    const persisted = workspace.getState().threads[0].attempts.at(-1);
    expect(persisted.execution?.generationPhase).toBeUndefined();
    await workspace.close();
  });

  it('streams Doppler thinking-delta separately from answer text, and only as much as maxOutcomeCharacters', async () => {
    const thinking = [];
    const deltas = [];
    const session = {
      loaded: true, modelId: model.id, manifestHash: model.identity.slice(7),
      resetGenerationState: vi.fn(),
      async *stream() {
        yield { schema: 'doppler.generation-event/v1', type: 'phase', phase: 'thinking' };
        yield { schema: 'doppler.generation-event/v1', type: 'thinking-delta', text: 'Let me ' };
        yield { schema: 'doppler.generation-event/v1', type: 'thinking-delta', text: 'check.' };
        yield { schema: 'doppler.generation-event/v1', type: 'phase', phase: 'writing' };
        yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'Answer' };
        yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'Answer', thinkingText: 'Let me check.', completion: complete };
      }
    };
    const signal = new AbortController().signal;
    const provider = await openWorkProvider({ model, service: { open: async () => session },
      signal, generation: {}, maxOutcomeCharacters: 100 });
    const result = await provider.generate([], delta => deltas.push(delta), { signal, onThinking: text => thinking.push(text) });
    expect(thinking).toEqual(['Let me ', 'check.']);
    expect(deltas).toEqual(['Answer']);
    expect(result.content).toBe('Answer');

    // Thinking past the limit is dropped; the answer after it still arrives.
    const shown = [];
    expect(await consumeWorkGenerationStream((async function* () {
      yield { schema: 'doppler.generation-event/v1', type: 'thinking-delta', text: 'x'.repeat(7) };
      yield { schema: 'doppler.generation-event/v1', type: 'thinking-delta', text: 'y'.repeat(7) };
      yield { schema: 'doppler.generation-event/v1', type: 'thinking-delta', text: 'z' };
      yield { schema: 'doppler.generation-event/v1', type: 'text-delta', text: 'Answer' };
      yield { schema: 'doppler.generation-event/v1', type: 'complete', outputText: 'Answer', completion: complete };
    })(), { signal, onDelta: () => {}, onThinking: text => { shown.push(text); }, maxOutcomeCharacters: 10 })).toMatchObject({ content: 'Answer' });
    expect(shown).toEqual(['xxxxxxx', 'yyy']);
  });

  it('carries thinking chunks on reploid:generation-update without polluting answer text or older requesters', async () => {
    const f = await createRecoveryMesh(cleanup, {
      execute: async (_messages, onUpdate, controls) => {
        controls.onPhase?.('thinking');
        controls.onThinking?.('Step 1. ');
        controls.onThinking?.('Step 2.');
        controls.onPhase?.('writing');
        onUpdate('Final answer');
        return { ...f.response, content: 'Final answer', raw: 'Final answer' };
      }
    });
    const observedThinking = [];
    const chunks = [];
    const result = await f.requesterMesh.generate(f.messages, chunk => chunks.push(chunk), {
      modelId: f.response.model, modelIdentity: f.response.modelIdentity, privacy,
      onThinking: text => observedThinking.push(text)
    });
    expect(observedThinking).toEqual(['Step 1. ', 'Step 2.']);
    expect(chunks).toEqual(['Final answer']);
    expect(result.content).toBe('Final answer');
    const thinkingFrames = f.wire
      .filter(item => item.type === 'reploid:generation-update' && item.payload.thinking !== undefined)
      .map(item => item.payload);
    expect(thinkingFrames.map(frame => frame.thinking)).toEqual(['Step 1. ', 'Step 2.']);

    const silentResult = await f.requesterMesh.generate(f.messages, () => {}, {
      modelId: f.response.model, modelIdentity: f.response.modelIdentity, privacy
    });
    expect(silentResult.content).toBe('Final answer');
  });
});

describe('chat workspace thinking', () => {
  it('keeps streamed thinking on the attempt, out of the answer and the next prompt, capped, and across reload', async () => {
    let saved = null;
    const requests = [];
    const store = { load: () => saved, save: value => { saved = structuredClone(value); } };
    const execute = async (request, controls) => {
      requests.push(structuredClone(request));
      const at = { threadId: request.threadId, attemptId: request.attemptId };
      controls.onState({ ...at, status: 'executing', execution: { provider: 'doppler', placement: 'local-webgpu' } });
      controls.onPhase({ ...at, phase: 'thinking' });
      controls.onThinking({ ...at, text: 'Let me ' });
      controls.onThinking({ ...at, text: 'check.' });
      controls.onThinking({ ...at, text: 'x'.repeat(10_000_000) });
      controls.onPhase({ ...at, phase: 'writing' });
      controls.onDelta({ ...at, sequence: 0, text: 'Paris' });
      return { ...at, modelId: model.id, modelIdentity: model.identity, adapterIdentities: [], content: 'Paris',
        execution: { provider: 'doppler', placement: 'local-webgpu' } };
    };
    const workspace = createChatWorkspace({ meshId: 'mesh', participantId: 'requester', store, execute });
    const thread = workspace.createThread({ model, permissions: { sharingScope: 'local' } });
    const attempt = await workspace.send(thread, 'Capital of France?');
    const stored = workspace.view().threads[0];
    const limit = JSON.parse(JSON.stringify(stored)).attempts.at(-1).thinking.length;
    expect(attempt.status).toBe('completed');
    expect(stored.attempts.at(-1).thinking.startsWith('Let me check.x')).toBe(true);
    expect(limit).toBeLessThan(10_000_000);
    expect(stored.messages.at(-1).content).toBe('Paris');
    expect(JSON.stringify(stored.messages)).not.toContain('Let me check');

    await workspace.send(thread, 'And Germany?');
    expect(JSON.stringify(requests.at(-1).messages)).not.toContain('Let me check');

    const reloaded = createChatWorkspace({ meshId: 'mesh', participantId: 'requester', store, execute });
    expect(reloaded.view().threads[0].attempts[0].thinking.startsWith('Let me check.')).toBe(true);
    saved.threads[0].attempts[0].thinking = 42;
    const malformed = createChatWorkspace({ meshId: 'mesh', participantId: 'requester', store, execute });
    expect(malformed.view().threads[0].attempts[0].thinking).toBeUndefined();
  });
});
