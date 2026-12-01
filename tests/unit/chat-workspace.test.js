import { describe, it, expect, vi } from 'vitest';
import { createChatWorkspace, canRetryLongAnswer } from '../../packages/reploid/src/chat/workspace.js';
import { createExecutionPolicy, bindExecutionRoute, plaintextExecutionRoute } from '../../packages/reploid/src/chat/execution-policy.js';
import policy from '../../packages/reploid/src/chat/policy.json';

const model = { id: 'model-a', name: 'Model A', identity: 'sha256:' + 'a'.repeat(64) };
const openPolicy = createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } });
const forRecipients = (request, recipients) => bindExecutionRoute(request, plaintextExecutionRoute(request, { recipients }));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const fixture = (execute, overrides = {}) => {
  let data;
  const store = { load: () => data, save: value => { data = structuredClone(value); } };
  const options = { meshId: 'invited-mesh', participantId: 'alice', store, execute, ...overrides };
  return { options, app: createChatWorkspace(options), store };
};
const result = (request, content) => ({ threadId: request.threadId, attemptId: request.attemptId, modelId: request.model.id,
  modelIdentity: request.model.identity, adapterIdentities: (request.model.adapters || []).map(adapter => adapter.identity), content });

describe('conversation workspace', () => {
  it('starts an explicitly longer answer without changing the original request or partial answer', async () => {
    const execute = vi.fn(async request => ({ ...result(request, request.longAnswer ? 'Finished answer' : 'Partial answer'),
      execution: { provider: 'doppler', placement: 'local-webgpu', stopReason: request.longAnswer ? 'eos-token' : 'max-tokens' } }));
    const { app, options } = fixture(execute);
    const thread = app.createThread({ model });
    const failed = await app.send(thread, 'Write a function.');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(failed.status).toBe('failed');
    expect(canRetryLongAnswer(failed)).toBe(true);
    const finished = await app.retry(thread, failed.id, { longAnswer: true });
    expect(finished.error).toBeNull();
    expect(finished).toMatchObject({ status: 'completed', retryOf: failed.id, request: { ...failed.request, longAnswer: true } });
    expect(execute.mock.calls[1][0]).toMatchObject({ ...failed.request, longAnswer: true });
    expect(app.getState().threads[0].messages.map(message => message.content))
      .toEqual(['Write a function.', 'Partial answer', 'Finished answer']);
    await app.close();
    const restored = createChatWorkspace(options);
    expect(restored.getState().threads[0].attempts.map(attempt => attempt.request.longAnswer)).toEqual([undefined, true]);
    await restored.close();
  });

  it('only offers longer replies on supported whole-model routes with evidence of output exhaustion', () => {
    const request = { model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } };
    const failed = { status: 'failed', request, execution: { stopReason: 'max-tokens', placement: 'peer-whole-request' } };
    expect(canRetryLongAnswer(failed)).toBe(true);
    const noVisible = { ...failed, execution: null, error: 'The model reached its answer limit before producing visible text.' };
    expect(canRetryLongAnswer(noVisible)).toBe(true);
    expect(canRetryLongAnswer({ ...noVisible, error: 'GPU unavailable' })).toBe(false);
    expect(canRetryLongAnswer({ ...failed, execution: { ...failed.execution, stopReason: 'context-limit' } })).toBe(false);
    expect(canRetryLongAnswer({ ...failed, execution: { ...failed.execution, placement: 'peer-split' } })).toBe(false);
    expect(canRetryLongAnswer({ ...failed, request: { ...request, model: { ...model, fleet: {} } } })).toBe(false);
    expect(canRetryLongAnswer({ ...failed, request: { ...request, longAnswer: true } })).toBe(false);
    expect(canRetryLongAnswer({ ...failed, request: { ...request, privacy: { ...openPolicy, recipients: { kind: 'named' } } } })).toBe(false);
  });

  it('uses the normal limit on later ordinary retries and rejects upgrades from a context-limited answer', async () => {
    const { app } = fixture(async request => ({ ...result(request, 'Partial answer'), execution: { provider: 'doppler', placement: 'local-webgpu',
      stopReason: request.longAnswer ? 'context-limit' : 'max-tokens' } }));
    const thread = app.createThread({ model });
    const first = await app.send(thread, 'Question');
    const longer = await app.retry(thread, first.id, { longAnswer: true });
    expect(() => app.retry(thread, longer.id, { longAnswer: true })).toThrow('cannot be retried with a longer limit');
    const normal = await app.retry(thread, longer.id);
    expect(normal.request).not.toHaveProperty('longAnswer');
    await app.close();
  });

  it('checkpoints a stream without saving all history on every token, and flushes terminal text', async () => {
    let writes, during;
    const holder = fixture(async (request, controls) => {
      const before = writes.mock.calls.length;
      for (let sequence = 0; sequence < 25; sequence++) {
        controls.onDelta({ ...result(request, ''), text: 'a', sequence });
      }
      during = { live: holder.app.getState().threads[0].messages.at(-1).content,
        writes: writes.mock.calls.length - before, durableLength: holder.store.load().threads[0].messages.at(-1).content.length };
      return result(request, 'a'.repeat(25));
    }, { policy: { ...policy, streamCheckpointDeltas: 8 } });
    writes = vi.spyOn(holder.store, 'save');
    const thread = holder.app.createThread({ model });
    expect((await holder.app.send(thread, 'Question')).status).toBe('completed');
    expect(during.live).toBe('a'.repeat(25));
    expect(during.writes).toBeLessThanOrEqual(4);
    expect(during.durableLength).toBeGreaterThanOrEqual(17);
    expect(holder.store.load().threads[0].messages.at(-1).content).toBe('a'.repeat(25));
    await holder.app.close();
  });

  it('tells observers of a streaming answer its first character at once, then at a bounded rate, never losing text', async () => {
    vi.useFakeTimers();
    try {
      let streamed = null, release;
      const holder = fixture(async (request, controls) => {
        for (let sequence = 0; sequence < 40; sequence++) controls.onDelta({ ...result(request, ''), text: 'a', sequence });
        streamed = true; await new Promise(resolve => { release = resolve; });
        return result(request, 'a'.repeat(40));
      }, { policy: { ...policy, streamCheckpointDeltas: 1000 } });
      const seen = [];
      holder.app.subscribe(state => seen.push(state.threads[0]?.messages.at(-1)?.content ?? null));
      const thread = holder.app.createThread({ model });
      const sent = holder.app.send(thread, 'Question');
      for (let turn = 0; turn < 100 && !streamed; turn++) await Promise.resolve();
      expect(streamed).toBe(true);
      // 40 tokens in one burst: the first character was told at once, the other 39 wait for one coalesced notice.
      const during = seen.filter(content => content?.startsWith('a'));
      expect(during).toEqual(['a']);
      await vi.advanceTimersByTimeAsync(50);
      expect(seen.filter(content => content?.startsWith('a'))).toEqual(['a', 'a'.repeat(40)]);
      release(); expect((await sent).status).toBe('completed');
      expect(seen.at(-1)).toBe('a'.repeat(40));
      await holder.app.close();
    } finally { vi.useRealTimers(); }
  });

  it('fences a failed later stream checkpoint and exposes only the last committed partial', async () => {
    const holder = fixture(async (request, controls) => {
      for (let sequence = 0; sequence < 8; sequence++) controls.onDelta({ ...result(request, ''), text: 'a', sequence });
      return result(request, 'a'.repeat(8));
    }, { policy: { ...policy, streamCheckpointDeltas: 8 } });
    const save = holder.store.save;
    holder.store.save = snapshot => {
      if (snapshot.threads[0]?.messages.at(-1)?.content.length === 8) throw Error('Checkpoint write outcome unknown');
      return save(snapshot);
    };
    const thread = holder.app.createThread({ model });
    await expect(holder.app.send(thread, 'Question')).rejects.toThrow('History storage failed');
    expect(holder.app.getState().storageError).toBe('Checkpoint write outcome unknown');
    expect(holder.app.getState().threads[0].messages.at(-1).content).toBe('a');
    expect(holder.store.load().threads[0].messages.at(-1).content).toBe('a');
    await holder.app.close();
  });

  it('authorizes a verified peer only for this explicit Send and records the exact attempt', async () => {
    const peer = 'peer:' + 'b'.repeat(24), seen = [], authorize = vi.fn(() => true);
    const { app, store, options } = fixture(async (request, controls) => {
      const preview = { ...result(request, ''), id: 'preview-' + request.attemptId,
        peerId: peer, recipientIdentity: peer, operation: 'generate', disclosure: 'public',
        expiresAt: Date.now() + 10000, input: request.messages, privacyBinding: await forRecipients(request, [peer]) };
      if (!await controls.requestApproval(preview)) throw Error('Disclosure declined');
      return result(request, 'Peer answer');
    });
    app.subscribe(state => seen.push(state.threads[0]?.attempts.at(-1)?.status));
    const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
    const attempt = await app.send(thread, 'Question', { authorizeDisclosure: authorize });
    expect(attempt.status).toBe('completed'); expect(seen).not.toContain('approval');
    expect(attempt.authorization).toMatchObject({ kind: 'once', source: 'send', recipientIdentity: peer, modelIdentity: model.identity });
    expect(authorize.mock.calls[0][0].request.messages).toEqual([{ role: 'user', content: 'Question' }]);
    expect(app.getState().threads[0].grants).toEqual([]);
    const saved = structuredClone(store.load()); await app.close();
    const restored = createChatWorkspace({ ...options, store: { load: () => saved, save() {} } });
    const second = restored.send(thread, 'Follow-up');
    await vi.waitFor(() => expect(restored.getState().threads[0].attempts.at(-1).status).toBe('approval'));
    expect(authorize).toHaveBeenCalledTimes(1);
    await restored.cancel(thread); await second; await restored.close();
  });

  it('rejects substituted peer model identities before Send authorization', async () => {
    const authorize = vi.fn(() => true);
    const { app } = fixture(async (request, controls) => {
      await controls.requestApproval({ ...result(request, ''), id: 'preview', peerId: 'peer:' + 'b'.repeat(24),
        recipientIdentity: 'peer:' + 'b'.repeat(24), operation: 'generate', disclosure: 'public',
        modelIdentity: 'sha256:' + 'c'.repeat(64), expiresAt: Date.now() + 10000 });
      throw Error('Must not execute');
    });
    const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
    expect(await app.send(thread, 'Question', { authorizeDisclosure: authorize })).toMatchObject({ status: 'failed' });
    expect(authorize).not.toHaveBeenCalled(); await app.close();
  });
  it('does not extend one Send to a different recipient during an attempt', async () => {
    const authorize = vi.fn(() => true);
    const { app } = fixture(async (request, controls) => {
      for (const letter of ['b', 'c']) {
        const peer = 'peer:' + letter.repeat(24);
        await controls.requestApproval({ ...result(request, ''), id: 'preview-' + letter,
          peerId: peer, recipientIdentity: peer, operation: 'generate', disclosure: 'public', expiresAt: Date.now() + 10000,
          privacyBinding: await forRecipients(request, [peer]) });
      }
      return result(request, 'Must not reach the second recipient');
    });
    const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
    expect(await app.send(thread, 'Question', { authorizeDisclosure: authorize })).toMatchObject({ status: 'failed', error: 'Execution recipients changed. Retry starts a new authorized attempt.' });
    expect(authorize).toHaveBeenCalledTimes(1); await app.close();
  });
  it('isolates two live conversations, their streams and cancellation while closing does not stop either', async () => {
    const pending = [], calls = [];
    const { app } = fixture(async (request, controls) => {
      const gate = deferred(); pending.push(gate); calls.push({ request, controls });
      await gate.promise; return result(request, 'Answer ' + request.messages.at(-1).content);
    });
    const a = app.createThread({ model }), b = app.createThread({ model });
    const first = app.send(a, 'First'), second = app.send(b, 'Second');
    expect(calls.map(call => call.request.messages)).toEqual([[{ role: 'user', content: 'First' }], [{ role: 'user', content: 'Second' }]]);
    calls[0].controls.onDelta({ ...result(calls[0].request, ''), text: 'partial', sequence: 0 });
    calls[0].controls.onDelta({ ...result(calls[0].request, ''), text: 'partial', sequence: 0 });
    calls[1].controls.onDelta({ ...result(calls[0].request, ''), text: 'wrong thread', sequence: 0 });
    app.closeThread(a); app.select(null);
    expect(calls.every(call => !call.controls.signal.aborted)).toBe(true);
    const cancelling = app.cancel(a);
    expect(calls[0].controls.signal.aborted).toBe(true);
    expect(calls[1].controls.signal.aborted).toBe(false);
    calls[0].controls.onDelta({ ...result(calls[0].request, ''), text: 'late', sequence: 1 });
    pending[0].resolve(); pending[1].resolve(); await cancelling;
    expect((await first).status).toBe('cancelled'); expect((await second).status).toBe('completed');
    expect(app.getState().threads.map(thread => thread.messages.at(-1).content)).toEqual(['partial', 'Answer Second']);
    await app.close();
  });

  it('persists a display title without modifying the model input', async () => {
    const execute = vi.fn(async request => result(request, 'Answer'));
    const { app, options } = fixture(execute);
    const id = app.createThread({ model, purpose: 'Original instruction' });
    app.renameThread(id, 'Friendly title'); await app.send(id, 'Question');
    expect(execute.mock.calls[0][0].messages[0]).toEqual({ role: 'system', content: 'Original instruction' });
    await app.close(); const restored = createChatWorkspace(options);
    expect(restored.getState().threads[0].title).toBe('Friendly title'); await restored.close();
  });

  it('retains multi-turn context only inside its conversation after reload', async () => {
    const execute = vi.fn(async request => result(request, 'A response'));
    const { app, options } = fixture(execute);
    const a = app.createThread({ model, purpose: 'Explain clearly' }), b = app.createThread({ model });
    await app.send(a, 'First question'); await app.send(b, 'Different question');
    await app.close();
    const restored = createChatWorkspace(options);
    expect(execute).toHaveBeenCalledTimes(2);
    await restored.send(a, 'Follow-up');
    expect(execute.mock.calls[2][0].messages).toEqual([
      { role: 'system', content: 'Explain clearly' }, { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'A response' }, { role: 'user', content: 'Follow-up' }
    ]);
    await restored.close();
  });

  it('requires the exact thread, attempt and disclosure identity for approval', async () => {
    const { app } = fixture(async (request, controls) => {
      const peer = 'peer:' + 'b'.repeat(24);
      const approval = { ...result(request, ''), id: 'preview-' + request.threadId, peerId: peer, recipientIdentity: peer,
        operation: 'generate', disclosure: 'public', expiresAt: Date.now() + 10000, privacyBinding: await forRecipients(request, [peer]) };
      if (!await controls.requestApproval(approval)) throw new Error('Disclosure declined');
      return result(request, 'Approved answer');
    });
    const a = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } }), b = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
    const first = app.send(a, 'Private A'), second = app.send(b, 'Private B');
    await vi.waitFor(() => expect(app.getState().threads.every(thread => thread.attempts[0].approval)).toBe(true));
    const attempts = app.getState().threads.map(thread => thread.attempts[0]);
    expect(() => app.approve(a, attempts[1].id, 'preview-' + b, true)).toThrow('Approval no longer matches');
    app.approve(a, attempts[0].id, 'preview-' + a, false);
    app.approve(b, attempts[1].id, 'preview-' + b, true);
    expect(await first).toMatchObject({ status: 'cancelled', error: 'Disclosure declined' }); expect((await second).status).toBe('completed');
    await app.close();
  });

  it('restores interrupted output without resending and retries into a separate generation', async () => {
    const gate = deferred(); let original, control;
    const { app, options, store } = fixture(async (request, controls) => {
      original = request; control = controls; await gate.promise; return result(request, 'partial');
    });
    const a = app.createThread({ model }), first = app.send(a, 'Question');
    control.onDelta({ ...result(original, ''), text: 'partial', sequence: 0 });
    const saved = structuredClone(store.load());
    const resumedExecute = vi.fn(async request => result(request, 'Fresh answer'));
    const restored = createChatWorkspace({ ...options, store: { load: () => saved, save() {} }, execute: resumedExecute });
    expect(resumedExecute).not.toHaveBeenCalled();
    expect(restored.getState().selectedId).toBe(a);
    expect(restored.getState().threads[0].attempts[0].status).toBe('interrupted');
    const retry = await restored.retry(a, original.attemptId);
    expect(retry.retryOf).toBe(original.attemptId); expect(retry.id).not.toBe(original.attemptId);
    expect(restored.getState().threads[0].messages.map(message => message.content)).toEqual(['Question', 'partial', 'Fresh answer']);
    expect(resumedExecute.mock.calls[0][0].messages).toEqual(original.messages);
    gate.resolve(); await first; await app.close(); await restored.close();
  });

  it('rejects completed response identity drift and does not merge a new generation into a stream', async () => {
    const { app } = fixture(async (request, controls) => {
      controls.onDelta({ ...result(request, ''), text: 'original', sequence: 0 }); return result(request, 'replacement');
    });
    const a = app.createThread({ model });
    expect(await app.send(a, 'Hello')).toMatchObject({ status: 'failed', error: 'Completed response differs from its stream' });
    expect(app.getState().threads[0].messages.at(-1).content).toBe('original');
    await app.close();
  });

  it('does not disclose a conversation when its initial history write fails', async () => {
    const execute = vi.fn(); const { app, store } = fixture(execute);
    const thread = app.createThread({ model }); store.save = () => { throw new Error('Full'); };
    expect(() => app.send(thread, 'Private')).toThrow('Full');
    expect(execute).not.toHaveBeenCalled(); expect(app.getState().storageError).toBe('Full');
    await app.close();
  });

  it('never delivers a failed history write and fences later writes until storage reconciliation', async () => {
    const gate = deferred(), seen = [];
    let controls, request;
    const { app, store } = fixture(async (input, ports) => {
      request = input; controls = ports;
      await gate.promise;
      ports.onDelta({ ...result(input, ''), text: 'unpublished candidate', sequence: 0 });
      return result(input, 'unpublished candidate');
    });
    const thread = app.createThread({ model });
    app.subscribe(state => seen.push(state.threads[0]?.messages.at(-1)?.content));
    const completion = app.send(thread, 'Hello');
    const saved = structuredClone(store.load());
    const save = vi.fn(() => { throw Error('Unknown write outcome'); }); store.save = save;
    gate.resolve();
    await expect(completion).rejects.toThrow('History storage failed');
    expect(controls.signal.aborted).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(seen).not.toContain('unpublished candidate');
    expect(app.getState().threads).toEqual(saved.threads);
    expect(app.getState().storageError).toBe('Unknown write outcome');
    controls.onDelta({ ...result(request, ''), text: 'late', sequence: 1 });
    expect(save).toHaveBeenCalledTimes(1);
    expect(() => app.send(thread, 'Retry')).toThrow('History storage failed');
    await app.close();
  });

  it('rejects model or adapter substitution even when the displayed model name matches', async () => {
    const { app } = fixture(async request => ({ ...result(request, 'Wrong adapter'), adapterIdentities: [] }));
    const thread = app.createThread({ model: { ...model, adapters: [{ identity: 'sha256:' + 'b'.repeat(64) }] } });
    expect(await app.send(thread, 'Use my selected specialist')).toMatchObject({ status: 'failed', error: 'Response identity mismatch' });
    expect(app.getState().threads[0].messages.at(-1).content).toBe('');
    await app.close();
  });

  it('records the checked adapter on the answer and retries with the same adapter after no provider served it', async () => {
    const adapter = { id: 'specialist', identity: 'sha256:' + 'c'.repeat(64) };
    const requests = [];
    const { app, store } = fixture(async request => {
      requests.push(request.model.adapters.map(item => item.identity));
      if (requests.length === 1) throw new Error('No contributor serves the requested adapter. The base model was not used.');
      // A distributed route reports placement without adapter identities; the workspace records the checked ones.
      return { ...result(request, 'Adapted answer'), execution: { provider: 'peer', placement: 'peer-whole-request', peerId: 'peer:provider' } };
    });
    const thread = app.createThread({ model: { ...model, adapters: [adapter] } });
    const failed = await app.send(thread, 'Use my selected specialist');
    expect(failed).toMatchObject({ status: 'failed', error: 'No contributor serves the requested adapter. The base model was not used.' });
    expect(app.getState().threads[0].messages.at(-1).content).toBe('');
    const retried = await app.retry(thread, failed.id);
    expect(retried.status).toBe('completed');
    expect(requests).toEqual([[adapter.identity], [adapter.identity]]);
    const saved = store.load().threads[0].attempts;
    expect(saved.at(-1)).toMatchObject({ retryOf: failed.id, execution: { adapterIdentities: [adapter.identity] } });
    expect(saved.at(-1).request.model.adapters).toEqual([adapter]);
    await app.close();
  });

  it.each(['max-tokens', 'length', 'context-limit'])('retains %s output as incomplete instead of declaring success', async stopReason => {
    const { app, store } = fixture(async (request, controls) => {
      controls.onDelta({ ...result(request, ''), text: 'unfinished answer', sequence: 0 });
      return { ...result(request, 'unfinished answer'), execution: { stopReason } };
    });
    const thread = app.createThread({ model });
    const attempt = await app.send(thread, 'Explain the result');
    expect(attempt.status).toBe('failed');
    expect(attempt.error).toMatch(/limit.*incomplete/);
    expect(store.load().threads[0].messages.at(-1)).toMatchObject({ content: 'unfinished answer', status: 'failed' });
    await app.close();
  });

  it('fails a stream with missing updates instead of silently joining incomplete text', async () => {
    const { app } = fixture(async (request, controls) => {
      controls.onDelta({ ...result(request, ''), text: 'missing prefix', sequence: 1 });
      return result(request, 'missing prefix');
    });
    const thread = app.createThread({ model });
    expect(await app.send(thread, 'Hello')).toMatchObject({ status: 'failed', error: 'Response stream has a gap' });
    await app.close();
  });
});

