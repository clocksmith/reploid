/**
 * Decentralized ECDSA P-256 account root identity, portable recovery bundles,
 * short-lived per-request session proofs (`Authorization: Reploid <token>`),
 * and self-certifying computer grants. Works in both browsers and Node 22+.
 */
import { canonicalize } from '../vendor/reploid/artifacts/canonical-json.js';
import { fromBase64Url, isParticipantId, toBase64Url } from '../vendor/reploid/artifacts/identity.js';
import { sha256HexUnprefixed } from '../vendor/reploid/artifacts/signatures.js';

export const ACCOUNT_KEY_BUNDLE_SCHEMA = 'reploid.account-key/v1';
export const ACCOUNT_SESSION_PROOF_SCHEMA = 'reploid.fleet-session-proof/v1';
export const ACCOUNT_COMPUTER_GRANT_SCHEMA = 'reploid.account-computer-grant/v1';

const DB_NAME = 'reploid-pool-account-root';
const DB_VERSION = 1;
const DB_STORE = 'accountKeys';
const DB_KEY = 'account-root-v1';
const STORAGE_FALLBACK_KEY = 'REPLOID_POOL_ACCOUNT_ROOT_KEY_V1';

const SESSION_MAX_AGE_MS = 30000;
const SESSION_CLOCK_SKEW_MS = 5000;
const MAX_TOKEN_LENGTH = 2048;
const MAX_REPLAY_ENTRIES = 50000;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const NONCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const METHOD_PATTERN = /^[A-Z]{2,16}$/;
const EC_ALGO = Object.freeze({ name: 'ECDSA', namedCurve: 'P-256' });
const SIGN_ALGO = Object.freeze({ name: 'ECDSA', hash: 'SHA-256' });
const GRANT_KEYS = Object.freeze([
  'schema', 'accountKeyId', 'accountPublicJwk', 'computerParticipantId',
  'computerName', 'role', 'epoch', 'issuedAt', 'signature'
]);

const encode = new TextEncoder();
const decode = new TextDecoder('utf-8', { fatal: true });
const identityCache = new WeakMap();

const resolveCrypto = cryptoApi => {
  const api = cryptoApi || globalThis.crypto;
  if (!api?.subtle || typeof api.randomUUID !== 'function') {
    throw new Error('WebCrypto is required for account root proofs');
  }
  return api;
};

const localStorageRef = () => {
  try { return globalThis.localStorage || null; } catch { return null; }
};

const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizePublicEcJwk = jwk => {
  if (!isPlainObject(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256'
    || typeof jwk.x !== 'string' || !BASE64URL_PATTERN.test(jwk.x)
    || typeof jwk.y !== 'string' || !BASE64URL_PATTERN.test(jwk.y)
    || jwk.d !== undefined) {
    throw new Error('Account proof requires an EC P-256 public JWK');
  }
  return Object.freeze({ crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y });
};

const normalizePrivateEcJwk = jwk => {
  if (!isPlainObject(jwk) || jwk.kty !== 'EC' || jwk.crv !== 'P-256'
    || typeof jwk.x !== 'string' || !BASE64URL_PATTERN.test(jwk.x)
    || typeof jwk.y !== 'string' || !BASE64URL_PATTERN.test(jwk.y)
    || typeof jwk.d !== 'string' || !BASE64URL_PATTERN.test(jwk.d)) {
    throw new Error('Account key bundle requires an EC P-256 private JWK');
  }
  return Object.freeze({ crv: 'P-256', d: jwk.d, kty: 'EC', x: jwk.x, y: jwk.y });
};

export async function deriveAccountKeyId(publicJwk, cryptoApi = globalThis.crypto) {
  const clean = normalizePublicEcJwk(publicJwk);
  const digest = await sha256HexUnprefixed(canonicalize(clean), resolveCrypto(cryptoApi));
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
  if (!db) return null;
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(DB_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Account key read failed'));
    });
  } finally { db.close(); }
}

