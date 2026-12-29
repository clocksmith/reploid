/**
 * The Node server's durable record of signed jobs: one private SQLite file, one writer. A job is written before anything
 * is sent for it, and every later change is a compare-and-set on its revision, so a stale writer changes nothing.
 * The signed envelope stays in this file; reads give a snapshot without it.
 */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

export const JOB_STATES = Object.freeze(['accepted', 'running', 'cancelling', 'completed', 'failed', 'cancelled', 'expired', 'interrupted']);
export const TERMINAL_STATES = Object.freeze(['completed', 'failed', 'cancelled', 'expired', 'interrupted']);
const COLUMNS = 'job_id, subject, request_id, digest, attempt_id, revision, state, created_at, expires_at, envelope, job_hash,'
  + ' requester_id, provider_id, sent, updates, progress, result, receipt, reason, unresolved, ending_bytes';
/** Room kept for the ending of a job that names none of its own. */
export const ENDING_BYTES = 1024 * 1024;
/**
 * Room kept beside its ending for what an open job may still write: its update hashes, its progress and a reason, as
 * bounded by the durable host (durable-jobs.js). A quote or backslash in a hash takes two bytes.
 */
export const OPEN_BYTES = 4096 * (2 * 256 + 3) + 16 * 1024 + 4 * 1024;
/** What one store may hold: its jobs' content and the room of its open ones. SQLite's own pages and log come on top. */
const STORE_BYTES = 4 * 1024 ** 3;
const LISTED_RESULT_BYTES = 64 * 1024;
// A list reads neither the signed envelope and evidence nor a large result, which together may be thousands of times its size.
const LISTED = COLUMNS.replace('envelope', 'NULL AS envelope').replace('updates', 'NULL AS updates').replace('receipt', 'NULL AS receipt')
  .replace(' result,', ` CASE WHEN octet_length(result) <= ${LISTED_RESULT_BYTES} THEN result END AS result,`);
// Lengths come from each row's header; the content itself is not read.
const HELD = `SELECT COALESCE(SUM(octet_length(envelope) + CASE WHEN state IN ('accepted', 'running', 'cancelling') THEN ending_bytes + ${OPEN_BYTES}
  ELSE octet_length(updates) + COALESCE(octet_length(progress), 0) + COALESCE(octet_length(reason), 0) + COALESCE(octet_length(result), 0)
  + COALESCE(octet_length(receipt), 0) END), 0) AS n FROM durable_job`;

const parse = value => value === null || value === undefined ? null : JSON.parse(value);
const row = value => !value ? null : Object.freeze({
  jobId: value.job_id, subject: value.subject, requestId: value.request_id, digest: value.digest, attemptId: value.attempt_id,
  revision: value.revision, state: value.state, createdAt: value.created_at, expiresAt: value.expires_at,
  envelope: parse(value.envelope), jobHash: value.job_hash, requesterId: value.requester_id, providerId: value.provider_id,
  sent: value.sent === 1, updates: parse(value.updates), progress: parse(value.progress), result: parse(value.result),
  receipt: parse(value.receipt), reason: value.reason, unresolved: value.unresolved === 1, endingBytes: value.ending_bytes
});

/** Opens or creates the SQLite file at `file`, an absolute path its owner alone may read, for one writer. `':memory:'` is for tests. */
export async function openPrivateDatabase(file) {
  if (file !== ':memory:') {
    if (!path.isAbsolute(file)) throw Error('A private job database path is required');
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const handle = await fs.open(file, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
        throw Error('The job database must be a private regular file');
      }
    } finally { await handle.close(); }
  }
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA locking_mode=EXCLUSIVE;');
  return db;
}

function insertRow({ db, byId, deleteEnded, maxBytes }, job, { maxUnsettled = Infinity, maxRecords = Infinity, pruneBefore = -Infinity } = {}) {
  const prior = row(db.prepare(`SELECT ${COLUMNS} FROM durable_job WHERE subject=? AND request_id=?`).get(job.subject, job.requestId));
  if (prior) return { created: false, job: prior };
  const unsettled = db.prepare(`SELECT COUNT(*) AS n FROM durable_job WHERE subject=? AND state IN ('accepted', 'running', 'cancelling')`).get(job.subject).n;
  if (unsettled >= maxUnsettled) return { created: false, limited: 'subject' };
  const envelope = JSON.stringify(job.envelope), endingBytes = job.endingBytes ?? ENDING_BYTES;
  const full = () => db.prepare('SELECT COUNT(*) AS n FROM durable_job').get().n >= maxRecords
    || db.prepare(HELD).get().n + Buffer.byteLength(envelope) + endingBytes + OPEN_BYTES > maxBytes;
  if (full()) {
    if (Number.isFinite(pruneBefore)) deleteEnded(pruneBefore);
    if (full()) return { created: false, limited: 'store' };
  }
  db.prepare(`INSERT INTO durable_job (job_id, subject, request_id, digest, attempt_id, revision, state, created_at, expires_at,
    envelope, job_hash, requester_id, provider_id, ending_bytes) VALUES (?, ?, ?, ?, ?, 0, 'accepted', ?, ?, ?, ?, ?, ?, ?)`)
    .run(job.jobId, job.subject, job.requestId, job.digest, job.attemptId, job.createdAt, job.expiresAt,
      envelope, job.jobHash, job.requesterId, job.providerId, endingBytes);
  return { created: true, job: byId(job.jobId) };
}

/**
 * Opens or creates the store at `file`, an absolute path the server alone may read. `':memory:'` is for tests. It takes a
 * new job only while everything it holds, and the room each open job may still need, stays within `maxBytes`.
 */
