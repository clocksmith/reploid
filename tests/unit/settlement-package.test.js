// @vitest-environment node
// The settlement package's boundary: earlier import paths are the same bindings, its entry is narrow, it depends only on
// artifacts and contracts, and the verifiers an outsider runs never load it.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as charge from '../../packages/reploid/src/settlement/charge.js';
import * as entry from '../../packages/reploid/src/settlement/index.js';
import * as records from '../../packages/reploid/src/settlement/records.js';
import * as terms from '../../packages/reploid/src/settlement/terms.js';
import * as evidencePath from '../../packages/reploid/src/mesh/partitions/partition-attempt-evidence.js';
import * as operationPath from '../../packages/reploid/src/mesh/operation-envelope.js';
import * as termsPath from '../../packages/reploid/src/mesh/settlement-terms.js';
import { INDEPENDENT_VERIFIERS, findIndependentVerifierViolations, findLayerViolations } from '../../scripts/verify-layers.js';

const root = path.resolve(import.meta.dirname, '../..');
const names = module => Object.keys(module).sort();

describe('settlement package', () => {
  it('keeps every earlier import path exporting the same bindings', () => {
    expect(names(evidencePath)).toEqual(names(records));
    for (const name of names(records)) expect(evidencePath[name], name).toBe(records[name]);
    expect(names(termsPath)).toEqual(names(terms));
    for (const name of names(terms)) expect(termsPath[name], name).toBe(terms[name]);
    for (const name of names(charge)) expect(operationPath[name], name).toBe(charge[name]);
  });

  it('exports through its entry only names its modules own, without the helpers no importer needs', () => {
    const owned = { ...terms, ...records, ...charge };
    for (const name of names(entry)) expect(entry[name], name).toBe(owned[name]);
    expect(names(owned).filter(name => !Object.hasOwn(entry, name))).toEqual(['MESH_OPERATION_ATTEMPT_SCHEMA', 'OUTPUT_CHAIN_SCHEMA',
      'STAGE_RECEIPT_STATUSES', 'default', 'meshOperationOutputChain', 'meshOperationRouteHash']);
  });

  const reasons = (file, source) => findLayerViolations({ repoRoot: root, sourcePath: path.join(root, 'packages/reploid/src', file), source }).map(row => row.reason);
  it.each([
    ['settlement/probe.js', "import '../mesh/operation-envelope.js';", 'settlement depends only on artifacts and contracts'],
    ['settlement/probe.js', "import '../chat/execution-policy.js';", 'settlement depends only on artifacts and contracts'],
    ['mesh/probe.js', "import '../settlement/charge.js';", 'settlement is imported through its entry, settlement/index.js']
  ])('refuses %s with %s', (file, source, reason) => expect(reasons(file, source)).toEqual([reason]));
  it.each([
    ['settlement/probe.js', "import '../artifacts/signatures.js'; import '../contracts/partition.js'; import './terms.js';"],
    ['mesh/probe.js', "import '../settlement/index.js';"],
    ['mesh/operation-envelope.js', "export { openMeshOperationCharge } from '../settlement/charge.js';"]
  ])('allows %s with %s', (file, source) => expect(reasons(file, source)).toEqual([]));

  it('keeps the independent verifiers off production settlement code', () => {
    const directory = path.join(root, 'scripts/settlement');
    const shipped = readdirSync(directory).filter(name => /^outsider-.*\.mjs$/.test(name)).map(name => `scripts/settlement/${name}`);
    expect(INDEPENDENT_VERIFIERS).toEqual(expect.arrayContaining(shipped));
    for (const file of INDEPENDENT_VERIFIERS) {
      expect(existsSync(path.join(root, file)), file).toBe(true);
      expect(findIndependentVerifierViolations(file, readFileSync(path.join(root, file), 'utf8')), file).toEqual([]);
    }
    for (const specifier of ['../../../packages/reploid/src/settlement/index.js', '../../../server/fleet/settlement-terms.js', 'dopplerx']) {
      expect(findIndependentVerifierViolations('scripts/settlement/independent/replay.js', `import '${specifier}';`)).toHaveLength(1);
    }
  });
});
