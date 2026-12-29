/**
 * @fileoverview `reploid jobs`: signed jobs between two paired computers from the command line (paired-computers.js),
 * with no coordinator and no hosted service. Each line on stdout is one JSON object; trouble goes to stderr.
 *
 * One process at a time holds the asking side's jobs. `submit` keeps it until its job ends or it is interrupted; an
 * interrupted job stays stored and signed, and `read --wait` or `cancel` takes it up again.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { aborted, choose, runSubcommand, usage } from './command-frame.js';
import { jobSnapshot } from './durable-jobs.js';
import { openJobKey } from './job-key.js';
import { openJobStore, TERMINAL_STATES } from './job-store.js';
import { assertRunsOnNode } from './node-model-check.js';
import { jobsHelp } from './jobs-help.js';
import { openPairedJobs, openPairedProvider } from './paired-computers.js';
import { checkProviderTerms } from './paired-terms.js';

const SUBJECT = 'reploid-jobs-command';
const POLL_MS = 100;

/** What this computer runs with: the signed models of this release, its GPU and native WebRTC, each loaded when first needed. */
const thisComputer = {
  models: async () => (await import('../../shared/pool/model-contract.js')).listPoolModels({ enabledOnly: true }),
  peerConnection: async () => {
    const { default: wrtc } = await import('@roamhq/wrtc');
    return wrtc.RTCPeerConnection;
  },
  assertRunsHere: assertRunsOnNode,
  engineService: async () => (await import('../engine/index.js')).engine.wholeModel(),
  async executor({ directory, registry }) {
    // Doppler reports on the console; stdout carries only this command's JSON lines.
    const said = { log: console.log, info: console.info, debug: console.debug };
    console.log = console.info = console.debug = console.error;
    const [{ createLocalPackExecutor }, { prepareLocalPackRelease }, { openPackReleaseCheckpoints }, { createSqliteIndexedDB }, { createNativeGpuHost, withGpuMemoryCheck }] = await Promise.all([
      import('../../shared/pool/local-pack-executor.js'), import('../../shared/pool/pack-release-policy.js'),
      import('../../shared/infrastructure/pack-release-storage.js'), import('./sqlite-indexeddb.js'), import('../native-gpu-host.js')]);
    const service = await thisComputer.engineService();
    const gpu = createNativeGpuHost(() => import('webgpu'));
    // The GPU opens with the first job, not when this computer starts to provide.
    const onGpu = open => async options => withGpuMemoryCheck(await gpu.open(), () => open(options));
    const indexedDB = createSqliteIndexedDB(path.join(directory, 'releases'));
    const executor = createLocalPackExecutor({ registry, service: { ...service, openPack: onGpu(service.openPack), openCapsule: onGpu(service.openCapsule) },
      prepareRelease: options => prepareLocalPackRelease({ ...options, openCheckpoints: () => openPackReleaseCheckpoints({ indexedDB }) }) });
    return { executor, close: async () => { await gpu.close(); Object.assign(console, said); } };
  }
};

/** One line for a job; its output once it completed. The signed evidence stays in the store (`read JOB_ID`). */
const summary = ({ jobId, state, expiresAt, progress, reason, unresolved, result }) => ({ jobId, state, expiresAt,
  ...(progress ? { progress } : {}), ...(reason ? { reason } : {}), ...(unresolved ? { unresolved } : {}),
  ...(result ? { output: result.output } : {}) });

/** Prints the job as it changes until it ends; null when `signal` interrupts, which withdraws nothing. */
async function follow(jobs, jobId, { print, signal }) {
  let shown = null;
  while (!signal.aborted) {
    const job = await jobs.read(SUBJECT, { jobId });
    const current = JSON.stringify([job.state, job.progress]);
    if (current !== shown) { shown = current; print({ event: 'job', ...summary(job) }); }
    if (TERMINAL_STATES.includes(job.state)) return job;
    // Rejects only when interrupted, which ends the loop.
    await delay(POLL_MS, undefined, { signal }).catch(() => {});
  }
  print({ event: 'left-running', jobId });
  return null;
}

async function withJobs({ directory, host, onError }, use) {
  const registry = createPackOperationRegistry();
  const [models, engineService, RTCPeerConnectionImpl] = await Promise.all([host.models(), host.engineService(), host.peerConnection()]);
  const paired = await openPairedJobs({ directory, models, registry, engineService, RTCPeerConnectionImpl, onError });
  try { return await use(paired, models); } finally { paired.close(); }
}

