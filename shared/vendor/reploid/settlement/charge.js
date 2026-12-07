/**
 * Signed settlement records for a whole-model operation: the single-stage case of the records a split answer signs
 * (terms.js, records.js), so the same replay settles both (docs/settlement-replay.md, "Whole-model operations").
 *
 *   requester  terms (price, cost cap, the one stage, its own account) and the charge binding, before any input leaves
 *   provider   acceptance of exactly those terms (with its payout account), before it is sent the input
 *   provider   one closing stage receipt: the units it delivered and a chain value that commits to the output; a close
 *              that claims nothing when the requester ended the answer; or a stage fault when the provider itself failed
 *   requester  one acknowledgment of those units, once the whole output has arrived and matches
 *   requester  a stop, when the person ends the answer first
 *
 * A whole-model operation is charged whole or not at all, as its ledger hold always was: there is no acknowledged
 * prefix, the provider signs its count once at the end, and the acknowledgment bound the terms carry is the
 * policy's, which a single whole-model stage does not enforce (it risks the whole answer, as it did before).
 *
 * This module signs, checks and keeps the records of one attempt. What is sent to whom is the caller's: mesh operations
 * (mesh/operation-envelope.js) and generation (mesh/peer-generation.js) carry them.
 */
import { hashJson } from '../artifacts/signatures.js';
import { DIGEST_PATTERN } from '../contracts/identifiers.js';
import {
  MAX_UNACKNOWLEDGED_OUTPUTS, OUTPUT_ACKNOWLEDGMENT_SCHEMA, STAGE_RECEIPT_SCHEMA, extendOutputChain, outputChainGenesis,
  verifyOutputAcknowledgment, verifyStageReceipt
} from './records.js';
import {
  SETTLEMENT_ACCEPTANCE_SCHEMA, SETTLEMENT_FAULT_SCHEMA, SETTLEMENT_STOP_SCHEMA, SETTLEMENT_TERMS_SCHEMA, acceptSettlementTerms, signSettlementStop,
  WHOLE_MODEL_TERMS_MODE, signSettlementTermsFor, signStageFaultRecord, termsDigest, verifySettlementAcceptance, verifySettlementFault, verifySettlementTerms
} from './terms.js';

export const MESH_OPERATION_ATTEMPT_SCHEMA = 'reploid.mesh-operation-attempt/v1';
export const MESH_OPERATION_SETTLEMENT_RECORDS_SCHEMA = 'reploid.mesh-operation-settlement-records/v1';

/** The route hash every record of one whole-model attempt carries: the requester, the request and the plan. */
export const meshOperationRouteHash = ({ requesterId, requestId, planDigest }) =>
  hashJson({ schema: MESH_OPERATION_ATTEMPT_SCHEMA, requesterId, requestId, planDigest });

/**
 * The chain value after `units` delivered units. A whole-model stage signs once, at the end, so every step but the
 * last extends the chain with no text and the last extends it with the digest of the whole output.
 */
export async function meshOperationOutputChain({ reservationId, routeHash, units, outputDigest }) {
  let chain = await outputChainGenesis({ reservationId, routeHash });
  for (let step = 0; step < units; step += 1) chain = await extendOutputChain(chain, { step, delta: step === units - 1 ? outputDigest : '' });
  return chain;
}

// Refusals keep the mesh-operation codes they have always carried (mesh/operation-envelope.js MESH_OPERATION_ERROR_CODES).
const coded = code => message => Object.assign(new Error(message), { code });
/** What the provider signed is not what this attempt agreed to. */
const settlementRefusal = coded('OPERATION_RESULT_INVALID');
/** What was presented or asked is not a valid request. */
const invalid = coded('OPERATION_REQUEST_INVALID');
const iso = ms => new Date(ms).toISOString();
const units = value => Number.isSafeInteger(value) && value >= 0;
/** True for a closing receipt that claims a delivered output. */
const claimsOutput = receipt => receipt.status === 'settled' && receipt.output?.done === true;

