/**
 * @fileoverview The computer that runs checks for others: a small HTTP address that takes signed questions (check-messages.js)
 * from the computers its owner allowed, and nothing from anyone else. A question is read, checked and admitted before it
 * reaches a file, git or a process. One check runs at a time; a second is answered as busy.
 *
 * Every step is a signed update in a private journal before anyone hears of it, so an asking computer that went away
 * reads on where it stopped, and a check that this computer's own restart cut off is told as failed, never run twice.
 * Messages are signed, not encrypted: serve them on a network you own.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { openPrivateDatabase } from '../jobs/job-store.js';
import { openJobKey } from '../jobs/job-key.js';
import { holdProviderDirectory } from '../jobs/provider-hold.js';
import { CHECK_SCHEMA, checkedRun, CLOCK_SKEW_MS, ENDED, hasExactly, MAX_CHECK_MS, requireCheck, signCheck, verifyCheck } from './check-messages.js';
import { startCheck } from './check-runner.js';
import { offeredSuites } from './suites.js';

const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_CONNECTIONS = 64;
const WAIT_MS = 20_000;
// How long a question may take to arrive; an answer may wait longer.
const ARRIVE_MS = 10_000;
const KEPT_MS = 30 * 24 * 60 * 60_000;
const refusal = (status, message) => Object.assign(new Error(message), { status });

/** The jobs this computer took and what it signed about each, in one private file. */
async function openJournal(file) {
  const db = await openPrivateDatabase(file);
  db.exec('CREATE TABLE IF NOT EXISTS commit_check (hash TEXT PRIMARY KEY, job TEXT NOT NULL, updates TEXT NOT NULL, ended INTEGER NOT NULL, taken_at INTEGER NOT NULL)');
  const row = value => value && { job: JSON.parse(value.job), updates: JSON.parse(value.updates) };
  db.prepare('DELETE FROM commit_check WHERE ended = 1 AND taken_at < ?').run(Date.now() - KEPT_MS);
  return {
    get: hash => row(db.prepare('SELECT job, updates FROM commit_check WHERE hash = ?').get(hash)),
    take: job => db.prepare('INSERT INTO commit_check (hash, job, updates, ended, taken_at) VALUES (?, ?, \'[]\', 0, ?)').run(job.hash, JSON.stringify(job), Date.now()),
    save: (hash, updates, ended) => db.prepare('UPDATE commit_check SET updates = ?, ended = ? WHERE hash = ?').run(JSON.stringify(updates), ended ? 1 : 0, hash),
    open: () => db.prepare('SELECT job, updates FROM commit_check WHERE ended = 0').all().map(row),
    close: () => db.close()
  };
}

async function readQuestion(request) {
  if (request.method !== 'POST' || request.url !== '/checks') throw refusal(404, 'not found');
  if (!/^application\/json\s*(;|$)/i.test(request.headers['content-type'] || '')) throw refusal(415, 'a question is JSON');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST_BYTES) throw refusal(413, 'the question is too large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw refusal(400, 'a question is JSON'); }
}

/** Why this computer does not run `body`, or null. */
function mismatch(body, { suite, computer }) {
  const left = body.deadlineAt - Date.now();
  if (left <= 0 || left > MAX_CHECK_MS + CLOCK_SKEW_MS) return 'Its deadline has passed or is too far away';
  if (!suite) return `This computer does not run ${body.suite} of ${body.repository}`;
  if (body.needs.os !== null && body.needs.os !== computer.os) return `This computer runs ${computer.os}, not ${body.needs.os}`;
  if (!suite.gpu) return body.needs.gpu === null ? null : `${body.suite} does not use the GPU`;
  if (body.needs.gpu === null) return `${body.suite} needs a GPU backend named`;
  return computer.gpus.some(({ backend }) => backend === body.needs.gpu) ? null : `This computer has no physical GPU on ${body.needs.gpu}`;
}

/**
 * Serves checks of `repositories` (suites.js) at `host`:`port` to the computers in `requesters`. `computer` is what this
 * one observed of itself: { os, arch, gpus }.
 */
