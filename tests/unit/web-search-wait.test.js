// A message that asks for a web search waits for a computer that offers one (conversation-controller.js searchArrival).
// The page stays usable meanwhile, so whatever changes during the wait must neither lose the text nor reach a
// destination the person has since left.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatSession, CANONICAL_CHAT_MODELS } from '../../apps/poolday/host/chat-session.js';
import { selectAvailableChatModel } from '../../apps/poolday/host/chat-view.js';
import { createWebSearch } from '../../apps/poolday/host/web-search.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/index.js';
import { webSearchQuery } from '../../packages/reploid/src/retrieval/index.js';
import profile from '../../shared/config/work-profile.json' with { type: 'json' };
import { createChatTestService } from '../fixtures/chat-service.js';
import { openConversation } from '../fixtures/conversation-view.js';

const ASK = 'search the web for the latest news on nvda', TOPIC = 'the latest news on nvda';
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.useRealTimers(); });

/** Search on by default, offered only once `offer()` is called. */
function lateSearch() {
  let offered = '';
  const listeners = new Set(), store = new Map();
  return { listeners, offered: () => offered, offer() { offered = 'contributor-bing'; for (const listener of [...listeners]) listener(); },
    webSearch: createWebSearch({ storage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }, defaultBuiltInProvider: () => offered }),
    search: { available: () => !!offered, state: () => ({ state: offered ? 'ready' : 'idle', provider: offered, peer: offered ? 'peer:a' : null }),
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } } };
}

describe('an open conversation', () => {
  function page({ canOffer = null, threads = 1, model: extra = {}, mayArrive } = {}) {
    vi.useFakeTimers();
    const late = lateSearch(), model = { id: 'model', name: 'Model', availability: 'ready', localReady: true, ...extra };
    const list = Array.from({ length: threads }, (_, index) => ({ id: `thread${index || ''}`, model, messages: [], attempts: [], grants: [],
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) }));
    let state = { selectedId: 'thread', activeThread: list[0], threads: list, models: [model], runningIds: [], network: {} };
    const listeners = new Set(), send = vi.fn(async () => ({ status: 'completed' }));
    const set = patch => { state = { ...state, ...patch }; for (const listener of listeners) listener(state); };
    const view = openConversation({ getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); }, send,
      select: id => set({ selectedId: id, activeThread: list.find(thread => thread.id === id) ?? null }),
      preferredSearchRoute: () => late.offered() ? 'contributor-search' : null, canOfferAutomaticSearch: canOffer ?? (() => !!late.offered()),
      searchPermissionRequest: async () => ({ route: 'contributor-search' }) }, { webSearch: late.webSearch, search: { ...late.search, ...(mayArrive ? { mayArrive } : {}) } });
    cleanups.push(() => view.dispose());
    return { ...late, view, send, set };
  }

  it('says that it waits, and two presses send once', async () => {
    const p = page(); p.view.send(ASK); p.view.controller.send(); await vi.advanceTimersByTimeAsync(300);
    expect(p.view.composer().status.text).toBe('Waiting for a computer that can search the web…');
    p.offer(); await vi.advanceTimersByTimeAsync(9000);
    expect(p.send).toHaveBeenCalledTimes(1);
    expect(p.send.mock.calls[0][3].search).toMatchObject({ mode: 'first', query: TOPIC });
    expect(p.view.composer().status.text).not.toContain('Waiting');
  });

  it('ends at once when the draft is edited or another conversation is opened', async () => {
    const edited = page(); edited.view.send(ASK); await vi.advanceTimersByTimeAsync(500);
    edited.view.controller.setDraft('What is the capital of France?'); await vi.advanceTimersByTimeAsync(10);
    edited.view.controller.send(); await vi.advanceTimersByTimeAsync(10);
    expect(edited.send.mock.calls).toEqual([['thread', 'What is the capital of France?', []]]);
    const moved = page({ threads: 2 }); moved.view.send(ASK); await vi.advanceTimersByTimeAsync(500);
    moved.view.controller.selectThread('thread1'); await vi.advanceTimersByTimeAsync(10);
    moved.view.send('hello'); await vi.advanceTimersByTimeAsync(10);
    expect(moved.send.mock.calls).toEqual([['thread1', 'hello', []]]);
  });

  it('leaves no timer or subscription when the page closes', async () => {
    const p = page(); p.view.send(ASK); await vi.advanceTimersByTimeAsync(500);
    p.view.dispose(); await vi.advanceTimersByTimeAsync(10);
    expect({ listeners: p.listeners.size, timers: vi.getTimerCount() }).toEqual({ listeners: 0, timers: 0 });
  });

  it('ends without a search when search is turned off or the network is paused, keeping the text', async () => {
    const off = page(); off.view.send(ASK); await vi.advanceTimersByTimeAsync(500);
    off.webSearch.setEnabled(true, { builtInProvider: 'contributor-bing' }); off.webSearch.setEnabled(false); off.offer();
    await vi.advanceTimersByTimeAsync(9000);
    expect(off.send.mock.calls.flat().some(item => item?.search)).toBe(false);
    const paused = page(); paused.view.send(ASK); await vi.advanceTimersByTimeAsync(500);
    paused.set({ network: { paused: true } }); await vi.advanceTimersByTimeAsync(10);
    expect(paused.send).not.toHaveBeenCalled();
    expect(paused.view.composer().draft).toBe(ASK);
    expect(paused.view.composer().error).toContain('Nothing was sent');
  });

  it('does not wait where no search can run: a split model, or one the default search skips', async () => {
    for (const model of [{ partition: { route: { stages: [] } } }, { id: 'qwen-3-5-0-8b-q4k-ehaf16' }]) {
      const p = page({ canOffer: () => false, model }); p.view.send(ASK); await vi.advanceTimersByTimeAsync(10);
      expect(p.send.mock.calls).toEqual([['thread', ASK, []]]);
    }
  });

  it('does not wait on a page whose server has said it offers no search', async () => {
    const p = page({ mayArrive: () => false }); p.view.send(ASK); await vi.advanceTimersByTimeAsync(10);
    expect(p.send.mock.calls).toEqual([['thread', ASK, []]]);
  });

  it('measures the topic, not the whole message, against the query limit', async () => {
    const p = page({ canOffer: ({ content }) => { try { webSearchQuery({ query: content }); return true; } catch { return false; } } });
    p.offer(); p.view.send(`search the web for ${'word '.repeat(100).trim()}`); await vi.advanceTimersByTimeAsync(50);
    expect(p.send.mock.calls[0][3]?.search?.mode).toBe('first');
  });
});

