// @vitest-environment node
// `reploid jobs` between separate processes over native WebRTC on this computer, with a synthetic model
// (tests/fixtures/paired-jobs-cli.js): pairing, completion, a requester or provider killed mid-job, cancellation, drain.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const FIXTURE = path.resolve('tests/fixtures/paired-jobs-cli.js');
const running = new Set();
let base, unanswered, made = 0;
beforeAll(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-paired-cli-'));
  // Waits out the whole discovery time, so it runs beside the other tests; the last one reads its ending.
  unanswered = reploid(['pair', `http://127.0.0.1:9/pool/peer/rooms/nobody#sha256:${'0'.repeat(64)}`, '--state', path.join(base, 'lonely')], { ends: false });
});
afterEach(() => Promise.all([...running].filter(child => child.ends).map(child => { child.kill('SIGKILL'); return child.ended; })));
afterAll(async () => {
  await Promise.all([...running].map(child => { child.kill('SIGKILL'); return child.ended; }));
  await fs.rm(base, { recursive: true, force: true });
});

/** Runs one command; `line(match)` resolves with the first stdout object, past or future, that matches. `ends`: with its test. */
function reploid(args, { hold = '', operation = 'generate', ends = true } = {}) {
  const child = spawn(process.execPath, ['--no-warnings', FIXTURE, ...args], { env: { ...process.env, REPLOID_PROVIDER_HOLD: hold, REPLOID_OPERATION: operation } });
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
  const seen = find => new Promise((resolve, reject) => {
    const check = () => {
      const found = find();
      if (!found && running.has(child)) return;
      waiting.delete(check);
      if (found) resolve(found); else reject(new Error(`ended first: ${JSON.stringify(lines)} ${child.errors}`));
    };
    waiting.add(check); check();
  });
  child.line = match => seen(() => lines.find(match));
  child.warned = text => seen(() => child.errors.includes(text));
  return child;
}
const executions = child => [...child.errors.matchAll(/"execution":"(\w+)"/g)].map(([, what]) => what);
const firstUpdate = line => line.event === 'job' && line.progress?.status === 'partial';
const providing = line => line.event === 'providing';

/** Two computers' state folders, paired: a running provider and the asking side's saved contact. `held` jobs wait for `release()`. */
async function pairedComputers({ held = false, operation = 'generate' } = {}) {
  const root = path.join(base, String(made += 1));
  await fs.mkdir(root);
  const asker = ['--state', path.join(root, 'asker')], owner = ['--state', path.join(root, 'owner')];
  const input = path.join(root, 'input.json'), hold = held ? path.join(root, 'release') : '';
  await fs.writeFile(input, JSON.stringify({ input: { prompt: 'question' }, options: { maxTokens: 2, maxSeqLen: 16, temperature: 0, topP: 1,
    topK: 1, repetitionPenalty: 1, repetitionPenaltyWindow: 8, useChatTemplate: false } }));
  const { lines: [{ requesterId }] } = await reploid(['id', ...asker]).ended;
  const provide = () => reploid(['provide', '--allow', requesterId, ...owner], { hold, operation });
  const provider = provide();
  const { link, providerId } = await provider.line(providing);
  expect(await reploid(['pair', link, ...asker], { operation }).ended).toMatchObject({ code: 0, lines: [{ event: 'paired', providerId, requesterId }] });
  return { root, asker, provider, provide, link, input, release: () => fs.writeFile(hold, ''),
    submit: (state = asker) => reploid(['submit', '--input', input, '--public-input', ...state], { operation }) };
}

