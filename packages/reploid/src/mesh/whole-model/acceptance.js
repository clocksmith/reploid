/**
 * What a requester does with a whole-model answer it accepts, the same for an answer delivered to its request and for one
 * read back through recovery. The caller has already checked the answer and its receipt, in its own words; from here on
 * the order is fixed, because it decides what is charged: the countersignature first, held unsent, then the charge's
 * acknowledgment and the one frame that carries both in a single step.
 */

/**
 * Removes from a provider's response, in place, the members only the requester's own verifier may attach to it: the
 * countersigned receipt, the roles read from it, and the requester's delivery record. Live and recovered answers alike.
 */
export function dropRequesterRecords(response) {
  for (const member of ['executionReceipt', 'operationRoles', 'delivery']) delete response?.[member];
  return response;
}

/**
 * Whether a receipt binds the settings of this request. A receipt for a request with settings is version 3 and signs this
 * requester's digest; one for a request without settings is never version 3 and never names a settings digest or a
 * constraint. `bound` is `{ settingsDigest, constraintIdentity }` as this requester expects them.
 */
export function receiptBindsRequest(receipt, response, settings, bound) {
  if (!settings) return Number(receipt.version) !== 3 && receipt.settingsDigest === undefined && receipt.constraintIdentity === undefined;
  return Number(receipt.version) === 3 && receipt.settingsDigest === bound.settingsDigest
    && (bound.constraintIdentity === null || receipt.constraintIdentity === bound.constraintIdentity)
    && (response?.constraintIdentity ?? null) === (receipt.constraintIdentity ?? null)
    && (settings.maxOutputTokens === null || receipt.outputTokens <= settings.maxOutputTokens);
}

/**
 * Countersigns `receipt` and sends it, with the acknowledgment of the provider's closing record when the request signed
 * settlement terms. A closing record that is missing, late or commits to anything else throws here and nothing leaves
 * this computer, so nothing is charged and the hold is released as for any answer the requester never acknowledged
 * (docs/settlement-replay.md, "Whole-model operations").
 *
 * `send(frame)` runs synchronously, at the moment the charge holds its acknowledgment, and only while `isCurrent()`. A
 * stop either came before it, and then nothing is sent or acknowledged, or comes after it, and then the answer has
 * already completed and the charge refuses the stop (settlement/charge.js).
 *
 * Resolves true once sent, or false when the request ended first: nothing was sent and no acknowledgment was kept.
 */
export async function deliverCountersigned({ receipt, closing, charge, countersign, isCurrent, send }) {
  const countersigned = await countersign(receipt);
  if (!isCurrent()) return false;
  // One step with no await in it: the receipt and the acknowledgment leave together.
  let delivered = false;
  const deliver = acknowledgment => {
    if (delivered) return true;
    if (!isCurrent()) return false;
    delivered = true;
    send({ receipt: countersigned, ...(acknowledgment ? { settlementAcknowledgment: acknowledgment } : {}) });
    return true;
  };
  if (!charge) return deliver(null);
  let acknowledgment;
  try {
    acknowledgment = await charge.acknowledge({ receipt: closing, units: receipt.outputTokens, outputDigest: receipt.outputDigest, send: deliver });
  } catch (error) {
    if (!isCurrent()) return false;
    throw error;
  }
  // A charge that keeps no send of its own has it sent here.
  return deliver(acknowledgment);
}
