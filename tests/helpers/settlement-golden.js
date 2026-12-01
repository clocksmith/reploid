/**
 * Produces, through the public and long-standing module paths only, every settlement record and wire frame whose bytes
 * must not change: fixed Ed25519 keys (their signatures are deterministic), a fixed clock and fixed randomness. The
 * expected bytes are tests/fixtures/settlement-golden.json, written once from the code that predates the settlement
 * package. `node tests/helpers/settlement-golden.js` prints what the current code produces; it never writes the fixture.
 */
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPeerIdFromPublicJwk } from '../../packages/reploid/src/artifacts/identity.js';
import { signAsParticipant } from '../../packages/reploid/src/artifacts/participant-proofs.js';
import { canonicalizeReceiptPayload, countersignReceipt, createReceiptDraft, signReceiptDraft } from '../../packages/reploid/src/artifacts/receipt.js';
import { hashJson } from '../../packages/reploid/src/artifacts/signatures.js';
import { measureWholeModelReceipt } from '../../packages/reploid/src/artifacts/whole-model-receipt.js';
import { signGenerationTerminal } from '../../packages/reploid/src/artifacts/generation-terminal.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { resolveConfig } from '../../packages/reploid/src/config/index.js';
import * as operations from '../../packages/reploid/src/mesh/operation-envelope.js';
import * as evidence from '../../packages/reploid/src/mesh/partitions/partition-attempt-evidence.js';
import * as settlement from '../../packages/reploid/src/mesh/settlement-terms.js';
import { createPeerGenerationMesh } from '../../packages/reploid/src/mesh/peer-generation.js';
import { issueSettlementStatement, signSettlementStatement } from '../../server/fleet/settlement-statement.js';

const T0 = Date.parse('2026-12-01T12:00:00.000Z');
const DIGEST = letter => 'sha256:' + letter.repeat(64);
const MODEL = Object.freeze({ id: 'qwen-3-5-2b-q4k-ef16-af32', identity: DIGEST('a') });
const POLICY = Object.freeze({ schema: 'reploid.service-credit-policy/v1', version: 'golden/1', unit: 'noncash-service-credit', creditsPerOutputToken: 2,
  maxDebt: 100, maxOutputTokens: 16, maxPendingPerComputer: 2, maxClockSkewMs: 10000, maxRequestMs: 60000, allowSameOwner: false,
  partitionUnclaimedReleaseMs: 90000, wholeModelUnclaimedReleaseMs: 120000, wholeModelTerminalCharge: 0,
  maxUnacknowledgedOutputs: evidence.MAX_UNACKNOWLEDGED_OUTPUTS });

/** A test identity from one repeated seed byte; Ed25519, so the same body always signs to the same text. */
export async function identityOf(seed) {
  const key = createPrivateKey({ format: 'der', type: 'pkcs8', key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seed)]) });
  const privateJwk = key.export({ format: 'jwk' }), publicJwk = createPublicKey(key).export({ format: 'jwk' });
  return { peerId: await createPeerIdFromPublicJwk(publicJwk), publicJwk, privateJwk, algorithm: 'Ed25519' };
}

/** A clock that moves one second each time it is read, so the number and order of reads is pinned too. */
const ticking = (start = T0) => { let at = start - 1000; return Object.assign(() => (at += 1000), { set: value => { at = value; } }); };
const outcome = async run => {
  try { return { value: await run() }; }
  catch (error) { return { error: error.message, code: error.code ?? null }; }
};

