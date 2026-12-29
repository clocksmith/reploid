/**
 * The durable host's executor for signed Pack jobs. This server signs as the requester, sends over the bus it is given,
 * or over a connection it opens to each attempt's provider (`connect`), and checks every ending offline against the job
 * it signed. It composes the library's requester and episode verifier
 * from the shared Pack checks; it loads no engine. The engine service, when given, rebuilds incremental streams; without
 * one, only formats that need none can run.
 *
 * One requester serves one attempt, so jobs run side by side on one bus; each requester takes only its own job's updates.
 */
import { setTimeout as delay } from 'node:timers/promises';
import { assessPeerOperation, validateOperationReference } from '../../shared/pool/operation-acceptance.js';
import { PACK_JOB_POLICY, resolvePackJobPolicy } from '../../shared/pool/peer-pack-job-policy.js';
import { PEER_MESSAGE_TYPES } from '../../shared/pool/peer-protocol.js';
import { createPackOperationRegistry } from '../../shared/pool/pack-operation-adapters.js';
import { snapshotPackOperationData as snapshot, assertPackOperationEvent, createPackOperationStream }
  from '../../shared/pool/pack-operation-checks.js';
import { hashDopplerEvidence as hashEvidence } from '../../shared/pool/executable-pack.js';
import { PACK_UPDATE_SCHEMA, PACK_CANCEL_SCHEMA, requirePackJob, packJobBytes, createPackPeerJob, verifyPackPeerJob,
  verifyPackPeerMessage, signPackPeerMessage } from '../../shared/pool/peer-pack-job.js';
import { createPackRequesterFactory, createPackEpisodeVerifier } from '../../packages/reploid/src/mesh/jobs/index.js';

// `acceptanceMode` is the shared policy's (operation-acceptance.js): `reference` unless named, `execution` where that policy allows it.
const REQUEST_FIELDS = ['advert', 'model', 'input', 'options', 'limits', 'consent', 'acceptanceMode', 'comparisonPolicy', 'reference', 'resources', 'adapterSet'];
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const filled = value => isObject(value) && Object.keys(value).length > 0;
/** A request this server will not sign is the caller's mistake: 400, with the check that refused it. */
const refused = error => Object.assign(new Error(String(error?.message || 'The Pack job request is invalid').slice(0, 512)),
  { status: 400, code: 'JOB_REQUEST_INVALID' });

