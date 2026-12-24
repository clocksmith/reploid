import { describe, it, expect, vi } from 'vitest';
import { openConversation } from '../fixtures/conversation-view.js';
import { attachmentInput, comparisonSources } from '../../apps/poolday/host/document-comparison.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/index.js';
import { createWebSearch } from '../../apps/poolday/host/web-search.js';

describe('Conversation Send authorization', () => {
  it('Send never authorizes disclosure and rendering never approves a held request', async () => {
    const model = { id: 'model', name: 'Model', availability: 'ready', localReady: true };
    const thread = { id: 'thread', model, messages: [], attempts: [], grants: [] };
    const state = { selectedId: thread.id, activeThread: thread, threads: [thread], models: [model], runningIds: [], network: {} };
    const approve = vi.fn(), send = vi.fn(async () => ({ status: 'completed' }));
    const listeners = new Set();
    const view = openConversation({ getState: () => state,
      subscribe(fn) { listeners.add(fn); fn(state); return () => listeners.delete(fn); }, approve, send });
    expect(send).not.toHaveBeenCalled(); expect(approve).not.toHaveBeenCalled();
    view.send('Hello');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('thread', 'Hello', []));
    thread.attempts.push({ id: 'other-attempt', status: 'approval', approval: { id: 'other-preview' } });
    listeners.forEach(fn => fn(state));
    expect(approve).not.toHaveBeenCalled();
    // A held request without a permission need asks nothing of the person, and the composer stays.
    expect(view.snapshot().remotePermission).toBeNull();
    expect(view.composer().send.visible).toBe(true);
    view.dispose();
  });
  it('With web search on, Send offers the search tool to the model', async () => {
    const model = { id: 'model', name: 'Model', availability: 'ready', localReady: true };
    const thread = { id: 'thread', model, messages: [], attempts: [], grants: [] };
    const state = { selectedId: thread.id, activeThread: thread, threads: [thread], models: [model], runningIds: [], network: {} };
    const send = vi.fn(async () => ({ status: 'completed' }));
    const values = new Map();
    const webSearch = createWebSearch({ storage: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) } });
    webSearch.configure({ url: 'https://search.example/mcp' }); webSearch.setEnabled(true);
    const view = openConversation({ getState: () => state, subscribe(fn) { fn(state); return () => {}; }, send,
      preferredSearchRoute: () => 'device-search', canOfferAutomaticSearch: () => true,
      searchPermissionRequest: async () => ({ route: 'device-search', searchServer: 'search.example' }) }, { webSearch });
    view.send('Hello');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('thread', 'Hello', [], { search: { mode: 'auto', query: 'Hello', route: 'device-search', searchServer: 'search.example', source: 'send' } }));
    view.dispose();
  });

  // A new visitor's page: search is on by default, and the first computer that offers it arrives after a while.
  function searchVisitor({ saved = null } = {}) {
    const model = { id: 'model', name: 'Model', availability: 'ready', localReady: true };
    const thread = { id: 'thread', model, messages: [], attempts: [], grants: [], 
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) };
    const state = { selectedId: thread.id, activeThread: thread, threads: [thread], models: [model], runningIds: [], network: {} };
    let offered = '';
    const listeners = new Set(), send = vi.fn(async () => ({ status: 'completed' }));
    const webSearch = createWebSearch({ storage: { getItem: () => saved, setItem() {} }, defaultBuiltInProvider: () => offered });
    const search = { available: () => !!offered, state: () => ({ state: offered ? 'ready' : 'idle', provider: offered, peer: offered ? 'peer:a' : null }),
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); } };
    const view = openConversation({ getState: () => state, subscribe(fn) { fn(state); return () => {}; }, send,
      preferredSearchRoute: () => offered ? 'contributor-search' : null, canOfferAutomaticSearch: () => !!offered,
      searchPermissionRequest: async () => ({ route: 'contributor-search' }) }, { webSearch, search });
    return { view, send, listeners, offer() { offered = 'contributor-bing'; for (const listener of [...listeners]) listener(); } };
  }

  it('a message that asks for a web search waits for a computer that offers one, then searches its topic first', async () => {
    const page = searchVisitor();
    page.view.send('search the web for the latest news on nvda');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(page.send).not.toHaveBeenCalled();
    page.offer();
    await vi.waitFor(() => expect(page.send).toHaveBeenCalledWith('thread', 'search the web for the latest news on nvda', [],
      { search: { mode: 'first', query: 'the latest news on nvda', route: 'contributor-search', source: 'send' } }));
    page.view.dispose();
  });

  it('leaves the choice to the model for "search for", and looks up what follows it', async () => {
    const page = searchVisitor();
    page.offer();
    page.view.send('search for Taco Bell news today');
    await vi.waitFor(() => expect(page.send).toHaveBeenCalledWith('thread', 'search for Taco Bell news today', [],
      { search: { mode: 'auto', query: 'Taco Bell news today', route: 'contributor-search', source: 'send' } }));
    page.view.dispose();
  });

  it('says so, sends nothing and keeps the text when no computer offers a search in time', async () => {
    vi.useFakeTimers();
    try {
      const page = searchVisitor();
      page.view.send('search the web latest news on AMD');
      await vi.advanceTimersByTimeAsync(8100);
      expect(page.send).not.toHaveBeenCalled();
      expect(JSON.stringify(page.view.snapshot())).toContain('No computer can search the web right now. Nothing was sent.');
      expect(page.view.composer().draft).toBe('search the web latest news on AMD');
      page.view.dispose();
      expect(page.listeners.size).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('waits for no search when the message does not ask for one, or the person turned search off', async () => {
    const plain = searchVisitor();
    plain.view.send('What is the capital of France?');
    await vi.waitFor(() => expect(plain.send).toHaveBeenCalledWith('thread', 'What is the capital of France?', []));
    plain.view.dispose();
    const off = searchVisitor({ saved: JSON.stringify({ enabled: false, url: '', tool: '', builtInProvider: 'contributor-bing' }) });
    off.view.send('search the web for cats');
    await vi.waitFor(() => expect(off.send).toHaveBeenCalledWith('thread', 'search the web for cats', []));
    off.view.dispose();
  });

  it('drops per-answer search when the selected service changes', async () => {
    const model = { id: 'model', name: 'Model', availability: 'ready', localReady: true };
    const thread = { id: 'thread', model, messages: [], attempts: [], grants: [] };
    const state = { selectedId: 'thread', activeThread: thread, threads: [thread], models: [model], runningIds: [], network: {} };
    let provider = 'brave', refresh;
    const search = { available: () => true, state: () => ({ state: 'ready', provider }),
      subscribe(listener) { refresh = listener; return () => {}; } };
    const send = vi.fn(async () => ({ status: 'completed' }));
    const searchPermissionRequest = vi.fn();
    const session = { getState: () => state, subscribe(fn) { fn(state); return () => {}; }, send, searchPermissionRequest,
      preferredSearchRoute: () => provider === 'brave' ? 'search' : 'contributor-search' };
    const view = openConversation(session, { search });
    provider = 'contributor-bing'; refresh();
    provider = 'unknown'; refresh();
    view.send('Keep my question here');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('thread', 'Keep my question here', []));
    expect(searchPermissionRequest).not.toHaveBeenCalled();
    view.dispose();
  });
});
