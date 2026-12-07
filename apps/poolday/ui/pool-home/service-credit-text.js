/**
 * Plain-language service-credit wording for one answer and for an account's statement.
 * Presentation only: every number comes from the ledger's own outcome or journal entry,
 * and nothing here decides a charge. Credits are non-cash; no text implies cash value.
 */
const plural = (count, word) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
const credits = count => plural(count, 'credit');

/** What one answer's service-credit record means, as the person reading the answer needs it. */
export function serviceCreditOutcomeText(credit) {
  if (!credit || typeof credit !== 'object') return '';
  const status = credit.status;
  if (status === 'abandoned' || status === 'cancelled_queued') return 'Not sent · nothing charged';
  if (typeof credit.settledAt !== 'number') {
    return Number.isSafeInteger(credit.heldCredits) && credit.heldCredits > 0
      ? `Pending · ${credits(credit.heldCredits)} held until the computer reports back`
      : 'Pending · outcome not yet settled';
  }
  const charge = Number.isSafeInteger(credit.charge) ? credit.charge : 0;
  if (status === 'expired') return 'Hold released · the computer never reported back, nothing charged';
  if (status === 'cancelled') return `Stopped · ${charge ? `${credits(charge)} charged` : 'nothing charged'}`;
  if (status === 'failed') {
    return credit.reason === 'interrupted-stage-owner' ? 'A computer stopped mid-answer · nothing charged'
      : `Answer failed · ${charge ? `${credits(charge)} charged` : 'nothing charged'}`;
  }
  // A dispatched request that no computer admitted settles at zero without a status.
  if (charge === 0) return 'Nothing charged';
  const base = `${credits(charge)} charged${Number.isSafeInteger(credit.outputTokens) ? ` for ${plural(credit.outputTokens, 'output token')}` : ''}`;
  const authorFee = Number.isSafeInteger(credit.adapterFeeAmount) && credit.adapterFeeAmount > 0
    ? credit.adapterFeeAmount
    : (Array.isArray(credit.credits) ? credit.credits.find(row => row?.role === 'adapter-author')?.amount : 0);
  if (Number.isSafeInteger(authorFee) && authorFee > 0) {
    const contributorCharge = Math.max(0, charge - authorFee);
    return `${base} (includes ${credits(authorFee)} author fee + ${credits(contributorCharge)} contributor fee)`;
  }
  return base;
}

/** The paying account from a ledger snapshot: the owner account the requester's computer belongs to (shared by all of
 * that owner's computers), separate from the others. `ownId` is the requester's computer ID. */
export function creditAccounts(snapshot, ownId) {
  const rows = Array.isArray(snapshot?.accounts) ? snapshot.accounts : [];
  const own = rows.find(row => Array.isArray(row.computerIds) ? row.computerIds.includes(ownId) : row.id === ownId) ?? null;
  return { own, others: rows.filter(row => row !== own) };
}

export function accountText(row) {
  if (!row) return 'No account reported';
  const available = Number.isSafeInteger(row.available) ? row.available : row.balance - (row.held || 0);
  return `${credits(row.balance)}${row.held ? ` · ${credits(row.held)} held for unfinished answers` : ''}${available !== row.balance ? ` · ${credits(available)} available` : ''}`;
}

/**
 * Recent statement entries, newest first: what this account earned by serving and spent by asking,
 * plus holds that were released unclaimed. Model names come from the paired host's catalog when known.
 */
export function creditActivity(statement, { modelName = id => id, limit = 8 } = {}) {
  if (!statement || !Array.isArray(statement.entries)) return [];
  const rows = statement.entries.map(entry => {
    const outcome = entry.outcome || {}, model = modelName(entry.request?.model?.id) || 'a model';
    const tokens = Number.isSafeInteger(outcome.outputTokens) ? ` · ${plural(outcome.outputTokens, 'output token')}` : '';
    const label = entry.delta > 0 ? `Earned ${credits(entry.delta)} serving ${model}` : `Spent ${credits(-entry.delta)} asking ${model}`;
    return { at: entry.at, requestId: entry.requestId, delta: entry.delta, text: label + tokens };
  });
  for (const row of statement.expired || []) {
    rows.push({ at: row.outcome?.settledAt ?? row.request?.createdAt ?? 0, requestId: row.requestId, delta: 0,
      text: `Hold released unclaimed for ${modelName(row.request?.model?.id) || 'a model'} · nothing charged` });
  }
  return rows.sort((a, b) => b.at - a.at).slice(0, limit);
}

/** The quoted ceiling for a priced route, shown before Send. A free route, or one with no accepted terms, states nothing. */
export const creditCapText = model => {
  const maximum = model?.creditCap?.maximum, spendable = model?.creditCap?.spendable;
  if (!(Number.isSafeInteger(maximum) && maximum > 0)) return '';
  const fee = model?.creditCap?.adapterFee;
  const authorPart = fee && Number.isSafeInteger(fee.amount) && fee.amount > 0
    ? (() => {
        const authorName = model.creditCap.adapterPublisherName || fee.payee || fee.publisherId;
        const contributorMax = Math.max(0, maximum - fee.amount);
        return ` (includes ${fee.amount.toLocaleString()} author fee to ${authorName} and up to ${contributorMax.toLocaleString()} contributor fee)`;
      })()
    : '';
  const quote = `This answer costs at most ${maximum.toLocaleString()} service credit${maximum === 1 ? '' : 's'}${authorPart}.`;
  return Number.isSafeInteger(spendable) && spendable < maximum
    ? `${quote} Your account can cover ${Math.max(0, spendable).toLocaleString()} now, so this would be refused before anything is sent. Serving answers for others earns more.`
    : quote;
};
