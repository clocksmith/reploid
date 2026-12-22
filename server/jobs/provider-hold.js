/**
 * @fileoverview One running provider per state folder. Two would sign as the same peer over one journal, and the second,
 * finding the first one's running attempt there, would report it as stopped. The hold is a lock on a file of its own that
 * the operating system drops when the process ends, however it ends, so a killed provider never blocks its restart.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const SQLITE_BUSY = 5;

/** Holds `directory`, creating it, until the returned function is called; throws when a live provider holds it. */
export async function holdProviderDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'running.lock');
  await (await fs.open(file, 'a', 0o600)).close();
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(file);
  // The transaction stays open and writes nothing: only its lock is wanted.
  try { lock.exec('BEGIN EXCLUSIVE'); }
  catch (error) {
    lock.close();
    if (error.errcode !== SQLITE_BUSY) throw error;
    throw new Error('A provider is already running from this folder. Stop it first, or name another with --state', { cause: error });
  }
  let held = true;
  return () => { if (held) { held = false; lock.close(); } };
}
