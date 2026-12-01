// @vitest-environment node
// One table of provider results, each given to both ways a requester accepts an answer: as it is delivered and as it is
// recovered. Every row records what each way answers, what left this computer (a countersigned receipt, an acknowledgment)
// and what the requester's charge holds, so the two can be compared and neither can change unnoticed.
import { afterEach, describe, expect, it } from 'vitest';
import { createSigningIdentity } from '../../packages/reploid/src/artifacts/identity.js';
import { createExecutionPolicy } from '../../packages/reploid/src/chat/execution-policy.js';
import { openMeshOperationCharge } from '../../packages/reploid/src/mesh/operation-envelope.js';
import { createAttemptEvidenceSigner } from '../../packages/reploid/src/mesh/partitions/partition-attempt-evidence.js';
import { createRecoveryMesh } from '../helpers/generation-recovery-mesh.js';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const POLICY = { schema: 'reploid.service-credit-policy/v1', version: 'test/1', unit: 'noncash-service-credit', creditsPerOutputToken: 2, maxDebt: 100, maxOutputTokens: 16,
  maxPendingPerComputer: 2, maxClockSkewMs: 10000, maxRequestMs: 60000, allowSameOwner: false, partitionUnclaimedReleaseMs: 60000, wholeModelUnclaimedReleaseMs: 60000, wholeModelTerminalCharge: 0 };

/**
 * Runs one request. `tamper(payload)` edits the provider's result as it arrives; `recovered` loses the result, ends the
 * request, and reads it back through recovery; `during(controller)` runs as the acknowledgment is asked for.
 */
async function run({ recovered, charged, tamper = () => {}, acceptResult, during = () => {}, unsendable = false, abortRecovery = false }) {
  const identities = await Promise.all([0, 1].map(() => createSigningIdentity({ algorithm: 'Ed25519' })));
  const controller = new AbortController(), recovery = new AbortController();
  let charge = null;
  const mesh = await createRecoveryMesh(cleanup, { identities, ports: index => (index ? { settlementAccount: () => 'account-provider' } : {}),
    drop: type => recovered && type === 'reploid:generation-result',
    intercept: (type, payload) => {
      if (type === 'reploid:generation-result') tamper(payload);
      if (type === 'reploid:generation-recovery' && payload.outcome) tamper(payload.outcome.payload);
    } });
  if (unsendable) {
    const push = mesh.wire.push.bind(mesh.wire);
    mesh.wire.push = item => { if (item.type === 'reploid:receipt') throw Error('channel closed'); return push(item); };
  }
  const settlement = { open: async input => {
    charge = await openMeshOperationCharge({ signer: createAttemptEvidenceSigner({ identity: identities[0] }), requestId: input.requestId, planDigest: input.planDigest,
      recipient: input.recipientIdentity, reservationId: 'reservation-1', policy: POLICY, maxCostUnits: 16 });
    const { acknowledge } = charge;
    return { ...charge, acknowledge: async input => { during(recovered ? recovery : controller); return acknowledge(input); } };
  } };
  const outcome = async call => {
    try { const value = await call(); return { content: value.content, countersigned: Boolean(value.executionReceipt?.consumerSignature), roles: Boolean(value.operationRoles), delivery: typeof value.delivery }; }
    catch (error) { return error.message; }
  };
  const asked = outcome(() => mesh.requesterMesh.generate(mesh.messages, null, { signal: controller.signal, modelId: 'model', modelIdentity: 'sha256:' + 'a'.repeat(64),
    privacy: createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }), requestContext: { recoverable: true },
    ...(charged ? { settlement } : {}), ...(recovered || !acceptResult ? {} : { acceptResult: response => acceptResult(response, controller) }) }));
  let answer;
  if (recovered) {
    for (let tries = 0; tries < 400 && !mesh.wire.some(item => item.type === 'reploid:generation-result'); tries++) await new Promise(resolve => setTimeout(resolve, 5));
    controller.abort(Error('connection lost'));
    await asked;
    if (abortRecovery) recovery.abort(Error('person stopped'));
    const reference = mesh.reference;
    answer = await outcome(async () => (await mesh.requesterMesh.recoverGeneration(reference, mesh.messages, recovery.signal, acceptResult ? { acceptResult: response => acceptResult(response, recovery) } : {})).response);
  } else answer = await asked;
  // An ended request may still be signing: give it time to send what it must not.
  await new Promise(resolve => setTimeout(resolve, 30));
  const frames = mesh.wire.filter(item => item.type === 'reploid:receipt').map(({ payload }) => Object.keys(payload).join('+'));
  const summary = charge?.summary();
  return { answer, sent: frames, ...(summary ? { charge: { acknowledged: summary.acknowledged, stopped: summary.stopped } } : {}) };
}

