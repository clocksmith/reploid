/**
 * @fileoverview `reploid checks`: one commit tested on the real hardware of paired computers (docs/native-participant.md#checks-of-one-commit), with
 * no coordinator and no hosted service. A run is one job for each computer it needs; its report is written once they end.
 *
 * As with `reploid jobs`, one process at a time holds the asking side's jobs, an interrupted run stays stored and signed,
 * and `read --wait` or `cancel` takes it up again.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { aborted, runSubcommand, usage } from '../jobs/command-frame.js';
import { openPeerContacts, parseContactLink } from '../jobs/contacts.js';
import { createDurableJobs } from '../jobs/durable-jobs.js';
import { openJobKey } from '../jobs/job-key.js';
import { openJobStore, TERMINAL_STATES } from '../jobs/job-store.js';
import { checkProviderTerms } from '../jobs/paired-terms.js';
import { askOffer, createCheckExecutor } from './check-client.js';
import { CHECKS_PATH, openCheckHost } from './check-host.js';
import { isCommit, isName } from './check-messages.js';
import { composeReport, verifyReport } from './check-report.js';
import { checksHelp } from './checks-help.js';
import { offeredSuites, readSuites } from './suites.js';

const SUBJECT = 'reploid-checks-command';
const DEFAULT_PORT = 18786;
const DEFAULT_MINUTES = 60;
const POLL_MS = 200;
const MAX_RUN = 32;
const SYSTEMS = { darwin: 'macos', win32: 'windows', linux: 'linux' };
const PROBE = fileURLToPath(new URL('./gpu-probe.js', import.meta.url));

/** What this computer observes of itself when it starts to provide. */
const thisComputer = {
  async describe() {
    const { stdout } = await promisify(execFile)(process.execPath, [PROBE], { timeout: 60_000, windowsHide: true });
    return { os: SYSTEMS[process.platform] ?? process.platform, arch: process.arch, gpus: JSON.parse(stdout) };
  }
};

const runOf = job => job.requestId.split(':')[0];
const needText = ({ os, gpu }) => [os ?? 'any', ...(gpu ? [gpu] : [])].join('/');

/** One line for one check of a run. */
function line(job) {
  const { needs, commit, suite, repository } = job.envelope.body, last = job.receipt?.body.progress;
  return { runId: runOf(job), need: needText(needs), computer: job.providerId, repository, commit, suite, state: job.state,
    ...(job.state === 'completed' ? { outcome: job.result.outcome, ...(job.result.reasons.length ? { reasons: job.result.reasons } : {}) } : {}),
    ...(last?.reason || job.reason ? { reason: last?.reason ?? job.reason } : {}),
    ...(!TERMINAL_STATES.includes(job.state) && job.progress ? { progress: job.progress } : {}), ...(job.unresolved ? { unresolved: true } : {}) };
}

/** Opens this side's key, contacts and jobs, and resumes what an earlier process left unsettled. */
async function withRuns({ directory, onError }, use) {
  const identity = await openJobKey(path.join(directory, 'job-key.json'));
  const contacts = await openPeerContacts(path.join(directory, 'contacts.json'));
  const store = await openJobStore(path.join(directory, 'checks.sqlite'));
  const jobs = createDurableJobs({ store, executor: createCheckExecutor({ identity, contacts }), maxUnsettledPerSubject: MAX_RUN, onError });
  try {
    jobs.start();
    return await use({ identity, contacts, store, jobs, checksOf: runId => {
      const found = store.recent(SUBJECT, 10_000).filter(job => runOf(job) === runId).reverse();
      if (!found.length) throw usage(`Unknown run ${runId}`);
      return found;
    } });
  } finally { jobs.close(); store.close(); }
}

/** Prints a run's checks as they change until all have ended; false when `signal` interrupts, which withdraws nothing. */
async function follow({ checksOf }, runId, { print, signal }) {
  const shown = new Map();
  while (!signal.aborted) {
    const checks = checksOf(runId);
    for (const job of checks.filter(item => shown.get(item.jobId) !== item.revision)) { shown.set(job.jobId, job.revision); print({ event: 'check', ...line(job) }); }
    if (checks.every(job => TERMINAL_STATES.includes(job.state))) return true;
    // Rejects only when interrupted, which ends the loop.
    await delay(POLL_MS, undefined, { signal }).catch(() => {});
  }
  print({ event: 'left-running', runId });
  return false;
}

