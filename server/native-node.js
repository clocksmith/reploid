#!/usr/bin/env node
/**
 * One short command for a native participant: `reploid <catalog model id>`.
 * It only fills in the conventional values the participant otherwise asks for
 * (state under ~/.reploid, the supported transport and GPU packages) and says
 * what it chose. The participant, its consent rules and its checks are unchanged.
 */
import { parseArgs } from 'node:util';
import { participantOptions } from './native-participant-options.js';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { askMesh } from './native-node-ask.js';
import { runDoctor } from './native-node-doctor.js';
import { nativeCommand, shortNames } from './native-node-commands.js';
import { observePeers, peersText, PEERS_GRACE_MS } from './native-node-peers.js';
import { supersededIds } from './native-model-names.js';
import { nativeExitStatus } from './native-start-recovery.js';
import catalog from '../shared/config/chat-models.json' with { type: 'json' };
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const MODES = ['--connect-only', '--share-files', '--contribute'];
// The model `reploid` serves when no model id is given: the smallest, which most computers can run. `ask` without a
// model is not bound to it: it uses the smallest model a ready provider serves.
export const DEFAULT_MODEL = 'qwen-3-5-0-8b-text-q4k-af32';
// Options that only exist for partition execution; giving one keeps the participant's own default.
const PARTITION_ONLY = ['--partition-index', '--plan', '--ordered-config', '--canonical', '--readiness-log'];
/** The participant arguments this command stands for. Pure, so it can be checked. */
export function nodeArguments(argv, { home, exists = existsSync, models = catalog }) {
  // Without a model id (nothing, or options only) the default model is served.
  const [model, ...rest] = argv.length && !argv[0].startsWith('-') ? argv : [DEFAULT_MODEL, ...argv];
  const given = name => rest.includes(name) || rest.some(value => value.startsWith(name + '='));
  const state = path.join(home, '.reploid');
  const args = ['--model', model];
  const chosen = {};
  if (!MODES.some(given)) { args.push('--contribute'); chosen.mode = 'contribute'; }
  const contributes = !MODES.some(given) || given('--contribute');
  const fill = (name, value) => { if (!given(name)) { args.push(name, value); chosen[name.slice(2)] = value; } };
  if (contributes && !PARTITION_ONLY.some(given)) fill('--execution-mode', 'whole-model');
  // One directory per model: catalog models share file names such as manifest.json. A model reissued under a
  // new name keeps its weights: without a directory of its own, the directory of the name it replaced is used.
  const own = path.join(state, 'weights', model);
  const earlier = supersededIds(models.find(row => row.id === model)).map(id => path.join(state, 'weights', id)).find(exists);
  fill('--model-directory', earlier && !exists(own) ? earlier : own);
  fill('--identity-file', path.join(state, 'identity.json'));
  fill('--rtc-module', '@roamhq/wrtc');
  fill('--ws-module', 'ws');
  // The participant requires a GPU provider only for compute.
  if (!given('--connect-only') && !(given('--share-files') && !given('--contribute'))) fill('--gpu-module', 'webgpu');
  return { model, args: [...args, ...rest], chosen };
}

/** The process arguments the participant parses. The entry path stays this command's: the participant
 * module starts itself when the entry path is its own file, so naming it here ran a second participant
 * after the first one stopped on SIGINT or SIGTERM. */
export function participantProcessArgv(processArgv, args) {
  return [processArgv[0], processArgv[1], ...args];
}

/** `reploid peers`: print the roster while the participant is still open. The participant's own start and
 * close are not bounded by --wait-ms, so two unreferenced timers bound them and the command always exits. */
async function runPeers(options, runParticipant) {
  let reported = false;
  const fail = message => {
    if (reported) return;
    reported = true; console.error('reploid: ' + message); process.exitCode = 1;
  };
  const starting = setTimeout(() => {
    fail(`Could not join discovery within ${Math.round((options.waitMs + PEERS_GRACE_MS) / 1000)} s. Run reploid doctor to check the connection.`);
    process.exit();
  }, options.waitMs + PEERS_GRACE_MS);
  starting.unref();
  try {
    // peers states the outcome itself, so the transport's per-connection warnings stay off standard error.
    await runParticipant({ quiet: true, runOnce: async (participant, model, signal) => {
      clearTimeout(starting);
      try {
        const planId = options.plan ? (model?.partitionPlanId ?? null) : null;
        const roster = await observePeers(participant, { ...options, ...(planId ? { planId } : {}), shortNames, signal });
        reported = true; console.log(options.json ? JSON.stringify(roster) : peersText(roster));
      } catch (error) { fail(error.message); }
      setTimeout(() => process.exit(), PEERS_GRACE_MS).unref();
    } });
  } finally { clearTimeout(starting); }
}