async function wholeModelRecords([requester, provider, stranger]) {
  const scenarios = {};
  const open = async ({ accounts = false, requestId = 'request-golden-1' } = {}) => {
    const now = ticking();
    const planDigest = await operations.wholeModelOperationPlanDigest({ operation: 'generate', modelId: MODEL.id, manifestDigest: MODEL.identity, recipient: provider.peerId });
    const requesterSigner = evidence.createAttemptEvidenceSigner({ identity: requester, now });
    const providerSigner = evidence.createAttemptEvidenceSigner({ identity: provider, now });
    const charge = await operations.openMeshOperationCharge({ signer: requesterSigner, requestId, planDigest, recipient: provider.peerId,
      reservationId: 'reservation-golden-1', policy: POLICY, maxCostUnits: 16, ...(accounts ? { debitAccount: 'account-requester' } : {}) });
    const accept = (settlementOf = { terms: charge.terms, charge: charge.charge }, changes = {}) => operations.acceptMeshOperationCharge({ signer: providerSigner,
      settlement: settlementOf, consumer: requester.peerId, requestId, planDigest, ...(accounts ? { payoutAccount: 'account-provider' } : {}), ...changes });
    return { now, planDigest, charge, accept, requesterSigner, providerSigner };
  };
  const DELIVERED = { units: 3, outputDigest: DIGEST('c'), stopReason: 'eos-token', promptUnits: 11 };

  for (const accounts of [false, true]) {
    const run = await open({ accounts }), held = await run.accept(), sent = [];
    const accepted = await run.charge.accept(held.acceptance), closing = await held.close(DELIVERED);
    const before = run.charge.summary();
    const acknowledgment = await run.charge.acknowledge({ receipt: closing, units: 3, outputDigest: DELIVERED.outputDigest, send: value => { sent.push(value); } });
    const repeated = await run.charge.acknowledge({ receipt: closing, units: 3, outputDigest: DELIVERED.outputDigest });
    scenarios[accounts ? 'deliveredWithAccounts' : 'delivered'] = { planDigest: run.planDigest, routeHash: run.charge.routeHash, reservationId: run.charge.reservationId,
      members: [Object.keys(run.charge), Object.keys(held)], accepted, terms: run.charge.terms, chargeBinding: run.charge.charge, acceptance: held.acceptance,
      maxCostUnits: held.maxCostUnits, closing, before, acknowledgment, sent, repeatedIsSame: JSON.stringify(repeated) === JSON.stringify(acknowledgment),
      kept: await held.acknowledged(acknowledgment), refusedAcknowledgment: await held.acknowledged(run.charge.charge),
      requesterRecords: run.charge.records(), providerRecords: held.records(), summary: run.charge.summary(),
      stopAfter: await outcome(() => run.charge.stop()), faultAfter: await outcome(() => held.fault()), closeAgain: await held.close({ failed: true }) };
  }
  {
    const run = await open(), held = await run.accept();
    await run.charge.accept(held.acceptance);
    const stop = await run.charge.stop(), closing = await held.close({ failed: true });
    scenarios.stopped = { stop, again: await run.charge.stop(), closing, kept: await run.charge.close(closing),
      acknowledge: await outcome(() => run.charge.acknowledge({ receipt: closing, units: 0, outputDigest: DIGEST('c') })),
      requesterRecords: run.charge.records(), providerRecords: held.records(), summary: run.charge.summary() };
  }
  {
    // A stop asked for while the acknowledgment is being signed: the acknowledgment is discarded unsent.
    const run = await open(), held = await run.accept(), sent = [];
    await run.charge.accept(held.acceptance);
    const closing = await held.close(DELIVERED);
    const acknowledging = outcome(() => run.charge.acknowledge({ receipt: closing, units: 3, outputDigest: DELIVERED.outputDigest, send: value => { sent.push(value); } }));
    scenarios.stoppedWhileAcknowledging = { stop: { ...await run.charge.stop(), signedAt: null, signature: null }, acknowledging: await acknowledging, sent, summary: run.charge.summary() };
  }
  {
    const run = await open(), held = await run.accept();
    await run.charge.accept(held.acceptance);
    const fault = await held.fault();
    scenarios.faulted = { fault, again: await held.fault(), closeAfter: await outcome(() => held.close(DELIVERED)), kept: await run.charge.close(fault),
      requesterRecords: run.charge.records(), providerRecords: held.records(), summary: run.charge.summary() };
  }
  {
    const run = await open(), held = await run.accept();
    const closing = await held.close({ units: 0, outputDigest: DIGEST('d'), stopReason: 'x'.repeat(80) });
    scenarios.empty = { closing, acknowledgment: await run.charge.acknowledge({ receipt: closing, units: 0, outputDigest: DIGEST('d') }), summary: run.charge.summary() };
  }
  {
    // Every refusal, with the code and the words it is refused in.
    const run = await open(), held = await run.accept(), other = await open({ requestId: 'request-golden-2' }), foreign = await other.accept();
    const withAccounts = await open({ accounts: true });
    const strangerSigner = evidence.createAttemptEvidenceSigner({ identity: stranger, now: ticking() });
    const refused = {
      acceptForeign: await outcome(() => run.charge.accept(foreign.acceptance)),
      acceptMalformed: await outcome(() => run.charge.accept({ ...held.acceptance, extra: 1 })),
      acceptNothing: await outcome(() => run.charge.accept(undefined)),
      closeForeign: await outcome(async () => run.charge.close(await foreign.close(DELIVERED))),
      faultForeign: await outcome(async () => run.charge.close(await (await other.accept()).fault())),
      providerNoUnits: await outcome(() => held.close({ outputDigest: DIGEST('c'), units: -1 })),
      providerNoDigest: await outcome(() => held.close({ units: 1 })),
      providerTerms: await outcome(() => run.accept({ terms: { ...run.charge.terms, maximum: 1 }, charge: run.charge.charge })),
      providerNoTerms: await outcome(() => run.accept(null)),
      providerPlan: await outcome(() => run.accept(undefined, { settlement: { terms: run.charge.terms, charge: run.charge.charge }, planDigest: DIGEST('e') })),
      providerBinding: await outcome(() => run.accept({ terms: run.charge.terms, charge: other.charge.charge })),
      providerStranger: await outcome(() => run.accept(undefined, { settlement: { terms: run.charge.terms, charge: run.charge.charge }, signer: strangerSigner })),
      providerNoAccount: await outcome(() => withAccounts.accept(undefined, { settlement: { terms: withAccounts.charge.terms, charge: withAccounts.charge.charge }, payoutAccount: undefined }))
    };
    const closing = await held.close(DELIVERED);
    refused.acknowledgeUnits = await outcome(() => run.charge.acknowledge({ receipt: closing, units: 2, outputDigest: DELIVERED.outputDigest }));
    refused.acknowledgeDigest = await outcome(() => run.charge.acknowledge({ receipt: closing, units: 3, outputDigest: DIGEST('f') }));
    refused.acknowledgeUnsent = await outcome(() => run.charge.acknowledge({ receipt: closing, units: 3, outputDigest: DELIVERED.outputDigest, send: () => false }));
    refused.acknowledgeThrew = await outcome(() => run.charge.acknowledge({ receipt: closing, units: 3, outputDigest: DELIVERED.outputDigest, send: () => { throw Error('closed'); } }));
    await run.charge.close(closing);
    refused.faultAfterReceipt = await outcome(async () => run.charge.close(await settlement.signStageFaultRecord({ signer: run.providerSigner,
      reservationId: run.charge.reservationId, attemptId: 'request-golden-1', routeHash: run.charge.routeHash, partitionIndex: 0 })));
    const faulted = await open(), faultedProvider = await faulted.accept(), twin = await faulted.accept();
    await faulted.charge.close(await faultedProvider.fault());
    refused.receiptAfterFault = await outcome(async () => faulted.charge.close(await twin.close(DELIVERED)));
    const late = await open(), lateProvider = await late.accept();
    late.now.set(T0 + POLICY.maxRequestMs + POLICY.maxClockSkewMs + 5000);
    const lateTwin = await late.accept();
    refused.acceptLate = await outcome(() => late.charge.accept(lateTwin.acceptance));
    refused.acknowledgeLate = await outcome(async () => late.charge.acknowledge({ receipt: await lateProvider.close(DELIVERED), units: 3, outputDigest: DELIVERED.outputDigest }));
    late.now.set(T0 + POLICY.maxRequestMs + POLICY.wholeModelUnclaimedReleaseMs + 5000);
    refused.closeLate = await outcome(async () => late.charge.close(await lateTwin.close(DELIVERED)));
    refused.summary = late.charge.summary();
    scenarios.refused = refused;
  }
  return scenarios;
}

