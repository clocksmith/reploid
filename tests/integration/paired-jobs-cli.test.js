// @vitest-environment node
// `reploid jobs` between separate processes over native WebRTC on this computer, with a synthetic model
// (tests/fixtures/paired-jobs-cli.js): pairing, completion, a requester or provider killed mid-job, cancellation, drain.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { executions, firstUpdate, openPairedProcesses, providing } from '../helpers/paired-jobs-processes.js';

let processes, reploid, pairedComputers, base, unanswered;
beforeAll(async () => {
  processes = await openPairedProcesses();
  ({ reploid, pairedComputers, base } = processes);
  // Waits out the whole connection time, so it runs beside the other tests; the last one reads its ending.
  unanswered = reploid(['pair', `http://127.0.0.1:9/jobs#sha256:${'0'.repeat(64)}`, '--state', path.join(base, 'lonely')], { ends: false });
});
afterEach(() => processes.killEnding());
afterAll(() => processes.close());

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
    const refused = await reploid(['pair', link, ...stranger]).ended;
    expect(refused).toMatchObject({ code: 1, lines: [] });
    expect(refused.errors).toContain('That computer refused: this computer does not answer that one');
    // A copied contact gives a stranger no more than the link did.
    await fs.cp(path.join(root, 'asker', 'asking', 'contacts.json'), path.join(root, 'stranger', 'asking', 'contacts.json'));
    expect((await submit(stranger).ended)).toMatchObject({ code: 1, lines: [], errors: expect.stringContaining('does not answer that one') });
    expect((await submit().ended).code).toBe(0);
    expect(executions(provider)).toEqual(['started', 'completed']);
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

  it('refuses a second provider on the same folder, whatever its port, and leaves the first one and its job alone', async () => {
    const { asker, provider, provide, link, release, root, submit } = await pairedComputers({ held: true });
    const place = path.join(root, 'owner', 'providing', 'address.json'), saved = await fs.readFile(place, 'utf8');
    const asking = submit();
    await asking.line(firstUpdate);
    for (const extra of [[], ['--port', '8799']]) {
      const { code, lines, errors } = await provide(extra).ended;
      expect({ code, lines }).toEqual({ code: 1, lines: [] });
      expect(errors).toContain('already running from this folder');
      expect(await fs.readFile(place, 'utf8')).toBe(saved);
    }
    await release();
    const { code, lines } = await asking.ended;
    expect({ code, state: lines.at(-1).state }).toEqual({ code: 0, state: 'completed' });
    expect(executions(provider)).toEqual(['started', 'completed']);
    // Killed, the first no longer holds the folder.
    provider.kill('SIGKILL'); await provider.ended;
    expect((await provide().line(providing)).link).toBe(link);
    expect((await submit(asker).ended).code).toBe(0);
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

  it('leaves a waiting job at once on an interrupt although the provider\'s address no longer answers', async () => {
    const { asker, link, provide, provider, release, submit } = await pairedComputers({ held: true });
    const asking = submit();
    const { jobId } = await asking.line(firstUpdate);
    for (const each of [asking, provider]) { each.kill('SIGKILL'); await each.ended; }
    let asked = () => {};
    const question = new Promise(resolve => { asked = resolve; });
    const silent = http.createServer(() => asked());
    await new Promise(resolve => { silent.listen(Number(new URL(link).port), '127.0.0.1', resolve); });
    try {
      const reading = reploid(['read', jobId, '--wait', ...asker]);
      await question;
      const interrupted = Date.now();
      reading.kill('SIGINT');
      const { code, lines } = await reading.ended;
      expect({ code, last: lines.at(-1) }).toEqual({ code: 130, last: { event: 'left-running', jobId } });
      expect(Date.now() - interrupted).toBeLessThan(4000);
    } finally { silent.closeAllConnections(); await new Promise(resolve => { silent.close(resolve); }); }
    // The job is still there, and the provider, back at its address, ends it.
    await release();
    await provide().line(providing);
    expect((await reploid(['read', jobId, '--wait', ...asker]).ended).lines.at(-1)).toMatchObject({ jobId, state: 'failed' });
  }, 60000);

  it('keeps the working contact, or none, when pairing is interrupted before the provider answers', async () => {
    const { asker, link, root, submit } = await pairedComputers();
    const saved = state => fs.readFile(path.join(root, state, 'asking', 'contacts.json'), 'utf8').catch(error => error.code);
    const working = await saved('asker');
    // Another address that takes the question and never answers it.
    let asked = () => {};
    const silent = http.createServer(() => asked());
    await new Promise(resolve => { silent.listen(0, '127.0.0.1', resolve); });
    const elsewhere = link.replace(/:\d+\/jobs/, `:${silent.address().port}/jobs`);
    try {
      // A kill, and an interrupt, which must also end the command soon although its questions are still unanswered.
      for (const [state, signal, code, kept] of [['asker', 'SIGKILL', 'SIGKILL', working], ['asker', 'SIGINT', 130, working],
        ['newcomer', 'SIGKILL', 'SIGKILL', 'ENOENT'], ['newcomer', 'SIGINT', 130, 'ENOENT']]) {
        const question = new Promise(resolve => { asked = resolve; });
        const pairing = reploid(['pair', elsewhere, '--state', path.join(root, state)]);
        await question;
        expect(await saved(state), `${state} while asking`).toBe(kept);
        const interrupted = Date.now();
        pairing.kill(signal);
        expect((await pairing.ended).code).toBe(code);
        expect(Date.now() - interrupted).toBeLessThan(4000);
        expect(await saved(state), `${state} after ${signal}`).toBe(kept);
      }
    } finally { silent.closeAllConnections(); silent.close(); }
    expect((await submit(asker).ended).lines.at(-1)).toMatchObject({ state: 'completed' });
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
