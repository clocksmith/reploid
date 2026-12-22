/**
 * @fileoverview What `reploid jobs` and `reploid checks` share: their subcommands' arguments, interrupts and exit codes.
 * Each line on stdout is one JSON object; trouble goes to stderr.
 */
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const SQLITE_BUSY = 5;

export const usage = message => Object.assign(new Error(message), { usage: true });

/** The item `wanted` names, or the only one there is. */
export function choose(items, wanted, idOf, what) {
  if (wanted !== undefined) {
    const found = items.find(item => idOf(item) === wanted);
    if (!found) throw usage(`Unknown ${what} ${wanted}`);
    return found;
  }
  if (items.length !== 1) throw usage(items.length ? `Choose one ${what}: ${items.map(idOf).join(', ')}` : `No ${what} yet`);
  return items[0];
}

export const aborted = signal => new Promise(resolve => {
  if (signal.aborted) resolve(); else signal.addEventListener('abort', () => resolve(), { once: true });
});

/**
 * Runs `reploid <name> <argv>` and resolves with its exit code. A subcommand is { options, positionals, run(context) }; its
 * state lives in ~/.reploid/<name> or --state, with a folder and a key of its own for each side: a computer that
 * provides is another peer than the same one asking. `more` is added to what `run` gets.
 */
export async function runSubcommand(name, { subcommands, help, more = {} }, argv, { home = os.homedir(), signals = process,
  print = value => process.stdout.write(`${JSON.stringify(value)}\n`), warn = message => console.error(`reploid: ${message}`) } = {}) {
  const [wanted, ...rest] = argv;
  const command = Object.hasOwn(subcommands, wanted ?? '') ? subcommands[wanted] : null;
  // The first interrupt asks a command to stop in its own way; the second does not wait.
  const stop = new AbortController(), hurry = new AbortController();
  const interrupt = () => (stop.signal.aborted ? hurry : stop).abort(new Error('Interrupted'));
  for (const signal of ['SIGINT', 'SIGTERM']) signals.on(signal, interrupt);
  try {
    if (!command) throw usage(help);
    const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { ...command.options, state: { type: 'string' } } });
    const expected = command.positionals ?? [], needed = expected.filter(item => !item.startsWith('[')).length;
    if (positionals.length < needed || positionals.length > expected.length) throw usage(`reploid ${name} ${wanted} takes ${expected.join(' ') || 'no argument'}`);
    const state = path.resolve(values.state ?? path.join(home, '.reploid', name));
    return await command.run({ ...more, values, positionals, print, directory: path.join(state, 'asking'), providing: path.join(state, 'providing'),
      stop: stop.signal, hurry: hurry.signal, onError: error => warn(error.message) });
  } catch (error) {
    if (stop.signal.aborted && error === stop.signal.reason) return 130;
    if (error.errcode === SQLITE_BUSY) { warn(`Another reploid ${name} command is using this state folder. Interrupt it first; its job keeps running`); return 1; }
    warn(error.message);
    return error.usage || error.code?.startsWith?.('ERR_PARSE_ARGS') ? 2 : 1;
  } finally { for (const signal of ['SIGINT', 'SIGTERM']) signals.off(signal, interrupt); }
}
