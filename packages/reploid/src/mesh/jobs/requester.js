/** Reusable complete-job behavior. The host supplies policy, protocol and execution ports. */
export function createPackRequesterFactory(ports) {
  const { assessPeerOperation, validateOperationReference, PACK_JOB_POLICY, resolvePackJobPolicy, PEER_MESSAGE_TYPES, createPackOperationRegistry, snapshot, assertPackOperationEvent, createPackOperationStream, hashEvidence, engineService, PACK_UPDATE_SCHEMA, PACK_CANCEL_SCHEMA, requirePackJob, packJobBytes, createPackPeerJob, verifyPackPeerJob, verifyPackPeerMessage, signPackPeerMessage } = ports;
  for (const name of ["assessPeerOperation","validateOperationReference","PACK_JOB_POLICY","resolvePackJobPolicy","PEER_MESSAGE_TYPES","createPackOperationRegistry","snapshot","assertPackOperationEvent","createPackOperationStream","hashEvidence","engineService","PACK_UPDATE_SCHEMA","PACK_CANCEL_SCHEMA","requirePackJob","packJobBytes","createPackPeerJob","verifyPackPeerJob","verifyPackPeerMessage","signPackPeerMessage"]) {
    if (ports[name] === undefined) throw new TypeError('Missing createPackRequesterFactory port: ' + name);
  }









/** Explicit public delegation. Local document search never calls this automatically. */
function createPackPeerRequester({ identity, bus, models, registry = createPackOperationRegistry(),
  policy: policyInput = PACK_JOB_POLICY, maxDeliveries = policyInput.retry.maxDeliveries, retryMs = policyInput.retry.delayMs, onError = () => {}, runtimeService = engineService }) {
  const policy = resolvePackJobPolicy(policyInput);
  requirePackJob(Number.isSafeInteger(maxDeliveries) && maxDeliveries >= 1 && maxDeliveries <= policy.retry.maximumDeliveries
    && Number.isSafeInteger(retryMs) && retryMs >= policy.retry.minimumDelayMs && retryMs <= policy.retry.maximumDelayMs, 'bounded retry policy required');
  models = snapshot(models);
  let active = null, closed = false;
  function current(record) {
    record.controller.signal.throwIfAborted();
    requirePackJob(!closed && active === record && Date.now() < record.deadlineAt, 'attempt is no longer current');
  }
  function finish(record, error, result) {
    if (active !== record) return;
    active = null;
    clearTimeout(record.timer); clearTimeout(record.retryTimer);
    record.signal?.removeEventListener('abort', record.abort);
    error ? record.reject(error) : record.resolve(result);
  }
  /**
   * Signs and sends the job's cancellation. Nothing goes out once the deadline has passed, signing included, or once
   * `live()` says the caller stopped waiting for it.
   */
  async function sendWithdrawal(job, deadlineAt, live = () => true) {
    if (!job || !Number.isSafeInteger(deadlineAt) || Date.now() >= deadlineAt) return;
    const cancellation = await signPackPeerMessage({ identity, policy, type: PEER_MESSAGE_TYPES.HEARTBEAT,
      recipient: job.toPeerId, expiresAt: deadlineAt,
      body: { schema: PACK_CANCEL_SCHEMA, jobHash: job.messageHash, jobId: job.body.intent.jobId, attemptId: job.body.intent.attemptId } });
    if (Date.now() >= deadlineAt || !live()) return;
    await bus.send(cancellation);
  }
  const sendCancellation = record => sendWithdrawal(record.job, record.deadlineAt);
  function cancel(record, error) {
    if (active !== record) return;
    record.controller.abort(error);
    finish(record, error);
    // A withdrawal sends its one cancellation itself; failing, it ends without sending another.
    if (!record.withdrawing) sendCancellation(record).catch(onError);
  }
  /** Each time the job was sent, and its withdrawal, may draw one replay of the whole stream; traffic is bounded by that many. */
  const replays = record => Math.max(1, record.deliveries) + (record.withdrawing ? 1 : 0);
  async function deliver(record) {
    current(record);
    if (record.withdrawing) return;
    record.deliveries++;
    record.sentBytes += packJobBytes(record.job);
    await bus.send(record.job);
    current(record);
    repeatIfQuiet(record);
  }
  /**
   * Sends the job again once the provider has been quiet for one interval, counted anew from each update: the job or an
   * answer may be lost, or the provider restarted. A repeat while updates arrive would make it send the whole answer again.
   */
  function repeatIfQuiet(record) {
    clearTimeout(record.retryTimer);
    if (record.deliveries >= maxDeliveries || record.withdrawing) return;
    record.retryTimer = setTimeout(() => {
      // Updates that arrived and still wait to be checked are not quiet.
      if (record.queued > 0) { repeatIfQuiet(record); return; }
      deliver(record).catch(error => { if (active === record) cancel(record, error); });
    }, retryMs);
  }
  /** `charged`: a held update already counted when it arrived. */
  async function receive(record, message, charged = false) {
    current(record);
    const update = await verifyPackPeerMessage(message, { type: PEER_MESSAGE_TYPES.EXECUTION_RESULT,
      recipient: identity.keyId, sender: record.job.toPeerId, policy });
    current(record);
    const body = update.body;
    requirePackJob(body.schema === PACK_UPDATE_SCHEMA && body.jobHash === record.job.messageHash
      && body.requestHash === record.requestHash && update.expiresAt === record.job.expiresAt, 'response binding mismatch');
    const bytes = packJobBytes(update);
    const limits = record.job.body.intent.limits;
    // Every message received counts as traffic, repeats included; the distinct updates stay within the stream budget itself.
    if (!charged) record.receivedBytes += bytes;
    requirePackJob(record.receivedBytes <= limits.maxStreamBytes * replays(record), 'received stream budget exhausted');
    requirePackJob(Number.isSafeInteger(body.updateIndex) && body.updateIndex >= 0 && body.updateIndex < limits.maxEvents, 'response event limit exceeded');
    // A repeat of a kept update changes nothing and adds nothing to the distinct stream; a conflicting one is refused.
    if (body.updateIndex < record.updates.length) {
      requirePackJob(record.updates[body.updateIndex]?.messageHash === update.messageHash, 'conflicting duplicate response');
      return;
    }
    if (record.withdrawing && body.updateIndex > record.updates.length) {
      const kept = record.kept;
      // A provider that does not replay, as reploid 0.2.14's does not, ends right after the updates this host kept.
      if (record.updates.length === 0 && body.updateIndex === kept.length && body.status === 'cancelled' && body.event === null
        && body.previousUpdateHash === (kept.at(-1) ?? null)) {
        record.streamBytes += bytes;
        requirePackJob(record.streamBytes <= limits.maxStreamBytes, 'received stream budget exhausted');
        await record.onUpdate?.({ index: body.updateIndex, hash: update.messageHash, status: body.status });
        current(record);
        finish(record, null, snapshot({ status: 'cancelled', job: record.job, update, updates: [update] }));
        return;
      }
      // Otherwise an update ahead of the chain waits for the replay of the ones before it, within the stream's limits.
      const waiting = record.ahead.get(body.updateIndex);
      if (waiting) { requirePackJob(waiting.hash === update.messageHash, 'conflicting duplicate response'); return; }
      requirePackJob(record.streamBytes + record.aheadBytes + bytes <= limits.maxStreamBytes, 'received stream budget exhausted');
      record.ahead.set(body.updateIndex, { message, hash: update.messageHash, bytes });
      record.aheadBytes += bytes;
      return;
    }
    record.streamBytes += bytes;
    requirePackJob(record.streamBytes <= limits.maxStreamBytes, 'received stream budget exhausted');
    requirePackJob(body.updateIndex === record.updates.length
      && body.previousUpdateHash === (record.updates.at(-1)?.messageHash ?? null), 'response stream gap or reordering');
    requirePackJob(record.updates.length < record.job.body.intent.limits.maxEvents, 'response event limit exceeded');
    requirePackJob(body.updateIndex >= record.kept.length || record.kept[body.updateIndex] === update.messageHash, 'replayed update differs from the kept one');
    record.updates.push(update);
    repeatIfQuiet(record);
    // A job being withdrawn ends with the provider's signed cancellation, which carries no event.
    if (body.status === 'cancelled' && record.withdrawing) {
      requirePackJob(body.event === null, 'invalid cancellation response');
      await record.onUpdate?.({ index: body.updateIndex, hash: update.messageHash, status: body.status });
      current(record);
      finish(record, null, snapshot({ status: 'cancelled', job: record.job, update, updates: record.updates }));
      return;
    }
    // The provider's signed stop (it could not run the job, it restarted and the run was interrupted, or it cancelled
    // a job whose requester stayed away) still fails the job, but carries the signed messages: a caller that keeps
    // them holds the provider's own word.
    if (['failed', 'busy', 'cancelled'].includes(body.status)) {
      requirePackJob(body.event === null, 'invalid failure response');
      await record.onUpdate?.({ index: body.updateIndex, hash: update.messageHash, status: body.status });
      current(record);
      const error = new Error(`provider ${body.status}`);
      error.code = 'PACK_PROVIDER_FAILED';
      error.ending = snapshot({ status: body.status, job: record.job, update, updates: record.updates });
      finish(record, error);
      return;
    }
    requirePackJob(['partial', 'completed'].includes(body.status), `provider ${body.status}`);
    requirePackJob(body.event?.status === body.status, 'event status mismatch');
    await assertPackOperationEvent({ binding: record.model.executablePack, request: record.job.body.request,
      runtimeVersion: record.model.runtimeVersion, event: body.event, eventIndex: record.eventIndex,
      previousEventDigest: record.previousEventDigest, registry, streamAccumulator: record.streamAccumulator });
    current(record);
    record.eventIndex++; record.previousEventDigest = body.event.eventDigest;
    await record.onUpdate?.({ index: body.updateIndex, hash: update.messageHash, status: body.status });
    current(record);
    if (body.status === 'partial') {
      await record.onPartial?.(body.event);
      current(record);
      const next = record.ahead.get(record.updates.length);
      if (next) { record.ahead.delete(record.updates.length); record.aheadBytes -= next.bytes; await receive(record, next.message, true); }
      return;
    }
    record.streamAccumulator?.finish();
    const execution = snapshot({ request: record.job.body.request, output: body.event.output, receipt: body.event.receipt,
      completion: body.event, eventCount: record.eventIndex, finalEventDigest: body.event.eventDigest });
    const assessment = await assessPeerOperation({ job: record.job, execution, reference: record.reference, registry });
    current(record);
    requirePackJob(assessment.accepted, 'output failed frozen comparison');
    const acceptance = await signPackPeerMessage({ identity, policy, type: PEER_MESSAGE_TYPES.ACCEPTANCE,
      recipient: record.job.toPeerId, expiresAt: record.deadlineAt,
      body: { schema: 'reploid.peer.pack_acceptance/v1', jobHash: record.job.messageHash,
        finalUpdateHash: update.messageHash, assessment } });
    current(record);
    finish(record, null, snapshot({ ...(record.withdrawing ? { status: 'completed' } : {}), job: record.job, execution, assessment, acceptance, updates: record.updates,
      accounting: { deliveries: record.deliveries, sentBytes: record.sentBytes, receivedBytes: record.receivedBytes } }));
  }
  const unsubscribe = bus.subscribe(message => {
    const record = active;
    if (!record?.job || message?.toPeerId !== identity.keyId || message?.fromPeerId !== record.job.toPeerId
      || message?.body?.schema !== PACK_UPDATE_SCHEMA || message.body.jobHash !== record.job.messageHash) return;
    try {
      const bytes = packJobBytes(message);
      // A provider replays a whole kept answer at once, so what may wait is what this job's signed limits let it send.
      const limits = record.job.body.intent.limits;
      requirePackJob(bytes <= policy.limits.maxWireBytes && record.queued < limits.maxEvents * replays(record)
        && record.queuedBytes + bytes <= limits.maxStreamBytes * replays(record), 'requester inbox limit');
      const copy = snapshot(message);
      record.queued++; record.queuedBytes += bytes;
      record.incoming = record.incoming.then(() => receive(record, copy))
        .catch(error => { if (active === record) cancel(record, error); }).finally(() => { record.queued--; record.queuedBytes -= bytes; });
    } catch (error) { cancel(record, error); }
  });
  const disconnected = bus.onDisconnect?.(() => {
    if (!active) return;
    const record = active;
    const error = Object.assign(new Error('requester transport disconnected'), { code: 'PACK_TRANSPORT_DISCONNECTED' });
    // Transport loss does not revoke execution. The host may resume this signed
    // attempt; explicit cancellation still sends a signed withdrawal.
    record.controller.abort(error);
    finish(record, error);
  });
  function start(input, prepared = false, withdrawing = false) {
      if (closed || active) return Promise.reject(new Error('Peer Pack requester is closed or busy'));
      const { signal = null, onPartial = null, onUpdate = null, kept = [], reference, ...options } = input;
      let data;
      try {
        if (prepared) { options.model = options.job.body.intent.model; options.limits = options.job.body.intent.limits; }
        data = snapshot({ reference, options });
      } catch (error) { return Promise.reject(error); }
      const deadlineAt = data.options.limits?.deadlineAt;
      if (!Number.isSafeInteger(deadlineAt) || deadlineAt <= Date.now() || deadlineAt - Date.now() > policy.limits.maxJobMs) return Promise.reject(new Error('Bounded future deadline required'));
      return new Promise((resolve, reject) => {
        const record = { resolve, reject, controller: new AbortController(), signal, onPartial, onUpdate, deadlineAt, withdrawing,
          kept, ahead: new Map(), aheadBytes: 0,
          // Known before setup ends, so a withdrawal that arrives during setup finds this attempt.
          jobHash: prepared ? data.options.job?.messageHash ?? null : null,
          reference: data.reference, model: data.options.model, job: null, deliveries: 0, sentBytes: 0, receivedBytes: 0, streamBytes: 0,
          updates: [], eventIndex: 0, previousEventDigest: null, queued: 0, queuedBytes: 0, incoming: Promise.resolve() };
        active = record;
        record.abort = () => cancel(record, signal.reason || new Error('requester cancelled'));
        signal?.addEventListener('abort', record.abort, { once: true });
        record.timer = setTimeout(() => cancel(record, new Error('remote job deadline exceeded')), deadlineAt - Date.now());
        if (signal?.aborted) { record.abort(); return; }
        (async () => {
          const job = prepared ? data.options.job : await createPackPeerJob({ ...data.options, identity, registry, policy });
          requirePackJob(job.fromPeerId === identity.keyId, 'prepared job belongs to another requester');
          current(record);
          await verifyPackPeerJob(job, { providerId: job.toPeerId, models, registry, policy });
          current(record);
          await validateOperationReference({ job, reference: data.reference, registry });
          record.requestHash = await hashEvidence(job.body.request);
          record.streamAccumulator = await createPackOperationStream(record.model.executablePack,
            job.body.request, record.model.runtimeVersion, runtimeService);
          current(record);
          record.job = job;
          if (record.withdrawing) await sendWithdrawal(job, record.deadlineAt, () => active === record);
          else await deliver(record);
        })().catch(error => { if (active === record) cancel(record, error); });
      });
  }
  return {
    run: input => start(input),
    runPrepared: input => start(input, true),
    cancel() { if (active) cancel(active, new Error('requester cancelled')); },
    /**
     * Stops listening to the current attempt and withdraws nothing: the provider keeps the job, and a host that kept
     * the signed job can send the same bytes again with runPrepared. A send already under way is not followed by
     * another delivery or by a cancellation.
     */
    detach() {
      if (!active) return;
      const record = active, error = Object.assign(new Error('requester detached'), { code: 'PACK_DETACHED' });
      record.controller.abort(error);
      finish(record, error);
    },
    /**
     * Withdraws a job this requester signed: sends only its signed cancellation, never the job, and listens until the
     * provider's signed ending. Resolves { status: 'cancelled', job, update, updates }, or the completed result with
     * status 'completed' when the job finished first; rejects when the cancellation cannot be sent or the deadline
     * passes. For the live attempt, that attempt's run rejects with PACK_WITHDRAWN and this promise takes its ending.
     */
    withdraw({ job, reference = null, signal = null, onUpdate = null, updates = [] } = {}) {
      try {
        requirePackJob(Array.isArray(updates) && updates.every(hash => typeof hash === 'string' && hash.length > 0 && hash.length <= 256), 'kept update hashes required');
        requirePackJob(!closed, 'Peer Pack requester is closed');
        requirePackJob(job?.fromPeerId === identity.keyId, 'prepared job belongs to another requester');
        const intent = job.body?.intent;
        requirePackJob(typeof job.messageHash === 'string' && typeof job.toPeerId === 'string' && typeof intent?.jobId === 'string'
          && typeof intent.attemptId === 'string' && Number.isSafeInteger(intent.limits?.deadlineAt), 'signed job with a bounded deadline required');
        requirePackJob(updates.length < intent.limits.maxEvents, 'kept updates exceed the job\'s event limit');
      } catch (error) { return Promise.reject(error); }
      const record = active;
      if (record && (record.jobHash ?? record.job?.messageHash) === job.messageHash) {
        // A second withdrawal of the same attempt waits for the first; it sends nothing more.
        if (record.withdrawing) return record.withdrawal;
        // The live attempt becomes the withdrawal: it stops delivering, and its ending is this promise's.
        return record.withdrawal = new Promise((resolve, reject) => {
          const replaced = record.reject;
          record.withdrawing = true; clearTimeout(record.retryTimer);
          record.onUpdate = onUpdate ?? record.onUpdate;
          record.resolve = resolve; record.reject = reject;
          replaced(Object.assign(new Error('requester withdrew this attempt'), { code: 'PACK_WITHDRAWN' }));
          if (Date.now() >= record.deadlineAt) { cancel(record, new Error('remote job deadline exceeded')); return; }
          // The withdrawal answers to its own caller's signal, no longer to the replaced run's.
          record.signal?.removeEventListener('abort', record.abort);
          record.signal = signal;
          record.abort = () => cancel(record, signal.reason || new Error('withdrawal cancelled'));
          if (signal?.aborted) { record.abort(); return; }
          signal?.addEventListener('abort', record.abort, { once: true });
          if (record.job) sendWithdrawal(record.job, record.deadlineAt, () => active === record).catch(error => { if (active === record) cancel(record, error); });
        });
      }
      const withdrawal = start({ job, reference, signal, onUpdate, kept: [...updates] }, true, true);
      if (active?.jobHash === job.messageHash) active.withdrawal = withdrawal;
      return withdrawal;
    },
    getState() { return { closed, active: !!active, deliveries: active?.deliveries ?? 0 }; },
    // Closing cancels the current attempt; a host that keeps jobs across restarts calls detach() first.
    close() { closed = true; if (active) cancel(active, new Error('requester closed')); unsubscribe(); disconnected?.(); }
  };
}

  return Object.freeze({ createPackPeerRequester });
}
