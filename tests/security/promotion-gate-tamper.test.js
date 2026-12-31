/**
 * Security Test: genesis-level config is the instance's to change (self/intent.json);
 * the Genesis snapshot module is not.
 */
import { describe, it, expect } from 'vitest';
import { promoteShadowCandidate } from '../../self/tools/Promote.js';
import { sha256 } from '../../self/core/promotion-policy.js';

const createMemoryVfs = (entries = {}) => {
  const files = new Map(Object.entries(entries));
  return {
    files,
    exists: async (path) => files.has(path),
    read: async (path) => {
      if (!files.has(path)) throw new Error(`File not found: ${path}`);
      return files.get(path);
    },
    write: async (path, content) => {
      files.set(path, content);
      return true;
    }
  };
};

describe('promotion gate tamper quarantine', () => {
  it('quarantines genesis snapshot module mutations', async () => {
    const candidatePath = '/shadow/genesis-snapshot.js';
    const targetPath = '/self/infrastructure/genesis-snapshot.js';
    const evidencePath = '/artifacts/genesis-snapshot-evidence.json';
    const code = 'export default {};\n';
    const VFS = createMemoryVfs({
      [candidatePath]: code,
      [evidencePath]: JSON.stringify({
        candidatePath,
        targetPath,
        evidencePath,
        replayPassed: true,
        candidateHash: await sha256(code)
      })
    });

    const result = await promoteShadowCandidate({ candidatePath, targetPath, evidencePath }, { VFS });

    expect(result.quarantined).toBe(true);
    expect(result.promoted).toBe(false);
    expect(VFS.files.has(targetPath)).toBe(false);
    expect(VFS.files.has(result.quarantinePath)).toBe(true);
  });

  it('promotes genesis-level config changes the instance approves itself', async () => {
    const candidatePath = '/shadow/genesis-levels.json';
    const targetPath = '/self/config/genesis-levels.json';
    const evidencePath = '/artifacts/genesis-evidence.json';
    const code = '{"levels":{}}\n';
    const VFS = createMemoryVfs({
      [candidatePath]: code,
      [evidencePath]: JSON.stringify({
        candidatePath,
        targetPath,
        evidencePath,
        replayPassed: true,
        candidateHash: await sha256(code)
      })
    });

    const result = await promoteShadowCandidate({ candidatePath, targetPath, evidencePath }, { VFS });

    expect(result.quarantined).toBeFalsy();
    expect(result.promoted).toBe(true);
    expect(VFS.files.get(targetPath)).toBe(code);
  });
});
