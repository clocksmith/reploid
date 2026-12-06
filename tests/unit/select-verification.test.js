import { describe, it, expect } from 'vitest';
import { buildVerificationPlan, selectVerification } from '../../scripts/select-verification.mjs';
import { buildCommandsForPlan } from '../../scripts/run-selected-verification.mjs';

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

describe('buildVerificationPlan and command builder', () => {
  it('skips Vitest and E2E for docs-only edits while keeping alwaysRun gates', () => {
    const plan = buildVerificationPlan({ files: ['docs/architecture.md'] });
    expect(plan).toMatchObject({ mode: 'fast', fallbackToAll: false, unitMode: 'none', unitFiles: [], runHeavy: false, e2eSpecs: [] });
    expect(buildCommandsForPlan(plan, { e2e: true })).toEqual([
      ['npm', 'run', 'verify:cuj-map'],
      ['npm', 'run', 'verify:poolday-ui'],
      ['npm', 'run', 'test:poolday-ui'],
    ]);
  });

  it('targets a directly edited unit test without running UI E2E', () => {
    const plan = buildVerificationPlan({ files: ['tests/unit/browser-search.test.js'] });
    expect(plan).toMatchObject({
      mode: 'fast',
      fallbackToAll: false,
      unitMode: 'targeted',
      unitFiles: ['tests/unit/browser-search.test.js'],
      e2eSpecs: [],
    });
  });

  it('targets extension unit tests for extensions/web-search changes', () => {
    const plan = buildVerificationPlan({ files: ['extensions/web-search/background.js'] });
    expect(plan).toMatchObject({
      mode: 'fast',
      fallbackToAll: false,
      unitMode: 'targeted',
      unitFiles: ['tests/unit/browser-search.test.js'],
      e2eSpecs: [],
    });
  });

  it('targets narrow UI unit tests and CUJ-02 for send-intents edits', () => {
    const plan = buildVerificationPlan({ files: ['apps/poolday/host/send-intents.js'] });
    expect(plan).toMatchObject({
      mode: 'fast',
      fallbackToAll: false,
      unitMode: 'targeted',
      unitFiles: ['tests/unit/send-intent.test.js'],
      e2eSpecs: ['tests/e2e/cuj-02-ask-and-models.spec.js'],
    });
    expect(buildCommandsForPlan(plan, { e2e: true })).toContainEqual([
      'npx', 'playwright', 'test', '--config', 'tests/playwright.ui.config.js', 'tests/e2e/cuj-02-ask-and-models.spec.js',
    ]);
  });

  it('falls back to full unit and all UI E2E specs on shared or unknown changes', () => {
    const plan = buildVerificationPlan({ files: ['shared/config/doppler-local-models.js'] });
    expect(plan.mode).toBe('full');
    expect(plan.fallbackToAll).toBe(true);
    expect(plan.unitMode).toBe('all');
    expect(plan.runHeavy).toBe(false);
    expect(plan.e2eSpecs).toHaveLength(5);
  });

  it('enables heavy checks when full verification is requested', () => {
    const plan = buildVerificationPlan({ files: ['docs/architecture.md'], full: true });
    expect(plan).toMatchObject({ mode: 'full', fallbackToAll: true, unitMode: 'all', runHeavy: true });
    expect(plan.e2eSpecs).toHaveLength(5);
  });
});