const endedAs = (job, state) => { if (!job) return 130; return job.state === state ? 0 : 1; };

const subcommands = {
  id: { async run({ directory, print }) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    print({ requesterId: (await openJobKey(path.join(directory, 'job-key.json'))).keyId });
    return 0;
  } },
  provide: { options: { allow: { type: 'string', multiple: true }, host: { type: 'string' }, port: { type: 'string' }, model: { type: 'string' } },
    async run({ values, providing, host, print, onError, stop, hurry }) {
      const port = values.port === undefined ? undefined : Number(values.port);
      if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw usage('--port takes 1 to 65535');
      if (!values.allow) throw usage('Name each computer to answer with --allow REQUESTER_ID (reploid jobs id prints it there)');
      try { checkProviderTerms({ requesters: values.allow, host: values.host }); } catch (error) { throw usage(error.message); }
      const registry = createPackOperationRegistry();
      const model = choose(await host.models(), values.model, item => item.modelId, 'model');
      await host.assertRunsHere(model);
      const local = await host.executor({ directory: providing, registry });
      try {
        const provider = await openPairedProvider({ directory: providing, host: values.host, port, model, registry, executor: local.executor,
          requesters: values.allow, RTCPeerConnectionImpl: await host.peerConnection(), onError });
        try {
          print({ event: 'providing', providerId: provider.providerId, link: provider.link, model: model.modelId, allow: [...new Set(values.allow)] });
          await aborted(stop);
          print({ event: 'stopping', running: provider.running() });
          await Promise.race([provider.drain(), aborted(hurry)]);
        } finally { await provider.close(); }
      } finally { await local.close(); }
      print({ event: 'stopped' });
      return 0;
    } },
  pair: { positionals: ['LINK'], run: context => withJobs(context, async paired => {
    const { providerId } = await paired.pair(context.positionals[0], { signal: context.stop });
    context.print({ event: 'paired', providerId, requesterId: paired.requesterId });
    return 0;
  }) },
  submit: { options: { input: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, 'public-input': { type: 'boolean' } },
    async run(context) {
      const { values, print, stop } = context;
      if (!values.input) throw usage('--input FILE is required');
      if (!values['public-input']) throw usage('The other computer can read the input. Add --public-input to send it');
      const { input, options = {}, reference, comparison } = JSON.parse(await fs.readFile(values.input, 'utf8'));
      return withJobs(context, async (paired, models) => {
        const { providerId } = choose(paired.contacts.list(), values.provider, item => item.providerId, 'paired computer');
        const model = choose(models, values.model, item => item.modelId, 'model');
        const { jobId } = await paired.submit(SUBJECT, { requestId: crypto.randomUUID(), providerId, model, input, options, reference, comparison, signal: stop });
        return endedAs(await follow(paired.jobs, jobId, { print, signal: stop }), 'completed');
      });
    } },
  read: { options: { wait: { type: 'boolean' } }, positionals: ['[JOB_ID]'], async run(context) {
    const { values, positionals: [jobId], print, stop, directory } = context;
    if (values.wait) {
      if (!jobId) throw usage('--wait needs a JOB_ID');
      return withJobs(context, async ({ jobs }) => endedAs(await follow(jobs, jobId, { print, signal: stop }), 'completed'));
    }
    const store = await openJobStore(path.join(directory, 'jobs.sqlite'));
    try {
      if (!jobId) { for (const job of store.summaries(SUBJECT, 20)) print(summary(jobSnapshot(job))); return 0; }
      const job = store.get(jobId);
      if (!job) throw usage(`Unknown job ${jobId}`);
      print(jobSnapshot(job));
      return 0;
    } finally { store.close(); }
  } },
  cancel: { positionals: ['JOB_ID'], run: context => withJobs(context, async ({ jobs }) => {
    const { positionals: [jobId], print, stop } = context;
    const { attemptId } = await jobs.read(SUBJECT, { jobId });
    await jobs.cancel(SUBJECT, { jobId, attemptId });
    return endedAs(await follow(jobs, jobId, { print, signal: stop }), 'cancelled');
  }) }
};

/** Runs one `reploid jobs` command and resolves with its exit code. `host` is this computer's models, GPU and WebRTC. */
export const runJobsCommand = (argv, { host = thisComputer, ...io } = {}) => runSubcommand('jobs', { subcommands, help: jobsHelp, more: { host } }, argv, io);