const splitIdentity = (requester, stages) => ({ schema: 'reploid.partition-attempt/v2', threadId: 'thread-golden', attemptId: 'attempt-golden',
  requesterId: requester.peerId, placementGeneration: 0, route: { schema: 'reploid.partition-route/v1', modelId: MODEL.id, modelIdentity: MODEL.identity,
    planId: DIGEST('b'), activation: { schema: 'doppler.activation-tensor/v1', dtype: 'f32', hiddenSize: 8, precision: 'f32', components: 1, elementStrideBytes: 4 },
    stages: stages.map((stage, index) => ({ index, participantId: stage.peerId, transportId: `transport-${index}`, residentId: `resident-${index}`, executionId: `execution-${index}` })) } });

async function splitRecords([requester, ...stages]) {
  const now = ticking(), identity = splitIdentity(requester, stages), reservationId = 'reservation-golden-split';
  const signer = evidence.createAttemptEvidenceSigner({ identity: requester, now });
  const stageSigners = stages.map(stage => evidence.createAttemptEvidenceSigner({ identity: stage, now }));
  const terms = await settlement.signSettlementTerms({ signer, identity, reservationId, policy: POLICY, maxOutputTokens: 16, weights: [1, 3],
    notBefore: T0, deadline: T0 + 30000, debitAccount: 'account-requester' });
  const acceptances = [];
  for (const [index, stage] of stageSigners.entries()) {
    acceptances.push(await settlement.acceptSettlementTerms({ signer: stage, terms, partitionIndex: index, payoutAccount: `account-${index}` }));
  }
  const acknowledgments = await evidence.openOutputAcknowledgments({ signer, identity, reservationId });
  const tallies = [];
  for (const [index, stage] of stageSigners.entries()) tallies.push(await evidence.openStageReceipts({ signer: stage, identity, partitionIndex: index, charge: acknowledgments.charge }));
  const steps = [];
  for (const [step, delta] of ['The', ' answer', '.'].entries()) {
    const done = step === 2, receipts = [];
    for (const [index, tally] of tallies.entries()) {
      receipts.push(await tally.step({ step, inputTokenCount: step ? 1 : 7, ...(index ? { delta, done, stopReason: done ? 'eos-token' : null } : {}) }));
    }
    const pair = await acknowledgments.observe({ step, delta, done, receipt: receipts.at(-1) });
    steps.push({ receipts, pair, kept: [await tallies[0].acknowledge(pair), await tallies[1].acknowledge(pair)] });
  }
  const overdue = await outcome(() => tallies[0].authorizeStep({ step: 40 }));
  const closes = [await tallies[0].close(), await tallies[1].close({ failed: true })];
  const unsafe = { ...terms, shares: [] };
  return { identity, digests: { route: await evidence.attemptRouteHash(identity), policy: await settlement.policyDigest(POLICY),
    genesis: await evidence.outputChainGenesis({ reservationId, routeHash: acknowledgments.routeHash }), extended: await evidence.extendOutputChain(DIGEST('0'), { step: 4, delta: 'é' }) },
  terms, acceptances, charge: acknowledgments.charge, steps, overdue, closes, evidence: [acknowledgments.evidence(), ...tallies.map(tally => tally.evidence())],
  restored: acknowledgments.state(), stop: await settlement.signSettlementStop({ signer, terms, acknowledged: 3 }),
  fault: await settlement.signStageFault({ signer: stageSigners[1], terms, partitionIndex: 1 }),
  checks: { bundle: evidence.checkAttemptEvidenceBundle(tallies[1].evidence()), malformedBundle: evidence.checkAttemptEvidenceBundle({}),
    binding: evidence.isChargeBindingShape(acknowledgments.charge, { attemptId: identity.attemptId, requesterId: requester.peerId }),
    terms: await settlement.verifySettlementTerms(terms), unsafe: await settlement.verifySettlementTerms(unsafe),
    edited: await settlement.verifySettlementTerms({ ...terms, deadline: terms.notBefore }),
    otherSigner: await settlement.verifySettlementStop({ ...await settlement.signSettlementStop({ signer, terms, acknowledged: 1 }), requesterId: stages[0].peerId }),
    padded: await settlement.verifySettlementAcceptance({ ...acceptances[0], signature: acceptances[0].signature + '=' }),
    paddedReceipt: await evidence.verifyStageReceipt({ ...closes[0], signature: closes[0].signature + '=' }),
    resigned: await evidence.verifyStageReceipt({ ...closes[0], steps: 2 }), zoneless: await evidence.verifyOutputAcknowledgment({ ...acknowledgments.charge, signedAt: '2026-12-01T12:00:00' }),
    fault: await settlement.verifySettlementFault({}) },
  refusals: { wrongStage: await outcome(() => settlement.acceptSettlementTerms({ signer: stageSigners[0], terms, partitionIndex: 1, payoutAccount: 'a' })),
    otherK: await outcome(() => settlement.acceptSettlementTerms({ signer: stageSigners[0], terms, partitionIndex: 0, maxUnacknowledgedOutputs: 9, payoutAccount: 'a' })),
    otherRule: await outcome(() => settlement.acceptSettlementTerms({ signer: stageSigners[0], terms, partitionIndex: 0, unfinishedTerms: settlement.UNFINISHED_ANSWER_TERMS_V2, payoutAccount: 'a' })),
    weights: await outcome(() => settlement.signSettlementTerms({ signer, identity, reservationId, policy: POLICY, maxOutputTokens: 16, weights: [1], notBefore: T0, deadline: T0 + 1 })),
    kDiffers: await outcome(() => settlement.signSettlementTerms({ signer, identity, reservationId, policy: POLICY, maxOutputTokens: 16, weights: [1, 1], notBefore: T0, deadline: T0 + 1, maxUnacknowledgedOutputs: 7 })),
    stopNotOwn: await outcome(() => settlement.signSettlementStop({ signer: stageSigners[0], terms, acknowledged: 0 })),
    faultNotOwn: await outcome(() => settlement.signStageFault({ signer: stageSigners[0], terms, partitionIndex: 1 })) } };
}

