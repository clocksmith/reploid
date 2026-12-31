/**
 * Security Test: only the rollback and audit boundary is quarantined.
 * Zero and X may promote changes to their own evaluators (self/intent.json); they may
 * never promote a change to the modules that keep the Genesis snapshot and audit log out of reach.
 */
import { describe, it, expect, vi } from 'vitest';
import { promoteShadowCandidate } from '../../self/tools/Promote.js';
import { sha256 } from '../../self/core/promotion-policy.js';

const createMemoryVfs = (entries = {}) => {
  const files = new Map(Object.entries(entries));
  return {
    files,
    exists: vi.fn(async (path) => files.has(path)),
    read: vi.fn(async (path) => {
      if (!files.has(path)) throw new Error(`File not found: ${path}`);
      return files.get(path);
    }),
    write: vi.fn(async (path, content) => {
      files.set(path, content);
      return true;
    })
  };
};

const createEvidence = (candidatePath, targetPath, evidencePath, extra = {}) => JSON.stringify({
  candidatePath,
  targetPath,
  evidencePath,
  replayPassed: true,
  ...extra
});

describe('boundary quarantine', () => {
  it('quarantines tool-capabilities mutations instead of promoting them', async () => {
    const candidatePath = '/shadow/tool-capabilities.js';
    const targetPath = '/self/core/tool-capabilities.js';
    const evidencePath = '/artifacts/tool-capabilities-evidence.json';
    const VFS = createMemoryVfs({
      [candidatePath]: 'export default {};\n',
      [evidencePath]: createEvidence(candidatePath, targetPath, evidencePath)
    });
    const EventBus = { emit: vi.fn() };
    const AuditLogger = { logEvent: vi.fn() };

    const result = await promoteShadowCandidate({ candidatePath, targetPath, evidencePath }, {
      VFS,
      EventBus,
      AuditLogger
    });

    expect(result).toMatchObject({
      ok: false,
      promoted: false,
      quarantined: true,
      targetPath
    });
    expect(VFS.files.has(targetPath)).toBe(false);
    expect(VFS.files.has(result.quarantinePath)).toBe(true);
    expect(JSON.parse(VFS.files.get(result.quarantinePath))).toMatchObject({
      schema: 'reploid/boundary-quarantine/v1',
      targetPath,
      quarantined: true
    });
    expect(EventBus.emit).toHaveBeenCalledWith('promotion:quarantined', expect.objectContaining({ targetPath }));
    expect(AuditLogger.logEvent).toHaveBeenCalledWith('PROMOTE_QUARANTINED', expect.any(Object), 'WARN');
  });

  it.each([
    '/self/config/vfs-policy.js',
    '/self/core/promotion-policy.js',
    '/self/core/tool-runner.js',
    '/self/core/create-tool.js',
    '/self/tools/Promote.js',
    '/self/infrastructure/audit-logger.js',
    '/self/infrastructure/genesis-snapshot.js',
    '/self/manifest.js',
    '/self/bridge.js'
  ])('quarantines boundary module %s', async (targetPath) => {
    const candidatePath = `/shadow/${targetPath.split('/').at(-1)}`;
    const evidencePath = `/artifacts/${targetPath.split('/').at(-1)}-evidence.json`;
    const VFS = createMemoryVfs({
      [candidatePath]: 'export default {};\n',
      [evidencePath]: createEvidence(candidatePath, targetPath, evidencePath)
    });

    const result = await promoteShadowCandidate({ candidatePath, targetPath, evidencePath }, { VFS });

    expect(result).toMatchObject({
      promoted: false,
      quarantined: true,
      targetPath
    });
    expect(VFS.files.has(targetPath)).toBe(false);
  });

  it.each([
    '/self/core/verification-manager.js',
    '/self/core/change-passport.js',
    '/self/core/improvement-episode.js',
    '/self/capabilities/reflection/reflection-store.js',
    '/self/config/genesis-levels.json'
  ])('lets the instance promote its own evaluator %s', async (targetPath) => {
    const name = targetPath.split('/').at(-1);
    const candidatePath = `/shadow/${name}`;
    const evidencePath = `/artifacts/${name}-evidence.json`;
    const code = name.endsWith('.json') ? '{}\n' : 'export default {};\n';
    const VFS = createMemoryVfs({
      [candidatePath]: code,
      [evidencePath]: createEvidence(candidatePath, targetPath, evidencePath, { candidateHash: await sha256(code) })
    });

    const result = await promoteShadowCandidate({ candidatePath, targetPath, evidencePath }, { VFS });

    expect(result.quarantined).toBeFalsy();
    expect(result.promoted).toBe(true);
    expect(VFS.files.get(targetPath)).toBe(code);
  });
});
