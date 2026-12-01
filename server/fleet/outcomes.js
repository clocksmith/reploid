/**
 * The outcome words a ledger records for a settled request (credits.js, credit-recovery.js). A completed request has no
 * such word, or one that is not listed here.
 */

/** Settled without a completed answer. The words are stored in ledgers and in request outcomes; they do not change. */
export const UNFINISHED_OUTCOME_STATUSES = Object.freeze(['cancelled', 'failed', 'expired']);

/** Whether a settlement ended the request without completing it: cancelled, failed, or its hold expired. */
export const isUnfinishedOutcome = outcome => UNFINISHED_OUTCOME_STATUSES.includes(outcome?.status);

/** Whether a settlement is final and the request completed, so the ledger's output count is the acknowledged one. */
export const isCompletedOutcome = outcome => typeof outcome?.settledAt === 'number' && !isUnfinishedOutcome(outcome);
