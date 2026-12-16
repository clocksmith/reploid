/**
 * Decentralized ECDSA P-256 account root identity, portable recovery bundles,
 * short-lived per-request session proofs (`Authorization: Reploid <token>`) with
 * request-body SHA-256 binding and replay defense, and self-certifying computer grants.
 * Works standalone in browsers and Node 22+ with zero vendor deep imports.
 */

export const ACCOUNT_KEY_BUNDLE_SCHEMA = 'reploid.account-key/v1';
export const ACCOUNT_SESSION_PROOF_SCHEMA = 'reploid.fleet-session-proof/v1';
export const ACCOUNT_COMPUTER_GRANT_SCHEMA = 'reploid.account-computer-grant/v1';

const DB_NAME = 'reploid-pool-account-root';
const DB_VERSION = 1;
const DB_STORE = 'accountKeys';
const DB_KEY = 'account-root-v1';
const LOCK_NAME = 'reploid-account-root-key-v1';
const STORAGE_FALLBACK_KEY = 'REPLOID_POOL_ACCOUNT_ROOT_KEY_V1';

const SESSION_MAX_AGE_MS = 30000;
const SESSION_CLOCK_SKEW_MS = 5000;
const MAX_TOKEN_LENGTH = 2048;
export const MAX_REPLAY_ENTRIES = 50000;
const P256_COORD_BYTES = 32;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const HEX64_PATTERN = /^[0-9a-f]{64}$/;
const PARTICIPANT_ID_PATTERN = /^peer:[0-9a-f]{24}$/;
const NONCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const METHOD_PATTERN = /^[A-Z]{2,16}$/;
const EC_ALGO = Object.freeze({ name: 'ECDSA', namedCurve: 'P-256' });
const SIGN_ALGO = Object.freeze({ name: 'ECDSA', hash: 'SHA-256' });
const GRANT_KEYS = Object.freeze([
  'schema', 'accountKeyId', 'accountPublicJwk', 'computerParticipantId',
  'computerName', 'role', 'epoch', 'issuedAt', 'signature'
]);
const SESSION_KEYS = Object.freeze([
  'schema', 'audience', 'method', 'path', 'bodySha256', 'keyId', 'nonce', 'issuedAt', 'expiresAt'
]);

const encode = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });
const identityCache = new WeakMap();

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isParticipantId = value => typeof value === 'string' && PARTICIPANT_ID_PATTERN.test(value);
const readClock = now => (typeof now === 'function' ? now() : now);

const resolveCrypto = cryptoApi => {
  const api = cryptoApi || globalThis.crypto;
  if (!api?.subtle || typeof api.randomUUID !== 'function') {
    throw new Error('WebCrypto is required for account root proofs');
  }
  return api;
};

function readLocalStorageHandle() {
  try {
    return globalThis.localStorage ?? null;
  } catch (cause) {
    throw new Error(`Browser localStorage access failed: ${cause?.message || 'denied'}`);
  }
}