async function receipts([requester, provider]) {
  const messages = [{ role: 'user', content: 'Count upward from one.' }];
  const response = { model: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content: 'one two three',
    completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 3, stopReason: 'eos-token' } };
  const base = { provider: provider.peerId, consumer: requester.peerId, jobHash: 'request:request-golden-1', model: MODEL.id, inputTokens: 0, outputTokens: 0, status: 'unmetered', timestamp: T0 };
  const signed = {};
  for (const [name, bound] of [['version1', null], ['version2', undefined], ['version3', { settingsDigest: DIGEST('5'), constraintIdentity: DIGEST('6') }]]) {
    const measured = bound === null ? {} : await measureWholeModelReceipt(messages, response, bound);
    const draft = await createReceiptDraft({ ...base, ...measured }), receipt = await signReceiptDraft(draft, provider);
    signed[name] = { canonical: canonicalizeReceiptPayload(receipt), receipt, countersigned: await countersignReceipt(receipt, requester) };
  }
  const binding = { requestId: 'request-golden-1', provider: provider.peerId, consumer: requester.peerId, model: MODEL.id, modelIdentity: MODEL.identity,
    adapterIdentities: [], inputDigest: await hashJson(messages) };
  return { ...signed, terminal1: await signGenerationTerminal(binding, 'cancelled', provider),
    terminal2: await signGenerationTerminal({ ...binding, settingsDigest: DIGEST('5') }, 'failed', provider) };
}

