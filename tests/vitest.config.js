import { configDefaults, defineConfig } from 'vitest/config';
import { resolve, sep } from 'path';
import { existsSync } from 'fs';
import { BROWSER_ROOTS } from '../server/browser-roots.js';

const repositoryRoot = resolve(import.meta.dirname, '..');
const testsRoot = resolve(import.meta.dirname) + sep;

// Older tests import ../../core/ and similar as if the served browser tree sat at
// the repository root. Map those test imports to the root that serves the path;
// browser sources resolve their own relative imports unchanged.
const servedTreeTestImports = {
  name: 'reploid-served-tree-test-imports',
  enforce: 'pre',
  resolveId(source, importer) {
    if (!importer || !resolve(importer.split('?')[0]).startsWith(testsRoot)) return null;
    const match = /^(?:\.\.\/)+((?:core|infrastructure|capabilities|testing|tools|ui)\/.*)$/.exec(source);
    if (!match) return null;
    for (const root of BROWSER_ROOTS) {
      const candidate = resolve(repositoryRoot, root, match[1]);
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }
};

// Kept out of the default run; `npm run test:heavy` (tests/vitest.heavy.config.js) runs them.
// Each one decompresses or hashes multi-megabyte retained archives, or starts node/npm/git child processes.
export const heavyTests = [
  'tests/unit/retained-document-search.test.js',
  'tests/unit/build-record-packaged.test.js',
  'tests/unit/retained-document-assistant.test.js',
  'tests/unit/retained-peer-pack-episode.test.js',
  'tests/unit/distributed-reference-contract.test.js',
  'tests/integration/browser-snapshot-server.test.js',
  'tests/integration/stage1-local-split.test.js',
  'tests/integration/stage1-local-disconnect.test.js',
  'tests/integration/stage1-physical-mocked.test.js',
  'tests/unit/cli-contract.test.js',
  'tests/unit/outsider-package.test.js',
  'tests/unit/doppler-partition-delivery.test.js',
  'tests/unit/native-delivery.test.js',
  'tests/unit/native-ordered-config.test.js',
  'tests/unit/native-partition-endpoint.test.js',
  'tests/unit/native-room-token-file.test.js',
  'tests/unit/native-supply-budget.test.js'
];

export default defineConfig({
  root: repositoryRoot,
  plugins: [servedTreeTestImports],
  // Poolday screens (apps/poolday-ui) compose @reploid/poolday-ui over imperative @reploid/poolday-dom.
  resolve: {
    alias: {
      '@reploid/poolday-ui': resolve(repositoryRoot, 'packages/poolday-ui/src/index.ts'),
      '@reploid/poolday-dom/testing': resolve(repositoryRoot, 'tests/fixtures/poolday-dom-testing.ts'),
      '@reploid/poolday-dom': resolve(repositoryRoot, 'packages/poolday-dom/src/index.mjs'),
    },
  },
  test: {
    reporters: process.env.CI ? ['default', 'github-actions', ['json', { outputFile: 'test-results/vitest-results.json' }]] : ['default'],
    include: ['tests/**/*.test.js', 'tests/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'tests/scripts/**', ...heavyTests],
    environment: 'node',
    globals: true,
    // Hosted runners run the parallel suite slower; signed multi-peer tests need room there.
    testTimeout: process.env.CI ? 20000 : 5000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      thresholds: {
        lines: 60,
        functions: 60,
        branches: 60,
        statements: 60
      }
    }
  }
});