/**
 * Requester side. Signs the terms and the charge binding for one whole-model attempt, then keeps every record of it.
 * `policy` is the public credit policy the ledger quoted; `debitAccount` the ledger account the hold sits on.
 * Returns `{ terms, charge, routeHash, accept, acknowledge, close, stop, records, summary }`.
 */
export async function openMeshOperationCharge({ signer, requestId, planDigest, recipient, reservationId, policy, maxCostUnits,
  debitAccount = undefined, now = signer?.now ?? Date.now }) {
  const routeHash = await meshOperationRouteHash({ requesterId: signer.participantId, requestId, planDigest });
  const notBefore = now();
  const terms = await signSettlementTermsFor({ signer, reservationId, attemptId: requestId, routeHash, requesterId: signer.participantId,
    participants: [recipient], weights: [1], policy, maxOutputTokens: maxCostUnits, notBefore, deadline: notBefore + policy.maxRequestMs,
    maxUnacknowledgedOutputs: policy.maxUnacknowledgedOutputs ?? MAX_UNACKNOWLEDGED_OUTPUTS, debitAccount, mode: WHOLE_MODEL_TERMS_MODE, now });
  const { publicJwk: _key, signature: _signature, ...body } = terms;
  const digest = await termsDigest(body), genesis = await outputChainGenesis({ reservationId, routeHash });
  const acknowledgment = (count, chain) => signer.sign(OUTPUT_ACKNOWLEDGMENT_SCHEMA, { schema: OUTPUT_ACKNOWLEDGMENT_SCHEMA, reservationId,
    attemptId: requestId, routeHash, requesterId: signer.participantId, count, chain, signedAt: iso(now()) });
  const charge = await acknowledgment(0, genesis);
  const held = { acceptance: null, receipt: null, fault: null, acknowledged: null, stop: null };
  // An attempt is acknowledged or stopped, never both (docs/settlement-replay.md: an acknowledgment of N with a stop at
  // zero would have the replay charge N while the ledger settled the stop). `stopping` is set the moment a stop is
  // asked for, before it is signed, so an acknowledgment still being signed is discarded.
  let stopping = null;
  // The windows the replay counts a record in (docs/settlement-replay.md, steps 4 to 9): an acceptance and an
  // acknowledgment from notBefore to the deadline, each with the policy's clock allowance, and a close or a fault
  // until the ledger releases a silent whole-model hold, strictly before deadline + releaseWindowMs ("Release window"). A record outside its window would be held here and ignored by the replay, so the
  // ledger would charge what the records do not show; it is refused instead.
  const skew = Number.isFinite(policy?.maxClockSkewMs) && policy.maxClockSkewMs > 0 ? policy.maxClockSkewMs : 0;
  const opensAt = Date.parse(body.notBefore) - skew, endsAt = Date.parse(body.deadline) + skew;
  const inTime = value => Date.parse(value) >= opensAt && Date.parse(value) <= endsAt;
  const closesInTime = value => Date.parse(value) >= opensAt && Date.parse(value) < Date.parse(body.deadline) + body.releaseWindowMs;
  const ownFault = async fault => {
    const checked = await verifySettlementFault(fault);
    const row = checked.body;
    if (!checked.ok || row.reservationId !== reservationId || row.attemptId !== requestId || row.routeHash !== routeHash
      || row.partitionIndex !== 0 || row.participantId !== recipient || !closesInTime(row.signedAt)) {
      throw settlementRefusal('The provider\'s fault is not its signed, in-time fault of this attempt');
    }
  };
  const ownReceipt = async receipt => {
    const checked = await verifyStageReceipt(receipt);
    const row = checked.body;
    if (!checked.ok || row.reservationId !== reservationId || row.attemptId !== requestId || row.routeHash !== routeHash
      || row.partitionIndex !== 0 || row.participantId !== recipient || row.timing.closedAt === null || row.status === 'executing'
      || !closesInTime(row.signedAt)) {
      throw settlementRefusal('The provider\'s closing record is not its signed, in-time close of this attempt');
    }
    return row;
  };
  return Object.freeze({
    terms: structuredClone(terms), charge: structuredClone(charge), routeHash, reservationId,
    /** The provider's acceptance of exactly these terms; throws unless it is. Nothing is sent before this passes. */
    async accept(acceptance) {
      const checked = await verifySettlementAcceptance(acceptance);
      const row = checked.body;
      if (!checked.ok || row.termsDigest !== digest || row.reservationId !== reservationId || row.attemptId !== requestId
        || row.participantId !== recipient || row.partitionIndex !== 0
        || Object.hasOwn(body, 'debitAccount') !== Object.hasOwn(row, 'payoutAccount') || !inTime(row.signedAt)) {
        throw settlementRefusal('The provider did not sign an in-time acceptance of these settlement terms');
      }
      held.acceptance = structuredClone(acceptance);
      return true;
    },
    /**
     * The provider's closing receipt for a delivered output of `delivered` units whose digest is `outputDigest` (both
     * from the provider's execution receipt, which the caller has verified against what arrived). Signs and returns the
     * acknowledgment of exactly that count; throws when the receipt commits to anything else, or when this requester's
     * own clock is past the window an acknowledgment counts in. Asked again for the receipt it already acknowledged,
     * it returns the same acknowledgment.
     *
     * An attempt that was stopped is never acknowledged: this throws when a stop was asked for before or while the
     * acknowledgment was being signed. `send(acknowledgment)`, when given, runs synchronously at the moment the
     * acknowledgment becomes held, so the caller can send it in the same step; if it returns false or throws, the
     * acknowledgment is discarded as if it had never been signed. From that moment a stop is refused.
     */
    async acknowledge({ receipt, units: delivered, outputDigest, send = undefined }) {
      const stopped = () => settlementRefusal('This attempt was stopped; nothing is acknowledged');
      if (held.acknowledged && held.receipt?.signature === receipt?.signature) {
        send?.(structuredClone(held.acknowledged));
        return structuredClone(held.acknowledged);
      }
      if (stopping) throw stopped();
      const row = await ownReceipt(receipt);
      if (!inTime(iso(now()))) throw settlementRefusal('The answer arrived outside the window its settlement terms cover');
      if (!units(delivered) || delivered > maxCostUnits || row.status !== 'settled' || row.steps !== delivered || row.output?.count !== delivered
        || row.output.done !== true || row.output.chain !== await meshOperationOutputChain({ reservationId, routeHash, units: delivered, outputDigest })) {
        throw settlementRefusal('The provider\'s closing record does not commit to the output that arrived');
      }
      const signed = delivered === 0 ? structuredClone(charge) : await acknowledgment(delivered, row.output.chain);
      // From here to the return there is no await: the acknowledgment is held and sent in one step, or not at all.
      if (stopping) throw stopped();
      if (held.fault) throw settlementRefusal('The provider already signed a fault for this attempt; its later closing record is not acknowledged');
      if (held.acknowledged) throw settlementRefusal('This attempt already acknowledged another closing record');
      const before = held.receipt;
      held.receipt = structuredClone(receipt);
      held.acknowledged = signed;
      let sent;
      try { sent = typeof send === 'function' ? send(structuredClone(signed)) : true; }
      catch (error) { held.receipt = before; held.acknowledged = null; throw error; }
      if (sent === false) {
        held.receipt = before; held.acknowledged = null;
        throw settlementRefusal('The acknowledgment was not sent, so it is not held');
      }
      return structuredClone(signed);
    },
    /**
     * Keeps what the provider signed for an answer that did not complete: its closing receipt, or its stage fault when
     * it failed itself. Nothing is acknowledged. A provider signs one or the other (acceptMeshOperationCharge): a fault
     * that arrives once any receipt is held, or a receipt once a fault is held, is refused and not kept. Otherwise a
     * provider could add a fault to the records of an answer it was already paid for, and the replay of those records
     * would no longer give the amount the ledger posted.
     */
    async close(record) {
      if (record?.schema === SETTLEMENT_FAULT_SCHEMA) {
        await ownFault(record);
        if (held.receipt) throw settlementRefusal('The provider already closed this attempt; its later fault is not kept');
        held.fault ??= structuredClone(record);
        return true;
      }
      await ownReceipt(record);
      if (held.fault) throw settlementRefusal('The provider already signed a fault for this attempt; its later closing record is not kept');
      held.receipt ??= structuredClone(record);
      return true;
    },
    /**
     * The requester's signed stop of this attempt: a whole-model answer has no acknowledged prefix, so it stops at zero.
     * Refused once the attempt's acknowledgment is held: that answer completed and its charge stands.
     */
    async stop() {
      if (held.acknowledged) throw settlementRefusal('This attempt was acknowledged before the stop; it completed and cannot be stopped');
      stopping ??= signSettlementStop({ signer, terms: body, acknowledged: 0, now });
      held.stop = await stopping;
      return structuredClone(held.stop);
    },
    /** Every record this requester holds of the attempt, in the order they were signed. */
    records: () => structuredClone([terms, charge, held.acceptance, held.receipt, held.fault, held.acknowledged, held.stop]
      .filter((record, index, all) => record && all.findIndex(other => other?.signature === record.signature) === index)),
    /**
     * What is held, and what an outsider would still miss. `complete` means the records decide the outcome now: the
     * acceptance, and either the provider's close with this requester's acknowledgment, its close that claims nothing,
     * or its fault. Without any of the provider's three the outcome is decided only once the release window has passed.
     */
    summary() {
      const delivered = held.receipt && (claimsOutput(held.receipt));
      const missing = [...(held.acceptance ? [] : ['acceptance']), ...(held.receipt || held.fault ? [] : ['close']),
        ...(delivered && !held.acknowledged ? ['acknowledgment'] : [])];
      return { reservationId, attemptId: requestId, routeHash, requesterId: signer.participantId, providerId: recipient,
        accepted: Boolean(held.acceptance), closed: Boolean(held.receipt), faulted: Boolean(held.fault), acknowledged: held.acknowledged?.count ?? null, stopped: Boolean(held.stop),
        complete: missing.length === 0, missing };
    }
  });
}

