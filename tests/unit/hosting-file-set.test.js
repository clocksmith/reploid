// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { collectModuleClosure, buildHostingFileSet, walkFiles } from '../../scripts/hosting-file-set.js';
import { packageHosting, verifyHostingSource, verifyPreparedHosting } from '../../scripts/package-hosting.js';
import { buildBrowserBundleManifest, BROWSER_BUNDLE_DESCRIPTOR_PATH } from '../../apps/poolday/pool/browser-release-identity.js';
import browserAssets from '../../scripts/doppler-browser-assets.json' with { type: 'json' };
import { resolveServedFile } from '../../server/browser-roots.js';
import { openBrowserTree, openDirectoryTree, isCharterFile } from '../../server/browser-tree.js';

const fixtures = [];
afterEach(async () => { await Promise.all(fixtures.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'reploid-hosting-test-'));
  fixtures.push(root);
  return root;
}
async function put(root, name, content) {
  await mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await writeFile(path.join(root, name), content);
}

describe('Hosting dependency projection', () => {
  it('keeps static exports, lazy imports and runtime assets without copying unrelated source', async () => {
    const root = await fixture();
    await put(root, 'src/index.js', "export * from './required.js'; export const lazy = () => import('./lazy.js');");
    await put(root, 'src/required.js', "export const data = new URL('./required.json', import.meta.url);");
    await put(root, 'src/required.json', '{}');
    await put(root, 'src/lazy.js', 'export const ready = true;');
    await put(root, 'src/unused.js', 'export const unused = true;');
    await put(root, 'src/index.d.ts', 'export declare const ready: boolean;');
    const selected = await collectModuleClosure({ root, entries: ['src/index.js'] });
    expect([...selected].sort()).toEqual(['src/index.js', 'src/lazy.js', 'src/required.js', 'src/required.json']);
    await rm(path.join(root, 'src/lazy.js'));
    await expect(collectModuleClosure({ root, entries: ['src/index.js'] })).rejects.toThrow('Missing browser dependency: src/lazy.js');
  });

  it('skips only the named files that a package may leave out', async () => {
    const root = await fixture();
    await put(root, 'src/index.js', "export const data = new URL('./optional.json', import.meta.url), other = new URL('./other.json', import.meta.url);");
    await put(root, 'src/other.json', '{}');
    const optional = ['src/optional.json'];
    expect([...await collectModuleClosure({ root, entries: ['src/index.js'], optional })].sort()).toEqual(['src/index.js', 'src/other.json']);
    await put(root, 'src/optional.json', '{}'); // Present after all: it is kept.
    expect(await collectModuleClosure({ root, entries: ['src/index.js'], optional })).toContain('src/optional.json');
    await rm(path.join(root, 'src/other.json'));
    await expect(collectModuleClosure({ root, entries: ['src/index.js'], optional })).rejects.toThrow('Missing browser dependency: src/other.json');
  });

  it('excludes retired packages and declarations from the real runtime selection', async () => {
    const selfDir = path.resolve(import.meta.dirname, '../../self');
    const selected = await buildHostingFileSet({ selfDir });
    const pin = JSON.parse(await readFile(resolveServedFile('config/doppler-package.json')));
    expect(selected).toEqual(expect.arrayContaining([
      'host/blake3-file-worker.js', 'host/blake3-file-digest.js', 'vendor/fuzdev-blake3-wasm/0.2.1/browser.js',
      `vendor/doppler/${pin.version}/src/tooling-exports/runtime.js`, `vendor/doppler/${pin.version}/src/tooling-exports/storage.js`
    ]));
    expect([...new Set(selected.filter(name => name.startsWith('vendor/doppler/')).map(name => name.split('/')[2]))])
      .toEqual([pin.version]);
    expect(selected.some(name => name.startsWith('vendor/doppler/0.6.3-dev.split.12/'))).toBe(false);
    expect(selected.some(name => name.startsWith('vendor/doppler/0.6.3-dev.split.1/'))).toBe(false);
    expect(selected.some(name => name.endsWith('.d.ts'))).toBe(false);
    expect(selected.some(name => name.includes('/src/cli/'))).toBe(false);
  });

  it('never serves or ships source-directory charters (catscan.json, intent.json)', async () => {
    const root = await fixture();
    await put(root, 'site/index.html', '<!doctype html>');
    await put(root, 'site/catscan.json', '# Charter');
    await put(root, 'site/intent.json', '# Intent');
    await put(root, 'site/nested/intent.json', '# Nested intent');
    await put(root, 'site/nested/view.js', 'export const view = true;');
    const tree = await openDirectoryTree(path.join(root, 'site'));
    expect(tree.files).toEqual(['index.html', 'nested/view.js']);
    const real = await openBrowserTree();
    expect(real.files.filter(name => isCharterFile(path.posix.basename(name)))).toEqual([]);
    const selected = await buildHostingFileSet();
    expect(selected.filter(name => isCharterFile(path.posix.basename(name)))).toEqual([]);
  });

  it('ships the live diagnostic handler and keeps the retired product simulations out', async () => {
    const selected = await buildHostingFileSet();
    expect(selected).toContain('vendor/reploid/transport/connection-diagnostic.js');
    expect(selected).not.toContain('mesh-lab.html');
    for (const name of ['core/llm-client.js', 'ui/react/design.js']) {
      const source = await readFile(resolveServedFile(name), 'utf8');
      expect(source).not.toMatch(/MockLLMProvider|A synthetic answer to:/);
    }
  });

  it('copies exact archive bytes, removes stale output and rejects a changed vendored module', async () => {
    const root = await fixture();
    const selfDir = path.join(root, 'self');
    const prefix = 'vendor/doppler/0.0.1/';
    for (const entry of ['src/index.js', 'src/partitions.js', 'src/training-browser.js', 'src/tooling-exports.browser.js', 'src/tooling-exports/storage.js', 'src/tooling-exports/runtime.js']) {
      await put(selfDir, prefix + entry, 'export const ready = true;');
      await put(path.join(root, 'archive'), 'package/' + entry, 'export const ready = true;');
    }
    await put(selfDir, prefix + 'LICENSE', 'MIT');
    await put(path.join(root, 'archive'), 'package/LICENSE', 'MIT');
    await mkdir(path.join(root, 'deploy/artifacts'), { recursive: true });
    const archive = path.join(root, 'deploy/artifacts/doppler-gpu-0.0.1.tgz');
    await promisify(execFile)('tar', ['-czf', archive, '-C', path.join(root, 'archive'), 'package']);
    const integrity = `sha512-${createHash('sha512').update(await readFile(archive)).digest('base64')}`;
    await put(selfDir, 'config/doppler-package.json', JSON.stringify({ version: '0.0.1', integrity }));
    await put(selfDir, 'pool/pool-config.json', JSON.stringify({ browserRuntime: {
      dopplerModuleUrl: '/vendor/doppler/0.0.1/src/index.js',
      dopplerStorageModuleUrl: '/vendor/doppler/0.0.1/src/tooling-exports/storage.js'
    } }));
    await put(selfDir, BROWSER_BUNDLE_DESCRIPTOR_PATH, '{}');
    const excluded = prefix + 'src/config/runtime/profiles/' + browserAssets.excludedRuntimeProfiles[0].file;
    await put(selfDir, excluded, '{}');
    await expect(buildHostingFileSet({ selfDir })).rejects.toThrow('Non-shipping Doppler profile remains in browser assets');
    await rm(path.join(selfDir, excluded));
    const files = await buildHostingFileSet({ selfDir });
    const entries = await Promise.all(files.filter(name => name !== BROWSER_BUNDLE_DESCRIPTOR_PATH)
      .map(async name => ({ path: name, bytes: new Uint8Array(await readFile(path.join(selfDir, name))) })));
    await put(selfDir, BROWSER_BUNDLE_DESCRIPTOR_PATH, JSON.stringify(await buildBrowserBundleManifest(entries)));
    const verified = await verifyHostingSource(selfDir);
    expect(verified.files).toEqual(files);
    expect(verified.entries).toEqual(entries);
    const outputDir = path.join(root, 'output');
    await packageHosting({ selfDir, outputDir });
    await expect(verifyPreparedHosting({ selfDir, outputDir })).resolves.toEqual({ files, bundleHash: verified.manifest.bundleHash });
    const asset = prefix + 'src/index.js';
    await put(outputDir, asset, 'corrupt payload');
    await expect(verifyPreparedHosting({ selfDir, outputDir })).rejects.toThrow('Prepared Hosting asset differs');
    await put(outputDir, asset, 'export const ready = true;');
    await put(outputDir, 'extra.js', 'unexpected');
    await expect(verifyPreparedHosting({ selfDir, outputDir })).rejects.toThrow('Prepared Hosting output file set differs');
    await rm(path.join(outputDir, 'extra.js'));
    await put(outputDir, 'retired.js', 'stale');
    const originalRemove = fs.rm.bind(fs);
    const remove = vi.spyOn(fs, 'rm').mockImplementation(async (target, options) => {
      // Reproduce a concurrent checkout edit after validation but before copy.
      if (target === outputDir) {
        await put(selfDir, prefix + 'src/index.js', 'export const ready = false;');
        await put(selfDir, BROWSER_BUNDLE_DESCRIPTOR_PATH, '{}');
      }
      return originalRemove(target, options);
    });
    try { await packageHosting({ selfDir, outputDir }); } finally { remove.mockRestore(); }
    expect(await walkFiles(outputDir)).toEqual(files);
    expect(await readFile(path.join(outputDir, prefix + 'src/index.js'), 'utf8')).toBe('export const ready = true;');
    expect(JSON.parse(await readFile(path.join(outputDir, BROWSER_BUNDLE_DESCRIPTOR_PATH))))
      .toEqual(await buildBrowserBundleManifest(entries));
    await expect(packageHosting({ selfDir, outputDir })).rejects.toThrow('Doppler asset differs from its archive');
    await expect(verifyHostingSource(selfDir)).rejects.toThrow('Doppler asset differs from its archive');
    await expect(verifyPreparedHosting({ selfDir, outputDir })).rejects.toThrow('Doppler asset differs from its archive');
    await put(selfDir, 'pool/pool-config.json', JSON.stringify({ browserRuntime: {
      dopplerModuleUrl: '/vendor/doppler/0.0.2/src/index.js',
      dopplerStorageModuleUrl: '/vendor/doppler/0.0.1/src/tooling-exports/storage.js'
    } }));
    await expect(buildHostingFileSet({ selfDir })).rejects.toThrow('Doppler consumer differs from the pinned package');
  });
});