it('restores the selected conversation and exact model, while preserving an explicit new-thread selection', async () => {
  const execute = vi.fn(async request => result(request, 'answer'));
  const { app, options, store } = fixture(execute);
  const first = app.createThread({ model });
  app.createThread({ model: { ...model, id: 'different', identity: 'sha256:' + 'c'.repeat(64) } });
  app.select(first);
  let restored = createChatWorkspace(options);
  expect(restored.getState().selectedId).toBe(first);
  expect(restored.getState().threads.find(t => t.id === restored.getState().selectedId).model).toEqual(model);
  expect(execute).not.toHaveBeenCalled();
  restored.select(null); restored = createChatWorkspace(options);
  expect(restored.getState().selectedId).toBeNull();
  const saved = store.load(); delete saved.selectedId; store.save(saved);
  expect(createChatWorkspace(options).getState().selectedId).toBeNull();
  store.save({ ...saved, selectedId: 'deleted-thread' });
  expect(createChatWorkspace(options).getState().selectedId).toBeNull();
  app.select(first); app.closeThread(first);
  expect(createChatWorkspace(options).getState().selectedId).toBeNull();
  await app.close(); await restored.close();
});

it('only resolves automatic models before any message, attempt or grant exists', async () => {
  const { app } = fixture(async request => result(request, 'Answer'));
  const next = { ...model, id: 'model-b', identity: 'sha256:' + 'b'.repeat(64) };
  const explicit = app.createThread({ model });
  expect(() => app.resolveAutomaticModel(explicit, next, null)).toThrow();
  const automatic = app.createThread({ model, automaticModel: true });
  app.resolveAutomaticModel(automatic, next, null, { keepAutomatic: true });
  expect(app.getState().threads.find(t => t.id === automatic).automaticModel).toBe(true);
  app.resolveAutomaticModel(automatic, model, null, { keepAutomatic: true });
  app.resolveAutomaticModel(automatic, next, null, { keepAutomatic: true });
  expect(app.getState().threads.find(t => t.id === automatic).model.id).toBe(next.id);
  await app.send(automatic, 'Pin this model');
  expect(() => app.resolveAutomaticModel(automatic, model, null)).toThrow();
  const used = app.createThread({ model, automaticModel: true });
  await app.send(used, 'Pin the initial fallback');
  expect(() => app.resolveAutomaticModel(used, next, null)).toThrow();
  expect(app.getState().threads.find(t => t.id === automatic).model.id).toBe(next.id);
  await app.close();
});


