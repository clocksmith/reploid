/**
 * `reploid jobs` in processes of its own (tests/fixtures/paired-jobs-cli.js), each computer with its own state folder.
 * With `watched`, each process also reports on stderr every connection it creates and every kind of address it gathers,
 * and refuses and reports any request outside the one address it needs.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';

const FIXTURE = path.resolve('tests/fixtures/paired-jobs-cli.js');
export const executions = child => [...child.errors.matchAll(/"execution":"(\w+)"/g)].map(([, what]) => what);
export const firstUpdate = line => line.event === 'job' && line.progress?.status === 'partial';
export const providing = line => line.event === 'providing';

export async function openPairedProcesses() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-paired-cli-')), running = new Set();
  let made = 0;

  /** Runs one command; `line(match)` resolves with the first stdout object, past or future, that matches. `ends`: with its test. */
  function reploid(args, { hold = '', operation = 'generate', ends = true, watched } = {}) {
    const child = spawn(process.execPath, ['--no-warnings', FIXTURE, ...args], { env: { ...process.env, REPLOID_PROVIDER_HOLD: hold, REPLOID_OPERATION: operation,
      ...(watched === undefined ? {} : { REPLOID_EGRESS_ONLY: watched }) } });
    running.add(child);
    const lines = [], waiting = new Set();
    let partial = '';
    const wake = () => { for (const check of waiting) check(); };
    Object.assign(child, { ends, errors: '' });
    child.stderr.on('data', chunk => { child.errors += chunk; wake(); });
    child.stdout.on('data', chunk => {
      const parts = (partial + chunk).split('\n');
      partial = parts.pop();
      lines.push(...parts.filter(Boolean).map(text => JSON.parse(text)));
      wake();
    });
    child.ended = new Promise(resolve => child.on('close', (code, signal) => {
      running.delete(child); resolve({ code: code ?? signal, lines, errors: child.errors }); wake();
    }));
    child.line = match => new Promise((resolve, reject) => {
      const check = () => {
        const found = lines.find(match);
        if (!found && running.has(child)) return;
        waiting.delete(check);
        if (found) resolve(found); else reject(new Error(`ended first: ${JSON.stringify(lines)} ${child.errors}`));
      };
      waiting.add(check); check();
    });
    return child;
  }

  /** Two computers' state folders, paired: a running provider and the asking side's saved contact. `held` jobs wait for `release()`. */
  async function pairedComputers({ held = false, operation = 'generate', watched = false } = {}) {
    const root = path.join(base, String(made += 1));
    await fs.mkdir(root);
    const asker = ['--state', path.join(root, 'asker')], owner = ['--state', path.join(root, 'owner')];
    const input = path.join(root, 'input.json'), hold = held ? path.join(root, 'release') : '';
    await fs.writeFile(input, JSON.stringify({ input: { prompt: 'question' }, options: { maxTokens: 2, maxSeqLen: 16, temperature: 0, topP: 1,
      topK: 1, repetitionPenalty: 1, repetitionPenaltyWindow: 8, useChatTemplate: false } }));
    const { lines: [{ requesterId }] } = await reploid(['id', ...asker]).ended;
    // A provider asks nobody for anything.
    const provide = (extra = []) => reploid(['provide', '--allow', requesterId, ...owner, ...extra], { hold, operation, ...(watched ? { watched: 'none' } : {}) });
    const provider = provide();
    const { link, providerId } = await provider.line(providing);
    const asking = { operation, ...(watched ? { watched: new URL(link).origin } : {}) };
    const ask = args => reploid([...args, ...asker], asking);
    expect(await ask(['pair', link]).ended).toMatchObject({ code: 0, lines: [{ event: 'paired', providerId, requesterId }] });
    return { root, asker, ask, provider, provide, link, input, release: () => fs.writeFile(hold, ''),
      submit: (state = asker) => reploid(['submit', '--input', input, '--public-input', ...state], asking) };
  }

  const kill = children => Promise.all(children.map(child => { child.kill('SIGKILL'); return child.ended; }));
  return { base, reploid, pairedComputers, killEnding: () => kill([...running].filter(child => child.ends)),
    async close() { await kill([...running]); await fs.rm(base, { recursive: true, force: true }); } };
}
