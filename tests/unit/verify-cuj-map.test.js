import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { selectCujSpecsForPaths, validateCujMap } from '../../scripts/verify-cuj-map.mjs';

const tempRoots = [];

function createFixtureRoot(cujSpecs) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'reploid-cuj-map-'));
  tempRoots.push(root);
  mkdirSync(path.join(root, 'tests/e2e'), { recursive: true });
  mkdirSync(path.join(root, 'docs/status'), { recursive: true });
  writeFileSync(
    path.join(root, 'docs/status/playwright-cuj-map.json'),
    JSON.stringify({ schema: 'reploid/playwright-cuj-map/v1', cujSpecs }, null, 2)
  );
  writeFileSync(path.join(root, 'docs/status/zero-critical-user-journeys.json'), JSON.stringify({ journeys: [] }));
  writeFileSync(path.join(root, 'docs/status/x-critical-user-journeys.json'), JSON.stringify({ journeys: [] }));
  writeFileSync(path.join(root, 'docs/status/surface-claim-index.json'), JSON.stringify({ entries: [] }));
  writeFileSync(
    path.join(root, 'tests/playwright.ui.config.js'),
    `export default { testMatch: ['cuj-01-first-visit.spec.js'] };`
  );
  return root;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop(), { recursive: true, force: true });
  }
});

describe('verify-cuj-map', () => {
  it('validates the live repository 1:1 CUJ mapping', () => {
    expect(validateCujMap()).toEqual([]);
  });

  it('rejects unmapped specs in tests/e2e and missing mapped files', () => {
    const root = createFixtureRoot([
      {
        id: 'CUJ-01',
        spec: 'tests/e2e/cuj-01-first-visit.spec.js',
        title: 'First visit',
        ui: true,
        covers: ['FIRST-01'],
      },
      {
        id: 'CUJ-02',
        spec: 'tests/e2e/cuj-02-missing.spec.js',
        title: 'Missing',
        ui: false,
        covers: ['REQ-01'],
      },
    ]);
    writeFileSync(path.join(root, 'tests/e2e/cuj-01-first-visit.spec.js'), '');
    writeFileSync(path.join(root, 'tests/e2e/rogue-extra.spec.js'), '');

    const errors = validateCujMap(root);
    expect(errors).toContain('Unmapped spec in tests/e2e: tests/e2e/rogue-extra.spec.js');
    expect(errors).toContain('Missing mapped spec on disk: tests/e2e/cuj-02-missing.spec.js');
  });

  it('rejects stale non-CUJ testPaths in journey registries', () => {
    const root = createFixtureRoot([
      {
        id: 'CUJ-01',
        spec: 'tests/e2e/cuj-01-first-visit.spec.js',
        title: 'First visit',
        ui: true,
        covers: ['FIRST-01'],
      },
    ]);
    writeFileSync(path.join(root, 'tests/e2e/cuj-01-first-visit.spec.js'), '');
    writeFileSync(
      path.join(root, 'docs/status/zero-critical-user-journeys.json'),
      JSON.stringify({ journeys: [{ testPaths: ['tests/e2e/boot.spec.js'] }] })
    );

    const errors = validateCujMap(root);
    expect(errors).toContain(
      'Non-CUJ spec reference in docs/status/zero-critical-user-journeys.json: tests/e2e/boot.spec.js'
    );
  });

  it('rejects stale testMatch entries in Playwright config files', () => {
    const root = createFixtureRoot([
      {
        id: 'CUJ-01',
        spec: 'tests/e2e/cuj-01-first-visit.spec.js',
        title: 'First visit',
        ui: true,
        covers: ['FIRST-01'],
      },
    ]);
    writeFileSync(path.join(root, 'tests/e2e/cuj-01-first-visit.spec.js'), '');
    writeFileSync(
      path.join(root, 'tests/first-visitor.playwright.config.js'),
      `export default { testMatch: 'first-visitor.spec.js' };`
    );

    const errors = validateCujMap(root);
    expect(errors).toContain(
      'Non-CUJ spec reference in tests/first-visitor.playwright.config.js: tests/e2e/first-visitor.spec.js'
    );
  });

  it('selects targeted UI CUJs for bounded files, skips docs/unit-only, and fails open on shared/unknown files', () => {
    expect(selectCujSpecsForPaths(['tests/e2e/cuj-02-ask-and-models.spec.js'])).toMatchObject({
      scope: 'targeted',
      specs: ['cuj-02-ask-and-models.spec.js'],
      env: 'REPLOID_UI_E2E_SPECS=cuj-02-ask-and-models.spec.js',
    });

    expect(
      selectCujSpecsForPaths([
        'apps/poolday/host/send-intents.js',
        'apps/poolday-ui/src/features/contribute/ContributeView.ts',
        'apps/poolday/host/fleet-account.js',
      ])
    ).toMatchObject({
      scope: 'targeted',
      specs: [
        'cuj-02-ask-and-models.spec.js',
        'cuj-04-contribute.spec.js',
        'cuj-07-credits-and-settlement.spec.js',
      ],
    });

    expect(
      selectCujSpecsForPaths([
        'README.md',
        'docs/status/zero-critical-user-journeys.json',
        'tests/unit/verify-cuj-map.test.js',
        'experiments/edgar-reconcile-screen/index.html',
      ])
    ).toMatchObject({
      scope: 'none',
      specs: [],
      env: '',
    });

    expect(selectCujSpecsForPaths(['apps/poolday/host/chat-session.js'])).toMatchObject({
      scope: 'full',
      specs: [
        'cuj-01-first-visit-and-mesh.spec.js',
        'cuj-02-ask-and-models.spec.js',
        'cuj-03-recovery-and-history.spec.js',
        'cuj-04-contribute.spec.js',
        'cuj-07-credits-and-settlement.spec.js',
        'cuj-09-durable-jobs-handoff.spec.js',
      ],
    });

    expect(selectCujSpecsForPaths(['some/unclassified/runtime-file.js'])).toMatchObject({
      scope: 'full',
      specs: [
        'cuj-01-first-visit-and-mesh.spec.js',
        'cuj-02-ask-and-models.spec.js',
        'cuj-03-recovery-and-history.spec.js',
        'cuj-04-contribute.spec.js',
        'cuj-07-credits-and-settlement.spec.js',
        'cuj-09-durable-jobs-handoff.spec.js',
      ],
    });
  });
});