export async function openCheckHost({ directory, host, port, requesters, repositories, computer, start = startCheck, onError = () => {} }) {
  const allowed = new Set(requesters), waiting = new Set();
  const release = await holdProviderDirectory(directory);
  let journal = null, server = null, current = null, draining = false, queue = Promise.resolve();
  try {
    const identity = await openJobKey(path.join(directory, 'job-key.json'));
    journal = await openJournal(path.join(directory, 'checks.sqlite'));
    // Only this computer writes here and none of it is running now, so what a killed server left behind goes.
    for (const name of await fs.readdir(path.join(directory, 'work')).catch(() => [])) {
      if (name.startsWith('check-')) await fs.rm(path.join(directory, 'work', name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }

    /** Signs and keeps the next update about `job`, one at a time and in order, then answers whoever waits for it. */
    const tell = (job, progress) => {
      queue = queue.then(async () => {
        const { updates } = journal.get(job.hash);
        if (ENDED.includes(updates.at(-1)?.body.progress.status)) return;
        const body = { jobHash: job.hash, index: updates.length, previous: updates.at(-1)?.hash ?? null, progress };
        updates.push(await signCheck(identity, { kind: 'update', to: job.from, body }));
        journal.save(job.hash, updates, ENDED.includes(progress.status));
        for (const wake of waiting) wake();
      }).catch(onError);
      return queue;
    };
    for (const { job } of journal.open()) await tell(job, { status: 'failed', reason: 'This computer stopped during the check' });

    const take = job => {
      const { body } = job, repository = Object.hasOwn(repositories, body.repository) ? repositories[body.repository] : null;
      const suite = repository && Object.hasOwn(repository.suites, body.suite) ? repository.suites[body.suite] : null;
      journal.take(job);
      const refused = draining ? 'This computer is stopping' : mismatch(body, { suite, computer });
      if (refused) return tell(job, { status: 'failed', reason: refused });
      if (current) return tell(job, { status: 'failed', reason: 'busy' });
      const check = start({ id: job.hash.slice('sha256:'.length), job: body, repository, suite, computer, directory, onProgress: progress => tell(job, progress) });
      const mine = current = { hash: job.hash, check, ended: check.ended.then(async ending => { await tell(job, ending); if (current === mine) current = null; }) };
      return undefined;
    };
    /** Updates after the first `after`, as soon as there is one. */
    const read = async (jobHash, after, { gone }) => {
      const until = Date.now() + WAIT_MS;
      for (;;) {
        const fresh = journal.get(jobHash).updates.slice(after);
        if (fresh.length || Date.now() >= until || gone.aborted) return { updates: fresh };
        await new Promise(resolve => {
          const done = () => { clearTimeout(timer); waiting.delete(done); gone.removeEventListener('abort', done); resolve(); };
          const timer = setTimeout(done, until - Date.now());
          waiting.add(done); gone.addEventListener('abort', done, { once: true });
        });
      }
    };
    const answers = {
      offer: message => signCheck(identity, { kind: 'offered', to: message.from, body: { computer, suites: offeredSuites(repositories), busy: current !== null } }),
      run(message) {
        checkedRun(message.body);
        if (!journal.get(message.hash)) take(message);
        return {};
      },
      read(message, connection) {
        const { jobHash, after } = message.body;
        requireCheck(hasExactly(message.body, ['jobHash', 'after']) && typeof jobHash === 'string' && Number.isSafeInteger(after) && after >= 0, 'a read names a job and a place');
        // Another computer's job is answered as an unknown one.
        if (journal.get(jobHash)?.job.from !== message.from) throw refusal(404, 'no such check here');
        return read(jobHash, after, connection);
      },
      async cancel(message) {
        requireCheck(hasExactly(message.body, ['job']), 'a cancellation carries its job');
        const job = await verifyCheck(message.body.job, { kinds: ['run'], from: message.from, to: identity.keyId, now: null });
        checkedRun(job.body);
        // A job that never arrived is written down as cancelled, so a late copy of it does not start.
        if (!journal.get(job.hash)) journal.take(job);
        if (current?.hash === job.hash) current.check.cancel(); else await tell(job, { status: 'cancelled', reason: 'It was not running' });
        return {};
      }
    };
    const answer = async (request, gone) => {
      const message = await verifyCheck(await readQuestion(request), { kinds: Object.keys(answers), to: identity.keyId });
      if (!allowed.has(message.from)) throw refusal(403, 'this computer does not answer that one');
      return answers[message.kind](message, { gone });
    };
    server = http.createServer({ headersTimeout: ARRIVE_MS, requestTimeout: ARRIVE_MS, connectionsCheckingInterval: 2000 }, async (request, response) => {
      const left = new AbortController();
      response.once('close', () => left.abort());
      let status = 200, value;
      try { value = await answer(request, left.signal); }
      catch (error) {
        if (!error.status) onError(error);
        status = error.status || 500; value = { schema: CHECK_SCHEMA, error: error.status ? error.message : 'the check host failed' };
        response.setHeader('Connection', 'close');
      }
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
    });
    server.maxConnections = MAX_CONNECTIONS;
    await new Promise((resolve, reject) => { server.once('error', reject).listen(port, host, resolve); });
    const address = `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}`;
    return {
      providerId: identity.keyId, link: `${address}/checks#${identity.keyId}`, running: () => current !== null,
      /** Takes no new check and resolves when the running one has ended. */
      async drain() { draining = true; await current?.ended; await queue; },
      async close() {
        draining = true;
        current?.check.halt('This computer stopped the check');
        await current?.ended; await queue;
        // Whoever waits reads the ending before the address closes.
        await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); setTimeout(() => server.closeAllConnections(), 1000).unref(); });
        journal.close(); release();
      }
    };
  } catch (error) { server?.close(); journal?.close(); release(); throw error; }
}
