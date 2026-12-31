// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ENGINE_CAPABILITIES, defineEngine } from '../../packages/reploid/src/engine/index.js';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import dopplerPin from '../../shared/config/doppler-package.json' with { type: 'json' };
import { engine } from '../../server/engine/index.js';
import { resolveServedFile } from '../../server/browser-roots.js';
import { engine as browserEngine } from '../../shared/engine/browser.js';
import * as dopplerUrls from '../../shared/engine/doppler-urls.js';
import { fleetHardwareSnapshot, loadHardwareReaders } from '../../server/fleet/native-host.js';
import { compareEngineBoundary, engineBoundary } from '../../scripts/verify-engine-boundary.mjs';

describe('the engine interface', () => {
  it('loads nothing until a capability is asked for, and exposes only the named functions', async () => {
    const load = vi.fn(async () => ({ createBlake3Hasher: () => 'hasher', secret: () => 'private' }));
    const fake = defineEngine({ name: 'fake', capabilities: { storage: load } });
    expect(load).not.toHaveBeenCalled();
    const storage = await fake.load('storage', ['createBlake3Hasher']);
    expect(Object.keys(storage)).toEqual(['createBlake3Hasher']);
    expect(Object.isFrozen(storage)).toBe(true);
  });

  it('returns one view per module', async () => {
    const module = { createBlake3Hasher() {} };
    const fake = defineEngine({ name: 'fake', capabilities: { storage: async () => module } });
    expect(await fake.load('storage')).toBe(await fake.load('storage'));
  });

  it('reads through to the engine module, as an import does', async () => {
    let schema = 'v1';
    const fake = defineEngine({ name: 'fake', capabilities: { split: async () => ({ get LAYER_PARTITION_SCHEMA() { return schema; } }) } });
    const split = await fake.load('split');
    schema = 'v2';
    expect(split.LAYER_PARTITION_SCHEMA).toBe('v2');
  });

  it('refuses a capability or a function the engine lacks', async () => {
    const fake = defineEngine({ name: 'fake', capabilities: { split: async () => ({}) } });
    expect(fake.capabilities).toEqual(['split']);
    expect(fake.supports('whole-model')).toBe(false);
    await expect(fake.load('signed')).rejects.toMatchObject({ code: 'ENGINE_CAPABILITY_MISSING', message: 'Engine fake does not support signed' });
    await expect(fake.load('split', ['tokenDigest'])).rejects.toMatchObject({ code: 'ENGINE_CAPABILITY_MISSING' });
    expect(() => fake.wholeModel()).toThrow('Engine fake does not support whole-model');
    expect(() => fake.packageEntry()).toThrow('Engine fake does not support package identity');
  });

  it('retries a load that failed', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ createBlake3Hasher() {} });
    const fake = defineEngine({ name: 'fake', capabilities: { storage: load } });
    await expect(fake.load('storage')).rejects.toThrow('offline');
    await expect(fake.load('storage')).resolves.toHaveProperty('createBlake3Hasher');
  });

  it('rejects an unknown capability in a definition', () => {
    expect(() => defineEngine({ name: 'fake', capabilities: { magic: async () => ({}) } })).toThrow('Unknown engine capability: magic');
  });
});

describe('the Node server engine', () => {
  it.each(engine.capabilities.filter(id => id !== 'whole-model'))('installed Doppler carries every %s name', async id => {
    // Optional in the interface, because older supported versions lack it; the pinned Doppler has it.
    const optional = ['pieces', 'split'].includes(id) ? ['resolvePartitionTensorOwnership'] : [];
    expect(Object.keys(await engine.load(id)).sort()).toEqual([...ENGINE_CAPABILITIES[id], ...optional].sort());
  });

  it('reports no device or memory readings for an engine that only runs whole models', async () => {
    const wholeOnly = defineEngine({ name: 'fake', capabilities: {}, wholeModel: () => ({}) });
    expect(fleetHardwareSnapshot(await loadHardwareReaders(wholeOnly))).toMatchObject({ platform: process.platform, adapter: null, gpuBuffers: null });
  });

  it('runs whole models and names its package', () => {
    expect(engine.wholeModel().open).toBeTypeOf('function');
    expect(engine.packageEntry()).toContain('dopplerx');
  });
});

