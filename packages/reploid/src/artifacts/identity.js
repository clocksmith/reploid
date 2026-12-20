import { toBase64Url, fromBase64Url } from './binary.js';
import { canonicalize as stableJson } from './canonical-json.js';
import { sha256HexUnprefixed } from './signatures.js';
const encoder = new TextEncoder();


const getCryptoApi = (cryptoApi) => {
  const api = cryptoApi || globalThis.crypto;
  if (!api?.subtle) {
    throw new Error('WebCrypto unavailable');
  }
  return api;
};


const SUPPORTED_ALGORITHMS = new Set(['Ed25519', 'ECDSA']);
const CLASSICAL_JWK_FIELDS = ['kty', 'crv', 'x', 'y', 'n', 'e'];
const PQC_JWK_FIELDS = ['kty', 'alg', 'crv', 'x', 'y', 'pub'];
const trimField = (value) => String(value || '').trim();
const hasText = (value) => typeof value === 'string' && value.length > 0;
const pickNullableFields = (source, keys) => Object.fromEntries(keys.map((key) => [key, source[key] || null]));

function inferIdentityAlgorithm(bundleOrJwk = {}) {
  const algorithm = trimField(bundleOrJwk?.algorithm);
  if (SUPPORTED_ALGORITHMS.has(algorithm)) return algorithm;
  if (algorithm) throw new TypeError(`Unsupported signing algorithm: ${algorithm}`);
  const jwk = bundleOrJwk?.publicJwk || bundleOrJwk;
  const crv = trimField(jwk?.crv);
  if (crv === 'Ed25519') return 'Ed25519';
  if (crv === 'P-256' || trimField(jwk?.kty) === 'EC') return 'ECDSA';
  throw new TypeError(`Unsupported signing algorithm: ${crv || trimField(jwk?.kty) || 'unknown'}`);
}

export function getIdentityImportAlgorithm(bundleOrJwk = {}) {
  return inferIdentityAlgorithm(bundleOrJwk) === 'Ed25519'
    ? { name: 'Ed25519' }
    : { name: 'ECDSA', namedCurve: 'P-256' };
}

export function getIdentitySignAlgorithm(bundleOrJwk = {}) {
  return inferIdentityAlgorithm(bundleOrJwk) === 'Ed25519'
    ? { name: 'Ed25519' }
    : { name: 'ECDSA', hash: 'SHA-256' };
}

function buildPublicKeyDigestShape(publicJwk) {
  if (!publicJwk || typeof publicJwk !== 'object') {
    throw new TypeError('Public key material is required to derive a peerId');
  }
  const keys = Array.isArray(publicJwk.keys) && publicJwk.keys.length > 0 ? publicJwk.keys : null;
  if (hasText(publicJwk.pub) || keys) {
    return { v: 2, ...pickNullableFields(publicJwk, PQC_JWK_FIELDS), keys };
  }
  if (!hasText(publicJwk.x) && !hasText(publicJwk.n)) {
    throw new TypeError('Public key material is required to derive a peerId');
  }
  return pickNullableFields(publicJwk, CLASSICAL_JWK_FIELDS);
}

export async function createPeerIdFromPublicJwk(publicJwk, cryptoApi = globalThis.crypto) {
  const publicShape = buildPublicKeyDigestShape(publicJwk);
  const digest = await sha256HexUnprefixed(stableJson(publicShape), getCryptoApi(cryptoApi));
  return `peer:${digest.slice(0, 24)}`;
}

export async function importSigningKey(bundle, cryptoApi = globalThis.crypto) {
  if (!bundle?.privateJwk) {
    throw new Error('Missing private JWK');
  }
  return getCryptoApi(cryptoApi).subtle.importKey(
    'jwk',
    bundle.privateJwk,
    getIdentityImportAlgorithm(bundle),
    false,
    ['sign']
  );
}

export async function importVerificationKey(bundleOrJwk, cryptoApi = globalThis.crypto) {
  const publicJwk = bundleOrJwk?.publicJwk || bundleOrJwk;
  if (!publicJwk) {
    throw new Error('Missing public JWK');
  }
  return getCryptoApi(cryptoApi).subtle.importKey(
    'jwk',
    publicJwk,
    getIdentityImportAlgorithm(publicJwk),
    false,
    ['verify']
  );
}

