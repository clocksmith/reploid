import { describe, it, expect } from 'vitest';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { catalogContextLimit, calibrationOf, estimatePromptTokens, projectContextBudget } from '../../apps/poolday/host/decisions/context-budget.js';
import chatModels from '../../shared/config/chat-models.json' with { type: 'json' };

const inkling = chatModels.find(model => model.id === 'inkling-2-mini-text-bf16-af32');
const model = { id: 'model-a', name: 'Model A', identity: 'sha256:' + 'a'.repeat(64) };
const result = (request, content) => ({ threadId: request.threadId, attemptId: request.attemptId, modelId: request.model.id,
  modelIdentity: request.model.identity, adapterIdentities: [], content,
  execution: { completion: { promptTokenCount: 40, generatedTokenCount: 5 }, modelIdentity: request.model.identity } });

describe('context preview messages', () => {
  it('previews exactly the messages Send then dispatches, and changes nothing', async () => {
    const sent = [];
    let data;
    const app = createChatWorkspace({ meshId: 'm', participantId: 'alice', store: { load: () => data, save: value => { data = structuredClone(value); } },
      execute: async request => { sent.push(structuredClone(request.messages)); return result(request, `Answer ${sent.length}`); } });
    const thread = app.createThread({ model, purpose: 'Be brief.' });
    await app.send(thread, 'First question');
    const before = JSON.stringify(app.getState());
    const preview = app.previewMessages(thread, 'Second question');
    expect(JSON.stringify(app.getState())).toBe(before);
    await app.send(thread, 'Second question');
    expect(preview).toEqual(sent[1]);
    expect(preview.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(app.previewMessages(thread, 'Only this', { searched: true })).toEqual([{ role: 'user', content: 'Only this' }]);
    await app.close();
  });
});

describe('context budget', () => {
  it('reads the declared limit from the catalog, not a fixed model', () => {
    expect(catalogContextLimit(inkling)).toBe(8192);
    expect(catalogContextLimit({ contextLength: 262144, loadOptions: { runtimeConfig: { inference: { kvcache: { maxSeqLen: 4096 } } } } })).toBe(4096);
    expect(catalogContextLimit({})).toBeNull();
  });

  it('uses the exact local measurement and refuses an output budget that cannot shrink', () => {
    const fits = projectContextBudget({ messages: [], model: inkling, route: 'local', measured: { promptTokens: 1000, limit: 8192, outputTokens: 256 } });
    expect(fits).toMatchObject({ basis: 'exact', state: 'ok', text: '1,000 of 8,192 tokens', carryForward: false });
    expect(fits.detail).toContain("chat template");
    const over = projectContextBudget({ messages: [], model: inkling, route: 'local', measured: { promptTokens: 8000, limit: 8192, outputTokens: 256 } });
    expect(over).toMatchObject({ basis: 'exact', state: 'over', carryForward: true });
  });

  it('labels a remote route as an estimate whose answer can shrink, and leaves the final check to the provider', () => {
    const messages = [{ role: 'user', content: 'x'.repeat(26000) }];
    const near = projectContextBudget({ messages, model: inkling, route: 'remote' });
    expect(near.basis).toBe('estimate');
    expect(near.text.startsWith('≈ ')).toBe(true);
    expect(near.state).toBe('near');
    expect(near.detail).toContain('the computer that answers makes the final check');
    expect(near.outputTokens).toBe(2048);
    const shrunk = projectContextBudget({ messages: [], model: inkling, route: 'remote',
      measured: { promptTokens: 8100, limit: 8192, outputTokens: 256, outputShrinks: true } });
    expect(shrunk).toMatchObject({ state: 'near', outputTokens: 256, replyTokens: 92 });
    expect(shrunk.detail).toContain('shrinks');
    const over = projectContextBudget({ messages: [{ role: 'user', content: 'x'.repeat(30000) }], model: inkling, route: 'remote' });
    expect(over).toMatchObject({ state: 'over', replyTokens: 0, carryForward: true });
    expect(projectContextBudget({ messages, model: { id: 'unknown' } })).toMatchObject({ basis: 'unavailable', carryForward: false });
  });

  it('calibrates from the last measured answer of the same model', () => {
    const thread = { attempts: [{ status: 'completed', request: { messages: [{ role: 'user', content: 'y'.repeat(100) }] },
      execution: { modelIdentity: model.identity, completion: { promptTokenCount: 58 } } }] };
    const rate = calibrationOf(thread, model);
    expect(rate).toBeCloseTo(0.5);
    expect(calibrationOf(thread, { ...model, identity: 'sha256:' + 'b'.repeat(64) })).toBeNull();
    expect(estimatePromptTokens([{ role: 'user', content: 'y'.repeat(100) }], rate)).toBe(58);
    expect(projectContextBudget({ messages: [{ role: 'user', content: 'y'.repeat(100) }], model: inkling, calibration: rate }).detail)
      .toContain("last measured answer");
  });
});
