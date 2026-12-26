// The headless conversation workspace (apps/poolday/host/decisions/conversation-controller.js) on the host's real
// chat session, with discovery and capacity supplied by a fixture, as the first-visitor journeys drive it.
import { describe, it, expect, vi } from 'vitest';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { createConversationController } from '../../apps/poolday/host/decisions/conversation-controller.js';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { memoryStorage } from '../helpers/memory-storage.js';

function fixtureSession({ discoveryPhase = 'observed', models = [CANONICAL_CHAT_MODELS[0]] } = {}) {
  const host = createChatSession({ storage: null, models });
  const listeners = new Set();
  let reads = 0;
  let state = { ...host.getState(), peerDiscoveryTimedOut: discoveryPhase === 'observed', discoveryPhase, localDownloadIssue: null };
  const notify = () => listeners.forEach(listener => listener(state));
  const api = {
    ...host,
    getState: () => { reads++; return state; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    connect: async () => {},
    getModelDownload: async id => ({ id, sizeBytes: 123000000 }),
    downloadLocalModel: async () => {}
  };
  return {
    api, reads: () => reads,
    set(change) { state = { ...state, ...change }; notify(); },
    peer() {
      state = { ...state, discoveryPhase: 'observed', peerDiscoveryTimedOut: true, models: [{ ...state.models[0], availability: 'ready', networkAvailability: 'ready',
        providerIds: ['fixture-peer'], reachableProviderIds: ['fixture-peer'] }] };
      notify();
    }
  };
}

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

describe('conversation controller', () => {
  it('rejects exact model discovery for private, paused, opted-out or unknown selections', async () => {
    const model = CANONICAL_CHAT_MODELS[0];
    const calls = [];
    let discoveryScope = 'private', paused = false;
    const swarm = { getState: () => ({ discoveryScope, paused }),
      async discoverProvider(identity, options) { calls.push({ identity, options }); return true; } };
    const session = createChatSession({ storage: memoryStorage(), models: [model], swarm });
    const signal = new AbortController().signal;
    expect(await session.discoverPublicModel(model.id, { signal })).toBe(false);
    discoveryScope = 'public';
    paused = true;
    expect(await session.discoverPublicModel(model.id, { signal })).toBe(false);
    paused = false;
    expect(await session.discoverPublicModel('not-a-catalog-model', { signal })).toBe(false);
    session.setRemoteAnswersEnabled(false);
    expect(await session.discoverPublicModel(model.id, { signal })).toBe(false);
    expect(calls).toEqual([]);
    session.setRemoteAnswersEnabled(true);
    expect(await session.discoverPublicModel(model.id, { signal })).toBe(true);
    expect(calls).toEqual([{ identity: model.identity, options: { adapterIdentities: [], signal } }]);
  });

  it('looks up the exact explicitly selected unavailable contributor model without sending the draft', () => {
    const model = CANONICAL_CHAT_MODELS[0];
    const fixture = fixtureSession({ models: [model] });
    const calls = [];
    fixture.api.discoverPublicModel = (id, { signal }) => {
      calls.push({ id, signal });
      return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    };
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
    controller.setDraft('Do not send this');
    controller.openSheet();
    const key = fixture.api.getState().models[0].selectionId || model.id;
    controller.pickModel(key, { browsing: true });
    expect(calls).toHaveLength(0);
    controller.pickModel(key);
    expect(calls).toHaveLength(1);
    expect(calls[0].id).toBe(key);
    expect(calls[0].signal.aborted).toBe(false);
    expect(fixture.api.getState().activeThread).toBeNull();
    fixture.set({ remoteAnswersEnabled: false });
    expect(calls[0].signal.aborted).toBe(true);
    controller.pickModel(key);
    expect(calls).toHaveLength(1);
    fixture.set({ remoteAnswersEnabled: true });
    controller.pickModel(key);
    expect(calls).toHaveLength(2);
    controller.closeSheet();
    expect(calls[1].signal.aborted).toBe(true);
    controller.dispose();
  });

  it('starts a first visitor on contributors, says nothing can answer yet, and keeps the download optional', () => {
    const fixture = fixtureSession();
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
    const { composer } = controller.getSnapshot();
    // One resolved route: every indicator names contributors, and none implies this computer is ready.
    expect(composer.route).toMatchObject({ destination: 'contributors', status: 'unavailable', send: 'none' });
    expect(composer.status.text).toBe('');
    expect(composer.nextAction).toBeNull();
    expect(composer.optionalAction).toBe('download-local');
    expect(composer.chip.source).toBe('Contributors');
    expect(composer.chip.availability).toBe('unavailable');
    expect(composer.privacy).toMatchObject({ caption: 'Shared computer', exposure: 'readers' });
    expect(composer.send.disabled).toBe(true);
    controller.dispose();
  });

  it('queues the first Send while computers are found without asking where to run, and cancels back to the draft', async () => {
    const fixture = fixtureSession({ discoveryPhase: 'searching' });
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
    controller.setDraft('Explain ocean tides.');
    controller.send();
    let snapshot = controller.getSnapshot();
    expect(snapshot.sheet.open).toBe(false);
    expect(snapshot.composer.nextAction).toBe('cancel-queued');
    controller.cancelQueuedSend();
    fixture.peer();
    snapshot = controller.getSnapshot();
    expect(snapshot.composer.disclosure).toBe('The answering computer can read your prompt.');
    expect(snapshot.composer.draft).toBe('Explain ocean tides.');
    expect(snapshot.messages).toEqual([]);
    controller.dispose();
  });

  it('sends nothing once disposed: a Send queued while computers are found does not leave after the screen closes', async () => {
    const fixture = fixtureSession({ discoveryPhase: 'searching' });
    const sends = [];
    fixture.api.send = (...args) => { sends.push(args); return Promise.resolve(); };
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
    controller.setDraft('Explain ocean tides.');
    controller.send();
    expect(controller.getSnapshot().composer.nextAction).toBe('cancel-queued');
    // A computer turns up and the screen closes in the same tick, before the held Send's microtask runs.
    fixture.peer();
    controller.dispose();
    await tick(); await tick();
    // Nor does a direct Send after dispose go out.
    controller.send();
    await tick(); await tick();
    expect(sends).toEqual([]);
  });

  it('expires a queued Send at 30 s under fake timers, retains the draft, and refuses late arrival', async () => {
    vi.useFakeTimers();
    try {
      const fixture = fixtureSession({ discoveryPhase: 'searching' });
      const sends = [];
      let threadsCreated = 0;
      fixture.api.createThread = async (...args) => { threadsCreated++; return fixture.api.createThread.call?.(...args); };
      fixture.api.send = (...args) => { sends.push(args); return Promise.resolve(); };
      const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
      const draft = 'Recommend 3 holiday movies that are not cheesy.';
      controller.setDraft(draft);
      controller.send();
      expect(controller.getSnapshot().composer.nextAction).toBe('cancel-queued');

      await vi.advanceTimersByTimeAsync(29_999);
      expect(controller.getSnapshot().composer.nextAction).toBe('cancel-queued');
      expect(sends).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      const expired = controller.getSnapshot();
      expect(expired.composer.draft).toBe(draft);
      expect(expired.composer.route.send).toBe('queue');
      expect(expired.composer.nextAction).toBeNull();
      expect(sends).toEqual([]);
      expect(threadsCreated).toBe(0);

      // Transitioning discovery to observed without contributors drops send mode to 'none'.
      fixture.set({ discoveryPhase: 'observed', peerDiscoveryTimedOut: true });
      await Promise.resolve();
      expect(controller.getSnapshot().composer.route.send).toBe('none');

      // Late contributor arrival after the 30s expiry must never auto-dispatch the expired draft.
      fixture.peer();
      await Promise.resolve();
      expect(sends).toEqual([]);
      expect(threadsCreated).toBe(0);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears the 30 s queued-send timer cleanly when cancelled or disposed before expiry', async () => {
    vi.useFakeTimers();
    try {
      const fixture = fixtureSession({ discoveryPhase: 'searching' });
      const c1 = createConversationController(fixture.api, { href: () => 'http://localhost/' });
      c1.setDraft('Draft one');
      c1.send();
      c1.cancelQueuedSend();
      await vi.advanceTimersByTimeAsync(35_000);
      await Promise.resolve();
      expect(c1.getSnapshot().composer.status.text).not.toContain('30 seconds');
      c1.dispose();

      const c2 = createConversationController(fixture.api, { href: () => 'http://localhost/' });
      c2.setDraft('Draft two');
      c2.send();
      c2.dispose();
      await vi.advanceTimersByTimeAsync(35_000);
      await Promise.resolve();
      expect(c2.getSnapshot().composer.draft).toBe('Draft two');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stages protection and route in "Who can read it?" and applies them only with Apply', async () => {
    const fixture = fixtureSession();
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/', viewState: { privacy: createExecutionPolicy() } });
    controller.openPrivacy();
    let { privacy } = controller.getSnapshot();
    expect(privacy.open).toBe(true);
    expect(privacy.protection).toBe('plaintext');
    expect(privacy.route).toBe('local');
    expect(privacy.protections.map(row => row.value)).toEqual(['plaintext', 'secret-sharing', 'homomorphic', 'attested']);
    expect(privacy.protections.filter(row => row.disabled).map(row => row.value)).toEqual(['secret-sharing', 'homomorphic', 'attested']);
    expect(privacy.ownDevicesOption.disabled).toBe(true);
    controller.pickRoute('auto');
    expect(controller.getSnapshot().composer.privacy).toMatchObject({ caption: 'This computer', exposure: 'device' });
    controller.applyPrivacy();
    await tick();
    privacy = controller.getSnapshot().privacy;
    expect(privacy.open).toBe(false);
    expect(controller.getSnapshot().composer.privacy).toMatchObject({ caption: 'Shared computer', exposure: 'readers' });
    controller.openPrivacy();
    controller.pickProtection('homomorphic');
    controller.applyPrivacy();
    await tick();
    expect(controller.getSnapshot().privacy.error).toBeTruthy();
    controller.dispose();
  });

  it('remembers the Answer on choice for the next visit', async () => {
    const storage = memoryStorage();
    const fixture = fixtureSession();
    fixture.peer();
    const first = createConversationController(fixture.api, { storage, href: () => 'http://localhost/' });
    first.openSheet();
    first.pickComputer('network');
    await tick();
    first.closeSheet();
    first.openSheet();
    first.commitSheet();
    await tick(); await tick();
    first.dispose();
    expect(JSON.parse(storage.getItem('reploid.answer-choice.v1')).route).toBe('contributors');
    const next = createConversationController(fixture.api, { storage, href: () => 'http://localhost/' });
    expect(next.getSnapshot().composer.chip.source).toBe('Contributors');
    next.dispose();
  });

  it('continues a conversation begun on replaced model files as a new one on their replacement, with the draft', async () => {
    const [base] = CANONICAL_CHAT_MODELS, earlier = { ...base, identity: 'sha256:' + 'd'.repeat(64), supersedes: [] };
    const current = { ...base, supersedes: [{ id: base.id, identity: earlier.identity }], availability: 'cached', localCached: true };
    const fixture = fixtureSession({ models: [earlier] });
    const id = await fixture.api.createThread({ model: earlier, executionLocation: 'local', sharingScope: 'local' });
    const host = fixture.api.getState();
    const answer = { id: 'attempt-1', status: 'complete', content: '50', peerId: 'local', request: { model: earlier } };
    const thread = { ...host.activeThread, id, model: earlier, permissions: { sharingScope: 'local', executionLocation: 'local' },
      messages: [{ role: 'user', content: 'What is 29 + 21?' }], attempts: [answer], computerPin: { kind: 'local' } };
    fixture.set({ models: [current], defaultModel: current, selectedId: id, activeThread: thread });
    const selected = [];
    fixture.api.select = async next => { selected.push(next); fixture.set({ selectedId: next, activeThread: null }); };
    const relocated = vi.fn();
    fixture.api.setExecutionLocation = relocated;
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
    expect(controller.getSnapshot().composer.status.text).toBe('This model was updated. Choose it again to continue in a new chat.');
    controller.setDraft('And plus one?');
    controller.openSheet();
    controller.commitSheet();
    await tick(); await tick(); await tick();
    expect(relocated).not.toHaveBeenCalled();
    expect(selected).toEqual([null]);
    expect(controller.getSnapshot().composer.draft).toBe('And plus one?');
    controller.dispose();
  });

  it('does more work per update for a longer conversation only where it changed, never per thread', async () => {
    const measure = async threadCount => {
      const fixture = fixtureSession();
      fixture.peer();
      let projected = 0;
      const controller = createConversationController(fixture.api, { href: () => 'http://localhost/', onProjectMessage: () => { projected++; } });
      const base = fixture.api.getState();
      const model = base.models[0];
      const threads = Array.from({ length: threadCount }, (_, index) => ({
        id: `thread-${index}`, model, createdAt: index, permissions: { sharingScope: 'mesh', executionLocation: 'network' }, privacy: null,
        messages: [{ id: `u-${index}`, role: 'user', content: `Question ${index}` }, { id: `a-${index}`, role: 'assistant', content: `Answer ${index}`, attemptId: `at-${index}` }],
        attempts: [{ id: `at-${index}`, status: 'completed', createdAt: index, finishedAt: index + 1 }]
      }));
      fixture.set({ threads, selectedId: 'thread-0', activeThread: threads[0] });
      const readsBefore = fixture.reads();
      projected = 0;
      // One streaming update to the selected thread's answer, delivered as the host delivers it: a fresh copy of everything.
      for (let step = 0; step < 5; step++) {
        const copy = structuredClone(threads);
        copy[0].messages[1].content += ` more ${step}`;
        fixture.set({ threads: copy, activeThread: copy[0] });
      }
      await tick();
      controller.dispose();
      return { projected, reads: fixture.reads() - readsBefore };
    };
    const few = await measure(2), many = await measure(30);
    // Only the changed answer is re-projected on each update, whatever the number of threads.
    expect(few.projected).toBe(5);
    expect(many.projected).toBe(few.projected);
    // The controller works from the state each notification delivers; it never rebuilds the host's state itself.
    expect(many.reads).toBe(0);
  });

  it('keeps the full draft intact when Send fails during thread creation', async () => {
    const fixture = fixtureSession();
    fixture.peer();
    fixture.api.createThread = async () => {
      fixture.set({ selectedId: 'thread-failed' });
      throw new Error('Workspace history outcome is unknown; reopen and reconcile');
    };
    const controller = createConversationController(fixture.api, { href: () => 'http://localhost/' });
    controller.setDraft('What is 2+2?');
    controller.send();
    await tick(); await tick();
    const snap = controller.getSnapshot();
    expect(snap.composer.draft).toBe('What is 2+2?');
    expect(snap.composer.error).toMatch(/Workspace history outcome is unknown/);
    controller.dispose();
  });

  describe('a Send that fails after the person switched conversations', () => {
    // The real chat session and its draft storage; only discovery and the send outcome are supplied.
    function open(storage) {
      const host = createChatSession({ storage, models: [CANONICAL_CHAT_MODELS[0]] });
      const ready = state => ({ ...state, discoveryPhase: 'observed', peerDiscoveryTimedOut: true, localDownloadIssue: null,
        models: [{ ...state.models[0], availability: 'ready', networkAvailability: 'ready',
          providerIds: ['fixture-peer'], reachableProviderIds: ['fixture-peer'] }] });
      const api = { ...host, getState: () => ready(host.getState()), subscribe: listener => host.subscribe(state => listener(ready(state))),
        connect: async () => {}, getModelDownload: async id => ({ id, sizeBytes: 123000000 }), downloadLocalModel: async () => {} };
      return { host, api, controller: () => createConversationController(api, { href: () => 'http://localhost/' }) };
    }
    const draftOf = controller => controller.getSnapshot().composer.draft;

    it('keeps a newer Send pending when the earlier answer finishes', async () => {
      const { host, api, controller: createController } = open(memoryStorage());
      const thread = { model: CANONICAL_CHAT_MODELS[0], sharingScope: 'mesh', executionLocation: 'network',
        privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) };
      const first = await host.createThread(thread), second = await host.createThread(thread);
      await host.select(first);
      const controller = createController();
      const pending = [];
      api.send = (threadId, text) => {
        const completion = Promise.withResolvers(), admission = Promise.withResolvers();
        completion.promise.admitted = admission.promise;
        pending.push({ threadId, text, completion, admission });
        return completion.promise;
      };
      try {
        controller.setDraft('first question'); controller.send();
        pending[0].admission.resolve(); await tick();
        controller.selectThread(second); await tick();
        controller.setDraft('second question'); controller.send();
        expect(pending).toHaveLength(2);
        pending[0].completion.resolve(); await tick();
        controller.send();
        expect(pending.map(({ threadId, text }) => [threadId, text])).toEqual([
          [first, 'first question'], [second, 'second question']
        ]);
      } finally {
        for (const { completion, admission } of pending) { admission.resolve(); completion.resolve(); }
        await tick(); controller.dispose(); await host.close();
      }
    });

    it('leaves both drafts where they were, also after a reload', async () => {
      const storage = memoryStorage(), thread = { model: CANONICAL_CHAT_MODELS[0], sharingScope: 'mesh', executionLocation: 'network',
        privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) };
      const first = open(storage);
      const a = await first.host.createThread(thread);
      const b = await first.host.createThread(thread);
      const controller = first.controller();
      await first.host.select(b); await tick();
      controller.setDraft('draft for B'); await tick();
      controller.selectThread(a); await tick();
      controller.setDraft('question for A'); await tick();
      const sends = [];
      first.api.send = (threadId, content) => {
        let reject;
        const completion = new Promise((resolve, refuse) => { reject = refuse; });
        completion.admitted = completion;
        completion.admitted.catch(() => {});
        sends.push({ threadId, content, reject });
        return completion;
      };
      controller.send(); await tick();
      expect(sends).toMatchObject([{ threadId: a, content: 'question for A' }]);

      controller.selectThread(b); await tick();
      expect(draftOf(controller)).toBe('draft for B');
      sends[0].reject(new Error('Computer disconnected'));
      await tick(); await tick();
      expect(draftOf(controller)).toBe('draft for B');
      controller.selectThread(a); await tick();
      expect(draftOf(controller)).toBe('question for A');
      controller.selectThread(b); await tick();
      expect(draftOf(controller)).toBe('draft for B');
      controller.dispose(); await first.host.close?.();

      const second = open(storage), reloaded = second.controller();
      for (const [id, text] of [[a, 'question for A'], [b, 'draft for B']]) {
        await second.host.select(id); await tick();
        expect(draftOf(reloaded)).toBe(text);
      }
      reloaded.dispose(); await second.host.close?.();
    });

    it('leaves the other draft alone when the failed Send was starting a conversation, also after a reload', async () => {
      const storage = memoryStorage(), thread = { model: CANONICAL_CHAT_MODELS[0], sharingScope: 'mesh', executionLocation: 'network',
        privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) };
      const first = open(storage), b = await first.host.createThread(thread);
      const controller = first.controller();
      await first.host.select(b); await tick();
      controller.setDraft('draft for B'); await tick();
      controller.newThread(); await tick();
      controller.setDraft('first question'); await tick();
      let refuse;
      first.api.createThread = () => new Promise((resolve, reject) => { refuse = reject; });
      controller.send(); await tick();
      expect(refuse).toBeTypeOf('function');

      controller.selectThread(b); await tick();
      refuse(new Error('Conversation could not be saved'));
      await tick(); await tick();
      expect(draftOf(controller)).toBe('draft for B');
      controller.newThread(); await tick();
      expect(draftOf(controller)).toBe('first question');
      controller.selectThread(b); await tick();
      controller.dispose(); await first.host.close?.();

      const second = open(storage), reloaded = second.controller();
      for (const [id, text] of [[b, 'draft for B'], [null, 'first question']]) {
        await second.host.select(id); await tick();
        expect(draftOf(reloaded)).toBe(text);
      }
      reloaded.dispose(); await second.host.close?.();
    });
  });
});
