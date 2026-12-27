/**
 * @fileoverview One command and everything it starts, ended together: on POSIX a process group of its own, on Windows
 * its process tree. It runs under a small guard (group-guard.js) that ends the same group when this process goes away,
 * however it goes, so a killed Node server leaves no test running on the GPU.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { signalGroup } from './signal-group.js';

const GUARD = fileURLToPath(new URL('./group-guard.js', import.meta.url));
const STOP_MS = 5000;
const onWindows = process.platform === 'win32';

async function gone(pid, ms) {
  for (const until = Date.now() + ms; signalGroup(pid, 0);) {
    if (Date.now() >= until) return false;
    await delay(25);
  }
  return true;
}

/**
 * Starts `command` with `args` in `cwd` with exactly `env`; `onOutput(chunk)` gets both its streams. `ended` resolves with
 * `{ ended, clear }`: the command's exit code, or the signal or error that ended it, and whether nothing of the group was
 * left. `stop()` asks the group to end, gives it a few seconds, then ends it. On Windows only the process tree that is
 * still linked can be reached, so there `clear` says no more than that its root is gone.
 */
export function startGroup(command, args, { cwd, env, onOutput }) {
  const child = spawn(process.execPath, [GUARD, command, ...args], { cwd, env, detached: !onWindows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', onOutput);
  let reported = null;
  child.on('message', message => { reported = message.ended; });
  const closed = new Promise(resolve => child.once('close', resolve));
  const ended = new Promise(resolve => {
    child.once('error', error => resolve({ ended: error.message, clear: true }));
    child.once('exit', async (code, signal) => {
      // A command may leave something running behind it; that ends with it, and lets go of the output.
      // A Windows process ID ceases to identify our tree once its root exits.
      if (!onWindows) signalGroup(child.pid, 'SIGKILL');
      const clear = onWindows || await gone(child.pid, STOP_MS);
      await Promise.race([closed, delay(STOP_MS, undefined, { ref: false })]);
      child.stdout.destroy(); child.stderr.destroy();
      resolve({ ended: reported ?? signal ?? code, clear });
    });
  });
  return { pid: child.pid, ended, async stop() {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    signalGroup(child.pid, 'SIGTERM');
    if (!onWindows && !await gone(child.pid, STOP_MS)) signalGroup(child.pid, 'SIGKILL');
    await ended;
  } };
}