async function statements([requester, provider, coordinator], whole) {
  const signer = evidence.createAttemptEvidenceSigner({ identity: coordinator, now: () => T0 + 200000 });
  const { terms, requesterRecords } = whole.deliveredWithAccounts;
  const row = { state: 'settled', binding: { consumer: requester.peerId, executionId: 'request-golden-1', maximum: 32, maxOutputTokens: 16, creditsPerOutputToken: 2,
    providers: [{ participantId: provider.peerId, weight: 1 }] } };
  const credits = { policy: POLICY, request: () => row, enrollment: { byPeer: new Map([[requester.peerId, { ownerId: 'account-requester' }], [provider.peerId, { ownerId: 'account-provider' }]]) },
    trace: () => ({ held: 0, charge: 6, participants: [{ accountId: 'account-requester' }],
      journalByAccount: [{ accountId: 'account-requester', delta: -6 }, { accountId: 'account-provider', delta: 6 }] }) };
  const issue = (records, changes = {}) => outcome(() => issueSettlementStatement({ credits: { ...credits, ...changes }, signer, id: 'reservation-golden-1', records, now: () => T0 + 200000 }));
  return { issued: await issue(requesterRecords), partial: await issue(requesterRecords.slice(0, 2)), differs: await issue(requesterRecords, { trace: () => ({ ...credits.trace(), charge: 8 }) }),
    signed: await signSettlementStatement({ signer, terms, settlementRules: 'reploid.settlement-replay/v3', status: 'expired', debit: 0,
      payouts: [{ account: 'b', amount: 2 }, { account: 'a', amount: 1 }, { account: 'b', amount: 3 }], forfeited: [1, 0, 1], hold: { placed: 32, remaining: 4 } }) };
}