it('rejects an invalid automatic replacement without changing the model', async () => {
  const { app, store } = fixture(async request => result(request, 'Answer'));
  const thread = app.createThread({ model, automaticModel: true });
  const next = { ...model, id: 'model-b', identity: 'sha256:' + 'b'.repeat(64) };
  expect(() => app.resolveAutomaticModel(thread, next, { content: 42 })).toThrow();
  expect(app.getState().threads[0].model.id).toBe(model.id);
  vi.spyOn(store, 'save').mockImplementationOnce(() => { throw Error('Disk unavailable'); });
  expect(() => app.resolveAutomaticModel(thread, next, null)).toThrow('Disk unavailable');
  expect(app.getState().threads[0].model.id).toBe(model.id);
  expect(app.getState().storageError).toContain('Disk unavailable');
  await app.close();
});

describe('policy-bound whole-model mesh disclosure', () => {
  const peer = 'peer:' + 'b'.repeat(24), other = 'peer:' + 'c'.repeat(24);
  async function run({ recipients = [peer], paired = false, delegation = paired, disclosure = 'public' } = {}) {
    const authorize = vi.fn(() => true);
    const { app } = fixture(async (request, controls) => {
      const route = plaintextExecutionRoute(request, { recipients,
        ...(paired ? { route: { schema: 'reploid.paired-whole-route/v1', requester: peer, providerIdentity: other } } : {}) });
      const privacyBinding = await bindExecutionRoute(request, route);
      const preview = { ...result(request, ''), id: 'bound-preview', peerId: peer, recipientIdentity: peer,
        operation: 'generate', disclosure, expiresAt: Date.now() + 10000,
        privacyBinding, ...(delegation ? { privateDelegation: { poolIdentity: 'pool' }, inputRecipients: [peer, other] } : {}) };
      if (!await controls.requestApproval(preview)) throw Error('Disclosure declined');
      return result(request, 'Peer answer');
    });
    const thread = app.createThread({ model, privacy: openPolicy, permissions: { sharingScope: 'mesh' } });
    const attempt = await app.send(thread, 'Hello', { authorizeDisclosure: authorize });
    await app.close(); return { attempt, authorize };
  }
  it('accepts the public host plaintext binding without paired delegation', async () => {
    const { attempt, authorize } = await run();
    expect(attempt.status).toBe('completed'); expect(authorize).toHaveBeenCalledTimes(1);
    expect(attempt.authorization).toMatchObject({ disclosure: 'public', recipientIdentity: peer });
    expect(attempt.privacyBinding.route.hops.map(hop => hop.recipient)).toEqual([peer]);
  });
  it.each([[other], [peer, other]])('rejects omitted or additional public recipients %j before authorization', async (...values) => {
    const { attempt, authorize } = await run({ recipients: values });
    expect(attempt.status).toBe('failed'); expect(attempt.error).toMatch(/verified recipient/);
    expect(authorize).not.toHaveBeenCalled();
  });
  it('retains paired requester inclusion and delegation requirements', async () => {
    for (const options of [{ recipients: [other] }, { recipients: [peer, other], delegation: false }]) {
      const { attempt, authorize } = await run({ paired: true, disclosure: 'public', ...options });
      expect(attempt).toMatchObject({ status: 'failed', error: 'Execution binding differs from the complete verified recipient set' });
      expect(authorize).not.toHaveBeenCalled();
    }
    expect((await run({ paired: true, disclosure: 'public', recipients: [peer, other] })).attempt.status).toBe('completed');
  });
});
