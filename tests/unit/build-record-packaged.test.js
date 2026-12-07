// @vitest-environment node
// The predeploy check of a packaged Hosting tree treats the build record as the one file outside the
// bundle manifest. Heavy: it packages and rehashes the whole served tree.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILD_RECORD_PATH, writeBuildRecord } from '../../scripts/build-record.js';
import { packageHosting, verifyPreparedHosting } from '../../scripts/package-hosting.js';

const commit = '1415b677177bbf256042b72256a98bb7b7d0c2df';

describe('predeploy check of a packaged tree', () => {
  let outputDir, bundleHash;
  beforeAll(async () => {
    outputDir = await mkdtemp(path.join(tmpdir(), 'reploid-build-record-'));
    ({ bundleHash } = await packageHosting({ outputDir }));
  }, 120000);
  afterAll(() => rm(outputDir, { recursive: true, force: true }));

  it('requires the record when asked, and checks it names this bundle', async () => {
    await expect(verifyPreparedHosting({ outputDir, requireBuildRecord: true })).rejects.toThrow(/has no build\.json/);
    await writeBuildRecord(outputDir, { commit, bundleHash });
    await expect(verifyPreparedHosting({ outputDir, requireBuildRecord: true })).resolves.toMatchObject({ bundleHash });
    const recordPath = path.join(outputDir, BUILD_RECORD_PATH);
    const good = await readFile(recordPath, 'utf8');
    await writeFile(recordPath, good.replace(bundleHash, 'sha256:stale'));
    await expect(verifyPreparedHosting({ outputDir })).rejects.toThrow(/names bundle sha256:stale/);
    await writeFile(recordPath, good);
  }, 120000);

  it('still rejects any other file outside the manifest', async () => {
    await writeFile(path.join(outputDir, 'extra.json'), '{}');
    await expect(verifyPreparedHosting({ outputDir })).rejects.toThrow(/file set differs/);
    await rm(path.join(outputDir, 'extra.json'));
  }, 120000);
});
