import { describe, it, expect, vi } from 'vitest';
import { createChatContext } from '../../apps/poolday/host/chat-context.js';
import { createChatWorkspace } from '../../packages/reploid/src/chat/workspace.js';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { createChatTestService } from '../fixtures/chat-service.js';

import { bindExecutionRoute, createExecutionPolicy, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import { memoryStorage } from '../helpers/memory-storage.js';
const OPEN_POLICY = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });

const model = { id: 'verified-model', name: 'Verified model', identity: 'sha256:' + 'a'.repeat(64) };
const result = request => ({ threadId: request.threadId, attemptId: request.attemptId, modelId: model.id,
  modelIdentity: model.identity, adapterIdentities: [], content: 'A useful answer longer than the compact context word cap is still allowed.' });

describe('optional application context', () => {
  it('defaults on, bounds the complete generated prompt and uses only identity-bound catalog metadata', () => {
    expect(createChatContext({}, model, [model])).toMatchObject({ metadata: { enabled: true, maxWords: 16 } });
    expect(createChatContext({ enabled: false }, model, [model])).toMatchObject({ content: '', metadata: { enabled: false, wordCount: 0 } });
    for (const maxWords of [16, 32, 64]) {
      const context = createChatContext({ enabled: true, maxWords }, model, [model]);
      expect(context.content.split(/\s+/u).length).toBeLessThanOrEqual(maxWords);
      expect(context.metadata.wordCount).toBe(context.content.split(/\s+/u).length);
      expect(context.content).toContain('Reploid');
      expect(context.content).toContain('Answer briefly and directly; expand when asked.');
      expect(context.content).toContain(model.name);
      if (maxWords > 16) expect(context.content).toContain('Use supplied metadata');
      expect(context.metadata.mode).toBeNull();
    }
    const mismatch = createChatContext({ enabled: true }, { ...model, identity: 'sha256:' + 'b'.repeat(64) }, [model]);
    expect(mismatch.content).not.toContain(model.name); expect(mismatch.metadata.modelIdentity).toBeNull();
    const long = { ...model, name: 'Long '.repeat(100) };
    expect(createChatContext({ enabled: true }, long, [long]).content).not.toContain('Long');
    for (const selection of [{ maxWords: 17 }, { maxWords: '16' }, { enabled: 'yes' }]) {
      expect(() => createChatContext(selection)).toThrow(/Context/);
    }
  });

  it('gives a model listed as instructions-only the instructions alone, at every word cap', () => {
    const small = CANONICAL_CHAT_MODELS.find(row => row.id === 'qwen-3-5-0-8b-text-q4k-af32');
    for (const maxWords of [16, 32, 64]) {
      expect(createChatContext({ enabled: true, maxWords }, small, [small])).toMatchObject({
        content: 'Answer briefly and directly; expand when asked.', metadata: { enabled: true, maxWords, wordCount: 7, modelIdentity: small.identity } });
    }
    expect(createChatContext({ enabled: false }, small, [small]).content).toBe('');
  });

  it('persists policy per thread and discloses the exact ordered system context without truncating user purpose', async () => {
    let saved, preview;
    const store = { load: () => saved, save: data => { saved = structuredClone(data); } };
    const app = createChatWorkspace({ meshId: 'mesh', participantId: 'user', store,
      execute: async (request, controls) => {
        const recipient = 'peer:' + 'a'.repeat(24);
        const privacyBinding = await bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients: [recipient] }));
        preview = { ...result(request), id: 'preview', peerId: recipient, recipientIdentity: recipient,
          operation: 'generate', disclosure: 'public', expiresAt: Date.now() + 10000, input: request.messages, privacyBinding };
        await controls.requestApproval(preview);
        return result(request);
      } });
    const context = createChatContext({ enabled: true, maxWords: 16 }, model, [model]);
    const purpose = 'User purpose '.repeat(30);
    const thread = app.createThread({ model, privacy: OPEN_POLICY, permissions: { sharingScope: 'mesh' }, purpose, systemContext: context });
    const other = app.createThread({ model });
    const pending = app.send(thread, 'Original question');
    const attempt = app.getState().threads[0].attempts[0];
    await vi.waitFor(() => expect(app.getState().threads[0].attempts[0].approval?.id).toBe('preview'));
    expect(preview.input).toEqual([{ role: 'system', content: context.content + '\n\n' + purpose }, { role: 'user', content: 'Original question' }]);
    expect(attempt.request.messages).toEqual(preview.input);
    expect(attempt.systemContext).toEqual(context);
    expect(() => app.setSystemContext(thread, null)).toThrow(/idle/);
    app.approve(thread, attempt.id, 'preview', true);
    expect((await pending).status).toBe('completed');
    expect(app.getState().threads[1].systemContext).toBeNull();
    expect(saved.threads[0].systemContext).toEqual(context);
    const disabled = createChatContext({ enabled: false, maxWords: 64 }, model, [model]);
    app.setSystemContext(thread, disabled);
    const restored = createChatWorkspace({ meshId: 'mesh', participantId: 'user', store, execute: async request => result(request) });
    expect(restored.getState().threads[0].systemContext).toEqual(disabled);
    expect(restored.getState().threads[1].id).toBe(other);
    const next = await restored.send(thread, 'Follow-up');
    expect(next.request.messages[0]).toEqual({ role: 'system', content: purpose });
    expect(next.request.messages.at(-1).content).toBe('Follow-up');
    await app.close(); await restored.close();
  });

  it('retries the original authorized snapshot after context changes and rolls back failed policy persistence', async () => {
    let saved, failStorage = false;
    const store = { load: () => saved, save: value => { if (failStorage) throw Error('storage full'); saved = structuredClone(value); } };
    let calls = 0;
    const app = createChatWorkspace({ meshId: 'mesh', participantId: 'user', store,
      execute: async request => { if (++calls === 1) throw Error('disconnected'); return result(request); } });
    const original = createChatContext({ enabled: true }, model, [model]);
    const thread = app.createThread({ model, systemContext: original });
    const failed = await app.send(thread, 'Question');
    app.setSystemContext(thread, createChatContext({ enabled: false }, model, [model]));
    const retry = await app.retry(thread, failed.id);
    expect(retry.request).toEqual(failed.request); expect(retry.systemContext).toEqual(original);
    failStorage = true;
    const previous = app.getState().threads[0].systemContext;
    expect(() => app.setSystemContext(thread, original)).toThrow('storage full');
    expect(app.getState().threads[0].systemContext).toEqual(previous);
    failStorage = false; await app.close();
  });

  it('host updates and restores context without changing model or generation allowances', async () => {
    const storage = memoryStorage();
    const session = createChatSession({ storage, service: createChatTestService() });
    const thread = session.createThread({ model: CANONICAL_CHAT_MODELS[1], sharingScope: 'local' });
    const attempt = await session.send(thread, 'Hello');
    expect(attempt.status).toBe('completed'); expect(attempt.request.messages[0].role).toBe('system');
    expect(attempt.request.messages[0].content).toContain('Answer briefly and directly; expand when asked.');
    const identity = session.getState().activeThread.model.identity;
    session.setContextPrompt(thread, { enabled: true, maxWords: 64 });
    const optedOut = session.createThread({ model: CANONICAL_CHAT_MODELS[1], sharingScope: 'local', contextPrompt: { enabled: false } });
    const withoutContext = await session.send(optedOut, 'Hello');
    expect(withoutContext.request.messages).toEqual([{ role: 'user', content: 'Hello' }]);
    await session.close();
    const restored = createChatSession({ storage, service: createChatTestService() });
    expect(restored.getState().threads[0]).toMatchObject({ model: { identity }, systemContext: { metadata: { maxWords: 64, enabled: true } } });
    expect(restored.getState().threads[1].systemContext).toMatchObject({ content: '', metadata: { enabled: false } });
    await restored.close();
  });
});