const delivered = { content: 'actual answer', countersigned: true, roles: true, delivery: 'object' };
const recoveredAnswer = { ...delivered, delivery: 'undefined' };
const NONE = { acknowledged: null, stopped: false }, PAID = { acknowledged: 3, stopped: false };
const invalid = 'Remote receipt is invalid or does not bind this request', unverified = 'Unverified recovered completion';
const notClosed = 'The provider\'s closing record is not its signed, in-time close of this attempt';
const refusedAll = text => ({ answer: text, sent: [], charge: NONE });

describe.each([
  ['an honest answer', {}, { answer: delivered, sent: ['receipt+settlementAcknowledgment'], charge: PAID }, { answer: recoveredAnswer, sent: ['receipt+settlementAcknowledgment'], charge: PAID }],
  ['an honest uncharged answer', { charged: false }, { answer: delivered, sent: ['receipt'] }, { answer: recoveredAnswer, sent: ['receipt'] }],
  ['records only the requester may attach', { tamper: payload => Object.assign(payload.response, { executionReceipt: {}, operationRoles: 'forged', delivery: 'forged' }) },
    { answer: delivered, sent: ['receipt+settlementAcknowledgment'], charge: PAID }, { answer: recoveredAnswer, sent: ['receipt+settlementAcknowledgment'], charge: PAID }],
  ['another text', { tamper: payload => { payload.response.content = 'forged'; } }, refusedAll('Measured receipt differs from the admitted request or provider output'), refusedAll(unverified)],
  ['another model', { tamper: payload => { payload.response.model = 'other'; } }, refusedAll('Remote response substituted the requested model'), refusedAll(unverified)],
  ['another adapter', { tamper: payload => { payload.response.adapterIdentities = ['sha256:' + 'b'.repeat(64)]; } }, refusedAll('Remote response substituted the requested adapter'), refusedAll(unverified)],
  ['no receipt', { tamper: payload => { delete payload.receipt; } }, refusedAll('Remote execution receipt is missing'), refusedAll(unverified)],
  ['an edited receipt', { tamper: payload => { payload.receipt.outputTokens = 2; } }, refusedAll(invalid), refusedAll(unverified)],
  ['a receipt of another request', { tamper: payload => { payload.receipt.jobHash = 'request:other'; } }, refusedAll(invalid), refusedAll(unverified)],
  ['a receipt that names settings', { tamper: payload => { payload.receipt.settingsDigest = 'sha256:' + 'c'.repeat(64); } },
    refusedAll('Invalid measured whole-model receipt'), refusedAll('Invalid measured whole-model receipt')],
  ['no closing record', { tamper: payload => { delete payload.settlement; } }, refusedAll(notClosed), refusedAll(notClosed)],
  ['an edited closing record', { tamper: payload => { payload.settlement.receipt.steps = 2; } }, refusedAll(notClosed), refusedAll(notClosed)],
  ['a caller that refuses', { acceptResult: () => false }, refusedAll('The caller refused the provider result'), refusedAll('The caller refused the recovered result')],
  ['a caller that throws', { acceptResult: () => { throw Error('too long'); } }, refusedAll('too long'), refusedAll('too long')],
  ['an end while the caller reads it', { acceptResult: (_response, controller) => { controller.abort(Error('person stopped')); } }, refusedAll('person stopped'), refusedAll('person stopped')],
  ['an end while the caller reads it, uncharged', { charged: false, acceptResult: (_response, controller) => { controller.abort(Error('person stopped')); } },
    { answer: 'person stopped', sent: [] }, { answer: 'person stopped', sent: [] }],
  ['an end while acknowledging', { during: controller => controller.abort(Error('person stopped')) }, refusedAll('person stopped'), refusedAll('person stopped')],
  ['a receipt that cannot be sent', { unsendable: true }, refusedAll('channel closed'), refusedAll('channel closed')]
])('%s', (_name, options, live, again) => {
  it('as delivered', async () => { expect(await run({ charged: true, ...options, recovered: false })).toEqual(live); });
  it('as recovered', async () => { expect(await run({ charged: true, ...options, recovered: true })).toEqual(again); });
});

it('a recovery that was already stopped sends nothing', async () => {
  expect(await run({ charged: true, recovered: true, abortRecovery: true })).toEqual(refusedAll('person stopped'));
});