describe('catalogue references from the spec map and the public-page runner', async () => {
  const { checkJourneyReference } = await import('../../scripts/verify-cuj-map.mjs');
  const { loadJourneyCatalogue } = await import('../../scripts/verify-reploid-critical-user-journeys.js');
  const catalogue = await loadJourneyCatalogue();

  it('accepts the repository map and runner as they stand', () => {
    expect(validateCujMap()).toEqual([]);
  });

  it('accepts current IDs and criteria, and rejects retired, unknown, checklist and out-of-range references', () => {
    expect(checkJourneyReference('REQ-01', catalogue, 'x')).toEqual([]);
    expect(checkJourneyReference('REQ-01#7', catalogue, 'x')).toEqual([]);
    expect(checkJourneyReference('CHAT-02', catalogue, 'x')).toEqual(['x cites retired CHAT-02; cite REQ-01']);
    expect(checkJourneyReference('CHAT-99', catalogue, 'x')).toEqual(['x cites unknown journey CHAT-99']);
    expect(checkJourneyReference('FIRST-02', catalogue, 'x')).toEqual(['x cites the release checklist item FIRST-02; cite the journeys it covers']);
    expect(checkJourneyReference('REQ-01#99', catalogue, 'x')[0]).toMatch(/criterion 99, but REQ-01 has \d+ criteria/);
  });
});

describe('catalogue coverage gate', () => {
  it('requires every journey to be covered by a spec or listed as uncovered with a reason', async () => {
    const { copyFileSync, readFileSync } = await import('node:fs');
    const root = createFixtureRoot([
      { id: 'CUJ-01', spec: 'tests/e2e/cuj-01-first-visit.spec.js', title: 'First visit', ui: true, covers: ['REQ-01', 'CHAT-02'] },
    ]);
    writeFileSync(path.join(root, 'tests/e2e/cuj-01-first-visit.spec.js'), '');
    copyFileSync(path.resolve('docs/critical-user-journeys.json'), path.join(root, 'docs/critical-user-journeys.json'));
    const mapPath = path.join(root, 'docs/status/playwright-cuj-map.json');
    const map = JSON.parse(readFileSync(mapPath, 'utf8'));
    writeFileSync(mapPath, JSON.stringify({ ...map, uncovered: [{ id: 'REQ-02' }, { id: 'REQ-01', reason: 'listed twice' }] }));
    const errors = validateCujMap(root);
    expect(errors).toContain('CUJ-01 covers cites retired CHAT-02; cite REQ-01');
    expect(errors).toContain('uncovered[0] requires a reason');
    expect(errors).toContain('uncovered[1] REQ-01 is covered by a spec; remove it from uncovered');
    expect(errors).toContain('REQ-03 is covered by no spec; map it or list it in uncovered with a reason');
    expect(errors.some(error => error.startsWith('FIRST-'))).toBe(false);
  });
});
