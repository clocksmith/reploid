import { describe, expect, it } from 'vitest';
import { acquireChatHistoryOwner, openCanonicalChatHistory } from '../../apps/poolday/host/chat-history.js';
import { openCanonicalChatSession } from '../../apps/poolday/host/chat-session.js';

// A minimal Web Locks stand-in: one exclusive lock per name, queued waiters, abortable.
function fakeLocks() {
  const held = new Map();
  const waiters = new Map();
  const grant = (name, callback) => {
    held.set(name, true);
    return Promise.resolve(callback({ name })).finally(() => {
      held.delete(name);
      const next = waiters.get(name)?.shift();
      next?.();
    });
  };
  return {
    request(name, options, callback) {
      if (!held.get(name)) return grant(name, callback);
      if (options.ifAvailable) return Promise.resolve(callback(null));
      return new Promise((resolve, reject) => {
        const start = () => grant(name, callback).then(resolve, reject);
        waiters.set(name, [...(waiters.get(name) || []), start]);
        options.signal?.addEventListener('abort', () => {
          waiters.set(name, (waiters.get(name) || []).filter(entry => entry !== start));
          reject(options.signal.reason);
        });
      });
    }
  };
}

describe('chat history ownership', () => {
  it('keeps the opening failure when closing the store also fails and still releases the lock', async () => {
    const opening = new Error('Cannot read requester history'), cleanup = new Error('Cannot close history store');
    const order = [];
    await expect(openCanonicalChatHistory({ name: 'history', publication: 'ordered', runtime: { metadataDigest() {} },
      meshId: 'mesh', participantId: 'requester', expectedWriterEpoch: 'stored', authorizeExecution: () => false,
      release() { order.push('release'); }, openStore: async () => ({
        async read() { order.push('read'); throw opening; },
        async close() { order.push('close'); throw cleanup; }
      }) })).rejects.toMatchObject({ cause: opening, errors: [opening, cleanup] });
    expect(order).toEqual(['read', 'close', 'release']);
  });

  it('keeps the session construction failure when its opened history cannot close', async () => {
    const closeError = new Error('Cannot close history store');
    const release = () => calls.push('release'), calls = [];
    let saved = null;
    await expect(openCanonicalChatSession({ meshId: 'mesh', participantId: 'requester', models: [() => {}],
      canonical: { name: 'history', publication: 'ordered', runtime: { metadataDigest() {} }, maxWorkspaceBytes: 4096,
        maxThreads: 4, expectedWriterEpoch: null, release, openStore: async () => ({
          schema: 'reploid.transactional-chat-store/v1', read: async () => structuredClone(saved),
          async transact(_key, update) { const next = update(structuredClone(saved)); saved = next.state; return next.result; },
          async close() { calls.push('close'); throw closeError; }
        }) }
    })).rejects.toMatchObject({ cause: { name: 'DataCloneError' }, errors: [{ name: 'DataCloneError' }, closeError] });
    expect(calls).toEqual(['close', 'release']);
  });

  it('waits for a lock that a closing tab still holds', async () => {
    const locks = fakeLocks();
    const closing = await acquireChatHistoryOwner({ name: 'h', locks, waitMs: 0 });
    expect(closing).toBeTypeOf('function');
    const opening = acquireChatHistoryOwner({ name: 'h', locks, waitMs: 1000 });
    setTimeout(closing, 20);
    expect(await opening).toBeTypeOf('function');
  });

  it('refuses a second tab while the owner stays open', async () => {
    const locks = fakeLocks();
    const owner = await acquireChatHistoryOwner({ name: 'h', locks });
    expect(await acquireChatHistoryOwner({ name: 'h', locks, waitMs: 30 })).toBeNull();
    expect(await acquireChatHistoryOwner({ name: 'h', locks, waitMs: 0 })).toBeNull();
    owner();
  });
});