export async function openJobStore(file, { maxBytes = STORE_BYTES } = {}) {
  const db = await openPrivateDatabase(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS durable_job (
      job_id TEXT PRIMARY KEY, subject TEXT NOT NULL, request_id TEXT NOT NULL, digest TEXT NOT NULL, attempt_id TEXT NOT NULL,
      revision INTEGER NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      envelope TEXT NOT NULL, job_hash TEXT NOT NULL, requester_id TEXT NOT NULL, provider_id TEXT NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0, updates TEXT NOT NULL DEFAULT '[]', progress TEXT, result TEXT, receipt TEXT,
      reason TEXT, unresolved INTEGER NOT NULL DEFAULT 0, UNIQUE(subject, request_id));
    CREATE INDEX IF NOT EXISTS durable_job_subject ON durable_job(subject, created_at);`);
  // Added later: a job kept by an earlier version has the room that version gave every ending.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('durable_job') WHERE name='ending_bytes'").get()) {
    db.exec(`ALTER TABLE durable_job ADD COLUMN ending_bytes INTEGER NOT NULL DEFAULT ${ENDING_BYTES}`);
  }
  let closed = false;
  const open = () => { if (closed) throw Error('The job store is closed'); };
  const transaction = change => {
    open();
    db.exec('BEGIN IMMEDIATE');
    try { const result = change(); db.exec('COMMIT'); return result; } catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const deleteEnded = before => db.prepare(`DELETE FROM durable_job WHERE expires_at < ? AND state IN (${TERMINAL_STATES.map(() => '?').join(', ')})`)
    .run(before, ...TERMINAL_STATES).changes;
  const byId = jobId => row(db.prepare(`SELECT ${COLUMNS} FROM durable_job WHERE job_id=?`).get(jobId));

  const insert = (job, limits) => insertRow({ db, byId, deleteEnded, maxBytes }, job, limits);

  return Object.freeze({
    /**
     * The job `subject` made under `requestId`, or a new one from `job`; `created` says which. In the same transaction,
     * a caller with `maxUnsettled` jobs still open, or a store that is full (`maxRecords` jobs, or its bytes) once those ended
     * before `pruneBefore` are removed, gets `limited` instead, and nothing is kept.
     */
    insert(job, limits) { return transaction(() => insert(job, limits)); },
    /** A matrix is either entirely durable or entirely absent. No network I/O inside the transaction. */
    insertBatch(jobs, limits) {
      transaction(() => {
        for (const job of jobs) {
          const kept = insert(job, limits);
          if (kept.limited) throw Error('Insufficient space for this run');
          if (!kept.created && kept.job.jobHash !== job.jobHash) throw Error('Conflicting signed job for this run');
        }
      });
    },
    /** Persist withdrawal of every unfinished attempt before resuming any of them. */
    withdrawBatch(subject, jobs) {
      transaction(() => {
        for (const { jobId, attemptId } of jobs) {
          const job = byId(jobId);
          if (job?.subject !== subject || job.attemptId !== attemptId) throw Error('Stale job attempt');
          if (job.state === 'running' || job.state === 'accepted') {
            db.prepare('UPDATE durable_job SET state=?, revision=revision+1 WHERE job_id=?')
              .run(job.sent ? 'cancelling' : 'cancelled', jobId);
          }
        }
      });
    },
    get(jobId) { open(); return byId(jobId); },
    byRequest(subject, requestId) {
      open();
      return row(db.prepare(`SELECT ${COLUMNS} FROM durable_job WHERE subject=? AND request_id=?`).get(subject, requestId));
    },
    /** The subject's most recent jobs, newest first. */
    recent(subject, limit) {
      open();
      return db.prepare(`SELECT ${COLUMNS} FROM durable_job WHERE subject=? ORDER BY created_at DESC, job_id DESC LIMIT ?`)
        .all(subject, limit).map(row);
    },
    /** The same jobs for a list: no signed envelope, update hashes or evidence, and no result over 64 KiB. */
    summaries(subject, limit) {
      open();
      return db.prepare(`SELECT ${LISTED} FROM durable_job WHERE subject=? ORDER BY created_at DESC, job_id DESC LIMIT ?`)
        .all(subject, limit).map(row);
    },
    /** Jobs that have not ended, oldest first. */
    unsettled() {
      open();
      return db.prepare(`SELECT ${COLUMNS} FROM durable_job WHERE state IN ('accepted', 'running', 'cancelling') ORDER BY created_at`)
        .all().map(row);
    },
    /**
     * Applies `change` to the job only if it is still at `revision` and has not ended; returns the new job, or null when
     * another writer got there first. A terminal state is final: nothing after it applies.
     */
    update(jobId, revision, change) {
      return transaction(() => {
        const current = byId(jobId);
        if (!current || current.revision !== revision || TERMINAL_STATES.includes(current.state)) return null;
        const next = { ...current, ...change };
        if (!JOB_STATES.includes(next.state)) throw Error(`Unknown job state ${next.state}`);
        db.prepare(`UPDATE durable_job SET revision=?, state=?, sent=?, updates=?, progress=?, result=?, receipt=?, reason=?, unresolved=?
          WHERE job_id=? AND revision=?`).run(revision + 1, next.state, next.sent ? 1 : 0, JSON.stringify(next.updates),
          next.progress === null ? null : JSON.stringify(next.progress), next.result === null ? null : JSON.stringify(next.result),
          next.receipt === null ? null : JSON.stringify(next.receipt), next.reason ?? null, next.unresolved ? 1 : 0, jobId, revision);
        return byId(jobId);
      });
    },
    /** Removes ended jobs that ended before `before`. */
    prune(before) { open(); return deleteEnded(before); },
    close() { if (!closed) { closed = true; db.close(); } }
  });
}
