/** Short-lived proof of possession for Google-free public TURN credential issuance. */
import { canonicalize } from '../vendor/reploid/artifacts/canonical-json.js';
import { createPeerIdFromPublicJwk, fromBase64Url, isParticipantId, toBase64Url } from '../vendor/reploid/artifacts/identity.js';
import { verifyIntroductionSignature } from '../vendor/reploid/transport/introduction-records.js';
import { getDeviceRootIdentity } from './device-identity.js';

export const PUBLIC_RELAY_PROOF_SCHEMA = 'reploid.public-relay-proof/v1';
const MAX_AGE_MS = 30000;
const CLOCK_SKEW_MS = 5000;
const MAX_TOKEN_LENGTH = 2048;
const NONCE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encode = new TextEncoder();
const decode = new TextDecoder();

const publicEcJwk = jwk => {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || jwk.d) {
    throw new Error('Public relay proof requires an EC P-256 public key');
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
};

const normalizeAudience = value => {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Public relay proof requires an explicit HTTPS or loopback audience');
  }
  return url.origin;
};

export async function createPublicRelayProof({
  audience,
  getDeviceIdentity = getDeviceRootIdentity,
  now = Date.now(),
  cryptoApi = globalThis.crypto
} = {}) {
  const resolvedAudience = normalizeAudience(audience);
  if (!cryptoApi?.subtle || typeof cryptoApi.randomUUID !== 'function') {
    throw new Error('WebCrypto is required for public relay proofs');
  }
  const root = await getDeviceIdentity();
  if (!root?.keyPair?.privateKey || !root?.keyPair?.publicKey) {
    throw new Error('Device root signing key is required for public relay proofs');
  }
  const publicJwk = publicEcJwk(await cryptoApi.subtle.exportKey('jwk', root.keyPair.publicKey));
  const participantId = await createPeerIdFromPublicJwk(publicJwk, cryptoApi);
  const issuedAt = Math.trunc(now);
  const body = {
    schema: PUBLIC_RELAY_PROOF_SCHEMA,
    audience: resolvedAudience,
    participantId,
    nonce: cryptoApi.randomUUID(),
    issuedAt,
    expiresAt: issuedAt + MAX_AGE_MS
  };
  const signature = toBase64Url(await cryptoApi.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    root.keyPair.privateKey,
    encode.encode(canonicalize(body))
  ));
  return toBase64Url(encode.encode(JSON.stringify({ body, publicJwk, signature })));
}

const hasValidLifetime = (body, now) => (
  Number.isSafeInteger(body.issuedAt)
  && Number.isSafeInteger(body.expiresAt)
  && body.expiresAt > now
  && body.issuedAt <= now + CLOCK_SKEW_MS
  && body.expiresAt - body.issuedAt === MAX_AGE_MS
);

const hasValidClaims = (body, audience, now) => (
  body?.schema === PUBLIC_RELAY_PROOF_SCHEMA
  && body.audience === audience
  && isParticipantId(body.participantId)
  && NONCE_PATTERN.test(body.nonce)
  && hasValidLifetime(body, now)
);

export async function verifyPublicRelayProof(token, { audience, now = Date.now() } = {}) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Invalid public relay proof');
  }
  const record = JSON.parse(decode.decode(fromBase64Url(token)));
  const body = record?.body;
  if (!hasValidClaims(body, audience, now)) throw new Error('Invalid public relay proof');
  await verifyIntroductionSignature(record, body.participantId);
  return { subject: `public:${body.participantId}`, participantId: body.participantId, nonce: body.nonce, expiresAt: body.expiresAt };
}