export function createPackJobExecutor({ identity, bus = null, connect = null, models, registry = createPackOperationRegistry(), engineService = null,
  policy = PACK_JOB_POLICY, retryMs, maxDeliveries, onError = () => {} }) {
  requirePackJob(typeof identity?.keyId === 'string' && identity.keyId.length > 0, 'a requester identity is required');
  requirePackJob((typeof bus?.send === 'function' && typeof bus.subscribe === 'function') !== (typeof connect === 'function'),
    'a message bus or a provider connector is required, not both');
  const ports = { assessPeerOperation, validateOperationReference, PACK_JOB_POLICY, resolvePackJobPolicy, PEER_MESSAGE_TYPES,
    createPackOperationRegistry, snapshot, assertPackOperationEvent, createPackOperationStream, hashEvidence, engineService,
    PACK_UPDATE_SCHEMA, PACK_CANCEL_SCHEMA, requirePackJob, packJobBytes, createPackPeerJob, verifyPackPeerJob,
    verifyPackPeerMessage, signPackPeerMessage };
  const { createPackPeerRequester } = createPackRequesterFactory(ports);
  const { verifyPackPeerEpisode } = createPackEpisodeVerifier(ports);
  const resolved = resolvePackJobPolicy(policy);
  const pinned = snapshot(models);
  const requester = on => createPackPeerRequester({ identity, bus: on, models: pinned, registry, policy,
    ...(retryMs === undefined ? {} : { retryMs }), ...(maxDeliveries === undefined ? {} : { maxDeliveries }), onError });

  /** What the host keeps of an ending: the verified output for the caller, and the signed messages that prove it. */
  // A stop the provider signed without being asked (`unrequested`) is a failure, whatever its status.
  const ending = (value, unrequested = false) => ['cancelled', 'failed', 'busy'].includes(value.status)
    ? { status: value.status === 'cancelled' && !unrequested ? 'cancelled' : 'failed', reason: value.status, receipt: { update: value.update, updates: value.updates } }
    : { status: 'completed', result: { output: value.execution.output, receipt: value.execution.receipt, assessment: value.assessment },
      receipt: { acceptance: value.acceptance, updates: value.updates } };

  /**
   * The most an ending of a job with these limits takes: its whole signed stream, the last update's content once more
   * (as the result, or as the signed stop), and this server's assessment and signed acceptance.
   */
  const endingBytes = limits => limits.maxStreamBytes + Math.min(limits.maxStreamBytes, resolved.limits.maxWireBytes) + 1024 * 1024;

  /** The attempt's own connection to its provider, or the shared bus; a connection closes with its attempt. */
  async function reach(job, signal) {
    if (!connect) return { bus, close() {} };
    const transport = await connect({ providerId: job.toPeerId, assignment: job.body.assignment, signal });
    requirePackJob(typeof transport?.bus?.send === 'function' && typeof transport.bus.subscribe === 'function'
      && typeof transport.close === 'function', 'a closable provider connection is required');
    return transport;
  }

  function open(envelope, { onUpdate, updates = [] } = {}, withdrawing) {
    const { job, reference = null } = envelope;
    // What this host has kept of the answer, the updates before this attempt included: a new connection starts from here.
    const kept = [...updates];
    const report = ({ index, hash, status }) => { if (index === kept.length) kept.push(hash); return onUpdate?.({ index, hash, progress: { status } }); };
    const lifetime = new AbortController();
    let client = null, transport = null, withdrawal = null, wantWithdrawal = withdrawing, done = false, mayBeSent = false;
    const withdraw = () => {
      withdrawal = client.withdraw({ job, reference, onUpdate: report, updates: [...kept] });
      withdrawal.catch(() => {});
      return withdrawal;
    };
    /** One connection's part of the attempt: its ending, or the error that stopped it. */
    async function listen() {
      transport = await reach(job, lifetime.signal);
      lifetime.signal.throwIfAborted();
      client = requester(transport.bus);
      // A cancellation that came while the connection opened goes out as a withdrawal: an earlier process may have sent the job.
      let current = wantWithdrawal ? withdraw() : client.runPrepared({ job, reference, kept: [...kept], onUpdate: report });
      for (;;) {
        try { return ending(await current); } catch (error) {
          // The provider's signed failure is an ending too, checked like the others before it is kept.
          if (error?.code === 'PACK_PROVIDER_FAILED' && error.ending) return ending(error.ending, true);
          // A live attempt that became a withdrawal hands its ending to the withdrawal.
          if (error?.code !== 'PACK_WITHDRAWN' || !withdrawal || current === withdrawal) throw error;
          current = withdrawal;
        }
      }
    }
    async function hangUp() {
      const [last, over] = [client, transport];
      client = transport = withdrawal = null;
      last?.close();
      await over?.close();
    }
    const settled = (async () => {
      try {
        // A lost connection withdraws nothing: the provider keeps the job, or its journal after a restart. The same signed
        // job over a new connection gets the kept updates again and then the rest, or the provider's signed stop.
        for (let idle = 0, had = kept.length; ;) {
          try { return await listen(); } catch (error) {
            // Once the job may be out, a connection that does not open is one more lost one.
            if (!connect || (error?.code !== 'PACK_TRANSPORT_DISCONNECTED' && !(mayBeSent && !client))) throw error;
            // `idle` counts the connections in a row that brought nothing new. After one of those the next waits a little.
            idle = kept.length > had ? 0 : idle + 1;
            if (idle >= (maxDeliveries ?? resolved.retry.maxDeliveries)) throw error;
            had = kept.length; mayBeSent = true;
            await hangUp();
            if (idle) await delay(retryMs ?? resolved.retry.delayMs, undefined, { signal: lifetime.signal }).catch(() => {});
            lifetime.signal.throwIfAborted();
          }
        }
      } finally { done = true; await hangUp(); }
    })();
    return {
      settled,
      /** True until the job can have left this server: its connection still opening, or its requester not yet delivering. */
      unsent() {
        if (done || mayBeSent) return false;
        if (!client) return true;
        const state = client.getState();
        return state.active && state.deliveries === 0;
      },
      detach() {
        if (done) return;
        done = true;
        // The requester settles as detached before its connection closes under it.
        client?.detach(); client?.close();
        lifetime.abort(Object.assign(new Error('requester detached'), { code: 'PACK_DETACHED' }));
      },
      cancel() {
        if (done || withdrawal || wantWithdrawal) return;
        wantWithdrawal = true;
        if (client) withdraw();
      }
    };
  }

  /**
   * The cancelled or failed ending: each replayed update and the ending are the provider's, in order, after what this
   * server kept. A failure is the provider's signed word that it stopped (failed, busy, or cancelled unasked; no
   * event) and replays every kept update; a cancellation may come alone, as a 0.2.14 provider sends it.
   */
  async function verifySignedStop(job, receipt, kept, statuses, { wholePrefix = false } = {}) {
    requirePackJob(isObject(receipt?.update) && Array.isArray(receipt.updates) && receipt.updates.length > 0, 'signed cancellation ending required');
    // The list ends with the very ending, frame for frame; every frame before it is checked as a replay.
    requirePackJob(await hashEvidence(receipt.updates.at(-1)) === await hashEvidence(receipt.update), 'the receipt does not end with its ending');
    const jobPolicy = job.body.intent.jobPolicy ? resolvePackJobPolicy(job.body.intent.jobPolicy) : resolved;
    const requestHash = await hashEvidence(job.body.request);
    const replayed = receipt.updates.slice(0, -1);
    const issuedAt = Date.parse(job.createdAt);
    // The provider's clock may run ahead of or behind this server's by the policy's allowance.
    const skew = jobPolicy.limits.maxClockSkewMs;
    for (const update of [...replayed, receipt.update]) {
      const createdAt = Date.parse(update?.createdAt);
      requirePackJob(Number.isFinite(createdAt) && createdAt >= issuedAt - skew && createdAt <= Date.now() + skew, 'update time outside the job');
      await verifyPackPeerMessage(update, { type: PEER_MESSAGE_TYPES.EXECUTION_RESULT, recipient: job.fromPeerId,
        sender: job.toPeerId, now: createdAt, policy: jobPolicy });
      requirePackJob(update.body?.schema === PACK_UPDATE_SCHEMA && update.body.jobHash === job.messageHash
        && update.body.requestHash === requestHash && update.expiresAt === job.expiresAt, 'cancellation binding mismatch');
    }
    // The ending may already be the last kept update: the requester reports it like any other.
    const before = kept.at(-1) === receipt.update.messageHash ? kept.slice(0, -1) : kept;
    requirePackJob(replayed.length === before.length || (!wholePrefix && replayed.length === 0),
      wholePrefix ? 'a signed failure replays every kept update' : 'a cancellation replays every kept update or none');
    for (const [index, update] of replayed.entries()) {
      requirePackJob(update.body.updateIndex === index && update.body.previousUpdateHash === (replayed[index - 1]?.messageHash ?? null)
        && before[index] === update.messageHash && update.body.status === 'partial', 'replayed update differs');
    }
    const body = receipt.update.body;
    requirePackJob(statuses.includes(body.status) && body.event === null && body.updateIndex === before.length
      && body.previousUpdateHash === (before.at(-1) ?? null), 'cancellation does not follow the kept updates');
    return true;
  }

  /** The completed ending: the whole signed stream and this server's acceptance verify, and the result is theirs. */
  async function verifyCompleted(job, reference, value, kept) {
    const { acceptance, updates } = value.receipt ?? {};
    requirePackJob(Array.isArray(updates) && updates.length === kept.length
      && updates.every((update, index) => update?.messageHash === kept[index]), 'the ending does not cover the kept updates');
    const episode = await verifyPackPeerEpisode({ job, updates, acceptance, reference, models: pinned, registry, runtimeService: engineService });
    requirePackJob(acceptance.fromPeerId === identity.keyId, 'acceptance signed by another requester');
    const claimed = await hashEvidence(value.result ?? null);
    const proven = await hashEvidence({ output: episode.execution.output, receipt: episode.execution.receipt, assessment: episode.assessment });
    requirePackJob(claimed === proven, 'the result is not the verified execution');
    return true;
  }

  return Object.freeze({
    requesterId: identity.keyId,
    validate(request) {
      try {
        const deadlineAt = request?.limits?.deadlineAt, left = deadlineAt - Date.now();
        requirePackJob(isObject(request) && Object.keys(request).every(key => REQUEST_FIELDS.includes(key))
          && filled(request.advert) && filled(request.model) && filled(request.consent) && filled(request.resources)
          && request.input !== undefined && isObject(request.limits), 'a Pack job request names an advert, a model, input, consent, resources and limits');
        // A deadline already past is refused when the job would be signed: a retry of a job kept earlier still finds it.
        requirePackJob(Number.isSafeInteger(deadlineAt) && deadlineAt > 0 && left <= resolved.limits.maxJobMs, 'a bounded deadline is required');
        return snapshot(request);
      } catch (error) { throw refused(error); }
    },
    async prepare({ request }) {
      const { reference = null, ...options } = request;
      let job;
      try {
        requirePackJob(request.limits.deadlineAt > Date.now(), 'the deadline has passed');
        job = await createPackPeerJob({ ...options, identity, registry, policy });
        await verifyPackPeerJob(job, { providerId: job.toPeerId, models: pinned, registry, policy });
        await validateOperationReference({ job, reference, registry });
      } catch (error) { throw refused(error); }
      const intent = job.body.intent;
      return { jobId: intent.jobId, attemptId: intent.attemptId, expiresAt: intent.limits.deadlineAt, jobHash: job.messageHash,
        providerId: job.toPeerId, envelope: snapshot({ job, reference }), endingBytes: endingBytes(intent.limits) };
    },
    dispatch: (envelope, hooks) => open(envelope, hooks, false),
    withdraw: (envelope, hooks) => open(envelope, hooks, true),
    async verifyTerminal(envelope, value, { updates = [] } = {}) {
      const job = await verifyPackPeerJob(envelope.job, { providerId: envelope.job.toPeerId, models: pinned, registry,
        now: Date.parse(envelope.job.createdAt), allowLegacy: true, policy });
      requirePackJob(job.fromPeerId === identity.keyId, 'the job belongs to another requester');
      if (value?.status === 'cancelled') return verifySignedStop(job, value.receipt, updates, ['cancelled']);
      if (value?.status === 'failed') return verifySignedStop(job, value.receipt, updates, ['failed', 'busy', 'cancelled'], { wholePrefix: true });
      if (value?.status === 'completed') return verifyCompleted(job, envelope.reference, value, updates);
      return false;
    }
  });
}
