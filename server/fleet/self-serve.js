/**
 * Self-serve accounts and computer pairing over an open-enrollment fleet credit ledger (credits.js).
 *
 * A browser holds a local ECDSA P-256 account root key (`Authorization: Reploid <proof>`) and creates
 * one account. Pairing shows a short code; a native host claims it with its Ed25519 key signature,
 * the person confirms the fingerprint in the browser (signing a `reploid.account-computer-grant/v1`
 * ownership certificate), and only then does the ledger enroll the key under the account.
 *
 * Codes, claims, replay nonces, grants and rate-limit counters live in a separate SQLite file; the
 * ledger's enrollment journal stays the authority for which keys belong to which account.
 * New accounts need a single-use invite code unless the operator opens creation (`accountCreation: 'open'`).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';
import { createHash, randomBytes as cryptoRandomBytes, randomUUID } from 'node:crypto';
import { normalizeParticipantPublicKey, participantIdFor, verifyParticipantSignature } from '../../shared/vendor/reploid/artifacts/participant-proofs.js';
import { MAX_REPLAY_ENTRIES, verifyComputerGrant } from '../../shared/pool/account-root-proof.js';
import { assert, integer, text } from './contract.js';
import { CODE_ALPHABET, inviteStore, randomCode } from './invites.js';

export const SELF_SERVE_SCHEMA = 'reploid.fleet-self-serve/v1';
export const PAIRING_CLAIM_SCHEMA = 'reploid.fleet-pairing-claim/v1';
export const PAIRING_POLL_SCHEMA = 'reploid.fleet-pairing-poll/v1';
/** The alphabet of pairing and invite codes (invites.js). */
export const PAIRING_ALPHABET = CODE_ALPHABET;
export const PAIRING_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
export const ACCOUNT_KEY_ID_PATTERN = /^key:[0-9a-f]{24}$/;
/** The page and service a computer assumes when `join` is given no `--service`. */
export const DEFAULT_SERVICE_ORIGIN = 'https://replo.id';
/** Who may create an account: someone holding an unused invite code, or anyone who can authenticate. */
export const ACCOUNT_CREATION_MODES = Object.freeze(['invite', 'open']);

export const DEFAULT_SELF_SERVE_LIMITS = Object.freeze({
  pairingTtlMs: 10 * 60 * 1000,
  inviteTtlMs: 14 * 24 * 60 * 60 * 1000,
  confirmedPollMs: 24 * 60 * 60 * 1000,
  maxOpenPairings: 3,
  maxKeysPerAccount: 8,
  accountsPerClientPerHour: 5,
  pairingsPerAccountPerHour: 10,
  claimsPerClientPerTenMinutes: 20,
  pollsPerClientPerMinute: 120,
  maxClockSkewMs: 120000
});

export class SelfServeError extends Error {
  constructor(code, message, status = 400) { super(message); this.name = 'SelfServeError'; this.code = code; this.status = status; }
}
const refuse = (code, message, status) => { throw new SelfServeError(code, message, status); };

