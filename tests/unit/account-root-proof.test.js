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
  previewAccountKeyBundle,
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

function createMemoryIndexedDb({ failWrite = false, failRead = false, onBeforeWrite = null } = {}) {
  const stores = new Map();
  let rwChain = Promise.resolve();
  return {
    stores,
    open() {
      const request = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: name => stores.has(name) },
          createObjectStore(name) { stores.set(name, new Map()); },
          transaction(name, mode = 'readonly') {
            const store = stores.get(name) || new Map();
            let pending = 0;
            let settled = false;
            let releaseTx = () => {};
            const gate = mode === 'readwrite'
              ? (() => {
                const prev = rwChain;
                let done;
                rwChain = new Promise(resolve => { done = resolve; });
                releaseTx = done;
                return prev;
              })()
              : Promise.resolve();
            const finishTx = (callback) => {
              if (settled) return;
              settled = true;
              releaseTx();
              callback?.();
            };
            const scheduleComplete = () => {
              if (!settled && pending === 0) {
                queueMicrotask(() => { if (!settled && pending === 0) finishTx(() => tx.oncomplete?.()); });
              }
            };
            const tx = {
              error: null,
              abort() { finishTx(() => tx.onabort?.()); },
              objectStore: () => ({
                getKey(key) {
                  pending += 1;
                  const req = {};
                  gate.then(() => queueMicrotask(() => {
                    if (settled) return;
                    if (failRead) {
                      req.error = new Error('IndexedDB read fault');
                      finishTx(() => req.onerror?.());
                      return;
                    }
                    req.result = store.has(key) ? key : undefined;
                    req.onsuccess?.();
                    pending -= 1;
                    scheduleComplete();
                  }));
                  return req;
                },
                get(key) {
                  pending += 1;
                  const req = {};
                  gate.then(() => queueMicrotask(() => {
                    if (settled) return;
                    if (failRead) {
                      req.error = new Error('IndexedDB read fault');
                      finishTx(() => req.onerror?.());
                      return;
                    }
                    req.result = store.get(key);
                    req.onsuccess?.();
                    pending -= 1;
                    scheduleComplete();
                  }));
                  return req;
                },
                put(value, key) {
                  pending += 1;
                  const req = {};
                  gate.then(() => queueMicrotask(() => {
                    if (settled) return;
                    onBeforeWrite?.(store);
                    if (failWrite) {
                      tx.error = new Error('IndexedDB commit aborted');
                      finishTx(() => tx.onabort?.());
                      return;
                    }
                    store.set(key, structuredClone(value));
                    req.onsuccess?.();
                    pending -= 1;
                    scheduleComplete();
                  }));
                  return req;
                }
              })
            };
            return tx;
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

    resetAccountRootIdentityForTests();
    const reloaded = await getAccountRootIdentity();
    expect(reloaded.keyId).toBe(first.keyId);
    expect(reloaded.fingerprint).toBe(first.fingerprint);
  });

  it('persists root identity in IndexedDB awaiting transaction commit and fails visibly on storage or corruption errors', async () => {
    const idb = createMemoryIndexedDb();
    Object.defineProperty(globalThis, 'indexedDB', { value: idb, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });

    const first = await getAccountRootIdentity();
    resetAccountRootIdentityForTests();
    const reloaded = await getAccountRootIdentity();
    expect(reloaded.keyId).toBe(first.keyId);
    expect(reloaded.publicJwk).toEqual(first.publicJwk);

    // Corrupting the stored record—including falsy values and stored undefined—must fail visibly instead of silently regenerating a new identity.
    for (const corrupt of [{ broken: true }, false, 0, '', null, undefined]) {
      idb.stores.get('accountKeys').set('account-root-v1', corrupt);
      resetAccountRootIdentityForTests();
      await expect(getAccountRootIdentity()).rejects.toThrow('unreadable');
    }

    // Restoring with expectedCurrentKeyId=null and allowOverwriteUnknown=true recovers from a corrupt stored record.
    const backup = await (async () => {
      Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
      Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });
      resetAccountRootIdentityForTests();
      return exportAccountKeyBundle({ now: 1700000000000 });
    })();
    Object.defineProperty(globalThis, 'indexedDB', { value: idb, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
    resetAccountRootIdentityForTests();
    await expect(importAccountKeyBundle(backup, { expectedCurrentKeyId: null, allowOverwriteUnknown: false })).rejects.toThrow('unreadable');
    const recovered = await importAccountKeyBundle(backup, { expectedCurrentKeyId: null, allowOverwriteUnknown: true });
    expect(recovered.keyId).toBe(backup.keyId);

    // Damaged records (mismatched publicJwk or mismatched scalar d) fail load AND recover with allowOverwriteUnknown=true.
    const validRecord = idb.stores.get('accountKeys').get('account-root-v1');
    const otherKey = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const [otherPub, otherPriv] = await Promise.all([
      crypto.subtle.exportKey('jwk', otherKey.publicKey),
      crypto.subtle.exportKey('jwk', otherKey.privateKey)
    ]);
    for (const damaged of [
      { ...validRecord, publicJwk: { kty: 'EC', crv: 'P-256', x: otherPub.x, y: otherPub.y } },
      { ...validRecord, privateJwk: { ...validRecord.privateJwk, d: otherPriv.d } }
    ]) {
      idb.stores.get('accountKeys').set('account-root-v1', damaged);
      resetAccountRootIdentityForTests();
      await expect(getAccountRootIdentity()).rejects.toThrow();
      const fixed = await importAccountKeyBundle(backup, { expectedCurrentKeyId: null, allowOverwriteUnknown: true });
      expect(fixed.keyId).toBe(backup.keyId);
    }

    // Tampered stored keyId metadata cannot spoof expectedCurrentKeyId when the actual stored key derives another ID.
    idb.stores.get('accountKeys').set('account-root-v1', { ...validRecord, keyId: 'key:' + 'f'.repeat(24) });
    resetAccountRootIdentityForTests();
    await expect(importAccountKeyBundle(backup, { expectedCurrentKeyId: 'key:' + 'f'.repeat(24) })).rejects.toThrow('another tab');

    // Rejects import when expectedCurrentKeyId no longer matches the persisted key (cross-tab swap).
    idb.stores.get('accountKeys').set('account-root-v1', validRecord);
    await expect(importAccountKeyBundle(backup, { expectedCurrentKeyId: 'key:' + '0'.repeat(24) })).rejects.toThrow('another tab');

    // Aborted IndexedDB write transactions fail visibly instead of succeeding silently.
    Object.defineProperty(globalThis, 'indexedDB', { value: createMemoryIndexedDb({ failWrite: true }), configurable: true, writable: true });
    resetAccountRootIdentityForTests();
    await expect(getAccountRootIdentity()).rejects.toThrow('aborted');

    // Denied localStorage access surfaces visibly when IndexedDB is unavailable.
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('SecurityError'); }
    });
    resetAccountRootIdentityForTests();
    await expect(getAccountRootIdentity()).rejects.toThrow('localStorage access failed');
  });

  it('uses an atomic single-transaction IDB check-and-put so a concurrent tab never overwrites an existing root key', async () => {
    const idb = createMemoryIndexedDb();
    Object.defineProperty(globalThis, 'indexedDB', { value: idb, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });

    // Pre-generate tab A's record and inject it right before tab B opens its readwrite transaction.
    const tabAKey = await getAccountRootIdentity();
    const savedByTabA = idb.stores.get('accountKeys').get('account-root-v1');
    idb.stores.get('accountKeys').delete('account-root-v1');

    let reads = 0;
    const racingIdb = {
      open() {
        const req = idb.open();
        const origSuccess = () => req.onsuccess?.();
        queueMicrotask(() => {
          const origTx = req.result.transaction.bind(req.result);
          req.result.transaction = (name, mode) => {
            reads += 1;
            // First readonly check sees empty; right before the atomic readwrite put, tab A writes its record.
            if (mode === 'readwrite' && reads >= 2) {
              idb.stores.get('accountKeys').set('account-root-v1', savedByTabA);
            }
            return origTx(name, mode);
          };
          origSuccess();
        });
        return req;
      }
    };
    Object.defineProperty(globalThis, 'indexedDB', { value: racingIdb, configurable: true, writable: true });
    resetAccountRootIdentityForTests();
    const tabBKey = await getAccountRootIdentity();
    expect(tabBKey.keyId).toBe(tabAKey.keyId);
  });

  it('atomically rejects a competing lockless IDB restore with stale expectedCurrentKeyId and serializes concurrent localStorage init', async () => {
    // Generate three distinct valid bundles off-IDB first.
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    const makeBundle = async () => {
      Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });
      resetAccountRootIdentityForTests();
      return exportAccountKeyBundle({ now: 1700000000000 });
    };
    const [b1, b2] = [await makeBundle(), await makeBundle()];

    const idb = createMemoryIndexedDb();
    Object.defineProperty(globalThis, 'indexedDB', { value: idb, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, configurable: true, writable: true });
    resetAccountRootIdentityForTests();
    const original = await getAccountRootIdentity();

    const outcomes = await Promise.allSettled([
      importAccountKeyBundle(b1, { expectedCurrentKeyId: original.keyId }),
      importAccountKeyBundle(b2, { expectedCurrentKeyId: original.keyId })
    ]);
    expect(outcomes.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find(item => item.status === 'rejected');
    expect(rejected?.reason?.message).toContain('another tab');

    // Transient IndexedDB pre-read error MUST fail closed even with allowOverwriteUnknown=true (never overwrite healthy root).
    let failFirstRead = true;
    const flakyIdb = {
      open() {
        const req = idb.open();
        const origSuccess = () => req.onsuccess?.();
        queueMicrotask(() => {
          const origTx = req.result.transaction.bind(req.result);
          req.result.transaction = (name, mode) => {
            if (mode === 'readonly' && failFirstRead) {
              failFirstRead = false;
              const badTx = { error: new Error('transient read fault'), objectStore: () => ({ getKey: () => ({}), get: () => ({}) }) };
              queueMicrotask(() => badTx.onabort?.());
              return badTx;
            }
            return origTx(name, mode);
          };
          origSuccess();
        });
        return req;
      }
    };
    Object.defineProperty(globalThis, 'indexedDB', { value: flakyIdb, configurable: true, writable: true });
    await expect(importAccountKeyBundle(b2, { expectedCurrentKeyId: null, allowOverwriteUnknown: true })).rejects.toThrow('transient read fault');

    // Empty IndexedDB + malformed fallback JSON: two competing lockless restores with allowOverwriteUnknown=true cannot both succeed.
    const emptyIdb = createMemoryIndexedDb();
    const corruptFallback = createMemoryStorage();
    corruptFallback.setItem('REPLOID_POOL_ACCOUNT_ROOT_KEY_V1', '{not-json');
    Object.defineProperty(globalThis, 'indexedDB', { value: emptyIdb, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: corruptFallback, configurable: true, writable: true });
    const fallbackRace = await Promise.allSettled([
      importAccountKeyBundle(b1, { expectedCurrentKeyId: null, allowOverwriteUnknown: true }),
      importAccountKeyBundle(b2, { expectedCurrentKeyId: null, allowOverwriteUnknown: true })
    ]);
    expect(fallbackRace.filter(item => item.status === 'fulfilled')).toHaveLength(1);
    expect(fallbackRace.find(item => item.status === 'rejected')?.reason?.message).toContain('another tab');

    // Concurrent localStorage initialization without Web Locks produces one identical root.
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });
    resetAccountRootIdentityForTests();
    const p1 = getAccountRootIdentity();
    resetAccountRootIdentityForTests();
    const p2 = getAccountRootIdentity();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.keyId).toBe(r2.keyId);
  });

  it('exports, previews, and imports portable recovery bundles across devices and rejects tampered or non-canonical JWKs', async () => {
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

    // Simulate a second device with fresh empty storage: preview does not persist before import.
    resetAccountRootIdentityForTests();
    const freshStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: freshStorage, configurable: true, writable: true });
    const preview = await previewAccountKeyBundle(JSON.stringify(bundle));
    expect(preview).toEqual({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId: source.keyId, fingerprint: source.fingerprint });
    expect(freshStorage.getItem('REPLOID_POOL_ACCOUNT_ROOT_KEY_V1')).toBeNull();

    const imported = await importAccountKeyBundle(JSON.stringify(bundle));
    expect(imported.keyId).toBe(source.keyId);
    expect(imported.fingerprint).toBe(source.fingerprint);

    resetAccountRootIdentityForTests();
    expect((await getAccountRootIdentity()).keyId).toBe(source.keyId);

    // Reject wrong schema, mismatched keyId/fingerprint, missing private d, non-32-byte coordinates, and spliced scalar.
    await expect(importAccountKeyBundle({ ...bundle, schema: 'wrong' })).rejects.toThrow('schema');
    await expect(importAccountKeyBundle({ ...bundle, keyId: 'key:' + '0'.repeat(24) })).rejects.toThrow('keyId');
    await expect(importAccountKeyBundle({ ...bundle, fingerprint: '0000-0000' })).rejects.toThrow('fingerprint');
    const { d: _omitted, ...publicOnly } = bundle.jwk;
    await expect(importAccountKeyBundle({ ...bundle, jwk: publicOnly })).rejects.toThrow('private JWK');
    await expect(deriveAccountKeyId({ kty: 'EC', crv: 'P-256', x: toBase64Url(new Uint8Array(31)), y: bundle.jwk.y })).rejects.toThrow('canonical 32-byte');

    const otherKeys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const otherPriv = await crypto.subtle.exportKey('jwk', otherKeys.privateKey);
    await expect(importAccountKeyBundle({
      schema: ACCOUNT_KEY_BUNDLE_SCHEMA,
      jwk: { kty: 'EC', crv: 'P-256', x: bundle.jwk.x, y: bundle.jwk.y, d: otherPriv.d }
    })).rejects.toThrow();
  });
});