/** Signs, writes and prints the report of a run whose checks have ended; resolves with whether it passed. */
async function report({ identity, checksOf }, runId, { directory, print }) {
  const signed = await composeReport(identity, checksOf(runId).map(job => ({ job: job.envelope, ending: job.receipt })));
  const file = path.join(directory, 'reports', `${runId}.json`);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, `${JSON.stringify(signed)}\n`, { mode: 0o600 });
  print({ event: 'report', runId, file, ...await verifyReport(signed) });
  return signed.body.passed;
}

const parseNeed = text => {
  const [os, gpu = null, ...more] = text.split('/');
  if (more.length || !isName(os) || (gpu !== null && !isName(gpu))) throw usage(`--need takes SYSTEM or SYSTEM/BACKEND, such as linux/vulkan, not ${text}`);
  return { os, gpu };
};

/** Every paired computer with what it answers now; one that does not answer has an `error`. */
const askComputers = ({ identity, contacts }, { signal }) => Promise.all(contacts.list().map(async contact => {
  try { return { providerId: contact.providerId, ...await askOffer(identity, contact, { signal }) }; }
  catch (error) { signal.throwIfAborted(); return { providerId: contact.providerId, error: `It did not answer: ${error.cause?.code ?? error.message}` }; }
}));

/** The computer for each need, or a refusal that says which need no paired computer meets. */
function assign(offers, { needs, repository, suite }) {
  const able = offers.flatMap(offer => {
    const terms = offer.suites?.find(item => item.repository === repository && item.suite === suite);
    return terms ? [{ ...offer, minutes: terms.minutes, backends: terms.gpu ? offer.computer.gpus.map(({ backend }) => backend) : [null] }] : [];
  });
  if (!needs) return able.flatMap(offer => offer.backends.slice(0, 1).map(gpu => ({ offer, need: { os: offer.computer.os, gpu } })));
  const taken = new Set();
  return needs.map(need => {
    const offer = able.find(item => !taken.has(item.providerId) && item.computer.os === need.os && item.backends.includes(need.gpu));
    if (!offer) throw new Error(`No paired computer that is free for it runs ${suite} of ${repository} on ${needText(need)}`);
    taken.add(offer.providerId);
    return { offer, need };
  });
}

