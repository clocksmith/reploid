import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { validateCujMap } from '../../scripts/verify-cuj-map.mjs';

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
        covers: ['CHAT-01'],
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
});
