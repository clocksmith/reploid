/**
 * Single-use invite codes for new self-serve accounts (self-serve.js), and the operator's tool for making them.
 *
 * An invite is a code in the pairing alphabet (40 random bits, shown as XXXX-XXXX). Only its SHA-256 is stored, in
 * the accounts database, so a code is shown once, when it is made. Invites are made on the ledger's own machine
 * and are never reachable over HTTP:
 *
 *   node server/fleet/invites.js /absolute/accounts.sqlite create [--count 3] [--note "for Sam"]
 *   node server/fleet/invites.js /absolute/accounts.sqlite list
 *
 * The tool touches only the invites table of the accounts file; it does not open the credit ledger, so it is safe
 * to run beside the service.
 */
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
  db.exec(`CREATE TABLE IF NOT EXISTS self_serve_invites (code_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL, note TEXT NOT NULL, used_at INTEGER, account_id TEXT);`);
  return {
    create({ note = '' } = {}) {
      assert(typeof note === 'string' && note.length <= 120, 'Invite note must be at most 120 characters');
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = randomCode(randomBytes), createdAt = now();
        try {
          db.prepare('INSERT INTO self_serve_invites VALUES (?,?,?,?,NULL,NULL)').run(sha256(code), createdAt, createdAt + ttlMs, note);
          return { code, createdAt, expiresAt: createdAt + ttlMs, note };
        } catch (error) { if (!/UNIQUE/.test(error.message)) throw error; }
      }
      throw Error('Could not create an invite code. Try again.');
    },
    /** True when this normalized code names an invite that is unused and unexpired. */
    redeemable(code) {
      const row = db.prepare('SELECT used_at, expires_at FROM self_serve_invites WHERE code_hash=?').get(sha256(code));
      return Boolean(row) && row.used_at === null && now() <= row.expires_at;
    },
    spend(code, accountId) {
      db.prepare('UPDATE self_serve_invites SET used_at=?, account_id=? WHERE code_hash=?').run(now(), accountId, sha256(code));
    },
    /** Every invite without its code, newest first. */
    list() {
      return db.prepare('SELECT created_at, expires_at, note, used_at, account_id FROM self_serve_invites ORDER BY created_at DESC').all()
        .map(row => {
          const invite = { createdAt: row.created_at, expiresAt: row.expires_at, note: row.note };
          if (row.used_at !== null) return { ...invite, state: 'used', usedAt: row.used_at, accountId: row.account_id };
          return { ...invite, state: now() > row.expires_at ? 'expired' : 'open' };
        });
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals: [file, command] } = parseArgs({ allowPositionals: true,
    options: { count: { type: 'string', default: '1' }, note: { type: 'string', default: '' } } });
  const count = Number(values.count);
  assert(file && path.isAbsolute(file) && ['create', 'list'].includes(command) && Number.isSafeInteger(count) && count >= 1 && count <= 100,
    'Usage: node server/fleet/invites.js /absolute/accounts.sqlite create [--count 1-100] [--note text] | list');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA journal_mode=WAL;');
    const store = inviteStore(db);
    const result = command === 'list' ? store.list() : Array.from({ length: count }, () => store.create({ note: values.note }));
    console.log(JSON.stringify(result, null, 2));
  } finally { db.close(); }
}
