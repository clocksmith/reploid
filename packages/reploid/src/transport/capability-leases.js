import limits from './capability-directory-policy.json' with { type: 'json' };
import { isDigest } from '../contracts/identifiers.js';
import { sha256HexUnprefixed } from '../hashing.js';
import { signIntroductionBody, verifyIntroductionSignature, verifyContact } from './introduction-records.js';

export function requireDirectory(condition, message) {
  if (!condition) throw new Error(message);
}
// A 'web-search' capability names its service and version by digest in `modelIdentity` (web-access-policy.json
// `directoryIdentities`), so one record shape serves both. A version that does not know the kind stores and returns nothing.
export function capabilitySelector(input) {
  requireDirectory(isDigest(input?.modelIdentity) && ['whole-model', 'model-stage', 'model-files', 'web-search'].includes(input.kind)
    && (input.planId == null || isDigest(input.planId)), 'Invalid directory capability selector');
  return { modelIdentity: input.modelIdentity, kind: input.kind, planId: input.planId ?? null };
}
export const sameCapability = (a, b) => a.modelIdentity === b.modelIdentity && a.kind === b.kind && a.planId === b.planId;
export const bucketOf = participantId => Number.parseInt(participantId.slice(-2), 16) % limits.buckets;
export const capabilityKey = (roomId, selector, bucket) =>
  sha256HexUnprefixed(JSON.stringify([limits.schema, roomId, selector.modelIdentity, selector.planId, selector.kind, bucket]));
export const wireBytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
export const directoryNodeId = remote => typeof remote === 'string' && /^[a-zA-Z0-9:_-]{1,128}$/.test(remote);
export const fields = (value, allowed) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => allowed.includes(key));
const publicKeyFields = ['kty', 'crv', 'x', 'y', 'ext', 'key_ops', 'alg', 'use', 'kid'];
const recordFields = ['body', 'publicJwk', 'signature'];
export const directoryContactShape = record => fields(record, recordFields) && fields(record.publicJwk, publicKeyFields)
  && fields(record.body, ['schema', 'peerId', 'roomId', 'participantId', 'sequence', 'createdAt', 'expiresAt', 'encryptionKey', 'admission'])
  && fields(record.body.encryptionKey, publicKeyFields) && (!record.body.admission || fields(record.body.admission, ['schema', 'proof']));
export const directorySelectorShape = value => fields(value, ['kind', 'planId', 'modelIdentity'])
  && Object.keys(value).length === 3;
const allowedLeaseFields = new Set(['schema', 'roomId', 'selector', 'active', 'createdAt', 'expiresAt', 'sequence', 'contact']);

export async function createCapabilityLease({ identity, roomId, contact, selector, active, sequence, now }) {
  return signIntroductionBody({ schema: 'reploid.capability-lease/v1', roomId, selector, active, createdAt: now,
    expiresAt: Math.min(now + limits.leaseMs, contact.body.expiresAt), sequence, contact }, identity);
}
export async function checkCapabilityLease(input, { roomId, policy, now }) {
  const body = input?.body;
  requireDirectory(fields(input, recordFields) && fields(input.publicJwk, publicKeyFields) && directoryContactShape(body?.contact)
    && body?.schema === 'reploid.capability-lease/v1' && body.roomId === roomId
    && Object.keys(body).every(field => allowedLeaseFields.has(field)) && typeof body.active === 'boolean'
    && Number.isSafeInteger(body.sequence) && body.sequence >= 0 && Number.isSafeInteger(body.createdAt)
    && Number.isSafeInteger(body.expiresAt) && body.createdAt <= now + policy.maxClockSkewMs
    && body.expiresAt > now && body.expiresAt > body.createdAt && body.expiresAt - body.createdAt <= limits.leaseMs,
  'Invalid or expired capability lease');
  capabilitySelector(body.selector);
  requireDirectory(directorySelectorShape(body.selector), 'Invalid capability lease selector');
  const contact = await verifyContact(body.contact, { roomId, policy, now });
  requireDirectory(directoryNodeId(contact.body.peerId) && body.expiresAt <= contact.body.expiresAt, 'Invalid capability lease contact');
  await verifyIntroductionSignature(input, contact.body.participantId);
  return input;
}

/** XOR distance orders a bounded set only; this grants no authority over a network-wide keyspace. */
export async function nearestRoutes(routes, key, count) {
  const target = BigInt('0x' + key);
  const rows = await Promise.all(routes.map(async path => ({ path, distance: target ^ BigInt('0x' + await sha256HexUnprefixed(path.at(-1))) })));
  return rows.sort((a, b) => (a.distance > b.distance) - (a.distance < b.distance)).slice(0, count).map(row => row.path);
}

export function joinRoutes(left, right) {
  if (left.at(-1) !== right[0]) return [];
  const path = [];
  for (const remote of [...left, ...right.slice(1)]) {
    const index = path.indexOf(remote);
    if (index < 0) path.push(remote);
    else path.splice(index + 1);
  }
  return path;
}
