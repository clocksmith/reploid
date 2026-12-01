/** Output tokens observed in this browser, or reported by a single remote computer. */
const count = value => Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : 'Not reported';
export const recordedOutputTokenText = value => value && value.available !== false
  ? count(value.outputTokens) + (value.unmeasured ? ' + unmeasured' : '') : 'Not recorded';

export function localOutputTokenUsage(usage) {
  return { provided: recordedOutputTokenText(usage?.supplied), consumed: recordedOutputTokenText(usage?.consumed) };
}

export function reportedOutputTokenUsage(contribution) {
  return { provided: count(contribution?.providedOutputTokens), consumed: count(contribution?.consumedOutputTokens) };
}
