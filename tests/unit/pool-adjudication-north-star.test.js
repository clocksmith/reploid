import { describe, expect, it } from 'vitest';

import {
  ADJUDICATION_INDEPENDENCE_DIMENSIONS,
  ADJUDICATION_NORTH_STAR_OBJECTIVE,
  ADJUDICATION_NORTH_STAR_POLICY_VERSION,
  ADJUDICATION_OPERATIONAL_METRICS
} from '../../apps/poolday/pool/adjudication-north-star.js';

describe('Adjudication North-Star policy', () => {
  it('declares the North-Star adjudication policy dimensions', () => {
    expect(ADJUDICATION_NORTH_STAR_POLICY_VERSION).toBe('poolday.adjudication_north_star_policy/v1');
    expect(ADJUDICATION_NORTH_STAR_OBJECTIVE).toBe(
      'median_normalized_cost_to_predeclared_independently_replicated_conclusion_relative_to_baseline'
    );
    expect(ADJUDICATION_OPERATIONAL_METRICS).toContain('peers');
    expect(ADJUDICATION_OPERATIONAL_METRICS).toContain('total_compute');
    expect(ADJUDICATION_INDEPENDENCE_DIMENSIONS).toContain('reviewer_identity');
  });
});