/**
 * Provider side. Checks the requester's terms and charge binding for a whole-model attempt this provider is asked to
 * serve and signs its acceptance. `consumer` is the requester's verified identity and `planDigest` this provider's own
 * digest of the plan (wholeModelOperationPlanDigest). Terms that name the requester's account are accepted only with
 * `payoutAccount`. Throws to refuse. Returns `{ acceptance, reservationId, close, acknowledged, records }`.
 */
export async function acceptMeshOperationCharge({ signer, settlement, consumer, requestId, planDigest, payoutAccount = undefined,
  now = signer?.now ?? Date.now }) {
  const checked = await verifySettlementTerms(settlement?.terms);
  const body = checked.body;
  if (!checked.ok) throw invalid(`Settlement terms do not verify: ${checked.problem}`);
  const routeHash = await meshOperationRouteHash({ requesterId: consumer, requestId, planDigest });
  if (body.requesterId !== consumer || body.attemptId !== requestId || body.routeHash !== routeHash || body.shares.length !== 1
    || body.shares[0].participantId !== signer.participantId) throw invalid('Settlement terms name another attempt, plan or provider');
  const { reservationId } = body, genesis = await outputChainGenesis({ reservationId, routeHash });
  const bound = await verifyOutputAcknowledgment(settlement.charge);
  if (!bound.ok || bound.body.count !== 0 || bound.body.reservationId !== reservationId || bound.body.attemptId !== requestId
    || bound.body.routeHash !== routeHash || bound.body.requesterId !== consumer || bound.body.chain !== genesis) {
    throw invalid('The charge binding is not the requester\'s signed binding of this attempt');
  }
  // A whole-model stage enforces no acknowledgment bound, so it accepts the one the requester's policy publishes.
  const acceptance = await acceptSettlementTerms({ signer, terms: settlement.terms, partitionIndex: 0,
    maxUnacknowledgedOutputs: body.maxUnacknowledgedOutputs, now,
    // Accounts are signed by both parties or by neither (terms.js).
    ...(Object.hasOwn(body, 'debitAccount') ? { payoutAccount } : {}) });
  const reservedAt = iso(now());
  const held = { receipt: null, fault: null, acknowledged: null };
  return Object.freeze({
    acceptance: structuredClone(acceptance), reservationId, routeHash, maxCostUnits: body.maxOutputTokens,
    /**
     * The closing receipt, signed once: `delivered` units and the output's digest for a completed operation, or
     * `failed` for one that ended early, which claims nothing.
     */
    async close({ units: delivered = 0, outputDigest = null, stopReason = null, promptUnits = null, failed = false } = {}) {
      if (held.receipt) return structuredClone(held.receipt);
      if (held.fault) throw invalid('A stage that signed a fault signs no closing receipt');
      const done = failed !== true;
      if (done && !(units(delivered) && DIGEST_PATTERN.test(outputDigest ?? ''))) throw invalid('A closing receipt needs the delivered units and the output digest');
      if (done && delivered > body.maxOutputTokens) throw settlementRefusal(`Measured output (${delivered} units) exceeds the signed maximum (${body.maxOutputTokens})`);
      const count = done ? delivered : 0, at = iso(now());
      held.receipt = await signer.sign(STAGE_RECEIPT_SCHEMA, { schema: STAGE_RECEIPT_SCHEMA, reservationId, attemptId: requestId, routeHash,
        partitionIndex: 0, participantId: signer.participantId, sequence: 1, status: done ? 'settled' : 'failed', steps: count,
        tokens: { prompt: units(promptUnits) ? promptUnits : null, processed: (units(promptUnits) ? promptUnits : 0) + count },
        timing: { reservedAt, firstStepAt: null, lastStepAt: null, closedAt: at },
        output: { count, chain: done ? await meshOperationOutputChain({ reservationId, routeHash, units: count, outputDigest }) : genesis, done,
          stopReason: done && typeof stopReason === 'string' ? stopReason.slice(0, 64) : null }, signedAt: at });
      return structuredClone(held.receipt);
    },
    /**
     * This provider's own signed fault: it failed, signs no closing receipt and is owed nothing for this attempt.
     * Signed only when the provider itself failed, never because the requester ended the answer.
     */
    async fault() {
      if (held.receipt) throw invalid('A stage that closed signs no fault');
      held.fault ??= await signStageFaultRecord({ signer, reservationId, attemptId: requestId, routeHash, partitionIndex: 0, now });
      return structuredClone(held.fault);
    },
    /** Keeps the requester's acknowledgment of this provider's closing receipt; false when it is not one. */
    async acknowledged(acknowledgment) {
      const signed = await verifyOutputAcknowledgment(acknowledgment, { publicJwk: settlement.charge.publicJwk });
      const closing = held.receipt?.output;
      if (!signed.ok || !closing || signed.body.reservationId !== reservationId || signed.body.attemptId !== requestId
        || signed.body.routeHash !== routeHash || signed.body.requesterId !== consumer || signed.body.count !== closing.count
        || signed.body.chain !== closing.chain) return false;
      held.acknowledged = structuredClone(acknowledgment);
      return true;
    },
    /** Every record this provider holds of the attempt. */
    records: () => structuredClone([settlement.terms, settlement.charge, acceptance, held.receipt, held.fault, held.acknowledged]
      .filter((record, index, all) => record && all.findIndex(other => other?.signature === record.signature) === index))
  });
}

/** The schemas an exported record set may contain, for a reader that sorts them. */
export const MESH_OPERATION_SETTLEMENT_RECORD_SCHEMAS = Object.freeze([SETTLEMENT_TERMS_SCHEMA, OUTPUT_ACKNOWLEDGMENT_SCHEMA,
  SETTLEMENT_ACCEPTANCE_SCHEMA, STAGE_RECEIPT_SCHEMA, SETTLEMENT_FAULT_SCHEMA, SETTLEMENT_STOP_SCHEMA]);
