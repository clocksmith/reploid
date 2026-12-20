/** The prices and declared priors a host ranks the split routes of one model by. mesh/partitions/partition-route-ranking.js
 * holds the cost model that reads them; checking a policy loads no ranking code. */
export const ROUTE_COST_POLICY_SCHEMA = 'reploid.route-cost-policy/v1';
const POLICY_GROUPS = Object.freeze({
  prices: ['latencyPerMs', 'queueingPerMs', 'transferPerMs', 'preparationPerMs', 'refundPerFailure', 'retryPerFailure'],
  unknown: ['prefillMsPerToken', 'decodeMsPerToken', 'transferMsPerToken', 'openingMs', 'maxObservationAgeMs'],
  readiness: ['priorAttempts', 'priorRefusals'],
  failure: ['priorAttempts', 'priorFailures'],
  reserve: ['spareSlots', 'perMissingSlot']
});
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const exact = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };

/** Validates one complete cost policy and returns a frozen copy; a missing or unknown member fails. */
export function validateRouteCostPolicy(policy) {
  const fail = path => { throw new Error('Explicit route cost policy required: ' + path); };
  if (!exact(policy, ['schema', 'id', 'unit', 'resolution', ...Object.keys(POLICY_GROUPS)])) fail('members');
  if (policy.schema !== ROUTE_COST_POLICY_SCHEMA) fail('schema');
  for (const key of ['id', 'unit']) if (typeof policy[key] !== 'string' || !policy[key].length || policy[key].length > 128) fail(key);
  if (!finite(policy.resolution) || policy.resolution <= 0) fail('resolution');
  for (const [group, keys] of Object.entries(POLICY_GROUPS)) {
    if (!exact(policy[group], keys)) fail(group);
    for (const key of keys) if (!finite(policy[group][key])) fail(group + '.' + key);
  }
  const { unknown, readiness, failure, reserve } = policy;
  // Unmeasured computation is never free; transfer and opening priors may be zero only by declaration.
  if (unknown.prefillMsPerToken <= 0) fail('unknown.prefillMsPerToken');
  if (unknown.decodeMsPerToken <= 0) fail('unknown.decodeMsPerToken');
  if (!Number.isSafeInteger(unknown.maxObservationAgeMs) || unknown.maxObservationAgeMs <= 0) fail('unknown.maxObservationAgeMs');
  if (readiness.priorAttempts <= 0 || readiness.priorRefusals >= readiness.priorAttempts) fail('readiness');
  if (failure.priorAttempts <= 0 || failure.priorFailures >= failure.priorAttempts) fail('failure');
  if (!count(reserve.spareSlots)) fail('reserve.spareSlots');
  return freeze(structuredClone(policy));
}
