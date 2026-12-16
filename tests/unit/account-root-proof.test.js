// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACCOUNT_COMPUTER_GRANT_SCHEMA,
  ACCOUNT_KEY_BUNDLE_SCHEMA,
  ACCOUNT_SESSION_PROOF_SCHEMA,
  createAccountSessionProof,
  createComputerGrant,
  deriveAccountKeyId,
  exportAccountKeyBundle,
  getAccountRootIdentity,
  importAccountKeyBundle,
  resetAccountRootIdentityForTests,
  verifyAccountSessionProof,
  verifyComputerGrant
} from '../../shared/pool/account-root-proof.js';
import { createSigningIdentity, fromBase64Url, toBase64Url } from '../../shared/vendor/reploid/artifacts/identity.js';

const originalLocalStorage = globalThis.localStorage;
const originalIndexedDb = globalThis.indexedDB;

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    clear: () => { map.clear(); }
  };
}

function createMemoryIndexedDb() {
  const stores = new Map();
  return {
    open() {
      const request = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: name => stores.has(name) },
          createObjectStore(name) { stores.set(name, new Map()); },
          transaction(name) {
            const store = stores.get(name) || new Map();
            return {
              objectStore: () => ({
                get(key) {
                  const req = {};
                  queueMicrotask(() => { req.result = store.get(key); req.onsuccess?.(); });
                  return req;
                },
                put(value, key) {
                  const req = {};
                  queueMicrotask(() => { store.set(key, structuredClone(value)); req.onsuccess?.(); });
                  return req;
                }
              })
            };
          },
          close() {}
        };
        request.result = db;
        request.onupgradeneeded?.();
        request.onsuccess?.();
      });
      return request;
    }
  };
}

afterEach(() => {
  resetAccountRootIdentityForTests();
  Object.defineProperty(globalThis, 'localStorage', { value: originalLocalStorage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'indexedDB', { value: originalIndexedDb, configurable: true, writable: true });
});

describe('account root identity & recovery bundles', () => {
  it('generates and persists an ECDSA P-256 root key in localStorage fallback and derives deterministic keyId/fingerprint', async () => {
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

    const first = await getAccountRootIdentity();
    expect(first.keyId).toMatch(/^key:[0-9a-f]{24}$/);
    expect(first.fingerprint).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);
    const derived = await deriveAccountKeyId(first.publicJwk);
    expect(derived.keyId).toBe(first.keyId);
    expect(derived.fingerprint).toBe(first.fingerprint);

    // Reloading after cache reset returns the exact same persisted root key.
    resetAccountRootIdentityForTests();
    const reloaded = await getAccountRootIdentity();
    expect(reloaded.keyId).toBe(first.keyId);
    expect(reloaded.fingerprint).toBe(first.fingerprint);
  });

  it('persists root identity in IndexedDB when available and survives cache reset', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: createMemoryIndexedDb(), configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });

    const first = await getAccountRootIdentity();
    resetAccountRootIdentityForTests();
    const reloaded = await getAccountRootIdentity();
    expect(reloaded.keyId).toBe(first.keyId);
    expect(reloaded.publicJwk).toEqual(first.publicJwk);
  });

  it('exports and imports portable recovery bundles across devices and rejects tampered bundles', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });

    const source = await getAccountRootIdentity();
    const bundle = await exportAccountKeyBundle({ now: 1700000000000 });
    expect(bundle).toMatchObject({
      schema: ACCOUNT_KEY_BUNDLE_SCHEMA,
      keyId: source.keyId,
      fingerprint: source.fingerprint,
      jwk: { kty: 'EC', crv: 'P-256' }
    });

    // Simulate a second device with fresh empty storage.
    resetAccountRootIdentityForTests();
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });
    const imported = await importAccountKeyBundle(JSON.stringify(bundle));
    expect(imported.keyId).toBe(source.keyId);
    expect(imported.fingerprint).toBe(source.fingerprint);

    resetAccountRootIdentityForTests();
    expect((await getAccountRootIdentity()).keyId).toBe(source.keyId);

    // Reject wrong schema, mismatched keyId/fingerprint, missing private d, and mismatched coordinates.
    await expect(importAccountKeyBundle({ ...bundle, schema: 'wrong' })).rejects.toThrow('schema');
    await expect(importAccountKeyBundle({ ...bundle, keyId: 'key:' + '0'.repeat(24) })).rejects.toThrow('keyId');
    await expect(importAccountKeyBundle({ ...bundle, fingerprint: '0000-0000' })).rejects.toThrow('fingerprint');
    const { d: _omitted, ...publicOnly } = bundle.jwk;
    await expect(importAccountKeyBundle({ ...bundle, jwk: publicOnly })).rejects.toThrow('private JWK');

    // Generate a second key and splice its private scalar onto the first key's public coordinates.
    const otherKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const otherPriv = await crypto.subtle.exportKey('jwk', otherKeys.privateKey);
    await expect(importAccountKeyBundle({
      schema: ACCOUNT_KEY_BUNDLE_SCHEMA,
      jwk: { kty: 'EC', crv: 'P-256', x: bundle.jwk.x, y: bundle.jwk.y, d: otherPriv.d }
    })).rejects.toThrow();
  });
});

