/**
 * What a contributing host does after its model could not load or stopped answering. The process ends, because part of
 * the GPU memory it held returns only then, and its service manager starts another. This file spaces those starts out
 * and names the failures another start cannot fix.
 *
 * A start is counted before the model loads and forgotten once the model has stayed ready for STABLE_MS or the host was
 * asked to stop. A crash therefore counts as well. The wait happens before the model loads, when this host holds no GPU
 * memory.
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const FIRST_DELAY_MS = 30_000, MAX_DELAY_MS = 900_000, STABLE_MS = 600_000;

/** sysexits' EX_CONFIG: a unit with `RestartPreventExitStatus=78` stays stopped until someone looks. */
export const REFUSED_EXIT_STATUS = 78;
/** Only faults in this computer's own files or setup. Bytes another computer sent are never here: one bad peer must not
 * be able to stop a host for good. */
const REFUSED = new Set([
  'NATIVE_MODEL_REFUSED', 'WHOLE_MODEL_DIRECTORY_CONFLICT',
  'STAGE_DIRECTORY_CONFLICT', 'STAGE_DIRECTORY_NOT_WHOLE_MODEL'
]);

const refused = (error, seen = new Set()) => {
  if (!error || typeof error !== 'object' || seen.has(error)) return false;
  seen.add(error);
  return REFUSED.has(error.code) || refused(error.cause, seen) || (Array.isArray(error.errors) && error.errors.some(row => refused(row, seen)));
};
export const nativeExitStatus = error => refused(error) ? REFUSED_EXIT_STATUS : 1;

/** The first failure costs nothing beyond the service manager's own delay; then the wait doubles up to 15 minutes. */
export const startDelayMs = failures => failures < 2 ? 0 : Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** Math.min(failures - 2, 10));

/** `subject` names what is being started (model, version): a change to it starts the count again. */
export async function openStartRecovery({ file, subject, now = Date.now, sleep = pause, onWait = () => {}, onError = () => {} }) {
  const read = async () => {
    try {
      const saved = JSON.parse(await readFile(file, 'utf8'));
      return saved?.subject === subject && Number.isSafeInteger(saved.starts) && saved.starts > 0 ? saved.starts : 0;
    } catch { return 0; } // Missing or unreadable: nothing is known to have failed.
  };
  // The count only paces restarts, so a full or read-only disk never stops a host from serving.
  const write = async starts => {
    try {
      if (starts === 0) return await rm(file, { force: true });
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(file + '.new', JSON.stringify({ subject, starts, at: new Date(now()).toISOString() }), { mode: 0o600 });
      await rename(file + '.new', file);
    } catch (error) { onError(error); }
  };
  const failures = await read();
  await write(failures + 1);
  let steady = null, writing = Promise.resolve();
  const forget = () => { clearTimeout(steady); steady = null; writing = writing.then(() => write(0)); return writing; };
  return Object.freeze({
    failures,
    /** Resolves true when the model may load, false when `signal` ended the wait. */
    async wait(signal) {
      const delayMs = startDelayMs(failures);
      if (delayMs === 0) return true;
      onWait({ failures, delayMs });
      try { await sleep(delayMs, undefined, { signal }); return true; }
      catch (error) { if (signal?.aborted) return false; throw error; }
    },
    /** Called with each state of the host. */
    observe(state) {
      if (state?.phase === 'failed') { clearTimeout(steady); steady = null; }
      else if (['ready', 'executing'].includes(state?.phase)) (steady ??= setTimeout(forget, STABLE_MS)).unref?.();
    },
    forget
  });
}
