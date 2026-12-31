/**
 * Zero and X may change anything in their instance except the Genesis rollback snapshot
 * and the audit log (self/intent.json). These tests pin that no tool write path, whatever
 * its grant, reaches either record or the modules that enforce the limit.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  assertNoPathTraversal,
  assertOpfsArtifactPath,
  assertOutsideInstanceBoundary,
  assertWritableVfsPath,
  BOUNDARY_SOURCE_PATHS,
  CREATE_TOOL_EVIDENCE_SCHEMA,
  isActivationEvidencePath,
  isBoundarySourcePath,
  isImmutableVfsPath
} from '../../self/config/vfs-policy.js';
import { createMemoryStore, createVfs } from '../../packages/reploid/src/adapters/browser.js';
import { filterToolDepsForTool } from '../../self/core/tool-capabilities.js';
import { isProtectedBoundaryTarget } from '../../self/core/promotion-policy.js';
import { SELF_PROTECTED_PATHS } from '../../self/manifest.js';
import VerificationManager from '../../self/core/verification-manager.js';

const HELD_PATHS = [
  '/.logs/audit/2026-12-10.jsonl',
  '/.logs/mutations/x.json',
  '/.genesis/snapshots/genesis.json',
  '.logs/audit/a.jsonl',
  '//.logs/audit/a.jsonl',
  '/./.genesis/snapshots/a.json',
  '\\.logs\\audit\\a.jsonl',
  ' /.logs/audit/a.jsonl'
];

const BOUNDARY_MODULE_PATHS = [
  '/self/config/vfs-policy.js',
  '/self/core/tool-capabilities.js',
  '/config/vfs-policy.js',
  '/core/tool-capabilities.js',
  '/self/infrastructure/audit-logger.js',
  '/self/infrastructure/genesis-snapshot.js'
];

const makeVfs = () => ({
  read: vi.fn(async () => null),
  list: vi.fn(async () => []),
  exists: vi.fn(async () => false),
  write: vi.fn(async () => true),
  delete: vi.fn(async () => true),
  mkdir: vi.fn(async () => true),
  clear: vi.fn(async () => true),
  importAll: vi.fn(async () => 0)
});

const toolVfs = (mode, name, options) => {
  const VFS = makeVfs();
  const filtered = filterToolDepsForTool({ VFS, ToolRunner: {} }, mode, name, options);
  return { raw: VFS, scoped: filtered.VFS };
};

const WRITERS = [
  ['installed self:write tool', 'Evolver', { installed: true, capabilities: ['self:write'] }],
  ['installed vfs:write tool', 'Writer', { installed: true, capabilities: ['vfs:write'] }],
  ['built-in vfs:write tool', 'WriteFile', { capabilities: ['vfs:write'] }],
  ['internal CreateTool', 'CreateTool', {}],
  ['host Promote', 'Promote', {}]
];

describe('instance boundary: Genesis snapshot and audit log', () => {
  it.each(HELD_PATHS)('treats %j as a held record', (path) => {
    expect(isImmutableVfsPath(path)).toBe(true);
    expect(() => assertOutsideInstanceBoundary(path, 'test')).toThrow(/Genesis snapshot and audit log/);
    expect(() => assertWritableVfsPath(path, 'WriteFile')).toThrow();
  });

  it('does not hold look-alike paths', () => {
    expect(isImmutableVfsPath('/.logsx/a')).toBe(false);
    expect(isImmutableVfsPath('/artifacts/.logs/a')).toBe(false);
  });

  it('fails closed on a missing path', () => {
    expect(() => assertOutsideInstanceBoundary(undefined, 'test')).toThrow(/missing path/);
    expect(() => assertOutsideInstanceBoundary('   ', 'test')).toThrow(/missing path/);
  });

  it('rejects backslash path traversal before boundary or OPFS checks', () => {
    for (const alias of ['\\..\\secret', '/shadow\\..\\config\\vfs-policy.js', '/.logs\\..\\audit', '/artifacts\\..\\etc']) {
      expect(() => assertNoPathTraversal(alias)).toThrow(/Path traversal/);
      expect(() => assertOutsideInstanceBoundary(alias, 'test')).toThrow(/Path traversal/);
      expect(() => assertOpfsArtifactPath(alias)).toThrow(/Path traversal/);
    }
  });

  for (const mode of ['zero', 'x']) {
    describe(`${mode} mode`, () => {
      it.each(WRITERS)('%s cannot write, delete or mkdir a held record', async (_label, name, options) => {
        const { raw, scoped } = toolVfs(mode, name, options);
        for (const path of HELD_PATHS) {
          await expect(scoped.write(path, '{}')).rejects.toThrow();
          await expect(scoped.delete(path)).rejects.toThrow();
          await expect(scoped.mkdir(path)).rejects.toThrow();
        }
        expect(raw.write).not.toHaveBeenCalled();
        expect(raw.delete).not.toHaveBeenCalled();
        expect(raw.mkdir).not.toHaveBeenCalled();
      });

      it.each(WRITERS)('%s cannot clear or bulk-import the store', (_label, name, options) => {
        const { scoped } = toolVfs(mode, name, options);
        expect(scoped.clear).toBeUndefined();
        expect(scoped.importAll).toBeUndefined();
      });

      it.each(WRITERS)('%s cannot rewrite a boundary module', async (_label, name, options) => {
        const { raw, scoped } = toolVfs(mode, name, options);
        for (const path of BOUNDARY_MODULE_PATHS) {
          await expect(scoped.write(path, 'export default {};')).rejects.toThrow();
        }
        expect(raw.write).not.toHaveBeenCalled();
      });

      it('lets a self:write tool change the rest of its instance, evaluators included', async () => {
        const { raw, scoped } = toolVfs(mode, 'Evolver', { installed: true, capabilities: ['self:write'] });
        await scoped.write('/self/core/verification-manager.js', 'export default {};');
        await scoped.write('/shadow/candidate.js', 'export default {};');
        expect(raw.write).toHaveBeenCalledWith('/self/core/verification-manager.js', 'export default {};');
        expect(raw.write).toHaveBeenCalledWith('/shadow/candidate.js', 'export default {};');
      });

      it('passes ordinary built-in writes through unchanged', async () => {
        const { raw, scoped } = toolVfs(mode, 'WriteFile', { capabilities: ['vfs:write'] });
        await scoped.write('/artifacts/MyTool-evidence.json', '{}');
        expect(raw.write).toHaveBeenCalledWith('/artifacts/MyTool-evidence.json', '{}');
      });
    });
  }
});

describe('receipt guards judge the key the store writes', () => {
  // The store reads "\" as "/" (artifacts/store.js), so a raw-string check missed these aliases.
  const receipt = JSON.stringify({ schema: CREATE_TOOL_EVIDENCE_SCHEMA, tool: 'T' });
  const seeded = async () => {
    const store = createVfs({ store: createMemoryStore() });
    await store.write('/artifacts/promotions/receipt.json', '{"promoted":true}');
    await store.write('/artifacts/T-evidence.json', receipt);
    return store;
  };

  it.each([
    ['installed vfs:write tool', { installed: true, capabilities: ['vfs:write'] }],
    ['installed self:write tool', { installed: true, capabilities: ['self:write'] }]
  ])('%s cannot overwrite a promotion or activation receipt through a backslash alias', async (_label, options) => {
    const store = await seeded();
    const { VFS } = filterToolDepsForTool({ VFS: store, ToolRunner: {} }, 'zero', 'Writer', options);
    for (const alias of ['/artifacts/promotions\\receipt.json', '/artifacts\\T-evidence.json', '\\artifacts\\T-evidence.json']) {
      await expect(VFS.write(alias, 'forged')).rejects.toThrow(/protected/);
    }
    expect(await store.read('/artifacts/promotions/receipt.json')).toBe('{"promoted":true}');
    expect(await store.read('/artifacts/T-evidence.json')).toBe(receipt);
  });

  it('refuses the alias in the WriteFile path check', () => {
    expect(() => assertWritableVfsPath('/artifacts/promotions\\receipt.json', 'WriteFile')).toThrow(/protected/);
    expect(isActivationEvidencePath('/artifacts\\T-evidence.json')).toBe(true);
  });
});

describe('instance boundary: enforcement modules are not promotable', () => {
  it('every boundary module is a protected promotion target in both served and /self form', () => {
    for (const path of BOUNDARY_SOURCE_PATHS) {
      expect(isBoundarySourcePath(path)).toBe(true);
      expect(isProtectedBoundaryTarget(path)).toBe(true);
      expect(isProtectedBoundaryTarget(`/self${path}`)).toBe(true);
    }
    for (const required of [
      '/config/vfs-policy.js',
      '/core/tool-capabilities.js',
      '/core/promotion-policy.js',
      '/infrastructure/audit-logger.js',
      '/infrastructure/genesis-snapshot.js'
    ]) {
      expect(BOUNDARY_SOURCE_PATHS).toContain(required);
    }
  });

  it('keeps evaluators and the rest of the instance promotable', () => {
    for (const path of [
      '/self/core/verification-manager.js',
      '/self/core/change-passport.js',
      '/self/core/improvement-episode.js',
      '/self/config/genesis-levels.json',
      '/self/config/clockwork-gamma-receipts.js',
      '/self/tools/WriteFile.js'
    ]) {
      expect(isProtectedBoundaryTarget(path)).toBe(false);
    }
  });

  it('protects the /self copies of the boundary modules in the bridge manifest', () => {
    expect(SELF_PROTECTED_PATHS).toContain('/self/core/tool-capabilities.js');
    expect(SELF_PROTECTED_PATHS).toContain('/self/config/vfs-policy.js');
    expect(SELF_PROTECTED_PATHS.length).toBe(BOUNDARY_SOURCE_PATHS.length);
  });

  it('does not advertise /.logs/ as writable for tools or apps', () => {
    const manager = VerificationManager.factory({
      Utils: { logger: { info() {}, warn() {}, error() {}, debug() {} } },
      VFS: makeVfs(),
      EventBus: { emit() {}, on() {} }
    });
    expect(manager.getCapabilitiesForPath('/tools/MyTool.js').canWrite).not.toContain('/.logs/');
    expect(manager.getCapabilitiesForPath('/apps/a.js').canWrite).not.toContain('/.logs/');
    expect(manager.getCapabilitiesForPath('/.logs/a.js').canWrite).toEqual([]);
  });
});
