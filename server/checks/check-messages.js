/**
 * @fileoverview The signed messages of a commit check, `reploid.verify-commit/v1`. An asking computer names a repository,
 * a commit and a suite; the computer that runs it decides what those names mean there (suites.js). Kinds: `offer` asks what a
 * computer runs and `offered` answers; `run`, `read` and `cancel` are about one job; `update` tells its progress and its
 * ending; `report` gathers the endings of one run (check-report.js). No message carries a
 * command. Messages travel as JSON to the running computer's own address, so nothing about the connection is trusted:
 * each one is signed, names its sender and its recipient, and is checked here before anything else reads it.
 */
import { createHash } from 'node:crypto';
import { canonicalPartitionJson } from '../../packages/reploid/src/execution/index.js';
import { signCanonical, verifyCanonicalSignature } from '../../shared/pool/inference-receipt.js';

export const CHECK_SCHEMA = 'reploid.verify-commit/v1';
const DOMAIN = 'reploid.verify_commit.v1';
const FIELDS = ['schema', 'kind', 'from', 'to', 'publicKey', 'issuedAt', 'expiresAt', 'body', 'hash', 'signature'];
const KEY_ID = /^sha256:[0-9a-f]{64}$/;
/** How far two computers' clocks may differ, and how long a question stays answerable. */
export const CLOCK_SKEW_MS = 5 * 60_000;

const sha256 = value => `sha256:${createHash('sha256').update(value).digest('hex')}`;
export const checkDigest = value => sha256(canonicalPartitionJson(value));
export const requireCheck = (value, message) => { if (!value) throw Object.assign(new Error(`Commit check: ${message}`), { status: 400 }); };
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Whether `value` has exactly `fields`, no more and no fewer. */
export const hasExactly = (value, fields) => isObject(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));

/** Signs `body` for `to` with `identity` ({ keyId, publicKey, privateKey }). */
export async function signCheck(identity, { kind, to, body, expiresAt = Date.now() + CLOCK_SKEW_MS }) {
  const unsigned = { schema: CHECK_SCHEMA, kind, from: identity.keyId, to, publicKey: identity.publicKey, issuedAt: Date.now(), expiresAt, body };
  return { ...unsigned, hash: sha256(canonicalPartitionJson(unsigned)), signature: await signCanonical(unsigned, identity.privateKey, { domain: DOMAIN }) };
}

/**
 * Throws unless `message` is one of `kinds`, whole, unexpired at `now`, addressed to `to` and signed by the key its
 * sender id names; `from`, when given, is who it must be. Returns the message. `now: null` skips the clock: a stored
 * message is checked long after it was sent.
 */
export async function verifyCheck(message, { kinds, from, to, now = Date.now() }) {
  requireCheck(hasExactly(message, FIELDS) && message.schema === CHECK_SCHEMA && kinds.includes(message.kind), 'unknown message');
  requireCheck(KEY_ID.test(message.from) && message.to === to && (from === undefined || message.from === from), 'message between other computers');
  requireCheck(Number.isSafeInteger(message.issuedAt) && Number.isSafeInteger(message.expiresAt) && isObject(message.body), 'message is incomplete');
  requireCheck(now === null || (message.issuedAt <= now + CLOCK_SKEW_MS && message.expiresAt > now), 'message is expired or from the future');
  const { hash, signature, ...unsigned } = message;
  requireCheck(typeof message.publicKey === 'string' && sha256(Buffer.from(message.publicKey, 'base64')) === message.from, 'sender id is not its key\'s');
  requireCheck(hash === sha256(canonicalPartitionJson(unsigned)), 'message hash differs');
  requireCheck(typeof signature === 'string' && await verifyCanonicalSignature(unsigned, message.publicKey, signature, { domain: DOMAIN }).catch(() => false), 'signature is not the sender\'s');
  return message;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
export const isName = value => typeof value === 'string' && NAME.test(value);
export const isCommit = value => typeof value === 'string' && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
export const MAX_CHECK_MS = 2 * 60 * 60_000;

/** The body of a `run`: which commit, which suite, what the computer must be, and until when. */
export function checkedRun(body) {
  const fields = ['jobId', 'attemptId', 'repository', 'commit', 'suite', 'needs', 'deadlineAt'];
  if (body?.lease !== undefined) {
    const { lease } = body;
    fields.push('lease');
    requireCheck(hasExactly(lease, ['runId', 'slot', 'epoch', 'policyHash', 'planHash'])
      && typeof lease.runId === 'string' && ID.test(lease.runId)
      && Number.isSafeInteger(lease.slot) && lease.slot >= 0 && lease.slot < 32
      && Number.isSafeInteger(lease.epoch) && lease.epoch > 0
      && [lease.planHash, lease.policyHash].every(value => typeof value === 'string' && KEY_ID.test(value)), 'invalid check lease');
  }
  requireCheck(hasExactly(body, fields), 'a run names a repository, a commit, a suite, its needs and a deadline');
  requireCheck([body.jobId, body.attemptId].every(value => typeof value === 'string' && ID.test(value)), 'invalid job id');
  requireCheck(isName(body.repository) && isName(body.suite), 'a repository or suite name is 1 to 64 letters, digits or ._-');
  requireCheck(isCommit(body.commit), 'a commit is its full hash');
  requireCheck(hasExactly(body.needs, ['os', 'gpu']) && Object.values(body.needs).every(value => value === null || isName(value)), 'needs name an os and a gpu backend, or null');
  requireCheck(Number.isSafeInteger(body.deadlineAt), 'a deadline is required');
  return body;
}

export const ENDED = Object.freeze(['completed', 'cancelled', 'failed']);

/** Throws unless `update` is number `index` about `job`, signed by the computer that runs it, following `previous`. */
export async function verifyUpdate(update, { job, index, previous }) {
  await verifyCheck(update, { kinds: ['update'], from: job.to, to: job.from, now: null });
  requireCheck(hasExactly(update.body, ['jobHash', 'index', 'previous', 'progress']) && isObject(update.body.progress), 'update is incomplete');
  requireCheck(update.body.jobHash === job.hash && update.body.index === index && update.body.previous === previous, 'update is not the next one of this job');
  return update;
}