/** Normalize what a person types: case, spaces and a missing dash do not matter. */
export function normalizePairingCode(value) {
  const compact = String(value ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  const code = compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : compact;
  return PAIRING_CODE_PATTERN.test(code) ? code : null;
}

/** What the computer prints and the browser shows before the person confirms: eight characters of the key's ID. */
export function keyFingerprint(participantId) {
  const hex = String(participantId).replace(/^peer:/, '').toUpperCase();
  assert(/^[0-9A-F]{8,}$/.test(hex), 'Participant identity required');
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
}

/** The signed body a native host sends to claim a code; see join.js. */
export const pairingClaimBody = ({ code, participantId, publicJwk, name, bridgePort = null, at, nonce }) => ({
  schema: PAIRING_CLAIM_SCHEMA, code, participantId, publicJwk, name, bridgePort, at, nonce
});
/** The signed body a native host sends while it waits for the person to confirm. */
export const pairingPollBody = ({ pairingId, participantId, at, nonce }) => ({ schema: PAIRING_POLL_SCHEMA, pairingId, participantId, at, nonce });

const sha256 = value => createHash('sha256').update(value).digest('hex');
export const subjectHashFor = (issuer, subject) => sha256(`${issuer}\u0000${subject}`);

async function openSelfServeDatabase(file) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const handle = await fs.open(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    assert((await handle.stat()).isFile(), 'Self-serve database must be a regular file');
    await handle.chmod(0o600);
  } finally { await handle.close(); }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS self_serve_accounts (id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
      verified INTEGER NOT NULL, label TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS self_serve_pairings (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, code_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL, claim TEXT, confirmed_at INTEGER);
    CREATE TABLE IF NOT EXISTS self_serve_rate (key TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (key, window));
    CREATE TABLE IF NOT EXISTS self_serve_computer_grants (account_id TEXT NOT NULL, participant_id TEXT NOT NULL,
      grant_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (account_id, participant_id));
    CREATE TABLE IF NOT EXISTS self_serve_replay (nonce_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);`);
  try { db.exec('ALTER TABLE self_serve_pairings ADD COLUMN expected_account_key_id TEXT'); } catch { /* additive column already present */ }
  try { db.exec('ALTER TABLE self_serve_accounts ADD COLUMN pending_debt_limit INTEGER'); } catch { /* additive column already present */ }
  try { db.exec('ALTER TABLE self_serve_accounts ADD COLUMN pending_debt_seq INTEGER'); } catch { /* additive column already present */ }
  return db;
}

async function verifySignedHostRequest(body, signature, publicJwk, now, maxClockSkewMs) {
  assert(Math.abs(now() - body.at) <= maxClockSkewMs, 'Pairing request is outside the clock-skew bound; check this computer’s clock');
  const normalized = normalizeParticipantPublicKey(publicJwk);
  assert(normalized && !Object.hasOwn(publicJwk, 'd') && await participantIdFor(normalized) === body.participantId,
    'Pairing key does not match its participant identity');
  assert(await verifyParticipantSignature(normalized, body.schema, body, signature), 'Invalid pairing signature');
  return normalized;
}

function normalizeInviteInput(invite, required) {
  const supplied = invite !== null && invite !== undefined && invite !== '';
  if (!supplied) {
    if (required) refuse('invite_required', 'An invite code is needed to create an account.', 403);
    return null;
  }
  const code = normalizePairingCode(invite);
  if (!code) refuse(required ? 'invite_required' : 'invite_invalid',
    required ? 'An invite code is needed to create an account.' : 'That invite code is not valid. Codes work once and expire.', 403);
  return code;
}

function resolveExpectedGrantKey(session, expectedAccountKeyId) {
  const expectedKey = expectedAccountKeyId || session?.keyId;
  if (!expectedKey) refuse('invalid_grant', 'Signed computer grants require a root-key session.', 400);
  if (session?.keyId && expectedKey !== session.keyId) refuse('invalid_grant', 'Computer grant account key does not match this pairing.', 400);
  return expectedKey;
}

async function verifyPairingGrant(grant, session, expectedAccountKeyId, participantId) {
  const requiresGrant = Boolean(session?.keyId || expectedAccountKeyId || session?.issuer === 'reploid-root-key');
  if (grant === undefined || grant === null) {
    if (requiresGrant) refuse('grant_required', 'Signed computer ownership grant is required.', 400);
    return null;
  }
  const expectedKey = resolveExpectedGrantKey(session, expectedAccountKeyId);
  try {
    await verifyComputerGrant(grant, { expectedAccountKeyId: expectedKey, expectedComputerId: participantId });
  } catch (error) {
    refuse('invalid_grant', error.message || 'Invalid computer grant.', 400);
  }
  return JSON.stringify(grant);
}

function grantsByComputer(db, accountId) {
  const rows = db.prepare('SELECT participant_id, grant_json FROM self_serve_computer_grants WHERE account_id=?').all(accountId);
  return new Map(rows.map(row => [row.participant_id, JSON.parse(row.grant_json)]));
}

function storedComputerGrantField(db, accountId, participantId) {
  const row = db.prepare('SELECT grant_json FROM self_serve_computer_grants WHERE account_id=? AND participant_id=?').get(accountId, participantId);
  return row ? { grant: JSON.parse(row.grant_json) } : {};
}

function createKeyedSerializer() {
  const tails = new Map();
  return async (key, work) => {
    const previous = tails.get(key) ?? Promise.resolve();
    const current = previous.catch(() => { /* Previous serialized operation already surfaced its error to its caller. */ }).then(work);
    const cleanup = current
      .catch(() => { /* Keep lock cleanup detached from the caller-observed rejection. */ })
      .finally(() => { if (tails.get(key) === cleanup) tails.delete(key); });
    tails.set(key, cleanup);
    return current;
  };
}

function createSqliteReplayStore(db, transaction, maxEntries = MAX_REPLAY_ENTRIES) {
  return Object.freeze({
    consume(scopedKey, expiresAt, at) {
      if (expiresAt <= at) return false;
      return transaction(() => {
        db.prepare('DELETE FROM self_serve_replay WHERE expires_at <= ?').run(at);
        if (db.prepare('SELECT 1 FROM self_serve_replay WHERE nonce_key=?').get(scopedKey)) return false;
        const count = db.prepare('SELECT COUNT(*) AS count FROM self_serve_replay').get().count;
        if (count >= maxEntries) refuse('replay_cache_full', 'Replay protection capacity reached. Try again shortly.', 503);
        db.prepare('INSERT INTO self_serve_replay VALUES (?,?)').run(scopedKey, expiresAt);
        return true;
      });
    }
  });
}

const PERMANENT_ENROLL_CODES = new Set(['key_enrolled', 'computer_revoked', 'too_many_computers']);

function cleanupCancelledConfirming({ db, credits, accountId, pairingId, participantId }) {
  db.prepare("UPDATE self_serve_pairings SET state='cancelled' WHERE id=? AND state='confirming'").run(pairingId);
  const enrolled = credits.enrollment.byPeer.get(participantId);
  if (!enrolled || enrolled.computerId !== accountId || enrolled.revokedAt !== undefined) {
    db.prepare('DELETE FROM self_serve_computer_grants WHERE account_id=? AND participant_id=?').run(accountId, participantId);
  }
}

function hasRecordedDebtUpgrade(credits, accountId, targetLimit) {
  for (const entry of credits.enrollmentLog(accountId)) {
    if ((entry.kind === 'debt-limit' || entry.kind === 'computer') && entry.entry?.debtLimit >= targetLimit) return true;
  }
  return false;
}

async function reconcilePendingDebtLimit({ db, credits, row }) {
  if (!row || !Number.isSafeInteger(row.pending_debt_limit)) return row;
  const fresh = db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(row.id);
  if (!fresh || !Number.isSafeInteger(fresh.pending_debt_limit)) return fresh ?? row;
  if (!credits.enrollment.byId.has(fresh.id)) return fresh;
  const alreadyRecorded = hasRecordedDebtUpgrade(credits, fresh.id, fresh.pending_debt_limit);
  if (!alreadyRecorded && credits.debtLimitFor(fresh.id) < fresh.pending_debt_limit) {
    await credits.setDebtLimit(fresh.id, fresh.pending_debt_limit);
  }
  db.prepare('UPDATE self_serve_accounts SET pending_debt_limit=NULL, pending_debt_seq=NULL WHERE id=?').run(fresh.id);
  return { ...fresh, pending_debt_limit: null, pending_debt_seq: null };
}

async function redeemInviteOnExisting({ db, invites, transaction, credits, starterDebt, existing, invite, limit, client, limits, serializeAccount }) {
  if (existing.verified) return serializeAccount(existing.id, () => reconcilePendingDebtLimit({ db, credits, row: existing }));
  if (invite === null || invite === undefined || invite === '') return existing;
  const code = normalizeInviteInput(invite, false);
  limit(`account:${client}`, 3600000, limits.accountsPerClientPerHour, 'Too many new accounts from this network. Try again later.');
  return serializeAccount(existing.id, async () => {
    const latest = db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(existing.id) ?? existing;
    if (latest.verified) return reconcilePendingDebtLimit({ db, credits, row: latest });
    const debtSeq = credits.enrollment.byId.has(latest.id) ? credits.enrollmentLog(latest.id).length : 0;
    transaction(() => {
      if (!invites.redeemable(code)) refuse('invite_invalid', 'That invite code is not valid. Codes work once and expire.', 403);
      db.prepare('UPDATE self_serve_accounts SET verified=1, pending_debt_limit=?, pending_debt_seq=? WHERE id=?').run(starterDebt.verified, debtSeq, latest.id);
      invites.spend(code, latest.id);
    });
    return reconcilePendingDebtLimit({ db, credits, row: { ...latest, verified: 1, pending_debt_limit: starterDebt.verified, pending_debt_seq: debtSeq } });
  });
}

async function enrollOrRecoverComputer({ credits, row, claim, debtFor, maxKeysPerAccount }) {
  const existing = credits.enrollment.byPeer.get(claim.participantId);
  if (existing) {
    if (existing.computerId !== row.id || existing.ownerId !== row.id) {
      refuse('key_enrolled', 'This computer is already paired with an account.', 409);
    }
    if (existing.revokedAt !== undefined) {
      refuse('computer_revoked', 'This computer key was removed from this account.', 409);
    }
    return;
  }
  const ledger = credits.enrollment.byId.get(row.id) ?? null;
  const activeCount = ledger?.providers.filter(item => item.revokedAt === undefined).length ?? 0;
  if (activeCount >= maxKeysPerAccount) {
    refuse('too_many_computers', `This account already has ${activeCount} computers. Remove one first.`, 409);
  }
  const provider = { participantId: claim.participantId, publicJwk: claim.publicJwk, name: claim.name };
  if (ledger) await credits.enrollKey(row.id, provider);
  else await credits.enrollAccount({ id: row.id, name: row.label, ownerId: row.id, debtLimit: debtFor(!!row.verified), providers: [provider] });
}

function assertStageEnrollmentEligible(credits, row, participantId, maxKeysPerAccount) {
  const existing = credits.enrollment.byPeer.get(participantId);
  if (existing) {
    if (existing.computerId !== row.id || existing.ownerId !== row.id) {
      refuse('key_enrolled', 'This computer is already paired with an account.', 409);
    }
    if (existing.revokedAt !== undefined) {
      refuse('computer_revoked', 'This computer key was removed from this account.', 409);
    }
    return;
  }
  const activeCount = credits.enrollment.byId.get(row.id)?.providers.filter(item => item.revokedAt === undefined).length ?? 0;
  if (activeCount >= maxKeysPerAccount) {
    refuse('too_many_computers', `This account already has ${activeCount} computers. Remove one first.`, 409);
  }
}

function stagePairingConfirmation({ db, transaction, credits, row, id, claim, grantJson, confirmedAt, now, maxKeysPerAccount }) {
  transaction(() => {
    const fresh = db.prepare('SELECT * FROM self_serve_pairings WHERE id=?').get(id);
    if (!fresh || fresh.account_id !== row.id) refuse('pairing_not_found', 'No such pairing code on this account.', 404);
    if (fresh.state === 'confirming') return;
    if (fresh.state !== 'claimed' || now() > fresh.expires_at) {
      refuse('pairing_not_claimed', 'No computer has claimed this code yet, or it expired.', 409);
    }
    assertStageEnrollmentEligible(credits, row, claim.participantId, maxKeysPerAccount);
    if (grantJson) {
      db.prepare('INSERT OR REPLACE INTO self_serve_computer_grants VALUES (?,?,?,?)').run(row.id, claim.participantId, grantJson, confirmedAt);
    }
    db.prepare("UPDATE self_serve_pairings SET state='confirming', confirmed_at=? WHERE id=?").run(confirmedAt, id);
  });
}

function permanentEnrollmentRefusal(error, credits, accountId, participantId) {
  const enrolled = credits.enrollment.byPeer.get(participantId);
  if (enrolled && (enrolled.computerId !== accountId || enrolled.ownerId !== accountId)) {
    return new SelfServeError('key_enrolled', 'This computer is already paired with an account.', 409);
  }
  if (enrolled && enrolled.revokedAt !== undefined) {
    return new SelfServeError('computer_revoked', 'This computer key was removed from this account.', 409);
  }
  if (/exactly one enrolled computer/i.test(String(error?.message || ''))) {
    return new SelfServeError('key_enrolled', 'This computer is already paired with an account.', 409);
  }
  return error instanceof SelfServeError && PERMANENT_ENROLL_CODES.has(error.code) ? error : null;
}

async function finishConfirmingPairing({ db, credits, row, id, claim, debtFor, maxKeysPerAccount }) {
  try {
    await enrollOrRecoverComputer({ credits, row, claim, debtFor, maxKeysPerAccount });
  } catch (error) {
    const permanent = permanentEnrollmentRefusal(error, credits, row.id, claim.participantId);
    if (permanent) {
      cleanupCancelledConfirming({ db, credits, accountId: row.id, pairingId: id, participantId: claim.participantId });
      throw permanent;
    }
    throw error;
  }
  await reconcilePendingDebtLimit({ db, credits, row });
  db.prepare("UPDATE self_serve_pairings SET state='confirmed' WHERE id=? AND state='confirming'").run(id);
}

function validateNetworkOptions(network) {
  assert(text(network?.serviceUrl) && text(network?.signalingUrl) && text(network?.roomId) && typeof network?.roomToken === 'string'
    && network.roomToken.length >= 32, 'Hosted fleet network settings and a strong room token required');
  const serviceOrigin = new URL(network.serviceUrl).origin;
  const pageOrigin = network.pageOrigin;
  assert(pageOrigin === undefined || new URL(pageOrigin).origin === pageOrigin, 'network.pageOrigin must be an exact origin, such as https://replo.id');
  return { serviceOrigin, pageOrigin };
}

function validateSelfServeOptions({ credits, accountCreation, file, network, starterDebt, supplied }) {
  assert(credits?.openEnrollment === true, 'Self-serve accounts need an open-enrollment credit ledger');
  assert(ACCOUNT_CREATION_MODES.includes(accountCreation), 'accountCreation must be "invite" or "open"');
  assert(path.isAbsolute(file), 'Absolute self-serve database path required');
  const { serviceOrigin, pageOrigin } = validateNetworkOptions(network);
  assert(integer(starterDebt?.verified) && integer(starterDebt?.unverified)
    && starterDebt.verified <= credits.policy.maxDebt && starterDebt.unverified <= starterDebt.verified,
  'Starter debt must be explicit, at most the policy debt limit, and no larger for unverified sign-ins');
  const limits = Object.freeze({ ...DEFAULT_SELF_SERVE_LIMITS, ...supplied });
  for (const [name, value] of Object.entries(limits)) assert(integer(value) && value > 0, `Invalid self-serve limit ${name}`);
  return { serviceOrigin, pageOrigin, limits };
}

function rebindAccountRow(db, transaction, accountId, keyId) {
  assert(text(accountId) && ACCOUNT_KEY_ID_PATTERN.test(String(keyId || '')), 'Valid accountId and key:<hex24> required');
  return transaction(() => {
    const existing = db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(accountId);
    if (!existing) refuse('account_not_found', `No account found with id ${accountId}.`, 404);
    const targetSubject = subjectHashFor('reploid-root-key', keyId);
    const clash = db.prepare('SELECT id FROM self_serve_accounts WHERE subject=? AND id!=?').get(targetSubject, accountId);
    if (clash) refuse('subject_in_use', `Root key ${keyId} is already bound to account ${clash.id}.`, 409);
    db.prepare('UPDATE self_serve_accounts SET subject=? WHERE id=?').run(targetSubject, accountId);
    return db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(accountId);
  });
}

async function reconcileConfirmingPairingsOnOpen({ db, credits, debtFor, maxKeysPerAccount }) {
  const rows = db.prepare("SELECT * FROM self_serve_pairings WHERE state='confirming'").all();
  for (const pairing of rows) {
    const account = db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(pairing.account_id);
    const claim = pairing.claim ? JSON.parse(pairing.claim) : null;
    if (!account || !claim) continue;
    try {
      await finishConfirmingPairing({ db, credits, row: account, id: pairing.id, claim, debtFor, maxKeysPerAccount });
    } catch (error) {
      if (!(error instanceof SelfServeError) || !PERMANENT_ENROLL_CODES.has(error.code)) throw error;
    }
  }
}

function idempotentSameComputerClaim(pairing, body, credits, limits, now) {
  if (!pairing?.claim || !['claimed', 'confirming', 'confirmed'].includes(pairing.state)) return null;
  const existingClaim = JSON.parse(pairing.claim);
  if (existingClaim.participantId !== body.participantId) return null;
  if (pairing.state === 'claimed' && now() > pairing.expires_at) return null;
  if (pairing.state === 'confirmed') {
    if (now() > pairing.confirmed_at + limits.confirmedPollMs) return null;
    const enrolled = credits.enrollment.byPeer.get(body.participantId);
    if (!enrolled || enrolled.computerId !== pairing.account_id || enrolled.revokedAt !== undefined) return null;
  }
  return {
    pairingId: pairing.id,
    state: pairing.state,
    fingerprint: keyFingerprint(body.participantId),
    expiresAt: pairing.expires_at,
    ...(Number.isSafeInteger(existingClaim.bridgePort) ? { bridgePort: existingClaim.bridgePort } : {}),
    ...(pairing.expected_account_key_id ? { accountKeyId: pairing.expected_account_key_id } : {})
  };
}

function buildConfirmedPollResponse({ db, credits, network, pageOrigin, models, pairing, claim, limits, now }) {
  if (now() > pairing.confirmed_at + limits.confirmedPollMs) refuse('pairing_closed', 'This pairing finished; the computer already has its settings.', 410);
  const account = credits.enrollment.byId.get(pairing.account_id) ?? null;
  const active = account?.providers.some(item => item.participantId === claim.participantId && item.revokedAt === undefined);
  if (!active) refuse('computer_revoked', 'This computer was removed from the account.', 403);
  return {
    state: 'confirmed', computerId: account.id, accountLabel: account.name, name: claim.name,
    network: { serviceUrl: network.serviceUrl, signalingUrl: network.signalingUrl, roomId: network.roomId, roomToken: network.roomToken, ...(pageOrigin ? { pageOrigin } : {}) },
    policy: structuredClone(credits.policy), models: structuredClone(models),
    ...storedComputerGrantField(db, pairing.account_id, claim.participantId)
  };
}

function describePairingRow(row, now) {
  const claim = row.claim ? JSON.parse(row.claim) : null;
  const state = ['open', 'claimed'].includes(row.state) && now() > row.expires_at ? 'expired' : row.state;
  return {
    id: row.id, state, createdAt: row.created_at, expiresAt: row.expires_at,
    ...(claim ? { computer: { name: claim.name, participantId: claim.participantId, fingerprint: keyFingerprint(claim.participantId), bridgePort: claim.bridgePort ?? null } } : {}),
    ...(row.confirmed_at ? { confirmedAt: row.confirmed_at } : {})
  };
}

function buildAccountView({ db, credits, row, debtFor, now }) {
  const ledger = credits.enrollment.byId.get(row.id) ?? null;
  const snapshot = ledger ? credits.snapshot().accounts.find(account => account.id === row.id) : null;
  const debtLimit = ledger ? credits.debtLimitFor(row.id) : debtFor(!!row.verified);
  const balance = snapshot?.balance ?? 0, held = snapshot?.held ?? 0;
  const grants = grantsByComputer(db, row.id);
  return {
    schema: SELF_SERVE_SCHEMA,
    account: { id: row.id, label: row.label, createdAt: row.created_at, verified: !!row.verified },
    credits: { unit: credits.policy.unit, balance, held, available: balance - held, debtLimit, spendable: balance - held + debtLimit },
    computers: (ledger?.providers ?? []).map(provider => ({
      participantId: provider.participantId, fingerprint: keyFingerprint(provider.participantId), name: provider.name ?? null,
      ...(provider.revokedAt !== undefined ? { revokedAt: provider.revokedAt } : {}),
      ...(provider.revokedAt === undefined && grants.has(provider.participantId) ? { grant: grants.get(provider.participantId) } : {})
    })),
    pairings: db.prepare("SELECT * FROM self_serve_pairings WHERE account_id=? AND state IN ('open','claimed','confirming') ORDER BY created_at DESC")
      .all(row.id).map(item => describePairingRow(item, now)).filter(pairing => pairing.state !== 'expired')
  };
}

/**
 * @param {object} input
 * @param {object} input.credits an open-enrollment ledger from openFleetCredits({ openEnrollment: true })
 * @param {string} input.file absolute SQLite path for accounts, pairing codes, grants, replay and rate counters
 * @param {object} input.network what a confirmed computer needs to serve: serviceUrl, signalingUrl, roomId, roomToken,
 *   and optionally pageOrigin, the page that uses this service when the service is on another origin
 * @param {object} input.starterDebt the debt limit a new account starts with: { verified, unverified }
 * @param {object[]} [input.models] models this service credits, published to paired computers
 * @param {'invite'|'open'} [input.accountCreation] invite codes are required unless this says 'open'
 * @param {'reploid-root-key'|'test'|'custom'} [input.authMode] published client auth mode
 */
export async function openSelfServeFleet({ credits, file, network, starterDebt, models = [], limits: supplied = {},
  accountCreation = 'invite', authMode = 'reploid-root-key', now = Date.now, randomBytes = cryptoRandomBytes }) {
  const { serviceOrigin, pageOrigin, limits } = validateSelfServeOptions({ credits, accountCreation, file, network, starterDebt, supplied });
  const joinCommand = code => `npx reploid join ${code}${serviceOrigin === DEFAULT_SERVICE_ORIGIN ? '' : ` --service ${serviceOrigin}`}`;

  const db = await openSelfServeDatabase(file);
  const invites = inviteStore(db, { now, randomBytes, ttlMs: limits.inviteTtlMs });
  const serializeAccount = createKeyedSerializer();
  const transaction = work => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = work(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const replayStore = createSqliteReplayStore(db, transaction);

  const limit = (key, windowMs, max, message) => transaction(() => {
    const window = Math.floor(now() / windowMs);
    db.prepare('DELETE FROM self_serve_rate WHERE window < ? AND key = ?').run(window, key);
    const row = db.prepare('SELECT count FROM self_serve_rate WHERE key=? AND window=?').get(key, window);
    if ((row?.count ?? 0) >= max) refuse('rate_limited', message, 429);
    db.prepare('INSERT INTO self_serve_rate VALUES (?,?,1) ON CONFLICT(key, window) DO UPDATE SET count=count+1').run(key, window);
  });

  const subjectKey = session => subjectHashFor(session.issuer, session.subject);
  const accountRow = session => db.prepare('SELECT * FROM self_serve_accounts WHERE subject=?').get(subjectKey(session));
  const requireAccount = session => accountRow(session) ?? refuse('account_required', 'Create your Reploid account first.', 404);
  const pairingRow = id => db.prepare('SELECT * FROM self_serve_pairings WHERE id=?').get(id);
  const debtFor = verified => verified ? starterDebt.verified : starterDebt.unverified;
  const ledgerAccount = id => credits.enrollment.byId.get(id) ?? null;

  await reconcileConfirmingPairingsOnOpen({ db, credits, debtFor, maxKeysPerAccount: limits.maxKeysPerAccount });

  const upgrade = (row, session) => serializeAccount(row.id, async () => {
    let latest = db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(row.id) ?? row;
    if (!latest.verified && session.verified) {
      const debtSeq = credits.enrollment.byId.has(latest.id) ? credits.enrollmentLog(latest.id).length : 0;
      db.prepare('UPDATE self_serve_accounts SET verified=1, pending_debt_limit=?, pending_debt_seq=? WHERE id=?').run(starterDebt.verified, debtSeq, latest.id);
      latest = { ...latest, verified: 1, pending_debt_limit: starterDebt.verified, pending_debt_seq: debtSeq };
    }
    return reconcilePendingDebtLimit({ db, credits, row: latest });
  });

  const describePairing = row => describePairingRow(row, now);
  const accountView = row => buildAccountView({ db, credits, row, debtFor, now });
  const verifyHostSignature = (body, signature, publicJwk) => verifySignedHostRequest(body, signature, publicJwk, now, limits.maxClockSkewMs);

  return Object.freeze({
    limits,
    accountCreation,
    authMode,
    replayStore,
    client() {
      const policy = credits.policy;
      return { schema: SELF_SERVE_SCHEMA, available: true, accountCreation, authMode,
        policy: { unit: policy.unit, version: policy.version, creditsPerOutputToken: policy.creditsPerOutputToken,
          maxOutputTokens: policy.maxOutputTokens, maxDebt: policy.maxDebt, maxTotalDebt: policy.maxTotalDebt ?? null },
        starterDebt: { verified: starterDebt.verified, unverified: starterDebt.unverified },
        pairing: { ttlMs: limits.pairingTtlMs, command: 'npx reploid join' },
        models: models.map(model => ({ id: model.id, identity: model.identity })) };
    },

    async createAccount(session, { client = 'unknown', invite = null } = {}) {
      const existing = accountRow(session);
      if (existing) {
        const redeemed = await redeemInviteOnExisting({ db, invites, transaction, credits, starterDebt, existing, invite, limit, client, limits, serializeAccount });
        return accountView(await upgrade(redeemed, session));
      }
      const code = normalizeInviteInput(invite, accountCreation === 'invite');
      limit(`account:${client}`, 3600000, limits.accountsPerClientPerHour, 'Too many new accounts from this network. Try again later.');
      const id = `acct-${randomBytes(12).toString('hex')}`;
      const label = `Reploid account ${id.slice(5, 9).toUpperCase()}`;
      const verified = session.verified || Boolean(code) ? 1 : 0;
      try {
        transaction(() => {
          if (code && !invites.redeemable(code)) refuse('invite_invalid', 'That invite code is not valid. Codes work once and expire.', 403);
          db.prepare('INSERT INTO self_serve_accounts (id, subject, created_at, verified, label, pending_debt_limit) VALUES (?,?,?,?,?,NULL)').run(id, subjectKey(session), now(), verified, label);
          if (code) invites.spend(code, id);
        });
      } catch (error) {
        if (error instanceof SelfServeError || !accountRow(session)) throw error;
      }
      return accountView(accountRow(session));
    },

    rebindAccountSubject: (accountId, keyId) => accountView(rebindAccountRow(db, transaction, accountId, keyId)),
    createInvite: options => invites.create(options),
    invites: () => invites.list(),
    revokeInvite: id => invites.revoke(id),

    async account(session) { return accountView(await upgrade(requireAccount(session), session)); },

    createPairing(session) {
      const row = requireAccount(session);
      const keys = ledgerAccount(row.id)?.providers.filter(provider => provider.revokedAt === undefined).length ?? 0;
      if (keys >= limits.maxKeysPerAccount) refuse('too_many_computers', `This account already has ${keys} computers. Remove one first.`, 409);
      const open = db.prepare("SELECT COUNT(*) AS count FROM self_serve_pairings WHERE account_id=? AND state IN ('open','claimed','confirming') AND expires_at>?")
        .get(row.id, now()).count;
      if (open >= limits.maxOpenPairings) refuse('too_many_pairings', 'Finish or cancel an open pairing code first.', 409);
      limit(`pairing:${row.id}`, 3600000, limits.pairingsPerAccountPerHour, 'Too many pairing codes this hour. Try again later.');
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomCode(randomBytes);
        const id = `pair-${randomUUID()}`, createdAt = now();
        try {
          db.prepare("INSERT INTO self_serve_pairings (id, account_id, code_hash, created_at, expires_at, state, claim, confirmed_at, expected_account_key_id) VALUES (?,?,?,?,?,'open',NULL,NULL,?)")
            .run(id, row.id, sha256(code), createdAt, createdAt + limits.pairingTtlMs, session.keyId ?? null);
          return { ...describePairing(pairingRow(id)), code, command: joinCommand(code) };
        } catch (error) { if (!/UNIQUE/.test(error.message)) throw error; }
      }
      refuse('pairing_unavailable', 'Could not create a pairing code. Try again.', 503);
    },

    pairing(session, id) {
      const row = requireAccount(session), pairing = pairingRow(id);
      if (!pairing || pairing.account_id !== row.id) refuse('pairing_not_found', 'No such pairing code on this account.', 404);
      return describePairing(pairing);
    },

    async cancelPairing(session, id) {
      const row = requireAccount(session);
      return serializeAccount(row.id, () => {
        const pairing = pairingRow(id);
        if (!pairing || pairing.account_id !== row.id) refuse('pairing_not_found', 'No such pairing code on this account.', 404);
        if (['open', 'claimed'].includes(pairing.state)) db.prepare("UPDATE self_serve_pairings SET state='cancelled' WHERE id=?").run(id);
        return describePairing(pairingRow(id));
      });
    },

    async claim(envelope, { client = 'unknown' } = {}) {
      limit(`claim:${client}`, 600000, limits.claimsPerClientPerTenMinutes, 'Too many pairing attempts from this network. Wait a few minutes.');
      const { signature, ...body } = envelope ?? {};
      const code = normalizePairingCode(body.code);
      assert(body.schema === PAIRING_CLAIM_SCHEMA && code && text(body.participantId) && text(body.nonce) && Number.isSafeInteger(body.at)
        && typeof body.name === 'string' && body.name.trim().length > 0 && body.name.length <= 64
        && (body.bridgePort === null || Number.isSafeInteger(body.bridgePort) && body.bridgePort >= 1024 && body.bridgePort <= 65535),
      'Invalid pairing claim');
      const publicJwk = await verifyHostSignature({ ...body, code: body.code }, signature, body.publicJwk);
      return transaction(() => {
        const pairing = db.prepare('SELECT * FROM self_serve_pairings WHERE code_hash=?').get(sha256(code));
        const resumed = idempotentSameComputerClaim(pairing, body, credits, limits, now);
        if (resumed) return resumed;
        if (credits.enrollment.byPeer.has(body.participantId)) refuse('key_enrolled', 'This computer is already paired with an account.', 409);
        if (!pairing || pairing.state !== 'open' || now() > pairing.expires_at) {
          refuse('pairing_code_invalid', 'That code is not valid. Codes work once and expire after ten minutes; make a new one in your browser.', 404);
        }
        const claim = { participantId: body.participantId, publicJwk, name: body.name.trim(), bridgePort: body.bridgePort, claimedAt: now() };
        db.prepare("UPDATE self_serve_pairings SET state='claimed', claim=? WHERE id=?").run(JSON.stringify(claim), pairing.id);
        return {
          pairingId: pairing.id,
          state: 'claimed',
          fingerprint: keyFingerprint(body.participantId),
          expiresAt: pairing.expires_at,
          ...(pairing.expected_account_key_id ? { accountKeyId: pairing.expected_account_key_id } : {})
        };
      });
    },

    async confirm(session, id, { fingerprint, grant } = {}) {
      const row = requireAccount(session);
      return serializeAccount(row.id, async () => {
        const pairing = pairingRow(id);
        if (!pairing || pairing.account_id !== row.id) refuse('pairing_not_found', 'No such pairing code on this account.', 404);
        if (pairing.state === 'confirmed') return describePairing(pairing);
        if (pairing.state !== 'claimed' && pairing.state !== 'confirming') {
          refuse('pairing_not_claimed', 'No computer has claimed this code yet, or it expired.', 409);
        }
        if (pairing.state === 'claimed' && now() > pairing.expires_at) {
          refuse('pairing_not_claimed', 'No computer has claimed this code yet, or it expired.', 409);
        }
        const claim = JSON.parse(pairing.claim);
        if (fingerprint !== keyFingerprint(claim.participantId)) refuse('fingerprint_mismatch', 'The fingerprint does not match the computer that claimed this code.', 409);
        const grantJson = pairing.state === 'confirming'
          ? null
          : await verifyPairingGrant(grant, session, pairing.expected_account_key_id, claim.participantId);
        stagePairingConfirmation({ db, transaction, credits, row, id, claim, grantJson, confirmedAt: now(), now, maxKeysPerAccount: limits.maxKeysPerAccount });
        await finishConfirmingPairing({ db, credits, row, id, claim, debtFor, maxKeysPerAccount: limits.maxKeysPerAccount });
        return describePairing(pairingRow(id));
      });
    },

    async poll(envelope, { client = 'unknown' } = {}) {
      limit(`poll:${client}`, 60000, limits.pollsPerClientPerMinute, 'Polling too often.');
      const { signature, ...body } = envelope ?? {};
      assert(body.schema === PAIRING_POLL_SCHEMA && text(body.pairingId) && text(body.participantId) && text(body.nonce)
        && Number.isSafeInteger(body.at), 'Invalid pairing poll');
      let pairing = pairingRow(body.pairingId);
      const claim = pairing?.claim ? JSON.parse(pairing.claim) : null;
      if (!claim || claim.participantId !== body.participantId) refuse('pairing_not_found', 'No pairing claimed by this computer.', 404);
      await verifyHostSignature(body, signature, claim.publicJwk);
      if (pairing.state === 'confirming') {
        const row = db.prepare('SELECT * FROM self_serve_accounts WHERE id=?').get(pairing.account_id);
        await serializeAccount(pairing.account_id, () => finishConfirmingPairing({ db, credits, row, id: pairing.id, claim, debtFor, maxKeysPerAccount: limits.maxKeysPerAccount }));
        pairing = pairingRow(body.pairingId);
      }
      const described = describePairing(pairing);
      if (described.state === 'confirmed') {
        return buildConfirmedPollResponse({ db, credits, network, pageOrigin, models, pairing, claim, limits, now });
      }
      return { state: described.state };
    },

    statement(session) {
      const row = requireAccount(session);
      if (!ledgerAccount(row.id)) refuse('no_computers', 'Pair a computer first; the account has no credit activity yet.', 404);
      return credits.statement(row.id);
    },

    async revoke(session, participantId) {
      const row = requireAccount(session);
      return serializeAccount(row.id, async () => {
        const account = ledgerAccount(row.id);
        const provider = account?.providers.find(item => item.participantId === participantId && item.revokedAt === undefined);
        if (!provider) refuse('computer_not_found', 'No such computer on this account.', 404);
        await credits.revokeKey(row.id, participantId);
        db.prepare('DELETE FROM self_serve_computer_grants WHERE account_id=? AND participant_id=?').run(row.id, participantId);
        return accountView(row);
      });
    },

    close() { db.close(); }
  });
}