describe('a new draft', () => {
  // The default search skips Qwen 3.5 0.8B, so these visitors are answered by other models.
  const [SMALL, MEDIUM] = CANONICAL_CHAT_MODELS.filter(model => !/^qwen-3-5-0-8b-/.test(model.id));
  const served = model => ({ ...model, availability: 'ready', networkAvailability: 'ready', providerIds: ['peer'], reachableProviderIds: ['peer'] });
  const observed = { discoveryPhase: 'observed', peerDiscoveryTimedOut: true, network: { consumer: { connectionState: 'connected', peers: [] } }, models: [served(SMALL), served(MEDIUM)] };
  function visitor() {
    vi.useFakeTimers();
    const session = createChatSession({ storage: null, service: createChatTestService(), models: [SMALL, MEDIUM] });
    cleanups.push(() => session.close());
    const late = lateSearch(), listeners = new Set(), created = [], sent = [];
    const derive = state => {
      const defaultModels = Object.fromEntries(['auto', 'local', 'network'].map(location =>
        [location, selectAvailableChatModel(state.models, profile.chatModelPreference, location, profile.featuredChatModelFamilies)]));
      return { ...state, defaultModels, defaultModel: defaultModels.auto || state.models[0] || null };
    };
    let state = derive({ ...session.getState(), localDownloadIssue: null, peerDiscoveryTimedOut: false, discoveryPhase: 'searching',
      network: { connecting: true, consumer: { connectionState: 'connecting', peers: [] } } });
    const publish = update => { state = derive({ ...state, ...update }); for (const listener of listeners) listener(state); };
    const view = openConversation({ ...session, getState: () => state, connect: vi.fn(async () => {}),
      subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); },
      createThread(options) {
        const thread = { id: `thread-${created.push(options)}`, model: options.model, privacy: options.privacy, messages: [], attempts: [], grants: [],
          permissions: { sharingScope: options.sharingScope, executionLocation: options.executionLocation } };
        publish({ threads: [...(state.threads || []), thread], selectedId: thread.id, activeThread: thread });
        return thread.id;
      },
      select: async id => publish({ selectedId: id, activeThread: (state.threads || []).find(thread => thread.id === id) ?? null }),
      send(threadId, content, attachments, options) { sent.push({ content, search: options?.search ?? null }); const done = Promise.resolve({ status: 'completed' }); done.admitted = Promise.resolve(); return done; },
      getDraft: () => undefined, saveDraft: async () => {}, preferredSearchRoute: () => late.offered() ? 'contributor-search' : null,
      canOfferAutomaticSearch: () => !!late.offered(), searchPermissionRequest: async () => ({ route: 'contributor-search' })
    }, { viewState: {}, webSearch: late.webSearch, search: late.search });
    cleanups.push(() => view.dispose());
    return { ...late, view, sent, publish };
  }

  it.each([['the model, then the search', false], ['the search, then the model', true]])('held at Send, goes out once with its search when they arrive as %s', async (_order, searchFirst) => {
    const f = visitor(); f.view.send(ASK); await vi.advanceTimersByTimeAsync(100);
    if (searchFirst) f.offer(); else f.publish(observed);
    await vi.advanceTimersByTimeAsync(1000);
    if (searchFirst) f.publish(observed); else f.offer();
    await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([{ content: ASK, search: expect.objectContaining({ mode: 'first', query: TOPIC }) }]);
  });

  it('keeps holding an ordinary question when a computer starts to offer search', async () => {
    const f = visitor(); f.view.send('What is the capital of France?'); await vi.advanceTimersByTimeAsync(100);
    f.offer(); await vi.advanceTimersByTimeAsync(100); f.publish(observed); await vi.advanceTimersByTimeAsync(9000);
    // Send named no search when it was pressed, so the question goes to none.
    expect(f.sent).toEqual([{ content: 'What is the capital of France?', search: null }]);
  });

  it.each([['the person chooses it', true], ['it comes online by itself', false]])('sends nothing to public computers once the page has moved to the paired desktop: %s', async (_how, chosen) => {
    const f = visitor(); f.publish(observed); await vi.advanceTimersByTimeAsync(100);
    f.view.send(ASK); await vi.advanceTimersByTimeAsync(500);
    f.publish({ ownerPairing: { status: 'online', hostParticipantId: 'peer:desktop' } });
    if (chosen) f.view.controller.askPairedDesktop();
    await vi.advanceTimersByTimeAsync(500); f.offer(); await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([]);
    expect(f.view.composer().draft).toBe(ASK);
  });
});
