import { describe, expect, it } from 'vitest';
import { compare, testsIn } from '../../scripts/check-ui-baseline.mjs';

const report = { suites: [{ title: 'cuj-01.spec.js', file: 'cuj-01.spec.js', specs: [], suites: [{ title: '@ui nav', specs: [
  { title: 'opens', file: 'cuj-01.spec.js', tests: [{ status: 'expected' }] },
  { title: 'drawer', file: 'cuj-01.spec.js', tests: [{ status: 'unexpected' }] },
  { title: 'menu', file: 'cuj-01.spec.js', tests: [{ status: 'unexpected' }] },
] }] }] };

describe('UI known-failure list', () => {
  it('names tests by file and title path', () => {
    expect(testsIn(report).map(t => t.id)).toEqual(['cuj-01.spec.js › @ui nav › opens', 'cuj-01.spec.js › @ui nav › drawer', 'cuj-01.spec.js › @ui nav › menu']);
  });
  it('fails only on failures missing from the list and reports fixed ones', () => {
    const result = compare(testsIn(report), ['cuj-01.spec.js › @ui nav › drawer', 'cuj-01.spec.js › @ui nav › opens', 'gone › x']);
    expect(result).toEqual({ newFailures: ['cuj-01.spec.js › @ui nav › menu'], stillFailing: ['cuj-01.spec.js › @ui nav › drawer'],
      nowPassing: ['cuj-01.spec.js › @ui nav › opens'], notRun: ['gone › x'] });
  });
});