function toBase64Url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value) {
  if (typeof value !== 'string' || !value.length || !BASE64URL_PATTERN.test(value) || value.length % 4 === 1) {
    throw new Error('Invalid base64url encoding');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isCanonicalBase64Url(value, expectedBytes = null) {
  if (typeof value !== 'string' || !value.length || !BASE64URL_PATTERN.test(value)) return false;
  try {
    const bytes = fromBase64Url(value);
    if (expectedBytes !== null && bytes.length !== expectedBytes) return false;
    return toBase64Url(bytes) === value;
  } catch { return false; }
}

function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => (item === undefined ? 'null' : canonicalize(item))).join(',')}]`;
  const entries = Object.keys(value)
    .filter(key => value[key] !== undefined)
    .sort()
    .map(key => `${JSON.stringify(key)}:${canonicalize(value[key])}`);
  return `{${entries.join(',')}}`;
}

async function sha256HexBytes(bytes, cryptoApi) {
  const digest = await resolveCrypto(cryptoApi).subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function sha256BodyHex(body = '', cryptoApi = globalThis.crypto) {
  if (body instanceof Uint8Array) return sha256HexBytes(body, cryptoApi);
  if (typeof body === 'string') return sha256HexBytes(encode.encode(body), cryptoApi);
  if (body === null || body === undefined) return sha256HexBytes(new Uint8Array(0), cryptoApi);
  throw new Error('Request body digest requires UTF-8 string or Uint8Array');
}

const normalizePublicEcJwk = jwk => {
  if (!isPlainObject(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256'
    || !isCanonicalBase64Url(jwk.x, P256_COORD_BYTES)
    || !isCanonicalBase64Url(jwk.y, P256_COORD_BYTES)
    || jwk.d !== undefined) {
    throw new Error('Account proof requires a canonical 32-byte EC P-256 public JWK');
  }
  return Object.freeze({ crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y });
};

const normalizePrivateEcJwk = jwk => {
  if (!isPlainObject(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256'
    || !isCanonicalBase64Url(jwk.x, P256_COORD_BYTES)
    || !isCanonicalBase64Url(jwk.y, P256_COORD_BYTES)
    || !isCanonicalBase64Url(jwk.d, P256_COORD_BYTES)) {
    throw new Error('Account key bundle requires a canonical 32-byte EC P-256 private JWK');
  }
  return Object.freeze({ crv: 'P-256', d: jwk.d, kty: 'EC', x: jwk.x, y: jwk.y });
};

export async function deriveAccountKeyId(publicJwk, cryptoApi = globalThis.crypto) {
  const clean = normalizePublicEcJwk(publicJwk);
  const digest = await sha256HexBytes(encode.encode(canonicalize(clean)), cryptoApi);
  const hex24 = digest.slice(0, 24);
  return {
    keyId: `key:${hex24}`,
    fingerprint: `${hex24.slice(0, 4).toUpperCase()}-${hex24.slice(4, 8).toUpperCase()}`,
    publicJwk: clean
  };
}

const normalizeAudience = value => {
  const url = new URL(String(value || ''));
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) {
    throw new Error('Account session proof requires an HTTPS or loopback audience');
  }
  return url.origin;
};

const normalizeAllowedAudiences = audience => {
  let list = [audience];
  if (audience instanceof Set) list = [...audience];
  else if (Array.isArray(audience)) list = audience;
  const allowed = new Set(list.filter(Boolean).map(normalizeAudience));
  if (!allowed.size) throw new Error('Account session proof requires at least one allowed audience');
  return allowed;
};

const normalizeMethod = value => {
  const method = String(value || '').trim().toUpperCase();
  if (!METHOD_PATTERN.test(method)) throw new Error('Account session proof requires a valid HTTP method');
  return method;
};

const normalizePath = value => {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('?') || value.includes('#')) {
    throw new Error('Account session proof requires a normalized path without query or fragment');
  }
  return value.replace(/\/+$/, '') || '/';
};

let localKeyLock = Promise.resolve();

const withAccountKeyLock = async operation => {
  const run = async () => {
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request === 'function') return locks.request(LOCK_NAME, operation);
    return operation();
  };
  const next = localKeyLock.then(run, run);
  localKeyLock = next.catch(() => { /* Keep in-process account-key lock chain alive after errors. */ });
  return next;
};

const UNDEFINED_RECORD_SENTINEL = '__REPLOID_UNDEFINED_RECORD__';

function snapshotStoredValue(found, value) {
  if (!found) return null;
  if (value === undefined) return UNDEFINED_RECORD_SENTINEL;
  try { return canonicalize(value); } catch { return Symbol('unserializable'); }
}

async function prepareExpectedReplaceGuard({ expectedCurrentKeyId, allowOverwriteUnknown, cryptoApi }) {
  if (expectedCurrentKeyId === undefined) return { enabled: false };
  const pre = await readExistingStoredEntry({ allowCorruptFallback: true });
  if (pre.corruptFallbackRaw !== undefined) {
    if (allowOverwriteUnknown !== true) {
      throw new Error('Stored account key record is unreadable; restore a backup key instead of overwriting it');
    }
    return { enabled: true, mode: 'corrupt-fallback', expectedFallbackRaw: pre.corruptFallbackRaw };
  }
  if (!pre.found) return { enabled: true, mode: 'absent' };
  const snapshot = snapshotStoredValue(true, pre.record);
  try {
    const hydrated = await hydrateIdentity(pre.record, cryptoApi);
    if (expectedCurrentKeyId === null || hydrated.keyId !== expectedCurrentKeyId) {
      throw new Error('Active account key changed in another tab; review and confirm again.');
    }
    return { enabled: true, mode: 'verified', snapshot };
  } catch (cause) {
    if (cause?.message?.includes('another tab')) throw cause;
    if (allowOverwriteUnknown !== true) throw cause;
    return { enabled: true, mode: 'corrupt', snapshot };
  }
}

function evaluateAtomicReplace({ found, current, guard }) {
  if (!guard?.enabled) return null;
  if (guard.mode === 'absent' || guard.mode === 'corrupt-fallback') {
    return found ? new Error('Active account key changed in another tab; review and confirm again.') : null;
  }
  const currentSnapshot = snapshotStoredValue(found, current);
  if (guard.mode === 'verified' || guard.mode === 'corrupt') {
    return currentSnapshot === guard.snapshot
      ? null
      : new Error('Active account key changed in another tab; review and confirm again.');
  }
  return null;
}

function readIdbEntryInTx(store, onLoaded, onError) {
  let hasKey = null;
  let hasValue = false;
  let value;
  const finish = () => { if (hasKey !== null && hasValue) onLoaded(hasKey, value); };
  if (typeof store.getKey === 'function') {
    const keyReq = store.getKey(DB_KEY);
    keyReq.onerror = () => onError(keyReq.error || new Error('Account key IndexedDB read failed'));
    keyReq.onsuccess = () => { hasKey = keyReq.result !== undefined; finish(); };
  }
  const valReq = store.get(DB_KEY);
  valReq.onerror = () => onError(valReq.error || new Error('Account key IndexedDB read failed'));
  valReq.onsuccess = () => {
    value = valReq.result;
    if (typeof store.getKey !== 'function') hasKey = value !== undefined;
    hasValue = true;
    finish();
  };
}

const openAccountDb = () => new Promise((resolve, reject) => {
  if (!globalThis.indexedDB) { resolve(null); return; }
  const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE);
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('Account key IndexedDB open failed'));
});

async function readIdbRecord() {
  const db = await openAccountDb();
  if (!db) return { supported: false, found: false, record: undefined };
  try {
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readonly');
      let found = false;
      let record;
      readIdbEntryInTx(tx.objectStore(DB_STORE), (exists, val) => { found = exists; record = val; }, reject);
      tx.oncomplete = () => resolve({ found, record });
      tx.onerror = () => reject(tx.error || new Error('Account key IndexedDB read transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('Account key IndexedDB read transaction aborted'));
    });
    return { supported: true, ...result };
  } finally { db.close(); }
}

async function putIdbRecordAtomic(candidate, { onlyIfAbsent = false, guard = null } = {}) {
  const db = await openAccountDb();
  if (!db) return { supported: false, record: candidate };
  try {
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(DB_STORE, 'readwrite');
      const store = tx.objectStore(DB_STORE);
      let finalRecord = candidate;
      let rejected = false;
      const fail = err => { if (!rejected) { rejected = true; try { tx.abort?.(); } catch { /* ignore abort failure */ } reject(err); } };
      const write = () => {
        const putReq = store.put(candidate, DB_KEY);
        putReq.onerror = () => fail(putReq.error || new Error('Account key IndexedDB write failed'));
      };
      if (onlyIfAbsent || guard?.enabled) {
        readIdbEntryInTx(store, (found, current) => {
          if (onlyIfAbsent && found) { finalRecord = current; return; }
          const mismatch = evaluateAtomicReplace({ found, current, guard });
          if (mismatch) { fail(mismatch); return; }
          write();
        }, fail);
      } else {
        write();
      }
      tx.oncomplete = () => { if (!rejected) resolve(finalRecord); };
      tx.onerror = () => fail(tx.error || new Error('Account key IndexedDB commit failed'));
      tx.onabort = () => fail(tx.error || new Error('Account key IndexedDB commit aborted'));
    });
    return { supported: true, record };
  } finally { db.close(); }
}

function readFallbackRecord({ allowCorrupt = false } = {}) {
  const storage = readLocalStorageHandle();
  if (!storage) return { supported: false, found: false, record: undefined };
  const raw = storage.getItem(STORAGE_FALLBACK_KEY);
  if (raw === null) return { supported: true, found: false, record: undefined };
  try {
    return { supported: true, found: true, record: JSON.parse(raw), raw };
  } catch {
    if (allowCorrupt) return { supported: true, found: true, record: undefined, corruptRaw: raw };
    throw new Error('Stored account key record is unreadable; restore a backup key instead of overwriting it');
  }
}

function clearFallbackRecord() {
  try { globalThis.localStorage?.removeItem?.(STORAGE_FALLBACK_KEY); } catch { /* ignore fallback cleanup errors */ }
}

function writeFallbackRecord(record) {
  const storage = readLocalStorageHandle();
  if (!storage) {
    if (typeof globalThis.window !== 'undefined') {
      throw new Error('Browser storage is unavailable for saving the account key');
    }
    return;
  }
  storage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(record));
}

async function importAndVerifyKeyPair(privateJwk, cryptoApi) {
  const cleanPrivate = normalizePrivateEcJwk(privateJwk);
  const cleanPublic = normalizePublicEcJwk({ kty: 'EC', crv: 'P-256', x: cleanPrivate.x, y: cleanPrivate.y });
  const [privateKey, publicKey] = await Promise.all([
    cryptoApi.subtle.importKey('jwk', cleanPrivate, EC_ALGO, true, ['sign']),
    cryptoApi.subtle.importKey('jwk', cleanPublic, EC_ALGO, true, ['verify'])
  ]);
  const probe = encode.encode('reploid.account-key-probe/v1');
  const sig = await cryptoApi.subtle.sign(SIGN_ALGO, privateKey, probe);
  const valid = await cryptoApi.subtle.verify(SIGN_ALGO, publicKey, sig, probe);
  if (!valid) throw new Error('Account key pair failed sign/verify check');
  return { privateJwk: cleanPrivate, publicJwk: cleanPublic, keyPair: Object.freeze({ privateKey, publicKey }) };
}

async function hydrateIdentity(record, cryptoApi) {
  if (!isPlainObject(record) || !record.privateJwk) {
    throw new Error('Stored account key record is unreadable; restore a backup key instead of overwriting it');
  }
  const imported = await importAndVerifyKeyPair(record.privateJwk, cryptoApi);
  if (record.publicJwk !== undefined) {
    const storedPublic = normalizePublicEcJwk(record.publicJwk);
    if (storedPublic.x !== imported.publicJwk.x || storedPublic.y !== imported.publicJwk.y) {
      throw new Error('Stored account public JWK does not match private JWK');
    }
  }
  const { keyId, fingerprint } = await deriveAccountKeyId(imported.publicJwk, cryptoApi);
  return Object.freeze({
    keyId,
    fingerprint,
    publicJwk: imported.publicJwk,
    privateJwk: imported.privateJwk,
    keyPair: imported.keyPair,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString()
  });
}

async function readExistingStoredEntry({ allowCorruptFallback = false } = {}) {
  const idb = await readIdbRecord();
  if (idb.supported) {
    if (idb.found) return { found: true, record: idb.record };
    const fallback = readFallbackRecord({ allowCorrupt: allowCorruptFallback });
    if (fallback.corruptRaw !== undefined) return { found: true, record: undefined, corruptFallbackRaw: fallback.corruptRaw };
    if (fallback.found) {
      const migrated = await putIdbRecordAtomic(fallback.record, { onlyIfAbsent: true });
      clearFallbackRecord();
      return { found: true, record: migrated.record };
    }
    return { found: false, record: undefined };
  }
  const fallback = readFallbackRecord({ allowCorrupt: allowCorruptFallback });
  if (fallback.corruptRaw !== undefined) return { found: true, record: undefined, corruptFallbackRaw: fallback.corruptRaw };
  return { found: fallback.found, record: fallback.record };
}

async function generateCandidateRecord(cryptoApi) {
  const keyPair = await cryptoApi.subtle.generateKey(EC_ALGO, true, ['sign', 'verify']);
  const [rawPub, rawPriv] = await Promise.all([
    cryptoApi.subtle.exportKey('jwk', keyPair.publicKey),
    cryptoApi.subtle.exportKey('jwk', keyPair.privateKey)
  ]);
  const publicJwk = normalizePublicEcJwk({ kty: rawPub.kty, crv: rawPub.crv, x: rawPub.x, y: rawPub.y });
  const { keyId } = await deriveAccountKeyId(publicJwk, cryptoApi);
  return {
    keyId,
    publicJwk,
    privateJwk: normalizePrivateEcJwk(rawPriv),
    createdAt: new Date().toISOString()
  };
}

async function loadStoredIdentity(cryptoApi) {
  return withAccountKeyLock(async () => {
    const existing = await readExistingStoredEntry();
    if (existing.found) return hydrateIdentity(existing.record, cryptoApi);
    const candidate = await generateCandidateRecord(cryptoApi);
    if (globalThis.indexedDB) {
      // Single readwrite transaction atomically wins or yields to any racing tab even without Web Locks.
      const saved = await putIdbRecordAtomic(candidate, { onlyIfAbsent: true });
      clearFallbackRecord();
      return hydrateIdentity(saved.record, cryptoApi);
    }
    const latestFallback = readFallbackRecord();
    if (latestFallback.found) return hydrateIdentity(latestFallback.record, cryptoApi);
    writeFallbackRecord(candidate);
    return hydrateIdentity(candidate, cryptoApi);
  });
}

export async function getAccountRootIdentity({ cryptoApi = globalThis.crypto } = {}) {
  const api = resolveCrypto(cryptoApi);
  if (!identityCache.has(api)) {
    const pending = loadStoredIdentity(api).catch(error => {
      identityCache.delete(api);
      throw error;
    });
    identityCache.set(api, pending);
  }
  return identityCache.get(api);
}

export function resetAccountRootIdentityForTests({ cryptoApi = globalThis.crypto } = {}) {
  if (cryptoApi) identityCache.delete(cryptoApi);
}

async function parseAndValidateKeyBundle(raw, cryptoApi) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!isPlainObject(parsed) || parsed.schema !== ACCOUNT_KEY_BUNDLE_SCHEMA) {
    throw new Error(`Account key bundle must use schema ${ACCOUNT_KEY_BUNDLE_SCHEMA}`);
  }
  const imported = await importAndVerifyKeyPair(parsed.jwk, cryptoApi);
  const { keyId, fingerprint } = await deriveAccountKeyId(imported.publicJwk, cryptoApi);
  if (parsed.keyId !== undefined && parsed.keyId !== keyId) {
    throw new Error('Account key bundle keyId does not match public key');
  }
  if (parsed.fingerprint !== undefined && parsed.fingerprint !== fingerprint) {
    throw new Error('Account key bundle fingerprint does not match public key');
  }
  return { imported, keyId, fingerprint };
}

export async function previewAccountKeyBundle(raw, { cryptoApi = globalThis.crypto } = {}) {
  const api = resolveCrypto(cryptoApi);
  const { keyId, fingerprint } = await parseAndValidateKeyBundle(raw, api);
  return Object.freeze({ schema: ACCOUNT_KEY_BUNDLE_SCHEMA, keyId, fingerprint });
}

export async function exportAccountKeyBundle({
  getAccountIdentity = getAccountRootIdentity,
  now = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  const identity = await getAccountIdentity({ cryptoApi: api });
  const rawPrivate = identity?.privateJwk
    ?? (identity?.keyPair?.privateKey ? await api.subtle.exportKey('jwk', identity.keyPair.privateKey) : null);
  const jwk = normalizePrivateEcJwk(rawPrivate);
  const { keyId, fingerprint } = await deriveAccountKeyId({ kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, api);
  return Object.freeze({
    schema: ACCOUNT_KEY_BUNDLE_SCHEMA,
    keyId,
    fingerprint,
    jwk,
    exportedAt: new Date(readClock(now)).toISOString()
  });
}

function writeFallbackChecked(record, { guard }) {
  if (guard?.enabled) {
    const fallback = readFallbackRecord({ allowCorrupt: guard.mode === 'corrupt-fallback' });
    if (guard.mode === 'corrupt-fallback') {
      if (fallback.corruptRaw !== guard.expectedFallbackRaw) {
        throw new Error('Active account key changed in another tab; review and confirm again.');
      }
    } else {
      const mismatch = evaluateAtomicReplace({ found: fallback.found, current: fallback.record, guard });
      if (mismatch) throw mismatch;
    }
  }
  writeFallbackRecord(record);
}

export async function importAccountKeyBundle(raw, {
  now = Date.now(),
  cryptoApi = globalThis.crypto,
  expectedCurrentKeyId = undefined,
  allowOverwriteUnknown = false
} = {}) {
  const api = resolveCrypto(cryptoApi);
  const { imported, keyId, fingerprint } = await parseAndValidateKeyBundle(raw, api);
  const strictOverwrite = allowOverwriteUnknown === true;
  return withAccountKeyLock(async () => {
    const guard = await prepareExpectedReplaceGuard({ expectedCurrentKeyId, allowOverwriteUnknown: strictOverwrite, cryptoApi: api });
    const record = {
      keyId,
      publicJwk: imported.publicJwk,
      privateJwk: imported.privateJwk,
      createdAt: new Date(readClock(now)).toISOString()
    };
    if (globalThis.indexedDB) {
      await putIdbRecordAtomic(record, { onlyIfAbsent: false, guard });
      clearFallbackRecord();
    } else {
      writeFallbackChecked(record, { guard });
    }
    const identity = Object.freeze({
      keyId,
      fingerprint,
      publicJwk: imported.publicJwk,
      privateJwk: imported.privateJwk,
      keyPair: imported.keyPair,
      createdAt: record.createdAt
    });
    identityCache.set(api, Promise.resolve(identity));
    return identity;
  });
}

async function signBody(body, privateKey, cryptoApi) {
  const raw = await cryptoApi.subtle.sign(SIGN_ALGO, privateKey, encode.encode(canonicalize(body)));
  return toBase64Url(new Uint8Array(raw));
}

async function verifyBodySignature(body, publicJwk, signature, cryptoApi) {
  if (!isCanonicalBase64Url(signature)) return false;
  const sigBytes = fromBase64Url(signature);
  const key = await cryptoApi.subtle.importKey('jwk', publicJwk, EC_ALGO, false, ['verify']);
  return cryptoApi.subtle.verify(SIGN_ALGO, key, sigBytes, encode.encode(canonicalize(body)));
}

export async function createAccountSessionProof({
  audience,
  method,
  path,
  body = '',
  bodySha256 = null,
  getAccountIdentity = getAccountRootIdentity,
  now = Date.now,
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  const resolvedAudience = normalizeAudience(audience);
  const resolvedMethod = normalizeMethod(method);
  const resolvedPath = normalizePath(path);
  const resolvedBodySha256 = bodySha256 ?? await sha256BodyHex(body, api);
  if (typeof resolvedBodySha256 !== 'string' || !HEX64_PATTERN.test(resolvedBodySha256)) {
    throw new Error('Account session proof requires a 64-character lowercase SHA-256 body digest');
  }
  const identity = await getAccountIdentity({ cryptoApi: api });
  if (!identity?.keyPair?.privateKey) throw new Error('Account root private key is required');
  const publicJwk = normalizePublicEcJwk(identity.publicJwk ?? await api.subtle.exportKey('jwk', identity.keyPair.publicKey));
  const { keyId } = await deriveAccountKeyId(publicJwk, api);
  const issuedAt = Math.trunc(readClock(now));
  const claims = {
    schema: ACCOUNT_SESSION_PROOF_SCHEMA,
    audience: resolvedAudience,
    method: resolvedMethod,
    path: resolvedPath,
    bodySha256: resolvedBodySha256,
    keyId,
    nonce: api.randomUUID(),
    issuedAt,
    expiresAt: issuedAt + SESSION_MAX_AGE_MS
  };
  const signature = await signBody(claims, identity.keyPair.privateKey, api);
  const token = toBase64Url(encode.encode(JSON.stringify({ body: claims, publicJwk, signature })));
  if (token.length > MAX_TOKEN_LENGTH) throw new Error('Account session proof exceeds maximum length');
  return token;
}

const hasValidSessionLifetime = (body, now) => (
  Number.isSafeInteger(body.issuedAt)
  && Number.isSafeInteger(body.expiresAt)
  && body.expiresAt > now
  && body.issuedAt <= now + SESSION_CLOCK_SKEW_MS
  && body.expiresAt - body.issuedAt === SESSION_MAX_AGE_MS
);

const hasValidSessionClaims = (body, allowedAudiences, method, path, expectedBodySha256, now) => (
  isPlainObject(body)
  && Object.keys(body).every(key => SESSION_KEYS.includes(key))
  && body.schema === ACCOUNT_SESSION_PROOF_SCHEMA
  && typeof body.audience === 'string' && allowedAudiences.has(body.audience)
  && body.method === method
  && body.path === path
  && typeof body.bodySha256 === 'string' && HEX64_PATTERN.test(body.bodySha256)
  && body.bodySha256 === expectedBodySha256
  && typeof body.nonce === 'string' && NONCE_PATTERN.test(body.nonce)
  && hasValidSessionLifetime(body, now)
);

async function consumeReplayKey({ replayCache, replayStore, allowStateless, scopedKey, expiresAt, now }) {
  const currentNow = readClock(now);
  if (expiresAt <= currentNow) throw new Error('Account session proof expired');
  if (typeof replayStore?.consume === 'function') {
    const consumed = await replayStore.consume(scopedKey, expiresAt, currentNow);
    if (consumed !== true) throw new Error('Account session proof nonce already used');
    return;
  }
  if (replayCache instanceof Map) {
    for (const [seenKey, seenExpiry] of replayCache) {
      if (seenExpiry <= currentNow) replayCache.delete(seenKey);
    }
    if (replayCache.has(scopedKey)) throw new Error('Account session proof nonce already used');
    if (replayCache.size >= MAX_REPLAY_ENTRIES) throw new Error('Account session proof replay cache is full');
    replayCache.set(scopedKey, expiresAt);
    return;
  }
  if (allowStateless !== true) {
    throw new Error('Replay protection (replayCache or replayStore) is required unless allowStateless is explicitly true');
  }
}

function decodeSessionProofToken(token) {
  if (typeof token !== 'string' || !token.length || token.length > MAX_TOKEN_LENGTH || !isCanonicalBase64Url(token)) {
    throw new Error('Invalid account session proof');
  }
  try { return JSON.parse(decode.decode(fromBase64Url(token))); } catch { throw new Error('Invalid account session proof'); }
}

export async function verifyAccountSessionProof(token, {
  audience,
  method,
  path,
  body = '',
  bodySha256 = null,
  now = Date.now,
  replayCache = null,
  replayStore = null,
  allowStateless = false,
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  const allowedAudiences = normalizeAllowedAudiences(audience);
  const expectedMethod = normalizeMethod(method);
  const expectedPath = normalizePath(path);
  const expectedBodySha256 = bodySha256 ?? await sha256BodyHex(body, api);
  const record = decodeSessionProofToken(token);
  const claims = record?.body;
  if (!hasValidSessionClaims(claims, allowedAudiences, expectedMethod, expectedPath, expectedBodySha256, readClock(now))) {
    throw new Error('Invalid account session proof');
  }
  const publicJwk = normalizePublicEcJwk(record.publicJwk);
  const { keyId, fingerprint } = await deriveAccountKeyId(publicJwk, api);
  if (claims.keyId !== keyId) throw new Error('Account session proof keyId mismatch');
  if (!await verifyBodySignature(claims, publicJwk, record.signature, api)) {
    throw new Error('Invalid account session proof signature');
  }
  await consumeReplayKey({ replayCache, replayStore, allowStateless, scopedKey: `${keyId}:${claims.nonce}`, expiresAt: claims.expiresAt, now });
  return { keyId, fingerprint, publicJwk, audience: claims.audience, nonce: claims.nonce, expiresAt: claims.expiresAt };
}

const normalizeGrantName = value => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error('Computer grant name must be a string or null');
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) throw new Error('Computer grant name must be 1 to 64 characters');
  return trimmed;
};

const normalizeGrantRole = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 32) {
    throw new Error('Computer grant role must be a non-empty string up to 32 characters');
  }
  return value.trim();
};

function assertGrantParameters({ accountIdentity, computerParticipantId, epoch, issuedAt }) {
  if (!accountIdentity?.keyPair?.privateKey) throw new Error('Account root private key is required to sign a computer grant');
  if (!isParticipantId(computerParticipantId)) throw new Error('Computer grant requires a valid peer participantId');
  if (!Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Computer grant epoch must be a positive integer');
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0) throw new Error('Computer grant issuedAt must be a positive integer');
}

export async function createComputerGrant({
  accountIdentity,
  computerParticipantId,
  computerName = null,
  role = 'worker',
  epoch = 1,
  issuedAt = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  assertGrantParameters({ accountIdentity, computerParticipantId, epoch, issuedAt });
  const accountPublicJwk = normalizePublicEcJwk(
    accountIdentity.publicJwk ?? await api.subtle.exportKey('jwk', accountIdentity.keyPair.publicKey)
  );
  const { keyId: accountKeyId } = await deriveAccountKeyId(accountPublicJwk, api);
  const body = {
    schema: ACCOUNT_COMPUTER_GRANT_SCHEMA,
    accountKeyId,
    accountPublicJwk,
    computerParticipantId,
    computerName: normalizeGrantName(computerName),
    role: normalizeGrantRole(role),
    epoch,
    issuedAt
  };
  const signature = await signBody(body, accountIdentity.keyPair.privateKey, api);
  return Object.freeze({ ...body, signature });
}

const hasValidGrantShape = grant => (
  isPlainObject(grant)
  && Object.keys(grant).every(key => GRANT_KEYS.includes(key))
  && grant.schema === ACCOUNT_COMPUTER_GRANT_SCHEMA
  && isParticipantId(grant.computerParticipantId)
  && Number.isSafeInteger(grant.epoch) && grant.epoch >= 1
  && Number.isSafeInteger(grant.issuedAt) && grant.issuedAt > 0
  && isCanonicalBase64Url(grant.signature)
);

export async function verifyComputerGrant(grant, {
  expectedAccountKeyId = null,
  expectedComputerId = null,
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  if (!hasValidGrantShape(grant)) throw new Error('Invalid computer grant');
  const computerName = normalizeGrantName(grant.computerName);
  const role = normalizeGrantRole(grant.role);
  const accountPublicJwk = normalizePublicEcJwk(grant.accountPublicJwk);
  const { keyId: accountKeyId, fingerprint: accountFingerprint } = await deriveAccountKeyId(accountPublicJwk, api);
  if (grant.accountKeyId !== accountKeyId) throw new Error('Computer grant accountKeyId mismatch');
  if (expectedAccountKeyId && accountKeyId !== expectedAccountKeyId) throw new Error('Computer grant account mismatch');
  if (expectedComputerId && grant.computerParticipantId !== expectedComputerId) throw new Error('Computer grant participant mismatch');
  const body = {
    schema: ACCOUNT_COMPUTER_GRANT_SCHEMA,
    accountKeyId,
    accountPublicJwk,
    computerParticipantId: grant.computerParticipantId,
    computerName,
    role,
    epoch: grant.epoch,
    issuedAt: grant.issuedAt
  };
  if (!await verifyBodySignature(body, accountPublicJwk, grant.signature, api)) {
    throw new Error('Invalid computer grant signature');
  }
  return Object.freeze({
    accountKeyId,
    accountFingerprint,
    accountPublicJwk,
    computerParticipantId: grant.computerParticipantId,
    computerName,
    role,
    epoch: grant.epoch,
    issuedAt: grant.issuedAt
  });
}
