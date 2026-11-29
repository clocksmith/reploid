// @vitest-environment node
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPatchFixture, depositPatchTests, patchDigest, reviewPatch, runPublicPatch, verifyPatchRejection } from '../../scripts/settlement/patch-referee.js';

describe('independent patch referee', () => {
  let dir, fixture;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'reploid-patch-referee-'));
    fixture = createPatchFixture();
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('reruns the changed behavior against both public and privately deposited cases after buyer departure', async () => {
    const { jobSpec, opening, workingPatch, failingPatch } = fixture;
    for (const patch of [workingPatch, failingPatch]) {
      expect(runPublicPatch(jobSpec, patch)).toMatchObject({ baselinePassed: false, passed: true });
    }
    await expect(reviewPatch(dir, jobSpec, workingPatch)).rejects.toThrow(/ENOENT/);
    await expect(depositPatchTests(dir, jobSpec, opening)).resolves.toEqual(jobSpec);
    await expect(reviewPatch(dir, jobSpec, workingPatch)).resolves.toEqual({
      patchDigest: patchDigest(workingPatch), publicPassed: true, holdoutPassed: true,
      publicResults: runPublicPatch(jobSpec, workingPatch).publicResults
    });
    const rejection = await reviewPatch(dir, jobSpec, failingPatch);
    expect(rejection).toMatchObject({ holdoutPassed: false, holdoutOpening: opening,
      failureLog: [{ grams: 10, expected: 'small', actual: 'medium', passed: false }] });
    expect(verifyPatchRejection(jobSpec, failingPatch, rejection.holdoutOpening)).toEqual(rejection);
    expect(() => verifyPatchRejection(jobSpec, workingPatch, opening)).toThrow(/passes the committed/);
  });

  it('rejects mismatched job inputs and salted openings, including a corrupt stored bundle', async () => {
    const { jobSpec, opening, workingPatch } = fixture;
    for (const field of ['issueDigest', 'snapshotDigest', 'publicTestsDigest', 'runner', 'holdoutCommitment']) {
      await expect(depositPatchTests(dir, { ...jobSpec, [field]: 'sha256:' + 'a'.repeat(64) }, opening)).rejects.toThrow();
    }
    await expect(depositPatchTests(dir, jobSpec, { ...opening, salt: '0'.repeat(64) })).rejects.toThrow(/commitment/);
    await expect(depositPatchTests(dir, jobSpec, { ...opening, cases: [[10, 'large']] })).rejects.toThrow(/issue spec/);
    const acks = await Promise.all([1, 2].map(() => depositPatchTests(dir, jobSpec, opening)));
    expect(acks).toEqual([jobSpec, jobSpec]);
    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    const stored = join(dir, files[0]);
    expect((await stat(stored)).mode & 0o077).toBe(0);
    await writeFile(stored, JSON.stringify({ ...opening, cases: [[42, 'large']] }));
    await expect(reviewPatch(dir, jobSpec, workingPatch)).rejects.toThrow(/commitment/);
    await expect(depositPatchTests(dir, jobSpec, opening)).rejects.toThrow(/differs/);
  });

  it('admits only the pinned one-line data patch and withholds private tests on public failure', async () => {
    const { jobSpec, opening, workingPatch } = fixture;
    for (const patch of [
      workingPatch.replace('a/bands.json', 'a/elsewhere'),
      workingPatch.replace('-{"smallMax":1,', '-{"smallMax":3,'),
      workingPatch + '--- /dev/null\n+++ b/test.js\n',
      workingPatch.replace('10,"mediumMax":20', '2,"smallMax":10,"mediumMax":20'),
      workingPatch.replace('10,"mediumMax":20', '1,"mediumMax":0'),
      workingPatch.replace('10,"mediumMax":20', '"run()","mediumMax":20')
    ]) expect(() => runPublicPatch(jobSpec, patch)).toThrow();

    const wrong = workingPatch.replace('10,"mediumMax":20', '20,"mediumMax":30');
    expect(runPublicPatch(jobSpec, wrong).passed).toBe(false);
    await depositPatchTests(dir, jobSpec, opening);
    await expect(reviewPatch(dir, jobSpec, wrong)).rejects.toThrow(/Public tests failed/);
  });
});
