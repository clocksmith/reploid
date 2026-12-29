// @vitest-environment node
// Local WebRTC, real signed capsule and durable receipts. Synthetic logits only.
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import wrtc from '@roamhq/wrtc';
import { expect, it } from 'vitest';
import { runJobsCommand } from '../../server/jobs/jobs-command.js';
import { aborted } from '../../server/jobs/command-frame.js';
import { openPackProviderState } from '../../server/jobs/provider-state.js';
import { createSqliteIndexedDB } from '../../server/jobs/sqlite-indexeddb.js';
import { openPackReleaseCheckpoints } from '../../shared/infrastructure/pack-release-storage.js';
import { prepareLocalPackRelease } from '../../shared/pool/pack-release-policy.js';
import { verifyPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { capsuleExecutor, signedJobsCapsule } from '../fixtures/node-jobs-capsule.js';

function command(host, directory, args, onLine = () => {}) {
  const signals = new EventEmitter(), lines = [], errors = [];
  const stop = () => signals.emit('SIGINT');
  const ended = runJobsCommand([...args, '--state', directory], { host, signals,
    print(line) { lines.push(line); onLine(line, stop); }, warn: message => errors.push(message) });
  return { ended, lines, errors, stop };
}

async function run(host, directory, args, onLine, expected = 0) {
  const job = command(host, directory, args, onLine);
  expect(await job.ended, JSON.stringify({ errors: job.errors, last: job.lines.at(-1) })).toBe(expected);
  return job.lines.at(-1);
}

it.each([2, 3])('admits a signed Node v%i capsule and persists verified completion and cancellation through jobs', async version => {
  const { model, capsule, assertRunsHere } = await signedJobsCapsule({ version });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-capsule-'));
  const owner = path.join(root, 'owner'), asker = path.join(root, 'asker'), input = path.join(root, 'job.json');
  const openCheckpoints = () => openPackReleaseCheckpoints({
    indexedDB: createSqliteIndexedDB(path.join(owner, 'providing', 'releases'))
  });
  const { executor, service } = capsuleExecutor(capsule, options => prepareLocalPackRelease({ ...options, openCheckpoints }));
  let hold = false;
  const host = {
    models: async () => [model], assertRunsHere, peerConnection: async () => wrtc.RTCPeerConnection, engineService: async () => service,
    executor: async () => ({ close: () => executor.close(), executor: { ...executor,
      run: options => executor.run({ ...options, async onPartial(event) {
        await options.onPartial(event);
        if (hold) await aborted(AbortSignal.any([options.signal, AbortSignal.timeout(10000)]));
      } })
    } })
  };
  const ask = (args, ...extra) => run(host, asker, args, ...extra);
  const started = Promise.withResolvers();
  let provider;
  try {
    const { requesterId } = await ask(['id']);
    provider = command(host, owner, ['provide', '--allow', requesterId], line => {
      if (line.event === 'providing') started.resolve(line);
    });
    const { link, providerId } = await Promise.race([started.promise, provider.ended.then(() => { throw Error(provider.errors.join(' ')); })]);
    expect(await ask(['pair', link])).toMatchObject({ event: 'paired', providerId, requesterId });
    await fs.writeFile(input, JSON.stringify({ input: { prompt: 'question' }, options: { maxTokens: 2, maxSeqLen: 16,
      temperature: 0, topP: 1, topK: 1, repetitionPenalty: 1, repetitionPenaltyWindow: 8, useChatTemplate: false } }));
    const submit = ['submit', '--input', input, '--public-input'];
    const done = await ask(submit);
    expect(done.state).toBe('completed');
    const complete = await ask(['read', done.jobId]);
    expect(complete.result.assessment).toMatchObject({ accepted: true, claim: 'execution-identity-only' });
    expect(complete.result.receipt).toMatchObject({ capsule: { envelopeDigest: model.executablePack.envelopeDigest },
      targetPlanDigest: model.executablePack.acceptedTargetPlanDigests[0] });
    if (version === 3) {
      const [event] = model.packOpenOptions.releaseEvents;
      expect(complete.result.receipt).toMatchObject({ releaseEventDigest: event.digest,
        releaseAuthorization: { mode: 'managed', eventExpired: false, retainedLocalUse: null } });
      const reopened = await prepareLocalPackRelease({ model, openCheckpoints });
      try {
        expect(reopened.options.releasePolicy.checkpoint).toEqual({ sequence: event.sequence, digest: event.digest });
      } finally { reopened.close(); }
    }
    expect(complete.result.output.tokenIds).toEqual([0, 0]);
    await verifyPackPeerMessage(complete.receipt.acceptance, { type: PEER_MESSAGE_TYPES.ACCEPTANCE,
      recipient: providerId, sender: requesterId });

    hold = true;
    const left = await ask(submit, (line, stop) => { if (line.progress?.status === 'partial') stop(); }, 130);
    expect(left.event).toBe('left-running');
    expect(await ask(['cancel', left.jobId])).toMatchObject({ state: 'cancelled' });
    const cancelled = await ask(['read', left.jobId]);
    expect(cancelled.state).toBe('cancelled');
    expect(cancelled.receipt.update.body.status).toBe('cancelled');
    for (const job of [complete, cancelled]) {
      expect(job.receipt.updates.at(-1).body.status).toBe(job.state);
      for (const update of job.receipt.updates) {
        await verifyPackPeerMessage(update, { type: PEER_MESSAGE_TYPES.EXECUTION_RESULT, recipient: requesterId, sender: providerId });
      }
    }
    provider.stop();
    expect(await provider.ended).toBe(0);
    const state = await openPackProviderState({ directory: path.join(owner, 'providing') });
    try {
      expect(state.identity.keyId).toBe(providerId);
      expect(await state.journal.getStats()).toMatchObject({ attempts: 2, states: { completed: 1, cancelled: 1, running: 0 },
        storage: 'sqlite', persistence: 'node-file' });
    } finally { state.journal.close(); }
  } finally {
    provider?.stop();
    await provider?.ended;
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30000);
