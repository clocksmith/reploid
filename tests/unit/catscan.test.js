import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  PROJECT_ROOT,
  catscanChainForPath,
  loadCatscans,
  renderComponentIndex,
  validateCatscanRepository
} from '../../scripts/verify-catscan.js';

const validCharter = ({ component, parent = 'none', evidence = 'evidence.test.js' }) => `# CATSCAN: ${component}

Parent: ${parent}

## Target

Produce one bounded observable outcome.

## Authority
- Owns its declared state.
- Does not own adjacent policy.

## Scope
- Includes the fixture component.

## Contracts
Inputs:
- Declared input.

Outputs:
- Declared output.

## Invariants
- Evidence and claims remain distinct.

## Acceptance
- The bounded outcome is observable.
- Evidence: [focused test](${evidence}).

## Non-goals
- Adjacent policy.

## Freedom
Any mechanism is permitted if it preserves these boundaries and passes the acceptance evidence.
`;

describe('CATSCAN component charters', () => {
  it('validates the repository charter graph and generated index', async () => {
    const { charters, errors } = await validateCatscanRepository();

    expect(errors).toEqual([]);
    expect(charters.length).toBeGreaterThanOrEqual(20);
    expect(charters.map((charter) => charter.component)).toEqual(expect.arrayContaining([
      'Reploid',
      'Reploid Product Projections',
      'Poolday Evidence Runtime',
      'X Operator Workbench',
      'Compact X/Zero Interface'
    ]));
  });

  it('rebases charter Target links so they resolve from the generated index', () => {
    const root = path.join(os.tmpdir(), 'reploid-catscan-links');
    const charter = (filePath, target) => ({ filePath: path.join(root, filePath), component: filePath,
      fields: { Parent: 'none', Target: target } });
    const index = renderComponentIndex([
      charter('CATSCAN.md', 'See [the spec](docs/product-specification.md#scope) and [site](https://example.org).'),
      charter('self/ui/CATSCAN.md', 'Follow [the view](view.js) and [this](#local).')
    ], { root });

    expect(index).toContain('[the spec](product-specification.md#scope)');
    expect(index).toContain('[site](https://example.org)');
    expect(index).toContain('[the view](../self/ui/view.js)');
    expect(index).toContain('[this](#local)');
  });

  it('resolves the complete root-to-file charter chain in order', async () => {
    const charters = await loadCatscans();
    const chain = catscanChainForPath('apps/poolday/ui/pool-home/view.js', charters)
      .map((charter) => path.relative(PROJECT_ROOT, charter.filePath).split(path.sep).join('/'));

    expect(chain).toEqual([
      'CATSCAN.md',
      'apps/poolday/CATSCAN.md',
      'apps/poolday/ui/pool-home/CATSCAN.md'
    ]);
  });

  it('rejects duplicate identifiers, incomplete fields, bad parents, and missing links', async () => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-'));
    try {
      await fs.writeFile(path.join(fixtureRoot, 'evidence.test.js'), 'export {}\n');
      await fs.writeFile(path.join(fixtureRoot, 'CATSCAN.md'), validCharter({ component: 'Fixture Root' }));
      await fs.mkdir(path.join(fixtureRoot, 'child'));
      const invalidChild = validCharter({
        component: 'Fixture Root',
        parent: '[Missing](../missing/CATSCAN.md)',
        evidence: 'missing-evidence.test.js'
      }).replace(/## Invariants\n- Evidence and claims remain distinct\.\n\n/, '');
      await fs.writeFile(path.join(fixtureRoot, 'child', 'CATSCAN.md'), invalidChild);
      await fs.writeFile(path.join(fixtureRoot, 'AGENTS.md'), '[Owner](child/CATSCAN.md) [Gone](gone/CATSCAN.md#target) [Web](https://example.com)\n');

      const { errors } = await validateCatscanRepository({
        root: fixtureRoot,
        checkIndex: false
      });

      expect(errors).toEqual(expect.arrayContaining([
        'child/CATSCAN.md: component identifier duplicates CATSCAN.md',
        'child/CATSCAN.md: missing Invariants field',
        'child/CATSCAN.md: Parent must reference CATSCAN.md',
        'child/CATSCAN.md: local link is missing: ../missing/CATSCAN.md',
        'child/CATSCAN.md: local link is missing: missing-evidence.test.js',
        'AGENTS.md: local link is missing: gone/CATSCAN.md#target'
      ]));
      expect(errors.filter((error) => error.startsWith('AGENTS.md'))).toHaveLength(1);
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('allows charters over 250 words when structural, owner, contract, and evidence checks pass', async () => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-long-'));
    try {
      await fs.writeFile(path.join(fixtureRoot, 'evidence.test.js'), 'export {}\n');
      const longDetails = Array.from({ length: 280 }, (_, idx) => `detail${idx}`).join(' ');
      const longCharter = validCharter({ component: 'Long Valid Root' })
        .replace('Produce one bounded observable outcome.', `Produce one bounded observable outcome. ${longDetails}`);
      await fs.writeFile(path.join(fixtureRoot, 'CATSCAN.md'), longCharter);
      const { errors } = await validateCatscanRepository({ root: fixtureRoot, checkIndex: false });
      expect(errors).toEqual([]);
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true });
    }
  });

  it.each(['file', 'directory'])('keeps a nested Git %s boundary separate from ordinary hidden components', async (gitKind) => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-boundary-'));
    try {
      await fs.mkdir(path.join(fixtureRoot, '.git'));
      // Packaging and deployment snapshots are not repository implementation owners.
      for (const directory of ['.tmp', '.deployment-checkouts']) {
        await fs.mkdir(path.join(fixtureRoot, directory));
        await fs.writeFile(path.join(fixtureRoot, directory, 'CATSCAN.md'), 'incomplete copied charter');
      }
      await fs.writeFile(path.join(fixtureRoot, 'evidence.test.js'), 'export {}\n');
      await fs.writeFile(path.join(fixtureRoot, 'CATSCAN.md'), validCharter({ component: 'Fixture Root' }));
      const nested = path.join(fixtureRoot, '.checkouts', 'candidate');
      await fs.mkdir(nested, { recursive: true });
      if (gitKind === 'file') {
        await fs.writeFile(path.join(nested, '.git'), 'gitdir: /tmp/fixture-worktree-metadata\n');
      } else {
        await fs.mkdir(path.join(nested, '.git'));
      }
      await fs.writeFile(path.join(nested, 'CATSCAN.md'), validCharter({ component: 'Fixture Root' }));
      await fs.writeFile(path.join(nested, 'evidence.test.js'), 'export {}\n');
      const hidden = path.join(fixtureRoot, '.component');
      await fs.mkdir(hidden);
      await fs.writeFile(path.join(hidden, 'CATSCAN.md'), validCharter({
        component: 'Hidden Component',
        parent: '[Root](../CATSCAN.md)',
        evidence: '../evidence.test.js'
      }));

      const result = await validateCatscanRepository({ root: fixtureRoot, checkIndex: false });
      expect(result.errors).toEqual([]);
      expect(result.charters.map((charter) => charter.component).sort()).toEqual(['Fixture Root', 'Hidden Component']);

      // The nested checkout remains independently valid when selected as the root.
      const nestedResult = await validateCatscanRepository({ root: nested, checkIndex: false });
      expect(nestedResult.errors).toEqual([]);
      expect(nestedResult.charters).toHaveLength(1);

      // Discovery must still report invalid charters in ordinary hidden directories.
      await fs.writeFile(path.join(hidden, 'CATSCAN.md'), '# CATSCAN: Broken\n');
      const invalid = await validateCatscanRepository({ root: fixtureRoot, checkIndex: false });
      expect(invalid.errors).toContain('.component/CATSCAN.md: missing Target field');
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true });
    }
  });
});

