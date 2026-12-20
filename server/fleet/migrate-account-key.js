#!/usr/bin/env node
/**
 * Operator-only offline migration tool for rebinding an existing self-serve account in `accounts.sqlite`
 * (for example, a legacy Firebase-authenticated pilot account) to a decentralized root key ID (`key:<hex24>`).
 * Balances, debt limits, and enrolled computer keys in `credits.sqlite` remain untouched.
 *
 * Usage:
 *   node server/fleet/migrate-account-key.js /absolute/accounts.sqlite list
 *   node server/fleet/migrate-account-key.js /absolute/accounts.sqlite rebind <acct-id> <key:hex24>
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { subjectHashFor } from './self-serve.js';
import { ACCOUNT_KEY_ID_PATTERN } from '../../shared/pool/fleet-pairing-records.js';

const assert = (ok, message) => { if (!ok) throw Error(message); };

export async function runAccountMigration(argv = process.argv.slice(2), { log = console.log } = {}) {
  const [file, command, accountId, keyId] = argv;
  assert(file && path.isAbsolute(file), 'Usage: node server/fleet/migrate-account-key.js /absolute/accounts.sqlite <list|rebind acct-id key:hex24>');
  assert(await fs.access(file).then(() => true, () => false), `Accounts database does not exist: ${file}`);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  try {
    if (command === 'list') {
      const rows = db.prepare('SELECT id, label, verified, created_at FROM self_serve_accounts ORDER BY created_at ASC').all();
      for (const row of rows) {
        log(`${row.id}  ${row.label}  verified=${Boolean(row.verified)}  created=${new Date(row.created_at).toISOString()}`);
      }
      return rows;
    }
    if (command === 'rebind') {
      assert(accountId && ACCOUNT_KEY_ID_PATTERN.test(String(keyId || '')), 'rebind requires <acct-id> and <key:24-hex-chars>');
      const targetSubject = subjectHashFor('reploid-root-key', keyId);
      db.exec('BEGIN IMMEDIATE');
      try {
        const existing = db.prepare('SELECT id, label FROM self_serve_accounts WHERE id=?').get(accountId);
        assert(existing, `No account found with id ${accountId}`);
        const clash = db.prepare('SELECT id FROM self_serve_accounts WHERE subject=? AND id!=?').get(targetSubject, accountId);
        assert(!clash, `Root key ${keyId} is already bound to account ${clash?.id}`);
        db.prepare('UPDATE self_serve_accounts SET subject=? WHERE id=?').run(targetSubject, accountId);
        db.exec('COMMIT');
        log(`Rebound ${existing.id} (${existing.label}) to ${keyId}.`);
        return { id: existing.id, keyId };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    throw Error('Command must be "list" or "rebind".');
  } finally {
    db.close();
  }
}

const entered = (() => { try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (entered) {
  try { await runAccountMigration(); }
  catch (cause) { console.error(cause.message); process.exitCode = 1; }
}
