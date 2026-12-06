/** Durable admission fences, time-bounded result replay, and text-free served metadata. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { constants } from 'node:fs';

export const DEFAULT_RESULT_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_HISTORY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const EXTRA_COLUMNS = [
  ['created_at', 'INTEGER'],
  ['finished_at', 'INTEGER'],
  ['metadata', 'TEXT'],
  ['outcome_expires_at', 'INTEGER'],
];

const finiteNonNeg = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const countOrNull = value => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const safeAscii = (value, limit = 160) => {
  if (typeof value !== 'string' || !value) return null;
  return value.replace(/[^\x20-\x7e]/g, '?').slice(0, limit);
};
const firstCount = (...values) => values.map(countOrNull).find(value => value !== null) ?? null;
const firstAscii = (limit, ...values) => values.map(v => safeAscii(v, limit)).find(Boolean) ?? null;

function extractTimings(response) {
  const source = response?.timing ?? response?.execution?.timing ?? response?.completion?.timing ?? null;
  if (!source || typeof source !== 'object') return null;
  const timings = {
    prefillMs: finiteNonNeg(source.prefillMs),
    decodeMs: finiteNonNeg(source.decodeMs),
    firstTokenMs: finiteNonNeg(source.firstTokenMs),
    totalMs: finiteNonNeg(source.totalMs),
    reusedPrefixTokens: countOrNull(source.reusedPrefixTokens),
    prefillComputedTokens: countOrNull(source.prefillComputedTokens),
  };
  return Object.values(timings).some(value => value !== null) ? timings : null;
}

function extractReceiptSummary(receipt) {
  if (!receipt || typeof receipt !== 'object') return null;
  return {
    receiptId: safeAscii(receipt.receiptId, 128),
    version: countOrNull(receipt.version),
    status: safeAscii(receipt.status, 32),
    timestamp: countOrNull(receipt.timestamp),
  };
}

function classifyOutcome(outcome, payload) {
  if (outcome?.type === 'reploid:generation-result') return 'completed';
  if (outcome?.type === 'reploid:generation-error') return safeAscii(payload?.terminal?.status, 32) || 'failed';
  return 'unknown';
}

function extractOutcomeFields(binding, outcome) {
  const b = binding || {};
  const p = outcome ? (outcome.payload || {}) : {};
  const r = p.response || {};
  const c = r.completion || {};
  const rc = p.receipt || {};
  const t = p.terminal || {};
  return { b, p, r, c, rc, t };
}

export function summarizeGenerationOutcome(binding, outcome, finishedAt = null) {
  const { b, p, r, c, rc, t } = extractOutcomeFields(binding, outcome);
  const failed = outcome && outcome.type === 'reploid:generation-error';
  return {
    requestId: safeAscii(b.requestId, 256),
    provider: safeAscii(b.provider, 256),
    consumer: safeAscii(b.consumer, 256),
    modelId: firstAscii(256, r.model, rc.model, b.modelId),
    modelIdentity: firstAscii(128, r.modelIdentity, rc.modelIdentity, b.modelIdentity),
    outcome: classifyOutcome(outcome, p),
    stopReason: firstAscii(64, c.stopReason, rc.stopReason),
    error: failed ? firstAscii(160, p.code, p.error) : null,
    inputTokens: firstCount(c.promptTokenCount, rc.inputTokens),
    outputTokens: firstCount(c.generatedTokenCount, rc.outputTokens),
    timings: extractTimings(r),
    receipt: extractReceiptSummary(p.receipt),
    finishedAt: firstCount(finishedAt, rc.timestamp, t.timestamp),
  };
}

function ensureColumns(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(generation)').all().map(column => column.name));
  for (const [name, type] of EXTRA_COLUMNS) {
    if (!existing.has(name)) db.exec(`ALTER TABLE generation ADD COLUMN ${name} ${type}`);
  }
}

function backfillLegacyRows(db, resultTtlMs, currentMs) {
  const rows = db.prepare('SELECT rowid, binding, outcome, finished_at FROM generation WHERE finished = 1 AND metadata IS NULL AND outcome IS NOT NULL').all();
  if (!rows.length) return;
  const stmt = db.prepare('UPDATE generation SET metadata = ?, finished_at = COALESCE(finished_at, ?), outcome_expires_at = COALESCE(outcome_expires_at, ?) WHERE rowid = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      const binding = JSON.parse(row.binding);
      const outcome = JSON.parse(row.outcome);
      const summary = summarizeGenerationOutcome(binding, outcome, row.finished_at ?? null);
      const resolvedFinishedAt = summary.finishedAt ?? currentMs;
      stmt.run(JSON.stringify(summary), summary.finishedAt, resolvedFinishedAt + resultTtlMs, row.rowid);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw error;
  }
}

function pruneJournal(db, currentMs, historyTtlMs) {
  db.prepare('UPDATE generation SET outcome = NULL, outcome_expires_at = NULL WHERE outcome IS NOT NULL AND outcome_expires_at IS NOT NULL AND outcome_expires_at <= ?').run(currentMs);
  db.prepare('UPDATE generation SET metadata = NULL WHERE metadata IS NOT NULL AND finished_at IS NOT NULL AND finished_at <= ?').run(currentMs - historyTtlMs);
}

function validateLimits({ file, maxResults, maxResultBytes, resultTtlMs, historyTtlMs }) {
  if (!path.isAbsolute(file) || !Number.isSafeInteger(maxResults) || maxResults < 1
    || !Number.isSafeInteger(maxResultBytes) || maxResultBytes < 1
    || !Number.isSafeInteger(resultTtlMs) || resultTtlMs < 1
    || !Number.isSafeInteger(historyTtlMs) || historyTtlMs < 1) {
    throw Error('Explicit generation journal limits required');
  }
}

function createJournalSweeper({ db, historyTtlMs, now, isClosed }) {
  let sweepTimer = null;
  const clearSweep = () => { if (sweepTimer) { clearTimeout(sweepTimer); sweepTimer = null; } };
  const rescheduleRetry = () => {
    if (isClosed() || sweepTimer) return;
    sweepTimer = setTimeout(() => { sweepTimer = null; if (!isClosed()) runSweep(); }, 5000);
    sweepTimer.unref();
  };
  const scheduleSweep = () => {
    clearSweep();
    if (isClosed()) return;
    const row = db.prepare('SELECT MIN(outcome_expires_at) AS next FROM generation WHERE outcome IS NOT NULL AND outcome_expires_at IS NOT NULL').get();
    if (!Number.isSafeInteger(row?.next)) return;
    sweepTimer = setTimeout(() => { sweepTimer = null; if (!isClosed()) runSweep(); }, Math.max(1, Math.min(row.next - now(), 2_147_483_647)));
    sweepTimer.unref();
  };
  const runSweep = () => { try { pruneJournal(db, now(), historyTtlMs); scheduleSweep(); } catch { rescheduleRetry(); } };
  return { clearSweep, scheduleSweep };
}

export async function openNativeGenerationJournal({ file, maxResults, maxResultBytes,
  resultTtlMs = DEFAULT_RESULT_TTL_MS, historyTtlMs = DEFAULT_HISTORY_TTL_MS, now = () => Date.now() }) {
  validateLimits({ file, maxResults, maxResultBytes, resultTtlMs, historyTtlMs });
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const handle = await fs.open(file, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try { if (!(await handle.stat()).isFile()) throw Error('Generation journal must be a regular file'); }
  finally { await handle.close(); }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  let closed = false;
  const { clearSweep, scheduleSweep } = createJournalSweeper({ db, historyTtlMs, now, isClosed: () => closed });
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS generation (id TEXT PRIMARY KEY, binding TEXT NOT NULL, outcome TEXT, finished INTEGER NOT NULL DEFAULT 0)');
    ensureColumns(db);
    backfillLegacyRows(db, resultTtlMs, now());
    pruneJournal(db, now(), historyTtlMs);
    scheduleSweep();
  } catch (error) {
    closed = true;
    clearSweep();
    try { db.close(); } catch { /* already closed */ }
    throw error;
  }
  const key = binding => JSON.stringify([binding.provider, binding.consumer, binding.requestId]);
  return Object.freeze({
    async get(binding) {
      pruneJournal(db, now(), historyTtlMs);
      const row = db.prepare('SELECT binding, outcome FROM generation WHERE id = ?').get(key(binding));
      scheduleSweep();
      return row ? { binding: JSON.parse(row.binding), outcome: row.outcome ? JSON.parse(row.outcome) : null } : null;
    },
    async unfinished() {
      return db.prepare('SELECT binding FROM generation WHERE finished = 0 ORDER BY rowid ASC').all()
        .map(row => JSON.parse(row.binding));
    },
    async claim(binding) {
      return db.prepare('INSERT OR IGNORE INTO generation (id, binding, created_at) VALUES (?, ?, ?)')
        .run(key(binding), JSON.stringify(binding), now()).changes === 1;
    },
    async finish(binding, outcome) {
      const serialized = JSON.stringify(outcome);
      if (Buffer.byteLength(serialized) > maxResultBytes) throw Error('Generation recovery result exceeds retained byte limit');
      const currentMs = now();
      const metadata = JSON.stringify(summarizeGenerationOutcome(binding, outcome, currentMs));
      const expiresAt = currentMs + resultTtlMs;
      db.exec('BEGIN IMMEDIATE');
      try {
        const changed = db.prepare('UPDATE generation SET outcome = ?, finished = 1, finished_at = ?, metadata = ?, outcome_expires_at = ? WHERE id = ? AND finished = 0')
          .run(serialized, currentMs, metadata, expiresAt, key(binding));
        if (changed.changes !== 1) throw Error('Generation missing or already finished');
        // Keep admission fences when pruning result bodies. A replay cannot execute again.
        db.prepare('UPDATE generation SET outcome = NULL, outcome_expires_at = NULL WHERE outcome IS NOT NULL AND outcome_expires_at IS NOT NULL AND outcome_expires_at <= ?').run(currentMs);
        db.prepare('UPDATE generation SET outcome = NULL, outcome_expires_at = NULL WHERE outcome IS NOT NULL AND rowid NOT IN '
          + '(SELECT rowid FROM generation WHERE outcome IS NOT NULL ORDER BY rowid DESC LIMIT ?)').run(maxResults);
        db.prepare('UPDATE generation SET metadata = NULL WHERE metadata IS NOT NULL AND finished_at IS NOT NULL AND finished_at <= ?').run(currentMs - historyTtlMs);
        db.exec('COMMIT');
      } catch (error) { try { db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw error; }
      scheduleSweep();
    },
    close() { clearSweep(); if (!closed) { closed = true; db.close(); } }
  });
}
