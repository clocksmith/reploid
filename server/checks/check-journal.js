/** Provider admission. One generation per free slot. Losing the requester never grants a second execution. */
import { openPrivateDatabase } from '../jobs/job-store.js';
import { refusal } from '../jobs/signed-http.js';

const KEPT_MS = 30 * 24 * 60 * 60_000;

export async function openJournal(file) {
  const db = await openPrivateDatabase(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS commit_check (hash TEXT PRIMARY KEY, job TEXT NOT NULL, updates TEXT NOT NULL, ended INTEGER NOT NULL, taken_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS by_requester_job ON commit_check(json_extract(job,'$.from'),json_extract(job,'$.body.jobId'));
    CREATE INDEX IF NOT EXISTS by_requester_slot ON commit_check(json_extract(job,'$.from'),json_extract(job,'$.body.lease.runId'),json_extract(job,'$.body.lease.slot'));
    CREATE TABLE IF NOT EXISTS check_slot (id INTEGER PRIMARY KEY, epoch INTEGER NOT NULL, blocked INTEGER NOT NULL);
    INSERT OR IGNORE INTO check_slot VALUES (1,0,0);
    UPDATE check_slot SET epoch=epoch+1 WHERE id=1;`);
  const row = value => value && { job: JSON.parse(value.job), updates: JSON.parse(value.updates) };
  // Never forget a cancellation tombstone while its signed request is still live.
  db.prepare("DELETE FROM commit_check WHERE ended=1 AND taken_at < ? AND json_extract(job,'$.expiresAt') < ?").run(Date.now() - KEPT_MS, Date.now());
  const slot = () => db.prepare('SELECT epoch, blocked FROM check_slot WHERE id=1').get();
  const get = hash => row(db.prepare('SELECT job, updates FROM commit_check WHERE hash=?').get(hash));
  return {
    get, slot,
    block: () => db.exec('UPDATE check_slot SET blocked=1 WHERE id=1'),
    take(job) {
      const { jobId, lease } = job.body;
      db.exec('BEGIN IMMEDIATE');
      try {
        const conflict = db.prepare(`SELECT hash FROM commit_check WHERE json_extract(job,'$.from')=? AND
          (json_extract(job,'$.body.jobId')=? OR (json_extract(job,'$.body.lease.runId')=? AND json_extract(job,'$.body.lease.slot')=?))`)
          .get(job.from, jobId, lease?.runId ?? null, lease?.slot ?? null);
        if (conflict) throw refusal(409, 'This check is already bound to another signed request');
        if (lease && lease.epoch !== slot().epoch) throw refusal(409, 'The offered check lease is stale');
        db.prepare("INSERT INTO commit_check VALUES (?, ?, '[]', 0, ?)").run(job.hash, JSON.stringify(job), Date.now());
        db.exec('UPDATE check_slot SET epoch=epoch+1 WHERE id=1; COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    save: (hash, updates, ended) => db.prepare('UPDATE commit_check SET updates = ?, ended = ? WHERE hash = ?').run(JSON.stringify(updates), ended ? 1 : 0, hash),
    open: () => db.prepare('SELECT job, updates FROM commit_check WHERE ended = 0').all().map(row),
    close: () => db.close()
  };
}