describe('the browser tab engine', () => {
  const src = `/vendor/doppler/${dopplerPin.version}/src/`;
  it.each([['split', 'partitions.js'], ['memory', 'partitions.js'], ['pieces', 'partitions.js'], ['signed', 'index.js'],
    ['modelStore', 'tooling-exports/storage.js'], ['modelCache', 'tooling-exports/storage.js'],
    ['modelFiles', 'tooling-exports/storage.js'], ['fileReaders', 'tooling-exports/storage.js'],
    ['training', 'training-browser.js']])(
    'the served Doppler files carry every %s name', async (id, file) => {
      const module = await import(pathToFileURL(resolveServedFile(src + file)).href);
      expect(ENGINE_CAPABILITIES[id].filter(name => !(name in module))).toEqual([]);
      expect(browserEngine.supports(id)).toBe(true);
    });

  it('loads Doppler only from modules the package exports', () => {
    const { exports } = JSON.parse(readFileSync(new URL('../../node_modules/dopplerx/package.json', import.meta.url), 'utf8'));
    const exported = Object.values(exports).flatMap(function files(entry) { return typeof entry === 'string' ? [entry] : Object.values(entry).flatMap(files); });
    const modules = Object.values(dopplerUrls).filter(url => url.endsWith('.js'));
    expect(modules).toHaveLength(5);
    expect(modules.map(url => url.replace(src, './src/')).filter(file => !exported.includes(file))).toEqual([]);
  });

  it('opens a separate whole-model service for each session', () => {
    expect(browserEngine.wholeModel()).not.toBe(browserEngine.wholeModel());
    expect(browserEngine.wholeModel().open).toBeTypeOf('function');
  });

  it('sees when the page runs another Doppler build', async () => {
    vi.stubGlobal('location', new URL('http://localhost:8000/'));
    const { usesPinnedFiles } = await browserEngine.load('modelDirectory');
    expect(usesPinnedFiles()).toBe(true);
    vi.stubGlobal('REPLOID_DOPPLER_MODULE_URL', src + 'index.js');
    expect(usesPinnedFiles()).toBe(true);
    vi.stubGlobal('REPLOID_DOPPLER_MODULE_URL', '/doppler/src/index.js');
    expect(usesPinnedFiles()).toBe(false);
    vi.unstubAllGlobals();
  });

  it('reads model sizes from the pinned release', async () => {
    vi.stubGlobal('location', new URL('http://localhost:8000/'));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ models: [
      { modelId: 'a', sizeBytes: 5, quickstartRequirements: { vramRequiredBytes: 7 } }, { modelId: 'b' }] }) })));
    const { readModelSizes } = await browserEngine.load('modelSizes');
    expect([...await readModelSizes()]).toEqual([['a', { sizeBytes: 5, gpuBytes: 7 }], ['b', { sizeBytes: null, gpuBytes: null }]]);
    expect(fetch.mock.calls[0][0]).toBe('http://localhost:8000' + src + 'config/quickstart-registry.json');
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }));
    await expect(readModelSizes()).rejects.toThrow('HTTP 404');
    vi.unstubAllGlobals();
  });
});

