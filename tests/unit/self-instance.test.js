import { describe, expect, it, vi } from 'vitest';

import {
  clearRequestedFreshIdentity,
  createReploidPeerUrl,
  createScopedReploidStorage,
  ensureReploidWindowInstance,
  hasRequestedFreshIdentity,
  getScopedReploidStorageKey,
  getScopedReploidVfsDbName,
  REPLOID_TAB_INSTANCE_STORAGE_KEY,
  storageEventAffectsKey,
  shouldHideAutoReploidInstanceInUrl
} from '../../shared/instance.js';
import {
  ensureIdentityBundle,
  getIdentityStorageKey,
  readStoredIdentityBundle,
  rotateIdentityBundle,
  saveIdentityBundle
} from '../../shared/identity.js';

const createMockStorage = () => {
  const values = new Map();
  return {
    get length() {
      return values.size;
    },
    key(index) {
      return Array.from(values.keys())[index] || null;
    },
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    }
  };
};

describe('self instance helpers', () => {
  it('matches a browser storage event to its instance, including an inherited legacy key', () => {
    const raw = createMockStorage(), scoped = createScopedReploidStorage(raw, 'one'), key = 'my-choice';
    const matches = physical => storageEventAffectsKey(scoped, { key: physical, storageArea: raw }, key);
    expect(matches(key)).toBe(true);
    scoped.setItem(key, 'off');
    expect(matches(key)).toBe(false);
    expect(matches(scoped.getNamespacedKey(key))).toBe(true);
    expect(matches(getScopedReploidStorageKey(key, 'two'))).toBe(false);
    expect(matches(null)).toBe(true);
    expect(storageEventAffectsKey(scoped, { key: null, storageArea: createMockStorage() }, key)).toBe(false);
  });
  it('namespaces storage keys and VFS database names per instance and surface', () => {
    expect(getScopedReploidStorageKey('REPLOID_MODE', 'peer-a')).toBe('REPLOID_INSTANCE_peer-a::REPLOID_MODE');
    expect(getScopedReploidVfsDbName('peer-a', 'poolday')).toBe('reploid-vfs-v0--poolday--peer-a');
    expect(getScopedReploidVfsDbName('peer-a', 'zero')).toBe('reploid-vfs-v0--zero--peer-a');
    expect(getScopedReploidVfsDbName('peer-a', '../zero')).toBe('reploid-vfs-v0--poolday--peer-a');
  });

  it('falls back to legacy unscoped storage reads when scoped data is absent', () => {
    const storage = createMockStorage();
    storage.setItem('REPLOID_MODE', 'reploid');

    const scoped = createScopedReploidStorage(storage, 'peer-b');

    expect(scoped.getItem('REPLOID_MODE')).toBe('reploid');

    scoped.setItem('REPLOID_MODE', 'zero');

    expect(storage.getItem('REPLOID_MODE')).toBe('reploid');
    expect(storage.getItem('REPLOID_INSTANCE_peer-b::REPLOID_MODE')).toBe('zero');
    expect(scoped.getItem('REPLOID_MODE')).toBe('zero');
  });

  it('does not reuse a legacy unscoped identity for a new instance unless explicitly requested', () => {
    const storage = createMockStorage();
    storage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify({
      peerId: 'peer:legacy',
      publicJwk: { x: 'legacy' },
      privateJwk: { d: 'legacy' },
      contribution: {}
    }));

    expect(readStoredIdentityBundle(storage, { instanceId: 'peer-a' })).toBeNull();
    expect(readStoredIdentityBundle(storage, { instanceId: 'peer-a', legacyFallback: true })?.peerId).toBe('peer:legacy');
  });

  it('persists identity bundles per instance without collisions', () => {
    const storage = createMockStorage();
    const alpha = {
      peerId: 'peer:alpha',
      publicJwk: { x: 'a' },
      privateJwk: { d: 'a' },
      contribution: {}
    };
    const beta = {
      peerId: 'peer:beta',
      publicJwk: { x: 'b' },
      privateJwk: { d: 'b' },
      contribution: {}
    };

    saveIdentityBundle(alpha, storage, { instanceId: 'alpha' });
    saveIdentityBundle(beta, storage, { instanceId: 'beta' });

    expect(getIdentityStorageKey('alpha')).toBe('REPLOID_INSTANCE_alpha::REPLOID_SELF_IDENTITY_V1');
    expect(readStoredIdentityBundle(storage, { instanceId: 'alpha', legacyFallback: false })?.peerId).toBe('peer:alpha');
    expect(readStoredIdentityBundle(storage, { instanceId: 'beta', legacyFallback: false })?.peerId).toBe('peer:beta');
  });

  it('claims a legacy identity for only one instance and mints a new peer for others', async () => {
    const storage = createMockStorage();
    storage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify({
      peerId: 'peer:legacy',
      publicJwk: { x: 'legacy' },
      privateJwk: { d: 'legacy' },
      contribution: {}
    }));

    const alpha = await ensureIdentityBundle({
      storage,
      instanceId: 'alpha',
      cryptoApi: globalThis.crypto
    });
    const beta = await ensureIdentityBundle({
      storage,
      instanceId: 'beta',
      cryptoApi: globalThis.crypto
    });

    expect(alpha.peerId).toBe('peer:legacy');
    expect(beta.peerId).not.toBe('peer:legacy');
    expect(readStoredIdentityBundle(storage, { instanceId: 'alpha' })?.peerId).toBe('peer:legacy');
    expect(readStoredIdentityBundle(storage, { instanceId: 'beta' })?.peerId).toBe(beta.peerId);
  });

  it('repairs duplicated scoped identities for non-owning instances', async () => {
    const storage = createMockStorage();
    const legacy = {
      peerId: 'peer:legacy',
      publicJwk: { x: 'legacy' },
      privateJwk: { d: 'legacy' },
      contribution: {}
    };

    storage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify(legacy));
    storage.setItem('REPLOID_SELF_IDENTITY_V1_MIGRATED_INSTANCE', 'alpha');
    saveIdentityBundle(legacy, storage, { instanceId: 'alpha' });
    saveIdentityBundle(legacy, storage, { instanceId: 'beta' });

    const alpha = await ensureIdentityBundle({
      storage,
      instanceId: 'alpha',
      cryptoApi: globalThis.crypto
    });
    const beta = await ensureIdentityBundle({
      storage,
      instanceId: 'beta',
      cryptoApi: globalThis.crypto
    });

    expect(alpha.peerId).toBe('peer:legacy');
    expect(beta.peerId).not.toBe('peer:legacy');
  });

  it('lets the first repaired instance claim the legacy identity when duplicates predate migration', async () => {
    const storage = createMockStorage();
    const legacy = {
      peerId: 'peer:legacy',
      publicJwk: { x: 'legacy' },
      privateJwk: { d: 'legacy' },
      contribution: {}
    };

    storage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify(legacy));
    saveIdentityBundle(legacy, storage, { instanceId: 'alpha' });
    saveIdentityBundle(legacy, storage, { instanceId: 'beta' });

    const alpha = await ensureIdentityBundle({
      storage,
      instanceId: 'alpha',
      cryptoApi: globalThis.crypto
    });
    const beta = await ensureIdentityBundle({
      storage,
      instanceId: 'beta',
      cryptoApi: globalThis.crypto
    });

    expect(alpha.peerId).toBe('peer:legacy');
    expect(beta.peerId).not.toBe('peer:legacy');
  });

  it('ensures the browser URL carries an instance id', () => {
    const replaceState = vi.fn();
    const win = {
      REPLOID_INSTANCE_ID: null,
      crypto: { randomUUID: () => 'Peer_A' },
      history: {
        state: null,
        replaceState
      },
      location: {
        href: 'http://localhost:3000/'
      }
    };

    const instanceId = ensureReploidWindowInstance(win);

    expect(instanceId).toBe('peer_a');
    expect(win.REPLOID_INSTANCE_ID).toBe('peer_a');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?instance=peer_a');
  });

  it('keeps auto-generated Zero route instance ids out of the URL', () => {
    const replaceState = vi.fn();
    const sessionStorage = createMockStorage();
    const win = {
      REPLOID_INSTANCE_ID: null,
      crypto: { randomUUID: () => 'Peer_A' },
      history: {
        state: null,
        replaceState
      },
      location: {
        href: 'http://localhost:3000/zero',
        pathname: '/zero'
      },
      sessionStorage
    };

    const instanceId = ensureReploidWindowInstance(win);

    expect(instanceId).toBe('peer_a');
    expect(win.REPLOID_INSTANCE_ID).toBe('peer_a');
    expect(replaceState).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(`${REPLOID_TAB_INSTANCE_STORAGE_KEY}:/zero`)).toBe('peer_a');
  });

  it('reuses the tab-local Zero route instance id without mutating the URL', () => {
    const replaceState = vi.fn();
    const sessionStorage = createMockStorage();
    sessionStorage.setItem(`${REPLOID_TAB_INSTANCE_STORAGE_KEY}:/zero`, 'zero_a');
    const win = {
      REPLOID_INSTANCE_ID: null,
      crypto: { randomUUID: () => 'Peer_B' },
      history: {
        state: null,
        replaceState
      },
      location: {
        href: 'http://localhost:3000/zero',
        pathname: '/zero'
      },
      sessionStorage
    };

    const instanceId = ensureReploidWindowInstance(win);

    expect(instanceId).toBe('zero_a');
    expect(win.REPLOID_INSTANCE_ID).toBe('zero_a');
    expect(replaceState).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(`${REPLOID_TAB_INSTANCE_STORAGE_KEY}:/zero`)).toBe('zero_a');
  });

  it('honors explicit Zero route instance ids as continuable URLs', () => {
    const replaceState = vi.fn();
    const sessionStorage = createMockStorage();
    const win = {
      REPLOID_INSTANCE_ID: null,
      crypto: { randomUUID: () => 'Peer_C' },
      history: {
        state: null,
        replaceState
      },
      location: {
        href: 'http://localhost:3000/zero?instance=peer-a',
        pathname: '/zero'
      },
      sessionStorage
    };

    const instanceId = ensureReploidWindowInstance(win);

    expect(instanceId).toBe('peer-a');
    expect(win.REPLOID_INSTANCE_ID).toBe('peer-a');
    expect(replaceState).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(`${REPLOID_TAB_INSTANCE_STORAGE_KEY}:/zero`)).toBe('peer-a');
  });

  it('only hides auto-generated instance ids for local RSI routes', () => {
    expect(shouldHideAutoReploidInstanceInUrl('http://localhost:3000/zero')).toBe(true);
    expect(shouldHideAutoReploidInstanceInUrl('http://localhost:3000/zero/')).toBe(true);
    expect(shouldHideAutoReploidInstanceInUrl('http://localhost:3000/x')).toBe(true);
    expect(shouldHideAutoReploidInstanceInUrl('http://localhost:3000/')).toBe(false);
    expect(shouldHideAutoReploidInstanceInUrl('http://localhost:3000/ask')).toBe(false);
  });

  it('builds peer URLs that can request a fresh identity once', () => {
    const previousWindow = globalThis.window;
    globalThis.window = {
      location: {
        origin: 'http://localhost:3000',
        href: 'http://localhost:3000/?dopplerBase=%2Fdoppler'
      },
      history: {
        state: null,
        replaceState: vi.fn()
      }
    };

    try {
      const peerUrl = new URL(createReploidPeerUrl('/x', {
        instanceId: 'peer-b',
        dopplerBase: '/doppler',
        freshIdentity: true
      }));

      expect(peerUrl.pathname).toBe('/x');
      expect(peerUrl.searchParams.get('instance')).toBe('peer-b');
      expect(peerUrl.searchParams.get('dopplerBase')).toBe('/doppler');
      expect(hasRequestedFreshIdentity(peerUrl.toString())).toBe(true);

      globalThis.window.location.href = peerUrl.toString();
      clearRequestedFreshIdentity(globalThis.window);
      expect(globalThis.window.history.replaceState).toHaveBeenCalledTimes(1);
      const [, , clearedUrl] = globalThis.window.history.replaceState.mock.calls[0];
      const clearedPeerUrl = new URL(String(clearedUrl), 'http://localhost:3000');
      expect(clearedPeerUrl.pathname).toBe('/x');
      expect(clearedPeerUrl.searchParams.get('instance')).toBe('peer-b');
      expect(clearedPeerUrl.searchParams.get('dopplerBase')).toBe('/doppler');
      expect(clearedPeerUrl.searchParams.has('freshIdentity')).toBe(false);
    } finally {
      if (previousWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = previousWindow;
      }
    }
  });

  it('rotates a claimed legacy identity and retires it from future implicit reuse', async () => {
    const storage = createMockStorage();
    storage.setItem('REPLOID_SELF_IDENTITY_V1', JSON.stringify({
      peerId: 'peer:legacy',
      publicJwk: { x: 'legacy' },
      privateJwk: { d: 'legacy' },
      contribution: {}
    }));

    const alpha = await ensureIdentityBundle({
      storage,
      instanceId: 'alpha',
      cryptoApi: globalThis.crypto
    });
    const rotated = await rotateIdentityBundle({
      storage,
      instanceId: 'alpha',
      cryptoApi: globalThis.crypto
    });
    const beta = await ensureIdentityBundle({
      storage,
      instanceId: 'beta',
      cryptoApi: globalThis.crypto
    });

    expect(alpha.peerId).toBe('peer:legacy');
    expect(rotated.peerId).not.toBe('peer:legacy');
    expect(readStoredIdentityBundle(storage, { instanceId: 'alpha' })?.peerId).toBe(rotated.peerId);
    expect(beta.peerId).not.toBe('peer:legacy');
    expect(beta.peerId).not.toBe(rotated.peerId);
  });
});