it('ignores root output snapshots while retaining ordinary source charters', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-output-'));
  try {
    await fs.writeFile(path.join(root, 'CATSCAN.md'), validCharter({ component: 'Root' }));
    await fs.mkdir(path.join(root, 'output', 'source'), { recursive: true });
    await fs.writeFile(path.join(root, 'output', 'source', 'CATSCAN.md'), 'malformed copied charter');
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(path.join(root, 'src', 'CATSCAN.md'), validCharter({ component: 'Child', parent: '[Root](../CATSCAN.md)' }));
    const charters = await loadCatscans(root);
    expect(charters.map(c => c.component)).toEqual(['Root', 'Child']);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

it('rejects broken markdown section anchors and missing plain-text test paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-links-check-'));
  try {
    await fs.writeFile(path.join(root, 'evidence.test.js'), 'export {}\n');
    await fs.writeFile(path.join(root, 'guide.md'), '# Guide\n\n## Real Section\n');
    const badCharter = validCharter({ component: 'Root' })
      .replace('Produce one bounded observable outcome.', 'See [guide](guide.md#missing-section) and tests/unit/does-not-exist.test.js.');
    await fs.writeFile(path.join(root, 'CATSCAN.md'), badCharter);
    const { errors } = await validateCatscanRepository({ root, checkIndex: false });
    expect(errors).toContain('CATSCAN.md: broken section anchor: guide.md#missing-section');
    expect(errors).toContain('CATSCAN.md: test path is missing: tests/unit/does-not-exist.test.js');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
