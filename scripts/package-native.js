#!/usr/bin/env node
/** Deliver the existing native application by copying its canonical source bytes. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { isExternalPieceIndex } from '../server/native-piece-index.js';
import { existsSync } from 'node:fs';
import { collectModuleClosure, walkFiles } from './hosting-file-set.js';
import { BROWSER_ROOTS, resolveServedFile } from '../server/browser-roots.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exec = promisify(execFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// `publishable` makes the manifest one npm accepts: the same files and pins, not marked private.
export function nativePackageManifest(application, { publishable = false } = {}) {
  for (const [name, spec] of Object.entries({
    'dopplerx': application.dependencies?.['dopplerx'], ws: application.dependencies?.ws,
    '@roamhq/wrtc': application.optionalDependencies?.['@roamhq/wrtc'],
    webgpu: application.optionalDependencies?.webgpu,
  })) {
    if (typeof spec !== 'string' || !spec.length) throw new Error(`Application must declare native dependency ${name}`);
  }
  return {
    name: application.name, version: application.version, ...(publishable ? {} : { private: true }), type: 'module',
    description: 'Native delivery of the Reploid application', license: application.license,
    engines: { node: '>=22.13.0' },
    // `reploid` is the short form: `npx reploid <catalog model id>` (server/native-node.js).
    bin: { reploid: './server/native-node.js', 'reploid-participant': './server/native-participant.js', 'reploid-fleet-host': './server/fleet/native-host.js' },
    ...(publishable ? { repository: application.repository, homepage: application.homepage } : {}),
    scripts: { start: 'node server/native-participant.js' },
    dependencies: {
      'dopplerx': application.dependencies['dopplerx'],
      ws: application.dependencies.ws,
      '@roamhq/wrtc': application.optionalDependencies['@roamhq/wrtc'],
    },
    optionalDependencies: { webgpu: application.optionalDependencies.webgpu },
    // Override dopplerx's optional webgpu range so npm installs one shared 0.6.2 binary (avoiding 0.4.x's idle CPU spin).
    overrides: { webgpu: application.optionalDependencies.webgpu },
  };
}

// omitModels: catalog model ids left out of this delivery, with their bundled files.
// Each must name a catalog entry, so a stale or misspelled id fails instead of
// silently shipping the model.
export async function collectNativeFiles(sourceRoot, { omitModels = [] } = {}) {
  const available = new Set();
  for (const directory of ['server', ...BROWSER_ROOTS]) {
    const absolute = path.join(sourceRoot, directory);
    if (!existsSync(absolute)) continue;
    for (const file of await walkFiles(absolute)) available.add(`${directory}/${file}`);
  }
  const selected = await collectModuleClosure({ root: sourceRoot, available, entries: ['server/native-node.js', 'server/native-participant.js', 'server/fleet/native-host.js', 'server/fleet/join.js', 'server/fleet/credits.js', 'server/fleet/service.js', 'server/fleet/terminal-policy.js', 'server/native-rtc-renewal-cli.js',
    // Started or preloaded by path, so no import names them.
    'server/checks/group-guard.js', 'server/checks/gpu-receipt.cjs', 'server/checks/gpu-probe.js', 'server/checks/doe-receipt.js'] });
  // Served URLs resolve to whichever browser root holds the file.
  const servedSource = served => path.relative(sourceRoot, resolveServedFile(served, { repoRoot: sourceRoot })).split(path.sep).join('/');
  const catalogName = servedSource('config/chat-models.json');
  const sourceCatalogBytes = await fs.readFile(path.join(sourceRoot, catalogName));
  const sourceCatalog = JSON.parse(sourceCatalogBytes);
  const unknown = omitModels.filter(id => !sourceCatalog.some(model => model.id === id));
  if (unknown.length) throw new Error(`Cannot omit models absent from the catalog: ${unknown.join(', ')}`);
  const catalog = sourceCatalog.filter(model => !omitModels.includes(model.id));
  if (!catalog.length) throw new Error('A native delivery needs at least one catalog model');
  const catalogBytes = omitModels.length ? Buffer.from(JSON.stringify(catalog, null, 2) + '\n') : sourceCatalogBytes;
  const retained = new Map([[catalogName, catalogBytes]]);
  for (const model of catalog) {
    for (const file of model.source?.files || []) {
      const bundled = /^\/config\/model-(manifests|pieces|artifacts)\/[a-zA-Z0-9_.-]+$/.test(file.url || '');
      if (file.role === 'model-piece-index' && !bundled && !isExternalPieceIndex(model.id, file)) throw new Error('Native piece index must be a bundled catalog file');
      const signedMetadata = model.capsule?.artifacts?.some(artifact => artifact.role !== 'weight-shard'
        && artifact.hash === 'sha256:' + file.hash && artifact.sizeBytes === file.sizeBytes);
      if (signedMetadata && !bundled) throw new Error('Native signed metadata must be a bundled catalog file');
      if (!bundled) continue;
      const name = servedSource(file.url);
      const bytes = await fs.readFile(path.join(sourceRoot, name));
      if (file.hashAlgorithm !== 'sha256' || digest(bytes) !== file.hash || bytes.length !== file.sizeBytes) {
        throw new Error(`Native catalog metadata differs: ${name}`);
      }
      selected.add(name);
      retained.set(name, bytes);
    }
  }
  const pinName = servedSource('config/doppler-package.json');
  const pinBytes = await fs.readFile(path.join(sourceRoot, pinName));
  retained.set(pinName, pinBytes);
  const pin = JSON.parse(pinBytes);
  const archive = `deploy/artifacts/${pin.name}-${pin.version}.tgz`;
  if (pin.spec !== pin.version && pin.spec !== `file:${archive}`) {
    throw new Error('Native delivery requires the accepted application archive');
  }
  const archiveBytes = await fs.readFile(path.join(sourceRoot, archive));
  const integrity = 'sha512-' + createHash('sha512').update(archiveBytes).digest('base64');
  if (integrity !== pin.integrity) throw new Error('Pinned Doppler archive integrity mismatch');
  selected.add(archive);
  retained.set(archive, archiveBytes);
  selected.add('README.md');
  selected.add('LICENSE');
  selected.add('docs/native-participant.json');
  selected.add('docs/examples/doppler-gpu-suites.json');
  selected.add('docs/examples/fawn-gpu-suites.json');
  selected.add('docs/fleet-service.json');
  const files = [...selected].sort();
  const contents = new Map(await Promise.all(files.map(async name => [name, retained.get(name) || await fs.readFile(path.join(sourceRoot, name))])));
  // Bind the retained bytes, not a subsequent checkout read, to the runtime pin.
  if ('sha512-' + createHash('sha512').update(contents.get(archive)).digest('base64') !== pin.integrity) {
    throw new Error('Pinned Doppler archive changed during packaging');
  }
  return { files, pin, contents };
}

// What a package on npm must not carry: a path into someone's home directory
// names a person and a machine layout, and a published version cannot be taken
// back. Content-addressed files cannot be edited to fix this (their name is the
// hash of their bytes), so the build stops and names them instead.
const HOME_PATH = /(?:file:\/\/)?\/(?:Users|home)\/[A-Za-z0-9._-]+\//;
export function homePathFindings(contents) {
  const findings = [];
  for (const [name, bytes] of contents) {
    if (!/\.(?:json|js|mjs|md|txt|wgsl|html|css)$/.test(name)) continue;
    const match = Buffer.from(bytes).toString('utf8').match(HOME_PATH);
    if (match) findings.push({ path: name, found: match[0] });
  }
  return findings.sort((a, b) => a.path.localeCompare(b.path));
}

export async function packageNative({ sourceRoot = root, outputParent = path.join(root, 'output'), publishable = false, omitModels = [] } = {}) {
  const { files, pin, contents } = await collectNativeFiles(sourceRoot, { omitModels });
  const application = JSON.parse(await fs.readFile(path.join(sourceRoot, 'package.json')));
  const manifest = nativePackageManifest(application, { publishable });
  if (publishable) {
    const findings = homePathFindings(contents);
    if (findings.length) {
      throw new Error('A publishable delivery must not contain home-directory paths. Re-issue or leave out:\n'
        + findings.map(finding => `  ${finding.path}: ${finding.found}`).join('\n'));
    }
  }
  if (manifest.dependencies['dopplerx'] !== pin.spec) throw new Error('Application Doppler dependency differs from its pin');
  // npm resolves file: dependencies relative to the consumer when installing a packed CLI.
  // The public dependency must resolve from the registry with the same accepted integrity.
  if (publishable) manifest.dependencies['dopplerx'] = pin.version;
  await fs.mkdir(outputParent, { recursive: true });
  const staging = await fs.mkdtemp(path.join(outputParent, 'reploid-native-'));
  const directory = path.join(staging, 'reploid');
  await fs.mkdir(directory);
  const entries = [];
  for (const name of files) {
    const bytes = contents.get(name);
    const target = path.join(directory, name);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, bytes);
    entries.push({ path: name, bytes: bytes.length, sha256: digest(bytes) });
  }
  await fs.chmod(path.join(directory, 'server/native-node.js'), 0o755);
  await fs.chmod(path.join(directory, 'server/native-participant.js'), 0o755);
  await fs.chmod(path.join(directory, 'server/fleet/native-host.js'), 0o755);
  await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  // Start from the application's resolved graph, then prune unrelated packages.
  // Native install scripts are not executed while producing the delivery.
  const lockPath = path.join(directory, 'package-lock.json');
  const sourceLock = JSON.parse(await fs.readFile(path.join(sourceRoot, 'package-lock.json')));
  if (publishable && sourceLock.packages['node_modules/dopplerx']?.resolved?.startsWith('file:')) {
    delete sourceLock.packages['node_modules/dopplerx'];
  }
  await fs.writeFile(lockPath, JSON.stringify(sourceLock, null, 2) + '\n');
  await exec('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: directory });
  const lock = JSON.parse(await fs.readFile(path.join(directory, 'package-lock.json')));
  if (lock.packages['node_modules/dopplerx']?.integrity !== pin.integrity) throw new Error('Installed runtime lock differs from the accepted archive');
  // npm never packs package-lock.json, and honours a published package's pinned graph only as
  // npm-shrinkwrap.json. The publishable delivery therefore carries the same resolved graph under that
  // name, and its file list names what the published package actually contains.
  const lockName = publishable ? 'npm-shrinkwrap.json' : 'package-lock.json';
  if (publishable) await fs.rename(lockPath, path.join(directory, lockName));
  for (const name of ['package.json', lockName]) {
    const bytes = await fs.readFile(path.join(directory, name));
    entries.push({ path: name, bytes: bytes.length, sha256: digest(bytes) });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const receipt = { schema: 'reploid.native-delivery/v1', version: application.version,
    runtime: { name: pin.name, version: pin.version, integrity: pin.integrity },
    ...(omitModels.length ? { omittedModels: [...omitModels].sort() } : {}), entries };
  const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
  await fs.writeFile(path.join(directory, 'native-delivery.json'), bytes);
  const archive = path.join(staging, `reploid-native-${application.version}.tgz`);
  await exec('tar', ['-czf', archive, '-C', staging, 'reploid']);
  return { directory, archive, fileCount: entries.length, manifestSha256: digest(bytes),
    archiveSha256: digest(await fs.readFile(archive)) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // --publishable: a directory `npm publish` accepts, for `npx reploid <catalog model id>`.
  // --omit-model <id> (repeatable): leave that catalog model out of this delivery.
  const omitModels = process.argv.flatMap((arg, index) => arg === '--omit-model' ? [process.argv[index + 1]] : []);
  if (omitModels.some(id => !id || id.startsWith('--'))) throw new Error('--omit-model needs a catalog model id');
  console.log(JSON.stringify(await packageNative({ publishable: process.argv.includes('--publishable'), omitModels }), null, 2));
}