describe('reploid jobs between two processes', () => {
  it('pairs, runs a job once, and keeps its signed evidence', async () => {
    const { asker, submit, provider } = await pairedComputers();
    const { code, lines, errors } = await submit().ended;
    expect(errors).toBe('');
    expect(lines.at(-1)).toMatchObject({ event: 'job', state: 'completed', output: { text: 'answer' } });
    expect(code).toBe(0);
    const { lines: [job] } = await reploid(['read', lines.at(-1).jobId, ...asker]).ended;
    expect(job.result.output.text).toBe('answer');
    expect(job.result.assessment.claim).toBe('execution-identity-only');
    expect(job.receipt.updates.map(update => update.body.status)).toEqual(['partial', 'completed']);
    expect(executions(provider)).toEqual(['started', 'completed']);
  }, 60000);

  it('runs a protein-sequence job only against a known answer, as the acceptance policy asks', async () => {
    const { submit, input, provider } = await pairedComputers({ operation: 'encodeSequence' });
    const job = { input: { sequence: 'AC' }, options: { includeLogits: false, includeTokenEmbeddings: false } };
    await fs.writeFile(input, JSON.stringify(job));
    const refused = await submit().ended;
    expect(refused).toMatchObject({ code: 1, lines: [] });
    expect(refused.errors).toContain('accepted only by comparison');
    const reference = { tokens: [1, 2], tokenMask: [1, 1], embeddingDim: 2, pooledEmbedding: [0.5, 1], tokenEmbeddings: null, logits: null };
    await fs.writeFile(input, JSON.stringify({ ...job, reference, comparison: { rule: 'numerical-tolerance', absoluteTolerance: 0.001, relativeTolerance: 0 } }));
    const { code, lines, errors } = await submit().ended;
    expect({ code, errors }).toEqual({ code: 0, errors: '' });
    expect(lines.at(-1)).toMatchObject({ state: 'completed', output: { pooledEmbedding: [0.5, 1] } });
    expect(executions(provider)).toEqual(['started', 'completed']);
  }, 60000);

  it('answers only the computers it was told to', async () => {
    const { link, root, provider, submit } = await pairedComputers();
    const stranger = ['--state', path.join(root, 'stranger')];
    // Pairing is the asker's own note of an address; the provider still answers only the ids it was given.
    expect((await reploid(['pair', link, ...stranger]).ended).code).toBe(0);
    const refused = submit(stranger);
    const { jobId } = await refused.line(line => line.event === 'job');
    await provider.warned('did not authorize');
    refused.kill('SIGINT');
    expect(await refused.ended).toMatchObject({ code: 130 });
    expect((await reploid(['read', jobId, ...stranger]).ended).lines[0].result).toBeUndefined();
    expect(executions(provider)).toEqual([]);
  }, 60000);

  it('finishes a job whose requester was killed: the restarted one replays it, and it ran once', async () => {
    const { asker, submit, provider, release } = await pairedComputers({ held: true });
    const first = submit();
    const { jobId } = await first.line(firstUpdate);
    // One process at a time holds these jobs.
    const second = await reploid(['read', jobId, '--wait', ...asker]).ended;
    expect(second.code).toBe(1);
    expect(second.errors).toContain('Another reploid jobs command');
    first.kill('SIGKILL');
    await first.ended;
    const resumed = reploid(['read', jobId, '--wait', ...asker]);
    await resumed.line(firstUpdate);
    await release();
    const { code, lines } = await resumed.ended;
    expect(lines.at(-1)).toMatchObject({ jobId, state: 'completed', output: { text: 'answer' } });
    expect(code).toBe(0);
    expect(executions(provider)).toEqual(['started', 'completed']);
  }, 60000);

  it('reports a job whose provider was killed as stopped, from the restarted provider, and never runs it again', async () => {
    const { asker, submit, provider, provide, link } = await pairedComputers({ held: true });
    const first = submit();
    const { jobId } = await first.line(firstUpdate);
    first.kill('SIGINT');
    expect(await first.ended).toMatchObject({ code: 130 });
    provider.kill('SIGKILL');
    await provider.ended;
    const restarted = provide();
    // The same identity at the same address, so the saved contact still holds.
    expect((await restarted.line(providing)).link).toBe(link);
    const { code, lines } = await reploid(['read', jobId, '--wait', ...asker]).ended;
    expect(lines.at(-1)).toMatchObject({ jobId, state: 'failed', reason: 'The provider stopped the job' });
    expect(lines.at(-1).unresolved).toBeUndefined();
    expect(code).toBe(1);
    expect(executions(restarted)).toEqual([]);
  }, 60000);

  it('cancels an interrupted job on the provider\'s signed answer', async () => {
    const { asker, submit, provider } = await pairedComputers({ held: true });
    const first = submit();
    const { jobId } = await first.line(firstUpdate);
    first.kill('SIGINT');
    expect((await first.ended).lines.at(-1)).toEqual({ event: 'left-running', jobId });
    const cancelled = await reploid(['cancel', jobId, ...asker]).ended;
    expect(cancelled.lines.at(-1)).toMatchObject({ jobId, state: 'cancelled' });
    expect(cancelled.code).toBe(0);
    const { lines: [job] } = await reploid(['read', jobId, ...asker]).ended;
    expect(job.receipt.update.body.status).toBe('cancelled');
    expect(executions(provider)).toEqual(['started', 'stopped']);
  }, 60000);

  it('drains: the first interrupt finishes the running job, the second does not wait for it', async () => {
    const { submit, provider, provide, release, root } = await pairedComputers({ held: true });
    const job = submit();
    await job.line(firstUpdate);
    provider.kill('SIGINT');
    expect(await provider.line(line => line.event === 'stopping')).toEqual({ event: 'stopping', running: true });
    await release();
    expect((await job.ended).lines.at(-1)).toMatchObject({ state: 'completed' });
    expect(await provider.ended).toMatchObject({ code: 0 });
    expect(executions(provider)).toEqual(['started', 'completed']);

    await fs.rm(path.join(root, 'release'));
    const again = provide();
    await again.line(providing);
    await submit().line(firstUpdate);
    again.kill('SIGINT');
    await again.line(line => line.event === 'stopping');
    again.kill('SIGINT');
    expect(await again.ended).toMatchObject({ code: 0 });
    expect(executions(again)).toEqual(['started', 'stopped']);
  }, 60000);

  it('saves no contact for an address that does not answer', async () => {
    const { code, lines, errors } = await unanswered.ended;
    expect({ code, lines }).toEqual({ code: 1, lines: [] });
    expect(errors).toContain('did not answer at its address');
    const input = path.join(base, 'input.json');
    await fs.writeFile(input, '{"input":{"prompt":"question"}}');
    const { errors: none } = await reploid(['submit', '--input', input, '--public-input', '--state', path.join(base, 'lonely')]).ended;
    expect(none).toContain('No paired computer yet');
  }, 60000);
});
