export const ROUTE_COST_POLICY_SCHEMA: 'reploid.route-cost-policy/v1';
/** Every member is required; see mesh/partitions/partition-route-ranking.js for the cost model. Amounts are in `unit`. */
export interface RouteCostPolicy {
  schema: 'reploid.route-cost-policy/v1';
  /** Version identity recorded with every decision. */
  id: string;
  unit: string;
  /** Totals equal within this many units tie and fall back to participant ids. */
  resolution: number;
  prices: { latencyPerMs: number; queueingPerMs: number; transferPerMs: number; preparationPerMs: number;
    refundPerFailure: number; retryPerFailure: number };
  /** Declared priors for unmeasured or stale (older than maxObservationAgeMs) measurements. */
  unknown: { prefillMsPerToken: number; decodeMsPerToken: number; transferMsPerToken: number; openingMs: number;
    maxObservationAgeMs: number };
  /** Prior pseudo-counts for stage admission refusals and route execution failures. */
  readiness: { priorAttempts: number; priorRefusals: number };
  failure: { priorAttempts: number; priorFailures: number };
  reserve: { spareSlots: number; perMissingSlot: number };
}
export function validateRouteCostPolicy(policy: unknown): Readonly<RouteCostPolicy>;
