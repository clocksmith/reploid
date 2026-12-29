import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSigningKeyPair, exportPublicKey, sha256Hex, hashJson, canonicalize, signProviderReceipt } from '../../shared/pool/inference-receipt.js';
import { createForecastIntent, createForecastProviderAdvert, assignForecastJob, validateForecastAssignment,
  createForecastReceipt, verifyForecastReceipt, acceptForecastAgreement, verifyForecastEpisode } from '../../apps/poolday/pool/complete-forecast.js';
import { hashDopplerEvidence } from '../../shared/pool/executable-pack.js';
import { validateEnabledPoolModelContract } from '../../shared/pool/model-contract.js';
import { sealPeerAssignmentIdentity } from '../../shared/pool/peer-assignment.js';

const hash = c => 'sha256:' + c.repeat(64);
async function identity() {
  const pair = await createSigningKeyPair(), publicKey = await exportPublicKey(pair.publicKey);
  return { publicKey, privateKey: pair.privateKey, keyId: await sha256Hex(Uint8Array.from(atob(publicKey), c => c.charCodeAt(0))) };
}

/** Synthetic protocol evidence only; this fixture never claims GPU execution. */
async function fixture({ advertMs = 60000, format = 'pack', version = 3 } = {}) {
  const requester = await identity(), providers = await Promise.all([identity(), identity()]);
  const artifacts = [{ artifactId: 'fixture', hash: await sha256Hex(new Uint8Array([1, 2, 3])), sizeBytes: 3, path: 'fixture.bin', role: 'weight-shard' }];
  const pack = { schema: `doppler.${format}/v${version}`, [format + 'Id']: 'synthetic-protocol-fixture', semanticRoot: hash('a'), envelopeDigest: hash('b'),
    artifactClosureDigest: await hashDopplerEvidence(artifacts) };
  const application = { applicationId: 'synthetic-protocol-test' };
  const model = { modelId: 'synthetic-forecast-fixture', modelHash: pack.semanticRoot, manifestHash: pack.envelopeDigest,
    workload: 'timeseries.forecast.v1', executionMode: 'complete_forecast', runtime: 'doppler', backend: 'browser-webgpu',
    executablePack: { ...pack, requiredOperation: 'forecast', acceptedTargetPlanDigests: [hash('c')], artifacts },
    forecast: { contextLength: 8, maxHorizon: 1, quantiles: [0.1, 0.5, 0.9], applicationDigest: await hashJson(application), contractDigest: hash('d') } };
  const policy = { schema: 'reploid.pool.forecast-policy/v1', id: 'synthetic-agreement', sensitivity: 'public',
    providerIds: providers.map(p => p.keyId), replicas: 2, maxJobMs: 10000, absoluteTolerance: 0.002, relativeTolerance: 0.0002 };
  const expiresAt = new Date(Date.now() + 60000).toISOString();
  const config = { horizon: 1, quantiles: [0.1, 0.5, 0.9], stepMs: 86400000, lastObservation: '2026-09-01T00:00:00.000Z' };
  const intent = await createForecastIntent({ identity: requester, model, domain: { roomId: 'synthetic-room', roomRoot: hash('1'),
    policyHash: hash('2'), runHash: hash('3'), snapshotHash: hash('4') }, config, policy, expiresAt });
  const adverts = await Promise.all(providers.map(provider => createForecastProviderAdvert({ identity: provider, model, expiresAt: new Date(Date.now() + advertMs).toISOString(),
    availability: { acceptingJobs: true, activeJobs: 0, maxConcurrentJobs: 1, maxJobMs: 10000, expectedLatencyMs: null } })));
  const planned = await assignForecastJob({ intent, adverts, expectedModel: model, assignmentAttemptId: 'attempt-1' });
  async function prepare(assignment = planned.assignments[0], lastQuantile = 12) {
    const provider = providers.find(p => p.keyId === assignment.providerId);
    const request = { application, context: [1, 2, 3, 4, 5, 6, 7, 8], horizon: 1, assignmentHash: await hashDopplerEvidence(assignment) };
    const output = { timestamps: ['2026-09-02T00:00:00.000Z'], point: [11], quantiles: [[10, 11, lastQuantile]] };
    const receiptPayload = { schema: `doppler.${format}-execution-receipt/v1`, operation: 'forecast', [format]: pack, targetPlanDigest: hash('c'),
      artifactReceipts: artifacts.map(({ artifactId, hash, sizeBytes }) => ({ artifactId, hash, sizeBytes })),
      assignmentHash: request.assignmentHash, inputHash: await hashDopplerEvidence(request),
      outputHash: await hashDopplerEvidence({ horizon: 1, quantileLevels: config.quantiles, layout: 'time-quantile', values: output.quantiles.flat() }) };
    if (format === 'capsule') {
      receiptPayload.targetId = 'fixture-target';
      receiptPayload.releaseEventDigest = version === 3 ? hash('e') : null;
      if (version === 3) receiptPayload.releaseAuthorization = { mode: 'managed', eventExpired: false, retainedLocalUse: null };
    }
    const executionReceipt = { ...receiptPayload, receiptDigest: await hashDopplerEvidence(receiptPayload) };
    return { identity: provider, assignment, request, output, executionReceipt,
      costs: { durationMs: 1, preparationMs: 0, inputBytes: 64, outputBytes: 24, modelBytes: 3, retries: 0, replicas: 1, verificationMs: 0, relayBytes: null, energyJoules: null } };
  }
  async function execute(assignment, lastQuantile = 12) {
    const input = await prepare(assignment, lastQuantile);
    const { request } = input;
    const receipt = await createForecastReceipt(input);
    return { assignment, request, receipt, route: planned.route, advert: adverts.find(a => a.fromPeerId === assignment.providerId) };
  }
  return { requester, providers, intent, model, planned, adverts, prepare, execute };
}

