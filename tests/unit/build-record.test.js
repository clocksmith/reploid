// @vitest-environment node
// The release's build record (/build.json): what it must contain. The predeploy check of a packaged tree
// is in build-record-packaged.test.js (heavy suite: it packages the whole Hosting tree).
import { describe, expect, it } from 'vitest';
import { checkBuildRecord, createBuildRecord } from '../../scripts/build-record.js';

const commit = '1415b677177bbf256042b72256a98bb7b7d0c2df';

describe('build record', () => {
  it('names the full commit and the bundle it was packaged as', () => {
    const record = JSON.parse(createBuildRecord({ commit, bundleHash: 'sha256:abc', deployedAt: '2026-12-07T01:30:00.000Z' }));
    expect(record).toEqual({ schema: 'reploid/build-record/v1', commit, bundleHash: 'sha256:abc', deployedAt: '2026-12-07T01:30:00.000Z' });
    expect(() => createBuildRecord({ commit: '1415b6771', bundleHash: 'sha256:abc' })).toThrow(/40-character/);
    expect(() => createBuildRecord({ commit, bundleHash: '' })).toThrow(/bundle hash/);
  });

  it('accepts only a record for exactly this bundle', () => {
    const text = createBuildRecord({ commit, bundleHash: 'sha256:abc' });
    expect(checkBuildRecord(text, 'sha256:abc').commit).toBe(commit);
    expect(() => checkBuildRecord(text, 'sha256:other')).toThrow(/names bundle sha256:abc, not sha256:other/);
    expect(() => checkBuildRecord('{', 'sha256:abc')).toThrow(/not JSON/);
    expect(() => checkBuildRecord(JSON.stringify({ schema: 'other', commit }), 'sha256:abc')).toThrow(/not a build record/);
  });
});