describe('the engine boundary check', () => {
  it('finds direct imports and browser URLs outside the adapters', () => {
    expect(engineBoundary([
      ['server/a.js', "const x = await import('dopplerx/partitions');"],
      ['server/b.js', 'import { y } from "dopplerx";'],
      ['server/c.js', "require.resolve('dopplerx/partitions')"],
      ['server/engine/doppler.js', "import('dopplerx/partitions')"],
      ['server/d.js', "const name = 'dopplerx';"],
      ['apps/e.js', 'await import(DOPPLER_MODULE_URL)'],
      ['apps/f.html', 'window.REPLOID_DOPPLER_STORAGE_MODULE_URL = x'],
      ['self/g.js', 'globalThis.__DOPPLER_KERNEL_BASE_PATH__ = x']
    ])).toEqual({ modules: ['server/a.js', 'server/b.js', 'server/c.js'], browserUrls: ['apps/e.js', 'apps/f.html', 'self/g.js'] });
  });

  it('lets the address owners name addresses and the old paths forward exactly their names, and nothing more', () => {
    const forward = "export { DOPPLER_MODULE_URL, DOPPLER_TOOLING_URL } from '../engine/doppler-urls.js';\n";
    expect(engineBoundary([
      ['shared/engine/doppler-urls.js', 'export const DOPPLER_MODULE_URL = x;'],
      ['shared/engine/doppler-asset-base.js', "import('dopplerx'); export const DOPPLER_BROWSER_RELEASE_BASE_URL = x;"],
      ['shared/config/doppler-local-models.js', forward],
      ['shared/config/doppler-asset-base.js', "export { DOPPLER_BROWSER_RELEASE_BASE_URL, readStoredDopplerBase } from '../engine/doppler-asset-base.js';"]
    ])).toEqual({ modules: ['shared/engine/doppler-asset-base.js'], browserUrls: [] });
    const counted = text => engineBoundary([['shared/config/doppler-local-models.js', text]]).browserUrls;
    expect(counted(forward + 'const at = DOPPLER_MODULE_URL;')).toEqual(['shared/config/doppler-local-models.js']);
    expect(counted("export { DOPPLER_MODULE_URL as moduleUrl } from '../engine/doppler-urls.js';")).toHaveLength(1);
    expect(counted("export { DOPPLER_PACKAGE_TARBALL_URL } from '../engine/doppler-urls.js';")).toHaveLength(1);
    expect(counted("export { DOPPLER_MODULE_URL } from './elsewhere.js';")).toHaveLength(1);
    expect(engineBoundary([['apps/h.js', forward]]).browserUrls).toEqual(['apps/h.js']);
    // Reaching every address at once names none, and still counts; so does any other read of an address leaf.
    for (const whole of ["export * from '../engine/doppler-urls.js';", "import * as urls from '../engine/doppler-urls.js';",
      "import urls from '../../shared/engine/doppler-urls.js';", "const urls = await import('../engine/doppler-asset-base.js');",
      "export * as rule from '../engine/doppler-asset-base.js';"]) {
      expect(counted(whole)).toHaveLength(1);
      expect(engineBoundary([['server/i.js', whole]]).browserUrls).toEqual(['server/i.js']);
    }
    expect(engineBoundary([['server/j.js', "import { readStoredDopplerBase } from '../shared/engine/doppler-asset-base.js';"]]).browserUrls)
      .toEqual(['server/j.js']);
    expect(engineBoundary([['server/k.js', "import { dopplerDeploymentSettings } from './engine/doppler-deployment.js';"]]).browserUrls)
      .toEqual([]);
  });

  it('forwards from the catalog the six addresses reploid@0.2.14 read there, with the same values', async () => {
    const pin = (await import('../../shared/config/doppler-package.json', { with: { type: 'json' } })).default;
    const catalog = await import('../../shared/config/doppler-local-models.js');
    const base = `/vendor/doppler/${pin.version}`;
    expect({ ...catalog, LOCAL_DOPPLER_MODELS: undefined }).toMatchObject({ DOPPLER_MODULE_URL: `${base}/src/index.js`,
      DOPPLER_TRAINING_URL: `${base}/src/training-browser.js`, DOPPLER_PARTITIONS_MODULE_URL: `${base}/src/partitions.js`,
      DOPPLER_KERNEL_BASE_URL: `${base}/src/gpu/kernels`, DOPPLER_TOOLING_URL: `${base}/src/tooling-exports.browser.js`,
      DOPPLER_STORAGE_TOOLING_URL: `${base}/src/tooling-exports/storage.js` });
    expect(catalog.DOPPLER_PACKAGE_TARBALL_URL).toBeUndefined();
    expect((await import('../../shared/config/doppler-asset-base.js')).DOPPLER_BROWSER_RELEASE_BASE_URL).toBe(base);
  });

  it('fails on a new user and on a stale line', () => {
    expect(compareEngineBoundary({ modules: [], browserUrls: ['new.js'] }, ['old.js'])).toHaveLength(2);
    expect(compareEngineBoundary({ modules: [], browserUrls: ['old.js'] }, ['old.js'])).toEqual([]);
  });
});
