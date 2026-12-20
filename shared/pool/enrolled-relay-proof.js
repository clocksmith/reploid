/** Short-lived proof of possession for the enrolled TURN admission path. */
import { signIntroductionBody, verifyIntroductionSignature } from '../../packages/reploid/src/transport/introduction-records.js';
import { fromBase64Url, isParticipantId, toBase64Url } from '../../packages/reploid/src/artifacts/index.js';

const SCHEMA = 'reploid.enrolled-relay-proof/v1';
const MAX_AGE_MS = 30000;
const CLOCK_SKEW_MS = 5000;
const MAX_TOKEN_LENGTH = 2048;
const noncePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const encode = new TextEncoder(), decode = new TextDecoder();

export async function createEnrolledRelayProof(identity, audience, now = Date.now()) {
  if (!isParticipantId(identity?.peerId)) throw new Error('Relay device identity is required');
  const body = { schema: SCHEMA, audience, participantId: identity.peerId, nonce: crypto.randomUUID(),
    issuedAt: now, expiresAt: now + MAX_AGE_MS };
  return toBase64Url(encode.encode(JSON.stringify(await signIntroductionBody(body, identity))));
}

export async function verifyEnrolledRelayProof(token, { audience, participants, now = Date.now() }) {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Invalid relay proof');
  }
  const record = JSON.parse(decode.decode(fromBase64Url(token)));
  const body = record?.body;
  if (body?.schema !== SCHEMA || body.audience !== audience || !isParticipantId(body.participantId)
    || !participants.has(body.participantId) || !noncePattern.test(body.nonce)
    || !Number.isSafeInteger(body.issuedAt) || !Number.isSafeInteger(body.expiresAt)
    || body.expiresAt <= now || body.issuedAt > now + CLOCK_SKEW_MS
    || body.expiresAt - body.issuedAt !== MAX_AGE_MS) throw new Error('Invalid relay proof');
  await verifyIntroductionSignature(record, body.participantId);
  return { subject: body.participantId, nonce: body.nonce, expiresAt: body.expiresAt };
}