/** Writes pieces of text as they arrive; finish() ends an unfinished line once. */
export function createPieceWriter(stream) {
  let open = false;
  return {
    write({ text }) {
      if (typeof text !== 'string' || !text) return;
      open = !text.endsWith('\n');
      stream.write(text);
    },
    finish() { if (open) stream.write('\n'); open = false; }
  };
}

/** `reploid ask`: on a terminal the answer appears as it is written. Anywhere else (a pipe, a file) it is printed once,
 * when complete, so a script never takes part of an answer for the whole. */
export async function askAndPrint(ask, { showThinking = false, stdout = process.stdout, stderr = process.stderr } = {}) {
  const thinking = createPieceWriter(stderr), answer = createPieceWriter(stdout);
  let shown = false;
  try {
    const response = await ask({
      ...(showThinking ? { onThinking: thinking.write } : {}),
      ...(stdout.isTTY ? { onText: piece => { thinking.finish(); answer.write(piece); shown ||= Boolean(piece.text); } } : {})
    });
    thinking.finish();
    // A route may return its answer whole, with no pieces.
    if (!shown) stdout.write(response + '\n');
  } finally { thinking.finish(); answer.finish(); }
}

async function runUtilityCommand(command) {
  if (command.text !== undefined) { console.log(command.text); return true; }
  if (command.join) {
    const { runJoin } = await import('./fleet/join.js');
    try { await runJoin(command.join); }
    catch (error) { console.error('reploid: ' + error.message); process.exitCode = 1; }
    return true;
  }
  if (command.jobs) {
    const { runJobsCommand } = await import('./jobs/jobs-command.js');
    process.exitCode = await runJobsCommand(command.jobs);
    return true;
  }
  if (command.checks) {
    const { runChecksCommand } = await import('./checks/checks-command.js');
    process.exitCode = await runChecksCommand(command.checks);
    return true;
  }
  if (command.upgrade) {
    const { runUpgrade } = await import('./native-upgrade.js');
    console.log(JSON.stringify(await runUpgrade(command.upgrade)));
    return true;
  }
  if (command.doctor) {
    // The adapter check compares against the model `reploid serve` runs without a model id.
    const result = await runDoctor({ model: DEFAULT_MODEL, ...command.doctor });
    console.log(result.text);
    if (!result.ok) process.exitCode = 1;
    return true;
  }
  if (!command.history) return false;
  const { historyText, readServedHistory, resolveServedJournalPaths } = await import('./native-node-history.js');
  const resolved = resolveServedJournalPaths({
    home: os.homedir(),
    journal: command.history.journal,
    state: command.history.state,
    identityFile: command.history.identityFile,
  });
  const report = await readServedHistory({
    journals: resolved.journals,
    searchDir: resolved.searchDir,
    model: command.history.model,
    limit: command.history.limit,
    days: command.history.days,
    shortNames,
  });
  console.log(command.history.json ? JSON.stringify(report) : historyText(report));
  return true;
}

async function main() {
  let command;
  try { command = nativeCommand(process.argv.slice(2)); }
  catch (error) {
    console.error('reploid: ' + error.message);
    process.exitCode = 2;
    return;
  }
  if (await runUtilityCommand(command)) return;
  const node = nodeArguments(command.args, { home: os.homedir() });
  if (command.prompt === undefined && !command.peers) console.log(JSON.stringify({ event: 'reploid-node', model: node.model, chosen: node.chosen }));
  const { mkdir } = await import('node:fs/promises');
  // The participant reads weights from an existing directory; it creates the identity's.
  const directory = parseArgs({ args: node.args, options: participantOptions }).values['model-directory'];
  if (directory) await mkdir(directory, { recursive: true });
  if (command.peerFillOnly && !existsSync(path.join(directory, 'manifest.json'))) {
    console.error('No pinned download for this model. Waiting for a weight supplier; use --weights DIRECTORY if you already have the files.');
  }
  process.argv = participantProcessArgv(process.argv, node.args);
  const { main: runParticipant } = await import('./native-participant.js');
  if (command.peers) { await runPeers(command.peers, runParticipant); return; }
  if (command.prompt !== undefined) {
    await askAndPrint(writers => runParticipant({ anyModel: command.anyModel === true, runOnce: (participant, model, signal) => askMesh(participant, model, command.prompt,
      { signal, anyModel: command.anyModel === true, ...(command.execution ? { execution: command.execution } : {}),
        ...(command.sendIntent ? { sendIntent: command.sendIntent } : {}),
        ...(command.timeoutMs !== undefined ? { generationMs: command.timeoutMs } : {}), ...writers }) }), { showThinking: command.showThinking });
    return;
  }
  await runParticipant();
}

// npm starts a package command through a symbolic link; compare real paths.
const entered = (() => { try { return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (entered) {
  try {
    if (process.argv.length === 3 && process.argv[2] === '--version') {
      const manifest = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
      const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
      console.log(version);
    } else {
      await main();
    }
  }
  catch (error) { console.error('reploid: ' + error.message); process.exitCode = nativeExitStatus(error); }
}