describe('short-lived per-request account session proofs', () => {
  it('signs and verifies per-request proofs and enforces audience, method, path, lifetime, signature and replay bounds', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });

    const identity = await getAccountRootIdentity();
    const now = 1760000000000;
    const audience = 'https://reploid-ledger.reploid.workers.dev';
    const token = await createAccountSessionProof({
      audience,
      method: 'post',
      path: '/v1/fleet/account/',
      now
    });
    expect(token.length).toBeLessThanOrEqual(2048);

    const replayCache = new Map();
    const verified = await verifyAccountSessionProof(token, {
      audience: ['https://replo.id', audience],
      method: 'POST',
      path: '/v1/fleet/account',
      now: now + 1000,
      replayCache
    });
    expect(verified).toMatchObject({
      keyId: identity.keyId,
      fingerprint: identity.fingerprint,
      expiresAt: now + 30000
    });

    // Single-use nonce replay is rejected.
    await expect(verifyAccountSessionProof(token, {
      audience, method: 'POST', path: '/v1/fleet/account', now: now + 1500, replayCache
    })).rejects.toThrow('already used');

    // Audience, method, path, expiry and clock-skew mismatches are rejected.
    const fresh = await createAccountSessionProof({ audience, method: 'GET', path: '/v1/fleet/account', now });
    await expect(verifyAccountSessionProof(fresh, { audience: 'https://evil.example', method: 'GET', path: '/v1/fleet/account', now })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'POST', path: '/v1/fleet/account', now })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'GET', path: '/v1/fleet/statement', now })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'GET', path: '/v1/fleet/account', now: now + 30000 })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'GET', path: '/v1/fleet/account', now: now - 5001 })).rejects.toThrow();

    // Tampered payload or leaked private coordinate is rejected.
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(fresh)));
    expect(decoded.body.schema).toBe(ACCOUNT_SESSION_PROOF_SCHEMA);
    const tampered = toBase64Url(new TextEncoder().encode(JSON.stringify({
      ...decoded,
      body: { ...decoded.body, path: '/v1/fleet/statement' }
    })));
    await expect(verifyAccountSessionProof(tampered, { audience, method: 'GET', path: '/v1/fleet/statement', now })).rejects.toThrow('signature');

    // Oversized or non-base64url token is rejected.
    await expect(verifyAccountSessionProof('a'.repeat(2049), { audience, method: 'GET', path: '/v1/fleet/account', now })).rejects.toThrow();
    await expect(verifyAccountSessionProof('bad!token', { audience, method: 'GET', path: '/v1/fleet/account', now })).rejects.toThrow();

    // Expired entries are pruned from replayCache when a newer proof arrives.
    const later = now + 31000;
    const second = await createAccountSessionProof({ audience, method: 'GET', path: '/v1/fleet/account', now: later });
    await verifyAccountSessionProof(second, { audience, method: 'GET', path: '/v1/fleet/account', now: later, replayCache });
    expect(replayCache.size).toBe(1);
  });
});

describe('portable self-certifying computer grants', () => {
  it('signs and verifies computer grants and rejects tampered fields or mismatched identities', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });

    const account = await getAccountRootIdentity();
    const computer = await createSigningIdentity({ algorithm: 'Ed25519' });
    const otherComputer = await createSigningIdentity({ algorithm: 'Ed25519' });

    const grant = await createComputerGrant({
      accountIdentity: account,
      computerParticipantId: computer.peerId,
      computerName: 'Mac Studio',
      role: 'worker',
      epoch: 1,
      issuedAt: 1760000000000
    });
    expect(grant.schema).toBe(ACCOUNT_COMPUTER_GRANT_SCHEMA);

    const verified = await verifyComputerGrant(grant, {
      expectedAccountKeyId: account.keyId,
      expectedComputerId: computer.peerId
    });
    expect(verified).toMatchObject({
      accountKeyId: account.keyId,
      accountFingerprint: account.fingerprint,
      computerParticipantId: computer.peerId,
      computerName: 'Mac Studio',
      role: 'worker',
      epoch: 1
    });

    await expect(verifyComputerGrant(grant, { expectedAccountKeyId: 'key:' + 'f'.repeat(24) })).rejects.toThrow('account mismatch');
    await expect(verifyComputerGrant(grant, { expectedComputerId: otherComputer.peerId })).rejects.toThrow('participant mismatch');
    await expect(verifyComputerGrant({ ...grant, role: 'admin' })).rejects.toThrow('signature');
    await expect(verifyComputerGrant({ ...grant, epoch: 2 })).rejects.toThrow('signature');
    await expect(verifyComputerGrant({ ...grant, extra: true })).rejects.toThrow('Invalid computer grant');
  });
});
