/** Reusable complete-job behavior. The host supplies policy, protocol and execution ports. */
import { abortableBefore } from '../../cancellation.js';

export function createPackProviderFactory(ports) {
  const { engineService, PEER_MESSAGE_TYPES, createLocalPackExecutor, createPackOperationRegistry, snapshot, assertPackOperationEvent, createPackOperationStream, hashEvidence, openPackJobJournal, PACK_JOB_POLICY, resolvePackJobPolicy, PACK_JOB_SCHEMA, PACK_UPDATE_SCHEMA, PACK_CANCEL_SCHEMA, packJobBytes, requirePackJob, verifyPackPeerJob, verifyPackPeerMessage, signPackPeerMessage, packPeerModel, createPackProviderAdvert } = ports;
  for (const name of ["engineService","PEER_MESSAGE_TYPES","createLocalPackExecutor","createPackOperationRegistry","snapshot","assertPackOperationEvent","createPackOperationStream","hashEvidence","openPackJobJournal","PACK_JOB_POLICY","resolvePackJobPolicy","PACK_JOB_SCHEMA","PACK_UPDATE_SCHEMA","PACK_CANCEL_SCHEMA","packJobBytes","requirePackJob","verifyPackPeerJob","verifyPackPeerMessage","signPackPeerMessage","packPeerModel","createPackProviderAdvert"]) {
    if (ports[name] === undefined) throw new TypeError('Missing createPackProviderFactory port: ' + name);
  }










/** One physical executor, bounded replay records, and cooperative cancellation. */
function createPackPeerProvider({ identity, bus, models, authorize, adapterResolver = null,
  registry = createPackOperationRegistry(), runtimeService = engineService, executor = createLocalPackExecutor({ registry, service: runtimeService }),
  policy: policyInput = PACK_JOB_POLICY, journal: suppliedJournal = null, journalName = policyInput.persistence.databaseName,
  maxAttempts = policyInput.persistence.maxRecords, maxRetainedBytes = policyInput.persistence.maxSavedBytes, onError = () => {},
  reconnectGraceMs = 0 }) {
  const policy = resolvePackJobPolicy(policyInput);
  requirePackJob(typeof authorize === 'function', 'provider admission callback required');
  requirePackJob(Number.isSafeInteger(reconnectGraceMs) && reconnectGraceMs >= 0, 'reconnect grace must be a whole number of milliseconds');
  requirePackJob(Number.isSafeInteger(maxAttempts) && maxAttempts > 0 && maxAttempts <= policy.persistence.recordCeiling
    && Number.isSafeInteger(maxRetainedBytes) && maxRetainedBytes > 0 && maxRetainedBytes <= policy.persistence.byteCeiling, 'invalid provider retention limits');
  models = snapshot(models);
  const records = new Map();
  const writer = crypto.randomUUID();
  let journal = suppliedJournal, journalOpening = null;
  const storage = async () => {
    if (!journal) journal = await (journalOpening ??= openPackJobJournal({ providerId: identity.keyId,
      policy: policy.persistence, name: journalName, maxAttempts, maxBytes: maxRetainedBytes }));
    return journal;
  };
  const descriptor = record => ({ requesterId: record.requesterId, jobId: record.jobId,
    attemptId: record.attemptId, jobHash: record.job.messageHash, expiresAt: record.expiresAt,
    ...(record.job ? { job: record.job } : {}),
    binding: { requestHash: record.requestHash, assignmentId: record.job.body.assignment.assignmentId,
      operation: record.job.body.request.operation, model: record.job.body.intent.model,
      adapterSet: record.job.body.intent.adapterSet, attemptNumber: record.job.body.intent.attemptNumber } });
  const lifecycle = new AbortController();
  let retainedBytes = 0, queued = 0, queuedBytes = 0, closed = false, active = null, incoming = Promise.resolve();
  // Counts disconnects; a message carries the count from when it arrived, so a requester that dropped again while its
  // message was being checked is not taken as back.
  let disconnects = 0, everyoneDropped = { at: 0, time: 0 };
  // The count and time of each requester's latest disconnect (bounded: the oldest is forgotten first).
  const dropped = new Map();
  const keyFor = (sender, hash) => `${sender}/${hash}`;
  const prune = () => {
    for (const [key, record] of records) if (record !== active && record.expiresAt <= Date.now()) {
      retainedBytes -= record.bytes; records.delete(key);
    }
  };
  const current = record => {
    record.controller.signal.throwIfAborted();
    requirePackJob(!closed && active === record && Date.now() < record.expiresAt, 'attempt is no longer current');
  };
  // Admission stops waiting on cancellation or at the job's expiry; the host's authorization call is not cancelled.
  const admitted = async (job, signal = lifecycle.signal) => {
    requirePackJob(await abortableBefore(async () => {
      if (job.body.intent.adapterSet.length) {
        requirePackJob(typeof adapterResolver?.assertCurrent === 'function', 'adapter admission owner required');
        await adapterResolver.assertCurrent({ adapterSet: job.body.intent.adapterSet, model: job.body.intent.model });
      }
      return authorize(job);
    }, signal, { deadline: Date.parse(job.expiresAt), expired: () => new Error('admission deadline exceeded') }) === true,
    'application did not authorize public delegation');
  };

  /**
   * Sends one job's messages in the order they were kept: a replay and a newly signed update never cross on the wire,
   * and one failed send does not stop the next.
   */
  function sendInOrder(record, message) {
    const sent = (record.outbox ?? Promise.resolve()).then(() => bus.send(message));
    record.outbox = sent.catch(() => {});
    return sent;
  }
  /**
   * Replays the signed responses kept for a job to a requester that withdraws it, queued in the job's send order so they
   * precede any new ending. Stored output is released only while the job is live and its admission still holds:
   * authorization and, for an adapted job, a current adapter publication. A refused replay leaves the withdrawal recorded.
   */
  function replayKept(record) {
    if (!record.job) return;
    // The responses kept when the withdrawal arrived; later ones go out through the same order on their own.
    const kept = [...record.updates];
    const replayed = (record.outbox ?? Promise.resolve()).then(async () => {
      if (closed || Date.now() >= record.expiresAt) return;
      await admitted(record.job);
      for (const response of kept) {
        if (closed || Date.now() >= record.expiresAt) return;
        await bus.send(response);
      }
    });
    record.outbox = replayed.catch(onError);
  }
  async function update(record, status, event = null) {
    if (status === 'partial' || status === 'completed') current(record);
    const message = await signPackPeerMessage({ identity, policy, type: PEER_MESSAGE_TYPES.EXECUTION_RESULT,
      recipient: record.job.fromPeerId, expiresAt: record.expiresAt,
      body: { schema: PACK_UPDATE_SCHEMA, jobHash: record.job.messageHash, requestHash: record.requestHash,
        updateIndex: record.updates.length, previousUpdateHash: record.updates.at(-1)?.messageHash ?? null, status, event } });
    if (status === 'partial' || status === 'completed') current(record);
    const bytes = packJobBytes(message);
    requirePackJob(record.updates.length < record.job.body.intent.limits.maxEvents
      && record.bytes + bytes <= record.job.body.intent.limits.maxStreamBytes
      && retainedBytes + bytes <= maxRetainedBytes, 'response stream budget exhausted');
    await (await storage()).append(descriptor(record), writer, message, { snapshot: false });
    record.updates.push(message); record.bytes += bytes; retainedBytes += bytes;
    // A transport failure cannot rewrite an already committed terminal result.
    if (status !== 'partial') record.status = status;
    if (status === 'partial' || status === 'completed') current(record);
    // While its requester is away the update is only kept: its repeated job replays everything kept, in order, before
    // anything new goes out on the new connection.
    if (record.detached) return;
    try { await sendInOrder(record, message); }
    catch (error) { if (!record.detached) throw error; }
  }

  async function restore(record, saved) {
    record.streamAccumulator = await createPackOperationStream(record.job.body.intent.model.executablePack,
      record.job.body.request, record.job.body.intent.model.runtimeVersion, runtimeService);
    let terminal = null;
    for (const [index, response] of saved.updates.entries()) {
      requirePackJob(!terminal && Date.parse(response.createdAt) >= Date.parse(record.job.createdAt)
        && Date.parse(response.createdAt) <= Date.now(), 'invalid restored response chronology');
      const message = await verifyPackPeerMessage(response, { type: PEER_MESSAGE_TYPES.EXECUTION_RESULT,
        recipient: record.requesterId, sender: identity.keyId, now: Date.parse(response.createdAt), policy });
      const body = message.body;
      requirePackJob(body.schema === PACK_UPDATE_SCHEMA && body.jobHash === record.job.messageHash
        && body.requestHash === record.requestHash && message.expiresAt === record.job.expiresAt
        && body.updateIndex === index && body.previousUpdateHash === (record.updates.at(-1)?.messageHash ?? null), 'restored response binding mismatch');
      if (['partial', 'completed'].includes(body.status)) {
        requirePackJob(body.event?.status === body.status, 'restored event status mismatch');
        const model = record.job.body.intent.model;
        await assertPackOperationEvent({ binding: model.executablePack, request: record.job.body.request,
          runtimeVersion: model.runtimeVersion, event: body.event, eventIndex: record.eventIndex,
          previousEventDigest: record.previousEventDigest, registry, streamAccumulator: record.streamAccumulator });
        record.eventIndex++; record.previousEventDigest = body.event.eventDigest;
      } else requirePackJob(['failed', 'busy', 'cancelled'].includes(body.status) && body.event === null, 'invalid restored terminal response');
      if (body.status !== 'partial') terminal = body.status;
      record.updates.push(message); record.bytes += packJobBytes(message);
    }
    requirePackJob(record.updates.length <= record.job.body.intent.limits.maxEvents
      && record.bytes <= record.job.body.intent.limits.maxStreamBytes && retainedBytes + record.bytes <= maxRetainedBytes, 'restored stream exceeds limits');
    requirePackJob(terminal ? saved.status === policy.persistence.outcomeStates[terminal]
      : ['accepted', 'running', 'interrupted', 'cancelled'].includes(saved.status), 'restored terminal state mismatch');
    retainedBytes += record.bytes; record.retained = true;
    record.status = saved.status;
    // Restore the complete prefix before extending it with an interruption.
    for (const response of record.updates) await bus.send(response);
    if (!terminal && ['interrupted', 'cancelled'].includes(saved.status)) await update(record, saved.status === 'cancelled' ? 'cancelled' : 'failed');
  }

  async function execute(record) {
    active = record;
    // Its requester dropped while the job was being admitted: as if it dropped now.
    const own = dropped.get(record.requesterId), last = own?.at > everyoneDropped.at ? own : everyoneDropped;
    if (last.at > record.arrivedAt) away(record, last === own ? record.requesterId : null, last);
    let resolvedAdapters;
    const timer = setTimeout(() => record.controller.abort(new Error('deadline exceeded')), Math.max(0, record.expiresAt - Date.now()));
    try {
      current(record);
      const { request, intent } = record.job.body;
      const targetHash = await hashEvidence(intent.model);
      let model;
      for (const candidate of models) if (await hashEvidence(packPeerModel(candidate, registry)) === targetHash) model = candidate;
      current(record);
      if (intent.adapterSet.length) {
        requirePackJob(typeof adapterResolver?.prepare === 'function', 'adapter acquisition owner required');
        resolvedAdapters = await adapterResolver.prepare({ adapterSet: intent.adapterSet, model: intent.model, signal: record.controller.signal });
        current(record);
        await admitted(record.job, record.controller.signal);
      }
      record.streamAccumulator = await createPackOperationStream(model.executablePack, request, model.runtimeVersion, runtimeService);
      const result = await executor.run({ model, requestSchema: request.schema, adapterSet: intent.adapterSet,
        adapterArtifactStore: resolvedAdapters?.artifactStore ?? null, assertAdaptersCurrent: resolvedAdapters?.assertCurrent ?? null, input: request.input, options: request.options,
        assignment: request.assignment, limits: request.limits, signal: record.controller.signal,
        beforeExecute: async () => {
          current(record);
          await (await storage()).markRunning(descriptor(record), writer);
          current(record);
          record.status = 'running';
        },
        onPartial: async event => {
          current(record);
          await admitted(record.job, record.controller.signal);
          current(record);
          await assertPackOperationEvent({ binding: model.executablePack, request, runtimeVersion: model.runtimeVersion,
            event, eventIndex: record.eventIndex, previousEventDigest: record.previousEventDigest, registry, streamAccumulator: record.streamAccumulator });
          await update(record, 'partial', event);
          record.eventIndex++; record.previousEventDigest = event.eventDigest;
        } });
      current(record);
      await admitted(record.job, record.controller.signal);
      await resolvedAdapters?.assertCurrent();
      current(record);
      await assertPackOperationEvent({ binding: model.executablePack, request, runtimeVersion: model.runtimeVersion,
        event: result.completion, eventIndex: record.eventIndex, previousEventDigest: record.previousEventDigest, registry, streamAccumulator: record.streamAccumulator });
      current(record);
      record.streamAccumulator?.finish();
      await update(record, 'completed', result.completion);
      record.status = 'completed';
    } catch (error) {
      onError(error);
      if (record.status === 'completed') return;
      record.status = record.controller.signal.aborted ? 'cancelled' : 'failed';
      // An expired lease cannot authorize a new result message. Local timeout is final.
      if (!closed && Date.now() < record.expiresAt) await update(record, record.status).catch(onError);
    } finally {
      clearTimeout(timer);
      resolvedAdapters?.close();
      // Local executors can return cancellation before their GPU work settles.
      // The executor keeps its own busy/draining gate until that settlement.
      clearTimeout(record.reconnectTimer); record.reconnectTimer = null;
      if (active === record) active = null;
    }
  }

  /**
   * A provider that restarted holds the attempt only in its journal. It answers the withdrawal from there: the stored job
   * is verified and authorized again, its stored responses are checked and sent again in order (restore), and an attempt
   * that had not ended gets its signed cancellation. Nothing is executed and the job is never started again.
   */
  async function answerFromJournal(key, cancel, saved) {
    const job = await verifyPackPeerJob(saved.job, { providerId: identity.keyId, models, registry, policy,
      now: Date.parse(saved.job.createdAt) });
    requirePackJob(job.messageHash === cancel.body.jobHash && job.fromPeerId === cancel.fromPeerId
      && job.body.intent.jobId === cancel.body.jobId && job.body.intent.attemptId === cancel.body.attemptId, 'stored job differs from the cancellation');
    requirePackJob(!closed && Date.now() < Date.parse(job.expiresAt), 'attempt expired');
    const record = { job, requesterId: job.fromPeerId, jobId: job.body.intent.jobId, attemptId: job.body.intent.attemptId,
      status: 'cancelled', controller: new AbortController(), expiresAt: Date.parse(job.expiresAt),
      requestHash: await hashEvidence(job.body.request), bytes: 0, updates: [], eventIndex: 0, previousEventDigest: null };
    record.controller.abort(new Error('requester cancelled'));
    // Authorized again before anything is sent; restore then replays the stored stream and ends an unfinished one.
    await admitted(job);
    records.set(key, record);
    try { await restore(record, saved); } catch (error) {
      // A replay that failed part way leaves nothing behind: the next cancellation reloads the journal and ends it.
      if (records.get(key) === record) records.delete(key);
      if (record.retained) retainedBytes -= record.bytes;
      throw error;
    }
  }

  /** The requester of an absent job is back: its grace ends and its updates go out again. */
  function reattach(record, arrivedAt) {
    if (!record.detached || record.disconnectedAt > arrivedAt) return false;
    clearTimeout(record.reconnectTimer);
    record.reconnectTimer = null; record.detached = false;
    return true;
  }
  /** A message from this job's requester that arrived before its latest disconnect: it is away again. */
  const awayAgain = (record, arrivedAt) => record.detached && record.disconnectedAt > arrivedAt;

  async function receive(message, arrivedAt = disconnects) {
    if (closed || message?.toPeerId !== identity.keyId) return;
    const schema = message.body?.schema;
    if (![PACK_JOB_SCHEMA, PACK_CANCEL_SCHEMA].includes(schema)) return;
    prune();
    if (schema === PACK_CANCEL_SCHEMA) {
      const cancel = await verifyPackPeerMessage(message, { type: PEER_MESSAGE_TYPES.HEARTBEAT, recipient: identity.keyId, policy });
      requirePackJob(/^sha256:[0-9a-f]{64}$/.test(cancel.body.jobHash), 'invalid cancellation target');
      for (const field of ['jobId', 'attemptId']) requirePackJob(typeof cancel.body[field] === 'string'
        && cancel.body[field].length > 0 && cancel.body[field].length <= policy.limits.maxIdentityCharacters, 'cancellation attempt identity required');
      const key = keyFor(cancel.fromPeerId, cancel.body.jobHash);
      const record = records.get(key);
      if (record) {
        requirePackJob(record.jobId === cancel.body.jobId && record.attemptId === cancel.body.attemptId, 'cancellation attempt mismatch');
        reattach(record, arrivedAt);
        if (['accepted', 'running'].includes(record.status)) { record.status = 'cancelled'; record.controller.abort(new Error('requester cancelled')); }
        // The requester that withdraws may be a new one: it gets every signed response kept for the job, in order,
        // before any new ending. The job itself is never sent or started again.
        replayKept(record);
      } else {
        requirePackJob(records.size < maxAttempts, 'attempt retention exhausted');
        // A short cancellation lease cannot allow a still-live delayed job to restart.
        records.set(key, { requesterId: cancel.fromPeerId, jobId: cancel.body.jobId, attemptId: cancel.body.attemptId,
          status: 'cancelled', bytes: 0, updates: [], expiresAt: Date.now() + policy.limits.maxJobMs });
      }
      const saved = await (await storage()).cancel({ requesterId: cancel.fromPeerId, jobId: cancel.body.jobId,
        attemptId: cancel.body.attemptId, jobHash: cancel.body.jobHash, expiresAt: Date.now() + policy.limits.maxJobMs, binding: null }, writer);
      // Only a record that holds the job can answer; a bare cancellation lease left by an earlier try must not hide the journal.
      if (!records.get(key)?.job && saved?.job) await answerFromJournal(key, cancel, saved);
      return;
    }
    const job = await verifyPackPeerJob(message, { providerId: identity.keyId, models, registry, policy });
    const key = keyFor(job.fromPeerId, job.messageHash);
    const prior = records.get(key);
    await admitted(job);
    if (prior?.job) {
      // Byte-identical delivery repeats evidence; it never starts execution again. Every kept response is queued now,
      // and only then is an absent requester attached again, so a new update follows the replay.
      // Gone again since this repeat arrived: its next repeat replays everything kept.
      if (awayAgain(prior, arrivedAt)) return;
      const replay = prior.updates.map(response => sendInOrder(prior, response));
      reattach(prior, arrivedAt);
      const failed = (await Promise.allSettled(replay)).find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      return;
    }
    if (prior) records.delete(key); // The durable cancellation will restore a signed terminal response.
    requirePackJob(![...records.values()].some(record => record.requesterId === job.fromPeerId
      && record.jobId === job.body.intent.jobId && record.attemptId === job.body.intent.attemptId),
    'attempt was already observed with a different signed envelope');
    requirePackJob(records.size < maxAttempts, 'attempt retention exhausted');
    requirePackJob(!closed && Date.now() < Date.parse(job.expiresAt), 'attempt expired during admission');
    const record = { job, requesterId: job.fromPeerId, jobId: job.body.intent.jobId, attemptId: job.body.intent.attemptId,
      status: 'accepted', controller: new AbortController(), expiresAt: Date.parse(job.expiresAt),
      requestHash: await hashEvidence(job.body.request), bytes: 0, updates: [], eventIndex: 0, previousEventDigest: null, arrivedAt };
    const claimed = await (await storage()).claim(descriptor(record), writer);
    requirePackJob(!closed && Date.now() < record.expiresAt, 'attempt expired during durable admission');
    if (!claimed.created) {
      try { await restore(record, claimed.record); }
      catch (error) {
        // A rejected or partially replayed persisted stream must never enter the memory replay path.
        retainedBytes = [...records.values()].reduce((sum, row) => sum + row.bytes, 0);
        throw error;
      }
      records.set(key, record);
      return;
    }
    records.set(key, record);
    if (active || executor.getState?.().active) {
      record.status = 'busy';
      await update(record, 'busy');
      return;
    }
    record.settlement = execute(record);
  }

  const unsubscribe = bus.subscribe(message => {
    if (closed || message?.toPeerId !== identity.keyId) return;
    const bytes = packJobBytes(message);
    if (queued >= policy.limits.maxInboxMessages || queuedBytes + bytes > policy.limits.maxWireBytes) { onError(new Error('Peer Pack provider inbox limit')); return; }
    let copy;
    try { copy = snapshot(message); } catch (error) { onError(error); return; }
    queued++; queuedBytes += bytes;
    const arrivedAt = disconnects;
    incoming = incoming.then(() => receive(copy, arrivedAt)).catch(onError).finally(() => { queued--; queuedBytes -= bytes; });
  });
  // A bus that carries one requester disconnects with a reason only, and the job stops at once. One that carries several
  // names the requester in `{ requesterId }`: only the running job's own stops it, after the grace it has to reconnect
  // (never past the job's time).
  /** `drop`: when the requester dropped; the grace counts from then, so time spent admitting the job is charged to it. */
  function away(record, requesterId, drop = { at: disconnects, time: Date.now() }) {
    const stop = () => { record.reconnectTimer = null; record.controller.abort(new Error('provider transport disconnected')); };
    // Only a named requester can come back on another connection of the same bus.
    if (reconnectGraceMs === 0 || requesterId === null) { stop(); return; }
    const remaining = Math.min(reconnectGraceMs - (Date.now() - drop.time), record.expiresAt - Date.now());
    if (remaining <= 0) { stop(); return; }
    record.detached = true; record.disconnectedAt = drop.at;
    record.reconnectTimer ??= setTimeout(stop, remaining);
  }
  const disconnected = bus.onDisconnect?.((reason, { requesterId = null } = {}) => {
    const drop = { at: ++disconnects, time: Date.now() };
    if (requesterId === null) everyoneDropped = drop;
    else {
      dropped.delete(requesterId); dropped.set(requesterId, drop);
      if (dropped.size > maxAttempts) dropped.delete(dropped.keys().next().value);
    }
    const record = active;
    if (!record || (requesterId !== null && requesterId !== record.requesterId)) return;
    away(record, requesterId, drop);
  });
  return {
    createAdvert({ limits, capabilities, expiresAt }) {
      requirePackJob(!closed, 'provider is closed');
      requirePackJob(capabilities?.resources?.concurrency === policy.execution.maxConcurrentJobs
        && capabilities.resources.activeJobs === (active || executor.getState?.().active ? 1 : 0)
        && capabilities.resources.queuedJobs === queued, 'advertised load differs from current provider state');
      return createPackProviderAdvert({ identity, models, limits, capabilities, expiresAt, registry, policy });
    },
    getState() { prune(); return { closed, active: !!active || executor.getState?.().active === true,
      draining: active?.controller.signal.aborted === true || executor.getState?.().draining === true,
      attempts: records.size, retainedBytes, queued, queuedBytes }; },
    async getJournalStats() { return (await storage()).getStats(); },
    async close() {
      closed = true; lifecycle.abort(new Error('provider closed')); unsubscribe(); disconnected?.(); active?.controller.abort(new Error('provider closed'));
      await incoming;
      await Promise.all([...records.values()].map(record => record.settlement));
      await Promise.all([...records.values()].map(record => record.outbox));
      await executor.close();
      if (journalOpening) await journalOpening.catch(() => {});
      journal?.close();
      records.clear(); retainedBytes = 0;
    }
  };
}

  return Object.freeze({ createPackPeerProvider });
}
