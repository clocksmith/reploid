import { describe, expect, it, vi } from 'vitest';
import { createHistoryHandover } from '../../apps/poolday/host/history-handover.js';

/** BroadcastChannel stand-in: delivers to every other instance with the same name. */
function channels() {
  const open = new Set();
  return class FakeChannel {
    constructor(name) { this.name = name; this.onmessage = null; open.add(this); }
    postMessage(data) { for (const other of open) if (other !== this && other.name === this.name) queueMicrotask(() => other.onmessage?.({ data })); }
    close() { open.delete(this); }
  };
}

/** Web Locks stand-in for one exclusive lock that the owner tab holds until it releases. */
function heldLock() {
  let held = true; const waiters = new Set();
  return {
    release() { held = false; for (const wake of waiters) wake(); waiters.clear(); },
    get held() { return held; },
    async request(name, { signal } = {}, callback) {
      if (held) await new Promise((resolve, reject) => {
        waiters.add(resolve);
        signal?.addEventListener('abort', () => { waiters.delete(resolve); reject(signal.reason); }, { once: true });
      });
      return callback({ name });
    }
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('history handover', () => {
  it('releases the owner session on request and lets the asking tab reload as owner', async () => {
    const Channel = channels(), locks = heldLock(), reload = vi.fn(), states = [];
    const release = vi.fn(async () => { locks.release(); });
    const owner = createHistoryHandover({ name: 'history', owner: true, release, locks, Channel, reload: () => {} });
    const asking = createHistoryHandover({ name: 'history', owner: false, release: async () => {}, locks, Channel, reload });
    owner.subscribe(state => states.push(state.state));
    expect(asking.state().state).toBe('elsewhere');

    await expect(asking.request()).resolves.toBe(true);
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['owner', 'moving', 'moved']);
  });

  it('keeps the asking tab where it was and reports the failure when the owner never releases', async () => {
    const Channel = channels(), locks = heldLock(), reload = vi.fn();
    const asking = createHistoryHandover({ name: 'history', owner: false, release: async () => {}, locks, Channel, reload, timeoutMs: 20 });
    await expect(asking.request()).resolves.toBe(false);
    expect(asking.state()).toEqual({ state: 'elsewhere', failed: true });
    expect(reload).not.toHaveBeenCalled();
    expect(locks.held).toBe(true);
  });

  it('lets a tab that handed over ask for the history back', async () => {
    const Channel = channels(), locks = heldLock(), reload = vi.fn();
    const first = createHistoryHandover({ name: 'history', owner: true, release: async () => locks.release(), locks, Channel, reload });
    const second = createHistoryHandover({ name: 'history', owner: false, release: async () => {}, locks, Channel, reload: () => {} });
    await second.request(); await settle();
    expect(first.state().state).toBe('moved');
    // The second tab reloads as a new owner holding the lock again.
    const relocked = heldLock();
    const reopened = createHistoryHandover({ name: 'history', owner: true, release: async () => relocked.release(), locks: relocked, Channel, reload: () => {} });
    const back = createHistoryHandover({ name: 'history', owner: false, release: async () => {}, locks: relocked, Channel, reload });
    second.close();
    await expect(back.request()).resolves.toBe(true);
    await settle();
    expect(reopened.state().state).toBe('moved');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ignores requests in tabs that do not own the history and refuses repeated asks while waiting', async () => {
    const Channel = channels(), locks = heldLock();
    const releaseA = vi.fn(), releaseB = vi.fn();
    const a = createHistoryHandover({ name: 'history', owner: false, release: releaseA, locks, Channel, reload: () => {}, timeoutMs: 20 });
    const b = createHistoryHandover({ name: 'history', owner: false, release: releaseB, locks, Channel, reload: () => {}, timeoutMs: 20 });
    const pending = a.request();
    await expect(a.request()).resolves.toBe(false);
    await pending; await settle();
    expect(releaseA).not.toHaveBeenCalled(); expect(releaseB).not.toHaveBeenCalled();
    expect(b.state().state).toBe('elsewhere');
  });

  it('is unavailable without BroadcastChannel or Web Locks', () => {
    expect(createHistoryHandover({ name: 'h', owner: true, release: () => {}, locks: heldLock(), Channel: null })).toBeNull();
    expect(createHistoryHandover({ name: 'h', owner: true, release: () => {}, locks: null, Channel: channels() })).toBeNull();
  });
});

/** A lock with ifAvailable, taken by key like the browser's. */
function sharedLock() {
  let holder = null; const queue = [];
  const next = () => { if (holder || !queue.length) return; queue.shift()(); };
  return {
    hold() { holder = {}; const mine = holder; return () => { if (holder === mine) { holder = null; next(); } }; },
    get held() { return !!holder; },
    async request(_name, options, callback) {
      if (holder && options?.ifAvailable) return callback(null);
      if (holder) await new Promise((resolve, reject) => {
        queue.push(resolve);
        options?.signal?.addEventListener('abort', () => { const at = queue.indexOf(resolve); if (at >= 0) queue.splice(at, 1); reject(options.signal.reason); }, { once: true });
      });
      const mine = {}; holder = mine;
      try { return await callback({}); } finally { if (holder === mine) { holder = null; next(); } }
    }
  };
}
function page(visibilityState = 'visible') {
  const listeners = new Set();
  return { visibilityState, addEventListener: (_type, fn) => listeners.add(fn), removeEventListener: (_type, fn) => listeners.delete(fn),
    show(next) { this.visibilityState = next ? 'visible' : 'hidden'; for (const fn of listeners) fn(); } };
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('history handover without a press', () => {
  it('takes over once the owner is gone, after keeping what was typed, and not while the owner only reloads', async () => {
    const locks = sharedLock(), Channel = channels(), calls = [];
    const free = locks.hold();
    const waiting = createHistoryHandover({ name: 'h', owner: false, release: async () => {}, locks, Channel, document: page(), settleMs: 30, reload: () => calls.push('reload') });
    waiting.onBeforeReload(() => calls.push('keep'));
    await wait(5); free();
    await wait(10); const again = locks.hold();   // the owner reloaded and is back
    await wait(60); expect(calls).toEqual([]);
    again(); await wait(60);
    expect(calls).toEqual(['keep', 'reload']);
    waiting.close();
  });

  it('never takes over while hidden', async () => {
    const locks = sharedLock(), reload = vi.fn(), free = locks.hold();
    const hidden = createHistoryHandover({ name: 'h', owner: false, release: async () => {}, locks, Channel: channels(), document: page('hidden'), settleMs: 5, reload });
    free(); await wait(30);
    expect(reload).not.toHaveBeenCalled();
    hidden.close();
  });

  it('stays out of the way while another tab asks for the history', async () => {
    const locks = sharedLock(), Channel = channels(), free = locks.hold(), bystanderReload = vi.fn(), askerReload = vi.fn();
    const bystander = createHistoryHandover({ name: 'h', owner: false, release: async () => {}, locks, Channel, document: page(), settleMs: 5, timeoutMs: 80, reload: bystanderReload });
    const asker = createHistoryHandover({ name: 'h', owner: false, release: async () => {}, locks, Channel, document: null, timeoutMs: 80, reload: askerReload });
    await wait(5);
    const asked = asker.request(); await wait(5); free();
    await expect(asked).resolves.toBe(true); await wait(30);
    expect(askerReload).toHaveBeenCalledOnce(); expect(bystanderReload).not.toHaveBeenCalled();
    bystander.close(); asker.close();
  });

  it('an idle owner lets go in the background and takes the history back when shown', async () => {
    const doc = page(), reload = vi.fn(), ownership = { suspend: vi.fn(async () => false), resume: vi.fn(async () => true) };
    const owner = createHistoryHandover({ name: 'h', owner: true, release: async () => {}, locks: sharedLock(), Channel: channels(), document: doc, ownership, isIdle: () => true, reload });
    doc.show(false); await wait(5); expect(owner.state().state).toBe('suspended');
    doc.show(true); await wait(5); expect(owner.state().state).toBe('owner');
    expect(reload).not.toHaveBeenCalled();
    owner.close();
  });

  it('a busy owner keeps the history in the background, and work that starts meanwhile keeps it too', async () => {
    const doc = page(), ownership = { suspend: vi.fn(async ({ stillIdle }) => !stillIdle()), resume: vi.fn() };
    let idle = false;
    const owner = createHistoryHandover({ name: 'h', owner: true, release: async () => {}, locks: sharedLock(), Channel: channels(), document: doc, ownership, isIdle: () => idle, reload: () => {} });
    doc.show(false); await wait(5);
    expect(ownership.suspend).not.toHaveBeenCalled(); expect(owner.state().state).toBe('owner');
    doc.show(true); idle = true;
    ownership.suspend.mockImplementation(async ({ stillIdle }) => { idle = false; return !stillIdle(); });
    doc.show(false); await wait(5);
    expect(owner.state().state).toBe('owner');
    owner.close();
  });

  it('reloads an idle tab whose history was opened elsewhere, but never over its own work', async () => {
    for (const busy of [false, true]) {
      const doc = page(), reload = vi.fn(); let idle = true;
      const owner = createHistoryHandover({ name: 'h', owner: true, release: async () => {}, locks: sharedLock(), Channel: channels(), document: doc,
        ownership: { suspend: async () => false, resume: async () => { idle = !busy; return false; } }, isIdle: () => idle, reload, settleMs: 1000 });
      doc.show(false); await wait(5); doc.show(true); await wait(5);
      expect(reload).toHaveBeenCalledTimes(busy ? 0 : 1);
      expect(owner.state().state).toBe('elsewhere');
      owner.close();
    }
  });
});
