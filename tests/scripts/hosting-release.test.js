import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  assertHostingOnlyPaths, assertSameBackend, checkHostingBase, hostingAssetDelta, readBackendIdentity
} from '../../scripts/hosting-release-policy.js';

const git = async args => (await promisify(execFile)('git', args)).stdout;
const previous = JSON.parse(await readFile('apps/poolday/config/browser-bundle-manifest.json', 'utf8'));

test('only known frontend and release support paths can skip the coordinator', async () => {
  assert.doesNotThrow(() => assertHostingOnlyPaths([
    'apps/poolday-ui/src/app/DesignApp.ts', 'apps/poolday/styles/poolday/tokens.css',
    'apps/poolday/ui/react/app.js', 'apps/poolday/config/browser-bundle-manifest.json'
  ]));
  for (const file of ['packages/reploid/src/chat/workspace.js', 'apps/poolday/host/chat-session.js',
    'shared/config/chat-models.json', 'firebase.json', 'deploy/Dockerfile', 'package-lock.json',
    'server/pool/routes/metadata.js', 'packages/functions/index.js', 'deploy/firestore.rules', 'self/styles/rd.css']) {
    assert.throws(() => assertHostingOnlyPaths([file]), /coordinated release required/);
  }
  await assert.rejects(checkHostingBase({ git, baseline: 'HEAD', candidate: 'HEAD' }), /exact 40-character/);
  await assert.rejects(checkHostingBase({ git, baseline: 'f'.repeat(40), candidate: 'HEAD' }), /not an available ancestor/);
  const base = (await git(['rev-parse', 'HEAD'])).trim();
  await checkHostingBase({ git, baseline: base, candidate: base });
});

test('checks each changed or new file plus known entry points; refuses removed files', () => {
  const modified = previous.files.find(file => file.path.includes('/doppler/') && file.path.endsWith('.wgsl'));
  const next = { files: previous.files.map(file => ({ ...file, byteLength: file.byteLength + Number(file === modified) })) };
  const added = { path: 'new-file.js', byteLength: 5, sha256: 'sha256:' + '0'.repeat(64) };
  next.files.push(added);
  const names = hostingAssetDelta(previous, next).map(file => file.path);
  assert.equal(names.length, 9);
  for (const file of [modified.path, added.path, 'index.html', 'ui/react/app.js']) {
    assert.ok(names.includes(file), file);
  }
  assert.ok(!names.includes('ui/react/design.js'));
  const design = next.files.find(file => file.path === 'ui/react/design.js');
  design.byteLength += 1;
  assert.ok(hostingAssetDelta(previous, next).some(file => file.path === design.path));
  assert.throws(() => hostingAssetDelta(previous, { files: next.files.filter(file => file.path !== modified.path) }),
    /cannot remove served files/);
});

test('backend identity is independently pinned and cannot drift across publishing', () => {
  const sourceRevision = 'a'.repeat(40);
  const response = {
    ok: true, configVersion: 'v1', configHash: 'sha256:' + 'b'.repeat(64),
    release: { sourceRevision, sourceRevisionValid: true, imageBoundToSourceRevision: true,
      image: 'image:' + sourceRevision, runtimeBundleHash: 'sha256:' + 'c'.repeat(64), platformRevision: 'pool-1' }
  };
  const identity = readBackendIdentity(response);
  assertSameBackend(identity, readBackendIdentity(response));
  assert.throws(() => assertSameBackend(identity, { ...identity, platformRevision: 'pool-2' }), /changed/);
  assert.throws(() => readBackendIdentity({ ...response, ok: false }), /not a healthy, verified release/);
  assert.throws(() => readBackendIdentity({ ...response, release: { ...response.release, image: 'image:latest' } }),
    /not a healthy, verified release/);
});
