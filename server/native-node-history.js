/** Read-only inspection of served generation metadata and timings from local SQLite journals. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { summarizeGenerationOutcome } from './native-generation-journal.js';

export const HISTORY_SCHEMA = 'reploid.history/v1';
export const HISTORY_DEFAULT_LIMIT = 20;
export const HISTORY_MAX_LIMIT = 500;
export const HISTORY_DEFAULT_DAYS = 30;
export const HISTORY_MAX_DAYS = 3650;

const DAY_MS = 24 * 60 * 60 * 1000;
const JOURNAL_FILENAMES = ['generation-journal.sqlite', 'generation.sqlite'];

const plain = (value, limit = 64) => (
  typeof value === 'string' && value ? value.replace(/[^\x20-\x7e]/g, '?').slice(0, limit) : null
);
const shortId = (value, limit = 14) => {
  const clean = plain(value, 256);
  if (!clean) return '-';
  return clean.length <= limit ? clean : clean.slice(0, limit - 3) + '...';
};
const formatDuration = ms => {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
};
const formatTimestamp = ms => {
  if (!Number.isSafeInteger(ms) || ms < 0) return '-';
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + 'Z';
};

function resolveSearchDir({ home, state, identityFile }) {
  if (identityFile) return path.dirname(path.resolve(identityFile));
  if (state) return path.resolve(state);
  return path.join(home, '.reploid');
}

export function resolveServedJournalPaths({ home, journal, state, identityFile, exists = existsSync }) {
  if (journal) {
    const resolved = path.resolve(journal);
    if (!exists(resolved)) throw Error(`Journal file not found: ${resolved}`);
    return { journals: [resolved], searchDir: path.dirname(resolved) };
  }
  const searchDir = resolveSearchDir({ home, state, identityFile });
  const journals = JOURNAL_FILENAMES
    .map(name => path.join(searchDir, name))
    .filter(file => exists(file));
  return { journals, searchDir };
}

function classifyBodyState(row, finished, hasOutcome, now) {
  if (!finished) return 'none';
  if (!hasOutcome) return 'pruned';
  if (Number.isSafeInteger(row.outcome_expires_at) && row.outcome_expires_at <= now) return 'expired';
  return 'retained';
}

function buildSelectSql(columns) {
  const optional = ['created_at', 'finished_at', 'metadata', 'outcome_expires_at']
    .map(col => (columns.has(col) ? col : `NULL AS ${col}`));
  return `SELECT rowid, binding, outcome, finished, ${optional.join(', ')} FROM generation ORDER BY rowid DESC`;
}

function parseJsonSafe(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw); }
  catch { /* Skip malformed JSON cells so read-only history never crashes on a partial row. */ return null; }
}

function intOrNull(value) {
  return Number.isSafeInteger(value) ? value : null;
}

const shortModelName = (modelId, shortNames) => (
  modelId && Object.hasOwn(shortNames, modelId) ? shortNames[modelId] : null
);

function loadRowMeta(row, binding, finished) {
  const storedMeta = parseJsonSafe(row.metadata);
  if (storedMeta) return storedMeta;
  if (!finished) return summarizeGenerationOutcome(binding, null, null);
  const outcomeObj = row.outcome ? parseJsonSafe(row.outcome) : null;
  if (!outcomeObj) return null;
  return summarizeGenerationOutcome(binding, outcomeObj, intOrNull(row.finished_at));
}

function rowReceiptFields(meta, binding) {
  const receipt = meta.receipt || {};
  return {
    requestId: meta.requestId || plain(binding.requestId, 256),
    provider: meta.provider || plain(binding.provider, 256),
    consumer: meta.consumer || plain(binding.consumer, 256),
    receiptId: receipt.receiptId || null,
    receiptStatus: receipt.status || null,
    stopReason: meta.stopReason || null,
    error: meta.error || null,
  };
}

function normalizeRow(row, file, now, shortNames, index) {
  const binding = parseJsonSafe(row.binding) || {};
  const finished = Number(row.finished) === 1;
  const meta = loadRowMeta(row, binding, finished);
  if (!meta) return null;
  const modelId = meta.modelId || plain(binding.modelId, 256);
  return {
    ...rowReceiptFields(meta, binding),
    modelId,
    shortModel: shortModelName(modelId, shortNames),
    modelIdentity: meta.modelIdentity || plain(binding.modelIdentity, 128),
    outcome: finished ? meta.outcome : 'unfinished',
    inputTokens: intOrNull(meta.inputTokens),
    outputTokens: intOrNull(meta.outputTokens),
    timings: meta.timings || null,
    finishedAt: intOrNull(meta.finishedAt) ?? intOrNull(row.finished_at),
    createdAt: intOrNull(row.created_at),
    bodyState: classifyBodyState(row, finished, row.outcome !== null, now),
    journal: file,
    _order: index,
  };
}

