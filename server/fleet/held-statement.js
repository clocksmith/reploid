/**
 * What a native host takes as its ledger's word on a reservation: the coordinator's signed settlement statement
 * (settlement-statement.js), verified when it arrives and each time it is read back from the host's disk.
 */
import { normalizeParticipantPublicKey } from '../../shared/vendor/reploid/artifacts/participant-proofs.js';
import { readPublicCoordinatorKey } from './coordinator-key.js';
import { verifySettlementStatement } from './settlement-statement.js';
import { SETTLEMENT_TERMS_SCHEMA, termsDigest, verifySettlementTerms } from './settlement-terms.js';

/** `verifySettlementStatement`'s problems as the stable codes a host reports. */
const DAMAGE_CODES = Object.freeze({ statement_malformed: 'statement-malformed', encoding_not_canonical: 'statement-encoding-not-canonical',
  signer_key_mismatch: 'statement-key-mismatch', signature_invalid: 'statement-signature-invalid' });
/** A statement that may be sound but is not by a ledger key this host knows. */
const NOT_THE_LEDGER = Object.freeze(['coordinator-key-not-pinned', 'statement-other-coordinator']);

/** The host's `ledgerCoordinatorKey` setting: its ledger's published coordinator key, or null when the owner pinned none. */
export async function readPinnedCoordinatorKey(value) {
  if (value === undefined) return null;
  try { return await readPublicCoordinatorKey(value); }
  catch (error) { throw Error(`ledgerCoordinatorKey: ${error.message}`); }
}

/** Whether one of these signed records is the requester's terms, verified, that the statement names. */
async function namesHeldTerms(body, records) {
  for (const record of records) {
    if (record?.schema !== SETTLEMENT_TERMS_SCHEMA || record.reservationId !== body.reservationId) continue;
    const terms = await verifySettlementTerms(record);
    if (terms.ok && terms.body.requesterId === body.requesterId && terms.body.attemptId === body.attemptId
      && await termsDigest(terms.body) === body.termsDigest) return true;
  }
  return false;
}

/**
 * Why a host does not take `statement` as its ledger's word on reservation `reservationId`, or `null` when it does:
 * the signature holds, it names this reservation and terms among the host's signed `records`, and its key is the
 * ledger key the host pinned (`coordinatorKey`). Without a pinned key no statement is taken: one carries its own key,
 * so verifying it alone shows only that somebody signed it.
 *
 * It does not compare the amounts with a replay. A statement the ledger really signed for this trade is kept whatever
 * it says: a wrong amount in it is the ledger's own signed contradiction, for an outside verifier to show.
 */
export async function heldStatementProblem(statement, { reservationId, records, coordinatorKey = null }) {
  const checked = await verifySettlementStatement(statement);
  if (!checked.ok) return DAMAGE_CODES[checked.problem];
  if (checked.body.reservationId !== reservationId) return 'statement-other-reservation';
  if (!await namesHeldTerms(checked.body, records)) return 'statement-other-records';
  if (!coordinatorKey) return 'coordinator-key-not-pinned';
  const signed = normalizeParticipantPublicKey(statement.publicJwk), pinned = normalizeParticipantPublicKey(coordinatorKey.publicJwk);
  return checked.body.coordinatorId === coordinatorKey.coordinatorId && Object.keys(signed).every(member => signed[member] === pinned[member])
    ? null : 'statement-other-coordinator';
}

/** Why the ledger handed over no statement. */
const refusalOf = error => error.statementRefusal ?? (/Unknown fleet operation/.test(error.message) ? 'ledger-predates-statements' : 'ledger-unreachable');

/**
 * The statement a host exports for one reservation, as `{ statement, statementProblem }`: the `kept` one when it still
 * verifies, else the one `issue()` asks the ledger for (null when it cannot be asked), verified and then handed to
 * `keep(statement, replaced)`. `replaced` is a kept statement that is bad in itself; one that is only by a key this
 * host does not know stays where it is. `problemOf` is `heldStatementProblem` for this reservation.
 */
export async function takeSettlementStatement({ kept, problemOf, issue, keep }) {
  const keptProblem = kept ? await problemOf(kept) : null;
  if (kept && !keptProblem) return { statement: kept, statementProblem: null };
  if (!issue) return { statement: null, statementProblem: keptProblem };
  let issued;
  try { issued = await issue(); }
  catch (error) { return { statement: null, statementProblem: keptProblem ?? refusalOf(error) }; }
  const problem = await problemOf(issued);
  if (problem) return { statement: null, statementProblem: problem };
  await keep(issued, keptProblem && !NOT_THE_LEDGER.includes(keptProblem) ? kept : null);
  return { statement: issued, statementProblem: null };
}