/** Prefer native verification. Older browsers may support signing only with P-256. */
export async function verifyIdentitySignature(publicJwk, signature, message, cryptoApi = globalThis.crypto) {
  const algorithm = getIdentitySignAlgorithm(publicJwk);
  try {
    const key = await importVerificationKey(publicJwk, cryptoApi);
    return await getCryptoApi(cryptoApi).subtle.verify(algorithm, key, signature, message);
  } catch (error) {
    if (algorithm.name !== 'Ed25519' || error?.name !== 'NotSupportedError') throw error;
  }
  if (publicJwk.kty !== 'OKP' || publicJwk.crv !== 'Ed25519' || typeof publicJwk.x !== 'string'
    || !/^[A-Za-z0-9_-]{43}$/.test(publicJwk.x) || publicJwk.d !== undefined
    || (publicJwk.alg !== undefined && publicJwk.alg !== 'EdDSA' && publicJwk.alg !== 'Ed25519')
    || (publicJwk.use !== undefined && publicJwk.use !== 'sig')
    || (publicJwk.key_ops !== undefined && (!Array.isArray(publicJwk.key_ops)
      || publicJwk.key_ops.length !== 1 || publicJwk.key_ops[0] !== 'verify'))) return false;
  const key = fromBase64Url(publicJwk.x);
  if (toBase64Url(key) !== publicJwk.x || signature.byteLength !== 64) return false;
  const { verifyEd25519 } = await import('./vendor/ed25519.js').catch(cause => {
    throw new Error('This browser couldn’t verify this computer’s identity.', { cause });
  });
  return verifyEd25519(signature, message, key);
}

export function encodeBytes(value) {
  return encoder.encode(String(value || ''));
}

export { fromBase64Url, toBase64Url };

/** A body signed by a participant identity over its canonical JSON, with no domain: introduction records,
 * capability leases and relay proofs carry `{ body, publicJwk, signature }` in this form. */
export async function signIntroductionBody(body, identity) {
  return { body, publicJwk: identity.publicJwk,
    signature: toBase64Url(await crypto.subtle.sign(getIdentitySignAlgorithm(identity),
      await importSigningKey(identity), new TextEncoder().encode(stableJson(body)))) };
}
/** Throws unless `record` is `{ body, publicJwk, signature }` signed by the key whose participant ID is `participantId`. */
export async function verifyIntroductionSignature(record, participantId) {
  if (!(record?.publicJwk && !record.publicJwk.d && typeof record.signature === 'string')) throw new Error('Invalid introduction signature shape');
  if (await createPeerIdFromPublicJwk(record.publicJwk) !== participantId) throw new Error('Introduction identity mismatch');
  if (!await verifyIdentitySignature(record.publicJwk, fromBase64Url(record.signature),
    new TextEncoder().encode(stableJson(record.body)))) throw new Error('Invalid introduction signature');
}
/** The format createPeerIdFromPublicJwk produces, defined once in contracts/identifiers.js. */
export { PARTICIPANT_ID_PATTERN, isParticipantId } from '../contracts/identifiers.js';


export async function createSigningIdentity({ algorithm, cryptoApi = globalThis.crypto }) {
  if (!['Ed25519', 'ECDSA'].includes(algorithm)) throw new TypeError('Explicit supported signing algorithm required');
  const params = algorithm === 'Ed25519' ? { name: algorithm } : { name: algorithm, namedCurve: 'P-256' };
  const keys = await cryptoApi.subtle.generateKey(params, true, ['sign', 'verify']);
  const publicJwk = await cryptoApi.subtle.exportKey('jwk', keys.publicKey);
  const privateJwk = await cryptoApi.subtle.exportKey('jwk', keys.privateKey);
  return { version: 1, algorithm, peerId: await createPeerIdFromPublicJwk(publicJwk, cryptoApi), publicJwk, privateJwk };
}