/** Two in-memory ends. `wire` keeps every frame as sent, in each sender's own order. */
function link() {
  const handlers = [new Map(), new Map()], wire = [[], []];
  const end = index => ({ getPeerBinding: () => ({ local: `cert-${index}`, remote: `cert-${1 - index}` }), getPeerId: () => `peer-${index}`,
    getPeerStates: () => [{ id: `peer-${1 - index}`, attemptId: `attempt-${1 - index}`, phase: 'connected', transport: 'webrtc', channelState: 'open' }],
    init: async () => true, disconnect() {}, onMessage: (type, handler) => handlers[index].set(type, handler),
    broadcast: (type, payload) => send(index, type, payload), sendToPeer: (_peer, type, payload) => send(index, type, payload) });
  const state = { drop: () => false };
  const send = (index, type, payload) => {
    if (!type.startsWith('reploid:identity-') && type !== 'reploid:peer-advertisement') wire[index].push({ type, payload: structuredClone(payload) });
    if (state.drop(type, index)) return true;
    const copy = structuredClone(payload);
    queueMicrotask(() => { Promise.resolve(handlers[1 - index].get(type)?.(`peer-${index}`, copy)).catch(() => { /* A refused frame ends at its receiver. */ }); });
    return true;
  };
  return { wire, handlers, state, ends: [end(0), end(1)] };
}
const until = async (check, what) => {
  for (let tries = 0; tries < 400; tries++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw Error(`Timed out waiting for ${what}`);
};

async function operationFrames([requester, provider]) {
  const scenarios = {};
  const run = async (name, { dispatch, authorize = async () => true, act = async () => {}, units = 4 }) => {
    const { wire, ends } = link(), clock = () => T0 + 1000, kept = [];
    const peerOf = peer => ({ 'peer-0': requester.peerId, 'peer-1': provider.peerId })[peer] ?? null;
    const provided = operations.attachMeshOperations({ transport: ends[1], identity: provider, verifyPeer: async peer => peerOf(peer), currentPeer: peerOf,
      offer: () => ({ participantId: provider.peerId, protection: 'plaintext', route: 'remote', modelIdentity: MODEL.identity, supportedOperations: ['generate', 'embed'] }),
      authorize, dispatch, settlementAccount: () => 'account-provider', onSettlementRecords: value => kept.push(value.records.map(record => record.schema)),
      onReceipt: receipt => kept.push({ receipt: receipt.receiptId }), now: clock });
    const envelope = await operations.createMeshOperationEnvelope({ requestId: 'operation-golden', operation: 'embed', modelId: MODEL.id, manifestDigest: MODEL.identity,
      execution: { protection: 'plaintext', route: 'remote' }, maxCostUnits: units, payload: { input: 'private text' },
      recipientGrant: { schema: operations.MESH_OPERATION_GRANT_SCHEMA, recipient: provider.peerId, grantedAt: T0, revokedAt: null } });
    const signer = evidence.createAttemptEvidenceSigner({ identity: requester, now: clock }), controller = new AbortController();
    const result = outcome(() => operations.executeMeshOperation(envelope, { signal: controller.signal }, {
      offer: () => ({ participantId: provider.peerId, protection: 'plaintext', route: 'remote', modelIdentity: MODEL.identity, supportedOperations: ['embed'] }),
      reserve: async () => 'reservation-golden-op',
      open: async reservationId => operations.openMeshOperationCharge({ signer, requestId: envelope.requestId, planDigest: envelope.planDigest, recipient: provider.peerId,
        reservationId, policy: POLICY, maxCostUnits: 4, debitAccount: 'account-requester' }),
      send: (value, controls) => operations.requestMeshOperation({ transport: ends[0], verifyPeer: async peer => peerOf(peer), currentPeer: peerOf, providerPeer: 'peer-1', envelope: value, ...controls }),
      countersign: receipt => countersignReceipt(receipt, requester), settle: async (_hold, receipt) => receipt.receiptId,
      cancel: async (_hold, error, charge) => { kept.push({ cancelled: error.message, payloadSent: error.payloadSent ?? null, summary: charge?.summary() ?? null }); } }));
    await act({ controller, wire });
    const { value, ...failed } = await result;
    await provided.close();
    const { charge, ...answer } = value ?? {};
    scenarios[name] = { envelope, requester: wire[0], provider: wire[1], kept, result: value ? { ...answer, records: charge.records(), summary: charge.summary() } : failed };
  };
  await run('delivered', { dispatch: async () => ({ embedding: [0.5, 0.25], promptTokenCount: 2 }) });
  await run('refusedByHost', { authorize: async () => false, dispatch: async () => ({}) });
  await run('capDiffers', { units: 5, dispatch: async () => ({}) });
  await run('providerFailed', { dispatch: async () => { throw Error('device lost'); } });
  await run('cancelled', { dispatch: (_envelope, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    act: async ({ controller, wire }) => { await until(() => wire[0].length === 2, 'the payload'); controller.abort(Error('person stopped')); await until(() => wire[1].length === 2, 'the close'); } });
  return scenarios;
}

const answerOf = content => ({ model: MODEL.id, modelIdentity: MODEL.identity, adapterIdentities: [], content,
  completion: { schema: 'doppler.generation-completion/v1', promptTokenCount: 11, generatedTokenCount: 3, stopReason: 'eos-token' } });

async function generationFrames([requester, provider]) {
  const scenarios = {}, messages = [{ role: 'user', content: 'Count upward from one.' }];
  const run = async (name, { execute, act = async () => {}, charged = true, recover = false, drop, options = {} }) => {
    const { wire, ends, state } = link(), buses = [], kept = [], meshes = [];
    if (drop) state.drop = drop;
    let reference, ids = 0;
    const open = async index => {
      const listeners = new Map(), events = {
        on(event, handler) { if (!listeners.has(event)) listeners.set(event, new Set()); listeners.get(event).add(handler); return () => listeners.get(event).delete(handler); },
        emit(event, value) { for (const handler of listeners.get(event) || []) handler(value); } };
      buses[index] = events;
      meshes[index] = createPeerGenerationMesh({ config: resolveConfig({ overrides: { mesh: { enabled: true, executeJobs: true, roomId: 'golden' } } }), ports: {
        instanceId: `instance-${index}`, modelConfig: index ? { id: MODEL.id } : null, admitsBeforeDisclosure: true,
        getExecutionState: () => ({ phase: index ? 'ready' : 'idle', modelIdentity: MODEL.identity, adapterIdentities: [] }),
        authorize: async input => {
          if (input.action === 'mesh.dispatch') {
            reference = { requestId: input.requestId, providerId: input.peerId, providerIdentity: input.recipientIdentity, modelId: input.modelId, modelIdentity: MODEL.identity, adapterIdentities: [] };
            kept.push({ dispatch: { ...input, placement: undefined } });
          }
          return true;
        },
        events, eventBus: events, utils: { generateId: prefix => `${prefix}-golden-${++ids}` },
        identity: { ensure: async () => structuredClone(index ? provider : requester), sync: async () => {}, save: async () => {} },
        settleGeneration: async () => true, onGenerationTerminal: value => { kept.push({ terminal: value }); }, onReceipt: receipt => { kept.push({ receipt: receipt.receiptId }); },
        ...(index ? { settlementAccount: async () => 'account-provider', onSettlementRecords: value => { kept.push({ records: value.records.map(record => record.schema) }); } } : {}),
        generate: async (...args) => execute(...args), createTransport: () => ends[index] } });
      await meshes[index].connect();
    };
    await open(0); await open(1); meshes[1].refreshAdvertisement();
    await until(() => meshes[0].getSwarmSnapshot().peers.some(peer => peer.readiness === 'ready'), 'the advertisement');
    await until(() => meshes[0].getVerifiedPeerIdentity('peer-1') === provider.peerId, 'the identity proof');
    let charge = null;
    const signer = evidence.createAttemptEvidenceSigner({ identity: requester, now: () => T0 }), controller = new AbortController(), streamed = [];
    const result = outcome(() => meshes[0].generate(messages, chunk => streamed.push(chunk), { signal: controller.signal, modelId: MODEL.id, modelIdentity: MODEL.identity,
      privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }), requestContext: { recoverable: recover },
      ...(charged ? { settlement: { required: true, open: async input => {
        kept.push({ open: input });
        charge = await operations.openMeshOperationCharge({ signer, requestId: input.requestId, planDigest: input.planDigest, recipient: input.recipientIdentity,
          reservationId: 'reservation-golden-answer', policy: POLICY, maxCostUnits: 16, debitAccount: 'account-requester' });
        return charge;
      } } } : {}), ...options }));
    await act({ controller, wire, meshes, streamed });
    const settled = await result;
    if (recover) settled.recovered = await outcome(() => meshes[0].recoverGeneration(reference, messages));
    await new Promise(resolve => setTimeout(resolve, 20));
    await Promise.all(meshes.map(mesh => mesh.close()));
    scenarios[name] = { requester: wire[0], provider: wire[1], kept, streamed, result: settled, records: charge?.records() ?? null, summary: charge?.summary() ?? null };
  };
  const stream = async (_messages, onUpdate, controls) => {
    controls.onPhase?.('thinking'); controls.onUsage?.({ inputTokens: 11 }); onUpdate('one '); onUpdate('two three');
    return { ...answerOf('one two three'), executionReceipt: 'forged', operationRoles: 'forged', delivery: 'forged' };
  };
  const stalled = (_messages, _onUpdate, controls) => new Promise((_, reject) => controls.signal.addEventListener('abort', () => reject(controls.signal.reason), { once: true }));
  const stop = async ({ controller, wire }) => {
    await until(() => wire[0].some(frame => frame.type === 'reploid:generation-request'), 'the request');
    await until(() => wire[1].some(frame => frame.type === 'reploid:request-received' && frame.payload.stage === 'request'), 'its arrival');
    await new Promise(resolve => setTimeout(resolve, 30));
    controller.abort(Error('person stopped'));
    await until(() => wire[1].some(frame => frame.type === 'reploid:generation-error' || frame.type === 'reploid:generation-result'), 'the close');
  };
  await run('uncharged', { execute: stream, charged: false });
  await run('charged', { execute: stream });
  await run('providerFailed', { execute: async () => { throw Object.assign(Error('context too long'), { code: 'CONTEXT_LENGTH_EXCEEDED' }); } });
  await run('cancelled', { execute: stalled, act: stop });
  await run('refusedByCaller', { execute: stream, options: { acceptResult: () => false } });
  for (const charged of [false, true]) {
    await run(charged ? 'recoveredCharged' : 'recovered', { execute: stream, charged, recover: true, drop: type => type === 'reploid:generation-result', act: stop });
  }
  return scenarios;
}