describe('short-lived per-request account session proofs', () => {
  it('signs and verifies per-request proofs and enforces audience, method, path, bodySha256, lifetime, nonce type, signature and replay bounds', async () => {
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: createMemoryStorage(), configurable: true, writable: true });

    const identity = await getAccountRootIdentity();
    const now = 1760000000000;
    const audience = 'https://reploid-ledger.reploid.workers.dev';
    const requestBody = JSON.stringify({ participantId: 'peer:111111111111111111111111' });
    const token = await createAccountSessionProof({
      audience,
      method: 'post',
      path: '/v1/fleet/computers/revoke/',
      body: requestBody,
      now
    });
    expect(token.length).toBeLessThanOrEqual(2048);

    // Omitting replayCache, replayStore and allowStateless (or passing non-boolean truthy "false") fails closed.
    await expect(verifyAccountSessionProof(token, {
      audience, method: 'POST', path: '/v1/fleet/computers/revoke', body: requestBody, now: now + 500
    })).rejects.toThrow('Replay protection');
    await expect(verifyAccountSessionProof(token, {
      audience, method: 'POST', path: '/v1/fleet/computers/revoke', body: requestBody, now: now + 500, allowStateless: 'false'
    })).rejects.toThrow('Replay protection');
    // Asynchronous replayStore returning false is awaited and rejected rather than treated as truthy.
    await expect(verifyAccountSessionProof(token, {
      audience, method: 'POST', path: '/v1/fleet/computers/revoke', body: requestBody, now: now + 500,
      replayStore: { consume: async () => false }
    })).rejects.toThrow('already used');

    // Proof bound to requestBody must be rejected if reused with a different JSON payload.
    await expect(verifyAccountSessionProof(token, {
      audience,
      method: 'POST',
      path: '/v1/fleet/computers/revoke',
      body: JSON.stringify({ participantId: 'peer:222222222222222222222222' }),
      now: now + 500,
      allowStateless: true
    })).rejects.toThrow();

    const replayCache = new Map();
    const verified = await verifyAccountSessionProof(token, {
      audience: ['https://replo.id', audience],
      method: 'POST',
      path: '/v1/fleet/computers/revoke',
      body: requestBody,
      now: () => now + 1000,
      replayCache
    });
    expect(verified).toMatchObject({
      keyId: identity.keyId,
      fingerprint: identity.fingerprint,
      audience,
      expiresAt: now + 30000
    });

    // Single-use nonce replay is rejected.
    await expect(verifyAccountSessionProof(token, {
      audience, method: 'POST', path: '/v1/fleet/computers/revoke', body: requestBody, now: () => now + 1500, replayCache
    })).rejects.toThrow('already used');

    // Clock advancing past expiry during async verification is rejected at atomic replay consumption.
    const freshExpiring = await createAccountSessionProof({ audience, method: 'GET', path: '/v1/fleet/account', now });
    let tick = now + 29999;
    await expect(verifyAccountSessionProof(freshExpiring, {
      audience,
      method: 'GET',
      path: '/v1/fleet/account',
      now: () => { const current = tick; tick = now + 30001; return current; },
      replayCache
    })).rejects.toThrow('expired');

    // Audience, method, path, expiry and clock-skew mismatches are rejected.
    const fresh = await createAccountSessionProof({ audience, method: 'GET', path: '/v1/fleet/account', now });
    await expect(verifyAccountSessionProof(fresh, { audience: 'https://evil.example', method: 'GET', path: '/v1/fleet/account', now, allowStateless: true })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'POST', path: '/v1/fleet/account', now, allowStateless: true })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'GET', path: '/v1/fleet/statement', now, allowStateless: true })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'GET', path: '/v1/fleet/account', now: now + 30000, allowStateless: true })).rejects.toThrow();
    await expect(verifyAccountSessionProof(fresh, { audience, method: 'GET', path: '/v1/fleet/account', now: now - 5001, allowStateless: true })).rejects.toThrow();

    // Properly signed non-string nonce representation (array coercion bypass) is rejected by claims validation before signature verification.
    const decoded = JSON.parse(new TextDecoder().decode(fromBase64Url(fresh)));
    expect(decoded.body.schema).toBe(ACCOUNT_SESSION_PROOF_SCHEMA);
    const arrayNonceClaims = { ...decoded.body, nonce: [decoded.body.nonce] };
    const canonicalArrayClaims = JSON.stringify(Object.fromEntries(Object.keys(arrayNonceClaims).sort().map(k => [k, arrayNonceClaims[k]])));
    const validArraySig = toBase64Url(new Uint8Array(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, identity.keyPair.privateKey, new TextEncoder().encode(canonicalArrayClaims)
    )));
    const arrayNonceToken = toBase64Url(new TextEncoder().encode(JSON.stringify({
      body: arrayNonceClaims,
      publicJwk: decoded.publicJwk,
      signature: validArraySig
    })));
    await expect(verifyAccountSessionProof(arrayNonceToken, { audience, method: 'GET', path: '/v1/fleet/account', now, allowStateless: true }))
      .rejects.toThrow('Invalid account session proof');

    // Tampered path is rejected.
    const tampered = toBase64Url(new TextEncoder().encode(JSON.stringify({
      ...decoded,
      body: { ...decoded.body, path: '/v1/fleet/statement' }
    })));
    await expect(verifyAccountSessionProof(tampered, { audience, method: 'GET', path: '/v1/fleet/statement', now, allowStateless: true })).rejects.toThrow('signature');

    // Oversized or non-base64url token is rejected.
    await expect(verifyAccountSessionProof('a'.repeat(2049), { audience, method: 'GET', path: '/v1/fleet/account', now, allowStateless: true })).rejects.toThrow();
    await expect(verifyAccountSessionProof('bad!token', { audience, method: 'GET', path: '/v1/fleet/account', now, allowStateless: true })).rejects.toThrow();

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
