#!/usr/bin/env node
/** Create an isolated, reproducible Firebase payload from canonical assets. */
import { promises as fs, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { buildHostingFileSet, resolveBrowserTree, walkFiles } from './hosting-file-set.js';
import { BUILD_RECORD_PATH, checkBuildRecord } from './build-record.js';
import { BROWSER_BUNDLE_DESCRIPTOR_PATH, validateBrowserBundleManifest } from '../apps/poolday/pool/browser-release-identity.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exec = promisify(execFile);
async function verifyArchiveProjection(tree, files) {
  const pin = JSON.parse(await fs.readFile(tree.absolute('config/doppler-package.json'), 'utf8'));
  const versions = [...new Set(files.filter(name => name.startsWith('vendor/doppler/')).map(name => name.split('/')[2]))];
  const staging = await fs.mkdtemp(path.join(tmpdir(), 'reploid-hosting-integrity-'));
  try {
    for (const version of versions) {
      const archive = path.join(tree.repoRoot, 'deploy/artifacts', `${version === pin.version ? (pin.name ?? 'doppler-gpu') : 'doppler-gpu'}-${version}.tgz`);
      const bytes = await fs.readFile(archive);
      const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
      if (version === pin.version && integrity !== pin.integrity) throw new Error('Pinned Doppler archive integrity mismatch');
      const { stdout: listing } = await exec('tar', ['-tzf', archive]);
      if (listing.trim().split('\n').some(name => !name.startsWith('package/') || name.split('/').includes('..'))) throw new Error('Unsafe Doppler archive path');
      const { stdout: details } = await exec('tar', ['-tvzf', archive]);
      if (details.trim().split('\n').some(line => !['-', 'd'].includes(line[0]))) throw new Error('Doppler archive links are not supported');
      const directory = path.join(staging, version);
      await fs.mkdir(directory);
      await exec('tar', ['-xzf', archive, '--strip-components=1', '-C', directory]);
      const prefix = `vendor/doppler/${version}/`;
      for (const name of files.filter(name => name.startsWith(prefix))) {
        const original = await fs.readFile(path.join(directory, name.slice(prefix.length)));
        const projected = await tree.read(name);
        if (!original.equals(projected)) throw new Error(`Doppler asset differs from its archive: ${name}`);
      }
    }
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}
/** Verify the served bytes of a tree, or of one public directory a caller supplies. */
export async function verifyHostingSource(source) {
  const tree = await resolveBrowserTree(typeof source === 'string' ? { selfDir: source } : source || {});
  const files = await buildHostingFileSet({ tree });
  await verifyArchiveProjection(tree, files);
  const descriptor = await tree.read(BROWSER_BUNDLE_DESCRIPTOR_PATH);
  const manifest = JSON.parse(descriptor);
  const entries = await Promise.all(files.filter(name => name !== BROWSER_BUNDLE_DESCRIPTOR_PATH)
    .map(async name => ({ path: name, bytes: new Uint8Array(await tree.read(name)) })));
  const validation = await validateBrowserBundleManifest(manifest, { entries });
  if (!validation.ok) throw new Error(`Hosting manifest is stale: ${validation.reasons.join('; ')}`);
  return { files, manifest, entries, descriptor };
}
export async function packageHosting({ selfDir, tree, outputDir = path.join(root, '.firebase-hosting/reploid') } = {}) {
  const source = await resolveBrowserTree({ selfDir, tree });
  for (const sourceRoot of source.roots.map(name => path.resolve(source.repoRoot, name))) {
    if (path.resolve(outputDir) === sourceRoot || sourceRoot.startsWith(path.resolve(outputDir) + path.sep)
      || path.resolve(outputDir).startsWith(sourceRoot + path.sep)) throw new Error('Hosting output cannot replace source');
  }
  const { files, manifest, entries, descriptor } = await verifyHostingSource({ tree: source });
  await fs.rm(outputDir, { recursive: true, force: true });
  // Write the bytes we validated. Rereading the checkout here could silently
  // mix revisions when another process edits it during packaging.
  for (const { path: name, bytes } of [...entries, { path: BROWSER_BUNDLE_DESCRIPTOR_PATH, bytes: descriptor }]) {
    const target = path.join(outputDir, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
  }
  const copied = await walkFiles(outputDir);
  if (JSON.stringify(copied) !== JSON.stringify(files)) throw new Error('Hosting output file set differs');
  console.log(`[hosting] packaged ${files.length} files as ${manifest.bundleHash}`);
  return { files, bundleHash: manifest.bundleHash };
}
/** Check an already prepared payload without copying or rebuilding it. With `requireBuildRecord` the
 * release's build record must be present and name this bundle; it is the only file outside the manifest. */
export async function verifyPreparedHosting({ selfDir, tree, outputDir = path.join(root, '.firebase-hosting/reploid'),
  requireBuildRecord = false } = {}) {
  const { files, manifest, entries, descriptor } = await verifyHostingSource({ selfDir, tree });
  const prepared = await walkFiles(outputDir);
  const hasRecord = prepared.includes(BUILD_RECORD_PATH);
  if (requireBuildRecord && !hasRecord) throw new Error(`Prepared Hosting output has no ${BUILD_RECORD_PATH}`);
  if (hasRecord) checkBuildRecord(await fs.readFile(path.join(outputDir, BUILD_RECORD_PATH), 'utf8'), manifest.bundleHash);
  if (JSON.stringify(prepared.filter(name => name !== BUILD_RECORD_PATH)) !== JSON.stringify(files)) {
    throw new Error('Prepared Hosting output file set differs');
  }
  for (const { path: name, bytes } of [...entries, { path: BROWSER_BUNDLE_DESCRIPTOR_PATH, bytes: descriptor }]) {
    if (!Buffer.from(bytes).equals(await fs.readFile(path.join(outputDir, name)))) {
      throw new Error(`Prepared Hosting asset differs: ${name}`);
    }
  }
  console.log(`[hosting] verified prepared ${files.length} files as ${manifest.bundleHash}`);
  return { files, bundleHash: manifest.bundleHash };
}

/**
 * A temporary directory holding the served tree exactly as Hosting packages it,
 * for harnesses whose static servers mount one directory. Removed at exit.
 */
export async function servedTreeSnapshot() {
  const outputDir = await fs.mkdtemp(path.join(tmpdir(), 'reploid-served-tree-'));
  process.once('exit', () => { rmSync(outputDir, { recursive: true, force: true }); });
  await packageHosting({ outputDir });
  return outputDir;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const operation = process.argv.includes('--check')
    ? () => verifyPreparedHosting({ requireBuildRecord: process.argv.includes('--require-build-record') })
    : packageHosting;
  operation().catch(error => { console.error('[hosting]', error.message); process.exitCode = 1; });
}