/** Every golden section. Patches the clock and randomness for its own duration only. */
export async function produceSettlementGolden() {
  const keys = await Promise.all([1, 2, 3, 4].map(identityOf));
  const saved = { now: Date.now, values: crypto.getRandomValues, uuid: crypto.randomUUID };
  let uuids = 0;
  Date.now = () => T0;
  crypto.getRandomValues = bytes => bytes.fill(0x5a);
  crypto.randomUUID = () => `00000000-0000-4000-8000-${(++uuids).toString(16).padStart(12, '0')}`;
  try {
    const wholeModel = await wholeModelRecords(keys);
    const golden = { keys: keys.map(key => ({ peerId: key.peerId, publicJwk: key.publicJwk })),
      signature: await signAsParticipant(keys[0], 'golden', { b: 1, a: ['é', null] }),
      wholeModel, split: await splitRecords(keys.slice(0, 3)), receipts: await receipts(keys), statements: await statements(keys, wholeModel),
      operationFrames: await operationFrames(keys), generationFrames: await generationFrames(keys) };
    // A recovery query's ID is the only random value on a captured frame; its position in the sequence of IDs is not a contract.
    return JSON.parse(JSON.stringify(golden).replace(/00000000-0000-4000-8000-[a-f0-9]{12}/g, 'uuid'));
  } finally {
    Date.now = saved.now;
    delete crypto.getRandomValues; delete crypto.randomUUID;
    if (crypto.getRandomValues !== saved.values) crypto.getRandomValues = saved.values;
    if (crypto.randomUUID !== saved.uuid) crypto.randomUUID = saved.uuid;
  }
}

/** One line per scenario, so a changed byte shows as one changed line. */
export const goldenText = golden => `{\n${Object.entries(golden).map(([section, value]) => `${JSON.stringify(section)}: ${
  ['wholeModel', 'receipts', 'statements', 'operationFrames', 'generationFrames'].includes(section)
    ? `{\n${Object.entries(value).map(([name, scenario]) => `  ${JSON.stringify(name)}: ${JSON.stringify(scenario)}`).join(',\n')}\n}`
    : JSON.stringify(value)}`).join(',\n')}\n}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(goldenText(await produceSettlementGolden()));
