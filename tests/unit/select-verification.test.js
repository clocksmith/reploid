import { describe, it, expect } from 'vitest';
import { selectVerification } from '../../scripts/select-verification.mjs';

describe('selectVerification (shadow mode)', () => {
  it('selects only the touched CUJ spec while retaining static/unit gates', () => {
    const res = selectVerification({ files: ['tests/e2e/cuj-02-ask-and-models.spec.js'] });
    expect(res.mode).toBe('shadow');
    expect(res.fallbackToAll).toBe(false);
    expect(res.alwaysRun).toEqual(['verify:cuj-map', 'verify:poolday-ui', 'test:poolday-ui']);
    expect(res.wouldRun).toEqual(['tests/e2e/cuj-02-ask-and-models.spec.js']);
    expect(res.wouldSkip).toHaveLength(7);
  });

  it('skips E2E specs for docs-only edits while keeping alwaysRun gates', () => {
    const res = selectVerification({ files: ['docs/architecture.md'] });
    expect(res.fallbackToAll).toBe(false);
    expect(res.wouldRun).toEqual([]);
    expect(res.wouldSkip).toHaveLength(8);
  });

  it('selects all UI specs when conversation-controller changes', () => {
    const res = selectVerification({ files: ['apps/poolday/host/decisions/conversation-controller.js'] });
    expect(res.fallbackToAll).toBe(false);
    expect(res.wouldRun).toContain('tests/e2e/cuj-02-ask-and-models.spec.js');
    expect(res.wouldSkip).toContain('tests/e2e/cuj-05-multi-peer-and-split.spec.js');
  });

  it('falls back conservatively to all CUJ specs on shared or unknown changes', () => {
    const res = selectVerification({ files: ['shared/config/doppler-local-models.js'] });
    expect(res.fallbackToAll).toBe(true);
    expect(res.wouldSkip).toEqual([]);
    expect(res.wouldRun).toHaveLength(8);
  });
});
