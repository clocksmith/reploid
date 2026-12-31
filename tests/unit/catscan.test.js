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

const validCharter = ({ component, parent = 'none', evidence = 'evidence.test.js', omit }) => JSON.stringify({
  schema: 'deco.catscan/v1',
  title: component,
  sections: Object.entries({
    Parent: parent,
    Target: 'Produce one bounded observable outcome.',
    Authority: 'Owns its declared state.',
    Scope: 'Includes the fixture component.',
    Contracts: 'Inputs:\n- Declared input.\nOutputs:\n- Declared output.',
    Invariants: 'Evidence and claims remain distinct.',
    Acceptance: 'Evidence: [focused test](' + evidence + ').',
    'Non-goals': 'Adjacent policy.',
    Freedom: 'Any mechanism is permitted within these boundaries.'
  }).filter(([heading]) => heading !== omit).map(([heading, body]) => ({ heading, body, level: 2 }))
});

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
      charter('catscan.json', 'See [the spec](docs/product-specification.json#scope) and [site](https://example.org).'),
      charter('self/ui/catscan.json', 'Follow [the view](view.js) and [this](#local).')
    ], { root });

    expect(index).toContain('[the spec](product-specification.json#scope)');
    expect(index).toContain('[site](https://example.org)');
    expect(index).toContain('[the view](../self/ui/view.js)');
    expect(index).toContain('[this](#local)');
  });

  it('resolves the complete root-to-file charter chain in order', async () => {
    const charters = await loadCatscans();
    const chain = catscanChainForPath('apps/poolday/ui/pool-home/view.js', charters)
      .map((charter) => path.relative(PROJECT_ROOT, charter.filePath).split(path.sep).join('/'));

    expect(chain).toEqual([
      'catscan.json',
      'apps/poolday/catscan.json',
      'apps/poolday/ui/pool-home/catscan.json'
    ]);
  });

  it('rejects duplicate identifiers, incomplete fields, bad parents, and missing links', async () => {
    const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-'));
    try {
      await fs.writeFile(path.join(fixtureRoot, 'evidence.test.js'), 'export {}\n');
      await fs.writeFile(path.join(fixtureRoot, 'catscan.json'), validCharter({ component: 'Fixture Root' }));
      await fs.mkdir(path.join(fixtureRoot, 'child'));
      const invalidChild = validCharter({
        component: 'Fixture Root',
        parent: '[Missing](../missing/catscan.json)',
        evidence: 'missing-evidence.test.js',
        omit: 'Invariants'
      });
      await fs.writeFile(path.join(fixtureRoot, 'child', 'catscan.json'), invalidChild);
      await fs.writeFile(path.join(fixtureRoot, 'AGENTS.md'), '[Owner](child/catscan.json) [Gone](gone/catscan.json#target) [Web](https://example.com)\n');

      const { errors } = await validateCatscanRepository({
        root: fixtureRoot,
        checkIndex: false
      });

      expect(errors).toEqual(expect.arrayContaining([
        'child/catscan.json: component identifier duplicates catscan.json',
        'child/catscan.json: missing Invariants field',
        'child/catscan.json: Parent must reference catscan.json',
        'child/catscan.json: local link is missing: ../missing/catscan.json',
        'child/catscan.json: local link is missing: missing-evidence.test.js',
        'AGENTS.md: local link is missing: gone/catscan.json#target'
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
      await fs.writeFile(path.join(fixtureRoot, 'catscan.json'), longCharter);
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
        await fs.writeFile(path.join(fixtureRoot, directory, 'catscan.json'), 'incomplete copied charter');
      }
      await fs.writeFile(path.join(fixtureRoot, 'evidence.test.js'), 'export {}\n');
      await fs.writeFile(path.join(fixtureRoot, 'catscan.json'), validCharter({ component: 'Fixture Root' }));
      const nested = path.join(fixtureRoot, '.checkouts', 'candidate');
      await fs.mkdir(nested, { recursive: true });
      if (gitKind === 'file') {
        await fs.writeFile(path.join(nested, '.git'), 'gitdir: /tmp/fixture-worktree-metadata\n');
      } else {
        await fs.mkdir(path.join(nested, '.git'));
      }
      await fs.writeFile(path.join(nested, 'catscan.json'), validCharter({ component: 'Fixture Root' }));
      await fs.writeFile(path.join(nested, 'evidence.test.js'), 'export {}\n');
      const hidden = path.join(fixtureRoot, '.component');
      await fs.mkdir(hidden);
      await fs.writeFile(path.join(hidden, 'catscan.json'), validCharter({
        component: 'Hidden Component',
        parent: '[Root](../catscan.json)',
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
      await fs.writeFile(path.join(hidden, 'catscan.json'), validCharter({ component: 'Broken', omit: 'Target' }));
      const invalid = await validateCatscanRepository({ root: fixtureRoot, checkIndex: false });
      expect(invalid.errors).toContain('.component/catscan.json: missing Target field');
    } finally {
      await fs.rm(fixtureRoot, { recursive: true, force: true });
    }
  });
});

it('ignores root output snapshots while retaining ordinary source charters', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reploid-catscan-output-'));
  try {
    await fs.writeFile(path.join(root, 'catscan.json'), validCharter({ component: 'Root' }));
    await fs.mkdir(path.join(root, 'output', 'source'), { recursive: true });
    await fs.writeFile(path.join(root, 'output', 'source', 'catscan.json'), 'malformed copied charter');
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(path.join(root, 'src', 'catscan.json'), validCharter({ component: 'Child', parent: '[Root](../catscan.json)' }));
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
    await fs.writeFile(path.join(root, 'catscan.json'), badCharter);
    const { errors } = await validateCatscanRepository({ root, checkIndex: false });
    expect(errors).toContain('catscan.json: broken section anchor: guide.md#missing-section');
    expect(errors).toContain('catscan.json: test path is missing: tests/unit/does-not-exist.test.js');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
