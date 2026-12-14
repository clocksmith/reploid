/**
 * Single-use invite codes for new self-serve accounts (self-serve.js), and the operator's tool for making them.
 *
 * An invite is a code in the pairing alphabet (40 random bits, shown as XXXX-XXXX). Only its SHA-256 is stored, in
 * the accounts database, so a code is shown once, when it is made. Invites are made on the ledger's own machine
 * and are never reachable over HTTP:
 *
 *   node server/fleet/invites.js /absolute/accounts.sqlite create [--count 3] [--days 14] [--note "for Sam"]
 *   node server/fleet/invites.js /absolute/accounts.sqlite list
 *   node server/fleet/invites.js /absolute/accounts.sqlite revoke inv-1a2b3c4d
 *
 * The tool touches only the invites table of an accounts file the service has already created; it refuses a
 * missing file, so a mistyped path cannot print codes the service will never accept. It does not open the credit
 * ledger, so it is safe to run beside the service.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes as cryptoRandomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { assert } from './contract.js';

export const DEFAULT_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** Crockford base32 without I, L, O and U: 40 bits in eight characters, read aloud without ambiguity. */
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const sha256 = value => createHash('sha256').update(value).digest('hex');

/** A fresh XXXX-XXXX code: 40 random bits. */
export function randomCode(randomBytes = cryptoRandomBytes) {
  const raw = [...randomBytes(8)].map(byte => CODE_ALPHABET[byte % 32]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** The invites table on an open accounts database. `redeemable` and `spend` run inside the caller's transaction. */
export function inviteStore(db, { now = Date.now, randomBytes = cryptoRandomBytes, ttlMs = DEFAULT_INVITE_TTL_MS } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS self_serve_invites (id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, note TEXT NOT NULL, used_at INTEGER, account_id TEXT, revoked_at INTEGER);`);
  const state = row => {
    if (row.used_at !== null) return 'used';
    if (row.revoked_at !== null) return 'revoked';
    return now() > row.expires_at ? 'expired' : 'open';
  };
  return {
    /** A new code, shown once. `ttlMs` overrides the store's lifetime for this code. */
    create({ note = '', ttlMs: lifetime = ttlMs } = {}) {
      assert(typeof note === 'string' && note.length <= 120, 'Invite note must be at most 120 characters');
      assert(Number.isSafeInteger(lifetime) && lifetime > 0, 'Invite lifetime must be a positive number of milliseconds');
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomCode(randomBytes), id = `inv-${randomBytes(4).toString('hex')}`, createdAt = now();
        try {
          db.prepare('INSERT INTO self_serve_invites VALUES (?,?,?,?,?,NULL,NULL,NULL)').run(id, sha256(code), createdAt, createdAt + lifetime, note);
          return { id, code, createdAt, expiresAt: createdAt + lifetime, note };
        } catch (error) { if (!/UNIQUE/.test(error.message)) throw error; }
      }
      throw Error('Could not create an invite code. Try again.');
    },
    /** True when this normalized code names an invite that is unused, unrevoked and unexpired. */
    redeemable(code) {
      const row = db.prepare('SELECT used_at, revoked_at, expires_at FROM self_serve_invites WHERE code_hash=?').get(sha256(code));
      return Boolean(row) && state(row) === 'open';
    },
    spend(code, accountId) {
      db.prepare('UPDATE self_serve_invites SET used_at=?, account_id=? WHERE code_hash=?').run(now(), accountId, sha256(code));
    },
    /** Withdraw an unused invite by its ID. True when it was open or expired and is now revoked. */
    revoke(id) {
      return db.prepare('UPDATE self_serve_invites SET revoked_at=? WHERE id=? AND used_at IS NULL AND revoked_at IS NULL').run(now(), String(id)).changes === 1;
    },
    /** Every invite without its code, newest first. */
    list() {
      return db.prepare('SELECT * FROM self_serve_invites ORDER BY created_at DESC, id').all().map(row => ({
        id: row.id, state: state(row), createdAt: row.created_at, expiresAt: row.expires_at, note: row.note,
        ...(row.used_at !== null ? { usedAt: row.used_at, accountId: row.account_id } : {}),
        ...(row.revoked_at !== null ? { revokedAt: row.revoked_at } : {})
      }));
    }
  };
}

const USAGE = 'Usage: node server/fleet/invites.js /absolute/accounts.sqlite create [--count 1-100] [--days 1-90] [--note text] | list | revoke inv-ID';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals: [file, command, target] } = parseArgs({ allowPositionals: true,
    options: { count: { type: 'string', default: '1' }, days: { type: 'string', default: '14' }, note: { type: 'string', default: '' } } });
  const count = Number(values.count), days = Number(values.days);
  assert(file && path.isAbsolute(file) && ['create', 'list', 'revoke'].includes(command), USAGE);
  assert(Number.isSafeInteger(count) && count >= 1 && count <= 100 && Number.isSafeInteger(days) && days >= 1 && days <= 90, USAGE);
  assert(command !== 'revoke' || /^inv-[0-9a-f]{8}$/.test(target ?? ''), USAGE);
  assert(existsSync(file), `No accounts file at ${file}. Start the self-serve service once first; it creates the file.`);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
    assert(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='self_serve_accounts'").get(),
      `${file} is not a self-serve accounts file`);
    const store = inviteStore(db);
    let result;
    if (command === 'list') result = store.list();
    else if (command === 'revoke') {
      assert(store.revoke(target), `No unused invite ${target}`);
      result = store.list().find(invite => invite.id === target);
    } else result = Array.from({ length: count }, () => store.create({ note: values.note, ttlMs: days * 24 * 60 * 60 * 1000 }));
    console.log(JSON.stringify(result, null, 2));
  } finally { db.close(); }
}
