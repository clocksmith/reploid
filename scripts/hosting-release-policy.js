// Hosting may change independently only within these browser-owned paths.
const BROWSER_PATH = /^(?:apps\/poolday-ui\/src\/|packages\/poolday-ui\/src\/|apps\/poolday\/(?:styles\/|ui\/))/;
const RELEASE_FILES = new Set([
  'apps/poolday/host/decisions/conversation-controller.js',
  'tests/unit/chat-catalog-modes.test.js',
  'apps/poolday/index.html',
  'apps/poolday/pool-entry.html',
  'apps/poolday/design.html',
  'apps/poolday/docs.html',
  'apps/poolday/config/browser-bundle-manifest.json',
  'self/config/module-inventory.json',
  'scripts/deploy.js',
  'scripts/hosting-release-policy.js',
  'scripts/verify-browser-bundle.js',
  'scripts/pool-browser-smoke.js',
  'tests/scripts/hosting-release.test.js',
  'tests/unit/deploy-prepared-hosting.test.js',
  '.github/workflows/test.yml',
  'deploy/README.md',
]);

export const MANIFEST_FILE = 'apps/poolday/config/browser-bundle-manifest.json';
export const PRODUCTION_ORIGIN = 'https://replo.id';

const CRITICAL_ASSETS = [
  'index.html', 'pool-entry.html', 'ui/react/app.js',
  'pool/pool-config.json', 'config/chat-models.json',
  'styles/poolday/primitives/workspace.css', 'styles/rd.css'
];

export function hostingAssetDelta(previous, candidate) {
  const oldFiles = new Map(previous.files.map(file => [file.path, file]));
  const nextFiles = new Map(candidate.files.map(file => [file.path, file]));
  const missing = [...oldFiles.keys()].filter(name => !nextFiles.has(name));
  if (missing.length) throw new Error('Hosting-only release cannot remove served files: ' + missing.slice(0, 8).join(', '));
  for (const name of CRITICAL_ASSETS) {
    if (!nextFiles.has(name)) throw new Error('Missing critical Hosting asset: ' + name);
  }
  return candidate.files.filter(file => {
    const before = oldFiles.get(file.path);
    return CRITICAL_ASSETS.includes(file.path) || before?.sha256 !== file.sha256
      || before?.byteLength !== file.byteLength;
  });
}

export function assertHostingOnlyPaths(paths) {
  const coupled = paths.filter(name => !BROWSER_PATH.test(name) && !RELEASE_FILES.has(name));
  if (coupled.length) {
    throw new Error(`Hosting-only release refused: coordinated release required for ${coupled.slice(0, 12).join(', ')}`);
  }
}

export async function checkHostingBase({ git, baseline, candidate }) {
  if (!/^[0-9a-f]{40}$/.test(baseline)) throw new Error('Hosting base must be an exact 40-character Git SHA');
  await git(['merge-base', '--is-ancestor', baseline, candidate]).catch(() => {
    throw new Error(`Hosting-only baseline ${baseline} is not an available ancestor of ${candidate}; fetch release history`);
  });
  const diff = await git(['diff', '--name-only', '--no-renames', '-z', baseline, candidate, '--']);
  assertHostingOnlyPaths(diff.split('\0').filter(Boolean));
}

/** An unchanged public coordinator is a dependency, not part of the Hosting build. */
export function readBackendIdentity(response) {
  const { ok, configVersion, configHash, release } = response || {};
  const { sourceRevision, sourceRevisionValid, image, imageBoundToSourceRevision, runtimeBundleHash, platformRevision } = release || {};
  const sha256 = /^sha256:[0-9a-f]{64}$/;
  if (ok !== true || typeof configVersion !== 'string' || !configVersion || !sha256.test(configHash ?? '')
    || !/^[0-9a-f]{40}$/.test(sourceRevision ?? '') || sourceRevisionValid !== true
    || imageBoundToSourceRevision !== true || typeof image !== 'string' || !image.endsWith(`:${sourceRevision}`)
    || !sha256.test(runtimeBundleHash ?? '') || typeof platformRevision !== 'string' || !platformRevision) {
    throw new Error('Hosting-only release refused: live backend is not a healthy, verified release');
  }
  return { configVersion, configHash, sourceRevision, image, runtimeBundleHash, platformRevision };
}

export function assertSameBackend(expected, observed) {
  if (Object.keys(expected).some(key => expected[key] !== observed[key])) {
    throw new Error('Live backend identity or config changed during Hosting-only release');
  }
}