const subcommands = {
  id: { async run({ directory, print }) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    print({ requesterId: (await openJobKey(path.join(directory, 'job-key.json'))).keyId });
    return 0;
  } },
  provide: { options: { allow: { type: 'string', multiple: true }, host: { type: 'string', default: '127.0.0.1' }, port: { type: 'string', default: String(DEFAULT_PORT) }, suites: { type: 'string' } },
    async run({ values, providing, self, print, onError, stop, hurry }) {
      const port = Number(values.port);
      if (!(Number.isInteger(port) && port >= 0 && port < 65536)) throw usage('--port takes 0 to 65535');
      try { checkProviderTerms({ requesters: values.allow, host: values.host }); } catch (error) { throw usage(error.message); }
      const repositories = await readSuites(path.resolve(values.suites ?? path.join(providing, 'suites.json')));
      const computer = await self.describe();
      const host = await openCheckHost({ directory: providing, host: values.host, port, requesters: values.allow, repositories, computer, onError });
      try {
        print({ event: 'providing', providerId: host.providerId, link: host.link, computer, suites: offeredSuites(repositories), allow: [...new Set(values.allow)] });
        await aborted(stop);
        print({ event: 'stopping', running: host.running() });
        await Promise.race([host.drain(), aborted(hurry)]);
      } finally { await host.close(); }
      print({ event: 'stopped' });
      return 0;
    } },
  pair: { positionals: ['LINK'], async run({ directory, positionals: [link], print, stop }) {
    const contact = parseContactLink(link, { path: CHECKS_PATH, command: 'reploid checks provide' }), identity = await openJobKey(path.join(directory, 'job-key.json'));
    const { computer, suites } = await askOffer(identity, contact, { signal: stop }).catch(error => {
      stop.throwIfAborted();
      throw new Error(`That computer did not answer at its address: ${error.cause?.code ?? error.message}`, { cause: error });
    });
    await (await openPeerContacts(path.join(directory, 'contacts.json'))).save(contact);
    print({ event: 'paired', providerId: contact.providerId, requesterId: identity.keyId, computer, suites });
    return 0;
  } },
  computers: { async run({ directory, print, stop }) {
    const identity = await openJobKey(path.join(directory, 'job-key.json')), contacts = await openPeerContacts(path.join(directory, 'contacts.json'));
    for (const offer of await askComputers({ identity, contacts }, { signal: stop })) print(offer);
    return 0;
  } },
  run: { options: { repo: { type: 'string' }, commit: { type: 'string' }, suite: { type: 'string' }, need: { type: 'string', multiple: true }, minutes: { type: 'string' } },
    async run(context) {
      const { values: { repo: repository, commit, suite, need, minutes = DEFAULT_MINUTES }, print, stop } = context;
      if (!isName(repository) || !isName(suite)) throw usage('Name what to run with --repo NAME and --suite NAME');
      if (!isCommit(commit)) throw usage('--commit takes the full hash of one commit');
      if (!(Number(minutes) > 0)) throw usage('--minutes takes a number above 0');
      const needs = need?.map(parseNeed);
      return withRuns(context, async runs => {
        const chosen = assign(await askComputers(runs, { signal: stop }), { needs, repository, suite });
        if (!chosen.length) throw new Error(`No paired computer that answers runs ${suite} of ${repository}`);
        if (chosen.length > MAX_RUN) throw usage(`One run takes at most ${MAX_RUN} computers`);
        const runId = crypto.randomUUID();
        for (const [index, { offer, need: needed }] of chosen.entries()) {
          await runs.jobs.submit(SUBJECT, { requestId: `${runId}:${index}`, request: { providerId: offer.providerId, repository, commit, suite, needs: needed, minutes: Math.min(Number(minutes), offer.minutes) } });
        }
        if (!await follow(runs, runId, { print, signal: stop })) return 130;
        return await report(runs, runId, context) ? 0 : 1;
      });
    } },
  read: { options: { wait: { type: 'boolean' } }, positionals: ['[RUN_ID]'], async run(context) {
    const { values, positionals: [runId], print, stop, directory } = context;
    if (values.wait) {
      if (!runId) throw usage('--wait needs a RUN_ID');
      return withRuns(context, async runs => {
        if (!await follow(runs, runId, { print, signal: stop })) return 130;
        return await report(runs, runId, context) ? 0 : 1;
      });
    }
    const store = await openJobStore(path.join(directory, 'checks.sqlite'));
    try {
      const kept = store.recent(SUBJECT, 10_000).filter(job => !runId || runOf(job) === runId);
      if (runId && !kept.length) throw usage(`Unknown run ${runId}`);
      for (const job of runId ? kept.reverse() : kept.slice(0, 20)) print(line(job));
      return 0;
    } finally { store.close(); }
  } },
  cancel: { positionals: ['RUN_ID'], run: context => withRuns(context, async runs => {
    const { positionals: [runId], print, stop } = context;
    for (const { jobId, attemptId } of runs.checksOf(runId)) await runs.jobs.cancel(SUBJECT, { jobId, attemptId });
    if (!await follow(runs, runId, { print, signal: stop })) return 130;
    return runs.checksOf(runId).every(job => job.state === 'cancelled') ? 0 : 1;
  }) },
  verify: { positionals: ['FILE'], async run({ positionals: [file], print }) {
    const verified = await verifyReport(JSON.parse(await fs.readFile(file, 'utf8')));
    print(verified);
    return verified.passed ? 0 : 1;
  } }
};

/** Runs one `reploid checks` command and resolves with its exit code. `self` is what this computer observes of itself. */
export const runChecksCommand = (argv, { self = thisComputer, ...io } = {}) => runSubcommand('checks', { subcommands, help: checksHelp, more: { self } }, argv, io);
