// @vitest-environment node
// Gate 2 of docs/deco-only-cutover.json on one computer: two paired processes of `reploid jobs` find each other again with
// no room at all, only through a saved address, after either or both were killed (SIGKILL) in the middle of a job. The
// model is synthetic (tests/fixtures/paired-jobs-cli.js); a real fleet with the internet blocked is not shown here.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { executions, firstUpdate, openPairedProcesses, providing } from '../helpers/paired-jobs-processes.js';

let processes;
beforeAll(async () => { processes = await openPairedProcesses(); });
afterEach(() => processes.killEnding());
afterAll(() => processes.close());

const reported = (child, field) => [...child.errors.matchAll(new RegExp(`"${field}":"([^"]+)"`, 'g'))].map(([, value]) => value);
const killed = async (...children) => { for (const child of children) { child.kill('SIGKILL'); await child.ended; } };

/** A job stopped after its first update, with every process this test starts kept to be read at the end. */
async function interrupted() {
  const computers = await processes.pairedComputers({ held: true, watched: true }), { ask, provide, provider, root, link } = computers;
  const contacts = await fs.readFile(path.join(root, 'asker', 'asking', 'contacts.json'), 'utf8');
  expect(JSON.parse(contacts).contacts).toEqual([{ providerId: link.split('#')[1], address: link.split('#')[0] }]);
  expect(contacts).not.toMatch(/room|\/pool\//i);
  const asking = computers.submit(), providers = [provider], askers = [asking];
  const { jobId } = await asking.line(firstUpdate);
  const again = args => { const child = ask(args); askers.push(child); return child; };
  const restart = async () => { const child = provide(); providers.push(child); expect((await child.line(providing)).link).toBe(link); };
  /** What holds in every order: one run of the job, no room, and nothing asked or gathered beyond the two computers. */
  const finish = async runs => {
    for (const route of ['messages', 'summary', 'socket']) expect((await fetch(`${new URL(link).origin}/pool/peer/rooms/any/${route}`)).status, route).toBe(404);
    expect(providers.flatMap(executions)).toEqual(runs);
    for (const child of [...providers, ...askers]) {
      expect(reported(child, 'refusedRequest')).toEqual([]);
      expect(reported(child, 'address').filter(kind => kind !== 'host')).toEqual([]);
    }
    expect(reported(askers.at(-1), 'address')).toEqual(['host']);
    expect(reported(providers.at(-1), 'address')).toEqual(['host']);
  };
  return { ...computers, asking, jobId, again, restart, finish };
}

/** The signed evidence a job was settled on. */
const settled = async ({ ask }, jobId) => {
  const { lines: [job] } = await ask(['read', jobId]).ended;
  return { state: job.state, unresolved: job.unresolved ?? false, receipt: job.receipt.updates.map(update => update.body.status) };
};

describe('paired computers with no room, killed in the middle of a job', () => {
  it('both, the provider back first: it says it stopped the job, and does not run it again', async () => {
    const run = await interrupted();
    await killed(run.provider, run.asking);
    await run.restart();
    expect((await run.again(['read', run.jobId, '--wait']).ended).code).toBe(1);
    expect(await settled(run, run.jobId)).toEqual({ state: 'failed', unresolved: false, receipt: ['partial', 'failed'] });
    await run.finish(['started']);
  }, 60000);

  it('both, the requester back first: it asks until the provider answers again, with the same ending', async () => {
    const run = await interrupted();
    await killed(run.asking, run.provider);
    const waiting = run.again(['read', run.jobId, '--wait']);
    await waiting.line(firstUpdate);
    await delay(1500);
    await run.restart();
    expect((await waiting.ended).code).toBe(1);
    expect(await settled(run, run.jobId)).toEqual({ state: 'failed', unresolved: false, receipt: ['partial', 'failed'] });
    await run.finish(['started']);
  }, 60000);

  it('the requester only: it connects again and the job completes, run once', async () => {
    const run = await interrupted();
    await killed(run.asking);
    const waiting = run.again(['read', run.jobId, '--wait']);
    await waiting.line(firstUpdate);
    await run.release();
    expect(await waiting.ended).toMatchObject({ code: 0 });
    expect(await settled(run, run.jobId)).toEqual({ state: 'completed', unresolved: false, receipt: ['partial', 'completed'] });
    await run.finish(['started', 'completed']);
  }, 60000);

  it('the requester only, cancelling when it is back: the provider stops the job and signs that', async () => {
    const run = await interrupted();
    await killed(run.asking);
    expect(await run.again(['cancel', run.jobId]).ended).toMatchObject({ code: 0 });
    expect(await settled(run, run.jobId)).toEqual({ state: 'cancelled', unresolved: false, receipt: ['partial', 'cancelled'] });
    await run.finish(['started', 'stopped']);
  }, 60000);
});
