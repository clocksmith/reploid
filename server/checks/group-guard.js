/**
 * Runs one command inside the process group that process-group.js made, and ends that group when the Node server that
 * asked for it is gone: the channel between them closes whenever either process ends, even when it was killed. It
 * outlives a request to stop, so the command has the time it was given to end by itself.
 */
import { spawn } from 'node:child_process';
import { signalGroup } from './signal-group.js';

const [command, ...args] = process.argv.slice(2);
process.on('SIGTERM', () => {});
const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
const end = ended => { process.send?.({ ended }, () => process.exit(ended === 0 ? 0 : 1)); };
child.on('error', error => end(error.message));
child.on('exit', (code, signal) => end(code ?? signal));
process.on('disconnect', () => { signalGroup(process.pid, 'SIGKILL'); });