// Recompute the inner digest so each rejection exercises the field's own check.
async function withEvidence(executionReceipt, fields) {
  // Undefined in a test case means the field was omitted on the wire.
  const { receiptDigest, ...payload } = JSON.parse(JSON.stringify({ ...executionReceipt, ...fields }));
  return { ...payload, receiptDigest: await hashDopplerEvidence(payload) };
}

afterEach(() => vi.useRealTimers());
describe('portable complete forecasting protocol', () => {
  it('preserves assignment validity after the discovery advert refresh lease and verifies archived acceptance after intent expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); const start = Date.now();
    const f = await fixture({ advertMs: 1000 });
    vi.setSystemTime(start + 2000);
    const executions = await Promise.all(f.planned.assignments.map(assignment => f.execute(assignment)));
    const accepted = await acceptForecastAgreement({ identity: f.requester, intent: f.intent, executions, expectedModel: f.model });
    vi.setSystemTime(start + 90000);
    expect((await verifyForecastEpisode({ intent: f.intent, executions, expectedModel: f.model, ...accepted })).acceptanceHash).toBe(accepted.acceptanceHash);
    await expect(acceptForecastAgreement({ identity: f.requester, intent: f.intent, executions, expectedModel: f.model })).rejects.toThrow(/expired/);
  });
  it('keeps the original assignment identity and does not self-admit a new public model', async () => {
    const input = { intentHash: hash('1'), providerId: 'provider', assignmentAttemptId: 'attempt', routeDecisionHash: hash('2'),
      providerAdvertHash: hash('3'), providerParticipationProfileHash: null, providerLimits: { maxConcurrentJobs: 1 } };
    expect((await sealPeerAssignmentIdentity(input)).assignmentHash).toBe(await hashJson({ schema: 'reploid.peer.assignment/v1', ...input }));
    const { model } = await fixture(); expect(validateEnabledPoolModelContract(model).ok).toBe(false);
  });

  it.each([['pack', 2], ['pack', 3], ['capsule', 2], ['capsule', 3]])('binds %s v%i assignments through receipt, acceptance and archive', async (format, version) => {
    const f = await fixture({ format, version }); expect(f.planned.ok).toBe(true);
    const executions = await Promise.all(f.planned.assignments.map(assignment => f.execute(assignment)));
    for (const entry of executions) {
      expect(entry.receipt.runtime).toMatchObject({ execution: 'doppler-' + format, backend: 'browser-webgpu' });
      expect(await validateForecastAssignment({ ...entry, intent: f.intent, expectedModel: f.model })).toBe(true);
      expect((await verifyForecastReceipt({ ...entry, expectedModel: f.model })).output.point).toEqual([11]);
    }
    const accepted = await acceptForecastAgreement({ identity: f.requester, intent: f.intent, executions, expectedModel: f.model });
    expect(accepted.acceptance.accepted).toBe(true); expect(accepted.acceptance.receiptHashes).toHaveLength(2);
    expect(accepted.agreement.maxAbsoluteError).toBe(0);
    expect((await verifyForecastEpisode({ intent: f.intent, executions, expectedModel: f.model, ...accepted })).acceptanceHash).toBe(accepted.acceptanceHash);
    const reordered = await assignForecastJob({ intent: f.intent, adverts: [...f.adverts].reverse(), expectedModel: f.model, assignmentAttemptId: 'attempt-1' });
    expect(reordered.route.decisionHash).toBe(f.planned.route.decisionHash);
    expect(reordered.assignments.map(a => a.assignmentHash)).toEqual(f.planned.assignments.map(a => a.assignmentHash));
  });

  it.each([['pack', 'capsule'], ['capsule', 'pack']])('rejects %s jobs with %s evidence or signed runtime labels', async (format, other) => {
    const f = await fixture({ format });
    const input = await f.prepare();
    const { assignment, request, identity, executionReceipt } = input;
    const schema = `doppler.${other}-execution-receipt/v1`;
    const mislabeled = await withEvidence(executionReceipt, { schema });
    await expect(createForecastReceipt({ ...input, executionReceipt: mislabeled })).rejects.toThrow(/does not bind/);
    const mixed = await withEvidence(executionReceipt, { schema, [format]: undefined, [other]: executionReceipt[format] });
    await expect(createForecastReceipt({ ...input, executionReceipt: mixed })).rejects.toThrow(/required exact Pack/);

    const valid = await createForecastReceipt(input);
    for (const runtime of [{ ...valid.runtime, execution: 'doppler-' + other }, { ...valid.runtime, backend: 'cpu' }, null]) {
      const receipt = await signProviderReceipt({ ...valid, runtime }, identity.privateKey);
      await expect(verifyForecastReceipt({ assignment, request, receipt, expectedModel: f.model })).rejects.toThrow(/Forecast runtime/);
    }
  });

  it('requires the exact Capsule identity, target, artifacts, operation and assignment hashes', async () => {
    const f = await fixture({ format: 'capsule' });
    const input = await f.prepare();
    const evidence = input.executionReceipt;
    for (const field of ['capsuleId', 'schema', 'semanticRoot', 'envelopeDigest', 'artifactClosureDigest']) {
      const executionReceipt = await withEvidence(evidence, { capsule: { ...evidence.capsule, [field]: hash('f') } });
      await expect(createForecastReceipt({ ...input, executionReceipt })).rejects.toThrow(/required exact Pack/);
    }
    for (const [fields, reason] of [
      [{ targetPlanDigest: hash('f') }, /unaccepted TargetPlan/], [{ artifactReceipts: [] }, /do not close/],
      [{ targetId: '' }, /Capsule target/], [{ targetId: 1 }, /Capsule target/], [{ targetId: undefined }, /Capsule target/],
      [{ operation: 'encodeSequence' }, /does not bind/], [{ assignmentHash: hash('f') }, /does not bind/],
      [{ inputHash: hash('f') }, /does not bind/], [{ outputHash: hash('f') }, /does not bind/],
    ]) {
      const executionReceipt = await withEvidence(evidence, fields);
      await expect(createForecastReceipt({ ...input, executionReceipt })).rejects.toThrow(reason);
    }
    for (const fields of [{ receiptDigest: hash('f') }, { targetId: 'changed' }, { releaseEventDigest: hash('f') }]) {
      await expect(createForecastReceipt({ ...input, executionReceipt: { ...evidence, ...fields } })).rejects.toThrow(/does not bind/);
    }
    const request = { ...input.request, application: { applicationId: 'other' } };
    const executionReceipt = await withEvidence(evidence, { inputHash: await hashDopplerEvidence(request) });
    await expect(createForecastReceipt({ ...input, request, executionReceipt })).rejects.toThrow(/does not bind/);
  });

  it('refuses retained local use even when a Capsule v2 receipt supplies optional authorization', async () => {
    const f = await fixture({ format: 'capsule', version: 2 });
    const input = await f.prepare();
    const executionReceipt = await withEvidence(input.executionReceipt, {
      releaseAuthorization: { mode: 'retained-local', eventExpired: false, retainedLocalUse: null },
    });
    await expect(createForecastReceipt({ ...input, executionReceipt })).rejects.toThrow(/Capsule authorization/);
  });

  it('requires a valid release event and managed authorization for delegated Capsule v3 forecasts', async () => {
    const f = await fixture({ format: 'capsule' });
    const input = await f.prepare();
    const { executionReceipt: evidence, assignment, request, identity } = input;
    for (const releaseEventDigest of [undefined, null, 'invalid']) {
      const executionReceipt = await withEvidence(evidence, { releaseEventDigest });
      await expect(createForecastReceipt({ ...input, executionReceipt })).rejects.toThrow(/Capsule release event/);
    }
    const valid = await createForecastReceipt(input);
    const managed = evidence.releaseAuthorization;
    for (const releaseAuthorization of [undefined, null, [], 'managed', {}, { ...managed, mode: 'retained-local' },
      { ...managed, eventExpired: true }, { ...managed, retainedLocalUse: {} }, { ...managed, retainedLocalUse: undefined }]) {
      const executionReceipt = await withEvidence(evidence, { releaseAuthorization });
      await expect(createForecastReceipt({ ...input, executionReceipt })).rejects.toThrow(/Capsule authorization/);
      // Even a provider signature over the changed receipt and transcript cannot authorize local-only use.
      const forecast = { ...valid.forecast, executionReceipt };
      const receipt = await signProviderReceipt({ ...valid, forecast, dopplerProviderReceipt: executionReceipt,
        transcriptHash: await hashJson(forecast) }, identity.privateKey);
      await expect(verifyForecastReceipt({ assignment, request, receipt, expectedModel: f.model })).rejects.toThrow(/Capsule authorization/);
    }
  });

  it('rejects modified results, wrong assignments, duplicate keys and last-quantile disagreement', async () => {
    const f = await fixture();
    const entries = await Promise.all(f.planned.assignments.map(assignment => f.execute(assignment)));
    const modified = JSON.parse(canonicalize(entries[0])); modified.receipt.forecast.output.quantiles[0][2] = 500;
    await expect(verifyForecastReceipt({ ...modified, expectedModel: f.model })).rejects.toThrow();
    await expect(validateForecastAssignment({ ...entries[0], assignment: { ...entries[0].assignment, inputHash: hash('9') },
      intent: f.intent, expectedModel: f.model })).rejects.toThrow();
    await expect(acceptForecastAgreement({ identity: f.requester, intent: f.intent, executions: [entries[0], entries[0]], expectedModel: f.model })).rejects.toThrow();
    entries[1] = await f.execute(f.planned.assignments[1], 120);
    await expect(acceptForecastAgreement({ identity: f.requester, intent: f.intent, executions: entries, expectedModel: f.model })).rejects.toThrow(/disagree/);
  });

  it('counts absent latency as unknown and ignores self-reported reputation in this path', async () => {
    const f = await fixture();
    const candidates = f.planned.route.candidates;
    expect(candidates.every(c => c.score.evidencePenalty === 1)).toBe(true);
    expect(candidates.every(c => c.score.expectedLatencyMs === Number.MAX_SAFE_INTEGER)).toBe(true);
  });
});
