// A message that asks for a web search waits for a computer that offers one (conversation-controller.js searchArrival).
// Any other question waits only while a computer that has just connected can still make its first offer.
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

/** Search on by default, offered only once `offer()` is called. `within`: how long a first offer can still take. */
function lateSearch(within = 0) {
  let opened = Date.now();
  let offered = '';
  const listeners = new Set(), store = new Map();
  return { listeners, offered: () => offered, arriving(ms) { within = ms; opened = Date.now(); }, offer(service = 'contributor-bing') { offered = service; for (const listener of [...listeners]) listener(); },
    webSearch: createWebSearch({ storage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) }, defaultBuiltInProvider: () => offered }),
    search: { available: () => !!offered, state: () => ({ state: offered ? 'ready' : 'idle', provider: offered, peer: offered ? 'peer:a' : null }),
      arrivesWithin: () => offered ? 0 : Math.max(0, opened + within - Date.now()),
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } } };
}

describe('an open conversation', () => {
  function page({ canOffer = null, threads = 1, model: extra = {}, mayArrive, within, placement = 'network-allowed', permission = async () => ({ route: 'contributor-search' }) } = {}) {
    vi.useFakeTimers();
    const late = lateSearch(within), model = { id: 'model', name: 'Model', availability: 'ready', localReady: true, ...extra };
    const list = Array.from({ length: threads }, (_, index) => ({ id: `thread${index || ''}`, model, messages: [], attempts: [], grants: [],
      privacy: createExecutionPolicy(placement === 'network-allowed' ? { placement, recipients: { kind: 'open', ids: [] } } : { placement }) }));
    let state = { selectedId: 'thread', activeThread: list[0], threads: list, models: [model], runningIds: [], network: {} };
    const listeners = new Set(), send = vi.fn(async () => ({ status: 'completed' }));
    const set = patch => { state = { ...state, ...patch }; for (const listener of listeners) listener(state); };
    const view = openConversation({ getState: () => state, subscribe(listener) { listeners.add(listener); listener(state); return () => listeners.delete(listener); }, send,
      select: id => set({ selectedId: id, activeThread: list.find(thread => thread.id === id) ?? null }),
      preferredSearchRoute: () => late.offered() ? 'contributor-search' : null, canOfferAutomaticSearch: canOffer ?? (() => !!late.offered()),
      searchPermissionRequest: permission }, { webSearch: late.webSearch, search: { ...late.search, ...(mayArrive ? { mayArrive } : {}) } });
    cleanups.push(() => view.dispose());
    return { ...late, view, send, set };
  }

  it('sends nothing when the search it asked for goes away while it is being permitted', async () => {
    const p = page({ permission: async () => { p.offer(null); throw new Error('gone'); } });
    p.view.send(ASK); await vi.advanceTimersByTimeAsync(300); p.offer(); await vi.advanceTimersByTimeAsync(300);
    expect(p.send).not.toHaveBeenCalled(); expect(p.view.composer().draft).toBe(ASK);
    expect(JSON.stringify(p.view.snapshot())).toContain('No computer can search the web right now. Nothing was sent.');
  });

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

  describe('and an ordinary question sent while the first offers can still arrive', () => {
    const QUESTION = 'what is the weather in boston today', soon = { within: 6000 };

    it('waits for the offer, then goes out once with its search and names that contributor', async () => {
      const p = page(soon); p.view.send(QUESTION); p.view.controller.send(); await vi.advanceTimersByTimeAsync(700);
      expect(p.send).not.toHaveBeenCalled();
      expect(p.view.composer().status.text).toBe('Waiting for a computer that can search the web…');
      p.offer(); await vi.advanceTimersByTimeAsync(9000);
      expect(p.send).toHaveBeenCalledTimes(1);
      expect(p.send.mock.calls[0]).toMatchObject(['thread', QUESTION, [], { search: { mode: 'auto', query: QUESTION, route: 'contributor-search' } }]);
    });

    it('goes out without a search when none is offered in time, and the next one does not wait', async () => {
      const p = page(soon); await vi.advanceTimersByTimeAsync(2000); p.view.send(QUESTION); await vi.advanceTimersByTimeAsync(3900);
      expect(p.send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(p.send.mock.calls).toEqual([['thread', QUESTION, []]]);
      expect(p.view.composer().status.text).not.toContain('Waiting');
      // Also where other visitors keep connecting, each of which could be about to offer a search.
      p.arriving(6000); p.view.send('hello'); await vi.advanceTimersByTimeAsync(10);
      expect(p.send).toHaveBeenCalledTimes(2);
    });

    it('takes the preferred service when one is offered just after the first', async () => {
      let asks = 0;
      const p = page({ ...soon, permission: async () => { asks += 1; if (asks === 1) { p.offer('contributor-google-browser'); } return { route: 'contributor-search', searchProvider: p.offered() }; } });
      p.view.send(QUESTION); await vi.advanceTimersByTimeAsync(500); p.offer(); await vi.advanceTimersByTimeAsync(50);
      expect(p.send.mock.calls).toEqual([['thread', QUESTION, [], { search: { mode: 'auto', query: QUESTION, route: 'contributor-search', searchProvider: 'contributor-google-browser', source: 'send' } }]]);
    });

    it('is not searched when search is turned off during the wait', async () => {
      const p = page(soon); p.view.send(QUESTION); await vi.advanceTimersByTimeAsync(500);
      p.webSearch.setEnabled(true, { builtInProvider: 'contributor-bing' }); p.webSearch.setEnabled(false); p.offer();
      await vi.advanceTimersByTimeAsync(9000);
      expect(p.send.mock.calls).toEqual([['thread', QUESTION, []]]);
    });

    it('does not wait with search off, a search server of the person\'s own, a file, the network paused, or answers kept on this computer', async () => {
      const at = async (options, prepare = () => {}) => { const p = page({ ...soon, ...options }); await prepare(p); p.view.send(QUESTION); await vi.advanceTimersByTimeAsync(10); return p.send.mock.calls.length; };
      expect(await at({}, p => p.webSearch.setEnabled(false))).toBe(1);
      expect(await at({}, p => p.webSearch.configure({ url: 'https://search.example/mcp', tool: '' }))).toBe(1);
      expect(await at({}, p => p.set({ network: { paused: true } }))).toBe(1);
      expect(await at({}, p => p.set({ remoteAnswersEnabled: false }))).toBe(1);
      expect(await at({}, async p => { p.view.controller.attach([new File(['notes'], 'notes.txt', { type: 'text/plain' })]); await vi.advanceTimersByTimeAsync(50); })).toBe(1);
      expect(await at({ placement: 'local-only' })).toBe(1);
      expect(await at({ model: { id: 'qwen-3-5-0-8b-q4k-ehaf16' } })).toBe(1);
    });

    it('sends nothing when the draft is edited, another conversation is opened or the page closes', async () => {
      const edited = page(soon); edited.view.send(QUESTION); await vi.advanceTimersByTimeAsync(500);
      edited.view.controller.setDraft('What is the capital of France?'); edited.offer(); await vi.advanceTimersByTimeAsync(9000);
      expect(edited.send).not.toHaveBeenCalled();
      const moved = page({ ...soon, threads: 2 }); moved.view.send(QUESTION); await vi.advanceTimersByTimeAsync(500);
      moved.view.controller.selectThread('thread1'); moved.offer(); await vi.advanceTimersByTimeAsync(9000);
      expect(moved.send).not.toHaveBeenCalled();
      const closed = page(soon); closed.view.send(QUESTION); await vi.advanceTimersByTimeAsync(500);
      closed.view.dispose(); closed.offer(); await vi.advanceTimersByTimeAsync(9000);
      expect({ sent: closed.send.mock.calls.length, listeners: closed.listeners.size, timers: vi.getTimerCount() }).toEqual({ sent: 0, listeners: 0, timers: 0 });
    });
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
  const gone = [SMALL, MEDIUM].map(model => ({ ...model, networkAvailability: 'unavailable', availability: 'unavailable', providerIds: [], reachableProviderIds: [] }));
  function visitor(within = 0) {
    vi.useFakeTimers();
    const session = createChatSession({ storage: null, service: createChatTestService(), models: [SMALL, MEDIUM] });
    cleanups.push(() => session.close());
    const late = lateSearch(within), listeners = new Set(), created = [], sent = [];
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
    // What the screen last drew, not what a fresh read would give.
    let drawn = ''; cleanups.push(view.controller.subscribe(() => { drawn = view.composer().status.text; }));
    return { ...late, view, sent, created, publish, shown: () => drawn };
  }

  it.each([['the model, then the search', false], ['the search, then the model', true]])('held at Send, goes out once with its search when they arrive as %s', async (_order, searchFirst) => {
    const f = visitor(); f.view.send(ASK); await vi.advanceTimersByTimeAsync(100);
    if (searchFirst) f.offer(); else f.publish(observed);
    await vi.advanceTimersByTimeAsync(1000);
    if (searchFirst) f.publish(observed); else f.offer();
    await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([{ content: ASK, search: expect.objectContaining({ mode: 'first', query: TOPIC }) }]);
  });

  // Search is on, and Settings names the service; the composer shows the same before and after a computer offers one.
  it.each([['the model, then the search', false], ['the search, then the model', true]])('searches for an ordinary question held at Send when they arrive as %s', async (_order, searchFirst) => {
    const f = visitor(6000), question = 'who is the ceo of intel'; f.view.send(question); await vi.advanceTimersByTimeAsync(100);
    if (searchFirst) f.offer(); else f.publish(observed);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.sent).toEqual([]);
    if (searchFirst) f.publish(observed); else f.offer();
    await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([{ content: question, search: expect.objectContaining({ mode: 'auto', query: question }) }]);
  });

  it('sends a held question once, with its search, when its computer turns busy during the search wait', async () => {
    const f = visitor(6000), question = 'who is the ceo of intel'; f.view.send(question); f.publish(observed); await vi.advanceTimersByTimeAsync(300);
    f.publish({ models: observed.models.map(model => ({ ...model, networkAvailability: 'busy', availability: 'busy' })) });
    f.offer(); await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([{ content: question, search: expect.objectContaining({ mode: 'auto', query: question }) }]);
  });

  it('keeps holding a question whose computer leaves during the search wait, and sends it when the computer is back', async () => {
    const f = visitor(6000), question = 'who is the ceo of intel'; f.view.send(question); await vi.advanceTimersByTimeAsync(100);
    f.publish(observed); await vi.advanceTimersByTimeAsync(300);
    expect(f.view.composer()).toMatchObject({ sendIntent: { status: 'held' }, status: { text: 'Waiting for a computer that can search the web…' } });
    f.publish({ models: gone });
    f.offer(); await vi.advanceTimersByTimeAsync(1000);
    expect(f.sent).toEqual([]); expect(f.view.composer()).toMatchObject({ draft: question, sendIntent: { status: 'held' } });
    expect(f.shown()).not.toContain('search the web');
    f.publish(observed); await vi.advanceTimersByTimeAsync(100);
    expect(f.sent).toEqual([{ content: question, search: expect.objectContaining({ mode: 'auto', query: question }) }]);
  });

  it('sends a held question once when Send is pressed again, and never says later that it was not sent', async () => {
    const f = visitor(6000), question = 'who is the ceo of intel'; f.view.send(question); f.publish(observed); await vi.advanceTimersByTimeAsync(300);
    f.view.controller.send(); await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([{ content: question, search: null }]);
    f.publish({ models: gone }); await vi.advanceTimersByTimeAsync(30000);
    expect(f.sent).toHaveLength(1); expect(f.view.composer().status.text).not.toContain('Nothing was sent');
  });

  it('keeps the destination of a held question when Send is pressed again after the public computers turned busy', async () => {
    const f = visitor(6000), question = 'who is the ceo of intel', stored = { localCached: true };
    f.view.send(question); f.publish({ models: observed.models.map(model => ({ ...model, ...stored })) }); await vi.advanceTimersByTimeAsync(300);
    f.publish({ models: observed.models.map(model => ({ ...model, ...stored, networkAvailability: 'busy', availability: 'busy' })) });
    f.view.controller.send(); await vi.advanceTimersByTimeAsync(9000);
    expect(f.created.filter(thread => thread.privacy.placement === 'local-only')).toEqual([]);
  });

  it('sends a held question at once when its computer appears in the last second', async () => {
    const f = visitor(60000), question = 'who is the ceo of intel'; f.view.send(question); await vi.advanceTimersByTimeAsync(29200);
    f.publish(observed); await vi.advanceTimersByTimeAsync(300);
    expect(f.sent).toEqual([{ content: question, search: null }]);
  });

  it('gives a held message that asks for a search its whole wait, also near the end of the hold', async () => {
    const f = visitor(); f.view.send(ASK); await vi.advanceTimersByTimeAsync(28500);
    f.publish(observed); await vi.advanceTimersByTimeAsync(2000); expect(f.sent).toEqual([]);
    f.offer(); await vi.advanceTimersByTimeAsync(300);
    expect(f.sent).toEqual([{ content: ASK, search: expect.objectContaining({ query: TOPIC }) }]);
  });

  it('does not let the search wait outlast a held question', async () => {
    const f = visitor(60000), question = 'who is the ceo of intel'; f.view.send(question); await vi.advanceTimersByTimeAsync(27000);
    f.publish(observed); await vi.advanceTimersByTimeAsync(2500);
    expect(f.sent).toEqual([{ content: question, search: null }]);
  });

  it('sends nothing when a held question is cancelled during the search wait', async () => {
    const f = visitor(6000); f.view.send('who is the ceo of intel'); f.publish(observed); await vi.advanceTimersByTimeAsync(300);
    f.view.controller.setDraft('something else'); f.offer(); await vi.advanceTimersByTimeAsync(9000);
    expect(f.sent).toEqual([]);
  });

  it('sends a held ordinary question without a search once no first offer can still arrive', async () => {
    const f = visitor(3000); f.view.send('What is the capital of France?'); await vi.advanceTimersByTimeAsync(100);
    f.publish(observed); await vi.advanceTimersByTimeAsync(9000);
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
