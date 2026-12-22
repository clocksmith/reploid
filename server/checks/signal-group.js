/** @fileoverview Reaches every process of a group at once: a POSIX process group, or on Windows a process tree. */
import { spawnSync } from 'node:child_process';

const onWindows = process.platform === 'win32';

/** Signals the group `pid` leads and says whether any of it was there; signal 0 only asks. */
export function signalGroup(pid, signal) {
  if (onWindows && signal !== 0) return spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }).status === 0;
  try { return process.kill(onWindows ? pid : -pid, signal); } catch (error) { return error.code === 'EPERM'; }
}