async function readJournalFile(file, now, shortNames) {
  const sqliteSpecifier = ['node', 'sqlite'].join(':');
  const { DatabaseSync } = await import(/* @vite-ignore */ sqliteSpecifier);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'generation'").get();
    if (!table) return [];
    const columns = new Set(db.prepare('PRAGMA table_info(generation)').all().map(col => col.name));
    const rows = db.prepare(buildSelectSql(columns)).all();
    return rows.map((row, index) => normalizeRow(row, file, now, shortNames, rows.length - index)).filter(Boolean);
  } finally {
    db.close();
  }
}

function matchesModel(entry, modelFilter, shortNames) {
  if (!modelFilter) return true;
  if (entry.modelId === modelFilter || entry.shortModel === modelFilter) return true;
  const resolved = Object.entries(shortNames).find(([, short]) => short === modelFilter)?.[0];
  return Boolean(resolved && entry.modelId === resolved);
}

function summarizeEntries(entries) {
  let completed = 0, failed = 0, cancelled = 0, unfinished = 0, retainedBodies = 0, lastCompletedAt = null;
  for (const entry of entries) {
    if (entry.outcome === 'completed') {
      completed += 1;
      if (entry.finishedAt !== null && (lastCompletedAt === null || entry.finishedAt > lastCompletedAt)) {
        lastCompletedAt = entry.finishedAt;
      }
    } else if (entry.outcome === 'cancelled') cancelled += 1;
    else if (entry.outcome === 'unfinished') unfinished += 1;
    else failed += 1;
    if (entry.bodyState === 'retained') retainedBodies += 1;
  }
  return { total: entries.length, completed, failed, cancelled, unfinished, retainedBodies, lastCompletedAt };
}

export async function readServedHistory({ journals = [], model = null, limit = HISTORY_DEFAULT_LIMIT,
  days = HISTORY_DEFAULT_DAYS, now = Date.now(), shortNames = {}, searchDir = null } = {}) {
  const cutoffMs = now - days * DAY_MS;
  const rowsByFile = await Promise.all(journals.map(file => readJournalFile(file, now, shortNames)));
  const all = rowsByFile.flat()
    .filter(entry => {
      const ts = entry.finishedAt ?? entry.createdAt;
      if (ts !== null && ts < cutoffMs) return false;
      return matchesModel(entry, model, shortNames);
    })
    .sort((a, b) => ((b.finishedAt ?? b.createdAt ?? 0) - (a.finishedAt ?? a.createdAt ?? 0)) || (b._order - a._order));
  const summary = summarizeEntries(all);
  const entries = all.slice(0, limit).map(({ _order, ...entry }) => entry);
  return {
    schema: HISTORY_SCHEMA,
    scope: 'served',
    days,
    limit,
    journals,
    ...(searchDir ? { searchDir } : {}),
    summary,
    entries,
  };
}

function formatTokens(entry) {
  if (entry.inputTokens === null && entry.outputTokens === null) return '-';
  return `${entry.inputTokens ?? '-'}->${entry.outputTokens ?? '-'}`;
}

export function historyText(report) {
  if (!report.entries.length) {
    if (!report.journals.length) {
      return `No served generation journal found in ${report.searchDir || 'the default state directory'}.`;
    }
    return `No served generations recorded in the last ${report.days} days (${report.journals.join(', ')}).`;
  }
  const { summary, entries } = report;
  const header = `Served history (last ${report.days}d): ${summary.completed} completed, ${summary.failed} failed, ${summary.cancelled} cancelled`
    + (summary.unfinished ? `, ${summary.unfinished} unfinished` : '')
    + ` | ${summary.retainedBodies} answer ${summary.retainedBodies === 1 ? 'body' : 'bodies'} retained`
    + ` | last completed ${formatTimestamp(summary.lastCompletedAt)}`;
  const rows = [
    ['FINISHED', 'REQUEST', 'MODEL', 'PEER', 'OUTCOME', 'TOKENS', 'PREFILL', 'DECODE', 'FIRST TOK', 'BODY'],
    ...entries.map(entry => [
      formatTimestamp(entry.finishedAt ?? entry.createdAt),
      shortId(entry.requestId, 14),
      entry.shortModel || shortId(entry.modelId, 24),
      shortId(entry.consumer, 14),
      entry.outcome,
      formatTokens(entry),
      formatDuration(entry.timings?.prefillMs),
      formatDuration(entry.timings?.decodeMs),
      formatDuration(entry.timings?.firstTokenMs),
      entry.bodyState,
    ]),
  ];
  const widths = rows[0].map((_, col) => Math.max(...rows.map(row => row[col].length)));
  const table = rows.map(row => row.map((cell, col) => cell.padEnd(widths[col])).join('  ').trimEnd()).join('\n');
  const footer = summary.total > entries.length
    ? `\n\nShowing ${entries.length} of ${summary.total} matching jobs (pass --limit ${Math.min(HISTORY_MAX_LIMIT, summary.total)} to see more).`
    : '';
  return `${header}\n\n${table}${footer}`;
}
