// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ENGINE_CAPABILITIES, defineEngine } from '../../packages/reploid/src/engine/index.js';
import { engine } from '../../server/engine/index.js';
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
  it.each(Object.keys(ENGINE_CAPABILITIES))('installed Doppler carries every %s name', async id => {
    expect(Object.keys(await engine.load(id)).sort()).toEqual([...ENGINE_CAPABILITIES[id]].sort());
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

  it('fails on a new user and on a stale line', () => {
    expect(compareEngineBoundary({ modules: [], browserUrls: ['new.js'] }, ['old.js'])).toHaveLength(2);
    expect(compareEngineBoundary({ modules: [], browserUrls: ['old.js'] }, ['old.js'])).toEqual([]);
  });
});