async function writeIdbRecord(record) {
  const db = await openAccountDb();
  if (!db) return false;
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(record, DB_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('Account key write failed'));
    });
    return true;
  } finally { db.close(); }
}

function readFallbackRecord() {
  try {
    const raw = localStorageRef()?.getItem(STORAGE_FALLBACK_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function writeFallbackRecord(record) {
  try { localStorageRef()?.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(record)); } catch { /* session-scoped when storage is denied */ }
}

async function persistRecord(record) {
  let wroteIdb = false;
  try { wroteIdb = await writeIdbRecord(record); } catch { wroteIdb = false; }
  if (!wroteIdb || readFallbackRecord() !== null) writeFallbackRecord(record);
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
  const imported = await importAndVerifyKeyPair(record.privateJwk, cryptoApi);
  if (record.publicJwk) {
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

async function loadStoredIdentity(cryptoApi) {
  let record = null;
  try { record = await readIdbRecord(); } catch { record = null; }
  if (!record) record = readFallbackRecord();
  if (record?.privateJwk) {
    try { return await hydrateIdentity(record, cryptoApi); } catch { /* regenerate corrupt key */ }
  }
  const keyPair = await cryptoApi.subtle.generateKey(EC_ALGO, true, ['sign', 'verify']);
  const [rawPub, rawPriv] = await Promise.all([
    cryptoApi.subtle.exportKey('jwk', keyPair.publicKey),
    cryptoApi.subtle.exportKey('jwk', keyPair.privateKey)
  ]);
  const freshRecord = {
    publicJwk: normalizePublicEcJwk({ kty: rawPub.kty, crv: rawPub.crv, x: rawPub.x, y: rawPub.y }),
    privateJwk: normalizePrivateEcJwk(rawPriv),
    createdAt: new Date().toISOString()
  };
  await persistRecord(freshRecord);
  return hydrateIdentity(freshRecord, cryptoApi);
}

export async function getAccountRootIdentity({ cryptoApi = globalThis.crypto } = {}) {
  const api = resolveCrypto(cryptoApi);
  if (!identityCache.has(api)) {
    identityCache.set(api, loadStoredIdentity(api));
  }
  return identityCache.get(api);
}

export function resetAccountRootIdentityForTests({ cryptoApi = globalThis.crypto } = {}) {
  if (cryptoApi) identityCache.delete(cryptoApi);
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
    exportedAt: new Date(now).toISOString()
  });
}

export async function importAccountKeyBundle(raw, { now = Date.now(), cryptoApi = globalThis.crypto } = {}) {
  const api = resolveCrypto(cryptoApi);
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!isPlainObject(parsed) || parsed.schema !== ACCOUNT_KEY_BUNDLE_SCHEMA) {
    throw new Error(`Account key bundle must use schema ${ACCOUNT_KEY_BUNDLE_SCHEMA}`);
  }
  const imported = await importAndVerifyKeyPair(parsed.jwk, api);
  const { keyId, fingerprint } = await deriveAccountKeyId(imported.publicJwk, api);
  if (parsed.keyId !== undefined && parsed.keyId !== keyId) {
    throw new Error('Account key bundle keyId does not match public key');
  }
  if (parsed.fingerprint !== undefined && parsed.fingerprint !== fingerprint) {
    throw new Error('Account key bundle fingerprint does not match public key');
  }
  const record = {
    publicJwk: imported.publicJwk,
    privateJwk: imported.privateJwk,
    createdAt: new Date(now).toISOString()
  };
  await persistRecord(record);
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
}

async function signBody(body, privateKey, cryptoApi) {
  const raw = await cryptoApi.subtle.sign(SIGN_ALGO, privateKey, encode.encode(canonicalize(body)));
  return toBase64Url(new Uint8Array(raw));
}

async function verifyBodySignature(body, publicJwk, signature, cryptoApi) {
  if (typeof signature !== 'string' || !BASE64URL_PATTERN.test(signature)) return false;
  const sigBytes = fromBase64Url(signature);
  const key = await cryptoApi.subtle.importKey('jwk', publicJwk, EC_ALGO, false, ['verify']);
  return cryptoApi.subtle.verify(SIGN_ALGO, key, sigBytes, encode.encode(canonicalize(body)));
}

export async function createAccountSessionProof({
  audience,
  method,
  path,
  getAccountIdentity = getAccountRootIdentity,
  now = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  const resolvedAudience = normalizeAudience(audience);
  const resolvedMethod = normalizeMethod(method);
  const resolvedPath = normalizePath(path);
  const identity = await getAccountIdentity({ cryptoApi: api });
  if (!identity?.keyPair?.privateKey) throw new Error('Account root private key is required');
  const publicJwk = normalizePublicEcJwk(identity.publicJwk ?? await api.subtle.exportKey('jwk', identity.keyPair.publicKey));
  const { keyId } = await deriveAccountKeyId(publicJwk, api);
  const issuedAt = Math.trunc(now);
  const body = {
    schema: ACCOUNT_SESSION_PROOF_SCHEMA,
    audience: resolvedAudience,
    method: resolvedMethod,
    path: resolvedPath,
    keyId,
    nonce: api.randomUUID(),
    issuedAt,
    expiresAt: issuedAt + SESSION_MAX_AGE_MS
  };
  const signature = await signBody(body, identity.keyPair.privateKey, api);
  const token = toBase64Url(encode.encode(JSON.stringify({ body, publicJwk, signature })));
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

const hasValidSessionClaims = (body, allowedAudiences, method, path, now) => (
  isPlainObject(body)
  && body.schema === ACCOUNT_SESSION_PROOF_SCHEMA
  && allowedAudiences.has(body.audience)
  && body.method === method
  && body.path === path
  && NONCE_PATTERN.test(body.nonce)
  && hasValidSessionLifetime(body, now)
);

function recordReplayNonce(replayCache, nonce, expiresAt, now) {
  if (!(replayCache instanceof Map)) return;
  for (const [seenNonce, seenExpiry] of replayCache) {
    if (seenExpiry <= now) replayCache.delete(seenNonce);
  }
  if (replayCache.has(nonce)) throw new Error('Account session proof nonce already used');
  while (replayCache.size >= MAX_REPLAY_ENTRIES) {
    const oldest = replayCache.keys().next().value;
    if (oldest === undefined) break;
    replayCache.delete(oldest);
  }
  replayCache.set(nonce, expiresAt);
}

export async function verifyAccountSessionProof(token, {
  audience,
  method,
  path,
  now = Date.now(),
  replayCache = null,
  cryptoApi = globalThis.crypto
} = {}) {
  const api = resolveCrypto(cryptoApi);
  const allowedAudiences = normalizeAllowedAudiences(audience);
  const expectedMethod = normalizeMethod(method);
  const expectedPath = normalizePath(path);
  if (typeof token !== 'string' || !token.length || token.length > MAX_TOKEN_LENGTH || !BASE64URL_PATTERN.test(token)) {
    throw new Error('Invalid account session proof');
  }
  let record;
  try { record = JSON.parse(decode.decode(fromBase64Url(token))); } catch { throw new Error('Invalid account session proof'); }
  const body = record?.body;
  if (!hasValidSessionClaims(body, allowedAudiences, expectedMethod, expectedPath, now)) {
    throw new Error('Invalid account session proof');
  }
  const publicJwk = normalizePublicEcJwk(record.publicJwk);
  const { keyId, fingerprint } = await deriveAccountKeyId(publicJwk, api);
  if (body.keyId !== keyId) throw new Error('Account session proof keyId mismatch');
  if (!await verifyBodySignature(body, publicJwk, record.signature, api)) {
    throw new Error('Invalid account session proof signature');
  }
  recordReplayNonce(replayCache, body.nonce, body.expiresAt, now);
  return { keyId, fingerprint, publicJwk, nonce: body.nonce, expiresAt: body.expiresAt };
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
  && typeof grant.signature === 'string' && BASE64URL_PATTERN.test(grant.signature)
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
