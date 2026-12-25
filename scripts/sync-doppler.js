#!/usr/bin/env node
// Install an ordinary npm package, then derive every delivery mirror from it.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir, mkdtemp, copyFile, readdir, access, rm, lstat } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveServedFile } from '../server/browser-roots.js';

const root = resolve(import.meta.dirname, '..');
const exec = promisify(execFile);
const rawArg = process.argv[2];
// An exact packed archive (.tgz) is installed as-is, never re-packed, so the
// bytes Reploid verifies are the bytes that are published.
const archiveArg = rawArg && rawArg.endsWith('.tgz') && existsSync(resolve(rawArg)) ? resolve(rawArg) : null;
const isLocalDirectory = !archiveArg && (!rawArg || existsSync(resolve(rawArg)));
const source = isLocalDirectory ? resolve(rawArg || resolve(root, '../doppler')) : null;
const registrySpec = !isLocalDirectory && !archiveArg
  ? (rawArg.startsWith('dopplerx@') ? rawArg : `dopplerx@${rawArg}`)
  : null;
let staging;
try {
  // npm follows a link and moves the packages of the copy it points at.
  for (const installed of ['node_modules', 'node_modules/dopplerx']) {
    if ((await lstat(resolve(root, installed)).catch(() => null))?.isSymbolicLink()) {
      throw new Error(`${installed} is linked from another copy; run this in a copy with its own npm install`);
    }
  }
  const artifacts = resolve(root, 'deploy/artifacts');
  await mkdir(artifacts, { recursive: true });
  const old = JSON.parse(await readFile(resolve(root, 'shared/config/doppler-package.json')));
  const oldFilename = `${old.name}-${old.version}.tgz`;
  let version;
  let filename;
  if (archiveArg) {
    const { stdout: manifestText } = await exec('tar', ['-xOf', archiveArg, 'package/package.json']);
    const manifest = JSON.parse(manifestText);
    if (manifest.name !== 'dopplerx') throw new Error(`Archive is ${manifest.name}, not dopplerx`);
    version = manifest.version;
    filename = `${manifest.name}-${version}.tgz`;
    const archive = resolve(artifacts, filename);
    const archiveBytes = await readFile(archiveArg);
    try {
      if (!(await readFile(archive)).equals(archiveBytes)) {
        throw new Error(`${archive} already holds different ${version} bytes; remove it only if that archive was never published`);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await copyFile(archiveArg, archive);
    await exec('npm', ['install', '--save-exact', '--ignore-scripts', `file:${relative(root, archive)}`], { cwd: root });
    await exec(process.execPath, ['scripts/vendor-doppler.js', archive], { cwd: root });
    console.log(`[doppler] installed exact archive sha256 ${createHash('sha256').update(archiveBytes).digest('hex')}`);
  } else if (isLocalDirectory) {
    staging = await mkdtemp(resolve(tmpdir(), 'reploid-doppler-package-'));
    const { stdout } = await exec('npm', ['pack', source, '--pack-destination', staging, '--json'], { cwd: root });
    const [packed] = JSON.parse(stdout);
    version = packed.version;
    filename = packed.filename;
    const archive = resolve(artifacts, filename);
    const packedBytes = await readFile(resolve(staging, filename));
    try {
      if (!(await readFile(archive)).equals(packedBytes)) {
        throw new Error(`Doppler ${version} package bytes changed; increment its ordinary package version before synchronization`);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await copyFile(resolve(staging, filename), archive);
    await exec('npm', ['install', '--save-exact', '--ignore-scripts', `file:${relative(root, archive)}`], { cwd: root });
    await exec(process.execPath, ['scripts/vendor-doppler.js', archive], { cwd: root });
  } else {
    await exec('npm', ['install', '--save-exact', '--ignore-scripts', registrySpec], { cwd: root });
    const installedPin = JSON.parse(await readFile(resolve(root, 'package-lock.json'))).packages['node_modules/dopplerx'];
    version = installedPin.version;
    filename = `dopplerx-${version}.tgz`;
    await exec(process.execPath, ['scripts/vendor-doppler.js'], { cwd: root });
  }
  for (const name of ['deploy/Dockerfile', '.dockerignore', '.gitignore']) {
    const file = resolve(root, name);
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replaceAll(oldFilename, filename));
  }
  await exec(process.execPath, ['scripts/sync-doppler-generation-contract.js'], { cwd: root });
  await exec(process.execPath, ['scripts/sync-doppler-partition-contract.js'], { cwd: root });
  await exec(process.execPath, ['scripts/sync-reploid-library.js'], { cwd: root });
  const configPath = resolveServedFile('pool/pool-config.json');
  const config = JSON.parse(await readFile(configPath));
  // This is an explicit dependency upgrade, not a qualification receipt. Every
  // active consumer uses that dependency; old receipts remain historical proof.
  for (const model of config.modelCatalog || []) {
    if (model.enabled !== false && model.runtime === 'doppler') model.runtimeVersion = version;
  }
  await writeFile(configPath, JSON.stringify(config, null, 2) + '\n');
  const retentionPath = resolve(artifacts, 'retention.json');
  const retention = JSON.parse(await readFile(retentionPath));
  for (const previous of retention.expandedVersions || []) {
    if (previous.version === version || retention.archivedVersions.some(row => row.version === previous.version)) continue;
    const previousFilename = `${previous.name ?? old.name}-${previous.version}.tgz`;
    const bytes = await readFile(resolve(artifacts, previousFilename));
    retention.archivedVersions.push({ version: previous.version, archive: `deploy/artifacts/${previousFilename}`,
      integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` });
  }
  retention.archivedVersions = retention.archivedVersions.filter(row => row.version !== version);
  retention.expandedVersions = [{ name: 'dopplerx', version, reason: 'Current standard package-lock and browser pin' }];
  await writeFile(retentionPath, JSON.stringify(retention, null, 2) + '\n');
  const vendor = resolve(root, 'shared/vendor/doppler');
  for (const entry of await readdir(vendor, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(entry.name)) continue;
    const retained = retention.archivedVersions.find(row => row.version === entry.name);
    if (!retained) throw new Error(`Missing retained archive for Doppler ${entry.name}`);
    await access(resolve(root, retained.archive));
    await rm(resolve(vendor, entry.name), { recursive: true });
  }
  for (const script of ['scripts/sync-runtime-config.js', 'scripts/build-change-passport-sdk.js',
    'scripts/build-module-inventory.js', 'scripts/build-zero-source.js', 'scripts/build-browser-bundle-manifest.js',
    'scripts/build-ownership-inventory.js']) { // Last: it lists the bundle's file names.
    await exec(process.execPath, [script, ...(script.includes('sync-runtime') ? ['--write'] : [])], { cwd: root });
  }
  console.log(`[doppler] installed standard package ${version}; run npm test and npm run test:distributed`);
} catch (error) {
  console.error(`[doppler] ${error.stderr || error.message}`); process.exitCode = 1;
} finally {
  if (staging) await rm(staging, { recursive: true, force: true });
}
